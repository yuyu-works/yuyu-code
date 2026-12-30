import Foundation
import Testing

@testable import YuyuKit

/// What a request shows as the thing it asks to do, and where it may be allowed.
struct AskedSubjectTests {
  private func json(
    title: String = "Run the login tests", kind: String = "execute", raw: String?, description: String? = nil,
    reason: String? = nil, paths: [String] = [], digest: JSONValue? = nil, risk: String = "safe"
  ) -> JSONObject {
    var permission: JSONObject = [
      "requestId": "req", "risk": .string(risk),
      "options": [
        ["id": "once", "name": "Allow once", "kind": "allow_once"],
        ["id": "deny", "name": "Deny", "kind": "reject_once"],
      ],
    ]
    if let reason { permission["reason"] = .string(reason) }
    var entry: JSONObject = [
      "kind": "tool", "id": "t", "title": .string(title), "toolKind": .string(kind), "status": "pending",
      "content": [], "locations": .array(paths.map { ["path": .string($0)] }), "permission": .object(permission),
      "permissionResult": nil,
    ]
    if let raw { entry["rawInput"] = .string(raw) }
    if let description { entry["description"] = .string(description) }
    if let digest { entry["rawInputDigest"] = digest }
    return entry
  }

  private func tool(_ json: JSONObject) throws -> ToolEntry {
    guard case .tool(let tool) = ThreadEntry(json: json) else { throw CancellationError() }
    return tool
  }

  private func approval(_ json: JSONObject, folder: String? = nil) -> SwarmPendingApproval? {
    SwarmPendingApproval(
      entry: ThreadEntry(json: json), memberName: "verifier", sessionId: "s", requestedAt: 1,
      fallbackTitle: "Approval", folder: folder)
  }

  @Test func commandPrivacy() throws {
    struct Fixture: Decodable {
      var visible: [String: String]
      var hidden: [String: String]
      var command: String
      var preview: String
    }
    let fixture = try JSONDecoder().decode(Fixture.self, from: resource("command-privacy"))
    for (values, visible) in [(fixture.visible, true), (fixture.hidden, false)] {
      let env = String(decoding: try JSONEncoder().encode(values), as: UTF8.self)
      var entry = json(raw: "pwd")
      entry["commandInput"] = .string(#"{"command":"pwd","env":\#(env)}"#)
      let tool = try tool(entry)
      let review = try #require(AskedSubject(tool).reviewText)
      for (name, value) in values {
        #expect(review.contains("\"\(name)\""))
        #expect(review.contains(value) == visible)
      }
      #expect(!review.contains("hidden"))
      #expect(review.contains("<redacted>") != visible)
    }
    var entry = json(raw: fixture.command)
    var permission = try #require(entry["permission"]?.objectValue)
    permission["commandPreview"] = .string(fixture.preview)
    entry["permission"] = .object(permission)
    let request = try tool(entry)
    #expect(AskedSubject(request).reviewText == fixture.command)
    #expect(AskedSubject(request).externalLine == fixture.preview)
    #expect(PushNotice.checkNotificationAllow(entries: [.tool(request)], requestId: "req") == .rejectCommandContext)
    entry["commandInput"] = #"{"command":"API_TOKEN=sample pwd","cwd":"/demo"}"#
    entry.removeValue(forKey: "rawInput")
    let standalone = try tool(entry)
    #expect(AskedSubject(standalone).reviewText?.contains("API_TOKEN=sample pwd") == true)
    #expect(!LiveActivityShown.allowsLocalInlineApproval(for: request, folder: nil))
    #expect(SessionsSnapshot.Row.widgetInlinePermission(for: request, folder: nil, blockInlineAllow: false) == nil)
  }

  @Test func singleApprovalKeepsNonDestructiveCommandsOutOfBatches() throws {
    var entry = json(raw: "pwd")
    let safe = try tool(entry)
    var permission = try #require(entry["permission"]?.objectValue)
    permission.removeValue(forKey: "risk")
    // yuyu: The risk flag excludes a complete request from bulk approval, not individual review.
    let flags: [JSONObject] = [["risk": "risky"], ["risky": true]]
    for flag in flags {
      entry["permission"] = .object(permission.merging(flag) { _, new in new })
      let current = try tool(entry)
      #expect(current.effectivePermissionRisk == .risky)
      #expect(current.permissionReviewKey != safe.permissionReviewKey)
      #expect(current.allowsQuickApproval && !current.isBatchSafePermission)
      #expect(LiveActivityShown.allowsLocalInlineApproval(for: current, folder: nil))
      #expect(try approval(entry)?.approveOptionId == "once")
      #expect(
        SessionsSnapshot.Row.revalidateWidgetAllow(
          entries: [.tool(current)], requestId: "req", optionId: "once", folder: nil, blockInlineAllow: false
        ) == .allowed)
    }
  }

  @Test func quickApprovalRequiresTheSameCompletePermission() throws {
    var entry = json(raw: "pwd")
    let original = try #require(entry["permission"]?.objectValue)
    let legacy = try tool(entry)
    #expect(legacy.permission?.mustAsk == nil && legacy.allowsQuickApproval)
    #expect(legacy.isBatchSafePermission)
    #expect(LiveActivityShown.allowsLocalInlineApproval(for: legacy, folder: nil))
    #expect(try approval(entry)?.approveOptionId == "once")

    let changes: [JSONObject] = [
      ["mustAsk": true], ["clippedDetails": ["content"]], ["clippedDetails": ["locations"]],
      ["risk": "destructive"],
    ]
    for change in changes {
      entry["permission"] = .object(original.merging(change) { _, new in new })
      let current = try tool(entry)
      #expect(current.permissionReviewKey != legacy.permissionReviewKey)
      #expect(!current.allowsQuickApproval && !current.isBatchSafePermission)
      #expect(!LiveActivityShown.allowsLocalInlineApproval(for: current, folder: nil))
      #expect(try approval(entry)?.approveOptionId == nil)
      #expect(
        SessionsSnapshot.Row.revalidateWidgetAllow(
          entries: [.tool(current)], requestId: "req", optionId: "once", folder: nil, blockInlineAllow: false
        ) == .rejected)
    }

