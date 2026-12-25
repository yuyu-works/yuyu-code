import YuyuKit
import SwiftUI

// The composer's mode button and what it opens. The agents and models are in AgentPanel.swift.

/// A mode's icon, from its value or name: ask, accept edits, plan, auto or full access.
enum ModeIcon {
  /// The mode's icon.
  static func icon(_ value: String, name: String = "") -> ImageResource {
    let text = "\(value) \(name)".lowercased()
    if isFullAccess(value, name: name) { return .alert }
    if text.contains("plan") || text.contains("read") { return .eye }
    if text.contains("accept") { return .edit }
    if text.contains("auto") { return .shieldCheck }
    return .shield
  }

  /// A mode that never asks, which the menu draws in red and allows only after Face ID when the
  /// app lock asks for it.
  static func isFullAccess(_ value: String, name: String = "") -> Bool {
    let text = "\(value) \(name)".lowercased()
    return ["bypass", "full", "yolo", "danger"].contains { text.contains($0) }
  }

  /// The mode in a word or two for the composer's button: Ask, Accept edits, Plan, Auto or Full
  /// access; its own name, as shown, for a mode only its agent has.
  static func shortLabel(_ value: String, name: String, shownName: String) -> String {
    let raw = value.lowercased()
    let lower = "\(value) \(name)".lowercased()
    if isFullAccess(value, name: name) { return String(localized: "Full access") }
    if lower.contains("plan") || lower.contains("read-only") || lower.contains("read only") {
      return String(localized: "Plan")
    }
    if lower.contains("accept") || lower.contains("auto-edit") || lower.contains("autoedit") {
      return String(localized: "Accept edits")
    }
    if raw == "auto" || lower == "auto" || name.lowercased() == "auto" {
      return String(localized: "Auto")
    }
    if lower.contains("ask") || raw == "default" {
      return String(localized: "Ask")
    }
    return shownName
  }
}

/// Localized copy for a pending permission mode switch (banner sentence and menu hint).
enum ModeSwitchCopy {
  static func bannerMessage(pending: ConfigOption.Pending, modeName: String) -> String {
    switch pending.wait {
    case .restarting:
      String(localized: "Switching to \(modeName)…", table: "Yuyu")
    case .background:
      String(localized: "Switches to \(modeName) once background work ends.", table: "Yuyu")
    case .turn:
      String(localized: "Switches to \(modeName) after this turn.", table: "Yuyu")
    }
  }

  static func shortHint(pending: ConfigOption.Pending) -> String {
    switch pending.wait {
    case .restarting:
      String(localized: "Switching…", table: "Yuyu")
    case .background:
      String(localized: "Switches after background work", table: "Yuyu")
    case .turn:
      String(localized: "Switches after this turn", table: "Yuyu")
    }
  }
}

/// The mode button: its icon and short label, or the icon alone where the row needs the room.
struct ModeChipLabel: View {
  let mode: ConfigOption
  var compact = false

  var body: some View {
    let raw = mode.stringValue ?? ""
    let full = ModeIcon.isFullAccess(raw, name: mode.valueName)
    let label = ModeIcon.shortLabel(raw, name: mode.valueName, shownName: mode.shownValueName)
    HStack(spacing: 5) {
      Image(icon: ModeIcon.icon(raw, name: mode.valueName))
        .font(Typography.icon(17))
      if !compact { Text(verbatim: label).font(Typography.scaled(15, relativeTo: .subheadline)).fixedSize() }
    }
    .foregroundStyle(full ? Palette.dangerStrong : Palette.ink)
  }
}

/// The permission modes as a button's menu: each mode by its name, then Full access in red, only
/// where the agent offers it; choosing that waits for Face ID when the app lock asks for it.
enum ModeMenu {
  /// Some modes may be held, such as those over the ceiling of a Bot's chat; `limits` then leads to
  /// where the ceiling is set.
  static func items(
    _ option: ConfigOption, running: Bool = false, isDisabled: ((String) -> Bool)? = nil,
    limits: (title: String, open: () -> Void)? = nil, pick: @escaping (String) -> Void
  ) -> [PopItem] {
    let choices = option.choices ?? []
    let full = choices.filter { ModeIcon.isFullAccess($0.value, name: $0.name) }
    let held = option.idleOnly == true && running
    var items = choices.filter { !ModeIcon.isFullAccess($0.value, name: $0.name) }.map { choice in
      row(
        choice, in: option, title: choice.shownName, icon: ModeIcon.icon(choice.value, name: choice.name),
        full: false, disabled: held || isDisabled?(choice.value) == true, pick: pick)
    }
    if !full.isEmpty {
      if !items.isEmpty { items.append(.line) }
      items += full.map { choice in
        row(
          choice, in: option, title: full.count == 1 ? String(localized: "Full access") : choice.shownName,
          icon: .alert, full: true, disabled: held || isDisabled?(choice.value) == true, pick: pick)
      }
    }
    if held {
      items += [.line, .row(String(localized: "Changes between turns"), icon: .clock, disabled: true) {}]
    } else if let limits {
      items += [.line, .row(limits.title, icon: .settings) { limits.open() }]
    }
    return items
  }

  private static func row(
    _ choice: ConfigOption.Choice, in option: ConfigOption, title: String, icon: ImageResource,
    full: Bool, disabled: Bool, pick: @escaping (String) -> Void
  ) -> PopItem {
    let selected = choice.value == option.stringValue
    let pendingHint: String? =
      if !selected, let pending = option.pending, pending.value == choice.value {
        ModeSwitchCopy.shortHint(pending: pending)
      } else {
        nil
      }
    return PopItem.row(
      title,
      icon: icon,
      value: pendingHint,
      on: selected,
      danger: full,
      disabled: disabled
    ) {
      switch option.modePickAction(for: choice.value, isFullAccess: full) {
      case .dismissPending:
        return
      case .pickSelected, .pick:
        pick(choice.value)
      case .confirmFullAccess:
        Task { if await AppLock.mayChooseFullAccess() { pick(choice.value) } }
      }
    }
  }
}

/// The composer's mode button with its menu; its icon alone where the row needs the room.
struct ModeButton: View {
  let mode: ConfigOption
  let items: () -> [PopItem]

  var body: some View {
    PopButton(items: items) {
      ViewThatFits(in: .horizontal) {
        ModeChipLabel(mode: mode)
        ModeChipLabel(mode: mode, compact: true)
      }
    }
    .buttonStyle(ComposerChipStyle(inset: 5))
    .accessibilityLabel(Text("Mode, \(mode.shownValueName)"))
  }
}
