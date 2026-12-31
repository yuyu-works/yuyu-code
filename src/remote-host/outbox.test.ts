import { describe, expect, it } from 'vitest'
import { ACK_EVERY, ACK_MS } from '@shared/remote/acks'
import type { ChannelMessage } from '@shared/remote/channel'
import {
  OUTBOX_LIMITS,
  Outbox,
  type OutboxTrace,
  type OutboxConnection,
  type OutboxWriteTiming,
} from './outbox'

/** 构造可控写入完成时机的模拟连接，便于验证最后一帧写完时刻与前方积压字节。 */
function fakeConnection(buffered = 0) {
  const sent: { message: ChannelMessage; resolve: () => void; reject: (err: Error) => void }[] = []
  let currentBuffered = buffered
  const connection: OutboxConnection = {
    channel: {
      send: (message) =>
        new Promise<void>((resolve, reject) => {
          sent.push({ message, resolve, reject })
        }),
    },
    transport: {
      buffered: () => currentBuffered,
      drained: () => Promise.resolve(),
    },
  }
  return {
    connection,
    sent,
    setBuffered: (bytes: number) => {
      currentBuffered = bytes
    },
  }
}

const attention = (value: object): ChannelMessage => ({
  kind: 'json',
  value: { type: 'event', event: { type: 'attention', attention: value } },
})
const expiry = (key: string, recovered?: string[]) =>
  attention({ kind: 'subscription-expiry', key, items: key ? [{ key }] : [], recovered })

it('removes queued and replayable RPC pictures for one viewer on a capture pause', async () => {
  const outbox = new Outbox({
    acks: true,
    limits: { inFlight: 1 },
    dropped: () => {},
    overflowed: () => {},
  })
  const frame = (viewerId: string, seq: number): ChannelMessage => ({
    kind: 'json',
    value: { type: 'event', event: { type: 'remoteDesktop.frame', viewerId, seq } },
  })
  const initial = fakeConnection()
  outbox.attach(initial.connection)
  await outbox.push(frame('a', 1))
  await outbox.push(frame('a', 2))
  await outbox.push(frame('b', 1))
  expect(initial.sent).toHaveLength(1)
  initial.sent[0]!.resolve()
  outbox.detach()
  await outbox.push({
    kind: 'json',
    value: { type: 'remoteDesktop.discardPictures', viewerId: 'a' },
  })
  expect(outbox.canResume(1)).toBe(true)
  const resumed = fakeConnection()
  outbox.attach(resumed.connection, 0)
  expect(resumed.sent.map(({ message }) => message)).toEqual([frame('b', 1)])
  resumed.sent[0]!.resolve()
  outbox.ack(1)
  await outbox.push(frame('a', 3))
  expect(resumed.sent.map(({ message }) => message)).toEqual([frame('b', 1), frame('a', 3)])
  outbox.close()
})

it('keeps the capture pause command local for a connection without receipts', () => {
  const outbox = new Outbox({ acks: false, dropped: () => {}, overflowed: () => {} })
  const peer = fakeConnection()
  outbox.attach(peer.connection)
  void outbox.push({
    kind: 'json',
    value: { type: 'remoteDesktop.discardPictures', viewerId: 'a' },
  })
  expect(peer.sent).toEqual([])
  outbox.close()
})

it('cancels queued and unacknowledged tab picks only for the rebound session', async () => {
  const outbox = new Outbox({
    acks: true,
    limits: { inFlight: 1 },
    dropped: () => {},
    overflowed: () => {},
  })
  const pick = (sessionId: string, order: number): ChannelMessage => ({
    kind: 'json',
    value: {
      type: 'event',
      event: { type: 'browser.selectTab', sessionId, tabId: 't2', revision: 1, order },
    },
  })
  const initial = fakeConnection()
  outbox.attach(initial.connection)
  await outbox.push(pick('a', 1))
  await outbox.push(pick('a', 2))
  await outbox.push(pick('b', 3))
  expect(initial.sent).toHaveLength(1)
  initial.sent[0]!.resolve()
  outbox.detach()
  await outbox.push({
    kind: 'json',
    value: { type: 'event', event: { type: 'browser.cancelTabSelection', sessionId: 'a' } },
  })
  expect(outbox.canResume(1)).toBe(true)
  const resumed = fakeConnection()
  outbox.attach(resumed.connection, 0)
  expect(resumed.sent.map(({ message }) => message)).toEqual([pick('b', 3)])
  resumed.sent[0]!.resolve()
  outbox.ack(1)
  await outbox.push(pick('a', 4))
  expect(resumed.sent.map(({ message }) => message)).toEqual([pick('b', 3), pick('a', 4)])
  resumed.sent[1]!.resolve()
  outbox.ack(2)
  await outbox.flush()
  outbox.close()
})

describe('Outbox 送达计时与前方队列字节统计', () => {
  it('统计排在回答前面的队列字节、在写字节与传输缓冲字节，并在最后一帧写出时上报一次', async () => {
    let clock = 1000
    const timings: OutboxWriteTiming[] = []
    const conn = fakeConnection(100)
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1 },
      now: () => clock,
      dropped: () => {},
      overflowed: () => {},
      onWritten: (timing) => timings.push(timing),
    })
    outbox.attach(conn.connection, 0)

    // 先发送一条较大的响应占满 inFlight 窗口
    const bigPayload = { type: 'response', id: 1, result: { data: 'x'.repeat(500) } }
    const bigSize = Buffer.byteLength(JSON.stringify(bigPayload))
    await outbox.push(
      { kind: 'json', value: bigPayload },
      { kind: 'answer', method: 'sessions.open', startedAt: 950 },
    )
    expect(conn.sent).toHaveLength(1)

    // 在第一条尚未写完时再入队第二条回答，前方应包含第一条在写字节 + 传输缓冲字节
    clock = 1040
    const smallPayload = { type: 'response', id: 2, result: { ok: true } }
    const smallSize = Buffer.byteLength(JSON.stringify(smallPayload))
    await outbox.push(
      { kind: 'json', value: smallPayload },
      { kind: 'answer', method: 'sessions.list', startedAt: 1020 },
    )
    expect(conn.sent).toHaveLength(1)

    // 第一条最后一帧在 t=1060 写出完成
    clock = 1060
    conn.sent[0]!.resolve()
    await Promise.resolve()

    expect(timings).toHaveLength(1)
    expect(timings[0]).toEqual({
      trace: { kind: 'answer', method: 'sessions.open', startedAt: 950 },
      enqueuedAt: 1000,
      sendStartedAt: 1000,
      writtenAt: 1060,
      queuedBytes: 100,
      bytes: bigSize,
      merged: 1,
    })

    // 设备确认第 1 条后，第 2 条在 t=1120 开始写出、t=1135 写完最后一帧
    clock = 1120
    outbox.ack(1)
    expect(conn.sent).toHaveLength(2)
    clock = 1135
    conn.sent[1]!.resolve()
    await Promise.resolve()

    expect(timings).toHaveLength(2)
    expect(timings[1]).toEqual({
      trace: { kind: 'answer', method: 'sessions.list', startedAt: 1020 },
      enqueuedAt: 1040,
      sendStartedAt: 1120,
      writtenAt: 1135,
      queuedBytes: bigSize + 100,
      bytes: smallSize,
      merged: 1,
    })

    // 断线重连重传未确认的第 2 条时，不再重复触发 onWritten
    const conn2 = fakeConnection(0)
    outbox.detach()
    outbox.attach(conn2.connection, 1)
    expect(conn2.sent).toHaveLength(1)
    clock = 1200
    conn2.sent[0]!.resolve()
    await Promise.resolve()
    expect(timings).toHaveLength(2)
  })

  it('合并排队中的 session.patches 批次时保留最早刷出时刻与合并计数', async () => {
    let clock = 2000
    const timings: OutboxWriteTiming[] = []
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1 },
      now: () => clock,
      dropped: () => {},
      overflowed: () => {},
      onWritten: (timing) => timings.push(timing),
    })
    outbox.attach(conn.connection, 0)

    // 先占满 inFlight 窗口
    await outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: null } })
    conn.sent[0]!.resolve()
    await Promise.resolve()

    // 连续入队两批待合并的补丁
    clock = 2050
    await outbox.push(
      {
        kind: 'json',
        value: {
          type: 'event',
          event: {
            type: 'session.patches',
            batch: {
              sessionId: 's-1',
              seq: 1,
              patches: [{ op: 'entry.appendText', id: 'e1', text: 'a' }],
            },
          },
        },
      },
      { kind: 'live', eventType: 'session.patches', sessionId: 's-1', startedAt: 2050 },
    )
    clock = 2090
    await outbox.push(
      {
        kind: 'json',
        value: {
          type: 'event',
          event: {
            type: 'session.patches',
            batch: {
              sessionId: 's-1',
              seq: 2,
              patches: [{ op: 'entry.appendText', id: 'e1', text: 'b' }],
            },
          },
        },
      },
      { kind: 'live', eventType: 'session.patches', sessionId: 's-1', startedAt: 2090 },
    )

    // 确认第 1 条并写出合并后的补丁
    clock = 2150
    outbox.ack(1)
    expect(conn.sent).toHaveLength(2)
    clock = 2165
    conn.sent[1]!.resolve()
    await Promise.resolve()

    expect(timings).toHaveLength(1)
    expect(timings[0]!.trace).toEqual({
      kind: 'live',
      eventType: 'session.patches',
      sessionId: 's-1',
      startedAt: 2050,
    })
    expect(timings[0]!.enqueuedAt).toBe(2050)
    expect(timings[0]!.sendStartedAt).toBe(2150)
    expect(timings[0]!.writtenAt).toBe(2165)
    expect(timings[0]!.merged).toBe(2)
  })

  it('names the epoch of the patches it merges, and never merges two epochs', async () => {
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1 },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)
    const patches = (seq: number, epoch: string, text: string) => ({
      type: 'event',
      event: {
        type: 'session.patches',
        batch: {
          sessionId: 's-1',
          seq,
          epoch,
          patches: [{ op: 'entry.appendText', id: 'e1', text }],
        },
      },
    })
    void outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: null } })
    void outbox.push({ kind: 'json', value: patches(1, 'old', 'a') })
    void outbox.push({ kind: 'json', value: patches(2, 'old', 'b') })
    void outbox.push({ kind: 'json', value: patches(3, 'new', 'c') })
    for (let i = 0; i < 3; i++) {
      conn.sent[i]!.resolve()
      await Promise.resolve()
      outbox.ack(i + 1)
    }
    const batches = conn.sent.slice(1).map(({ message }) => {
      if (message.kind !== 'json') throw new Error('Not JSON')
      return (message.value as ReturnType<typeof patches>).event.batch
    })
    expect(batches).toMatchObject([
      { from: 1, seq: 2, epoch: 'old', patches: [{ text: 'ab' }] },
      { seq: 3, epoch: 'new', patches: [{ text: 'c' }] },
    ])
  })

  it('无 ack 模式下同样记录前方缓冲字节与写出耗时', async () => {
    let clock = 3000
    const timings: OutboxWriteTiming[] = []
    const conn = fakeConnection(256)
    const outbox = new Outbox({
      acks: false,
      now: () => clock,
      dropped: () => {},
      overflowed: () => {},
      onWritten: (timing) => timings.push(timing),
    })
    outbox.attach(conn.connection, 0)

    const payload = { type: 'response', id: 7, result: { ok: true } }
    const sending = outbox.push(
      { kind: 'json', value: payload },
      { kind: 'answer', method: 'sessions.list', startedAt: 2980 },
    )
    clock = 3030
    conn.sent[0]!.resolve()
    await sending

    expect(timings).toHaveLength(1)
    expect(timings[0]).toMatchObject({
      enqueuedAt: 3000,
      writtenAt: 3030,
      queuedBytes: 256,
      bytes: Buffer.byteLength(JSON.stringify(payload)),
      merged: 1,
    })
  })
})

