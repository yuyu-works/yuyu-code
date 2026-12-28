import { describe, expect, it } from 'vitest'
import type { AgentSubscription } from './agent-subscription'
import {
  isSubscriptionDismissal,
  subscriptionDismissals,
  subscriptionReminders,
  subscriptionTarget,
  type ReminderAgent,
} from './subscription-reminders'

const today = '2027-02-25'
const ending: AgentSubscription = { date: { day: '2027-03-01', source: 'exact' }, renews: false }
const stopped: AgentSubscription = { renews: true, stopped: { at: 100 } }

function agent(subscription?: AgentSubscription, id = 'team-one'): ReminderAgent {
  return {
    id: 'codex',
    name: 'Studio',
    harnessId: 'codex',
    account: { kind: 'account', id, label: 'Pro', email: 'studio@example.org' },
    subscription,
  }
}

function claude(tier?: string, at = 100): ReminderAgent {
  return {
    id: 'claude-code',
    name: 'Studio',
    harnessId: 'claude-code',
    account: { kind: 'account', email: 'studio@example.org', label: 'Claude Max', tier },
    subscription: { renews: true, stopped: { at } },
  }
}

const here = (...agents: ReminderAgent[]) => ({ hostId: null, agents })
const away = (...agents: ReminderAgent[]) => ({ hostId: 'other', agents })

function reload(keys: string[]): string[] {
  const saved: unknown = JSON.parse(JSON.stringify(keys))
  return Array.isArray(saved) ? saved.filter(isSubscriptionDismissal) : []
}

