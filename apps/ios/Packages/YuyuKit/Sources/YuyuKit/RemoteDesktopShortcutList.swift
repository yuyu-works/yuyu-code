import Foundation

/// Pure headless shortcut grouping, editing, panel ordering, and combination recognition.
/// Mirrors `src/shared/remote-desktop-shortcuts.ts` and is verified against `rd-shortcut-vectors.json`.
public enum RemoteDesktopShortcutList {
  public struct Groups: Equatable, Sendable {
    public let hand: [RemoteDesktopShortcut]
    public let others: [RemoteDesktopShortcut]

    public var all: [RemoteDesktopShortcut] { hand + others }
    public var isFull: Bool { hand.count + others.count >= RemoteDesktopShortcut.limit }
  }

  public enum EditError: String, Error, Equatable, Sendable {
    case full
    case duplicate
    case invalid
  }

  public enum Edit: Equatable, Sendable {
    case pin(id: String)
    case unpin(id: String)
    case delete(id: String)
    case move(id: String, target: String, after: Bool)
    case add(item: RemoteDesktopShortcut, nameChanged: Bool)
    case edit(id: String, item: RemoteDesktopShortcut, nameChanged: Bool = true)
  }

  private struct RecognizedSpec: Sendable {
    let id: String
    let mac: RemoteDesktopShortcut.Key?
    let windows: RemoteDesktopShortcut.Key?
  }

  private static let recognizedSpecs: [RecognizedSpec] = {
    func key(_ code: String, _ modifiers: RemoteDesktopModifier...) -> RemoteDesktopShortcut.Key {
      .init(code: code, modifiers: modifiers)
    }
    func primary(_ id: String, _ code: String) -> RecognizedSpec {
      RecognizedSpec(id: id, mac: key(code, .meta), windows: key(code, .ctrl))
    }
    return [
      primary("cut", "KeyX"),
      RecognizedSpec(id: "redo", mac: key("KeyZ", .shift, .meta), windows: key("KeyY", .ctrl)),
      RecognizedSpec(id: "closeWindow", mac: key("KeyW", .meta), windows: key("F4", .alt)),
      RecognizedSpec(id: "quitApp", mac: key("KeyQ", .meta), windows: nil),
      primary("newTab", "KeyT"),
      RecognizedSpec(id: "reopenTab", mac: key("KeyT", .shift, .meta), windows: key("KeyT", .ctrl, .shift)),
      primary("newWindow", "KeyN"),
      primary("find", "KeyF"),
      RecognizedSpec(id: "reload", mac: key("KeyR", .meta), windows: key("F5")),
      RecognizedSpec(id: "minimize", mac: key("KeyM", .meta), windows: nil),
      RecognizedSpec(id: "hide", mac: key("KeyH", .meta), windows: nil),
      RecognizedSpec(id: "explorer", mac: nil, windows: key("KeyE", .meta)),
      RecognizedSpec(id: "run", mac: nil, windows: key("KeyR", .meta)),
      RecognizedSpec(id: "clipboardHistory", mac: nil, windows: key("KeyV", .meta)),
      RecognizedSpec(id: "inputSource", mac: key("Space", .ctrl), windows: key("Space", .meta)),
      RecognizedSpec(id: "captureScreen", mac: key("Digit3", .shift, .meta), windows: nil),
      RecognizedSpec(id: "screenshotTools", mac: key("Digit5", .shift, .meta), windows: nil),
    ]
  }()

  /// Computes the two management groups ("At hand" and "Others"), capped at 50 rows combined.
  public static func groups(from stored: [RemoteDesktopShortcut], isMac: Bool) -> Groups {
    let hand = Array(stored.filter(\.isAtHand).prefix(RemoteDesktopShortcut.limit))
    var others: [RemoteDesktopShortcut] = stored.filter { $0.isCustom && !$0.isAtHand }
    let storedIds = Set(stored.map(\.id))
    for preset in RemoteDesktopShortcut.presets(isMac: isMac) where !storedIds.contains(preset.id) {
      others.append(preset)
    }
    let remaining = max(0, RemoteDesktopShortcut.limit - hand.count)
    return Groups(hand: hand, others: Array(others.prefix(remaining)))
  }

  /// Desktop menu order, kept here so shared group vectors can be verified completely.
  public static func desktopMenu(from stored: [RemoteDesktopShortcut], isMac: Bool) -> [RemoteDesktopShortcut] {
    let split = groups(from: stored, isMac: isMac)
    let menuPresets = split.others.filter { $0.isPreset && RemoteDesktopShortcut.isInDesktopMenu($0.id) }
    let otherCustoms = split.others.filter(\.isCustom)
    return split.hand + menuPresets + otherCustoms
  }

