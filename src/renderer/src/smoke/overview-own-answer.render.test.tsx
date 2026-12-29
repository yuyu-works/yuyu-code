import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALREADY_ANSWERED } from '@shared/agent-host'
import { PortRequestError } from '@shared/port-rpc'
import type {
  BotChangeEntry,
  BotChannelReplyEntry,
  BotSshAccessEntry,
  DecisionEntry,
  ProjectHooksEntry,
  ProjectMcpEntry,
  SshAccessEntry,
  SshExecEntry,
  ThreadEntry,
  ToolEntry,
} from '@shared/thread'
import * as notifications from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { RequestCard, RequestCardBody } from '@renderer/features/inbox/request-card'
import { entryToInboxItem } from '@renderer/features/inbox/requests-model'
import { resetInboxRequestsStore, useInboxRequestsStore } from '@renderer/features/inbox/use-requests'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import {
  getProtectedOverlayRoots,
  queryProtectedControlInContainer,
} from '@renderer/lib/protected-surface'
import { PROTECTED_SUPPRESSED_ATTR } from '@renderer/lib/protected-surface-core'
import { useBotsStore } from '@renderer/stores/bots'
import { useRevealStore } from '@renderer/stores/reveal'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION_ID = 'waiting'
const api = window.kettu
const NOW = 1_770_000_000_000

