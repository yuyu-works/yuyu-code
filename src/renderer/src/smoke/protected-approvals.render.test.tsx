import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGrantAsk } from '@shared/bots'
import type { BotDeliveryEntry as Delivery, ToolEntry } from '@shared/thread'
import type { CircuitBreakerKind, TaskView } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import BotSettings from '@renderer/features/bots/bot-settings'
import { RequestCardBody } from '@renderer/features/inbox/request-card'
import { entryToInboxItem } from '@renderer/features/inbox/requests-model'
import { clearCardDraft, readCardDraft } from '@renderer/features/session/composer/drafts'
import { BotDeliveryEntry } from '@renderer/features/session/entries/bot-delivery-entry'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { PlanCard } from '@renderer/features/session/entries/plan-card'
import { SyncDialogsHost } from '@renderer/features/settings/sync-dialogs'
import { NeedCards } from '@renderer/features/tasks/needs'
import * as rpc from '@renderer/lib/host'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useBotsStore } from '@renderer/stores/bots'
import { useConfigSyncStore, useSyncDialogStore } from '@renderer/stores/config-sync'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/features/session/entries/use-diff-stats', () => ({
  useDiffStats: () => {},
  cachedStats: () => null,
}))

const SESSION = 'waiting'
const PROJECT = '/Users/me/code/app'
const BOT_ID = 'release-bot'

function protectedText(): string {
  return getProtectedOverlayRoots()
    .map((root) => root.textContent ?? '')
    .join('\n')
}

function queryInProtected<T extends Element>(selector: string): T[] {
  const out: T[] = []
  for (const root of getProtectedOverlayRoots()) {
    out.push(...root.querySelectorAll<T>(selector))
  }
  return out
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  const { settings } = useSettingsStore.getState()
  useSettingsStore.setState({
    settings: { ...settings, appearance: { ...settings.appearance, trustInKettuLook: true } },
  })
  await settle()
})

afterEach(() => {
  cleanup()
  useThreadsStore.setState({ replicas: {} })
  useSyncDialogStore.getState().close()
})

