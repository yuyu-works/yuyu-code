import Foundation
import Observation

/// Counts what may have changed the requests a host's sessions wait with. A session's `updatedAt`
/// does not say: the host leaves it alone when a request is withdrawn, replaced or answered on
/// another device.
public struct RequestRounds: Equatable, Sendable {
  private var all = 0
  private var sessions: [String: Int] = [:]

  public init() {}

  /// The requests of `sessionId`, or of every session, may be others now.
  public mutating func next(_ sessionId: String? = nil) {
    if let sessionId { sessions[sessionId, default: 0] += 1 } else { all += 1 }
  }

  /// What a session's requests are read at: they are read again once this is another.
  public func key(_ sessionId: String, changedAt: Double, connected: Bool) -> String {
    "\(changedAt)/\(connected)/\(all).\(sessions[sessionId] ?? 0)"
  }
}

/// Selects the waiting sessions whose request details are read for widgets and the Live Activity.
/// Keeps the focused session first, then orders waiting sessions newest-first across connected
/// hosts by clock-adjusted time, and finally fills remaining slots from fallback candidates.
/// Disconnected hosts take no slots.
public enum AskSourcePicker {
  public struct Candidate<Ref: Hashable & Sendable>: Sendable {
    public let ref: Ref
    public let hostId: String
    public let sessionId: String
    /// Raw host timestamp used as the cache key in `RequestReader`.
    public let changedAt: Double
    /// Clock-adjusted timestamp used only for cross-host ordering.
    public let sortAt: Double
    public let connected: Bool

    public init(
      ref: Ref, hostId: String, sessionId: String, changedAt: Double, sortAt: Double, connected: Bool
    ) {
      self.ref = ref
      self.hostId = hostId
      self.sessionId = sessionId
      self.changedAt = changedAt
      self.sortAt = sortAt
      self.connected = connected
    }
  }

  public static func pick<Ref: Hashable & Sendable>(
    focused: Candidate<Ref>?,
    waiting: [Candidate<Ref>],
    fallback: [Candidate<Ref>] = [],
    limit: Int = 12
  ) -> [Candidate<Ref>] {
    guard limit > 0 else { return [] }
    var picked: [Candidate<Ref>] = []
    var seen: Set<Ref> = []

    func append(_ candidate: Candidate<Ref>) {
      guard candidate.connected, picked.count < limit, seen.insert(candidate.ref).inserted else { return }
      picked.append(candidate)
    }

    if let focused { append(focused) }
    let sortedWaiting = waiting.filter(\.connected).sorted { lhs, rhs in
      if lhs.sortAt != rhs.sortAt { return lhs.sortAt > rhs.sortAt }
      if lhs.hostId != rhs.hostId { return lhs.hostId < rhs.hostId }
      return lhs.sessionId < rhs.sessionId
    }
    for candidate in sortedWaiting {
      append(candidate)
      if picked.count >= limit { return picked }
    }
    for candidate in fallback {
      append(candidate)
      if picked.count >= limit { break }
    }
    return picked
  }
}

/// Reads the requests of the sessions that wait, each again only once its key is another, and
/// keeps an answer given meanwhile from being undone by a read that began before it.
@MainActor @Observable
public final class RequestReader<Place: Hashable & Sendable, Read: Sendable> {
  public struct Source: Sendable {
    public var place: Place
    public var key: String
    public var connected: Bool

    public init(place: Place, key: String, connected: Bool) {
      self.place = place
      self.key = key
      self.connected = connected
    }
  }

  public enum Outcome: Sendable {
    case read(Read)
    /// The session no longer waits, or its host is not connected.
    case nothing
    /// The host did not answer; what is shown is still the latest known.
    case failed
  }

  private enum Round: Equatable {
    case current(String)
    case answered(String)
    case reading(key: String, batch: Int, keeping: Bool)
    case offline(String)
    case failed

    var keepsAnswers: Bool {
      switch self {
      case .current: true
      case .reading(_, _, let keeping): keeping
      case .failed, .offline, .answered: false
      }
    }
  }

