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
            let text = heard.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, stream.canControl else { return }
            stream.sendLiteralText(text)
            close()
          },
          onFallbackToSystem: {
            confirming = false
            voice.start(appLanguage: app.language, engineOverride: .system, isSample: app.isSample)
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
        isOpen = true
      }
    }
    .onDisappear {
      voice.onAutoFinish = nil
      voice.cancel()
    }
    .onChange(of: isOpen) { _, open in
      if open, !confirming { listen() } else if !open { close() }
    }
    .onChange(of: voice.phase) { _, phase in
      if phase == .idle, voice.pendingAppleServerConsent == nil, !confirming { isOpen = false }
    }
    .onChange(of: voice.pendingAppleServerConsent) { old, next in
      if old != nil, next == nil, voice.phase == .idle { isOpen = false }
    }
    .onChange(of: stream.canControl) { _, canControl in
      if !canControl, scenePhase == .active { close() }
    }
  }

  private func listen() {
    heard = ""
    confirming = false
    voice.start(appLanguage: app.language, isSample: app.isSample)
  }

  private func confirm(_ text: String) {
    heard = text
    confirming = true
  }

  private func close() {
    voice.cancel()
    heard = ""
    confirming = false
    isOpen = false
  }
}
