import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import YuyuKit

private let png = Data(
  base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")!

@MainActor private func eventually(_ place: SourceLocation = #_sourceLocation, _ ready: () -> Bool) async throws {
  let deadline = ContinuousClock.now + .seconds(5)
  while !ready(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
  try #require(ready(), sourceLocation: place)
}

@MainActor private final class Board: RemoteDesktopPasteboard {
  var changeCount = 1
  var isPrivate = false
  var textReads = 0
  var denyText = false
  var onTextRead: (() -> Void)?
  var text: String? {
    get {
      textReads += 1
      onTextRead?()
      return denyText ? nil : storedText
    }
    set { storedText = newValue }
  }
  private var storedText: String?
  var image: Data? = png
  var metadataReads = 0
  var hasStrings: Bool { metadataReads += 1; return storedText != nil }
  var hasImages: Bool { metadataReads += 1; return image != nil }
  var alternate: String?
  var holdAlternate = false
  var alternateReads = 0
  var waitingTexts: [CheckedContinuation<Void, Never>] = []
  var imageRequests: [Int] = []

  func imageReader(change: Int) -> @MainActor () async -> Data? {
    imageRequests.append(change)
    return { await self.readImage(change: change) }
  }

  func alternateText(change: Int) -> Task<String?, Never>? {
    guard let alternate else { return nil }
    alternateReads += 1
    let wait = holdAlternate
    return Task {
      if wait { await withCheckedContinuation { waitingTexts.append($0) } }
      return alternate
    }
  }

  func releaseText() {
    for reply in waitingTexts { reply.resume() }
    waitingTexts.removeAll()
  }

  var imageReads = 0
  var holdRead = false
  var holdWrite = false
  var writing = false
  var written: [String] = []

  func readImage(change: Int) async -> Data? {
    imageReads += 1
    while holdRead && !Task.isCancelled { try? await Task.sleep(for: .milliseconds(3)) }
    return change == changeCount ? image : nil
  }

  func writeImage(
    _ bytes: Data, type: String, expectedChange: Int, ifCurrent: @escaping @Sendable () -> Bool
  ) async -> Int? {
    writing = true
    defer { writing = false }
    while holdWrite && !Task.isCancelled { try? await Task.sleep(for: .milliseconds(3)) }
    guard !Task.isCancelled, ifCurrent(), changeCount == expectedChange else { return nil }
    written.append(type)
    text = nil
    image = bytes
    changeCount += 1
    return changeCount
  }
}

@MainActor private final class ClipDesktop {
  let device: MemoryTransport
  let lane: ClientDataLane
  let session: RemoteDesktopBinarySession
  let board: Board
  let phone: RemoteDesktopViewerClipboard
  var channels: [String] = []
  var control: MuxStream?
  var controlWindow: Int?
  var videoRequest: MuxIncomingRequest?
  var video: MuxStream?
  var audio: MuxStream?
  var clip: MuxStream?
  var audioFirst = false
  var refuse = false
  var delay = false
  var pending: MuxIncomingRequest?
  var window = 32 * 1024
  var holdCredit = false
  var receiptOnLastByte = false
  var withheld = 0
  var messages: [JSONValue] = []
  var wire: [UInt32] = []
  var frames: [RDClipFrame] = []
  var notices: [RemoteDesktopViewerClipboard.Notice?] = []
  var screen = RemoteDesktopDisplaySwitch()
  var pictures = 0
  var controls = 0
  var live = false
  var viewer: JSONValue { control?.meta?["viewerId"] ?? .null }
  var offers: [RDClipFrame] { frames.filter { $0.kind == .offer } }
  var cancels: [Int] { frames.filter { $0.kind == .cancel }.map(\.id) }

  init(board: Board = Board(), using other: RemoteDesktopViewerClipboard? = nil, route: DataLaneRouteKind = .direct)
    throws
  {
    self.board = board
    phone = other ?? RemoteDesktopViewerClipboard(board: board)
    let (device, computer) = MemoryTransport.pair()
    self.device = device
    let ciphers = try connectedCiphers()
    lane = ClientDataLane(
      transport: device, channel: NoiseChannel(ciphers: ciphers.device), routeKind: route,
      welcomeVersion: 1, welcomeFeatures: [dataLaneFeature])
    if route == .rdRelay {
      let id = RemoteDesktopBinarySession.generateViewerId()
      lane.restrictDesktop(to: id)
      let node = RDNode(id: "desk", name: "Desk", origin: "https://node.test", pin: "", generation: 1, maxStreams: 4)
      session = .attach(
        path: .init(way: .node, viewerId: id, lane: lane, node: node), params: .init(clipboard: true), ownsLane: true)
    } else {
      session = .attach(lane: lane, params: .init(clipboard: true))
    }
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
        guard let opened = try? incoming.open(frame) else { continue }
        switch opened {
        case .json(let json): mux.handleJson(json)
        case .bytes(let id, let data):
          self?.wire.append(id)
          mux.handleBytes(stream: id, data: data)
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
      let stream = request.accept(initWindow: controlWindow)
      control = stream
      Task { [weak self] in
        var decoder = RemoteDesktopControlDecoder()
        for await event in stream.events {
          guard case .data(let bytes) = event else { continue }
          if self?.controlWindow == nil { stream.consume(bytes.count) }
          guard let messages = try? decoder.push(bytes) else { Issue.record("Bad control frame"); return }
          self?.messages += messages
        }
      }
    case "rd/video":
      videoRequest = request
    case "rd/audio":
      audio = request.accept()
    case "rd/clip":
      #expect(request.meta == ["viewerId": viewer, "v": 1])
      #expect(request.initWindow == 32 * 1024)
      if refuse { return request.reject() }
      if delay { pending = request; return }
      acceptClip(request)
    default: request.reject()
    }
  }

  func acceptClip(_ request: MuxIncomingRequest) {
    let stream = request.accept(initWindow: window)
    clip = stream
    Task { [weak self] in
      var decoder = RDClipDecoder()
      for await event in stream.events {
        guard let self, case .data(let data) = event else { return }
        if holdCredit { withheld += data.count } else { stream.consume(data.count) }
        do {
          for frame in try decoder.push(data) {
            frames.append(frame)
            if receiptOnLastByte, frame.kind == .content, let offer = offers.last,
              frame.id == offer.id, frame.value + frame.data.count == offer.value
            {
              try await say(["type": "clipboard.image", "status": "stored", "id": .int(frame.id)])
            }
          }
        } catch { Issue.record(error); return }
      }
    }
  }

  func say(_ json: JSONValue) async throws {
    let count = controls
    let control = try #require(control)
    try await control.write(RemoteDesktopBinaryCodec.encodeControlMessage(json))
    try await eventually { self.controls > count }
  }

  func open(readyFirst: Bool = false, images: Bool = true, shares: Bool = true, mode: String = "control") async throws {
    phone.bind(session)
    phone.onNotice = { [weak self] in self?.notices.append($0) }
    Task { [weak self, session] in
      for await event in session.events {
        guard let self else { return }
        if audioFirst, case .control(.sessionReady) = event, let id = viewer.stringValue {
          do { _ = try await session.openAudio(for: id) } catch { Issue.record(error) }
        }
        phone.receive(event, from: session)
        switch event {
        case .phase(.live, _): live = true
        case .control(let control):
          let change = screen.receive(control, foreground: true)
          if change.releaseInput {
            session.discardInputs()
            phone.lostFocus(discardingPastes: true)
            sticky.clear()
            _ = surface.handleEnvironmentChange(
              modeChanged: false, countsChanged: false, controlChanged: true,
              displayChanged: true, countsClicks: context.countsClicks)
            left = RemoteDesktopLeftKey()
            buttons.forget()
          }
          controls += 1
        case .video:
          screen.rendered()
          pictures += 1
        default: break
        }
      }
    }
    try await eventually { self.videoRequest != nil }
    let request = try #require(videoRequest)
    if !readyFirst {
      video = request.accept()
      try await eventually { self.live }
    }
    #expect(channels == ["rd/control", "rd/video"])
    try await say([
      "type": "session.ready", "viewerId": viewer, "mode": .string(mode), "clipboard": .bool(shares),
      "capabilities": images ? ["clipboard.image", "audio.listen"] : ["audio.listen"],
    ])
    if readyFirst {
      #expect(channels.count == 2)
      video = request.accept()
      try await eventually { self.live }
    }
    if shares && images {
      try await eventually {
        self.channels.contains("rd/clip") && (self.refuse || self.pending != nil || self.phone.connected)
      }
    }
  }

  func send(_ frame: RDClipFrame) async throws {
    try await #require(clip).write(frame.encoded)
  }

  func offer(_ id: Int, size: Int = png.count, width: Int = 1) async throws {
    try await send(
      .init(
        .offer, id, value: size,
        data: Data(
          """
          {"kind":"image","mime":"image/png","width":\(width),"height":1}
          """.utf8)))
  }

  func sendImage(_ id: Int) async throws {
    try await offer(id)
    try await eventually { self.frames.contains { $0.kind == .want && $0.id == id } }
    try await send(.init(.content, id, data: png))
  }

  var surface = RemoteDesktopCanvasTouch()
  var context = RemoteDesktopCanvasTouch.Context(canControl: true)
  var left = RemoteDesktopLeftKey()
  var buttons = RemoteDesktopMouseButtons()

  private func click(_ order: RemoteDesktopMouseButtons.Order = .first) {
    if let event = buttons.event(.left, .click, at: nil, order: order, modifiers: &sticky, canControl: true) {
      phone.settlingClick()
      session.send(.input(event))
    }
  }

  var cursor = RemoteDesktopTrackpadCursorSync()
  func dispatch(_ actions: [RemoteDesktopCanvasTouch.Action]) {
    for action in actions {
      switch action {
      case .directClick(let point, let order):
        if surface.picturePoint(at: point, in: context) != nil { click(order) } else { phone.missedClick() }
      case .trackpad(let steps):
        for step in steps {
          if step == .click { click() }
          if step == .nextClick { click(.next) }
          if case .move(let dx, let dy, let dt) = step,
            let target = cursor.applyTrackpadDelta(
              dx: dx, dy: dy, dt: dt, logicalWidth: 1600, logicalHeight: 900, at: 1.3)
          {
            session.send(.input(.mouseMove(x: target.x, y: target.y)))
          }
        }
      case .trackpadEnd: break
      default: Issue.record("Unexpected gesture")
      }
    }
  }

  func tap(_ source: String, at time: TimeInterval = 1, y: Double = 200) {
    if source == "button" {
      let down = left.down(.paired, at: time)
      let up = left.up(at: time + 0.04)
      #expect(down.isEmpty && up.isEmpty)
    } else {
      context.isTrackpad = source == "trackpad"
      let finger = RemoteDesktopCanvasTouch.Finger(id: 1, point: .init(x: 200, y: y))
      dispatch(surface.touchesBegan([finger], at: time, in: context))
      dispatch(surface.touchesEnded([finger], at: time + 0.04, in: context))
    }
    if left.hasPendingClick || surface.hasPendingClick { phone.delayedClick() }
  }

  func settleClicks() {
    dispatch(surface.settleTap(in: context))
    if left.settleClick() == [.click] { click() }
  }

  func expireClicks() {
    dispatch(surface.tick(at: 2, in: context))
    if let deadline = left.deadline, deadline <= 2 { settleClicks() }
  }

  var keys = RemoteDesktopHardwareKeys()
  var sticky = RemoteDesktopStickyModifiers()
  var mac = true
  var keyEvents: [JSONValue] { messages.map { $0["event"] ?? .null }.filter { $0["kind"] == "key" } }

  func pasteFromPanel() {
    phone.paste(primary: mac ? .meta : .ctrl, settle: settleClicks) { session.send(.input($0)) }
  }

  func physicalModifier(_ modifier: RemoteDesktopModifier) {
    let handled = keys.forwardKeyboardKey(
      usage: modifier == .meta ? 227 : 224, action: .down, special: nil, letterOrDigit: nil,
      modifiers: [modifier], composing: false, canControl: true, hostIsMacOS: mac,
      clipboard: phone, settle: settleClicks, sticky: { self.sticky.activeModifiers },
      paste: { Issue.record("Modifier triggered paste") },
      sendKey: { _, _, _ in Issue.record("Modifier produced a key") })
    #expect(!handled)
  }

  func tapModifier(_ modifier: RemoteDesktopModifier, at time: TimeInterval) {
    settleClicks()
    sticky.tap(modifier, at: time)
  }

  func key(
    _ action: RemoteDesktopInputEvent.KeyAction, _ modifiers: [RemoteDesktopModifier], code: String = "KeyV",
    handled: Bool = true
  ) {
    let sent = keys.forwardKeyboardKey(
      usage: code == "KeyV" ? 25 : 6, action: action, special: nil, letterOrDigit: code, modifiers: modifiers,
      composing: false, canControl: true, hostIsMacOS: mac,
      clipboard: phone, settle: settleClicks, sticky: { self.sticky.activeModifiers },
      paste: {
        _ = self.sticky.consumeForInput()
        self.pasteFromPanel()
      }
    ) { code, edge, held in
      var merged = held
      if edge != .up {
        for mod in sticky.consumeForInput() where !merged.contains(mod) { merged.append(mod) }
      }
      session.send(.input(.key(code: code, action: edge, modifiers: merged)))
    }
    #expect(sent == handled)
  }

  func flushInput() async throws {
    let fence = RemoteDesktopViewerToHostControl.input(.text("fence"))
    let count = messages.filter { $0 == fence.json }.count
    session.send(fence)
    try await eventually { self.messages.filter { $0 == fence.json }.count > count }
  }

  func exchange() async throws {
    session.send(.input(.text("typing")))
    let picture = RemoteDesktopVideoPacket(
      kind: .key, displayIndex: 0, cursorIncluded: false, hardwareEncoded: true, seq: 1,
      timestampUs: 0, width: 1280, height: 800, payload: Data([1, 2, 3]))
    try await #require(video).write(RemoteDesktopBinaryCodec.encodeVideoPacket(picture))
    try await eventually { self.messages.contains { $0["type"] == "input" } && self.pictures > 0 }
  }

  func close() {
    session.close()
    lane.close()
  }
}

@MainActor private final class StalledCodec {
  enum Stage: Sendable { case decode, encode }
  let stage: Stage
  var active = 0
  var peak = 0
  var decoded = 0
  var encoded = 0
  var stalled: CheckedContinuation<Void, Never>?

  init(_ stage: Stage) { self.stage = stage }

  func prepare(_ bytes: Data) async throws -> (RDClipImage, Data) {
    active += 1
    peak = max(peak, active)
    defer { active -= 1 }
    decoded += 1
    if stage == .decode && decoded == 1 { await withCheckedContinuation { stalled = $0 } }
    try Task.checkCancellation()
    encoded += 1
    if stage == .encode && encoded == 1 { await withCheckedContinuation { stalled = $0 } }
    return (RDClipImage(kind: "image", mime: "image/png", width: 1, height: 1), bytes)
  }

  func release() {
    stalled?.resume()
    stalled = nil
  }
}

@MainActor @Suite(.serialized) struct RemoteDesktopImageClipboardTests {
  @Test func dedicatedClipRequiresItsViewerAndBothDesktopStreams() {
    let scope = RDStreamScope(viewerId: "desk")
    let window = RDStreamScope(viewerId: "desk", purpose: .computerLive)
    let plugin = RemoteDesktopBinaryConstants.pluginId
    let clip = LaneTarget.plugin(pluginId: plugin, channel: "rd/clip")
    let meta: JSONObject = ["viewerId": "desk", "v": 1]
    #expect(!window.take(clip, meta: meta))
    #expect(window.take(.core(service: .computerLive), meta: meta))
    #expect(!window.take(clip, meta: meta))
    for name in ["rd/control", "rd/video"] {
      #expect(!scope.take(clip, meta: meta))
      #expect(scope.take(.plugin(pluginId: plugin, channel: name), meta: ["viewerId": "desk"]))
    }
    #expect(!scope.take(.plugin(pluginId: "other", channel: "rd/clip"), meta: meta))
    #expect(!scope.take(clip, meta: ["viewerId": "other", "v": 1]))
    #expect(!scope.take(clip, meta: ["viewerId": "desk"]))
    #expect(!scope.take(clip, meta: ["viewerId": "desk", "v": 2]))
    #expect(!scope.take(clip, meta: ["viewerId": "desk", "v": 1, "extra": true]))
    #expect(scope.take(clip, meta: meta))
  }

  @Test(arguments: [true, false])
  func switchingToANodeSharesImagesInEitherAudioOrder(audioFirst: Bool) async throws {
    let direct = try ClipDesktop()
    defer { direct.close() }
    try await direct.open()
    let host = try ClipDesktop(board: direct.board, using: direct.phone, route: .rdRelay)
    defer { host.close() }
    host.audioFirst = audioFirst
    try await host.open()
    #expect(host.viewer != direct.viewer && host.session.routeKind == .rdRelay)
    if !audioFirst { _ = try await host.session.openAudio(for: #require(host.viewer.stringValue)) }
    let optional = audioFirst ? ["rd/audio", "rd/clip"] : ["rd/clip", "rd/audio"]
    #expect(host.channels == ["rd/control", "rd/video"] + optional)
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 1 }
    let id = host.offers[0].id
    try await host.send(.init(.want, id))
    try await eventually { host.frames.last?.kind == .content }
    #expect(host.frames.last?.data == png)
    try await host.say(["type": "clipboard.image", "status": "pasted", "id": .int(id)])
    try await host.sendImage(3)
    try await eventually { host.board.written == ["public.png"] }
    #expect(host.board.image == png && host.audio?.isClosed == false)
    try await host.exchange()
  }

  @Test(arguments: [RemoteDesktopModifier.meta, .ctrl], [true, false])
  func legacyKeyboardPasteForwardsEveryEdge(_ modifier: RemoteDesktopModifier, mac: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.mac = mac
    host.board.text = "panel only"
    try await host.open(images: false)
    host.key(.down, [modifier])
    host.key(.down, [modifier])
    host.key(.up, [])
    try await host.flushInput()
    let down = RemoteDesktopInputEvent.key(code: "KeyV", action: .down, modifiers: [mac ? .meta : .ctrl])
    let up = RemoteDesktopInputEvent.key(code: "KeyV", action: .up)
    #expect(host.keyEvents == [down.json, down.json, up.json])
    #expect(host.board.textReads == 0 && host.board.imageReads == 0)
    #expect(!host.messages.contains { $0["type"] == "clipboard" })
    host.pasteFromPanel()
    try await host.flushInput()
    #expect(host.messages.contains { $0["type"] == "clipboard" && $0["text"] == "panel only" })
    #expect(host.board.textReads == 1 && host.board.imageReads == 0)
  }

  @Test func capturedPasteStillOwnsItsRepeatAndReleaseWhenSharingEnds() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.key(.down, [.meta])
    try await eventually { host.offers.count == 1 }
    try await host.say([
      "type": "session.ready", "viewerId": host.viewer, "mode": "control", "clipboard": true, "capabilities": [],
    ])
    host.key(.down, [.meta])
    host.key(.up, [])
    try await host.flushInput()
    #expect(host.keyEvents.isEmpty && host.board.imageReads == 1)
    host.key(.down, [.meta])
    host.key(.up, [])
    try await host.flushInput()
    #expect(host.keyEvents.count == 2)
  }

  @Test(arguments: [true, false])
  func failedImageStreamConsumesOnlyNewImages(refused: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.refuse = refused
    try await host.open()
    if !refused {
      try await host.sendImage(1)
      try await eventually { host.board.written == ["public.png"] }
      try await #require(host.clip).write(Data(repeating: 0, count: 16))
      try await eventually { host.clip?.isClosed == true }
    }
    try await eventually { !host.phone.opening && !host.phone.connected }
    let shortcut = RemoteDesktopInputEvent.key(code: "KeyV", action: .press, modifiers: [.meta]).json
    if !refused {
      host.pasteFromPanel()
      try await host.flushInput()
      #expect(host.keyEvents == [shortcut])
    }
    let previous = host.keyEvents
    host.board.changeCount += 1
    host.pasteFromPanel()
    host.key(.down, [.meta])
    host.key(.down, [.meta])
    host.key(.up, [])
    try await host.flushInput()
    #expect(host.keyEvents == previous)
    #expect(host.board.imageReads == 0 && host.offers.isEmpty)
    #expect(!host.messages.contains { $0["type"] == "clipboard.target" })
    host.board.changeCount += 1
    host.board.text = "still works"
    host.pasteFromPanel()
    host.pasteFromPanel()
    try await host.flushInput()
    #expect(host.messages.contains { $0["type"] == "clipboard" && $0["text"] == "still works" })
    #expect(host.keyEvents == previous + [shortcut])
    #expect(host.channels.filter { $0 == "rd/clip" }.count == 1)
  }

  @Test(arguments: [true, false])
  func localCopyWinsDuringReceiveOrWrite(duringWrite: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.board.holdWrite = duringWrite
    try await host.offer(11)
    try await eventually { host.frames.contains { $0.kind == .want && $0.id == 11 } }
    if duringWrite {
      try await host.send(.init(.content, 11, data: png))
      try await eventually { host.board.writing }
    }
    host.board.text = "just copied"
    host.board.image = nil
    host.board.changeCount += 1
    if duringWrite {
      host.board.holdWrite = false
    } else {
      try await host.send(.init(.content, 11, data: png))
    }
    try await eventually { host.cancels.contains(11) || !host.board.written.isEmpty }
    #expect(host.board.written.isEmpty && host.board.text == "just copied")
    #expect(host.board.image == nil && host.board.changeCount == 2)
    #expect(host.phone.paste())
    try await eventually { host.messages.contains { $0["type"] == "clipboard" && $0["text"] == "just copied" } }
    try await host.sendImage(12)
    try await eventually { host.board.written == ["public.png"] }
    #expect(host.board.image == png && !host.phone.paste())
  }

  @Test(arguments: [true, false], [true, false])
  func onlyTheHostPrimaryMayReadForPhysicalV(mac: Bool, locked: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.mac = mac
    try await host.open()
    host.board.text = "private"
    let other: RemoteDesktopModifier = mac ? .ctrl : .meta
    host.tapModifier(other, at: 1)
    if locked { host.tapModifier(other, at: 1.1) }
    host.key(.down, [])
    host.key(.down, [])
    host.key(.up, [])
    try await host.flushInput()
    let down = RemoteDesktopInputEvent.key(code: "KeyV", action: .down, modifiers: [other])
    let up = RemoteDesktopInputEvent.key(code: "KeyV", action: .up)
    #expect(host.keyEvents == [down.json, up.json] && host.sticky.hasActiveModifiers == locked)
    #expect(host.board.metadataReads == 0 && host.board.textReads == 0 && host.offers.isEmpty)
    #expect(!host.messages.contains { $0["type"] == "clipboard" })
    host.sticky.clear()
    host.tapModifier(mac ? .meta : .ctrl, at: 2)
    host.key(.down, [])
    host.key(.down, [])
    host.key(.up, [])
    try await host.flushInput()
    #expect(host.board.textReads == 1 && host.messages.filter { $0["text"] == "private" }.count == 1)
  }

  @Test func oneShotShiftAppliesToPhysicalPasteOnly() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.sticky.tap(.shift, at: 1)
    host.key(.down, [.meta])
    host.key(.up, [])
    host.key(.down, [.meta], code: "KeyC")
    host.key(.up, [], code: "KeyC")
    try await host.flushInput()
    let expected: [RemoteDesktopInputEvent] = [
      .key(code: "KeyV", action: .down, modifiers: [.meta, .shift]), .key(code: "KeyV", action: .up),
      .key(code: "KeyC", action: .down, modifiers: [.meta]), .key(code: "KeyC", action: .up),
    ]
    #expect(host.keyEvents == expected.map { $0.json })
    #expect(host.board.imageReads == 0 && host.offers.isEmpty)
  }

  @Test(arguments: [true, false])
  func cancelDuringTransportDrainKeepsStreamUsable(earlyReceipt: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 1 }
    let id = host.offers[0].id
    host.device.pause()
    try await host.send(.init(.want, id))
    try await eventually { host.device.waitingForDrain }
    if earlyReceipt {
      try await host.say(["type": "clipboard.image", "status": "stored", "id": .int(id)])
      #expect(!host.notices.contains(.stored))
      #expect(host.phone.paste())
    }
    host.phone.cancel()
    host.device.resume()
    try await eventually { host.cancels.contains(id) || host.frames.contains { $0.kind == .content } }
    #expect(host.cancels == [id])
    #expect(!host.frames.contains { $0.kind == .content && $0.id == id })
    #expect(host.phone.connected && host.phone.paste())
    try await eventually { host.offers.count == 2 }
    let retry = host.offers[1].id
    try await host.send(.init(.want, retry))
    try await eventually { host.frames.contains { $0.kind == .content && $0.id == retry && $0.data == png } }
    try await host.say(["type": "clipboard.image", "status": "pasted", "id": .int(retry)])
    #expect(!host.phone.paste())
    #expect(host.channels.filter { $0 == "rd/clip" }.count == 1)
  }

  @Test func receiptAtTheLastByteCompletesExactlyOnce() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.receiptOnLastByte = true
    try await host.open()
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 1 }
    let id = host.offers[0].id
    try await host.send(.init(.want, id))
    try await eventually { host.notices.contains(.stored) }
    try await host.send(.init(.cancel, id))
    try await host.say(["type": "clipboard.image", "status": "stored", "id": .int(id)])
    #expect(!host.phone.paste())
    #expect(host.notices.filter { $0 == .stored }.count == 1)
  }

  @Test(arguments: [false, true])
  func retriesWaitForCancelledImageWork(encoding: Bool) async throws {
    let board = Board()
    let codec = StalledCodec(encoding ? .encode : .decode)
    defer { codec.release() }
    let oldPhone = RemoteDesktopViewerClipboard(board: board) { try await codec.prepare($0) }
    let old = try ClipDesktop(board: board, using: oldPhone)
    defer { old.close() }
    try await old.open()
    #expect(oldPhone.paste())
    try await eventually { codec.stalled != nil }
    oldPhone.cancel()
    #expect(oldPhone.paste())
    try await old.flushInput()
    oldPhone.bind(nil)
    old.close()
    let phone = RemoteDesktopViewerClipboard(board: board) { try await codec.prepare($0) }
    let fresh = try ClipDesktop(board: board, using: phone)
    defer { fresh.close() }
    try await fresh.open()
    #expect(phone.paste())
    try await fresh.flushInput()
    phone.cancel()
    #expect(phone.paste())
    try await fresh.flushInput()
    #expect(board.imageReads == 1 && codec.decoded == 1)
    #expect(old.offers.isEmpty && fresh.offers.isEmpty)
    codec.release()
    try await eventually { !fresh.offers.isEmpty && codec.active == 0 }
    #expect(codec.peak == 1 && codec.decoded == 2 && board.imageReads == 2)
    #expect(codec.encoded == (encoding ? 2 : 1))
    #expect(old.offers.isEmpty && fresh.offers.count == 1)
    try await fresh.send(.init(.want, fresh.offers[0].id))
    try await eventually { fresh.frames.last?.kind == .content }
    #expect(fresh.frames.last?.data == png)
  }

  private func rotatedPhoto(width: Int, height: Int) throws -> Data {
    try autoreleasepool {
      let bitmap = try #require(
        CGContext(
          data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
      let photo = NSMutableData()
      let writer = try #require(CGImageDestinationCreateWithData(photo, UTType.jpeg.identifier as CFString, 1, nil))
      let frame = try #require(bitmap.makeImage())
      CGImageDestinationAddImage(writer, frame, [kCGImagePropertyOrientation: 6] as CFDictionary)
      try #require(CGImageDestinationFinalize(writer))
      return photo as Data
    }
  }

  @Test func oversizedPhotoTurnsAndShrinksBeforeSending() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.board.image = try rotatedPhoto(width: 8200, height: 5000)
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 1 }
    let offer = host.offers[0]
    let image = try JSONDecoder().decode(RDClipImage.self, from: offer.data)
    #expect(image.mime == "image/jpeg" && image.supported)
    #expect(image.width < 5000 && image.height > image.width && image.height < 8200)
    #expect(abs(Double(image.height) / Double(image.width) - 1.64) < 0.01)
    try await host.send(.init(.want, offer.id))
    try await eventually { host.frames.last.map { $0.value + $0.data.count == offer.value } == true }
    let bytes = host.frames.filter { $0.kind == .content }.reduce(Data()) { $0 + $1.data }
    #expect(await image.matches(bytes))
  }

  @Test func encoderLimitStopsTheOfferAndAllowsRetry() async throws {
    let board = Board()
    board.image = try rotatedPhoto(width: 256, height: 128)
    let phone = RemoteDesktopViewerClipboard(board: board) { try await RDClipImage.prepare($0, outputLimit: 128) }
    let host = try ClipDesktop(board: board, using: phone)
    defer { host.close() }
    try await host.open()
    #expect(phone.paste())
    try await eventually { host.notices.contains(.large) || !host.offers.isEmpty }
    #expect(host.notices.contains(.large) && host.offers.isEmpty)
    board.image = png
    board.changeCount += 1
    #expect(phone.paste())
    try await eventually { host.offers.last?.value == png.count }
    #expect(host.offers.count == 1)
  }

  @Test(arguments: [true, false])
  func stillUsesPrimaryImageAndAnimationUsesFirstFrame(still: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    let images = NSMutableData()
    let type = still ? UTType.heic : UTType.gif
    let writer = try #require(CGImageDestinationCreateWithData(images, type.identifier as CFString, 2, nil))
    let bitmap = try #require(
      CGContext(
        data: nil, width: 128, height: 128, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    let rect = CGRect(x: 0, y: 0, width: 128, height: 128)
    for second in [false, true] {
      bitmap.setFillColor(gray: second ? 1 : 0, alpha: 1)
      bitmap.fill(rect)
      let frame = try #require(bitmap.makeImage())
      let properties = [kCGImagePropertyPrimaryImage: second] as CFDictionary
      CGImageDestinationAddImage(writer, frame, still ? properties : nil)
    }
    try #require(CGImageDestinationFinalize(writer))
    let source = try #require(CGImageSourceCreateWithData(images, nil))
    try #require(CGImageSourceGetCount(source) == 2)
    if still { try #require(CGImageSourceGetPrimaryImageIndex(source) == 1) }
    host.board.image = images as Data
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 1 }
    try await host.send(.init(.want, host.offers[0].id))
    try await eventually { host.frames.last?.kind == .content }
    let jpeg = try #require(host.frames.last?.data)
    let result = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
    let output = try #require(CGImageSourceCreateImageAtIndex(result, 0, nil))
    bitmap.draw(output, in: rect)
    let pixel = try #require(bitmap.data).load(as: UInt8.self)
    #expect(still ? pixel > 230 : pixel < 25)
  }

  @Test(arguments: [true, false])
  func truncatedScreenshotCannotBeOfferedAndCanBeRetried(usePNG: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    let complete: Data
    if usePNG {
      complete = png
    } else {
      let photo = try rotatedPhoto(width: 256, height: 128)
      complete = try await RDClipImage.prepare(photo).1
    }
    let cut = Data(complete.dropLast(usePNG ? 12 : 2))
    let source = try #require(CGImageSourceCreateWithData(cut as CFData, nil))
    let properties = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
    #expect(properties[kCGImagePropertyPixelWidth] != nil)
    host.board.image = cut
    #expect(host.phone.paste())
    try await eventually { host.board.imageReads == 1 && (!host.phone.transferring || !host.offers.isEmpty) }
    #expect(host.offers.isEmpty)
    #expect(!host.messages.contains { $0["type"] == "clipboard.target" })
    host.board.image = complete
    #expect(host.phone.paste())
    try await eventually { host.offers.last?.value == complete.count }
    #expect(host.offers.count == 1)
  }

  @Test func consecutivePastesRespectClipboardRevisions() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    for text in ["first", "second"] {
      host.board.changeCount += 1
      host.board.text = text
      host.pasteFromPanel()
    }
    try await host.flushInput()
    let texts = host.messages.filter { $0["type"] == "clipboard" }.compactMap { $0["text"]?.stringValue }
    #expect(texts == ["first", "second"])
    host.board.text = nil
    host.board.changeCount += 1
    host.board.holdRead = true
    host.pasteFromPanel()
    host.pasteFromPanel()
    try await eventually { host.board.imageReads == 1 }
    host.board.changeCount += 1
    host.pasteFromPanel()
    host.pasteFromPanel()
    try await eventually { host.board.imageReads == 2 }
    host.board.holdRead = false
    try await eventually { host.offers.count == 1 }
    let first = host.offers[0].id
    host.board.changeCount += 1
    host.pasteFromPanel()
    try await eventually { host.cancels == [first] && host.offers.count == 2 }
    #expect(host.offers.last?.id != first && host.board.imageReads == 3)
  }

  @Test(arguments: ["receive", "write", "encode"], [true, false])
  func staleImageLeavesTheFollowingTextQueueIntact(_ stage: String, imageFirst: Bool) async throws {
    let board = Board()
    let codec = StalledCodec(.encode)
    let phone = RemoteDesktopViewerClipboard(board: board) { try await codec.prepare($0) }
    let host = try ClipDesktop(board: board, using: phone)
    defer { board.holdWrite = false; board.releaseText(); codec.release(); host.close() }
    try await host.open()
    if stage == "encode" {
      host.pasteFromPanel()
      try await eventually { codec.stalled != nil }
    } else {
      try await host.offer(8)
      try await eventually { host.frames.contains { $0.kind == .want } }
      if stage == "write" {
        board.holdWrite = true
        try await host.send(.init(.content, 8, data: png))
        try await eventually { board.writing }
      }
    }
    board.changeCount += 1
    board.text = ""
    board.alternate = "first"
    board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { board.waitingTexts.count == 1 }
    board.changeCount += 1
    board.text = "second"
    host.pasteFromPanel()
    if !imageFirst {
      board.releaseText()
      try await eventually { host.messages.contains { $0["text"] == "second" } }
    }
    if stage == "receive" { try await host.send(.init(.content, 8, data: png)) }
    board.holdWrite = false
    codec.release()
    try await eventually { !phone.transferring }
    board.releaseText()
    try await eventually { host.messages.contains { $0["text"] == "second" } }
    #expect(host.messages.compactMap { $0["text"]?.stringValue } == ["first", "second"])
    #expect(board.written.isEmpty && host.offers.isEmpty)
  }

  @Test func incomingTextDoesNotRevokeQueuedOutgoingText() async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    host.device.pause()
    host.board.text = "local"
    host.pasteFromPanel()
    try await eventually { host.device.waitingForDrain }
    try await host.say(RemoteDesktopClipboardPart(id: 4, part: 0, parts: 1, text: "remote").json)
    #expect(host.board.text == "remote")
    host.device.resume()
    try await host.flushInput()
    #expect(host.messages.compactMap { $0["text"]?.stringValue } == ["local"])
  }

  @Test func pendingAlternateTextKeepsLaterPastesInOrder() async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.board.text = ""
    host.board.alternate = "first"
    host.board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { !host.board.waitingTexts.isEmpty }
    host.board.text = "second"
    host.board.changeCount += 1
    host.pasteFromPanel()
    host.board.releaseText()
    try await eventually { host.messages.filter { $0["type"] == "clipboard" }.count == 2 }
    let texts = host.messages.filter { $0["type"] == "clipboard" }.compactMap { $0["text"]?.stringValue }
    #expect(texts == ["first", "second"])
    #expect(host.offers.isEmpty && host.keyEvents.isEmpty && host.board.imageReads == 0)
  }

  @Test func alternateTextExpiresWithoutBlockingInput() async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.board.text = ""
    host.board.alternate = "too late"
    host.board.holdAlternate = true
    let start = ContinuousClock.now
    host.pasteFromPanel()
    host.pasteFromPanel()
    try await eventually { !host.board.waitingTexts.isEmpty }
    let click = RemoteDesktopInputEvent.mouseButton(button: .left, action: .click)
    let key = RemoteDesktopInputEvent.key(code: "Tab", action: .down)
    host.session.send(.input(click))
    host.session.send(.input(key))
    try await eventually { host.messages.contains { $0["event"] == key.json } }
    #expect(host.messages.contains { $0["event"] == click.json })
    #expect(host.board.imageReads == 0)
    try await eventually { host.offers.count == 1 }
    #expect(ContinuousClock.now - start >= .milliseconds(290))
    #expect(ContinuousClock.now - start < .seconds(1))
    #expect(!host.offers[0].paste && host.board.alternateReads == 2 && host.board.imageReads == 1)
    host.board.releaseText()
    try await host.flushInput()
    #expect(!host.messages.contains { $0["type"] == "clipboard" })
    #expect(host.keyEvents == [key.json])
  }

  @Test func emptyTextDoesNotMaskAnImageOrSurviveRevocation() async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.board.text = ""
    host.board.alternate = "revoked"
    host.board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { !host.board.waitingTexts.isEmpty }
    host.phone.setActive(false)
    host.phone.setActive(true)
    host.board.releaseText()
    host.board.alternate = nil
    host.pasteFromPanel()
    try await eventually { host.offers.count == 1 }
    #expect(host.offers[0].paste && host.board.imageReads == 1)
    #expect(!host.messages.contains { $0["type"] == "clipboard" })
  }

  @Test(arguments: ["read", "encode", "release"])
  func temporaryFocusLossOnlyStoresThePendingPhoto(_ phase: String) async throws {
    let board = Board()
    let codec = StalledCodec(.encode)
    let phone = RemoteDesktopViewerClipboard(board: board) { try await codec.prepare($0) }
    let host = try ClipDesktop(board: board, using: phone)
    defer { codec.release(); host.close() }
    try await host.open()
    board.holdRead = true
    host.pasteFromPanel()
    try await eventually { board.imageReads == 1 }
    if phase == "read" { phone.lostFocus() }
    board.holdRead = false
    try await eventually { codec.stalled != nil }
    if phase == "encode" { phone.lostFocus() }
    host.session.send(.input(.mouseMove(x: 0.25, y: 0.4)))
    host.session.send(.input(.key(code: "KeyV", action: .up)))
    host.session.send(.input(.mouseButton(button: .left, action: .up)))
    codec.release()
    try await eventually { host.offers.count == 1 }
    let offer = host.offers[0]
    #expect(offer.paste == (phase == "release"))
    try await host.send(.init(.want, offer.id))
    try await eventually { host.frames.last?.kind == .content }
    try await host.say(["type": "clipboard.image", "status": "stored", "id": .int(offer.id)])
    #expect(host.notices.contains(.stored))
    #expect(host.offers.count == 1 && host.keyEvents.count == 1)
  }

  @Test(arguments: [true, false])
  func focusChangesReachTheHostBeforeABlockedTail(blur: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    host.pasteFromPanel()
    try await eventually { host.offers.count == 1 }
    let offer = host.offers[0]
    #expect(offer.paste)
    let control = try #require(host.control)
    let clip = try #require(host.clip)
    host.device.pause()
    try await host.send(.init(.want, offer.id))
    try await eventually { host.device.waitingForDrain }
    host.wire.removeAll()
    let click = RemoteDesktopInputEvent.mouseButton(button: .left, action: .click)
    if blur { host.phone.lostFocus() } else { host.session.send(.input(click)) }
    host.device.resume()
    try await eventually { host.frames.last?.kind == .content }
    #expect(host.wire == [control.id, clip.id])
    let expected: JSONValue = blur ? ["type": "input.releaseAll"] : RemoteDesktopViewerToHostControl.input(click).json
    try await eventually { host.messages.contains(expected) }
    try await host.say(["type": "clipboard.image", "status": "stored", "id": .int(offer.id)])
    #expect(host.notices.contains(.stored) && host.offers.count == 1)
    #expect(host.keyEvents.isEmpty && host.cancels.isEmpty)
  }

  @Test func sameRevisionTextIsReadAndSentForEveryGesture() async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.board.text = ""
    host.board.holdAlternate = true
    host.board.alternate = "repeat"
    host.pasteFromPanel()
    host.key(.down, [.meta])
    host.key(.up, [])
    #expect(host.board.textReads == 2 && host.board.alternateReads == 2)
    try await eventually { host.board.waitingTexts.count == 2 }
    host.board.waitingTexts.removeLast().resume()
    host.board.releaseText()
    try await eventually { host.messages.filter { $0["type"] == "clipboard" }.count == 2 }
    let texts = host.messages.filter { $0["type"] == "clipboard" }.compactMap { $0["text"]?.stringValue }
    #expect(texts == ["repeat", "repeat"])
    #expect(host.offers.isEmpty && host.keyEvents.isEmpty && host.board.imageReads == 0)
  }

  @Test func onlyNewestQueuedImageLoadsAfterPendingText() async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.board.text = ""
    host.board.image = nil
    host.board.alternate = "first"
    host.board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { host.board.waitingTexts.count == 1 }
    host.board.text = nil
    host.board.alternate = nil
    host.board.changeCount = 2
    host.board.image = Data([1, 2])
    host.pasteFromPanel()
    host.board.changeCount = 3
    host.board.image = png
    host.pasteFromPanel()
    host.pasteFromPanel()
    #expect(host.board.imageRequests == [2, 3, 3] && host.board.imageReads == 0)
    host.board.releaseText()
    try await eventually { host.offers.count == 1 }
    let offer = host.offers[0]
    #expect(offer.paste && host.board.imageReads == 1)
    try await host.send(.init(.want, offer.id))
    try await eventually { host.frames.last?.kind == .content }
    #expect(host.frames.last?.data == png && host.cancels.isEmpty)
    let sent = host.messages.filter { $0["type"] == "clipboard" || $0["type"] == "clipboard.target" }
    #expect(sent.count == 2 && sent.first?["text"] == "first" && sent.last?["id"] == .int(offer.id))
    #expect(host.keyEvents.isEmpty)
  }

  @Test(arguments: ["blur", "click", "background", "rebind", "release"])
  func declinedPasteChecksItsTargetBeforeSendingAKey(_ action: String) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.board.text = "withheld"
    host.board.denyText = true
    host.board.onTextRead = { [unowned host] in
      switch action {
      case "blur": host.phone.lostFocus()
      case "click": host.session.send(.input(.mouseButton(button: .left, action: .click)))
      case "background":
        host.phone.setActive(false)
        host.phone.setActive(true)
      case "rebind": host.phone.bind(nil)
      default: host.session.send(.input(.mouseButton(button: .left, action: .up)))
      }
    }
    host.pasteFromPanel()
    try await host.flushInput()
    let shortcut = RemoteDesktopInputEvent.key(code: "KeyV", action: .press, modifiers: [.meta]).json
    #expect(host.keyEvents == (action == "release" ? [shortcut] : []))
    #expect(host.board.textReads == 1 && host.board.imageRequests.isEmpty && host.offers.isEmpty)
  }

  @Test(arguments: ["blur", "click", "release", "background"])
  func delayedTextAndRejectedReadKeepTheirOriginalTarget(_ action: String) async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.board.image = nil
    host.board.text = ""
    host.board.alternate = "first"
    host.board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { host.board.waitingTexts.count == 1 }
    host.board.changeCount += 1
    host.board.text = "withheld"
    host.board.denyText = true
    host.pasteFromPanel()
    #expect(host.board.textReads == 2)
    switch action {
    case "blur": host.phone.lostFocus()
    case "click": host.session.send(.input(.mouseButton(button: .left, action: .click)))
    case "background":
      host.phone.setActive(false)
      host.phone.setActive(true)
    default: host.session.send(.input(.mouseButton(button: .left, action: .up)))
    }
    host.board.changeCount += 1
    host.board.denyText = false
    host.board.text = "last"
    host.pasteFromPanel()
    host.board.releaseText()
    try await eventually { host.messages.contains { $0["text"] == "last" } }
    try await host.flushInput()
    let pasted: [String] = host.messages.compactMap { message in
      if message["type"] == "clipboard" { return message["text"]?.stringValue }
      if message["event"]?["code"] == "KeyV" { return "shortcut" }
      return nil
    }
    #expect(pasted == (action == "release" ? ["first", "shortcut", "last"] : ["last"]))
    #expect(host.offers.isEmpty)
  }

  @Test func restoringTheViewportLeavesTheImageTargetAlone() async throws {
    let host = try ClipDesktop()
    defer { host.board.holdRead = false; host.close() }
    try await host.open()
    let displays: JSONValue = [
      "type": "displays.changed", "displays": [["id": 7, "index": 0, "width": 1920, "height": 1080]],
      "activeDisplayIndex": 0,
    ]
    try await host.say(displays)
    try await host.exchange()
    let inputs = host.messages.compactMap { $0["event"] }
    host.board.holdRead = true
    host.pasteFromPanel()
    try await eventually { host.board.imageReads == 1 }
    let focus = host.session.clipboardFocus
    let video = RemoteDesktopViewport.Size(width: 1920, height: 1080)
    let saved = RemoteDesktopPosition(
      .init(scale: 2, panX: -180, panY: 20), video: video, container: .init(width: 800, height: 400))
    try await host.say(displays)
    let viewport = saved.viewport(video: video, container: .init(width: 600, height: 420), covers: .init())
    #expect(viewport.scale == 2 && !host.screen.needsPicture && host.session.clipboardFocus == focus)
    host.board.holdRead = false
    try await eventually { host.offers.count == 1 }
    #expect(host.offers[0].paste && host.messages.compactMap { $0["event"] } == inputs)
  }

  @Test func pasteLeavesTheSecondButtonPressUndecided() async throws {
    let host = try ClipDesktop()
    defer { host.board.holdRead = false; host.close() }
    try await host.open()
    host.board.holdRead = true
    host.tapModifier(.shift, at: 0.9)
    host.tap("button")
    _ = host.left.down(.paired, at: 1.1)
    host.key(.down, [.meta])
    host.key(.up, [])
    try await eventually { host.board.imageReads == 1 }
    #expect(host.left.deadline != nil && !host.left.hasPendingClick)
    let actions = host.left.up(at: 1.14)
    #expect(actions.isEmpty && host.left.hasPendingClick)
    host.phone.delayedClick()
    host.board.holdRead = false
    try await eventually { host.offers.count == 1 }
    #expect(!host.offers[0].paste)
    host.expireClicks()
    try await host.flushInput()
    let clicks = host.messages.compactMap { $0["event"] }.filter { $0["kind"] == "mouseButton" }
    #expect(clicks.count == 2 && clicks.first?["modifiers"] == ["shift"] && clicks.last?["modifiers"] == nil)
  }

  @Test(arguments: ["waiting", "paired", "written"], [true, false])
  func keyboardHandoffReleasesOnlyWrittenKeys(_ stage: String, firstInLine: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    let chord: [RemoteDesktopModifier] = [.meta, .shift]
    let down = RemoteDesktopInputEvent.key(code: "KeyV", action: .down, modifiers: chord)
    let up = RemoteDesktopInputEvent.key(code: "KeyV", action: .up)
    if stage == "written" {
      host.key(.down, chord)
      try await eventually { host.keyEvents.count == 1 }
    }
    host.device.pause()
    if !firstInLine { host.session.send(.input(.text("before"))) }
    if stage != "written" { host.key(.down, chord) }
    host.key(.down, chord)
    if stage == "paired" { host.key(.up, []) }
    host.key(.down, [.meta], code: "KeyC")
    host.key(.down, [.meta], code: "KeyC")
    try await eventually { host.device.waitingForDrain }
    host.session.releaseKeyboardKeys(host.keys.releaseAll(keepingV: true))
    if stage != "paired" { host.key(.up, []) }
    host.device.resume()
    try await host.flushInput()
    #expect(host.keyEvents == (stage == "waiting" ? [] : [down.json, up.json]))
    #expect(host.messages.contains { $0["event"]?["text"] == "before" } == !firstInLine)
    #expect(!host.messages.contains { $0["type"] == "input.releaseAll" })
  }

  @Test(arguments: ["button", "direct", "trackpad"], [0, 1])
  func lostDisplayRevokesClicksWaitingForTransport(_ source: String, restoredIndex: Int) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    try await host.exchange()
    host.device.pause()
    host.session.send(.input(.text("blocked")))
    try await eventually { host.device.waitingForDrain }
    host.tap(source)
    host.physicalModifier(.meta)
    #expect(!host.surface.hasPendingClick && !host.left.hasPendingClick)
    host.tapModifier(.shift, at: 1.1)
    try await host.say(["type": "displays.changed", "displays": [], "activeDisplayIndex": 0])
    #expect(host.screen.needsPicture && !host.sticky.hasActiveModifiers)
    let monitor: JSONValue = ["index": .int(restoredIndex), "id": 8, "width": 640, "height": 480]
    try await host.say([
      "type": "displays.changed", "displays": [monitor], "activeDisplayIndex": .int(restoredIndex),
    ])
    #expect(host.screen.needsPicture)
    let picture = RemoteDesktopVideoPacket(
      kind: .key, displayIndex: restoredIndex, cursorIncluded: false, hardwareEncoded: true, seq: 2,
      timestampUs: 100, width: 640, height: 480, payload: Data([1, 2, 3]))
    try await #require(host.video).write(RemoteDesktopBinaryCodec.encodeVideoPacket(picture))
    try await eventually { host.pictures == 2 }
    host.tap(source)
    host.expireClicks()
    host.session.send(.input(.wheel(deltaX: 0, deltaY: 40)))
    host.device.resume()
    try await host.flushInput()
    let kinds = host.messages.compactMap { $0["event"]?["kind"]?.stringValue }
    #expect(kinds == ["text", "mouseButton", "wheel", "text"])
  }

  @Test func pointerExitPreservesCompleteInputPairsWhileReading() async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.board.releaseText(); host.close() }
    try await host.open()
    host.board.text = ""
    host.board.alternate = ""
    host.board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { host.board.waitingTexts.count == 1 }
    host.device.pause()
    host.key(.down, [.meta], code: "KeyC")
    host.key(.up, [], code: "KeyC")
    var buttons = RemoteDesktopMouseButtons()
    let point = RemoteDesktopViewport.Point(x: 0.25, y: 0.5)
    for action in [RemoteDesktopInputEvent.MouseAction.down, .up, .click, .down] {
      let event = buttons.event(.left, action, at: point, modifiers: &host.sticky, canControl: true)
      host.session.send(.input(try #require(event)))
    }
    host.key(.down, [.meta], code: "KeyC")
    let releases = buttons.releaseAll(at: point) + host.keys.releaseAll()
    #expect(releases.count == 2)
    for release in releases { host.session.send(.input(release)) }
    #expect(host.keys.releaseAll().isEmpty && buttons.releaseAll(at: point).isEmpty)
    host.device.resume()
    try await host.flushInput()
    let down = RemoteDesktopInputEvent.key(code: "KeyC", action: .down, modifiers: [.meta])
    let up = RemoteDesktopInputEvent.key(code: "KeyC", action: .up)
    let press = RemoteDesktopInputEvent.mouseButton(button: .left, action: .down, x: point.x, y: point.y)
    let lift = RemoteDesktopInputEvent.mouseButton(button: .left, action: .up, x: point.x, y: point.y)
    let click = RemoteDesktopInputEvent.mouseButton(button: .left, action: .click, x: point.x, y: point.y)
    let expected = [down, up, press, lift, click, press, down, lift, up, .text("fence")]
    #expect(host.messages.compactMap { $0["event"] } == expected.map { $0.json })
    host.board.releaseText()
    try await eventually { host.offers.count == 1 }
    #expect(!host.offers[0].paste)
  }

  @Test(arguments: [true, false])
  func ordinaryReleasesDoNotRetargetAnExpiredRead(blur: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.key(.down, [.meta], code: "KeyC")
    host.board.text = ""
    host.board.alternate = "too late"
    host.board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { host.board.waitingTexts.count == 1 }
    for release in host.keys.releaseAll() { host.session.send(.input(release)) }
    host.session.send(.input(.mouseMove(x: 0.2, y: 0.5)))
    if blur { host.phone.lostFocus() }
    try await eventually { host.offers.count == 1 }
    #expect(host.offers[0].paste == !blur)
    host.board.releaseText()
    try await host.flushInput()
    #expect(host.keyEvents.count == 2 && host.keyEvents.last?["action"] == "up")
    #expect(!host.messages.contains { $0["type"] == "clipboard" })
  }

  @Test func lockedPanelPasteResetsWhenBindingANewViewer() async throws {
    let old = try ClipDesktop()
    defer { old.close() }
    try await old.open()
    try await old.say(["type": "notice", "code": "screen_locked"])
    old.phone.bind(nil)
    let fresh = try ClipDesktop(board: old.board, using: old.phone)
    defer { fresh.close() }
    try await fresh.open()
    fresh.board.text = "new"
    fresh.pasteFromPanel()
    try await eventually { fresh.messages.contains { $0["type"] == "clipboard" } }
    try await fresh.say(["type": "notice", "code": "screen_locked"])
    fresh.board.changeCount += 1
    try await fresh.exchange()
    let reads = fresh.board.textReads
    fresh.phone.typeWhileLocked = { [unowned fresh] in fresh.session.send(.input(.text($0))) }
    fresh.pasteFromPanel()
    try await eventually { fresh.messages.contains { $0["event"]?["text"] == "new" } }
    #expect(fresh.board.textReads == reads + 1)
  }

  @Test(arguments: [false, true])
  func sharingWaitsForBothUnlockAndPicture(pictureFirst: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.phone.pictureCovered = { [weak host] in host?.screen.coveredUntilPicture ?? true }
    try await host.open()
    host.board.text = "local"
    try await host.say(["type": "notice", "code": "screen_locked", "afterSeq": 0])
    if pictureFirst { try await host.exchange() }
    else { try await host.say(["type": "notice", "code": "screen_unlocked"]) }
    try await host.say(["type": "clipboard", "id": 2, "part": 0, "parts": 1, "text": "early"])
    #expect(host.board.text == "local" && !host.phone.handlesKeyboardPaste)
    if pictureFirst { try await host.say(["type": "notice", "code": "screen_unlocked"]) }
    else { try await host.exchange() }
    try await host.say(["type": "clipboard", "id": 4, "part": 0, "parts": 1, "text": "after"])
    #expect(host.board.text == "after" && host.phone.handlesKeyboardPaste)
  }

  @Test func lockedPanelPasteReadsOnceAndTypesWithoutSharing() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    let text = String(repeating: "界", count: 1_299) + "😀end"
    host.board.text = text
    var typed: [String] = []
    host.phone.typeWhileLocked = { typed.append($0) }
    try await host.say(["type": "notice", "code": "screen_locked"])
    try await host.exchange()
    try await host.say(["type": "clipboard", "id": 2, "part": 0, "parts": 1, "text": "remote"])
    host.pasteFromPanel()
    try await host.flushInput()
    #expect(host.board.textReads == 1 && host.board.imageRequests.isEmpty)
    #expect(typed.count == 2 && typed.joined() == text)
    #expect(host.offers.isEmpty && !host.messages.contains { $0["type"] == "clipboard" })
    host.pasteFromPanel()
    #expect(host.board.textReads == 2 && typed.joined() == text + text)
    try await host.say(["type": "notice", "code": "screen_unlocked"])
    host.pasteFromPanel()
    try await eventually { host.messages.contains { $0["type"] == "clipboard" } }
  }

  @Test(arguments: [RemoteDesktopModifier.meta, .ctrl], [true, false])
  func lockedKeyboardNeverReadsThePhone(_ modifier: RemoteDesktopModifier, mac: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.mac = mac
    try await host.open()
    host.phone.typeWhileLocked = { [unowned host] in host.session.send(.input(.text($0))) }
    try await host.say(["type": "notice", "code": "screen_locked", "message": "locked"])
    try await host.say(["type": "notice", "code": "encoder_fallback", "message": "encoding"])
    let down = RemoteDesktopInputEvent.key(code: "KeyV", action: .down, modifiers: [mac ? .meta : .ctrl])
    let up = RemoteDesktopInputEvent.key(code: "KeyV", action: .up)
    for kind in ["text", "both", "image"] {
      host.board.changeCount += 1
      host.board.text = kind == "image" ? nil : "local"
      host.board.image = kind == "text" ? nil : png
      host.key(.down, [modifier])
      host.key(.down, [modifier])
      host.key(.up, [])
    }
    try await host.flushInput()
    #expect(host.board.metadataReads == 0 && host.board.textReads == 0 && host.board.imageRequests.isEmpty)
    #expect(host.keyEvents == Array(repeating: [down.json, down.json, up.json], count: 3).flatMap { $0 })
    #expect(!host.messages.contains { $0["type"] == "clipboard" || $0["event"]?["text"] == "local" })
    #expect(host.offers.isEmpty)
    try await host.say(["type": "notice", "code": "screen_unlocked", "message": "ready"])
    host.key(.down, [modifier])
    host.key(.up, [])
    try await eventually { host.offers.count == 1 }
  }

  @Test(arguments: ["read", "offer", "tail"])
  func changingDisplaysDiscardsImagesWithoutRetry(_ phase: String) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    host.board.holdRead = phase == "read"
    host.pasteFromPanel()
    if phase == "read" {
      try await eventually { host.board.imageReads == 1 }
    } else {
      try await eventually { host.offers.count == 1 }
      if phase == "tail" {
        host.device.pause()
        try await host.send(.init(.want, host.offers[0].id))
        try await eventually { host.device.waitingForDrain }
      }
    }
    host.phone.cancel()
    host.session.send(.sessionSelectDisplay(displayIndex: 1))
    host.device.resume()
    host.board.holdRead = false
    try await eventually { host.messages.contains { $0["type"] == "session.selectDisplay" } }
    if let first = host.offers.first {
      try await eventually { host.cancels == [first.id] }
      try await host.send(.init(.want, first.id))
      try await host.say(["type": "clipboard.image", "status": "stored", "id": .int(first.id)])
    }
    try await host.flushInput()
    #expect(!host.phone.transferring && host.offers.count == (phase == "read" ? 0 : 1))
    #expect(!host.frames.contains { $0.kind == .content })
    #expect(!host.notices.contains(.stored) && host.keyEvents.isEmpty)
    let before = host.offers.count
    host.pasteFromPanel()
    try await eventually { host.offers.count == before + 1 }
    #expect(host.offers.last?.paste == true)
  }

  @Test(arguments: [true, false])
  func armedHostModifierCombinesWithPhysicalV(mac: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.mac = mac
    try await host.open()
    let primary: RemoteDesktopModifier = mac ? .meta : .ctrl
    for physical in [[RemoteDesktopModifier](), [primary]] {
      host.board.changeCount += 1
      host.board.text = "local"
      host.sticky.tap(primary, at: 1)
      host.key(.down, physical)
      host.key(.down, physical)
      host.key(.up, [])
      #expect(!host.sticky.hasActiveModifiers)
    }
    try await host.flushInput()
    #expect(host.messages.filter { $0["type"] == "clipboard" && $0["text"] == "local" }.count == 2)
    #expect(host.board.textReads == 2 && host.keyEvents.isEmpty)
    host.sticky.tap(.alt, at: 2)
    host.key(.down, [primary])
    host.key(.up, [])
    host.sticky.tap(.shift, at: 3)
    host.sticky.tap(.shift, at: 3.1)
    host.key(.down, [primary])
    host.key(.up, [])
    host.key(.down, [primary], code: "KeyC")
    host.key(.up, [], code: "KeyC")
    try await host.flushInput()
    let expected: [RemoteDesktopInputEvent] = [
      .key(code: "KeyV", action: .down, modifiers: [primary, .alt]), .key(code: "KeyV", action: .up),
      .key(code: "KeyV", action: .down, modifiers: [primary, .shift]), .key(code: "KeyV", action: .up),
      .key(code: "KeyC", action: .down, modifiers: [primary, .shift]), .key(code: "KeyC", action: .up),
    ]
    #expect(host.keyEvents == expected.map { $0.json })
    #expect(host.sticky.activeModifiers == [.shift] && host.board.textReads == 2)
  }

  @Test(arguments: ["button", "direct", "trackpad"], [true, false])
  func aWaitingTapPrecedesThePasteReadAndTarget(_ source: String, text: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.board.text = text ? "after tap" : ""
    host.board.onTextRead = { [unowned host] in
      #expect(host.session.clipboardFocus == 1)
    }
    host.tap(source)
    #expect(host.session.clipboardFocus == 0)
    if text {
      host.pasteFromPanel()
    } else {
      host.key(.down, [.meta])
      host.key(.up, [])
      try await eventually { host.offers.count == 1 }
      #expect(host.offers[0].paste)
    }
    host.expireClicks()
    try await host.flushInput()
    let sent = host.messages.filter { $0["type"] != "input" || $0["event"]?["kind"] == "mouseButton" }
    #expect(sent.count == 2 && sent.first?["event"]?["action"] == "click")
    #expect(sent.last?["type"]?.stringValue == (text ? "clipboard" : "clipboard.target"))
    #expect(host.board.textReads == 1)
  }

  @Test(arguments: ["direct", "trackpad"])
  func pasteSeparatesCountedClicks(_ source: String) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.surface = RemoteDesktopCanvasTouch(countsClicks: true)
    host.buttons.countsClicks = true
    host.context.countsClicks = true
    host.board.text = "between"
    host.tap(source)
    host.pasteFromPanel()
    host.tap(source, at: 1.1)
    host.expireClicks()
    try await host.flushInput()
    let counts = host.messages.compactMap { $0["event"]?["clicks"]?.intValue }
    #expect(counts == [1, 1])
  }

  @Test(arguments: [160.0, 275.4, 275.5, 400.0, 524.6, 300.0], [true, false])
  func directTapChecksThePictureBeforeHoldingTheImageTail(y: Double, offered: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.board.holdRead = false; host.close() }
    try await host.open()
    host.context.containerSize = .init(width: 400, height: 800)
    host.board.holdRead = !offered
    host.pasteFromPanel()
    if offered {
      try await eventually { host.offers.count == 1 }
      host.device.pause()
      try await host.send(.init(.want, host.offers[0].id))
      try await eventually { host.device.waitingForDrain }
    } else {
      try await eventually { host.board.imageReads == 1 }
    }
    host.tap("direct", y: y)
    let inside = (275.5...524.5).contains(y)
    #expect(host.surface.hasPendingClick == inside)
    if y == 300 { host.context.containerSize.height = 1100 }
    host.expireClicks()
    host.board.holdRead = false
    host.device.resume()
    try await eventually { host.offers.count == 1 }
    let offer = host.offers[0]
    if !offered { try await host.send(.init(.want, offer.id)) }
    try await eventually { host.frames.contains { $0.kind == .content && $0.id == offer.id } }
    try await host.flushInput()
    #expect(offer.paste == (offered || !inside))
    let clicks = host.messages.filter { $0["event"]?["action"] == "click" }
    #expect(clicks.count == (inside && y != 300 ? 1 : 0))
    let ids = host.messages.filter { $0["type"] == "clipboard.target" }.compactMap { $0["id"]?.intValue }
    #expect(ids == (offered && y == 300 ? [offer.id, offer.id + 2] : [offer.id]))
  }

  @Test(arguments: ["button", "direct", "trackpad"], [true, false])
  func delayedTapProtectsAnImageBeforeOrAfterOffer(_ source: String, offered: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    host.board.holdRead = !offered
    host.pasteFromPanel()
    if offered {
      try await eventually { host.offers.count == 1 }
      host.device.pause()
      try await host.send(.init(.want, host.offers[0].id))
      try await eventually { host.device.waitingForDrain }
    } else {
      try await eventually { host.board.imageReads == 1 }
    }
    host.tapModifier(.shift, at: 0.9)
    host.tap(source)
    #expect(host.sticky.state(for: .shift) == .armed)
    host.board.holdRead = false
    host.device.resume()
    try await eventually { host.offers.count == 1 }
    let id = host.offers[0].id
    #expect(host.offers[0].paste == offered)
    if offered {
      // A pointer move fences the resumed writer without changing focus.
      host.session.send(.input(.mouseMove(x: 0.1, y: 0.2)))
      try await eventually { host.messages.contains { $0["event"]?["kind"] == "mouseMove" } }
      #expect(!host.frames.contains { $0.kind == .content })
    } else {
      try await host.send(.init(.want, id))
    }
    host.wire.removeAll()
    host.expireClicks()
    try await eventually { host.frames.last?.kind == .content }
    let click = RemoteDesktopInputEvent.mouseButton(button: .left, action: .click, modifiers: [.shift])
    try await eventually { host.messages.contains { $0["event"] == click.json } }
    #expect(!host.sticky.hasActiveModifiers)
    if offered {
      let control = try #require(host.control)
      let clip = try #require(host.clip)
      #expect(host.wire == [control.id, clip.id])
    }
    try await host.say(["type": "clipboard.image", "status": "stored", "id": .int(id)])
    #expect(host.notices.contains(.stored) && host.offers.count == 1 && host.cancels.isEmpty)
    #expect(!host.messages.contains { $0["type"] == "input.releaseAll" })
  }

  @Test(arguments: ["button", "direct", "trackpad"], [true, false])
  func aLaterTapPreservesQueuedTextAndKeys(_ source: String, clickFirst: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    host.device.pause()
    host.board.text = "queued"
    host.pasteFromPanel()
    try await eventually { host.device.waitingForDrain }
    host.key(.down, [.meta], code: "KeyC")
    host.key(.up, [], code: "KeyC")
    host.tap(source)
    if clickFirst { host.expireClicks() }
    host.device.resume()
    try await eventually { host.keyEvents.count == 2 }
    if !clickFirst { host.expireClicks() }
    try await host.flushInput()
    let sent = host.messages.compactMap { $0["text"]?.stringValue ?? $0["event"]?["action"]?.stringValue }
    #expect(sent == ["queued", "down", "up", "click"])
    #expect(!host.messages.contains { $0["type"] == "input.releaseAll" })
  }

  @Test(arguments: ["click", "before", "tab", "blur", "twice", "keyFirst"])
  func alternateTextFollowsOnlyItsOwnSettledTap(_ order: String) async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.board.text = ""
    host.board.alternate = "late"
    host.board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { host.board.waitingTexts.count == 1 }
    if order == "keyFirst" { host.session.send(.input(.key(code: "Tab", action: .press))) }
    host.tap("direct")
    if order == "before" {
      host.board.releaseText()
      try await eventually { host.messages.contains { $0["text"] == "late" } }
    }
    host.settleClicks()
    if order == "tab" { host.session.send(.input(.key(code: "Tab", action: .press))) }
    if order == "blur" { host.phone.lostFocus() }
    if order == "twice" { host.tap("direct", at: 1.5); host.settleClicks() }
    host.board.changeCount += 1
    host.board.text = "last"
    host.pasteFromPanel()
    host.board.releaseText()
    try await eventually { host.messages.contains { $0["text"] == "last" } }
    let sent = host.messages.compactMap {
      $0["text"]?.stringValue ?? $0["event"]?["code"]?.stringValue ?? $0["event"]?["action"]?.stringValue
    }
    let expected = switch order {
    case "before": ["late", "click", "last"]
    case "click": ["click", "late", "last"]
    case "tab": ["click", "Tab", "last"]
    case "keyFirst": ["Tab", "click", "last"]
    case "twice": ["click", "click", "last"]
    default: ["click", "last"]
    }
    #expect(sent == expected)
  }

  @Test(arguments: [true, false])
  func delayedClickIsNotWindowLossDuringTextLookup(blur: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    try await host.open()
    host.board.text = ""
    host.board.alternate = "queued"
    host.board.holdAlternate = true
    host.pasteFromPanel()
    try await eventually { host.board.waitingTexts.count == 1 }
    host.tap("button")
    host.expireClicks()
    if blur { host.phone.lostFocus() }
    host.board.changeCount += 1
    host.board.text = "last"
    host.pasteFromPanel()
    host.board.releaseText()
    try await eventually { host.messages.contains { $0["text"] == "last" } }
    let texts = host.messages.compactMap { $0["text"]?.stringValue }
    #expect(texts == (blur ? ["last"] : ["queued", "last"]))
    #expect(host.offers.isEmpty)
  }

  @Test(arguments: ["text", "denied", "shared"])
  func windowLossDropsPastesStillWaitingForTransport(_ kind: String) async throws {
    let host = try ClipDesktop()
    defer { host.device.resume(); host.close() }
    try await host.open()
    if kind == "shared" {
      try await host.sendImage(4)
      try await eventually { host.board.written == ["public.png"] }
    } else {
      host.board.text = "local"
      host.board.denyText = kind == "denied"
    }
    host.device.pause()
    host.pasteFromPanel()
    try await eventually { host.device.waitingForDrain }
    host.phone.lostFocus()
    host.device.resume()
    try await host.flushInput()
    #expect(host.keyEvents.isEmpty && !host.messages.contains { $0["type"] == "clipboard" })
    #expect(host.messages.contains { $0["type"] == "input.releaseAll" })
    host.pasteFromPanel()
    try await host.flushInput()
    let texts = host.messages.compactMap { $0["text"]?.stringValue }
    #expect(texts == (kind == "text" ? ["local"] : []))
    #expect(host.keyEvents.count == (kind == "text" ? 0 : 1))
    #expect(host.offers.isEmpty)
  }

  @Test(arguments: ["direct", "trackpad", "button"], [true, false])
  func waitingClickConsumesOnlyEarlierArmedModifiers(_ source: String, mac: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.mac = mac
    try await host.open()
    host.board.text = "local"
    let primary: RemoteDesktopModifier = mac ? .meta : .ctrl
    let modified = RemoteDesktopInputEvent.mouseButton(button: .left, action: .click, modifiers: [primary])
    let plain = RemoteDesktopInputEvent.mouseButton(button: .left, action: .click)
    host.tapModifier(primary, at: 0.9)
    host.tap(source)
    // A bare V after the click belongs to the text field, including its release.
    host.key(.down, [], handled: false)
    host.key(.up, [], handled: false)
    #expect(!host.sticky.hasActiveModifiers)
    host.expireClicks()
    try await host.flushInput()
    #expect(host.board.metadataReads == 0 && host.board.textReads == 0 && host.board.imageRequests.isEmpty)
    #expect(host.messages.filter { $0["event"] == modified.json }.count == 1)
    #expect(!host.messages.contains { $0["type"] == "clipboard" } && host.keyEvents.isEmpty)

    host.tap(source, at: 3)
    host.tapModifier(primary, at: 3.05)
    host.key(.down, [])
    host.key(.up, [])
    #expect(!host.sticky.hasActiveModifiers)
    try await host.flushInput()
    #expect(host.messages.filter { $0["event"] == plain.json }.count == 1)
    #expect(host.board.textReads == 1)

    host.board.changeCount += 1
    host.tapModifier(primary, at: 4)
    host.tapModifier(primary, at: 4.1)
    host.tap(source, at: 4.2)
    host.key(.down, [])
    host.key(.up, [])
    try await host.flushInput()
    #expect(host.sticky.state(for: primary) == .locked)
    let clicks = host.messages.compactMap { $0["event"] }.filter { $0["kind"] == "mouseButton" }
    #expect(clicks == [modified.json, plain.json, modified.json])
    #expect(host.messages.filter { $0["type"] == "clipboard" && $0["text"] == "local" }.count == 2)
    #expect(host.board.textReads == 2 && host.keyEvents.isEmpty)
  }

  private func sendThreeImages(_ host: ClipDesktop) async throws -> [Int] {
    try await host.open()
    for count in 1...3 {
      host.board.changeCount += 1
      host.pasteFromPanel()
      try await eventually { host.offers.count == count }
      let id = host.offers[count - 1].id
      try await host.send(.init(.want, id))
      try await eventually { host.frames.contains { $0.kind == .content && $0.id == id && $0.data == png } }
      try await host.say(["type": "clipboard.image", "status": "pasted", "id": .int(id)])
      #expect(!host.phone.transferring)
    }
    let ids = host.offers.map { $0.id }
    let targets = host.messages.filter { $0["type"] == "clipboard.target" }.compactMap { $0["id"]?.intValue }
    #expect(targets == ids)
    return ids
  }

  @Test func phoneImageOffersUseOddIDs() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    let ids = try await sendThreeImages(host)
    #expect(ids == [1, 3, 5])
  }

  @Test func phoneImageIDsStayOddAcrossUInt32Wrap() async throws {
    let board = Board()
    let phone = RemoteDesktopViewerClipboard(board: board, firstImageID: .max) { try await RDClipImage.prepare($0) }
    let host = try ClipDesktop(board: board, using: phone)
    defer { host.close() }
    let ids = try await sendThreeImages(host)
    #expect(ids == [Int(UInt32.max), 1, 3])
  }

  @Test(arguments: ["command", "control", "toolbar", "paste"], [false, true])
  func settlingFirstTapKeepsSecondFingerActive(_ entry: String, counted: Bool) async throws {
    for slide in [false, true] {
      let host = try ClipDesktop()
      defer { host.close() }
      try await host.open()
      host.surface = RemoteDesktopCanvasTouch(countsClicks: counted)
      host.context.countsClicks = counted
      host.buttons.countsClicks = counted
      host.tap("trackpad")
      var finger = RemoteDesktopCanvasTouch.Finger(id: 2, point: .init(x: 200, y: 200))
      host.dispatch(host.surface.touchesBegan([finger], at: 1.10, in: host.context))
      switch entry {
      case "command": host.physicalModifier(.meta)
      case "control": host.physicalModifier(.ctrl)
      case "toolbar": host.tapModifier(.shift, at: 1.13)
      default:
        host.board.holdRead = true
        host.key(.down, [.meta])
        try await eventually { host.board.imageReads == 1 }
      }
      #expect(host.surface.hasActiveFingers && host.session.clipboardFocus == 1)
      if slide {
        for step in 1...9 {
          finger.point.x += 10
          let time = 1.16 + 0.02 * Double(step)
          host.dispatch(host.surface.touchesMoved([finger], at: time, in: host.context))
        }
      }
      host.dispatch(host.surface.touchesEnded([finger], at: slide ? 1.36 : 1.17, in: host.context))
      if host.surface.hasPendingClick { host.phone.delayedClick() }
      if entry == "paste" {
        host.key(.up, [])
        host.board.holdRead = false
        try await eventually { host.offers.count == 1 }
        #expect(host.offers[0].paste == slide)
      }
      host.expireClicks()
      try await host.flushInput()
      let events = host.messages.compactMap { $0["event"] }
      let clicks = events.filter { $0["action"] == "click" }
      #expect(clicks.count == (slide ? 1 : 2))
      if counted { #expect(clicks.allSatisfy { $0["clicks"] == 1 }) }
      if slide {
        #expect(events.contains { $0["kind"] == "mouseMove" && ($0["x"]?.numberValue ?? 0) > 0.5 })
      } else if entry == "toolbar" {
        #expect(clicks.last?["modifiers"] == ["shift"] && !host.sticky.hasActiveModifiers)
      }
    }
  }

  @Test(arguments: ["button", "direct", "trackpad"], ["empty", "notice", "noMetadata"])
  func pictureLossDropsWaitingClicksBeforeAnotherFrame(_ source: String, loss: String) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    let monitor: JSONValue = ["id": 8, "index": 0, "width": 640, "height": 480]
    let restored: JSONValue = ["type": "displays.changed", "displays": [monitor], "activeDisplayIndex": 0]
    if loss != "noMetadata" { try await host.say(restored) }
    try await host.exchange()
    #expect(!host.screen.needsPicture)
    host.tap(source)
    #expect(host.surface.hasPendingClick || host.left.hasPendingClick)
    if loss == "notice" {
      try await host.say(["type": "notice", "code": "no_active_display", "message": "gone"])
    } else {
      try await host.say(["type": "displays.changed", "displays": [], "activeDisplayIndex": 0])
    }
    #expect(host.screen.needsPicture && !host.surface.hasPendingClick && !host.left.hasPendingClick)
    try await host.say(restored)
    try await host.exchange()
    try await eventually { host.pictures == 2 }
    host.expireClicks()
    try await host.flushInput()
    #expect(!host.messages.contains { $0["event"]?["kind"] == "mouseButton" })
    host.tap(source)
    host.expireClicks()
    try await host.flushInput()
    #expect(host.messages.filter { $0["event"]?["action"] == "click" }.count == 1)
  }

  @Test(arguments: ["direct", "trackpad"])
  func pictureLossEndsClickCountsOnTheSameDisplay(_ source: String) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.surface = RemoteDesktopCanvasTouch(countsClicks: true)
    host.buttons.countsClicks = true
    host.context.countsClicks = true
    try await host.exchange()
    host.tap(source)
    let before = host.left.down(.counted, at: 1)
    #expect(before == [.press])
    _ = host.left.up(at: 1.04)
    try await host.say(["type": "notice", "code": "display_asleep", "message": "asleep"])
    try await host.say(["type": "notice", "code": "display_ready", "message": "ready"])
    try await host.exchange()
    try await eventually { host.pictures == 2 }
    let after = host.left.down(.counted, at: 1.1)
    #expect(after == [.press])
    host.tap(source, at: 1.1)
    try await host.flushInput()
    let counts = host.messages.compactMap { $0["event"]?["clicks"]?.intValue }
    #expect(counts == [1, 1])
  }

  @Test(arguments: ["plain", "toolbar", "physical"], [true, false])
  func heldVDoesNotStartAnotherPaste(_ first: String, mac: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.board.releaseText(); host.close() }
    host.mac = mac
    try await host.open()
    let primary: RemoteDesktopModifier = mac ? .meta : .ctrl
    host.board.text = ""
    host.board.alternate = "once"
    host.board.holdAlternate = true
    if first == "toolbar" { host.tapModifier(.shift, at: 1) }
    host.key(.down, first == "physical" ? [primary, .shift] : [primary])
    if first == "plain" {
      try await eventually { host.board.waitingTexts.count == 1 }
    }
    if first != "plain" { try await eventually { host.keyEvents.count == 1 } }
    host.session.releaseKeyboardKeys(host.keys.releaseAll(keepingV: true))
    // The field can get another down without Shift before it gets the original up.
    host.sticky.tap(.alt, at: 2)
    host.key(.down, [primary])
    host.key(.up, [])
    #expect(host.sticky.state(for: .alt) == .armed)
    host.sticky.clear()
    host.board.releaseText()
    if first == "plain" {
      try await eventually { host.messages.contains { $0["text"] == "once" } }
    }
    try await host.flushInput()
    let down = RemoteDesktopInputEvent.key(code: "KeyV", action: .down, modifiers: [primary, .shift])
    let up = RemoteDesktopInputEvent.key(code: "KeyV", action: .up)
    #expect(host.keyEvents == (first == "plain" ? [] : [down.json, up.json]))
    #expect(host.board.textReads == (first == "plain" ? 1 : 0))
    #expect(host.board.alternateReads == host.board.textReads && !host.sticky.hasActiveModifiers)
    #expect(host.messages.filter { $0["type"] == "clipboard" }.count == host.board.textReads)
    host.board.changeCount += 1
    host.board.text = "next"
    host.key(.down, [primary])
    host.key(.up, [])
    try await host.flushInput()
    #expect(host.messages.filter { $0["text"] == "next" }.count == 1)
  }

  @Test(arguments: [true, false], ["letter", "paste", "other"])
  func cancelledVWithoutKeyUpEndsOnlyThatPress(modified: Bool, next: String) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.mac = true
    try await host.open()
    host.board.text = "first"
    host.key(.down, modified ? [.meta, .shift] : [.meta])
    try await host.flushInput()
    let before = host.board.textReads
    #expect(before == (modified ? 0 : 1))
    let cancelled: Set<Int> = next == "other" ? [225] : [25]
    host.session.releaseKeyboardKeys(host.keys.releaseAll(keepingV: true, cancelled: cancelled))
    host.board.changeCount += 1
    host.board.text = "next"
    if next == "letter" {
      host.key(.down, [], handled: false)
    } else {
      host.key(.down, [.meta])
    }
    try await host.flushInput()
    let pasted = next == "paste" ? 1 : 0
    #expect(host.board.textReads == before + pasted)
    #expect(host.messages.filter { $0["text"] == "next" }.count == pasted)
    #expect(host.keyEvents.compactMap { $0["action"]?.stringValue } == (modified ? ["down", "up"] : []))
  }

  @Test func recognizesImageReceipts() throws {
    let message = try #require(
      RemoteDesktopHostToViewerControl(json: [
        "type": "clipboard.image", "status": "stored", "id": 5,
      ]))
    #expect(message == .clipboardImage(.stored, id: 5))
  }

  @Test func sharedClipVectors() async throws {
    struct Vector: Decodable {
      let name: String
      let chunks: [String]
      let events: [String]?
      let invalid: Bool?
      let offers: [Int]?
      let cancelled: [Int]?
    }
    var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let file = root.appending(path: "src/shared/remote/rd-clip-vectors.json")
    let vectors = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: file))
    #expect(!vectors.isEmpty)
    for vector in vectors {
      let host = try ClipDesktop()
      defer { host.close() }
      try await host.open()
      for id in vector.offers ?? [] { try await host.offer(id) }
      var decoder = RDClipDecoder()
      var events: [String] = []
      var invalid = false
      for hex in vector.chunks {
        var bytes = Data()
        var rest = hex[...]
        while !rest.isEmpty {
          bytes.append(try #require(UInt8(rest.prefix(2), radix: 16)))
          rest = rest.dropFirst(2)
        }
        try await #require(host.clip).write(bytes)
        do { events += try decoder.push(bytes).map { "\($0.kind.rawValue):\($0.id)" } } catch { invalid = true }
      }
      #expect(invalid == (vector.invalid ?? false), "\(vector.name)")
      #expect(events == vector.events ?? [])
      if invalid {
        try await eventually { host.clip?.isClosed == true }
        try await host.exchange()
      } else if let ids = vector.cancelled {
        try await eventually { host.cancels == ids }
      }
      #expect(host.board.written.isEmpty)
    }
  }

  @Test(arguments: [true, false])
  func pasteOnceAndWaitForMatchingReceipt(readyFirst: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open(readyFirst: readyFirst)
    #expect(host.board.imageReads == 0)
    host.board.holdRead = true
    #expect(host.phone.paste())
    #expect(host.phone.paste())
    try await eventually { host.board.imageReads == 1 }
    host.session.send(.input(.mouseMove(x: 0.1, y: 0.2)))
    host.board.holdRead = false
    try await eventually { host.offers.count == 1 }
    let offer = try #require(host.offers.first)
    #expect(offer.paste && offer.value == png.count)
    try await eventually { host.messages.contains(["type": "clipboard.target", "id": .int(offer.id)]) }
    try await host.send(.init(.want, offer.id))
    try await host.send(.init(.want, offer.id))
    try await eventually { host.frames.last?.kind == .content }
    #expect(host.frames.last?.data == png)
    try await host.say(["type": "clipboard.image", "status": "stored", "id": 5])
    #expect(host.notices.isEmpty && host.phone.paste())
    try await host.say(["type": "clipboard.image", "status": "pasted", "id": .int(offer.id)])
    #expect(!host.phone.paste())
    #expect(host.board.imageReads == 1 && host.frames.count == 2)
  }

  @Test(arguments: [
    RemoteDesktopInputEvent.text("new"), .key(code: "Tab", action: .press), .mouseButton(button: .left, action: .click),
  ])
  func changedTargetOnlyStores(_ event: RemoteDesktopInputEvent) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.board.holdRead = true
    #expect(host.phone.paste())
    try await eventually { host.board.imageReads == 1 }
    host.session.send(.input(event))
    host.board.holdRead = false
    try await eventually { !host.offers.isEmpty }
    let offer = try #require(host.offers.first)
    #expect(!offer.paste)
    try await host.send(.init(.want, offer.id))
    try await eventually { host.frames.last?.kind == .content }
    try await host.say(["type": "clipboard.image", "status": "stored", "id": .int(offer.id)])
    #expect(host.notices.contains(.stored))
    #expect(!host.phone.paste())
  }

  @Test func remoteImageDoesNotBounceOrOverwriteNewText() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.board.image = nil
    try await host.sendImage(1)
    try await eventually { host.board.written == ["public.png"] }
    #expect(host.board.image == png && host.notices.isEmpty)
    #expect(!host.phone.paste())
    #expect(host.board.imageReads == 0)
    host.board.holdWrite = true
    try await host.sendImage(2)
    try await eventually { host.board.writing }
    try await host.say(RemoteDesktopClipboardPart(id: 0, part: 0, parts: 1, text: "newer").json)
    host.board.holdWrite = false
    try await eventually { !host.board.writing }
    #expect(host.board.text == "newer" && host.board.written.count == 1)
  }

  @Test(arguments: ["old", "noSharing", "refused", "invalid"])
  func textInputVideoAndSoundSurvive(_ condition: String) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.refuse = condition == "refused"
    try await host.open(images: condition != "old", shares: condition != "noSharing")
    if condition == "old" || condition == "noSharing" { #expect(host.channels == ["rd/control", "rd/video"]) }
    let id = try #require(host.viewer.stringValue)
    let sound = try await host.session.openAudio(for: id)
    if condition == "invalid" {
      try await #require(host.clip).write(Data(repeating: 0, count: 16))
      try await eventually { host.clip?.isClosed == true && !host.phone.connected }
    }
    host.board.text = "preferred"
    #expect(host.phone.paste() == (condition != "noSharing"))
    try await host.exchange()
    #expect(!sound.isClosed && host.board.imageReads == 0)
    let texts = host.messages.filter { $0["type"] == "clipboard" }
    #expect(texts.count == (condition == "noSharing" ? 0 : 1))
    #expect(!host.phone.paste())
    #expect(host.channels.count == (condition == "old" || condition == "noSharing" ? 3 : 4))
  }

  @Test(arguments: ["lock", "view", "inactive", "disconnect", "touchLock"])
  func revocationStopsBothDirections(_ condition: String) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.board.holdRead = true
    #expect(host.phone.paste())
    try await eventually { host.board.imageReads == 1 }
    switch condition {
    case "lock": try await host.say(["type": "notice", "code": "screen_locked", "message": "locked"])
    case "view": try await host.say(["type": "mode.changed", "viewerId": host.viewer, "mode": "view"])
    case "disconnect": host.session.close()
    default: host.phone.setActive(false)
    }
    host.board.holdRead = false
    #expect(!host.phone.paste())
    if condition != "disconnect" {
      try await host.offer(1)
      try await eventually { host.cancels.contains(1) }
      try await host.send(.init(.content, 1, data: png))
      try await host.exchange()
    } else {
      try await eventually { host.clip?.isClosed == true }
    }
    #expect(host.offers.isEmpty && host.board.written.isEmpty && host.board.imageReads == 1)
  }

  @Test func onlyUserPasteMayReadANonPrivateImage() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.board.isPrivate = true
    try await host.open()
    #expect(!host.phone.paste())
    host.board.text = "private"
    #expect(!host.phone.paste())
    try await host.exchange()
    #expect(host.board.imageReads == 0 && host.offers.isEmpty)
    #expect(!host.messages.contains { $0["type"] == "clipboard" })
  }

  @Test func progressCancelAndRetryUnderBackpressure() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.window = 4096
    host.board.image = png + Data(repeating: 0, count: 25000)
    try await host.open()
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 1 }
    #expect(host.notices.isEmpty)
    let first = host.offers[0].id
    host.holdCredit = true
    try await host.send(.init(.want, first))
    try await eventually { host.withheld > 0 && !host.notices.isEmpty }
    let received = host.frames.filter { $0.kind == .content && $0.id == first }.reduce(0) { $0 + $1.data.count }
    let percent = received * 100 / host.offers[0].value
    #expect(percent > 0 && host.notices.contains(.progress(percent)))
    try await host.exchange()
    host.phone.cancel()
    #expect(host.notices.last == .some(nil))
    host.holdCredit = false
    host.clip?.consume(host.withheld)
    try await eventually { host.cancels == [first] }
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 2 }
    let next = host.offers[1].id
    #expect(next != first)
    try await host.say(["type": "clipboard.image", "status": "stored", "id": .int(first)])
    try await host.send(.init(.want, next))
    try await eventually {
      host.frames.filter { $0.kind == .content && $0.id == next }.reduce(0) { $0 + $1.data.count }
        == host.offers[1].value
    }
    let chunks = host.frames.filter { $0.kind == .content && $0.id == next }
    #expect(chunks.allSatisfy { $0.encoded.count <= 8192 })
    #expect(chunks.reduce(Data()) { $0 + $1.data } == host.board.image)
    #expect(!host.notices.contains(.stored))
  }

  @Test func largeAndMismatchedImagesAreRejected() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    try await host.offer(1, size: 20 * 1024 * 1024 + 1)
    try await host.offer(2, width: 40000001)
    try await host.offer(3, width: 2)
    try await host.send(.init(.content, 3, data: png))
    try await eventually { host.cancels == [1, 2, 3] }
    #expect(host.board.written.isEmpty)
    try await host.say(["type": "clipboard.image", "status": "large"])
    #expect(host.notices.contains(.large))
    host.board.image = png + Data(repeating: 0, count: 20 * 1024 * 1024)
    host.notices = []
    #expect(host.phone.paste())
    try await eventually { host.notices.contains(.large) }
    #expect(host.offers.isEmpty)
  }

  @Test(arguments: [DataLaneRouteKind.direct, .p2p])
  func replacesViewerAndDropsLateWrites(_ next: DataLaneRouteKind) async throws {
    let old = try ClipDesktop()
    defer { old.close() }
    try await old.open()
    old.board.holdWrite = true
    try await old.sendImage(1)
    try await eventually { old.board.writing }
    let fresh = try ClipDesktop(board: old.board, using: old.phone, route: next)
    defer { fresh.close() }
    try await fresh.open()
    old.board.holdWrite = false
    try await eventually { old.clip?.isClosed == true && !old.board.writing }
    #expect(old.board.written.isEmpty)
    #expect(old.viewer != fresh.viewer)
    try await fresh.sendImage(1)
    try await eventually { old.board.written == ["public.png"] }
  }

  @Test func sevenVideoBytesBuyThreeClipboardBytes() {
    var pace = RDClipPace()
    let now = ContinuousClock.now
    pace.picture(7000, now: now)
    #expect(pace.allow(3001, now: now) == false)
    #expect(pace.allow(3000, now: now) == true)
    #expect(pace.allow(1, now: now + .milliseconds(300)) == false)
    #expect(pace.allow(8192, now: now + .milliseconds(301)) == true)
    pace.picture(1_000_000, now: now + .seconds(1))
    #expect(pace.allow(32768, now: now + .seconds(1)) == true)
    #expect(pace.allow(1, now: now + .seconds(1)) == false)
  }

  @Test func photoTurnsUprightAndAnimationSendsOnlyFrameZero() async throws {
    let bitmap = try #require(
      CGContext(
        data: nil, width: 6, height: 4, bitsPerComponent: 8,
        bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    let frame = try #require(bitmap.makeImage())
    for type in [UTType.tiff, .gif] {
      let host = try ClipDesktop()
      defer { host.close() }
      try await host.open()
      let input = NSMutableData()
      let destination = try #require(
        CGImageDestinationCreateWithData(
          input, type.identifier as CFString,
          type == .gif ? 2 : 1, nil))
      let properties: [CFString: Any] = [
        kCGImagePropertyOrientation: 6,
        kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 10.0, kCGImagePropertyGPSLatitudeRef: "N"],
      ]
      CGImageDestinationAddImage(destination, frame, type == .gif ? nil : properties as CFDictionary)
      if type == .gif { CGImageDestinationAddImage(destination, frame, nil) }
      try #require(CGImageDestinationFinalize(destination))
      host.board.image = input as Data
      #expect(host.phone.paste())
      try await eventually { !host.offers.isEmpty }
      let offer = host.offers[0]
      let info = try JSONDecoder().decode(RDClipImage.self, from: offer.data)
      #expect(info.mime == "image/jpeg")
      #expect(info.width == (type == .gif ? 6 : 4))
      #expect(info.height == (type == .gif ? 4 : 6))
      try await host.send(.init(.want, offer.id))
      try await eventually { host.frames.last?.kind == .content }
      let bytes = try #require(host.frames.last?.data)
      let source = try #require(CGImageSourceCreateWithData(bytes as CFData, nil))
      #expect(CGImageSourceGetCount(source) == 1)
      let result = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
      #expect(result[kCGImagePropertyGPSDictionary] == nil)
      #expect(result[kCGImagePropertyOrientation] as? Int ?? 1 == 1)
      try await host.send(.init(.offer, 2, value: bytes.count, data: offer.data))
      try await host.send(.init(.content, 2, data: bytes))
      try await eventually { host.board.written == ["public.jpeg"] }
      #expect(host.board.image == bytes)
    }
  }

  @Test func newOfferReplacesAPendingLocalRead() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    host.board.holdRead = true
    #expect(host.phone.paste())
    try await eventually { host.board.imageReads == 1 }
    try await host.sendImage(11)
    try await eventually { host.board.written.count == 1 }
    host.board.holdRead = false
    try await host.exchange()
    #expect(host.offers.isEmpty)
    #expect(!host.phone.paste())
  }

  @Test(arguments: [RemoteDesktopModifier.ctrl, .meta])
  func physicalPasteConsumesRepeatsAndItsRelease(_ key: RemoteDesktopModifier) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    var keys = RemoteDesktopHardwareKeys()
    var pastes = 0
    func handle(
      _ action: RemoteDesktopInputEvent.KeyAction, _ modifiers: [RemoteDesktopModifier], composing: Bool = false
    ) -> Bool {
      keys.handlesPaste(
        usage: 25, action: action, letterOrDigit: "KeyV", modifiers: modifiers, composing: composing,
        canControl: true
      ) {
        pastes += 1
        host.phone.paste()
      }
    }
    #expect(!handle(.down, [key], composing: true))
    #expect(!handle(.down, [key, .shift]))
    #expect(handle(.down, [key]))
    #expect(handle(.down, [key]))
    #expect(handle(.up, []))
    try await eventually { host.offers.count == 1 }
    #expect(pastes == 1 && keys.releaseAll().isEmpty)
  }

  @Test func aReceiptBeforeTheRequestCannotCompleteAPaste() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 1 }
    let id = host.offers[0].id
    try await host.say(["type": "clipboard.image", "status": "pasted", "id": .int(id)])
    #expect(host.phone.paste())
    try await host.send(.init(.want, id))
    try await eventually { host.frames.last?.kind == .content }
    try await host.say(["type": "clipboard.image", "status": "pasted", "id": .int(id)])
    #expect(!host.phone.paste())
  }

  @Test func cancellingWhileTheLastFrameWaitsDoesNotFinishIt() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.window = 4096
    host.board.image = png + Data(repeating: 0, count: 5000)
    try await host.open()
    #expect(host.phone.paste())
    try await eventually { host.offers.count == 1 }
    let id = host.offers[0].id
    host.holdCredit = true
    try await host.send(.init(.want, id))
    try await eventually { host.withheld > 0 }
    host.phone.cancel()
    host.holdCredit = false
    host.clip?.consume(host.withheld)
    try await eventually { host.cancels == [id] }
    let delivered = host.frames.filter { $0.kind == .content }.reduce(0) { $0 + $1.data.count }
    #expect(delivered < host.offers[0].value)
  }

  @Test(arguments: ["lock", "view"])
  func shortcutAndTrialCheckTheLiveViewerBeforeReadingClipboard(_ reason: String) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    let input = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: true, session: host.session)
    let save = try #require(RemoteDesktopShortcut.preset("save", isMac: true))
    let paste = try #require(RemoteDesktopShortcut.preset("paste", isMac: true))
    #expect(input.enabled)
    switch reason {
    case "lock": try await host.say(["type": "notice", "code": "screen_locked", "message": "locked"])
    default: try await host.say(["type": "mode.changed", "viewerId": host.viewer, "mode": "view"])
    }
    let before = host.session.clipboardFocus
    var pasteAttempts = 0
    host.board.text = "sample"
    func press(_ item: RemoteDesktopShortcut) -> Bool {
      guard input.canSend(item, isMac: true) else { return false }
      if item.usesLocalClipboard {
        pasteAttempts += 1
        host.pasteFromPanel()
        return true
      }
      return input.send(item, isMac: true) { _ in Issue.record("Unexpected RPC") }
    }
    #expect(!input.visible(typing: false, dictating: false, panelOpen: false))
    #expect(!press(save))
    #expect(!press(paste))
    let trial = input.send(save.key(isMac: true)) { _ in Issue.record("Unexpected RPC") }
    #expect(!trial && pasteAttempts == 0 && host.session.clipboardFocus == before)
    #expect(host.offers.isEmpty && host.keyEvents.isEmpty && host.board.imageReads == 0)
    if reason == "lock" {
      try await host.say(["type": "notice", "code": "screen_unlocked", "message": "unlocked"])
      #expect(press(save))
      let events = save.key(isMac: true).events
      try await eventually { host.keyEvents.count >= events.count }
      #expect(host.keyEvents == events.map(\.json))
    }
  }

  @Test(arguments: [0, 1, 2])
  func lockingWhileTheControlStreamIsFullReleasesOnlySentKeys(sent: Int) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    let key = try #require(RemoteDesktopShortcut.preset("screenshot", isMac: false)).key(isMac: false)
    let edges = key.events
    let fence = RemoteDesktopViewerToHostControl.input(.text("before"))
    let allowed = [fence] + edges.prefix(sent).map { RemoteDesktopViewerToHostControl.input($0) }
    host.controlWindow = try allowed.reduce(0) { try $0 + RemoteDesktopBinaryCodec.encodeControlMessage($1.json).count }
    try await host.open(images: false)
    let input = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: true, session: host.session)
    host.session.send(fence)
    let queued = input.send(key, isMac: false) { _ in Issue.record("Unexpected RPC") }
    #expect(queued)
    try await eventually { host.messages.count == allowed.count }
    #expect(host.messages == allowed.map(\.json))
    try await host.say(["type": "notice", "code": "screen_locked", "message": "locked"])
    try await host.say(["type": "notice", "code": "screen_unlocked", "message": "unlocked"])
    host.control?.grantCredit(8192)
    try await host.flushInput()
    let released = host.keyEvents
    let downs = released.filter { $0["action"] == "down" }
    #expect(downs == edges.prefix(sent).map(\.json))
    var held = Set<String>()
    for event in released {
      let code = try #require(event["code"]?.stringValue)
      if event["action"] == "down" {
        held.insert(code)
      } else if event["action"] == "up" {
        held.remove(code)
      }
    }
    #expect(held.isEmpty)
    let next = input.send(key, isMac: false) { _ in Issue.record("Unexpected RPC") }
    #expect(next)
    try await host.flushInput()
    #expect(host.keyEvents == released + edges.map(\.json))
  }

  @Test func repeatedPasteShortcutOffersOneImageAndRespectsLaterInput() async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.delay = true
    try await host.open()
    let input = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: true, session: host.session)
    let paste = try #require(RemoteDesktopShortcut.preset("paste", isMac: true))
    for _ in 0..<2 {
      #expect(input.canSend(paste, isMac: true))
      host.pasteFromPanel()
    }
    let key = RemoteDesktopShortcut.Key(code: "KeyK", modifiers: [.meta])
    input.send(key) { _ in Issue.record("Unexpected RPC") }
    host.acceptClip(try #require(host.pending))
    try await eventually { host.offers.count == 1 && host.keyEvents.count >= key.events.count }
    #expect(!host.offers[0].paste && host.board.imageReads == 1)
    #expect(host.keyEvents == key.events.map(\.json))
  }

  @Test(arguments: [true, false], [true, false])
  func pasteShortcutFallsBackToPrimaryKeyVWhenClipboardIsEmpty(mac: Bool, images: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.mac = mac
    host.board.image = nil
    host.board.text = nil
    try await host.open(images: images)
    let input = RemoteDesktopShortcutInput(
      canControl: true, connection: .connected, foreground: true, session: host.session)
    let paste = try #require(RemoteDesktopShortcut.preset("paste", isMac: mac))
    let custom = try #require(RemoteDesktopShortcut.custom(id: "u-1234abcd", key: paste.key(isMac: mac)))
    #expect(paste.usesLocalClipboard && !custom.usesLocalClipboard)
    let primary: RemoteDesktopModifier = mac ? .meta : .ctrl
    let expectedPress = RemoteDesktopInputEvent.key(code: "KeyV", action: .press, modifiers: [primary]).json

    #expect(input.canSend(paste, isMac: mac))
    host.pasteFromPanel()
    try await host.flushInput()
    #expect(host.keyEvents == [expectedPress])
    #expect(!host.messages.contains { $0["type"] == "clipboard" })

    host.board.changeCount += 1
    host.board.text = ""
    host.pasteFromPanel()
    try await host.flushInput()
    #expect(host.keyEvents == [expectedPress, expectedPress])

    host.board.changeCount += 1
    host.board.text = "hello"
    host.pasteFromPanel()
    try await host.flushInput()
    #expect(host.messages.contains { $0["type"] == "clipboard" && $0["text"] == "hello" })
    #expect(host.keyEvents == [expectedPress, expectedPress])

    let textReadsBefore = host.board.textReads
    let sentCustom = input.send(custom, isMac: mac) { _ in Issue.record("Unexpected RPC") }
    #expect(sentCustom)
    try await host.flushInput()
    #expect(host.board.textReads == textReadsBefore)
    #expect(host.keyEvents == [expectedPress, expectedPress] + custom.key(isMac: mac).events.map(\.json))
  }

  @Test(arguments: [true, false])
  func pasteDuringOpenIsBoundToThatViewer(_ interrupted: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    host.delay = true
    try await host.open()
    #expect(host.phone.paste())
    #expect(host.phone.paste())
    host.session.send(.input(.text("later")))
    if interrupted { host.phone.setActive(false) }
    host.acceptClip(try #require(host.pending))
    try await eventually { host.phone.connected }
    if interrupted {
      host.phone.setActive(true)
      try await host.sendImage(8)
      try await eventually { host.board.written == ["public.png"] }
      #expect(host.offers.isEmpty && host.board.imageReads == 0)
    } else {
      try await eventually { host.offers.count == 1 }
      #expect(!host.offers[0].paste && host.board.imageReads == 1)
    }
  }

  @Test(arguments: [true, false])
  func controlWonBackSendsTheSameCopyAgain(image: Bool) async throws {
    let host = try ClipDesktop()
    defer { host.close() }
    try await host.open()
    if !image { host.board.text = "words" }
    func copies() -> Int {
      image ? host.offers.count : host.messages.filter { $0["type"] == "clipboard" }.count
    }
    for round in 1...2 {
      host.pasteFromPanel()
      try await eventually { copies() == round }
      if image {
        let id = host.offers[round - 1].id
        try await host.send(.init(.want, id))
        try await eventually { host.frames.contains { $0.kind == .content && $0.id == id } }
        try await host.say(["type": "clipboard.image", "status": "pasted", "id": .int(id)])
      }
      // While control stays here, the computer pastes what it already has.
      host.pasteFromPanel()
      try await host.flushInput()
      #expect(copies() == round && host.keyEvents.count == round)
      for mode in ["view", "control"] {
        try await host.say(["type": "mode.changed", "viewerId": host.viewer, "mode": .string(mode)])
      }
    }
  }
}
