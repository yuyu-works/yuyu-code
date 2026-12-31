// Messages from other sessions that reach a Claude Code session while its turn runs: none may stop
// a call, get lost, go in twice or leave the session running.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FromSession, ThreadEntry } from '@shared/thread'
import type { AgentManager } from '../agents'
import { CLAUDE_CODE } from '../catalog'
import { claudeSdkDriver } from '../claude/driver'
import { CANCELLED } from '../claude/permissions'
import type { AgentConnection } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { HostedContext } from '../driver'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from './deps'
import { returnedFile, sessionsFile } from '../storage'
import { FakeClaudeCode, REJECTED_CALL } from '../testing/fake-claude-code'
import { FakeChild, FakeClaudeSdk } from '../testing/fake-claude-sdk'

let dir = ''
const managers: SessionManager[] = []
const connections: AgentConnection[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-claude-messages-'))
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.3.314' }))
})

afterEach(async () => {
  for (const connection of connections.splice(0)) connection.close()
  const created = managers.splice(0)
  for (const manager of created) manager.shutdown()
  await new Promise<void>((resolve) => setImmediate(resolve))
  for (const manager of created) await manager.flush()
  await rm(dir, { recursive: true, force: true })
})

async function setup(graceMs = 5_000, skill?: string) {
  const command = path.join(dir, 'claude-sdk.mjs')
  const sdk = new FakeClaudeSdk()
  // This CLI fixture models interruption, without task_started or backgroundTasks support.
  sdk.onBackgroundTasks = null
  const claude = new FakeClaudeCode(sdk)
  const context: HostedContext = {
    def: CLAUDE_CODE,
    hooks: { traffic: () => {}, account: () => {}, ignored: () => {}, log: () => {} },
    spec: {
      command,
      args: [],
      env: { CLAUDE_CODE_EXECUTABLE: '/opt/claude/bin/claude' },
      shell: false,
      display: { command, args: [], env: {} },
    },
    env: { PATH: '/usr/bin', HOME: dir, ...(process.getuid?.() === 0 ? { IS_SANDBOX: '1' } : {}) },
    cliVersion: '2.1.354',
    claudeSettingsDir: path.join(dir, 'claude-settings'),
    spawn: () => new FakeChild() as never,
  }
  const connection = claudeSdkDriver(async () => sdk, { steerIdleGraceMs: graceMs }).connect(
    context,
  )
  connections.push(connection)
  const init = await connection.initialize('1.0.0')
  const runtime = { agentId: 'claude-code' as const, kettu: false, init, connection }
  const agents = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'Claude Code',
    runningConfig: () => null,
    sessionsChanged: () => {},
    restoreConfig: (_agentId: string, config: unknown[]) => config,
    status: () => ({
      id: 'claude-code',
      name: 'Claude Code',
      capabilities: init.capabilities,
      limits: [],
    }),
    whileOpening: (_agentId: string, start: Promise<unknown>) => start,
    runtime: () => runtime,
    ensureReady: async () => runtime,
    signedIn: () => {},
    authRequired: () => {},
    offersFullAccess: () => true,
    hasContext: () => false,
    refreshLimits: async () => {},
  } as unknown as AgentManager
  const start = async (): Promise<SessionManager> => {
    const manager = new SessionManager({
      platform: 'darwin',
      agents,
      projects: {
        list: () => [],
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
      toolSkills: () => (skill ? [{ name: skill, description: 'Review a build', dir }] : null),
      git: () => null,
      events: new Proxy({}, { get: () => () => {} }) as SessionEvents,
      settings: () =>
        ({
          startModes: {},
          startedSessions: { working: null, reports: null, unarchived: null },
        }) as never,
    })
    managers.push(manager)
    await manager.load()
    return manager
  }
  const sessions = await start()
  const { id } = await sessions.create({ agentId: 'claude-code', projectPath: '/repo' })

  const ask = async (text: string): Promise<void> => {
    await sessions.prompt(id, [{ type: 'text', text }])
    await vi.waitFor(() => expect(claude.read.at(-1)).toBe(text))
  }
  const send = (text: string, now = false) => sessions.sendFromTool(id, text, FROM_B, now)
  const report = (text: string) =>
    sessions.deliverBotReport(id, text, {
      sessionId: 'child',
      title: 'Child',
      ended: { agent: 'Claude Code', stopReason: 'end_turn', completedAt: 1 },
    })
  const status = async () => (await sessions.open(id)).session.status
  const thread = async () => (await sessions.open(id)).entries.flatMap(shown)
  const pending = () => sessions.pendingInterSessionOf(id).map(textOf)
  return { sessions, claude, sdk, id, ask, send, report, status, thread, pending, restart: start }
}

