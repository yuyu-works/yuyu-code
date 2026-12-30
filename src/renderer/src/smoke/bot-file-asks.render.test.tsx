import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botChats, type BotWorkspaceEntry } from '@shared/bots'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotSpacePreview } from '@renderer/features/bots/bot-panel-views'
import {
  clearSelectionCommentDrafts,
  shouldShowSelectionActions,
} from '@renderer/features/files/passage-send'
import SelectionActions from '@renderer/features/files/selection-actions'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { useHostsStore } from '@renderer/stores/hosts'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

const BOT_ID = 'release-bot'

let guard: ReturnType<typeof mountGuard>
let composer: EditorView

beforeEach(async () => {
  MotionGlobalConfig.skipAnimations = true
  applyLanguage('en')
  seedStores()
  useViewStore.setState({ main: { kind: 'bot', botId: BOT_ID } })
  await settle()
  guard = mountGuard()
})

afterEach(() => {
  clearSelectionCommentDrafts()
  document.getSelection()?.removeAllRanges()
  composer?.destroy()
  cleanup()
  document.body.replaceChildren()
  guard.restore()
  MotionGlobalConfig.skipAnimations = false
})

/** Opens `path` in the Bot's file column, beside the composer of the chat `draft`. */
async function open(path: string, content: string, draft = 'bot-main') {
  const box = document.createElement('div')
  box.dataset.composerSession = draft
  document.body.append(box)
  composer = new EditorView({ parent: box })
  useBotsStore.setState({
    readWorkspaceFile: async () => ({
      path,
      content,
      truncated: false,
      size: content.length,
      binary: false,
      workspacePath: '/bots/release',
    }),
  })
  function LiveBotSpacePreview() {
    const bot = useBotsStore((s) => s.byId[BOT_ID]!)
    return (
      <BotSpacePreview
        bot={bot}
        entry={{ name: path, path, size: content.length, updatedAt: 1 } as BotWorkspaceEntry}
        currentFolder={null}
        onBack={() => undefined}
      />
    )
  }
  render(
    <TooltipProvider>
      <LiveBotSpacePreview />
    </TooltipProvider>,
    guard.rootOptions,
  )
  await settle()
}

async function select(words: string) {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node && !node.textContent?.includes(words)) node = walker.nextNode()
  const at = node!.textContent!.indexOf(words)
  const range = document.createRange()
  range.setStart(node!, at)
  range.setEnd(node!, at + words.length)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(range)
  // A drag that ends beside the narrow column.
  fireEvent.mouseUp(document.body)
  await screen.findByRole('toolbar', { name: /selected/i })
}

it('asks about words of a Markdown file in the Bot chat', async () => {
  await open('plan.md', '# Plan\n\nShip the beta on Friday.\n')
  await select('beta on Friday')
  fireEvent.click(screen.getByRole('button', { name: /Ask/ }))
  expect(composer.state.doc.toString()).toBe('`plan.md`\n> beta on Friday\n\n')
  expect(screen.queryByRole('toolbar')).toBeNull()
})

it('names the lines of code, and sends a comment to the Bot chat', async () => {
  const queued = vi.fn(async () => ({ itemId: 'q1' }))
  Object.assign(window.kettu, { agents: { request: queued } })
  await open('retry.ts', 'const a = 1\nconst retries = 2\nconst b = 3\n')
  await select('retries = 2')
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
  const box = screen.getByRole('textbox', { name: /comment/i })
  fireEvent.change(box, { target: { value: 'Why two?' } })
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Comment/ })))
  await waitFor(() => expect(queued).toHaveBeenCalled())
  const sent = JSON.stringify(queued.mock.calls)
  expect(sent).toContain('bot-main')
  expect(sent).toContain('retry.ts#L2')
  expect(sent).toContain('Why two?')
})

