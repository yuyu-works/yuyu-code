import Foundation

extension RemoteDesktopModifier {
  fileprivate var shortcutCode: String {
    switch self {
    case .ctrl: "ControlLeft"
    case .alt: "AltLeft"
    case .shift: "ShiftLeft"
    case .meta: "MetaLeft"
    }
  }

  public func shortcutSymbol(isMac: Bool) -> String {
    switch self {
    case .ctrl: isMac ? "⌃" : "Ctrl"
    case .alt: isMac ? "⌥" : "Alt"
    case .shift: isMac ? "⇧" : "Shift"
    case .meta: isMac ? "⌘" : "Win"
    }
  }
}

/// A preset follows the controlled computer's platform. A custom shortcut keeps its recorded keys.
/// Stored lists record only overrides from factory defaults: pinned presets (`hand: true`),
/// hidden presets (`off: true`), and custom entries (`u-xxxxxxxx`).
public struct RemoteDesktopShortcut: Identifiable, Hashable, Sendable {
  public static let limit = 50
  public static let nameLimit = 24

  public struct Key: Hashable, Sendable {
    public let code: String
    public let modifiers: [RemoteDesktopModifier]

    public init(code: String, modifiers: [RemoteDesktopModifier] = []) {
      self.code = code
      self.modifiers = modifiers
    }

    public var json: JSONValue {
      ["code": .string(code), "modifiers": .array(modifiers.map { .string($0.rawValue) })]
    }

    /// The accepted non-modifier codes and their legends. Space is localized.
    private static let faces: [String: (mac: String, windows: String)] = {
      var faces: [String: (mac: String, windows: String)] = [
        "Tab": ("⇥", "Tab"), "Escape": ("Esc", "Esc"), "Enter": ("↩", "Enter"),
        "Backspace": ("⌫", "Backspace"), "Delete": ("⌦", "Del"),
      ]
      let punctuation = [
        "ArrowUp": "↑", "ArrowDown": "↓", "ArrowLeft": "←", "ArrowRight": "→",
        "Backquote": "`", "Minus": "-", "Equal": "=", "BracketLeft": "[", "BracketRight": "]",
        "Backslash": "\\", "Semicolon": ";", "Quote": "'", "Comma": ",", "Period": ".", "Slash": "/",
      ]
      for (code, face) in punctuation { faces[code] = (face, face) }
      for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" { faces["Key\(letter)"] = (String(letter), String(letter)) }
      for n in 0...9 {
        faces["Digit\(n)"] = (String(n), String(n))
        faces["Numpad\(n)"] = ("Numpad\(n)", "Numpad\(n)")
      }
      for n in 1...24 { faces["F\(n)"] = ("F\(n)", "F\(n)") }
      for code in [
        "Home", "End", "PageUp", "PageDown", "Insert", "CapsLock", "PrintScreen", "ScrollLock", "Pause",
        "NumpadAdd", "NumpadSubtract", "NumpadMultiply", "NumpadDivide", "NumpadDecimal", "NumpadEnter",
      ] {
        faces[code] = (code, code)
      }
      return faces
    }()

    /// Non-modifier keys that complete a chord on keydown.
    public var isValid: Bool {
      code.utf8.allSatisfy { $0 < 128 } && (code == "Space" || Self.faces[code] != nil)
        && modifiers.count <= 4 && Set(modifiers).count == modifiers.count
    }

    /// On Windows, a bare Win key (`MetaLeft` with no other modifiers) is a complete shortcut.
    /// On macOS, a standalone modifier key is never valid.
    public func isValid(isMac: Bool) -> Bool {
      if code == "MetaLeft" { return !isMac && modifiers.isEmpty }
      return isValid
    }

    fileprivate var isValidForEvents: Bool {
      isValid || (code == "MetaLeft" && modifiers.isEmpty)
    }

    /// Key equivalence ignores modifier ordering.
    public func matches(_ other: Key) -> Bool {
      code == other.code && modifiers.count == other.modifiers.count
        && modifiers.allSatisfy { other.modifiers.contains($0) }
    }

