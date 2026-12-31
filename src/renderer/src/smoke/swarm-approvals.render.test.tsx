import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { WorkflowSuggestion } from '@shared/workflow'
import type { SwarmSnapshot } from '@shared/swarm'
import type {
  PermissionOption,
  SessionSnapshot,
  SshExecEntry,
  SshExecPhase,
  ThreadEntry,
  ToolEntry,
} from '@shared/thread'
import { createRef } from 'react'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotSwarmDrawer } from '@renderer/features/bots/bot-swarm-drawer'
import {
  dismissStaleRequest,
  isDismissed,
  useInboxRequests,
  inboxHostOpened,
  isCurrentRequest,
  markRequestAnsweredOptimistic,
  observeInboxSessionSummary,
  resetInboxRequestsStore,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import { SwarmPane } from '@renderer/features/swarm/swarm-pane'
import { SwarmThreadApprovals } from '@renderer/features/swarm/swarm-thread-approval'
import { resolveMemberSessionId } from '@renderer/features/swarm/swarm-model'
import {
  answerSwarmApproval,
  useSwarmApprovals,
  pickAllowOption,
} from '@renderer/features/swarm/use-swarm-approvals'
import { applyLanguage } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useBotsStore } from '@renderer/stores/bots'
import { flushFrame } from '@renderer/stores/frame-batch'
import { useRevealStore } from '@renderer/stores/reveal'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import {
  focusSession,
  forgetSession,
  receiveBatch,
  rewatchAll,
  useThreadsStore,
} from '@renderer/stores/threads'
import { useViewStore } from '@renderer/stores/view'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { seedStores, settle } from './fixtures'

const COORD_ID = 'coord-1'
const WORKER_ID = 'worker-1'
const WORKER_2_ID = 'worker-2'
const PROJECT = '/Users/me/code/app'
const { kettu } = window

interface RespondParams {
  sessionId?: string
  requestId: string
  optionId: string
  version?: number
}

const WAITING_BLOCK = '.ui-alc__block[data-status="waiting"]'

let answers: RespondParams[]
let skipped = 0

