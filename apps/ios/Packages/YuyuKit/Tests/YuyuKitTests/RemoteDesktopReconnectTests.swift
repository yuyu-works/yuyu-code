import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// Time that passes when a test says so.
private final class HandClock: Sendable {
  private struct State {
    var now: Duration = .zero
    var sleeper: (until: Duration, wake: CheckedContinuation<Void, any Error>)?
  }

  private let state = Mutex(State())

  var isSlept: Bool { state.withLock { $0.sleeper != nil } }
  var clock: RemoteDesktopWatchdogClock {
    RemoteDesktopWatchdogClock(
      now: { [self] in state.withLock { $0.now } }, sleep: { [self] in try await sleep($0) })
  }

  private func sleep(_ delay: Duration) async throws {
    guard delay > .zero else { return }
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { wake in
        state.withLock { $0.sleeper = ($0.now + delay, wake) }
        if Task.isCancelled { take { _ in true }?.resume(throwing: CancellationError()) }
      }
    } onCancel: {
      take { _ in true }?.resume(throwing: CancellationError())
    }
  }

  /// Goes to when the sleeper wakes, or to `end` when that comes first. Says whether it woke one.
  func pass(to end: Duration) -> Bool {
    let due = take { $0 <= end }
    if due == nil { state.withLock { $0.now = end } }
    due?.resume()
    return due != nil
  }

  private func take(_ isDue: (Duration) -> Bool) -> CheckedContinuation<Void, any Error>? {
    state.withLock { state in
      guard let sleeper = state.sleeper, isDue(sleeper.until) else { return nil }
      state.now = max(state.now, sleeper.until)
      state.sleeper = nil
      return sleeper.wake
    }
  }
}

/// What the app gives the rule, and what the rule had it do.
@MainActor private final class Desk {
  var readiness = RemoteChannel.Readiness.ready
  var isAllowed = true
  private(set) var opened = 0
  private(set) var gaveUp = 0
  /// Whether a try goes on, which the rule leaves alone.
  private var isTrying = false
  private let time = HandClock()
  private(set) lazy var rule = RemoteDesktopReconnect(
    clock: time.clock, readiness: { [unowned self] in readiness }, isAllowed: { [unowned self] in isAllowed },
    open: { [unowned self] in
      opened += 1
      isTrying = true
    }, giveUp: { [unowned self] in gaveUp += 1 })

  func ended(_ ending: RemoteDesktopReconnect.Ending, hadPicture: Bool = false) async throws -> Bool {
    isTrying = false
    let follows = rule.ended(ending, hadPicture: hadPicture)
    try await settle()
    return follows
  }

  func resume() async throws {
    isTrying = false
    rule.resume()
    try await settle()
  }

  func sessionConnected() async throws {
    readiness = .ready
    rule.sessionConnected()
    try await settle()
  }

  func wait(_ duration: Duration) async throws {
    let end = time.clock.now() + duration
    while time.pass(to: end) { try await settle() }
  }

  /// Until the rule did what is due: it sleeps while it waits, and nothing does otherwise.
  private func settle() async throws {
    for _ in 0..<20 { await Task.yield() }
    try await waitFor { await self.isSettled }
  }

  private var isSettled: Bool { time.isSlept || isTrying || !rule.isActive }
}

@MainActor @Suite struct RemoteDesktopReconnectTests {
  @Test func waitsForTheComputerThenOpensAtOnce() async throws {
    let desk = Desk()
    desk.readiness = .waiting
    #expect(try await desk.ended(.lost, hadPicture: true))
    try await desk.wait(.seconds(40))
    #expect(desk.opened == 0)
    try await desk.sessionConnected()
    #expect(desk.opened == 1)
    // A try under way is left to end.
    try await desk.sessionConnected()
    try await desk.wait(.seconds(60))
    #expect(desk.opened == 1)
    #expect(desk.gaveUp == 0)
    desk.rule.stop()
    #expect(!desk.rule.isActive)
  }

