import { describe, expect, it } from 'vitest'
import type { LeaveMembershipResult, TeamTaskRun } from '@shared/teams'
import { findLeft, removeCopies, type CopyRunner } from './remove-copies'

describe('permission to delete worktrees on leaving', () => {
  const ids = { teamId: 'team', projectId: 'project' }
  const scope = { ...ids, instanceId: 'server', myAccountId: 'me' }
  const scopes = [scope]
  const answer: LeaveMembershipResult = { ok: true, data: [] }
  const stale = { failure: 'changed' }

  async function preview(runner: CopyRunner) {
    const shown = await findLeft(runner, scopes)
    expect(shown).not.toBeNull()
    return shown!
  }

  function setup() {
    const calls: string[] = []
    const run = { ...ids, taskId: 'task', attemptId: 'a', runId: 'a', endedAt: 1 } as TeamTaskRun
    const runs = [run]
    const found = {
      runId: 'a',
      branch: 'topic',
      baseCommit: 'base',
      headCommit: 'base',
      exists: true,
      dirtyFiles: [] as string[],
      contentDigest: 'a'.repeat(64) as string | undefined,
      aheadCommits: 0,
    }
    const runner: CopyRunner = {
      runsForLeave: async (input) => {
        expect(input).toEqual(scope)
        return { ok: true, data: runs }
      },
      inspectWorktree: async ({ runId }) => ({
        ok: true,
        data: { ...found, runId, dirtyFiles: [...found.dirtyFiles] },
      }),
      removeWorktree: async ({ runId, expectedDigest }) => {
        expect(expectedDigest).toBe(found.contentDigest)
        calls.push('delete ' + runId)
        return { ok: true, data: undefined }
      },
      stop: async () => {
        calls.push('stop')
        run.endedAt = 2
        return { ok: true, data: undefined }
      },
    }
    const leave = async () => {
      calls.push('leave')
      return answer
    }
    return { runner, run, runs, found, calls, leave }
  }

  it('stops even when keeping files, and never deletes on refusal', async () => {
    const { runner, run, calls, leave } = setup()
    run.endedAt = null
    const shown = await preview(runner)
    await removeCopies(runner, scopes, shown, false, false, leave)
    expect(calls).toEqual(['stop', 'leave'])
    const refused = async (): Promise<LeaveMembershipResult> => ({ ok: false, code: 'team_owner' })
    expect(await removeCopies(runner, scopes, shown, true, true, refused)).toEqual({
      answer: { ok: false, code: 'team_owner' },
    })
    expect(calls).toEqual(['stop', 'leave'])
    await removeCopies(runner, scopes, shown, true, true, leave)
    expect(calls).toEqual(['stop', 'leave', 'leave', 'delete a'])
  })

  it.each(['before', 'during', 'unreadable'] as const)(
    'limits an acknowledgement when a second copy changes %s departure',
    async (when) => {
      const { runner, run, runs, calls, found, leave } = setup()
      runs.push({ ...run, attemptId: 'b', runId: 'b' })
      let changed = false
      runner.inspectWorktree = async ({ runId }) => {
        if (runId === 'b' && changed && when === 'unreadable') return { ok: false, code: 'service' }
        const dirtyFiles = runId === 'a' ? ['old.txt'] : changed ? ['draft.txt'] : []
        return { ok: true, data: { ...found, runId, dirtyFiles } }
      }
      const shown = await preview(runner)
      changed = when === 'before'
      const result = await removeCopies(runner, scopes, shown, true, true, async () => {
        changed = true
        return leave()
      })
      expect(calls).toEqual(when === 'before' ? [] : ['leave', 'delete a'])
      if (when === 'before') expect(result).toEqual(stale)
      else expect(result).toMatchObject({ report: { deleted: 1, kept: 1 } })
    },
  )

  it('rejects a same-path edit during stop, even with permission to discard changes', async () => {
    const { runner, run, calls, found, leave } = setup()
    run.endedAt = null
    found.dirtyFiles = ['code.ts']
    const shown = await preview(runner)
    const stop = runner.stop
    runner.stop = async (input) => {
      found.contentDigest = 'b'.repeat(64)
      return stop(input)
    }
    expect(await removeCopies(runner, scopes, shown, true, true, leave)).toEqual(stale)
    expect(calls).toEqual(['stop'])
  })

  it('keeps a copy if its contents change or cannot be read after leaving', async () => {
    const { runner, calls, found, leave } = setup()
    found.dirtyFiles = ['code.ts']
    const shown = await preview(runner)
    for (const digest of ['b'.repeat(64), undefined]) {
      found.contentDigest = 'a'.repeat(64)
      const result = await removeCopies(runner, scopes, shown, true, true, async () => {
        found.contentDigest = digest
        return leave()
      })
      expect(result).toMatchObject({ report: { kept: 1 } })
    }
    expect(calls).toEqual(['leave', 'leave'])
  })

  it('does not leave when the runs could not be read', async () => {
    const { runner, calls, leave } = setup()
    const shown = await preview(runner)
    runner.runsForLeave = async () => ({ ok: false, code: 'service' })
    expect(await findLeft(runner, scopes)).toBeNull()
    expect(await removeCopies(runner, scopes, shown, false, false, leave)).toEqual(stale)
    expect(calls).toEqual([])
  })

  it('keeps even an acknowledged copy if the changed files or commit are different', async () => {
    const { runner, calls, found, leave } = setup()
    found.dirtyFiles = ['before']
    const shown = await preview(runner)
    found.dirtyFiles = ['after']
    expect(await removeCopies(runner, scopes, shown, true, true, leave)).toEqual(stale)
    found.dirtyFiles = ['before']
    const changeCommit = async () => {
      found.headCommit = 'replacement'
      return leave()
    }
    expect(await removeCopies(runner, scopes, shown, true, true, changeCommit)).toMatchObject({
      report: { kept: 1 },
    })
    expect(calls).toEqual(['leave'])
  })

  it('reports failed trash moves separately from changed copies and unknown results', async () => {
    const { runner, leave } = setup()
    const shown = await preview(runner)
    runner.removeWorktree = async () => ({ ok: false, code: 'trash_failed' })
    expect(await removeCopies(runner, scopes, shown, true, false, leave)).toEqual({
      answer,
      report: { deleted: 0, kept: 0, unknown: 0, records: 0, trashFailed: 1 },
    })
  })

  it('counts confirmed deletions separately from unknown results and stale records', async () => {
    const { runner, run, runs, calls, leave } = setup()
    for (const id of ['b', 'c']) runs.push({ ...run, runId: id, attemptId: id })
    const shown = await preview(runner)
    runner.removeWorktree = async ({ runId }) => {
      calls.push('delete ' + runId)
      if (runId === 'b') return { ok: false, code: 'not_found' }
      return { ok: true, data: runId === 'c' ? { recordPending: true } : undefined }
    }
    expect(await removeCopies(runner, scopes, shown, true, false, leave)).toEqual({
      answer,
      report: { deleted: 2, kept: 0, unknown: 1, records: 1 },
    })
    expect(calls).toEqual(['leave', 'delete a', 'delete b', 'delete c'])
  })

  it('asks again about new attempts or changes, even if deletion was selected', async () => {
    const { runner, run, runs, calls, found, leave } = setup()
    const shown = await preview(runner)
    runs.push({ ...run, attemptId: 'b', runId: 'b' })
    expect(await removeCopies(runner, scopes, shown, true, true, leave)).toEqual(stale)
    runs.pop()
    found.aheadCommits = 1
    expect(await removeCopies(runner, scopes, shown, true, false, leave)).toEqual(stale)
    expect(calls).toEqual([])
    found.aheadCommits = 0
    const editMeanwhile = async () => {
      found.dirtyFiles.push('work')
      return leave()
    }
    expect(await removeCopies(runner, scopes, shown, true, false, editMeanwhile)).toMatchObject({
      report: { kept: 1 },
    })
    expect(calls).toEqual(['leave'])
  })

  it('never leaves or deletes after a failed stop', async () => {
    const { runner, run, calls, leave } = setup()
    run.endedAt = null
    runner.stop = async (input) => {
      expect(input).toEqual({ ...ids, taskId: 'task', attemptId: 'a' })
      calls.push('stop')
      return { ok: false, code: 'service' }
    }
    const shown = await preview(runner)
    expect(await removeCopies(runner, scopes, shown, true, true, leave)).toEqual({
      failure: 'notStopped',
    })
    expect(calls).toEqual(['stop'])
  })

  it('cannot carry an acknowledgement into another team or project', async () => {
    const { runner, run, runs, calls, leave } = setup()
    const shown = await preview(runner)
    for (const change of [{ teamId: 'another' }, { projectId: 'another' }]) {
      runs[0] = { ...run, ...change }
      expect(await removeCopies(runner, scopes, shown, true, true, leave)).toEqual(stale)
    }
    expect(calls).toEqual([])
  })

  it('keeps every copy if the signed-in account changed during the stop', async () => {
    const { runner, run, calls } = setup()
    run.endedAt = null
    const shown = await preview(runner)
    const result = await removeCopies(runner, scopes, shown, true, true, async () => null)
    expect(result).toEqual(stale)
    expect(calls).toEqual(['stop'])
  })

  it('does not mistake an end time for confirmation that all processes exited', async () => {
    const { runner, run, found, calls, leave } = setup()
    run.run = { processesGone: false } as TeamTaskRun['run']
    found.exists = false
    const shown = await preview(runner)
    expect(shown).toHaveLength(1)
    expect(await removeCopies(runner, scopes, shown, false, false, leave)).toEqual({
      failure: 'notStopped',
    })
    expect(calls).toEqual([])
  })

  it('blocks a second attempt after losing contact before the first snapshot', async () => {
    const { runner, run, calls, leave } = setup()
    Object.assign(run, { runId: null, run: null, processesMayRemain: true })
    const shown = await preview(runner)
    expect(shown).toHaveLength(1)
    expect(await removeCopies(runner, scopes, shown, false, false, leave)).toEqual({
      failure: 'notStopped',
    })
    expect(calls).toEqual([])
  })

  it('does not delete after a lost departure acknowledgement', async () => {
    const { runner, run, calls } = setup()
    run.endedAt = null
    const shown = await preview(runner)
    const lost = await removeCopies(runner, scopes, shown, true, true, async () => {
      calls.push('leave')
      return { ok: false, code: 'network' }
    })
    expect(lost).toEqual({ answer: { ok: false, code: 'network' } })
    expect(calls).toEqual(['stop', 'leave'])
  })

  it('continues after a failed removal and keeps a copy changed at deletion time', async () => {
    const { runner, run, runs, calls, leave, found } = setup()
    for (const id of ['b', 'c', 'd']) runs.push({ ...run, runId: id, attemptId: id })
    const shown = await preview(runner)
    runner.removeWorktree = async ({ runId, expectedDigest }) => {
      expect(expectedDigest).toBe(found.contentDigest)
      calls.push('delete ' + runId)
      if (runId === 'b') return { ok: false, code: 'service' }
      if (runId === 'c') return { ok: false, code: 'preview_outdated' }
      return { ok: true, data: undefined }
    }
    expect(await removeCopies(runner, scopes, shown, true, false, leave)).toEqual({
      answer,
      report: { deleted: 2, kept: 1, unknown: 1, records: 0 },
    })
    expect(calls).toEqual(['leave', 'delete a', 'delete b', 'delete c', 'delete d'])
  })

  it('needs a complete list from every membership and reads none for an empty scope', async () => {
    const { runner, runs, calls } = setup()
    runner.runsForLeave = async ({ teamId }) => {
      calls.push(teamId)
      if (teamId === 'other') return { ok: false, code: 'service' }
      return { ok: true, data: runs }
    }
    expect(await findLeft(runner, [])).toEqual([])
    expect(calls).toEqual([])
    expect(await findLeft(runner, [scope, { ...scope, teamId: 'other' }])).toBeNull()
    expect(calls).toEqual(['team', 'other'])
  })
})
