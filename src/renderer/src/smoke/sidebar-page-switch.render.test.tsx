import { act, cleanup, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { memo, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ProjectGroup, SidebarList } from '@renderer/features/sidebar/app-sidebar'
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
})

afterEach(() => {
  cleanup()
  clearSidebarReorderState()
  useViewStore.setState(initialView, true)
  rowCounts.reset()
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

      const fullCount = () => container.querySelectorAll('[data-kettu-slot="session-row"]').length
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
})
