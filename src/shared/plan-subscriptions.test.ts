import { describe, expect, it } from 'vitest'
import type { AgentSubscription } from './agent-subscription'
import { isQuotaSortMode, summarizeQuotaCards } from './plan-quota'
import {
  accountPlan,
  PlanReadRequests,
  SubscriptionWrites,
  planReadTarget,
  finishPlanRead,
  livePlanWindows,
  planReadWarning,
  planAccountPlacement,
  retrySubscriptionWrites,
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
  it('finishes a slow write after the editor detaches and keeps only the failed field', async () => {
    const writes = new SubscriptionWrites()
    const remote = { hostId: 'two', agent: second }
    const sent: (string | null)[] = []
    const delayed = Promise.withResolvers<PlanAgent>()
    const savedHere = Promise.withResolvers<void>()
    let offline = true
    const io = {
      enabled: true,
      current: () => true,
      read: async (target: PlanTarget) => (target === remote ? delayed.promise : local),
      write: async (host: string | null) => {
        sent.push(host)
        if (host === null) savedHere.resolve()
        else if (offline) throw new Error('offline')
      },
    }
    const detach = writes.subscribe(() => {})
    const save = writes.apply(anchor, [anchor, remote], io, { day: today })
    await savedHere.promise
    expect(sent).toEqual([null])
    detach()
    expect(writes.get(remote).busy).toBe(true)
    const duplicate = writes.apply(remote, [remote], io, { renews: true })
    delayed.resolve(second)
    await duplicate
    await save
    expect(sent).toEqual([null, 'two'])
    expect(writes.get(anchor).failed).toEqual([{ target: remote, change: { day: today } }])
    expect(writes.get({ ...anchor, agent: other }).failed).toEqual([])
    offline = false
    await writes.apply(anchor, [anchor, remote], io)
    expect(sent).toEqual([null, 'two', 'two'])
    expect(writes.get(anchor)).toEqual({ busy: false, failed: [] })
  })

  it('cancels the pending identity check when the computer selection changes', async () => {
    const writes = new SubscriptionWrites()
    const sent: (string | null)[] = []
    const pending = writes.apply(
      anchor,
      [anchor],
      {
        enabled: true,
        current: () => true,
        read: async () => local,
        write: async (host) => {
          sent.push(host)
        },
      },
      { renews: true },
    )
    writes.clear()
    await pending
    expect(sent).toEqual([])
    expect(writes.get(anchor).busy).toBe(false)
  })

  it('never uses an email alias to write to another profile without a confirmed workspace', () => {
    const unnamed = { ...second, account: { ...second.account!, id: undefined } }
    const pair = [
      { hostId: null, agents: [local] },
      { hostId: 'two', agents: [unnamed] },
    ]
    const remote = { hostId: 'two', agent: unnamed }
    expect(subscriptionTargets(anchor, pair, () => true)).toEqual([anchor])
    expect(subscriptionTargets(remote, pair, () => true)).toEqual([remote])
    const missing = { ...local, account: { ...local.account!, id: undefined } }
    expect(
      subscriptionTargets(
        remote,
        [...pair.slice(1), { hostId: null, agents: [missing] }],
        () => true,
      ),
    ).toEqual([remote])
  })

  it('requires a live sign-in at both ends and again before writing', async () => {
    const unknown = { ...local, signIn: 'unknown' as const }
    const pair = [
      { hostId: null, agents: [unknown] },
      { hostId: 'two', agents: [second] },
    ]
    expect(subscriptionTargets({ ...anchor, agent: unknown }, pair, () => true)).toEqual([])
    const remote = { hostId: 'two', agent: second }
    expect(subscriptionTargets(remote, pair, () => true)).toEqual([remote])
    const sent: string[] = []
    for (const agent of [unknown, { ...local, account: { ...local.account!, id: undefined } }]) {
      await saveSubscription(
        [anchor],
        { day: today },
        {
          enabled: true,
          current: () => true,
          read: async () => agent,
          write: async () => {
            sent.push('write')
          },
        },
      )
    }
    expect(sent).toEqual([])
  })

  it('addresses each online owner once and retries only the failed write', async () => {
    const sent: unknown[] = []
    let failOn = 'two'
    const io = {
      enabled: true,
      current: () => true,
      read: async (target: PlanTarget) => target.agent,
      write: async (host: string | null, params: unknown) => {
        sent.push([host, params])
        if (host === failOn) throw new Error('offline')
      },
    }
    const failed = await saveSubscription(targets(), { day: '2027-01-30' }, io)
    expect(sent).toEqual([
      [null, { agentId: local.id, day: '2027-01-30' }],
      ['two', { agentId: second.id, day: '2027-01-30' }],
      ['three', { agentId: third.id, day: '2027-01-30' }],
    ])
    failOn = 'three'
    const remaining = await saveSubscription(targets(), { renews: null }, io, failed)
    expect(sent.slice(3)).toEqual([
      [null, { agentId: local.id, renews: null }],
      ['two', { agentId: second.id, renews: null }],
      ['three', { agentId: third.id, renews: null }],
    ])
    expect(remaining.map(({ target }) => target.hostId)).toEqual(['two', 'three'])
    failOn = ''
    expect(await retrySubscriptionWrites(remaining, io)).toEqual([])
    expect(sent.slice(6)).toEqual([
      ['two', { agentId: second.id, day: '2027-01-30' }],
      ['three', { agentId: third.id, renews: null }],
    ])
    await saveSubscription(targets(), {}, io)
    await saveSubscription(targets(), { day: '2027-02-29' }, io)
    expect(sent).toHaveLength(8)
  })

  it('supersedes only the edited field and retries the latest unsaved values together', async () => {
    const sent: unknown[] = []
    const io = {
      enabled: true,
      current: () => true,
      read: async () => local,
      write: async () => {
        throw new Error('offline')
      },
    }
    const first = await saveSubscription([anchor], { day: today }, io)
    const both = await saveSubscription([anchor], { renews: false }, io, first)
    const latest = await saveSubscription([anchor], { day: null }, io, both)
    const online = {
      ...io,
      write: async (_host: string | null, params: unknown) => {
        sent.push(params)
      },
    }
    await retrySubscriptionWrites(latest, online)
    expect(sent).toEqual([{ agentId: local.id, day: null, renews: false }])
    const left = await saveSubscription([anchor], { day: today }, online, latest)
    await retrySubscriptionWrites(left, online)
    expect(sent.slice(1)).toEqual([
      { agentId: local.id, day: today },
      { agentId: local.id, renews: false },
    ])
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
    expect(await saveSubscription([anchor], { renews: true }, io)).toEqual([
      { target: anchor, change: { renews: true } },
    ])
    expect(writes).toBe(0)
    expect(
      await saveSubscription([anchor], { renews: true }, { ...io, read: async () => local }),
    ).toEqual([])
    expect(writes).toBe(1)
    await saveSubscription([anchor], { renews: true }, { ...io, read: async () => local })
    expect(writes).toBe(1)
  })
})

