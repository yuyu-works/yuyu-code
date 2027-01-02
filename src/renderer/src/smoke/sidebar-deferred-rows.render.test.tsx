// Deferred project session rows: eligibility, viewport mounting/unmounting, first-interaction
// forwarding, and off-screen unmount guards while interactive states are active.

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { parseTemplate } from '@shared/theme-components/template'
import type { TaskSummary } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { SidebarList } from '@renderer/features/sidebar/app-sidebar'
import {
  clearSidebarReorderState,
  setSidebarReorderState,
} from '@renderer/features/split/sidebar-reorder'
import { useThemeComponentsStore } from '@renderer/features/theme-components/active'
import { ComponentView } from '@renderer/features/theme-components/view'
import { applyLanguage } from '@renderer/lib/i18n'
import * as platform from '@renderer/lib/platform'
import { useHostsStore } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import { clearSelection, useSessionSelection } from '@renderer/stores/session-selection'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores } from './fixtures'

const SITE = '/Users/me/code/site'
MotionGlobalConfig.skipAnimations = true

class FakeIntersectionObserver implements IntersectionObserver {
  static readonly instances: FakeIntersectionObserver[] = []

  static rowObserver(): FakeIntersectionObserver {
    const found = FakeIntersectionObserver.instances.findLast((io) => io.rootMargin === '480px 0px')
    if (!found) throw new Error('Expected project-session-row IntersectionObserver to be created')
    return found
  }

  readonly root: Element | Document | null
  readonly rootMargin: string
  readonly scrollMargin = '0px'
  readonly thresholds: readonly number[] = [0]
  readonly observed = new Set<Element>()
  readonly callback: IntersectionObserverCallback

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback
    this.root = options?.root ?? null
    this.rootMargin = options?.rootMargin ?? '0px'
    FakeIntersectionObserver.instances.push(this)
  }

  observe(target: Element): void {
    this.observed.add(target)
  }

  unobserve(target: Element): void {
    this.observed.delete(target)
  }

  disconnect(): void {
    this.observed.clear()
  }

  takeRecords(): IntersectionObserverEntry[] {
    return []
  }

  trigger(target: Element, isIntersecting: boolean): void {
    act(() => {
      this.callback([{ target, isIntersecting } as IntersectionObserverEntry], this)
    })
  }
}

const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver')

let template: SessionSummary
const initialView = useViewStore.getState()

const setSessions = (...list: (Partial<SessionSummary> & { id: string })[]) =>
  useSessionsStore.setState({
    byId: Object.fromEntries(
      list.map((patch, at) => [
        patch.id,
        {
          ...template,
          title: `Session ${patch.id}`,
          updatedAt: 100_000 - at,
          ...patch,
        },
      ]),
    ),
  })

function makeSessions(
  count: number,
  overrides: Record<number, Partial<SessionSummary>> = {},
): (Partial<SessionSummary> & { id: string })[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `S${index + 1}`,
    ...overrides[index],
  }))
}

function makeTask(id: string, updatedAt: number): TaskSummary {
  return {
    id,
    projectPath: SITE,
    title: `Task ${id}`,
    workflowId: 'wf-1',
    workflowName: 'Standard',
    workflowShortName: 'Std',
    status: 'done',
    end: 'done',
    at: 0,
    needsYou: false,
    needKinds: [],
    error: false,
    running: false,
    branch: null,
    worktreePath: null,
    agents: ['claude-code'],
    pinnedAt: null,
    archivedAt: null,
    unread: false,
    createdAt: updatedAt,
    updatedAt,
    endedAt: updatedAt,
    from: null,
    sendBackLimit: 3,
    steps: [],
    edges: [],
  }
}

