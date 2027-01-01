import SwiftUI
import UIKit
import YuyuKit

/// Full-screen native VideoToolbox Remote Desktop viewer for a paired desktop host. The computer's
/// picture has the whole screen. Four buttons and the mouse's stay on it, and the panel has the rest.
struct RemoteDesktopView: View {
  let host: HostModel
  let onClose: () -> Void

  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @AppStorage("remoteDesktop.touchMode") private var touchMode = RemoteDesktopTouchMode.platformDefault
  @AppStorage("remoteDesktop.pointerSpeed") private var pointerSpeed = 1.0
  @AppStorage(RemoteDesktopMouseKeysPreference.pointerKey) private var showsPointerMouseKeys = true
  @AppStorage(RemoteDesktopMouseKeysPreference.touchKey) private var showsTouchMouseKeys = false
  @AppStorage("remoteDesktop.latency") private var showsLatency = true
  @AppStorage("remoteDesktop.shortcuts.portrait") private var portraitShortcuts = true
  @AppStorage("remoteDesktop.shortcuts.landscape") private var landscapeShortcuts = true
  @State private var stream: RemoteDesktopStream
  /// Until the window tells, both sides stay clear of a camera cutout.
  @State private var cutoutOnRight = true
  @State private var panelOpen = false
  @State private var showsDiagnostics = false
  @State private var typing = false
  @State private var keyboardTop: CGFloat?
  @State private var dictating = false
  @State private var hint: Hint?
  @State private var orientationToken = UUID()
  @State private var rotationRefused = false
  @State private var explainsPermission = false
  @State private var lastCovers = RemoteDesktopViewport.Covers()

  /// A word on why a button did nothing, which goes by itself.
  private struct Hint: Equatable {
    let id = UUID()
    let text: String
  }

  init(host: HostModel, shortcutWindow: RemoteDesktopShortcutStore.Window, onClose: @escaping () -> Void) {
    self.host = host
    self.onClose = onClose
    _stream = State(initialValue: RemoteDesktopStream(host: host, shortcutWindow: shortcutWindow))
  }

