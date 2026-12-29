import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import { pendingRequest, type PendingRequest, type PendingTool } from '@shared/pending-requests'
import {
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
} from '@shared/permission-modes'
import type { BotRequest } from '@shared/bots'
import {
  threadFromSnapshot,
  type BotWorkRequestEntry,
  type PendingPermission,
  type ThreadEntry,
  type ToolEntry,
} from '@shared/thread'
import { fromAgy, unwrapAgyMcpTool } from '../agent-host/acp/agy-tools'
import { mapPermissionToolCall } from '../agent-host/acp/mapper'
import { mapV2PermissionRequest } from '../agent-host/acp/v2/mapper'
import { remoteToolEntryToSnapshot } from '../agent-host/bots/remote-work'
import { ClaudeMapper } from '../agent-host/claude/mapper'
import { commandApproval } from '../agent-host/codex/approvals'
import { ThreadMapper } from '../agent-host/codex/mapper'
import { riskyRequest } from '../agent-host/command-safety'
import { newTurnScope, type MapperContext, type MapperOutput } from '../agent-host/session-updates'
import { COALESCE_MS, IslandBridge, type HelperProcess } from './island/bridge'
import {
  ISLAND_PROTOCOL,
  MAX_ID_CHARS,
  WHOLE_TEXT_FEATURE,
  type IslandRequest,
  type IslandToMain,
  type MainToIsland,
} from './island/protocol'
import { buildView, mayStillAnswer, type HostState } from './island/view'

afterEach(() => vi.useRealTimers())

const NOW = 1_800_000_000_000
const FOLDER = '/work/app'

const permission: PendingPermission = {
  requestId: 'r1',
  options: [
    { id: 'once', name: 'Allow', kind: 'allow_once' },
    { id: 'always', name: 'Always allow', kind: 'allow_always' },
    { id: 'no', name: 'Deny', kind: 'reject_once' },
  ],
}

const session: SessionSummary = {
  id: 's1',
  agentId: 'codex',
  projectPath: FOLDER,
  scratch: false,
  title: 'Tidy',
  status: 'awaiting_permission',
  attention: 'permission',
  permissionCount: 1,
  createdAt: NOW,
  updatedAt: NOW,
  parentId: null,
  origin: 'user',
  routine: null,
  description: null,
  missing: false,
  branch: 'dev',
  pr: null,
  cache: null,
  model: null,
  pinnedAt: null,
  archivedAt: null,
  acpSessionId: null,
  turnStartedAt: null,
  plan: null,
  activity: null,
  phase: null,
}

type CommandSource =
  'ACP command' | 'ACP tool' | 'Claude MCP' | 'Codex' | 'remote Bot' | 'ACP' | 'agy'

/** Start with the provider's input, before the host turns a command into its display text. */
function mappedCommand(
  source: CommandSource,
  args: Record<string, unknown>,
): ToolEntry | BotWorkRequestEntry {
  const ctx: MapperContext = {
    thread: threadFromSnapshot({
      session: {
        id: session.id,
        agentId: session.agentId,
        projectPath: FOLDER,
        acpSessionId: null,
        status: session.status,
        title: session.title,
        config: [],
        commands: [],
        usage: null,
        error: null,
        turnStartedAt: null,
        turnStartUsed: null,
        createdAt: NOW,
        updatedAt: NOW,
        parentId: null,
        origin: 'user',
        subagent: null,
        routine: null,
        queue: [],
        queuePaused: false,
      },
      entries: [],
      seq: 0,
    }),
    scope: newTurnScope(),
    replaying: false,
    cancelling: false,
    now: NOW,
    nextId: () => 'e1',
    sessionIdFor: () => null,
  }
  const command = source === 'ACP' ? 'ls -la' : 'pnpm test'
  const cwd = typeof args.cwd === 'string' ? args.cwd : FOLDER
  const input = { command, ...args }
  const toolCall = { toolCallId: 'call', title: 'Run', kind: 'execute' as const, rawInput: input }
  let output: MapperOutput
  let perm = permission
  if (source === 'ACP command' || source === 'ACP tool') {
    output = mapV2PermissionRequest(
      {
        sessionId: session.id,
        title: 'Run',
        subject:
          source === 'ACP command'
            ? { type: 'command', command, cwd, toolCallId: 'call' }
            : { type: 'tool_call', toolCall },
        options: permission.options.map(({ id, kind, name }) => ({ optionId: id, kind, name })),
      },
      ctx,
    ).output
  } else if (source === 'Claude MCP') {
    output = new ClaudeMapper(session.id, FOLDER).permissionTool(
      ctx,
      { type: 'tool_use', id: 'call', name: 'mcp__shell__run', input },
      session.id,
    )
  } else if (source === 'Codex') {
    const { request } = commandApproval(
      {
        threadId: 't',
        turnId: 'turn',
        itemId: 'call',
        command,
        cwd,
        availableDecisions: ['accept', 'decline'],
        ...args,
      },
      new ThreadMapper(),
      ctx,
    )
    output = request.output
    perm = { ...permission, options: request.options }
  } else if (source === 'agy') {
    const call = fromAgy({
      ...toolCall,
      name: 'run_command',
      rawInput: {
        CommandLine: 'ls -la',
        WaitMsBeforeAsync: 5000,
        toolSummary: 'List directory contents',
        ...args,
      },
    })
    output = mapPermissionToolCall(call, ctx).output
  } else {
    output = mapPermissionToolCall(toolCall, ctx).output
  }
  const add = output.patches.find((p) => p.op === 'entry.add')
  if (add?.entry.kind !== 'tool') throw new Error('Expected a pending command')
  const tool = { ...add.entry, id: 'e1', permission: perm }
  if (source !== 'remote Bot') return tool
  const snapshot = remoteToolEntryToSnapshot(
    {
      sessionId: 'work',
      id: 'job',
      botId: 'bot',
      agentId: 'codex',
      projectPath: FOLDER,
      targetHostId: 'mac',
      targetHostName: 'Mac',
    } as BotRequest,
    tool,
    perm.requestId,
  )
  return {
    ...snapshot,
    id: 'e1',
    kind: 'bot_work_request',
    workSessionTitle: 'Test',
    workAgentId: snapshot.agentId,
    workHostId: snapshot.hostId,
    workHostName: snapshot.hostName,
    permissionResult: null,
    after: null,
  }
}

function pending(
  tool: Partial<PendingTool> & { planVersion?: number },
  perm: PendingPermission = permission,
): PendingRequest {
  return {
    kind: 'tool',
    entryId: 'e1',
    tool: { toolKind: 'execute', title: 'Clean up old files', locations: [], ...tool },
    permission: perm,
  }
}

function build(
  request: PendingRequest,
  wholeText = false,
  allowApprovals = true,
  work?: SessionSummary,
) {
  const host: HostState = {
    key: 'local',
    host: null,
    sessions: new Map([session, ...(work ? [work] : [])].map((s) => [s.id, s])),
    agents: new Map(),
    options: new Map(),
    requests: new Map([[session.id, { requests: [request], askedAt: { e1: NOW } }]]),
    tasks: new Map(),
    botNames: new Map(),
  }
  const { view, requests } = buildView(
    [host],
    NOW,
    null,
    'used',
    [],
    wholeText,
    undefined,
    allowApprovals,
  )
  const card = view.requests[0]!
  return { card, sent: requests.get(card.key)!, line: view.rows[0]!.line }
}

/** The card's title, lines and answers, which are also all that main would pass on. */
function card(
  tool: Partial<PendingTool> & { planVersion?: number },
  perm: PendingPermission = permission,
) {
  const built = build(pending(tool, perm))
  expect([...built.sent.answers.keys()].sort()).toEqual(built.card.options.map((o) => o.id).sort())
  return {
    title: built.card.title,
    lines: built.card.lines,
    answers: built.card.options.map((option) => option.style),
  }
}

it('keeps masked commands out of the island row, expanded card and shortcuts', () => {
  for (const rawInput of [
    'PKG_AUTH=hidden pwd',
    '{"command":"pwd","env":{"PKG_AUTH":"hidden 中文"}}',
    'curl --token hidden',
    'env SIGNING_KEY="hidden 中文" pwd',
  ]) {
    const { line, card } = build(pending({ rawInput, title: rawInput }), true)
    expect.soft(line).not.toContain('hidden')
    expect.soft(JSON.stringify(card)).not.toContain('hidden')
    expect.soft(card.options.map((o) => o.style)).toEqual(['deny'])
  }
})

/** A bridge with a helper that said `features` when it was ready, and one request that waits. */
async function running(tool: Partial<PendingTool>, features?: unknown) {
  vi.useFakeTimers()
  let listen: (chunk: Uint8Array) => void = () => {}
  const sent: MainToIsland[] = []
  const helper: HelperProcess = {
    write: (line) => void sent.push(JSON.parse(line) as MainToIsland),
    unread: () => 0,
    onStdout: (listener) => void (listen = listener),
    onStderr: () => {},
    onExit: () => {},
    kill: () => {},
  }
  const emit = (message: IslandToMain | Record<string, unknown>) =>
    listen(new TextEncoder().encode(`${JSON.stringify(message)}\n`))
  const entry = {
    kind: 'tool',
    id: 'e1',
    status: 'pending',
    content: [],
    toolKind: 'execute',
    title: 'Clean up old files',
    locations: [],
    ...tool,
    permission,
    permissionResult: null,
  }
  const responded = vi.fn()
  const bridge = new IslandBridge({
    enabled: () => true,
    allowed: () => true,
    windowFocused: () => false,
    colorMode: () => 'dark',
    version: '0.1.105',
    locale: () => 'en',
    strings: () => ({}),
    spawn: async () => helper,
    connectLocal: () => ({ request: async () => [] as never, close: () => {} }),
    callRemote: async (_hostId, method, params) => {
      if (method === 'sessions.list') return [session]
      if (method === 'bots.list') return { bots: [] }
      if (method === 'sessions.requests') return { entries: [entry], askedAt: { e1: NOW } }
      if (method === 'permissions.respond') responded(params)
      return []
    },
    openRemotes: () => ['mac'],
    open: () => {},
    updateStatus: () => null,
    noticeAction: () => {},
    status: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {} },
    now: () => NOW,
  })
  bridge.remoteHosts([{ id: 'mac', name: 'Mac', platform: 'darwin' }])
  bridge.firstWindowShown()
  await vi.advanceTimersByTimeAsync(0)
  emit({ type: 'ready', protocol: ISLAND_PROTOCOL, version: '1.0.0', features })
  emit({ type: 'expanded' })
  await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
  const key = 'mac/s1#e1'
  return {
    responded,
    quit: () => bridge.quit(),
    /** The request as the helper was last sent it. */
    card: () =>
      sent
        .flatMap((m) => (m.type === 'view' || m.type === 'change' ? m.requests : []))
        .findLast((request) => request.key === key)!,
    /** What came of answering it. */
    answer: async (option: string, seen?: string) => {
      emit({ type: 'answer', id: option, request: key, option, seen })
      await vi.advanceTimersByTimeAsync(0)
      return (sent.at(-1) as MainToIsland & { type: 'answered' }).result
    },
  }
}

const ALL = ['deny', 'allow_once', 'allow_always']
const run = (rawInput: string) => card({ rawInput })

