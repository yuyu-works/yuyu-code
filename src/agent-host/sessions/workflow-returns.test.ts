import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentId, StopReason, ThreadState } from '@shared/thread'
import type { TaskView } from '@shared/workflow'
import type { AgentManager } from '../agents'
import {
  AgentRequestError,
  type AgentConnection,
  type PromptBlock,
  type PromptResult,
  type SessionTarget,
  type SteerOutcome,
} from '../connection'
import { Diagnostics } from '../diagnostics'
import { returnWorkflow } from '../host/return-workflow'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile, type SessionRecord } from '../storage'
import { clearCopiedBotWorkKeys } from './bot-sessions'
import type { SessionEvents } from './deps'
import { retryTail } from './prompt-queue'
import { workflowReturnsOf } from './workflow-returns'

const LOST = () => new AgentRequestError('agent_error', 'Connection reset by peer (ECONNRESET)')
const LIMIT = () =>
  new AgentRequestError('agent_error', 'You have reached your usage limit', null, {
    codexErrorInfo: 'usageLimitExceeded',
  })

interface Sent {
  agent: AgentId
  native: string
  text: string
  /** The agent says it has the message. */
  got: () => void
  answer: (text: string) => void
  end: (reason?: StopReason) => void
  fail: (error: Error) => void
}

const textOf = (blocks: readonly PromptBlock[]): string =>
  blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

let dir = ''
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-workflow-returns-'))
})

afterEach(async () => {
  const created = managers.splice(0)
  for (const sessions of created) sessions.shutdown()
  await new Promise<void>((resolve) => setImmediate(resolve))
  for (const sessions of created) await sessions.flush()
  await rm(dir, { recursive: true, force: true })
})

