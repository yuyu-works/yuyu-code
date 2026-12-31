import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotDelivery } from '@shared/bot-delivery'
import type { BotHandoffView, BotRequest, BotView } from '@shared/bots'
import { toast as affectToast } from '@renderer/components/affect/toaster'
import { Toaster } from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotProfileColumn, TaskRow } from '@renderer/features/bots/bot-panel'
import { botKey } from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotPanelStore } from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

const request = (status: BotRequest['status'], changes: Partial<BotRequest> = {}): BotRequest =>
  ({
    id: `request-${status}`,
    botId: 'release-bot',
    title: 'Review the release notes',
    prompt: 'Review the release notes',
    source: { kind: 'main' },
    targetHostId: null,
    targetHostName: 'This Mac',
    targetPlatform: 'darwin',
    projectPath: '/Users/me/code/app',
    projectName: 'app',
    agentId: 'codex',
    model: null,
    scope: { level: 'read', web: false },
    worktree: true,
    branch: null,
    sessionId: 'running',
    status,
    summary: null,
    error: status === 'failed' ? 'Build failed' : null,
    dedupKey: null,
    createdAt: 1,
    updatedAt: 1,
    startedAt: status === 'running' ? 1 : null,
    endedAt: status === 'failed' ? Date.now() - 1_000 : null,
    archivedAt: null,
    delivery: null,
    ...changes,
  }) as BotRequest

const failedHandoff = (
  id: string,
  title: string,
  botId = 'release-bot',
  toBotId = 'ops-bot',
  changes: Partial<BotHandoffView> = {},
): BotHandoffView => ({
  id,
  fromBotId: botId,
  toBotId,
  fromSessionId: 'main-release',
  title,
  chain: [botId, toBotId],
  status: 'failed',
  createdAt: Date.now() - 60_000,
  endedAt: Date.now() - 10_000,
  ...changes,
})

const actions = () => ({
  busy: null,
  canDismissHandoffs: true,
  restart: vi.fn(),
  cancel: vi.fn(),
  cleanup: vi.fn(),
  moveToFront: vi.fn(),
  move: vi.fn(),
  moveTargets: vi.fn(() => []),
  archive: vi.fn(),
  deliver: vi.fn(),
  open: vi.fn(),
  openChat: vi.fn(),
  copy: vi.fn(),
})

const { kettu } = window
let guard: ReturnType<typeof mountGuard>

function interceptHostRequests(
  handler: (hostId: string | null, method: string, params: unknown) => Promise<unknown> | undefined,
): void {
  const patch = <T extends object>(target: T, own: Record<string, unknown>): T =>
    new Proxy(target, {
      get: (from, key) => (key in own ? own[key as string] : Reflect.get(from, key)),
    })
  const requestFn = (method: string, params: unknown) =>
    handler(null, method, params) ?? kettu.agents.request(method as never, params as never)
  const remoteFn = (hostId: string, method: string, params: unknown) =>
    handler(hostId, method, params) ?? kettu.hosts.request(hostId, method as never, params as never)
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: patch(kettu, {
      agents: patch(kettu.agents, { request: requestFn }),
      hosts: patch(kettu.hosts, { request: remoteFn }),
    }),
  })
}

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  useBotPanelStore.setState({ view: {} })
  guard = mountGuard()
})

afterEach(async () => {
  affectToast.dismiss()
  cleanup()
  guard.restore()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
  useBotsStore.setState({ requestsById: {} })
  useHostsStore.setState({ status: null, kept: [] })
  await settle()
})

async function show(item: BotRequest, position?: number) {
  const bot = useBotsStore.getState().byId['release-bot']!
  const taskActions = actions()
  const onOpen = vi.fn()
  const { container } = render(
    <TooltipProvider>
      <TaskRow
        bot={bot}
        request={item}
        now={2}
        offline={null}
        position={position}
        onOpen={onOpen}
        actions={taskActions}
      />
    </TooltipProvider>,
    guard.rootOptions,
  )
  await settle()
  return { container, taskActions, onOpen }
}

