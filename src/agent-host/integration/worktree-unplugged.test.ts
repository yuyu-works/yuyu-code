// Sessions whose worktrees are on a drive that is away for a while (#1323): starting the host and
// sending a message with it away change nothing on disk or in git, and the next message with the
// drive back goes on in the same folder. Runs real git, worktrees and sessions together.

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Platform } from '@shared/platform'
import type { AgentId } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentConnection } from '../connection'
import { Diagnostics } from '../diagnostics'
import { createExec } from '../git/exec'
import { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import { projectsFile, returnedFile, sessionsFile, type SessionRecord } from '../storage'
import { createWorktreeGit } from '../worktrees/git'
import { WorktreeManager } from '../worktrees/manager'

const PLATFORM = process.platform as Platform
const NOW = 1_750_000_000_000
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: 'pipe' }).trim()
}

describe('sessions with worktrees on a drive that is away (#1323)', { timeout: 60_000 }, () => {
  let dir: string
  let repo: string
  let drive: string
  let hosts: { stop(): Promise<void> }[]

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-drive-away-')))
    drive = path.join(dir, 'drive')
    repo = path.join(dir, 'app')
    hosts = []
    await mkdir(repo)
    await writeFile(path.join(repo, 'notes.txt'), 'committed\n')
    git(repo, 'init', '-b', 'trunk')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'first')
  })

  afterEach(async () => {
    for (const host of hosts) await host.stop()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  const unplug = (): Promise<void> => rename(drive, `${drive}.away`)
  const plug = (): Promise<void> => rename(`${drive}.away`, drive)
  const registered = (): string =>
    git(repo, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .slice(1)
      .map((line) => line.slice('worktree '.length))
      .sort()
      .join('\n')

  const service = (): WorktreeManager =>
    new WorktreeManager({
      git: createWorktreeGit({
        exec: createExec(() => GIT_ENV).exec,
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
      }),
      platform: PLATFORM,
      root: () => path.join(drive, 'worktrees'),
      settings: () => ({ branchTemplate: 'kettu/{slug}', copy: [], setup: null }) as never,
      env: async () => GIT_ENV,
      log: () => {},
    })

  /** Stores a session with a worktree of its own for each name, as an earlier run left them. */
  async function store(...names: string[]): Promise<Record<string, string>> {
    const worktrees = service()
    const folders: Record<string, string> = {}
    const sessions: SessionRecord[] = []
    for (const id of names) {
      const worktree = await worktrees.create(repo, { base: 'trunk', text: id })
      folders[id] = worktree.path
      sessions.push({
        id,
        agentId: 'codex',
        acpSessionId: `acp-${id}`,
        projectPath: repo,
        title: id,
        createdAt: NOW,
        updatedAt: NOW,
        lastViewedAt: NOW,
        parentId: null,
        origin: 'user',
        description: null,
        branch: worktree.branch,
        worktree,
      })
    }
    const file = path.join(dir, 'state', 'sessions.json')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ version: 1, sessions }))
    return folders
  }

  /** One run of the host; a second one on the same folder is a restart. */
  async function start() {
    const projects = new Projects({
      file: projectsFile(dir, () => {}),
      platform: PLATFORM,
      now: () => NOW,
    } as ConstructorParameters<typeof Projects>[0])
    await projects.load()
    await projects.add(repo)
    /** The folder each session's agent was given, in order. */
    const opened: string[] = []
    const connection: Partial<AgentConnection> = {
      isClosed: false,
      resumeSession: async (sessionId, cwd) => {
        opened.push(cwd)
        return { sessionId, config: [] }
      },
      newSession: async (cwd) => {
        opened.push(cwd)
        return { sessionId: `new-${opened.length}`, config: [] }
      },
      prompt: async () => ({ stopReason: 'end_turn', tokens: null, models: [] }),
      cancel: async () => {},
      register: () => {},
      unregister: () => {},
      reopen: () => {},
      closeSession: async () => {},
    }
    const runtime = {
      init: { capabilities: { resumeSession: true, closeSession: true } },
      connection,
    }
    const worktrees = service()
    const sessions = new SessionManager({
      platform: PLATFORM,
      agents: {
        has: (id: AgentId) => id === 'codex',
        name: () => 'Codex',
        isDisabled: () => false,
        assertEnabled: () => {},
        runningConfig: () => null,
        sessionsChanged: () => {},
        restoreConfig: (_id: string, value: unknown[]) => value,
        offersFullAccess: () => true,
        status: () => ({ capabilities: {}, signIn: 'signed-in' }),
        whileOpening: (_id: string, open: Promise<unknown>) => open,
        runtime: () => runtime,
        ensureReady: async () => runtime,
        authRequired: () => {},
        signedIn: () => {},
      } as unknown as AgentManager,
      projects,
      scratch: { contains: () => false } as unknown as ScratchFolders,
      worktrees,
      file: sessionsFile(dir, () => {}),
      returned: returnedFile(dir, () => {}),
      portOpen: () => true,
      threads: null,
      reportsDir: path.join(dir, 'reports'),
      diagnostics: new Diagnostics(),
      git: () => null,
      events: new Proxy({}, { get: () => () => {} }) as unknown as SessionEvents,
      settings: () => ({ startModes: {} }) as never,
    } as ConstructorParameters<typeof SessionManager>[0])
    await sessions.load()
    const recreated = vi.spyOn(worktrees, 'recreate')
    let stopped = false
    const host = {
      sessions,
      opened,
      recreated,
      say: (id: string) => sessions.queue(id, [{ type: 'text', text: 'go on' }], 'port'),
      ended: (id: string) =>
        vi.waitFor(() => expect(sessions.summary(id).lastTurn?.reason).toBe('end_turn'), 10_000),
      failed: (id: string) =>
        vi.waitFor(() => expect(sessions.summary(id).status).toBe('failed'), 10_000),
      stop: async () => {
        if (stopped) return
        stopped = true
        sessions.shutdown()
        await sessions.flush()
        await projects.flush()
        projects.dispose()
      },
    }
    hosts.push(host)
    return host
  }

  it('goes on in the same folders when only the start had the drive away', async () => {
    const folders = await store('one', 'two')
    for (const folder of Object.values(folders)) {
      await writeFile(path.join(folder, 'new.txt'), 'work\n')
      await writeFile(path.join(folder, 'notes.txt'), 'changed\n')
    }
    const before = registered()
    await unplug()
    const host = await start()
    await host.sessions.checkWorktrees()
    expect(registered()).toBe(before)
    // Nobody deleted them, so no session says so.
    for (const id of ['one', 'two']) {
      expect(host.sessions.summary(id).worktree?.state).toBe('ready')
    }

    await plug()
    for (const id of ['one', 'two']) {
      await host.say(id)
      await host.ended(id)
      expect(await readFile(path.join(folders[id]!, 'new.txt'), 'utf8')).toBe('work\n')
      expect(await readFile(path.join(folders[id]!, 'notes.txt'), 'utf8')).toBe('changed\n')
    }
    expect(host.opened).toEqual([folders.one, folders.two])
    expect(host.recreated).not.toHaveBeenCalled()
    expect(registered()).toBe(before)
  })

  it('says which folder is missing, makes none, and goes on once the drive is back', async () => {
    const folders = await store('one', 'two')
    for (const folder of Object.values(folders)) {
      await writeFile(path.join(folder, 'new.txt'), 'work\n')
    }
    const before = registered()
    const host = await start()
    await unplug()
    await host.say('one').catch(() => {})
    await host.failed('one')
    expect((await host.sessions.open('one')).session.error?.message).toContain(
      path.join(drive, 'worktrees'),
    )
    expect(host.opened).toEqual([])
    await expect(host.sessions.inspectWorktreeToRemove('two')).rejects.toThrow(
      path.join(drive, 'worktrees'),
    )
    expect(existsSync(drive)).toBe(false)
    expect(registered()).toBe(before)

    await plug()
    // The app offers to retry the session that failed; the other one never knew of it.
    await host.sessions.retry('one')
    for (const id of ['one', 'two']) {
      await host.say(id)
      await host.ended(id)
      expect(await readFile(path.join(folders[id]!, 'new.txt'), 'utf8')).toBe('work\n')
    }
    // Each in its own folder, and none in a new one or in the project itself.
    expect(new Set(host.opened)).toEqual(new Set([folders.one, folders.two]))
    expect(registered()).toBe(before)
  })

  it('links back what an older version unregistered, with one message', async () => {
    const folders = await store('one')
    await writeFile(path.join(folders.one!, 'new.txt'), 'work\n')
    await rm(path.join(folders.one!, 'notes.txt'))
    await unplug()
    git(repo, 'worktree', 'prune')
    await plug()
    const host = await start()
    await host.sessions.checkWorktrees()
    await host.say('one')
    await host.ended('one')
    expect(host.opened).toEqual([folders.one])
    expect(git(folders.one!, 'status', '--porcelain')).toBe('D notes.txt\n?? new.txt')
    expect(host.sessions.summary('one').worktree?.state).toBe('ready')
  })

  it('still unregisters a folder that was deleted, and makes it again', async () => {
    const folders = await store('one', 'two')
    await rm(folders.one!, { recursive: true })
    const host = await start()
    await host.sessions.checkWorktrees()
    expect(host.sessions.summary('one').worktree?.state).toBe('missing')
    expect(host.sessions.summary('two').worktree?.state).toBe('ready')
    expect(registered()).toBe(folders.two)
    await host.say('one')
    await host.ended('one')
    expect(await readFile(path.join(folders.one!, 'notes.txt'), 'utf8')).toBe('committed\n')
    expect(host.sessions.summary('one').worktree?.state).toBe('ready')
  })
})
