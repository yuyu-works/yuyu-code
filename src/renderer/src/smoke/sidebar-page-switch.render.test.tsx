import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { memo, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ProjectGroup, SidebarList } from '@renderer/features/sidebar/app-sidebar'
import { NO_SECTION_DRAG } from '@renderer/features/sidebar/group-drag'
import { GroupSection } from '@renderer/features/sidebar/group-section'
import { HostHeading } from '@renderer/features/sidebar/host-groups'
import { useOpenWorkMark } from '@renderer/features/sidebar/open-work-mark'
import { PinnedSection } from '@renderer/features/sidebar/pinned-section'
import { setSidebarTabStopKey } from '@renderer/features/sidebar/tab-stop-store'
import {
  clearSidebarReorderState,
  useSidebarReorderStore,
} from '@renderer/features/split/sidebar-reorder'
import { applyLanguage } from '@renderer/lib/i18n'
import { useHostsStore } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

const rowCounts = vi.hoisted(() => ({
  total: 0,
  ids: [] as string[],
  reset() {
    this.total = 0
    this.ids.length = 0
  },
}))

const foldCounts = vi.hoisted(() => ({
  total: 0,
  reset() {
    this.total = 0
  },
}))

const hostHeadingCounts = vi.hoisted(() => ({
  total: 0,
  reset() {
    this.total = 0
  },
}))

vi.mock('@renderer/features/sidebar/session-row', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/features/sidebar/session-row')>()
  const inner = (actual.SessionRow as unknown as { type: typeof actual.SessionRow }).type
  const CountedSessionRow = memo(function CountedSessionRow(
    props: ComponentProps<typeof actual.SessionRow>,
  ) {
    rowCounts.total++
    rowCounts.ids.push(props.node.summary.id)
    return (inner as (p: ComponentProps<typeof actual.SessionRow>) => ReturnType<typeof inner>)(
      props,
    )
  })
  return { ...actual, SessionRow: CountedSessionRow }
})

vi.mock('@renderer/features/sidebar/sidebar-fold', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/features/sidebar/sidebar-fold')>()
  return {
    ...actual,
    SidebarFold(props: ComponentProps<typeof actual.SidebarFold>) {
      foldCounts.total++
      return actual.SidebarFold(props)
    },
  }
})

vi.mock('@renderer/features/sidebar/host-groups', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/features/sidebar/host-groups')>()
  const inner = (actual.HostHeading as unknown as { type: typeof actual.HostHeading }).type
  const CountedHostHeading = memo(function CountedHostHeading(
    props: ComponentProps<typeof actual.HostHeading>,
  ) {
    hostHeadingCounts.total++
    return (inner as (p: ComponentProps<typeof actual.HostHeading>) => ReturnType<typeof inner>)(
      props,
    )
  })
  return { ...actual, HostHeading: CountedHostHeading }
})

const SITE = '/Users/me/code/site'
MotionGlobalConfig.skipAnimations = true

let template: SessionSummary
const initialView = useViewStore.getState()
const running = { status: 'running', phase: 'working' } as const

const setSessions = (count: number, patch: Partial<SessionSummary> = {}) => {
  const byId: Record<string, SessionSummary> = {}
  for (let i = 0; i < count; i++) {
    const id = `S${i + 1}`
    byId[id] = {
      ...template,
      id,
      title: id,
      updatedAt: 10_000 - i,
      ...patch,
    }
  }
  useSessionsStore.setState({ byId })
}

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  await settle()
  useHostsStore.setState((s) => ({ status: s.status && { ...s.status, hosts: [] } }))
  useProjectsStore.setState((s) => ({
    projects: s.projects.filter((project) => project.path === SITE),
  }))
  const finished = useSessionsStore.getState().byId['finished']!
  template = { ...finished, attention: 'none', status: 'ready', projectPath: SITE }
  rowCounts.reset()
  foldCounts.reset()
  hostHeadingCounts.reset()
  useOpenWorkMark.setState({ groupKey: null, botId: null })
  setSidebarTabStopKey('')
})

