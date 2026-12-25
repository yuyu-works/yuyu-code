import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A race whose ways end as planned, in a time of its own that counts milliseconds.
private struct Play {
  /// How a try ends, so long after it began.
  indirect enum End: Sendable {
    case through(Int)
    case fails(Int)
    case breaks(Int)
    case hangs
    /// Somebody is asked once it is the relays' turn, answers so long after, and it goes on from there.
    case asks(Int, End)
  }

  /// The tries of each way, the last one for all after it. A way without any is not there.
  let plan: [RDViewerWay: [End]]
  private var race: RDViewerRace
  private var due: [(at: Int, way: RDViewerWay, end: End)] = []
  private var question: (way: RDViewerWay, after: Int, then: End)?
  private(set) var now = 0
  private(set) var started: [RDViewerWay: [Int]] = [:]
  private(set) var relaysTurn: Int?
  private(set) var isOver = false

  init(_ plan: [RDViewerWay: [End]], last: RDViewerWay? = nil, isRelayed: Bool = false, punchFailed: Bool = false) {
    self.plan = plan
    race = RDViewerRace(ways: Set(plan.keys), last: last, isRelayed: isRelayed, punchFailed: punchFailed)
  }

  /// Goes on until the desktop takes a way, none is left or it is `end`.
  mutating func run(until end: Int = 120_000) -> RDViewerWay? {
    while true {
      let step = race.step(at: .milliseconds(now))
      for way in step.start {
        started[way, default: []].append(now)
        let ends = plan[way] ?? []
        begin(ends[min(race.tries(of: way), ends.count) - 1], of: way)
      }
      if race.isRelaysTurn, asks() { continue }
      if let way = step.use { return way }
      isOver = step.isOver
      let next = (due.map(\.at) + [step.again.map { Int($0 / .milliseconds(1)) }].compactMap(\.self)).min()
      guard !isOver, let next, next <= end else { return nil }
      now = next
      let ended = due.filter { $0.at == now }
      due.removeAll { $0.at == now }
      for one in ended { finish(one.end, of: one.way) }
    }
  }

  /// The line of the way in use goes while the desktop opens on it.
  mutating func breaks(_ way: RDViewerWay, after: Int) {
    now += after
    race.failed(way, broke: true, at: .milliseconds(now))
  }

  private mutating func begin(_ end: End, of way: RDViewerWay) {
    switch end {
    case .through(let after), .fails(let after), .breaks(let after): due.append((now + after, way, end))
    case .hangs: break
    case .asks(let after, let then): question = (way, after, then)
    }
  }

  /// Whether somebody is asked now, which the race is to know of.
  private mutating func asks() -> Bool {
    if relaysTurn == nil { relaysTurn = now }
    guard let question else { return false }
    self.question = nil
    race.isAsking = true
    due.append((now + question.after, question.way, .asks(0, question.then)))
    return true
  }

  private mutating func finish(_ end: End, of way: RDViewerWay) {
    switch end {
    case .through: race.gotThrough(way, at: .milliseconds(now))
    case .fails: race.failed(way, at: .milliseconds(now))
    case .breaks: race.failed(way, broke: true, at: .milliseconds(now))
    case .hangs: break
    case .asks(_, let then):
      race.isAsking = false
      begin(then, of: way)
    }
  }
}

/// The names and numbers are those of the desktop app's own tests (`rd-viewer-session.test.ts`).
@Suite struct RDViewerRaceTests {
  @Test func usesTheComputersOwnAddressWithoutAPunchOrARelay() {
    var play = Play([.direct: [.through(100)], .punch: [.through(0)], .relay: [.through(0)], .node: [.through(0)]])
    #expect(play.run() == .direct)
    #expect(play.now == 100)
    #expect(play.started == [.direct: [0]])
  }

  struct Case: Sendable, CustomTestStringConvertible {
    let testDescription: String
    fileprivate let plan: [RDViewerWay: [Play.End]]
    var last: RDViewerWay?
    var isRelayed = false
    var punchFailed = false
    let takes: RDViewerWay
    let at: Int
  }

