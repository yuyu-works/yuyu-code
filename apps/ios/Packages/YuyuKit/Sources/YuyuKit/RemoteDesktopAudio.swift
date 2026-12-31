import Foundation

/// Reassembles rd/audio v1. Keep at most one unfinished packet across reads.
struct RemoteDesktopAudioStreamDecoder: Sendable {
  struct Packet: Equatable, Sendable {
    let flags: UInt8
    let seq: UInt32
    let timestampUs: UInt64
    let payload: Data
  }

  enum Failure: String, Error { case failed = "audio_failed" }

  private static let header = 16
  private var bytes = Data()
  private var needed = header
  private var failed = false

  mutating func push(_ chunk: Data) throws -> [Packet] {
    guard !failed else { throw Failure.failed }
    var packets: [Packet] = []
    var rest = chunk
    while !rest.isEmpty {
      let count = min(rest.count, needed - bytes.count)
      bytes.append(rest.prefix(count))
      rest = rest.dropFirst(count)
      guard bytes.count == needed else { break }
      let start = bytes.startIndex
      if needed == Self.header {
        let size = Int(RemoteDesktopBinaryCodec.readUInt16BE(bytes, at: start + 2))
        guard bytes[start] == 1, (1...1_275).contains(size) else {
          failed = true
          throw Failure.failed
        }
        needed += size
        continue
      }
      packets.append(
        Packet(
          flags: bytes[start + 1], seq: RemoteDesktopBinaryCodec.readUInt32BE(bytes, at: start + 4),
          timestampUs: RemoteDesktopBinaryCodec.readUInt64BE(bytes, at: start + 8),
          payload: Data(bytes.dropFirst(Self.header))))
      bytes.removeAll(keepingCapacity: true)
      needed = Self.header
    }
    return packets
  }
}

@MainActor public protocol RemoteDesktopAudioDecoding: AnyObject {
  /// One Opus packet to 960 interleaved stereo frames at 48 kHz.
  func decode(_ payload: Data) throws -> [Float]
  func reset()
}

@MainActor public protocol RemoteDesktopAudioPlaying: AnyObject {
  func play(_ samples: [Float]) throws
  func stop()
}

/// The listener supplies a monotonic arrival time and one tick per 20 ms of sound.
@MainActor public final class RemoteDesktopAudioBuffer {
  private static let initial = 3
  private static let limit = 10
  private static let silence = [Float](repeating: 0, count: 960 * 2)
  private let decoder: any RemoteDesktopAudioDecoding
  private let player: any RemoteDesktopAudioPlaying
  private var stream = RemoteDesktopAudioStreamDecoder()
  private struct Frame {
    let samples: [Float]
    let quiet: Bool
    let missing: Bool
  }
  private var queue: [Frame] = []
  var bufferedFrames: Int { queue.count }
  private var next: UInt32?
  private var lastArrival: Int64?
  private var target = initial
  private var stablePackets = 0
  private var playing = false
  private var fadeIn = true
  private var skipCooldown = 0

  public init(decoder: any RemoteDesktopAudioDecoding, player: any RemoteDesktopAudioPlaying) {
    self.decoder = decoder
    self.player = player
  }

  public func receive(_ chunk: Data, atMs: Int64) throws {
    for packet in try stream.push(chunk) {
      if packet.flags & 1 != 0 { restart() }
      let missing = packet.seq &- (next ?? packet.seq)
      // Sequence numbers wrap. A duplicate or late packet must not create a long silence.
      guard missing < 0x8000_0000 else { continue }
      next = packet.seq &+ 1
      if let lastArrival {
        // Keep extra headroom for the worst recent delay. After a second of steady
        // arrivals, give back one packet at a time.
        let late = Double(atMs) - Double(lastArrival) - Double(missing + 1) * 20
        if late > 10 {
          let extra = Int(min(Double(Self.limit), (late / 20).rounded(.up)))
          target = min(Self.limit, max(target, Self.initial + extra))
          stablePackets = 0
        } else if target > Self.initial {
          stablePackets += 1
          if stablePackets == 50 {
            target -= 1
            stablePackets = 0
          }
        }
      }
      lastArrival = atMs
      // Opus is stateful. Advance it once per received packet even if playback must skip it.
      let samples = try decoder.decode(packet.payload)
      guard samples.count == Self.silence.count else { throw RemoteDesktopAudioStreamDecoder.Failure.failed }
      for _ in 0..<min(Int(missing), Self.limit - 1) {
        enqueue(Frame(samples: Self.silence, quiet: true, missing: true))
      }
      enqueue(Frame(samples: samples, quiet: samples.allSatisfy { abs($0) < 0.005 }, missing: false))
    }
  }

  private func enqueue(_ frame: Frame) {
    if queue.count == Self.limit {
      // The incoming frame can itself be the only quiet one.
      if let index = queue.firstIndex(where: { $0.quiet }) {
        queue.remove(at: index)
      } else if frame.quiet {
        return
      } else {
        queue.removeFirst()
        fadeIn = true
      }
    }
    queue.append(frame)
  }

  var canPlay: Bool { queue.count >= (playing ? 1 : target) }

  public func tick() throws {
    guard canPlay else { return }
    var frame = queue.removeFirst()
    // Catch up at quiet points only, leaving at least four ticks between skips.
    if skipCooldown > 0 {
      skipCooldown -= 1
    } else if frame.quiet, !frame.missing, queue.count >= target {
      skipCooldown = 4
      frame = queue.removeFirst()
      fadeIn = true
    }
    playing = !queue.isEmpty
    let fadeOut = queue.isEmpty || queue[0].missing
    var samples = frame.samples
    if !frame.missing {
      if fadeIn { Self.fade(&samples, fromStart: true) }
      if fadeOut { Self.fade(&samples, fromStart: false) }
    }
    fadeIn = frame.missing || fadeOut
    try player.play(samples)
  }

  public func reset() {
    player.stop()
    stream = RemoteDesktopAudioStreamDecoder()
    restart()
  }

  private func restart() {
    decoder.reset()
    queue.removeAll()
    next = nil
    lastArrival = nil
    target = Self.initial
    stablePackets = 0
    playing = false
    fadeIn = true
    skipCooldown = 0
  }

  /// Ramp both channels together for 2 ms where a packet meets silence.
  private static func fade(_ samples: inout [Float], fromStart: Bool) {
    for frame in 0..<96 {
      let gain = Float(frame) / 95
      let index = fromStart ? frame * 2 : samples.count - 2 - frame * 2
      samples[index] *= gain
      samples[index + 1] *= gain
    }
  }
}
