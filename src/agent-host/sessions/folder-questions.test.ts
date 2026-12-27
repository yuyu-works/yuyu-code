// A card about a folder that nobody answered (#10180): who shows it, that it outlives its session's
// time in memory and the app, and that nothing but the user's own answer trusts the folder.

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessOf, type AgentId, type ProjectMcpEntry } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { SessionOptions, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import { codexProjectMcpPaths, harnessProjectMcpPaths } from '../marketplace/mcp-config-paths'
import { readConfiguredMcpNames, readOwnMcpServers } from '../marketplace/mcp-discovery'
import { ProjectHooksAnswers } from '../project-hooks'
import { ProjectMcpAnswers } from '../project-mcp'
import {
  folderServers,
  folderSettings,
  projectRoots,
  type FolderDeclared,
  type FolderServer,
} from '../project-settings'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { projectHooksFile, projectMcpFile, returnedFile, sessionsFile } from '../storage'
import { inThreadWorker } from '../testing/thread-worker'
import { ThreadStore } from '../threads/store'
import type { SessionEvents, SessionManagerDeps } from './deps'
import { parseFolderQuestionsFile } from './folder-questions'

let dir = ''
/** Declares nothing; the sessions that start others work here. */
let home = ''
let repo = ''
let digest = 'd-1'
/** Whether the repository asks for the harness's trust in it, declaring nothing itself. */
let asksTrust = false
/** The agent of the sessions `start` makes. */
let agent: AgentId = 'codex'
/** The servers the repository's own files declare. */
let servers: FolderServer[] = []
/** Optional per-harness server digest selector; defaults to matching servers by file path. */
let ownDigestsFor:
  ((harness: ReturnType<typeof harnessOf>, list: FolderServer[]) => string[]) | null = null
/** Whether the repository's own files cannot be read now. */
let unreadable = false
let acpIds = 0
let replies = 0
const stops: (() => Promise<void>)[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-folder-questions-'))
  repo = path.join(dir, 'repo')
  home = path.join(dir, 'home')
  await mkdir(repo)
  await mkdir(home)
  digest = 'd-1'
  asksTrust = false
  agent = 'codex'
  servers = []
  ownDigestsFor = null
  unreadable = false
  acpIds = 0
})

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await rm(dir, { recursive: true, force: true })
})

