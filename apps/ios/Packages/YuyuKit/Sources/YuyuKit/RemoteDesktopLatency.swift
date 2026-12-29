/// Judges by the heartbeats of a remote desktop how long its computer takes to answer, and whether
/// the network does poorly. Every time is in milliseconds of one clock that only goes forward.
public struct RemoteDesktopLatency: Sendable {
  /// The network does poorly once the smoothed delay was above this `slowAnswers` times in a row.
  static let slowMs = 200.0
  static let slowAnswers = 3
  /// So it does once a single heartbeat has been out for this long.
  static let silentMs: Int64 = 4000
  /// It does well again only after nothing was slow for this long.
  static let calmMs: Int64 = 5000
  /// A fallback stats reading without binary heartbeats expires once nothing arrives for this long.
  static let statsStaleMs: Int64 = 5000

  /// The delay smoothed over the heartbeats that came back; nil until the first one has.
  public private(set) var smoothedMs: Double?
  /// Fallback RTT from `session.stats` on legacy RPC streams, cleared once silent past `statsStaleMs`.
  public private(set) var statsRttMs: Double?
  public private(set) var isPoor = false

  /// When each heartbeat that is still out was sent.
  private var out: [Int: Int64] = [:]
  /// How long the first of them has been out.
  private var waitedMs: Int64 = 0
  private var slowInARow = 0
  /// Since when nothing is slow.
  private var calmSince: Int64?
  /// Last monotonic timestamp when fallback stats or a video frame arrived.
  private var statsUpdatedAtMs: Int64?

  public init() {}

  /// The delay to show, which grows while a heartbeat is out for longer than the others were.
  public var shownMs: Double? { smoothedMs.map { max($0, Double(waitedMs)) } }

  public mutating func sent(_ id: Int, atMs now: Int64) {
    out[id] = now
    look(atMs: now)
  }

  /// Heartbeats are answered in order, so those sent before this one are not waited for any more.
  public mutating func answered(_ id: Int, atMs now: Int64) {
    guard let sentAt = out[id] else { return }
    out = out.filter { $0.key > id }
    let delay = Double(max(0, now - sentAt))
    let smoothed = smoothedMs.map { $0 * 0.7 + delay * 0.3 } ?? delay
    smoothedMs = smoothed
    slowInARow = smoothed > Self.slowMs ? slowInARow + 1 : 0
    look(atMs: now)
  }

  /// Records a fallback `session.stats` RTT reading for streams without binary heartbeats.
  public mutating func noteStats(rttMs: Double, atMs now: Int64) {
    guard rttMs.isFinite, rttMs > 0 else {
      statsRttMs = nil
      statsUpdatedAtMs = nil
      return
    }
    statsRttMs = rttMs
    statsUpdatedAtMs = now
  }

  /// Refreshes the freshness deadline of a fallback `session.stats` RTT when a video frame arrives.
  public mutating func noteActivity(atMs now: Int64) {
    if statsRttMs != nil {
      statsUpdatedAtMs = now
    }
  }

  /// Judges anew as time goes by, which it does without an answer too.
  public mutating func look(atMs now: Int64) {
    if let updated = statsUpdatedAtMs, now - updated >= Self.statsStaleMs {
      statsRttMs = nil
      statsUpdatedAtMs = nil
    }
    // An older computer answers no heartbeat at all, which says nothing about the network.
    guard smoothedMs != nil else { return }
    waitedMs = out.values.min().map { now - $0 } ?? 0
    if let shownMs, shownMs > Self.slowMs {
      calmSince = nil
      if slowInARow >= Self.slowAnswers || waitedMs >= Self.silentMs { isPoor = true }
    } else {
      let since = calmSince ?? now
      calmSince = since
      if now - since >= Self.calmMs { isPoor = false }
    }
  }
}
