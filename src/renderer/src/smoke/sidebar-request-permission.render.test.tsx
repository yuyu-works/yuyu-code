import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createRef, Profiler } from 'react'
import { afterEach, assert, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { ALREADY_ANSWERED } from '@shared/agent-host'
import { KETTU_ALLOW_SESSION_OPTION_ID } from '@shared/permission-modes'
import { sessionKey } from '@shared/session-keys'
import inboxStyles from '@renderer/features/inbox/inbox.css?inline'
import type {
  BotWorkRequestEntry,
  PendingPermission,
  PermissionOption,
  ToolEntry,
} from '@shared/thread'
import * as notifications from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { useOverviewNavBadge } from '@renderer/features/overview/overview-model'
import { RequestBar } from '@renderer/features/inbox/request-bar'
import { useTasksStore } from '@renderer/stores/tasks'
import {
  EntryRequestBody,
  RequestCard,
  RequestCardBody,
} from '@renderer/features/inbox/request-card'
import { entryToInboxItem } from '@renderer/features/inbox/requests-model'
import {
  resetInboxRequestsStore,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { isMac } from '@renderer/lib/platform'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const once: PermissionOption = { id: 'once', name: 'Allow', kind: 'allow_once' }
const always: PermissionOption = { id: 'all', name: 'Allow', kind: 'allow_always' }
const deny: PermissionOption = { id: 'deny', name: 'Deny', kind: 'reject_once' }
const question = {
  header: 'Pick',
  question: 'Which?',
  options: [{ label: 'One' }],
  multiSelect: false,
  secret: false,
  allowsText: true,
}
const api = window.kettu
const answer = vi
  .fn<(hostId: string | null, params: unknown) => Promise<void>>()
  .mockResolvedValue(undefined)
const request = (method: string, params: unknown, hostId: string | null = null) =>
  method === 'permissions.respond' ? answer(hostId, params) : new Promise(() => {})

beforeEach(async () => {
  await applyLanguage('en')
  vi.spyOn(notifications, 'toast').mockImplementation(() => {})
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: {
      ...api,
      agents: { ...api.agents, request },
      hosts: {
        ...api.hosts,
        request: (id: string, method: string, params: unknown) => request(method, params, id),
      },
    },
  })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  seedStores()
  useViewStore.setState({ main: { kind: 'session', sessionId: 'waiting' } })
  useInboxUiStore.setState({ requestCardOpen: true, activeRequestKey: null })
})

afterEach(() => {
  cleanup()
  useThreadsStore.setState({ replicas: {} })
  resetInboxRequestsStore()
  vi.restoreAllMocks()
  answer.mockClear()
  Object.defineProperty(window, 'kettu', { configurable: true, value: api })
})

function item(
  permission: Partial<PendingPermission> = {},
  tool: Partial<ToolEntry> = {},
  hostId: string | null = null,
) {
  const entry = {
    id: 'ask',
    kind: 'tool',
    toolKind: 'execute',
    title: 'Run command',
    rawInput: 'pnpm test',
    status: 'pending',
    content: [],
    locations: [],
    permissionResult: null,
    permission: { requestId: 'req', options: [deny, once], risk: 'safe', ...permission },
    ...tool,
  } as ToolEntry
  const summary = {
    ...useSessionsStore.getState().byId.waiting!,
    id: sessionKey(hostId, 'waiting'),
  }
  return entryToInboxItem(entry, summary, 1)!
}

function card(...asks: ReturnType<typeof item>[]) {
  if (asks.length > 0) {
    const first = asks[0]!
    act(() => {
      useSessionsStore.getState().upsert(first.summary)
      useInboxRequestsStore.getState().setBucket(first.sessionId, {
        signature: 'fixture',
        entries: asks.map((ask) => ask.entry),
        askedAt: {},
        suggestions: [],
        loaded: true,
        error: null,
      })
    })
  }
  return (
    <TooltipProvider>
      <RequestCard requests={asks} anchorRef={createRef()} />
    </TooltipProvider>
  )
}
const dangerous = { risk: 'destructive' as const }
const dialog = () => document.querySelector<HTMLElement>('[data-kettu-region="request-card"]')!
const modEnter = { key: 'Enter', metaKey: isMac, ctrlKey: !isMac, composed: true }
const sendKey = (el: Element) => fireEvent.keyDown(el, modEnter)
const ids = () => answer.mock.calls.map(([, p]) => (p as { requestId: string }).requestId)

function advancePastPause() {
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + ANSWER_PAUSE_MS + 1)
}

function reviewRisk() {
  expect(button('Allow once')).toBeUndefined()
  sendKey(dialog())
  expect(ids()).toEqual([])
  fireEvent.click(button('Show full request')!)
  expect(button('Allow once')).toBeDefined()
  advancePastPause()
}

function forwardedEntry(ask: ReturnType<typeof item>): BotWorkRequestEntry {
  if (ask.entry.kind !== 'tool') throw new Error('Expected a tool request')
  return {
    kind: 'bot_work_request',
    id: ask.entry.id,
    after: null,
    workSessionId: 'work',
    workSessionTitle: 'Job',
    workAgentId: ask.summary.agentId,
    workHostId: null,
    workHostName: null,
    toolTitle: ask.entry.title,
    toolKind: ask.entry.toolKind,
    locations: ask.entry.locations,
    rawInput: ask.entry.rawInput,
    ...(ask.entry.commandInput ? { commandInput: ask.entry.commandInput } : {}),
    content: ask.entry.content,
    permission: ask.entry.permission,
    permissionResult: ask.entry.permissionResult,
  }
}