/** A call that waits for the user's approval, and the answer Claude Code gets for it. */
async function askApproval({ claude, sessions, id }: Awaited<ReturnType<typeof setup>>) {
  claude.call('deploy')
  const answer = claude.query.options.canUseTool!(
    'Bash',
    { command: 'run deploy' },
    { signal: new AbortController().signal, toolUseID: 'deploy' },
  )
  await vi.waitFor(async () =>
    expect((await sessions.open(id)).session.status).toBe('awaiting_permission'),
  )
  return { answer }
}

const FROM_B: FromSession = { sessionId: 'b', title: 'B', report: false }

/** What tells the agent that Yuyu Code stopped its calls, ahead of the message it stopped them for. */
const NOTED = /^<kettu-delivery>[^<]*Yuyu Code[^<]* stopped the tool calls[^<]*<\/kettu-delivery>\s/

/** The same for a whole turn it stopped, which names the results the model reads for its calls. */
const STOP_NOTED =
  /^<kettu-delivery>[^<]*Yuyu Code[^<]* stopped your last turn[^<]*The user doesn't want to proceed with this tool use[^<]*The user cancelled this prompt\.[^<]*<\/kettu-delivery>\s/

const textOf = (item: { content: readonly { type: string }[] }): string =>
  item.content.map((part) => ('text' in part ? String(part.text) : '')).join('')

/** An entry in short, with how a call ended; what the thread says besides is left out. */
function shown(entry: ThreadEntry): string[] {
  if (entry.kind === 'user') return [`${entry.steered ? 'steered' : 'user'}: ${textOf(entry)}`]
  if (entry.kind === 'agent') return [`agent: ${entry.markdown}`]
  if (entry.kind === 'tool') return [`call: ${entry.status}`]
  if (entry.kind === 'turn_end') return [`end: ${entry.stopReason}`]
  return []
}

