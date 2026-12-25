import Foundation
import Testing

@testable import YuyuKit

@Suite("ProjectMcpFolderTrust")
struct ProjectMcpFolderTrustTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  @Test func decodesFolderTrustFlag() throws {
    let trustEntry = ThreadEntry(json: [
      "kind": "project_mcp",
      "id": "pm:1",
      "servers": [],
      "folderTrust": true,
      "decision": nil,
    ])
    guard case .projectMcp(let trust) = trustEntry else {
      Issue.record("Expected projectMcp entry")
      return
    }
    #expect(trust.folderTrust == true)
    #expect(trust.isFolderTrust)
    #expect(trust.waits)

    let plainEntry = ThreadEntry(json: [
      "kind": "project_mcp",
      "id": "pm:2",
      "servers": [["name": "db", "target": "npx db"]],
      "decision": nil,
    ])
    guard case .projectMcp(let plain) = plainEntry else {
      Issue.record("Expected plain projectMcp entry")
      return
    }
    #expect(!plain.isFolderTrust)
  }

  @Test func folderTrustViewsShowTrustWarningOfferOnlyTrustAndSkipAndSettledLineUsesTrustCopy() throws {
    let choices = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestChoices.swift"),
      encoding: .utf8)
    let pmStart = try #require(choices.range(of: "case .projectMcp(let e):")).lowerBound
    let mcpStart = try #require(choices.range(of: "case .mcpChange(let e):")).lowerBound
    let pmChoices = String(choices[pmStart..<mcpStart])
    #expect(pmChoices.contains("if e.isFolderTrust"))
    let trustReturnEnd = try #require(pmChoices.range(of: "main(\"use\", Text(\"Use\"))")).lowerBound
    let trustBranch = String(pmChoices[..<trustReturnEnd])
    #expect(trustBranch.contains("Trust"))
    #expect(trustBranch.contains("Skip"))
    #expect(!trustBranch.contains("alwaysAnswer("))

    let card = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Session/ProjectMcpCard.swift"),
      encoding: .utf8)
    #expect(card.contains("Let \\(agentName) trust this folder?"))
    #expect(card.contains("will load hooks and settings from this folder"))
    #expect(card.contains("Trusted folder"))
    #expect(card.contains("Skipped folder trust"))

    let dock = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/McpDocks.swift"),
      encoding: .utf8)
    #expect(dock.contains("if entry.isFolderTrust"))
    #expect(dock.contains("will load hooks and settings from this folder"))

    #expect(card.contains("ProjectMcpEntry.trustFolderDisplay("))
    #expect(dock.contains("ProjectMcpEntry.trustFolderDisplay("))

    let requestCard = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestCard.swift"),
      encoding: .utf8)
    #expect(requestCard.contains("case .projectMcp(let e) where e.isFolderTrust: .risky"))
    #expect(requestCard.contains("if e.isFolderTrust"))
    #expect(requestCard.contains("ProjectMcpEntry.trustFolderDisplay("))
  }

  @Test func trustFolderDisplayMarksInvisibleCharactersAndFallsBackToProjectName() {
    #expect(
      ProjectMcpEntry.trustFolderDisplay(folderPath: "/Users/dev/app\u{202E}txt", projectName: "app")
        == "/Users/dev/app⟨U+202E⟩txt")
    #expect(ProjectMcpEntry.trustFolderDisplay(folderPath: "   ", projectName: "MyProject") == "MyProject")
    #expect(ProjectMcpEntry.trustFolderDisplay(folderPath: nil, projectName: "app\u{200B}x") == "app⟨U+200B⟩x")
    #expect(ProjectMcpEntry.trustFolderDisplay(folderPath: nil, projectName: nil) == nil)
  }
}
