import Foundation
import Testing

@testable import YuyuKit

struct RDMediaViewerTests {
  private struct Trace: Decodable {
    struct Step: Decodable {
      let at: Double
      let hidden: Bool?
      let video: Data?
      let packet: Data?
    }
    struct Output: Decodable, Equatable {
      let at: Double
      let bytes: Data
    }
    struct Back: Decodable, Equatable {
      let at: Double
      let reason: String
    }
    let name: String
    let steps: [Step]
    let send: [Output]
    let show: [Output]
    let back: [Back]
  }

  @Test func sharedViewerTimelines() throws {
    let vectors = try rdMediaVectors()
    let traces = try #require(vectors["viewers"]).decode(as: [Trace].self)
    #expect(traces.map(\.name) == ["silent", "stuck", "hidden", "display"])
    for trace in traces {
      var send = [Trace.Output](), show = [Trace.Output](), back = [Trace.Back]()
      let viewer = RDMediaViewer()
      send.append(.init(at: 0, bytes: try #require(viewer.open(now: 0))))
      for step in trace.steps {
        while let at = viewer.nextTick, at <= step.at {
          let tick = viewer.tick(now: at)
          if let reason = tick.back { back.append(.init(at: at, reason: reason.rawValue)) }
          if let data = tick.report { send.append(.init(at: at, bytes: data)) }
        }
        if let hidden = step.hidden { viewer.setHidden(hidden, now: step.at) }
        var packets: [RemoteDesktopVideoPacket] = []
        if let video = step.video { packets += viewer.video(try RemoteDesktopBinaryCodec.decodeVideoPacket(video)) }
        if let packet = step.packet { packets += viewer.receive(packet, now: step.at) }
        for packet in packets {
          show.append(.init(at: step.at, bytes: try RemoteDesktopBinaryCodec.encodeVideoPacket(packet)))
        }
      }
      #expect(send == trace.send, "\(trace.name)")
      #expect(show == trace.show, "\(trace.name)")
      #expect(back == trace.back, "\(trace.name)")
      viewer.disconnect()
      #expect(viewer.nextTick == nil)
    }
  }

  @Test func idleReceiverSlowsUntilAMissingPictureWakesIt() {
    let viewer = RDMediaViewer()
    _ = viewer.open(now: 0)
    while let at = viewer.nextTick, at <= 504 { _ = viewer.tick(now: at) }
    #expect(viewer.nextTick == 554)
    _ = viewer.receive(Data([3, 0, 0, 0, 0]), now: 510)
    #expect(viewer.nextTick == 554)
    _ = viewer.receive(Data([3, 0, 0, 0, 1]), now: 520)
    #expect(viewer.nextTick == 528)
    viewer.disconnect()
    #expect(viewer.receive(Data([3, 0, 0, 0, 2]), now: 530).isEmpty)
    #expect(viewer.nextTick == nil)
  }

  @Test func sharedNegotiationSamples() throws {
    let vectors = try rdMediaVectors()
    for key in ["sdp", "candidates"] {
      let samples = try #require(vectors[key]).decode(as: [JSONObject].self)
      #expect(!samples.isEmpty)
      for sample in samples {
        var line = RDMediaLine()
        let sdp = sample["sdp"] ?? .string(RDMediaLineTests.sdp)
        var accepted = (try? line.remote(["type": "media.answer", "sdp": sdp])) != nil
        if key == "candidates" {
          accepted =
            accepted
            && (try? line.remote([
              "type": "media.candidate", "candidate": sample["candidate"] ?? .null, "mid": sample["mid"] ?? .null,
            ])) != nil
        }
        #expect(sample["valid"] == .bool(accepted), "\(key)")
      }
    }
  }
}
