// Writes racing a synced removal must not carry a routine's old access into a user session.
import { cp, realpath } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type { HostEvent, SessionSummary } from '@shared/agent-host'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import type { UserContent } from '@shared/thread'
import { hostSettings } from '../../main/settings-schema'
import type { AgentConnection } from '../connection'
import type { Live } from '../sessions/live'
import type { RunningTurns } from '../sessions/running-turns'
import type { SessionRecord } from '../storage'
import {
  startTestHost,
  type TestHost,
  type TestHostOptions,
  type TestPort,
} from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 30_000 })
const PATIENT = { timeout: 30_000 } // the defaults are short on a busy runner
const SETTINGS: HostSettings = {
  ...hostSettings(DEFAULT_SETTINGS, 'en'),
  agents: { codex: { enabled: true } },
  // A computer short of memory would let an agent go in the middle of a step.
  idleSessions: { ...DEFAULT_SETTINGS.idleSessions, release: 'never' },
  initialSetupDone: true,
  downloadService: false,
  marketplaceCatalog: false,
}

/** An agent with a mode of full access. */
const CODEX: TestHostOptions = {
  settings: SETTINGS,
  fakeAs: ['codex'],
  agentEnv: { FAKE_AGENT_EXTRA_MODES: 'read-only,workspace-write,agent,agent-full-access' },
}

interface Started {
  host: TestHost
  window: TestPort
}

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

async function start(options: TestHostOptions = {}): Promise<Started> {
  const host = await startTestHost({
    ...CODEX,
    sessionTimings: { checkpointMs: 10 },
    onTerminalCall: () => ({ result: { kind: 'list', terminals: [] } }),
    ...options,
  })
  hosts.push(host)
  return { host, window: host.connect() }
}

const until = (window: TestPort, check: () => boolean) => window.until(check, PATIENT.timeout)

const untilStatus = (window: TestPort, sessionId: string, status: SessionSummary['status']) =>
  until(window, () => window.summary(sessionId)?.status === status)

async function createRoutine(window: TestPort): Promise<string> {
  const { id } = await window.request('routines.create', {
    name: 'Triage',
    prompt: 'Look at the new issues',
    agentId: 'codex',
    permissionMode: 'full-access',
    allowSubsessions: true,
    projectPath: null,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 15,
    keptRunSessions: 10,
  })
  return id
}

async function run({ window }: Started, routineId: string) {
  const { id } = await window.request('routines.runNow', { routineId })
  const latest = () =>
    window.events.findLast(
      (event): event is Extract<HostEvent, { type: 'routine.run' }> =>
        event.type === 'routine.run' && event.run.id === id,
    )?.run
  await until(window, () => latest()?.endedAt != null)
  expect(latest()?.status).toBe('succeeded')
  const sessionId = latest()!.sessionId!
  await untilStatus(window, sessionId, 'ready')
  return sessionId
}

/** Writes in a session as the user, and waits for the agent's answer. */
async function write(window: TestPort, sessionId: string, text: string): Promise<void> {
  await window.open(sessionId)
  const turns = () => window.entries(sessionId).filter((entry) => entry.kind === 'turn_end').length
  const before = turns()
  await send(window, sessionId, text)
  await until(window, () => turns() > before)
  await untilStatus(window, sessionId, 'ready')
}

const deleteElsewhere = ({ host }: Started, routineId: string) =>
  host.host.routines.syncDeleteTemplate(routineId)

const modeOf = (window: TestPort, sessionId: string) =>
  window.thread(sessionId).session.config.find((option) => option.category === 'mode')?.value

const send = (window: TestPort, sessionId: string, text: string) =>
  window.request('sessions.prompt', { sessionId, content: [{ type: 'text', text }] })

/** Waits for the answer in a session that was started with a message. */
async function untilAnswered(window: TestPort, sessionId: string): Promise<void> {
  await window.open(sessionId)
  await until(window, () => window.entries(sessionId).some(({ kind }) => kind === 'turn_end'))
  await untilStatus(window, sessionId, 'ready')
}

