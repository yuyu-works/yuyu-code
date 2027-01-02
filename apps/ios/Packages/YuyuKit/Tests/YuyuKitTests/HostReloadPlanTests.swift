import Foundation
import Testing

@testable import YuyuKit

@Suite("HostReloadPlan")
struct HostReloadPlanTests {
  @Test func classifiesHomeCriticalVsSecondaryMethods() {
    let expectedHomeCritical: Set<HostReloadMethod> = [
      .sessionsList, .projectsList, .agentsList, .agentsOptions,
      .tasksList, .botsList, .noProject, .botGroups,
    ]
    let expectedSecondary: Set<HostReloadMethod> = [
      .agentInboxList, .settingsGet, .botTargets, .providersList,
      .agentProvidersListAll, .remoteStatus, .remoteDesktopStatus,
    ]

    #expect(HostReloadPlan.homeCriticalMethods == expectedHomeCritical)
    #expect(HostReloadPlan.backgroundSecondaryMethods == expectedSecondary)
    #expect(HostReloadPlan.homeCriticalMethods.isDisjoint(with: HostReloadPlan.backgroundSecondaryMethods))
    #expect(
      HostReloadPlan.homeCriticalMethods.union(HostReloadPlan.backgroundSecondaryMethods)
        == Set(HostReloadMethod.allCases))

    // Inbox (200 items) and settings/providers/remote status must never block fresh Home lists.
    #expect(!HostReloadPlan.blocksHomeFreshness(.agentInboxList))
    #expect(!HostReloadPlan.blocksHomeFreshness(.settingsGet))
    #expect(!HostReloadPlan.blocksHomeFreshness(.remoteDesktopStatus))
    #expect(HostReloadPlan.blocksHomeFreshness(.sessionsList))
    #expect(HostReloadPlan.blocksHomeFreshness(.projectsList))
    #expect(HostReloadPlan.blocksHomeFreshness(.botsList))
  }

  @Test func publishBatcherCoalescesNestedMutationsIntoSinglePublish() {
    var batcher = HostCachePublishBatcher()
    var publishCount = 0

    // Outside a batch, each mutation publishes immediately.
    if batcher.markDirty() { publishCount += 1 }
    #expect(publishCount == 1)

    // Inside nested batches, multiple mutations coalesce into one publish at outermost end.
    batcher.begin()
    #expect(batcher.isBatching)
    if batcher.markDirty() { publishCount += 1 }
    batcher.begin()
    if batcher.markDirty() { publishCount += 1 }
    if batcher.markDirty() { publishCount += 1 }
    let innerEnded = batcher.end()
    #expect(!innerEnded)
    #expect(batcher.isBatching)
    #expect(publishCount == 1)
    if batcher.end() { publishCount += 1 }
    #expect(!batcher.isBatching)
    #expect(publishCount == 2)

    // An empty batch triggers no publish.
    batcher.begin()
    let emptyEnded = batcher.end()
    #expect(!emptyEnded)
    #expect(publishCount == 2)
  }

  @Test func generationGateRejectsStaleOrDisconnectedSecondaryReplies() {
    var gate = HostReloadGenerationGate()
    #expect(!gate.accepts(generation: 1))

    gate.begin(generation: 1)
    #expect(gate.accepts(generation: 1))
    #expect(!gate.accepts(generation: 2))

    // A newer reload invalidates generation 1 secondary tasks.
    gate.begin(generation: 2)
    #expect(!gate.accepts(generation: 1))
    #expect(gate.accepts(generation: 2))

    // Disconnecting invalidates all in-flight secondary tasks.
    gate.disconnected()
    #expect(!gate.accepts(generation: 2))
    #expect(!gate.isConnected)
  }
}
