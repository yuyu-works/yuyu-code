import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CommentBatchMessage } from '@shared/artifact-comments'
import type { StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import { ArtifactStore } from '../artifacts/store'
import type { AgentConnection, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import { runSessionQueueRpc } from '../host/session-send-rpcs'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import type { CommentDelivery } from '../sends'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import { startThreadService } from '../threads/service'
import { ThreadStoreError, type ThreadStore } from '../threads/store'
import {
  commentBatchStateOf,
  discardHeldBatchEntries,
  type HeldQueueEntryLike,
} from './comment-batches'

function threadsAt(folder: string): { store: ThreadStore; close: () => Promise<void> } {
  const pending = new Map<number, { resolve(value: unknown): void; reject(e: unknown): void }>()
  let next = 0
  const handle = startThreadService(
    { file: path.join(folder, 'state', 'threads.db'), contentDir: path.join(folder, 'content') },
    (reply) => {
      if (reply.type !== 'result' && reply.type !== 'error') return
      const waiting = pending.get(reply.id)
      pending.delete(reply.id)
      if (reply.type === 'result') waiting?.resolve(reply.value)
      else waiting?.reject(new ThreadStoreError(reply.message, reply.code, reply.data))
    },
  )
  const ask =
    (op: 'artifact' | 'runtime') =>
    (name: string, params: unknown): Promise<unknown> =>
      new Promise((resolve, reject) => {
        const id = ++next
        pending.set(id, { resolve, reject })
        handle({ id, op, call: { name, params } as never })
      })
  const close = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const id = ++next
      pending.set(id, { resolve: () => resolve(), reject })
      handle({ id, op: 'close' })
    })
  return {
    store: {
      artifact: ask('artifact'),
      runtime: ask('runtime'),
      read: async () => null,
      write: async () => {},
      append: async () => {},
      update: async () => {},
      remove: async () => {},
    } as unknown as ThreadStore,
    close,
  }
}

const dirs: string[] = []
const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 3 })
})

function batchMeta(batchId: string, artifactId: string, threadId: string): CommentBatchMessage {
  return {
    batchId,
    artifactId,
    title: 'Page',
    items: [{ threadId, n: 1, text: 'Fix heading', where: 'Page' }],
  }
}

