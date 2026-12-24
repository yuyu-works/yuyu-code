import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A clock that moves only when told.
private final class HandClock: Clock, Sendable {
  struct Instant: InstantProtocol {
    var offset: Duration = .zero

    func advanced(by duration: Duration) -> Instant { Instant(offset: offset + duration) }
    func duration(to other: Instant) -> Duration { other.offset - offset }
    static func < (a: Instant, b: Instant) -> Bool { a.offset < b.offset }
  }

  private struct State {
    var now = Instant()
    var sleepers: [UUID: (deadline: Instant, wake: CheckedContinuation<Void, any Error>)] = [:]
  }

  private let state = Mutex(State())
  var now: Instant { state.withLock { $0.now } }
  let minimumResolution = Duration.zero

  func sleep(until deadline: Instant, tolerance: Duration?) async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { wake in
        let isOver = state.withLock { state in
          if Task.isCancelled || deadline <= state.now { return true }
          state.sleepers[id] = (deadline, wake)
          return false
        }
        if isOver { wake.resume(with: Result { try Task.checkCancellation() }) }
      }
    } onCancel: {
      state.withLock { $0.sleepers.removeValue(forKey: id) }?.wake.resume(throwing: CancellationError())
    }
  }

  /// Moves on by `duration` once something sleeps until just then.
  func pass(_ duration: Duration) async throws {
    let end = now.advanced(by: duration)
    try await waitFor { self.state.withLock { $0.sleepers.values.contains { $0.deadline == end } } }
    let over = state.withLock { state in
      state.now = end
      let over = state.sleepers.filter { $0.value.deadline <= end }
      for id in over.keys { state.sleepers[id] = nil }
      return over.values.sorted { $0.deadline < $1.deadline }.map(\.wake)
    }
    for wake in over { wake.resume() }
  }
}

/// A computer over a line as fast as told, which notes what it is asked and what is taken back.
private final class Computer: HostChannel {
  struct State {
    var asked: [(method: String, sessionId: String)] = []
    var takenBack: [String] = []
    /// When each session's thread last changed, as the computer has it.
    var updatedAt: [String: Double] = [:]
    /// How long the line takes for one thread.
    var time = Duration.zero
    var failure: HostRequestError?
    /// Runs as an answer arrives.
    var arriving: (@MainActor @Sendable () -> Void)?
  }

  let state = Mutex(State())
  private let clock: HandClock

  init(clock: HandClock) { self.clock = clock }

