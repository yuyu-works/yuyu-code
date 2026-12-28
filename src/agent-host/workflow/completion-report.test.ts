import { describe, expect, it } from 'vitest'
import type { RoundView, TaskView } from '@shared/workflow'
import { formatWorkflowCompletionReport } from './completion-report'

describe('the report of an ended workflow', () => {
  const view = (deliverables: number) =>
    ({
      id: 'task-1',
      title: 'Export audit',
      workflowName: 'Audit',
      status: 'done',
      workflow: {
        steps: Array.from({ length: 60 }, (_, i) => ({ id: `s${i}`, name: `Step ${i}` })),
      },
      steps: [],
      pins: {},
      rounds: [],
      deliverables: Array.from({ length: deliverables }, (_, i) => ({
        kind: 'file',
        path: `out/${i}.md`,
        title: `File ${i}`,
        detail: 'd'.repeat(200),
      })),
    }) as unknown as TaskView

  const step = (stepName: string, note: string, latestReply: string) => ({
    round: { stepId: 's1', outcome: 'passed', note, sessionId: 'c1' } as unknown as RoundView,
    stepName,
    agentName: null,
    latestReply,
  })

  it('has a limit, and keeps each result, what was made and where to read the rest', () => {
    const report = formatWorkflowCompletionReport(view(400), [
      step('Check the menu', `Menu ${'n'.repeat(100_000)}`, `Seen ${'r'.repeat(20_000)}`),
      step('Check the keys', `Keys ${'n'.repeat(100_000)}`, `Tried ${'r'.repeat(20_000)}`),
    ])
    expect(report.length).toBeLessThanOrEqual(16_000)
    for (const kept of ['Menu nnn', 'Seen rrr', 'Keys nnn', 'Tried rrr', 'File 0 (out/0.md)']) {
      expect(report).toContain(kept)
    }
    expect(report).toContain('get_session(id: "c1")')
    expect(report).toContain('get_task(task_id: "task-1")')

    const parallel = Array.from({ length: 40 }, (_, i) =>
      step(`Check ${i}`, 'n'.repeat(5_000), 'r'.repeat(5_000)),
    )
    const many = formatWorkflowCompletionReport(view(400), parallel)
    expect(many.length).toBeLessThanOrEqual(16_000)
    expect(many).toContain('- Check 39 (outcome: passed')
    expect(many).toContain('- And 30 more.')
  })

  it('leaves a report of a usual length as it is', () => {
    const report = formatWorkflowCompletionReport(view(2), [
      step('Check the menu', 'Works.', 'r'.repeat(8_000)),
    ])
    expect(report).toContain('Step note: Works.')
    expect(report).toContain('r'.repeat(8_000))
    expect(report).toContain('File 1 (out/1.md)')
    expect(report).not.toContain('truncated')
  })
})
