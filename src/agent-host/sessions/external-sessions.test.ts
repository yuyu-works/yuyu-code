import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { threadEntries, type AgentId, type ThreadState } from '@shared/thread'
import type { AgentManager } from '../agents'
import { Diagnostics } from '../diagnostics'
import type { SessionTarget } from '../connection'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import { ThreadDb } from '../threads/db'
import type { ThreadStore } from '../threads/store'
import type { SessionEvents } from './deps'
import { assertKeepsAgent } from './external-sessions'
import { turnRoundOf } from './stored-entries'

const tempDirs: string[] = []
const managers: SessionManager[] = []
const dbs: ThreadDb[] = []

afterEach(async () => {
  for (const mgr of managers.splice(0)) {
    mgr.shutdown()
    await mgr.flush()
  }
  for (const db of dbs.splice(0)) db.close()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('assertKeepsAgent', () => {
  it('moves no conversation of an external account to an agent of this computer', () => {
    expect(() => assertKeepsAgent({ agentId: 'claude-code~work' })).not.toThrow()
    expect(() => assertKeepsAgent({ agentId: 'external~cue-0123456789ab' })).toThrow(
      'external account',
    )
  })
})

describe('SessionManager first-read history ordering', () => {
  it('persists reordered history ahead of an already-checkpointed user entry without SQLite conflicts or false turn output', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-ext-session-'))
    tempDirs.push(dir)
    const repoDir = path.join(dir, 'repo')
    await mkdir(repoDir, { recursive: true })

    const db = ThreadDb.open(path.join(dir, 'threads.db'), () => {})
    dbs.push(db)
    const writeErrors: unknown[] = []
    const threads = {
      write: async (sessionId: string, change: Parameters<ThreadDb['write']>[1]) => {
        try {
          db.write(sessionId, change)
        } catch (error) {
          writeErrors.push(error)
          throw error
        }
      },
      load: async (sessionId: string) => db.load(sessionId),
      blob: async (sessionId: string, hash: string) => db.blob(sessionId, hash),
      close: async () => {},
    } as unknown as ThreadStore

    let releaseRead!: () => void
    const readPaused = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    let releaseSend!: () => void
    const sendPaused = new Promise<void>((resolve) => {
      releaseSend = resolve
    })
    let sendStarted!: () => void
    const firstSendStarted = new Promise<void>((resolve) => {
      sendStarted = resolve
    })
    // Model the first history read as the same atomic patch batch a connection supplies.
    // No external account or service is needed to exercise the SQLite ordering invariant.
    const agentId: AgentId = 'fake-agent'
    let target: SessionTarget
    const init = {
      capabilities: { prompt: { image: true, audio: false, embeddedContext: false } },
    }
    const connection = {
      isClosed: false,
      closed: new Promise<void>(() => {}),
      register: (_id: string, next: SessionTarget) => {
        target = next
      },
      unregister: () => {},
      newSession: async () => ({ sessionId: 'test-history', config: [] }),
      closeSession: async () => {},
      cancel: async () => {},
      prompt: async () => {
        await readPaused
        const [fresh] = threadEntries(target.context().thread)
        if (!fresh) throw new Error('Missing local message')
        const old = {
          kind: 'user',
          id: 'h1',
          content: [{ type: 'text', text: 'Old user' }],
        } as const
        const reply = (id: string, markdown: string) => ({
          kind: 'agent' as const,
          id,
          markdown,
          attachments: [],
          streaming: false,
        })
        target.apply({
          patches: [
            { op: 'thread.truncate', id: fresh.id },
            { op: 'entry.add', entry: { ...old, content: [...old.content] } },
            { op: 'entry.add', entry: reply('h2', 'Old assistant') },
            { op: 'entry.add', entry: fresh },
          ],
          effects: [],
        })
        sendStarted()
        await sendPaused
        target.apply({
          patches: [{ op: 'entry.add', entry: reply('m-reply', 'Answer to Fresh question') }],
          effects: [],
        })
        return { stopReason: 'end_turn', tokens: null, models: [] }
      },
    }

    const diagnostics = new Diagnostics()
    const runtime = { init, connection }
    const agents = {
      has: (id: AgentId) => id === agentId,
      name: () => 'Local test agent',
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities: { steering: false }, signIn: 'signed-in', limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      authRequired: () => {},
      signedIn: () => {},
    } as unknown as AgentManager

    const events = new Proxy({}, { get: () => () => {} }) as SessionEvents
    const projects = {
      list: () => [repoDir],
      find: () => null,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects
    const scratch = {
      contains: () => false,
      create: async () => dir,
    } as unknown as ScratchFolders

    const sessions = new SessionManager({
      agents,
      projects,
      scratch,
      file: sessionsFile(dir, () => {}),
      returned: returnedFile(dir, () => {}),
      portOpen: () => true,
      threads,
      reportsDir: path.join(dir, 'reports'),
      diagnostics,
      git: () => null,
      events,
      settings: () => ({ startModes: {} }) as never,
      platform: process.platform,
    })
    managers.push(sessions)
    await sessions.load()

    await expect(
      sessions.create({ agentId: 'external~muse-0123456789ab', projectPath: repoDir }),
    ).rejects.toMatchObject({ code: 'invalid_params' })
    const summary = await sessions.create({ agentId, projectPath: repoDir })

    // Send a message with an inline image before the first history read completes.
    const sendPromise = sessions.prompt(summary.id, [
      { type: 'text', text: 'Fresh question' },
      {
        type: 'ref',
        ref: { kind: 'image', mimeType: 'image/png', data: Buffer.from('img').toString('base64') },
      },
    ])

    const internals = sessions as unknown as {
      live: Map<
        string,
        {
          thread: ThreadState
          turn: { entryId: string | null; hadOutput: boolean } | null
          unread: boolean
        }
      >
      flushed(live: unknown): Promise<void>
    }
    const live = internals.live.get(summary.id)!
    // Wait until prompt() adds the user entry, then force a SQLite checkpoint at pos 0.
    await expect.poll(() => live.thread.order.length).toBe(1)
    await internals.flushed(live)
    expect(db.load(summary.id)?.entries.map(({ entry }) => entry.kind)).toEqual(['user'])

    // Release the first history read while send() is still paused so we inspect mid-turn state.
    releaseRead()
    await firstSendStarted

    const midEntries = threadEntries(live.thread)
    expect(midEntries.map((entry) => entry.kind)).toEqual(['user', 'agent', 'user'])
    expect(midEntries[2]!.id).toBe(live.turn!.entryId)
    expect(midEntries[2]!.kind === 'user' ? midEntries[2]!.content : []).toHaveLength(2)
    // Prepending historical agent entries must not mark the active turn as having output.
    expect(live.turn!.hadOutput).toBe(false)
    expect(turnRoundOf(live.thread, live.turn!.entryId!)).toBe(2)
    expect(live.unread).toBe(false)

    // Checkpoint after truncate + prepend + re-add must succeed without a position conflict.
    await internals.flushed(live)
    expect(writeErrors).toEqual([])
    const storedMid = db.load(summary.id)
    expect(storedMid?.entries.map(({ entry }) => entry.id)).toEqual(
      midEntries.map((entry) => entry.id),
    )

    // Finish the send and verify the reply lands below the user message and persists cleanly.
    releaseSend()
    await sendPromise
    await expect.poll(() => live.turn).toBeNull()
    await internals.flushed(live)
    expect(writeErrors).toEqual([])

    const finalStored = db.load(summary.id)
    const texts = (finalStored?.entries ?? []).flatMap(({ entry }) => {
      if (entry.kind === 'user') {
        return [`user:${entry.content.find((c) => c.type === 'text')?.text ?? ''}`]
      }
      if (entry.kind === 'agent') return [`agent:${entry.markdown}`]
      return []
    })
    expect(texts).toEqual([
      'user:Old user',
      'agent:Old assistant',
      'user:Fresh question',
      'agent:Answer to Fresh question',
    ])
  })
})
