import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentId, SideChatEntry, ThreadEntry } from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { useKeyboardShortcuts } from '@renderer/app/shortcuts'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { restoreAttachments } from '@renderer/features/session/composer/attachments'
import { Composer } from '@renderer/features/session/composer/composer'
import {
  addDraftQuote,
  draftQuotes,
  quoteToken,
  setDraftQuotes,
  switchSideQuote,
} from '@renderer/features/session/composer/draft-quotes'
import {
  clearDraft,
  flushDraft,
  parseDraft,
  readDraft,
  writeDraft,
} from '@renderer/features/session/composer/drafts'
import LegacySideChat from '@renderer/features/side-window/legacy-side'
import {
  hideSide,
  keepSide,
  loadSides,
  openSide,
  pickEarlier,
  pickNoticeSide,
} from '@renderer/features/side-window/side-actions'
import { SideChatContext } from '@renderer/features/side-window/side-context'
import SideWindow from '@renderer/features/side-window/side-window'
import { useSideComposer } from '@renderer/features/side-window/use-side-composer'
import { useLoadedSides } from '@renderer/features/side-window/use-sides'
import { forgetSessionHost, markSessionLocal } from '@renderer/lib/host'
import { useAgentsStore } from '@renderer/stores/agents'
import { draftAttachments, setDraftAttachments } from '@renderer/stores/attachments'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSideChat, sideDraft, useSideChatStore } from '@renderer/stores/side-chat'
import { setSideWindow, sideWindowOf, useSidesStore } from '@renderer/stores/sides'
import { useThreadsStore } from '@renderer/stores/threads'
import { openSession, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const AGENT = 'codex' as AgentId

// See input-history.render.test.tsx for both.
document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation())
MotionGlobalConfig.skipAnimations = true

function thread(id: string, entries: SideChatEntry[] = []) {
  return {
    status: 'ready',
    older: null,
    loadingOlder: false,
    olderFailure: null,
    gap: null,
    state: {
      order: [],
      byId: {},
      session: {
        id,
        agentId: AGENT,
        projectPath: '/Users/me/code/app',
        status: 'ready',
        origin: 'user',
        parentId: null,
        title: id,
        commands: [],
        config: [],
        queue: [],
        sideChat: { route: 'codex', answerAgent: null, entries, queue: [], canSteer: false },
      },
    },
  }
}

const agents = window.kettu.agents

beforeEach(() => {
  seedStores()
  markSessionLocal('pinned')
  useSideChatStore.setState(useSideChatStore.getInitialState())
  useSidesStore.setState(useSidesStore.getInitialState())
  Object.assign(window.kettu, { agents: { request: () => new Promise(() => {}) } })
  useThreadsStore.setState({
    replicas: { pinned: thread('pinned'), finished: thread('finished') } as never,
  })
})

afterEach(() => {
  cleanup()
  Object.assign(window.kettu, { agents })
  forgetSessionHost('pinned')
  forgetSessionHost('side-draft')
  setDraftAttachments('side-draft', [])
  setDraftQuotes('side-draft', [])
  setDraftQuotes('pinned', [])
  clearDraft('side-draft')
  clearDraft('pinned')
  useSideChatStore.setState(useSideChatStore.getInitialState())
  useSidesStore.setState(useSidesStore.getInitialState())
  document.body.replaceChildren()
  useSettingsStore.setState((s) => ({
    settings: { ...s.settings, shortcuts: { ...s.settings.shortcuts, overrides: {} } },
  }))
})

/** A session with its side chat, whose column may stay on the session before for a moment. */
function page(id: string, side = id) {
  return (
    <TooltipProvider>
      <aside className="ui-as-side">
        <button type="button">row</button>
      </aside>
      <Composer key={id} sessionId={id} agentName="Codex" trayAgentId={AGENT} trayHostId={null} />
      <section data-side-window="">
        <LegacySideChat key={`side-${side}`} sessionId={side} />
      </section>
    </TooltipProvider>
  )
}

const sideInput = () => document.querySelector<HTMLTextAreaElement>('[data-side-chat-input]')
const inComposer = () => document.activeElement?.closest('.cm-content') != null

it('gives a side chat the focus once, and the composer each time a session is switched to', async () => {
  const { rerender } = render(page('pinned'))
  await settle()
  expect(inComposer()).toBe(true)
  const methods: string[] = []
  Object.assign(window.kettu, {
    agents: {
      request: (method: string) => {
        if (!method.startsWith('sessions.side')) return new Promise(() => {})
        methods.push(method)
        return Promise.reject(Object.assign(new Error('old host'), { code: 'unknown_method' }))
      },
    },
  })
  await act(async () => {
    await loadSides('pinned')
  })
  expect(sideWindowOf('pinned')).toMatchObject({ open: false, setup: { way: 'old' } })
  expect(inComposer()).toBe(true)
  act(() => openSide('pinned', { question: 'question from /btw' }))
  await settle()
  expect(methods).toEqual(['sessions.sides', 'sessions.sides'])
  expect(sideInput()?.value).toBe('question from /btw')
  expect(useSideChatStore.getState().focus['pinned']).toBeUndefined()
  expect(document.activeElement).toBe(sideInput())

  rerender(page('finished', 'pinned'))
  await settle()
  expect(inComposer()).toBe(true)
  rerender(page('finished'))
  await settle()
  rerender(page('pinned'))
  await settle()
  expect(inComposer()).toBe(true)

  act(() => openSideChat('pinned', 'a passage'))
  expect(sideDraft('pinned').quote).toBe('a passage')
  expect(document.activeElement).toBe(sideInput())
})

