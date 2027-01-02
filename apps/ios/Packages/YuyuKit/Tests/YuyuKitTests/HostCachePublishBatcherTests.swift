import Foundation
import Testing

@testable import YuyuKit

@Suite("HostCachePublishBatcher")
struct HostCachePublishBatcherTests {
  @Test func coalescesNestedMutationsIntoSinglePublish() {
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
}
