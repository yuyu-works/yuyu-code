import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, YuyuRole } from '@shared/agent-host'
import { localDay } from '@shared/remote/relay-report'
import type { AgentId, ConfigOption } from '@shared/thread'
import { AgentModelPicker } from '@renderer/features/agents/agent-model-picker'
import {
  pickerAlternatives,
  pickerSubscriptionTag,
} from '@renderer/features/session/new-session/picker-subscription'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { useAgentsStore } from '@renderer/stores/agents'
import { seedStores } from './fixtures'

const fixture = vi.hoisted(() => ({ enabled: true, check: vi.fn(async () => undefined) }))
vi.mock('@shared/subscription-expiry', async (original) => ({
  ...(await original<typeof import('@shared/subscription-expiry')>()),
  get SUBSCRIPTION_NOTICES() {
    return fixture.enabled
  },
}))
vi.mock('@renderer/stores/usage', async (original) => ({
  ...(await original<typeof import('@renderer/stores/usage')>()),
  refreshLimits: fixture.check,
}))

const now = new Date(2026, 0, 28, 19).getTime()
const stopped = { renews: true, stopped: { at: now } }
const config: ConfigOption[] = [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    name: 'Model',
    value: 'first',
    choices: [
      { value: 'first', name: 'First' },
      { value: 'second', name: 'Second' },
    ],
  },
]

function profile(id: AgentId, overrides: Partial<AgentStatus> = {}): AgentStatus {
  return {
    ...useAgentsStore.getState().byId['claude-code']!,
    id,
    name: id,
    account: { kind: 'account', label: 'Plan', email: null, id },
    subscription: { renews: true },
    ...overrides,
  }
}

beforeEach(async () => {
  fixture.enabled = true
  fixture.check.mockClear()
  seedStores()
  await applyLanguage('en')
})
afterEach(cleanup)

