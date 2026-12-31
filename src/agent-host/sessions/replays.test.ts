// What a replay that fails, or is stopped, leaves of a session and of the subagents it had: the
// real session manager against a scripted connection.

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyPatches,
  threadEntries,
  threadFromSnapshot,
  type AgentId,
  type ConfigOption,
  type Patch,
  type PatchBatch,
  type ThreadEntry,
  type ToolEntry,
} from '@shared/thread'
import { planPendingBatches } from '@shared/thread-sync'
import { mapSessionUpdate } from '../acp/mapper'
import type { AgentManager } from '../agents'
import { RpcReplyTooLarge } from '../codex/rpc'
import { readThreadHistory } from '../codex/thread-history'
import type { AgentConnection, PermissionAnswer, SessionSetup, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import type { MapperEffect } from '../session-updates'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import type { StoredThread, ThreadWrite } from '../threads/model'
import type { ThreadStore } from '../threads/store'
import type { SessionEvents } from './deps'

const ROOT = 'root'
const CHILD = 'child'
const PORT = 'window-1'
const POLL = { timeout: 2_000, interval: 10 }

let dir = ''
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-replays-'))
})

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    manager.shutdown()
    await manager.flush()
  }
  await rm(dir, { recursive: true, force: true })
})

const user = (id: string, text: string): ThreadEntry => ({
  kind: 'user',
  id,
  content: [{ type: 'text', text }],
})
const reply = (id: string, markdown: string, streaming = false): ThreadEntry => ({
  kind: 'agent',
  id,
  markdown,
  attachments: [],
  streaming,
})
const tool = (id: string, status: ToolEntry['status']): ToolEntry => ({
  kind: 'tool',
  id,
  title: `Run ${id}`,
  toolKind: 'execute',
  status,
  content: [],
  locations: [],
  permission: null,
  permissionResult: null,
})
const adds = (...entries: ThreadEntry[]): Patch[] =>
  entries.map((entry) => ({ op: 'entry.add', entry }))
const subagent = (
  sessionId: string,
  changes: Partial<Extract<MapperEffect, { kind: 'subagent' }>> = {},
): MapperEffect => ({ kind: 'subagent', sessionId, ...changes })
const idle = { kind: 'idle', stopReason: 'end_turn', error: null, tokens: null } as const

function memoryStore() {
  const stored = new Map<string, StoredThread>()
  const page = async (id: string, before: number | null, from: number | null) => {
    const thread = stored.get(id)
    if (!thread) return null
    return {
      head: thread.head,
      session: thread.session,
      entries: thread.entries.slice(from ?? 0, before ?? undefined).map((item) => item.entry),
      from: from ?? 0,
      older: from || null,
      plan: null,
    }
  }
  const store = {
    load: async (id: string) => stored.get(id) ?? null,
    page,
    tail: (id: string, from: number) => page(id, null, from),
    pageWindow: async (id: string, before: number, { from }: { from: number }) => {
      const window = await page(id, before, from)
      return window && { ...window, newer: null }
    },
    entry: async (id: string, entryId: string) => {
      const thread = stored.get(id)
      const item = thread?.entries.find(({ entry }) => entry.id === entryId)
      return thread && item ? { head: thread.head, entry: item.entry } : null
    },
    write: async (id: string, change: ThreadWrite) => {
      const existing = stored.get(id)
      const byPos = new Map<number, StoredThread['entries'][number]>()
      if (existing && !change.replace)
        for (const item of existing.entries) byPos.set(item.pos, item)
      for (const item of change.entries) byPos.set(item.pos, item)
      stored.set(id, {
        head: change.head,
        session: (change.session ?? existing?.session)!,
        entries: [...byPos.values()].sort((a, b) => a.pos - b.pos),
        setAside: change.setAside ?? existing?.setAside ?? [],
      })
    },
    remove: async (ids: readonly string[]) => {
      for (const id of ids) stored.delete(id)
    },
    origins: async () => [],
    putOrigin: async () => {},
  } as unknown as ThreadStore
  return { store, stored }
}

