import { describe, expect, it, vi } from 'vitest'
import { grantLevelForTarget } from '@shared/bot-grants'
import type { Bot, BotHostTarget } from '@shared/bots'
import { Projects, type ProjectsDeps } from '../projects'
import type { CommitWrite, ProjectsFile } from '../storage'
import { BotTargets, type BotTargetsHost } from './bot-targets'
import type { BotManagerDeps } from './manager-deps'

const folder = { name: 'child', path: '/parent/child' }
const original: Bot['grants'] = [{ kind: 'folder', hostId: null, path: '/parent', level: 'read' }]
const covered: Bot['grants'] = [...original, { kind: 'computer', hostId: null, level: 'write' }]

function registration(grants = original) {
  const bot = { id: 'reader', grants: structuredClone(grants) } as Bot
  const bots = new Map([[bot.id, bot]])
  let saved = structuredClone(bot)
  const parent = { name: 'parent', path: '/parent', addedAt: 1, lastOpenedAt: 1 }
  let list: ProjectsFile = {
    version: 1,
    projects: grants.some((g) => g.kind === 'project') ? [parent] : [],
  }
  let pending = list
  const published: Bot['grants'][] = []
  const file = {
    load: async () => structuredClone(list),
    save: (snapshot: ProjectsFile) => {
      pending = structuredClone(snapshot)
    },
    flushWritten: vi.fn(async () => {
      list = pending
      return true
    }),
  }
  const pauseList = (when: 'next' | 'registration' = 'next') => {
    const started = Promise.withResolvers<void>()
    const write = Promise.withResolvers<boolean>()
    const flush = async (): Promise<boolean> => {
      const snapshot = pending
      if (when === 'registration' && !snapshot.projects.some((p) => p.path === folder.path)) {
        file.flushWritten.mockImplementationOnce(flush)
        list = snapshot
        return true
      }
      started.resolve()
      if (!(await write.promise)) return false
      list = snapshot
      return true
    }
    file.flushWritten.mockImplementationOnce(flush)
    return { started: started.promise, finish: write.resolve, fail: write.reject }
  }
  const openProjects = () => {
    const projects = new Projects({
      file: file as unknown as ProjectsDeps['file'],
      platform: 'linux',
      realpath: async (path) => path,
      isDirectory: async () => true,
    })
    vi.spyOn(projects as unknown as { scan(): Promise<void> }, 'scan').mockResolvedValue(undefined)
    return projects
  }
  let projects = openProjects()
  const addProject: BotManagerDeps['addProject'] = (path, beforeAdd) =>
    projects.add(path, { beforeAdd })
  const host: BotHostTarget = {
    hostId: null,
    name: 'Local',
    platform: 'linux',
    online: true,
    self: true,
    get projects() {
      return projects.list().map(({ path, name }) => ({ path, name }))
    },
    agents: [],
    load: null,
  }
  const targets = new BotTargets({
    bots,
    deps: {
      addProject,
      projects: () => projects.list(),
      platform: 'linux',
      hostName: () => host.name,
      log: () => {},
    },
    storage: {
      async saveBotConfig(next: Bot, _recent?: number, commit?: CommitWrite) {
        // All subsequent config writes fail, including any attempt to restore a grant.
        if (published.length) throw new Error('Config unavailable')
        const publish = async () => {
          saved = structuredClone(next)
          published.push(saved.grants)
        }
        await (commit ? commit(publish) : publish())
      },
    },
    writeBot: (_id: string, run: () => Promise<void>) => run(),
    now: () => 1,
    loaded: () => true,
    disposed: () => false,
    getTemporaryGrants: () => [],
    openChatSessions: () => [],
    emitBotChanged: async () => {},
  } as unknown as BotTargetsHost)
  vi.spyOn(targets, 'discoverAllTargets').mockResolvedValue([host])
  vi.spyOn(targets, 'checkFolder').mockResolvedValue({ ok: true, ...folder })
  vi.spyOn(targets, 'targetPaths').mockImplementation(async (_, path) => [path])
  vi.spyOn(
    targets as unknown as { canonicalTarget(id: null, path: string): Promise<string> },
    'canonicalTarget',
  ).mockImplementation(async (_, path) => path)
  vi.spyOn(targets, 'isCanonicalPathContainedInRoots').mockResolvedValue(true)
  let now = 0
  const checkActive = (signal?: AbortSignal) => {
    signal?.throwIfAborted()
    if (now >= 60_000) throw new Error('Expired')
  }
  const register = (signal?: AbortSignal, beforeCommit?: () => void) =>
    targets.applyTargetAccessGrant({
      botId: bot.id,
      sessionId: 'session',
      hostId: null,
      decision: 'allow_permanent',
      projectMode: 'selected_projects',
      projectPaths: [folder.path],
      registerProject: true,
      folder,
      level: 'write',
      review: {
        check: () => checkActive(signal),
        async commit(_, publish) {
          beforeCommit?.()
          checkActive(signal)
          await publish?.()
        },
      },
    })
  const access = async () => {
    const { bot: live, verdict } = await targets.checkDispatchTarget({
      botId: bot.id,
      targetHostId: null,
      projectPath: folder.path,
    })
    if (!verdict.ok) throw new Error(verdict.reason)
    const target = { ...verdict, hostId: null, path: verdict.project.path }
    return grantLevelForTarget(live.grants, [], target, host.platform)
  }
  return {
    register,
    access,
    expire: () => {
      now = 60_000
    },
    pauseList,
    pinNoProject: (pinned: boolean) => projects.pinNoProject(pinned),
    queuedList: () => pending,
    published,
    saved: () => saved.grants,
    storedProjects: () => list.projects,
    async reload() {
      bots.set(bot.id, structuredClone(saved))
      projects = openProjects()
      await projects.load()
      await targets.reconcileRegisteredProjects()
    },
  }
}

