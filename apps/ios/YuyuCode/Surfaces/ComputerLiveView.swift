import SwiftUI
import UIKit
import YuyuKit

/// Full Computer live surface pushed from the Workbench `Computer` tile (`g6-live/computer*.html`).
/// Shows the app window currently used by the session's agent with outer orange halo, live status,
/// privacy notice, tap-guard bubble, separated `Stop` / `Take over` / `Hand back` controls, and the
/// `Not in use` empty state with last-used app and D2 owner-editable Computer use switch.
struct ComputerLiveView: View {
  let session: SessionModel

  @Environment(\.scenePhase) private var scenePhase
  @State private var window = ComputerWindowStream()
  @State private var screen = UUID()
  @State private var appeared = false
  @State private var switching = false
  @State private var showDiagnostics = false
  @State private var tapBubbleLocation: CGPoint?
  @State private var lastUsedApp: String?
  @State private var lastStoppedAt: Date?
  @State private var computerUseEnabled: Bool?
  @State private var togglingSetting = false
  @State private var keyboardOpen = false
  @State private var typedText = ""
  @State private var toast: MarketToast?
  @State private var composing = false

  private var host: HostModel { session.host }
  private var sessionId: String { session.id }
  private var agentName: String { session.agentName }
  private var computer: ComputerUse? { session.session?.computer }
  private var heldByYou: Bool { window.controlling }
  private var paused: Bool { heldByYou || computer?.heldByYou == true }
  private var visible: Bool { appeared && scenePhase == .active && host.app?.lock.locked != true }
  private var watching: Bool { visible && computer != nil && host.state.isConnected }
  private struct WindowScope: Equatable {
    let welcome: Int
    let accountId: String?
  }

  private var windowScope: WindowScope? {
    guard watching else { return nil }
    return WindowScope(welcome: host.welcomeGeneration, accountId: host.app?.account.account?.profile.id)
  }

  private var canSend: Bool {
    !composing && !typedText.isEmpty && typedText.utf8.count <= 4096 && window.canType && !switching
  }
  private var isAgentUsing: Bool { computer != nil && !paused }

  private var appDisplayName: String {
    if let app = computer?.app, !app.isEmpty { return app }
    return String(localized: "an app")
  }

  private var officialOnly: Bool {
    guard case .relay(_, _, _, false) = host.reach, let reason = window.failure else { return false }
    return ["policy", "no_rd_node", "signed-out", "account_mismatch", "busy", "account-limit"].contains(reason)
  }

  var body: some View {
    Group {
      if !visible {
        Palette.desk
      } else if let computer {
        activeView(computer)
      } else {
        idleView
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .overlay(alignment: .bottom) {
      if let toast {
        MarketToastView(toast: toast) { self.toast = nil }
          .padding(.bottom, 84)
          .transition(.move(edge: .bottom).combined(with: .opacity))
          .task(id: toast.id) {
            try? await Task.sleep(for: .seconds(2.5))
            self.toast = nil
          }
      }
    }
    .animation(.easeOut(duration: 0.2), value: toast)
    .panelPage(Text("Computer"), subtitle: host.displayName, gradient: false)
    .toolbar {
      if window.image != nil {
        ToolbarItem(placement: .topBarTrailing) {
          Button {
            window.refresh()
          } label: {
            Label {
              Text("Refresh window", tableName: "Yuyu")
            } icon: {
              Image(icon: .refresh)
            }
          }
          .disabled(window.viewer.pending)
        }
      }
      if heldByYou {
        ToolbarItem(placement: .topBarTrailing) {
          Button {
            withAnimation(.snappy(duration: 0.2)) {
              keyboardOpen.toggle()
            }
          } label: {
            Label("Type in window", image: .keyboard)
          }
          .disabled(!keyboardOpen && !window.canType)
        }
      }
    }
    .onAppear {
      appeared = true
      host.screens.appear(screen, sessionId: sessionId)
    }
    .onDisappear {
      appeared = false
      leaveWindow()
      host.screens.disappear(screen)
    }
    .onChange(of: windowScope, initial: true) { _, _ in updateWindow() }
    .onChange(of: sessionId) { _, next in
      guard appeared else { return }
      host.screens.appear(screen, sessionId: next)
      updateWindow()
    }
    .onChange(of: heldByYou) { _, holding in
      if !holding { clearInput() }
    }
    .onChange(of: window.stale) { _, stale in
      if stale {
        toast = MarketToast(
          text: windowText("The picture changed. Check the latest image and try again."), ok: false)
      }
    }
    .onChange(of: window.viewer.status?.rev) { _, _ in tapBubbleLocation = nil }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification))
    { _ in
      leaveWindow()
    }
    .task {
      await loadComputerUseSetting()
      if let app = computer?.app, !app.isEmpty { lastUsedApp = app }
    }
    .onChange(of: computer) { old, next in
      if old?.heldByYou == true && next?.heldByYou != true {
        window.revoke()
        window.refresh()
      }
      if let app = next?.app, !app.isEmpty {
        lastUsedApp = app
      } else if old != nil && next == nil {
        lastStoppedAt = .now
        keyboardOpen = false
        tapBubbleLocation = nil
      }
    }
  }

