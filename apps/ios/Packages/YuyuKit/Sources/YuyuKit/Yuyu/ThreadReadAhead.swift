import Foundation
import os

/// What `ThreadReadAhead` goes by, which it looks at again each time `update()` says that some of
/// it changed.
@MainActor
public protocol ThreadReadAheadSource: AnyObject {
  /// The host's sessions as it lists them.
  var summaries: [String: SessionSummary] { get }
  /// Whether the app is in front.
  var isInFront: Bool { get }
  /// Whether the user waits for the answer to something they did.
  var isAwaited: Bool { get }
  /// The network this device is on; nil until the system says.
  var network: ThreadReadAhead.Network? { get }
  /// Whether the session's thread here follows the host, so that it is current and saves itself.
  func follows(_ sessionId: String) -> Bool
  /// The session's saved thread is now newer than one left in memory.
  func didReadAhead(_ sessionId: String)
}

/// Reads the sessions the user is likely to open next before they are opened, and saves each where
/// an open one saves itself, so that a tap draws it at once instead of after a round trip.
///
/// It only gets what is left of the connection: it reads one session at a time, while the app is in
/// front and the user waits for nothing. What the user asks for takes back the read under way, and a
/// read that takes long shows a slow line, which is then left alone for a while. Reading a session
/// this way starts no agent, and leaves the session unread and unwatched on its computer.
@MainActor
public final class ThreadReadAhead {
  public struct Limits: Sendable {
    /// How many sessions it keeps ready, the likeliest first.
    public var sessions = 30
    /// As many on a network that costs.
    public var sessionsWhenExpensive = 10
    /// How long the user must have waited for nothing before it reads, and how long it gathers
    /// changes before it looks at them.
    public var idle = Duration.seconds(2)
    /// How long a read may take, since what the user asks for next may have to wait for its end.
    public var patience = Duration.seconds(3)
    /// How long it leaves a line alone where one took longer, unless the network changes.
    public var rest = Duration.seconds(600)

    public init() {}
  }

  public struct Network: Equatable, Sendable {
    /// Cellular or a personal hotspot.
    public var isExpensive: Bool
    /// The user turned on Low Data Mode for it.
    public var isConstrained: Bool

    public init(isExpensive: Bool = false, isConstrained: Bool = false) {
      self.isExpensive = isExpensive
      self.isConstrained = isConstrained
    }
  }

  /// What tells a session's states apart in its host's list.
  private struct Listed: Equatable {
    var updatedAt: Double
    var waits: Bool

    init(_ summary: SessionSummary) {
      updatedAt = summary.updatedAt
      waits = summary.waits
    }
  }

  private enum Outcome: Sendable {
    case read(SessionSnapshot)
    case late
    case failed(any Error)
  }

  private let hostId: String
  private let cache: DeviceCache
  private let limits: Limits
  private let clock: any Clock<Duration>
  private let read: @Sendable (String) async throws -> SessionSnapshot
  private weak var source: (any ThreadReadAheadSource)?

  /// The lists are the host's own, from this connection.
  private var isSynced = false
  /// How often everything saved had been removed when the connection was made.
  private var clearings = 0
  /// How many sessions it may keep ready as things are; zero while it may not read.
  private var allowed = 0
  private var reading: Task<Void, Never>?
  /// Something changed since it last looked for a session to read.
  private var isDue = false
  /// Leaves a slow line alone while it runs.
  private var resting: Task<Void, Never>?
  /// The sessions that began to wait for the user since they were read. A host does not move their
  /// time for that, nor for a second question after the first was answered.
  private var asked: Set<String> = []
  /// The sessions that were current here at some time on this connection, so that one at work is
  /// read again only once it stops or asks.
  private var caughtUp: Set<String> = []
  /// The sessions the host did not read out, or of which nothing could be saved, as they were
  /// listed then: read again once that changes, or on the next connection.
  private var refused: [String: Listed] = [:]
  /// The sessions that took too long on this network, tried again after all others.
  private var late: Set<String> = []

