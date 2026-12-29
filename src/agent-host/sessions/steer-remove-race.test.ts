import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentId, ConfigOption, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentConnection, PromptBlock, PromptResult, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from './deps'
import { returnedFile, sessionsFile } from '../storage'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function blocksText(blocks: readonly PromptBlock[]): string {
  return blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
}

const tempDirs: string[] = []
const managers: SessionManager[] = []

afterEach(async () => {
  for (const mgr of managers.splice(0)) {
    mgr.shutdown()
    await mgr.flush()
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createRaceHarness(options?: {
  deferSteer?: boolean
  steering?: boolean
  bot?: boolean
}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-steer-remove-race-'))
  tempDirs.push(dir)
  const repoDir = path.join(dir, 'repo')
  await mkdir(repoDir, { recursive: true })

  let seq = 0
  const targets = new Map<string, SessionTarget>()
  const prompts: { acpSessionId: string; text: string; done: Deferred<PromptResult> }[] = []
  const steers: {
    acpSessionId: string
    text: string
    done?: Deferred<'injected' | 'promptRequired'>
  }[] = []
  const cancels: string[] = []
  const releasedAttachments: string[][] = []
  const bytesGates = new Map<string, Deferred<Buffer>>()

  const makeConfig = (): ConfigOption[] => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: 'default',
      choices: [{ value: 'default', name: 'Default' }],
    },
  ]

  const connection: Partial<AgentConnection> = {
    isClosed: false,
    newSession: async () => ({ sessionId: `acp-${++seq}`, config: makeConfig() }),
    resumeSession: async (acpSessionId) => ({ sessionId: acpSessionId, config: makeConfig() }),
    setConfigOption: async () => makeConfig(),
    prompt: async (acpSessionId, blocks: readonly PromptBlock[]) => {
      const done = deferred<PromptResult>()
      prompts.push({ acpSessionId, text: blocksText(blocks), done })
      return done.promise
    },
    steer: async (acpSessionId, blocks: readonly PromptBlock[]) => {
      if (options?.deferSteer) {
        const done = deferred<'injected' | 'promptRequired'>()
        steers.push({ acpSessionId, text: blocksText(blocks), done })
        return done.promise
      }
      steers.push({ acpSessionId, text: blocksText(blocks) })
      return 'injected' as const
    },
    cancel: async (acpSessionId) => {
      cancels.push(acpSessionId)
    },
    register: (acpId, target) => {
      targets.set(acpId, target)
    },
    unregister: (acpId) => {
      targets.delete(acpId)
    },
    reopen: () => {},
    closeSession: async () => {},
  }

  const runtime = {
    init: {
      capabilities: {
        steering: options?.steering ?? true,
        resumeSession: true,
        closeSession: true,
        prompt: { image: false, audio: false, embeddedContext: false },
      },
    },
    connection,
  }

  const attachmentRecord = (id: string) => ({
    id,
    name: `${id}.txt`,
    mimeType: 'text/plain',
    size: 12,
    type: 'text' as const,
    hash: `hash-${id}`,
    uri: null,
    sent: null,
    thumb: null,
    blob: null,
  })

  const file = sessionsFile(dir, () => {})
  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: (id: AgentId) => id === 'pi',
      name: () => 'Pi',
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({
        capabilities: {
          steering: options?.steering ?? true,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
        signIn: 'signed-in',
      }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      authRequired: () => {},
      signedIn: () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      find: () => null,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false, create: async () => dir } as unknown as ScratchFolders,
    attachments: {
      sent: {
        use: () => {},
        sessionsRemoved: async () => {},
        sessionsLeft: () => {},
        keepSession: () => {},
        keepHashes: () => {},
        keepAllUntilSweep: () => {},
        trackKeep: () => {},
      },
      get: (id: string) => attachmentRecord(id),
      view: (id: string) => attachmentRecord(id),
      bytes: async (record: { id: string }) => {
        const gate = bytesGates.get(record.id)
        if (gate) return gate.promise
        return Buffer.from('attached text', 'utf8')
      },
      release: async (ids: readonly string[]) => {
        releasedAttachments.push([...ids])
      },
    } as never,
    file,
    returned: returnedFile(dir, () => {}),
    portOpen: () => true,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({}, { get: () => () => {} }) as SessionEvents,
    settings: () => ({ startModes: {} }) as never,
  })
  managers.push(sessions)
  await sessions.load()

  const created = await sessions.create(
    {
      agentId: 'pi',
      projectPath: repoDir,
      bot: options?.bot ? { botId: 'bot-1', role: 'main' } : undefined,
      prompt: [{ type: 'text', text: 'Opening turn' }],
    },
    'win-1',
  )
  await vi.waitFor(() => expect(prompts).toHaveLength(1))

  return {
    sessions,
    sessionId: created.id,
    prompts,
    steers,
    cancels,
    releasedAttachments,
    async enqueue(text: string) {
      const result = await sessions.queue(created.id, [{ type: 'text', text }], 'win-1')
      return result.itemId!
    },
    async holdMove(itemId: string, beforeItemId: string | null) {
      const write = deferred<boolean>()
      const flush = vi.spyOn(file, 'flushWritten').mockReturnValueOnce(write.promise)
      const move = sessions.moveQueued(created.id, itemId, beforeItemId)
      await vi.waitFor(() => expect(flush).toHaveBeenCalled())
      return { move, write }
    },
    async finishBeforeWrite(stopReason: StopReason) {
      prompts[0]!.done.resolve({ stopReason, tokens: null, models: [] })
      await vi.waitFor(async () => {
        expect((await sessions.snapshot(created.id)).session.status).toBe('ready')
      })
      expect(prompts).toHaveLength(1)
    },
    async dispatched() {
      await vi.waitFor(() => expect(prompts).toHaveLength(2))
      const { queue } = (await sessions.snapshot(created.id)).session
      return { sent: prompts[1]!.text, remaining: queue.map((item) => item.id) }
    },
    async savedOrder() {
      await sessions.flush()
      const saved = await sessionsFile(dir, () => {}).load()
      return saved.sessions.find((s) => s.id === created.id)?.queue?.map((item) => item.id)
    },
    async drain(count: number) {
      for (let i = 1; i <= count; i++) {
        await vi.waitFor(() => expect(prompts).toHaveLength(i + 1))
        prompts[i]!.done.resolve({ stopReason: 'end_turn', tokens: null, models: [] })
      }
      await vi.waitFor(async () => {
        const { session } = await sessions.snapshot(created.id)
        expect(session.status).toBe('ready')
        expect(session.queue).toHaveLength(0)
      })
      return prompts.slice(1).map((prompt) => prompt.text)
    },
    pauseAttachment(id: string) {
      const gate = deferred<Buffer>()
      bytesGates.set(id, gate)
      return gate
    },
    finishOpening(stopReason: StopReason = 'end_turn') {
      prompts[0]!.done.resolve({ stopReason, tokens: null, models: [] })
    },
  }
}