it('takes focus from a button in the previous session side window', async () => {
  const { getByRole, rerender } = render(page('pinned'))
  await settle()
  const clear = getByRole('button', { name: 'Clear' })
  act(() => clear.focus())
  expect(document.activeElement).toBe(clear)
  rerender(page('finished', 'pinned'))
  await settle()
  expect(clear.isConnected).toBe(true)
  expect(inComposer()).toBe(true)
})

it('takes the focus from the row a session was opened with, and not again later', async () => {
  const { rerender } = render(page('pinned'))
  await settle()
  const row = document.querySelector<HTMLElement>('.ui-as-side button')!
  act(() => row.focus())
  rerender(page('finished'))
  await settle()
  expect(inComposer()).toBe(true)

  act(() => row.focus())
  for (const status of ['running', 'ready'] as const) {
    act(() =>
      useThreadsStore.setState((s) => {
        const replica = s.replicas['finished']!
        const state = replica.state!
        return {
          replicas: {
            ...s.replicas,
            finished: { ...replica, state: { ...state, session: { ...state.session, status } } },
          },
        }
      }),
    )
    await settle()
  }
  expect(document.activeElement).toBe(row)
})

it("lets the user's own shortcuts through in the side chat's input, not in another", () => {
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      shortcuts: { ...s.settings.shortcuts, overrides: { nextSession: 'Mod+Shift+U' } },
    },
  }))
  act(() => openSession('pinned', '/Users/dev/app'))
  renderHook(() => useKeyboardShortcuts())
  const press = (mark: boolean): boolean => {
    const input = document.createElement('textarea')
    if (mark) input.dataset['sideChatInput'] = 'pinned'
    document.body.append(input)
    input.focus()
    const mac = window.kettu.platform === 'darwin'
    const event = new KeyboardEvent('keydown', {
      key: 'U',
      code: 'KeyU',
      shiftKey: true,
      ctrlKey: !mac,
      metaKey: mac,
      bubbles: true,
      cancelable: true,
    })
    act(() => void input.dispatchEvent(event))
    return event.defaultPrevented
  }
  const shown = vi.fn()
  const stop = useViewStore.subscribe(shown)
  expect(press(false)).toBe(false)
  expect(shown).not.toHaveBeenCalled()
  expect(press(true)).toBe(true)
  expect(shown).toHaveBeenCalled()
  stop()
})

it('does not switch to the legacy protocol when access is denied', async () => {
  const denied = Object.assign(new Error('denied'), { code: 'forbidden' })
  const request = vi
    .fn()
    .mockRejectedValueOnce(Object.assign(new Error('old host'), { code: 'unknown_method' }))
    .mockRejectedValue(denied)
  Object.assign(window.kettu, { agents: { request } })
  await expect(loadSides('pinned')).resolves.toMatchObject({ way: 'old' })
  await expect(loadSides('pinned')).rejects.toBe(denied)
  expect(sideWindowOf('pinned')).toMatchObject({ open: false, setup: null })
  expect(request).toHaveBeenCalledTimes(2)
})

it('clears only the submitted draft after a delayed side question arrives (#7078)', async () => {
  const failed: SideChatEntry = {
    id: 'failed',
    question: 'failed question',
    quote: 'original passage',
    agentId: AGENT,
    route: 'codex',
    status: 'failed',
    answer: '',
    steps: [],
    saw: null,
    error: null,
    askedAt: 1,
    answeredAt: 2,
  }
  useThreadsStore.setState({ replicas: { pinned: thread('pinned', [failed]) } as never })
  const asked: { question: string; quote?: string }[] = []
  let answer: () => void
  let fail: (error: Error) => void
  Object.assign(window.kettu, {
    agents: {
      request: (method: string, params: (typeof asked)[number]) =>
        new Promise((resolve, reject) => {
          if (method !== 'sessions.sideAsk') return
          asked.push(params)
          answer = () => resolve({ outcome: 'started' })
          fail = reject
        }),
    },
  })

  const view = render(
    <TooltipProvider>
      <LegacySideChat sessionId="pinned" />
    </TooltipProvider>,
  )
  const input = sideInput()!
  const type = (value: string) => fireEvent.change(input, { target: { value } })
  const send = () => fireEvent.click(view.getByRole('button', { name: 'Send' }))
  const arrive = async () => {
    await act(async () => answer())
  }

  type('first')
  expect(input.value).toBe('first')
  send()
  expect(asked.map((q) => q.question)).toEqual(['first'])
  type('second')
  await arrive()
  expect(asked).toHaveLength(1)
  expect(input.value).toBe('second')
  expect(sideDraft('pinned').text).toBe('second')

  type('first')
  send()
  expect(asked.map((q) => q.question)).toEqual(['first', 'first'])
  type('')
  type('first')
  await arrive()
  expect(input.value).toBe('first')
  expect(sideDraft('pinned').text).toBe('first')

  send()
  expect(asked.map((q) => q.question)).toEqual(['first', 'first', 'first'])
  await arrive()
  expect(input.value).toBe('')
  expect(useSideChatStore.getState().drafts['pinned']).toBeUndefined()

  type('keep me during retry')
  fireEvent.click(view.getByRole('button', { name: 'Retry' }))
  expect(asked).toHaveLength(4)
  expect(asked[3]).toMatchObject({ question: failed.question, quote: failed.quote })
  await arrive()
  expect(input.value).toBe('keep me during retry')

  send()
  expect(asked[4]?.question).toBe('keep me during retry')
  await act(async () => fail(new Error('side ask failed')))
  expect(input.value).toBe('keep me during retry')
  expect(view.getByRole('alert').textContent).toBe('side ask failed')
})

