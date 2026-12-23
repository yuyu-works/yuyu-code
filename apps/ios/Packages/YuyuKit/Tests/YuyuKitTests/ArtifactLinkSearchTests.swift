import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// Time that passes only once everything else has settled, so that waiting ten seconds takes none.
private final class SettledClock: Clock, Sendable {
  struct Instant: InstantProtocol {
    var offset: Duration = .zero

    func advanced(by duration: Duration) -> Instant { Instant(offset: offset + duration) }
    func duration(to other: Instant) -> Duration { other.offset - offset }
    static func < (a: Instant, b: Instant) -> Bool { a.offset < b.offset }
  }

  private struct Sleeper {
    let id: UUID
    let deadline: Instant
    let wake: CheckedContinuation<Void, any Error>
  }

  private struct State {
    var now = Instant()
    var sleepers: [Sleeper] = []
    var generation = 0
    var waiters: [CheckedContinuation<Int, Never>] = []
  }

  private let state = Mutex(State())

  var now: Instant { state.withLock { $0.now } }
  var generation: Int { state.withLock { $0.generation } }
  let minimumResolution = Duration.zero

  func sleep(until deadline: Instant, tolerance: Duration?) async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { wake in
        let waiters = state.withLock { state -> [CheckedContinuation<Int, Never>]? in
          guard !Task.isCancelled else { return nil }
          state.sleepers.append(Sleeper(id: id, deadline: deadline, wake: wake))
          state.generation += 1
          let waiters = state.waiters
          state.waiters = []
          return waiters
        }
        if let waiters {
          waiters.forEach { $0.resume(returning: self.generation) }
        } else {
          wake.resume(throwing: CancellationError())
        }
      }
    } onCancel: {
      let sleeper = state.withLock { state in
        state.sleepers.firstIndex { $0.id == id }.map { state.sleepers.remove(at: $0) }
      }
      if let sleeper {
        sleeper.wake.resume(throwing: CancellationError())
        progressed()
      }
    }
  }

  func progressed() {
    let waiters = state.withLock { state -> [CheckedContinuation<Int, Never>] in
      state.generation += 1
      let waiters = state.waiters
      state.waiters = []
      return waiters
    }
    waiters.forEach { $0.resume(returning: generation) }
  }

  private func waitForProgress(after generation: Int) async -> Int {
    await withCheckedContinuation { finished in
      let current = state.withLock { state -> Int? in
        guard state.generation == generation else { return state.generation }
        state.waiters.append(finished)
        return nil
      }
      if let current { finished.resume(returning: current) }
    }
  }

  /// Goes on to the next moment something waits for. False once nothing does.
  private func advance() async -> Bool {
    let (next, generation) = state.withLock { state -> (Sleeper?, Int) in
      guard let index = state.sleepers.indices.min(by: { state.sleepers[$0].deadline < state.sleepers[$1].deadline })
      else { return (nil, state.generation) }
      state.now = max(state.now, state.sleepers[index].deadline)
      return (state.sleepers.remove(at: index), state.generation)
    }
    guard let next else { return false }
    next.wake.resume()
    _ = await waitForProgress(after: generation)
    return true
  }

  /// Lets time pass until `work` is done.
  @MainActor
  func settle<T: Sendable>(_ work: Task<T, any Error>) async throws -> T {
    let completed = Mutex(false)
    let waiter = Task {
      defer {
        completed.withLock { $0 = true }
        self.progressed()
      }
      return try await work.value
    }
    var generation = self.generation
    while !completed.withLock({ $0 }) {
      if !(await advance()) { generation = await waitForProgress(after: generation) }
    }
    return try await waiter.value
  }
}

/// The paired computers of a link, and what came of it.
@MainActor
private final class Link {
  final class Computer {
    let id: String
    var standing: ArtifactLinkSearch.Standing
    var has: Bool
    /// When it answers; never when nil.
    var answersIn: Duration?
    var fails = false
    var asked = 0

