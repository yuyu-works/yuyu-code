import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import { sessionKey } from '@shared/session-keys'
import type { RoundView, TaskStepSummary, TaskView, WorkflowStep } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { Flowchart } from '@renderer/features/tasks/flowchart'
import { forgetHostSessions, fromHostEvent, sessionHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import { mountGuard, seedStores, settle } from './fixtures'

const REMOTE_HOST = 'a'.repeat(32)
const STEP_HOST = 'b'.repeat(32)

function makeStep(overrides: Partial<WorkflowStep> & { id: string; name: string }): WorkflowStep {
  return {
    mode: 'auto',
    prompt: overrides.name,
    by: 'agent',
    handIn: 'note',
    outcomes: [{ name: 'Done', to: [], end: null, limit: null }],
    youReview: false,
    hint: null,
    reviewOf: [],
    tools: { mcp: [], skills: [] },
    ...overrides,
  }
}

function makeRound(overrides: Partial<RoundView> & { id: string; stepId: string }): RoundView {
  return {
    n: 1,
    state: 'done',
    by: null,
    pickedBy: { kind: 'first' },
    reason: null,
    sessionId: null,
    branch: null,
    queuedAt: 1,
    startedAt: 1,
    endedAt: 2,
    outcome: 'Done',
    note: null,
    document: null,
    sentBack: null,
    stuck: null,
    asking: false,
    merge: null,
    ...overrides,
  }
}

function makeSummary(
  overrides: Partial<TaskStepSummary> & { id: string; name: string },
): TaskStepSummary {
  return {
    state: 'not_reached',
    rounds: 0,
    agentId: null,
    sessionId: null,
    startedAt: null,
    endedAt: null,
    ...overrides,
  }
}

function makeTaskView(overrides: Partial<TaskView> = {}): TaskView {
  const steps: WorkflowStep[] = [
    makeStep({
      id: 'audit',
      name: 'Audit disk',
      outcomes: [{ name: 'Done', to: ['confirm'], end: null, limit: null }],
    }),
    makeStep({
      id: 'confirm',
      name: 'Confirm cleanup',
      mode: 'input',
      by: 'you',
      input: { required: true, placeholder: 'Select items' },
      outcomes: [{ name: 'Proceed', to: ['clean'], end: null, limit: null }],
    }),
    makeStep({
      id: 'clean',
      name: 'Clean confirmed items',
      outcomes: [{ name: 'Done', to: ['verify'], end: null, limit: null }],
    }),
    makeStep({
      id: 'verify',
      name: 'Verify free space',
      outcomes: [{ name: 'Done', to: [], end: 'done', limit: null }],
    }),
  ]
  return {
    id: 't-flow-1',
    projectPath: '/Users/me/code/app',
    title: 'Disk audit and cleanup',
    workflowId: 'draft:36lc2t27d4hl',
    workflowName: 'Disk cleanup',
    status: 'running',
    end: null,
    steps: [
      makeSummary({
        id: 'audit',
        name: 'Audit disk',
        state: 'done',
        rounds: 1,
        agentId: 'codex',
        sessionId: 'sess-audit',
        startedAt: 1,
        endedAt: 2,
      }),
      makeSummary({
        id: 'confirm',
        name: 'Confirm cleanup',
        state: 'needs_you',
        rounds: 1,
        startedAt: 3,
      }),
      makeSummary({ id: 'clean', name: 'Clean confirmed items', state: 'not_reached' }),
      makeSummary({ id: 'verify', name: 'Verify free space', state: 'not_reached' }),
    ],
    at: 2,
    needsYou: true,
    error: false,
    running: false,
    branch: null,
    worktreePath: null,
    agents: ['codex'],
    pinnedAt: null,
    archivedAt: null,
    unread: false,
    createdAt: 1,
    updatedAt: 3,
    text: 'Check disk space and clean confirmed items.',
    workflow: {
      format: 2,
      name: 'Disk cleanup',
      description: '',
      locales: {},
      sendBackLimit: 3,
      steps,
    },
    workflowHash: 'hash',
    pins: {},
    notes: [],
    rounds: [
      makeRound({
        id: 'r-audit',
        stepId: 'audit',
        state: 'done',
        by: { agentId: 'codex', model: null, effort: null },
        sessionId: 'sess-audit',
      }),
      makeRound({
        id: 'r-confirm',
        stepId: 'confirm',
        state: 'person',
        by: null,
        outcome: null,
        endedAt: null,
      }),
    ],
    waiting: [],
    arrows: [
      { from: 'audit', outcome: 'Done', to: ['confirm'], back: false, taken: 1, limit: null },
    ],
    needs: [{ kind: 'person', stepId: 'confirm', roundId: 'r-confirm' }],
    from: null,
    ...overrides,
  }
}

function chart(view: TaskView, selectedStepId: string) {
  return (
    <TooltipProvider>
      <div style={{ width: 900, height: 600 }}>
        <Flowchart view={view} source={{ kind: 'none' }} selectedStepId={selectedStepId} />
      </div>
    </TooltipProvider>
  )
}

let guard: ReturnType<typeof mountGuard>

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  await settle()
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  guard.restore()
  forgetHostSessions(REMOTE_HOST)
  forgetHostSessions(STEP_HOST)
})