  /// A session that keeps dropping cuts the tries short, which says nothing of the ways there.
  @Test func onlyCountsTheTriesTheComputerWasThereFor() async throws {
    let desk = Desk()
    #expect(try await desk.ended(.lost, hadPicture: true))
    for number in 1...10 {
      try await desk.wait(.milliseconds(1500))
      #expect(desk.opened == number)
      #expect(try await desk.ended(.cut))
    }
    try await desk.wait(.milliseconds(1500))
    #expect(try await desk.ended(.missed))
    try await desk.wait(.milliseconds(1500))
    #expect(try await desk.ended(.lost))
    try await desk.wait(.milliseconds(1500))
    #expect(try await !desk.ended(.missed))
    #expect(!desk.rule.isActive)
    try await desk.wait(.seconds(60))
    #expect(desk.opened == 13)
  }

  @Test func everyPictureStartsOver() async throws {
    let desk = Desk()
    for number in 1...4 {
      #expect(try await desk.ended(.lost, hadPicture: true))
      for _ in 1...2 {
        try await desk.wait(.milliseconds(1500))
        #expect(try await desk.ended(.missed))
      }
      try await desk.wait(.seconds(15))
      #expect(desk.opened == number * 3)
    }
  }

  @Test func givesUpAMinuteAfterThePictureWent() async throws {
    let desk = Desk()
    desk.readiness = .waiting
    #expect(try await desk.ended(.lost, hadPicture: true))
    try await desk.wait(.seconds(59))
    #expect(desk.gaveUp == 0)
    try await desk.wait(.seconds(2))
    #expect(desk.gaveUp == 1)
    #expect(!desk.rule.isActive)
    try await desk.sessionConnected()
    #expect(desk.opened == 0)

    // One that ends later than that is not followed either.
    #expect(try await desk.ended(.lost, hadPicture: true))
    try await desk.wait(.seconds(2))
    #expect(desk.opened == 1)
    try await desk.wait(.seconds(58))
    #expect(try await !desk.ended(.cut))
  }

  /// The node may count the connection that just went for a while.
  @Test func givesAFullNodeTimeWithinTheMinute() async throws {
    let desk = Desk()
    #expect(try await desk.ended(.lost, hadPicture: true))
    try await desk.wait(.milliseconds(1500))
    for number in 1...4 {
      #expect(desk.opened == number)
      #expect(try await desk.ended(.full))
      try await desk.wait(.seconds(4))
      try await desk.sessionConnected()
      #expect(desk.opened == number)
      try await desk.wait(.seconds(1))
    }
    #expect(desk.opened == 5)
  }

  @Test func leavesWhatSomebodyEndedToTheUser() async throws {
    for ending in [RemoteDesktopReconnect.Ending.over, .missed, .full] {
      let desk = Desk()
      #expect(try await !desk.ended(ending, hadPicture: true), "\(ending)")
      try await desk.wait(.seconds(10))
      #expect(desk.opened == 0)
    }
    // Nor does it follow a try that somebody ended, or go on under another account.
    let desk = Desk()
    #expect(try await desk.ended(.lost, hadPicture: true))
    try await desk.wait(.milliseconds(1500))
    #expect(try await !desk.ended(.over))
    #expect(try await desk.ended(.lost, hadPicture: true))
    desk.isAllowed = false
    try await desk.wait(.milliseconds(1500))
    #expect(desk.opened == 1)
    #expect(desk.gaveUp == 1)
    #expect(try await !desk.ended(.lost, hadPicture: true))
  }

  /// A first picture that no way led to shows why. One whose connection went is tried again.
  @Test func triesAFirstPictureAgainWhenAConnectionWentUnderIt() async throws {
    for (ending, follows) in [
      (RemoteDesktopReconnect.Ending.missed, false), (.full, false), (.cut, true), (.lost, true),
    ] {
      let desk = Desk()
      #expect(try await desk.ended(ending) == follows, "\(ending)")
      try await desk.wait(.milliseconds(1500))
      #expect(desk.opened == (follows ? 1 : 0))
    }
  }

