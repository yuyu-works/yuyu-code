// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { toPortRequestError } from '@shared/port-rpc'
import { hello, HostLink } from '@shared/remote/link'
import { generateKeyPair } from '@shared/remote/noise'
import { makeFakeOpened, makeWelcome } from '@shared/remote/testing-link'
import type { RoutineDelivery } from '@shared/routine-delivery'
import type { RoutineDraft, RoutineView, RunView } from '@shared/routines'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { onHost } from '@renderer/lib/host-paths'
import { routineKey } from '@renderer/lib/host'
import { setHostAgents, useAgentsStore } from '@renderer/stores/agents'
import { useHostsStore } from '@renderer/stores/hosts'
import * as platform from '@renderer/lib/platform'
import { dropFormDrafts } from '@renderer/stores/form-drafts'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSettingsStore } from '@renderer/stores/settings'
import { openRoutine, openRoutines, openSession, useViewStore } from '@renderer/stores/view'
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
import { duplicateRoutine, openFilledRoutine } from '@renderer/features/routines/actions'
import { HostPool } from '@renderer/web/host-pool'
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

describe('Web routine creation', () => {
  const projectPath = '/Users/me/code/app'
  const draftKey = newRoutineDraftKey({ fixedHost: undefined, projectPath })
  const createdId = 'r-000000000099'
  const lost =
    'No reply from that computer, so the routine may already exist. Check the list before you create it again.'

  const createButton = () =>
    screen.getByRole<HTMLButtonElement>('button', { name: 'Create routine' })
  const editPrompt = (value: string) =>
    fireEvent.change(screen.getByPlaceholderText('What should the agent do each time?'), {
      target: { value },
    })

  function CurrentPage() {
    const main = useViewStore((s) => s.main)
    if (main.kind !== 'routine' || main.routineId !== null) return null
    return <RoutinePage {...main} example={main.example ?? null} />
  }

  function holdCreates(...replies: Promise<void>[]) {
    const calls: string[] = []
    let index = 0
    hostAtMock.mockImplementation(async (_id, method, draft) => {
      if (method === 'routines.deliveryTargets') return { targets: [TARGET], blocked: [] }
      if (!method.startsWith('routines.')) return
      calls.push(method)
      if (method === 'routines.create') {
        await replies[index++]
        return made(draft)
      }
    })
    return calls
  }

  function made(draft: RoutineDraft, id = createdId): RoutineView {
    return {
      ...useRoutinesStore.getState().byId[ROUTINE_ID]!,
      ...draft,
      name: draft.name || draft.prompt,
      id,
      createdAt: Date.now(),
    }
  }

  async function showForm(enter: () => void = () => openRoutine(null, { projectPath })) {
    enter()
    render(<CurrentPage />, { wrapper: TooltipProvider })
    await settle()
    editPrompt('Check status')
  }

  async function start(enter?: () => void) {
    await showForm(enter)
    expect(createButton().disabled).toBe(false)
    fireEvent.click(createButton())
  }

  async function leaveAndReturn() {
    act(() => openSession('running', projectPath))
    expect(screen.queryByRole('button', { name: 'Create routine' })).toBeNull()
    act(() => openRoutines())
    await settle()
    expect(screen.getByDisplayValue('Check status')).toBeTruthy()
  }

  beforeEach(() => {
    vi.spyOn(platform, 'isWeb', 'get').mockReturnValue(true)
    dropFormDrafts()
    const { settings } = useSettingsStore.getState()
    useSettingsStore.setState({
      settings: { ...settings, general: { ...settings.general, defaultAgent: 'codex' } },
    })
    onTestFinished(() => {
      dropFormDrafts()
      useSettingsStore.setState({ settings })
      vi.restoreAllMocks()
    })
  })

  it('sends one create when a session replaces the form and the pending draft is reopened', async () => {
    const reply = Promise.withResolvers<void>()
    const calls = holdCreates(reply.promise)
    await start()
    await leaveAndReturn()
    const button = createButton()
    fireEvent.click(button)
    expect(calls).toEqual(['routines.create'])
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    await act(async () => reply.resolve())
    expect(useViewStore.getState().main).toMatchObject({ kind: 'routine', routineId: createdId })
    expect(getNewRoutineDraft(draftKey, undefined)).toBeNull()
  })

  async function selectDelivery() {
    const { loadedHosts } = useBotsStore.getState()
    useBotsStore.setState({ loadedHosts: { '': true } })
    onTestFinished(() => useBotsStore.setState({ loadedHosts }))
    await showForm(() => openRoutine(null, { projectPath, botId: BOT_ID }))
    fireEvent.click(screen.getByRole('button', { name: 'When a run ends, send to' }))
    await settle()
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Private chat with Alice/ }))
  }

  it('keeps the restored form busy through delivery and wires the target only once', async () => {
    const delivery = Promise.withResolvers<void>()
    const calls = holdCreates()
    hostMock.mockImplementation(async (method) => {
      if (method === 'routines.setDelivery') {
        calls.push(method)
        await delivery.promise
        return { ...useRoutinesStore.getState().byId[createdId]!, deliverTo: TARGET }
      }
    })
    await selectDelivery()
    await act(async () => fireEvent.click(createButton()))
    await leaveAndReturn()
    fireEvent.click(createButton())
    expect(calls).toEqual(['routines.create', 'routines.setDelivery'])
    expect(createButton().disabled).toBe(true)
    await act(async () => delivery.resolve())
    expect(useViewStore.getState().main).toMatchObject({ routineId: createdId })
  })

  it('leaves desktop creation failures on the existing path without a list lookup', async () => {
    vi.spyOn(platform, 'isWeb', 'get').mockReturnValue(false)
    const reply = Promise.withResolvers<void>()
    const calls = holdCreates(reply.promise)
    await start()
    await act(async () => reply.reject({ code: 'timeout', message: 'Reply lost' }))
    expect(createButton().disabled).toBe(false)
    expect(screen.queryByText(lost)).toBeNull()
    expect(calls).toEqual(['routines.create'])
  })

  it.each(['invalid_params', 'forbidden'])(
    'allows a retry after %s reaches the reopened draft',
    async (code) => {
      const reply = Promise.withResolvers<void>()
      const calls = holdCreates(reply.promise)
      await start()
      await leaveAndReturn()
      await act(async () => reply.reject({ code, message: 'Check the schedule' }))
      expect(screen.getByRole('alert').textContent).toContain('Check the schedule')
      expect(createButton().disabled).toBe(false)
      await act(async () => fireEvent.click(createButton()))
      expect(calls).toEqual(['routines.create', 'routines.create'])
      expect(useViewStore.getState().main).toMatchObject({ routineId: createdId })
    },
  )

  it.each(['new', 'cancel', 'copy', 'template', 'project'])(
    'keeps the new draft independent after %s',
    async (action) => {
      const first = Promise.withResolvers<void>()
      const second = Promise.withResolvers<void>()
      const calls = holdCreates(first.promise, second.promise)
      const source = useRoutinesStore.getState().byId[ROUTINE_ID]!
      const next = action === 'project' ? '/Users/me/code/site' : projectPath
      const enter = (path: string) => {
        if (action === 'copy') duplicateRoutine(source)
        else if (action === 'template') openFilledRoutine({ example: 'triage' })
        else openRoutine(null, { projectPath: path })
      }
      const key = newRoutineDraftKey({
        fixedHost: undefined,
        duplicateSourceId: action === 'copy' ? source.id : null,
        example: action === 'template' ? 'triage' : null,
        projectPath: ['copy', 'template'].includes(action) ? null : next,
      })
      await start(() => enter(projectPath))
      expect(calls).toEqual(['routines.create'])
      if (action === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      else act(() => openRoutines({ toList: true }))
      act(() => enter(next))
      await settle()
      editPrompt('Check status')
      fireEvent.click(createButton())
      expect(calls).toEqual(['routines.create', 'routines.create'])
      await act(async () => first.resolve())
      expect(createButton().getAttribute('aria-busy')).toBe('true')
      expect(getNewRoutineDraft(key, undefined)?.prompt).toBe('Check status')
      if (action === 'project') editPrompt('Keep this edit')
      await act(async () => second.resolve())
      if (action === 'project') {
        expect(screen.getByDisplayValue('Keep this edit')).toBeTruthy()
        expect(createButton().disabled).toBe(false)
      } else expect(useViewStore.getState().main).toMatchObject({ routineId: createdId })
    },
  )

  it.each(['timeout', 'host_restarted', 'host_offline'])(
    'keeps the draft and never claims a lookalike after %s',
    async (code) => {
      const reply = Promise.withResolvers<void>()
      const calls = holdCreates(reply.promise)
      await selectDelivery()
      fireEvent.click(createButton())
      const draft = hostAtMock.mock.calls.find(([, method]) => method === 'routines.create')![2]
      if (code === 'host_restarted') act(() => openSession('running', projectPath))
      await act(async () => {
        const store = useRoutinesStore.getState()
        store.receive({ ...made(draft), deliverTo: { ...TARGET, chatId: 'other' } })
        if (code === 'timeout') store.receive(made(draft, 'r-999999999991'))
        reply.reject({ code, message: 'Lost reply' })
      })
      if (code === 'host_restarted') act(() => openRoutines())
      await settle()
      expect(calls).toEqual(['routines.create'])
      expect(hostMock).not.toHaveBeenCalledWith('routines.setDelivery', expect.anything())
      expect(createButton().disabled).toBe(false)
      expect(createButton().getAttribute('aria-busy')).not.toBe('true')
      expect(screen.getByText(lost)).toBeTruthy()
      expect(useRoutinesStore.getState().byId[createdId]?.deliverTo?.chatId).toBe('other')
      if (code === 'timeout') {
        await act(() => applyLanguage('zh-CN'))
        const zh = '没收到那台电脑的回话，可能已经建好了。先到列表看一眼，再决定要不要重新创建。'
        expect(screen.getByText(zh)).toBeTruthy()
        expect(screen.getByRole('button', { name: '去列表看看' })).toBeTruthy()
        await act(() => applyLanguage('en'))
      }
      fireEvent.click(screen.getByRole('button', { name: 'Open the list' }))
      expect(useViewStore.getState().main.kind).toBe('routines')
      const key = newRoutineDraftKey({ fixedHost: undefined, projectPath, botId: BOT_ID })
      expect(getNewRoutineDraft(key, undefined)?.deliverTo?.chatId).toBe(TARGET.chatId)
    },
  )

  it.each(['offline', 'connecting'])(
    'unlocks an unsent create on a secondary computer that is %s',
    async (state) => {
      const remote = 'a'.repeat(32)
      const status = useHostsStore.getState().status!
      useHostsStore.setState({
        status: { ...status, hosts: [{ ...status.hosts![0]!, id: remote }] },
      })
      const { byId, order, hosts, hostsLoaded } = useAgentsStore.getState()
      const agents = order.map((id) => byId[id]!)
      setHostAgents(remote, agents)
      onTestFinished(() => {
        useHostsStore.setState({ status })
        useAgentsStore.setState({ hosts, hostsLoaded })
      })
      const local = Promise.withResolvers<void>()
      const request = vi.fn(async (_method: string, draft: RoutineDraft) =>
        made(draft, routineKey(remote, createdId)),
      )
      const entry = {
        open: false,
        connection: { state },
        waiting: new Set<(ok: boolean) => void>(),
        link: { request },
      }
      const pool: HostPool = Object.assign(Object.create(HostPool.prototype), {
        entries: new Map([[remote, entry]]),
      })
      const ask = vi.spyOn(pool, 'request')
      hostAtMock.mockImplementation(async (id, method, draft) => {
        if (method === 'agents.list') return agents
        if (!method.startsWith('routines.')) return
        if (id === null) {
          await local.promise
          return made(draft)
        }
        return pool.request(id, method, draft).catch((err) => {
          throw toPortRequestError(err)
        })
      })
      await start()
      act(() => openSession('running', projectPath))
      setNewRoutineDraft({
        ...getNewRoutineDraft(draftKey, undefined)!,
        userPickedAgent: true,
        agentId: order[0]!,
        hostId: remote,
        projectPath: onHost(remote, projectPath),
      })
      act(() => openRoutines())
      await settle()
      fireEvent.click(createButton())
      if (state === 'connecting') {
        expect(entry.waiting.size).toBe(1)
        for (const finish of entry.waiting) finish(false)
      }
      await settle()
      await act(async () => local.resolve())
      expect(request).not.toHaveBeenCalled()
      expect(ask.mock.calls.map(([, method]) => method)).toEqual(['routines.create'])
      expect(screen.getByRole('alert').textContent).toContain('The host is not connected')
      expect(screen.queryByText(lost)).toBeNull()
      expect(createButton().disabled).toBe(false)
      expect(getNewRoutineDraft(draftKey, undefined)?.prompt).toBe('Check status')
      entry.open = true
      editPrompt('Online again')
      await act(async () => fireEvent.click(createButton()))
      expect(request).toHaveBeenCalledTimes(1)
      expect(request.mock.calls[0]?.[1].prompt).toBe('Online again')
      expect(useViewStore.getState().main).toMatchObject({
        routineId: routineKey(remote, createdId),
      })
    },
  )
})
