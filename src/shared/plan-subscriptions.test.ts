import { describe, expect, it } from 'vitest'
import type { AgentSubscription } from './agent-subscription'
import { isQuotaSortMode, summarizeQuotaCards } from './plan-quota'
import {
  accountPlan,
  livePlanWindows,
  planAccountPlacement,
  saveSubscription,
  showsSubscription,
  subscriptionTargets,
  type PlanAgent,
  type PlanHost,
  type PlanTarget,
} from './plan-subscriptions'
import { SUBSCRIPTION_ACCOUNTS } from './yuyu/features'

const today = '2027-01-31'
function profile(id: PlanAgent['id'], subscription?: AgentSubscription): PlanAgent {
  return {
    id,
    name: 'Example',
    harnessId: 'claude-code',
    account: { kind: 'account', email: 'team@example.com', label: 'Pro', id: 'alpha' },
    signIn: 'signed-in',
    subscription,
  }
}

const local = profile('claude-code', { renews: false })
const second = profile('claude-code~2', {
  date: { day: '2027-02-28', source: 'estimated' },
  renews: false,
  renewsSet: true,
})
const third = profile('claude-code~3', {
  date: { day: '2027-02-07', source: 'exact', checkedAt: 2 },
  renews: true,
})
const other = { ...local, account: { ...local.account!, id: 'beta' } }
const hosts: PlanHost[] = [
  { hostId: null, agents: [local] },
  { hostId: 'two', agents: [second] },
  { hostId: 'three', agents: [third] },
  { hostId: 'different', agents: [other] },
  { hostId: 'old', agents: [profile('claude-code')] },
  { hostId: 'offline', agents: [local] },
]
const anchor = { hostId: null, agent: local }
const targets = () => subscriptionTargets(anchor, hosts, (id) => id !== 'offline')
const expired = { ...local, account: null, credentialExpired: true, signIn: 'required' as const }

