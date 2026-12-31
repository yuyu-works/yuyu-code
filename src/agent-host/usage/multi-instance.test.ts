import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentId } from '@shared/thread'
import { inUsageWorker } from '../testing/usage-worker'
import { UsageDb } from './db'
import { canonicalLocationKey, deduplicateReaderLocations } from './locations'
import { UsageManager } from './manager'
import type { LogReader, UsageRow } from './model'
import { claudeReader, projectsFolder } from './readers/claude'
import { codexHome, codexReader } from './readers/codex'
import { UsageStore } from './store'

const dirs: string[] = []

function tempDir(prefix = 'kettu-usage-multi-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function writeClaudeLog(
  configDir: string,
  sessionId: string,
  messages: {
    id: string
    timestamp: string
    model: string
    input: number
    output: number
    cacheRead?: number
    cwd?: string
  }[],
): string {
  const dir = path.join(configDir, 'projects', 'demo-project')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${sessionId}.jsonl`)
  const lines = messages.map((msg) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: msg.timestamp,
      sessionId,
      cwd: msg.cwd ?? '/repo/demo',
      message: {
        id: msg.id,
        model: msg.model,
        stop_reason: 'end_turn',
        usage: {
          input_tokens: msg.input,
          output_tokens: msg.output,
          cache_read_input_tokens: msg.cacheRead ?? 0,
          cache_creation_input_tokens: 0,
        },
      },
    }),
  )
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

function writeCodexRollout(
  codexHomeDir: string,
  uuid: string,
  options: {
    timestamp: string
    model: string
    input: number
    cached?: number
    output: number
    cwd?: string
  },
): string {
  const dir = path.join(codexHomeDir, 'sessions', '2026', '12', '10')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `rollout-2026-12-10T10-00-00-${uuid}.jsonl`)
  const cached = options.cached ?? 0
  const lines = [
    JSON.stringify({
      type: 'session_meta',
      timestamp: options.timestamp,
      payload: {
        id: uuid,
        cwd: options.cwd ?? '/repo/demo',
      },
    }),
    JSON.stringify({
      type: 'turn_context',
      timestamp: options.timestamp,
      payload: {
        model: options.model,
      },
    }),
    JSON.stringify({
      type: 'event_msg',
      timestamp: options.timestamp,
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: options.input + cached,
            cached_input_tokens: cached,
            output_tokens: options.output,
          },
          last_token_usage: {
            input_tokens: options.input + cached,
            cached_input_tokens: cached,
            output_tokens: options.output,
          },
        },
      },
    }),
  ]
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

function createHarness(options: {
  root: string
  home: string
  addedAgents?: readonly AgentId[]
  disabledLogAgents?: readonly AgentId[]
  envMap: () => Partial<Record<AgentId, Record<string, string | undefined>>>
  customLogPaths?: Partial<Record<AgentId, readonly string[]>>
  beforeEnv?: (agentId: AgentId) => Promise<void>
}) {
  const readers = [claudeReader, codexReader]
  const dbFile = path.join(options.root, 'state', 'usage.db')
  const store = new UsageStore({
    file: dbFile,
    createWorker: (file) => inUsageWorker(file, readers),
    log: () => {},
    onChanged: () => {},
    onProgress: () => {},
    onStatus: () => {},
  })
  const manager = new UsageManager({
    store,
    readers,
    ...(options.addedAgents ? { addedAgents: options.addedAgents } : {}),
    ...(options.disabledLogAgents ? { disabledLogAgents: options.disabledLogAgents } : {}),
    ...(options.customLogPaths ? { customLogPaths: options.customLogPaths } : {}),
    fromComputer: true,
    platform: process.platform,
    home: options.home,
    env: async (agentId) => {
      if (options.beforeEnv) await options.beforeEnv(agentId)
      return options.envMap()[agentId] ?? {}
    },
    isScratch: () => false,
    log: () => {},
    changed: () => {},
    status: () => {},
  })
  return { store, manager }
}

describe('multi-instance local log attribution and isolation (#4113)', () => {
  it('attributes independent Claude Code and Codex added-instance logs separately without double counting Kettu turns', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultClaude = path.join(home, '.claude')
    const sandboxClaude = path.join(root, 'sandbox-claude')
    const defaultCodex = path.join(home, '.codex')
    const workCodex = path.join(root, 'work-codex')

    const ts = '2026-12-10T10:15:00.000Z'
    const at = Date.parse(ts)
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    writeClaudeLog(defaultClaude, 'sess-default', [
      { id: 'msg_default_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1000, output: 200 },
    ])
    writeClaudeLog(sandboxClaude, 'sess-sandbox', [
      {
        id: 'msg_sandbox_tui',
        timestamp: ts,
        model: 'claude-sonnet-4-6',
        input: 3000,
        output: 400,
      },
      {
        id: 'msg_sandbox_kettu',
        timestamp: ts,
        model: 'claude-sonnet-4-6',
        input: 500,
        output: 100,
      },
    ])
    writeCodexRollout(defaultCodex, '11111111-1111-1111-1111-111111111111', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 2000,
      cached: 500,
      output: 300,
    })
    writeCodexRollout(workCodex, '22222222-2222-2222-2222-222222222222', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 4000,
      cached: 1000,
      output: 600,
    })

    const { store, manager } = createHarness({
      root,
      home,
      addedAgents: ['claude-code~sandbox', 'codex~work'],
      envMap: () => ({
        'claude-code': {},
        'claude-code~sandbox': { CLAUDE_CONFIG_DIR: sandboxClaude },
        codex: {},
        'codex~work': { CODEX_HOME: workCodex },
      }),
    })

    try {
      await store.ready
      // Simulate a Kettu turn recorded for the added Claude instance (same turn is also in its JSONL).
      await store.write([
        {
          key: 'ob:sess-sandbox:turn-1:claude-sonnet-4-6',
          source: 'kettu',
          agentId: 'claude-code~sandbox',
          sessionId: 'sess-sandbox',
          project: '/repo/demo',
          model: 'claude-sonnet-4-6',
          at,
          input: 500,
          output: 100,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 1,
        },
      ])

      await manager.sync()

      expect(manager.sources('computer')).toMatchObject({
        'claude-code': 'log',
        'claude-code~sandbox': 'log',
        codex: 'log',
        'codex~work': 'log',
      })

      const status = manager.status()
      expect(status.logs.map((item) => item.agentId)).toEqual([
        'claude-code',
        'claude-code~sandbox',
        'codex',
        'codex~work',
      ])
      const sandboxLog = status.logs.find((item) => item.agentId === 'claude-code~sandbox')
      expect(sandboxLog).toMatchObject({
        locations: [path.join(sandboxClaude, 'projects')],
        found: true,
        rows: 2,
      })
      expect(sandboxLog?.sharedWith).toBeUndefined()

      const workCodexLog = status.logs.find((item) => item.agentId === 'codex~work')
      expect(workCodexLog).toMatchObject({
        locations: [path.join(workCodex, 'sessions'), path.join(workCodex, 'archived_sessions')],
        found: true,
        rows: 1,
      })

      const computerSummary = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const byAgent = Object.fromEntries(computerSummary.days.map((d) => [d.agentId, d]))
      expect(byAgent['claude-code']).toMatchObject({ input: 1000, output: 200 })
      // Both external TUI (3000) and Kettu turn (500) come from logs once, never double-counted with kettu source.
      expect(byAgent['claude-code~sandbox']).toMatchObject({ input: 3500, output: 500 })
      expect(byAgent.codex).toMatchObject({ input: 2000, cacheRead: 500, output: 300 })
      expect(byAgent['codex~work']).toMatchObject({ input: 4000, cacheRead: 1000, output: 600 })

      const kettuSummary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'kettu')
      expect(kettuSummary.days).toHaveLength(1)
      expect(kettuSummary.days[0]).toMatchObject({
        agentId: 'claude-code~sandbox',
        input: 500,
        output: 100,
      })

      // Re-importing default claude-code keeps claude-code~sandbox logs intact, and vice versa.
      await manager.reimport('claude-code')
      const afterDefaultReimport = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterDefaultByAgent = Object.fromEntries(
        afterDefaultReimport.days.map((d) => [d.agentId, d]),
      )
      expect(afterDefaultByAgent['claude-code']?.input).toBe(1000)
      expect(afterDefaultByAgent['claude-code~sandbox']?.input).toBe(3500)

      await manager.reimport('claude-code~sandbox')
      const afterSandboxReimport = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterSandboxByAgent = Object.fromEntries(
        afterSandboxReimport.days.map((d) => [d.agentId, d]),
      )
      expect(afterSandboxByAgent['claude-code']?.input).toBe(1000)
      expect(afterSandboxByAgent['claude-code~sandbox']?.input).toBe(3500)

      // Re-importing default codex keeps codex~work logs intact, and vice versa.
      await manager.reimport('codex')
      const afterCodexReimport = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterCodexByAgent = Object.fromEntries(
        afterCodexReimport.days.map((d) => [d.agentId, d]),
      )
      expect(afterCodexByAgent.codex?.input).toBe(2000)
      expect(afterCodexByAgent['codex~work']?.input).toBe(4000)

      await manager.reimport('codex~work')
      const afterWorkCodexReimport = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterWorkCodexByAgent = Object.fromEntries(
        afterWorkCodexReimport.days.map((d) => [d.agentId, d]),
      )
      expect(afterWorkCodexByAgent.codex?.input).toBe(2000)
      expect(afterWorkCodexByAgent['codex~work']?.input).toBe(4000)
    } finally {
      await manager.close()
    }
  })
})

describe('canonical path normalization and cross-instance deduplication', () => {
  it('deduplicates added instances pointing to default directories via symlinks and prevents double counting', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultClaude = path.join(home, '.claude')
    const defaultCodex = path.join(home, '.codex')
    const claudeLink = path.join(root, 'claude-symlink')
    const codexLink = path.join(root, 'codex-symlink')

    const ts = '2026-12-10T11:00:00.000Z'
    const at = Date.parse(ts)
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    writeClaudeLog(defaultClaude, 'sess-shared', [
      { id: 'msg_shared_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1200, output: 300 },
    ])
    writeCodexRollout(defaultCodex, '33333333-3333-3333-3333-333333333333', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 1500,
      output: 250,
    })
    symlinkSync(defaultClaude, claudeLink, 'dir')
    symlinkSync(defaultCodex, codexLink, 'dir')

    const { store, manager } = createHarness({
      root,
      home,
      addedAgents: ['claude-code~dup', 'codex~dup'],
      envMap: () => ({
        'claude-code': {},
        'claude-code~dup': { CLAUDE_CONFIG_DIR: claudeLink },
        codex: {},
        'codex~dup': { CODEX_HOME: codexLink },
      }),
    })

    try {
      await store.ready
      // Even if Kettu ran a turn using claude-code~dup (whose JSONL also landed in ~/.claude),
      // scope='computer' must not count both default log and claude-code~dup kettu.
      await store.write([
        {
          key: 'ob:sess-shared:turn-1:claude-sonnet-4-6',
          source: 'kettu',
          agentId: 'claude-code~dup',
          sessionId: 'sess-shared',
          project: '/repo/demo',
          model: 'claude-sonnet-4-6',
          at,
          input: 1200,
          output: 300,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 1,
        },
      ])

      await manager.sync()

      const status = manager.status()
      const claudeDup = status.logs.find((item) => item.agentId === 'claude-code~dup')
      const codexDup = status.logs.find((item) => item.agentId === 'codex~dup')
      expect(claudeDup?.sharedWith).toBe('claude-code')
      expect(claudeDup?.rows).toBe(0)
      expect(codexDup?.sharedWith).toBe('codex')
      expect(codexDup?.rows).toBe(0)

      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      const byAgent = Object.fromEntries(summary.days.map((d) => [d.agentId, d]))
      expect(Object.keys(byAgent).sort()).toEqual(['claude-code', 'codex'])
      expect(byAgent['claude-code']).toMatchObject({ input: 1200, output: 300 })
      expect(byAgent.codex).toMatchObject({ input: 1500, output: 250 })

      // Re-importing a deduplicated instance is a no-op and does not erase its owner's logs.
      await manager.reimport('claude-code~dup')
      const afterReimport = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      expect(afterReimport.days.find((d) => d.agentId === 'claude-code')?.input).toBe(1200)

      // syncAgents on the deduplicated instance routes to its owner so new logs are picked up.
      writeClaudeLog(defaultClaude, 'sess-shared-2', [
        { id: 'msg_shared_2', timestamp: ts, model: 'claude-sonnet-4-6', input: 800, output: 100 },
      ])
      await manager.syncAgents(['claude-code~dup'])
      const afterSyncAgents = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      expect(afterSyncAgents.days.find((d) => d.agentId === 'claude-code')?.input).toBe(2000)
    } finally {
      await manager.close()
    }
  })

  it('normalizes Windows paths case-insensitively and resolves symlinks on missing log subfolders', async () => {
    const winA = await canonicalLocationKey(
      'C:\\Users\\Alice\\.claude\\projects',
      'C:\\Users\\Alice',
      'win32',
    )
    const winB = await canonicalLocationKey(
      'c:/users/alice/.CLAUDE/projects/',
      'C:\\Users\\Alice',
      'win32',
    )
    const winExtended = await canonicalLocationKey(
      '\\\\?\\C:\\Users\\Alice\\.claude\\projects',
      'C:\\Users\\Alice',
      'win32',
    )
    expect(winA).toBe(winB)
    expect(winA).toBe(winExtended)

    const winDedupe = await deduplicateReaderLocations(
      [
        {
          agentId: 'codex',
          locations: [
            'C:\\Users\\Alice\\.codex\\sessions',
            'C:\\Users\\Alice\\.codex\\archived_sessions',
          ],
        },
        {
          agentId: 'codex~dup',
          locations: [
            'c:/users/alice/.CODEX/sessions/',
            'c:/users/alice/.CODEX/archived_sessions/',
          ],
        },
      ],
      'C:\\Users\\Alice',
      'win32',
    )
    expect(winDedupe.sharedWith.get('codex~dup')).toBe('codex')

    // Case-insensitive env variable resolution and relative paths on Windows.
    expect(
      projectsFolder({ claude_config_dir: 'custom-claude' }, 'C:\\Users\\Alice', 'win32'),
    ).toBe('C:\\Users\\Alice\\custom-claude\\projects')
    expect(codexHome({ codex_home: 'custom-codex' }, 'C:\\Users\\Alice', 'win32')).toBe(
      'C:\\Users\\Alice\\custom-codex',
    )

    // Even when `projects/` has not been created yet, symlinks on parent configDir still deduplicate.
    const root = tempDir()
    const targetDir = path.join(root, 'target-config')
    const linkDir = path.join(root, 'link-config')
    mkdirSync(targetDir, { recursive: true })
    symlinkSync(targetDir, linkDir, 'dir')

    const ancestorDedupe = await deduplicateReaderLocations(
      [
        { agentId: 'claude-code~a', locations: [path.join(targetDir, 'projects')] },
        { agentId: 'claude-code~b', locations: [path.join(linkDir, 'projects')] },
      ],
      root,
      process.platform,
    )
    expect(ancestorDedupe.sharedWith.get('claude-code~b')).toBe('claude-code~a')
  })
})

describe('dynamic add, edit, promotion, and removal of custom instances', () => {
  it('reacts to adding, moving configDir, promoting a duplicate sibling, and removing instances', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    mkdirSync(home, { recursive: true })
    const dirA = path.join(root, 'claude-a')
    const dirB = path.join(root, 'claude-b')
    const codexDir = path.join(root, 'codex-custom')

    const ts = '2026-12-10T12:00:00.000Z'
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    writeClaudeLog(dirA, 'sess-a', [
      { id: 'msg_a_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1100, output: 150 },
    ])
    writeClaudeLog(dirB, 'sess-b', [
      { id: 'msg_b_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 2200, output: 250 },
    ])
    writeCodexRollout(codexDir, '44444444-4444-4444-4444-444444444444', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 3300,
      output: 350,
    })

    let envState: Partial<Record<AgentId, Record<string, string | undefined>>> = {
      'claude-code': {},
      codex: {},
    }
    const { store, manager } = createHarness({
      root,
      home,
      addedAgents: [],
      envMap: () => envState,
    })

    try {
      await store.ready
      await manager.sync()
      expect(manager.status().logs.map((l) => l.agentId)).toEqual(['claude-code', 'codex'])
      // Default dirs do not exist yet, so both are found: false.
      expect(manager.status().logs.every((l) => l.found === false)).toBe(true)

      // 1. Dynamically add claude-code~a (dirA), claude-code~b (duplicate of dirA), and codex~custom.
      envState = {
        ...envState,
        'claude-code~a': { CLAUDE_CONFIG_DIR: dirA },
        'claude-code~b': { CLAUDE_CONFIG_DIR: dirA },
        'codex~custom': { CODEX_HOME: codexDir },
      }
      await manager.syncAddedAgents(
        ['claude-code~a', 'claude-code~b', 'codex~custom'],
        ['claude-code~a', 'claude-code~b', 'codex~custom'],
      )

      const afterAddStatus = manager.status()
      expect(afterAddStatus.logs.map((l) => l.agentId)).toEqual([
        'claude-code',
        'claude-code~a',
        'claude-code~b',
        'codex',
        'codex~custom',
      ])
      expect(afterAddStatus.logs.find((l) => l.agentId === 'claude-code~b')?.sharedWith).toBe(
        'claude-code~a',
      )

      const afterAddSummary = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterAddByAgent = Object.fromEntries(afterAddSummary.days.map((d) => [d.agentId, d]))
      expect(afterAddByAgent['claude-code~a']).toMatchObject({ input: 1100, output: 150 })
      expect(afterAddByAgent['claude-code~b']).toBeUndefined()
      expect(afterAddByAgent['codex~custom']).toMatchObject({ input: 3300, output: 350 })

      // 2. Remove claude-code~a -> claude-code~b is promoted to owner of dirA and migrates rows without doubling.
      envState = {
        'claude-code': {},
        'claude-code~b': { CLAUDE_CONFIG_DIR: dirA },
        codex: {},
        'codex~custom': { CODEX_HOME: codexDir },
      }
      await manager.syncAddedAgents(['claude-code~b', 'codex~custom'])

      const afterPromoteStatus = manager.status()
      expect(afterPromoteStatus.logs.map((l) => l.agentId)).toEqual([
        'claude-code',
        'claude-code~b',
        'codex',
        'codex~custom',
      ])
      const promotedB = afterPromoteStatus.logs.find((l) => l.agentId === 'claude-code~b')
      expect(promotedB?.sharedWith).toBeUndefined()
      expect(promotedB?.found).toBe(true)

      const afterPromoteSummary = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterPromoteByAgent = Object.fromEntries(
        afterPromoteSummary.days.map((d) => [d.agentId, d]),
      )
      expect(afterPromoteByAgent['claude-code~a']).toBeUndefined()
      expect(afterPromoteByAgent['claude-code~b']).toMatchObject({ input: 1100, output: 150 })

      // 3. Edit claude-code~b configDir from dirA to dirB -> scans dirB and updates location.
      envState = {
        ...envState,
        'claude-code~b': { CLAUDE_CONFIG_DIR: dirB },
      }
      await manager.syncAddedAgents(['claude-code~b', 'codex~custom'], ['claude-code~b'])
      const movedB = manager.status().logs.find((l) => l.agentId === 'claude-code~b')
      expect(movedB?.locations).toEqual([path.join(dirB, 'projects')])
      expect(movedB?.found).toBe(true)

      const afterMoveSummary = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      expect(afterMoveSummary.days.find((d) => d.agentId === 'claude-code~b')).toMatchObject({
        input: 3300,
        output: 400,
      })

      // 4. Remove claude-code~b completely -> disappears from status().logs, but historical log usage stays counted
      // even though default claude-code has found === false.
      envState = {
        'claude-code': {},
        codex: {},
        'codex~custom': { CODEX_HOME: codexDir },
      }
      await manager.syncAddedAgents(['codex~custom'])
      expect(manager.status().logs.map((l) => l.agentId)).toEqual([
        'claude-code',
        'codex',
        'codex~custom',
      ])
      expect(manager.sources('computer')['claude-code~b']).toBe('log')
      const afterRemoveSummary = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      expect(afterRemoveSummary.days.find((d) => d.agentId === 'claude-code~b')).toMatchObject({
        input: 3300,
        output: 400,
      })
    } finally {
      await manager.close()
    }
  })
})

describe('disabled instances excluded from directory deduplication (#7753)', () => {
  it('lets the first enabled sibling own a shared directory when the default instance starts disabled', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultClaude = path.join(home, '.claude')

    const ts = '2026-12-10T13:00:00.000Z'
    const at = Date.parse(ts)
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    writeClaudeLog(defaultClaude, 'sess-disabled-default', [
      { id: 'msg_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1400, output: 250 },
    ])

    const { store, manager } = createHarness({
      root,
      home,
      addedAgents: ['claude-code~work', 'claude-code~extra'],
      disabledLogAgents: ['claude-code'],
      envMap: () => ({
        'claude-code': {},
        'claude-code~work': {},
        'claude-code~extra': {},
      }),
    })

    try {
      await store.ready
      // A Kettu turn on the second enabled sibling must still follow the promoted owner
      // (`claude-code~work`) instead of double-counting in computer scope.
      await store.write([
        {
          key: 'ob:sess-disabled-default:turn-1:claude-sonnet-4-6',
          source: 'kettu',
          agentId: 'claude-code~extra',
          sessionId: 'sess-disabled-default',
          project: '/repo/demo',
          model: 'claude-sonnet-4-6',
          at,
          input: 1400,
          output: 250,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 1,
        },
      ])

      await manager.sync()

      const status = manager.status()
      const defaultLog = status.logs.find((item) => item.agentId === 'claude-code')
      const workLog = status.logs.find((item) => item.agentId === 'claude-code~work')
      const extraLog = status.logs.find((item) => item.agentId === 'claude-code~extra')

      expect(defaultLog?.disabled).toBe(true)
      expect(defaultLog?.sharedWith).toBeUndefined()
      expect(workLog?.disabled).toBeUndefined()
      expect(workLog?.sharedWith).toBeUndefined()
      expect(workLog?.found).toBe(true)
      expect(workLog?.rows).toBe(1)
      expect(extraLog?.sharedWith).toBe('claude-code~work')
      expect(extraLog?.rows).toBe(0)

      expect(manager.sources('computer')).toMatchObject({
        'claude-code': 'kettu',
        'claude-code~work': 'log',
        'claude-code~extra': 'log',
      })

      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      const byAgent = Object.fromEntries(summary.days.map((d) => [d.agentId, d]))
      expect(Object.keys(byAgent)).toEqual(['claude-code~work'])
      expect(byAgent['claude-code~work']).toMatchObject({ input: 1400, output: 250 })

      // syncAgents on the secondary sibling routes to the enabled owner (`claude-code~work`).
      writeClaudeLog(defaultClaude, 'sess-disabled-default-2', [
        { id: 'msg_2', timestamp: ts, model: 'claude-sonnet-4-6', input: 600, output: 100 },
      ])
      await manager.syncAgents(['claude-code~extra'])
      const afterSyncAgents = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      expect(afterSyncAgents.days.find((d) => d.agentId === 'claude-code~work')).toMatchObject({
        input: 2000,
        output: 350,
      })

      // reimport on the promoted owner clears and re-imports the shared directory.
      writeClaudeLog(defaultClaude, 'sess-disabled-default', [
        { id: 'msg_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1800, output: 300 },
      ])
      await manager.reimport('claude-code~work')
      const afterReimport = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      expect(afterReimport.days.find((d) => d.agentId === 'claude-code~work')).toMatchObject({
        input: 2400,
        output: 400,
      })
    } finally {
      await manager.close()
    }
  })

  it.each(['codex', 'codex~work'] as const)(
    'counts partially shared Codex logs once after reimporting %s and restarting',
    async (target) => {
      const root = tempDir()
      const work = path.join(root, 'work')
      const alias = path.join(root, 'alias')
      mkdirSync(work)
      symlinkSync(work, alias, 'dir')
      const shared = target === 'codex' ? alias : work
      const options = {
        root,
        home: path.join(root, 'home'),
        addedAgents: ['codex~work'] as const,
        customLogPaths: { codex: [path.join(shared, 'sessions')] },
        envMap: () => ({ 'codex~work': { CODEX_HOME: work } }),
      }
      const sessionId = '88888888-8888-8888-8888-888888888888'
      const timestamp = '2026-12-10T14:00:00.000Z'
      const turn = { model: 'gpt-5.4', input: 900, output: 0 }
      writeCodexRollout(work, sessionId, { timestamp, ...turn })
      const start = Date.UTC(2026, 11, 10)
      const end = Date.UTC(2026, 11, 11)
      async function check(manager: UsageManager, owner: AgentId = 'codex~work') {
        expect(await manager.total(start, end)).toMatchObject({
          total: 900,
          byAgent: { [owner]: 900 },
          requests: 1,
        })
        const summary = await manager.summary([start, end], start, end, 'computer')
        expect(summary.days).toMatchObject([{ agentId: owner, input: 900, requests: 1 }])
        expect(manager.sources('computer')[owner]).toBe('log')
      }

      const { manager, store } = createHarness(options)
      try {
        await store.ready
        await store.write([
          {
            ...turn,
            key: `ob:${sessionId}:turn-1:gpt-5.4`,
            source: 'kettu',
            agentId: 'codex~work',
            sessionId,
            project: '/repo/demo',
            at: Date.parse(timestamp),
            reasoning: null,
            cacheRead: 0,
            cacheWrite: 0,
            cacheWrite1h: 0,
            turn: 1,
          },
        ])
        await manager.sync()
        await check(manager)
        await manager.reimport(target)
        await check(manager)
        await manager.sync()
        await check(manager)
      } finally {
        await manager.close()
      }
      const reopened = createHarness(options)
      try {
        await reopened.store.ready
        await reopened.manager.sync()
        await check(reopened.manager)
        if (target === 'codex') {
          await reopened.manager.setLogOptions(['codex~work'], options.customLogPaths)
        } else {
          await reopened.manager.syncAddedAgents([])
        }
        await reopened.manager.sync()
        await check(reopened.manager, 'codex')
        await reopened.manager.reimport('codex')
        await check(reopened.manager, 'codex')
        if (target === 'codex~work') {
          await reopened.manager.syncAddedAgents(['codex~work'])
          await reopened.manager.sync()
          await check(reopened.manager)
          await reopened.manager.syncAddedAgents([])
          await reopened.manager.sync()
          await check(reopened.manager, 'codex')
        }
        const app = await reopened.manager.summary([start, end], start, end, 'kettu')
        expect(app.days).toMatchObject([{ agentId: 'codex~work', input: 900 }])
        await reopened.store.write([
          {
            ...turn,
            input: 100,
            key: 'ob:other:turn-1:gpt-5.4',
            source: 'kettu',
            agentId: 'codex~work',
            sessionId: 'other',
            project: '/repo/demo',
            at: Date.parse(timestamp),
            reasoning: null,
            cacheRead: 0,
            cacheWrite: 0,
            cacheWrite1h: 0,
            turn: 1,
          },
        ])
        await reopened.manager.sync()
        expect(await reopened.manager.total(start, end)).toMatchObject({
          total: 1000,
          requests: 2,
          byAgent: { codex: 900, 'codex~work': 100 },
        })
      } finally {
        await reopened.manager.close()
      }
    },
  )

  it('keeps unlogged later turns of a handed-off Codex session', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const work = path.join(root, 'work')
    mkdirSync(path.join(home, '.codex', 'sessions'), { recursive: true })
    const sessionId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
    const day1Ts = '2026-12-10T14:00:00.000Z'
    const day2Ts = '2026-12-11T15:00:00.000Z'
    const day1At = Date.parse(day1Ts)
    const day2At = Date.parse(day2Ts)
    const day1Start = Date.UTC(2026, 11, 10)
    const day2Start = Date.UTC(2026, 11, 11)
    const day2End = Date.UTC(2026, 11, 12)
    const turn = { model: 'gpt-5.4', input: 900, output: 0 }
    writeCodexRollout(work, sessionId, { timestamp: day1Ts, ...turn })

    const { manager, store } = createHarness({
      root,
      home,
      addedAgents: ['codex~work'],
      customLogPaths: { codex: [path.join(work, 'sessions')] },
      envMap: () => ({ 'codex~work': { CODEX_HOME: work } }),
    })
    try {
      await store.ready
      // Turn 1's app record is timestamped at turn end, slightly after the log's token_count line.
      await store.write([
        {
          ...turn,
          key: `ob:${sessionId}:turn-1:gpt-5.4`,
          source: 'kettu',
          agentId: 'codex~work',
          sessionId,
          project: '/repo/demo',
          at: day1At + 2_000,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 1,
        },
      ])
      await manager.sync()
      expect(await manager.total(day1Start, day2Start)).toMatchObject({
        total: 900,
        requests: 1,
        byAgent: { 'codex~work': 900 },
      })

      await manager.setLogOptions(['codex~work'], { codex: [path.join(work, 'sessions')] })
      await manager.sync()
      await manager.setLogOptions(['codex~work'], {})
      await manager.sync()
      expect(await manager.total(day1Start, day2Start)).toMatchObject({
        total: 900,
        requests: 1,
        byAgent: { codex: 900 },
      })

      // Turn 2 continues the same session the next day under codex~work with app-only usage.
      await store.write([
        {
          ...turn,
          input: 100,
          key: `ob:${sessionId}:turn-2:gpt-5.4`,
          source: 'kettu',
          agentId: 'codex~work',
          sessionId,
          project: '/repo/demo',
          at: day2At,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 1,
        },
      ])
      await manager.sync()

      expect(await manager.total(day1Start, day2End)).toMatchObject({
        total: 1000,
        requests: 2,
        byAgent: { codex: 900, 'codex~work': 100 },
      })
      expect(await manager.total(day2Start, day2End)).toMatchObject({
        total: 100,
        requests: 1,
        byAgent: { 'codex~work': 100 },
      })

      const twoDays = await manager.summary(
        [day1Start, day2Start, day2End],
        day1Start,
        day2End,
        'computer',
        { from: day1Start, to: day2End, zones: [{ from: day1Start, offset: 0 }] },
      )
      expect(twoDays.days).toHaveLength(2)
      expect(twoDays.days).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ day: 0, agentId: 'codex', input: 900, requests: 1 }),
          expect.objectContaining({ day: 1, agentId: 'codex~work', input: 100, requests: 1 }),
        ]),
      )
      expect(twoDays.projects).toHaveLength(2)
      expect(twoDays.projects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            agentId: 'codex',
            project: '/repo/demo',
            input: 900,
            requests: 1,
          }),
          expect.objectContaining({
            agentId: 'codex~work',
            project: '/repo/demo',
            input: 100,
            requests: 1,
          }),
        ]),
      )
      expect(twoDays.clock).toHaveLength(2)
      expect(twoDays.clock).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ hour: 14, agentId: 'codex', input: 900, requests: 1 }),
          expect.objectContaining({ hour: 15, agentId: 'codex~work', input: 100, requests: 1 }),
        ]),
      )

      const day2Filtered = await manager.summary(
        [day2Start, day2End],
        day2Start,
        day2End,
        'computer',
        { from: day2Start, to: day2End, zones: [{ from: day2Start, offset: 0 }] },
        { project: '/repo/demo' },
      )
      expect(day2Filtered.days).toMatchObject([
        { day: 0, agentId: 'codex~work', input: 100, requests: 1 },
      ])
      expect(day2Filtered.projects).toMatchObject([
        { agentId: 'codex~work', project: '/repo/demo', input: 100, requests: 1 },
      ])
      expect(day2Filtered.clock).toMatchObject([
        { hour: 15, agentId: 'codex~work', input: 100, requests: 1 },
      ])

      const appTwoDays = await manager.summary(
        [day1Start, day2Start, day2End],
        day1Start,
        day2End,
        'kettu',
      )
      expect(appTwoDays.days).toMatchObject([
        { day: 0, agentId: 'codex~work', input: 900, requests: 1 },
        { day: 1, agentId: 'codex~work', input: 100, requests: 1 },
      ])
      expect(appTwoDays.projects).toMatchObject([
        { agentId: 'codex~work', project: '/repo/demo', input: 1000, requests: 2 },
      ])
      const appDay2 = await manager.summary([day2Start, day2End], day2Start, day2End, 'kettu')
      expect(appDay2.days).toMatchObject([
        { day: 0, agentId: 'codex~work', input: 100, requests: 1 },
      ])
    } finally {
      await manager.close()
    }
  })

  it('preserves auto-discovered Codex history when an added account hands it back and resumes', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const workCodex = path.join(home, '.codex-work')
    const sessionId = '99999999-9999-9999-9999-999999999999'
    const t1 = '2026-12-10T10:00:00.000Z'
    const t2 = '2026-12-10T10:05:00.000Z'
    const rolloutFile = writeCodexRollout(workCodex, sessionId, {
      timestamp: t1,
      model: 'gpt-5.4',
      input: 900,
      output: 0,
    })
    const cursorName = path.basename(rolloutFile)
    const start = Date.UTC(2026, 11, 10)
    const end = Date.UTC(2026, 11, 11)
    let workEnv: Partial<Record<AgentId, Record<string, string | undefined>>> = {}

    async function check(manager: UsageManager, owner: AgentId, total: number, requests: number) {
      expect(await manager.total(start, end)).toMatchObject({
        total,
        requests,
        byAgent: { [owner]: total },
      })
      const summary = await manager.summary([start, end], start, end, 'computer')
      expect(summary.days).toMatchObject([{ agentId: owner, input: total, requests }])
      expect(manager.sources('computer')[owner]).toBe('log')
    }

    const first = createHarness({
      root,
      home,
      envMap: () => workEnv,
    })
    try {
      await first.store.ready
      await first.manager.sync()
      await check(first.manager, 'codex', 900, 1)

      workEnv = { 'codex~work': { CODEX_HOME: workCodex } }
      await first.manager.syncAddedAgents(['codex~work'])
      await first.manager.sync()
      await check(first.manager, 'codex~work', 900, 1)

      await first.manager.reimport('codex~work')
      await check(first.manager, 'codex~work', 900, 1)

      await first.manager.setLogOptions(['codex~work'])
      await first.manager.sync()
      await check(first.manager, 'codex', 900, 1)
    } finally {
      await first.manager.close()
    }

    // Ownership transfer must have cleared the previous owner's cursor on disk.
    const checkDb = UsageDb.open(path.join(root, 'state', 'usage.db'), () => {})
    try {
      expect(checkDb.cursor(cursorName)).not.toBeNull()
      expect(checkDb.cursor(`codex~work:${cursorName}`)).toBeNull()
    } finally {
      checkDb.close()
    }

    const reopened = createHarness({
      root,
      home,
      addedAgents: ['codex~work'],
      disabledLogAgents: ['codex~work'],
      envMap: () => workEnv,
    })
    try {
      await reopened.store.ready
      await reopened.manager.sync()
      await check(reopened.manager, 'codex', 900, 1)

      appendFileSync(
        rolloutFile,
        `${JSON.stringify({
          type: 'event_msg',
          timestamp: t2,
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 0 },
              last_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 0 },
            },
          },
        })}