describe('plan limit requests', () => {
  const key = 'account:alpha'
  const target = { hostId: 'two', agentId: second.id }

  it('clears only the rechecked account failure, including its detail', () => {
    const failed = finishPlanRead(finishPlanRead({}, key, 'proxy error'), 'beta', 'other')
    expect(failed[key]).toMatchObject({ state: 'failed', error: 'proxy error' })
    const done = finishPlanRead(failed, key, undefined, target)
    expect(done[key]).toEqual({ state: 'succeeded', target })
    expect(done.beta).toMatchObject({ state: 'failed', error: 'other' })
    expect(finishPlanRead(failed, key)[key]).toBeUndefined()
  })

  it('uses the successful second computer after its stopped state clears', () => {
    const first = { ...anchor, agent: { ...local, limitsError: 'old proxy error' } }
    const recovered = { hostId: 'two', agent: second }
    const places = [first, recovered]
    const plan = accountPlan(places, today)
    const done = finishPlanRead({}, key, undefined, target)
    expect(plan.target).toBe(first)
    expect(planReadTarget(plan, places, done[key]?.target)).toBe(recovered)
    expect(done[key]?.error).toBeUndefined()
  })

  it('keeps an ordinary refresh failure separate from a stopped computer', () => {
    const stopped = {
      hostId: 'two',
      agent: { ...second, subscription: { renews: false, stopped: { at: 1 } } },
    }
    const places = [anchor, stopped]
    const plan = accountPlan(places, today)
    const here = { hostId: null, agentId: local.id }
    const failed = finishPlanRead({}, key, 'proxy error', here)
    expect(plan.target).toBe(stopped)
    expect(planReadTarget(plan, places, failed[key]?.target)).toBe(anchor)
    expect(failed[key]?.recheck).toBe(false)
  })

  it('routes recovery to the blocked profile and keeps its verification action without live limits', () => {
    const verify = { kind: 'verify-account' as const, url: 'https://example.invalid/verify' }
    const blocked = {
      hostId: target.hostId,
      agent: {
        ...second,
        subscription: { renews: false, stopped: { at: 1 } },
        limitsError: 'verify your account',
        limitsErrorAction: verify,
      },
    }
    const places = [anchor, blocked]
    const plan = accountPlan(places, today)
    expect(planReadTarget(plan, places)).toBe(blocked)
    expect(planReadTarget(plan, places, target)?.agent.limitsErrorAction).toBe(verify)
    expect(planReadTarget(plan, [anchor], target)).toBeUndefined()
    expect(livePlanWindows([87], plan)).toEqual([])
    const login = {
      hostId: 'two',
      agent: { ...second, credentialExpired: true, limitsError: 'proxy error' },
    }
    const expiredPlaces = [anchor, login]
    expect(planReadTarget(accountPlan(expiredPlaces, today), expiredPlaces)).toBe(login)
  })

  it('ignores stale successes and failures even after switching computers and back', () => {
    const reads = new PlanReadRequests()
    const initial = reads.start(key)
    const other = reads.start('beta')
    const recheck = reads.start(key)
    expect(recheck()).toBe(true)
    expect(initial()).toBe(false)
    expect(other()).toBe(true)
    const previous = reads.start(key)
    reads.clear()
    const current = reads.start(key)
    expect(previous()).toBe(false)
    expect(current()).toBe(true)
  })

  it('keeps the error on the affected computer and logs only a fixed category', () => {
    const message = 'test@example.invalid gave no plan limits within 30 s'
    const reads = finishPlanRead({}, key, message, target)
    expect(reads[key]).toMatchObject({ target, state: 'failed', error: message })
    expect(planReadWarning(message)).toBe('Could not read the plan limits: network')
    expect(planReadWarning('test@example.invalid 2027-01-31')).toBe(
      'Could not read the plan limits: unknown',
    )
  })
})