function mountSidebar() {
  const guard = mountGuard()
  const { container } = render(
    <TooltipProvider>
      <SidebarList />
    </TooltipProvider>,
    guard.rootOptions,
  )
  guard.expectNoCrash('SidebarList deferred rows')
  guard.restore()

  const list = () => container.querySelector<HTMLElement>('.kettu-side-list')!
  const rowButton = (id: string) =>
    container.querySelector<HTMLButtonElement>(`[data-sidebar-row][data-session-id="${id}"]`)
  const rowWrapper = (id: string) => container.querySelector<HTMLElement>(`[data-pick-id="${id}"]`)
  const rowItem = (id: string) => rowWrapper(id)?.closest('li') ?? null
  const isFullRow = (id: string) => {
    const wrapper = rowWrapper(id)
    if (!wrapper) return false
    return (
      wrapper.querySelector('.ui-as-chat-row__tools') !== null ||
      wrapper.querySelector('[data-kc="sidebar.session"]') !== null ||
      wrapper.querySelector('.ui-as-chat-row__rename') !== null
    )
  }
  const isPlaceholderRow = (id: string) => {
    const wrapper = rowWrapper(id)
    const button = rowButton(id)
    return (
      wrapper !== null &&
      button !== null &&
      !isFullRow(id) &&
      button.querySelector('.ui-as-chat-row__logo') === null
    )
  }
  const observedTarget = (id: string): Element | null => {
    const io = FakeIntersectionObserver.instances.findLast(
      (item) => item.rootMargin === '480px 0px',
    )
    if (!io) return null
    const wrapper = rowWrapper(id)
    if (wrapper && io.observed.has(wrapper)) return wrapper
    const item = rowItem(id)
    if (item && io.observed.has(item)) return item
    return null
  }

  return {
    container,
    list,
    rowButton,
    rowWrapper,
    rowItem,
    isFullRow,
    isPlaceholderRow,
    observedTarget,
  }
}

beforeAll(() => {
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: FakeIntersectionObserver,
    configurable: true,
    writable: true,
  })
})

afterAll(() => {
  if (originalObserver) {
    Object.defineProperty(globalThis, 'IntersectionObserver', originalObserver)
  } else {
    Reflect.deleteProperty(globalThis, 'IntersectionObserver')
  }
})

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  await waitFor(() => expect(useSessionsStore.getState().byId['finished']).toBeDefined())
  useHostsStore.setState((s) => ({ status: s.status && { ...s.status, hosts: [] } }))
  useProjectsStore.setState((s) => ({
    projects: s.projects
      .filter((project) => project.path === SITE)
      .map((project) => ({ ...project, sessionSort: 'activity' })),
  }))
  useTasksStore.setState({ summaries: {}, loaded: true, error: null })
  useThemeComponentsStore.setState({ active: {} })
  const finished = useSessionsStore.getState().byId['finished']!
  template = { ...finished, attention: 'none', status: 'ready', projectPath: SITE }
  useViewStore.setState({
    ...initialView,
    activeSessionsFirst: false,
    allRowsShown: { [SITE]: true },
    main: { kind: 'session', sessionId: 'S1' } as never,
  })
})

afterEach(() => {
  cleanup()
  FakeIntersectionObserver.instances.length = 0
  clearSelection()
  clearSidebarReorderState()
  useTasksStore.setState({ summaries: {} })
  useThemeComponentsStore.setState({ active: {} })
  useViewStore.setState(initialView, true)
  vi.restoreAllMocks()
})

