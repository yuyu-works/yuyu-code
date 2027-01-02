// Regression tests for near-filled Overview and Inbox rows:
// - All rows stay mounted in DOM; first 30 visible rows + selected row start filled
// - Shared IntersectionObserver (600px rootMargin & scrollMargin) fills rows once and never reverts
// - Open menu and in-progress rename draft survive leaving and returning
// - Empty rows support click, pick toggle, Enter activation, and focus-fill without losing focus
// - Select all, batch stop, and batch archive include empty rows
// - Group collapse/expand, kind filters, and shrinking 200 -> 38 leave no blank rows
// - Inline rename via More menu (mouse & keyboard) keeps focus and restores row focus on Esc/Enter
// - Multi-select data-pick-prev/next respects group boundaries, flow seams, and expanded subsessions
// - Inbox lazy filling preserves default selection, Seen collapse, and ArrowDown into empty rows

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import type { SessionSummary } from '@shared/agent-host'
import type { TaskSummary } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { inboxUndoQueue, useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { formatInboxClock, formatInboxTime } from '@renderer/features/inbox/time-format'
import { resetInboxRequestsStore } from '@renderer/features/inbox/use-requests'
import OverviewPage from '@renderer/features/overview/overview-page'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import * as narrow from '@renderer/features/shell/narrow'
import * as archiveWithUndo from '@renderer/features/sidebar/archive-with-undo'
import { applyLanguage } from '@renderer/lib/i18n'
import { observeNear } from '@renderer/lib/near'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useProjectsStore } from '@renderer/stores/projects'
import { useRemindersStore } from '@renderer/stores/reminders'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const api = window.kettu
const origIntersectionObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver')

interface FakeObserverInstance {
  callback: IntersectionObserverCallback
  options: (IntersectionObserverInit & { scrollMargin?: string }) | undefined
  observed: Set<Element>
  disconnected: boolean
  trigger: (targets: Element[], isIntersecting?: boolean) => void
}

function installFakeIntersectionObserver() {
  const instances: FakeObserverInstance[] = []

  class FakeIntersectionObserver {
    readonly callback: IntersectionObserverCallback
    readonly options: (IntersectionObserverInit & { scrollMargin?: string }) | undefined
    readonly observed = new Set<Element>()
    disconnected = false

    constructor(
      callback: IntersectionObserverCallback,
      options?: IntersectionObserverInit & { scrollMargin?: string },
    ) {
      this.callback = callback
      this.options = options
      instances.push(this)
    }

    observe(target: Element) {
      this.observed.add(target)
    }

    unobserve(target: Element) {
      this.observed.delete(target)
    }

    disconnect() {
      this.disconnected = true
      this.observed.clear()
    }

    takeRecords(): IntersectionObserverEntry[] {
      return []
    }

    trigger(targets: Element[], isIntersecting = true) {
      const entries = targets.map(
        (target) => ({ target, isIntersecting }) as unknown as IntersectionObserverEntry,
      )
      act(() => {
        this.callback(entries, this as unknown as IntersectionObserver)
      })
    }
  }

  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: FakeIntersectionObserver,
    configurable: true,
    writable: true,
  })

  return {
    instances,
    active: () => instances.find((io) => !io.disconnected) ?? instances[instances.length - 1],
  }
}

function restoreIntersectionObserver() {
  if (origIntersectionObserver) {
    Object.defineProperty(globalThis, 'IntersectionObserver', origIntersectionObserver)
  } else {
    delete (globalThis as Record<string, unknown>).IntersectionObserver
  }
}

function makeRunningSessions(
  count: number,
  opts?: { projectPath?: string; prefix?: string; baseTime?: number; offsetIndex?: number },
): SessionSummary[] {
  const base = useSessionsStore.getState().byId.running!
  const projectPath = opts?.projectPath ?? useProjectsStore.getState().projects[0]!.path
  const prefix = opts?.prefix ?? 's'
  const baseTime = opts?.baseTime ?? Date.now()
  const offset = opts?.offsetIndex ?? 0
  return Array.from({ length: count }, (_, i) => {
    const key = String(i).padStart(4, '0')
    return {
      ...base,
      id: `${prefix}-${key}`,
      title: `Work ${prefix} ${key}`,
      projectPath,
      status: 'running' as const,
      phase: 'writing' as const,
      attention: 'none' as const,
      permissionCount: 0,
      interrupted: undefined,
      error: null,
      turnStartedAt: baseTime - 30_000 - (offset + i) * 1_000,
      updatedAt: baseTime - (offset + i) * 1_000,
    }
  })
}

