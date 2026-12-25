import Foundation

/// A way to a computer for its desktop, the better ones first.
enum RDViewerWay: String, CaseIterable, Sendable {
  /// The computer's own addresses.
  case direct
  /// Peer to peer, through the routers of both.
  case punch = "p2p"
  /// The user's own relay, or a paid official one.
  case relay
  /// A sponsor's node marked for Remote Desktop.
  case node
}

/// Which ways to a computer are tried when, and which one its desktop takes, by the rules and the
/// times of the desktop app's own viewer (`src/remote-host/rd-viewer-race.ts`). It touches no
/// network and reads no clock: times count from the start of the race.
struct RDViewerRace: Sendable {
  /// So a computer next door is reached without a punch, and without a relay hearing of it.
  static let headStart: Duration = .milliseconds(300)
  /// How long the computer's own addresses are waited for once another way is through.
  static let directFirst: Duration = .milliseconds(1500)
  /// How long a punch has before the desktop goes through a relay instead.
  static let punchFirst: Duration = .seconds(3)
  /// How soon a failed punch is tried again while somebody is asked about a node.
  static let punchAgain: Duration = .seconds(10)
  /// How soon a node is tried again when the line to it broke, twice as long each time, and until
  /// how long after the start.
  static let nodeAgain: Duration = .seconds(1)
  static let nodeAgainUntil: Duration = .seconds(20)

  /// What is to be done by now.
  struct Step: Equatable {
    /// The ways to start, a second time as well.
    var start: [RDViewerWay] = []
    /// The way the desktop takes: the best one through, unless a better one may still come.
    var use: RDViewerWay?
    /// No way is left.
    var isOver = false
    /// When to look again though nothing happened until then.
    var again: Duration?
  }

  private struct Attempt {
    enum State: Equatable { case trying, through, failed(broke: Bool) }

    var state = State.trying
    /// When it started, or since it settled when it did.
    var since: Duration
    var tries = 1
  }

  /// Set while somebody is asked about a node.
  var isAsking = false
  /// Whether the desktop may go through a relay by now, once one is through. Nobody is asked about
  /// a node before.
  private(set) var isRelaysTurn = false

  private let ways: Set<RDViewerWay>
  private let last: RDViewerWay?
  private let first: RDViewerWay?
  private let punchFailed: Bool
  private var attempts: [RDViewerWay: Attempt] = [:]

  /// `last` carried the desktop before. It starts before the others, and is taken as soon as it is
  /// through. `isRelayed` says that the computer's own addresses did not do for its session either,
  /// `punchFailed` that the last punch to it came to nothing in this network.
  init(ways: Set<RDViewerWay>, last: RDViewerWay? = nil, isRelayed: Bool, punchFailed: Bool) {
    self.ways = ways
    self.last = last
    self.punchFailed = punchFailed
    let first = last ?? .direct
    self.first = ways.contains(first) && !(first == .direct && isRelayed) ? first : nil
  }

  /// How often `way` was started.
  func tries(of way: RDViewerWay) -> Int { attempts[way]?.tries ?? 0 }

  /// Whether a punch had its time and is still not through.
  func isPunchLate(at now: Duration) -> Bool {
    guard let punch = attempts[.punch], punch.state == .trying else { return false }
    return now >= punch.since + Self.punchFirst
  }

  mutating func gotThrough(_ way: RDViewerWay, at now: Duration) { settle(way, .through, at: now) }

  /// `broke` says that its line went, before it was through or since, rather than that somebody
  /// turned it away.
  mutating func failed(_ way: RDViewerWay, broke: Bool = false, at now: Duration) {
    settle(way, .failed(broke: broke), at: now)
  }

  mutating func step(at now: Duration) -> Step {
    var step = Step(start: due(at: now))
    for way in step.start { attempts[way] = Attempt(since: now, tries: tries(of: way) + 1) }
    let isDirectFirst = first == .direct && isTrying(.direct, for: Self.directFirst, at: now)
    if attempts[.direct]?.state == .through {
      step.use = .direct
    } else if !isDirectFirst {
      step.use = next(at: now)
    }
    guard step.use == nil else { return step }
    step.isOver = ways.allSatisfy { isOver($0) && again($0) == nil }
    step.again = deadlines.filter { $0 > now }.min()
    return step
  }

  /// The best way after the computer's own addresses.
  private mutating func next(at now: Duration) -> RDViewerWay? {
    if attempts[.punch]?.state == .through { return .punch }
    let isPunchFirst =
      attempts[.punch] == nil ? ways.contains(.punch) : !punchFailed && isTrying(.punch, for: Self.punchFirst, at: now)
    if !isPunchFirst, isOver(.relay), ways.isSubset(of: attempts.keys) { isRelaysTurn = true }
    return [.relay, .node].first { attempts[$0]?.state == .through && (!isPunchFirst || $0 == last) }
  }

  private func due(at now: Duration) -> [RDViewerWay] {
    let isAlone = first.map { attempts[$0] == nil || isAhead($0, at: now) } ?? false
    return RDViewerWay.allCases.filter { way in
      guard ways.contains(way) else { return false }
      if attempts[way] == nil { return !isAlone || way == first }
      return again(way).map { $0 <= now } ?? false
    }
  }

  /// Whether the others leave the first way alone.
  private func isAhead(_ way: RDViewerWay, at now: Duration) -> Bool {
    attempts[way]?.state == .through || isTrying(way, for: Self.headStart, at: now)
  }

  private func isTrying(_ way: RDViewerWay, for time: Duration, at now: Duration) -> Bool {
    guard let attempt = attempts[way], attempt.state == .trying else { return false }
    return now < attempt.since + time
  }

  /// Whether it came to nothing, as a way that is not there did from the start.
  private func isOver(_ way: RDViewerWay) -> Bool {
    guard let attempt = attempts[way] else { return !ways.contains(way) }
    if case .failed = attempt.state { return true }
    return false
  }

  /// When a way that failed is tried again, or nil when it is not.
  private func again(_ way: RDViewerWay) -> Duration? {
    guard let attempt = attempts[way], case .failed(let broke) = attempt.state else { return nil }
    switch way {
    case .punch where isAsking: return attempt.since + Self.punchAgain
    case .node where broke && attempt.since < Self.nodeAgainUntil:
      return attempt.since + Self.nodeAgain * (1 << (attempt.tries - 1))
    default: return nil
    }
  }

  private var deadlines: [Duration] {
    RDViewerWay.allCases.flatMap { way -> [Duration] in
      guard let attempt = attempts[way] else { return [] }
      guard attempt.state == .trying else { return again(way).map { [$0] } ?? [] }
      var times = way == first ? [Self.headStart] : []
      if way == .direct, way == first { times.append(Self.directFirst) }
      if way == .punch { times.append(Self.punchFirst) }
      return times.map { attempt.since + $0 }
    }
  }

  private mutating func settle(_ way: RDViewerWay, _ state: Attempt.State, at now: Duration) {
    attempts[way]?.state = state
    attempts[way]?.since = now
  }
}
