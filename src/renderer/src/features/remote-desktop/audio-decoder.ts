import type { ViewerAudioPacket } from '@shared/remote-desktop'

// A dedicated worker decodes directly into the worklet's port.
let decoder: AudioDecoder | undefined
let output: MessagePort
let previous: number | undefined
const fail = () => self.postMessage('audio_failed')
self.onmessage = ({ data }: MessageEvent<MessagePort | ViewerAudioPacket>) => {
  if (data instanceof MessagePort) {
    output = data
    return
  }
  const reset =
    (data.flags & 1) !== 0 || previous === undefined || (previous + 1) >>> 0 !== data.seq
  previous = data.seq
  try {
    if (reset || !decoder) {
      if (decoder && decoder.state !== 'closed') decoder.close()
      let first = true
      decoder = new AudioDecoder({
        error: fail,
        output(frame) {
          try {
            if (
              frame.numberOfChannels !== 2 ||
              frame.numberOfFrames !== 960 ||
              frame.sampleRate !== 48000
            )
              return fail()
            const channels = [new Float32Array(960), new Float32Array(960)]
            channels.forEach((plane, planeIndex) =>
              frame.copyTo(plane, { planeIndex, format: 'f32-planar' }),
            )
            output.postMessage(
              { channels, reset: first },
              channels.map((plane) => plane.buffer),
            )
            first = false
          } catch {
            fail()
          } finally {
            frame.close()
          }
        },
      })
      decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
    }
    decoder.decode(
      new EncodedAudioChunk({
        type: 'key',
        timestamp: data.timestampUs,
        duration: 20000,
        data: new Uint8Array(data.payload),
      }),
    )
  } catch {
    fail()
  }
}