function showSideThread(agentId: AgentId, entries: ThreadEntry[]) {
  const id = 'side-draft'
  const replica = thread(id)
  useThreadsStore.setState((s) => ({
    replicas: {
      ...s.replicas,
      [id]: {
        ...replica,
        state: {
          session: { ...replica.state.session, parentId: 'pinned', agentId },
          order: entries.map((entry) => entry.id),
          byId: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
        },
      } as never,
    },
  }))
}

function exchange(question: string, answer: string): ThreadEntry[] {
  return [
    { kind: 'user', id: 'u', at: 1, content: [{ type: 'text', text: question }] },
    { kind: 'agent', id: 'a', at: 2, markdown: answer, streaming: false, attachments: [] },
    { kind: 'turn_end', id: 'end', stopReason: 'end_turn', durationMs: 1 },
  ]
}

it('selects a notified side chat only under its own host and parent', () => {
  const base = useSessionsStore.getState().byId.pinned!
  const parent = 'kettu-host:studio:pinned'
  const side = 'kettu-host:studio:review'
  const sessions = useSessionsStore.getState()
  sessions.upsert({ ...base, id: parent })
  sessions.upsert({ ...base, id: 'review', side: { of: 'pinned', access: 'read', readAt: 1 } })
  sessions.upsert({ ...base, id: side, side: { of: 'other', access: 'read', readAt: 1 } })
  pickNoticeSide(parent, 'review')
  expect(sideWindowOf(parent).open).toBe(false)
  sessions.upsert({ ...base, id: side, side: { of: parent, access: 'read', readAt: 1 } })
  pickNoticeSide(parent, 'review')
  expect(sideWindowOf(parent)).toMatchObject({ open: true, shown: side })
})

it.each([
  { agentId: 'opencode', mainAgent: 'codex', readOnly: true },
  { agentId: 'codex', mainAgent: 'opencode', readOnly: false },
] as const)('checks read-only for the $agentId side chat', ({ agentId, mainAgent, readOnly }) => {
  const mainId = 'pinned'
  const sideId = 'side-read-only'
  onTestFinished(() => useSessionsStore.getState().remove(sideId))
  const sessions = useSessionsStore.getState()
  const main = sessions.byId[mainId]
  if (!main) throw new Error('Missing main session')
  sessions.upsert({ ...main, agentId: mainAgent })
  sessions.upsert({
    ...main,
    id: sideId,
    agentId,
    parentId: mainId,
    side: { of: mainId, access: 'follow', readAt: 1 },
  })
  setSideWindow(mainId, {
    open: true,
    shown: sideId,
    setup: { way: 'cached', readOnly, rereads: null },
  })
  const { result } = renderHook(useSideComposer, {
    wrapper: ({ children }) => (
      <SideChatContext.Provider value={{ mainId, sideId }}>{children}</SideChatContext.Provider>
    ),
  })
  const read = result.current?.mode.approvalModes?.find((mode) => mode.id === 'read')
  expect(read?.disabled).toBe(agentId === 'opencode')
})

