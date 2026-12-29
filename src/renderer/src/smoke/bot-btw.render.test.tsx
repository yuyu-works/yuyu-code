import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionKey } from '@shared/session-keys'
import { useKeyboardShortcuts } from '@renderer/app/shortcuts'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import BotWorkbench from '@renderer/features/bots/bot-workbench'
import { clearDraft, readDraft } from '@renderer/features/session/composer/drafts'
import { openSide } from '@renderer/features/side-window/side-actions'
import { forgetSessionHost, markSessionLocal } from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAgentsStore } from '@renderer/stores/agents'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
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
const hosts = window.kettu.hosts
const request = vi.fn(async (method: string): Promise<unknown> => {
  if (method === 'sessions.sides') {
    return { sides: [], way: 'none', readOnly: false, rereads: null }
  }
  if (method === 'sessions.sideAsk') return { outcome: 'started' }
  return new Promise(() => {})
})

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  await settle()
  markSessionLocal(sessionId)
  request.mockReset()
  Object.assign(window.kettu, { agents: { ...agents, request } })
  useViewStore.setState({ main: { kind: 'bot', botId: 'release-bot' } })
  const running = {
    ...useSessionsStore.getState().byId[sessionId]!,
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
            sideChat: {
              route: 'codex',
              answerAgent: useSessionsStore.getState().byId['running']!.agentId,
              entries: [],
            },
          },
        },
      },
    },
  })
})

afterEach(() => {
  cleanup()
  Object.assign(window.kettu, { agents, hosts })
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

it('opens the typed command on Enter and fits the window to the Bot chat column', async () => {
  const editor = await type('/btw')
  fireEvent.keyDown(editor.contentDOM, { key: 'Enter' })
  await settle()
  const frame = document.querySelector<HTMLElement>('.kbp-chat [data-side-window]')!
  expect(frame).toBeTruthy()
  expect(readDraft(sessionId)).toBe('')
  // Give the layout-free DOM the space left by a docked drawer, then narrow the column.
  const area = frame.closest('.ks-side-area')!
  Object.defineProperty(frame, 'offsetParent', { value: area })
  for (const width of [720, 300]) {
    Object.defineProperty(area, 'clientWidth', { configurable: true, value: width })
    act(() => useSidesStore.setState((s) => ({ place: { ...s.place } })))
    expect(parseFloat(frame.style.width) + parseFloat(frame.style.right)).toBeLessThan(width)
  }
})

it('asks /btw beside a running Bot and shows its answer without sending to the main chat', async () => {
  const question = 'Which file changed?'
  const editor = await type(`/btw ${question}`)
  fireEvent.keyDown(editor.contentDOM, { key: 'Enter' })
  await settle()
  const calls = request.mock.calls.filter(([method]) => method === 'sessions.sideAsk')
  expect(calls).toMatchObject([['sessions.sideAsk', { sessionId, question }]])
  expect(calls[0]).not.toMatchObject([
    expect.anything(),
    expect.objectContaining({ agentId: expect.anything() }),
  ])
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

it('keeps /btw out of the main Bot chat when the send button defaults to quick reply', async () => {
  const { settings } = useSettingsStore.getState()
  const { byId, setOne } = useAgentsStore.getState()
  const agent = byId[useSessionsStore.getState().byId[sessionId]!.agentId]!
  setOne({ ...agent, capabilities: { ...agent.capabilities, steering: true, quickReply: true } })
  useSettingsStore.setState({
    settings: { ...settings, general: { ...settings.general, runningSend: 'quickReply' } },
  })
  try {
    await type('/btw Which file changed?')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await settle()
    const methods = request.mock.calls.map(([method]) => method)
    expect(methods.filter((method) => method === 'sessions.sideAsk')).toHaveLength(1)
    expect(methods).not.toContain('sessions.queue')
    expect(methods).not.toContain('sessions.steer')
    expect(readDraft(sessionId)).toBe('')
  } finally {
    cleanup()
    setOne(agent)
    useSettingsStore.setState({ settings })
  }
})

it('keeps both drafts when the send button gets a refusal from an older host', async () => {
  const command = '/btw Which file changed?'
  setSideDraft(sessionId, { text: 'Unsent', quote: 'Other passage' })
  request.mockImplementation(async (method) => {
    if (method === 'sessions.sides') {
      throw Object.assign(new Error('old'), { code: 'unknown_method' })
    }
    if (method === 'sessions.sideAsk') throw new Error('No agent available')
    return new Promise(() => {})
  })
  await type(command)
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText('No agent available')).toBeTruthy()
  expect(readDraft(sessionId)).toBe(command)
  expect(sideDraft(sessionId)).toMatchObject({ text: 'Unsent', quote: 'Other passage' })
})

it('asks on the remote Bot host even when it has no sessions.sides method', async () => {
  const id = sessionKey('studio', sessionId)
  const replica = useThreadsStore.getState().replicas[sessionId]!
  const state = replica.state!
  const session = { ...state.session, id }
  useThreadsStore.setState({ replicas: { [id]: { ...replica, state: { ...state, session } } } })
  const remote = vi.fn(async (_host: string, method: string): Promise<unknown> => {
    if (method === 'sessions.sides') {
      throw Object.assign(new Error('old'), { code: 'unknown_method' })
    }
    if (method === 'sessions.sideAsk') return { outcome: 'started' }
    return new Promise(() => {})
  })
  Object.assign(window.kettu, { hosts: { ...hosts, request: remote } })
  openSide(id, { question: 'Which file changed?' })
  await settle()
  expect(remote).toHaveBeenCalledWith(
    'studio',
    'sessions.sideAsk',
    expect.objectContaining({ sessionId, question: 'Which file changed?' }),
  )
  expect(request.mock.calls.map(([method]) => method)).not.toContain('sessions.sideAsk')
})

it.each(['available', 'outside', 'missing'])(
  'checks the Bot shortcut and slash list (%s)',
  async (mode) => {
    const session = useThreadsStore.getState().replicas[sessionId]!.state!.session
    if (mode === 'missing') {
      delete session.sideChat
      session.commands = [{ name: 'btw', description: 'Agent command' }]
    }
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
  },
)