/** The app on the test's data folder; `stop` ends it as a quit does. */
async function launch(options: { folderDeclared?: SessionManagerDeps['folderDeclared'] } = {}) {
  /** Every summary and removal; a summary with the windows it went to, undefined for all. */
  const told: {
    kind: 'summary' | 'removed'
    id: string
    ports?: readonly string[]
    prepared?: boolean
  }[] = []
  const targets = new Map<string, SessionTarget>()
  /** Whether each start in the repository was told that the folder is trusted. */
  const trusted: boolean[] = []
  /** What the windows hear of the folder's answers. */
  const consents: unknown[] = []
  const started = (cwd: string, options: SessionOptions) => {
    if (cwd === repo) trusted.push(options.projectTrusted === true)
  }
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (id: string, target: SessionTarget) => targets.set(id, target),
    unregister: (id: string) => targets.delete(id),
    newSession: async (cwd: string, options: SessionOptions) => {
      started(cwd, options)
      return { sessionId: `acp-${++acpIds}`, config: [], commands: [] }
    },
    resumeSession: async (_id: string, cwd: string, options: SessionOptions) => {
      started(cwd, options)
      return { config: [], commands: [] }
    },
    reopen: () => {},
    closeSession: async () => {},
    cancel: async () => {},
    prompt: async (id: string) => {
      const entry = {
        kind: 'agent' as const,
        id: `m:${++replies}`,
        markdown: 'Done.',
        attachments: [],
        streaming: false,
      }
      targets.get(id)?.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
      return { stopReason: 'end_turn', tokens: null, models: [] }
    },
  }
  const runtime = {
    agentId: 'codex',
    init: { capabilities: { resumeSession: true, closeSession: true }, agentInfo: null },
    connection,
  }
  const agents = {
    has: () => true,
    name: () => 'Codex',
    isDisabled: () => false,
    assertEnabled: () => {},
    signedIn: () => {},
    status: () => ({ state: 'ready', capabilities: runtime.init.capabilities, limits: [] }),
    runtime: () => runtime,
    ensureReady: async () => runtime,
    whileOpening: (_id: string, start: Promise<unknown>) => start,
    runningConfig: () => null,
    environmentConfig: () => null,
    sessionsChanged: () => {},
    sessionActivityChanged: () => {},
    restoreConfig: (_id: string, config: unknown) => config,
    context: () => false,
    contextEstimates: () => false,
    usesRouter: () => false,
    onExit: () => () => {},
    onSignedIn: () => () => {},
    onAccountChanged: () => () => {},
  } as unknown as AgentManager
  const log = () => {}
  const projectHooks = new ProjectHooksAnswers(projectHooksFile(dir, log))
  const projectMcp = new ProjectMcpAnswers(projectMcpFile(dir, log))
  const threads = new ThreadStore({
    file: path.join(dir, 'threads.db'),
    createWorker: (data) => inThreadWorker(data),
    log,
  })
  const listed = [home, repo].map((folder) => ({
    path: folder,
    name: path.basename(folder),
    addedAt: 1,
    lastOpenedAt: 1,
  }))
  const sessions = new SessionManager({
    platform: 'darwin',
    agents,
    projects: {
      list: () => listed,
      find: (folder: string) => listed.find((item) => item.path === folder),
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, log),
    returned: returnedFile(dir, log),
    portOpen: () => false,
    threads,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy(
      {
        summary: ({ id }, ports) => told.push({ kind: 'summary', id, ports }),
        removed: (id, _rev, prepared) => told.push({ kind: 'removed', id, prepared }),
      } as Partial<SessionEvents> as SessionEvents,
      { get: (own, name) => Reflect.get(own, name) ?? (() => {}) },
    ),
    settings: () =>
      ({
        startModes: {},
        startedSessions: { working: null, reports: null, unarchived: null },
      }) as never,
    projectHooks,
    projectMcp,
    onProjectConfigConsentsChanged: (change) => consents.push(change),
    folderDeclared:
      options.folderDeclared ??
      (async (cwd, agentId): Promise<FolderDeclared> => {
        if (unreadable) throw new Error('no such folder')
        return {
          servers: cwd === repo ? servers : [],
          settings:
            cwd === repo
              ? {
                  harness: harnessOf(agentId),
                  digest,
                  ...(asksTrust
                    ? { items: [], files: [], folderTrust: true }
                    : {
                        items: [{ kind: 'setting', target: 'AGENTS.md' }],
                        files: ['AGENTS.md'],
                        instructionsOnly: true,
                      }),
                }
              : null,
          harnessServers: (() => {
            const digests = ownDigestsFor
              ? ownDigestsFor(harnessOf(agentId), servers)
              : servers.map((server) => server.digest)
            const own = new Set(digests)
            return servers.filter((server) => own.has(server.digest)).map(({ name }) => name)
          })(),
          harnessDigests: ownDigestsFor
            ? ownDigestsFor(harnessOf(agentId), servers)
            : servers.map((server) => server.digest),
          turnsOff: false,
        }
      }),
  })
  await sessions.load()
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    sessions.shutdown()
    await sessions.flush()
    await threads.close()
  }
  stops.push(stop)

  /** A session with one finished turn, started by the agent of `startedBy` when given. */
  const start = async (startedBy?: string, projectPath = repo): Promise<string> => {
    const { id } = await sessions.create({
      agentId: agent,
      projectPath,
      ...(startedBy ? { startedBy } : {}),
    })
    await sessions.prompt(id, [{ type: 'text', text: 'Go' }])
    await expect.poll(() => sessions.summary(id).status).toBe('ready')
    return id
  }
  const cards = async (id: string): Promise<ProjectMcpEntry[]> =>
    (await sessions.open(id)).entries.filter((entry) => entry.kind === 'project_mcp')
  const asks = (...ids: string[]): boolean[] =>
    ids.map((id) => sessions.summary(id).folderAsk !== undefined)
  const exit = () => agents.hooks?.agentExited('codex', { code: 1, signal: null })
  return {
    sessions,
    told,
    projectHooks,
    projectMcp,
    trusted,
    consents,
    stop,
    start,
    cards,
    asks,
    exit,
  }
}

async function withStarter() {
  const app = await launch()
  return { ...app, starter: await app.start(undefined, home) }
}

