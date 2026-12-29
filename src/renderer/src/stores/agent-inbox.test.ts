import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentInboxItem } from '@shared/agent-inbox'
import { useAgentInboxStore as store } from './agent-inbox'

const { hostAt, learnAgentInboxHost } = vi.hoisted(() => ({
  hostAt: vi.fn(),
  learnAgentInboxHost: vi.fn(),
}))
vi.mock('@renderer/lib/host', () => ({
  hostAt,
  learnAgentInboxHost,
  errorCode: (error: { code?: string }) => error.code,
  errorMessage: (error: Error) => error.message,
}))
vi.mock('@renderer/stores/sessions', () => ({
  sessionArchived: () => false,
  useSessionsStore: { getState: () => ({ byId: {} }) },
}))

const remote = 'a'.repeat(32)
const open: AgentInboxItem = {
  id: 'question',
  sessionId: 'session',
  title: 'Choose',
  taskTitle: 'Release',
  kind: 'hand_off',
  renderKind: 'question',
  status: 'open',
  unread: true,
  createdAt: 1,
  updatedAt: 1,
}
const answered: AgentInboxItem = {
  ...open,
  status: 'done',
  unread: false,
  done: { answer: { text: 'From the phone' }, at: 2 },
  updatedAt: 2,
}

beforeEach(() => {
  vi.clearAllMocks()
  store.setState(store.getInitialState())
})

describe.each(['answer', 'markRead', 'later', 'archive', 'reopen'] as const)('%s', (action) => {
  const previous = action === 'reopen' ? answered : open
  function start() {
    const { id } = previous
    const reply = Promise.withResolvers<{ item: AgentInboxItem }>()
    hostAt.mockReturnValueOnce(reply.promise)
    const inbox = store.getState()
    inbox.receive({ item: previous }, remote)
    const sent = action === 'answer' ? inbox.answer(id, { text: 'Desktop' }) : inbox[action](id)
    const optimistic = store.getState().byId[id]!
    expect(optimistic).not.toBe(previous)
    return { id, reply, optimistic, sent: sent.catch((error: unknown) => error) }
  }

  it.each(['success', 'failure'])('keeps a newer event on late %s', async (outcome) => {
    const { id, reply, optimistic, sent } = start()
    const next = { ...answered, title: 'Answered elsewhere' }
    store.getState().receive({ item: next }, remote)
    if (outcome === 'success') reply.resolve({ item: optimistic })
    else reply.reject(new Error('Already answered'))
    await sent
    expect(store.getState().byId[id]).toBe(next)
  })

  it.each(['success', 'failure'])('keeps the computer gone on late %s', async (outcome) => {
    const { id, reply, optimistic, sent } = start()
    store.getState().hostClosed(remote)
    learnAgentInboxHost.mockClear()
    if (outcome === 'success') reply.resolve({ item: optimistic })
    else reply.reject(new Error('Disconnected'))
    await sent
    expect(store.getState().byId[id]).toBeUndefined()
    expect(store.getState().hosts[id]).toBeUndefined()
    expect(learnAgentInboxHost).not.toHaveBeenCalled()
  })

  it('accepts a current response and rolls back a plain failure', async () => {
    const first = start()
    const result = { ...first.optimistic, updatedAt: 10 }
    first.reply.resolve({ item: result })
    await first.sent
    expect(store.getState().byId[first.id]).toBe(result)
    const second = start()
    const error = new Error('Could not save')
    second.reply.reject(error)
    expect(await second.sent).toBe(action === 'markRead' ? undefined : error)
    expect(store.getState().byId[second.id]).toBe(previous)
  })
})
