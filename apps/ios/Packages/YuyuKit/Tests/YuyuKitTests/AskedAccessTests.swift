import Foundation
import Testing

@testable import YuyuKit

/// What Codex asks to use, from a computer set to English, on a phone in Chinese.
@Suite(.serialized) struct AskedAccessTests {
  private static let folder = "/Users/me/Projects/app/build/intermediates/compile/outputs/release/arm64"
  private static let words = "- Network access\n- Read /etc/hosts\n- Write \(folder)"
  private static let written = ["Network access", "Read /etc/hosts", "Write \(folder)"]
  private static let lines: [JSONValue] = [
    ["key": "codex.approval.network"],
    ["key": "codex.approval.read", "params": ["path": "/etc/hosts"]],
    ["key": "codex.approval.write", "params": ["path": .string(folder)]],
  ]

  /// Codex's "More permissions".
  private static let access: JSONObject = [
    "title": "More permissions", "toolKind": "other",
    "permission": [
      "requestId": "r:1", "risk": "safe",
      "options": [
        ["id": "allow_permissions_turn", "name": "Allow for this turn", "kind": "allow_once"],
        ["id": "allow_permissions_session", "name": "Allow for this session", "kind": "allow_always"],
        ["id": "reject_permissions", "name": "Deny, and keep going", "kind": "reject_once"],
      ],
    ],
  ]

  private static let npm: JSONObject = [
    "title": "Run a command", "toolKind": "execute", "rawInput": "npm ci",
    "permission": [
      "requestId": "r:1", "risk": "safe",
      "options": [
        ["id": "allow_once", "name": "Allow once", "kind": "allow_once"],
        ["id": "cancel", "name": "Deny, and say what to do instead", "kind": "reject_once"],
      ],
    ],
  ]

  private func request(_ content: JSONValue...) throws -> ToolEntry { try tool(Self.access, content) }

  private func command(_ content: JSONValue...) throws -> ToolEntry { try tool(Self.npm, content) }

  private func tool(_ fields: JSONObject, _ content: [JSONValue]) throws -> ToolEntry {
    let entry: JSONObject = ["id": "t:1", "status": "pending", "locations": [], "content": .array(content)]
    return try kept(JSONValue.object(entry.merging(changes: fields)).decode())
  }

  /// The same request as a Bot passes it on, without content from a computer that sends none.
  private func passedOn(_ fields: JSONObject, _ content: JSONValue...) throws -> ToolEntry {
    var entry: JSONObject = ["id": "e:1", "workSessionId": "s:2"]
    entry["toolTitle"] = fields["title"]
    if !content.isEmpty { entry["content"] = .array(content) }
    let work: BotWorkRequestEntry = try kept(JSONValue.object(entry.merging(changes: fields)).decode())
    return work.syntheticToolEntry
  }

  /// An entry as this app keeps it, through its cache and back.
  private func kept<Entry: Codable>(_ entry: Entry) throws -> Entry {
    try JSONDecoder().decode(Entry.self, from: JSONEncoder().encode(entry))
  }

  private func text(_ markdown: String, _ lines: [JSONValue]? = nil) -> JSONValue {
    var item: JSONObject = ["type": "markdown", "markdown": .string(markdown)]
    if let lines { item["permissionLines"] = .array(lines) }
    return .object(item)
  }

  @Test func listsTheAccessInTheAppsLanguage() async throws {
    let list = text(Self.words, Self.lines)
    let tools = [
      try request(list), try command(list), try passedOn(Self.access, list), try passedOn(Self.npm, list),
    ]
    try await ShownLanguageTestGate.withLanguage("zh-Hans") {
      for tool in tools {
        #expect(tool.asksForAccess)
        #expect(tool.askedAccess == ["网络访问", "读取 /etc/hosts", "写入 \(Self.folder)"])
      }
    }
    try await ShownLanguageTestGate.withLanguage("en") {
      for tool in tools { #expect(tool.askedAccess == Self.written) }
    }
  }

  @Test func keepsTheComputersWordsForWhatItCannotWord() async throws {
    let newer: JSONValue = ["key": "codex.approval.melt"]
    let pathless: JSONValue = ["key": "codex.approval.write"]
    // An older computer sends no list, and a newer one what this version can't read.
    let unread: [[JSONValue]?] = [nil, [], ["network"], Self.lines + [newer], Self.lines + [pathless]]
    let tools = try unread.flatMap { lines in
      let list = text(Self.words, lines)
      return [try request(list), try command(list), try passedOn(Self.access, list)]
    }
    try await ShownLanguageTestGate.withLanguage("zh-Hans") {
      for tool in tools { #expect(tool.askedAccess == Self.written) }
    }
  }

  @Test func tellsAccessLeftUnsaidFromNoneAsked() throws {
    for unsaid in [try request(), try passedOn(Self.access)] {
      #expect(unsaid.asksForAccess && unsaid.askedAccess.isEmpty)
    }

    // What an agent repeats or prints of a command is no access.
    for tool in [try command(), try command(text("npm ci"), text("`$ npm ci`"), text("```\nnpm ERR!\n```"))] {
      #expect(!tool.asksForAccess && tool.askedAccess.isEmpty)
    }
    var answered = try request(text(Self.words, Self.lines))
    answered.permission = nil
    #expect(!answered.asksForAccess && answered.askedAccess.isEmpty)
  }

  @Test func offersNoQuickAnswerWhereTheAccessIsNotShown() throws {
    let list = text(Self.words, Self.lines)
    for tool in [try request(list), try request(), try passedOn(Self.access)] { #expect(!tool.isBatchSafePermission) }
    for tool in [try command(list), try passedOn(Self.npm, list)] {
      #expect(
        !tool.isBatchSafePermission
          && SessionsSnapshot.Row.widgetInlinePermission(for: tool, folder: nil, blockInlineAllow: false) == nil)
    }

    for plain in [try command(), try passedOn(Self.npm)] {
      #expect(
        plain.isBatchSafePermission
          && SessionsSnapshot.Row.widgetInlinePermission(for: plain, folder: nil, blockInlineAllow: false) != nil)
    }
  }
}