  /// Actions panel order: fixed four (`copy`, `paste`, `undo`, `switchApp`), then `hand`, then
  /// remaining custom shortcuts, with no duplicates.
  public static let panelFixedIds = ["copy", "paste", "undo", "switchApp"]

  public static func panelItems(
    from stored: [RemoteDesktopShortcut], isMac: Bool, ready: Bool = true
  ) -> [RemoteDesktopShortcut] {
    var result: [RemoteDesktopShortcut] = []
    var seen: Set<String> = []
    for id in panelFixedIds {
      if let preset = RemoteDesktopShortcut.preset(id, isMac: isMac), seen.insert(preset.id).inserted {
        result.append(preset)
      }
    }
    guard ready else { return result }
    let split = groups(from: stored, isMac: isMac)
    for item in split.hand where seen.insert(item.id).inserted {
      result.append(item)
    }
    for item in split.others where item.isCustom && seen.insert(item.id).inserted {
      result.append(item)
    }
    return result
  }

  /// Matches built-in presets before recognized extra combinations, ignoring modifier order.
  public static func recognize(_ key: RemoteDesktopShortcut.Key, isMac: Bool) -> String? {
    for preset in RemoteDesktopShortcut.presets(isMac: isMac) {
      if preset.key(isMac: isMac).matches(key) { return preset.id }
    }
    for spec in recognizedSpecs {
      if let candidate = isMac ? spec.mac : spec.windows, candidate.matches(key) {
        return spec.id
      }
    }
    return nil
  }

  /// Localization catalog lookup for any preset or recognized shortcut ID.
  public static func titleKey(for knownId: String) -> (table: String, key: String)? {
    switch knownId {
    case "copy": ("Localizable", "Copy")
    case "paste": ("Localizable", "Paste")
    case "undo": ("Localizable", "Undo")
    case "switchApp": ("Localizable", "Switch app")
    case "search": ("Yuyu", "Spotlight")
    case "startMenu": ("Yuyu", "Start menu")
    case "allWindows": ("Yuyu", "Mission Control")
    case "taskView": ("Yuyu", "Task view")
    case "showDesktop": ("Yuyu", "Show desktop")
    case "screenshot": ("Yuyu", "Capture a selection")
    case "forceQuit": ("Yuyu", "Force quit")
    case "taskManager": ("Yuyu", "Task Manager")
    case "lockScreen": ("Yuyu", "Lock screen")
    case "selectAll": ("Localizable", "Select all")
    case "save": ("Localizable", "Save")
    case "cut": ("Yuyu", "Cut (shortcut)")
    case "redo": ("Localizable", "Redo")
    case "closeWindow": ("Yuyu", "Close window")
    case "quitApp": ("Localizable", "Quit app")
    case "newTab": ("Yuyu", "New tab")
    case "reopenTab": ("Yuyu", "Reopen closed tab")
    case "newWindow": ("Yuyu", "New window")
    case "find": ("Localizable", "Find")
    case "reload": ("Yuyu", "Reload (shortcut)")
    case "minimize": ("Yuyu", "Minimize window")
    case "hide": ("Yuyu", "Hide app")
    case "explorer": ("Yuyu", "File Explorer")
    case "run": ("Localizable", "Run")
    case "clipboardHistory": ("Yuyu", "Clipboard history")
    case "inputSource": ("Yuyu", "Switch input source")
    case "captureScreen": ("Yuyu", "Capture the screen")
    case "screenshotTools": ("Yuyu", "Screenshot tools")
    default: nil
    }
  }

