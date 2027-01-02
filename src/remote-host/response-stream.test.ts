import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPair } from '@shared/remote/noise'
import { PROTOCOL_VERSION, RESPONSE_STREAM_FEATURE } from '@shared/remote/protocol'
import { STREAMED_RESPONSE_BYTES } from '@shared/remote/streams'
import { ActivityLog } from './activity'
import { DeviceStore } from './devices'
import { LinkRequests, type RequestWire } from './link-requests'
import { PairingCodes } from './pairing'
import { RemoteServer } from './server'
import { connectDevice } from './testing/device'
import { memoryPorts, memoryTransports } from './testing/memory'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  // The server writes to its folder until it has stopped.
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

async function setupServer(handler: (method: string, params: unknown) => unknown) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-resp-stream-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const log = (): void => {}
  const devices = await DeviceStore.load(dir, log)
  const activity = await ActivityLog.load(dir, log)
  const hostKey = await generateKeyPair()
  const phoneKey = await generateKeyPair()
  const phone = (await devices.add({
    publicKey: Buffer.from(phoneKey.publicKey).toString('base64'),
    name: 'Phone',
    kind: 'ios',
    platform: 'ios',
    model: 'iPhone 17 Pro',
  }))!
  const server = new RemoteServer({
    staticKey: hostKey,
    host: { name: 'Studio', platform: process.platform, version: '0.1.33-test' },
    devices,
    activity,
    pairing: new PairingCodes({
      hostKey: hostKey.publicKey,
      addresses: () => [],
      send: () => {},
    }),
    uploads: path.join(dir, 'uploads'),
    openAgentPort: async () => {
      const [serverSide, agentSide] = memoryPorts()
      agentSide.onMessage((msg) => {
        const req = msg as { type?: string; id?: number; method?: string; params?: unknown }
        if (req.type !== 'request' || typeof req.id !== 'number') return
        const result = handler(req.method ?? '', req.params)
        agentSide.send({ type: 'response', id: req.id, result })
      })
      return serverSide
    },
    changed: () => {},
    log,
  })
  cleanups.push(() => server.stop('stopping'))

  const connect = async (features: string[] = []) => {
    const [a, b] = memoryTransports()
    server.accept(a, 'direct')
    const device = await connectDevice({
      transport: b,
      hostKey: hostKey.publicKey,
      key: phoneKey,
      hello: {
        protocol: { min: 1, max: PROTOCOL_VERSION },
        features,
      },
    })
    cleanups.push(async () => device.close())
    await device.first
    return device
  }

  return { server, phone, connect }
}

