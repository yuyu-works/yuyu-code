import Foundation
import Testing

@testable import YuyuKit

@Suite("SshTargetDisplay")
struct SshTargetDisplayTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func target(_ id: String, alias: String, endpoint: String) -> SshEntryTarget {
    SshEntryTarget(id: id, alias: alias, endpoint: endpoint)
  }

  @Test func clippedOrUnmeasuredTargetChipIsNotWholeUntilExpanded() {
    let long = target(
      "t1",
      alias: "prod-billing-primary-east.internal.example.com",
      endpoint: "deploy@10.20.30.40:2222")

    // Unmeasured fails closed.
    #expect(!SshTargetDisplay.isWhole(targets: [long], collapseLimit: 6, expanded: false, chipWidths: [:]))

    // Clipped chip (ideal width exceeds shown width) is NOT whole.
    let clipped = ["t1": SshTargetDisplay.ChipWidth(shown: 260, ideal: 420)]
    #expect(SshTargetDisplay.hasClippedChip(targets: [long], chipWidths: clipped))
    #expect(!SshTargetDisplay.isWhole(targets: [long], collapseLimit: 6, expanded: false, chipWidths: clipped))

    // Expanding reveals full wrapped rows and marks it whole.
    #expect(SshTargetDisplay.isWhole(targets: [long], collapseLimit: 6, expanded: true, chipWidths: clipped))

    // Unclipped chip counts as whole.
    let short = target("t2", alias: "web-1", endpoint: "10.0.0.5")
    let fits = ["t2": SshTargetDisplay.ChipWidth(shown: 130, ideal: 130)]
    #expect(!SshTargetDisplay.hasClippedChip(targets: [short], chipWidths: fits))
    #expect(SshTargetDisplay.isWhole(targets: [short], collapseLimit: 6, expanded: false, chipWidths: fits))

    // Exceeding collapseLimit is NOT whole even if visible chips fit.
    let many = (1...7).map { target("t\($0)", alias: "s\($0)", endpoint: "10.0.0.\($0)") }
    let allFit = Dictionary(uniqueKeysWithValues: many.map { ($0.id, SshTargetDisplay.ChipWidth(shown: 90, ideal: 90)) })
    #expect(!SshTargetDisplay.isWhole(targets: many, collapseLimit: 6, expanded: false, chipWidths: allFit))
    #expect(SshTargetDisplay.isWhole(targets: many, collapseLimit: 6, expanded: true, chipWidths: allFit))
  }

  @Test func sshTargetListAndRolloutSurfacesMeasureClippingAndWrapFullTargetDetails() throws {
    let sshCards = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Session/SshSessionCards.swift"),
      encoding: .utf8)
    #expect(sshCards.contains("SshTargetDisplay.isWhole("))
    #expect(sshCards.contains("struct SshTargetExpandedRow: View"))
    #expect(sshCards.contains("SshTargetListView(targets: entry.targets, foldId: \"ssh-rollout-targets:\\(entry.id)\")"))
    #expect(sshCards.contains("if decision == .continue, foldGate.revealIfFolded() { return }"))

    let requestCard = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestCard.swift"),
      encoding: .utf8)
    #expect(requestCard.contains("ssh-targets:\\(e.id):rollout"))
  }
}