it('asks OpenCode in a side chat that follows the main chat permissions', async () => {
  const main = 'pinned'
  const id = 'side-draft'
  markSessionLocal(id)
  const agentId = 'opencode' as AgentId
  useAgentsStore.setState((s) => ({
    byId: { ...s.byId, [agentId]: { ...s.byId[agentId]!, disabled: false } },
  }))
  const parent = { ...useSessionsStore.getState().byId[main]!, agentId }
  useSessionsStore.getState().upsert(parent)
  const side = {
    ...parent,
    id,
    parentId: main,
    side: { of: main, access: 'follow' as const, readAt: null },
  }
  showSideThread(agentId, [])
  const queued: unknown[] = []
  Object.assign(window.kettu, {
    agents: {
      request: async (method: string, params: unknown) => {
        if (method === 'sessions.sides')
          return { way: 'uncached', readOnly: false, rereads: null, sides: [] }
        if (method === 'sessions.sideOpen') return side
        if (method !== 'sessions.queue') return new Promise(() => {})
        queued.push(params)
        return { itemId: 'queued' }
      },
    },
  })
  const question = 'Which file changed?'
  writeDraft(id, question)
  const view = render(
    <TooltipProvider>
      <SideWindow sessionId={main} />
    </TooltipProvider>,
  )
  act(() => openSide(main))
  await settle()
  expect(sideWindowOf(main).shown).toBe(id)
  const mode = await view.findByRole('button', { name: 'Match main chat' })
  fireEvent.click(mode)
  const cannotHold = await view.findByText(/cannot be held to reading/)
  expect(cannotHold.closest('[aria-disabled="true"]')).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  act(() => emitAppEvent({ kind: 'send-composer', sessionId: id, paneId: null }))
  await settle()
  expect(queued).toMatchObject([{ sessionId: id, content: [{ type: 'text', text: question }] }])
  act(() => {
    useSessionsStore.getState().upsert({ ...side, side: { ...side.side, readAt: 1 } })
    showSideThread(agentId, exchange(question, 'Only the README changed.'))
  })
  expect(await view.findByText('Only the README changed.')).toBeTruthy()
})

it('keeps a side chat readable without sending or losing its draft while setup is unknown', async () => {
  const main = 'pinned'
  const id = 'side-draft'
  markSessionLocal(id)
  useSessionsStore.getState().upsert({
    ...useSessionsStore.getState().byId[main]!,
    id,
    parentId: main,
    side: { of: main, access: 'read', readAt: 1 },
  })
  showSideThread(AGENT, exchange('Which file?', 'The earlier answer.'))
  setSideWindow(main, { open: true, shown: id, setup: null })
  const request = vi.fn(() => new Promise(() => {}))
  Object.assign(window.kettu, { agents: { request } })
  writeDraft(id, 'Keep this question')
  const view = render(
    <TooltipProvider>
      <SideWindow sessionId={main} />
    </TooltipProvider>,
  )
  expect(await view.findByText('The earlier answer.')).toBeTruthy()
  for (const setup of [null, { way: 'none' as const, readOnly: false, rereads: null }]) {
    act(() => setSideWindow(main, { setup }))
    expect(view.getByText('The earlier answer.')).toBeTruthy()
    act(() => emitAppEvent({ kind: 'send-composer', sessionId: id, paneId: null }))
    await settle()
    expect(request).not.toHaveBeenCalledWith('sessions.queue', expect.anything())
    expect(readDraft(id)).toBe('Keep this question')
  }
  act(() => setSideWindow(main, { setup: { way: 'cached', readOnly: true, rereads: null } }))
  await settle()
  expect(view.container.querySelector('.cm-content')?.textContent).toContain('Keep this question')
})

it.each(['accepted', 'refused', 'changed quote'])(
  'keeps /btw on disk until an older host accepts the question (%s)',
  async (outcome) => {
    const sessionId = 'pinned'
    const changed = outcome === 'changed quote'
    const command = changed ? '/btw [[quote:q1]]' : '/btw preserved'
    if (changed) {
      setDraftQuotes(sessionId, [
        {
          id: 'q1',
          text: 'preserved',
          side: { sessionId: 's2', name: 'Review', what: 'summary', other: 'Full chat' },
        },
      ])
    }
    const saved = () => parseDraft(localStorage.getItem(`draft:${sessionId}`) ?? '').text
    const receipt = Promise.withResolvers<void>()
    const request = vi.fn(async (method: string) => {
      if (method === 'sessions.sides') {
        throw Object.assign(new Error('old host'), { code: 'unknown_method' })
      }
      if (method !== 'sessions.sideAsk') throw new Error(`Unexpected request: ${method}`)
      await receipt.promise
      return { outcome: 'started' }
    })
    Object.assign(window.kettu, { agents: { request } })
    writeDraft(sessionId, command)
    flushDraft(sessionId)
    expect(saved()).toBe(command)
    openSide(sessionId, { question: 'preserved', command })
    await settle()
    expect(saved()).toBe(command)
    expect(request.mock.calls).toMatchObject([
      ['sessions.sides', { sessionId }],
      ['sessions.sideAsk', { sessionId, question: 'preserved' }],
    ])
    expect(sideDraft(sessionId).text).toBe('')

    const edited = `${command}\n\nNew paragraph`
    writeDraft(sessionId, edited)
    if (changed) switchSideQuote(sessionId, 'q1')
    flushDraft(sessionId)
    if (outcome === 'refused') receipt.reject(new Error('Question refused'))
    else receipt.resolve()
    await settle()
    const remaining = outcome === 'accepted' ? 'New paragraph' : edited
    expect(readDraft(sessionId)).toBe(remaining)
    expect(saved()).toBe(remaining)
    if (changed) expect(draftQuotes(sessionId)[0]?.text).toBe('Full chat')
    if (outcome === 'refused') expect(sideWindowOf(sessionId).error).toBe('Question refused')
  },
)