`,
        'utf8',
      )
      await reopened.manager.sync()
      await check(reopened.manager, 'codex', 1000, 2)
    } finally {
      await reopened.manager.close()
    }
  })

  it('recovers auto-discovered Codex history on first sync when a legacy stale cursor remains', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const workCodex = path.join(home, '.codex-work')
    const sessionId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    const ts = '2026-12-10T10:00:00.000Z'
    const rolloutFile = writeCodexRollout(workCodex, sessionId, {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 900,
      output: 0,
    })
    const cursorName = path.basename(rolloutFile)
    const start = Date.UTC(2026, 11, 10)
    const end = Date.UTC(2026, 11, 11)

    const initial = createHarness({ root, home, envMap: () => ({}) })
    try {
      await initial.store.ready
      await initial.manager.sync()
    } finally {
      await initial.manager.close()
    }

    // Seed the legacy database state: rows moved to codex~work while codex kept its matching cursor.
    const db = UsageDb.open(path.join(root, 'state', 'usage.db'), () => {})
    try {
      const staleCursor = db.cursor(cursorName)
      expect(staleCursor).not.toBeNull()
      db.write([
        {
          key: `codex:${sessionId}:1`,
          source: 'log',
          agentId: 'codex~work',
          sessionId,
          project: '/repo/demo',
          model: 'gpt-5.4',
          at: Date.parse(ts),
          input: 900,
          output: 0,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 0,
        },
      ])
      db.write([], staleCursor!)
    } finally {
      db.close()
    }

    const recovered = createHarness({
      root,
      home,
      addedAgents: ['codex~work'],
      disabledLogAgents: ['codex~work'],
      envMap: () => ({ 'codex~work': { CODEX_HOME: workCodex } }),
    })
    try {
      await recovered.store.ready
      await recovered.manager.sync()
      expect(await recovered.manager.total(start, end)).toMatchObject({
        total: 900,
        requests: 1,
        byAgent: { codex: 900 },
      })
      const summary = await recovered.manager.summary([start, end], start, end, 'computer')
      expect(summary.days).toMatchObject([{ agentId: 'codex', input: 900, requests: 1 }])
      expect(recovered.manager.sources('computer').codex).toBe('log')
    } finally {
      await recovered.manager.close()
    }
  })

  it('resets only matching Codex rollout cursors when reimporting the default account', () => {
    const db = UsageDb.open(path.join(tempDir(), 'usage.db'), () => {})
    const file = 'rollout-2026-12-10T10-00-00-66666666-6666-6666-6666-666666666666.jsonl'
    const peer = `codex~work:${file}`
    const other = `codex~work:${file.replace('66666666', '77777777')}`
    const cursor = { size: 100, mtimeNs: 10n, offset: 100, tail: null, state: null }
    try {
      db.write([], { ...cursor, agentId: 'codex', id: file })
      db.write([], { ...cursor, agentId: 'codex~work', id: peer, offset: 50 })
      db.write([], { ...cursor, agentId: 'codex~work', id: other })
      const unrelated = `codex~other:${file}`
      db.write([], { ...cursor, agentId: 'codex~other', id: unrelated })
      db.removeLogs('codex', { codexPeers: ['codex~work'] })
      expect(db.cursor(unrelated)).toMatchObject(cursor)
      expect(db.cursor(file)).toBeNull()
      expect(db.cursor(peer)).toBeNull()
      expect(db.cursor(other)).toMatchObject(cursor)
    } finally {
      db.close()
    }
  })

  it('recovers shared Codex usage on first sync after an interrupted owner change', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    writeCodexRollout(path.join(home, '.codex'), '66666666-6666-6666-6666-666666666666', {
      timestamp: '2026-12-10T14:00:00.000Z',
      model: 'gpt-5.4',
      input: 900,
      output: 120,
    })
    const options = { root, home, addedAgents: ['codex~work'] as const, envMap: () => ({}) }
    const cleared = Promise.withResolvers<void>()
    const resumeWork = Promise.withResolvers<void>()
    const restoring = Promise.withResolvers<void>()
    const resumeDefault = Promise.withResolvers<void>()
    let interrupt = false
    const { manager, store } = createHarness({
      ...options,
      beforeEnv: async (id) => {
        if (!interrupt) return
        if (id === 'codex~work') {
          cleared.resolve()
          await resumeWork.promise
        } else if (id === 'codex') {
          restoring.resolve()
          await resumeDefault.promise
        }
      },
    })
    try {
      await store.ready
      await manager.sync()
      expect(await store.stats()).toMatchObject([{ agentId: 'codex', source: 'log', rows: 1 }])
      await manager.setLogOptions(['codex'])
      expect(await store.stats()).toMatchObject([{ agentId: 'codex~work', source: 'log', rows: 1 }])

      interrupt = true
      const reimport = manager.reimport('codex~work')
      await cleared.promise
      expect(await store.stats()).toEqual([])
      const restore = manager.setLogOptions([])
      resumeWork.resolve()
      await restoring.promise
      expect(manager.status().logs.find((log) => log.agentId === 'codex~work')?.sharedWith).toBe(
        'codex',
      )
      manager.stop()
      resumeDefault.resolve()
      await Promise.all([reimport, restore])
      expect(await store.stats()).toEqual([])
    } finally {
      resumeWork.resolve()
      resumeDefault.resolve()
      await manager.close()
    }

    const reopened = createHarness(options)
    try {
      await reopened.store.ready
      await reopened.manager.sync()
      expect(await reopened.store.stats()).toMatchObject([
        { agentId: 'codex', source: 'log', rows: 1 },
      ])
      const start = Date.UTC(2026, 11, 10)
      const end = Date.UTC(2026, 11, 11)
      const summary = await reopened.manager.summary([start, end], start, end, 'computer')
      expect(summary.days).toMatchObject([{ agentId: 'codex', input: 900, output: 120 }])
    } finally {
      await reopened.manager.close()
    }
  })

  it('promotes an enabled sibling when the default instance is disabled via setLogOptions and restores ownership when re-enabled', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultClaude = path.join(home, '.claude')
    const defaultCodex = path.join(home, '.codex')
    const claudeLink = path.join(root, 'claude-work-link')

    const ts = '2026-12-10T14:00:00.000Z'
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    writeClaudeLog(defaultClaude, 'sess-toggle', [
      { id: 'msg_toggle_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1000, output: 150 },
    ])
    writeCodexRollout(defaultCodex, '55555555-5555-5555-5555-555555555555', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 900,
      output: 120,
    })
    symlinkSync(defaultClaude, claudeLink, 'dir')

    const { store, manager } = createHarness({
      root,
      home,
      addedAgents: ['claude-code~work', 'codex~work'],
      envMap: () => ({
        'claude-code': {},
        'claude-code~work': { CLAUDE_CONFIG_DIR: claudeLink },
        codex: {},
        'codex~work': {},
      }),
    })

    try {
      await store.ready
      await manager.sync()

      expect(
        manager.status().logs.find((item) => item.agentId === 'claude-code~work')?.sharedWith,
      ).toBe('claude-code')
      expect(manager.status().logs.find((item) => item.agentId === 'codex~work')?.sharedWith).toBe(
        'codex',
      )
      const initialSummary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      expect(initialSummary.days.find((d) => d.agentId === 'claude-code')).toMatchObject({
        input: 1000,
        output: 150,
      })
      expect(initialSummary.days.find((d) => d.agentId === 'codex')).toMatchObject({
        input: 900,
        output: 120,
      })

      // Disabling default instances promotes siblings and migrates rows without doubling.
      await manager.setLogOptions(['claude-code', 'codex'])

      const afterDisableStatus = manager.status()
      const defaultAfterDisable = afterDisableStatus.logs.find(
        (item) => item.agentId === 'claude-code',
      )
      const workAfterDisable = afterDisableStatus.logs.find(
        (item) => item.agentId === 'claude-code~work',
      )
      const codexWorkAfterDisable = afterDisableStatus.logs.find(
        (item) => item.agentId === 'codex~work',
      )
      expect(defaultAfterDisable?.disabled).toBe(true)
      expect(defaultAfterDisable?.sharedWith).toBeUndefined()
      expect(workAfterDisable?.sharedWith).toBeUndefined()
      expect(workAfterDisable?.found).toBe(true)
      expect(workAfterDisable?.rows).toBe(1)
      expect(codexWorkAfterDisable?.sharedWith).toBeUndefined()
      expect(codexWorkAfterDisable?.found).toBe(true)
      expect(codexWorkAfterDisable?.rows).toBe(1)
      expect(manager.sources('computer')).toMatchObject({
        'claude-code': 'kettu',
        'claude-code~work': 'log',
        codex: 'kettu',
        'codex~work': 'log',
      })

      const afterDisableSummary = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterDisableByAgent = Object.fromEntries(
        afterDisableSummary.days.map((d) => [d.agentId, d]),
      )
      expect(afterDisableByAgent['claude-code']).toBeUndefined()
      expect(afterDisableByAgent['claude-code~work']).toMatchObject({ input: 1000, output: 150 })
      expect(afterDisableByAgent.codex).toBeUndefined()
      expect(afterDisableByAgent['codex~work']).toMatchObject({ input: 900, output: 120 })

      // Re-enabling default instances restores default ownership and re-deduplicates siblings.
      await manager.setLogOptions([])

      const afterReenableStatus = manager.status()
      const defaultAfterReenable = afterReenableStatus.logs.find(
        (item) => item.agentId === 'claude-code',
      )
      const workAfterReenable = afterReenableStatus.logs.find(
        (item) => item.agentId === 'claude-code~work',
      )
      const codexAfterReenable = afterReenableStatus.logs.find((item) => item.agentId === 'codex')
      const codexWorkAfterReenable = afterReenableStatus.logs.find(
        (item) => item.agentId === 'codex~work',
      )
      expect(defaultAfterReenable?.disabled).toBeUndefined()
      expect(defaultAfterReenable?.found).toBe(true)
      expect(defaultAfterReenable?.rows).toBe(1)
      expect(workAfterReenable?.sharedWith).toBe('claude-code')
      expect(workAfterReenable?.rows).toBe(0)
      expect(codexAfterReenable?.disabled).toBeUndefined()
      expect(codexAfterReenable?.found).toBe(true)
      expect(codexAfterReenable?.rows).toBe(1)
      expect(codexWorkAfterReenable?.sharedWith).toBe('codex')
      expect(codexWorkAfterReenable?.rows).toBe(0)

      const afterReenableSummary = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterReenableByAgent = Object.fromEntries(
        afterReenableSummary.days.map((d) => [d.agentId, d]),
      )
      expect(afterReenableByAgent['claude-code']).toMatchObject({ input: 1000, output: 150 })
      expect(afterReenableByAgent['claude-code~work']).toBeUndefined()
      expect(afterReenableByAgent.codex).toMatchObject({ input: 900, output: 120 })
      expect(afterReenableByAgent['codex~work']).toBeUndefined()

      // Disabling a second time still re-attributes rows even though siblings already have cursors.
      await manager.setLogOptions(['claude-code', 'codex'])
      const afterSecondDisable = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterSecondByAgent = Object.fromEntries(
        afterSecondDisable.days.map((d) => [d.agentId, d]),
      )
      expect(afterSecondByAgent['claude-code']).toBeUndefined()
      expect(afterSecondByAgent['claude-code~work']).toMatchObject({ input: 1000, output: 150 })
      expect(afterSecondByAgent.codex).toBeUndefined()
      expect(afterSecondByAgent['codex~work']).toMatchObject({ input: 900, output: 120 })

      // Disabling both instances and re-enabling only the default instance still re-attributes rows.
      await manager.setLogOptions(['claude-code', 'claude-code~work', 'codex', 'codex~work'])
      await manager.setLogOptions(['claude-code~work', 'codex~work'])
      const afterSwapSummary = await manager.summary(
        [dayStart, dayEnd],
        dayStart,
        dayEnd,
        'computer',
      )
      const afterSwapByAgent = Object.fromEntries(afterSwapSummary.days.map((d) => [d.agentId, d]))
      expect(afterSwapByAgent['claude-code']).toMatchObject({ input: 1000, output: 150 })
      expect(afterSwapByAgent['claude-code~work']).toBeUndefined()
      expect(afterSwapByAgent.codex).toMatchObject({ input: 900, output: 120 })
      expect(afterSwapByAgent['codex~work']).toBeUndefined()
    } finally {
      await manager.close()
    }
  })
})

describe('Codex sessions no log is left of', () => {
  const at = '2026-12-10T10:00:00.000Z'
  const day = Date.UTC(2026, 11, 10)
  const sid = (n: number) => `0000000${n}-0000-4000-8000-000000000000`
  const recorded = (agentId: AgentId, session: number, input: number, minute = 1): UsageRow => ({
    key: `ob:app-${session}:turn-${minute}:gpt-5.4`,
    source: 'kettu',
    agentId,
    sessionId: sid(session),
    project: '/repo/demo',
    model: 'gpt-5.4',
    // A turn ends just after its last request.
    at: Date.parse(at) + (minute - 1) * 60_000 + 2_000,
    input,
    output: 0,
    reasoning: null,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    turn: 1,
  })
  const log = (folder: string, session: number, input: number) =>
    writeCodexRollout(folder, sid(session), { timestamp: at, model: 'gpt-5.4', input, output: 0 })

  it("counts Kettu's record of a deleted session until a log of it is back", async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const codex = path.join(home, '.codex')
    log(codex, 1, 100)
    const deleted = log(codex, 2, 200)
    const { manager, store } = createHarness({ root, home, envMap: () => ({}) })
    const total = async () => (await manager.total(day, day + 86_400_000)).total
    try {
      await store.ready
      await store.write([recorded('codex', 1, 90), recorded('codex', 2, 190)])
      await manager.sync()
      expect(await total()).toBe(100 + 200)

      rmSync(deleted)
      await manager.reimport('codex')
      expect(await total()).toBe(100 + 190)
      await store.write([recorded('codex', 2, 40, 2)])
      await manager.sync()
      await manager.sync()
      expect(await total()).toBe(100 + 190 + 40)

      log(codex, 2, 200)
      await manager.sync()
      expect(await total()).toBe(100 + 200)
    } finally {
      await manager.close()
    }
  })

  it.each<{ off: AgentId[] }>([{ off: [] }, { off: ['codex'] }])(
    'counts a session once whichever account recorded it, with the logs off for $off',
    async ({ off }) => {
      const root = tempDir()
      const work = path.join(root, 'work')
      // Both run in one folder, whose logs count for the first.
      const own: AgentId = 'codex~work'
      const twin: AgentId = 'codex~twin'
      log(work, 1, 100)
      const deleted = log(work, 2, 200)
      const { manager, store } = createHarness({
        root,
        home: path.join(root, 'home'),
        addedAgents: [own, twin],
        disabledLogAgents: off,
        envMap: () => ({ [own]: { CODEX_HOME: work }, [twin]: { CODEX_HOME: work } }),
      })
      const byAgent = async () => (await manager.total(day, day + 86_400_000)).byAgent
      try {
        await store.ready
        await store.write([recorded(twin, 1, 90), recorded(twin, 2, 190)])
        await manager.sync()
        expect(await byAgent()).toEqual({ [own]: 300 })

        rmSync(deleted)
        await manager.reimport(own)
        expect(await byAgent()).toEqual({ [own]: 100, [twin]: 190 })
        await manager.syncAddedAgents([own])
        await manager.sync()
        expect(await byAgent()).toEqual({ [own]: 100, [twin]: 190 })
      } finally {
        await manager.close()
      }
    },
  )

  it('counts every turn of a session two accounts recorded, one without its logs', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const work: AgentId = 'codex~work'
    log(path.join(home, '.codex'), 1, 100)
    const { manager, store } = createHarness({
      root,
      home,
      addedAgents: [work],
      disabledLogAgents: [work],
      envMap: () => ({ [work]: { CODEX_HOME: path.join(root, 'work') } }),
    })
    try {
      await store.ready
      await store.write([recorded(work, 2, 40, 1), recorded('codex', 2, 50, 2)])
      await manager.sync()
      expect((await manager.total(day, day + 86_400_000)).byAgent).toEqual({
        codex: 100 + 50,
        [work]: 40,
      })
    } finally {
      await manager.close()
    }
  })

  it('keeps the later turns of a handed-off session beside one with no log', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    // Removed by now, with no log of its own.
    const old: AgentId = 'codex~old'
    log(path.join(home, '.codex'), 1, 100)
    const { manager, store } = createHarness({ root, home, envMap: () => ({}) })
    const byAgent = async () => (await manager.total(day, day + 86_400_000)).byAgent
    try {
      await store.ready
      // Asked while the session went on, whose log never has it.
      const side = { ...recorded(old, 1, 3, 0), key: 'ob:app-1:side-1:gpt-5.4', turn: 0 }
      const steps: [UsageRow[], number][] = [
        [[recorded(old, 1, 90), side], 3],
        [[recorded(old, 1, 40, 2)], 3 + 40],
        [[recorded(old, 2, 50)], 3 + 40 + 50],
      ]
      for (const [rows, input] of steps) {
        await store.write(rows)
        for (let pass = 0; pass < 2; pass++) {
          await manager.sync()
          expect(await byAgent()).toEqual({ codex: 100, [old]: input })
          expect(manager.sources('computer')).toMatchObject({ codex: 'log', [old]: 'kettu' })
        }
      }
    } finally {
      await manager.close()
    }
  })

  it('reads a shared folder on from where it was when the app starts again', async () => {
    const root = tempDir()
    const work = path.join(root, 'work')
    const own: AgentId = 'codex~work'
    const twin: AgentId = 'codex~twin'
    log(work, 1, 100)
    const options = {
      root,
      home: path.join(root, 'home'),
      addedAgents: [own, twin],
      envMap: () => ({ [own]: { CODEX_HOME: work }, [twin]: { CODEX_HOME: work } }),
    }
    const { manager, store } = createHarness(options)
    try {
      await store.ready
      await store.write([recorded(twin, 2, 190)])
      await manager.sync()
    } finally {
      await manager.close()
    }
    const reopened = createHarness(options)
    const scan = vi.spyOn(reopened.store, 'scan')
    try {
      await reopened.store.ready
      reopened.manager.rowsChanged()
      await vi.waitFor(() => expect(reopened.manager.status().recordSince).not.toBeNull())
      await reopened.manager.sync()
      expect(scan).toHaveBeenCalledOnce()
      expect(scan.mock.calls[0]![0].ignoreCursors).toBeUndefined()
    } finally {
      await reopened.manager.close()
    }
  })
})

describe('reimport guards', () => {
  it('keeps imported logs when reimport runs with fromComputer off', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultClaude = path.join(home, '.claude')
    const ts = '2026-12-10T15:00:00.000Z'
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    writeClaudeLog(defaultClaude, 'sess-from-computer-off', [
      { id: 'msg_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1200, output: 300 },
    ])

    const { store, manager } = createHarness({
      root,
      home,
      envMap: () => ({ 'claude-code': {} }),
    })

    try {
      await store.ready
      await manager.sync()

      expect(manager.status().logs.find((item) => item.agentId === 'claude-code')).toMatchObject({
        found: true,
        rows: 1,
      })

      manager.setFromComputer(false)
      await manager.reimport('claude-code')

      expect(manager.status().logs.find((item) => item.agentId === 'claude-code')).toMatchObject({
        found: true,
        rows: 1,
      })
      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'log', rows: 1 }),
        ]),
      )

      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      expect(summary.days).toHaveLength(0)
    } finally {
      await manager.close()
    }
  })

  function createSlowScanHarness() {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultClaude = path.join(home, '.claude')
    const ts = '2026-12-10T15:00:00.000Z'
    writeClaudeLog(defaultClaude, 'sess-scan-race', [
      { id: 'msg_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1200, output: 300 },
      { id: 'msg_2', timestamp: ts, model: 'claude-sonnet-4-6', input: 800, output: 200 },
    ])
    let scanCount = 0
    const scanStarted = Promise.withResolvers<void>()
    const slowClaude: LogReader = {
      agentId: 'claude-code',
      locations: (...args) => claudeReader.locations(...args),
      scan: async (context) => {
        if (++scanCount === 1) return claudeReader.scan(context)
        scanStarted.resolve()
        await new Promise<void>((_, reject) => {
          if (context.signal.aborted) {
            reject(new Error('aborted'))
            return
          }
          context.signal.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          })
        })
        return true
      },
    }
    const readers = [slowClaude]
    const dbFile = path.join(root, 'state', 'usage.db')
    const store = new UsageStore({
      file: dbFile,
      createWorker: (file) => inUsageWorker(file, readers),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers,
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
      timings: { enableWatcher: false },
    })
    return { home, store, manager, scanStarted }
  }

  it('keeps imported logs if fromComputer turns off during scan reimport', async () => {
    const { store, manager, scanStarted } = createSlowScanHarness()
    try {
      await store.ready
      await manager.sync()
      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'log', rows: 2 }),
        ]),
      )

      const scanning = manager.sync()
      await scanStarted.promise
      const reimporting = manager.reimport('claude-code')
      manager.setFromComputer(false)
      await Promise.all([scanning, reimporting])

      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'log', rows: 2 }),
        ]),
      )
      expect(manager.status().logs.find((item) => item.agentId === 'claude-code')).toMatchObject({
        found: true,
        rows: 2,
      })
    } finally {
      await manager.close()
    }
  })

  it('keeps imported logs when reimport starts during a scan and manager stops', async () => {
    const { store, manager, scanStarted } = createSlowScanHarness()
    try {
      await store.ready
      await manager.sync()
      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'log', rows: 2 }),
        ]),
      )

      const scanning = manager.sync()
      await scanStarted.promise
      const reimporting = manager.reimport('claude-code')
      manager.stop()
      await Promise.all([scanning, reimporting])

      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'log', rows: 2 }),
        ]),
      )
    } finally {
      await manager.close()
    }
  })

  it('skips queued removeLogs in usage service when cancel runs before it', async () => {
    const { home, store, manager, scanStarted } = createSlowScanHarness()
    try {
      await store.ready
      await manager.sync()
      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'log', rows: 2 }),
        ]),
      )

      const scanning = store.scan({
        agents: ['claude-code'],
        envs: { 'claude-code': {} },
        home,
        platform: process.platform,
      })
      await scanStarted.promise
      const removing = store.removeLogs('claude-code')
      await store.cancel()
      const [outcome] = await Promise.all([scanning, removing])
      expect(outcome.cancelled).toBe(true)
      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'log', rows: 2 }),
        ]),
      )
    } finally {
      await manager.close()
    }
  })

  it('ignores clearRecord after stop without deleting stored rows or firing changed', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const at = Date.UTC(2026, 11, 18, 12, 0, 0)
    let changedCalls = 0
    const store = new UsageStore({
      file: path.join(root, 'state', 'usage.db'),
      createWorker: (file) => inUsageWorker(file, [claudeReader]),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers: [claudeReader],
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {
        changedCalls++
      },
      status: () => {},
      timings: { enableWatcher: false },
    })
    try {
      await store.ready
      await store.write([
        {
          key: 'ob:s1:t1:claude-sonnet-4-6',
          source: 'kettu',
          agentId: 'claude-code',
          sessionId: 's1',
          project: null,
          model: 'claude-sonnet-4-6',
          at,
          input: 1000,
          output: 200,
          reasoning: null,
          cacheRead: 0,
          cacheWrite: 0,
          cacheWrite1h: 0,
          turn: 1,
        },
      ])
      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'kettu', rows: 1 }),
        ]),
      )

      manager.stop()
      changedCalls = 0
      await manager.clearRecord()

      expect(changedCalls).toBe(0)
      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'claude-code', source: 'kettu', rows: 1 }),
        ]),
      )
    } finally {
      await manager.close()
    }
  })

  it('ignores clearRecord while unavailable without clearing Antigravity subagent cache', async () => {
    const home = tempDir()
    const childId = '33333333-4444-5555-6666-777777777777'
    const logDir = path.join(
      home,
      '.gemini',
      'antigravity-cli',
      'brain',
      childId,
      '.system_generated',
      'logs',
    )
    mkdirSync(logDir, { recursive: true })
    writeFileSync(
      path.join(logDir, 'transcript.jsonl'),
      JSON.stringify({
        created_at: '2026-12-18T11:00:00.000Z',
        model: 'gemini-3-pro',
        input_tokens: 400,
        output_tokens: 100,
      }) + '\n',
      'utf8',
    )

    let unavailable = false
    let writeCalls = 0
    let clearRecordCalls = 0
    let changedCalls = 0
    const store = {
      ready: Promise.resolve('ok' as const),
      write: async (rows: unknown[]) => {
        writeCalls++
        return rows.length
      },
      clearRecord: async () => {
        clearRecordCalls++
        if (unavailable) throw new Error('The usage database is not open')
      },
      stats: async () => [],
      cancel: async () => {},
      close: async () => {},
    } as unknown as UsageStore

    const manager = new UsageManager({
      store,
      readers: [],
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {
        changedCalls++
      },
      status: () => {},
      timings: { enableWatcher: false },
    })

    const target = {
      agentId: 'antigravity' as const,
      excludeSessionIds: ['00000000-0000-0000-0000-000000000000'],
      childSessionIds: [childId],
      includeDescendants: false,
      project: null,
    }
    try {
      await manager.recordAntigravitySubagents(target)
      expect(writeCalls).toBe(1)

      unavailable = true
      changedCalls = 0
      manager.storeStatus('unavailable')
      await expect.poll(() => changedCalls).toBe(1)
      changedCalls = 0

      await expect(manager.clearRecord()).resolves.toBeUndefined()
      expect(clearRecordCalls).toBe(0)
      expect(changedCalls).toBe(0)

      // Subagent signature cache must still be intact once the database recovers.
      unavailable = false
      manager.storeStatus('ok')
      await manager.recordAntigravitySubagents(target)
      expect(writeCalls).toBe(1)
    } finally {
      await manager.close()
    }
  })

  it('returns silently when reimport or clearRecord runs during startup before an unavailable database settles', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    // Passing a directory as the SQLite file forces UsageDb.open to fail asynchronously.
    const dbDir = path.join(root, 'not-a-db-file')
    mkdirSync(dbDir, { recursive: true })
    const store = new UsageStore({
      file: dbDir,
      createWorker: (file) => inUsageWorker(file, [claudeReader]),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers: [claudeReader],
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
      timings: { enableWatcher: false, firstScanMs: 60_000 },
    })
    try {
      manager.start()
      await expect(
        Promise.all([manager.reimport('claude-code'), manager.clearRecord()]),
      ).resolves.toEqual([undefined, undefined])
      expect(manager.status().unavailable).toBe(true)
    } finally {
      await manager.close()
    }
  })

  it('preserves Codex logs when a custom log path is offline and clears once it returns', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultCodex = path.join(home, '.codex')
    const extraCodex = path.join(root, 'extra-codex')
    const offlineCodex = path.join(root, 'extra-codex-offline')
    const ts = '2026-12-10T15:00:00.000Z'
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    const defaultFile1 = writeCodexRollout(defaultCodex, '019b1000-0000-7000-8000-000000000001', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 1000,
      output: 100,
    })
    writeCodexRollout(extraCodex, '019b1000-0000-7000-8000-000000000002', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 2000,
      output: 200,
    })

    const { store, manager } = createHarness({
      root,
      home,
      envMap: () => ({ codex: {} }),
      customLogPaths: { codex: [extraCodex] },
    })
    const codexTotals = async () => {
      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      return summary.days.find((day) => day.agentId === 'codex')
    }

    try {
      await store.ready
      await manager.sync()
      expect(await codexTotals()).toMatchObject({ input: 3000, output: 300 })

      // Custom directory goes offline while default directory gets a new rollout.
      renameSync(extraCodex, offlineCodex)
      writeCodexRollout(defaultCodex, '019b1000-0000-7000-8000-000000000003', {
        timestamp: ts,
        model: 'gpt-5.4',
        input: 500,
        output: 50,
      })

      await manager.reimport('codex')
      expect(await codexTotals()).toMatchObject({ input: 3500, output: 350 })

      // Reconnect custom directory and delete one old default rollout to confirm full clear.
      renameSync(offlineCodex, extraCodex)
      rmSync(defaultFile1)
      await manager.reimport('codex')
      expect(await codexTotals()).toMatchObject({ input: 2500, output: 250 })
    } finally {
      await manager.close()
    }
  })

  it('preserves Claude logs when a custom log path is offline and clears once it returns', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultClaude = path.join(home, '.claude')
    const extraClaude = path.join(root, 'extra-claude')
    const offlineClaude = path.join(root, 'extra-claude-offline')
    const ts = '2026-12-10T15:00:00.000Z'
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    const defaultFile1 = writeClaudeLog(defaultClaude, 'sess-default-1', [
      { id: 'msg_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1000, output: 100 },
    ])
    writeClaudeLog(extraClaude, 'sess-extra-1', [
      { id: 'msg_2', timestamp: ts, model: 'claude-sonnet-4-6', input: 2000, output: 200 },
    ])

    const { store, manager } = createHarness({
      root,
      home,
      envMap: () => ({ 'claude-code': {} }),
      customLogPaths: { 'claude-code': [extraClaude] },
    })
    const claudeTotals = async () => {
      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      return summary.days.find((day) => day.agentId === 'claude-code')
    }

    try {
      await store.ready
      await manager.sync()
      expect(await claudeTotals()).toMatchObject({ input: 3000, output: 300 })

      // Custom directory goes offline while default directory gets a new session.
      renameSync(extraClaude, offlineClaude)
      writeClaudeLog(defaultClaude, 'sess-default-2', [
        { id: 'msg_3', timestamp: ts, model: 'claude-sonnet-4-6', input: 500, output: 50 },
      ])

      await manager.reimport('claude-code')
      expect(await claudeTotals()).toMatchObject({ input: 3500, output: 350 })

      // Reconnect custom directory and delete one old default session to confirm full clear.
      renameSync(offlineClaude, extraClaude)
      rmSync(defaultFile1)
      await manager.reimport('claude-code')
      expect(await claudeTotals()).toMatchObject({ input: 2500, output: 250 })
    } finally {
      await manager.close()
    }
  })

  it('rescans without clearing when readableDirectories leaves no accounts to clear', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const at = Date.UTC(2026, 11, 10, 15, 0, 0)
    const sawNullCursor: boolean[] = []
    let scanCount = 0
    const reader: LogReader = {
      agentId: 'antigravity',
      locations: () => [path.join(home, 'brain')],
      readableDirectories: async () => new Map(),
      async scan(context) {
        scanCount++
        sawNullCursor.push(context.cursor('agy:1') === null)
        context.commit(
          [
            {
              key: `agy:step-${scanCount}`,
              source: 'log',
              agentId: 'antigravity',
              sessionId: 's1',
              project: null,
              model: 'gemini-3-pro',
              at,
              input: 100,
              output: 10,
              reasoning: null,
              cacheRead: 0,
              cacheWrite: 0,
              cacheWrite1h: 0,
              turn: 0,
            },
          ],
          {
            id: 'agy:1',
            agentId: 'antigravity',
            size: 10,
            mtimeNs: 10n,
            offset: 10,
            tail: null,
            state: null,
          },
        )
        return true
      },
    }
    const store = new UsageStore({
      file: path.join(root, 'state', 'usage.db'),
      createWorker: (file) => inUsageWorker(file, [reader]),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers: [reader],
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
      timings: { enableWatcher: false },
    })
    try {
      await store.ready
      await manager.sync()
      expect(scanCount).toBe(1)
      await manager.reimport('antigravity')
      expect(scanCount).toBe(2)
      expect(sawNullCursor).toEqual([true, true])
      expect(await store.stats()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: 'antigravity', source: 'log', rows: 2 }),
        ]),
      )
    } finally {
      await manager.close()
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps Claude history and rescans readable files when one stored log denies read access',
    async () => {
      const root = tempDir()
      const home = path.join(root, 'home')
      const defaultClaude = path.join(home, '.claude')
      const ts = '2026-12-10T15:00:00.000Z'
      const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
      const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

      writeClaudeLog(defaultClaude, 'sess-readable', [
        { id: 'msg_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1000, output: 100 },
      ])
      const blockedFile = writeClaudeLog(defaultClaude, 'sess-blocked', [
        { id: 'msg_2', timestamp: ts, model: 'claude-sonnet-4-6', input: 2000, output: 200 },
      ])

      const { store, manager } = createHarness({
        root,
        home,
        envMap: () => ({ 'claude-code': {} }),
      })
      const claudeTotals = async () => {
        const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
        return summary.days.find((day) => day.agentId === 'claude-code')
      }

      try {
        await store.ready
        await manager.sync()
        expect(await claudeTotals()).toMatchObject({ input: 3000, output: 300 })

        chmodSync(blockedFile, 0o000)
        writeClaudeLog(defaultClaude, 'sess-readable', [
          { id: 'msg_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1000, output: 100 },
          { id: 'msg_3', timestamp: ts, model: 'claude-sonnet-4-6', input: 500, output: 50 },
        ])

        await manager.reimport('claude-code')
        expect(await claudeTotals()).toMatchObject({ input: 3500, output: 350 })
      } finally {
        chmodSync(blockedFile, 0o600)
        await manager.close()
      }
    },
  )

  it('clears and reimports Claude history when a stored log was deleted', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultClaude = path.join(home, '.claude')
    const ts = '2026-12-10T15:00:00.000Z'
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    writeClaudeLog(defaultClaude, 'sess-keep', [
      { id: 'msg_1', timestamp: ts, model: 'claude-sonnet-4-6', input: 1000, output: 100 },
    ])
    const deletedFile = writeClaudeLog(defaultClaude, 'sess-delete', [
      { id: 'msg_2', timestamp: ts, model: 'claude-sonnet-4-6', input: 2000, output: 200 },
    ])

    const { store, manager } = createHarness({
      root,
      home,
      envMap: () => ({ 'claude-code': {} }),
    })
    const claudeTotals = async () => {
      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      return summary.days.find((day) => day.agentId === 'claude-code')
    }

    try {
      await store.ready
      await manager.sync()
      expect(await claudeTotals()).toMatchObject({ input: 3000, output: 300 })

      rmSync(deletedFile)
      await manager.reimport('claude-code')
      expect(await claudeTotals()).toMatchObject({ input: 1000, output: 100 })
    } finally {
      await manager.close()
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps Codex logs when a custom home sessions subdir denies read access',
    async () => {
      const root = tempDir()
      const home = path.join(root, 'home')
      const defaultCodex = path.join(home, '.codex')
      const extraCodex = path.join(root, 'extra-codex')
      const extraSessions = path.join(extraCodex, 'sessions')
      const ts = '2026-12-10T15:00:00.000Z'
      const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
      const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

      writeCodexRollout(defaultCodex, '019b1000-0000-7000-8000-000000000011', {
        timestamp: ts,
        model: 'gpt-5.4',
        input: 1000,
        output: 100,
      })
      writeCodexRollout(extraCodex, '019b1000-0000-7000-8000-000000000012', {
        timestamp: ts,
        model: 'gpt-5.4',
        input: 2000,
        output: 200,
      })

      const { store, manager } = createHarness({
        root,
        home,
        envMap: () => ({ codex: {} }),
        customLogPaths: { codex: [extraCodex] },
      })
      const codexTotals = async () => {
        const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
        return summary.days.find((day) => day.agentId === 'codex')
      }

      try {
        await store.ready
        await manager.sync()
        expect(await codexTotals()).toMatchObject({ input: 3000, output: 300 })

        // Parent custom home stays listable, while its nested sessions folder denies access.
        chmodSync(extraSessions, 0o000)
        await manager.reimport('codex')
        expect(await codexTotals()).toMatchObject({ input: 3000, output: 300 })
      } finally {
        chmodSync(extraSessions, 0o700)
        await manager.close()
      }
    },
  )

  it('clears and reimports Codex when a custom home has no archived_sessions dir', async () => {
    const root = tempDir()
    const home = path.join(root, 'home')
    const defaultCodex = path.join(home, '.codex')
    const extraCodex = path.join(root, 'extra-codex')
    const ts = '2026-12-10T15:00:00.000Z'
    const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
    const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

    const defaultFile = writeCodexRollout(defaultCodex, '019b1000-0000-7000-8000-000000000021', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 1000,
      output: 100,
    })
    writeCodexRollout(extraCodex, '019b1000-0000-7000-8000-000000000022', {
      timestamp: ts,
      model: 'gpt-5.4',
      input: 2000,
      output: 200,
    })

    const { store, manager } = createHarness({
      root,
      home,
      envMap: () => ({ codex: {} }),
      customLogPaths: { codex: [extraCodex] },
    })
    const codexTotals = async () => {
      const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
      return summary.days.find((day) => day.agentId === 'codex')
    }

    try {
      await store.ready
      await manager.sync()
      expect(await codexTotals()).toMatchObject({ input: 3000, output: 300 })

      // extraCodex has only sessions/ and no archived_sessions/; deleting defaultFile proves clear ran.
      rmSync(defaultFile)
      await manager.reimport('codex')
      expect(await codexTotals()).toMatchObject({ input: 2000, output: 200 })
    } finally {
      await manager.close()
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps Codex logs when an auto-discovered custom home sessions subdir denies access',
    async () => {
      const root = tempDir()
      const home = path.join(root, 'home')
      const defaultCodex = path.join(home, '.codex')
      const extraCodex = path.join(home, '.codex-work')
      const extraSessions = path.join(extraCodex, 'sessions')
      const ts = '2026-12-10T15:00:00.000Z'
      const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0)
      const dayEnd = Date.UTC(2026, 11, 11, 0, 0, 0)

      writeCodexRollout(defaultCodex, '019b1000-0000-7000-8000-000000000031', {
        timestamp: ts,
        model: 'gpt-5.4',
        input: 1000,
        output: 100,
      })
      writeCodexRollout(extraCodex, '019b1000-0000-7000-8000-000000000032', {
        timestamp: ts,
        model: 'gpt-5.4',
        input: 2000,
        output: 200,
      })

      const { store, manager } = createHarness({
        root,
        home,
        envMap: () => ({ codex: {} }),
        customLogPaths: { codex: [extraCodex] },
      })
      const codexTotals = async () => {
        const summary = await manager.summary([dayStart, dayEnd], dayStart, dayEnd, 'computer')
        return summary.days.find((day) => day.agentId === 'codex')
      }

      try {
        await store.ready
        await manager.sync()
        expect(await codexTotals()).toMatchObject({ input: 3000, output: 300 })

        // .codex-work under home is both auto-discovered and explicitly configured.
        chmodSync(extraSessions, 0o000)
        await manager.reimport('codex')
        expect(await codexTotals()).toMatchObject({ input: 3000, output: 300 })
      } finally {
        chmodSync(extraSessions, 0o700)
        await manager.close()
      }
    },
  )
})