/** A conversation whose agents answer only as the test says. */
async function conversation() {
  const prompts: Sent[] = []
  const steers: { text: string; settle: (outcome: SteerOutcome) => void }[] = []
  const targets = new Map<string, SessionTarget>()
  let holdSteers = false
  let opened = 0

  const runtimeFor = (agent: AgentId) => {
    const connection = {
      isClosed: false,
      register: (native: string, target: SessionTarget) => void targets.set(native, target),
      unregister: (native: string) => void targets.delete(native),
      reopen: () => {},
      closeSession: async () => {},
      newSession: async () => ({ sessionId: `${agent}-${++opened}`, config: [] }),
      resumeSession: async (native: string) => ({ sessionId: native, config: [] }),
      forkSession: async () => ({ sessionId: `${agent}-${++opened}`, config: [] }),
      rewindSession: async () => ({ sessionId: `${agent}-${++opened}` }),
      setConfigOption: async () => [],
      prompt: (native: string, blocks: readonly PromptBlock[], sent?: (ref: string) => void) =>
        new Promise<PromptResult>((resolve, reject) => {
          const seq = prompts.length + 1
          prompts.push({
            agent,
            native,
            text: textOf(blocks),
            got: () => sent?.(`ref-${seq}`),
            answer: (markdown) =>
              targets.get(native)?.apply({
                patches: [
                  {
                    op: 'entry.add',
                    entry: {
                      kind: 'agent',
                      id: `m:${seq}`,
                      markdown,
                      attachments: [],
                      streaming: false,
                    },
                  },
                ],
                effects: [],
              }),
            end: (stopReason = 'end_turn') => resolve({ stopReason, tokens: null, models: [] }),
            fail: reject,
          })
        }),
      steer: (_native: string, blocks: readonly PromptBlock[]) =>
        new Promise<SteerOutcome>((resolve) => {
          steers.push({ text: textOf(blocks), settle: resolve })
          if (!holdSteers) resolve('injected')
        }),
      cancel: async () => prompts.at(-1)!.end('cancelled'),
    } as unknown as AgentConnection
    return { init: { capabilities }, connection }
  }
  const capabilities = {
    steering: true,
    resumeSession: true,
    closeSession: true,
    rewind: true,
    forkSession: true,
    forkAtMessage: true,
  }
  const runtimes = new Map(
    (['claude-code', 'codex'] as const).map((agent) => [agent as AgentId, runtimeFor(agent)]),
  )

  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: (id: AgentId) => runtimes.has(id),
      name: (id: AgentId) => id,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_id: AgentId, config: unknown[]) => config,
      status: (id: AgentId) => ({ id, name: id, state: 'ready', capabilities, limits: [] }),
      whileOpening: (_id: AgentId, start: Promise<unknown>) => start,
      runtime: (id: AgentId) => runtimes.get(id),
      ensureReady: async (id: AgentId) => runtimes.get(id)!,
      hasContext: () => false,
      refreshLimits: async () => {},
      authRequired: () => {},
      signedIn: () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      find: () => null,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({}, { get: () => () => {} }) as SessionEvents,
    settings: () => ({ startModes: {}, continueAfterLimit: false }) as never,
  })
  managers.push(sessions)
  await sessions.load()
  const { id } = await sessions.create({ agentId: 'claude-code', projectPath: '/repo' })

  const idle = (of = id) => vi.waitFor(() => expect(sessions.summary(of).status).toBe('ready'))
  /** Sends one message as the user and answers with what the agent was given. */
  const say = async (text: string, to = id): Promise<Sent> => {
    const before = prompts.length
    await sessions.prompt(to, [{ type: 'text', text }])
    await vi.waitFor(() => expect(prompts).toHaveLength(before + 1))
    return prompts[before]!
  }
  /** Runs `act` and answers with the message it had the agent given. */
  const next = async (act: () => Promise<unknown>): Promise<Sent> => {
    const before = prompts.length
    await act()
    await vi.waitFor(() => expect(prompts).toHaveLength(before + 1))
    return prompts[before]!
  }
  const join = async (text: string): Promise<{ sending: Promise<void> }> => {
    const before = steers.length
    const { itemId } = await sessions.queue(id, [{ type: 'text', text }])
    const sending = sessions.sendNow(id, itemId!)
    await vi.waitFor(() => expect(steers).toHaveLength(before + 1))
    return { sending }
  }
  const comesBack = (report: string, taskId = 'task-1') =>
    sessions.taskDelivered(
      id,
      {
        taskId,
        title: 'Export audit',
        status: 'done',
        steps: 1,
        durationMs: 1,
        written: null,
        deliverables: [],
        heldForUser: true,
      },
      report,
    )
  const cards = async () =>
    (await sessions.open(id)).entries.flatMap((entry) =>
      entry.kind === 'task_delivery' ? [entry] : [],
    )
  const lastMessage = async () =>
    (await sessions.open(id)).entries.findLast((entry) => entry.kind === 'user')!.id

  return {
    sessions,
    id,
    prompts,
    steers,
    idle,
    say,
    next,
    join,
    comesBack,
    cards,
    lastMessage,
    holdSteers: () => void (holdSteers = true),
  }
}

