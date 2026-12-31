import Foundation
import Testing

@testable import YuyuKit

private let hostId = Relay.hostId(publicKey: Data("attention-parts-tests".utf8))

/// What a host seals, with the text it wrote in its own language.
private func content(_ kind: String, _ parts: JSONValue?, _ more: [String: JSONValue] = [:]) throws -> PushContent {
  var json: [String: JSONValue] = [
    "v": 1, "host": .string(hostId), "hostName": "Studio", "at": 1_762_560_000_000, "tag": "t",
    "kind": .string(kind), "sessionId": "s-1", "title": "修登录 · 已完成", "body": "原文",
  ]
  if let parts { json["parts"] = parts }
  json.merge(more) { _, new in new }
  return try #require(PushContent(json: .object(json)))
}

private func notification(_ kind: String, _ parts: JSONValue?, _ more: [String: JSONValue] = [:]) throws
  -> PushPresentation
{
  try #require(PushPresentation(content(kind, parts, more)))
}

@Suite(ShownLanguageScope("en")) struct AttentionPartsTests {
  @Test(
    arguments: [
      (["kind": "run", "command": "npm test"], "Wants to run npm test"),
      (["kind": "run", "command": "ls %@", "moreLines": 2], "Wants to run ls %@ … and 2 more lines"),
      (["kind": "run", "agentWords": "Runs it", "moreLines": 2], "Wants to run a command. The agent says: Runs it"),
      (["kind": "run"], "Wants to run a command"),
      (["kind": "edit", "file": "src/a.ts"], "Wants to edit src/a.ts"),
      (["kind": "delete", "file": "a.ts", "moreFiles": 3], "Wants to delete a.ts and 3 more files"),
      (["kind": "move", "agentWords": "Old notes"], "Wants to move Old notes"),
      (["kind": "use", "tool": "search"], "Wants to use search"),
      (["kind": "ask", "question": "哪一个？"], "Asks: 哪一个？"),
      (["kind": "permission"], "Asks for permission"),
    ] as [(JSONValue, String)])
  func saysARequestInThisLanguage(parts: JSONValue, words: String) throws {
    let shown = try notification("permission", parts)
    #expect(shown.body == words)
    #expect(shown.title == "修登录 · 已完成")
    #expect(LiveActivityShown(try content("waiting", parts, ["count": 1])).text == words)
  }

  @Test(
    arguments: [
      (["reply": "修好了。", "done": true, "changedFiles": 2], "Fix login · done", "修好了。 2 files changed."),
      (["reply": "ok", "backgroundTasks": 2], "Fix login", "Replied, 2 background tasks still running · ok"),
      (["reason": "end_turn", "done": true], "Fix login · done", "Finished"),
      (["reason": "cancelled"], "Fix login", "Cancelled"),
      (["reason": "max_tokens"], "Fix login", "Stopped at the token limit"),
      (["reason": "max_turn_requests"], "Fix login", "Stopped at the request limit"),
      (["reason": "refusal"], "Fix login", "The agent refused"),
      // The reply was too long to send twice, so only the text has it.
      (["done": true, "changedFiles": 2], "Fix login · done", "原文"),
    ] as [(JSONObject, String, String)])
  func saysHowATurnEndedInThisLanguage(facts: JSONObject, title: String, body: String) throws {
    let parts = facts.merging(["kind": "turn-ended", "session": "Fix login"]) { _, new in new }
    let shown = try notification("turn-ended", .object(parts))
    #expect(shown.title == title)
    #expect(shown.body == body)
  }

  @Test(
    arguments: [
      nil, .null, 3, [:], ["kind": "dance"], ["kind": "use"], ["kind": "ask", "question": ""],
      ["kind": "run", "command": 3], ["kind": "run", "command": "a", "moreLines": 0],
      ["kind": "run", "command": "a", "moreLines": "2"], ["kind": "edit", "file": "a", "moreFiles": 1.5],
      ["kind": "edit"], ["kind": "turn-ended", "session": "s", "reason": "end_turn"],
      ["kind": "run", "command": .string(String(repeating: "x", count: 401))],
      // Its words would not fit where the command alone does.
      ["kind": "run", "command": .string(String(repeating: "x", count: 400))],
    ] as [JSONValue?])
  func keepsTheTextAsSentWhenThePartsCannotSayIt(parts: JSONValue?) throws {
    let shown = try notification("permission", parts)
    #expect(shown.title == "修登录 · 已完成")
    #expect(shown.body == "原文")
  }

  @Test func keepsTheTextOfATurnWithMalformedParts() throws {
    for parts: JSONValue in [
      ["kind": "turn-ended"], ["kind": "turn-ended", "session": "s", "reason": "tired"], ["kind": "permission"],
      ["kind": "turn-ended", "session": "s", "reply": "r", "changedFiles": -1],
    ] {
      let shown = try notification("turn-ended", parts)
      #expect(shown.title == "修登录 · 已完成")
      #expect(shown.body == "原文")
    }
  }

  @Test(arguments: ["permission", "waiting"], ["想运行 pnpm test", "Wants to run pnpm test"])
  func approvesPendingCommand(kind: String, body: String) throws {
    let entry = ThreadEntry(json: [
      "kind": "tool", "id": "t", "title": "Shell", "toolKind": "execute", "status": "pending",
      "content": [], "locations": [], "rawInput": #"{"command":"pnpm test"}"#,
      "permission": [
        "requestId": "r-1", "risk": "safe",
        "options": [
          ["id": "once", "kind": "allow_once", "name": "Allow once"],
          ["id": "deny", "kind": "reject_once", "name": "Deny"],
        ],
      ],
    ])
    for (template, hasParts) in [(false, false), (true, true), (true, false), (false, true)] {
      var fields: JSONObject = [
        "requestId": "r-1", "actionKind": "execute", "body": .string(body),
        "actions": [
          "allow": ["optionId": "once", "label": "Allow once"], "deny": ["optionId": "deny", "label": "Deny"],
        ],
      ]
      if kind == "waiting" { fields["count"] = 1 }
      if template { fields["bodyTemplate"] = ["key": "attention.wantsToRun", "params": ["command": "pnpm test"]] }
      let parts: JSONValue? = hasParts ? ["kind": "run", "command": "pnpm test"] : nil
      let push = try content(kind, parts, fields)
      let notice = try #require(kind == "waiting" ? LiveActivityShown(push).answer : PushNotice(push))
      #expect(notice.allow == "once")
      let id = try #require(notice.requestId)
      #expect(PushNotice.checkNotificationAllow(entries: [entry], requestId: id) == .allow)
    }
  }

  @Test func answersClippedQuestions() throws {
    let long = "Which files should be exported? " + String(repeating: "Include the test reports. ", count: 16)
    let trimmed = "  Which files should be exported?  "
    func entry(_ text: String, secret: Bool = false, multi: Bool = false, allowsText: Bool = true, count: Int = 1)
      -> ThreadEntry
    {
      let question: JSONValue = [
        "header": "Export", "question": .string(text), "multiSelect": .bool(multi),
        "options": [["label": "All"], ["label": "Reports"]], "allowsText": .bool(allowsText), "secret": .bool(secret),
      ]
      return ThreadEntry(json: [
        "kind": "tool", "id": "t", "title": "Export", "toolKind": "other", "status": "pending",
        "content": [], "locations": [],
        "permission": [
          "requestId": "r-1", "options": [], "questions": .array(Array(repeating: question, count: count)),
        ],
      ])
    }
    for limit in [80, 140, 400, 0] {
      let question = limit == 0 ? trimmed : long
      let body = limit == 0 ? trimmed : String(long.prefix(limit - 1)) + "…"
      let push = try content("permission", nil, ["body": .string(body), "actionKind": "question", "requestId": "r-1"])
      var notice = try #require(PushNotice(push))
      #expect(notice.requestText != question)
      let live = [entry(question)]
      #expect(notice.checkNotificationQuestion(entries: live, choice: 1) == .allow)
      #expect(notice.checkNotificationQuestion(entries: live) == .allow)
      notice.requestText = nil
      #expect(notice.checkNotificationQuestion(entries: live) == .allow)
    }
    let question = "Which files should be exported?"
    let push = try content(
      "permission", nil, ["body": .string(question), "actionKind": "question", "requestId": "r-1"])
    let notice = try #require(PushNotice(push))
    let live = [entry(question)]
    #expect(notice.checkNotificationQuestion(entries: [entry(question, secret: true)]) == .allow)
    #expect(notice.checkNotificationQuestion(entries: live, choice: 2) == .reject)
    #expect(notice.checkNotificationQuestion(entries: [entry(question, multi: true)]) == .reject)
    #expect(notice.checkNotificationQuestion(entries: [entry(question, allowsText: false)]) == .reject)
    #expect(notice.checkNotificationQuestion(entries: [entry(question, count: 2)]) == .reject)
    #expect(notice.checkNotificationQuestion(entries: []) == .notFound)
    #expect(notice.checkNotificationQuestion(entries: live + live) == .reject)
  }

  @Test func leavesTheAnswersToTheHost() throws {
    let answers: [String: JSONValue] = [
      "requestId": "r-1", "agentId": "codex", "actionKind": "execute", "body": "想运行 npm test",
      "actions": ["allow": ["optionId": "allow", "label": "允许"], "deny": ["optionId": "deny", "label": "拒绝"]],
    ]
    let parts: JSONValue = ["kind": "run", "command": "npm test"]
    let plain = try notification("permission", nil, answers)
    let worded = try notification("permission", parts, answers)
    #expect(worded.notice.requestText == "Wants to run npm test")
    #expect(plain.notice.requestText == "想运行 npm test")
    var wordedNotice = worded.notice
    var plainNotice = plain.notice
    wordedNotice.requestText = nil
    plainNotice.requestText = nil
    #expect(plainNotice.allow == "allow")
    #expect(plain.category == PushNotice.permissionCategory)
    #expect(worded.category == plain.category)
    #expect(wordedNotice == plainNotice)
    // Without the host's answers the parts add none.
    #expect(try notification("permission", parts, ["requestId": "r-1"]).category == "")
    let live = answers.merging(["count": 1]) { _, new in new }
    var wordedLive = try #require(LiveActivityShown(try content("waiting", parts, live)).answer)
    var plainLive = try #require(LiveActivityShown(try content("waiting", nil, live)).answer)
    #expect(wordedLive.requestText == "Wants to run npm test")
    #expect(plainLive.requestText == "想运行 npm test")
    wordedLive.requestText = nil
    plainLive.requestText = nil
    #expect(wordedLive.allow == "allow")
    #expect(wordedLive == plainLive)

    for (body, details): (JSONValue, JSONValue) in [
      ("想运行 git status", parts),
      ("想运行 npm test && pwd", parts),
      ("想运行 npm test…", parts),
      ("想运行 npm test …（后面还有 1 行）", ["kind": "run", "command": "npm test", "moreLines": 1]),
    ] {
      var fields = live
      fields["body"] = body
      let notice = try notification("permission", details, fields).notice
      let card = try #require(LiveActivityShown(try content("waiting", details, fields)).answer)
      #expect(notice.allow == nil && card.allow == nil)
      #expect(notice.deny == "deny" && card.deny == "deny")
    }
  }

  @Test func addsNothingWhereDetailsAreOff() throws {
    var hidden = try content("permission", ["kind": "run", "command": "npm test"])
    hidden.title = nil
    hidden.body = nil
    #expect(try #require(PushPresentation(hidden)).body.contains("npm") == false)
    var waiting = try content("waiting", ["kind": "run", "command": "npm test"], ["count": 1])
    waiting.title = nil
    waiting.body = nil
    #expect(LiveActivityShown(waiting).text == nil)
  }
}