function makeTool(overrides: Partial<ToolEntry>): ToolEntry {
  return {
    kind: 'tool',
    id: 'e1',
    title: 'Run command',
    toolKind: 'execute',
    status: 'pending',
    locations: [],
    content: [],
    rawInput: 'git status',
    permission: {
      requestId: 'req-1',
      risk: 'safe',
      options: [
        { id: 'once', name: 'Allow once', kind: 'allow_once' },
        { id: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    },
    permissionResult: null,
    ...overrides,
  } as ToolEntry
}

function workflowRequest(): WorkflowSuggestion {
  return {
    id: 'wfs-abcdefghijkl',
    sessionId: WORKER_ID,
    purpose: 'start',
    source: { kind: 'library', workflowId: 'wf-1' },
    workflow: {
      format: 1,
      name: 'Release check',
      description: 'Run release checks',
      locales: {},
      sendBackLimit: 2,
      steps: [],
    },
    hash: 'hash-1',
    approves: false,
    task: 'Verify release build',
    title: 'Release check',
    agentId: 'claude-code',
    tools: [],
    facts: { pastMs: null, runs: 0, worktree: false },
    answer: { kind: 'waiting' },
    createdAt: 1_770_000_000_000,
  }
}

function makeSnapshot(): SwarmSnapshot {
  const now = new Date(1_770_000_000_000).toISOString()
  return {
    swarmId: COORD_ID,
    title: 'Swarm Demo',
    status: 'active',
    createdAt: now,
    source: 'disk',
    channels: ['general'],
    overview: { doneCount: 0, totalCount: 2, streams: [] },
    posts: [],
    members: [
      {
        name: 'coordinator',
        conversationId: 'conv-coord',
        sessionId: COORD_ID,
        role: 'coordinator',
        state: 'working',
        model: null,
        workspaceMode: 'inherit',
        channels: ['general'],
        lastReadSeq: 0,
        lastPostSeq: 0,
      },
      {
        name: 'alpha',
        conversationId: 'conv-alpha',
        sessionId: WORKER_ID,
        role: 'worker',
        state: 'waiting',
        model: null,
        workspaceMode: 'share',
        channels: ['general'],
        lastReadSeq: 0,
        lastPostSeq: 0,
      },
      {
        name: 'beta',
        conversationId: 'conv-beta',
        sessionId: WORKER_2_ID,
        role: 'worker',
        state: 'waiting',
        model: null,
        workspaceMode: 'share',
        channels: ['general'],
        lastReadSeq: 0,
        lastPostSeq: 0,
      },
    ],
  }
}

function seedSwarm(workerEntries: Record<string, ThreadEntry[]>) {
  const base = useSessionsStore.getState().byId['waiting']!
  function makeSummary(id: string, title: string, permissionCount: number): SessionSummary {
    return {
      ...base,
      id,
      title,
      acpSessionId: makeSnapshot().members.find((member) => member.sessionId === id)!
        .conversationId,
      projectPath: PROJECT,
      permissionCount,
      status: permissionCount > 0 ? 'awaiting_permission' : 'running',
      origin: id === COORD_ID ? 'user' : 'subagent',
      parentId: id === COORD_ID ? null : COORD_ID,
      updatedAt: 1_770_000_000_000,
    }
  }
  const coordEntries: ThreadEntry[] = []
  function makeReplica(id: string, entries: ThreadEntry[], swarm?: SwarmSnapshot) {
    return {
      status: 'ready',
      error: null,
      older: null,
      loadingOlder: false,
      olderFailure: null,
      gap: null,
      plan: null,
      state: {
        order: entries.map((e) => e.id),
        byId: Object.fromEntries(entries.map((e) => [e.id, e])),
        session: {
          id,
          agentId: base.agentId,
          projectPath: PROJECT,
          status: entries.length > 0 ? 'awaiting_permission' : 'running',
          origin: id === COORD_ID ? 'user' : 'subagent',
          parentId: id === COORD_ID ? null : COORD_ID,
          title: id,
          commands: [],
          config: [],
          queue: [],
          turnStartedAt: 1_770_000_000_000 - 10_000,
          ...(swarm ? { swarm } : {}),
        },
      },
    }
  }

  const alphaEntries = workerEntries[WORKER_ID] ?? []
  const betaEntries = workerEntries[WORKER_2_ID] ?? []
  useSessionsStore
    .getState()
    .upsertMany([
      makeSummary(COORD_ID, 'Coordinator', 0),
      makeSummary(WORKER_ID, '@alpha', alphaEntries.length),
      makeSummary(WORKER_2_ID, '@beta', betaEntries.length),
    ])
  useThreadsStore.setState({
    replicas: {
      [COORD_ID]: makeReplica(COORD_ID, coordEntries, makeSnapshot()),
      [WORKER_ID]: makeReplica(WORKER_ID, alphaEntries),
      [WORKER_2_ID]: makeReplica(WORKER_2_ID, betaEntries),
    } as never,
  })
}

function queryAllInProtected<T extends Element>(selector: string): T[] {
  const out: T[] = []
  for (const root of getProtectedOverlayRoots()) {
    out.push(...root.querySelectorAll<T>(selector))
  }
  return out
}

beforeEach(async () => {
  await applyLanguage('en')
  answers = []
  skipped = 0
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + skipped)
  const request = (method: string, params: RespondParams) => {
    if (method !== 'permissions.respond') return new Promise(() => {})
    answers.push({
      requestId: params.requestId,
      optionId: params.optionId,
      version: params.version,
    })
    return Promise.resolve(undefined)
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
    }),
  })
  seedStores()
  const { settings } = useSettingsStore.getState()
  useSettingsStore.setState({
    settings: { ...settings, appearance: { ...settings.appearance, trustInKettuLook: true } },
  })
  await settle()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  forgetSession(WORKER_ID)
  resetInboxRequestsStore()
  useThreadsStore.setState({ replicas: {} })
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('Swarm member approval binding', () => {
  it.each([
    'other host',
    'other coordinator',
    'not a worker',
    'wrong conversation',
    'not loaded',
    'ambiguous',
    'title only',
  ])('does not bind a member by %s', (scenario) => {
    seedSwarm({ [WORKER_ID]: [makeTool({})] })
    const { byId } = useSessionsStore.getState()
    const worker = byId[WORKER_ID]!
    const member = { ...makeSnapshot().members[1]! }
    const candidate = { ...worker }
    delete member.sessionId
    if (scenario === 'other host') candidate.id = 'kettu-host:away:worker-1'
    if (scenario === 'other coordinator') candidate.parentId = 'other'
    if (scenario === 'not a worker') candidate.origin = 'user'
    if (scenario === 'wrong conversation') candidate.acpSessionId = 'someone-else'
    if (scenario === 'not loaded') member.sessionId = 'missing'
    if (scenario === 'title only') member.conversationId = ''
    const sessions = {
      [COORD_ID]: byId[COORD_ID],
      [candidate.id]: candidate,
      ...(scenario === 'ambiguous' ? { duplicate: { ...worker, id: 'duplicate' } } : {}),
    }
    expect(resolveMemberSessionId(member, COORD_ID, sessions)).toBeNull()
    if (!['not loaded', 'ambiguous', 'title only'].includes(scenario)) {
      expect(
        resolveMemberSessionId({ ...member, sessionId: candidate.id }, COORD_ID, sessions),
      ).toBeNull()
    }
  })

  it.each(['sessionId', 'conversationId'])(
    'rejects a worker using the coordinator %s',
    async (field) => {
      const tool = makeTool({})
      seedSwarm({})
      const sessions = useSessionsStore.getState()
      const root = sessions.byId[COORD_ID]!
      sessions.upsertMany([{ ...root, permissionCount: 1 }])
      const state = useThreadsStore.getState().replicas[COORD_ID]!.state!
      state.byId[tool.id] = tool
      state.order = [tool.id]
      const snapshot = state.session.swarm!
      const member = snapshot.members[1]!
      snapshot.members = [member]
      if (field === 'sessionId') {
        member.sessionId = COORD_ID
        member.conversationId = ''
      } else {
        delete member.sessionId
        if (!root.acpSessionId) throw new Error('Missing coordinator conversation')
        member.conversationId = root.acpSessionId
      }
      const { result } = renderHook(() => useSwarmApprovals(COORD_ID, snapshot))
      const open = vi.fn()
      await answerSwarmApproval(
        {
          memberName: member.name,
          sessionId: COORD_ID,
          entryId: tool.id,
          requestId: tool.permission!.requestId,
          title: tool.title,
          requestedAt: 1,
          approveOptionId: 'once',
          rejectOptionId: 'deny',
        },
        true,
        COORD_ID,
        open,
      )
      expect.soft(answers).toEqual([])
      expect.soft(open).toHaveBeenCalledOnce()
      expect.soft(result.current.approvals).toEqual([])
      expect(resolveMemberSessionId(member, COORD_ID, useSessionsStore.getState().byId)).toBeNull()
    },
  )

  it('rejects a child carrying the coordinator conversation even with its own session ID', () => {
    seedSwarm({})
    const { byId } = useSessionsStore.getState()
    const conversationId = byId[COORD_ID]!.acpSessionId
    if (!conversationId) throw new Error('Missing coordinator conversation')
    const worker = { ...byId[WORKER_ID]!, acpSessionId: conversationId }
    expect(
      resolveMemberSessionId({ ...makeSnapshot().members[1]!, conversationId }, COORD_ID, {
        ...byId,
        [WORKER_ID]: worker,
      }),
    ).toBeNull()
  })

  it('uses only the unique worker on this host under this coordinator', () => {
    seedSwarm({ [WORKER_ID]: [makeTool({})] })
    const { byId } = useSessionsStore.getState()
    const worker = byId[WORKER_ID]!
    const member = { ...makeSnapshot().members[1]! }
    delete member.sessionId
    expect(
      resolveMemberSessionId(member, COORD_ID, {
        other: { ...worker, id: 'other', parentId: 'elsewhere' },
        ...byId,
      }),
    ).toBe(WORKER_ID)
  })

  function identifiedWorker(kind: 'nested' | 'fallback' | 'conversation' | 'direct') {
    seedSwarm({ [WORKER_ID]: [makeTool({})] })
    const { replicas } = useThreadsStore.getState()
    const snapshot = replicas[COORD_ID]!.state!.session.swarm!
    const member = snapshot.members[1]!
    if (kind === 'nested') {
      const sessions = useSessionsStore.getState()
      sessions.upsertMany([{ ...sessions.byId[WORKER_ID]!, parentId: WORKER_2_ID }])
      replicas[WORKER_ID]!.state!.session.parentId = WORKER_2_ID
    }
    if (kind === 'fallback' || kind === 'conversation') delete member.sessionId
    if (kind === 'fallback') {
      snapshot.source = 'acp_fallback'
      member.conversationId = ''
    }
    if (kind !== 'conversation') {
      replicas[WORKER_ID]!.state!.session.subagent = {
        canCancel: true,
        description: null,
        stateKnown: true,
        stopReason: null,
        swarmMember: {
          name: 'alpha',
          coordinatorSessionId: COORD_ID,
          role: 'worker',
          model: null,
          workspaceMode: 'share',
          killed: false,
          directPromptable: true,
        },
      }
    }
    return snapshot
  }

  it.each(['nested', 'fallback', 'conversation', 'direct'] as const)(
    'approves a verified %s worker',
    async (kind) => {
      const snapshot = identifiedWorker(kind)
      const { result, unmount } = renderHook(() => useSwarmApprovals(COORD_ID, snapshot))
      expect(result.current.approvals.map((a) => a.sessionId)).toEqual([WORKER_ID])
      const approval = result.current.approvals[0]!
      unmount()
      const open = vi.fn()
      await answerSwarmApproval(approval, true, COORD_ID, open)
      expect(answers).toEqual([expect.objectContaining({ requestId: 'req-1', optionId: 'once' })])
      expect(open).not.toHaveBeenCalled()
    },
  )

  it.each(['cycle', 'other root', 'broken', 'other host', 'duplicate', 'stale', 'killed'] as const)(
    'refuses a changed binding on submit and render: %s',
    async (change) => {
      const fallback = ['duplicate', 'stale', 'killed'].includes(change)
      const snapshot = identifiedWorker(fallback ? 'fallback' : 'nested')
      const { result, unmount } = renderHook(() => useSwarmApprovals(COORD_ID, snapshot))
      const approval = result.current.approvals[0]!
      expect(approval?.sessionId).toBe(WORKER_ID)
      unmount()
      const { replicas } = useThreadsStore.getState()
      const sessions = useSessionsStore.getState()
      const worker = replicas[WORKER_ID]!
      const parent = replicas[WORKER_2_ID]!.state!.session
      if (change === 'cycle' || change === 'broken') {
        parent.parentId = change === 'cycle' ? WORKER_ID : 'absent'
        sessions.upsertMany([{ ...sessions.byId[WORKER_2_ID]!, parentId: parent.parentId }])
      }
      if (change === 'other host')
        sessions.upsertMany([
          {
            ...sessions.byId[WORKER_2_ID]!,
            projectPath: 'kettu-host:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:/project',
          },
        ])
      if (change === 'other root') parent.swarm = { ...makeSnapshot(), swarmId: WORKER_2_ID }
      if (change === 'duplicate') parent.subagent = worker.state!.session.subagent
      if (change === 'stale') worker.stale = true
      if (change === 'killed') worker.state!.session.subagent!.swarmMember!.killed = true
      const open = vi.fn()
      await answerSwarmApproval(approval, true, COORD_ID, open)
      expect(answers).toEqual([])
      expect(open).toHaveBeenCalledOnce()
      expect(
        renderHook(() => useSwarmApprovals(COORD_ID, snapshot)).result.current.approvals,
      ).toEqual([])
    },
  )

  it.each(['working', 'killed'] as const)(
    'rejects a case collision with a %s member on the same lane',
    async (state) => {
      seedSwarm({ [WORKER_2_ID]: [makeTool({})] })
      const snapshot = useThreadsStore.getState().replicas[COORD_ID]!.state!.session.swarm!
      snapshot.members[2]!.name = ' Alpha '
      snapshot.members[1]!.name = 'gamma'
      const { result, unmount } = renderHook(() => useSwarmApprovals(COORD_ID, snapshot))
      const approval = result.current.approvals[0]!
      expect(approval.sessionId).toBe(WORKER_2_ID)
      unmount()
      snapshot.members[1]!.state = state
      snapshot.members[1]!.name = 'alpha'
      const open = vi.fn()
      await answerSwarmApproval(approval, true, COORD_ID, open)
      expect(answers).toEqual([])
      expect(open).toHaveBeenCalledOnce()
      expect(
        renderHook(() => useSwarmApprovals(COORD_ID, snapshot)).result.current.approvals,
      ).toEqual([])
    },
  )

  it('matches a unique structured name with the same key as its lane', () => {
    const snapshot = identifiedWorker('fallback')
    snapshot.members[1]!.name = ' Alpha '
    expect(
      renderHook(() => useSwarmApprovals(COORD_ID, snapshot)).result.current.approvals,
    ).toMatchObject([{ sessionId: WORKER_ID, memberName: ' Alpha ' }])
  })

  it('does not attach one session to two members', () => {
    seedSwarm({ [WORKER_ID]: [makeTool({})] })
    const snapshot = makeSnapshot()
    snapshot.members.push({ ...snapshot.members[1]!, name: 'another' })
    const { result } = renderHook(() => useSwarmApprovals(COORD_ID, snapshot))
    expect(result.current.approvals).toEqual([])
  })

  it.each(['binding', 'version'])('rechecks the %s before a quick response', async (change) => {
    const tool = makeTool({})
    seedSwarm({ [WORKER_ID]: [tool] })
    const snapshot = makeSnapshot()
    const { result, unmount } = renderHook(() => useSwarmApprovals(COORD_ID, snapshot))
    const approval = result.current.approvals[0]!
    expect(approval.approveOptionId).toBe('once')
    unmount()
    const sessions = useSessionsStore.getState()
    if (change === 'binding')
      sessions.upsertMany([{ ...sessions.byId[WORKER_ID]!, parentId: 'elsewhere' }])
    else
      useInboxRequestsStore.getState().setBucket(WORKER_ID, {
        signature: 'new',
        entries: [makeTool({ permission: { ...tool.permission!, version: 2 } })],
        askedAt: {},
        suggestions: [],
        loaded: true,
        error: null,
      })
    const open = vi.fn()
    await answerSwarmApproval(approval, true, COORD_ID, open)
    expect(answers).toEqual([])
    expect(open).toHaveBeenCalledOnce()
  })
})

