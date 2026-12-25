import { describe, expect, it } from 'vitest'
import { ALREADY_ANSWERED } from './agent-host'
import {
  OVERVIEW_ACTION_WINDOW_MS,
  beginTrackedOverviewAnswer,
  classifyOverviewAnswerError,
  createOverviewAnswerTracker,
  reconcileOverviewAnswer,
  reconcileTrackedOverviewAnswerTimeout,
  reconcileTrackedOverviewAnswers,
  resolveOverviewAnswer,
  resolveOverviewSettledOutcome,
  resolveTrackedOverviewAnswer,
  startOverviewAnswer,
} from './overview-own-answer'
import { PortRequestError } from './port-rpc'

interface SampleItem {
  key: string
  hint?: 'allowed' | 'denied'
}

describe('Overview own-answer reconciliation', () => {
  it('settles with undo and done record when own answer succeeds even if host outcome carries own deviceName', () => {
    const item: SampleItem = { key: 'sess-1:entry-1', hint: 'allowed' }
    const started = startOverviewAnswer({ key: item.key, attemptId: 1, item, now: 1_000 })

    // RPC succeeds first while the item is still in the live list.
    const afterRpc = resolveOverviewAnswer(started, {
      attemptId: 1,
      resolution: 'succeeded',
      now: 1_050,
    })
    expect(afterRpc.action).toBe('wait')
    if (afterRpc.action !== 'wait') throw new Error('expected wait')
    expect(afterRpc.next.resolution).toBe('succeeded')
    expect(afterRpc.timeoutMs).toBeNull()

    // List removes the item; the settled entry carries our own paired/web device name.
    const afterList = reconcileOverviewAnswer(afterRpc.next, {
      inList: false,
      now: 1_120,
    })
    expect(afterList).toEqual({
      action: 'settle',
      item,
      reason: 'succeeded',
      next: null,
    })

    expect(
      resolveOverviewSettledOutcome({ kind: 'allowed', deviceName: 'Safari on Mac' }, item.hint),
    ).toEqual({ kind: 'allowed', deviceName: null })
  })

  it('discards with no undo or done record when another device answered first', () => {
    const item: SampleItem = { key: 'sess-1:entry-2', hint: 'allowed' }
    const started = startOverviewAnswer({ key: item.key, attemptId: 1, item, now: 2_000 })
    const err = new PortRequestError({
      code: 'not_found',
      message: 'Already answered',
      data: {
        reason: ALREADY_ANSWERED,
        device: { id: 'dev-phone', name: 'iPhone' },
      },
    })

    const resolution = classifyOverviewAnswerError(err)
    expect(resolution).toBe('answered_elsewhere')

    const afterRpc = resolveOverviewAnswer(started, {
      attemptId: 1,
      resolution,
      now: 2_040,
    })
    expect(afterRpc).toEqual({
      action: 'discard',
      reason: 'answered_elsewhere',
      next: null,
    })

    // Subsequent list removal finds nothing pending to settle.
    const afterList = reconcileOverviewAnswer(afterRpc.next, {
      inList: false,
      now: 2_080,
    })
    expect(afterList).toEqual({ action: 'none', next: null })
  })

  it('distinguishes two devices with identical names by own RPC result rather than deviceName', () => {
    const sharedName = 'MacBook Pro'
    const itemA: SampleItem = { key: 'sess-1:entry-same-name', hint: 'allowed' }
    const itemB: SampleItem = { key: 'sess-1:entry-same-name', hint: 'allowed' }

    // Device A ("MacBook Pro") wins the race: its RPC succeeds, settled record has deviceName "MacBook Pro".
    const startedA = startOverviewAnswer({ key: itemA.key, attemptId: 1, item: itemA, now: 3_000 })
    const rpcA = resolveOverviewAnswer(startedA, {
      attemptId: 1,
      resolution: 'succeeded',
      now: 3_050,
    })
    expect(rpcA.action).toBe('wait')
    const settledA = reconcileOverviewAnswer(rpcA.next, { inList: false, now: 3_080 })
    expect(settledA).toEqual({ action: 'settle', item: itemA, reason: 'succeeded', next: null })
    expect(
      resolveOverviewSettledOutcome({ kind: 'allowed', deviceName: sharedName }, itemA.hint),
    ).toEqual({ kind: 'allowed', deviceName: null })

    // Device B (also named "MacBook Pro") loses the race: its RPC fails with ALREADY_ANSWERED naming "MacBook Pro".
    const startedB = startOverviewAnswer({ key: itemB.key, attemptId: 1, item: itemB, now: 3_010 })
    const listB = reconcileOverviewAnswer(startedB, { inList: false, now: 3_060 })
    expect(listB.action).toBe('wait')
    const errB = new PortRequestError({
      code: 'not_found',
      message: 'Already answered',
      data: {
        reason: ALREADY_ANSWERED,
        device: { id: 'device-a', name: sharedName },
      },
    })
    const rpcB = resolveOverviewAnswer(listB.next, {
      attemptId: 1,
      resolution: classifyOverviewAnswerError(errB),
      now: 3_090,
    })
    expect(rpcB).toEqual({ action: 'discard', reason: 'answered_elsewhere', next: null })
  })

  it('waits when the list changes before the RPC returns, then settles on success or discards on elsewhere', () => {
    const itemOk: SampleItem = { key: 'sess-1:entry-race-ok', hint: 'denied' }
    const startedOk = startOverviewAnswer({
      key: itemOk.key,
      attemptId: 1,
      item: itemOk,
      now: 4_000,
    })

    // List removes item before RPC finishes -> must wait, neither settling nor discarding.
    const leftOk = reconcileOverviewAnswer(startedOk, { inList: false, now: 4_100 })
    expect(leftOk.action).toBe('wait')
    if (leftOk.action !== 'wait') throw new Error('expected wait')
    expect(leftOk.next.leftList).toBe(true)
    expect(leftOk.timeoutMs).toBe(OVERVIEW_ACTION_WINDOW_MS - 100)

    const settledOk = resolveOverviewAnswer(leftOk.next, {
      attemptId: 1,
      resolution: 'succeeded',
      now: 4_250,
    })
    expect(settledOk).toEqual({
      action: 'settle',
      item: itemOk,
      reason: 'succeeded',
      next: null,
    })

    // Same ordering when answered elsewhere (including another desktop window where device is null).
    const itemOther: SampleItem = { key: 'sess-1:entry-race-other', hint: 'allowed' }
    const startedOther = startOverviewAnswer({
      key: itemOther.key,
      attemptId: 2,
      item: itemOther,
      now: 5_000,
    })
    const leftOther = reconcileOverviewAnswer(startedOther, { inList: false, now: 5_050 })
    expect(leftOther.action).toBe('wait')
    const errHostWindow = new PortRequestError({
      code: 'not_found',
      message: 'Already answered',
      data: {
        reason: ALREADY_ANSWERED,
        device: null,
      },
    })
    expect(classifyOverviewAnswerError(errHostWindow)).toBe('answered_elsewhere')
    const discardedOther = resolveOverviewAnswer(leftOther.next, {
      attemptId: 2,
      resolution: classifyOverviewAnswerError(errHostWindow),
      now: 5_120,
    })
    expect(discardedOther).toEqual({
      action: 'discard',
      reason: 'answered_elsewhere',
      next: null,
    })
  })

  it('discards as expired once ACTION_WINDOW_MS elapses without an RPC result after list removal', () => {
    const item: SampleItem = { key: 'sess-1:entry-timeout', hint: 'allowed' }
    const started = startOverviewAnswer({ key: item.key, attemptId: 1, item, now: 10_000 })

    const left = reconcileOverviewAnswer(started, { inList: false, now: 10_200 })
    expect(left.action).toBe('wait')
    if (left.action !== 'wait') throw new Error('expected wait')
    expect(left.timeoutMs).toBe(OVERVIEW_ACTION_WINDOW_MS - 200)

    // Still waiting just before the deadline.
    const beforeDeadline = reconcileOverviewAnswer(left.next, {
      inList: false,
      now: 10_000 + OVERVIEW_ACTION_WINDOW_MS - 1,
    })
    expect(beforeDeadline.action).toBe('wait')
    if (beforeDeadline.action !== 'wait') throw new Error('expected wait')
    expect(beforeDeadline.timeoutMs).toBe(1)

    // At the deadline with no RPC result, never claim an unconfirmed answer as our own.
    const atDeadline = reconcileOverviewAnswer(beforeDeadline.next, {
      inList: false,
      now: 10_000 + OVERVIEW_ACTION_WINDOW_MS,
    })
    expect(atDeadline).toEqual({
      action: 'discard',
      reason: 'expired',
      next: null,
    })

    // A late RPC reply after expiry must not trigger settlement.
    const lateReply = resolveOverviewAnswer(atDeadline.next, {
      attemptId: 1,
      resolution: 'succeeded',
      now: 10_000 + OVERVIEW_ACTION_WINDOW_MS + 500,
    })
    expect(lateReply).toEqual({ action: 'none', next: null })
  })

  it('expires without settling when the item remains in the list past ACTION_WINDOW_MS', () => {
    const item: SampleItem = { key: 'sess-1:entry-stuck', hint: 'allowed' }
    const started = startOverviewAnswer({ key: item.key, attemptId: 1, item, now: 20_000 })

    const expired = reconcileOverviewAnswer(started, {
      inList: true,
      now: 20_000 + OVERVIEW_ACTION_WINDOW_MS,
    })
    expect(expired).toEqual({ action: 'discard', reason: 'expired', next: null })
  })

  it('clears pending without settling when the RPC fails with an ordinary error and the item stays in the list', () => {
    const item: SampleItem = { key: 'sess-1:entry-fail', hint: 'allowed' }
    const started = startOverviewAnswer({ key: item.key, attemptId: 1, item, now: 30_000 })

    const networkErr = new PortRequestError({ code: 'host_offline', message: 'Host offline' })
    expect(classifyOverviewAnswerError(networkErr)).toBe('failed')
    expect(
      classifyOverviewAnswerError(
        new PortRequestError({ code: 'not_found', message: 'Session gone' }),
      ),
    ).toBe('failed')
    expect(classifyOverviewAnswerError(new Error('Network down'))).toBe('failed')

    const afterFail = resolveOverviewAnswer(started, {
      attemptId: 1,
      resolution: classifyOverviewAnswerError(networkErr),
      now: 30_100,
    })
    expect(afterFail).toEqual({ action: 'discard', reason: 'failed', next: null })

    // If another device later answers the still-open request, this window must not claim it.
    const afterLaterRemoval = reconcileOverviewAnswer(afterFail.next, {
      inList: false,
      now: 30_500,
    })
    expect(afterLaterRemoval).toEqual({ action: 'none', next: null })
  })

  it('ignores late replies from an older attempt after a newer attempt has started', () => {
    const second: SampleItem = { key: 'sess-1:entry-2', hint: 'denied' }
    const startedSecond = startOverviewAnswer({
      key: second.key,
      attemptId: 2,
      item: second,
      now: 40_000,
    })
    const leftSecond = reconcileOverviewAnswer(startedSecond, { inList: false, now: 40_100 })
    expect(leftSecond.action).toBe('wait')

    const staleReply = resolveOverviewAnswer(leftSecond.next, {
      attemptId: 1,
      resolution: 'succeeded',
      now: 40_200,
    })
    expect(staleReply.action).toBe('wait')
    if (staleReply.action !== 'wait') throw new Error('expected wait')
    expect(staleReply.next.attemptId).toBe(2)
    expect(staleReply.timeoutMs).toBe(OVERVIEW_ACTION_WINDOW_MS - 200)
  })
})