describe('moveQueued during dispatch', () => {
  it.each([
    { moveA: true, heldBefore: false, cancel: false, ok: false },
    { moveA: false, heldBefore: false, cancel: false, ok: false },
    { moveA: false, heldBefore: true, cancel: false, ok: false },
    { moveA: true, heldBefore: false, cancel: true, ok: false },
    { moveA: true, heldBefore: false, cancel: false, ok: true },
  ])(
    'drains in committed order after Undo (move A: $moveA, held before: $heldBefore, cancel: $cancel, write: $ok)',
    async ({ moveA, heldBefore, cancel, ok }) => {
      const h = await createRaceHarness({ steering: false })
      const { sessions, sessionId, enqueue } = h
      const a = await enqueue('A')
      const b = await enqueue('B')
      const c = await enqueue('C')
      if (heldBefore) await sessions.unqueue(sessionId, a, true)
      const { move, write } = moveA ? await h.holdMove(a, null) : await h.holdMove(c, b)
      if (heldBefore) {
        expect(await sessions.restoreUnqueued(sessionId, a)).toEqual({ restored: true })
      } else {
        await sessions.unqueue(sessionId, a, true)
      }
      if (cancel) await h.finishBeforeWrite('cancelled')
      write.resolve(ok)
      expect(await move).toEqual({ moved: ok })
      if (!heldBefore) {
        const { session } = await sessions.snapshot(sessionId)
        expect(session.queue.map((item) => item.id)).toEqual([b, c])
        expect(await h.savedOrder()).toEqual([b, c])
        expect(await sessions.restoreUnqueued(sessionId, a)).toEqual({ restored: true })
      }
      expect(await h.savedOrder()).toEqual(ok ? [b, c, a] : [a, b, c])
      if (cancel) await sessions.resumeQueue(sessionId)
      else h.finishOpening()
      expect(await h.drain(3)).toEqual(ok ? ['B', 'C', 'A'] : ['A', 'B', 'C'])
    },
  )

  it('reconciles a different Undo slot and a new arrival on rollback', async () => {
    const h = await createRaceHarness({ steering: false })
    const { sessions, sessionId, enqueue } = h
    const a = await enqueue('A')
    const b = await enqueue('B')
    const c = await enqueue('C')
    await sessions.unqueue(sessionId, a, true)
    const { move, write } = await h.holdMove(c, b)
    expect(await sessions.restoreUnqueued(sessionId, a)).toEqual({ restored: true })
    await sessions.unqueue(sessionId, b, true)
    const d = await enqueue('D')
    write.resolve(false)
    expect(await move).toEqual({ moved: false })
    expect(await h.savedOrder()).toEqual([a, c, d])
    expect(await sessions.restoreUnqueued(sessionId, b)).toEqual({ restored: true })
    expect(await h.savedOrder()).toEqual([a, b, c, d])
    h.finishOpening()
    expect(await h.drain(4)).toEqual(['A', 'B', 'C', 'D'])
  })

  it.each([null, true, false])(
    'keeps Resume through a late cancellation (write: %s)',
    async (ok) => {
      const h = await createRaceHarness({ steering: false })
      const { sessions, sessionId, enqueue } = h
      const a = await enqueue('A')
      const b = await enqueue('B')
      const c = ok === null ? null : await enqueue('C')
      await sessions.sendNow(sessionId, a)
      const pending = c ? await h.holdMove(c, b) : null
      await sessions.unqueue(sessionId, a)
      expect((await sessions.snapshot(sessionId)).session.queuePaused).toBe(true)
      await sessions.resumeQueue(sessionId)
      expect(h.prompts).toHaveLength(1)
      if (pending && ok !== null) {
        await h.finishBeforeWrite('cancelled')
        pending.write.resolve(ok)
        expect(await pending.move).toEqual({ moved: ok })
      } else {
        h.finishOpening('cancelled')
      }
      const expected = ok === null ? ['B'] : ok ? ['C', 'B'] : ['B', 'C']
      expect(await h.drain(expected.length)).toEqual(expected)
    },
  )

  it('honors a later withdrawal after repeated Resume on the same turn', async () => {
    const h = await createRaceHarness({ steering: false })
    const { sessions, sessionId, enqueue } = h
    const a = await enqueue('A')
    const b = await enqueue('B')
    const c = await enqueue('C')
    await sessions.sendNow(sessionId, a)
    await sessions.unqueue(sessionId, a)
    await sessions.resumeQueue(sessionId)
    await sessions.resumeQueue(sessionId)
    await sessions.sendNow(sessionId, b)
    await sessions.unqueue(sessionId, b)
    h.finishOpening('cancelled')
    await vi.waitFor(async () => {
      const { session } = await sessions.snapshot(sessionId)
      expect([session.status, session.queuePaused]).toEqual(['ready', true])
    })
    expect(h.prompts).toHaveLength(1)
    expect(await h.savedOrder()).toEqual([c])
    await sessions.resumeQueue(sessionId)
    expect(await h.drain(1)).toEqual(['C'])
  })

  it.each([true, false])('protects the sendNow selection (steering: %s)', async (steering) => {
    const h = await createRaceHarness({ deferSteer: true, steering })
    const { sessions, sessionId, enqueue } = h
    const other = steering ? await enqueue('other') : null
    const selected = await enqueue('selected')
    const a = await enqueue('a')
    const b = await enqueue('b')
    const sending = sessions.sendNow(sessionId, selected)
    await vi.waitFor(() => expect(steering ? h.steers : h.cancels).toHaveLength(1))

    expect(await sessions.moveQueued(sessionId, selected, null)).toEqual({ moved: false })
    expect(await sessions.moveQueued(sessionId, b, selected)).toEqual({ moved: false })
    expect(await sessions.moveQueued(sessionId, b, a)).toEqual({ moved: true })
    if (steering) h.steers[0]!.done!.resolve('injected')
    else h.finishOpening('cancelled')
    await sending
    await vi.waitFor(() => {
      expect(steering ? h.steers[0]?.text : h.prompts[1]?.text).toBe('selected')
    })
    const { queue } = (await sessions.snapshot(sessionId)).session
    expect(queue.map((item) => item.id)).toEqual(other ? [other, b, a] : [b, a])
  })

  it.each([true, false])('reserves Send now through a deferred drain (write: %s)', async (ok) => {
    const h = await createRaceHarness({ steering: false })
    const { sessions, sessionId, enqueue } = h
    const a = await enqueue('A')
    const b = await enqueue('B')
    const c = await enqueue('C')
    await sessions.sendNow(sessionId, a)
    const { move, write } = await h.holdMove(c, b)
    const second = sessions.moveQueued(sessionId, a, null)
    // Let the second move reach the write barrier before turn cleanup schedules the drain.
    await new Promise<void>((resolve) => setImmediate(resolve))
    await h.finishBeforeWrite('cancelled')
    write.resolve(ok)
    expect(await move).toEqual({ moved: ok })
    const result = await second
    expect({ ...result, ...(await h.dispatched()) }).toEqual({
      moved: false,
      sent: 'A',
      remaining: ok ? [c, b] : [b, c],
    })
  })

  // yuyu: The selected prompt waits for any other steer already on the wire.
  it('keeps Bot work pending until a concurrent steer lets Send now drain', async () => {
    const h = await createRaceHarness({ deferSteer: true, bot: true })
    const { sessions, sessionId, enqueue } = h
    const a = await enqueue('A')
    const b = await enqueue('B')
    const first = sessions.sendNow(sessionId, a)
    await vi.waitFor(() => expect(h.steers).toHaveLength(1))
    const second = sessions.sendNow(sessionId, b)
    await vi.waitFor(() => expect(h.steers).toHaveLength(2))
    h.steers[0]!.done!.resolve('promptRequired')
    await first
    await h.finishBeforeWrite('cancelled')
    const pending = sessions.summary(sessionId).workPending
    h.steers[1]!.done!.resolve('injected')
    await second
    expect(await h.dispatched()).toEqual({ sent: 'A', remaining: [] })
    expect(pending).toBe(true)
    await h.drain(1)
    expect(sessions.summary(sessionId).workPending).toBeUndefined()
  })

  // yuyu: A queue reorder can still be writing when the old turn ends.
  it.each([true, false])(
    'keeps Bot work pending while Send now waits for a queue move (write: %s)',
    async (ok) => {
      const h = await createRaceHarness({ deferSteer: true, bot: true })
      const { sessions, sessionId, enqueue } = h
      const b = await enqueue('B')
      const a = await enqueue('A')
      const c = await enqueue('C')
      const sending = sessions.sendNow(sessionId, a)
      await vi.waitFor(() => expect(h.steers).toHaveLength(1))
      h.steers[0]!.done!.resolve('promptRequired')
      await sending
      const { move, write } = await h.holdMove(c, b)
      await h.finishBeforeWrite('cancelled')
      const pending = sessions.summary(sessionId).workPending
      write.resolve(ok)
      expect(await move).toEqual({ moved: ok })
      expect(pending).toBe(true)
      expect(await h.dispatched()).toEqual({ sent: 'A', remaining: ok ? [c, b] : [b, c] })
      await h.drain(3)
      expect(sessions.summary(sessionId).workPending).toBeUndefined()
    },
  )

  describe.each(['end_turn', 'cancelled'] as const)('withdraw Send now (%s)', (stopReason) => {
    it('waits for Resume without any reorder request', async () => {
      const h = await createRaceHarness({ steering: false })
      const { sessions, sessionId, enqueue } = h
      const a = await enqueue('A')
      const b = await enqueue('B')
      await sessions.sendNow(sessionId, a)
      await sessions.unqueue(sessionId, a)
      h.finishOpening(stopReason)
      await vi.waitFor(async () => {
        const { session } = await sessions.snapshot(sessionId)
        expect([session.status, session.queuePaused]).toEqual(['ready', true])
      })
      expect(h.prompts).toHaveLength(1)
      expect((await sessions.snapshot(sessionId)).session.queue.map((item) => item.id)).toEqual([b])

      await sessions.resumeQueue(sessionId)
      expect(await h.dispatched()).toEqual({ sent: 'B', remaining: [] })
      expect((await sessions.snapshot(sessionId)).session.queuePaused).toBe(false)
    })

    it.each([
      { when: 'before', ok: true },
      { when: 'before', ok: false },
      { when: 'after', ok: true },
      { when: 'after', ok: false },
    ])('waits for Resume when withdrawn $when turn cleanup (write: $ok)', async ({ when, ok }) => {
      const h = await createRaceHarness({ steering: false })
      const { sessions, sessionId, enqueue } = h
      const a = await enqueue('A')
      const b = await enqueue('B')
      const c = await enqueue('C')
      await sessions.sendNow(sessionId, a)
      const { move, write } = await h.holdMove(c, b)
      if (when === 'before') await sessions.unqueue(sessionId, a)
      await h.finishBeforeWrite(stopReason)
      if (when === 'after') await sessions.unqueue(sessionId, a)
      write.resolve(ok)
      expect(await move).toEqual({ moved: ok })
      const { session } = await sessions.snapshot(sessionId)
      expect(session.queuePaused).toBe(true)
      expect(session.queue.map((item) => item.id)).toEqual(ok ? [c, b] : [b, c])
      expect(h.prompts).toHaveLength(1)

      await sessions.resumeQueue(sessionId)
      expect(await h.dispatched()).toEqual({ sent: ok ? 'C' : 'B', remaining: ok ? [b] : [c] })
      expect((await sessions.snapshot(sessionId)).session.queuePaused).toBe(false)
    })
  })

  it('honors Resume after withdrawal while a move is still being written', async () => {
    const h = await createRaceHarness({ steering: false })
    const { sessions, sessionId, enqueue } = h
    const a = await enqueue('A')
    const b = await enqueue('B')
    const c = await enqueue('C')
    await sessions.sendNow(sessionId, a)
    const { move, write } = await h.holdMove(c, b)
    await h.finishBeforeWrite('end_turn')
    await sessions.unqueue(sessionId, a)
    await sessions.resumeQueue(sessionId)
    expect(h.prompts).toHaveLength(1)
    write.resolve(true)
    expect(await move).toEqual({ moved: true })
    expect((await sessions.snapshot(sessionId)).session.queuePaused).toBe(false)
    expect(await h.dispatched()).toEqual({ sent: 'C', remaining: [b] })
  })

  it('rolls back after both neighbors of the moved prompt were withdrawn', async () => {
    const h = await createRaceHarness({ steering: false })
    const { sessions, sessionId, enqueue } = h
    const a = await enqueue('A')
    const b = await enqueue('B')
    const c = await enqueue('C')
    const d = await enqueue('D')
    const { move, write } = await h.holdMove(b, null)
    await sessions.unqueue(sessionId, a)
    await sessions.unqueue(sessionId, c)
    await h.finishBeforeWrite('end_turn')
    write.resolve(false)
    expect(await move).toEqual({ moved: false })
    expect(await h.dispatched()).toEqual({ sent: 'B', remaining: [d] })
  })

  it('rolls back after withdrawing and restoring the moved prompt', async () => {
    const h = await createRaceHarness({ steering: false })
    const { sessions, sessionId, enqueue } = h
    const a = await enqueue('A')
    const b = await enqueue('B')
    const c = await enqueue('C')
    const d = await enqueue('D')
    const { move, write } = await h.holdMove(a, null)
    await sessions.unqueue(sessionId, a, true)
    expect(await sessions.restoreUnqueued(sessionId, a)).toEqual({ restored: true })
    await h.finishBeforeWrite('end_turn')
    write.resolve(false)
    expect(await move).toEqual({ moved: false })
    expect(await h.dispatched()).toEqual({ sent: 'A', remaining: [b, c, d] })
  })
})

