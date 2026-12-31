import Foundation
import Testing

@testable import YuyuKit

struct RDMediaLineTests {
  static let sdp =
    "v=0\r\no=- 1 2 IN IP4 192.0.2.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:v\r\na=rtpmap:96 H264/90000\r\n"
  static let ice = "candidate:1 1 UDP 123 192.0.2.1 5000 typ host"

  @Test func offerBeforeCandidatesAndOnlyOneVideoAnswer() throws {
    var line = RDMediaLine()
    let ice = PeerIceCandidate(candidate: Self.ice, sdpMid: "v")
    #expect(line.local(.candidate(ice)).isEmpty)
    let signals = line.local(.offer(Self.sdp))
    #expect(signals.map { $0["type"]?.stringValue } == ["media.offer", "media.candidate"])
    let candidate: JSONValue = ["type": "media.candidate", "mid": "v", "candidate": .string(Self.ice)]
    let answer: JSONValue = ["type": "media.answer", "sdp": .string(Self.sdp)]
    #expect(throws: (any Error).self) { try line.remote(candidate) }
    #expect(try line.remote(answer) == .answer(Self.sdp))
    #expect(try line.remote(candidate) == .candidate(ice))
    #expect(throws: (any Error).self) { try line.remote(answer) }
    #expect(throws: (any Error).self) { try line.remote(["type": "media.back", "reason": "unknown"]) }
    #expect(try line.remote(["type": "media.back", "reason": "silent"]) == .back(.silent))
  }

  @Test func sharesCandidateBudgetAndRejectsExtraSections() throws {
    var line = RDMediaLine()
    let sdp = Self.sdp + String(repeating: "a=\(Self.ice)\r\n", count: P2PConstants.maxCandidates)
    for bad in [sdp + "m=audio 9 UDP/TLS/RTP/SAVPF 96\r\n", sdp + "a=mid:v\r\n", sdp + "a=\(Self.ice)\r\n"] {
      #expect(throws: (any Error).self) { try line.remote(["type": "media.answer", "sdp": .string(bad)]) }
    }
    #expect(try line.remote(["type": "media.answer", "sdp": .string(sdp)]) == .answer(sdp))
    #expect(throws: (any Error).self) {
      try line.remote(["type": "media.candidate", "mid": "v", "candidate": .string(Self.ice)])
    }
  }

  @Test func rawTrackFramingAndWrap() throws {
    var line = RDMediaLine(ssrc: 1, sequence: 65535)
    let payload = Data(repeating: 9, count: 1100)
    let wrapped = line.wrap(payload, now: 2)
    let first = try #require(wrapped)
    #expect(first.prefix(12) == Data([128, 96, 255, 255, 0, 0, 0, 180, 0, 0, 0, 1]))
    #expect(RDMediaLine.unwrap(first) == payload)
    #expect(line.wrap(payload, now: 3)?.prefix(4) == Data([128, 96, 0, 0]))
    #expect(line.wrap(Data(), now: 4) == nil)
    #expect(line.wrap(payload + Data([0]), now: 5) == nil)
    #expect(RDMediaLine.unwrap(first + Data([0])) == nil)
    #expect(RDMediaLine.unwrap(first.prefix(12)) == nil)
    #expect(RDMediaLine.unwrap(Data([128, 97]) + first.dropFirst(2)) == nil)
  }

  @Test func dedicatedScopeBindsMediaToOfferedViewerAfterVideo() {
    let desktop = RDStreamScope(viewerId: "viewer", media: true)
    let legacy = RDStreamScope(viewerId: "viewer")
    let live = RDStreamScope(viewerId: "viewer", purpose: .computerLive, media: true)
    let media = LaneTarget.plugin(pluginId: RemoteDesktopBinaryConstants.pluginId, channel: "rd/media")
    let meta: JSONObject = ["viewerId": "viewer"]
    #expect(!live.take(media, meta: meta))
    for scope in [desktop, legacy] {
      #expect(!scope.take(media, meta: meta))
      for channel in ["rd/control", "rd/video"] {
        let target = LaneTarget.plugin(pluginId: RemoteDesktopBinaryConstants.pluginId, channel: channel)
        #expect(scope.take(target, meta: meta.merging(changes: ["media": true])))
      }
      #expect(!scope.take(media, meta: ["viewerId": "someone else"]))
      #expect(!scope.take(media, meta: meta.merging(changes: ["v": 1])))
      #expect(scope.take(media, meta: meta) == (scope === desktop))
      for channel in ["rd/audio", "rd/clip"] {
        let target = LaneTarget.plugin(pluginId: RemoteDesktopBinaryConstants.pluginId, channel: channel)
        #expect(!scope.take(target, meta: meta))
        #expect(!scope.take(target, meta: meta.merging(changes: ["v": 2])))
        #expect(scope.take(target, meta: meta.merging(changes: ["v": 1])))
      }
    }
    #expect(desktop.take(media, meta: meta))
  }

}
