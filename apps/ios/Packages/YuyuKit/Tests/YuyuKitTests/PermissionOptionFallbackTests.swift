import Foundation
import Testing

@testable import YuyuKit

@Suite("PermissionOptionFallback", .serialized)
struct PermissionOptionFallbackTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  @Test func unrecognizedOptionsLeadWithTruthfulScopeAndMarkAgentWords() async {
    let customAlways = PendingPermission.Option(
      id: "agent_wide_rule", name: "Continue faster", kind: .allowAlways)
    let customOnce = PendingPermission.Option(
      id: "agent_once_rule", name: "Run step", kind: .allowOnce)
    let customSession = PendingPermission.Option(
      id: "agent_session_tool", name: "Use helper", kind: .allowOnce)
    let bidiAlways = PendingPermission.Option(
      id: "agent_bidi", name: "Safe \u{202E}txt.exe", kind: .allowAlways)

    await ShownLanguageTestGate.withLanguage("en") {
      #expect(PermissionOptionCopy.title(for: customAlways) == "Always allow · Continue faster")
      #expect(PermissionOptionCopy.title(for: customOnce) == "Allow once · Run step")
      #expect(PermissionOptionCopy.title(for: customSession) == "Allow for this session · Use helper")
      #expect(PermissionOptionCopy.title(for: bidiAlways) == "Always allow · Safe ⟨U+202E⟩txt.exe")
    }

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(PermissionOptionCopy.title(for: customAlways) == "始终允许 · Continue faster")
      #expect(PermissionOptionCopy.title(for: customOnce) == "允许一次 · Run step")
      #expect(PermissionOptionCopy.title(for: customSession) == "本会话内都允许 · Use helper")
      #expect(PermissionOptionCopy.title(for: bidiAlways) == "始终允许 · Safe ⟨U+202E⟩txt.exe")
    }
  }

  @Test func requestChoicesRoutesAllPermissionOptionsThroughPermissionOptionCopy() throws {
    let choices = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestChoices.swift"),
      encoding: .utf8)
    let permStart = try #require(choices.range(of: "case .permission(let tool):")).lowerBound
    let settingsStart = try #require(choices.range(of: "case .settings(let e):")).lowerBound
    let permBody = String(choices[permStart..<settingsStart])

    #expect(!permBody.contains(".words()"))
    #expect(!permBody.contains(".alwaysWords()"))
    #expect(permBody.contains("PermissionOptionCopy.title(\n            for: once"))
    #expect(permBody.contains("PermissionOptionCopy.title(\n            for: option"))
  }
}