  var asked: [String] { state.withLock { $0.asked.map(\.sessionId) } }
  var methods: Set<String> { state.withLock { Set($0.asked.map(\.method)) } }
  var takenBack: [String] { state.withLock { $0.takenBack } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    let id = params["sessionId"]?.stringValue ?? ""
    let state = state.withLock { state in
      state.asked.append((method, id))
      return state
    }
    do { try await clock.sleep(for: state.time) } catch {
      self.state.withLock { $0.takenBack.append(id) }
      throw error
    }
    if let failure = state.failure { throw failure }
    await state.arriving?()
    return threadSnapshot(id, updatedAt: state.updatedAt[id] ?? 1)
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

/// A phone in front on a free network, whose user waits for nothing.
@MainActor private class Phone: ThreadReadAheadSource {
  var summaries: [String: SessionSummary] = [:]
  var isInFront = true
  var isAwaited = false
  var network: ThreadReadAhead.Network? = .init()
  var followed: Set<String> = []
  private(set) var readAhead: [String] = []

  let clock = HandClock()
  let computer: Computer
  let cache: DeviceCache
  let limits = ThreadReadAhead.Limits()
  private(set) var ahead: ThreadReadAhead!

  init(
    _ sessions: [SessionSummary] = [],
    folder: URL = FileManager.default.temporaryDirectory.appending(path: "read-ahead-\(UUID())"),
    over channel: (any HostChannel)? = nil
  ) {
    computer = Computer(clock: clock)
    cache = DeviceCache(folder: folder)
    let client = HostClient(channel: channel ?? computer)
    ahead = ThreadReadAhead(of: "mac", into: cache, for: self, clock: clock) { try await client.snapshot($0) }
    list(sessions)
  }

  func follows(_ sessionId: String) -> Bool { followed.contains(sessionId) }
  func didReadAhead(_ sessionId: String) { readAhead.append(sessionId) }

  /// What the computer lists from now on, whose threads changed when it says.
  func list(_ sessions: [SessionSummary]) {
    summaries = Dictionary(uniqueKeysWithValues: sessions.map { ($0.id, $0) })
    computer.state.withLock { $0.updatedAt = summaries.mapValues(\.updatedAt) }
  }

  /// A new connection, over which the computer now lists `sessions`, or the same as before.
  func connect(_ sessions: [SessionSummary]? = nil) {
    ahead.connected()
    if let sessions { list(sessions) }
    ahead.synced()
  }

  /// The computer says that a session changed.
  func change(_ id: String, _ change: (inout SessionSummary) -> Void) {
    guard let old = summaries[id] else { return }
    var new = old
    change(&new)
    summaries[id] = new
    computer.state.withLock { $0.updatedAt[id] = new.updatedAt }
    ahead.changed(from: old, to: new)
    ahead.update()
  }

  /// The user waits for nothing for a while, and all that is due is read.
  func idle() async throws {
    try await clock.pass(limits.idle)
    await ahead.finishReading()
  }

  /// Which of these sessions have a thread saved.
  func saved(_ ids: String...) -> [String] { ids.filter { cache.thread($0, on: "mac") != nil } }
}

/// One whose sessions are archived while the first thread is being written.
@MainActor private final class ArchivingPhone: Phone {
  override var summaries: [String: SessionSummary] {
    get {
      guard cache.bytesWritten > 0 else { return super.summaries }
      return super.summaries.mapValues { summary in
        var archived = summary
        archived.archivedAt = 5
        return archived
      }
    }
    set { super.summaries = newValue }
  }
}

@MainActor @Suite struct ThreadReadAheads {
  @Test func sessionsNeverOpenedCanBeReadOnceTheLineIsGone() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "read-ahead-\(UUID())")
    let opened = (0..<10).map { "opened-\($0)" }
    let unopened = (0..<12).map { "unopened-\($0)" }
    let phone = Phone(try (opened + unopened).map { try listedSession($0) }, folder: folder)
    for id in opened { phone.cache.save(try ThreadState(snapshot: threadSnapshot(id).decode()), on: "mac") }
    phone.cache.flushNow()

    phone.connect()
    try await phone.idle()
    phone.ahead.disconnected()
    #expect(Set(phone.computer.asked) == Set(unopened) && phone.computer.asked.count == 12)
    // Nothing else, which could start an agent or mark a session as seen.
    #expect(phone.computer.methods == ["sessions.snapshot"])
    let next = DeviceCache(folder: folder)
    #expect((opened + unopened).allSatisfy { next.thread($0, on: "mac") != nil })
  }

  @Test func whatTheUserOpensTakesBackTheReadUnderWay() async throws {
    let setup = await Setup()
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let phone = Phone([try listedSession("s-1")], over: channel)
    let asking = AskingChannel(channel)
    asking.onWait { [weak phone, weak asking] in
      phone?.isAwaited = asking?.isAwaited ?? false
      phone?.ahead.update()
    }
    phone.connect()
    try await phone.clock.pass(phone.limits.idle)
    try await waitFor { await setup.host.requests.count == 1 }
    try await setup.host.send(["type": "response.stream", "id": 1, "stream": 2, "size": 100_000])

    let opening = Task { try await HostClient(channel: asking).open("s-2") }
    try await waitFor { await setup.host.cancelled == [2] }
    #expect(await setup.host.requests.map { $0["method"] } == ["sessions.snapshot", "sessions.open"])
    #expect(!phone.ahead.isReading)

    // It goes on once the user has the answer.
    try await setup.host.send(["type": "response", "id": 2, "result": threadSnapshot("s-2")])
    _ = try await opening.value
    try await phone.clock.pass(phone.limits.idle)
    try await waitFor { await setup.host.requests.count == 3 }
    try await setup.host.send(["type": "response", "id": 3, "result": threadSnapshot("s-1")])
    try await waitFor { await phone.readAhead == ["s-1"] }
    #expect(phone.saved("s-1") == ["s-1"])
    await channel.stop()
  }

