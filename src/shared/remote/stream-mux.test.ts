import { encodeRemoteDesktopAudioPacket } from '../remote-desktop-audio'
import {
  encodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_ID,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
} from '../remote-desktop'
import { CLIP_WINDOW, ClipTransfer, clipFrame } from '../remote-desktop-clip'
import { writeClipFrame } from '../remote-desktop-clip-lane'
import { PictureWrites } from '../../remote-host/rd-picture-writes'
// Data Lane 线缆消息严格校验器与 StreamMux 单流信用流控多路复用器单元测试。

import { describe, expect, it, vi } from 'vitest'
import { BYTES_PER_FRAME, STREAM_READ_BYTES } from './channel'
import {
  DEFAULT_STREAM_WINDOW_BYTES,
  MAX_LANE_META_BYTES,
  MAX_STREAM_WINDOW_BYTES,
  describeInvalidDataLaneMessage,
  formatInvalidDataLaneMessage,
  parseDataLaneMessage,
  parseLaneAck,
  parseLaneCredit,
  parseLaneOpen,
  parseLaneTarget,
  type DataLaneControlMessage,
  type InvalidDataLaneMessageInfo,
  type LaneTarget,
} from './data-lane'
import {
  StreamMux,
  TokenBucketRateLimiter,
  type MuxIncomingRequest,
  type MuxStream,
  type StreamMuxTransport,
  type StreamRateLimiter,
} from './stream-mux'

interface WireRecord {
  from: 'initiator' | 'responder'
  kind: 'json' | 'bytes'
  message?: DataLaneControlMessage
  stream?: number
  length?: number
}

/** 构造一对经异步微任务互联的 StreamMux 端点，并记录所有传输帧。 */
function createLinkedMuxes(
  options: {
    initiatorOnIncoming?: (request: MuxIncomingRequest) => void | Promise<void>
    responderOnIncoming?: (request: MuxIncomingRequest) => void | Promise<void>
    initiatorWindow?: number
    responderWindow?: number
    creditThreshold?: number
    maxStreams?: number
    maxFrameBytes?: number
    initiatorRateLimiter?: StreamRateLimiter
    responderRateLimiter?: TokenBucketRateLimiter
  } = {},
) {
  const wire: WireRecord[] = []
  const invalidInitiator: unknown[] = []
  const invalidResponder: unknown[] = []
  const invalidInitiatorInfo: InvalidDataLaneMessageInfo[] = []
  const invalidResponderInfo: InvalidDataLaneMessageInfo[] = []
  const peer: { initiator?: StreamMux; responder?: StreamMux } = {}

  const deliver = (fn: () => void): void => {
    queueMicrotask(fn)
  }

  const initiatorTransport: StreamMuxTransport = {
    sendJson: async (message) => {
      wire.push({ from: 'initiator', kind: 'json', message })
      deliver(() => peer.responder?.handleJson(structuredClone(message)))
    },
    sendBytes: async (stream, data) => {
      const copy = data.slice()
      wire.push({ from: 'initiator', kind: 'bytes', stream, length: copy.length })
      deliver(() => peer.responder?.handleBytes(stream, copy))
    },
  }

  const responderTransport: StreamMuxTransport = {
    sendJson: async (message) => {
      wire.push({ from: 'responder', kind: 'json', message })
      deliver(() => peer.initiator?.handleJson(structuredClone(message)))
    },
    sendBytes: async (stream, data) => {
      const copy = data.slice()
      wire.push({ from: 'responder', kind: 'bytes', stream, length: copy.length })
      deliver(() => peer.initiator?.handleBytes(stream, copy))
    },
  }

  const initiator = new StreamMux({
    role: 'initiator',
    transport: initiatorTransport,
    onIncoming: options.initiatorOnIncoming,
    onInvalidMessage: (v, info) => {
      invalidInitiator.push(v)
      invalidInitiatorInfo.push(info)
    },
    defaultWindowBytes: options.initiatorWindow ?? DEFAULT_STREAM_WINDOW_BYTES,
    creditThreshold: options.creditThreshold,
    maxStreams: options.maxStreams,
    maxFrameBytes: options.maxFrameBytes,
    rateLimiter: options.initiatorRateLimiter,
  })

  const responder = new StreamMux({
    role: 'responder',
    transport: responderTransport,
    onIncoming: options.responderOnIncoming,
    onInvalidMessage: (v, info) => {
      invalidResponder.push(v)
      invalidResponderInfo.push(info)
    },
    defaultWindowBytes: options.responderWindow ?? DEFAULT_STREAM_WINDOW_BYTES,
    creditThreshold: options.creditThreshold,
    maxStreams: options.maxStreams,
    maxFrameBytes: options.maxFrameBytes,
    rateLimiter: options.responderRateLimiter,
  })
  peer.initiator = initiator
  peer.responder = responder

  return {
    initiator,
    responder,
    wire,
    invalidInitiator,
    invalidResponder,
    invalidInitiatorInfo,
    invalidResponderInfo,
  }
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of chunks) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function fillPattern(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = (i * 31 + seed) & 0xff
  return out
}

describe('Data Lane 线缆消息严格校验器', () => {
  it('合法解析 core 与 plugin 目标，拒绝路径穿越、非法字符与未知服务', () => {
    expect(parseLaneTarget({ kind: 'core', service: 'forward' })).toEqual({
      kind: 'core',
      service: 'forward',
    })
    expect(parseLaneTarget({ kind: 'core', service: 'inbox' })).toEqual({
      kind: 'core',
      service: 'inbox',
    })
    expect(parseLaneTarget({ kind: 'core', service: 'ports' })).toEqual({
      kind: 'core',
      service: 'ports',
    })
    expect(parseLaneTarget({ kind: 'core', service: 'sync' })).toEqual({
      kind: 'core',
      service: 'sync',
    })
    expect(parseLaneTarget({ kind: 'core', service: 'file-transfer' })).toEqual({
      kind: 'core',
      service: 'file-transfer',
    })
    expect(parseLaneTarget({ kind: 'plugin', pluginId: 'dev-tunnel', channel: 'v1/tcp' })).toEqual({
      kind: 'plugin',
      pluginId: 'dev-tunnel',
      channel: 'v1/tcp',
    })

    // 拒绝非法目标
    expect(parseLaneTarget({ kind: 'core', service: 'shell' })).toBeNull()
    expect(parseLaneTarget({ kind: 'plugin', pluginId: '../escape', channel: 'ok' })).toBeNull()
    expect(parseLaneTarget({ kind: 'plugin', pluginId: 'UpperCase', channel: 'ok' })).toBeNull()
    expect(parseLaneTarget({ kind: 'plugin', pluginId: 'a:b', channel: 'ok' })).toBeNull()
    expect(parseLaneTarget({ kind: 'plugin', pluginId: 'ok', channel: 'a/../b' })).toBeNull()
    expect(parseLaneTarget({ kind: 'plugin', pluginId: 'ok', channel: 'bad/' })).toBeNull()
    expect(parseLaneTarget({ kind: 'unknown' })).toBeNull()
  })

  it('严格校验 lane.open、lane.ack、lane.credit 的窗口边界与元数据大小', () => {
    expect(
      parseLaneOpen({
        type: 'lane.open',
        stream: 1,
        target: { kind: 'core', service: 'sync' },
        initWindow: DEFAULT_STREAM_WINDOW_BYTES,
        meta: { host: '127.0.0.1', port: 3000 },
      }),
    ).toEqual({
      type: 'lane.open',
      stream: 1,
      target: { kind: 'core', service: 'sync' },
      initWindow: DEFAULT_STREAM_WINDOW_BYTES,
      meta: { host: '127.0.0.1', port: 3000 },
    })

    // 非法流 ID / 非法窗口 / 超大 meta 均被拒绝
    expect(
      parseLaneOpen({
        type: 'lane.open',
        stream: 0,
        target: { kind: 'core', service: 'sync' },
        initWindow: 1024,
      }),
    ).toBeNull()
    expect(
      parseLaneOpen({
        type: 'lane.open',
        stream: 1,
        target: { kind: 'core', service: 'sync' },
        initWindow: 0,
      }),
    ).toBeNull()
    expect(
      parseLaneOpen({
        type: 'lane.open',
        stream: 1,
        target: { kind: 'core', service: 'sync' },
        initWindow: MAX_STREAM_WINDOW_BYTES + 1,
      }),
    ).toBeNull()
    expect(
      parseLaneOpen({
        type: 'lane.open',
        stream: 1,
        target: { kind: 'core', service: 'sync' },
        initWindow: 1024,
        meta: { huge: 'x'.repeat(MAX_LANE_META_BYTES + 10) },
      }),
    ).toBeNull()

    // lane.ack 校验
    expect(parseLaneAck({ type: 'lane.ack', stream: 1, ok: true, initWindow: 4096 })).toEqual({
      type: 'lane.ack',
      stream: 1,
      ok: true,
      initWindow: 4096,
    })
    expect(parseLaneAck({ type: 'lane.ack', stream: 1, ok: true })).toBeNull()
    expect(
      parseLaneAck({
        type: 'lane.ack',
        stream: 1,
        ok: false,
        error: { code: 'forbidden', message: 'denied' },
      }),
    ).toEqual({
      type: 'lane.ack',
      stream: 1,
      ok: false,
      error: { code: 'forbidden', message: 'denied' },
    })
    expect(
      parseLaneAck({
        type: 'lane.ack',
        stream: 1,
        ok: false,
        error: { code: 'unsupported', message: 'Unsupported data lane service "future-svc".' },
      }),
    ).toEqual({
      type: 'lane.ack',
      stream: 1,
      ok: false,
      error: { code: 'unsupported', message: 'Unsupported data lane service "future-svc".' },
    })
    expect(
      parseLaneAck({
        type: 'lane.ack',
        stream: 1,
        ok: false,
        error: { code: 'fake_code', message: 'denied' },
      }),
    ).toBeNull()

    // lane.credit 校验
    expect(parseLaneCredit({ type: 'lane.credit', stream: 3, addBytes: 8192 })).toEqual({
      type: 'lane.credit',
      stream: 3,
      addBytes: 8192,
    })
    expect(parseLaneCredit({ type: 'lane.credit', stream: 3, addBytes: -1 })).toBeNull()
    expect(
      parseLaneCredit({ type: 'lane.credit', stream: 3, addBytes: MAX_STREAM_WINDOW_BYTES + 1 }),
    ).toBeNull()

    // 未知消息类型被拒绝
    expect(parseDataLaneMessage({ type: 'lane.unknown', stream: 1 })).toBeNull()
  })

  it('为解析失败的消息生成严格脱敏的诊断摘要，绝不泄露路径或业务载荷', () => {
    const unsupportedCore = describeInvalidDataLaneMessage({
      type: 'lane.open',
      stream: 1,
      target: { kind: 'core', service: 'future-transfer' },
      initWindow: DEFAULT_STREAM_WINDOW_BYTES,
      meta: { op: 'pull-file', path: '/Users/alice/.ssh/id_rsa', secret: 'top-secret' },
    })
    expect(unsupportedCore).toEqual({
      type: 'lane.open',
      targetKind: 'core',
      service: 'future-transfer',
      reason: 'unsupported_core_service',
    })
    const formattedCore = formatInvalidDataLaneMessage({ ...unsupportedCore, repliedAck: true })
    expect(formattedCore).toBe(
      'type=lane.open target=core service=future-transfer reason=unsupported_core_service ack=unsupported',
    )
    expect(formattedCore).not.toContain('/Users/alice')
    expect(formattedCore).not.toContain('top-secret')

    // 含路径、换行或超长字符的异常字段统一脱敏为 <redacted>
    const unsafeService = describeInvalidDataLaneMessage({
      type: 'lane.open',
      stream: 1,
      target: { kind: 'core', service: '/Users/alice/secret.key' },
      initWindow: 1024,
    })
    expect(unsafeService).toEqual({
      type: 'lane.open',
      targetKind: 'core',
      service: '<redacted>',
      reason: 'unsupported_core_service',
    })

    const unsafeType = describeInvalidDataLaneMessage({
      type: '../secret\nforged-log',
      stream: 1,
    })
    expect(unsafeType).toEqual({
      type: '<redacted>',
      reason: 'unknown_type',
    })
    expect(formatInvalidDataLaneMessage(unsafeType)).toBe('type=<redacted> reason=unknown_type')

    const badMeta = describeInvalidDataLaneMessage({
      type: 'lane.open',
      stream: 1,
      target: { kind: 'core', service: 'file-transfer' },
      initWindow: 1024,
      meta: { path: '/Users/alice/private.pem', huge: 'x'.repeat(MAX_LANE_META_BYTES + 16) },
    })
    expect(badMeta).toEqual({
      type: 'lane.open',
      targetKind: 'core',
      service: 'file-transfer',
      reason: 'invalid_meta',
    })
    expect(formatInvalidDataLaneMessage(badMeta)).not.toContain('private.pem')

    const badPlugin = describeInvalidDataLaneMessage({
      type: 'lane.open',
      stream: 1,
      target: { kind: 'plugin', pluginId: '../escape', channel: '/Users/alice/file.txt' },
      initWindow: 1024,
    })
    expect(badPlugin).toEqual({
      type: 'lane.open',
      targetKind: 'plugin',
      reason: 'invalid_plugin_target',
    })
    expect(formatInvalidDataLaneMessage(badPlugin)).not.toContain('escape')
    expect(formatInvalidDataLaneMessage(badPlugin)).not.toContain('file.txt')

    expect(describeInvalidDataLaneMessage(null)).toEqual({ reason: 'not_object' })
    expect(describeInvalidDataLaneMessage({})).toEqual({ reason: 'missing_type' })
    expect(
      describeInvalidDataLaneMessage({
        type: 'stream.cancel',
        stream: 1,
        error: { code: 'bad_code', message: '/Users/alice/secret' },
      }),
    ).toEqual({ type: 'stream.cancel', reason: 'invalid_error' })
  })
})

