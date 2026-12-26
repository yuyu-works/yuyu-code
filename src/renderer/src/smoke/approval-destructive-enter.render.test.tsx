import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BotChangeEntry as BotChangeEntryModel,
  BotSshAccessEntry as BotSshAccessEntryModel,
  PermissionOption,
  RoutineChangeEntry as RoutineChangeEntryModel,
  SshAccessEntry as SshAccessEntryModel,
  SshExecEntry as SshExecEntryModel,
  ThreadEntry,
  ToolEntry,
} from '@shared/thread'
import type { TaskView } from '@shared/workflow'
import { ApprovalCard } from '@renderer/components/affect/approval-card'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { NeedCards } from '@renderer/features/tasks/needs'
import { isMac } from '@renderer/lib/platform'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { BotChangeEntry } from '@renderer/features/session/entries/bot-change-entry'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { RoutineChangeEntry } from '@renderer/features/session/entries/routine-change-entry'
import { SshAccessEntry } from '@renderer/features/session/entries/ssh-access-entry'
import { SshExecEntry } from '@renderer/features/session/entries/ssh-exec-entry'
import { SessionView } from '@renderer/features/session/session-view'
import { pressWaitingCard } from '@renderer/features/session/waiting-card'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useViewStore } from '@renderer/stores/view'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

function pressKey(key: 'enter' | 'confirm' | 'escape'): boolean {
  let handled = false
  act(() => {
    handled = pressWaitingCard(SESSION, key, false)
  })
  return handled
}

const SESSION = 'destructive-enter'

const OPTIONS: PermissionOption[] = [
  { id: 'once', name: 'Allow once', kind: 'allow_once' },
  { id: 'deny', name: 'Deny', kind: 'reject_once' },
]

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
            status: 'awaiting_permission',
            origin: 'user',
            parentId: null,
            title: SESSION,
            commands: [],
            config: [],
            queue: [],
            turnStartedAt: 1,
          },
        },
      },
    },
  } as never)
}

const { kettu } = window
let calls: { method: string; params: unknown }[]