it.each([false, true])('sends /btw alone (side draft %s)', async (prior) => {
  const main = 'pinned'
  const id = 'side-draft'
  markSessionLocal(id)
  const side = {
    ...useSessionsStore.getState().byId[main]!,
    id,
    parentId: main,
    side: { of: main, access: 'read' as const, readAt: null },
  }
  useSessionsStore.getState().upsert(side)
  useThreadsStore.setState((s) => ({ replicas: { ...s.replicas, [id]: thread(id) as never } }))
  setSideWindow(main, {
    open: true,
    shown: id,
    setup: { way: 'cached', readOnly: true, rereads: null },
  })
  const queued: unknown[] = []
  const receipt = Promise.withResolvers<void>()
  Object.assign(window.kettu, {
    agents: {
      request: async (method: string, params: unknown) => {
        if (method === 'sessions.sides') {
          return { sides: [side], way: 'cached', readOnly: true, rereads: null }
        }
        if (method !== 'sessions.queue') return new Promise(() => {})
        queued.push(params)
        await receipt.promise
        return { itemId: 'queued' }
      },
    },
  })
  const quote = prior ? addDraftQuote(id, '', { text: 'private passage' }) : null
  const text = quote ? `private draft ${quoteToken(quote.id)}` : ''
  if (prior) {
    const attachment = {
      id: 'memory-file',
      name: 'memo.txt',
      type: 'file' as const,
      size: 3,
      mimeType: 'text/plain',
      sent: null,
      uri: null,
      thumb: null,
      blob: null,
    }
    restoreAttachments(id, [{ type: 'ref', ref: { kind: 'attachment', attachment } }])
  }
  writeDraft(id, text)
  writeDraft(main, '/btw only this')
  render(
    <TooltipProvider>
      <Composer sessionId={main} agentName="Codex" trayAgentId={AGENT} trayHostId={null} />
      <SideWindow sessionId={main} />
    </TooltipProvider>,
  )
  await settle()
  act(() => emitAppEvent({ kind: 'send-composer', sessionId: main, paneId: null }))
  await settle()
  expect(queued).toHaveLength(1)
  expect(queued[0]).toMatchObject({ sessionId: id })
  expect((queued[0] as { content: unknown }).content).toEqual([{ type: 'text', text: 'only this' }])
  expect(readDraft(id)).toBe(text)
  expect(draftAttachments(id).map((item) => item.attachment?.id)).toEqual(
    prior ? ['memory-file'] : [],
  )
  expect(readDraft(main)).toBe('/btw only this')
  if (prior) {
    expect(draftQuotes(id)).toEqual([quote])
    // Deleting and retyping the same command makes it a new edit.
    writeDraft(main, '')
    writeDraft(main, '/btw only this')
  }
  await act(async () => receipt.resolve())
  await settle()
  expect(readDraft(main)).toBe(prior ? '/btw only this' : '')
})

it.each(['kept', 'denied', 'close', 'separate', 'none', 'open-error', 'side-kept'])(
  'keeps one /btw draft when the side chat cannot receive it (%s)',
  async (mode) => {
    const main = 'pinned'
    const id = 'side-draft'
    const raw = '/btw  original\nquestion  '
    const list = Promise.withResolvers<void>()
    const methods: string[] = []
    Object.assign(window.kettu, {
      agents: {
        request: async (method: string) => {
          if (!method.startsWith('sessions.')) return new Promise(() => {})
          methods.push(method)
          if (method === 'sessions.sides') {
            if (mode === 'denied') throw Object.assign(new Error('denied'), { code: 'forbidden' })
            if (mode === 'close') await list.promise
            const way = mode === 'none' || mode === 'separate' ? mode : 'cached'
            return { sides: [], way, readOnly: way === 'cached', rereads: null }
          }
          if (method === 'sessions.sideOpen') {
            if (mode === 'open-error') throw new Error('offline')
            return {
              ...useSessionsStore.getState().byId[main],
              id,
              side: { of: main, access: 'read', readAt: null },
            }
          }
          return new Promise(() => {})
        },
      },
    })
    if (mode === 'kept' || mode === 'side-kept') {
      const key = mode === 'kept' ? main : id
      useThreadsStore.setState((s) => ({
        replicas: { ...s.replicas, [key]: { ...thread(key), kept: true } as never },
      }))
    }
    writeDraft(main, raw)
    const view = render(page(main))
    await settle()
    act(() => emitAppEvent({ kind: 'send-composer', sessionId: main, paneId: null }))
    if (mode === 'close') {
      act(() => hideSide(main))
      list.resolve()
    }
    await settle()
    view.rerender(page('finished'))
    await settle()
    view.rerender(page(main))
    await settle()
    expect(readDraft(main)).toBe(raw)
    expect(readDraft(id)).toBe('')
    expect(sideDraft(main).text).toBe('')
    expect(useSidesStore.getState().arriving?.send).not.toBe(true)
    expect(methods.includes('sessions.sides')).toBe(mode !== 'kept')
    expect(methods.includes('sessions.sideOpen')).toBe(
      mode === 'open-error' || mode === 'side-kept',
    )
    expect(methods).not.toContain('sessions.queue')
    expect(methods).not.toContain('sessions.sideAsk')
  },
)

