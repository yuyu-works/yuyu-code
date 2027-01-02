import { describe, expect, it } from 'vitest'
import type { TaskStepSummary, TaskSummary } from './workflow'
import {
  allTaskStepSessionIds,
  buildWorkflowStepRows,
  collectStepRoundSessions,
  taskFrom,
  workflowInHistory,
  placeWorkflows,
  quickStop,
  remoteStepTask,
  stepSessionRoundNumber,
} from './workflow-step-rows'

function makeStep(overrides: Partial<TaskStepSummary> = {}): TaskStepSummary {
  return {
    id: 'review',
    name: 'Review',
    state: 'running',
    rounds: 1,
    agentId: 'claude-code',
    sessionId: 'sess-r1',
    startedAt: 1000,
    endedAt: null,
    ...overrides,
  }
}

function makeTask(steps: TaskStepSummary[]): TaskSummary {
  return {
    id: 'task-1',
    projectPath: '/repo',
    title: 'Ship fix',
    workflowId: 'wf-1',
    workflowName: 'Ship fix',
    status: 'running',
    end: null,
    steps,
    at: 1,
    needsYou: false,
    needKinds: [],
    error: false,
    running: true,
    branch: null,
    worktreePath: null,
    agents: ['claude-code'],
    pinnedAt: null,
    archivedAt: null,
    unread: false,
    createdAt: 900,
    updatedAt: 1200,
    endedAt: null,
    from: null,
  }
}

describe('workflow step round session preservation (#4923)', () => {
  it('keeps single-round steps as one unnumbered sidebar row', () => {
    const task = makeTask([
      makeStep({
        roundSessions: [{ roundId: 'r1', n: 1, sessionId: 'sess-r1', agentId: 'claude-code' }],
      }),
    ])
    const rows = buildWorkflowStepRows(task)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'sess-r1',
      sessionId: 'sess-r1',
      roundNumber: null,
      isLatestRound: true,
    })
  })

  it('preserves prior step sessions in the sidebar after human approval loops or retries', () => {
    const roundSessions = collectStepRoundSessions([
      { id: 'r1', n: 1, sessionId: 'sess-r1', by: { agentId: 'claude-code' } },
      // Retry queued with null sessionId before spawning round 2 session
      { id: 'r2', n: 2, sessionId: null, by: { agentId: 'claude-code' } },
    ])
    expect(roundSessions).toEqual([
      { roundId: 'r1', n: 1, sessionId: 'sess-r1', agentId: 'claude-code' },
    ])

    // Once round 2 starts with a new session, BOTH round 1 and round 2 remain accessible
    const afterRound2 = collectStepRoundSessions([
      { id: 'r1', n: 1, sessionId: 'sess-r1', by: { agentId: 'claude-code' } },
      { id: 'r2', n: 2, sessionId: 'sess-r2', by: { agentId: 'codex' } },
    ])
    const task = makeTask([
      makeStep({
        rounds: 2,
        agentId: 'codex',
        sessionId: 'sess-r2',
        roundSessions: afterRound2,
      }),
    ])

    const rows = buildWorkflowStepRows(task)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      id: 'sess-r1',
      sessionId: 'sess-r1',
      agentId: 'claude-code',
      roundNumber: 1,
      isLatestRound: false,
    })
    expect(rows[1]).toMatchObject({
      id: 'sess-r2',
      sessionId: 'sess-r2',
      agentId: 'codex',
      roundNumber: 2,
      isLatestRound: true,
    })
    expect(allTaskStepSessionIds(task)).toEqual(['sess-r1', 'sess-r2'])
  })

  it('deduplicates when a retry reuses the same underlying step session', () => {
    const reused = collectStepRoundSessions([
      { id: 'r1', n: 1, sessionId: 'sess-shared', by: { agentId: 'claude-code' } },
      { id: 'r2', n: 2, sessionId: 'sess-shared', by: { agentId: 'claude-code' } },
    ])
    expect(reused).toHaveLength(1)
    expect(reused[0]).toMatchObject({ roundId: 'r2', n: 2, sessionId: 'sess-shared' })
  })
})

it('skips archived tasks when linking a conversation to its latest task', () => {
  const first = { ...makeTask([]), from: { sessionId: 'chat' } }
  const last = { ...first, id: 'latest', createdAt: 1000, archivedAt: 1100 }
  expect(taskFrom({ first, last }, 'chat')).toBe(first)
  expect(taskFrom({ last }, 'chat')).toBeUndefined()
})

