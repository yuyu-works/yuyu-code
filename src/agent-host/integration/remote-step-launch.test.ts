// A workflow step on a paired computer whose start got no answer (#10431).

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, HostMethod, HostParams } from '@shared/agent-host'
import type { HostBridgeAnswer, HostBridgeCall, RemoteSessionInspect } from '@shared/host-dispatch'
import { PortRequestError, type FromPort } from '@shared/port-rpc'
import type { HostStatus } from '@shared/remote/hosts'
import type { StepPick } from '@shared/workflow'
import { handleHostBridgeCall } from '../../main/host-bridge'
import { inProcessLauncher, loadFakeAgent, startTestHost, type TestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'
import { remoteAgainPrompt } from '../workflow/prompts'

vi.setConfig({ testTimeout: 60_000 })

const WAIT = { timeout: 10_000, interval: 30 }
const THERE = 'host-there'
const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

const flow = (project: string) => `format: 1
name: Build there
steps:
  - id: build
    name: Build
    prompt: Build it.
    host: ${THERE}
    project: ${JSON.stringify(project)}
    outcomes:
      - name: Built
        to: check
  - id: check
    name: Check
    by: you
    prompt: Is it good?
    outcomes:
      - name: Good
        end: done
      - name: Again
        to: build
`

type Launch = Extract<HostBridgeCall, { kind: 'create_session' | 'send_session' }>
/** What happens to a launch: its answer is lost with the link, never comes, or is a refusal. */
type Fate = 'lost' | 'closed' | 'late' | 'hangs' | 'refused' | 'unreached' | 'dropped'

async function setup(options?: {
  oldPeer?: boolean
  noCeiling?: boolean
  legacyRecord?: boolean
  confirmsMissing?: boolean | 'rejected'
  switchAgent?: boolean
  running?: boolean
  runningSecond?: boolean
  beforeStop?: Promise<void>
}) {
  let second = false
  const agent = await loadFakeAgent()
  const there = await startTestHost({
    ...(options?.runningSecond
      ? {
          launcher: inProcessLauncher({
            createFakeAgent: (init) =>
              agent.createFakeAgent({
                ...init,
                env: {
                  ...init.env,
                  FAKE_AGENT_DELAY_SCALE: '0.05',
                  get FAKE_AGENT_SCENARIO() {
                    return second ? 'cancel' : 'basic-turn'
                  },
                },
              }),
          }),
        }
      : {}),
    fakeAs: options?.switchAgent ? ['claude-code', 'codex'] : ['claude-code'],
    ...(options
      ? {
          agentEnv: {
            FAKE_AGENT_EXTRA_MODES:
              'default,acceptEdits,auto,bypassPermissions,read-only,workspace-write,agent-full-access',
            ...(options.running
              ? { FAKE_AGENT_SCENARIO: 'cancel', FAKE_AGENT_DELAY_SCALE: '0.1' }
              : {}),
          },
        }
      : {}),
  })
  hosts.push(there)
  const far = there.connect()
  await far.request('projects.add', { path: there.project })

  const open = new Set([THERE])
  const paired = [
    { id: THERE, name: THERE, platform: process.platform, connection: { state: 'connected' } },
  ] as unknown as HostStatus[]
  const launches: Launch[] = []
  const requests: { method: string; params: unknown }[] = []
  const fates: Fate[] = []
  const beforeReplacement: string[] = []
  let beforeSend: (() => Promise<void>) | undefined
  let beforeAnswer: Promise<void> | undefined
  let arrived = 0
  let inspected = 0
  let beforeInspect: Promise<void> | undefined
  // The fake agent writes no report of its own.
  let report: object = { outcome: 'Built', note: 'Did it.' }

  const callHost = async (_id: string, method: string, params: unknown): Promise<unknown> => {
    requests.push({ method, params: structuredClone(params) })
    if (
      (options?.oldPeer || options?.noCeiling) &&
      ['sessions.lowerStepMode', 'sessions.sendStep', 'sessions.stepReceipt'].includes(method)
    ) {
      throw new PortRequestError({ code: 'unknown_method', message: `Unknown method ${method}` })
    }
    if (method === 'sessions.sendStep' || method === 'sessions.toolSend') {
      second = true
      await beforeSend?.()
    }
    if (method === 'sessions.toolStop') await options?.beforeStop
    if (options?.running && method === 'sessions.create') {
      for (const session of await far.request('sessions.list', {})) {
        beforeReplacement.push(session.lastTurn?.reason ?? session.status)
      }
    }
    if (options?.confirmsMissing && method === 'sessions.stepReceipt') {
      return options.confirmsMissing === 'rejected'
        ? { status: 'missing', rejected: true }
        : { status: 'missing' }
    }
    const result = await far.request(method as HostMethod, params as HostParams<HostMethod>)
    if (method !== 'sessions.toolInspect') return result
    inspected++
    if (beforeInspect) await beforeInspect
    const lastReply = '```kettu-step-report\n' + JSON.stringify(report) + '\n```'
    const inspect = { ...(result as RemoteSessionInspect), lastReply }
    if (options?.oldPeer) delete inspect.remoteStartedBy
    if (options?.oldPeer || options?.noCeiling) {
      delete inspect.stepCeiling
      delete inspect.pendingMode
    }
    return inspect
  }
  const bridge = async (call: HostBridgeCall): Promise<HostBridgeAnswer> => {
    const pass = () => handleHostBridgeCall({ call, hosts: paired, openHostIds: open, callHost })
    if (call.kind !== 'create_session' && call.kind !== 'send_session') return pass()
    launches.push(structuredClone(call))
    const fate = fates.shift()
    if (fate === 'refused') return { ok: false, code: 'failed', message: 'No.' }
    if (fate === 'unreached') {
      open.clear()
      return pass()
    }
    if (fate === 'dropped') {
      open.clear()
      return { ok: false, code: 'offline', message: 'Timed out.', remoteCode: 'timeout' }
    }
    const answer = await pass()
    arrived++
    if (beforeAnswer) await beforeAnswer
    if (!fate) return answer
    open.clear()
    if (fate === 'closed') return { ok: false, code: 'offline', message: 'Connection closed' }
    if (fate === 'late')
      return { ok: false, code: 'failed', remoteCode: 'timeout', message: 'Timed out.' }
    if (fate === 'hangs') return new Promise(() => {})
    return { ok: false, code: 'offline', message: 'Timed out.', remoteCode: 'timeout' }
  }

  const folder = await tempFolder('kettu-launch-here-')
  let here!: TestHost
  const startHere = async () => {
    here = await startTestHost({
      userDataPath: folder,
      fakeAs: ['claude-code'],
      agentEnv: { FAKE_AGENT_EXTRA_MODES: 'default,acceptEdits,bypassPermissions' },
      hostBridge: bridge,
    })
    hosts.push(here)
    return here.connect()
  }
  let window = await startHere()
  if (options?.legacyRecord) {
    const store = here.host.tasks['deps'].store
    const put = store.put.bind(store)
    store.put = (task) => {
      const legacy = structuredClone(task)
      for (const round of legacy.rounds) {
        delete round.remoteGrant
        delete round.remoteTurn
      }
      return put(legacy)
    }
  }
  const send = far.send.bind(far)
  far.send = (message: FromPort<HostEvent>) => {
    send(message)
    if (!open.has(THERE) || message.type !== 'event') return
    if (message.event.type !== 'session.summary') return
    const { summary } = message.event
    here.host.hostBridgeEvent({ kind: 'session_update', hostId: THERE, summary })
  }

  await window.request('projects.add', { path: here.project })
  const text = flow(there.project)
  const { entry } = await window.request('workflows.save', { text, approve: true })
  const start = async (build?: StepPick) => {
    const permissionMode = options?.legacyRecord ? 'auto' : 'full-access'
    const task = await window.request('tasks.start', {
      projectPath: here.project,
      workflowId: entry.id,
      text: 'Fix the login bug',
      agentId: 'claude-code',
      options: {},
      ...(options ? { permissionMode } : {}),
      ...(build ? { pins: { build } } : {}),
      worktree: false,
    })
    return task.id
  }
  const view = (taskId: string) => window.request('tasks.get', { taskId })
  return {
    fates,
    launches,
    bridge,
    requests,
    beforeReplacement,
    record: (taskId: string) => here.host.tasks['tasks'].get(taskId)!,
    receipts: () =>
      requests.filter((r) => r.method === 'sessions.stepReceipt').map((r) => r.params),
    workflowId: entry.id,
    beforeSend: (run: () => Promise<void>) => {
      beforeSend = run
    },
    delayAnswer: (until: Promise<void>) => {
      beforeAnswer = until
    },
    mode: async (sessionId: string) =>
      (await far.request('sessions.toolInspect', { sessionId })).mode?.id,
    start,
    view,
    request: () => window,
    there: far,
    reports: (next: object) => {
      report = next
    },
    inspected: () => inspected,
    delayInspect: (until: Promise<void>) => {
      beforeInspect = until
    },
    arrived: (count: number) => vi.waitFor(() => expect(arrived).toBe(count), WAIT),
    sessions: () => far.request('sessions.list', {}),
    /** Count across sessions so an unexpected replacement cannot hide duplicate work. */
    prompts: async () => {
      const prompts: string[] = []
      for (const session of await far.request('sessions.list', {})) {
        const { entries } = await far.request('sessions.snapshot', { sessionId: session.id })
        for (const item of entries) if (item.kind === 'user') prompts.push(JSON.stringify(item))
      }
      return prompts
    },
    /** The turn there ends while nobody here hears of it. */
    idleThere: () =>
      vi.waitFor(async () => {
        const all = await far.request('sessions.list', {})
        expect(all.length).toBeGreaterThan(0)
        for (const session of all) {
          expect(session.status).toBe('ready')
          expect(session.lastTurn).toBeTruthy()
        }
      }, WAIT),
    waits: (taskId: string) =>
      vi.waitFor(async () => {
        expect(JSON.stringify(await view(taskId))).toContain('host_offline')
      }, WAIT),
    online: () => {
      open.add(THERE)
      here.host.hostBridgeEvent({ kind: 'host_online', hostId: THERE, hostName: THERE })
    },
    /** This computer's Kettu ends and starts again, with the link back when it does. */
    restart: async () => {
      await here.stop()
      hosts.splice(hosts.indexOf(here), 1)
      open.add(THERE)
      window = await startHere()
    },
    /** The task came to the person's step for the `n`th time. */
    asks: (taskId: string, n = 1) =>
      vi.waitFor(async () => {
        const rounds = (await view(taskId)).rounds.filter((round) => round.stepId === 'check')
        expect(rounds).toHaveLength(n)
        expect(rounds.at(-1)!.state).toBe('person')
        return rounds.at(-1)!.id
      }, WAIT),
  }
}

describe('remote step ceilings', () => {
  const full: StepPick = {
    agentId: 'claude-code',
    model: null,
    effort: null,
    permissionMode: 'full-access',
  }

  it('returns an unchanged legacy step once after upgrading only the sender', async () => {
    const h = await setup({ oldPeer: true, legacyRecord: true })
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const [first] = await h.sessions()
    await h.restart()
    const task = h.record(taskId)
    expect(task.rounds[0]?.remoteGrant).toBe('full-access')
    const before = h.requests.length
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    await h.asks(taskId, 2)
    const round = task.rounds.findLast((r) => r.stepId === 'build')!
    const create = h.launches[0]!
    if (create.kind !== 'create_session') throw new Error('Expected a new session')
    const text = remoteAgainPrompt(task, round, {
      hostName: THERE,
      coordinatorName: create.params.remoteStartedBy!.hostName!,
      folder: round.projectPath ?? null,
    })
    expect(h.launches).toHaveLength(2)
    expect(h.launches[1]).toMatchObject({ kind: 'send_session', sessionId: first!.id, text })
    const methods = h.requests
      .slice(before)
      .map((r) => r.method)
      .filter((m) => m.startsWith('sessions.'))
    expect(methods.slice(0, 2)).toEqual(['sessions.toolInspect', 'sessions.toolSend'])
    expect(methods).not.toContain('sessions.toolStop')
    expect(await h.prompts()).toHaveLength(2)
  })

  it('holds a send-back lowered before upgrading the sender until the peer upgrades', async () => {
    const peer = { oldPeer: true, legacyRecord: true }
    const h = await setup(peer)
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
    await h.restart()
    expect(await h.mode(sessionId)).toBe('auto')
    const note = 'Redo the login flow'
    const text = 'Also cover a missing cookie'
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again', note })
    await vi.waitFor(async () => {
      expect((await h.view(taskId)).needs).toMatchObject([
        { kind: 'blocked', stepId: 'build', reason: { kind: 'host_confirmation' } },
      ])
    }, WAIT)
    await h.request().request('tasks.note', { taskId, text })
    const held = h.record(taskId).rounds.at(-1)!
    expect(held.sentBack?.note).toBe(note)
    expect(held.remoteMessages?.at(-1)?.text).toContain(text)
    expect(h.launches).toHaveLength(1)
    expect(h.requests.map((r) => r.method)).not.toContain('sessions.toolStop')
    expect(await h.prompts()).toHaveLength(1)

    peer.oldPeer = false
    h.online()
    await h.asks(taskId, 2)
    expect(h.launches).toHaveLength(2)
    expect(h.launches[1]).toMatchObject({
      kind: 'create_session',
      params: { permissionMode: 'ask' },
    })
    const prompts = await h.prompts()
    expect(prompts).toHaveLength(2)
    expect(prompts.find((prompt) => prompt.includes(note))).toContain(text)
  })

  it.each([true, false])(
    'checks a legacy note during startup (higher mode: %s)',
    async (higher) => {
      const peer = { oldPeer: true, legacyRecord: true, running: true }
      const h = await setup(peer)
      const taskId = await h.start()
      await vi.waitFor(async () => {
        expect((await h.sessions())[0]?.status).toBe('running')
        expect((await h.view(taskId)).rounds[0]?.state).toBe('working')
      }, WAIT)
      const sessionId = (await h.sessions())[0]!.id
      if (higher) await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
      const gate = Promise.withResolvers<void>()
      const text = 'Check the startup race'
      const before = h.inspected()
      h.delayInspect(gate.promise)
      try {
        await h.restart()
        await vi.waitFor(() => expect(h.inspected()).toBeGreaterThan(before), WAIT)
        await h.request().request('tasks.note', { taskId, text })
        expect(h.launches).toHaveLength(1)
      } finally {
        gate.resolve()
      }
      if (!higher) {
        await h.arrived(2)
        expect(h.launches).toHaveLength(2)
        expect(h.launches[1]).toMatchObject({
          kind: 'send_session',
          sessionId,
          text: expect.stringContaining(text),
        })
        expect(h.launches[1]).not.toHaveProperty('stepCeiling')
        return
      }
      const held = () =>
        vi.waitFor(async () => {
          expect((await h.view(taskId)).needs).toMatchObject([
            { kind: 'blocked', reason: { kind: 'host_confirmation' } },
          ])
          expect(h.record(taskId).rounds[0]?.remoteMessages?.[0]?.text).toContain(text)
          expect(h.launches).toHaveLength(1)
        }, WAIT)
      await held()
      await h.restart()
      await held()
      peer.oldPeer = false
      h.online()
      await vi.waitFor(async () => {
        expect((await h.prompts()).join(' ').split(text)).toHaveLength(2)
      }, WAIT)
      expect(h.launches).toHaveLength(2)
      expect(h.launches[1]).toMatchObject({
        kind: 'create_session',
        params: { permissionMode: 'ask' },
      })
    },
  )

  it.each([true, false])(
    'holds a legacy note across recovery (lowered before upgrade: %s)',
    async (before) => {
      const peer = { oldPeer: true, legacyRecord: true, running: true }
      const h = await setup(peer)
      const taskId = await h.start()
      await vi.waitFor(async () => {
        expect((await h.sessions())[0]?.status).toBe('running')
        expect((await h.view(taskId)).rounds[0]?.state).toBe('working')
      }, WAIT)
      const lower = () => h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
      if (before) await lower()
      await h.restart()
      await vi.waitFor(() => {
        expect(h.record(taskId).rounds[0]?.remoteTurn?.startedAt).toBeTypeOf('number')
      }, WAIT)
      if (!before) await lower()
      const text = 'Check the offline case'
      await h.request().request('tasks.note', { taskId, text })
      await vi.waitFor(async () => {
        expect((await h.view(taskId)).needs).toMatchObject([
          { kind: 'blocked', stepId: 'build', reason: { kind: 'host_confirmation', host: THERE } },
        ])
      }, WAIT)
      expect(h.launches).toHaveLength(1)
      expect(h.requests.map((r) => r.method)).not.toContain('sessions.toolStop')
      expect(h.record(taskId).rounds[0]?.remoteMessages?.[0]?.text).toContain(text)
      peer.oldPeer = false
      await h.request().request('tasks.retry', { taskId, stepId: 'build' })
      await vi.waitFor(async () => {
        expect((await h.prompts()).filter((prompt) => prompt.includes(text))).toHaveLength(1)
      }, WAIT)
      expect(h.beforeReplacement).toEqual(['cancelled'])
      expect(h.launches[1]).toMatchObject({
        kind: 'create_session',
        params: { permissionMode: 'ask' },
      })
    },
  )

  it.each([false, true])(
    'lowers a returning step across hosts after restart (no ceiling: %s)',
    async (noCeiling) => {
      const h = await setup({ noCeiling })
      const taskId = await h.start()
      const roundId = await h.asks(taskId)
      const [first] = await h.sessions()
      expect(await h.mode(first!.id)).toBe('bypassPermissions')
      await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
      await h.restart()
      await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
      await h.asks(taskId, 2)
      const next = (await h.view(taskId)).rounds.findLast((r) => r.stepId === 'build')!
      expect(h.launches.map((call) => call.kind)).toEqual([
        'create_session',
        noCeiling ? 'create_session' : 'send_session',
      ])
      expect(next.sessionId === first!.id).toBe(!noCeiling)
      expect(await h.mode(next.sessionId!)).toBe('default')
      const sent = h.requests.filter(({ method }) => method === 'sessions.sendStep')
      expect(sent).toHaveLength(noCeiling ? 0 : 1)
      if (!noCeiling) {
        expect(sent[0]!.params).toMatchObject({
          sessionId: first!.id,
          stepCeiling: { agentId: full.agentId, level: 'ask', starterId: taskId },
        })
      }
      expect(h.requests.map((r) => r.method)).not.toContain('sessions.toolSend')
    },
  )

  it('stops a verified peer before replacing its running session with the only note', async () => {
    const h = await setup({ noCeiling: true, running: true })
    const taskId = await h.start()
    const old = await vi.waitFor(async () => {
      const [session] = await h.sessions()
      expect(session?.status).toBe('running')
      expect((await h.view(taskId)).rounds[0]?.state).toBe('working')
      return session!.id
    }, WAIT)
    const text = 'Include the offline case in the review'
    await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
    await h.request().request('tasks.note', { taskId, text })
    const next = await vi.waitFor(async () => {
      const replacement = (await h.sessions()).find((s) => s.id !== old)
      expect(replacement?.status).toBe('running')
      return replacement!.id
    }, WAIT)
    expect(h.requests.map((r) => r.method)).toContain('sessions.toolStop')
    expect(h.beforeReplacement).toEqual(['cancelled'])
    expect(await h.mode(next)).toBe('default')
    const snapshot = (sessionId: string) => h.there.request('sessions.snapshot', { sessionId })
    expect(JSON.stringify((await snapshot(old)).entries)).not.toContain(text)
    await vi.waitFor(async () => {
      expect(JSON.stringify((await snapshot(next)).entries)).toContain(text)
    }, WAIT)
  })

  it('does not trust a narrow mode from a peer that cannot enforce a ceiling', async () => {
    const h = await setup({ noCeiling: true })
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    await h.there.request('sessions.setConfigOption', {
      sessionId,
      optionId: 'mode',
      value: 'default',
      remember: false,
    })
    expect(await h.mode(sessionId)).toBe('default')
    await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    await h.asks(taskId, 2)
    expect(h.launches.map((call) => call.kind)).toEqual(['create_session', 'create_session'])
    expect(h.requests.map((r) => r.method)).not.toContain('sessions.lowerStepMode')
    expect(h.launches[1]).toMatchObject({ params: { permissionMode: 'ask' } })
    expect(await h.prompts()).toHaveLength(2)
  })

  it('does not treat a different agent in the same session as an unranked mode', async () => {
    const h = await setup({ switchAgent: true })
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    await h.there.request('sessions.toolSwitchAgent', {
      sessionId,
      agentId: 'codex',
      mode: 'agent-full-access',
      // The new agent's options only become available when its first turn attaches.
      text: 'Confirm the handoff',
    })
    await h.idleThere()
    expect(await h.mode(sessionId)).toBe('agent-full-access')
    expect(await h.prompts()).toHaveLength(2)
    await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    await h.asks(taskId, 2)
    const next = (await h.view(taskId)).rounds.findLast((r) => r.stepId === 'build')!
    expect(next.sessionId).not.toBe(sessionId)
    expect(await h.mode(next.sessionId!)).toBe('default')
    const { entries } = await h.there.request('sessions.snapshot', { sessionId })
    expect(entries.filter((entry) => entry.kind === 'user')).toHaveLength(2)
  })

  it.each(['task', 'workflow', 'ignored'])(
    'applies a downgrade after clearing the pin (%s)',
    async (scope) => {
      const h = await setup({})
      const stepId = 'build'
      const workflowId = h.workflowId
      if (scope !== 'task') {
        await h.request().request('workflows.pin', { workflowId, stepId, pick: full })
      }
      const taskId = await h.start(scope === 'task' ? full : undefined)
      const roundId = await h.asks(taskId)
      const [first] = await h.sessions()
      expect(await h.mode(first!.id)).toBe('bypassPermissions')
      await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
      if (scope === 'task') {
        const pick = { ...full, permissionMode: null }
        await h.request().request('tasks.pin', { taskId, stepId, pick })
      } else if (scope === 'ignored') {
        await h.request().request('tasks.pin', { taskId, stepId, pick: null })
      } else {
        await h.request().request('workflows.pin', { workflowId, stepId, pick: null })
      }
      await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
      await h.asks(taskId, 2)
      expect(await h.sessions()).toHaveLength(1)
      expect(await h.mode(first!.id)).toBe('default')
      expect(await h.prompts()).toHaveLength(2)
    },
  )

  it('includes an offline note only once when the receiver confirms a missed send', async () => {
    const h = await setup({ confirmsMissing: true })
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    h.fates.push('dropped')
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    await h.waits(taskId)
    const text = 'Review the upgrade path'
    await h.request().request('tasks.note', { taskId, text })
    h.online()
    await h.asks(taskId, 2)
    const mentions = (await h.prompts()).filter((prompt) => prompt.includes(text))
    expect(mentions).toHaveLength(1)
    expect(h.launches).toHaveLength(3)
  })

  it('keeps notes written while a replacement receipt is missing across restart', async () => {
    const h = await setup({ switchAgent: true })
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    await h.there.request('sessions.toolSwitchAgent', {
      sessionId,
      agentId: 'codex',
      mode: 'agent-full-access',
      text: 'Confirm the handoff',
    })
    await h.idleThere()
    await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
    h.fates.push('lost')
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    await h.waits(taskId)
    expect(h.launches[1]?.kind).toBe('create_session')
    const text = 'Include the rollback path'
    await h.request().request('tasks.note', { taskId, text })
    await h.idleThere()
    await h.restart()
    h.online()
    await h.asks(taskId, 2)
    const next = (await h.view(taskId)).rounds.findLast((r) => r.stepId === 'build')!
    expect(next.sessionId).not.toBe(sessionId)
    expect(h.receipts()).toContainEqual({ sessionId: null, requestId: h.launches[1]!.requestId })
    expect(h.launches.filter((call) => call.kind === 'create_session')).toHaveLength(2)
    expect(h.launches[2]).toMatchObject({ kind: 'send_session', sessionId: next.sessionId })
    expect((await h.prompts()).filter((prompt) => prompt.includes(text))).toHaveLength(1)
  })

  it('checks again after the receiving user widens the mode just before delivery', async () => {
    const h = await setup({})
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
    const choose = (value: string) =>
      h.there.request('sessions.setConfigOption', {
        sessionId,
        optionId: 'mode',
        value,
        remember: false,
      })
    await choose('default')
    let widened = false
    h.beforeSend(async () => {
      await choose('bypassPermissions')
      widened = (await h.mode(sessionId)) === 'bypassPermissions'
    })
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    await h.asks(taskId, 2)
    expect(widened).toBe(true)
    expect(await h.mode(sessionId)).toBe('default')
    expect(await h.sessions()).toHaveLength(1)
    expect(await h.prompts()).toHaveLength(2)
  })

  it('keeps the ceiling for a third round after a successful second one', async () => {
    const h = await setup({})
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    const next = await h.asks(taskId, 2)
    expect(await h.mode(sessionId)).toBe('default')
    await h.there.request('sessions.setConfigOption', {
      sessionId,
      optionId: 'mode',
      value: 'bypassPermissions',
      remember: false,
    })
    expect(await h.mode(sessionId)).toBe('bypassPermissions')
    await h.request().request('tasks.answer', { taskId, roundId: next, outcome: 'Again' })
    await h.asks(taskId, 3)
    expect(await h.mode(sessionId)).toBe('default')
    expect(await h.sessions()).toHaveLength(1)
    expect(await h.prompts()).toHaveLength(3)
  })

  it('lowers an already delivered turn before its answer gets back', async () => {
    const h = await setup({})
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    const gate = Promise.withResolvers<void>()
    h.delayAnswer(gate.promise)
    try {
      await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
      await h.arrived(2)
      const second = (await h.view(taskId)).rounds.findLast((r) => r.stepId === 'build')
      expect(second?.state).toBe('starting')
      expect(second?.sessionId).toBe(sessionId)
      expect(await h.mode(sessionId)).toBe('bypassPermissions')
      await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
      expect(await h.mode(sessionId)).toBe('default')
    } finally {
      gate.resolve()
    }
  })

  it.each([false, true])(
    'does not repeat a completed turn after losing the receipt and lowering (old peer: %s)',
    async (oldPeer) => {
      const h = await setup({ oldPeer })
      const taskId = await h.start()
      const roundId = await h.asks(taskId)
      h.fates.push('lost')
      await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
      await h.waits(taskId)
      await h.idleThere()
      expect(await h.prompts()).toHaveLength(2)
      await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
      const sent = h.launches[1]!
      if (sent.kind !== 'send_session') throw new Error('Expected a returning session')
      h.online()
      if (oldPeer) {
        await vi.waitFor(() => expect(h.receipts()).toHaveLength(1), WAIT)
        await h.waits(taskId)
      } else {
        await h.asks(taskId, 2)
      }
      expect(h.receipts()).toEqual([{ sessionId: sent.sessionId, requestId: sent.requestId }])
      expect(h.launches).toHaveLength(2)
      expect(await h.sessions()).toHaveLength(1)
      expect(await h.prompts()).toHaveLength(2)
    },
  )

  it.each([false, true])(
    'accepts the original 0.2.17 sender messages (old peer: %s)',
    async (oldPeer) => {
      const h = await setup({ oldPeer })
      const taskId = await h.start()
      await h.asks(taskId)
      const sessionId = (await h.sessions())[0]!.id
      const hostId = THERE
      const text = 'Run the original review again'
      const requestId = 'legacy-send'
      const from = { sessionId: taskId, title: 'Build there', report: false as const }
      const before = h.requests.length
      // A 0.2.17 coordinator has no step ceiling to send, even if its own policy changed.
      const inspected = await h.bridge({ kind: 'inspect_session', hostId, sessionId })
      expect(inspected.ok).toBe(true)
      expect((inspected.data as RemoteSessionInspect).stepCeiling).toBe(oldPeer ? undefined : true)
      const sent = await h.bridge({
        kind: 'send_session',
        hostId,
        sessionId,
        text,
        from,
        requestId,
      })
      expect(sent.ok).toBe(true)
      await h.idleThere()
      expect(h.requests.slice(before)).toEqual([
        { method: 'sessions.toolInspect', params: { sessionId } },
        { method: 'sessions.toolSend', params: { sessionId, text, from, requestId } },
      ])
      expect(await h.mode(sessionId)).toBe('bypassPermissions')
      expect((await h.prompts())[1]).toContain(text)
    },
  )
})

describe('a step on a paired computer whose start got no answer (#10431)', () => {
  it('goes on with the session made there once the link is back', async () => {
    const h = await setup()
    h.fates.push('lost')
    const task = await h.start()
    await h.waits(task)
    await h.idleThere()
    h.online()
    await h.asks(task)
    expect(await h.sessions()).toHaveLength(1)
    expect(await h.prompts()).toHaveLength(1)
    expect(h.launches).toHaveLength(1)
    expect(h.launches[0]!.requestId).toEqual(expect.any(String))
    expect(h.receipts()).toEqual([{ sessionId: null, requestId: h.launches[0]!.requestId }])
  })

  it.each(['lost', 'hangs'] as const)(
    'goes on with it after this computer restarted meanwhile (%s)',
    async (fate) => {
      const h = await setup()
      h.fates.push(fate)
      const task = await h.start()
      await h.arrived(1)
      if (fate === 'lost') await h.waits(task)
      await h.idleThere()
      await h.restart()
      await h.asks(task)
      expect(h.launches).toHaveLength(1)
      expect(h.receipts()).toEqual([{ sessionId: null, requestId: h.launches[0]!.requestId }])
      expect(await h.sessions()).toHaveLength(1)
      expect(await h.prompts()).toHaveLength(1)
    },
  )

  it.each([false, true])('sends another round once (restarted: %s)', async (restarted) => {
    const h = await setup()
    const task = await h.start()
    const roundId = await h.asks(task)
    h.fates.push('lost')
    await h.request().request('tasks.answer', { taskId: task, roundId, outcome: 'Again' })
    await h.waits(task)
    await h.idleThere()
    if (restarted) await h.restart()
    else h.online()
    await h.asks(task, 2)
    expect(h.launches.map(({ kind }) => kind)).toEqual(['create_session', 'send_session'])
    const sessionId = (await h.sessions())[0]!.id
    expect(h.receipts()).toEqual([{ sessionId, requestId: h.launches[1]!.requestId }])
    expect(h.launches[1]!.requestId).not.toBe(h.launches[0]!.requestId)
    expect(await h.sessions()).toHaveLength(1)
    expect(await h.prompts()).toHaveLength(2)
  })

  it.each([false, true])(
    'retries only after the other computer confirms non-delivery (returning: %s)',
    async (returning) => {
      const h = await setup({ confirmsMissing: true })
      if (!returning) h.fates.push('dropped')
      const taskId = await h.start()
      if (returning) {
        const roundId = await h.asks(taskId)
        h.fates.push('dropped')
        await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
      }
      await h.waits(taskId)
      const sessionId = (await h.sessions())[0]?.id ?? null
      const lost = h.launches.at(-1)!
      expect(await h.prompts()).toHaveLength(returning ? 1 : 0)
      await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
      h.online()
      await h.asks(taskId, returning ? 2 : 1)
      expect(h.receipts()).toEqual([{ sessionId, requestId: lost.requestId }])
      expect(await h.sessions()).toHaveLength(1)
      expect(await h.mode((await h.sessions())[0]!.id)).toBe('default')
      expect(await h.prompts()).toHaveLength(returning ? 2 : 1)
    },
  )

  it.each(['closed', 'late', 'lost'] as const)(
    'keeps the original receipt when repinned after a %s response',
    async (fate) => {
      const h = await setup({})
      const taskId = await h.start()
      const roundId = await h.asks(taskId)
      h.fates.push(fate)
      await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
      await h.waits(taskId)
      await h.idleThere()
      const requestId = h.launches[1]!.requestId
      await h.request().request('tasks.pin', {
        taskId,
        stepId: 'build',
        pick: { agentId: 'claude-code', model: null, effort: null, permissionMode: 'ask' },
      })
      h.online()
      await h.asks(taskId, 2)
      expect(h.receipts()).toContainEqual({ sessionId: (await h.sessions())[0]!.id, requestId })
      expect(await h.prompts()).toHaveLength(2)
    },
  )

  it('waits for an accepted remote turn to stop before retriggering locally', async () => {
    const stop = Promise.withResolvers<void>()
    const h = await setup({ runningSecond: true, beforeStop: stop.promise })
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    h.fates.push('lost')
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    await h.waits(taskId)
    await vi.waitFor(async () => expect((await h.sessions())[0]?.status).toBe('running'), WAIT)
    const requestId = h.launches[1]!.requestId
    const stepId = 'build'
    const text = 'Rerun locally and cover the offline path'
    await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
    await h.request().request('tasks.pin', {
      taskId,
      stepId,
      pick: { agentId: 'claude-code', model: null, effort: null, host: 'local' },
    })
    const local = () => h.request().request('tasks.sessions', { taskId })
    try {
      const pending = await h.request().request('tasks.retriggerStep', { taskId, stepId, text })
      expect(pending.needs).toMatchObject([
        { kind: 'blocked', stepId, reason: { kind: 'host_offline', hostId: THERE } },
      ])
      expect(await local()).toHaveLength(0)
      h.online()
      await vi.waitFor(() => {
        expect(h.requests.map((r) => r.method)).toContain('sessions.toolStop')
      }, WAIT)
      expect(h.receipts()).toContainEqual({ sessionId, requestId })
      expect((await h.sessions())[0]?.status).toBe('running')
      expect(await local()).toHaveLength(0)
    } finally {
      stop.resolve()
    }
    await vi.waitFor(async () => {
      const [next] = await local()
      expect(next).toBeDefined()
      const snapshot = await h.request().request('sessions.snapshot', { sessionId: next!.id })
      expect(JSON.stringify(snapshot.entries)).toContain(text)
    }, WAIT)
    expect((await h.sessions())[0]?.lastTurn?.reason).toBe('cancelled')
    const methods = h.requests.map((r) => r.method)
    expect(methods.lastIndexOf('sessions.toolInspect')).toBeGreaterThan(
      methods.indexOf('sessions.toolStop'),
    )
    expect(h.launches).toHaveLength(2)
  })

  it('recovers on the original computer after a local repin and a restart', async () => {
    const h = await setup({})
    const taskId = await h.start()
    const roundId = await h.asks(taskId)
    const sessionId = (await h.sessions())[0]!.id
    h.fates.push('lost')
    await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
    await h.waits(taskId)
    await h.idleThere()
    const requestId = h.launches[1]!.requestId
    await h.request().request('tasks.pin', {
      taskId,
      stepId: 'build',
      pick: { agentId: 'claude-code', model: null, effort: null, host: 'local' },
    })
    await h.restart()
    h.online()
    await h.asks(taskId, 2)
    expect(h.receipts()).toContainEqual({ sessionId, requestId })
    expect((await h.view(taskId)).rounds.filter((r) => r.stepId === 'build').at(-1)).toMatchObject({
      hostId: THERE,
      sessionId,
    })
    expect(await h.prompts()).toHaveLength(2)
    expect(h.launches).toHaveLength(2)
  })

  it.each(['busy', 'rejected'] as const)(
    'uses the new local pin after the original host confirms non-delivery (%s)',
    async (why) => {
      const h = await setup({ confirmsMissing: why === 'rejected' ? why : true })
      const taskId = await h.start()
      const roundId = await h.asks(taskId)
      const sessionId = (await h.sessions())[0]!.id
      // Only a ceiling-aware send can leave a busy or rejected receipt.
      await h.request().request('tasks.update', { taskId, permissionMode: 'ask' })
      h.fates.push('dropped')
      await h.request().request('tasks.answer', { taskId, roundId, outcome: 'Again' })
      await h.waits(taskId)
      expect(h.launches[1]).toMatchObject({ stepCeiling: { level: 'ask' } })
      const requestId = h.launches[1]!.requestId
      const text = 'Include the field validation case'
      await h.request().request('tasks.pin', {
        taskId,
        stepId: 'build',
        pick: { agentId: 'claude-code', model: null, effort: null, host: 'local' },
      })
      await h.request().request('tasks.note', { taskId, text })
      expect(await h.request().request('tasks.sessions', { taskId })).toHaveLength(0)
      h.online()
      await vi.waitFor(async () => {
        expect(h.receipts()).toContainEqual({ sessionId, requestId })
        if (h.launches.length > 2) return
        const [next] = await h.request().request('tasks.sessions', { taskId })
        expect(next).toBeDefined()
        const local = await h.request().request('sessions.snapshot', { sessionId: next!.id })
        expect(JSON.stringify(local.entries)).toContain(text)
      }, WAIT)
      expect(h.launches).toHaveLength(2)
      expect(await h.prompts()).toHaveLength(1)
    },
  )

  it('keeps waiting when the other computer has no record of the request', async () => {
    const h = await setup()
    h.fates.push('dropped')
    const taskId = await h.start()
    await h.waits(taskId)
    h.online()
    await vi.waitFor(() => expect(h.receipts()).toHaveLength(1), WAIT)
    await h.waits(taskId)
    expect(h.receipts()).toEqual([{ sessionId: null, requestId: h.launches[0]!.requestId }])
    expect(h.launches).toHaveLength(1)
    expect(await h.sessions()).toHaveLength(0)
  })

  it('sends a note written meanwhile to the session made there', async () => {
    const h = await setup()
    h.fates.push('lost')
    const taskId = await h.start()
    await h.waits(taskId)
    await h.idleThere()
    await h.request().request('tasks.retry', { taskId, stepId: 'build', note: 'Use the new API' })
    h.online()
    await h.asks(taskId)
    expect(await h.sessions()).toHaveLength(1)
    const prompts = await h.prompts()
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).not.toContain('Use the new API')
    expect(prompts[1]).toContain('Use the new API')
  })

  it('starts anew after a refusal, and when that computer was never reached', async () => {
    const h = await setup()
    h.fates.push('unreached', 'refused')
    const taskId = await h.start()
    await h.waits(taskId)
    h.online()
    await vi.waitFor(async () => {
      expect((await h.view(taskId)).rounds.at(-1)!.state).toBe('stuck')
    }, WAIT)
    await h.request().request('tasks.retry', { taskId, stepId: 'build' })
    await h.asks(taskId)
    expect(new Set(h.launches.map(({ requestId }) => requestId)).size).toBe(3)
    expect(await h.sessions()).toHaveLength(1)
  })
})

