import Foundation
import Testing

@testable import YuyuKit

@Suite(.serialized) struct ContextListDisplayTests {
  private static func contextSheetSource() throws -> String {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("YuyuCode/Session/ContextSheet.swift")
    return try String(contentsOf: url, encoding: .utf8)
  }

  @Test func formatsBuiltinMcpToolsAndHidesRedundantKettuServer() async {
    let guide = ContextList.Item(name: "mcp__kettu__read_kettu_guide", detail: "kettu", tokens: "~310")
    let callTool = ContextList.Item(name: "mcp__kettu__call_kettu_tool", detail: "kettu", tokens: "~280")
    let sessions = ContextList.Item(name: "mcp__kettu__list_sessions", detail: "kettu", tokens: "~190")
    let external = ContextList.Item(name: "mcp__github__list_issues", detail: "github", tokens: "~120")
    let skill = ContextList.Item(name: "review-pr", detail: "syncedSkills", tokens: "~90")

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      let zhGuide = guide.displayRow(listName: "MCP Tools")
      #expect(zhGuide.name == "鱼鱼 Code：read_guide")
      #expect(zhGuide.detail == nil)

      let zhCall = callTool.displayRow(listName: "MCP Tools")
      #expect(zhCall.name == "鱼鱼 Code：call_tool")
      #expect(zhCall.detail == nil)

      let zhSessions = sessions.displayRow(listName: "MCP Tools")
      #expect(zhSessions.name == "鱼鱼 Code：list_sessions")
      #expect(zhSessions.detail == nil)

      let zhExternal = external.displayRow(listName: "MCP Tools")
      #expect(zhExternal.name == "mcp__github__list_issues")
      #expect(zhExternal.detail == "github")
    }

    await ShownLanguageTestGate.withLanguage("en") {
      let enGuide = guide.displayRow(listName: "MCP Tools")
      #expect(enGuide.name == "Yuyu Code: read_guide")
      #expect(enGuide.detail == nil)

      let enCall = callTool.displayRow(listName: "MCP Tools")
      #expect(enCall.name == "Yuyu Code: call_tool")
      #expect(enCall.detail == nil)

      let enSessions = sessions.displayRow(listName: "MCP Tools")
      #expect(enSessions.name == "Yuyu Code: list_sessions")
      #expect(enSessions.detail == nil)

      let enExternal = external.displayRow(listName: "MCP Tools")
      #expect(enExternal.name == "mcp__github__list_issues")
      #expect(enExternal.detail == "github")

      let enSkill = skill.displayRow(listName: "Skills")
      #expect(enSkill.name == "review-pr")
      #expect(enSkill.detail == nil)
    }
  }

  @Test func contextSheetUsesDisplayRowForContextListItems() throws {
    let source = try Self.contextSheetSource()
    #expect(source.contains("item.displayRow(listName: list.name)"))
    #expect(!source.contains("Text(item.name)"))
  }
}
