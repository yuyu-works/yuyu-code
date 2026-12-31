import { Activity } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { AgentId, PlanEntry, PlanItem, SessionStatus, ThreadState } from '@shared/thread'
import { PlanChip } from '@renderer/features/session/plan-chip'
import { VisitContext } from '@renderer/features/split/pane-context'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { mountGuard, seedStores, settle } from './fixtures'

const SESSION_ID = 'plan-smoke-session'
const PROJECT_PATH = '/Users/me/code/app'
const NOW = 1_770_000_000_000

let guard: ReturnType<typeof mountGuard>

function makeSummary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    agentId: 'claude-code' as AgentId,
    projectPath: PROJECT_PATH,
    scratch: false,
    title: `Session ${id}`,
    status: 'ready',
    attention: 'none',
    permissionCount: 0,
    createdAt: NOW - 600_000,
    updatedAt: NOW - 60_000,
    parentId: null,
    origin: 'user',
    routine: null,
    description: null,
    missing: false,
    branch: 'main',
    pr: null,
    cache: null,
    model: null,
    pinnedAt: null,
    archivedAt: null,
    acpSessionId: `acp-${id}`,
    ...overrides,
  }
}

function seedPlanSession({
  status,
  items,
  children = [],
  lastTurnEndedAt,
}: {
  status: SessionStatus
  items: PlanItem[]
  children?: SessionSummary[]
  lastTurnEndedAt?: number
}) {
  const plan: PlanEntry = {
    kind: 'plan',
    id: 'plan-1',
    items,
    updatedAt: NOW - 30_000,
  }
  const parent = makeSummary(SESSION_ID, {
    status,
    attention: status === 'awaiting_permission' ? 'permission' : 'none',
    permissionCount: status === 'awaiting_permission' ? 1 : 0,
    lastTurn:
      lastTurnEndedAt === undefined
        ? null
        : { reason: 'cancelled', endedAt: lastTurnEndedAt, workedMs: 180_000 },
  })
  useSessionsStore.setState((s) => {
    const byId: Record<string, SessionSummary> = { ...s.byId, [SESSION_ID]: parent }
    for (const child of children) byId[child.id] = child
    return { byId }
  })

  const state: ThreadState = {
    session: {
      id: SESSION_ID,
      agentId: 'claude-code' as AgentId,
      projectPath: PROJECT_PATH,
      acpSessionId: `acp-${SESSION_ID}`,
      status,
      title: 'Fix checkout total',
      config: [],
      commands: [],
      usage: null,
      error: null,
      turnStartedAt:
        status === 'running' || status === 'awaiting_permission' ? NOW - 120_000 : null,
      turnStartUsed: null,
      createdAt: NOW - 600_000,
      updatedAt: NOW - 30_000,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
    },
    order: ['user-1', 'plan-1'],
    byId: {
      'user-1': {
        kind: 'user',
        id: 'user-1',
        content: [{ type: 'text', text: 'Fix checkout rounding' }],
        at: NOW - 600_000,
      },
      'plan-1': plan,
    },
  }

  useThreadsStore.setState((s) => ({
    replicas: {
      ...s.replicas,
      [SESSION_ID]: {
        state,
        seq: 1,
        status: 'ready',
        error: null,
        older: null,
        loadingOlder: false,
        olderFailure: null,
        gap: null,
        plan: null,
        writingStalled: false,
      },
    },
  }))
}

async function openPlanPopover(status: SessionStatus) {
  const view = render(<PlanChip sessionId={SESSION_ID} status={status} />, guard.rootOptions)
  await settle()
  const trigger = document.querySelector<HTMLButtonElement>('button.ks-plan-chip')
  expect(trigger).not.toBeNull()
  act(() => {
    fireEvent.click(trigger!)
  })
  await settle()
  const body = document.querySelector<HTMLElement>('[data-testid="plan-popover-body"]')
  expect(body).not.toBeNull()
  return { view, trigger: trigger!, body: body! }
}

// yuyu: the header keeps the segmented ring and AgentTrail chosen on Dec 19.
const stepStates = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>('.ks-plan-trail .ui-atrc__step'),
    (el) => el.dataset.state,
  )

const ring = (trigger: HTMLElement) => trigger.querySelector<SVGElement>('.ks-plan-ring')!

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  await settle()
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  guard.restore()
})

