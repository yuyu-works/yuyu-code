import Foundation
import Testing

@testable import YuyuKit

private struct RestVectors: Decodable {
  let main: String
  let nodes: [String]
  let cases: [Scenario]

  struct Scenario: Decodable {
    let name: String
    let events: [Step]
  }

  struct Step: Decodable {
    let kind: String
    let at: Int64
    let url, manual: String?
    let failures, joins, rests: Int?
    let since, until: Int64?
    let candidates, available: [String]?
  }
}

@Suite struct RelayRestTests {
  @Test func restoresOnlyValidDeadlinesAndRecentSamples() throws {
    let origin = "https://node.example.test"
    let now: Int64 = 86_400_001
    func saved(until: Int64) throws -> Data {
      let node: [String: Any] = [
        "failures": [0, 2, 3], "joins": [0], "rests": 1, "until": until, "lastFailure": NSNull(),
      ]
      return try JSONSerialization.data(withJSONObject: ["version": 1, "nodes": [origin: node]])
    }
    let recent = RelayHistory.restored(try saved(until: now + 10), at: now)
    #expect(recent.nodes[origin]?.failures == [2, 3])
    #expect(recent.nodes[origin]?.joins == [])
    let invalid = RelayHistory.restored(try saved(until: now + 86_400_000), at: now)
    #expect(invalid.nodes.isEmpty)
  }