describe('New session subscription picker', () => {
  it('uses local calendar days and keeps a passed date distinct from a refusal', () => {
    const t = i18n.getFixedT('en', 'agents')
    const tag = (day: string, renews = false) =>
      pickerSubscriptionTag(
        profile('claude-code', { subscription: { date: { day, source: 'estimated' }, renews } }),
        now,
        t,
      )
    expect(tag('2026-01-27')).toBeNull()
    expect(tag('2026-01-28')?.subscription).toBe('soon')
    expect(tag('2026-01-29', true)).toBeNull()
    expect(tag('2026-02-04')?.subscription).toBe('soon')
    expect(tag('2026-02-05')).toBeNull()
  })

  it.each([
    ['en', 'Stopped', 'Expected to end today', 'Ends in 1 day'],
    ['zh-CN', '已停', '约在今天到期', '1 天后到期'],
  ] as const)('uses the account list labels in %s', async (language, stop, estimated, exact) => {
    await applyLanguage(language)
    const tag = (subscription: AgentStatus['subscription']) =>
      pickerSubscriptionTag(
        profile('claude-code', { subscription }),
        now,
        i18n.getFixedT(language, 'agents'),
      )
    expect(tag(stopped)).toMatchObject({ subscription: 'stopped', text: stop })
    expect(tag({ renews: false, date: { day: '2026-01-28', source: 'estimated' } })).toMatchObject({
      subscription: 'soon',
      text: estimated,
    })
    expect(tag({ renews: false, date: { day: '2026-01-29', source: 'exact' } })).toMatchObject({
      subscription: 'soon',
      text: exact,
    })
  })

  it('rejects an invalid day even when it would roll over into the next week', () => {
    const subscription = { renews: false, date: { day: '2026-01-32', source: 'user' } } as const
    expect(
      pickerSubscriptionTag(
        profile('claude-code', { subscription }),
        now,
        i18n.getFixedT('en', 'agents'),
      ),
    ).toBeNull()
  })

  it('offers only distinct, usable accounts of the same harness', () => {
    const source = profile('claude-code', { subscription: stopped })
    const spare = profile('claude-code~spare')
    const agents = [
      source,
      profile('claude-code~alias', { account: source.account }),
      profile('claude-code~off', { disabled: true }),
      profile('claude-code~hidden', { hidden: true }),
      profile('claude-code~external', { officialDisabled: true }),
      profile('claude-code~login', { signIn: 'required' }),
      profile('claude-code~expired', { credentialExpired: true }),
      profile('claude-code~failed', { state: 'failed' }),
      profile('claude-code~stopped', { subscription: stopped }),
      profile('claude-code~limited', {
        limits: [
          {
            window: 'seven_day',
            label: 'Weekly',
            usedPercent: 100,
            resetsAt: now + 1000,
            observedAt: now,
            state: 'reached',
          },
        ],
      }),
      profile('codex', { harnessId: 'codex' }),
      spare,
      profile('claude-code~duplicate', { account: spare.account }),
    ]
    const choices = pickerAlternatives(source, agents, now, new Map(), new Map(), {}, [])
    expect(choices.map((item) => item.status.id)).toEqual([spare.id])
  })

  it('keeps the model picker interactive right up to the end date', () => {
    const status = profile('claude-code', {
      subscription: { renews: false, date: { day: localDay(Date.now()), source: 'exact' } },
    })
    const choose = vi.fn(async () => true)
    const view = render(
      <AgentModelPicker
        open
        hostId={null}
        surface="newSession"
        agents={[status]}
        agentId={status.id}
        config={config}
        onChangeOption={choose}
      />,
    )
    view.getByRole('tab', { name: /^claude-code,/ })
    fireEvent.click(view.getByRole('option', { name: /^Second/ }))
    expect(choose).toHaveBeenCalledExactlyOnceWith('model', 'second')
  })

  it.each(['en', 'zh-CN'] as const)(
    'only changes account on explicit selection (%s)',
    async (language) => {
      await applyLanguage(language)
      const source = profile('claude-code', { subscription: stopped })
      const spare = profile('claude-code~spare')
      const pick = vi.fn()
      const { getByRole } = render(
        <AgentModelPicker
          open
          hostId={null}
          surface="newSession"
          agents={[profile('codex', { harnessId: 'codex' }), spare, source]}
          agentId="codex"
          config={config}
          onPickModel={pick}
        />,
      )
      const tab = getByRole('tab', { name: /^claude-code,/ })
      fireEvent.click(tab)
      fireEvent.keyDown(tab, { key: 'ArrowRight' })
      const panel = getByRole('region')
      expect(document.activeElement).toBe(panel)
      fireEvent.keyDown(panel, { key: 'ArrowLeft' })
      expect(document.activeElement).toBe(tab)
      const buttons = within(panel)
      fireEvent.click(
        buttons.getByRole('button', { name: i18n.t('agents:pickerSubscription.recheck') }),
      )
      expect(fixture.check).toHaveBeenCalledWith(source.id, null, { force: true })
      expect(pick).not.toHaveBeenCalled()
      fireEvent.click(buttons.getByRole('button', { name: /spare/ }))
      expect(pick).toHaveBeenCalledExactlyOnceWith({
        agentId: spare.id,
        modelValue: null,
        modelOptionId: null,
        pendingOptions: {},
      })
    },
  )

  describe.each(['en', 'zh-CN'] as const)('live subscription state (%s)', (language) => {
    beforeEach(() => applyLanguage(language))

    it('keeps a role from switching to a stopped account that needs sign-in', () => {
      const source = profile('claude-code', { subscription: stopped, signIn: 'required' })
      const role: YuyuRole = {
        ref: 'review',
        title: 'Review',
        description: '',
        origin: { kind: 'user' },
        suggests: { agent: source.id },
      }
      const current = profile('codex', { harnessId: 'codex' })
      const spare = profile('claude-code~spare')
      const pickRole = (status: AgentStatus, surface: 'newSession' | 'session' = 'newSession') => {
        const choose = vi.fn()
        const view = render(
          <AgentModelPicker
            open
            hostId={null}
            surface={surface}
            agents={[current, status, spare]}
            agentId={current.id}
            config={config}
            roles={[role]}
            onChooseRole={choose}
          />,
        )
        fireEvent.click(view.getByRole('tab', { name: i18n.t('session:newSession.role.group') }))
        fireEvent.click(view.getByRole('option', { name: /^Review/ }))
        view.unmount()
        return choose
      }
      expect(pickRole(source)).toHaveBeenCalledExactlyOnceWith(role, null)
      expect(pickRole({ ...source, subscription: undefined })).toHaveBeenCalledExactlyOnceWith(
        role,
        source.id,
      )
      expect(pickRole(source, 'session')).toHaveBeenCalledExactlyOnceWith(role, source.id)
      fixture.enabled = false
      expect(pickRole(source)).toHaveBeenCalledExactlyOnceWith(role, source.id)
    })

    it('keeps sign-in and an explicit alternative alongside the stop explanation', () => {
      const source = profile('claude-code', {
        subscription: stopped,
        signIn: 'required',
        credentialExpired: true,
      })
      const spare = profile('claude-code~spare')
      const pick = vi.fn()
      const view = render(
        <AgentModelPicker
          open
          hostId={null}
          surface="newSession"
          agents={[source, spare]}
          agentId={source.id}
          config={config}
          onPickModel={pick}
        />,
      )
      const panel = within(
        view.getByRole('region', { name: i18n.t('agents:pickerSubscription.title') }),
      )
      panel.getByText(i18n.t('composer:agentPicker.signedOutTitle', { agent: source.name }))
      panel.getByRole('button', { name: i18n.t('session:newSession.picker.tag.signIn') })
      expect(pick).not.toHaveBeenCalled()
      fireEvent.click(panel.getByRole('button', { name: /spare/ }))
      expect(pick).toHaveBeenCalledExactlyOnceWith({
        agentId: spare.id,
        modelValue: null,
        modelOptionId: null,
        pendingOptions: {},
      })
    })

    it('keeps Escape working when a live stop replaces the focused model list', () => {
      const changeOpen = vi.fn()
      const picker = (status: AgentStatus) => (
        <>
          <input />
          <AgentModelPicker
            open
            hostId={null}
            surface="newSession"
            agents={[status]}
            agentId={status.id}
            config={config}
            onOpenChange={changeOpen}
          />
        </>
      )
      const source = profile('claude-code')
      const view = render(picker(source))
      const update = { ...source, subscription: stopped }
      const outside = view.getByRole('textbox')
      outside.focus()
      view.rerender(picker(update))
      expect(document.activeElement).toBe(outside)
      view.rerender(picker(source))
      const list = view.getByRole('listbox')
      list.focus()
      expect(document.activeElement).toBe(list)
      view.rerender(picker(update))
      expect(document.activeElement).toBe(view.getByRole('tab'))
      expect(changeOpen).not.toHaveBeenCalled()
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(changeOpen).toHaveBeenCalledExactlyOnceWith(false)
    })
  })

  it('keeps models available on old hosts, after recovery, outside New session and when off', () => {
    const renderPicker = (
      status: AgentStatus,
      surface: 'newSession' | 'session' = 'newSession',
    ) => (
      <AgentModelPicker
        open
        hostId={null}
        surface={surface}
        agents={[status]}
        agentId={status.id}
        config={config}
      />
    )
    const source = profile('claude-code', { subscription: stopped })
    const view = render(renderPicker(source))
    view.getByRole('region').focus()
    view.rerender(renderPicker(profile('claude-code')))
    expect(document.activeElement).toBe(view.getByRole('tab'))
    view.getByRole('listbox')
    for (const subscription of [
      undefined,
      { renews: false, date: { day: '2020-01-01', source: 'exact' as const } },
    ]) {
      view.rerender(renderPicker({ ...source, subscription }))
      view.getByRole('listbox')
    }
    view.rerender(renderPicker(source, 'session'))
    view.getByRole('listbox')
    fixture.enabled = false
    view.rerender(renderPicker(source))
    view.getByRole('listbox')
  })
})