describe('Outbox 按字节流控与高优插队调度', () => {
  function patch(sessionId: string, length: number) {
    return {
      kind: 'json' as const,
      value: {
        type: 'event',
        event: {
          type: 'session.patches',
          batch: {
            sessionId,
            seq: 1,
            patches: [{ op: 'entry.appendText', id: 'a', text: 'x'.repeat(length) }],
          },
        },
      },
    }
  }

  it('keeps a busy host from queuing RPC answers behind hidden sessions', async () => {
    async function measure(reportVisibility: boolean) {
      const conn = fakeConnection()
      const written: OutboxWriteTiming[] = []
      let clock = 0
      const outbox = new Outbox({
        acks: true,
        now: () => clock,
        dropped: () => {},
        overflowed: () => {},
        onWritten: (timing) => written.push(timing),
      })
      outbox.attach(conn.connection)
      if (reportVisibility) outbox.showSessions(new Set(['front']))
      for (let i = 0; i < 32; i++) {
        const id = `session-${i}`
        await outbox.push(patch(id, 128 * 1024))
        await outbox.push({
          kind: 'json',
          value: { type: 'event', event: { type: 'session.summary', summary: { id } } },
        })
      }
      // A normal-sized reply, outside the small-answer reserve. Drain at 1 KiB/ms,
      // acknowledging each message after its last byte, with no wall-clock sleeps.
      await outbox.push(
        { kind: 'json', value: { type: 'response', id: 1, result: 'r'.repeat(24 * 1024) } },
        { kind: 'answer', method: 'sessions.list', startedAt: clock },
      )
      for (const [index, item] of conn.sent.entries()) {
        if (item.message.kind !== 'json') throw new Error('Expected JSON')
        clock += Buffer.byteLength(JSON.stringify(item.message.value)) / 1024
        item.resolve()
        await Promise.resolve()
        outbox.ack(index + 1)
      }
      expect(written).toHaveLength(1)
      const { enqueuedAt, sendStartedAt, writtenAt, queuedBytes } = written[0]!
      return {
        queuedBytes,
        queueMs: Math.round(sendStartedAt - enqueuedAt),
        writeMs: Math.round(writtenAt - sendStartedAt),
      }
    }
    const before = await measure(false)
    const after = await measure(true)
    console.info('RPC behind 32 session updates at 1 KiB/ms', { before, after })
    expect(before.queuedBytes).toBeGreaterThan(4 * 1024 * 1024)
    // It waits for what is on its way at most, whether or not the device says what it shows.
    expect(before.queueMs).toBe(0)
    expect(before.writeMs).toBeLessThan(200)
    expect(after.queueMs).toBe(0)
    expect(after.queuedBytes).toBeLessThan(4096)
    expect(after.writeMs).toBeLessThan(30)
  })

  it('replaces even one oversized visible patch with a resync barrier', async () => {
    const conn = fakeConnection()
    const outbox = new Outbox({ acks: true, dropped: () => {}, overflowed: () => {} })
    outbox.attach(conn.connection)
    outbox.showSessions(new Set(['front']))
    const huge = patch('front', 0)
    huge.value.event.batch.patches[0]!.text = '\u20ac'.repeat(90 * 1024)
    await outbox.push(huge)
    expect(conn.sent[0]?.message).toEqual({
      kind: 'json',
      value: { type: 'resync', sessionId: 'front', seq: 1 },
    })
    const next = patch('front', 42)
    next.value.event.batch.seq = 2
    await outbox.push(next)
    expect(conn.sent[1]?.message).toEqual(next)
  })

  it('coalesces queued resyncs by session without losing a higher sequence', async () => {
    const conn = fakeConnection()
    const outbox = new Outbox({ acks: true, dropped: () => {}, overflowed: () => {} })
    outbox.showSessions(new Set(['a', 'b']))
    for (const [id, seq] of [
      ['a', 1],
      ['b', 1],
      ['a', 3],
      ['a', 2],
    ] as const) {
      const next = patch(id, 300 * 1024)
      next.value.event.batch.seq = seq
      await outbox.push(next)
    }
    outbox.attach(conn.connection)
    expect(conn.sent.map((item) => item.message)).toEqual([
      { kind: 'json', value: { type: 'resync', sessionId: 'a', seq: 3 } },
      { kind: 'json', value: { type: 'resync', sessionId: 'b', seq: 1 } },
    ])
  })

  it('replaces only queued expiry snapshots across a visible session resync', async () => {
    const outbox = new Outbox({ acks: true, dropped: () => {}, overflowed: () => {} })
    outbox.attach(fakeConnection().connection)
    outbox.showSessions(new Set(['a']))
    await outbox.push(expiry('received'))
    outbox.detach()

    const settings = (n: number): ChannelMessage => ({
      kind: 'json',
      value: { type: 'event', event: { type: 'settings.changed', settings: { n } } },
    })
    const recovery = expiry('', ['group'])
    const permission = attention({ kind: 'permission', sessionId: 'a' })
    const ended = attention({ kind: 'turn-ended', sessionId: 'a' })
    await outbox.push(expiry('overdue'))
    await outbox.push(settings(1))
    await outbox.push(recovery)
    await outbox.push(permission)
    await outbox.push(patch('a', 300 * 1024))
    await outbox.push(settings(2))
    await outbox.push(expiry(''))
    await outbox.push(ended)
    await outbox.push(expiry(''))

    const resumed = fakeConnection()
    outbox.attach(resumed.connection, 1)
    expect(resumed.sent.map(({ message }) => message)).toEqual([
      { kind: 'json', value: { type: 'resync', sessionId: 'a', seq: 1 } },
      settings(1),
      recovery,
      permission,
      settings(2),
      ended,
      expiry(''),
    ])
  })

  it('keeps the global resync and the latest expiry after queue overflow', async () => {
    const dropped: number[] = []
    const outbox = new Outbox({
      acks: true,
      dropped: (count) => dropped.push(count),
      overflowed: () => {},
    })
    outbox.attach(fakeConnection().connection)
    outbox.detach()
    await outbox.push(expiry('overdue'))
    for (let i = 0; i < OUTBOX_LIMITS.queued; i++) await outbox.push(patch(String(i), 1))
    expect(dropped).toEqual([OUTBOX_LIMITS.queued])
    await outbox.push(expiry(''))
    await outbox.push(expiry(''))

    const resumed = fakeConnection()
    outbox.attach(resumed.connection)
    expect(resumed.sent.map(({ message }) => message)).toEqual([
      { kind: 'json', value: { type: 'resync' } },
      expiry(''),
    ])
  })

  it('keeps patches intact without visibility reports or resync support', async () => {
    for (const acks of [false, true]) {
      const conn = fakeConnection()
      const outbox = new Outbox({ acks, dropped: () => {}, overflowed: () => {} })
      outbox.attach(conn.connection)
      if (!acks) outbox.showSessions(new Set())
      const large = patch('old', 300 * 1024)
      const sent = outbox.push(large)
      expect(conn.sent[0]?.message).toEqual(large)
      conn.sent[0]!.resolve()
      await sent
    }
  })

  it('removes queued large patches on leaving a session but preserves replay', async () => {
    const conn = fakeConnection()
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1 },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection)
    outbox.showSessions(new Set(['a']))
    const first = patch('a', 96 * 1024)
    await outbox.push(first)
    const second = patch('a', 96 * 1024)
    second.value.event.batch.seq = 2
    await outbox.push(second)
    outbox.showSessions(new Set())
    outbox.detach()
    const resumed = fakeConnection()
    outbox.attach(resumed.connection)
    expect(resumed.sent[0]?.message).toEqual(first)
    outbox.ack(1)
    expect(resumed.sent).toHaveLength(1)
    outbox.showSessions(new Set(['a']))
    expect(resumed.sent[1]?.message).toEqual({
      kind: 'json',
      value: { type: 'resync', sessionId: 'a', seq: 2 },
    })
  })

  it('keeps small hidden deltas in order without merging them into a bulk message', async () => {
    const conn = fakeConnection()
    const outbox = new Outbox({ acks: true, dropped: () => {}, overflowed: () => {} })
    outbox.showSessions(new Set())
    const first = patch('a', 40 * 1024)
    const second = patch('a', 40 * 1024)
    second.value.event.batch.seq = 2
    await outbox.push(first)
    await outbox.push(second)
    const merged = patch('b', 80 * 1024)
    await outbox.push({
      kind: 'json',
      value: {
        type: 'event',
        event: { type: 'session.patches', batch: { ...merged.value.event.batch, from: 1, seq: 2 } },
      },
    })
    outbox.attach(conn.connection)
    expect(conn.sent.map((item) => item.message)).toEqual([first, second])
    outbox.showSessions(new Set(['b']))
    expect(conn.sent[2]?.message).toEqual({
      kind: 'json',
      value: { type: 'resync', sessionId: 'b', seq: 2 },
    })
  })

  it('sends desktop signals immediately with both byte windows full', async () => {
    const conn = fakeConnection()
    const small = patch('small', 1)
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlightBytes: 1024,
        highPriorityReserveBytes: Buffer.byteLength(JSON.stringify(small.value)),
        smallMessageBytes: 512,
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)
    await outbox.push(patch('large', 2048))
    await outbox.push(small)
    await outbox.push(patch('waiting', 1))
    expect(conn.sent).toHaveLength(2)

    const signals = [
      { type: 'p2p.answer', id: 'a', sdp: 'answer' },
      { type: 'p2p.candidate', id: 'a', candidate: 'candidate', mid: '0' },
      { type: 'p2p.close', id: 'a', reason: 'timeout' },
      { type: 'rd.prepared' },
      { type: 'computer.live.status' },
    ]
    // No ACK or timer tick should be needed to dispatch the signals.
    for (const value of signals) await outbox.push({ kind: 'json', value })
    expect(conn.sent.slice(2).map((item) => item.message)).toEqual(
      signals.map((value) => ({ kind: 'json', value })),
    )
  })

  it('keeps smaller candidates and close behind a blocked answer', async () => {
    const conn = fakeConnection()
    const outbox = new Outbox({
      acks: true,
      limits: { inFlightBytes: 1024, controlPriorityReserveBytes: 128 },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)
    await outbox.push(patch('large', 2048))
    const signals = [
      { type: 'p2p.answer', id: 'a', sdp: 'x'.repeat(256) },
      { type: 'p2p.candidate', id: 'a', candidate: 'candidate', mid: '0' },
      { type: 'p2p.close', id: 'a' },
    ]
    for (const value of signals) await outbox.push({ kind: 'json', value })
    expect(conn.sent).toHaveLength(1)
    outbox.ack(1)
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual(
      signals.map((value) => ({ kind: 'json', value })),
    )
  })

  it('returns signaling credit on ack so queued candidates can go', async () => {
    const conn = fakeConnection()
    const answer = { type: 'p2p.answer', id: 'a', sdp: 'x'.repeat(200) }
    const candidate = { type: 'p2p.candidate', id: 'a', candidate: 'candidate', mid: '0' }
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlightBytes: 1024,
        highPriorityReserveBytes: 2048,
        smallMessageBytes: 2048,
        controlPriorityReserveBytes: Buffer.byteLength(JSON.stringify(answer)),
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // Keep a second unacked message occupying inFlightBytes so ack(1) frees only signaling credit.
    await outbox.push({ kind: 'json', value: answer })
    await outbox.push(patch('fill', 1024))
    await outbox.push({ kind: 'json', value: candidate })
    expect(conn.sent).toHaveLength(2)

    outbox.ack(1)
    expect(conn.sent).toHaveLength(3)
    expect(conn.sent[2]!.message).toEqual({ kind: 'json', value: candidate })
  })

  it('holds later signaling for an ack once signaling credit is full', async () => {
    const conn = fakeConnection()
    const answer = { type: 'p2p.answer', id: 'a', sdp: 'x'.repeat(120) }
    const firstCandidate = { type: 'p2p.candidate', id: 'a', candidate: 'cand-1', mid: '0' }
    const secondCandidate = { type: 'p2p.candidate', id: 'a', candidate: 'cand-2', mid: '0' }
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlightBytes: 1024,
        controlPriorityReserveBytes:
          Buffer.byteLength(JSON.stringify(answer)) +
          Buffer.byteLength(JSON.stringify(firstCandidate)),
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    await outbox.push(patch('large', 2048))
    await outbox.push({ kind: 'json', value: answer })
    await outbox.push({ kind: 'json', value: firstCandidate })
    await outbox.push({ kind: 'json', value: secondCandidate })
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: answer },
      { kind: 'json', value: firstCandidate },
    ])

    outbox.ack(1)
    expect(conn.sent).toHaveLength(4)
    expect(conn.sent[3]!.message).toEqual({ kind: 'json', value: secondCandidate })
  })

  it('按 inFlightBytes 限流，允许高优小消息越过排队大快照且严守同会话补丁不越过自身回答', async () => {
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlight: 16,
        inFlightBytes: 1024,
        highPriorityReserveBytes: 2048,
        smallMessageBytes: 512,
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // 1. 通道空闲时单条超限大块流消息仍可立即发出，占满普通字节窗口
    await outbox.push({ kind: 'bytes', stream: 1, data: new Uint8Array(2048) })
    expect(conn.sent).toHaveLength(1)

    // 2. 窗口满了，大回答（> smallMessageBytes）一次也只放一条：先来的发出，s-A 的大快照留在队列中等待 ack
    const bigAnswer = { type: 'response', id: 9, result: { blob: 'w'.repeat(2000) } }
    await outbox.push(
      { kind: 'json', value: bigAnswer },
      { kind: 'answer', method: 'sessions.list', startedAt: 90 },
    )
    expect(conn.sent).toHaveLength(2)
    const bigSnapshotA = { type: 'response', id: 10, result: { blob: 'x'.repeat(2000) } }
    await outbox.push(
      { kind: 'json', value: bigSnapshotA },
      { kind: 'answer', method: 'sessions.open', sessionId: 's-A', startedAt: 100 },
    )
    expect(conn.sent).toHaveLength(2)

    // 3. 入队会话 s-A 自己的小补丁：虽然是高优小消息，但绝不能越过队列前面尚未发出的 s-A 回答
    const patchA = {
      type: 'event',
      event: {
        type: 'session.patches',
        batch: {
          sessionId: 's-A',
          seq: 1,
          patches: [{ op: 'entry.appendText', id: 'a1', text: 'A' }],
        },
      },
    }
    await outbox.push(
      { kind: 'json', value: patchA },
      { kind: 'live', eventType: 'session.patches', sessionId: 's-A', startedAt: 110 },
    )
    expect(conn.sent).toHaveLength(2)

    // 4. 入队会话 s-B 的小补丁、权限等待摘要和小 RPC 回答：必须立即越过 s-A 大快照借高优预留窗口发出
    const patchB = {
      type: 'event',
      event: {
        type: 'session.patches',
        batch: {
          sessionId: 's-B',
          seq: 1,
          patches: [{ op: 'entry.appendText', id: 'b1', text: 'B' }],
        },
      },
    }
    const permSummary = {
      type: 'event',
      event: {
        type: 'session.summary',
        summary: { id: 's-C', permissionCount: 1, attention: 'permission' },
      },
    }
    const fastAnswer = { type: 'response', id: 11, result: { ok: true } }

    await outbox.push(
      { kind: 'json', value: patchB },
      { kind: 'live', eventType: 'session.patches', sessionId: 's-B', startedAt: 120 },
    )
    await outbox.push({ kind: 'json', value: permSummary })
    await outbox.push(
      { kind: 'json', value: fastAnswer },
      { kind: 'answer', method: 'permissions.respond', sessionId: 's-C', startedAt: 130 },
    )

    expect(conn.sent).toHaveLength(5)
    expect(conn.sent.slice(2).map((item) => item.message)).toEqual([
      { kind: 'json', value: patchB },
      { kind: 'json', value: permSummary },
      { kind: 'json', value: fastAnswer },
    ])

    // 5. 设备确认前 5 条释放普通字节窗口后，s-A 大快照先发出，紧接着才是 s-A 的补丁
    outbox.ack(5)
    expect(conn.sent).toHaveLength(7)
    expect(conn.sent[5]!.message).toEqual({ kind: 'json', value: bigSnapshotA })
    expect(conn.sent[6]!.message).toEqual({ kind: 'json', value: patchA })
  })

  it('排队总字节超出 queuedBytes 上限时丢弃积压补丁并下发 resync', async () => {
    const conn = fakeConnection(0)
    const droppedCounts: number[] = []
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlight: 1,
        inFlightBytes: 256,
        queued: 100,
        queuedBytes: 500,
        mergedBytes: 128,
      },
      dropped: (count) => droppedCounts.push(count),
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // 先占满 inFlight 窗口
    await outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: null } })
    expect(conn.sent).toHaveLength(1)

    // 连续推入多条不同会话补丁触发按字节溢出（条数远低于 queued=100）
    for (let i = 1; i <= 4; i++) {
      await outbox.push({
        kind: 'json',
        value: {
          type: 'event',
          event: {
            type: 'session.patches',
            batch: {
              sessionId: `s-${i}`,
              seq: 1,
              patches: [{ op: 'entry.appendText', id: 'e1', text: 'z'.repeat(180) }],
            },
          },
        },
      })
    }

    expect(droppedCounts.length).toBeGreaterThan(0)
    expect(droppedCounts.reduce((sum, count) => sum + count, 0)).toBe(4)
    outbox.ack(1)
    expect(conn.sent).toHaveLength(2)
    expect(conn.sent[1]!.message).toEqual({ kind: 'json', value: { type: 'resync' } })
  })

  it('checks the byte limit after merging patches, and asks for one resync', async () => {
    const conn = fakeConnection(0)
    const dropped: number[] = []
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1, queued: 100, queuedBytes: 2000, mergedBytes: 1500 },
      dropped: (count) => dropped.push(count),
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)
    await outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: null } })

    const patches = (sessionId: string, seq: number, text: string): ChannelMessage => ({
      kind: 'json',
      value: {
        type: 'event',
        event: {
          type: 'session.patches',
          batch: { sessionId, seq, patches: [{ op: 'entry.appendText', id: 'e1', text }] },
        },
      },
    })
    // Two batches wait below the limit, and only merging into them goes past it.
    await outbox.push(patches('s-1', 1, 'a'.repeat(500)))
    await outbox.push(patches('s-2', 1, 'b'.repeat(500)))
    await outbox.push(patches('s-1', 2, 'c'.repeat(300)))
    expect(dropped).toEqual([])
    await outbox.push(patches('s-2', 2, 'd'.repeat(300)))
    expect(dropped).toEqual([2])

    // What comes after it waits behind the resync and merges as before.
    await outbox.push(patches('s-1', 3, 'e'))
    await outbox.push(patches('s-1', 4, 'f'))
    expect(dropped).toEqual([2])
    outbox.ack(1)
    outbox.ack(2)
    expect(conn.sent.slice(1).map((item) => item.message)).toMatchObject([
      { value: { type: 'resync' } },
      { value: { event: { batch: { sessionId: 's-1', from: 3, seq: 4 } } } },
    ])
  })

  it('keeps only the latest queued browser.tabs event per session on enqueue without overflowing while keeping distinct sessions separate', async () => {
    const conn = fakeConnection(0)
    const dropped: number[] = []
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1, queued: 2 },
      dropped: (count) => dropped.push(count),
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // Occupy the single in-flight slot so subsequent events queue.
    await outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: null } })
    expect(conn.sent).toHaveLength(1)

    const s1First = {
      type: 'event',
      event: {
        type: 'browser.tabs',
        sessionId: 's1',
        tabs: [
          {
            id: 't1',
            url: 'https://example.com/a',
            title: 'A',
            active: true,
            by: 'user',
            allowed: false,
          },
        ],
      },
    }
    const s1Latest = {
      type: 'event',
      event: {
        type: 'browser.tabs',
        sessionId: 's1',
        tabs: [
          {
            id: 't1',
            url: 'https://example.com/b',
            title: 'B',
            active: true,
            by: 'user',
            allowed: false,
          },
        ],
      },
    }
    const s2Event = {
      type: 'event',
      event: {
        type: 'browser.tabs',
        sessionId: 's2',
        tabs: [],
      },
    }

    await outbox.push({ kind: 'json', value: s1First })
    await outbox.push({ kind: 'json', value: s2Event })
    await outbox.push({ kind: 'json', value: s1Latest })
    // 入队时已对同 stateKey 去重，队列始终不超出上限、不触发 overflow 丢弃告警。
    expect(dropped).toEqual([])

    outbox.ack(1)
    outbox.ack(2)
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: s2Event },
      { kind: 'json', value: s1Latest },
    ])
  })

  it('leaves the list revision out of a summary sent ahead of earlier changes', async () => {
    const conn = fakeConnection()
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1 },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)
    const summary = (id: string, rev: number, permissionCount: number): ChannelMessage => ({
      kind: 'json',
      value: {
        type: 'event',
        event: { type: 'session.summary', summary: { id, permissionCount }, rev },
      },
    })
    await outbox.push(summary('first', 1, 0))
    await outbox.push(summary('earlier', 2, 0))
    await outbox.push(summary('waiting', 3, 1))
    await outbox.push(summary('later', 4, 0))
    for (let received = 1; received <= 3; received++) outbox.ack(received)

    const events = conn.sent.map(
      ({ message }) =>
        (message as { value: { event: { summary: { id: string }; rev?: number } } }).value.event,
    )
    expect(events.map((event) => [event.summary.id, event.rev])).toEqual([
      ['first', 1],
      ['waiting', undefined],
      ['earlier', 2],
      ['later', 4],
    ])
  })

  it('coalesces repeated queued session.summary updates by stateKey while preserving newer causal order', async () => {
    const conn = fakeConnection(0)
    const dropped: number[] = []
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1, queued: 64 },
      dropped: (count) => dropped.push(count),
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // 占满唯一的 inFlight 槽位
    await outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: null } })

    const sumA1 = {
      type: 'event',
      event: { type: 'session.summary', summary: { id: 'sA', status: 'running', updatedAt: 1 } },
    }
    const sumB1 = {
      type: 'event',
      event: { type: 'session.summary', summary: { id: 'sB', status: 'running', updatedAt: 2 } },
    }
    const sumA2 = {
      type: 'event',
      event: { type: 'session.summary', summary: { id: 'sA', status: 'running', updatedAt: 3 } },
    }
    const sumA3 = {
      type: 'event',
      event: { type: 'session.summary', summary: { id: 'sA', status: 'ready', updatedAt: 4 } },
    }

    await outbox.push({ kind: 'json', value: sumA1 })
    await outbox.push({ kind: 'json', value: sumB1 })
    await outbox.push({ kind: 'json', value: sumA2 })
    await outbox.push({ kind: 'json', value: sumA3 })
    expect(dropped).toEqual([])

    outbox.ack(1)
    outbox.ack(2)
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: sumB1 },
      { kind: 'json', value: sumA3 },
    ])
  })

  it('never lets a high-priority permission summary or session.removed overtake an earlier session.summary revision', async () => {
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlight: 16,
        inFlightBytes: 1024,
        highPriorityReserveBytes: 4096,
        smallMessageBytes: 256,
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // Occupy the normal byte window so queued messages compete for the high-priority reserve.
    await outbox.push({ kind: 'bytes', stream: 1, data: new Uint8Array(2048) })
    expect(conn.sent).toHaveLength(1)

    // Enqueue a normal-priority session.summary (exceeds smallMessageBytes) with rev 100 (session A finished -> closed).
    const endedA = {
      type: 'event',
      event: {
        type: 'session.summary',
        rev: 100,
        summary: {
          id: 'sA',
          status: 'closed',
          permissionCount: 0,
          attention: 'none',
          title: 'x'.repeat(300),
        },
      },
    }
    // Enqueue a permission-waiting summary (rev 101) and a session.removed (rev 102) after rev 100.
    const permB = {
      type: 'event',
      event: {
        type: 'session.summary',
        rev: 101,
        summary: {
          id: 'sB',
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
        },
      },
    }
    const removedC = {
      type: 'event',
      event: { type: 'session.removed', rev: 102, sessionId: 'sC' },
    }

    await outbox.push({ kind: 'json', value: endedA })
    await outbox.push({ kind: 'json', value: permB })
    await outbox.push({ kind: 'json', value: removedC })

    // Neither rev 101 nor rev 102 may jump ahead of rev 100, or a disconnect would poison the client's delta cursor.
    expect(conn.sent).toHaveLength(1)

    // Once the normal window opens, all three list events arrive in strict rev order: 100 -> 101 -> 102.
    outbox.ack(1)
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: endedA },
      { kind: 'json', value: permB },
      { kind: 'json', value: removedC },
    ])
  })

  it('lets small turn-end session.summary and permission summary bypass bulk snapshots in rev order', async () => {
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlight: 16,
        inFlightBytes: 1024,
        highPriorityReserveBytes: 4096,
        smallMessageBytes: 512,
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // Interactive snapshots use the long-answer lane even above the bulk threshold.
    // Occupy that lane so both summaries must pass a queued sessions.open.
    await outbox.push(
      { kind: 'json', value: { type: 'response', id: 1, result: { blob: 'x'.repeat(2048) } } },
      { kind: 'answer', method: 'sessions.open', sessionId: 's-first', startedAt: 90 },
    )
    const bulkSnapshot = { type: 'response', id: 2, result: { blob: 'y'.repeat(70_000) } }
    const closedA = {
      type: 'event',
      event: {
        type: 'session.summary',
        rev: 200,
        summary: { id: 'sA', status: 'closed', permissionCount: 0, attention: 'none' },
      },
    }
    const permB = {
      type: 'event',
      event: {
        type: 'session.summary',
        rev: 201,
        summary: {
          id: 'sB',
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
        },
      },
    }

    await outbox.push(
      { kind: 'json', value: bulkSnapshot },
      { kind: 'answer', method: 'sessions.open', sessionId: 's-other', startedAt: 100 },
    )
    await outbox.push({ kind: 'json', value: closedA })
    await outbox.push({ kind: 'json', value: permB })

    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: closedA },
      { kind: 'json', value: permB },
    ])
  })

  it('does not hold list events behind a New session summary that has no rev', async () => {
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlight: 16,
        inFlightBytes: 1024,
        highPriorityReserveBytes: 4096,
        smallMessageBytes: 256,
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)
    await outbox.push({ kind: 'bytes', stream: 1, data: new Uint8Array(2048) })

    // A New session page's summary lists the agent's commands, so it is over smallMessageBytes and
    // waits. It has no rev and moves no delta cursor.
    const prepared = {
      type: 'event',
      event: {
        type: 'session.summary',
        summary: {
          id: 'sNew',
          status: 'idle',
          permissionCount: 0,
          attention: 'none',
          prepared: { commands: [{ name: 'review', description: 'x'.repeat(300) }] },
        },
      },
    }
    const permB = {
      type: 'event',
      event: {
        type: 'session.summary',
        rev: 101,
        summary: {
          id: 'sB',
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
        },
      },
    }
    const removedC = {
      type: 'event',
      event: { type: 'session.removed', rev: 102, sessionId: 'sC' },
    }

    await outbox.push({ kind: 'json', value: prepared })
    await outbox.push({ kind: 'json', value: permB })
    await outbox.push({ kind: 'json', value: removedC })

    // The permission request and the removal go at once, still in rev order.
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: permB },
      { kind: 'json', value: removedC },
    ])

    outbox.ack(1)
    expect(conn.sent.slice(3).map((item) => item.message)).toEqual([
      { kind: 'json', value: prepared },
    ])
  })

  it('coalesces queued providers.changed and per-agent agentProviders.changed events', async () => {
    const conn = fakeConnection(0)
    const dropped: number[] = []
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1, queued: 64 },
      dropped: (count) => dropped.push(count),
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    await outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: null } })

    const prov1 = { type: 'event', event: { type: 'providers.changed' } }
    const bindCodex1 = {
      type: 'event',
      event: { type: 'agentProviders.changed', agentId: 'codex' },
    }
    const bindClaude = {
      type: 'event',
      event: { type: 'agentProviders.changed', agentId: 'claude-code' },
    }
    const prov2 = { type: 'event', event: { type: 'providers.changed' } }
    const bindCodex2 = {
      type: 'event',
      event: { type: 'agentProviders.changed', agentId: 'codex' },
    }

    await outbox.push({ kind: 'json', value: prov1 })
    await outbox.push({ kind: 'json', value: bindCodex1 })
    await outbox.push({ kind: 'json', value: bindClaude })
    await outbox.push({ kind: 'json', value: prov2 })
    await outbox.push({ kind: 'json', value: bindCodex2 })
    expect(dropped).toEqual([])

    outbox.ack(1)
    outbox.ack(2)
    outbox.ack(3)
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: bindClaude },
      { kind: 'json', value: prov2 },
      { kind: 'json', value: bindCodex2 },
    ])
  })
})

