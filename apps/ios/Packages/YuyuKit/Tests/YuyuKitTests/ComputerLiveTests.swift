import Foundation
import Testing

@testable import YuyuKit

private let viewerId = "8b24c3c2-4a65-4c2a-b912-43a7b13a97d2"
private let epoch = "fd563ab0-d1ca-4979-95e6-bf7f44de8b05"
private let grant = "eb3b6e81-4202-414a-939d-8d6e538f7701"
// The same JPEG header fixture as computer/window.test.ts.
private let jpeg = Data([255, 216, 255, 224, 0, 4, 1, 2, 255, 192, 0, 11, 8, 1, 224, 2, 128, 1, 1, 17, 0, 255, 217])

private func packet(_ header: JSONObject) throws -> Data {
  let data = try JSONEncoder().encode(header)
  return withUnsafeBytes(of: UInt32(data.count).bigEndian) { Data($0) } + data
}

private func command(_ bytes: Data?) throws -> JSONObject {
  let data = try #require(bytes)
  #expect(data.prefix(4).reduce(0) { ($0 << 8) | Int($1) } == data.count - 4)
  return try JSONDecoder().decode(JSONObject.self, from: data.dropFirst(4))
}

private func status(
  _ rev: Int, _ state: String = "streaming", viewer: String = viewerId, actions: JSONValue = ["click", "type"]
) -> ComputerLiveStatus {
  ComputerLiveStatus([
    "type": "computer.live.status", "requestId": "req", "viewerId": .string(viewer), "rev": .int(rev),
    "state": .string(state), "retryable": true, "actions": actions,
  ])!
}

private func image(_ rev: Int, _ seq: Int, _ target: String = epoch) -> ComputerLiveFrame {
  ComputerLiveFrame(rev: rev, epoch: target, seq: seq, width: 640, height: 480, jpeg: jpeg)
}

private func success(_ rev: Int) -> ComputerLivePacket {
  .result(ComputerLiveResult(id: 1, ok: true, reason: nil, controlId: grant, rev: rev))
}

@Test func computerLiveParsesPartialAndCoalescedRecords() throws {
  let header: JSONObject = [
    "type": "frame", "rev": 2, "epoch": .string(epoch), "seq": 1, "width": 640,
    "height": 480, "mime": "image/jpeg", "bytes": .int(jpeg.count),
  ]
  let result: JSONObject = ["type": "result", "id": 1, "ok": true, "controlId": .string(grant), "rev": 3]
  let wire = try packet(header) + jpeg + packet(result)
  let expected: [ComputerLivePacket] = [.frame(image(2, 1)), success(3)]
  var decoder = ComputerLiveDecoder()
  var packets = [ComputerLivePacket]()
  for byte in wire { packets.append(contentsOf: try decoder.push(Data([byte]))) }
  #expect(packets == expected)
  let combined = try decoder.push(wire)
  #expect(combined == expected)
  for change: JSONObject in [
    ["width": 639], ["width": 1281], ["bytes": 196609], ["bytes": 0], ["mime": "image/png"],
    ["epoch": "bad"], ["seq": 0], ["rev": 9_007_199_254_740_992], ["v": 2], ["type": "click"],
  ] {
    var bad = ComputerLiveDecoder()
    let data = try packet(header.merging(changes: change)) + jpeg
    #expect(throws: ComputerLiveError.invalidRecord) { _ = try bad.push(data) }
    #expect(throws: ComputerLiveError.invalidRecord) { _ = try bad.push(wire) }
  }
  for data in [
    Data([0, 0, 0, 0]), Data([0, 0, 128, 1]), Data([0, 0, 0, 1, 255]),
    try packet(header) + Data(repeating: 0, count: jpeg.count),
    try packet(result.merging(changes: ["ok": false])), try packet(result.merging(changes: ["controlId": "bad"])),
  ] {
    var bad = ComputerLiveDecoder()
    #expect(throws: ComputerLiveError.invalidRecord) { _ = try bad.push(data) }
  }
}