const LOOK_CLOSER = { prompt: 'Look closer', options: {}, report: false }

/** Has the session's agent start another, in the session's own folder without `projectPath`. */
async function startFrom({ host, window }: Started, sessionId: string, projectPath?: string) {
  const options = { ...LOOK_CLOSER, projectPath }
  const started = await host.host.sessions.startFromTool(sessionId, options)
  await untilAnswered(window, started)
  return started
}

/** Two sessions the agent of a run starts, and two more below the one in another project. */
async function startBelow(started: Started, runId: string, folder: string) {
  const { window } = started
  const besides = await startFrom(started, runId)
  const elsewhere = await startFrom(started, runId, folder)
  // An agent passes its access on while it works on what the user asked.
  await send(window, elsewhere, '/cancel')
  await untilStatus(window, elsewhere, 'running')
  const deeper = await startFrom(started, elsewhere)
  await window.request('sessions.cancel', { sessionId: elsewhere })
  await untilStatus(window, elsewhere, 'ready')
  const { id: byHand } = await window.request('sessions.create', {
    agentId: 'codex',
    projectPath: folder,
    parentId: elsewhere,
    prompt: [{ type: 'text', text: 'Look closer' }],
  })
  await untilAnswered(window, byHand)
  return { besides, elsewhere, deeper, byHand }
}

it.each(['open', 'prompt', 'mode'] as const)(
  'guards later runs during the first inspection on %s',
  async (action) => {
    const started = await start()
    const { host, window } = started
    const routineId = await createRoutine(window)
    const ids = [await run(started, routineId), await run(started, routineId)]
    const phone = host.connect({ id: 'phone', name: 'Phone' })
    const sessions = host.host.sessions
    const inspect = sessions.mustStay.bind(sessions)
    let target = ''
    let result: Promise<unknown> | undefined
    vi.spyOn(sessions, 'mustStay').mockImplementationOnce(async (first) => {
      target = ids.find((id) => id !== first)!
      if (action === 'open') await phone.request('sessions.open', { sessionId: target })
      else {
        const request =
          action === 'prompt'
            ? send(window, target, 'Continue')
            : window.request('sessions.setConfigOption', {
                sessionId: target,
                optionId: 'mode',
                value: 'plan',
              })
        result = request.then(
          () => sessions.summary(target).origin,
          () => 'failed',
        )
      }
      return inspect(first)
    })
    await Promise.all([deleteElsewhere(started, routineId), deleteElsewhere(started, routineId)])
    if (action !== 'open') expect(await result).toBe('user')
    expect(sessions.summary(target)).toMatchObject({ origin: 'user', routine: null })
    expect(sessions.has(ids.find((id) => id !== target)!)).toBe(false)
  },
)

it.each([true, false])(
  'waits for the entire retained run before a child prompt (success: %s)',
  async (success) => {
    const started = await start()
    const { host, window } = started
    const routineId = await createRoutine(window)
    const root = await run(started, routineId)
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const child = await startFrom(started, root)
    const sessions = host.host.sessions
    const internal = sessions as unknown as { narrowMode(record: SessionRecord): Promise<void> }
    const narrow = internal.narrowMode.bind(sessions)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(internal, 'narrowMode').mockImplementationOnce(async (record) => {
      entered.resolve()
      await release.promise
      if (!success) throw new Error('cannot keep')
      await narrow(record)
    })
    const deleting = tryDelete(started, routineId)
    await entered.promise
    const prompt = send(window, child, 'After removal').then(
      () => sessions.summary(root).origin,
      () => 'refused',
    )
    await sessions.open(child)
    release.resolve()
    expect(await deleting).toBe(success ? 'deleted' : 'cannot keep')
    expect(await prompt).toBe(success ? 'user' : 'refused')
    if (!success) await deleteElsewhere(started, routineId)
    await window.open(child)
    expect(modeOf(window, child)).toBe('agent')
  },
)