async function show(ask = item()) {
  const view = render(card(ask))
  await settle()
  return view
}

function buttons() {
  return [document.body, ...getProtectedOverlayRoots()].flatMap((root) => [
    ...root.querySelectorAll('button'),
  ])
}
function button(label: string) {
  return buttons().find((b) => b.textContent?.startsWith(label))
}
function text() {
  return [document.body, ...getProtectedOverlayRoots()].map((root) => root.textContent).join(' ')
}

it('formats the built-in approval title while leaving a plain request actionable', async () => {
  await show(item({}, { toolKind: 'other', title: 'read_kettu_guide', rawInput: undefined }))
  expect(text()).toContain('read_guide')
  expect(text()).not.toContain('read_kettu_guide')
  expect(button('Allow once')).toBeDefined()
})

it('uses the original MCP name to route a branded request to the session', async () => {
  await show(item({}, { toolKind: 'other', title: 'mcp__kettu__browser_click', rawInput: '{}' }))
  expect(text()).toContain('Yuyu Code: browser_click')
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it.each([
  itemFactory({ clippedDetails: ['content'] }),
  itemFactory({ clippedDetails: ['locations'] }),
  itemFactory({}, { rawInput: 'ls\n…' }),
  itemFactory({}, { rawInput: 'a'.repeat(70000) }),
  itemFactory({ commandPreview: 'redacted' }),
])('never approves incomplete details by click or shortcut %#', async (make) => {
  await show(make())
  sendKey(dialog())
  expect(answer).not.toHaveBeenCalled()
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
  fireEvent.click(button('Deny')!)
  expect(answer).toHaveBeenCalledWith(null, expect.objectContaining({ optionId: 'deny' }))
})
function itemFactory(permission: Partial<PendingPermission>, tool: Partial<ToolEntry> = {}) {
  return () => item({ ...permission, risk: 'destructive' }, tool)
}

it('lets a wrapped command and its final directory scroll with the whole request', async () => {
  const command = 'run ' + '文件夹/'.repeat(70) + 'last-directory'
  await show(item({}, { rawInput: command }))
  const reveal = button('Show full request')!
  const root = reveal.getRootNode()
  const scope = root instanceof ShadowRoot ? root : document
  const sheet = document.createElement('style')
  sheet.textContent = inboxStyles
  const styles = root instanceof ShadowRoot ? root : document.head
  styles.append(sheet)
  onTestFinished(() => sheet.remove())

  expect(scope.querySelector('.k-ib-ask__code')?.textContent).not.toContain('last-directory')
  fireEvent.click(reveal)
  const code = scope.querySelector('.k-ib-ask__code')
  assert(code, 'Expected the revealed command')
  expect(code.textContent).toContain(command)
  const style = getComputedStyle(code)
  expect(style.whiteSpace).toBe('pre-wrap')
  expect(style.maxHeight || 'none').toBe('none')
  expect(style.overflowY || style.overflow || 'visible').toBe('visible')
})

it('requires revealing the complete marked command and extra text first', async () => {
  await show(
    item(
      { risk: 'destructive' },
      {
        rawInput: 'short',
        commandInput: '{"command":"run\u200bhere","cwd":"/actual"}',
        content: [{ type: 'markdown', markdown: 'a'.repeat(600) + 'tail' }],
      },
    ),
  )
  sendKey(dialog())
  expect(answer).not.toHaveBeenCalled()
  expect(button('Allow once')).toBeUndefined()
  fireEvent.click(button('Show full request')!)
  expect(text()).toContain('/actual')
  expect(text()).toContain('tail')
  expect(text()).not.toContain('\u200b')
  expect(button('Allow once')).toBeDefined()
})

it.each(
  [
    [always, deny],
    [deny],
    [{ ...always, id: KETTU_ALLOW_SESSION_OPTION_ID, description: 'Switch to Full access' }, deny],
  ].map((options) => ({ options })),
)('never promotes a lasting grant or the first option %#', async ({ options }) => {
  await show(item({ options }))
  expect(button('Open session')).toBeDefined()
  expect(button('Allow once')).toBeUndefined()
  expect(button('Allow')).toBeUndefined()
  if (options[0]?.id === KETTU_ALLOW_SESSION_OPTION_ID) expect(text()).toContain('Full access')
  if (options[0] === always) expect(text()).toContain('Always allow')
})

it.each([
  { mcpTool: { server: 'server', tool: 'run' } },
  { elicitation: { kind: 'form', message: 'Fill in', server: 'server', fields: [] } },
  { plan: { markdown: 'Steps', previous: null }, options: [once, { ...deny, note: true }] },
  { questions: [question, question] },
] satisfies Partial<PendingPermission>[])(
  'sends complex requests to the session even with a live replica %#',
  async (permission) => {
    const ask = item(permission)
    useThreadsStore.setState({
      replicas: {
        waiting: {
          status: 'ready',
          state: { order: ['ask'], byId: { ask: ask.entry }, session: ask.summary },
        },
      } as never,
    })
    await show(ask)
    expect(button('Open session')).toBeDefined()
    expect(button('Allow once') ?? button('Approve')).toBeUndefined()
    fireEvent.keyDown(dialog(), { key: '1' })
    expect(answer).not.toHaveBeenCalled()
  },
)

it('names the remote computer and answers on it', async () => {
  await show(item({}, {}, 'studio'))
  expect(text()).toContain('On Studio')
  fireEvent.click(button('Allow once')!)
  expect(answer).toHaveBeenCalledWith(
    'studio',
    expect.objectContaining({ sessionId: 'waiting', optionId: 'once' }),
  )
})

it('explains an offline computer and offers no approval', async () => {
  await show(item({}, {}, 'build'))
  expect(text()).toContain('Build box is offline')
  expect(button('Allow once')).toBeUndefined()
})

it.each([
  { reason: ALREADY_ANSWERED, message: 'already answered' },
  { reason: undefined, message: 'expired' },
])('explains a request that was $message and stops retries', async ({ reason, message }) => {
  answer.mockRejectedValueOnce({ code: 'not_found', data: { reason } })
  await show()
  fireEvent.click(button('Allow once')!)
  await settle()
  expect(vi.mocked(notifications.toast).mock.calls[0]?.[0]).toContain(message)
  expect(button('Allow once')).toBeUndefined()
})

it('blocks destructive Enter, repeats, typing and composition, then accepts an intentional shortcut', async () => {
  await show(item({ risk: 'destructive' }))
  reviewRisk()
  expect(fireEvent.keyDown(button('Allow once')!, { key: 'Enter' })).toBe(false)
  const input = document.createElement('input')
  dialog().append(input)
  try {
    sendKey(input)
    fireEvent.keyDown(dialog(), { ...modEnter, isComposing: true })
    fireEvent.keyDown(dialog(), { ...modEnter, repeat: true })
    sendKey(document.body)
    fireEvent.keyDown(dialog(), { key: 'Enter', ctrlKey: isMac, metaKey: !isMac })
    expect(answer).not.toHaveBeenCalled()
    sendKey(dialog())
    expect(answer).toHaveBeenCalledTimes(1)
  } finally {
    input.remove()
  }
})

it('keeps number shortcuts out of editable fields and composition', async () => {
  await show(item({ questions: [question] }))
  const field = document.body.querySelector('input')!
  fireEvent.keyDown(field, { key: '1' })
  fireEvent.compositionStart(field)
  fireEvent.keyDown(dialog(), { key: '1' })
  fireEvent.change(field, { target: { value: 'editing' } })
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  expect(answer).not.toHaveBeenCalled()
  fireEvent.compositionEnd(field)
  fireEvent.keyDown(document.body, { key: '1' })
  expect(answer).not.toHaveBeenCalled()
  fireEvent.keyDown(dialog(), { key: '1' })
  expect(answer).toHaveBeenCalledTimes(1)
})

it.each(['Allow once', 'Deny'])(
  'returns the displayed permission revision on %s',
  async (label) => {
    await show(item({ version: 42 }))
    fireEvent.click(button(label)!)
    await settle()
    expect(answer.mock.calls[0]?.[1]).toMatchObject({ requestId: 'req', version: 42 })
  },
)

it('offers a pause message, never an undo of a permission', async () => {
  await show()
  await act(async () => {
    fireEvent.click(button('Allow once')!)
  })
  expect(button('Undo')).toBeUndefined()
  expect(button('Ask to pause')).toBeDefined()
  expect(button('Ask to pause')!.title).toContain('does not revoke')
})

it('offers decision comparison without accepting held number keys', async () => {
  const ask = entryToInboxItem(
    {
      kind: 'decision',
      id: 'pick',
      title: 'Pick a design',
      status: 'waiting',
      options: [{ id: 'a', label: 'First' }],
    } as never,
    item().summary,
    1,
  )!
  await show(ask)
  expect(button('Enlarge to compare')).toBeDefined()
  fireEvent.keyDown(dialog(), { key: '1', repeat: true })
  expect(button('Undo')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it('drops a settled live permission even when its snapshot is behind', async () => {
  const ask = item()
  useThreadsStore.setState({
    replicas: {
      waiting: {
        status: 'ready',
        state: {
          order: ['ask'],
          byId: {
            ask: {
              ...ask.entry,
              permission: null,
              permissionResult: { kind: 'allow_once', optionId: 'once' },
            },
          },
          session: ask.summary,
        },
      },
    } as never,
  })
  await show(ask)
  expect(text()).toContain('already answered')
  expect(button('Allow once')).toBeUndefined()
})

it('requires a fresh review after the command changes in place', async () => {
  const ask = item({}, { rawInput: 'run\u200bhidden' })
  await show(ask)
  fireEvent.click(button('Show full request')!)
  expect(button('Allow once')).toBeDefined()
  act(() =>
    useThreadsStore.setState({
      replicas: {
        waiting: {
          status: 'ready',
          state: {
            order: ['ask'],
            byId: { ask: { ...ask.entry, rawInput: 'run\u200bchanged' } },
            session: ask.summary,
          },
        },
      } as never,
    }),
  )
  expect(button('Allow once')).toBeUndefined()
})

it('does not accept an ambiguous option id', async () => {
  await show(item({ options: [{ ...always, id: once.id }, once, deny] }))
  expect(button('Allow once')).toBeUndefined()
})

it('cannot bypass review by pressing Enter after revealing a dangerous command', async () => {
  await show(item({ risk: 'destructive' }, { rawInput: 'ls\u200b' }))
  fireEvent.click(button('Show full request')!)
  expect(fireEvent.keyDown(button('Allow once')!, { key: 'Enter' })).toBe(false)
  expect(answer).not.toHaveBeenCalled()
})

function Count() {
  const { waiting } = useOverviewNavBadge()
  return <output>{waiting}</output>
}

it.each(['activity', 'classic'] as const)(
  'keeps %s empty when idle, ignores stale replicas after answering',
  async (variant) => {
    useTasksStore.setState({ summaries: {} })
    useInboxUiStore.setState({ requestCardOpen: false })
    const ask = item()
    const seedWaiting = ask.summary
    useSessionsStore.setState({ byId: {} })
    const { container } = render(
      <TooltipProvider>
        <Count />
        <RequestBar variant={variant} />
      </TooltipProvider>,
    )
    await settle()
    const bar = () => container.querySelector('.k-ib-bar')
    expect(bar()).toBeNull()
    const summary = { ...seedWaiting, permissionCount: 1, directPermissionCount: 1 }
    act(() => {
      useSessionsStore.setState({ byId: { waiting: summary } })
      useInboxRequestsStore.getState().setBucket('waiting', {
        signature: 'old',
        entries: [ask.entry],
        askedAt: {},
        suggestions: [],
        loaded: true,
        error: null,
      })
    })
    await settle()
    expect(bar()?.textContent).toContain('1 needs you')
    expect(container.querySelector('output')?.textContent).toBe('1')
    act(() => {
      useThreadsStore.setState({
        replicas: {
          waiting: {
            status: 'ready',
            state: { order: ['ask'], byId: { ask: ask.entry }, session: summary },
          },
        } as never,
      })
    })
    await settle()
    fireEvent.click(bar()!)
    await settle()
    fireEvent.click(button('Allow once')!)
    await settle()
    expect(answer).toHaveBeenCalledTimes(1)
    expect(bar()).toBeNull()
    expect(button('Ask to pause')).toBeDefined()
  },
)

it('routes all lasting grants to the session while keeping one-time access', async () => {
  await show(
    item({
      options: [
        once,
        always,
        { ...always, id: KETTU_ALLOW_SESSION_OPTION_ID, description: 'Switch to Full access' },
        deny,
      ],
    }),
  )
  expect(text()).toContain('Switch to Full access')
  expect(button('Open session')).toBeDefined()
  expect(button('Always allow')).toBeUndefined()
  expect(button('Allow once')).toBeDefined()
  fireEvent.click(button('Allow once')!)
  expect(answer).toHaveBeenCalledWith(null, expect.objectContaining({ optionId: 'once' }))
})

it('identifies a withdrawn request as expired', async () => {
  const ask = item()
  useThreadsStore.setState({
    replicas: {
      waiting: {
        status: 'ready',
        state: {
          order: ['ask'],
          byId: { ask: { ...ask.entry, permission: null, permissionResult: 'withdrawn' } },
          session: ask.summary,
        },
      },
    } as never,
  })
  await show(ask)
  expect(text()).toContain('expired')
  expect(button('Allow once')).toBeUndefined()
})

it('prevents native Enter activation of a risky approval button', async () => {
  await show(item({ risk: 'risky' }))
  reviewRisk()
  expect(fireEvent.keyDown(button('Allow once')!, { key: 'Enter' })).toBe(false)
  expect(answer).not.toHaveBeenCalled()
})

it('explains a live answer that removes the selected request before the click', async () => {
  const ask = item({ requestId: 'on-phone' })
  const { rerender } = await show(ask)
  act(() => {
    useThreadsStore.setState({
      replicas: {
        waiting: {
          status: 'ready',
          state: {
            order: ['ask'],
            byId: {
              ask: {
                ...ask.entry,
                permission: null,
                permissionResult: { kind: 'allow_once', optionId: 'once' },
              },
            },
            session: ask.summary,
          },
        },
      } as never,
    })
    rerender(
      <TooltipProvider>
        <RequestCard requests={[]} anchorRef={createRef()} />
      </TooltipProvider>,
    )
  })
  await settle()
  expect(vi.mocked(notifications.toast).mock.calls[0]?.[0]).toContain('already answered')
  expect(button('Allow once')).toBeUndefined()
})

it('keeps the receipt when the last request leaves before the reply arrives', async () => {
  const pending = Promise.withResolvers<void>()
  answer.mockImplementationOnce(() => pending.promise)
  const { rerender } = await show(item({ requestId: 'outgoing' }))
  fireEvent.click(button('Allow once')!)
  rerender(
    <TooltipProvider>
      <RequestCard requests={[]} anchorRef={createRef()} />
    </TooltipProvider>,
  )
  await settle()
  expect(useInboxUiStore.getState().requestCardOpen).toBe(true)
  await act(async () => pending.resolve())
  expect(button('Ask to pause')).toBeDefined()
})

it.each(['permission', 'question'])('outside focus: %s', async (kind) => {
  await show(item(kind === 'question' ? { questions: [question] } : dangerous))
  if (kind === 'permission') reviewRisk()
  const other = document.createElement('button')
  other.setAttribute('role', 'menuitem')
  document.body.append(other)
  try {
    other.focus()
    expect(document.activeElement).toBe(other)
    for (const target of [other, dialog()]) {
      if (kind === 'question') fireEvent.keyDown(target, { key: '1' })
      else sendKey(target)
    }
    expect(ids()).toEqual([])
  } finally {
    other.remove()
  }
})

it('new request at same entry pauses pending click', async () => {
  const old = item({ requestId: 'first' })
  const next = item({ requestId: 'second' }, { rawInput: 'echo second' })
  expect(old.key).toBe(next.key)
  const { rerender } = await show(old)
  rerender(card(next))
  act(() => useInboxUiStore.getState().setActiveRequestKey(next.key))
  expect(text()).toContain('echo second')
  const grant = button('Allow once')!
  fireEvent.click(grant, { detail: 1 })
  fireEvent.pointerDown(grant)
  advancePastPause()
  fireEvent.click(grant, { detail: 1 })
  expect(ids()).toEqual([])
  fireEvent.click(grant, { detail: 1 })
  expect(ids()).toEqual(['second'])
})

it('review pause after opening long command before mod enter', async () => {
  await show(item(dangerous, { rawInput: 'echo ' + 'x'.repeat(350) + ' END' }))
  expect(button('Allow once')).toBeUndefined()
  fireEvent.click(button('Show full request')!)
  expect(text()).toContain(' END')
  const allow = button('Allow once')!
  allow.focus()
  sendKey(allow)
  expect(ids()).toEqual([])
})

it('auto advance with existing receipt drops second click', async () => {
  const a = item({ requestId: 'a' }, { id: 'a' })
  const b = item({ requestId: 'b' }, { id: 'b' })
  const c = item({ requestId: 'c' }, { id: 'c' })
  const { rerender } = render(card(a, b, c))
  await settle()
  await act(async () => {
    fireEvent.click(button('Allow once')!, { detail: 1 })
  })
  rerender(card(b, c))
  expect(button('Ask to pause')).toBeDefined()
  advancePastPause()
  await act(async () => {
    fireEvent.click(button('Allow once')!, { detail: 1 })
  })
  rerender(card(c))
  expect(ids()).toEqual(['a', 'b'])
  expect(document.activeElement).toBe(dialog())
  expect(dialog().querySelector('[aria-live="polite"]')?.textContent).toContain(c.title)
  fireEvent.click(button('Allow once')!, { detail: 2 })
  expect(ids()).toEqual(['a', 'b'])
})

it('plugin beforeTool requires session', async () => {
  await show(item({ mustAsk: true, reason: 'Plugin asks you to review this action' }))
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it.each(['channel', 'webhook'] as const)('bar with source %s', async (sourceKind) => {
  useTasksStore.setState({ summaries: {} })
  useInboxUiStore.setState({ requestCardOpen: false })
  const ask = item(dangerous)
  const work = {
    ...ask.summary,
    id: 'work',
    origin: 'bot_work' as const,
    permissionCount: 1,
    directPermissionCount: 0,
    bot: { botId: 'release-bot', role: 'work' as const, sourceKind },
  }
  const main = {
    ...ask.summary,
    origin: 'bot_main' as const,
    permissionCount: sourceKind === 'channel' ? 1 : 0,
    bot: { botId: 'release-bot', role: 'main' as const, sourceKind: 'channel' as const },
  }
  useSessionsStore.setState({ byId: { waiting: main, work } })
  for (const [sessionId, entry] of [
    ['waiting', forwardedEntry(ask)],
    ['work', ask.entry],
  ] as const)
    useInboxRequestsStore.getState().setBucket(sessionId, {
      signature: 'old',
      entries: [entry],
      askedAt: {},
      suggestions: [],
      loaded: true,
      error: null,
    })
  const { container } = render(
    <TooltipProvider>
      <RequestBar />
    </TooltipProvider>,
  )
  await settle()
  const bar = container.querySelector('.k-ib-bar')
  if (sourceKind === 'webhook') {
    expect(bar).toBeNull()
    return
  }
  expect(bar).not.toBeNull()
  fireEvent.click(bar!)
  await settle()
  expect(text()).toContain('Job')
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it('does not substitute the main project when the work session has no project', async () => {
  const ask = item()
  const entry = forwardedEntry(ask)
  const main = { ...ask.summary, projectPath: '/main/app' }
  const work = { ...main, id: 'work', scratch: true }
  render(
    <TooltipProvider>
      <EntryRequestBody
        item={entryToInboxItem(entry, main, 1, work)!}
        ts={i18n.getFixedT('en', 'session')}
        onAnswered={vi.fn()}
        onEnlargeDecision={vi.fn()}
        onClose={vi.fn()}
      />
    </TooltipProvider>,
  )
  await settle()
  expect(text()).toContain('· No project')
  expect(text()).not.toContain('/main/app')
})

it.each(['overview', 'inbox'])('identifies the working computer inside %s', async (place) => {
  const ask = item()
  const entry = { ...forwardedEntry(ask), workHostId: 'studio', workHostName: 'Studio' }
  const main = {
    ...ask.summary,
    projectPath: '/main/app',
    bot: { botId: 'release-bot', role: 'main' as const, sourceKind: 'main' as const },
  }
  const work = {
    ...main,
    id: sessionKey('studio', 'work'),
    projectPath: '/remote/app',
    bot: { ...main.bot, role: 'work' as const },
  }
  useSessionsStore.getState().upsertMany([main, work])
  const requestItem = entryToInboxItem(entry, main, 1, work)!
  useInboxRequestsStore.getState().setBucket(main.id, {
    signature: 'fixture',
    entries: [entry],
    askedAt: {},
    suggestions: [],
    loaded: true,
    error: null,
  })
  const Body = place === 'inbox' ? EntryRequestBody : RequestCardBody
  render(
    <TooltipProvider>
      <Body
        item={requestItem}
        ts={i18n.getFixedT('en', 'session')}
        onAnswered={vi.fn()}
        onEnlargeDecision={vi.fn()}
        onClose={vi.fn()}
      />
    </TooltipProvider>,
  )
  await settle()
  expect(text()).toContain('Studio')
  expect(text()).toContain('/remote/app')
  expect(text()).not.toContain('/main/app')
  fireEvent.click(button('Allow once')!)
  await settle()
  expect(answer.mock.calls[0]).toMatchObject([null, { sessionId: main.id, requestId: 'req' }])
})

it('marks LF in a file name', async () => {
  await show(
    item(
      { options: [deny, once, always] },
      { toolKind: 'read', title: 'Read', rawInput: undefined, locations: [{ path: 'one\ntwo' }] },
    ),
  )
  expect(text()).toContain('one↵two')
})

it('keeps separate targets for single-use options', async () => {
  await show(
    item({
      options: [
        { ...once, name: 'Allow path A' },
        { ...once, id: 'once2', name: 'Allow path B' },
        deny,
      ],
    }),
  )
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it('does not show a grant for an empty command', async () => {
  await show(item(dangerous, { rawInput: '{}' }))
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it('remote goes offline while open', async () => {
  await show(item(dangerous, {}, 'studio'))
  reviewRisk()
  button('Allow once')!.focus()
  act(() =>
    useHostsStore.setState(({ status }) => {
      assert(status?.hosts, 'Expected the seeded remote hosts')
      return {
        status: {
          ...status,
          hosts: status.hosts.map((h) => ({ ...h, connection: { state: 'offline' as const } })),
        },
      }
    }),
  )
  sendKey(dialog())
  expect(document.activeElement).toBe(dialog())
  expect(text()).toContain('Studio is offline')
  expect(button('Allow once')).toBeUndefined()
  expect(ids()).toEqual([])
})

it('settled elsewhere advances to different entry with pause', async () => {
  const a = item({ requestId: 'a1' }, { id: 'e1' })
  const b = item({ requestId: 'b1' }, { id: 'e2' })
  const { rerender } = render(card(a, b))
  await settle()
  rerender(card(b))
  fireEvent.click(button('Allow once')!, { detail: 1 })
  sendKey(dialog())
  expect(ids()).toEqual([])
})

it('permission is not reversed after closing receipt', async () => {
  await show()
  await act(async () => {
    fireEvent.click(button('Allow once')!)
  })
  expect(button('Ask to pause')!.getAttribute('aria-description')).toContain('does not revoke')
  act(() => useInboxUiStore.getState().closeRequestCard())
  expect(button('Undo')).toBeUndefined()
  expect(ids()).toEqual(['req'])
})

it('scope rule details never authorize here', async () => {
  await show(
    item({
      options: [
        deny,
        once,
        { ...always, ruleMeta: { label: { key: 'permission.allowAlways' as const } } },
      ],
    }),
  )
  expect(button('Always allow')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it('a new request during the last receipt must not consume Mod Enter', async () => {
  const { rerender } = await show(item({ requestId: 'p1' }))
  await act(async () => {
    fireEvent.click(button('Allow once')!)
  })
  rerender(card())
  expect(button('Ask to pause')).toBeDefined()
  rerender(card(item({ ...dangerous, requestId: 'p2' }, { id: 'later' })))
  sendKey(dialog())
  expect(ids()).toEqual(['p1'])
})

it('the bar itself refuses a second key on automatic advance', async () => {
  useTasksStore.setState({ summaries: {} })
  useInboxUiStore.setState({ requestCardOpen: false })
  const a = item({ requestId: 'q1', questions: [question] }, { id: 'q1' })
  const b = item({ requestId: 'q2', questions: [question] }, { id: 'q2' })
  useSessionsStore.setState({
    byId: { waiting: { ...a.summary, permissionCount: 2, directPermissionCount: 2 } },
  })
  useInboxRequestsStore.getState().setBucket('waiting', {
    signature: 'old',
    entries: [a.entry, b.entry],
    askedAt: { q1: 20, q2: 10 },
    suggestions: [],
    loaded: true,
    error: null,
  })
  const { container } = render(
    <TooltipProvider>
      <RequestBar />
    </TooltipProvider>,
  )
  await settle()
  const trigger = container.querySelector<HTMLButtonElement>('.k-ib-bar')!
  trigger.focus()
  fireEvent.click(trigger)
  await settle()
  await act(async () => {
    fireEvent.keyDown(dialog(), { key: '1' })
  })
  expect(ids()).toHaveLength(1)
  expect(button('Ask to pause')).toBeDefined()
  fireEvent.keyDown(dialog(), { key: '1' })
  expect(ids()).toHaveLength(1)
})

it('respects recently refreshed in-place same-entry permission through the store', async () => {
  const old = item({ requestId: 'old' }, { rawInput: 'echo original' })
  const { rerender } = await show(old)
  const next = item({ requestId: 'new' }, { rawInput: 'echo new' })
  act(() =>
    useThreadsStore.setState({
      replicas: {
        waiting: {
          status: 'ready',
          state: {
            order: ['ask'],
            byId: { ask: next.entry },
            session: next.summary,
          },
        },
      } as never,
    }),
  )
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
  rerender(card(next))
  expect(text()).toContain('echo new')
  fireEvent.click(button('Allow once')!, { detail: 1 })
  expect(ids()).toEqual([])
})

it('routes automatic escalations to the session', async () => {
  await show(
    item({
      autoReview: {
        decision: 'escalated',
        trigger: { type: 'cross_project_isolation', detail: 'Review the other workspace' },
      },
    }),
  )
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it('does not offer even a generic persistent grant', async () => {
  await show(item({ options: [deny, once, always] }))
  expect(button('Always allow')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it('an online host with a kept page must wait for a current snapshot', async () => {
  const ask = item(dangerous, {}, 'studio')
  useThreadsStore.setState({
    replicas: {
      [ask.sessionId]: {
        status: 'loading',
        kept: true,
        state: {
          order: [],
          byId: {},
          session: ask.summary,
        },
      },
    } as never,
  })
  const { rerender } = await show(ask)
  expect(button('Allow once')).toBeUndefined()
  sendKey(dialog())
  expect(ids()).toEqual([])
  const updated = item({ requestId: 'current' }, { rawInput: 'echo current' }, 'studio')
  act(() =>
    useThreadsStore.setState({
      replicas: {
        [ask.sessionId]: {
          status: 'ready',
          state: { order: ['ask'], byId: { ask: updated.entry }, session: updated.summary },
        },
      } as never,
    }),
  )
  expect(button('Allow once')).toBeUndefined()
  rerender(card(updated))
  expect(text()).toContain('echo current')
  expect(button('Allow once')).toBeDefined()
  fireEvent.click(button('Allow once')!, { detail: 1 })
  expect(ids()).toEqual([])
})

it('60 summaries, two hosts: no bar commits for unrelated replica changes', async () => {
  const sessions = Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => {
      const id = sessionKey(i % 2 === 0 ? null : 'studio', 's' + i)
      return [
        id,
        {
          ...useSessionsStore.getState().byId[i < 2 ? 'waiting' : 'running']!,
          id,
          permissionCount: i < 2 ? 1 : 0,
          directPermissionCount: i < 2 ? 1 : 0,
        },
      ]
    }),
  )
  useSessionsStore.setState({ byId: sessions })
  useTasksStore.setState({ summaries: {} })
  useInboxUiStore.setState({ requestCardOpen: false })
  let commits = 0
  const { container } = render(
    <TooltipProvider>
      <Profiler
        id="bar"
        onRender={() => {
          commits++
        }}
      >
        <RequestBar />
      </Profiler>
    </TooltipProvider>,
  )
  await settle()
  expect(container.querySelector('.k-ib-bar')?.textContent).toContain('2 need you')
  commits = 0
  for (let i = 0; i < 20; i++) {
    act(() =>
      useThreadsStore.setState({
        replicas: {
          s2: { status: 'ready', state: { order: [], byId: {}, session: sessions.s2 } },
        } as never,
      }),
    )
  }
  expect(commits).toBe(0)
  act(() =>
    useThreadsStore.setState({
      replicas: {
        s0: { status: 'ready', state: { order: [], byId: {}, session: sessions.s0 } },
      } as never,
    }),
  )
  expect(commits).toBeGreaterThan(0)
})

it('moves focus into the dialog and back to the trigger', async () => {
  const anchorRef = createRef<HTMLButtonElement>()
  render(
    <TooltipProvider>
      <button ref={anchorRef}>Trigger</button>
      <RequestCard requests={[item()]} anchorRef={anchorRef} />
    </TooltipProvider>,
  )
  await settle()
  expect(document.activeElement).toBe(dialog())
  fireEvent.keyDown(dialog(), { key: 'Escape' })
  expect(document.activeElement).toBe(anchorRef.current)
})

it.each(['dialog', 'menu', 'listbox', 'alertdialog'])(
  'ignores shortcuts behind a %s',
  async (role) => {
    await show(item(dangerous))
    reviewRisk()
    const overlay = document.createElement('div')
    overlay.setAttribute('role', role)
    document.body.append(overlay)
    try {
      dialog().focus()
      sendKey(dialog())
      expect(ids()).toEqual([])
    } finally {
      overlay.remove()
    }
  },
)

it('leaves focus in the overlying menu on a request change', async () => {
  const a = item({ requestId: 'a' }, { id: 'a' })
  const b = item({ requestId: 'b' }, { id: 'b' })
  render(card(a, b))
  await settle()
  const menu = document.createElement('button')
  menu.setAttribute('role', 'menu')
  document.body.append(menu)
  try {
    menu.focus()
    act(() => useInboxUiStore.getState().setActiveRequestKey(b.key))
    expect(document.activeElement).toBe(menu)
  } finally {
    menu.remove()
  }
})

it('ignores shortcuts when the window loses focus', async () => {
  await show(item(dangerous))
  reviewRisk()
  vi.mocked(document.hasFocus).mockReturnValue(false)
  sendKey(dialog())
  expect(ids()).toEqual([])
})

it('allows a deliberate shortcut from a protected button', async () => {
  await show(item(dangerous))
  reviewRisk()
  const grant = button('Allow once')!
  grant.focus()
  sendKey(grant)
  expect(ids()).toEqual(['req'])
})

it('drops a press held through the reveal pause and accepts a fresh click', async () => {
  await show(item({}, { rawInput: 'x'.repeat(350) }))
  const reveal = button('Show full request')!
  reveal.focus()
  fireEvent.click(reveal)
  const allow = button('Allow once')!
  fireEvent.pointerDown(allow)
  advancePastPause()
  fireEvent.click(allow, { detail: 1 })
  expect(ids()).toEqual([])
  expect(document.activeElement).toBe(dialog())
  fireEvent.click(allow, { detail: 1 })
  expect(ids()).toEqual(['req'])
})

it('permits immediate denial after revealing a command', async () => {
  await show(item({}, { rawInput: 'x'.repeat(350) }))
  fireEvent.click(button('Show full request')!)
  fireEvent.click(button('Deny')!, { detail: 1 })
  expect(answer).toHaveBeenCalledWith(null, expect.objectContaining({ optionId: 'deny' }))
})

it.each([
  { description: 'Only for this path' },
  { descriptionTemplate: { key: 'permission.allowAlways' as const } },
  { ruleMeta: { label: { key: 'permission.allowAlways' as const } } },
  { note: true },
])('routes a qualified once option to the session %#', async (extra) => {
  await show(item({ options: [{ ...once, ...extra }, deny] }))
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it('distinguishes projects on the same computer and keeps the full path on hover', async () => {
  const ask = item()
  const project = useProjectsStore.getState().projects[0]!
  const path = '/client/a/team/app'
  useProjectsStore.setState({
    projects: [path, '/client/b/team/app'].map((path) => ({ ...project, path })),
  })
  await show({ ...ask, projectPath: path, summary: { ...ask.summary, scratch: false } })
  const sub = dialog().querySelector<HTMLElement>('.k-ib-pop__sub')!
  expect(sub.textContent).toContain('a/team/app')
  expect(sub.title).toContain(path)
  expect(sub.title).not.toBe(path)
  expect(button('Allow once')).toBeDefined()
})

it('puts the remote computer before a long project and exposes both in the tooltip', async () => {
  const ask = item({}, {}, 'studio')
  const project = 'long-project'.repeat(30)
  await show({ ...ask, projectPath: '/' + project, summary: { ...ask.summary, scratch: false } })
  const sub = dialog().querySelector<HTMLElement>('.k-ib-pop__sub')!
  expect(sub.textContent).toBe('On Studio, ' + project)
  // yuyu: The tooltip includes the full path, even for unique project names.
  expect(sub.title).toBe('On Studio, /' + project)
})

it.each(['channel', 'webhook', 'routine'] as const)(
  'routes direct %s requests to the session',
  async (sourceKind) => {
    const ask = item(dangerous)
    await show({
      ...ask,
      summary: { ...ask.summary, bot: { botId: 'bot', role: 'work', sourceKind } },
    })
    expect(button('Allow once')).toBeUndefined()
    expect(button('Open session')).toBeDefined()
  },
)

it.each(['identity', 'command'])(
  'does not submit if the %s changes before React commits',
  async (change) => {
    const ask = item()
    await show(ask)
    const next =
      change === 'identity'
        ? item({ requestId: 'replacement' })
        : item({}, { rawInput: 'echo changed' })
    const allow = button('Allow once')!
    act(() => {
      useThreadsStore.setState({
        replicas: {
          waiting: {
            status: 'ready',
            state: {
              order: ['ask'],
              byId: { ask: next.entry },
              session: next.summary,
            },
          },
        } as never,
      })
      fireEvent.click(allow)
    })
    expect(ids()).toEqual([])
  },
)

it('detects a channel chat even when the session source says main', async () => {
  const ask = item(dangerous)
  const botId = 'release-bot'
  useBotsStore.setState((s) => ({
    byId: {
      ...s.byId,
      [botId]: {
        ...s.byId[botId]!,
        chats: [
          {
            kind: 'channel',
            id: 'external',
            sessionId: ask.sessionId,
            title: 'channel',
            archived: false,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  }))
  await show({
    ...ask,
    summary: {
      ...ask.summary,
      origin: 'bot_main',
      bot: { botId, role: 'main', sourceKind: 'main' },
    },
  })
  expect(button('Allow once')).toBeUndefined()
  expect(button('Open session')).toBeDefined()
})

it.each(['unknown', 'webhook'] as const)(
  'routes a forwarded request with %s origin to the session',
  async (origin) => {
    const ask = item(dangerous)
    await show({
      ...ask,
      entry: forwardedEntry(ask),
      workSummary:
        origin === 'unknown'
          ? undefined
          : {
              ...ask.summary,
              id: 'work',
              bot: { botId: 'release-bot', role: 'work', sourceKind: origin },
            },
    })
    expect(button('Allow once')).toBeUndefined()
    expect(button('Open session')).toBeDefined()
  },
)