@Test func computerLiveRequiresDisplayedFrameAndNewControlRevision() throws {
  var viewer = ComputerLiveViewer(requestId: "req")
  viewer.receive(status(1, "ready"))
  viewer.receive(.frame(image(2, 1)))
  #expect(viewer.frame == nil)
  viewer.receive(status(2))
  #expect(viewer.frame == image(2, 1))
  #expect(viewer.takeOver() == nil)
  #expect(try command(viewer.ack(image(2, 1))) == ["type": "ack", "seq": 1, "epoch": .string(epoch)])
  #expect(viewer.ack(image(2, 1)) == nil)
  #expect(try command(viewer.takeOver()) == ["type": "takeOver", "id": 1, "seq": 1, "epoch": .string(epoch)])
  #expect(viewer.pending)
  #expect(viewer.takeOver() == nil)
  viewer.receive(success(3))
  #expect(!viewer.canClick)
  viewer.receive(.frame(image(3, 2)))
  #expect(viewer.frame == nil)
  viewer.receive(status(3))
  #expect(!viewer.canClick)
  #expect(viewer.ack(image(2, 1)) == nil)
  #expect(viewer.ack(image(3, 2)) != nil)
  #expect(viewer.canClick && viewer.canType)
  #expect(viewer.click(u: 1, v: 0) == nil)
  #expect(viewer.click(u: 0, v: .nan) == nil)
  #expect(viewer.type("") == nil)
  #expect(viewer.type(String(repeating: "\u{9C7C}", count: 1366)) == nil)
  #expect(
    try command(viewer.click(u: 0.75, v: 0.5)) == [
      "type": "click", "id": 2, "epoch": .string(epoch), "seq": 2, "controlId": .string(grant), "u": 0.75, "v": 0.5,
    ])
  #expect(viewer.type("test") == nil)
  viewer.receive(.result(ComputerLiveResult(id: 2, ok: true, reason: nil, controlId: nil, rev: nil)))
  #expect(viewer.type("test") == nil)
  viewer.receive(.frame(image(3, 3)))
  _ = viewer.ack(image(3, 3))
  #expect(
    try command(viewer.type("test")) == [
      "type": "type", "id": 3, "epoch": .string(epoch), "seq": 3, "controlId": .string(grant), "text": "test",
    ])
  viewer.receive(.result(ComputerLiveResult(id: 3, ok: false, reason: "stale_frame", controlId: nil, rev: nil)))
  #expect(!viewer.canClick && viewer.reason == "stale_frame")
  #expect(try command(viewer.refresh()) == ["type": "refresh"])
  viewer.receive(.frame(image(3, 4)))
  _ = viewer.ack(image(3, 4))
  #expect(viewer.canClick)
  viewer.revoke()
  viewer.receive(success(3))
  #expect(!viewer.controlling)
}

@Test func computerLiveWaitsForDisplayBeforeAdmittingAnotherFrame() {
  var viewer = ComputerLiveViewer(requestId: "req")
  viewer.receive(status(1))
  let first = image(1, 1)
  let second = image(1, 2)
  let acceptedFirst = viewer.receive(.frame(first))
  #expect(acceptedFirst)
  let acceptedSecond = viewer.receive(.frame(second))
  #expect(!acceptedSecond)
  #expect(viewer.frame == first)
  #expect(viewer.ack(second) == nil)
  #expect(viewer.ack(first) != nil)
  let acceptedAfterDisplay = viewer.receive(.frame(second))
  #expect(acceptedAfterDisplay)
  #expect(!viewer.canTakeOver)
  #expect(viewer.ack(second) != nil)
  #expect(viewer.canTakeOver)
}

@Test func computerLiveBoundsImagesThatArriveBeforeTheirStatus() {
  var viewer = ComputerLiveViewer(requestId: "req")
  viewer.receive(status(1, "ready"))
  let first = image(2, 1)
  let acceptedEarly = viewer.receive(.frame(first))
  #expect(acceptedEarly)
  let acceptedDuplicate = viewer.receive(.frame(image(2, 2)))
  #expect(!acceptedDuplicate)
  viewer.receive(status(2))
  #expect(viewer.frame == first)
  let acceptedWhilePending = viewer.receive(.frame(image(2, 3)))
  #expect(!acceptedWhilePending)
  // A target change supersedes outstanding work even when control messages lag behind.
  let replacement = image(4, 4, viewerId)
  let acceptedReplacement = viewer.receive(.frame(replacement))
  #expect(acceptedReplacement)
  #expect(viewer.frame == nil)
  #expect(viewer.ack(first) == nil)
  viewer.receive(status(3, "ready"))
  viewer.receive(status(4))
  #expect(viewer.frame == replacement)
  #expect(viewer.ack(replacement) != nil)
}