  /// Applies a single user edit to the latest confirmed stored list.
  public static func apply(
    _ edit: Edit, to base: [RemoteDesktopShortcut], isMac: Bool
  ) -> Result<[RemoteDesktopShortcut], EditError> {
    let split = groups(from: base, isMac: isMac)
    let rows = split.all
    var items = base

    func remove(_ id: String) {
      if let index = items.firstIndex(where: { $0.id == id }) { items.remove(at: index) }
    }

    func replace(_ id: String, with row: RemoteDesktopShortcut) {
      if let index = items.firstIndex(where: { $0.id == id }) {
        items[index] = row
      } else {
        items.append(row)
      }
    }

    switch edit {
    case .add(let rawItem, let nameChanged):
      guard let item = RemoteDesktopShortcut(json: rawItem.json, isMac: isMac), item.isCustom else {
        return .failure(.invalid)
      }
      let key = item.key(isMac: isMac)
      let match = rows.first { $0.key(isMac: isMac).matches(key) }
      if let match, match.isCustom || nameChanged || match.isAtHand || !item.isAtHand {
        return .failure(.duplicate)
      }
      if rows.count >= RemoteDesktopShortcut.limit { return .failure(.full) }
      let preset = RemoteDesktopShortcut.presets(isMac: isMac).first { $0.key(isMac: isMac).matches(key) }
      if let preset, !nameChanged {
        remove(preset.id)
        if item.isAtHand { items.append(preset.with(hand: true)) }
        return .success(items)
      }
      if items.contains(where: { $0.id == item.id }) { return .failure(.invalid) }
      items.append(item)
      return .success(items)

    case .edit(let id, let rawItem, let nameChanged):
      guard let item = RemoteDesktopShortcut(json: rawItem.json, isMac: isMac), item.isCustom else {
        return .failure(.invalid)
      }
      guard let old = rows.first(where: { $0.id == id }) else { return .failure(.invalid) }
      let key = item.key(isMac: isMac)
      if (!old.isCustom && !nameChanged || old.isCustom && old.name == item.name),
        old.key(isMac: isMac).matches(key)
      {
        return .success(base)
      }
      if let match = rows.first(where: { $0.key(isMac: isMac).matches(key) }), match.id != id {
        return .failure(.duplicate)
      }
      let nextId = old.isCustom ? old.id : item.id
      if !old.isCustom, items.contains(where: { $0.id == nextId }) {
        return .failure(.invalid)
      }
      let updated = item.with(id: nextId, hand: old.isAtHand)
      replace(old.id, with: updated)
      if !old.isCustom {
        items.append(old.with(off: true))
      }
      return .success(items)

    case .pin(let id):
      guard let old = rows.first(where: { $0.id == id }) else { return .failure(.invalid) }
      if !old.isAtHand {
        remove(old.id)
        items.append(old.with(hand: true))
      }
      return .success(items)

    case .unpin(let id):
      guard let old = rows.first(where: { $0.id == id }) else { return .failure(.invalid) }
      if old.isCustom {
        replace(old.id, with: old.with(hand: false))
      } else {
        remove(old.id)
      }
      return .success(items)

    case .delete(let id):
      guard let old = rows.first(where: { $0.id == id }) else { return .failure(.invalid) }
      if old.isCustom {
        remove(old.id)
      } else {
        replace(old.id, with: old.with(off: true))
      }
      return .success(items)

    case .move(let id, let target, let after):
      guard let old = rows.first(where: { $0.id == id }),
        old.isAtHand, old.id != target, split.hand.contains(where: { $0.id == target })
      else { return .failure(.invalid) }
      remove(old.id)
      guard let index = items.firstIndex(where: { $0.id == target }) else { return .failure(.invalid) }
      items.insert(old, at: index + (after ? 1 : 0))
      return .success(items)
    }
  }

  /// Converts a SwiftUI `List.onMove` drag inside the "At hand" group into a `.move` edit.
  public static func moveEdit(
    in hand: [RemoteDesktopShortcut], from source: IndexSet, to destination: Int
  ) -> Edit? {
    guard let from = source.first, hand.indices.contains(from), (0...hand.count).contains(destination) else {
      return nil
    }
    if destination == from || destination == from + 1 { return nil }
    if destination > from {
      let target = hand[destination - 1]
      return .move(id: hand[from].id, target: target.id, after: true)
    }
    let target = hand[destination]
    return .move(id: hand[from].id, target: target.id, after: false)
  }

  /// Checks whether `key` would collide with an existing visible shortcut.
  public static func isDuplicate(
    _ key: RemoteDesktopShortcut.Key,
    in stored: [RemoteDesktopShortcut],
    isMac: Bool,
    excluding editingId: String? = nil,
    nameChanged: Bool = true,
    atHand: Bool = true
  ) -> Bool {
    let rows = groups(from: stored, isMac: isMac).all
    let match = rows.first { $0.key(isMac: isMac).matches(key) }
    if let editingId {
      return match != nil && match?.id != editingId
    }
    guard let match else { return false }
    return match.isCustom || nameChanged || match.isAtHand || !atHand
  }

  /// Display slots for a management list row: named rows show the title on the leading side and
  /// keys on the trailing side; unnamed custom rows show keys once on the leading side only.
  public struct RowPresentation: Equatable, Sendable {
    public let leadingTitle: String?
    public let showsTrailingKeys: Bool
    public let accessibilityText: String

    public init(leadingTitle: String?, showsTrailingKeys: Bool, accessibilityText: String) {
      self.leadingTitle = leadingTitle
      self.showsTrailingKeys = showsTrailingKeys
      self.accessibilityText = accessibilityText
    }
  }

  public static func rowPresentation(title: String?, symbol: String) -> RowPresentation {
    if let title, !title.isEmpty {
      return RowPresentation(
        leadingTitle: title, showsTrailingKeys: true, accessibilityText: "\(title), \(symbol)")
    }
    return RowPresentation(leadingTitle: nil, showsTrailingKeys: false, accessibilityText: symbol)
  }
}
