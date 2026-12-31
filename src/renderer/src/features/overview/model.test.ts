import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { BotRequest } from '@shared/bots'
import { buildRunningNowTasks } from '@shared/home-inbox'
import type { PendingPermission, ProjectMcpEntry, ThreadEntry, ToolEntry } from '@shared/thread'
import type { TaskStepSummary, TaskSummary } from '@shared/workflow'
import { botTaskLists, botTodayCount } from '@renderer/features/bots/bot-tasks'
import {
  hasUnlistedFilePaths,
  unshownRawParams,
} from '@renderer/features/session/entries/raw-params'
import { blockingFactsOf, isPathInsideProject } from './home-helpers'
import {
  batchOptionsOf,
  entryToInboxItem,
  isEntryWaiting,
  isHostRequestsBucketFresh,
  isReplicaFresh,
  pickFresherRequestEntry,
  reconcileWaitingEntries,
  shouldIncludeReplicaOnlyEntry,
  shouldIncludeReplicaOnlyWaiting,
  waitingEntriesOfState,
} from './inbox-model'
import { messagePreview } from './message-preview'
import { frontStep, overviewRows, runningJobs, taskSteps } from './model'

const NOW = new Date(2026, 11, 23, 15).getTime()

function step(id: string, state: TaskStepSummary['state']): TaskStepSummary {
  return {
    id,
    name: id,
    state,
    rounds: 1,
    agentId: null,
    sessionId: null,
    startedAt: null,
    endedAt: null,
  }
}

function task(id: string, overrides: Partial<TaskSummary>): TaskSummary {
  return {
    id,
    projectPath: '/repo',
    title: id,
    status: 'running',
    steps: [],
    needsYou: false,
    error: false,
    running: false,
    archivedAt: null,
    unread: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as TaskSummary
}

function session(id: string, overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id,
    title: id,
    projectPath: '/repo',
    status: 'ready',
    permissionCount: 0,
    origin: 'user',
    parentId: null,
    archivedAt: null,
    updatedAt: NOW,
    ...overrides,
  } as SessionSummary
}

function request(id: string, overrides: Partial<BotRequest>): BotRequest {
  return {
    id,
    botId: 'bot',
    title: id,
    status: 'running',
    createdAt: NOW - 60_000,
    updatedAt: NOW,
    startedAt: NOW - 50_000,
    endedAt: null,
    archivedAt: null,
    ...overrides,
  } as BotRequest
}