describe('Plan popover render smoke', () => {
  it('opens a running plan with linked sub-sessions across step states', async () => {
    const kids = [
      makeSummary('sub-done-old', {
        parentId: SESSION_ID,
        origin: 'subagent',
        agentId: 'codex' as AgentId,
        title: 'Scan rounding callers',
        status: 'ready',
        createdAt: NOW - 300_000,
        updatedAt: NOW - 200_000,
      }),
      makeSummary('sub-wait', {
        parentId: SESSION_ID,
        origin: 'subagent',
        title: 'Patch refund API',
        status: 'awaiting_permission',
        attention: 'permission',
        permissionCount: 1,
      }),
      makeSummary('sub-fail', {
        parentId: SESSION_ID,
        origin: 'subagent',
        agentId: 'codex' as AgentId,
        title: 'Recalculate last month',
        status: 'failed',
        attention: 'error',
      }),
      makeSummary('sub-run', {
        parentId: SESSION_ID,
        origin: 'subagent',
        title: 'Check invoice totals',
        status: 'running',
      }),
      makeSummary('sub-bg', {
        parentId: SESSION_ID,
        origin: 'subagent',
        title: 'Watch integration logs',
        status: 'ready',
        stillRunning: { subagents: 0, commands: 1, reportsBack: false },
      }),
      makeSummary('sub-done', {
        parentId: SESSION_ID,
        origin: 'subagent',
        title: 'Verify tax rules',
        status: 'ready',
        createdAt: NOW - 240_000,
        updatedAt: NOW - 120_000,
      }),
    ]
    seedPlanSession({
      status: 'running',
      children: kids,
      items: [
        { content: 'Reproduce the extra cent', priority: 'high', status: 'completed' },
        {
          content: 'Find where it rounds',
          priority: 'high',
          status: 'completed',
          sessionIds: ['sub-done-old'],
        },
        {
          content: 'Check invoices and refunds',
          priority: 'medium',
          status: 'in_progress',
          sessionIds: ['sub-wait', 'sub-fail', 'sub-run', 'sub-bg', 'sub-done'],
        },
        { content: 'Run the full test suite', priority: 'low', status: 'pending' },
      ],
    })

    const { trigger, body } = await openPlanPopover('running')
    expect(trigger.dataset.tone).toBe('running')
    expect(ring(trigger).dataset.tone).toBe('running')
    expect(stepStates(body)).toEqual(['done', 'done', 'running', 'pending'])
    expect(
      Array.from(ring(trigger).querySelectorAll('[data-status]'), (el) =>
        el.getAttribute('data-status'),
      ),
    ).toEqual(['completed', 'completed', 'in_progress', 'pending'])
    // yuyu: each branch opens independently, with all five linked sessions on the running step.
    const active = body.querySelector('[data-state="running"].ui-atrc__step')!
    const toggle = active.querySelector<HTMLButtonElement>('button.ui-atrc__row')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(active.querySelectorAll('.ui-atrc__subbtn')).toHaveLength(5)
    const labels = Array.from(active.querySelectorAll('.ui-atrc__subbtn'), (button) =>
      button.getAttribute('aria-label'),
    )
    expect(labels).toContainEqual(expect.stringMatching(/Patch refund API.*Needs approval/))
    expect(labels).toContainEqual(expect.stringMatching(/Recalculate last month.*Failed/))
    act(() => void fireEvent.click(toggle))
    await settle()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const earlier = body.querySelector<HTMLButtonElement>(
      '[data-state="done"] button.ui-atrc__row',
    )!
    expect(earlier.getAttribute('aria-expanded')).toBe('false')
    act(() => void fireEvent.click(earlier))
    await settle()
    expect(earlier.getAttribute('aria-expanded')).toBe('true')
    expect(
      earlier.closest('.ui-atrc__step')?.querySelector('.ui-atrc__subbtn')?.textContent,
    ).toContain('Scan rounding callers')
  })

  it('opens a waiting plan with approval state on chip, ring and row', async () => {
    seedPlanSession({
      status: 'awaiting_permission',
      items: [
        { content: 'Reproduce the extra cent', priority: 'high', status: 'completed' },
        { content: 'Check invoices and refunds', priority: 'medium', status: 'in_progress' },
        { content: 'Run the full test suite', priority: 'low', status: 'pending' },
      ],
    })

    const { trigger, body } = await openPlanPopover('awaiting_permission')
    expect(trigger.dataset.tone).toBe('waiting')
    expect(trigger.getAttribute('aria-label')).toContain('Needs approval')
    expect(ring(trigger).dataset.tone).toBe('waiting')
    expect(stepStates(body)).toEqual(['done', 'waiting', 'pending'])
    const waiting = body.querySelector('.ui-atrc__step[data-state="waiting"]')
    expect(body.querySelector('.ks-plan-trail ol')).not.toBeNull()
    expect(body.querySelectorAll('li.ui-atrc__step')).toHaveLength(3)
    expect(waiting?.querySelector('.ui-atrc__badge')?.textContent).toBe('Needs approval')
    expect(waiting?.querySelector('.ui-atrc__mark')?.getAttribute('data-kind')).toBe('waiting')
  })

  it('opens a stopped plan without a live timer and with the stop time', async () => {
    seedPlanSession({
      status: 'ready',
      lastTurnEndedAt: NOW - 12 * 60_000,
      items: [
        { content: 'Reproduce the extra cent', priority: 'high', status: 'completed' },
        { content: 'Check invoices and refunds', priority: 'medium', status: 'in_progress' },
        { content: 'Run the full test suite', priority: 'low', status: 'pending' },
      ],
    })

    const { trigger, body } = await openPlanPopover('ready')
    expect(trigger.dataset.tone).toBe('ended')
    expect(ring(trigger).dataset.tone).toBe('ended')
    expect(stepStates(body)).toEqual(['done', 'pending', 'pending'])
    expect(body.querySelector('.ui-atrc__note')?.textContent).toContain('Stopped')
    expect(body.querySelector('.ui-atrc__clock')).toBeNull()
    expect(ring(trigger).querySelector('.ks-plan-ring__dot')).toBeNull()
  })

  it('opens a completed plan while its turn finishes', async () => {
    seedPlanSession({
      status: 'running',
      items: [
        { content: 'Reproduce the extra cent', priority: 'high', status: 'completed' },
        { content: 'Find where it rounds', priority: 'high', status: 'completed' },
        { content: 'Run the full test suite', priority: 'low', status: 'completed' },
      ],
    })

    const { trigger, body } = await openPlanPopover('running')
    // yuyu: the turn keeps running while the completed ring and accessible label show completion.
    expect(trigger.dataset.tone).toBe('running')
    expect(trigger.getAttribute('aria-label')).toBe('Plan: all 3 steps done')
    expect(ring(trigger).querySelector('.ks-plan-ring__check')).not.toBeNull()
    expect(ring(trigger).querySelector('.ks-plan-ring__done')).not.toBeNull()
    expect(body.querySelectorAll('.ui-atrc__mark[data-kind="done"]')).toHaveLength(3)
    expect(stepStates(body)).toEqual(['done', 'done', 'done'])
  })

  it('opens a long plan (>8 steps) scrolled to the current step with completed steps visible', async () => {
    applyLanguage('zh-CN')
    seedPlanSession({
      status: 'running',
      items: Array.from({ length: 12 }, (_, i): PlanItem => ({
        content: `Step ${i + 1}`,
        priority: 'medium',
        status: i < 6 ? 'completed' : i === 6 ? 'in_progress' : 'pending',
      })),
    })

    // yuyu: long plans scroll to the first unfinished step and retain every row.
    const bounds = HTMLElement.prototype.getBoundingClientRect
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.matches('.ui-atrc__step[data-state="running"]'))
          return new DOMRect(0, 224, 200, 32)
        return bounds.call(this)
      })
    const { body } = await openPlanPopover('running').finally(() => rect.mockRestore())
    expect(stepStates(body)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'done',
      'running',
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
    ])
    const trail = body.querySelector<HTMLElement>('.ks-plan-trail')!
    expect(trail.scrollTop).toBe(224 - trail.clientHeight / 2)
    expect(trail.querySelector('.ui-atrc__step[aria-current="step"]')?.textContent).toContain(
      'Step 7',
    )
    expect(trail.querySelector('.ui-atrc__step')?.textContent).toContain('Step 1')
  })

  it('keeps an ended main turn active while an in-progress step sub-session runs or waits', async () => {
    applyLanguage('zh-CN')
    const subRunning = makeSummary('sub-active', {
      parentId: SESSION_ID,
      origin: 'subagent',
      agentId: 'codex' as AgentId,
      title: '看发票怎么算总价',
      status: 'running',
    })
    const finishedFailed = makeSummary('sub-done-err', {
      parentId: SESSION_ID,
      origin: 'subagent',
      title: '复现旧订单',
      status: 'failed',
      attention: 'error',
    })
    seedPlanSession({
      status: 'ready',
      lastTurnEndedAt: NOW - 11 * 60_000,
      children: [finishedFailed, subRunning],
      items: [
        {
          content: '复现差一分钱的订单',
          priority: 'high',
          status: 'completed',
          sessionIds: ['sub-done-err'],
        },
        {
          content: '检查发票和退款',
          priority: 'medium',
          status: 'in_progress',
          sessionIds: ['sub-active'],
        },
        { content: '跑一遍全部测试', priority: 'low', status: 'pending' },
      ],
    })

    const { trigger, body } = await openPlanPopover('ready')
    expect(trigger.dataset.tone).toBe('running')
    expect(ring(trigger).dataset.tone).toBe('running')
    expect(stepStates(body)).toEqual(['done', 'running', 'pending'])
    const child = () => body.querySelector('.ui-atrc__step[data-state="running"] .ui-atrc__subbtn')
    expect(child()?.textContent).toContain('运行中')
    expect(child()?.textContent).not.toContain('停下')
    expect(child()?.textContent).not.toContain('出错')

    act(() => {
      useSessionsStore.setState((s) => ({
        byId: {
          ...s.byId,
          'sub-active': {
            ...subRunning,
            status: 'awaiting_permission',
            attention: 'permission',
            permissionCount: 1,
          },
        },
      }))
    })
    await settle()

    expect(trigger.dataset.tone).toBe('running')
    expect(ring(trigger).dataset.tone).toBe('running')
    expect(stepStates(body)).toEqual(['done', 'running', 'pending'])
    expect(child()?.textContent).toContain('等你确认')
    expect(child()?.getAttribute('aria-label')).toContain('等你确认')
    expect(child()?.textContent).toContain('看发票怎么算总价')
  })

  it('drops stale step text and completed chips cleanly across kept-session Activity hide/reveal cycles', async () => {
    applyLanguage('zh-CN')
    seedPlanSession({
      status: 'running',
      items: [
        { content: '核对反馈与版本', priority: 'high', status: 'completed' },
        { content: '采集运行基线', priority: 'high', status: 'completed' },
        { content: '追踪性能瓶颈', priority: 'high', status: 'in_progress' },
        { content: '编制优化与验收方案', priority: 'medium', status: 'pending' },
      ],
    })

    const view = render(
      <Activity mode="visible">
        <VisitContext value={0}>
          <PlanChip sessionId={SESSION_ID} status="running" />
        </VisitContext>
      </Activity>,
      guard.rootOptions,
    )
    await settle()

    const stepTexts = () =>
      [...document.querySelectorAll('.ks-plan-chip__text > span')].map((el) => el.textContent)
    expect(stepTexts()).toEqual(['追踪性能瓶颈'])

    // Hide in a kept-session Activity slot while step 3 finishes and step 4 begins.
    view.rerender(
      <Activity mode="hidden">
        <VisitContext value={null}>
          <PlanChip sessionId={SESSION_ID} status="running" />
        </VisitContext>
      </Activity>,
    )
    await settle()

    act(() => {
      seedPlanSession({
        status: 'running',
        items: [
          { content: '核对反馈与版本', priority: 'high', status: 'completed' },
          { content: '采集运行基线', priority: 'high', status: 'completed' },
          { content: '追踪性能瓶颈', priority: 'high', status: 'completed' },
          { content: '编制优化与验收方案', priority: 'medium', status: 'in_progress' },
        ],
      })
    })
    await settle()

    // Reveal on the next visit: only the current step text renders, never a zombie previous step.
    view.rerender(
      <Activity mode="visible">
        <VisitContext value={1}>
          <PlanChip sessionId={SESSION_ID} status="running" />
        </VisitContext>
      </Activity>,
    )
    await waitFor(() => {
      expect(stepTexts()).toEqual(['编制优化与验收方案'])
    })

    // A live step change while visible still settles cleanly to the new step alone.
    act(() => {
      seedPlanSession({
        status: 'running',
        items: [
          { content: '核对反馈与版本', priority: 'high', status: 'completed' },
          { content: '采集运行基线', priority: 'high', status: 'completed' },
          { content: '追踪性能瓶颈', priority: 'high', status: 'completed' },
          { content: '编制优化与验收方案', priority: 'medium', status: 'completed' },
          { content: '收尾与回归检查', priority: 'low', status: 'in_progress' },
        ],
      })
    })
    await waitFor(() => {
      expect(stepTexts()).toEqual(['收尾与回归检查'])
    })

    // Hide again while the plan finishes and the turn ends; on reveal, the chip is gone.
    view.rerender(
      <Activity mode="hidden">
        <VisitContext value={null}>
          <PlanChip sessionId={SESSION_ID} status="running" />
        </VisitContext>
      </Activity>,
    )
    await settle()

    act(() => {
      seedPlanSession({
        status: 'ready',
        items: [
          { content: '核对反馈与版本', priority: 'high', status: 'completed' },
          { content: '采集运行基线', priority: 'high', status: 'completed' },
          { content: '追踪性能瓶颈', priority: 'high', status: 'completed' },
          { content: '编制优化与验收方案', priority: 'medium', status: 'completed' },
          { content: '收尾与回归检查', priority: 'low', status: 'completed' },
        ],
      })
    })
    await settle()

    view.rerender(
      <Activity mode="visible">
        <VisitContext value={2}>
          <PlanChip sessionId={SESSION_ID} status="ready" />
        </VisitContext>
      </Activity>,
    )
    await waitFor(() => {
      expect(document.querySelector('[data-testid="plan-chip-trigger"]')).toBeNull()
    })
  })
})
