import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ExpiryReceipts } from './host/subscription-receipts'
import { describe, expect, it } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { attentionTarget } from '@shared/attention'
import { matchesExpiryAgent } from '@shared/subscription-expiry'
import type { AgentSubscription } from '@shared/agent-subscription'
import { SubscriptionNotices, expiryMessage, type ExpiryState } from './subscription-notices'

const at = (day: number, hour = 10, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
const plan = (day = '2026-12-29'): AgentSubscription => ({
  date: { day, source: 'user' },
  renews: false,
})
const profile = (id = 'codex', account = 'acct_test_1234', name = 'Codex') =>
  ({
    id,
    name,
    harnessId: 'codex',
    account: { kind: 'account', email: 'test@example.invalid', label: 'Pro', id: account },
    subscription: plan(),
  }) as AgentStatus

function fixture(
  start: number,
  agents = [profile()],
  state: ExpiryState = { namespace: 'one', stops: {} },
) {
  let now = start
  const messages: ReturnType<typeof expiryMessage>[] = []
  let timer: { run: () => void; at: number } | undefined
  const notices = new SubscriptionNotices({
    state,
    save: () => {},
    statuses: () => agents,
    locale: () => 'zh-CN',
    send: (notice) => messages.push(notice),
    now: () => now,
    schedule: (run, delay) => {
      timer = { run, at: now + delay }
      return () => {
        timer = undefined
      }
    },
  })
  notices.check()
  const advance = (to: number) => {
    while (timer && timer.at <= to) {
      now = timer.at
      timer.run()
    }
    now = to
  }
  return {
    agents,
    notices,
    state,
    messages,
    advance,
    wake: (to: number) => {
      now = to
      notices.check()
    },
    alerts: () => messages.filter((item) => item.items.length),
  }
}

describe('subscription reminders on the host calendar', () => {
  it('fires at both local tens without a status event and never replays a skipped tier', () => {
    const f = fixture(at(22, 9, 59))
    expect(f.alerts()).toHaveLength(0)
    f.advance(at(22))
    expect(f.alerts()[0]?.title).toBe('Codex 7 天后到期')
    expect(f.alerts()[0]?.body).toContain('12月29日')
    const tiers = () => new Set(f.alerts().map((message) => message.key))
    f.advance(at(28, 9, 59))
    expect(tiers().size).toBe(1)
    f.advance(at(28))
    const last = f.alerts().at(-1)!
    expect(last.title).toBe('Codex 明天到期')
    expect(tiers().size).toBe(2)
    f.wake(at(25))
    expect(f.alerts().at(-1)?.key).toBe(last.key)
    f.wake(at(28, 15))
    expect(tiers().size).toBe(2)
    const count = f.messages.length
    f.notices.stop()
    f.advance(at(31))
    expect(f.messages).toHaveLength(count)
  })

  it('catches up once on install or wake, including across months, and never infers a stop', () => {
    expect(fixture(at(25)).alerts()[0]?.title).toContain('4 天')
    const f = fixture(at(21))
    f.wake(at(28, 14))
    expect(f.alerts().map((item) => item.title)).toEqual(['Codex 明天到期'])
    expect(fixture(at(29)).alerts()[0]?.title).toContain('今天')
    expect(fixture(at(30)).alerts()).toEqual([])
    const a = profile()
    a.subscription = plan('2027-01-02')
    expect(fixture(at(26), [a]).alerts()[0]?.title).toContain('7 天')
  })

  it('respects source, renewal overrides, changes of date and cancellation', () => {
    const a = profile()
    a.subscription = { date: { day: '2026-12-29', source: 'estimated' }, renews: true }
    const f = fixture(at(25), [a])
    expect(f.messages).toHaveLength(0)
    a.subscription.renews = false
    a.subscription.renewsSet = true
    f.notices.check()
    expect(f.alerts()[0]?.title).toContain('约')
    a.subscription = plan('2027-02-02')
    f.notices.check()
    expect(f.messages.at(-1)?.items).toEqual([])
    a.subscription = { date: { day: '2026-12-30', source: 'exact' }, renews: false }
    f.notices.check()
    expect(f.alerts().at(-1)?.title).toContain('5 天')
    a.subscription.renews = true
    f.notices.check()
    expect(f.messages.at(-1)?.items).toEqual([])
  })

  it('distinguishes an old stopped snapshot from a live refusal, then rearms after recovery', () => {
    const a = profile()
    a.subscription = { renews: true, stopped: { at: at(20) } }
    const f = fixture(at(25), [a])
    expect(f.messages).toEqual([])
    f.notices.refused(a.id)
    f.notices.refused(a.id)
    expect(f.alerts().map((msg) => msg.level)).toEqual(['stopped'])
    const next = fixture(at(26), [a], f.state)
    expect(next.alerts()).toEqual([])
    next.notices.refused(a.id)
    expect(next.alerts()).toEqual([])
    a.subscription = { renews: true }
    next.notices.check()
    a.subscription = { renews: true, stopped: { at: at(26) } }
    next.notices.refused(a.id)
    expect(next.alerts()[0]?.key).not.toBe(f.alerts()[0]?.key)
    expect(next.alerts()[0]?.level).toBe('stopped')
  })

  it('persists each device receipt and covers a missed earlier tier in the same cycle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'expiry-receipt-'))
    try {
      const before = new ExpiryReceipts(dir, 'push')
      expect(await before.ready()).toBe(true)
      const first = fixture(at(22)).alerts()[0]!
      const last = fixture(at(28)).alerts()[0]!
      await before.accepted('phone', last.items)
      const after = new ExpiryReceipts(dir, 'push')
      expect(await after.ready()).toBe(true)
      expect(after.unseen('phone', last.items)).toEqual([])
      expect(after.unseen('phone', first.items)).toEqual([])
      expect(after.unseen('other', last.items)).toEqual(last.items)
      const changed = profile()
      changed.subscription = plan('2026-12-30')
      expect(after.unseen('phone', fixture(at(29), [changed]).alerts()[0]!.items)).toHaveLength(1)
      const data = await readFile(join(dir, 'subscription-push-receipts.json'), 'utf8')
      expect(data).not.toMatch(/@|2026-|acct_test|Codex|phone/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rechecks the account on click and retargets a pending notice when a profile goes away', () => {
    const a = profile()
    const b = profile('codex~b')
    const f = fixture(at(25), [a, b])
    const first = f.alerts()[0]!
    const command = attentionTarget(first)?.command
    if (command?.kind !== 'open-subscription' || !command.agentId) throw new Error('No route')
    expect(matchesExpiryAgent([a], command.agentId, command.group)).toBe(true)
    expect(matchesExpiryAgent([profile('codex', 'another')], command.agentId, command.group)).toBe(
      false,
    )
    expect(matchesExpiryAgent([{ ...a, disabled: true }], command.agentId, command.group)).toBe(
      false,
    )
    expect(matchesExpiryAgent([b], command.agentId, command.group)).toBe(false)
    f.agents.shift()
    f.notices.check()
    expect(f.alerts()[1]).toMatchObject({ key: first.key, agentId: b.id })
    a.account = null
    expect(matchesExpiryAgent([a], command.agentId, command.group)).toBe(false)
    expect(matchesExpiryAgent([a], a.id, null)).toBe(false)
    expect(matchesExpiryAgent([b], b.id, null)).toBe(false)
  })

  it('uses opaque stable markers, distinct workspaces and host-local anonymous profiles', () => {
    const a = profile('codex', 'acct_test_1234', 'test@example.invalid')
    const b = profile('codex~b', 'acct_test_1234', 'acct_test_1234')
    const c = profile('codex~c', 'acct_test_5678', '123456789')
    const f = fixture(at(25), [a, b, c])
    const msg = f.alerts()[0]!
    expect(msg.keys).toHaveLength(2)
    expect(msg.agentId).toBeUndefined()
    expect(JSON.stringify([msg, f.state])).not.toMatch(/@|acct_test|123456789/)
    expect(msg.keys).toContain(fixture(at(25), [b]).alerts()[0]?.key)
    a.account = b.account = null
    const anonymous = fixture(at(25), [a, b]).alerts()[0]!
    expect(new Set(anonymous.keys).size).toBe(2)
    expect(anonymous.keys).not.toContain(
      fixture(at(25), [a], { namespace: 'two', stops: {} }).alerts()[0]?.key,
    )
  })
})

it('refreshes the remaining days before a delayed delivery without changing its tier', () => {
  const f = fixture(at(22))
  const first = f.messages[0]!
  f.wake(at(25))
  expect(f.messages.at(-1)).toMatchObject({ key: first.key, title: 'Codex 4 天后到期' })
  f.wake(at(28))
  const last = f.messages.at(-1)!
  f.wake(at(29))
  expect(f.messages.at(-1)).toMatchObject({ key: last.key, title: 'Codex 今天到期' })
})

it.each([true, false])(
  'refreshes late impact counts without another refusal (stopped %s)',
  (stopped) => {
    const a = profile()
    if (stopped) a.subscription = { renews: true, stopped: { at: at(28) } }
    const f = fixture(at(28), [a])
    if (stopped) f.notices.refused(a.id)
    const first = f.messages[0]!
    a.subscription = { ...a.subscription!, routines: 1, bots: 2 }
    f.notices.check()
    f.notices.check()
    expect(f.messages.at(-1)).toMatchObject({
      key: first.key,
      body: expect.stringContaining('1 个定时任务、2 个 Bot'),
    })
    expect(f.messages).toHaveLength(2)
  },
)

it('does not follow an old Web Push without an account proof after sign-in changes', () => {
  const changed = profile('codex', 'replacement')
  expect(matchesExpiryAgent([changed], changed.id)).toBe(false)
})

it('spaces subscription names and affected work in each language', () => {
  const base = fixture(at(28)).alerts()[0]!.items[0]!
  const stopped = { ...base, soon: undefined, routines: 1, bots: 1 }
  expect(expiryMessage([stopped], 'zh-CN')).toMatchObject({
    title: 'Codex 的订阅停了',
    body: '没续费，或者扣款没成。1 个定时任务、1 个 Bot 停下来了。',
  })
  expect(
    expiryMessage([{ ...stopped, name: 'Claude 工作室', routines: 0 }], 'zh-CN'),
  ).toMatchObject({
    title: 'Claude 工作室的订阅停了',
    body: '没续费，或者扣款没成。1 个 Bot 停下来了。',
  })
  expect(expiryMessage([{ ...stopped, bots: 0 }], 'zh-CN').body).toBe(
    '没续费，或者扣款没成。1 个定时任务停下来了。',
  )
  expect(expiryMessage([{ ...base, routines: 2, bots: 1 }], 'zh-CN').body).toBe(
    '到期后 2 个定时任务、1 个 Bot 会停下来。可以先换个账号。',
  )
  expect(expiryMessage([{ ...base, name: 'Codex 备用' }], 'zh-CN')).toMatchObject({
    title: 'Codex 备用明天到期',
    body: '到期以后开不了新会话。可以先换个账号。',
  })
  expect(expiryMessage([stopped], 'en')).toMatchObject({
    title: 'The subscription for Codex has stopped',
    body: 'The subscription didn’t renew or payment failed. Work has stopped for 1 routine and 1 Bot.',
  })
  expect(expiryMessage([base], 'en').title).toBe('Codex expires tomorrow')
})