it('keeps a rejected comment when the previous Bot chat confirms the same draft', async () => {
  const { byId, chatShown, showChat } = useBotsStore.getState()
  const bot = byId[BOT_ID]!
  const main = botChats(bot)[0]!
  const other = { ...main, id: 'other', kind: 'user' as const, sessionId: 'finished' }
  useBotsStore.setState({ byId: { [BOT_ID]: { ...bot, chats: [main, other] } } })
  showChat(BOT_ID, main.id)
  await open('plan.md', 'Ship the beta on Friday.\n')
  await select('beta')
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
  const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })
  fireEvent.change(box, { target: { value: 'Why Friday?' } })

  const receipt = Promise.withResolvers<{ sent: boolean }>()
  const sends: { sessionId: string; requestId: string }[] = []
  const request = vi.fn(async (method: string, params: (typeof sends)[number]) => {
    if (method === 'sessions.checkSend') return receipt.promise
    if (method !== 'sessions.queue') return
    sends.push(params)
    if (params.sessionId === 'bot-main') {
      throw Object.assign(new Error('Lost reply'), { code: 'timeout' })
    }
    throw new Error('Comment rejected')
  })
  const { agents } = window.kettu
  Object.assign(window.kettu, { agents: { request } })
  try {
    fireEvent.click(screen.getByRole('button', { name: /^Comment/ }))
    const retry = await screen.findByRole('button', { name: /^Retry/ })
    expect(request).toHaveBeenCalledWith('sessions.checkSend', {
      scope: 'bot-main',
      requestId: sends[0]!.requestId,
    })
    act(() => showChat(BOT_ID, other.id))
    expect(screen.getByRole('textbox', { name: /comment/i })).toBe(box)
    await act(async () => void fireEvent.click(retry))
    expect(sends.map((send) => send.sessionId)).toEqual(['bot-main', 'finished'])
    expect(sends[1]!.requestId).not.toBe(sends[0]!.requestId)
    expect(screen.getByRole('alert').textContent).toContain('Comment rejected')
    await act(async () => receipt.resolve({ sent: true }))
    expect(screen.getByRole('textbox', { name: /comment/i })).toBe(box)
    expect(box.value).toBe('Why Friday?')
    expect(screen.getByRole('alert').textContent).toContain('Comment rejected')
    expect(screen.getByRole('button', { name: /^Retry/ })).toBeTruthy()
  } finally {
    Object.assign(window.kettu, { agents })
    act(() => useBotsStore.setState({ byId, chatShown }))
  }
})

it('asks in a chat with no message yet, which takes no comment', async () => {
  useBotsStore.setState((s) => ({
    byId: { [BOT_ID]: { ...s.byId[BOT_ID]!, mainSessionId: null } },
  }))
  await open('plan.md', 'Ship the beta on Friday.\n', `bot:${BOT_ID}`)
  await select('beta')
  expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Ask/ }))
  expect(composer.state.doc.toString()).toContain('> beta')
})

it('offers nothing while the Bot is paused', async () => {
  useBotsStore.setState((s) => ({ byId: { [BOT_ID]: { ...s.byId[BOT_ID]!, paused: true } } }))
  await open('plan.md', 'Ship the beta on Friday.\n')
  await expect(select('beta')).rejects.toThrow()
})

function setRemoteHostState(state: 'online' | 'offline') {
  act(() => {
    useHostsStore.setState((s) => ({
      ...s,
      status: {
        ...s.status!,
        hosts: (s.status!.hosts ?? []).map((h) =>
          h.id === 'studio'
            ? {
                ...h,
                connection:
                  state === 'online'
                    ? ({ state: 'online', peer: true } as const)
                    : ({ state: 'offline' } as const),
              }
            : h,
        ),
      },
    }))
  })
}

