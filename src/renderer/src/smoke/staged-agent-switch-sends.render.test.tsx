// Regression tests for #12509 (non-composer user-message triggers honoring staged agent switches
// and provider handoffs via `sessions.switchAgent`) and #12510 (composer surfacing explicit
// `unsendable` reason and matching placeholder when a pending switch is staged mid-turn).

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { OWNER, type CommentThread } from '@shared/artifact-comments'
import type { AgentId, SessionProviderView, SessionView } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { sendThreads } from '@renderer/features/artifacts/comment-send'
import { sendToSession } from '@renderer/features/artifacts/send-targets'
import { sendFileSelectionNote } from '@renderer/features/files/file-note-send'
import { sendInboxNote } from '@renderer/features/inbox/send-note'
import { Composer } from '@renderer/features/session/composer/composer'
import { clearDraft, writeDraft } from '@renderer/features/session/composer/drafts'
import { CutTurnEnd } from '@renderer/features/session/entries/cut-turn'
import { UpdateResumeBlockedNotice } from '@renderer/features/session/entries/update-resume-notice'
import { sendFromCard } from '@renderer/features/session/reply-cards/send'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  dropStagedSwitch,
  setPendingSwitch,
  setProviderSwitch,
  useAgentSwitchStore,
} from '@renderer/stores/agent-switch'
import { useAgentsStore } from '@renderer/stores/agents'
import { useReplyCardsStore } from '@renderer/stores/reply-cards'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'switch-session'
const CLAUDE = 'claude-code' as AgentId
const CODEX = 'codex' as AgentId
const DEEPSEEK: SessionProviderView = { providerId: 'deepseek', protocol: 'responses', model: 'v4' }

document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation())
MotionGlobalConfig.skipAnimations = true

let calls: { method: string; params: unknown }[] = []
let requestOverride: ((method: string, params: unknown) => Promise<unknown> | undefined) | null =
  null

function seedSession(changes: Partial<SessionView> = {}, byId: Record<string, unknown> = {}): void {
  const order = Object.keys(byId)
  useThreadsStore.setState(
    () =>
      ({
        replicas: {
          [SESSION]: {
            state: {
              order,
              byId,
              session: {
                id: SESSION,
                agentId: CLAUDE,
                projectPath: '/Users/me/code/app',
                status: 'ready',
                origin: 'user',
                parentId: null,
                title: 'Switch test',
                commands: [],
                config: [],
                queue: [],
                ...changes,
              },
            },
          },
        },
      }) as never,
  )
}

beforeEach(() => {
  document.documentElement.dataset.reduceMotion = 'always'
  applyLanguage('en')
  calls = []
  requestOverride = null
  const api = window.kettu as unknown as Record<string, unknown>
  const request = (method: string, params: unknown): Promise<unknown> => {
    calls.push({ method, params })
    const custom = requestOverride?.(method, params)
    if (custom !== undefined) return custom
    if (method === 'sessions.runningWork') return Promise.resolve({ sessions: [] })
    if (method === 'sessions.queue') return Promise.resolve({ itemId: null })
    if (method === 'sessions.prompt' || method === 'sessions.switchAgent') {
      return Promise.resolve({})
    }
    return new Promise(() => {})
  }
  api.agents = new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, key) => (key === 'request' ? request : () => () => {}),
  })
  seedStores()
  useAgentsStore.setState((s) => ({
    ...s,
    loaded: true,
    order: [CLAUDE, CODEX],
    byId: {
      ...s.byId,
      [CLAUDE]: {
        ...(s.byId[CLAUDE] ?? {}),
        id: CLAUDE,
        harnessId: 'claude-code',
        harnessName: 'Claude Code',
        name: 'Claude Code',
        state: 'ready',
        disabled: false,
        capabilities: {},
      } as never,
      [CODEX]: {
        ...(s.byId[CODEX] ?? {}),
        id: CODEX,
        harnessId: 'codex',
        harnessName: 'Codex',
        name: 'Codex',
        state: 'ready',
        disabled: false,
        capabilities: {},
      } as never,
    },
  }))
  seedSession()
  useReplyCardsStore.setState({ byKey: {} })
})

