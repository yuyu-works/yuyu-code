import Foundation
import Synchronization

/// Tries the ways to a computer side by side for one desktop, as `RDViewerRace` says, and leaves
/// nothing behind of those the desktop does not take.
final class RDViewerDial: Sendable {
  /// One try of a way. Each has a viewer of its own, so that the computer takes none for another.
  struct Attempt: Sendable {
    let way: RDViewerWay
    let viewerId: String
    /// The way came to nothing before.
    let isAgain: Bool
  }

  /// A way that is through.
  struct Path: Sendable {
    let way: RDViewerWay
    let viewerId: String
    let lane: ClientDataLane
    /// The node it leads through, and what that said as it ended it.
    var node: RDNode?
    var problem: @Sendable () -> RDViewerFailure? = { nil }
  }

  /// How a try ended.
  enum Outcome: Sendable {
    case through(Path)
    /// `broke` says that its line went, rather than that somebody turned it away.
    case failed(broke: Bool, why: TraceLine)
    /// The computer's answer to every way there is.
    case refused(any Error)
  }

  typealias Connect = @Sendable (RDViewerDial, Attempt) async -> Outcome

  /// How the last try of a way went, for the log.
  private struct Record {
    let tries: Int
    let start: Duration
    var steps: [TraceLine] = []
    var end: Duration?
    var how: TraceLine = "under way"
  }

  private struct Running {
    let viewerId: String
    var task: Task<Void, Never>?
    var path: Path?

    func giveUp() {
      task?.cancel()
      path?.lane.close()
    }
  }

  private struct State {
    var race: RDViewerRace
    var running: [RDViewerWay: Running] = [:]
    var records: [RDViewerWay: Record] = [:]
    var refusal: (any Error)?
    var isClosed = false
  }

  private let state: Mutex<State>
  private let clock: RemoteDesktopWatchdogClock
  private let start: Duration
  private let connect: Connect
  private let onRelaysTurn: @Sendable () -> Void
  /// Something happened that the race may go on from.
  private let changes = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
  /// Ends once it is the relays' turn, or the dial is over.
  private let turn = AsyncStream.makeStream(of: Void.self)

  init(
    _ race: RDViewerRace, clock: RemoteDesktopWatchdogClock, onRelaysTurn: @escaping @Sendable () -> Void = {},
    connect: @escaping Connect
  ) {
    state = Mutex(State(race: race))
    self.clock = clock
    start = clock.now()
    self.onRelaysTurn = onRelaysTurn
    self.connect = connect
  }

  /// The way the desktop is to take now, or nil once none is left. Asked again when that one fails.
  func next() async throws -> Path? {
    while let step = try advance() {
      if let path = step.path {
        guard path.lane.relayIsCurrent else {
          failed(path, broke: false, why: "not_allowed")
          continue
        }
        return path
      }
      if step.isOver { return nil }
      let timer = step.wait.map { wait in
        Task { [clock, changes] in
          if (try? await clock.sleep(wait)) != nil { changes.continuation.yield() }
        }
      }
      defer { timer?.cancel() }
      for await _ in changes.stream { break }
      if Task.isCancelled { return nil }
    }
    return nil
  }

  /// The desktop did not open on `path`, as its line went when it `broke`.
  func failed(_ path: Path, broke: Bool, why: TraceLine) {
    end(path.way, of: path.viewerId, with: .failed(broke: broke, why: why))
    path.lane.close()
  }

  /// `attempt` got as far as `step`.
  func reached(_ step: TraceLine, by attempt: Attempt) {
    let now = now
    state.withLock { state in
      guard state.running[attempt.way]?.viewerId == attempt.viewerId, let start = state.records[attempt.way]?.start
      else { return }
      state.records[attempt.way]?.steps.append("\(step) \(ms: now - start)")
    }
  }