it('keeps an open comment draft when the Bot host disconnects and sends once back online', async () => {
  const queued = vi.fn(async () => ({ itemId: 'q1' }))
  const { agents } = window.kettu
  Object.assign(window.kettu, { agents: { request: queued } })
  useBotsStore.setState((s) => ({ homes: { ...s.homes, [BOT_ID]: 'studio' } }))
  try {
    await open('plan.md', 'Ship the beta on Friday.\n')
    await select('beta on Friday')
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })
    fireEvent.change(box, { target: { value: 'Check rollout notes' } })

    setRemoteHostState('offline')
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })).toBe(box)
    expect(box.value).toBe('Check rollout notes')
    const sendButton = screen.getByRole<HTMLButtonElement>('button', { name: /^Comment/ })
    expect(sendButton.disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toMatch(/Studio is offline/i)
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true, ctrlKey: true })
    expect(queued).not.toHaveBeenCalled()

    setRemoteHostState('online')
    expect(box.value).toBe('Check rollout notes')
    expect(sendButton.disabled).toBe(false)
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => void fireEvent.click(sendButton))
    await waitFor(() => expect(queued).toHaveBeenCalled())
    expect(JSON.stringify(queued.mock.calls)).toContain('Check rollout notes')
  } finally {
    Object.assign(window.kettu, { agents })
    act(() => useBotsStore.setState({ homes: {} }))
  }
})

it('hides the selection toolbar when the Bot host disconnects before commenting', async () => {
  useBotsStore.setState((s) => ({ homes: { ...s.homes, [BOT_ID]: 'studio' } }))
  try {
    await open('plan.md', 'Ship the beta on Friday.\n')
    await select('beta on Friday')
    expect(screen.getByRole('toolbar', { name: /selected/i })).toBeTruthy()
    setRemoteHostState('offline')
    expect(screen.queryByRole('toolbar', { name: /selected/i })).toBeNull()
  } finally {
    act(() => useBotsStore.setState({ homes: {} }))
  }
})

it.each(['paused', 'archived'] as const)(
  'keeps an open comment draft and disables sending while the Bot chat is %s',
  async (reason) => {
    const queued = vi.fn(async () => ({ itemId: 'q1' }))
    const { agents } = window.kettu
    Object.assign(window.kettu, { agents: { request: queued } })
    try {
      await open('plan.md', 'Ship the beta on Friday.\n')
      await select('beta on Friday')
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
      const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })
      fireEvent.change(box, { target: { value: 'Hold until ready' } })

      if (reason === 'paused') {
        act(() =>
          useBotsStore.setState((s) => ({
            byId: { ...s.byId, [BOT_ID]: { ...s.byId[BOT_ID]!, paused: true } },
          })),
        )
      } else {
        act(() =>
          useSessionsStore.setState((s) => ({
            byId: {
              ...s.byId,
              'bot-main': { ...s.byId['bot-main']!, archivedAt: Date.now() },
            },
          })),
        )
      }

      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })).toBe(box)
      expect(box.value).toBe('Hold until ready')
      const sendButton = screen.getByRole<HTMLButtonElement>('button', { name: /^Comment/ })
      expect(sendButton.disabled).toBe(true)
      expect(screen.getByRole('status').textContent).toBeTruthy()
      fireEvent.keyDown(box, { key: 'Enter', metaKey: true, ctrlKey: true })
      expect(queued).not.toHaveBeenCalled()

      if (reason === 'paused') {
        act(() =>
          useBotsStore.setState((s) => ({
            byId: { ...s.byId, [BOT_ID]: { ...s.byId[BOT_ID]!, paused: false } },
          })),
        )
      } else {
        act(() =>
          useSessionsStore.setState((s) => ({
            byId: {
              ...s.byId,
              'bot-main': { ...s.byId['bot-main']!, archivedAt: null },
            },
          })),
        )
      }

      expect(box.value).toBe('Hold until ready')
      expect(sendButton.disabled).toBe(false)
      await act(async () => void fireEvent.click(sendButton))
      await waitFor(() => expect(queued).toHaveBeenCalled())
      expect(JSON.stringify(queued.mock.calls)).toContain('Hold until ready')
    } finally {
      Object.assign(window.kettu, { agents })
    }
  },
)

