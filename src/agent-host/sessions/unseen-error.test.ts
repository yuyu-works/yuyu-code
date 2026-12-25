import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { showsFailure } from '@shared/agent-host'
import type { AgentId, ConfigOption } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentSessionHooks } from '../agent-manager/deps'
import type { AgentConnection } from '../connection'
import { Diagnostics } from '../diagnostics'
import { HostError } from '../errors'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents, SessionManagerDeps } from './deps'
import { JsonFile, parseSessionsFile, returnedFile, type SessionsFile } from '../storage'

const WINDOW = 'window-1'

const CONFIG: ConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    value: 'gemini-4-neon',
    choices: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    value: 'default',
    choices: [{ value: 'default', name: 'Default' }],
  },
]

let dir: string
let managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-unseen-error-'))
  managers = []
})

afterEach(async () => {
  for (const sessions of managers.splice(0)) {
    sessions.shutdown()
    await sessions.flush()
  }
  await rm(dir, { recursive: true, force: true })
})

/** A manager over the test's own sessions file, so a second one simulates a restart. */
function host(options?: {
  loadSessionImpl?: (sessionId: string) => Promise<{ config: ConfigOption[] }>
  botDefaultWorkVisibility?: (botId: string) => 'bot_private' | 'project'
}) {
  let settle: { resolve(): void; reject(error: unknown): void } | null = null
  let started = 0
  let loadImpl = options?.loadSessionImpl ?? (async () => ({ config: CONFIG }))
  const targets = new Map<string, { apply(update: unknown): void }>()
  const connection: Partial<AgentConnection> = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    rootOf: (id: string) => id,
    register: (sessionId: string, target: unknown) => {
      targets.set(sessionId, target as { apply(update: unknown): void })
    },
    unregister: (sessionId: string) => {
      targets.delete(sessionId)
    },
    newSession: async () => ({ sessionId: `acp-${++started}`, config: CONFIG }),
    loadSession: async (sessionId: string) => loadImpl(sessionId),
    switchBranch: async (_sessionId: string, _cwd: string, branchId: string) => ({
      setup: { config: CONFIG },
      branches: {
        activeLeafId: branchId,
        branchCount: 1,
        hasBranches: false,
        nodes: [],
      },
    }),
    prompt: () =>
      new Promise((resolve, reject) => {
        settle = {
          resolve: () => resolve({ stopReason: 'end_turn', tokens: null, models: [] }),
          reject,
        }
      }),
    setConfigOption: async () => CONFIG,
    cancel: async () => {},
    closeSession: async () => {},
    close: () => {},
  }
  const init = {
    capabilities: {
      loadSession: true,
      branches: true,
      prompt: { image: false, audio: false, embeddedContext: false },
    },
  }
  const agents = {
    hooks: null as AgentSessionHooks | null,
    has: () => true,
    name: (agentId: AgentId) => (agentId === 'codex' ? 'Codex' : 'Google Antigravity'),
    assertEnabled: () => {},
    runningConfig: () => null,
    sessionsChanged: () => {},
    restoreConfig: (_agentId: AgentId, config: unknown[]) => config,
    status: () => ({ ...init, state: 'ready', limits: [] }),
    whileOpening: (_agentId: AgentId, start: Promise<unknown>) => start,
    runtime: () => null,
    ensureReady: async (agentId: AgentId) => ({
      agentId,
      connection: connection as AgentConnection,
      init,
      kettu: false,
    }),
    exitContext: () => ({ info: null, stderr: '' }),
    signedIn: () => {},
    authRequired: () => {},
    context: () => false,
    contextEstimates: () => false,
    usesRouter: () => false,
  } as unknown as AgentManager
  const file = new JsonFile<SessionsFile>({
    file: path.join(dir, 'state', 'sessions.json'),
    version: 1,
    migrations: {},
    parse: parseSessionsFile,
    empty: () => ({ version: 1, sessions: [] }),
    log: () => {},
    debounceMs: 0,
  })
  const sessions = new SessionManager({
    platform: 'darwin',
    agents,
    projects: {
      list: () => [{ path: '/repo', name: 'repo' }],
      find: (folder: string) => (folder === '/repo' ? { path: '/repo', name: 'repo' } : undefined),
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    ...(options?.botDefaultWorkVisibility
      ? { botDefaultWorkVisibility: options.botDefaultWorkVisibility }
      : {}),
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file,
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({}, { get: () => () => {} }) as unknown as SessionEvents,
    settings: () => ({ startModes: {} }) as never,
    timings: { flushMs: 0 },
  } satisfies SessionManagerDeps)
  managers.push(sessions)

  async function turn(sessionId: string, error?: Error, during?: () => void): Promise<void> {
    settle = null
    await sessions.prompt(sessionId, [{ type: 'text', text: 'hello' }], WINDOW)
    await vi.waitFor(() => expect(settle).not.toBeNull())
    during?.()
    const pending = settle as { resolve(): void; reject(err: unknown): void } | null
    if (!pending) throw new Error('expected prompt to be pending')
    if (error) pending.reject(error)
    else pending.resolve()
    await vi.waitFor(() => expect(sessions.summary(sessionId).status).not.toBe('running'))
  }

  function setLoadSession(fn: (sessionId: string) => Promise<{ config: ConfigOption[] }>): void {
    loadImpl = fn
  }

  function emitSubagent(acpSessionId: string, subSessionId: string, state: unknown): void {
    const target = targets.get(acpSessionId)
    if (!target) throw new Error(`expected registered target for ${acpSessionId}`)
    target.apply({
      patches: [],
      effects: [
        {
          kind: 'subagent',
          sessionId: subSessionId,
          title: `Worker ${subSessionId}`,
          description: 'Background work',
          canCancel: true,
          state,
        },
      ],
    })
  }

  async function settleNextPrompt(error?: Error): Promise<void> {
    await vi.waitFor(() => expect(settle).not.toBeNull())
    const pending = settle as { resolve(): void; reject(err: unknown): void } | null
    settle = null
    if (!pending) throw new Error('expected prompt to be pending')
    if (error) pending.reject(error)
    else pending.resolve()
  }

  return { sessions, file, turn, setLoadSession, emitSubagent, settleNextPrompt }
}