describe('a prepared session whose folder has a card nobody answered', () => {
  const prepare = (app: Awaited<ReturnType<typeof launch>>, replace = false) =>
    app.sessions.prepare({ agentId: 'codex', projectPath: repo, replace }, 'win-1')

  it('is listed for no client when it is discarded, and every client hears it went', async () => {
    const app = await launch()
    const { id } = await prepare(app)
    await app.sessions.discard(id)
    const all = app.told.filter((event) => event.id === id && event.ports === undefined)
    expect(all).toEqual([{ kind: 'removed', id, prepared: true }])
    expect(app.sessions.list()).toEqual([])
    await expect(app.sessions.open(id)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('is listed for no client when another one takes its place', async () => {
    const app = await launch()
    const first = await prepare(app)
    const second = await prepare(app, true)
    expect(second.id).not.toBe(first.id)
    await expect.poll(() => app.sessions.has(first.id)).toBe(false)
    const all = app.told.filter((event) => event.ports === undefined)
    expect(all).toEqual([{ kind: 'removed', id: first.id, prepared: true }])
    expect(app.sessions.list()).toEqual([])
  })
})

describe('a card about a folder that waits for an answer', () => {
  it('shows on its session and on those above it, and holds nothing up', async () => {
    const { sessions, starter, start, cards, asks } = await withStarter()
    expect(asks(starter)).toEqual([false])
    const middle = await start(starter, home)
    const child = await start(middle)

    expect(await cards(child)).toMatchObject([{ decision: null, instructions: true }])
    expect(asks(child, middle, starter)).toEqual([true, true, true])
    expect(sessions.summary(child)).toMatchObject({ status: 'ready', permissionCount: 0 })
    sessions.markUnread(child, false)
    expect(sessions.summary(child)).toMatchObject({ attention: 'permission', permissionCount: 0 })
    expect((await sessions.requests(child)).entries).toMatchObject([{ kind: 'project_mcp' }])
    expect([child, middle, starter].map((id) => sessions.summary(id).folderAsk)).toEqual([
      'here',
      'below',
      'below',
    ])
  })

  it('waits on when the session is stopped or its agent exits', async () => {
    const { sessions, projectHooks, starter, start, cards, asks, exit } = await withStarter()
    const child = await start(starter)
    await sessions.cancel(child)
    expect(asks(child, starter)).toEqual([true, true])
    exit()
    await expect.poll(() => sessions.summary(child).status).toBe('closed')
    expect(asks(child, starter)).toEqual([true, true])
    expect((await sessions.requests(child)).entries).toMatchObject([{ kind: 'project_mcp' }])
    expect(await cards(child)).toMatchObject([{ decision: null }])
    expect(projectHooks.snapshot()).toEqual({})
  })

  it('is answered after its session left memory, for the next session of the folder', async () => {
    const { sessions, projectHooks, starter, start, cards, asks, trusted } = await withStarter()
    const child = await start(starter)
    await sessions.close(child)
    expect(sessions.summary(child).status).toBe('closed')
    expect(asks(child, starter)).toEqual([true, true])
    expect((await sessions.requests(child)).entries).toMatchObject([{ kind: 'project_mcp' }])
    const [card] = await cards(child)
    expect(card).toMatchObject({ decision: null })
    expect(projectHooks.snapshot()).toEqual({})

    await sessions.answerProjectMcp(child, card!.id, 'use')
    expect(asks(child, starter)).toEqual([false, false])
    expect(await cards(child)).toMatchObject([{ id: card!.id, decision: 'use' }])
    await expect(sessions.answerProjectMcp(child, card!.id, 'skip')).rejects.toThrow()

    const next = await start()
    expect(await cards(next)).toEqual([])
    expect(trusted).toEqual([false, true])
  })

  it('waits on after a restart, with the folder still untrusted', async () => {
    const before = await withStarter()
    const child = await before.start(before.starter)
    await before.stop()

    const { sessions, projectHooks, cards, asks, start, trusted } = await launch()
    expect(asks(child, before.starter)).toEqual([true, true])
    expect(projectHooks.snapshot()).toEqual({})
    const [card] = await cards(child)
    expect(card).toMatchObject({ decision: null })
    // Using the session again starts its agent untrusted, with the same card.
    await sessions.prompt(child, [{ type: 'text', text: 'Again' }])
    await expect.poll(() => sessions.summary(child).status).toBe('ready')
    expect(trusted).toEqual([false])
    expect(await cards(child)).toMatchObject([{ id: card!.id, decision: null }])

    await sessions.answerProjectMcp(child, card!.id, 'skip')
    expect(asks(child, before.starter)).toEqual([false, false])
    // No is an answer too: the folder stays untrusted and is not asked about again.
    const next = await start(before.starter)
    expect(await cards(next)).toEqual([])
    expect(asks(next, before.starter)).toEqual([false, false])
    expect(trusted.includes(true)).toBe(false)
  })

  it('no longer waits after a restart in an import that was never used', async () => {
    const before = await launch()
    const { id } = await before.sessions.create({ agentId: 'codex', projectPath: repo })
    await before.sessions.prompt(id, [{ type: 'text', text: 'Go' }])
    expect(before.sessions.summary(id).folderAsk).toBe('here')
    await before.stop()
    const file = path.join(dir, 'state', 'sessions.json')
    const restart = async (change: (record: Record<string, unknown>) => void) => {
      const index = JSON.parse(await readFile(file, 'utf8'))
      change(index.sessions[0])
      await writeFile(file, JSON.stringify(index))
      const { sessions, stop } = await launch()
      const { folderAsk, attention, updatedAt } = sessions.summary(id)
      await stop()
      return { folderAsk, attention, updatedAt, kept: index.sessions[0].updatedAt }
    }
    const used = await restart((record) => (record.imported = true))
    expect(used.folderAsk).toBe('here')
    const unused = await restart((record) => {
      delete record.lastTurn
      delete record.turnOrigin
    })
    expect(unused.folderAsk).toBeUndefined()
    expect(unused.attention).not.toBe('permission')
    expect(unused.updatedAt).toBe(unused.kept)
  })

  it('asks once for the sessions started in a folder, and in each one the user opens', async () => {
    const { sessions, starter, start, cards, asks } = await withStarter()
    const first = await start(starter)
    const second = await start(starter)
    const third = await start(second)
    expect(await cards(second)).toEqual([])
    expect(await cards(third)).toEqual([])
    expect(asks(first, second, third, starter)).toEqual([true, false, false, true])

    const own = await start()
    const [card] = await cards(own)
    expect(card).toMatchObject({ decision: null })
    await sessions.close(first)
    await sessions.answerProjectMcp(own, card!.id, 'skip')
    expect(asks(first, own, starter)).toEqual([false, false, false])
    await expect.poll(() => cards(first)).toMatchObject([{ decision: 'skip' }])
  })

  it('asks again for content that changed since the card', async () => {
    const { sessions, starter, start, cards, trusted } = await withStarter()
    const child = await start(starter)
    await sessions.close(child)
    const [card] = await cards(child)
    digest = 'd-2'
    await sessions.answerProjectMcp(child, card!.id, 'use')
    const next = await start(starter)
    expect(await cards(next)).toMatchObject([{ decision: null }])
    expect(trusted.includes(true)).toBe(false)
  })

  it.each(['archive', 'delete'] as const)(
    'ends unanswered on %s, trusting nothing',
    async (how) => {
      const { sessions, projectHooks, starter, start, cards, asks, trusted } = await withStarter()
      const child = await start(starter)
      const [card] = await cards(child)
      await sessions[how](child)
      expect(asks(starter)).toEqual([false])
      await expect(sessions.answerProjectMcp(child, card!.id, 'use')).rejects.toThrow()
      expect(projectHooks.snapshot()).toEqual({})

      const next = await start(starter)
      expect(await cards(next)).toMatchObject([{ decision: null }])
      expect(asks(next, starter)).toEqual([true, true])
      expect(trusted.includes(true)).toBe(false)
    },
  )

  it('stays on the session once the one that started it is archived alone', async () => {
    const { sessions, starter, start, asks } = await withStarter()
    const child = await start(starter)
    await sessions.archive(starter, false)
    expect(asks(child, starter)).toEqual([true, false])
    expect(sessions.summary(starter).attention).not.toBe('permission')
  })
})

it('drops a stored question it cannot read whole', () => {
  const question = {
    entryId: 'e:1',
    folder: '/repo',
    cwd: '/repo',
    servers: [],
    settings: { harness: 'codex', digest: 'd-1' },
  }
  expect(
    parseFolderQuestionsFile({
      sessions: {
        kept: question,
        nothingAsked: { ...question, settings: null },
        noDigest: { ...question, settings: { harness: 'codex' } },
        badServer: { ...question, servers: [{ name: 'a' }] },
        noFolder: { ...question, folder: '' },
      },
    }),
  ).toEqual({ version: 1, sessions: { kept: question } })
})

describe("the harness's trust in a folder that declares nothing", () => {
  beforeEach(() => {
    asksTrust = true
  })

  it('waits for the user in every mode, untrusted until then', async () => {
    const { sessions, projectHooks, start, cards, trusted } = await launch()
    vi.spyOn(sessions, 'gate').mockReturnValue('allow')
    const id = await start()
    expect(await cards(id)).toMatchObject([
      { decision: null, folderTrust: true, servers: [], items: [], files: [] },
    ])
    expect(projectHooks.snapshot()).toEqual({})
    expect(trusted).toEqual([false])
  })

  it('holds once given, until the folder changes or it is taken back', async () => {
    const { sessions, start, cards, trusted } = await launch()
    const first = await start()
    const [card] = await cards(first)
    // A client that does not know the card may offer to use all, later ones too.
    await sessions.answerProjectMcp(first, card!.id, 'all', undefined, ['folderTrust'])
    expect(await cards(first)).toMatchObject([{ decision: 'use' }])
    expect(await cards(await start())).toEqual([])
    expect(trusted.at(-1)).toBe(true)

    digest = 'd-2'
    const changed = await start()
    const [again] = await cards(changed)
    expect(again).toMatchObject({ decision: null, folderTrust: true })
    expect(trusted.at(-1)).toBe(false)
    await sessions.answerProjectMcp(changed, again!.id, 'use', undefined, ['folderTrust'])

    const [row] = sessions.listProjectConfigConsents([])
    sessions.resetProjectConfigFolder(row!.folder)
    expect(await cards(await start())).toMatchObject([{ decision: null }])
    expect(trusted.at(-1)).toBe(false)
  })

  it('stays out after a no, which the session says and the user can take back', async () => {
    const { sessions, start, cards, trusted } = await launch()
    const id = await start()
    const [card] = await cards(id)
    await sessions.answerProjectMcp(id, card!.id, 'skip')
    await expect
      .poll(async () => (await sessions.snapshot(id)).session.projectConfigSkipped)
      .toMatchObject({ folderTrust: true })
    expect(await cards(await start())).toEqual([])
    expect(trusted.includes(true)).toBe(false)
    await sessions.allowSessionProjectConfig(id)
    await start()
    expect(trusted.at(-1)).toBe(true)
  })

  it('refuses trusting a folderTrust card unless shown declares folderTrust, while skip needs no shown', async () => {
    const { sessions, projectHooks, start, cards, trusted } = await launch()
    const id = await start()
    const [card] = await cards(id)
    expect(card).toMatchObject({ decision: null, folderTrust: true })

    await expect(sessions.answerProjectMcp(id, card!.id, 'use')).rejects.toMatchObject({
      code: 'restricted',
    })
    await expect(sessions.answerProjectMcp(id, card!.id, 'all')).rejects.toMatchObject({
      code: 'restricted',
    })
    expect(await cards(id)).toMatchObject([{ id: card!.id, decision: null }])
    expect(projectHooks.snapshot()).toEqual({})
    expect(trusted.includes(true)).toBe(false)

    await sessions.answerProjectMcp(id, card!.id, 'use', undefined, ['folderTrust'])
    expect(await cards(id)).toMatchObject([{ id: card!.id, decision: 'use' }])
    expect(await cards(await start())).toEqual([])
    expect(trusted.at(-1)).toBe(true)
  })
})

describe("a session's own way back to the folder", () => {
  const server = (
    name: string,
    files: string[] = ['.kiro/settings/mcp.json'],
    over: Partial<Pick<FolderServer, 'digest' | 'namesDigest'>> = {},
  ): FolderServer => ({
    name,
    target: `run-${name}`,
    digest: over.digest ?? `${name}-1`,
    namesDigest: over.namesDigest ?? `${name}-names`,
    spec: { type: 'stdio', command: `run-${name}`, args: [], env: [] },
    secrets: {},
    files,
  })

  const byFile = (harness: ReturnType<typeof harnessOf>, list: FolderServer[]): string[] => {
    const ownFile = harness === 'kiro' ? '.kiro/settings/mcp.json' : '.mcp.json'
    return list.filter((item) => item.files.includes(ownFile)).map((item) => item.digest)
  }

  /** A session of the agent whose card about the folder got a no. */
  const refused = async (app: Awaited<ReturnType<typeof launch>>, of: AgentId) => {
    agent = of
    const id = await app.start()
    const [card] = await app.cards(id)
    await app.sessions.answerProjectMcp(id, card!.id, 'skip')
    return id
  }

  beforeEach(() => {
    asksTrust = true
  })

  it("names only Kiro's skipped servers in a trusted folder", async () => {
    agent = 'kiro'
    const own = server('doc\u200bs')
    const other = server('mail', ['.mcp.json'])
    servers = [own, other]
    ownDigestsFor = byFile
    const { sessions, projectHooks, projectMcp, start, trusted } = await launch()
    const folder = await realpath(repo)
    projectHooks.answer(folder, digest, 'use', 'kiro')
    projectMcp.answer(folder, servers, 'skip')
    const id = await start()
    const skipped = async () => (await sessions.snapshot(id)).session.projectConfigSkipped
    expect(trusted.at(-1)).toBe(false)
    expect(await skipped()).toMatchObject({ mcpCount: 2, kiroSkippedServers: [own.name] })
    expect(projectMcp.allowed(folder, own)).toBe(false)
    projectMcp.answer(folder, [own], 'use')
    const next = await start()
    expect(trusted.at(-1)).toBe(true)
    const remaining = (await sessions.snapshot(next)).session.projectConfigSkipped
    expect(remaining?.mcpCount).toBe(1)
    expect(remaining?.kiroSkippedServers).toBeUndefined()
  })

  it('trusts it for its agent alone, also when the sessions of others reconnect', async () => {
    const app = await launch()
    const { sessions, projectHooks, trusted, consents, start } = app
    const skipped = async (id: string) =>
      (await sessions.snapshot(id)).session.projectConfigSkipped ?? null
    const codex = await refused(app, 'codex')
    const kiro = await refused(app, 'kiro')
    const folder = await realpath(repo)
    projectHooks.answer(folder, 'hooks-1', 'skip', 'claude-code')

    await sessions.allowSessionProjectConfig(kiro)
    expect(projectHooks.snapshot()[folder]).toEqual({
      kiro: { decision: 'use', digest },
      codex: { decision: 'skip', digest },
      'claude-code': { decision: 'skip', digest: 'hooks-1' },
    })
    expect(consents.at(-1)).toEqual({ folder, action: 'allow', harness: 'kiro' })
    await expect.poll(() => skipped(kiro)).toBeNull()
    expect(await skipped(codex)).toMatchObject({ folderTrust: true })

    const before = trusted.length
    await sessions.prompt(codex, [{ type: 'text', text: 'Again' }])
    await expect.poll(() => sessions.summary(codex).status).toBe('ready')
    expect(trusted.slice(before)).toEqual([false])
    await start()
    expect(trusted.at(-1)).toBe(true)
  })

  it("lets only this agent's own declared servers start and keeps another agent's skipped .mcp.json servers skipped", async () => {
    const claudeA = server('claude-a', ['.mcp.json'])
    const claudeB = server('claude-b', ['.mcp.json'])
    const kiroOwn = server('kiro-own', ['.kiro/settings/mcp.json'])
    servers = [claudeA, claudeB, kiroOwn]
    ownDigestsFor = byFile
    const app = await launch()
    const { sessions, projectMcp, trusted, start, cards } = app
    const folder = await realpath(repo)

    // Refused in Claude Code first, then refused in Kiro as well.
    await refused(app, 'claude-code')
    const kiro = await refused(app, 'kiro')
    expect(projectMcp.allowed(folder, claudeA)).toBe(false)
    expect(projectMcp.allowed(folder, claudeB)).toBe(false)
    expect(projectMcp.allowed(folder, kiroOwn)).toBe(false)

    await sessions.allowSessionProjectConfig(kiro)
    expect(projectMcp.allowed(folder, kiroOwn)).toBe(true)
    expect(projectMcp.allowed(folder, claudeA)).toBe(false)
    expect(projectMcp.allowed(folder, claudeB)).toBe(false)

    // Kiro trusts the folder without asking again while Claude Code's servers stay skipped.
    agent = 'kiro'
    const nextKiro = await start()
    expect(trusted.at(-1)).toBe(true)
    expect(await cards(nextKiro)).toEqual([])
  })

  it('allows a server declared by both agents while keeping one declared only by the other agent skipped', async () => {
    const shared = server('shared', ['.mcp.json', '.kiro/settings/mcp.json'])
    const claudeOnly = server('claude-only', ['.mcp.json'])
    servers = [shared, claudeOnly]
    ownDigestsFor = byFile
    const app = await launch()
    const { sessions, projectMcp } = app
    const folder = await realpath(repo)

    await refused(app, 'claude-code')
    const kiro = await refused(app, 'kiro')

    await sessions.allowSessionProjectConfig(kiro)
    expect(projectMcp.allowed(folder, shared)).toBe(true)
    expect(projectMcp.allowed(folder, claudeOnly)).toBe(false)
  })

  it('takes back a no an older version kept for own servers, and keeps another agent’s skipped even on a shared name', async () => {
    const docs = server('docs', ['.kiro/settings/mcp.json'])
    const web = server('web', ['.kiro/settings/mcp.json'])
    const kiroDb = server('db', ['.kiro/settings/mcp.json'], {
      digest: 'kiro-db-1',
      namesDigest: 'kiro-db-names',
    })
    const mail = server('mail', ['.mcp.json'])
    const chat = server('chat', ['.mcp.json'])
    const claudeDb = server('db', ['.mcp.json'], {
      digest: 'claude-db-1',
      namesDigest: 'claude-db-names',
    })
    servers = [docs, web, kiroDb, mail, chat, claudeDb]
    ownDigestsFor = byFile
    const folder = await realpath(repo)
    const kept = projectMcpFile(dir, () => {})
    kept.save({
      version: 3,
      folders: {
        [folder]: {
          servers: {},
          earlier: { 'docs-names': false, 'mail-names': false },
          named: { use: [], skip: ['web', 'chat', 'db'] },
        },
      },
    })
    await kept.flush()
    const app = await launch()
    const { sessions, projectHooks, projectMcp } = app
    agent = 'kiro'
    const { id: kiro } = await sessions.create({ agentId: 'kiro', projectPath: repo })
    projectHooks.answer(folder, digest, 'skip', 'kiro')

    await sessions.allowSessionProjectConfig(kiro)
    expect(projectMcp.allowed(folder, docs)).toBe(true)
    expect(projectMcp.allowed(folder, web)).toBe(true)
    expect(projectMcp.allowed(folder, kiroDb)).toBe(true)
    expect(projectMcp.allowed(folder, mail)).toBe(false)
    expect(projectMcp.allowed(folder, chat)).toBe(false)
    expect(projectMcp.allowed(folder, claudeDb)).toBe(false)
  })

  it('leaves stored server skips untouched while the files cannot be read', async () => {
    const claudeA = server('claude-a', ['.mcp.json'])
    const docs = server('docs', ['.kiro/settings/mcp.json'])
    servers = [claudeA, docs]
    ownDigestsFor = byFile
    const app = await launch()
    const { sessions, projectHooks, projectMcp } = app
    const kiro = await refused(app, 'kiro')
    const folder = await realpath(repo)
    projectHooks.answer(folder, 'hooks-1', 'skip', 'claude-code')

    unreadable = true
    await sessions.allowSessionProjectConfig(kiro)
    expect(projectMcp.allowed(folder, claudeA)).toBe(false)
    expect(projectMcp.allowed(folder, docs)).toBe(false)
    expect(projectHooks.snapshot()[folder]).toEqual({
      kiro: { decision: 'use', digest },
      'claude-code': { decision: 'skip', digest: 'hooks-1' },
    })
  })
})

describe('banner allow & reload with real project files', () => {
  const realFolderDeclared: NonNullable<SessionManagerDeps['folderDeclared']> = async (
    cwd,
    agentId,
  ) => {
    const platform = 'darwin'
    const harness = harnessOf(agentId)
    const ownFiles =
      harness === 'codex'
        ? codexProjectMcpPaths(await projectRoots(cwd, platform), platform)
        : harnessProjectMcpPaths(harness, cwd, platform)
    const [declaredServers, settings, ownNames] = await Promise.all([
      folderServers(cwd, platform),
      folderSettings(harness, cwd, platform, home),
      harness === 'codex'
        ? readConfiguredMcpNames(ownFiles)
        : readOwnMcpServers(ownFiles).then((own) => own.map((server) => server.name)),
    ])
    const relative = new Set(
      ownFiles.map((file) => path.relative(cwd, file.path) || path.basename(file.path)),
    )
    return {
      servers: declaredServers,
      settings,
      harnessServers: ownNames,
      harnessDigests: declaredServers
        .filter((server) => server.files.some((file) => relative.has(file)))
        .map((server) => server.digest),
      turnsOff: !['opencode', 'kilo', 'kiro', 'deveco'].includes(harness),
    }
  }

  const writeMcpFile = async (relativePath: string, name: string, command: string) => {
    const full = path.join(repo, relativePath)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(
      full,
      JSON.stringify({ mcpServers: { [name]: { command, args: [] } } }, null, 2),
      'utf8',
    )
  }

  beforeEach(async () => {
    await mkdir(path.join(repo, '.git'))
  })

  it.each([
    { of: 'codex' as const, file: '.mcp.json', name: 'shared-db' },
    { of: 'opencode' as const, file: '.mcp.json', name: 'shared-db' },
    { of: 'claude-code' as const, file: '.cursor/mcp.json', name: 'cursor-db' },
    { of: 'qwen' as const, file: '.qwen/settings.json', name: 'qwen-db' },
    { of: 'claude-code' as const, file: '.mcp.json', name: 'claude-db' },
  ])(
    'allows the skipped server declared in $file when clicking the banner in $of',
    async ({ of, file, name }) => {
      await writeMcpFile(file, name, `run-${name}`)
      const [declared] = await folderServers(repo, 'darwin')
      expect(declared?.name).toBe(name)

      const app = await launch({ folderDeclared: realFolderDeclared })
      const { sessions, projectMcp, start, cards } = app
      const folder = await realpath(repo)

      agent = of
      const id = await start()
      const [card] = await cards(id)
      expect(card).toBeDefined()
      await sessions.answerProjectMcp(id, card!.id, 'skip')
      expect(projectMcp.allowed(folder, declared!)).toBe(false)
      await expect
        .poll(async () => (await sessions.snapshot(id)).session.projectConfigSkipped)
        .toMatchObject({ files: [file], mcpCount: 1, settings: false })

      await sessions.allowSessionProjectConfig(id)
      expect(projectMcp.allowed(folder, declared!)).toBe(true)
      await expect
        .poll(async () => (await sessions.open(id)).session.projectConfigSkipped ?? null)
        .toBeNull()
    },
  )

  it('names a shared server by its Kiro alias on the folder trust card', async () => {
    await writeMcpFile('.mcp.json', 'sharedDocs', 'run-docs')
    await writeMcpFile('.kiro/settings/mcp.json', 'kiroDocs', 'run-docs')
    const { start, cards } = await launch({ folderDeclared: realFolderDeclared })
    agent = 'kiro'
    const [card] = await cards(await start())
    expect(card).toMatchObject({
      folderTrust: true,
      servers: [{ name: 'kiroDocs', target: 'run-docs' }],
      selfRun: ['kiroDocs'],
    })
  })

  it('trusts Kiro first without unlocking .mcp.json skips, then unlocks them on a second banner click', async () => {
    await writeMcpFile('.mcp.json', 'claude-only', 'run-claude-only')
    await writeMcpFile('.kiro/settings/mcp.json', 'kiro-own', 'run-kiro-own')
    const declared = await folderServers(repo, 'darwin')
    const claudeOnly = declared.find((server) => server.name === 'claude-only')
    const kiroOwn = declared.find((server) => server.name === 'kiro-own')
    expect(claudeOnly).toBeDefined()
    expect(kiroOwn).toBeDefined()

    const app = await launch({ folderDeclared: realFolderDeclared })
    const { sessions, projectMcp, trusted, start, cards } = app
    const folder = await realpath(repo)

    // Skip in Claude Code first, then skip Kiro's folder-trust card.
    agent = 'claude-code'
    const claude = await start()
    const [claudeCard] = await cards(claude)
    await sessions.answerProjectMcp(claude, claudeCard!.id, 'skip')

    agent = 'kiro'
    const kiro = await start()
    const [kiroCard] = await cards(kiro)
    expect(kiroCard).toMatchObject({ folderTrust: true })
    await sessions.answerProjectMcp(kiro, kiroCard!.id, 'skip')

    expect(projectMcp.allowed(folder, kiroOwn!)).toBe(false)
    expect(projectMcp.allowed(folder, claudeOnly!)).toBe(false)
    await expect
      .poll(async () => (await sessions.snapshot(kiro)).session.projectConfigSkipped)
      .toMatchObject({ folderTrust: true })

    // First click trusts Kiro and unlocks Kiro's own server while keeping .mcp.json skipped.
    await sessions.allowSessionProjectConfig(kiro)
    expect(projectMcp.allowed(folder, kiroOwn!)).toBe(true)
    expect(projectMcp.allowed(folder, claudeOnly!)).toBe(false)
    const afterTrust = (await sessions.open(kiro)).session.projectConfigSkipped
    expect(afterTrust).toMatchObject({ files: ['.mcp.json'], mcpCount: 1, settings: false })
    expect(afterTrust?.folderTrust).toBeFalsy()

    // Kiro now trusts the folder without asking again while still showing the MCP banner.
    agent = 'kiro'
    const nextKiro = await start()
    expect(trusted.at(-1)).toBe(true)
    expect(await cards(nextKiro)).toEqual([])
    await expect
      .poll(async () => (await sessions.snapshot(nextKiro)).session.projectConfigSkipped)
      .toMatchObject({ files: ['.mcp.json'], mcpCount: 1, settings: false })

    // Second click on the MCP banner unlocks the remaining skipped .mcp.json server.
    await sessions.allowSessionProjectConfig(kiro)
    expect(projectMcp.allowed(folder, claudeOnly!)).toBe(true)
    await expect
      .poll(async () => (await sessions.open(kiro)).session.projectConfigSkipped ?? null)
      .toBeNull()
  })

  it.each([
    { label: 'while the session is open', restart: false },
    { label: 'after restarting with the session closed', restart: true },
  ])(
    'keeps .mcp.json skips off when trusting Kiro after .kiro/settings/cli.json changed ($label)',
    async ({ restart }) => {
      await writeMcpFile('.mcp.json', 'claude-only', 'run-claude-only')
      await writeMcpFile('.kiro/settings/mcp.json', 'kiro-own', 'run-kiro-own')
      const cliFile = path.join(repo, '.kiro', 'settings', 'cli.json')
      await writeFile(cliFile, JSON.stringify({ theme: 'light' }), 'utf8')
      const declared = await folderServers(repo, 'darwin')
      const claudeOnly = declared.find((server) => server.name === 'claude-only')
      const kiroOwn = declared.find((server) => server.name === 'kiro-own')
      expect(claudeOnly).toBeDefined()
      expect(kiroOwn).toBeDefined()

      const app = await launch({ folderDeclared: realFolderDeclared })
      const folder = await realpath(repo)

      agent = 'claude-code'
      const claude = await app.start()
      const [claudeCard] = await app.cards(claude)
      await app.sessions.answerProjectMcp(claude, claudeCard!.id, 'skip')

      agent = 'kiro'
      const kiro = await app.start()
      const [kiroCard] = await app.cards(kiro)
      expect(kiroCard).toMatchObject({ folderTrust: true })
      await app.sessions.answerProjectMcp(kiro, kiroCard!.id, 'skip')

      // Editing Kiro's settings changes the folderTrust digest before the user clicks trust.
      await writeFile(cliFile, JSON.stringify({ theme: 'dark' }), 'utf8')

      let target = app
      if (restart) {
        await app.stop()
        target = await launch({ folderDeclared: realFolderDeclared })
      }

      await target.sessions.allowSessionProjectConfig(kiro)
      expect(target.projectMcp.allowed(folder, kiroOwn!)).toBe(true)
      expect(target.projectMcp.allowed(folder, claudeOnly!)).toBe(false)
    },
  )
})
