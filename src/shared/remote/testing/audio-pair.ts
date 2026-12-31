import { encodeRemoteDesktopControlMessage } from '@shared/remote-desktop'
import { StreamMux, type MuxStream, type StreamMuxTransport } from '@shared/remote/stream-mux'

/** An in-process pair with real ACK, END and CANCEL handling in both directions. */
export function audioPair() {
  const streams = new Map<string, MuxStream>()
  const taps: MuxStream[] = []
  const pipe = (other: () => StreamMux): StreamMuxTransport => ({
    async sendJson(value) {
      queueMicrotask(() => other().handleJson(value))
    },
    async sendBytes(stream, data) {
      queueMicrotask(() => other().handleBytes(stream, data))
    },
  })
  const host: StreamMux = new StreamMux({
    role: 'responder',
    transport: pipe(() => viewer),
    onIncoming(req) {
      if (req.target.kind !== 'plugin') return req.reject()
      const stream = req.accept()
      streams.set(req.target.channel, stream)
      if (req.target.channel === 'rd/audio') taps.push(stream)
    },
  })
  const viewer: StreamMux = new StreamMux({ role: 'initiator', transport: pipe(() => host) })
  const ready = () => {
    const control = streams.get('rd/control')!
    return control.write(
      encodeRemoteDesktopControlMessage({
        type: 'session.ready',
        viewerId: String(control.meta?.viewerId),
        mode: 'view',
        displays: [],
        activeDisplayIndex: 0,
        codec: 'h264',
        hardware: true,
        width: 64,
        height: 48,
        capabilities: ['audio.listen'],
      }),
    )
  }
  return { host, viewer, taps, ready, streams }
}