it.each(['moved', 'left', 'switch'] as const)(
  'blocks %s writes until the family loses inherited access',
  async (action) => {
    const started = await start()
    const { host, window } = started
    const routineId = await createRoutine(window)
    const root = await run(started, routineId)
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const folder = await realpath(await tempFolder('yuyu-moved-'))
    const below = await startBelow(started, root, folder)
    const child = action === 'switch' ? below.besides : below.byHand
    if (action === 'moved')
      await window.request('sessions.setTopLevel', { sessionId: child, topLevel: true })
    if (action === 'left')
      await window.request('sessions.archive', { sessionId: below.elsewhere, subSessions: false })
    await window.open(child)
    expect(modeOf(window, child)).toBe('agent-full-access')
    const internal = host.host.sessions as unknown as {
      narrowMode(record: SessionRecord): Promise<void>
      sendPrompt(live: { id: string }): void
      beginHandoff(live: { id: string }): unknown
      runRemovals: { beforeWrite(id: string): Promise<void> | undefined }
    }
    const narrow = internal.narrowMode.bind(internal)
    const sent = vi.spyOn(internal, 'sendPrompt')
    const handoff = vi.spyOn(internal, 'beginHandoff')
    const waiting = vi.spyOn(internal.runRemovals, 'beforeWrite')
    for (const success of [false, true]) {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      vi.spyOn(internal, 'narrowMode').mockImplementationOnce(async (record) => {
        entered.resolve()
        await release.promise
        if (!success) throw new Error('cannot keep')
        await narrow(record)
      })
      const deleting = tryDelete(started, routineId)
      await entered.promise
      const sending =
        action === 'switch'
          ? window.request('sessions.switchAgent', {
              sessionId: child,
              agentId: 'codex',
              content: [{ type: 'text', text: 'After removal' }],
            })
          : send(window, child, 'After removal')
      let settled = false
      const outcome = sending
        .then(
          () => host.host.sessions.summary(root).origin,
          (error: unknown) => error,
        )
        .finally(() => {
          settled = true
        })
      try {
        await vi.waitFor(
          () =>
            expect(
              settled || waiting.mock.results.some((result) => result.value !== undefined),
            ).toBe(true),
          PATIENT,
        )
        expect(sent).not.toHaveBeenCalled()
        expect(handoff).not.toHaveBeenCalled()
        expect(settled).toBe(false)
      } finally {
        release.resolve()
        await deleting
        await outcome
      }
      expect(await deleting).toBe(success ? 'deleted' : 'cannot keep')
      if (!success) {
        expect(await outcome).toMatchObject({ code: 'busy' })
        expect(sent).not.toHaveBeenCalled()
        waiting.mockClear()
      } else {
        expect(await outcome).toBe('user')
        expect(sent).toHaveBeenCalledOnce()
        await window.open(child)
        expect(modeOf(window, child)).toBe('agent')
      }
    }
  },
)

it.each([false, true])(
  'rejects tool starts during synced removal (detached: %s)',
  async (detach) => {
    const started = await start()
    const routineId = await createRoutine(started.window)
    const root = await run(started, routineId)
    const child = await startFrom(
      started,
      root,
      await realpath(await tempFolder('yuyu-tool-child-')),
    )
    const sessions = started.host.host.sessions
    const finish = sessions.runRemovals.watch(routineId)
    try {
      await expect(sessions.startFromTool(child, { ...LOOK_CLOSER, detach })).rejects.toMatchObject(
        { code: 'not_found' },
      )
    } finally {
      finish(false)
    }
  },
)

it('releases blocked writes on shutdown and lets the session continue after restart', async () => {
  const userDataPath = await tempFolder('yuyu-removal-restart-')
  const first = await start({ userDataPath })
  const routineId = await createRoutine(first.window)
  const root = await run(first, routineId)
  const child = await startFrom(first, root)
  const sessions = first.host.host.sessions
  const finish = sessions.runRemovals.watch(routineId)
  const blocked = sessions.runRemovals.beforeWrite(child)
  expect(blocked).toBeDefined()
  let outcome: unknown
  const result = blocked!.catch((error: unknown) => {
    outcome = error
  })
  try {
    await first.host.stop()
    expect(outcome).toMatchObject({ code: 'busy' })
  } finally {
    finish(false)
    await result
  }
  const second = await start({ userDataPath })
  await second.window.open(child)
  await write(second.window, child, 'Continue after restart')
})