beforeEach(async () => {
  await applyLanguage('en')
  calls = []
  const answerMethods = new Set([
    'permissions.respond',
    'sessions.answerSshExec',
    'sessions.answerSshRollout',
    'sessions.answerSshAccess',
    'routines.answerChange',
    'bots.answerChange',
    'sessions.answerBotSshAccess',
    'tasks.review',
  ])
  const request = (method: string, params: unknown) => {
    if (!answerMethods.has(method)) return new Promise(() => {})
    calls.push({ method, params })
    if (method === 'tasks.review') {
      return Promise.resolve({ id: 'task-rev-1', status: 'running', needs: [], rounds: [] })
    }
    return Promise.resolve(undefined)
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
    }),
  })
  seedStores()
  await settle()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useThreadsStore.setState({ replicas: {} })
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('Destructive approval keyboard guard', () => {
  it('blocks bare Enter on destructive tool permissions and requires confirm', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-dest',
      title: 'rm -rf /tmp/demo',
      toolKind: 'execute',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: 'rm -rf /tmp/demo',
      permission: { requestId: 'req-dest', options: OPTIONS, risk: 'destructive' },
      permissionResult: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    expect(pressKey('enter')).toBe(false)
    await settle()
    expect(calls).toEqual([])

    expect(pressKey('confirm')).toBe(true)
    await settle()
    expect(calls).toContainEqual({
      method: 'permissions.respond',
      params: { sessionId: SESSION, requestId: 'req-dest', optionId: 'once' },
    })
  })

  it('allows bare Enter on non-destructive tool permissions', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-safe',
      title: 'ls -la',
      toolKind: 'execute',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: 'ls -la',
      permission: { requestId: 'req-safe', options: OPTIONS, risk: 'safe' },
      permissionResult: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    expect(pressKey('enter')).toBe(true)
    await settle()
    expect(calls).toContainEqual({
      method: 'permissions.respond',
      params: { sessionId: SESSION, requestId: 'req-safe', optionId: 'once' },
    })
  })

  it('requires confirm on high-risk or production SSH exec approvals', async () => {
    const entry: SshExecEntryModel = {
      kind: 'ssh_exec',
      id: 'ssh-prod',
      targets: [
        {
          id: 'srv-1',
          alias: 'prod-1',
          endpoint: 'root@prod-1.example',
          tier: 'production',
        },
      ],
      command: 'systemctl restart nginx',
      hasProduction: true,
      highRiskMatches: [],
      defaultCanary: false,
      canaryTargetAlias: 'prod-1',
      fullAccessOverride: false,
      expiresAt: null,
      phase: 'pending_exec',
      outcome: null,
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <SshExecEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    expect(pressKey('enter')).toBe(false)
    await settle()
    expect(calls).toEqual([])

    expect(pressKey('confirm')).toBe(true)
    await settle()
    expect(calls).toContainEqual({
      method: 'sessions.answerSshExec',
      params: { sessionId: SESSION, entryId: 'ssh-prod', decision: 'run' },
    })
  })

  it('marks delete-routine and delete-bot cards destructive and blocks bare Enter', async () => {
    const routineEntry: RoutineChangeEntryModel = {
      kind: 'routine_change',
      id: 'routine-del',
      action: 'delete',
      routineId: 'r-1',
      routine: {
        name: 'Nightly',
        prompt: 'Check logs',
        schedule: { kind: 'every', minutes: 60, from: 0 },
        projectPath: '/Users/me/code/app',
        agentId: 'claude-code',
        model: null,
        effort: null,
        scope: { level: 'read', web: false },
        timeLimitMinutes: 15,
        enabled: true,
      },
      before: null,
      sessions: 2,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(routineEntry)
    render(
      <TooltipProvider>
        <RoutineChangeEntry sessionId={SESSION} entryId={routineEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    expect(
      queryProtectedEntryControl('routine-del', '.ui-prc[data-risk="destructive"]'),
    ).not.toBeNull()
    expect(pressKey('enter')).toBe(false)
    await settle()
    expect(calls).toEqual([])
    expect(pressKey('confirm')).toBe(true)
    await settle()
    expect(calls).toContainEqual({
      method: 'routines.answerChange',
      params: { sessionId: SESSION, entryId: 'routine-del', decision: 'confirm' },
    })

    cleanup()
    calls = []

    const botEntry: BotChangeEntryModel = {
      kind: 'bot_change',
      id: 'bot-del',
      action: 'delete',
      botId: 'bot-1',
      bot: {
        name: 'Ops Bot',
        handle: 'ops-bot',
        description: 'Handles ops',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'codex',
        model: null,
        effort: null,
        grants: [],
        targets: [],
        scope: { level: 'read', web: false },
        limits: {
          maxDaily: null,
          maxConcurrent: null,
          timeLimitMinutes: null,
          maxUnattendedRounds: null,
        },
      },
      before: null,
      sessions: 1,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(botEntry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={botEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    expect(queryProtectedEntryControl('bot-del', '.ui-prc[data-risk="destructive"]')).not.toBeNull()
    expect(pressKey('enter')).toBe(false)
    await settle()
    expect(calls).toEqual([])
    expect(pressKey('confirm')).toBe(true)
    await settle()
    expect(calls).toContainEqual({
      method: 'bots.answerChange',
      params: { sessionId: SESSION, entryId: 'bot-del', decision: 'confirm', keepSessions: true },
    })
  })

  it('ignores bare Enter from SessionView when focus is on a protected card button or card is destructive', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'tool-sv-dest',
      title: 'rm -rf /tmp/x',
      toolKind: 'execute',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: 'rm -rf /tmp/x',
      permission: { requestId: 'req-sv-dest', options: OPTIONS, risk: 'destructive' },
      permissionResult: null,
    }
    const base = useSessionsStore.getState().byId['waiting']!
    useSessionsStore
      .getState()
      .upsertMany([{ ...base, id: SESSION, permissionCount: 1, status: 'awaiting_permission' }])
    seedEntry(entry)
    useViewStore.setState((s) => ({ main: { ...s.main, kind: 'session' } as never }))
    render(
      <TooltipProvider>
        <SessionView sessionId={SESSION} />
      </TooltipProvider>,
    )
    await settle()

    act(() => void fireEvent.keyDown(document.body, { key: 'Enter' }))
    await settle()
    expect(calls).toEqual([])

    act(() => void fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true }))
    await settle()
    expect(calls).toContainEqual({
      method: 'permissions.respond',
      params: { sessionId: SESSION, requestId: 'req-sv-dest', optionId: 'once' },
    })
  })

  it('requires confirm on production/high-risk SshCanaryReviewCard, marks hidden output, and lets output expand without blocking continue', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(160)
    const entry: SshExecEntryModel = {
      kind: 'ssh_exec',
      id: 'ssh-canary-prod',
      targets: [
        {
          id: 'srv-1',
          alias: 'prod-1',
          endpoint: 'root@prod\u200B-1.example',
          tier: 'production',
        },
        {
          id: 'srv-2',
          alias: 'prod-2',
          endpoint: 'root@prod-2.example',
          tier: 'production',
        },
      ],
      command: 'systemctl reload nginx',
      hasProduction: true,
      highRiskMatches: [],
      defaultCanary: true,
      canaryTargetAlias: 'prod-1',
      fullAccessOverride: false,
      expiresAt: null,
      phase: 'pending_rollout',
      canaryResult: {
        serverId: 'srv-1',
        alias: 'prod-1',
        status: 'ok',
        exitCode: 0,
        durationMs: 120,
        stdout: 'ok \u202Ehidden\n'.repeat(30),
        stderr: '',
      },
      outcome: null,
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <SshExecEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const section = queryProtectedEntryControl('ssh-canary-prod', 'section')!
    expect(section.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(section.textContent).toContain('[U+200B]')
    expect(section.textContent).toContain('[U+202E]')

    // Output has an expand toggle button ("Show all").
    const expandBtn = [...section.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Show all'),
    )
    expect(expandBtn).toBeTruthy()

    // Bare Enter is blocked on production rollout.
    expect(pressKey('enter')).toBe(false)
    await settle()
    expect(calls).toEqual([])

    // Confirm continues immediately even while output is still folded (output does not gate allow).
    expect(pressKey('confirm')).toBe(true)
    await settle()
    expect(calls).toContainEqual({
      method: 'sessions.answerSshRollout',
      params: { sessionId: SESSION, entryId: 'ssh-canary-prod', decision: 'continue' },
    })
  })

  it('requires confirm on production SshAccessCard and wraps target chips', async () => {
    const entry: SshAccessEntryModel = {
      kind: 'ssh_access',
      id: 'ssh-acc-prod',
      targets: [
        {
          id: 'srv-1',
          alias: 'very-long-production-server-alias-name',
          endpoint: 'deploy@very-long-production-server.internal.example.com',
          tier: 'production',
        },
      ],
      requestedLevel: 'exec',
      reason: 'Check service',
      defaultDurationMinutes: 15,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <SshAccessEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const section = queryProtectedEntryControl('ssh-acc-prod', 'section')!
    const chip = [...section.querySelectorAll('span')].find((el) =>
      el.textContent?.includes('very-long-production-server.internal.example.com'),
    )!
    expect(chip.className).toContain('flex-wrap')
    expect(chip.className).toContain('max-w-full')

    expect(pressKey('enter')).toBe(false)
    await settle()
    expect(calls).toEqual([])

    expect(pressKey('confirm')).toBe(true)
    await settle()
    expect(calls).toContainEqual({
      method: 'sessions.answerSshAccess',
      params: {
        sessionId: SESSION,
        entryId: 'ssh-acc-prod',
        decision: 'allow',
        durationMinutes: 15,
      },
    })
  })

  it('blocks bare Enter on focused mod-enter button in SessionView (BotSshAccessEntry) while keeping Mod+Enter, mouse, Space, IME, and Deny', async () => {
    const MOD_ENTER: KeyboardEventInit = isMac
      ? { key: 'Enter', metaKey: true }
      : { key: 'Enter', ctrlKey: true }
    const pressFocusedBtn = (btn: HTMLButtonElement, init: KeyboardEventInit) => {
      btn.focus()
      const ev = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        composed: true,
        ...init,
      })
      act(() => {
        btn.dispatchEvent(ev)
        if (
          !ev.defaultPrevented &&
          !ev.isComposing &&
          !ev.metaKey &&
          !ev.ctrlKey &&
          !ev.altKey &&
          (ev.key === 'Enter' || ev.key === ' ')
        ) {
          btn.click()
        }
      })
      return ev
    }
    const entry: BotSshAccessEntryModel = {
      kind: 'bot_ssh_access',
      id: 'sess-bot-ssh-prod',
      botId: 'bot-1',
      botName: 'Ops Bot',
      serverId: 'srv-prod',
      alias: 'prod-api',
      endpoint: 'deploy@prod.example.com',
      production: true,
      current: 'none',
      level: 'exec',
      reason: 'Run migration',
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    const mountSession = async () => {
      cleanup()
      calls = []
      const base = useSessionsStore.getState().byId['waiting']!
      useSessionsStore
        .getState()
        .upsertMany([{ ...base, id: SESSION, permissionCount: 1, status: 'awaiting_permission' }])
      seedEntry(entry)
      useViewStore.setState((s) => ({ main: { ...s.main, kind: 'session' } as never }))
      render(
        <TooltipProvider>
          <SessionView sessionId={SESSION} />
        </TooltipProvider>,
      )
      await settle()
      return {
        allowBtn: queryProtectedEntryControl(
          entry.id,
          '.ui-prc__btn--primary',
        ) as HTMLButtonElement,
        denyBtn: queryProtectedEntryControl(entry.id, '.ui-prc__btn--deny') as HTMLButtonElement,
      }
    }

    const { allowBtn } = await mountSession()
    expect(allowBtn.getAttribute('data-confirm-key')).toBe('mod-enter')
    const bareEv = pressFocusedBtn(allowBtn, { key: 'Enter' })
    await settle()
    expect(bareEv.defaultPrevented).toBe(true)
    expect(calls).toEqual([])

    const imeEv = pressFocusedBtn(allowBtn, { key: 'Enter', isComposing: true })
    expect(imeEv.defaultPrevented).toBe(false)
    expect(calls).toEqual([])

    pressFocusedBtn(allowBtn, MOD_ENTER)
    await settle()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      method: 'sessions.answerBotSshAccess',
      params: { sessionId: SESSION, entryId: entry.id, decision: 'allow_once', level: 'exec' },
    })

    const m2 = await mountSession()
    pressFocusedBtn(m2.allowBtn, { key: ' ' })
    await settle()
    expect(calls).toHaveLength(1)

    const m3 = await mountSession()
    act(() => m3.allowBtn.click())
    await settle()
    expect(calls).toHaveLength(1)

    const m4 = await mountSession()
    const denyEv = pressFocusedBtn(m4.denyBtn, { key: 'Enter' })
    await settle()
    expect(denyEv.defaultPrevented).toBe(false)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      method: 'sessions.answerBotSshAccess',
      params: { sessionId: SESSION, entryId: entry.id, decision: 'decline' },
    })
  })

  it('blocks bare Enter on focused Task review approve button and on unprotected ApprovalCard while keeping Mod+Enter, mouse, Space, IME, and enter-mode buttons', async () => {
    const MOD_ENTER: KeyboardEventInit = isMac
      ? { key: 'Enter', metaKey: true }
      : { key: 'Enter', ctrlKey: true }
    const pressFocusedBtn = (btn: HTMLButtonElement, init: KeyboardEventInit) => {
      btn.focus()
      const ev = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        composed: true,
        ...init,
      })
      act(() => {
        btn.dispatchEvent(ev)
        if (
          !ev.defaultPrevented &&
          !ev.isComposing &&
          !ev.metaKey &&
          !ev.ctrlKey &&
          !ev.altKey &&
          (ev.key === 'Enter' || ev.key === ' ')
        ) {
          btn.click()
        }
      })
      return ev
    }
    const reviewView = {
      id: 'task-rev-1',
      title: 'Release check',
      projectPath: '/Users/me/code/app',
      status: 'running',
      createdAt: 1,
      updatedAt: 1,
      workflow: {
        id: 'wf-rev',
        name: 'Release',
        steps: [
          {
            id: 's-review',
            name: 'Review spec',
            by: 'agent',
            prompt: 'Write spec',
            outcomes: [{ name: 'ready', label: 'Ready', end: true }],
          },
        ],
      },
      rounds: [
        {
          id: 'r-review',
          stepId: 's-review',
          n: 1,
          state: 'review',
          outcome: 'ready',
          by: { agentId: 'claude-code' },
        },
      ],
      needs: [{ kind: 'review', stepId: 's-review', roundId: 'r-review' }],
    } as unknown as TaskView

    const mountReview = async () => {
      cleanup()
      calls = []
      render(
        <TooltipProvider>
          <NeedCards view={reviewView} />
        </TooltipProvider>,
      )
      await settle()
      const btn = getProtectedOverlayRoots()
        .map((r) => r.querySelector<HTMLButtonElement>('.ui-apc__approve'))
        .find((el): el is HTMLButtonElement => el !== null)!
      return btn
    }

    const approveBtn = await mountReview()
    expect(approveBtn.getAttribute('data-confirm-key')).toBe('mod-enter')
    const bareEv = pressFocusedBtn(approveBtn, { key: 'Enter' })
    await settle()
    expect(bareEv.defaultPrevented).toBe(true)
    expect(calls).toEqual([])

    const imeEv = pressFocusedBtn(approveBtn, { key: 'Enter', isComposing: true })
    expect(imeEv.defaultPrevented).toBe(false)
    expect(calls).toEqual([])

    pressFocusedBtn(approveBtn, MOD_ENTER)
    await settle()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      method: 'tasks.review',
      params: { taskId: 'task-rev-1', roundId: 'r-review', approve: true },
    })

    const btnSpace = await mountReview()
    pressFocusedBtn(btnSpace, { key: ' ' })
    await settle()
    expect(calls).toHaveLength(1)

    const btnClick = await mountReview()
    act(() => btnClick.click())
    await settle()
    expect(calls).toHaveLength(1)

    // Unprotected ApprovalCard (without ProtectedSurface wrapper) also blocks bare Enter on mod-enter
    // while allowing bare Enter when confirmKey="enter".
    cleanup()
    const onApproveMod = vi.fn()
    const { container: cMod } = render(
      <ApprovalCard title="Publish" shortcuts status="pending" onApprove={onApproveMod} />,
    )
    const modBtn = cMod.querySelector<HTMLButtonElement>('.ui-apc__approve')!
    expect(pressFocusedBtn(modBtn, { key: 'Enter' }).defaultPrevented).toBe(true)
    expect(onApproveMod).not.toHaveBeenCalled()
    pressFocusedBtn(modBtn, MOD_ENTER)
    expect(onApproveMod).toHaveBeenCalledTimes(1)

    cleanup()
    const onApproveEnter = vi.fn()
    const { container: cEnter } = render(
      <ApprovalCard
        title="Start workflow"
        shortcuts
        confirmKey="enter"
        status="pending"
        onApprove={onApproveEnter}
      />,
    )
    const enterBtn = cEnter.querySelector<HTMLButtonElement>('.ui-apc__approve')!
    expect(pressFocusedBtn(enterBtn, { key: 'Enter' }).defaultPrevented).toBe(false)
    expect(onApproveEnter).toHaveBeenCalledTimes(1)
  })
})