  // MARK: Active computer use

  private func activeView(_ computer: ComputerUse) -> some View {
    VStack(spacing: 0) {
      // Context row: app badge + app name + Live pill
      HStack(spacing: 8) {
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(Palette.subtle)
          .frame(width: 26, height: 26)
          .overlay {
            Image(icon: .apps).font(Typography.icon(14)).foregroundStyle(Palette.iconInk)
          }
        Text(verbatim: appDisplayName)
          .font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
        Spacer(minLength: 8)
        if window.image != nil {
          if let route = window.route {
            Text(verbatim: route.windowLabel)
              .font(Typography.scaled(12, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
          LiveStatusPill(blue: heldByYou)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .background(Palette.app)
      .overlay(alignment: .bottom) { Rectangle().fill(Palette.lineSubtle).frame(height: 0.5) }

      GeometryReader { _ in
        ZStack {
          SurfaceDiagonalTray()

          VStack(spacing: 14) {
            Spacer(minLength: 10)
            windowFrame
              .padding(.horizontal, 16)

            if window.image != nil {
              if window.reason != nil {
                Text(verbatim: window.message)
                  .font(Typography.scaled(13, relativeTo: .footnote))
                  .foregroundStyle(Palette.ink2)
                  .multilineTextAlignment(.center)
                  .padding(.horizontal, 24)
              } else {
                statusCapsule(computer)
              }
            }

            // Privacy note
            HStack(spacing: 6) {
              Image(icon: .eye).font(Typography.icon(14))
              Text("Only the window \(agentName) uses shows here. Your other windows stay out of it.")
                .multilineTextAlignment(.center)
            }
            .font(Typography.scaled(12.5, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .padding(.horizontal, 28)

            Spacer(minLength: 10)
          }

          if let loc = tapBubbleLocation, isAgentUsing, window.canTakeOver {
            SurfaceTapGuardBubble(
              title: Text("\(agentName) is using it"),
              detail: Text("Take over to click and type in it yourself."),
              busy: switching,
              onTakeOver: {
                tapBubbleLocation = nil
                window.takeOver()
              },
              onDismiss: {
                withAnimation(.easeOut(duration: 0.15)) { tapBubbleLocation = nil }
              }
            )
            .position(loc)
            .transition(.scale(scale: 0.92).combined(with: .opacity))
          }
        }
      }
      .coordinateSpace(name: "windowTray")
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 8) {
        if keyboardOpen && heldByYou {
          if typedText.utf8.count > 4096 {
            Text("Send up to 4,096 bytes at a time.", tableName: "Yuyu").font(.footnote).foregroundStyle(Palette.ink2)
          }
          typingInputBar
        }
        if heldByYou {
          SurfaceOperatorCard(
            mode: .you(
              title: Text("You’re using \(appDisplayName)", tableName: "Yuyu"),
              subtitle: Text("Tap Hand back when you’re done", tableName: "Yuyu"),
              busy: switching,
              onHandBack: { Task { await handBack() } }
            )
          )
        } else if paused && host.state.isConnected {
          SurfaceOperatorCard(
            mode: .paused(
              title: Text("Paused for you", tableName: "Yuyu"),
              subtitle: Text(
                "\(agentName) is waiting. Hand back to let the agent continue, or take over again.", tableName: "Yuyu"),
              busy: switching || window.viewer.pending,
              onHandBack: { Task { await handBack() } },
              canTakeOver: window.canTakeOver,
              onTakeOver: { window.takeOver() }
            )
          )
        } else if window.reason != "host_offline" {
          SurfaceOperatorCard(
            mode: .agent(
              title: Text("\(agentName) is using \(appDisplayName)"),
              subtitle: operatorSubtitle,
              busy: switching || window.viewer.pending,
              onStop: { Task { await stopUsing() } },
              canTakeOver: window.canTakeOver,
              onTakeOver: { window.takeOver() }
            )
          )
          .disabled(!host.state.isConnected)
        }
      }
    }
  }

  private var operatorSubtitle: Text {
    if window.viewer.pending { return Text("Waiting for control…", tableName: "Yuyu") }
    if window.image == nil { return Text("Takeover requires a current window image", tableName: "Yuyu") }
    return window.canTakeOver
      ? Text("Take over to click and type in it yourself") : Text("Viewing only", tableName: "Yuyu")
  }

  @ViewBuilder private var windowFrame: some View {
    if let image = window.image, let seq = window.sequence {
      let requestId = window.viewer.requestId
      let radius: CGFloat = heldByYou ? 4 : 8
      Image(uiImage: image)
        .resizable()
        .scaledToFit()
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        .surfaceOuterHalo(active: isAgentUsing, radius: radius)
        .shadow(color: .black.opacity(0.08), radius: 14, y: 4)
        .overlay {
          // Measure the fitted image itself. The tray and all letterboxing are outside this gesture.
          GeometryReader { bounds in
            Color.clear.contentShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
              .onTapGesture { point in
                guard bounds.size.width > 0, bounds.size.height > 0 else { return }
                if heldByYou && !switching {
                  window.click(seq: seq, u: point.x / bounds.size.width, v: point.y / bounds.size.height)
                } else if isAgentUsing && window.canTakeOver {
                  withAnimation(.snappy(duration: 0.18)) {
                    tapBubbleLocation = CGPoint(
                      x: min(max(point.x + 16, 130), max(130, bounds.size.width - 98)),
                      y: max(80, (bounds.frame(in: .named("windowTray")).midY)))
                  }
                }
              }
          }
        }
        .task(id: "\(requestId)-\(seq)") {
          await Task.yield()
          if !Task.isCancelled { window.displayed(seq, requestId: requestId) }
        }
    } else {
      ViewThatFits(in: .vertical) {
        connectionCard
        ScrollView { connectionCard }
      }
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.line, lineWidth: 0.5))
      .shadow(color: .black.opacity(0.05), radius: 8, y: 2)
    }
  }

  private var connectionCard: some View {
    VStack(spacing: 12) {
      if let name = window.pendingNodeName {
        Image(icon: .shieldCheck).font(Typography.icon(26)).foregroundStyle(Palette.switchOn)
        Text("Send window images through \(name)?", tableName: "Yuyu")
          .font(Typography.scaled(16, .semibold, relativeTo: .subheadline))
        Text(
          "When neither a direct nor a P2P connection gets through, this sponsored node forwards your end-to-end encrypted video. Once allowed, every connection prepares this route as well. It sees connection addresses, times and traffic volume, but cannot see your screen.",
          tableName: "Yuyu")
        Text(
          "To stop using sponsored nodes, turn on “Official nodes only” in Settings › Connection.", tableName: "Yuyu")
        HStack(spacing: 12) {
          Button("Cancel", role: .cancel) { window.resolveNode(false) }.buttonStyle(.bordered)
          Button {
            window.resolveNode(true)
          } label: {
            Text("Use node", tableName: "Yuyu").foregroundStyle(Palette.onFill)
          }
          .buttonStyle(.borderedProminent).tint(Palette.control)
        }
        .buttonBorderShape(.capsule)
      } else if let reason = window.failure {
        Image(icon: .eye).font(Typography.icon(24)).foregroundStyle(Palette.ink3)
        (reason == "host_offline"
          ? Text("Disconnected from the computer", tableName: "Yuyu")
          : Text("Window unavailable", tableName: "Yuyu"))
          .font(Typography.scaled(16, .semibold, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
        if officialOnly {
          Text(
            "Only the official relay is connected. It cannot carry window images. Try the same local network or a VPN.",
            tableName: "Yuyu")
        }
        Text(verbatim: window.message)
        Text(verbatim: officialOnly ? "relay_restricted · " + reason : reason)
          .font(Typography.scaled(12, relativeTo: .caption).monospaced())
          .foregroundStyle(Palette.ink3)
        if let failure = window.routeFailure {
          let diagnosis = ViewerRouteDiagnostics(host: host)
          DisclosureGroup("Stream diagnostics", isExpanded: $showDiagnostics) {
            VStack(alignment: .leading, spacing: 5) {
              Text(verbatim: diagnosis.directDiagnosis(failure.direct))
              Text(verbatim: diagnosis.peerDiagnosis(failure.peer, reason: window.peerFailure))
              Text(verbatim: diagnosis.relayDiagnosis(failure.relay))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .multilineTextAlignment(.leading)
            .foregroundStyle(Palette.ink2)
          }
          .font(Typography.scaled(12.5, relativeTo: .caption))
        }
        if watching && reason != "forbidden" && reason != "idle" {
          Button("Retry") { updateWindow() }
            .buttonStyle(.bordered).buttonBorderShape(.capsule)
        }
      } else {
        if window.reason == nil {
          DotMatrix(phase: .chase, size: 22, tint: Palette.paneAgent)
        } else {
          Image(icon: .apps).font(Typography.icon(24)).foregroundStyle(Palette.ink3)
        }
        Text(verbatim: window.message)
          .font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
      }
    }
    .multilineTextAlignment(.center)
    .font(Typography.scaled(14, relativeTo: .subheadline))
    .foregroundStyle(Palette.ink2)
    .padding(.horizontal, 20)
    .padding(.vertical, 24)
    .frame(maxWidth: .infinity, minHeight: 176)
    .fixedSize(horizontal: false, vertical: true)
  }

  private func statusCapsule(_ computer: ComputerUse) -> some View {
    HStack(spacing: 7) {
      if paused {
        Image(icon: .pause).font(Typography.icon(13)).foregroundStyle(Palette.ink3)
        Text("Paused for you", tableName: "Yuyu")
          .foregroundStyle(Palette.ink3)
      } else {
        DotMatrix(phase: .chase, size: 12, tint: Palette.paneAgent)
        Text(computer.action == "read" ? "Reading window" : "Using app")
          .fontWeight(.semibold)
          .foregroundStyle(Palette.ink)
        Text(verbatim: "· \(appDisplayName)")
          .foregroundStyle(Palette.ink3)
      }
    }
    .font(Typography.scaled(13, relativeTo: .footnote))
    .padding(.horizontal, 14)
    .frame(height: 32)
    .background(Palette.card, in: Capsule())
    .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
    .shadow(color: .black.opacity(0.05), radius: 8, y: 2)
  }

  private var typingInputBar: some View {
    HStack(spacing: 8) {
      WindowTextField(
        placeholder: String(localized: "Type into \(appDisplayName)…"), text: $typedText,
        composing: $composing, onSubmit: sendTypedText)
      Button {
        sendTypedText()
      } label: {
        Image(icon: .send)
          .font(Typography.icon(17))
          .foregroundStyle(canSend ? Palette.primaryInk : Palette.disabled)
          .frame(width: 34, height: 34)
      }
      .buttonStyle(.plain)
      .disabled(!canSend)
    }
    .padding(.leading, 14)
    .padding(.trailing, 6)
    .frame(height: 44)
    .background(Palette.card, in: Capsule())
    .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
    .padding(.horizontal, 12)
  }

  // MARK: Not in use (`computer-idle.html`)

  private var idleView: some View {
    ScrollView {
      VStack(spacing: 0) {
        VStack(spacing: 10) {
          Tile(icon: .cursor, size: .large, white: true)
          Text("\(agentName) isn’t using the computer")
            .font(Typography.scaled(18, .semibold, relativeTo: .headline))
            .foregroundStyle(Palette.ink)
            .padding(.top, 4)
          Text(
            "When an agent in this session uses an app on \(host.displayName), that one window shows here live, and you can take over."
          )
          .font(Typography.scaled(14, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
        }
        .padding(.horizontal, 36)
        .padding(.top, 76)

        VStack(spacing: 0) {
          if let lastUsedApp {
            HStack(spacing: 12) {
              Image(icon: .clock).font(Typography.icon(19)).foregroundStyle(Palette.iconInk)
              VStack(alignment: .leading, spacing: 2) {
                Text("Last used \(lastUsedApp)")
                  .font(Typography.body)
                  .foregroundStyle(Palette.ink)
                if let lastStoppedAt {
                  Text("Stopped using the computer at \(lastStoppedAt.formatted(date: .omitted, time: .shortened))")
                    .font(Typography.scaled(12.5, relativeTo: .footnote))
                    .foregroundStyle(Palette.ink3)
                }
              }
              Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            Rectangle().fill(Palette.lineSubtle).frame(height: 0.5).padding(.leading, 48)
          }

          HStack(spacing: 12) {
            Image(icon: .cursor).font(Typography.icon(19)).foregroundStyle(Palette.iconInk)
            Text("Computer use on \(host.displayName)")
              .font(Typography.body)
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            Spacer(minLength: 8)
            if let enabled = computerUseEnabled {
              Toggle(
                "",
                isOn: Binding(
                  get: { enabled },
                  set: { next in Task { await toggleComputerUse(next) } }
                )
              )
              .labelsHidden()
              .toggleStyle(SoftToggleStyle())
              .disabled(togglingSetting || !host.state.isConnected)
            } else {
              NavigationLink {
                PermissionsPage(host: host)
              } label: {
                HStack(spacing: 4) {
                  Text(host.admin.settings?.effectiveComputerUse.enabled == true ? "On" : "Off")
                    .font(Typography.scaled(14.5, relativeTo: .subheadline))
                    .foregroundStyle(Palette.ink3)
                  Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.faint)
                }
              }
              .buttonStyle(.plain)
            }
          }
          .padding(.horizontal, 16)
          .frame(minHeight: 50)
        }
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
        .padding(.horizontal, 16)
        .padding(.top, 28)

        Text(
          "Only one session uses the computer at a time. Its owner can change Computer use from here; the macOS permissions are set on the Mac itself."
        )
        .font(Typography.scaled(12.5, relativeTo: .footnote))
        .foregroundStyle(Palette.ink3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 22)
        .padding(.top, 10)
      }
      .padding(.bottom, 32)
    }
    .background(Palette.desk)
  }

  // MARK: Actions

  private func loadComputerUseSetting() async {
    guard host.state.isConnected else { return }
    if let settings = try? await host.client.hostSettings() {
      computerUseEnabled = settings.effectiveComputerUse.enabled
    } else if let cached = host.admin.settings {
      computerUseEnabled = cached.effectiveComputerUse.enabled
    }
  }

  private func toggleComputerUse(_ next: Bool) async {
    let previous = computerUseEnabled
    computerUseEnabled = next
    togglingSetting = true
    defer { togglingSetting = false }
    do {
      let updated = try await host.client.setComputerUseEnabled(next)
      computerUseEnabled = updated.effectiveComputerUse.enabled
    } catch {
      computerUseEnabled = previous
      toast = MarketToast(
        text: String(localized: "Change Computer use in Settings on \(host.displayName)."), ok: false)
    }
  }

  private func stopUsing() async {
    guard host.state.isConnected, visible, !switching else { return }
    switching = true
    defer { switching = false }
    do {
      try await host.client.stopComputer(sessionId)
    } catch {
      toast = MarketToast(text: host.words(for: error) ?? error.localizedDescription, ok: false)
    }
  }

  private func clearInput() {
    keyboardOpen = false
    composing = false
    typedText = ""
    tapBubbleLocation = nil
  }

  private func leaveWindow() {
    clearInput()
    window.stop()
  }

  private func updateWindow() {
    clearInput()
    showDiagnostics = false
    if watching {
      window.start(host, sessionId: sessionId)
    } else {
      window.stop(visible && computer != nil ? "host_offline" : nil)
    }
  }

  private func handBack() async {
    guard paused, host.state.isConnected, !switching, visible else { return }
    switching = true
    clearInput()
    window.revoke()
    defer { switching = false }
    do {
      try await host.client.handBackComputer(sessionId)
      window.refresh()
    } catch {
      updateWindow()
      toast = MarketToast(text: host.words(for: error) ?? error.localizedDescription, ok: false)
    }
  }

  private func sendTypedText() {
    if canSend && window.type(typedText) { typedText = "" }
  }
}

/// A pending input-method candidate belongs to the keyboard, never to the host.
private struct WindowTextField: UIViewRepresentable {
  let placeholder: String
  @Binding var text: String
  @Binding var composing: Bool
  let onSubmit: () -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UITextField {
    let field = UITextField()
    field.placeholder = placeholder
    field.textColor = UIColor(Palette.ink)
    field.font = .preferredFont(forTextStyle: .body)
    field.autocorrectionType = .no
    field.autocapitalizationType = .none
    field.returnKeyType = .send
    field.delegate = context.coordinator
    field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
    DispatchQueue.main.async { [weak field] in
      if field?.window != nil { field?.becomeFirstResponder() }
    }
    return field
  }

  func updateUIView(_ field: UITextField, context: Context) {
    context.coordinator.parent = self
    if field.markedTextRange == nil && field.text != text { field.text = text }
  }

  final class Coordinator: NSObject, UITextFieldDelegate {
    var parent: WindowTextField
    init(_ parent: WindowTextField) { self.parent = parent }

    @objc func changed(_ field: UITextField) {
      parent.composing = field.markedTextRange != nil
      if !parent.composing { parent.text = field.text ?? "" }
    }

    func textFieldShouldReturn(_ field: UITextField) -> Bool {
      guard field.markedTextRange == nil else { return true }
      changed(field)
      parent.onSubmit()
      return false
    }
  }
}
