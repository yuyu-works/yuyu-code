import Testing

@testable import YuyuKit

@MainActor @Suite(.serialized) struct KeyedReadsTests {
  @MainActor private final class Source {
    let reads = KeyedReads()
    let gate = AsyncStream<Void>.makeStream()
    var requested: [String] = []
    var cached: String?
    var current = "first"
    var connected = true

    /// Hold the first reply until every caller has reached the read on the main actor.
    func start(failing: Bool = false) async -> Task<Void, Never> {
      let version = current
      let entered = AsyncStream<Void>.makeStream()
      let caller = Task { @MainActor in
        entered.continuation.finish()
        await reads.run(
          "session", version: version,
          ifNeeded: {
            self.connected && self.current == version && self.cached != version
          }
        ) {
          self.requested.append(version)
          if self.requested.count == 1 {
            for await _ in self.gate.stream {}
          }
          if self.connected && !failing { self.cached = version }
        }
      }
      for await _ in entered.stream {}
      return caller
    }

    func finish(_ callers: [Task<Void, Never>], release: Bool = true) async {
      // A main-actor timeout cannot fire if a waiter keeps awaiting a completed task inline.
      let watchdog = Task.detached { [stop = gate.continuation] in
        do { try await Task.sleep(for: .seconds(2)) } catch { return false }
        for caller in callers { caller.cancel() }
        stop.finish()
        return true
      }
      if release { gate.continuation.finish() }
      for caller in callers { await caller.value }
      watchdog.cancel()
      #expect(await watchdog.value == false, "The reads did not release the main actor")
    }
  }

  @Test(arguments: [2, 5]) func sharesOneRead(_ count: Int) async {
    let source = Source()
    var callers: [Task<Void, Never>] = []
    for _ in 0..<count { callers.append(await source.start()) }
    await source.finish(callers)
    #expect(source.requested == ["first"])
    #expect(source.cached == "first")
  }

  @Test func changesDuringRead() async {
    let source = Source()
    let first = await source.start()
    source.current = "second"
    let second = await source.start()
    await source.finish([first, second])
    #expect(source.requested == ["first", "second"])
    #expect(source.cached == "second")
  }

  @Test func skipsSupersededVersions() async {
    let source = Source()
    let first = await source.start()
    source.current = "second"
    let second = await source.start()
    source.current = "third"
    let third = await source.start()
    let another = await source.start()
    await source.finish([first, second, third, another])
    #expect(source.requested == ["first", "third"])
    #expect(source.cached == "third")
  }

  @Test func failureIsSharedAndTheNextCallCanRetry() async {
    let source = Source()
    let first = await source.start(failing: true)
    let other = await source.start()
    await source.finish([first, other])
    #expect(source.requested == ["first"])
    #expect(source.cached == nil)
    await source.finish([await source.start()])
    #expect(source.cached == "first")
  }

  @Test func cancellingAWaiterLeavesTheReadAlone() async {
    let source = Source()
    let first = await source.start()
    source.current = "second"
    let other = await source.start()
    other.cancel()
    await source.finish([other], release: false)
    #expect(source.cached == nil)
    await source.finish([first])
    #expect(source.requested == ["first"])
    #expect(source.cached == "first")
    await source.finish([await source.start()])
    #expect(source.cached == "second")
  }

  @Test func cancellingTheFirstCallerKeepsTheReadForOtherRows() async {
    let source = Source()
    let first = await source.start()
    let other = await source.start()
    first.cancel()
    await source.finish([first], release: false)
    await source.finish([other])
    #expect(source.requested == ["first"])
    #expect(source.cached == "first")
  }

  @Test func disconnectWhileWaitingSkipsTheFollowUpUntilReconnected() async {
    let source = Source()
    let first = await source.start()
    source.current = "second"
    let second = await source.start()
    source.connected = false
    await source.finish([first, second])
    #expect(source.requested == ["first"])
    #expect(source.cached == nil)
    source.connected = true
    await source.finish([await source.start()])
    #expect(source.cached == "second")
  }

  @Test func anEvictedVersionCanBeReadAgain() async {
    let source = Source()
    await source.finish([await source.start()])
    source.cached = nil
    let first = await source.start()
    let other = await source.start()
    await source.finish([first, other])
    #expect(source.requested == ["first", "first"])
    #expect(source.cached == "first")
  }
}