describe('超过 64 KiB 的大响应流式分块传输（response-stream）', () => {
  it('客户端声明 response-stream 时，超过 64 KiB 的纯 JSON 回答走 response.stream + bytes + stream.end，小回答仍走普通 response', async () => {
    const bigText = 'alpha-beta-gamma-0123456789\n'.repeat(4000) // ~112 KiB
    const smallResult = { ok: true, text: 'short' }
    const bigResult = { ok: true, content: bigText, count: 4000 }
    expect(Buffer.byteLength(JSON.stringify(bigResult), 'utf8')).toBeGreaterThan(
      STREAMED_RESPONSE_BYTES,
    )

    const t = await setupServer((method) => (method === 'big.read' ? bigResult : smallResult))
    const device = await t.connect([RESPONSE_STREAM_FEATURE])

    // 1. 小回答走常规 response
    await device.send({ type: 'request', id: 1, method: 'small.read' })
    await expect
      .poll(() => device.messages.find((m) => (m as { id?: number }).id === 1))
      .toEqual({ type: 'response', id: 1, result: smallResult })

    // 2. 超过 64 KiB 的回答走 response.stream 控制头 + bytes 帧 + stream.end
    await device.send({ type: 'request', id: 2, method: 'big.read' })

    let header:
      { type: string; id: number; stream: number; size: number; encoding?: string } | undefined
    await expect
      .poll(() => {
        header = device.messages.find(
          (m) =>
            (m as { type?: string; id?: number }).type === 'response.stream' &&
            (m as { id?: number }).id === 2,
        ) as typeof header
        return header !== undefined
      })
      .toBe(true)

    expect(header!.encoding).toBe('deflate')
    expect(header!.size).toBeLessThan(Buffer.byteLength(JSON.stringify(bigResult), 'utf8'))

    const total = await device.download(header!.stream)
    expect(total.length).toBe(header!.size)
    const decoded = JSON.parse(inflateRawSync(total).toString('utf8'))
    expect(decoded).toEqual(bigResult)
  })

  it('sends half a character in a streamed answer as U+FFFD', async () => {
    const sessions = Array.from({ length: 800 }, (_, i) => ({
      id: `session-${i}`,
      summary: `${'a'.repeat(139)}\ud83e`,
      typed: '\\ud83c',
    }))
    const t = await setupServer(() => sessions)
    const device = await t.connect([RESPONSE_STREAM_FEATURE])
    await device.send({ type: 'request', id: 1, method: 'sessions.list' })
    type Header = { type?: string; stream: number }
    const header = (): Header | undefined =>
      (device.messages as Header[]).find((m) => m.type === 'response.stream')
    await expect.poll(header).toBeDefined()
    const text = inflateRawSync(await device.download(header()!.stream)).toString('utf8')
    expect(JSON.parse(text)).toEqual(
      sessions.map((session) => ({ ...session, summary: `${'a'.repeat(139)}\ufffd` })),
    )
  })

  it('未声明 response-stream 的旧客户端仍收到常规单条 response，完全向后兼容', async () => {
    const bigResult = { content: 'legacy-client-line\n'.repeat(5000) }
    const t = await setupServer(() => bigResult)
    const legacy = await t.connect([])

    await legacy.send({ type: 'request', id: 1, method: 'big.read' })
    await expect
      .poll(() => legacy.messages.find((m) => (m as { id?: number }).id === 1))
      .toEqual({ type: 'response', id: 1, result: bigResult })
    expect(legacy.messages.some((m) => (m as { type?: string }).type === 'response.stream')).toBe(
      false,
    )
  })

  it('LinkRequests 正确接收、解压并还原压缩和未压缩的 response.stream，并在流损坏或取消时返回错误', () => {
    const delivered: unknown[] = []
    const sent: unknown[] = []
    let nextStream = 1
    const links = new LinkRequests({
      toMain: (msg) => delivered.push(msg),
      nextStream: () => {
        const s = nextStream
        nextStream += 2
        return s
      },
      log: () => {},
    })
    const wire: RequestWire = {
      send: (value) => sent.push(value),
      sendBytes: async () => {},
      buffered: () => 0,
      drained: async () => {},
      bytes: true,
    }
    links.attach(wire, 0)

    // 1. raw deflate 压缩流分片重组
    links.request({ type: 'request', id: 10, method: 'sessions.open', params: {} })
    const wireId1 = (sent.at(-1) as { id: number }).id
    const expected1 = { ok: true, payload: 'hello-stream-'.repeat(2000) }
    const deflated = deflateRawSync(Buffer.from(JSON.stringify(expected1), 'utf8'))
    links.received({
      type: 'response.stream',
      id: wireId1,
      stream: 2,
      size: deflated.length,
      encoding: 'deflate',
    })
    links.bytes(2, deflated.subarray(0, 20))
    links.bytes(2, deflated.subarray(20))
    links.received({ type: 'stream.end', stream: 2 })
    expect(delivered.at(-1)).toEqual({ type: 'response', id: 10, result: expected1 })

    // 2. 未压缩 UTF-8 JSON 流
    links.request({ type: 'request', id: 11, method: 'files.read', params: {} })
    const wireId2 = (sent.at(-1) as { id: number }).id
    const expected2 = { raw: 'plain-utf8-text' }
    const raw = Buffer.from(JSON.stringify(expected2), 'utf8')
    links.received({ type: 'response.stream', id: wireId2, stream: 4, size: raw.length })
    links.bytes(4, raw)
    links.received({ type: 'stream.end', stream: 4 })
    expect(delivered.at(-1)).toEqual({ type: 'response', id: 11, result: expected2 })

    // 3. 流被对端取消时透传 error，不挂起调用方
    links.request({ type: 'request', id: 12, method: 'files.read', params: {} })
    const wireId3 = (sent.at(-1) as { id: number }).id
    links.received({
      type: 'response.stream',
      id: wireId3,
      stream: 6,
      size: 100,
      encoding: 'deflate',
    })
    links.received({
      type: 'stream.cancel',
      stream: 6,
      error: { code: 'internal', message: 'cancelled' },
    })
    expect(delivered.at(-1)).toEqual({
      type: 'error',
      id: 12,
      error: { code: 'internal', message: 'cancelled' },
    })
  })

  it('has the host stop an answer given up, wherever it is on its way', () => {
    const delivered: unknown[] = []
    const sent: { type: string; id: number }[] = []
    const links = new LinkRequests({
      toMain: (message) => {
        if ((message as { type: string }).type !== 'progress') delivered.push(message)
      },
      nextStream: () => 1,
      log: () => {},
    })
    const wire: RequestWire = {
      send: (value) => sent.push(value as { type: string; id: number }),
      sendBytes: async () => {},
      buffered: () => 0,
      drained: async () => {},
      bytes: true,
    }
    const ask = (id: number): void =>
      links.request({ type: 'request', id, method: 'sessions.snapshot', params: {} })

    // Not sent yet: it never goes.
    ask(1)
    links.cancel(1)
    links.attach(wire, 0)
    expect(sent).toEqual([])

    // Halfway: the host is told, and what still comes is dropped.
    ask(2)
    links.received({ type: 'response.stream', id: sent.at(-1)!.id, stream: 2, size: 100 })
    links.bytes(2, Buffer.alloc(40))
    links.cancel(2)
    expect(sent.at(-1)).toEqual({ type: 'stream.cancel', stream: 2 })
    links.bytes(2, Buffer.alloc(40))

    // Before the answer began: the host is told once it names the stream.
    ask(3)
    const { id } = sent.at(-1)!
    links.cancel(3)
    expect(sent.at(-1)!.type).toBe('request')
    links.received({ type: 'response.stream', id, stream: 4, size: 100 })
    expect(sent.at(-1)).toEqual({ type: 'stream.cancel', stream: 4 })

    // An older host answers in one message, which is dropped.
    ask(4)
    const whole = sent.at(-1)!.id
    links.cancel(4)
    links.received({ type: 'response', id: whole, result: {} })
    expect(delivered).toEqual([])

    ask(5)
    links.received({ type: 'response', id: sent.at(-1)!.id, result: { ok: true } })
    expect(delivered).toEqual([{ type: 'response', id: 5, result: { ok: true } }])
  })

  it('says once a second that the parts of an answer keep coming (#1104)', async () => {
    vi.useFakeTimers()
    try {
      const delivered: unknown[] = []
      const links = new LinkRequests({
        toMain: (message) => delivered.push(message),
        nextStream: () => 1,
        log: () => {},
      })
      let asked = 0
      links.attach(
        {
          send: (value) => (asked = (value as { id: number }).id),
          sendBytes: async () => {},
          buffered: () => 0,
          drained: async () => {},
          bytes: true,
        },
        0,
      )
      const raw = Buffer.from(JSON.stringify('x'.repeat(98)), 'utf8')
      const answer = (stream: number) => {
        links.received({ type: 'response.stream', id: asked, stream, size: raw.length })
        for (let part = 0; part < 10; part++) {
          vi.advanceTimersByTime(250)
          links.bytes(stream, raw.subarray(part * 10, (part + 1) * 10))
        }
        links.received({ type: 'stream.end', stream })
      }

      links.request({ type: 'request', id: 10, method: 'sessions.snapshot', params: {} })
      answer(2)
      expect(delivered).toEqual([
        ...Array.from({ length: 3 }, () => ({ type: 'progress', id: 10 })),
        { type: 'response', id: 10, result: 'x'.repeat(98) },
      ])

      // The link's own requests are no one else's to follow.
      delivered.length = 0
      const own = links.call('host.name', {})
      answer(4)
      await expect(own).resolves.toMatchObject({ type: 'response', result: 'x'.repeat(98) })
      expect(delivered).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('conditional list responses', () => {
  it('checks the current result before reusing it across connections', async () => {
    let result = [{ text: 'first' }]
    const t = await setupServer(() => result)
    const device = await t.connect()
    const welcome = await device.first
    expect(welcome).toMatchObject({
      features: expect.arrayContaining(['list-etag']),
      listEpoch: expect.any(String),
    })
    const request = { type: 'request', method: 'routines.list', params: {} }
    await device.send({ ...request, id: 1 })
    await expect.poll(() => device.messages).toContainEqual({ type: 'response', id: 1, result })
    await device.send({ ...request, id: 2, ifNoneMatch: '' })
    type Answer = { id: number; etag: string }
    const first = (): Answer | undefined => (device.messages as Answer[]).find((m) => m.id === 2)
    await expect
      .poll(first)
      .toMatchObject({ etag: expect.stringMatching(/^[a-f0-9]{64}$/), result })
    const ifNoneMatch = first()!.etag
    device.close()
    const next = await t.connect([RESPONSE_STREAM_FEATURE])
    expect(await next.first).toHaveProperty(
      'listEpoch',
      (welcome as { listEpoch: string }).listEpoch,
    )
    await next.send({ ...request, id: 3, ifNoneMatch })
    await expect
      .poll(() => next.messages)
      .toContainEqual({
        type: 'response',
        id: 3,
        notModified: true,
        etag: ifNoneMatch,
      })
    await next.send({ ...request, method: 'sessions.list', id: 4, ifNoneMatch })
    await expect.poll(() => next.messages).toContainEqual({ type: 'response', id: 4, result })
    result = [{ text: 'changed'.repeat(12_000) }]
    await next.send({ ...request, id: 5, ifNoneMatch })
    const header = () => (next.messages as (Answer & { stream: number })[]).find((m) => m.id === 5)
    await expect.poll(header).toMatchObject({ type: 'response.stream', etag: expect.any(String) })
    expect(header()!.etag).not.toBe(ifNoneMatch)
    expect(JSON.parse(inflateRawSync(await next.download(header()!.stream)).toString())).toEqual(
      result,
    )
    await next.send({ ...request, id: 6, ifNoneMatch: header()!.etag })
    await expect
      .poll(() => next.messages)
      .toContainEqual({
        type: 'response',
        id: 6,
        notModified: true,
        etag: header()!.etag,
      })
  })
})
