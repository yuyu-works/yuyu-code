// The Routines pages behind the list that app.render.test.tsx opens: each routine, the empty list,
// the two settings that hold one permission between them, and the keyboard's way through them.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RoutineDelivery } from '@shared/routine-delivery'
import type { RoutineChanges, RoutineView, RunView } from '@shared/routines'
import { Root } from '@renderer/app/root'
import { applyLanguage } from '@renderer/lib/i18n'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSettingsStore } from '@renderer/stores/settings'
import { openRoutine, openRoutines } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

// happy-dom rejects a promise nobody waits for when an animation is cancelled.
MotionGlobalConfig.skipAnimations = true

function seed(locale: 'en' | 'zh-CN'): void {
  applyLanguage(locale)
  seedStores()
  useSettingsStore.setState((s) => ({
    settings: { ...s.settings, onboarding: { ...s.settings.onboarding, done: true } },
  }))
}

afterEach(cleanup)

it.each(['list', 'detail'])(
  'starts once directly from the %s while the parent waits for child reports',
  async (page) => {
    seed('en')
    const id = 'r-000000000002'
    const routine = useRoutinesStore.getState().byId[id]!
    const parent = routine.activeRun!
    const receipt = Promise.withResolvers<typeof parent>()
    const calls: { method: string; params: unknown }[] = []
    const agents = window.kettu.agents
    const request = (method: string, params: unknown) => {
      if (method === 'routines.runNow' || method === 'routines.cancelRun') {
        calls.push({ method, params })
        return receipt.promise
      }
      return new Promise<never>(() => {})
    }
    Object.assign(window.kettu, {
      agents: new Proxy(agents, {
        get: (target, key) => (key === 'request' ? request : Reflect.get(target, key)),
      }),
    })
    try {
      act(() => {
        useRoutinesStore.getState().receive({
          ...routine,
          allowSubsessions: true,
          activeRun: { ...parent, waitingForChildren: true },
        })
        if (page === 'list') openRoutines({ toList: true })
        else openRoutine(id)
      })
      render(<Root />)
      await settle()
      const selector = page === 'list' ? `[data-routine="${id}"]` : '.k-routine__acts'
      const controls = within(document.querySelector<HTMLElement>(selector)!)
      if (page === 'detail') {
        expect(controls.getByRole('button', { name: 'View running session' })).toBeTruthy()
        expect(controls.getByRole('button', { name: 'Stop' })).toBeTruthy()
      }
      const start = controls.getByRole('button', { name: 'Run now' })
      fireEvent.click(start)
      fireEvent.click(start)
      if (page === 'list') {
        fireEvent.click(controls.getByRole('button', { name: 'More' }))
        await settle()
        expect(screen.getByRole('menuitem', { name: 'View running session' })).toBeTruthy()
        expect(screen.getByRole('menuitem', { name: 'Stop' })).toBeTruthy()
      }
      expect(calls).toEqual([{ method: 'routines.runNow', params: { routineId: id } }])
      expect(useRoutinesStore.getState().byId[id]?.activeRun?.id).toBe(parent.id)
    } finally {
      Object.assign(window.kettu, { agents })
      await act(async () => receipt.resolve({ ...parent, id: 'next-run', sessionId: null }))
    }
  },
)

describe.each(['en', 'zh-CN'] as const)('Routines mount (%s)', (locale) => {
  it('opens the list, each routine and the empty list without a crash', async () => {
    seed(locale)
    const guard = mountGuard()
    const shows = async (where: string, selector: string) => {
      await settle()
      guard.expectNoCrash(where)
      expect(document.querySelector(selector), where).not.toBeNull()
    }
    try {
      act(() => openRoutines())
      render(<Root />, guard.rootOptions)
      await shows('Routines', '[data-routine-row]')
      for (const id of useRoutinesStore.getState().order) {
        act(() => openRoutine(id))
        await shows(`Routines › ${id}`, '.k-ro__grid')
      }
      act(() => {
        useRoutinesStore.setState({ byId: {}, order: [] })
        openRoutines({ toList: true })
      })
      await shows('Routines › none', '[data-example]')
    } finally {
      guard.restore()
    }
  })
})