async function setup(agentId: AgentId = 'pi') {
  const targets = new Map<string, SessionTarget>()
  const target = (id: string): SessionTarget => {
    const found = targets.get(id)
    if (!found) throw new Error(`${id} is not registered`)
    return found
  }
  const apply = (id: string, patches: Patch[], effects: MapperEffect[] = []): void =>
    target(id).apply({ patches, effects })

  /** What the next load does; the history unless a test says otherwise. */
  const history = async (): Promise<SessionSetup> => {
    apply(ROOT, adds(user('u1', 'Question'), reply('m1', 'Answer')))
    return { config: [] }
  }
  const script = {
    load: history as (signal?: AbortSignal) => Promise<SessionSetup>,
    branch: (async () => {}) as () => Promise<void>,
  }
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    close: () => {},
    reopen: () => {},
    register: (id: string, registered: SessionTarget) => void targets.set(id, registered),
    unregister: (id: string, registered?: SessionTarget) => {
      if (!registered || targets.get(id) === registered) targets.delete(id)
    },
    loadSession: (_id: string, _cwd: string, options?: { signal?: AbortSignal }) =>
      script.load(options?.signal),
    closeSession: async () => {},
    listSessions: async () => ({
      sessions: [{ sessionId: ROOT, cwd: dir, title: null, updatedAt: null }],
      nextCursor: null,
    }),
    cancel: async () => {},
    collect: async () => [],
    prompt: async () => ({ stopReason: 'end_turn', tokens: null, models: [] }),
    switchBranch: async (
      _id: string,
      _cwd: string,
      branchId: string,
      _options: unknown,
      beforeReplay: () => void,
    ) => {
      beforeReplay()
      await script.branch()
      return {
        setup: { config: [] },
        branches: { activeLeafId: branchId, branchCount: 2, hasBranches: true, nodes: [] },
      }
    },
  } as unknown as AgentConnection
  const capabilities = {
    loadSession: true,
    resumeSession: false,
    closeSession: true,
    listSessions: true,
    branches: true,
    ownTitles: null,
    prompt: { image: false, audio: false, embeddedContext: false },
  }
  const runtime = { agentId, connection, init: { capabilities } }
  const agents = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'Agent',
    status: () => ({ id: agentId, state: 'ready', capabilities, limits: [] }),
    runtime: () => runtime,
    ensureReady: async () => runtime,
    runningConfig: () => null,
    environmentConfig: () => dir,
    signedIn: () => {},
    authRequired: () => {},
    sessionsChanged: () => {},
    whileOpening: <T>(_id: AgentId, opening: Promise<T>) => opening,
    restoreConfig: (_id: AgentId, config: ConfigOption[]) => config,
    hasContext: () => false,
    refreshLimits: async () => {},
    onExit: () => () => {},
    onSignedIn: () => () => {},
    onAccountChanged: () => () => {},
  } as unknown as AgentManager
  const notices: string[] = []
  const removed: string[] = []
  const watched: (PatchBatch & { ports: readonly string[] })[] = []
  const events = new Proxy(
    {
      attention: (...args: Parameters<SessionEvents['attention']>) => {
        if (args[4]) notices.push(args[4].id)
      },
      removed: (id: string) => removed.push(id),
      patches: (batch: PatchBatch, ports: readonly string[]) => watched.push({ ...batch, ports }),
    } as Record<string, unknown>,
    { get: (of, key) => of[key as string] ?? (() => {}) },
  ) as unknown as SessionEvents
  const threads = memoryStore()
  const outsideTail = { uuid: 'tail-1' }
  const sessions = new SessionManager({
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    agents,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: {
      contains: () => false,
      create: async () => dir,
      removeIfEmpty: async () => {},
    } as unknown as ScratchFolders,
    diagnostics: new Diagnostics(),
    git: () => null,
    events,
    platform: 'darwin',
    reportsDir: path.join(dir, 'reports'),
    settings: () =>
      ({
        startModes: {},
        sessionTitles: false,
        promptSuggestions: false,
        startedSessions: { working: 5, reports: 10, unarchived: null },
      }) as ReturnType<ConstructorParameters<typeof SessionManager>[0]['settings']>,
    portOpen: () => true,
    threads: threads.store,
    outside: {
      lastRequest: async () => null,
      holder: async () => null,
      tail: async () => ({ uuid: outsideTail.uuid, outside: true, updatedAt: 1 }),
    },
  } as ConstructorParameters<typeof SessionManager>[0])
  managers.push(sessions)
  await sessions.load()
  const { id: root } = await sessions.importSession({
    agentId,
    projectPath: dir,
    acpSessionId: ROOT,
  })
  await sessions.open(root)

  const idOf = (acpSessionId: string): string | null =>
    target(ROOT).context().sessionIdFor(acpSessionId)
  /** A subagent at work with a thread of its own, which a window looks at. */
  const startChild = (): string => {
    apply(ROOT, [], [subagent(CHILD, { title: 'Helper', state: { kind: 'running' } })])
    apply(CHILD, adds(user('c:u', 'Look it up'), tool('t1', 'pending'), reply('c:m', 'Work', true)))
    const id = idOf(CHILD)!
    sessions.watch(id, PORT)
    return id
  }
  const ask = (toolEntryId: string): { answer: PermissionAnswer | null } => {
    const asked: { answer: PermissionAnswer | null } = { answer: null }
    void target(CHILD)
      .requestPermission(
        {
          toolCallId: toolEntryId,
          toolEntryId,
          output: { patches: [], effects: [] },
          options: [
            { id: 'yes', name: 'Allow', kind: 'allow_once' },
            { id: 'no', name: 'Deny', kind: 'reject_once' },
          ],
        },
        new AbortController().signal,
      )
      .then((answer) => (asked.answer = answer))
    return asked
  }
  return {
    sessions,
    root,
    script,
    history,
    targets,
    target,
    apply,
    idOf,
    startChild,
    ask,
    notices,
    removed,
    watched,
    stored: threads.stored,
    outsideTail,
    exit: () => agents.hooks!.agentExited(agentId, null as never),
    /** A thread as clients have it, without the counters every read moves on. */
    view: async (id: string) => {
      const { session, entries } = await sessions.open(id)
      return { session, entries }
    },
    ids: async (id: string) => (await sessions.open(id)).entries.map((entry) => entry.id),
  }
}