  @Test(arguments: [
    Case(
      testDescription: "a punch within its time, though a relay is there first",
      plan: [.direct: [.fails(50)], .punch: [.through(2000)], .node: [.through(500)]], takes: .punch, at: 2050),
    Case(
      testDescription: "a node once the punch had three seconds",
      plan: [.direct: [.fails(50)], .punch: [.hangs], .node: [.through(500)]], takes: .node, at: 3050),
    Case(
      testDescription: "a node as soon as the punch failed",
      plan: [.direct: [.fails(50)], .punch: [.fails(900)], .node: [.through(500)]], takes: .node, at: 950),
    Case(
      testDescription: "the user's own relay under the same rule, and before a node",
      plan: [.direct: [.fails(50)], .punch: [.hangs], .relay: [.through(500)], .node: [.through(400)]],
      takes: .relay, at: 3050),
    Case(
      testDescription: "a punch that is through while the computer itself does not answer",
      plan: [.direct: [.hangs], .punch: [.through(200)]], takes: .punch, at: 1500),
    Case(
      testDescription: "the computer itself when it answers a moment later",
      plan: [.direct: [.through(1400)], .punch: [.through(200)], .node: [.through(100)]], takes: .direct, at: 1400),
    Case(
      testDescription: "a node at once where nothing but it can be tried",
      plan: [.node: [.through(500)]], takes: .node, at: 500),
    Case(
      testDescription: "the node it came by before, at once",
      plan: [.direct: [.hangs], .punch: [.hangs], .node: [.through(500)]], last: .node, takes: .node, at: 500),
    Case(
      testDescription: "the punch it came by before, without waiting for the computer itself",
      plan: [.direct: [.hangs], .punch: [.through(200)]], last: .punch, takes: .punch, at: 200),
    Case(
      testDescription: "a better way than the one before when it is through first",
      plan: [.direct: [.through(100)], .punch: [.hangs], .node: [.through(500)]], last: .node, takes: .direct, at: 400),
    Case(
      testDescription: "another way when the one before is not there any more",
      plan: [.direct: [.hangs], .punch: [.through(200)]], last: .relay, takes: .punch, at: 200),
    Case(
      testDescription: "the punch at once for a computer whose session needs a relay",
      plan: [.direct: [.hangs], .punch: [.through(200)], .node: [.through(100)]], isRelayed: true,
      takes: .punch, at: 200),
    Case(
      testDescription: "a node at once where the last punch came to nothing",
      plan: [.direct: [.fails(50)], .punch: [.hangs], .node: [.through(500)]], punchFailed: true,
      takes: .node, at: 550),
    Case(
      testDescription: "the punch there all the same when it is through first",
      plan: [.direct: [.fails(50)], .punch: [.through(300)], .node: [.through(500)]], punchFailed: true,
      takes: .punch, at: 350),
  ])
  func takes(_ one: Case) {
    var play = Play(one.plan, last: one.last, isRelayed: one.isRelayed, punchFailed: one.punchFailed)
    #expect(play.run() == one.takes)
    #expect(play.now == one.at)
  }

  @Test func givesTheFirstWayAHeadStart() {
    let hang: [RDViewerWay: [Play.End]] = [.direct: [.hangs], .punch: [.hangs], .node: [.hangs]]
    for (last, isRelayed, starts) in [
      (nil, false, [RDViewerWay.direct: [0], .punch: [300], .node: [300]]),
      (nil, true, [.direct: [0], .punch: [0], .node: [0]]),
      (.direct, true, [.direct: [0], .punch: [0], .node: [0]]),
      (.node, true, [.direct: [300], .punch: [300], .node: [0]]),
    ] as [(RDViewerWay?, Bool, [RDViewerWay: [Int]])] {
      var play = Play(hang, last: last, isRelayed: isRelayed)
      #expect(play.run() == nil)
      #expect(play.started == starts, "\(String(describing: last)), relayed: \(isRelayed)")
      #expect(!play.isOver)
    }
    // Something may have it look again meanwhile.
    var race = RDViewerRace(ways: [.direct, .relay], isRelayed: false, punchFailed: false)
    #expect([0, 299, 300].map { race.step(at: .milliseconds($0)).start } == [[.direct], [], [.relay]])
  }

  @Test func goesOnWithTheNextWayWhenTheFirstBreaksWhileItOpens() {
    var play = Play([.direct: [.fails(50)], .punch: [.through(500)], .node: [.through(800)]])
    #expect(play.run() == .punch)
    play.breaks(.punch, after: 50)
    #expect(play.run() == .node)
    #expect(play.now == 850)
    #expect(play.started[.punch] == [50])
  }

  @Test func goesToTheNodeAgainWhenTheLineToItBreaks() {
    var play = Play([.direct: [.fails(50)], .punch: [.fails(900)], .node: [.breaks(1500), .through(500)]])
    #expect(play.run() == .node)
    #expect(play.started[.node] == [50, 2550])
    #expect(play.now == 3050)

    play = Play([.direct: [.fails(50)], .punch: [.fails(900)], .node: [.through(1000)]])
    #expect(play.run() == .node)
    play.breaks(.node, after: 100)
    #expect(play.run() == .node)
    #expect(play.started[.node] == [50, 2150])
  }

