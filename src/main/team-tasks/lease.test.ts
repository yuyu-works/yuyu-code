import { describe, expect, it } from 'vitest'
import type { TeamRunHold } from '@shared/team-isolation'
import { LeaseKeeper, type LeaseAnswer } from './lease'
import { WorldClock } from './testing'

const SECOND = 1_000
/** How far the server's clock is ahead of this computer's. */
const AHEAD = 7 * 60 * SECOND

function keeper(start: { sentAgo?: number } = {}) {
  const clock = new WorldClock()
  const server = () => clock.wall + AHEAD
  const lease = () => ({
    kind: 'renewed' as const,
    expiresAt: server() + 90 * SECOND,
    graceEndsAt: null,
    reauthRequired: false,
  })
  const asked: number[] = []
  const held: TeamRunHold[] = []
  const ended: unknown[] = []
  const state = { answer: lease as () => LeaseAnswer | Promise<LeaseAnswer> }
  const { wall, steady } = clock.now()
  const ago = start.sentAgo ?? 0
  const kept = new LeaseKeeper({
    clock,
    sent: { wall: wall - ago, steady: steady - ago },
    lease: lease(),
    renew: async () => {
      asked.push(clock.steady)
      return state.answer()
    },
    hold: (hold) => held.push(hold),
    end: (cause, reason) => ended.push([cause, reason, clock.steady]),
    changed: () => {},
  })
  const began = clock.steady
  return { clock, kept, state, asked, held, ended, began, lease, server }
}

const unanswered = (): LeaseAnswer => ({ kind: 'unanswered' })

