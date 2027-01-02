import Foundation
import Testing

@testable import YuyuKit

@Suite(ShownLanguageScope("en")) struct RemoteDesktopShortcutTests {
  private typealias Shortcut = RemoteDesktopShortcut
  private typealias List = RemoteDesktopShortcutList

  private struct Vectors: Decodable {
    struct System: Decodable {
      let presets: [String]
      let menu: [String]
    }
    struct Normalization: Decodable {
      let os: String
      let input: JSONValue
      let expected: [JSONValue]
      let expectedWindows: [JSONValue]
    }
    struct GroupCase: Decodable {
      let os: String
      let input: JSONValue
      let hand: [String]
      let others: [String]
      let menu: [String]
    }
    struct EditCase: Decodable {
      let os: String
      let input: JSONValue
      let edit: JSONValue
      let expected: [JSONValue]?
      let error: String?
      let noWrite: Bool?
    }
    struct KeySpec: Decodable {
      let code: String
      let modifiers: [String]
    }
    struct RecognizedCase: Decodable {
      let os: String
      let id: String
      let key: KeySpec
      let name: String
      let nameEn: String
    }
    struct Example: Decodable {
      let os: String
      let item: JSONValue
      let name: String
      let nameEn: String
      let key: JSONValue
      let symbol: String
      let symbolEn: String
      let literal: Bool
      let events: [JSONValue]
    }
    let version: Int
    let systems: [String: System]
    let normalize: Normalization
    let groups: [GroupCase]
    let edits: [EditCase]
    let recognized: [RecognizedCase]
    let cases: [Example]
  }

  private struct Catalog: Decodable {
    struct Entry: Decodable {
      struct Translation: Decodable {
        let stringUnit: [String: String]?
      }
      let localizations: [String: Translation]?
    }
    let strings: [String: Entry]

    func text(_ key: String, in language: String) throws -> String {
      let entry = try #require(strings[key])
      let translated = entry.localizations?[language]?.stringUnit?["value"]
      if language == "en", translated == nil { return key }
      return try #require(translated)
    }
  }

  private static func repoRoot() -> URL {
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    return root
  }

  private static func loadVectors() throws -> Vectors {
    let file = repoRoot().appending(path: "src/shared/remote/rd-shortcut-vectors.json")
    return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
  }

  private static func loadCatalogs() throws -> [String: Catalog] {
    let root = repoRoot()
    var tables: [String: Catalog] = [:]
    for table in ["Yuyu", "Localizable"] {
      let url = root.appending(path: "apps/ios/YuyuCode/Resources/\(table).xcstrings")
      tables[table] = try JSONDecoder().decode(Catalog.self, from: Data(contentsOf: url))
    }
    return tables
  }

  private static func decodeEdit(_ raw: JSONValue, isMac: Bool) throws -> List.Edit {
    let kind = try #require(raw["kind"]?.stringValue)
    switch kind {
    case "pin":
      return .pin(id: try #require(raw["id"]?.stringValue))
    case "unpin":
      return .unpin(id: try #require(raw["id"]?.stringValue))
    case "delete":
      return .delete(id: try #require(raw["id"]?.stringValue))
    case "move":
      return .move(
        id: try #require(raw["id"]?.stringValue),
        target: try #require(raw["target"]?.stringValue),
        after: try #require(raw["after"]?.boolValue))
    case "add":
      let json = try #require(raw["item"])
      let item = try #require(Shortcut(json: json, isMac: isMac) ?? Shortcut(json: json, isMac: !isMac))
      let nameChanged = raw["nameChanged"]?.boolValue ?? false
      return .add(item: item, nameChanged: nameChanged)
    case "edit":
      let id = try #require(raw["id"]?.stringValue)
      let json = try #require(raw["item"])
      let item = try #require(Shortcut(json: json, isMac: isMac) ?? Shortcut(json: json, isMac: !isMac))
      let nameChanged = raw["nameChanged"]?.boolValue ?? true
      return .edit(id: id, item: item, nameChanged: nameChanged)
    default:
      Issue.record("Unknown edit kind: \(kind)")
      return .delete(id: "")
    }
  }

  @Test func sharedVectorsCoverSystemsNormalizeGroupsEditsRecognizedAndCases() throws {
    let vectors = try Self.loadVectors()
    let tables = try Self.loadCatalogs()
    let yuyu = try #require(tables["Yuyu"])
    #expect(vectors.version == 3)

    // 1. Systems: presets and desktop menu order for mac & windows
    for (os, system) in vectors.systems {
      let mac = os == "mac"
      #expect(Shortcut.presets(isMac: mac).map(\.id) == system.presets)
      #expect(List.desktopMenu(from: [], isMac: mac).map(\.id) == system.menu)
    }

    // 2. Normalization for both macOS and Windows (24-scalar names incl. 24x 🎨, hand+off->off, bare Win on Windows)
    let cleanMac = try #require(Shortcut.read(vectors.normalize.input, isMac: vectors.normalize.os == "mac"))
    #expect(cleanMac.map(\.json) == vectors.normalize.expected)
    let cleanWindows = try #require(Shortcut.read(vectors.normalize.input, isMac: false))
    #expect(cleanWindows.map(\.json) == vectors.normalize.expectedWindows)

    // 3. Groups and desktop menu + mobile Actions panel ordering
    for entry in vectors.groups {
      let mac = entry.os == "mac"
      let stored = try #require(Shortcut.read(entry.input, isMac: mac))
      let split = List.groups(from: stored, isMac: mac)
      #expect(split.hand.map(\.id) == entry.hand)
      #expect(split.others.map(\.id) == entry.others)
      #expect(List.desktopMenu(from: stored, isMac: mac).map(\.id) == entry.menu)

      let panel = List.panelItems(from: stored, isMac: mac, ready: true)
      #expect(Array(panel.prefix(4).map(\.id)) == List.panelFixedIds)
      #expect(Set(panel.map(\.id)).count == panel.count)
      let extraHand = split.hand.map(\.id).filter { !List.panelFixedIds.contains($0) }
      let extraCustom = split.others.filter(\.isCustom).map(\.id).filter { !List.panelFixedIds.contains($0) }
      #expect(panel.map(\.id) == List.panelFixedIds + extraHand + extraCustom)
      #expect(List.panelItems(from: stored, isMac: mac, ready: false).map(\.id) == List.panelFixedIds)
    }

    // 4. All 26 edit vectors (pin, unpin, move, add, edit, delete, duplicate, full, invalid, noWrite)
    for (index, entry) in vectors.edits.enumerated() {
      let mac = entry.os == "mac"
      let base = try #require(Shortcut.read(entry.input, isMac: mac))
      let edit = try Self.decodeEdit(entry.edit, isMac: mac)
      let result = List.apply(edit, to: base, isMac: mac)
      if case .add(let item, let nameChanged) = edit, item.key(isMac: mac).isValid(isMac: mac) {
        let duplicate = List.isDuplicate(
          item.key(isMac: mac), in: base, isMac: mac, nameChanged: nameChanged, atHand: item.isAtHand)
        #expect(duplicate == (entry.error == "duplicate"), "isDuplicate edit[\(index)]")
      }
      if let expectedError = entry.error {
        let error = try #require(List.EditError(rawValue: expectedError))
        #expect(result == .failure(error), "edit[\(index)]")
      } else {
        let expected = try #require(entry.expected)
        switch result {
        case .success(let items):
          #expect(items.map(\.json) == expected, "edit[\(index)]")
          if entry.noWrite == true {
            #expect(items == base, "noWrite edit[\(index)]")
          }
        case .failure(let error):
          Issue.record("edit[\(index)] unexpectedly failed with \(error)")
        }
      }
    }

    // 5. All 26 recognized shortcuts (including modifier-order insensitivity and zh/en catalog names)
    for entry in vectors.recognized {
      let mac = entry.os == "mac"
      let modifiers = try entry.key.modifiers.map { try #require(RemoteDesktopModifier(rawValue: $0)) }
      let key = Shortcut.Key(code: entry.key.code, modifiers: modifiers)
      #expect(List.recognize(key, isMac: mac) == entry.id)
      let reversed = Shortcut.Key(code: entry.key.code, modifiers: modifiers.reversed())
      #expect(List.recognize(reversed, isMac: mac) == entry.id)
      let titleKey = try #require(List.titleKey(for: entry.id))
      let table = try #require(tables[titleKey.table])
      #expect(try table.text(titleKey.key, in: "zh-Hans") == entry.name)
      #expect(try table.text(titleKey.key, in: "en") == entry.nameEn)
    }

    // 6. All 27 cases: key, literal flag, wire events, symbols (incl. Mac Esc), and zh/en titles
    for example in vectors.cases {
      try #require(example.os == "mac" || example.os == "windows")
      let mac = example.os == "mac"
      let item = try #require(Shortcut.read([example.item], isMac: mac)?.first)
      #expect(item.json == example.item)
      let key = item.key(isMac: mac)
      #expect(key.json == example.key)
      #expect(key.needsLiteralControl(isMac: mac) == example.literal, "literal \(example.os) \(item.id)")

      let messages = try key.events.map { event -> JSONValue in
        var message = try #require(event.json.objectValue)
        if message["modifiers"] == nil { message["modifiers"] = [] }
        return .object(message)
      }
      #expect(messages == example.events, "\(example.os) \(item.id)")

      if example.literal {
        let literalMessages = try key.events(literal: true).map { event -> JSONValue in
          var message = try #require(event.json.objectValue)
          if message["modifiers"] == nil { message["modifiers"] = [] }
          return .object(message)
        }
        let expectedLiteral = try example.events.map { event -> JSONValue in
          var message = try #require(event.objectValue)
          message["literal"] = .bool(true)
          return .object(message)
        }
        #expect(literalMessages == expectedLiteral, "literal events \(example.os) \(item.id)")
      }

      let label = item.titleKey(isMac: mac)
      #expect((label != nil) == !item.id.hasPrefix("u-"))
      for language in ["zh-Hans", "en"] {
        let space = try yuyu.text("Space", in: language)
        let symbol = key.symbol(isMac: mac, space: space)
        #expect(symbol == (language == "en" ? example.symbolEn : example.symbol))
        let title: String
        if let label {
          let table = try #require(tables[label.table])
          title = try table.text(label.key, in: language)
        } else {
          title = item.name ?? symbol
        }
        let expectedTitle = language == "en" ? example.nameEn : example.name
        #expect(title == expectedTitle, "\(example.os) \(item.id) \(language)")
      }
    }
  }

  @Test func missingEmptyMalformedAndCustomLimitStayDistinct() throws {
    #expect(Shortcut.read(.null, isMac: true) == nil)
    #expect(Shortcut.read(["mac": []], isMac: true) == nil)
    #expect(Shortcut.read([], isMac: true) == [])
    let entries: [JSONValue] = [
      ["id": "copy"],
      ["id": "copy", "key": .null],
      ["id": "paste", "name": .null],
      ["id": "startMenu", "hand": true],
      ["id": "u-12345678", "key": ["code": "F1"]],
      ["id": "u-12345678", "name": .null, "key": ["code": "F1", "modifiers": []]],
      ["id": "u-12345678", "key": ["code": "F1", "modifiers": [false]]],
      ["id": "u-12345678", "key": ["code": "F1", "modifiers": ["meta", "ctrl", "alt", "shift", "ctrl"]]],
    ]
    #expect(Shortcut.read(.array(entries), isMac: true) == [])
    let valid: [JSONValue] = (0..<55).map { index in
      ["id": .string("u-\(10000000 + index)"), "key": ["code": "F1", "modifiers": []]]
    }
    let presetOverride: JSONValue = ["id": "copy", "off": true]
    let items = try #require(Shortcut.read(.array(entries + [valid[0]] + valid + [presetOverride]), isMac: true))
    #expect(items.map(\.json) == Array(valid.prefix(50)) + [presetOverride])
  }

  @Test func namesUse24UnicodeScalarsAndCustomKeysRoundTrip() throws {
    let key = Shortcut.Key(code: "NumpadEnter", modifiers: [.alt, .ctrl])
    let name = String(repeating: "🎨", count: 24)
    let item = try #require(Shortcut.custom(name: "\u{FEFF} \(name)", key: key, hand: true))
    #expect(item.name == name && item.isAtHand)
    #expect(item.id.wholeMatch(of: /u-[a-z0-9]{8}/) != nil)
    #expect(Shortcut.read([item.json], isMac: true) == [item])
    #expect(item.key(isMac: true) == item.key(isMac: false))
    #expect(Shortcut.custom(name: String(repeating: "🎨", count: 25), key: key) == nil)
    #expect(Shortcut.custom(name: String(repeating: "e\u{301}", count: 12), key: key) != nil)
    #expect(Shortcut.custom(name: String(repeating: "e\u{301}", count: 13), key: key) == nil)
    #expect(Shortcut.custom(name: "Switch to previous input", key: key)?.name == "Switch to previous input")
    #expect(Shortcut.custom(name: "Switch to previous inputs", key: key) == nil)
    #expect(Shortcut.custom(name: "A\nB", key: key) == nil)
    #expect(Shortcut.custom(name: "\u{85}A", key: key) == nil)
    #expect(Shortcut.custom(name: " \t", key: key) == nil)
    let unnamed = try #require(Shortcut.custom(name: "  ", key: key))
    #expect(unnamed.name == nil && unnamed.json["name"] == nil)
  }

  @Test func validatesTheMainKeySeparatelyFromHeldModifiers() throws {
    for code in [
      "F0", "F25", "F01", "Keya", "KeyK", "Digit10", "ControlLeft", "MetaLeft", "Numpad", "Numpad00",
    ] {
      #expect(Shortcut.custom(name: "", key: .init(code: code)) == nil)
    }
    for code in ["F1", "F24", "Digit0", "Numpad0", "NumpadAdd", "PrintScreen", "CapsLock", "KeyK"] {
      #expect(Shortcut.custom(name: "", key: .init(code: code)) != nil)
    }
    let duplicate = Shortcut.Key(code: "Delete", modifiers: [.alt, .alt])
    #expect(Shortcut.custom(name: "", key: duplicate) == nil)
    let single = Shortcut.Key(code: "BracketRight")
    #expect(single.symbol(isMac: true, space: "Space") == "]")
    #expect(single.events == [.key(code: "BracketRight", action: .down), .key(code: "BracketRight", action: .up)])

    // Mac Esc uses "Esc", never "⎋".
    let forceQuit = try #require(Shortcut.preset("forceQuit", isMac: true))
    #expect(forceQuit.key(isMac: true).symbol(isMac: true, space: "Space") == "⌥⌘Esc")

    // Bare Win key is valid on Windows (preset and custom), rejected on macOS.
    let startMenu = try #require(Shortcut.preset("startMenu", isMac: false, hand: true))
    #expect(Shortcut.preset("startMenu", isMac: true) == nil)
    #expect(
      startMenu.key(isMac: false).events == [
        .key(code: "MetaLeft", action: .down, modifiers: [.meta]),
        .key(code: "MetaLeft", action: .up, modifiers: []),
      ])
    let bareWin = Shortcut.Key(code: "MetaLeft")
    #expect(bareWin.isValid(isMac: false) && !bareWin.isValid(isMac: true))
    #expect(Shortcut.custom(id: "u-single00", name: "Menu", key: bareWin, isMac: false) != nil)
    #expect(Shortcut.custom(id: "u-single00", name: "Menu", key: bareWin, isMac: true) == nil)
    #expect(Shortcut.custom(id: "u-single22", key: .init(code: "MetaLeft", modifiers: [.ctrl]), isMac: false) == nil)
    for bad in ["ControlLeft", "AltLeft", "ShiftLeft", "MetaRight"] {
      #expect(Shortcut.custom(name: "", key: .init(code: bad), isMac: false) == nil)
    }
  }

  @Test func macCtrlShortcutsRequireLiteralCapabilityAndTagEveryEdge() throws {
    let allWindows = try #require(Shortcut.preset("allWindows", isMac: true, hand: true))
    let lockScreen = try #require(Shortcut.preset("lockScreen", isMac: true, hand: true))
    let customCtrl = try #require(
      Shortcut.custom(id: "u-0az19t5k", key: .init(code: "ArrowUp", modifiers: [.ctrl, .alt])))
    let inputSource = try #require(
      Shortcut.custom(id: "u-11111111", name: "Switch input source", key: .init(code: "Space", modifiers: [.ctrl])))
    let macCopy = try #require(Shortcut.preset("copy", isMac: true, hand: true))
    let winTaskManager = try #require(Shortcut.preset("taskManager", isMac: false, hand: true))

    let oldHost = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: true, session: nil, supportsLiteralInput: false)
    let literalHost = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: true, session: nil, supportsLiteralInput: true)

    for item in [allWindows, lockScreen, customCtrl, inputSource] {
      #expect(!oldHost.canSend(item, isMac: true))
      var blocked: [RemoteDesktopInputEvent] = []
      let blockedSent = oldHost.send(item, isMac: true) { blocked.append($0) }
      #expect(!blockedSent)
      #expect(blocked.isEmpty)

      #expect(literalHost.canSend(item, isMac: true))
      var sent: [RemoteDesktopInputEvent] = []
      let literalSent = literalHost.send(item, isMac: true) { sent.append($0) }
      #expect(literalSent)
      #expect(sent == item.key(isMac: true).events(literal: true))
      #expect(sent.allSatisfy { $0.json["literal"] == .bool(true) })
    }

    // Non-Ctrl Mac shortcuts and Windows Ctrl shortcuts never require or emit literal: true.
    for (item, mac) in [(macCopy, true), (winTaskManager, false), (customCtrl, false)] {
      #expect(oldHost.canSend(item, isMac: mac))
      #expect(literalHost.canSend(item, isMac: mac))
      var events: [RemoteDesktopInputEvent] = []
      let ok = literalHost.send(item, isMac: mac) { events.append($0) }
      #expect(ok)
      #expect(events == item.key(isMac: mac).events)
      #expect(events.allSatisfy { $0.json["literal"] == nil })
    }
  }

  @Test func draftOrdersModifiersMapsTabsAndRecordsHardwareKeyboardPresses() throws {
    var draft = RemoteDesktopShortcutDraft()
    draft.toggle(.meta)
    draft.toggle(.shift)
    draft.toggle(.ctrl)
    #expect(draft.modifiers(isMac: true) == [.ctrl, .shift, .meta])
    #expect(draft.modifiers(isMac: false) == [.meta, .ctrl, .shift])
    #expect(draft.key(isMac: true) == nil)

    draft.select("KeyK")
    #expect(draft.key(isMac: true) == .init(code: "KeyK", modifiers: [.ctrl, .shift, .meta]))
    draft.select("KeyK")
    #expect(draft.key(isMac: true) == nil)

    // External hardware keyboard capture (e.g. iPad Smart Keyboard): ignores pure modifiers.
    let ctrlOnly = draft.recordHardwareKey(hidUsage: 0xE0, modifiers: [.ctrl])
    #expect(!ctrlOnly)
    let metaOnly = draft.recordHardwareKey(hidUsage: 0xE3, modifiers: [.meta])
    #expect(!metaOnly)
    let hitA = draft.recordHardwareKey(hidUsage: 0x04, modifiers: [.meta, .shift])
    #expect(hitA)
    #expect(draft.key(isMac: true) == .init(code: "KeyA", modifiers: [.shift, .meta]))
    let hitZero = draft.recordHardwareKey(hidUsage: 0x27, modifiers: [.ctrl])
    #expect(hitZero)
    #expect(draft.key(isMac: false) == .init(code: "Digit0", modifiers: [.ctrl]))
    let hitF1 = draft.recordHardwareKey(hidUsage: 0x3A, modifiers: [])
    #expect(hitF1)
    #expect(draft.code == "F1")
    let hitF24 = draft.recordHardwareKey(hidUsage: 0x73, modifiers: [.alt])
    #expect(hitF24)
    #expect(draft.code == "F24")
    let hitUp = draft.recordHardwareKey(hidUsage: 0x52, modifiers: [.ctrl])
    #expect(hitUp)
    #expect(draft.code == "ArrowUp")

    // Windows bare Win key works both by toggling Win alone and via hardware keyboard capture.
    var winDraft = RemoteDesktopShortcutDraft()
    winDraft.toggle(.meta)
    #expect(winDraft.key(isMac: true) == nil)
    #expect(winDraft.key(isMac: false) == .init(code: "MetaLeft", modifiers: []))
    winDraft.toggle(.ctrl)
    #expect(winDraft.key(isMac: false) == nil)
    let winFromPreset = RemoteDesktopShortcutDraft(key: .init(code: "MetaLeft"))
    #expect(winFromPreset.hasModifier(.meta) && winFromPreset.code == nil)
    #expect(winFromPreset.key(isMac: false) == .init(code: "MetaLeft", modifiers: []))
    var hwWin = RemoteDesktopShortcutDraft()
    let hwWinHit = hwWin.recordHardwareKey(hidUsage: 0xE3, modifiers: [.meta], isMac: false)
    #expect(hwWinHit && hwWin.key(isMac: false) == .init(code: "MetaLeft", modifiers: []))
    let hwWinCtrl = hwWin.recordHardwareKey(hidUsage: 0xE3, modifiers: [.ctrl, .meta], isMac: false)
    #expect(!hwWinCtrl)

    #expect(RemoteDesktopShortcutDraft.tab(for: "KeyZ") == .lettersAndNumbers)
    #expect(RemoteDesktopShortcutDraft.tab(for: "Digit9") == .lettersAndNumbers)
    #expect(RemoteDesktopShortcutDraft.tab(for: "F1") == .functionKeys)
    #expect(RemoteDesktopShortcutDraft.tab(for: "F24") == .functionKeys)
    #expect(RemoteDesktopShortcutDraft.tab(for: "Space") == .other)
    #expect(RemoteDesktopShortcutDraft.tab(for: "ArrowUp") == .other)
    #expect(RemoteDesktopShortcutDraft.tab(for: "Slash") == .other)
  }

  @Test func moveEditMapsListDragIndices() throws {
    let a = try #require(Shortcut.preset("copy", isMac: true, hand: true))
    let b = try #require(Shortcut.preset("paste", isMac: true, hand: true))
    let c = try #require(Shortcut.preset("save", isMac: true, hand: true))
    let hand = [a, b, c]
    #expect(List.moveEdit(in: hand, from: IndexSet(integer: 0), to: 0) == nil)
    #expect(List.moveEdit(in: hand, from: IndexSet(integer: 0), to: 1) == nil)
    #expect(
      List.moveEdit(in: hand, from: IndexSet(integer: 0), to: 3) == .move(id: "copy", target: "save", after: true))
    #expect(
      List.moveEdit(in: hand, from: IndexSet(integer: 2), to: 0) == .move(id: "save", target: "copy", after: false))
    #expect(
      List.moveEdit(in: hand, from: IndexSet(integer: 2), to: 1) == .move(id: "save", target: "paste", after: false))
  }

  @Test func unnamedRowsShowAndSpeakKeysOnceWhileNamedRowsKeepTrailingKeys() {
    let named = List.rowPresentation(title: "切换应用", symbol: "⌘⇥")
    #expect(named.leadingTitle == "切换应用")
    #expect(named.showsTrailingKeys)
    #expect(named.accessibilityText == "切换应用, ⌘⇥")

    let unnamedMac = List.rowPresentation(title: nil, symbol: "⇧⌘T")
    #expect(unnamedMac.leadingTitle == nil)
    #expect(!unnamedMac.showsTrailingKeys)
    #expect(unnamedMac.accessibilityText == "⇧⌘T")

    let unnamedWin = List.rowPresentation(title: "", symbol: "Ctrl+Shift+K")
    #expect(unnamedWin.leadingTitle == nil)
    #expect(!unnamedWin.showsTrailingKeys)
    #expect(unnamedWin.accessibilityText == "Ctrl+Shift+K")
  }

  @Test func hardwareKeyCapturePairsKeyUpAndReleasesHeldKeysOnFocusLoss() {
    var capture = RemoteDesktopShortcutKeyCapture()
    var recorded = 0

    // Inactive capture passes presses through without recording.
    let inactiveDown = capture.begin(usage: 0x0E, active: false) {
      recorded += 1
      return true
    }
    #expect(!inactiveDown)
    #expect(recorded == 0 && capture.activeUsages.isEmpty)

    // Accepted key-down swallows repeat presses and its matching key-up, while leaving other keys alone.
    let firstDown = capture.begin(usage: 0x0E, active: true) {
      recorded += 1
      return true
    }
    let repeatDown = capture.begin(usage: 0x0E, active: true) {
      recorded += 1
      return true
    }
    #expect(firstDown && repeatDown)
    #expect(recorded == 1 && capture.activeUsages == [0x0E])
    let otherUp = capture.end(usage: 0x04)
    #expect(!otherUp)
    let matchedUp = capture.end(usage: 0x0E)
    #expect(matchedUp)
    let extraUp = capture.end(usage: 0x0E)
    #expect(!extraUp && capture.activeUsages.isEmpty)

    // Unaccepted key-down (e.g. pure modifier on Mac) is not tracked, so key-up passes through too.
    let modifierDown = capture.begin(usage: 0xE3, active: true) { false }
    let modifierUp = capture.end(usage: 0xE3)
    #expect(!modifierDown && !modifierUp)

    // Losing focus mid-press synthesizes releases for all held keys and clears state for later recording.
    let heldF = capture.begin(usage: 0x0F, active: true) {
      recorded += 1
      return true
    }
    let heldA = capture.begin(usage: 0x04, active: true) {
      recorded += 1
      return true
    }
    #expect(heldF && heldA)
    let released = capture.loseFocus()
    #expect(released == [0x04, 0x0F])
    #expect(capture.activeUsages.isEmpty)
    let afterLoss = capture.loseFocus()
    #expect(afterLoss.isEmpty)
    let nextDown = capture.begin(usage: 0x0F, active: true) {
      recorded += 1
      return true
    }
    #expect(nextDown && recorded == 4)
  }

  @Test func clipNameInputPreservesMarkedTextDuringCompositionAndClipsAfterCommit() {
    let twentyTwo = String(repeating: "汉", count: 22)
    let composing = twentyTwo + "zhongwen"
    // While IME marked text is active, text exceeding 24 scalars is never cut.
    #expect(Shortcut.clipNameInput(composing, isComposing: true) == composing)
    // Once committed, text is clipped to 24 Unicode scalars and control characters are stripped.
    let committed = String(repeating: "汉", count: 25)
    #expect(Shortcut.clipNameInput(committed, isComposing: false) == String(repeating: "汉", count: 24))
    #expect(Shortcut.clipNameInput("ab\nc\u{0007}d", isComposing: false) == "abcd")
    // Surrogate-pair emojis count by Unicode scalar without splitting.
    let emoji25 = String(repeating: "🎨", count: 25)
    #expect(Shortcut.clipNameInput(emoji25, isComposing: false) == String(repeating: "🎨", count: 24))
  }
}
