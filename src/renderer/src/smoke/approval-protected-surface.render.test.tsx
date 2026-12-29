import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotDeliveryStep } from '@shared/bot-delivery'
import type { BotDeliveryEntry as BotDeliveryEntryModel, ThreadEntry } from '@shared/thread'
import type { WorkflowSuggestion } from '@shared/workflow'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotDeliveryEntry } from '@renderer/features/session/entries/bot-delivery-entry'
import { WorkflowSuggestionCard } from '@renderer/features/session/entries/suggestion-card'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { useSettingsStore } from '@renderer/stores/settings'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'protected-surface-cards'

function keepTrustInKettuLook(on: boolean): void {
  const { settings } = useSettingsStore.getState()
  useSettingsStore.setState({
    settings: { ...settings, appearance: { ...settings.appearance, trustInKettuLook: on } },
  })
}

function seedEntry(entry: ThreadEntry): void {
  useThreadsStore.setState({
    replicas: {
      [SESSION]: {
        status: 'ready',
        error: null,
        older: null,
        loadingOlder: false,
        olderFailure: null,
        gap: null,
        plan: null,
        state: {
          order: [entry.id],
          byId: { [entry.id]: entry },
          session: {
            id: SESSION,
            agentId: 'claude-code',
            projectPath: '/Users/me/code/app',
            status: 'ready',
            origin: 'user',
            parentId: null,
            title: SESSION,
            commands: [],
            config: [],
            queue: [],
            turnStartedAt: null,
          },
        },
      },
    },
  } as never)
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  keepTrustInKettuLook(true)
  await settle()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useThreadsStore.setState({ replicas: {} })
  keepTrustInKettuLook(false)
})