@Test func computerLiveRevocationDiscardsUndisplayedFrames() {
  var viewer = ComputerLiveViewer(requestId: "req")
  viewer.receive(status(1))
  let current = image(1, 1)
  viewer.receive(.frame(current))
  viewer.revoke()
  #expect(viewer.frame == nil)
  #expect(viewer.ack(current) == nil)
  let early = image(2, 2)
  viewer.receive(.frame(early))
  viewer.revoke()
  viewer.receive(status(2))
  #expect(viewer.frame == nil)
  #expect(viewer.ack(early) == nil)
}

@Test func computerLiveKeepsLateResultsBoundToTheirOriginalTarget() {
  var viewer = ComputerLiveViewer(requestId: "req")
  viewer.receive(status(2))
  viewer.receive(.frame(image(2, 1)))
  _ = viewer.ack(image(2, 1))
  _ = viewer.takeOver()
  viewer.receive(status(3))
  viewer.receive(.frame(image(3, 2)))
  _ = viewer.ack(image(3, 2))
  #expect(!viewer.canType)
  viewer.receive(success(3))
  #expect(viewer.canType)
  viewer.receive(status(3))
  viewer.receive(status(1))
  viewer.receive(status(4, viewer: grant))
  viewer.receive(.frame(image(2, 7)))
  viewer.receive(.frame(image(3, 1)))
  #expect(viewer.frame == image(3, 2) && viewer.canClick)
  viewer.receive(status(4, actions: []))
  viewer.receive(success(3))
  #expect(viewer.frame == nil && !viewer.controlling)
  viewer.receive(status(5, "ended"))
  viewer.receive(.frame(image(6, 8)))
  viewer.receive(status(6))
  #expect(viewer.status?.state == .ended && viewer.frame == nil)
}

@Test func computerLiveFiltersInvalidStatusAndDropsOldGrants() {
  let denial: JSONObject = [
    "type": "computer.live.status", "requestId": "req", "rev": 1, "state": "unavailable",
    "retryable": false, "reason": "forbidden",
  ]
  #expect(ComputerLiveStatus(denial)?.reason == "forbidden")
  #expect(ComputerLiveStatus(denial.merging(changes: ["reason": "untrusted details"]))?.reason == "unknown")
  #expect(ComputerLiveStatus(denial.merging(changes: ["state": "ready"])) == nil)
  #expect(ComputerLiveStatus(denial.merging(changes: ["viewerId": "bad"])) == nil)
  #expect(ComputerLiveStatus(denial.merging(changes: ["actions": ["other"]])) == nil)
  #expect(ComputerLiveStatus(denial.merging(changes: ["rev": .double(1e80)])) == nil)

  var other = ComputerLiveViewer(requestId: "other")
  other.receive(status(2))
  #expect(other.status == nil)

  var viewer = ComputerLiveViewer(requestId: "req")
  viewer.receive(status(2))
  viewer.receive(.frame(image(2, 1)))
  _ = viewer.ack(image(2, 1))
  _ = viewer.takeOver()
  viewer.receive(success(2))
  #expect(!viewer.canClick && viewer.reason == "stale_frame")
  #expect(!viewer.canTakeOver)
  viewer.receive(.frame(image(2, 2)))
  _ = viewer.ack(image(2, 2))
  _ = viewer.takeOver()
  viewer.receive(.frame(image(3, 3, viewerId)))
  viewer.receive(status(3))
  _ = viewer.ack(image(3, 3, viewerId))
  viewer.receive(.result(ComputerLiveResult(id: 2, ok: true, reason: nil, controlId: grant, rev: 3)))
  #expect(!viewer.controlling && !viewer.canClick)
}

@Test func computerLiveRevocationCancelsAnUnsentCommand() {
  var viewer = ComputerLiveViewer(requestId: "req")
  viewer.receive(status(2))
  viewer.receive(.frame(image(2, 1)))
  _ = viewer.ack(image(2, 1))
  _ = viewer.takeOver()
  viewer.receive(success(3))
  viewer.receive(status(3))
  viewer.receive(.frame(image(3, 2)))
  _ = viewer.ack(image(3, 2))
  #expect(viewer.type("你好") != nil)
  #expect(viewer.pendingId == 2)
  viewer.revoke()
  #expect(viewer.pendingId == nil && !viewer.hasControl)
  let accepted = viewer.receive(.result(ComputerLiveResult(id: 2, ok: true, reason: nil, controlId: nil, rev: nil)))
  #expect(!accepted)
  #expect(viewer.click(u: 0.5, v: 0.5) == nil)
}
