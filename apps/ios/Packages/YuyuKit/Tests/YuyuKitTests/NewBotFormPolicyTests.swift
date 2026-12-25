import Foundation
import Testing

@testable import YuyuKit

@Suite("NewBotFormPolicy")
struct NewBotFormPolicyTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  @Test func homeSelectionStaysPutWhenOtherComputersJoinOrLeaveAndOnlySwitchesWithNoticeWhenGone() {
    let hostA = NewBotHostChoice(id: "host-a", name: "Office Mac", online: true)
    let hostB = NewBotHostChoice(id: "host-b", name: "Linux Box", online: true)
    let hostC = NewBotHostChoice(id: "host-c", name: "Mac mini", online: true)

    // User picked B while A and B are online. C joins ahead of B: B must stay selected.
    let afterCJoin = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [hostC, hostA, hostB]
    )
    #expect(afterCJoin.homeId == "host-b")
    #expect(!afterCJoin.switched)
    #expect(afterCJoin.notice == nil)

    // C goes offline: B must stay selected.
    let afterCLeave = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [NewBotHostChoice(id: "host-c", name: "Mac mini", online: false), hostA, hostB]
    )
    #expect(afterCLeave.homeId == "host-b")
    #expect(!afterCLeave.switched)
    #expect(afterCLeave.notice == nil)

    // B is removed completely while A is online: must reselect A and surface notice naming both.
    let afterBGone = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [hostA]
    )
    #expect(afterBGone.homeId == "host-a")
    #expect(afterBGone.switched)
    #expect(afterBGone.notice == NewBotHomeSwitchNotice(fromName: "Linux Box", toName: "Office Mac"))

    // All computers offline: keep B without jumping to an empty ID.
    let allOffline = NewBotFormPolicy.reconcileHome(
      currentHomeId: "host-b",
      lastKnownHomeName: "Linux Box",
      initialHostId: "host-a",
      hosts: [NewBotHostChoice(id: "host-a", name: "Office Mac", online: false)]
    )
    #expect(allOffline.homeId == "host-b")
    #expect(!allOffline.switched)
    #expect(allOffline.notice == nil)
  }

  @Test func agentSelectionStaysPutWhenOtherAgentsArriveAndReselectsOnlyWhenChosenDisappears() {
    // Chosen codex stays selected when gemini is added ahead of it.
    let keepCodex = NewBotFormPolicy.reconcileAgent(
      currentAgentId: "codex",
      availableAgentIds: ["gemini", "claude-code", "codex"]
    )
    #expect(keepCodex.agentId == "codex")
    #expect(!keepCodex.changed)

    // Empty choices while loading never clobber chosen codex.
    let whileLoading = NewBotFormPolicy.reconcileAgent(
      currentAgentId: "codex",
      availableAgentIds: []
    )
    #expect(whileLoading.agentId == "codex")
    #expect(!whileLoading.changed)

    // Codex genuinely absent from non-empty list -> switch to first available.
    let absent = NewBotFormPolicy.reconcileAgent(
      currentAgentId: "codex",
      availableAgentIds: ["claude-code", "gemini"]
    )
    #expect(absent.agentId == "claude-code")
    #expect(absent.changed)
  }

  @Test func newBotPageReconcilesHomeAndAgentWithoutSilentFallbackAndShowsSwitchNotice() throws {
    let source = try read("YuyuCode/Bots/NewBotPage.swift")
    #expect(!source.contains("app.host(home) ?? app.hosts.first { $0.state.isConnected }"))
    #expect(source.contains("NewBotFormPolicy.reconcileHome("))
    #expect(source.contains("NewBotFormPolicy.reconcileAgent("))
    #expect(source.contains("homeSwitchedNotice"))

    let catalog = try read("YuyuCode/Resources/Yuyu.xcstrings")
    #expect(catalog.contains("%@ is no longer available. Home computer switched to %@."))
  }
}
