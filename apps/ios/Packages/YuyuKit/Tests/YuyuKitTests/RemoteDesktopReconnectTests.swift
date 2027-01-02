import Foundation
import Testing

@testable import YuyuKit

/// What the app gives the rule, and what the rule had it do.
@MainActor private final class Desk {
  var readiness = RemoteChannel.Readiness.ready
  var lock = AppLockState(isEnabled: false)
  var onCheck: (() -> Void)?
  var isAllowed = true
  private(set) var opened = 0
  private(set) var gaveUp = 0
  /// Whether a try goes on, which the rule leaves alone.
  private var isTrying = false
  private let time = DesktopClock()
  /// The rule does not read the clock for a wait, which counts from when it begins.
  private lazy var clock = RemoteDesktopWatchdogClock(
    now: time.clock.now,
    sleep: { [clock = time.clock] in
      _ = clock.now()
      try await clock.sleep($0)
    })
  private(set) lazy var rule = RemoteDesktopReconnect(
    clock: clock, readiness: { [unowned self] in onCheck?(); return readiness },
    canResume: { [unowned self] in lock.canProcessShares }, isAllowed: { [unowned self] in isAllowed },
    open: { [unowned self] in
      opened += 1
      isTrying = true
    }, giveUp: { [unowned self] in gaveUp += 1 })

  /// There is a picture for `time`, and then no more.
  func lost(after time: Duration = .zero) async throws -> Bool {
    pictureCame()
    try await wait(time)
    return try await ended(.lost)
  }

  func pictureCame() {
    isTrying = false
    rule.pictureCame()
  }