describe('session comment-batch stop and queue helpers (#11430)', () => {
  async function setup(turn2Gate?: Promise<void>) {
    const dir = await mkdtemp(path.join(tmpdir(), 'kettu-session-batch-stop-'))
    dirs.push(dir)
    const project = path.join(dir, 'repo')
    await mkdir(project, { recursive: true })

    let releaseTurn1!: () => void
    const turn1Gate = new Promise<void>((resolve) => {
      releaseTurn1 = resolve
    })
    const promptsSent: string[] = []
    let turnNumber = 0
    const targets = new Map<string, SessionTarget>()
    const steering = vi.fn<AgentConnection['steer']>(async () => 'injected' as const)

    const connection = {
      isClosed: false,
      register: (id: string, target: SessionTarget) => targets.set(id, target),
      steer: steering,
      unregister: () => {},
      reopen: () => {},
      newSession: async () => ({ sessionId: 'acp-batch-stop', config: [] }),
      setConfigOption: async () => [],
      loadSession: async () => ({ config: [] }),
      resumeSession: async () => ({ config: [] }),
      listSessions: async () => ({ sessions: [], nextCursor: null }),
      cancel: async () => {},
      prompt: async (_acpId: string, blocks: Array<{ type: string; text?: string }>) => {
        const text = blocks
          .filter((b) => b.type === 'text')
          .map((b) => b.text ?? '')
          .join('\n')
        promptsSent.push(text)
        turnNumber += 1
        if (turnNumber === 1) await turn1Gate
        if (turnNumber === 2 && turn2Gate) await turn2Gate
        return { stopReason: 'end_turn' as StopReason, tokens: null, models: [] }
      },
    }
    const runtime = {
      agentId: 'codex' as const,
      kettu: false,
      init: {
        name: 'Codex',
        version: '1.0.0',
        capabilities: {
          loadSession: true,
          listSessions: true,
          resumeSession: true,
          closeSession: false,
          deleteSession: false,
          forkSession: false,
          forkAtMessage: false,
          ownTitles: null,
          logout: false,
          steering: true,
          mcpHttp: true,
          mcpSse: false,
          mcpStdio: true,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
        authMethods: [],
        raw: null,
      },
      connection,
    }
    const agents = {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      name: () => 'Codex',
      signedIn: () => {},
      authRequired: () => {},
      status: () => ({ capabilities: runtime.init.capabilities, limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      hasContext: () => false,
      refreshLimits: async () => {},
      runtime: () => runtime,
      ensureReady: async () => runtime,
      modelCatalogScope: () => 'codex',
    } as unknown as AgentManager

    const log = () => {}
    const threads = threadsAt(dir)
    const storeRef: { current: ArtifactStore | null } = { current: null }
    const sessions = new SessionManager({
      platform: 'darwin',
      agents,
      projects: {
        list: () => [],
        resolveDirectory: async (folder: string) => folder,
        add: async () => {},
      } as unknown as Projects,
      scratch: { contains: () => false } as unknown as ScratchFolders,
      file: sessionsFile(dir, log),
      returned: returnedFile(dir, log),
      portOpen: () => false,
      threads: null,
      reportsDir: path.join(dir, 'reports'),
      diagnostics: new Diagnostics(),
      git: () => null,
      events: new Proxy(
        {},
        {
          get: () => () => {},
        },
      ) as never,
      settings: () => ({ startModes: {} }) as never,
      commentBatches: {
        isStopped: (id) => storeRef.current?.isCommentBatchStopped(id) ?? false,
        turnStarted: (sid, bid) => storeRef.current?.onCommentBatchTurnStarted(sid, bid),
        turnEnded: (sid, bids) => storeRef.current?.onCommentBatchTurnEnded(sid, bids),
        dropped: (sid, bid) => storeRef.current?.onCommentBatchDropped(sid, bid),
        queueChanged: (sid) => storeRef.current?.onCommentBatchQueueChanged(sid),
      },
    })
    const store = new ArtifactStore({
      threads: threads.store,
      contentDir: path.join(dir, 'content'),
      log,
      changed: () => {},
      version: () => {},
      activity: () => {},
      cancelSession: (sid) => sessions.cancel(sid),
      removeQueuedCommentBatch: (sid, bid) => sessions.removeQueuedCommentBatch(sid, bid),
      isSessionRunning: (sid) => sessions.runningTurn(sid) !== null,
      hasQueuedMessages: (sid) => sessions.commentBatchState(sid).hasQueued,
      runningCommentBatchIds: (sid) => sessions.commentBatchState(sid).running,
      queuedCommentBatchIds: (sid) => sessions.commentBatchState(sid).queued,
      isQueuePaused: (sid) => sessions.commentBatchState(sid).paused,
      wasRequestDelivered: (sid, requestId) => sessions.sends.ran(sid, requestId),
      sends: () => sessions.sends,
    })
    storeRef.current = store
    closers.push(async () => {
      store.stop()
      await sessions.shutdown()
      await threads.close()
    })

    await sessions.load()
    const created = await sessions.create({
      agentId: 'codex',
      projectPath: project,
      prompt: [{ type: 'text', text: 'Unrelated running task' }],
    })
    const sessionId = created.id
    await vi.waitFor(() => expect(promptsSent).toEqual(['Unrelated running task']))

    const { id: artifactId } = await store.create({
      project,
      sessionId,
      title: 'Page',
      files: [{ path: 'index.html', data: Buffer.from('<p>Heading</p>') }],
      pages: 1,
      note: null,
    })
    const thread = await store.addThread(artifactId, {
      anchor: {
        version: 1,
        path: 'index.html',
        page: null,
        offset: 0,
        tag: 'p',
        text: 'Heading',
        missing: false,
      },
      author: { person: 'owner', session: null },
      body: 'Fix heading',
    })

    const target = targets.get('acp-batch-stop')
    if (!target) throw new Error('Missing session target')
    const meta = batchMeta('bat_01J9Z3K4V5W6X7Y8Z9A0B1C2D7', artifactId, thread.id)
    const scopes = [{ threadId: thread.id, comments: [{ n: thread.comments[0]!.n }] }]
    const enqueue = (commentDelivery: CommentDelivery) =>
      sessions.queue(
        sessionId,
        [{ type: 'text', text: 'Fix heading' }],
        undefined,
        undefined,
        undefined,
        {
          commentBatch: meta,
          commentDelivery,
          requestId: 'send',
        },
      )
    const deliver = () =>
      store.commentBatchesTracker.deliver(sessions.sends, sessionId, 'send', meta, scopes, enqueue)
    return {
      store,
      sessions,
      sessionId,
      artifactId,
      thread,
      target,
      steering,
      meta,
      scopes,
      enqueue,
      deliver,
      promptsSent,
      releaseTurn1,
    }
  }

  it.each(['auto', 'late auto', 'late manual', 'next turn auto', 'next turn manual'])(
    'settles the accepted %s steer with its own turn',
    async (mode) => {
      const next = mode.startsWith('next turn')
      const turn2 = Promise.withResolvers<void>()
      const h = await setup(turn2.promise)
      const { sessions, sessionId, meta, store, steering } = h
      const ack = Promise.withResolvers<void>()
      steering.mockImplementationOnce(async () => {
        await ack.promise
        return 'injected'
      })
      const send = async () => {
        if (!mode.endsWith('manual')) {
          h.target.apply({ patches: [], effects: [{ kind: 'waitingBackground', waiting: true }] })
        }
        const { itemId } = await h.deliver()
        if (itemId) await sessions.steer(sessionId, itemId)
      }
      const sending = send()
      await vi.waitFor(() => expect(steering).toHaveBeenCalledOnce())
      if (mode !== 'auto') {
        h.releaseTurn1()
        await vi.waitFor(() => expect(sessions.runningTurn(sessionId)).toBeNull())
      }
      if (next) {
        await sessions.prompt(sessionId, [{ type: 'text', text: 'Next task' }])
        await vi.waitFor(() => expect(h.promptsSent.at(-1)).toBe('Next task'))
        h.target.apply({ patches: [], effects: [{ kind: 'waitingBackground', waiting: true }] })
      }
      ack.resolve()
      await sending
      const { entries, session } = await sessions.open(sessionId)
      const messages = entries.filter((e) => e.kind === 'user')
      expect(messages.at(-1)?.commentBatch).toEqual(meta)
      if (next) {
        try {
          expect(sessions.runningTurn(sessionId)).toMatchObject({
            entryId: messages.at(-2)?.id,
            content: [{ type: 'text', text: 'Next task' }],
          })
          expect(session.waitingBackground).toBe(true)
          expect(session.queue).toHaveLength(0)
          expect(sessions.commentBatchState(sessionId).running.has(meta.batchId)).toBe(false)
        } finally {
          turn2.resolve()
        }
      }
      if (mode === 'auto') {
        expect(sessions.commentBatchState(sessionId).running.has(meta.batchId)).toBe(true)
        h.releaseTurn1()
      }
      await vi.waitFor(async () => {
        expect((await store.commentBatches(h.artifactId))[0]?.status).toBe('completed')
      })
      expect(h.promptsSent).toHaveLength(next ? 2 : 1)
    },
  )

  it('records the original comment once when a queue RPC retries a lost receipt', async () => {
    const { sessions, sessionId, store, artifactId, meta, scopes } = await setup()
    const send = () =>
      runSessionQueueRpc(
        {
          sessions,
          shareSurfaces: () => {},
          runUserSend: (_id, deliver) => deliver(),
          fromDevice: () => undefined,
          commentBatches: store.commentBatchesTracker,
          noteAgentUsed: () => {},
        },
        {
          sessionId,
          content: [{ type: 'text', text: 'Fix heading' }],
          requestId: 'queue-retry',
          commentBatch: meta,
          commentScopes: scopes,
          unarchive: true,
        },
        { portId: 'client', device: null },
      )
    const receipt = await send()
    expect(await send()).toEqual(receipt)
    expect((await sessions.open(sessionId)).session.queue).toHaveLength(1)
    expect(await store.commentBatches(artifactId)).toMatchObject([{ id: meta.batchId }])
    expect((await store.threads(artifactId))[0]?.comments[0]?.sentAt).toBeTypeOf('number')
  })

  it('refuses a deleted artifact before queuing a comment batch', async () => {
    const h = await setup()
    await h.store.delete(h.artifactId)
    await expect(h.deliver()).rejects.toMatchObject({ reason: 'deleted' })
    expect(await h.sessions.sends.ran(h.sessionId, 'send')).toBe(false)
    expect(h.sessions.commentBatchState(h.sessionId).queued.size).toBe(0)
    h.releaseTurn1()
  })

  it('checks again when the artifact was deleted during session wakeup', async () => {
    const h = await setup()
    const { store, meta, sessionId, artifactId, sessions } = h
    await expect(
      store.commentBatchesTracker.deliver(
        sessions.sends,
        sessionId,
        'send',
        meta,
        h.scopes,
        async (delivery) => {
          await store.delete(artifactId)
          return h.enqueue(delivery)
        },
      ),
    ).rejects.toMatchObject({ reason: 'deleted' })
    expect(await sessions.sends.ran(sessionId, 'send')).toBe(false)
    expect(sessions.commentBatchState(sessionId).queued.size).toBe(0)
    h.releaseTurn1()
  })

  it.each(['retry', 'receipt'])(
    'repairs a finished prompt through %s without resending',
    async (mode) => {
      const h = await setup()
      const { store, meta, sessionId, artifactId, sessions } = h
      await expect(
        store.commentBatchesTracker.deliver(
          sessions.sends,
          sessionId,
          'send',
          meta,
          h.scopes,
          async (delivery) => {
            const answer = await h.enqueue(delivery)
            await store.delete(artifactId)
            return answer
          },
        ),
      ).rejects.toMatchObject({ code: 'unavailable' })
      const receipt = sessions.sends.storedReceipt(sessionId, 'send')
      expect(receipt?.pendingBatch?.batchId).toBe(meta.batchId)
      h.releaseTurn1()
      await vi.waitFor(() => expect(h.promptsSent).toHaveLength(2))
      await vi.waitFor(() => expect(sessions.runningTurn(sessionId)).toBeNull())
      await store.undelete(artifactId)
      if (mode === 'receipt') {
        await store.commentBatchesTracker.checkDelivery(sessions.sends, sessionId, 'send')
      } else {
        await store.commentBatchesTracker.deliver(
          sessions.sends,
          sessionId,
          'send',
          { ...meta, batchId: 'bat_01J9Z3K4V5W6X7Y8Z9A0B1C2D8' },
          [],
          async () => {
            throw new Error('replayed the prompt')
          },
        )
      }
      expect(sessions.sends.storedReceipt(sessionId, 'send')?.pendingBatch).toBeUndefined()
      await h.deliver()
      expect(await store.commentBatches(artifactId)).toMatchObject([
        { id: meta.batchId, status: 'completed' },
      ])
      expect(h.promptsSent).toHaveLength(2)
    },
  )

  it('repairs the surviving scope when a different thread disappears after acceptance', async () => {
    const h = await setup()
    const { store, meta, sessionId, artifactId, sessions, thread } = h
    const deleted = await store.addThread(artifactId, {
      anchor: thread.anchor,
      author: { person: 'owner', session: null },
      body: 'Extra',
    })
    meta.items.push({ threadId: deleted.id, n: 2, text: 'Extra', where: 'Page' })
    const scopes = [...h.scopes, { threadId: deleted.id, comments: [{ n: 0 }] }]
    await expect(
      store.commentBatchesTracker.deliver(
        sessions.sends,
        sessionId,
        'send',
        meta,
        scopes,
        async (delivery) => {
          const answer = await h.enqueue(delivery)
          await store.deleteThread(artifactId, deleted.id)
          return answer
        },
      ),
    ).rejects.toMatchObject({ code: 'unavailable' })
    await h.deliver()
    expect(await store.commentBatches(artifactId)).toMatchObject([
      { id: meta.batchId, status: 'queued', items: [{ threadId: thread.id }] },
    ])
    expect((await store.threads(artifactId))[0]?.comments[0]?.sentAt).toBeTypeOf('number')
    h.releaseTurn1()
  })

  it('reports a batch waiting behind an earlier send as pending', async () => {
    const h = await setup()
    const { store, meta, sessionId, sessions, scopes } = h
    const tracker = store.commentBatchesTracker
    const gate = Promise.withResolvers<void>()
    const first = tracker.deliver(sessions.sends, sessionId, 'first', meta, scopes, async () => {
      await gate.promise
      throw new Error('busy')
    })
    const second = h.deliver()
    const check = await tracker.checkDelivery(sessions.sends, sessionId, 'send')
    gate.resolve()
    await expect(first).rejects.toThrow('busy')
    await second
    h.releaseTurn1()
    expect(check).toEqual({ sent: false, pending: true })
  })

  it.each(['asked', 'changed'])(
    'retains an agent response during a missing writeback (%s)',
    async (outcome) => {
      const second = Promise.withResolvers<void>()
      const h = await setup(second.promise)
      const { store, meta, sessionId, artifactId, sessions, thread } = h
      const tracker = store.commentBatchesTracker
      await expect(
        tracker.deliver(sessions.sends, sessionId, 'send', meta, h.scopes, async (delivery) => {
          const answer = await h.enqueue(delivery)
          await store.delete(artifactId)
          return answer
        }),
      ).rejects.toMatchObject({ code: 'unavailable' })
      await store.undelete(artifactId)
      h.releaseTurn1()
      await vi.waitFor(() => expect(h.promptsSent).toHaveLength(2))
      if (outcome === 'changed') await store.markThreadChanged(artifactId, thread.id, sessionId)
      else
        await store.reply(artifactId, thread.id, {
          author: { person: 'owner', session: sessionId },
          body: 'Which section?',
        })
      second.resolve()
      await vi.waitFor(() => expect(sessions.runningTurn(sessionId)).toBeNull())
      await h.deliver()
      expect(await store.commentBatches(artifactId)).toMatchObject([
        { id: meta.batchId, status: 'completed', items: [{ outcome }] },
      ])
      expect((await store.threads(artifactId))[0]?.comments[0]?.sentAt).toBeTypeOf('number')
    },
  )

  it('does not requeue a stopped batch alongside the returned draft', async () => {
    const h = await setup()
    const { itemId } = await h.deliver()
    if (!itemId) throw new Error('Missing queued message')
    await h.sessions.steer(h.sessionId, itemId)
    expect(h.steering.mock.calls[0]?.[2]?.commentBatchId).toBe(h.meta.batchId)
    await h.store.stopCommentBatch(h.artifactId, h.meta.batchId)
    h.target.requeue?.([{ text: 'Fix heading', commentBatchId: h.meta.batchId }, 'Fix heading'])
    const view = await h.sessions.open(h.sessionId)
    expect(view.session.queue).toHaveLength(1)
    expect(view.session.queuePaused).toBe(true)
    expect((await h.store.threads(h.artifactId))[0]?.sentAt).toBeNull()
    h.releaseTurn1()
  })

  it('removes a stopped queued comment batch from SessionManager so drainQueue never dispatches it', async () => {
    const { store, sessions, sessionId, artifactId, thread, promptsSent, releaseTurn1 } =
      await setup()
    // Hand over comment batch while the unrelated turn is running, plus queue another normal prompt.
    const batch = await store.startCommentBatch({
      id: artifactId,
      threadIds: [thread.id],
      sessionId,
    })
    expect(batch.status).toBe('queued')
    await sessions.queue(
      sessionId,
      [{ type: 'text', text: 'Apply comment batch prompt' }],
      undefined,
      undefined,
      undefined,
      {
        commentBatch: batchMeta(batch.id, artifactId, thread.id),
      },
    )
    await sessions.queue(sessionId, [{ type: 'text', text: 'Keep unrelated queued message' }])

    expect(sessions.commentBatchState(sessionId).queued.has(batch.id)).toBe(true)

    // Stop the queued comment batch: removes ONLY the batch prompt and returns comment to draft.
    const stopped = await store.stopCommentBatch(artifactId, batch.id)
    expect(stopped.status).toBe('stopped')
    expect(sessions.commentBatchState(sessionId).queued.has(batch.id)).toBe(false)
    expect(sessions.runningTurn(sessionId)).not.toBeNull()

    const [returnedThread] = await store.threads(artifactId)
    expect(returnedThread?.sentAt).toBeNull()
    expect(returnedThread?.comments[0]?.sentAt).toBeNull()

    // Release turn 1 -> drainQueue MUST send ONLY the unrelated queued message, never the stopped batch.
    releaseTurn1()
    await vi.waitFor(() => expect(promptsSent).toHaveLength(2))
    await vi.waitFor(() => expect(sessions.summary(sessionId).status).toBe('ready'))
    expect(promptsSent).toEqual(['Unrelated running task', 'Keep unrelated queued message'])

    // A rejection must leave the thread available even if the client never
    // gets the error. Retrying with the same request must only run once.
    const scopes = [{ threadId: thread.id, comments: [{ n: thread.comments[0]!.n }] }]
    const bad = batchMeta('bat_01J9Z3K4V5W6X7Y8Z9A0B1C2D4', artifactId, thread.id)
    const tracker = store.commentBatchesTracker
    const rejected = tracker.deliver(sessions.sends, sessionId, 'retry', bad, scopes, async () => {
      expect((await store.threads(artifactId))[0]?.sentAt).toBeNull()
      expect((await store.commentBatches(artifactId)).some((b) => b.id === bad.batchId)).toBe(false)
      throw new Error('busy')
    })
    await expect(rejected).rejects.toThrow('busy')
    expect((await store.threads(artifactId))[0]?.sentAt).toBeNull()
    expect((await store.commentBatches(artifactId)).some((b) => b.id === bad.batchId)).toBe(false)
    const meta = batchMeta('bat_01J9Z3K4V5W6X7Y8Z9A0B1C2D5', artifactId, thread.id)
    const send = () =>
      tracker.deliver(sessions.sends, sessionId, 'retry', meta, scopes, (commentDelivery) =>
        sessions.queue(
          sessionId,
          [{ type: 'text', text: 'Retry the batch' }],
          undefined,
          undefined,
          undefined,
          { requestId: 'retry', commentBatch: meta, commentDelivery },
        ),
      )
    const [first, repeat] = await Promise.all([send(), send()])
    expect(repeat).toEqual(first)
    await vi.waitFor(() => expect(sessions.summary(sessionId).status).toBe('ready'))
    expect(await sessions.sends.check(sessionId, 'retry')).toEqual({ sent: true })
    expect(await send()).toEqual(first)
    expect(promptsSent.filter((text) => text === 'Retry the batch')).toHaveLength(1)
    await vi.waitFor(async () => {
      const batches = await store.commentBatches(artifactId)
      expect(batches.find((b) => b.id === meta.batchId)?.status).toBe('completed')
    })
  })

  it('tracks sending steer attempts as running and discards held undo/edit entries silently on stop', () => {
    const meta = batchMeta(
      'bat_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
      'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
      'thr_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
    )
    const state = commentBatchStateOf(
      {
        turn: { ended: false, commentBatchIds: new Set<string>() },
        thread: { session: { queue: [], queuePaused: false } },
        steeringInFlight: new Map([
          ['q1', { item: { id: 'q1', commentBatch: meta }, phase: 'sending', cancelled: false }],
        ]),
      } as never,
      undefined,
    )
    expect(state.running.has(meta.batchId)).toBe(true)

    const undoMap = new Map<string, HeldQueueEntryLike>()
    const editsMap = new Map<string, Map<string, HeldQueueEntryLike>>()
    let droppedMeta = 0
    const heldUndo: HeldQueueEntryLike = {
      item: { id: 'q1', content: [], at: 1, commentBatch: meta },
      timer: null,
      kettuMeta: {
        onDropped: () => {
          droppedMeta += 1
        },
      },
    }
    const heldEdit: HeldQueueEntryLike = {
      item: { id: 'q2', content: [], at: 2, commentBatch: meta },
      timer: null,
    }
    undoMap.set('s1', heldUndo)
    editsMap.set('s1', new Map([['q2', heldEdit]]))

    expect(discardHeldBatchEntries(undoMap, editsMap, 's1', meta.batchId)).toBe(true)
    expect(undoMap.size).toBe(0)
    expect(editsMap.size).toBe(0)
    expect(heldUndo.discarded).toBe(true)
    expect(heldEdit.discarded).toBe(true)
    expect(droppedMeta).toBe(1)
  })
})