describe('subscriptionReminders', () => {
  it('shows a refusal without a date before any approaching end, even with renewal on', () => {
    const reminders = subscriptionReminders(
      [here(agent(ending)), away(agent(stopped), { ...agent(ending, 'two'), id: 'codex~two' })],
      today,
    )
    expect(reminders).toMatchObject([
      { kind: 'stopped', hostId: 'other', agentId: 'codex' },
      { kind: 'soon', days: 4, date: ending.date, agentId: 'codex~two' },
    ])
  })

  it('keeps dismissal on this refusal across missing readings but shows the next one', () => {
    const show = (sub?: AgentSubscription, dismissed: string[] = []) =>
      subscriptionReminders([here(agent(sub))], today, dismissed)
    const dismissed = show(stopped).flatMap((item) => item.keys)
    expect(dismissed).toHaveLength(1)
    expect(dismissed[0]).toMatch(/^[a-f0-9]{64}\.[a-f0-9]{64}$/)
    expect(isSubscriptionDismissal(dismissed[0])).toBe(true)
    const legacy = show(stopped)[0]!.targetKey
    expect(isSubscriptionDismissal(legacy)).toBe(true)
    expect(show(stopped, [legacy])).toEqual([])
    expect(isSubscriptionDismissal(`studio.${legacy}`)).toBe(false)
    expect(show(undefined, dismissed)).toEqual([])
    expect(show({ ...stopped, routines: 1 }, dismissed)).toEqual([])
    expect(show({ renews: true }, dismissed)).toEqual([])
    expect(show({ ...stopped, stopped: { at: 200 } }, dismissed)).toHaveLength(1)
    expect(subscriptionReminders([here(agent(stopped, 'two'))], today, dismissed)).toHaveLength(1)
  })

  it('dismisses each account in a batch, without hiding a new date or a refusal', () => {
    const batch = [here(agent(ending)), away(agent(stopped, 'two'))]
    const keys = subscriptionReminders(batch, today).flatMap((item) => item.keys)
    expect(keys).toHaveLength(2)
    expect(subscriptionReminders(batch, '2027-02-28', keys)).toEqual([])
    expect(subscriptionReminders([here(agent(stopped))], today, keys)).toHaveLength(1)
    const changed = agent({ renews: false, date: { day: today, source: 'user' } })
    expect(subscriptionReminders([here(changed)], today, keys)).toMatchObject([{ days: 0 }])
  })

  it('chooses the best date and honors an explicit renewal from another computer', () => {
    const estimate = agent({ date: { day: today, source: 'estimated' }, renews: true })
    const exact = agent({ ...ending, date: { ...ending.date!, checkedAt: 20, asOf: today } })
    const old = agent({
      date: { day: '2027-02-24', source: 'exact', checkedAt: 10 },
      renews: false,
    })
    for (const other of [estimate, old]) {
      expect(subscriptionReminders([here(other), away(exact)], today)).toMatchObject([
        { kind: 'soon', date: exact.subscription!.date, hostId: 'other' },
      ])
    }
    const chosen = agent({ renews: true, renewsSet: true })
    expect(subscriptionReminders([here(chosen), away(exact)], today)).toEqual([])
    expect(subscriptionReminders([here(chosen), away(exact)], today, [], ['other'])).toEqual([])
    expect(subscriptionReminders([here(estimate)], today)).toEqual([])
    const manual = agent({ renews: false, renewsSet: true })
    expect(subscriptionReminders([here(estimate), away(manual)], today)).toMatchObject([
      { kind: 'soon', days: 0, date: { source: 'estimated' } },
    ])
    const disabled = { ...agent(stopped), officialDisabled: true }
    expect(subscriptionReminders([here(agent()), away(disabled)], today)).toEqual([])
    expect(subscriptionReminders([here(agent(ending))], '2027-03-02')).toEqual([])
    expect(subscriptionReminders([here(agent(ending))], '2027-02-21')).toEqual([])
  })

  it('uses the best known day but only opens a profile in the selected view', () => {
    const local = here(agent({ date: { day: today, source: 'user' }, renews: false }))
    const remote = away(agent(ending))
    const [notice] = subscriptionReminders([local, remote], today, [], [null])
    expect(notice).toMatchObject({ kind: 'soon', hostId: null, days: 4, date: ending.date })
    expect(subscriptionTarget(notice!, { ...local, online: true })).toBe('account')
    expect(subscriptionReminders([local, remote], today, notice!.keys, ['other'])).toEqual([])
    const later = away(agent({ date: { day: '2027-04-01', source: 'exact' }, renews: false }))
    expect(subscriptionReminders([local, later], today, [], [null])).toEqual([])
  })

  it('keeps workspaces and unnamed profiles separate and never exposes account labels', () => {
    const hidden = { ...agent(stopped), name: 'studio@example.org' }
    const unknown = { ...agent(stopped), account: null, id: 'codex~extra' as const }
    const items = subscriptionReminders(
      [here(hidden, unknown), away(agent(stopped, 'two'), unknown)],
      today,
    )
    expect(items).toHaveLength(4)
    expect(new Set(items.flatMap((item) => item.keys)).size).toBe(4)
    expect(JSON.stringify(items)).not.toMatch(/example.org|team-one/)
    expect(items[0]).toMatchObject({ kind: 'stopped', routines: undefined })
  })

  it('counts one account once and dismisses the stops observed on both computers', () => {
    const first = here(agent({ ...stopped, routines: 2, bots: 0 }))
    const second = away(agent({ ...stopped, stopped: { at: 110 }, routines: 1, bots: 1 }))
    const items = subscriptionReminders([first, second], today)
    expect(items).toMatchObject([{ kind: 'stopped', routines: 3, bots: 1 }])
    for (const host of [first, second]) {
      expect(subscriptionReminders([host], today, items[0]!.keys)).toEqual([])
    }
  })

  it('shows only the profile that stopped again while another computer still reports the old stop', () => {
    const other = away(agent({ ...stopped, stopped: { at: 110 } }))
    const show = (local: ReminderAgent, keys: string[] = []) =>
      subscriptionReminders([other, here(local)], today, keys)
    const dismissed = show(agent(stopped))[0]!.keys
    expect(show(agent(), dismissed)).toEqual([])
    expect(show(agent({ renews: true }), dismissed)).toEqual([])
    const next = agent({ ...stopped, stopped: { at: 200 } })
    const alerts = show(next, dismissed)
    expect(alerts).toMatchObject([{ kind: 'stopped', hostId: null, agentId: 'codex' }])
    expect(alerts[0]!.keys).toHaveLength(1)
    expect(show(next, [...dismissed, ...alerts[0]!.keys])).toEqual([])
    expect(subscriptionReminders([other, here(next)], today, dismissed, ['other'])).toEqual([])
  })

  it('links a late report to a dismissed stop until the account recovers', () => {
    const local = here(agent(stopped))
    const remote = away(agent({ ...stopped, stopped: { at: 90 } }))
    const [first] = subscriptionReminders([local, away()], today)
    const keys = first!.keys
    expect(subscriptionReminders([local, remote], today, keys, ['other'])).toEqual([])
    expect(subscriptionReminders([remote, local], today, keys)).toEqual([])
    const different = away(agent(stopped, 'second'))
    expect(subscriptionReminders([local, different], today, keys)).toMatchObject([
      { hostId: 'other', kind: 'stopped' },
    ])
    const recovered = here(agent({ renews: true }))
    const next = away(agent({ ...stopped, stopped: { at: 200 } }))
    expect(subscriptionReminders([recovered, next], today, keys)).toMatchObject([
      { hostId: 'other', kind: 'stopped' },
    ])
  })

  it('keeps a dismissal when only the other computer loads after a restart', () => {
    const local = here(agent(stopped))
    const remote = away(agent({ ...stopped, stopped: { at: 110 } }))
    for (const [first, other] of [
      [local, remote],
      [remote, local],
    ] as const) {
      const notices = subscriptionReminders([first], today)
      const saved = reload(subscriptionDismissals(notices, 120))
      const linked: string[] = []
      expect(subscriptionReminders([other], today, saved, [other.hostId], linked)).toEqual([])
      expect(linked).toHaveLength(1)
      expect(subscriptionReminders([other], today, saved)).toEqual([])
      expect(subscriptionReminders([other, first], today, saved)).toEqual([])
      const reloaded = reload([...saved, ...linked])
      const next = { ...other, agents: [agent({ ...stopped, stopped: { at: 115 } })] }
      expect(subscriptionReminders([next], today, reloaded)).toMatchObject([
        { kind: 'stopped', hostId: other.hostId },
      ])
    }
  })

  it('does not extend a dismissal to a new stop or a different workspace after restart', () => {
    const notices = subscriptionReminders([here(agent(stopped))], today)
    const saved = reload(subscriptionDismissals(notices, 120))
    const next = away(agent({ ...stopped, stopped: { at: 121 } }))
    const different = away(agent(stopped, 'second'))
    for (const hosts of [[next], [different], [here(agent(stopped)), next]]) {
      expect(subscriptionReminders(hosts, today, saved)).toMatchObject([
        { kind: 'stopped', hostId: 'other' },
      ])
    }
    expect(JSON.stringify(saved)).not.toMatch(/team-one|studio|example.org/)
  })

  it.each(['5x', '10x', '20x'])(
    'keeps only exact stops hidden after a failed link for %s',
    (tier) => {
      const local = here(claude(tier))
      const saved = subscriptionDismissals(subscriptionReminders([local], today), 120)
      const next = away(claude(tier, 115))
      for (const report of [
        claude(tier, 110),
        claude(undefined, 110),
        { ...claude(), subscription: { renews: true } },
      ]) {
        const linked: string[] = []
        const cutoffs = new Set<string>()
        expect(subscriptionReminders([away(report)], today, saved, [], linked, cutoffs)).toEqual([])
        const failed = reload(saved.map((key) => (cutoffs.has(key) ? `!${key}` : key)))
        expect(subscriptionReminders([local], today, failed)).toEqual([])
        for (const history of [failed, reload([...saved, ...linked])]) {
          for (const hosts of [[next], [local, next]]) {
            expect(subscriptionReminders(hosts, today, history)).toMatchObject([
              { kind: 'stopped', hostId: 'other' },
            ])
          }
        }
      }
    },
  )

  it('keeps a dismissed stop hidden while the other computer loads its tier after restart', () => {
    const local = here(claude('5x'))
    const saved = reload(subscriptionDismissals(subscriptionReminders([local], today), 120))
    const remote = away(claude(undefined, 110))
    const ready = away(claude('5x', 110))
    for (const visible of [undefined, ['other']]) {
      const linked: string[] = []
      expect(subscriptionReminders([remote], today, saved, visible, linked)).toEqual([])
      const reloaded = reload([...saved, ...linked])
      for (const hosts of [[remote], [local, remote], [ready], [ready, local]]) {
        expect(subscriptionReminders(hosts, today, reloaded, visible)).toEqual([])
      }
      for (const tier of [undefined, '5x']) {
        const next = away(claude(tier, 115))
        expect(subscriptionReminders([next], today, reloaded, visible)).toMatchObject([
          { kind: 'stopped', hostId: 'other' },
        ])
      }
    }
  })

  it.each(['5x', '10x', '20x'])(
    'keeps a new refusal dismissed when the remote %s tier arrives',
    (tier) => {
      const local = here(claude(tier))
      const prior = subscriptionDismissals(subscriptionReminders([local], today), 120)
      const pending = away(claude(undefined, 200))
      const notices = subscriptionReminders([pending], today, reload(prior), ['other'])
      expect(notices).toMatchObject([{ hostId: 'other', kind: 'stopped' }])
      const saved = reload([...prior, ...subscriptionDismissals(notices, 220)])
      const ready = away(claude(tier, 200))
      for (const hosts of [[pending], [local, ready], [ready]]) {
        expect(subscriptionReminders(hosts, today, saved)).toEqual([])
      }
      expect(subscriptionReminders([away(claude(tier, 210))], today, saved)).toHaveLength(1)
      const different = away(claude(tier === '5x' ? '10x' : '5x', 200))
      expect(subscriptionReminders([different], today, saved)).toHaveLength(1)
    },
  )

  it('only carries a tierless dismissal to one matching tier without a workspace', () => {
    const notices = subscriptionReminders([away(claude())], today)
    const saved = reload(subscriptionDismissals(notices, 120))
    const max = claude('5x')
    const ready = away(max)
    expect(subscriptionReminders([ready], today, saved)).toEqual([])
    const workspace = { ...max, account: { ...max.account!, id: 'workspace' } }
    for (const other of [claude('10x'), workspace]) {
      const hosts = [here(other), ready]
      expect(subscriptionReminders(hosts, today, saved, ['other'])).toHaveLength(1)
    }
    expect(subscriptionReminders([away(workspace)], today, saved)).toHaveLength(1)
  })

  it.each(['5x', '10x', '20x'])(
    'remembers the confirmed tier %s of a dismissal when another computer loads first',
    (tier) => {
      const notices = subscriptionReminders([here(claude())], today)
      const saved = subscriptionDismissals(notices, 120)
      const local = here(claude(tier))
      const linked: string[] = []
      expect(subscriptionReminders([local], today, saved, undefined, linked)).toEqual([])
      const history = reload([...saved, ...linked])

      const pending = away(claude(undefined, 110))
      const late: string[] = []
      expect(subscriptionReminders([pending], today, history, ['other'], late)).toEqual([])
      for (const otherTier of ['5x', '10x', '20x']) {
        if (otherTier === tier) continue
        const other = away(claude(otherTier, 110))
        const expected = subscriptionReminders([other], today)
        expect(expected).toMatchObject([{ kind: 'stopped', hostId: 'other' }])
        for (const keys of [history, reload([...history, ...late])]) {
          expect(subscriptionReminders([other], today, keys)).toEqual(expected)
          expect(subscriptionReminders([other, local], today, keys)).toEqual(expected)
        }
      }

      const same = claude(tier, 110)
      expect(subscriptionReminders([away(same)], today, history)).toEqual([])
      expect(subscriptionReminders([away(claude(tier, 121))], today, history)).toHaveLength(1)
      const workspace = away({ ...same, account: { ...same.account!, id: 'workspace' } })
      expect(subscriptionReminders([workspace], today, history)).toHaveLength(1)
    },
  )

  it('keeps a recovery recorded before confirming the dismissed tier outside the view', () => {
    const healthy = away({ ...claude(), subscription: { renews: true } })
    const notices = subscriptionReminders([here(claude()), healthy], today)
    const saved = subscriptionDismissals(notices, 120)
    const linked: string[] = []
    subscriptionReminders([here(claude('5x'))], today, saved, ['other'], linked)
    const history = reload([...saved, ...linked])
    for (const tier of ['5x', '10x']) {
      const remote = away(claude(tier, 110))
      expect(subscriptionReminders([remote], today, history)).toMatchObject([
        { kind: 'stopped', hostId: 'other' },
      ])
    }
  })

  it.each(['5x', '10x', '20x'])(
    'keeps a new refusal visible when %s loads after recovery and an older tierless dismissal',
    (tier) => {
      const saved = subscriptionDismissals(subscriptionReminders([here(claude())], today), 120)
      const local = here(claude(tier, 200))
      const healthy = away({ ...claude(), subscription: { renews: true } })
      const read = (
        hosts: Parameters<typeof subscriptionReminders>[0],
        visible: (string | null)[],
      ) => {
        const linked: string[] = []
        const notices = subscriptionReminders(hosts, today, reload(saved), visible, linked)
        saved.push(...linked)
        return notices
      }
      read([here({ ...claude(tier), subscription: { renews: true } })], [null])
      expect(read([local, away(claude(undefined, 201))], ['other'])).toHaveLength(1)
      expect(read([local, healthy], ['other'])).toEqual([])
      const notices = read([local, healthy], [null])
      expect(notices).toMatchObject([{ kind: 'stopped', hostId: null }])
      saved.push(...subscriptionDismissals(notices, 220))
      expect(read([local, healthy], [null])).toEqual([])
      const pending = away(claude(undefined, 210))
      const ready = away(claude(tier, 210))
      for (const hosts of [[local, pending], [local, ready], [ready]]) {
        expect(read(hosts, ['other'])).toMatchObject([{ kind: 'stopped', hostId: 'other' }])
      }
    },
  )

  it('does not transfer a tier dismissal to another account or a new refusal', () => {
    const local = here(claude('5x'))
    const saved = reload(subscriptionDismissals(subscriptionReminders([local], today), 120))
    const next = away(claude(undefined, 121))
    const fresh = subscriptionReminders([next], today, saved)
    expect(fresh).toHaveLength(1)
    expect(fresh).toEqual(subscriptionReminders([next], today))
    const pending = claude(undefined, 110)
    const linked: string[] = []
    subscriptionReminders([away(pending)], today, saved, undefined, linked)
    const history = reload([...saved, ...linked])
    const account = pending.account!
    for (const other of [
      claude('20x', 110),
      { ...pending, account: { ...account, label: 'Claude Pro' } },
      { ...pending, account: { ...account, email: 'other@example.org' } },
      { ...pending, account: { ...account, id: 'workspace' } },
      { ...pending, account: { ...account, email: null } },
      { ...pending, harnessId: 'codex' as const },
    ]) {
      const host = away(other)
      const notices = subscriptionReminders([host], today, history)
      expect(notices).toEqual(subscriptionReminders([host], today))
      expect(notices).toHaveLength(1)
    }
  })

  it('requires one unambiguous tier across saved dismissals and the full snapshot', () => {
    const max = here(claude('5x'))
    const ultra = here(claude('10x'))
    const remote = away(claude())
    const saved = subscriptionDismissals(subscriptionReminders([max], today), 120)
    const both = [...saved, ...subscriptionDismissals(subscriptionReminders([ultra], today), 130)]
    expect(subscriptionReminders([remote], today, reload(both))).toHaveLength(1)
    expect(subscriptionReminders([ultra, remote], today, saved, ['other'])).toHaveLength(1)
  })

  it('recognizes a recovery before the tier loads even outside the current view', () => {
    const local = here(claude('5x'))
    const saved = subscriptionDismissals(subscriptionReminders([local], today), 120)
    const healthy = away({ ...claude(), subscription: { renews: true } })
    const linked: string[] = []
    subscriptionReminders([healthy], today, saved, [], linked)
    const history = reload([...saved, ...linked])
    expect(subscriptionReminders([away(claude())], today, history)).toHaveLength(1)
    expect(subscriptionReminders([away(claude('5x'))], today, history)).toHaveLength(1)
  })

  it('remembers a healthy profile seen alone before its first refusal', () => {
    const notices = subscriptionReminders([here(agent(stopped))], today)
    const saved = reload(subscriptionDismissals(notices, 120))
    const linked: string[] = []
    subscriptionReminders([away(agent({ renews: true }))], today, saved, [], linked)
    const next = away(agent({ ...stopped, stopped: { at: 110 } }))
    expect(subscriptionReminders([next], today, reload([...saved, ...linked]))).toMatchObject([
      { kind: 'stopped', hostId: 'other' },
    ])
  })

  it('links an unseen report again after a second dismissal on just one computer', () => {
    const local = here(agent(stopped))
    const remote = away(agent({ ...stopped, stopped: { at: 110 } }))
    const saved = subscriptionDismissals(subscriptionReminders([local, remote], today), 120)
    const again = here(agent({ ...stopped, stopped: { at: 200 } }))
    const notices = subscriptionReminders([again], today, saved)
    expect(notices).toMatchObject([{ kind: 'stopped', hostId: null }])
    const reloaded = reload([...saved, ...subscriptionDismissals(notices, 220)])
    const linked: string[] = []
    expect(subscriptionReminders([remote], today, reloaded, undefined, linked)).toEqual([])
    const late = away(agent({ ...stopped, stopped: { at: 210 } }))
    expect(subscriptionReminders([late], today, reload([...reloaded, ...linked]))).toEqual([])
    const next = away(agent({ ...stopped, stopped: { at: 230 } }))
    expect(subscriptionReminders([next], today, reloaded)).toMatchObject([
      { kind: 'stopped', hostId: 'other' },
    ])
  })

  it('keeps a late dismissal after reload and detects a new refusal on that computer', () => {
    const local = here(agent(stopped))
    const remote = away(agent({ ...stopped, stopped: { at: 110 } }))
    const keys = subscriptionReminders([local], today)[0]!.keys
    const linked: string[] = []
    expect(subscriptionReminders([remote, local], today, keys, [null], linked)).toEqual([])
    expect(linked).toHaveLength(2)
    const saved = linked.filter(isSubscriptionDismissal)
    expect(subscriptionReminders([remote], today, saved)).toEqual([])
    expect(subscriptionReminders([local, away(agent())], today, saved)).toEqual([])
    const recovered = away(agent({ renews: true }))
    expect(subscriptionReminders([local, recovered], today, saved)).toEqual([])
    const next = away(agent({ ...stopped, stopped: { at: 200 } }))
    expect(subscriptionReminders([local, next], today, saved)).toMatchObject([
      { kind: 'stopped', hostId: 'other' },
    ])
    const again: string[] = []
    expect(subscriptionReminders([local, remote], today, saved, undefined, again)).toEqual([])
    expect(new Set(again)).toEqual(new Set(saved))
  })

  it('tracks a new refusal per profile even if another profile first stopped at that time', () => {
    const another = { ...agent({ ...stopped, stopped: { at: 110 } }), id: 'codex~two' as const }
    const show = (one: ReminderAgent, keys: string[] = []) =>
      subscriptionReminders([here(another, one)], today, keys)
    const dismissed = show(agent(stopped))[0]!.keys
    expect(show(agent({ renews: true }), dismissed)).toEqual([])
    expect(show(agent(another.subscription), dismissed)).toMatchObject([{ agentId: 'codex' }])
  })

  it('does not mistake a previously healthy profile for a late snapshot', () => {
    const local = here(agent(stopped))
    const remote = away(agent({ renews: true }))
    const keys = subscriptionReminders([local, remote], today)[0]!.keys
    const next = away(agent({ ...stopped, stopped: { at: 210 } }))
    expect(subscriptionReminders([local, next], today, keys)).toMatchObject([
      { kind: 'stopped', hostId: 'other' },
    ])
    const first = subscriptionReminders([local], today)[0]!.keys
    const linked: string[] = []
    expect(subscriptionReminders([local, remote], today, first, [], linked)).toEqual([])
    expect(subscriptionReminders([local, next], today, linked)).toMatchObject([
      { kind: 'stopped', hostId: 'other' },
    ])
  })

  it('links a stop dismissed from either filtered view to all known readings of that account', () => {
    const local = here(agent(stopped))
    const remote = away(agent({ ...stopped, stopped: { at: 110 } }))
    const hosts = [local, remote]
    for (const [from, to] of [
      [null, 'other'],
      ['other', null],
    ] as const) {
      const items = subscriptionReminders(hosts, today, [], [from])
      expect(items).toMatchObject([{ hostId: from }])
      expect(items[0]!.keys).toHaveLength(2)
      expect(subscriptionReminders(hosts, today, items[0]!.keys, [to])).toEqual([])
    }
  })

  it('resolves email-only profiles before filtering without conflating two workspaces', () => {
    const old = agent({ ...stopped, stopped: { at: 110 } })
    old.account = { kind: 'account', label: 'Pro', email: 'studio@example.org' }
    const hosts = [here(agent(stopped)), away(old)]
    const [notice] = subscriptionReminders(hosts, today, [], ['other'])
    expect(notice).toMatchObject({ hostId: 'other' })
    expect(subscriptionReminders(hosts, today, notice!.keys, [null])).toEqual([])
    const third = { hostId: 'third', agents: [agent(stopped, 'team-two')] }
    const ambiguous = [...hosts, third]
    const [local] = subscriptionReminders(ambiguous, today, [], [null])
    expect(subscriptionReminders(ambiguous, today, local!.keys, ['other', 'third'])).toMatchObject([
      { hostId: 'other' },
      { hostId: 'third' },
    ])
  })

  it('keeps the original host, account and event when following a cached reminder', () => {
    const remote = away(agent(stopped))
    const [item] = subscriptionReminders([remote], today)
    expect(subscriptionTarget(item!, { ...remote, online: false })).toBe('reconnect')
    expect(subscriptionTarget(item!, { ...here(agent(stopped)), online: true })).toBe('unavailable')
    const target = (...agents: ReminderAgent[]) =>
      subscriptionTarget(item!, { ...away(...agents), online: true })
    expect(target()).toBe('unavailable')
    expect(target(agent())).toBe('unavailable')
    expect(target({ ...agent(stopped), disabled: true })).toBe('unavailable')
    expect(target({ ...agent(stopped), registered: false })).toBe('unavailable')
    expect(target(agent(stopped, 'two'))).toBe('unavailable')
    expect(target({ ...agent(stopped), id: 'codex~two' })).toBe('unavailable')
    expect(target(agent({ renews: true }))).toBe('unavailable')
    expect(target(agent({ ...stopped, stopped: { at: 200 } }))).toBe('unavailable')
    expect(target(agent(stopped))).toBe('account')
  })

  it('checks an expiring account again even when its profile and date have not changed', () => {
    const [item] = subscriptionReminders([here(agent(ending))], today)
    const target = (current: ReminderAgent) =>
      subscriptionTarget(item!, { ...here(current), online: true })
    expect(target(agent(ending, 'two'))).toBe('unavailable')
    expect(target({ ...agent(ending), officialDisabled: true })).toBe('unavailable')
    expect(target(agent(ending))).toBe('account')
    expect(JSON.stringify(item)).not.toMatch(/example.org|team-one/)
  })
})
