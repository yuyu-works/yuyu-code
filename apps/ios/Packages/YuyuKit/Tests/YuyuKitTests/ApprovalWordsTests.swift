import Testing

@testable import YuyuKit

/// What a card shows before a command may run, as in the desktop's `src/shared/swarm.test.ts`.
@Suite struct ApprovalWordsTests {
  private static let script = "printf 'one\\n'\nprintf 'two\\n'\nprintf 'three\\n'"
  private static let asks = PendingPermission(requestId: "r1", options: [], reason: "Auto mode asks before a script")

  private let call = ToolEntry(
    id: "e1", title: "Print three lines", toolKind: .execute, status: .pending, content: [], locations: [],
    permission: asks, rawInput: script, description: "Counts to three")
  private let passedOn = BotWorkRequestEntry(
    id: "e2", workSessionId: "s2", toolTitle: script, toolKind: .execute, rawInput: script,
    permission: PendingPermission(requestId: "r2", options: []), reason: "The release waits for it")

  /// The card's parts, from the top.
  private func shown(_ words: ApprovalWords) -> [String] {
    [words.heading, words.command, words.reason].compactMap { $0 }
  }

  @Test func showsTheWholeCommandThenWhyItIsAsked() {
    #expect(
      shown(call.approvalWords(title: call.title))
        == ["Print three lines", Self.script, "Auto mode asks before a script\nCounts to three"])

    var silent = call
    silent.permission?.reason = nil
    #expect(
      shown(silent.approvalWords(title: call.title)) == ["Print three lines", Self.script, "Counts to three"])

    var asked = passedOn
    asked.permission = Self.asks
    #expect(
      shown(asked.approvalWords(title: "Print three lines"))
        == ["Print three lines", Self.script, "Auto mode asks before a script\nThe release waits for it"])
  }

  @Test func showsACommandOnceWhenTheTitleOnlyRepeatsIt() {
    let once = [Self.script, "The release waits for it"]
    let line = "printf 'one\\n' printf 'two\\n' printf 'three\\n'"
    for title in [Self.script, line, "Run \(line)", "Execute `\(line)`", "printf 'one\\n'"] {
      #expect(shown(passedOn.approvalWords(title: title)) == once, "\(title)")
    }
    // A title that names only the program leaves out what it does.
    #expect(shown(passedOn.approvalWords(title: "Run printf")) == ["Run printf"] + once)

    var same = call
    same.permission?.reason = "Counts to three"
    #expect(shown(same.approvalWords(title: Self.script)) == [Self.script, "Counts to three"])
    #expect(shown(same.approvalWords(title: "Counts to three")) == ["Counts to three", Self.script])
  }

  @Test func showsTheTitleAndTheReasonsOfARequestThatRunsNoCommand() {
    var edit = call
    edit.toolKind = .edit
    edit.rawInput = #"{"path":"notes.txt"}"#
    #expect(
      shown(edit.approvalWords(title: "Edit notes.txt"))
        == ["Edit notes.txt", "Auto mode asks before a script\nCounts to three"])
  }

  /// The overview lists a command by its first line, and answers for several only where each is whole.
  @Test func marksWhereTheOverviewShortensACommand() {
    #expect(InboxRequestFormatter.commandTitle(Self.script) == "printf 'one\\n' …")
    #expect(InboxRequestFormatter.commandTitle("\n  npm test\n") == "npm test")
    #expect(InboxRequestFormatter.commandTitle("\n\(Self.script)\n", whole: true) == Self.script)
  }

  /// An approval card prefers `permission.reason`, falling back to `description` when it is absent or blank.
  @Test func picksPermissionReasonBeforeDescription() {
    var reasonOnly = call
    reasonOnly.description = nil
    #expect(reasonOnly.permissionReason == "Auto mode asks before a script")

    var descriptionOnly = call
    descriptionOnly.permission?.reason = nil
    #expect(descriptionOnly.permissionReason == "Counts to three")

    var blankReason = call
    blankReason.permission?.reason = "  \n  "
    #expect(blankReason.permissionReason == "Counts to three")

    #expect(call.permissionReason == "Auto mode asks before a script")

    var neither = descriptionOnly
    neither.description = "   "
    #expect(neither.permissionReason == nil)

    let longReason = (1...8).map { "Line \($0): explains why this command needs approval." }.joined(separator: "\n")
    var longCall = reasonOnly
    longCall.permission?.reason = longReason
    #expect(longCall.permissionReason == longReason)

    var workReasonOnly = passedOn
    workReasonOnly.permission = Self.asks
    workReasonOnly.reason = nil
    #expect(workReasonOnly.permissionReason == "Auto mode asks before a script")
    #expect(workReasonOnly.syntheticToolEntry.permissionReason == "Auto mode asks before a script")

    #expect(passedOn.permissionReason == "The release waits for it")
    #expect(passedOn.syntheticToolEntry.permissionReason == "The release waits for it")

    var workBoth = passedOn
    workBoth.permission = Self.asks
    #expect(workBoth.permissionReason == "Auto mode asks before a script")
    #expect(workBoth.syntheticToolEntry.permissionReason == "Auto mode asks before a script")
  }
}
