import SwiftUI
import UIKit
import YuyuKit

/// Circular microphone trigger placed beside the composer's Send button.
struct VoiceMicButton: View {
  var enabled: Bool = true
  var compactHitArea: Bool = false
  let action: () -> Void

  var body: some View {
    Button {
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
      action()
    } label: {
      ZStack {
        Circle().fill(Palette.subtle)
        Image(icon: .mic)
          .font(Typography.icon(16, .medium))
          .foregroundStyle(Palette.ink2)
      }
      .frame(width: 34, height: 34)
      .contentShape(Circle().inset(by: compactHitArea ? -2 : -5))
    }
    .buttonStyle(.plain)
    .disabled(!enabled)
    .opacity(enabled ? 1 : 0.38)
    .accessibilityLabel(Text("Voice input", tableName: "Yuyu"))
    .accessibilityHint(Text("Tap to start speaking", tableName: "Yuyu"))
  }
}

/// Live audio waveform bars driven by microphone RMS levels, honoring Reduce Motion.
struct VoiceWaveformView: View {
  let levels: [CGFloat]
  var tint: Color = Palette.control
  var maxHeight: CGFloat = 24
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    HStack(alignment: .center, spacing: 2.5) {
      ForEach(Array(levels.enumerated()), id: \.offset) { index, level in
        let effective = reduceMotion ? staticHeight(for: index) : level
        Capsule(style: .continuous)
          .fill(tint.opacity(0.38 + Double(effective) * 0.62))
          .frame(width: 2.5, height: max(4, maxHeight * effective))
          .animation(reduceMotion ? nil : .easeOut(duration: 0.09), value: level)
      }
    }
    .frame(height: maxHeight)
    .clipped()
    .accessibilityHidden(true)
  }

  private func staticHeight(for index: Int) -> CGFloat {
    let pattern: [CGFloat] = [0.28, 0.50, 0.72, 0.42, 0.85, 0.58, 0.34, 0.66]
    return pattern[index % pattern.count]
  }
}

/// Replaces the editor until the user cancels or accepts the transcript.
struct VoiceRecordingBar: View {
  let controller: VoiceInputController
  let canSendDirectly: Bool
  let onCancel: () -> Void
  let onDoneToDraft: () -> Void
  let onDirectSend: () -> Void

  private var remainingSeconds: Int {
    max(0, VoiceInputController.maxDurationSeconds - controller.elapsedSeconds)
  }

  private var nearLimit: Bool {
    remainingSeconds <= 10
  }

  private var isFinalizing: Bool {
    controller.phase == .finalizing
  }

  private var isPreparing: Bool {
    controller.phase == .preparing
  }

