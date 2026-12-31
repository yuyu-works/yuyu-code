import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decisionCardDraftKey } from '@shared/card-drafts'
import type { DecisionEntry } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import {
  clearCardDraft,
  readCardDraft,
  writeCardDraft,
} from '@renderer/features/session/composer/drafts'
import {
  DecisionFullCard,
  DecisionThreadCard,
} from '@renderer/features/session/decision/decision-card'
import { useWaitingPause } from '@renderer/features/session/use-waiting-pause'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import { applyLanguage } from '@renderer/lib/i18n'
import { resetDecisionSelection } from '@renderer/stores/decision-selection'
import { flushFrame } from '@renderer/stores/frame-batch'
import { receiveBatch, reloadSession, useThreadsStore } from '@renderer/stores/threads'
import { seedStores } from './fixtures'

const { kettu } = window
const sessionId = 'waiting'
const entryId = 'design'

function decision(version: number, answeredAt?: number): DecisionEntry {
  return {
    kind: 'decision',
    id: entryId,
    format: 1,
    version,
    title: 'Choose a layout',
    context: '',
    compare: 'side',
    options: ['A', 'B'].map((id) => ({
      id,
      label: id,
      summary: 'Layout ' + id,
      then: `Apply layout ${id} to page ${version}`,
      preview: { kind: 'artifact', artifactId: 'mockup', artifactVersion: version, frame: id },
      ...(id === 'A' ? { recommended: true as const } : {}),
    })),
    blocking: false,
    status: answeredAt ? 'answered' : 'waiting',
    answer: answeredAt ? { kind: 'pick', optionId: 'A', answeredAt, pendingDispatch: true } : null,
    fallbackMarkdown: '',
    after: null,
    at: version,
  }
}

function show(entry: DecisionEntry) {
  const state = { order: [entryId], byId: { [entryId]: entry }, session: { id: sessionId } }
  act(() => {
    useThreadsStore.setState({ replicas: { [sessionId]: { state, status: 'ready' } } as never })
  })
}

function Card({ full }: { full: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const { handlers } = useWaitingPause(sessionId, root)
  const entry = useThreadsStore((s) => s.replicas[sessionId]?.state?.byId[entryId])
  if (entry?.kind !== 'decision') return null
  return (
    <TooltipProvider>
      <div ref={root} {...handlers}>
        {full ? (
          <DecisionFullCard sessionId={sessionId} entry={entry} agentName="Agent" />
        ) : (
          <DecisionThreadCard
            sessionId={sessionId}
            entryId={entryId}
            agentName="Agent"
            onEnlarge={() => {}}
          />
        )}
      </div>
    </TooltipProvider>
  )
}

function open(full: boolean, respond: () => Promise<unknown> = () => Promise.resolve()) {
  const request = vi.fn<(method: string, params: unknown) => Promise<unknown>>((method) =>
    method.startsWith('decisions.') ? respond() : new Promise<never>(() => {}),
  )
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (target, key) => (key === 'agents' ? { request } : Reflect.get(target, key)),
    }),
  })
  show(decision(1))
  render(<Card full={full} />)
  return request
}

function pick() {
  const button = document.querySelector<HTMLButtonElement>('[data-answer-enter]')!
  fireEvent.pointerDown(button)
  fireEvent.click(button, { detail: 1 })
}

function undo() {
  const selector = '.ks-dec-settled__row .ks-dec__btn, .ks-dec__result button'
  fireEvent.click(document.querySelector(selector)!)
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
  clearCardDraft(sessionId, decisionCardDraftKey(entryId, 1))
  vi.restoreAllMocks()
  resetDecisionSelection(sessionId, entryId)
  useThreadsStore.setState({ replicas: {} })
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

it('keeps a note for an older page until a complete snapshot confirms settlement', async () => {
  const key = decisionCardDraftKey(entryId, 1)
  const draft = { kind: 'decision' as const, note: 'Check the header' }
  writeCardDraft(sessionId, key, draft)
  let older: number | null = 4
  const request = async (method: string) =>
    method === 'sessions.open'
      ? {
          seq: older === null ? 2 : 1,
          session: { id: sessionId, status: 'ready', config: [], queue: [] },
          entries: older === null ? [decision(1, 1234)] : [],
          older,
          plan: null,
        }
      : undefined
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (target, key) => (key === 'agents' ? { request } : Reflect.get(target, key)),
    }),
  })
  await reloadSession(sessionId)
  expect(useThreadsStore.getState().replicas[sessionId]?.older).toBe(4)
  expect(readCardDraft(sessionId, key)).toEqual(draft)
  older = null
  await reloadSession(sessionId)
  expect(readCardDraft(sessionId, key)).toBeNull()
})