describe('a step on a paired computer that waits for the user (#9780)', () => {
  it('waits through a restart here, and goes on with the answer given there', async () => {
    const h = await setup()
    h.reports({ waiting_for_user: 'May I publish 1.2?' })
    const taskId = await h.start()
    const waits = () =>
      vi.waitFor(async () => {
        expect((await h.view(taskId)).needs).toEqual([
          expect.objectContaining({ kind: 'asking', question: 'May I publish 1.2?' }),
        ])
      }, WAIT)
    await waits()
    await h.restart()
    await waits()
    expect(await h.prompts()).toHaveLength(1)
    h.reports({ outcome: 'Built', note: 'Did it.' })
    const [session] = await h.sessions()
    await h.there.request('sessions.prompt', {
      sessionId: session!.id,
      content: [{ type: 'text', text: 'Yes, publish it.' }],
    })
    await h.asks(taskId)
    expect(await h.prompts()).toHaveLength(2)
  })

  it('does not take a note on the task for the answer (#10625)', async () => {
    const h = await setup()
    h.reports({ waiting_for_user: 'May I publish 1.2?' })
    const taskId = await h.start()
    const question = async () => (await h.view(taskId)).rounds[0]!.question
    await vi.waitFor(async () => expect(await question()).toBe('May I publish 1.2?'), WAIT)
    h.reports({ outcome: 'Built', note: 'Did it.' })
    const heard = h.inspected()
    await h.request().request('tasks.note', { taskId, text: 'Mind the changelog' })
    await vi.waitFor(async () => expect(await h.prompts()).toHaveLength(2), WAIT)
    await h.idleThere()
    await vi.waitFor(() => expect(h.inspected()).toBeGreaterThan(heard), WAIT)
    const [session] = await h.sessions()
    expect(session!.userTurnAt ?? 0).toBeLessThan(session!.lastTurn!.endedAt)
    expect(await question()).toBe('May I publish 1.2?')
    await h.there.request('sessions.prompt', {
      sessionId: session!.id,
      content: [{ type: 'text', text: 'Yes, publish it.' }],
    })
    await h.asks(taskId)
    expect(await question()).toBeUndefined()
  })
})
