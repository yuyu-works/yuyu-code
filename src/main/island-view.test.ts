import samples from '@shared/yuyu/tool-name-samples.json'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, SessionSummary } from '@shared/agent-host'
import { pendingRequests } from '@shared/pending-requests'
import type { ReduceMotion } from '@shared/settings'
import type { BotWorkRequestEntry, PendingPermission, ToolEntry } from '@shared/thread'
import { setLocale } from './i18n'
import {
  COALESCE_MS,
  IslandBridge,
  STUCK_AFTER_MS,
  STUCK_SYNC_MARGIN_MS,
  type HelperProcess,
} from './island/bridge'
import {
  ISLAND_PROTOCOL,
  parseIslandLineResult,
  type ColorMode,
  type IslandToMain,
  type MainToIsland,
} from './island/protocol'
import {
  buildView,
  collapsedViewChanged,
  diffView,
  mayStillAnswer,
  nextCollapsedStuckSyncAt,
  type HostState,
} from './island/view'

// Anchor at local noon so offsets like `NOW - 30_000` and `NOW` stay on the same local calendar
// day in every timezone (e.g. `Date.UTC(2026, 11, 21, 5, 0, 0)` is local midnight in UTC-5).
const NOW = new Date(2026, 11, 21, 12, 0, 0).getTime()

function makeSession(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    agentId: 'antigravity',
    projectPath: '/Users/dev/work/kettu',
    scratch: false,
    title: `Session ${id}`,
    status: 'ready',
    attention: 'none',
    permissionCount: 0,
    createdAt: NOW - 300_000,
    updatedAt: NOW - 42_000,
    parentId: null,
    origin: 'user',
    routine: null,
    description: null,
    missing: false,
    branch: 'dev',
    pr: null,
    cache: null,
    model: 'gemini-4-neon',
    pinnedAt: null,
    archivedAt: null,
    acpSessionId: null,
    turnStartedAt: null,
    plan: null,
    activity: null,
    phase: null,
    ...overrides,
  }
}

function makeHost(
  sessions: SessionSummary[],
  options: { key?: string; host?: HostState['host'] } = {},
): HostState {
  return {
    key: options.key ?? 'local',
    host: options.host ?? null,
    sessions: new Map(sessions.map((s) => [s.id, s])),
    agents: new Map(),
    options: new Map(),
    requests: new Map(),
    tasks: new Map(),
    botNames: new Map(),
    botRequests: new Set(),
  }
}

afterEach(() => {
  vi.useRealTimers()
  setLocale('en')
})

describe('the name of the Bot whose work a session is', () => {
  const HOME = 'a'.repeat(32)
  const HOME_DEVICE = 'd'.repeat(32)
  const OTHER = 'b'.repeat(32)
  const work = (requestId = 'req-1') =>
    makeSession('work', {
      title: 'Fix login',
      status: 'running',
      origin: 'bot_work',
      bot: { botId: 'bot-1', role: 'work', requestId, homeHostId: HOME_DEVICE, botName: 'Old' },
    })
  const computer = (id: string, name: string, requests: string[] = []): HostState => ({
    ...makeHost([], { key: id, host: { id, name: id, offline: false } }),
    botNames: new Map([['bot-1', name]]),
    botRequests: new Set(requests),
  })
  const titleOf = (hosts: HostState[], hostOfDevice?: (id: string) => string | null) =>
    buildView(hosts, NOW, null, 'used', hostOfDevice).view.rows[0]?.title

  it('comes from the home a confirmed pairing names', () => {
    const hosts = [makeHost([work()]), computer(OTHER, 'Synced'), computer(HOME, 'New')]
    expect(titleOf(hosts, (id) => (id === HOME_DEVICE ? HOME : null))).toBe('New · Fix login')
  })

  it('comes from the home that keeps the request, here or on another computer', () => {
    const home = computer(HOME, 'New', ['req-1'])
    expect(titleOf([makeHost([work()]), computer(OTHER, 'Synced'), home])).toBe('New · Fix login')
    const here = { ...makeHost([]), botNames: home.botNames, botRequests: home.botRequests }
    const there = { ...computer(OTHER, 'Synced'), sessions: new Map([['work', work()]]) }
    expect(titleOf([here, there])).toBe('New · Fix login')
  })

  it('stays the one the work started with when no computer is known to be its home', () => {
    const here = { ...makeHost([work('req-gone')]), botNames: new Map([['bot-1', 'Local']]) }
    expect(titleOf([here, computer(OTHER, 'Synced')])).toBe('Old · Fix login')
  })
})

it('resolves an older forwarded request on the work host and rechecks the project', () => {
  const chat = makeSession('chat', { status: 'awaiting_permission', permissionCount: 1 })
  const entry: BotWorkRequestEntry = {
    kind: 'bot_work_request',
    id: 'edit',
    workSessionId: 'work',
    workSessionTitle: 'Edit',
    workHostId: 'remote',
    workHostName: 'Studio',
    workAgentId: 'codex',
    toolTitle: 'Edit',
    toolKind: 'edit',
    locations: [{ path: '/remote/app/a.ts' }],
    permission: {
      requestId: 'request',
      options: [{ id: 'once', name: 'Allow once', kind: 'allow_once' }],
    },
    permissionResult: null,
    after: null,
  }
  const requests = pendingRequests([entry])
  const owner = {
    ...makeHost([chat, makeSession('work', { projectPath: '/local/app' })]),
    requests: new Map([[chat.id, { requests, askedAt: {} }]]),
  }
  const remote = (projectPath: string) =>
    makeHost([makeSession('work', { projectPath })], {
      key: 'remote',
      host: { id: 'remote', name: 'Studio', offline: false },
    })
  const hosts = [owner, remote('/remote/app')]
  const built = buildView(hosts, NOW)
  const card = built.view.requests[0]!
  const sent = built.requests.get(card.key)!
  const id = card.options[0]!.id
  expect(card.lines.join(' ')).toContain('Studio · /remote/app')
  expect(sent.projectPath).toBe('/remote/app')
  expect(mayStillAnswer(sent, id, requests[0]!, undefined, hosts)).toBe(true)
  const moved = [owner, remote('/other/app')]
  expect(mayStillAnswer(sent, id, requests[0]!, undefined, moved)).toBe(false)
  expect(buildView([owner], NOW).view.requests[0]!.options).toEqual([])
})

