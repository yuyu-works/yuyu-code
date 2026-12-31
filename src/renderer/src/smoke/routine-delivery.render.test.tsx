// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { hello, HostLink } from '@shared/remote/link'
import { generateKeyPair } from '@shared/remote/noise'
import { makeFakeOpened, makeWelcome } from '@shared/remote/testing-link'
import type { RoutineDelivery } from '@shared/routine-delivery'
import type { RoutineView, RunView } from '@shared/routines'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSettingsStore } from '@renderer/stores/settings'
import { openRoutine, openRoutines, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from '@renderer/smoke/fixtures'

const hostMock = vi.hoisted(() => vi.fn())
const hostAtMock = vi.hoisted(() => vi.fn())

vi.mock('@renderer/lib/host', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/lib/host')>()
  return {
    ...actual,
    host: hostMock,
    hostAt: hostAtMock,
  }
})

import RoutineDetail from '@renderer/features/routines/routine-detail'
import RoutinePage from '@renderer/features/routines/routine-page'
import RoutineRowsPage from '@renderer/features/routines/rows-page'
import { WebSettings } from '@renderer/web/settings'
import { getNewRoutineDraft, setNewRoutineDraft } from '@renderer/stores/routines'
import { newRoutineDraftKey } from '@shared/routine-new-draft'

const ROUTINE_ID = 'r-000000000001'
const BOT_ID = 'release-bot'