  /// How each way went by now, for the log, and why those that are `missing` are. The others were
  /// not tried yet.
  func trace(missing: [RDViewerWay: TraceLine]) -> TraceLine {
    let records = state.withLock { $0.records }
    let lines = RDViewerWay.allCases.compactMap { way -> TraceLine? in
      guard let record = records[way] else { return missing[way].map { "\(way) \($0)" } }
      let notes = (record.tries > 1 ? ["try \(record.tries)"] : []) + record.steps
      let by: TraceLine = notes.isEmpty ? "" : " (\(TraceLine(notes)))"
      let after: TraceLine = record.end.map { " after \(ms: $0 - record.start) ms" } ?? ""
      return "\(way) \(record.how)\(after)\(by)"
    }
    return TraceLine(lines)
  }

  /// The desktop is open on `path`, and the others are given up. Says whether that leaves a punch
  /// which had its time and was not through.
  func settle(on path: Path) -> Bool {
    let now = now
    let isPunchLate = state.withLock { $0.race.isPunchLate(at: now) }
    giveUp(but: path.viewerId)
    return isPunchLate
  }

  /// Gives up all of them.
  func close() { giveUp() }

  /// Returns once a relay may carry the desktop, and throws when it does not come to that.
  func relaysTurn() async throws {
    for await _ in turn.stream {}
    guard !Task.isCancelled, state.withLock({ $0.race.isRelaysTurn && !$0.isClosed }) else {
      throw CancellationError()
    }
  }

  /// Punches again now and then as long as `ask` takes.
  func whileAsking<T>(_ ask: () async throws -> T) async rethrows -> T {
    setAsking(true)
    defer { setAsking(false) }
    return try await ask()
  }

  private var now: Duration { clock.now() - start }

  private func setAsking(_ isAsking: Bool) {
    state.withLock { $0.race.isAsking = isAsking }
    changes.continuation.yield()
  }

  /// Starts what is due, and says what to go on with; nil once it is given up.
  private func advance() throws -> (path: Path?, isOver: Bool, wait: Duration?)? {
    let now = now
    let (step, path, attempts, isTurn) = try state.withLock { state -> (RDViewerRace.Step?, Path?, [Attempt], Bool) in
      guard !state.isClosed else { return (nil, nil, [], false) }
      if let refusal = state.refusal { throw refusal }
      let wasTurn = state.race.isRelaysTurn
      let step = state.race.step(at: now)
      let attempts = step.start.map { way in
        Attempt(
          way: way, viewerId: RemoteDesktopBinarySession.generateViewerId(), isAgain: state.race.tries(of: way) > 1)
      }
      for attempt in attempts {
        state.running[attempt.way] = Running(viewerId: attempt.viewerId)
        state.records[attempt.way] = Record(tries: state.race.tries(of: attempt.way), start: now)
      }
      let path = step.use.flatMap { state.running[$0]?.path }
      return (step, path, attempts, state.race.isRelaysTurn && !wasTurn)
    }
    for attempt in attempts { run(attempt) }
    if isTurn {
      onRelaysTurn()
      turn.continuation.finish()
    }
    return step.map { (path, $0.isOver, $0.again.map { $0 - now }) }
  }

  private func run(_ attempt: Attempt) {
    let task = Task {
      let outcome = await connect(self, attempt)
      end(attempt.way, of: attempt.viewerId, with: outcome)
    }
    let isWanted = state.withLock { state in
      guard state.running[attempt.way]?.viewerId == attempt.viewerId else { return false }
      state.running[attempt.way]?.task = task
      return true
    }
    if !isWanted { task.cancel() }
  }

  private func end(_ way: RDViewerWay, of viewerId: String, with outcome: Outcome) {
    let now = now
    let isWanted = state.withLock { state in
      guard state.running[way]?.viewerId == viewerId else { return false }
      state.records[way]?.end = now
      switch outcome {
      case .through(let path):
        state.records[way]?.how = "through"
        state.running[way]?.path = path
        state.race.gotThrough(way, at: now)
      case .failed(let broke, let why):
        state.records[way]?.how = why
        state.running[way] = nil
        state.race.failed(way, broke: broke, at: now)
      case .refused(let refusal):
        state.records[way]?.how = "refused"
        state.running[way] = nil
        state.refusal = refusal
      }
      return true
    }
    if !isWanted, case .through(let path) = outcome { path.lane.close() }
    changes.continuation.yield()
  }