/** Long enough for a message that would go wrong to do so: past the timers that deliver one. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 150))

describe('messages that reach a running Claude Code turn', () => {
  it('lets every call of the turn finish before it reads messages and reports that came meanwhile', async () => {
    const { claude, ask, send, report, status, thread, pending } = await setup()
    await ask('Build it')
    claude.call('build')
    claude.call('search', 'tool')
    claude.call('test', 'waiting')

    expect(await send('From B')).toEqual({ delivered: 'steered' })
    await report('Child is done')
    await pause()
    // Neither is in the conversation yet, and the user sees them wait.
    expect(await thread()).toEqual(['user: Build it', ...Array(3).fill('call: pending')])
    expect(pending()).toEqual(['From B', 'Child is done'])

    claude.finish('build', 'built')
    claude.finish('search', 'found')
    claude.finish('test', 'passed')
    await vi.waitFor(() => expect(pending()).toEqual([]))
    expect(claude.read).toEqual([
      'Build it',
      'build: built',
      'search: found',
      'test: passed',
      'From B',
      'Child is done',
    ])
    claude.say('All read')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(await thread()).toEqual([
      'user: Build it',
      ...Array(3).fill('call: completed'),
      'steered: From B',
      'steered: Child is done',
      'agent: All read',
      'end: end_turn',
    ])
  })

  it.each([
    [
      'an approval',
      'Bash',
      { command: 'run deploy' },
      { optionId: 'allow-once' },
      { command: 'run deploy' },
    ],
    [
      'a question',
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'Tea or coffee?',
            header: 'Drinks',
            options: [
              { label: 'Tea', description: '' },
              { label: 'Coffee', description: '' },
            ],
            multiSelect: false,
          },
        ],
      },
      { answers: [{ question: 0, choices: [1] }] },
      { answers: { 'Tea or coffee?': 'Coffee' } },
    ],
  ])(
    'takes the answer to %s before it reads a report that waited for it',
    async (_name, tool, input, answer, taken) => {
      const { sessions, claude, id, ask, report, status, thread, pending } = await setup()
      await ask('Ship it')
      claude.call('deploy')
      const answered = claude.query.options.canUseTool!(tool, input, {
        signal: new AbortController().signal,
        toolUseID: 'deploy',
      })
      await vi.waitFor(async () => expect(await status()).toBe('awaiting_permission'))
      await report('Child is done')
      await pause()
      expect(pending()).toEqual(['Child is done'])

      // The answer frees the report, which must not cut off the call that takes the answer.
      const card = (await sessions.open(id)).entries.find(
        (entry) => entry.kind === 'tool' && entry.permission,
      )
      if (card?.kind !== 'tool') throw new Error('nothing asks')
      await sessions.respond(id, card.permission!.requestId, answer)
      expect(await answered).toMatchObject({ behavior: 'allow', updatedInput: taken })
      await pause()
      expect(claude.read).toEqual(['Ship it'])
      expect(pending()).toEqual(['Child is done'])

      claude.finish('deploy', 'done')
      await vi.waitFor(() => expect(pending()).toEqual([]), { timeout: 5_000 })
      claude.say('All read')
      await vi.waitFor(async () => expect(await status()).toBe('ready'), { timeout: 5_000 })
      expect(claude.read).toEqual(['Ship it', 'deploy: done', 'Child is done'])
      expect(await thread()).toEqual([
        'user: Ship it',
        'call: completed',
        'steered: Child is done',
        'agent: All read',
        'end: end_turn',
      ])
    },
  )

  it('lets an answer finish before it reads a message that came while it was written', async () => {
    const { claude, ask, send, status, thread, pending } = await setup()
    await ask('Tell a story')
    expect(await send('From B')).toEqual({ delivered: 'steered' })
    await pause()
    claude.say('A whole story')
    await vi.waitFor(() => expect(pending()).toEqual([]))
    expect(await status()).toBe('running')
    claude.say('Read it')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(claude.read).toEqual(['Tell a story', 'From B'])
    expect(await thread()).toEqual([
      'user: Tell a story',
      'agent: A whole story',
      'steered: From B',
      'agent: Read it',
      'end: end_turn',
    ])
  })

  it('goes on with the turn for a message that waits when an answer ends while a command runs on', async () => {
    const { claude, ask, send, status, thread, pending } = await setup()
    await ask('Start the server')
    claude.runOn('server')
    expect(await send('From B')).toEqual({ delivered: 'steered' })
    claude.say('Started')
    await vi.waitFor(() => expect(pending()).toEqual([]))
    expect(await status()).toBe('running')
    claude.say('Read it')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(claude.read.slice(-1)).toEqual(['From B'])
    expect((await thread()).filter((line) => !line.startsWith('call'))).toEqual([
      'user: Start the server',
      'agent: Started',
      'steered: From B',
      'agent: Read it',
      'end: end_turn',
    ])
  })

  it('waits for the message when Claude Code ends an answer without saying which messages it covers', async () => {
    const { claude, ask, send, status, pending } = await setup()
    claude.anonymous = true
    await ask('Tell a story')
    await send('From B')
    await pause()
    claude.say('A whole story')
    await vi.waitFor(() => expect(pending()).toEqual([]))
    expect(await status()).toBe('running')
    claude.say('Read it')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(claude.read).toEqual(['Tell a story', 'From B'])
  })

  it('starts one turn for a message that comes as the turn ends, or while a command runs on after it', async () => {
    const { claude, ask, send, status, thread, pending } = await setup()
    claude.lingers = true
    await ask('Build it')
    claude.say('Built')
    await pause()
    expect(await send('As it ends')).toEqual({ delivered: 'queued' })
    expect(claude.read).toEqual(['Build it'])
    claude.lingers = false
    claude.idle()
    await vi.waitFor(() => expect(claude.read).toEqual(['Build it', 'As it ends']))
    claude.runOn('server')
    claude.say('Started')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))

    expect(await send('While it runs')).toEqual({ delivered: 'sent' })
    await vi.waitFor(() => expect(claude.read.at(-1)).toBe('While it runs'))
    claude.say('Read it')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(pending()).toEqual([])
    expect((await thread()).filter((line) => !line.startsWith('call'))).toEqual([
      'user: Build it',
      'agent: Built',
      'end: end_turn',
      'user: As it ends',
      'agent: Started',
      'end: end_turn',
      'user: While it runs',
      'agent: Read it',
      'end: end_turn',
    ])
  })

  it('runs nothing after a stop, and delivers a message that still waited once, with the next prompt', async () => {
    const { sessions, claude, id, ask, send, status, thread, pending } = await setup()
    await ask('Build it')
    claude.call('build')
    await send('From B')
    await sessions.cancel(id)
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    await pause()
    expect(await status()).toBe('ready')
    expect(claude.read).toHaveLength(2)
    expect(pending()).toEqual(['From B'])
    // It goes with the next prompt, so until then the session is not at work.
    expect(sessions.busy()).toEqual([])
    expect(await thread()).toEqual(['user: Build it', 'call: failed', 'end: cancelled'])

    await ask('Go on')
    await pause()
    claude.say('Going on')
    await vi.waitFor(() => expect(pending()).toEqual([]))
    claude.say('Read it')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(claude.read.slice(2)).toEqual(['Go on', 'From B'])
  })

  it('delivers a message once more when Claude Code exits before it read it', async () => {
    const { claude, ask, send, status, pending } = await setup()
    await ask('Build it')
    claude.call('build')
    await send('From B')
    claude.query.close()
    await vi.waitFor(async () => expect(await status()).not.toBe('running'))
    expect(pending()).toEqual(['From B'])

    await ask('Go on')
    await pause()
    claude.say('Going on')
    await vi.waitFor(() => expect(claude.read).toEqual(['Build it', 'Go on', 'From B']))
    claude.say('Read it')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(pending()).toEqual([])
  })

  it('keeps a message that still waits over a restart of the app', async () => {
    const { sessions, claude, id, ask, send, restart } = await setup()
    await ask('Build it')
    claude.call('build')
    await send('From B')
    await sessions.flush()
    expect((await restart()).pendingInterSessionOf(id).map(textOf)).toEqual(['From B'])
  })

  it.each([
    ['goes idle', false],
    ['says no more', true],
  ])(
    'sends a message as a turn of its own when Claude Code %s without reading it',
    async (_, silent) => {
      const { claude, ask, send, status, thread, pending } = await setup(40)
      claude.stalls = true
      claude.lingers = silent
      await ask('Build it')
      await send('From B')
      claude.say('Built')
      await vi.waitFor(() => expect(claude.read).toEqual(['Build it', 'From B']))
      claude.lingers = false
      claude.say('Read it')
      await vi.waitFor(async () => expect(await status()).toBe('ready'))
      expect(pending()).toEqual([])
      expect(await thread()).toEqual([
        'user: Build it',
        'agent: Built',
        'end: end_turn',
        'user: From B',
        'agent: Read it',
        'end: end_turn',
      ])
    },
  )

  it.each(['composer', 'answer', 'plugin', 'other session', 'stopped session'])(
    'keeps a withdrawn steer on its original channel after a normal finish (%s)',
    async (sender) => {
      const { sessions, claude, sdk, id, ask, send, status, thread, pending } = await setup(
        5_000,
        'review-build',
      )
      sdk.onBackgroundTasks = () => false
      const receipt = Promise.withResolvers<boolean>()
      const cancel = sdk.onCancelMessage
      let withdrawn = false
      sdk.onCancelMessage = async (query, uuid) => {
        // Remove it from the SDK's queue now, but hold the reply until after the turn.
        withdrawn = await cancel(query, uuid)
        return receipt.promise
      }
      claude.anonymous = true
      await ask('Build it')
      claude.call('build')
      const query = claude.query
      query.emit({
        type: 'system',
        subtype: 'task_started',
        task_id: 'build-task',
        task_type: 'local_bash',
        tool_use_id: 'build',
        is_backgrounded: false,
        session_id: query.sessionId,
      })
      await vi.waitFor(async () => expect(await thread()).toContain('call: pending'))
      const text = 'Please /review-build'
      const event = { kind: 'inbox_answer', inboxId: 'answer', inboxKind: 'hand_off' } as const
      const device = { id: 'phone', name: 'Phone' }
      if (sender === 'answer') {
        expect(await sessions.deliverInboxAnswer(id, 'Choice A', event, undefined, device)).toBe(
          true,
        )
        const queued = (await sessions.open(id)).session.queue[0]!
        await sessions.sendNow(id, queued.id)
      } else if (sender === 'plugin') {
        const queued = await sessions.queue(id, [{ type: 'text', text: 'Before rewrite' }])
        vi.spyOn(sessions.pluginMessages, 'offers').mockReturnValueOnce(true)
        vi.spyOn(sessions.pluginMessages, 'offer').mockResolvedValueOnce({
          content: [{ type: 'text', text: 'After rewrite' }],
          rewritten: {
            original: 'Before rewrite',
            by: [{ pluginId: 'plugin', plugin: 'Rewrite' }],
          },
          attached: [],
          asked: new Set(['plugin']),
        })
        await sessions.sendNow(id, queued.itemId!)
      } else if (sender === 'composer') {
        const queued = await sessions.queue(id, [{ type: 'text', text }])
        await sessions.sendNow(id, queued.itemId!)
      } else {
        expect(await send('From B', true)).toEqual({ delivered: 'steered' })
      }
      await vi.waitFor(() => expect(query.inputs).toHaveLength(2))
      const steer = query.inputs[1]!
      expect(steer.priority).toBe('next')
      if (sender === 'composer') {
        expect(JSON.stringify(steer.message.content)).toContain('read_skill')
      }
      if (sender === 'plugin')
        expect(JSON.stringify(steer.message.content)).toContain('After rewrite')
      query.emit({ type: 'command_lifecycle', command_uuid: steer.uuid, state: 'queued' })
      await vi.waitFor(() => expect(withdrawn).toBe(true))
      claude.finish('build', 'built')
      claude.say('Original reply')
      await vi.waitFor(async () => expect(await status()).toBe('ready'))
      if (sender === 'stopped session') await sessions.stopFromTool(id)
      receipt.resolve(true)

      if (sender === 'stopped session') {
        await pause()
        expect(claude.read).toEqual(['Build it', 'build: built'])
        expect((await sessions.open(id)).session.queue).toEqual([])
      } else if (sender === 'composer' || sender === 'answer' || sender === 'plugin') {
        await vi.waitFor(async () => {
          expect((await sessions.open(id)).session.queuePaused).toBe(true)
        })
        const { queue } = (await sessions.open(id)).session
        if (sender === 'answer') {
          expect(queue).toMatchObject([
            { kettu: true, from: { event }, device, content: [{ type: 'text', text: 'Choice A' }] },
          ])
        } else if (sender === 'plugin') {
          expect(queue[0]?.content).toEqual([
            { type: 'text', text: 'Before rewrite', asWritten: true },
          ])
        } else {
          expect(queue.map((item) => item.content)).toEqual([[{ type: 'text', text }]])
        }
        expect(claude.read).toEqual(['Build it', 'build: built'])
      } else {
        await vi.waitFor(() => expect(claude.read).toContain('From B'))
        claude.say('Read it')
        await vi.waitFor(async () => expect(await status()).toBe('ready'))
        const { entries, session } = await sessions.open(id)
        expect(session.queue).toEqual([])
        expect(entries.filter((entry) => entry.kind === 'user').at(-1)).toMatchObject({
          content: [{ type: 'text', text: 'From B' }],
          from: FROM_B,
        })
        expect(claude.read).toEqual(['Build it', 'build: built', 'From B'])
      }
      expect(pending()).toEqual([])
      expect(await thread()).toContain('agent: Original reply')
      expect(query.calls.some((call) => call.method === 'interrupt')).toBe(false)
    },
  )

  it('stops the calls for a message sent with now and for Send now, and tells the agent who did', async () => {
    const { sessions, claude, sdk, id, ask, send, status, thread } = await setup()
    await ask('Build it')
    claude.call('search', 'tool')
    claude.call('test', 'waiting')
    expect(await send('Urgent', true)).toEqual({ delivered: 'steered' })
    await vi.waitFor(() => expect(claude.read).toHaveLength(4))
    expect(claude.read.at(-1)).toMatch(NOTED)
    expect(claude.read.at(-1)).toMatch(/Urgent$/)

    claude.call('test again', 'waiting')
    const queued = await sessions.queue(id, [{ type: 'text', text: 'From me' }])
    await sessions.sendNow(id, queued.itemId!)
    await vi.waitFor(() => expect(claude.read).toHaveLength(6))
    expect(claude.read.at(-1)).toMatch(NOTED)
    expect(claude.read.at(-1)).toMatch(/From me$/)

    // With no call to stop there is nothing to explain.
    const next = await sessions.queue(id, [{ type: 'text', text: 'And this' }])
    await sessions.sendNow(id, next.itemId!)
    await vi.waitFor(() => expect(claude.read.at(-1)).toBe('And this'))
    claude.say('All read')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(sdk.last.calls.some((call) => call.method === 'interrupt')).toBe(false)
    expect((await thread()).filter((line) => !line.startsWith('call'))).toEqual([
      'user: Build it',
      'steered: Urgent',
      'steered: From me',
      'steered: And this',
      'agent: All read',
      'end: end_turn',
    ])
  })

  it('tells the agent who stopped it when a message sent with now finds an approval open', async () => {
    const host = await setup()
    const { claude, sdk, ask, send, thread } = host
    await ask('Ship it')
    const { answer } = await askApproval(host)
    expect(await send('Urgent', true)).toEqual({ delivered: 'interrupted' })
    // Neither the open card nor the stop lets the call through.
    expect(await answer).toMatchObject({ behavior: 'deny', message: CANCELLED })
    expect(sdk.last.calls.some((call) => call.method === 'interrupt')).toBe(true)
    await vi.waitFor(() => expect(claude.read).toHaveLength(3))
    expect(claude.read[1]).toBe(`deploy: ${REJECTED_CALL}`)
    expect(claude.read[2]).toMatch(STOP_NOTED)
    expect(claude.read[2]).toMatch(/Urgent$/)
    expect(await thread()).toContain('user: Urgent')

    // Told once.
    claude.say('Read it')
    await vi.waitFor(async () => expect(await host.status()).toBe('ready'))
    await ask('Go on')
  })

  it('tells the agent who stopped it when Send now finds an approval open', async () => {
    const host = await setup()
    const { sessions, claude, id, ask } = host
    await ask('Ship it')
    await askApproval(host)
    const queued = await sessions.queue(id, [{ type: 'text', text: 'From me' }])
    await sessions.sendNow(id, queued.itemId!)
    await vi.waitFor(() => expect(claude.read.at(-1)).toMatch(/From me$/))
    expect(claude.read.at(-1)).toMatch(STOP_NOTED)
  })

  it('tells the agent who stopped it when a Bot below the level of the session sends with now', async () => {
    const { sessions, claude, id, ask } = await setup()
    await sessions.setConfigOption(id, 'mode', 'bypassPermissions')
    await ask('Build it')
    claude.call('build')
    const from = {
      sessionId: 'b',
      title: 'Ops',
      bot: { id: 'bot', name: 'Ops', level: 'commands' as const },
    }
    expect(await sessions.sendFromBot(id, 'Urgent', from, { now: true })).toEqual({
      delivered: 'interrupted',
    })
    await vi.waitFor(() => expect(claude.read.at(-1)).toMatch(/Urgent$/))
    expect(claude.read.at(-1)).toMatch(STOP_NOTED)
  })

  it('adds no such note after a stop of the user, also with Send now while the turn ends', async () => {
    const host = await setup()
    const { sessions, claude, sdk, id, ask, status } = host
    await ask('Ship it')
    await askApproval(host)
    await sessions.cancel(id)
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    await ask('Go on')

    claude.call('build')
    const queued = await sessions.queue(id, [{ type: 'text', text: 'From me' }])
    const interrupt = sdk.onInterrupt
    let release = (): void => {}
    sdk.onInterrupt = async (query) => {
      await new Promise<void>((resolve) => (release = resolve))
      await interrupt(query)
    }
    const stopping = sessions.cancel(id)
    const sending = sessions.sendNow(id, queued.itemId!)
    await pause()
    release()
    await Promise.all([stopping, sending])
    await vi.waitFor(() => expect(claude.read.at(-1)).toBe('From me'))
  })

  it('takes a message sent with now while another waits, and reads both once', async () => {
    const { claude, sdk, ask, send, status, pending } = await setup()
    await ask('Build it')
    claude.call('build')
    await send('From B')
    expect(await send('Urgent', true)).toEqual({ delivered: 'steered' })
    await pause()
    claude.finish('build', 'built')
    await vi.waitFor(() => expect(claude.read.at(-1)).toMatch(/Urgent$/))
    claude.say('Urgent first')
    await vi.waitFor(() => expect(claude.read.at(-1)).toBe('From B'))
    claude.say('Then B')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    expect(claude.read).toHaveLength(4)
    expect(pending()).toEqual([])
    expect(sdk.last.calls.some((call) => call.method === 'interrupt')).toBe(false)
  })

  it('forgets a message that waits when stop_session clears the session', async () => {
    const { sessions, claude, id, ask, send, status, pending } = await setup()
    await ask('Build it')
    claude.call('build')
    await send('From B')
    expect(await sessions.stopFromTool(id)).toMatchObject({ stoppedTurn: true, clearedQueue: 1 })
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    await pause()
    expect(pending()).toEqual([])
    expect(claude.read).toHaveLength(2)
  })

  it('reports to the sender how the turn that read its message ended', async () => {
    const { sessions, claude, id, ask, status } = await setup()
    const agentSession = id
    const sender = await sessions.create({ agentId: 'claude-code', projectPath: '/repo' })
    await ask('Build it')
    claude.call('build')
    await sessions.sendFromTool(id, 'From B', { sessionId: sender.id, title: 'B' }, false)
    claude.finish('build', 'built')
    await vi.waitFor(() => expect(claude.read.at(-1)).toBe('From B'))
    claude.say('Built and read')
    await vi.waitFor(async () => expect(await status()).toBe('ready'))
    await vi.waitFor(() =>
      expect(claude.read.at(-1)).toMatch(new RegExp(`session ${agentSession} for has ended`)),
    )
    claude.say('Thanks')
  })
})

describe('whose the parts of a Claude Code turn are', () => {
  const theirs = ['owner', true]
  const itsOwn = ['unattended', false]

  /** A session of the user's, whose agent left a command running and got their next message. */
  async function answering() {
    const { claude, sessions, id, status } = await setup()
    const write = async (text: string): Promise<void> => {
      const by = { source: 'user' } as const
      await sessions.queue(id, [{ type: 'text', text }], undefined, undefined, undefined, by)
      await vi.waitFor(() => expect(claude.read.at(-1)).toBe(text))
    }
    const ready = () => vi.waitFor(async () => expect(await status()).toBe('ready'))
    await write('Hello')
    claude.say('Hello')
    await ready()
    await write('Watch the build')
    claude.runOn('build')
    claude.say('Watching')
    await ready()
    await write('Thanks')
    /** Whose a call is that the model makes now. */
    const whose = async (call: string) => {
      claude.call(call)
      const calls = async () =>
        (await sessions.open(id)).entries.filter((entry) => entry.kind === 'tool')
      await vi.waitFor(async () => expect((await calls()).at(-1)?.status).toBe('pending'))
      return [sessions.workOrigin(id), sessions.actsForUser(id)]
    }
    return { claude, status, write, ready, whose }
  }

  it("keeps the turn the user's as long as their command ends before the answer does", async () => {
    const { claude, whose, ready } = await answering()
    expect(await whose('look')).toEqual(theirs)
    claude.commandEnds('build', 'It failed')
    claude.finish('look', 'ok')
    expect(claude.read.at(-1)).toContain('It failed')
    expect(await whose('dispatch')).toEqual(theirs)
    claude.finish('dispatch', 'ok')
    claude.say('Handed over')
    await ready()
  })

  it('takes what follows the answer for its own, until the user writes the next message', async () => {
    const { claude, whose, write, ready, status } = await answering()
    expect(await whose('look')).toEqual(theirs)
    claude.finish('look', 'ok')
    // The command ends while it writes the answer, and the output waits for that.
    claude.commandEnds('build', 'It failed')
    claude.say('You are welcome')
    await vi.waitFor(() => expect(claude.read.at(-1)).toContain('It failed'))
    expect(await status()).toBe('running')
    expect(await whose('dispatch')).toEqual(itsOwn)
    claude.finish('dispatch', 'ok')
    claude.say('Handed over')
    await ready()
    await write('Now this')
    expect(await whose('dispatch again')).toEqual(theirs)
    claude.finish('dispatch again', 'ok')
    claude.say('Done')
    await ready()
  })
})

