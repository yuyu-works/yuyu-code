import { describe, expect, it } from 'vitest'
import type { AgentSubscription } from './agent-subscription'
import { subscriptionReminders, type ReminderAgent } from './subscription-reminders'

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

const here = (...agents: ReminderAgent[]) => ({ hostId: null, agents })
const away = (...agents: ReminderAgent[]) => ({ hostId: 'other', agents })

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
    expect(dismissed[0]).toMatch(/^[a-f0-9]{64}$/)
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
})
