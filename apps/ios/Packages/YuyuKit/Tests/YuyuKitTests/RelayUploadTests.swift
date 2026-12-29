import Foundation
import Synchronization
import Testing

@testable import YuyuKit

enum UploadFrame: Equatable {
  case open(UInt32)
  case piece(UInt32, Int)
  case end(UInt32)
  case request(String)
}

@Suite struct RelayUploadTests {
  private func connected(
    _ setup: RelaySetup, origin: String?, version: Int = 3, transportRoute: DataLaneRouteKind? = nil,
    timing: RemoteChannel.Timing = fastTiming
  ) async throws -> (RemoteChannel, Recorder) {
    await setup.base.host.speak(version)
    var known = setup.base.known
    if let origin {
      if origin == ownRelay { setup.relays.own(ownRelay) }
      let relay =
        origin == ownRelay
        ? HostRelay(id: setup.hostRelay.id, urls: [], own: OwnRelayEndpoint(url: ownRelay, pin: ownPin))
        : HostRelay(id: setup.hostRelay.id, urls: [origin])
      known.relay = relay
      known.lastRelay = origin
      await setup.base.host.useRelay(relay)
    }
    let channel: RemoteChannel
    if let transportRoute {
      channel = setup.base.channel(timing: timing) { _ in
        HandoffTransport(await setup.base.host.connect(), route: transportRoute)
      }
    } else {
      channel = setup.channel(known: known, timing: timing)
    }
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    if let origin {
      guard case .relay(origin, _, _, _)? = recorder.reaches.last else { throw TransportError.closed }
    }
    return (channel, recorder)
  }