async function shownSession() {
  const h = host()
  await h.sessions.load()
  const { id } = await h.sessions.create({ agentId: 'antigravity', projectPath: '/repo' }, WINDOW)
  h.sessions.show([id], WINDOW, true, [id])
  await h.sessions.open(id)
  await h.turn(id)
  expect(h.sessions.summary(id).attention).toBe('none')
  return { ...h, id, look: () => h.sessions.summary(id) }
}

describe('unseen session failure mark across release and restart', () => {
  it('stays error instead of unread after a failed session is released, until viewed', async () => {
    const { sessions, file, turn, id, look } = await shownSession()
    sessions.show([], WINDOW)
    await turn(id, new Error('The model refused the request'))
    expect(look().attention).toBe('error')
    expect(showsFailure(look())).toBe(true)

    // Releasing the idle session closes its live state without dropping the failure mark.
    await sessions.close(id)
    expect(look().status).toBe('closed')
    expect(look().attention).toBe('error')
    expect(showsFailure(look())).toBe(true)
    expect(() => sessions.markReadFromTool(id)).toThrow('error')

    // The failure mark survives a host restart as well.
    await file.flushWritten()
    const restarted = host()
    await restarted.sessions.load()
    expect(restarted.sessions.summary(id).status).toBe('closed')
    expect(restarted.sessions.summary(id).attention).toBe('error')
    expect(showsFailure(restarted.sessions.summary(id))).toBe(true)

    // Reviving the session without showing it in view also keeps the failure mark.
    await restarted.sessions.open(id)
    expect(restarted.sessions.summary(id).attention).toBe('error')
    expect(showsFailure(restarted.sessions.summary(id))).toBe(true)

    // Viewing the session clears the failure mark and leaves no unread dot behind.
    restarted.sessions.show([id], WINDOW, true, [id])
    expect(restarted.sessions.summary(id).attention).toBe('none')
    expect(showsFailure(restarted.sessions.summary(id))).toBe(false)
    await restarted.file.flushWritten()

    const third = host()
    await third.sessions.load()
    expect(third.sessions.summary(id).attention).toBe('none')
  })

  it('clears the persisted failure mark when the user sends a follow-up message', async () => {
    const { sessions, turn, id, look } = await shownSession()
    sessions.show([], WINDOW)
    await turn(id, new Error('The model refused the request'))
    await sessions.close(id)
    expect(look().attention).toBe('error')

    await turn(id, undefined, () => {
      expect(look().status).toBe('running')
      expect(look().attention).toBe('none')
    })
    expect(look().attention).toBe('unread')
    expect(showsFailure(look())).toBe(false)
  })

  it('does not resurface as error or unread after release when the failure happened in view', async () => {
    const { sessions, turn, id, look } = await shownSession()
    await turn(id, new Error('The model refused the request'))
    expect(look().attention).toBe('none')

    sessions.show([], WINDOW)
    await sessions.close(id)
    expect(look().attention).toBe('none')
    expect(showsFailure(look())).toBe(false)
  })

  it('keeps manualUnread hidden under an unseen failure across release until viewed once', async () => {
    const { sessions, turn, id, look } = await shownSession()
    sessions.show([], WINDOW)
    await turn(id, new Error('The model refused the request'))
    sessions.markUnread(id, true, true)
    await sessions.close(id)
    expect(look()).toMatchObject({ attention: 'error', manualUnread: true })

    sessions.show([id], WINDOW, true, [id])
    expect(look()).toMatchObject({ attention: 'unread', manualUnread: true })

    sessions.show([], WINDOW)
    sessions.show([id], WINDOW, true, [id])
    expect(look().attention).toBe('none')
  })

  it('loads legacy records without unseenError cleanly', async () => {
    const { sessions, file, id } = await shownSession()
    await file.flushWritten()
    const index = path.join(dir, 'state', 'sessions.json')
    const saved = JSON.parse(await readFile(index, 'utf8')) as SessionsFile
    const record = saved.sessions.find((session) => session.id === id)
    if (!record) throw new Error('expected session record to exist')
    delete record.unseenError
    record.lastTurn = { reason: 'failed', endedAt: record.updatedAt }
    await writeFile(index, JSON.stringify(saved))
    sessions.shutdown()

    const reloaded = host()
    await reloaded.sessions.load()
    expect(reloaded.sessions.summary(id).attention).toBe('none')
    expect(showsFailure(reloaded.sessions.summary(id))).toBe(false)
  })

  it.each([
    { label: 'retry reconnects from live failed state', releaseFirst: false, action: 'retry' },
    { label: 'retry reconnects after release', releaseFirst: true, action: 'retry' },
    { label: 'startOver resets a moved failed session', releaseFirst: false, action: 'startOver' },
    {
      label: 'switchAgentFromTool switches agent without prompt (live)',
      releaseFirst: false,
      action: 'switchAgent',
    },
    {
      label: 'switchAgentFromTool switches agent without prompt (released)',
      releaseFirst: true,
      action: 'switchAgent',
    },
    {
      label: 'setProviderNow switches provider without prompt (live)',
      releaseFirst: false,
      action: 'setProvider',
    },
    {
      label: 'setProviderNow switches provider without prompt (released)',
      releaseFirst: true,
      action: 'setProvider',
    },
    {
      label: 'switchBranch switches branch without running a turn (live)',
      releaseFirst: false,
      action: 'switchBranch',
    },
    {
      label: 'switchBranch switches branch without running a turn (released)',
      releaseFirst: true,
      action: 'switchBranch',
    },
    {
      label: 'reconnect transitions to auth_required after release',
      releaseFirst: true,
      action: 'authRequired',
    },
  ] as const)('clears unseenError when $label', async ({ releaseFirst, action }) => {
    const { sessions, file, turn, id, look, setLoadSession } = await shownSession()
    sessions.show([], WINDOW)

    if (action === 'retry' || action === 'startOver') {
      await sessions.close(id)
      if (action === 'startOver') {
        await file.flushWritten()
        const index = path.join(dir, 'state', 'sessions.json')
        const saved = JSON.parse(await readFile(index, 'utf8')) as SessionsFile
        const record = saved.sessions.find((session) => session.id === id)
        if (!record) throw new Error('expected session record to exist')
        record.folderMoved = true
        await writeFile(index, JSON.stringify(saved))
        sessions.shutdown()
        const moved = host({
          loadSessionImpl: async () => {
            throw new Error('Folder moved and could not resume')
          },
        })
        await moved.sessions.load()
        await moved.sessions.open(id)
        expect(moved.sessions.summary(id).status).toBe('failed')
        expect(moved.sessions.summary(id).attention).toBe('error')

        await moved.sessions.startOver(id)
        expect(moved.sessions.summary(id).status).toBe('closed')
        expect(moved.sessions.summary(id).attention).not.toBe('error')
        expect(showsFailure(moved.sessions.summary(id))).toBe(false)
        return
      }
      setLoadSession(async () => {
        throw new Error('Temporary load failure')
      })
      await sessions.open(id)
      expect(look().status).toBe('failed')
      expect(look().attention).toBe('error')
      if (releaseFirst) {
        await sessions.close(id)
        expect(look().status).toBe('closed')
        expect(look().attention).toBe('error')
      }
      setLoadSession(async () => ({ config: CONFIG }))
      await sessions.retry(id)
      expect(look().status).toBe('ready')
      expect(look().attention).not.toBe('error')
      expect(showsFailure(look())).toBe(false)
      return
    }

    await turn(id, new Error('The model refused the request'))
    expect(look().attention).toBe('error')
    if (releaseFirst) {
      await sessions.close(id)
      expect(look().status).toBe('closed')
      expect(look().attention).toBe('error')
    }

    if (action === 'switchAgent') {
      await sessions.switchAgentFromTool(id, { agentId: 'codex' })
      expect(look().agentId).toBe('codex')
      expect(look().attention).not.toBe('error')
      expect(showsFailure(look())).toBe(false)
    } else if (action === 'setProvider') {
      await sessions.setProviderNow(
        id,
        { providerId: 'custom-p', model: 'custom-model', protocol: 'openai' },
        true,
      )
      expect(look().attention).not.toBe('error')
      expect(showsFailure(look())).toBe(false)
    } else if (action === 'switchBranch') {
      await sessions.switchBranch(id, 'leaf-2')
      expect(look().status).toBe('ready')
      expect(look().attention).not.toBe('error')
      expect(showsFailure(look())).toBe(false)
    } else if (action === 'authRequired') {
      setLoadSession(async () => {
        throw new HostError('auth_required', 'Please sign in again')
      })
      await sessions.open(id)
      expect(look().status).toBe('auth_required')
      expect(look().attention).not.toBe('error')
      expect(showsFailure(look())).toBe(false)
    }
  })

  it('clears unseenError on an archived session and its child when unarchived', async () => {
    const { sessions, file, turn, id, look } = await shownSession()
    const child = await sessions.create(
      { agentId: 'antigravity', projectPath: '/repo', parentId: id },
      WINDOW,
    )
    sessions.show([child.id], WINDOW, true, [child.id])
    await sessions.open(child.id)
    await turn(child.id)

    sessions.show([], WINDOW)
    await turn(id, new Error('Parent failed'))
    await turn(child.id, new Error('Child failed'))
    expect(look().attention).toBe('error')
    expect(sessions.summary(child.id).attention).toBe('error')

    await sessions.archive(id)
    await sessions.unarchive(id)
    expect(look().attention).not.toBe('error')
    expect(showsFailure(look())).toBe(false)
    expect(sessions.summary(child.id).attention).not.toBe('error')
    expect(showsFailure(sessions.summary(child.id))).toBe(false)

    // Persisted index must also drop unseenError for both parent and child across restart.
    await file.flushWritten()
    const restarted = host()
    await restarted.sessions.load()
    expect(restarted.sessions.summary(id).attention).not.toBe('error')
    expect(showsFailure(restarted.sessions.summary(id))).toBe(false)
    expect(restarted.sessions.summary(child.id).attention).not.toBe('error')
    expect(showsFailure(restarted.sessions.summary(child.id))).toBe(false)
  })

  it('does not persist unseenError for private bot_work sessions after release', async () => {
    const h = host()
    await h.sessions.load()

    const { sessionId: privateId } = await h.sessions.createBotWorkSession({
      projectPath: '/repo',
      agentId: 'antigravity',
      model: null,
      prompt: 'run private task',
      title: 'Private task',
      level: 'read',
      bot: {
        botId: 'bot-1',
        role: 'work',
        botName: 'Dev',
        botHandle: 'dev',
        visibility: 'bot_private',
      },
    })
    await h.settleNextPrompt(new Error('Private task failed'))
    await vi.waitFor(() => expect(h.sessions.summary(privateId).status).not.toBe('running'))
    expect(h.sessions.summary(privateId).attention).toBe('error')

    await h.sessions.close(privateId)
    expect(h.sessions.summary(privateId).attention).not.toBe('error')
    expect(showsFailure(h.sessions.summary(privateId))).toBe(false)
  })

  it('keeps unseenError for project-visible bot_work sessions and follows visibility toggles', async () => {
    const h = host()
    await h.sessions.load()

    const { sessionId: projectId } = await h.sessions.createBotWorkSession({
      projectPath: '/repo',
      agentId: 'antigravity',
      model: null,
      prompt: 'run project task',
      title: 'Project task',
      level: 'read',
      bot: {
        botId: 'bot-1',
        role: 'work',
        botName: 'Dev',
        botHandle: 'dev',
        visibility: 'project',
      },
    })
    await h.settleNextPrompt(new Error('Project task failed'))
    await vi.waitFor(() => expect(h.sessions.summary(projectId).status).not.toBe('running'))
    expect(h.sessions.summary(projectId).attention).toBe('error')

    await h.sessions.close(projectId)
    expect(h.sessions.summary(projectId).attention).toBe('error')
    expect(showsFailure(h.sessions.summary(projectId))).toBe(true)

    h.sessions.setBotWorkVisibility(projectId, 'bot_private')
    expect(h.sessions.summary(projectId).attention).not.toBe('error')
    expect(showsFailure(h.sessions.summary(projectId))).toBe(false)

    // Switching back to project must not resurrect a hidden stale error mark.
    h.sessions.setBotWorkVisibility(projectId, 'project')
    expect(h.sessions.summary(projectId).attention).not.toBe('error')
    expect(showsFailure(h.sessions.summary(projectId))).toBe(false)

    // A private bot_work promoted to project while live-failed keeps error on release, then clears on private.
    const { sessionId: promotedId } = await h.sessions.createBotWorkSession({
      projectPath: '/repo',
      agentId: 'antigravity',
      model: null,
      prompt: 'run promoted task',
      title: 'Promoted task',
      level: 'read',
      bot: {
        botId: 'bot-1',
        role: 'work',
        botName: 'Dev',
        botHandle: 'dev',
        visibility: 'bot_private',
      },
    })
    await h.settleNextPrompt(new Error('Promoted task failed'))
    await vi.waitFor(() => expect(h.sessions.summary(promotedId).status).not.toBe('running'))
    h.sessions.setBotWorkVisibility(promotedId, 'project')
    await h.sessions.close(promotedId)
    expect(h.sessions.summary(promotedId).attention).toBe('error')
    h.sessions.setBotWorkVisibility(promotedId, 'bot_private')
    expect(h.sessions.summary(promotedId).attention).not.toBe('error')
  })

  it('does not persist unseenError for subagents after parent release', async () => {
    const h = host()
    await h.sessions.load()

    const parent = await h.sessions.create({ agentId: 'antigravity', projectPath: '/repo' }, WINDOW)
    await h.sessions.open(parent.id)
    h.sessions.show([parent.id], WINDOW, true, [parent.id])
    const parentAcp = h.sessions.summary(parent.id).acpSessionId
    if (!parentAcp) throw new Error('expected parent acpSessionId')
    h.emitSubagent(parentAcp, 'sub-err-1', { kind: 'running' })
    const sub = h.sessions.list().find((s) => s.origin === 'subagent' && s.parentId === parent.id)
    if (!sub) throw new Error('expected subagent session')
    h.emitSubagent(parentAcp, 'sub-err-1', {
      kind: 'idle',
      stopReason: 'end_turn',
      error: 'Tool failed',
      tokens: null,
    })
    expect(h.sessions.summary(sub.id).status).toBe('failed')
    expect(h.sessions.summary(sub.id).attention).toBe('error')

    await h.sessions.close(parent.id)
    expect(h.sessions.summary(sub.id).attention).not.toBe('error')
    expect(showsFailure(h.sessions.summary(sub.id))).toBe(false)
  })
})
