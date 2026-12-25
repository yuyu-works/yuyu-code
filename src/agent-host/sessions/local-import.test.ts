import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentManager } from '../agents'
import { Diagnostics } from '../diagnostics'
import { Projects } from '../projects'
import { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from './deps'
import { projectsFile, returnedFile, sessionsFile } from '../storage'
import { scanLocal, type LocalImport } from './local-import'

let root: string
let sessions: SessionManager
let projects: Projects
let store: ReturnType<typeof projectsFile>
const log = () => {}
const scan = { action: 'scan', id: 'job' } as const
const commit = { action: 'import', id: 'job' } as const
const progress = () => {}

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'local-import-')))
  store = projectsFile(root, log)
  projects = new Projects({ file: store, platform: process.platform })
  await projects.load()
  const scratch = new ScratchFolders(path.join(root, 'scratch'), process.platform)
  await scratch.ready()
  sessions = new SessionManager({
    platform: process.platform,
    agents: {
      ids: () => ['codex', 'claude-code'],
      has: () => true,
      assertEnabled: () => {},
      isDisabled: () => false,
      configFolder: (id: string) => path.join(root, id),
      runningConfig: () => null,
      sessionsChanged: () => {},
      status: () => ({ capabilities: null }),
      runtime: () => null,
    } as unknown as AgentManager,
    projects,
    scratch,
    file: sessionsFile(root, log),
    returned: returnedFile(root, log),
    portOpen: () => true,
    threads: null,
    reportsDir: path.join(root, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {} }) as never,
  })
  await sessions.load()
})

afterEach(async () => {
  sessions.shutdown()
  await sessions.flush()
  projects.dispose()
  await store.flush()
  await rm(root, { recursive: true, force: true })
})

async function transcript(file: string, ...rows: unknown[]) {
  const name = path.join(root, file)
  await mkdir(path.dirname(name), { recursive: true })
  await writeFile(name, rows.map((row) => JSON.stringify(row)).join('\n'))
  return name
}

function rollout(id: string, cwd?: string, source = 'cli') {
  return { type: 'session_meta', payload: { id, cwd, source } }
}

it('previews both sources without writing, preserves projects and only imports each original once', async () => {
  const repo = path.join(root, 'repo')
  const other = path.join(root, 'other')
  await mkdir(repo)
  await mkdir(other)
  await projects.add(repo)
  const old = 'codex/sessions/2020/01/01/'
  const cli = await transcript(old + 'rollout-cli.jsonl', rollout('cli', repo))
  await transcript(old + 'rollout-duplicate.jsonl', rollout('cli', repo))
  await transcript(old + 'rollout-desktop.jsonl', rollout('desktop', other, 'appServer'))
  await transcript('codex/session_index.jsonl', { id: 'desktop', thread_name: 'Desktop title' })
  const archived = await transcript(
    'codex/archived_sessions/rollout-old.jsonl',
    rollout('old', repo),
  )
  await transcript(old + 'rollout-child.jsonl', rollout('child', repo, 'subagent'))
  const claude = 'claude-code/projects/-repo/'
  await transcript(claude + 'a.jsonl', {
    type: 'user',
    sessionId: 'a',
    message: { content: 'A question' },
  })
  await transcript(claude + 'b.jsonl', {
    type: 'user',
    sessionId: 'b',
    cwd: path.join(root, 'gone'),
  })
  await transcript(claude + 'c.jsonl', { type: 'user', sessionId: 'c', isSidechain: true })
  await transcript(claude + 'd.jsonl', { type: 'user', sessionId: 'd', archived: true })
  await transcript(claude + 'broken.jsonl', { bad: true })
  const before = await Promise.all([cli, archived].map((file) => readFile(file, 'utf8')))
  const preview = await sessions.importLocal(scan, 'window', progress)
  expect(preview).toMatchObject({ codex: 2, claude: 2, imported: 0 })
  expect(preview?.failures).toEqual([expect.objectContaining({ name: 'broken.jsonl' })])
  expect(projects.list()).toHaveLength(1)
  expect(sessions.list()).toHaveLength(0)
  await expect(sessions.importLocal(commit, 'another', progress)).rejects.toThrow()
  const result = await sessions.importLocal(commit, 'window', progress)
  expect(result?.imported).toBe(4)
  expect(result?.failures).toEqual(preview?.failures)
  expect(projects.list()).toHaveLength(2)
  expect(sessions.list(repo)).toHaveLength(1)
  expect(sessions.list(other)[0]?.title).toBe('Desktop title')
  expect(sessions.list().filter((s) => s.scratch)).toHaveLength(2)
  const saved = await sessionsFile(root, log).load()
  expect(saved.sessions.map((s) => s.acpSessionId).sort()).toEqual(['a', 'b', 'cli', 'desktop'])
  expect(saved.sessions.every((s) => s.imported)).toBe(true)
  expect(await sessions.importLocal(scan, 'window', progress)).toMatchObject({
    codex: 0,
    claude: 0,
  })
  expect(await Promise.all([cli, archived].map((file) => readFile(file, 'utf8')))).toEqual(before)
})

