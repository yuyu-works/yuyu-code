import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { BotRequest } from '@shared/bots'
import { buildRunningNowTasks } from '@shared/home-inbox'
import type { PendingPermission, ProjectMcpEntry, ToolEntry } from '@shared/thread'
import type { TaskStepSummary, TaskSummary } from '@shared/workflow'
import { botTaskLists, botTodayCount } from '@renderer/features/bots/bot-tasks'
import { entryToInboxItem, isEntryWaiting } from './inbox-model'
import { frontStep, overviewRows, runningJobs, taskSteps } from './model'

const NOW = new Date(2026, 11, 23, 15).getTime()

function step(id: string, state: TaskStepSummary['state']): TaskStepSummary {
  return {
    id,
    name: id,
    state,
    rounds: 1,
    agentId: null,
    sessionId: null,
    startedAt: null,
    endedAt: null,
  }
}

function task(id: string, overrides: Partial<TaskSummary>): TaskSummary {
  return {
    id,
    projectPath: '/repo',
    title: id,
    status: 'running',
    steps: [],
    needsYou: false,
    error: false,
    running: false,
    archivedAt: null,
    unread: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as TaskSummary
}

function session(id: string, overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id,
    title: id,
    projectPath: '/repo',
    status: 'ready',
    permissionCount: 0,
    origin: 'user',
    parentId: null,
    archivedAt: null,
    updatedAt: NOW,
    ...overrides,
  } as SessionSummary
}

function request(id: string, overrides: Partial<BotRequest>): BotRequest {
  return {
    id,
    botId: 'bot',
    title: id,
    status: 'running',
    createdAt: NOW - 60_000,
    updatedAt: NOW,
    startedAt: NOW - 50_000,
    endedAt: null,
    archivedAt: null,
    ...overrides,
  } as BotRequest
}

describe('what Overview counts (#963)', () => {
  it('puts a stuck workflow under needs-you, at the step it stopped at', () => {
    // Three branches met in one step, whose merge failed while a fourth still works.
    const stuck = task('stuck', {
      needsYou: true,
      needKinds: ['stuck'],
      error: true,
      running: true,
      steps: [step('build', 'done'), step('docs', 'running'), step('merge', 'error')],
    })
    const rows = overviewRows({ stuck, fine: task('fine', { running: true }) }, [])
    expect(rows.map((row) => [row.key, row.state])).toEqual([
      ['task:stuck', 'you'],
      ['task:fine', 'running'],
    ])
    expect(frontStep(taskSteps(stuck, (_id, name) => name))?.id).toBe('merge')
  })

  it('leaves a session that was cut off out of the running jobs', () => {
    const jobs = buildRunningNowTasks({
      tasks: { waits: task('waits', { needsYou: true, needKinds: ['person'] }) },
      sessionsById: {
        works: session('works', { status: 'running' }),
        cut: session('cut', { interrupted: { at: NOW, reason: 'restart' } }),
      },
      hostOfPath: () => null,
      sessionTitleOf: (summary) => summary.title ?? '',
      labels: {
        waitingNeedsYou: '',
        runningStep: '',
        startingStep: '',
        pausedStep: '',
        waitingBgStep: '',
        untitledRoutine: '',
        subSessionsRunning: String,
      },
    })
    expect(jobs.map((job) => job.targetId).sort()).toEqual(['cut', 'waits', 'works'])
    expect(runningJobs(jobs).map((job) => job.targetId)).toEqual(['works'])
  })

  it('leaves cancelled Bot work out of the count for today, as its list does', () => {
    const requests = [
      request('works', {}),
      request('done', { status: 'delivered', endedAt: NOW }),
      request('cancelled', { status: 'cancelled', endedAt: NOW }),
    ]
    expect(botTodayCount(botTaskLists(requests, NOW), NOW)).toBe(2)
  })

  it('does not count notice-only project_mcp cards as waiting in the inbox', () => {
    const base: ProjectMcpEntry = {
      kind: 'project_mcp',
      id: 'pmcp-1',
      servers: [{ name: 'local-tool', target: 'npx tool' }],
      decision: null,
      after: null,
    }
    const noticeOnly: ProjectMcpEntry = { ...base, id: 'pmcp-notice', notice: true }
    const decided: ProjectMcpEntry = { ...base, id: 'pmcp-decided', decision: 'skip' }
    const summary = session('s-1', { agentId: 'claude-code' })

    expect(isEntryWaiting(noticeOnly)).toBe(false)
    expect(entryToInboxItem(noticeOnly, summary, NOW)).toBeNull()
    expect(isEntryWaiting(base)).toBe(true)
    expect(entryToInboxItem(base, summary, NOW)?.entryId).toBe('pmcp-1')
    expect(isEntryWaiting(decided)).toBe(false)
  })

  it('hides JSON rawInput values for execute and delete tools in inbox titles', () => {
    const perm: PendingPermission = {
      requestId: 'req-1',
      options: [
        { id: 'allow', name: 'Allow once', kind: 'allow_once' },
        { id: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const summary = session('s-2', { agentId: 'claude-code' })
    const makeTool = (overrides: Partial<ToolEntry>): ToolEntry => ({
      kind: 'tool',
      id: 'tool-1',
      title: 'Run vault_lookup',
      toolKind: 'execute',
      status: 'pending',
      content: [],
      locations: [],
      permission: perm,
      permissionResult: null,
      ...overrides,
    })

    const execSecret = entryToInboxItem(
      makeTool({ rawInput: '{"secret":"top-secret"}' }),
      summary,
      NOW,
    )
    expect(execSecret?.title).toBe('vault_lookup')
    expect(execSecret?.title).not.toContain('top-secret')
    expect(execSecret?.monoTitle).toBe(false)

    const execSummary = entryToInboxItem(
      makeTool({
        id: 'tool-2',
        rawInput: '{"secret":"top-secret","toolSummary":"Check signing key"}',
      }),
      summary,
      NOW,
    )
    expect(execSummary?.title).toBe('Check signing key')
    expect(execSummary?.title).not.toContain('top-secret')

    const deleteSecret = entryToInboxItem(
      makeTool({
        id: 'tool-3',
        toolKind: 'delete',
        title: 'delete_credential',
        rawInput: '{"secret":"top-secret"}',
      }),
      summary,
      NOW,
    )
    expect(deleteSecret?.title).toBe('delete_credential')
    expect(deleteSecret?.title).not.toContain('top-secret')

    const shellCmd = entryToInboxItem(
      makeTool({ id: 'tool-4', title: 'Bash', rawInput: 'pnpm test' }),
      summary,
      NOW,
    )
    expect(shellCmd?.title).toBe('pnpm test')
    expect(shellCmd?.monoTitle).toBe(true)
  })
})