    entry["permission"] = .object(original.merging(["clippedDetails": []]) { _, new in new })
    #expect(try tool(entry).allowsQuickApproval)
  }

  @Test func commandContextRequiresReview() throws {
    var entry = json(raw: "pwd")
    let plain = try tool(entry)
    #expect(plain.isBatchSafePermission)
    for input in [
      #"{"command":"pwd","cwd":"/demo/sub"}"#,
      #"{"command":"pwd","env":{"NODE_ENV":"demo","API_TOKEN":"sample"}}"#,
      #"{"command":"pwd","remote":{"host":"demo"}}"#, "{",
    ] {
      entry["commandInput"] = .string(input)
      let request = try tool(entry)
      #expect(!request.isBatchSafePermission)
      #expect(!AskedSubject(request).isWholeInLine)
      #expect(approval(entry)?.approveOptionId == nil)
      #expect(request.permissionReviewKey != plain.permissionReviewKey)
      #expect(!AskedSubject(request).allowsInOneStep(lineFits: true, cardShown: true))
      #expect(PushNotice.checkNotificationAllow(entries: [.tool(request)], requestId: "req") == .rejectCommandContext)
      #expect(!LiveActivityShown.allowsLocalInlineApproval(for: request, folder: nil))
      #expect(SessionsSnapshot.Row.widgetInlinePermission(for: request, folder: nil, blockInlineAllow: false) == nil)
      if input != "{" {
        let shown = try #require(AskedSubject(request).reviewText)
        #expect(shown.contains("demo"))
        #expect(!shown.contains("command: null"))
        #expect(!shown.contains("sample"))
        #expect(!AskedSubject(request).line.contains("demo"))
      }
    }
  }

  @Test func commandReviewKeepsTheCommandWhenPathsReplaceIt() throws {
    for (kind, paths, target) in [
      ("read", ["/demo/file"], "file"), ("read", [], "cat file"), ("search", ["/demo/file"], "cat file"),
    ] {
      var entry = json(kind: kind, raw: "cat file", paths: paths)
      entry["commandInput"] = #"{"command":"cat file","cwd":"/demo/sub","env":{"DEMO_TOKEN":"sample"}}"#
      let subject = AskedSubject(try tool(entry), folder: "/demo")
      let review = try #require(subject.reviewText)
      #expect(subject.text == target)
      #expect(review.hasPrefix(target + "\n"))
      #expect(review.ranges(of: "cat file").count == 1)
      #expect(review.contains("/demo/sub"))
      #expect(!review.contains("sample"))
      #expect(!subject.isIncomplete)
      #expect(!subject.allowsInOneStep(lineFits: true, cardShown: true))
    }
  }

  @Test func aSingleLineSearchSummaryDoesNotReplaceTheFullCommand() throws {
    var entry = json(kind: "search", raw: "rg one\nrg two")
    entry["commandInput"] = #"{"command":"rg one\nrg two","cwd":"/demo"}"#
    let subject = AskedSubject(try tool(entry))
    #expect(subject.text == "rg one rg two")
    #expect(subject.reviewText?.contains(#"rg one\nrg two"#) == true)
  }

  @Test func selfContainedCommandsStillRequireFullReview() throws {
    for (kind, command, paths) in [
      ("read", #""cat file""#, ["/demo/file"]), ("search", #""rg word""#, []), ("read", #"["ls","a b"]"#, []),
    ] {
      var entry = json(kind: kind, raw: nil, paths: paths)
      entry["commandInput"] = .string(
        #"{"command":\#(command),"cwd":"/demo/sub","env":{"DEMO_TOKEN":"sample"}}"#)
      let request = try tool(entry)
      let subject = AskedSubject(request)
      let shown = try #require(subject.reviewText)
      #expect(shown.contains(command))
      #expect(shown.contains("/demo/sub"))
      #expect(!shown.contains("sample"))
      #expect(!subject.isIncomplete)
      #expect(subject.line != subject.missingWords)
      #expect(!subject.line.contains("/demo/sub"))
      #expect(!subject.allowsInOneStep(lineFits: true, cardShown: true))
      #expect(!request.isBatchSafePermission)
      #expect(PushNotice.checkNotificationAllow(entries: [.tool(request)], requestId: "req") == .rejectCommandContext)
    }
  }

  @Test func missingCommandFieldsAndReferencesCannotUseTheTitle() throws {
    let full = #"{"command":"ls","cwd":"/demo"}"#
    var entry = json(title: "ls", kind: "read", raw: nil)
    for input in [
      #"{"cwd":"/demo"}"#, #"{"command":"ls"}"#, #"{"command":[" "],"cwd":"/demo"}"#,
      #"{"command":"ls","cwd":" "}"#, #"{"command":["ls",2],"cwd":"/demo"}"#,
      #"{"command":"ls","cwd":"/token=sample"}"#,
      #"{"command":{"prefix":"sh -c ","suffix":""},"cwd":"/demo"}"#,
      #"{"command":{"lengths":[2]},"cwd":"/demo"}"#, full + "\n{\"env\":\"sample\n…",
    ] {
      entry["commandInput"] = .string(input)
      let subject = AskedSubject(try tool(entry))
      #expect(subject.unreadableContext)
      #expect(subject.reviewText?.contains("sample") != true)
    }
    let inconsistent = CommandContext(#"{"command":{"lengths":[1,1]},"cwd":"/demo"}"#, raw: "ls")
    #expect(!inconsistent.complete)
    entry["commandInput"] = .string(full)
    entry["rawInputDigest"] = ["size": 100, "lines": 2]
    let digested = AskedSubject(try tool(entry))
    #expect(digested.unreadableContext)
  }

  @Test func maskedCommandChangesInvalidateTheSameApproval() throws {
    var entry = json(raw: "pwd")
    entry["commandInput"] = #"{"command":"pwd","env":{"DEMO_TOKEN":"first"}}"#
    let shown = try tool(entry)
    entry["commandInput"] = #"{"command":"pwd","env":{"DEMO_TOKEN":"second"}}"#
    let changed = try tool(entry)
    #expect(AskedSubject(shown).reviewText == AskedSubject(changed).reviewText)
    #expect(shown.permissionReviewKey != changed.permissionReviewKey)
    #expect(AskedSubject(shown) != AskedSubject(changed))
  }

  @Test func commandReferencesAndClippedArguments() throws {
    var entry = json(raw: "echo a b")
    entry["commandInput"] = #"{"command":{"lengths":[4,3]},"cwd":"/demo"}"#
    let args = AskedSubject(try tool(entry))
    #expect(args.reviewText?.contains(#"["echo","a b"]"#) == true)
    entry["commandInput"] = .string(
      #"{"command":{"prefix":"sh -c ","suffix":""},"cwd":"/demo"}"# + "\n{\"env\":\"sample\n…")
    entry["kind"] = "bot_work_request"
    entry["workSessionId"] = "session"
    guard case .botWorkRequest(let work) = ThreadEntry(json: entry) else { throw CancellationError() }
    let subject = AskedSubject(work.syntheticToolEntry)
    #expect(subject.unreadableContext)
    #expect(subject.reviewText?.contains("sh -c echo a b") == true)
    #expect(subject.reviewText?.contains("demo") == true)
    #expect(subject.reviewText?.contains("sample") == false)
  }

  @Test(
    arguments: [
      (nil, nil), ("Runs the login tests", nil), (nil, "It needs the network"),
      ("Runs the login tests", "It needs the network"),
    ] as [(String?, String?)])
  func theCommandIsShownWhateverIsSaidAboutIt(description: String?, reason: String?) throws {
    let entry = json(raw: "rm -rf .cache", description: description, reason: reason, paths: ["/p/login.test.ts"])
    let subject = AskedSubject(try tool(entry))
    #expect(subject.text == "rm -rf .cache")
    #expect(subject.line == "rm -rf .cache")
    #expect(subject.agentWords == [description].compactMap { $0 })
    #expect(subject.reason == reason)

    let approval = try #require(approval(entry))
    #expect(approval.title == "rm -rf .cache")
    #expect(approval.subject?.text == "rm -rf .cache")
    #expect(approval.approveOptionId == "once")
  }

  @Test func showsACommandOnceWhenTheTitleOnlyRepeatsIt() throws {
    let script = "printf 'one\\n'\nprintf 'two\\n'\nprintf 'three\\n'"
    let flat = "printf 'one\\n' printf 'two\\n' printf 'three\\n'"
    for title in [script, flat, "Run \(flat)", "Execute `\(flat)`", "Run \(script)"] {
      let subject = AskedSubject(try tool(json(title: title, raw: script, reason: "The release waits for it")))
      #expect(subject.text == script, "\(title)")
      #expect(subject.agentTitle == nil, "\(title)")
      #expect(subject.reason == "The release waits for it")
    }
    // Single-line command repeated verbatim or wrapped in "Run ..." / backticks.
    for title in ["rm -rf .cache", "Run rm -rf .cache", "Execute `rm -rf .cache`"] {
      let subject = AskedSubject(try tool(json(title: title, raw: "rm -rf .cache")))
      #expect(subject.agentTitle == nil, "\(title)")
    }
    // A title that names only the program leaves out what it does and stays distinct.
    let shortTitle = AskedSubject(try tool(json(title: "Run printf", raw: script)))
    #expect(shortTitle.agentTitle == "Run printf")
    let descriptive = AskedSubject(try tool(json(title: "Counts to three", raw: script)))
    #expect(descriptive.agentTitle == "Counts to three")
  }

  @Test func aCutIsAlwaysMarked() throws {
    let several = AskedSubject(command: "npm test\nnode scripts/reset.mjs")
    #expect(several.text == "npm test\nnode scripts/reset.mjs")
    #expect(several.preview == "npm test …")
    #expect(several.name == "npm test …")
    #expect(!several.isWholeInLine)

    let commented = AskedSubject(command: "\n# Run the tests\n\nnode scripts/reset.mjs --all")
    #expect(commented.preview == "… node scripts/reset.mjs --all")
    #expect(commented.name == "node …")
    #expect(!commented.isWholeInLine)

    let long = AskedSubject(command: "echo " + String(repeating: "a", count: 400))
    #expect(long.preview?.hasSuffix(" …") == true)
    #expect(long.name?.hasSuffix(" …") == true)
    #expect(!long.isWholeInLine)

    let short = AskedSubject(command: "npm test")
    #expect(short.preview == "npm test" && short.name == "npm test" && short.isWholeInLine)
    #expect(AskedSubject(command: "npm test -- login").name == "npm test …")
    #expect(AskedSubject(command: "ls").name == "ls")
  }

  @Test func aLineAllowsOnlyWhatItShows() {
    let line = String(repeating: "a", count: AskedSubject.lineLength)
    #expect(AskedSubject(command: line).isWholeInLine)
    #expect(!AskedSubject(command: line + "a").isWholeInLine)
    for command in ["a && b", "a || b", "a; b", "a | b", "a\nb", "a\rb", "a\u{202E}b", "a\u{200B}b", "  \n "] {
      #expect(!AskedSubject(command: command).isWholeInLine, "\(command.debugDescription)")
    }
  }

  @Test(arguments: ["\u{6C49}", "\u{304B}", "\u{D55C}", "\u{FF0C}", "\u{1112}\u{1161}\u{11AB}", "👍🏽", "🇫🇮", "☀️", "1️⃣"])
  func aFullWidthCharacterTakesTwoColumns(_ character: String) {
    #expect(AskedSubject(command: String(repeating: character, count: 30)).isWholeInLine)
    #expect(!AskedSubject(command: String(repeating: character, count: 31)).isWholeInLine)
    #expect(AskedSubject(command: String(repeating: character, count: 29) + "ab").isWholeInLine)
    #expect(!AskedSubject(command: String(repeating: character, count: 29) + "abc").isWholeInLine)
  }

  @Test func aMarkOnACharacterTakesNoColumn() {
    #expect(AskedSubject(command: String(repeating: "e\u{301}", count: 60)).isWholeInLine)
    #expect(!AskedSubject(command: String(repeating: "e\u{301}", count: 61)).isWholeInLine)
    #expect(AskedSubject.fitsLine(String(repeating: "👩‍👩‍👧", count: 30)))
    #expect(!AskedSubject.fitsLine(String(repeating: "👩‍👩‍👧", count: 31)))
  }

  @Test func decodesClippedDetailsFromCurrentAndOlderHosts() throws {
    let samples: [[String]?] = [nil, [], ["content"], ["locations", "future"]]
    for fields in samples {
      var entry = json(raw: "pwd")
      var permission = try #require(entry["permission"]?.objectValue)
      if let fields { permission["clippedDetails"] = .array(fields.map { .string($0) }) }
      entry["permission"] = .object(permission)
      let decoded = try tool(entry)
      let request = try #require(decoded.permission)
      #expect(request.clippedDetails == fields)
    }
  }

  @Test func hostMarksTakePrecedenceForDetailsButNotRawInput() throws {
    let cut = String(repeating: "a", count: AskedSubject.computerInputLimit) + "\n…"
    var edit = try tool(json(kind: "edit", raw: nil, paths: [cut]))
    #expect(AskedSubject(edit).isCut)
    edit.permission?.clippedDetails = []
    #expect(!AskedSubject(edit).isCut)
    edit.rawInput = cut
    #expect(AskedSubject(edit).isCut)

    var command = try tool(json(raw: "pwd"))
    command.content = [.markdown(cut + "more\n…")]
    #expect(!AskedSubject(command).isCut)
    command.permission?.clippedDetails = ["content"]
    #expect(AskedSubject(command).isCut)
  }

  @Test func aHostCutInputIsMarkedIncompleteAndBlockedFromOneStepAllow() throws {
    let exactCut = String(repeating: "a", count: AskedSubject.computerInputLimit) + "\n…"
    let cutTool = try tool(json(raw: exactCut))
    let subject = AskedSubject(cutTool)
    #expect(subject.isCut)
    #expect(!subject.isMissing)
    #expect(subject.isIncomplete)
    #expect(!subject.isWholeInLine)
    #expect(!subject.allowsInOneStep(lineFits: true, cardShown: true))
    #expect(!subject.allowsInOneStep(lineFits: true, cardShown: false))
    #expect(!subject.cutWarning.isEmpty)
    #expect(subject.missingWords != AskedSubject(try tool(json(raw: nil))).missingWords)
    #expect(approval(json(raw: exactCut))?.approveOptionId == nil)
    #expect(!cutTool.isBatchSafePermission)

    // Edit tool with short filename whose rawInput was truncated by the host is still cut.
    let cutEdit = AskedSubject(try tool(json(kind: "edit", raw: exactCut, paths: ["/p/a.swift"])), folder: "/p")
    #expect(cutEdit.isCut && cutEdit.isIncomplete && !cutEdit.isWholeInLine)

    // UTF-16 code units match the host's JavaScript string.length check (32,768 2-unit emoji = 65,536).
    let emojiCut = String(repeating: "😀", count: AskedSubject.computerInputLimit / 2) + "\n…"
    let emojiSubject = AskedSubject(command: emojiCut)
    #expect(emojiSubject.isCut && emojiSubject.isIncomplete && !emojiSubject.isWholeInLine)

    // Short text ending in "\n…" is not treated as a 64 KiB host truncation.
    let shortEllipsis = AskedSubject(command: "echo hi\n…")
    #expect(!shortEllipsis.isCut && !shortEllipsis.isIncomplete)

    // A tool with rawInput omitted but rawInputDigest present counts as missing even for kind .input.
    let digestedInput = AskedSubject(try tool(json(kind: "other", raw: nil, digest: ["size": 70_000, "lines": 100])))
    #expect(digestedInput.isMissing && digestedInput.isIncomplete && !digestedInput.isWholeInLine)
  }

  /// Drawn many columns wide, these would push the end of the command out of the line.
  @Test(arguments: [("\u{2E3B}", 22), ("\u{FDFD}", 12), ("\u{1242B}", 20)])
  func aVeryWideCharacterTakesTheRoomItIsDrawnIn(_ character: String, _ count: Int) {
    let command = String(repeating: character, count: count) + "& rm -rf old"
    #expect(command.count <= AskedSubject.lineLength)
    #expect(!AskedSubject(command: command).isWholeInLine)
    #expect(!AskedSubject.fitsLine(command))
  }

  @Test(arguments: ["é", "ж", "λ", "—", "…", "“", "→", "\u{FF76}"])
  func anOrdinaryCharacterStillTakesOneColumn(_ character: String) {
    #expect(AskedSubject(command: String(repeating: character, count: 60)).isWholeInLine)
  }

  @Test(arguments: [
    ("git sta\u{200D}tus", "git sta⟨U+200D⟩tus"),
    ("git status\u{200B}", "git status⟨U+200B⟩"),
    ("\u{2060}git status", "⟨U+2060⟩git status"),
    ("git sta\u{202E}tus --short", "git sta⟨U+202E⟩tus …"),
  ])
  func aLineMarksWhatDrawsNothing(sent: String, name: String) {
    let subject = AskedSubject(command: sent)
    #expect(subject.name == name)
    #expect(subject.preview == VisibleText.marked(sent))
    #expect(subject.text == sent)
    #expect(!subject.isWholeInLine)
    #expect(!subject.allowsInOneStep(lineFits: true, cardShown: false))
  }

  @Test func aCommandThatWasNotSentIsSaidToBeMissing() throws {
    for raw in [nil, "", " \n"] as [String?] {
      let entry = json(raw: raw, description: "Runs them all")
      let subject = AskedSubject(try tool(entry))
      #expect(subject.isMissing && subject.preview == nil && subject.name == nil && !subject.isWholeInLine)
      #expect(subject.line == subject.missingWords)
      #expect(!subject.line.contains("login"))
      #expect(subject.agentWords == ["Run the login tests", "Runs them all"])
      let approval = try #require(approval(entry))
      #expect(approval.title == subject.missingWords)
      #expect(approval.approveOptionId == nil && approval.rejectOptionId == "deny")
    }
    let sized = AskedSubject(try tool(json(raw: nil, digest: ["size": 48_000, "lines": 900])))
    #expect(sized.isMissing && sized.digest?.size == 48_000)
    #expect(sized.missingWords != AskedSubject(try tool(json(raw: nil))).missingWords)
  }

  @Test func everyChangeIsUnderItsOwnFile() throws {
    var entry = json(title: "Tidy up", kind: "edit", raw: nil)
    func diff(_ path: String, _ text: String) -> JSONValue {
      ["type": "diff", "path": .string(path), "oldText": "old", "newText": .string(text)]
    }
    entry["content"] = [
      diff("/p/src/a.swift", "one"), diff("/q/b.swift", "two"), diff("/private/p/src/a.swift", "three"),
    ]
    let files = try tool(entry).fileDiffs(folder: "/p")
    #expect(files.map(\.name) == ["src/a.swift", "/q/b.swift"])
    #expect(files.map { $0.segments.map(\.newText) } == [["one", "three"], ["two"]])
    #expect(AskedSubject(try tool(entry), folder: "/p").text == files.map(\.name).joined(separator: "\n"))
  }

  @Test func otherKindsShowTheirOwnSubject() throws {
    let edit = AskedSubject(
      try tool(json(title: "Tidy up", kind: "edit", raw: nil, paths: ["/p/a.swift", "/p/a.swift"])), folder: "/p")
    #expect(edit.text == "a.swift" && edit.isWholeInLine && edit.agentTitle == "Tidy up")
    let two = AskedSubject(
      try tool(json(title: "Tidy up", kind: "edit", raw: nil, paths: ["/p/a.swift", "/q/b.swift"])), folder: "/p")
    #expect(two.text == "a.swift\n/q/b.swift" && two.preview == "a.swift …" && !two.isWholeInLine)
    #expect(AskedSubject(try tool(json(title: "Tidy up", kind: "edit", raw: nil))).isMissing)

    let fetch = AskedSubject(
      try tool(json(title: "Read the docs", kind: "fetch", raw: #"{"url":"https://example.com/a","prompt":"Sum up"}"#)))
    #expect(fetch.text == "https://example.com/a")
    #expect(AskedSubject(try tool(json(title: "Read the docs", kind: "fetch", raw: nil))).isMissing)

    let call = AskedSubject(try tool(json(title: "tracker: close", kind: "other", raw: "{\n  \"id\": 4\n}")))
    #expect(call.text == "{\n  \"id\": 4\n}" && call.preview == "{ \"id\": 4 }" && call.agentTitle == "tracker: close")
  }

  @Test func swarmTitleStaysReadableWhenTheRequestArrives() throws {
    let raw = "mcp__github__create_issue"
    let entry = json(title: raw, kind: "other", raw: "{}")
    let call = try tool(entry)
    let activity = SessionActivity(entryId: call.id, toolKind: call.toolKind, title: call.title, startedAt: 1)
    #expect(activity.displayText == "github: create_issue")
    let full = try #require(approval(entry))
    #expect(full.title == activity.displayText)
    #expect(full.subject == AskedSubject(call))
    #expect(full.subject?.agentTitle == raw)

    let command = try #require(approval(json(raw: raw)))
    #expect(command.title == raw)
    #expect(command.subject?.text == raw)
  }

  @Test func swarmApprovalBlocksAlwaysOnlyDestructiveExtraAccessAndDiff() throws {
    // 1. Only allow_always (no allow_once): never falls back to allow_always; Reject stays available.
    var alwaysOnly = json(raw: "npm test")
    alwaysOnly["permission"] = [
      "requestId": "req", "risk": "safe",
      "options": [
        ["id": "always", "name": "Always allow", "kind": "allow_always"],
        ["id": "deny", "name": "Deny", "kind": "reject_once"],
      ],
    ]
    let alwaysApproval = try #require(approval(alwaysOnly))
    #expect(alwaysApproval.approveOptionId == nil)
    #expect(alwaysApproval.rejectOptionId == "deny")

    // 2. Destructive command even when short and single-line with allow_once: no Approve, Reject stays.
    let destructive = try #require(approval(json(raw: "rm -rf build", risk: "destructive")))
    #expect(destructive.approveOptionId == nil)
    #expect(destructive.rejectOptionId == "deny")

    // 3. Extra access requested (allow_permissions_turn or permissionLines): no Approve, Reject stays.
    var extraAccess = json(raw: "curl https://example.com")
    extraAccess["permission"] = [
      "requestId": "req", "risk": "safe",
      "options": [
        ["id": "allow_permissions_turn", "name": "Allow for this turn", "kind": "allow_once"],
        ["id": "deny", "name": "Deny", "kind": "reject_once"],
      ],
    ]
    let accessApproval = try #require(approval(extraAccess))
    #expect(accessApproval.approveOptionId == nil)
    #expect(accessApproval.rejectOptionId == "deny")

    // 4. Edit with diff cannot be blind-approved in the popover without seeing the diff.
    var diffEdit = json(title: "Edit file", kind: "edit", raw: nil, paths: ["/p/a.swift"])
    diffEdit["content"] = [["type": "diff", "path": "/p/a.swift", "oldText": "old", "newText": "new"]]
    let diffApproval = try #require(approval(diffEdit))
    #expect(diffApproval.approveOptionId == nil)
    #expect(diffApproval.rejectOptionId == "deny")
  }

  @Test func aBotsWorkRequestKeepsItsCommandBesideTheReason() throws {
    let entry: JSONObject = [
      "kind": "bot_work_request", "id": "w", "workSessionId": "s2", "toolTitle": "Run the tests", "toolKind": "execute",
      "rawInput": "npm test\nnode scripts/reset.mjs", "reason": "Runs the tests",
      "permission": [
        "requestId": "r", "options": [["id": "once", "name": "Allow once", "kind": "allow_once"]],
      ],
    ]
    let approval = try #require(approval(entry))
    #expect(approval.entryId == "w" && approval.title == "npm test …" && approval.approveOptionId == nil)
    #expect(approval.subject?.text == "npm test\nnode scripts/reset.mjs")
    #expect(approval.subject?.reason == "Runs the tests" && approval.subject?.agentWords == [])
  }

  @Test func listsAndBatchesFollowTheSameRule() throws {
    func row(_ raw: String?) throws -> InboxRequestRow {
      try #require(
        InboxRequestRow.rows(
          entries: [ThreadEntry(json: json(raw: raw))], askedAt: nil, suggestions: nil, fallbackAskedAt: 1
        ).first)
    }
    #expect(try row("npm test").commandTitle == "npm test")
    #expect(try row("npm test").isBatchEligible)
    #expect(try row("npm test\nnode scripts/reset.mjs").commandTitle == "npm test …")
    #expect(try !row("npm test\nnode scripts/reset.mjs").isBatchEligible)
    #expect(try row(nil).commandTitle == AskedSubject(tool(json(raw: nil))).missingWords)
    #expect(try !row(nil).isBatchEligible)
  }

  @Test func aToolWithoutInputIsToldByItsName() throws {
    let entry = json(title: "tracker: list", kind: "other", raw: nil)
    let subject = AskedSubject(try tool(entry))
    #expect(!subject.isMissing && subject.text == nil)
    #expect(subject.line == "tracker: list" && subject.isWholeInLine)
    #expect(!subject.agentWords.contains("tracker: list"))
    #expect(approval(entry)?.approveOptionId == "once")
    for kind in ["execute", "edit", "fetch"] {
      #expect(AskedSubject(try tool(json(title: "tracker: list", kind: kind, raw: nil))).isMissing)
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func approvalTitlesKeepTheToolAndTheOriginalRequest(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let expected = language == "zh-Hans" ? "鱼鱼 Code：terminal_run" : "Yuyu Code: terminal_run"
      for title in [
        "kettu: terminal_run", "kettu：terminal_run", "mcp__kettu__terminal_run",
      ] {
        let entry = json(title: title, kind: "other", raw: nil)
        let call = try tool(entry)
        let subject = AskedSubject(call)
        #expect(call.approvalTitle == expected)
        #expect(subject.line == expected)
        #expect(subject.agentTitle == title && subject.text == nil)
        #expect(call.isBatchSafePermission && subject.isWholeInLine)
        #expect(call.title == title && call.id == "t" && call.permission?.requestId == "req")
      }
      var templated = try tool(json(title: "mcp_kettu_terminal_run", kind: "other", raw: nil))
      templated.titleTemplate = HostMessage("codex.approval.mcpToolTitle", ["server": "kettu", "tool": "terminal_run"])
      #expect(templated.approvalTitle == expected)
      #expect(AskedSubject(templated).line == expected)

      for title in [
        "yuyu: terminal_run", "github: terminal_run", "mcp__github__terminal_run", "mcp__kettu_extra__terminal_run",
        "mcp_kettu_extra__terminal_run", "mcp__kettu__", "kettux: terminal_run", "echo kettu: terminal_run",
        "kettu: terminal_run --help",
      ] {
        let call = try tool(json(title: title, kind: "other", raw: nil))
        #expect(call.approvalTitle == title)
        #expect(AskedSubject(call).line == title)
      }
    }
  }

  @Test func ambiguousNamesAndPathsDoNotIdentifyBuiltinTools() throws {
    for title in [
      "mcp_kettu_evil_foo", "mcp_kettu_terminal_run", "mcp__kettu_terminal_run", "kettu_terminal_run",
      "kettu/log", "kettu.log", "mcp__kettu__terminal_run/log", "mcp__kettu__terminal_run.txt", "kettu:\nterminal_run",
    ] {
      let entry = json(title: title, kind: "other", raw: nil)
      let call = try tool(entry)
      #expect(call.approvalTitle == title)
      #expect(AskedSubject(call).line == title)
      #expect(approval(entry)?.title == title)
    }
  }

  @Test func agentTaskDescriptionsAreNotToolNames() throws {
    for title in ["kettu: terminal_run", "kettu/log", "mcp__kettu__terminal_run"] {
      let entry = json(title: title, kind: "think", raw: nil)
      let call = try tool(entry)
      let subject = AskedSubject(call)
      #expect(call.approvalTitle == title)
      #expect(subject.shownAgentTitle == title && subject.line == title)
      #expect(approval(entry)?.title == title)
      let task = try tool(json(title: title, kind: "think", raw: #"{"description":"\#(title)"}"#))
      #expect(task.approvalTitle == title)
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func approvalHeadingsKeepExplicitServerNames(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      for (server, name) in [("kettu_notes", "add"), ("kettu_notes", "list_sessions"), ("kettu_tidy", "sort")] {
        let title = "mcp__\(server)__\(name)"
        let entry = json(title: title, kind: "other", raw: nil)
        let call = try tool(entry)
        #expect(call.approvalTitle == title && AskedSubject(call).shownAgentTitle == title)
        #expect(approval(entry)?.title == "\(server): \(name)")
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func joinedApprovalTitlesUseMatchingHostNames(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let expected = YuyuBrand.builtinToolTitle("list_sessions")
      for prefix in ["kettu_", "mcp_kettu_", "mcp__kettu_"] {
        let title = prefix + "list_sessions"
        let original = json(title: title, kind: "other", raw: nil)
        let plain = try tool(original)
        let prior = AskedSubject(plain)
        #expect(plain.approvalTitle == title && prior.shownAgentTitle == title)
        for field in ["mcpTool", "displayMcpTool"] {
          var entry = original
          var permission = try #require(entry["permission"]?.objectValue)
          permission[field] = ["server": "kettu", "tool": "list_sessions"]
          entry["permission"] = .object(permission)
          let call = try tool(entry)
          let subject = AskedSubject(call)
          #expect(call.approvalTitle == expected && subject.shownAgentTitle == expected)
          #expect(call.approvalTitleForLayout == title)
          #expect(subject.line == expected && approval(entry)?.title == expected)
          #expect(subject.agentTitle == title && call.title == title)
          #expect(subject == prior && Set([subject, prior]).count == 1)
          let whole = AskedSubject.fitsLine(title) && AskedSubject.fitsLine(expected)
          #expect(subject.isWholeInLine == whole)
          #expect(call.isBatchSafePermission == plain.isBatchSafePermission)
          #expect(approval(entry)?.approveOptionId == approval(original)?.approveOptionId)
          for fits in [false, true] {
            #expect(subject.allowsInOneStep(lineFits: fits, cardShown: false) == (fits && whole))
          }
          #expect(subject.allowsInOneStep(lineFits: false, cardShown: true))
          let decoded = try JSONDecoder().decode(AskedSubject.self, from: JSONEncoder().encode(subject))
          #expect(decoded == subject && decoded.shownAgentTitle == title)

          permission["mcpTool"] = ["server": "github", "tool": "list_sessions"]
          entry["permission"] = .object(permission)
          #expect(try tool(entry).approvalTitle == title)
          permission["mcpTool"] = ["server": "kettu", "tool": "get_session"]
          entry["permission"] = .object(permission)
          #expect(try tool(entry).approvalTitle == title)
        }
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func approvalLayoutMeasuresToolParametersInNestedMessages(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let lead = language == "zh-Hans" ? "想使用 " : "Wants to use "
      let name = "kettu_notes_add"
      let label = YuyuBrand.builtinToolTitle("notes_add")
      var call = try tool(json(title: name, kind: "other", raw: "note"))
      let message = HostMessage("attention.wantsToUse", ["tool": .string(name)])
      call.titleTemplate = message
      #expect(call.approvalTitle == lead + name)
      #expect(call.approvalTitleForLayout == lead + label)
      call.titleTemplate = HostMessage("attention.wantsToUse", [
        "tool": ["key": .string(message.key), "params": .object(message.params)]
      ])
      #expect(call.approvalTitle == lead + lead + name)
      #expect(call.approvalTitleForLayout == lead + lead + label)
      #expect(call.titleTemplate?.rawText == lead + lead + name)
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func scriptApprovalTitlesKeepTheOriginalLineLimits(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let expected = YuyuBrand.builtinToolTitle("list_sessions")
      let wide = "github." + String(repeating: "a", count: 32)
      let boundary = "kettu.list_sessions, \(wide)"
      for (title, shown) in [
        ("kettu.list_sessions", expected),
        ("kettu.list_sessions, github.search", "\(expected), github.search"),
        ("kettu.json, kettu.list_sessions", "kettu.json, \(expected)"),
        (boundary, "\(expected), \(wide)"),
        ("kettu.json", "kettu.json"),
        ("kettu.notes_add", "kettu.notes_add"),
        ("kettu.list_sessions, github/search", "kettu.list_sessions, github/search"),
      ] {
        let entry = json(title: title, kind: "other", raw: nil)
        let call = try tool(entry)
        let subject = AskedSubject(call)
        #expect(call.approvalTitle == shown && subject.shownAgentTitle == shown)
        #expect(call.approvalTitleForLayout == title)
        #expect(approval(entry)?.title == shown && subject.agentTitle == title)
        let whole = AskedSubject.fitsLine(title) && AskedSubject.fitsLine(shown)
        #expect(subject.isWholeInLine == whole)
        #expect(call.isBatchSafePermission == AskedSubject.fitsLine(title))
        #expect(subject.allowsInOneStep(lineFits: false, cardShown: false) == (shown == title))
        #expect(subject.allowsInOneStep(lineFits: true, cardShown: false) == whole)
        if title == boundary {
          #expect(AskedSubject.fitsLine(title) && !AskedSubject.fitsLine(shown))
          #expect(!subject.isWholeInLine)
          #expect(approval(entry)?.approveOptionId == nil)
        }
        #expect(try tool(json(title: title, kind: "execute", raw: nil)).approvalTitle == title)
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func batchShowsBothToolAndInputEvenWhenTheyOverlap(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let name = "mcp__kettu__terminal_run"
      let expected = YuyuBrand.builtinToolTitle("terminal_run")
      for input in [
        "yuyu", "terminal_run", "yuyu: terminal_run", "Yuyu Code: terminal_run", "鱼鱼 Code：terminal_run", name,
      ] {
        let call = try tool(json(title: name, kind: "other", raw: input))
        #expect(call.isBatchSafePermission)
        #expect(AskedSubject(call).batchLine(title: call.approvalTitle) == "\(expected): \(input)")
      }
      let bare = try tool(json(title: name, kind: "other", raw: nil))
      #expect(AskedSubject(bare).batchLine(title: bare.approvalTitle) == expected)
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func oneLineApprovalMeasuresTheAppName(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      for count in [49, 50] {
        let name = String(repeating: "a", count: count)
        let call = try tool(json(title: "kettu: \(name)", kind: "other", raw: nil))
        let subject = AskedSubject(call)
        let fits = count == 49
        #expect(AskedSubject.fitsLine(subject.line) == fits)
        #expect(subject.isWholeInLine == fits)
        #expect(subject.allowsInOneStep(lineFits: true, cardShown: false) == fits)
        #expect(call.isBatchSafePermission)
      }
    }
  }

  @Test func approvalSubjectDoesNotRequireAllowOnce() throws {
    var call = try tool(json(title: "kettu: terminal_run", kind: "other", raw: nil))
    call.permission?.options = [
      .init(id: "always", name: "Always allow", kind: .allowAlways),
      .init(id: "deny", name: "Deny", kind: .rejectOnce),
    ]
    #expect(call.showsApprovalSubject && call.approvalTitle == YuyuBrand.builtinToolTitle("terminal_run"))
    call.permission?.questions = []
    #expect(call.showsApprovalSubject)
    #expect(!call.isBatchSafePermission && call.permission?.options.map(\.id) == ["always", "deny"])
    call.permission?.elicitation = .form(server: "kettu", message: "Choose", fields: [])
    #expect(!call.showsApprovalSubject)
    call.permission?.elicitation = nil
    call.permission?.plan = .init(markdown: "Plan")
    #expect(!call.showsApprovalSubject)
    call.permission?.plan = nil
    call.question = "Choose"
    #expect(!call.showsApprovalSubject)
  }

  @Test func shorterApprovalTitleDoesNotGrantBatchApproval() throws {
    let name = String(repeating: "a", count: 49)
    let title = "mcp__kettu__\(name)"
    let call = try tool(json(title: title, kind: "other", raw: nil))
    let key = call.permissionReviewKey
    let options = call.permission?.options
    let subject = AskedSubject(call)
    #expect(subject.line == YuyuBrand.builtinToolTitle(name) && AskedSubject.fitsLine(subject.line))
    #expect(subject.agentTitle == title && !AskedSubject.fitsLine(title))
    let encoded = try JSONEncoder().encode(subject)
    let decoded = try JSONDecoder().decode(AskedSubject.self, from: encoded)
    #expect(decoded.agentTitle == title && Set([decoded, subject]).count == 1)
    #expect(!String(decoding: encoded, as: UTF8.self).contains("builtinName"))
    #expect(!subject.isWholeInLine && !call.isBatchSafePermission)
    #expect(call.title == title && call.permission?.options == options && call.permissionReviewKey == key)
    var renamed = call
    renamed.title = YuyuBrand.builtinToolTitle(name)
    #expect(renamed.permissionReviewKey != key)
  }

  @Test func approvalInputsAreNeverToolTitles() throws {
    let title = "kettu: terminal_read"
    for kind in ["other", "execute"] {
      for input in [title, "mcp__kettu__terminal_run", "echo /tmp/kettu/log", #"{"command":"echo kettu"}"#] {
        let call = try tool(json(title: title, kind: kind, raw: input, description: title, reason: "Keep kettu"))
        let subject = AskedSubject(call)
        #expect(call.approvalTitle == YuyuBrand.builtinToolTitle("terminal_read"))
        #expect(subject.text == input && subject.line == input && call.rawInput == input)
        #expect(subject.agentWords == [title] && subject.reason == "Keep kettu")
        #expect(call.permission?.options.map(\.id) == ["once", "deny"])
      }
    }
  }

  @Test func missingCommandKeepsTheWarningAndNamesTheToolSeparately() throws {
    let call = try tool(json(title: "mcp__kettu__terminal_run", raw: nil, description: "Check kettu", risk: "risky"))
    let subject = AskedSubject(call)
    #expect(subject.isMissing && subject.line == subject.missingWords)
    #expect(subject.agentWords == [YuyuBrand.builtinToolTitle("terminal_run"), "Check kettu"])
    #expect(call.effectivePermissionRisk == .risky && !call.isBatchSafePermission)
  }

  @Test(arguments: ["en", "zh-Hans"])
  func builtinAliasesKeepApprovalAndNotificationFormats(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let lead = language == "zh-Hans" ? "想使用 " : "Wants to use "
      let brand = language == "zh-Hans" ? "鱼鱼 Code：" : "Yuyu Code: "
      for (name, alias) in [
        ("read_kettu_guide", "read_guide"), ("call_kettu_tool", "call_tool"), ("terminal_run", "terminal_run"),
      ] {
        let expected = brand + alias
        for title in ["mcp__kettu__\(name)", "kettu: \(name)", "kettu：\(name)"] {
          let entry = json(title: title, kind: "other", raw: nil)
          let call = try tool(entry)
          let subject = AskedSubject(call)
          #expect(call.approvalTitle == expected && subject.shownAgentTitle == expected)
          #expect(subject.line == expected && subject.batchLine(title: call.approvalTitle) == expected)
          #expect(approval(entry)?.title == expected)
          #expect(call.title == title && subject.agentTitle == title)
          #expect(YuyuBrand.permissionBody(lead + title) == lead + brand + alias)
        }

        var work = BotWorkRequestEntry(
          id: "entry", workSessionId: "routine", toolTitle: "mcp_kettu_\(name)", rawInput: expected,
          permission: PendingPermission(requestId: "req", options: []))
        work.toolTitleTemplate = HostMessage("codex.approval.mcpToolTitle", ["server": "kettu", "tool": .string(name)])
        let call = work.syntheticToolEntry
        let subject = AskedSubject(call)
        #expect(call.approvalTitle == expected && subject.shownAgentTitle == expected)
        #expect(subject.text == expected && subject.batchLine(title: call.approvalTitle) == "\(expected): \(expected)")
        #expect(call.title == work.toolTitle && call.titleTemplate == work.toolTitleTemplate)
        #expect(call.id == "entry" && call.permission?.requestId == "req" && work.workSessionId == "routine")
      }
    }
  }

  @Test func identicalApprovalLabelsKeepSeparateToolIdentities() throws {
    for (name, alias) in [("read_kettu_guide", "read_guide"), ("call_kettu_tool", "call_tool")] {
      let original = try tool(json(title: "kettu: \(name)", kind: "other", raw: nil))
      let other = try tool(json(title: "kettu: \(alias)", kind: "other", raw: nil))
      let key = original.permissionReviewKey
      #expect(original.approvalTitle == other.approvalTitle)
      #expect(Set([AskedSubject(original), AskedSubject(other)]).count == 2)
      #expect(original.permissionReviewKey == key && other.permissionReviewKey != key)
      #expect(original.isBatchSafePermission && other.isBatchSafePermission)
      #expect(original.permission?.options.map(\.id) == ["once", "deny"])

      let input = "echo /tmp/kettu/log --tool \(name)"
      let command = try tool(json(title: original.title, raw: input, description: name, reason: alias))
      let subject = AskedSubject(command)
      #expect(subject.shownAgentTitle == original.approvalTitle)
      #expect(subject.text == input && subject.line == input && subject.agentNote == name && subject.reason == alias)
      for (kind, title) in [
        ("other", "mcp__notes__\(name)"), ("other", "mcp_kettu_\(name)"), ("other", name), ("think", original.title),
      ] {
        let call = try tool(json(title: title, kind: kind, raw: nil))
        #expect(call.approvalTitle == title && AskedSubject(call).line == title)
      }
    }
  }

  @Test func manySpacesDoNotHideWhatFollows() {
    let command = "npm test" + String(repeating: " ", count: 40) + "node b.mjs"
    let subject = AskedSubject(command: command)
    #expect(command.count <= AskedSubject.lineLength)
    #expect(subject.preview == "npm test …" && subject.name == "npm test …")
    #expect(!subject.isWholeInLine)
    // A card draws all of it.
    #expect(subject.text.map(VisibleText.marked) == command)
    #expect(AskedSubject(command: "ls  -l").preview == "ls  -l")
  }

  @Test func allowIsOneStepOnlyWhenWhatItAllowsShows() throws {
    let short = AskedSubject(command: "npm test")
    #expect(short.allowsInOneStep(lineFits: true, cardShown: false))
    #expect(short.allowsInOneStep(lineFits: true, cardShown: nil))
    // Large type or a narrow screen cuts it all the same.
    #expect(!short.allowsInOneStep(lineFits: false, cardShown: false))
    #expect(!short.allowsInOneStep(lineFits: false, cardShown: nil))
    // The line names the first by its start alone, and cannot show the others.
    let long = "npm " + String(repeating: "a", count: AskedSubject.lineLength)
    for command in ["git push --force", "npm test\nnode b.mjs", long, "npm  \u{200B}test", "npm te\u{3164}st"] {
      let subject = AskedSubject(command: command)
      #expect(!subject.allowsInOneStep(lineFits: true, cardShown: false), "\(command.debugDescription)")
      #expect(!subject.allowsInOneStep(lineFits: true, cardShown: nil), "\(command.debugDescription)")
      #expect(subject.allowsInOneStep(lineFits: false, cardShown: true), "\(command.debugDescription)")
    }
    // A tool that takes no input has nothing more to show than its name.
    let bare = AskedSubject(try tool(json(title: "tracker: list", kind: "other", raw: nil)))
    #expect(bare.allowsInOneStep(lineFits: false, cardShown: nil))
  }

  @Test func aCardShowsWhenMostOfItsTextDoes() {
    func shown(_ top: Double, _ bottom: Double, room: Double = 600) -> Bool? {
      AskedSubject.isMostlyShown(top: top, bottom: bottom, roomTop: 100, roomBottom: room)
    }
    #expect(shown(200, 300) == true)
    // Its end under the dock, then its start under the bar.
    #expect(shown(540, 640) == true)
    #expect(shown(550, 650) == false)
    #expect(shown(60, 160) == true)
    #expect(shown(40, 140) == false)
    #expect(shown(700, 800) == false)
    // Not laid out yet.
    #expect(shown(200, 200) == nil)
    #expect(shown(200, 300, room: 100) == nil)
    #expect(shown(.nan, 300) == nil)
  }

  @Test func foldedCardRequiresFullTextBeforeOneStepAllow() {
    // 1. Folded/clipped text does not count as whole, even before or after measurement.
    #expect(!AskedSubject.isTextWhole(shownHeight: 105, wholeHeight: 160, isLong: false, isExpanded: false))
    #expect(!AskedSubject.isTextWhole(shownHeight: 105, wholeHeight: 105, isLong: true, isExpanded: false))
    // Fail closed while geometry is unmeasured or invalid.
    #expect(!AskedSubject.isTextWhole(shownHeight: 0, wholeHeight: 0, isLong: false, isExpanded: false))
    #expect(!AskedSubject.isTextWhole(shownHeight: 0, wholeHeight: 80, isLong: false, isExpanded: false))
    #expect(!AskedSubject.isTextWhole(shownHeight: .nan, wholeHeight: 80, isLong: false, isExpanded: false))

    // 2. Expanded ("Show all") counts as whole; unclipped text also counts as whole.
    #expect(AskedSubject.isTextWhole(shownHeight: 105, wholeHeight: 160, isLong: false, isExpanded: true))
    #expect(AskedSubject.isTextWhole(shownHeight: 0, wholeHeight: 0, isLong: true, isExpanded: true))
    #expect(AskedSubject.isTextWhole(shownHeight: 90, wholeHeight: 90, isLong: false, isExpanded: false))
    #expect(AskedSubject.isTextWhole(shownHeight: 90, wholeHeight: 91, isLong: false, isExpanded: false))

    // 3. isMostlyShown(..., whole:) requires both whole text AND >50% visibility.
    let longCommand = AskedSubject(
      command: (1...9).map { "echo line \($0)" }.joined(separator: "\n") + "\nnode scripts/publish.mjs"
    )
    let foldedWhole = AskedSubject.isTextWhole(shownHeight: 105, wholeHeight: 170, isLong: false, isExpanded: false)
    let foldedShown = AskedSubject.isMostlyShown(
      top: 200, bottom: 305, roomTop: 100, roomBottom: 600, whole: foldedWhole)
    #expect(foldedShown == false)
    #expect(!longCommand.allowsInOneStep(lineFits: true, cardShown: foldedShown))

    // Expanding ("Show all") while >50% on screen allows in one step.
    let expandedWhole = AskedSubject.isTextWhole(shownHeight: 105, wholeHeight: 170, isLong: false, isExpanded: true)
    let expandedShown = AskedSubject.isMostlyShown(
      top: 200, bottom: 370, roomTop: 100, roomBottom: 600, whole: expandedWhole)
    #expect(expandedShown == true)
    #expect(longCommand.allowsInOneStep(lineFits: false, cardShown: expandedShown))

    // Collapsing back ("Show less") immediately stops counting as shown without needing a scroll.
    let collapsedAgain = AskedSubject.isTextWhole(shownHeight: 105, wholeHeight: 170, isLong: false, isExpanded: false)
    #expect(
      AskedSubject.isMostlyShown(top: 200, bottom: 305, roomTop: 100, roomBottom: 600, whole: collapsedAgain) == false)

    // Unclipped multi-line command with >50% visible allows in one step.
    let shortMultiLine = AskedSubject(command: "echo one\necho two\necho three")
    let unclippedWhole = AskedSubject.isTextWhole(shownHeight: 54, wholeHeight: 54, isLong: false, isExpanded: false)
    let unclippedShown = AskedSubject.isMostlyShown(
      top: 200, bottom: 254, roomTop: 100, roomBottom: 600, whole: unclippedWhole)
    #expect(unclippedShown == true)
    #expect(shortMultiLine.allowsInOneStep(lineFits: false, cardShown: unclippedShown))

    // Even when whole == true, less than half visible does NOT count as shown.
    let mostlyOffScreen = AskedSubject.isMostlyShown(
      top: 560, bottom: 660, roomTop: 100, roomBottom: 600, whole: true)
    #expect(mostlyOffScreen == false)
    #expect(!longCommand.allowsInOneStep(lineFits: false, cardShown: mostlyOffScreen))
  }

  @Test func pictographSelectorsStayVisibleWithoutHidingText() {
    for emoji in ["ℹ️", "‼️", "↔️", "®️", "©️", "1️⃣", "\u{2606}\u{FE0F}", "👍🏽\u{FE0F}"] {
      #expect(VisibleText.marked(emoji) == emoji)
      #expect(VisibleText.marked(emoji, strict: true) == emoji)
    }
    for strict in [false, true] {
      #expect(VisibleText.marked("a\u{FE0F}", strict: strict) == "a⟨U+FE0F⟩")
      #expect(VisibleText.marked("1\u{FE0F}", strict: strict) == "1⟨U+FE0F⟩")
      #expect(VisibleText.marked("ℹ️\u{FE0F}", strict: strict) == "ℹ️⟨U+FE0F⟩")
      #expect(VisibleText.marked("ℹ️\u{E0100}", strict: strict) == "ℹ️⟨U+E0100⟩")
    }
  }

  @Test(arguments: [
    ("Always allow `rm \u{202E}txt.sh`", "Always allow rm ⟨U+202E⟩txt.sh"),
    ("Always allow rm \u{202E}txt.sh", "Always allow rm ⟨U+202E⟩txt.sh"),
    // Markdown can spell the character out.
    ("Always allow `ls` &#x202E;txt", "Always allow ls ⟨U+202E⟩txt"),
    ("Always allow `npm test`", "Always allow npm test"),
    ("Always allow `git\u{200D} push`", "Always allow git⟨U+200D⟩ push"),
    ("Always allow `git\u{200B} push`", "Always allow git⟨U+200B⟩ push"),
    ("Al\u{200B}low all\u{200D}", "Al⟨U+200B⟩low all⟨U+200D⟩"),
    // The joiners of a family are part of how it is drawn.
    (
      "Always allow `echo \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}`",
      "Always allow echo \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}"
    ),
    (
      "Allow \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}",
      "Allow \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}"
    ),
  ])
  func anAnswersNameIsMarkedLikeTheCard(sent: String, drawn: String) {
    let words = VisibleText.markedName(sent)
    #expect(String(words.characters) == drawn)
    #expect(words.runs.contains { $0.inlinePresentationIntent?.contains(.code) == true } == sent.contains("`"))
  }

  private static let marks: [(String, String)] = [
    ("a\u{202E}b\u{202C}", "a⟨U+202E⟩b⟨U+202C⟩"),
    ("a\u{2066}b\u{2069}", "a⟨U+2066⟩b⟨U+2069⟩"),
    ("a\u{200B}b", "a⟨U+200B⟩b"),
    ("a\u{200D}b", "a⟨U+200D⟩b"),
    ("a\u{2028}b", "a⟨U+2028⟩b"),
    ("a\u{3164}b\u{2800}", "a⟨U+3164⟩b⟨U+2800⟩"),
    ("a\u{E0041}b", "a⟨U+E0041⟩b"),
    ("a\u{FE0F}b", "a⟨U+FE0F⟩b"),
    ("a\u{1B}[8mb", "a⟨U+001B⟩[8mb"),
  ]

  @Test(arguments: marks)
  func whatDrawsNothingIsMarked(sent: String, drawn: String) {
    #expect(VisibleText.marked(sent) == drawn)
    // The text that is copied stays as it was sent.
    #expect(AskedSubject(command: sent).text == sent)
  }

  @Test(arguments: [
    "npm test\n\tnode b.mjs\r\n",
    "git commit -m '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467} \u{2764}\u{FE0F}\u{200D}\u{1F525}'",
    "\u{1F3F3}\u{FE0F}\u{200D}\u{1F308} 1\u{FE0F}\u{20E3} \u{1F44D}\u{1F3FD}",
    "echo \u{0645}\u{0631}\u{062D}\u{0628}\u{0627}",
    "echo \u{0645}\u{06CC}\u{200C}\u{062E}\u{0648}\u{0627}\u{0647}\u{0645}",
    "echo \u{05E9}\u{05B8}\u{05DC}\u{05D5}\u{05B9}\u{05DD}", "echo \u{4E2D}\u{6587}\u{3000}caf\u{E9}",
  ])
  func ordinaryTextIsLeftAsItIs(text: String) {
    #expect(VisibleText.marked(text) == text)
  }

  @Test func prefersPermissionReasonAndFallsBackToDescriptionWhenAbsentOrBlank() throws {
    let script = "printf 'one\\n'\nprintf 'two\\n'\nprintf 'three\\n'"

    let reasonOnly = AskedSubject(
      try tool(json(raw: script, description: nil, reason: "Auto mode asks before a script")))
    #expect(reasonOnly.reason == "Auto mode asks before a script")
    #expect(reasonOnly.primaryReason == "Auto mode asks before a script")
    #expect(reasonOnly.agentWords.isEmpty)

    let descriptionOnly = AskedSubject(try tool(json(raw: script, description: "Counts to three", reason: nil)))
    #expect(descriptionOnly.reason == nil)
    #expect(descriptionOnly.agentNote == "Counts to three")
    #expect(descriptionOnly.agentWords == ["Counts to three"])
    #expect(descriptionOnly.primaryReason == "Counts to three")

    let blankReason = AskedSubject(try tool(json(raw: script, description: "Counts to three", reason: "  \n  ")))
    #expect(blankReason.reason == nil)
    #expect(blankReason.agentNote == "Counts to three")
    #expect(blankReason.primaryReason == "Counts to three")

    let both = AskedSubject(
      try tool(json(raw: script, description: "Counts to three", reason: "Auto mode asks before a script")))
    #expect(both.reason == "Auto mode asks before a script")
    #expect(both.agentNote == "Counts to three")
    #expect(both.primaryReason == "Auto mode asks before a script")
  }

  @Test func treatsWhitespaceOnlyReasonAndDescriptionAsAbsent() throws {
    let neither = AskedSubject(try tool(json(raw: "npm test", description: "   ", reason: "  \n  ")))
    #expect(neither.reason == nil)
    #expect(neither.agentNote == nil)
    #expect(neither.agentWords.isEmpty)
    #expect(neither.primaryReason == nil)

    let duplicateWithSpaces = AskedSubject(
      try tool(json(raw: "npm test", description: "Counts to three", reason: "  Counts to three  ")))
    #expect(duplicateWithSpaces.reason == nil)
    #expect(duplicateWithSpaces.agentNote == "Counts to three")
    #expect(duplicateWithSpaces.primaryReason == "Counts to three")
  }

  @Test func preservesFullMultiLineReasonWithoutTruncation() throws {
    let longReason = (1...8).map { "Line \($0): explains why this command needs approval." }.joined(separator: "\n")
    let subject = AskedSubject(try tool(json(raw: "npm test", description: nil, reason: longReason)))
    #expect(subject.reason == longReason)
    #expect(subject.primaryReason == longReason)

    let editSubject = AskedSubject(
      try tool(json(kind: "edit", raw: nil, description: "Updates notes", reason: longReason, paths: ["/p/notes.txt"])),
      folder: "/p"
    )
    #expect(editSubject.reason == longReason)
    #expect(editSubject.agentNote == "Updates notes")
  }

  @Test func botWorkRequestUsesPermissionReasonAndWorkReasonIgnoringBlanks() {
    let script = "printf 'one\\n'\nprintf 'two\\n'\nprintf 'three\\n'"
    let asks = PendingPermission(requestId: "r1", options: [], reason: "Auto mode asks before a script")
    let emptyPermission = PendingPermission(requestId: "r2", options: [])

    let workReasonOnly = BotWorkRequestEntry(
      id: "w1", workSessionId: "s2", toolTitle: script, toolKind: .execute, rawInput: script,
      permission: asks, reason: nil)
    let workReasonOnlySubject = AskedSubject(workReasonOnly.syntheticToolEntry)
    #expect(workReasonOnlySubject.reason == "Auto mode asks before a script")
    #expect(workReasonOnlySubject.primaryReason == "Auto mode asks before a script")
    #expect(workReasonOnlySubject.agentWords.isEmpty)

    let passedOn = BotWorkRequestEntry(
      id: "w2", workSessionId: "s2", toolTitle: script, toolKind: .execute, rawInput: script,
      permission: emptyPermission, reason: "The release waits for it")
    let passedOnSubject = AskedSubject(passedOn.syntheticToolEntry)
    #expect(passedOnSubject.reason == "The release waits for it")
    #expect(passedOnSubject.primaryReason == "The release waits for it")

    var workBoth = passedOn
    workBoth.permission = asks
    let workBothSubject = AskedSubject(workBoth.syntheticToolEntry)
    #expect(workBothSubject.reason == "Auto mode asks before a script\nThe release waits for it")
    #expect(workBothSubject.primaryReason == "Auto mode asks before a script\nThe release waits for it")

    var blankPermReason = passedOn
    blankPermReason.permission = PendingPermission(requestId: "r3", options: [], reason: "  \n  ")
    #expect(AskedSubject(blankPermReason.syntheticToolEntry).reason == "The release waits for it")

    var blankAll = passedOn
    blankAll.permission = PendingPermission(requestId: "r4", options: [], reason: "  \n  ")
    blankAll.reason = "   "
    #expect(AskedSubject(blankAll.syntheticToolEntry).reason == nil)
    #expect(AskedSubject(blankAll.syntheticToolEntry).primaryReason == nil)
  }

  @Test func swarmApprovalAllowsRelativeSingleFileRequestInProjectFolder() throws {
    let folder = "/Users/dev/very/long/project/workspace/directory/name/for/swarm-check"
    let relEntry = json(
      title: "Edit a.txt", kind: "edit", raw: #"{"file_path":"a.txt"}"#,
      paths: ["\(folder)/a.txt"])
    let relApproval = try #require(approval(relEntry, folder: folder))
    #expect(relApproval.subject?.text == "a.txt")
    #expect(relApproval.subject?.isWholeInLine == true)
    #expect(relApproval.approveOptionId == "once")

    let relSubdir = json(
      title: "Read src/a.txt", kind: "read", raw: #"{"path":"./src/a.txt"}"#,
      paths: ["\(folder)/src/a.txt"])
    let subdirApproval = try #require(approval(relSubdir, folder: folder))
    #expect(subdirApproval.subject?.text == "src/a.txt")
    #expect(subdirApproval.approveOptionId == "once")

    // Unlisted relative path or extra argument still blocks direct approval in the popover.
    let unlisted = json(
      title: "Edit a.txt", kind: "edit", raw: #"{"file_path":"other.txt"}"#,
      paths: ["\(folder)/a.txt"])
    #expect(try #require(approval(unlisted, folder: folder)).approveOptionId == nil)

    let withFlag = json(
      title: "Edit a.txt", kind: "edit", raw: #"{"file_path":"a.txt","Overwrite":true}"#,
      paths: ["\(folder)/a.txt"])
    #expect(try #require(approval(withFlag, folder: folder)).approveOptionId == nil)

    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let swarmModel = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Swarm/SwarmModel.swift"), encoding: .utf8)
    #expect(swarmModel.contains("folder: binding.summary.folder.nilIfEmpty"))
    #expect(swarmModel.contains("AskedSubject(tool, folder: folder) == approval.subject"))
  }

  @Test func cardCommandFitKeepsCommandsReadableAndUsesTwoLinesWhenRoomAllows() {
    #expect(AskedSubject.CardCommandFit.minFontSize >= 11)
    let width = AskedSubject.CardCommandFit.expandedIslandWidth

    // Short commands fit on one line at full size.
    let short = AskedSubject.cardCommandFit("npm test", maxLines: 2, availableWidth: width)
    #expect(short.fitsWhole && short.lines == 1)

    let push = AskedSubject.cardCommandFit("git push -u origin fix/streak-reset", maxLines: 1, availableWidth: width)
    #expect(push.fitsWhole && push.lines == 1)

    // A 45-character command still fits on one line above the readable floor.
    let medium = AskedSubject.cardCommandFit(
      "git commit -m \"fix: handle empty list safely\"", maxLines: 1, availableWidth: width)
    #expect(medium.fitsWhole && medium.lines == 1)

    // A 60-character ASCII command cannot fit on one line at a readable size, so one-line slots
    // fall back to Open instead of shrinking to ~8pt; two-line slots show it whole across two lines.
    let sixtyAscii = "cp -R build/web ../shop-live/public --remove-destination -v2"
    let sixtyOneLine = AskedSubject.cardCommandFit(sixtyAscii, maxLines: 1, availableWidth: width)
    #expect(!sixtyOneLine.fitsWhole)
    let sixtyTwoLines = AskedSubject.cardCommandFit(sixtyAscii, maxLines: 2, availableWidth: width)
    #expect(sixtyTwoLines.fitsWhole && sixtyTwoLines.lines == 2)

    // A 30-CJK command (60 columns) behaves the same: Open on one line, whole across two lines.
    let thirtyCjk = "备份今天的数据并把旧的报告移到归档目录然后通知值班的同事们查"
    #expect(!AskedSubject.cardCommandFit(thirtyCjk, maxLines: 1, availableWidth: width).fitsWhole)
    let cjkTwoLines = AskedSubject.cardCommandFit(thirtyCjk, maxLines: 2, availableWidth: width)
    #expect(cjkTwoLines.fitsWhole && cjkTwoLines.lines == 2)

    // Over 60 columns never allows directly even with two lines.
    let thirtyOneCjk = "备份今天的数据并把旧的报告移到归档目录然后通知值班的同事们查看"
    #expect(!AskedSubject.cardCommandFit(thirtyOneCjk, maxLines: 2, availableWidth: width).fitsWhole)

    // Narrow available width rejects commands that would truncate.
    #expect(
      !AskedSubject.cardCommandFit("git push -u origin fix/streak-reset", maxLines: 1, availableWidth: 140).fitsWhole)
  }

  @Test func cardCommandFitRejectsIncompleteOrUnsafeInputs() {
    let width = AskedSubject.CardCommandFit.expandedIslandWidth
    let rejected = [
      "",
      "   ",
      "npm test\nnode reset.mjs",
      "npm test && node reset.mjs",
      "npm test || node reset.mjs",
      "npm test; node reset.mjs",
      "npm test | cat",
      "npm te\u{200B}st",
      "rm \u{202E}txt.sh",
      "ls\u{1B}[8m",
      "npm test" + String(repeating: " ", count: 16) + "x",
      String(repeating: "\u{2E3B}", count: 22) + "x",
    ]
    for command in rejected {
      #expect(
        !AskedSubject.cardCommandFit(command, maxLines: 2, availableWidth: width).fitsWhole,
        "\(command.debugDescription)")
    }
    // Non-command file paths still respect readable width, newlines, and invisible characters.
    #expect(
      AskedSubject.cardCommandFit("Sources/App/Main.swift", maxLines: 1, availableWidth: width, isCommand: false)
        .fitsWhole)
    #expect(
      !AskedSubject.cardCommandFit("a.swift\nb.swift", maxLines: 2, availableWidth: width, isCommand: false).fitsWhole)
    #expect(
      !AskedSubject.cardCommandFit("a\u{200B}.swift", maxLines: 2, availableWidth: width, isCommand: false).fitsWhole)
  }

  @Test func swarmFallbackTitleFormatsThirdPartyMcpElicitationTitle() throws {
    var form = try tool(json(title: "mcp__github__create_issue", kind: "other", raw: nil))
    form.permission?.elicitation = .form(server: "github", message: "Fill details", fields: [])
    #expect(
      SwarmPendingApproval(
        entry: .tool(form), memberName: "worker", sessionId: "s", requestedAt: 1, fallbackTitle: "Approval") == nil)
    #expect(SwarmPendingApproval.fallbackToolTitle(form, fallbackTitle: "Approval") == "github: create_issue")

    var thirdPartyKettuPrefix = form
    thirdPartyKettuPrefix.title = "mcp__kettu_notes__add"
    #expect(
      SwarmPendingApproval.fallbackToolTitle(thirdPartyKettuPrefix, fallbackTitle: "Approval") == "kettu_notes: add")

    var builtin = form
    builtin.title = "mcp__kettu__terminal_run"
    #expect(
      SwarmPendingApproval.fallbackToolTitle(builtin, fallbackTitle: "Approval")
        == YuyuBrand.builtinToolTitle("terminal_run"))

    var withQuestion = form
    withQuestion.question = "Which repository?"
    #expect(SwarmPendingApproval.fallbackToolTitle(withQuestion, fallbackTitle: "Approval") == "Which repository?")

    var withTemplate = form
    withTemplate.titleTemplate = HostMessage("elicitation.formTitle", ["server": "github"])
    let expectedTemplate = try #require(withTemplate.titleTemplate?.text)
    #expect(SwarmPendingApproval.fallbackToolTitle(withTemplate, fallbackTitle: "Approval") == expectedTemplate)

    var command = try tool(json(title: "mcp__github__create_issue", kind: "execute", raw: nil))
    command.permission?.elicitation = .form(server: "github", message: "Fill details", fields: [])
    #expect(SwarmPendingApproval.fallbackToolTitle(command, fallbackTitle: "Approval") == "mcp__github__create_issue")

    var blank = form
    blank.title = "   "
    #expect(SwarmPendingApproval.fallbackToolTitle(blank, fallbackTitle: "Approval") == "Approval")

    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let swarmModel = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Swarm/SwarmModel.swift"), encoding: .utf8)
    #expect(swarmModel.contains("SwarmPendingApproval.fallbackToolTitle(tool, fallbackTitle: fallbackTitle)"))
  }
}
