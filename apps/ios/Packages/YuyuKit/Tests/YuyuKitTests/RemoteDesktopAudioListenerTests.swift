import Foundation
import Testing

@testable import YuyuKit

/// Stand in only for the system audio session. Events and ownership use the app's coordinator.
@MainActor private final class AudioSessionDevice {
  var busy = false
  var musicPlaying = false
  var configurationFails = false
  var calling = false
  var recording = false
  var route = MediaAudioPlaybackCoordinator.Output.headphones
  var activations = 0
  lazy var coordinator = MediaAudioPlaybackCoordinator(
    microphoneInUse: { [unowned self] in recording },
    callInProgress: { [unowned self] in calling },
    otherAudioActive: { [unowned self] in musicPlaying },
    output: { [unowned self] in route },
    apply: { [unowned self] action, _ in
      if action == .activatePlayback(mode: .mixWithOthers) {
        activations += 1
        if busy { return .busy }
        if configurationFails { return .failed }
      }
      return .success
    })
}

@MainActor private func until(_ place: SourceLocation = #_sourceLocation, _ ready: () -> Bool) async throws {
  let deadline = ContinuousClock.now + patience
  while !ready(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
  try #require(ready(), sourceLocation: place)
}

/// The other end of the viewer's encrypted connection. A test can hold an acknowledgement,
/// refuse an open, end the send half, or cancel an accepted stream with a reason.
@MainActor final class AudioDesktop {
  let lane: ClientDataLane
  let session: RemoteDesktopBinarySession
  private var ready = false
  private var live = false
  private var videoRequest: MuxIncomingRequest?
  private var control: MuxStream?
  private var video: MuxStream?
  private var pictures: [RemoteDesktopVideoPacket] = []
  private(set) var messages: [JSONValue] = []
  private(set) var answers = 0
  private(set) var channels: [String] = []
  private(set) var audio: [MuxStream] = []
  private(set) var failures: [RemoteDesktopAudioFailure] = []
  var holdAudio = false
  var pendingAudio: MuxIncomingRequest?
  var refusal: String?

  var viewer: JSONValue? { control?.meta?["viewerId"] }
  var attempts: Int { channels.count { $0 == "rd/audio" } }

  init(route: DataLaneRouteKind = .direct, mode: RemoteDesktopMode = .control) throws {
    let (device, computer) = MemoryTransport.pair()
    let ciphers = try connectedCiphers()
    lane = ClientDataLane(
      transport: device, channel: NoiseChannel(ciphers: ciphers.device), routeKind: route,
      welcomeVersion: 1, welcomeFeatures: [dataLaneFeature])
    session = RemoteDesktopBinarySession.attach(lane: lane, params: .init(mode: mode))
    Task { [weak self] in
      var incoming = NoiseChannel(ciphers: ciphers.host)
      let transport = NoiseStreamMuxTransport(transport: computer, channel: incoming)
      let mux = StreamMux(
        role: .responder, transport: transport,
        onIncoming: { [weak self] request in
          // handleJson calls this synchronously on the host reader below.
          MainActor.assumeIsolated { self?.accept(request) }
        })
      defer { mux.close() }
      while let frame = try? await computer.receive() {
        switch try incoming.open(frame) {
        case .json(let json)?: mux.handleJson(json)
        case .bytes(let id, let data)?: mux.handleBytes(stream: id, data: data)
        case nil: continue
        }
      }
    }
  }

  private func accept(_ request: MuxIncomingRequest) {
    guard case .plugin(RemoteDesktopBinaryConstants.pluginId, let channel) = request.target else {
      Issue.record("Unexpected stream target")
      return request.reject()
    }
    channels.append(channel)
    switch channel {
    case "rd/control":
      let stream = request.accept()
      control = stream
      Task { [weak self] in
        var decoder = RemoteDesktopControlDecoder()
        for await event in stream.events {
          guard case .data(let bytes) = event else { continue }
          stream.consume(bytes.count)
          let messages = try decoder.push(bytes)
          self?.messages += messages
        }
      }
    case "rd/video":
      videoRequest = request
    case "rd/audio":
      #expect(audio.allSatisfy { $0.isClosed })
      #expect(request.meta == ["viewerId": viewer ?? .null, "v": 1])
      if let refusal { return request.reject(HostRequestError(code: refusal, message: "Unavailable")) }
      if holdAudio {
        pendingAudio = request
        return
      }
      audio.append(request.accept())
    default:
      Issue.record("Unexpected desktop stream")
      request.reject()
    }
  }

  func open(
    _ listener: RemoteDesktopAudioListener, offersAudio: Bool = true, readyFirst: Bool = false,
    differentViewer: Bool = false, offersMute: Bool = false, offersLiteral: Bool = false
  ) async throws {
    listener.onFailure = { [weak self] in self?.failures.append($0) }
    Task { [weak self, session] in
      for await event in session.events {
        guard let self else { return }
        switch event {
        case .phase(.live, _): live = true
        case .control(.sessionReady): ready = true
        case .control(.audioMute(let status)):
          listener.receive(status)
          answers += 1
          continue
        case .videoEnded: break
        case .video(let packet):
          pictures.append(packet)
          continue
        default: continue
        }
        listener.update(session: session)
      }
    }
    try await until { self.videoRequest != nil }
    let request = try #require(videoRequest)
    let control = try #require(self.control)
    let id = try #require(viewer)
    #expect(request.meta?["viewerId"] == id)
    #expect(channels == ["rd/control", "rd/video"])
    if !readyFirst {
      video = request.accept()
      try await until { self.live }
    }
    var response: JSONObject = ["type": "session.ready", "viewerId": id, "mode": control.meta?["mode"] ?? .null]
    if differentViewer { response["viewerId"] = "another-viewer" }
    var caps: [JSONValue] = []
    if offersAudio {
      caps.append("audio.listen")
      if offersMute { caps.append("audio.mute") }
    }
    if offersLiteral { caps.append(.string(RemoteDesktopCapabilities.inputLiteral)) }
    if !caps.isEmpty { response["capabilities"] = .array(caps) }
    try await control.write(RemoteDesktopBinaryCodec.encodeControlMessage(.object(response)))
    try await until { self.ready }
    if readyFirst {
      #expect(attempts == 0)
      video = request.accept()
      try await until { self.live }
    }
  }

  /// Waits until the phone has taken it in.
  func answerMute(_ state: String, requested: Bool, denied: Bool = false) async throws {
    let heard = answers
    var status: JSONObject = ["type": "audio.mute.state", "state": .string(state), "requested": .bool(requested)]
    if denied { status["denied"] = true }
    try await #require(control).write(RemoteDesktopBinaryCodec.encodeControlMessage(.object(status)))
    try await until { self.answers > heard }
  }

  func listening(_ count: Int) async throws -> MuxStream {
    try await until {
      self.audio.count == count && self.audio.count { !$0.isClosed } == 1 && self.lane.activeStreams == 3
    }
    return try #require(audio.first { !$0.isClosed })
  }

  /// Check both directions after a failure with actual traffic on the original streams.
  func exchange() async throws {
    let input = RemoteDesktopViewerToHostControl.input(.key(code: "Tab", action: .press))
    let sent = messages.count
    session.send(input)
    let picture = RemoteDesktopVideoPacket(
      kind: .key, displayIndex: 0, cursorIncluded: false, hardwareEncoded: true, seq: UInt32(pictures.count + 1),
      timestampUs: 0, width: 1280, height: 800, payload: Data([1, 2, 3]))
    let video = try #require(self.video)
    try await video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(picture))
    try await until { self.messages.dropFirst(sent).contains(input.json) && self.pictures.contains(picture) }
    #expect(!session.isClosed && !lane.isClosed)
  }

  func endVideo(cancel: Bool) async throws {
    let video = try #require(self.video)
    if cancel { video.cancel() } else { try await video.end() }
  }

  func close() {
    session.close()
    lane.close()
  }
}

