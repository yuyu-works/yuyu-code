import { describe, expect, it } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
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
    f.advance(at(28, 9, 59))
    expect(f.alerts()).toHaveLength(1)
    f.advance(at(28))
    expect(f.alerts()[1]?.title).toBe('Codex明天到期')
    f.wake(at(25))
    f.wake(at(28, 15))
    expect(f.alerts()).toHaveLength(2)
    f.notices.stop()
    f.advance(at(31))
    expect(f.alerts()).toHaveLength(2)
  })

  it('catches up once on install or wake, including across months, and never infers a stop', () => {
    expect(fixture(at(25)).alerts()[0]?.title).toContain('4 天')
    const f = fixture(at(21))
    f.wake(at(28, 14))
    expect(f.alerts().map((item) => item.title)).toEqual(['Codex明天到期'])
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
