import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGrantAsk, BotRequest } from '@shared/bots'
import type { ToolEntry } from '@shared/thread'
import type { CircuitBreakerKind, TaskView } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import BotSettings from '@renderer/features/bots/bot-settings'
import {
  HomeBatchDetail,
  HomeBlockingEntryBody,
  NativeBotDeliveryDetail,
} from '@renderer/features/overview/home-blocking-detail'
import { entryToInboxItem } from '@renderer/features/overview/inbox-model'
import { SyncDialogsHost } from '@renderer/features/settings/sync-dialogs'
import { NeedCards } from '@renderer/features/tasks/needs'
import * as rpc from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useBotsStore } from '@renderer/stores/bots'
import { useConfigSyncStore, useSyncDialogStore } from '@renderer/stores/config-sync'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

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
  it('wraps HomeBlockingEntryBody extraContent diffs and Always allow buttons inside ProtectedSurface', async () => {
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
    const summary = {
      ...useSessionsStore.getState().byId[SESSION]!,
      id: SESSION,
      projectPath: PROJECT,
      permissionCount: 1,
      status: 'awaiting_permission' as const,
    }
    const item = entryToInboxItem(entry, summary, Date.now())!
    const { container } = render(
      <TooltipProvider>
        <HomeBlockingEntryBody
          item={item}
          header={<h2>Edit</h2>}
          replyRef={createRef()}
          onMarkActed={() => {}}
          onLater={() => {}}
        />
      </TooltipProvider>,
    )
    await settle()

    expect(container.querySelector('.k-ov-extra-content')).toBeNull()
    expect(container.querySelector('.k-ov-inline-extra')).toBeNull()
    expect(queryInProtected('.k-ov-extra-content').length).toBe(1)
    expect(queryInProtected('.k-ov-inline-extra button').length).toBe(1)
  })

  it('wraps HomeBlockingEntryBody plan body and mode choices inside ProtectedSurface', async () => {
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
    const summary = {
      ...useSessionsStore.getState().byId[SESSION]!,
      id: SESSION,
      projectPath: PROJECT,
      permissionCount: 1,
      status: 'awaiting_permission' as const,
    }
    const item = entryToInboxItem(entry, summary, Date.now())!
    const { container } = render(
      <TooltipProvider>
        <HomeBlockingEntryBody
          item={item}
          header={<h2>Plan</h2>}
          replyRef={createRef()}
          onMarkActed={() => {}}
          onLater={() => {}}
        />
      </TooltipProvider>,
    )
    await settle()

    expect(container.querySelector('.k-ov-plan-body')).toBeNull()
    expect(container.querySelector('.k-ov-plan-modes')).toBeNull()
    expect(queryInProtected('.k-ov-plan-body').length).toBe(1)
    expect(queryInProtected('.k-ov-plan-modes').length).toBe(1)
  })

  it('wraps NativeBotDeliveryDetail and HomeBatchDetail inside ProtectedSurface', async () => {
    const req: BotRequest = {
      id: 'del-1',
      botId: BOT_ID,
      title: 'Ship patch',
      status: 'delivered',
      createdAt: 1,
      updatedAt: 2,
      startedAt: 1,
      endedAt: 2,
      archivedAt: null,
      projectPath: PROJECT,
      projectName: 'app',
      agentId: 'codex',
      targetHostId: null,
      sessionId: SESSION,
      branch: 'feat/demo',
      delivery: {
        summary: 'Ready to merge patch',
        base: 'main',
        files: 2,
        added: 10,
        removed: 3,
        checks: [],
        steps: [{ kind: 'merge', state: 'pending' }],
        rule: 'Merge to main',
        reportedAt: 2,
      },
    } as unknown as BotRequest
    const deliveryView = render(
      <TooltipProvider>
        <NativeBotDeliveryDetail
          request={req}
          header={<h2>Delivery</h2>}
          replyRef={createRef()}
          onLater={() => {}}
          onActed={() => {}}
        />
      </TooltipProvider>,
    )
    await settle()
    expect(deliveryView.container.querySelector('[data-ov-primary]')).toBeNull()
    expect(queryInProtected('[data-ov-primary]').length).toBe(1)
    expect(protectedText()).toContain('Ready to merge patch')
    deliveryView.unmount()

    const summary = {
      ...useSessionsStore.getState().byId[SESSION]!,
      id: SESSION,
      projectPath: PROJECT,
      permissionCount: 1,
      status: 'awaiting_permission' as const,
    }
    const readEntry: ToolEntry = {
      kind: 'tool',
      id: 'read-1',
      title: 'Read a.ts',
      toolKind: 'read',
      status: 'pending',
      locations: [{ path: `${PROJECT}/src/a.ts` }],
      content: [],
      permission: {
        requestId: 'req-r1',
        risk: 'safe',
        options: [
          { id: 'once', name: 'Allow once', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    } as ToolEntry
    const item = entryToInboxItem(readEntry, summary, Date.now())!
    const batchView = render(
      <TooltipProvider>
        <HomeBatchDetail
          picked={[item]}
          allBlocking={[item]}
          busy={false}
          error={null}
          onRemove={() => {}}
          onClear={() => {}}
          onRespond={() => {}}
        />
      </TooltipProvider>,
    )
    await settle()
    expect(batchView.container.querySelector('.k-ov-batch-list')).toBeNull()
    expect(queryInProtected('.k-ov-batch-list').length).toBe(1)
    expect(queryInProtected('[data-ov-primary]').length).toBe(1)
  })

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