describe('a workflow result that waits for the next message', () => {
  it('stays when the message is stopped before the agent has it', async () => {
    const h = await conversation()
    await h.comesBack('Audit passed')
    const first = await h.say('First')
    expect(first.text).toContain('Audit passed')
    await h.sessions.cancel(h.id)
    await h.idle()

    const second = await h.say('Second')
    expect(second.text).toContain('Audit passed')
    second.end()
    await h.idle()
    expect((await h.say('Third')).text).not.toContain('Audit passed')
  })

  it('does not go again once the agent has it, however its turn ended', async () => {
    const h = await conversation()
    await h.comesBack('Audit passed')
    const first = await h.say('First')
    first.got()
    await h.sessions.cancel(h.id)
    await h.idle()
    expect((await h.say('Second')).text).not.toContain('Audit passed')
  })

  it('goes once when a message joins before the agent answers', async () => {
    const h = await conversation()
    await h.comesBack('Audit passed')
    const first = await h.say('First')
    expect(first.text).toContain('Audit passed')
    await (
      await h.join('Second')
    ).sending
    expect(h.steers[0]!.text).toContain('Second')
    expect(h.steers[0]!.text).not.toContain('Audit passed')
    first.end()
    await h.idle()
    expect((await h.say('Third')).text).not.toContain('Audit passed')
  })

  it('goes with one of two messages that join at once, or with that one later', async () => {
    const h = await conversation()
    const first = await h.say('First')
    first.answer('Working')
    await h.comesBack('Audit passed')
    h.holdSteers()
    const second = await h.join('Second')
    const third = await h.join('Third')
    expect(h.steers[0]!.text).toContain('Audit passed')
    expect(h.steers[1]!.text).not.toContain('Audit passed')
    h.steers[1]!.settle('injected')
    await third.sending
    const later = await h.next(async () => {
      h.steers[0]!.settle('promptRequired')
      await second.sending
    })
    expect(later.text).toContain('Second')
    expect(later.text).toContain('Audit passed')
  })

  it('goes again with its message when that is retried, and with no later one', async () => {
    const h = await conversation()
    await h.comesBack('Audit passed')
    const first = await h.say('First')
    first.fail(LOST())
    await vi.waitFor(() => expect(h.sessions.summary(h.id).lastTurn?.reason).toBe('failed'))

    const again = await h.next(() => h.sessions.retry(h.id))
    expect(again.text).toContain('First')
    expect(again.text).toContain('Audit passed')
    again.end()
    await h.idle()
    expect((await h.say('Unrelated')).text).not.toContain('Audit passed')
  })

  it('goes to the agent that takes the message over', async () => {
    const h = await conversation()
    await h.comesBack('Audit passed')
    const first = await h.say('First')
    first.got()
    first.fail(LOST())
    await vi.waitFor(() => expect(h.sessions.summary(h.id).lastTurn?.reason).toBe('failed'))

    const over = await h.next(() => h.sessions.retry(h.id, undefined, { agentId: 'codex' }))
    expect(over.agent).toBe('codex')
    expect(over.text).toContain('First')
    expect(over.text).toContain('Audit passed')
  })

  it('goes with the words to go on to an agent that lacks it, and to no other', async () => {
    const h = await conversation()
    await h.comesBack('Audit passed')
    const first = await h.say('First')
    first.answer('Reading the audit')
    first.fail(LIMIT())
    await vi.waitFor(() => expect(h.sessions.summary(h.id).lastTurn?.reason).toBe('limit'))

    const over = await h.next(() => h.sessions.retry(h.id, undefined, { agentId: 'codex' }))
    expect(over.agent).toBe('codex')
    expect(over.text).toContain('Continue the work from where you left off')
    expect(over.text).toContain('Audit passed')
    over.answer('Reading the audit')
    over.fail(LIMIT())
    await vi.waitFor(() => expect(h.sessions.summary(h.id).lastTurn?.reason).toBe('limit'))

    const goesOn = await h.next(() => h.sessions.retry(h.id))
    expect(goesOn.native).toBe(over.native)
    expect(goesOn.text).not.toContain('Audit passed')
  })

  it('is replaced by a newer one of its workflow, which the retry then takes', async () => {
    const h = await conversation()
    await h.comesBack('First audit failed')
    const first = await h.say('First')
    first.fail(LOST())
    await vi.waitFor(() => expect(h.sessions.summary(h.id).lastTurn?.reason).toBe('failed'))
    await h.comesBack('Second audit passed')

    const again = await h.next(() => h.sessions.retry(h.id))
    expect(again.text).toContain('Second audit passed')
    expect(again.text).not.toContain('First audit failed')
  })

  it('goes again with the message that an edit puts in place of its own', async () => {
    const h = await conversation()
    await h.comesBack(`Audit passed\n${'Checked every menu. '.repeat(50)}`)
    const first = await h.say('First')
    first.got()
    first.answer('Seen')
    first.end()
    await h.idle()

    await h.sessions.rewind(h.id, await h.lastMessage(), [])
    const edited = await h.say('First, in other words')
    expect(edited.native).not.toBe(first.native)
    expect(edited.text).toContain('Audit passed')
    edited.answer('Seen')
    edited.end()
    await h.idle()
    const from = await h.lastMessage()
    const second = await h.say('Second')
    expect(second.text).not.toContain('Audit passed')
    second.answer('Done')
    second.end()
    await h.idle()

    // Of one that was answered long ago only the way to it is left.
    await h.sessions.rewind(h.id, from, [])
    const older = await h.say('Once more')
    expect(older.text).toContain('Audit passed')
    expect(older.text).not.toContain('Checked every menu.')
    expect(older.text).toContain('get_task(task_id: \\"task-1\\")')
  })

  it.each([true, false])('drops pending returns on copied Bot work (carried: %s)', (carried) => {
    const record = { workflowReturns: [{ taskId: 't1', text: 'Audit passed' }] } as SessionRecord
    clearCopiedBotWorkKeys(record, carried, false)
    expect(record).not.toHaveProperty('workflowReturns')
  })

  it('stays with its own conversation when that is copied', async () => {
    const h = await conversation()
    const first = await h.say('First')
    first.answer('Hello')
    first.end()
    await h.idle()
    await h.comesBack('Audit passed')

    const copy = await h.sessions.fork(h.id)
    const there = await h.say('In the copy', copy.id)
    expect(there.text).not.toContain('Audit passed')
    there.end()
    expect((await h.say('In its own')).text).toContain('Audit passed')
  })

  it('shares a limited room with the others, the newest whole', async () => {
    const h = await conversation()
    for (let i = 1; i <= 8; i++) {
      await h.comesBack(`Workflow ${i} completed.\n${`${i}`.repeat(15_000)}`, `task-${i}`)
    }
    const first = await h.say('First')
    expect(first.text.length).toBeLessThan(45_000)
    expect(first.text).toContain('8'.repeat(15_000))
    expect(first.text).toContain('Workflow 1 completed.')
    expect(first.text).toContain('get_task(task_id: \\"task-1\\")')
  })

  it('is read back without a damaged mark, never without its text', () => {
    expect(
      workflowReturnsOf([
        { taskId: 't1', text: 'Kept', message: 7, reached: '', answered: 'yes' },
        { taskId: 't2', text: 'Known', message: 'u1', reached: 'native-1', answered: true },
        { taskId: 't3' },
      ]),
    ).toEqual({
      workflowReturns: [
        { taskId: 't1', text: 'Kept' },
        { taskId: 't2', text: 'Known', message: 'u1', reached: 'native-1', answered: true },
      ],
    })
  })
})