const TARGET: RoutineDelivery = {
  botId: BOT_ID,
  channelKey: 'telegram',
  chatId: 'chat-1',
  direct: true,
  channelTitle: 'Telegram',
  chatTitle: 'Alice',
}

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  hostMock.mockReset()
  hostAtMock.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('RoutineDetail delivery, hold text and run delivery', () => {
  it('shows hold notice, renders runDelivery lines, and updates delivery chat via setDelivery', async () => {
    const sentRun: RunView = {
      id: 'run-sent',
      routineId: ROUTINE_ID,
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

    hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
      if (method === 'routines.deliveryTargets') {
        return Promise.resolve({ targets: [TARGET], blocked: [] })
      }
      return Promise.resolve(undefined)
    })
    hostMock.mockImplementation((method: string, params: Record<string, unknown>) => {
      if (method === 'routines.setDelivery') {
        const current = useRoutinesStore.getState().byId[ROUTINE_ID]!
        return Promise.resolve({
          ...current,
          deliverTo: params.to ? TARGET : undefined,
        } satisfies RoutineView)
      }
      if (method === 'routines.runs') {
        return Promise.resolve({ runs: [sentRun, failedRun], total: 2, older: null })
      }
      return Promise.resolve(undefined)
    })

    act(() => {
      useRoutinesStore.setState((s) => ({
        byId: {
          ...s.byId,
          [ROUTINE_ID]: {
            ...s.byId[ROUTINE_ID]!,
            botId: BOT_ID,
            hold: { level: 'read', outside: true },
          },
        },
        runs: {
          ...s.runs,
          [ROUTINE_ID]: {
            items: [sentRun, failedRun],
            older: null,
            loading: false,
            error: null,
          },
        },
      }))
      openRoutine(ROUTINE_ID)
    })

    render(
      <TooltipProvider>
        <RoutineDetail routineId={ROUTINE_ID} />
      </TooltipProvider>,
    )
    await settle()

    expect(document.body.textContent).toContain(
      'Someone outside Yuyu Code asked for this routine or for a change to it.',
    )

    const deliveries = [...document.querySelectorAll<HTMLElement>('[data-delivery]')]
    expect(deliveries.map((el) => el.dataset.delivery)).toEqual(['sent', 'failed'])
    expect(deliveries[0]!.textContent).toContain('Sent to Telegram · Private chat.')
    expect(deliveries[1]!.textContent).toContain(
      'Not sent to Telegram · Release group. Bot was kicked',
    )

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

    expect(hostMock).toHaveBeenCalledWith('routines.setDelivery', {
      routineId: ROUTINE_ID,
      to: { botId: BOT_ID, channelKey: 'telegram', chatId: 'chat-1' },
    })
  })

  it('keeps Create disabled offline and sends the routine and its delivery once', async () => {
    vi.stubGlobal('__KETTU_HOSTED__', false)
    vi.stubGlobal('__KETTU_ACCOUNT_URL__', '')
    vi.stubGlobal('__KETTU_RELAY_URL__', '')
    vi.stubGlobal('__KETTU_REGION_KEYS__', '')
    const { webApi } = await import('@renderer/web/api')
    const key = await generateKeyPair()
    const first = makeFakeOpened()
    const adopt = { opened: first.opened, welcome: makeWelcome(), later: [] }
    const link = new HostLink({
      dial: vi.fn(),
      visible: () => false,
      hostKey: key.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1', platform: 'linux' }),
      adopt,
    })
    const { loadedHosts } = useBotsStore.getState()
    useBotsStore.setState({ loadedHosts: { '': true } })
    const { settings } = useSettingsStore.getState()
    useSettingsStore.setState({
      settings: { ...settings, general: { ...settings.general, defaultAgent: 'codex' } },
    })
    onTestFinished(() => {
      useBotsStore.setState({ loadedHosts })
      useSettingsStore.setState({ settings })
      link.stop()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })
    link.start()
    hostAtMock.mockResolvedValue({ targets: [TARGET], blocked: [] })
    render(
      <TooltipProvider>
        <RoutinePage example={null} botId={BOT_ID} projectPath="/Users/me/code/app" />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.change(screen.getByPlaceholderText('What should the agent do each time?'), {
      target: { value: 'Check status' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'When a run ends, send to' }))
    await settle()
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Private chat with Alice/ }))
    await settle()

    first.close()
    await Promise.resolve()
    expect(link.state.kind).toBe('reconnecting')
    const api = webApi(link, new WebSettings(null), {
      id: 'host-1',
      address: null,
      known: { name: 'Studio', deviceName: 'Chrome' },
      forget: async () => {},
      storage: null,
    })
    hostAtMock.mockImplementation((_host, method, params) => api.agents.request(method, params))
    hostMock.mockImplementation(api.agents.request)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Create routine' })
    expect(create.disabled).toBe(false)
    fireEvent.click(create)
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(create.disabled).toBe(true)
    expect(create.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(create)

    const routine = { ...useRoutinesStore.getState().byId[ROUTINE_ID]!, botId: BOT_ID }
    const sent = vi.fn()
    const next = makeFakeOpened({
      onSend(value) {
        const { method, params, id } = value as { method: string; params: unknown; id: number }
        if (!method) return
        if (method.startsWith('routines.')) {
          sent(method, params)
          next.deliver({ type: 'response', id, result: routine })
        } else {
          const result = method === 'themes.get' ? { installed: [], failed: [] } : {}
          next.deliver({ type: 'response', id, result })
        }
      },
    })
    adopt.opened = next.opened
    await act(async () => link.start())
    expect(sent.mock.calls).toEqual([
      ['routines.create', expect.objectContaining({ botId: BOT_ID, prompt: 'Check status' })],
      [
        'routines.setDelivery',
        { routineId: ROUTINE_ID, to: { botId: BOT_ID, channelKey: 'telegram', chatId: 'chat-1' } },
      ],
    ])
  })

  it('keeps an existing new-routine draft when clicking New and resets example drafts via openFilledRoutine', async () => {
    const plainKey = newRoutineDraftKey({ fixedHost: undefined })
    const exampleKey = newRoutineDraftKey({ fixedHost: undefined, example: 'triage' })
    const baseDraft = {
      hostScope: 'all' as const,
      hostId: null,
      name: 'Kept draft',
      prompt: 'Check status',
      projectPath: null,
      projectChosen: false,
      agentId: null,
      userPickedAgent: false,
      values: {},
      timeLimit: 15 as const,
      kept: 25 as const,
      scope: { level: 'read' as const, web: false },
      readRoots: [],
      permissionMode: null,
      allowSubsessions: false,
      botId: null,
      schedule: { kind: 'weekly' as const, days: [1, 2, 3, 4, 5], time: '09:00' },
    }
    setNewRoutineDraft({ ...baseDraft, key: plainKey })
    setNewRoutineDraft({ ...baseDraft, key: exampleKey, name: 'Stale example draft' })

    act(() => {
      useRoutinesStore.setState({ byId: {}, order: [], loaded: true })
      openRoutines({ toList: true })
    })

    render(
      <TooltipProvider>
        <RoutineRowsPage />
      </TooltipProvider>,
    )
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'New routine' }))
    expect(getNewRoutineDraft(plainKey, undefined)?.name).toBe('Kept draft')
    expect(useViewStore.getState().main).toMatchObject({ kind: 'routine', routineId: null })

    fireEvent.click(document.querySelector('[data-example] [data-routine-row]')!)
    expect(getNewRoutineDraft(exampleKey, undefined)).toBeNull()
    expect(useViewStore.getState().main).toMatchObject({
      kind: 'routine',
      routineId: null,
      example: 'triage',
    })
  })
})