@MainActor @Suite(ShownLanguageScope("en")) final class RemoteDesktopAudioListenerTests {
  private let domain = "DesktopAudio." + UUID().uuidString
  private let output = RemoteDesktopAudioTests.Sound()
  private let access = RemoteDesktopAudioAccess()

  deinit { UserDefaults(suiteName: domain)?.removePersistentDomain(forName: domain) }

  private func listener(_ id: String = "first", supported: Bool = true) -> RemoteDesktopAudioListener {
    access.update(AppLockState(isEnabled: false), unlocking: false)
    let phone = RemoteDesktopAudioListener(
      hostID: id, access: access, defaults: UserDefaults(suiteName: domain)!, decoder: supported ? output : nil,
      player: output, retryDelay: .milliseconds(30))
    phone.setWindowActive(true)
    return phone
  }

  @Test(arguments: ["quiet", "missing", "loud", "lastQuiet"])
  func burstKeepsTenFramesAndDecodesEachPacketOnce(_ scenario: String) async throws {
    let phone = listener()
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let sound = try await host.listening(1)
    var levels: [UInt8] = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    if scenario == "lastQuiet" {
      levels.append(0)
    } else {
      levels.insert(scenario == "loud" ? 15 : 0, at: 1)
    }
    var bytes = Data()
    var sent: [UInt8] = []
    for (seq, level) in levels.enumerated() {
      if seq == 1 && scenario == "missing" { continue }
      bytes.append(contentsOf: [1, 0, 0, 1, 0, 0, 0, UInt8(seq), 0, 0, 0, 0, 0, 0, 0, 0, level])
      sent.append(level)
    }
    try await sound.write(bytes)
    try await until { self.output.decoded.count == sent.count }
    #expect(phone.bufferedFrames + output.played.count == 10)
    try await until { self.output.played.count == 10 }
    #expect(phone.bufferedFrames == 0)
    #expect(output.decoded == sent)
    let first = scenario == "loud" ? 15 : 10
    #expect(output.levels == [first, 20, 30, 40, 50, 60, 70, 80, 90, 100])
    #expect(host.attempts == 1 && host.failures.isEmpty)
    phone.update(session: nil)
  }

  @Test func discontinuityKeepsTheStreamAndRendersOnlyTheNewSegment() async throws {
    func packet(_ seq: UInt8, _ level: UInt8, flags: UInt8 = 0) -> Data {
      Data([1, flags, 0, 1, 0, 0, 0, seq, 0, 0, 0, 0, 0, 0, 0, 0, level])
    }
    output.delayRendering = true
    let phone = listener()
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let stream = try await host.listening(1)
    try await stream.write(packet(0, 10) + packet(1, 20) + packet(2, 30))
    try await until { !self.output.pending.isEmpty }
    // A stale payload that would fail decoding must not cancel this stream.
    let obsolete = packet(3, 255)
    let next = packet(4, 40, flags: 1) + packet(5, 50) + packet(6, 60)
    try await stream.write(obsolete + next)
    try await until { self.output.decoded.last == 60 && self.output.pending.count >= 3 }
    output.render()
    #expect(output.decoded == [10, 20, 30, 40, 50, 60] && output.levels == [40, 50, 60])
    #expect(host.attempts == 1 && host.failures.isEmpty && !stream.isClosed)
    phone.update(session: nil)
  }

  @Test(arguments: ["old", "noDecoder", "differentViewer"])
  func onlyAnEligibleViewerCanListen(_ condition: String) async throws {
    let phone = listener(supported: condition != "noDecoder")
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone, offersAudio: condition != "old", differentViewer: condition == "differentViewer")
    #expect(!phone.visible)
    phone.toggle()
    try await host.exchange()
    #expect(host.channels == ["rd/control", "rd/video"])
    #expect(!phone.selected && host.lane.activeStreams == 2)
  }

  @Test func viewOnlyCanListenAndCancelAnUnacknowledgedOpen() async throws {
    let phone = listener()
    let host = try AudioDesktop(mode: .view)
    defer { host.close() }
    try await host.open(phone)
    #expect(phone.visible && !phone.selected)
    #expect(host.attempts == 0)
    host.holdAudio = true
    phone.toggle()
    try await until { host.pendingAudio != nil }
    phone.toggle()
    try await until { host.lane.activeStreams == 2 }
    let pending = try #require(host.pendingAudio)
    let late = pending.accept()
    try await until { late.isClosed }
    host.holdAudio = false
    for _ in 0..<5 { phone.toggle() }
    try await until { host.audio.contains { !$0.isClosed } && host.lane.activeStreams == 3 }
    #expect(host.audio.filter { !$0.isClosed }.count == 1)
    for _ in 0..<3 { phone.toggle() }
    try await until { host.audio.allSatisfy(\.isClosed) && host.lane.activeStreams == 2 }
    #expect(!phone.selected && host.failures.isEmpty)
  }

  @Test(arguments: ["audio_unsupported", "audio_denied", "audio_failed"])
  func onlyCaptureFailureRetriesAndTheDesktopSurvives(_ code: String) async throws {
    let phone = listener()
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    host.refusal = code
    phone.toggle()
    try await until { !host.failures.isEmpty }
    try await host.exchange()
    #expect(!phone.selected && host.lane.activeStreams == 2)
    #expect(host.attempts == (code == "audio_failed" ? 2 : 1))
    #expect(host.failures.map(\.rawValue) == [code])
    let error = try #require(host.failures.first)
    let expected = [
      "audio_unsupported": "This computer can't share its sound",
      "audio_denied": "Allow audio recording in that computer's system settings",
      "audio_failed": "The sound stopped. Tap to try again",
    ]
    #expect(String(localized: error.message) == expected[code])
  }

  @Test func malformedStreamRetriesOnceAndCancellationUsesItsOwnReason() async throws {
    let phone = listener()
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let first = try await host.listening(1)
    try await first.write(Data(repeating: 0, count: 16))
    let retry = try await host.listening(2)
    #expect(first.isClosed && host.failures.isEmpty)
    retry.cancel(HostRequestError(code: "audio_denied", message: "Denied"))
    try await until { !host.failures.isEmpty }
    try await host.exchange()
    #expect(host.failures == [.denied])
    #expect(host.attempts == 2 && !phone.selected)
  }

  @Test func briefInactivityKeepsTheSoundRetryDeadlineAndLimit() async throws {
    access.update(AppLockState(isEnabled: false), unlocking: false)
    let phone = RemoteDesktopAudioListener(
      hostID: "first", access: access, defaults: UserDefaults(suiteName: domain)!, decoder: output, player: output)
    phone.setWindowActive(true)
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let first = try await host.listening(1)
    let start = ContinuousClock.now
    first.cancel(HostRequestError(code: "audio_failed", message: "Stopped"))
    try await until { self.output.stops > 0 }
    host.refusal = "audio_failed"
    phone.setWindowActive(false)
    phone.setWindowActive(true)
    try await until { host.attempts >= 2 }
    #expect(ContinuousClock.now - start >= .seconds(1))
    try await until { !host.failures.isEmpty }
    #expect(host.attempts == 2 && host.failures == [.failed])
    try await host.exchange()
  }

  @Test func briefInactivityKeepsTheSoundRetryLimitWhenBusy() async throws {
    let phone = listener()
    let system = AudioSessionDevice()
    system.coordinator.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let first = try await host.listening(1)
    try await until { system.activations == 1 }
    system.busy = true
    first.cancel(HostRequestError(code: "audio_failed", message: "Stopped"))
    try await until { system.activations == 2 }
    system.busy = false
    system.configurationFails = true
    system.coordinator.playbackAvailable()
    try await until { !host.failures.isEmpty }
    #expect(system.activations == 3 && host.attempts == 2 && host.failures == [.failed])
    try await host.exchange()
  }

  @Test func stoppingDuringTheRetryDelayPreventsAnotherOpen() async throws {
    access.update(AppLockState(isEnabled: false), unlocking: false)
    let phone = RemoteDesktopAudioListener(
      hostID: "first", access: access, defaults: UserDefaults(suiteName: domain)!, decoder: output, player: output)
    phone.setWindowActive(true)
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let first = try await host.listening(1)
    first.cancel(HostRequestError(code: "audio_failed", message: "Stopped"))
    try await until { self.output.stops > 0 }
    #expect(phone.selected)
    phone.toggle()
    try await Task.sleep(for: .milliseconds(1100))
    try await host.exchange()
    #expect(!phone.selected && host.attempts == 1 && host.failures.isEmpty)
  }

  @Test func silenceIsNotAnEndAndARegularEndDoesNotReopen() async throws {
    let phone = listener()
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let stream = try await host.listening(1)
    try await Task.sleep(for: .milliseconds(1200))
    #expect(phone.selected && host.attempts == 1 && output.played.isEmpty)
    try await stream.end()
    try await until { !phone.selected && host.lane.activeStreams == 2 }
    try await host.exchange()
    #expect(host.failures.isEmpty && host.attempts == 1)
  }

  @Test(arguments: [false, true])
  func displayBackgroundAndNewRouteRespectTheChoice(listen: Bool) async throws {
    let phone = listener()
    let first = try AudioDesktop()
    defer { first.close() }
    try await first.open(phone)
    if listen {
      phone.toggle()
      _ = try await first.listening(1)
    }
    let select = RemoteDesktopViewerToHostControl.sessionSelectDisplay(displayIndex: 1)
    first.session.send(select)
    try await until { first.messages.contains(select.json) }
    #expect(first.lane.activeStreams == (listen ? 3 : 2))

    phone.setWindowActive(false)
    try await until { first.audio.allSatisfy(\.isClosed) && first.lane.activeStreams == 2 }
    phone.setWindowActive(true)
    if listen { _ = try await first.listening(2) }
    try await first.exchange()
    #expect(first.attempts == (listen ? 2 : 0))

    // Let the audio reader hear the lane close before the app tears down the session.
    first.lane.close()
    try await until { first.session.isClosed }
    phone.update(session: nil)
    #expect(first.failures.isEmpty)
    let next = try AudioDesktop(route: .p2p)
    defer { next.close() }
    try await next.open(phone, readyFirst: true)
    #expect(next.viewer != first.viewer)
    if listen {
      let stream = try await next.listening(1)
      #expect(stream.meta?["viewerId"] == next.viewer)
    }
    try await next.exchange()
    #expect(phone.selected == listen && next.attempts == (listen ? 1 : 0))
    phone.update(session: nil)
    try await until { next.lane.activeStreams == 2 }
  }

  @Test(arguments: [false, true])
  func losingOnlyThePictureStopsSoundAndKeepsTheChoice(cancel: Bool) async throws {
    let phone = listener()
    let first = try AudioDesktop()
    defer { first.close() }
    try await first.open(phone)
    phone.toggle()
    let stream = try await first.listening(1)
    try await first.endVideo(cancel: cancel)
    try await until { stream.isClosed && !phone.visible }
    #expect(!first.session.isClosed && !first.lane.isClosed && first.failures.isEmpty)
    #expect(first.attempts == 1 && first.session.audioPath == nil)
    let next = try AudioDesktop()
    defer { next.close() }
    try await next.open(phone)
    _ = try await next.listening(1)
    #expect(phone.selected)
    phone.update(session: nil)
  }

  @Test func endingSoundBeforeThePicturePreservesTheChoiceForTheNextViewer() async throws {
    let phone = listener()
    let first = try AudioDesktop()
    defer { first.close() }
    try await first.open(phone)
    phone.toggle()
    let sound = try await first.listening(1)
    // A desktop closing its viewer can send this before closing video and control.
    sound.cancel()
    try await until { !phone.selected && first.lane.activeStreams == 2 }
    try await first.exchange()
    #expect(first.attempts == 1 && first.failures.isEmpty)
    phone.update(session: nil)
    let next = try AudioDesktop()
    defer { next.close() }
    try await next.open(phone)
    let replacement = try await next.listening(1)
    #expect(phone.selected && replacement.meta?["viewerId"] == next.viewer)
    phone.update(session: nil)
    let reopened = try AudioDesktop()
    defer { reopened.close() }
    let sameComputer = listener()
    try await reopened.open(sameComputer)
    _ = try await reopened.listening(1)
    sameComputer.update(session: nil)
  }

  @Test(arguments: [0, 60], [true, false])
  func soundFollowsTheWindowAndCompletedUnlock(delay: Int, listen: Bool) async throws {
    var app = MultiSceneAppLockState<Int>(isEnabled: true, locked: false)
    app.setGuardsMain(true)
    let start = Date(timeIntervalSinceReferenceDate: 4_000)
    app.connect(scene: 1, phase: .active, isEnabled: true, delaySeconds: delay, now: start)
    let phone = listener()
    access.update(app.lock, unlocking: false)
    let system = AudioSessionDevice()
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let first = try AudioDesktop()
    defer { first.close() }
    try await first.open(phone)
    if listen {
      phone.toggle()
      _ = try await first.listening(1)
      try await until { audio.hasActivePlayback }
    }
    phone.setWindowActive(false)
    app.scenePhaseChanged(scene: 1, to: .background, isEnabled: true, delaySeconds: delay, now: start)
    access.update(app.lock, unlocking: false)
    phone.update(session: nil)
    try await until { first.lane.activeStreams == 2 }
    let initialActivations = system.activations

    // The desktop window can become active before the app settles the grace period.
    app.scenePhaseChanged(
      scene: 1, to: .inactive, isEnabled: true, delaySeconds: delay, now: start.addingTimeInterval(59))
    access.update(app.lock, unlocking: false)
    phone.setWindowActive(true)
    let next = try AudioDesktop()
    defer { next.close() }
    try await next.open(phone)
    func checkSilent() async throws {
      try await next.exchange()
      #expect(next.attempts == 0 && next.lane.activeStreams == 2)
      #expect(system.activations == initialActivations && !audio.hasActivePlayback)
      #expect(self.output.played.isEmpty && phone.selected == listen)
    }
    try await checkSilent()
    app.scenePhaseChanged(
      scene: 1, to: .active, isEnabled: true, delaySeconds: delay, now: start.addingTimeInterval(61))
    #expect(app.lock.locked)
    access.update(app.lock, unlocking: false)
    try await checkSilent()
    for outcome in [AppLockState.ConfirmationOutcome.cancelled, .failed("Unavailable"), .confirmed] {
      access.update(app.lock, unlocking: true)
      try await checkSilent()
      switch outcome {
      case .cancelled, .failed: app.didDeclineUnlock()
      case .confirmed: app.didUnlock()
      }
      access.update(app.lock, unlocking: true)
      try await checkSilent()
      access.update(app.lock, unlocking: false)
      if outcome != .confirmed { try await checkSilent() }
    }
    phone.setWindowActive(true)
    access.update(app.lock, unlocking: false)
    if listen {
      _ = try await next.listening(1)
      try await until { audio.hasActivePlayback }
    }
    try await next.exchange()
    #expect(next.attempts == (listen ? 1 : 0))
    #expect(system.activations == initialActivations + (listen ? 1 : 0))
    phone.update(session: nil)
  }

  @Test(arguments: [true, false])
  func lockingCancelsAPendingOpenBeforeItsReply(rechecking: Bool) async throws {
    let phone = listener()
    let system = AudioSessionDevice()
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    host.holdAudio = true
    if rechecking { audio.interruptionBegan() }
    phone.toggle()
    try await until { host.pendingAudio != nil }
    let pending = try #require(host.pendingAudio)
    #expect(audio.hasActivePlayback == rechecking)
    var lock = AppLockState(isEnabled: true)
    access.update(lock, unlocking: false)
    #expect(!audio.hasActivePlayback && phone.selected)
    try await until { host.lane.activeStreams == 2 }
    let late = pending.accept()
    try await until { late.isClosed }
    try await host.exchange()
    #expect(output.played.isEmpty && system.activations == (rechecking ? 1 : 0))
    #expect(host.attempts == 1 && host.failures.isEmpty)
    host.holdAudio = false
    phone.setWindowActive(false)
    lock.didUnlock()
    access.update(lock, unlocking: false)
    try await host.exchange()
    #expect(host.attempts == 1)
    phone.setWindowActive(true)
    let sound = try await host.listening(1)
    try await until { audio.hasActivePlayback }
    #expect(host.attempts == 2)
    var frames = Data()
    for seq: UInt8 in 0..<10 {
      frames.append(contentsOf: [1, 0, 0, 1, 0, 0, 0, seq, 0, 0, 0, 0, 0, 0, 0, 0, 1])
    }
    try await sound.write(frames)
    try await until { !self.output.played.isEmpty }
    let played = output.played.count
    let stops = output.stops
    access.update(lock, unlocking: true)
    #expect(!audio.hasActivePlayback && phone.selected)
    #expect(output.stops == stops + 1 && phone.bufferedFrames == 0)
    try await until { sound.isClosed && host.lane.activeStreams == 2 }
    try await Task.sleep(for: .milliseconds(50))
    #expect(output.played.count == played)
    phone.update(session: nil)
  }

  @Test(arguments: [true, false])
  func foregroundRechecksAMissingInterruptionEndOnce(viewerFirst: Bool) async throws {
    let phone = listener()
    let system = AudioSessionDevice()
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let first = try AudioDesktop()
    defer { first.close() }
    try await first.open(phone)
    phone.toggle()
    let old = try await first.listening(1)
    try await until { audio.hasActivePlayback }
    audio.interruptionBegan()
    try await until { old.isClosed }
    phone.setWindowActive(false)
    phone.update(session: nil)
    let next = try AudioDesktop(route: .p2p)
    defer { next.close() }
    if !viewerFirst { phone.setWindowActive(true) }
    try await next.open(phone)
    if viewerFirst {
      try await next.exchange()
      #expect(next.attempts == 0 && system.activations == 1)
      phone.setWindowActive(true)
    }
    phone.setWindowActive(true)
    phone.update(session: next.session)
    let resumed = try await next.listening(1)
    try await next.exchange()
    #expect(next.viewer != first.viewer && resumed.meta?["viewerId"] == next.viewer)
    #expect(next.attempts == 1 && system.activations == 2 && audio.hasActivePlayback)
    audio.interruptionEnded(shouldResume: false)
    try await until { resumed.isClosed }
    #expect(!phone.selected && !audio.hasActivePlayback)
    phone.update(session: nil)
  }

  @Test(arguments: ["busy", "call", "voice", "denied", "off", "unplugged", "speaker"])
  func interruptionRecheckHonorsSystemAndManualChoice(_ condition: String) async throws {
    let phone = listener()
    let system = AudioSessionDevice()
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let old = try await host.listening(1)
    try await until { audio.hasActivePlayback }
    audio.interruptionBegan()
    try await until { old.isClosed }
    phone.setWindowActive(false)
    switch condition {
    case "busy": system.busy = true
    case "call": system.calling = true
    case "voice":
      system.recording = true
      audio.voiceInputChanged(true)
    case "denied": audio.interruptionEnded(shouldResume: false)
    case "off": phone.toggle()
    case "unplugged": audio.routeUnavailable()
    default: system.route = .speaker
    }
    phone.setWindowActive(true)
    phone.setWindowActive(true)
    try await host.exchange()
    let temporary = ["busy", "call", "voice"].contains(condition)
    #expect(host.attempts == 1 && !audio.hasActivePlayback && host.failures.isEmpty)
    #expect(system.activations == (["busy", "speaker"].contains(condition) ? 2 : 1))
    #expect(phone.selected == temporary)
    let saved = UserDefaults(suiteName: domain)!.bool(forKey: "remoteDesktop.sound.first")
    let shouldBeSaved = !["off", "unplugged", "speaker"].contains(condition)
    #expect(saved == shouldBeSaved)
    system.busy = false
    system.calling = false
    if condition == "voice" {
      system.recording = false
      audio.voiceInputChanged(false)
    } else if condition == "call" {
      audio.callsChanged()
    } else {
      audio.playbackAvailable()
    }
    if !temporary {
      audio.callsChanged()
      audio.interruptionEnded(shouldResume: true)
      try await host.exchange()
      #expect(!phone.selected && host.attempts == 1 && !audio.hasActivePlayback)
      return
    }
    _ = try await host.listening(2)
    try await until { audio.hasActivePlayback }
    #expect(system.activations == (condition == "busy" ? 3 : 2))
    #expect(phone.selected && host.attempts == 2)
    phone.update(session: nil)
    #expect(!audio.hasActivePlayback)
  }

  @Test(arguments: [true, false])
  func interruptionEndBeforeReleaseOnlyReopensTheCurrentViewer(call: Bool) async throws {
    let phone = listener()
    let system = AudioSessionDevice()
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let first = try AudioDesktop()
    defer { first.close() }
    try await first.open(phone)
    phone.toggle()
    let old = try await first.listening(1)
    try await until { audio.hasActivePlayback }
    system.calling = call
    system.busy = !call
    system.musicPlaying = !call
    if call { audio.callsChanged() } else { audio.interruptionBegan() }
    try await until { old.isClosed }
    audio.interruptionEnded(shouldResume: true)
    try await first.exchange()
    #expect(first.attempts == 1 && !audio.hasActivePlayback && phone.selected)
    phone.update(session: nil)
    let next = try AudioDesktop(route: .p2p)
    defer { next.close() }
    try await next.open(phone)
    try await next.exchange()
    #expect(next.attempts == 0 && next.failures.isEmpty)
    system.calling = false
    system.busy = false
    system.musicPlaying = false
    if call { audio.callsChanged() } else { audio.playbackAvailable() }
    audio.interruptionEnded(shouldResume: true)
    let resumed = try await next.listening(1)
    audio.playbackAvailable()
    audio.callsChanged()
    try await next.exchange()
    #expect(first.attempts == 1 && next.attempts == 1 && audio.hasActivePlayback)
    #expect(resumed.meta?["viewerId"] == next.viewer && next.viewer != first.viewer)
    phone.update(session: nil)
  }

  @Test(arguments: [false, true])
  func busySessionCanRecoverWithoutAnotherInterruptionNotification(musicPlaying: Bool) async throws {
    let phone = listener()
    let time = DesktopClock()
    phone.sleepForRecheck = { [clock = time.clock] in
      _ = clock.now()
      try await clock.sleep($0)
    }
    let system = AudioSessionDevice()
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let old = try await host.listening(1)
    try await until { audio.hasActivePlayback }
    audio.interruptionBegan()
    try await until { old.isClosed }
    audio.applicationActiveChanged(false)
    system.busy = true
    system.musicPlaying = musicPlaying
    audio.applicationActiveChanged(true)
    try await until { time.isSlept }
    #expect(system.activations == 2)
    try await host.exchange()
    #expect(phone.selected && host.attempts == 1 && !audio.hasActivePlayback)
    for cycle in 1...10 {
      time.skip(.milliseconds(2_999))
      try #require(time.isSlept)
      time.skip(.milliseconds(1))
      try await until { time.isSlept }
      #expect(system.activations == 2 + cycle)
      #expect(phone.selected && !audio.hasActivePlayback && host.failures.isEmpty)
      #expect(host.attempts == 1 && host.lane.activeStreams == 2)
    }
    #expect(UserDefaults(suiteName: domain)!.bool(forKey: "remoteDesktop.sound.first"))
    system.busy = false
    time.skip(.seconds(3))
    _ = try await host.listening(2)
    try await host.exchange()
    #expect(system.activations == 13 && phone.selected && !time.isSlept)
    #expect(host.failures.isEmpty && host.attempts == 2 && audio.hasActivePlayback)
    phone.update(session: nil)
  }

  @Test(arguments: [true, false])
  func configurationFailureRetriesOnceAndReportsFailure(rechecking: Bool) async throws {
    let phone = listener()
    let system = AudioSessionDevice()
    system.configurationFails = true
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    if rechecking { audio.interruptionBegan() }
    phone.toggle()
    try await until { !host.failures.isEmpty }
    audio.playbackAvailable()
    try await host.exchange()
    #expect(system.activations == 2 && host.failures == [.failed])
    #expect(host.attempts == (rechecking ? 0 : 2))
    #expect(!phone.selected && !audio.hasActivePlayback && host.lane.activeStreams == 2)
    phone.update(session: nil)
  }

  @Test(arguments: [true, false])
  func finishingDictationDuringLockWaitsForBothWindowAndUnlock(applicationFirst: Bool) async throws {
    let phone = listener()
    let system = AudioSessionDevice()
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let old = try await host.listening(1)
    try await until { audio.hasActivePlayback }
    system.recording = true
    audio.voiceInputChanged(true)
    try await until { old.isClosed }
    var lock = AppLockState(isEnabled: true, locked: false)
    lock.setGuardsMain(true)
    if applicationFirst {
      // The recorder can finish before the scene and SwiftUI publish their inactive phases.
      audio.applicationActiveChanged(false)
    } else {
      phone.setWindowActive(false)
    }
    system.recording = false
    audio.voiceInputChanged(false)
    try await host.exchange()
    #expect(host.attempts == 1 && system.activations == 1)
    lock.sceneChanged(from: .active, to: .inactive, isEnabled: true, delaySeconds: 0)
    access.update(lock, unlocking: false)
    audio.applicationActiveChanged(false)
    phone.setWindowActive(false)
    lock.sceneChanged(from: .inactive, to: .background, isEnabled: true, delaySeconds: 0)
    access.update(lock, unlocking: false)
    audio.applicationActiveChanged(true)
    phone.setWindowActive(true)
    lock.sceneChanged(from: .background, to: .active, isEnabled: true, delaySeconds: 0)
    access.update(lock, unlocking: false)
    audio.playbackAvailable()
    try await host.exchange()
    #expect(lock.locked && phone.selected && !audio.hasActivePlayback)
    #expect(host.attempts == 1 && system.activations == 1)
    lock.didUnlock()
    access.update(lock, unlocking: false)
    _ = try await host.listening(2)
    try await until { audio.hasActivePlayback }
    #expect(system.activations == 2)
    phone.update(session: nil)
  }

  @Test(arguments: [0, 1])
  func soundWaitsUntilBothWindowsStopRecording(first: Int) async throws {
    final class Recorder {}
    let recorders = [Recorder(), Recorder()]
    var voice = VoiceAudioHolders()
    let phone = listener()
    let system = AudioSessionDevice()
    let audio = system.coordinator
    audio.registerDesktop(phone, owner: .remoteDesktop(UUID()))
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let old = try await host.listening(1)
    try await until { audio.hasActivePlayback }
    for recorder in recorders {
      audio.voiceInputChanged(true)
      voice.take(recorder)
      system.recording = voice.isHeld
    }
    try await until { old.isClosed }
    // Cancelling after an error gives back a second time.
    for _ in 1...2 {
      let ended = voice.giveBack(recorders[first])
      #expect(!ended && voice.isHeld)
    }
    system.recording = voice.isHeld
    audio.applicationActiveChanged(true)
    try await host.exchange()
    #expect(phone.selected && !audio.hasActivePlayback && host.attempts == 1)
    let ended = voice.giveBack(recorders[1 - first])
    #expect(ended && !voice.isHeld)
    system.recording = voice.isHeld
    audio.voiceInputChanged(false)
    _ = try await host.listening(2)
    try await until { audio.hasActivePlayback }
    let again = voice.giveBack(recorders[1 - first])
    #expect(!again)
    voice.take(recorders[first])
    #expect(voice.isHeld)
    phone.update(session: nil)
  }

  @Test func losingHeadphonesWhileInterruptedCancelsAutoResume() async throws {
    let phone = listener()
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let audio = try await host.listening(1)
    phone.interruptionBegan()
    try await until { audio.isClosed }
    phone.headphonesRemoved()
    phone.interruptionEnded(shouldResume: true)
    try await host.exchange()
    #expect(!phone.selected && host.attempts == 1)
    phone.toggle()
    _ = try await host.listening(2)
    phone.update(session: nil)
  }

  @Test func dictationAndCallsPauseButHeadphonesDisconnectForGood() async throws {
    let phone = listener()
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone)
    phone.toggle()
    let first = try await host.listening(1)
    var frames = Data()
    for seq: UInt8 in 0..<3 {
      frames.append(contentsOf: [1, 0, 0, 1, 0, 0, 0, seq, 0, 0, 0, 0, 0, 0, 0, 0, 1])
    }
    try await first.write(frames)
    try await until { !self.output.played.isEmpty }
    let stops = output.stops
    phone.setSuspended(true)
    #expect(output.stops > stops && phone.selected)
    try await until { first.isClosed }
    phone.setSuspended(false)
    let second = try await host.listening(2)
    phone.interruptionBegan()
    try await until { second.isClosed }
    phone.setSuspended(true)
    phone.interruptionEnded(shouldResume: true)
    try await host.exchange()
    #expect(host.attempts == 2 && phone.selected)
    phone.setSuspended(false)
    let third = try await host.listening(3)
    phone.headphonesRemoved()
    try await until { third.isClosed }
    phone.setWindowActive(false)
    phone.setWindowActive(true)
    try await host.exchange()
    #expect(!phone.selected && host.attempts == 3 && host.failures.isEmpty)
    phone.update(session: nil)
    let reopened = try AudioDesktop()
    defer { reopened.close() }
    let same = listener()
    try await reopened.open(same)
    try await reopened.exchange()
    #expect(!same.selected && reopened.attempts == 0)
  }

  @Test func removingHeadphonesAfterPreemptionAlsoClearsTheSavedChoice() async throws {
    let phone = listener()
    let first = try AudioDesktop()
    defer { first.close() }
    try await first.open(phone)
    phone.toggle()
    let stream = try await first.listening(1)
    phone.preempted()
    try await until { stream.isClosed }
    phone.headphonesRemoved()
    phone.update(session: nil)
    let next = try AudioDesktop()
    defer { next.close() }
    let same = listener()
    try await next.open(same)
    try await next.exchange()
    #expect(!same.selected && next.attempts == 0)
  }

  @Test func listeningIsRememberedOnlyForTheSameComputer() async throws {
    for (id, resumes) in [("first", false), ("other", false), ("first", true)] {
      let phone = listener(id)
      let host = try AudioDesktop()
      defer { host.close() }
      try await host.open(phone)
      #expect(phone.selected == resumes)
      if resumes {
        _ = try await host.listening(1)
      } else {
        try await host.exchange()
        #expect(host.attempts == 0)
        if id == "first" {
          phone.toggle()
          _ = try await host.listening(1)
        }
      }
      phone.update(session: nil)
      try await until { host.lane.activeStreams == 2 }
    }
  }

  @Test func dedicatedAudioRequiresItsPreparedDesktopAndBothStreams() {
    let scope = RDStreamScope(viewerId: "desktop")
    let sound = LaneTarget.plugin(pluginId: RemoteDesktopBinaryConstants.pluginId, channel: "rd/audio")
    let metadata: JSONObject = ["viewerId": "desktop", "v": 1]
    let window = RDStreamScope(viewerId: "desktop", purpose: .computerLive)
    #expect(!window.take(sound, meta: metadata))
    for channel in ["rd/control", "rd/video"] {
      #expect(!scope.take(sound, meta: metadata))
      let target = LaneTarget.plugin(pluginId: RemoteDesktopBinaryConstants.pluginId, channel: channel)
      #expect(scope.take(target, meta: ["viewerId": "desktop"]))
    }
    #expect(!scope.take(sound, meta: ["viewerId": "other", "v": 1]))
    #expect(!scope.take(sound, meta: ["viewerId": "desktop", "v": 2]))
    #expect(!scope.take(sound, meta: ["viewerId": "desktop", "v": 1, "extra": true]))
    #expect(scope.take(sound, meta: metadata))
  }
}

