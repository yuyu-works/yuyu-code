import Foundation

/// Looks for the artifact of a link on the paired computers: at once on those connected, and on each that is still
/// connecting as soon as it is there. One that does not answer is neither offline nor without the artifact.
@MainActor
public final class ArtifactLinkSearch {
  /// How a computer stands for a link that needs it.
  public enum Standing: Hashable, Sendable {
    case connected, connecting
    /// The last try did not reach it, which does not say that it is off.
    case unreached
    /// A relay said that it is away, or it turned this device away.
    case offline

    /// `timeToDial` is that of the channel, and `closing` why the computer closed the last connection. `isRestarting`
    /// says whether it is away for an update and due back.
    public init(_ state: ConnectionState, timeToDial: Duration?, closing: ClosingReason?, isRestarting: Bool) {
      switch state {
      case .connected: self = .connected
      case .connecting, .reconnecting: self = .connecting
      case .hostOffline, .unreachable:
        if timeToDial == .zero || isRestarting {
          self = .connecting
        } else if state != .unreachable || closing?.reconnects == false {
          self = .offline
        } else {
          // One that is dialed again while a link waits may still connect in time.
          let isDialedInTime = timeToDial.map { $0 <= wait } ?? false
          self = isDialedInTime ? .connecting : .unreached
        }
      }
    }
  }

  public struct Computer: Hashable, Sendable {
    public let id: String
    public let standing: Standing

    public init(id: String, standing: Standing) {
      self.id = id
      self.standing = standing
    }
  }

  public enum Outcome: Hashable, Sendable {
    case found(on: String)
    case noComputers
    /// These did not answer. The link may well open in a moment.
    case unanswered([String])
    /// The computer the link is for is offline.
    case offline(String)
    case allOffline
    /// Nobody has it. The computer is named when it is the only one.
    case missing(on: String?)
    /// No connected computer has it, and others are offline.
    case missingWithOffline
  }

  private enum Answer { case has, hasNot, failed }

  private final class Ask {
    let time: Duration
    var answer: Answer?
    var task: Task<Void, Never>?

    init(at time: Duration) { self.time = time }
  }

  /// How long a link waits for computers that connect or have yet to answer, about one try to connect.
  private nonisolated static let wait: Duration = .seconds(10)
  /// How long it waits for a computer to start to connect, as when the app has only just come back.
  private static let firstWait: Duration = .milliseconds(2500)
  /// How long the first computer has to answer before the others are asked too, and before the wait is told.
  private static let answer: Duration = .seconds(1)
  private static let poll: Duration = .milliseconds(100)

  private let only: String?
  private let first: String?
  private let computers: () async -> [Computer]
  private let has: @MainActor (_ computer: String) async throws -> Bool
  private let onWait: () -> Void
  private var asks: [String: Ask] = [:]
  private var pause: Task<Void, Never>?

  /// - Parameters:
  ///   - only: The computer whose page has the link. It alone will do, and is not asked: the page that opens says
  ///     itself what it does not have.
  ///   - first: The computer to ask first, for a link from elsewhere.
  ///   - computers: The paired computers as they stand now, in the order they are shown.
  ///   - has: Asks a computer whether it has the artifact.
  ///   - onWait: Called once, when it starts to take time.
  public init(
    only: String? = nil, first: String? = nil, computers: @escaping () async -> [Computer],
    has: @escaping @MainActor (_ computer: String) async throws -> Bool, onWait: @escaping () -> Void
  ) {
    self.only = only
    self.first = first ?? only
    self.computers = computers
    self.has = has
    self.onWait = onWait
  }

  /// Finds the computer to open the artifact on, or says why there is none. Throws once cancelled.
  public func run(clock: some Clock<Duration> = ContinuousClock()) async throws -> Outcome {
    defer { asks.values.forEach { $0.task?.cancel() } }
    let start = clock.now
    var hasToldWait = false
    while true {
      let paired = await computers().filter { only == nil || $0.id == only }
      try Task.checkCancellation()
      let waited = start.duration(to: clock.now)
      let connected = paired.filter { $0.standing == .connected }.map(\.id)
      if let only, connected.contains(only) { return .found(on: only) }
      for (id, ask) in asks where !connected.contains(id) && ask.answer != .hasNot {
        // One that dropped before it answered is asked again once it is back.
        ask.task?.cancel()
        asks[id] = nil
      }
      if let id = connected.first(where: { asks[$0]?.answer == .has }) { return .found(on: id) }
      for id in toAsk(connected, at: waited) { ask(id, at: waited, on: clock) }

      let isAsking = connected.contains { asks[$0].map { $0.answer == nil } ?? false }
      let worth: Duration =
        if isAsking || paired.contains(where: { $0.standing == .connecting }) {
          Self.wait
        } else if connected.isEmpty && !paired.isEmpty && only == nil {
          Self.firstWait
        } else {
          .zero
        }
      guard waited < worth else { return outcome(of: paired) }
      if !hasToldWait && (!isAsking || waited >= Self.answer) {
        hasToldWait = true
        onWait()
      }
      await rest(for: min(Self.poll, worth - waited), on: clock)
    }
  }

  /// The connected computers to ask now. The others wait a moment for the answer of the first.
  private func toAsk(_ connected: [String], at time: Duration) -> [String] {
    if let first, connected.contains(first) {
      guard let ask = asks[first] else { return [first] }
      if ask.answer == nil && time - ask.time < Self.answer { return [] }
    }
    return connected.filter { asks[$0] == nil }
  }

  private func ask(_ id: String, at time: Duration, on clock: some Clock<Duration>) {
    let ask = Ask(at: time)
    asks[id] = ask
    ask.task = Task {
      do {
        ask.answer = try await has(id) ? .has : .hasNot
      } catch {
        // It may have dropped, which its channel says a moment later.
        try? await clock.sleep(for: Self.poll)
        ask.answer = .failed
      }
      pause?.cancel()
    }
  }

  /// Waits for `time`, or until a computer answers.
  private func rest(for time: Duration, on clock: some Clock<Duration>) async {
    let pause = Task { () -> Void in try? await clock.sleep(for: time) }
    self.pause = pause
    await withTaskCancellationHandler {
      await pause.value
    } onCancel: {
      pause.cancel()
    }
  }

  /// Why no computer opened it, by what is known of each.
  private func outcome(of paired: [Computer]) -> Outcome {
    guard !paired.isEmpty else { return .noComputers }
    let silent = paired.filter { asks[$0.id]?.answer != .hasNot }
    let unanswered = silent.filter { $0.standing != .offline }.map(\.id)
    if !unanswered.isEmpty { return .unanswered(unanswered) }
    if let first, silent.contains(where: { $0.id == first }) { return .offline(first) }
    if silent.count == paired.count { return .allOffline }
    if !silent.isEmpty { return .missingWithOffline }
    return .missing(on: paired.count == 1 ? paired[0].id : nil)
  }
}