describe('pickAllowOption safety boundaries', () => {
  it('returns allow_once for simple safe single-line commands and single-file reads', () => {
    expect(pickAllowOption(makeTool({}))?.id).toBe('once')
    const readTool = makeTool({
      toolKind: 'read',
      rawInput: undefined,
      locations: [{ path: '/repo/src/a.ts' }],
    })
    expect(pickAllowOption(readTool)?.id).toBe('once')
  })

  it('never falls back to allow_always when allow_once is absent', () => {
    const onlyAlways: PermissionOption[] = [
      { id: 'always', name: 'Always allow', kind: 'allow_always' },
      { id: 'deny', name: 'Deny', kind: 'reject_once' },
    ]
    const onlyAlwaysTool = makeTool({
      permission: { requestId: 'req-always', risk: 'safe', options: onlyAlways },
    })
    expect(pickAllowOption(onlyAlwaysTool)).toBeNull()
  })

  it('returns null for destructive, diff edits, multiline, and truncated asks', () => {
    const destTool = makeTool({
      rawInput: 'rm -rf /tmp/demo',
      permission: {
        requestId: 'req-dest',
        risk: 'destructive',
        options: [
          { id: 'once', name: 'Allow once', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    })
    expect(pickAllowOption(destTool)).toBeNull()

    const editTool = makeTool({
      toolKind: 'edit',
      rawInput: undefined,
      locations: [{ path: '/repo/a.ts' }],
      content: [{ type: 'diff', path: '/repo/a.ts', oldText: 'a', newText: 'b' }],
    })
    expect(pickAllowOption(editTool)).toBeNull()

    expect(pickAllowOption(makeTool({ rawInput: 'echo a\necho b' }))).toBeNull()
    expect(pickAllowOption(makeTool({ rawInput: 'echo a\n…' }))).toBeNull()
  })
})

describe('SwarmPane approval popover hardening', () => {
  it('shows Open session for complex asks inside ProtectedSurface', async () => {
    const authPath = `${PROJECT}/src/auth.ts`
    const editTool = makeTool({
      id: 'edit-1',
      toolKind: 'edit',
      title: 'Edit auth.ts',
      rawInput: undefined,
      locations: [{ path: authPath }],
      content: [{ type: 'diff', path: authPath, oldText: 'a', newText: 'b' }],
    })
    seedSwarm({ [WORKER_ID]: [editTool] })

    const { container } = render(<SwarmPane panel={COORD_ID} />)
    await settle()

    const waitingBlock = container.querySelector<HTMLButtonElement>(WAITING_BLOCK)!
    expect(waitingBlock).not.toBeNull()
    fireEvent.click(waitingBlock)
    await settle()

    // Popover must render inside a protected shadow surface.
    const primary = queryAllInProtected<HTMLButtonElement>('.ui-alc__btn--primary')[0]!
    expect(primary).toBeTruthy()
    expect(primary.textContent).toBe('Open session')
    expect(document.activeElement).not.toBe(primary)
    const shadow = primary.getRootNode() as ShadowRoot
    expect(shadow.activeElement).not.toBe(primary)

    // Clicking Open session opens the member session instead of approving inline.
    fireEvent.click(primary)
    await settle()
    expect(answers).toEqual([])
    const main = useViewStore.getState().main
    expect(main).toMatchObject({ kind: 'session', sessionId: WORKER_ID })
  })

  it('pauses approval clicks when another approval is settled elsewhere', async () => {
    const alphaTool = makeTool({
      id: 'e-alpha',
      rawInput: 'git status',
      permission: {
        requestId: 'req-alpha',
        risk: 'safe',
        options: [
          { id: 'once', name: 'Allow', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    })
    const betaTool = makeTool({
      id: 'e-beta',
      rawInput: 'git diff',
      permission: {
        requestId: 'req-beta',
        version: 42,
        risk: 'safe',
        options: [
          { id: 'once', name: 'Allow', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
    })
    seedSwarm({ [WORKER_ID]: [alphaTool], [WORKER_2_ID]: [betaTool] })

    const { container } = render(<SwarmPane panel={COORD_ID} />)
    await settle()

    const blocks = container.querySelectorAll<HTMLButtonElement>(WAITING_BLOCK)
    expect(blocks.length).toBe(2)
    fireEvent.click(blocks[1]!)
    await settle()

    // Alpha's request leaves elsewhere while Beta's popover is open.
    act(() => {
      seedSwarm({ [WORKER_ID]: [], [WORKER_2_ID]: [betaTool] })
    })
    await settle()

    const primary = queryAllInProtected<HTMLButtonElement>('.ui-alc__btn--primary')[0]!
    expect(primary.textContent).toBe('Approve')
    fireEvent.pointerDown(primary)
    fireEvent.click(primary, { detail: 1 })
    await settle()
    expect(answers).toEqual([])

    skipped += 650
    fireEvent.pointerDown(primary)
    fireEvent.click(primary, { detail: 1 })
    await settle()
    expect(answers).toEqual([{ requestId: 'req-beta', optionId: 'once', version: 42 }])
  })
})

describe('Swarm approval popover marks hidden characters', () => {
  it('marks RLO characters in commands shown in the Swarm popover', async () => {
    const hiddenTool = makeTool({ id: 'hidden-swarm', rawInput: 'echo \u202Ehidden' })
    seedSwarm({ [WORKER_ID]: [hiddenTool] })
    const { container } = render(<SwarmPane panel={COORD_ID} />)
    await settle()
    const block = container.querySelector<HTMLButtonElement>(WAITING_BLOCK)!
    fireEvent.click(block)
    await settle()
    const cmdText = queryAllInProtected('.ksw-ask__command')[0]?.textContent ?? ''
    expect(cmdText).toContain('[U+202E]')
  })
})

describe('Swarm pickAllowOption hidden text and read-file raw-params boundaries', () => {
  it('returns null when command, file path, or title contains hidden characters', () => {
    expect(pickAllowOption(makeTool({ rawInput: 'echo \u202Ehidden' }))).toBeNull()
    expect(pickAllowOption(makeTool({ rawInput: 'echo \u200Btail' }))).toBeNull()
    expect(
      pickAllowOption(
        makeTool({
          toolKind: 'read',
          rawInput: undefined,
          locations: [{ path: '/repo/src/\u202Eevil.ts' }],
        }),
      ),
    ).toBeNull()
    expect(pickAllowOption(makeTool({ title: 'Run \u202Ecmd' }))).toBeNull()
  })

  it('returns null for pathless reads, reads with unlisted rawInput paths, and MCP reads', () => {
    // Pathless read
    expect(
      pickAllowOption(
        makeTool({
          toolKind: 'read',
          title: 'Read file',
          locations: [],
          rawInput: undefined,
        }),
      ),
    ).toBeNull()

    // Read listing one file but rawInput names another path
    expect(
      pickAllowOption(
        makeTool({
          toolKind: 'read',
          title: 'Read file',
          locations: [{ path: '/repo/src/a.ts' }],
          rawInput: '{"file_path":"/etc/shadow"}',
        }),
      ),
    ).toBeNull()

    // MCP read even when one file is listed
    expect(
      pickAllowOption(
        makeTool({
          toolKind: 'read',
          title: 'mcp__fs__read',
          locations: [{ path: '/repo/src/a.ts' }],
          rawInput: '{"path":"/repo/src/a.ts"}',
        }),
      ),
    ).toBeNull()

    // Plain single-file read whose rawInput matches the listed file stays directly approvable
    expect(
      pickAllowOption(
        makeTool({
          toolKind: 'read',
          title: 'Read file',
          locations: [{ path: '/repo/src/a.ts' }],
          rawInput: '{"file_path":"/repo/src/a.ts"}',
        }),
      )?.id,
    ).toBe('once')
  })

  it('renders Open session instead of Approve when a command contains hidden characters', async () => {
    const hiddenTool = makeTool({ id: 'hidden-btn', rawInput: 'echo \u202Ehidden' })
    seedSwarm({ [WORKER_ID]: [hiddenTool] })
    const { container } = render(<SwarmPane panel={COORD_ID} />)
    await settle()

    fireEvent.click(container.querySelector<HTMLButtonElement>(WAITING_BLOCK)!)
    await settle()
    const primary = queryAllInProtected<HTMLButtonElement>('.ui-alc__btn--primary')[0]!
    expect(primary.textContent).toBe('Open session')
  })
})

describe('Swarm Open session clears maximized/narrow side panes and collapses BotSwarmDrawer', () => {
  it('exits sidePaneMaximized when opening a session from a maximized SwarmPane', async () => {
    const editTool = makeTool({
      id: 'edit-max',
      toolKind: 'edit',
      title: 'Edit app.ts',
      rawInput: undefined,
      locations: [{ path: `${PROJECT}/src/app.ts` }],
      content: [{ type: 'diff', path: `${PROJECT}/src/app.ts`, oldText: 'a', newText: 'b' }],
    })
    seedSwarm({ [WORKER_ID]: [editTool] })
    useViewStore.setState({
      sidePaneMaximized: true,
      sidePane: { [COORD_ID]: 'swarm', [WORKER_ID]: 'swarm' },
    })

    const { container } = render(<SwarmPane panel={COORD_ID} maximized />)
    await settle()

    fireEvent.click(container.querySelector<HTMLButtonElement>(WAITING_BLOCK)!)
    await settle()
    const primary = queryAllInProtected<HTMLButtonElement>('.ui-alc__btn--primary')[0]!
    expect(primary.textContent).toBe('Open session')
    fireEvent.click(primary)
    await settle()

    expect(useViewStore.getState().sidePaneMaximized).toBe(false)
    expect(useViewStore.getState().main).toMatchObject({ kind: 'session', sessionId: WORKER_ID })
    expect(useRevealStore.getState().target).toMatchObject({
      sessionId: WORKER_ID,
      entryId: 'edit-max',
    })
  })

  it('closes covering side pane when opening a session in a narrow window', async () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('max-width: 759px'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      }) as unknown as MediaQueryList) as typeof window.matchMedia

    try {
      const editTool = makeTool({
        id: 'edit-narrow',
        toolKind: 'edit',
        title: 'Edit app.ts',
        rawInput: undefined,
        locations: [{ path: `${PROJECT}/src/app.ts` }],
        content: [{ type: 'diff', path: `${PROJECT}/src/app.ts`, oldText: 'a', newText: 'b' }],
      })
      seedSwarm({ [WORKER_ID]: [editTool] })
      useViewStore.setState({
        sidePaneMaximized: false,
        sidePane: { [COORD_ID]: 'swarm', [WORKER_ID]: 'swarm' },
      })

      const { container } = render(<SwarmPane panel={COORD_ID} />)
      await settle()

      fireEvent.click(container.querySelector<HTMLButtonElement>(WAITING_BLOCK)!)
      await settle()
      fireEvent.click(queryAllInProtected<HTMLButtonElement>('.ui-alc__btn--primary')[0]!)
      await settle()

      const view = useViewStore.getState()
      expect(view.sidePaneMaximized).toBe(false)
      expect(view.sidePane[WORKER_ID]).toBeUndefined()
      expect(view.sidePane[COORD_ID]).toBeUndefined()
    } finally {
      window.matchMedia = originalMatchMedia
    }
  })

  it('opens the Bot chat and closes BotSwarmDrawer when target approval belongs to a Bot chat', async () => {
    const botId = 'release-bot'
    const chatId = 'bot-chat-main'
    const botSessionId = 'bot-main-session'
    const editTool = makeTool({
      id: 'bot-edit-1',
      toolKind: 'edit',
      title: 'Edit release.ts',
      rawInput: undefined,
      locations: [{ path: `${PROJECT}/src/release.ts` }],
      content: [{ type: 'diff', path: `${PROJECT}/src/release.ts`, oldText: 'a', newText: 'b' }],
    })
    const base = useSessionsStore.getState().byId['waiting']!
    const botSummary: SessionSummary = {
      ...base,
      id: botSessionId,
      acpSessionId: 'conv-bot',
      title: 'Release Bot chat',
      projectPath: PROJECT,
      permissionCount: 1,
      status: 'awaiting_permission',
      origin: 'bot_main',
      parentId: null,
      bot: { botId, role: 'main', chatId },
      updatedAt: 1_770_000_000_000,
    } as SessionSummary

    const botSnap: SwarmSnapshot = {
      ...makeSnapshot(),
      swarmId: botSessionId,
      members: [
        {
          name: 'coordinator',
          conversationId: 'conv-bot',
          sessionId: botSessionId,
          role: 'coordinator',
          state: 'waiting',
          model: null,
          workspaceMode: 'inherit',
          channels: ['general'],
          lastReadSeq: 0,
          lastPostSeq: 0,
        },
      ],
    }

    useBotsStore.setState((state) => ({
      byId: {
        ...state.byId,
        [botId]: {
          ...state.byId[botId]!,
          mainSessionId: botSessionId,
          chats: [
            {
              id: chatId,
              kind: 'main',
              title: 'Main chat',
              sessionId: botSessionId,
              archived: false,
              createdAt: 1_770_000_000_000,
              updatedAt: 1_770_000_000_000,
            },
          ],
        },
      },
      chatShown: { ...state.chatShown, [botId]: 'other-chat' },
    }))
    useSessionsStore.getState().upsertMany([botSummary])
    useThreadsStore.setState({
      replicas: {
        [botSessionId]: {
          status: 'ready',
          error: null,
          older: null,
          loadingOlder: false,
          olderFailure: null,
          gap: null,
          plan: null,
          state: {
            order: [editTool.id],
            byId: { [editTool.id]: editTool },
            session: {
              id: botSessionId,
              agentId: base.agentId,
              projectPath: PROJECT,
              status: 'awaiting_permission',
              origin: 'bot_main',
              parentId: null,
              title: 'Release Bot chat',
              commands: [],
              config: [],
              queue: [],
              turnStartedAt: 1_770_000_000_000 - 5_000,
              swarm: botSnap,
            },
          },
        },
      } as never,
    })

    const onClose = vi.fn()
    const hostRef = createRef<HTMLDivElement | null>()
    const { container } = render(
      <TooltipProvider>
        <div ref={hostRef}>
          <BotSwarmDrawer sessionId={botSessionId} containerRef={hostRef} onClose={onClose} />
        </div>
      </TooltipProvider>,
    )
    await vi.dynamicImportSettled()
    await settle()

    const waitingBlock = container.querySelector<HTMLButtonElement>(WAITING_BLOCK)!
    expect(waitingBlock).not.toBeNull()
    fireEvent.click(waitingBlock)
    await settle()

    const primary = queryAllInProtected<HTMLButtonElement>('.ui-alc__btn--primary')[0]!
    expect(primary.textContent).toBe('Open session')
    fireEvent.click(primary)
    await settle()

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(useViewStore.getState().main).toEqual({ kind: 'bot', botId })
    expect(useBotsStore.getState().chatShown[botId]).toBe(chatId)
    expect(useRevealStore.getState().target).toMatchObject({
      sessionId: botSessionId,
      entryId: 'bot-edit-1',
    })
  })
})

describe('Swarm multiline pretty-printed JSON read approvals', () => {
  it('approves single-file read with pretty-printed JSON path, limit, and offset', async () => {
    const readme = `${PROJECT}/README.md`
    const prettyJson = JSON.stringify({ path: readme, limit: 200, offset: 0 }, null, 2)
    const readTool = makeTool({
      id: 'read-pretty-json',
      toolKind: 'read',
      title: 'Read README.md',
      locations: [{ path: readme }],
      rawInput: prettyJson,
    })

    expect(pickAllowOption(readTool, PROJECT)?.id).toBe('once')

    seedSwarm({ [WORKER_ID]: [readTool] })
    const { container } = render(<SwarmPane panel={COORD_ID} />)
    await settle()

    fireEvent.click(container.querySelector<HTMLButtonElement>(WAITING_BLOCK)!)
    await settle()
    const primary = queryAllInProtected<HTMLButtonElement>('.ui-alc__btn--primary')[0]!
    expect(primary.textContent).toBe('Approve')
  })

  it('rejects pretty-printed JSON read when it carries an unlisted path or hidden characters', () => {
    const readme = `${PROJECT}/README.md`
    const withUnlisted = makeTool({
      toolKind: 'read',
      title: 'Read README.md',
      locations: [{ path: readme }],
      rawInput: JSON.stringify({ path: readme, target_file: '/etc/shadow', limit: 10 }, null, 2),
    })
    expect(pickAllowOption(withUnlisted, PROJECT)).toBeNull()

    const withHidden = makeTool({
      toolKind: 'read',
      title: 'Read README.md',
      locations: [{ path: readme }],
      rawInput: JSON.stringify({ path: readme, limit: 10, note: 'ok \u202Etail' }, null, 2),
    })
    expect(pickAllowOption(withHidden, PROJECT)).toBeNull()

    const nonJsonMultiline = makeTool({
      toolKind: 'read',
      title: 'Read README.md',
      locations: [{ path: readme }],
      rawInput: 'not-json-line-1\nline-2',
    })
    expect(pickAllowOption(nonJsonMultiline, PROJECT)).toBeNull()
  })
  it('preserves multiline newlines in SwarmAsk reason text instead of replacing them with ↵', async () => {
    const tool = makeTool({
      id: 'swarm-multiline-ask',
      toolKind: 'execute',
      title: 'Run checks',
      rawInput: 'pnpm test',
      permission: {
        requestId: 'req-swarm-ml',
        reason: 'Line one\nLine two',
        options: [
          { id: 'once', name: 'Allow once', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
        risk: 'safe',
      },
    })
    seedSwarm({ [WORKER_ID]: [tool] })
    const { container } = render(<SwarmPane panel={COORD_ID} />)
    await settle()

    fireEvent.click(container.querySelector<HTMLButtonElement>(WAITING_BLOCK)!)
    await settle()
    const why = queryAllInProtected<HTMLElement>('.ksw-ask__why')[0]!
    expect(why).toBeDefined()
    expect(why.textContent).toBe('Line one\nLine two')
    expect(why.textContent).not.toContain('↵')
  })
})

describe('Overview and Swarm share the current requests for a member', () => {
  const id = WORKER_ID
  const suggestionId = 'member-workflow'
  const state = useInboxRequestsStore.getState
  const bucket = () => state().bySession[id]
  const suggestion = () => useSuggestionsStore.getState().byId[suggestionId]
  const read = () => Promise.withResolvers<unknown>()

  function setup() {
    const reads: ReturnType<typeof read>[] = []
    const request = (method: string, params: RespondParams) => {
      if (method === 'permissions.respond') {
        answers.push(params)
        return Promise.reject(Object.assign(new Error('Request expired'), { code: 'not_found' }))
      }
      if (method !== 'sessions.requests' || params.sessionId !== id) return new Promise(() => {})
      const next = read()
      reads.push(next)
      return next.promise
    }
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(kettu, {
        get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
      }),
    })
    seedSwarm({ [id]: [makeTool({})] })
    const sessions = useSessionsStore.getState()
    const initial = { ...sessions.byId[id]!, turnStartedAt: 100 }
    sessions.setAll([sessions.byId[COORD_ID]!, initial])
    delete useThreadsStore.getState().replicas[id]
    return { initial, reads }
  }

  function change(
    summary: SessionSummary,
    permissionCount: number,
    archivedAt: number | null = null,
  ) {
    const next = { ...summary, permissionCount, archivedAt }
    act(() => {
      observeInboxSessionSummary(next)
      useSessionsStore.getState().upsert(next)
    })
  }

  function reply(entries: string[], title?: string) {
    return {
      entries: entries.map((id) => makeTool({ id })),
      suggestions: title
        ? [
            {
              id: suggestionId,
              sessionId: id,
              purpose: 'start',
              workflow: { name: title, locales: {} },
              title,
              answer: { kind: 'waiting' },
            },
          ]
        : [],
    }
  }

  function overview() {
    return renderHook(() =>
      useInboxRequests('en')
        .filter((item) => item.source === 'entry' && item.sessionId === id)
        .map((item) => item.key),
    )
  }

  afterEach(() => {
    useSuggestionsStore.setState({ byId: {} })
    vi.useRealTimers()
  })

  const member = () => renderHook(() => useSwarmApprovals(COORD_ID, makeSnapshot()))

  it.each(['overview', 'expired request'])('shares a fresh member read after %s', async (from) => {
    const { reads } = setup()
    const first = from === 'overview' ? null : member()
    const cards = renderHook(() => useInboxRequests('en'))
    const tool = makeTool({})
    const replace = async (index: number, requestId: string, rawInput: string) => {
      const permission = { ...tool.permission!, requestId }
      reads[index]!.resolve({ entries: [{ ...tool, permission, rawInput }] })
      await settle()
    }
    await settle()
    expect(reads).toHaveLength(1)
    await replace(0, 'A', 'git status')
    const left = first ?? member()
    const stale = left.result.current.approvals[0]!
    expect(stale.requestId).toBe('A')
    if (first) {
      await act(() => answerSwarmApproval(stale, false, COORD_ID, vi.fn()))
      await settle()
      expect(reads).toHaveLength(2)
    }
    const right = member()
    await settle()
    expect(reads).toHaveLength(2)
    await replace(1, 'B', 'git diff')
    for (const page of [left, right, member()]) {
      expect(page.result.current.approvals[0]?.requestId).toBe('B')
    }
    expect(cards.result.current).toMatchObject([
      { entry: { permission: { requestId: 'B' }, rawInput: 'git diff' } },
    ])
    await settle()
    expect(reads).toHaveLength(2)
    expect(answers.map((a) => a.requestId)).toEqual(first ? ['A'] : [])
  })

  it('shares a pending read across both pages at the same version', async () => {
    const { reads } = setup()
    const swarm = member()
    await settle()
    swarm.unmount()
    const { result } = overview()
    await settle()
    expect(reads).toHaveLength(1)
    reads[0]!.resolve(reply(['b'], 'New'))
    await settle()
    expect(result.current).toEqual([id + ':b'])
    expect(suggestion()?.title).toBe('New')
  })

  it.each(['success', 'error'])('keeps a replacement after a same-version %s', async (result) => {
    const { reads } = setup()
    const swarm = member()
    await settle()
    swarm.unmount()
    state().invalidateSession(id, { bumpVersion: false })
    const { result: cards } = overview()
    await settle()
    expect(reads).toHaveLength(2)
    reads[1]!.resolve(reply(['b'], 'New'))
    await settle()
    const latest = bucket()
    if (result === 'success') reads[0]!.resolve(reply(['a'], 'Old'))
    else reads[0]!.reject(new Error('Old error'))
    await settle()
    expect(cards.current).toEqual([id + ':b'])
    expect(suggestion()?.title).toBe('New')
    expect(bucket()).toBe(latest)
    expect(bucket()?.error).toBeNull()
  })

  it('retries after an older failure at the same version', async () => {
    const { reads } = setup()
    const swarm = member()
    await settle()
    swarm.unmount()
    state().invalidateSession(id, { bumpVersion: false })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { result } = overview()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => reads[1]!.reject(new Error('Offline')))
    await act(async () => reads[0]!.reject(new Error('Old error')))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(reads).toHaveLength(3)
    await act(async () => reads[2]!.resolve(reply(['retry'])))
    expect(result.current).toEqual([id + ':retry'])
    expect(bucket()?.error).toBeNull()
  })

  it.each(['success', 'error'])('ignores a late Swarm %s after leaving', async (result) => {
    const { initial, reads } = setup()
    const swarm = member()
    await settle()
    expect(reads).toHaveLength(1)
    swarm.unmount()
    change(initial, 2)
    const { result: cards } = overview()
    await settle()
    expect(reads).toHaveLength(2)
    reads[1]!.resolve(reply(['a', 'b'], 'New'))
    await settle()
    const latest = bucket()
    if (result === 'success') reads[0]!.resolve(reply(['a'], 'Old'))
    else reads[0]!.reject(new Error('Old error'))
    await settle()
    expect([...cards.current].sort()).toEqual([id + ':a', id + ':b'])
    expect(suggestion()?.title).toBe('New')
    expect(bucket()).toBe(latest)
    expect(bucket()?.error).toBeNull()
  })

  it('keeps the latest of three reversed reads and hides the answer until confirmed', async () => {
    const { initial, reads } = setup()
    observeInboxSessionSummary(initial)
    const swarm = member()
    await settle()
    swarm.unmount()
    markRequestAnsweredOptimistic(id, id + ':a', 'a')
    change(initial, 2)
    const { result } = overview()
    await settle()
    change(initial, 1)
    await settle()
    expect(reads).toHaveLength(3)
    expect(state().answeredOptimistic[id + ':a']).toBeDefined()
    reads[2]!.resolve(reply(['b']))
    await settle()
    expect(state().answeredOptimistic[id + ':a']).toBeUndefined()
    expect(result.current).toEqual([id + ':b'])
    reads[1]!.resolve(reply(['a', 'b'], 'Older'))
    await settle()
    reads[0]!.resolve(reply(['a'], 'Oldest'))
    await settle()
    expect(result.current).toEqual([id + ':b'])
    expect(suggestion()).toBeUndefined()
  })

  it.each(['archive', 'zero'])('invalidates a Swarm-only read on %s', async (reason) => {
    const { initial, reads } = setup()
    const swarm = member()
    await settle()
    swarm.unmount()
    if (reason === 'archive') change(initial, 1, 300)
    else change(initial, 0)
    reads[0]!.resolve(reply(['a'], 'Old'))
    await settle()
    expect(bucket()).toBeUndefined()
    expect(suggestion()).toBeUndefined()
  })

  it('does not start another read while a cleared summary awaits its frame', async () => {
    const { initial, reads } = setup()
    member()
    await settle()
    const cleared = { ...initial, permissionCount: 0 }
    act(() => observeInboxSessionSummary(cleared))
    const version = state().versions[id]
    expect(version).toBe(1)
    act(() => observeInboxSessionSummary(cleared))
    await settle()
    expect(state().versions[id]).toBe(version)
    expect(reads).toHaveLength(1)
    act(() => useSessionsStore.getState().upsert(cleared))
    reads[0]!.reject(new Error('Old error'))
    await settle()
    expect(bucket()).toBeUndefined()
  })

  it('retries a current failure and rejects a stale write at the shared store', async () => {
    const { reads } = setup()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { result } = overview()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => reads[0]!.reject(new Error('Offline')))
    const error = bucket()!
    expect(error.error).toContain('Offline')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    await act(async () => reads[1]!.resolve(reply(['retry'])))
    act(() => state().setBucket(id, error))
    expect(result.current).toEqual([id + ':retry'])
    expect(bucket()?.error).toBeNull()
  })
})

describe('Swarm approvals reconcile host requests with local replicas in both arrival orders', () => {
  function makeSshExec(id: string, command: string, phase: SshExecPhase): SshExecEntry {
    return {
      kind: 'ssh_exec',
      id,
      targets: [
        { id: 'srv-1', alias: 'web-1', endpoint: 'ops@web-1.example', tier: 'standard' },
        { id: 'srv-2', alias: 'web-2', endpoint: 'ops@web-2.example', tier: 'standard' },
      ],
      command,
      hasProduction: false,
      highRiskMatches: [],
      defaultCanary: true,
      canaryTargetAlias: 'web-1',
      fullAccessOverride: false,
      expiresAt: null,
      phase,
      outcome: null,
      after: null,
    }
  }

  it.each(['success', 'failure'])(
    'ignores same-count swarm %s after an overview read',
    async (scenario) => {
      const old = makeTool({})
      const fresh = makeTool({ permission: { ...old.permission!, version: 2 } })
      seedSwarm({ [WORKER_ID]: [old] })
      const summary = useSessionsStore.getState().byId[WORKER_ID]!
      const store = useInboxRequestsStore.getState
      store().invalidateSession(WORKER_ID)
      const delayed = Promise.withResolvers<unknown>()
      const read = vi
        .fn()
        .mockReturnValueOnce(delayed.promise)
        .mockResolvedValue({ entries: [fresh] })
      const request = (method: string) =>
        method === 'sessions.requests' ? read() : new Promise(() => {})
      Object.defineProperty(window, 'kettu', {
        configurable: true,
        value: new Proxy(kettu, {
          get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
        }),
      })
      const receive = vi.spyOn(useSuggestionsStore.getState(), 'receive')
      const page = render(<SwarmThreadApprovals sessionId={COORD_ID} />)
      await settle()
      page.unmount()
      // A replacement at the same version must supersede the shared read.
      store().invalidateSession(WORKER_ID, { bumpVersion: false })
      function Overview() {
        useInboxRequests('en', [summary])
        return null
      }
      const overview = render(<Overview />)
      await settle()
      expect(read).toHaveBeenCalledTimes(2)
      expect(store().bySession[WORKER_ID]?.entries).toEqual([fresh])
      overview.unmount()
      if (scenario === 'failure') delayed.reject(new Error('late'))
      else
        delayed.resolve({
          entries: [old],
          suggestions: [{ id: 'old', answer: { kind: 'waiting' } }],
        })
      await settle()
      expect(receive).not.toHaveBeenCalled()
      expect(store().bySession[WORKER_ID]).toMatchObject({ entries: [fresh], error: null })
    },
  )

  it.each(['overview', 'swarm', 'answered elsewhere'])(
    'withdraws the exact permission after %s answers',
    async (path) => {
      const tool = makeTool({})
      seedSwarm({ [WORKER_ID]: [tool] })
      if (path === 'answered elsewhere') {
        const request = (method: string) =>
          method === 'permissions.respond'
            ? Promise.reject({ code: 'not_found', data: { reason: 'already_answered' } })
            : new Promise(() => {})
        Object.defineProperty(window, 'kettu', {
          configurable: true,
          value: new Proxy(kettu, {
            get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
          }),
        })
      }
      const snapshot = makeSnapshot()
      const { result } = renderHook(() => useSwarmApprovals(COORD_ID, snapshot))
      const original = result.current.approvals[0]!
      const open = vi.fn()
      await act(async () => {
        if (path === 'overview')
          dismissStaleRequest(WORKER_ID, original.entryId, original.requestId!, original.version)
        else await answerSwarmApproval(original, true, COORD_ID, open)
      })
      expect(open).not.toHaveBeenCalled()
      expect(result.current.approvals).toEqual([])
      const store = useInboxRequestsStore.getState
      const reply = (entries: ThreadEntry[], suggestions: WorkflowSuggestion[] = []) => {
        const version = store().versions[WORKER_ID] ?? 0
        act(() =>
          store().setBucket(WORKER_ID, {
            signature: `swarm:1:${version}`,
            version,
            entries,
            askedAt: {},
            suggestions,
            loaded: true,
            error: null,
          }),
        )
      }
      reply([])
      expect(result.current.approvals).toEqual([])
      await answerSwarmApproval(original, true, COORD_ID, open)
      expect(open).toHaveBeenCalledOnce()
      expect(answers).toHaveLength(path === 'swarm' ? 1 : 0)
      reply([], [workflowRequest()])
      expect(result.current.approvals).toMatchObject([
        { entryId: 'pending', approveOptionId: null },
      ])
      const next = makeTool({ permission: { ...tool.permission!, version: 2 } })
      reply([next])
      expect(result.current.approvals).toMatchObject([
        { entryId: tool.id, version: 2, approveOptionId: 'once' },
      ])
    },
  )

  it('does not invent a pending approval after an empty host reply', () => {
    seedSwarm({ [WORKER_ID]: [makeTool({})] })
    const { replicas } = useThreadsStore.getState()
    delete replicas[WORKER_ID]
    const store = useInboxRequestsStore.getState()
    const version = store.versions[WORKER_ID] ?? 0
    store.setBucket(WORKER_ID, {
      signature: `swarm:1:${version}`,
      version,
      entries: [],
      askedAt: {},
      suggestions: [],
      loaded: true,
      error: null,
    })
    const { result } = renderHook(() => useSwarmApprovals(COORD_ID, makeSnapshot()))
    expect(result.current.approvals).toEqual([])
  })

  it.each(['request', 'version'])(
    'shows and rechecks a replacement %s after dismissal and failed detail refresh on reconnect',
    async (change) => {
      const old = makeTool({ permission: { ...makeTool({}).permission!, version: 1 } })
      const next = makeTool({
        rawInput: 'git diff',
        permission: {
          ...old.permission!,
          ...(change === 'request' ? { requestId: 'req-2' } : { version: 2 }),
        },
      })
      seedSwarm({ [WORKER_ID]: [old] })
      const summary = useSessionsStore.getState().byId[WORKER_ID]!
      const read = vi
        .fn()
        .mockResolvedValueOnce({ entries: [old] })
        .mockResolvedValue({ entries: [next] })
      const request = (method: string) =>
        method === 'sessions.requests' ? read() : new Promise(() => {})
      Object.defineProperty(window, 'kettu', {
        configurable: true,
        value: new Proxy(kettu, {
          get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
        }),
      })
      const store = useInboxRequestsStore.getState
      store().invalidateSession(WORKER_ID)
      const { result } = renderHook(() => useInboxRequests('en', [summary]))
      await settle()
      const previous = result.current[0]!
      if (previous.source !== 'entry') throw new Error('Missing original request')
      act(() =>
        dismissStaleRequest(WORKER_ID, old.id, old.permission!.requestId, old.permission!.version),
      )
      await settle()
      act(() => {
        useThreadsStore.setState((s) => ({
          replicas: {
            ...s.replicas,
            [WORKER_ID]: {
              ...s.replicas[WORKER_ID]!,
              status: 'error',
              error: 'refresh failed',
              stale: true,
            },
          },
        }))
        inboxHostOpened(null)
      })
      await settle()
      expect(read).toHaveBeenCalledTimes(3)
      expect(store().bySession[WORKER_ID]?.entries).toEqual([next])
      expect(result.current).toMatchObject([{ source: 'entry', entry: next }])
      const current = result.current[0]!
      if (current.source !== 'entry') throw new Error('Missing replacement')
      expect(isCurrentRequest(current)).toBe(true)
      expect(isCurrentRequest(previous)).toBe(false)
      const snapshot = makeSnapshot()
      const swarm = renderHook(() => useSwarmApprovals(COORD_ID, snapshot))
      expect(swarm.result.current.approvals).toMatchObject([
        { requestId: next.permission!.requestId, version: next.permission!.version },
      ])
    },
  )

  function mockInboxReads(localRead: () => unknown, remoteRead: (hostId: string) => unknown) {
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(kettu, {
        get(known, key) {
          if (key === 'agents')
            return {
              request: (method: string) =>
                method === 'sessions.requests' ? localRead() : undefined,
            }
          if (key === 'hosts')
            return {
              ...known.hosts,
              request: (id: string, method: string) =>
                method === 'sessions.requests' ? remoteRead(id) : undefined,
            }
          return Reflect.get(known, key)
        },
      }),
    })
  }

  function progress(item: WorkflowSuggestion, answer: WorkflowSuggestion['answer']) {
    const event = { ...item, answer }
    act(() => {
      useSuggestionsStore.getState().receive(event)
      useInboxRequestsStore.getState().receiveSuggestion(event)
    })
  }

  it.each(['with a tool', 'alone'])(
    'restores a start reconsidered offline %s on reconnect',
    async (scenario) => {
      const tool = makeTool({})
      seedSwarm({ [WORKER_ID]: [tool] })
      const sessions = useSessionsStore.getState()
      const remote = {
        ...sessions.byId[WORKER_ID]!,
        id: `kettu-host:studio:${WORKER_ID}`,
        projectPath: 'kettu-host:studio:/project',
        permissionCount: 2,
      }
      sessions.upsert(remote)
      const waiting = { ...workflowRequest(), sessionId: remote.id }
      const read = vi
        .fn()
        .mockResolvedValueOnce({ entries: [tool], suggestions: [waiting] })
        .mockResolvedValueOnce({ entries: [tool], suggestions: [] })
        .mockResolvedValue({ entries: scenario === 'alone' ? [] : [tool], suggestions: [waiting] })
      mockInboxReads(vi.fn(), read)
      const { result, rerender } = renderHook((summary) => useInboxRequests('en', [summary]), {
        initialProps: remote,
      })
      await settle()
      expect(result.current).toHaveLength(2)
      progress(waiting, { kind: 'starting', items: [] })
      progress(waiting, { kind: 'started', taskId: 'task', items: [] })
      const remaining = { ...remote, permissionCount: 1 }
      act(() => {
        observeInboxSessionSummary(remaining)
        sessions.upsert(remaining)
        rerender(remaining)
      })
      await settle()
      expect(result.current).toMatchObject([{ entryId: tool.id }])
      expect(read).toHaveBeenCalledTimes(2)
      // The list is restored without replaying the missed waiting event.
      const restored = scenario === 'alone' ? remaining : remote
      await act(async () => {
        sessions.setAll([restored], 'studio')
        await Promise.resolve()
        inboxHostOpened('studio')
        rerender(restored)
      })
      await settle()
      expect(read).toHaveBeenCalledTimes(3)
      expect(result.current).toContainEqual(
        expect.objectContaining({ source: 'suggestion', suggestion: waiting }),
      )
      expect(result.current).toHaveLength(restored.permissionCount)
      if (scenario !== 'alone')
        expect(result.current).toContainEqual(expect.objectContaining({ entryId: tool.id }))
    },
  )

  it.each(['another entry', 'the same entry'])(
    'keeps the current approval on %s when a slow read receives progress',
    async (scenario) => {
      const old = makeTool({})
      const same = scenario === 'the same entry'
      const fresh = makeTool({
        id: same ? old.id : 'other',
        permission: { ...old.permission!, requestId: 'req-2' },
      })
      seedSwarm({ [WORKER_ID]: [old] })
      const summary = useSessionsStore.getState().byId[WORKER_ID]!
      const slow = Promise.withResolvers<unknown>()
      const read = vi
        .fn()
        .mockResolvedValueOnce({ entries: [old] })
        .mockResolvedValueOnce({ entries: [fresh] })
        .mockReturnValueOnce(slow.promise)
        .mockReturnValue(new Promise(() => {}))
      mockInboxReads(read, vi.fn())
      const mount = () => renderHook(() => useInboxRequests('en', [summary]))
      const original = mount()
      await settle()
      const prior = original.result.current[0]!
      if (prior.source !== 'entry') throw new Error('Missing original request')
      original.unmount()
      Object.assign(useThreadsStore.getState().replicas[WORKER_ID]!, {
        status: 'error',
        error: 'refresh failed',
        stale: true,
      })
      if (same) dismissStaleRequest(WORKER_ID, old.id, old.permission!.requestId)
      const loaded = mount()
      await settle()
      expect(loaded.result.current).toMatchObject([{ entry: fresh }])
      expect(isCurrentRequest(prior)).toBe(false)
      loaded.unmount()
      const { result } = mount()
      await settle()
      expect(read).toHaveBeenCalledTimes(3)
      progress(workflowRequest(), { kind: 'starting', items: [] })
      await settle()
      expect(result.current).toMatchObject([{ entry: fresh }])
      expect(isCurrentRequest(prior)).toBe(false)
      slow.resolve({ entries: [fresh], suggestions: [workflowRequest()] })
      await settle()
      expect.soft(isCurrentRequest(prior)).toBe(false)
      expect.soft(result.current).toMatchObject([{ entry: fresh }])
      expect(read).toHaveBeenCalledTimes(3)
    },
  )

  it.each([
    ['overview', 'another entry'],
    ['overview', 'the same entry'],
    ['session', 'another entry'],
    ['session', 'the same entry'],
  ])('keeps the current approval in %s on %s when the waiting count falls', async (view, entry) => {
    const old = makeTool({})
    const same = entry === 'the same entry'
    const fresh = makeTool({
      id: same ? old.id : 'other',
      permission: { ...old.permission!, requestId: 'req-2' },
    })
    seedSwarm({ [WORKER_ID]: [old] })
    const sessions = useSessionsStore.getState()
    const one = sessions.byId[WORKER_ID]!
    const two = { ...one, permissionCount: 2 }
    useSessionsStore.setState({ byId: { [WORKER_ID]: one } })
    const waiting = workflowRequest()
    const slow = Promise.withResolvers<unknown>()
    const read = vi
      .fn()
      .mockResolvedValueOnce({ entries: [old] })
      .mockResolvedValueOnce({ entries: [fresh], suggestions: [waiting] })
      .mockReturnValue(slow.promise)
    mockInboxReads(read, vi.fn())
    const { result, rerender } = renderHook(
      (summary) => useInboxRequests('en', view === 'session' ? [summary] : undefined),
      { initialProps: one },
    )
    await settle()
    const prior = result.current[0]!
    if (prior.source !== 'entry') throw new Error('Missing original request')
    act(() => {
      Object.assign(useThreadsStore.getState().replicas[WORKER_ID]!, {
        status: 'error',
        error: 'refresh failed',
        stale: true,
      })
      if (same) dismissStaleRequest(WORKER_ID, old.id, old.permission!.requestId)
      observeInboxSessionSummary(two)
      sessions.upsert(two)
      rerender(two)
    })
    await settle()
    expect(result.current).toHaveLength(2)
    expect(result.current).toContainEqual(expect.objectContaining({ entry: fresh }))
    expect(result.current).toContainEqual(expect.objectContaining({ suggestion: waiting }))
    expect(isCurrentRequest(prior)).toBe(false)
    progress(waiting, { kind: 'starting', items: [] })
    act(() => {
      observeInboxSessionSummary(one)
      sessions.upsert(one)
      rerender(one)
    })
    await settle()
    expect(read).toHaveBeenCalledTimes(3)
    expect.soft(isCurrentRequest(prior)).toBe(false)
    expect.soft(result.current).toMatchObject([{ entry: fresh }])
    slow.resolve({ entries: [fresh] })
    await settle()
    expect(isCurrentRequest(prior)).toBe(false)
    expect(result.current).toMatchObject([{ entry: fresh }])
  })

  it.each([1, 7])(
    'keeps the other host reading during seven progress events for %i suggestions',
    async (count) => {
      const tool = makeTool({})
      seedSwarm({ [WORKER_ID]: [tool] })
      const local = useSessionsStore.getState().byId[WORKER_ID]!
      const remote = {
        ...local,
        id: `kettu-host:studio:${WORKER_ID}`,
        projectPath: 'kettu-host:studio:/project',
      }
      useSessionsStore.getState().upsertMany([remote])
      useThreadsStore.setState({ replicas: {} })
      const suggestions = Array.from({ length: count }, (_, i) => ({
        ...workflowRequest(),
        id: `wfs-progress-${i}`,
      }))
      const first = Promise.withResolvers<unknown>()
      const localRead = vi.fn().mockReturnValue(first.promise)
      const remoteRead = vi.fn().mockResolvedValue({ entries: [makeTool({ id: 'remote' })] })
      mockInboxReads(localRead, remoteRead)
      const { result, rerender } = renderHook((sessions) => useInboxRequests('en', sessions), {
        initialProps: [local],
      })
      await settle()
      expect(localRead).toHaveBeenCalledOnce()
      for (let i = 0; i < 7; i++) {
        progress(suggestions[i % count]!, { kind: 'starting', items: [] })
        await settle()
      }
      rerender([local, remote])
      await settle()
      expect.soft(remoteRead).toHaveBeenCalledWith('studio')
      expect.soft(localRead).toHaveBeenCalledOnce()
      expect(result.current).toContainEqual(
        expect.objectContaining({ sessionId: remote.id, entryId: 'remote' }),
      )
      for (const item of suggestions) progress(item, { kind: 'started', taskId: 'task', items: [] })
      await settle()
      first.resolve({ entries: [tool], suggestions })
      await settle()
      expect(localRead).toHaveBeenCalledOnce()
      expect(remoteRead).toHaveBeenCalledOnce()
      expect(result.current).toHaveLength(2)
      expect(result.current).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sessionId: local.id, entryId: tool.id }),
          expect.objectContaining({ sessionId: remote.id, entryId: 'remote' }),
        ]),
      )
      for (const item of suggestions)
        expect(useSuggestionsStore.getState().byId[item.id]?.answer.kind).toBe('started')
    },
  )

  it('keeps the remaining tool from the first read during workflow progress', async () => {
    const tool = makeTool({})
    seedSwarm({ [WORKER_ID]: [tool] })
    const summary = useSessionsStore.getState().byId[WORKER_ID]!
    delete useThreadsStore.getState().replicas[WORKER_ID]
    const store = useInboxRequestsStore.getState
    store().invalidateSession(WORKER_ID)
    const first = Promise.withResolvers<unknown>()
    const read = vi.fn().mockReturnValue(first.promise)
    mockInboxReads(read, vi.fn())
    const { result } = renderHook(() => useInboxRequests('en', [summary]))
    await settle()
    expect(read).toHaveBeenCalledOnce()
    const started: WorkflowSuggestion = {
      ...workflowRequest(),
      answer: { kind: 'started', taskId: 'task', items: [] },
    }
    act(() => store().receiveSuggestion(started))
    await settle()
    first.resolve({ entries: [tool], suggestions: [workflowRequest()] })
    await settle()
    expect(read).toHaveBeenCalledOnce()
    expect(result.current).toMatchObject([{ entryId: tool.id }])
    expect(store().bySession[WORKER_ID]).toMatchObject({ entries: [tool], suggestions: [] })
    act(() => store().receiveSuggestion(started))
    await settle()
    expect(read).toHaveBeenCalledOnce()
  })

  it('dismisses only the answered version after the count drops before its receipt', () => {
    const old = makeTool({})
    const next = makeTool({ id: 'next' })
    seedSwarm({ [WORKER_ID]: [old, next] })
    const summary = useSessionsStore.getState().byId[WORKER_ID]!
    observeInboxSessionSummary(summary)
    const store = useInboxRequestsStore.getState
    store().setBucket(WORKER_ID, {
      signature: 'old',
      version: store().versions[WORKER_ID] ?? 0,
      entries: [old, next],
      askedAt: {},
      suggestions: [],
      loaded: true,
      error: null,
    })
    observeInboxSessionSummary({ ...summary, permissionCount: 1 })
    dismissStaleRequest(WORKER_ID, old.id, old.permission!.requestId)
    const bucket = store().bySession[WORKER_ID]!
    expect(bucket.entries).toEqual([next])
    expect(isDismissed(old, bucket.dismissed)).toBe(true)
    expect(
      isDismissed(makeTool({ permission: { ...old.permission!, version: 2 } }), bucket.dismissed),
    ).toBe(false)
  })

  it.each(['success', 'failure', 'zero', 'archived'])(
    'ignores a late swarm reply after %s',
    async (scenario) => {
      const old = makeTool({ id: 'old' })
      seedSwarm({ [WORKER_ID]: [old] })
      const summary = useSessionsStore.getState().byId[WORKER_ID]!
      observeInboxSessionSummary(summary)
      // Other fixtures leave their version-zero host calls pending.
      useInboxRequestsStore.getState().invalidateSession(WORKER_ID)
      const reply = Promise.withResolvers<unknown>()
      const request = vi.fn((method: string) =>
        method === 'sessions.requests' ? reply.promise : new Promise(() => {}),
      )
      Object.defineProperty(window, 'kettu', {
        configurable: true,
        value: new Proxy(kettu, {
          get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
        }),
      })
      const receive = vi.spyOn(useSuggestionsStore.getState(), 'receive')
      const page = render(<SwarmThreadApprovals sessionId={COORD_ID} />)
      await settle()
      page.unmount()
      expect(request.mock.calls.some(([method]) => method === 'sessions.requests')).toBe(true)
      const store = useInboxRequestsStore.getState
      const version = store().versions[WORKER_ID] ?? 0
      const gone = scenario === 'zero' || scenario === 'archived'
      observeInboxSessionSummary({
        ...summary,
        permissionCount: scenario === 'zero' ? 0 : 2,
        archivedAt: scenario === 'archived' ? Date.now() : null,
      })
      const fresh = {
        signature: 'overview',
        version: store().versions[WORKER_ID] ?? 0,
        entries: [old, makeTool({ id: 'new' })],
        askedAt: {},
        suggestions: [],
        loaded: true,
        error: null,
      }
      if (!gone) store().setBucket(WORKER_ID, fresh)
      if (scenario === 'failure') reply.reject(new Error('old error'))
      else
        reply.resolve({ entries: [old], suggestions: [{ id: 'old', answer: { kind: 'waiting' } }] })
      await settle()
      expect(receive).not.toHaveBeenCalled()
      expect(store().bySession[WORKER_ID]?.signature).toBe(gone ? undefined : 'overview')
      expect(store().versions[WORKER_ID]).toBe(gone ? version + 1 : version)
    },
  )

  it('keeps the latest 1-2-1 snapshot and outstanding optimistic answers', async () => {
    const old = makeTool({ id: 'old' })
    seedSwarm({ [WORKER_ID]: [old] })
    const sessions = useSessionsStore.getState()
    const one = sessions.byId[WORKER_ID]!
    const two = { ...one, permissionCount: 2 }
    const store = useInboxRequestsStore.getState
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    const last = Promise.withResolvers<unknown>()
    const read = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(last.promise)
    mockInboxReads(read, vi.fn())
    observeInboxSessionSummary(one)
    const { rerender } = renderHook((summary) => useInboxRequests('en', [summary]), {
      initialProps: one,
    })
    await settle()
    const key = WORKER_ID + ':old'
    act(() => markRequestAnsweredOptimistic(WORKER_ID, key, 'old'))
    for (const summary of [two, one]) {
      act(() => {
        observeInboxSessionSummary(summary)
        sessions.upsert(summary)
        rerender(summary)
      })
      await settle()
    }
    expect(read).toHaveBeenCalledTimes(3)
    expect(store().answeredOptimistic[key]).toBeDefined()
    last.resolve({ entries: [old] })
    await settle()
    const latest = store().bySession[WORKER_ID]
    expect(latest).toMatchObject({ entries: [old], loaded: true, error: null })
    second.resolve({ entries: [] })
    first.reject(new Error('stale'))
    await settle()
    expect(store().bySession[WORKER_ID]).toBe(latest)
    expect(store().answeredOptimistic[key]).toBeDefined()
  })

  function mockWorkerRequests(entries: ThreadEntry[]) {
    const request = (method: string, params: Record<string, unknown>) => {
      if (method === 'sessions.requests' && params.sessionId === WORKER_ID) {
        return Promise.resolve({
          entries,
          askedAt: Object.fromEntries(entries.map((entry, idx) => [entry.id, 1_000 + idx * 100])),
          suggestions: [],
        })
      }
      return new Promise(() => {})
    }
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(kettu, {
        get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
      }),
    })
  }

  it('includes host pending_rollout ssh_exec when worker replica is stale at canary_running alongside another approval', async () => {
    const tool = makeTool({ id: 'tool-1', rawInput: 'git status' })
    const staleCanary = makeSshExec('ssh-1', 'systemctl restart api', 'canary_running')
    const freshRollout = makeSshExec('ssh-1', 'systemctl restart api', 'pending_rollout')
    seedSwarm({ [WORKER_ID]: [tool, staleCanary] })
    mockWorkerRequests([tool, freshRollout])

    const { container } = render(<SwarmThreadApprovals sessionId={COORD_ID} />)
    await settle()

    const titles = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(titles).toHaveLength(2)
    expect(titles.some((text) => text?.includes('systemctl restart api'))).toBe(true)
  })

  it('prefers newer local worker replica over stale host pending ssh_exec', async () => {
    const tool = makeTool({ id: 'tool-1', rawInput: 'git status' })
    const stalePending = makeSshExec('ssh-1', 'systemctl restart api', 'pending_exec')
    const liveCanary = makeSshExec('ssh-1', 'systemctl restart api', 'canary_running')
    seedSwarm({ [WORKER_ID]: [tool, liveCanary] })
    mockWorkerRequests([tool, stalePending])

    const { container } = render(<SwarmThreadApprovals sessionId={COORD_ID} />)
    await settle()

    const titles = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(titles).toHaveLength(1)
    expect(titles.some((text) => text?.includes('systemctl restart api'))).toBe(false)
  })

  it('skips stale worker replica cards after reconnect until a fresh snapshot lands', async () => {
    const oldTool = makeTool({ id: 'tool-old', rawInput: 'git status' })
    const keepTool = makeTool({ id: 'tool-keep', rawInput: 'git diff' })
    const liveTool = makeTool({ id: 'tool-live', rawInput: 'git log -1' })

    const makeWorkerSnap = (
      entries: ThreadEntry[],
      seq: number,
      epoch: string,
    ): SessionSnapshot => ({
      session: {
        id: WORKER_ID,
        agentId: 'codex',
        projectPath: PROJECT,
        acpSessionId: null,
        status: 'awaiting_permission',
        origin: 'subagent',
        parentId: COORD_ID,
        title: '@alpha',
        commands: [],
        config: [],
        usage: null,
        error: null,
        turnStartedAt: 1_770_000_000_000 - 10_000,
        turnStartUsed: null,
        createdAt: 1_770_000_000_000 - 20_000,
        updatedAt: 1_770_000_000_000,
        subagent: null,
        routine: null,
        queue: [],
        queuePaused: false,
      },
      entries,
      seq,
      epoch,
      older: null,
      plan: null,
    })

    let resolveSnapshot = null as ((value: SessionSnapshot) => void) | null
    let hostEntries: ThreadEntry[] = [oldTool, keepTool]
    let snapshotMode: 'initial' | 'pending' = 'initial'

    const request = (method: string, params: Record<string, unknown>) => {
      if (method === 'sessions.requests' && params.sessionId === WORKER_ID) {
        return Promise.resolve({
          entries: hostEntries,
          askedAt: Object.fromEntries(
            hostEntries.map((entry, idx) => [entry.id, 1_000 + idx * 100]),
          ),
          suggestions: [],
        })
      }
      if (
        (method === 'sessions.open' || method === 'sessions.snapshot') &&
        params.sessionId === WORKER_ID
      ) {
        if (snapshotMode === 'initial') {
          return Promise.resolve(makeWorkerSnap([oldTool, keepTool], 1, 'epoch-1'))
        }
        return new Promise<SessionSnapshot>((resolve) => {
          resolveSnapshot = resolve
        })
      }
      if (method === 'sessions.watch') return Promise.resolve(undefined)
      return new Promise(() => {})
    }
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(kettu, {
        get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
      }),
    })

    seedSwarm({ [WORKER_ID]: [oldTool, keepTool] })
    // Replace worker replica with a tracked focusSession replica so rewatchAll refreshes it.
    useThreadsStore.setState((s) => {
      const next = { ...s.replicas }
      delete next[WORKER_ID]
      return { replicas: next }
    })
    await focusSession(WORKER_ID)
    await settle()

    const { container } = render(<SwarmThreadApprovals sessionId={COORD_ID} />)
    await settle()

    const beforeTitles = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(beforeTitles).toHaveLength(2)

    // Reconnect: oldTool was approved elsewhere; host requests returns only keepTool while the
    // worker's snapshot refresh is still in flight.
    hostEntries = [keepTool]
    snapshotMode = 'pending'
    const workerSummary = useSessionsStore.getState().byId[WORKER_ID]!
    act(() => {
      inboxHostOpened(null)
      rewatchAll((id) => id === WORKER_ID)
      useSessionsStore.getState().upsert({ ...workerSummary, permissionCount: 1 })
    })
    await settle()

    const afterReconnectTitles = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(afterReconnectTitles).toHaveLength(1)
    expect(afterReconnectTitles[0]).toContain('git diff')

    // Once the fresh snapshot lands, a newly arriving live worker card supplements immediately.
    await act(async () => {
      resolveSnapshot?.(makeWorkerSnap([keepTool], 2, 'epoch-2'))
      await settle()
    })
    act(() => {
      receiveBatch({
        sessionId: WORKER_ID,
        epoch: 'epoch-2',
        seq: 3,
        patches: [{ op: 'entry.add', entry: liveTool }],
      })
      flushFrame('all')
    })
    await settle()

    const afterFreshTitles = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(afterFreshTitles).toHaveLength(2)
    expect(afterFreshTitles.some((text) => text?.includes('git log -1'))).toBe(true)
  })

  it('falls back to a stale worker replica when sessions.requests fails', async () => {
    const keepTool = makeTool({ id: 'tool-keep', rawInput: 'git diff' })
    const request = (method: string, params: Record<string, unknown>) => {
      if (method === 'sessions.requests' && params.sessionId === WORKER_ID) {
        return Promise.reject(new Error('Request timed out'))
      }
      if (method === 'sessions.watch') return Promise.resolve(undefined)
      return new Promise(() => {})
    }
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(kettu, {
        get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
      }),
    })

    seedSwarm({ [WORKER_ID]: [keepTool] })
    useThreadsStore.setState((s) => ({
      replicas: {
        ...s.replicas,
        [WORKER_ID]: { ...s.replicas[WORKER_ID]!, stale: true },
      },
    }))

    const { container } = render(<SwarmThreadApprovals sessionId={COORD_ID} />)
    await settle()

    const titles = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(titles).toHaveLength(1)
    expect(titles[0]).toContain('git diff')
  })

  it('hides unverified prefix worker card after reconnect until reread confirms it', async () => {
    const w1 = makeTool({ id: 'w1', rawInput: 'git status' })
    const boundary: ThreadEntry = {
      kind: 'agent',
      id: 'boundary',
      markdown: 'Earlier step done.',
      attachments: [],
      streaming: false,
    }
    const w2 = makeTool({ id: 'w2', rawInput: 'git diff' })
    const w3 = makeTool({ id: 'w3', rawInput: 'git log -1' })

    const makeWorkerSnap = (
      entries: ThreadEntry[],
      seq: number,
      epoch: string,
      older: number | null,
    ): SessionSnapshot => ({
      session: {
        id: WORKER_ID,
        agentId: 'codex',
        projectPath: PROJECT,
        acpSessionId: null,
        status: 'awaiting_permission',
        origin: 'subagent',
        parentId: COORD_ID,
        title: '@alpha',
        commands: [],
        config: [],
        usage: null,
        error: null,
        turnStartedAt: 1_770_000_000_000 - 10_000,
        turnStartUsed: null,
        createdAt: 1_770_000_000_000 - 20_000,
        updatedAt: 1_770_000_000_000,
        subagent: null,
        routine: null,
        queue: [],
        queuePaused: false,
      },
      entries,
      seq,
      epoch,
      older,
      plan: null,
    })

    let resolveBoundary = null as ((value: ThreadEntry) => void) | null
    let resolveW1 = null as ((value: ThreadEntry) => void) | null
    let hostEntries: ThreadEntry[] = [w1]
    let snapshotSeq = 1

    const request = (method: string, params: Record<string, unknown>) => {
      if (method === 'sessions.requests' && params.sessionId === WORKER_ID) {
        return Promise.resolve({
          entries: hostEntries,
          askedAt: Object.fromEntries(
            hostEntries.map((entry, idx) => [entry.id, 1_000 + idx * 100]),
          ),
          suggestions: [],
        })
      }
      if (
        (method === 'sessions.open' || method === 'sessions.snapshot') &&
        params.sessionId === WORKER_ID
      ) {
        return Promise.resolve(
          snapshotSeq === 1
            ? makeWorkerSnap([w1, boundary], 1, 'epoch-1', 0)
            : makeWorkerSnap([w2], 2, 'epoch-2', 2),
        )
      }
      if (method === 'sessions.entry' && params.sessionId === WORKER_ID) {
        if (params.entryId === 'boundary') {
          return new Promise<ThreadEntry>((resolve) => {
            resolveBoundary = resolve
          })
        }
        if (params.entryId === 'w1') {
          return new Promise<ThreadEntry>((resolve) => {
            resolveW1 = resolve
          })
        }
      }
      if (method === 'sessions.watch') return Promise.resolve(undefined)
      return new Promise(() => {})
    }
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(kettu, {
        get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
      }),
    })

    seedSwarm({ [WORKER_ID]: [w1] })
    useThreadsStore.setState((s) => {
      const next = { ...s.replicas }
      delete next[WORKER_ID]
      return { replicas: next }
    })
    await focusSession(WORKER_ID)
    await settle()

    const { container } = render(<SwarmThreadApprovals sessionId={COORD_ID} />)
    await settle()

    // Reconnect: new page has W2 while W1 stays unverified in the kept prefix.
    hostEntries = [w2]
    snapshotSeq = 2
    act(() => {
      inboxHostOpened(null)
      rewatchAll((id) => id === WORKER_ID)
    })
    await settle()

    const afterReconnect = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(afterReconnect).toHaveLength(1)
    expect(afterReconnect[0]).toContain('git diff')

    // A live card arriving during reread shows immediately while W1 remains suppressed.
    act(() => {
      receiveBatch({
        sessionId: WORKER_ID,
        epoch: 'epoch-2',
        seq: 3,
        patches: [{ op: 'entry.add', entry: w3 }],
      })
      flushFrame('all')
    })
    await settle()

    const withLive = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(withLive).toHaveLength(2)
    expect(withLive.some((text) => text?.includes('git log -1'))).toBe(true)
    expect(withLive.some((text) => text?.includes('git status'))).toBe(false)

    // Once boundary and W1 rereads confirm W1 is still waiting, W1 reappears.
    await act(async () => {
      resolveBoundary?.(boundary)
      await settle()
      resolveW1?.(w1)
      await settle()
    })

    const afterConfirm = [...container.querySelectorAll('.ksw-approval-row__req')].map(
      (el) => el.textContent,
    )
    expect(afterConfirm).toHaveLength(3)
    expect(afterConfirm.some((text) => text?.includes('git status'))).toBe(true)
  })
})