it.each(
  (
    ['resumeQueue', 'retry', 'prepared', 'create', 'creating', 'adopt', 'dispatch'] as const
  ).flatMap((action) => [true, false].map((success) => ({ action, success }))),
)(
  'checks the final dispatch during revocation for $action (success: $success)',
  async ({ action, success }) => {
    const started = await start()
    const { host, window } = started
    const routineId = await createRoutine(window)
    const root = await run(started, routineId)
    await window.request('sessions.pin', { sessionId: root, pinned: true })
    const folder = await realpath(await tempFolder('yuyu-child-'))
    const child = await startFrom(started, root, folder)
    const phone = host.connect({ id: 'phone', name: 'Phone' })
    const internal = host.host.sessions as unknown as {
      narrowMode(record: SessionRecord): Promise<void>
      withCommand(
        live: Live,
        content: UserContent[],
      ): Promise<{ live: Live; content: UserContent[] }>
      runRemovals: { beforeWrite(id: string): Promise<void> | undefined }
      inheritedParentModeOf(id: string): Promise<unknown>
      runningTurns: RunningTurns
      live: Map<string, Live>
    }
    const content = (text: string): UserContent[] => [{ type: 'text', text }]
    if (action === 'resumeQueue') {
      await send(window, child, '/cancel')
      await untilStatus(window, child, 'running')
      for (const text of ['first', 'second']) {
        await window.request('sessions.queue', { sessionId: child, content: content(text) })
      }
      await window.request('sessions.cancel', { sessionId: child })
      await window.until(() => window.thread(child).session.queuePaused === true)
      await untilStatus(window, child, 'ready')
    }
    if (action === 'retry') {
      await send(window, child, '/error --silent')
      await window.untilEntry(
        child,
        (entry) => entry.kind === 'notice' && entry.cause === 'turn_failed',
      )
      await untilStatus(window, child, 'ready')
    }
    expect(modeOf(window, child)).toBe('agent-full-access')
    const connection = internal.live.get(child)!.connection!
    const prompt = connection.prompt.bind(connection)
    const sent: { text: string; mode: unknown }[] = []
    vi.spyOn(connection, 'prompt').mockImplementation((...args) => {
      const live = [...internal.live.values()].find((item) => item.record.acpSessionId === args[0])
      sent.push({
        text: JSON.stringify(args[1]),
        mode: live?.thread.session.config.find((item) => item.category === 'mode')?.value,
      })
      return prompt(...args)
    })
    const checked = vi.spyOn(internal.runRemovals, 'beforeWrite')
    const preparedId =
      action === 'adopt'
        ? (
            await window.request('sessions.prepare', {
              agentId: 'codex',
              projectPath: folder,
              parentId: child,
            })
          ).id
        : undefined
    const inherit = vi.spyOn(internal, 'inheritedParentModeOf')
    const ready = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const create = () =>
      window.request('sessions.create', {
        agentId: 'codex',
        projectPath: folder,
        parentId: child,
        preparedId,
        prompt: content('created'),
      })
    let prepared: Promise<unknown> | undefined
    if (action === 'creating') {
      const agents = host.host.agents
      const sync = agents.syncExternalConfig.bind(agents)
      vi.spyOn(agents, 'syncExternalConfig').mockImplementationOnce(async (...args) => {
        const result = await sync(...args)
        ready.resolve()
        await resume.promise
        return result
      })
      prepared = create()
      await ready.promise
    }
    if (action === 'prepared') {
      const command = internal.withCommand.bind(internal)
      vi.spyOn(internal, 'withCommand').mockImplementationOnce(async (...args) => {
        const result = await command(...args)
        ready.resolve()
        await resume.promise
        return result
      })
      prepared = send(window, child, 'prepared')
      await ready.promise
    } else if (action === 'dispatch') {
      const give = internal.runningTurns.give.bind(internal.runningTurns)
      vi.spyOn(internal.runningTurns, 'give').mockImplementationOnce(async (...args) => {
        const result = await give(...args)
        ready.resolve()
        await resume.promise
        return result
      })
      prepared = send(window, child, 'dispatch')
      await ready.promise
    }
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const narrow = internal.narrowMode.bind(internal)
    vi.spyOn(internal, 'narrowMode').mockImplementationOnce(async (record) => {
      entered.resolve()
      await release.promise
      if (!success) throw new Error('cannot keep')
      await narrow(record)
    })
    const deleting = tryDelete(started, routineId)
    await entered.promise
    const request = () =>
      action === 'resumeQueue'
        ? phone.request('sessions.resumeQueue', { sessionId: child })
        : action === 'retry'
          ? window.request('sessions.retry', { sessionId: child })
          : create()
    const sending = prepared ?? request()
    resume.resolve()
    const outcome = sending.then(
      () => 'sent',
      (error: unknown) => error,
    )
    try {
      await vi.waitFor(
        () =>
          expect(
            sent.length > 0 || checked.mock.results.some((result) => result.value !== undefined),
          ).toBe(true),
        PATIENT,
      )
      if (action === 'create' || action === 'creating')
        expect(inherit.mock.calls.some(([id]) => id === child)).toBe(false)
      expect(sent.map((item) => item.mode)).toEqual([])
    } finally {
      release.resolve()
      await deleting
      await outcome
    }
    expect(await deleting).toBe(success ? 'deleted' : 'cannot keep')
    if (!success) {
      if (action === 'dispatch') {
        // The RPC already returned before removal began. Its turn must remain retryable.
        await window.untilEntry(
          child,
          (entry) => entry.kind === 'notice' && entry.cause === 'turn_failed',
        )
        await untilStatus(window, child, 'ready')
        expect(sent).toEqual([])
        await window.request('sessions.retry', { sessionId: child })
      } else {
        expect(await outcome).toMatchObject({ code: 'busy' })
        expect(sent).toEqual([])
        if (action === 'resumeQueue')
          expect(window.thread(child).session).toMatchObject({
            queuePaused: true,
            queue: [expect.anything(), expect.anything()],
          })
        if (action === 'prepared') await send(window, child, 'prepared')
        else await request()
      }
    } else expect(await outcome).toBe('sent')
    const expected = {
      resumeQueue: ['first', 'second'],
      retry: ['/error'],
      prepared: ['prepared'],
      dispatch: ['dispatch'],
      create: ['created'],
      creating: ['created'],
      adopt: ['created'],
    }[action]
    await vi.waitFor(() => expect(sent).toHaveLength(expected.length), PATIENT)
    expect(sent.map((item) => item.mode)).toEqual(
      expected.map(() => (success ? 'agent' : 'agent-full-access')),
    )
    expected.forEach((text, index) => expect(sent[index]!.text).toContain(text))
  },
)

