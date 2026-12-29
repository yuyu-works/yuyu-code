import Foundation
import Testing

@testable import YuyuKit

enum UploadFrame: Equatable {
  case open(UInt32)
  case piece(UInt32, Int)
  case end(UInt32)
  case request(String)
}

@Suite struct RelayUploadTests {
  private func connected(_ setup: RelaySetup, origin: String?, version: Int = 3,
    timing: RemoteChannel.Timing = fastTiming) async throws -> (RemoteChannel, Recorder) {
    await setup.base.host.speak(version)
    var known = setup.base.known
    if let origin {
      let relay = HostRelay(id: setup.hostRelay.id, urls: [origin])
      known.relay = relay
      known.lastRelay = origin
      await setup.base.host.useRelay(relay)
    }
    let channel = setup.channel(known: known, timing: timing)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    if let origin {
      guard case .relay(origin, _, _, _)? = recorder.reaches.last else { throw TransportError.closed }
    }
    return (channel, recorder)
  }

  @Test(arguments: ["direct", "main", "old"])
  func preservesUnpacedFrames(route: String) async throws {
    let setup = await RelaySetup(addresses: route == "direct" ? [DirectAddress(host: "127.0.0.1", port: 47123)] : [])
    let origin = route == "direct" ? nil : route == "main" ? mainRelay : regionRelay
    let (channel, recorder) = try await connected(setup, origin: origin, version: route == "old" ? 2 : 3)
    defer { withExtendedLifetime(recorder) {} }
    _ = try await channel.request("attachments.add", ["source": ["bytes": .bytes(Data(count: 131_025))]])
    #expect(await setup.base.host.uploadTrace == [
      .open(1), .piece(1, 65512), .piece(1, 65512), .piece(1, 1), .end(1), .request("attachments.add")
    ])
    await channel.stop()
  }

  @Test func communityStartsWithSmallPieces() async throws {
    let setup = await RelaySetup()
    let (channel, recorder) = try await connected(setup, origin: regionRelay)
    defer { withExtendedLifetime(recorder) {} }
    _ = try await channel.request("attachments.add", ["source": ["bytes": .bytes(Data(count: 16370))]])
    #expect(await setup.base.host.uploadTrace == [
      .open(1), .piece(1, 8185), .piece(1, 8185), .end(1), .request("attachments.add")
    ])
    await channel.stop()
  }
}