it('keeps selection actions mounted only while writing when commenting and asking are unavailable', () => {
  expect(
    shouldShowSelectionActions({
      hasSelection: true,
      canComment: false,
      hasAgent: false,
      writing: true,
    }),
  ).toBe(true)
  expect(
    shouldShowSelectionActions({
      hasSelection: true,
      canComment: false,
      hasAgent: false,
      writing: false,
    }),
  ).toBe(false)
  expect(
    shouldShowSelectionActions({
      hasSelection: false,
      canComment: true,
      hasAgent: true,
      writing: true,
    }),
  ).toBe(false)
})

it('isolates an open comment draft when switching to another Bot at the same relative path and keeps it on return', async () => {
  const OTHER_BOT_ID = 'other-bot'
  const OTHER_SESSION_ID = 'other-bot-main'
  const queued = vi.fn(async () => ({ itemId: 'q1' }))
  const { agents } = window.kettu
  Object.assign(window.kettu, { agents: { request: queued } })

  const baseBot = useBotsStore.getState().byId[BOT_ID]!
  const baseSession = useSessionsStore.getState().byId['bot-main']!
  useSessionsStore.setState((state) => ({
    byId: {
      ...state.byId,
      [OTHER_SESSION_ID]: { ...baseSession, id: OTHER_SESSION_ID, title: 'Other Bot main' },
    },
  }))
  useBotsStore.setState((state) => ({
    byId: {
      ...state.byId,
      [OTHER_BOT_ID]: {
        ...baseBot,
        id: OTHER_BOT_ID,
        name: 'Other Bot',
        handle: 'other',
        mainSessionId: OTHER_SESSION_ID,
        chats: [
          {
            ...botChats(baseBot)[0]!,
            id: 'other-main',
            sessionId: OTHER_SESSION_ID,
          },
        ],
      },
    },
    homes: { ...state.homes, [BOT_ID]: 'studio' },
    readWorkspaceFile: async (botId: string, filePath: string) => ({
      path: filePath,
      content: botId === BOT_ID ? 'Bot A release plan notes.\n' : 'Bot B release plan notes.\n',
      truncated: false,
      size: 26,
      binary: false,
      workspacePath: `/bots/${botId}`,
    }),
  }))

  const box = document.createElement('div')
  box.dataset.composerSession = 'bot-main'
  document.body.append(box)
  composer = new EditorView({ parent: box })

  function SwitchablePreview({ botId }: { botId: string }) {
    const bot = useBotsStore((state) => state.byId[botId]!)
    return (
      <BotSpacePreview
        bot={bot}
        entry={
          { name: 'plan.md', path: 'notes/plan.md', size: 26, updatedAt: 1 } as BotWorkspaceEntry
        }
        currentFolder={null}
        onBack={() => undefined}
      />
    )
  }

  try {
    const view = render(
      <TooltipProvider>
        <SwitchablePreview botId={BOT_ID} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    // Open a comment draft on Bot A's notes/plan.md, then take Bot A's host offline.
    await select('Bot A release plan')
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    const draftBox = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })
    fireEvent.change(draftBox, { target: { value: 'Draft only for Bot A' } })
    setRemoteHostState('offline')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Comment/ }).disabled).toBe(true)

    // Switch to online Bot B at the exact same relative path: Bot A's draft must not appear or send there.
    view.rerender(
      <TooltipProvider>
        <SwitchablePreview botId={OTHER_BOT_ID} />
      </TooltipProvider>,
    )
    await settle()
    expect(screen.queryByRole('textbox', { name: /comment/i })).toBeNull()
    expect(screen.queryByDisplayValue('Draft only for Bot A')).toBeNull()
    expect(document.body.textContent).toContain('Bot B release plan notes.')
    expect(queued).not.toHaveBeenCalled()

    // Returning to Bot A's notes/plan.md restores Bot A's unfinished draft intact.
    view.rerender(
      <TooltipProvider>
        <SwitchablePreview botId={BOT_ID} />
      </TooltipProvider>,
    )
    await settle()
    const restoredBox = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })
    expect(restoredBox.value).toBe('Draft only for Bot A')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Comment/ }).disabled).toBe(true)

    // Bringing Bot A back online sends the restored draft to Bot A, never Bot B.
    setRemoteHostState('online')
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Comment/ })))
    await waitFor(() => expect(queued).toHaveBeenCalled())
    const sent = JSON.stringify(queued.mock.calls)
    expect(sent).toContain('bot-main')
    expect(sent).toContain('Draft only for Bot A')
    expect(sent).not.toContain(OTHER_SESSION_ID)

    // Explicitly cancelling a draft clears it so returning later does not resurrect it.
    await select('Bot A release plan')
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    fireEvent.change(screen.getByRole('textbox', { name: /comment/i }), {
      target: { value: 'Discard me' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    view.rerender(
      <TooltipProvider>
        <SwitchablePreview botId={OTHER_BOT_ID} />
      </TooltipProvider>,
    )
    await settle()
    view.rerender(
      <TooltipProvider>
        <SwitchablePreview botId={BOT_ID} />
      </TooltipProvider>,
    )
    await settle()
    expect(screen.queryByRole('textbox', { name: /comment/i })).toBeNull()
  } finally {
    Object.assign(window.kettu, { agents })
    act(() => useBotsStore.setState({ homes: {} }))
  }
})