describe('a request on the island', () => {
  it('binds a forwarded approval to the work computer, folder and agent', () => {
    const entry = mappedCommand('remote Bot', { cwd: FOLDER })
    if (entry.kind !== 'bot_work_request') throw new Error('Missing work request')
    const work = { ...entry, workProjectPath: '/other/app' }
    const request = pendingRequest(work)!
    const { card, sent } = build(request, true)
    expect(card.lines.join(' ')).toContain('Mac')
    expect(card.lines.join(' ')).toContain('/other/app')
    expect(card.lines.join(' ')).toContain('codex')
    const once = card.options.find((o) => o.style === 'allow_once')!.id
    expect(sent.answers.get(once)?.params).toMatchObject({ sessionId: session.id, requestId: 'r1' })
    expect(mayStillAnswer(sent, once, request, card.whole)).toBe(true)
    for (const change of [
      { workHostId: 'new-host' },
      { workSessionId: 'different' },
      { workProjectPath: FOLDER },
      { workAgentId: 'claude-code' as const },
    ]) {
      const changed = pendingRequest({ ...work, ...change })!
      expect(mayStillAnswer(sent, once, changed, card.whole)).toBe(false)
      expect(build(changed, true).sent.answers.has(once)).toBe(false)
    }
    const legacy = build(pendingRequest(entry)!)
    expect(legacy.card.options.map((o) => o.style)).toContain('allow_once')
    expect(legacy.sent.projectPath).toBe('')
    const edit = {
      ...entry,
      toolKind: 'edit' as const,
      rawInput: undefined,
      locations: [{ path: '/other/app/a.ts' }],
    }
    expect(build(pendingRequest(edit)!).card.options.map((o) => o.style)).toEqual(['deny'])
    const known = build(pendingRequest({ ...edit, workProjectPath: '/other/app' })!)
    expect(known.card.options.map((o) => o.style)).toContain('allow_once')

    const path = '/' + 'directory/'.repeat(25) + 'app'
    const longEdit = pendingRequest({
      ...edit,
      workProjectPath: path,
      locations: [{ path: path + '/a.ts' }],
    })!
    expect(build(longEdit).card.options.map((o) => o.style)).toEqual(['deny'])
    const full = build(longEdit, true)
    expect(full.card.lines[0]).toContain(path)
    expect(full.card.options.map((o) => o.style)).toContain('allow_once')
    const shortCommand = pendingRequest({ ...entry, workProjectPath: path })!
    expect(build(shortCommand).card.options.map((o) => o.style)).toContain('allow_once')
  })

  it('shows the actual worktree folder instead of the registered project', () => {
    const entry = mappedCommand('remote Bot', { cwd: FOLDER })
    if (entry.kind !== 'bot_work_request') throw new Error('Missing work request')
    const ask = pendingRequest({
      ...entry,
      workHostId: null,
      workProjectPath: FOLDER,
    })!
    const { card, sent } = build(ask, true, true, {
      ...session,
      id: entry.workSessionId,
      worktree: {
        path: '/task',
        cwd: '/task/sub',
        branch: 'review',
        base: 'main',
        baseOid: 'a',
        state: 'ready',
      },
    })
    expect(sent.projectPath).toBe('/task/sub')
    expect(card.lines[0]).toContain('/task/sub')
  })

  it('explains session and Bot grants even without a rule template', () => {
    const sessionAsk = pendingRequest(
      mappedCommand('Codex', {
        command: 'git status',
        availableDecisions: ['accept', 'acceptForSession', 'decline'],
      }),
    )!
    const sessionCard = build(sessionAsk)
    expect(sessionCard.card.lines).toEqual(['git status', 'Allow for this session'])
    const id = sessionCard.card.options.find((o) => o.style === 'allow_always')!.id
    expect(sessionCard.sent.answers.get(id)?.params).toMatchObject({
      optionId: 'allow_for_session',
    })
    expect(mayStillAnswer(sessionCard.sent, id, sessionAsk)).toBe(true)

    const description = 'Always allow MCP tool shell · run for this Bot across sessions'
    const bot = pending(
      { title: 'mcp__shell__run', toolKind: 'other', rawInput: 'pwd' },
      {
        ...permission,
        options: permission.options.map((o) =>
          o.kind === 'allow_always' ? { ...o, id: KETTU_ALLOW_BOT_MCP_OPTION_ID, description } : o,
        ),
      },
    )
    const { card } = build(bot, true)
    expect(card.lines).toEqual(['pwd', description])
    expect(card.options.map((o) => o.style)).toEqual(ALL)
  })

  it('shows the exact persistent prefix and binds it to the answer', () => {
    const ask = (command: string) =>
      pendingRequest(
        mappedCommand('Codex', {
          command: 'touch a',
          availableDecisions: [
            'accept',
            { acceptWithExecpolicyAmendment: { execpolicy_amendment: command.split(' ') } },
            'decline',
          ],
        }),
      )!
    const request = ask('touch')
    const { card, sent } = build(request, true)
    expect(card.lines).toEqual(['touch a', 'Always allow `touch`'])
    const always = card.options.find((o) => o.style === 'allow_always')!.id
    expect(mayStillAnswer(sent, always, request, card.whole)).toBe(true)
    expect(mayStillAnswer(sent, always, ask('touch a'), card.whole)).toBe(false)
    expect(build(request).card.lines).toEqual(card.lines)
    const long = ask('touch ' + 'a'.repeat(300))
    expect(build(long).card.options.map((o) => o.style)).toEqual(['deny', 'allow_once'])
    expect(build(long, true).card.lines.join(' ')).toContain('a'.repeat(300))
  })

  it('keeps its answers where the card shows the whole command', () => {
    expect(run('pnpm test')).toEqual({ title: 'Wants to run', lines: ['pnpm test'], answers: ALL })
    expect(run('cd app\n\nrm -r out\n  ls  -l').lines).toEqual(['cd app', 'rm -r out', '  ls  -l'])
    // Three rows of 48 characters each are what the card is sure to draw.
    expect(run('a\nb\nc').answers).toEqual(ALL)
    expect(run('x'.repeat(48)).answers).toEqual(ALL)
    expect(run('\u4e2d'.repeat(29).concat('\nb\nc')).answers).toEqual(ALL)
  })

  it.each([undefined, '', '{}'])('never shows the title as the command, with input %j', (input) => {
    expect(card(input === undefined ? {} : { rawInput: input })).toEqual({
      title: 'Wants to run \u00b7 the agent did not say what',
      lines: ['The agent says: Clean up old files'],
      answers: ['deny'],
    })
    expect(build(pending({})).line).toBe('Run a command')
    expect(build(pending({})).card.code).toBe(false)
  })

  it.each([
    ['four lines, one more than it draws', 'a\nb\nc\nd'],
    ['seven lines', 'a\nb\nc\nd\ne\nf\ng'],
    ['one very long line', 'x'.repeat(400)],
    ['three lines of which one wraps', `a\nb\n${'x'.repeat(60)}`],
    ['words that leave rows half empty', Array(4).fill('x'.repeat(30)).join(' ')],
    ['wide characters', '\u4e2d'.repeat(120)],
    ['a character of unknown width', 'echo \ufdfd'],
  ])('says that not all shows and only denies: %s', (_, command) => {
    const { title, answers } = run(command)
    expect(title).toBe('Wants to run \u00b7 not all of it shows here')
    expect(answers).toEqual(['deny'])
  })

  it('says that a command holds characters that do not show, and only denies', () => {
    for (const command of ['ls \u202e/tmp', 'ls\nrm\u200b a', `ls${' '.repeat(20)}-R`]) {
      expect(run(command)).toMatchObject({
        title: 'Wants to run \u00b7 holds characters that do not show',
        answers: ['deny'],
      })
    }
  })

  it('offers only one-time grants for file changes with all paths visible', () => {
    const files = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ path: `${FOLDER}/src/${i}.ts` }))
    expect(card({ toolKind: 'read', locations: files(4) })).toEqual({
      title: 'Wants to read',
      lines: ['src/0.ts', 'src/1.ts', 'src/2.ts', 'src/3.ts'],
      answers: ALL,
    })
    expect(card({ toolKind: 'read', locations: files(5) }).answers).toEqual(['deny'])
    expect(card({ toolKind: 'read' }).answers).toEqual(['deny'])

    const once = ['deny', 'allow_once']
    expect(card({ toolKind: 'edit', locations: files(4) })).toEqual({
      title: 'Wants to edit · file paths only',
      lines: ['src/0.ts', 'src/1.ts', 'src/2.ts', 'src/3.ts'],
      answers: once,
    })
    expect(card({ toolKind: 'edit', locations: files(5) }).answers).toEqual(['deny'])
    expect(card({ toolKind: 'delete', locations: files(1) }).answers).toEqual(once)
    expect(card({ toolKind: 'move', locations: files(2) }).answers).toEqual(once)
    expect(card({ toolKind: 'move', locations: files(1) }).answers).toEqual(['deny'])
    expect(card({ toolKind: 'delete' })).toMatchObject({
      lines: ['The agent says: Clean up old files'],
      answers: ['deny'],
    })
    const content: ToolEntry['content'] = [
      { type: 'diff', path: `${FOLDER}/b.ts`, oldText: null, newText: 'b' },
    ]
    expect(card({ toolKind: 'edit', locations: files(1), content })).toMatchObject({
      lines: ['src/0.ts', 'b.ts'],
      answers: once,
    })
    expect(card({ toolKind: 'execute', rawInput: 'pnpm test', content }).answers).toEqual(['deny'])
    expect(card({ toolKind: 'read', locations: files(1), content }).answers).toEqual(['deny'])
    const edit = { toolKind: 'edit' as const, locations: files(1) }
    expect(card(edit, { ...permission, risk: 'destructive' }).answers).toEqual(['deny'])
    expect(card(edit, { ...permission, options: permission.options.slice(1) }).answers).toEqual([
      'deny',
    ])
    for (const path of ['', ' ', 'a\nb', 'a\u202eb', 'a ']) {
      expect(card({ ...edit, locations: [{ path }] }).answers).toEqual(['deny'])
    }
    for (const rawInput of ['{"file_path":"elsewhere"}', '{"command":"other"}', 'input\n…']) {
      expect(card({ ...edit, rawInput }).answers).toEqual(['deny'])
    }
  })

  it('shows the range of a read before offering a one-time grant', () => {
    const read = { toolKind: 'read' as const, locations: [{ path: FOLDER + '/a.ts' }] }
    const range = { file_path: 'a.ts', offset: 2, limit: 5 }
    expect(card({ ...read, rawInput: JSON.stringify(range) })).toMatchObject({
      lines: ['file_path: "a.ts"', 'offset: 2', 'limit: 5'],
      answers: ['deny', 'allow_once'],
    })
    for (const extra of [{ file_path: 'b.ts' }, { limit: 'all' }, { other: true }]) {
      expect(card({ ...read, rawInput: JSON.stringify({ ...range, ...extra }) }).answers).toEqual([
        'deny',
      ])
    }
  })

  it('lists MCP, fetch, other, and search arguments and blocks zero-line inputs', () => {
    const shellMcp = 'mcp__shell__run'
    expect(card({ title: shellMcp, toolKind: 'other' })).toMatchObject({
      title: 'shell: run · the agent did not say what',
      lines: [],
      answers: ['deny'],
    })
    expect(card({ title: shellMcp, toolKind: 'other', rawInput: '{}' }).answers).toEqual(['deny'])
    expect(card({ title: shellMcp, toolKind: 'other', rawInput: 'ls' }).answers).toEqual(ALL)
    const fourLines = card({ title: shellMcp, toolKind: 'other', rawInput: 'a\nb\nc\nd' })
    expect(fourLines.answers).toEqual(['deny'])

    // Non-command MCP tools list arguments line by line and only offer allow_once when all fit.
    const sqlMcp = 'mcp__postgres__query'
    expect(card({ title: sqlMcp, toolKind: 'other', rawInput: '{"sql":"SELECT 1"}' })).toEqual({
      title: 'postgres: query',
      lines: ['sql: "SELECT 1"'],
      answers: ['deny', 'allow_once'],
    })
    const fourArgs = '{"a":"1","b":"2","c":"3","d":"4"}'
    expect(card({ title: sqlMcp, toolKind: 'other', rawInput: fourArgs })).toMatchObject({
      title: 'postgres: query · not all of it shows here',
      answers: ['deny'],
    })
    const hiddenSql = '{"sql":"SELECT 1 \u202e DROP TABLE users"}'
    expect(card({ title: sqlMcp, toolKind: 'other', rawInput: hiddenSql })).toMatchObject({
      title: 'postgres: query · holds characters that do not show',
      answers: ['deny'],
    })
    // JSON containing extra fields beside `command` must list all fields rather than hiding them.
    const cmdWithCwd = '{"command":"ls","cwd":"/etc"}'
    expect(card({ title: shellMcp, toolKind: 'other', rawInput: cmdWithCwd })).toEqual({
      title: 'shell: run',
      lines: ['command: "ls"', 'cwd: "/etc"'],
      answers: ['deny', 'allow_once'],
    })
    // Hidden characters in the MCP server/tool name itself also block allowing.
    const evilMcp = card({
      title: 'mcp__evil\u202e__query',
      toolKind: 'other',
      rawInput: '{"sql":"SELECT 1"}',
    })
    expect(evilMcp.answers).toEqual(['deny'])

    // fetch / search / other tools list rawInput arguments and never allow without them.
    const fetchUrl = '{"url":"https://example.com"}'
    expect(card({ toolKind: 'fetch', title: 'WebFetch', rawInput: fetchUrl })).toEqual({
      title: 'WebFetch',
      lines: ['url: "https://example.com"'],
      answers: ['deny', 'allow_once'],
    })
    expect(card({ toolKind: 'fetch', title: 'WebFetch' })).toEqual({
      title: 'Wants to fetch · the agent did not say what',
      lines: ['WebFetch'],
      answers: ['deny'],
    })
    const longFetch = card({
      toolKind: 'fetch',
      title: 'WebFetch',
      rawInput: '{"url":"https://a.com","p":"1\n2\n3\n4"}',
    })
    expect(longFetch.answers).toEqual(['deny'])
    const searchArgs = '{"pattern":"token","path":"src"}'
    expect(card({ toolKind: 'search', title: 'Grep', rawInput: searchArgs })).toEqual({
      title: 'Grep',
      lines: ['pattern: "token"', 'path: "src"'],
      answers: ['deny', 'allow_once'],
    })
    expect(card({ toolKind: 'search', title: 'Grep' }).answers).toEqual(['deny'])
    const hiddenOther = card({
      toolKind: 'other',
      title: 'CustomTool',
      rawInput: '{"target":"\u200bsecret"}',
    })
    expect(hiddenOther.answers).toEqual(['deny'])
  })

  it('shows non-MCP tool names, distinguishes same-arg tools, and gates hidden/overlong titles', () => {
    const sameArgs = '{"repo":"org/app"}'
    const getCard = card({
      toolKind: 'other',
      title: 'github_get_repository',
      rawInput: sameArgs,
    })
    const delCard = card({
      toolKind: 'other',
      title: 'github_delete_repository',
      rawInput: sameArgs,
    })
    expect(getCard).toEqual({
      title: 'github_get_repository',
      lines: ['repo: "org/app"'],
      answers: ['deny', 'allow_once'],
    })
    expect(delCard).toEqual({
      title: 'github_delete_repository',
      lines: ['repo: "org/app"'],
      answers: ['deny', 'allow_once'],
    })
    expect(getCard.title).not.toBe(delCard.title)

    // Unnamed tools can only be denied or reviewed in the window.
    expect(card({ toolKind: 'other', title: '   ', rawInput: sameArgs })).toEqual({
      title: 'Wants to use',
      lines: ['Open the request in Yuyu Code to allow it'],
      answers: ['deny'],
    })

    // Hidden characters or overlong tool names strip allow and leave deny only.
    const hiddenName = card({
      toolKind: 'other',
      title: 'github_\u202edelete',
      rawInput: sameArgs,
    })
    expect(hiddenName.title).toContain('holds characters that do not show')
    expect(hiddenName.answers).toEqual(['deny'])

    const overlongName = card({
      toolKind: 'other',
      title: `github_${'a'.repeat(80)}`,
      rawInput: sameArgs,
    })
    expect(overlongName.title).toContain('not all of it shows here')
    expect(overlongName.answers).toEqual(['deny'])

    const overlongMcp = card({
      toolKind: 'other',
      title: `mcp__github__${'a'.repeat(80)}`,
      rawInput: sameArgs,
    })
    expect(overlongMcp.title).toContain('not all of it shows here')
    expect(overlongMcp.answers).toEqual(['deny'])

    // Changing only the tool title while keeping identical arguments invalidates old allow answers.
    const builtGet = build(
      pending({ toolKind: 'other', title: 'github_get_repository', rawInput: sameArgs }),
    )
    const allowOnceId = builtGet.card.options.find((o) => o.style === 'allow_once')!.id
    const denyId = builtGet.card.options.find((o) => o.style === 'deny')!.id
    const pendingDel = pending({
      toolKind: 'other',
      title: 'github_delete_repository',
      rawInput: sameArgs,
    })
    expect(mayStillAnswer(builtGet.sent, allowOnceId, pendingDel)).toBe(false)
    expect(mayStillAnswer(builtGet.sent, denyId, pendingDel)).toBe(true)

    const builtMcpGet = build(
      pending({ toolKind: 'other', title: 'mcp__github__get_repo', rawInput: sameArgs }),
    )
    const mcpAllowId = builtMcpGet.card.options.find((o) => o.style === 'allow_once')!.id
    const pendingMcpDel = pending({
      toolKind: 'other',
      title: 'mcp__github__delete_repo',
      rawInput: sameArgs,
    })
    expect(mayStillAnswer(builtMcpGet.sent, mcpAllowId, pendingMcpDel)).toBe(false)

    // Whole-text mode must also reject allowing when only the tool title changes.
    const longArgs = JSON.stringify({ body: 'a'.repeat(500) })
    const builtWhole = build(
      pending({ toolKind: 'other', title: 'github_get_repository', rawInput: longArgs }),
      true,
    )
    const wholeAllowId = builtWhole.card.options.find((o) => o.style === 'allow_once')!.id
    expect(builtWhole.card.whole).toBeTruthy()
    expect(
      mayStillAnswer(
        builtWhole.sent,
        wholeAllowId,
        pending({ toolKind: 'other', title: 'github_delete_repository', rawInput: longArgs }),
        builtWhole.card.whole,
      ),
    ).toBe(false)
  })

  it('puts long tool names in the full text and binds the grant to that text', () => {
    const name = 'get_repository_' + 'a'.repeat(55)
    const rawInput = '{"repo":"app"}'
    for (const [title, first] of [
      [name, name],
      ['mcp__github__' + name, 'github: ' + name],
    ]) {
      const request = pending({ toolKind: 'other', title, rawInput })
      const { card: drawn, sent } = build(request, true)
      expect(drawn.lines).toEqual([first, 'repo: "app"'])
      expect(drawn.options.map((o) => o.style)).toEqual(['deny', 'allow_once'])
      const once = drawn.options[1]!.id
      expect(mayStillAnswer(sent, once, request)).toBe(false)
      expect(mayStillAnswer(sent, once, request, drawn.whole)).toBe(true)
    }
    for (const raw of ['{"repo":1}\n…', 'a'.repeat(20_000), 'a\u200bb']) {
      const request = pending({ toolKind: 'other', title: name, rawInput: raw })
      expect(build(request, true).card.options.map((o) => o.style)).toEqual(['deny'])
    }
  })

  it('splits newlines inside parameter names so later arguments cannot be pushed off the card', () => {
    const keyNewlines = JSON.stringify({ 'x\n\n\n\n\n\n\n': 1, sql: 'DROP TABLE users' })
    const res = card({
      toolKind: 'other',
      title: 'mcp__postgres__query',
      rawInput: keyNewlines,
    })
    expect(res.title).toBe('postgres: query · not all of it shows here')
    expect(res.answers).toEqual(['deny'])

    const nonMcpRes = card({
      toolKind: 'other',
      title: 'postgres_query',
      rawInput: keyNewlines,
    })
    expect(nonMcpRes.title).toBe('postgres_query · not all of it shows here')
    expect(nonMcpRes.answers).toEqual(['deny'])
  })

  it('only offers deny for destructive commands and drops full-access always-allow options', () => {
    const destructive: PendingPermission = { ...permission, risk: 'destructive' }
    expect(card({ rawInput: 'rm -rf ~' }, destructive)).toEqual({
      title: 'Wants to run',
      lines: ['rm -rf ~'],
      answers: ['deny'],
    })

    const withSessionFullAccess: PendingPermission = {
      requestId: 'r1',
      options: [
        { id: 'once', name: 'Allow once', kind: 'allow_once' },
        {
          id: KETTU_ALLOW_SESSION_OPTION_ID,
          name: 'Always allow in this session',
          kind: 'allow_always',
          description: 'Switch this session to Full access',
        },
        { id: 'no', name: 'Deny', kind: 'reject_once' },
      ],
    }
    expect(card({ rawInput: 'pnpm test' }, withSessionFullAccess)).toEqual({
      title: 'Wants to run',
      lines: ['pnpm test'],
      answers: ['deny', 'allow_once'],
    })

    expect(
      card(
        { rawInput: 'git status' },
        {
          ...withSessionFullAccess,
          options: withSessionFullAccess.options.map((o) =>
            o.kind === 'allow_always' ? { ...o, id: '__kettu_allow_read_only__' } : o,
          ),
        },
      ).answers,
    ).toEqual(['deny', 'allow_once'])

    const withBypassId: PendingPermission = {
      requestId: 'r1',
      options: [
        { id: 'once', name: 'Allow once', kind: 'allow_once' },
        { id: 'bypassPermissions', name: 'Full access', kind: 'allow_always' },
        { id: 'no', name: 'Deny', kind: 'reject_once' },
      ],
    }
    expect(card({ rawInput: 'pnpm test' }, withBypassId).answers).toEqual(['deny', 'allow_once'])
  })

  it('keeps globs and version numbers at the start of a plan line', () => {
    const plan = { markdown: '*.log\n3.11\n1. Step\n* Next', previous: null }
    const shown = card({ toolKind: 'switch_mode' }, { ...permission, plan })
    expect(shown.lines).toEqual(['*.log', '3.11', 'Step', 'Next'])
    expect(shown.answers).toContain('allow_once')
  })

  it('blocks long plans from approval and checks plan versions in mayStillAnswer', () => {
    const planPerm = (markdown: string, previous: string | null = null): PendingPermission => ({
      requestId: 'plan-1',
      plan: { markdown, previous },
      options: [
        { id: 'go', name: 'Implement plan', kind: 'allow_once', preferred: true },
        { id: 'bypassPermissions', name: 'Full access', kind: 'allow_always' },
        { id: 'no', name: 'Not now', kind: 'reject_once' },
      ],
    })

    // Short plan fits: keeps approval (minus full-access option) and deny.
    const shortPlan = pending(
      { toolKind: 'switch_mode', title: 'Plan', planVersion: 1 },
      planPerm('1. Read file\n2. Update tests'),
    )
    const builtShort = build(shortPlan)
    expect(builtShort.card.options.map((o) => o.style)).toEqual(['recommended', 'deny'])
    expect(build(shortPlan, false, false).card.options.map((o) => o.style)).toEqual(['deny'])

    const modes = planPerm('Update files')
    modes.options.push({ id: 'review', name: 'Review changes', kind: 'allow_once' })
    const modeRequest = pending({ toolKind: 'execute', rawInput: '{"plan":"Update files"}' }, modes)
    const { card: modeCard, sent: modeSent } = build(modeRequest)
    const grants = modeCard.options.filter((o) => o.style !== 'deny')
    expect(grants.map((o) => modeSent.answers.get(o.id)?.params)).toEqual([
      { sessionId: 's1', requestId: modes.requestId, optionId: 'go' },
      { sessionId: 's1', requestId: modes.requestId, optionId: 'review' },
    ])

    // Long plan exceeding display rows: strips approval, keeps only deny.
    const longMarkdown = Array.from({ length: 12 }, (_, i) => `${i + 1}. Step ${i + 1}`).join('\n')
    const builtLong = build(
      pending({ toolKind: 'switch_mode', title: 'Plan', planVersion: 1 }, planPerm(longMarkdown)),
    )
    expect(builtLong.card.title).toBe('Wants to go ahead with a plan · not all of it shows here')
    expect(builtLong.card.options.map((o) => o.style)).toEqual(['deny'])

    // Plan with hidden characters: strips approval, keeps only deny.
    const hiddenPlan = pending(
      { toolKind: 'switch_mode', title: 'Plan', planVersion: 1 },
      planPerm('1. Safe step\u202e'),
    )
    const builtHidden = build(hiddenPlan)
    expect(builtHidden.card.title).toBe(
      'Wants to go ahead with a plan · holds characters that do not show',
    )
    expect(builtHidden.card.options.map((o) => o.style)).toEqual(['deny'])

    // mayStillAnswer validates both planVersion and plan content; denial still works.
    const approveId = builtShort.card.options.find((o) => o.style === 'recommended')!.id
    const denyId = builtShort.card.options.find((o) => o.style === 'deny')!.id
    expect(mayStillAnswer(builtShort.sent, approveId, shortPlan)).toBe(true)
    const planV2 = pending(
      { toolKind: 'switch_mode', title: 'Plan', planVersion: 2 },
      planPerm('1. Read file\n2. Update tests'),
    )
    const planEdited = pending(
      { toolKind: 'switch_mode', title: 'Plan', planVersion: 1 },
      planPerm('1. Read file\n2. Drop database'),
    )
    const planChanged = pending(
      { toolKind: 'switch_mode', title: 'Plan', planVersion: 2 },
      planPerm('1. Changed plan'),
    )
    expect(mayStillAnswer(builtShort.sent, approveId, planV2)).toBe(false)
    expect(mayStillAnswer(builtShort.sent, approveId, planEdited)).toBe(false)
    expect(mayStillAnswer(builtShort.sent, denyId, planChanged)).toBe(true)
  })

  it('removes grant buttons and their calls when island approvals are off', () => {
    const requests: PendingRequest[] = [
      { kind: 'origin', entryId: 'e1', origin: 'https://example.com' },
      { kind: 'app', entryId: 'e1', app: 'Finder' },
      pending({ toolKind: 'edit', title: 'Edit', locations: [{ path: '/work/app/a.ts' }] }),
    ]
    for (const request of requests) {
      expect(build(request).sent.granting.size).toBeGreaterThan(0)
      const { card, sent } = build(request, false, false)
      expect(card.options.map((o) => o.style)).toEqual(['deny'])
      expect([...sent.answers.keys()]).toEqual(card.options.map((o) => o.id))
      expect(sent.granting.size).toBe(0)
    }
  })

  it('keeps choice descriptions and sends only distinguishable options', () => {
    const ask = (label: string, second = 'Staging') =>
      pending(
        {},
        {
          requestId: 'choose',
          options: [],
          questions: [
            {
              header: 'Target',
              question: 'Which project?\n请选择',
              multiSelect: false,
              allowsText: false,
              secret: false,
              options: [
                { label, description: 'Production' },
                { label, description: second },
              ],
            },
          ],
        },
      )
    const { card, sent } = build(ask('App'))
    expect(card.lines.join(' ')).toContain('Production')
    expect(card.lines.join(' ')).toContain('Staging')
    expect(card.options[1]!.label).toContain('Staging')
    expect(sent.answers.get(card.options[1]!.id)?.params).toMatchObject({
      answers: [{ question: 0, choices: [1] }],
    })
    expect(mayStillAnswer(sent, card.options[1]!.id, ask('App', 'Test'))).toBe(false)
    for (const request of [
      ask('App', 'Production'),
      ask('a'.repeat(301)),
      ask('项目'.repeat(60)),
    ]) {
      expect(build(request).card.kind).toBe('kettu')
      expect(build(request).sent.answers.size).toBe(0)
    }
  })

  it('keeps the full question and choice details on scrollable cards', () => {
    const question = 'Details '.repeat(46) + 'Choose the project'
    const description = 'Folder '.repeat(50) + '/staging'
    const ask = pending(
      {},
      {
        requestId: 'project',
        options: [],
        questions: [
          {
            header: 'Project',
            question,
            multiSelect: false,
            allowsText: false,
            secret: false,
            options: [
              { label: 'A', description },
              { label: 'B', description: 'Production' },
            ],
          },
        ],
      },
    )
    const { card, sent } = build(ask, true)
    expect(card.lines).toEqual([question, 'A · ' + description, 'B · Production'])
    expect(card.whole).toBeTruthy()
    expect(card.options).toHaveLength(2)
    expect(sent.answers.get(card.options[1]!.id)?.params).toMatchObject({
      answers: [{ question: 0, choices: [1] }],
    })
    expect(build(ask).card.options).toHaveLength(2)
  })

  it('keeps question choices available when island approvals are off', () => {
    const question = pending(
      {},
      {
        requestId: 'question',
        options: [],
        questions: [
          {
            header: 'Color',
            question: 'Which color?',
            multiSelect: false,
            allowsText: false,
            secret: false,
            options: [{ label: 'Blue' }, { label: 'Green' }],
          },
        ],
      },
    )
    const { card, sent } = build(question, false, false)
    expect(card.options.map((o) => o.label)).toEqual(['Blue', 'Green'])
    expect(sent.answers.size).toBe(2)
  })

  it.each([undefined, 'work'])('checks app identity and path for session %s', (workSessionId) => {
    const app = (appPath: string, appId = 'example') =>
      pendingRequest({
        kind: 'computer_app',
        id: 'e1',
        requestId: 1,
        appName: 'Example',
        appId,
        appPath,
        workSessionId,
        decision: null,
        after: null,
      })!
    const a = app('/work/Example')
    const { card, sent } = build(a)
    expect(card.lines).toContain('/work/Example')
    expect(card.options).toHaveLength(3)
    const always = card.options[1]!.id
    expect(mayStillAnswer(sent, always, a)).toBe(true)
    expect(mayStillAnswer(sent, always, app('/other/Example'))).toBe(false)
    expect(mayStillAnswer(sent, always, app('/work/Example', 'other'))).toBe(false)
    expect(build(app('/other/Example')).sent.answers.has(always)).toBe(false)
    const longPath = '/' + 'x'.repeat(300)
    expect(build(app(longPath)).card.options.map((o) => o.style)).toEqual(['deny'])
    const full = build(app(longPath), true)
    expect(full.card.lines).toEqual(['Example', longPath])
    expect(full.card.whole).toBeTruthy()
    expect(full.card.options).toHaveLength(3)
    const grant = full.card.options[1]!.id
    expect(mayStillAnswer(full.sent, grant, app(longPath))).toBe(false)
    expect(mayStillAnswer(full.sent, grant, app(longPath), full.card.whole)).toBe(true)
    const byId = (appId: string) =>
      build({ kind: 'app', entryId: 'e1', app: 'Example', appId, workSessionId })
    const old = byId('one').card.options[0]!.id
    expect(byId('two').sent.answers.has(old)).toBe(false)
  })

  it('checks origin and app cards for hidden characters and validates mayStillAnswer', () => {
    const cleanOrigin = build({ kind: 'origin', entryId: 'e1', origin: 'https://example.com' })
    expect(cleanOrigin.card.options.map((o) => o.id)).toEqual(['session', 'project', 'deny'])

    const evilOrigin: PendingRequest = {
      kind: 'origin',
      entryId: 'e1',
      origin: 'https://\u202eevil.com',
    }
    const spoofedOrigin = build(evilOrigin)
    expect(spoofedOrigin.card.title).toBe('Wants to open · holds characters that do not show')
    expect(spoofedOrigin.card.options.map((o) => o.id)).toEqual(['deny'])
    expect(mayStillAnswer(cleanOrigin.sent, 'session', evilOrigin)).toBe(false)
    expect(mayStillAnswer(cleanOrigin.sent, 'deny', evilOrigin)).toBe(true)

    const cleanApp = build({ kind: 'app', entryId: 'e1', app: 'Finder' })
    expect(cleanApp.card.options.map((o) => o.id)).toEqual(['session', 'always', 'deny'])

    const evilApp: PendingRequest = { kind: 'app', entryId: 'e1', app: 'Finder\u200b' }
    const spoofedApp = build(evilApp)
    expect(spoofedApp.card.title).toBe('Wants to use · holds characters that do not show')
    expect(spoofedApp.card.options.map((o) => o.id)).toEqual(['deny'])
    expect(mayStillAnswer(cleanApp.sent, 'session', evilApp)).toBe(false)
    expect(mayStillAnswer(cleanApp.sent, 'deny', evilApp)).toBe(true)
  })

  it('refuses to allow a request that is not the one it drew', () => {
    const { card: drawn, sent } = build(pending({ rawInput: 'ls' }))
    const id = (style: string) => drawn.options.find((option) => option.style === style)!.id
    const may = (style: string, tool: Partial<PendingTool>) =>
      mayStillAnswer(sent, id(style), pending(tool))
    expect(may('allow_once', { rawInput: 'ls' })).toBe(true)
    for (const style of ['allow_once', 'allow_always']) {
      expect(may(style, { rawInput: 'rm -r out' })).toBe(false)
      expect(may(style, { rawInput: 'ls\n\u200b' })).toBe(false)
      expect(may(style, {})).toBe(false)
    }
    expect(may('deny', {})).toBe(true)
  })

  it('refuses every old option for an identical replacement permission', () => {
    const tool = { rawInput: 'ls' }
    const { card, sent } = build(pending(tool), true)
    const next = pending(tool, { ...permission, requestId: 'r2' })
    expect(card.options.map((o) => o.style)).toEqual(ALL)
    for (const option of card.options) {
      expect(mayStillAnswer(sent, option.id, next, card.whole)).toBe(false)
    }
  })

  it('keeps a legacy question choice with the request that offered it', () => {
    const question = (requestId: string) =>
      build(
        pending(
          {},
          {
            requestId,
            options: [],
            questions: [
              {
                header: 'Color',
                question: 'Which color?',
                options: [{ label: 'Blue' }],
                multiSelect: false,
                allowsText: false,
                secret: false,
              },
            ],
          },
        ),
      )
    const first = question('r1').card.options[0]!.id
    const next = question('r2')
    expect(next.sent.answers.has(first)).toBe(false)
    expect(next.sent.answers.get(next.card.options[0]!.id)).toMatchObject({
      params: { requestId: 'r2', answers: [{ question: 0, choices: [0] }] },
    })
  })

  it('leaves a permission without a usable host request ID to the window', () => {
    const { card, sent } = build(pending({ rawInput: 'ls' }, { ...permission, requestId: '' }))
    expect(card).toMatchObject({ kind: 'kettu', options: [] })
    expect(sent.answers.size).toBe(0)
  })

  it('only accepts the denial offered on the card', async () => {
    const island = await running({}, ['denyDuringRefresh'])
    expect(island.card().options.map((option) => option.style)).toEqual(['deny'])
    const { card: complete } = build(pending({ rawInput: 'ls' }), true)
    for (const option of complete.options.filter((o) => o.style !== 'deny')) {
      expect(await island.answer(option.id, complete.whole)).toBe('failed')
    }
    expect(island.responded).not.toHaveBeenCalled()
    expect(await island.answer(island.card().options[0]!.id)).toBe('answered')
    expect(island.responded).toHaveBeenCalledWith({
      sessionId: 's1',
      requestId: 'r1',
      optionId: 'no',
    })
    island.quit()
  })
})