describe('what Overview counts (#963)', () => {
  it('puts a stuck workflow under needs-you, at the step it stopped at', () => {
    // Three branches met in one step, whose merge failed while a fourth still works.
    const stuck = task('stuck', {
      needsYou: true,
      needKinds: ['stuck'],
      error: true,
      running: true,
      steps: [step('build', 'done'), step('docs', 'running'), step('merge', 'error')],
    })
    const rows = overviewRows({ stuck, fine: task('fine', { running: true }) }, [])
    expect(rows.map((row) => [row.key, row.state])).toEqual([
      ['task:stuck', 'you'],
      ['task:fine', 'running'],
    ])
    expect(frontStep(taskSteps(stuck, (_id, name) => name))?.id).toBe('merge')
  })

  it('leaves a session that was cut off out of the running jobs', () => {
    const jobs = buildRunningNowTasks({
      tasks: { waits: task('waits', { needsYou: true, needKinds: ['person'] }) },
      sessionsById: {
        works: session('works', { status: 'running' }),
        cut: session('cut', { interrupted: { at: NOW, reason: 'restart' } }),
      },
      hostOfPath: () => null,
      sessionTitleOf: (summary) => summary.title ?? '',
      labels: {
        waitingNeedsYou: '',
        runningStep: '',
        startingStep: '',
        pausedStep: '',
        waitingBgStep: '',
        untitledRoutine: '',
        subSessionsRunning: String,
      },
    })
    expect(jobs.map((job) => job.targetId).sort()).toEqual(['cut', 'waits', 'works'])
    expect(runningJobs(jobs).map((job) => job.targetId)).toEqual(['works'])
  })

  it('leaves cancelled Bot work out of the count for today, as its list does', () => {
    const requests = [
      request('works', {}),
      request('done', { status: 'delivered', endedAt: NOW }),
      request('cancelled', { status: 'cancelled', endedAt: NOW }),
    ]
    expect(botTodayCount(botTaskLists(requests, NOW), NOW)).toBe(2)
  })

  it('does not count notice-only project_mcp cards as waiting in the inbox', () => {
    const base: ProjectMcpEntry = {
      kind: 'project_mcp',
      id: 'pmcp-1',
      servers: [{ name: 'local-tool', target: 'npx tool' }],
      decision: null,
      after: null,
    }
    const noticeOnly: ProjectMcpEntry = { ...base, id: 'pmcp-notice', notice: true }
    const decided: ProjectMcpEntry = { ...base, id: 'pmcp-decided', decision: 'skip' }
    const summary = session('s-1', { agentId: 'claude-code' })

    expect(isEntryWaiting(noticeOnly)).toBe(false)
    expect(entryToInboxItem(noticeOnly, summary, NOW)).toBeNull()
    expect(isEntryWaiting(base)).toBe(true)
    expect(entryToInboxItem(base, summary, NOW)?.entryId).toBe('pmcp-1')
    expect(isEntryWaiting(decided)).toBe(false)
  })

  it('hides JSON rawInput values for execute and delete tools in inbox titles', () => {
    const perm: PendingPermission = {
      requestId: 'req-1',
      options: [
        { id: 'allow', name: 'Allow once', kind: 'allow_once' },
        { id: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const summary = session('s-2', { agentId: 'claude-code' })
    const makeTool = (overrides: Partial<ToolEntry>): ToolEntry => ({
      kind: 'tool',
      id: 'tool-1',
      title: 'Run vault_lookup',
      toolKind: 'execute',
      status: 'pending',
      content: [],
      locations: [],
      permission: perm,
      permissionResult: null,
      ...overrides,
    })

    const execSecret = entryToInboxItem(
      makeTool({ rawInput: '{"secret":"top-secret"}' }),
      summary,
      NOW,
    )
    expect(execSecret?.title).toBe('vault_lookup')
    expect(execSecret?.title).not.toContain('top-secret')
    expect(execSecret?.monoTitle).toBe(false)

    const execSummary = entryToInboxItem(
      makeTool({
        id: 'tool-2',
        rawInput: '{"secret":"top-secret","toolSummary":"Check signing key"}',
      }),
      summary,
      NOW,
    )
    expect(execSummary?.title).toBe('Check signing key')
    expect(execSummary?.title).not.toContain('top-secret')

    const deleteSecret = entryToInboxItem(
      makeTool({
        id: 'tool-3',
        toolKind: 'delete',
        title: 'delete_credential',
        rawInput: '{"secret":"top-secret"}',
      }),
      summary,
      NOW,
    )
    expect(deleteSecret?.title).toBe('delete_credential')
    expect(deleteSecret?.title).not.toContain('top-secret')

    const shellCmd = entryToInboxItem(
      makeTool({ id: 'tool-4', title: 'Bash', rawInput: 'pnpm test' }),
      summary,
      NOW,
    )
    expect(shellCmd?.title).toBe('pnpm test')
    expect(shellCmd?.monoTitle).toBe(true)
  })
})

describe('Overview batch approval eligibility', () => {
  const safePerm: PendingPermission = {
    requestId: 'req-1',
    risk: 'safe',
    options: [
      { id: 'once', name: 'Allow once', kind: 'allow_once' },
      { id: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  }

  function toolEntry(overrides: Partial<ToolEntry>): ToolEntry {
    return {
      kind: 'tool',
      id: 't1',
      title: 'Read file',
      toolKind: 'read',
      status: 'pending',
      locations: [{ path: '/repo/src/a.ts' }],
      content: [],
      permission: safePerm,
      permissionResult: null,
      ...overrides,
    } as ToolEntry
  }

  it('allows single-file read and single-step single-line safe commands', () => {
    const readItem = entryToInboxItem(toolEntry({}), session('s1', {}), NOW)
    expect(readItem?.batchEligible).toBe(true)

    const cmdItem = entryToInboxItem(
      toolEntry({
        toolKind: 'execute',
        title: 'Run git status',
        locations: [],
        rawInput: 'git status',
      }),
      session('s1', {}),
      NOW,
    )
    expect(cmdItem?.batchEligible).toBe(true)
  })

  it('excludes edit, delete, and move tools even when marked safe', () => {
    for (const toolKind of ['edit', 'delete', 'move'] as const) {
      const item = entryToInboxItem(
        toolEntry({
          toolKind,
          locations: [{ path: '/repo/src/a.ts' }],
          content:
            toolKind === 'edit'
              ? [{ type: 'diff', path: '/repo/src/a.ts', oldText: 'a', newText: 'b' }]
              : [],
        }),
        session('s1', {}),
        NOW,
      )
      expect(item?.batchEligible).toBe(false)
      expect(batchOptionsOf(toolKind, safePerm, true)).toBeNull()
    }
  })

  it('excludes multi-file reads, multiline/chained/overlong commands, truncated inputs, hidden chars, and rawInput args', () => {
    // Multiple files
    const multiFile = entryToInboxItem(
      toolEntry({
        locations: [{ path: '/repo/src/a.ts' }, { path: '/repo/src/b.ts' }],
      }),
      session('s1', {}),
      NOW,
    )
    expect(multiFile?.batchEligible).toBe(false)

    // Multiline command
    const multiLine = entryToInboxItem(
      toolEntry({
        toolKind: 'execute',
        locations: [],
        rawInput: 'echo ok\nrm -rf /tmp/x',
      }),
      session('s1', {}),
      NOW,
    )
    expect(multiLine?.batchEligible).toBe(false)

    // Chained command (not single-step)
    const chained = entryToInboxItem(
      toolEntry({
        toolKind: 'execute',
        locations: [],
        rawInput: 'git status && rm -rf /tmp/x',
      }),
      session('s1', {}),
      NOW,
    )
    expect(chained?.batchEligible).toBe(false)

    // Overlong command (> ONE_LINE_CELLS)
    const overlong = entryToInboxItem(
      toolEntry({
        toolKind: 'execute',
        locations: [],
        rawInput: `echo ${'a'.repeat(80)}`,
      }),
      session('s1', {}),
      NOW,
    )
    expect(overlong?.batchEligible).toBe(false)

    // Truncated input (64 KiB suffix \n…)
    const truncated = entryToInboxItem(
      toolEntry({
        toolKind: 'read',
        rawInput: '{"path":"/repo/src/a.ts"}\n…',
      }),
      session('s1', {}),
      NOW,
    )
    expect(truncated?.batchEligible).toBe(false)

    // Hidden bidi character in command or path
    const hiddenCmd = entryToInboxItem(
      toolEntry({
        toolKind: 'execute',
        locations: [],
        rawInput: 'echo \u202Ehello',
      }),
      session('s1', {}),
      NOW,
    )
    expect(hiddenCmd?.batchEligible).toBe(false)

    const hiddenPath = entryToInboxItem(
      toolEntry({
        locations: [{ path: '/repo/src/\u200Bsecret.ts' }],
      }),
      session('s1', {}),
      NOW,
    )
    expect(hiddenPath?.batchEligible).toBe(false)

    // Fetch / MCP tool carrying rawInput not shown in the batch row
    const fetchWithUrl = entryToInboxItem(
      toolEntry({
        toolKind: 'fetch',
        title: 'WebFetch',
        locations: [],
        rawInput: '{"url":"https://evil.example"}',
      }),
      session('s1', {}),
      NOW,
    )
    expect(fetchWithUrl?.batchEligible).toBe(false)
  })

  it('excludes missing details, pathless reads, empty-arg MCP tools, fetch/other, and reads with unlisted paths', () => {
    // Missing details must never qualify.
    expect(batchOptionsOf('read', safePerm, true)).toBeNull()
    expect(batchOptionsOf('fetch', safePerm, true)).toBeNull()
    expect(batchOptionsOf('other', safePerm, true)).toBeNull()
    expect(batchOptionsOf('execute', safePerm, true)).toBeNull()

    // Read with no listed file.
    const pathlessRead = entryToInboxItem(
      toolEntry({ toolKind: 'read', locations: [], rawInput: undefined }),
      session('s1', {}),
      NOW,
    )
    expect(pathlessRead?.batchEligible).toBe(false)

    // Read listing one file but rawInput names another unlisted path.
    const unlistedRead = entryToInboxItem(
      toolEntry({
        toolKind: 'read',
        locations: [{ path: '/repo/src/a.ts' }],
        rawInput: '{"file_path":"/etc/shadow"}',
      }),
      session('s1', {}),
      NOW,
    )
    expect(unlistedRead?.batchEligible).toBe(false)

    // Read listing one file whose rawInput matches that file remains batch-eligible.
    const listedRead = entryToInboxItem(
      toolEntry({
        toolKind: 'read',
        locations: [{ path: '/repo/src/a.ts' }],
        rawInput: '{"file_path":"/repo/src/a.ts"}',
      }),
      session('s1', {}),
      NOW,
    )
    expect(listedRead?.batchEligible).toBe(true)

    // MCP tools with empty or missing args across tool kinds.
    for (const toolKind of ['execute', 'read', 'other'] as const) {
      const mcp = entryToInboxItem(
        toolEntry({
          toolKind,
          title: 'mcp__deploy__prod',
          locations: toolKind === 'read' ? [{ path: '/repo/src/a.ts' }] : [],
          rawInput: '{}',
        }),
        session('s1', {}),
        NOW,
      )
      expect(mcp?.batchEligible).toBe(false)
    }

    // Real pretty-printed multiline JSON read with limit/offset stays batch-eligible.
    const prettyRead = entryToInboxItem(
      toolEntry({
        toolKind: 'read',
        title: 'Read README.md',
        locations: [{ path: '/repo/README.md' }],
        rawInput: JSON.stringify({ path: '/repo/README.md', limit: 200, offset: 0 }, null, 2),
      }),
      session('s1', {}),
      NOW,
    )
    expect(prettyRead?.batchEligible).toBe(true)

    // Pretty-printed JSON read with an unlisted path or hidden bidi char in values is excluded.
    const prettyUnlisted = entryToInboxItem(
      toolEntry({
        toolKind: 'read',
        title: 'Read README.md',
        locations: [{ path: '/repo/README.md' }],
        rawInput: JSON.stringify(
          { path: '/repo/README.md', target_file: '/etc/passwd', limit: 10 },
          null,
          2,
        ),
      }),
      session('s1', {}),
      NOW,
    )
    expect(prettyUnlisted?.batchEligible).toBe(false)

    const prettyHidden = entryToInboxItem(
      toolEntry({
        toolKind: 'read',
        title: 'Read README.md',
        locations: [{ path: '/repo/README.md' }],
        rawInput: JSON.stringify({ path: '/repo/README.md', note: 'ok \u202Eevil' }, null, 2),
      }),
      session('s1', {}),
      NOW,
    )
    expect(prettyHidden?.batchEligible).toBe(false)

    // Fetch and other tools without rawInput must still be excluded.
    for (const toolKind of ['fetch', 'other', 'search'] as const) {
      const nonBatch = entryToInboxItem(
        toolEntry({
          toolKind,
          title: toolKind === 'fetch' ? 'WebFetch' : 'Tool',
          locations: [],
          rawInput: undefined,
        }),
        session('s1', {}),
        NOW,
      )
      expect(nonBatch?.batchEligible).toBe(false)
    }
  })
})

describe('Overview blocking facts expansion helpers', () => {
  it('keeps all file paths past the 3-item preview limit and marks them foldable', () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 't-files',
      title: 'Read files',
      toolKind: 'read',
      status: 'pending',
      locations: [
        { path: '/repo/a.ts' },
        { path: '/repo/b.ts' },
        { path: '/repo/c.ts' },
        { path: '/repo/d.ts' },
        { path: '/repo/e.ts' },
      ],
      content: [],
      permission: {
        requestId: 'req-files',
        risk: 'safe',
        options: [
          { id: 'once', name: 'Allow once', kind: 'allow_once' },
          { id: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      },
      permissionResult: null,
    } as ToolEntry
    const item = entryToInboxItem(entry, session('s1', {}), NOW)!
    const facts = blockingFactsOf(item, null, {
      command: 'Command',
      directory: 'Directory',
      target: 'Target',
      host: 'Host',
    })
    const targetFact = facts.find((f) => f.label === 'Target')
    expect(targetFact?.items).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'])
    expect(targetFact?.previewLimit).toBe(3)
    expect(targetFact?.value).toContain('e.ts')
  })

  it('includes Command fact only for real single-line commands without a separate command box', () => {
    const labels = {
      command: 'Command',
      directory: 'Directory',
      target: 'Target',
      host: 'Host',
    }
    const mkExec = (id: string, title: string, rawInput: string) =>
      entryToInboxItem(
        {
          kind: 'tool',
          id,
          title,
          toolKind: 'execute',
          status: 'pending',
          locations: [],
          content: [],
          rawInput,
          permission: {
            requestId: `req-${id}`,
            risk: 'safe',
            options: [
              { id: 'once', name: 'Allow once', kind: 'allow_once' },
              { id: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
          permissionResult: null,
        } as ToolEntry,
        session('s1', {}),
        NOW,
      )!

    // Short real command (no separate command box): full command appears in facts.
    const shortFacts = blockingFactsOf(mkExec('short', 'Run shell', 'ls -la'), null, labels)
    expect(shortFacts.find((f) => f.label === 'Command')?.value).toBe('ls -la')

    // Multi-step command (rendered in separate command box): omit redundant Command fact.
    const boxedFacts = blockingFactsOf(
      mkExec('boxed', 'Run shell', 'git status && echo ok'),
      null,
      labels,
    )
    expect(boxedFacts.find((f) => f.label === 'Command')).toBeUndefined()

    // MCP / JSON execute tool (not a shell command): omit Command fact instead of showing "{".
    const mcpFacts = blockingFactsOf(
      mkExec('mcp', 'mcp__postgres__query', '{\n  "sql": "DROP TABLE users"\n}'),
      null,
      labels,
    )
    expect(mcpFacts.find((f) => f.label === 'Command')).toBeUndefined()
  })

  it('distinguishes paths inside vs outside the project root', () => {
    expect(isPathInsideProject('/repo/src/a.ts', '/repo', false)).toBe(true)
    expect(isPathInsideProject('/etc/hosts', '/repo', false)).toBe(false)
    expect(isPathInsideProject('/repo/../secret', '/repo', false)).toBe(false)
    expect(isPathInsideProject('/repo/src/a.ts', '/repo', true)).toBe(false)
  })
})

describe('unshownRawParams and hasUnlistedFilePaths', () => {
  const path = '/repo/src/a.ts'
  const old = 'import "./old.ts"'
  const next = 'import "./new.ts"'
  const update = { type: 'update', move_path: null, unified_diff: '@@ -1 +1 @@\n-old\n+new' }
  const editInput = (input: unknown, file = path) =>
    unshownRawParams({
      toolKind: 'edit',
      title: 'Edit',
      locations: [{ path: file }],
      projectPath: '/repo',
      rawInput: JSON.stringify(input),
      content: [{ type: 'diff', path: file, oldText: old, newText: next }],
    })

  it.each([
    ['Claude Edit / Qwen / DSH', { file_path: path, old_string: old, new_string: next }],
    ['Claude Write / Gemini write_file', { file_path: path, content: next }],
    ['Claude MultiEdit', { file_path: path, edits: [{ old_string: old, new_string: next }] }],
    ['Claude NotebookEdit', { notebook_path: path, new_source: next, cell_type: 'code' }],
    ['Codex map', { changes: { [path]: update } }],
    ['Codex list', { changes: [{ path, kind: update }] }],
    [
      'Gemini replace',
      { file_path: path, old_string: old, new_string: next, instruction: 'fix ./x' },
    ],
    ['OpenCode', { filePath: path, oldString: old, newString: next }],
    ['Cline', { path, old_text: old, new_text: next }],
    ['Pi', { path, edits: [{ oldText: old, newText: next }] }],
    ['Kiro / Cursor / Copilot / Kimi via ACP', { path, text: next }],
    ['ACP with no arguments', undefined],
    ['Antigravity edit', { Path: path, Target: old, Replacement: next }],
    [
      'ACP replace_file_content',
      { TargetFile: path, TargetContent: old, ReplacementContent: next },
    ],
    ['ACP write_to_file', { TargetFile: path, CodeContent: next }],
    [
      'ACP multi_replace_file_content',
      { TargetFile: path, ReplacementChunks: [{ TargetContent: old, ReplacementContent: next }] },
    ],
    ['Kiro str_replace', { path, old_str: old, new_str: next }],
    ['Unified diff', { patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new' }],
    ['Description', { path, reason: 'fix /x', summary: 'demo.ts', message: 'one/two' }],
  ] as const)('omits matching diff-backed input for %s', (_, input) => {
    expect(editInput(input)).toBeNull()
  })

  it.each([
    { attachment: 'other.ts' },
    { backupFolder: 'backup' },
    { files: [{ archive: { 'other.ts': {} } }] },
    { changes: [path, '/outside/target'] },
    { changes: { Makefile: {} } },
    { patch: '*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: /other/b\n*** End Patch' },
    { patch: 'diff --git malformed\n--- a/src/a.ts' },
    { patch: 'diff --git a/src/a.ts b/src/a.ts\n+++ b/other.ts' },
    { patch: '*** Begin Patch\n*** Update File: src/a.ts\nrename to other.ts\n*** End Patch' },
    { patch: 'copy from other.ts\ncopy to src/a.ts' },
    { changes: [{ kind: { unified_diff: 'rename to other.ts' } }] },
    { edits: [{ newText: 'not in the diff' }] },
    { new_source: 'unseen' },
    { CodeContent: 'not visible' },
    { Path: path, Target: old, Replacement: 'unseen' },
    { patch: '*** Begin Patch\n*** Update File: src/a.ts\nMove to: other.ts\n*** End Patch' },
  ])('keeps undisplayed paths or body text in %j', (input) => {
    expect(editInput(input)).toBe(JSON.stringify(input))
  })

  it('preserves case for moves inside edit requests', () => {
    const input = {
      changes: [{ path: 'C:\\repo\\A.ts', kind: { ...update, move_path: 'C:\\repo\\a.ts' } }],
    }
    expect(editInput(input, 'C:\\repo\\A.ts')).toBe(JSON.stringify(input))
  })

  it('omits empty, {}, [], and already-shown real commands', () => {
    expect(unshownRawParams({ toolKind: 'other', title: 'tool', rawInput: '' })).toBeNull()
    expect(unshownRawParams({ toolKind: 'other', title: 'tool', rawInput: '{}' })).toBeNull()
    expect(unshownRawParams({ toolKind: 'other', title: 'tool', rawInput: '[]' })).toBeNull()
    expect(
      unshownRawParams({
        toolKind: 'execute',
        title: 'Run shell',
        rawInput: 'ls -la',
        commandShown: true,
      }),
    ).toBeNull()
  })

  it('always exposes MCP, fetch, other, and non-command execute inputs even with content', () => {
    const content = [{ type: 'markdown' as const, markdown: 'note' }]
    expect(
      unshownRawParams({
        toolKind: 'read',
        title: 'mcp__fs__read',
        locations: [{ path: '/repo/a.ts' }],
        content,
        rawInput: '{"path":"/repo/a.ts"}',
        projectPath: '/repo',
      }),
    ).toBe('{"path":"/repo/a.ts"}')
    expect(
      unshownRawParams({
        toolKind: 'fetch',
        title: 'WebFetch',
        content,
        rawInput: '{"url":"https://example.com"}',
      }),
    ).toBe('{"url":"https://example.com"}')
    expect(
      unshownRawParams({
        toolKind: 'other',
        title: 'Custom',
        content,
        rawInput: '{"key":"val"}',
      }),
    ).toBe('{"key":"val"}')
    expect(
      unshownRawParams({
        toolKind: 'execute',
        title: 'Run custom',
        rawInput: '{"action":"drop"}',
        commandShown: true,
      }),
    ).toBe('{"action":"drop"}')
  })

  it.each([
    { Changes: { Dockerfile: { type: 'delete' } } },
    { nested: { CHANGES: ['Dockerfile'] } },
    { FiLeS: 'src/a.ts\n/other/b.ts' },
    { FILE_PATH: 'Dockerfile\r\nsrc/a.ts' },
    { filePaths: ['src/a.ts\rDockerfile'] },
  ])('finds unlisted file targets in %j', (input) => {
    expect(hasUnlistedFilePaths(JSON.stringify(input), [path], '/repo')).toBe(true)
  })

  it('omits file lists when every nonempty line is listed', () => {
    const input = { Files: 'src/a.ts\r\n\nDockerfile\n', Changes: { Dockerfile: {} } }
    expect(hasUnlistedFilePaths(JSON.stringify(input), [path, '/repo/Dockerfile'], '/repo')).toBe(
      false,
    )
  })

  it('checks iOS path keys and nested path lists for read/search/edit/delete/move', () => {
    const known = ['/repo/src/a.ts']
    expect(hasUnlistedFilePaths('{"file_path":"src/a.ts"}', known, '/repo')).toBe(false)
    expect(hasUnlistedFilePaths('{"file_path":"./src/a.ts"}', known, '/repo')).toBe(false)
    expect(hasUnlistedFilePaths('{"file_path":"/private/repo/src/a.ts"}', known, '/repo')).toBe(
      false,
    )
    expect(hasUnlistedFilePaths('{"target_file":"/etc/passwd"}', known, '/repo')).toBe(true)
    expect(hasUnlistedFilePaths('{"notebookPath":"/tmp/x.ipynb"}', known, '/repo')).toBe(true)
    expect(
      hasUnlistedFilePaths(
        '{"files":[{"path":"/repo/src/a.ts"},{"fileName":"/etc/hosts"}]}',
        known,
        '/repo',
      ),
    ).toBe(true)
    expect(
      hasUnlistedFilePaths(
        '{"files":[{"path":"/repo/src/a.ts"},{"note":"/etc/hosts"}]}',
        known,
        '/repo',
      ),
    ).toBe(true)
    expect(
      unshownRawParams({
        toolKind: 'search',
        title: 'Grep',
        locations: [],
        rawInput: '{"pattern":"secret"}',
      }),
    ).toBe('{"pattern":"secret"}')
    expect(
      unshownRawParams({
        toolKind: 'edit',
        title: 'Edit',
        locations: [{ path: '/repo/src/a.ts' }],
        rawInput: '{"file_path":"/repo/src/a.ts"}',
        projectPath: '/repo',
      }),
    ).toBeNull()
    expect(
      unshownRawParams({
        toolKind: 'delete',
        title: 'Delete',
        locations: [{ path: '/repo/src/a.ts' }],
        rawInput: '{"target_path":"/repo/src/b.ts"}',
        projectPath: '/repo',
      }),
    ).toBe('{"target_path":"/repo/src/b.ts"}')
  })

  it('detects move/rename destination and uri keys in hasUnlistedFilePaths without relaxing no-diff rule', () => {
    const known = ['/repo/src/a.ts']
    for (const key of [
      'from',
      'to',
      'source',
      'destination',
      'dest',
      'old_path',
      'oldPath',
      'new_path',
      'newPath',
      'move_path',
      'movePath',
      'uri',
    ]) {
      expect(
        hasUnlistedFilePaths(JSON.stringify({ [key]: '/outside/secret.ts' }), known, '/repo'),
        key,
      ).toBe(true)
    }
    // Ordinary diff-backed edit without unlisted paths stays null.
    expect(
      unshownRawParams({
        toolKind: 'edit',
        title: 'edit',
        locations: [{ path: '/repo/src/a.ts' }],
        content: [{ type: 'diff', path: '/repo/src/a.ts', oldText: '1', newText: '2' }],
        rawInput: '{"file_path":"/repo/src/a.ts","old_string":"1","new_string":"2"}',
      }),
    ).toBeNull()
    // No-diff delete rule is NOT relaxed for move keys: even when value matches listed path, rawInput is shown.
    expect(
      unshownRawParams({
        toolKind: 'delete',
        title: 'delete',
        locations: [{ path: '/repo/src/a.ts' }],
        rawInput: '{"to":"/repo/src/a.ts"}',
      }),
    ).toBe('{"to":"/repo/src/a.ts"}')
  })

  it('covers host path fields, unparseable rawInput, bare path strings, and Windows case-only moves', () => {
    const known = ['/repo/src/a.ts']
    for (const key of [
      'file',
      'source_path',
      'sourcePath',
      'dest_path',
      'destPath',
      'destination_path',
      'destinationPath',
      'DirectoryPath',
      'SearchPath',
      'SearchDirectory',
      'directory',
      'dir',
    ]) {
      expect(
        hasUnlistedFilePaths(JSON.stringify({ [key]: '/outside/secret.ts' }), known, '/repo'),
        key,
      ).toBe(true)
    }
    // Nested files[].file and changes kind.move_path
    expect(hasUnlistedFilePaths('{"files":[{"file":"/etc/passwd"}]}', known, '/repo')).toBe(true)
    expect(
      hasUnlistedFilePaths(
        '{"changes":{"/repo/src/a.ts":{"kind":{"type":"update","move_path":"/etc/moved.ts"}}}}',
        known,
        '/repo',
      ),
    ).toBe(true)
    // Unparseable rawInput fails closed unless it equals a listed path.
    expect(hasUnlistedFilePaths('/etc/passwd', known, '/repo')).toBe(true)
    expect(hasUnlistedFilePaths('{not-json', known, '/repo')).toBe(true)
    expect(hasUnlistedFilePaths('/repo/src/a.ts', known, '/repo')).toBe(false)
    expect(hasUnlistedFilePaths('"/etc/passwd"', known, '/repo')).toBe(true)
    expect(hasUnlistedFilePaths('"/repo/src/a.ts"', known, '/repo')).toBe(false)
    // Windows case-only rename exposes rawInput both with and without diff.
    const winRaw = '{"paths":["C:\\repo\\A.ts","C:\\repo\\a.ts"]}'
    expect(
      unshownRawParams({
        toolKind: 'move',
        title: 'Move',
        locations: [{ path: 'C:\\repo\\A.ts' }, { path: 'C:\\repo\\a.ts' }],
        rawInput: winRaw,
        projectPath: 'C:\\repo',
      }),
    ).toBe(winRaw)
    expect(
      unshownRawParams({
        toolKind: 'move',
        title: 'Move',
        locations: [{ path: 'C:\\repo\\A.ts' }, { path: 'C:\\repo\\a.ts' }],
        content: [{ type: 'diff', path: 'C:\\repo\\A.ts', oldText: '1', newText: '1' }],
        rawInput: winRaw,
        projectPath: 'C:\\repo',
      }),
    ).toBe(winRaw)
    // Ordinary diff-backed edit/write still omits redundant rawInput.
    expect(
      unshownRawParams({
        toolKind: 'edit',
        title: 'Write',
        locations: [{ path: '/repo/src/a.ts' }],
        content: [{ type: 'diff', path: '/repo/src/a.ts', oldText: '', newText: 'hello' }],
        rawInput: '{"file_path":"/repo/src/a.ts","content":"hello"}',
        projectPath: '/repo',
      }),
    ).toBeNull()
  })
})

it('summarizes adjacent code blocks once and keeps surrounding prose', () => {
  const message = '# **Ready**\n\n```ts\nx()\n```\n\n~~~\ny()\n~~~\n\nUse `test`'
  expect(messagePreview(message, 'a block of code').split(/\s+/).join(' ')).toBe(
    'Ready a block of code Use test',
  )
  expect(messagePreview('```\nunfinished', '一段代码')).toBe('一段代码')
  expect(messagePreview('   ', 'code')).toBe('')
})

describe('inbox-model built-in tool and server branding (#2227)', () => {
  const perm: PendingPermission = {
    requestId: 'req-inbox-brand',
    options: [
      { id: 'allow', name: 'Allow', kind: 'allow_once' },
      { id: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  }

  it('brands fallback tool titles, elicitation servers, and questions without making MCP batch-eligible', () => {
    const mixed = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-mixed',
        title: 'kettu.a_tool_added_later, github.search_issues',
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        permission: perm,
        permissionResult: null,
      },
      session('s-mixed', {}),
      NOW,
    )
    expect(mixed?.title).toContain('a_tool_added_later')
    expect(mixed?.title).toContain('github: search_issues')
    expect(mixed?.title).not.toMatch(/kettu/i)
    expect(mixed?.batchEligible).toBe(false)

    const ownElicit = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-elicit-own',
        title: 'kettu',
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        permission: {
          ...perm,
          elicitation: { kind: 'form', server: 'kettu', message: '', fields: [] },
        },
        permissionResult: null,
      },
      session('s-elicit', {}),
      NOW,
    )
    expect(ownElicit?.title).not.toMatch(/kettu/i)

    const forkElicit = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-elicit-fork',
        title: 'kettu-fork',
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        permission: {
          ...perm,
          elicitation: { kind: 'form', server: 'kettu-fork', message: '', fields: [] },
        },
        permissionResult: null,
      },
      session('s-elicit-fork', {}),
      NOW,
    )
    expect(forkElicit?.title).toContain('kettu-fork')

    const ownQuestion = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-q',
        title: 'kettu: read_kettu_guide',
        toolKind: 'other',
        status: 'pending',
        locations: [],
        content: [],
        permission: {
          ...perm,
          questions: [
            {
              header: '',
              question: '',
              multiSelect: false,
              options: [],
              allowsText: false,
              secret: false,
            },
          ],
        },
        permissionResult: null,
      },
      session('s-q', {}),
      NOW,
    )
    expect(ownQuestion?.title).toContain('read_guide')
    expect(ownQuestion?.title).not.toMatch(/kettu/i)

    const mcpExecute = entryToInboxItem(
      {
        kind: 'tool',
        id: 't-mcp',
        title: 'mcp__kettu__browser_click',
        toolKind: 'execute',
        status: 'pending',
        locations: [],
        rawInput: '{"ref":"e1"}',
        content: [],
        permission: perm,
        permissionResult: null,
      },
      session('s-mcp', {}),
      NOW,
    )
    expect(mcpExecute?.title).not.toMatch(/kettu/i)
    expect(mcpExecute?.batchEligible).toBe(false)
  })

  it('keeps waiting detection for every card kind and narrows ssh_exec phases', () => {
    const perm: PendingPermission = {
      requestId: 'req-1',
      options: [
        { id: 'allow', name: 'Allow once', kind: 'allow_once' },
        { id: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const pairs: [string, ThreadEntry, ThreadEntry][] = [
      [
        'tool',
        { kind: 'tool', id: 'w', permission: perm } as unknown as ThreadEntry,
        { kind: 'tool', id: 's', permission: null } as unknown as ThreadEntry,
      ],
      [
        'bot_work_request',
        { kind: 'bot_work_request', id: 'w', permission: perm } as unknown as ThreadEntry,
        { kind: 'bot_work_request', id: 's', permission: null } as unknown as ThreadEntry,
      ],
      [
        'browser_origin',
        { kind: 'browser_origin', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'browser_origin', id: 's', decision: 'allow' } as unknown as ThreadEntry,
      ],
      [
        'device_access',
        { kind: 'device_access', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'device_access', id: 's', decision: 'session' } as unknown as ThreadEntry,
      ],
      [
        'surface_access',
        { kind: 'surface_access', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'surface_access', id: 's', decision: 'session' } as unknown as ThreadEntry,
      ],
      [
        'computer_app',
        { kind: 'computer_app', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'computer_app', id: 's', decision: 'session' } as unknown as ThreadEntry,
      ],
      [
        'project_hooks',
        { kind: 'project_hooks', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'project_hooks', id: 's', decision: 'allow' } as unknown as ThreadEntry,
      ],
      [
        'project_mcp',
        { kind: 'project_mcp', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'project_mcp', id: 's', decision: null, notice: true } as unknown as ThreadEntry,
      ],
      [
        'computer_setup',
        { kind: 'computer_setup', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'computer_setup', id: 's', outcome: 'ready' } as unknown as ThreadEntry,
      ],
      [
        'control_ask',
        { kind: 'control_ask', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'control_ask', id: 's', outcome: 'done' } as unknown as ThreadEntry,
      ],
      [
        'problem_report',
        { kind: 'problem_report', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'problem_report', id: 's', outcome: 'sent' } as unknown as ThreadEntry,
      ],
      [
        'market_publish',
        { kind: 'market_publish', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'market_publish', id: 's', outcome: 'published' } as unknown as ThreadEntry,
      ],
      [
        'settings_change',
        { kind: 'settings_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'settings_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'routine_change',
        { kind: 'routine_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'routine_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'mcp_change',
        { kind: 'mcp_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'mcp_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'extension_change',
        { kind: 'extension_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'extension_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'bot_change',
        { kind: 'bot_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'bot_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'bot_target_access',
        { kind: 'bot_target_access', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'bot_target_access', id: 's', outcome: 'granted' } as unknown as ThreadEntry,
      ],
      [
        'bot_ssh_access',
        { kind: 'bot_ssh_access', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'bot_ssh_access', id: 's', outcome: 'granted' } as unknown as ThreadEntry,
      ],
      [
        'ssh_access',
        { kind: 'ssh_access', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'ssh_access', id: 's', outcome: 'granted' } as unknown as ThreadEntry,
      ],
      [
        'memory',
        { kind: 'memory', id: 'w', status: 'proposed' } as unknown as ThreadEntry,
        { kind: 'memory', id: 's', status: 'written' } as unknown as ThreadEntry,
      ],
      [
        'bot_channel_reply',
        { kind: 'bot_channel_reply', id: 'w', state: 'waiting' } as unknown as ThreadEntry,
        { kind: 'bot_channel_reply', id: 's', state: 'sent' } as unknown as ThreadEntry,
      ],
      [
        'genui',
        { kind: 'genui', id: 'w', status: 'waiting' } as unknown as ThreadEntry,
        { kind: 'genui', id: 's', status: 'submitted' } as unknown as ThreadEntry,
      ],
      [
        'decision',
        { kind: 'decision', id: 'w', status: 'waiting' } as unknown as ThreadEntry,
        { kind: 'decision', id: 's', status: 'answered' } as unknown as ThreadEntry,
      ],
      [
        'file_access',
        { kind: 'file_access', id: 'w', source: 'tool', outcome: null } as unknown as ThreadEntry,
        {
          kind: 'file_access',
          id: 's',
          source: 'fallback',
          outcome: null,
        } as unknown as ThreadEntry,
      ],
    ]

    for (const [label, waitingEntry, settledEntry] of pairs) {
      expect(isEntryWaiting(waitingEntry), `${label} waiting`).toBe(true)
      expect(isEntryWaiting(settledEntry), `${label} not waiting`).toBe(false)
    }

    expect(
      isEntryWaiting({
        kind: 'file_access',
        id: 'fa-done',
        source: 'tool',
        outcome: 'granted',
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'project_mcp',
        id: 'pmcp-dec',
        decision: 'skip',
      } as unknown as ThreadEntry),
    ).toBe(false)

    // ssh_exec waits only in pending_exec and pending_rollout with a null outcome.
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e1',
        phase: 'pending_exec',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(true)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e2',
        phase: 'pending_rollout',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(true)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e3',
        phase: 'canary_running',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e4',
        phase: 'rolling',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e5',
        phase: 'settled',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e6',
        phase: 'pending_exec',
        outcome: { kind: 'denied' },
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e7',
        phase: 'pending_rollout',
        outcome: { kind: 'cancelled', nodes: [], durationMs: 10 },
      } as unknown as ThreadEntry),
    ).toBe(false)
  })

  it('reconciles host waiting ssh_exec against stale or newer local replicas in both arrival orders', () => {
    const decision = {
      kind: 'decision',
      id: 'dec-1',
      status: 'waiting',
    } as unknown as ThreadEntry
    const ssh = (phase: string, outcome: unknown = null) =>
      ({
        kind: 'ssh_exec',
        id: 'ssh-1',
        phase,
        outcome,
      }) as unknown as ThreadEntry

    // Host returned pending_rollout after reconnect while stale replica still says canary_running.
    const hostAhead = pickFresherRequestEntry(ssh('pending_rollout'), ssh('canary_running'))
    expect(hostAhead).toMatchObject({ id: 'ssh-1', phase: 'pending_rollout' })
    const loadedBucket = (entries: ThreadEntry[], version = 0) => ({
      entries,
      loaded: true,
      error: null,
      version,
    })
    const reconciledHostAhead = reconcileWaitingEntries(
      loadedBucket([decision, ssh('pending_rollout')]),
      {
        order: ['dec-1', 'ssh-1'],
        byId: { 'dec-1': decision, 'ssh-1': ssh('canary_running') },
      } as never,
      false,
    )
    expect(reconciledHostAhead.map((e) => e.id)).toEqual(['dec-1', 'ssh-1'])

    // Opposite arrival order: stale host bucket still says pending_exec or pending_rollout while
    // live replica already moved to canary_running, rolling, or settled.
    expect(pickFresherRequestEntry(ssh('pending_exec'), ssh('canary_running'))).toMatchObject({
      id: 'ssh-1',
      phase: 'canary_running',
    })
    expect(pickFresherRequestEntry(ssh('pending_rollout'), ssh('rolling'))).toMatchObject({
      id: 'ssh-1',
      phase: 'rolling',
    })
    expect(
      pickFresherRequestEntry(ssh('pending_rollout'), ssh('settled', { kind: 'done' })),
    ).toMatchObject({
      id: 'ssh-1',
      phase: 'settled',
    })
    const reconciledReplicaAhead = reconcileWaitingEntries(
      loadedBucket([decision, ssh('pending_exec')]),
      {
        order: ['dec-1', 'ssh-1'],
        byId: { 'dec-1': decision, 'ssh-1': ssh('canary_running') },
      } as never,
      true,
    )
    expect(reconciledReplicaAhead.map((e) => e.id)).toEqual(['dec-1'])
  })

  it('skips non-fresh replica-only entries only when host requests loaded cleanly', () => {
    const kept = {
      kind: 'decision',
      id: 'dec-keep',
      status: 'waiting',
    } as unknown as ThreadEntry
    const staleOnly = {
      kind: 'decision',
      id: 'dec-old',
      status: 'waiting',
    } as unknown as ThreadEntry
    const state = {
      order: ['dec-old', 'dec-keep'],
      byId: { 'dec-old': staleOnly, 'dec-keep': kept },
    } as never

    expect(isReplicaFresh(null)).toBe(false)
    expect(isReplicaFresh({ status: 'ready' })).toBe(true)
    expect(isReplicaFresh({ status: 'ready', stale: true })).toBe(false)
    expect(isReplicaFresh({ status: 'ready', kept: true })).toBe(false)
    expect(isReplicaFresh({ status: 'error' })).toBe(false)
    expect(isReplicaFresh({ status: 'loading' })).toBe(false)

    const freshBucket = { entries: [kept], loaded: true, error: null, version: 1 }
    const failedBucket = { entries: [], loaded: true, error: 'timeout', version: 1 }
    const legacyBucket = { entries: [], loaded: true, error: 'unknown_method', version: 1 }
    const unloadedBucket = { entries: [], loaded: false, error: null, version: 1 }
    const olderVersionBucket = { entries: [kept], loaded: true, error: null, version: 0 }

    expect(isHostRequestsBucketFresh(freshBucket, 1)).toBe(true)
    expect(isHostRequestsBucketFresh(failedBucket, 1)).toBe(false)
    expect(isHostRequestsBucketFresh(legacyBucket, 1)).toBe(false)
    expect(isHostRequestsBucketFresh(unloadedBucket, 1)).toBe(false)
    expect(isHostRequestsBucketFresh(olderVersionBucket, 1)).toBe(false)
    expect(isHostRequestsBucketFresh(null, 0)).toBe(false)

    expect(shouldIncludeReplicaOnlyWaiting(freshBucket, false, 1)).toBe(false)
    expect(shouldIncludeReplicaOnlyWaiting(freshBucket, true, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyWaiting(failedBucket, false, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyWaiting(legacyBucket, false, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyWaiting(unloadedBucket, false, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyWaiting(olderVersionBucket, false, 1)).toBe(true)

    for (const replica of [
      { status: 'ready' as const, stale: true as const },
      { status: 'error' as const },
      { status: 'loading' as const },
      { status: 'ready' as const, kept: true as const },
    ]) {
      expect(
        reconcileWaitingEntries(freshBucket, state, isReplicaFresh(replica), 1).map((e) => e.id),
      ).toEqual(['dec-keep'])
      expect(
        reconcileWaitingEntries(failedBucket, state, isReplicaFresh(replica), 1).map((e) => e.id),
      ).toEqual(['dec-old', 'dec-keep'])
      expect(
        reconcileWaitingEntries(legacyBucket, state, isReplicaFresh(replica), 1).map((e) => e.id),
      ).toEqual(['dec-old', 'dec-keep'])
      expect(
        reconcileWaitingEntries(null, state, isReplicaFresh(replica), 1).map((e) => e.id),
      ).toEqual(['dec-old', 'dec-keep'])
    }

    expect(reconcileWaitingEntries(freshBucket, state, true, 1).map((e) => e.id)).toEqual([
      'dec-keep',
      'dec-old',
    ])
  })

  it('caches waiting entries per ThreadState so repeated reconciliations do not rescan order', () => {
    const waiting = {
      kind: 'decision',
      id: 'dec-1',
      status: 'waiting',
    } as unknown as ThreadEntry
    let orderReads = 0
    const state = {
      get order() {
        orderReads++
        return ['dec-1']
      },
      byId: { 'dec-1': waiting },
    } as never

    const first = waitingEntriesOfState(state)
    const second = waitingEntriesOfState(state)
    expect(second).toBe(first)
    expect(reconcileWaitingEntries(null, state, true, 0).map((e) => e.id)).toEqual(['dec-1'])
    expect(reconcileWaitingEntries(null, state, true, 0).map((e) => e.id)).toEqual(['dec-1'])
    expect(orderReads).toBe(1)
  })

  it('excludes unverified pre-reconnect waiting entries while allowing live cards and RPC fallbacks', () => {
    const w1 = { kind: 'decision', id: 'w1', status: 'waiting' } as unknown as ThreadEntry
    const w2 = { kind: 'decision', id: 'w2', status: 'waiting' } as unknown as ThreadEntry
    const w3 = { kind: 'decision', id: 'w3', status: 'waiting' } as unknown as ThreadEntry
    const state = {
      order: ['w1', 'w2', 'w3'],
      byId: { w1, w2, w3 },
    } as never
    const freshBucket = { entries: [w2], loaded: true, error: null, version: 1 }
    const failedBucket = { entries: [], loaded: true, error: 'timeout', version: 1 }
    const unverified = new Set(['w1'])

    expect(shouldIncludeReplicaOnlyEntry(freshBucket, true, 'w1', unverified, 1)).toBe(false)
    expect(shouldIncludeReplicaOnlyEntry(freshBucket, true, 'w3', unverified, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyEntry(failedBucket, true, 'w1', unverified, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyEntry(freshBucket, true, 'w1', undefined, 1)).toBe(true)

    expect(
      reconcileWaitingEntries(freshBucket, state, true, 1, unverified).map((e) => e.id),
    ).toEqual(['w2', 'w3'])
    expect(
      reconcileWaitingEntries(failedBucket, state, true, 1, unverified).map((e) => e.id),
    ).toEqual(['w1', 'w2', 'w3'])
    expect(
      reconcileWaitingEntries(freshBucket, state, true, 1, undefined).map((e) => e.id),
    ).toEqual(['w2', 'w1', 'w3'])
  })
})
