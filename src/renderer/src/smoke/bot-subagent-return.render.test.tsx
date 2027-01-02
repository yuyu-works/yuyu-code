import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotTopBar } from '@renderer/features/bots/bot-workbench'
import { openBotChat, openSessionHome } from '@renderer/features/bots/open-bot-chat'
import { openInboxRequest, useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { openKnownSession } from '@renderer/features/marketplace/published-model'
import { openReminded } from '@renderer/features/reminders/model'
import { WorkflowTabs } from '@renderer/features/tasks/workflow-tabs'
import { revealSubagent } from '@renderer/features/session/reveal-subagent'
import { ParentLink, SessionHeader } from '@renderer/features/session/session-header'
import { SubagentBar } from '@renderer/features/session/subagent-bar'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { openOverview, openSession, useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

const BOT_VIEW = { kind: 'bot', botId: 'release-bot' }

let guard: ReturnType<typeof mountGuard>

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  // The session store takes a whole list a moment later.
  await settle()
  const { byId } = useSessionsStore.getState()
  const child = (id: string, parentId: string): SessionSummary => ({
    ...byId['subagent']!,
    id,
    parentId,
  })
  useSessionsStore.setState({
    byId: {
      ...byId,
      'bot-child': child('bot-child', 'bot-main'),
      'bot-grandchild': child('bot-grandchild', 'bot-child'),
    },
  })
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  guard.restore()
})

const summary = (id: string): SessionSummary => useSessionsStore.getState().byId[id]!

async function show(view: ReactNode): Promise<HTMLElement> {
  const { container } = render(<TooltipProvider>{view}</TooltipProvider>, guard.rootOptions)
  await settle()
  return container
}

/** Shows a session as the main view, opened from another page. */
async function openFrom(sessionId: string): Promise<void> {
  act(() => openOverview())
  act(() => openSession(sessionId, summary(sessionId).projectPath))
  await settle()
}

/** Runs `go` and lists each main view shown on the way. */
async function viewsDuring(go: () => void): Promise<unknown[]> {
  const views: unknown[] = []
  const stop = useViewStore.subscribe((state, before) => {
    if (state.main !== before.main) views.push(state.main)
  })
  act(go)
  await settle()
  stop()
  return views
}

async function viewsAfter(from: string, go: () => void): Promise<unknown[]> {
  await openFrom(from)
  return viewsDuring(go)
}

/** Picks the family's root in the header's sub-session menu. */
async function pickRoot(from: string): Promise<unknown[]> {
  await openFrom(from)
  const container = await show(<SessionHeader summary={summary(from)} session={undefined} />)
  fireEvent.click(container.querySelector('[data-testid="session-family-trigger"]')!)
  await settle()
  return viewsDuring(() => fireEvent.click(document.querySelector('.ks-family__row')!))
}

