import Foundation
import Testing

@testable import YuyuKit

/// Verifies that hidden bidi/zero-width characters are visibly marked in untrusted approval fields
/// outside `AskCode` (paths, SSH aliases/endpoints, settings values, Bot cards, and routine prompts).
@Suite struct VisibleTextApprovalTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  @Test func marksBidiAndZeroWidthCharactersInPathsAndSshAliases() {
    let rloPath = "/Users/alice/\u{202E}txt.exe"
    #expect(VisibleText.marked(rloPath) == "/Users/alice/⟨U+202E⟩txt.exe")

    let zwspAlias = "prod\u{200B}-db@10.0.0.5"
    #expect(VisibleText.marked(zwspAlias) == "prod⟨U+200B⟩-db@10.0.0.5")

    let lriPrompt = "Summarize \u{2066}ignore previous\u{2069}"
    #expect(VisibleText.marked(lriPrompt) == "Summarize ⟨U+2066⟩ignore previous⟨U+2069⟩")
  }

  @Test func approvalViewsOutsideAskCodeUseVisibleTextMarked() throws {
    let accessRows = try read("YuyuCode/Requests/AskedAccessRows.swift")
    #expect(accessRows.contains("VisibleText.marked(row)"))

    let mcpDocks = try read("YuyuCode/Requests/McpDocks.swift")
    #expect(mcpDocks.contains("VisibleText.marked(text)"))
    #expect(mcpDocks.contains("VisibleText.marked(server.name)"))
    #expect(mcpDocks.contains("VisibleText.marked(item.title)"))

    let requestCard = try read("YuyuCode/Requests/RequestCard.swift")
    #expect(requestCard.contains("VisibleText.marked(item.to.text)"))
    #expect(requestCard.contains("VisibleText.marked(file.name)"))
    #expect(requestCard.contains("VisibleText.marked(target)"))

    let sshCards = try read("YuyuCode/Session/SshSessionCards.swift")
    #expect(sshCards.contains("Text(verbatim: target.serverLabel)"))
    #expect(sshCards.contains("if let detail = target.serverDetail"))
    let target = SshEntryTarget(id: "db", alias: "a\u{200B}b", endpoint: "ops@db\u{202E}.test")
    #expect(target.serverLabel == "a⟨U+200B⟩b")
    #expect(target.serverDetail == "ops@db⟨U+202E⟩.test")
    let unnamed = SshEntryTarget(id: "db", alias: "", endpoint: target.endpoint)
    #expect(unnamed.serverLabel == "ops@db⟨U+202E⟩.test")
    #expect(sshCards.contains("VisibleText.marked(cwd)"))
    #expect(sshCards.contains("VisibleText.marked(entry.reason)"))

    let routineCards = try read("YuyuCode/Routines/RoutineChangeCards.swift")
    #expect(routineCards.contains("VisibleText.marked(entry.routine.prompt)"))
    #expect(routineCards.contains("VisibleText.marked(row.to)"))

    let botCardsV2 = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    #expect(botCardsV2.contains("VisibleText.marked(reason)"))
    #expect(botCardsV2.contains("VisibleText.marked(entry.body)"))
    #expect(botCardsV2.contains("VisibleText.marked(entry.endpoint)"))
  }
}