describe('a request for access the island does not list', () => {
  it('is answered in the window, as is one a Bot passes on', () => {
    const permission: PendingPermission = {
      requestId: 'perm-1',
      options: [
        { id: 'allow', name: 'Allow once', kind: 'allow_once' },
        { id: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const command: ToolEntry = {
      kind: 'tool',
      id: 'command',
      title: 'Run pnpm test',
      toolKind: 'execute',
      status: 'pending',
      content: [],
      locations: [],
      rawInput: 'pnpm test',
      permission,
      permissionResult: null,
    }
    const content: ToolEntry['content'] = [
      {
        type: 'markdown',
        markdown: '- Network access',
        permissionLines: [{ key: 'codex.approval.network' }],
      },
    ]
    const passedOn: BotWorkRequestEntry = {
      kind: 'bot_work_request',
      id: 'passed-on',
      workSessionId: 'work',
      workSessionTitle: 'Fix login',
      workAgentId: 'codex',
      workHostId: null,
      workHostName: null,
      toolTitle: command.title,
      toolKind: command.toolKind,
      locations: [],
      rawInput: command.rawInput,
      permission,
      permissionResult: null,
      after: null,
    }
    const alone: PendingPermission = {
      requestId: 'perm-2',
      options: [
        { id: 'allow_permissions_turn', name: 'Allow for this turn', kind: 'allow_once' },
        { id: 'reject_permissions', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const asked = [
      command,
      { ...command, id: 'more-access', content },
      { ...command, id: 'access-alone', title: 'More permissions', toolKind: 'other', content },
      { ...passedOn, content },
      // An older host sends no list of the access.
      { ...command, id: 'unlisted', toolKind: 'other', permission: alone },
      { ...passedOn, id: 'passed-on-unlisted', toolKind: 'other', permission: alone },
    ] as const
    const session = makeSession('asks', { status: 'awaiting_permission', permissionCount: 6 })
    const requests = new Map([[session.id, { requests: pendingRequests(asked), askedAt: {} }]])
    const built = buildView([{ ...makeHost([session]), requests }], NOW)
    expect(built.view.requests.map((r) => [r.key.split('#')[1], r.kind, r.options.length])).toEqual(
      [
        ['command', 'permission', 2],
        ['more-access', 'kettu', 0],
        ['access-alone', 'kettu', 0],
        ['passed-on', 'kettu', 0],
        ['unlisted', 'kettu', 0],
        ['passed-on-unlisted', 'kettu', 0],
      ],
    )
    expect(built.view.requests[1]?.lines).toEqual(['pnpm test'])
  })
})

it('shows what another computer asks in the language of this one', () => {
  setLocale('zh-CN')
  const request = (title: string, more: Partial<ToolEntry>): ToolEntry => ({
    kind: 'tool',
    id: title,
    title,
    toolKind: 'other',
    status: 'pending',
    content: [],
    locations: [],
    permission: null,
    permissionResult: null,
    ...more,
  })
  const asked = [
    request('linear asks to continue', {
      titleTemplate: { key: 'codex.approval.elicitationTitle', params: { server: 'linear' } },
      permission: {
        requestId: 'perm-1',
        options: [{ id: 'allow', name: 'Continue', kind: 'allow_once' }],
      },
    }),
    request('Plan', {
      toolKind: 'switch_mode',
      permission: {
        requestId: 'perm-2',
        plan: { markdown: '1. Edit', previous: null },
        options: [
          {
            id: 'implement',
            name: 'Yes, implement this plan',
            nameTemplate: { key: 'codex.plan.implement' },
            kind: 'allow_once',
          },
          { id: 'later', name: 'Not now', kind: 'reject_once' },
        ],
      },
    }),
  ]
  const session = makeSession('asks', { status: 'awaiting_permission', permissionCount: 2 })
  const requests = new Map([[session.id, { requests: pendingRequests(asked), askedAt: {} }]])
  const { view } = buildView([{ ...makeHost([session]), requests }], NOW)
  expect(view.requests[0]?.lines).toEqual(['linear 请求继续'])
  expect(view.requests[1]?.options.map((option) => option.label)).toEqual([
    '是，执行这个计划',
    'Not now',
  ])
})

describe('Dynamic Island buildView for waiting_background sessions (#7220)', () => {
  it('counts a waiting_background session with 5 active sub-agents as running alongside a direct session', () => {
    const sessionA = makeSession('sess-a', {
      status: 'running',
      phase: 'execute',
      turnStartedAt: NOW - 60_000,
      updatedAt: NOW - 5_000,
    })
    const sessionB = makeSession('sess-b', {
      status: 'running',
      phase: 'waiting_background',
      turnStartedAt: null,
      stillRunning: { commands: 0, subagents: 5, reportsBack: true },
      updatedAt: NOW - 42_000,
    })
    const subagents = Array.from({ length: 5 }, (_, i) =>
      makeSession(`sub-${i + 1}`, {
        origin: 'subagent',
        parentId: 'sess-b',
        status: 'running',
        phase: 'working',
        updatedAt: NOW - 10_000 + i * 1_000,
      }),
    )

    setLocale('en')
    const enView = buildView([makeHost([sessionA, sessionB, ...subagents])], NOW).view
    expect(enView.summary.running).toBe(2)

    const rowB = enView.rows.find((row) => row.sessionId === 'sess-b')
    expect(rowB).toBeDefined()
    expect(rowB?.group).toBe('running')
    expect(rowB?.status).toBe('running')
    expect(rowB?.phase).toBe('think')
    expect(rowB?.line).toBe('Waiting on background tasks')
    expect(rowB?.since).toBe(NOW - 42_000)
    expect(rowB?.toolSince).toBeNull()
    expect(rowB?.subagents).toEqual({ running: 5, text: '5 sub-agents running' })

    // Verify zh-CN localized running line and subagent copy as well.
    setLocale('zh-CN')
    const zhView = buildView([makeHost([sessionA, sessionB, ...subagents])], NOW).view
    expect(zhView.summary.running).toBe(2)
    const zhRowB = zhView.rows.find((row) => row.sessionId === 'sess-b')
    expect(zhRowB?.group).toBe('running')
    expect(zhRowB?.status).toBe('running')
    expect(zhRowB?.line).toBe('等待后台任务')
    expect(zhRowB?.subagents?.running).toBe(5)
  })

  it('keeps a lone waiting_background session with active sub-agents visible as 1 running', () => {
    const parent = makeSession('lone-parent', {
      status: 'running',
      phase: 'waiting_background',
      updatedAt: NOW - 20_000,
    })
    const child = makeSession('lone-sub', {
      origin: 'subagent',
      parentId: 'lone-parent',
      status: 'running',
      phase: 'read',
      updatedAt: NOW - 5_000,
    })

    const view = buildView([makeHost([parent, child])], NOW).view
    expect(view.summary.running).toBe(1)
    const row = view.rows.find((r) => r.sessionId === 'lone-parent')
    expect(row?.group).toBe('running')
    expect(row?.status).toBe('running')
    expect(row?.subagents?.running).toBe(1)
  })

  it('keeps pure daemon, command, monitor, timer, and unnamed waiting_background sessions idle (#2873)', () => {
    const cases: SessionSummary[] = [
      makeSession('bg-daemon', {
        status: 'running',
        phase: 'waiting_background',
        stillRunning: null,
        updatedAt: NOW - 10_000,
      }),
      makeSession('bg-command', {
        status: 'running',
        phase: 'waiting_background',
        stillRunning: { commands: 1, subagents: 0, reportsBack: true },
        updatedAt: NOW - 11_000,
      }),
      makeSession('bg-monitor', {
        status: 'running',
        phase: 'waiting_background',
        stillRunning: { commands: 0, subagents: 0, monitors: 1, reportsBack: true },
        updatedAt: NOW - 12_000,
      }),
      makeSession('bg-timer', {
        status: 'running',
        phase: 'waiting_background',
        stillRunning: { commands: 0, subagents: 0, scheduled: 1, reportsBack: true },
        updatedAt: NOW - 13_000,
      }),
      makeSession('bg-unnamed', {
        status: 'running',
        phase: 'waiting_background',
        stillRunning: { commands: 0, subagents: 0, unnamed: true, reportsBack: true },
        updatedAt: NOW - 14_000,
      }),
    ]

    const view = buildView([makeHost(cases)], NOW).view
    expect(view.summary.running).toBe(0)
    for (const session of cases) {
      const row = view.rows.find((r) => r.sessionId === session.id)
      expect(row?.group).toBe('idle')
      expect(row?.status).toBe('idle')
      expect(row?.phase).toBeNull()
      expect(row?.subagents).toBeNull()
    }
  })

  it('transitions cleanly across diffView as sub-agents start, finish, and parent wakes up', () => {
    const parentIdle = makeSession('sess-bg', {
      status: 'running',
      phase: 'waiting_background',
      stillRunning: { commands: 1, subagents: 0, reportsBack: true },
      updatedAt: NOW - 30_000,
    })

    const v0 = buildView([makeHost([parentIdle])], NOW).view
    expect(v0.summary.running).toBe(0)
    expect(v0.rows[0]?.status).toBe('idle')

    // Sub-agent starts while parent remains in waiting_background.
    const parentWithSub = {
      ...parentIdle,
      stillRunning: { commands: 1, subagents: 1, reportsBack: true },
    }
    const childRunning = makeSession('sub-1', {
      origin: 'subagent',
      parentId: 'sess-bg',
      status: 'running',
      phase: 'execute',
    })
    const v1 = buildView([makeHost([parentWithSub, childRunning])], NOW + 1_000).view
    expect(v1.summary.running).toBe(1)
    expect(v1.rows[0]?.group).toBe('running')
    expect(v1.rows[0]?.status).toBe('running')
    expect(v1.rows[0]?.subagents?.running).toBe(1)

    const changeToRunning = diffView(v0, v1)
    expect(changeToRunning?.summary?.running).toBe(1)
    expect(changeToRunning?.rows.map((r) => r.sessionId)).toEqual(['sess-bg'])

    // Sub-agent completes while the background command keeps running -> returns to idle.
    const childDone = { ...childRunning, status: 'ready' as const, phase: null }
    const v2 = buildView([makeHost([parentIdle, childDone])], NOW + 2_000).view
    expect(v2.summary.running).toBe(0)
    expect(v2.rows[0]?.group).toBe('idle')
    expect(v2.rows[0]?.status).toBe('idle')
    expect(v2.rows[0]?.subagents).toBeNull()

    const changeToIdle = diffView(v1, v2)
    expect(changeToIdle?.summary?.running).toBe(0)

    // Parent wakes up to write a reply -> back to running with write phase.
    const parentWoken = {
      ...parentIdle,
      phase: 'writing' as const,
      turnStartedAt: NOW + 3_000,
      stillRunning: null,
    }
    const v3 = buildView([makeHost([parentWoken, childDone])], NOW + 3_500).view
    expect(v3.summary.running).toBe(1)
    expect(v3.rows[0]?.group).toBe('running')
    expect(v3.rows[0]?.status).toBe('running')
    expect(v3.rows[0]?.phase).toBe('write')
  })

  it('counts Swarm coordinator waiting_background via stillRunning.subagents when online, and suppresses offline or cross-host sub-agents', () => {
    const swarmCoord = makeSession('swarm-coord', {
      status: 'running',
      phase: 'waiting_background',
      stillRunning: { commands: 0, subagents: 2, reportsBack: true },
      updatedAt: NOW - 15_000,
    })

    // Online host counts Swarm workers from stillRunning.subagents.
    const onlineView = buildView([makeHost([swarmCoord])], NOW).view
    expect(onlineView.summary.running).toBe(1)
    expect(onlineView.rows[0]?.group).toBe('running')
    expect(onlineView.rows[0]?.status).toBe('running')
    expect(onlineView.rows[0]?.subagents?.running).toBe(2)

    // Offline remote host suppresses stale sub-agents so group and status stay consistent (idle).
    const offlineChild = makeSession('remote-sub', {
      origin: 'subagent',
      parentId: 'swarm-coord',
      status: 'running',
    })
    const offlineHost = makeHost([swarmCoord, offlineChild], {
      key: 'remote-1',
      host: { id: 'remote-1', name: 'Linux Box', offline: true },
    })
    const offlineView = buildView([offlineHost], NOW).view
    expect(offlineView.summary.running).toBe(0)
    const offlineRow = offlineView.rows.find((r) => r.sessionId === 'swarm-coord')
    expect(offlineRow?.group).toBe('idle')
    expect(offlineRow?.status).toBe('idle')
    expect(offlineRow?.subagents).toBeNull()

    // Multi-host isolation: a sub-agent on remote host B with matching parentId does not make
    // a waiting_background session with the same id on local host A appear running.
    const localParent = makeSession('shared-id', {
      status: 'running',
      phase: 'waiting_background',
      stillRunning: null,
      updatedAt: NOW - 10_000,
    })
    const remoteParent = makeSession('shared-id', {
      status: 'running',
      phase: 'waiting_background',
      stillRunning: null,
      updatedAt: NOW - 20_000,
    })
    const remoteSub = makeSession('sub-on-remote', {
      origin: 'subagent',
      parentId: 'shared-id',
      status: 'running',
    })
    const multiView = buildView(
      [
        makeHost([localParent], { key: 'local', host: null }),
        makeHost([remoteParent, remoteSub], {
          key: 'remote-2',
          host: { id: 'remote-2', name: 'Mac Studio', offline: false },
        }),
      ],
      NOW,
    ).view
    expect(multiView.summary.running).toBe(1)
    const localRow = multiView.rows.find((r) => r.key === 'shared-id')
    const remoteRow = multiView.rows.find((r) => r.key === 'remote-2/shared-id')
    expect(localRow?.group).toBe('idle')
    expect(localRow?.status).toBe('idle')
    expect(localRow?.subagents).toBeNull()
    expect(remoteRow?.group).toBe('running')
    expect(remoteRow?.status).toBe('running')
    expect(remoteRow?.subagents?.running).toBe(1)
  })
})

class FakeIslandHelper implements HelperProcess {
  readonly sent: MainToIsland[] = []
  private stdoutListeners: ((chunk: Uint8Array) => void)[] = []
  private exitListeners: ((code: number | null, signal: string | null) => void)[] = []

  write(line: string): void {
    const msg = JSON.parse(line.trim()) as MainToIsland
    this.sent.push(msg)
    if (msg.type === 'quit') this.kill()
  }

  unread(): number {
    return 0
  }

  onStdout(listener: (chunk: Uint8Array) => void): void {
    this.stdoutListeners.push(listener)
  }

  onStderr(): void {}

  onExit(listener: (code: number | null, signal: string | null) => void): void {
    this.exitListeners.push(listener)
  }

  kill(): void {
    for (const listener of this.exitListeners) listener(0, null)
  }

  emit(message: IslandToMain): void {
    const chunk = new TextEncoder().encode(`${JSON.stringify(message)}\n`)
    for (const listener of this.stdoutListeners) listener(chunk)
  }
}

describe('Dynamic Island collapsed diffing, stuck sync, and reduceMotion (#3155)', () => {
  it('accepts collapsed messages in parseIslandLineResult', () => {
    expect(parseIslandLineResult(JSON.stringify({ type: 'collapsed' }))).toEqual({
      ok: true,
      message: { type: 'collapsed' },
    })
  })

  it('ignores expanded-only field churn while collapsed and detects collapsed-visible changes', () => {
    const leadBase = makeSession('lead', {
      status: 'running',
      phase: 'read',
      turnStartedAt: NOW - 10_000,
      updatedAt: NOW - 1_000,
      activity: {
        entryId: 'e-lead-0',
        toolKind: 'read',
        title: 'Read',
        detail: 'src/a.ts',
        startedAt: NOW - 1_000,
      },
      plan: { done: 1, total: 4, current: { index: 1, text: 'Read file A' } },
      stillRunning: { commands: 0, subagents: 1, reportsBack: true },
    })
    const secondaryBase = makeSession('secondary', {
      status: 'running',
      phase: 'thinking',
      turnStartedAt: NOW - 20_000,
      updatedAt: NOW - 2_000,
      activity: null,
    })
    const idleBase = makeSession('idle-1', {
      status: 'ready',
      attention: 'none',
      updatedAt: NOW - 30_000,
      cache: { expiresAt: NOW + 300_000, ttl: 300_000, estimate: false } as never,
    })

    const v0 = buildView([makeHost([leadBase, secondaryBase, idleBase])], NOW).view

    // Expanded-only changes: tool line, toolKind, toolSince (below stuck), subagents, plan.current,
    // non-lead running phase/plan, idle cache/updatedAt, and model/project.
    const vExpandedOnly = buildView(
      [
        makeHost([
          {
            ...leadBase,
            updatedAt: NOW,
            turnStartedAt: NOW - 9_000,
            model: 'claude-sonnet-4-6',
            projectPath: '/Users/dev/work/other-project',
            activity: {
              entryId: 'e-lead-1',
              toolKind: 'search',
              title: 'Search',
              detail: 'src/b.ts',
              startedAt: NOW,
            },
            plan: { done: 1, total: 4, current: { index: 1, text: 'Inspect file B' } },
            stillRunning: { commands: 0, subagents: 3, reportsBack: true },
          },
          {
            ...secondaryBase,
            phase: 'edit',
            plan: { done: 2, total: 5, current: { index: 2, text: 'Secondary step' } },
            activity: {
              entryId: 'e-sec-1',
              toolKind: 'edit',
              title: 'Edit',
              detail: 'src/c.ts',
              startedAt: NOW,
            },
          },
          {
            ...idleBase,
            updatedAt: NOW - 5_000,
            cache: null,
          },
        ]),
      ],
      NOW,
    ).view

    expect(diffView(v0, vExpandedOnly)).not.toBeNull()
    expect(collapsedViewChanged(v0, vExpandedOnly, NOW, STUCK_AFTER_MS)).toBe(false)

    // Lead running phase changes -> collapsed TurnDots pattern changes -> must flush.
    const vLeadPhase = buildView(
      [makeHost([{ ...leadBase, phase: 'edit' }, secondaryBase, idleBase])],
      NOW,
    ).view
    expect(collapsedViewChanged(v0, vLeadPhase, NOW, STUCK_AFTER_MS)).toBe(true)

    // Lead running plan step/done advances -> collapsed Fact.plan changes -> must flush.
    const vLeadPlan = buildView(
      [
        makeHost([
          {
            ...leadBase,
            plan: { done: 2, total: 4, current: { index: 2, text: 'Step 3' } },
          },
          secondaryBase,
          idleBase,
        ]),
      ],
      NOW,
    ).view
    expect(collapsedViewChanged(v0, vLeadPlan, NOW, STUCK_AFTER_MS)).toBe(true)

    // Lead running row crosses stuck threshold -> collapsed signal changes -> must flush.
    const vStuck = buildView(
      [
        makeHost([
          {
            ...leadBase,
            activity: {
              entryId: 'e-lead-stuck',
              toolKind: 'read',
              title: 'Read',
              detail: 'src/a.ts',
              startedAt: NOW - STUCK_AFTER_MS - 1_000,
            },
          },
          secondaryBase,
          idleBase,
        ]),
      ],
      NOW,
    ).view
    expect(collapsedViewChanged(v0, vStuck, NOW, STUCK_AFTER_MS)).toBe(true)
  })

  it('computes earliest collapsed stuck-sync deadline when running toolSince diverges', () => {
    const r0 = makeSession('r1', {
      status: 'running',
      phase: 'read',
      activity: {
        entryId: 'e-r0',
        toolKind: 'read',
        title: 'Read',
        detail: 'a.ts',
        startedAt: NOW,
      },
    })
    const r1 = makeSession('r1', {
      status: 'running',
      phase: 'read',
      activity: {
        entryId: 'e-r1',
        toolKind: 'read',
        title: 'Read',
        detail: 'b.ts',
        startedAt: NOW + 10_000,
      },
    })
    const rNoTool = makeSession('r1', {
      status: 'running',
      phase: 'read',
      activity: null,
    })

    const v0 = buildView([makeHost([r0])], NOW).view
    const v1 = buildView([makeHost([r1])], NOW + 10_000).view
    const vNoTool = buildView([makeHost([rNoTool])], NOW + 10_000).view

    // Same toolSince -> no stuck sync needed.
    expect(nextCollapsedStuckSyncAt(v0, v0, STUCK_AFTER_MS, STUCK_SYNC_MARGIN_MS)).toBeNull()
    // Older sent toolSince would falsely expire first -> sync before sent.toolSince + STUCK_AFTER_MS.
    expect(nextCollapsedStuckSyncAt(v0, v1, STUCK_AFTER_MS, STUCK_SYNC_MARGIN_MS)).toBe(
      NOW + STUCK_AFTER_MS - STUCK_SYNC_MARGIN_MS,
    )
    // Tool ended -> still clear stale sent toolSince before helper falsely marks it stuck.
    expect(nextCollapsedStuckSyncAt(v0, vNoTool, STUCK_AFTER_MS, STUCK_SYNC_MARGIN_MS)).toBe(
      NOW + STUCK_AFTER_MS - STUCK_SYNC_MARGIN_MS,
    )
    // Tool started when sent had null -> sync shortly before new tool becomes stuck.
    expect(nextCollapsedStuckSyncAt(vNoTool, v1, STUCK_AFTER_MS, STUCK_SYNC_MARGIN_MS)).toBe(
      NOW + 10_000 + STUCK_AFTER_MS - STUCK_SYNC_MARGIN_MS,
    )
  })

  it('syncs reduceMotion in hello, during handshake, and on settings/appearance changes', async () => {
    let colorMode: ColorMode = 'dark'
    let reduceMotion: ReduceMotion = 'system'
    const helper = new FakeIslandHelper()

    const bridge = new IslandBridge({
      enabled: () => true,
      allowed: () => true,
      windowFocused: () => false,
      colorMode: () => colorMode,
      reduceMotion: () => reduceMotion,
      version: '0.1.89',
      locale: () => 'en',
      strings: () => ({}),
      spawn: async () => helper,
      connectLocal: () => ({
        request: async () => [] as never,
        close: () => {},
      }),
      callRemote: async () => [],
      openRemotes: () => [],
      open: () => {},
      updateStatus: () => null,
      noticeAction: () => {},
      status: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => NOW,
    })

    bridge.firstWindowShown()
    await Promise.resolve()
    await Promise.resolve()

    expect(helper.sent[0]).toMatchObject({
      type: 'hello',
      colorMode: 'dark',
      reduceMotion: 'system',
    })

    // Flip reduceMotion during handshake before ready arrives.
    reduceMotion = 'always'
    bridge.settingsChanged()
    expect(helper.sent.filter((m) => m.type === 'appearance')).toHaveLength(0)

    helper.emit({ type: 'ready', protocol: ISLAND_PROTOCOL, version: '1.0.0' })
    await Promise.resolve()

    expect(helper.sent.filter((m) => m.type === 'appearance')).toEqual([
      { type: 'appearance', colorMode: 'dark', reduceMotion: 'always' },
    ])

    // Unchanged settings produce no duplicate appearance message.
    bridge.settingsChanged()
    expect(helper.sent.filter((m) => m.type === 'appearance')).toHaveLength(1)

    // Turning reduceMotion back to system syncs immediately.
    reduceMotion = 'system'
    bridge.settingsChanged()
    expect(helper.sent.filter((m) => m.type === 'appearance').at(-1)).toEqual({
      type: 'appearance',
      colorMode: 'dark',
      reduceMotion: 'system',
    })

    // System color mode update preserves current reduceMotion value.
    colorMode = 'light'
    bridge.appearanceChanged()
    expect(helper.sent.filter((m) => m.type === 'appearance').at(-1)).toEqual({
      type: 'appearance',
      colorMode: 'light',
      reduceMotion: 'system',
    })

    await bridge.stopAndWait()
  })

  it('suppresses expanded-only 50ms remote streaming diffs while collapsed, flushes on expand/pop/stuck, and re-gates on collapse', async () => {
    vi.useFakeTimers()
    let clock = NOW
    const helper = new FakeIslandHelper()
    const open = vi.fn()
    let focused = false
    let remoteInitial: SessionSummary[] = [
      makeSession('remote-1', {
        status: 'running',
        phase: 'read',
        turnStartedAt: NOW,
        updatedAt: NOW,
        activity: {
          entryId: 'e-rem-0',
          toolKind: 'read',
          title: 'Read',
          detail: 'src/a.ts',
          startedAt: NOW,
        },
      }),
    ]

    const bridge = new IslandBridge({
      enabled: () => true,
      allowed: () => true,
      windowFocused: () => focused,
      colorMode: () => 'dark',
      version: '0.1.89',
      locale: () => 'en',
      strings: () => ({}),
      spawn: async () => helper,
      connectLocal: () => ({
        request: async () => [] as never,
        close: () => {},
      }),
      callRemote: async (_hostId, method) => {
        if (method === 'sessions.list') return remoteInitial
        if (method === 'bots.list') return { bots: [] }
        return []
      },
      openRemotes: () => ['mac-mini'],
      open,
      updateStatus: () => null,
      noticeAction: () => {},
      status: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => clock,
    })

    bridge.remoteHosts([{ id: 'mac-mini', name: 'Mac mini', platform: 'darwin' }])
    bridge.firstWindowShown()
    await Promise.resolve()
    await Promise.resolve()
    helper.emit({ type: 'ready', protocol: ISLAND_PROTOCOL, version: '1.0.0' })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    // Flush initial remote load into the helper view.
    clock += COALESCE_MS
    vi.advanceTimersByTime(COALESCE_MS)
    const changesBeforeStream = helper.sent.filter((m) => m.type === 'change').length
    expect(changesBeforeStream).toBe(1)

    // 1. Burst of expanded-only streaming updates (line, toolSince, subagents) while collapsed.
    for (let i = 1; i <= 5; i++) {
      clock += 1_000
      const event: HostEvent = {
        type: 'session.summary',
        summary: makeSession('remote-1', {
          status: 'running',
          phase: 'read',
          turnStartedAt: NOW,
          updatedAt: clock,
          activity: {
            entryId: `e-rem-${i}`,
            toolKind: 'read',
            title: 'Read',
            detail: `src/file-${i}.ts`,
            startedAt: clock,
          },
          stillRunning: { commands: 0, subagents: i, reportsBack: true },
        }),
      }
      bridge.remoteEvent('mac-mini', event)
      clock += COALESCE_MS
      vi.advanceTimersByTime(COALESCE_MS)
    }
    expect(helper.sent.filter((m) => m.type === 'change')).toHaveLength(changesBeforeStream)

    // 2. Expanding immediately flushes deferred diffs without waiting another 50ms.
    helper.emit({ type: 'expanded' })
    const afterExpand = helper.sent.filter(
      (m): m is Extract<MainToIsland, { type: 'change' }> => m.type === 'change',
    )
    expect(afterExpand).toHaveLength(changesBeforeStream + 1)
    expect(afterExpand.at(-1)?.rows[0]?.line).toBe('Read src/file-5.ts')
    expect(afterExpand.at(-1)?.rows[0]?.subagents?.running).toBe(5)

    // 3. While expanded, line-only updates flow live on the 50ms cadence.
    clock += 1_000
    bridge.remoteEvent('mac-mini', {
      type: 'session.summary',
      summary: makeSession('remote-1', {
        status: 'running',
        phase: 'read',
        turnStartedAt: NOW,
        updatedAt: clock,
        activity: {
          entryId: 'e-rem-live',
          toolKind: 'read',
          title: 'Read',
          detail: 'src/live-expanded.ts',
          startedAt: clock,
        },
      }),
    })
    clock += COALESCE_MS
    vi.advanceTimersByTime(COALESCE_MS)
    const afterExpandedUpdate = helper.sent.filter(
      (m): m is Extract<MainToIsland, { type: 'change' }> => m.type === 'change',
    )
    expect(afterExpandedUpdate).toHaveLength(changesBeforeStream + 2)
    expect(afterExpandedUpdate.at(-1)?.rows[0]?.line).toBe('Read src/live-expanded.ts')

    // 4. Collapsing via `{ type: 'collapsed' }` re-enables collapsed suppression.
    const sentToolSince = clock - COALESCE_MS
    helper.emit({ type: 'collapsed' })
    clock += 10_000
    const nextToolSince = clock
    bridge.remoteEvent('mac-mini', {
      type: 'session.summary',
      summary: makeSession('remote-1', {
        status: 'running',
        phase: 'read',
        turnStartedAt: NOW,
        updatedAt: clock,
        activity: {
          entryId: 'e-rem-deferred',
          toolKind: 'read',
          title: 'Read',
          detail: 'src/deferred-collapsed.ts',
          startedAt: nextToolSince,
        },
      }),
    })
    clock += COALESCE_MS
    vi.advanceTimersByTime(COALESCE_MS)
    expect(helper.sent.filter((m) => m.type === 'change')).toHaveLength(changesBeforeStream + 2)

    // 5. Before sentToolSince + STUCK_AFTER_MS, stuckSyncTimer flushes so helper will not falsely mark stuck.
    const stuckSyncTarget = sentToolSince + STUCK_AFTER_MS - STUCK_SYNC_MARGIN_MS
    const remaining = stuckSyncTarget - clock
    expect(remaining).toBeGreaterThan(0)
    clock += remaining - 100
    vi.advanceTimersByTime(remaining - 100)
    expect(helper.sent.filter((m) => m.type === 'change')).toHaveLength(changesBeforeStream + 2)

    clock += 100
    vi.advanceTimersByTime(100)
    const afterStuckSync = helper.sent.filter(
      (m): m is Extract<MainToIsland, { type: 'change' }> => m.type === 'change',
    )
    expect(afterStuckSync).toHaveLength(changesBeforeStream + 3)
    expect(afterStuckSync.at(-1)?.rows[0]?.toolSince).toBe(nextToolSince)

    // 6. Legacy helper action (`open`) also marks collapsed, and attention() flushes deferred diffs before pop.
    helper.emit({ type: 'expanded' })
    helper.emit({ type: 'open', row: null })
    clock += 1_000
    bridge.remoteEvent('mac-mini', {
      type: 'session.summary',
      summary: makeSession('remote-1', {
        status: 'running',
        phase: 'read',
        projectPath: '/Users/dev/work/fresh-repo',
        turnStartedAt: NOW,
        updatedAt: clock,
        activity: {
          entryId: 'e-rem-pop',
          toolKind: 'read',
          title: 'Read',
          detail: 'src/before-pop.ts',
          startedAt: nextToolSince,
        },
      }),
    })
    clock += COALESCE_MS
    vi.advanceTimersByTime(COALESCE_MS)
    const countBeforePop = helper.sent.length
    expect(helper.sent.filter((m) => m.type === 'change')).toHaveLength(changesBeforeStream + 3)

    bridge.remoteAttention('mac-mini', {
      kind: 'error',
      sessionId: 'remote-1',
      title: 'Session failed',
      body: 'Unexpected error',
    })
    const emittedOnPop = helper.sent.slice(countBeforePop)
    expect(emittedOnPop.map((m) => m.type)).toEqual(['change', 'pop'])
    expect(emittedOnPop[0]).toMatchObject({
      type: 'change',
      rows: [expect.objectContaining({ project: 'fresh-repo' })],
    })
    expect(emittedOnPop[1]).toMatchObject({
      type: 'pop',
      row: 'mac-mini/remote-1',
      kind: 'error',
    })
    expect(emittedOnPop[1]).not.toHaveProperty('label')

    // 7. A turn that left background tasks says it has replied, as its system notification does.
    bridge.remoteAttention('mac-mini', {
      kind: 'turn-ended',
      sessionId: 'remote-1',
      title: 'Session',
      body: 'Started the build.',
      backgroundTasks: 2,
    })
    expect(helper.sent.at(-1)).toMatchObject({
      type: 'pop',
      label: 'Replied',
      body: 'Replied, 2 background tasks still running \u00b7 Started the build.',
    })

    const sideNotice = {
      kind: 'permission',
      sessionId: 'remote-1',
      sideSessionId: 'side',
      title: 'Side chat',
      body: 'Review',
    } as const
    // Only the focused window knows which of the remote side chats it has open.
    focused = true
    const beforeSide = helper.sent.length
    expect(bridge.remoteAttention('mac-mini', sideNotice)).toBe(false)
    expect(helper.sent).toHaveLength(beforeSide)
    focused = false
    expect(bridge.remoteAttention('mac-mini', sideNotice)).toBe(true)
    const pop = helper.sent.at(-1)
    if (pop?.type !== 'pop' || !pop.action) throw new Error('Missing side navigation')
    expect(pop.row).toBeNull()
    helper.emit({ type: 'notice', notice: pop.action })
    expect(open).toHaveBeenCalledWith({
      kind: 'session',
      hostKey: 'mac-mini',
      sessionId: 'remote-1',
      sideSessionId: 'side',
    })

    remoteInitial = []
    bridge.quit()
  })
})

describe('Dynamic Island while background tasks go on (#9931)', () => {
  const replied = (overrides: Partial<SessionSummary> = {}) =>
    makeSession('bg', {
      attention: 'unread',
      stillRunning: { commands: 1, subagents: 0, reportsBack: true },
      ...overrides,
    })
  const statusOf = (summary: SessionSummary) => {
    const { view } = buildView([makeHost([summary])], NOW)
    const row = view.rows.find((one) => one.sessionId === 'bg')
    return { status: row?.status, line: row?.line, running: view.summary.running }
  }

  it('waits for them neither done nor running, and is done once they end', () => {
    setLocale('en')
    const waiting = { status: 'idle', line: 'Waiting on background tasks', running: 0 }
    expect(statusOf(replied())).toEqual(waiting)
    expect(statusOf(replied({ status: 'running', phase: 'waiting_background' }))).toEqual(waiting)
    expect(statusOf(replied({ stillRunning: null }))).toMatchObject({ status: 'unread' })
    expect(statusOf(replied({ status: 'running', phase: 'working' }))).toMatchObject({
      status: 'running',
      running: 1,
    })
  })
})

describe('Dynamic Island built-in tool and server branding (#2227)', () => {
  const elicitationEntry = (id: string, server: string): ToolEntry => ({
    kind: 'tool',
    id,
    title: server,
    toolKind: 'other',
    status: 'pending',
    locations: [],
    content: [],
    permission: {
      requestId: `req-${id}`,
      options: [{ id: 'cancel', name: 'Cancel', kind: 'reject_once' }],
      elicitation: {
        kind: 'form',
        server,
        message: 'Confirm settings',
        fields: [],
      },
    },
    permissionResult: null,
  })

  it.each([
    ['en', 'Yuyu Code'],
    ['zh-CN', '鱼鱼 Code'],
  ] as const)(
    'brands built-in kettu elicitation server and unknown built-in tools in %s',
    (locale, appName) => {
      setLocale(locale)
      const ownHost: HostState = {
        ...makeHost([
          makeSession('s-elicit', { status: 'awaiting_permission', permissionCount: 1 }),
        ]),
        requests: new Map([
          [
            's-elicit',
            { requests: pendingRequests([elicitationEntry('e1', 'kettu')]), askedAt: {} },
          ],
        ]),
      }
      const ownView = buildView([ownHost], NOW).view
      expect(ownView.requests[0]?.title).toContain(appName)
      expect(ownView.requests[0]?.title).not.toMatch(/kettu/i)
      expect(ownView.rows[0]?.line).toContain(appName)
      expect(ownView.rows[0]?.line).not.toMatch(/kettu/i)

      const forkHost: HostState = {
        ...makeHost([makeSession('s-fork', { status: 'awaiting_permission', permissionCount: 1 })]),
        requests: new Map([
          [
            's-fork',
            { requests: pendingRequests([elicitationEntry('e2', 'kettu-fork')]), askedAt: {} },
          ],
        ]),
      }
      const forkView = buildView([forkHost], NOW).view
      expect(forkView.requests[0]?.title).toContain('kettu-fork')
      expect(forkView.requests[0]?.title).not.toContain(appName)

      const toolHost: HostState = {
        ...makeHost([makeSession('s-tool', { status: 'awaiting_permission', permissionCount: 1 })]),
        requests: new Map([
          [
            's-tool',
            {
              requests: pendingRequests([
                {
                  kind: 'tool',
                  id: 'e3',
                  title: 'kettu: a_tool_added_later',
                  toolKind: 'other',
                  status: 'pending',
                  locations: [],
                  content: [],
                  permission: {
                    requestId: 'req-tool',
                    options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' }],
                  },
                  permissionResult: null,
                },
              ]),
              askedAt: {},
            },
          ],
        ]),
      }
      const toolView = buildView([toolHost], NOW).view
      expect(toolView.requests[0]?.title).toContain('a_tool_added_later')
      expect(toolView.requests[0]?.title).not.toMatch(/kettu/i)
    },
  )

  const buildToolReq = (
    id: string,
    title: string,
    titleTemplate?:
      | { key: 'codex.approval.mcpToolTitle'; params: { server: string; tool: string } }
      | { key: 'attention.wantsToUse'; params: { tool: string } },
    options?: { wholeText?: boolean; rawInput?: string },
  ) => {
    const entry: ToolEntry = {
      kind: 'tool',
      id,
      title,
      ...(titleTemplate ? { titleTemplate } : {}),
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: options?.rawInput ?? '{"arg":1}',
      permission: {
        requestId: `req-${id}`,
        options: [
          { id: 'allow', name: 'Allow once', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    }
    const host: HostState = {
      ...makeHost([makeSession(`s-${id}`, { status: 'awaiting_permission', permissionCount: 1 })]),
      requests: new Map([[`s-${id}`, { requests: pendingRequests([entry]), askedAt: {} }]]),
    }
    return buildView([host], NOW, null, 'used', [], options?.wholeText ?? false).view.requests[0]
  }

  it.each([
    ['en', 'Yuyu Code', ': '],
    ['zh-CN', '鱼鱼 Code', '：'],
  ] as const)(
    'keeps two buttons for 26-A titles, brands short titles, and denies long or hidden raw titles in %s (#2227)',
    (locale, appName, sep) => {
      setLocale(locale)
      const tool26 = 'A'.repeat(26)
      const raw26 = `kettu: ${tool26}`
      const untemplated26 = buildToolReq('raw26', raw26)
      expect(untemplated26?.options).toHaveLength(2)
      expect(untemplated26?.title).toBe(raw26)

      const templated26 = buildToolReq('tpl26', raw26, {
        key: 'codex.approval.mcpToolTitle',
        params: { server: 'kettu', tool: tool26 },
      })
      expect(templated26?.options).toHaveLength(2)
      expect(templated26?.title).toBe(`kettu${sep}${tool26}`)

      const shortReq = buildToolReq('short', 'kettu: SHORT', {
        key: 'codex.approval.mcpToolTitle',
        params: { server: 'kettu', tool: 'SHORT' },
      })
      expect(shortReq?.options).toHaveLength(2)
      expect(shortReq?.title).toBe(`${appName}${sep}SHORT`)

      const tool35 = 'A'.repeat(35)
      const tooLong = buildToolReq('long35', `kettu: ${tool35}`, {
        key: 'codex.approval.mcpToolTitle',
        params: { server: 'kettu', tool: tool35 },
      })
      expect(tooLong?.options.map((o) => o.style)).toEqual(['deny'])

      const hiddenRaw = buildToolReq('hidden', 'kettu: \u202eSHORT', {
        key: 'codex.approval.mcpToolTitle',
        params: { server: 'kettu', tool: 'SHORT' },
      })
      expect(hiddenRaw?.options.map((o) => o.style)).toEqual(['deny'])
    },
  )

  it.each(['en', 'zh-CN'] as const)(
    'never falls back to a shorter raw tool.title when the unbranded template overflows in %s (#2227)',
    (locale) => {
      setLocale(locale)
      // Full-width `：` (13pt) is 3.6pt narrower than `": "` (16.6pt), so the first two boundary
      // titles that overflow in English (322.3pt, 320.6pt) use +1 char in zh-CN (328.7pt, 327.0pt)
      // to exercise the same template-overflow / raw-title-fits condition in Chinese.
      const overflowCases: readonly [string, string, string, string][] = [
        [
          'my-kettu-over',
          'my-kettu：listMergeRequestReviewNotes',
          'my-kettu',
          locale === 'en' ? 'listMergeRequestReviewNotes' : 'listMergeRequestReviewNotesX',
        ],
        [
          'kettu-wa-over',
          `kettu：W${'A'.repeat(25)}`,
          'kettu',
          `W${'A'.repeat(locale === 'en' ? 25 : 26)}`,
        ],
        ['tool-req-over', 'Tool request', 'github', 'list_pull_request_review_comments'],
        ['clipped-over', 'github: list_pull…', 'github', 'list_pull_request_review_comments'],
      ]
      for (const [id, rawTitle, server, tool] of overflowCases) {
        const req = buildToolReq(id, rawTitle, {
          key: 'codex.approval.mcpToolTitle',
          params: { server, tool },
        })
        expect(
          req?.options.map((o) => o.style),
          `${locale}:${id}`,
        ).toEqual(['deny'])
      }
    },
  )

  it.each(['en', 'zh-CN'] as const)(
    'stays deny-only when unbranded asSent overflows even if branded shown fits in %s (#2227)',
    (locale) => {
      setLocale(locale)
      // `Wants to use mcp__kettu__AAAAAAAAAAA` (323.4pt) and `想使用 mcp__kettu__AAAAAAAAAAAAAAAAAA`
      // (331.1pt) overflow mainline's 320pt title width while the branded display strings shrink
      // below 320pt (314.3pt / 309.5pt). Approval must stay deny-only.
      const tool = `mcp__kettu__${'A'.repeat(locale === 'en' ? 11 : 18)}`
      const req = buildToolReq('shorter-branded', 'Tool request', {
        key: 'attention.wantsToUse',
        params: { tool },
      })
      expect(req?.options.map((o) => o.style)).toEqual(['deny'])
    },
  )

  it.each([
    ['en', ': '],
    ['zh-CN', '：'],
  ] as const)(
    'merges complete template titles into scrollable whole text and falls back to asSent at room limit in %s (#2227)',
    (locale, sep) => {
      setLocale(locale)
      const scrollableGithub = buildToolReq(
        'scroll-github',
        'Tool request',
        {
          key: 'codex.approval.mcpToolTitle',
          params: { server: 'github', tool: 'list_pull_request_review_comments' },
        },
        { wholeText: true },
      )
      expect(scrollableGithub?.options).toHaveLength(2)
      expect(scrollableGithub?.whole).toBeTruthy()
      expect(scrollableGithub?.lines[0]).toBe(`github${sep}list_pull_request_review_comments`)

      const tool35 = 'A'.repeat(35)
      const asSent35 = `kettu${sep}${tool35}`
      const padLen = 20_000 - asSent35.length - 1 - 'arg: ""'.length
      const edgeRawInput = JSON.stringify({ arg: 'x'.repeat(padLen) })
      const scrollableEdge = buildToolReq(
        'scroll-edge',
        `kettu: ${tool35}`,
        {
          key: 'codex.approval.mcpToolTitle',
          params: { server: 'kettu', tool: tool35 },
        },
        { wholeText: true, rawInput: edgeRawInput },
      )
      expect(scrollableEdge?.options).toHaveLength(2)
      expect(scrollableEdge?.whole).toBeTruthy()
      expect(scrollableEdge?.lines[0]).toBe(asSent35)
    },
  )

  it.each([
    ['en', 'Wants to use Yuyu Code: ', 'Wants to use mcp__kettu__'],
    ['zh-CN', '想使用 鱼鱼 Code：', '想使用 mcp__kettu__'],
  ] as const)(
    'deducts the unbranded merged title length from the 200k view budget while drawing branded text in %s (#2227)',
    (locale, shownPrefix, asSentPrefix) => {
      setLocale(locale)
      const toolSuffix = 'A'.repeat(25)
      const shownTitle = `${shownPrefix}${toolSuffix}`
      const asSentTitle = `${asSentPrefix}${toolSuffix}`
      expect(shownTitle.length).toBeLessThan(asSentTitle.length)

      const makeToolEntry = (
        id: string,
        title: string,
        rawInput: string,
        titleTemplate?: ToolEntry['titleTemplate'],
      ): ToolEntry => ({
        kind: 'tool',
        id,
        title,
        ...(titleTemplate ? { titleTemplate } : {}),
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        rawInput,
        permission: {
          requestId: `req-${id}`,
          options: [
            { id: 'allow', name: 'Allow once', kind: 'allow_once' },
            { id: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        },
        permissionResult: null,
      })

      const first = makeToolEntry('budget-0', 'Tool request', '{"arg":1}', {
        key: 'attention.wantsToUse',
        params: { tool: `mcp__kettu__${toolSuffix}` },
      })
      // Unbranded merged card consumes (asSentTitle.length + 1) + ('arg: 1'.length + 1).
      const unbrandedFirstCost = asSentTitle.length + 1 + 'arg: 1'.length + 1
      // Ten filler cards each consume 19,900 chars of the 200,000-char view budget.
      const fillerLen = 19_900 - 'arg: ""'.length - 1
      const fillerRaw = JSON.stringify({ arg: 'x'.repeat(fillerLen) })
      const fillers = Array.from({ length: 10 }, (_, i) =>
        makeToolEntry(`budget-fill-${i}`, 'Filler', fillerRaw),
      )
      const mainlineRemaining = 200_000 - unbrandedFirstCost - 10 * 19_900
      // Exceeds mainline's remaining budget by 1 char, yet fits if only the shorter branded title
      // was deducted.
      const lastRaw = JSON.stringify({
        arg: 'y'.repeat(mainlineRemaining + 1 - 'arg: ""'.length),
      })
      const last = makeToolEntry('budget-last', 'Last', lastRaw)

      const entries = [first, ...fillers, last]
      const host: HostState = {
        ...makeHost([
          makeSession('s-budget', {
            status: 'awaiting_permission',
            permissionCount: entries.length,
          }),
        ]),
        requests: new Map([['s-budget', { requests: pendingRequests(entries), askedAt: {} }]]),
      }
      const view = buildView([host], NOW, null, 'used', [], true).view
      expect(view.requests[0]?.lines[0]).toBe(shownTitle)
      expect(view.requests[0]?.options.map((o) => o.style)).toEqual(['deny', 'allow_once'])
      const lastReq = view.requests.at(-1)
      expect(lastReq?.options.map((o) => o.style)).toEqual(['deny'])
    },
  )
})

describe('Dynamic Island MCP recognition parity with mainline (#2227)', () => {
  const toolEntry = (
    id: string,
    title: string,
    toolKind: ToolEntry['toolKind'],
    rawInput: string,
    titleTemplate?: ToolEntry['titleTemplate'],
  ) => {
    const entry: ToolEntry = {
      kind: 'tool',
      id,
      title,
      ...(titleTemplate ? { titleTemplate } : {}),
      toolKind,
      status: 'pending',
      locations: [],
      content: [],
      rawInput,
      permission: {
        requestId: `req-${id}`,
        options: [
          { id: 'allow', name: 'Allow once', kind: 'allow_once' },
          { id: 'always', name: 'Always allow', kind: 'allow_always' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    }
    return entry
  }

  const buildFull = (...args: Parameters<typeof toolEntry>) => {
    const entry = toolEntry(...args)
    const { id } = entry
    const host: HostState = {
      ...makeHost([makeSession(`s-${id}`, { status: 'awaiting_permission', permissionCount: 1 })]),
      requests: new Map([[`s-${id}`, { requests: pendingRequests([entry]), askedAt: {} }]]),
    }
    return buildView([host], NOW, null, 'used').view
  }

  const buildRunning = (
    id: string,
    toolKind: ToolEntry['toolKind'],
    title: string,
    detail: string | null,
  ) => {
    const host = makeHost([
      makeSession(`s-${id}`, {
        status: 'running',
        activity: { entryId: `act-${id}`, toolKind, title, detail, startedAt: NOW - 10_000 },
      }),
    ])
    return buildView([host], NOW, null, 'used').view
  }

  const locales = [
    ['en', 'Yuyu Code', ': ', 'List sessions', 'Run pnpm test', 'Edit a.ts'],
    ['zh-CN', '鱼鱼 Code', '：', '列出会话', '运行 pnpm test', '编辑 a.ts'],
  ] as const

  it.each(locales)('keeps explicit servers on cards and rows in %s', (locale, _app, sep) => {
    setLocale(locale)
    for (const title of [
      'mcp__kettu_notes__add',
      'mcp__kettu_notes__list_sessions',
      'mcp__kettu_tidy__sort',
    ]) {
      const [, server, tool] = title.split('__')
      const label = `${server}${sep}${tool}`
      const view = buildFull('tool', title, 'other', '{"arg":1}')
      expect(view.requests[0]?.title).toBe(label)
      expect(view.rows[0]?.line).toBe(label)
      expect(buildRunning('tool', 'other', title, null).rows[0]?.line).toBe(label)
    }
  })

  it.each(locales)('reserves room for later cards across both title widths in %s', (locale) => {
    setLocale(locale)
    const text = (length: number) => JSON.stringify({ arg: 'x'.repeat(length - 'arg: ""'.length) })
    const entries = [
      toolEntry('first', 'kettu_' + 'x'.repeat(35), 'other', '{"arg":1}'),
      ...Array.from({ length: 10 }, (_, i) =>
        toolEntry(`fill-${i}`, 'Fill', 'other', text(19_899)),
      ),
      toolEntry('middle', 'Middle', 'other', text(980)),
      toolEntry('last', 'Last', 'other', text(500)),
    ]
    const session = makeSession('cards', {
      status: 'awaiting_permission',
      permissionCount: entries.length,
    })
    const requests = new Map([[session.id, { requests: pendingRequests(entries), askedAt: {} }]])
    const { view } = buildView([{ ...makeHost([session]), requests }], NOW, null, 'used', [], true)
    expect(view.requests[0]?.lines[0]).toBe(entries[0]!.title)
    for (const card of view.requests.slice(-2)) {
      expect(card.options.map((option) => option.style)).toEqual(['deny'])
    }
  })

  it.each(locales)(
    'keeps joined tool names on cards and rows in %s',
    (locale, _app, _sep, listed) => {
      setLocale(locale)
      const mixed = `mcp_kettu_${'x'.repeat(17)}, kettu: x`
      const measured = buildFull('mixed', mixed, 'other', '{"command":"ls"}')
      expect(measured.requests[0]?.options.map((option) => option.style)).toEqual(['deny'])
      for (const title of [...samples.flatOthers, 'kettu_tidy__sort']) {
        const view = buildFull('tool', title, 'other', '{"arg":1}')
        const card = view.requests[0]!
        expect([card.title, ...card.lines].join('\n')).toContain(title)
        expect(view.rows[0]?.line).toBe(title)
        expect(buildRunning('tool', 'other', title, null).rows[0]?.line).toBe(title)
      }
      expect(buildRunning('listed', 'other', 'kettu_list_sessions', null).rows[0]?.line).toBe(
        listed,
      )
    },
  )

  it.each(locales)(
    'A: execute kettu.SHORT stays deny-only with branded card title in %s',
    (locale, appName, sep) => {
      setLocale(locale)
      const view = buildFull('a', 'kettu.SHORT', 'execute', '{"arg":1}')
      expect(view.requests[0]?.options.map((o) => o.style)).toEqual(['deny'])
      expect(view.requests[0]?.title).toBe(`${appName}${sep}SHORT`)
    },
  )

  it.each(locales)('B: read kettu.SHORT stays deny-only in %s', (locale) => {
    setLocale(locale)
    const view = buildFull('b', 'kettu.SHORT', 'read', 'ls -la')
    expect(view.requests[0]?.options.map((o) => o.style)).toEqual(['deny'])
  })

  it.each(locales)(
    'C: other dotted mixed list offers deny and allow_once only, with branded row line in %s',
    (locale, appName, sep) => {
      setLocale(locale)
      const view = buildFull(
        'c',
        'kettu.list_sessions, github.search',
        'other',
        '{"command":"ls -la"}',
      )
      expect(view.requests[0]?.options.map((o) => o.style)).toEqual(['deny', 'allow_once'])
      expect(view.rows[0]?.line).toBe(`${appName}${sep}list_sessions, github: search`)
    },
  )

  it.each(locales)(
    'D: execute third-party-first dotted list stays deny-only with branded card title in %s',
    (locale, appName, sep) => {
      setLocale(locale)
      const view = buildFull('d', 'github.search, kettu.list_sessions', 'execute', '{"arg":1}')
      expect(view.requests[0]?.options.map((o) => o.style)).toEqual(['deny'])
      expect(view.requests[0]?.title).toBe(`github: search, ${appName}${sep}list_sessions`)
    },
  )

  it.each(locales)(
    'E: templated search request recognizes built-in MCP row line from unbranded template in %s',
    (locale, appName, sep, listSessions) => {
      setLocale(locale)
      const view = buildFull('e', 'Tool request', 'search', '{"arg":1}', {
        key: 'codex.approval.mcpToolTitle',
        params: { server: 'kettu', tool: 'list_sessions' },
      })
      expect(view.requests[0]?.options.map((o) => o.style)).toEqual(['deny', 'allow_once'])
      expect(view.requests[0]?.title).toBe(`${appName}${sep}list_sessions`)
      expect(view.rows[0]?.line).toBe(listSessions)
    },
  )

  it.each(locales)(
    'F: running execute kettu.SHORT shows Run command in %s',
    (locale, _appName, _sep, _list, runLine) => {
      setLocale(locale)
      const view = buildRunning('f', 'execute', 'kettu.SHORT', 'pnpm test')
      expect(view.rows[0]?.line).toBe(runLine)
    },
  )

  it.each(locales)(
    'G: running edit dotted list shows Edit path in %s',
    (locale, _appName, _sep, _list, _run, editLine) => {
      setLocale(locale)
      const view = buildRunning(
        'g',
        'edit',
        'kettu.list_sessions, github.search',
        '/Users/dev/work/kettu/a.ts',
      )
      expect(view.rows[0]?.line).toBe(editLine)
    },
  )

  it.each(locales)(
    'H: running other dotted list without detail brands the list in %s',
    (locale, appName, sep) => {
      setLocale(locale)
      const view = buildRunning('h', 'other', 'kettu.list_sessions, github.search', null)
      expect(view.rows[0]?.line).toBe(`${appName}${sep}list_sessions, github: search`)
    },
  )
})