describe('StreamMux 单流信用流控与多路复用', () => {
  it('发起端分配奇数流 ID、响应端分配偶数流 ID，且单帧严格不超 BYTES_PER_FRAME', async () => {
    const serverStreams: MuxStream[] = []
    const clientIncoming: MuxStream[] = []
    const { initiator, responder, wire } = createLinkedMuxes({
      responderOnIncoming: (req) => {
        const s = req.accept()
        serverStreams.push(s)
        s.onData((chunk) => s.consume(chunk.length))
      },
      initiatorOnIncoming: (req) => {
        const s = req.accept()
        clientIncoming.push(s)
      },
    })

    const s1 = await initiator.openStream({ kind: 'core', service: 'sync' })
    const s3 = await initiator.openStream({ kind: 'plugin', pluginId: 'drop', channel: 'bulk' })
    const s2 = await responder.openStream({ kind: 'core', service: 'inbox' })

    expect(s1.id).toBe(1)
    expect(s3.id).toBe(3)
    expect(s2.id).toBe(2)
    expect(serverStreams.map((s) => s.id)).toEqual([1, 3])
    expect(clientIncoming.map((s) => s.id)).toEqual([2])

    // 写入超过单个 BYTES_PER_FRAME 的大块载荷，验证自动切片不超 64 KiB 帧上限
    const large = fillPattern(BYTES_PER_FRAME * 2 + 123, 7)
    const received: Uint8Array[] = []
    serverStreams[0]!.onData((chunk) => received.push(chunk))
    await s1.write(large)
    await s1.end()
    await serverStreams[0]!.end()

    expect(concatBytes(received)).toEqual(large)
    const byteFrames = wire.filter((r) => r.kind === 'bytes' && r.stream === 1)
    expect(byteFrames.length).toBeGreaterThanOrEqual(3)
    for (const frame of byteFrames) {
      expect(frame.length).toBeLessThanOrEqual(BYTES_PER_FRAME)
    }
  })

  it('单流信用耗尽时仅暂停该慢流，绝不阻塞同连接上其他并发流，并按 25% 阈值批量补发信用', async () => {
    const serverById = new Map<number, MuxStream>()
    const { initiator, wire } = createLinkedMuxes({
      responderWindow: 4096,
      creditThreshold: 0.25,
      maxFrameBytes: 1024,
      responderOnIncoming: (req) => {
        const s = req.accept()
        serverById.set(s.id, s)
      },
    })

    const slowClient = await initiator.openStream({ kind: 'core', service: 'inbox' })
    const fastClient = await initiator.openStream({ kind: 'core', service: 'forward' })
    const slowServer = serverById.get(slowClient.id)!
    const fastServer = serverById.get(fastClient.id)!

    // 快流：收到即消费并原样回写
    const fastReceived: Uint8Array[] = []
    fastServer.onData((chunk) => {
      fastReceived.push(chunk)
      fastServer.consume(chunk.length)
    })

    // 慢流：只缓存，先不调用 consume，使对端 4096 字节信用彻底耗尽
    const slowReceived: Uint8Array[] = []
    slowServer.onData((chunk) => {
      slowReceived.push(chunk)
    })

    let slowWriteDone = false
    const slowPayload = fillPattern(8192, 11)
    const slowWritePromise = slowClient.write(slowPayload).then(() => {
      slowWriteDone = true
    })

    // 等待慢流用光初始 4096 信用并阻塞
    await vi.waitFor(() => {
      expect(concatBytes(slowReceived).length).toBe(4096)
    })
    expect(slowClient.sendCredit).toBe(0)
    expect(slowWriteDone).toBe(false)

    // 此时慢流处于完全背压状态，同连接上的快流依然能够顺畅写入 16 KiB（跨 4 个窗口周期）！
    const fastPayload = fillPattern(16 * 1024, 29)
    await fastClient.write(fastPayload)
    await vi.waitFor(() => {
      expect(concatBytes(fastReceived).length).toBe(fastPayload.length)
    })
    expect(concatBytes(fastReceived)).toEqual(fastPayload)
    // 验证快流按 >= 25% 窗口（1024 B）批量补发了 lane.credit
    const fastCredits = wire.filter(
      (r) =>
        r.kind === 'json' &&
        r.message?.type === 'lane.credit' &&
        r.message.stream === fastClient.id,
    )
    expect(fastCredits.length).toBeGreaterThan(0)
    for (const record of fastCredits) {
      const credit = record.message as { addBytes: number }
      expect(credit.addBytes).toBeGreaterThanOrEqual(1024)
    }

    // 慢流在未消费前仍保持挂起
    expect(slowWriteDone).toBe(false)

    // 慢流消费 512 字节（< 25% = 1024），不应提前发零碎 lane.credit
    slowServer.consume(512)
    await new Promise((r) => setTimeout(r, 10))
    const slowCreditsBeforeThreshold = wire.filter(
      (r) =>
        r.kind === 'json' &&
        r.message?.type === 'lane.credit' &&
        r.message.stream === slowClient.id,
    )
    expect(slowCreditsBeforeThreshold.length).toBe(0)

    // 再消费剩余 3584 字节，触发批量 lane.credit（4096 B），解除慢流背压完成发送！
    slowServer.consume(3584)
    await slowWritePromise
    expect(slowWriteDone).toBe(true)
    await vi.waitFor(() => {
      expect(concatBytes(slowReceived).length).toBe(8192)
    })
    expect(concatBytes(slowReceived)).toEqual(slowPayload)

    // 显式调用 grantCredit 立刻扩窗/刷新信用
    const creditBeforeGrant = slowClient.sendCredit
    slowServer.grantCredit(2048)
    await vi.waitFor(() => {
      expect(slowClient.sendCredit).toBe(creditBeforeGrant + 2048)
    })
  })

  it('widens a window to what is asked and no further than a peer accepts', async () => {
    let server!: MuxStream
    const { initiator } = createLinkedMuxes({
      responderWindow: 4096,
      responderOnIncoming: (req) => {
        server = req.accept()
      },
    })
    const client = await initiator.openStream({ kind: 'core', service: 'file-transfer' })
    const received: Uint8Array[] = []
    server.onData((chunk) => received.push(chunk))
    const payload = fillPattern(10 * 1024, 7)
    const written = client.write(payload)
    await vi.waitFor(() => expect(concatBytes(received).length).toBe(4096))

    // What arrived and was not consumed stays counted, so the peer gets just the difference.
    server.widenWindow!(8192)
    await vi.waitFor(() => expect(concatBytes(received).length).toBe(8192))
    expect(server.receiveWindow).toBe(8192)
    expect(client.sendCredit).toBe(0)

    server.widenWindow!(1024)
    expect(server.receiveWindow).toBe(8192)

    server.widenWindow!(64 * MAX_STREAM_WINDOW_BYTES)
    await written
    await vi.waitFor(() => expect(concatBytes(received).length).toBe(payload.length))
    expect(client.sendCredit).toBe(MAX_STREAM_WINDOW_BYTES - payload.length)
    expect(server.receiveWindow).toBe(MAX_STREAM_WINDOW_BYTES)
    expect(client.closed).toBe(false)
    expect(concatBytes(received)).toEqual(payload)
  })

  it('支持 TCP 风格双向半关闭：一端 end 后另一端仍可继续发送直至双方均 end', async () => {
    let serverStream!: MuxStream
    const { initiator, responder } = createLinkedMuxes({
      responderOnIncoming: (req) => {
        serverStream = req.accept()
      },
    })

    const clientStream = await initiator.openStream({ kind: 'core', service: 'forward' })
    const serverGot: Uint8Array[] = []
    let serverSawEnd = false
    serverStream.onData((chunk) => {
      serverGot.push(chunk)
      serverStream.consume(chunk.length)
    })
    serverStream.onEnd(() => {
      serverSawEnd = true
    })

    const clientGot: Uint8Array[] = []
    let clientSawEnd = false
    let clientClosed = false
    clientStream.onData((chunk) => {
      clientGot.push(chunk)
      clientStream.consume(chunk.length)
    })
    clientStream.onEnd(() => {
      clientSawEnd = true
    })
    clientStream.onClose(() => {
      clientClosed = true
    })

    // 客户端发完请求后半关闭（localEnded = true，但流未完全关闭）
    await clientStream.write(new TextEncoder().encode('ping-req'))
    await clientStream.end()
    await vi.waitFor(() => expect(serverSawEnd).toBe(true))
    expect(clientStream.localEnded).toBe(true)
    expect(clientStream.closed).toBe(false)
    expect(serverStream.remoteEnded).toBe(true)
    expect(serverStream.closed).toBe(false)

    // 客户端半关闭后禁止再写入
    await expect(clientStream.write(new Uint8Array([1]))).rejects.toThrow()

    // 服务端在收到客户端 EOF 后依然可以正常回复大段数据，然后半关闭
    await serverStream.write(new TextEncoder().encode('pong-part-1:'))
    await serverStream.write(new TextEncoder().encode('pong-part-2'))
    await serverStream.end()

    await clientStream.done
    await serverStream.done
    expect(clientSawEnd).toBe(true)
    expect(clientClosed).toBe(true)
    expect(new TextDecoder().decode(concatBytes(serverGot))).toBe('ping-req')
    expect(new TextDecoder().decode(concatBytes(clientGot))).toBe('pong-part-1:pong-part-2')
    expect(initiator.activeCount).toBe(0)
    expect(responder.activeCount).toBe(0)
  })

  it('支持立即 cancel 并唤醒/拒绝挂起中的写操作，且彻底释放双端资源', async () => {
    let serverStream!: MuxStream
    const { initiator, responder } = createLinkedMuxes({
      responderWindow: 512,
      responderOnIncoming: (req) => {
        serverStream = req.accept()
      },
    })

    const clientStream = await initiator.openStream({ kind: 'core', service: 'inbox' })
    let serverCancelError: unknown = null
    serverStream.onClose((err) => {
      serverCancelError = err
    })

    // 写入超出窗口的数据使其挂起在背压状态
    const pendingWrite = clientStream.write(fillPattern(2048, 3))
    await vi.waitFor(() => expect(clientStream.sendCredit).toBe(0))

    // 取消流，挂起的写入应立即 reject，对端收到 cancel 原因且活跃流归零
    await clientStream.cancel({ code: 'forbidden', message: 'User aborted transfer' })
    await expect(pendingWrite).rejects.toThrow(/User aborted transfer/)
    await serverStream.done
    expect(serverCancelError).toEqual({ code: 'forbidden', message: 'User aborted transfer' })
    expect(initiator.activeCount).toBe(0)
    expect(responder.activeCount).toBe(0)
  })

  it('拒绝非法帧、超额字节、错误流 ID 奇偶性及超过并发上限的开流请求', async () => {
    const { initiator, responder, invalidResponder } = createLinkedMuxes({
      responderWindow: 256,
      maxStreams: 2,
      responderOnIncoming: (req) => {
        if (req.target.kind === 'plugin' && req.target.pluginId === 'denied') {
          req.reject({ code: 'forbidden', message: 'Plugin denied' })
          return
        }
        req.accept()
      },
    })

    // 畸形 JSON 触发 invalid 回调并返回 false
    expect(responder.handleJson({ type: 'lane.open', stream: -1 })).toBe(false)
    expect(invalidResponder.length).toBe(1)

    // 被处理器拒绝的流会收到带错误码的 reject
    await expect(
      initiator.openStream({ kind: 'plugin', pluginId: 'denied', channel: 'c' }),
    ).rejects.toMatchObject({ code: 'forbidden' })

    // 超过并发流上限（maxStreams = 2）时第 3 条流被拒绝
    const s1 = await initiator.openStream({ kind: 'core', service: 'sync' })
    const s2 = await initiator.openStream({ kind: 'core', service: 'sync' })
    await expect(initiator.openStream({ kind: 'core', service: 'sync' })).rejects.toMatchObject({
      code: 'busy',
    })

    // 模拟恶意对端无视窗口超发字节，接收端自动 cancel 违规流，不影响其他健康流 s2
    let s1ClosedErr: unknown = null
    s1.onClose((err) => {
      s1ClosedErr = err
    })
    responder.handleBytes(s1.id, new Uint8Array(512))
    await s1.done
    expect(s1ClosedErr).toMatchObject({ code: 'invalid_params' })
    expect(s2.closed).toBe(false)

    // 响应端收到偶数 ID（本应只接受发起端奇数 ID）时拒绝
    expect(
      responder.handleJson({
        type: 'lane.open',
        stream: 2,
        target: { kind: 'core', service: 'sync' },
        initWindow: 256,
      }),
    ).toBe(true)
    expect(responder.getStream(2)).toBeUndefined()

    await s2.cancel()
    expect(initiator.activeCount).toBe(0)
    expect(responder.activeCount).toBe(0)
  })

  it('通过可选 TokenBucketRateLimiter 在回落路径上温和限制发送速率', async () => {
    vi.useFakeTimers()
    try {
      const rateLimiter = new TokenBucketRateLimiter({
        bytesPerSecond: 100 * 1024, // 100 KiB/s
        burstBytes: 64 * 1024,
        now: () => Date.now(),
      })
      const received: Uint8Array[] = []
      const { initiator } = createLinkedMuxes({
        initiatorRateLimiter: rateLimiter,
        maxFrameBytes: 32 * 1024,
        responderOnIncoming: (req) => {
          const s = req.accept()
          s.onData((chunk) => {
            received.push(chunk)
            s.consume(chunk.length)
          })
        },
      })

      const stream = await initiator.openStream({ kind: 'core', service: 'inbox' })
      let finished = false
      // 写入 160 KiB：突发 64 KiB 立即发出，剩余 96 KiB 需要 ~960 ms
      const writePromise = stream.write(fillPattern(160 * 1024, 5)).then(() => {
        finished = true
      })

      await vi.advanceTimersByTimeAsync(200)
      expect(finished).toBe(false)

      await vi.advanceTimersByTimeAsync(1200)
      await writePromise
      expect(finished).toBe(true)
      expect(concatBytes(received).length).toBe(160 * 1024)
      rateLimiter.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends what a limiter allows at a time, and tells it whose bytes they are', async () => {
    const asked: [number, LaneTarget | undefined][] = []
    const { initiator, wire } = createLinkedMuxes({
      initiatorRateLimiter: {
        acquire: async (bytes, _signal, target) => {
          asked.push([bytes, target])
          return Math.min(bytes, 1_000)
        },
      },
      responderOnIncoming: (request) => void request.accept(),
    })
    const target: LaneTarget = { kind: 'core', service: 'file-transfer' }
    const stream = await initiator.openStream(target)
    await stream.write(fillPattern(2_500, 5))
    expect(wire.flatMap((sent) => (sent.kind === 'bytes' ? [sent.length] : []))).toEqual([
      1_000, 1_000, 500,
    ])
    expect(asked).toEqual([
      [2_500, target],
      [1_500, target],
      [500, target],
    ])
  })

  it('跨版本不支持的 lane.open 携带合法非重复 stream ID 时立即回发 unsupported lane.ack 实现快失败', async () => {
    vi.useFakeTimers()
    try {
      const responderWire: DataLaneControlMessage[] = []
      const invalidResponderInfo: InvalidDataLaneMessageInfo[] = []
      const peer: { initiator?: StreamMux; responder?: StreamMux } = {}

      const initiator = new StreamMux({
        role: 'initiator',
        transport: {
          sendJson: async (message) => {
            // 模拟新版客户端发出旧主机尚不认识的新增 core service
            const wireMsg =
              message.type === 'lane.open'
                ? {
                    ...message,
                    target: { kind: 'core', service: 'future-transfer' },
                    meta: { path: '/Users/alice/secret/project.zip' },
                  }
                : message
            queueMicrotask(() => peer.responder?.handleJson(wireMsg))
          },
          sendBytes: async () => {},
        },
      })

      const responder = new StreamMux({
        role: 'responder',
        transport: {
          sendJson: async (message) => {
            responderWire.push(message)
            queueMicrotask(() => peer.initiator?.handleJson(structuredClone(message)))
          },
          sendBytes: async () => {},
        },
        onInvalidMessage: (_value, info) => {
          invalidResponderInfo.push(info)
        },
      })
      peer.initiator = initiator
      peer.responder = responder

      // 不推进 15 秒超时计时器，直接依赖立即回发的 lane.ack 毫秒级失败
      await expect(
        initiator.openStream({ kind: 'core', service: 'sync' }, { timeoutMs: 15_000 }),
      ).rejects.toMatchObject({
        name: 'PortRequestError',
        code: 'unsupported',
        message: expect.stringMatching(
          /Unsupported data lane service "future-transfer".*update Yuyu Code/i,
        ),
      })

      expect(responderWire).toEqual([
        {
          type: 'lane.ack',
          stream: 1,
          ok: false,
          error: {
            code: 'unsupported',
            message:
              'Unsupported data lane service "future-transfer". Please update Yuyu Code on both client and host.',
          },
        },
      ])
      expect(invalidResponderInfo).toEqual([
        {
          type: 'lane.open',
          targetKind: 'core',
          service: 'future-transfer',
          reason: 'unsupported_core_service',
          repliedAck: true,
        },
      ])
      expect(initiator.activeCount).toBe(0)
      expect(responder.activeCount).toBe(0)

      // 反向（响应端发给发起端的偶数流 ID）同样对称快失败，且含路径的非法服务名不泄露到 ACK
      const initiatorWire: DataLaneControlMessage[] = []
      const invalidInitiatorInfo: InvalidDataLaneMessageInfo[] = []
      const clientMux = new StreamMux({
        role: 'initiator',
        transport: {
          sendJson: async (message) => {
            initiatorWire.push(message)
          },
          sendBytes: async () => {},
        },
        onInvalidMessage: (_value, info) => {
          invalidInitiatorInfo.push(info)
        },
      })
      expect(
        clientMux.handleJson({
          type: 'lane.open',
          stream: 2,
          target: { kind: 'core', service: '/Users/alice/secret.key' },
          initWindow: 4096,
          meta: { path: '/Users/alice/private.pem' },
        }),
      ).toBe(false)
      expect(initiatorWire).toEqual([
        {
          type: 'lane.ack',
          stream: 2,
          ok: false,
          error: {
            code: 'unsupported',
            message:
              'Unsupported data lane service. Please update Yuyu Code on both client and host.',
          },
        },
      ])
      expect(JSON.stringify(initiatorWire)).not.toContain('/Users/alice')
      expect(invalidInitiatorInfo).toEqual([
        {
          type: 'lane.open',
          targetKind: 'core',
          service: '<redacted>',
          reason: 'unsupported_core_service',
          repliedAck: true,
        },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('畸形非 lane.open、非法/错向/重复 stream ID 的 lane.open 绝不乱发 ACK 且不影响健康流', async () => {
    const { initiator, responder, wire, invalidResponderInfo } = createLinkedMuxes({
      responderOnIncoming: (req) => {
        req.accept()
      },
    })

    // 先打开一条健康流（stream 1）用于测试重复 stream ID 防护
    const activeStream = await initiator.openStream({ kind: 'core', service: 'sync' })
    expect(activeStream.id).toBe(1)
    const acksBefore = wire.filter(
      (r) => r.from === 'responder' && r.message?.type === 'lane.ack',
    ).length
    invalidResponderInfo.length = 0

    // 1) 畸形非 lane.open（即使携带看似合法的奇数 stream ID）绝不回发 lane.ack
    expect(responder.handleJson({ type: 'lane.unknown', stream: 3 })).toBe(false)
    expect(responder.handleJson({ type: 'lane.ack', stream: 3, ok: true })).toBe(false)
    expect(responder.handleJson({ type: 'lane.credit', stream: 3, addBytes: -1 })).toBe(false)
    expect(responder.handleJson({ type: 'stream.end', stream: -1 })).toBe(false)
    expect(
      responder.handleJson({
        type: 'stream.cancel',
        stream: 3,
        error: { code: 'bogus', message: '/Users/alice/secret' },
      }),
    ).toBe(false)
    expect(responder.handleJson(null)).toBe(false)
    expect(responder.handleJson('malformed')).toBe(false)

    // 2) 非法 stream ID 的 lane.open 绝不回发 lane.ack
    expect(
      responder.handleJson({
        type: 'lane.open',
        stream: 0,
        target: { kind: 'core', service: 'future-svc' },
        initWindow: 4096,
      }),
    ).toBe(false)
    expect(
      responder.handleJson({
        type: 'lane.open',
        stream: -1,
        target: { kind: 'core', service: 'future-svc' },
        initWindow: 4096,
      }),
    ).toBe(false)

    // 3) 错向 stream ID（responder 收到偶数 ID 2）的无效 lane.open 绝不回发 lane.ack
    expect(
      responder.handleJson({
        type: 'lane.open',
        stream: 2,
        target: { kind: 'core', service: 'future-svc' },
        initWindow: 4096,
      }),
    ).toBe(false)

    // 4) 重复 stream ID（与当前活跃流 1 冲突）的无效 lane.open 绝不回发 lane.ack，也不影响活跃流
    expect(
      responder.handleJson({
        type: 'lane.open',
        stream: 1,
        target: { kind: 'core', service: 'future-svc' },
        initWindow: 4096,
      }),
    ).toBe(false)

    await Promise.resolve()
    const acksAfter = wire.filter(
      (r) => r.from === 'responder' && r.message?.type === 'lane.ack',
    ).length
    expect(acksAfter).toBe(acksBefore)
    expect(activeStream.closed).toBe(false)
    expect(invalidResponderInfo.every((info) => info.repliedAck !== true)).toBe(true)

    await activeStream.cancel()
    expect(initiator.activeCount).toBe(0)
    expect(responder.activeCount).toBe(0)
  })

  it('preserves pendingIncoming bytes across graceful bidirectional close until first onData drains them', async () => {
    let releaseClientEnd!: () => void
    let clientEndBlocked = false
    const peer: { initiator?: StreamMux; responder?: StreamMux } = {}

    const initiator = new StreamMux({
      role: 'initiator',
      transport: {
        sendJson: async (message) => {
          if (message.type === 'stream.end') {
            clientEndBlocked = true
            await new Promise<void>((resolve) => {
              releaseClientEnd = resolve
            })
          }
          queueMicrotask(() => peer.responder?.handleJson(structuredClone(message)))
        },
        sendBytes: async (stream, data) => {
          const copy = data.slice()
          queueMicrotask(() => peer.responder?.handleBytes(stream, copy))
        },
      },
    })

    let serverDone!: Promise<void>
    const responder = new StreamMux({
      role: 'responder',
      transport: {
        sendJson: async (message) => {
          queueMicrotask(() => peer.initiator?.handleJson(structuredClone(message)))
        },
        sendBytes: async (stream, data) => {
          const copy = data.slice()
          queueMicrotask(() => peer.initiator?.handleBytes(stream, copy))
        },
      },
      onIncoming: (req) => {
        const s = req.accept()
        serverDone = (async () => {
          await s.write(new TextEncoder().encode('[{"host":"127.0.0.1",'))
          await s.write(new TextEncoder().encode('"port":3000}]'))
          await s.end()
        })()
      },
    })
    peer.initiator = initiator
    peer.responder = responder

    const clientStream = await initiator.openStream({ kind: 'core', service: 'ports' })
    // Start local half-close before attaching onData, while delaying the outbound stream.end send.
    const endPromise = clientStream.end()
    await vi.waitFor(() => expect(clientEndBlocked).toBe(true))
    // Wait for server response frames + remote stream.end to arrive while local end() is pending.
    await serverDone
    await vi.waitFor(() => expect(clientStream.remoteEnded).toBe(true))

    releaseClientEnd()
    await endPromise
    await clientStream.done
    expect(clientStream.closed).toBe(true)
    expect(initiator.activeCount).toBe(0)
    await vi.waitFor(() => expect(responder.activeCount).toBe(0))

    // Attaching listeners after graceful close must still deliver all buffered incoming chunks.
    const received: Uint8Array[] = []
    let sawEnd = false
    let closeError: unknown = 'not-called'
    clientStream.onData((chunk) => received.push(chunk))
    clientStream.onEnd(() => {
      sawEnd = true
    })
    clientStream.onClose((err) => {
      closeError = err
    })

    expect(new TextDecoder().decode(concatBytes(received))).toBe(
      '[{"host":"127.0.0.1","port":3000}]',
    )
    expect(sawEnd).toBe(true)
    expect(closeError).toBeUndefined()

    // Subsequent onData listeners must not re-receive already drained chunks.
    const secondReceived: Uint8Array[] = []
    clientStream.onData((chunk) => secondReceived.push(chunk))
    expect(secondReceived).toEqual([])
  })

  it('discards pendingIncoming on cancel (even without error) and stops post-close flush if cancelled mid-drain', async () => {
    const serverStreams: MuxStream[] = []
    const { initiator, responder } = createLinkedMuxes({
      responderOnIncoming: (req) => {
        serverStreams.push(req.accept())
      },
    })

    // 1. Cancel without error must discard unread buffered chunks.
    const s1 = await initiator.openStream({ kind: 'core', service: 'ports' })
    await serverStreams[0]!.write(new TextEncoder().encode('discard-me'))
    await vi.waitFor(() => expect(s1.closed).toBe(false))
    await new Promise((r) => setTimeout(r, 10))
    await s1.cancel()

    const gotAfterCancel: Uint8Array[] = []
    s1.onData((chunk) => gotAfterCancel.push(chunk))
    expect(gotAfterCancel).toEqual([])

    // 2. Cancelling during post-close flush stops remaining buffered chunks.
    const s2 = await initiator.openStream({ kind: 'core', service: 'ports' })
    await serverStreams[1]!.write(new TextEncoder().encode('chunk-1'))
    await serverStreams[1]!.write(new TextEncoder().encode('chunk-2'))
    await serverStreams[1]!.end()
    await s2.end()
    await s2.done

    const gotBeforeStop: string[] = []
    s2.onData((chunk) => {
      gotBeforeStop.push(new TextDecoder().decode(chunk))
      void s2.cancel({ code: 'invalid_params', message: 'Too large' })
    })
    expect(gotBeforeStop).toEqual(['chunk-1'])
    expect(initiator.activeCount).toBe(0)
    await vi.waitFor(() => expect(responder.activeCount).toBe(0))
  })

  it('prevents unhandled rejections and orphan stream leaks during openStream sendJson races', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      // 1. Abort fires while sendJson(lane.open) is pending, then sendJson rejects.
      let rejectSend1!: (err: Error) => void
      const mux1 = new StreamMux({
        role: 'initiator',
        transport: {
          sendJson: (msg) => {
            if (msg.type === 'lane.open') {
              return new Promise<void>((_resolve, reject) => {
                rejectSend1 = reject
              })
            }
            return Promise.resolve()
          },
          sendBytes: async () => {},
        },
      })
      const ac1 = new AbortController()
      const open1 = mux1.openStream({ kind: 'core', service: 'ports' }, { signal: ac1.signal })
      ac1.abort(new Error('caller aborted'))
      await new Promise((r) => setTimeout(r, 10))
      rejectSend1(new Error('transport write failed'))
      await expect(open1).rejects.toThrow('transport write failed')
      await new Promise((r) => setTimeout(r, 10))
      expect(mux1.activeCount).toBe(0)

      // 2. StreamMux.close() runs while sendJson(lane.open) is pending, then sendJson rejects.
      let rejectSend2!: (err: Error) => void
      const mux2 = new StreamMux({
        role: 'initiator',
        transport: {
          sendJson: (msg) => {
            if (msg.type === 'lane.open') {
              return new Promise<void>((_resolve, reject) => {
                rejectSend2 = reject
              })
            }
            return Promise.resolve()
          },
          sendBytes: async () => {},
        },
      })
      const open2 = mux2.openStream({ kind: 'core', service: 'ports' })
      mux2.close({ code: 'unavailable', message: 'lane closed' })
      await new Promise((r) => setTimeout(r, 10))
      rejectSend2(new Error('socket closed'))
      await expect(open2).rejects.toThrow('socket closed')
      await new Promise((r) => setTimeout(r, 10))
      expect(mux2.activeCount).toBe(0)

      // 3. lane.ack { ok: false } arrives before sendJson(lane.open) resolves asynchronously.
      let resolveSend3!: () => void
      const mux3 = new StreamMux({
        role: 'initiator',
        transport: {
          sendJson: (msg) => {
            if (msg.type === 'lane.open') {
              return new Promise<void>((resolve) => {
                resolveSend3 = resolve
              })
            }
            return Promise.resolve()
          },
          sendBytes: async () => {},
        },
      })
      const open3 = mux3.openStream({ kind: 'core', service: 'ports' })
      mux3.handleJson({
        type: 'lane.ack',
        stream: 1,
        ok: false,
        error: { code: 'forbidden', message: 'denied' },
      })
      await new Promise((r) => setTimeout(r, 10))
      resolveSend3()
      await expect(open3).rejects.toMatchObject({ code: 'forbidden' })
      expect(mux3.activeCount).toBe(0)

      // 4. lane.ack { ok: true } arrives before sendJson(lane.open) rejects: orphan stream must be cancelled.
      let rejectSend4!: (err: Error) => void
      const sent4: DataLaneControlMessage[] = []
      const mux4 = new StreamMux({
        role: 'initiator',
        transport: {
          sendJson: (msg) => {
            sent4.push(msg)
            if (msg.type === 'lane.open') {
              return new Promise<void>((_resolve, reject) => {
                rejectSend4 = reject
              })
            }
            return Promise.resolve()
          },
          sendBytes: async () => {},
        },
      })
      const open4 = mux4.openStream({ kind: 'core', service: 'ports' })
      mux4.handleJson({
        type: 'lane.ack',
        stream: 1,
        ok: true,
        initWindow: DEFAULT_STREAM_WINDOW_BYTES,
      })
      const orphanRef = mux4.getStream(1)
      expect(orphanRef).toBeDefined()
      rejectSend4(new Error('late sendJson failure'))
      await expect(open4).rejects.toThrow('late sendJson failure')
      expect(orphanRef!.closed).toBe(true)
      expect(mux4.getStream(1)).toBeUndefined()
      expect(mux4.activeCount).toBe(0)
      expect(sent4.some((m) => m.type === 'stream.cancel' && m.stream === 1)).toBe(true)

      await new Promise((r) => setTimeout(r, 10))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('finalizes stream and releases slot when MuxStream.end() sendJson fails', async () => {
    // 1. sendJson(stream.end) fails without closing the mux.
    let failEnd = false
    const mux = new StreamMux({
      role: 'initiator',
      transport: {
        sendJson: async (msg) => {
          if (msg.type === 'lane.open') {
            queueMicrotask(() =>
              mux.handleJson({
                type: 'lane.ack',
                stream: msg.stream,
                ok: true,
                initWindow: DEFAULT_STREAM_WINDOW_BYTES,
              }),
            )
            return
          }
          if (msg.type === 'stream.end' && failEnd) {
            throw new Error('channel send failed')
          }
        },
        sendBytes: async () => {},
      },
    })

    const s1 = await mux.openStream({ kind: 'core', service: 'forward' })
    let s1CloseErr: unknown = null
    s1.onClose((err) => {
      s1CloseErr = err
    })
    failEnd = true
    await expect(s1.end()).rejects.toThrow('channel send failed')
    expect(s1.closed).toBe(true)
    expect(s1CloseErr).toMatchObject({ code: 'unavailable', message: 'channel send failed' })
    await s1.done
    expect(mux.getStream(s1.id)).toBeUndefined()
    expect(mux.activeCount).toBe(0)
    await expect(s1.end()).resolves.toBeUndefined()

    // 2. Remote stream.end arrives while local sendJson(stream.end) is pending, then local sendJson fails.
    let rejectEnd2!: (err: Error) => void
    const mux2 = new StreamMux({
      role: 'initiator',
      transport: {
        sendJson: (msg) => {
          if (msg.type === 'lane.open') {
            queueMicrotask(() =>
              mux2.handleJson({
                type: 'lane.ack',
                stream: msg.stream,
                ok: true,
                initWindow: DEFAULT_STREAM_WINDOW_BYTES,
              }),
            )
            return Promise.resolve()
          }
          if (msg.type === 'stream.end') {
            return new Promise<void>((_resolve, reject) => {
              rejectEnd2 = reject
            })
          }
          return Promise.resolve()
        },
        sendBytes: async () => {},
      },
    })

    const s2 = await mux2.openStream({ kind: 'core', service: 'forward' })
    let s2CloseErr: unknown = 'not-called'
    s2.onClose((err) => {
      s2CloseErr = err
    })
    const end2 = s2.end()
    await vi.waitFor(() => expect(rejectEnd2).toBeTypeOf('function'))
    mux2.handleJson({ type: 'stream.end', stream: s2.id })
    expect(s2.remoteEnded).toBe(true)
    expect(s2.closed).toBe(false)
    rejectEnd2(new Error('delayed end failure'))
    await expect(end2).rejects.toThrow('delayed end failure')
    expect(s2.closed).toBe(true)
    expect(s2CloseErr).toMatchObject({ code: 'unavailable', message: 'delayed end failure' })
    expect(mux2.activeCount).toBe(0)
  })

  it('races transport.drained() in MuxStream.write() against AbortSignal and stream cancel/close (#12362)', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const sentControls: DataLaneControlMessage[] = []
      let bufferedBytes = 1024 * 1024
      const drainRejectors: ((err: Error) => void)[] = []
      let drainedCalls = 0

      const mux = new StreamMux({
        role: 'initiator',
        transport: {
          sendJson: async (msg) => {
            sentControls.push(msg)
            if (msg.type === 'lane.open') {
              queueMicrotask(() =>
                mux.handleJson({
                  type: 'lane.ack',
                  stream: msg.stream,
                  ok: true,
                  initWindow: DEFAULT_STREAM_WINDOW_BYTES,
                }),
              )
            }
          },
          sendBytes: async () => {},
          buffered: () => bufferedBytes,
          drained: () => {
            drainedCalls++
            return new Promise<void>((_resolve, reject) => {
              drainRejectors.push(reject)
            })
          },
        },
      })

      // 1. Stream cancel() unblocks a write waiting on transport.drained() immediately.
      const s1 = await mux.openStream({ kind: 'core', service: 'sync' })
      const creditBefore1 = s1.sendCredit
      const w1 = s1.write(new Uint8Array(1024).fill(1))
      await vi.waitFor(() => expect(drainedCalls).toBe(1))
      await s1.cancel({ code: 'unavailable', message: 'cancelled by caller' })
      await expect(w1).rejects.toMatchObject({
        name: 'PortRequestError',
        code: 'unavailable',
        message: 'cancelled by caller',
      })
      expect(s1.closed).toBe(true)
      expect(s1.sendCredit).toBe(creditBefore1)

      // 2. Abort-only unblocks write(), preserves credit, and lets queued end() finish cleanly.
      const s2 = await mux.openStream({ kind: 'core', service: 'sync' })
      const creditBefore2 = s2.sendCredit
      const ac = new AbortController()
      const w2 = s2.write(new Uint8Array(1024).fill(2), { signal: ac.signal })
      const end2 = s2.end()
      await vi.waitFor(() => expect(drainedCalls).toBe(2))
      ac.abort(new Error('write timed out'))
      await expect(w2).rejects.toThrow('write timed out')
      await expect(end2).resolves.toBeUndefined()
      expect(s2.localEnded).toBe(true)
      expect(s2.closed).toBe(false)
      expect(s2.sendCredit).toBe(creditBefore2)
      expect(sentControls.some((m) => m.type === 'stream.end' && m.stream === s2.id)).toBe(true)

      // 3. Remote stream.cancel / mux.close() also unblocks a write waiting on transport.drained().
      const s3 = await mux.openStream({ kind: 'core', service: 'sync' })
      const w3 = s3.write(new Uint8Array(1024).fill(3))
      await vi.waitFor(() => expect(drainedCalls).toBe(3))
      mux.close({ code: 'unavailable', message: 'lane dropped' })
      await expect(w3).rejects.toMatchObject({
        name: 'PortRequestError',
        code: 'unavailable',
        message: 'lane dropped',
      })
      expect(s3.closed).toBe(true)

      // Late rejection from abandoned drained() promises must not trigger unhandledRejection.
      bufferedBytes = 0
      for (const reject of drainRejectors) reject(new Error('late drain failure'))
      await new Promise((r) => setTimeout(r, 10))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

describe('desktop sound on a rate-limited link', () => {
  function limit(initiator: StreamMux, responder: StreamMux, rate: number) {
    const trace: [number, number][] = []
    let free = 0
    let peak = 0
    const now = () => performance.now()
    const buffered = () => Math.max(0, Math.ceil((free - now()) * rate))
    // Each write occupies the FIFO until the sealed, padded bytes actually arrive.
    const enqueue = (size: number, arrive: () => void) => {
      free =
        Math.max(free, now()) +
        (Math.min(65519, 2 ** Math.max(8, Math.ceil(Math.log2(size)))) + 16) / rate
      peak = Math.max(peak, buffered())
      setTimeout(arrive, Math.ceil(free - now()))
    }
    const tx = responder.transport
    tx.buffered = buffered
    // Like the DataChannel low-water event, wake all writers at once.
    let drain: Promise<void> | undefined
    tx.drained = () => {
      drain ??= new Promise<void>((resolve) => {
        const check = () => {
          const remaining = buffered() - 65536
          if (remaining > 0) setTimeout(check, Math.ceil(remaining / rate))
          else {
            drain = undefined
            resolve()
          }
        }
        check()
      })
      return drain
    }
    tx.sendBytes = async (id, data, start) => {
      if (start && !start()) return
      trace.push([id, data.length])
      enqueue(data.length + 7, () => initiator.handleBytes(id, data))
    }
    tx.sendJson = async (msg) => {
      enqueue(100, () => initiator.handleJson(msg))
    }
    return { trace, peak: () => peak }
  }

  async function download(sender: MuxStream, bytes: Uint8Array, parts: number[], readMs: number) {
    let offset = 0
    while (offset < bytes.length) {
      for (const size of parts) {
        await sender.write(bytes.subarray(offset, offset + size))
        offset += size
      }
      await new Promise((resolve) => setTimeout(resolve, readMs))
    }
    await sender.end()
  }

  function soundPacket(seq: number) {
    return encodeRemoteDesktopAudioPacket({
      flags: 0,
      seq,
      timestampUs: BigInt(performance.now() * 1000),
      payload: new Uint8Array(240),
    })
  }

  function keyFrame() {
    return encodeRemoteDesktopVideoFrame({
      kind: 'key',
      seq: 1,
      displayIndex: 0,
      width: 1920,
      height: 1080,
      timestampUs: 0,
      cursorIncluded: false,
      hardwareEncoded: false,
      payload: new Uint8Array(100_000 - REMOTE_DESKTOP_VIDEO_HEADER_BYTES),
    })
  }

  it.each(
    [2, 10].flatMap((mbps) => [
      { mbps, kib: 4096, immediate: true },
      ...[16, 32, 64, 4096].map((kib) => ({ mbps, kib, immediate: false })),
    ]),
  )(
    'keeps a key frame and sound moving during a $mbps Mbps clipboard download ($kib KiB, immediate WANT: $immediate)',
    async ({ mbps, kib, immediate }) => {
      vi.useFakeTimers()
      const { initiator, responder } = createLinkedMuxes({
        responderOnIncoming: (request) => void request.accept(),
      })
      const open = (channel: string, initWindow?: number) =>
        initiator.openStream(
          { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel },
          { initWindow },
        )
      await open('rd/control')
      const video = await open('rd/video')
      const audio = await open('rd/audio')
      const clip = await open('rd/clip', CLIP_WINDOW)
      const source = responder.getStream(clip.id)!
      const picture = responder.getStream(video.id)!
      const sound = responder.getStream(audio.id)!
      limit(initiator, responder, mbps * 125)
      // The audio loop advances the fake clock for both ends of the link.
      const linkDelay = (ms: number) => {
        const tick = Promise.withResolvers<void>()
        setTimeout(tick.resolve, ms)
        return tick.promise
      }
      const send = initiator.transport.sendJson
      initiator.transport.sendJson = async (msg) => {
        if (msg.type === 'lane.credit') await linkDelay(2)
        await send(msg)
      }
      let stalls = 0,
        received = 0,
        heard = 0,
        copied = 0
      let first = Infinity,
        complete = Infinity
      let previous = 0,
        gap = 0,
        keyGap = 0,
        imageAt = Infinity
      const pictures = new PictureWrites(responder.transport.buffered!, (_, stalled) => {
        if (stalled) stalls++
      })
      const download = new ClipTransfer({
        image: async () => {},
        write: async (data) => {
          await writeClipFrame(source, data)
          await linkDelay(1)
        },
      })
      const receiver = new ClipTransfer({
        write: (data) => writeClipFrame(clip, data),
        image: async () => {
          imageAt = performance.now()
        },
      })
      try {
        video.onData((part) => {
          if (!received) first = performance.now()
          received += part.length
          if (received === 100_000) complete = performance.now()
          video.consume(part.length)
        })
        audio.onData((packet) => {
          const now = performance.now()
          if (heard) {
            gap = Math.max(gap, now - previous)
            if (now >= 320) keyGap = Math.max(keyGap, now - previous)
          }
          previous = now
          heard++
          audio.consume(packet.length)
        })
        source.onData((data) => {
          source.consume(data.length)
          download.read(data)
        })
        clip.onData((part) => {
          copied += part.length
          clip.consume(part.length)
          if (!immediate) receiver.read(part)
        })
        const image = new Uint8Array(kib * 1024)
        image.set(Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex'))
        download.offer(image)
        if (immediate) download.read(clipFrame(2, 2))
        const key = keyFrame()
        for (let tick = 0; tick < 200; tick++) {
          void sound.write(soundPacket(tick))
          if (tick === 16) pictures.push(key, (data, start) => picture.write(data, { start }))
          await vi.advanceTimersByTimeAsync(20)
        }
        if (kib === 4096) {
          expect(copied).toBeGreaterThan(512 * 1024)
          expect.soft(first).toBeLessThan(mbps === 2 ? 750 : 400)
          expect.soft(complete).toBeLessThan(mbps === 2 ? 1000 : 500)
          // The image is still in flight at 320 ms. Keep the original busy-link bounds.
          expect.soft(gap).toBeLessThanOrEqual(mbps === 2 ? 526 : 132)
        } else {
          expect(imageAt).toBeLessThan(320)
          expect.soft(first).toBeLessThan(mbps === 2 ? 375 : 340)
          expect.soft(complete).toBeLessThan(mbps === 2 ? 820 : 430)
          // A full 32 KiB clipboard window itself occupies 131 ms at 2 Mbps.
          expect.soft(gap).toBeLessThanOrEqual(mbps === 2 && kib >= 32 ? 136 : 100)
          expect.soft(keyGap).toBeLessThanOrEqual(100)
        }
        expect.soft(received).toBe(key.length)
        expect.soft(heard).toBeGreaterThanOrEqual(mbps === 2 ? 187 : 200)
        expect(stalls).toBe(0)
      } finally {
        receiver.close()
        download.close()
        pictures.close()
        responder.close()
        initiator.close()
        vi.useRealTimers()
      }
    },
  )

  it('refunds a queued clipboard fragment without counting it towards bulk traffic', async () => {
    vi.useFakeTimers()
    const { initiator, responder } = createLinkedMuxes({
      responderOnIncoming: (request) => void request.accept(),
    })
    try {
      const open = (channel: string) =>
        initiator.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel })
      const clip = await open('rd/clip')
      const sender = responder.getStream(clip.id)!
      const file = await initiator.openStream({ kind: 'core', service: 'file-transfer' })
      const bulk = responder.getStream(file.id)!
      const queued = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const send = responder.transport.sendBytes
      responder.transport.sendBytes = async (id, data, start) => {
        if (id === clip.id && data[1] === 3) {
          queued.resolve()
          await release.promise
        }
        if (!start || start()) await send(id, data)
      }
      const stop = clipFrame(4, 1)
      await bulk.write(new Uint8Array(16383))
      await sender.write(new Uint8Array(16384 - 8080))
      const before = sender.sendCredit
      const content = writeClipFrame(sender, clipFrame(3, 1, 0, new Uint8Array(8064)))
      await queued.promise
      expect(sender.sendCredit).toBe(before - 8080)
      expect(responder.recentBulk).toBe(false)
      const cancel = writeClipFrame(sender, stop)
      release.resolve()
      await Promise.all([content, cancel])
      expect(sender.sendCredit).toBe(before - stop.length)
      expect(responder.recentBulk).toBe(false)
      await bulk.write(Uint8Array.of(1))
      expect(responder.recentBulk).toBe(true)
    } finally {
      initiator.close()
      responder.close()
      vi.useRealTimers()
    }
  })

  it('counts only uncredited bytes on the same clipboard stream', async () => {
    const { initiator, responder } = createLinkedMuxes({
      responderOnIncoming: (request) => void request.accept(),
    })
    try {
      const open = () =>
        initiator.openStream(
          { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel: 'rd/clip' },
          { initWindow: CLIP_WINDOW },
        )
      const a = await open()
      const b = await open()
      const sender = responder.getStream(a.id)!
      await sender.write(new Uint8Array(16383))
      await responder.getStream(b.id)!.write(Uint8Array.of(1))
      expect(responder.recentBulk).toBe(false)
      await sender.write(Uint8Array.of(1))
      expect(responder.recentBulk).toBe(true)
      a.onData((data) => a.consume(data.length))
      await Promise.resolve()
      expect(responder.recentBulk).toBe(false)
      await sender.write(new Uint8Array(16384))
      expect(responder.recentBulk).toBe(false)
    } finally {
      initiator.close()
      responder.close()
    }
  })

  it.each(['pull-file', 'push-file'])(
    'keeps sound continuous across a key frame when listening starts during clipboard %s',
    async (op) => {
      vi.useFakeTimers()
      const { initiator, responder } = createLinkedMuxes({
        responderOnIncoming: (request) => void request.accept(),
      })
      const writes: Promise<void>[] = []
      let stalls = 0
      const pictures = new PictureWrites(
        () => responder.transport.buffered!(),
        (_, stalled) => {
          if (stalled) stalls++
        },
      )
      try {
        const open = (channel: string) =>
          initiator.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel })
        await open('rd/control')
        const video = await open('rd/video')
        await open('rd/clip')
        const bytes = fillPattern(160 * STREAM_READ_BYTES, 17)
        const alias = 'rd-clip:' + 'a'.repeat(32) + ':0'
        const upload = op === 'push-file'
        const file = await initiator.openStream(
          { kind: 'core', service: 'file-transfer' },
          {
            meta: upload
              ? { op, targetDir: alias, filename: 'sample.bin', sizeBytes: bytes.length }
              : { op, path: alias },
          },
        )
        const peer = responder.getStream(file.id)!
        const receiver = upload ? peer : file
        const pieces: Uint8Array[] = []
        receiver.onData((part) => {
          pieces.push(part)
          receiver.consume(part.length)
        })
        // Saturate the file direction on a duplex 50 Mbps link, including the audio open/ack.
        limit(initiator, responder, 6250)
        limit(responder, initiator, 6250)
        writes.push(download(upload ? file : peer, bytes, [STREAM_READ_BYTES], 1))
        await vi.advanceTimersByTimeAsync(100)
        expect(pieces.length).toBeGreaterThan(0)
        expect((upload ? initiator : responder).recentBulk).toBe(true)
        const joining = open('rd/audio')
        await vi.advanceTimersByTimeAsync(100)
        const audio = await joining
        const sound = responder.getStream(audio.id)!
        const picture = responder.getStream(video.id)!
        const heard: number[] = []
        let previous = performance.now()
        let gap = 0
        audio.onData((packet) => {
          const now = performance.now()
          gap = Math.max(gap, now - previous)
          previous = now
          heard.push(new DataView(packet.buffer, packet.byteOffset).getUint32(4))
          audio.consume(packet.length)
        })
        const key = keyFrame()
        const parts: Uint8Array[] = []
        let sent = 0
        let first = Infinity
        let complete = Infinity
        video.onData((part) => {
          if (!parts.length) first = performance.now() - sent
          parts.push(part)
          complete = performance.now() - sent
          video.consume(part.length)
        })
        const before = pieces.length
        for (let tick = 0; tick < 50; tick++) {
          writes.push(sound.write(soundPacket(tick)))
          if (tick === 16) {
            sent = performance.now()
            pictures.push(key, (data, start) => picture.write(data, { start }))
          }
          await vi.advanceTimersByTimeAsync(20)
        }
        expect(pieces.length).toBeGreaterThan(before)
        expect(receiver.remoteEnded).toBe(false)
        expect(first).toBeLessThan(100)
        expect(complete).toBeLessThan(130)
        expect(Buffer.from(concatBytes(parts)).equals(key)).toBe(true)
        expect(stalls).toBe(0)
        await vi.advanceTimersByTimeAsync(2000)
        expect(heard).toEqual(Array.from({ length: 50 }, (_, i) => i))
        expect(gap).toBeLessThanOrEqual(100)
        expect(receiver.remoteEnded).toBe(true)
        await Promise.all(writes)
        expect(Buffer.from(concatBytes(pieces)).equals(bytes)).toBe(true)
      } finally {
        void Promise.allSettled(writes)
        pictures.close()
        responder.close()
        initiator.close()
        vi.useRealTimers()
      }
    },
  )

  it.each([false, true])(
    'keeps pictures moving during a 10 Mbps download (listening: %s)',
    async (listening) => {
      vi.useFakeTimers()
      const { initiator, responder } = createLinkedMuxes({
        responderOnIncoming: (request) => void request.accept(),
      })
      const writes: Promise<void>[] = []
      try {
        const file = await initiator.openStream({ kind: 'core', service: 'file-transfer' })
        const open = (channel: string) =>
          initiator.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel })
        const video = await open('rd/video')
        const audio = listening ? await open('rd/audio') : null
        const { trace } = limit(initiator, responder, 1250)
        const pieces: Uint8Array[] = []
        const sound: number[] = []
        let pictures = 0
        file.onData((data) => {
          pieces.push(data)
          file.consume(data.length)
        })
        video.onData((data) => {
          pictures += data.length
          video.consume(data.length)
        })
        audio?.onData((data) => {
          sound.push(new DataView(data.buffer, data.byteOffset).getUint32(4))
          audio.consume(data.length)
        })

        const size = 65_480
        const bytes = fillPattern(112 * size, 17)
        writes.push(download(responder.getStream(file.id)!, bytes, [size], 1))
        await vi.advanceTimersByTimeAsync(320)
        for (let second = 0; second < 4; second++) {
          const before = pieces.length
          const heard = sound.length
          writes.push(responder.getStream(video.id)!.write(new Uint8Array(100_000)))
          for (let tick = 0; tick < 50; tick++) {
            if (audio) {
              const packet = soundPacket(second * 50 + tick)
              writes.push(responder.getStream(audio.id)!.write(packet))
            }
            await vi.advanceTimersByTimeAsync(20)
          }
          expect(file.remoteEnded).toBe(false)
          expect(pieces.length).toBeGreaterThan(before)
          expect(pictures).toBe((second + 1) * 100_000)
          if (audio) expect(sound.length).toBeGreaterThan(heard)
        }
        await vi.advanceTimersByTimeAsync(3500)
        expect(file.remoteEnded).toBe(true)
        await Promise.all(writes)
        expect(Buffer.from(concatBytes(pieces)).equals(bytes)).toBe(true)
        if (audio) {
          expect(sound).toEqual(Array.from({ length: 200 }, (_, i) => i))
        } else {
          // Every stream id and fragment length from the same fixture on dev (9941bb613d).
          const expected = Array.from({ length: 112 }, () => [file.id, size])
          for (const index of [9, 27, 50, 65]) {
            expected.splice(index, 0, [video.id, 65512], [video.id, 34488])
          }
          expect(trace).toEqual(expected)
        }
      } finally {
        void Promise.allSettled(writes)
        responder.close()
        initiator.close()
        vi.useRealTimers()
      }
    },
  )

  for (const mbps of [10, 2]) {
    it.each([false, true])(
      `delivers a fresh picture during a ${mbps} Mbps directory download (listening: %s)`,
      async (listening) => {
        vi.useFakeTimers()
        const { initiator, responder } = createLinkedMuxes({
          responderOnIncoming: (request) => void request.accept(),
        })
        const writes: Promise<void>[] = []
        try {
          const file = await initiator.openStream({ kind: 'core', service: 'file-transfer' })
          const open = (channel: string) =>
            initiator.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel })
          const control = await open('rd/control')
          const video = await open('rd/video')
          const audio = listening ? await open('rd/audio') : null
          const sender = responder.getStream(video.id)!
          const peer = responder.getStream(control.id)!
          limit(initiator, responder, mbps * 125)
          const pieces: Uint8Array[] = []
          file.onData((part) => {
            pieces.push(part)
            file.consume(part.length)
          })
          const inputs: number[] = []
          const replies: number[] = []
          peer.onData((data) => inputs.push(data[0]!))
          control.onData((data) => replies.push(data[0]!))
          let heard = 0
          audio?.onData((data) => {
            heard++
            audio.consume(data.length)
          })
          const frames: Uint8Array[] = []
          video.onData((data) => {
            frames.push(data)
            video.consume(data.length)
          })
          await sender.write(Uint8Array.of(1))
          await vi.advanceTimersByTimeAsync(10)
          expect(frames.pop()).toEqual(Uint8Array.of(1))

          // An archive writes a header, file contents and a descriptor separately for each item.
          const parts = [64, 8192, 16]
          const size = parts.reduce((sum, n) => sum + n, 0)
          const bytes = fillPattern(1000 * size, 17)
          const view = new DataView(bytes.buffer)
          for (let i = 0; i < 1000; i++) view.setUint32(i * size, i)
          writes.push(download(responder.getStream(file.id)!, bytes, parts, 1))
          await vi.advanceTimersByTimeAsync(320)
          const picture = fillPattern(100_000, 31)
          // PictureWrites drops a picture that cannot start within 1500 ms.
          const deadline = performance.now() + 1500
          const start = () => performance.now() < deadline
          const perSecond: number[] = []
          for (let tick = 0; tick < 200; tick++) {
            if (audio) writes.push(responder.getStream(audio.id)!.write(soundPacket(tick)))
            if (tick === 0) writes.push(sender.write(picture, { start }))
            if (tick % 5 === 0) {
              const message = Uint8Array.of(tick / 5)
              writes.push(control.write(message), peer.write(message))
            }
            await vi.advanceTimersByTimeAsync(20)
            if (tick % 50 === 49) {
              perSecond.push(heard)
              heard = 0
            }
          }
          expect(file.remoteEnded).toBe(false)
          expect(pieces.length).toBeGreaterThan(0)
          if (audio) expect.soft(Math.min(...perSecond), perSecond.join(', ')).toBeGreaterThan(0)
          expect(Buffer.from(concatBytes(frames)).equals(picture)).toBe(true)
          expect(inputs.length).toBeGreaterThan(0)
          expect(replies.length).toBeGreaterThan(0)
          await vi.advanceTimersByTimeAsync(75_000)
          expect(file.remoteEnded).toBe(true)
          await Promise.all(writes)
          expect(Buffer.from(concatBytes(pieces)).equals(bytes)).toBe(true)
          expect(inputs).toEqual(Array.from({ length: 40 }, (_, i) => i))
          expect(replies).toEqual(inputs)
        } finally {
          void Promise.allSettled(writes)
          responder.close()
          initiator.close()
          vi.useRealTimers()
        }
      },
    )
  }

  it('finishes the current video write at full size when listening starts mid-frame', async () => {
    const { initiator, responder, wire } = createLinkedMuxes({
      responderOnIncoming: (request) => void request.accept(),
    })
    try {
      const open = (channel: string) =>
        initiator.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel })
      const video = await open('rd/video')
      const sender = responder.getStream(video.id)!
      const first = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const send = responder.transport.sendBytes
      responder.transport.sendBytes = async (id, data) => {
        await send(id, data)
        first.resolve()
        await release.promise
      }
      const picture = sender.write(new Uint8Array(2 * BYTES_PER_FRAME))
      await first.promise
      const audio = await open('rd/audio')
      release.resolve()
      await picture
      const sizes = () =>
        wire.filter((m) => m.stream === video.id && m.kind === 'bytes').map((m) => m.length)
      expect(sizes()).toEqual([BYTES_PER_FRAME, BYTES_PER_FRAME])
      await sender.write(new Uint8Array(16384))
      expect(sizes().slice(2)).toEqual([8185, 8185, 14])
      await audio.cancel()
      await sender.write(new Uint8Array(16384))
      expect(sizes().at(-1)).toBe(16384)
    } finally {
      initiator.close()
      responder.close()
    }
  })

  it('uses a 500 ms window after 16 KiB of non-desktop writes', async () => {
    vi.useFakeTimers()
    const { initiator, responder, wire } = createLinkedMuxes({
      responderOnIncoming: (request) => void request.accept(),
    })
    try {
      const open = (channel: string) =>
        initiator.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel })
      const video = await open('rd/video')
      const audio = await open('rd/audio')
      const control = await open('rd/control')
      const file = await initiator.openStream({ kind: 'core', service: 'file-transfer' })
      const write = async (id: number, bytes: number) =>
        responder.getStream(id)!.write(new Uint8Array(bytes))
      const picture = async () => {
        wire.length = 0
        await write(video.id, 20_000)
        return wire.filter((m) => m.kind === 'bytes').map((m) => m.length)
      }
      await write(file.id, 16 * 1024 - 1)
      await write(control.id, 1)
      await responder.getStream(audio.id)!.write(soundPacket(0))
      expect(await picture()).toEqual([8185, 8185, 3630])
      await vi.advanceTimersByTimeAsync(500)
      await write(file.id, 1)
      expect(await picture()).toEqual([8185, 8185, 3630])
      await vi.advanceTimersByTimeAsync(500)
      await write(file.id, 16 * 1024)
      await vi.advanceTimersByTimeAsync(499)
      expect(await picture()).toEqual([20_000])
      await vi.advanceTimersByTimeAsync(1)
      expect(await picture()).toEqual([8185, 8185, 3630])
    } finally {
      initiator.close()
      responder.close()
      vi.useRealTimers()
    }
  })

  it('counts only ordinary writes in the last 500 ms, even across a window boundary', async () => {
    vi.useFakeTimers()
    const { initiator, responder } = createLinkedMuxes({
      responderOnIncoming: (request) => void request.accept(),
    })
    try {
      const file = await initiator.openStream({ kind: 'core', service: 'file-transfer' })
      const inbox = await initiator.openStream({ kind: 'core', service: 'inbox' })
      const sender = responder.getStream(file.id)!
      await sender.write(Uint8Array.of(1))
      await vi.advanceTimersByTimeAsync(250)
      await sender.write(new Uint8Array(8192))
      await vi.advanceTimersByTimeAsync(250)
      await sender.write(new Uint8Array(8191))
      expect(responder.recentBulk).toBe(false)
      await vi.advanceTimersByTimeAsync(249)
      await responder.getStream(inbox.id)!.write(Uint8Array.of(1))
      expect(responder.recentBulk).toBe(true)
      await vi.advanceTimersByTimeAsync(499)
      expect(responder.recentBulk).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(responder.recentBulk).toBe(false)
    } finally {
      initiator.close()
      responder.close()
      vi.useRealTimers()
    }
  })

  it('never treats ten seconds of small chat messages as a bulk transfer', async () => {
    vi.useFakeTimers()
    const { initiator, responder } = createLinkedMuxes({
      responderOnIncoming: (request) => void request.accept(),
    })
    try {
      const stream = await initiator.openStream({ kind: 'core', service: 'inbox' })
      const sender = responder.getStream(stream.id)!
      for (let i = 0; i < 200; i++) {
        await sender.write(new Uint8Array(200))
        expect(responder.recentBulk).toBe(false)
        await vi.advanceTimersByTimeAsync(50)
      }
    } finally {
      initiator.close()
      responder.close()
      vi.useRealTimers()
    }
  })

  for (const rate of [16, 250]) {
    it(`keeps video moving and limits audio delay at ${rate * 8} kbps`, async () => {
      vi.useFakeTimers()
      const sending = new Map<string, MuxStream>()
      const { initiator, responder } = createLinkedMuxes({
        initiatorWindow: 1_048_576,
        responderOnIncoming: (req) => {
          if (req.target.kind === 'plugin') sending.set(req.target.channel, req.accept())
        },
      })
      try {
        const { peak } = limit(initiator, responder, rate)
        const open = (channel: string) =>
          initiator.openStream({ kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel })
        const opening = open('rd/video')
        await vi.advanceTimersByTimeAsync(25)
        const video = await opening
        let received = 0
        video.onData((chunk) => {
          received += chunk.length
          video.consume(chunk.length)
        })
        // The host has accepted audio before starting this key frame.
        const joining = open('rd/audio')
        await vi.advanceTimersByTimeAsync(0)
        const picture = sending
          .get('rd/video')!
          .write(new Uint8Array(512 * 1024))
          .catch(() => {})
        await vi.advanceTimersByTimeAsync(rate === 16 ? 1200 : 90)
        // Fail at the ACK deadline rather than awaiting a timer on a frozen clock.
        const audio = await Promise.race([joining, Promise.resolve(null)])
        if (!audio) {
          void joining.catch(() => {})
          throw new Error('Audio ACK still queued behind the key frame')
        }
        const arrivals: { seq: number; flags: number; delay: number }[] = []
        audio.onData((chunk) => {
          const header = new DataView(chunk.buffer, chunk.byteOffset)
          arrivals.push({
            seq: header.getUint32(4),
            flags: chunk[1]!,
            delay: performance.now() - Number(header.getBigUint64(8)) / 1000,
          })
          audio.consume(chunk.length)
        })
        const progress: number[] = []
        for (let seq = 0; seq < 150; seq++) {
          const bytes = encodeRemoteDesktopAudioPacket({
            seq,
            flags: 0,
            timestampUs: BigInt(performance.now() * 1000),
            payload: new Uint8Array(240),
          })
          const written = sending.get('rd/audio')!.write(bytes)
          await vi.advanceTimersByTimeAsync(20)
          void written.catch(() => {})
          if (seq % 50 === 49) progress.push(received)
        }
        await vi.advanceTimersByTimeAsync(1000)
        expect(peak()).toBeLessThan(22 * 1024)
        if (rate === 250) {
          expect(received).toBe(512 * 1024)
          await picture
          expect(arrivals).toHaveLength(150)
          expect(Math.max(...arrivals.map((a) => a.delay))).toBeLessThan(100)
        } else {
          expect(progress[1]).toBeGreaterThan(progress[0]!)
          expect(progress[2]).toBeGreaterThan(progress[1]!)
          expect(arrivals.length).toBeGreaterThan(1)
          expect(arrivals.length).toBeLessThan(150)
          expect(arrivals.some((a) => a.flags === 1)).toBe(true)
          for (const [i, a] of arrivals.entries())
            expect(a.flags).toBe(Number(a.seq !== (arrivals[i - 1]?.seq ?? -1) + 1))
        }
      } finally {
        responder.close()
        initiator.close()
        vi.useRealTimers()
      }
    })
  }
})
