import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { generateUuidV4 } from '@shared/teams'
import { tempFolder } from '../../agent-host/testing/temp'
import { TeamTaskDesk } from './index'
import { TaskStore } from './storage'
import { TaskWorld } from './testing'

describe.runIf(process.platform === 'linux')('confirmed copies after departure', () => {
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