describe('Overview multi-key own-answer tracker', () => {
  it('discards a tracked item when the list empties first and 8s pass without an RPC reply', () => {
    const item: SampleItem = { key: 'sess-1:entry-expire', hint: 'allowed' }
    let tracker = createOverviewAnswerTracker<SampleItem>()
    const started = beginTrackedOverviewAnswer(tracker, { key: item.key, item, now: 50_000 })
    tracker = started.state

    const afterLeft = reconcileTrackedOverviewAnswers(tracker, {
      liveKeys: new Set(),
      now: 50_100,
    })
    tracker = afterLeft.state
    expect(afterLeft.settled).toEqual([])
    expect(afterLeft.discarded).toEqual([])
    expect(afterLeft.timers).toEqual([
      {
        key: item.key,
        attemptId: started.attemptId,
        timeoutMs: OVERVIEW_ACTION_WINDOW_MS - 100,
      },
    ])

    const afterTimeout = reconcileTrackedOverviewAnswerTimeout(tracker, {
      key: item.key,
      attemptId: started.attemptId,
      inList: false,
      now: 50_000 + OVERVIEW_ACTION_WINDOW_MS,
    })
    expect(afterTimeout.settled).toEqual([])
    expect(afterTimeout.discarded).toEqual([
      { key: item.key, attemptId: started.attemptId, item, reason: 'expired' },
    ])
    expect(afterTimeout.clearedKeys).toEqual([item.key])
    expect(afterTimeout.state.pendingByKey).toEqual({})
  })

  it('settles both concurrent answers when the second replies first, offering undo only for the second', () => {
    const first: SampleItem = { key: 'sess-1:entry-a', hint: 'allowed' }
    const second: SampleItem = { key: 'sess-1:entry-b', hint: 'denied' }
    let tracker = createOverviewAnswerTracker<SampleItem>()

    const start1 = beginTrackedOverviewAnswer(tracker, { key: first.key, item: first, now: 60_000 })
    tracker = start1.state
    // First leaves the list while its RPC is still in flight; user proceeds to answer the second.
    const left1 = reconcileTrackedOverviewAnswers(tracker, {
      liveKeys: new Set([second.key]),
      now: 60_050,
    })
    tracker = left1.state
    expect(left1.settled).toEqual([])

    const start2 = beginTrackedOverviewAnswer(tracker, {
      key: second.key,
      item: second,
      now: 60_100,
    })
    tracker = start2.state
    expect(start2.clearedKeys).toEqual([])

    // Second replies and leaves the list first -> settled with undo.
    const rpc2 = resolveTrackedOverviewAnswer(tracker, {
      key: second.key,
      attemptId: start2.attemptId,
      resolution: 'succeeded',
      now: 60_150,
    })
    tracker = rpc2.state
    const left2 = reconcileTrackedOverviewAnswers(tracker, {
      liveKeys: new Set(),
      now: 60_180,
    })
    tracker = left2.state
    expect(left2.settled).toEqual([
      { key: second.key, attemptId: start2.attemptId, item: second, showUndo: true },
    ])

    // First replies later -> still settled for Resolved history, but does not hijack the undo bar.
    const rpc1 = resolveTrackedOverviewAnswer(tracker, {
      key: first.key,
      attemptId: start1.attemptId,
      resolution: 'succeeded',
      now: 60_250,
    })
    expect(rpc1.settled).toEqual([
      { key: first.key, attemptId: start1.attemptId, item: first, showUndo: false },
    ])
    expect(rpc1.clearedKeys).toEqual([first.key])
    expect(rpc1.state.pendingByKey).toEqual({})
  })

  it('records the first concurrent answer without opening undo when it replies before the second', () => {
    const first: SampleItem = { key: 'sess-1:entry-c', hint: 'allowed' }
    const second: SampleItem = { key: 'sess-1:entry-d', hint: 'allowed' }
    let tracker = createOverviewAnswerTracker<SampleItem>()

    const start1 = beginTrackedOverviewAnswer(tracker, { key: first.key, item: first, now: 70_000 })
    tracker = start1.state
    const left1 = reconcileTrackedOverviewAnswers(tracker, {
      liveKeys: new Set([second.key]),
      now: 70_040,
    })
    tracker = left1.state

    const start2 = beginTrackedOverviewAnswer(tracker, {
      key: second.key,
      item: second,
      now: 70_080,
    })
    tracker = start2.state

    // First replies first while second is the latest initiated attempt -> record done, no undo bar.
    const rpc1 = resolveTrackedOverviewAnswer(tracker, {
      key: first.key,
      attemptId: start1.attemptId,
      resolution: 'succeeded',
      now: 70_120,
    })
    tracker = rpc1.state
    expect(rpc1.settled).toEqual([
      { key: first.key, attemptId: start1.attemptId, item: first, showUndo: false },
    ])

    // Second later succeeds and leaves list -> record done and open undo bar.
    const left2 = reconcileTrackedOverviewAnswers(tracker, {
      liveKeys: new Set(),
      now: 70_160,
    })
    tracker = left2.state
    const rpc2 = resolveTrackedOverviewAnswer(tracker, {
      key: second.key,
      attemptId: start2.attemptId,
      resolution: 'succeeded',
      now: 70_200,
    })
    expect(rpc2.settled).toEqual([
      { key: second.key, attemptId: start2.attemptId, item: second, showUndo: true },
    ])
    expect(rpc2.state.pendingByKey).toEqual({})
  })

  it('replaces an older attempt for the same key and ignores stale replies or timers', () => {
    const firstTry: SampleItem = { key: 'sess-1:entry-retry', hint: 'allowed' }
    const secondTry: SampleItem = { key: 'sess-1:entry-retry', hint: 'denied' }
    let tracker = createOverviewAnswerTracker<SampleItem>()

    const start1 = beginTrackedOverviewAnswer(tracker, {
      key: firstTry.key,
      item: firstTry,
      now: 80_000,
    })
    tracker = start1.state

    const start2 = beginTrackedOverviewAnswer(tracker, {
      key: secondTry.key,
      item: secondTry,
      now: 80_050,
    })
    tracker = start2.state
    expect(start2.clearedKeys).toEqual([firstTry.key])

    // Stale RPC reply and stale timer for attempt 1 are both ignored.
    const staleRpc = resolveTrackedOverviewAnswer(tracker, {
      key: firstTry.key,
      attemptId: start1.attemptId,
      resolution: 'succeeded',
      now: 80_100,
    })
    expect(staleRpc.settled).toEqual([])
    expect(staleRpc.state).toBe(tracker)

    const staleTimer = reconcileTrackedOverviewAnswerTimeout(tracker, {
      key: firstTry.key,
      attemptId: start1.attemptId,
      inList: false,
      now: 80_000 + OVERVIEW_ACTION_WINDOW_MS,
    })
    expect(staleTimer.discarded).toEqual([])
    expect(staleTimer.state).toBe(tracker)

    // Attempt 2 settles cleanly with undo.
    const left = reconcileTrackedOverviewAnswers(tracker, {
      liveKeys: new Set(),
      now: 80_120,
    })
    tracker = left.state
    const rpc2 = resolveTrackedOverviewAnswer(tracker, {
      key: secondTry.key,
      attemptId: start2.attemptId,
      resolution: 'succeeded',
      now: 80_150,
    })
    expect(rpc2.settled).toEqual([
      { key: secondTry.key, attemptId: start2.attemptId, item: secondTry, showUndo: true },
    ])
  })
})
