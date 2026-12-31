import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { HostParams } from '@shared/agent-host'
import { generateUuidV4 } from '@shared/teams'
import { createTestGitRepo, execAsync } from '../../agent-host/testing/team-isolation'
import { tempFolder } from '../../agent-host/testing/temp'
import { TeamTaskDesk } from './index'
import type { RunHostMethod } from './run'
import { TaskStore } from './storage'
import { TaskWorld } from './testing'
import { FakeHost } from './testing-host'

function portTo(host: FakeHost) {
  const events = new EventEmitter()
  const client = host.connect(
    (event) => events.emit('message', { data: { type: 'event', event } }),
    () => events.emit('close'),
  )
  type Request = { id: number; method: RunHostMethod; params: HostParams<RunHostMethod> }
  return Object.assign(events, {
    start() {},
    close() {},
    postMessage({ id, method, params }: Request) {
      void client.request(method, params).then(
        (result) => events.emit('message', { data: { type: 'response', id, result } }),
        (error) => events.emit('message', { data: { type: 'error', id, error } }),
      )
    },
  })
}

describe.runIf(process.platform === 'linux')('confirmed copies after departure', () => {
  it('stops a local run before removing an expired account and keeping its copy', async () => {
    const world = await TaskWorld.create('ann')
    Object.defineProperty(world.clock, 'wall', { get: () => Date.now() })
    const { instanceId, teamId, projectId, policyVersion, lists, modelOrigins } = world
    const folder = await tempFolder('team-repo-')
    const baseCommit = await createTestGitRepo(folder)
    const canonicalUrl = 'https://git.shanque.example/mobile/app'
    await execAsync('git', ['remote', 'add', 'team', canonicalUrl], folder)
    const repoId = generateUuidV4()
    const account = world.account('ann')
    const host = new FakeHost()
    const removals: Array<{ id: string; stopped: boolean }> = []
    const dir = await tempFolder('team-copies-')
    const desktop = (name: string, teamDir: string) =>
      new TeamTaskDesk({
        enabled: true,
        teams: world.teams(name, teamDir, {
          online: true,
          project: {
            projectId,
            name: 'Mobile',
            repo: { repoId, canonicalUrl, hostType: 'generic', version: 1 },
            localBinding: { projectId, repoId, localPath: folder },
          },
          content: () => ({
            policyVersion,
            table: 0,
            latest: { ...lists },
            modelOrigins,
            resources: [],
            withdrawn: new Map(),
          }),
        }),
        listAccounts: () => [name === 'ann' ? account : world.account(name)],
        resolveTransport: async () =>
          account.access === 'signed-out' ? null : world.scope(name, teamDir).ctx,
        connectHost: () => portTo(host),
        tell: () => {},
        log: { warn: () => {}, error: () => {} },
        removeServer: async (id) => {
          removals.push({ id, stopped: host.run.processesGone })
          return { ok: true }
        },
      })
    const lead = desktop('lead', await tempFolder('team-lead-'))
    const ann = desktop('ann', dir)
    try {
      const made = await lead.call('create', {
        teamId,
        projectId,
        requestId: generateUuidV4(),
        assigneeId: account.accountId,
        content: {
          title: 'Review the app',
          description: '',
          acceptance: null,
          repositories: [{ repoId, branch: 'main', baseCommit }],
          permission: 'commands',
          resourcesVersion: null,
          relatedTaskId: null,
        },
      })
      if (!made.ok) throw new Error(made.code)
      const ref = { teamId, projectId, taskId: made.data.task.taskId }
      const plan = await ann.call('previewRun', ref)
      if (!plan.ok) throw new Error(plan.code)
      expect(plan.data.problems).toEqual([])
      const { previewId, revision } = plan.data
      const started = await ann.call('startRun', {
        ...ref,
        requestId: generateUuidV4(),
        previewId,
        revision,
      })
      if (!started.ok) throw new Error(started.code)
      const runId = started.data.attemptId
      await vi.waitFor(() => expect(host.runs.get(runId)?.status).toBe('running'))
      expect(await new TaskStore(dir).readRun(runId)).toMatchObject({ launched: true })

      // Expiration keeps the same member and folder. It must not grant access to the copy.
      account.access = 'signed-out'
      world.signOut('ann')
      expect(await ann.call('inspectWorktree', { runId })).toMatchObject({ code: 'not_found' })
      expect(await ann.call('removeWorktree', { runId })).toMatchObject({ code: 'not_found' })
      const preview = await ann.call('previewRemoval', {
        of: 'server',
        instanceId,
        myAccountId: account.accountId,
      })
      if (!preview.ok) throw new Error(preview.code)
      expect(preview.data.copies).toMatchObject([{ run: { runId, endedAt: null } }])
      expect(host.did('inspectWorktree')).toEqual([])
      const result = await ann.call('finishRemoval', {
        previewId: preview.data.previewId,
        deletes: false,
        acceptsLoss: false,
      })
      expect(result).toMatchObject({ ok: true, data: { answer: { ok: true } } })
      expect(removals).toEqual([{ id: instanceId, stopped: true }])
      expect(host.did('revoke')).toMatchObject([{ target: { runId } }])
      expect(host.did('cleanupWorktree')).toEqual([])
      expect(host.run.worktreePreserved).toBe(true)
    } finally {
      await ann.quit()
      await lead.quit()
    }
  })

  it.each(['team', 'membership', 'server', 'replaced server'] as const)(
    'only deletes unchanged copies after a confirmed departure (%s)',
    async (scenario) => {
      const replaced = scenario === 'replaced server'
      const of = replaced ? 'server' : scenario
      const world = await TaskWorld.create('ann')
      const { instanceId, teamId, projectId } = world
      const account = world.account('ann')
      const dir = await tempFolder('team-copies-')
      const store = new TaskStore(dir)
      const unchanged = generateUuidV4()
      const edited = generateUuidV4()
      for (const attemptId of [unchanged, edited]) {
        await store.writeRun({
          version: 1,
          teamId,
          projectId,
          taskId: generateUuidV4(),
          attemptId,
          attemptNo: 1,
          launched: true,
          phase: 'stopped',
          stopReason: 'user_stop',
          stopConfirmed: true,
          startedAt: 1,
          endedAt: 2,
        })
      }

      let removed = false
      const digest = 'a'.repeat(64)
      const deletions: unknown[] = []
      type Request = { id: number; method: string; params: { runId: string } }
      const port = Object.assign(new EventEmitter(), {
        start() {},
        close() {},
        postMessage({ id, method, params }: Request): void {
          const { runId } = params
          const inspection = {
            runId,
            exists: true,
            branch: 'work',
            baseCommit: 'base',
            headCommit: 'base',
            dirtyFiles: [],
            aheadCommits: 0,
            contentDigest: removed && runId === edited ? 'b'.repeat(64) : digest,
          }
          const cleanup = method === 'teamIsolation.cleanupWorktree'
          if (cleanup) deletions.push(params)
          const result = cleanup ? { removed: true } : inspection
          port.emit('message', { data: { type: 'response', id, result } })
        },
      })
      const teams = world.teams('ann', dir, { online: true, project: {}, content: () => null })
      const windowCalls: unknown[] = []
      async function remove() {
        removed = true
        const input = { runId: unchanged }
        windowCalls.push(await desk.call('inspectWorktree', input))
        windowCalls.push(await desk.call('removeWorktree', { ...input, expectedDigest: digest }))
        return { ok: true as const, data: [] }
      }
      const desk = new TeamTaskDesk({
        enabled: true,
        listAccounts: () => (removed && of === 'server' ? [] : [account]),
        resolveTransport: async () => null,
        connectHost: () => port,
        tell: () => {},
        log: { warn: () => {}, error: () => {} },
        teams: {
          ...teams,
          teamDirs: () => (removed ? [] : [dir]),
          snapshot: () => (removed ? { ...teams.snapshot(), teams: [] } : teams.snapshot()),
          leave: remove,
          dismissRemovedTeam: async () => {
            await remove()
            return { ok: true, data: undefined }
          },
        },
        removeServer: async (id, myAccountId) => {
          expect([id, myAccountId]).toEqual([instanceId, account.accountId])
          if (replaced) return { ok: false, code: 'account-changed' }
          return remove()
        },
      })
      try {
        const preview = await desk.call('previewRemoval', {
          of,
          instanceId,
          myAccountId: account.accountId,
          teamId,
          projectId: null,
          confirmedEmptyProjects: [],
        })
        if (!preview.ok) throw new Error(preview.code)
        expect(preview.data.copies).toHaveLength(2)
        const outcome = await desk.call('finishRemoval', {
          previewId: preview.data.previewId,
          deletes: true,
          acceptsLoss: false,
        })
        if (replaced) {
          expect(outcome).toMatchObject({ ok: true, data: { failure: 'changed' } })
          expect(await desk.call('removalResults', undefined)).toMatchObject({
            data: [{ previewId: preview.data.previewId, status: 'changed' }],
          })
          expect(deletions).toEqual([])
          expect(await store.readRun(unchanged)).not.toBeNull()
          expect(await store.readRun(edited)).not.toBeNull()
          return
        }
        expect(windowCalls).toMatchObject([{ code: 'not_found' }, { code: 'not_found' }])
        expect(deletions).toEqual([{ runId: unchanged, confirmed: true, expectedDigest: digest }])
        expect(outcome).toMatchObject({ ok: true, data: { report: { deleted: 1, kept: 1 } } })
        expect(await store.readRun(unchanged)).toBeNull()
        expect(await store.readRun(edited)).not.toBeNull()
      } finally {
        await desk.quit()
      }
    },
  )
})