afterEach(() => {
  cleanup()
  dropStagedSwitch(SESSION)
  clearDraft(SESSION)
  useReplyCardsStore.setState({ byKey: {} })
})

describe('#12509 user-message triggers honor staged agent switches and provider handoffs', () => {
  it('routes reply-card sendFromCard through sessions.switchAgent and clears pending switch', async () => {
    setPendingSwitch(SESSION, {
      agentId: CODEX,
      values: { model: 'gpt-5.4' },
      summarize: true,
      role: { ref: 'reviewer', title: 'Reviewer' },
    })

    sendFromCard(SESSION, 'card-1', 'Option A', 'Option A')
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'sessions.switchAgent')).toBe(true),
    )

    expect(calls.filter((c) => c.method === 'sessions.prompt')).toHaveLength(0)
    expect(calls.find((c) => c.method === 'sessions.switchAgent')?.params).toMatchObject({
      sessionId: SESSION,
      agentId: CODEX,
      options: { model: 'gpt-5.4' },
      summarize: true,
      role: 'reviewer',
      content: [{ type: 'text', text: 'Option A' }],
    })
    expect(useAgentSwitchStore.getState().pending[SESSION]).toBeUndefined()
  })

  it('keeps staged switch intact when sessions.switchAgent fails and uses sessions.prompt when none is staged', async () => {
    setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: false })
    requestOverride = (method) =>
      method === 'sessions.switchAgent' ? Promise.reject(new Error('Agent busy')) : undefined

    sendFromCard(SESSION, 'card-fail', 'Option B', 'Option B')
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'sessions.switchAgent')).toBe(true),
    )
    await settle()
    expect(useAgentSwitchStore.getState().pending[SESSION]?.agentId).toBe(CODEX)

    // Without a staged switch, sendFromCard continues calling sessions.prompt.
    dropStagedSwitch(SESSION)
    requestOverride = null
    sendFromCard(SESSION, 'card-plain', 'Plain answer', 'Plain answer')
    await waitFor(() => expect(calls.some((call) => call.method === 'sessions.prompt')).toBe(true))
  })

  function stageProvider() {
    seedSession({ agentId: CODEX, provider: DEEPSEEK })
    setProviderSwitch(SESSION, {
      target: { kind: 'official' },
      targetProviderName: 'ChatGPT',
      targetModel: 'gpt-5.4',
      targetModelValue: 'gpt-5.4',
      targetModelOptionId: 'model',
      mode: 'handoff',
      reason: 'official-boundary',
      previousTarget: {
        kind: 'provider',
        providerId: DEEPSEEK.providerId,
        protocol: 'responses',
        model: DEEPSEEK.model,
      },
      previousModelValue: DEEPSEEK.model,
    })
  }

  it('routes reply-card sendFromCard through sessions.switchAgent for staged provider handoff', async () => {
    stageProvider()
    sendFromCard(SESSION, 'card-handoff', 'Proceed', 'Proceed')
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'sessions.switchAgent')).toBe(true),
    )
    expect(calls.find((c) => c.method === 'sessions.switchAgent')?.params).toMatchObject({
      sessionId: SESSION,
      agentId: CODEX,
      provider: null,
      options: { model: 'gpt-5.4' },
      content: [{ type: 'text', text: 'Proceed' }],
    })
    expect(useAgentSwitchStore.getState().providers[SESSION]).toBeUndefined()
  })

  describe.each([2000, 7000])('after a %i ms turn', (duration) => {
    it.each(['agent', 'role', 'provider', 'queue', 'late'])(
      'delivers one comment snapshot without leaving an unbound batch (%s)',
      async (route) => {
        vi.useFakeTimers()
        onTestFinished(() => {
          vi.useRealTimers()
        })
        const stageAgent = () =>
          setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: false })
        if (route === 'provider') stageProvider()
        if (route === 'agent') stageAgent()
        if (route === 'role') {
          setPendingSwitch(SESSION, {
            agentId: CLAUDE,
            values: {},
            summarize: false,
            role: { ref: 'reviewer', title: 'Reviewer' },
          })
        }
        const artifact = {
          id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
          title: 'Spec',
          version: 1,
          project: '/Users/me/code/app',
        }
        const thread: CommentThread = {
          id: 'thr_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
          anchor: {
            version: 1,
            path: 'index.html',
            page: null,
            offset: 12,
            tag: 'p',
            text: 'Heading',
            missing: false,
          },
          comments: [
            {
              n: 0,
              body: 'Please revise',
              author: { person: OWNER, session: null },
              createdAt: 100,
              sentAt: null,
            },
          ],
          resolvedAt: null,
          sentAt: null,
          sentTo: null,
        }
        requestOverride = (method, params) => {
          if (method === 'artifacts.startCommentBatch') {
            if (route === 'late') stageAgent()
            return Promise.resolve({ id: (params as { batchId: string }).batchId })
          }
          if (method === 'artifacts.markSent') return Promise.resolve()
          if (method === 'sessions.switchAgent' || method === 'sessions.queue') {
            return new Promise((resolve) => setTimeout(() => resolve({}), duration))
          }
          return undefined
        }
        const sent = sendThreads(artifact, [thread], SESSION)
        await vi.advanceTimersByTimeAsync(duration)
        await expect(sent).resolves.toBe('sent')
        const requests = (method: string) => calls.filter((c) => c.method === method)
        const queued = route === 'queue' || route === 'late'
        expect(requests('sessions.switchAgent')).toHaveLength(queued ? 0 : 1)
        expect(requests('sessions.queue')).toHaveLength(queued ? 1 : 0)
        const starts = requests('artifacts.startCommentBatch')
        if (queued) {
          expect(starts).toHaveLength(1)
          const { batchId } = starts[0]!.params as { batchId: string }
          expect(requests('sessions.queue')[0]!.params).toMatchObject({
            commentBatch: { batchId, artifactId: artifact.id },
          })
          expect(requests('artifacts.markSent')).toHaveLength(0)
          if (route === 'late') expect(useAgentSwitchStore.getState().pending[SESSION]).toBeTruthy()
        } else {
          expect(starts).toHaveLength(0)
          expect(requests('artifacts.markSent')).toMatchObject([
            {
              params: {
                sessionId: SESSION,
                sentComments: [{ threadId: thread.id, comments: [{ n: 0, createdAt: 100 }] }],
              },
            },
          ])
        }
      },
    )
  })

  it('routes CutTurnEnd Resume and UpdateResumeBlockedNotice Resume through sessions.switchAgent', async () => {
    seedSession(
      { status: 'ready' },
      {
        'u-1': { id: 'u-1', kind: 'user', content: [{ type: 'text', text: 'hi' }], at: 1 },
        'cut-1': { id: 'cut-1', kind: 'notice', level: 'error', title: 'Cut short', at: 2 },
      },
    )
    setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: false })

    const view = render(
      <CutTurnEnd sessionId={SESSION} entryId="cut-1" title="Agent exited before finishing" />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'sessions.switchAgent')).toBe(true),
    )
    expect(calls.filter((c) => c.method === 'sessions.queue')).toHaveLength(0)
    expect(useAgentSwitchStore.getState().pending[SESSION]).toBeUndefined()
    view.unmount()

    // UpdateResumeBlockedNotice also honors a staged switch.
    calls = []
    setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: true })
    render(
      <UpdateResumeBlockedNotice
        sessionId={SESSION}
        entryId="cut-1"
        title="Could not resume automatically"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'sessions.switchAgent')).toBe(true),
    )
    expect(calls.find((c) => c.method === 'sessions.switchAgent')?.params).toMatchObject({
      agentId: CODEX,
      summarize: true,
    })
    expect(useAgentSwitchStore.getState().pending[SESSION]).toBeUndefined()
  })

  it('routes sendInboxNote, sendFileSelectionNote, and sendToSession through sessions.switchAgent when staged', async () => {
    setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: false })
    await sendInboxNote(SESSION, 'From inbox')
    expect(calls.map((c) => c.method)).toEqual(['sessions.switchAgent'])
    expect(useAgentSwitchStore.getState().pending[SESSION]).toBeUndefined()

    calls = []
    setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: false })
    const fileRes = await sendFileSelectionNote({
      sessionId: SESSION,
      path: 'src/app.ts',
      passage: { lines: [1, 3], text: 'const x = 1' },
      note: 'Check this',
    })
    expect(fileRes.outcome).toBe('sent')
    expect(calls.map((c) => c.method)).toEqual(['sessions.switchAgent'])
    expect(useAgentSwitchStore.getState().pending[SESSION]).toBeUndefined()

    calls = []
    setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: false })
    const artRes = await sendToSession('/Users/me/code/app', SESSION, 'Review artifact')
    expect(artRes).toBe('sent')
    expect(calls.map((c) => c.method)).toEqual(['sessions.switchAgent'])
    expect(useAgentSwitchStore.getState().pending[SESSION]).toBeUndefined()
  })
})