interface PendingRpc {
  method: string
  params: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

let pendingRpcs: PendingRpc[] = []

function rpcsOf(method: string): PendingRpc[] {
  return pendingRpcs.filter((rpc) => rpc.method === method)
}

function alreadyAnsweredError(device: { id: string; name: string } | null): PortRequestError {
  return new PortRequestError({
    code: 'not_found',
    message: 'Already answered',
    data: {
      reason: ALREADY_ANSWERED,
      device,
    },
  })
}

function makePermissionEntry(id = 'tool-1', requestId = 'req-1', rawInput = 'ls -la'): ToolEntry {
  return {
    kind: 'tool',
    id,
    title: 'Run shell command',
    toolKind: 'execute',
    status: 'pending',
    locations: [],
    content: [],
    rawInput,
    permission: {
      requestId,
      risk: 'safe',
      options: [
        { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
      ],
    },
    permissionResult: null,
  }
}

function makeDecisionEntry(id = 'dec-1'): DecisionEntry {
  return {
    kind: 'decision',
    id,
    format: 1,
    version: 1,
    title: 'Pick storage format',
    context: 'Choose the storage format for snapshots.',
    options: [
      {
        id: 'opt-json',
        label: 'JSON',
        summary: 'Human readable',
        then: 'Write JSON snapshots',
        recommended: true,
        preview: { kind: 'html', htmlBlob: 'blob-json' },
      },
      {
        id: 'opt-bin',
        label: 'Binary',
        summary: 'Compact',
        then: 'Write binary snapshots',
        preview: { kind: 'html', htmlBlob: 'blob-bin' },
      },
    ],
    compare: 'side',
    blocking: true,
    status: 'waiting',
    answer: null,
    fallbackMarkdown: 'Choose JSON or Binary.',
    after: null,
    at: NOW - 2_000,
  }
}

function makeProjectMcpEntry(id = 'mcp-1'): ProjectMcpEntry {
  return {
    kind: 'project_mcp',
    id,
    servers: [{ name: 'docs', target: 'npx @docs/mcp' }],
    decision: null,
    after: null,
  }
}

function makeProjectHooksEntry(id = 'phooks-1'): ProjectHooksEntry {
  return {
    kind: 'project_hooks',
    id,
    hooks: [{ event: 'PreToolUse', target: './guard.sh' }],
    decision: null,
    after: null,
  }
}

function fullSessionRequests(): ThreadEntry[] {
  const prodSshAccess: SshAccessEntry = {
    kind: 'ssh_access',
    id: 'ov-ssh-access-prod',
    targets: [
      {
        id: 'srv-prod-1',
        alias: 'prod-1',
        endpoint: 'deploy@prod-1.example.com',
        tier: 'production',
      },
    ],
    requestedLevel: 'exec',
    reason: 'Inspect service',
    defaultDurationMinutes: 15,
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
  }
  const riskySshExec: SshExecEntry = {
    kind: 'ssh_exec',
    id: 'ov-ssh-exec-prod',
    targets: [
      {
        id: 'srv-prod-1',
        alias: 'prod-1',
        endpoint: 'deploy@prod-1.example.com',
        tier: 'production',
      },
    ],
    command: 'systemctl restart api',
    hasProduction: true,
    highRiskMatches: [{ id: 'restart', label: 'Service restart' }],
    defaultCanary: false,
    canaryTargetAlias: 'prod-1',
    fullAccessOverride: false,
    expiresAt: Date.now() + 60_000,
    phase: 'pending_exec',
    outcome: null,
    after: null,
  }
  const canaryRollout: SshExecEntry = {
    kind: 'ssh_exec',
    id: 'ov-ssh-canary-prod',
    targets: [
      {
        id: 'srv-prod-1',
        alias: 'prod-1',
        endpoint: 'deploy@prod-1.example.com',
        tier: 'production',
      },
      {
        id: 'srv-prod-2',
        alias: 'prod-2',
        endpoint: 'deploy@prod-2.example.com',
        tier: 'production',
      },
    ],
    command: 'systemctl reload nginx',
    hasProduction: true,
    highRiskMatches: [],
    defaultCanary: true,
    canaryTargetAlias: 'prod-1',
    fullAccessOverride: false,
    expiresAt: Date.now() + 60_000,
    phase: 'pending_rollout',
    canaryResult: {
      serverId: 'srv-prod-1',
      alias: 'prod-1',
      status: 'ok',
      exitCode: 0,
      durationMs: 120,
      stdout: 'ok',
      stderr: '',
    },
    outcome: null,
    after: null,
  }
  const botFields: BotChangeEntry['bot'] = {
    name: 'Ops Bot',
    handle: 'ops-bot',
    description: 'Handles ops',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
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
  }

  const deleteBot: BotChangeEntry = {
    kind: 'bot_change',
    id: 'ov-bot-delete',
    action: 'delete',
    botId: 'bot-1',
    bot: botFields,
    before: null,
    sessions: 1,
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
  }
  const replyEntry: BotChannelReplyEntry = {
    kind: 'bot_channel_reply',
    id: 'ov-bcr-mod',
    botId: 'bot-1',
    replyId: 'reply-mod-1',
    channelKey: 'telegram',
    channelTitle: 'Ops',
    chatTitle: 'Ops Group',
    sendAs: null,
    ask: null,
    body: 'Ready to deploy',
    state: 'waiting',
    after: null,
  }
  const prodExec: BotSshAccessEntry = {
    kind: 'bot_ssh_access',
    id: 'ov-bot-ssh-prod-exec',
    botId: 'bot-1',
    botName: 'Ops Bot',
    serverId: 'srv-prod',
    alias: 'prod-api',
    endpoint: 'deploy@prod.example.com',
    production: true,
    current: 'none',
    level: 'exec',
    reason: 'Run migration',
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
  }
  const long = 'x'.repeat(180)
  const steps = ['build', 'review']
  const assignments: ThreadEntry = {
    kind: 'settings_change',
    id: 'assign',
    asked: true,
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
    items: steps.map((stepId) => ({
      id: `workflow-step:release/${stepId}`,
      workflowStep: { workflowId: 'release', stepId, hash: 'revision' },
      place: 'Release\u200b',
      name: `${long}\u202e${stepId}`,
      from: { value: null, text: 'Auto' },
      to: { value: stepId, text: `Agent · ${long}\u200b${stepId} · High` },
      section: 'workflows' as const,
      item: null,
      row: 'workflow-auto',
      warning: stepId === 'review' ? 'Running\u200b tasks' : undefined,
    })),
  }
  return [
    makeProjectMcpEntry(),
    makeProjectHooksEntry(),
    prodSshAccess,
    riskySshExec,
    canaryRollout,
    deleteBot,
    replyEntry,
    prodExec,
    assignments,
  ]
}

function makeQuestion(): ToolEntry {
  return {
    kind: 'tool',
    id: 'q-1',
    title: 'Ask user',
    toolKind: 'other',
    status: 'pending',
    locations: [],
    content: [],
    permission: {
      requestId: 'req-q-1',
      questions: [
        {
          header: 'Deploy target',
          question: 'Which environment should receive this build?',
          multiSelect: false,
          options: [{ label: 'Staging' }, { label: 'Production' }],
          allowsText: true,
          secret: false,
        },
      ],
      options: [{ id: 'opt-0', name: 'Staging', kind: 'allow_once' }],
    },
    permissionResult: null,
  }
}

beforeEach(async () => {
  await applyLanguage('en')
  pendingRpcs = []
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  const request = (method: string, params: Record<string, unknown>) =>
    new Promise((resolve, reject) => {
      pendingRpcs.push({ method, params, resolve, reject })
    })
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: { ...api, agents: { ...api.agents, request } },
  })
  seedStores()
  useInboxUiStore.setState({ requestCardOpen: true, activeRequestKey: null, drafts: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetInboxRequestsStore()
  useRevealStore.setState({ target: null })
  useThreadsStore.setState({ replicas: {} })
  useInboxUiStore.setState({ requestCardOpen: false, requestCardHasUndo: false })
  Object.defineProperty(window, 'kettu', { value: api, configurable: true })
})

function requestItem(entry: ThreadEntry) {
  return entryToInboxItem(entry, useSessionsStore.getState().byId[SESSION_ID]!, Date.now())!
}

function card(...entries: ThreadEntry[]) {
  if (entries[0]) showLiveEntry(entries[0])
  return (
    <TooltipProvider>
      <RequestCard requests={entries.map(requestItem)} anchorRef={createRef()} />
    </TooltipProvider>
  )
}

function inlineCard(entry: ThreadEntry, onAnswered: () => void) {
  showLiveEntry(entry)
  return (
    <TooltipProvider>
      <RequestCardBody
        item={requestItem(entry)}
        ts={i18n.getFixedT('en', 'session')}
        onAnswered={onAnswered}
        onEnlargeDecision={() => {}}
        onClose={() => {}}
      />
    </TooltipProvider>
  )
}

function control<T extends Element>(selector: string) {
  return [document.body, ...getProtectedOverlayRoots()]
    .flatMap((root) => [...root.querySelectorAll<T>(selector)])
    .at(0)
}

function button(label: string) {
  return [document.body, ...getProtectedOverlayRoots()]
    .flatMap((root) => [...root.querySelectorAll('button')])
    .find((b) => b.textContent?.includes(label))
}

function showLiveEntry(entry: ThreadEntry) {
  useThreadsStore.setState({
    replicas: {
      [SESSION_ID]: {
        status: 'ready',
        state: {
          order: [entry.id],
          byId: { [entry.id]: entry },
          session: useSessionsStore.getState().byId[SESSION_ID],
        },
      },
    } as never,
  })
}

describe('Overview request receipts', () => {
  it.each([true, false])(
    'distinguishes a local answer from another device after the request disappears (own=%s)',
    async (own) => {
      const entry = makePermissionEntry()
      const { rerender } = render(card(entry))
      await settle()
      fireEvent.click(button('Allow once')!)
      expect(rpcsOf('permissions.respond')).toHaveLength(1)
      const rpc = rpcsOf('permissions.respond')[0]!
      expect(rpc.params).toEqual({
        sessionId: SESSION_ID,
        requestId: 'req-1',
        optionId: 'allow-once',
      })
      const device = { id: 'mac', name: 'MacBook Pro' }
      act(() => {
        showLiveEntry({
          ...entry,
          status: 'completed',
          permission: null,
          permissionResult: { optionId: 'allow-once', kind: 'allow_once', device },
        })
        rerender(card())
      })
      await settle()
      expect(button('Undo')).toBeUndefined()
      expect(button('Ask to pause')).toBeUndefined()
      await act(async () => {
        if (own) rpc.resolve({})
        else rpc.reject(alreadyAnsweredError(device))
      })
      await settle()
      expect(button('Undo')).toBeUndefined()
      expect(Boolean(button('Ask to pause'))).toBe(own)
    },
  )

  it('does not acknowledge a failed answer and keeps a single retry available', async () => {
    const onAnswered = vi.fn()
    render(inlineCard(makePermissionEntry(), onAnswered))
    await settle()
    const grant = button('Allow once')!
    fireEvent.click(grant)
    fireEvent.click(grant)
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    expect(onAnswered).not.toHaveBeenCalled()
    await act(async () => {
      rpcsOf('permissions.respond')[0]!.reject(new Error('Network down'))
    })
    expect(onAnswered).not.toHaveBeenCalled()
    expect(vi.mocked(notifications.toast).mock.calls[0]?.[0]).toContain('Network down')
    fireEvent.click(button('Allow once')!)
    expect(rpcsOf('permissions.respond')).toHaveLength(2)
    await act(async () => {
      rpcsOf('permissions.respond')[1]!.resolve({})
    })
    expect(onAnswered).toHaveBeenCalledTimes(1)
  })

  it('keeps a question draft after a failed submission, including while composing', async () => {
    const onAnswered = vi.fn()
    render(inlineCard(makeQuestion(), onAnswered))
    await settle()
    const field = () => control<HTMLInputElement>('input.k-ib-opt__input')!
    fireEvent.change(field(), { target: { value: 'Preview environment' } })
    fireEvent.compositionStart(field())
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
    expect(rpcsOf('permissions.respond')).toHaveLength(0)
    fireEvent.compositionEnd(field())
    fireEvent.blur(field())
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    const rpc = rpcsOf('permissions.respond')[0]!
    expect(rpc.params).toEqual({
      sessionId: SESSION_ID,
      requestId: 'req-q-1',
      answers: [{ question: 0, choices: [], text: 'Preview environment' }],
    })
    await act(async () => rpc.reject(new Error('Network down')))
    expect(onAnswered).not.toHaveBeenCalled()
    expect(field().value).toBe('Preview environment')
  })

  it('preserves a new draft written while the first answer was on its way', async () => {
    const entry = makeQuestion()
    const onAnswered = vi.fn()
    const initial = render(inlineCard(entry, onAnswered))
    await settle()
    const field = () => control<HTMLInputElement>('input.k-ib-opt__input')!
    fireEvent.change(field(), { target: { value: 'First draft' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    const rpc = rpcsOf('permissions.respond')[0]!
    initial.unmount()
    render(inlineCard(entry, onAnswered))
    await settle()
    expect(field().value).toBe('First draft')
    fireEvent.change(field(), { target: { value: 'Keep this note' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(rpcsOf('permissions.respond')).toHaveLength(1)
    await act(async () => rpc.resolve({}))
    expect(field().value).toBe('Keep this note')
  })

  it('undoes only the decision that the host accepted', async () => {
    const entry = { ...makeDecisionEntry(), version: 3 }
    const answeredAt = NOW + 37
    render(card(entry))
    await settle()
    const pick = button('Binary')!
    fireEvent.click(pick)
    fireEvent.click(pick)
    expect(rpcsOf('decisions.answer')).toHaveLength(1)
    const rpc = rpcsOf('decisions.answer')[0]!
    expect(button('Undo')).toBeUndefined()
    // The receipt can arrive before the thread patch. Only the host knows the answer time.
    await act(async () => rpc.resolve({ answeredAt, undoUntil: answeredAt + 1_200 }))
    expect(rpc.params).toEqual({
      sessionId: SESSION_ID,
      entryId: entry.id,
      version: entry.version,
      kind: 'pick',
      optionId: 'opt-bin',
    })
    expect(button('Ask to pause')).toBeUndefined()
    fireEvent.click(button('Undo')!)
    await settle()
    expect(rpcsOf('decisions.undo')).toHaveLength(1)
    expect(rpcsOf('decisions.undo')[0]?.params).toEqual({
      sessionId: SESSION_ID,
      entryId: entry.id,
      version: entry.version,
      answeredAt,
    })
  })

  it('keeps the submitted revision when an Inbox decision changes before its receipt', async () => {
    const entry = makeDecisionEntry()
    const onAnswered = vi.fn()
    render(inlineCard(entry, onAnswered))
    await settle()
    fireEvent.click(button('Binary')!)
    const rpc = rpcsOf('decisions.answer')[0]!
    act(() => showLiveEntry({ ...entry, version: entry.version + 1 }))
    expect(onAnswered).not.toHaveBeenCalled()
    await act(async () => rpc.resolve({ answeredAt: NOW, undoUntil: NOW + 1_200 }))
    expect(rpc.params.version).toBe(entry.version)
    expect(useInboxRequestsStore.getState().answeredOptimistic[requestItem(entry).key]).toBeUndefined()
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        decision: { version: entry.version, optionId: 'opt-bin', answeredAt: NOW },
      }),
    )
  })

  it('drops the undo when a later answer belongs to another device', async () => {
    const entry = makeDecisionEntry()
    render(card(entry))
    await settle()
    fireEvent.click(button('Binary')!)
    const rpc = rpcsOf('decisions.answer')[0]!
    await act(async () => rpc.resolve({ answeredAt: NOW, undoUntil: NOW + 10_000 }))
    expect(button('Undo')).toBeDefined()
    act(() => {
      showLiveEntry({
        ...entry,
        status: 'answered',
        answer: {
          kind: 'pick',
          optionId: 'opt-bin',
          optionLabel: 'Binary',
          answeredAt: NOW + 100,
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
      button('Undo')!.click()
    })
    await settle()
    expect(rpcsOf('decisions.undo')).toHaveLength(0)
  })

  it('never submits a decision already answered on a different device', async () => {
    const entry = makeDecisionEntry()
    const onAnswered = vi.fn()
    render(inlineCard(entry, onAnswered))
    await settle()
    const pick = button('Binary')!
    act(() => {
      showLiveEntry({
        ...entry,
        status: 'answered',
        answer: {
          kind: 'pick',
          optionId: 'opt-json',
          optionLabel: 'JSON',
          answeredAt: NOW,
          device: { id: 'web-1', name: 'Web Client' },
        },
      })
      pick.click()
    })
    expect(rpcsOf('decisions.answer')).toHaveLength(0)
    expect(onAnswered).not.toHaveBeenCalled()
  })

  it('skips inert and suppressed protected approvals', async () => {
    const { container } = render(inlineCard(makePermissionEntry(), vi.fn()))
    await settle()
    const primary = () => queryProtectedControlInContainer(container, 'button[data-kind="main"]')
    expect(primary()).not.toBeNull()
    for (const attribute of ['inert', PROTECTED_SUPPRESSED_ATTR]) {
      container.setAttribute(attribute, '')
      expect(primary()).toBeNull()
      container.removeAttribute(attribute)
      expect(primary()).not.toBeNull()
    }
  })
})

describe.each(['Inbox', 'Sidebar'])('%s session-only requests', (surface) => {
  it.each(fullSessionRequests())(
    'opens $id at the original card without answering',
    async (entry) => {
      const onAnswered = vi.fn()
      const reply = vi.spyOn(useBotsStore.getState(), 'answerChannelReply')
      render(surface === 'Inbox' ? inlineCard(entry, onAnswered) : card(entry))
      await settle()
      const open = button('Open session')!
      expect(open).toBeDefined()
      expect(button('Allow once')).toBeUndefined()
      expect(button('Approve')).toBeUndefined()
      expect(
        control('[data-answer-enter], .ui-apc__approve, .ui-prc__btn--primary'),
      ).toBeUndefined()
      open.focus()
      for (const init of [
        { key: 'Enter' },
        { key: 'Enter', metaKey: true },
        { key: 'Enter', ctrlKey: true },
        { key: 'Enter', ctrlKey: true, repeat: true },
        { key: 'Enter', isComposing: true },
        { key: ' ' },
        { key: '1' },
      ]) {
        fireEvent.keyDown(open, init)
      }
      await settle()
      expect(useRevealStore.getState().target).toBeNull()
      fireEvent.click(open)
      await settle()
      expect(useRevealStore.getState().target).toMatchObject({
        sessionId: SESSION_ID,
        entryId: entry.id,
      })
      expect(onAnswered).not.toHaveBeenCalled()
      expect(reply).not.toHaveBeenCalled()
      const responses = pendingRpcs.filter(({ method }) =>
        /^(sessions[.]answer|bots[.]answer|permissions[.]respond|decisions[.]answer)/.test(method),
      )
      expect(responses).toEqual([])
    },
  )
})