it('reconnects an open legacy draft to one blank side chat without sending', async () => {
  const main = 'pinned'
  const id = 'side-draft'
  const methods: string[] = []
  const opening = Promise.withResolvers<void>()
  let upgraded = false
  Object.assign(window.kettu, {
    agents: {
      request: async (method: string) => {
        methods.push(method)
        if (method === 'sessions.sides') {
          if (!upgraded) throw Object.assign(new Error('old'), { code: 'unknown_method' })
          return { sides: [], way: 'cached', readOnly: true, rereads: null }
        }
        if (method === 'sessions.sideOpen') {
          await opening.promise
          return {
            ...useSessionsStore.getState().byId[main],
            id,
            parentId: main,
            side: { of: main, access: 'read', readAt: null },
          }
        }
        return new Promise(() => {})
      },
    },
  })
  openSide(main, { question: 'unsent legacy text' })
  await settle()
  expect(sideWindowOf(main).setup?.way).toBe('old')
  markSessionLocal(id)
  const view = render(
    <TooltipProvider>
      <SideWindow sessionId={main} />
    </TooltipProvider>,
  )
  await settle()
  const hook = renderHook((online: boolean) => useLoadedSides(main, online), {
    initialProps: false,
  })
  upgraded = true
  hook.rerender(true)
  await settle()
  expect(methods).toContain('sessions.sideOpen')
  act(() => openSide(main))
  await act(async () => opening.resolve())
  await settle()
  hook.rerender(false)
  hook.rerender(true)
  await settle()
  expect(sideWindowOf(main)).toMatchObject({ open: true, shown: id, setup: { way: 'cached' } })
  expect(methods.filter((method) => method === 'sessions.sideOpen')).toHaveLength(1)
  expect(methods).not.toContain('sessions.queue')
  expect(methods).not.toContain('sessions.sideAsk')
  expect(sideDraft(main).text).toBe('unsent legacy text')
  expect(view.container.querySelector('details')?.textContent).toContain('unsent legacy text')
  expect(readDraft(id)).toBe('')
  fireEvent.click(view.container.querySelector('button.ks-side__name')!)
  await settle()
  fireEvent.click(view.getByRole('menuitem', { name: 'Earlier side chat' }))
  await settle()
  expect(sideInput()?.value).toBe('unsent legacy text')
  fireEvent.change(sideInput()!, { target: { value: 'Continue editing' } })
  expect(sideDraft(main).text).toBe('Continue editing')
  expect(readDraft(id)).toBe('')
  expect(methods).not.toContain('sessions.sideAsk')
})

it('keeps an earlier chat selected when a fresh side chat finishes opening late', async () => {
  const main = 'pinned'
  const id = 'side-draft'
  markSessionLocal(id)
  const opening = Promise.withResolvers<void>()
  const request = vi.fn(async (method: string) => {
    if (method !== 'sessions.sideOpen') throw new Error(method)
    await opening.promise
    return {
      ...useSessionsStore.getState().byId[main],
      id,
      parentId: main,
      side: { of: main, access: 'read', readAt: null },
    }
  })
  Object.assign(window.kettu, { agents: { request } })
  setSideWindow(main, { open: true, setup: { way: 'cached', readOnly: true, rereads: null } })
  openSideChat(main, 'Earlier passage')
  pickEarlier(main)
  openSide(main, {
    fresh: true,
    passage: { text: 'New passage', entryId: 'a', start: 0, end: 11 },
  })
  const view = renderSideWindow()
  await settle()
  expect(view.container.querySelector('.ks-side__note')).not.toBeNull()
  expect(sideInput()).toBeNull()
  act(() => pickEarlier(main))
  expect(sideWindowOf(main).openingFresh).toBe(false)
  await act(async () => opening.resolve())
  await settle()
  expect(sideWindowOf(main).shown).toBe(main)
  expect(sideDraft(main).quote).toBe('Earlier passage')
  expect(readDraft(id)).toBe('')
  expect(request).toHaveBeenCalledTimes(1)
})

it('does not silently switch read-only access when keeping a side chat on an older host', async () => {
  const main = 'pinned'
  const id = 'side-draft'
  markSessionLocal(id)
  useSessionsStore.getState().upsert({
    ...useSessionsStore.getState().byId[main]!,
    id,
    parentId: main,
    status: 'running',
    side: { of: main, access: 'read', readAt: 1 },
  })
  setSideWindow(main, {
    open: true,
    shown: id,
    setup: { way: 'cached', readOnly: true, rereads: null },
  })
  const request = vi.fn(() => Promise.reject(new Error('Unexpected request')))
  Object.assign(window.kettu, { agents: { request } })
  await keepSide(main, id)
  expect(request).not.toHaveBeenCalled()
})