    /// macOS maps Control to Command by default unless `literal: true` is sent.
    public func needsLiteralControl(isMac: Bool) -> Bool {
      isMac && modifiers.contains(.ctrl)
    }

    public func symbol(isMac: Bool, space: String) -> String {
      if code == "MetaLeft" { return RemoteDesktopModifier.meta.shortcutSymbol(isMac: isMac) }
      let face = Self.faces[code]
      let main = code == "Space" ? space : (isMac ? face?.mac : face?.windows) ?? code
      let held = modifiers.map { $0.shortcutSymbol(isMac: isMac) }
      return (held + [main]).joined(separator: isMac ? "" : "+")
    }

    /// Each message carries the modifiers held immediately after that transition.
    public var events: [RemoteDesktopInputEvent] { events(literal: false) }

    public func events(literal: Bool) -> [RemoteDesktopInputEvent] {
      guard isValidForEvents else { return [] }
      var held: [RemoteDesktopModifier] = []
      var messages: [RemoteDesktopInputEvent] = []
      for modifier in modifiers {
        held.append(modifier)
        messages.append(.key(code: modifier.shortcutCode, action: .down, modifiers: held, literal: literal))
      }
      if code == "MetaLeft" { held.append(.meta) }
      messages.append(.key(code: code, action: .down, modifiers: held, literal: literal))
      if code == "MetaLeft" { _ = held.popLast() }
      messages.append(.key(code: code, action: .up, modifiers: held, literal: literal))
      while let modifier = held.popLast() {
        messages.append(.key(code: modifier.shortcutCode, action: .up, modifiers: held, literal: literal))
      }
      return messages
    }
  }

  fileprivate struct PresetSpec: Sendable {
    let id: String
    let mac: Key?
    let windows: Key?
    let inDesktopMenu: Bool
  }

  private enum Binding: Hashable, Sendable {
    case preset(mac: Key?, windows: Key?)
    case custom(Key)
  }

  public let id: String
  public let name: String?
  public let isAtHand: Bool
  public let isOff: Bool
  private let binding: Binding

  public var isCustom: Bool {
    if case .custom = binding { return true }
    return false
  }

  public var isPreset: Bool { !isCustom }
  public var usesLocalClipboard: Bool { isPreset && id == "paste" }

  private init(id: String, name: String?, isAtHand: Bool, isOff: Bool, binding: Binding) {
    self.id = id
    self.name = name
    self.isAtHand = isAtHand
    self.isOff = isOff
    self.binding = binding
  }

  fileprivate static let presetSpecs: [PresetSpec] = {
    func key(_ code: String, _ modifiers: RemoteDesktopModifier...) -> Key {
      Key(code: code, modifiers: modifiers)
    }
    func primary(_ id: String, _ code: String, menu: Bool = false) -> PresetSpec {
      PresetSpec(id: id, mac: key(code, .meta), windows: key(code, .ctrl), inDesktopMenu: menu)
    }
    return [
      primary("copy", "KeyC"),
      primary("paste", "KeyV"),
      primary("undo", "KeyZ"),
      PresetSpec(id: "switchApp", mac: key("Tab", .meta), windows: key("Tab", .alt), inDesktopMenu: true),
      PresetSpec(id: "search", mac: key("Space", .meta), windows: nil, inDesktopMenu: true),
      PresetSpec(id: "startMenu", mac: nil, windows: key("MetaLeft"), inDesktopMenu: true),
      PresetSpec(id: "allWindows", mac: key("ArrowUp", .ctrl), windows: nil, inDesktopMenu: true),
      PresetSpec(id: "taskView", mac: nil, windows: key("Tab", .meta), inDesktopMenu: true),
      PresetSpec(id: "showDesktop", mac: key("F11"), windows: key("KeyD", .meta), inDesktopMenu: true),
      PresetSpec(
        id: "screenshot", mac: key("Digit4", .shift, .meta), windows: key("KeyS", .meta, .shift), inDesktopMenu: true),
      PresetSpec(id: "forceQuit", mac: key("Escape", .alt, .meta), windows: nil, inDesktopMenu: true),
      PresetSpec(id: "taskManager", mac: nil, windows: key("Escape", .ctrl, .shift), inDesktopMenu: true),
      PresetSpec(id: "lockScreen", mac: key("KeyQ", .ctrl, .meta), windows: nil, inDesktopMenu: true),
      primary("selectAll", "KeyA"),
      primary("save", "KeyS"),
    ]
  }()

