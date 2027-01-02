import { createHmac, timingSafeEqual } from 'node:crypto'
import { createSocket } from 'node:dgram'
import type { DescriptionType, RtcConfig } from 'node-datachannel'
import { loadMediaPeers } from '../peers'
import type { MediaConnection } from '../rd-media/line'
import type { IceCredentials } from '../rd-relay-udp'

const loopback = '127.0.0.1'

type Pair = { host: IceCredentials; device: IceCredentials }
type Side = keyof Pair

// Only a STUN binding request authenticated with the other end's password can move a port.
function identify(bytes: Buffer, pair: Pair): Side | undefined {
  if (bytes.length < 20 || bytes.readUInt16BE() !== 1 || bytes.readUInt32BE(4) !== 0x2112a442)
    return
  let username: string | undefined
  for (let i = 20; i + 4 <= bytes.length;) {
    const type = bytes.readUInt16BE(i)
    const n = bytes.readUInt16BE(i + 2)
    if (i + 4 + n > bytes.length) return
    if (type === 6) username = bytes.toString('utf8', i + 4, i + 4 + n)
    if (type === 8 && n === 20) {
      for (const side of ['host', 'device'] as const) {
        const peer = side === 'host' ? pair.device : pair.host
        if (username !== peer.ufrag + ':' + pair[side].ufrag) continue
        const prefix = Buffer.from(bytes.subarray(0, i))
        prefix.writeUInt16BE(i + 24 - 20, 2)
        const expected = createHmac('sha1', peer.pwd).update(prefix).digest()
        if (timingSafeEqual(expected, bytes.subarray(i + 4, i + 24))) return side
      }
      return
    }
    i += 4 + ((n + 3) & ~3)
  }
}

/** A loopback node for one pair, with a changing NAT between the viewer and the node. */
export async function mediaNode(direct: boolean) {
  const peers = await loadMediaPeers(() => {})
  if (!peers) throw new Error('Missing native media support')
  const node = createSocket('udp4')
  const inside = createSocket('udp4')
  const outside = [createSocket('udp4'), createSocket('udp4')]
  const sockets = [node, inside, ...outside]
  await Promise.all(
    sockets.map((socket) => new Promise<void>((resolve) => socket.bind(0, loopback, resolve))),
  )
  const port = node.address().port
  const ports = { host: 0, device: 0 }
  let pair: Pair | undefined
  let forwarded = 0
  let home = 0
  let exit = outside[0]!
  node.on('message', (bytes, from) => {
    // Still register both peers, but give direct cases only one working route.
    // Otherwise a loopback relay check can beat the native host candidates.
    if (!pair || direct) return
    const side = identify(bytes, pair)
    if (side) ports[side] = from.port
    const to = from.port === ports.host ? ports.device : from.port === ports.device ? ports.host : 0
    if (to) {
      forwarded++
      node.send(bytes, to, loopback)
    }
  })
  inside.on('message', (bytes, from) => {
    home = from.port
    exit.send(bytes, port, loopback)
  })
  for (const socket of outside) {
    socket.on('message', (bytes) => {
      if (socket === exit && home) inside.send(bytes, home, loopback)
    })
  }
  const closed = new Set<Side>()
  const relayCandidates = new Set<Side>()
  const connection = (side: Side): MediaConnection => ({
    stun: [],
    peers: {
      Video: peers.Video,
      PeerConnection: class extends peers.PeerConnection {
        constructor(name: string, config: RtcConfig) {
          super(name, { ...config, bindAddress: loopback })
        }
        override onLocalDescription(cb: (sdp: string, type: DescriptionType) => void): void {
          super.onLocalDescription((sdp, type) => {
            const lines = sdp
              .split('\r\n')
              .filter((line) => !line.startsWith('a=candidate:') && line !== 'a=end-of-candidates')
            cb(lines.join('\r\n'), type)
          })
        }
        override onLocalCandidate(cb: (candidate: string, mid: string) => void): void {
          if (direct) super.onLocalCandidate(cb)
        }
        override addRemoteCandidate(candidate: string, mid: string): void {
          if (candidate.includes(' typ relay ')) {
            relayCandidates.add(side)
            if (side === 'device')
              candidate = candidate.replace(
                ` ${port} typ relay `,
                ` ${inside.address().port} typ relay `,
              )
          }
          super.addRemoteCandidate(candidate, mid)
        }
        override close(): void {
          closed.add(side)
          super.close()
        }
      },
    },
  })
  return {
    host: connection('host'),
    device: connection('device'),
    register(request: Partial<Pair>): number | undefined {
      ports.host = ports.device = 0
      pair =
        request.host && request.device ? { host: request.host, device: request.device } : undefined
      return pair ? port : undefined
    },
    rebind: () => {
      exit = outside[1]!
    },
    rebound: () => ports.device === outside[1]!.address().port,
    forwarded: () => forwarded,
    relayCandidates,
    closed,
    close: () => {
      for (const socket of sockets) socket.close()
    },
  }
}
