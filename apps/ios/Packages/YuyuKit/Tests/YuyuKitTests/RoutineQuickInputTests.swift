import Foundation
import Testing
import YuyuKit

struct RoutineQuickInputTests {
  private func tool(_ input: String, extra: String? = nil) throws -> ToolEntry {
    var json: JSONObject = [
      "kind": "tool", "id": "t", "title": "Run", "toolKind": "execute", "status": "pending",
      "content": [], "locations": [], "rawInput": .string(input),
      "permission": ["requestId": "req", "options": []],
    ]
    if let extra { json["commandInput"] = .string(extra) }
    guard case .tool(let tool) = ThreadEntry(json: json) else { throw CancellationError() }
    return tool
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
