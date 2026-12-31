import Foundation
import Testing

@testable import YuyuKit

@Suite(ShownLanguageScope("en")) struct RemoteDesktopShortcutTests {
  private typealias Shortcut = RemoteDesktopShortcut

  private struct Vectors: Decodable {
    struct Normalization: Decodable {
      let input: JSONValue
      let expected: [JSONValue]
    }
    struct Example: Decodable {
      let os: String
      let item: JSONValue
      let name: String
      let nameEn: String
      let key: JSONValue
      let symbol: String
      let symbolEn: String
      let events: [JSONValue]
    }
    let defaults: [JSONValue]
    let normalize: Normalization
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

  @Test func sharedShortcutsUseTheAppCatalogsAndActualKeyMessages() throws {
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let file = root.appending(path: "src/shared/remote/rd-shortcut-vectors.json")
    let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
    var tables: [String: Catalog] = [:]
    for table in ["Yuyu", "Localizable"] {
      let url = root.appending(path: "apps/ios/YuyuCode/Resources/\(table).xcstrings")
      tables[table] = try JSONDecoder().decode(Catalog.self, from: Data(contentsOf: url))
    }
    let clean = try #require(Shortcut.read(vectors.normalize.input))
    #expect(clean.map(\.json) == vectors.normalize.expected)
    #expect(Shortcut.defaults.map(\.json) == vectors.defaults)
    for os in ["mac", "windows"] {
      let examples = vectors.cases.filter { $0.os == os }
      #expect(examples.count == 14)
      let presets = examples.filter { $0.item["key"] == nil }
      #expect(Shortcut.presets.map(\.json) == presets.map(\.item))
    }
    for example in vectors.cases {
      try #require(example.os == "mac" || example.os == "windows")
      let mac = example.os == "mac"
      let item = try #require(Shortcut.read([example.item])?.first)
      #expect(item.json == example.item)
      let key = item.key(isMac: mac)
      #expect(key.json == example.key)
      let messages = try key.events.map { event -> JSONValue in
        var message = try #require(event.json.objectValue)
        // The wire omits an empty modifiers array. The vectors spell it out.
        if message["modifiers"] == nil { message["modifiers"] = [] }
        return .object(message)
      }
      #expect(messages == example.events, "\(example.os) \(item.id)")

      let label = item.titleKey(isMac: mac)
      if !item.id.hasPrefix("u-") {
        let windows = ["search": "searchWindows", "forceQuit": "taskManager"]
        let expected = mac ? item.id : (windows[item.id] ?? item.id)
        #expect(item.labelKey(isMac: mac) == expected)
        #expect(label != nil)
      } else {
        #expect(label == nil)
      }
      let yuyu = try #require(tables["Yuyu"])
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
        #expect(title == (language == "en" ? example.nameEn : example.name))
      }
    }
  }

  @Test func missingEmptyAndMalformedListsStayDistinct() throws {
    #expect(Shortcut.read(.null) == nil)
    #expect(Shortcut.read(["mac": []]) == nil)
    #expect(Shortcut.read([]) == [])
    let entries: [JSONValue] = [
      ["id": "copy", "key": .null], ["id": "paste", "name": .null],
      ["id": "u-12345678", "key": ["code": "F1"]],
      ["id": "u-12345678", "name": .null, "key": ["code": "F1", "modifiers": []]],
      ["id": "u-12345678", "key": ["code": "F1", "modifiers": [false]]],
      ["id": "u-12345678", "key": ["code": "F1", "modifiers": ["meta", "ctrl", "alt", "shift", "ctrl"]]],
    ]
    #expect(Shortcut.read(.array(entries)) == [])
    let valid: [JSONValue] = (0..<30).map { index in
      ["id": .string("u-\(10000000 + index)"), "key": ["code": "F1", "modifiers": []]]
    }
    let items = try #require(Shortcut.read(.array(entries + [valid[0]] + valid)))
    #expect(items.map(\.json) == Array(valid.prefix(24)))
  }

  @Test func namesUseUnicodeScalarsAndCustomKeysRoundTrip() throws {
    let key = Shortcut.Key(code: "NumpadEnter", modifiers: [.alt, .ctrl])
    let name = String(repeating: "🦊", count: 16)
    let item = try #require(Shortcut.custom(name: "\u{FEFF} \(name)\n", key: key))
    #expect(item.name == name)
    let matches = item.id.wholeMatch(of: /u-[a-z0-9]{8}/) != nil
    #expect(matches)
    #expect(Shortcut.read([item.json]) == [item])
    #expect(item.key(isMac: true) == item.key(isMac: false))
    #expect(Shortcut.custom(name: String(repeating: "e\u{301}", count: 9), key: key) == nil)
    #expect(Shortcut.custom(name: "A\nB", key: key) == nil)
    #expect(Shortcut.custom(name: "\u{85}A", key: key) == nil)
    let unnamed = try #require(Shortcut.custom(name: " \t", key: key))
    #expect(unnamed.json["name"] == nil)
    #expect(Shortcut(id: "copy", name: "") == nil)
    #expect(Shortcut(id: "copy", key: key) == nil)
  }

  @Test func validatesTheMainKeySeparatelyFromHeldModifiers() throws {
    for code in ["F0", "F25", "F01", "Keya", "KeyK", "Digit10", "ControlLeft", "Numpad", "Numpad00"] {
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
  }
}
