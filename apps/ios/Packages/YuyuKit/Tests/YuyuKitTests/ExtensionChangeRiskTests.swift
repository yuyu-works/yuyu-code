import Foundation
import Testing

@testable import YuyuKit

@Suite("ExtensionChangeRisk")
struct ExtensionChangeRiskTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func decodeInstall(_ overrides: [String: JSONValue] = [:]) throws -> ExtensionChangeEntry {
    var install: JSONObject = [
      "kind": "plugin",
      "name": "helper",
      "title": "Helper",
      "trust": "official",
      "sourceKind": "kettu",
      "sourceLabel": "@yuyu/helper",
      "runtimeTier": 1,
    ]
    for (key, value) in overrides { install[key] = value }
    let entry = ThreadEntry(json: [
      "kind": "extension_change",
      "id": "e:1",
      "action": "install",
      "install": .object(install),
      "items": [],
      "restore": nil,
      "expiresAt": 1_700_000_600_000,
      "outcome": nil,
    ])
    guard case .extensionChange(let change) = entry else {
      throw NSError(domain: "ExtensionChangeRiskTests", code: 1)
    }
    return change
  }

  @Test func safeWhenReviewedWithoutNativeProgramMcpOrHighRiskPermissions() throws {
    let tier1 = try decodeInstall([
      "runtimeTier": 1,
      "permissions": [["permission": "sessions.summary", "risk": "normal"]],
    ])
    #expect(tier1.permissionRisk == .safe)

    let tier2 = try decodeInstall(["runtimeTier": 2])
    #expect(tier2.permissionRisk == .safe)

    let skill = try decodeInstall(["kind": "skill", "runtimeTier": nil, "sourceKind": "catalog"])
    #expect(skill.permissionRisk == .safe)
  }

  @Test func riskyWhenUnreviewedSource() throws {
    let github = try decodeInstall(["sourceKind": "github", "sourceLabel": "github.com/a/b"])
    #expect(github.permissionRisk == .risky)

    let local = try decodeInstall(["sourceKind": "local", "sourceLabel": "/tmp/plugin"])
    #expect(local.permissionRisk == .risky)
  }

  @Test func riskyWhenNativeOrUnrecognizedRuntimeTier() throws {
    #expect(try decodeInstall(["runtimeTier": 3]).permissionRisk == .risky)
    #expect(try decodeInstall(["runtimeTier": 4]).permissionRisk == .risky)
    #expect(try decodeInstall(["runtimeTier": 0]).permissionRisk == .risky)
    #expect(try decodeInstall(["runtimeTier": nil]).permissionRisk == .risky)
  }

  @Test func riskyWhenDeclaresMcpServer() throws {
    let withMcp = try decodeInstall([
      "servers": [["name": "db", "type": "stdio", "runs": "npx db-mcp"]],
    ])
    #expect(withMcp.permissionRisk == .risky)
  }

  @Test func riskyWhenDeclaresHighRiskPermission() throws {
    let knownHigh = try decodeInstall([
      "permissions": [["permission": "sessions.content", "risk": "high"]],
    ])
    #expect(knownHigh.permissionRisk == .risky)

    let hostFlaggedHigh = try decodeInstall([
      "permissions": [["permission": "future.exec", "risk": "high"]],
    ])
    #expect(hostFlaggedHigh.permissionRisk == .risky)
  }

  @Test func decodesOptionalVersionWithoutFailingWhenMissing() throws {
    let withVersion = try decodeInstall(["version": "1.4.2"])
    #expect(withVersion.install?.version == "1.4.2")

    let withoutVersion = try decodeInstall()
    #expect(withoutVersion.install?.version == nil)
  }

  @Test func requestCardReusesExtensionChangeDockAndRiskAndDockMarksUntrustedFields() throws {
    let requestCard = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestCard.swift"),
      encoding: .utf8)
    let riskStart = try #require(requestCard.range(of: "var risk: PermissionRisk {")).lowerBound
    let missingStart = try #require(requestCard.range(of: "var isMissing: Bool {")).lowerBound
    let riskBody = String(requestCard[riskStart..<missingStart])
    #expect(riskBody.contains("case .extensionChange(let e): e.permissionRisk"))

    let contentStart = try #require(requestCard.range(of: "@ViewBuilder private var content: some View")).lowerBound
    let contentSlice = requestCard[contentStart...]
    let contentExtStart = try #require(contentSlice.range(of: "case .extensionChange(let e):")).lowerBound
    let contentBotStart = try #require(contentSlice.range(of: "case .botChange(let e):")).lowerBound
    let extBody = String(contentSlice[contentExtStart..<contentBotStart])
    #expect(extBody.contains("ExtensionChangeDock(entry: e, host: host)"))
    #expect(!extBody.contains("target(install.title, install.sourceLabel)"))

    let dockSource = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Session/ExtensionChangeCards.swift"),
      encoding: .utf8)
    let factsStart = try #require(dockSource.range(of: "private func facts(")).lowerBound
    let trustStart = try #require(dockSource.range(of: "private func trust(")).lowerBound
    let factsBody = String(dockSource[factsStart..<trustStart])
    #expect(factsBody.contains("VisibleText.marked(install.title)"))
    #expect(factsBody.contains("VisibleText.marked(install.sourceLabel)"))
    #expect(factsBody.contains("VisibleText.marked(version)"))
    #expect(factsBody.contains("Text(\"Version\")"))
    #expect(factsBody.contains("install.allowedTools.map(VisibleText.marked)"))
    #expect(factsBody.contains("VisibleText.marked(server.name)"))
    #expect(factsBody.contains("VisibleText.marked(server.runs)"))
    #expect(factsBody.contains("VisibleText.marked((permission.subdomains ? \"*.\" : \"\") + domain)"))
  }

  @Test func pluginAllowedToolsAreRenderedOutsideSkillBranchAndMarkedRisky() throws {
    let pluginWithTools = try decodeInstall(["allowedTools": ["Bash(git:*)", "Read"]])
    #expect(pluginWithTools.install?.allowedTools == ["Bash(git:*)", "Read"])
    #expect(pluginWithTools.permissionRisk == .risky)

    let dockSource = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Session/ExtensionChangeCards.swift"),
      encoding: .utf8)
    let pluginStart = try #require(dockSource.range(of: "case .plugin:")).lowerBound
    let trustStart = try #require(dockSource.range(of: "private func trust(")).lowerBound
    let pluginAndAfter = String(dockSource[pluginStart..<trustStart])
    #expect(pluginAndAfter.contains("if !install.allowedTools.isEmpty"))
    #expect(pluginAndAfter.contains("install.allowedTools.map(VisibleText.marked)"))
  }
}
