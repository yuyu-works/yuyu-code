import { describe, expect, it, vi } from 'vitest'
import { HostError } from '../errors'
import { AgentInboxStore, emptyAgentInboxFile, type AgentInboxFile } from '../inbox/store'
import { HostInboxController, type HostInboxSessions } from './inbox-controller'

function makeController(overrides: Partial<HostInboxSessions> = {}, fixedClock = false) {
  let saved: AgentInboxFile = emptyAgentInboxFile()
  let now = 1_000_000
  const broadcast = vi.fn()
  const send = vi.fn()
  const store = new AgentInboxStore({
    file: {
      load: async () => saved,
      save: (data) => {
        saved = structuredClone(data)
      },
      flush: async () => {},
    },
    now: () => (fixedClock ? now : (now += 100)),
  })
  const deliverInboxAnswer = vi.fn<HostInboxSessions['deliverInboxAnswer']>(async () => true)
  const sessions: HostInboxSessions = {
    has: () => true,
    watchBotWork: () => () => true,
    inboxSessionMeta: () => null,
    storeSessionBlobs: () => true,
    deliverInboxAnswer,
    isMarkedUnread: () => false,
    markUnread: () => {},
    senderOf: () => null,
    touchSenderSessions: () => {},
    ...overrides,
  }
  const controller = new HostInboxController({
    store,
    hub: () => ({ broadcast, send }),
    sessions: () => sessions,
    bots: () => ({ clearUnread: () => {} }),
    routines: () => ({ markSeen: async () => {} }),
  })
  return { store, controller, deliverInboxAnswer, broadcast }
}

it('scopes a session read to the current inbox item only during a single read', () => {
  const seen: (string | undefined)[] = []
  const { store, controller } = makeController({
    markUnread: () => {
      seen.push(controller.readingItemId)
      throw new Error('Archived')
    },
  })
  const item = store.add({
    sessionId: 's1',
    kind: 'hand_off',
    title: 'Confirm',
    taskTitle: 'Build',
  })
  controller.markRead(item.id)
  expect(controller.readingItemId).toBeUndefined()
  controller.markRead(item.id, true)
  controller.markAllRead()
  expect(seen).toEqual([item.id, undefined, undefined])
})

it('keeps unpaged legacy Inbox responses free of sender metadata without changing the store', () => {
  const { store, controller } = makeController()
  const sender = { kind: 'session' as const, id: 'sess-1' }
  const item = store.add({
    sessionId: sender.id,
    kind: 'hand_off',
    title: 'Confirm',
    taskTitle: 'Triage',
  })
  store.mute(sender, true)
  const legacy = controller.list({ status: 'open' }, 'old')
  expect(Object.keys(legacy)).toEqual(['items'])
  expect(legacy.items.map((entry) => entry.id)).toEqual([item.id])
  expect(legacy.items[0]).not.toHaveProperty('sender')
  expect(store.get(item.id)?.sender).toEqual(sender)
  for (const params of [{ page: 1 }, { cursor: null }, { finished: true as const }]) {
    expect(controller.list(params, 'new')).toMatchObject({
      items: [{ id: item.id, sender }],
      muted: [sender],
    })
  }
})

describe('Bot work summary delivery', () => {
  const sessionId = 'work'
  const payload = { title: 'Finished', context: 'Report' }
  const inboxSessionMeta = () => ({ sessionId, botId: 'bot', taskTitle: 'Work' })

  it('keeps a reply received during the summary write and does not archive', async () => {
    const { store, controller } = makeController({ inboxSessionMeta })
    const write = store.upsertAutoArchiveSummary.bind(store)
    vi.spyOn(store, 'upsertAutoArchiveSummary').mockImplementationOnce(async (input) => {
      const item = await write(input)
      store.markAnswered(item.id, { text: 'Continue' })
      return item
    })
    const archive = vi.fn(async () => {})
    const pending = controller.archiveWithBotWorkSummary(sessionId, payload, archive)
    await expect(pending).rejects.toMatchObject({ code: 'conflict' })
    expect(archive).not.toHaveBeenCalled()
    expect(store.list()[0]?.done?.answer).toEqual({ text: 'Continue' })
  })

  it('checks for a takeover again after waiting for the session to settle', async () => {
    let current = true
    const { controller } = makeController({ inboxSessionMeta, watchBotWork: () => () => current })
    const archive = vi.fn()
    const pending = controller.archiveWithBotWorkSummary(sessionId, payload, async (_, check) => {
      current = false
      check()
      archive()
    })
    await expect(pending).rejects.toMatchObject({ code: 'conflict' })
    expect(archive).not.toHaveBeenCalled()
  })
})

