import Testing

@testable import YuyuKit

struct UsageReadingTests {
  private func status(_ bytes: Int, syncedAt: Double? = nil) -> UsageStatus {
    let log = UsageLogStatus(
      agentId: "codex", locations: [], found: true, rows: 1, first: 1, last: 1, syncedAt: syncedAt, error: nil)
    return UsageStatus(
      fromComputer: true, scanning: ScanProgress(files: 9, bytes: bytes, doneFiles: 1, doneBytes: 1),
      recordSince: nil, logs: [log], unavailable: false)
  }

  @Test func smallReadAfterRestart() {
    let never = UsagePageMerge.neverCounted(first: 1, plain: true, focused: false)
    #expect(status(49_999_999).importing(neverCounted: never) == nil)
  }

  @Test func thresholdIncludesFiftyMB() {
    let read = status(50_000_000, syncedAt: 1)
    #expect(read.importing(neverCounted: false) == read.scanning)
  }

  @Test func firstReadNeedsPositiveBytes() {
    let never = UsagePageMerge.neverCounted(first: nil, plain: true, focused: false)
    #expect(status(1, syncedAt: 1).importing(neverCounted: never) != nil)
    #expect(status(0).importing(neverCounted: never) == nil)
  }

  @Test func pendingOrFilteredFiguresDoNotImplyFirstRead() {
    let pending = UsagePageMerge.neverCounted(first: nil, plain: nil, focused: false)
    #expect(status(1).importing(neverCounted: pending) == nil)
    #expect(status(50_000_000).importing(neverCounted: pending) != nil)
    #expect(!UsagePageMerge.neverCounted(first: nil, plain: false, focused: false))
    #expect(!UsagePageMerge.neverCounted(first: nil, plain: true, focused: true))
  }

  @Test func largestActiveReadWins() {
    let hosts = ["a", "b", "c"].map { UsageHostSlot(id: $0, isConnected: true) }
    let statuses = ["a": status(1), "b": status(310_000_000), "c": status(50_000_000), "outside": status(400_000_000)]
    let merged = UsagePageMerge.merge(hosts: hosts, pages: [:], statuses: statuses, latest: nil)
    #expect(merged.status?.scanning == statuses["b"]?.scanning)
  }
}
