import { expect, it } from 'vitest'
import { encodeProviderModelChoice } from './agent-providers'
import type { AgentSubscription } from './agent-subscription'
import type { PlanAgent } from './plan-subscriptions'
import {
  subscriptionDetail,
  subscriptionRecheckFailed,
  subscriptionWork,
  affectedCounts,
  moveSubscriptionWork,
} from './subscription-detail'

const today = '2027-01-01'
const soon: AgentSubscription = { date: { day: today, source: 'exact' }, renews: false }
const agent: PlanAgent = {
  id: 'codex',
  name: 'Example',
  harnessId: 'codex',
  signIn: 'signed-in',
  account: { kind: 'account', label: 'Pro', email: 'one@example.com' },
  subscription: soon,
}
const detail = (changes: Partial<PlanAgent> = {}) =>
  subscriptionDetail({ hostId: null, agent: { ...agent, ...changes } }, today)
it('gives a confirmed stop priority over sign-in and imminent expiry', () => {
  expect(
    detail({ credentialExpired: true, subscription: { ...soon, stopped: { at: 1 } } }),
  ).toMatchObject({
    attention: 'stopped',
    recheck: true,
    edit: false,
    automatic: false,
    renew: true,
  })
  expect(detail({ credentialExpired: true })).toMatchObject({
    attention: 'login',
    recheck: false,
    edit: false,
    automatic: false,
    renew: false,
  })
  expect(detail()).toMatchObject({
    attention: 'soon',
    days: 0,
    edit: true,
    automatic: true,
    renew: true,
  })
  expect(detail({ subscription: { ...soon, renews: true } })?.attention).toBeUndefined()
  expect(detail({ disabled: true })).toBeUndefined()
  expect(detail({ subscription: undefined })).toBeUndefined()
})
it('offers to fill an unknown date, recheck an overdue exact date and edit an overdue manual date', () => {
  expect(detail({ subscription: { renews: false } })).toMatchObject({
    edit: true,
    automatic: true,
    renew: false,
  })
  for (const source of ['user', 'exact'] as const) {
    const state = detail({ subscription: { renews: false, date: { day: '2026-12-31', source } } })
    expect(state?.attention).toBeUndefined()
    expect(state).toMatchObject({
      edit: source === 'user',
      recheck: source === 'exact',
      renew: false,
    })
  }
})
it('omits unknown and zero counts, including when only one kind is affected', () => {
  expect(affectedCounts({})).toEqual([])
  expect(affectedCounts({ routines: 0, bots: 0 })).toEqual([])
  expect(affectedCounts({ routines: 2 })).toEqual([['routines', 2]])
  expect(affectedCounts({ routines: 0, bots: 1 })).toEqual([['bots', 1]])
  expect(affectedCounts({ routines: 1, bots: 2 })).toEqual([
    ['routines', 1],
    ['bots', 2],
  ])
})
it('moves only active work on this sign-in, respecting Bot inheritance and model overrides', () => {
  const elsewhere = encodeProviderModelChoice('example', 'model')
  const base = { agentId: 'codex' as const, name: 'Example' }
  const bot = { ...base, id: 'active', paused: false, model: null }
  const task = { ...base, id: 'daily', enabled: true, options: [] }
  const work = subscriptionWork(
    'codex',
    [
      task,
      { ...task, id: 'finished-once', enabled: false },
      { ...task, id: 'other', agentId: 'codex~2' },
      { ...task, id: 'api', options: [{ id: 'model', value: elsewhere }] },
      { ...task, id: 'bound', agentId: 'codex~2', botId: 'active', inheritBotAgent: true },
      { ...task, id: 'implicit', botId: 'api' },
      { ...task, id: 'explicit', botId: 'api', options: [{ id: 'model', value: 'native' }] },
    ],
    [
      bot,
      { ...bot, id: 'off', paused: true },
      { ...bot, id: 'gone', relocatedTo: { hostId: null, hostName: null, at: 1 } },
      { ...bot, id: 'api', model: elsewhere },
    ],
  )
  expect(work.map((item) => item.id)).toEqual(['daily', 'bound', 'explicit', 'active'])
})

it('uses the merged date but never borrows the other computer’s login or counts', () => {
  const target = { hostId: 'selected', agent }
  const date = { day: '2027-01-05', source: 'exact' as const }
  const view = subscriptionDetail(target, today, {
    target: { hostId: null, agent },
    attention: 'stopped',
    subscription: { date, renews: false, stopped: { at: 1 }, bots: 4 },
  })
  expect(view).toMatchObject({ attention: 'soon', days: 4, target })
  expect(view?.subscription).toEqual({ date, renews: false })
})

it('moves only confirmed work and keeps partial failures for retry', async () => {
  const task = { kind: 'routines' as const, id: 'daily', name: 'Daily' }
  const bot = { kind: 'bots' as const, id: 'active', name: 'Example' }
  const changed = { ...task, id: 'changed' }
  const sent: string[] = []
  const failed = await moveSubscriptionWork(
    [task, changed, bot],
    [task, bot, { ...changed, name: 'Changed' }, { ...task, id: 'added' }],
    async (item) => {
      sent.push(item.id)
      if (item === bot) throw new Error('unavailable')
    },
  )
  expect(sent).toEqual(['daily', 'active'])
  expect(failed).toEqual([changed, bot])
})

it('will not implicitly move newly inherited work when updating its Bot', async () => {
  const bot = { kind: 'bots' as const, id: 'agent', name: 'Example' }
  const added = { kind: 'routines' as const, id: 'new', name: 'New', inherits: bot.id }
  const sent: string[] = []
  expect(
    await moveSubscriptionWork([bot], [added, bot], async (item) => sent.push(item.id)),
  ).toEqual([bot])
  expect(sent).toEqual([])
})

it('ignores a stale limits error after a successful overdue account refresh', () => {
  const overdue = {
    ...agent,
    limitsError: 'timeout',
    subscription: { renews: false, date: { day: '2026-12-31', source: 'exact' as const } },
  }
  expect(subscriptionRecheckFailed(overdue.subscription, overdue)).toBe(false)
})

it('reports a confirmed stop that persists after a recheck', () => {
  const stopped = { ...soon, stopped: { at: 1 } }
  expect(subscriptionRecheckFailed(stopped, { ...agent, subscription: stopped })).toBe(true)
  expect(subscriptionRecheckFailed(stopped, agent)).toBe(false)
})