it('clears a resolved decision on a partial page but keeps the off-page note', async () => {
  const visible = decisionCardDraftKey(entryId, 1)
  const older = decisionCardDraftKey('earlier', 1)
  const draft = { kind: 'decision' as const, note: 'Still waiting' }
  writeCardDraft(sessionId, visible, { kind: 'decision', note: 'Answered elsewhere' })
  writeCardDraft(sessionId, older, draft)
  const request = async (method: string) =>
    method === 'sessions.open'
      ? {
          seq: 1,
          session: { id: sessionId, status: 'ready', config: [], queue: [] },
          entries: [decision(1, 1234)],
          older: 4,
          plan: null,
        }
      : undefined
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (target, prop) => (prop === 'agents' ? { request } : Reflect.get(target, prop)),
    }),
  })
  try {
    await reloadSession(sessionId)
    expect(readCardDraft(sessionId, older)).toEqual(draft)
    expect(readCardDraft(sessionId, visible)).toBeNull()
  } finally {
    clearCardDraft(sessionId, older)
  }
})

it('does not prune against cached decisions still awaiting a reread', async () => {
  const key = decisionCardDraftKey(entryId, 2)
  const draft = { kind: 'decision' as const, note: 'Second version' }
  const latest = { ...decision(1), id: 'latest' }
  let older: number | null = null
  const request = async (method: string) => {
    if (method === 'sessions.entry') return decision(2)
    if (method !== 'sessions.open') return
    return {
      seq: older === null ? 1 : 2,
      session: { id: sessionId, status: 'ready', config: [], queue: [] },
      entries: older === null ? [decision(1), latest] : [latest],
      older,
      plan: null,
    }
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (target, prop) => (prop === 'agents' ? { request } : Reflect.get(target, prop)),
    }),
  })
  await reloadSession(sessionId)
  writeCardDraft(sessionId, key, draft)
  older = 1
  await reloadSession(sessionId)
  expect(useThreadsStore.getState().replicas[sessionId]?.older).toBeNull()
  expect(readCardDraft(sessionId, key)).toEqual(draft)
  clearCardDraft(sessionId, key)
})

describe('Decision revisions', () => {
  it('guards keyboard activation of a revised second card without pausing the first', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
    const request = open(false)
    const revise = (version: number) =>
      act(() => {
        const state = {
          session: { id: sessionId },
          order: ['first', entryId],
          byId: { first: { ...decision(1), id: 'first' }, [entryId]: decision(version) },
        }
        useThreadsStore.setState({ replicas: { [sessionId]: { state, status: 'ready' } } as never })
      })
    revise(1)
    clock.mockReturnValue(100 + ANSWER_PAUSE_MS)
    const button = document.querySelector<HTMLButtonElement>('[data-answer-enter]')!
    button.focus()
    revise(2)
    fireEvent.click(button, { detail: 0 })
    expect(request).not.toHaveBeenCalled()
    clock.mockReturnValue(100 + 2 * ANSWER_PAUSE_MS)
    await act(async () => fireEvent.click(button, { detail: 0 }))
    expect(request).toHaveBeenCalledExactlyOnceWith(
      'decisions.answer',
      expect.objectContaining({ entryId, version: 2 }),
    )
  })

  it.each([false, true])('pauses before answering the new version (full=%s)', async (full) => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
    const request = open(full)
    fireEvent.click(document.querySelector('[data-answer-option="1"]')!)
    show(decision(2))
    clock.mockReturnValue(100 + ANSWER_PAUSE_MS - 1)
    pick()
    expect(request).not.toHaveBeenCalled()

    clock.mockReturnValue(100 + ANSWER_PAUSE_MS)
    await act(async () => pick())
    expect(request).toHaveBeenCalledExactlyOnceWith('decisions.answer', {
      sessionId,
      entryId,
      version: 2,
      kind: 'pick',
      optionId: 'A',
    })
  })

  it.each([false, true])('undoes just the displayed answer (full=%s)', async (full) => {
    const request = open(full)
    show(decision(2, 1234))
    await act(async () => undo())
    expect(request).toHaveBeenCalledExactlyOnceWith('decisions.undo', {
      sessionId,
      entryId,
      version: 2,
      answeredAt: 1234,
    })
  })
})

