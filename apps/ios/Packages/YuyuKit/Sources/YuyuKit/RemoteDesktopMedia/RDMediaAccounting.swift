import Foundation

/// Counts original datagrams even after the picture was repaired, so trailing parity is not reported as lost.
final class RDMediaAccounting {
  private final class Observed {
    var sample: RDMediaFeedback.Sample
    var delays: [Double] = []
    var reported = 0

    init(_ shard: RDMediaPacket.Shard, now: Double) {
      sample = .init(
        segment: shard.segment, count: 0, bytes: 0, first: now, last: now,
        firstSent: shard.sent, lastSent: shard.sent, delay: 0, idle: 0)
    }

    func record(_ shard: RDMediaPacket.Shard, now: Double) {
      guard sample.count < RDMediaFeedback.maxPackets else { return }
      // The first packet was serialized before this sampling interval began.
      if sample.count > 0 {
        sample.bytes += RDMediaPacket.header + shard.payload.count
        sample.idle = max(sample.idle, now - sample.last)
      }
      sample.count += 1
      sample.last = now
      sample.lastSent = shard.sent
      delays.append(now - shard.sent)
    }

    func report() -> RDMediaFeedback.Sample {
      if reported != delays.count {
        sample.delay = RDMediaAccounting.low(delays)
        reported = delays.count
      }
      return sample
    }
  }

  private final class Arrival {
    let frame: UInt32
    let block, total: Int
    var indices: Set<Int> = []

    init(_ shard: RDMediaPacket.Shard) {
      frame = shard.frame
      block = shard.block
      total = shard.data + shard.parity
    }
  }

  private var segments: [Observed] = []
  private var arrivals: [Int: Arrival] = [:]
  private var order: [Int] = []
  private var delays: [Double] = []
  private var sequences = [UInt32?](repeating: nil, count: RDMediaFeedback.maxPackets)
  private var last: (sent: Double, at: Double)?
  private var sequence: UInt32 = 0

  private static func low(_ delays: [Double]) -> Double {
    delays.sorted()[delays.count / 5]
  }

  func record(_ s: RDMediaPacket.Shard, now: Double) -> Bool {
    let slot = Int(s.sequence) % sequences.count
    guard sequences[slot] != s.sequence else { return false }
    sequences[slot] = s.sequence
    if delays.count < RDMediaFeedback.maxPackets { delays.append(now - s.sent) }
    last = (s.sent, now)

    let entry: Observed
    if let current = segments.first(where: { $0.sample.segment == s.segment }) {
      entry = current
    } else {
      let latest = segments.last?.sample.segment ?? s.segment
      let age = Int(latest &- s.segment)
      if age >= RDMediaFeedback.maxSamples && age <= 0x8000 { return true }
      entry = Observed(s, now: now)
      segments.append(entry)
      if age > 0 && age < RDMediaFeedback.maxSamples {
        segments.sort { (latest &- $0.sample.segment) > (latest &- $1.sample.segment) }
      }
      if segments.count > RDMediaFeedback.maxSamples { segments.removeFirst() }
    }
    entry.record(s, now: now)

    if !s.resent {
      let id = Int(s.frame) * 256 + s.block
      let arrival: Arrival
      if let current = arrivals[id] {
        arrival = current
      } else {
        arrival = Arrival(s)
        arrivals[id] = arrival
        order.append(id)
        if order.count > 256 { arrivals.removeValue(forKey: order.removeFirst()) }
      }
      if s.index < arrival.total { arrival.indices.insert(s.index) }
    }
    return true
  }

  private func losses() -> [RDMediaFeedback.Coordinate] {
    guard let id = order.last, let latest = arrivals[id] else { return [] }
    var result: [RDMediaFeedback.Coordinate] = []
    for key in order {
      guard let group = arrivals[key],
        RDMediaPacket.newer(latest.frame, group.frame) || (latest.frame == group.frame && latest.block > group.block)
      else { continue }
      result.append(.init(frame: group.frame, block: group.block, value: group.total - group.indices.count))
      arrivals.removeValue(forKey: key)
      if result.count == RDMediaFeedback.maxLosses { break }
    }
    if !result.isEmpty { order.removeAll { arrivals[$0] == nil } }
    return result
  }

  func report(now: Double, key: UInt32?, requests: [RDMediaFeedback.Coordinate]) -> RDMediaFeedback {
    let echo = last.flatMap { now - $0.at <= Double(RDMediaPacket.maxRTT) ? $0 : nil }
    let delay = delays.isEmpty ? nil : Self.low(delays)
    delays.removeAll(keepingCapacity: true)
    last = nil
    sequence &+= 1
    return RDMediaFeedback(
      sequence: sequence, key: key, echo: echo?.sent, held: echo.map { now - $0.at } ?? 0, delay: delay,
      samples: segments.map { $0.report() }, requests: requests, losses: losses())
  }
}