function makeFlowTask(
  id: string,
  title: string,
  projectPath: string,
  updatedAt: number,
): TaskSummary {
  return {
    id,
    title,
    workflowId: 'wf-test',
    workflowName: 'Pipeline',
    workflowShortName: 'Pipe',
    projectPath,
    status: 'running',
    end: null,
    at: 1,
    needsYou: false,
    error: false,
    running: true,
    branch: null,
    worktreePath: null,
    pinnedAt: null,
    unread: false,
    archivedAt: null,
    createdAt: updatedAt - 10_000,
    updatedAt,
    agents: ['claude-code'],
    steps: [
      {
        id: 's1',
        name: 'Plan',
        displayName: 'Plan',
        state: 'done',
        mode: 'auto',
        agentId: 'claude-code',
        sessionId: null,
        startedAt: updatedAt - 8_000,
        endedAt: updatedAt - 4_000,
        rounds: 1,
      },
      {
        id: 's2',
        name: 'Build',
        displayName: 'Build',
        state: 'running',
        mode: 'auto',
        agentId: 'claude-code',
        sessionId: null,
        startedAt: updatedAt - 4_000,
        endedAt: null,
        rounds: 1,
      },
    ],
    edges: [
      { from: 's1', outcome: 'done', to: ['s2'], taken: 1 },
      { from: 's2', outcome: 'done', to: [], end: 'done' },
    ],
  }
}

function makeInboxReports(count: number, newsCount: number, baseTime = Date.now()) {
  const project = useProjectsStore.getState().projects[0]!
  const byId: Record<string, AgentInboxItem> = {}
  const hosts: Record<string, string | null> = {}
  for (let i = 0; i < count; i++) {
    const key = String(i).padStart(4, '0')
    const id = `ib-${key}`
    const sid = `s-ib-${key}`
    byId[id] = {
      id,
      sessionId: sid,
      projectPath: project.path,
      agentId: 'claude-code',
      kind: 'report',
      renderKind: 'report',
      title: `Inbox item ${key}`,
      context: `Details for ${key}`,
      taskTitle: `Sender ${key}`,
      createdAt: baseTime - i * 1_000,
      updatedAt: baseTime - i * 1_000,
      unread: i < newsCount,
      status: 'open',
      sender: { kind: 'session', id: sid },
    }
    hosts[id] = null
  }
  return { byId, hosts }
}

function overviewRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-overview-row]')]
}

function isOverviewRowFilled(el: Element): boolean {
  return el.querySelector('.k-ov-lead') !== null
}

function inboxRows(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('.k-oi-row')]
}

function isInboxRowFilled(el: Element): boolean {
  return el.querySelector('.k-oi-row__who') !== null
}

function overlayElements(selector: string): HTMLElement[] {
  return [document.body, ...getProtectedOverlayRoots()].flatMap((root) => [
    ...root.querySelectorAll<HTMLElement>(selector),
  ])
}

async function mountOverview() {
  const rendered = render(
    <TooltipProvider delay={0}>
      <OverviewPage />
    </TooltipProvider>,
  )
  await settle()
  return rendered
}