describe('Decision answer locks', () => {
  it.each([false, true])(
    'unlocks after an answer and undo in one frame (full=%s)',
    async (full) => {
      const old = Promise.withResolvers<void>()
      const request = open(full, () => old.promise)
      if (full) {
        fireEvent.change(document.querySelector('.ks-dec__note')!, { target: { value: 'Old' } })
      }
      pick()
      expect(request).toHaveBeenCalledTimes(1)
      act(() => {
        const replica = useThreadsStore.getState().replicas[sessionId]!
        useThreadsStore.setState({
          replicas: { [sessionId]: { ...replica, seq: 0, gap: null, older: null } },
        })
        receiveBatch({
          sessionId,
          seq: 1,
          patches: [
            {
              op: 'entry.update',
              id: entryId,
              changes: { status: 'answered', answer: decision(1, 1234).answer },
            },
          ],
        })
        receiveBatch({
          sessionId,
          seq: 2,
          patches: [
            { op: 'entry.update', id: entryId, changes: { status: 'waiting', answer: null } },
          ],
        })
        flushFrame()
      })
      expect(useThreadsStore.getState().replicas[sessionId]?.seq).toBe(2)
      await act(async () => old.resolve())
      await act(async () => pick())
      expect(request).toHaveBeenCalledTimes(2)
      expect(request.mock.calls[1]![1]).not.toHaveProperty('note')
    },
  )

  it('forgets the accepted answer when a decision reopens under the same id', async () => {
    open(false)
    await act(async () => pick())
    show(decision(1, 1234))
    show(decision(1))
    act(() => {
      const state = {
        order: [entryId, 'next'],
        byId: { [entryId]: decision(1, 1235), next: { ...decision(1), id: 'next' } },
        session: { id: sessionId },
      }
      useThreadsStore.setState({ replicas: { [sessionId]: { state, status: 'ready' } } as never })
    })
    expect(document.querySelector('[data-answer-pause]')).not.toBeNull()
  })

  it('keeps a new note when the old card unmounts before its receipt', async () => {
    const old = Promise.withResolvers<void>()
    open(true, () => old.promise)
    const key = decisionCardDraftKey(entryId, 1)
    const edit = () =>
      fireEvent.change(document.querySelector('.ks-dec__note')!, { target: { value: 'Note' } })
    edit()
    pick()
    cleanup()
    clearCardDraft(sessionId, key)
    open(true)
    edit()
    await act(async () => old.resolve())
    expect(readCardDraft(sessionId, key)).toEqual({ kind: 'decision', note: 'Note' })
  })

  it('does not resubmit a settled note when the same card reopens', async () => {
    const request = open(true)
    fireEvent.change(document.querySelector('.ks-dec__note')!, { target: { value: 'Old' } })
    pick()
    show(decision(1, 1234))
    clearCardDraft(sessionId, decisionCardDraftKey(entryId, 1))
    show(decision(1))
    await act(async () => pick())
    expect(request.mock.calls).toHaveLength(2)
    expect(request.mock.calls[1]![1]).not.toHaveProperty('note')
  })

  it.each([false, true])('allows undo and a second pick after patches (full=%s)', async (full) => {
    const answer = Promise.withResolvers<void>()
    const revert = Promise.withResolvers<void>()
    const respond = vi
      .fn(() => Promise.resolve())
      .mockReturnValueOnce(answer.promise)
      .mockReturnValueOnce(revert.promise)
    const request = open(full, respond)

    pick()
    show(decision(1, 1234))
    await act(async () => answer.resolve())
    undo()
    expect(request).toHaveBeenCalledTimes(2)
    show(decision(1))
    await act(async () => revert.resolve())
    fireEvent.click(document.querySelector('[data-answer-option="2"]')!)
    await act(async () => pick())
    expect(request).toHaveBeenLastCalledWith('decisions.answer', {
      sessionId,
      entryId,
      version: 1,
      kind: 'pick',
      optionId: 'B',
    })
  })

  it.each([false, true])('waits for a patch after an early receipt (full=%s)', async (full) => {
    const request = open(full)
    await act(async () => pick())
    pick()
    expect(request).toHaveBeenCalledTimes(1)
    show(decision(1, 1234))
    await act(async () => undo())
    undo()
    expect(request).toHaveBeenCalledTimes(2)
    show(decision(1))
    await act(async () => pick())
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'decisions.answer',
      'decisions.undo',
      'decisions.answer',
    ])
  })

  it.each([false, true])('ignores an old failure after reopening (full=%s)', async (full) => {
    const old = Promise.withResolvers<void>()
    const current = Promise.withResolvers<void>()
    const respond = vi
      .fn(() => current.promise)
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(Promise.resolve())
    const request = open(full, respond)
    pick()
    show(decision(1, 1234))
    await act(async () => undo())
    show(decision(1))
    pick()
    expect(request).toHaveBeenCalledTimes(3)
    await act(async () => old.reject(new Error('Lost reply')))
    pick()
    expect(request).toHaveBeenCalledTimes(3)
    await act(async () => current.resolve())
  })
})
