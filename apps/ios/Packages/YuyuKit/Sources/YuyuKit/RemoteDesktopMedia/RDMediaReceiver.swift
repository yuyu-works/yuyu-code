import Foundation

/// One receiver per open media track, driven serially in milliseconds by the viewer.
final class RDMediaReceiver {
  private static let window = 64
  private static let maxGroups = 192
  private typealias Request = RDMediaFeedback.Coordinate

  private final class Group {
    let data, parity: Int
    var shards: [Int: Data] = [:]
    var asked: [Int: Double] = [:]
    var rounds = 0
    var done = false

    init(_ s: RDMediaPacket.Shard) {
      data = s.data
      parity = s.parity
    }
  }

  private final class Progress {
    var at: Double
    var asked = -Double.infinity

    init(_ now: Double) { at = now }
  }

  private final class Frame {
    let id: UInt32
    let key: Bool
    let captured: Double
    let bytes: Int
    let progress: Progress
    var groups: [Group?]
    var left: Int
    var complete: RDMediaPicture?

    init(_ s: RDMediaPacket.Shard, now: Double) {
      id = s.frame
      key = s.key
      captured = s.captured
      bytes = s.bytes
      progress = Progress(now)
      groups = Array(repeating: nil, count: s.blocks)
      left = s.blocks
    }

    func insert(_ s: RDMediaPacket.Shard, now: Double) -> Bool {
      guard complete == nil, key == s.key, bytes == s.bytes, captured == s.captured else { return false }
      let group = groups[s.block] ?? Group(s)
      guard !group.done, group.parity == s.parity, group.shards[s.index] == nil else { return false }
      groups[s.block] = group
      group.shards[s.index] = s.payload
      progress.at = now
      guard RDMediaParity.repair(&group.shards, count: group.data) else { return false }
      group.done = true
      left -= 1
      return left == 0
    }

    func assemble() -> RDMediaPicture? {
      var buffer = Data(capacity: bytes)
      for block in groups.indices {
        guard let group = groups[block] else { return nil }
        for i in 0..<group.data {
          guard let shard = group.shards[i] else { return nil }
          buffer.append(shard.prefix(bytes - buffer.count))
        }
        // Retain the block count against the window limit, but release its shards.
        groups[block] = nil
      }
      guard let picture = RDMediaPicture.decode(buffer, captured: captured), key == (picture.frame.kind == .key) else {
        return nil
      }
      return picture
    }
  }

  private let accounting = RDMediaAccounting()
  private var frames: [UInt32: Frame] = [:]
  private var gaps: [UInt32: Progress] = [:]
  private var groupCount = 0
  private var next: UInt32 = 1
  private var highest: UInt32 = 0
  private var lastBlock = -1
  private var needKey: UInt32?
  private var rtt: Double = 100
  private var repeated: [Request] = []
  private var lastReport = -Double.infinity
  private(set) var lastReceived: Double?
  private(set) var waitingSince: Double?

  func receive(_ packet: Data, now: Double) -> [RDMediaPicture] {
    if let latest = RDMediaPacket.ping(packet) {
      lastReceived = now
      expect(latest, now: now)
      return []
    }
    guard let s = RDMediaPacket.shard(packet), accounting.record(s, now: now) else { return [] }
    lastReceived = now
    if s.rtt > 0 { rtt = Double(s.rtt) }
    let id = s.frame
    guard id == next || RDMediaPacket.newer(id, next) else { return [] }
    if waitingSince == nil { waitingSince = now }
    if needKey != nil && !s.key { return [] }
    if needKey != nil || id &- next >= Self.window
      || groupCount + (frames[id] == nil ? s.blocks : 0) > Self.maxGroups
    {
      guard s.key else {
        // A large key can still be progressing when deltas exhaust the window.
        if frames[next]?.key != true { abandon(id) }
        return []
      }
      reset(id)
    }
    if !s.resent {
      if RDMediaPacket.newer(id, highest) {
        highest = id
        lastBlock = s.block
      } else if id == highest {
        lastBlock = max(lastBlock, s.block)
      }
    }

    let frame: Frame
    if let existing = frames[id] {
      frame = existing
    } else {
      gaps.removeValue(forKey: id)
      frame = Frame(s, now: now)
      frames[id] = frame
      groupCount += s.blocks
    }
    guard frame.insert(s, now: now) else { return [] }
    guard let picture = frame.assemble() else {
      abandon(id)
      return []
    }
    frame.complete = picture
    if frame.key && id != next {
      next = id
      needKey = nil
      for old in frames.values where RDMediaPacket.newer(id, old.id) { remove(old) }
      gaps.removeAll()
      repeated.removeAll()
    }
    return flush(now: now)
  }

