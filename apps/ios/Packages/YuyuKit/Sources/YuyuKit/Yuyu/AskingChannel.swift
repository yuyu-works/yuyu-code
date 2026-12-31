import Foundation
import Synchronization

/// Told of the requests that one press of a button sends, from each one's start to its answer.
public struct AskFollower: Sendable {
  let began: @Sendable () -> Void
  let ended: @Sendable () -> Void

  public init(began: @escaping @Sendable () -> Void, ended: @escaping @Sendable () -> Void) {
    self.began = began
    self.ended = ended
  }
}

/// A host's channel that follows what the user waits for: the button pressed hears that its answer
/// is on the way, and the connection is looked at while an answer is long in coming. Done where the
/// requests go out, so that no page has to see to it.
public final class AskingChannel: HostChannel {
  /// Whom the running code asks for. A task that a button's action starts inherits it.
  @TaskLocal public static var follower: AskFollower?

  /// What the user waits for without a button that could say so.
  private static let waits: Set<String> = [
    "sessions.create", "sessions.open", "sessions.snapshot", "sessions.prompt", "sessions.queue", "sessions.steer",
    "sessions.switchAgent", "tasks.start", "bots.sendMain", "bots.sendChat",
  ]

  /// How long an answer may take before the connection is looked at, and then between two looks.
  private static let look = Duration.milliseconds(2500)
  /// What a host has at hand takes longer than this only over a slow connection.
  private static let ping = Duration.milliseconds(1500)

  private struct State {
    var waiting = 0
    var watch: Task<Void, Never>?
    var isSlow = false
    var told: (@MainActor @Sendable (Bool) -> Void)?
    var toldOfWait: (@MainActor @Sendable () -> Void)?
  }

  private let channel: any HostChannel
  private let state = Mutex(State())

  public init(_ channel: any HostChannel) {
    self.channel = channel
  }

  /// Hears whether the connection is slow each time that changes, as long as an answer is awaited.
  public func onSlow(_ told: @escaping @MainActor @Sendable (Bool) -> Void) {
    state.withLock { $0.told = told }
  }

  /// Whether the user waits for an answer.
  public var isAwaited: Bool { state.withLock { $0.waiting > 0 } }

  /// Hears each time `isAwaited` changes.
  public func onWait(_ told: @escaping @MainActor @Sendable () -> Void) {
    state.withLock { $0.toldOfWait = told }
  }

  public func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    let answered = follow([method])
    defer { answered?() }
    return try await channel.request(method, params)
  }

  public func request(_ method: String, _ params: JSONValue, mark: UUID) async throws
    -> (result: JSONValue, marked: Bool)
  {
    let answered = follow([method])
    defer { answered?() }
    return try await channel.request(method, params, mark: mark)
  }

  public func requests(_ calls: [(method: String, params: JSONValue)]) async -> [Result<JSONValue, any Error>] {
    let answered = follow(calls.map(\.method))
    defer { answered?() }
    return await channel.requests(calls)
  }

  public func messages() -> AsyncStream<ChannelMessage> { channel.messages() }

  /// What to call once the answer is there; nil where no one waits for it.
  private func follow(_ methods: [String]) -> (() -> Void)? {
    let follower = Self.follower
    guard follower != nil || methods.contains(where: Self.waits.contains) else { return nil }
    follower?.began()
    state.withLock { state in
      state.waiting += 1
      if state.waiting == 1 { Self.sayWaitChanged(state) }
      if state.watch == nil { state.watch = Task { [weak self] in await self?.watch() } }
    }
    return {
      follower?.ended()
      self.state.withLock { state in
        state.waiting -= 1
        guard state.waiting == 0 else { return }
        state.watch?.cancel()
        state.watch = nil
        Self.say(slow: false, &state)
        Self.sayWaitChanged(state)
      }
    }
  }

  /// Looks at the connection now and then until every answer is there. A ping tells a slow
  /// connection from a computer that takes its time.
  private func watch() async {
    var late: Task<Void, Never>?
    while (try? await Task.sleep(for: Self.look)) != nil {
      // One still on its way says it all: another would only wait behind it.
      if let late, !(await Self.ends(late)) { continue }
      guard !Task.isCancelled else { return }
      let ping = Task { [channel] in _ = try? await channel.request("projects.noProject", .null) }
      let isSlow = !(await Self.ends(ping))
      late = isSlow ? ping : nil
      state.withLock { if $0.waiting > 0 { Self.say(slow: isSlow, &$0) } }
    }
  }

  /// Under the lock, so that what is said last is also heard last.
  private static func say(slow: Bool, _ state: inout State) {
    guard slow != state.isSlow else { return }
    state.isSlow = slow
    if let told = state.told { Task { @MainActor in told(slow) } }
  }

  private static func sayWaitChanged(_ state: State) {
    if let told = state.toldOfWait { Task { @MainActor in told() } }
  }

  /// Whether the ping is answered in time; a refusal is an answer too.
  private static func ends(_ ping: Task<Void, Never>) async -> Bool {
    let (answers, first) = AsyncStream<Bool>.makeStream()
    Task {
      await ping.value
      first.yield(true)
      first.finish()
    }
    let limit = Task {
      try? await Task.sleep(for: Self.ping)
      first.yield(false)
      first.finish()
    }
    defer { limit.cancel() }
    for await answer in answers { return answer }
    return true
  }
}