describe('Overview & Inbox near-filled rows', () => {
  beforeEach(async () => {
    await applyLanguage('en')
    seedStores()
    await settle()
    vi.spyOn(narrow, 'useNarrowWindow').mockReturnValue(false)
    useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
    useRoutinesStore.setState({ byId: {}, order: [] })
    useRemindersStore.setState({ byId: {}, openBySession: {} })
    useAgentInboxStore.setState({ byId: {}, hosts: {}, loadedHosts: { local: true }, loaded: true })
    useOverviewUiStore.getState().resetForTests()
    useInboxUiStore.setState({ ...useInboxUiStore.getInitialState(), seenCollapsed: false })
    openOverview()
  })

  afterEach(() => {
    cleanup()
    restoreIntersectionObserver()
    inboxUndoQueue.clearForTest()
    resetInboxRequestsStore()
    Object.defineProperty(window, 'kettu', { value: api, configurable: true })
    vi.restoreAllMocks()
    useOverviewUiStore.getState().resetForTests()
    useInboxUiStore.setState(useInboxUiStore.getInitialState())
  })

  it('mounts all 200 Overview rows in order while filling only the first 30 plus the selected row', async () => {
    const fakeIo = installFakeIntersectionObserver()
    useSessionsStore.getState().setAll(makeRunningSessions(200))
    useOverviewUiStore.getState().selectItem('session:s-0150')

    const first = await mountOverview()
    const rows = overviewRows()
    expect(rows).toHaveLength(200)

    const filled = rows.filter(isOverviewRowFilled)
    expect(filled).toHaveLength(31)
    expect(isOverviewRowFilled(rows[0]!)).toBe(true)
    expect(isOverviewRowFilled(rows[29]!)).toBe(true)
    expect(isOverviewRowFilled(rows[30]!)).toBe(false)
    expect(isOverviewRowFilled(rows[150]!)).toBe(true)
    expect(rows[30]!.querySelector('.k-ov-title')?.textContent).toBe('Work s 0030')

    // One shared observer with both 600px rootMargin and scrollMargin watching only empty rows.
    expect(fakeIo.instances).toHaveLength(1)
    expect(fakeIo.active()?.options).toMatchObject({
      rootMargin: '600px 0px',
      scrollMargin: '600px 0px',
    })
    expect(fakeIo.active()?.observed.size).toBe(169)

    const keysWithObserver = rows.map((el) => el.getAttribute('data-overview-row'))
    first.unmount()

    // Without IntersectionObserver, every row starts filled in the exact same order.
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: undefined,
      configurable: true,
      writable: true,
    })
    await mountOverview()
    const fullRows = overviewRows()
    expect(fullRows).toHaveLength(200)
    expect(fullRows.filter(isOverviewRowFilled)).toHaveLength(200)
    expect(fullRows.map((el) => el.getAttribute('data-overview-row'))).toEqual(keysWithObserver)
  })

  it('fills rows when near, never reverts on leave, and keeps open menu and rename draft intact', async () => {
    const fakeIo = installFakeIntersectionObserver()
    useSessionsStore.getState().setAll(makeRunningSessions(200))
    await mountOverview()

    const row120 = document.querySelector<HTMLElement>('[data-overview-row="session:s-0120"]')!
    expect(isOverviewRowFilled(row120)).toBe(false)

    // Intersecting fills the row once and immediately unobserves it.
    fakeIo.active()!.trigger([row120], true)
    await settle()
    expect(isOverviewRowFilled(row120)).toBe(true)
    expect(fakeIo.active()!.observed.has(row120)).toBe(false)

    // Leaving does not revert the row back to empty.
    fakeIo.active()!.trigger([row120], false)
    await settle()
    expect(isOverviewRowFilled(row120)).toBe(true)

    // Open More menu on row 120, then leave and return: menu remains open.
    const moreBtn = row120.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
    fireEvent.click(moreBtn)
    await settle()
    expect(overlayElements('[role="menuitem"]').length).toBeGreaterThan(0)
    fakeIo.active()!.trigger([row120], false)
    fakeIo.active()!.trigger([row120], true)
    await settle()
    expect(overlayElements('[role="menuitem"]').length).toBeGreaterThan(0)

    // Start rename, type a draft, leave and return: input and draft remain intact.
    const renameItem = overlayElements('[role="menuitem"]').find((el) =>
      /rename/i.test(el.textContent ?? ''),
    )!
    expect(renameItem).toBeTruthy()
    fireEvent.click(renameItem)
    await settle()

    const input = row120.querySelector<HTMLInputElement>('input.k-ov-rename')!
    expect(input).toBeTruthy()
    fireEvent.change(input, { target: { value: 'Draft still here' } })
    fakeIo.active()!.trigger([row120], false)
    fakeIo.active()!.trigger([row120], true)
    await settle()
    const inputAfter = row120.querySelector<HTMLInputElement>('input.k-ov-rename')!
    expect(inputAfter).toBe(input)
    expect(inputAfter.value).toBe('Draft still here')
  })

  it('handles click, pick toggle, Enter activation, and focus-fill on empty rows without losing focus', async () => {
    installFakeIntersectionObserver()
    useSessionsStore.getState().setAll(makeRunningSessions(200))
    await mountOverview()

    // Focusing an empty row fills it immediately while keeping focus on the exact same DOM node.
    const row140 = document.querySelector<HTMLElement>('[data-overview-row="session:s-0140"]')!
    expect(isOverviewRowFilled(row140)).toBe(false)
    row140.focus()
    fireEvent.focus(row140)
    await settle()
    expect(isOverviewRowFilled(row140)).toBe(true)
    expect(document.querySelector('[data-overview-row="session:s-0140"]')).toBe(row140)
    expect(document.activeElement).toBe(row140)

    // Clicking an empty row selects it and fills it.
    const row160 = document.querySelector<HTMLElement>('[data-overview-row="session:s-0160"]')!
    expect(isOverviewRowFilled(row160)).toBe(false)
    fireEvent.click(row160)
    await settle()
    expect(useOverviewUiStore.getState().selectedKey).toBe('session:s-0160')
    expect(row160.getAttribute('aria-current')).toBe('true')
    expect(isOverviewRowFilled(row160)).toBe(true)

    // Pressing Enter on an empty row activates and fills it.
    const row170 = document.querySelector<HTMLElement>('[data-overview-row="session:s-0170"]')!
    expect(isOverviewRowFilled(row170)).toBe(false)
    fireEvent.keyDown(row170, { key: 'Enter' })
    await settle()
    expect(useOverviewUiStore.getState().selectedKey).toBe('session:s-0170')
    expect(isOverviewRowFilled(row170)).toBe(true)

    // Clicking an empty row in pick mode checks it and fills it.
    fireEvent.click(document.querySelector('[data-overview-pick]')!)
    await settle()
    const row180 = document.querySelector<HTMLElement>('[data-overview-row="session:s-0180"]')!
    expect(isOverviewRowFilled(row180)).toBe(false)
    fireEvent.click(row180)
    await settle()
    expect(useOverviewUiStore.getState().pickedKeys).toContain('session:s-0180')
    expect(row180.getAttribute('aria-pressed')).toBe('true')
    expect(isOverviewRowFilled(row180)).toBe(true)
  })

  it('includes empty rows in Select all, batch stop, and batch archive', async () => {
    installFakeIntersectionObserver()
    const baseTime = Date.now()
    const base = useSessionsStore.getState().byId.running!
    const finished = useSessionsStore.getState().byId.finished!
    const project = useProjectsStore.getState().projects[0]!
    const runningList = Array.from({ length: 100 }, (_, i) => ({
      ...base,
      id: `run-${String(i).padStart(3, '0')}`,
      title: `Running ${i}`,
      projectPath: project.path,
      status: 'running' as const,
      attention: 'none' as const,
      permissionCount: 0,
      turnStartedAt: baseTime - i * 1_000,
      updatedAt: baseTime - i * 1_000,
    }))
    const doneList = Array.from({ length: 100 }, (_, i) => ({
      ...finished,
      id: `done-${String(i).padStart(3, '0')}`,
      title: `Done ${i}`,
      projectPath: project.path,
      status: 'ready' as const,
      attention: 'unread' as const,
      updatedAt: baseTime - (200 + i) * 1_000,
    }))
    useSessionsStore.getState().setAll([...runningList, ...doneList])

    const cancelled: string[] = []
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: {
        ...api,
        agents: {
          ...api.agents,
          request: async (method: string, params: { sessionId?: string }) => {
            if (method === 'sessions.cancel' && params?.sessionId) {
              cancelled.push(params.sessionId)
            }
          },
        },
      },
    })
    const archiveSpy = vi
      .spyOn(archiveWithUndo, 'archivePickedWithUndo')
      .mockResolvedValue({ sessions: [], tasks: [] } as never)

    await mountOverview()
    const emptyRun = document.querySelector('[data-overview-row="session:run-099"]')!
    const emptyDone = document.querySelector('[data-overview-row="session:done-099"]')!
    expect(isOverviewRowFilled(emptyRun)).toBe(false)
    expect(isOverviewRowFilled(emptyDone)).toBe(false)

    fireEvent.click(document.querySelector('[data-overview-pick]')!)
    fireEvent.click(screen.getByText('Select all'))
    expect(useOverviewUiStore.getState().pickedKeys).toHaveLength(200)

    const bar = document.querySelector<HTMLElement>('[data-kettu-region="overview-batch-bar"]')!
    const buttons = bar.querySelectorAll('button')
    fireEvent.click(buttons[1]!)
    await settle()
    const confirm = overlayElements('[data-slot="alert-dialog-content"][data-open] button').find(
      (b) => b.textContent?.trim() === 'Stop',
    )!
    fireEvent.click(confirm)
    await settle()
    expect(cancelled).toHaveLength(100)
    expect(cancelled).toContain('run-099')

    fireEvent.click(buttons[2]!)
    await settle()
    expect(archiveSpy).toHaveBeenCalledTimes(1)
    expect(archiveSpy.mock.calls[0]![0]).toHaveLength(100)
    expect(archiveSpy.mock.calls[0]![0]).toContain('done-099')
  })

  it('keeps rows populated across group fold/unfold, kind filtering, and shrinking 200 -> 38', async () => {
    const fakeIo = installFakeIntersectionObserver()
    const baseTime = Date.now()
    const projA = useProjectsStore.getState().projects[0]!
    const projB = { ...projA, path: '/tmp/project-b', name: 'Project B' }
    useProjectsStore.setState({ projects: [projA, projB] })

    const sessionsA = makeRunningSessions(50, {
      projectPath: projA.path,
      prefix: 'a',
      baseTime,
      offsetIndex: 0,
    })
    const sessionsB = makeRunningSessions(150, {
      projectPath: projB.path,
      prefix: 'b',
      baseTime,
      offsetIndex: 50,
    })
    useSessionsStore.getState().setAll([...sessionsA, ...sessionsB])

    const flowSummaries: Record<string, TaskSummary> = {}
    const flowHosts: Record<string, string | null> = {}
    for (let i = 0; i < 6; i++) {
      const id = `flow-${i}`
      flowSummaries[id] = makeFlowTask(id, `Flow ${i}`, projA.path, baseTime - i * 500)
      flowHosts[id] = null
    }
    useTasksStore.setState({ summaries: flowSummaries, views: {}, hosts: flowHosts })

    await mountOverview()
    expect(overviewRows()).toHaveLength(206)
    expect(overviewRows().filter(isOverviewRowFilled)).toHaveLength(30)

    // Fold Project A: collapsed rows are not counted, so Project B's first 30 rows fill at once.
    const groupHeaders = [...document.querySelectorAll<HTMLButtonElement>('.k-ov-gh')]
    fireEvent.click(groupHeaders[0]!)
    await settle()
    expect(overviewRows()).toHaveLength(150)
    expect(overviewRows().filter(isOverviewRowFilled)).toHaveLength(30)

    // Unfold Project A: Project A's rows fill AND Project B's already-filled rows stay filled.
    fireEvent.click(document.querySelectorAll<HTMLButtonElement>('.k-ov-gh')[0]!)
    await settle()
    expect(overviewRows()).toHaveLength(206)
    expect(overviewRows().filter(isOverviewRowFilled)).toHaveLength(60)

    // Filter to Workflows: all 6 workflow rows render and are filled.
    fireEvent.click(document.querySelector('[data-overview-filter="flow"]')!)
    await settle()
    expect(overviewRows()).toHaveLength(6)
    expect(overviewRows().filter(isOverviewRowFilled)).toHaveLength(6)

    // Switch back to All and shrink from 200 sessions (+ 6 flows) to 38 sessions total.
    fireEvent.click(document.querySelector('[data-overview-filter="all"]')!)
    await settle()
    act(() => {
      useTasksStore.setState({ summaries: {}, views: {}, hosts: {} })
      useSessionsStore.getState().setAll(sessionsB.slice(0, 38))
    })
    await settle()
    const shrunk = overviewRows()
    expect(shrunk).toHaveLength(38)
    expect(shrunk.slice(0, 30).every(isOverviewRowFilled)).toBe(true)
    const remainingEmpty = shrunk.slice(30).filter((el) => !isOverviewRowFilled(el))
    if (remainingEmpty.length > 0) {
      fakeIo.active()!.trigger(remainingEmpty, true)
      await settle()
    }
    expect(shrunk.every(isOverviewRowFilled)).toBe(true)
  })

  it('keeps inline rename input open and focused via both mouse and keyboard menu paths and restores row focus', async () => {
    installFakeIntersectionObserver()
    useSessionsStore.getState().setAll(makeRunningSessions(3))
    const renamedCalls: Array<{ sessionId: string; title: string }> = []
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: {
        ...api,
        agents: {
          ...api.agents,
          request: async (method: string, params: { sessionId?: string; title?: string }) => {
            if (method === 'sessions.rename' && params?.sessionId && params.title !== undefined) {
              renamedCalls.push({ sessionId: params.sessionId, title: params.title })
            }
          },
        },
      },
    })

    await mountOverview()

    // Mouse path: click More -> click Rename -> input stays open & focused -> Enter commits & restores focus.
    const row0 = document.querySelector<HTMLElement>('[data-overview-row="session:s-0000"]')!
    const more0 = row0.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
    fireEvent.click(more0)
    await settle()
    const renameBtn0 = overlayElements('[role="menuitem"]').find((el) =>
      /rename/i.test(el.textContent ?? ''),
    )!
    fireEvent.click(renameBtn0)
    await settle()

    const input0 = row0.querySelector<HTMLInputElement>('input.k-ov-rename')!
    expect(input0).toBeTruthy()
    expect(document.activeElement).toBe(input0)
    fireEvent.change(input0, { target: { value: 'Mouse Renamed Title' } })
    fireEvent.keyDown(input0, { key: 'Enter' })
    await settle()
    expect(renamedCalls).toContainEqual({ sessionId: 's-0000', title: 'Mouse Renamed Title' })
    expect(row0.querySelector('input.k-ov-rename')).toBeNull()
    expect(document.activeElement).toBe(row0)

    // Keyboard path: focus placeholder More -> real trigger keeps focus -> Enter opens menu -> Rename -> Esc restores row focus.
    const row1 = document.querySelector<HTMLElement>('[data-overview-row="session:s-0001"]')!
    const more1 = row1.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
    fireEvent.focus(more1)
    await settle()
    const mountedMore1 = row1.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
    expect(document.activeElement).toBe(mountedMore1)
    fireEvent.click(mountedMore1)
    await settle()
    const renameBtn1 = overlayElements('[role="menuitem"]').find((el) =>
      /rename/i.test(el.textContent ?? ''),
    )!
    fireEvent.click(renameBtn1)
    await settle()

    const input1 = row1.querySelector<HTMLInputElement>('input.k-ov-rename')!
    expect(input1).toBeTruthy()
    expect(document.activeElement).toBe(input1)
    fireEvent.keyDown(input1, { key: 'Escape' })
    await settle()
    expect(row1.querySelector('input.k-ov-rename')).toBeNull()
    expect(document.activeElement).toBe(row1)

    // Right-clicking a row does not open a context menu (matches mainline).
    const row2 = document.querySelector<HTMLElement>('[data-overview-row="session:s-0002"]')!
    fireEvent.contextMenu(row2)
    await settle()
    expect(row2.hasAttribute('data-menu')).toBe(false)
    expect(overlayElements('[role="menuitem"]')).toHaveLength(0)
  })

  it('sets data-pick-prev/next only for truly adjacent rows (flow seam joined, broken across subsessions and groups)', async () => {
    installFakeIntersectionObserver()
    const baseTime = Date.now()
    const projA = useProjectsStore.getState().projects[0]!
    const projB = { ...projA, path: '/tmp/project-b', name: 'Project B' }
    useProjectsStore.setState({ projects: [projA, projB] })

    const base = useSessionsStore.getState().byId.running!
    const s1: SessionSummary = {
      ...base,
      id: 's-1',
      title: 'Session 1',
      projectPath: projA.path,
      status: 'running',
      attention: 'none',
      permissionCount: 0,
      updatedAt: baseTime - 2_000,
      turnStartedAt: baseTime - 2_000,
    }
    const sub1: SessionSummary = {
      ...base,
      id: 's-1-sub',
      parentId: 's-1',
      title: 'Child 1',
      projectPath: projA.path,
      status: 'ready',
      attention: 'none',
      permissionCount: 0,
      updatedAt: baseTime - 2_500,
      turnStartedAt: null,
    }
    const s2: SessionSummary = {
      ...base,
      id: 's-2',
      title: 'Session 2',
      projectPath: projA.path,
      status: 'running',
      attention: 'none',
      permissionCount: 0,
      updatedAt: baseTime - 3_000,
      turnStartedAt: baseTime - 3_000,
    }
    const s3: SessionSummary = {
      ...base,
      id: 's-3',
      title: 'Session 3',
      projectPath: projB.path,
      status: 'running',
      attention: 'none',
      permissionCount: 0,
      updatedAt: baseTime - 4_000,
      turnStartedAt: baseTime - 4_000,
    }
    useSessionsStore.getState().setAll([s1, sub1, s2, s3])
    useTasksStore.setState({
      summaries: { 't-0': makeFlowTask('t-0', 'Flow 0', projA.path, baseTime - 1_000) },
      views: {},
      hosts: { 't-0': null },
    })

    await mountOverview()
    fireEvent.click(document.querySelector('[data-overview-pick]')!)
    fireEvent.click(screen.getByText('Select all'))
    await settle()

    const flowRow = document.querySelector<HTMLElement>('[data-overview-row="task:t-0"]')!
    const row1 = document.querySelector<HTMLElement>('[data-overview-row="session:s-1"]')!
    const row2 = document.querySelector<HTMLElement>('[data-overview-row="session:s-2"]')!
    const row3 = document.querySelector<HTMLElement>('[data-overview-row="session:s-3"]')!

    // With subsessions collapsed: Flow 0 <-> Session 1 <-> Session 2 are joined; Project B Session 3 is separate.
    expect(flowRow.hasAttribute('data-pick-prev')).toBe(false)
    expect(flowRow.hasAttribute('data-pick-next')).toBe(true)
    expect(row1.hasAttribute('data-pick-prev')).toBe(true)
    expect(row1.hasAttribute('data-pick-next')).toBe(true)
    expect(row2.hasAttribute('data-pick-prev')).toBe(true)
    expect(row2.hasAttribute('data-pick-next')).toBe(false)
    expect(row3.hasAttribute('data-pick-prev')).toBe(false)
    expect(row3.hasAttribute('data-pick-next')).toBe(false)

    // Expand Session 1 subsessions: seam between Session 1 and Session 2 breaks while Flow 0 <-> Session 1 stays joined.
    act(() => {
      useOverviewUiStore.getState().toggleSubs('session:s-1')
    })
    await settle()
    expect(document.querySelector('.k-ov-kids')).toBeTruthy()
    expect(flowRow.hasAttribute('data-pick-next')).toBe(true)
    expect(row1.hasAttribute('data-pick-prev')).toBe(true)
    expect(row1.hasAttribute('data-pick-next')).toBe(false)
    expect(row2.hasAttribute('data-pick-prev')).toBe(false)
  })

  it('fills 30 Inbox rows initially, auto-selects the first item, respects Seen collapse, and fills empty rows on ArrowDown', async () => {
    const fakeIo = installFakeIntersectionObserver()
    useSessionsStore.getState().setAll([])
    const { byId, hosts } = makeInboxReports(200, 100)
    useAgentInboxStore.setState({ byId, hosts, loadedHosts: { local: true }, loaded: true })
    useOverviewUiStore.getState().setTab('inbox')

    const first = await mountOverview()
    const rows = inboxRows()
    expect(rows).toHaveLength(200)
    expect(rows.filter(isInboxRowFilled)).toHaveLength(30)
    expect(rows[0]!.getAttribute('aria-current')).toBe('true')
    expect(isInboxRowFilled(rows[30]!)).toBe(false)

    // Intersecting row #60 fills it permanently.
    fakeIo.active()!.trigger([rows[60]!], true)
    await settle()
    expect(isInboxRowFilled(rows[60]!)).toBe(true)
    fakeIo.active()!.trigger([rows[60]!], false)
    await settle()
    expect(isInboxRowFilled(rows[60]!)).toBe(true)

    // Stepping with ArrowDown past row 29 into empty row 32 selects and fills row 32.
    for (let i = 0; i < 32; i++) {
      fireEvent.keyDown(window, { key: 'ArrowDown' })
    }
    await settle()
    expect(rows[32]!.getAttribute('aria-current')).toBe('true')
    expect(isInboxRowFilled(rows[32]!)).toBe(true)
    first.unmount()

    // Collapsed Seen group does not consume the 30 eager slots; unfolding fills up to 30 total.
    const small = makeInboxReports(60, 10)
    useAgentInboxStore.setState({
      byId: small.byId,
      hosts: small.hosts,
      loadedHosts: { local: true },
      loaded: true,
    })
    useInboxUiStore.setState({ ...useInboxUiStore.getInitialState(), seenCollapsed: true })
    await mountOverview()
    expect(inboxRows()).toHaveLength(10)
    expect(inboxRows().filter(isInboxRowFilled)).toHaveLength(10)

    fireEvent.click(document.querySelector<HTMLButtonElement>('.k-oi-g__fold')!)
    await settle()
    expect(inboxRows()).toHaveLength(60)
    expect(inboxRows().filter(isInboxRowFilled)).toHaveLength(30)
  })

  it('observes the nearest scrolling container with 600px rootMargin without double scrollMargin', () => {
    const fakeIo = installFakeIntersectionObserver()
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    const row = document.createElement('div')
    scroller.appendChild(row)
    document.body.appendChild(scroller)

    const onNear = vi.fn()
    const unobserve = observeNear(row, onNear)
    try {
      expect(fakeIo.instances).toHaveLength(1)
      expect(fakeIo.active()?.options).toEqual({ root: scroller, rootMargin: '600px 0px' })
      expect(fakeIo.active()?.observed.has(row)).toBe(true)

      fakeIo.active()!.trigger([row], true)
      expect(onNear).toHaveBeenCalledTimes(1)
      expect(fakeIo.active()?.observed.has(row)).toBe(false)
      expect(fakeIo.active()?.disconnected).toBe(true)
    } finally {
      unobserve()
      scroller.remove()
    }
  })

  it('updates cached clock and weekday formatting after runtime timezone changes', () => {
    const at = Date.UTC(2026, 11, 13, 2, 30, 0) // Sun 02:30 UTC -> Sat 21:30 UTC-5 -> Sun 10:30 UTC+8
    const now = Date.UTC(2026, 11, 16, 12, 0, 0) // Wed 12:00 UTC (3-4 days later in every timezone)
    const offsetSpy = vi.spyOn(Date.prototype, 'getTimezoneOffset')
    try {
      offsetSpy.mockReturnValue(0)
      expect(formatInboxClock(at, 'en')).toBe('02:30')
      expect(formatInboxTime(at, 'en', now)).toBe('Sun')

      offsetSpy.mockReturnValue(300)
      expect(formatInboxClock(at, 'en')).toBe('21:30')
      expect(formatInboxTime(at, 'en', now)).toBe('Sat')

      offsetSpy.mockReturnValue(-480)
      expect(formatInboxClock(at, 'en')).toBe('10:30')
      expect(formatInboxTime(at, 'en', now)).toBe('Sun')
    } finally {
      offsetSpy.mockRestore()
    }
  })

  it('scales eager filled rows to tall viewports and recalculates when the window grows', async () => {
    installFakeIntersectionObserver()
    const origHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')
    const setHeight = (h: number) => {
      Object.defineProperty(window, 'innerHeight', { value: h, configurable: true, writable: true })
    }
    try {
      setHeight(800)
      useSessionsStore.getState().setAll(makeRunningSessions(200))
      const rendered = await mountOverview()
      expect(overviewRows().filter(isOverviewRowFilled)).toHaveLength(30)

      // Growing the window height recalculates eagerRows on the next render without remounting.
      setHeight(2100)
      rendered.rerender(
        <TooltipProvider>
          <OverviewPage />
        </TooltipProvider>,
      )
      await settle()
      expect(overviewRows().filter(isOverviewRowFilled)).toHaveLength(55)
      rendered.unmount()

      // Inbox uses its 56px minimum row height: ceil(2100 / 56) + 2 = 40.
      useSessionsStore.getState().setAll([])
      const { byId, hosts } = makeInboxReports(200, 100)
      useAgentInboxStore.setState({ byId, hosts, loadedHosts: { local: true }, loaded: true })
      useOverviewUiStore.getState().setTab('inbox')
      await mountOverview()
      expect(inboxRows().filter(isInboxRowFilled)).toHaveLength(40)
    } finally {
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight)
      else delete (window as unknown as Record<string, unknown>).innerHeight
    }
  })

  it('reserves the real multi-branch strip height on empty workflow rows', async () => {
    const fakeIo = installFakeIntersectionObserver()
    const baseTime = Date.now()
    const taskTime = baseTime - 500_000
    useSessionsStore.getState().setAll(makeRunningSessions(35, { baseTime }))
    const projectPath = useProjectsStore.getState().projects[0]!.path
    const multiTask: TaskSummary = {
      ...makeFlowTask('task-multi-branch', 'Three Branch Flow', projectPath, taskTime),
      steps: [
        {
          id: 'plan',
          name: 'Plan',
          displayName: 'Plan',
          mode: 'auto',
          agentId: 'claude-code',
          state: 'done',
          rounds: 1,
          startedAt: taskTime - 9_000,
          endedAt: taskTime - 5_000,
          sessionId: null,
        },
        {
          id: 'b1',
          name: 'Branch 1',
          displayName: 'Branch 1',
          mode: 'auto',
          agentId: 'claude-code',
          state: 'running',
          rounds: 1,
          startedAt: taskTime - 5_000,
          endedAt: null,
          sessionId: null,
        },
        {
          id: 'b2',
          name: 'Branch 2',
          displayName: 'Branch 2',
          mode: 'auto',
          agentId: 'claude-code',
          state: 'running',
          rounds: 1,
          startedAt: taskTime - 5_000,
          endedAt: null,
          sessionId: null,
        },
        {
          id: 'b3',
          name: 'Branch 3',
          displayName: 'Branch 3',
          mode: 'auto',
          agentId: 'claude-code',
          state: 'running',
          rounds: 1,
          startedAt: taskTime - 5_000,
          endedAt: null,
          sessionId: null,
        },
        {
          id: 'join',
          name: 'Merge',
          displayName: 'Merge',
          mode: 'auto',
          agentId: 'claude-code',
          state: 'not_reached',
          rounds: 0,
          startedAt: null,
          endedAt: null,
          sessionId: null,
        },
      ],
      edges: [
        { from: 'plan', outcome: 'next', to: ['b1', 'b2', 'b3'], back: false, taken: 1 },
        { from: 'b1', outcome: 'ok', to: ['join'], back: false, taken: 0 },
        { from: 'b2', outcome: 'ok', to: ['join'], back: false, taken: 0 },
        { from: 'b3', outcome: 'ok', to: ['join'], back: false, taken: 0 },
      ],
    }
    useTasksStore.setState({
      summaries: { [multiTask.id]: multiTask },
      views: {},
      hosts: { [multiTask.id]: null },
    })
    await settle()

    await mountOverview()
    const flowRow = document.querySelector<HTMLElement>(
      '[data-overview-row="task:task-multi-branch"]',
    )!
    expect(flowRow).toBeTruthy()
    expect(isOverviewRowFilled(flowRow)).toBe(false)
    const emptyStrip = flowRow.querySelector<HTMLElement>('.k-ov-strip')!
    const reservedHeight = Number.parseFloat(emptyStrip.style.minHeight)
    expect(reservedHeight).toBeGreaterThan(50)

    fakeIo.active()!.trigger([flowRow], true)
    await settle()
    expect(isOverviewRowFilled(flowRow)).toBe(true)
    const graphEl = flowRow.querySelector<HTMLElement>('.k-ov-graph')!
    expect(Number.parseFloat(graphEl.style.height)).toBe(reservedHeight)
  })
})