function BotDockHarness({ botId }: { botId: string }) {
  const bot = useBotsStore((s) => s.byId[botId])!
  return (
    <TooltipProvider>
      <BotProfileColumn
        bot={bot}
        scene={null}
        hostName="This computer"
        offlineHost={null}
        floating={false}
        iconsOnly={false}
        onClose={() => {}}
      />
      <Toaster />
    </TooltipProvider>
  )
}

describe('Bot task quick actions', () => {
  it('keeps a PR retry on the quiet task row until the work session is reworked', async () => {
    const delivery: BotDelivery = {
      summary: 'Update the release notes',
      checks: [],
      checksMs: null,
      rule: 'Open a PR',
      steps: [
        { kind: 'push', state: 'done' },
        { kind: 'pr', state: 'done', pr: 12 },
        { kind: 'ci', state: 'failed' },
      ],
      base: 'dev',
      added: 2,
      removed: 0,
      files: 1,
      reportedAt: 1,
      stoppedAt: 2,
    }
    const item = request('delivered', { delivery: { ...delivery, passedInChat: true } })
    const { container, taskActions } = await show(item)
    const retry = within(container).getByRole('button', { name: 'Push and open PR' })
    expect(retry.closest('.kbp-trow')).not.toBeNull()
    fireEvent.click(retry)
    expect(taskActions.deliver).toHaveBeenCalledExactlyOnceWith(item, 'push_pr')
    expect(taskActions.open).not.toHaveBeenCalled()

    cleanup()
    const reworked = await show(request('delivered', { delivery: { ...delivery, passedAt: 3 } }))
    const row = within(reworked.container)
    expect(row.queryByRole('button', { name: 'Push and open PR' })).toBeNull()
  })

  it('keeps cancel actions out of running and queued task rows (#1380)', async () => {
    const running = await show(request('running'))
    expect(
      [...running.container.querySelectorAll('.kbp-q2a')].map((button) => button.textContent),
    ).toEqual(['Details', 'Copy'])
    fireEvent.click(running.container.querySelector('.kbp-trow__title')!)
    expect(running.taskActions.open).toHaveBeenCalledOnce()
    expect(running.taskActions.cancel).not.toHaveBeenCalled()

    cleanup()
    const queued = await show(request('queued', { sessionId: null }), 2)
    expect(
      [...queued.container.querySelectorAll('.kbp-q2a')].map((button) => button.textContent),
    ).toEqual(['Details', 'Move to front'])
    fireEvent.click(queued.container.querySelector('.kbp-trow__title')!)
    expect(queued.onOpen).toHaveBeenCalledOnce()
    expect(queued.taskActions.cancel).not.toHaveBeenCalled()

    cleanup()
    const firstQueued = await show(request('queued', { sessionId: null }), 1)
    expect(
      [...firstQueued.container.querySelectorAll('.kbp-q2a')].map((button) => button.textContent),
    ).toEqual(['Details'])
  })

  it('dismisses a single failed handoff with busy state and undo, and keeps the card on error (#2425)', async () => {
    const ho = failedHandoff('ho-single-1', 'Deploy staging build')
    const base = useBotsStore.getState().byId['release-bot']!
    useBotsStore.setState((s) => ({
      byId: { ...s.byId, 'release-bot': { ...base, handoffs: [ho] } },
      requestsById: {},
    }))

    const calls: Array<{ method: string; params: unknown }> = []
    let releaseArchive!: (value: unknown) => void
    interceptHostRequests((_hostId, method, params) => {
      if (method === 'bots.archiveRequests') {
        calls.push({ method, params })
        return new Promise((resolve) => {
          releaseArchive = resolve
        })
      }
      if (method === 'bots.unarchiveRequests') {
        calls.push({ method, params })
        return Promise.resolve({ requests: [], handoffs: [{ ...ho }] })
      }
      return undefined
    })

    render(<BotDockHarness botId="release-bot" />, guard.rootOptions)
    await settle()

    const dismissBtn = screen.getByRole('button', { name: 'Dismiss Deploy staging build' })
    expect(dismissBtn.getAttribute('title')).toBe('Dismiss')
    expect((dismissBtn as HTMLButtonElement).disabled).toBe(false)

    // Clicking dismiss disables the button while in flight and does not open the target Bot.
    const viewBefore = useViewStore.getState().main
    fireEvent.click(dismissBtn)
    expect((dismissBtn as HTMLButtonElement).disabled).toBe(true)
    expect(useViewStore.getState().main).toEqual(viewBefore)
    expect(calls).toEqual([
      { method: 'bots.archiveRequests', params: { handoffIds: ['ho-single-1'] } },
    ])

    // Resolve archive -> card disappears and undo toast appears.
    await act(async () => {
      releaseArchive({
        requests: [],
        handoffs: [{ ...ho, dismissedAt: Date.now() }],
      })
      await new Promise((done) => setTimeout(done))
    })
    expect(screen.queryByText('Deploy staging build')).toBeNull()
    const undoBtn = await waitFor(() => {
      const toastEl = Array.from(document.querySelectorAll('[data-toast-id]')).find((el) =>
        el.textContent?.includes('Dismissed 1 task'),
      )
      const btn = toastEl?.querySelector('button.ui-ts__action') as HTMLButtonElement | null
      expect(btn?.textContent?.trim()).toBe('Undo')
      return btn!
    })

    // Undo restores the failed handoff card.
    await act(async () => {
      fireEvent.click(undoBtn)
      await new Promise((done) => setTimeout(done))
    })
    expect(calls[1]).toEqual({
      method: 'bots.unarchiveRequests',
      params: { handoffIds: ['ho-single-1'] },
    })
    expect(screen.getByText('Deploy staging build')).not.toBeNull()

    // Failing the RPC shows a warning toast and keeps the card in place.
    interceptHostRequests((_hostId, method) => {
      if (method === 'bots.archiveRequests') {
        return Promise.reject(new Error('Host unreachable'))
      }
      return undefined
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss Deploy staging build' }))
      await new Promise((done) => setTimeout(done))
    })
    expect(screen.getByText('Deploy staging build')).not.toBeNull()
    await waitFor(() => expect(screen.getByText('Host unreachable')).not.toBeNull())
  })

  it('dismisses a handoff row in the expanded sheet and sends one request + one undo for Dismiss all (#2425)', async () => {
    const ho = failedHandoff('ho-list-1', 'Migrate staging DB')
    const failedReq = request('failed', { id: 'req-list-1', title: 'Run smoke suite' })
    const base = useBotsStore.getState().byId['release-bot']!
    useBotsStore.setState((s) => ({
      byId: { ...s.byId, 'release-bot': { ...base, handoffs: [ho] } },
      requestsById: { [failedReq.id]: failedReq },
    }))

    const calls: Array<{ method: string; params: unknown }> = []
    interceptHostRequests((_hostId, method, params) => {
      if (method === 'bots.archiveRequests') {
        calls.push({ method, params })
        const p = params as { requestIds?: string[]; handoffIds?: string[] }
        return Promise.resolve({
          requests: (p.requestIds ?? []).length ? [{ ...failedReq, archivedAt: Date.now() }] : [],
          handoffs: (p.handoffIds ?? []).length ? [{ ...ho, dismissedAt: Date.now() }] : [],
        })
      }
      if (method === 'bots.unarchiveRequests') {
        calls.push({ method, params })
        const p = params as { requestIds?: string[]; handoffIds?: string[] }
        return Promise.resolve({
          requests: (p.requestIds ?? []).length ? [{ ...failedReq, archivedAt: null }] : [],
          handoffs: (p.handoffIds ?? []).length ? [{ ...ho }] : [],
        })
      }
      return undefined
    })

    const { container } = render(<BotDockHarness botId="release-bot" />, guard.rootOptions)
    await settle()

    // Open the expanded Not done sheet.
    fireEvent.click(container.querySelector('.kbp-dock__bar-main')!)
    await settle()

    // Row dismiss button for the handoff is reachable and names the item for screen readers.
    const rowDismiss = screen.getByRole('button', { name: 'Dismiss Migrate staging DB' })
    expect(rowDismiss.getAttribute('title')).toBe('Dismiss')

    // Click "Dismiss all" in the sheet header -> ONE request for both request + handoff.
    const dismissAll = container.querySelector('.kbp-dock__sheet-tools .kbp-link-act')!
    await act(async () => {
      fireEvent.click(dismissAll)
      await new Promise((done) => setTimeout(done))
    })
    expect(calls).toEqual([
      {
        method: 'bots.archiveRequests',
        params: { requestIds: ['req-list-1'], handoffIds: ['ho-list-1'] },
      },
    ])
    expect(container.querySelector('.kbp-dock')).toBeNull()

    // ONE toast with total count 2 and ONE Undo restoring both.
    const undoAllBtn = await waitFor(() => {
      const toasts = Array.from(document.querySelectorAll('[data-toast-id]'))
      const match = toasts.find((el) =>
        el.textContent?.includes('Dismissed 2 not-done · kept in Work record'),
      )
      const undoButtons = toasts.flatMap((el) =>
        Array.from(el.querySelectorAll<HTMLButtonElement>('button.ui-ts__action')).filter(
          (b) => b.textContent?.trim() === 'Undo',
        ),
      )
      expect(match).toBeDefined()
      expect(undoButtons).toHaveLength(1)
      return undoButtons[0]!
    })
    await act(async () => {
      fireEvent.click(undoAllBtn)
      await new Promise((done) => setTimeout(done))
    })
    expect(calls[1]).toEqual({
      method: 'bots.unarchiveRequests',
      params: { requestIds: ['req-list-1'], handoffIds: ['ho-list-1'] },
    })
    expect(container.querySelector('.kbp-dock')).not.toBeNull()
  })

  it('hides handoff dismiss actions on an older remote home host (< 0.2.19) and limits Dismiss all to requests (#2425)', async () => {
    const REMOTE_HOST = 'old-mac'
    const remoteBotId = botKey(REMOTE_HOST, 'release-bot')
    const remoteToId = botKey(REMOTE_HOST, 'ops-bot')
    const base = useBotsStore.getState().byId['release-bot']!
    const ho = failedHandoff('ho-old-host', 'Old host handoff', remoteBotId, remoteToId)
    const failedReq = request('failed', {
      id: 'req-old-host',
      botId: remoteBotId,
      title: 'Old host request',
    })

    useHostsStore.setState({
      status: {
        hosts: [
          {
            id: REMOTE_HOST,
            name: 'Old Mac',
            version: '0.2.18',
            connection: 'connected',
          } as never,
        ],
      } as never,
    })

    // 1. Single failed handoff on older host -> no dismiss button at all.
    useBotsStore.setState((s) => ({
      byId: {
        ...s.byId,
        [remoteBotId]: { ...base, id: remoteBotId, handoffs: [ho] } as BotView,
      },
      homes: { ...s.homes, [remoteBotId]: REMOTE_HOST },
      requestsById: {},
    }))

    const { rerender, container } = render(
      <BotDockHarness botId={remoteBotId} />,
      guard.rootOptions,
    )
    await settle()
    expect(screen.getByText('Old host handoff')).not.toBeNull()
    expect(within(container).queryByRole('button', { name: /Dismiss/i })).toBeNull()

    // 2. Multi-item dock with 1 request + 1 handoff on older host -> handoff row has no dismiss,
    //    and Dismiss all only sends requestIds (no handoffIds).
    const calls: Array<{ hostId: string | null; method: string; params: unknown }> = []
    interceptHostRequests((hostId, method, params) => {
      if (method === 'bots.archiveRequests') {
        calls.push({ hostId, method, params })
        return Promise.resolve({ requests: [{ ...failedReq, archivedAt: Date.now() }] })
      }
      return undefined
    })

    useBotsStore.setState({
      requestsById: { [failedReq.id]: failedReq },
    })
    rerender(<BotDockHarness botId={remoteBotId} />)
    await settle()

    fireEvent.click(container.querySelector('.kbp-dock__bar-main')!)
    await settle()
    expect(screen.queryByRole('button', { name: 'Dismiss Old host handoff' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Dismiss Old host request' })).not.toBeNull()

    await act(async () => {
      fireEvent.click(container.querySelector('.kbp-dock__sheet-tools .kbp-link-act')!)
      await new Promise((done) => setTimeout(done))
    })
    expect(calls).toEqual([
      {
        hostId: REMOTE_HOST,
        method: 'bots.archiveRequests',
        params: { requestIds: ['req-old-host'] },
      },
    ])
  })
})
