import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useKeyboardShortcuts } from '@renderer/app/shortcuts'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import BotWorkbench from '@renderer/features/bots/bot-workbench'
import { clearDraft, readDraft } from '@renderer/features/session/composer/drafts'
import { forgetSessionHost, markSessionLocal } from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSessionsStore } from '@renderer/stores/sessions'
import { setSideDraft, sideDraft, useSideChatStore } from '@renderer/stores/side-chat'
import { useSidesStore } from '@renderer/stores/sides'
import { useThreadsStore } from '@renderer/stores/threads'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

// Keep happy-dom from notifying CodeMirror in the middle of its own update.
document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation())
MotionGlobalConfig.skipAnimations = true

const sessionId = 'bot-main'
const agents = window.kettu.agents
const request = vi.fn(async (method: string): Promise<unknown> => {
  if (method === 'sessions.sides') {
    return { sides: [], way: 'none', readOnly: false, rereads: null }
  }
  if (method === 'sessions.sideAsk') return { outcome: 'started' }
  return new Promise(() => {})
})

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  markSessionLocal(sessionId)
  request.mockReset()
  Object.assign(window.kettu, { agents: { ...agents, request } })
  useViewStore.setState({ main: { kind: 'bot', botId: 'release-bot' } })
  const running = {
    ...useSessionsStore.getState().byId['pinned']!,
    id: sessionId,
    origin: 'bot_main' as const,
    bot: { botId: 'release-bot', role: 'main' as const },
    status: 'running' as const,
    turnStartedAt: Date.now(),
  }
  useSessionsStore.setState((s) => ({ byId: { ...s.byId, [sessionId]: running } }))
  useThreadsStore.setState({
    replicas: {
      [sessionId]: {
        status: 'ready',
        seq: 1,
        older: null,
        loadingOlder: false,
        olderFailure: null,
        gap: null,
        plan: null,
        writingStalled: false,
        error: null,
        state: {
          order: [],
          byId: {},
          session: {
            id: sessionId,
            origin: running.origin,
            bot: running.bot,
            agentId: running.agentId,
            projectPath: running.projectPath,
            acpSessionId: running.acpSessionId,
            title: running.title,
            createdAt: running.createdAt,
            updatedAt: running.updatedAt,
            status: running.status,
            turnStartedAt: running.turnStartedAt,
            parentId: null,
            routine: null,
            config: [],
            commands: [],
            usage: null,
            error: null,
            turnStartUsed: null,
            subagent: null,
            queue: [],
            queuePaused: false,
            sideChat: { route: 'codex', answerAgent: null, entries: [] },
          },
        },
      },
    },
  })
})

afterEach(() => {
  cleanup()
  Object.assign(window.kettu, { agents })
  forgetSessionHost(sessionId)
  useViewStore.setState({ main: useViewStore.getInitialState().main })
  clearDraft(sessionId)
  useThreadsStore.setState({ replicas: {} })
  useSidesStore.setState(useSidesStore.getInitialState())
  useSideChatStore.setState(useSideChatStore.getInitialState())
})

async function type(text: string) {
  render(
    <TooltipProvider>
      <BotWorkbench botId="release-bot" />
    </TooltipProvider>,
  )
  await settle()
  const editor = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!
  act(() => {
    editor.focus()
    editor.dispatch({
      changes: { from: 0, insert: text },
      selection: { anchor: text.length },
      userEvent: 'input.type',
    })
  })
  await settle()
  return editor
}

it('offers /btw in the Bot slash list and returns focus after an empty question', async () => {
  const editor = await type('/')
  const option = screen.getByRole('option', { name: /btw/ })
  expect(option.textContent).toContain('/btw')
  fireEvent.click(option)
  await settle()
  fireEvent.keyDown(editor.contentDOM, { key: 'Enter' })
  await settle()
  const input = document.querySelector<HTMLTextAreaElement>('[data-side-chat-input]')!
  expect(document.activeElement).toBe(input)
  expect(readDraft(sessionId)).toBe('')
  expect(request.mock.calls.map(([method]) => method)).not.toContain('sessions.sideAsk')
  fireEvent.keyDown(input, { key: 'Escape' })
  await settle()
  expect(document.querySelector('[data-side-window]')).toBeNull()
  expect(document.activeElement).toBe(editor.contentDOM)
})

it('asks /btw beside a running Bot and shows its answer without sending to the main chat', async () => {
  const question = 'Which file changed?'
  const editor = await type(`/btw ${question}`)
  fireEvent.keyDown(editor.contentDOM, { key: 'Enter' })
  await settle()
  const calls = request.mock.calls.filter(([method]) => method === 'sessions.sideAsk')
  expect(calls).toMatchObject([['sessions.sideAsk', { sessionId, question }]])
  const methods = request.mock.calls.map(([method]) => method)
  for (const name of ['queue', 'steer', 'cancel', 'sideOpen']) {
    expect(methods).not.toContain(`sessions.${name}`)
  }
  expect(readDraft(sessionId)).toBe('')
  expect(editor.state.doc.toString()).toBe('')
  const replica = useThreadsStore.getState().replicas[sessionId]!
  const state = replica.state!
  expect(state.order).toEqual([])
  expect(state.session.status).toBe('running')
  const entry = {
    id: 'answer',
    agentId: state.session.agentId,
    question,
    quote: null,
    route: 'codex' as const,
    status: 'answered' as const,
    answer: 'Only the README changed.',
    steps: [],
    saw: null,
    error: null,
    askedAt: 1,
    answeredAt: 2,
  }
  const sideChat = { ...state.session.sideChat!, entries: [entry] }
  const updated = { ...state, session: { ...state.session, sideChat } }
  act(() => useThreadsStore.setState({ replicas: { [sessionId]: { ...replica, state: updated } } }))
  expect(screen.getByText(entry.answer).closest('[data-side-window]')).toBeTruthy()
})

it('keeps both drafts and shows the refusal on an older host', async () => {
  const command = '/btw Which file changed?'
  setSideDraft(sessionId, { text: 'Unsent', quote: 'Other passage' })
  request.mockImplementation(async (method) => {
    if (method === 'sessions.sides') {
      throw Object.assign(new Error('old'), { code: 'unknown_method' })
    }
    if (method === 'sessions.sideAsk') throw new Error('No agent available')
    return new Promise(() => {})
  })
  const editor = await type(command)
  fireEvent.keyDown(editor.contentDOM, { key: 'Enter' })
  expect(await screen.findByText('No agent available')).toBeTruthy()
  expect(readDraft(sessionId)).toBe(command)
  expect(sideDraft(sessionId)).toMatchObject({ text: 'Unsent', quote: 'Other passage' })
})

it.each(['available', 'outside', 'missing'])('checks the Bot shortcut and slash list (%s)', async (mode) => {
  const session = useThreadsStore.getState().replicas[sessionId]!.state!.session
  if (mode === 'missing') delete session.sideChat
  if (mode === 'outside') session.bot = { ...session.bot!, sourceKind: 'channel' }
  renderHook(() => useKeyboardShortcuts())
  const editor = await type('/')
  const available = mode === 'available'
  expect(Boolean(screen.queryByRole('option', { name: /btw/ }))).toBe(available)
  fireEvent.keyDown(editor.contentDOM, { key: 'Escape' })
  const mac = window.kettu.platform === 'darwin'
  fireEvent.keyDown(editor.contentDOM, { key: 'j', code: 'KeyJ', metaKey: mac, ctrlKey: !mac })
  await settle()
  expect(Boolean(document.querySelector('[data-side-window]'))).toBe(available)
})