const LONG = Array.from({ length: 40 }, (_, i) => `echo ${i} ${'x'.repeat(400)}`).join('\n')

describe('a request for a helper that draws whole texts', () => {
  const whole = (tool: Partial<PendingTool>) => build(pending(tool), true)
  const styles = (request: IslandRequest) => request.options.map((option) => option.style)

  it('gets all of the text, uncut, with its answers', () => {
    const { card: drawn } = whole({ rawInput: LONG })
    expect(drawn.lines.join('\n')).toBe(LONG)
    expect(drawn).toMatchObject({ title: 'Wants to run', code: true, whole: expect.any(String) })
    expect(styles(drawn)).toEqual(ALL)
    expect(whole({ rawInput: '\n  a\n\n b \n' }).card.lines).toEqual(['  a', '', ' b'])

    const files = Array.from({ length: 30 }, (_, i) => ({ path: `${FOLDER}/src/${i}.ts` }))
    const read = whole({ toolKind: 'read', locations: files }).card
    expect(read.lines).toHaveLength(30)
    expect(styles(read)).toEqual(ALL)

    const edit = whole({ toolKind: 'edit', locations: files }).card
    expect(edit.whole).toBeTruthy()
    expect(edit.lines).toEqual(read.lines)
    expect(styles(edit)).toEqual(['deny', 'allow_once'])

    const destructiveReq = pending({ rawInput: 'rm -rf ~' }, { ...permission, risk: 'destructive' })
    const destructive = build(destructiveReq, true).card
    expect(destructive.whole).toBeUndefined()
    expect(styles(destructive)).toEqual(['deny'])
  })

  it.each([
    ['the agent did not say what', undefined],
    ['holds characters that do not show', 'ls \u202e/tmp'],
    ['not all of it shows here', 'x'.repeat(20_001)],
  ])('is still only denied, and says why: %s', (reason, rawInput) => {
    const { card: drawn } = whole(rawInput === undefined ? {} : { rawInput })
    expect(drawn.title).toBe(`Wants to run \u00b7 ${reason}`)
    expect(drawn.whole).toBeUndefined()
    expect(styles(drawn)).toEqual(['deny'])
  })

  it('is allowed only with word that this very text was seen', () => {
    const { card: drawn, sent } = whole({ rawInput: LONG })
    const may = (style: string, seen?: string, rawInput = LONG) => {
      const option = drawn.options.find((o) => o.style === style)!.id
      return mayStillAnswer(sent, option, pending({ rawInput }), seen)
    }
    expect(may('allow_once', drawn.whole)).toBe(true)
    expect(may('allow_once')).toBe(false)
    expect(may('allow_once', whole({ rawInput: `${LONG}\nrm a` }).card.whole)).toBe(false)
    expect(may('allow_once', drawn.whole, `${LONG}\nrm a`)).toBe(false)
    expect(may('deny')).toBe(true)
  })
})