describe('routine failure delivery', () => {
  it.each(['retry', 'rerun'])('keeps the original run when the next offers %s', async (id) => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const first = {
      sessionId: 'build-100',
      routineId: 'nightly',
      projectPath: '/repo',
      turnId: 't100',
      kind: 'failed' as const,
      title: 'Build 100 failed',
      taskTitle: 'Nightly',
      options: [{ id: 'retry', title: 'Retry 100' }],
    }
    const original = store.add(first)
    const next = store.add({
      ...first,
      sessionId: 'build-101',
      turnId: 't101',
      title: 'Build 101 failed',
      options: [{ id, title: 'Retry 101' }],
    })
    await controller.answer({ id: original.id, answer: { option: 'retry' } })
    expect(deliverInboxAnswer.mock.calls[0]?.[0]).toBe(first.sessionId)
    expect(next.id).not.toBe(original.id)
    expect(store.get(next.id)?.status).toBe('open')
  })

  it('keeps identical choices separate across runs, projects and automatic alerts', () => {
    const { store } = makeController()
    const first = {
      sessionId: 'job',
      routineId: 'nightly',
      projectPath: '/repo',
      turnId: 't1',
      kind: 'failed' as const,
      title: 'Build failed',
      taskTitle: 'Nightly',
      options: [{ id: 'retry', title: 'Retry' }],
    }
    const original = store.add(first)
    expect(store.add(first).id).toBe(original.id)
    expect(store.add({ ...first, turnId: 't2' }).id).not.toBe(original.id)
    expect(store.add({ ...first, projectPath: '/other' }).id).not.toBe(original.id)
    const legacy = { ...first, turnId: undefined }
    const old = store.add(legacy)
    expect(store.add({ ...legacy, sessionId: 'other' }).id).not.toBe(old.id)
    const alert = { ...first, options: undefined, autoGenerated: true }
    const automatic = store.add(alert)
    expect(automatic.id).not.toBe(original.id)
    expect(store.add({ ...alert, sessionId: 'next', turnId: 't2' }).id).not.toBe(automatic.id)
  })

  it('never forwards a free-text reply on a replaced alert to a different session', async () => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const alert = {
      routineId: 'nightly',
      projectPath: '/repo',
      kind: 'failed' as const,
      title: 'Build failed',
      taskTitle: 'Nightly',
      autoGenerated: true,
    }
    const first = store.add({ ...alert, sessionId: 'run-1', turnId: 't1' })
    const next = store.add({ ...alert, sessionId: 'run-2', turnId: 't2' })
    const answer = { text: 'Rebuild the first release' }
    await expect(controller.answer({ id: first.id, answer })).rejects.toBeInstanceOf(HostError)
    expect(deliverInboxAnswer).not.toHaveBeenCalled()
    expect(store.list({ status: 'open' })).toMatchObject([{ id: next.id, times: 2 }])
  })

  it('replaces an automatic retry summary without retargeting its old button', async () => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const alert = {
      routineId: 'nightly',
      projectPath: '/repo',
      kind: 'failed' as const,
      title: 'Build failed',
      taskTitle: 'Nightly',
      options: [{ id: 'retry', title: 'Retry' }],
      autoGenerated: true,
    }
    const first = store.add({ ...alert, sessionId: 'run-1', turnId: 't1' })
    const second = store.add({ ...alert, sessionId: 'run-2', turnId: 't2' })
    const last = store.add({ ...alert, sessionId: 'run-3', turnId: 't3' })
    expect(store.list({ status: 'open' })).toMatchObject([{ id: last.id, times: 3 }])
    expect(last.id).not.toBe(first.id)
    expect(last.id).not.toBe(second.id)
    const answer = { option: 'retry' }
    await expect(controller.answer({ id: first.id, answer })).rejects.toBeInstanceOf(HostError)
    await controller.answer({ id: last.id, answer })
    expect(deliverInboxAnswer.mock.calls.map(([sessionId]) => sessionId)).toEqual(['run-3'])
  })
})