  @Test func leavesTheNodeOnceItStillBreaksAfterTwentySeconds() {
    var play = Play([.direct: [.fails(50)], .punch: [.fails(900)], .node: [.breaks(6000)]])
    #expect(play.run() == nil)
    #expect(play.isOver)
    #expect(play.started[.node] == [50, 7050, 15050])
    #expect(play.now == 21050)
  }

  @Test func takesARefusalAtItsWord() {
    var play = Play([.direct: [.fails(50)], .punch: [.fails(900)], .node: [.fails(100)]])
    #expect(play.run() == nil)
    #expect(play.isOver)
    #expect(play.started[.node] == [50])
    #expect(play.now == 950)
  }

  @Test func asksAboutANodeOnlyOnceThePunchHadItsTime() {
    for (punch, asked) in [
      (Play.End.hangs, 3050), (.fails(900), 950), (.through(2500), nil),
    ] as [(Play.End, Int?)] {
      var play = Play([.direct: [.fails(50)], .punch: [punch], .node: [.asks(10_000, .through(500))]])
      let way = play.run()
      #expect(play.relaysTurn == asked)
      #expect(way == (asked == nil ? .punch : .node))
      #expect(play.now == (asked.map { $0 + 10_500 } ?? 2550))
    }
    // The last picture's way starts first, which is no reason to ask before the others began.
    var play = Play([.direct: [.fails(50)], .node: [.asks(0, .through(500))]], last: .node)
    #expect(play.run() == .node)
    #expect(play.relaysTurn == 300)
    // The user's own relay needs no question, be it through or still on its way.
    for relay in [Play.End.through(500), .hangs] {
      play = Play([.direct: [.fails(50)], .punch: [.fails(100)], .relay: [relay], .node: [.asks(0, .through(0))]])
      _ = play.run()
      #expect(play.relaysTurn == nil)
    }
  }

  @Test func goesOnWithThePunchOnceTheNodeIsRefused() {
    var play = Play([.direct: [.fails(50)], .punch: [.through(8000)], .node: [.asks(1000, .fails(0))]])
    #expect(play.run() == .punch)
    #expect(play.now == 8050)
    #expect(play.started[.node] == [50])
  }

  @Test func punchesAgainWhileSomebodyIsAsked() {
    var play = Play([
      .direct: [.fails(50)], .punch: [.fails(900), .fails(700), .through(700)], .node: [.asks(60_000, .through(500))],
    ])
    #expect(play.run() == .punch)
    #expect(play.started[.punch] == [50, 10_950, 21_650])
    #expect(play.now == 22_350)

    // Nobody waits for one more once the answer is there.
    play = Play([.direct: [.fails(50)], .punch: [.fails(900)], .node: [.asks(5000, .fails(0))]])
    #expect(play.run() == nil)
    #expect(play.isOver)
    #expect(play.started[.punch] == [50])
  }
}

/// The dials themselves.
@Suite struct RDViewerDialTests {
  /// A way may get through just as it is given up, and its viewer would go on at the computer.
  @Test(arguments: [true, false]) func closesAWayThatComesTooLate(isOpen: Bool) async throws {
    let lanes = Mutex<[RDViewerWay: ClientDataLane]>([:])
    let dial = RDViewerDial(
      RDViewerRace(ways: [.punch, .relay], isRelayed: true, punchFailed: true), clock: DesktopClock().clock
    ) { _, attempt in
      // It is given up here, and gets through all the same.
      if attempt.way == .punch { try? await Task.sleep(for: .seconds(60)) }
      do {
        let lane = ClientDataLane(
          transport: MemoryTransport.pair().0, channel: NoiseChannel(ciphers: try connectedCiphers().device),
          routeKind: .ownRelay, welcomeVersion: 4, welcomeFeatures: [dataLaneFeature])
        lanes.withLock { $0[attempt.way] = lane }
        return .through(RDViewerDial.Path(way: attempt.way, viewerId: attempt.viewerId, lane: lane))
      } catch {
        return .refused(error)
      }
    }
    let path = try #require(try await dial.next())
    #expect(path.way == .relay)
    if isOpen { _ = dial.settle(on: path) } else { dial.close() }
    try await waitFor { lanes.withLock { $0[.punch] }?.isClosed == true }
    #expect(path.lane.isClosed == !isOpen)
    path.lane.close()
  }
}