  @Test func bringsBackWhatTheAppLetGoOfInTheBackground() async throws {
    let desk = Desk()
    try await desk.resume()
    #expect(desk.opened == 1)
    desk.rule.stop()

    desk.readiness = .waiting
    try await desk.resume()
    try await desk.wait(.seconds(30))
    try await desk.sessionConnected()
    #expect(desk.opened == 2)
    desk.rule.stop()

    desk.readiness = .over
    try await desk.resume()
    #expect(desk.opened == 2)
    #expect(desk.gaveUp == 1)
  }

  @Test func onlyWhatMayWorkNextTimeIsTriedAgain() {
    typealias Ending = RemoteDesktopReconnect.Ending
    func ending(_ relay: DataLaneFailure.Relay) -> Ending {
      let failure = DataLaneFailure(direct: .noAddresses, peer: .unsupported, relay: relay)
      return Ending(failure.restricted(relay, p2p: nil))
    }
    #expect(ending(.streams(3)) == .full)
    for relay in [
      DataLaneFailure.Relay.bandwidth("Sample"), .declined, .approvalTimeout, .hostSignedOut, .accountMismatch,
      .disabledByHost, .updateHost,
    ] {
      #expect(ending(relay) == .over, "\(relay)")
    }
    for relay in [DataLaneFailure.Relay.nodeFailed("Sample"), .unavailable, .failed] {
      #expect(ending(relay) == .missed, "\(relay)")
    }
    #expect(Ending(HostRequestError(code: "forbidden", message: "")) == .over)
    #expect(Ending(HostRequestError(code: "unavailable", message: "")) == .missed)

    #expect(Ending(transportDropped: true, routeKind: .rdRelay) == .lost)
    #expect(Ending(transportDropped: true, routeKind: nil) == .cut)
    #expect(Ending(transportDropped: false, routeKind: .rdRelay) == .over)
    #expect(Ending(transportDropped: false, routeKind: nil) == .over)
  }
}

@Suite struct RemoteDesktopControlClaimTests {
  private static let phone = controller("last")
  private static let tablet = controller("tablet")

  private static func controller(_ viewerId: String) -> RemoteDesktopControllerInfo {
    RemoteDesktopControllerInfo(viewerId: viewerId, deviceId: viewerId, deviceName: viewerId)
  }

  private var claim = RemoteDesktopControlClaim()

  /// Whether the picture that came goes on with the control of the last one.
  private mutating func granted(_ mode: RemoteDesktopMode, _ controller: RemoteDesktopControllerInfo?) -> Bool {
    claim.granted(mode, controller: controller, own: ["last", "now"])
  }

  /// By the computer's owner, or by another device.
  @Test(arguments: [nil, tablet]) mutating func onlyWatchesOnceControlWasTaken(by taker: RemoteDesktopControllerInfo?) {
    #expect(claim.mode == .control)
    var goesOn = granted(.control, Self.controller("now"))
    #expect(!goesOn && claim.mode == .control)
    goesOn = granted(.view, taker)
    #expect(!goesOn && claim.mode == .view)
    // It comes back while nobody is in control any more.
    goesOn = granted(.view, nil)
    #expect(!goesOn && claim.mode == .view)
    claim.asked(for: .control)
    #expect(claim.mode == .control)
  }

  /// The computer may still count the last picture as the one in control.
  @Test mutating func goesOnWithItsOwnControl() {
    var goesOn = granted(.view, Self.phone)
    #expect(goesOn && claim.mode == .control)
    goesOn = granted(.view, Self.tablet)
    #expect(!goesOn && claim.mode == .view)
    goesOn = granted(.view, Self.phone)
    #expect(!goesOn && claim.mode == .view)
  }

  @Test mutating func onlyWatchesWhileTheUserWantsNoMore() {
    claim.asked(for: .view)
    let goesOn = granted(.view, Self.phone)
    #expect(!goesOn && claim.mode == .view)
  }
}