  /// `read` asks the host for `sessions.snapshot`, beside what the user waits for.
  public init(
    of hostId: String, into cache: DeviceCache, for source: any ThreadReadAheadSource, limits: Limits = Limits(),
    clock: any Clock<Duration> = ContinuousClock(), read: @escaping @Sendable (String) async throws -> SessionSnapshot
  ) {
    self.hostId = hostId
    self.cache = cache
    self.source = source
    self.limits = limits
    self.clock = clock
    self.read = read
  }

  // MARK: What happens to the host

  /// The host is on a new connection, whose lists are still to come.
  public func connected() {
    isSynced = false
    clearings = cache.clearings
    caughtUp = []
    refused = [:]
    update()
  }

  /// The lists are the host's own, on a new connection or the same as before.
  public func synced() {
    isSynced = true
    tidy()
    update()
  }

  public func disconnected() {
    isSynced = false
    update()
  }

  /// The network changed, so nothing says any more that the line is slow.
  public func networkChanged() {
    resting?.cancel()
    resting = nil
    late = []
    update()
  }

  /// A listed session changed. `update()` still has to be called once all that did were named.
  public func changed(from old: SessionSummary, to new: SessionSummary) {
    // One that is open saves its question itself.
    if new.waits, !old.waits, source?.follows(new.id) == false { asked.insert(new.id) }
  }

  /// Ends it, as when the host is removed.
  public func stop() {
    source = nil
    resting?.cancel()
    update()
  }

  /// Deletes the saved threads of the sessions that are archived. One that is just being read may
  /// have none yet, so `readAhead` looks again once it is saved.
  public func tidy() {
    Task {
      guard let notes = await cache.notes(on: hostId), let sessions = source?.summaries else { return }
      cache.remove(notes.keys.filter { HomeTreeBuilder.isArchived($0, summaries: sessions) }, on: hostId)
    }
  }

  // MARK: Reading

  /// Something it goes by changed: starts to read, goes on, or stops and takes back what it asked
  /// for.
  public func update() {
    let allowed = allowance
    if allowed != self.allowed {
      self.allowed = allowed
      reading?.cancel()
      reading = nil
    }
    guard allowed > 0 else { return }
    isDue = true
    guard reading == nil else { return }
    reading = Task { [weak self] in
      await self?.readDue()
      if !Task.isCancelled { self?.reading = nil }
    }
  }

  /// Whether it reads, or is about to once the user has waited for nothing for a while, for tests.
  var isReading: Bool { reading != nil }

  /// Returns once nothing is left to read or it had to stop, for tests.
  func finishReading() async { await reading?.value }

  private var allowance: Int {
    // What the user cleared stays away until the next connection.
    guard isSynced, resting == nil, cache.clearings == clearings, let source, source.isInFront, !source.isAwaited,
      let network = source.network, !network.isConstrained
    else { return 0 }
    return network.isExpensive ? limits.sessionsWhenExpensive : limits.sessions
  }

  private func readDue() async {
    while isDue {
      isDue = false
      guard (try? await clock.sleep(for: limits.idle)) != nil else { return }
      while let next = await next() {
        guard await readAhead(next) else { return }
      }
      guard !Task.isCancelled else { return }
    }
  }

  /// The likeliest session whose thread is not here as its host has it.
  private func next() async -> SessionSummary? {
    guard let sessions = source?.summaries else { return nil }
    let likely = await Self.likely(sessions, limit: limits.sessions)
    let notes = await cache.notes(on: hostId)
    // Cleared meanwhile, which nothing else tells.
    guard !Task.isCancelled, allowance == allowed, let notes, let source else { return nil }
    cache.expect(likely.map(\.id), on: hostId)
    let behind = likely.prefix(allowed).filter { !source.follows($0.id) && isBehind($0, notes[$0.id]) }
    return behind.first { !late.contains($0.id) } ?? behind.first
  }

  private func isBehind(_ summary: SessionSummary, _ note: CachedThreadNote?) -> Bool {
    if refused[summary.id] == Listed(summary) { return false }
    guard let note else { return true }
    if note.isCurrent(with: summary), !asked.contains(summary.id) {
      caughtUp.insert(summary.id)
      return false
    }
    // One at work changes all the time.
    return summary.waits || !summary.status.isRunning || !caughtUp.contains(summary.id)
  }

