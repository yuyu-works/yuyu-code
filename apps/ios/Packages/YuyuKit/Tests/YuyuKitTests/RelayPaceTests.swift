import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct RelayPaceTests {
  private struct Vectors: Decodable {
    struct Trace: Decodable {
      let name: String
      let line: [[Int]]
      let uploads: [[Int]]
      let pieces: [[Int]]
      let delays: [Int]
    }
    let cases: [Trace]
  }

  @Test func matchesMainConnectionTraces() throws {
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let file = root.appending(path: "src/shared/remote/relay-pace-vectors.json")
    let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
    for trace in vectors.cases {
      var pace = RelayPace()
      var pieces: [[Int]] = []
      var delays: [Int] = []
      var replies: [Int] = []
      var free = 0.0
      for upload in trace.uploads {
        var now = upload[0]
        var left = upload[1]
        var first = true
        while left > 0 && now < 120_000 {
          while let reply = replies.first, reply <= now {
            pace.answered(at: Double(replies.removeFirst()))
          }
          if first { pace.begin(at: Double(now), afterIdle: left == upload[1]) }
          if let ms = pace.wait(at: Double(now)) {
            first = false
            now += ms
          } else {
            let (count, ping) = pace.acquire(left, at: Double(now))
            if ping {
              let delay = Int(ceil(max(0, free - Double(now)))) + 40
              delays.append(delay)
              replies.append(now + delay)
            }
            pieces.append([now, count])
            first = true
            left -= count
            free = max(free, Double(now))
            var bytes = Double(count)
            while bytes > 0 {
              let i = try #require(trace.line.lastIndex { Double($0[0]) <= free })
              let rate = Double(trace.line[i][1])
              let until = i + 1 < trace.line.count ? Double(trace.line[i + 1][0]) : .infinity
              if rate == 0 {
                free = until
              } else {
                let n = min(bytes, (until - free) * rate)
                bytes -= n
                free = bytes > 0 ? until : free + n / rate
              }
            }
          }
        }
        #expect(left == 0)
      }
      #expect(pieces == trace.pieces, "\(trace.name)")
      #expect(delays == trace.delays, "\(trace.name)")
    }
  }

  @Test func classifiesTheJoinedEndpointAndChecksTheWelcome() {
    let own = RelayEndpoint(origin: ownRelay, sendsToken: false)
    let paid = RelayEndpoint(origin: regionRelay, group: .official)
    #expect(UploadQueue.route(origin: ownRelay, main: mainRelay, endpoint: own) == .ownRelay)
    #expect(UploadQueue.route(origin: regionRelay, main: mainRelay, endpoint: paid) == .officialRelay)
    #expect(UploadQueue.route(origin: mainRelay, main: mainRelay + "/", endpoint: nil) == .mainRelay)
    #expect(UploadQueue.route(origin: regionRelay, main: mainRelay, endpoint: nil) == .communityRelay)
    let unchanged: [DataLaneRouteKind] = [.lanDirect, .direct, .p2p, .ssh, .rdRelay, .officialRelay, .mainRelay]
    for route in unchanged {
      #expect(UploadQueue(route: route, version: 4).pace == nil)
    }
    for route in [DataLaneRouteKind.communityRelay, .ownRelay] {
      #expect(UploadQueue(route: route, version: 2).pace == nil)
      #expect(UploadQueue(route: route, version: 3).pace != nil)
    }
  }

  @Test func separatesPathAndPaceAcrossIdleAndStandby() {
    let pong: JSONValue = ["type": "pong"]
    let padded: JSONValue = ["type": "pong", "pad": "x"]
    let probes = ConnectionPings()
    let ms = Mutex(0.0)
    let clock = UploadClock(now: { ms.withLock { $0 } })
    var queue = UploadQueue(route: .communityRelay, version: 3, clock: clock, probes: probes)
    queue.pinged(on: 1, path: true)
    queue.pace?.begin(at: 0, afterIdle: true)
    queue.idle = false
    #expect(queue.pace?.acquire(20000, at: 0).ping == true)
    queue.pinged(on: 1, path: false)
    #expect(queue.answered(padded, on: 1) == false)
    #expect(queue.pace?.wait(at: 0) == 34)
    ms.withLock { $0 = 100 }
    #expect(queue.answered(pong, on: 1) == true)
    // The pre-upload reply cannot enable growth before the first probe returns.
    #expect(queue.pace?.acquire(20000, at: 100).bytes == 8185)
    #expect(queue.answered(pong, on: 1) == false)
    #expect(queue.pace?.acquire(20000, at: 164).bytes == 16377)
    queue.pinged(on: 1, path: false)
    ms.withLock { $0 = 165 }
    queue.pinged(on: 1, path: true)
    ms.withLock { $0 = 61000 }
    queue.pace?.begin(at: 61000, afterIdle: true)
    #expect(queue.pace?.acquire(20000, at: 61000).ping == true)
    queue.pinged(on: 1, path: false)
    #expect(queue.pace?.wait(at: 61000) == 34)
    ms.withLock { $0 = 61100 }
    #expect(queue.answered(pong, on: 1) == false)
    #expect(queue.answered(pong, on: 1) == true)
    #expect(queue.pace?.acquire(20000, at: 61100).bytes == 8185)
    #expect(queue.answered(pong, on: 1) == false)
    queue.pinged(on: 1, path: true)
    queue.close()
    probes.sent(.standby)
    var promoted = UploadQueue(route: .ownRelay, version: 3, probes: probes)
    promoted.pinged(on: 3, path: true)
    #expect(promoted.answered(pong, on: 3) == false)
    #expect(promoted.answered(pong, on: 3) == false)
    #expect(promoted.answered(pong, on: 3) == true)
    #expect(probes.take(pong) == nil)
  }

  @Test func reactsToAProlongedDrain() {
    var pace = RelayPace()
    pace.begin(at: 0)
    _ = pace.acquire(65512, at: 0)
    pace.answered(at: 40)
    pace.drained(262144, since: 100, at: 10000)
    #expect(pace.wait(at: 10000) == nil)
    #expect(pace.acquire(65512, at: 10000).bytes == 2041)
    #expect(pace.wait(at: 10000) == 86)
  }
}