  private static let presetById: [String: PresetSpec] = Dictionary(
    uniqueKeysWithValues: presetSpecs.map { ($0.id, $0) })

  /// All built-in presets available for the computer's OS, in factory order.
  public static func presets(isMac: Bool) -> [Self] {
    presetSpecs.compactMap { spec in
      guard (isMac ? spec.mac : spec.windows) != nil else { return nil }
      return Self(
        id: spec.id, name: nil, isAtHand: false, isOff: false, binding: .preset(mac: spec.mac, windows: spec.windows))
    }
  }

  public static func preset(_ id: String, isMac: Bool, hand: Bool = false, off: Bool = false) -> Self? {
    guard let spec = presetById[id], (isMac ? spec.mac : spec.windows) != nil else { return nil }
    return Self(
      id: spec.id, name: nil, isAtHand: !off && hand, isOff: off,
      binding: .preset(mac: spec.mac, windows: spec.windows))
  }

  // Match ECMAScript trim, including the byte order mark but excluding the NEL control.
  private static let spaces = CharacterSet.whitespacesAndNewlines
    .union(CharacterSet(charactersIn: "\u{feff}"))
    .subtracting(CharacterSet(charactersIn: "\u{85}\u{200b}"))

  public static func cleanName(_ raw: String?) -> (valid: Bool, cleaned: String?) {
    guard let raw else { return (true, nil) }
    guard !raw.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else {
      return (false, nil)
    }
    let label = raw.trimmingCharacters(in: spaces)
    guard label.unicodeScalars.count <= nameLimit else { return (false, nil) }
    return (true, label.isEmpty ? nil : label)
  }

  /// Clips typed shortcut names to `nameLimit` Unicode scalars (dropping control characters)
  /// only once IME composition has ended so pinyin/marked text is never cut mid-composition.
  public static func clipNameInput(_ text: String, isComposing: Bool) -> String {
    guard !isComposing else { return text }
    let clean = text.unicodeScalars.filter { $0.properties.generalCategory != .control }
    return String(String.UnicodeScalarView(clean.prefix(nameLimit)))
  }

  /// Creates a validated custom shortcut with an explicit `u-xxxxxxxx` identifier.
  public static func custom(
    id: String, name: String? = nil, key: Key, hand: Bool = false, isMac: Bool = true
  ) -> Self? {
    guard id.utf8.count == 10, id.wholeMatch(of: /u-[a-z0-9]{8}/) != nil, key.isValid(isMac: isMac) else { return nil }
    let checked = cleanName(name)
    guard checked.valid else { return nil }
    return Self(id: id, name: checked.cleaned, isAtHand: hand, isOff: false, binding: .custom(key))
  }

  /// Creates a validated custom shortcut with a freshly generated `u-xxxxxxxx` identifier.
  public static func custom(
    name: String, key: Key, hand: Bool = false, isMac: Bool = true, avoiding existing: Set<String> = []
  ) -> Self? {
    let alphabet = Array("abcdefghijklmnopqrstuvwxyz0123456789")
    for _ in 0..<16 {
      let suffix = String((0..<8).map { _ in alphabet[Int.random(in: alphabet.indices)] })
      let id = "u-" + suffix
      if !existing.contains(id) {
        return custom(id: id, name: name, key: key, hand: hand, isMac: isMac)
      }
    }
    return nil
  }

  func with(hand: Bool) -> Self {
    if isPreset {
      return Self(id: id, name: nil, isAtHand: hand, isOff: false, binding: binding)
    }
    return Self(id: id, name: name, isAtHand: hand, isOff: false, binding: binding)
  }

