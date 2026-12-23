import { describe, expect, it } from 'vitest'
import type { ChannelMessage } from '@shared/remote/channel'
import { Outbox, type OutboxConnection, type OutboxWriteTiming } from './outbox'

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
    expect(before.writeMs).toBeGreaterThan(350)
    expect(before.queuedBytes).toBeGreaterThan(4 * 1024 * 1024)
    expect(before.queueMs).toBeGreaterThan(3500)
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

    // 2. 此时普通窗口已满：入队会话 s-A 的大快照回答（> smallMessageBytes）应留在队列中等待 ack
    const bigSnapshotA = { type: 'response', id: 10, result: { blob: 'x'.repeat(2000) } }
    await outbox.push(
      { kind: 'json', value: bigSnapshotA },
      { kind: 'answer', method: 'sessions.open', sessionId: 's-A', startedAt: 100 },
    )
    expect(conn.sent).toHaveLength(1)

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
    expect(conn.sent).toHaveLength(1)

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

    expect(conn.sent).toHaveLength(4)
    expect(conn.sent.slice(1).map((item) => item.message)).toEqual([
      { kind: 'json', value: patchB },
      { kind: 'json', value: permSummary },
      { kind: 'json', value: fastAnswer },
    ])

    // 5. 设备确认前 4 条释放普通字节窗口后，s-A 大快照先发出，紧接着才是 s-A 的补丁
    outbox.ack(4)
    expect(conn.sent).toHaveLength(6)
    expect(conn.sent[4]!.message).toEqual({ kind: 'json', value: bigSnapshotA })
    expect(conn.sent[5]!.message).toEqual({ kind: 'json', value: patchA })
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

    await outbox.push({ kind: 'bytes', stream: 1, data: new Uint8Array(2048) })
    const bulkSnapshot = { type: 'response', id: 2, result: { blob: 'y'.repeat(2000) } }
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