  @Test(arguments: ["direct", "main", "old", "p2p", "official-relay"])
  func preservesUnpacedFrames(route: String) async throws {
    let origin = route == "old" ? regionRelay : route == "main" ? mainRelay : nil
    let setup = await RelaySetup(addresses: origin == nil ? [DirectAddress(host: "127.0.0.1", port: 47123)] : [])
    defer { try? FileManager.default.removeItem(at: setup.base.storeFile) }
    let routeKind = route == "direct" ? nil : DataLaneRouteKind(rawValue: route)
    let (channel, recorder) = try await connected(
      setup, origin: origin, version: route == "old" ? 2 : 3, transportRoute: routeKind)
    defer { withExtendedLifetime(recorder) {} }
    _ = try await channel.request("attachments.add", ["source": ["bytes": .bytes(Data(count: 131_025))]])
    #expect(
      await setup.base.host.uploadTrace == [
        .open(1), .piece(1, 65512), .piece(1, 65512), .piece(1, 1), .end(1), .request("attachments.add"),
      ])
    await channel.stop()
  }

  @Test(arguments: [regionRelay, ownRelay]) func communityStartsWithSmallPieces(origin: String) async throws {
    let setup = await RelaySetup()
    defer { try? FileManager.default.removeItem(at: setup.base.storeFile) }
    let (channel, recorder) = try await connected(setup, origin: origin)
    defer { withExtendedLifetime(recorder) {} }
    _ = try await channel.request("attachments.add", ["source": ["bytes": .bytes(Data(count: 16370))]])
    #expect(
      await setup.base.host.uploadTrace == [
        .open(1), .piece(1, 8185), .piece(1, 8185), .end(1), .request("attachments.add"),
      ])
    await channel.stop()
  }

  @Test func uploadProbesAndBusyHeartbeatsDoNotRaisePathTime() async throws {
    let setup = await RelaySetup()
    defer { try? FileManager.default.removeItem(at: setup.base.storeFile) }
    let time = UploadTime()
    var timing = time.timing
    timing.now = setup.relays.usePathClock()
    setup.relays.latency.withLock { $0 = .milliseconds(30) }
    let (channel, recorder) = try await connected(setup, origin: regionRelay, timing: timing)
    defer { time.resume(); withExtendedLifetime(recorder) {} }
    _ = try await channel.request("echo", 0)
    let key = try #require(recorder.reaches.last?.pathKey)
    let before = try #require(await channel.times.rtt(key))
    let initial = await setup.base.host.pings
    setup.relays.latency.withLock { $0 = .milliseconds(45) }
    let send = Task { try await channel.request("attachments.add", ["source": ["bytes": .bytes(Data(count: 40000))]]) }
    try await waitFor { time.waiting }
    _ = try await channel.request("echo", 1)
    for n in 2...5 {
      await channel.checkConnection()
      _ = try await channel.request("echo", .int(n))
    }
    #expect(await setup.base.host.pings == initial + 5)
    #expect(await channel.times.rtt(key) == before)
    time.resume()
    _ = try await send.value
    await channel.stop()
  }

  @Test func sharesTurnsAndLetsAnOrdinaryRequestPass() async throws {
    let setup = await RelaySetup()
    defer { try? FileManager.default.removeItem(at: setup.base.storeFile) }
    let time = UploadTime()
    let (channel, recorder) = try await connected(setup, origin: regionRelay, timing: time.timing)
    defer { time.resume(); withExtendedLifetime(recorder) {} }
    let host = setup.base.host
    let first = Task { try await channel.request("attachments.add", ["source": ["bytes": .bytes(Data(count: 50000))]]) }
    try await waitFor { time.waiting }
    let second = Task {
      try await channel.request("attachments.add", ["source": ["bytes": .bytes(Data(count: 20000))]])
    }
    try await waitFor { await host.uploads.count == 2 }
    #expect(try await channel.request("echo", "short") == "short")
    #expect(await host.uploadTrace == [.open(1), .piece(1, 8185), .open(3), .request("echo")])
    first.cancel()
    await #expect(throws: CancellationError.self) { try await first.value }
    try await waitFor { await host.cancelled == [1] }
    time.resume()
    _ = try await second.value
    #expect(await host.cancelledUploadSizes[1] == 8185)
    #expect(await host.uploaded[3] == Data(count: 20000))
    #expect(await host.uploadTrace.filter { if case .piece(1, _) = $0 { true } else { false } }.count == 1)
    await channel.stop()
  }

  @Test(arguments: [false, true])
  func replaysOnlyTheCompleteUploadAfterADropOrMove(move: Bool) async throws {
    let address = DirectAddress(host: "127.0.0.1", port: 47123)
    let setup = await RelaySetup(addresses: [address])
    defer { try? FileManager.default.removeItem(at: setup.base.storeFile) }
    setup.directUp.withLock { $0 = false }
    let host = setup.base.host
    await host.listen(at: [address])
    setup.relays.latency.withLock { $0 = .milliseconds(180) }
    let time = UploadTime()
    let (channel, recorder) = try await connected(setup, origin: regionRelay, timing: time.timing)
    defer { time.resume(); withExtendedLifetime(recorder) {} }
    let data = Data((0..<45000).map { UInt8(truncatingIfNeeded: $0) })
    let result = Task { try await channel.request("attachments.add", ["source": ["bytes": .bytes(data)]]) }
    try await waitFor { await host.uploads[1]?.data.count == 8185 }
    if move {
      setup.directUp.withLock { $0 = true }
      await channel.comparePaths()
    } else {
      await host.drop()
    }
    try await waitFor { await host.uploadTrace.contains(.open(3)) }
    time.resume()
    _ = try await result.value
    #expect(await host.uploaded == [3: data])
    #expect(await host.uploadTrace.filter { $0 == .request("attachments.add") }.count == 1)
    #expect(await host.uploadTrace.filter { if case .piece(1, _) = $0 { true } else { false } } == [.piece(1, 8185)])
    if move { #expect(await host.uploadTrace.contains(.piece(3, data.count))) }
    await channel.stop()
  }

  @Test func replaysAfterPromotionWhileTheDirectWriterIsDraining() async throws {
    let address = DirectAddress(host: "127.0.0.1", port: 47123)
    let setup = await RelaySetup(addresses: [address])
    defer { try? FileManager.default.removeItem(at: setup.base.storeFile) }
    let host = setup.base.host
    var known = setup.base.known
    known.relay = HostRelay(id: setup.hostRelay.id, urls: [regionRelay])
    known.lastRelay = regionRelay
    await host.useRelay(known.relay)
    await host.listen(at: [address])
    await host.speak(3)
    await host.offer(features: [standbyFeature])
    setup.relays.latency.withLock { $0 = .milliseconds(150) }
    let link = Mutex<MemoryTransport?>(nil)
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { [device = setup.base.device] in device }, store: setup.base.store, relay: setup.access,
      timing: fastTiming,
      connect: { _ in
        let transport = await host.connect()
        link.withLock { $0 = transport as? MemoryTransport }
        return transport
      })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    try await waitFor { await channel.hasStandby }
    let direct = try #require(link.withLock { $0 })
    direct.pause()
    defer { direct.resume() }
    let data = Data(repeating: 7, count: 70000)
    let result = Task { try await channel.request("attachments.add", ["source": ["bytes": .bytes(data)]]) }
    try await waitFor { await host.uploads[1]?.data.count == 65512 }
    await host.drop()
    try await waitFor { await host.promotes.count == 1 }
    direct.resume()
    _ = try await result.value
    #expect(await host.uploaded == [3: data])
    #expect(await host.uploadTrace.contains(.piece(3, 8185)))
    #expect(await host.uploadTrace.filter { $0 == .request("attachments.add") }.count == 1)
    await channel.stop()
  }

  @Test func givesBackSixSlotsWithoutWithdrawingRequests() async throws {
    let setup = await RelaySetup()
    defer { try? FileManager.default.removeItem(at: setup.base.storeFile) }
    let host = setup.base.host
    let hold = Latch()
    hold.shut()
    defer { hold.open() }
    var timing = fastTiming
    timing.uploadClock.sleep = { duration in
      #expect(duration == .seconds(30))
      await hold.pass()
    }
    let (channel, recorder) = try await connected(setup, origin: mainRelay, timing: timing)
    defer { withExtendedLifetime(recorder) {} }
    await host.mute(true)
    let batch = Task {
      await channel.requests((0..<20).map { _ in ("attachments.add", ["source": ["bytes": .bytes(Data(count: 1))]]) })
    }
    try await waitFor { hold.held == 6 }
    try await waitFor { await host.uploaded.count == 6 }
    #expect(await host.uploadTrace.filter { if case .open = $0 { true } else { false } }.count == 6)
    hold.open()
    try await waitFor { await host.uploaded.count == 20 }
    await host.mute(false)
    await host.drop()
    for answer in await batch.value { _ = try answer.get() }
    #expect(
      await host.uploadTrace.compactMap { if case .open(let id) = $0 { id } else { nil } }
        == Array(stride(from: UInt32(1), through: 39, by: 2)))
    await channel.stop()
  }

  @Test func acceptsEmptyFullFrameAndLimitAndRejectsLargerFilesBeforeOpening() async throws {
    let setup = await RelaySetup()
    defer { try? FileManager.default.removeItem(at: setup.base.storeFile) }
    let (channel, recorder) = try await connected(setup, origin: mainRelay)
    defer { withExtendedLifetime(recorder) {} }
    let host = setup.base.host
    for (i, size) in [0, 65512, ByteStreams.maxUpload].enumerated() {
      let data = Data(repeating: 55, count: size)
      _ = try await channel.request("attachments.add", ["source": ["bytes": .bytes(data)]])
      let received = await host.uploaded[UInt32(i * 2 + 1)]
      #expect(received == data)
    }
    let before = await host.uploadTrace
    await #expect(throws: HostRequestError.self) {
      try await channel.request(
        "attachments.add", ["source": ["bytes": .bytes(Data(count: ByteStreams.maxUpload + 1))]])
    }
    #expect(await host.uploadTrace == before)
    await channel.stop()
  }
}

private final class UploadTime: Sendable {
  private let gate = Latch()
  private let ms = Mutex(0.0)
  init() { gate.shut() }
  var waiting: Bool { gate.held > 0 }
  func resume() { gate.open() }
  var timing: RemoteChannel.Timing {
    var timing = fastTiming
    timing.uploadClock = UploadClock(
      now: { [self] in ms.withLock { $0 } },
      sleep: { [self] duration in
        if duration == .seconds(30) { return try await Task.sleep(for: duration) }
        await gate.pass()
        try Task.checkCancellation()
        ms.withLock { $0 += duration / .milliseconds(1) }
      })
    return timing
  }
}
