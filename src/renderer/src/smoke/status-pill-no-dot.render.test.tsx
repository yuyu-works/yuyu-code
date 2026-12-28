// Status badges use tinted pills instead of colored dots before status text.

import { readFileSync } from 'node:fs'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SYNC_OPTIONAL_DOMAINS, type ConfigSyncState } from '@shared/config-sync'
import type { TaskSummary } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { RecordingPill } from '@renderer/features/report/report-status'
import { RemoteDesktopSignalMark, SidebarRunningPill } from '@renderer/features/sidebar/nav-ends'
import { useReportStore } from '@renderer/stores/report'
import { RunMark } from '@renderer/features/routines/run-mark'
import { TurnStatus } from '@renderer/features/session/turn-status'
import { HostLine } from '@renderer/features/settings/hosts-section'
import { ProviderProblemLabel } from '@renderer/features/settings/providers/provider-problem'
import { ActiveUserForwardsRow } from '@renderer/features/settings/remote-data-section'
import { SyncMasterStatusRow } from '@renderer/features/settings/sync-section'
import { TaskState } from '@renderer/features/tasks/task-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { useConfigSyncStore } from '@renderer/stores/config-sync'
import { useRemoteDataServicesStore } from '@renderer/stores/remote-data-services'
import { useThreadsStore } from '@renderer/stores/threads'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

function baseSyncState(over: Partial<ConfigSyncState> = {}): ConfigSyncState {
  return {
    enabled: true,
    status: 'idle',
    plan: 'pro',
    cloudOff: false,
    keyInitialized: true,
    keyFingerprint: 'AA:BB',
    lastKeyVerifiedAt: 1,
    lastSyncAt: Date.now() - 10_000,
    vaultGeneration: 1,
    objectCount: 3,
    syncedDomainCount: 2,
    usedBytes: 1024,
    quotaBytes: 1024 * 1024,
    coreDomains: {
      settings: true,
      themes: true,
      skills: true,
      mcp: true,
      workflows: true,
      'commands-roles': true,
      plugins: true,
      memory: true,
      secrets: true,
      'hosts-network': true,
      'tasks-board': true,
      'client-prefs': true,
    },
    optionalDomains: { ...DEFAULT_SYNC_OPTIONAL_DOMAINS },
    backendId: 'cloud',
    availableBackends: [],
    relayPushEnabled: false,
    autoTrustPairedKeyHandoff: true,
    requireExecutableGate: false,
    pendingApprovals: [],
    conflicts: [],
    snapshots: [],
    maxSnapshots: 10,
    handoff: null,
    onlinePeers: [],
    managePlanUrl: '',
    error: null,
    ...over,
  }
}

afterEach(() => {
  cleanup()
  useReportStore.setState({ recording: null })
  useConfigSyncStore.setState({ state: null, busy: null })
  useRemoteDataServicesStore.setState({
    userForwards: null,
    inbox: null,
    loaded: false,
    busy: false,
    byScope: {},
  })
  useThreadsStore.setState({ replicas: {} })
})