  var body: some View {
    @Bindable var shortcuts = stream.shortcuts
    ZStack {
      Color(red: 0.043, green: 0.047, blue: 0.055).ignoresSafeArea()

      GeometryReader { proxy in
        let layout = layout(in: proxy)
        screen(layout)
          .onChange(of: layout.covers, initial: true) { _, covers in
            if lastCovers != covers { lastCovers = covers }
          }
          .onChange(of: layout.shortcuts != nil || shortcuts.editor != nil, initial: true) { _, visible in
            stream.showShortcuts(visible)
          }
          .frame(width: layout.size.width, height: layout.size.height, alignment: .topLeading)
          .ignoresSafeArea()
      }
      .ignoresSafeArea(.keyboard)

      RemoteDesktopKeyboard(stream: stream, isUp: $typing, top: $keyboardTop)
      RemoteDesktopVoice(stream: stream, isOpen: $dictating)
    }
    .sheet(item: $shortcuts.editor) { editor in
      RemoteDesktopShortcutEditor(stream: stream, editor: editor)
    }
    .background(CutoutSide(isRight: $cutoutOnRight))
    .preferredColorScheme(.dark)
    .statusBarHidden(true)
    .persistentSystemOverlays(.hidden)
    .yuyuVerticalBarDisabled()
    .onAppear {
      OrientationLock.allowLandscape(orientationToken)
      UIApplication.shared.isIdleTimerDisabled = true
      stream.setSceneActive(scenePhase != .background, foreground: scenePhase == .active)
      stream.start()
    }
    .onDisappear {
      stream.stop()
      UIApplication.shared.isIdleTimerDisabled = false
      OrientationLock.disallowLandscape(orientationToken)
    }
    .onChange(of: scenePhase) { _, next in
      // Control Center over the app, or a call, takes the hands off the computer, not its picture.
      if next != .active { stream.stopScrollGlide() }
      if next == .inactive { stream.releaseInput() }
      stream.setSceneActive(next != .background, foreground: next == .active)
    }
    .onChange(of: host.app?.networkCost) { stream.refreshVideoLimit() }
    .onChange(of: host.app?.networkChanges) { _, _ in
      stream.networkChanged()
    }
    .onChange(of: host.app?.lock.canProcessShares) {
      stream.setSceneActive(scenePhase != .background, foreground: scenePhase == .active)
    }
    .onChange(of: host.app?.account.account?.profile.id) { _, _ in
      if stream.nodePrompt != nil { disconnectAndClose() }
    }
    .onChange(of: stream.shortcutScope) { _, _ in
      stream.shortcutScopeChanged()
    }
    .onChange(of: stream.activeDisplayIndex) { _, _ in
      stream.stopScrollGlide()
    }
    .onChange(of: stream.canControl) { if !stream.canControl { stream.stopScrollGlide() } }
    .onChange(of: stream.canKeepKeyboard) { if !stream.canKeepKeyboard { typing = false } }
    .onChange(of: stream.controllerName) { _, name in
      if name != nil { explain() }
    }
    .onChange(of: saysPermissionLost) { if !saysPermissionLost { explainsPermission = false } }
    .alert("Permissions", isPresented: $explainsPermission) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(verbatim: RemoteDesktopNoticeCode.permissionLost.pictureMessage(hasControl: false) ?? "")
    }
    .task(id: hint) {
      guard hint != nil else { return }
      try? await Task.sleep(for: .seconds(3))
      if !Task.isCancelled { withAnimation(motion) { hint = nil } }
    }
  }

  private var preferredMouseKeys: Bool {
    touchMode == .direct ? showsTouchMouseKeys : showsPointerMouseKeys
  }

  private var showsMouseKeys: Bool {
    RemoteDesktopHardwarePointer.showsKeys(
      preferredMouseKeys, connected: stream.mouseConnected, native: stream.nativePointer)
  }

  private var showsMouseKeysBinding: Binding<Bool> {
    Binding(
      get: { preferredMouseKeys },
      set: { shown in
        if touchMode == .direct {
          showsTouchMouseKeys = shown
        } else {
          showsPointerMouseKeys = shown
        }
      }
    )
  }

  private var motion: Animation? { reduceMotion ? nil : .snappy(duration: 0.24) }

  private func shortcutsPreference(for size: CGSize) -> Binding<Bool> {
    size.width > size.height ? $landscapeShortcuts : $portraitShortcuts
  }

  private func layout(in proxy: GeometryProxy) -> RemoteDesktopLayout {
    let safe = proxy.safeAreaInsets
    let size = CGSize(
      width: proxy.size.width + safe.leading + safe.trailing, height: proxy.size.height + safe.top + safe.bottom)
    let video = stream.pictureSize ?? CGSize(width: 1920, height: 1080)
    let position = stream.hasRenderedFrame ? stream.position : .init()
    let viewport = position.viewport(
      video: .init(width: video.width, height: video.height),
      container: .init(width: size.width, height: size.height),
      covers: lastCovers
    )
    // Position the toolbar as it was before opening Actions. The layout hides the strip itself.
    let eligible = !showsState
      && stream.shortcutInput.visible(typing: typing, dictating: dictating, panelOpen: false)
    return RemoteDesktopLayout(
      size: size,
      safe: .init(top: safe.top, left: safe.leading, bottom: safe.bottom, right: safe.trailing),
      video: video, cutoutOnRight: cutoutOnRight,
      showsLatency: showsLatency, showsShortcuts: shortcutsPreference(for: size).wrappedValue,
      viewport: viewport, showsMouseKeys: showsMouseKeys, panelOpen: panelOpen, eligible: eligible)
  }

  private func screen(_ layout: RemoteDesktopLayout) -> some View {
    let video = RemoteDesktopViewport.Size(width: layout.video.width, height: layout.video.height)
    let container = RemoteDesktopViewport.Size(width: layout.size.width, height: layout.size.height)
    let ready = stream.hasCurrentPicture && stream.pictureSize != nil && container.width > 0 && container.height > 0
    let position = stream.hasRenderedFrame ? stream.position : .init()
    let viewport = position.viewport(video: video, container: container, covers: layout.covers)
    let binding = Binding(
      get: { viewport },
      set: { next in
        if ready && stream.hasCurrentPicture { stream.position.record(next, video: video, container: container) }
      })
    let sideways = layout.form == .sideways
    let showsToolbar = !typing && !dictating
    let safe = layout.safe
    let mouseVisible = showsMouseKeys && stream.canControl && !showsState && !panelOpen && !typing && !dictating
    return ZStack(alignment: .topLeading) {
      RemoteDesktopCanvasView(
        stream: stream,
        touchMode: touchMode,
        pointerSpeed: pointerSpeed,
        activeDisplayIndex: stream.activeDisplayIndex,
        activeDisplayScrollWidth: stream.activeDisplayScrollWidth,
        hostIsMacOS: stream.hostIsMacOS,
        pictureSize: stream.pictureSize,
        visiblePicture: stream.visiblePicture,
        fallbackImage: stream.fallbackImage,
        usingJpegFallback: stream.usingJpegFallback,
        cursor: stream.cursor,
        cursorPicture: stream.cursorImages.picture(for: stream.cursor),
        cursorIncluded: stream.cursorIncluded,
        localCursorEnabled: stream.localCursorEnabled,
        canControl: stream.canControl,
        countsClicks: stream.countsClicks,
        hasStickyModifiers: stream.stickyModifiers.hasActiveModifiers,
        showsMouseKeys: showsMouseKeys,
        pointerEnabled: stream.pointerLive && !showsState && !panelOpen && !dictating && !explainsPermission,
        pointerControls: .init(
          layout: layout.covers, safe: .init(top: safe.top, left: safe.left, bottom: safe.bottom, right: safe.right),
          toolbar: showsToolbar ? layout.toolbar : nil, floating: layout.form == .roomy),
        keyboardTop: keyboardTop,
        covers: layout.covers,
        viewport: binding
      )
      .onChange(of: ready ? layout : nil, initial: true) { if ready { binding.wrappedValue = viewport } }

      if showsState { wakeSurface(stateOverlay(layout)) }

      if mouseVisible {
        RemoteDesktopMouseKeys(layout: layout, stream: stream)
          .transition(.opacity)
      }

      if let bounds = layout.shortcuts {
        RemoteDesktopShortcutBar(stream: stream, bounds: bounds, sideways: sideways)
          .transition(.opacity)
      }

      if panelOpen { wakeSurface(panelCloser) }

      if showsLatency, !showsRouteCard,
        let room = layout.latencyRoom(
          in: viewport, mouseVisible: mouseVisible, keyboardTop: keyboardTop, cursorY: stream.cursor.y)
      {
        Group {
          if layout.shortcutsEnabled {
            ViewThatFits {
              RemoteDesktopLatencyLabel(stream: stream, layout: layout, onTap: toggleDiagnostics)
                .fixedSize()
              Color.clear.frame(width: 0, height: 0).allowsHitTesting(false).accessibilityHidden(true)
            }
            .frame(width: room.width, height: room.height, alignment: .topLeading)
          } else {
            RemoteDesktopLatencyLabel(
              stream: stream, layout: layout,
              picture: layout.pictureUnderLatency(in: viewport, typing: typing || dictating), onTap: toggleDiagnostics)
          }
        }
        .disabled(dictating)
        .offset(x: room.minX, y: room.minY)
        // Sideways it is on the toolbar's ground.
        .zIndex(sideways ? 1 : 0)
      }

      if showsToolbar {
        RemoteDesktopToolbar(
          layout: layout, overPicture: layout.toolbarCoversPicture(in: viewport), canControl: stream.canControl,
          panelOpen: panelOpen, onTap: tap
        )
        .transition(.opacity)
      }

      ZStack {
        if panelOpen {
          RemoteDesktopPanel(
            host: host, layout: layout, stream: stream, touchMode: $touchMode, pointerSpeed: $pointerSpeed,
            showsMouseKeys: showsMouseKeysBinding, showsLatency: $showsLatency,
            showsShortcuts: shortcutsPreference(for: layout.size), showsDiagnostics: $showsDiagnostics,
            onFit: viewport.scale > 1.01 ? { stream.position = .init() } : nil, onRotate: rotate, onVoice: dictate,
            onDisconnect: disconnectAndClose, onClose: closePanel
          )
          .transition(reduceMotion ? .opacity : .move(edge: layout.form == .upright ? .bottom : .trailing))
        }
      }
      .frame(
        width: layout.panel.width, height: layout.panel.height, alignment: sideways ? .trailing : .bottom
      )
      .clipped()
      .offset(x: layout.panel.minX, y: layout.panel.minY)

      notices(layout)
    }
    .animation(motion, value: stream.canControl)
  }

  /// The panel can stay open after a display selection. Its dismissal surface then covers the wake card.
  @ViewBuilder private func wakeSurface<Content: View>(_ surface: Content) -> some View {
    if stream.showsWake {
      surface
        .gesture(RemoteDesktopWakeHover(stream: stream))
        .gesture(RemoteDesktopWakeDrag(stream: stream))
    } else {
      surface
    }
  }
  /// The computer's picture closes the panel over it, by a tap or a slide, and hears nothing of it.
  private var panelCloser: some View {
    Color.clear
      .contentShape(Rectangle())
      .onTapGesture(perform: closePanel)
      .gesture(DragGesture(minimumDistance: 10).onChanged { _ in closePanel() })
      .accessibilityHidden(true)
  }

  // MARK: - Actions

  private func tap(_ item: RemoteDesktopToolbar.Item) {
    stream.stopScrollGlide()
    guard item == .controls || stream.canControl else { return explain() }
    if item == .keyboard { stream.prepareForKeyboard() }
    if item == .controls, !panelOpen { showsDiagnostics = false }
    withAnimation(motion) {
      panelOpen = item == .controls && !panelOpen
      typing = item == .keyboard
    }
    switch item {
    case .allWindows: stream.sendMacro(.allWindows)
    case .desktop: stream.sendMacro(.desktop)
    case .keyboard, .controls: break
    }
  }

  /// Opens the panel at how the stream does. A second tap closes it, as one on the picture does.
  private func toggleDiagnostics() {
    stream.stopScrollGlide()
    withAnimation(motion) {
      typing = false
      panelOpen = !(panelOpen && showsDiagnostics)
      showsDiagnostics = true
    }
  }

  private func closePanel() {
    stream.stopScrollGlide()
    guard panelOpen else { return }
    withAnimation(motion) { panelOpen = false }
  }

  private func rotate() {
    stream.stopScrollGlide()
    closePanel()
    rotationRefused = false
    OrientationLock.toggleOrientation { rotationRefused = true }
  }

  private func dictate() {
    stream.stopScrollGlide()
    withAnimation(motion) {
      panelOpen = false
      dictating = true
    }
  }

  /// Says why the dimmed buttons do nothing.
  private func explain() {
    let text =
      if stream.isWaitingForHost || stream.viewerId == nil || stream.phase.isEnded {
        RemoteDesktopText.string("Not connected to the computer yet.")
      } else if stream.waitingWithControl {
        String(localized: "Waiting for this display's picture…")
      } else if stream.touchLocked {
        RemoteDesktopText.string("View only is on. Turn it off in Controls.")
      } else if let name = stream.controllerName {
        RemoteDesktopText.string("\(name) is in control. To use the computer from here, take over in Controls.")
      } else {
        RemoteDesktopText.string("This phone is only watching. To use the computer, take control in Controls.")
      }
    withAnimation(motion) { hint = Hint(text: text) }
    AccessibilityNotification.Announcement(text).post()
  }

  private func disconnectAndClose() {
    stream.stop()
    onClose()
  }

  // MARK: - Notices

  private func notices(_ layout: RemoteDesktopLayout) -> some View {
    let room = layout.free
    let width = panelOpen && layout.form != .upright ? layout.panel.minX - room.minX : room.width
    let widest = min(480, width - 24)
    let column = CGRect(x: room.minX + (width - widest) / 2, y: room.minY, width: widest, height: room.height)
    let latency = CGRect(
      origin: layout.latency.origin, size: CGSize(width: Font.desktopSpace(164), height: RemoteDesktopLayout.touch))
    // Under the delay unless it stands beside them.
    let top = showsLatency && latency.intersects(column) ? latency.maxY : room.minY
    return VStack(spacing: 6) {
      if let hint {
        Text(verbatim: hint.text)
          .font(.desktop(13.5, .medium))
          .foregroundStyle(.white)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 16)
          .padding(.vertical, 10)
          .yuyuGlass(
            in: RoundedRectangle(cornerRadius: 18, style: .continuous), interactive: false, fallback: .darkOverlay
          )
          .allowsHitTesting(false)
          .transition(.opacity)
          .id(hint.id)
      }

      if let agent = stream.agentOperator, !stream.phase.isEnded {
        notice(
          Text("\(agent.agentName) is using Computer Use on this computer. Taking control will pause the agent."),
          icon: .bot, tint: Palette.switchOn
        )
        .transition(.move(edge: .top).combined(with: .opacity))
      }

      if stream.privacy.warns {
        notice(
          Text("Couldn’t cover \(host.displayName)’s screen. People nearby can still see it.", tableName: "Yuyu"),
          icon: .alert, tint: Self.warning
        )
        .transition(.move(edge: .top).combined(with: .opacity))
      }

      if let percent = stream.imageProgress {
        notice(Text("Transferring image · \(percent)%", tableName: "Yuyu"), icon: .image, tint: Palette.switchOn)
          .contentShape(Rectangle())
          .onTapGesture { stream.cancelImageTransfer() }
          .accessibilityAddTraits(.isButton)
          .accessibilityHint(Text("Cancel"))
          .accessibilityAction { stream.cancelImageTransfer() }
      }

      if let sent = stream.notice, !stream.phase.isEnded || sent.code.staysAfterEnd || sent.isReturnFailure,
        let text = noticeText(sent)
      {
        notice(
          Text(verbatim: text), icon: .alert, tint: Self.warning,
          onDismiss: stream.canDismissNotice ? { stream.dismissNotice(sent.id) } : nil,
          onTap: sent.code == .permissionLost ? { explainsPermission = true } : nil
        )
        .transition(.move(edge: .top).combined(with: .opacity))
      }

      if rotationRefused {
        notice(
          Text(
            "Couldn’t rotate the screen. Turn off Portrait Orientation Lock in Control Center, then turn your phone sideways.",
            tableName: "Yuyu"),
          icon: .alert, tint: Self.warning
        ) { rotationRefused = false }
        .transition(.move(edge: .top).combined(with: .opacity))
      }
    }
    .frame(maxWidth: 480)
    .padding(.horizontal, 12)
    .padding(.top, 8)
    .frame(width: max(0, width), alignment: .top)
    .offset(x: room.minX, y: top)
    .animation(motion, value: stream.agentOperator?.sessionId)
    .animation(motion, value: stream.privacy.warns)
    .animation(motion, value: stream.notice?.id)
    .animation(motion, value: rotationRefused)
  }

  private static let warning = Color(red: 0.96, green: 0.72, blue: 0.22)

  /// The banner about a permission is up, which has no room for where to turn it on.
  private var saysPermissionLost: Bool {
    stream.notice?.code == .permissionLost && stream.pictureNotice.banner != nil
  }

  private func notice(
    _ text: Text, icon: ImageResource, tint: Color, onDismiss: (() -> Void)? = nil, onTap: (() -> Void)? = nil
  ) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    let words =
      text
      .font(.desktop(13, .medium))
      .foregroundStyle(.white.opacity(0.95))
      .multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.vertical, 9)
    return HStack(spacing: 10) {
      Image(icon: icon)
        .font(Typography.icon(15, .semibold))
        .foregroundStyle(tint)

      if let onTap {
        Button(action: onTap) {
          words.frame(minHeight: RemoteDesktopLayout.touch).contentShape(Rectangle())
        }
        .buttonStyle(RemoteDesktopPressStyle())
      } else {
        words
      }

      if let onDismiss {
        Button(action: onDismiss) {
          Image(icon: .close)
            .font(Typography.icon(14, .semibold))
            .foregroundStyle(.white.opacity(0.8))
            .frame(width: RemoteDesktopLayout.touch, height: RemoteDesktopLayout.touch)
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .accessibilityLabel("Dismiss notice")
      }
    }
    .padding(.leading, 12)
    .padding(.trailing, onDismiss == nil ? 12 : 0)
    .yuyuGlass(in: shape, interactive: onDismiss != nil, tint: tint.opacity(0.16), fallback: .darkOverlay)
    .overlay(shape.strokeBorder(tint.opacity(0.5), lineWidth: 0.8))
  }

  // MARK: - Connection / Restriction / Ended Card

  private var showsState: Bool {
    stream.pictureNotice.card != nil || showsRouteCard || !stream.hasRenderedFrame || stream.phase == .reconnecting
      || stream.phase.isEnded || stream.isWaitingForHost
  }

  private var showsRouteCard: Bool {
    if case .restricted = stream.phase { return true }
    return stream.nodePrompt != nil
  }

  private func stateOverlay(_ layout: RemoteDesktopLayout) -> some View {
    ViewThatFits(in: .vertical) {
      stateCard {
        stateContent
        stateButtons
      }
      // The largest text makes it taller than the screen: the words scroll and the buttons stay in sight.
      stateCard {
        ScrollView {
          VStack(spacing: stateSpacing) { stateContent }.frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(minHeight: 96, idealHeight: 96)
        stateButtons
      }
      // With a screen too low for that, as on its side, everything scrolls.
      ScrollView {
        stateCard {
          stateContent
          stateButtons
        }
      }
    }
    .frame(width: layout.free.width, height: layout.free.height)
    .offset(x: layout.free.minX, y: layout.free.minY)
  }

  private var stateSpacing: CGFloat {
    if case .restricted = stream.phase, stream.nodePrompt == nil, stream.pictureNotice.card == nil { return 10 }
    return 12
  }

  private func stateCard(@ViewBuilder _ content: () -> some View) -> some View {
    VStack(spacing: stateSpacing, content: content)
      .padding(.horizontal, 22)
      .padding(.vertical, 18)
      .frame(maxWidth: showsRouteCard ? 350 : 300)
      .yuyuGlass(
        in: RoundedRectangle(cornerRadius: 20, style: .continuous), interactive: true, fallback: .darkOverlay
      )
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity)
  }

  @ViewBuilder private var stateButtons: some View {
    if let prompt = stream.nodePrompt {
      HStack(spacing: 12) {
        cardButton(Text("Don’t use")) { stream.answerNodePrompt(prompt, accepted: false) }
        cardButton(Text("Use node", tableName: "Yuyu"), prominent: true) {
          stream.answerNodePrompt(prompt, accepted: true)
        }
      }
    } else if stream.isWaitingForHost && !showsRouteCard {
      EmptyView()
    } else if stream.pictureNotice.card == .displayWaiting {
      cardButton(Text("Retry")) { stream.reconnect(bypassBackoff: true) }
    } else if let code = stream.pictureNotice.card, code.pictureMessage(hasControl: stream.waitingWithControl) != nil {
      if stream.showsWake {
        HStack(spacing: 12) {
          cardButton(Text("Wake", tableName: "Yuyu"), prominent: true) { stream.sendWake() }
            .disabled(!stream.canWake)
            .opacity(stream.canWake ? 1 : 0.55)
          if stream.offersWakeRetry {
            cardButton(Text("Retry")) { stream.reconnect(bypassBackoff: true) }
          }
        }
      } else if code.offersRetry {
        endedButtons(retryLabel: "Retry")
      }
    } else {
      switch stream.phase {
      case .restricted: endedButtons(retryLabel: "Retry")
      case .closed, .failed: endedButtons(retryLabel: "Reconnect")
      default: EmptyView()
      }
    }
  }

  @ViewBuilder private var stateContent: some View {
    if let prompt = stream.nodePrompt {
      nodeConsent(prompt)
    } else if stream.isWaitingForHost && !showsRouteCard {
      progress(Text(verbatim: host.statusLabel))
    } else if stream.pictureNotice.card == .displayWaiting {
      progress(Text("Waiting for this display's picture…"))
    } else if let code = stream.pictureNotice.card,
      let text = code.pictureMessage(hasControl: stream.waitingWithControl)
    {
      stateText(Text(verbatim: text))
    } else {
      switch stream.phase {
      case .connecting:
        progress(Text("Connecting to \(host.displayName)…"))
      case .connectingP2p:
        progress(Text("Establishing direct P2P connection to \(host.displayName)…"))
      case .reconnecting:
        progress(Text("Reconnecting…", tableName: "Yuyu"))
        if stream.canResume {
          let online = stream.connectionState.isConnected
          let update = online || host.desktopStopping ? nil : host.adminIfCreated?.updateTracker
          TimelineView(.explicit(RemoteDesktopReturn.refreshDates(update))) { tick in
            if let reason = RemoteDesktopReturn.waiting(
              for: host.displayName, online: online, stopping: host.desktopStopping, update: update, at: tick.date)
            {
              Text(verbatim: reason).font(.desktop(13, .regular)).foregroundStyle(.white.opacity(0.85))
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
          }
        }
      case .paused:
        Image(icon: .pause)
          .font(Typography.icon(24, .medium))
          .foregroundStyle(.white.opacity(0.85))
        stateText(Text("Stream paused"))
      case .live:
        progress(Text("Connecting to \(host.displayName)…"))
      case .restricted(let info):
        restrictionContent(info)
      case .closed(let reason, _):
        Image(icon: .unavailable)
          .font(Typography.icon(24, .medium))
          .foregroundStyle(.white.opacity(0.85))
        stateText(Text(verbatim: closeReasonText(reason)))
      case .failed(let message):
        Image(icon: .alertCircle)
          .font(Typography.icon(24, .medium))
          .foregroundStyle(Palette.dangerStrong)
        stateText(Text(verbatim: message.isEmpty ? String(localized: "Unable to open remote desktop.") : message))
      }
    }
  }

  @ViewBuilder private func progress(_ text: Text) -> some View {
    ProgressView().loadingInk(.white)
    stateText(text)
  }

  private func stateText(_ text: Text) -> some View {
    text
      .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
      .foregroundStyle(.white)
      .multilineTextAlignment(.center)
  }

  private func nodeConsent(_ prompt: RemoteDesktopStream.NodePrompt) -> some View {
    VStack(spacing: 12) {
      Image(icon: .shieldCheck)
        .font(Typography.icon(26, .semibold))
        .foregroundStyle(Palette.switchOn)
      Text("Use \(prompt.name) for Remote Desktop?", tableName: "Yuyu")
        .font(Typography.scaled(16, .semibold, relativeTo: .subheadline))
        .foregroundStyle(.white)
        .multilineTextAlignment(.center)
      VStack(alignment: .leading, spacing: 8) {
        Text(
          "When neither a direct nor a P2P connection gets through, this sponsored node forwards your end-to-end encrypted video. Once allowed, every connection prepares this route as well. It sees connection addresses, times and traffic volume, but cannot see your screen.",
          tableName: "Yuyu")
        Text(
          "To stop using sponsored nodes, turn on “Official nodes only” in Settings › Connection.", tableName: "Yuyu")
      }
      .font(Typography.scaled(13, .regular, relativeTo: .footnote))
      .foregroundStyle(.white.opacity(0.85))
      .fixedSize(horizontal: false, vertical: true)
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

  @ViewBuilder private func endedButtons(retryLabel: LocalizedStringKey) -> some View {
    if let previous = stream.previousNode {
      stateText(Text("Couldn’t switch nodes.", tableName: "Yuyu"))
      if stream.availableNodes.contains(where: { $0.sameRoute(as: previous) }) {
        cardButton(Text("Return to \(previous.name)", tableName: "Yuyu")) { stream.returnToPreviousNode() }
      }
    }
    HStack(spacing: 12) {
      cardButton(Text("Close"), action: disconnectAndClose)
      cardButton(Text(retryLabel), prominent: true) { stream.reconnect(bypassBackoff: true) }
    }
    .padding(.top, 4)
  }

  private func cardButton(_ name: Text, prominent: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      name
        .font(.desktop(14.5, .semibold))
        .foregroundStyle(prominent ? Palette.onFill : .white)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 18)
        .frame(minWidth: 88, minHeight: RemoteDesktopLayout.touch)
        .background(prominent ? Palette.control : .white.opacity(0.14), in: Capsule())
        .contentShape(Capsule())
    }
    .buttonStyle(RemoteDesktopPressStyle())
  }

  // MARK: - Copy

  private func stageName(_ stage: ClientDataLane.DialStage) -> String {
    switch stage {
    case .dialingDirect: String(localized: "Direct")
    case .punchingP2p: "P2P"
    case .dialingRelay: String(localized: "Relay")
    }
  }

  private func noticeText(_ notice: RemoteDesktopStream.Notice) -> String? {
    switch notice.code {
    case .uipiBlocked:
      return String(
        localized: "An elevated administrator window is blocking remote input on \(host.displayName)."
      )
    case .permissionLost:
      return stream.pictureNotice.banner
    case .displayAsleep, .noActiveDisplay, .captureFailed:
      return nil  // The state card carries the action as well as the message.
    case .encoderFallback:
      return String(localized: "Switched to compatibility video mode.")
    case .screenSaverViewOnly:
      return String(
        localized:
          "The screen saver on \(host.displayName) is on. This device only watches, so Kettu leaves it on. Turn off Only watch to close it, or wait: the picture appears by itself when it ends."
      )
    case .screenSaverProtected:
      return String(
        localized:
          "The screen saver on \(host.displayName) is on and asks for a sign-in there, so Kettu can’t close it. The picture appears by itself once someone signs in."
      )
    case .screenSaverActive:
      return String(
        localized:
          "The screen saver on \(host.displayName) is on and Kettu couldn’t close it. The picture appears by itself when it ends."
      )
    case .screenLocked:
      if notice.afterSeq != nil { return String(localized: "\(host.displayName) is locked") }
      return String(localized: "\(host.displayName) is locked. Unlock it at the computer itself.")
    case .displayWaiting:
      if stream.pictureNotice.card == .displayWaiting { return nil }
      return String(localized: "Waiting for this display's picture…")
    case .unknown where !notice.isOwn:
      return String(
        localized: "The computer sent a notice this version of the app doesn't know yet. Update the app to see it.")
    case .uipiCleared, .screenSaverCleared, .screenUnlocked, .displayReady, .privacyCovered, .privacyUncovered,
      .unknown:
      return notice.message.isEmpty ? notice.rawCode : notice.message
    }
  }

  private func closeReasonText(_ reason: RemoteDesktopCloseReason) -> String {
    switch reason {
    case .hostDisconnected:
      HostMessage("rd_owner_disconnected").text ?? String(localized: "Disconnected from \(host.displayName).")
    case .kickedByOwner:
      String(localized: "It was ended on \(host.displayName).")
    case .pluginStopped:
      String(localized: "Its screen stopped being shared on \(host.displayName).")
    case .disabled:
      String(localized: "Remote Desktop was turned off on \(host.displayName).")
    case .unknown:
      String(localized: "The connection ended.")
    }
  }
}

/// Tells which side of a phone held sideways its camera cutout is on. SwiftUI only knows that one of
/// them has it, and does not hear of the phone being turned end over end.
private struct CutoutSide: UIViewRepresentable {
  @Binding var isRight: Bool

  func makeUIView(context: Context) -> Reader { Reader() }

  func updateUIView(_ view: Reader, context: Context) {
    view.onChange = { if isRight != $0 { isRight = $0 } }
  }

  final class Reader: UIView {
    var onChange: ((Bool) -> Void)?
    private var watch: NSKeyValueObservation?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      watch = window?.windowScene?.observe(\.effectiveGeometry, options: .initial) { [weak self] _, _ in
        DispatchQueue.main.async { self?.read() }
      }
    }

    /// The interface's left is the phone's right, where its top end is then.
    private func read() {
      guard let geometry = window?.windowScene?.effectiveGeometry else { return }
      onChange?(geometry.interfaceOrientation == .landscapeLeft)
    }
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
