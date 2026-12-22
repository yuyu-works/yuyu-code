import SwiftUI
import YuyuKit

/// Per-status alert sound configuration under Settings › Notifications › Sounds:
/// - 5 status categories (approval/prompts, turn finished, errors/limits, Bot, subtask/routine)
/// - Desktop's 5 subtle tones (Glass, Pop, Tink, Chime, Basso) plus System default and Muted
/// - Independent preview button per category
/// - Follows the active theme's sound by default when present; manual per-category choices always win
/// - Security/pairing alerts remain fixed on the iOS system default sound.
struct NotificationSoundsView: View {
  @Environment(ThemeStore.self) private var themes
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var themeSounds = ThemeSoundManager.shared
  @State private var playingScenario: YuyuNotificationSoundScenario?
  @State private var previewTask: Task<Void, Never>?

  var body: some View {
    let notifications = NotificationsModel.shared
    let _ = themeSounds.revision
    let _ = themes.generation
    let hasThemeSounds = themeSounds.hasAnyActiveThemeSound

    Form {
      Section {
        ForEach(YuyuNotificationSoundScenario.displayOrder, id: \.self) { scenario in
          soundRow(for: scenario, notifications: notifications)
        }
      } header: {
        Text("By status")
      } footer: {
        FormFootnoteMark {
          if hasThemeSounds {
            Text(
              "Unchanged categories follow the active theme (\(themes.activeThemeName)). Picking a tone overrides that category."
            )
          } else {
            Text(
              "When an installed theme includes sounds, unchanged categories follow the theme by default."
            )
          }
          Text("Security notifications such as device pairing requests always use the system default sound.")
        }
      }

      if notifications.hasCustomSoundOverrides {
        Section {
          Button {
            stopPreview()
            notifications.resetSoundOverrides()
          } label: {
            Text("Reset to defaults")
              .foregroundStyle(Palette.primaryInk)
              .frame(maxWidth: .infinity)
          }
        }
      }
    }
    .formPage(Text("Sounds"))
    .onDisappear {
      stopPreview()
    }
  }

