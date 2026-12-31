import { describe, expect, it, vi } from 'vitest'
import type { TeamRemovalTarget, TeamTaskResult, TeamTaskRun } from '@shared/teams'
import { tempFolder } from '../../agent-host/testing/temp'
import type { CopyRunner } from './remove-copies'
import { TeamRemovals } from './removals'

const team = { instanceId: 'office', myAccountId: 'me', teamId: 'team' }
const membership = {
  ...team,
  of: 'membership',
  projectId: null,
  confirmedEmptyProjects: [],
} as const
const server = { of: 'server', instanceId: 'office', myAccountId: 'me' } as const

function fixture(linux = true, userDataPath?: string) {
  const stopped = Promise.withResolvers<void>()
  const stopping = Promise.withResolvers<void>()
  const calls: string[] = []
  const teams = [team, { ...team, instanceId: 'other', teamId: 'hidden' }]
  const run = {
    teamId: team.teamId,
    projectId: 'project',
    attemptId: 'attempt',
    taskId: 'task',
    runId: 'attempt',
    endedAt: null,
  } as TeamTaskRun
  const copies: CopyRunner = {
    runsForLeave: vi.fn(async (scope) => {
      expect(scope).toEqual({ ...team, projectId: null })
      return { ok: true as const, data: [{ ...run }] }
    }),
    inspectWorktree: async ({ runId }) => ({
      ok: true,
      data: {
        runId,
        exists: true,
        branch: 'work',
        baseCommit: 'base',
        headCommit: 'base',
        dirtyFiles: [],
        aheadCommits: 0,
        contentDigest: 'a'.repeat(64),
      },
    }),
    stop: async () => {
      calls.push('stop')
      stopping.resolve()
      await stopped.promise
      run.endedAt = 1
      return { ok: true, data: undefined }
    },
    removeWorktree: async ({ expectedDigest }) => {
      expect(expectedDigest).toBe('a'.repeat(64))
      calls.push('delete')
      return { ok: true, data: undefined }
    },
  }
  const account = { id: 'me' as string | null }
  const service = new TeamRemovals({
    enabled: true,
    userDataPath,
    linux,
    copies,
    confirmedCopies: () => copies,
    teams: () => teams,
    account: () => account.id,
    remove: async (target) => {
      calls.push(target.of)
      return { ok: true, data: [] }
    },
  })
  async function preview(target: TeamRemovalTarget = { ...team, of: 'team' }) {
    const result = await service.previewRemoval(target)
    if (!result.ok) throw new Error(result.code)
    return { previewId: result.data.previewId, deletes: true, acceptsLoss: false }
  }
  return { stopped, stopping, calls, teams, account, service, preview, copies }
}

describe('removing a membership, a local team or a saved server', () => {
  it.each(['team', 'server', 'membership'] as const)(
    'finishes %s when the window goes away mid-stop and shows the result on reopen',
    async (of) => {
      const { stopped, stopping, calls, service, preview } = fixture()
      const action = await preview(
        of === 'membership'
          ? { ...membership, confirmedEmptyProjects: [] }
          : of === 'server'
            ? server
            : undefined,
      )
      void service.finishRemoval(action)
      await stopping.promise
      const reopened = service.removalResults()
      expect(calls).toEqual(['stop'])
      stopped.resolve()
      expect(await reopened).toEqual({
        ok: true,
        data: [{ previewId: action.previewId, of, status: 'done' }],
      })
      expect(calls).toEqual(['stop', of, 'delete'])
      await service.ackRemoval({ previewId: action.previewId })
      expect(await service.removalResults()).toEqual({ ok: true, data: [] })
    },
  )

  it('drains the stop before quit and keeps only a receipt across restarts', async () => {
    const folder = await tempFolder('team-removals-')
    const { service, calls, stopping, stopped, preview } = fixture(true, folder)
    const action = await preview()
    void service.finishRemoval(action)
    await stopping.promise
    const quit = service.quit().then(() => calls.push('quit'))
    const interrupted = fixture(true, folder)
    expect(await interrupted.service.removalResults()).toMatchObject({
      data: [{ status: 'interrupted' }],
    })
    expect(calls).toEqual(['stop'])
    stopped.resolve()
    await quit
    expect(calls).toEqual(['stop', 'team', 'delete', 'quit'])
    const next = fixture(true, folder)
    expect(await next.service.removalResults()).toMatchObject({
      data: [{ previewId: action.previewId, of: 'team', status: 'done' }],
    })
    expect(await next.service.finishRemoval(action)).toMatchObject({ ok: false })
    expect(next.calls).toEqual([])
    await next.service.ackRemoval(action)
    expect(await fixture(true, folder).service.removalResults()).toEqual({ ok: true, data: [] })
  })

  it('takes the confirmation once across double clicks and overlapping questions', async () => {
    const { stopped, stopping, calls, service, preview } = fixture()
    const action = await preview()
    const other = await preview(server)
    const first = service.finishRemoval(action)
    await stopping.promise
    const second = service.finishRemoval(action)
    expect(await service.finishRemoval(other)).toMatchObject({ ok: false })
    const start = vi.fn(async (): Promise<TeamTaskResult> => ({ ok: true, data: undefined }))
    expect(await service.start(team.teamId, start)).toMatchObject({ code: 'computer_busy' })
    expect(start).not.toHaveBeenCalled()
    stopped.resolve()
    await Promise.all([first, second])
    expect(await service.finishRemoval(action)).toMatchObject({ ok: false })
    expect(calls).toEqual(['stop', 'team', 'delete'])
  })

  it('never overlooks a task still asking to start', async () => {
    const { calls, service, preview } = fixture()
    const action = await preview()
    const ready = Promise.withResolvers<TeamTaskResult>()
    const starting = service.start(team.teamId, () => ready.promise)
    expect(await service.finishRemoval(action)).toMatchObject({ ok: false })
    ready.resolve({ ok: true, data: undefined })
    await starting
    expect(calls).toEqual([])
  })

  it.each(['account', 'new team'] as const)('rechecks the %s after stopping', async (change) => {
    const { teams, account, stopped, stopping, calls, service, preview } = fixture()
    const action = await preview(server)
    const result = service.finishRemoval(action)
    await stopping.promise
    if (change === 'account') account.id = 'another'
    else teams.push({ ...team, teamId: 'new' })
    stopped.resolve()
    expect(await result).toMatchObject({ ok: true, data: { failure: 'changed' } })
    expect(calls).toEqual(['stop'])
  })

  it('does not read runs on other platforms or use an old account when signed out', async () => {
    for (const linux of [false, true]) {
      const { service, account, copies } = fixture(linux)
      if (linux) account.id = null
      const result = await service.previewRemoval({ ...server, myAccountId: account.id })
      expect(result).toMatchObject({ ok: true, data: { copies: [] } })
      expect(copies.runsForLeave).not.toHaveBeenCalled()
    }
  })
})