it('resets SelectionActions comment state when path changes without unmounting', async () => {
  const onComment = vi.fn(async () => undefined)
  const onAsk = vi.fn()
  const view = render(
    <TooltipProvider>
      <SelectionActions
        path="notes/a.md"
        agent={{ name: 'Agent', mark: null }}
        canComment
        queued={false}
        onComment={onComment}
        onAsk={onAsk}
        flow
      >
        <div>Alpha passage text</div>
      </SelectionActions>
    </TooltipProvider>,
    guard.rootOptions,
  )
  await select('Alpha passage')
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
  fireEvent.change(screen.getByRole('textbox', { name: /comment/i }), {
    target: { value: 'Stale note' },
  })

  view.rerender(
    <TooltipProvider>
      <SelectionActions
        path="notes/b.md"
        agent={{ name: 'Agent', mark: null }}
        canComment
        queued={false}
        onComment={onComment}
        onAsk={onAsk}
        flow
      >
        <div>Beta passage text</div>
      </SelectionActions>
    </TooltipProvider>,
  )
  expect(screen.queryByRole('textbox', { name: /comment/i })).toBeNull()
  expect(screen.queryByRole('toolbar', { name: /selected/i })).toBeNull()
})

function createSwitchableBots(
  request: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
) {
  const OTHER_BOT_ID = 'other-bot'
  const OTHER_SESSION_ID = 'other-bot-main'
  const { agents } = window.kettu
  const spy = vi.fn(request)
  Object.assign(window.kettu, { agents: { request: spy } })

  const baseBot = useBotsStore.getState().byId[BOT_ID]!
  const baseSession = useSessionsStore.getState().byId['bot-main']!
  useSessionsStore.setState((state) => ({
    byId: {
      ...state.byId,
      [OTHER_SESSION_ID]: { ...baseSession, id: OTHER_SESSION_ID, title: 'Other Bot main' },
    },
  }))
  useBotsStore.setState((state) => ({
    byId: {
      ...state.byId,
      [OTHER_BOT_ID]: {
        ...baseBot,
        id: OTHER_BOT_ID,
        name: 'Other Bot',
        handle: 'other',
        mainSessionId: OTHER_SESSION_ID,
        chats: [
          {
            ...botChats(baseBot)[0]!,
            id: 'other-main',
            sessionId: OTHER_SESSION_ID,
          },
        ],
      },
    },
    readWorkspaceFile: async (botId: string, filePath: string) => ({
      path: filePath,
      content: botId === BOT_ID ? 'Bot A release plan notes.\n' : 'Bot B release plan notes.\n',
      truncated: false,
      size: 26,
      binary: false,
      workspacePath: `/bots/${botId}`,
    }),
  }))

  const box = document.createElement('div')
  box.dataset.composerSession = 'bot-main'
  document.body.append(box)
  composer = new EditorView({ parent: box })

  function SwitchablePreview({ botId }: { botId: string }) {
    const bot = useBotsStore((state) => state.byId[botId]!)
    return (
      <BotSpacePreview
        bot={bot}
        entry={
          { name: 'plan.md', path: 'notes/plan.md', size: 26, updatedAt: 1 } as BotWorkspaceEntry
        }
        currentFolder={null}
        onBack={() => undefined}
      />
    )
  }

  const view = render(
    <TooltipProvider>
      <SwitchablePreview botId={BOT_ID} />
    </TooltipProvider>,
    guard.rootOptions,
  )

  return {
    spy,
    OTHER_BOT_ID,
    OTHER_SESSION_ID,
    async show(botId: string) {
      view.rerender(
        <TooltipProvider>
          <SwitchablePreview botId={botId} />
        </TooltipProvider>,
      )
      await settle()
    },
    restore() {
      Object.assign(window.kettu, { agents })
    },
  }
}