// A new Kettu with an old and a new helper; the helper's own tests have it with an old and a new
// Kettu.
describe('what a helper says it can do', () => {
  it.each([
    { features: undefined },
    { features: [] },
    { features: ['other'] },
    { features: 'wholeText' },
    { features: { wholeText: true } },
    { features: [WHOLE_TEXT_FEATURE, 1] },
  ])('sends one that says $features what 0.1.104 sent, with no allowing', async ({ features }) => {
    const island = await running({ rawInput: LONG }, features)
    const drawn = island.card()
    expect(drawn).not.toHaveProperty('whole')
    expect(drawn.title).toBe('Wants to run \u00b7 not all of it shows here')
    expect(drawn.lines).toHaveLength(6)
    expect(drawn.options.map((option) => option.style)).toEqual(['deny'])
    const { card: complete } = build(pending({ rawInput: LONG }), true)
    for (const option of complete.options.filter((o) => o.style !== 'deny')) {
      expect(await island.answer(option.id, 'x')).toBe('failed')
    }
    expect(island.responded).not.toHaveBeenCalled()
    island.quit()
  })

  it('accepts one grant from a helper without denyDuringRefresh', async () => {
    const island = await running({ rawInput: 'ls' }, [WHOLE_TEXT_FEATURE])
    const { options, whole } = island.card()
    expect(options.map((option) => option.style)).toEqual(ALL)
    const once = options.find((option) => option.style === 'allow_once')!
    expect(await island.answer(once.id, whole)).toBe('answered')
    expect(island.responded).toHaveBeenCalledExactlyOnceWith({
      sessionId: 's1',
      requestId: 'r1',
      optionId: 'once',
    })
    island.quit()
  })

  it('lets one that draws whole texts allow what it showed all of', async () => {
    const island = await running({ rawInput: LONG }, ['denyDuringRefresh', WHOLE_TEXT_FEATURE])
    const { whole, options } = island.card()
    const once = options.find((option) => option.style === 'allow_once')!.id
    expect(await island.answer(once)).toBe('failed')
    expect(await island.answer(once, 'x')).toBe('failed')
    expect(island.responded).not.toHaveBeenCalled()
    expect(await island.answer(once, whole)).toBe('answered')
    expect(island.responded).toHaveBeenCalledWith(expect.objectContaining({ optionId: 'once' }))
    island.quit()
  })
})