  private func soundRow(
    for scenario: YuyuNotificationSoundScenario,
    notifications: NotificationsModel
  ) -> some View {
    let override = notifications.soundOverride(for: scenario)
    let themeHasSound = themeSounds.hasActiveThemeSound(for: scenario)
    let isMuted = isEffectivelyMuted(scenario, override: override, themeHasSound: themeHasSound)
    let isPlaying = playingScenario == scenario

    // The largest text sizes leave no room beside the label, so the tone goes under it.
    let row =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 10))
    return row {
      TwoLineLabel(title: Text(scenario.title), note: Text(scenario.note), icon: scenario.icon)
        .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: 10) {
        toneMenu(for: scenario, override: override, themeHasSound: themeHasSound, notifications: notifications)
        if typeSize.isAccessibilitySize { Spacer(minLength: 8) }
        previewButton(for: scenario, isMuted: isMuted, isPlaying: isPlaying, notifications: notifications)
      }
      .layoutPriority(1)
    }
  }

  private func toneMenu(
    for scenario: YuyuNotificationSoundScenario,
    override: KettuNotificationSoundPreset?,
    themeHasSound: Bool,
    notifications: NotificationsModel
  ) -> some View {
    Menu {
      if themeHasSound {
        Button {
          selectOverride(nil, for: scenario, notifications: notifications)
        } label: {
          menuItemLabel(String(localized: "Follow theme"), selected: override == nil)
        }
        Divider()
      }

      ForEach(KettuNotificationSoundPreset.builtInTones) { preset in
        let isSelected =
          if let override {
            override == preset
          } else {
            !themeHasSound && scenario.defaultPreset == preset
          }
        Button {
          let stored: KettuNotificationSoundPreset? =
            (!themeHasSound && preset == scenario.defaultPreset) ? nil : preset
          selectOverride(stored, for: scenario, notifications: notifications)
        } label: {
          menuItemLabel(preset.displayName, selected: isSelected)
        }
      }

      Divider()

      Button {
        selectOverride(.system, for: scenario, notifications: notifications)
      } label: {
        menuItemLabel(KettuNotificationSoundPreset.system.displayName, selected: override == .system)
      }

      let mutedSelected =
        if let override {
          override == .muted
        } else {
          !themeHasSound && scenario.defaultPreset == .muted
        }
      Button {
        let stored: KettuNotificationSoundPreset? =
          (!themeHasSound && scenario.defaultPreset == .muted) ? nil : .muted
        selectOverride(stored, for: scenario, notifications: notifications)
      } label: {
        menuItemLabel(KettuNotificationSoundPreset.muted.displayName, selected: mutedSelected)
      }
    } label: {
      MenuValue(
        text: Text(verbatim: selectionLabel(for: scenario, override: override, themeHasSound: themeHasSound)))
    }
    .accessibilityLabel(Text("Sound for \(String(localized: scenario.title))"))
  }

  private func previewButton(
    for scenario: YuyuNotificationSoundScenario,
    isMuted: Bool,
    isPlaying: Bool,
    notifications: NotificationsModel
  ) -> some View {
    Button {
      runPreview(for: scenario, notifications: notifications)
    } label: {
      Image(icon: isPlaying ? .volumeUp : .play)
        .font(Typography.icon(13, .semibold))
        .foregroundStyle(isPlaying ? Palette.control : (isMuted ? Palette.faint : Palette.ink2))
        .frame(width: 30, height: 30)
        .background(
          Circle().fill(isPlaying ? Palette.control.opacity(0.14) : Palette.subtle)
        )
        .contentShape(Circle())
    }
    .buttonStyle(.borderless)
    .disabled(isMuted)
    .accessibilityLabel(
      isMuted
        ? Text("\(String(localized: scenario.title)): Muted")
        : Text("Preview sound for \(String(localized: scenario.title))"))
  }

  @ViewBuilder
  private func menuItemLabel(_ title: String, selected: Bool) -> some View {
    if selected {
      Label(title, systemImage: "checkmark")
    } else {
      Text(verbatim: title)
    }
  }

  private func isEffectivelyMuted(
    _ scenario: YuyuNotificationSoundScenario,
    override: KettuNotificationSoundPreset?,
    themeHasSound: Bool
  ) -> Bool {
    if let override {
      return override == .muted
    }
    if themeHasSound {
      return false
    }
    return scenario.defaultPreset == .muted
  }

  private func selectionLabel(
    for scenario: YuyuNotificationSoundScenario,
    override: KettuNotificationSoundPreset?,
    themeHasSound: Bool
  ) -> String {
    if let override {
      return override.shortDisplayName
    }
    if themeHasSound {
      return String(localized: "Theme")
    }
    return scenario.defaultPreset.shortDisplayName
  }

  private func selectOverride(
    _ preset: KettuNotificationSoundPreset?,
    for scenario: YuyuNotificationSoundScenario,
    notifications: NotificationsModel
  ) {
    notifications.setSoundOverride(preset, for: scenario)
    if preset == .muted
      || (preset == nil && !themeSounds.hasActiveThemeSound(for: scenario) && scenario.defaultPreset == .muted)
    {
      if playingScenario == scenario {
        stopPreview()
      }
      return
    }
    runPreview(for: scenario, notifications: notifications)
  }

  private func runPreview(
    for scenario: YuyuNotificationSoundScenario,
    notifications: NotificationsModel
  ) {
    previewTask?.cancel()
    let durationMs = themeSounds.playPreview(for: scenario, preferences: notifications.soundPreferences)
    guard durationMs > 0 else {
      playingScenario = nil
      return
    }
    playingScenario = scenario
    previewTask = Task {
      try? await Task.sleep(for: .milliseconds(durationMs))
      guard !Task.isCancelled else { return }
      if playingScenario == scenario {
        playingScenario = nil
      }
    }
  }

  private func stopPreview() {
    previewTask?.cancel()
    previewTask = nil
    playingScenario = nil
    themeSounds.stopPreview()
  }
}

extension YuyuNotificationSoundScenario {
  var title: LocalizedStringResource {
    switch self {
    case .approval: "Needs approval / prompts"
    case .turnEnded: "Turn finished"
    case .error: "Errors or interruptions"
    case .bot: "Bot messages & summaries"
    case .subtask: "Subagent / routine"
    }
  }

  var note: LocalizedStringResource {
    switch self {
    case .approval: "Permission requests and agent questions"
    case .turnEnded: "Regular session turn finishes"
    case .error: "Failed turns, paused routines, and reached plan limits"
    case .bot: "Bot replies and completed work summaries"
    case .subtask: "Subagent turns and scheduled routine completions"
    }
  }

  var icon: ImageResource {
    switch self {
    case .approval: .shieldCheck
    case .turnEnded: .checkCircle
    case .error: .alert
    case .bot: .bot
    case .subtask: .routines
    }
  }
}

extension KettuNotificationSoundPreset {
  /// Full label shown in the picker menu.
  var displayName: String {
    switch self {
    case .glass: String(localized: "Glass")
    case .pop: String(localized: "Pop")
    case .tink: String(localized: "Tink")
    case .chime: String(localized: "Chime")
    case .basso: String(localized: "Basso")
    case .system: String(localized: "System default")
    case .muted: String(localized: "None (Muted)")
    }
  }

  /// Compact label shown inline on the picker trigger button.
  var shortDisplayName: String {
    switch self {
    case .muted: String(localized: "Muted")
    default: displayName
    }
  }
}
