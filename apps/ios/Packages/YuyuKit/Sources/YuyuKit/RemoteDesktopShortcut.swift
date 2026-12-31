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

/// A preset follows the computer's keyboard. A custom shortcut always uses its recorded keys.
public struct RemoteDesktopShortcut: Identifiable, Hashable, Sendable {
  public static let limit = 24
  public static let nameLimit = 16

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

    /// The accepted codes and their legends come from the same table. Space is localized.
    private static let faces: [String: (mac: String, windows: String)] = {
      var faces: [String: (mac: String, windows: String)] = [
        "Tab": ("⇥", "Tab"), "Escape": ("⎋", "Esc"), "Enter": ("↩", "Enter"),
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

    fileprivate var isValid: Bool {
      code.utf8.allSatisfy { $0 < 128 } && (code == "Space" || Self.faces[code] != nil)
        && modifiers.count <= 4 && Set(modifiers).count == modifiers.count
    }

    public func symbol(isMac: Bool, space: String) -> String {
      let face = Self.faces[code]
      let main = code == "Space" ? space : (isMac ? face?.mac : face?.windows) ?? code
      let held = modifiers.map { $0.shortcutSymbol(isMac: isMac) }
      return (held + [main]).joined(separator: isMac ? "" : "+")
    }

    /// Each message carries the modifiers held immediately after that transition.
    public var events: [RemoteDesktopInputEvent] {
      guard isValid else { return [] }
      var held: [RemoteDesktopModifier] = []
      var messages: [RemoteDesktopInputEvent] = []
      for modifier in modifiers {
        held.append(modifier)
        messages.append(.key(code: modifier.shortcutCode, action: .down, modifiers: held))
      }
      messages.append(.key(code: code, action: .down, modifiers: held))
      messages.append(.key(code: code, action: .up, modifiers: held))
      while let modifier = held.popLast() {
        messages.append(.key(code: modifier.shortcutCode, action: .up, modifiers: held))
      }
      return messages
    }
  }

  public let id: String
  public let name: String?
  private let binding: Binding

  private enum Binding: Hashable, Sendable {
    case preset(mac: Key, windows: Key)
    case custom(Key)
  }

  private init(_ id: String, _ mac: Key, _ windows: Key) {
    self.id = id
    name = nil
    binding = .preset(mac: mac, windows: windows)
  }

  public static let presets: [Self] = {
    func key(_ code: String, _ modifiers: RemoteDesktopModifier...) -> Key {
      Key(code: code, modifiers: modifiers)
    }
    func primary(_ id: String, _ code: String) -> Self {
      Self(id, key(code, .meta), key(code, .ctrl))
    }
    return [
      primary("copy", "KeyC"),
      primary("paste", "KeyV"),
      primary("undo", "KeyZ"),
      Self("switchApp", key("Tab", .meta), key("Tab", .alt)),
      Self("screenshot", key("Digit4", .shift, .meta), key("KeyS", .meta, .shift)),
      primary("selectAll", "KeyA"),
      primary("save", "KeyS"),
      Self("closeWindow", key("KeyW", .meta), key("F4", .alt)),
      primary("newTab", "KeyT"),
      Self("search", key("Space", .meta), key("KeyS", .meta)),
      Self("inputSource", key("Space", .ctrl), key("Space", .meta)),
      Self("forceQuit", key("Escape", .alt, .meta), key("Escape", .ctrl, .shift)),
    ]
  }()

  public static let defaults = Array(presets.prefix(5))

  // Match ECMAScript trim, including the byte order mark but excluding the NEL control.
  private static let spaces = CharacterSet.whitespacesAndNewlines
    .union(CharacterSet(charactersIn: "\u{feff}"))
    .subtracting(CharacterSet(charactersIn: "\u{85}\u{200b}"))

  public init?(id: String, name: String? = nil, key: Key? = nil) {
    if let preset = Self.presets.first(where: { $0.id == id }) {
      guard name == nil, key == nil else { return nil }
      self = preset
      return
    }
    guard id.utf8.count == 10, id.wholeMatch(of: /u-[a-z0-9]{8}/) != nil, let key, key.isValid else { return nil }
    let label = name?.trimmingCharacters(in: Self.spaces) ?? ""
    guard label.unicodeScalars.count <= Self.nameLimit,
      !label.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
    else { return nil }
    self.id = id
    self.name = label.isEmpty ? nil : label
    binding = .custom(key)
  }

  public static func custom(name: String, key: Key) -> Self? {
    let alphabet = Array("abcdefghijklmnopqrstuvwxyz0123456789")
    let suffix = String((0..<8).map { _ in alphabet[Int.random(in: alphabet.indices)] })
    return Self(id: "u-" + suffix, name: name, key: key)
  }

  private init?(json: JSONValue) {
    guard let id = json["id"]?.stringValue else { return nil }
    let name = json["name"]?.stringValue
    guard json["name"] == nil || name != nil else { return nil }
    var key: Key?
    if let raw = json["key"] {
      guard let code = raw["code"]?.stringValue, case .array(let held)? = raw["modifiers"], held.count <= 4
      else { return nil }
      var modifiers: [RemoteDesktopModifier] = []
      for value in held {
        guard let text = value.stringValue, let modifier = RemoteDesktopModifier(rawValue: text) else { return nil }
        modifiers.append(modifier)
      }
      key = Key(code: code, modifiers: modifiers)
    }
    self.init(id: id, name: name, key: key)
  }

  /// A missing list uses the defaults. An empty list is an explicit choice.
  public static func read(_ raw: JSONValue) -> [Self]? {
    guard case .array(let entries) = raw else { return nil }
    var items: [Self] = []
    var seen: Set<String> = []
    for entry in entries {
      guard let item = Self(json: entry), seen.insert(item.id).inserted else { continue }
      items.append(item)
      if items.count == limit { break }
    }
    return items
  }

  public var json: JSONValue {
    var object: JSONObject = ["id": .string(id)]
    if case .custom(let key) = binding { object["key"] = key.json }
    if let name { object["name"] = .string(name) }
    return .object(object)
  }

  public func key(isMac: Bool) -> Key {
    switch binding {
    case .preset(let mac, let windows): isMac ? mac : windows
    case .custom(let key): key
    }
  }

  public func labelKey(isMac: Bool) -> String {
    switch (isMac, id) {
    case (false, "search"): "searchWindows"
    case (false, "forceQuit"): "taskManager"
    default: id
    }
  }

  /// Look up the title in the app's current language. Custom keys use their name or symbol.
  public func titleKey(isMac: Bool) -> (table: String, key: String)? {
    switch labelKey(isMac: isMac) {
    case "copy": ("Localizable", "Copy")
    case "paste": ("Localizable", "Paste")
    case "undo": ("Localizable", "Undo")
    case "switchApp": ("Localizable", "Switch app")
    case "screenshot": ("Yuyu", "Screenshot")
    case "selectAll": ("Localizable", "Select all")
    case "save": ("Localizable", "Save")
    case "closeWindow": ("Yuyu", "Close window")
    case "newTab": ("Yuyu", "New tab")
    case "search": ("Yuyu", "Search (Mac shortcut)")
    case "searchWindows": ("Localizable", "Search")
    case "inputSource": ("Yuyu", "Input source")
    case "forceQuit": ("Yuyu", "Force quit")
    case "taskManager": ("Yuyu", "Task Manager")
    default: nil
    }
  }
}