describe('Protected surface isolation on delivery and workflow suggestion cards', () => {
  async function renderDelivery(base: string, steps: BotDeliveryStep[] = [], stoppedAt?: number) {
    const entry: BotDeliveryEntryModel = {
      kind: 'bot_delivery',
      id: 'delivery-1',
      botId: 'bot-1',
      requestId: 'req-1',
      title: 'Fix login bug',
      projectName: 'app',
      projectPath: '/Users/me/code/app',
      targetHostId: null,
      branch: 'fix/login',
      sessionId: 'work-1',
      delivery: {
        summary: 'Fixed token refresh race',
        checks: [{ name: 'typecheck', ok: true }],
        checksMs: 1200,
        rule: null,
        steps,
        base,
        added: 12,
        removed: 3,
        files: 2,
        reportedAt: 1,
        ...(stoppedAt ? { stoppedAt, rule: 'Open a PR and merge after CI' } : {}),
      },
      after: null,
    }
    seedEntry(entry)
    const { container } = render(
      <TooltipProvider>
        <BotDeliveryEntry sessionId={SESSION} entryId={entry.id} />
      </TooltipProvider>,
    )
    await settle()
    return { container, card: queryProtectedEntryControl(entry.id, '.ks-botcard')! }
  }

  it('renders DeliveryCard actions inside a protected shadow root', async () => {
    const { container } = await renderDelivery('main')

    // Main light DOM must not expose the action buttons directly when isolated.
    expect(container.querySelector('.ks-botdl__acts')).toBeNull()
    const acts = queryProtectedEntryControl('delivery-1', '.ks-botdl__acts')
    expect(acts).not.toBeNull()
    expect(acts?.textContent).toContain('Discard')
    expect(acts?.textContent).toContain('Merge')
  })

  it('marks a stopped PR inside the protected card without offering another PR', async () => {
    const { card, container } = await renderDelivery(
      'dev',
      [
        { kind: 'push', state: 'done' },
        { kind: 'pr', state: 'done', pr: 42 },
        { kind: 'ci', state: 'failed', passed: 8, total: 10 },
        { kind: 'merge', state: 'todo', into: 'dev' },
        { kind: 'cleanup', state: 'todo' },
      ],
      2000,
    )
    expect(container.querySelector('.ks-botdl__acts')).toBeNull()
    expect(card.hasAttribute('data-attn')).toBe(true)
    const controls = within(card)
    expect(controls.queryByRole('button', { name: /Push and open PR/i })).toBeNull()
    expect(controls.getByRole('button', { name: /Merge into dev/i })).toBeTruthy()
    expect(controls.getByRole('button', { name: /Discard/i })).toBeTruthy()
  })

  function pressEnter(button: HTMLButtonElement) {
    expect(button.tabIndex).toBe(0)
    act(() => button.focus())
    expect((button.getRootNode() as ShadowRoot).activeElement).toBe(button)
    // happy-dom does not synthesize the native click for an unhandled Enter.
    if (fireEvent.keyDown(button, { key: 'Enter', composed: true })) {
      fireEvent.click(button, { detail: 0 })
    }
  }

  async function checkTarget(card: HTMLElement, section: string, target: string, context?: string) {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const short = target.slice(0, 7)
    const row = card.querySelector(section)!
    expect(row.textContent).toContain(`Merge into ${short}`)
    expect(card.textContent).not.toContain(target.slice(0, 8))
    const selector = 'button[aria-haspopup="dialog"]'
    expect(card.querySelectorAll(selector)).toHaveLength(context ? 2 : 1)
    const trigger = row.querySelector<HTMLButtonElement>(selector)!
    expect(trigger.getAttribute('aria-label')).toContain(short)
    if (context) {
      expect(trigger.getAttribute('aria-label')).toContain(context)
      expect(trigger.title).toContain(context)
    }
    pressEnter(trigger)
    await settle()

    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // The popover shares the card's shadow root but sits outside the card.
    const details = (card.getRootNode() as ShadowRoot).querySelector('[role="dialog"]')!
    if (context) {
      expect(details.getAttribute('aria-label')).toContain(context)
      expect(details.textContent).toContain(context)
    }
    expect(details.textContent).toContain(target)
    expect(write).not.toHaveBeenCalled()
    pressEnter(details.querySelector<HTMLButtonElement>('button[aria-label="Copy commit id"]')!)
    await settle()
    expect(write).toHaveBeenCalledExactlyOnceWith(target)
  }

  const sha1 = 'aB345678'.repeat(5)
  const sha256 = 'fedcBA98'.repeat(8)

  it('reveals and copies the full 40-character merge base by keyboard', async () => {
    const { card } = await renderDelivery(sha1)
    await checkTarget(card, '.ks-botdl__acts', sha1)
  })

  it('reveals and copies the 64-character target recorded on the merge step', async () => {
    const { card } = await renderDelivery('main', [{ kind: 'merge', state: 'done', into: sha256 }])
    await checkTarget(card, '.ks-botdl__steps', sha256)
  })

  it('offers one copy action when the failed merge step falls back to the base', async () => {
    const { card } = await renderDelivery(sha1, [{ kind: 'merge', state: 'failed' }])
    await checkTarget(card, '.ks-botdl__steps', sha1)
  })

  const into = sha1.slice(0, -1) + '0'
  it.each([
    ['Original merge target', '.ks-botdl__steps', into],
    ['Retry merge target', '.ks-botdl__acts', sha1],
  ])('identifies and copies the %s when both targets share a prefix', async (context, row, id) => {
    const { card } = await renderDelivery(sha1, [{ kind: 'merge', state: 'failed', into }])
    await checkTarget(card, row, id, context)
  })

  it('renders WorkflowSuggestionCard approval controls inside a protected shadow root', async () => {
    const card: WorkflowSuggestion = {
      id: 'suggest-1',
      sessionId: SESSION,
      purpose: 'start',
      source: { kind: 'library', workflowId: 'wf-1' },
      workflow: {
        format: 2,
        name: 'Ship Feature',
        description: 'Implement and verify',
        locales: {},
        sendBackLimit: 2,
        steps: [
          {
            id: 'build',
            name: 'Build',
            prompt: 'Build the feature',
            by: 'agent',
            handIn: 'note',
            outcomes: [{ name: 'done', to: [], end: 'done', limit: null }],
            youReview: false,
            hint: null,
            reviewOf: [],
            tools: { mcp: [], skills: [] },
          },
        ],
      },
      hash: 'hash-1',
      approves: true,
      task: 'Implement dark mode',
      title: 'Dark mode',
      agentId: 'claude-code',
      tools: [],
      facts: { pastMs: null, runs: 0, worktree: false },
      answer: { kind: 'waiting' },
      createdAt: 1,
    }
    const { container } = render(
      <TooltipProvider>
        <div data-entry-id="wf-entry-1">
          <WorkflowSuggestionCard card={card} hostId={null} agent="Claude" />
        </div>
      </TooltipProvider>,
    )
    await settle()

    expect(container.querySelector('.ui-apc__approve')).toBeNull()
    const approve = queryProtectedEntryControl('wf-entry-1', '.ui-apc__approve')
    expect(approve).not.toBeNull()
  })
  it('wraps DeliveryCard project path, branch, merge step, and merge target button instead of truncating', async () => {
    const longBranch = 'feat/very-long-release-branch-name-that-must-wrap-completely'
    const longBase = 'release/2026-q4-customer-production-target-branch'
    const projectPath = '/Users/me/code/enterprise-customer-billing-service'
    const entry: BotDeliveryEntryModel = {
      kind: 'bot_delivery',
      id: 'delivery-wrap-1',
      botId: 'bot-1',
      requestId: 'req-wrap-1',
      title: 'Ship billing fix',
      projectName: 'enterprise-customer-billing-service',
      projectPath,
      targetHostId: null,
      branch: longBranch,
      sessionId: 'work-wrap-1',
      delivery: {
        summary: 'Fixed rounding edge case',
        checks: [{ name: 'typecheck', ok: true }],
        checksMs: 800,
        rule: 'Push and merge into release',
        steps: [
          { kind: 'push', state: 'done' },
          { kind: 'merge', state: 'failed', into: longBase },
        ],
        base: longBase,
        added: 5,
        removed: 2,
        files: 1,
        reportedAt: 1,
      },
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <BotDeliveryEntry sessionId={SESSION} entryId={entry.id} />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl(entry.id, '.ks-botcard')!
    expect(card).not.toBeNull()
    const meta = card.querySelector('.ks-botdl__meta')!
    expect(meta.textContent).toContain(projectPath)
    expect(meta.textContent).toContain(longBranch)
    expect(meta.querySelector('.truncate')).toBeNull()

    const steps = card.querySelector('.ks-botdl__steps')!
    expect(steps.textContent).toContain(longBase)
    expect(steps.querySelector('.truncate')).toBeNull()

    const acts = card.querySelector('.ks-botdl__acts')!
    expect(acts.textContent).toContain(longBase)
    expect(acts.querySelector('.truncate')).toBeNull()
    expect(card.querySelector('button[aria-haspopup="dialog"]')).toBeNull()
  })
})
