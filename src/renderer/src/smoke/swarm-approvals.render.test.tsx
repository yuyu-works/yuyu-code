import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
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
  inboxHostOpened,
  markRequestAnsweredOptimistic,
  observeInboxSessionSummary,
  resetInboxRequestsStore,
  useInboxRequests,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import { SwarmPane } from '@renderer/features/swarm/swarm-pane'
import { SwarmThreadApprovals } from '@renderer/features/swarm/swarm-thread-approval'
import {
  answerSwarmApproval,
  pickAllowOption,
  useSwarmApprovals,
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
  const id = 'moving-member'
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
    const initial: SessionSummary = {
      ...useSessionsStore.getState().byId.waiting!,
      id,
      parentId: COORD_ID,
      origin: 'subagent',
      permissionCount: 1,
      turnStartedAt: 100,
    }
    useSessionsStore.getState().setAll([initial])
    useThreadsStore.setState({ replicas: {} })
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

  const member = () => renderHook(() => useSwarmApprovals(COORD_ID, null))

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
      await act(() => answerSwarmApproval(stale, false, vi.fn()))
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