    init(
      _ id: String, _ standing: ArtifactLinkSearch.Standing, has: Bool = false, answersIn: Duration? = .zero
    ) {
      self.id = id
      self.standing = standing
      self.has = has
      self.answersIn = answersIn
    }
  }

  let clock = SettledClock()
  let computers: [Computer]
  private(set) var waits: [Duration] = []
  private(set) var ended: Duration = .zero
  private var following: Task<ArtifactLinkSearch.Outcome, any Error>?

  init(_ computers: Computer...) { self.computers = computers }

  /// Changes something `seconds` after the start.
  func at(_ seconds: Double, _ change: @escaping @MainActor () -> Void) {
    Task {
      try? await clock.sleep(until: .init(offset: .seconds(seconds)), tolerance: nil)
      change()
      clock.progressed()
    }
  }

  /// Whether it was over `seconds` after the start, or with the next look at the computers.
  func hasEnded(at seconds: Double) -> Bool {
    (.seconds(seconds)...(.seconds(seconds) + .milliseconds(100))).contains(ended)
  }

  func cancel() { following?.cancel() }

  func follow(only: String? = nil, first: String? = nil) async throws -> ArtifactLinkSearch.Outcome {
    let search = ArtifactLinkSearch(only: only, first: first) { [self] in
      computers.map { .init(id: $0.id, standing: $0.standing) }
    } has: { [self] id in
      let computer = try #require(computers.first { $0.id == id })
      computer.asked += 1
      guard let time = computer.answersIn else {
        // Goes on even when cancelled, as a request may.
        await withCheckedContinuation { (_: CheckedContinuation<Void, Never>) in }
        return false
      }
      if time > .zero { try await clock.sleep(for: time) }
      if computer.fails { throw HostRequestError(code: "failed", message: "") }
      return computer.has
    } onWait: { [self] in
      waits.append(clock.now.offset)
    }
    let following = Task { try await search.run(clock: clock) }
    self.following = following
    defer { ended = clock.now.offset }
    return try await clock.settle(following)
  }
}

@MainActor
@Suite struct ArtifactLinkSearchTests {
  private typealias Computer = Link.Computer

  @Test func opensAtOnceOnAConnectedComputerWhateverTheOthersDo() async throws {
    let link = Link(
      Computer("desk", .connecting), Computer("studio", .connected, has: true), Computer("attic", .offline))
    #expect(try await link.follow() == .found(on: "studio"))
    #expect(link.ended == .zero)
    #expect(link.waits.isEmpty)
    #expect(link.computers.map(\.asked) == [0, 1, 0])
  }

  @Test func waitsForAComputerThatIsStillConnecting() async throws {
    let desk = Computer("desk", .connecting, has: true)
    let link = Link(desk)
    link.at(3) { desk.standing = .connected }
    #expect(try await link.follow() == .found(on: "desk"))
    #expect(link.hasEnded(at: 3))
    #expect(link.waits == [.zero])
    #expect(desk.asked == 1)
  }

  @Test func waitsOnWhenTheFirstTryFailsAndTheNextIsAboutToStart() async throws {
    let desk = Computer("desk", .connecting, has: true)
    let link = Link(desk)
    let missed = { (timeToDial: Duration) in
      ArtifactLinkSearch.Standing(.unreachable, timeToDial: timeToDial, closing: nil, isRestarting: false)
    }
    link.at(1) { desk.standing = missed(.seconds(1)) }
    link.at(2) { desk.standing = missed(.zero) }
    link.at(4) { desk.standing = .connected }
    #expect(try await link.follow(only: "desk") == .found(on: "desk"))
    #expect(link.hasEnded(at: 4))
  }

  @Test func asksEachComputerOnceAsItConnects() async throws {
    let (desk, studio) = (Computer("desk", .connected), Computer("studio", .connecting))
    let attic = Computer("attic", .connecting, has: true)
    let link = Link(desk, studio, attic)
    link.at(2) { studio.standing = .connected }
    link.at(4) { attic.standing = .connected }
    #expect(try await link.follow() == .found(on: "attic"))
    #expect(link.hasEnded(at: 4))
    #expect(link.computers.map(\.asked) == [1, 1, 1])
  }