describe.each(['pi', 'antigravity'] as const)('a branch switch of %s that fails', (agentId) => {
  it('leaves the subagent someone looks at as it was', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    const asked = h.ask('t1')
    const registered = h.target(CHILD)
    const root = await h.view(h.root)
    const before = await h.view(child)
    expect(before.session.status).toBe('awaiting_permission')

    h.script.branch = async () => {
      h.apply(ROOT, adds(user('u1', 'Question')))
      h.apply(ROOT, [], [subagent(CHILD, { title: 'Other', description: 'Other', state: idle })])
      h.apply(ROOT, [], [subagent('fresh', { title: 'Fresh', state: { kind: 'running' } })])
      throw new Error('no such branch')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('no such branch')

    expect(await h.view(child)).toEqual(before)
    expect((await h.view(h.root)).entries).toEqual(root.entries)
    expect(h.target(CHILD)).toBe(registered)
    expect(h.target(CHILD).context().replaying).toBe(false)
    expect(h.targets.has('fresh')).toBe(false)
    expect(h.idOf('fresh')).toBeNull()
    expect(h.removed).not.toContain(child)
    expect(h.removed).toHaveLength(1)

    // The window still gets what comes next, and the request can still be answered.
    h.watched.length = 0
    h.apply(CHILD, [{ op: 'entry.appendText', id: 'c:m', text: 'ing' }])
    expect(asked.answer).toBeNull()
    const [request] = h.sessions.pendingRequests(child)
    await h.sessions.respond(child, request!.id, { optionId: 'yes' })
    await expect.poll(() => asked.answer, POLL).toEqual({ optionId: 'yes' })
    await expect
      .poll(() => h.watched.some((b) => b.sessionId === child && b.ports.includes(PORT)))
      .toBe(true)
    const after = await h.view(child)
    expect(after.session.status).toBe('running')
    expect(after.entries.at(-1)).toMatchObject({ id: 'c:m', markdown: 'Working' })
  })

  it('keeps what really came meanwhile, once', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    h.script.branch = async () => {
      h.apply(CHILD, adds(tool('t2', 'pending')))
      h.ask('t2')
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    const { session, entries } = await h.view(child)
    expect(entries.map((entry) => entry.id)).toEqual(['c:u', 't1', 'c:m', 't2'])
    expect(entries.at(-1)).toMatchObject({ permission: { options: [{ id: 'yes' }, { id: 'no' }] } })
    expect(session.status).toBe('awaiting_permission')
    expect(h.sessions.pendingRequests(child)).toHaveLength(1)
  })

  it('accepts an answer while history shows the tool without its request', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    const asked = h.ask('t1')
    const [request] = h.sessions.pendingRequests(child)
    h.script.branch = async () => {
      h.apply(CHILD, adds(tool('t1', 'pending')))
      await h.sessions.respond(child, request!.id, { optionId: 'yes' })
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    await expect.poll(() => asked.answer, POLL).toEqual({ optionId: 'yes' })
  })

  it('notifies for a new request before history restores the tool', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    h.script.branch = async () => {
      h.ask('t1')
      const [request] = h.sessions.pendingRequests(child)
      expect(h.notices).toEqual([request!.id])
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    expect(h.notices).toHaveLength(1)
  })

  it('rejects an answer during replay if the same request shows a changed command', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    h.script.branch = async () => {
      h.apply(CHILD, adds({ ...tool('t2', 'pending'), rawInput: 'pwd' }))
      const asked = h.ask('t2')
      const [request] = h.sessions.pendingRequests(child)
      h.apply(CHILD, [{ op: 'entry.update', id: 't2', changes: { rawInput: 'ls' } }])
      expect(h.sessions.pendingRequests(child)).toMatchObject([{ id: request!.id }])
      // A second tap on the old notification must not bypass the first refusal.
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(() => h.sessions.respond(child, request!.id, { optionId: 'yes' })).toThrow()
      }
      expect(asked.answer).toBeNull()
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
  })

  it('accepts only the replacement request after replay reconciles a changed command', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    h.script.branch = async () => {
      h.apply(CHILD, adds({ ...tool('t2', 'pending'), rawInput: 'pwd' }))
      h.ask('t2')
      h.apply(CHILD, [{ op: 'entry.update', id: 't2', changes: { rawInput: 'ls' } }])
      expect(h.notices).toHaveLength(1)
      expect(() => h.sessions.respond(child, h.notices[0]!, { optionId: 'yes' })).toThrow()
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    expect(h.notices).toHaveLength(2)
    const [old, current] = h.notices
    expect(current).not.toBe(old)
    expect(() => h.sessions.respond(child, old!, { optionId: 'yes' })).toThrow()
    await h.sessions.respond(child, current!, { optionId: 'yes' })
    expect(h.sessions.pendingRequests(child)).toEqual([])
  })

  it('shows a request answered meanwhile as answered', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    const asked = h.ask('t1')
    const [request] = h.sessions.pendingRequests(child)
    h.script.branch = async () => {
      await h.sessions.respond(child, request!.id, { optionId: 'no' })
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    await expect.poll(() => asked.answer, POLL).toEqual({ optionId: 'no' })
    const { session, entries } = await h.view(child)
    expect(entries.find((entry) => entry.id === 't1')).toMatchObject({
      permission: null,
      permissionResult: { optionId: 'no', kind: 'reject_once' },
    })
    expect(session.status).toBe('running')
  })

  it('ends the subagent with its agent when that exits meanwhile', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    const asked = h.ask('t1')
    h.script.branch = async () => {
      h.exit()
      throw new Error('gone')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('gone')
    await expect.poll(() => asked.answer, POLL).toBe('cancelled')
    const { session, entries } = await h.view(child)
    expect(entries.slice(0, 3).map((entry) => entry.id)).toEqual(['c:u', 't1', 'c:m'])
    expect(entries.filter((entry) => entry.kind === 'turn_end')).toHaveLength(1)
    expect(entries[1]).toMatchObject({ status: 'cancelled', permission: null })
    expect(entries[2]).toMatchObject({ streaming: false })
    expect(['ready', 'closed']).toContain(session.status)
  })

  it('keeps a card that waits, and ends one whose time ran out meanwhile', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    const card = (hostId: string, waitMs: number) =>
      h.sessions.botTargetAccessAsked(
        child,
        {
          botId: 'bot-1',
          botName: 'Helper',
          hostId,
          hostName: hostId,
          projectPath: null,
          reason: null,
        } as unknown as Parameters<SessionManager['botTargetAccessAsked']>[1],
        waitMs,
      )!
    const waits = card('host-a', 60_000)
    const ends = card('host-b', 20)
    const before = await h.view(child)
    h.script.branch = async () => {
      await expect(ends.answer).resolves.toEqual({ decision: 'expired' })
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    const { session, entries } = await h.view(child)
    expect(entries.map((entry) => entry.id)).toEqual(before.entries.map((entry) => entry.id))
    expect(entries.find((entry) => entry.id === waits.entryId)).toMatchObject({ outcome: null })
    expect(entries.find((entry) => entry.id === ends.entryId)).not.toMatchObject({ outcome: null })
    expect(session.status).toBe('awaiting_permission')
    h.sessions.answerBotTargetAccess(child, waits.entryId, 'decline')
    await expect(waits.answer).resolves.toEqual({ decision: 'decline' })
  })

  it('leaves it the same after two in a row, and a switch that works then replaces the thread', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    h.ask('t1')
    const before = await h.view(child)
    h.script.branch = async () => {
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    expect(await h.view(child)).toEqual(before)

    h.script.branch = async () => h.apply(ROOT, adds(user('u2', 'Other question')))
    await h.sessions.switchBranch(h.root, 'leaf')
    expect(await h.ids(h.root)).toEqual(['u2'])
    // No call of the new branch names the subagent, so it is let go as before; agy may leave out
    // one it still has, which stays while someone looks at it or it waits for an answer.
    expect(h.targets.has(CHILD)).toBe(agentId === 'antigravity')
  })

  it('takes updates of a call that came meanwhile to its card', async () => {
    const h = await setup(agentId)
    const child = h.startChild()
    const send = (update: object) => {
      const context = h.target(CHILD).context()
      h.target(CHILD).apply(
        mapSessionUpdate(update as Parameters<typeof mapSessionUpdate>[0], context),
      )
    }
    h.script.branch = async () => {
      send({ sessionUpdate: 'tool_call', toolCallId: 'new', title: 'Run', status: 'completed' })
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    const ids = await h.ids(child)
    expect(ids).toHaveLength(4)
    // One that is over is found by the turn's scope alone.
    send({ sessionUpdate: 'tool_call_update', toolCallId: 'new', title: 'Ran the checks' })
    const { entries } = await h.view(child)
    expect(entries.map((entry) => entry.id)).toEqual(ids)
    expect(entries.at(-1)).toMatchObject({ status: 'completed', title: 'Ran the checks' })
  })
})

