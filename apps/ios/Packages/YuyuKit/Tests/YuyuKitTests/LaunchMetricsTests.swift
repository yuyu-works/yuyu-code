import Foundation
import Testing

@testable import YuyuKit

@Suite("LaunchMetrics")
struct LaunchMetricsTests {
  @Test func statsComputesMedianAndMaxForOddAndEvenCounts() {
    let odd = LaunchBenchSummary.stats([420, 120, 310, 500, 200])
    #expect(odd.medianMs == 310)
    #expect(odd.maxMs == 500)

    let even = LaunchBenchSummary.stats([100, 400, 200, 300])
    #expect(even.medianMs == 250)
    #expect(even.maxMs == 400)
  }

  @Test func sampleClampsReversedStageDeltasToZero() {
    // A fast loopback host can connect before cached rows finish drawing.
    let sample = LaunchSample(
      appInitMs: 40,
      firstFrameMs: 120,
      cachedHomeMs: 180,
      connectedMs: 160,
      freshHomeMs: 240
    )
    #expect(sample.processToFirstFrameMs == 120)
    #expect(sample.firstFrameToCachedHomeMs == 60)
    #expect(sample.cachedHomeToConnectedMs == 0)
    #expect(sample.connectedToFreshHomeMs == 80)
    #expect(sample.processToFreshHomeMs == 240)
  }

  @Test func summarizeAggregatesTenColdLaunchRuns() throws {
    #expect(LaunchBenchSummary.summarize([]) == nil)

    let samples = (1...10).map { run in
      let delta = Double(run * 10)
      return LaunchSample(
        appInitMs: 30 + delta,
        firstFrameMs: 100 + delta,
        cachedHomeMs: 150 + delta,
        connectedMs: 280 + delta,
        freshHomeMs: 400 + delta,
        mainThreadToCachedHomeMs: 60 + delta / 2,
        mainThreadToFreshHomeMs: 110 + delta / 2,
        hosts: 3,
        projects: 6,
        sessions: 350,
        inboxItems: 200
      )
    }

    let summary = try #require(LaunchBenchSummary.summarize(samples))
    #expect(summary.runs == 10)
    #expect(summary.hosts == 3)
    #expect(summary.projects == 6)
    #expect(summary.sessions == 350)
    #expect(summary.inboxItems == 200)
    // Runs 5 and 6 sit at deltas 50 and 60 -> median offset is 55, max offset is 100.
    #expect(summary.milestones.appInit == LaunchStageStats(medianMs: 85, maxMs: 130))
    #expect(summary.milestones.firstFrame == LaunchStageStats(medianMs: 155, maxMs: 200))
    #expect(summary.milestones.cachedHome == LaunchStageStats(medianMs: 205, maxMs: 250))
    #expect(summary.milestones.connected == LaunchStageStats(medianMs: 335, maxMs: 380))
    #expect(summary.milestones.freshHome == LaunchStageStats(medianMs: 455, maxMs: 500))
    #expect(summary.segments.firstFrameToCachedHome == LaunchStageStats(medianMs: 50, maxMs: 50))
    #expect(summary.segments.cachedHomeToConnected == LaunchStageStats(medianMs: 130, maxMs: 130))
    #expect(summary.segments.connectedToFreshHome == LaunchStageStats(medianMs: 120, maxMs: 120))

    let encoded = try JSONEncoder().encode(summary)
    let decoded = try JSONDecoder().decode(LaunchBenchSummary.self, from: encoded)
    #expect(decoded == summary)
  }
}
