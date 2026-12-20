#if DEBUG
  import SwiftUI
  import YuyuKit

  /// Debug-only gallery scenes for inspecting and capturing simulator screenshots of the voice
  /// recording bar and Remote Desktop voice preview in light/dark themes and EN/ZH locales.
  /// - `-KettuGallery voice-composer`: live recording bar inside the session composer tray
  /// - `-KettuGallery voice-desktop`: Remote Desktop dark-glass toolbar with voice text preview
  struct VoiceGallery: View {
    let scene: String
    @State private var controller = VoiceInputController()
    @State private var desktopPreviewText = ""

    private var isChinese: Bool {
      let lang =
        ShownLanguage.code ?? Bundle.main.preferredLocalizations.first ?? Locale.preferredLanguages.first ?? "en"
      return lang.lowercased().hasPrefix("zh")
    }

    var body: some View {
      Group {
        if scene == "voice-desktop" {
          remoteDesktopPreview
        } else {
          composerPreview
        }
      }
      .onAppear {
        let sample =
          isChinese
          ? "帮我把登录接口的超时重试改成指数退避，最多重试 3 次，然后补一个单元测试。"
          : "Update the sign-in retry logic to use exponential backoff with up to 3 attempts, then add a unit test."
        controller.showPreviewRecording(transcript: sample, elapsedSeconds: 12, backend: .volcengine)
        desktopPreviewText =
          isChinese
          ? "把 WebSocket 连接超时改成 30 秒。"
          : "Set the WebSocket connection timeout to 30 seconds."
      }
    }

    private var composerPreview: some View {
      NavigationStack {
        ZStack(alignment: .bottom) {
          ScrollView {
            VStack(alignment: .leading, spacing: 14) {
              Text(
                isChinese
                  ? "当前会话已就绪。你可以直接用语音描述需求，识别文字会实时出现，支持先编辑再发送或一键直发。"
                  : "Session is ready. Dictate your prompt with live streaming transcription, then edit before sending or tap Send directly."
              )
              .font(.callout)
              .foregroundStyle(Palette.ink2)
              .padding(14)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .padding(16)
            .padding(.bottom, 180)
          }
          .background(Palette.app)

          ComposerTray(dimmed: false, folded: false) {
            VoiceRecordingBar(
              controller: controller,
              canSendDirectly: true,
              onCancel: {},
              onDoneToDraft: {},
              onDirectSend: {}
            )
          } row: {
            HStack(spacing: 6) {
              Image(icon: .laptop)
                .font(Typography.icon(13, .medium))
                .foregroundStyle(Palette.ink3)
              Text(verbatim: "MacBook Pro · yuyu-code")
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
              Spacer(minLength: 0)
              Text(verbatim: "Claude Code")
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
            }
          }
        }
        .navigationTitle(isChinese ? "修复重试逻辑" : "Fix retry logic")
        .navigationBarTitleDisplayMode(.inline)
      }
    }

    private var remoteDesktopPreview: some View {
      ZStack {
        // The real toolbar keeps its dark overlay over either desktop appearance.
        Palette.app.ignoresSafeArea()
        VStack(alignment: .leading, spacing: 10) {
          // Top host HUD pill
          HStack(spacing: 7) {
            Circle().fill(Color.green).frame(width: 8, height: 8)
            Text(verbatim: "MacBook Pro")
              .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
              .foregroundStyle(.white)
            Text(verbatim: "LAN")
              .font(Typography.mono(9.5, relativeTo: .caption2))
              .foregroundStyle(.white.opacity(0.9))
              .padding(.horizontal, 5)
              .padding(.vertical, 1)
              .background(Color.white.opacity(0.15), in: Capsule())
            Text(verbatim: "60 fps · 8 ms")
              .font(Typography.mono(10.5, relativeTo: .caption2))
              .foregroundStyle(.white.opacity(0.7))
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 7)
          .background(.black.opacity(0.78), in: Capsule())
          .padding(.horizontal, 12)
          .padding(.top, 10)

          // Simulated remote desktop terminal window
          VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
              Circle().fill(Color(red: 1.0, green: 0.37, blue: 0.34)).frame(width: 10, height: 10)
              Circle().fill(Color(red: 1.0, green: 0.74, blue: 0.18)).frame(width: 10, height: 10)
              Circle().fill(Color(red: 0.15, green: 0.79, blue: 0.25)).frame(width: 10, height: 10)
              Text(verbatim: "zsh — yuyu-code")
                .font(Typography.mono(11, relativeTo: .caption2))
                .foregroundStyle(.white.opacity(0.6))
                .padding(.leading, 6)
            }
            .padding(.bottom, 6)
            Text(verbatim: "$ git status -sb")
              .font(Typography.mono(12.5, relativeTo: .caption))
              .foregroundStyle(Color(red: 0.52, green: 0.86, blue: 1.0))
            Text(verbatim: "## dev...origin/dev\n M src/remote-host/ws.ts")
              .font(Typography.mono(12.5, relativeTo: .caption))
              .foregroundStyle(.white.opacity(0.85))
            Text(verbatim: "$ ▌")
              .font(Typography.mono(12.5, relativeTo: .caption))
              .foregroundStyle(.white)
          }
          .padding(14)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(Color.black.opacity(0.87), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .strokeBorder(Color.white.opacity(0.14), lineWidth: 0.75)
          )
          .padding(.horizontal, 16)
          .padding(.top, 20)

          Spacer(minLength: 0)

          VStack(spacing: 8) {
            RemoteDesktopVoicePanel(
              controller: controller,
              previewText: $desktopPreviewText,
              isPreviewing: true,
              onCancel: {},
              onStopToPreview: {},
              onRetryRecord: {},
              onConfirmSend: {},
              onFallbackToSystem: {}
            )

            // Matching Remote Desktop expanded toolbar row showing the new Voice button
            HStack(spacing: 6) {
              HStack(spacing: 5) {
                Image(icon: .mic).font(Typography.icon(13.5, .medium))
                Text("Voice", tableName: "Yuyu").font(Typography.scaled(12.5, .medium, relativeTo: .caption))
              }
              .foregroundStyle(.white)
              .padding(.horizontal, 11)
              .frame(height: 32)
              .background(Palette.switchOn.opacity(0.75), in: Capsule())
              .overlay(Capsule().strokeBorder(Color.white.opacity(0.45), lineWidth: 0.65))

              HStack(spacing: 5) {
                Image(icon: .keyboard).font(Typography.icon(13.5, .medium))
                Text("Keyboard").font(Typography.scaled(12.5, .medium, relativeTo: .caption))
              }
              .foregroundStyle(.white.opacity(0.92))
              .padding(.horizontal, 11)
              .frame(height: 32)
              .background(Color.white.opacity(0.11), in: Capsule())

              HStack(spacing: 5) {
                Image(icon: .cursor).font(Typography.icon(13.5, .medium))
                Text("Trackpad").font(Typography.scaled(12.5, .medium, relativeTo: .caption))
              }
              .foregroundStyle(.white.opacity(0.92))
              .padding(.horizontal, 11)
              .frame(height: 32)
              .background(Color.white.opacity(0.11), in: Capsule())

              Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .yuyuGlass(
              in: RoundedRectangle(cornerRadius: 20, style: .continuous), interactive: true, tint: .black.opacity(0.65),
              fallback: .darkOverlay)
          }
          .environment(\.colorScheme, .dark)
          .padding(.horizontal, 12)
          .padding(.bottom, 10)
        }
      }

    }
  }
#endif
