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

  var pendingPackets: Int { output?.queue.withLock { $0.pendingPackets } ?? 0 }

  func play(_ samples: [Float]) throws {
    guard let format = DesktopAudio.pcm else { throw DesktopAudio.Failure.output }
    if output == nil { output = try Output(format: format) }
    guard let output, output.engine.isRunning, output.queue.withLock({ $0.enqueue(samples) })
    else { throw DesktopAudio.Failure.output }
  }

  func discardPending() {
    output?.queue.withLock { $0.discardPending() }
  }

  func stop() {
    output?.queue.withLock { $0 = RemoteDesktopAudioRenderQueue() }
    output?.engine.stop()
    output = nil
  }

  /// Each graph owns its queue. A late render can never advance a replacement graph.
  @MainActor private final class Output {
    let engine = AVAudioEngine()
    let queue = OSAllocatedUnfairLock(initialState: RemoteDesktopAudioRenderQueue())

    init(format: AVAudioFormat) throws {
      let device = engine.outputNode.outputFormat(forBus: 0)
      guard device.channelCount > 0, device.sampleRate > 0 else { throw DesktopAudio.Failure.output }
      let source = AVAudioSourceNode(format: format) { @Sendable [queue] silence, _, frames, data in
        let buffers = UnsafeMutableAudioBufferListPointer(data)
        let size = Int(frames)
        let bytes = size * MemoryLayout<Float>.stride
        guard buffers.count == 2, Int(buffers[0].mDataByteSize) >= bytes, Int(buffers[1].mDataByteSize) >= bytes,
          let left = buffers[0].mData?.assumingMemoryBound(to: Float.self),
          let right = buffers[1].mData?.assumingMemoryBound(to: Float.self)
        else { return kAudio_ParamError }
        // The pointers live only for this callback. Never wait for the producer on the audio thread.
        let written = queue.withLockIfAvailableUnchecked { pcm in
          pcm.render(size) { index, l, r in
            left[index] = l
            right[index] = r
          }
        } ?? 0
        if written < size {
          left.advanced(by: written).update(repeating: 0, count: size - written)
          right.advanced(by: written).update(repeating: 0, count: size - written)
        }
        silence.pointee = ObjCBool(written == 0)
        return noErr
      }
      engine.attach(source)
      #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
          try engine.connectNode(source, to: engine.mainMixerNode, format: format)
          try engine.start()
          return
        }
      #endif
      engine.connect(source, to: engine.mainMixerNode, format: format)
      try engine.start()
    }
  }
}