  /// Reads one session and saves it. False when it is not the time for another.
  private func readAhead(_ summary: SessionSummary) async -> Bool {
    let id = summary.id
    let place = cache.reading(id, on: hostId)
    let hadAsked = asked.remove(id) != nil
    switch await Self.outcome(of: read, id, within: limits.patience, by: clock) {
    case .read(let snapshot):
      let thread = try? await ThreadState.reading(snapshot)
      // Ended meanwhile, as when all that was saved of the host is deleted with its server.
      guard let source else { return false }
      let isKept = if let thread { await cache.save(thread, read: place, listed: summary) } else { false }
      if HomeTreeBuilder.isArchived(id, summaries: source.summaries) {
        // Archived meanwhile, maybe only as it was being written. It is not refused either, since
        // the host moves no time when it restores it.
        cache.remove([id], on: hostId)
      } else if isKept {
        caughtUp.insert(id)
        source.didReadAhead(id)
      } else {
        refused[id] = Listed(summary)
      }
      return !Task.isCancelled
    case .late:
      if hadAsked { asked.insert(id) }
      if !Task.isCancelled {
        late.insert(id)
        rest()
      }
      return false
    case .failed(let error):
      if hadAsked { asked.insert(id) }
      let isAway = ["offline", "host_restarted"].contains((error as? HostRequestError)?.code)
      guard !Task.isCancelled, !isAway else { return false }
      refused[id] = Listed(summary)
      return true
    }
  }

  private func rest() {
    Logger.cache.notice("Reading a session ahead took too long; the line is left alone for a while")
    resting = Task { [weak self, clock, limits] in
      guard (try? await clock.sleep(for: limits.rest)) != nil, !Task.isCancelled else { return }
      self?.resting = nil
      self?.update()
    }
    update()
  }

  @concurrent
  private static func outcome(
    of read: @escaping @Sendable (String) async throws -> SessionSnapshot, _ id: String, within patience: Duration,
    by clock: any Clock<Duration>
  ) async -> Outcome {
    await withTaskGroup(of: Outcome?.self) { group in
      group.addTask {
        do { return .read(try await read(id)) } catch { return .failed(error) }
      }
      group.addTask { (try? await clock.sleep(for: patience)) == nil ? nil : .late }
      defer { group.cancelAll() }
      for await outcome in group { if let outcome { return outcome } }
      return .failed(CancellationError())
    }
  }

  // MARK: Which sessions

  /// The sessions worth having ready, the likeliest to be opened first: those that wait for the
  /// user, those at work, those that ended and were not seen yet, each Bot's main conversation, and
  /// then the ones that changed last.
  @concurrent
  static func likely(_ sessions: [String: SessionSummary], limit: Int) async -> [SessionSummary] {
    var latestOfBots: [String: SessionSummary] = [:]
    let candidates = sessions.values.filter { summary in
      // The app shows one of a kind it does not know nowhere.
      guard summary.prepared == nil, summary.origin != .subagent, summary.origin != .unknown,
        !HomeTreeBuilder.isArchived(summary.id, summaries: sessions)
      else { return false }
      if summary.isBotMain, let botId = summary.bot?.botId,
        latestOfBots[botId].map({ $0.updatedAt < summary.updatedAt }) ?? true
      {
        latestOfBots[botId] = summary
      }
      return true
    }
    func rank(_ summary: SessionSummary) -> Int {
      if summary.waits { return 0 }
      if summary.status.isRunning { return 1 }
      if summary.attention == .unread || summary.attention == .error { return 2 }
      if summary.isBotMain, latestOfBots[summary.bot?.botId ?? ""]?.id == summary.id { return 3 }
      return 4
    }
    let ranked = candidates.map { (id: $0.id, rank: rank($0), updatedAt: $0.updatedAt) }
      .sorted { ($0.rank, $1.updatedAt, $0.id) < ($1.rank, $0.updatedAt, $1.id) }
    return ranked.prefix(limit).compactMap { sessions[$0.id] }
  }
}