describe.each([
  {
    locale: 'en',
    permissions: 'Permissions',
    mode: 'Session permission mode',
    full: 'Full access',
    read: 'Read only',
    follow: 'Follow the permissions',
    also: 'Choosing another level also sets Session permission mode back to Follow the permissions.',
  },
  {
    locale: 'zh-CN',
    permissions: '权限',
    mode: '会话权限模式',
    full: '完全访问',
    read: '只读',
    follow: '遵循权限范围',
    also: '换成别的档，「会话权限模式」也会一起改回「遵循权限范围」。',
  },
] as const)('Full access of a routine without a Bot ($locale)', (text) => {
  const id = 'r-000000000003'
  let updates: { routineId: string; changes: RoutineChanges }[] = []
  let answer: (routine: RoutineView) => void = () => {}

  beforeEach(() => {
    updates = []
    const api = window.kettu as unknown as Record<string, unknown>
    const request = (method: string, params: (typeof updates)[number]) =>
      new Promise<unknown>((resolve) => {
        if (method !== 'routines.update') return
        updates.push(params)
        answer = resolve
      })
    api.agents = new Proxy({} as Record<PropertyKey, unknown>, {
      get: (_target, key) => (key === 'request' ? request : () => () => {}),
    })
    seed(text.locale)
  })

  const line = (title: string) =>
    [...document.querySelectorAll<HTMLElement>('.k-set__line')].find(
      (item) => item.querySelector('span')?.textContent === title,
    )!
  const shown = () =>
    [text.permissions, text.mode].map((title) => line(title).querySelector('b')?.textContent)

  it('shows in both settings, and leaves both with another level (#897)', async () => {
    const before: RoutineView = {
      ...useRoutinesStore.getState().byId[id]!,
      // Its sessions start with Full access, whatever its scope says.
      scope: { level: 'read', web: false },
      permissionMode: 'full-access',
    }
    act(() => {
      useRoutinesStore.setState((s) => ({ byId: { ...s.byId, [id]: before } }))
      openRoutine(id)
    })
    render(<Root />)
    await settle()
    expect(shown()).toEqual([text.full, text.full])

    fireEvent.click(line(text.permissions))
    await settle()
    expect(screen.getByRole('menu').textContent).toContain(text.also)
    fireEvent.click(screen.getByRole('menuitemradio', { name: new RegExp(`^${text.read}`) }))
    await settle()
    const scope = { level: 'read', web: false } as const
    expect(updates).toEqual([{ routineId: id, changes: { scope, permissionMode: null } }])
    expect(shown()).toEqual([text.full, text.full])

    const after = { ...before, scope, updatedAt: before.updatedAt + 1 }
    delete after.permissionMode
    await act(async () => answer(after))
    expect(shown()).toEqual([text.read, text.follow])
  })
})