describe('States waiting for a slow device', () => {
  const json = (value: unknown) => ({ kind: 'json' as const, value })
  /** A Bot's whole state, about as long as a host sends it. */
  const changed = (id: string, activeCount: number) =>
    json({
      type: 'event',
      event: { type: 'bot.changed', bot: { id, activeCount, roleMarkdown: 'r'.repeat(5_400) } },
    })
  const removed = (botId: string) => json({ type: 'event', event: { type: 'bot.removed', botId } })

  /** An outbox whose device has yet to acknowledge a first message, so all others wait. */
  async function heldUp() {
    const conn = fakeConnection()
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1 },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection)
    await outbox.push(json({ type: 'response', id: 1, result: null }))
    return {
      outbox,
      /** All that waited, as the device gets it once the line is clear. */
      release: () => {
        for (let received = 1; received <= conn.sent.length; received++) outbox.ack(received)
        return conn.sent.slice(1).map((item) => item.message)
      },
    }
  }

  it('sends only the newest of a hundred states of a Bot', async () => {
    const { outbox, release } = await heldUp()
    for (let count = 1; count <= 100; count++) await outbox.push(changed('bot-a', count))
    expect(release()).toEqual([changed('bot-a', 100)])
  })

  it('keeps the newest state of each of two Bots that change in turn', async () => {
    const { outbox, release } = await heldUp()
    for (let count = 1; count <= 10; count++) {
      await outbox.push(changed('bot-a', count))
      await outbox.push(changed('bot-b', -count))
    }
    expect(release()).toEqual([changed('bot-a', 10), changed('bot-b', -10)])
  })

  it('leaves nothing older to bring back a Bot removed right after it changed', async () => {
    const { outbox, release } = await heldUp()
    await outbox.push(changed('bot-a', 1))
    await outbox.push(changed('bot-b', 1))
    await outbox.push(changed('bot-a', 2))
    await outbox.push(removed('bot-a'))
    expect(release()).toEqual([changed('bot-b', 1), removed('bot-a')])
  })

  it('tells of a new Bot before its first work', async () => {
    const { outbox, release } = await heldUp()
    const work = (status: string) =>
      json({
        type: 'event',
        event: { type: 'bot.request', request: { id: 'req-1', botId: 'bot-a', status } },
      })
    await outbox.push(changed('bot-a', 0))
    await outbox.push(work('queued'))
    for (let count = 1; count <= 10; count++) await outbox.push(changed('bot-a', count))
    await outbox.push(work('running'))
    await outbox.push(changed('bot-a', 11))
    expect(release()).toEqual([
      changed('bot-a', 0),
      work('queued'),
      work('running'),
      changed('bot-a', 11),
    ])
  })

  it('keeps session content from waiting behind old states at 20 KB/s', async () => {
    const conn = fakeConnection()
    const written: OutboxWriteTiming[] = []
    let clock = 0
    const outbox = new Outbox({
      acks: true,
      now: () => clock,
      dropped: () => {},
      overflowed: () => {},
      onWritten: (timing) => written.push(timing),
    })
    outbox.attach(conn.connection)

    let arrived = 0
    let carried = 0
    /** The line carries one message after another, each acknowledged as its last byte arrives. */
    async function pass(ms: number) {
      clock += ms
      carried += ms * 20
      for (let item = conn.sent[arrived]; item; item = conn.sent[arrived]) {
        if (item.message.kind !== 'json') throw new Error('Expected JSON')
        const size = Buffer.byteLength(JSON.stringify(item.message.value))
        if (carried < size) return
        carried -= size
        item.resolve()
        await Promise.resolve()
        outbox.ack(++arrived)
      }
      carried = 0
    }

    // The Bot says its state ten times a second, almost three times what the line carries.
    let count = 0
    const work = async () => {
      await outbox.push(changed('bot-a', ++count))
      await pass(100)
    }
    for (let i = 0; i < 200; i++) await work()
    // Long output, past the size of the small messages that may go ahead of others.
    const output = json({
      type: 'event',
      event: {
        type: 'session.patches',
        batch: {
          sessionId: 's-1',
          seq: 1,
          patches: [{ op: 'entry.appendText', id: 'a', text: 'x'.repeat(24 * 1024) }],
        },
      },
    })
    await outbox.push(output, {
      kind: 'live',
      eventType: 'session.patches',
      sessionId: 's-1',
      startedAt: clock,
    })
    while (written.length === 0) await work()

    expect(written[0]!.sendStartedAt - written[0]!.enqueuedAt).toBeLessThan(2_000)
    await pass(10_000)
    expect(conn.sent.at(-1)!.message).toEqual(changed('bot-a', count))
  })

  it('sends only the newest of each other state that says everything', async () => {
    const { outbox, release } = await heldUp()
    const states = (n: number) =>
      [
        { type: 'settings.changed', settings: { n } },
        { type: 'sync.changed', state: { n } },
        { type: 'bot.channelsChanged', channels: [n] },
        { type: 'bot.memoryProposals', botId: 'bot-a', proposals: [n] },
        { type: 'bot.memoryProposals', botId: 'bot-b', proposals: [n] },
        { type: 'market.mcpCheckChanged', serverId: 'server-1', check: { n } },
        { type: 'market.mcpToolsChanged', serverId: 'server-1', changes: { n } },
        { type: 'autofix.changed', watch: { prUrl: 'https://example.com/pull/1', n } },
        { type: 'projects.deepScanProgress', progress: { scanId: 'scan-1', n } },
      ].map((event) => json({ type: 'event', event }))
    for (const n of [1, 2, 3]) for (const state of states(n)) await outbox.push(state)
    expect(release()).toEqual(states(3))
  })

  /** What the session list says of a session that waits for approval while its subagents work. */
  const waits = (rev: number, step = rev) =>
    json({
      type: 'event',
      event: { type: 'session.summary', rev, summary: { id: 's-1', permissionCount: 1, step } },
    })
  const opened = json({ type: 'response', id: 2, result: 'r'.repeat(20_000) })

  // An answer may hold what was as it came: nothing newer goes before it, nor older after it.
  it.each([
    { about: 'another session', sessionId: 's-2', comes: [waits(1, 3), opened, waits(3)] },
    { about: 'the session', sessionId: 's-1', comes: [opened, waits(2, 3), waits(3)] },
    { about: 'all sessions', sessionId: undefined, comes: [opened, waits(2, 3), waits(3)] },
  ])(
    'tells first, with its newest state, that a session waits beside an answer about $about',
    async ({ sessionId, comes }) => {
      const { outbox, release } = await heldUp()
      await outbox.push(waits(1))
      await outbox.push(opened, {
        kind: 'answer',
        method: 'sessions.open',
        sessionId,
        startedAt: 0,
      })
      await outbox.push(waits(2))
      await outbox.push(waits(3))
      expect(release()).toEqual(comes)
    },
  )

  it('keeps recovery records and other alerts while replacing queued expiry snapshots', async () => {
    const { outbox, release } = await heldUp()
    const recovery = expiry('', ['group'])
    const permission = attention({ kind: 'permission', sessionId: 's' })
    const ended = attention({ kind: 'turn-ended', sessionId: 's' })
    await outbox.push(expiry('first'))
    await outbox.push(permission)
    await outbox.push(recovery)
    await outbox.push(expiry('next', []))
    await outbox.push(ended)
    await outbox.push(expiry(''))
    expect(release()).toEqual([permission, recovery, ended, expiry('')])
  })

  it('resumes with the latest queued expiry snapshot and preserves cumulative receipts', async () => {
    const outbox = new Outbox({ acks: true, dropped: () => {}, overflowed: () => {} })
    const first = fakeConnection()
    outbox.attach(first.connection)
    await outbox.push(expiry('received'))
    expect(first.sent).toHaveLength(1)
    outbox.detach()
    await outbox.push(expiry('overdue'))
    await outbox.push(expiry(''))
    await outbox.push(expiry(''))
    const resumed = fakeConnection()
    outbox.attach(resumed.connection, 1)
    expect(resumed.sent.map(({ message }) => message)).toEqual([expiry('')])
    expect(outbox.canResume(2)).toBe(true)
    expect(outbox.canResume(3)).toBe(false)
    outbox.ack(2)
    expect(outbox.canResume(1)).toBe(false)
  })

  it('keeps word of a moved provider ahead of later provider changes', async () => {
    const { outbox, release } = await heldUp()
    const moved = json({
      type: 'event',
      event: { type: 'providers.changed', moved: { fromId: 'before', toId: 'after' } },
    })
    const plain = json({ type: 'event', event: { type: 'providers.changed' } })
    await outbox.push(moved)
    for (let i = 0; i < 3; i++) await outbox.push(plain)
    expect(release()).toEqual([moved, plain])
  })
})