describe('a replay that leaves out a subagent of Antigravity', () => {
  const LAST = 'Not stored yet'
  /** One at work with something new in its thread, and a switch that does not name it. */
  const leftOut = async () => {
    const h = await setup('antigravity')
    const child = h.startChild()
    h.apply(CHILD, adds(reply('c:n', LAST)))
    h.script.branch = async () => h.apply(ROOT, adds(user('u2', 'Other question')))
    const stored = () => JSON.stringify(h.stored.get(child)?.entries ?? [])
    return { ...h, child, stored }
  }

  it('stores it, then lets it go once it is done and nobody looks', async () => {
    const h = await leftOut()
    h.apply(ROOT, [], [subagent(CHILD, { state: idle })])
    await expect.poll(h.stored, POLL).toContain(LAST)
    h.apply(CHILD, adds(reply('c:o', 'And more')))
    h.sessions.unwatch(h.child, PORT)
    expect(h.stored()).not.toContain('And more')
    await h.sessions.switchBranch(h.root, 'leaf')
    await expect.poll(() => h.targets.has(CHILD), POLL).toBe(false)
    expect(h.stored()).toContain('And more')
    expect((await h.ids(h.child)).slice(-2)).toContain('c:o')
  })

  it('keeps it while someone looks at it', async () => {
    const h = await leftOut()
    h.apply(ROOT, [], [subagent(CHILD, { state: idle })])
    await h.sessions.switchBranch(h.root, 'leaf')
    await expect.poll(h.stored, POLL).toContain(LAST)
    h.watched.length = 0
    h.apply(CHILD, adds(reply('c:o', 'More')))
    await expect.poll(() => h.watched.some((b) => b.ports.includes(PORT)), POLL).toBe(true)
  })

  it('keeps it while a request waits for an answer', async () => {
    const h = await leftOut()
    const asked = h.ask('t1')
    h.sessions.unwatch(h.child, PORT)
    await h.sessions.switchBranch(h.root, 'leaf')
    await expect.poll(h.stored, POLL).toContain(LAST)
    const [request] = h.sessions.pendingRequests(h.child)
    await h.sessions.respond(h.child, request!.id, { optionId: 'yes' })
    await expect.poll(() => asked.answer, POLL).toEqual({ optionId: 'yes' })
  })
})