describe.each([
  {
    locale: 'en',
    project: 'Project',
    agent: 'Agent and model',
    permissions: /^Permissions/,
    hint: 'What its runs may do without asking',
  },
  {
    locale: 'zh-CN',
    project: '项目',
    agent: '智能体和模型',
    permissions: /^权限/,
    hint: '它的运行可以不询问就做什么',
  },
] as const)('Routines by keyboard ($locale)', (text) => {
  const [first, running, off] = ['r-000000000001', 'r-000000000002', 'r-000000000003'] as const
  const change = (id: string, changes: Partial<RoutineView>) =>
    act(() =>
      useRoutinesStore.setState((s) => ({
        byId: { ...s.byId, [id]: { ...s.byId[id]!, ...changes } },
      })),
    )
  const inRow = (id: string, control: string) =>
    document.querySelector<HTMLElement>(`[data-routine="${id}"] ${control}`)!
  const focus = (element: HTMLElement) => {
    act(() => element.focus())
    expect(document.activeElement).toBe(element)
  }
  const show = async (open: () => void) => {
    act(open)
    render(<Root />)
    await settle()
  }

  beforeEach(() => seed(text.locale))

  it('names the settings that open a list to search, and says what a menu is for', async () => {
    await show(() => openRoutine(off))
    for (const name of [text.project, text.agent]) {
      const line = document.querySelector(`.k-set__line[aria-label="${name}"]`)
      expect(line?.getAttribute('role'), name).toBe('combobox')
    }
    const said = screen.getByRole('button', { name: text.permissions })
    const [hint, rest] = said.getAttribute('aria-describedby')!.split(' ')
    expect(document.getElementById(hint!)?.textContent).toBe(text.hint)
    expect(document.getElementById(rest!)?.textContent).toBeTruthy()
  })

  it('stays on a switch whose row moves to another group', async () => {
    await show(() => openRoutines({ toList: true }))
    const before = inRow(off, '[role=switch]')
    focus(before)
    change(off, { enabled: true, state: 'on', nextRunAt: Date.now() + 3_600_000 })
    await settle()
    expect(before.isConnected).toBe(false)
    expect(document.activeElement).toBe(inRow(off, '[role=switch]'))
  })

  it('goes on from the next row when one is deleted', async () => {
    await show(() => openRoutines({ toList: true }))
    const rows = [...document.querySelectorAll<HTMLElement>('[data-routine]')]
    const [gone, next] = rows.map(({ dataset }) => dataset.routine!)
    focus(inRow(gone!, '.k-rl__more'))
    act(() => useRoutinesStore.getState().removed(gone!))
    await settle()
    expect(document.activeElement).toBe(inRow(next!, '[data-routine-row]'))
  })

  it('goes between Run now and Stop as they take turns', async () => {
    await show(() => openRoutine(running))
    const { activeRun } = useRoutinesStore.getState().byId[running]!
    const stop = document.querySelector<HTMLElement>('.k-routine-stop')!
    focus(stop)
    change(running, { activeRun: null })
    await settle()
    expect(stop.isConnected).toBe(false)
    const run = document.querySelector('.k-routine__acts [data-run]')
    expect(run).not.toBeNull()
    expect(document.activeElement).toBe(run)
    change(running, { activeRun })
    await settle()
    expect(document.activeElement).toBe(document.querySelector('.k-routine-stop'))
  })

  it('returns to the row of the routine, or to its place once deleted', async () => {
    await show(() => openRoutines({ toList: true }))
    const opened = inRow(first, '[data-routine-row]')
    focus(opened)
    fireEvent.click(opened)
    await settle()
    fireEvent.click(document.querySelector('.k-back')!)
    await settle()
    expect(document.activeElement).toBe(inRow(first, '[data-routine-row]'))

    const next = document.querySelectorAll<HTMLElement>('[data-routine]')[1]!.dataset.routine!
    act(() => openRoutine(first))
    await settle()
    act(() => {
      useRoutinesStore.getState().removed(first)
      openRoutines({ toList: true, restoreScroll: true })
    })
    await settle()
    expect(document.activeElement).toBe(inRow(next, '[data-routine-row]'))
  })
})

