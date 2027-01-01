import SwiftUI
import YuyuKit

/// Dictation for the computer: what was heard is shown first, and goes there once it is confirmed.
struct RemoteDesktopVoice: View {
  let stream: RemoteDesktopStream
  @Binding var isOpen: Bool

  @Environment(\.scenePhase) private var scenePhase
  @Environment(AppModel.self) private var app
  @State private var voice = VoiceInputController()
  @State private var heard = ""
  @State private var confirming = false
  @State private var previewOwner: PairingAccount?

  private var ownsPreview: Bool {
    previewOwner?.isCurrent == true && previewOwner === app.account.pairingAccount
  }

  var body: some View {
    ZStack {
      if isOpen, stream.canControl {
        RemoteDesktopVoicePanel(
          controller: voice,
          previewText: $heard,
          isPreviewing: confirming,
          onCancel: close,
          onStopToPreview: {
            Task { @MainActor in
              let text = await voice.finish()
              if !text.isEmpty, voice.phase == .idle, isOpen { confirm(text) }
            }
          },
          onRetryRecord: {
            listen()
          },
          onConfirmSend: {
            guard ownsPreview else { return abandon() }
            let text = heard.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, stream.canControl else { return }
            stream.sendLiteralText(text)
            close()
          },
          onFallbackToSystem: {
            listen(engine: .system)
          }
        )
        .frame(maxWidth: 480)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    .voiceInput(voice)
    .onAppear {
      voice.onAutoFinish = { text in
        confirm(text)
        if confirming { isOpen = true }
      }
    }
    .onDisappear {
      voice.onAutoFinish = nil
      if confirming && !ownsPreview { abandon() } else { voice.leavePage() }
    }
    .onChange(of: isOpen) { _, open in
      if open, !confirming { listen() } else if !open { abandon() }
    }
    .onChange(of: voice.phase) { _, phase in
      if phase == .idle, voice.pendingAppleServerConsent == nil, !confirming { isOpen = false }
    }
    .onChange(of: voice.pendingAppleServerConsent != nil) { _, pending in
      if !pending, voice.phase == .idle { isOpen = false }
    }
    .onChange(of: ObjectIdentifier(app.account)) { _, _ in abandon() }
    .onChange(of: app.account.account?.profile.id) { _, _ in abandon() }
    .onChange(of: stream.canControl) { _, canControl in
      if !canControl, scenePhase == .active { abandon() }
    }
    // Another device can take over while something covers the app, when nothing above says so.
    .onChange(of: stream.lostControl) { _, lost in
      if lost { abandon() }
    }
  }

  private func listen(engine: VoiceInputEngine? = nil) {
    previewOwner = app.account.pairingAccount
    heard = ""
    confirming = false
    voice.start(appLanguage: app.language, engineOverride: engine, isSample: app.isSample)
  }

  private func confirm(_ text: String) {
    heard = text
    confirming = true
    if !ownsPreview { abandon() }
  }

  private func abandon() {
    // A desktop preview has no local draft. Never forward it to another sign-in.
    if app.teamInstancesEnabled && confirming && !ownsPreview && !heard.isEmpty {
      VoiceInputController.reportInterruptedText(in: app)
    }
    voice.leavePage()
    reset()
  }

  private func close() {
    voice.cancel()
    reset()
  }

  private func reset() {
    previewOwner = nil
    heard = ""
    confirming = false
    isOpen = false
  }
}
