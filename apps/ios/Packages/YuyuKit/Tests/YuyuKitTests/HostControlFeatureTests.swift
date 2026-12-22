import Foundation
import Testing

@testable import YuyuKit

/// Requests the app has a control for but no released host takes. The host's own method tables say
/// which they are, and the screens draw a control only for a host that announces its feature.
@Suite struct HostControlFeatureTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
  private static let repoRoot = iosRoot.deletingLastPathComponent().deletingLastPathComponent()

  private static func read(_ paths: String..., from root: URL) throws -> String {
    try paths.map { try String(contentsOf: root.appendingPathComponent($0), encoding: .utf8) }.joined()
  }

  @Test func theHostAnnouncesAFeatureWithItsMethods() async throws {
    let channel = CallRecorder()
    let client = HostClient(channel: channel)
    try await client.browserTakeOver("s", tabId: "t")
    try await client.browserSelectTab("s", tabId: "t")
    try await client.browserNewTab("s")
    try await client.browserCloseTab("s", tabId: "t")
    try await client.browserNavigate("s", tabId: "t", url: "https://example.com")
    try await client.browserReload("s", tabId: "t")
    try await client.browserSetPageSize("s", tabId: "t", preset: .phone)
    try await client.browserRevokeAccess("s", tabId: "t")
    let browser = channel.requests.map(\.method) + ["browser.back", "browser.forward"]

    let approvals = CallRecorder()
    let sync = HostClient(channel: approvals)
    _ = try? await sync.resolveSyncGateItems(approveIds: ["a"], rejectIds: [])
    _ = try? await sync.approveSyncKeyHandoff(requestId: "r")
    _ = try? await sync.rejectSyncKeyHandoff(requestId: "r")
    #expect(approvals.requests.count == 3)

    let tables = try Self.read("src/shared/agent-host.ts", "src/shared/remote/host-admin.ts", from: Self.repoRoot)
    #expect(tables.contains("'browser.tabs': {") && tables.contains("'sync.status': {"))
    let host = try Self.read("src/remote-host/server.ts", "src/shared/remote/protocol.ts", from: Self.repoRoot)
    for (feature, methods) in [
      (browserControlFeature, browser), (syncApprovalsFeature, approvals.requests.map(\.method)),
    ] {
      let missing = methods.filter { !tables.contains("'\($0)': {") }
      #expect(host.contains("'\(feature)'") == missing.isEmpty, "\(feature) is missing \(missing)")
    }
  }

  @Test func theScreensAskForTheFeatureFirst() throws {
    let browser = try Self.read("YuyuCode/Surfaces/BrowserLiveView.swift", from: Self.iosRoot)
    for control in [
      "await openNewTab()", "await closeTab(", "await reloadCurrentTab(", "await sendBrowserAction(",
      "await submitAddress(", "await takeOver(", "await handBack(", "await revokeAccess(", "setPageSize(.",
      "browserSelectTab(",
    ] {
      let places = browser.ranges(of: control)
      #expect(!places.isEmpty, "\(control)")
      for place in places {
        #expect(Self.isInside("canControl", place.lowerBound, of: browser), "\(control)")
      }
    }

    let sync = try Self.read("YuyuCode/Hosts/HostSyncPage.swift", from: Self.iosRoot)
    #expect(!sync.contains("Sheet = true"))
    let opening = try #require(sync.range(of: "sheet.wrappedValue = true"))
    #expect(Self.isInside("supportsSyncApprovals", opening.lowerBound, of: sync))
  }

  /// Whether a check of `condition` opens one of the blocks around `index`.
  private static func isInside(_ condition: String, _ index: String.Index, of source: String) -> Bool {
    var closed = 0
    for i in source[..<index].indices.reversed() {
      if source[i] == "}" { closed += 1 }
      guard source[i] == "{" else { continue }
      if closed > 0 {
        closed -= 1
      } else if source[(source[..<i].lastIndex(of: "\n") ?? source.startIndex)..<i].contains(condition) {
        return true
      }
    }
    return false
  }
}