  func with(off: Bool) -> Self {
    guard isPreset else { return self }
    return Self(id: id, name: nil, isAtHand: false, isOff: off, binding: binding)
  }

  func with(id newId: String, hand: Bool) -> Self {
    Self(id: newId, name: name, isAtHand: hand, isOff: false, binding: binding)
  }

  static func isInDesktopMenu(_ id: String) -> Bool {
    presetById[id]?.inDesktopMenu == true
  }

  public init?(json: JSONValue, isMac: Bool) {
    guard case .object(let obj) = json, let id = obj["id"]?.stringValue else { return nil }
    let hand = obj["hand"] == .bool(true)
    let off = obj["off"] == .bool(true)
    if let spec = Self.presetById[id] {
      guard (isMac ? spec.mac : spec.windows) != nil, obj["name"] == nil, obj["key"] == nil else { return nil }
      if off {
        self.init(
          id: spec.id, name: nil, isAtHand: false, isOff: true,
          binding: .preset(mac: spec.mac, windows: spec.windows))
        return
      }
      guard hand else { return nil }
      self.init(
        id: spec.id, name: nil, isAtHand: true, isOff: false,
        binding: .preset(mac: spec.mac, windows: spec.windows))
      return
    }
    guard id.utf8.count == 10, id.wholeMatch(of: /u-[a-z0-9]{8}/) != nil else { return nil }
    guard let rawKey = obj["key"], case .object = rawKey,
      let code = rawKey["code"]?.stringValue,
      case .array(let held)? = rawKey["modifiers"], held.count <= 4
    else { return nil }
    var modifiers: [RemoteDesktopModifier] = []
    for value in held {
      guard let text = value.stringValue, let modifier = RemoteDesktopModifier(rawValue: text) else { return nil }
      modifiers.append(modifier)
    }
    let key = Key(code: code, modifiers: modifiers)
    guard key.isValid(isMac: isMac) else { return nil }
    let rawName: String?
    if let value = obj["name"] {
      guard let text = value.stringValue else { return nil }
      rawName = text
    } else {
      rawName = nil
    }
    let checked = Self.cleanName(rawName)
    guard checked.valid else { return nil }
    self.init(id: id, name: checked.cleaned, isAtHand: hand, isOff: false, binding: .custom(key))
  }

  /// Normalizes a stored OS array: drops unknown/invalid/default-only entries, keeps the first
  /// valid occurrence of each ID, and caps custom items at 50 while keeping preset overrides.
  public static func read(_ raw: JSONValue, isMac: Bool) -> [Self]? {
    guard case .array(let entries) = raw else { return nil }
    var items: [Self] = []
    var seen: Set<String> = []
    var customCount = 0
    for entry in entries {
      guard let item = Self(json: entry, isMac: isMac), !seen.contains(item.id) else { continue }
      if item.isCustom {
        customCount += 1
        if customCount > limit { continue }
      }
      seen.insert(item.id)
      items.append(item)
    }
    return items
  }

  public var json: JSONValue {
    var object: JSONObject = ["id": .string(id)]
    switch binding {
    case .preset:
      if isOff {
        object["off"] = .bool(true)
      } else if isAtHand {
        object["hand"] = .bool(true)
      }
    case .custom(let key):
      if isAtHand { object["hand"] = .bool(true) }
      if let name { object["name"] = .string(name) }
      object["key"] = key.json
    }
    return .object(object)
  }

  public func key(isMac: Bool) -> Key {
    switch binding {
    case .preset(let mac, let windows):
      (isMac ? mac ?? windows : windows ?? mac) ?? Key(code: "")
    case .custom(let key):
      key
    }
  }

  /// Look up the preset's title in the app's current language. Custom keys use their name or symbol.
  public func titleKey(isMac: Bool) -> (table: String, key: String)? {
    guard isPreset else { return nil }
    return RemoteDesktopShortcutList.titleKey(for: id)
  }
}