describe('overlapping inbox deliveries', () => {
  const card = {
    sessionId: 'review',
    turnId: 't1',
    kind: 'hand_off' as const,
    title: 'Choose',
    taskTitle: 'Release',
  }
  const split = {
    ...card,
    items: ['a', 'b'].map((id) => ({
      id,
      title: id,
      choices: [
        { id: 'yes', title: 'Yes' },
        { id: 'no', title: 'No' },
      ],
    })),
  }
  const pick = (itemId: string) => ({ items: [{ itemId, choiceId: 'yes' }] })

  it.each(['second', 'same', 'archive'])('preserves a later %s settlement', async (how) => {
    const { store, controller, deliverInboxAnswer } = makeController({}, true)
    const { id } = store.add(card)
    const delay = Promise.withResolvers<boolean>()
    deliverInboxAnswer.mockReturnValueOnce(delay.promise)
    const pending = controller.answer({ id, answer: { text: 'first' } })
    store.reopen(id)
    if (how === 'archive') store.archive(id)
    else await controller.answer({ id, answer: { text: how === 'same' ? 'first' : how } })
    const settled = store.get(id)
    expect(settled?.status).toBe('done')
    delay.resolve(false)
    await expect(pending).rejects.toMatchObject({ code: 'unavailable' })
    expect(store.get(id)).toEqual(settled)
  })

  it('reverts only the undelivered choice and allows that choice to be retried', async () => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const { id } = store.add(split)
    const delay = Promise.withResolvers<boolean>()
    deliverInboxAnswer.mockReturnValueOnce(delay.promise)
    const pending = controller.answer({ id, answer: pick('a') })
    await controller.answer({ id, answer: pick('b') })
    delay.reject(new Error('Delivery failed'))
    await expect(pending).rejects.toThrow('Delivery failed')
    expect(store.get(id)?.status).toBe('open')
    expect(store.get(id)?.items?.map((sub) => sub.answered?.choiceId)).toEqual([undefined, 'yes'])
    await expect(controller.answer({ id, answer: pick('b') })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect((await controller.answer({ id, answer: pick('a') })).item.status).toBe('done')
  })

  it('does not restore another failed answer when both overlapping deliveries fail', async () => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const { id } = store.add(split)
    const a = Promise.withResolvers<boolean>()
    const b = Promise.withResolvers<boolean>()
    deliverInboxAnswer.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    const first = controller.answer({ id, answer: pick('a') })
    const second = controller.answer({ id, answer: pick('b') })
    a.resolve(false)
    await expect(first).rejects.toMatchObject({ code: 'unavailable' })
    b.resolve(false)
    await expect(second).rejects.toMatchObject({ code: 'unavailable' })
    expect(store.get(id)?.items?.map((sub) => sub.answered)).toEqual([undefined, undefined])
  })

  it('rolls back only the pending choice after a repost and a newer answer', async () => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const { id } = store.add(split)
    const delay = Promise.withResolvers<boolean>()
    deliverInboxAnswer.mockReturnValueOnce(delay.promise)
    const pending = controller.answer({ id, answer: pick('a') })
    expect(store.add(split).id).toBe(id)
    await controller.answer({ id, answer: pick('b') })
    delay.resolve(false)
    await expect(pending).rejects.toMatchObject({ code: 'unavailable' })
    expect(store.get(id)?.items?.map((sub) => sub.answered?.choiceId)).toEqual([undefined, 'yes'])
  })

  it('keeps answered choices only on an identical repost of the same request', async () => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const { id } = store.add(split)
    await controller.answer({ id, answer: pick('a') })
    expect(store.add(split).id).toBe(id)
    await expect(controller.answer({ id, answer: pick('a') })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(deliverInboxAnswer).toHaveBeenCalledTimes(1)
    expect(store.get(id)?.items?.[1]?.answered).toBeUndefined()
    for (const change of [
      { turnId: 't2' },
      { sessionId: 'other' },
      { items: split.items.map((sub) => ({ ...sub, title: 'Changed' })) },
      {
        items: split.items.map((sub) => ({
          ...sub,
          choices: sub.choices.map((choice) => ({ ...choice, title: 'Changed' })),
        })),
      },
    ]) {
      const other = store.add({ ...split, ...change })
      expect(other.id).not.toBe(id)
      expect(other.items?.[0]?.answered).toBeUndefined()
    }
  })
})