const tryDelete = (started: Started, routineId: string) =>
  deleteElsewhere(started, routineId).then(
    () => 'deleted',
    (error: Error) => error.message,
  )

/** A run that stays with a session below it, both closed, at an agent slow to take a setting. */
async function closedBelow() {
  const options = { userDataPath: await tempFolder('yuyu-kept-runs-') }
  const first = await start(options)
  const routineId = await createRoutine(first.window)
  const runId = await run(first, routineId)
  await first.window.request('sessions.pin', { sessionId: runId, pinned: true })
  const below = await startFrom(first, runId)
  await first.host.stop()

  const slow = { FAKE_AGENT_SET_CONFIG_MS: '500' }
  const second = await start({ ...options, agentEnv: { ...CODEX.agentEnv, ...slow } })
  const { host, window } = second
  await window.open(below)
  expect(modeOf(window, below)).toBe('agent-full-access')
  const internals = host.host.sessions as unknown as {
    narrowMode(record: SessionRecord): Promise<void>
    setConfigOptionInternal(
      sessionId: string,
      optionId: string,
      value: string,
      options: object,
    ): Promise<void>
    flushed(live: { id: string }): Promise<void>
    revive(id: string): Promise<object>
    attachClosed(live: object): Promise<AgentConnection>
    live: Map<string, Live>
    release(live: object, why: string): void
    releasing: Map<string, Promise<void>>
  }
  /** Has `during` happen while the lower mode of the session below is being stored. */
  const whileStoring = (during: () => Promise<void>) => {
    const flushed = internals.flushed.bind(host.host.sessions)
    let once = false
    vi.spyOn(internals, 'flushed').mockImplementation(async (live) => {
      await flushed(live)
      if (live.id !== below || once) return
      once = true
      await during()
    })
  }
  /** Sends the session below a message of a Bot that may only read. */
  const sendFromBot = (text: string) =>
    host.host.sessions.sendFromBot(below, text, {
      sessionId: 'chat',
      title: 'Issues',
      report: false,
      bot: { id: 'issues', name: 'Issues', level: 'read' },
    })
  /** Waits until the session below has `mode`, shown and stored. */
  const untilMode = async (mode: string) => {
    await vi.waitFor(() => expect(modeOf(window, below)).toBe(mode), PATIENT)
    await vi.waitFor(async () => {
      const thread = await host.host.threads!.head(below)
      expect(thread?.session.config.find(({ category }) => category === 'mode')?.value).toBe(mode)
    }, PATIENT)
  }
  return { second, window, routineId, below, internals, whileStoring, sendFromBot, untilMode }
}