describe('status labels use tinted pills without colored dots', () => {
  it('keeps the recording timer and the sidebar counts without leading dots', () => {
    const now = Date.now()
    useReportStore.setState({ recording: { startedAt: now, endsAt: now + 60_000 } })
    const { container } = render(
      <>
        <RecordingPill />
        <SidebarRunningPill count={2} label="Running" railDot />
        <RemoteDesktopSignalMark liveCount={1} pausedCount={2} agentCount={0} />
        <RemoteDesktopSignalMark liveCount={0} pausedCount={4} agentCount={0} />
      </>,
    )
    const recording = container.querySelector('[role="status"]')!
    expect(recording.textContent).toMatch(/0:\d{2}/)
    expect(recording.querySelector('.bg-danger-tint')).not.toBeNull()
    expect(container.querySelector('.kettu-nav-running')?.textContent).toBe('2')
    expect(container.querySelector('.kettu-nav-running__dot')).toBeNull()
    expect(container.querySelector('.kettu-nav-running__rail-dot')).not.toBeNull()
    const signals = Array.from(container.querySelectorAll('.k-rd-nav-signal'))
    expect(signals.map((el) => el.textContent)).toEqual(['3', '4'])
    for (const el of signals) expect(el.querySelector('[aria-hidden]')).toBeNull()
  })

  it('omits status-dot pseudo-elements from host, badge, plugin, and provider styles', () => {
    expect(read('../features/marketplace/market-parts.css')).not.toMatch(
      /\.mkt-status[^\n]*::(?:before|after)/,
    )
    expect(read('../features/marketplace/published.css')).not.toMatch(/\.k-pub-state[^\n]*::before/)
    expect(read('../features/marketplace/marketplace.css')).not.toMatch(
      /\.k-workflow-state[^\n]*::before/,
    )
    expect(read('../styles/affect/sidebar-computers.css')).not.toMatch(
      /\.kettu-host-(card__state|menu__act)[^\n]*::before/,
    )
    for (const file of [
      '../features/session/entries/session-started-entry.tsx',
      '../features/session/entries/remote-delegation-entry.tsx',
      '../features/session/composer/chip-preview.tsx',
      '../features/session/composer/mention-popover.tsx',
    ]) {
      expect(read(file), file).not.toMatch(
        /size-1\.5 rounded-full bg-(attention-dot|warning|success)/,
      )
    }

    const computersCss = read('../styles/affect/settings-computers.css')
    expect(computersCss).not.toMatch(/\.k-host-line(?:\[[^\]]+\])?::before/)

    const settingsCss = read('../styles/affect/settings.css')
    expect(settingsCss).not.toMatch(/\.ui-ss-badge\[data-tone=['"]ok['"]\]::before/)

    const pluginStateCss = read('../features/marketplace/plugin-state.css')
    expect(pluginStateCss).not.toMatch(/\.k-plug-state(?:\[[^\]]+\])?::before/)

    const providersCss = read('../features/settings/providers/providers.css')
    expect(providersCss).not.toMatch(/\.kmp-st(?:\[[^\]]+\])?\s+i\b/)

    const migrationCss = read('../features/migration/migration.css')
    expect(migrationCss).not.toMatch(/\.k-mig-pill(?:\[[^\]]+\])?::before/)

    const repliesCss = read('../styles/session/replies.css')
    expect(repliesCss).not.toContain('.ks-status__attn')

    const syncSection = read('../features/settings/sync-section.tsx')
    expect(syncSection).not.toContain('dotTone')
    expect(syncSection).not.toContain('status-dot')

    const remoteDataSection = read('../features/settings/remote-data-section.tsx')
    expect(remoteDataSection).not.toContain('status-dot')
    expect(remoteDataSection).not.toContain('ks-dot')

    const routineEntries = read('../features/bots/routine-entries.tsx')
    expect(routineEntries).not.toContain('k-rs__dot')
    expect(routineEntries).not.toContain('status-dot')

    const taskPage = read('../features/tasks/task-page.tsx')
    expect(taskPage).not.toContain('shadow-[0_0_0_3px_var(--attention-halo)]')

    const sshAccess = read('../features/session/entries/ssh-access-entry.tsx')
    expect(sshAccess).not.toContain('attention-dot')

    const sshExec = read('../features/session/entries/ssh-exec-entry.tsx')
    expect(sshExec).not.toContain('attention-dot')
  })

  it('renders HostLine and ProviderProblemLabel as tinted pills with no dot element', () => {
    applyLanguage('en')
    const online = render(
      <HostLine
        host={{
          connection: { state: 'online', address: { host: '192.168.1.5', port: 7000 } },
          lastOnlineAt: Date.now(),
        }}
      />,
    )
    const onlineBadge = online.container.querySelector('.ui-ss-badge')
    expect(onlineBadge).not.toBeNull()
    expect(onlineBadge?.getAttribute('data-tone')).toBe('ok')
    cleanup()

    const stopped = render(
      <HostLine
        host={{
          connection: { state: 'stopped', reason: 'removed' },
          lastOnlineAt: null,
        }}
      />,
    )
    const stoppedBadge = stopped.container.querySelector('.ui-ss-badge')
    expect(stoppedBadge).not.toBeNull()
    expect(stoppedBadge?.getAttribute('data-tone')).toBe('warn')
    cleanup()

    const problem = render(
      <ProviderProblemLabel problem={{ kind: 'keyInvalid', fix: 'changeKey' }} />,
    )
    const badge = problem.container.querySelector('.kmp-st')
    expect(badge).not.toBeNull()
    expect(badge?.querySelector('i')).toBeNull()
  })

  it('renders SyncMasterStatusRow with plain text when healthy and tinted pills when paused or errored', () => {
    applyLanguage('en')

    useConfigSyncStore.setState({ state: baseSyncState(), busy: null })
    const healthy = render(
      <TooltipProvider>
        <SyncMasterStatusRow />
      </TooltipProvider>,
    )
    expect(healthy.container.querySelector('[data-kettu-slot="status-dot"], .ks-dot')).toBeNull()
    expect(healthy.container.querySelector('.ks-meta-line--status .ui-ss-badge')).toBeNull()
    cleanup()

    useConfigSyncStore.setState({ state: baseSyncState({ enabled: false }), busy: null })
    const paused = render(
      <TooltipProvider>
        <SyncMasterStatusRow />
      </TooltipProvider>,
    )
    expect(paused.container.querySelector('[data-kettu-slot="status-dot"], .ks-dot')).toBeNull()
    const pausedPill = paused.container.querySelector('.ks-meta-line--status .ui-ss-badge')
    expect(pausedPill).not.toBeNull()
    expect(pausedPill?.classList.contains('ks-badge-warn')).toBe(true)
    cleanup()

    useConfigSyncStore.setState({
      state: baseSyncState({ status: 'error', error: 'Disk full' }),
      busy: null,
    })
    const errored = render(
      <TooltipProvider>
        <SyncMasterStatusRow />
      </TooltipProvider>,
    )
    expect(errored.container.querySelector('[data-kettu-slot="status-dot"], .ks-dot')).toBeNull()
    const errorPill = errored.container.querySelector('.ks-meta-line--status .ui-ss-badge')
    expect(errorPill).not.toBeNull()
    expect(errorPill?.classList.contains('ks-badge-danger')).toBe(true)
  })

  it('renders ActiveUserForwardsRow without status dots', () => {
    applyLanguage('en')
    const userForwards = {
      enabled: true,
      activeTunnels: [
        {
          id: 'tun-1',
          deviceId: 'dev-1',
          deviceName: 'MacBook',
          via: 'direct' as const,
          host: '127.0.0.1',
          port: 3000,
          openedAt: Date.now(),
        },
      ],
    }
    const inbox = {
      resolvedDir: '/tmp/inbox',
      defaultDir: '/tmp/inbox',
      isCustomDir: false,
      freeBytes: 1024 * 1024 * 1024,
      requireConfirm: true,
      minFreeBytes: 512 * 1024 * 1024,
      activeTransfers: 0,
      recent: [],
    }
    useRemoteDataServicesStore.setState({
      loaded: true,
      busy: false,
      userForwards,
      inbox,
      byScope: {
        local: {
          userForwards,
          inbox,
          ports: [],
          clientTunnels: [],
          clientTunnelsError: null,
          loaded: true,
          busy: false,
        },
      },
    })
    const view = render(<ActiveUserForwardsRow />)
    expect(view.container.querySelector('[data-kettu-slot="status-dot"], .ks-dot')).toBeNull()
    expect(view.container.textContent).toContain('MacBook')
    expect(view.container.textContent).toContain('127.0.0.1:3000')
  })

  it('renders RunMark waiting state as an icon instead of a status dot', () => {
    const view = render(<RunMark status="waiting" />)
    expect(view.container.querySelector('[data-kettu-slot="status-dot"], .k-rs__dot')).toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('renders TurnStatus approval waiting line and TaskState Needs you without status dots', () => {
    applyLanguage('zh-CN')
    useThreadsStore.setState({
      replicas: {
        s1: {
          status: 'ready',
          error: null,
          older: null,
          loadingOlder: false,
          olderFailure: null,
          gap: null,
          plan: null,
          clockOffset: 0,
          state: {
            order: ['t1'],
            byId: {
              t1: {
                kind: 'tool',
                id: 't1',
                callId: 'c1',
                toolKind: 'execute',
                title: 'bash',
                status: 'pending',
                content: [],
                locations: [],
                permission: {
                  requestId: 'r1',
                  options: [{ id: 'a', name: 'Allow', kind: 'allow_once' }],
                },
                permissionResult: null,
              },
            },
            session: {
              id: 's1',
              agentId: 'claude-code',
              projectPath: '/tmp/app',
              status: 'awaiting_permission',
              origin: 'user',
              parentId: null,
              title: 's1',
              commands: [],
              config: [],
              queue: [],
              turnStartedAt: Date.now() - 5_000,
            },
          },
        },
      } as never,
    })

    const turn = render(<TurnStatus sessionId="s1" afterSent={false} />)
    expect(
      turn.container.querySelector('.ks-status__attn, [data-kettu-slot="status-dot"]'),
    ).toBeNull()
    expect(turn.container.textContent).toContain('等待你的授权')
    cleanup()

    applyLanguage('en')
    const task: TaskSummary = {
      id: 'task-1',
      workflowId: 'wf-1',
      workflowName: 'Ship',
      projectPath: '/tmp/app',
      title: 'Ship',
      status: 'running',
      end: null,
      needsYou: true,
      error: false,
      running: true,
      at: 1,
      steps: [],
      agents: [],
      branch: null,
      worktreePath: null,
      pinnedAt: null,
      archivedAt: null,
      unread: false,
      createdAt: 1,
      updatedAt: 1,
    }
    const taskState = render(<TaskState task={task} />)
    expect(
      taskState.container.querySelector('.bg-attention-dot, [data-kettu-slot="status-dot"]'),
    ).toBeNull()
    expect(taskState.container.querySelector('[data-kettu-slot="badge"]')?.textContent).toBe(
      'Needs you',
    )
  })
})