describe('settings subscription', () => {
  it('rejects a late settings read after changing computers and keeps it for retry', async () => {
    const writes = new SubscriptionWrites()
    const target = targets()[1]!
    let selected = target.hostId
    const saved: (string | null)[] = []
    const io = {
      enabled: true,
      current: () => true,
      inScope: () => selected === target.hostId,
      read: async ({ agent }: PlanTarget) => agent,
      write: async (id: string | null) => {
        saved.push(id)
      },
    }
    const pending = writes.apply(target, [target], io, { renews: true })
    selected = null
    await pending
    expect(saved).toEqual([])
    expect(writes.get(target).failed).toHaveLength(1)
    selected = target.hostId
    await writes.apply(target, [target], io)
    expect(saved).toEqual(['two'])
    expect(writes.empty).toBe(true)
  })
})

it('retains the latest offline change until an explicit retry for the same owner', async () => {
  const writes = new SubscriptionWrites()
  const sent: unknown[] = []
  let online = false
  const io = {
    enabled: true,
    current: () => true,
    online: (id: string | null) => !id || online,
    read: async (target: PlanTarget) => target.agent,
    write: async (id: string | null, value: unknown) => {
      sent.push([id, value])
    },
  }
  const all = subscriptionTargets(anchor, [hosts[0]!, hosts[5]!], () => true)
  const first = writes.apply(anchor, all, io, { day: today })
  expect(writes.get(anchor)).toMatchObject({ busy: true, saving: { day: today } })
  await first
  expect(sent).toHaveLength(1)
  expect(writes.get(anchor).failed).toEqual([{ target: all[1], change: { day: today } }])
  await writes.apply(anchor, all, io, { day: null })
  expect(writes.get({ ...anchor, agent: other }).failed).toEqual([])
  online = true
  expect(sent).toHaveLength(2)
  await writes.apply(anchor, all, io)
  expect(sent[2]).toEqual(['offline', { agentId: local.id, day: null }])
  expect(writes.empty).toBe(true)
})