  @Test func followsSharedRelayRestVectorsInMilliseconds() throws {
    let vectors = try JSONDecoder().decode(RestVectors.self, from: resource("relay-rest-vectors"))
    for scenario in vectors.cases {
      var history = RelayHistory()
      for step in scenario.events {
        let url = step.url ?? ""
        let at = step.at
        switch step.kind {
        case "network": history.networkChanged(at: at)
        case "stable": history.stable(url, after: .milliseconds(at - (try #require(step.since))))
        case "unreachable", "dropped": history.failed(url, main: vectors.main, at: at)
        case "joined": history.joined(url, at: at)
        case "answered", "closed", "check": break
        default: Issue.record("Unknown relay event \(step.kind)")
        }
        let entry = history.nodes[url]
        let context: Comment = "\(scenario.name) at \(at) ms"
        if let count = step.failures { #expect((entry?.failures.count ?? 0) == count, context) }
        if let count = step.joins { #expect((entry?.joins.count ?? 0) == count, context) }
        if let count = step.rests { #expect((entry?.rests ?? 0) == count, context) }
        if let until = step.until { #expect((entry?.until ?? 0) == until, context) }
        if let expected = step.available {
          let available = RelayRegions.available(
            step.candidates ?? vectors.nodes, origin: \.self, history: history, main: vectors.main,
            manual: step.manual, at: at)
          #expect(available == expected, context)
        }
      }
    }
  }
}

@Suite struct PathRanking {
  private let direct = PathRef(key: "direct 192.168.1.20 47123", relay: false)
  private let relay = PathRef(key: "relay https://relay.kettu.sh", relay: true)
  private let region = PathRef(key: "relay https://hk-1.relay.kettu.sh", relay: true)

  @Test func takesTheMedianOfTheLastFiveSamples() {
    var times = PathTimes()
    #expect(times.rtt(relay.key) == nil)
    for ms in [10, 20, 30, 40, 50, 60] { times.sample(relay.key, .milliseconds(ms)) }
    #expect(times.rtt(relay.key) == 40)
    var even = PathTimes()
    even.sample(direct.key, .milliseconds(10))
    even.sample(direct.key, .milliseconds(30))
    #expect(even.rtt(direct.key) == 20)
  }

  @Test func saysWhenARoundTripIsOverTwiceTheMedian() {
    var times = PathTimes()
    #expect(!times.isSlow(relay.key, .milliseconds(4000)))
    times.sample(relay.key, .milliseconds(40))
    #expect(!times.isSlow(relay.key, .milliseconds(80)))
    #expect(times.isSlow(relay.key, .milliseconds(81)))
  }

  @Test func compressesRttInsideSweetSpotAndStaysLinearAboveIt() {
    #expect(PathTimes.sweetSpotRttMs == 150)
    #expect(PathTimes.sweetSpotSlope == 0.35)
    #expect(PathTimes.effectiveRtt(0) == 0)
    #expect(abs(PathTimes.effectiveRtt(35) - 12.25) < 1e-6)
    #expect(abs(PathTimes.effectiveRtt(100) - 35) < 1e-6)
    #expect(abs(PathTimes.effectiveRtt(150) - 52.5) < 1e-6)
    #expect(abs(PathTimes.effectiveRtt(151) - 53.5) < 1e-6)
    #expect(abs(PathTimes.effectiveRtt(250) - 152.5) < 1e-6)
  }

  @Test func computesJitterPenaltyAboveThresholdAndCapsAtMax() {
    #expect(PathTimes.jitterThresholdMs == 80)
    #expect(PathTimes.jitterWeight == 0.5)
    #expect(PathTimes.maxJitterPenaltyMs == 300)
    #expect(PathTimes.jitterPenalty(for: []) == 0)
    #expect(PathTimes.jitterPenalty(for: [40]) == 0)
    #expect(PathTimes.jitterPenalty(for: [20, 30, 30, 40, 110]) == 0)
    #expect(abs(PathTimes.jitterPenalty(for: [20, 30, 30, 40, 190]) - 40) < 1e-6)
    #expect(PathTimes.jitterPenalty(for: [20, 20, 20, 20, 900]) == 300)
  }

  @Test func appliesFixedStepFailurePenaltiesUpToThreeSteps() {
    #expect(PathTimes.failureBasePenaltyMs == 120)
    #expect(PathTimes.failurePenalty(for: 0) == 0)
    #expect(PathTimes.failurePenalty(for: 1) == 120)
    #expect(PathTimes.failurePenalty(for: 2) == 240)
    #expect(PathTimes.failurePenalty(for: 3) == 480)
    #expect(PathTimes.failurePenalty(for: 4) == 480)

    let now = ContinuousClock.now
    var times = PathTimes()
    times.sample(relay.key, .milliseconds(10))
    let base = PathTimes.effectiveRtt(10)
    times.failed(relay.key, at: now)
    #expect(abs((times.score(relay, at: now) ?? 0) - (base + 120)) < 1e-6)
    times.failed(relay.key, at: now)
    #expect(abs((times.score(relay, at: now) ?? 0) - (base + 240)) < 1e-6)
    for _ in 0..<3 { times.failed(relay.key, at: now) }
    #expect(abs((times.score(relay, at: now) ?? 0) - (base + 480)) < 1e-6)
    // Failures older than ten minutes no longer count toward score penalty.
    #expect(abs((times.score(relay, at: now + .seconds(601)) ?? 0) - base) < 1e-6)
  }

  @Test func tracksSingleDropAndRepeatedFailureCooldowns() {
    let t0 = ContinuousClock.now
    var times = PathTimes()
    #expect(times.recentFailureCount(region.key, at: t0) == 0)
    #expect(!times.isCoolingDown(region.key, at: t0))
    #expect(!times.isRepeatedFailureCoolingDown(region.key, at: t0))

    // First failure activates 90s drop cooldown without repeated-failure cooldown.
    times.failed(region.key, at: t0)
    #expect(times.recentFailureCount(region.key, at: t0) == 1)
    #expect(times.isCoolingDown(region.key, at: t0))
    #expect(!times.isRepeatedFailureCoolingDown(region.key, at: t0))
    #expect(times.isCoolingDown(region.key, at: t0 + .seconds(89)))
    #expect(!times.isCoolingDown(region.key, at: t0 + .seconds(90)))
    #expect(times.recentFailureCount(region.key, at: t0 + .seconds(90)) == 1)

    // Second failure 8 minutes later (within 10m window) starts a full 15m cooldown.
    let t2 = t0 + .seconds(8 * 60)
    times.failed(region.key, at: t2)
    #expect(times.recentFailureCount(region.key, at: t2) == 2)
    #expect(times.isCoolingDown(region.key, at: t2))
    #expect(times.isRepeatedFailureCoolingDown(region.key, at: t2))

    // 12 minutes after second failure: 10m failureWindow expired (count == 0), yet 15m cooldown stays active.
    let t12 = t2 + .seconds(12 * 60)
    #expect(times.recentFailureCount(region.key, at: t12) == 0)
    #expect(times.isRepeatedFailureCoolingDown(region.key, at: t12))
    #expect(times.isCoolingDown(region.key, at: t12))

    // Exactly 15 minutes after second failure: repeated-failure cooldown expires.
    let t15 = t2 + .seconds(15 * 60)
    #expect(!times.isRepeatedFailureCoolingDown(region.key, at: t15))
    #expect(!times.isCoolingDown(region.key, at: t15))

    // Two failures spaced > 10m apart only trigger the 90s single-drop cooldown.
    let other = "relay https://bj-1.relay.kettu.sh"
    times.failed(other, at: t0)
    let afterWindow = t0 + .seconds(601)
    times.failed(other, at: afterWindow)
    #expect(times.recentFailureCount(other, at: afterWindow) == 1)
    #expect(!times.isRepeatedFailureCoolingDown(other, at: afterWindow))
    #expect(times.isCoolingDown(other, at: afterWindow))
    #expect(!times.isCoolingDown(other, at: afterWindow + .seconds(90)))
  }

  @Test func forgetsFailuresAndTheirCooldownsButKeepsRoundTrips() {
    let now = ContinuousClock.now
    var times = PathTimes()
    times.sample(region.key, .milliseconds(20))
    times.failed(region.key, at: now)
    times.failed(region.key, at: now)
    #expect(times.isRepeatedFailureCoolingDown(region.key, at: now))
    times.clearFailures()
    #expect(times.recentFailureCount(region.key, at: now) == 0)
    #expect(!times.isCoolingDown(region.key, at: now))
    #expect(times.rtt(region.key) == 20)
  }

  @Test func scoresRelayAndDirectPathsWithPenaltyJitterFailuresAndMargin() {
    let now = ContinuousClock.now
    var times = PathTimes()
    for _ in 0..<5 { times.sample("relay hot", .milliseconds(35)) }
    for _ in 0..<5 { times.sample("relay overseas", .milliseconds(140)) }
    for ms in [30, 30, 30, 30, 210] { times.sample("relay jittery", .milliseconds(ms)) }
    times.sample(direct.key, .milliseconds(100))

    let hot = PathRef(key: "relay hot", relay: true)
    let hotLoaded = PathRef(key: "relay hot", relay: true, penaltyMs: 150)
    let overseas = PathRef(key: "relay overseas", relay: true)
    let jittery = PathRef(key: "relay jittery", relay: true)
    let directWithIgnoredPenalty = PathRef(key: direct.key, relay: false, penaltyMs: 400)

    #expect(abs((times.score(hot, at: now) ?? 0) - 12.25) < 1e-6)
    #expect(abs((times.score(hotLoaded, at: now) ?? 0) - 162.25) < 1e-6)
    #expect(abs((times.score(overseas, at: now) ?? 0) - 49.0) < 1e-6)
    // median=30, max=210 -> jitter=180 -> penalty=(180-80)*0.5=50; effectiveRtt(30)=10.5 -> 60.5
    #expect(abs((times.score(jittery, at: now) ?? 0) - 60.5) < 1e-6)
    // Direct ignores relay penaltyMs and divides by noRelayMargin.
    #expect(abs((times.score(directWithIgnoredPenalty, at: now) ?? 0) - (PathTimes.effectiveRtt(100) / 1.2)) < 1e-6)

    // Single failure pushes 35ms hot relay (+120 => 132.25) behind healthy 140ms overseas (49.0).
    times.failed(hot.key, at: now)
    #expect(times.rank([hot, overseas], at: now) == [overseas, hot])
    #expect(times.shouldMove(from: hot, to: overseas, failing: false, at: now))

    // Even after failure window expires, penaltyMs=150 moves off hot onto healthy overseas.
    let later = now + .seconds(601)
    #expect(times.shouldMove(from: hotLoaded, to: overseas, failing: false, at: later))
  }

  @Test func ranksAPathWithoutARelayFirstWhenRoundTripsAreClose() {
    var times = PathTimes()
    times.sample(relay.key, .milliseconds(100))
    times.sample(direct.key, .milliseconds(115))
    #expect(times.rank([relay, direct]) == [direct, relay])
    var slower = PathTimes()
    slower.sample(relay.key, .milliseconds(100))
    slower.sample(direct.key, .milliseconds(130))
    #expect(slower.rank([direct, relay]) == [relay, direct])
  }

  @Test func ranksPathsWithoutARoundTripLastInTheirOrder() {
    var times = PathTimes()
    times.sample(region.key, .milliseconds(50))
    #expect(times.rank([direct, relay, region]) == [region, direct, relay])
  }

  @Test func movesOnlyWithCompositeScoreRatioAndMinMoveGainHysteresis() {
    #expect(PathTimes.minMoveGain == 25)
    var times = PathTimes()
    times.sample(relay.key, .milliseconds(100))  // effectiveRtt = 35.0
    times.sample(region.key, .milliseconds(40))  // effectiveRtt = 14.0 (ratio 0.4 <= 0.7, gain 21 < 25)
    times.sample(direct.key, .milliseconds(10))  // score = 3.5 / 1.2 = 2.917 (ratio <= 0.7, gain 32.08 >= 25)

    #expect(!times.shouldMove(from: relay, to: region, failing: false))
    #expect(times.shouldMove(from: relay, to: region, failing: true))
    #expect(times.shouldMove(from: relay, to: direct, failing: false))
    #expect(!times.shouldMove(from: relay, to: relay, failing: true))
    // Without a score for the best path there is nothing to compare; without one for the current,
    // any measured path is better.
    let unknown = PathRef(key: "direct 10.0.0.2 47123", relay: false)
    #expect(!times.shouldMove(from: relay, to: unknown, failing: false))
    #expect(times.shouldMove(from: unknown, to: relay, failing: false))
  }

  @Test func tellsWhichRelaysAreWorthMovingToByWhatTheyWereMeasuredToTake() throws {
    let now = ContinuousClock.now
    var times = PathTimes()
    times.sample(relay.key, .milliseconds(120))
    let current = try #require(times.score(relay, at: now))
    let isWorthMoving = { (rttMs: Double, penaltyMs: Int) in
      times.isWorthMoving(
        to: PathRef(key: region.key, relay: true, penaltyMs: penaltyMs), rttMs: rttMs, from: current, at: now)
    }
    // Scores of 42, 21 and 14: only the last is better by 25.
    #expect(!isWorthMoving(60, 0))
    #expect(isWorthMoving(40, 0))
    #expect(!isWorthMoving(40, 5))
    // What the session knows of the relay itself counts as well.
    times.failed(region.key, at: now)
    #expect(!isWorthMoving(40, 0))
  }

  @Test func holdsSlowPingsBackOnlyForAComparisonTheyAskedFor() {
    let t0 = ContinuousClock.now
    var schedule = CompareSchedule()
    #expect(schedule.slowGap == .seconds(120))
    // One that something else asked for, as after connecting.
    schedule.started(at: t0)
    let first = schedule.slowPingDelay(since: t0 + .seconds(1), at: t0 + .seconds(2))
    #expect(first == .zero)

    schedule.started(at: t0 + .seconds(2))
    let since = t0 + .seconds(31)
    let after30 = schedule.slowPingDelay(since: since, at: t0 + .seconds(32))
    #expect(after30 == .seconds(90))
    let after119 = schedule.slowPingDelay(since: since, at: t0 + .seconds(121))
    #expect(after119 == .seconds(1))
    // One begun after the first of the two went may not have known of them.
    let meanwhile = schedule.slowPingDelay(since: t0 + .seconds(1), at: t0 + .seconds(3))
    #expect(meanwhile == .zero)
    #expect(schedule.immediateDelay() == .zero)

    // The gap starts again from the next, but from none that came between.
    schedule.started(at: t0 + .seconds(122))
    schedule.started(at: t0 + .seconds(182))
    let again = schedule.slowPingDelay(since: t0 + .seconds(183), at: t0 + .seconds(183))
    #expect(again == .seconds(59))
  }

  @Test func identifiesPrivateLANAndPublicDirectAddressesForCellularFiltering() {
    // 私有 IPv4、链路本地、回环、ULA IPv6、链路本地 IPv6、IPv4 映射私网与 .local 域名均跳过
    for host in [
      "10.0.0.1", "172.16.0.5", "172.31.255.254", "192.168.1.20", "169.254.10.2", "127.0.0.1",
      "fd12:3456:789a::1", "fc00::1", "fe80::1%en0", "[fd00::42]", "::1", "::ffff:192.168.1.8",
      "studio.local", "Studio.LOCAL.", "localhost",
    ] {
      #expect(DirectAddress(host: host, port: 47123).isPrivateLAN == true, "预期 \(host) 被识别为私有局域网地址")
    }

    // 公网 IPv4、非私有 172 段、公网 IPv6、公网域名均保留直连尝试
    for host in [
      "203.0.113.7", "172.15.0.1", "172.32.0.1", "1.1.1.1", "2606:4700:4700::1111", "frp.example.com",
    ] {
      #expect(DirectAddress(host: host, port: 47123).isPrivateLAN == false, "预期 \(host) 保留为公网地址")
    }
  }

  @Test func doubtsAPathThatOnlyItsLastHandshakeKeptFromWinning() {
    var times = PathTimes()
    for _ in 0..<3 { times.sample(relay.key, .milliseconds(300)) }
    for ms in [40, 900] { times.sample(region.key, .milliseconds(ms)) }
    #expect(!times.shouldMove(from: relay, to: region, failing: false))
    let doubted = times.doubt(region, from: relay)
    #expect(doubted)
    #expect(times.inDoubt(region.key) && times.doubtsRelay)
    #expect(times.rtt(region.key) == 40)
    // The faster of the two counts, and there is nothing left to doubt.
    times.sample(region.key, .milliseconds(1200))
    #expect(times.rtt(region.key) == 470)
    #expect(!times.inDoubt(region.key) && !times.doubtsRelay)
  }

  @Test func doubtsAPathNeverTimedBeforeButNoneThatWasNoBetter() {
    var times = PathTimes()
    times.sample(relay.key, .milliseconds(300))
    times.sample(direct.key, .milliseconds(900))
    let untimed = times.doubt(direct, from: relay)
    #expect(untimed)
    #expect(times.rtt(direct.key) == nil)
    #expect(!times.doubtsRelay)
    for ms in [290, 900] { times.sample(region.key, .milliseconds(ms)) }
    let slower = times.doubt(region, from: relay)
    #expect(!slower)
    #expect(times.rtt(region.key) == 595)
    // Without a round trip on either there is nothing to go by.
    let unknown = times.doubt(PathRef(key: "relay a", relay: true), from: relay)
    #expect(!unknown)
    let fromUnknown = times.doubt(region, from: PathRef(key: "relay b", relay: true))
    #expect(!fromUnknown)
  }
}

@Suite struct PathChecks {
  private let key = "relay https://relay.kettu.sh"
  private let t0 = ContinuousClock.now

  /// The path's round trips and the pings that time it.
  private final class Timed {
    var times = PathTimes()
    var pings: PathPings

    /// A path that took each of `samples` in milliseconds before.
    init(_ key: String, _ samples: [Int]) {
      pings = PathPings(key: key)
      for ms in samples { times.sample(key, .milliseconds(ms)) }
    }

    func begin(at now: ContinuousClock.Instant) -> PathPings.Step { pings.begin(&times, at: now) }
    func answered(at now: ContinuousClock.Instant) -> PathPings.Step { pings.answered(&times, at: now) }
    func unanswered(_ check: PathPings.Check) -> PathPings.Step { pings.unanswered(check, &times) }
  }

  /// The check that a ping of `ms` sent at `t0` starts.
  private func slowPing(_ ms: Int, on path: Timed) -> PathPings.Check {
    let check = PathPings.Check(sentAt: t0, rtt: .milliseconds(ms))
    path.pings.pinged(at: t0)
    #expect(
      path.answered(at: t0 + .milliseconds(ms)) == .check(check, limit: .milliseconds(ms)))
    return check
  }

  @Test func countsTheQuickPingAfterASlowOne() {
    let path = Timed(key, [40, 40, 40])
    let check = slowPing(500, on: path)
    #expect(path.pings.checking == check)
    #expect(path.answered(at: t0 + .milliseconds(545)) == .nothing)
    #expect(path.pings.checking == nil)
    #expect(path.times.rtt(key) == 40)
    #expect(path.times.jitterPenalty(key) == 0)
    // Its time is over, which says nothing any more.
    #expect(path.unanswered(check) == .nothing)
  }

  @Test func saysWhenTwoPingsInARowWereSlow() {
    let path = Timed(key, [40])
    _ = slowPing(500, on: path)
    #expect(path.answered(at: t0 + .milliseconds(800)) == .slow(since: t0))
    #expect(path.times.rtt(key) == 170)
  }

  @Test func takesASecondPingWithoutAnAnswerForAsSlowAsTheFirst() {
    let path = Timed(key, [40])
    let check = slowPing(500, on: path)
    #expect(path.unanswered(check) == .slow(since: t0))
    #expect(path.times.rtt(key) == 270)
    #expect(path.answered(at: t0 + .seconds(9)) == .nothing)
    #expect(path.times.rtt(key) == 270)
  }

  @Test func countsNoMoreThanTheFirstTookForAnAnswerThatComesAfterSleep() {
    let path = Timed(key, [40])
    _ = slowPing(500, on: path)
    #expect(path.answered(at: t0 + .seconds(3600)) == .slow(since: t0))
    #expect(path.times.rtt(key) == 270)
  }

  @Test func checksTheHandshakeASessionBeginsWith() {
    let path = Timed(key, [])
    #expect(path.begin(at: t0) == .nothing)
    path.times.sample(key, .milliseconds(900))
    let check = PathPings.Check(sentAt: t0, rtt: .milliseconds(900), isHandshake: true)
    #expect(path.begin(at: t0) == .check(check, limit: .milliseconds(900)))
    #expect(path.times.rtt(key) == nil)
    // A heartbeat meanwhile takes nothing from the check.
    path.pings.pinged(at: t0 + .milliseconds(100))
    #expect(path.answered(at: t0 + .milliseconds(150)) == .nothing)
    #expect(path.times.rtt(key) == 150)
  }

  @Test func recordsNothingOnceTheSessionLeftThePath() {
    let path = Timed(key, [40, 40, 40])
    let check = slowPing(500, on: path)
    path.pings.stop()
    #expect(path.unanswered(check) == .nothing)
    #expect(path.answered(at: t0 + .seconds(2)) == .nothing)
    #expect(path.times.jitterPenalty(key) == 0)
  }

  @Test func findsThePathSlowOnceItHasRisenFromWhereTheSessionSettled() {
    let path = Pinging([150])
    path.begin()
    path.answered(in: 150)
    // Less than half as long again is no rise, and neither one ping nor two show one.
    for ms in [220, 220, 220, 220, 220, 290, 290] { path.ping(ms) }
    #expect(path.slow == [])
    let since = path.ping(290)
    #expect(path.slow == [since])

    // It has until a comparison leaves the session there, and may rise again from then on.
    path.ping(290)
    #expect(path.slow.count == 2)
    path.times.settled(path.key)
    for ms in [290, 290, 290, 430, 430, 430] { path.ping(ms) }
    #expect(path.slow.count == 2)
    for ms in [440, 440, 440] { path.ping(ms) }
    #expect(path.slow.count == 3)
  }

  @Test func risesFromWhereAComparisonLeftItHoweverLowItsMedianGetsByChance() {
    var times = PathTimes()
    func samples(_ ms: Int, _ count: Int) { for _ in 0..<count { times.sample(key, .milliseconds(ms)) } }
    samples(100, 5)
    times.began(key)
    samples(160, 3)
    #expect(times.hasRisen(key))
    times.settled(key)
    #expect(!times.hasRisen(key))

    // Three quick ones are chance, so 160 ms is no rise after them either.
    samples(100, 3)
    times.settled(key)
    samples(160, 3)
    #expect(!times.hasRisen(key))

    // Five are not: the path is as fast as it was.
    samples(100, 5)
    times.settled(key)
    samples(160, 3)
    #expect(times.hasRisen(key))

    // Nor is what it took on another session's time anything to go by.
    times.began(key)
    samples(100, 3)
    times.began(key)
    samples(160, 3)
    #expect(times.hasRisen(key))
  }

  @Test func takesNoJitterOfANearPathForARise() {
    let path = Pinging([20])
    path.begin()
    path.answered(in: 20)
    for ms in [38, 38, 38, 55, 55, 55, 55] { path.ping(ms) }
    #expect(path.times.rtt(path.key) == 55)
    #expect(path.slow == [])
  }

  @Test func learnsNothingFromAnAnswerThatWaitedBehindSomethingLong() {
    let path = Pinging([40, 40, 40])
    // It came while the ping was out, or shortly before.
    path.pings.pinged(at: path.clock.now)
    path.hold()
    path.answered(in: 500)
    path.hold()
    path.clock.pass(.milliseconds(1999))
    path.ping(500)
    #expect(path.checks == 0)

    // Or while a slow one was checked, whose own answer may have waited just as well.
    path.clock.pass(PathPings.holdTime)
    path.ping(500)
    #expect(path.checks == 1)
    path.hold()
    path.answered(in: 400)
    #expect(path.times.rtt(path.key) == 40)
    #expect(path.times.jitterPenalty(path.key) == 0)
    #expect(path.slow == [])

    // Once that is over, two slow ones are the path's again.
    path.clock.pass(PathPings.holdTime)
    path.ping(500)
    path.answered(in: 400)
    #expect(path.slow.count == 1)
  }

  @Test func goesByTheHandshakeOfANewPathWhenTheCheckOfItIsHeldUp() {
    let fresh = Pinging([90])
    fresh.begin()
    fresh.hold()
    fresh.clock.pass(.milliseconds(90))
    #expect(fresh.times.rtt(fresh.key) == 90)

    // One that was held up itself is found out all the same.
    let stalled = Pinging([900])
    stalled.begin()
    stalled.hold()
    stalled.answered(in: 110)
    #expect(stalled.times.rtt(stalled.key) == 110)

    // A path known to be faster is not taken for slow.
    let known = Pinging([40, 40, 40, 900])
    known.begin()
    known.hold()
    known.answered(in: 400)
    #expect(known.times.jitterPenalty(known.key) == 0)
    #expect([fresh.slow, stalled.slow, known.slow] == [[], [], []])
  }
}

/// Time that passes only when a test lets it, with what is due in it.
private final class StepClock {
  private(set) var now = ContinuousClock.now
  private var due: [(at: ContinuousClock.Instant, id: Int, run: () -> Void)] = []
  private var lastId = 0

  func after(_ delay: Duration, _ run: @escaping () -> Void) {
    lastId += 1
    let at = now + delay
    // Of what is due at once, the first asked for goes first.
    due.insert((at, lastId, run), at: due.firstIndex { $0.at > at } ?? due.endIndex)
  }

  func every(_ gap: Duration, until end: ContinuousClock.Instant? = nil, _ run: @escaping () -> Void) {
    after(gap) { [unowned self] in
      if let end, now >= end { return }
      run()
      every(gap, until: end, run)
    }
  }

  func pass(_ time: Duration) {
    let end = now + time
    while let next = due.first, next.at <= end {
      due.removeFirst()
      now = next.at
      next.run()
    }
    now = end
  }
}

/// The pings on a path that took `samples` before, answered when a test says.
private final class Pinging {
  let key = "relay here"
  let clock = StepClock()
  var times = PathTimes()
  var pings: PathPings
  /// How many slow ones, or handshakes, were checked, and since when any two in a row were slow or
  /// the path had risen.
  private(set) var checks = 0
  private(set) var slow: [ContinuousClock.Instant] = []

  init(_ samples: [Int]) {
    pings = PathPings(key: key)
    for ms in samples { times.sample(key, .milliseconds(ms)) }
  }

  func begin() { take(pings.begin(&times, at: clock.now)) }
  func hold() { pings.hold(at: clock.now) }

  func answered(in ms: Int) {
    clock.pass(.milliseconds(ms))
    take(pings.answered(&times, at: clock.now))
  }

  /// A ping goes now, whose answer comes after `ms`.
  @discardableResult func ping(_ ms: Int) -> ContinuousClock.Instant {
    let since = clock.now
    pings.pinged(at: since)
    answered(in: ms)
    return since
  }

  private func take(_ step: PathPings.Step) {
    switch step {
    case .nothing: break
    case .check(let check, let limit):
      checks += 1
      clock.after(limit) { [unowned self] in take(pings.unanswered(check, &times)) }
    case .slow(let since): slow.append(since)
    }
  }
}

/// A session on a relay beside another one, its heartbeat, pings and comparisons wired as
/// `RemoteChannel` wires them, with a host that sends something every `everyMs` when given.
private final class SlowingSession {
  private static let (quiet, answer) = (Duration.seconds(10), Duration.seconds(5))
  private let here = PathRef(key: "relay here", relay: true)
  private let there = PathRef(key: "relay there", relay: true)

  let clock = StepClock()
  let began: ContinuousClock.Instant
  /// What a ping takes, and how much longer the next one does.
  var ms: Int
  var extraMs = 0
  /// Whether the host stopped answering.
  var hangs = false
  private(set) var compared = 0
  private(set) var moved = false
  /// When each ping of the heartbeat went, and when the connection was given up, in milliseconds.
  private(set) var pinged: [Int] = []
  private(set) var givenUpAt: Int?

  private let other: Int
  private var times = PathTimes()
  private var pings: PathPings
  private var schedule = CompareSchedule()
  private var steady: SteadyPings
  private var heardAt: ContinuousClock.Instant
  private var quietPingAt: ContinuousClock.Instant?
  private var lastAnswer: ContinuousClock.Instant
  private var compareAt: ContinuousClock.Instant?

  init(_ ms: Int, beside other: Int, hearing everyMs: Int = 0) {
    self.ms = ms
    self.other = other
    began = clock.now
    pings = PathPings(key: here.key)
    steady = SteadyPings(at: began)
    (heardAt, lastAnswer) = (began, began)
    times.sample(here.key, .milliseconds(ms), at: began)
    take(pings.begin(&times, at: began))
    clock.after(Self.quiet) { [unowned self] in check() }
    if everyMs > 0 { clock.every(.milliseconds(everyMs)) { [unowned self] in hear() } }
  }

  var sinceBegan: Int { Int((clock.now - began) / .milliseconds(1)) }

  /// The host sends something, unless it hangs.
  func hear() {
    guard !hangs else { return }
    heardAt = clock.now
    steady.heard(at: heardAt)
  }

  func hold() { pings.hold(at: clock.now) }

  /// A ping goes, whose answer comes after that to the one before.
  private func send() {
    lastAnswer = max(lastAnswer, clock.now + .milliseconds(ms + extraMs))
    extraMs = 0
    clock.after(lastAnswer - clock.now) { [unowned self] in
      guard !hangs else { return }
      hear()
      take(pings.answered(&times, at: clock.now))
    }
  }

  private func take(_ step: PathPings.Step) {
    switch step {
    case .nothing: break
    case .check(let check, let limit):
      send()
      clock.after(limit) { [unowned self] in take(pings.unanswered(check, &times, at: clock.now)) }
    case .slow(let since):
      // RemoteChannel.timePath gives a rise its own gap, even when two pings were slow.
      let now = clock.now
      let delay = times.hasRisen(here.key, at: now)
        ? schedule.worseDelay(since: since, at: now)
        : schedule.slowPingDelay(since: since, at: now)
      compare(after: delay)
    }
  }

  private func compare(after delay: Duration) {
    let at = clock.now + delay
    if let compareAt, compareAt <= at { return }
    compareAt = at
    clock.after(delay) { [unowned self] in
      guard compareAt == at else { return }
      compareAt = nil
      schedule.started(at: clock.now)
      compared += 1
      clock.after(.milliseconds(other)) { [unowned self] in
        times.sample(there.key, .milliseconds(other), at: clock.now)
        if times.shouldMove(from: here, to: there, failing: false, at: clock.now) {
          moved = true
        } else {
          times.settled(here.key, at: clock.now)
        }
      }
    }
  }

  /// The heartbeat's check: a quiet host is pinged, and given up without an answer.
  private func check() {
    let now = clock.now
    if let pingedAt = quietPingAt, heardAt < pingedAt {
      givenUpAt = sinceBegan
      return
    }
    quietPingAt = nil
    if now >= heardAt + Self.quiet {
      quietPingAt = now
      ping()
      return clock.after(Self.answer) { [unowned self] in check() }
    }
    if let due = steady.due(after: Self.quiet), now >= due { ping() }
    let quiet = heardAt + Self.quiet
    let next = steady.due(after: Self.quiet).map { min($0, quiet) } ?? quiet
    clock.after(next - now) { [unowned self] in check() }
  }

  private func ping() {
    guard steady.pinged() else { return }
    pinged.append(sinceBegan)
    pings.pinged(&times, at: clock.now)
    send()
  }
}

/// How soon a session leaves a relay that gets slower, though the host keeps sending: with the same
/// numbers as the hosts' `paths.test.ts` and `keepalive.test.ts`.
@Suite struct SlowingPaths {
  /// The most seconds until the session moves, its path changing at any time between two pings.
  private func slowestMove(to ms: Int, _ make: () -> SlowingSession) -> Int {
    (0..<12).map { second in
      let session = make()
      session.clock.pass(.seconds(300 + second))
      #expect(session.compared == 0 && !session.moved)
      session.ms = ms
      var waited = 0
      while !session.moved, waited < 300 {
        session.clock.pass(.seconds(1))
        waited += 1
      }
      return waited
    }.max()!
  }

  @Test(arguments: [0, 2_000, 8_000])
  func leavesWithin15SecondsOneThatSlowsWhateverIsHeard(everyMs: Int) {
    #expect(slowestMove(to: 400) { SlowingSession(60, beside: 90, hearing: everyMs) } <= 15)
  }

  @Test(arguments: [0, 2_000, 8_000])
  func leavesWithin40SecondsOneThatTakesLessThanTwiceAsLong(everyMs: Int) {
    #expect(slowestMove(to: 290) { SlowingSession(150, beside: 120, hearing: everyMs) } <= 40)
  }

  @Test func triesAnotherRelayOnceWhenItsOwnGotSlowerForGood() {
    let session = SlowingSession(100, beside: 160, hearing: 2_000)
    session.clock.pass(.seconds(60))
    session.ms = 170
    session.clock.pass(.seconds(1_200))
    #expect(session.compared == 1 && !session.moved)
  }

  @Test(arguments: [0, 2_000])
  func staysForASlowPingNowAndThen(everyMs: Int) {
    let session = SlowingSession(60, beside: 20, hearing: everyMs)
    for interval in 1...60 {
      session.extraMs = 500
      session.clock.pass(.seconds(30))
      // The third and fifth delays each raise the baseline. Neither waits for the 120 s slow-ping gap.
      if interval == 4 { #expect(session.compared == 1) }
      if interval == 5 { #expect(session.compared == 2) }
    }
    // Compare as repeated delays become apparent, but stay without a known better line.
    #expect(session.compared == 2 && !session.moved)
  }

  /// A long message or a picture comes, or the host pings as it does while it takes one.
  @Test(arguments: [500, 1_500])
  func staysWhilePingsWaitBehindSomethingLong(everyMs: Int) {
    for second in 0..<12 {
      let session = SlowingSession(60, beside: 20, hearing: 2_000)
      session.clock.pass(.seconds(60 + second))
      session.ms = 1_200
      session.clock.every(.milliseconds(everyMs), until: session.clock.now + .seconds(60)) {
        session.hear()
        session.hold()
      }
      session.clock.pass(.seconds(60))
      session.ms = 60
      session.clock.pass(.seconds(60))
      #expect(session.compared == 0 && !session.moved)
    }
  }

  @Test func pingsAHostThatKeepsSendingEveryTenSeconds() {
    let session = SlowingSession(50, beside: 50, hearing: 100)
    session.clock.pass(.seconds(61))
    #expect(session.pinged.count == 6)
  }

  /// Also when an answer comes a moment after the host was quiet for long enough to be asked.
  @Test(arguments: [50, 60])
  func pingsAnIdleHostNoMoreOftenThanItLooksForASignOfLife(ms: Int) {
    let session = SlowingSession(50, beside: 50)
    session.clock.pass(.seconds(1))
    session.ms = ms
    session.clock.pass(.seconds(599))
    // Each goes ten seconds after the answer to the one before.
    #expect(session.pinged == (0..<59).map { 10_000 + $0 * (10_000 + ms) })
  }

  @Test func givesUpAHostThatStopsWhileItSendsAsSoonAsAnyOther() {
    for second in 0..<12 {
      let session = SlowingSession(50, beside: 50, hearing: 500)
      session.clock.pass(.seconds(60 + second))
      session.hangs = true
      session.clock.pass(.seconds(30))
      #expect(session.givenUpAt == 75_000 + second * 1_000)
    }
  }
}

@Suite struct PathLoadTests {
  let near = PathRef(key: "relay near", relay: true)
  let steady = PathRef(key: "relay steady", relay: true)
  let direct = PathRef(key: "direct lan", relay: false)
  let now = ContinuousClock.now

  @Test func matchesDesktopScoresInSampleOrder() {
    let cases: [([Int], Bool, Int, Int, Int, Double)] = [
      ([35, 35, 35, 35, 35], true, 0, 0, 0, 12.25),
      ([35, 35, 35, 35, 35], true, 150, 0, 0, 162.25),
      ([140, 140, 140, 140, 140], true, 0, 0, 0, 49),
      ([30, 30, 30, 30, 210], true, 0, 0, 0, 60.5),
      ([100], false, 400, 0, 0, 29.1666666667),
      ([35, 35, 35, 35, 35], true, 0, 1, 0, 132.25),
      ([20, 20, 20, 20, 900], true, 0, 0, 0, 307),
      ([230, 230, 230, 230, 230], true, 0, 0, 3, 312.5),
      ([230, 230, 230, 230, 230], true, 0, 0, 4, 372.5),
      ([25, 25, 25, 25, 25], true, 0, 0, 3, 68.75),
    ]
    for (values, relay, penalty, failures, held, expected) in cases {
      let path = PathRef(key: "path", relay: relay, penaltyMs: penalty)
      var times = PathTimes()
      for i in 0..<(held >= 3 ? 20 : values.count) {
        let ms = values[i % values.count]
        let first = held >= 3 && i % 5 == 4 && i / 5 < held ? ms + 400 : ms
        times.sample(path.key, .milliseconds(ms), first: .milliseconds(first), at: now)
      }
      for _ in 0..<failures { times.failed(path.key, at: now) }
      #expect(abs((times.score(path, at: now) ?? -1) - expected) < 0.000001)
    }
  }

  @Test func leavesTheShorterRelayWhenFifteenPercentAreHeldUp() {
    var times = PathTimes()
    for i in 1...20 {
      let first = i % 6 == 0 ? 630 : 230
      times.sample(near.key, .milliseconds(230), first: .milliseconds(first), at: now)
      times.sample(steady.key, .milliseconds(300), at: now)
    }
    #expect(times.rank([near, steady], at: now).first == steady)
    #expect(times.shouldMove(from: near, to: steady, failing: false, at: now))
    #expect(times.extraWait(near.key, at: now + .seconds(3601)) == nil)
    times.networkChanged()
    #expect(times.extraWait(near.key, at: now) == nil)
    times.sample(near.key, .milliseconds(50), at: now)
    #expect(times.rtt(near.key) == 50)
  }

  @Test func limitsCarriersAfterFilteringAndKeepsTheRelayOrderOnTies() {
    var times = PathTimes()
    times.carries("relay current", 18 * 1024, at: now)
    times.carries("relay standby", 300 * 1024, at: now)
    times.carries("relay slow", 10 * 1024, seen: 10 * 1024, at: now)
    times.carries("relay hk", 286 * 1024, at: now)
    let origins = ["current", "standby", "slow", "one", "one", "two", "hk"]
    func candidates(after seconds: Int) -> [String] {
      times.carriers(origins, current: "relay current", standby: "relay standby", at: now + .seconds(seconds))
    }
    #expect(candidates(after: 0) == ["hk", "one"])
    #expect(candidates(after: 600) == ["hk", "slow"])
    #expect(candidates(after: 3600) == ["slow", "one"])
  }

  @Test func carriesTheBacklogAndReturnsOnlyWhenDemandSubsides() {
    var times = PathTimes()
    times.sample(direct.key, .milliseconds(230), at: now)
    times.sample(steady.key, .milliseconds(520), at: now)
    times.carries(direct.key, 18 * 1024, at: now)
    times.carries(steady.key, 286 * 1024, at: now)
    let next = times.shouldCarry(from: direct, paths: [steady], lastedMs: 20_000, at: now)
    #expect(next == steady)
    times.moved(from: direct.key, to: steady.key, backlog: true, at: now)
    for minute in 1...35 {
      let at = now + .seconds(minute * 60)
      times.needs(24 * 1024, at: at)
      times.carries(direct.key, 18 * 1024, at: at)
      #expect(!times.shouldMove(from: steady, to: direct, failing: false, at: at))
    }
    #expect(!times.shouldMove(from: steady, to: direct, failing: false, at: now + .seconds(64 * 60)))
    #expect(times.shouldMove(from: steady, to: direct, failing: false, at: now + .seconds(65 * 60)))
  }

  @Test func needsALargerGainForHalfAnHourUnlessThePathFails() {
    var times = PathTimes()
    times.sample(near.key, .milliseconds(230), at: now)
    times.sample(steady.key, .milliseconds(300), at: now)
    times.moved(from: near.key, to: steady.key, backlog: false, at: now)
    #expect(!times.shouldMove(from: steady, to: near, failing: false, at: now + .seconds(1799)))
    #expect(times.shouldMove(from: steady, to: near, failing: true, at: now))
    #expect(times.shouldMove(from: steady, to: near, failing: false, at: now + .seconds(1800)))
    times.networkChanged(at: now)
    #expect(times.shouldMove(from: steady, to: near, failing: false, at: now))
  }

  @Test func movesAtMostThriceAnHourBetweenTwoBadLines() {
    var times = PathTimes()
    var current = direct
    var moves = 0
    for second in stride(from: 0, to: 3600, by: 10) {
      let at = now + .seconds(second)
      times.needs(20 * 1024, at: at)
      for (path, ms, kb, loss) in [(direct, 230, 18, 15), (near, 250, 30, 17)] {
        let first = (second / 10 * loss) % 100 < loss ? ms + 400 : ms
        times.sample(path.key, .milliseconds(ms), first: .milliseconds(first), at: at)
        times.carries(path.key, Double(kb * 1024), at: at)
      }
      let other = current == direct ? near : direct
      let backlog = current == direct && second >= 20
      let leave = backlog
        ? times.shouldCarry(from: current, paths: [other], lastedMs: Double(second * 1000), at: at) != nil
        : times.shouldMove(from: current, to: other, failing: false, at: at)
      if leave {
        times.moved(from: current.key, to: other.key, backlog: backlog, at: at)
        current = other
        moves += 1
      }
    }
    #expect((1...3).contains(moves))
  }

  @Test func onlyLightOutputLetsTwoSlowPingsTimeThePath() {
    var times = PathTimes()
    times.sample(near.key, .milliseconds(40), at: now)
    var pings = PathPings(key: near.key)
    // One small output frame every 20 ms for a second, plus the pong, before a steady rate is known.
    pings.pinged(&times, at: now)
    pings.received(51 * 272)
    #expect(pings.answered(&times, at: now + .seconds(1)) == .nothing)
    #expect(times.rtt(near.key) == 40)

    // The same delay with only one frame every 100 ms warrants a second ping.
    let sent = now + .seconds(1)
    pings.pinged(&times, at: sent)
    pings.received(11 * 272)
    let check = PathPings.Check(sentAt: sent, rtt: .seconds(1))
    #expect(pings.answered(&times, at: sent + .seconds(1)) == .check(check, limit: .seconds(1)))
    pings.received(11 * 272)
    #expect(pings.answered(&times, at: sent + .seconds(2)) == .slow(since: sent))
  }

  @Test func infersBacklogAndIgnoresSlowerLoadedAnswers() {
    var times = PathTimes()
    times.sample(near.key, .milliseconds(230), at: now)
    var pings = PathPings(key: near.key)
    for second in [0, 10, 20] {
      let at = now + .seconds(second)
      pings.pinged(&times, at: at)
      pings.received(8192)
      #expect(pings.answered(&times, at: at + .milliseconds(630)) == .nothing)
    }
    #expect(times.rtt(near.key) == 230)
    #expect(pings.backlogMs(times, at: now + .seconds(21)) == 20_630)
    times.sample(steady.key, .milliseconds(300), at: now)
    #expect(times.shouldCarry(from: near, paths: [steady], lastedMs: 59_999, at: now) == nil)
    #expect(times.shouldCarry(from: near, paths: [steady], lastedMs: 60_000, at: now) == steady)
    pings.pinged(&times, at: now + .seconds(30))
    pings.received(8192)
    _ = pings.answered(&times, behind: 0, at: now + .milliseconds(30_100))
    #expect(times.rtt(near.key) == 165)
    #expect(pings.backlogMs(times) == 0)
  }
}

@Suite struct PathTrialTests {
  let start = ContinuousClock.now

  @Test func decodesOnlyValidOptionalPongFields() {
    #expect(PathTrial.behind(["behind": 230]) == 230)
    #expect(PathTrial.behind(["behind": -1]) == nil)
    #expect(PathTrial.behind(["behind": "100"]) == nil)
    #expect(PathTrial.behind(["behind": true]) == nil)
    #expect(PathTrial.isPadded(["pad": "x"]))
    #expect(!PathTrial.isPadded(["pad": 1]))
  }

  @Test func measuresOnlyIndependentDelaysAndStopsAtForty() {
    var trial = PathTrial.Timing(handshakeMs: 200)
    for i in 0..<3 {
      let sent = trial.ask(at: start + .milliseconds(i * 100))
      #expect(sent)
    }
    let paused = trial.ask(at: start + .milliseconds(400))
    #expect(!paused)
    for _ in 0..<3 { _ = trial.answered(at: start + .milliseconds(600)) }
    #expect(trial.took == [200, 600])
    for i in 3..<40 {
      let now = start + .milliseconds(i * 300)
      let sent = trial.ask(at: now)
      #expect(sent)
      let done = trial.answered(at: now + .milliseconds(200))
      #expect(done == (i == 39))
    }
    let another = trial.ask(at: start + .seconds(20))
    #expect(!another)
    #expect(PathTrial.timedMs == .seconds(6))
  }

  @Test func stopsEarlyOnASteadyLineAndCountsASilentOneOnce() {
    var trial = PathTrial.Timing(handshakeMs: 50)
    for i in 0..<19 {
      let now = start + .milliseconds(i * 100)
      _ = trial.ask(at: now)
      let done = trial.answered(at: now + .milliseconds(50))
      #expect(done == (i == 18))
    }
    var silent = PathTrial.Timing(handshakeMs: 230)
    _ = silent.ask(at: start)
    _ = silent.ask(at: start + .milliseconds(100))
    #expect(silent.finished(at: start + .seconds(6)) == [230, 6_000])
  }

  @Test func measuresWhatArrivedByTheDeadline() {
    #expect(PathTrial.trialPads == [1, 16384, 16384, 16384, 16384])
    #expect(PathTrial.trialTimeoutMs == .seconds(5))
    let result = PathTrial.capacity(bytes: 35_200, tookMs: 5_000, rtt: 200)
    #expect(result.likely == 8_000)
    #expect(abs(result.seen - 7333.333333) < 0.00001)
  }

  @Test func latePaddedAnswersCannotAnswerTheNextTrial() async {
    let pings = PaddedPings()
    let first = pings.listen()
    pings.asked()
    first.continuation.finish()
    let second = pings.listen()
    pings.asked()
    pings.received(272)
    pings.answered()
    pings.received(272)
    pings.answered()
    pings.close()
    var bytes: [Int] = []
    for await event in second.stream {
      if case .answer(let count) = event { bytes.append(count) }
    }
    #expect(bytes == [544])
  }
}
