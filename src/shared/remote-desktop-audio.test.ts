import { describe, expect, it } from 'vitest'
import vectors from './remote/rd-audio-vectors.json'
import {
  RemoteDesktopAudioStreamDecoder,
  encodeRemoteDesktopAudioPacket,
} from './remote-desktop-audio'

describe('rd/audio v1', () => {
  it.each(vectors.cases)('$name', ({ chunks, packets, error }) => {
    const decoder = new RemoteDesktopAudioStreamDecoder()
    const received = []
    let failure
    for (const hex of chunks) {
      const result = decoder.push(Buffer.from(hex, 'hex'))
      if (!result.ok) {
        failure = result.code
        break
      }
      for (const packet of result.packets) {
        received.push({
          ...packet,
          timestampUs: Number(packet.timestampUs),
          payload: Buffer.from(packet.payload).toString('hex'),
        })
      }
    }
    expect(failure).toBe(error)
    expect(received).toEqual(packets)
    if (error) {
      expect(decoder.push(Buffer.from('01000003000000000000000000000000fcfffe', 'hex'))).toEqual({
        ok: false,
        code: error,
      })
    } else {
      const encoded = packets.map((p) =>
        encodeRemoteDesktopAudioPacket({
          ...p,
          timestampUs: BigInt(p.timestampUs),
          payload: Buffer.from(p.payload, 'hex'),
        }),
      )
      expect(Buffer.concat(encoded).toString('hex')).toBe(chunks.join(''))
    }
  })
  it('accepts the entire payload and timestamp range, even one byte at a time', () => {
    const packet = {
      flags: 0,
      seq: 0,
      timestampUs: (1n << 64n) - 1n,
      payload: new Uint8Array(1275),
    }
    const wire = encodeRemoteDesktopAudioPacket(packet)
    const decoder = new RemoteDesktopAudioStreamDecoder()
    for (const b of wire.subarray(0, -1))
      expect(decoder.push(Uint8Array.of(b))).toEqual({ ok: true, packets: [] })
    expect(decoder.push(wire.subarray(-1))).toEqual({ ok: true, packets: [packet] })
    for (const length of [0, 1276])
      expect(() =>
        encodeRemoteDesktopAudioPacket({ ...packet, payload: new Uint8Array(length) }),
      ).toThrow()
  })
})
