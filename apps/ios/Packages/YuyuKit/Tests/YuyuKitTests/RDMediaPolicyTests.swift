import Testing

@testable import YuyuKit

struct RDMediaPolicyTests {
  @Test func shortestMatchingReplyAfterThreeProbes() {
    for fast in [true, false] {
      var policy = RDMediaPolicy()
      #expect(policy.start(now: 0) == .ping(-1))
      #expect(policy.pong(-2, now: 1) == nil)
      #expect(policy.next == 2000)
      #expect(policy.poll(now: 2000) == nil)
      #expect(policy.poll(now: 2199) == nil)
      #expect(policy.poll(now: 2200) == .ping(-2))
      #expect(policy.pong(-1, now: 2201) == nil)
      #expect(policy.pong(-2, now: 2225) == nil)
      #expect(policy.poll(now: 2425) == .ping(-3))
      let action = policy.pong(-3, now: fast ? 2449 : 2450)
      #expect(action == (fast ? nil : .connect))
      #expect(policy.next == nil)
      #expect(policy.start(now: 3000) == nil)
      policy.reset()
      #expect(policy.start(now: 3100) == .ping(-4))
    }
  }

  @Test func timeoutsCountAsSlowAndOnlyStableRunsResetBackoff() {
    var policy = RDMediaPolicy()
    _ = policy.start(now: 0)
    _ = policy.poll(now: 2000)
    _ = policy.poll(now: 2200)
    _ = policy.poll(now: 4200)
    _ = policy.poll(now: 4400)
    #expect(policy.poll(now: 6400) == .connect)
    var now = 6400.0
    for (ran, wait) in [
      (10000, 3000), (59000, 3000), (10000, 30000), (0, 60000), (9999, 120000),
      (0, 300000), (0, 300000), (60000, 3000), (0, 30000),
    ] {
      now += Double(ran)
      policy.retry(after: Double(ran), now: now)
      now += Double(wait)
      #expect(policy.next == now)
      #expect(policy.poll(now: now - 1) == nil)
      #expect(policy.poll(now: now) == .connect)
    }
  }
}