describe('an outside message held behind calls in a Bot work turn', () => {
  it('starts an outside turn once held and defers widening until turn end', async () => {
    const { sessions, claude, status, pending } = await setup()
    // Seed a bot_work session at write level running on Claude Code.
    const work = await sessions.createBotWorkSession({
      agentId: 'claude-code',
      projectPath: '/repo',
      title: 'Work',
      prompt: 'Build it',
      model: null,
      bot: { botId: 'bot-1', role: 'work', sourceKind: 'main' },
      level: 'write',
      mode: 'acceptEdits',
    })
    const workId = work.sessionId
    await vi.waitFor(() => expect(claude.read.at(-1)).toBe('Build it'))
    claude.call('build')

    const outside: FromSession = {
      sessionId: 'ext',
      title: 'Ext',
      report: false,
      outside: true,
      ceiling: 'write',
    }
    expect(await sessions.sendFromTool(workId, 'From outside', outside, false)).toEqual({
      delivered: 'steered',
    })
    // Held behind the running tool call: not read by Claude yet, but already counted as outside.
    expect(claude.read).toEqual(['Build it'])
    expect(sessions.pendingInterSessionOf(workId).map(textOf)).toEqual(['From outside'])
    expect(sessions.turnLevel(workId)).toBe('write')

    const modeCalls = () => claude.query.calls.filter((call) => call.method === 'setPermissionMode')
    const modeCallsBefore = modeCalls().length
    await sessions.setConfigOption(workId, 'mode', 'bypassPermissions')
    await pause()
    expect(modeCalls()).toHaveLength(modeCallsBefore)
    const modeBeforeEnd = (await sessions.open(workId)).session.config.find(
      (option) => option.category === 'mode',
    )
    expect(modeBeforeEnd?.pending).toEqual({ value: 'bypassPermissions', wait: 'turn' })

    claude.finish('build', 'built')
    await vi.waitFor(() => expect(claude.read.at(-1)).toBe('From outside'))
    claude.say('All done')
    await vi.waitFor(async () => expect((await sessions.open(workId)).session.status).toBe('ready'))
    await vi.waitFor(() =>
      expect(modeCalls().some((call) => call.args[0] === 'bypassPermissions')).toBe(true),
    )
    const modeAfterEnd = (await sessions.open(workId)).session.config.find(
      (option) => option.category === 'mode',
    )
    expect(modeAfterEnd?.value).toBe('bypassPermissions')
    expect(modeAfterEnd?.pending).toBeUndefined()
    expect(sessions.turnLevel(workId)).toBeNull()
    expect(pending()).toEqual([])
    expect(await status()).toBe('ready')
  })
})