afterEach(() => {
  cleanup()
  clearSidebarReorderState()
  useViewStore.setState(initialView, true)
  rowCounts.reset()
  foldCounts.reset()
  hostHeadingCounts.reset()
  useOpenWorkMark.setState({ groupKey: null, botId: null })
  setSidebarTabStopKey('')
})

describe('sidebar page switch row re-renders', () => {
  it('re-renders at most 4 rows when switching between session and overview', async () => {
    setSessions(15, running)
    act(() => {
      useViewStore.setState({
        main: { kind: 'session', sessionId: 'S1' } as never,
        activeSessionsFirst: false,
      })
    })
    const guard = mountGuard()
    render(
      <TooltipProvider>
        <SidebarList />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    guard.expectNoCrash('SidebarList page switch')

    rowCounts.reset()
    act(() => {
      useViewStore.setState({ main: { kind: 'overview' } as never })
    })
    await settle()
    expect(rowCounts.total).toBeLessThanOrEqual(4)
    expect(new Set(rowCounts.ids).size).toBeLessThanOrEqual(2)

    rowCounts.reset()
    act(() => {
      useViewStore.setState({ main: { kind: 'session', sessionId: 'S1' } as never })
    })
    await settle()
    expect(rowCounts.total).toBeLessThanOrEqual(4)
    expect(new Set(rowCounts.ids).size).toBeLessThanOrEqual(2)
    guard.restore()
  })

  it('does not wake mounted rows on an unrelated ProjectGroup re-render when idle, but keeps layout sync while sorting', async () => {
    setSessions(15, running)
    act(() => {
      useViewStore.setState({
        main: { kind: 'session', sessionId: 'S1' } as never,
        activeSessionsFirst: false,
      })
    })
    const project = {
      ...useProjectsStore.getState().projects[0]!,
      sessionSort: 'activity' as const,
    }
    const noop = () => {}
    const guard = mountGuard()
    const { rerender } = render(
      <TooltipProvider>
        <ProjectGroup
          project={project}
          hint="v1"
          shownBotIds={undefined}
          onImport={noop}
          onArchive={noop}
          onRemove={noop}
          onCreateGroup={noop}
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    guard.expectNoCrash('ProjectGroup idle rerender')

    // Idle parent re-render must not broadcast a fresh PresenceContext to every row.
    rowCounts.reset()
    rerender(
      <TooltipProvider>
        <ProjectGroup
          project={project}
          hint="v2"
          shownBotIds={undefined}
          onImport={noop}
          onArchive={noop}
          onRemove={noop}
          onCreateGroup={noop}
        />
      </TooltipProvider>,
    )
    await settle()
    expect(rowCounts.total).toBe(0)

    // While settling after a drag-reorder drop, AnimatePresence keeps presenceAffectsLayout on
    // so memoized neighbors commit together for motion layout projection.
    act(() => {
      useSidebarReorderStore.setState({ settlingGroupKey: SITE })
    })
    await settle()
    rowCounts.reset()
    rerender(
      <TooltipProvider>
        <ProjectGroup
          project={project}
          hint="v3"
          shownBotIds={undefined}
          onImport={noop}
          onArchive={noop}
          onRemove={noop}
          onCreateGroup={noop}
        />
      </TooltipProvider>,
    )
    await settle()
    expect(rowCounts.total).toBe(15)
    guard.restore()
  })

  it('keeps deferred placeholder rows intact on page switch and removes an archived placeholder at once', async () => {
    const origIO = globalThis.IntersectionObserver
    class IdleObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', IdleObserver)
    try {
      setSessions(105)
      act(() => {
        useViewStore.setState({
          main: { kind: 'session', sessionId: 'S1' } as never,
          allRowsShown: { [SITE]: true },
          activeSessionsFirst: false,
        })
      })
      const guard = mountGuard()
      const { container } = render(
        <TooltipProvider>
          <SidebarList />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      guard.expectNoCrash('Deferred placeholders')

      const fullCount = () =>
        container.querySelectorAll('[data-session-id] .ui-as-chat-row__logo').length
      const totalCount = () => container.querySelectorAll('[data-session-id]').length
      expect(totalCount()).toBe(105)
      expect(fullCount()).toBe(32)

      rowCounts.reset()
      act(() => {
        useViewStore.setState({ main: { kind: 'overview' } as never })
      })
      await settle()
      expect(rowCounts.total).toBeLessThanOrEqual(4)
      expect(fullCount()).toBe(32)
      expect(totalCount()).toBe(105)

      // Archiving a deferred placeholder row removes it immediately without leaving a gap.
      act(() => {
        useSessionsStore.setState((s) => ({
          byId: { ...s.byId, S80: { ...s.byId['S80']!, archivedAt: Date.now() } },
        }))
      })
      await settle()
      expect(container.querySelector('[data-session-id="S80"]')).toBeNull()
      expect(totalCount()).toBe(104)
      expect(fullCount()).toBe(32)
      guard.restore()
    } finally {
      vi.stubGlobal('IntersectionObserver', origIO)
    }
  })

  it('releases the shared row observer once all deferred rows unmount', async () => {
    const origIO = globalThis.IntersectionObserver
    const firstObserved: Element[] = []
    const secondObserved: Element[] = []
    let firstDisconnected = 0
    class FirstObserver {
      observe(el: Element) {
        firstObserved.push(el)
      }
      unobserve() {}
      disconnect() {
        firstDisconnected++
      }
    }
    class SecondObserver {
      observe(el: Element) {
        secondObserved.push(el)
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', FirstObserver)
    try {
      setSessions(105)
      act(() => {
        useViewStore.setState({
          main: { kind: 'session', sessionId: 'S1' } as never,
          allRowsShown: { [SITE]: true },
          activeSessionsFirst: false,
        })
      })
      const guard = mountGuard()
      const first = render(
        <TooltipProvider>
          <SidebarList />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      guard.expectNoCrash('Shared row observer first mount')
      expect(firstObserved.length).toBeGreaterThan(0)
      expect(firstDisconnected).toBe(0)

      first.unmount()
      await settle()
      expect(firstDisconnected).toBe(1)

      vi.stubGlobal('IntersectionObserver', SecondObserver)
      const second = render(
        <TooltipProvider>
          <SidebarList />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      guard.expectNoCrash('Shared row observer second mount')
      expect(secondObserved.length).toBe(firstObserved.length)

      second.unmount()
      await settle()
      guard.restore()
    } finally {
      vi.stubGlobal('IntersectionObserver', origIO)
    }
  })

  it('isolates group head focus subscriptions in ProjectGroup while preserving keyboard and aria-current', async () => {
    setSessions(15, running)
    act(() => {
      useViewStore.setState({
        main: { kind: 'session', sessionId: 'S1' } as never,
        activeSessionsFirst: false,
      })
    })
    const guard = mountGuard()
    const { container } = render(
      <TooltipProvider>
        <SidebarList />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    guard.expectNoCrash('ProjectGroup head focus')

    const header = () =>
      container.querySelector<HTMLButtonElement>(`[data-sidebar-group="${SITE}"]`)!
    const s1 = () => container.querySelector<HTMLButtonElement>('[data-session-id="S1"]')!
    expect(s1().tabIndex).toBe(0)
    expect(header().tabIndex).toBe(-1)

    foldCounts.reset()
    act(() => {
      useViewStore.setState({ main: { kind: 'overview' } as never })
    })
    await settle()
    expect(header().tabIndex).toBe(0)
    expect(s1().tabIndex).toBe(-1)
    expect(foldCounts.total).toBe(0)

    foldCounts.reset()
    act(() => {
      useViewStore.setState({ main: { kind: 'session', sessionId: 'S1' } as never })
    })
    await settle()
    expect(s1().tabIndex).toBe(0)
    expect(header().tabIndex).toBe(-1)
    expect(foldCounts.total).toBe(0)

    // ArrowLeft folds the project and marks the folded header with aria-current for an open bot work session.
    act(() => {
      useSessionsStore.setState((s) => ({
        byId: {
          ...s.byId,
          S1: {
            ...s.byId['S1']!,
            origin: 'bot_work' as const,
            bot: {
              botId: 'bot-1',
              role: 'work' as const,
              botName: 'Helper',
              visibility: 'project' as const,
            },
          },
        },
      }))
    })
    await settle()
    fireEvent.keyDown(header(), { key: 'ArrowLeft' })
    await settle()
    expect(header().getAttribute('aria-expanded')).toBe('false')
    expect(header().getAttribute('aria-current')).toBe('page')

    // Leaving the open work session clears aria-current without re-rendering the group body.
    foldCounts.reset()
    act(() => {
      useViewStore.setState({ main: { kind: 'overview' } as never })
    })
    await settle()
    expect(header().getAttribute('aria-current')).toBeNull()
    expect(foldCounts.total).toBe(0)

    // ArrowRight expands it again.
    fireEvent.keyDown(header(), { key: 'ArrowRight' })
    await settle()
    expect(header().getAttribute('aria-expanded')).toBe('true')
    guard.restore()
  })

  it('isolates group head focus subscriptions in GroupSection, PinnedSection, and HostHeading', async () => {
    const project = useProjectsStore.getState().projects[0]!
    setSessions(2)
    act(() => {
      useSessionsStore.setState((s) => ({
        byId: {
          ...s.byId,
          S1: { ...s.byId['S1']!, pinnedAt: 100, pinScope: 'sidebar' },
        },
      }))
    })

    const guard = mountGuard()
    const { container } = render(
      <TooltipProvider>
        <GroupSection
          group={{ id: 'g1', name: 'Tools' }}
          items={[{ path: SITE, name: 'site', groupId: 'g1' }]}
          collapseKey="pg:g1"
          open
          away={false}
          drag={NO_SECTION_DRAG}
          what={null}
          status={null}
          addItem={null}
          addButton={null}
          renameLabel="Rename group"
          emptyText={() => 'Empty'}
          onToggle={() => {}}
          onRename={() => {}}
          onDissolve={() => {}}
          onCreateGroup={() => {}}
          renderItem={(item) => <div key={item.path}>{item.name}</div>}
        />
        <PinnedSection
          hosts={[null]}
          away={[]}
          projects={[project]}
          allProjects={[project]}
          hasHostLayer={false}
          renderProject={() => null}
        />
        <HostHeading hostId={null} open onToggle={() => {}} menu={() => null} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    guard.expectNoCrash('Group headers focus isolation')

    const groupBtn = container.querySelector<HTMLButtonElement>('[data-sidebar-group="pg:g1"]')!
    const pinnedBtn = container.querySelector<HTMLButtonElement>('[data-sidebar-group="pinned"]')!
    const hostBtn = container.querySelector<HTMLButtonElement>(
      '[data-sidebar-group="host:this-computer"]',
    )!
    expect(groupBtn.tabIndex).toBe(-1)
    expect(pinnedBtn.tabIndex).toBe(-1)
    expect(hostBtn.tabIndex).toBe(-1)

    foldCounts.reset()
    act(() => setSidebarTabStopKey('group:pg:g1'))
    await settle()
    expect(groupBtn.tabIndex).toBe(0)
    expect(foldCounts.total).toBe(0)

    foldCounts.reset()
    act(() => useOpenWorkMark.setState({ groupKey: 'pg:g1', botId: null }))
    await settle()
    expect(groupBtn.getAttribute('aria-current')).toBe('page')
    expect(foldCounts.total).toBe(0)

    foldCounts.reset()
    act(() => setSidebarTabStopKey('group:pinned'))
    await settle()
    expect(pinnedBtn.tabIndex).toBe(0)
    expect(foldCounts.total).toBe(0)

    hostHeadingCounts.reset()
    act(() => setSidebarTabStopKey('group:host:this-computer'))
    await settle()
    expect(hostBtn.tabIndex).toBe(0)
    expect(hostHeadingCounts.total).toBe(0)

    guard.restore()
  })

  it('skips ProjectGroup re-renders when switching to tail rows already in sight or when all rows are shown', async () => {
    setSessions(15, running)
    act(() => {
      useViewStore.setState({
        main: { kind: 'session', sessionId: 'S1' } as never,
        activeSessionsFirst: false,
      })
    })
    const guard = mountGuard()
    const { container, unmount } = render(
      <TooltipProvider>
        <SidebarList />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    guard.expectNoCrash('Tail running switch')

    // Case A: tail row is running (already kept in sight by rowInSight).
    foldCounts.reset()
    rowCounts.reset()
    act(() => {
      useViewStore.setState({ main: { kind: 'session', sessionId: 'S11' } as never })
    })
    await settle()
    expect(foldCounts.total).toBe(0)
    expect(rowCounts.total).toBeLessThanOrEqual(4)
    expect(container.querySelector('[data-session-id="S11"]')).not.toBeNull()
    unmount()

    // Case B: idle list with allRowsShown enabled.
    setSessions(15)
    act(() => {
      useViewStore.setState({
        main: { kind: 'session', sessionId: 'S1' } as never,
        allRowsShown: { [SITE]: true },
        activeSessionsFirst: false,
      })
    })
    const rendered = render(
      <TooltipProvider>
        <SidebarList />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    foldCounts.reset()
    rowCounts.reset()
    act(() => {
      useViewStore.setState({ main: { kind: 'session', sessionId: 'S11' } as never })
    })
    await settle()
    expect(foldCounts.total).toBe(0)
    expect(rowCounts.total).toBeLessThanOrEqual(4)

    // Case C: manual "Show less" collapses the active tail row, and switching to another folded
    // tail row reveals it again (collapsedOverShownId preserved).
    const more = () => rendered.container.querySelector<HTMLElement>('.kettu-side-more')!
    fireEvent.click(more())
    await settle()
    expect(rendered.container.querySelector('[data-session-id="S11"]')).toBeNull()

    act(() => {
      useViewStore.setState({ main: { kind: 'session', sessionId: 'S10' } as never })
    })
    await settle()
    expect(rendered.container.querySelector('[data-session-id="S10"]')).not.toBeNull()
    guard.restore()
  })

  it('defers syncStuck layout reads to ResizeObserver when showing all rows', async () => {
    const origRO = globalThis.ResizeObserver
    const callbacks: ResizeObserverCallback[] = []
    class DeferredRO {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
        callbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      trigger() {
        this.cb([], this as unknown as ResizeObserver)
      }
    }
    vi.stubGlobal('ResizeObserver', DeferredRO)
    try {
      setSessions(10)
      act(() => {
        useViewStore.setState({
          main: { kind: 'session', sessionId: 'S1' } as never,
          activeSessionsFirst: false,
        })
      })
      const guard = mountGuard()
      const { container } = render(
        <TooltipProvider>
          <div className="ui-as-side__nav">
            <SidebarList />
          </div>
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      guard.expectNoCrash('Deferred syncStuck')

      const folderRow = container.querySelector<HTMLDivElement>(`[data-project-row="${SITE}"]`)!
      const rectSpy = vi.spyOn(folderRow, 'getBoundingClientRect').mockReturnValue({
        top: 40,
        bottom: 70,
        left: 0,
        right: 200,
        width: 200,
        height: 30,
        x: 0,
        y: 40,
        toJSON: () => ({}),
      })
      const parentSpy = vi
        .spyOn(folderRow.parentElement!, 'getBoundingClientRect')
        .mockReturnValue({
          top: 0,
          bottom: 400,
          left: 0,
          right: 200,
          width: 200,
          height: 400,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        })
      callbacks.length = 0
      rectSpy.mockClear()

      const more = container.querySelector<HTMLElement>('.kettu-side-more')!
      fireEvent.click(more)
      await settle()

      // Must not read layout synchronously right after mounting all rows.
      expect(rectSpy).not.toHaveBeenCalled()
      expect(callbacks.length).toBeGreaterThan(0)

      // Once ResizeObserver fires after layout (before paint), data-stuck is applied.
      for (const cb of callbacks) cb([], {} as ResizeObserver)
      expect(folderRow.hasAttribute('data-stuck')).toBe(true)
      rectSpy.mockRestore()
      parentSpy.mockRestore()
      guard.restore()
    } finally {
      vi.stubGlobal('ResizeObserver', origRO)
    }
  })
})