describe('Approval surfaces stay isolated inside ProtectedSurface', () => {
  function mountEntry(entry: ToolEntry | Delivery) {
    const session = useSessionsStore.getState().byId[SESSION]!
    useThreadsStore.setState({
      replicas: {
        [SESSION]: {
          status: 'ready',
          state: { order: [entry.id], byId: { [entry.id]: entry }, session },
        },
      } as never,
    })
    return session
  }

  function renderInline(entry: ToolEntry) {
    const item = entryToInboxItem(entry, mountEntry(entry), Date.now())!
    return render(
      <TooltipProvider>
        <RequestCardBody
          item={item}
          ts={i18n.getFixedT('en', 'session')}
          onAnswered={() => {}}
          onEnlargeDecision={() => {}}
          onClose={() => {}}
        />
      </TooltipProvider>,
    )
  }

  it('protects the Bot delivery summary and merge controls in the session', async () => {
    const entry: Delivery = {
      id: 'delivery-1',
      kind: 'bot_delivery',
      after: null,
      botId: BOT_ID,
      requestId: 'del-1',
      title: 'Ship patch',
      projectName: 'app',
      projectPath: PROJECT,
      targetHostId: null,
      branch: 'feat/demo',
      sessionId: 'work-session',
      delivery: {
        summary: 'Ready to merge patch',
        base: 'main',
        files: 2,
        added: 10,
        removed: 3,
        checks: [],
        checksMs: null,
        steps: [],
        rule: null,
        reportedAt: 2,
      },
    }
    mountEntry(entry)
    const { container } = render(
      <TooltipProvider>
        <BotDeliveryEntry sessionId={SESSION} entryId={entry.id} />
      </TooltipProvider>,
    )
    await settle()
    expect(container.textContent).not.toContain(entry.delivery.summary)
    expect(container.querySelector('.ks-botcard')).toBeNull()
    expect(protectedText()).toContain(entry.delivery.summary)
    expect(
      queryInProtected('.ks-botcard[data-attn] button').some((el) =>
        el.textContent?.includes('Merge'),
      ),
    ).toBe(true)
  })

  it('keeps the inline permission details and grant inside ProtectedSurface', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'run-prot',
      title: 'Run command',
      toolKind: 'execute',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: 'echo protected',
      permission: {
        requestId: 'req-run',
        risk: 'safe',
        options: [
          { id: 'once', name: 'Allow once', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    } as ToolEntry
    const { container } = renderInline(entry)
    await settle()

    expect(container.textContent).not.toContain('echo protected')
    expect(container.textContent).not.toContain('Allow once')
    expect(protectedText()).toContain('echo protected')
    expect(protectedText()).toContain('Allow once')
  })

  it('protects the full session diff and grant controls', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'perm-prot',
      title: 'Edit file',
      toolKind: 'edit',
      status: 'pending',
      locations: [{ path: `${PROJECT}/src/a.ts` }],
      content: [
        { type: 'diff', path: `${PROJECT}/src/a.ts`, oldText: 'oldLine', newText: 'newLine' },
      ],
      permission: {
        requestId: 'req-prot',
        risk: 'safe',
        options: [
          { id: 'once', name: 'Allow once', kind: 'allow_once' },
          { id: 'always', name: 'Always allow', kind: 'allow_always' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    } as ToolEntry
    const { container } = render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef()}
          sessionId={SESSION}
          entry={entry}
          projectPath={PROJECT}
          agentName="Agent"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()
    expect(container.querySelector('.ui-prc')).toBeNull()
    expect(queryInProtected('.ui-prc__btn--primary')).toHaveLength(1)
    expect(protectedText()).toContain('a.ts')
  })

  function renderPlan(inOverview = false) {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'plan-prot',
      title: 'Approve plan',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-plan',
        plan: { markdown: '# Ship Plan\n\nDeploy safely', previous: null },
        options: [
          { id: 'exit-plan-auto', name: 'Auto mode', kind: 'allow_once', preferred: true },
          { id: 'exit-plan-default', name: 'Ask each step', kind: 'allow_once' },
          { id: 'keep', name: 'Request changes', kind: 'reject_once', note: true },
        ],
      },
      permissionResult: null,
    } as ToolEntry
    if (inOverview) return renderInline(entry)
    return render(
      <TooltipProvider>
        <PlanCard ref={createRef()} sessionId={SESSION} entry={entry} agentName="Agent" />
      </TooltipProvider>,
    )
  }

  it('protects the plan body and mode choices in the full session', async () => {
    const inline = renderPlan(true)
    await settle()
    expect(inline.container.textContent).toContain('Open session')
    expect(inline.container.textContent).not.toContain('Deploy safely')
    expect(inline.container.textContent).not.toContain('Auto mode')
    expect(protectedText()).not.toContain('Allow once')
    inline.unmount()
    const { container } = renderPlan()
    await settle()

    expect(container.querySelector('.ks-plan')).toBeNull()
    expect(queryInProtected('.ks-plan')).toHaveLength(1)
    expect(queryInProtected('.ks-plan button').length).toBeGreaterThanOrEqual(2)
    expect(protectedText()).toContain('Deploy safely')
  })

  it('keeps the submitted plan read-only across a remount until the receipt', async () => {
    const { agents } = window.kettu
    const receipt = Promise.withResolvers<void>()
    const request = (method: string) =>
      method === 'permissions.respond' ? receipt.promise : new Promise(() => {})
    Object.assign(window.kettu, { agents: { request } })
    try {
      const { unmount } = renderPlan()
      await settle()
      const note = () => queryInProtected<HTMLInputElement>('.ks-plan__note')[0]!
      const mode = () => queryInProtected<HTMLButtonElement>('.ks-plan [role="radio"]')[1]!
      fireEvent.change(note(), { target: { value: 'First revision' } })
      fireEvent.keyDown(note(), { key: 'Enter' })
      unmount()
      renderPlan()
      await settle()
      expect(note().value).toBe('First revision')
      expect(note().readOnly).toBe(true)
      expect(mode().disabled).toBe(true)
      receipt.reject(new Error('Try again'))
      await settle()
      expect(note().readOnly).toBe(false)
      expect(mode().disabled).toBe(false)
      expect(note().value).toBe('First revision')
    } finally {
      receipt.resolve()
      clearCardDraft(SESSION, 'req-plan')
      Object.assign(window.kettu, { agents })
    }
  })

  it.each(['feedback', 'approval'])(
    'locks plan edits during %s and restores them after failure',
    async (action) => {
      const { agents } = window.kettu
      const first = Promise.withResolvers<void>()
      const retry = Promise.withResolvers<void>()
      const answers: unknown[] = []
      const request = (method: string, params: unknown) => {
        if (method !== 'permissions.respond') return new Promise(() => {})
        answers.push(params)
        return answers.length === 1 ? first.promise : retry.promise
      }
      Object.assign(window.kettu, { agents: { request } })
      try {
        const { unmount } = renderPlan()
        await settle()
        const note = () => queryInProtected<HTMLInputElement>('.ks-plan__note')[0]!
        const mode = () => queryInProtected<HTMLButtonElement>('.ks-plan [role="radio"]')[1]!
        const submit = () => {
          if (action === 'feedback') fireEvent.keyDown(note(), { key: 'Enter' })
          else fireEvent.click(queryInProtected('.ks-plan .ui-apc__approve')[0]!)
        }
        const target = { sessionId: SESSION, requestId: 'req-plan' }
        const answer = (text: string, modeId: string) =>
          action === 'feedback'
            ? { ...target, optionId: 'keep', note: text }
            : { ...target, optionId: modeId }

        fireEvent.change(note(), { target: { value: 'First revision' } })
        submit()
        expect(answers).toEqual([answer('First revision', 'exit-plan-auto')])
        expect(note().readOnly || note().disabled).toBe(true)
        expect(mode().disabled).toBe(true)
        fireEvent.click(mode())
        expect(mode().getAttribute('aria-checked')).toBe('false')

        first.reject(new Error('Try again'))
        await settle()
        expect(note().value).toBe('First revision')
        expect(note().readOnly || note().disabled).toBe(false)
        expect(mode().disabled).toBe(false)
        fireEvent.click(mode())
        fireEvent.change(note(), { target: { value: 'Second revision' } })
        submit()
        expect(answers).toEqual([
          answer('First revision', 'exit-plan-auto'),
          answer('Second revision', 'exit-plan-default'),
        ])
        expect(note().readOnly || note().disabled).toBe(true)
        expect(mode().disabled).toBe(true)
        unmount()
        retry.resolve()
        await settle()
        expect(readCardDraft(SESSION, 'req-plan')).toBeNull()
      } finally {
        Object.assign(window.kettu, { agents })
      }
    },
  )

  it('wraps non-Review task need cards (MergeCard, CircuitBreakerCard, PersonCard) inside ProtectedSurface', async () => {
    const view = {
      id: 'task-1',
      projectPath: PROJECT,
      title: 'Release',
      status: 'running',
      workflow: {
        id: 'wf-1',
        name: 'Release',
        steps: [
          {
            id: 's-person',
            name: 'Approve deploy',
            by: 'person',
            prompt: 'Confirm release target',
            outcomes: [{ name: 'continue', label: 'Continue' }],
            input: { required: false },
          },
          { id: 's-merge', name: 'Merge', by: 'agent', prompt: '', outcomes: [] },
        ],
      },
      rounds: [{ id: 'r-person', stepId: 's-person', n: 1, state: 'waiting' }],
      needs: [
        { kind: 'person', stepId: 's-person', roundId: 'r-person' },
        { kind: 'end_merge', stepId: 's-merge', conflicts: ['src/a.ts'] },
        {
          kind: 'circuit_breaker',
          reason: 'max_rounds',
          rounds: 10,
          limit: 10,
          elapsedMs: 1000,
          maxRounds: 10,
          maxDurationMinutes: null,
        },
      ],
    } as unknown as TaskView

    const { container } = render(
      <TooltipProvider>
        <NeedCards view={view} />
      </TooltipProvider>,
    )
    await settle()

    expect(container.querySelector('button')).toBeNull()
    expect(queryInProtected('button').length).toBeGreaterThanOrEqual(4)
    expect(protectedText()).toContain('src/a.ts')
  })

  it('keeps a cleared retry empty when the protected input is mounted again', async () => {
    const view = {
      id: 'retry-card',
      projectPath: PROJECT,
      status: 'running',
      workflow: {
        steps: [
          {
            id: 'brief',
            name: 'Brief',
            mode: 'input',
            by: 'you',
            prompt: 'Review instructions',
            input: { required: false, allowAttachments: true },
            outcomes: [{ name: 'Continue' }],
          },
        ],
      },
      rounds: [
        {
          id: 'retry',
          stepId: 'brief',
          n: 2,
          state: 'person',
          userInput: {
            text: 'Review this draft',
            attachments: [{ kind: 'file', name: 'brief.md', path: '/durable/brief.md' }],
          },
        },
      ],
      needs: [{ kind: 'person', stepId: 'brief', roundId: 'retry' }],
    } as unknown as TaskView
    const mount = () =>
      render(
        <TooltipProvider>
          <NeedCards view={view} />
        </TooltipProvider>,
      )
    try {
      const first = mount()
      await settle()
      expect(first.container.querySelector('textarea')).toBeNull()
      const field = queryInProtected<HTMLTextAreaElement>('textarea')[0]!
      expect(field.value).toBe('Review this draft')
      expect(protectedText()).toContain('brief.md')
      fireEvent.change(field, { target: { value: '' } })
      fireEvent.click(queryInProtected('button[aria-label="Remove brief.md"]')[0]!)
      await settle()
      first.unmount()
      mount()
      await settle()
      expect(queryInProtected<HTMLTextAreaElement>('textarea')[0]!.value).toBe('')
      expect(protectedText()).not.toContain('brief.md')
    } finally {
      cleanup()
      useTasksStore.getState().clearNeedDraft(view.id, 'person:retry')
    }
  })

  describe('stopping a workflow paused at a limit', () => {
    const taskId = 'paused-workflow'

    beforeEach(() => {
      const { main } = useViewStore.getState()
      useViewStore.setState({ main: { kind: 'task', taskId } })
      return () => {
        vi.restoreAllMocks()
        useTasksStore.getState().removed(taskId)
        useViewStore.setState({ main })
      }
    })

    async function pausedCard(reason: CircuitBreakerKind, source: boolean) {
      const rounds = reason === 'max_rounds'
      const view = {
        id: taskId,
        projectPath: PROJECT,
        title: 'Release',
        status: 'running',
        from: source ? { sessionId: SESSION } : null,
        steps: [],
        agents: [],
        needs: [
          {
            kind: 'circuit_breaker',
            stepId: 'release',
            reason,
            rounds: 10,
            limit: rounds ? 10 : 30,
            elapsedMs: rounds ? 1000 : 30 * 60_000,
            maxRounds: rounds ? 10 : null,
            maxDurationMinutes: rounds ? null : 30,
          },
        ],
      } as unknown as TaskView
      render(
        <TooltipProvider>
          <NeedCards view={view} />
        </TooltipProvider>,
      )
      await settle()
      const stop = queryInProtected<HTMLButtonElement>('button').find((button) =>
        button.textContent?.startsWith('Stop workflow'),
      )
      expect(stop).toBeDefined()
      const cancelled: TaskView = { ...view, status: 'cancelled', needs: [] }
      return { stop: stop!, cancelled }
    }

    it.each([
      ['max_rounds', false],
      ['max_rounds', true],
      ['max_duration', false],
      ['max_duration', true],
    ] as const)('stops once on the first click at %s (source: %s)', async (reason, source) => {
      const { stop, cancelled } = await pausedCard(reason, source)
      const receipt = Promise.withResolvers<TaskView>()
      const send = vi.spyOn(rpc, 'host').mockReturnValue(receipt.promise)
      fireEvent.click(stop)
      expect(send).toHaveBeenCalledExactlyOnceWith('tasks.cancel', { taskId })
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
      expect(stop.disabled).toBe(true)
      fireEvent.click(stop)
      await act(async () => receipt.resolve(cancelled))
      expect(send).toHaveBeenCalledTimes(1)
      expect(useViewStore.getState().main).toEqual({ kind: 'task', taskId })
    })

    it('lets the user retry immediately when stopping fails', async () => {
      const { stop, cancelled } = await pausedCard('max_duration', true)
      const send = vi
        .spyOn(rpc, 'host')
        .mockRejectedValueOnce(new Error('Host unavailable'))
        .mockResolvedValueOnce(cancelled)
      await act(async () => fireEvent.click(stop))
      expect(send).toHaveBeenCalledExactlyOnceWith('tasks.cancel', { taskId })
      expect(protectedText()).toContain('Host unavailable')
      expect(stop.disabled).toBe(false)
      await act(async () => fireEvent.click(stop))
      expect(send).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenNthCalledWith(2, 'tasks.cancel', { taskId })
      expect(protectedText()).not.toContain('Host unavailable')
      expect(useViewStore.getState().main).toEqual({ kind: 'task', taskId })
    })
  })

  it('wraps PendingGrantAskRow in BotSettings inside ProtectedSurface', async () => {
    const ask: BotGrantAsk = {
      sessionId: SESSION,
      entryId: 'ask-prot',
      projectName: 'app',
      hostId: null,
      hostName: 'This Mac',
      level: 'write',
      expiresAt: Date.now() + 300_000,
    }
    useBotsStore.setState((s) => ({
      byId: { [BOT_ID]: { ...s.byId[BOT_ID]!, grantAsks: [ask] } },
    }))
    useThreadsStore.setState({
      replicas: {
        [SESSION]: {
          status: 'ready',
          error: null,
          older: null,
          loadingOlder: false,
          olderFailure: null,
          gap: null,
          plan: null,
          state: {
            order: ['ask-prot'],
            byId: {
              'ask-prot': {
                kind: 'bot_target_access',
                id: 'ask-prot',
                botId: BOT_ID,
                botName: 'Release Bot',
                botHandle: 'release-bot',
                hostId: null,
                hostName: 'This Mac',
                platform: 'darwin',
                online: true,
                alreadyAuthorizedHost: false,
                requestedProjectPath: PROJECT,
                requestedProjectName: 'app',
                availableProjects: [],
                existingProjects: [],
                reason: 'Need access',
                expiresAt: ask.expiresAt,
                outcome: null,
                after: null,
              },
            },
            session: {
              id: SESSION,
              agentId: 'codex',
              projectPath: PROJECT,
              status: 'awaiting_permission',
              origin: 'user',
              parentId: null,
              title: 'Chat',
              commands: [],
              config: [],
              queue: [],
              turnStartedAt: 1,
            },
          },
        },
      } as never,
    })

    const { container } = render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="projects" />
      </TooltipProvider>,
    )
    await settle()

    expect(container.querySelector('.kbs-ask-acts')).toBeNull()
    expect(queryInProtected('.kbs-ask-acts button').length).toBe(3)
  })

  it('wraps SyncConflictSnapshotDialog and its snapshot restore confirmation in protected overlays', async () => {
    useConfigSyncStore.setState({
      state: {
        conflicts: [
          {
            id: 'mode',
            domain: 'settings',
            itemId: 'startModes',
            entry: ['codex'],
            detectedAt: Date.now(),
            localUpdatedAt: Date.now(),
            remoteUpdatedAt: Date.now(),
            localDeviceName: 'Here',
            remoteDeviceName: 'There',
            localPreview: 'read-only',
            remotePreview: '',
          },
        ],
        snapshots: [
          {
            id: 'snap-1',
            createdAt: Date.now(),
            reason: 'before_sync',
            domains: ['settings'],
            itemCount: 3,
            sizeBytes: 1024,
          },
        ],
        maxSnapshots: 10,
      } as never,
      busy: null,
    })
    useSyncDialogStore.getState().openConflict()

    render(
      <TooltipProvider>
        <SyncDialogsHost />
      </TooltipProvider>,
    )
    await settle()

    const choices = queryInProtected('.ks-diff-col')
    expect(choices[0]?.textContent).toContain('read-only')
    expect(choices[1]?.textContent).toContain('Follow the agent')
    const restoreBtn = queryInProtected<HTMLButtonElement>('.ks-snap-row button')[0]
    expect(restoreBtn).toBeTruthy()
    fireEvent.click(restoreBtn!)
    await settle()

    const overlays = [
      ...document.documentElement.querySelectorAll('[data-kettu-protected="overlay"]'),
    ]
    expect(overlays.length).toBeGreaterThanOrEqual(2)
    expect(protectedText()).toContain('Restore')
  })
})