describe('Going back from a sub-agent', () => {
  it('opens a left-behind chat itself only after its own Bot list arrives', async () => {
    const botId = 'kettu-host:studio:release-bot'
    const id = 'kettu-host:studio:chat'
    const chat = { ...summary('bot-main'), id, bot: { ...summary('bot-main').bot!, botId } }
    useSessionsStore.setState((s) => ({ byId: { ...s.byId, [id]: chat } }))
    useBotsStore.setState({ loadedHosts: { '': true } })
    expect(await viewsAfter('running', () => openSessionHome(chat))).toEqual([
      { kind: 'bot', botId },
    ])
    useBotsStore.setState({ loadedHosts: { '': true, studio: true } })
    const expected = [{ kind: 'session', sessionId: id }]
    expect(await viewsAfter('running', () => openSessionHome(chat))).toEqual(expected)
    expect(await viewsAfter('running', () => openBotChat(botId, id))).toEqual(expected)
  })

  it('keeps the work breadcrumb name but disables a missing Bot after its list loads', async () => {
    const botId = 'kettu-host:studio:release-bot'
    const work: SessionSummary = {
      ...summary('running'),
      origin: 'bot_work',
      bot: { role: 'work', botId, botName: 'Ops' },
    }
    useBotsStore.setState({ loadedHosts: { '': true } })
    const header = await show(<SessionHeader summary={work} session={undefined} />)
    const crumb = () => header.querySelector<HTMLButtonElement>('button.ks-crumb')!
    expect(crumb().disabled).toBe(false)
    act(() => useBotsStore.setState({ loadedHosts: { '': true, studio: true } }))
    expect(crumb().textContent).toContain('Ops')
    expect(crumb().disabled).toBe(true)
  })

  it('returns to the workbench from the header menu', async () => {
    expect(await pickRoot('bot-child')).toEqual([BOT_VIEW])
    cleanup()
    expect(await pickRoot('bot-grandchild')).toEqual([BOT_VIEW])
    cleanup()
    expect(await pickRoot('subagent')).toEqual([{ kind: 'session', sessionId: 'running' }])
  })

  it('returns to the workbench from the parent link and the bottom bar', async () => {
    const back = async (parent: string, child: string): Promise<unknown[][]> => {
      const link = await show(<ParentLink parent={summary(parent)} />)
      const fromLink = await viewsAfter(child, () => fireEvent.click(link.querySelector('button')!))
      cleanup()
      const bar = await show(<SubagentBar summary={summary(child)} session={undefined} />)
      const fromBar = await viewsAfter(child, () => fireEvent.click(bar.querySelector('button')!))
      cleanup()
      return [fromLink, fromBar]
    }
    expect(await back('bot-main', 'bot-child')).toEqual([[BOT_VIEW], [BOT_VIEW]])
    const running = { kind: 'session', sessionId: 'running' }
    expect(await back('running', 'subagent')).toEqual([[running], [running]])
  })

  it('returns to the workbench when a block is revealed or the parent opens', async () => {
    const running = { kind: 'session', sessionId: 'running' }
    expect(await viewsAfter('bot-child', () => revealSubagent('bot-main', 'bot-child'))).toEqual([
      BOT_VIEW,
    ])
    expect(await viewsAfter('subagent', () => revealSubagent('running', 'subagent'))).toEqual([
      running,
    ])
    expect(await viewsAfter('bot-child', () => openSessionHome(summary('bot-main')))).toEqual([
      BOT_VIEW,
    ])
    // An archived chat has no place in the workbench.
    const archived = { ...summary('bot-main'), archivedAt: 1 }
    expect(await viewsAfter('bot-child', () => openSessionHome(archived))).toEqual([
      { kind: 'session', sessionId: 'bot-main' },
    ])
  })
})

describe('Bot top bar', () => {
  it('has the sub-session menu only while the chat has sub-sessions', async () => {
    const bot = useBotsStore.getState().byId['release-bot']!
    const bar = await show(<BotTopBar bot={bot} chatSessionId="bot-main" />)
    const trigger = () => bar.querySelector('[data-testid="session-family-trigger"]')
    expect(trigger()).not.toBeNull()
    act(() => {
      const byId = { ...useSessionsStore.getState().byId }
      delete byId['bot-child']
      delete byId['bot-grandchild']
      useSessionsStore.setState({ byId })
    })
    await settle()
    expect(trigger()).toBeNull()
    guard.expectNoCrash('Bot top bar')
  })
})

