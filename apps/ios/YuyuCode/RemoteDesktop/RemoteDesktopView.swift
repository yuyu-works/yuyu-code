import SwiftUI
import UIKit
import YuyuKit

/// Full-screen native VideoToolbox Remote Desktop viewer for a paired desktop host.
struct RemoteDesktopView: View {
  let host: HostModel
  let onClose: () -> Void

  @Environment(\.scenePhase) private var scenePhase
  @State private var stream: RemoteDesktopStream
  @State private var touchMode: RemoteDesktopTouchMode = .platformDefault
  @State private var viewport = RemoteDesktopViewport()
  @State private var toolbarCollapsed = false
  @State private var imeBarVisible = false
  @State private var showingDiagnostics = false
  @State private var orientationToken = UUID()
  @State private var rotationRefused = false

  init(host: HostModel, onClose: @escaping () -> Void) {
    self.host = host
    self.onClose = onClose
    _stream = State(initialValue: RemoteDesktopStream(host: host))
  }

  var body: some View {
    ZStack {
      Color.black.ignoresSafeArea()

      RemoteDesktopCanvasView(
        stream: stream,
        touchMode: touchMode,
        pictureSize: stream.pictureSize,
        fallbackImage: stream.fallbackImage,
        usingJpegFallback: stream.usingJpegFallback,
        cursor: stream.cursor,
        cursorIncluded: stream.cursorIncluded,
        canControl: stream.canControl,
        hasStickyModifiers: stream.stickyModifiers.hasActiveModifiers,
        viewport: $viewport
      )
      .ignoresSafeArea()

      if !showsRouteCard && (!stream.hasRenderedFrame || stream.phase.isEnded || !stream.connectionState.isConnected) {
        stateOverlay
      }

      VStack(spacing: 8) {
        topHUD
        if showingDiagnostics {
          diagnosticsHUDCard
            .padding(.horizontal, 12)
            .transition(.move(edge: .top).combined(with: .opacity))
        }
        bannersStack
        if showsRouteCard {
          ScrollView {
            stateOverlay
              .frame(maxWidth: .infinity)
              .padding(.horizontal, 12)
              .padding(.vertical, 8)
          }
          .defaultScrollAnchor(.center, for: .alignment)
          .scrollBounceBehavior(.basedOnSize)
        } else {
          Spacer(minLength: 0)
        }
        RemoteDesktopToolbar(
          stream: stream,
          touchMode: $touchMode,
          collapsed: $toolbarCollapsed,
          imeBarVisible: $imeBarVisible,
          viewport: $viewport,
          onRotate: rotate,
          onDisconnect: disconnectAndClose
        )
      }
      .padding(.top, 4)
      .animation(.snappy(duration: 0.22), value: showingDiagnostics)
    }
    .preferredColorScheme(.dark)
    .statusBarHidden(true)
    .yuyuVerticalBarDisabled()
    .onAppear {
      OrientationLock.allowLandscape(orientationToken)
      UIApplication.shared.isIdleTimerDisabled = true
      stream.start()
      stream.setSceneActive(scenePhase == .active)
    }
    .onDisappear {
      stream.stop()
      UIApplication.shared.isIdleTimerDisabled = false
      OrientationLock.disallowLandscape(orientationToken)
    }
    .onChange(of: scenePhase) { _, next in
      stream.setSceneActive(next == .active)
    }
    .onChange(of: host.app?.account.account?.profile.id) { _, _ in
      if stream.pendingNodeName != nil { disconnectAndClose() }
    }
    .onChange(of: stream.activeDisplayIndex) { _, _ in
      viewport.reset()
    }
  }

  // MARK: - Top Compact HUD

  private var topHUD: some View {
    HStack(spacing: 8) {
      hostStatusChip

      Spacer(minLength: 4)

      if stream.displays.count > 1 {
        displaySwitcherChip
      }

      touchModeChip
    }
    .padding(.horizontal, 12)
  }