  private var formattedDuration: String {
    let mins = controller.elapsedSeconds / 60
    let secs = controller.elapsedSeconds % 60
    return String(format: "%d:%02d", mins, secs)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      // Top live transcript preview + subtle backend badge
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 6) {
          Circle()
            .fill(isFinalizing ? Palette.control : Palette.dangerStrong)
            .frame(width: 7, height: 7)
            .accessibilityHidden(true)
          backendLabel
            .font(Typography.scaled(12, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
          if isFinalizing {
            Text(verbatim: "·")
              .foregroundStyle(Palette.ink3)
              .accessibilityHidden(true)
            Text("Polishing…", tableName: "Yuyu")
              .font(Typography.scaled(12, .medium, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
          } else if let note = controller.statusNote {
            Text(verbatim: "·")
              .foregroundStyle(Palette.ink3)
              .accessibilityHidden(true)
            Text(note.shown)
              .font(Typography.scaled(12, .medium, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
          Spacer(minLength: 0)
        }

        ScrollViewReader { proxy in
          ScrollView(.vertical) {
            Group {
              if controller.transcript.isEmpty {
                Text(
                  isPreparing
                    ? LocalizedStringKey("Starting microphone…")
                    : LocalizedStringKey("Listening…"),
                  tableName: "Yuyu"
                )
                .foregroundStyle(Palette.faint)
              } else {
                Text(verbatim: controller.transcript)
                  .foregroundStyle(Palette.ink)
              }
            }
            .font(.callout)
            .frame(maxWidth: .infinity, alignment: .leading)
            .id("voice-transcript-end")
          }
          .frame(minHeight: 38, maxHeight: 110)
          .scrollIndicators(.hidden)
          .onChange(of: controller.transcript) { _, _ in
            proxy.scrollTo("voice-transcript-end", anchor: .bottom)
          }
        }
      }
      .padding(.horizontal, 8)
      .padding(.top, 2)

      // Bottom recording control row: Cancel | Waveform + Timer | Done | Send
      HStack(spacing: 8) {
        Button {
          UIImpactFeedbackGenerator(style: .light).impactOccurred()
          onCancel()
        } label: {
          ZStack {
            Circle().fill(Palette.subtle)
            Image(icon: .close)
              .font(Typography.icon(15, .semibold))
              .foregroundStyle(Palette.ink2)
          }
          .frame(width: 34, height: 34)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Cancel voice input", tableName: "Yuyu"))

        HStack(spacing: 8) {
          if isFinalizing || isPreparing {
            ProgressView()
              .controlSize(.small)
              .loadingInk(Palette.ink3)
          } else {
            VoiceWaveformView(levels: controller.levels, tint: nearLimit ? Palette.dangerStrong : Palette.control)
              .minimumScaleFactor(0.6)
          }
          Text(verbatim: formattedDuration)
            .font(Typography.mono(13, relativeTo: .caption))
            .monospacedDigit()
            .foregroundStyle(nearLimit ? Palette.dangerStrong : Palette.ink2)
            .accessibilityLabel(Text("Elapsed \(controller.elapsedSeconds) seconds", tableName: "Yuyu"))
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 10)
        .frame(height: 34)
        .background(Palette.subtle, in: Capsule())

        Button {
          UIImpactFeedbackGenerator(style: .light).impactOccurred()
          onDoneToDraft()
        } label: {
          ZStack {
            Circle().fill(Palette.selected)
            Image(icon: .check)
              .font(Typography.icon(16, .semibold))
              .foregroundStyle(Palette.ink)
          }
          .frame(width: 34, height: 34)
        }
        .buttonStyle(.plain)
        .disabled(isFinalizing || isPreparing)
        .opacity(isFinalizing || isPreparing ? 0.45 : 1)
        .accessibilityLabel(Text("Finish and edit", tableName: "Yuyu"))

        Button {
          UIImpactFeedbackGenerator(style: .medium).impactOccurred()
          onDirectSend()
        } label: {
          SendFace(face: canSendDirectly && !isFinalizing && !isPreparing ? .send : .idle, compactHitArea: true)
        }
        .buttonStyle(.plain)
        .disabled(!canSendDirectly || isFinalizing || isPreparing)
        .accessibilityLabel(Text("Finish and send", tableName: "Yuyu"))
      }
    }
  }

  private var backendLabel: Text {
    switch controller.backend {
    case .onDeviceSystem:
      Text("On-device", tableName: "Yuyu")
    case .appleServerSystem:
      Text("Apple speech", tableName: "Yuyu")
    case .volcengine:
      Text("Volcengine", tableName: "Yuyu")
    }
  }
}

/// Inline actionable error strip shown when voice dictation fails, with one-tap fallback to system recognition.
struct VoiceErrorBanner: View {
  let issue: VoiceInputIssue
  let onFallbackToSystem: () -> Void
  let onOpenVoiceSettings: (() -> Void)?
  let onDismiss: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 8) {
        Image(icon: .alertCircle)
          .font(Typography.icon(15, .medium))
          .foregroundStyle(Palette.dangerStrong)
          .padding(.top, 1)
        Text(verbatim: VoiceIssueText.message(for: issue))
          .font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 4)
        Button(action: onDismiss) {
          Image(icon: .close)
            .font(Typography.icon(13, .semibold))
            .foregroundStyle(Palette.ink3)
            .frame(width: 26, height: 26)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Dismiss", tableName: "Yuyu"))
      }

      HStack(spacing: 8) {
        if issue.canFallbackToSystem {
          Button {
            onFallbackToSystem()
          } label: {
            Text("Use system recognition", tableName: "Yuyu")
              .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
          }
          .buttonStyle(.secondary(.small))
        }
        if issue.opensSystemSettings {
          Button {
            if let url = URL(string: UIApplication.openSettingsURLString) {
              UIApplication.shared.open(url)
            }
          } label: {
            Text("Open Settings", tableName: "Yuyu")
              .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
          }
          .buttonStyle(.secondary(.small))
        }
        if issue.opensVoiceSettings, let onOpenVoiceSettings {
          Button(action: onOpenVoiceSettings) {
            Text("Voice settings", tableName: "Yuyu")
              .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
          }
          .buttonStyle(.plain)
          .foregroundStyle(Palette.control)
          .padding(.horizontal, 6)
        }
      }
    }
    .padding(11)
    .background(Palette.dangerTint.opacity(0.65), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(Palette.dangerStrong.opacity(0.28), lineWidth: 0.75)
    )
  }
}

/// Shared localized descriptions for `VoiceInputIssue` and `VolcengineAsrError`.
enum VoiceIssueText {
  static func message(for issue: VoiceInputIssue) -> String {
    switch issue {
    case .microphonePermissionDenied:
      return String(
        localized: "Microphone access is turned off. Allow microphone access in iOS Settings to dictate.",
        table: "Yuyu"
      )
    case .speechPermissionDenied:
      return String(
        localized: "Speech recognition permission is turned off. Allow it in iOS Settings or switch to Volcengine.",
        table: "Yuyu"
      )
    case .systemUnavailable:
      return String(
        localized:
          "System speech recognition is unavailable right now. You can configure Volcengine in Voice input settings or use keyboard dictation.",
        table: "Yuyu"
      )
    case .volcengineNotConfigured:
      return String(
        localized:
          "Volcengine credentials are not set yet. Configure them in Settings › Voice input, or use system recognition this time.",
        table: "Yuyu"
      )
    case .volcengine(let err):
      return volcengineMessage(for: err)
    case .cloudVoiceBlocked:
      return String(localized: "Your company’s settings don’t allow cloud speech recognition.", table: "Yuyu")
    case .sampleModeBlocked:
      return String(
        localized: "Volcengine streaming is disabled in Example mode. Use system recognition instead.",
        table: "Yuyu"
      )
    case .audioSessionFailed:
      return String(
        localized: "Couldn't start the microphone right now. Check if another app is using audio and try again.",
        table: "Yuyu"
      )
    }
  }

  static func volcengineMessage(for err: VolcengineAsrError) -> String {
    switch err.kind {
    case .credentials:
      return String(
        localized:
          "Volcengine rejected your credentials or Resource ID. Check your API Key or App ID/Token in Voice input settings.",
        table: "Yuyu"
      )
    case .quota:
      return String(
        localized:
          "Volcengine account quota is exhausted, overdue, or over the concurrency limit. Check your Volcengine billing console.",
        table: "Yuyu"
      )
    case .network:
      return String(
        localized: "Couldn't reach Volcengine. Check your network connection and try again.",
        table: "Yuyu"
      )
    case .invalidRequest:
      return String(
        localized: "Volcengine rejected the audio request. Verify your Resource ID matches a streaming ASR model.",
        table: "Yuyu"
      )
    case .server:
      return String(
        localized: "Volcengine returned a temporary server error. Try again or use system recognition this time.",
        table: "Yuyu"
      )
    }
  }
}

extension EnvironmentValues {
  @Entry fileprivate var voiceInputCoverage = VoiceInputCoverage()
}

private struct VoiceInputModifier: ViewModifier {
  @Bindable var controller: VoiceInputController
  @Environment(\.voiceInputCoverage) var coverage
  @Environment(AppModel.self) private var app
  let keyboard: KeyboardInsetObserver?

  func body(content: Content) -> some View {
    content.alert(
      Text("Use Apple’s speech servers?", tableName: "Yuyu"),
      isPresented: Binding(
        get: { controller.pendingAppleServerConsent != nil },
        set: { if !$0 { controller.dismissAppleServerConsent() } }
      ),
      presenting: controller.pendingAppleServerConsent
    ) { request in
      Button {
        controller.confirmAppleServerConsentAndStart(for: request)
      } label: {
        Text("Allow for this language", tableName: "Yuyu")
      }
      Button(role: .cancel) {
        controller.dismissAppleServerConsent()
      } label: {
        Text("Cancel")
      }
    } message: { request in
      let langName = ShownLanguage.localizedLanguageName(for: request.locale.identifier)
      Text(
        "On-device recognition isn’t available for \(langName) on this device. Allowing this sends audio to Apple’s servers for recognition and remembers your choice for this language.",
        tableName: "Yuyu"
      )
    }
    .onChange(of: controller.phase.isActive ? coverage : VoiceInputCoverage(), initial: true) { _, next in
      next.cancelIfCovered(controller.leavePage)
    }
    .onChange(of: ObjectIdentifier(app.account)) { _, _ in
      // A composer can survive a server switch. Its next recording belongs to the new account.
      controller.bind(to: app)
    }
    .onChange(of: app.account.account?.profile.id) { _, _ in controller.bind(to: app) }
    .onAppear {
      controller.bind(to: app)
      let anchor = keyboard
      controller.isCoveredByModal = { [weak anchor] in anchor?.isCoveredByModal == true }
    }
  }
}

extension View {
  func voiceInput(_ controller: VoiceInputController, keyboard: KeyboardInsetObserver? = nil) -> some View {
    modifier(VoiceInputModifier(controller: controller, keyboard: keyboard))
  }

  // Apply before the presentation so a sheet with its own microphone can still record.
  func coversVoiceInput(_ presented: Bool, sessionInfo: Bool = false, sideChat: Bool = false) -> some View {
    let cover = VoiceInputCoverage(sessionInfo: sessionInfo, sideChat: sideChat, otherPresentation: presented)
    return transformEnvironment(\.voiceInputCoverage) { if cover.isCovered { $0 = cover } }
  }
}

/// Dark-glass floating voice recording and editable text preview panel for Remote Desktop.
/// Dictation is previewed and confirmed before sending atomically via `remoteDesktop.input(.text)`.
struct RemoteDesktopVoicePanel: View {
  let controller: VoiceInputController
  @Binding var previewText: String
  let isPreviewing: Bool
  let onCancel: () -> Void
  let onStopToPreview: () -> Void
  let onRetryRecord: () -> Void
  let onConfirmSend: () -> Void
  let onFallbackToSystem: () -> Void

  private var formattedDuration: String {
    let mins = controller.elapsedSeconds / 60
    let secs = controller.elapsedSeconds % 60
    return String(format: "%d:%02d", mins, secs)
  }

  private var nearLimit: Bool {
    VoiceInputController.maxDurationSeconds - controller.elapsedSeconds <= 10
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if case .error(let issue) = controller.phase {
        errorView(issue)
      } else if isPreviewing {
        previewView
      } else {
        recordingView
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .yuyuGlass(
      in: RoundedRectangle(cornerRadius: 18, style: .continuous), interactive: true, tint: .black.opacity(0.65),
      fallback: .darkOverlay)
  }

  private var recordingView: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Circle()
          .fill(controller.phase == .finalizing ? Palette.switchOn : Palette.dangerStrong)
          .frame(width: 7, height: 7)
        backendTitle
          .font(.desktop(12, .medium))
          .foregroundStyle(.white.opacity(0.75))
        Spacer(minLength: 0)
        Text(verbatim: formattedDuration)
          .font(Typography.mono(12.5, relativeTo: .caption))
          .monospacedDigit()
          .foregroundStyle(nearLimit ? Color(red: 1.0, green: 0.56, blue: 0.54) : .white.opacity(0.85))
      }

      Group {
        if controller.transcript.isEmpty {
          Text("Listening…", tableName: "Yuyu")
            .foregroundStyle(.white.opacity(0.55))
        } else {
          Text(verbatim: controller.transcript)
            .foregroundStyle(.white)
        }
      }
      .font(.desktop(15))
      .lineLimit(3)
      .frame(maxWidth: .infinity, alignment: .leading)

      HStack(spacing: 12) {
        Button(action: onCancel) {
          Image(icon: .close)
            .font(Typography.icon(16, .semibold))
            .foregroundStyle(.white.opacity(0.88))
            .frame(width: RemoteDesktopLayout.touch, height: RemoteDesktopLayout.touch)
            .background(Color.white.opacity(0.14), in: Circle())
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .accessibilityLabel(Text("Cancel voice input", tableName: "Yuyu"))

        if controller.phase == .finalizing || controller.phase == .preparing {
          ProgressView().controlSize(.small).loadingInk(.white)
            .frame(maxWidth: .infinity)
        } else {
          VoiceWaveformView(
            levels: controller.levels,
            tint: nearLimit ? Color(red: 1.0, green: 0.52, blue: 0.50) : Palette.switchOn,
            maxHeight: 26
          )
          .frame(maxWidth: .infinity)
        }

        Button(action: onStopToPreview) {
          pill(Text("Done", tableName: "Yuyu"), icon: .check, prominent: true)
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .disabled(controller.phase == .finalizing || controller.phase == .preparing)
        .accessibilityLabel(Text("Stop and preview text", tableName: "Yuyu"))
      }
    }
  }

  private var previewView: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Image(icon: .mic)
          .font(Typography.icon(13, .medium))
          .foregroundStyle(Palette.switchOn)
        Text("Preview before sending to computer", tableName: "Yuyu")
          .font(.desktop(12, .medium))
          .foregroundStyle(.white.opacity(0.75))
        Spacer(minLength: 0)
      }

      TextField(
        "",
        text: $previewText,
        prompt: Text("Recognized text will appear here…", tableName: "Yuyu").foregroundStyle(.white.opacity(0.45)),
        axis: .vertical
      )
      .font(.desktop(15.5))
      .foregroundStyle(.white)
      .tint(Palette.switchOn)
      .lineLimit(1...4)
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(minHeight: RemoteDesktopLayout.touch)
      .background(Color.white.opacity(0.10), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 11, style: .continuous)
          .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.75)
      )
      .accessibilityLabel(Text("Recognized text preview", tableName: "Yuyu"))

      HStack(spacing: 8) {
        Button(action: onCancel) { pill(Text("Cancel")) }
          .buttonStyle(RemoteDesktopPressStyle())

        Button(action: onRetryRecord) { pill(Text("Retry", tableName: "Yuyu"), icon: .mic) }
          .buttonStyle(RemoteDesktopPressStyle())
          .accessibilityLabel(Text("Record again", tableName: "Yuyu"))

        let canSend = !previewText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        Button(action: onConfirmSend) {
          ViewThatFits(in: .horizontal) {
            pill(
              Text("Send to computer", tableName: "Yuyu"), icon: .send, prominent: canSend,
              fallback: .white.opacity(0.18))
            pill(Text("Send"), icon: .send, prominent: canSend, fallback: .white.opacity(0.18))
          }
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .disabled(!canSend)
        .accessibilityLabel(Text("Send to computer", tableName: "Yuyu"))
        .frame(maxWidth: .infinity, alignment: .trailing)
      }
    }
  }

  private func errorView(_ issue: VoiceInputIssue) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 8) {
        Image(icon: .alertCircle)
          .font(Typography.icon(15, .medium))
          .foregroundStyle(Color(red: 1.0, green: 0.62, blue: 0.60))
          .padding(.top, 5)
        Text(verbatim: VoiceIssueText.message(for: issue))
          .font(.desktop(13.5))
          .foregroundStyle(.white.opacity(0.95))
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.top, 5)
        Button(action: onCancel) {
          Image(icon: .close)
            .font(Typography.icon(14, .semibold))
            .foregroundStyle(.white.opacity(0.8))
            .frame(width: RemoteDesktopLayout.touch, height: RemoteDesktopLayout.touch)
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .accessibilityLabel(Text("Dismiss", tableName: "Yuyu"))
        .padding(.top, -6)
        .padding(.trailing, -8)
      }

      HStack(spacing: 8) {
        if issue.canFallbackToSystem {
          Button(action: onFallbackToSystem) {
            pill(Text("Use system recognition", tableName: "Yuyu"), prominent: true)
          }
          .buttonStyle(RemoteDesktopPressStyle())
        }
        if issue.opensSystemSettings {
          Button {
            if let url = URL(string: UIApplication.openSettingsURLString) {
              UIApplication.shared.open(url)
            }
          } label: {
            pill(Text("Open Settings", tableName: "Yuyu"))
          }
          .buttonStyle(RemoteDesktopPressStyle())
        }
      }
    }
  }

  private func pill(
    _ name: Text, icon: ImageResource? = nil, prominent: Bool = false, fallback: Color = .white.opacity(0.14)
  ) -> some View {
    HStack(spacing: 5) {
      if let icon {
        Image(icon: icon)
          .font(Typography.icon(14, .semibold))
      }
      name
        .font(.desktop(14, .semibold))
        .lineLimit(1)
        .minimumScaleFactor(0.75)
    }
    .foregroundStyle(prominent ? Palette.onFill : .white)
    .padding(.horizontal, 14)
    .frame(minWidth: 64)
    .frame(height: RemoteDesktopLayout.touch)
    .background(prominent ? Palette.control : fallback, in: Capsule())
    .contentShape(Capsule())
  }

  private var backendTitle: Text {
    switch controller.backend {
    case .onDeviceSystem: Text("On-device", tableName: "Yuyu")
    case .appleServerSystem: Text("Apple speech", tableName: "Yuyu")
    case .volcengine: Text("Volcengine", tableName: "Yuyu")
    }
  }
}
