import Foundation
import Synchronization
import Testing
import YuyuP2P

@testable import YuyuKit

/// What the log tells of a punch: what each side had and how long it took, and never where either is.
/// The desktop app's own is held to the same (`src/shared/remote/p2p-trace.test.ts`).
@Suite struct P2pTraceTests {
  private static let local = "candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host"
  private static let localV6 = "candidate:2 1 udp 2122262783 2001:db8::5 54321 typ host"
  private static let stun = "candidate:3 1 udp 1686052607 203.0.113.9 61000 typ srflx raddr 192.168.1.5 rport 54321"
  private static let cellular = DeviceNetwork(link: .cellular)

  private var trace = P2pTrace()

  private func expectNoAddress(_ line: TraceLine) {
    for secret in ["192.168", "203.0.113", "198.51.100", "2001:db8", "abc.local", "raddr", "candidate:"] {
      #expect(!line.text.contains(secret))
    }
    #expect(line.text.firstMatch(of: /\b(54321|61000|61001|40000)\b/) == nil)
  }

  @Test mutating func tellsTheKindsOfAddressesTheTimesAndThePair() {
    trace.found(Self.local, on: .here, after: .zero)
    trace.found(Self.localV6, on: .here, after: .zero)
    trace.found(Self.stun, on: .here, after: .milliseconds(180))
    trace.described("v=0", by: .there, after: .milliseconds(580))
    trace.found("candidate:7 1 udp 1 abc.local 40000 typ host", on: .there, after: .milliseconds(580))
    let theirs = "candidate:8 1 udp 1 198.51.100.7 40000 typ srflx"
    trace.found(theirs, on: .there, after: .milliseconds(600))
    let line = trace.opened(
      on: (Self.stun, theirs), after: .seconds(2), in: DeviceNetwork(link: .wifi, isThroughVPN: true))
    #expect(
      line == """
        P2P connected in 2000 ms from STUN to STUN over IPv4 (answer after 580 ms); \
        here: local IPv4 1, local IPv6 1 (public 1), STUN IPv4 1 after 180 ms, network Wi-Fi through a VPN; \
        there: local hidden 1, STUN IPv4 1 after 600 ms
        """)
    expectNoAddress(line)
  }

  @Test mutating func namesTheSideWithoutASTUNAddress() {
    trace.found(Self.local, on: .here, after: .zero)
    trace.described("v=0\r\na=\(Self.stun)\r\na=mid:0", by: .there, after: .milliseconds(40))
    #expect(
      trace.failed(.here(.timeout), after: .seconds(15), in: Self.cellular) == """
        P2P failed after 15000 ms: timeout, no STUN address here (answer after 40 ms); \
        here: local IPv4 1, network cellular; there: STUN IPv4 1 after 40 ms
        """)
  }

  @Test mutating func namesASideThatNeverAnswered() {
    trace.found(Self.stun, on: .here, after: .zero)
    #expect(
      trace.failed(.canceled, after: .seconds(3), in: Self.cellular) == """
        P2P failed after 3000 ms: canceled, no answer from the other side; \
        here: STUN IPv4 1 after 0 ms, network cellular; there: none
        """)
  }

  /// A router that gives each server a port of its own gives the other side one more, which that
  /// cannot know.
  @Test mutating func tellsWhichSideEndedItAndHowARouterGivesPorts() {
    trace.found(Self.stun, on: .here, after: .zero)
    trace.described("a=\(Self.stun)", by: .there, after: .zero)
    trace.found(Self.stun, on: .there, after: .zero)
    trace.found(Self.stun.replacing("61000", with: "61001"), on: .there, after: .zero)
    trace.found("candidate:9 1 tcp 1518280447 192.168.1.5 9 typ host tcptype active", on: .there, after: .zero)
    let line = trace.failed(.there(.closed), after: .milliseconds(7300), in: Self.cellular)
    #expect(
      line == """
        P2P failed after 7300 ms: closed by the other side, both have STUN addresses but none got through \
        (answer after 0 ms); here: STUN IPv4 1 after 0 ms, network cellular; \
        there: STUN IPv4 2 after 0 ms (a port of its own for each server)
        """)
    expectNoAddress(line)
  }

  /// With the library that punches, on this machine alone.
  @Test func aPunchLeavesALineInTheLog() async throws {
    let log = Mutex<[String]>([])
    let offer = Mutex<PeerOffer?>(nil)
    let answers = PeerAnswers(
      system: LibDataChannelPeerSystem { [] }, timeout: .seconds(10), send: { offer.withLock { $0 }?.signal($0) },
      accept: { _, _ in })
    defer { answers.close() }
    let signals = AsyncStream.makeStream(of: P2pMessage.self)
    let made = PeerOffer(
      system: LibDataChannelPeerSystem { [] }, label: .data, timeout: .seconds(10),
      log: { line in log.withLock { $0.append(line.text) } }, send: { signals.continuation.yield($0) })
    offer.withLock { $0 = made }
    let signaling = Task { for await signal in signals.stream { answers.signal(signal) } }
    defer { signaling.cancel() }
    _ = try await made.waitForOpen()
    made.close()

    let unheard = PeerOffer(
      system: LibDataChannelPeerSystem { [] }, label: .data, timeout: .seconds(10),
      log: { line in log.withLock { $0.append(line.text) } }, send: { _ in })
    unheard.close()

    let lines = log.withLock { $0 }
    try #require(lines.count == 2)
    let connected =
      /P2P connected in \d+ ms from (local|seen) to (local|seen) over IPv[46] \(answer after \d+ ms\); here: local IPv.*, network unknown; there: local IPv.*/
    #expect(lines[0].wholeMatch(of: connected) != nil, "\(lines[0])")
    #expect(lines[1].hasPrefix("P2P failed after "), "\(lines[1])")
    #expect(lines[1].contains(" ms: canceled, no answer from the other side; here: "), "\(lines[1])")
    for line in lines { #expect(line.firstMatch(of: /\d\.\d|:[0-9a-f]*:/) == nil, "\(line)") }
  }
}