describe('a workflow that ended', () => {
  const ended = (id: string, note: string, endedAt: number, remote = false) =>
    ({
      id: 'task-1',
      title: 'Export audit',
      workflowName: 'Audit',
      createdAt: 1,
      endedAt,
      status: 'done',
      workflow: { steps: [] },
      steps: [],
      pins: {},
      rounds: [
        {
          stepId: 'check',
          state: 'done',
          outcome: 'passed',
          note,
          startedAt: 1,
          endedAt,
          queuedAt: 1,
          sessionId: remote ? 'remote-1' : null,
          hostId: remote ? 'host-2' : null,
          by: null,
        },
      ],
      from: { sessionId: id },
      deliverables: [],
    }) as unknown as TaskView

  const hostOf = (
    h: Awaited<ReturnType<typeof conversation>>,
    now: () => TaskView,
    inspect: () => Promise<{ lastReply: string }> = async () => ({ lastReply: '' }),
  ) =>
    ({
      sessions: h.sessions,
      diagnostics: new Diagnostics(),
      agents: { name: () => null },
      dispatcher: { inspectRemoteSession: inspect },
      bots: { botIdOfMainSession: () => null, botIdOfChat: () => null },
      tasks: { fromOutside: () => false, startOf: () => null, get: now },
    }) as unknown as Parameters<typeof returnWorkflow>[0]

  it('shows the known result before inspection and sends it only once on an early follow-up', async () => {
    const h = await conversation()
    const slow = Promise.withResolvers<{ lastReply: string }>()
    const view = ended(h.id, 'Audit finished', 10, true)
    const host = hostOf(
      h,
      () => view,
      () => slow.promise,
    )
    const delivery = returnWorkflow(host, view, false)
    try {
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect((await h.cards()).map((card) => card.conclusion)).toEqual(['Audit finished'])
      const first = await h.say('Result?')
      expect(first.text).toContain('Audit finished')
      first.end()
      await h.idle()
    } finally {
      slow.resolve({ lastReply: 'Late details' })
      await delivery
    }
    expect(await h.cards()).toHaveLength(1)
    const next = await h.say('Anything else?')
    expect(next.text).not.toContain('Audit finished')
    expect(next.text).not.toContain('Late details')
  })

  it('fills in a missing result on the same card and the still pending report', async () => {
    const h = await conversation()
    const slow = Promise.withResolvers<{ lastReply: string }>()
    const view = ended(h.id, '', 10, true)
    const host = hostOf(
      h,
      () => view,
      () => slow.promise,
    )
    const delivery = returnWorkflow(host, view, false)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const cards = await h.cards()
    slow.resolve({ lastReply: 'Fresh details' })
    await delivery
    expect(cards).toHaveLength(1)
    expect(await h.cards()).toMatchObject([{ id: cards[0]!.id, conclusion: 'Fresh details' }])
    expect((await h.say('Result?')).text).toContain('Fresh details')
  })

  it('returns nothing of an end that a newer one overtook', async () => {
    const h = await conversation()
    let answer!: (value: { lastReply: string }) => void
    const slow = new Promise<{ lastReply: string }>((resolve) => (answer = resolve))
    let current = ended(h.id, 'Old result', 10, true)
    const host = hostOf(
      h,
      () => current,
      () => slow,
    )
    const older = returnWorkflow(host, current, false)
    current = ended(h.id, 'New result', 20)
    await returnWorkflow(host, current, false)
    answer({ lastReply: '' })
    await older

    expect((await h.cards()).map((card) => card.conclusion)).toEqual(['New result'])
    const first = await h.say('First')
    expect(first.text).toContain('New result')
    expect(first.text).not.toContain('Old result')
  })

  it('still returns the result of an end when it runs again or was deleted', async () => {
    const h = await conversation()
    const view = ended(h.id, 'Audit passed', 10)
    await returnWorkflow(
      hostOf(h, () => ({ ...view, status: 'running', endedAt: null })),
      view,
      false,
    )
    await returnWorkflow(
      hostOf(h, () => {
        throw new Error('Unknown task')
      }),
      view,
      false,
    )
    expect(await h.cards()).toHaveLength(2)
  })

  it('shows its conclusion as one short line that reads as it is', async () => {
    const h = await conversation()
    const view = ended(h.id, `\u202eAudit ${'passed '.repeat(200)}`, 10)
    await returnWorkflow(
      hostOf(h, () => view),
      view,
      false,
    )
    const [card] = await h.cards()
    expect(card!.conclusion).toMatch(/^Audit passed/)
    expect(card!.conclusion!.length).toBeLessThanOrEqual(300)
  })

  it('is no newer work to a retry that is under way', () => {
    const order = ['user', 'notice', 'task_delivery', 'git']
    const byId = Object.fromEntries(order.map((kind) => [kind, { id: kind, kind }]))
    expect(retryTail({ order, byId } as unknown as ThreadState, true)).toBe('notice')
  })
})