  func ended(_ ending: RemoteDesktopReconnect.Ending) async throws -> Bool {
    isTrying = false
    let follows = rule.ended(ending)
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

  func networkChanged() async throws {
    rule.networkChanged()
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
  @Test(arguments: [RemoteDesktopScene.Opening.stream(bypassBackoff: false), .legacy(.direct)])
  func firstOpenSurvivesAnInactiveWindow(_ request: RemoteDesktopScene.Opening) async {
    let desk = Desk()
    var scene = RemoteDesktopScene()
    var opened: [RemoteDesktopScene.Opening] = []
    var busy = false
    func activate(_ foreground: Bool, visible: Bool = true, generation: Int = 1, allowed: Bool = true) {
      if let pending = scene.setSceneActive(visible, foreground: foreground, started: true,
        unlocked: desk.lock.canProcessShares, generation: generation, canOpen: allowed && !busy) {
        if scene.open(pending, generation: generation, unlocked: desk.lock.canProcessShares) {
          opened.append(pending)
          busy = true
        }
      }
    }
    activate(true)
    activate(false, visible: false)
    activate(true)
    activate(false)
    #expect(scene.active && !scene.foreground)
    let immediate = scene.open(request, generation: 1, unlocked: true)
    #expect(!immediate)
    // A duplicate connection notification must not replace a fallback that already chose RPC.
    _ = scene.open(.stream(bypassBackoff: false), generation: 1, unlocked: true)
    desk.rule.sessionConnected()
    await desk.rule.quietWelcome()
    #expect(opened.isEmpty && desk.opened == 0)
    activate(true)
    busy = false
    activate(true)
    await desk.rule.quietWelcome()
    #expect(opened == [request] && desk.opened == 0)
    let started = scene.open(request, generation: 2, unlocked: true)
    activate(false, generation: 2)
    activate(true, generation: 2)
    #expect(started && opened == [request])
    for change in ["busy", "ended", "generation", "lock"] {
      busy = change == "busy"
      activate(false)
      _ = scene.open(request, generation: 1, unlocked: true)
      if change == "lock" { desk.lock = AppLockState(isEnabled: true) }
      activate(true, generation: change == "generation" ? 2 : 1, allowed: change != "ended")
      _ = desk.lock.didUnlock()
      busy = false
      activate(true)
      #expect(opened == [request])
    }
  }

  @Test(arguments: ["overlay", "background"], ["kept", "taken", "left"])
  func dictatedWordsWaitOnlyWhileControlIsStillOurs(away: String, control: String) {
    var scene = RemoteDesktopScene()
    var claim = RemoteDesktopControlClaim()
    var own: Set<String> = ["first"]
    var unlocked = true
    var lost: Bool { scene.lostControl(unlocked: unlocked, claim: claim) }
    func show(_ foreground: Bool, visible: Bool = true) {
      _ = scene.setSceneActive(
        visible, foreground: foreground, started: true, unlocked: unlocked, generation: 1, canOpen: false)
    }
    func controller(_ id: String) -> RemoteDesktopControllerInfo { .init(viewerId: id, deviceId: id, deviceName: id) }
    show(true)
    _ = claim.granted(.control, controller: controller("first"), own: own, isReplacing: false)
    #expect(!lost)
    show(false, visible: away == "overlay")
    if away == "background" {
      claim.left("first")
      unlocked = false
      show(true)
      #expect(!lost)
      unlocked = true
    }
    let other = control == "taken" ? controller("other") : nil
    func take() { if control != "kept" { claim.granted(.view, controller: other, own: own, isReplacing: false) } }
    if away == "overlay" {
      take()
      #expect(!lost)
      show(true)
    } else {
      show(true)
      #expect(!lost)
      own.insert("second")
      // The computer may still count the viewer that went, and gives control back once asked.
      let asks = claim.granted(.view, controller: controller("first"), own: own, isReplacing: false)
      #expect(asks && !lost)
      take()
    }
    #expect(lost == (control != "kept"))
    claim.asked(for: .control)
    #expect(!lost)
  }

  @Test(arguments: [true, false], ["new", "resumed", "binary", "exit", "account", "busy", "manual", "lock"])
  func legacyViewerOnConnect(focusFirst: Bool, connection: String) async throws {
    let channel = CallRecorder(["remoteDesktop.open": ["viewerId": "new", "mode": "control"]])
    let client = RemoteDesktopClient(channel: channel)
    var scene = RemoteDesktopScene()
    var screen = RemoteDesktopDisplaySwitch()
    let old = try JSONValue.object(["viewerId": "old", "mode": "control"]).decode(as: RemoteDesktopOpenResult.self)
    _ = screen.open(old, foreground: true)
    screen.rendered()
    var viewer: String? = old.viewerId
    var generation = 1
    var rendered = true
    var connected = true
    let binary = connection == "binary"
    let allowed = connection != "account" && connection != "manual"
    var started = true
    var unlocked = true
    let busy = connection == "busy"
    func focus(_ foreground: Bool) {
      let pending = scene.setSceneActive(true, foreground: foreground, started: started, unlocked: unlocked,
        generation: generation, canOpen: allowed && !rendered && viewer == nil && !binary && !busy && connected)
      #expect(pending == nil)
    }
    @MainActor func click() async throws {
      let access = scene.input(unlocked: unlocked, controlsSession: connected && viewer != nil, rendered: rendered,
        switching: screen.awaitingFrame)
      if let viewer, access.hasControl, !screen.needsPicture {
        try await client.input(viewerId: viewer, event: .mouseButton(button: .left, action: .down))
      }
    }
    focus(true)
    focus(false)
    connected = false
    started = connection != "exit"
    unlocked = connection != "lock"
    if !unlocked { focus(false) }
    if focusFirst { focus(true) }
    try await click()
    connected = true
    if started, allowed, scene.active, connection == "resumed" {
      screen.interrupted()
      try await client.requestKeyframe(viewerId: old.viewerId)
    } else if allowed, !busy, scene.active, RemoteDesktopReconnectPolicy.shouldOpenOnConnect(
      started: started, ended: false, hasBinarySession: binary, hasViewerId: viewer != nil,
      hasRenderedFrame: rendered, usingLegacyRpc: !binary)
    {
      let open = scene.open(.stream(bypassBackoff: false), generation: generation, unlocked: unlocked, legacyDisplay: screen)
      try #require(open)
      generation += 1
      viewer = nil
      rendered = false
      screen.reset()
      try await click()
      let fallback = scene.open(.legacy(.direct), generation: generation, unlocked: unlocked, legacyDisplay: screen)
      try #require(fallback)
      let result = try await client.open(replaces: old.viewerId)
      viewer = result.viewerId
      _ = screen.open(result, foreground: scene.active)
    }
    if connection == "new" {
      #expect(channel.requests.map(\.method) == ["remoteDesktop.open"])
      #expect(channel.last?.params["replaces"] == "old" && viewer == "new")
    } else if connection == "resumed" {
      #expect(channel.requests.map(\.method) == ["remoteDesktop.requestKeyframe"])
      #expect(channel.last?.params["viewerId"] == "old")
    } else {
      #expect(channel.requests.isEmpty)
    }
    if !focusFirst { focus(true) }
    guard connection == "new" || connection == "resumed" else { return }
    try await click()
    #expect(channel.requests.count == 1 && screen.needsPicture)
    screen.rendered()
    rendered = true
    try await click()
    #expect(channel.requests.count == 2 && channel.last?.method == "remoteDesktop.input")
    #expect(channel.last?.params["viewerId"]?.stringValue == viewer)
  }

  @Test func quietWelcomeWakesOnlyAWaitingPicture() async throws {
    let desk = Desk()
    desk.pictureCame()
    await desk.rule.quietWelcome()
    #expect(desk.opened == 0)
    #expect(try await desk.ended(.cut))
    await desk.rule.quietWelcome()
    #expect(desk.opened == 1)
    await desk.rule.quietWelcome()
    try await desk.sessionConnected()
    try await desk.wait(.seconds(2))
    #expect(desk.opened == 1)
    #expect(try await desk.ended(.full))
    await desk.rule.quietWelcome()
    #expect(desk.opened == 1)
    desk.rule.stop()
    await desk.rule.quietWelcome()
    try await desk.wait(.seconds(5))
    #expect(desk.opened == 1)
  }

  @Test(arguments: ["before", "during", "over", "timer", "cancel"])
  func lockedWelcomeAndRetryWaitForUnlock(_ order: String) async throws {
    let desk = Desk()
    desk.pictureCame()
    #expect(try await desk.ended(.cut))
    if order == "over" { desk.readiness = .over }
    if order == "during" || order == "over" || order == "timer" {
      desk.onCheck = { [unowned desk] in desk.lock = AppLockState(isEnabled: true) }
    } else {
      desk.lock = AppLockState(isEnabled: true)
    }
    if order != "timer" { await desk.rule.quietWelcome() }
    try await desk.wait(.milliseconds(1500))
    #expect(desk.lock.locked && desk.opened == 0 && desk.gaveUp == 0)
    desk.rule.stop()
    desk.onCheck = nil
    desk.readiness = .ready
    desk.lock.didDeclineUnlock()
    await desk.rule.quietWelcome()
    try await desk.wait(.seconds(3))
    #expect(desk.opened == 0 && desk.gaveUp == 0)
    _ = desk.lock.didUnlock()
    if order != "cancel" { desk.rule.resume() }
    await desk.rule.quietWelcome()
    try await desk.wait(.seconds(3))
    #expect(desk.opened == (order == "cancel" ? 0 : 1))
    desk.rule.stop()
  }

  @Test func earlyWelcomeDoesNotPostponeTheNextCheck() async throws {
    let desk = Desk()
    desk.readiness = .waiting
    #expect(try await desk.ended(.cut))
    try await desk.wait(.milliseconds(1400))
    await desk.rule.quietWelcome()
    desk.readiness = .ready
    try await desk.wait(.milliseconds(100))
    #expect(desk.opened == 1)
  }

  @Test func waitsForTheComputerThenOpensAtOnce() async throws {
    let desk = Desk()
    desk.readiness = .waiting
    #expect(try await desk.lost())
    try await desk.wait(.seconds(600))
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

  /// At once, then less and less often, and never for the last time.
  @Test func goesOnForAsLongAsSomebodyWatches() async throws {
    let desk = Desk()
    #expect(try await desk.lost(after: .seconds(60)))
    #expect(desk.opened == 1)
    for (number, wait) in ([1, 2, 4, 8] + Array(repeating: 10, count: 400)).enumerated() {
      #expect(try await desk.ended(number.isMultiple(of: 2) ? .missed : .lost))
      try await desk.wait(.seconds(wait) - .milliseconds(1))
      #expect(desk.opened == number + 1)
      try await desk.wait(.milliseconds(1))
      try #require(desk.opened == number + 2)
    }
    #expect(desk.rule.isActive)
    #expect(desk.gaveUp == 0)
  }

  /// A picture that goes again soon says little for the way it came by.
  @Test func startsOverOnceAPictureLasted() async throws {
    let desk = Desk()
    #expect(try await desk.lost())
    #expect(try await desk.ended(.missed))
    try await desk.wait(.seconds(1))
    #expect(desk.opened == 2)

    #expect(try await desk.lost(after: .milliseconds(29_999)))
    try await desk.wait(.milliseconds(1999))
    #expect(desk.opened == 2)
    try await desk.wait(.milliseconds(1))
    #expect(desk.opened == 3)

    #expect(try await desk.lost(after: .seconds(30)))
    #expect(desk.opened == 4)
  }

  /// A session that keeps dropping cuts the tries short, which says nothing of the ways there.
  @Test func onlyCountsTheTriesTheComputerWasThereFor() async throws {
    let desk = Desk()
    #expect(try await desk.lost())
    for number in 1...10 {
      #expect(desk.opened == number)
      #expect(try await desk.ended(.cut))
      try await desk.wait(.milliseconds(1500))
    }
    #expect(try await desk.ended(.missed))
    try await desk.wait(.seconds(1))
    #expect(desk.opened == 12)
  }

  /// The node may count the connection that just went for a while.
  @Test func givesAFullNodeTime() async throws {
    let desk = Desk()
    #expect(try await desk.lost())
    for number in 1...20 {
      #expect(desk.opened == number)
      #expect(try await desk.ended(.full))
      try await desk.wait(.seconds(4))
      try await desk.sessionConnected()
      #expect(desk.opened == number)
      try await desk.wait(.seconds(1))
    }
    #expect(desk.opened == 21)
  }

  /// What failed on the network before says nothing of the ways from this one, nor does a try that
  /// began there.
  @Test func triesAtOnceOnAnotherNetwork() async throws {
    let desk = Desk()
    #expect(try await desk.lost())
    for number in 1...5 {
      #expect(try await desk.ended(.missed))
      if number < 5 { try await desk.wait(.seconds(10)) }
    }
    #expect(desk.opened == 5)
    try await desk.networkChanged()
    #expect(desk.opened == 6)
    try await desk.networkChanged()
    #expect(desk.opened == 7)
    #expect(try await desk.ended(.full))
    try await desk.networkChanged()
    #expect(desk.opened == 8)
    // The waits start over too.
    #expect(try await desk.ended(.missed))
    try await desk.wait(.seconds(1))
    #expect(desk.opened == 9)

    // A picture that is there stays, and one that somebody ended stays away.
    desk.pictureCame()
    try await desk.networkChanged()
    #expect(try await !desk.ended(.over))
    try await desk.networkChanged()
    try await desk.sessionConnected()
    try await desk.wait(.seconds(60))
    #expect(desk.opened == 9)
  }

  @Test func leavesWhatSomebodyEndedToTheUser() async throws {
    for ending in [RemoteDesktopReconnect.Ending.over, .missed, .full] {
      let desk = Desk()
      desk.pictureCame()
      #expect(try await !desk.ended(ending), "\(ending)")
      try await desk.wait(.seconds(60))
      #expect(desk.opened == 0)
    }
    // Nor does it follow a try that somebody ended, or go on under another account.
    let desk = Desk()
    #expect(try await desk.lost())
    #expect(desk.opened == 1)
    #expect(try await !desk.ended(.over))
    try await desk.wait(.seconds(60))
    #expect(desk.opened == 1)
    #expect(try await desk.lost())
    #expect(try await desk.ended(.missed))
    desk.isAllowed = false
    try await desk.wait(.seconds(60))
    #expect(desk.opened == 2)
    #expect(desk.gaveUp == 1)
    #expect(try await !desk.lost())
  }

  /// What the computer shows its desktop with starts again with the next picture.
  @Test func comesBackOnceWhatShowsTheDesktopStopped() async throws {
    let desk = Desk()
    #expect(try await !desk.ended(.stopped))
    desk.pictureCame()
    #expect(try await desk.ended(.stopped))
    #expect(desk.opened == 1)
    #expect(try await desk.ended(.stopped))
    try await desk.wait(.seconds(1))
    #expect(desk.opened == 2)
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
      // Nor does it go on when that try got through nowhere.
      if follows { #expect(try await !desk.ended(.missed)) }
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
      DataLaneFailure.Relay.bandwidth("Sample"), .approvalTimeout, .hostSignedOut, .accountMismatch, .disabledByHost,
      .updateHost,
    ] {
      #expect(ending(relay) == .over, "\(relay)")
    }
    // A no to the node leaves the other ways, which may do the next time.
    for relay in [DataLaneFailure.Relay.declined, .nodeFailed("Sample"), .unavailable, .failed] {
      #expect(ending(relay) == .missed, "\(relay)")
    }
    #expect(Ending(HostRequestError(code: "forbidden", message: "")) == .over)
    #expect(Ending(HostRequestError(code: "unavailable", message: "")) == .missed)

    #expect(Ending(transportDropped: true, routeKind: .rdRelay) == .lost)
    #expect(Ending(transportDropped: true, routeKind: nil) == .cut)
    #expect(Ending(transportDropped: false, routeKind: .rdRelay) == .over)
    #expect(Ending(transportDropped: false, routeKind: nil) == .over)
    for reason in [RemoteDesktopCloseReason.hostDisconnected, .kickedByOwner, .disabled, .unknown] {
      #expect(Ending(reason) == .over, "\(reason)")
      #expect(Ending(reason: reason, transportDropped: false, routeKind: .p2p) == .over, "\(reason)")
    }
    #expect(Ending(reason: .pluginStopped, transportDropped: false, routeKind: .p2p) == .stopped)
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
  private mutating func granted(
    _ mode: RemoteDesktopMode, _ controller: RemoteDesktopControllerInfo?, isReplacing: Bool = false
  ) -> Bool {
    claim.granted(mode, controller: controller, own: ["last", "now"], isReplacing: isReplacing)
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

  /// A computer that was told whose place the picture takes decided on that already.
  @Test mutating func asksForNoMoreThanAComputerThatWasToldGave() {
    let goesOn = granted(.view, Self.phone, isReplacing: true)
    #expect(!goesOn && claim.mode == .view)
  }

  @Test mutating func namesTheLastViewerUntilTheUserHasItOpened() {
    #expect(claim.replaces == nil)
    claim.left("last")
    // One that never came to a viewer leaves the one before.
    claim.left(nil)
    #expect(claim.replaces == "last")
    claim.left("now")
    #expect(claim.replaces == "now")
    claim.openedByUser()
    #expect(claim.replaces == nil)
  }
}

@Suite struct RemoteDesktopStatusStateTests {
  @Test func staleUnsupportedFailureAfterReconnectPreservesNewStatus() {
    let available = RemoteDesktopHostStatus(
      supported: true, installed: true, enabled: true, permissionsReady: true)
    var state = RemoteDesktopStatusState()

    let appliedGen2 = state.apply(status: available, forGeneration: 2, currentGeneration: 2)
    #expect(appliedGen2)
    #expect(state.status == available)
    #expect(!state.unsupported)
    #expect(state.generation == 2)

    // A late unsupported/forbidden failure from connection generation 1 must be ignored.
    let staleFailed = state.markUnsupported(forGeneration: 1, currentGeneration: 2)
    #expect(!staleFailed)
    #expect(state.status == available)
    #expect(!state.unsupported)
    #expect(state.generation == 2)

    // A matching-generation failure still marks remote desktop unsupported and clears status.
    let currentFailed = state.markUnsupported(forGeneration: 2, currentGeneration: 2)
    #expect(currentFailed)
    #expect(state.status == nil)
    #expect(state.unsupported)
    #expect(state.generation == nil)
  }

  @Test func hostModelChecksGenerationBeforeMarkingRemoteDesktopUnsupported() throws {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let hostModel = try String(contentsOf: root.appending(path: "YuyuCode/App/HostModel.swift"), encoding: .utf8)
    let start = try #require(hostModel.range(of: "func refreshRemoteDesktopStatus() async {"))
    let end = try #require(hostModel[start.upperBound...].range(of: "func requestsMayDiffer("))
    let body = hostModel[start.lowerBound..<end.lowerBound]
    let catchRange = try #require(body.range(of: "error.isUnsupportedMethod || error.code == \"forbidden\""))
    let catchBody = body[catchRange.upperBound...]
    let checksGenerationOnCatch =
      catchBody.contains("next.markUnsupported(forGeneration: generation, currentGeneration: welcomeGeneration)")
    #expect(checksGenerationOnCatch)
  }
}