  private var hostStatusChip: some View {
    Button {
      showingDiagnostics.toggle()
    } label: {
      HStack(spacing: 7) {
        Circle()
          .fill(connectionDotColor)
          .frame(width: 7.5, height: 7.5)
        VStack(alignment: .leading, spacing: 0.5) {
          HStack(spacing: 5) {
            Text(verbatim: host.displayName)
              .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
              .foregroundStyle(.white)
              .lineLimit(1)
            if let badge = shortRouteBadge(stream.routeKind) {
              Text(verbatim: badge)
                .font(Typography.mono(9.5, relativeTo: .caption2))
                .foregroundStyle(.white.opacity(0.9))
                .padding(.horizontal, 5)
                .padding(.vertical, 1)
                .background(Color.white.opacity(0.15), in: Capsule())
            }
          }
          if let name = stream.rdNodeName {
            Text("Video via \(name)", tableName: "Yuyu")
              .font(Typography.scaled(11, .medium, relativeTo: .caption))
              .foregroundStyle(.white.opacity(0.9))
              .lineLimit(1)
          }
          if let metricsLine {
            Text(verbatim: metricsLine)
              .font(Typography.mono(10.5, relativeTo: .caption2))
              .foregroundStyle(.white.opacity(0.74))
              .lineLimit(1)
          }
        }
        Image(icon: .activity)
          .font(Typography.icon(11.5, .semibold))
          .foregroundStyle(showingDiagnostics ? Palette.switchOn : .white.opacity(0.65))
      }
      .padding(.horizontal, 11)
      .padding(.vertical, 6)
      .yuyuGlass(in: Capsule(), interactive: true, fallback: .darkOverlay)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Stream diagnostics")
  }

  private var displaySwitcherChip: some View {
    let total = stream.displays.count
    let activePos = (stream.displays.firstIndex { $0.index == stream.activeDisplayIndex } ?? 0) + 1
    return Menu {
      ForEach(stream.displays) { display in
        Button {
          stream.selectDisplay(display.index)
        } label: {
          let label = display.name.isEmpty ? String(localized: "Display \(display.index + 1)") : display.name
          let res = display.width > 0 && display.height > 0 ? " (\(display.width)×\(display.height))" : ""
          if display.index == stream.activeDisplayIndex {
            Label("\(label)\(res)", image: .check)
          } else {
            Text(verbatim: "\(label)\(res)")
          }
        }
      }
    } label: {
      HStack(spacing: 5) {
        if stream.isSwitchingDisplay {
          ProgressView().controlSize(.mini).tint(.white)
        } else {
          Image(icon: .computer)
            .font(Typography.icon(12.5, .medium))
        }
        Text("Display \(activePos)/\(total)")
          .font(Typography.scaled(12, .medium, relativeTo: .caption))
          .monospacedDigit()
      }
      .foregroundStyle(.white.opacity(0.95))
      .padding(.horizontal, 10)
      .frame(height: 32)
      .yuyuGlass(in: Capsule(), interactive: true, fallback: .darkOverlay)
    }
    .menuOrder(.fixed)
  }

  private var touchModeChip: some View {
    Button {
      touchMode = touchMode == .trackpad ? .direct : .trackpad
    } label: {
      HStack(spacing: 4) {
        Image(icon: touchMode == .trackpad ? .cursor : .hand)
          .font(Typography.icon(12, .medium))
        Text(touchMode == .trackpad ? "Trackpad" : "Direct")
          .font(Typography.scaled(12, .medium, relativeTo: .caption))
      }
      .foregroundStyle(.white.opacity(0.95))
      .padding(.horizontal, 10)
      .frame(height: 32)
      .yuyuGlass(in: Capsule(), interactive: true, fallback: .darkOverlay)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Touch mode")
    .accessibilityValue(touchMode == .trackpad ? String(localized: "Trackpad") : String(localized: "Direct"))
  }

  // MARK: - Diagnostics HUD Card

  private var diagnosticsHUDCard: some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    return VStack(alignment: .leading, spacing: 10) {
      HStack {
        HStack(spacing: 6) {
          Image(icon: .activity)
            .font(Typography.icon(13.5, .semibold))
            .foregroundStyle(Palette.switchOn)
          Text("Stream diagnostics")
            .font(Typography.scaled(13, .semibold, relativeTo: .footnote))
            .foregroundStyle(.white)
        }
        Spacer()
        Button {
          showingDiagnostics = false
        } label: {
          Image(icon: .close)
            .font(Typography.icon(12, .semibold))
            .foregroundStyle(.white.opacity(0.72))
            .frame(width: 24, height: 24)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Close")
      }

      if let node = stream.rdNodeName {
        VStack(alignment: .leading, spacing: 3) {
          Text("Video via \(node)", tableName: "Yuyu")
          Text("Session via \(controlRoute)", tableName: "Yuyu")
        }
        .foregroundStyle(.white.opacity(0.9))
        .font(Typography.scaled(12, .medium, relativeTo: .caption))
        .fixedSize(horizontal: false, vertical: true)
      }

      LazyVGrid(
        columns: [
          GridItem(.flexible(), spacing: 10, alignment: .leading),
          GridItem(.flexible(), spacing: 10, alignment: .leading),
        ],
        spacing: 8
      ) {
        diagnosticCell(label: "Transport", value: routeDisplayName(stream.routeKind))
        diagnosticCell(label: "E2E RTT", value: formatMs(stream.displayRttMs))
        diagnosticCell(label: "Encode", value: formatEncodeCell())
        diagnosticCell(label: "Decode", value: formatMs(stream.displayDecodeMs))
        diagnosticCell(label: "Frame rate", value: formatFps(stream.displayFps))
        diagnosticCell(label: "Bitrate", value: formatBitrate(stream.displayBitrateBps))
        diagnosticCell(label: "Est. bandwidth", value: formatBitrate(stream.displayEstimatedBandwidthBps))
        diagnosticCell(label: "Resolution", value: formatResolution())
        diagnosticCell(label: "IDR / min", value: "\(stream.displayIdrPerMin)")
        diagnosticCell(label: "Dropped frames", value: "\(stream.displayDroppedFrames)")
      }

      Divider().overlay(Color.white.opacity(0.14))

      HStack {
        Text("Local cursor")
          .font(Typography.scaled(12, .medium, relativeTo: .caption))
          .foregroundStyle(.white.opacity(0.86))
        Spacer()
        Toggle(
          "",
          isOn: Binding(
            get: { stream.localCursorEnabled },
            set: { stream.setLocalCursor($0) }
          )
        )
        .labelsHidden()
        .tint(Palette.switchOn)
        .scaleEffect(0.82, anchor: .trailing)
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .frame(maxWidth: 340, alignment: .leading)
    .yuyuGlass(in: shape, interactive: true, fallback: .darkOverlay)
    .overlay(shape.strokeBorder(Color.white.opacity(0.16), lineWidth: 0.75))
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func diagnosticCell(label: LocalizedStringKey, value: String) -> some View {
    VStack(alignment: .leading, spacing: 1.5) {
      Text(label)
        .font(Typography.scaled(10.5, .medium, relativeTo: .caption2))
        .foregroundStyle(.white.opacity(0.58))
      Text(verbatim: value)
        .font(Typography.mono(12, relativeTo: .caption))
        .foregroundStyle(.white.opacity(0.95))
        .lineLimit(1)
    }
  }

  // MARK: - Read-Only Takeover, Agent & Host Notice Banners

  @ViewBuilder private var bannersStack: some View {
    VStack(spacing: 6) {
      if let agent = stream.agentOperator, !stream.phase.isEnded {
        agentOperatorBanner(agent)
          .transition(.move(edge: .top).combined(with: .opacity))
      }

      if stream.mode == .view, stream.viewerId != nil, !stream.phase.isEnded {
        readOnlyBanner
          .transition(.move(edge: .top).combined(with: .opacity))
      }

      if let notice = stream.notice {
        noticeBanner(Text(verbatim: noticeText(notice))) { stream.dismissNotice() }
          .transition(.move(edge: .top).combined(with: .opacity))
      }

      if rotationRefused {
        noticeBanner(
          Text(
            "Couldn’t rotate the screen. Turn off Portrait Orientation Lock in Control Center, then turn your phone sideways.",
            tableName: "Yuyu")
        ) { rotationRefused = false }
        .transition(.move(edge: .top).combined(with: .opacity))
      }
    }
    .padding(.horizontal, 12)
    .animation(.snappy(duration: 0.24), value: stream.mode)
    .animation(.snappy(duration: 0.24), value: stream.activeController?.viewerId)
    .animation(.snappy(duration: 0.24), value: stream.agentOperator?.sessionId)
    .animation(.snappy(duration: 0.24), value: stream.notice?.id)
    .animation(.snappy(duration: 0.24), value: rotationRefused)
  }

  private func rotate() {
    rotationRefused = false
    OrientationLock.toggleOrientation { rotationRefused = true }
  }

  private func agentOperatorBanner(_ agent: RemoteDesktopAgentOperator) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    return HStack(spacing: 10) {
      Image(icon: .bot)
        .font(Typography.icon(15, .semibold))
        .foregroundStyle(Palette.switchOn)

      Text("\(agent.agentName) is using Computer Use on this computer. Taking control will pause the agent.")
        .font(Typography.scaled(12.5, .medium, relativeTo: .footnote))
        .foregroundStyle(.white.opacity(0.95))
        .lineLimit(2)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .yuyuGlass(in: shape, interactive: false, tint: Palette.switchOn.opacity(0.16), fallback: .darkOverlay)
    .overlay(shape.strokeBorder(Palette.switchOn.opacity(0.5), lineWidth: 0.8))
  }

  private var readOnlyBanner: some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    return HStack(spacing: 10) {
      Image(icon: .eye)
        .font(Typography.icon(15, .semibold))
        .foregroundStyle(Palette.paneYou)

      Group {
        if let controller = stream.activeController, stream.controlledByAnotherDevice {
          let name = controller.deviceName.isEmpty ? String(localized: "Another device") : controller.deviceName
          Text("Currently viewing read-only · \(name) is controlling")
        } else {
          Text("Currently viewing read-only")
        }
      }
      .font(Typography.scaled(13, .medium, relativeTo: .footnote))
      .foregroundStyle(.white.opacity(0.95))
      .lineLimit(2)
      .frame(maxWidth: .infinity, alignment: .leading)

      Button {
        if stream.controlledByAnotherDevice {
          stream.takeOver()
        } else {
          stream.setTouchLocked(false)
        }
      } label: {
        HStack(spacing: 5) {
          if stream.isTakingOver {
            ProgressView().controlSize(.mini).tint(.white)
          }
          if stream.controlledByAnotherDevice {
            Text("Take Over")
              .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
          } else {
            Text("Control (remote desktop)", tableName: "Yuyu")
              .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
          }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 12)
        .frame(height: 28)
        .background(Palette.paneYou, in: Capsule())
      }
      .buttonStyle(.plain)
      .disabled(stream.isTakingOver)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .yuyuGlass(in: shape, interactive: true, tint: Palette.paneYou.opacity(0.18), fallback: .darkOverlay)
    .overlay(shape.strokeBorder(Palette.paneYou.opacity(0.55), lineWidth: 0.8))
  }

  private func noticeBanner(_ text: Text, onDismiss: @escaping () -> Void) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    let accent = Color(red: 0.96, green: 0.72, blue: 0.22)
    return HStack(spacing: 10) {
      Image(icon: .alert)
        .font(Typography.icon(15, .semibold))
        .foregroundStyle(accent)

      text
        .font(Typography.scaled(12.5, .medium, relativeTo: .footnote))
        .foregroundStyle(.white.opacity(0.95))
        .lineLimit(3)
        .frame(maxWidth: .infinity, alignment: .leading)

      Button(action: onDismiss) {
        Image(icon: .close)
          .font(Typography.icon(12, .semibold))
          .foregroundStyle(.white.opacity(0.75))
          .frame(width: 24, height: 24)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Dismiss notice")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .yuyuGlass(in: shape, interactive: false, tint: accent.opacity(0.16), fallback: .darkOverlay)
    .overlay(shape.strokeBorder(accent.opacity(0.55), lineWidth: 0.8))
  }

  // MARK: - Connection / Restriction / Ended Overlay

  @ViewBuilder private var stateOverlay: some View {
    let cardShape = RoundedRectangle(cornerRadius: 20, style: .continuous)
    VStack(spacing: 12) {
      if let name = stream.pendingNodeName {
        nodeConsent(name: name)
      } else if !stream.connectionState.isConnected && !showsRouteCard {
        ProgressView().tint(.white)
        Text(verbatim: host.statusLabel)
          .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
          .foregroundStyle(.white)
          .multilineTextAlignment(.center)
      } else {
        switch stream.phase {
        case .connecting:
          ProgressView().tint(.white)
          Text("Connecting to \(host.displayName)…")
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .foregroundStyle(.white)
            .multilineTextAlignment(.center)

        case .connectingP2p:
          ProgressView().tint(.white)
          Text("Establishing direct P2P connection to \(host.displayName)…")
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .foregroundStyle(.white)
            .multilineTextAlignment(.center)

        case .reconnectingP2p:
          ProgressView().tint(.white)
          Text("Direct P2P connection dropped. Reconnecting P2P…")
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .foregroundStyle(.white)
            .multilineTextAlignment(.center)

        case .paused:
          Image(icon: .pause)
            .font(Typography.icon(24, .medium))
            .foregroundStyle(.white.opacity(0.85))
          Text("Stream paused")
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .foregroundStyle(.white)

        case .live:
          EmptyView()

        case .restricted(let info):
          restrictionContent(info)

        case .closed(let reason, _):
          Image(icon: .unavailable)
            .font(Typography.icon(24, .medium))
            .foregroundStyle(.white.opacity(0.85))
          Text(verbatim: closeReasonText(reason))
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .foregroundStyle(.white)
            .multilineTextAlignment(.center)
          endedButtons(retryLabel: "Reconnect")

        case .failed(let message):
          Image(icon: .alertCircle)
            .font(Typography.icon(24, .medium))
            .foregroundStyle(Palette.dangerStrong)
          Text(verbatim: message.isEmpty ? String(localized: "Unable to open remote desktop.") : message)
            .font(Typography.scaled(14.5, .medium, relativeTo: .subheadline))
            .foregroundStyle(.white)
            .multilineTextAlignment(.center)
          endedButtons(retryLabel: "Reconnect")
        }
      }
    }
    .padding(.horizontal, 22)
    .padding(.vertical, 18)
    .frame(maxWidth: showsRouteCard ? 350 : 300)
    .yuyuGlass(in: cardShape, interactive: true, fallback: .darkOverlay)
  }

  private var showsRouteCard: Bool {
    if case .restricted = stream.phase { return true }
    return stream.pendingNodeName != nil
  }

  private func nodeConsent(name: String) -> some View {
    VStack(spacing: 12) {
      Image(icon: .shieldCheck)
        .font(Typography.icon(26, .semibold))
        .foregroundStyle(Palette.switchOn)
      Text("Use \(name) for Remote Desktop?", tableName: "Yuyu")
        .font(Typography.scaled(16, .semibold, relativeTo: .subheadline))
        .foregroundStyle(.white)
        .multilineTextAlignment(.center)
      VStack(alignment: .leading, spacing: 8) {
        Text(
          "Direct and P2P are unavailable. This sponsored node can forward your end-to-end encrypted video. It sees connection addresses, times and traffic volume, but cannot see your screen.",
          tableName: "Yuyu")
        Text(
          "To stop using sponsored nodes, turn on “Official nodes only” in Settings › Connection.", tableName: "Yuyu")
      }
      .font(Typography.scaled(13, .regular, relativeTo: .footnote))
      .foregroundStyle(.white.opacity(0.85))
      .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 12) {
        Button("Cancel", role: .cancel, action: disconnectAndClose)
          .buttonStyle(.bordered)
        Button {
          stream.resolveNodeApproval(true)
        } label: {
          Text("Use node", tableName: "Yuyu")
        }
        .buttonStyle(.borderedProminent)
        .tint(Palette.switchOn)
      }
      .buttonBorderShape(.capsule)
    }
  }

  private func restrictionContent(_ info: RemoteDesktopStream.RestrictionInfo) -> some View {
    let diagnostics = ViewerRouteDiagnostics(host: host)
    let isApprovalTimeout = info.failure?.relay == .approvalTimeout
    let headline: String? =
      switch info.failure?.relay {
      case .bandwidth, .streams: info.failure.map { diagnostics.relayDiagnosis($0.relay) }
      case .approvalTimeout: diagnostics.approvalTimeoutHeadline()
      default: nil
      }
    let showRelayInBox =
      switch info.failure?.relay {
      case .bandwidth, .streams: false
      default: true
      }
    return VStack(spacing: 10) {
      Image(icon: .shield)
        .font(Typography.icon(26, .semibold))
        .foregroundStyle(Palette.limitWarn)

      Text(verbatim: headline ?? String(localized: "Direct, P2P, or Supported Relay Required"))
        .font(Typography.scaled(15.5, .semibold, relativeTo: .subheadline))
        .foregroundStyle(.white)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)

      VStack(alignment: .leading, spacing: 6) {
        if let failure = info.failure {
          Text(verbatim: diagnostics.directDiagnosis(failure.direct))
          Text(verbatim: diagnostics.peerDiagnosis(failure.peer, reason: info.p2pReason))
          if showRelayInBox { Text(verbatim: diagnostics.relayDiagnosis(failure.relay)) }
        } else {
          if !info.stages.isEmpty {
            let tried = info.stages.map(stageName).joined(separator: " → ")
            Text("Tried \(tried)", tableName: "Yuyu")
          }
          Text(verbatim: diagnostics.p2pDiagnosisText(for: info.p2pReason))
        }
      }
      .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
      .foregroundStyle(Palette.limitWarn)
      .multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 10)
      .padding(.vertical, 8)
      .background(Palette.limitWarn.opacity(0.14), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

      if isApprovalTimeout {
        Text(verbatim: diagnostics.approvalTimeoutGuidance())
          .font(Typography.scaled(12.5, .regular, relativeTo: .caption))
          .foregroundStyle(.white.opacity(0.84))
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.top, 2)
      } else {
        VStack(alignment: .leading, spacing: 5) {
          Text("How to connect:")
            .font(Typography.scaled(12, .semibold, relativeTo: .caption))
            .foregroundStyle(.white.opacity(0.9))
          guidanceRow("Connect on the same LAN or over a VPN for direct access.")
          if YuyuBrand.PRO_RELAY {
            guidanceRow("Enable Official Relay (Pro) on the host for cross-network streaming.")
          }
          guidanceRow("Deploy a self-hosted kettu-relay for unlimited private Remote Desktop streaming.")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 2)
      }

      endedButtons(retryLabel: "Retry")
    }
  }

  private func guidanceRow(_ text: LocalizedStringKey) -> some View {
    HStack(alignment: .top, spacing: 6) {
      Text(verbatim: "•")
        .font(Typography.scaled(12, .semibold, relativeTo: .caption))
        .foregroundStyle(.white.opacity(0.65))
      Text(text)
        .font(Typography.scaled(12, .regular, relativeTo: .caption))
        .foregroundStyle(.white.opacity(0.78))
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private func endedButtons(retryLabel: LocalizedStringKey) -> some View {
    HStack(spacing: 10) {
      Button("Close") {
        disconnectAndClose()
      }
      .font(Typography.scaled(14, .medium, relativeTo: .subheadline))
      .foregroundStyle(.white.opacity(0.9))
      .padding(.horizontal, 16)
      .frame(height: 36)
      .background(Color.white.opacity(0.14), in: Capsule())
      .buttonStyle(.plain)

      Button(retryLabel) {
        stream.reconnect(bypassBackoff: true)
      }
      .font(Typography.scaled(14, .semibold, relativeTo: .subheadline))
      .foregroundStyle(.white)
      .padding(.horizontal, 16)
      .frame(height: 36)
      .background(Palette.switchOn, in: Capsule())
      .buttonStyle(.plain)
    }
    .padding(.top, 4)
  }

  // MARK: - Formatting & Copy Helpers

  private var connectionDotColor: Color {
    if !stream.connectionState.isConnected { return Palette.limitWarn }
    switch stream.phase {
    case .live: return Palette.online
    case .connecting, .connectingP2p, .reconnectingP2p, .paused: return Palette.limitWarn
    case .restricted: return Palette.limitWarn
    case .closed, .failed: return Palette.dangerStrong
    }
  }

  private var metricsLine: String? {
    var parts: [String] = []
    if let rtt = stream.displayRttMs {
      parts.append(String(format: "%.0f ms", max(1, rtt.rounded())))
    } else if let decode = stream.displayDecodeMs {
      parts.append(String(format: "%.0f ms", max(1, decode.rounded())))
    }
    if let fps = stream.displayFps, fps > 0 {
      parts.append(String(format: "%.0f fps", fps.rounded()))
    } else if stream.phase == .connecting || stream.phase == .connectingP2p || stream.phase == .reconnectingP2p {
      parts.append(String(localized: "Connecting…"))
    }
    if stream.usingJpegFallback {
      parts.append("JPEG")
    }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }

  private var controlRoute: String {
    switch host.activeRouteInfo.kind {
    case .direct: return String(localized: "Direct")
    case .ownRelay(_, let name, _): return name
    case .officialRelay(let origin, _, _), .communityRelay(let origin, _, _):
      guard let account = host.app?.account else { return String(localized: "Relay") }
      return account.regionStatus.regionLabel(origin, main: account.services.relay) ?? String(localized: "Relay")
    case .mainRelay: return String(localized: "Main relay")
    case .disconnected: return host.statusLabel
    }
  }

  private func shortRouteBadge(_ route: RemoteDesktopRouteKind?) -> String? {
    switch route {
    case .lanDirect: String(localized: "LAN")
    case .direct: String(localized: "Direct")
    case .p2p: "P2P"
    case .ownRelay: String(localized: "Own Relay")
    case .officialRelay: String(localized: "Official Relay")
    case .ssh: "SSH"
    case .local: String(localized: "Local")
    case .relay: String(localized: "Relay")
    case .rdRelay: yuyuText("Sponsored")
    case nil: nil
    }
  }

  private func yuyuText(_ key: String.LocalizationValue) -> String {
    String(
      localized: key, table: "Yuyu",
      bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
  }

  private func routeDisplayName(_ route: RemoteDesktopRouteKind?) -> String {
    switch route {
    case .lanDirect: String(localized: "LAN Direct")
    case .direct: String(localized: "Direct")
    case .p2p: String(localized: "P2P Direct")
    case .ownRelay: String(localized: "Self-Hosted Relay")
    case .officialRelay: String(localized: "Official Relay")
    case .ssh: "SSH"
    case .local: String(localized: "Local")
    case .relay: String(localized: "Relay")
    case .rdRelay: yuyuText("Sponsored node")
    case nil: "—"
    }
  }

  private func formatMs(_ value: Double?) -> String {
    guard let value, value.isFinite, value >= 0 else { return "—" }
    return String(format: "%.0f ms", max(0, value.rounded()))
  }

  private func formatFps(_ value: Double?) -> String {
    guard let value, value.isFinite, value > 0 else { return "—" }
    return String(format: "%.0f fps", value.rounded())
  }

  private func formatBitrate(_ bps: Double?) -> String {
    guard let bps, bps.isFinite, bps > 0 else { return "—" }
    if bps >= 1_000_000 {
      return String(format: "%.1f Mbps", bps / 1_000_000)
    }
    return String(format: "%.0f Kbps", bps / 1_000)
  }

  private func formatEncodeCell() -> String {
    let hwLabel = stream.displayHardwareEncoded ? String(localized: "HW") : String(localized: "SW")
    if let ms = stream.displayEncodeMs {
      return "\(hwLabel) · \(String(format: "%.0f ms", ms.rounded()))"
    }
    return hwLabel
  }

  private func formatResolution() -> String {
    if let stats = stream.sessionStats, stats.width > 0, stats.height > 0 {
      return "\(stats.width)×\(stats.height)"
    }
    if let size = stream.pictureSize, size.width > 0, size.height > 0 {
      return "\(Int(size.width))×\(Int(size.height))"
    }
    return "—"
  }

  private func stageName(_ stage: ClientDataLane.DialStage) -> String {
    switch stage {
    case .dialingDirect: String(localized: "Direct")
    case .punchingP2p: "P2P"
    case .dialingRelay: String(localized: "Relay")
    }
  }

  private func noticeText(_ notice: RemoteDesktopStream.Notice) -> String {
    switch notice.code {
    case .uipiBlocked:
      return String(
        localized: "An elevated administrator window is blocking remote input on \(host.displayName)."
      )
    case .permissionLost:
      return String(
        localized: "Screen Recording or Accessibility permission was revoked on \(host.displayName)."
      )
    case .encoderFallback:
      return String(localized: "Switched to compatibility video mode.")
    case .displayAsleep:
      return yuyuText("The display on \(host.displayName) is asleep and could not be woken.")
    case .noActiveDisplay:
      return yuyuText("No active display is available on \(host.displayName).")
    case .unknown:
      return notice.message.isEmpty ? notice.rawCode : notice.message
    }
  }

  private func closeReasonText(_ reason: RemoteDesktopCloseReason) -> String {
    switch reason {
    case .hostDisconnected:
      String(localized: "Disconnected from \(host.displayName).")
    case .kickedByOwner:
      String(localized: "Session was ended on \(host.displayName).")
    case .pluginStopped:
      String(localized: "Remote desktop stopped on \(host.displayName).")
    case .disabled:
      String(localized: "Remote desktop was turned off on \(host.displayName).")
    case .unknown:
      String(localized: "Remote desktop session ended.")
    }
  }

  private func disconnectAndClose() {
    stream.stop()
    onClose()
  }
}

/// Shared by full-desktop and single-window viewers. Each surface supplies its own allowed routes.
struct ViewerRouteDiagnostics {
  let host: HostModel

  private func yuyuText(_ key: String.LocalizationValue) -> String {
    String(
      localized: key, table: "Yuyu",
      bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale)
  }

  func directDiagnosis(_ direct: DataLaneFailure.Direct) -> String {
    switch direct {
    case .noAddresses:
      yuyuText("Direct skipped. The host provided no addresses.")
    case .cellular:
      yuyuText("Direct skipped. Only LAN addresses were available on cellular.")
    case .localNetworkDenied:
      yuyuText("Direct blocked. Allow Local Network access for Yuyu Code in Settings.")
    case .unreachable:
      yuyuText("Direct failed. No host address was reachable.")
    case .timedOut:
      yuyuText("The direct connection timed out.")
    case .handshake:
      yuyuText("Direct connected, but the secure handshake failed.")
    }
  }

  func peerDiagnosis(_ peer: DataLaneFailure.Peer, reason: P2pFailureReason?) -> String {
    switch peer {
    case .offline:
      yuyuText("P2P skipped. The control connection was offline.")
    case .handshake:
      yuyuText("P2P opened, but the secure handshake failed.")
    case .unsupported:
      yuyuText("P2P skipped. One device does not support it.")
    case .hostICEFailed(let local):
      yuyuText("The computer reported an ICE failure.") + " " + p2pDiagnosisText(for: local)
    case .negotiation:
      p2pDiagnosisText(for: reason)
    }
  }

  func approvalTimeoutHeadline() -> String {
    yuyuText("Relay node approval timed out")
  }

  func approvalTimeoutGuidance() -> String {
    yuyuText("Tap Retry to reconnect. If a relay node is needed, you’ll be asked again.")
  }

  func relayDiagnosis(_ relay: DataLaneFailure.Relay) -> String {
    switch relay {
    case .declined:
      yuyuText("Relay skipped. You chose not to use a sponsored node.")
    case .approvalTimeout:
      yuyuText("Relay node approval timed out (not approved within 2 minutes).")
    case .bandwidth(let name):
      yuyuText("\(name) has no video bandwidth left. Try again later.")
    case .streams(let limit):
      yuyuText("This account is already using all \(limit) Remote Desktop streams. Close one and try again.")
    case .nodeFailed(let name):
      yuyuText("Could not connect to \(name) for video. Try again.")
    case .updateHost:
      yuyuText("Update Yuyu Code on the computer to use a sponsored node for video.")
    case .hostSignedOut:
      yuyuText("Sign in to the same Yuyu Code account on the computer. Free accounts work too.")
    case .accountMismatch:
      yuyuText("Check that both devices are signed in to the same Yuyu Code account.")
    case .disabledByHost:
      yuyuText("The computer does not allow sponsored nodes. Check its relay settings.")
    case .unavailable:
      if host.app?.account.officialNodesOnly == true {
        yuyuText("Sponsored nodes skipped. “Official nodes only” is on.")
      } else {
        yuyuText("Relay skipped. No supported relay was available.")
      }
    case .failed:
      yuyuText("Could not connect through a supported relay.")
    }
  }

  func p2pDiagnosisText(for reason: P2pFailureReason?) -> String {
    switch reason {
    case .symmetricNat:
      return String(
        localized:
          "Symmetric NAT detected on this network (external port mappings vary across STUN servers), preventing direct P2P hole-punching."
      )
    case .udpBlocked:
      return yuyuText("P2P received no STUN responses. This network may block UDP.")
    case .noStun:
      return yuyuText(
        "P2P across networks isn't available right now, so only devices on the same network can connect directly."
      )
    case .timeout:
      return String(localized: "Direct P2P connection timed out before both sides could reach each other.")
    case .iceFailed:
      return String(localized: "Could not establish a direct P2P path between this device and the host.")
    case .rateLimited:
      return String(localized: "Too many P2P attempts in a short period. Wait a moment and try again.")
    case .unsupported:
      return String(
        localized:
          "Direct P2P is unavailable on this host or client. Update Kettu on both sides or use another direct path."
      )
    case .closed:
      return yuyuText("P2P closed before the connection was ready.")
    case nil:
      return yuyuText("The host blocked this video route without giving a reason.")
    }
  }
}