  private func giveUp(but viewerId: String? = nil) {
    let now = now
    let others = state.withLock { state in
      defer { state.running = [:] }
      state.isClosed = true
      for way in state.running.keys where state.records[way]?.end == nil {
        state.records[way]?.end = now
        state.records[way]?.how = "given up"
      }
      return state.running.values.filter { $0.viewerId != viewerId }
    }
    for other in others { other.giveUp() }
    changes.continuation.finish()
    turn.continuation.finish()
  }
}

extension DataLaneRouteKind {
  /// The way of a desktop that came by it.
  var way: RDViewerWay {
    switch self {
    case .lanDirect, .direct, .ssh: .direct
    case .p2p: .punch
    case .ownRelay, .officialRelay, .communityRelay, .mainRelay: .relay
    case .rdRelay: .node
    }
  }
}

extension RDViewerWay {
  fileprivate init(_ stage: ClientDataLane.DialStage) {
    self =
      switch stage {
      case .dialingDirect: .direct
      case .punchingP2p: .punch
      case .dialingRelay: .relay
      }
  }

  /// The stage of a dial it is shown as.
  var stage: ClientDataLane.DialStage {
    switch self {
    case .direct: .dialingDirect
    case .punch: .punchingP2p
    case .relay, .node: .dialingRelay
    }
  }
}

extension RDViewerRace {
  /// `last` is the way the desktop came by before.
  init(_ context: RemoteChannel.DataLaneContext, ways: Set<RDViewerWay>, last: RDViewerWay? = nil) {
    let isRelayed = if case .relay = context.currentReach { true } else { false }
    self.init(ways: ways, last: last, isRelayed: isRelayed, punchFailed: context.punchFailed)
  }
}

extension ClientDataLane.Stages {
  var ways: Set<RDViewerWay> {
    Set(ClientDataLane.DialStage.allCases.filter(has).map(RDViewerWay.init))
  }

  /// Why the ways that are not there are not, for the log.
  var missing: [RDViewerWay: TraceLine] {
    ClientDataLane.DialStage.allCases.reduce(into: [:]) { if !has($1) { $0[RDViewerWay($1)] = why($1) } }
  }

  func open(_ attempt: RDViewerDial.Attempt, onEnded: (@Sendable () -> Void)? = nil) async -> RDViewerDial.Outcome {
    do {
      guard let lane = try await open(attempt.way.stage, isAgain: attempt.isAgain, onEnded: onEnded) else {
        return .failed(broke: false, why: why(attempt.way.stage))
      }
      return .through(RDViewerDial.Path(way: attempt.way, viewerId: attempt.viewerId, lane: lane))
    } catch is CancellationError {
      return .failed(broke: false, why: "canceled")
    } catch {
      return .refused(error)
    }
  }
}

extension ClientDataLane {
  /// Dials for a desktop without a node.
  static func race(
    _ stages: Stages, context: RemoteChannel.DataLaneContext, onStage: (@Sendable (DialStage) -> Void)?,
    onEnded: (@Sendable () -> Void)?
  ) async throws -> ClientDataLane {
    let taken = Mutex<String?>(nil)
    let dial = RDViewerDial(RDViewerRace(context, ways: stages.ways), clock: context.clock) { _, attempt in
      onStage?(attempt.way.stage)
      return await stages.open(attempt) { if taken.withLock({ $0 }) == attempt.viewerId { onEnded?() } }
    }
    defer { dial.close() }
    return try await withTaskCancellationHandler {
      guard let path = try await dial.next() else {
        try Task.checkCancellation()
        throw stages.error
      }
      taken.withLock { $0 = path.viewerId }
      if dial.settle(on: path) { await stages.leftPunch() }
      return path.lane
    } onCancel: {
      dial.close()
    }
  }
}