  @Test func aSlowLineIsLeftAloneForAWhileOrUntilTheNetworkChanges() async throws {
    let phone = Phone([try listedSession("a"), try listedSession("b")])
    // 100 KB at 15 KB a second.
    phone.computer.state.withLock { $0.time = .seconds(6.7) }
    phone.connect()
    try await phone.clock.pass(phone.limits.idle)
    try await phone.clock.pass(phone.limits.patience)
    await phone.ahead.finishReading()
    #expect(phone.computer.takenBack == ["a"])

    phone.change("a") { $0.updatedAt = 2 }
    phone.ahead.disconnected()
    phone.connect()
    #expect(!phone.ahead.isReading && phone.computer.asked == ["a"])

    // The one that took too long no longer stands before the others.
    try await phone.clock.pass(phone.limits.rest)
    try await phone.clock.pass(phone.limits.idle)
    try await phone.clock.pass(phone.limits.patience)
    await phone.ahead.finishReading()
    #expect(phone.computer.takenBack == ["a", "b"] && !phone.ahead.isReading)

    phone.computer.state.withLock { $0.time = .zero }
    phone.ahead.networkChanged()
    try await phone.idle()
    #expect(phone.saved("a", "b") == ["a", "b"] && !phone.ahead.isReading)
  }

  @Test func readsLessWhereItCostsAndNothingWhereItMayNot() async throws {
    let phone = Phone(try (0..<40).map { try listedSession("s-\($0)", updatedAt: Double($0)) })
    phone.network = nil
    phone.connect()
    #expect(!phone.ahead.isReading)
    phone.network = .init(isExpensive: true, isConstrained: true)
    phone.ahead.update()
    #expect(!phone.ahead.isReading)
    phone.network = .init(isExpensive: true)
    phone.isInFront = false
    phone.ahead.update()
    #expect(!phone.ahead.isReading && phone.computer.asked.isEmpty)

    phone.isInFront = true
    phone.ahead.update()
    try await phone.idle()
    #expect(phone.computer.asked == (30..<40).reversed().map { "s-\($0)" })

    phone.network = .init()
    phone.ahead.update()
    try await phone.idle()
    #expect(phone.computer.asked == (10..<40).reversed().map { "s-\($0)" })
  }

  @Test func leavingTheFrontTakesBackTheReadUnderWay() async throws {
    let phone = Phone([try listedSession("a")])
    phone.computer.state.withLock { $0.time = .seconds(1) }
    phone.connect()
    try await phone.clock.pass(phone.limits.idle)
    try await waitFor { phone.computer.asked == ["a"] }
    phone.isInFront = false
    phone.ahead.update()
    try await waitFor { phone.computer.takenBack == ["a"] }
    #expect(!phone.ahead.isReading && phone.saved("a").isEmpty)
  }