describe('workflow returns', () => {
  const source = { id: 'source', archivedAt: null }
  const run = { ...makeTask([makeStep()]), from: { sessionId: source.id } }
  const done = { ...run, status: 'done' as const, endedAt: 1500 }
  it('keeps the source and each concurrent run distinct', () => {
    const other = { ...run, id: 'second', createdAt: 1100 }
    const rows = [{ id: other.id }, { id: 'same-title' }, source, { id: run.id }]
    expect(placeWorkflows(rows, [other, run]).map((row) => row.id)).toEqual([
      'same-title',
      'source',
      'second',
      run.id,
    ])
    expect(taskFrom({ run, other, done: { ...done, createdAt: 1400 } }, source.id)).toBe(other)
    expect(taskFrom({ run }, 'same-title')).toBeUndefined()
  })
  it('keeps project pins in place unless both the task and its source are project pins', () => {
    const pinned = { ...run, pinnedAt: 15, pinScope: 'project' as const }
    const rows = [{ id: run.id }, { id: 'other' }, source]
    expect(placeWorkflows(rows, [pinned])).toEqual(rows)
    const together = [rows[1]!.id, source.id, run.id]
    const reveal = [...rows.slice(0, 2), { ...source, projectPinned: true }]
    expect(placeWorkflows(reveal, [pinned]).map((row) => row.id)).toEqual(together)
    const sidebar = [...rows.slice(0, 2), { ...source, node: { summary: pinned } }]
    expect(placeWorkflows(sidebar, [pinned]).map((row) => row.id)).toEqual(together)
  })
  it('only offers immediate stop before any output on the first step', () => {
    expect(quickStop(run, [])).toBe(true)
    expect(quickStop({ ...run, at: 2 }, [])).toBe(false)
    expect(
      quickStop(run, [{ kind: 'link', url: 'https://example.org', title: 'Notes', detail: null }]),
    ).toBe(false)
    expect(quickStop(run, undefined)).toBe(false)
  })
  it('keeps two cancelled records even without output, without changing either', () => {
    const records = ['one', 'two'].map((id) =>
      Object.freeze({ ...run, id, status: 'cancelled' as const }),
    )
    expect(records.filter((task) => workflowInHistory(task, source))).toEqual(records)
    expect(workflowInHistory({ ...run, status: 'dropped' }, undefined)).toBe(true)
  })
  it('leaves undeliverable and older completions visible', () => {
    expect(workflowInHistory(done, source)).toBe(true)
    expect(workflowInHistory(done, { ...source, archivedAt: 1 })).toBe(false)
    expect(workflowInHistory(done, undefined)).toBe(false)
    expect(workflowInHistory(done, { id: 'same-title', archivedAt: null })).toBe(false)
    expect(workflowInHistory({ ...done, from: null }, source)).toBe(false)
    expect(workflowInHistory({ ...done, from: undefined, endedAt: undefined }, source)).toBe(false)
  })
  it('keeps a result that went back in the record when the conversation is archived later', () => {
    expect(workflowInHistory(done, { ...source, archivedAt: 1600 })).toBe(true)
    expect(taskFrom({ done }, source.id, 1600)).toBeUndefined()
    // It ended with the conversation in the archive, so the two still belong together.
    expect(taskFrom({ done }, source.id, 1)).toBe(done)
    expect(taskFrom({ done, run }, source.id, 1)).toBe(run)
    expect(taskFrom({ done }, source.id)).toBeUndefined()
  })
})

describe('remoteStepTask and stepSessionRoundNumber', () => {
  it('finds owning tasks for remote step current and historical rounds across statuses', () => {
    const hostId = 'a'.repeat(32)
    const r1 = `kettu-host:${hostId}:step-r1`
    const r2 = `kettu-host:${hostId}:step-r2`
    const doneTask: TaskSummary = {
      ...makeTask([
        makeStep({
          id: 'local',
          sessionId: 'local-only',
        }),
        makeStep({
          id: 'remote',
          hostId,
          rounds: 2,
          sessionId: r2,
          roundSessions: [
            { roundId: 'round-1', n: 1, sessionId: r1, agentId: 'codex', hostId },
            { roundId: 'round-2', n: 2, sessionId: r2, agentId: 'codex', hostId },
          ],
        }),
      ]),
      id: 'task-done',
      status: 'done',
    }
    const summaries = { [doneTask.id]: doneTask }

    expect(remoteStepTask(summaries, r2)).toBe(doneTask)
    expect(remoteStepTask(summaries, r1)).toBe(doneTask)
    expect(remoteStepTask(summaries, 'local-only')).toBeUndefined()
  })

  it('resolves round numbers from view or roundSessions and returns null when unrecognized', () => {
    const task = makeTask([
      makeStep({
        id: 'known',
        rounds: 2,
        sessionId: 'sess-r2',
        roundSessions: [
          { roundId: 'r1', n: 1, sessionId: 'sess-r1', agentId: 'codex' },
          { roundId: 'r2', n: 2, sessionId: 'sess-r2', agentId: 'codex' },
        ],
      }),
      makeStep({
        id: 'legacy',
        rounds: 2,
        sessionId: 'sess-legacy',
      }),
    ])
    expect(stepSessionRoundNumber(task, undefined, 'sess-r1')).toBe(1)
    expect(stepSessionRoundNumber(task, undefined, 'sess-r2')).toBe(2)
    expect(stepSessionRoundNumber(task, undefined, 'sess-legacy')).toBeNull()
    expect(
      stepSessionRoundNumber(
        task,
        { updatedAt: 1300, rounds: [{ sessionId: 'sess-legacy', n: 2 } as never] },
        'sess-legacy',
      ),
    ).toBe(2)
    // Newer summary wins over a stale view when the same session is reused for a later round.
    expect(
      stepSessionRoundNumber(
        { ...task, updatedAt: 2000 },
        { updatedAt: 1000, rounds: [{ sessionId: 'sess-r2', n: 1 } as never] },
        'sess-r2',
      ),
    ).toBe(2)
  })
})