it('disables write actions in the side-window menu when viewing kept history or an unsupported agent', async () => {
  const main = 'pinned'
  const id = 'side-draft'
  markSessionLocal(id)
  const side = {
    ...useSessionsStore.getState().byId[main]!,
    id,
    parentId: main,
    title: 'Saved side',
    side: { of: main, access: 'read' as const, readAt: 1 },
  }
  useSessionsStore.getState().upsert(side)
  useThreadsStore.setState((s) => ({
    replicas: {
      ...s.replicas,
      [main]: { ...thread(main), kept: true } as never,
      [id]: thread(id) as never,
    },
  }))
  setSideWindow(main, {
    open: true,
    shown: id,
    setup: { way: 'cached', readOnly: true, rereads: null },
  })

  const view = render(
    <TooltipProvider>
      <SideWindow sessionId={main} />
    </TooltipProvider>,
  )
  await settle()

  const readDisabled = async () => {
    fireEvent.click(view.getByRole('button', { name: 'More' }))
    await settle()
    const item = (label: string) =>
      view.getByRole('menuitem', { name: label }).getAttribute('aria-disabled') === 'true'
    const state = {
      rename: item('Rename'),
      keep: item('Turn into a session'),
      exportItem: item('Export conversation…'),
      del: item('Delete'),
    }
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    return state
  }

  // Offline / kept main session disables Rename, Turn into a session, and Delete.
  expect(await readDisabled()).toEqual({
    rename: true,
    keep: true,
    exportItem: false,
    del: true,
  })

  // Kept side session alone also disables Rename, Turn into a session, and Delete.
  act(() => {
    useThreadsStore.setState((s) => ({
      replicas: {
        ...s.replicas,
        [main]: thread(main) as never,
        [id]: { ...thread(id), kept: true } as never,
      },
    }))
  })
  await settle()
  expect(await readDisabled()).toEqual({
    rename: true,
    keep: true,
    exportItem: false,
    del: true,
  })

  // Online session whose agent cannot ask in the side window disables only Turn into a session.
  act(() => {
    useThreadsStore.setState((s) => ({
      replicas: {
        ...s.replicas,
        [main]: thread(main) as never,
        [id]: thread(id) as never,
      },
    }))
    setSideWindow(main, { setup: { way: 'separate', readOnly: false, rereads: null } })
  })
  await settle()
  expect(await readDisabled()).toEqual({
    rename: false,
    keep: true,
    exportItem: false,
    del: false,
  })
})

function borrowedChat(agentId: AgentId) {
  const replica = thread('pinned')
  replica.state.session.agentId = agentId
  replica.state.session.sideChat.route = 'none'
  useSessionsStore.getState().upsert({ ...useSessionsStore.getState().byId.pinned!, agentId })
  useThreadsStore.setState({ replicas: { pinned: replica } as never })
}

function renderSideWindow() {
  return render(
    <TooltipProvider>
      <SideWindow sessionId="pinned" />
    </TooltipProvider>,
  )
}

it('picks an available agent for a first side question on an older computer', async () => {
  borrowedChat('gemini' as AgentId)
  const candidates = Promise.withResolvers<{ agents: { agentId: string; name: string }[] }>()
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.sides')
      throw Object.assign(new Error('old'), { code: 'unknown_method' })
    if (method === 'sessions.sideAgents') return candidates.promise
    return { outcome: 'started' }
  })
  Object.assign(window.kettu, { agents: { request } })
  openSide('pinned', { question: 'Explain this' })
  await settle()
  const view = renderSideWindow()
  const send = await view.findByRole('button', { name: 'Send' })
  expect(send.hasAttribute('disabled')).toBe(true)
  await act(async () => candidates.resolve({ agents: [{ agentId: 'codex', name: 'Codex' }] }))
  expect(request.mock.calls.filter(([m]) => m === 'sessions.sideAgents')).toHaveLength(1)
  expect(send.hasAttribute('disabled')).toBe(false)
  fireEvent.click(send)
  await settle()
  expect(request.mock.calls.filter(([m]) => m === 'sessions.sideAsk')).toMatchObject([
    ['sessions.sideAsk', { sessionId: 'pinned', agentId: 'codex', question: 'Explain this' }],
  ])
})

it('keeps the draft when the agent list fails and lets the user retry the lookup', async () => {
  borrowedChat('kimi' as AgentId)
  let attempts = 0
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.sideAgents' && ++attempts === 1) throw new Error('unavailable')
    return { agents: [] }
  })
  Object.assign(window.kettu, { agents: { request } })
  setSideWindow('pinned', {
    open: true,
    setup: { way: 'old', readOnly: false, rereads: null },
  })
  const view = renderSideWindow()
  await settle()
  fireEvent.change(sideInput()!, { target: { value: 'Still here' } })
  fireEvent.click(view.getByRole('button', { name: 'Retry' }))
  await settle()
  expect(attempts).toBe(2)
  expect(sideInput()?.value).toBe('Still here')
  expect(view.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true)
  expect(request.mock.calls.some(([m]) => m === 'sessions.sideAsk')).toBe(false)
})

it('does not offer a borrowed agent on a saved page', async () => {
  borrowedChat('gemini' as AgentId)
  const replica = useThreadsStore.getState().replicas.pinned!
  useThreadsStore.setState({ replicas: { pinned: { ...replica, kept: true } } })
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.sideAgents') return { agents: [{ agentId: 'codex', name: 'Codex' }] }
    return new Promise(() => {})
  })
  Object.assign(window.kettu, { agents: { request } })
  setSideWindow('pinned', {
    open: true,
    setup: { way: 'old', readOnly: false, rereads: null },
  })
  const view = renderSideWindow()
  await settle()
  fireEvent.change(sideInput()!, { target: { value: 'Not yet' } })
  expect(view.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true)
  expect(request.mock.calls.some(([m]) => m === 'sessions.sideAgents')).toBe(false)
})