  @Test func readsAgainWhatChangedButDoesNotChaseASessionAtWork() async throws {
    let phone = Phone([try listedSession("s")])
    phone.connect()
    try await phone.idle()
    phone.change("s") { $0.updatedAt = 2 }
    try await phone.idle()
    #expect(phone.computer.asked.count == 2)
    #expect(await phone.cache.notes(on: "mac")?["s"]?.updatedAt == 2)

    for index in 3..<23 {
      phone.change("s") {
        $0.status = .running
        $0.updatedAt = Double(index)
      }
      try await phone.idle()
    }
    #expect(phone.computer.asked.count == 2)

    // It asks, which moves no time, and asks something else after the answer.
    for count in 3...4 {
      phone.change("s") {
        $0.status = .awaitingPermission
        $0.permissionCount = 1
      }
      try await phone.idle()
      #expect(phone.computer.asked.count == count)
      phone.change("s") {
        $0.status = .running
        $0.permissionCount = 0
      }
      try await phone.idle()
      #expect(phone.computer.asked.count == count)
    }

    phone.change("s") {
      $0.status = .ready
      $0.updatedAt = 30
    }
    try await phone.idle()
    #expect(phone.computer.asked.count == 5)
  }

  @Test(arguments: [-600.0, 600]) func goesByTheComputersTimeAndNotThePhones(_ ahead: Double) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "read-ahead-\(UUID())")
    let now = (Date.now.timeIntervalSince1970 + ahead) * 1000
    let sessions = try (0..<3).map { try listedSession("s-\($0)", updatedAt: now) }
    let phone = Phone(sessions, folder: folder)
    phone.connect()
    try await phone.idle()
    #expect(phone.computer.asked.count == 3)
    phone.ahead.disconnected()
    phone.connect()
    try await phone.idle()
    #expect(phone.computer.asked.count == 3)

    let next = Phone(sessions, folder: folder)
    next.connect()
    try await next.idle()
    #expect(next.computer.asked.isEmpty)
    next.change("s-1") { $0.updatedAt = now + 1 }
    try await next.idle()
    #expect(next.computer.asked == ["s-1"])
  }

  @Test func leavesOutTheSessionsThatSaveThemselves() async throws {
    let phone = Phone([try listedSession("open"), try listedSession("other")])
    phone.followed = ["open"]
    phone.connect()
    try await phone.idle()
    #expect(phone.computer.asked == ["other"])

    // Its screen saves it with its question, and is left once the question is answered.
    phone.change("open") {
      $0.status = .awaitingPermission
      $0.permissionCount = 1
    }
    phone.cache.save(try ThreadState(snapshot: threadSnapshot("open").decode()), on: "mac")
    phone.cache.flushNow()
    phone.change("open") {
      $0.status = .running
      $0.permissionCount = 0
    }
    phone.followed = []
    phone.ahead.update()
    try await phone.idle()
    #expect(phone.computer.asked == ["other"])
  }

  @Test func archivedSessionsKeepNoThread() async throws {
    let phone = Phone([
      try listedSession("archived"), try listedSession("below", parentId: "archived"), try listedSession("later"),
      try listedSession("run", origin: "routine"), try listedSession("kept"),
    ])
    phone.connect()
    try await phone.idle()
    #expect(phone.readAhead.count == 5)

    phone.change("archived") { $0.archivedAt = 5 }
    phone.ahead.tidy()
    try await waitFor { await phone.saved("archived", "below").isEmpty }

    // Archived while the phone was away. That the run is not listed says nothing of it.
    phone.ahead.disconnected()
    phone.connect([try listedSession("later", archivedAt: 6), try listedSession("kept")])
    try await waitFor { await phone.saved("later").isEmpty }
    #expect(phone.saved("run", "kept") == ["run", "kept"])
  }

  /// Itself, the one above it, with which it leaves the list, or another.
  @Test(arguments: ["s", "above", "other"])
  func aSessionArchivedWhileItIsReadKeepsNoThread(_ archived: String) async throws {
    let phone = Phone([
      try listedSession("s", parentId: "above"), try listedSession("above"), try listedSession("other"),
    ])
    phone.followed = ["above", "other"]
    phone.computer.state.withLock {
      $0.arriving = { [weak phone] in
        phone?.change(archived) { $0.archivedAt = 5 }
        phone?.ahead.tidy()
      }
    }
    phone.connect()
    try await phone.clock.pass(phone.limits.idle)
    // It looks at the list again after the read, since that changed.
    try await phone.idle()
    phone.cache.flushNow()
    let kept = archived == "other" ? ["s"] : []
    #expect(phone.computer.asked == ["s"])
    #expect(phone.saved("s") == kept)
    #expect(phone.readAhead == kept)

    // Restored, for which its computer moves no time, it is read again.
    phone.computer.state.withLock { $0.arriving = nil }
    phone.change(archived) { $0.archivedAt = nil }
    try await phone.idle()
    #expect(phone.saved("s") == ["s"])
    #expect(phone.readAhead == ["s"])
  }

  @Test func aSessionArchivedWhileItIsWrittenKeepsNoThread() async throws {
    let phone = ArchivingPhone([try listedSession("s")])
    phone.connect()
    try await phone.idle()
    phone.cache.flushNow()
    #expect(phone.cache.bytesWritten > 0)
    #expect(phone.saved("s").isEmpty)
    #expect(phone.readAhead.isEmpty)
  }

  @Test func whatTheUserClearedStaysAwayUntilTheNextConnection() async throws {
    let phone = Phone([try listedSession("a")])
    phone.connect()
    try await phone.idle()
    phone.cache.removeAll()
    phone.change("a") { $0.updatedAt = 2 }
    #expect(!phone.ahead.isReading && phone.saved("a").isEmpty)
    phone.ahead.disconnected()
    phone.connect()
    try await phone.idle()
    #expect(phone.saved("a") == ["a"])
  }

  @Test func whatArrivesOnceTheHostIsGoneIsNotSaved() async throws {
    let phone = Phone([try listedSession("a")])
    phone.computer.state.withLock { $0.arriving = { [weak phone] in phone?.ahead.stop() } }
    phone.connect()
    let end = Task { await phone.ahead.finishReading() }
    try await phone.clock.pass(phone.limits.idle)
    await end.value
    #expect(phone.computer.asked == ["a"] && phone.saved("a").isEmpty)
  }

  @Test func aSessionTheComputerRefusesIsNotAskedForAgainAtOnce() async throws {
    let phone = Phone([try listedSession("a")])
    phone.computer.state.withLock { $0.failure = HostRequestError(code: "not_found", message: "No such session") }
    phone.connect()
    try await phone.idle()
    phone.ahead.update()
    try await phone.idle()
    #expect(phone.computer.asked == ["a"])
    phone.change("a") { $0.updatedAt = 2 }
    try await phone.idle()
    #expect(phone.computer.asked == ["a", "a"])
  }

  @Test func theLikeliestToBeOpenedComeFirst() async throws {
    let sessions = [
      try listedSession("older", updatedAt: 1), try listedSession("newer", updatedAt: 9),
      try listedSession("bot", updatedAt: 3, origin: "bot_main", botId: "b"),
      try listedSession("bot-before", updatedAt: 2, origin: "bot_main", botId: "b"),
      try listedSession("unread", updatedAt: 4, attention: "unread"),
      try listedSession("failed", updatedAt: 5, status: "failed", attention: "error"),
      try listedSession("running", updatedAt: 6, status: "running"),
      try listedSession("asks", updatedAt: 0, status: "awaiting_permission", attention: "permission"),
      try listedSession("archived", updatedAt: 10, archivedAt: 11),
      try listedSession("below", updatedAt: 10, parentId: "archived"),
      try listedSession("sub-agent", updatedAt: 10, origin: "subagent", parentId: "newer"),
      try listedSession("prepared", updatedAt: 10, isPrepared: true),
      try listedSession("newer-kind", updatedAt: 10, origin: "something_new"),
    ]
    let byId = Dictionary(uniqueKeysWithValues: sessions.map { ($0.id, $0) })
    let order = ["asks", "running", "failed", "unread", "bot", "newer", "bot-before", "older"]
    #expect(await ThreadReadAhead.likely(byId, limit: 30).map(\.id) == order)
    #expect(await ThreadReadAhead.likely(byId, limit: 3).map(\.id) == Array(order.prefix(3)))
  }
}