  private var rounds: [Place: Round] = [:]
  @ObservationIgnored private var batch = 0
  @ObservationIgnored private var waiters: [Place: [CheckedContinuation<Bool, Never>]] = [:]
  private let atOnce: Int

  public init(atOnce: Int = 4) { self.atOnce = atOnce }

  /// Keep showing the previous buttons during a refresh. This never authorizes a tap.
  public func keepsAnswers(_ place: Place) -> Bool { rounds[place]?.keepsAnswers == true }

  public func isCurrent(_ place: Place, key: String) -> Bool { rounds[place] == .current(key) }

  /// Join the read for this session only, including when it is queued behind other sessions.
  /// A replacement, cancellation or failure must not carry the tap to another round.
  public func waitUntilCurrent(_ place: Place, key: String) async -> Bool {
    if case .reading(let reading, _, _) = rounds[place], reading == key {
      let succeeded = await withCheckedContinuation { waiters[place, default: []].append($0) }
      guard succeeded else { return false }
    }
    return !Task.isCancelled && isCurrent(place, key: key)
  }

  private func finish(_ place: Place, _ round: Round?) {
    rounds[place] = round
    let succeeded: Bool
    if case .current = round { succeeded = true } else { succeeded = false }
    for waiter in waiters.removeValue(forKey: place) ?? [] { waiter.resume(returning: succeeded) }
  }

  /// Ignore a response that started before a local answer.
  public func answered(_ place: Place) {
    switch rounds[place] {
    case .current(let key): finish(place, .answered(key))
    case .reading: finish(place, .failed)
    default: break
    }
  }

  /// Reads the sessions whose key changed, a few at a time, and lets go of those not in `sources`.
  /// `read` returns nil when the host did not answer.
  public func refresh(
    _ sources: [Source], read: @escaping @MainActor @Sendable (Place) async -> Read?,
    take: (Place, Outcome) -> Void
  ) async {
    guard !Task.isCancelled else { return }
    let waiting = Set(sources.map(\.place))
    for place in rounds.keys where !waiting.contains(place) {
      finish(place, nil)
      take(place, .nothing)
    }
    batch += 1
    let ticket = batch
    var seen: Set<Place> = []
    var changed: [Source] = []
    for source in sources where seen.insert(source.place).inserted {
      let place = source.place
      if !source.connected {
        if rounds[place] != .offline(source.key) {
          finish(place, .offline(source.key))
          take(place, .nothing)
        }
      } else if !isCurrent(place, key: source.key), rounds[place] != .answered(source.key) {
        let next = Round.reading(key: source.key, batch: ticket, keeping: keepsAnswers(place))
        if case .reading(let key, _, _) = rounds[place], key == source.key {
          // Other pages can refresh the same session. Keep its taps with the newest read.
          rounds[place] = next
        } else {
          finish(place, next)
        }
        changed.append(source)
      }
    }

    @MainActor func stillReading(_ place: Place) -> Bool {
      guard case .reading(_, let current, _) = rounds[place] else { return false }
      return current == ticket
    }
    defer {
      // A cancelled group may never start the reads at the back of the queue.
      for source in changed where stillReading(source.place) { finish(source.place, .failed) }
    }
    var pending = changed.makeIterator()
    await withTaskGroup(of: (source: Source, read: Read?).self) { group in
      @MainActor func readNext() {
        while !Task.isCancelled, let source = pending.next() {
          guard stillReading(source.place) else { continue }
          group.addTask { (source, await read(source.place)) }
          break
        }
      }
      for _ in 0..<atOnce { readNext() }
      for await done in group {
        let place = done.source.place
        if stillReading(place), !Task.isCancelled {
          if let read = done.read {
            take(place, .read(read))
            finish(place, .current(done.source.key))
          } else {
            take(place, .failed)
            finish(place, .failed)
          }
        }
        readNext()
      }
    }
  }
}