describe('workflow flowchart step transition null-safety and remote qualification', () => {
  it('does not rewrite TaskStepSummary.id on remote task.changed when agentId is assigned before sessionId exists', async () => {
    const rawEvent: HostEvent = {
      type: 'task.changed',
      task: makeTaskView({
        id: 't-remote-1',
        projectPath: '/srv/work/app',
        steps: [
          makeSummary({
            id: 'audit',
            name: 'Audit disk',
            state: 'done',
            rounds: 1,
            agentId: 'codex',
            sessionId: 'sess-1',
            startedAt: 1,
            endedAt: 2,
          }),
          makeSummary({
            id: 'confirm',
            name: 'Confirm cleanup',
            state: 'done',
            rounds: 1,
            startedAt: 3,
            endedAt: 4,
          }),
          // Advancing to the next agent step: agentId is known, sessionId is still null while starting.
          makeSummary({
            id: 'clean',
            name: 'Clean confirmed items',
            state: 'running',
            rounds: 1,
            agentId: 'codex',
            sessionId: null,
            hostId: STEP_HOST,
            projectPath: '/srv/clean',
            startedAt: 5,
            endedAt: null,
          }),
          makeSummary({ id: 'verify', name: 'Verify free space', state: 'not_reached' }),
        ],
        rounds: [
          makeRound({
            id: 'r-audit',
            stepId: 'audit',
            state: 'done',
            by: { agentId: 'codex', model: null, effort: null },
            sessionId: 'sess-1',
          }),
          makeRound({
            id: 'r-clean',
            stepId: 'clean',
            state: 'starting',
            by: { agentId: 'codex', model: null, effort: null },
            sessionId: null,
            outcome: null,
            endedAt: null,
          }),
        ],
        needs: [],
      }),
    }

    const qualified = fromHostEvent(REMOTE_HOST, rawEvent)
    expect(qualified.type).toBe('task.changed')
    if (qualified.type !== 'task.changed') return
    expect(qualified.task.projectPath).toBe(onHost(REMOTE_HOST, '/srv/work/app'))
    expect(qualified.task.steps.map((s) => s.id)).toEqual(['audit', 'confirm', 'clean', 'verify'])
    expect(qualified.task.steps[0].sessionId).toBe(sessionKey(REMOTE_HOST, 'sess-1'))
    expect(qualified.task.steps[2].sessionId).toBeNull()
    expect(sessionHost('clean')).toBeNull()
    // yuyu: the step can run on a third computer with its own project path.
    expect(qualified.task.steps[2].projectPath).toBe(onHost(STEP_HOST, '/srv/clean'))

    render(chart(qualified.task, 'clean'), guard.rootOptions)
    await settle()
    guard.expectNoCrash('Flowchart on remote step transition')
  })

  it('renders Flowchart gracefully when view.steps transiently misses a workflow step summary', async () => {
    const initial = makeTaskView({
      id: 't-transient-1',
      rounds: [
        makeRound({
          id: 'r-audit',
          stepId: 'audit',
          state: 'done',
          by: { agentId: 'codex', model: null, effort: null },
        }),
      ],
      needs: [],
    })

    const { rerender } = render(chart(initial, 'audit'), guard.rootOptions)
    await settle()

    // Simulate a transient mismatch where view.steps omits the newly advancing step summary.
    const transitioning = makeTaskView({
      id: 't-transient-1',
      steps: initial.steps.filter((s) => s.id !== 'clean'),
      rounds: [
        ...initial.rounds,
        makeRound({
          id: 'r-clean',
          stepId: 'clean',
          state: 'working',
          by: { agentId: 'codex', model: null, effort: null },
          outcome: null,
          endedAt: null,
        }),
      ],
      needs: [],
    })

    rerender(chart(transitioning, 'clean'))
    await settle()
    guard.expectNoCrash('Flowchart with transiently missing step summary')
  })
})