describe('a replay that brings a subagent back in part', () => {
  it('does not show twice what it already showed', async () => {
    const h = await setup('pi')
    const child = h.startChild()
    h.apply(CHILD, adds(reply('e:1', 'Done with that')))
    const before = await h.view(child)
    h.script.branch = async () => {
      // The same history, some of it under ids of this replay, the last of it cut short.
      h.apply(CHILD, adds(user('r:1', 'Look it up'), tool('t1', 'cancelled')))
      h.apply(CHILD, adds(reply('c:m', 'Wo'), reply('r:2', 'Done wi')))
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    expect((await h.view(child)).entries).toEqual(before.entries)
  })

  it('takes a call that finished and text that went on', async () => {
    const h = await setup('pi')
    const child = h.startChild()
    h.script.branch = async () => {
      h.apply(CHILD, adds(tool('t1', 'completed'), reply('c:m', 'Work goes on')))
      h.apply(CHILD, adds(reply('c:n', 'More')))
      throw new Error('failed')
    }
    await expect(h.sessions.switchBranch(h.root, 'leaf')).rejects.toThrow('failed')
    const { entries } = await h.view(child)
    expect(entries.map((entry) => entry.id)).toEqual(['c:u', 't1', 'c:m', 'c:n'])
    expect(entries[1]).toMatchObject({ status: 'completed' })
    expect(entries[2]).toMatchObject({ markdown: 'Work goes on' })
  })
})

describe.each(['pi', 'codex'] as const)('a stored %s child during parent replay', (agentId) => {
  async function pausedChild() {
    const h = await setup(agentId)
    const child = h.startChild()
    h.apply(ROOT, [], [subagent(CHILD, { state: idle })])
    h.sessions.unwatch(child, PORT)
    await h.sessions.close(h.root)
    await h.sessions.flush()
    h.sessions.watch(child, PORT)
    h.sessions.watch(h.root, 'window-2')
    const original = await h.sessions.open(child)
    expect(original.entries.map((e) => e.kind)).toEqual(['user', 'tool', 'agent', 'turn_end'])
    expect(h.sessions['live'].has(child)).toBe(false)
    h.watched.length = 0
    h.outsideTail.uuid = 'tail-2'
    const ready = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    h.script.load = async () => {
      h.apply(ROOT, adds(user('parent', 'Reloaded')), [subagent(CHILD, { state: idle })])
      ready.resolve()
      await gate.promise
      return { config: [] }
    }
    const opening = h.sessions.open(h.root)
    await ready.promise
    const batches = () => h.watched.filter((b) => b.sessionId === child && b.ports.includes(PORT))
    const finish = async (cancel = false) => {
      const stopping = cancel ? h.sessions.cancel(h.root) : undefined
      gate.resolve()
      await stopping
      await opening
    }
    return { h, child, original, batches, finish }
  }

  it('serves the stored snapshot, tail, page, window and entry until the first entry', async () => {
    const { h, child, original, finish } = await pausedChild()
    try {
      expect((await h.sessions.snapshot(child)).entries).toEqual(original.entries)
      const before = original.entries.length
      const rest = original.entries.slice(1)
      expect((await h.sessions.snapshot(child, 1)).entries).toEqual(rest)
      expect(await h.sessions.page(child, before, 1)).toMatchObject({ entries: rest, older: 1 })
      expect(await h.sessions.pageWindow(child, before, { from: 1, alignTurn: false })).toEqual({
        entries: rest,
        older: 1,
        newer: null,
      })
      expect(await h.sessions.entry(child, 'c:m')).toEqual(original.entries[2])
    } finally {
      await finish()
    }
    expect((await h.sessions.snapshot(child)).entries).toEqual(original.entries)
  })

  it.each([false, true])('keeps unsent history out on stop (queued %s)', async (queued) => {
    const { h, child, original, batches, finish } = await pausedChild()
    if (queued) h.apply(CHILD, adds(reply('queued', 'Unsent fragment')))
    await finish(true)
    const patches = batches().flatMap((batch) => batch.patches)
    expect(patches.some((p) => p.op === 'thread.reset' || p.op === 'entry.add')).toBe(false)
    expect((await h.sessions.snapshot(child)).seq).toBe(original.seq)
    expect(h.stored.get(child)?.entries.map((item) => item.entry)).toEqual(original.entries)
  })

  it('refreshes a watched prefix from storage when the parent stops', async () => {
    const { h, child, original, batches, finish } = await pausedChild()
    const prefix = [user('new-user', 'Next'), reply('prefix', 'New prefix')]
    h.apply(CHILD, adds(...prefix))
    const partial = await h.sessions.snapshot(child)
    h.apply(CHILD, adds(reply('queued', 'Queued fragment')))
    await finish(true)
    expect(partial.entries).toEqual(prefix)
    const after = batches().filter((batch) => batch.seq > partial.seq)
    expect(after.flatMap((b) => b.patches).some((p) => p.op === 'entry.add')).toBe(false)
    expect(after.map((batch) => batch.seq)).toEqual([partial.seq + 2])
    expect(planPendingBatches(partial.seq, after).refetch).toBe(true)
    const restored = await h.sessions.snapshot(child)
    expect(restored.seq).toBe(partial.seq + 2)
    expect(restored.entries).toEqual(original.entries)
    expect(planPendingBatches(restored.seq, batches())).toEqual({ apply: [], refetch: false })
    expect(h.stored.get(child)?.entries.map((item) => item.entry)).toEqual(original.entries)
  })

  it('replaces the saved history exactly once after a window reconnects', async () => {
    const { h, child, original, batches, finish } = await pausedChild()
    // The child status went out before the first entry. The snapshot must cover it.
    await expect.poll(() => batches().length, POLL).toBeGreaterThan(0)
    h.sessions.unwatch(child, PORT)
    h.sessions.watch(child, PORT)
    const snapshot = await h.sessions.snapshot(child)
    const replacement = [user('next', 'Next'), reply('answer', 'Updated')] as const
    h.apply(CHILD, adds(replacement[0]))
    await h.sessions.snapshot(child)
    h.apply(CHILD, adds(replacement[1]))
    await finish()
    const loaded = await h.sessions.snapshot(child)
    expect(snapshot.entries).toEqual(original.entries)
    expect(snapshot.seq).toBe(batches()[0]!.seq)
    const pending = planPendingBatches(snapshot.seq, batches())
    expect(pending.refetch).toBe(false)
    const patches = pending.apply.flatMap((b) => b.patches)
    expect(patches.filter((p) => p.op === 'thread.reset')).toHaveLength(1)
    expect(threadEntries(applyPatches(threadFromSnapshot(snapshot), patches))).toEqual(replacement)
    expect(loaded.entries).toEqual(replacement)
  })
})

describe('a parent replay that cannot read a known Codex subagent', () => {
  it.each([
    { resident: false, failure: new RpcReplyTooLarge(300_000_000, 'thread/turns/list') },
    { resident: false, failure: new Error('no rollout') },
    { resident: true, failure: new Error('no rollout') },
  ])(
    'preserves the watched child until a successful reload (resident $resident, $failure.name)',
    async ({ resident, failure }) => {
      const h = await setup('codex')
      const child = h.startChild()
      const image: ThreadEntry = {
        kind: 'user',
        id: 'picture',
        content: [
          { type: 'ref', ref: { kind: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
        ],
      }
      h.apply(CHILD, adds(image))
      h.apply(ROOT, [], [subagent(CHILD, { state: idle })])
      const stored = () => h.stored.get(child)?.entries.map(({ entry }) => entry)
      if (!resident) {
        h.sessions.unwatch(child, PORT)
        await h.sessions.close(h.root)
        h.sessions.watch(child, PORT)
      }
      await expect.poll(stored, POLL).toContainEqual(image)
      const first = await h.sessions.open(child)
      const live = h.sessions['live'].get(child)
      expect(!!live).toBe(resident)
      if (live) live.historyTo = first.entries.length
      h.watched.length = 0
      const shown = () => {
        let thread = threadFromSnapshot(first)
        let seq = first.seq
        for (const batch of h.watched) {
          if (batch.sessionId !== child || !batch.ports.includes(PORT)) continue
          expect(batch.seq).toBe(++seq)
          thread = applyPatches(thread, batch.patches)
        }
        return threadEntries(thread)
      }
      h.sessions.watch(h.root, 'window-2')
      h.outsideTail.uuid = 'tail-2'
      const before = stored()
      expect(before).toContainEqual(user('c:u', 'Look it up'))

      h.script.load = async () => {
        h.apply(ROOT, adds(user('parent', 'Reloaded')), [subagent(CHILD, { state: idle })])
        // Like replayTree, complete the parent without applying any items from the failed child.
        await expect(
          readThreadHistory(
            async () => {
              throw failure
            },
            CHILD,
            true,
            true,
          ),
        ).rejects.toBe(failure)
        return { config: [] }
      }
      if (resident) await h.sessions['runOpening'](h.sessions['live'].get(h.root)!)
      const parent = await h.view(h.root)
      expect(parent.session.status).toBe('ready')
      expect(parent.entries[0]?.id).toBe('parent')
      await h.sessions.flush()
      expect(stored()).toEqual(before)
      expect(h.targets.has(CHILD)).toBe(resident)
      if (live) expect(live.historyTo).toBe(first.entries.length)
      expect(shown()).toEqual(before)
      expect((await h.view(child)).entries).toEqual(before)

      await h.sessions.close(h.root)
      h.outsideTail.uuid = 'tail-3'
      h.script.load = async () => {
        h.apply(ROOT, adds(user('again', 'Again')), [subagent(CHILD, { state: idle })])
        h.apply(CHILD, adds(reply('new', 'New history')))
        return { config: [] }
      }
      expect((await h.view(h.root)).session.status).toBe('ready')
      await expect.poll(stored, POLL).toEqual([reply('new', 'New history')])
      await expect.poll(shown, POLL).toEqual([reply('new', 'New history')])
      expect(await h.ids(child)).toEqual(['new'])
    },
  )
})

describe('a load that does not finish', () => {
  /** The session closed with its thread stored, which the next open loads again. */
  const reloading = async () => {
    const h = await setup('pi')
    const entries = (await h.view(h.root)).entries
    expect(entries).toHaveLength(2)
    await h.sessions.close(h.root)
    h.outsideTail.uuid = 'tail-2'
    return { ...h, entries }
  }

  it('shows the thread again when the agent throws at once, and loads the next time', async () => {
    const h = await reloading()
    h.script.load = () => {
      throw new Error('not running')
    }
    const failed = await h.sessions.open(h.root)
    expect(failed.session.status).toBe('failed')
    expect(failed.entries).toEqual(h.entries)

    h.script.load = async () => {
      expect(h.target(ROOT).context().replaying).toBe(true)
      return h.history()
    }
    await h.sessions.retry(h.root)
    const again = await h.sessions.open(h.root)
    expect(again.session.status).toBe('ready')
    expect(again.entries).toEqual(h.entries)
    expect(h.target(ROOT).context().replaying).toBe(false)
  })

  it('takes a synchronous error and a later one the same way', async () => {
    const outcomes = []
    for (const load of [
      () => {
        throw new Error('not running')
      },
      async () => {
        throw new Error('not running')
      },
    ]) {
      const h = await reloading()
      h.script.load = load
      const { session, entries } = await h.sessions.open(h.root)
      outcomes.push({ status: session.status, error: session.error, entries })
    }
    expect(outcomes[0]).toEqual(outcomes[1])
  })

  it('loads whole again right after it was stopped', async () => {
    const h = await reloading()
    let finish!: () => void
    h.script.load = async () => {
      h.apply(ROOT, adds(user('u1', 'Question')))
      h.apply(ROOT, [], [subagent('fresh', { state: { kind: 'running' } })])
      await new Promise<void>((resolve) => (finish = resolve))
      return { config: [] }
    }
    const opening = h.sessions.open(h.root)
    await expect.poll(() => h.targets.has('fresh')).toBe(true)
    const stopping = h.sessions.cancel(h.root)
    h.script.load = h.history
    finish()
    await stopping
    expect((await opening).entries).toEqual(h.entries)
    expect(h.targets.has('fresh')).toBe(false)

    const again = await h.sessions.open(h.root)
    expect(again.session.status).toBe('ready')
    expect(again.entries).toEqual(h.entries)
    expect(h.idOf('fresh')).toBeNull()
  })
})