describe('LeaseKeeper', () => {
  it('asks every 20 seconds, give or take two', async () => {
    const { clock, asked, held, ended, began } = keeper()
    await clock.pass(300 * SECOND)
    const pauses = asked.map((at, i) => at - (asked[i - 1] ?? began))
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(18 * SECOND)
    expect(Math.max(...pauses)).toBeLessThanOrEqual(23 * SECOND)
    expect([held, ended]).toEqual([[], []])
  })

  it('makes the run wait from the first request without an answer until the next one', async () => {
    const { clock, kept, state, asked, held, lease } = keeper()
    state.answer = unanswered
    await clock.pass(23 * SECOND)
    expect(asked).toHaveLength(1)
    expect(held).toEqual(['all'])
    expect(kept.view.state).toBe('retrying')
    state.answer = lease
    await clock.pass(7 * SECOND)
    expect(asked).toHaveLength(2)
    expect(held).toEqual(['all', 'none'])
    expect(kept.view.state).toBe('active')
  })

  it('ends the run ten seconds before the lease does', async () => {
    const { clock, kept, state, asked, ended, began } = keeper()
    state.answer = unanswered
    await clock.pass(79 * SECOND)
    expect(ended).toEqual([])
    await clock.pass(2 * SECOND)
    expect(ended).toEqual([['expired', null, began + 80 * SECOND]])
    expect(kept.view).toEqual({ state: 'ended', stopsAt: null, graceEndsAt: null })
    const before = asked.length
    await clock.pass(60 * SECOND)
    expect(asked).toHaveLength(before)
    expect(ended).toHaveLength(1)
  })

  it('counts from when a request was sent, not from its answer', async () => {
    const { clock, state, ended, began } = keeper({ sentAgo: 25 * SECOND })
    state.answer = unanswered
    await clock.pass(60 * SECOND)
    expect(ended).toEqual([['expired', null, began + 55 * SECOND]])

    const late = keeper()
    let sent = 0
    late.state.answer = () => {
      if (sent) return unanswered()
      sent = late.clock.steady
      const { promise, resolve } = Promise.withResolvers<LeaseAnswer>()
      const given = late.lease()
      late.clock.every(8 * SECOND, () => resolve(given))
      return promise
    }
    await late.clock.pass(120 * SECOND)
    expect(late.ended).toEqual([['expired', null, sent + 80 * SECOND]])
  })

  it('ends the run at once when the server says that it may not go on', async () => {
    const { clock, state, held, ended } = keeper()
    state.answer = () => ({ kind: 'over', reason: 'lead_cancel' })
    await clock.pass(23 * SECOND)
    expect(ended).toEqual([['refused', 'lead_cancel', expect.any(Number)]])
    expect(held).toEqual([])
  })

  it('asks before anything goes on after a sleep', async () => {
    const { clock, state, asked, held, ended } = keeper()
    await clock.pass(5 * SECOND)
    clock.sleep(40 * SECOND)
    const { promise, resolve } = Promise.withResolvers<LeaseAnswer>()
    state.answer = () => promise
    await clock.pass(SECOND)
    expect(asked).toHaveLength(1)
    expect(held).toEqual(['all'])
    resolve(keeper().lease())
    await clock.pass(SECOND)
    expect(held).toEqual(['all', 'none'])
    expect(ended).toEqual([])
  })

  it('ends the run after a sleep that outlasted the lease, whatever a clock says', async () => {
    const { clock, asked, ended } = keeper()
    await clock.pass(5 * SECOND)
    clock.sleep(120 * SECOND)
    await clock.pass(SECOND)
    expect(ended).toHaveLength(1)
    expect(asked).toEqual([])

    const setBack = keeper()
    setBack.state.answer = unanswered
    await setBack.clock.pass(5 * SECOND)
    setBack.clock.wall -= 3_600 * SECOND
    await setBack.clock.pass(76 * SECOND)
    expect(setBack.ended).toEqual([['expired', null, setBack.began + 80 * SECOND]])
  })

  it('takes nothing from an answer to what was asked before the sleep', async () => {
    const { clock, kept, state, asked, held, lease } = keeper()
    const early = Promise.withResolvers<LeaseAnswer>()
    state.answer = () => early.promise
    await clock.pass(23 * SECOND)
    expect(asked).toHaveLength(1)
    const given = lease()
    state.answer = unanswered
    kept.resumed()
    early.resolve(given)
    await clock.pass(SECOND)
    expect(asked).toHaveLength(2)
    expect(held).toEqual(['all'])
  })

  it('allows nothing new while the member has to sign in again, and stops with the grace', async () => {
    const { clock, kept, state, held, ended, server } = keeper()
    const graceEndsAt = server() + 150 * SECOND
    state.answer = () => ({
      kind: 'renewed',
      expiresAt: Math.min(server() + 90 * SECOND, graceEndsAt),
      graceEndsAt,
      reauthRequired: true,
    })
    const localEnd = clock.wall + 150 * SECOND
    await clock.pass(23 * SECOND)
    expect(held).toEqual(['confirmations'])
    expect(kept.view).toMatchObject({ state: 'wrapping_up', graceEndsAt: localEnd })
    await clock.pass(116 * SECOND)
    expect(ended).toEqual([])
    await clock.pass(2 * SECOND)
    expect(ended).toEqual([['expired', null, expect.any(Number)]])
    expect(clock.wall).toBeLessThanOrEqual(localEnd - 9 * SECOND)
  })

  it('asks sooner when the task has changed, and never more often than the server takes', async () => {
    const { clock, kept, asked } = keeper()
    await clock.pass(3 * SECOND)
    kept.soon()
    await clock.pass(4 * SECOND)
    expect(asked).toHaveLength(1)
    for (let i = 0; i < 60; i++) {
      kept.soon()
      await clock.pass(SECOND)
    }
    expect(asked.length).toBeLessThanOrEqual(11)
  })

  it('says nothing more once it is closed', async () => {
    const { clock, kept, state, asked, held, ended } = keeper()
    const open = Promise.withResolvers<LeaseAnswer>()
    state.answer = () => open.promise
    await clock.pass(23 * SECOND)
    kept.close()
    open.resolve({ kind: 'over', reason: 'user_stop' })
    kept.resumed()
    await clock.pass(120 * SECOND)
    expect([asked.length, held, ended]).toEqual([1, [], []])
  })
})