it.each([false, true])(
  'keeps inherited access until the project list is saved (%s)',
  async (ok) => {
    const h = registration()
    const write = h.pauseList('registration')
    const result = h.register()
    await write.started
    const during = { level: await h.access(), grants: h.saved() }
    write.finish(ok)
    const applied = await result
    expect(during).toEqual({ level: 'read', grants: original })
    if (ok) {
      expect(applied.promotedProject).toBe(true)
      expect(h.storedProjects()).toMatchObject([folder])
      expect(h.published).toHaveLength(1)
      expect(h.saved()).toMatchObject([...original, { kind: 'project', level: 'write' }])
      expect(await h.access()).toBe('write')
    } else {
      expect(applied).toMatchObject({
        registrationIncomplete: true,
        grantSaved: false,
        level: 'read',
        registrationStatus: { availableLevel: 'read' },
        unlockedProjects: [],
      })
      expect(h.published).toEqual([])
      expect(h.storedProjects()).toEqual([])
      expect(await h.access()).toBe('read')
      await h.reload()
      expect(await h.access()).toBe('read')
      expect(h.saved()).toEqual(original)
    }
  },
)

it('retains the existing grants when only the approved list entry needs saving', async () => {
  const h = registration(covered)
  expect(await h.access()).toBe('read')
  expect((await h.register()).promotedProject).toBe(true)
  await h.reload()
  expect(h.storedProjects()).toMatchObject([folder])
  expect(h.published).toEqual([])
  expect(h.saved()).toEqual(covered)
  expect(await h.access()).toBe('write')
})

const inherited: [string, Bot['grants']][] = [
  ['folder', original],
  ['folder and computer', covered],
  ['project', [{ kind: 'project', hostId: null, path: '/parent', level: 'read' }]],
]
describe.each(inherited)('parent %s', (_, grants) => {
  it.each([
    ['Cancelled', 'saved'],
    ['Cancelled', 'unwritten'],
    ['Cancelled', 'rejected'],
    ['Expired', 'unwritten'],
    ['Expired', 'rejected'],
    ['Expired at commit', 'rejected'],
  ])('keeps inherited read access across reload (%s, recovery %s)', async (reason, outcome) => {
    const h = registration(grants)
    await h.reload()
    const before = h.storedProjects()
    expect(await h.access()).toBe('read')
    const first = h.pauseList('registration')
    first.finish(false)
    expect((await h.register()).registrationIncomplete).toBe(true)
    const cancel = new AbortController()
    // Keep an unrelated edit in each write, including the failed recovery.
    h.pinNoProject(true)
    const write = h.pauseList()
    const retry = h.register(cancel.signal, reason === 'Expired at commit' ? h.expire : undefined)
    await write.started
    h.pinNoProject(false)
    const recovery = h.pauseList()
    if (reason === 'Expired') h.expire()
    if (reason === 'Cancelled') cancel.abort(new Error(reason))
    write.finish(true)
    await recovery.started
    const during = { level: await h.access(), grants: h.saved() }
    if (outcome === 'rejected') recovery.fail(new Error('Recovery unavailable'))
    else recovery.finish(outcome === 'saved')
    await expect(retry).rejects.toThrow(reason === 'Cancelled' ? 'Cancelled' : 'Expired')
    expect(during).toEqual({ level: 'read', grants })
    expect(h.published).toEqual([])
    expect(await h.access()).toBe('read')
    expect(h.queuedList().noProjectPinnedAt).toBeUndefined()
    expect(h.queuedList().projects).toEqual(before)
    await h.reload()
    expect(h.saved()).toEqual(grants)
    expect(await h.access()).toBe('read')
    expect(h.storedProjects()).toEqual(before)
  })
})