describe('What a slow line carries first', () => {
  /** A message as the tests know it, and when it came. */
  interface Arrival {
    name: string
    at: number
    size: number
    rev?: number
    batch?: { sessionId: string; from?: number; seq: number }
  }

  const json = (value: object) => ({ kind: 'json' as const, value })
  const bytes = (length: number) => ({
    kind: 'bytes' as const,
    stream: 2,
    data: new Uint8Array(length),
  })
  const event = (value: object) => json({ type: 'event', event: value })
  const bot = (id: string, length = 100) =>
    event({ type: 'bot.changed', bot: { id, roleMarkdown: 'r'.repeat(length) } })
  const summary = (id: string, rev: number, length = 100, attention?: 'permission') =>
    event({ type: 'session.summary', rev, summary: { id, title: 't'.repeat(length), attention } })
  const patches = (sessionId: string, seq: number, length: number) =>
    event({
      type: 'session.patches',
      batch: {
        sessionId,
        seq,
        patches: [{ op: 'entry.appendText', id: 'e', text: 'x'.repeat(length) }],
      },
    })
  const answer = (id: number, length: number) =>
    json({ type: 'response', id, result: 'r'.repeat(length) })
  const to = (method: string, sessionId?: string): OutboxTrace => ({
    kind: 'answer',
    method,
    startedAt: 0,
    ...(sessionId ? { sessionId } : {}),
  })

  function arrival(message: ChannelMessage, at = 0): Arrival {
    if (message.kind === 'bytes') return { name: 'bytes', at, size: message.data.length }
    const { type, id, event } = message.value as {
      type: string
      id?: number
      event?: {
        type: string
        rev?: number
        bot?: { id: string }
        summary?: { id: string; attention?: string }
        batch?: Arrival['batch']
      }
    }
    const size = Buffer.byteLength(JSON.stringify(message.value))
    const batch = event?.batch
    if (batch) {
      const { sessionId, seq, from = seq } = batch
      return { name: `${sessionId} ${from}-${seq}`, at, size, batch }
    }
    const { bot, summary, rev } = event ?? {}
    const words = event ? [event.type, (bot ?? summary)?.id, summary?.attention] : [type, id]
    return { name: words.join(' ').trim(), at, size, rev }
  }

  /** What a device gets, one by one, of what waited while it had yet to acknowledge something. */
  it.each<{
    rule: string
    waiting: [ChannelMessage, OutboxTrace?][]
    order: string[]
    queued?: number
  }>([
    {
      rule: 'sends a page after the patches from before it',
      waiting: [[patches('open', 1, 20_000)], [answer(1, 100), to('sessions.page', 'open')]],
      order: ['open 1-1', 'response 1'],
    },
    {
      rule: 'sends the patches a page waits for ahead of the rest',
      waiting: [
        [bot('a', 4000)],
        [patches('hidden', 1, 20_000)],
        [answer(1, 100), to('sessions.entry', 'hidden')],
      ],
      order: ['hidden 1-1', 'response 1', 'bot.changed a'],
    },
    {
      rule: 'merges no patches from before a snapshot with those from after it',
      waiting: [
        [patches('open', 1, 100)],
        [answer(1, 20_000), to('sessions.open', 'open')],
        [patches('open', 2, 100)],
      ],
      order: ['response 1', 'open 1-1', 'open 2-2'],
    },
    {
      rule: 'keeps the answers about one session in order',
      waiting: [
        [answer(1, 20_000), to('sessions.open', 'open')],
        [answer(2, 100), to('sessions.setMode', 'open')],
      ],
      order: ['response 1', 'response 2'],
    },
    {
      rule: 'lets no event pass an answer from before it',
      waiting: [
        [answer(1, 20_000), to('sessions.prepare')],
        [answer(2, 20_000), to('sessions.list')],
        [summary('a', 1)],
      ],
      order: ['response 1', 'response 2', 'session.summary a'],
    },
    {
      rule: 'keeps the states of the session list in order when an answer holds one',
      waiting: [
        [answer(1, 20_000), to('sessions.open', 'open')],
        [answer(2, 20_000), to('sessions.open', 'a')],
        [summary('a', 1)],
        [summary('b', 2)],
      ],
      order: ['response 1', 'response 2', 'session.summary a', 'session.summary b'],
    },
    {
      rule: 'sends what no one waits for after all that came before it',
      waiting: [[summary('a', 1, 20_000)], [summary('b', 2, 20_000)], [bot('c')]],
      order: ['session.summary a', 'session.summary b', 'bot.changed c'],
    },
    {
      rule: 'sends all that is short in the list ahead of what no one waits for',
      waiting: [[bot('c')], [summary('a', 1)], [summary('b', 2)]],
      order: ['session.summary a', 'session.summary b', 'bot.changed c'],
    },
    {
      rule: 'opens a stream before it sends its bytes',
      waiting: [
        [answer(1, 20_000), to('sessions.list')],
        [answer(2, 20_000), to('sessions.open', 'open')],
        [json({ type: 'response.stream', id: 3, stream: 2 }), to('sessions.open', 'open')],
        [bytes(100)],
      ],
      order: ['response 1', 'response 2', 'response.stream 3', 'bytes'],
    },
    {
      rule: 'has a phone fetch a session again before it sends what came later',
      waiting: [
        [answer(1, 10_000), to('sessions.list')],
        [patches('open', 1, 300_000)],
        [patches('open', 2, 100)],
      ],
      order: ['response 1', 'resync', 'open 2-2'],
    },
    {
      rule: 'has it fetch the session again after the answers from before',
      waiting: [
        [answer(1, 20_000), to('sessions.open', 'open')],
        [answer(2, 100), to('sessions.setMode', 'open')],
        [patches('open', 1, 300_000)],
      ],
      order: ['response 1', 'response 2', 'resync'],
    },
    {
      rule: 'keeps a long list of Bots among their events',
      waiting: [[bot('a')], [answer(1, 20_000), to('bots.list')], [bot('b')]],
      order: ['bot.changed a', 'response 1', 'bot.changed b'],
    },
    {
      rule: 'keeps the end of a streamed list of Bots there too',
      waiting: [
        [bot('a')],
        [bot('b')],
        [json({ type: 'response.stream', id: 1, stream: 2 }), to('bots.list')],
        [bytes(10)],
        [json({ type: 'stream.end', stream: 2 })],
      ],
      order: ['response.stream 1', 'bytes', 'bot.changed a', 'bot.changed b', 'stream.end'],
    },
    {
      rule: 'sends all of the open session ahead of its state in the list',
      waiting: [
        [summary('open', 1)],
        [patches('open', 1, 20_000)],
        [summary('a', 2)],
        [patches('open', 2, 100)],
      ],
      order: ['open 1-2', 'session.summary open', 'session.summary a'],
    },
    {
      rule: 'tells first, and once, that a session waits for approval',
      waiting: [
        [patches('open', 1, 20_000)],
        [summary('a', 1)],
        [summary('b', 2, 100, 'permission')],
        [summary('c', 3)],
        [summary('b', 4, 100, 'permission')],
        [summary('b', 5, 100, 'permission')],
      ],
      order: [
        'session.summary a',
        'session.summary b permission',
        'open 1-1',
        'session.summary c',
        'session.summary b permission',
      ],
    },
    {
      rule: 'tells of no approval that is over',
      waiting: [
        [patches('open', 1, 20_000)],
        [summary('a', 1, 100, 'permission')],
        [summary('b', 2)],
        [summary('a', 3, 100, 'permission')],
        [summary('a', 4)],
      ],
      order: ['open 1-1', 'session.summary b', 'session.summary a'],
    },
    {
      rule: 'tells of an approval even when so much waits that patches go',
      queued: 3,
      waiting: [
        [summary('a', 1, 100, 'permission')],
        [summary('b', 2)],
        [summary('a', 3, 100, 'permission')],
        [patches('open', 1, 100)],
      ],
      order: [
        'resync',
        'session.summary a permission',
        'session.summary b',
        'session.summary a permission',
      ],
    },
  ])('$rule', ({ waiting, order, queued = 1024 }) => {
    const { connection, sent } = fakeConnection()
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1, queued },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(connection)
    outbox.setFront(new Set(['open']))
    outbox.showSessions(new Set(['open']))
    void outbox.push(answer(0, 1), to('sessions.show'))
    for (const [message, trace] of waiting) void outbox.push(message, trace)
    for (let received = 1; received <= sent.length; received++) outbox.ack(received)
    expect(sent.slice(1).map(({ message }) => arrival(message).name)).toEqual(order)
  })

  /**
   * What a device gets once it is back, in order, of what was on its way when its connection went
   * and of what came since.
   */
  it.each<{
    rule: string
    lost: [ChannelMessage, OutboxTrace?][]
    since: [ChannelMessage, OutboxTrace?][]
    order: string[]
  }>([
    {
      rule: 'sends the newest of a state alone',
      lost: [[bot('a')], [bot('b')]],
      since: [[bot('a')]],
      order: ['bot.changed b', 'bot.changed a'],
    },
    {
      rule: 'tells of a new Bot before its first work',
      lost: [[bot('a')], [event({ type: 'bot.request', request: { botId: 'a' } })]],
      since: [[bot('a')]],
      order: ['bot.changed a', 'bot.request', 'bot.changed a'],
    },
    {
      rule: 'merges patches from after an answer into none from before it',
      lost: [[patches('open', 1, 100)], [answer(1, 100), to('sessions.open', 'open')]],
      since: [[patches('open', 2, 100)]],
      order: ['response 1', 'open 1-1', 'open 2-2'],
    },
    {
      rule: 'sends an older page behind the patches of its session',
      lost: [[bot('a')], [patches('hidden', 1, 100)]],
      since: [[answer(1, 100), to('sessions.page', 'hidden')]],
      order: ['hidden 1-1', 'response 1', 'bot.changed a'],
    },
    {
      rule: 'sends the session on screen first',
      lost: [[bot('a')], [patches('hidden', 1, 100)], [patches('open', 1, 100)]],
      since: [[patches('open', 2, 100)]],
      order: ['open 1-2', 'bot.changed a', 'hidden 1-1'],
    },
    {
      rule: 'goes on with a file',
      lost: [[json({ type: 'response.stream', id: 1, stream: 2 }), to('files.read')], [bytes(100)]],
      since: [[bytes(100)], [json({ type: 'stream.end', stream: 2 })]],
      order: ['response.stream 1', 'bytes', 'bytes', 'stream.end'],
    },
    {
      rule: 'tells first that a session waits for approval',
      lost: [[patches('open', 1, 100)], [summary('a', 1, 100, 'permission')], [summary('b', 2)]],
      since: [[summary('a', 3, 100, 'permission')]],
      order: [
        'session.summary a permission',
        'open 1-1',
        'session.summary b',
        'session.summary a permission',
      ],
    },
  ])('after a break $rule', ({ lost, since, order }) => {
    const last = fakeConnection()
    const outbox = new Outbox({ acks: true, dropped: () => {}, overflowed: () => {} })
    outbox.attach(last.connection)
    outbox.setFront(new Set(['open']))
    for (const [message, trace] of lost) void outbox.push(message, trace)
    expect(last.sent).toHaveLength(lost.length)
    outbox.detach()
    for (const [message, trace] of since) void outbox.push(message, trace)
    const { connection, sent } = fakeConnection()
    outbox.attach(connection)
    expect(sent.map(({ message }) => arrival(message).name)).toEqual(order)
    expect(outbox.canResume(order.length)).toBe(true)
    expect(outbox.canResume(order.length + 1)).toBe(false)
    outbox.ack(order.length)
    expect(outbox.buffered()).toBe(0)
  })

  /**
   * A line of 15 KB a second, 350 ms there and back, on a clock of its own. Its device acknowledges
   * as `Acknowledger` does, and counts nothing that comes on a connection it gave up.
   */
  function slowLine() {
    let now = 0
    let free = 0
    let received = 0
    let acked = 0
    let connections = 0
    const arrivals: Arrival[] = []
    const due: { at: number; run: () => void }[] = []
    const after = (ms: number, run: () => void) => {
      const at = now + ms
      const next = due.findIndex((item) => item.at > at)
      due.splice(next < 0 ? due.length : next, 0, { at, run })
    }
    /** Does it later, unless the connection went meanwhile. */
    const onThis = (ms: number, run: () => void) => {
      const connection = connections
      after(ms, () => connection === connections && run())
    }
    const acknowledge = () => {
      const count = (acked = received)
      onThis(175, () => outbox.ack(count))
    }
    const outbox = new Outbox({
      acks: true,
      now: () => now,
      dropped: () => {},
      overflowed: () => {},
    })
    const connect = () => {
      connections++
      free = now
      acked = received
      const channel: OutboxConnection['channel'] = {
        send: (message) => {
          free = Math.max(free, now) + arrival(message).size / 15.36
          onThis(free - now + 175, () => {
            arrivals.push(arrival(message, now))
            const before = acked
            if (received++ === before) onThis(ACK_MS, () => acked === before && acknowledge())
            if (received - before === ACK_EVERY) acknowledge()
          })
          return Promise.resolve()
        },
      }
      const transport = { buffered: () => 0, drained: () => Promise.resolve() }
      outbox.attach({ channel, transport }, received)
    }
    connect()
    const run = (ms: number) => {
      const end = now + ms
      while (due[0] && due[0].at <= end) {
        const item = due.shift()!
        now = item.at
        item.run()
      }
      now = end
    }
    const every = (ms: number, run: () => void) =>
      after(ms, () => {
        run()
        every(ms, run)
      })
    return {
      outbox,
      arrivals,
      after,
      every,
      run,
      /** The connection goes, and after `ms` the device is back on another. */
      leave: (ms: number) => {
        connections++
        outbox.detach()
        run(ms)
        connect()
      },
      /** How long it takes until something comes, or 60 s when it does not. */
      wait: (found: (arrival: Arrival) => boolean): number => {
        const [start, from] = [now, arrivals.length]
        while (now < start + 60_000 && !arrivals.slice(from).some(found)) run(10)
        return now - start
      },
    }
  }

  /** One that is 3 MB behind with what no one waits for and more of it coming, which shows `open`. */
  function busyLine() {
    const line = slowLine()
    void line.outbox.push(answer(0, 1), to('sessions.show'))
    line.outbox.setFront(new Set(['open']))
    line.run(1000)
    let count = 0
    const state = () => {
      const id = `${count++}`
      const work = { id, botId: 'bot', text: 'w'.repeat(4000) }
      const states = [
        bot(id, 4000),
        event({ type: 'bot.request', request: work }),
        summary(id, count, 4000),
        patches(`hidden-${id}`, 1, 4000),
      ]
      void line.outbox.push(states[count % 4]!)
    }
    for (let i = 0; i < 800; i++) state()
    line.every(400, state)
    line.run(20_000)
    return line
  }

  /** A file comes, whose bytes wait for the ones before them as those of a download do. */
  function download({ outbox, every }: ReturnType<typeof slowLine>) {
    every(50, () => {
      while (outbox.buffered() <= outbox.highWater()) void outbox.push(bytes(4096))
    })
  }

  /** One whose user watches `open` say more than it carries while twenty others work. */
  function workingLine() {
    const line = slowLine()
    line.outbox.setFront(new Set(['open']))
    download(line)
    const asking = new Set<string>()
    let rev = 0
    const change = (id: string) =>
      void line.outbox.push(summary(id, ++rev, 2500, asking.has(id) ? 'permission' : undefined))
    for (let i = 0; i < 20; i++) {
      line.after(50 * i, () => line.every(1000, () => change(`s-${i}`)))
    }
    let seq = 0
    line.every(100, () => void line.outbox.push(patches('open', ++seq, 4000)))
    line.run(20_000)
    return {
      ...line,
      /** The session waits for approval, or no longer does. Its state goes on changing. */
      ask: (id: string, waits = true) => {
        if (waits) asking.add(id)
        else asking.delete(id)
        change(id)
      },
      /** What came of `open` from an arrival on: its bytes, and the longest it had nothing. */
      watched: (from: number) => {
        const open = line.arrivals.slice(from).filter(({ batch }) => batch?.sessionId === 'open')
        return {
          size: open.reduce((sum, { size }) => sum + size, 0),
          pause: Math.max(...open.slice(1).map(({ at }, i) => at - open[i]!.at)),
        }
      },
    }
  }

  it('tells within 3 s that a session waits for approval or no longer does', () => {
    const line = workingLine()
    const from = line.arrivals.length
    for (let i = 0; i < 20; i++) {
      const [id, state] = [`s-${i}`, `session.summary s-${i}`]
      line.run(2000 + 170 * i)
      line.ask(id)
      expect(line.wait(({ name }) => name === `${state} permission`)).toBeLessThan(3000)
      line.run(3000)
      line.ask(id, false)
      expect(line.wait(({ name }) => name === state)).toBeLessThan(3000)
    }
    expect(line.watched(from).pause).toBeLessThan(3000)
    // A device takes the revision of a state as how far its list is complete.
    const revs = line.arrivals.flatMap(({ rev }) => rev ?? [])
    expect(revs).toEqual([...revs].sort((a, b) => a - b))
  })

  // KB of `open` in a minute, of 900 the line carries. It is 750 when no session waits.
  it.each([
    { sessions: 'five sessions wait for approval', turns: false, least: 700 },
    { sessions: 'five sessions ask for approval again and again', turns: true, least: 280 },
  ])('leaves the open session and a click their part while $sessions', ({ turns, least }) => {
    const line = workingLine()
    let waits = false
    const turn = () => {
      waits = !waits || !turns
      for (let i = 0; i < 5; i++) line.ask(`s-${4 * i}`, waits)
    }
    turn()
    if (turns) line.every(2500, turn)
    line.run(5000)
    const from = line.arrivals.length
    line.run(60_000)
    expect(line.watched(from).size).toBeGreaterThan(least * 1024)
    expect(line.watched(from).pause).toBeLessThan(3000)
    void line.outbox.push(answer(1, 32 * 1024), to('sessions.open', 'a'))
    expect(line.wait(({ name }) => name === 'response 1')).toBeLessThan(6000)
    void line.outbox.push(answer(2, 500), to('settings.get'))
    expect(line.wait(({ name }) => name === 'response 2')).toBeLessThan(2000)
  })

  // Wherever the line is between two acknowledgements.
  it.each([0, 170, 340, 510, 680])('brings a 32 KB answer within 3 s (%i ms)', (moment) => {
    const line = busyLine()
    line.run(moment)
    void line.outbox.push(answer(1, 32 * 1024), to('sessions.prepare'))
    expect(line.wait(({ name }) => name === 'response 1')).toBeLessThan(3000)
  })

  it.each([0, 170, 340, 510, 680])(
    'brings the open session a long piece and short ones within 5 s (%i ms)',
    (moment) => {
      const line = busyLine()
      line.run(moment)
      void line.outbox.push(patches('open', 1, 40 * 1024))
      for (let seq = 2; seq <= 6; seq++) {
        line.after(100 * seq, () => void line.outbox.push(patches('open', seq, 800)))
      }
      const last = ({ batch }: Arrival) => batch?.sessionId === 'open' && batch.seq === 6
      expect(line.wait(last)).toBeLessThan(5000)
      const seqs = line.arrivals.flatMap(({ batch }) => {
        if (batch?.sessionId !== 'open') return []
        const { seq, from = seq } = batch
        return Array.from({ length: seq - from + 1 }, (_, i) => from + i)
      })
      expect(seqs).toEqual([1, 2, 3, 4, 5, 6])
    },
  )

  it('sees that a line is slow before much is on its way', () => {
    const line = slowLine()
    // A little more than it carries, of twenty sessions.
    let rev = 0
    line.every(160, () => void line.outbox.push(summary(`s-${++rev % 20}`, rev, 2900)))
    line.run(10_000)
    void line.outbox.push(answer(1, 24 * 1024), to('sessions.open', 's-1'))
    expect(line.wait(({ name }) => name === 'response 1')).toBeLessThan(3000)
  })

  it('takes one late acknowledgement for a lost packet', () => {
    const { connection } = fakeConnection()
    let now = 0
    const outbox = new Outbox({
      acks: true,
      now: () => now,
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(connection)
    void outbox.push(bot('a', 1000))
    now = 5000
    outbox.ack(1)
    expect(outbox.highWater()).toBe(64 * 1024)
  })

  it('answers a phone that is back before it gets what it lost', () => {
    const line = slowLine()
    for (let i = 0; i < 40; i++) void line.outbox.push(bot(`${i}`, 4000))
    line.run(1000)
    line.leave(60_000)
    line.run(350)
    void line.outbox.push(answer(1, 24 * 1024), to('sessions.open', 'open'))
    expect(line.wait(({ name }) => name === 'response 1')).toBeLessThan(5000)
    line.run(60_000)
    const states = line.arrivals.map(({ name }) => name).filter((name) => name !== 'response 1')
    expect(states).toEqual(Array.from({ length: 40 }, (_, i) => `bot.changed ${i}`))
  })

  it('answers within 5 s while the open session has 200 KB to catch up on', () => {
    const line = busyLine()
    for (let seq = 1; seq <= 40; seq++) void line.outbox.push(patches('open', seq, 5000))
    line.run(1000)
    void line.outbox.push(answer(1, 32 * 1024), to('sessions.prepare'))
    expect(line.wait(({ name }) => name === 'response 1')).toBeLessThan(5000)
  })

  it('lets no session on screen keep another there waiting', () => {
    const line = busyLine()
    line.outbox.setFront(new Set(['open', 'beside']))
    let seq = 0
    line.every(100, () => void line.outbox.push(patches('open', ++seq, 2000)))
    line.run(5000)
    void line.outbox.push(patches('beside', 1, 500))
    expect(line.wait(({ batch }) => batch?.sessionId === 'beside')).toBeLessThan(10_000)
  })

  it('has a file come in small pieces once the line has shown to be slow', () => {
    expect(slowLine().outbox.highWater()).toBe(128 * 1024)
    expect(busyLine().outbox.highWater()).toBe(16 * 1024)
  })

  it('sends a short answer ahead of a long one that waits', () => {
    const line = busyLine()
    void line.outbox.push(answer(1, 32 * 1024), to('sessions.prepare'))
    void line.outbox.push(answer(2, 32 * 1024), to('sessions.list'))
    void line.outbox.push(answer(3, 500), to('settings.get'))
    line.wait(({ name }) => name === 'response 2')
    const answers = line.arrivals.filter(({ name }) => name.startsWith('response'))
    expect(answers.map(({ name }) => name)).toEqual([
      'response 0',
      'response 1',
      'response 3',
      'response 2',
    ])
  })

  it('answers a click while ten longer answers wait', () => {
    const line = busyLine()
    for (let id = 1; id <= 10; id++) {
      void line.outbox.push(answer(id, 9 * 1024), to('projects.list'))
    }
    line.run(500)
    void line.outbox.push(answer(11, 500), to('settings.get'))
    expect(line.wait(({ name }) => name === 'response 11')).toBeLessThan(3000)
  })

  it('gives a longer answer its turn while clicks never stop', () => {
    const line = busyLine()
    let id = 1
    line.every(20, () => void line.outbox.push(answer(++id, 500), to('settings.get')))
    line.run(1000)
    void line.outbox.push(answer(1, 12 * 1024), to('projects.list'))
    expect(line.wait(({ name }) => name === 'response 1')).toBeLessThan(10_000)
  })

  it('keeps every kind moving while someone never stops clicking', () => {
    const line = busyLine()
    download(line)
    let seq = 0
    line.every(5000, () => void line.outbox.push(patches('open', ++seq, 20_000)))
    // Three long answers wait at any time.
    let asked = 0
    line.every(50, () => {
      const answered = line.arrivals.filter(({ name }) => name.startsWith('response')).length - 1
      while (asked < answered + 3) {
        void line.outbox.push(answer(++asked, 32 * 1024), to('sessions.list'))
      }
    })
    line.run(20_000)
    const from = line.arrivals.length
    line.run(60_000)
    const sizes: Record<string, number> = {}
    for (const { name, size } of line.arrivals.slice(from)) {
      const kind = name.split(/[ -]/)[0]!
      sizes[kind] = (sizes[kind] ?? 0) + size
    }
    const { response, open, bytes: file, 'session.summary': list, ...rest } = sizes
    // The answers still get most of the 900 KB the line carries meanwhile, and a file no more than
    // the states and the hidden sessions behind it.
    expect(response).toBeGreaterThan(450 * 1024)
    expect(open).toBeGreaterThan(45 * 1024)
    expect(Object.keys(rest).sort()).toEqual(['bot.changed', 'bot.request', 'hidden'])
    for (const size of [list!, Object.values(rest).reduce((sum, size) => sum + size)]) {
      expect(size).toBeGreaterThan(file! / 2)
    }
  })

  it('gives a long answer its turn, its bytes between its header and its end', () => {
    const line = busyLine()
    const header = { type: 'response.stream', id: 1, stream: 2, size: 50 * 4096 }
    void line.outbox.push(json(header), to('sessions.open', 'open'))
    let left = 50
    line.every(50, () => {
      while (left > 0 && line.outbox.buffered() <= line.outbox.highWater()) {
        void line.outbox.push(bytes(4096))
        if (--left === 0) void line.outbox.push(json({ type: 'stream.end', stream: 2 }))
      }
    })
    expect(line.wait(({ name }) => name === 'stream.end')).toBeLessThan(60_000)
    expect(
      line.arrivals.map(({ name }) => name).filter((name) => /stream|bytes/.test(name)),
    ).toEqual(['response.stream 1', ...Array<string>(50).fill('bytes'), 'stream.end'])
  })
})

describe('Outbox order of terminal messages', () => {
  const data = (id: string, n: number) => ({
    type: 'event',
    event: { type: 'terminal.data', id, data: `${n}`.repeat(90 * 1024) },
  })
  const answer = (id: number, result: unknown = null) => ({ type: 'response', id, result })

  /** What is written, in order, when each message is acknowledged only once the rest waits. */
  async function written(messages: { value: unknown; method?: string; terminalId?: string }[]) {
    const conn = fakeConnection()
    const outbox = new Outbox({
      acks: true,
      limits: { inFlightBytes: 512 * 1024 },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)
    for (const { value, method, terminalId } of messages) {
      await outbox.push(
        { kind: 'json', value },
        method ? { kind: 'answer', method, terminalId, startedAt: 0 } : undefined,
      )
    }
    for (let acked = 1; acked <= messages.length; acked++) outbox.ack(acked)
    return conn.sent.map(({ message }) => messages.findIndex((m) => m.value === valueOf(message)))
  }
  const valueOf = (message: ChannelMessage) => (message.kind === 'json' ? message.value : null)
  const backlog = (id: string) => Array.from({ length: 7 }, (_, n) => ({ value: data(id, n) }))
  const replay = { replay: 'x', cols: 80, rows: 24 }

  it('keeps the answer to terminals.attach behind the output before it', async () => {
    const attach = { value: answer(1, replay), method: 'terminals.attach', terminalId: 'a' }
    expect(await written([...backlog('a'), attach, { value: data('a', 8) }])).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ])
  })

  it('keeps failed answers, new terminals and lists behind the events they follow', async () => {
    const failed = { type: 'error', id: 1, error: { code: 'not_found', message: 'Gone' } }
    for (const late of [
      { value: failed, method: 'terminals.attach', terminalId: 'a' },
      { value: answer(1, { id: 'a' }), method: 'terminals.create' },
      { value: answer(1, []), method: 'terminals.list' },
    ]) {
      expect(await written([...backlog('a'), late])).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    }
  })

  it("lets answers about anything else pass a terminal's output", async () => {
    for (const early of [
      { value: answer(1, replay), method: 'terminals.attach', terminalId: 'b' },
      { value: answer(1), method: 'sessions.send' },
    ]) {
      // With START_WINDOW = 128 KiB, only the first 90 KiB terminal.data fits in flight; the
      // unrelated answer jumps ahead of the rest immediately.
      expect(await written([...backlog('a'), early])).toEqual([0, 7, 1, 2, 3, 4, 5, 6])
    }
  })

  it('prioritizes sessions.open answers ahead of queued bulk files.list and background patches', async () => {
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlight: 16,
        inFlightBytes: 128 * 1024,
        highPriorityReserveBytes: 64 * 1024,
        smallMessageBytes: 16 * 1024,
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // An unreported set of visible sessions would put every patch in the foreground.
    outbox.setFront(new Set(['main-1']))

    // Occupy the in-flight byte window so subsequent messages queue.
    await outbox.push({ kind: 'bytes', stream: 1, data: new Uint8Array(128 * 1024) })
    expect(conn.sent).toHaveLength(1)

    // Queue a large bulk files.list answer and a large bulk background subagent patch batch.
    const bulkFiles = { type: 'response', id: 2, result: { entries: 'f'.repeat(80 * 1024) } }
    const bulkSubPatch = {
      type: 'event',
      event: {
        type: 'session.patches',
        batch: {
          sessionId: 'sub-1',
          seq: 1,
          patches: [{ op: 'entry.appendText', id: 'a1', text: 'p'.repeat(80 * 1024) }],
        },
      },
    }
    const openMain = { type: 'response', id: 3, result: { entries: 'm'.repeat(80 * 1024) } }
    await outbox.push(
      { kind: 'json', value: bulkFiles },
      { kind: 'answer', method: 'files.list', startedAt: 10 },
    )
    await outbox.push(
      { kind: 'json', value: bulkSubPatch },
      { kind: 'live', eventType: 'session.patches', sessionId: 'sub-1', startedAt: 11 },
    )
    await outbox.push(
      { kind: 'json', value: openMain },
      { kind: 'answer', method: 'sessions.open', sessionId: 'main-1', startedAt: 12 },
    )

    // Acknowledge the first frame: sessions.open must be sent ahead of files.list and sub-1's bulk patch.
    outbox.ack(1)
    expect(conn.sent[1]!.message).toEqual({ kind: 'json', value: openMain })
  })

  it('prioritizes streamed sessions.open bytes ahead of queued bulk files.list stream chunks while keeping stream order', async () => {
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: {
        inFlight: 16,
        inFlightBytes: 64 * 1024,
        highPriorityReserveBytes: 64 * 1024,
        smallMessageBytes: 16 * 1024,
      },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // Occupy the in-flight byte window.
    await outbox.push({ kind: 'bytes', stream: 99, data: new Uint8Array(64 * 1024) })

    // Enqueue a streamed files.list (stream 2) and a streamed sessions.open (stream 4).
    const filesHeader = { type: 'response.stream', id: 10, stream: 2, size: 64 * 1024 }
    const openHeader = { type: 'response.stream', id: 11, stream: 4, size: 64 * 1024 }
    const filesChunk = new Uint8Array(32 * 1024).fill(1)
    const openChunk1 = new Uint8Array(32 * 1024).fill(2)
    const openChunk2 = new Uint8Array(32 * 1024).fill(3)

    await outbox.push(
      { kind: 'json', value: filesHeader },
      { kind: 'answer', method: 'files.list', startedAt: 1 },
    )
    await outbox.push({ kind: 'bytes', stream: 2, data: filesChunk })
    await outbox.push({ kind: 'json', value: { type: 'stream.end', stream: 2 } })

    await outbox.push(
      { kind: 'json', value: openHeader },
      { kind: 'answer', method: 'sessions.open', sessionId: 'main-1', startedAt: 2 },
    )
    await outbox.push({ kind: 'bytes', stream: 4, data: openChunk1 })
    await outbox.push({ kind: 'bytes', stream: 4, data: openChunk2 })
    await outbox.push({ kind: 'json', value: { type: 'stream.end', stream: 4 } })

    // Headers went via high-priority reserve; ack them plus the initial frame so byte chunks drain.
    outbox.ack(3)
    const sentAfterHeaders = conn.sent.slice(3).map((item) => item.message)
    expect(sentAfterHeaders[0]).toEqual({ kind: 'bytes', stream: 4, data: openChunk1 })
    expect(sentAfterHeaders[1]).toEqual({ kind: 'bytes', stream: 4, data: openChunk2 })

    // Ack stream 4's two chunks: stream.end for stream 4 arrives strictly after its chunks and before files.list's chunk.
    outbox.ack(5)
    expect(conn.sent[5]!.message).toEqual({
      kind: 'json',
      value: { type: 'stream.end', stream: 4 },
    })
    expect(conn.sent[6]!.message).toEqual({ kind: 'bytes', stream: 2, data: filesChunk })
  })
})

