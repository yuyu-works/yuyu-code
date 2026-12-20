import { describe, expect, it } from 'vitest'
import { ComputerLiveDecoder, encodeComputerLive, parseComputerLiveRequest } from './computer-live'
import { parseLaneTarget } from './data-lane'
import { parseRdRelayBinding, sameRdRelayBinding } from './rd-relay'

describe('computer live scope', () => {
  it('routes the core window lane separately from desktop plugins', () => {
    const target = { kind: 'core', service: 'computer-live' }
    expect(parseLaneTarget(target)).toEqual(target)
  })

  it('does not lose the viewer purpose at the data handshake', () => {
    const desktop = { regionId: 'test', generation: 1, viewerId: 'viewer' }
    const window = { ...desktop, purpose: 'computer-live-v1' as const }
    expect(parseRdRelayBinding(window)).toEqual(window)
    expect(sameRdRelayBinding(window, desktop)).toBe(false)
    expect(parseRdRelayBinding({ ...desktop, purpose: 'unknown' })).toBeNull()
  })
})

const epoch = '0fa0963f-de1e-420a-b558-3bb19b0361de'
const controlId = '0c9f80e2-36f3-46c6-b56c-9580537e2bba'
const click = { type: 'click', id: 2, controlId, epoch, seq: 5, u: 0, v: 0.999 }
const input = { type: 'type', id: 3, controlId, epoch, seq: 6, text: '输入' }

function packet(value: unknown): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(value))
  const bytes = new Uint8Array(4 + json.length)
  new DataView(bytes.buffer).setUint32(0, json.length)
  bytes.set(json, 4)
  return bytes
}

describe('computer live wire', () => {
  it('binds subscriptions to a session and only renews or releases by viewer ID', () => {
    const sub = { type: 'computer.live.subscribe', requestId: 'req_1', sessionId: 's' }
    expect(parseComputerLiveRequest(sub)).toEqual(sub)
    expect(parseComputerLiveRequest({ ...sub, pid: 12 })).toBeNull()
    expect(parseComputerLiveRequest({ ...sub, sessionId: '' })).toBeNull()
    for (const type of ['computer.live.renew', 'computer.live.unsubscribe']) {
      const req = { type, viewerId: epoch }
      expect(parseComputerLiveRequest(req)).toEqual(req)
      expect(parseComputerLiveRequest({ ...req, sessionId: 'other' })).toBeNull()
      expect(parseComputerLiveRequest({ type, viewerId: 'bad' })).toBeNull()
    }
  })
  it('handles fragmented lengths, UTF-8 split across chunks, and multiple records', () => {
    const commands = [
      { type: 'ack', epoch, seq: 4 },
      { type: 'refresh' },
      { type: 'takeOver', id: 1, epoch, seq: 4 },
      click,
      input,
    ]
    const bytes = Uint8Array.from(commands.flatMap((value) => [...packet(value)]))
    const decoder = new ComputerLiveDecoder()
    expect([...bytes].flatMap((byte) => decoder.push(Uint8Array.of(byte)))).toEqual(commands)
    expect(new ComputerLiveDecoder().push(bytes)).toEqual(commands)
    expect(() => decoder.push(packet(click))).toThrow()
  })
  it('rejects malformed messages without returning private data', () => {
    const bad = [
      Uint8Array.of(0, 0, 0, 0),
      Uint8Array.of(0, 0, 128, 1),
      Uint8Array.of(0, 0, 0, 1, 255),
      ...[
        null,
        { type: 'refresh', v: 2 },
        { type: 'frame' },
        { ...click, u: 1 },
        { ...click, v: -0.1 },
        { ...click, controlId: undefined },
        { ...click, seq: 0 },
        { ...click, id: Number.MAX_SAFE_INTEGER + 1 },
        { ...click, text: 'private' },
        { ...input, text: '' },
        { ...input, text: '鱼'.repeat(1366) },
      ].map(packet),
    ]
    for (const bytes of bad) {
      const decoder = new ComputerLiveDecoder()
      expect(() => decoder.push(bytes)).toThrow('Invalid computer live record')
      expect(() => decoder.push(packet(click))).toThrow()
    }
    const max = { ...input, text: '鱼'.repeat(1365) + '!' }
    expect(new ComputerLiveDecoder().push(packet(max))).toEqual([max])
  })
  it('sends only the declared image bytes and never appends data to results', () => {
    const frame = {
      type: 'frame',
      rev: 1,
      epoch,
      seq: 1,
      width: 1280,
      height: 720,
      mime: 'image/jpeg',
      bytes: 4,
    } as const
    const jpeg = Uint8Array.of(255, 216, 255, 217)
    expect(encodeComputerLive(frame, jpeg)).toEqual(Uint8Array.from([...packet(frame), ...jpeg]))
    expect(() => encodeComputerLive({ ...frame, width: 1281 }, jpeg)).toThrow()
    expect(() => encodeComputerLive({ ...frame, bytes: 3 }, jpeg)).toThrow()
    const huge = new Uint8Array(192 * 1024 + 1)
    expect(() => encodeComputerLive({ ...frame, bytes: huge.length }, huge)).toThrow()
    const result = { type: 'result', ok: false, id: 1, reason: 'stale_frame' } as const
    expect(encodeComputerLive(result)).toEqual(packet(result))
    expect(() => encodeComputerLive(result, jpeg)).toThrow()
  })
})