describe('#12510 composer surfaces explicit wait reason and placeholder when pending switch meets running turn', () => {
  it('shows matching placeholder and explicit error on Enter while running, then clears and sends once idle', async () => {
    seedSession({ status: 'running' })
    setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: false })
    clearDraft(SESSION)

    const emptyView = render(
      <TooltipProvider>
        <Composer
          sessionId={SESSION}
          agentName="Claude Code"
          trayAgentId={CLAUDE}
          trayHostId={null}
        />
      </TooltipProvider>,
    )
    await settle()

    // While empty during a running turn with a staged switch, placeholder shows the wait reason
    // instead of falsely claiming the user can queue a message.
    expect(emptyView.container.textContent).not.toContain('Queue a message')
    expect(emptyView.container.textContent).toContain('Codex can take over after this turn ends')
    emptyView.unmount()

    // Now populate a draft message and verify Send is disabled and Enter surfaces the reason.
    writeDraft(SESSION, 'Continue with Codex')
    const { container } = render(
      <TooltipProvider>
        <Composer
          sessionId={SESSION}
          agentName="Claude Code"
          trayAgentId={CLAUDE}
          trayHostId={null}
        />
      </TooltipProvider>,
    )
    await settle()
    const textbox = container.querySelector<HTMLElement>('[role="textbox"]')!
    const sendBtn = container.querySelector<HTMLButtonElement>('[data-kettu-slot="composer-send"]')
    expect(sendBtn?.disabled).toBe(true)

    // Pressing Enter must NOT fail silently — it displays the explicit unsendable reason.
    await act(async () => {
      fireEvent.keyDown(textbox, { key: 'Enter' })
    })
    expect(
      calls.filter((c) => c.method === 'sessions.queue' || c.method === 'sessions.switchAgent'),
    ).toHaveLength(0)
    expect(screen.getByRole('alert').textContent).toContain(
      'Codex can take over after this turn ends',
    )

    // Once the running turn finishes, the refused alert clears and Enter executes the handover.
    act(() => seedSession({ status: 'ready' }))
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()

    await act(async () => {
      fireEvent.keyDown(textbox, { key: 'Enter' })
    })
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'sessions.switchAgent')).toBe(true),
    )
  })

  it('clears the pending-switch block immediately when the user undoes the staged switch mid-turn', async () => {
    seedSession({ status: 'running' })
    setPendingSwitch(SESSION, { agentId: CODEX, values: {}, summarize: false })
    writeDraft(SESSION, 'Stay on Claude')

    const { container } = render(
      <TooltipProvider>
        <Composer
          sessionId={SESSION}
          agentName="Claude Code"
          trayAgentId={CLAUDE}
          trayHostId={null}
        />
      </TooltipProvider>,
    )
    await settle()

    const textbox = container.querySelector<HTMLElement>('[role="textbox"]')!
    await act(async () => {
      fireEvent.keyDown(textbox, { key: 'Enter' })
    })
    expect(screen.getByRole('alert').textContent).toContain(
      'Codex can take over after this turn ends',
    )

    act(() => setPendingSwitch(SESSION, null))
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
