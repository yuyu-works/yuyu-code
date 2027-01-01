import Foundation
import Testing
import YuyuP2P

@testable import YuyuKit

struct RDMediaPeerTests {
  @Test func nativeOfferHasOneRawVideoTrack() async throws {
    let (events, sink) = AsyncStream.makeStream(of: RDMediaEvent.self)
    let peer = try LibDataChannelPeerSystem { [] }.createMediaPeer(iceServers: [], ssrc: 1234) {
      sink.yield($0)
    }
    defer { peer.close() }
    let timeout = Task {
      try await Task.sleep(for: .seconds(5))
      sink.finish()
    }
    defer { timeout.cancel() }
    for await event in events {
      if case .offer(let sdp) = event {
        #expect(RDMediaLine.inlineCandidates(sdp) != nil)
        #expect(sdp.contains("a=ssrc:1234 cname:v"))
        #expect(sdp.contains("a=sendrecv"))
        peer.close()
        var line = RDMediaLine(ssrc: 1234)
        let wrapped = line.wrap(Data([3, 0, 0, 0, 0]), now: 1)
        let ping = try #require(wrapped)
        #expect(!peer.send(ping))
        return
      }
    }
    Issue.record("No video offer")
  }
}