describe('HostInboxController.answer delivery rollback', () => {
  it('restores status, sub-item answers, laterAt, and unread when delivering user answers fails, and allows retrying', async () => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const created = store.add({
      sessionId: 'sess-1',
      kind: 'hand_off',
      title: 'Two decisions',
      taskTitle: 'Triage',
      items: [
        {
          id: 'a',
          title: 'First item',
          choices: [
            { id: 'c1', title: 'Now', recommended: true },
            { id: 'c2', title: 'Later' },
          ],
        },
        {
          id: 'b',
          title: 'Second item',
          choices: [
            { id: 'd1', title: 'Merge' },
            { id: 'd2', title: 'Split' },
          ],
        },
      ],
    })
    const snoozed = store.later(created.id, 9_999_999)
    const unreadSnoozed = store.markRead(snoozed.id, true)
    expect(unreadSnoozed.laterAt).toBe(9_999_999)
    expect(unreadSnoozed.unread).toBe(true)

    deliverInboxAnswer.mockResolvedValueOnce(false)
    await expect(
      controller.answer({
        id: created.id,
        answer: { items: [{ itemId: 'a', choiceId: 'c1' }], text: 'Please start with A' },
      }),
    ).rejects.toMatchObject({ code: 'unavailable' })

    // Message is fully restored to pre-answer state: still open, no answered mark, laterAt & unread intact.
    const afterFail = store.get(created.id)!
    expect(afterFail.status).toBe('open')
    expect(afterFail.done).toBeUndefined()
    expect(afterFail.laterAt).toBe(9_999_999)
    expect(afterFail.unread).toBe(true)
    expect(afterFail.items?.[0]?.answered).toBeUndefined()
    expect(afterFail.items?.[1]?.answered).toBeUndefined()

    // Retrying the exact same partial answer once delivery succeeds works cleanly.
    deliverInboxAnswer.mockResolvedValueOnce(true)
    const partial = await controller.answer({
      id: created.id,
      answer: { items: [{ itemId: 'a', choiceId: 'c1' }], text: 'Please start with A' },
    })
    expect(partial.item.status).toBe('open')
    expect(partial.item.items?.[0]?.answered?.label).toBe('Now')
    expect(partial.item.items?.[1]?.answered).toBeUndefined()

    // If the second batch fails delivery, only the second batch rolls back while the first stays answered.
    deliverInboxAnswer.mockResolvedValueOnce(false)
    await expect(
      controller.answer({
        id: created.id,
        answer: { items: [{ itemId: 'b', choiceId: 'd1' }] },
      }),
    ).rejects.toBeInstanceOf(HostError)

    const afterSecondFail = store.get(created.id)!
    expect(afterSecondFail.status).toBe('open')
    expect(afterSecondFail.done).toBeUndefined()
    expect(afterSecondFail.items?.[0]?.answered?.label).toBe('Now')
    expect(afterSecondFail.items?.[1]?.answered).toBeUndefined()

    // Retrying the second batch completes the message.
    deliverInboxAnswer.mockResolvedValueOnce(true)
    const done = await controller.answer({
      id: created.id,
      answer: { items: [{ itemId: 'b', choiceId: 'd1' }] },
    })
    expect(done.item.status).toBe('done')
  })

  it('settles an explicit approval when the session has been deleted', async () => {
    const { store, controller, deliverInboxAnswer } = makeController({ has: () => false })
    const { id } = store.add({
      sessionId: 'deleted',
      kind: 'report',
      renderKind: 'approval',
      title: 'Approve the draft?',
      taskTitle: 'Draft',
    })
    deliverInboxAnswer.mockResolvedValueOnce(false)
    const result = await controller.answer({ id, answer: 'approve' })
    expect(result.item.status).toBe('done')
    expect(store.get(id)?.done?.answer).toBe('approve')
  })

  it.each(['restore', 'queue'])(
    'keeps a report archivable after an approval fails to %s',
    async (failure) => {
      const { store, controller, deliverInboxAnswer } = makeController()
      const { id } = store.add({
        sessionId: 'archived',
        kind: 'report',
        renderKind: 'approval',
        title: 'Approve the draft?',
        taskTitle: 'Draft',
      })
      if (failure === 'restore') {
        deliverInboxAnswer.mockRejectedValueOnce(new HostError('unavailable', 'Cannot restore'))
      } else {
        deliverInboxAnswer.mockResolvedValueOnce(false)
      }
      await expect(controller.answer({ id, answer: 'approve' })).rejects.toMatchObject({
        code: 'unavailable',
      })
      expect(deliverInboxAnswer.mock.calls[0]?.[5]).toMatchObject({ unarchive: true })
      expect(store.get(id)?.status).toBe('open')
      const closed = await controller.answer({ id, answer: 'archive' })
      expect(closed.item).toMatchObject({ status: 'done', done: { answer: 'archive' } })
      expect(deliverInboxAnswer).toHaveBeenCalledTimes(1)
    },
  )

  it('rolls back text and option replies when delivery fails, but still completes plain Done when session is gone', async () => {
    const { store, controller, deliverInboxAnswer } = makeController()
    const withOptions = store.add({
      sessionId: 'sess-missing',
      kind: 'hand_off',
      title: 'Pick rollout strategy',
      taskTitle: 'Release',
      options: [
        { id: 'canary', title: 'Canary' },
        { id: 'full', title: 'Full' },
      ],
    })

    // Text reply fails and rolls back to open.
    deliverInboxAnswer.mockResolvedValueOnce(false)
    await expect(
      controller.answer({ id: withOptions.id, answer: { text: 'Hold until Friday' } }),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(store.get(withOptions.id)?.status).toBe('open')

    // Option pick fails and rolls back to open.
    deliverInboxAnswer.mockResolvedValueOnce(false)
    await expect(
      controller.answer({ id: withOptions.id, answer: { option: 'canary' } }),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(store.get(withOptions.id)?.status).toBe('open')

    // Plain Done / approve still settles even when the session is already gone.
    deliverInboxAnswer.mockResolvedValueOnce(false)
    const completed = await controller.answer({ id: withOptions.id, answer: 'approve' })
    expect(completed.item.status).toBe('done')
    expect(store.get(withOptions.id)?.status).toBe('done')
  })
})