describe('Outbox hard byte ceiling for non-patch messages', () => {
  it('calls overflowed when unacked non-patch responses exceed the hard queued byte ceiling', async () => {
    let overflowed = 0
    const dropped: number[] = []
    const outbox = new Outbox({
      acks: true,
      dropped: (count) => dropped.push(count),
      overflowed: () => {
        overflowed++
      },
    })

    const chunk = 'x'.repeat(1024 * 1024)
    for (let i = 1; i <= 40 && overflowed === 0; i++) {
      await outbox.push({
        kind: 'json',
        value: { type: 'response', id: i, result: { data: chunk } },
      })
    }

    expect(overflowed).toBe(1)
    expect(dropped).toEqual([])
  })

  it('drops patches instead of overflowing when overflowBytesAt stays capped below the hard ceiling', async () => {
    let overflowed = 0
    const dropped: number[] = []
    const outbox = new Outbox({
      acks: true,
      dropped: (count) => dropped.push(count),
      overflowed: () => {
        overflowed++
      },
    })

    // Queue 20 MiB of non-patch responses: old doubling would push overflowBytesAt to 40 MiB (> 32 MiB).
    const responseChunk = 'r'.repeat(1024 * 1024)
    for (let i = 1; i <= 20; i++) {
      await outbox.push({
        kind: 'json',
        value: { type: 'response', id: i, result: { data: responseChunk } },
      })
    }
    expect(overflowed).toBe(0)

    // Now push 16 MiB of droppable patches (each in its own session so they do not merge):
    // overflow() must still run and drop the patches rather than calling overflowed().
    const patchChunk = 'p'.repeat(512 * 1024)
    for (let i = 1; i <= 32; i++) {
      await outbox.push({
        kind: 'json',
        value: {
          type: 'event',
          event: {
            type: 'session.patches',
            batch: {
              sessionId: `s-${i}`,
              seq: 1,
              patches: [{ op: 'entry.appendText', id: 'e1', text: patchChunk }],
            },
          },
        },
      })
    }

    expect(overflowed).toBe(0)
    expect(dropped.reduce((sum, count) => sum + count, 0)).toBeGreaterThan(0)
  })

  it('still delivers a single large valid message that exceeds queuedBytes', async () => {
    let overflowed = 0
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      dropped: () => {},
      overflowed: () => {
        overflowed++
      },
    })
    outbox.attach(conn.connection, 0)

    const bigResponse = {
      type: 'response',
      id: 1,
      result: { data: 'b'.repeat(12 * 1024 * 1024) },
    }
    await outbox.push({ kind: 'json', value: bigResponse })

    expect(overflowed).toBe(0)
    expect(conn.sent).toHaveLength(1)
    expect(conn.sent[0]!.message).toEqual({ kind: 'json', value: bigResponse })
  })

  it('delivers a single valid message above custom keptBytes even with a resync marker, then overflows on a second', async () => {
    let overflowed = 0
    const dropped: number[] = []
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1, queuedBytes: 256, keptBytes: 512 },
      dropped: (count) => dropped.push(count),
      overflowed: () => {
        overflowed++
      },
    })
    outbox.attach(conn.connection, 0)

    // Occupy the single in-flight slot.
    await outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: null } })

    // One large response (> keptBytes) alone in queue must survive, even after a patch drops to resync.
    const big = { type: 'response', id: 2, result: { data: 'a'.repeat(800) } }
    await outbox.push({ kind: 'json', value: big })
    await outbox.push({
      kind: 'json',
      value: {
        type: 'event',
        event: {
          type: 'session.patches',
          batch: {
            sessionId: 's-1',
            seq: 1,
            patches: [{ op: 'entry.appendText', id: 'e1', text: 'x' }],
          },
        },
      },
    })
    expect(overflowed).toBe(0)
    expect(dropped).toEqual([1])

    // Acking delivers the large response and the resync without disconnecting.
    outbox.ack(1)
    outbox.ack(2)
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: big },
      { kind: 'json', value: { type: 'resync' } },
    ])

    // Two non-patch responses exceeding keptBytes trigger overflowed.
    outbox.detach()
    await outbox.push({
      kind: 'json',
      value: { type: 'response', id: 3, result: { data: 'b'.repeat(400) } },
    })
    expect(overflowed).toBe(0)
    await outbox.push({
      kind: 'json',
      value: { type: 'response', id: 4, result: { data: 'c'.repeat(400) } },
    })
    expect(overflowed).toBe(1)
  })

  it('caps overflowAt at kept so droppable patches are purged before hitting kept', async () => {
    let overflowed = 0
    const dropped: number[] = []
    const outbox = new Outbox({
      acks: true,
      limits: { queued: 4, kept: 10 },
      dropped: (count) => dropped.push(count),
      overflowed: () => {
        overflowed++
      },
    })

    // Queue 7 non-patch responses: uncapped doubling would push overflowAt to 14 (> kept=10).
    for (let i = 1; i <= 7; i++) {
      await outbox.push({ kind: 'json', value: { type: 'response', id: i, result: i } })
    }
    expect(overflowed).toBe(0)

    // Pushing 6 droppable patches must still trigger overflow() rather than calling overflowed().
    for (let i = 1; i <= 6; i++) {
      await outbox.push({
        kind: 'json',
        value: {
          type: 'event',
          event: {
            type: 'session.patches',
            batch: {
              sessionId: `s-${i}`,
              seq: 1,
              patches: [{ op: 'entry.appendText', id: 'e1', text: 'p' }],
            },
          },
        },
      })
    }
    expect(overflowed).toBe(0)
    expect(dropped.reduce((sum, count) => sum + count, 0)).toBeGreaterThan(0)
  })

  it('coalesces agentInbox.changed muted snapshots separately from item events', async () => {
    const conn = fakeConnection(0)
    const outbox = new Outbox({
      acks: true,
      limits: { inFlight: 1 },
      dropped: () => {},
      overflowed: () => {},
    })
    outbox.attach(conn.connection, 0)

    // Hold inFlight slot with a first response.
    await outbox.push({ kind: 'json', value: { type: 'response', id: 1, result: { ok: true } } })
    await outbox.push({
      kind: 'json',
      value: {
        type: 'event',
        event: { type: 'agentInbox.changed', muted: [{ kind: 'session', id: 's1' }] },
      },
    })
    await outbox.push({
      kind: 'json',
      value: {
        type: 'event',
        event: { type: 'agentInbox.changed', item: { id: 'ibx-1' } },
      },
    })
    await outbox.push({
      kind: 'json',
      value: {
        type: 'event',
        event: { type: 'agentInbox.changed', muted: [] },
      },
    })

    outbox.ack(1)
    outbox.ack(2)
    outbox.ack(3)

    const sentEvents = conn.sent
      .slice(1)
      .map((s) =>
        s.message.kind === 'json' ? (s.message.value as { event?: unknown }).event : null,
      )
    expect(sentEvents).toEqual([
      { type: 'agentInbox.changed', item: { id: 'ibx-1' } },
      { type: 'agentInbox.changed', muted: [] },
    ])
  })

  it('paces a 4 MiB stream by the adaptive window and resumes on ACKs', async () => {
    const conn = fakeConnection()
    const outbox = new Outbox({ acks: true, dropped: () => {}, overflowed: () => {} })
    outbox.attach(conn.connection)
    const frame = new Uint8Array(64 * 1024)
    const frames = 66
    for (let i = 0; i < frames; i++) {
      await outbox.push({ kind: 'bytes', stream: 2, data: frame })
    }
    expect(conn.sent).toHaveLength(2)
    for (let i = 0; i < frames; i++) {
      expect(conn.sent.length).toBeGreaterThan(i)
      expect((conn.sent.length - i) * frame.length).toBeLessThanOrEqual(OUTBOX_LIMITS.inFlightBytes)
      conn.sent[i]!.resolve()
      outbox.ack(i + 1)
    }
    expect(conn.sent).toHaveLength(frames)
    expect(outbox.buffered()).toBe(0)
  })
})