describe('Existing routine delivery, hold notice and run delivery', () => {
  const id = 'r-000000000001'
  const botId = 'release-bot'
  const target: RoutineDelivery = {
    botId,
    channelKey: 'telegram',
    chatId: 'chat-1',
    direct: true,
    channelTitle: 'Telegram',
    chatTitle: 'Alice',
  }

  it('shows and updates delivery chat, shows hold notice, and renders run delivery lines', async () => {
    seed('en')
    const setDeliveryCalls: Array<{ routineId: string; to: unknown }> = []
    let seededRuns: RunView[] = []
    const api = window.kettu as unknown as Record<string, unknown>
    const request = (method: string, params: Record<string, unknown>) => {
      if (method === 'routines.deliveryTargets') {
        return Promise.resolve({ targets: [target], blocked: [] })
      }
      if (method === 'routines.setDelivery') {
        setDeliveryCalls.push({
          routineId: String(params.routineId),
          to: params.to,
        })
        const current = useRoutinesStore.getState().byId[id]!
        return Promise.resolve({
          ...current,
          deliverTo: params.to ? target : undefined,
        })
      }
      if (method === 'routines.runs') {
        return Promise.resolve({ runs: seededRuns, total: seededRuns.length, older: null })
      }
      return Promise.resolve(undefined)
    }
    api.agents = new Proxy({} as Record<PropertyKey, unknown>, {
      get: (_target, key) => (key === 'request' ? request : () => () => {}),
    })

    const sentRun: RunView = {
      id: 'run-sent',
      routineId: id,
      trigger: 'schedule',
      count: 1,
      status: 'succeeded',
      reason: null,
      scheduledFor: Date.now() - 120_000,
      startedAt: Date.now() - 120_000,
      endedAt: Date.now() - 100_000,
      workingMs: 20_000,
      stopReason: 'end_turn',
      error: null,
      sessionId: null,
      session: null,
      output: 'All green',
      usage: null,
      changedFiles: [],
      seen: true,
      delivery: {
        direct: true,
        channelTitle: 'Telegram',
        chatTitle: 'Alice',
        state: 'sent',
        at: Date.now() - 99_000,
      },
    }
    const failedRun: RunView = {
      ...sentRun,
      id: 'run-failed',
      scheduledFor: Date.now() - 240_000,
      startedAt: Date.now() - 240_000,
      endedAt: Date.now() - 220_000,
      output: 'Checked build',
      delivery: {
        direct: false,
        channelTitle: 'Telegram',
        chatTitle: 'Release group',
        state: 'failed',
        error: 'Bot was kicked',
        at: Date.now() - 219_000,
      },
    }

    seededRuns = [sentRun, failedRun]
    act(() => {
      useRoutinesStore.setState((s) => ({
        byId: {
          ...s.byId,
          [id]: {
            ...s.byId[id]!,
            botId,
            hold: { level: 'read', outside: true },
          },
        },
        runs: {
          ...s.runs,
          [id]: {
            items: [sentRun, failedRun],
            older: null,
            loading: false,
            error: null,
          },
        },
      }))
      openRoutine(id)
    })

    render(<Root />)
    await settle()

    // Hold notice is visible on the detail page.
    expect(document.body.textContent).toContain(
      'Someone outside Yuyu Code asked for this routine or for a change to it.',
    )

    // Run delivery status lines are rendered with data-delivery states.
    const deliveries = [...document.querySelectorAll<HTMLElement>('[data-delivery]')]
    expect(deliveries.map((el) => el.dataset.delivery)).toEqual(['sent', 'failed'])
    expect(deliveries[0]!.textContent).toContain('Sent to Telegram · Private chat.')
    expect(deliveries[1]!.textContent).toContain(
      'Not sent to Telegram · Release group. Bot was kicked',
    )

    // DeliveryField is present in RoutineSettings and saves via routines.setDelivery.
    const deliveryLine = [...document.querySelectorAll<HTMLElement>('.k-set__line')].find(
      (item) => item.querySelector('span')?.textContent === 'When a run ends, send to',
    )!
    expect(deliveryLine).toBeTruthy()
    fireEvent.click(deliveryLine)
    await settle()
    fireEvent.click(
      screen.getByRole('menuitemradio', { name: /Telegram · Private chat with Alice/ }),
    )
    await settle()
    expect(setDeliveryCalls).toEqual([
      {
        routineId: id,
        to: { botId, channelKey: 'telegram', chatId: 'chat-1' },
      },
    ])
  })
})