it('rechecks a preview when a rollout is archived or another window imports it', async () => {
  const file = await transcript('codex/sessions/rollout-gone.jsonl', rollout('gone'))
  await transcript('codex/sessions/rollout-stays.jsonl', rollout('stays'))
  for (const port of ['one', 'two']) await sessions.importLocal(scan, port, progress)
  await rename(file, path.join(root, 'moved.jsonl'))
  expect(await sessions.importLocal(commit, 'one', progress)).toMatchObject({ imported: 1 })
  expect(await sessions.importLocal(commit, 'two', progress)).toMatchObject({ imported: 0 })
  expect(sessions.list()).toHaveLength(1)
})

it('cancels between durable batches and resumes without duplicates', async () => {
  const count = 1024
  const repo = path.join(root, 'project')
  await mkdir(repo)
  for (let i = 0; i < count; i++) {
    await transcript('codex/sessions/rollout-' + i + '.jsonl', rollout('item-' + i, repo))
  }
  const first = await sessions.importLocal(scan, 'w', (checked) => {
    if (checked > 0) void sessions.importLocal({ action: 'cancel', id: 'job' }, 'w', progress)
  })
  expect(first?.cancelled).toBe(true)
  expect(first?.codex).toBeLessThan(count)
  await expect(sessions.importLocal(commit, 'w', progress)).rejects.toThrow()
  expect(projects.list()).toHaveLength(0)
  await sessions.importLocal(scan, 'w', progress)
  const partial = await sessions.importLocal(commit, 'w', (done) => {
    if (done > 0) void sessions.importLocal({ action: 'cancel', id: 'job' }, 'w', progress)
  })
  expect(partial?.cancelled).toBe(true)
  expect(partial?.imported).toBeGreaterThan(0)
  expect(partial?.imported).toBeLessThan(count)
  expect((await sessionsFile(root, log).load()).sessions).toHaveLength(partial!.imported)
  expect((await sessions.importLocal(scan, 'w', progress))?.codex).toBe(count - partial!.imported)
  await sessions.importLocal(commit, 'w', progress)
  expect(sessions.list()).toHaveLength(count)
})

it('normalizes Windows folder URLs and preserves the original desktop ID', async () => {
  await transcript(
    'codex/sessions/rollout-win.jsonl',
    rollout('win', 'file:///D:/Work/My%20Project/', 'appServer'),
  )
  const job: LocalImport = {
    id: 'preview',
    ready: false,
    items: [],
    result: { codex: 0, claude: 0, imported: 0, skipped: 0, failures: [], cancelled: false },
  }
  const agents = {
    ids: () => [],
    has: () => false,
    configFolder: (id: string) => path.join(root, id),
  } as unknown as AgentManager
  await scanLocal(job, agents, 'win32', new Set(), progress)
  expect(job.items).toMatchObject([{ sessionId: 'win', cwd: 'D:\\Work\\My Project' }])
  expect(job.result.needsAgent).toBe(true)
})

it('keeps a session in the project owning its additional source folder', async () => {
  const repo = path.join(root, 'main')
  const extra = path.join(root, 'extra')
  await mkdir(repo)
  await mkdir(extra)
  await projects.add(repo)
  await projects.update(projects.matchPrimary(repo), { folders: [repo, extra] })
  await transcript('claude-code/projects/-extra/q.jsonl', {
    type: 'user',
    sessionId: 'q',
    cwd: extra,
    message: { content: 'A question' },
  })
  await sessions.importLocal(scan, 'window', progress)
  await sessions.importLocal(commit, 'window', progress)
  expect(projects.list()).toHaveLength(1)
  expect(sessions.list()).toMatchObject([
    { projectPath: extra, projectOwner: repo, title: 'A question' },
  ])
})

it('leaves locally archived sessions and their earlier agent IDs alone', async () => {
  const index = sessionsFile(root, log)
  index.save({
    version: 1,
    sessions: [
      {
        id: 'local',
        agentId: 'codex',
        acpSessionId: 'current',
        projectPath: root,
        title: 'Keep',
        createdAt: 1,
        updatedAt: 2,
        archivedAt: 3,
        lastViewedAt: 2,
        parentId: null,
        origin: 'user',
        description: null,
        branch: null,
        earlier: [{ agentId: 'claude-code', acpSessionId: 'earlier', endedAt: 'turn-1' }],
      },
    ],
  })
  await index.flush()
  await sessions.load()
  await transcript('codex/sessions/rollout-current.jsonl', rollout('current'))
  await transcript('claude-code/projects/-repo/earlier.jsonl', {
    type: 'user',
    sessionId: 'earlier',
  })
  expect(await sessions.importLocal(scan, 'window', progress)).toMatchObject({
    codex: 0,
    claude: 0,
    skipped: 2,
  })
  await sessions.importLocal(commit, 'window', progress)
  expect(sessions.list()).toMatchObject([{ id: 'local', archivedAt: 3 }])
  expect(sessions.list(undefined, { excludeArchived: true })).toHaveLength(0)
  expect((await index.load()).sessions).toMatchObject([
    { title: 'Keep', archivedAt: 3, projectPath: root },
  ])
})