describe('subscription accounts', () => {
  it('keeps the old empty list, sort choices and requests when off', async () => {
    expect(SUBSCRIPTION_ACCOUNTS).toBe(false)
    expect(
      [local, expired].filter((agent) => showsSubscription(agent, SUBSCRIPTION_ACCOUNTS)),
    ).toEqual([])
    expect(isQuotaSortMode('expiry', false)).toBe(false)
    for (const mode of ['name', 'custom', 'risk', 'reset'])
      expect(isQuotaSortMode(mode, false)).toBe(true)
    expect(isQuotaSortMode('expiry', true)).toBe(true)
    const unexpected = async (): Promise<never> => {
      throw new Error('unexpected request')
    }
    expect(
      await saveSubscription(
        targets(),
        { renews: false },
        {
          enabled: false,
          current: () => true,
          read: unexpected,
          write: unexpected,
        },
      ),
    ).toEqual([])
  })

  it('keeps the legacy empty state and distinguishes hidden, waiting and unreported profiles', () => {
    const empty = { hasReading: false, used: false, reports: true }
    const used = { ...empty, used: true }
    const unsupported = { ...used, reports: false }
    const off = SUBSCRIPTION_ACCOUNTS
    expect(planAccountPlacement(local, off, empty)).toBe('hidden')
    expect(planAccountPlacement(expired, off, empty)).toBe('hidden')
    expect(planAccountPlacement(expired, true, empty)).toBe('card')
    expect(planAccountPlacement(local, off, used)).toBe('card')
    expect(planAccountPlacement(local, off, { ...empty, pending: true })).toBe('card')
    expect(planAccountPlacement(local, off, unsupported)).toBe('unreported')
    expect(planAccountPlacement(local, off, { ...unsupported, limitsOff: true })).toBe('limitsOff')
    expect(planAccountPlacement(local, off, { ...unsupported, hasReading: true })).toBe('card')
    const plugin = { ...local, plugin: { id: 'example', name: 'Example', icon: null } }
    expect(planAccountPlacement(plugin, true, empty)).toBe('hidden')
    expect(summarizeQuotaCards([], 0)).toEqual({ kind: 'none' })
  })

  it('includes expired logins without readings but excludes first sign-ins and keys', () => {
    expect(showsSubscription({ ...expired, subscription: undefined }, true)).toBe(true)
    expect(
      showsSubscription({ ...expired, credentialExpired: false, subscription: undefined }, true),
    ).toBe(false)
    expect(
      showsSubscription({ ...expired, account: { ...local.account!, kind: 'api_key' } }, true),
    ).toBe(false)
    expect(showsSubscription(local, true)).toBe(true)
    expect(showsSubscription(profile('claude-code'), true)).toBe(false)
  })

  it('keeps reported counts across hosts and refuses edits from a legacy host', () => {
    const old = { hostId: 'old', agent: profile('claude-code') }
    expect(subscriptionTargets(old, hosts, () => true)).toEqual([])
    const counted = { hostId: 'two', agent: profile(second.id, { renews: false, routines: 3 }) }
    const merged = accountPlan([anchor, counted], today)
    expect(merged.subscription?.routines).toBe(3)
    expect(merged.subscription?.bots).toBeUndefined()
    expect(accountPlan([anchor], today).subscription?.routines).toBeUndefined()
  })

  it('merges the displayed hosts before counting and removes stale ring values', () => {
    const stopped = {
      ...local,
      credentialExpired: true,
      subscription: {
        renews: true,
        stopped: { at: 1 },
        bots: 2,
        routines: 1,
      },
    }
    const merged = accountPlan(
      [
        { hostId: null, agent: stopped },
        { hostId: 'two', agent: second },
        { hostId: 'three', agent: third },
      ],
      today,
    )
    expect(merged).toMatchObject({
      attention: 'stopped',
      subscription: {
        stopped: { at: 1 },
        bots: 2,
        routines: 1,
        date: third.subscription!.date,
        renews: false,
      },
    })
    const login = accountPlan([{ hostId: null, agent: expired }], today)
    expect(livePlanWindows([99], merged)).toEqual([])
    expect(livePlanWindows([83], login)).toEqual([])
    const plan = (day: string, renews = false) =>
      accountPlan(
        [
          {
            hostId: null,
            agent: profile('claude-code', { date: { day, source: 'user' }, renews }),
          },
        ],
        today,
      )
    const visible = [
      merged,
      login,
      plan(today),
      plan('2027-02-07'),
      plan('2027-02-08'),
      plan(today, true),
      plan('2027-01-30'),
      accountPlan([anchor], today),
    ]
    expect(visible.map((p) => p.attention)).toEqual([
      'stopped',
      'login',
      'soon',
      'soon',
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    const cards = visible.map(({ attention }, i) => ({
      key: String(i),
      name: String(i),
      tier: null,
      state: 'ready' as const,
      windows: [],
      attention,
    }))
    expect(summarizeQuotaCards(cards, 0)).toMatchObject({
      kind: 'attention',
      stopped: 1,
      login: 1,
      soon: 2,
      count: 4,
    })
    expect(summarizeQuotaCards(cards.slice(4), 0).kind).toBe('ok')
    expect(accountPlan([{ hostId: 'two', agent: second }], today).subscription?.date?.day).toBe(
      '2027-02-28',
    )
    expect(
      accountPlan([{ hostId: 'old', agent: profile('claude-code') }], today).subscription,
    ).toBeUndefined()
  })
})

describe('subscription changes', () => {
  it('addresses each online owner once and retries only the failed write', async () => {
    const sent: unknown[] = []
    const io = {
      enabled: true,
      current: () => true,
      read: async (target: PlanTarget) => target.agent,
      write: async (host: string | null, params: unknown) => {
        sent.push([host, params])
        if (host === 'two') throw new Error('offline')
      },
    }
    const failed = await saveSubscription(targets(), { day: '2027-01-30' }, io)
    expect(sent).toEqual([
      [null, { agentId: local.id, day: '2027-01-30' }],
      ['two', { agentId: second.id, day: '2027-01-30' }],
      ['three', { agentId: third.id, day: '2027-01-30' }],
    ])
    expect(failed.map((target) => target.hostId)).toEqual(['two'])
    await saveSubscription(failed, { renews: null }, io)
    expect(sent.slice(3)).toEqual([['two', { agentId: second.id, renews: null }]])
    await saveSubscription(targets(), {}, io)
    await saveSubscription(targets(), { day: '2027-02-29' }, io)
    expect(sent).toHaveLength(4)
  })

  it('rejects a new owner and ignores replies after a host or account switch', async () => {
    let current = true
    let writes = 0
    const io = {
      enabled: true,
      current: () => current,
      read: async () => other,
      write: async () => {
        writes++
        current = false
        throw new Error('late')
      },
    }
    expect(await saveSubscription([anchor], { renews: true }, io)).toEqual([anchor])
    expect(writes).toBe(0)
    expect(
      await saveSubscription([anchor], { renews: true }, { ...io, read: async () => local }),
    ).toEqual([])
    expect(writes).toBe(1)
    await saveSubscription([anchor], { renews: true }, { ...io, read: async () => local })
    expect(writes).toBe(1)
  })
})