  @Test func staysOnTheComputerWhosePageHasTheLink() async throws {
    let (desk, studio) = (Computer("desk", .connected, has: true), Computer("studio", .connecting))
    let link = Link(desk, studio)
    link.at(2) { studio.standing = .connected }
    #expect(try await link.follow(only: "studio") == .found(on: "studio"))
    #expect(link.hasEnded(at: 2))
    // The page of the artifact asks for itself.
    #expect(link.computers.map(\.asked) == [0, 0])

    let away = Link(Computer("desk", .connected, has: true), Computer("studio", .offline))
    #expect(try await away.follow(only: "studio") == .offline("studio"))
    #expect(away.ended == .zero)
    #expect(try await Link(desk).follow(only: "studio") == .noComputers)
    #expect(desk.asked == 0)
  }

  @Test func doesNotTakeAComputerForOfflineWhileItConnects() async throws {
    let one = Link(Computer("desk", .connecting, has: true), Computer("studio", .connected))
    #expect(try await one.follow() == .unanswered(["desk"]))
    #expect(one.ended == .seconds(10))
    #expect(one.waits == [.zero])

    let scoped = Link(Computer("desk", .connecting), Computer("studio", .connecting))
    #expect(try await scoped.follow(only: "desk") == .unanswered(["desk"]))
    #expect(scoped.ended == .seconds(10))

    let both = Link(Computer("desk", .connecting), Computer("studio", .connecting))
    #expect(try await both.follow() == .unanswered(["desk", "studio"]))
    #expect(both.ended == .seconds(10))
  }

  @Test func isNotHeldUpByAComputerThatDoesNotAnswer() async throws {
    let studio = Computer("studio", .connected, has: true, answersIn: .milliseconds(200))
    let link = Link(Computer("desk", .connected, answersIn: nil), studio)
    #expect(try await link.follow(first: "desk") == .found(on: "studio"))
    #expect(link.ended <= .seconds(1.5))

    let silent = Link(Computer("desk", .connected, answersIn: nil))
    #expect(try await silent.follow() == .unanswered(["desk"]))
    #expect(silent.ended == .seconds(10))

    let failing = Computer("desk", .connected)
    failing.fails = true
    let failed = Link(failing)
    #expect(try await failed.follow() == .unanswered(["desk"]))
    #expect(failed.ended <= .seconds(0.1))
  }

  @Test func asksAgainOnceADroppedComputerIsBack() async throws {
    let desk = Computer("desk", .connected, has: true, answersIn: nil)
    let link = Link(desk)
    link.at(1) { desk.standing = .connecting }
    link.at(5) {
      desk.answersIn = .zero
      desk.standing = .connected
    }
    #expect(try await link.follow() == .found(on: "desk"))
    #expect(link.hasEnded(at: 5))
    #expect(desk.asked == 2)

    // The request fails a moment before the channel says that it dropped.
    let studio = Computer("studio", .connected, has: true)
    studio.fails = true
    let dropping = Link(studio)
    dropping.at(0.05) { studio.standing = .connecting }
    dropping.at(2) {
      studio.fails = false
      studio.standing = .connected
    }
    #expect(try await dropping.follow() == .found(on: "studio"))
  }

  @Test func opensNothingOnceCancelled() async throws {
    let desk = Computer("desk", .connecting, has: true)
    let link = Link(desk)
    link.at(2) { link.cancel() }
    link.at(2.05) { desk.standing = .connected }
    await #expect(throws: CancellationError.self) { try await link.follow() }
    #expect(link.hasEnded(at: 2))
    #expect(desk.asked == 0)

    let answering = Link(Computer("desk", .connected, has: true, answersIn: .milliseconds(350)))
    answering.at(0.3) { answering.cancel() }
    await #expect(throws: CancellationError.self) { try await answering.follow() }
  }