describe('SessionManager queued steer vs removal commit point (#5963)', () => {
  it('aborts steering when the queued item is removed with holdForUndo while attachments are resolving', async () => {
    const h = await createRaceHarness()
    const gate = h.pauseAttachment('att-1')

    const queued = await h.sessions.queue(
      h.sessionId,
      [
        { type: 'text', text: 'withdraw me' },
        {
          type: 'ref',
          ref: {
            kind: 'attachment',
            attachment: {
              id: 'att-1',
              name: 'att-1.txt',
              mimeType: 'text/plain',
              size: 12,
              type: 'text',
              uri: null,
              sent: null,
              thumb: null,
              blob: null,
            },
          },
        },
      ],
      'win-1',
    )
    expect(queued.itemId).not.toBeNull()

    // Start Send now; preparation suspends on attachment bytes resolution.
    const sending = h.sessions.sendNow(h.sessionId, queued.itemId!)
    await Promise.resolve()

    // Remove the queued item with hold-for-undo before preparation completes.
    await h.sessions.unqueue(h.sessionId, queued.itemId!, true)
    expect((await h.sessions.snapshot(h.sessionId)).session.queue).toHaveLength(0)

    // Let attachment resolution finish: the withdrawn prompt must never reach the agent or cancel the turn.
    gate.resolve(Buffer.from('attachment payload', 'utf8'))
    await sending

    expect(h.steers).toHaveLength(0)
    expect(h.cancels).toHaveLength(0)
    expect(h.releasedAttachments).toHaveLength(0)
  })

  it('does not steer or cancel an item removed and restored while an earlier steer preparation was suspended', async () => {
    const h = await createRaceHarness()
    const gate = h.pauseAttachment('att-restore')

    const queued = await h.sessions.queue(
      h.sessionId,
      [
        { type: 'text', text: 'removed then undone' },
        {
          type: 'ref',
          ref: {
            kind: 'attachment',
            attachment: {
              id: 'att-restore',
              name: 'att-restore.txt',
              mimeType: 'text/plain',
              size: 12,
              type: 'text',
              uri: null,
              sent: null,
              thumb: null,
              blob: null,
            },
          },
        },
      ],
      'win-1',
    )

    const sending = h.sessions.sendNow(h.sessionId, queued.itemId!)
    await Promise.resolve()

    await h.sessions.unqueue(h.sessionId, queued.itemId!, true)
    const restored = await h.sessions.restoreUnqueued(h.sessionId, queued.itemId!)
    expect(restored.restored).toBe(true)

    // Resolving the stale pre-removal steer must not steer or interrupt the turn.
    gate.resolve(Buffer.from('payload', 'utf8'))
    await sending

    expect(h.steers).toHaveLength(0)
    expect(h.cancels).toHaveLength(0)
    expect((await h.sessions.snapshot(h.sessionId)).session.queue).toHaveLength(1)
  })

  it('rejects unqueue once steering has crossed the delivery commit point and deduplicates concurrent steers', async () => {
    const h = await createRaceHarness({ deferSteer: true })
    const queued = await h.sessions.queue(
      h.sessionId,
      [{ type: 'text', text: 'already committed' }],
      'win-1',
    )

    const first = h.sessions.steer(h.sessionId, queued.itemId!)
    const duplicate = h.sessions.steer(h.sessionId, queued.itemId!)
    await vi.waitFor(() => expect(h.steers).toHaveLength(1))

    // Once connection.steer is in flight, unqueue must reject rather than reporting removal success.
    await expect(h.sessions.unqueue(h.sessionId, queued.itemId!, true)).rejects.toMatchObject({
      code: 'not_found',
    })

    h.steers[0]!.done!.resolve('injected')
    await Promise.all([first, duplicate])

    expect(h.steers).toHaveLength(1)
    expect((await h.sessions.snapshot(h.sessionId)).session.queue).toHaveLength(0)
  })
})