it('clears Bot A comment draft when an in-flight send succeeds while viewing Bot B', async () => {
  const pending = Promise.withResolvers<{ itemId: string }>()
  const harness = createSwitchableBots(async (method) => {
    if (method === 'sessions.queue') return pending.promise
    return {}
  })
  try {
    await settle()
    await select('Bot A release plan')
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    fireEvent.change(screen.getByRole('textbox', { name: /comment/i }), {
      target: { value: 'Ship Friday beta' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Comment/ }))
    await waitFor(() =>
      expect(harness.spy.mock.calls.filter(([m]) => m === 'sessions.queue')).toHaveLength(1),
    )

    // Switch to Bot B before Bot A's send finishes, then let Bot A succeed.
    await harness.show(harness.OTHER_BOT_ID)
    expect(screen.queryByRole('textbox', { name: /comment/i })).toBeNull()
    await act(async () => {
      pending.resolve({ itemId: 'q1' })
      await pending.promise
    })
    await settle()

    // Returning to Bot A does not resurrect the already-sent comment.
    await harness.show(BOT_ID)
    expect(screen.queryByRole('textbox', { name: /comment/i })).toBeNull()
    const queueCalls = harness.spy.mock.calls.filter(([m]) => m === 'sessions.queue')
    expect(queueCalls).toHaveLength(1)
    expect(JSON.stringify(queueCalls[0])).toContain('bot-main')
    expect(JSON.stringify(queueCalls[0])).not.toContain(harness.OTHER_SESSION_ID)
  } finally {
    harness.restore()
  }
})

it('keeps Bot A comment draft when an in-flight send fails while viewing Bot B', async () => {
  const pending = Promise.withResolvers<{ itemId: string }>()
  const harness = createSwitchableBots(async (method) => {
    if (method === 'sessions.queue') return pending.promise
    return {}
  })
  try {
    await settle()
    await select('Bot A release plan')
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    fireEvent.change(screen.getByRole('textbox', { name: /comment/i }), {
      target: { value: 'Retry after failure' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Comment/ }))
    await waitFor(() =>
      expect(harness.spy.mock.calls.filter(([m]) => m === 'sessions.queue')).toHaveLength(1),
    )

    await harness.show(harness.OTHER_BOT_ID)
    await act(async () => {
      pending.reject(new Error('Agent busy'))
      await pending.promise.catch(() => undefined)
    })
    await settle()

    await harness.show(BOT_ID)
    const restored = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })
    expect(restored.value).toBe('Retry after failure')
  } finally {
    harness.restore()
  }
})

