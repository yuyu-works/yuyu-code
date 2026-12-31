import AVFAudio
import AudioToolbox
import Foundation
import YuyuKit
import os

private enum DesktopAudio {
  static let rate = 48_000.0
  static let frames: AVAudioFrameCount = 960
  static let pcm = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)

  enum Failure: Error { case packet, output }
}

/// One raw Opus packet per call. Keep the codec state between consecutive packets.
@MainActor final class RemoteDesktopOpusDecoder: RemoteDesktopAudioDecoding {
  private let converter: AVAudioConverter
  private let packet: AVAudioCompressedBuffer
  private let decoded: AVAudioPCMBuffer

  init?() {
    var description = AudioStreamBasicDescription()
    description.mFormatID = kAudioFormatOpus
    description.mSampleRate = DesktopAudio.rate
    description.mChannelsPerFrame = 2
    description.mFramesPerPacket = DesktopAudio.frames
    guard let opus = AVAudioFormat(streamDescription: &description), let pcm = DesktopAudio.pcm,
      let converter = AVAudioConverter(from: opus, to: pcm),
      let decoded = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: DesktopAudio.frames)
    else { return nil }
    converter.primeMethod = .none
    self.converter = converter
    self.decoded = decoded
    packet = AVAudioCompressedBuffer(format: opus, packetCapacity: 1, maximumPacketSize: 1_275)
  }

  func decode(_ payload: Data) throws -> [Float] {
    guard !payload.isEmpty, payload.count <= packet.maximumPacketSize, let info = packet.packetDescriptions
    else { throw DesktopAudio.Failure.packet }
    payload.copyBytes(to: packet.data.assumingMemoryBound(to: UInt8.self), count: payload.count)
    packet.packetCount = 1
    packet.byteLength = UInt32(payload.count)
    info.pointee = AudioStreamPacketDescription(
      mStartOffset: 0, mVariableFramesInPacket: 0, mDataByteSize: packet.byteLength)

    decoded.frameLength = 0
    var supplied = false
    let status = converter.convert(to: decoded, error: nil) { [packet] _, state in
      guard !supplied else {
        state.pointee = .noDataNow
        return nil
      }
      supplied = true
      state.pointee = .haveData
      return packet
    }
    guard supplied, status != .error, decoded.frameLength == DesktopAudio.frames,
      let channels = decoded.floatChannelData
    else {
      reset()
      throw DesktopAudio.Failure.packet
    }
    var samples = [Float](repeating: 0, count: Int(DesktopAudio.frames) * 2)
    for frame in 0..<Int(DesktopAudio.frames) {
      samples[2 * frame] = channels[0][frame]
      samples[2 * frame + 1] = channels[1][frame]
    }
    return samples
  }

  func reset() { converter.reset() }
}

@MainActor final class RemoteDesktopAudioOutput: RemoteDesktopAudioPlaying {
  private var output: Output?

  func play(_ samples: [Float]) throws {
    guard samples.count == Int(DesktopAudio.frames) * 2, let format = DesktopAudio.pcm,
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: DesktopAudio.frames),
      let channels = buffer.floatChannelData
    else { throw DesktopAudio.Failure.output }
    buffer.frameLength = DesktopAudio.frames
    for frame in 0..<Int(DesktopAudio.frames) {
      channels[0][frame] = samples[2 * frame]
      channels[1][frame] = samples[2 * frame + 1]
    }
    if output == nil { output = try Output(format: format) }
    try output?.schedule(buffer)
  }

  func stop() {
    output?.player.stop()
    output?.engine.stop()
    output = nil
  }

  /// Create the graph only after the session owner has activated the current route.
  @MainActor private final class Output {
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    private let pending = OSAllocatedUnfairLock(initialState: 0)

    init(format: AVAudioFormat) throws {
      let device = engine.outputNode.outputFormat(forBus: 0)
      guard device.channelCount > 0, device.sampleRate > 0 else { throw DesktopAudio.Failure.output }
      engine.attach(player)
      #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
          try engine.connectNode(player, to: engine.mainMixerNode, format: format)
          try engine.start()
          try player.playAudio()
          return
        }
      #endif
      engine.connect(player, to: engine.mainMixerNode, format: format)
      try engine.start()
      player.play()
    }

    func schedule(_ buffer: AVAudioPCMBuffer) throws {
      // Limit audio awaiting rendering to 100 ms, excluding output device latency.
      // Late callbacks after a restart only affect the old graph's count.
      guard engine.isRunning, player.isPlaying, pending.withLock({ $0 < 5 }) else {
        throw DesktopAudio.Failure.output
      }
      pending.withLock { $0 += 1 }
      player.scheduleBuffer(buffer, completionCallbackType: .dataRendered) { @Sendable [pending] _ in
        pending.withLock { $0 -= 1 }
      }
    }
  }
}