it('holds a Bot prompt until the agent takes its lower mode', async () => {
  const kept = await closedBelow()
  const { second, window, routineId, below, internals } = kept
  await write(window, below, 'Go on')
  const setting = vi.spyOn(internals, 'setConfigOptionInternal')
  const modes = () =>
    setting.mock.calls.flatMap(([id, option, mode]) =>
      id === below && option === 'mode' ? [mode] : [],
    )
  const untilSet = (count: number) =>
    vi.waitFor(() => expect(modes()).toHaveLength(count), { ...PATIENT, interval: 10 })
  // A Bot cannot prompt before the agent has applied its own lower mode.
  const live = internals.live.get(below)!
  const connection = live.connection!
  const dispatch = connection.prompt.bind(connection)
  let modeAtDispatch: unknown
  const prompt = vi.spyOn(connection, 'prompt').mockImplementation((...args) => {
    modeAtDispatch = live.thread.session.config.find((option) => option.category === 'mode')?.value
    return dispatch(...args)
  })
  kept.whileStoring(async () => {
    await untilSet(2)
    expect(prompt).not.toHaveBeenCalled()
  })
  const deleted = tryDelete(second, routineId)
  await untilSet(1)
  await kept.sendFromBot('/error')
  const outcome = await deleted
  await untilSet(3)
  expect(prompt).toHaveBeenCalledOnce()
  expect(modeAtDispatch).toBe('read-only')
  await kept.untilMode('agent')
  expect(modes()).toEqual(['agent', 'read-only', 'agent'])
  expect(outcome).toBe('deleted')
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
})

const releaseTimings = [
  'while it waits for another change',
  'while its agent takes the lower mode',
  'before its stored thread is read',
] as const