describe('deferred sidebar session rows', () => {
  it('mounts first 32 and special rows eagerly, defers from row 33 onward, carries theme slots, and toggles on intersection', async () => {
    const sessions = makeSessions(105, {
      // Index 32 (33rd row) is plain and deferred; place excluded rows past index 32.
      34: { status: 'running', phase: 'working' },
      35: { status: 'awaiting_permission', attention: 'permission', permissionCount: 1 },
      36: {}, // parent with sub-session below
      37: {
        origin: 'bot_work',
        bot: {
          botId: 'release-bot',
          role: 'work',
          botName: 'Release Bot',
          botHandle: 'release-bot',
          visibility: 'project',
        },
      },
      38: {
        task: {
          taskId: 'orphan-task',
          stepId: 'step-1',
          roundId: 'round-1',
          stepName: 'Review',
        },
      },
      39: {}, // parent with subagent below
      40: {
        swarm: {
          title: 'Build swarm',
          activeCount: 1,
          totalCount: 2,
          postCount: 1,
          waitingApprovalCount: 0,
        },
      },
    })
    sessions.push(
      { id: 'S37-child', parentId: 'S37', updatedAt: 100_000 - 36 },
      { id: 'S40-agent', parentId: 'S40', origin: 'subagent', updatedAt: 100_000 - 39 },
    )
    setSessions(...sessions)
    // Also place a workflow TaskRow past index 32 (after S41).
    useTasksStore.setState({
      summaries: { T1: makeTask('T1', 100_000 - 40.5) },
      loaded: true,
    })

    const view = mountSidebar()

    // First 32 rows (S1..S32) are full rows.
    for (let i = 1; i <= 32; i++) {
      expect(view.isFullRow(`S${i}`), `S${i} should be full`).toBe(true)
    }

    // Plain rows from row 33 onward start as placeholders and keep theme slot attributes.
    expect(view.isPlaceholderRow('S33')).toBe(true)
    expect(view.isPlaceholderRow('S34')).toBe(true)
    expect(view.isPlaceholderRow('S45')).toBe(true)
    expect(view.rowWrapper('S33')?.getAttribute('data-kettu-slot')).toBe('session-row')
    expect(view.rowButton('S33')?.getAttribute('data-kettu-slot')).toBe('sidebar-item')
    expect(view.rowItem('S33')?.dataset['sortRowId']).toBe('S33')

    // Running, awaiting permission, parent with sub-session/subagent, Swarm, Bot, and Task rows stay full.
    expect(view.isFullRow('S35')).toBe(true)
    expect(view.isFullRow('S36')).toBe(true)
    expect(view.isFullRow('S37')).toBe(true)
    expect(view.isFullRow('S38')).toBe(true)
    expect(view.isFullRow('S39')).toBe(true)
    expect(view.isFullRow('S40')).toBe(true)
    expect(view.isFullRow('S41')).toBe(true)
    const taskButton = await waitFor(() => {
      const button = view.container.querySelector('[data-sidebar-row][data-task-id="T1"]')
      expect(button).not.toBeNull()
      return button!
    })
    expect(
      taskButton
        .closest('[data-kettu-slot="session-row"]')
        ?.querySelector('.ui-as-chat-row__tools'),
    ).not.toBeNull()

    // Entering the viewport mounts the full row; leaving it collapses back to a placeholder.
    const io = FakeIntersectionObserver.rowObserver()
    const placeholderLi = view.observedTarget('S45')
    expect(placeholderLi).toBe(view.rowItem('S45'))
    io.trigger(placeholderLi!, true)
    expect(view.isFullRow('S45')).toBe(true)

    const fullWrapper = view.observedTarget('S45')
    expect(fullWrapper).toBe(view.rowWrapper('S45'))
    io.trigger(fullWrapper!, false)
    expect(view.isPlaceholderRow('S45')).toBe(true)
    expect(view.observedTarget('S45')).toBe(view.rowItem('S45'))
  })

  it('keeps all rows full when there are at most 100 rows, on the web client, or with a custom session theme component', () => {
    // 1. At most 100 rows: never deferred.
    setSessions(...makeSessions(100))
    let view = mountSidebar()
    expect(view.isFullRow('S33')).toBe(true)
    expect(view.isFullRow('S100')).toBe(true)
    cleanup()

    // 2. Web client with >100 rows: never deferred.
    setSessions(...makeSessions(105))
    const webSpy = vi.spyOn(platform, 'isWeb', 'get').mockReturnValue(true)
    view = mountSidebar()
    expect(view.isFullRow('S33')).toBe(true)
    expect(view.isFullRow('S105')).toBe(true)
    webSpy.mockRestore()
    cleanup()

    // 3. Theme provides custom `sidebar.session` component: never deferred.
    useThemeComponentsStore.setState({
      active: {
        'sidebar.session': {
          id: 'sidebar.session',
          by: 'demo',
          template: parseTemplate('<span class="custom-row">{title}</span>'),
          images: new Map(),
          View: ComponentView,
        },
      },
    })
    view = mountSidebar()
    expect(view.isFullRow('S33')).toBe(true)
    expect(view.isFullRow('S105')).toBe(true)
    expect(view.rowWrapper('S105')?.querySelector('[data-kc="sidebar.session"]')).not.toBeNull()
  })

  it('mounts placeholder on keyboard navigation with preserved focus and immediate F2 rename', () => {
    setSessions(...makeSessions(105))
    const view = mountSidebar()

    expect(view.isPlaceholderRow('S105')).toBe(true)
    expect(view.isPlaceholderRow('S33')).toBe(true)

    // Jump to end ("Show less" button) then ArrowUp onto the last session placeholder (S105).
    act(() => view.rowButton('S1')!.focus())
    fireEvent.keyDown(view.list(), { key: 'End' })
    fireEvent.keyDown(view.list(), { key: 'ArrowUp' })

    expect(view.isFullRow('S105')).toBe(true)
    const mountedLast = view.rowButton('S105')!
    expect(document.activeElement).toBe(mountedLast)

    // Pressing F2 immediately starts inline rename on the newly mounted row.
    fireEvent.keyDown(mountedLast, { key: 'F2' })
    const input = view
      .rowWrapper('S105')!
      .querySelector<HTMLInputElement>('.ui-as-chat-row__rename input')
    expect(input).not.toBeNull()
    expect(input!.value).toBe('Session S105')

    // ArrowDown from row 32 (full) onto row 33 (placeholder) also mounts and preserves focus.
    fireEvent.keyDown(input!, { key: 'Escape' })
    act(() => view.rowButton('S32')!.focus())
    fireEvent.keyDown(view.list(), { key: 'ArrowDown' })
    expect(view.isFullRow('S33')).toBe(true)
    expect(document.activeElement).toBe(view.rowButton('S33'))
  })

  it('handles first left click, Cmd/Ctrl click, Shift range click, and right click on placeholder rows', async () => {
    setSessions(...makeSessions(105))
    const view = mountSidebar()

    // 1. First left click opens the session immediately.
    expect(view.isPlaceholderRow('S40')).toBe(true)
    fireEvent.click(view.rowButton('S40')!)
    expect(view.isFullRow('S40')).toBe(true)
    expect(useViewStore.getState().main).toMatchObject({ kind: 'session', sessionId: 'S40' })

    // 2. First Cmd-click on macOS toggles multi-selection without switching the open session.
    expect(view.isPlaceholderRow('S41')).toBe(true)
    fireEvent.click(view.rowButton('S41')!, { metaKey: true })
    expect(view.isFullRow('S41')).toBe(true)
    expect(useSessionSelection.getState().ids).toEqual(['S41'])
    expect(useViewStore.getState().main).toMatchObject({ kind: 'session', sessionId: 'S40' })

    // 3. First Ctrl-click on non-macOS toggles multi-selection without switching the open session.
    const modSpy = vi
      .spyOn(platform, 'isMod')
      .mockImplementation((event) => event.ctrlKey && !event.metaKey)
    expect(view.isPlaceholderRow('S42')).toBe(true)
    fireEvent.click(view.rowButton('S42')!, { ctrlKey: true })
    expect(view.isFullRow('S42')).toBe(true)
    expect(useSessionSelection.getState().ids).toEqual(['S41', 'S42'])
    expect(useViewStore.getState().main).toMatchObject({ kind: 'session', sessionId: 'S40' })
    modSpy.mockRestore()

    // 4. First Shift-click selects across intervening placeholder rows (S33..S35) in DOM order.
    clearSelection()
    act(() => useViewStore.setState({ main: { kind: 'session', sessionId: 'S31' } as never }))
    expect(view.isPlaceholderRow('S33')).toBe(true)
    expect(view.isPlaceholderRow('S34')).toBe(true)
    expect(view.isPlaceholderRow('S35')).toBe(true)
    expect(view.isPlaceholderRow('S36')).toBe(true)
    fireEvent.click(view.rowButton('S36')!, { shiftKey: true })
    expect(view.isFullRow('S36')).toBe(true)
    expect(useSessionSelection.getState().ids).toEqual(['S31', 'S32', 'S33', 'S34', 'S35', 'S36'])

    // 5. First right click mounts the full row and opens its context menu.
    clearSelection()
    expect(view.isPlaceholderRow('S45')).toBe(true)
    fireEvent.contextMenu(view.rowButton('S45')!, { clientX: 120, clientY: 220 })
    expect(view.isFullRow('S45')).toBe(true)
    await waitFor(() => {
      expect(document.querySelector('[role="menu"]')).not.toBeNull()
    })
  })

  it('does not unmount a row when it leaves the viewport while its menu is open, renaming (including IME), or dragging', async () => {
    setSessions(...makeSessions(105))
    const view = mountSidebar()
    const io = FakeIntersectionObserver.rowObserver()

    const bringNear = (id: string) => {
      const target = view.observedTarget(id)
      expect(target).not.toBeNull()
      io.trigger(target!, true)
      expect(view.isFullRow(id)).toBe(true)
      const wrapper = view.rowWrapper(id)!
      expect(io.observed.has(wrapper)).toBe(true)
      return wrapper
    }

    // 1. Open context menu (rendered in body portal outside the row) prevents off-screen unmount.
    const menuWrapper = bringNear('S50')
    fireEvent.contextMenu(view.rowButton('S50')!, { clientX: 80, clientY: 140 })
    await waitFor(() => {
      expect(document.querySelector('[role="menu"]')).not.toBeNull()
    })
    expect(io.observed.has(menuWrapper)).toBe(false)
    io.trigger(menuWrapper, false)
    expect(view.isFullRow('S50')).toBe(true)
    expect(document.querySelector('[role="menu"]')).not.toBeNull()

    // Closing the menu restores observation so leaving the viewport collapses the row.
    fireEvent.keyDown(document.querySelector('[role="menu"]')!, { key: 'Escape' })
    await waitFor(() => {
      expect(document.querySelector('[role="menu"]')).toBeNull()
      expect(io.observed.has(menuWrapper)).toBe(true)
    })
    act(() => view.rowButton('S50')?.blur())
    io.trigger(menuWrapper, false)
    expect(view.isPlaceholderRow('S50')).toBe(true)

    // 2. Inline rename (including active IME composition) prevents off-screen unmount.
    const renameWrapper = bringNear('S51')
    fireEvent.doubleClick(view.rowButton('S51')!)
    const input = renameWrapper.querySelector<HTMLInputElement>('.ui-as-chat-row__rename input')!
    expect(input).not.toBeNull()
    expect(io.observed.has(renameWrapper)).toBe(false)

    io.trigger(renameWrapper, false)
    expect(renameWrapper.querySelector('.ui-as-chat-row__rename input')).toBe(input)

    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: '\u4e2d\u6587\u6807\u9898' } })
    const composingEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(composingEnter, 'keyCode', { value: 229 })
    act(() => {
      input.dispatchEvent(composingEnter)
    })
    io.trigger(renameWrapper, false)
    expect(renameWrapper.querySelector('.ui-as-chat-row__rename input')).toBe(input)
    expect(input.value).toBe('\u4e2d\u6587\u6807\u9898')

    fireEvent.compositionEnd(input, { data: '\u4e2d\u6587\u6807\u9898' })
    io.trigger(renameWrapper, false)
    expect(renameWrapper.querySelector('.ui-as-chat-row__rename input')).toBe(input)

    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => {
      expect(renameWrapper.querySelector('.ui-as-chat-row__rename input')).toBeNull()
      expect(io.observed.has(renameWrapper)).toBe(true)
    })
    // Focus returned to the button also protects against off-screen unmount until blurred.
    expect(document.activeElement).toBe(view.rowButton('S51'))
    io.trigger(renameWrapper, false)
    expect(view.isFullRow('S51')).toBe(true)
    act(() => view.rowButton('S51')!.blur())
    io.trigger(renameWrapper, false)
    expect(view.isPlaceholderRow('S51')).toBe(true)

    // 3. Active sidebar drag prevents off-screen unmount.
    const dragWrapper = bringNear('S52')
    act(() => {
      setSidebarReorderState({ groupKey: SITE, rowId: 'S52', draggableId: 'drag-S52' }, null)
    })
    expect(io.observed.has(dragWrapper)).toBe(false)
    io.trigger(dragWrapper, false)
    expect(view.isFullRow('S52')).toBe(true)

    act(() => clearSidebarReorderState())
    expect(io.observed.has(dragWrapper)).toBe(true)
    io.trigger(dragWrapper, false)
    expect(view.isPlaceholderRow('S52')).toBe(true)
  })
})
