import Foundation
import Testing

@testable import YuyuKit

@MainActor struct RDMediaFallbackTests {
  private func exchange(_ host: RDMediaDesktop, seq: UInt32) async throws {
    let key = RemoteDesktopViewerToHostControl.input(.key(code: "Tab", action: .press))
    host.session.send(key)
    try await host.picture(seq)
    try await waitForMedia {
      host.messages.contains { $0["event"] == key.json["event"] } && host.pictures.last?.seq == seq
    }
    #expect(!host.session.isClosed && !host.lane.isClosed)
    #expect(host.session.videoRoute == .direct)
    #expect(!host.controls.contains { if case .notice = $0 { true } else { false } })
  }

  @Test(arguments: ["rejected", "pending", "negotiating", "badAnswer", "remoteBack", "ended", "silent", "stuck"])
  func mediaFailureKeepsBothOriginalStreams(_ failure: String) async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    host.reject = failure == "rejected"
    host.hold = failure == "pending"
    try await host.ready()
    try await host.picture(1)
    try await host.probe()
    try await waitForMedia { host.channels.count == 3 }
    if host.reject || host.hold {
      if host.hold {
        try await waitForMedia { host.pending != nil && host.time.isSlept }
        host.time.skip(.seconds(10))
      }
      try await waitForMedia { host.lane.activeStreams == 2 && host.time.isSlept }
      #expect(host.peers.isEmpty)
    } else {
      let peer = try await host.openTrack(open: failure != "negotiating")
      let stream = try #require(host.media.last)
      switch failure {
      case "negotiating":
        try await waitForMedia { host.time.isSlept }
        host.time.skip(.seconds(10))
      case "badAnswer":
        try await host.say(["type": "media.answer", "sdp": "invalid"], signal: true)
      case "remoteBack":
        try await host.say(["type": "media.back", "reason": "closed"], signal: true)
      case "ended": try await stream.end()
      case "silent", "stuck":
        try peer.picture(2)
        try await waitForMedia { host.pictures.last?.seq == 2 }
        if failure == "stuck" {
          try peer.receive(Data([3, 0, 0, 0, 2]))
          try await host.barrier()
          host.time.skip(.seconds(3))
          try await waitForMedia { peer.sent.count > 1 && host.time.isSlept }
          try peer.receive(Data([3, 0, 0, 0, 2]))
          try await host.barrier()
          host.time.skip(.seconds(2))
        } else {
          host.time.skip(.seconds(4))
        }
      default: Issue.record("Unexpected scenario")
      }
      try await waitForMedia { peer.closed && stream.isClosed && host.finished.contains(stream.id) }
      let back = host.signals.last { $0["type"] == "media.back" }
      if failure == "ended" || failure == "remoteBack" {
        #expect(back == nil)
      } else {
        let reason = failure == "silent" || failure == "stuck" ? failure : "failed"
        #expect(back?["reason"] == .string(reason))
      }
      try peer.picture(100, frame: 2)
    }
    try await exchange(host, seq: 3)
    #expect(!host.pictures.contains { $0.seq == 100 })
    try await waitForMedia { host.lane.activeStreams == 2 }
  }

  @Test func mediaAckOnlyCarriesDecodeTimeUntilFallback() async throws {
    let host = try RDMediaDesktop(viaNode: true)
    defer { host.close() }
    let peer = try await host.start()
    try peer.picture(2)
    try await waitForMedia { host.session.videoRoute == .rdRelay }
    host.session.send(.videoAck(seq: 2, recvAtUs: 1, bytes: 27))
    host.session.send(.videoAck(seq: 2, recvAtUs: 2, bytes: 27, decodeMs: 3))
    host.session.send(.videoAck(seq: 3, decodeMs: 4))
    try await waitForMedia { host.acks.count == 1 }
    host.time.skip(.milliseconds(499))
    host.session.send(.videoAck(seq: 4, decodeMs: 5))
    try await host.barrier()
    host.time.skip(.milliseconds(1))
    host.session.send(.videoAck(seq: 5, decodeMs: 6))
    try await waitForMedia { host.acks.count >= 2 }
    #expect(
      host.acks == [["type": "video.ack", "seq": 2, "decodeMs": 3], ["type": "video.ack", "seq": 5, "decodeMs": 6]])
    peer.event(.closed)
    try await waitForMedia { host.session.videoRoute == .direct }
    host.session.send(.videoAck(seq: 6, recvAtUs: 3, bytes: 27))
    try await waitForMedia { host.acks.last?["recvAtUs"] == 3 }
  }

  @Test func shortRetryAndStaleTrackStayWithTheirViewer() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    try peer.picture(2)
    try await waitForMedia { host.pictures.last?.seq == 2 }
    for _ in 0..<4 {
      let count = peer.sent.count
      host.time.skip(.milliseconds(2500))
      try await waitForMedia { peer.sent.count > count && host.time.isSlept }
      try peer.receive(Data([3, 0, 0, 0, 1]))
      try await host.barrier()
    }
    peer.event(.closed)
    try await waitForMedia { peer.closed && host.media.first?.isClosed == true && host.time.isSlept }
    try await exchange(host, seq: 3)
    host.time.skip(.milliseconds(2999))
    try await host.barrier()
    #expect(host.media.count == 1)
    host.time.skip(.milliseconds(1))
    let next = try await host.openTrack(attempt: 2)
    try peer.picture(100, frame: 2)
    peer.event(.closed)
    try next.picture(4)
    try await waitForMedia { host.pictures.last?.seq == 4 }
    #expect(host.pictures.map(\.seq) == [1, 2, 3, 4])
    host.session.close()
    try await waitForMedia { next.closed && !host.time.isSlept && host.lane.activeStreams == 0 }
  }

  @Test(arguments: [
    "pause", "quality", "display", "takeOver", "controller", "endVideo", "endControl", "replaced", "removed",
    "lostRate",
  ])
  func changingViewerStateRevokesOldTrack(_ change: String) async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    let originalVideo = try #require(host.video)
    try peer.picture(2)
    try await waitForMedia { host.pictures.last?.seq == 2 }
    switch change {
    case "pause": host.session.send(.videoPause(paused: true))
    case "quality": host.session.send(.sessionSetQuality(.crisp))
    case "display": host.session.send(.sessionSelectDisplay(displayIndex: 1))
    case "takeOver": host.session.send(.sessionTakeOver)
    case "controller": try await host.say(["type": "mode.changed", "viewerId": host.viewer, "mode": "view"])
    case "endVideo": try await host.video?.end()
    case "endControl": try await host.control?.end()
    case "replaced", "removed":
      try await host.say([
        "type": "displays.changed", "activeDisplayIndex": 0,
        "displays": change == "removed" ? [] : [["id": 2, "index": 0]],
      ])
    case "lostRate": try await host.ready(rate: false)
    default: break
    }
    try await waitForMedia { peer.closed && host.media.last?.isClosed == true && !host.time.isSlept }
    if change == "endControl" { return }
    try peer.picture(100, frame: 2)
    host.time.skip(.seconds(60))
    try await host.barrier()
    #expect(host.media.count == 1)
    if change == "endVideo" { return }
    if change == "removed" {
      try await host.say(["type": "displays.changed", "activeDisplayIndex": 0, "displays": [["id": 2, "index": 0]]])
      try await host.barrier()
    }
    if change == "replaced" || change == "removed" {
      try await waitForMedia { originalVideo.isClosed && host.videos.count == 2 }
      #expect(host.pictures.map(\.seq) == [1, 2])
      #expect(host.control?.isClosed == false)
    }
    if change == "pause" {
      host.session.send(.videoPause(paused: false))
      try await host.barrier()
      #expect(host.pings.count == 3)
    }
    try await host.picture(3, display: change == "display" ? 1 : 0)
    try await waitForMedia { host.pictures.last?.seq == 3 }
    #expect(host.pictures.map(\.seq) == [1, 2, 3])
    if change == "lostRate" { #expect(host.pings.count == 3); return }
    try await host.probe(start: 4)
    _ = try await host.openTrack(attempt: 2)
  }

  @Test func lockCancelsNegotiationAndUnlockWaitsForReliablePicture() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let old = try await host.start(open: false)
    host.session.setMediaVisible(false)
    try await waitForMedia { old.closed && host.lane.activeStreams == 2 && !host.time.isSlept }
    old.event(.open)
    try old.picture(100)
    try await host.picture(2)
    try await waitForMedia { host.pictures.last?.seq == 2 }
    host.time.skip(.seconds(120))
    host.session.setMediaVisible(true)
    try await host.barrier()
    #expect(host.pings.count == 3 && host.peers.count == 1)
    try await host.picture(3)
    try await host.probe(start: 4)
    let current = try await host.openTrack(attempt: 2)
    try current.picture(4)
    try await waitForMedia { host.pictures.last?.seq == 4 }
    host.session.setMediaVisible(false)
    try await waitForMedia { current.closed && host.session.videoRoute == .direct }
    #expect(host.pictures.map(\.seq) == [1, 2, 3, 4])
  }
}