  // An idle ping is the only way to learn that all shards of the last picture were lost.
  private func expect(_ id: UInt32, now: Double) {
    guard needKey == nil, id == next || RDMediaPacket.newer(id, next) else { return }
    if waitingSince == nil { waitingSince = now }
    if id &- next >= Self.window {
      abandon(id)
    } else if RDMediaPacket.newer(id, highest) {
      highest = id
      lastBlock = -1
    }
  }

  private func remove(_ frame: Frame) {
    frames.removeValue(forKey: frame.id)
    groupCount -= frame.groups.count
  }

  private func flush(now: Double) -> [RDMediaPicture] {
    var shown: [RDMediaPicture] = []
    while let frame = frames[next], let picture = frame.complete {
      remove(frame)
      next &+= 1
      waitingSince = !frames.isEmpty || RDMediaPacket.newer(highest, frame.id) ? now : nil
      shown.append(picture)
    }
    return shown
  }

  private func reset(_ id: UInt32) {
    frames.removeAll()
    gaps.removeAll()
    groupCount = 0
    next = id
    highest = id &- 1
    lastBlock = -1
    needKey = nil
    repeated.removeAll()
  }

  private func abandon(_ id: UInt32) {
    reset(id &+ 1)
    needKey = id
  }

  private func missing(now: Double) -> [Request] {
    var requests: [Request] = []
    let timeout = max(600, 2.5 * rtt + 150)
    let retry = rtt + 25
    // Starting a key discards the sender's older history. Avoid timing out an older gap while it arrives.
    var from = next
    for frame in frames.values where frame.key && RDMediaPacket.newer(frame.id, from) { from = frame.id }
    for offset in 0..<Self.window {
      let id = from &+ UInt32(offset)
      guard requests.count < RDMediaFeedback.maxRequests, id == highest || RDMediaPacket.newer(highest, id) else {
        break
      }
      let frame = frames[id]
      if frame?.complete != nil { continue }
      let status: Progress
      if let progress = frame?.progress ?? gaps[id] {
        status = progress
      } else {
        status = Progress(now)
        gaps[id] = status
      }
      if now - status.at > timeout {
        if frames[from]?.key == true && id != from { break }
        abandon(id)
        return []
      }
      guard let frame else {
        if now - status.asked > retry {
          requests.append(Request(frame: id, block: RDMediaFeedback.whole, value: 0))
          status.asked = now
        }
        continue
      }
      for block in frame.groups.indices {
        if requests.count == RDMediaFeedback.maxRequests { break }
        if id == highest && block >= lastBlock && now - status.at <= 20 { continue }
        if let group = frame.groups[block] {
          if !group.done { request(group, id: id, block: block, now: now, requests: &requests) }
        } else if now - status.asked > retry {
          requests.append(Request(frame: id, block: block, value: RDMediaFeedback.whole))
          status.asked = now
        }
      }
    }
    return requests
  }

  private func request(_ group: Group, id: UInt32, block: Int, now: Double, requests: inout [Request]) {
    for (index, time) in group.asked where group.shards[index] != nil || now - time > rtt + 25 {
      group.asked.removeValue(forKey: index)
    }
    var need = group.data - group.shards.count - group.asked.count
    guard need > 0 else { return }
    let extra = group.rounds == 0 ? (Double(need) * 0.15).rounded(.down) : (Double(need) * 0.3).rounded(.up)
    need += Int(extra)
    group.rounds += 1
    for i in 0..<(group.data + group.parity) {
      if need == 0 || requests.count == RDMediaFeedback.maxRequests { break }
      if group.shards[i] != nil || group.asked[i] != nil { continue }
      requests.append(Request(frame: id, block: block, value: i))
      group.asked[i] = now
      need -= 1
    }
  }

  func tick(now: Double, hidden: Bool = false) -> Data? {
    if hidden && now - lastReport < 500 { return nil }
    let wanted = missing(now: now)
    if wanted.isEmpty && repeated.isEmpty && now - lastReport < 40 { return nil }
    let requests = Array((wanted + repeated).prefix(RDMediaFeedback.maxRequests))
    repeated = wanted
    lastReport = now
    return accounting.report(now: now, key: needKey, requests: requests).encode()
  }
}
