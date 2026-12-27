import Foundation
import Testing
import YuyuKit

struct RoutineQuickInputTests {
  private func tool(_ input: String, extra: String? = nil, identity: JSONObject = [:]) throws -> ToolEntry {
    var permission = identity
    permission["requestId"] = "req"
    permission["options"] = []
    var json: JSONObject = [
      "kind": "tool", "id": "t", "title": "Run", "toolKind": "execute", "status": "pending",
      "content": [], "locations": [], "rawInput": .string(input),
      "permission": .object(permission),
    ]
    if let extra { json["commandInput"] = .string(extra) }
    guard case .tool(let tool) = ThreadEntry(json: json) else { throw CancellationError() }
    return tool
  }

  @Test func oneTimeApprovalMustBeUnambiguous() {
    let first = PendingPermission.Option(id: "a", name: "Allow once in project", kind: .allowOnce)
    let second = PendingPermission.Option(id: "b", name: "Allow once outside project", kind: .allowOnce)
    let deny = PendingPermission.Option(id: "deny", name: "Deny", kind: .rejectOnce)
    let cancel = PendingPermission.Option(id: "cancel", name: "Cancel", kind: .rejectOnce)
    #expect(RoutineQuickInput.soleAllowOnce(in: [deny]) == nil)
    #expect(RoutineQuickInput.soleAllowOnce(in: [deny, first, cancel]) == first)
    #expect(RoutineQuickInput.soleAllowOnce(in: [first, deny, second]) == nil)
  }

  @Test func executionArgumentsChangeTheReviewedRequest() throws {
    let plain = try tool("pnpm test")
    let extra = #"{"command":"pnpm test","cwd":"/other"}"#
    let changed = try tool("pnpm test", extra: extra)
    let third = try tool("pnpm test", extra: #"{"command":"pnpm test","sandbox":false}"#)
    #expect(plain.commandInput == nil)
    #expect(changed.commandInput == extra)
    #expect(plain != changed)
    #expect(plain.permissionReviewKey != changed.permissionReviewKey)
    #expect(changed.permissionReviewKey != third.permissionReviewKey)
    #expect(!RoutineQuickInput.permits(changed, isMcp: false))
    #expect(!RoutineQuickInput.permits(plain, isMcp: true))
    #expect(RoutineQuickInput.permits(plain, isMcp: false))
    var mcp = plain
    mcp.titleTemplate = HostMessage("codex.approval.mcpToolTitle")
    #expect(!RoutineQuickInput.permits(mcp, isMcp: false))
  }

  @Test(arguments: ["mcpTool", "displayMcpTool"])
  func hostToolIdentityOverridesAPlainTitle(_ field: String) throws {
    let plain = try tool("pwd")
    #expect(plain.permission?.mcpTool == nil)
    #expect(plain.permission?.displayMcpTool == nil)
    #expect(RoutineQuickInput.permits(plain, isMcp: false))
    let call = try tool("pwd", identity: [field: ["server": "one", "tool": "run"]])
    let identity = field == "mcpTool" ? call.permission?.mcpTool : call.permission?.displayMcpTool
    #expect(identity?.server == "one")
    #expect(identity?.tool == "run")
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
    let otherServer = try tool("pwd", identity: [field: ["server": "two", "tool": "run"]])
    let otherTool = try tool("pwd", identity: [field: ["server": "one", "tool": "other"]])
    for changed in [plain, otherServer, otherTool] {
      #expect(call != changed)
      #expect(call.permissionReviewKey != changed.permissionReviewKey)
    }
  }

  @Test(arguments: [
    "{}", "  []\n", #"{"command":"ls"}"#, #"["echo","hi"]"#, "echo A & echo B", "server &", "a&b", "a && b",
    "echo 'A&B'",
    #"echo \>& b"#,
  ])
  func requiresReview(_ input: String) throws {
    let call = try tool(input)
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
  }

  @Test(arguments: ["\n\t pnpm test \r\n", "test 2>&1", "test &>out", "test &>>out", "test 0<&3", "[ -d dir ]"])
  func singleCommand(_ input: String) throws {
    let call = try tool(input)
    #expect(AskedSubject(call).isWholeInLine)
    #expect(RoutineQuickInput.permits(call, isMcp: false))
  }

  @Test(arguments: [
    "pnpm test", " \n$ pnpm test\t", "`pnpm test`", "`$ pnpm test`",
    "```\npnpm test\n```", " ```\n$ pnpm test\n```\n",
  ])
  func allowsOnlyTheExactCommandEcho(_ echo: String) throws {
    var call = try tool(" \tpnpm test\n")
    call.content = [.markdown(echo)]
    #expect(RoutineQuickInput.permits(call, isMcp: false))
  }

  @Test(arguments: [
    "Also modifies files", "$ pnpm test --extra", "pnpm  test", "pnpm test\nmore", "`pnpm test` and more",
    "```\nAlso modifies files\n```", "```\npnpm test\nmore\n```", "```\n`pnpm test`\n```",
    "```\npnpm test\n```\n```\npnpm test\n```", "``pnpm test``",
  ])
  func explanationsAndNestedWrappersRequireReview(_ text: String) throws {
    var call = try tool("pnpm test")
    call.content = [.markdown(text)]
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
  }

  @Test func extraAccessOrAnyNonEchoBlockRequiresReview() throws {
    var call = try tool("pnpm test")
    let output = fenceToolOutput("done\n")
    call.content = [.markdown(output)]
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
    call.content = [.markdown("pnpm test"), .markdown(output)]
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
    call.content = [.markdown("pnpm test", permissionLines: [HostMessage("permission")])]
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
    call.content = [.markdown("", permissionLines: [])]
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
    call.content = [.diff(path: "test", oldText: "a", newText: "b")]
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
    call.toolKind = .fetch
    call.rawInput = "https://example.org/?a=1&b=2"
    call.content = []
    #expect(RoutineQuickInput.permits(call, isMcp: false))
    call.content = [.markdown("https://example.org/?a=1&b=2")]
    #expect(!RoutineQuickInput.permits(call, isMcp: false))
  }
}
