import Foundation

/// Summary statistics (median and maximum, in milliseconds) for one cold-launch stage across runs.
public struct LaunchStageStats: Codable, Equatable, Sendable {
  public var medianMs: Double
  public var maxMs: Double

  public init(medianMs: Double, maxMs: Double) {
    self.medianMs = medianMs
    self.maxMs = maxMs
  }
}

/// Measurements captured during a single cold launch of the iOS app.
///
/// The five cumulative milestones are measured from process start (`kp_proc.p_starttime`), and
/// adjacent deltas break down the wall time between consecutive milestones.
public struct LaunchSample: Codable, Equatable, Sendable {
  /// Process start to the end of `YuyuCodeApp.init()`.
  public var appInitMs: Double
  /// Process start to the first rendered frame on screen.
  public var firstFrameMs: Double
  /// Process start to Home displaying cached rows from disk.
  public var cachedHomeMs: Double
  /// Process start to the first host reaching `.connected`.
  public var connectedMs: Double
  /// Process start to Home displaying fresh lists fetched from the connected host(s).
  public var freshHomeMs: Double
  /// Main-thread CPU time (ms) accumulated until cached rows are drawn.
  public var mainThreadToCachedHomeMs: Double
  /// Main-thread CPU time (ms) accumulated until fresh lists are drawn.
  public var mainThreadToFreshHomeMs: Double
  /// Fixture counts exercised by the run.
  public var hosts: Int
  public var projects: Int
  public var sessions: Int
  public var inboxItems: Int

  public init(
    appInitMs: Double,
    firstFrameMs: Double,
    cachedHomeMs: Double,
    connectedMs: Double,
    freshHomeMs: Double,
    mainThreadToCachedHomeMs: Double = 0,
    mainThreadToFreshHomeMs: Double = 0,
    hosts: Int = 0,
    projects: Int = 0,
    sessions: Int = 0,
    inboxItems: Int = 0
  ) {
    self.appInitMs = Self.round(appInitMs)
    self.firstFrameMs = Self.round(firstFrameMs)
    self.cachedHomeMs = Self.round(cachedHomeMs)
    self.connectedMs = Self.round(connectedMs)
    self.freshHomeMs = Self.round(freshHomeMs)
    self.mainThreadToCachedHomeMs = Self.round(mainThreadToCachedHomeMs)
    self.mainThreadToFreshHomeMs = Self.round(mainThreadToFreshHomeMs)
    self.hosts = hosts
    self.projects = projects
    self.sessions = sessions
    self.inboxItems = inboxItems
  }

  /// Elapsed time from process start to first frame.
  public var processToFirstFrameMs: Double { Self.round(max(0, firstFrameMs)) }

  /// Elapsed time from first frame to cached Home rows.
  public var firstFrameToCachedHomeMs: Double { Self.round(max(0, cachedHomeMs - firstFrameMs)) }

  /// Elapsed time from cached Home rows to host connection.
  public var cachedHomeToConnectedMs: Double { Self.round(max(0, connectedMs - cachedHomeMs)) }

  /// Elapsed time from host connection to fresh Home rows.
  public var connectedToFreshHomeMs: Double { Self.round(max(0, freshHomeMs - connectedMs)) }

  /// Total elapsed time from process start to fresh Home rows.
  public var processToFreshHomeMs: Double { Self.round(max(0, freshHomeMs)) }

  static func round(_ value: Double) -> Double {
    (max(0, value) * 10).rounded() / 10
  }
}

/// Aggregated cold-launch benchmark report across N cold starts.
public struct LaunchBenchSummary: Codable, Equatable, Sendable {
  public struct Milestones: Codable, Equatable, Sendable {
    public var appInit: LaunchStageStats
    public var firstFrame: LaunchStageStats
    public var cachedHome: LaunchStageStats
    public var connected: LaunchStageStats
    public var freshHome: LaunchStageStats
  }

  public struct Segments: Codable, Equatable, Sendable {
    public var processToFirstFrame: LaunchStageStats
    public var firstFrameToCachedHome: LaunchStageStats
    public var cachedHomeToConnected: LaunchStageStats
    public var connectedToFreshHome: LaunchStageStats
    public var processToFreshHome: LaunchStageStats
  }

  public var runs: Int
  public var hosts: Int
  public var projects: Int
  public var sessions: Int
  public var inboxItems: Int
  public var milestones: Milestones
  public var segments: Segments
  public var mainThreadToCachedHome: LaunchStageStats
  public var mainThreadToFreshHome: LaunchStageStats
  public var samples: [LaunchSample]

  /// Summarizes a non-empty list of cold-launch samples into median and max per stage.
  public static func summarize(_ samples: [LaunchSample]) -> LaunchBenchSummary? {
    guard let first = samples.first else { return nil }
    return LaunchBenchSummary(
      runs: samples.count,
      hosts: first.hosts,
      projects: first.projects,
      sessions: first.sessions,
      inboxItems: first.inboxItems,
      milestones: Milestones(
        appInit: stats(samples.map(\.appInitMs)),
        firstFrame: stats(samples.map(\.firstFrameMs)),
        cachedHome: stats(samples.map(\.cachedHomeMs)),
        connected: stats(samples.map(\.connectedMs)),
        freshHome: stats(samples.map(\.freshHomeMs))
      ),
      segments: Segments(
        processToFirstFrame: stats(samples.map(\.processToFirstFrameMs)),
        firstFrameToCachedHome: stats(samples.map(\.firstFrameToCachedHomeMs)),
        cachedHomeToConnected: stats(samples.map(\.cachedHomeToConnectedMs)),
        connectedToFreshHome: stats(samples.map(\.connectedToFreshHomeMs)),
        processToFreshHome: stats(samples.map(\.processToFreshHomeMs))
      ),
      mainThreadToCachedHome: stats(samples.map(\.mainThreadToCachedHomeMs)),
      mainThreadToFreshHome: stats(samples.map(\.mainThreadToFreshHomeMs)),
      samples: samples
    )
  }

  /// Computes median and maximum for a non-empty slice of millisecond measurements.
  public static func stats(_ values: [Double]) -> LaunchStageStats {
    precondition(!values.isEmpty, "LaunchStageStats requires at least one value")
    let sorted = values.sorted()
    let mid = sorted.count / 2
    let median: Double =
      if sorted.count.isMultiple(of: 2) {
        (sorted[mid - 1] + sorted[mid]) / 2
      } else {
        sorted[mid]
      }
    return LaunchStageStats(
      medianMs: LaunchSample.round(median),
      maxMs: LaunchSample.round(sorted[sorted.count - 1])
    )
  }
}
