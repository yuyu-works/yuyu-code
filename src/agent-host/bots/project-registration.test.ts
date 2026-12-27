import { expect, it, vi } from 'vitest'
import { grantLevelForTarget } from '@shared/bot-grants'
import type { Bot, BotHostTarget } from '@shared/bots'
import { Projects, type ProjectsDeps } from '../projects'
import type { CommitWrite, ProjectsFile } from '../storage'
import { BotTargets, type BotTargetsHost } from './bot-targets'
import type { BotManagerDeps } from './manager-deps'

const folder = { name: 'child', path: '/parent/child' }
const original: Bot['grants'] = [{ kind: 'folder', hostId: null, path: '/parent', level: 'read' }]

function registration() {
  const bot = { id: 'reader', grants: structuredClone(original) } as Bot
  const bots = new Map([[bot.id, bot]])
  let saved = structuredClone(bot)
  let list: ProjectsFile = { version: 1, projects: [] }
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
  const pauseList = () => {
    const started = Promise.withResolvers<void>()
    const write = Promise.withResolvers<boolean>()
    file.flushWritten.mockImplementationOnce(async () => {
      started.resolve()
      if (!(await write.promise)) return false
      list = pending
      return true
    })
    return { started: started.promise, finish: write.resolve, fail: write.reject }
  }
  const projects = new Projects({
    file: file as unknown as ProjectsDeps['file'],
    platform: 'linux',
    realpath: async (path) => path,
    isDirectory: async () => true,
  })
  vi.spyOn(projects as unknown as { scan(): Promise<void> }, 'scan').mockResolvedValue(undefined)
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
    deps: { addProject, projects: () => projects.list(), log: () => {} },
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
    loaded: () => false,
    openChatSessions: () => [],
    emitBotChanged: async () => {},
  } as unknown as BotTargetsHost)
  vi.spyOn(targets, 'discoverAllTargets').mockResolvedValue([host])
  vi.spyOn(targets, 'checkFolder').mockResolvedValue({ ok: true, ...folder })
  vi.spyOn(targets, 'targetPaths').mockImplementation(async (_, path) => [path])
  vi.spyOn(targets, 'isCanonicalPathContainedInRoots').mockResolvedValue(true)
  const register = (signal?: AbortSignal) =>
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
        check: () => signal?.throwIfAborted(),
        async commit(_, publish) {
          signal?.throwIfAborted()
          await publish?.()
        },
      },
    })
  const access = async () => {
    const live = bots.get(bot.id)!
    const verdict = await targets.authorizeTarget(live, null, folder.path, [host])
    if (!verdict.ok) throw new Error(verdict.reason)
    const target = { ...verdict, hostId: null, path: verdict.project.path }
    return grantLevelForTarget(live.grants, [], target, host.platform)
  }
  return {
    register,
    access,
    pauseList,
    published,
    saved: () => saved.grants,
    storedProjects: () => list.projects,
    async reload() {
      bots.set(bot.id, structuredClone(saved))
      await projects.load()
    },
  }
}

it.each([false, true])(
  'keeps inherited access until the project list is saved (%s)',
  async (ok) => {
    const h = registration()
    const write = h.pauseList()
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

it.each(['saved', 'unwritten', 'rejected'])(
  'keeps a cancelled retry read-only through list recovery (%s)',
  async (recoveryResult) => {
    const h = registration()
    const first = h.pauseList()
    first.finish(false)
    expect((await h.register()).registrationIncomplete).toBe(true)
    const cancel = new AbortController()
    const write = h.pauseList()
    const retry = h.register(cancel.signal)
    await write.started
    const recovery = h.pauseList()
    cancel.abort(new Error('Cancelled'))
    write.finish(true)
    await recovery.started
    const during = { level: await h.access(), grants: h.saved() }
    if (recoveryResult === 'rejected') recovery.fail(new Error('Recovery unavailable'))
    else recovery.finish(recoveryResult === 'saved')
    await expect(retry).rejects.toThrow('Cancelled')
    expect(during).toEqual({ level: 'read', grants: original })
    expect(h.published).toEqual([])
    expect(await h.access()).toBe('read')
    await h.reload()
    expect(h.saved()).toEqual(original)
    expect(await h.access()).toBe('read')
  },
)