describe('Remote workflow step header', () => {
  it('shows the workflow crumb and recognized round badge without summary.task', async () => {
    const hostId = 'a'.repeat(32)
    const remoteStepId = `kettu-host:${hostId}:remote-step-r2`
    const unknownRoundStepId = `kettu-host:${hostId}:remote-step-plain`
    const base = summary('running')
    const remoteStep: SessionSummary = {
      ...base,
      id: remoteStepId,
      title: 'Run tests on build host',
      projectPath: `kettu-host:${hostId}:/repo`,
      task: undefined,
    }
    const plainStep: SessionSummary = {
      ...remoteStep,
      id: unknownRoundStepId,
    }
    useSessionsStore.setState((st) => ({
      byId: { ...st.byId, [remoteStepId]: remoteStep, [unknownRoundStepId]: plainStep },
    }))
    useTasksStore.setState((st) => ({
      summaries: {
        ...st.summaries,
        'wf-remote': {
          id: 'wf-remote',
          projectPath: '/repo',
          title: 'Cross-host release',
          workflowId: 'wf-1',
          workflowName: 'Release',
          status: 'done',
          end: null,
          steps: [
            {
              id: 'build',
              name: 'Build',
              state: 'done',
              rounds: 2,
              agentId: 'codex',
              hostId,
              sessionId: remoteStepId,
              roundSessions: [
                {
                  roundId: 'r1',
                  n: 1,
                  sessionId: `kettu-host:${hostId}:remote-step-r1`,
                  agentId: 'codex',
                  hostId,
                },
                {
                  roundId: 'r2',
                  n: 2,
                  sessionId: remoteStepId,
                  agentId: 'codex',
                  hostId,
                },
              ],
              startedAt: 1000,
              endedAt: 2000,
            },
            {
              id: 'verify',
              name: 'Verify',
              state: 'done',
              rounds: 2,
              agentId: 'codex',
              hostId,
              sessionId: unknownRoundStepId,
              startedAt: 2000,
              endedAt: 3000,
            },
          ],
          at: 2,
          needsYou: false,
          needKinds: [],
          error: false,
          running: false,
          branch: null,
          worktreePath: null,
          agents: ['codex'],
          pinnedAt: null,
          archivedAt: null,
          unread: false,
          createdAt: 900,
          updatedAt: 3000,
          endedAt: 3000,
          from: null,
        },
      },
    }))

    const header = await show(<SessionHeader summary={remoteStep} session={undefined} />)
    expect(header.querySelector('button.ks-crumb')?.textContent).toContain('Cross-host release')
    expect(header.querySelector('.ks-round-badge')?.textContent).toContain('R2')
    cleanup()

    const plainHeader = await show(<SessionHeader summary={plainStep} session={undefined} />)
    expect(plainHeader.querySelector('button.ks-crumb')?.textContent).toContain(
      'Cross-host release',
    )
    expect(plainHeader.querySelector('.ks-round-badge')).toBeNull()
    guard.expectNoCrash('Remote workflow step header')
  })
})

describe('Opening a bot_main session routes directly to the Bot workbench', () => {
  it('avoids flashing a plain session view from reminders, inbox enlarge, workflow tabs, and marketplace links', async () => {
    const botMain = summary('bot-main')
    expect(await viewsAfter('running', () => openReminded(botMain.id, 'rem-1'))).toEqual([BOT_VIEW])
    expect(
      await viewsAfter('running', () => openInboxRequest(botMain.id, 'entry-1', true)),
    ).toEqual([BOT_VIEW])
    useInboxUiStore.getState().closeDecisionCompare()
    expect(await viewsAfter('running', () => openKnownSession(botMain.id))).toEqual([BOT_VIEW])

    const task = {
      id: 'task-from-bot',
      projectPath: botMain.projectPath,
      title: 'Bot workflow',
      workflowId: 'wf-1',
      workflowName: 'Bot workflow',
      status: 'running' as const,
      end: null,
      steps: [
        {
          id: 's1',
          name: 'Step 1',
          state: 'running' as const,
          rounds: 1,
          agentId: 'codex' as const,
          sessionId: 'step-1',
          startedAt: 1000,
          endedAt: null,
        },
      ],
      at: 1,
      needsYou: false,
      needKinds: [],
      error: false,
      running: true,
      branch: null,
      worktreePath: null,
      agents: ['codex' as const],
      pinnedAt: null,
      archivedAt: null,
      unread: false,
      createdAt: 1000,
      updatedAt: 1000,
      endedAt: null,
      from: { sessionId: botMain.id },
    }
    const tabs = await show(
      <WorkflowTabs task={task} source={{ kind: 'here', session: botMain }} selected="workflow" />,
    )
    const sourceTab = tabs.querySelectorAll('[role="tab"]')[0]!
    expect(await viewsAfter('running', () => fireEvent.click(sourceTab))).toEqual([BOT_VIEW])
    guard.expectNoCrash('Bot main home routing')
  })
})