it.each(releaseTimings)('checks user sends after a release %s', async (when) => {
  const { second, window, routineId, below, internals, untilMode } = await closedBelow()
  const threads = second.host.host.threads!
  const set = (optionId: string, value: string) =>
    window.request('sessions.setConfigOption', { sessionId: below, optionId, value })
  await write(window, below, 'Go on')
  const connection = internals.live.get(below)!.connection!
  const resume = connection.resumeSession.bind(connection)
  const resuming = vi.spyOn(connection, 'resumeSession').mockImplementation(async (...args) => {
    // real-time: let the fake agent finish the pending mode changes during reconnect.
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    return resume(...args)
  })
  const letGo = () => {
    internals.release(internals.live.get(below)!, 'test')
    return internals.releasing.get(below)
  }
  const ends = () => window.entries(below).filter(({ kind }) => kind === 'turn_end').length
  const before = ends()
  const reconnecting: Promise<unknown>[] = []
  let sending: Promise<unknown> | undefined
  const reconnect = () => {
    // An internal reconnect can overlap the check. A user send waits for it.
    sending = send(window, below, 'Go on').then(
      () => 'accepted',
      (error: unknown) => error,
    )
    return internals.revive(below).then((live) => internals.attachClosed(live))
  }
  const narrowing = vi.spyOn(internals, 'narrowMode')
  const narrows = () => narrowing.mock.calls.some(([record]) => record.id === below)
  const head = threads.head.bind(threads)
  vi.spyOn(threads, 'head').mockImplementation(async (sessionId) => {
    const stored = await head(sessionId)
    if (sessionId === below && narrows() && reconnecting.length === 0) {
      reconnecting.push(reconnect())
      await vi.waitFor(() => expect(resuming).toHaveBeenCalled(), PATIENT)
    }
    return stored
  })

  if (when === 'before its stored thread is read') await letGo()
  // Its answer may come once the session is gone.
  const effort = when === 'while it waits for another change' && set('thought_level', 'high')
  const setting = vi.spyOn(internals, 'setConfigOptionInternal')
  const deleted = tryDelete(second, routineId)
  if (effort) {
    await vi.waitFor(() => expect(narrows()).toBe(true), PATIENT)
    await second.host.host.agents.defaultMode('codex', second.host.project)
    await new Promise((resolve) => setImmediate(resolve))
    void letGo()
    reconnecting.push(
      reconnect(),
      effort.catch(() => {}),
    )
  } else if (when === 'while its agent takes the lower mode') {
    const lowers = [below, 'mode', 'agent', expect.anything()] as const
    await vi.waitFor(() => expect(setting).toHaveBeenCalledWith(...lowers), PATIENT)
    await letGo()
  }
  const outcome = await deleted
  await Promise.all(reconnecting)
  await window.open(below)
  expect(sending).toBeDefined()
  if (outcome === 'deleted') {
    expect(await sending).toBe('accepted')
    await until(window, () => ends() > before)
    await untilStatus(window, below, 'ready')
  } else {
    expect(await sending).toMatchObject({ code: 'busy' })
    expect(ends()).toBe(before)
  }
  expect(resuming).toHaveBeenCalledOnce()
  // Where that failed, the next try takes it back.
  await deleteElsewhere(second, routineId)
  await untilMode('agent')
  await set('thought_level', 'low')
  await untilMode('agent')
  expect(outcome).toMatch(/^deleted$|is not stored yet$/)
  if (outcome !== 'deleted') expect(ends()).toBe(before)
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
})

it('does not widen an already read-only run on disk when removing a routine', async () => {
  const userDataPath = await tempFolder('yuyu-kept-runs-')
  const options = { userDataPath }
  const first = await start(options)
  const routineId = await createRoutine(first.window)
  const pinned = await run(first, routineId)
  await first.window.request('sessions.pin', { sessionId: pinned, pinned: true })
  const below = await startFrom(first, pinned)
  await first.host.stop()

  // Threads are stored some time after they change, which this host does not live to see.
  const second = await start({ ...options, sessionTimings: { checkpointMs: 3_600_000 } })
  for (const sessionId of [pinned, below]) await write(second.window, sessionId, 'Go on')
  // The resumed run may already be read-only. Removing the routine must never widen it.
  const current = modeOf(second.window, pinned)
  expect(['read-only', 'agent', 'agent-full-access']).toContain(current)
  expect(modeOf(second.window, below)).toBe('agent-full-access')
  const expected = current === 'read-only' ? 'read-only' : 'agent'
  await deleteElsewhere(second, routineId)
  const left = await tempFolder('yuyu-kept-runs-crash-')
  await cp(userDataPath, left, { recursive: true, filter: (file) => !file.endsWith('.tmp') })

  const { window } = await start({ ...options, userDataPath: left })
  expect((await window.request('routines.list', undefined)).routines).toEqual([])
  for (const sessionId of [pinned, below]) {
    await window.open(sessionId)
    expect(modeOf(window, sessionId)).toBe(sessionId === pinned ? expected : 'agent')
  }
})