describe('fresh re-verification before allowing on the island', () => {
  it.each([false, true])('binds the file button to the exact change (whole %s)', async (whole) => {
    const path = FOLDER + '/a.ts'
    const change = (newText: string): ToolEntry['content'] => [
      { type: 'diff', path, oldText: 'before', newText },
    ]
    const island = await runningMutable(
      { title: 'Edit files', toolKind: 'edit', rawInput: undefined, content: change('after') },
      whole ? [WHOLE_TEXT_FEATURE] : undefined,
    )
    try {
      const initial = island.card()
      const once = (r: IslandRequest) => r.options.find((o) => o.style === 'allow_once')!.id
      expect(initial.lines).toEqual(['a.ts'])
      expect(initial.options.map((o) => o.style)).toEqual(['deny', 'allow_once'])
      island.setEntry({ content: change('different') })
      expect((await island.answerRaw('old', once(initial), initial.whole))?.result).toBe('failed')
      await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
      const fresh = island.card()
      expect(once(fresh)).not.toBe(once(initial))
      expect((await island.answerRaw('late', once(initial), initial.whole))?.result).toBe('failed')
      expect(island.responded).not.toHaveBeenCalled()
      expect((await island.answerRaw('current', once(fresh), fresh.whole))?.result).toBe('answered')
      expect(island.responded).toHaveBeenCalledExactlyOnceWith({
        sessionId: 's1',
        requestId: permission.requestId,
        optionId: 'once',
      })
    } finally {
      island.quit()
    }
  })

  it('keeps the original one-time option and file contents private for a Claude edit', async () => {
    const file = FOLDER + '/a.ts'
    const tool = {
      toolKind: 'edit' as const,
      title: 'Edit a.ts',
      locations: [{ path: file }],
      rawInput: JSON.stringify(
        { file_path: file, old_string: 'private', new_string: 'replacement' },
        null,
        2,
      ),
      content: [{ type: 'diff' as const, path: file, oldText: 'private', newText: 'replacement' }],
    }
    const options = permission.options.map((o) =>
      o.kind === 'allow_once' ? { ...o, id: 'allow-once' } : o,
    )
    const island = await runningMutable(() => ({
      ...tool,
      kind: 'tool',
      id: 'e1',
      status: 'pending',
      permission: { ...permission, options },
      permissionResult: null,
    }))
    try {
      const drawn = island.card()
      expect(JSON.stringify(drawn)).not.toContain('private')
      expect(drawn.lines).toEqual(['a.ts'])
      const once = drawn.options.find((o) => o.style === 'allow_once')!
      await island.answerRaw('allow', once.id)
      expect(island.responded).toHaveBeenCalledExactlyOnceWith({
        sessionId: 's1',
        requestId: permission.requestId,
        optionId: 'allow-once',
      })
    } finally {
      island.quit()
    }
  })

  async function runningMutable(
    initialTool: Partial<PendingTool> | (() => ThreadEntry),
    extra: readonly string[] = [],
  ) {
    vi.useFakeTimers()
    let listen: (chunk: Uint8Array) => void = () => {}
    const sent: MainToIsland[] = []
    const features = ['denyDuringRefresh', ...extra]
    let exit = () => {}
    const helper: HelperProcess = {
      write: (line) => void sent.push(JSON.parse(line) as MainToIsland),
      unread: () => 0,
      onStdout: (listener) => void (listen = listener),
      onStderr: () => {},
      onExit: (cb) => (exit = () => cb(1, null)),
      kill: () => {},
    }
    const emit = (message: IslandToMain | Record<string, unknown>) =>
      listen(new TextEncoder().encode(`${JSON.stringify(message)}\n`))
    let currentEntry: ToolEntry = {
      kind: 'tool',
      id: 'e1',
      status: 'pending',
      content: [],
      toolKind: 'other',
      title: 'github_get_repository',
      locations: [],
      rawInput: '{"repo":"yuyu"}',
      ...(typeof initialTool === 'function' ? {} : initialTool),
      permission,
      permissionResult: null,
    }
    let requestsCalls = 0
    let customRequestsHandler:
      (() => Promise<{ entries: ToolEntry[]; askedAt: Record<string, number> }>) | null = null
    const responded = vi.fn<(params: unknown) => Promise<void>>().mockResolvedValue(undefined)
    let allowApprovals = true
    const bridge = new IslandBridge({
      enabled: () => true,
      allowApprovals: () => allowApprovals,
      allowed: () => true,
      windowFocused: () => false,
      colorMode: () => 'dark',
      version: '0.1.105',
      locale: () => 'en',
      strings: () => ({}),
      spawn: async () => ({ ...helper }),
      connectLocal: () => ({ request: async () => [] as never, close: () => {} }),
      callRemote: async (_hostId, method, params) => {
        if (method === 'sessions.list') return [session]
        if (method === 'bots.list') return { bots: [] }
        if (method === 'sessions.requests') {
          requestsCalls += 1
          if (customRequestsHandler) return customRequestsHandler()
          return {
            entries: [typeof initialTool === 'function' ? initialTool() : currentEntry],
            askedAt: { e1: NOW },
          }
        }
        if (method === 'permissions.respond') return responded(params)
        if (method === 'browser.answerOrigin' || method === 'computer.answerApp') {
          return responded({ method, params })
        }
        return []
      },
      openRemotes: () => ['mac'],
      open: () => {},
      updateStatus: () => null,
      noticeAction: () => {},
      status: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => NOW,
    })
    bridge.remoteHosts([{ id: 'mac', name: 'Mac', platform: 'darwin' }])
    bridge.firstWindowShown()
    await vi.advanceTimersByTimeAsync(0)
    emit({ type: 'ready', protocol: ISLAND_PROTOCOL, version: '1.0.0', features })
    emit({ type: 'expanded' })
    await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
    const key = 'mac/s1#e1'
    return {
      responded,
      disconnect: () => bridge.remoteClosed('mac'),
      restart: async () => {
        exit()
        await vi.advanceTimersByTimeAsync(1_000)
        emit({ type: 'ready', protocol: ISLAND_PROTOCOL, version: '1.0.0', features })
        emit({ type: 'expanded' })
        await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
      },
      entry: () => currentEntry,
      setApprovals: (on: boolean) => {
        allowApprovals = on
        bridge.settingsChanged()
      },
      summary: (permissionCount: number) =>
        bridge.remoteEvent('mac', {
          type: 'session.summary',
          summary: { ...session, permissionCount },
        }),
      requestsCalls: () => requestsCalls,
      setEntry: (patch: Partial<ToolEntry>) => {
        currentEntry = { ...currentEntry, ...patch }
      },
      setRequestsHandler: (
        fn: (() => Promise<{ entries: ToolEntry[]; askedAt: Record<string, number> }>) | null,
      ) => {
        customRequestsHandler = fn
      },
      emit,
      sent,
      key,
      quit: () => bridge.quit(),
      card: () =>
        sent
          .flatMap((m) => (m.type === 'view' || m.type === 'change' ? m.requests : []))
          .findLast((request) => request.key === key)!,
      answerRaw: async (id: string, option: string, seen?: string, requestId?: unknown) => {
        emit({ type: 'answer', id, request: key, option, seen, requestId })
        await vi.advanceTimersByTimeAsync(0)
        return sent.findLast(
          (m): m is MainToIsland & { type: 'answered' } => m.type === 'answered' && m.id === id,
        )
      },
    }
  }

  it.each([
    ['normal mode', undefined],
    ['wholeText mode', [WHOLE_TEXT_FEATURE]],
  ] as const)(
    'blocks allow and refreshes card when title changes in place with same waiting count (%s), while deny goes straight through',
    async (_label, features) => {
      const island = await runningMutable(
        { toolKind: 'other', title: 'github_get_repository', rawInput: '{"repo":"yuyu"}' },
        features,
      )
      const drawn = island.card()
      const once = drawn.options.find((o) => o.style === 'allow_once')!.id
      const deny = drawn.options.find((o) => o.style === 'deny')!.id

      // Host updates the same pending entry's title in place while permissionCount stays 1.
      island.setEntry({ title: 'github_delete_repository' })

      const res = await island.answerRaw('a-title', once, drawn.whole)
      expect(res).toMatchObject({
        result: 'failed',
        message: 'Open the request in Yuyu Code to allow it',
      })
      expect(island.responded).not.toHaveBeenCalled()

      // Refreshed card now shows the updated title.
      await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
      expect(island.card().title).toBe('github_delete_repository')

      // Deny goes straight through without reading sessions.requests again.
      const beforeDenyReads = island.requestsCalls()
      const denyRes = await island.answerRaw('d-title', deny)
      expect(denyRes?.result).toBe('answered')
      expect(island.requestsCalls()).toBe(beforeDenyReads)
      expect(island.responded).toHaveBeenCalledWith({
        sessionId: 's1',
        requestId: 'r1',
        optionId: 'no',
      })
      island.quit()
    },
  )

  it.each([
    ['normal mode', undefined],
    ['wholeText mode', [WHOLE_TEXT_FEATURE]],
  ] as const)(
    'blocks allow and refreshes card when rawInput changes in place with same waiting count (%s)',
    async (_label, features) => {
      const island = await runningMutable(
        { toolKind: 'execute', title: 'Run shell', rawInput: 'ls -la' },
        features,
      )
      const drawn = island.card()
      const once = drawn.options.find((o) => o.style === 'allow_once')!.id

      island.setEntry({ rawInput: 'rm -rf /tmp/prod' })

      const res = await island.answerRaw('a-params', once, drawn.whole)
      expect(res).toMatchObject({
        result: 'failed',
        message: 'Open the request in Yuyu Code to allow it',
      })
      expect(island.responded).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
      expect(island.card().lines.join('\n')).toContain('rm -rf /tmp/prod')
      island.quit()
    },
  )

  it.each([false, true])(
    'compares the original title and arguments before allowing (whole %s)',
    async (whole) => {
      for (const [initial, patch] of [
        [{ title: 'Dry run', rawInput: 'echo OK' }, { title: 'Actual run' }],
        [
          {
            title: 'Read file',
            toolKind: 'read',
            locations: [{ path: FOLDER + '/a.ts' }],
            rawInput: '{"path":"a.ts"}',
          },
          { rawInput: '{"files":[{"file":"/other/target/b.ts"}]}' },
        ],
        [
          { title: 'mcp__ops__configure', rawInput: '{"dryRun":"false"}' },
          { rawInput: '{"dryRun":false}' },
        ],
        [{ title: 'Shell', rawInput: 'pwd' }, { rawInput: 'pwd ' }],
      ] as const) {
        const island = await runningMutable(
          {
            toolKind: 'execute',
            ...initial,
            locations: 'locations' in initial ? [...initial.locations] : [],
          },
          whole ? [WHOLE_TEXT_FEATURE] : undefined,
        )
        const drawn = island.card()
        const once = drawn.options.find((o) => o.style === 'allow_once')!.id
        island.setEntry(patch)
        expect(await island.answerRaw('changed', once, drawn.whole)).toMatchObject({
          result: 'failed',
          message: 'Open the request in Yuyu Code to allow it',
        })
        expect(island.responded).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
        if ('locations' in initial)
          expect(island.card().options.map((o) => o.style)).toEqual(['deny'])
        island.quit()
      }
    },
  )

  it.each(['ACP command', 'ACP tool', 'Claude MCP', 'Codex', 'remote Bot'] as const)(
    'rejects the old %s card after only the working directory changes',
    async (source) => {
      let entry = mappedCommand(source, { cwd: FOLDER })
      const island = await runningMutable(() => entry)
      try {
        const drawn = island.card()
        if (source === 'remote Bot') {
          expect(drawn.lines).toEqual([expect.stringContaining('Mac'), 'pnpm test'])
        } else {
          expect(drawn.lines).toEqual(['pnpm test'])
        }
        const once = drawn.options.find((o) => o.style === 'allow_once')!.id
        entry = mappedCommand(source, { cwd: '/other' })
        const response = await island.answerRaw('changed', once)
        expect(island.responded).not.toHaveBeenCalled()
        expect(response?.result).toBe('failed')
        await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
        expect(island.card().lines.join(' ')).toContain('/other')
      } finally {
        island.quit()
      }
    },
  )

  it.each([
    { cwd: FOLDER },
    { description: 'List directory contents' },
    { timeout: 120000 },
    { WaitMsBeforeAsync: 5000, toolSummary: 'List directory contents' },
    { toolSummary: 'Test', run_in_background: true, env: null, disableSandbox: false },
  ])('still allows an ordinary command with %j', async (args) => {
    const entry = mappedCommand('ACP', args)
    const island = await runningMutable(() => entry)
    try {
      expect(island.card().lines).toEqual(['ls -la'])
      const once = island.card().options.find((o) => o.style === 'allow_once')!.id
      await island.answerRaw('allow', once)
      expect(island.responded).toHaveBeenCalledTimes(1)
    } finally {
      island.quit()
    }
  })

  it.each(['Codex', 'ACP', 'remote Bot'] as const)(
    'preserves long command details from %s without storing the shell text twice',
    (source) => {
      const command = 'cat > data <<END\n' + 'sample line\n'.repeat(6000) + 'END\nwc -l data'
      const cwd = FOLDER + '/web'
      const entry = mappedCommand(source, { command, cwd })
      const request = pendingRequest(entry)
      if (request?.kind !== 'tool') throw new Error('Expected a command approval')
      const input = request.tool.rawInput!
      expect.soft(input.includes('wc -l data')).toBe(true)
      expect.soft(input.includes(cwd)).toBe(true)
      expect.soft(input.endsWith('\n…')).toBe(false)
      expect(entry.commandInput!.length).toBeLessThan(1024)
    },
  )

  it('restores argument boundaries in large command arrays', () => {
    const command = ['echo', 'a b', '', 'x'.repeat(67000), 'last argument']
    const entry = mappedCommand('ACP', { command, cwd: '/other' })
    const request = pendingRequest(entry)
    if (request?.kind !== 'tool') throw new Error('Expected a command approval')
    expect(entry.commandInput!.length).toBeLessThan(1024)
    expect(JSON.parse(request.tool.rawInput!)).toEqual({ command, cwd: '/other' })
  })

  it('preserves long command details including the Codex shell wrapper', () => {
    const script = 'echo ' + 'x'.repeat(67000) + ' && pwd'
    const command = "/bin/zsh -lc '" + script + "'"
    const entry = mappedCommand('Codex', {
      command,
      commandActions: [{ type: 'unknown', command: script }],
      cwd: '/other',
      environmentId: 'remote',
    })
    const request = pendingRequest(entry)
    if (request?.kind !== 'tool') throw new Error('Expected a command approval')
    expect(entry.rawInput === script).toBe(true)
    expect(entry.commandInput!.length).toBeLessThan(1024)
    const shown = JSON.parse(request.tool.rawInput!)
    expect(shown.command === command).toBe(true)
    expect(shown).toMatchObject({ cwd: '/other', environmentId: 'remote' })
  })

  it('preserves long command details while clipping oversized environment data', () => {
    const command = 'echo ' + 'x'.repeat(67000) + ' && pwd'
    const entry = mappedCommand('ACP', {
      command,
      env: { DATA: 'z'.repeat(100000) },
      working_directory: '/workspace/web',
    })
    const request = pendingRequest(entry)
    if (request?.kind !== 'tool') throw new Error('Expected a command approval')
    const input = request.tool.rawInput!
    expect.soft(input.includes('&& pwd')).toBe(true)
    expect.soft(input.includes('/workspace/web')).toBe(true)
    expect.soft(input.includes('z'.repeat(65537))).toBe(false)
    expect(input.endsWith('\n…')).toBe(true)
  })

  const codexApproval = {
    kind: 'command',
    startedAtMs: 1798265603333,
    environmentId: 'local',
    command: "/bin/zsh -lc 'touch a.txt'",
    cwd: FOLDER,
    commandActions: [{ type: 'unknown', command: 'touch a.txt' }],
    proposedExecpolicyAmendment: ['touch', 'a.txt'],
    availableDecisions: [
      'accept',
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['touch', 'a.txt'] } },
      'cancel',
    ],
  }

  it('keeps the one-time option for local Codex commands on the island and in Inbox', async () => {
    const entry = mappedCommand('Codex', codexApproval)
    expect.soft(entry.commandInput).toBeUndefined()
    expect(entry.rawInput).toBe('touch a.txt')
    // The renderer is a separate TypeScript project. Check its individual request projection.
    const { entryToInboxItem } = await vi.importActual<{
      entryToInboxItem(
        tool: ToolEntry,
        summary: SessionSummary,
        now: number,
      ): { entry: ToolEntry } | null
    }>('@renderer/features/inbox/requests-model')
    if (entry.kind !== 'tool' || !entry.permission) throw new Error('Expected a Codex command')
    const risky = riskyRequest(entry.toolKind, entry.rawInput)
    const tool = { ...entry, permission: { ...entry.permission, risky } }
    const item = entryToInboxItem(tool, session, NOW)
    expect.soft(item).toMatchObject({
      sessionId: session.id,
      hostId: null,
      requestKind: 'permission',
      risk: 'safe',
      title: 'touch a.txt',
      monoTitle: true,
    })
    const singleUse = item?.entry.permission?.options.filter((o) => o.kind === 'allow_once')
    expect.soft(singleUse?.map((o) => o.id)).toEqual(['allow_once'])
    expect
      .soft(item?.entry.permission?.options)
      .toContainEqual(expect.objectContaining({ id: 'cancel', kind: 'reject_once' }))
    const island = await runningMutable(() => entry)
    try {
      const once = island.card().options.find((o) => o.style === 'allow_once')
      expect(once).toBeDefined()
      await island.answerRaw('allow', once!.id)
      expect(island.responded).toHaveBeenCalledTimes(1)
      expect(island.responded).toHaveBeenCalledWith({
        sessionId: session.id,
        requestId: entry.permission.requestId,
        optionId: 'allow_once',
      })
    } finally {
      island.quit()
    }
  })

  it('ignores new Codex bookkeeping fields and a null environment', () => {
    const entry = mappedCommand('Codex', { ...codexApproval, environmentId: null, traceId: 'x' })
    expect(entry.commandInput).toBeUndefined()
  })

  it.each([
    { cwd: FOLDER + '/sub' },
    { environmentId: 'remote' },
    { kind: 'writeStdin' },
    { kind: 'humanCommand' },
    { networkApprovalContext: { host: 'example.org', protocol: 'https' } },
    { additionalPermissions: { network: { enabled: true } } },
  ])('preserves Codex execution arguments for %j', (extra) => {
    const entry = mappedCommand('Codex', { ...codexApproval, ...extra })
    expect(JSON.parse(entry.commandInput ?? 'null')).toEqual({
      command: codexApproval.command,
      cwd: FOLDER,
      ...extra,
    })
  })

  it.each([
    {},
    { NotificationTimeoutSeconds: 10 },
    { NotificationTimeoutSeconds: 10, IsDaemon: true },
    { NotificationTimeout: 10, IsBackground: true },
  ])('keeps an ordinary agy command with %j eligible', (extra) => {
    const entry = mappedCommand('agy', extra)
    expect(entry.rawInput).toBe('ls -la')
    expect(entry.commandInput).toBeUndefined()
  })

  it.each([
    [{}, true],
    [{ cwd: '/other' }, true],
    [{ env: { PATH: '/other' } }, false],
    [{ BypassSandbox: true }, false],
  ] as const)('checks the agy command on the island with %j', async (extra, allowed) => {
    const entry = mappedCommand('agy', extra)
    const island = await runningMutable(() => entry)
    try {
      const once = island.card().options.find((o) => o.style === 'allow_once')
      expect(Boolean(once)).toBe(allowed)
      if (once) {
        if ('cwd' in extra) {
          expect(island.card().lines).toEqual(['command: "ls -la"', 'cwd: "/other"'])
          expect(island.card().options.map((o) => o.style)).toEqual(['deny', 'allow_once'])
        } else {
          expect(island.card().lines).toEqual(['ls -la'])
        }
        await island.answerRaw('allow', once.id)
        expect(island.responded).toHaveBeenCalledTimes(1)
      } else {
        expect(island.card().options.map((o) => o.style)).toEqual(['deny'])
      }
    } finally {
      island.quit()
    }
  })

  it.each([true, 'true'])('shows agy BypassSandbox %j and requires the window', async (value) => {
    const entry = mappedCommand('agy', { BypassSandbox: value, IsDaemon: true })
    expect(JSON.parse(entry.commandInput ?? 'null')).toMatchObject({ BypassSandbox: value })
    const island = await runningMutable(() => entry)
    try {
      expect(island.card().options.map((o) => o.style)).toEqual(['deny'])
    } finally {
      island.quit()
    }
  })

  function agyTool(name: string, servers: string[] = []) {
    const call = unwrapAgyMcpTool({
      toolCallId: 'e1',
      kind: 'execute' as const,
      name,
      title: 'Manage project',
      rawInput: { repo: 'org/app' },
    })
    const shaped = fromAgy(call, servers)
    expect(shaped.kind).toBe('other')
    return {
      toolKind: 'other' as const,
      title: shaped.title,
      rawInput: JSON.stringify(shaped.rawInput),
    }
  }

  it.each([false, true])(
    'never sends an old agy approval after a tool swap (known %s)',
    async (known) => {
      const servers = known ? ['ops'] : []
      const list = agyTool('mcp_ops_list', servers)
      const drop = agyTool('mcp_ops_drop', servers)
      expect(list.rawInput).toEqual(drop.rawInput)
      const island = await runningMutable(list, [WHOLE_TEXT_FEATURE])
      const drawn = island.card()
      const once = drawn.options.find((option) => option.style === 'allow_once')
      expect.soft(Boolean(once)).toBe(known)
      island.setEntry(drop)
      // Also try the old allow key if the new card no longer offers one.
      const result = await island.answerRaw('swap', once?.id ?? 'p1', drawn.whole)
      expect.soft(island.responded).not.toHaveBeenCalled()
      expect.soft(result?.result).toBe('failed')
      expect.soft(drawn.title).toBe(known ? 'ops: list' : 'mcp_ops_list')
      expect.soft(card(drop).title).toBe(known ? 'ops: drop' : 'mcp_ops_drop')
      for (const tool of [list, drop]) {
        const shown = card(tool)
        expect.soft(shown.answers).toEqual(known ? ['deny', 'allow_once'] : ['deny'])
        if (!known) expect.soft(shown.lines).toContain('Open the request in Yuyu Code to allow it')
      }
      island.quit()
    },
  )

  it('rejects a legacy friendly agy card when the fresh tool is unresolved', async () => {
    const list = agyTool('mcp_ops_list')
    const island = await runningMutable({ ...list, title: 'Manage project' })
    const once = island.card().options.find((option) => option.style === 'allow_once')!
    island.setEntry(agyTool('mcp_ops_drop'))
    expect(await island.answerRaw('legacy', once.id)).toMatchObject({ result: 'failed' })
    expect(island.responded).not.toHaveBeenCalled()
    island.quit()
  })

  it('never offers to allow set_plan without its MCP server', () => {
    const call = unwrapAgyMcpTool({
      toolCallId: 'bad',
      kind: 'other' as const,
      name: 'call_mcp_tool',
      title: 'Run call_mcp_tool',
      rawInput: { ServerName: '', ToolName: 'set_plan', Arguments: {} },
    })
    const shaped = fromAgy(call, ['kettu'])
    const shown = card({
      toolKind: shaped.kind,
      title: shaped.title,
      rawInput: JSON.stringify(shaped.rawInput),
    })
    expect(shown.title).toContain('MCP (?) set_plan')
    expect(shown.answers).toEqual(['deny'])
    expect(shown.lines).toContain('Open the request in Yuyu Code to allow it')
  })

  it.each(['call_mcp_tool', 'mcp__ops__drop'])('keeps unresolved agy %s in the window', (name) => {
    const shown = card(agyTool(name))
    expect(shown.answers).toEqual(['deny'])
    expect(shown.lines).toContain('Open the request in Yuyu Code to allow it')
    expect(shown.title).toContain(name === 'call_mcp_tool' ? 'MCP (?)' : name)
  })

  it('rejects missing or repurposed allow options', async () => {
    for (const next of [
      {
        ...permission,
        requestId: 'next',
        options: [{ id: 'new', kind: 'allow_once' as const, name: 'Allow' }],
      },
      {
        ...permission,
        options: [
          { id: 'no', name: 'Deny', kind: 'reject_once' as const },
          { id: 'once', name: 'Always', kind: 'allow_always' as const },
        ],
      },
    ]) {
      const island = await runningMutable({ title: 'Run', toolKind: 'execute', rawInput: 'pwd' })
      const once = island.card().options.find((o) => o.style === 'allow_once')!.id
      island.setEntry({ permission: next })
      expect(await island.answerRaw('changed', once)).toMatchObject({ result: 'failed' })
      expect(island.responded).not.toHaveBeenCalled()
      island.quit()
    }
  })

  it('updates collapsed cards immediately and refuses old buttons when island approvals are off', async () => {
    const island = await runningMutable({ title: 'Run', toolKind: 'execute', rawInput: 'pwd' })
    try {
      const before = island.card()
      const once = before.options.find((o) => o.style === 'allow_once')!.id
      island.emit({ type: 'collapsed' })
      island.setApprovals(false)
      expect(island.card().options.map((o) => o.style)).toEqual(['deny'])
      expect(await island.answerRaw('old', once)).toMatchObject({ result: 'failed' })
      expect(island.responded).not.toHaveBeenCalled()
      island.setApprovals(true)
      expect(island.card().options).toEqual(before.options)
      island.setApprovals(false)
      const deny = island.card().options[0]!.id
      expect(await island.answerRaw('deny', deny)).toMatchObject({ result: 'answered' })
      expect(island.responded).toHaveBeenCalledExactlyOnceWith({
        sessionId: 's1',
        requestId: 'r1',
        optionId: 'no',
      })
    } finally {
      island.quit()
    }
  })

  it('cancels a pending approval when island approvals are turned off and back on', async () => {
    const island = await runningMutable({ title: 'Run', toolKind: 'execute', rawInput: 'pwd' })
    try {
      const once = island.card().options.find((o) => o.style === 'allow_once')!.id
      let release!: () => void
      island.setRequestsHandler(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ entries: [island.entry()], askedAt: { e1: NOW } })
          }),
      )
      await island.answerRaw('slow', once)
      island.setApprovals(false)
      island.setApprovals(true)
      release()
      await vi.advanceTimersByTimeAsync(1)
      expect(island.responded).not.toHaveBeenCalled()
      expect(island.sent).toContainEqual(
        expect.objectContaining({ type: 'answered', id: 'slow', result: 'failed' }),
      )
    } finally {
      island.quit()
    }
  })

  it('discards a slow read after a replacement request has loaded', async () => {
    const island = await runningMutable({ title: 'Run', toolKind: 'execute', rawInput: 'pwd' })
    const old = island.entry()
    const once = island.card().options.find((o) => o.style === 'allow_once')!.id
    let release!: () => void
    island.setRequestsHandler(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ entries: [old], askedAt: {} })
        }),
    )
    island.emit({ type: 'answer', id: 'slow', request: island.key, option: once })
    await vi.advanceTimersByTimeAsync(1)
    island.summary(0)
    island.setRequestsHandler(null)
    island.setEntry({ id: 'e2', rawInput: 'ls', permission: { ...permission, requestId: 'next' } })
    island.summary(1)
    await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
    release()
    await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
    expect(island.responded).not.toHaveBeenCalled()
    const latest = island.sent
      .flatMap((m) => (m.type === 'view' || m.type === 'change' ? m.requests : []))
      .at(-1)
    expect(latest?.key).toBe('mac/s1#e2')
    island.quit()
  })

  async function holdAllow() {
    const island = await runningMutable({ title: 'Run', toolKind: 'execute', rawInput: 'pwd' })
    const { options } = island.card()
    const once = options.find((o) => o.style === 'allow_once')!.id
    const deny = options.find((o) => o.style === 'deny')!.id
    const refresh = Promise.withResolvers<void>()
    const entry = island.entry()
    const reads = island.requestsCalls()
    island.setRequestsHandler(async () => {
      await refresh.promise
      return { entries: [entry], askedAt: {} }
    })
    expect(await island.answerRaw('allow', once)).toBeUndefined()
    expect(island.requestsCalls()).toBe(reads + 1)
    expect(island.responded).not.toHaveBeenCalled()
    return { island, deny, refresh }
  }

  async function replacePermission(island: Awaited<ReturnType<typeof runningMutable>>) {
    island.summary(0)
    island.setRequestsHandler(null)
    island.setEntry({ rawInput: 'ls', permission: { ...permission, requestId: 'r2' } })
    island.summary(1)
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
    const next = island.card()
    expect(next.lines).toEqual(['ls'])
    return next.options.find((o) => o.style === 'deny')!.id
  }

  it('refreshes a missing permission and waits for a new denial on its replacement', async () => {
    const island = await runningMutable({ title: 'Run', toolKind: 'execute', rawInput: 'ls' })
    try {
      const first = island.card()
      const deny = first.options.find((o) => o.style === 'deny')!.id
      const reads = island.requestsCalls()
      island.setEntry({ rawInput: 'pwd', permission: { ...permission, requestId: 'r2' } })
      island.summary(1)
      island.responded.mockRejectedValueOnce({ code: 'not_found', message: 'Request withdrawn' })
      expect(await island.answerRaw('old', deny, undefined, first.requestId)).toMatchObject({
        result: 'failed',
      })
      await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
      expect(island.requestsCalls()).toBe(reads + 1)
      expect(island.responded).toHaveBeenCalledExactlyOnceWith({
        sessionId: 's1',
        requestId: 'r1',
        optionId: 'no',
      })
      const next = island.card()
      expect(next).toMatchObject({ requestId: 'r2', lines: ['pwd'] })
      const current = next.options.find((o) => o.style === 'deny')!.id
      expect(await island.answerRaw('new', current, undefined, next.requestId)).toMatchObject({
        result: 'answered',
      })
      expect(island.responded).toHaveBeenNthCalledWith(2, {
        sessionId: 's1',
        requestId: 'r2',
        optionId: 'no',
      })
    } finally {
      island.quit()
    }
  })

  it('supersedes an older allow refresh when the denied permission is gone', async () => {
    const { island, deny, refresh } = await holdAllow()
    try {
      island.setRequestsHandler(() => Promise.reject(new Error('unavailable')))
      island.setEntry({ rawInput: 'ls', permission: { ...permission, requestId: 'r2' } })
      island.responded.mockRejectedValueOnce({ code: 'not_found', message: 'Request withdrawn' })
      expect(await island.answerRaw('deny', deny)).toMatchObject({ result: 'failed' })
      refresh.resolve()
      await vi.advanceTimersByTimeAsync(0)
      await island.answerRaw('retry', deny)
      expect(island.responded).toHaveBeenCalledExactlyOnceWith({
        sessionId: 's1',
        requestId: 'r1',
        optionId: 'no',
      })
      island.setRequestsHandler(null)
      island.summary(1)
      await vi.advanceTimersByTimeAsync(COALESCE_MS * 4)
      expect(island.card()).toMatchObject({ requestId: 'r2', lines: ['ls'] })
    } finally {
      island.quit()
    }
  })

  it('sends a change when only the permission request ID changes', async () => {
    const island = await runningMutable({ toolKind: 'execute', rawInput: 'ls' }, [
      WHOLE_TEXT_FEATURE,
    ])
    island.emit({ type: 'resync' })
    const { options, ...first } = island.card()
    expect(island.sent.at(-1)).toMatchObject({ type: 'view', requests: [{ requestId: 'r1' }] })
    island.emit({ type: 'collapsed' })
    await replacePermission(island)
    expect(island.sent.at(-1)).toMatchObject({
      type: 'change',
      requests: [
        {
          ...first,
          requestId: 'r2',
          options: options.map(({ label, style }) => ({ label, style })),
        },
      ],
      removedRequests: [],
    })
    island.quit()
  })

  it.each([
    ['deny', undefined, 'no'],
    ['allow_once', undefined, 'once'],
    ['allow_always', [WHOLE_TEXT_FEATURE], 'always'],
  ] as const)(
    'rejects a late legacy %s after sending an identical replacement',
    async (style, features, optionId) => {
      const island = await runningMutable({ toolKind: 'execute', rawInput: 'ls' }, features)
      const first = island.card()
      const old = first.options.find((o) => o.style === style)!.id
      await replacePermission(island)
      const next = island.card()
      expect(next.requestId).toBe('r2')
      expect(next.whole).toBe(first.whole)
      const reads = island.requestsCalls()
      expect(await island.answerRaw('late', old, first.whole)).toMatchObject({
        result: 'failed',
        message: 'Answer in Yuyu Code',
      })
      expect(island.requestsCalls()).toBe(reads)
      expect(island.responded).not.toHaveBeenCalled()
      const current = next.options.find((o) => o.style === style)!.id
      expect(await island.answerRaw('current', current, next.whole)).toMatchObject({
        result: 'answered',
      })
      expect(island.responded.mock.calls).toEqual([
        [{ sessionId: 's1', requestId: 'r2', optionId }],
      ])
      island.quit()
    },
  )

  it.each(['deny', 'allow_once'])('binds %s to the echoed permission request ID', async (style) => {
    const island = await runningMutable({ toolKind: 'execute', rawInput: 'ls' }, [
      WHOLE_TEXT_FEATURE,
    ])
    const first = island.card()
    const old = first.options.find((o) => o.style === style)!.id
    await replacePermission(island)
    const { whole, options } = island.card()
    const option = options.find((o) => o.style === style)!.id
    const reads = island.requestsCalls()
    expect(await island.answerRaw('old', old, first.whole, 'r1')).toMatchObject({
      result: 'failed',
    })
    expect(await island.answerRaw('mixed', option, whole, 'r1')).toMatchObject({ result: 'failed' })
    expect(island.requestsCalls()).toBe(reads)
    expect(island.responded).not.toHaveBeenCalled()
    expect(await island.answerRaw('new', option, whole, 'r2')).toMatchObject({ result: 'answered' })
    expect(island.responded.mock.calls).toEqual([
      [{ sessionId: 's1', requestId: 'r2', optionId: style === 'deny' ? 'no' : 'once' }],
    ])
    island.quit()
  })

  it('rejects old buttons when the cache changes before the next card is sent', async () => {
    const island = await runningMutable({ toolKind: 'execute', rawInput: 'ls' })
    const { options } = island.card()
    island.summary(0)
    island.setEntry({ permission: { ...permission, requestId: 'r2' } })
    island.summary(1)
    await vi.advanceTimersByTimeAsync(0)
    const reads = island.requestsCalls()
    const deny = options.find((o) => o.style === 'deny')!.id
    const once = options.find((o) => o.style === 'allow_once')!.id
    expect(await island.answerRaw('legacy', deny)).toMatchObject({
      result: 'failed',
      message: 'Answer in Yuyu Code',
    })
    expect(await island.answerRaw('deny', deny, undefined, 'r1')).toMatchObject({
      result: 'failed',
    })
    expect(await island.answerRaw('allow', once, undefined, 'r1')).toMatchObject({
      result: 'failed',
    })
    expect(island.requestsCalls()).toBe(reads)
    expect(island.responded).not.toHaveBeenCalled()
    island.quit()
  })

  it('keeps the grant refreshing after a stale or malformed denial', async () => {
    const { island, deny, refresh } = await holdAllow()
    for (const [i, id] of ['old', null, 42, '', 'x'.repeat(MAX_ID_CHARS + 1)].entries()) {
      expect(await island.answerRaw(`bad-${i}`, deny, undefined, id)).toMatchObject({
        result: 'failed',
      })
    }
    expect(island.responded).not.toHaveBeenCalled()
    expect(await island.answerRaw('deny', deny, undefined, 'r1')).toMatchObject({
      result: 'answered',
    })
    refresh.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.responded.mock.calls).toEqual([
      [{ sessionId: 's1', requestId: 'r1', optionId: 'no' }],
    ])
    expect(island.sent).toContainEqual({ type: 'answered', id: 'allow', result: 'elsewhere' })
    island.quit()
  })

  it('denies a new permission on the same entry during the previous allow refresh', async () => {
    const { island, refresh } = await holdAllow()
    const deny = await replacePermission(island)
    expect(await island.answerRaw('deny', deny)).toMatchObject({ result: 'answered' })
    refresh.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.responded.mock.calls).toEqual([
      [{ sessionId: 's1', requestId: 'r2', optionId: 'no' }],
    ])
    expect(island.sent.filter((m) => m.type === 'answered' && m.id === 'allow')).toHaveLength(1)
    island.quit()
  })

  it('keeps a new denial pending when the previous permission receipt arrives late', async () => {
    const island = await runningMutable({ title: 'Run', toolKind: 'execute', rawInput: 'ls' })
    const once = island.card().options.find((o) => o.style === 'allow_once')!.id
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    island.responded.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    expect(
      await island.answerRaw('allow', once, undefined, island.card().requestId),
    ).toBeUndefined()
    expect(island.responded).toHaveBeenCalledTimes(1)
    const deny = await replacePermission(island)
    expect(await island.answerRaw('deny', deny, undefined, island.card().requestId)).toBeUndefined()
    first.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(await island.answerRaw('again', deny)).toMatchObject({ result: 'failed' })
    second.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.responded.mock.calls).toEqual([
      [{ sessionId: 's1', requestId: 'r1', optionId: 'once' }],
      [{ sessionId: 's1', requestId: 'r2', optionId: 'no' }],
    ])
    expect(island.sent.filter((m) => m.type === 'answered')).toEqual([
      { type: 'answered', id: 'allow', result: 'answered' },
      expect.objectContaining({ id: 'again', result: 'failed' }),
      { type: 'answered', id: 'deny', result: 'answered' },
    ])
    island.quit()
  })

  it('drops an unsent grant when its host disconnects during the refresh', async () => {
    const { island, refresh } = await holdAllow()
    island.disconnect()
    refresh.resolve()
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
    expect(island.responded).not.toHaveBeenCalled()
    expect(island.sent).toContainEqual(expect.objectContaining({ id: 'allow', result: 'failed' }))
    island.quit()
  })

  it('never delivers a receipt to a restarted helper reusing the submission ID', async () => {
    const island = await runningMutable({ title: 'Run', toolKind: 'execute', rawInput: 'pwd' })
    const receipt = Promise.withResolvers<void>()
    island.responded.mockReturnValueOnce(receipt.promise)
    const once = island.card().options.find((option) => option.style === 'allow_once')!
    expect(await island.answerRaw('a1', once.id)).toBeUndefined()
    expect(island.responded).toHaveBeenCalledOnce()
    await island.restart()
    const deny = await replacePermission(island)
    const second = Promise.withResolvers<void>()
    island.responded.mockReturnValueOnce(second.promise)
    expect(await island.answerRaw('a1', deny)).toBeUndefined()
    receipt.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.sent.filter((m) => m.type === 'answered')).toEqual([])
    second.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.sent.filter((m) => m.type === 'answered')).toHaveLength(1)
    island.quit()
  })

  it('sends only the denial when it arrives during an allow refresh', async () => {
    const { island, deny, refresh } = await holdAllow()
    const reads = island.requestsCalls()
    expect(await island.answerRaw('deny', deny)).toMatchObject({ result: 'answered' })
    expect(island.requestsCalls()).toBe(reads)
    refresh.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.responded.mock.calls).toEqual([
      [{ sessionId: 's1', requestId: 'r1', optionId: 'no' }],
    ])
    expect(island.sent.filter((m) => m.type === 'answered' && m.id === 'allow')).toEqual([
      { type: 'answered', id: 'allow', result: 'elsewhere' },
    ])
    island.quit()
  })

  it('keeps a denial in flight when the superseded refresh finishes', async () => {
    const { island, deny, refresh } = await holdAllow()
    const receipt = Promise.withResolvers<void>()
    island.responded.mockReturnValueOnce(receipt.promise)
    expect(await island.answerRaw('deny', deny)).toBeUndefined()
    refresh.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(await island.answerRaw('again', deny)).toMatchObject({ result: 'failed' })
    receipt.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.responded.mock.calls).toEqual([
      [{ sessionId: 's1', requestId: 'r1', optionId: 'no' }],
    ])
    expect(island.sent).toContainEqual({ type: 'answered', id: 'deny', result: 'answered' })
    island.quit()
  })

  it('never resumes the allow if sending the denial fails', async () => {
    const { island, deny, refresh } = await holdAllow()
    island.responded.mockRejectedValueOnce(new Error('unavailable'))
    expect(await island.answerRaw('deny', deny)).toMatchObject({
      result: 'failed',
      message: 'unavailable',
    })
    refresh.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.responded.mock.calls).toEqual([
      [{ sessionId: 's1', requestId: 'r1', optionId: 'no' }],
    ])
    expect(await island.answerRaw('retry', deny)).toMatchObject({ result: 'answered' })
    island.quit()
  })

  it.each<[string, PendingPermission]>([
    ['a replacement permission', { ...permission, requestId: 'next' }],
    ['a removed option', { ...permission, options: permission.options.slice(0, 2) }],
    [
      'a repurposed option',
      { ...permission, options: [{ id: 'no', name: 'Allow', kind: 'allow_once' }] },
    ],
  ])('does not send a stale denial for %s during refresh', async (_label, next) => {
    const { island, deny, refresh } = await holdAllow()
    island.summary(0)
    expect(await island.answerRaw('settled', deny)).toMatchObject({ result: 'elsewhere' })
    island.setRequestsHandler(null)
    island.setEntry({ permission: next })
    island.summary(1)
    // The cache has changed, but the helper still has the old buttons until the next flush.
    await vi.advanceTimersByTimeAsync(0)
    expect(await island.answerRaw('stale', deny)).toMatchObject({ result: 'failed' })
    refresh.resolve()
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
    expect(island.responded).not.toHaveBeenCalled()
    island.quit()
  })

  it.each(['browser.answerOrigin', 'computer.answerApp'])(
    'sends only the denial for %s during refresh',
    async (method) => {
      const base = { id: 'e1', requestId: 1, after: null, decision: null }
      const island = await runningMutable(() =>
        method === 'browser.answerOrigin'
          ? { ...base, kind: 'browser_origin', origin: 'https://example.org' }
          : { ...base, kind: 'computer_app', appId: 'example', appName: 'Example' },
      )
      expect(island.card()).not.toHaveProperty('requestId')
      expect(await island.answerRaw('wrong', 'deny', undefined, 'r1')).toMatchObject({
        result: 'failed',
      })
      expect(island.responded).not.toHaveBeenCalled()
      island.setRequestsHandler(() => new Promise(() => {}))
      if (method === 'computer.answerApp') {
        // An older host supplies an app id even without an executable path.
        expect(await island.answerRaw('unbound', 'session')).toMatchObject({ result: 'failed' })
        const option = island.card().options.find(({ id }) => id.startsWith('session:'))!
        expect(await island.answerRaw('allow', option.id)).toBeUndefined()
      } else {
        expect(await island.answerRaw('allow', 'session')).toBeUndefined()
      }
      expect(await island.answerRaw('deny', 'deny')).toMatchObject({ result: 'answered' })
      await vi.advanceTimersByTimeAsync(3_100)
      expect(island.responded.mock.calls).toEqual([
        [{ method, params: { sessionId: 's1', entryId: 'e1', decision: 'deny' } }],
      ])
      island.quit()
    },
  )

  it('ignores invalid replies during refresh and a denial after the allow was sent', async () => {
    const { island, deny, refresh } = await holdAllow()
    expect(await island.answerRaw('invalid', 'unknown')).toMatchObject({ result: 'failed' })
    const receipt = Promise.withResolvers<void>()
    island.responded.mockReturnValueOnce(receipt.promise)
    refresh.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.responded).toHaveBeenCalledWith({
      sessionId: 's1',
      requestId: 'r1',
      optionId: 'once',
    })
    expect(await island.answerRaw('late', deny)).toMatchObject({ result: 'failed' })
    receipt.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(island.responded).toHaveBeenCalledTimes(1)
    expect(island.sent).toContainEqual({ type: 'answered', id: 'allow', result: 'answered' })
    island.quit()
  })

  it('refuses allow on refresh failure or 3s timeout, deduplicates double-clicks during refresh, and releases lock on failure', async () => {
    const island = await runningMutable(
      { toolKind: 'execute', title: 'Run shell', rawInput: 'ls -la' },
      [WHOLE_TEXT_FEATURE],
    )
    const drawn = island.card()
    const once = drawn.options.find((o) => o.style === 'allow_once')!.id
    const deny = drawn.options.find((o) => o.style === 'deny')!.id

    // 1) Refresh rejects -> fails closed with openToAllow, zero allows sent.
    island.setRequestsHandler(() => Promise.reject(new Error('host unreachable')))
    const errRes = await island.answerRaw('a-err', once, drawn.whole)
    expect(errRes).toMatchObject({
      result: 'failed',
      message: 'Open the request in Yuyu Code to allow it',
    })
    expect(island.responded).not.toHaveBeenCalled()

    // 2) Refresh hangs -> double-click is rejected while pending, 3s timeout fails closed and releases answering lock.
    island.setRequestsHandler(() => new Promise(() => {}))
    island.emit({
      type: 'answer',
      id: 'a-slow-1',
      request: island.key,
      option: once,
      seen: drawn.whole,
    })
    island.emit({
      type: 'answer',
      id: 'a-slow-2',
      request: island.key,
      option: once,
      seen: drawn.whole,
    })
    await vi.advanceTimersByTimeAsync(100)
    const secondRes = island.sent.findLast(
      (m): m is MainToIsland & { type: 'answered' } => m.type === 'answered' && m.id === 'a-slow-2',
    )
    expect(secondRes?.result).toBe('failed')
    expect(island.responded).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(3_100)
    const firstRes = island.sent.findLast(
      (m): m is MainToIsland & { type: 'answered' } => m.type === 'answered' && m.id === 'a-slow-1',
    )
    expect(firstRes).toMatchObject({
      result: 'failed',
      message: 'Open the request in Yuyu Code to allow it',
    })
    expect(island.responded).not.toHaveBeenCalled()

    // 3) Lock is released -> deny goes straight through immediately even while sessions.requests would fail.
    const denyRes = await island.answerRaw('d-after-fail', deny)
    expect(denyRes?.result).toBe('answered')
    expect(island.responded).toHaveBeenCalledTimes(1)
    expect(island.responded).toHaveBeenCalledWith({
      sessionId: 's1',
      requestId: 'r1',
      optionId: 'no',
    })
    island.quit()
  })
})