/// Exercise the same encrypted viewer used for desktop sound, with just control and video open.
@MainActor @Suite struct RemoteDesktopShortcutSessionTests {
  @Test(arguments: [true, false])
  func onlyThePastePresetOffersTheLocalClipboard(mac: Bool) async throws {
    let desktop = try AudioDesktop()
    defer { desktop.close() }
    let phone = RemoteDesktopAudioListener(
      hostID: "viewer", access: .init(), decoder: nil, player: RemoteDesktopAudioTests.Sound())
    try await desktop.open(phone, offersAudio: false)
    let input = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: true, session: desktop.session)
    let paste = try #require(RemoteDesktopShortcut.preset("paste", isMac: mac))
    let key = paste.key(isMac: mac)
    let custom = try #require(RemoteDesktopShortcut.custom(id: "u-1234abcd", key: key))
    var offers = 0
    func press(_ item: RemoteDesktopShortcut, shared: Bool) -> Bool {
      input.send(
        item, isMac: mac,
        paste: {
          offers += 1
          return shared
        },
        legacy: { _ in Issue.record("A binary shortcut must not use RPC") })
    }
    #expect(press(paste, shared: true))
    try await desktop.exchange()
    #expect(desktop.messages.allSatisfy { $0["type"] != "input" || $0["event"]?["code"] == "Tab" })
    #expect(press(paste, shared: false))
    #expect(press(custom, shared: true))
    #expect(offers == 2)
    try await desktop.exchange()
    let messages = desktop.messages.filter { $0["type"] == "input" && $0["event"]?["code"] != "Tab" }
    let expected = key.events.map { RemoteDesktopViewerToHostControl.input($0).json }
    #expect(messages == expected + expected)
  }

  @Test(arguments: [false, true])
  func macCtrlShortcutsRequireInputLiteralCapabilityOverBinarySession(offersLiteral: Bool) async throws {
    let desktop = try AudioDesktop()
    defer { desktop.close() }
    let phone = RemoteDesktopAudioListener(
      hostID: "viewer", access: .init(), decoder: nil, player: RemoteDesktopAudioTests.Sound())
    try await desktop.open(phone, offersAudio: false, offersLiteral: offersLiteral)
    #expect(desktop.session.supportsLiteralInput == offersLiteral)
    let input = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: true, session: desktop.session)
    #expect(input.supportsLiteralInput == offersLiteral)

    let allWindows = try #require(RemoteDesktopShortcut.preset("allWindows", isMac: true, hand: true))
    let lockScreen = try #require(RemoteDesktopShortcut.preset("lockScreen", isMac: true, hand: true))
    let customCtrl = try #require(
      RemoteDesktopShortcut.custom(id: "u-0az19t5k", key: .init(code: "ArrowUp", modifiers: [.ctrl, .alt])))
    let copy = try #require(RemoteDesktopShortcut.preset("copy", isMac: true, hand: true))
    let taskManager = try #require(RemoteDesktopShortcut.preset("taskManager", isMac: false, hand: true))

    var expected: [JSONValue] = []
    for item in [allWindows, lockScreen, customCtrl] {
      #expect(input.canSend(item, isMac: true) == offersLiteral)
      let sent = input.send(
        item, isMac: true, paste: { false },
        legacy: { _ in Issue.record("A binary shortcut must not use RPC") })
      #expect(sent == offersLiteral)
      if offersLiteral {
        expected += item.key(isMac: true).events(literal: true).map {
          RemoteDesktopViewerToHostControl.input($0).json
        }
      }
    }

    // Non-Ctrl Mac shortcut and Windows Ctrl shortcut always send without literal: true.
    #expect(input.canSend(copy, isMac: true))
    #expect(input.send(copy, isMac: true, paste: { false }, legacy: { _ in Issue.record("Unexpected RPC") }))
    expected += copy.key(isMac: true).events.map { RemoteDesktopViewerToHostControl.input($0).json }

    #expect(input.canSend(taskManager, isMac: false))
    #expect(input.send(taskManager, isMac: false, paste: { false }, legacy: { _ in Issue.record("Unexpected RPC") }))
    expected += taskManager.key(isMac: false).events.map { RemoteDesktopViewerToHostControl.input($0).json }

    try await desktop.exchange()
    let messages = desktop.messages.filter { $0["type"] == "input" && $0["event"]?["code"] != "Tab" }
    #expect(messages == expected)
  }

  @Test(arguments: ["live", "view", "waiting", "inactive", "disconnected", "closed"])
  func onlyTheInteractiveViewerSendsShortcutEdges(_ state: String) async throws {
    let desktop = try AudioDesktop(mode: state == "view" ? .view : .control)
    defer { desktop.close() }
    let phone = RemoteDesktopAudioListener(
      hostID: "viewer", access: .init(), decoder: nil, player: RemoteDesktopAudioTests.Sound())
    try await desktop.open(phone, offersAudio: false)
    if state == "closed" { desktop.session.close() }
    let input = RemoteDesktopShortcutInput(
      canControl: state != "view" && state != "waiting",
      connection: state == "disconnected" ? .reconnecting : .connected,
      foreground: state != "inactive", session: desktop.session)
    let key = RemoteDesktopShortcut.Key(code: "KeyK", modifiers: [.shift, .meta])
    let sent = input.send(key) { _ in Issue.record("A binary shortcut must not use RPC") }
    #expect(sent == (state == "live"))
    #expect(input.visible(typing: false, dictating: false, panelOpen: false) == sent)
    #expect(!input.visible(typing: true, dictating: false, panelOpen: false))
    #expect(!input.visible(typing: false, dictating: true, panelOpen: false))
    #expect(!input.visible(typing: false, dictating: false, panelOpen: true))
    if state != "closed" { try await desktop.exchange() }
    let messages = desktop.messages.filter { $0["type"] == "input" && $0["event"]?["code"] != "Tab" }
    let expected = key.events.map { RemoteDesktopViewerToHostControl.input($0).json }
    #expect(messages == (sent ? expected : []))
  }
}