it('uses the available answer agent for a first /btw on an older computer', async () => {
  borrowedChat('gemini' as AgentId)
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.sides')
      throw Object.assign(new Error('old'), { code: 'unknown_method' })
    if (method === 'sessions.sideAgents') return { agents: [{ agentId: 'codex', name: 'Codex' }] }
    return { outcome: 'started' }
  })
  Object.assign(window.kettu, { agents: { request } })
  writeDraft('pinned', '/btw this')
  openSide('pinned', { command: '/btw this', question: 'this' })
  await settle()
  expect(request.mock.calls.filter(([m]) => m === 'sessions.sideAsk')).toMatchObject([
    ['sessions.sideAsk', { sessionId: 'pinned', agentId: 'codex', question: 'this' }],
  ])
  expect(readDraft('pinned')).toBe('')
})

it('asks Codex beside a Cline conversation without opening a separate session', async () => {
  borrowedChat('cline' as AgentId)
  markSessionLocal('side-draft')
  const earlier = {
    ...useSessionsStore.getState().byId.pinned!,
    id: 'side-draft',
    parentId: 'pinned',
    title: 'Previous chat',
    side: { of: 'pinned', access: 'read', readAt: 1 },
  }
  useThreadsStore.setState((s) => ({
    replicas: { ...s.replicas, 'side-draft': thread('side-draft') as never },
  }))
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.sides') {
      return { sides: [earlier], way: 'separate', readOnly: false, rereads: null }
    }
    if (method === 'sessions.sideAgents') return { agents: [{ agentId: 'codex', name: 'Codex' }] }
    return { outcome: 'started' }
  })
  Object.assign(window.kettu, { agents: { request } })
  openSide('pinned', { passage: { text: 'This line', entryId: 'a', start: 1, end: 10 } })
  await settle()
  const view = renderSideWindow()
  await settle()
  expect(view.getByRole('button', { name: 'Open a session' })).toBeTruthy()
  expect(sideInput()).not.toBeNull()
  fireEvent.change(sideInput()!, { target: { value: 'Why?' } })
  fireEvent.click(view.getByRole('button', { name: 'Send' }))
  await settle()
  expect(request.mock.calls.filter(([m]) => m === 'sessions.sideAsk')).toMatchObject([
    ['sessions.sideAsk', { agentId: 'codex', question: 'Why?', quote: 'This line' }],
  ])
  fireEvent.click(view.container.querySelector('button.ks-side__name')!)
  await settle()
  fireEvent.click(view.getByRole('menuitem', { name: /Previous chat/ }))
  await settle()
  expect(sideInput()).toBeNull()
  fireEvent.click(view.container.querySelector('button.ks-side__name')!)
  await settle()
  fireEvent.click(view.getByRole('menuitem', { name: 'Side chat' }))
  await settle()
  expect(sideInput()).not.toBeNull()
  expect(request.mock.calls.some(([m]) => m === 'sessions.sideApart')).toBe(false)
  expect(request.mock.calls.some(([m]) => m === 'sessions.sideOpen')).toBe(false)
})

it('reopens earlier questions and their queue while keeping the new side draft separate', async () => {
  const failed: SideChatEntry = {
    id: 'older',
    question: 'Earlier question',
    quote: null,
    agentId: AGENT,
    route: 'codex',
    status: 'failed',
    answer: '',
    steps: [],
    saw: null,
    error: null,
    askedAt: 1,
    answeredAt: 2,
  }
  const parent = thread('pinned', [failed])
  const queued = { id: 'later', question: 'Queued question', quote: null, queuedAt: 3 }
  const session = parent.state.session
  const sideChat = { ...session.sideChat, queue: [queued] }
  useThreadsStore.setState({
    replicas: {
      pinned: { ...parent, state: { ...parent.state, session: { ...session, sideChat } } },
    } as never,
  })
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.sideAsk') return { outcome: 'started' }
    if (method === 'sessions.sideUnqueue') return { removed: true }
    return new Promise(() => {})
  })
  Object.assign(window.kettu, { agents: { request } })
  setSideWindow('pinned', {
    open: true,
    setup: { way: 'cached', readOnly: true, rereads: null },
  })
  writeDraft('side-draft', 'Do not replace')
  const view = renderSideWindow()
  fireEvent.click(view.container.querySelector('button.ks-side__name')!)
  await settle()
  fireEvent.click(view.getByRole('menuitem', { name: 'Earlier side chat' }))
  await settle()
  expect(view.getByText('Queued question')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Retry' }))
  await settle()
  expect(request.mock.calls.filter(([m]) => m === 'sessions.sideAsk')).toMatchObject([
    ['sessions.sideAsk', { sessionId: 'pinned', question: 'Earlier question' }],
  ])
  expect(readDraft('side-draft')).toBe('Do not replace')
})