  @Test func callsOnlyAComputerKnownToBeAwayOffline() async throws {
    let desk = Computer("desk", .connecting)
    let link = Link(desk, Computer("studio", .connected))
    link.at(4) { desk.standing = .offline }
    #expect(try await link.follow(only: "desk") == .offline("desk"))
    #expect(link.hasEnded(at: 4))

    let missed = Link(Computer("desk", .unreached))
    #expect(try await missed.follow(only: "desk") == .unanswered(["desk"]))
    #expect(missed.ended == .zero)

    // A link that brings the app to the front may come before the computers are dialed again.
    let all = Link(Computer("desk", .offline), Computer("studio", .offline))
    #expect(try await all.follow() == .allOffline)
    #expect(all.ended == .seconds(2.5))
    let studio = Computer("studio", .offline, has: true)
    let back = Link(Computer("desk", .offline), studio)
    back.at(0.5) { studio.standing = .connecting }
    back.at(6) { studio.standing = .connected }
    #expect(try await back.follow() == .found(on: "studio"))
  }

  @Test func callsAnArtifactMissingOnlyWhenEachComputerSaidSo() async throws {
    #expect(try await Link(Computer("desk", .connected)).follow() == .missing(on: "desk"))
    let (desk, studio) = (Computer("desk", .connected), Computer("studio", .connected))
    #expect(try await Link(desk, studio).follow() == .missing(on: nil))
    #expect(try await Link(desk, Computer("attic", .offline)).follow() == .missingWithOffline)
    #expect(try await Link(desk, Computer("attic", .offline)).follow(first: "attic") == .offline("attic"))
    #expect(try await Link(desk, Computer("attic", .unreached)).follow() == .unanswered(["attic"]))
    #expect(try await Link().follow() == .noComputers)
  }

  @Test func asksTheFirstComputerAlone() async throws {
    let (desk, studio) = (Computer("desk", .connected, has: true), Computer("studio", .connected, has: true))
    let link = Link(desk, studio)
    #expect(try await link.follow(first: "studio") == .found(on: "studio"))
    #expect(link.computers.map(\.asked) == [0, 1])
    studio.has = false
    #expect(try await link.follow(first: "studio") == .found(on: "desk"))
  }

  @Test func knowsHowAComputerStandsFromItsConnection() {
    func standing(
      _ state: ConnectionState, timeToDial: Duration? = nil, closing: ClosingReason? = nil, isRestarting: Bool = false
    ) -> ArtifactLinkSearch.Standing {
      .init(state, timeToDial: timeToDial, closing: closing, isRestarting: isRestarting)
    }
    #expect(standing(.connected) == .connected)
    #expect(standing(.connecting) == .connecting)
    #expect(standing(.reconnecting) == .connecting)
    #expect(standing(.hostOffline(since: nil)) == .offline)
    #expect(standing(.unreachable) == .unreached)
    #expect(standing(.unreachable, closing: .removed) == .offline)
    // It may be back by itself.
    for closing in [ClosingReason.stopping, .remoteOff, .unavailable] {
      #expect(standing(.unreachable, closing: closing) == .unreached)
    }
    // The app came back or changed its network: the state still tells how the last try ended.
    #expect(standing(.hostOffline(since: nil), timeToDial: .zero) == .connecting)
    #expect(standing(.unreachable, timeToDial: .zero) == .connecting)
    // It is tried again while a link still waits.
    #expect(standing(.unreachable, timeToDial: .seconds(8)) == .connecting)
    #expect(standing(.unreachable, timeToDial: .seconds(16)) == .unreached)
    #expect(standing(.hostOffline(since: nil), timeToDial: .seconds(1)) == .offline)
    #expect(standing(.unreachable, timeToDial: .seconds(1), closing: .removed) == .offline)
    #expect(standing(.unreachable, isRestarting: true) == .connecting)
  }
}