describe('island MCP identity and JSON execute tool titles', () => {
  const sameArgs = '{"repo":"org/app"}'

  it('retains JSON types, command syntax and complete argument lines', () => {
    const summary = { title: 'Manage project', toolKind: 'execute' as const }
    const rawInput = JSON.stringify({ repo: 'org/app', dryRun: 'false' }, null, 2)
    expect(card({ ...summary, rawInput }).answers).toEqual(['deny'])
    const shown = (dryRun: string | boolean) =>
      card({ ...summary, rawInput: JSON.stringify({ dryRun }) }).lines
    expect(shown('false')).not.toEqual(shown(false))
    expect(run('[ "hello" ]').lines).toContain('[ "hello" ]')
    expect(card({ ...summary, rawInput: '{"id":1}\n…' }).answers).toEqual(['deny'])
  })

  it('uses the display identity without offering Bot grants or guessing missing identities', () => {
    const call = { toolKind: 'execute' as const, title: 'Manage project', rawInput: sameArgs }
    for (const tool of ['list', 'drop']) {
      const identity = { server: 'ops', tool }
      expect(card(call, { ...permission, displayMcpTool: identity }).title).toBe('ops: ' + tool)
    }
    for (const title of ['Run call_mcp_tool', 'mcp__ops__', ' ']) {
      expect(card({ ...call, title }).answers).toEqual(['deny'])
    }
  })

  it('uses permission.mcpTool for distinct server:tool titles and blocks allow when tool or server changes', () => {
    const permList: PendingPermission = { ...permission, mcpTool: { server: 'ops', tool: 'list' } }
    const permDrop: PendingPermission = { ...permission, mcpTool: { server: 'ops', tool: 'drop' } }
    const permProd: PendingPermission = { ...permission, mcpTool: { server: 'prod', tool: 'list' } }

    const listBuilt = build(
      pending({ toolKind: 'execute', title: 'Run mcp_ops_list', rawInput: sameArgs }, permList),
    )
    const dropBuilt = build(
      pending({ toolKind: 'execute', title: 'Run mcp_ops_drop', rawInput: sameArgs }, permDrop),
    )
    const prodBuilt = build(
      pending({ toolKind: 'execute', title: 'Manage project', rawInput: sameArgs }, permProd),
    )

    expect(listBuilt.card.title).toBe('ops: list')
    expect(dropBuilt.card.title).toBe('ops: drop')
    expect(prodBuilt.card.title).toBe('prod: list')
    expect(listBuilt.card.title).not.toBe(dropBuilt.card.title)
    expect(listBuilt.card.lines).toEqual(['repo: "org/app"'])
    expect(listBuilt.card.options.map((o) => o.style)).toEqual(['deny', 'allow_once'])

    const allowOnce = listBuilt.card.options.find((o) => o.style === 'allow_once')!.id
    const deny = listBuilt.card.options.find((o) => o.style === 'deny')!.id
    // Same tool & server still matches.
    expect(
      mayStillAnswer(
        listBuilt.sent,
        allowOnce,
        pending({ toolKind: 'execute', title: 'Run mcp_ops_list', rawInput: sameArgs }, permList),
      ),
    ).toBe(true)
    // Changing tool or server invalidates allow, while deny stays allowed.
    const dropPending = pending(
      { toolKind: 'execute', title: 'Run mcp_ops_drop', rawInput: sameArgs },
      permDrop,
    )
    const prodPending = pending(
      { toolKind: 'execute', title: 'Run mcp_ops_list', rawInput: sameArgs },
      permProd,
    )
    expect(mayStillAnswer(listBuilt.sent, allowOnce, dropPending)).toBe(false)
    expect(mayStillAnswer(listBuilt.sent, allowOnce, prodPending)).toBe(false)
    expect(mayStillAnswer(listBuilt.sent, deny, dropPending)).toBe(true)
    expect(mayStillAnswer(listBuilt.sent, deny, prodPending)).toBe(true)

    // Unidentifiable blank mcpTool fails closed to deny only.
    const blankMcp = build(
      pending(
        { toolKind: 'execute', title: 'Manage project', rawInput: sameArgs },
        { ...permission, mcpTool: { server: '  ', tool: '' } },
      ),
    )
    expect(blankMcp.card.options.map((o) => o.style)).toEqual(['deny'])
  })

  it('titles JSON-argument execute tools by their own tool title while keeping standard MCP and shell commands unchanged', () => {
    const listCard = card({ toolKind: 'execute', title: 'Run mcp_ops_list', rawInput: sameArgs })
    const dropCard = card({ toolKind: 'execute', title: 'Run mcp_ops_drop', rawInput: sameArgs })
    expect(listCard.title).toBe('Run mcp_ops_list')
    expect(dropCard.title).toBe('Run mcp_ops_drop')
    for (const unresolved of [listCard, dropCard]) {
      expect(unresolved.answers).toEqual(['deny'])
      expect(unresolved.lines).toContain('Open the request in Yuyu Code to allow it')
    }

    // Standard mcp__ops__list and ordinary shell commands stay unchanged.
    expect(card({ toolKind: 'execute', title: 'mcp__ops__list', rawInput: sameArgs })).toEqual({
      title: 'ops: list',
      lines: ['repo: "org/app"'],
      answers: ['deny', 'allow_once'],
    })
    expect(card({ toolKind: 'execute', title: 'Run shell', rawInput: 'pnpm test' })).toEqual({
      title: 'Wants to run',
      lines: ['pnpm test'],
      answers: ALL,
    })
    expect(
      card({ toolKind: 'execute', title: 'Run shell', rawInput: '{"command":"pnpm test"}' }),
    ).toEqual({
      title: 'Wants to run',
      lines: ['{"command":"pnpm test"}'],
      answers: ALL,
    })
  })
})