it('clears Bot A comment draft when an in-flight send times out and later confirms arrived while viewing Bot B', async () => {
  const pendingQueue = Promise.withResolvers<{ itemId: string }>()
  const pendingCheck = Promise.withResolvers<{ sent: boolean }>()
  const harness = createSwitchableBots(async (method) => {
    if (method === 'sessions.queue') return pendingQueue.promise
    if (method === 'sessions.checkSend') return pendingCheck.promise
    return {}
  })
  try {
    await settle()
    await select('Bot A release plan')
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    fireEvent.change(screen.getByRole('textbox', { name: /comment/i }), {
      target: { value: 'Timed out then arrived' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Comment/ }))
    await waitFor(() =>
      expect(harness.spy.mock.calls.filter(([m]) => m === 'sessions.queue')).toHaveLength(1),
    )

    // Switch to Bot B, time out the request, and confirm arrival via sessions.checkSend.
    await harness.show(harness.OTHER_BOT_ID)
    await act(async () => {
      pendingQueue.reject(Object.assign(new Error('Request timed out'), { code: 'timeout' }))
      await pendingQueue.promise.catch(() => undefined)
    })
    await waitFor(() =>
      expect(harness.spy.mock.calls.filter(([m]) => m === 'sessions.checkSend')).toHaveLength(1),
    )
    await act(async () => {
      pendingCheck.resolve({ sent: true })
      await pendingCheck.promise
    })
    await settle()

    await harness.show(BOT_ID)
    expect(screen.queryByRole('textbox', { name: /comment/i })).toBeNull()
  } finally {
    harness.restore()
  }
})

it('closes Bot A comment box when returning unchanged before an in-flight send resolves', async () => {
  const pending = Promise.withResolvers<{ itemId: string }>()
  const harness = createSwitchableBots(async (method) => {
    if (method === 'sessions.queue') return pending.promise
    return {}
  })
  try {
    await settle()
    await select('Bot A release plan')
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    fireEvent.change(screen.getByRole('textbox', { name: /comment/i }), {
      target: { value: 'In flight unchanged' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Comment/ }))
    await waitFor(() =>
      expect(harness.spy.mock.calls.filter(([m]) => m === 'sessions.queue')).toHaveLength(1),
    )

    await harness.show(harness.OTHER_BOT_ID)
    await harness.show(BOT_ID)
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i }).value).toBe(
      'In flight unchanged',
    )

    await act(async () => {
      pending.resolve({ itemId: 'q1' })
      await pending.promise
    })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /comment/i })).toBeNull())

    await harness.show(harness.OTHER_BOT_ID)
    await harness.show(BOT_ID)
    expect(screen.queryByRole('textbox', { name: /comment/i })).toBeNull()
  } finally {
    harness.restore()
  }
})

it('keeps edited Bot A comment draft when returning and editing before an in-flight send resolves', async () => {
  const pending = Promise.withResolvers<{ itemId: string }>()
  const harness = createSwitchableBots(async (method) => {
    if (method === 'sessions.queue') return pending.promise
    return {}
  })
  try {
    await settle()
    await select('Bot A release plan')
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))
    fireEvent.change(screen.getByRole('textbox', { name: /comment/i }), {
      target: { value: 'Original in flight' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Comment/ }))
    await waitFor(() =>
      expect(harness.spy.mock.calls.filter(([m]) => m === 'sessions.queue')).toHaveLength(1),
    )

    await harness.show(harness.OTHER_BOT_ID)
    await harness.show(BOT_ID)
    const returnedBox = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i })
    fireEvent.change(returnedBox, { target: { value: 'Edited after returning' } })

    await act(async () => {
      pending.resolve({ itemId: 'q2' })
      await pending.promise
    })
    await settle()

    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i }).value).toBe(
      'Edited after returning',
    )
    await harness.show(harness.OTHER_BOT_ID)
    await harness.show(BOT_ID)
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /comment/i }).value).toBe(
      'Edited after returning',
    )
  } finally {
    harness.restore()
  }
})
