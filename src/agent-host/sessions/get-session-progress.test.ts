import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostBridgeTarget, RemoteSessionInspect } from '@shared/host-dispatch'
import { DEFAULT_STARTED_LIMITS } from '@shared/started-sessions'
import type { ConfigOption, Patch, StopReason } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { Caller } from '../artifacts/tools'
import type { AgentConnection, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import type { SessionDispatcher } from '../session-dispatcher'
import { SessionTools } from '../session-tools'
import { SESSION_TOOLS } from '../session-tools/schema'
import type { MapperEffect } from '../session-updates'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import type { SessionEvents } from './deps'

let dir = ''
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-get-session-progress-'))
})

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    manager.shutdown()
    await manager.flush()
  }
  await rm(dir, { recursive: true, force: true })
})

function resultText(result: CallToolResult): string {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

async function setup() {
  const repo = path.join(dir, 'repo')
  await mkdir(repo, { recursive: true })

  let clock = Date.parse('2026-12-26T00:00:00.000Z')
  const targets = new Map<string, SessionTarget>()
  const finishTurns = new Map<string, () => void>()
  let turnSeq = 0
  let nativeSeq = 0

  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    close: () => {},
    reopen: () => {},
    register: (id: string, target: SessionTarget) => void targets.set(id, target),
    unregister: (id: string) => void targets.delete(id),
    newSession: async () => ({ sessionId: `acp-${++nativeSeq}`, config: [] }),
    resumeSession: async () => ({ config: [] }),
    loadSession: async () => ({ config: [] }),
    closeSession: async () => {},
    cancel: async (nativeId: string) => {
      finishTurns.get(nativeId)?.()
    },
    collect: async () => [],
    prompt: async (nativeId: string) => {
      turnSeq += 1
      await new Promise<void>((resolve) => {
        finishTurns.set(nativeId, resolve)
      })
      finishTurns.delete(nativeId)
      return { stopReason: 'end_turn' as StopReason, tokens: null, models: [] }
    },
  } as unknown as AgentConnection

  const capabilities = {
    loadSession: false,
    resumeSession: true,
    closeSession: true,
    listSessions: false,
    ownTitles: null,
    prompt: { image: false, audio: false, embeddedContext: false },
  }
  const runtime = { agentId: 'claude-code' as const, connection, init: { capabilities } }
  const agents = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'Claude Code',
    status: () => ({
      id: 'claude-code' as const,
      state: 'ready' as const,
      capabilities,
      limits: [],
    }),
    runtime: () => runtime,
    ensureReady: async () => runtime,
    runningConfig: () => ({ folder: null, chosen: null }),
    environmentConfig: () => null,
    signedIn: () => {},
    authRequired: () => {},
    sessionsChanged: () => {},
    whileOpening: <T>(_id: string, opening: Promise<T>) => opening,
    restoreConfig: (_id: string, config: ConfigOption[]) => config,
    hasContext: () => false,
    refreshLimits: async () => {},
    onExit: () => () => {},
    onSignedIn: () => () => {},
    onAccountChanged: () => () => {},
  } as unknown as AgentManager

  const events = new Proxy({} as Record<string, unknown>, {
    get: () => () => {},
  }) as unknown as SessionEvents

  const sessions = new SessionManager({
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    threads: null,
    agents,
    projects: {
      list: () => [{ path: repo, name: 'repo', missing: false, lastOpenedAt: clock }],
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
        startedSessions: DEFAULT_STARTED_LIMITS,
      }) as ReturnType<ConstructorParameters<typeof SessionManager>[0]['settings']>,
    portOpen: () => true,
    now: () => clock,
  } as ConstructorParameters<typeof SessionManager>[0])
  managers.push(sessions)
  await sessions.load()

  const remoteHost: HostBridgeTarget = {
    hostId: 'peer-host',
    name: 'Peer Box',
    platform: 'linux',
    online: true,
    self: false,
    projects: [{ path: repo, name: 'repo' }],
    agents: [],
    load: { cpuPct: 10, memPct: 20, workingSessions: 1 },
  }
  let simulateLegacyRemoteHost = false
  const dispatcher = {
    resolveHost: async () => remoteHost,
    isRemoteStartedBy: () => true,
    listRemoteSessions: async () => sessions.list(),
    inspectRemoteSession: async (
      _hostId: string,
      sessionId: string,
    ): Promise<RemoteSessionInspect> => {
      const inspected = await sessions.toolInspectSession(sessionId)
      if (!simulateLegacyRemoteHost) return inspected
      const legacySummary = { ...inspected.summary }
      delete legacySummary.plan
      const legacy: RemoteSessionInspect = {
        summary: legacySummary,
        lastReply: inspected.lastReply,
        mode: inspected.mode,
        choices: inspected.choices,
        held: inspected.held,
      }
      return legacy
    },
  } as unknown as SessionDispatcher

  const tools = new SessionTools({
    info: (id) => sessions.sessionInfo(id),
    list: (projectPath) => sessions.toolSessions(projectPath),
    listAll: () => sessions.allToolSessions(),
    lastReply: (id) => sessions.lastReply(id),
    rename: (id, title) => sessions.renameByAgent(id, title),
    work: (id) => sessions.runningWork([id]),
    archiveAfterTurn: (id, agentName) => sessions.archiveWhenIdle(id, agentName),
    archiveNow: (id, agentName) => sessions.archiveStarted(id, agentName),
    unarchive: (id) => sessions.unarchive(id),
    markRead: (id, opts) => sessions.markReadFromTool(id, opts),
    start: (callerId, params) => sessions.startFromTool(callerId, params),
    carried: (callerId, agentId) => sessions.carriedOptions(callerId, agentId),
    agentOptions: () => null,
    readOptions: async () => {},
    choices: (id) => sessions.toolChoices(id),
    held: (id) => sessions.firstHeld(id),
    send: (id, text, from, now, check) =>
      sessions.sendFromTool(id, text, from, now, undefined, check),
    stop: async () => ({
      stoppedTurn: false,
      clearedQueue: 0,
      stoppedSubagents: [],
      stoppedSessions: [],
      stoppedTasks: [],
      alreadyIdle: true,
    }),
    started: (callerId) => sessions.startedBy(callerId),
    limits: () => DEFAULT_STARTED_LIMITS,
    name: (id) => sessions.toolName(id),
    agentName: (id) => sessions.agentName(id),
    agentLabel: () => 'Claude Code',
    agents: () => [],
    roles: async () => [],
    role: async () => null,
    mode: (id) => sessions.toolMode(id),
    starterRank: () => 2,
    startMode: () => undefined,
    history: async () => ({ turns: [], moreBefore: null, total: 0 }),
    dispatcher,
    now: () => clock,
  })

  const validator = new AjvJsonSchemaValidator()
  const getTool = SESSION_TOOLS.find((tool) => tool.name === 'get_session')
  const listTool = SESSION_TOOLS.find((tool) => tool.name === 'list_sessions')
  if (!getTool?.outputSchema || !listTool?.outputSchema) {
    throw new Error('Missing session tool outputSchema')
  }
  const validateGet = validator.getValidator(getTool.outputSchema as Record<string, unknown>)
  const validateList = validator.getValidator(listTool.outputSchema as Record<string, unknown>)

  return {
    repo,
    sessions,
    tools,
    getClock: () => clock,
    advanceClock: (ms: number) => {
      clock += ms
      return clock
    },
    getTurnSeq: () => turnSeq,
    setLegacyRemoteHost: (legacy: boolean) => {
      simulateLegacyRemoteHost = legacy
    },
    apply: (nativeId: string, patches: Patch[], effects: MapperEffect[] = []) => {
      const target = targets.get(nativeId)
      if (!target) throw new Error(`Missing target ${nativeId}`)
      target.apply({ patches, effects })
    },
    finishTurn: (nativeId: string) => {
      finishTurns.get(nativeId)?.()
    },
    validateGet,
    validateList,
  }
}

describe('get_session current-turn plan progress and last_activity_at (#1419)', () => {
  it('surfaces active plan, filters prior-turn plans, advances last_activity_at without moving updated_at, and stays compatible with legacy remote hosts', async () => {
    const h = await setup()

    // Create parent and child sessions in the same project.
    const parent = await h.sessions.create({
      agentId: 'claude-code',
      projectPath: h.repo,
      prompt: [{ type: 'text', text: 'Coordinate child work' }],
    })
    const parentCaller: Caller = { sessionId: parent.id, project: h.repo }

    const turn1Start = h.advanceClock(10_000)
    const child = await h.sessions.create({
      agentId: 'claude-code',
      projectPath: h.repo,
      parentId: parent.id,
      startedBy: parent.id,
      prompt: [{ type: 'text', text: 'Turn 1 work' }],
    })
    await vi.waitFor(() => expect(h.getTurnSeq()).toBe(2))
    const childNative = h.sessions.summary(child.id).acpSessionId
    if (!childNative) throw new Error('Expected child acpSessionId')

    // 1. No plan yet: plan is omitted, last_activity_at starts at turn start, updated_at matches turn start.
    const initial = await h.tools.call(parentCaller, 'get_session', { id: child.id })
    expect(initial.isError).toBeUndefined()
    expect(h.validateGet(initial.structuredContent).valid).toBe(true)
    const initialData = initial.structuredContent as Record<string, unknown>
    expect(initialData.plan).toBeUndefined()
    expect(initialData.updated_at).toBe(new Date(turn1Start).toISOString())
    expect(initialData.last_activity_at).toBe(new Date(turn1Start).toISOString())
    expect(resultText(initial)).toContain(`Last activity: ${new Date(turn1Start).toISOString()}.`)
    expect(resultText(initial)).not.toContain('Plan:')

    // Flush the initial session creation record so we can verify streaming activity does not touch sessions.json.
    await h.sessions.flush()
    const diskBeforeStream = await readFile(path.join(dir, 'state', 'sessions.json'), 'utf8')

    // 2. Streaming text, thought, tool start, and tool completion each advance last_activity_at while updated_at stays fixed.
    const textAt = h.advanceClock(30_000)
    h.apply(childNative, [
      {
        op: 'entry.add',
        entry: {
          kind: 'agent',
          id: 'a1',
          markdown: 'Working on step 1',
          attachments: [],
          streaming: true,
        },
      },
    ])
    const afterText = await h.tools.call(parentCaller, 'get_session', { id: child.id })
    expect(h.validateGet(afterText.structuredContent).valid).toBe(true)
    expect(afterText.structuredContent).toMatchObject({
      updated_at: new Date(turn1Start).toISOString(),
      last_activity_at: new Date(textAt).toISOString(),
    })

    const thoughtAt = h.advanceClock(30_000)
    h.apply(childNative, [
      {
        op: 'entry.add',
        entry: { kind: 'thought', id: 'th1', markdown: 'Checking edge cases', streaming: true },
      },
    ])
    const afterThought = await h.tools.call(parentCaller, 'get_session', { id: child.id })
    expect(afterThought.structuredContent).toMatchObject({
      updated_at: new Date(turn1Start).toISOString(),
      last_activity_at: new Date(thoughtAt).toISOString(),
    })

    const toolStartAt = h.advanceClock(30_000)
    h.apply(childNative, [
      {
        op: 'entry.add',
        entry: {
          kind: 'tool',
          id: 't1',
          toolKind: 'read',
          title: 'Read /secret/path/file.ts',
          status: 'in_progress',
          content: [],
          locations: [],
          permission: null,
          permissionResult: null,
        },
      },
    ])
    const afterToolStart = await h.tools.call(parentCaller, 'get_session', { id: child.id })
    expect(afterToolStart.structuredContent).toMatchObject({
      updated_at: new Date(turn1Start).toISOString(),
      last_activity_at: new Date(toolStartAt).toISOString(),
    })

    const toolEndAt = h.advanceClock(30_000)
    h.apply(childNative, [
      {
        op: 'entry.update',
        id: 't1',
        changes: { status: 'completed' },
      },
    ])
    const afterToolEnd = await h.tools.call(parentCaller, 'get_session', { id: child.id })
    expect(afterToolEnd.structuredContent).toMatchObject({
      updated_at: new Date(turn1Start).toISOString(),
      last_activity_at: new Date(toolEndAt).toISOString(),
    })

    // Streaming activity stays in memory and must not persist last_activity_at or bump updatedAt on disk.
    await h.sessions.flush()
    const diskAfterStream = await readFile(path.join(dir, 'state', 'sessions.json'), 'utf8')
    expect(diskAfterStream).toBe(diskBeforeStream)

    // 3. Emit a current-turn plan with a long multiline current step -> truncated to 120 chars on first line only, no other steps.
    const longStep = `${'A'.repeat(140)}\nSecond line that must not appear`
    const planAt = h.advanceClock(30_000)
    h.apply(childNative, [
      {
        op: 'entry.add',
        entry: {
          kind: 'plan',
          id: 'p1',
          items: [
            { content: 'Done step', status: 'completed', priority: 'medium' },
            { content: longStep, status: 'in_progress', priority: 'medium' },
            { content: 'Future step not shown', status: 'pending', priority: 'medium' },
          ],
        },
      },
    ])

    const withPlan = await h.tools.call(parentCaller, 'get_session', { id: child.id })
    expect(withPlan.isError).toBeUndefined()
    expect(h.validateGet(withPlan.structuredContent).valid).toBe(true)
    const expectedCurrent = 'A'.repeat(120)
    expect(withPlan.structuredContent).toMatchObject({
      updated_at: new Date(turn1Start).toISOString(),
      last_activity_at: new Date(planAt).toISOString(),
      plan: {
        done: 1,
        total: 3,
        current: expectedCurrent,
      },
    })
    const planText = resultText(withPlan)
    expect(planText).toContain(`Plan: 1/3 done (current: ${expectedCurrent}).`)
    expect(planText).toContain(`Last activity: ${new Date(planAt).toISOString()}.`)
    expect(planText).not.toContain('Future step not shown')
    expect(planText).not.toContain('Second line that must not appear')
    expect(planText).not.toContain('/secret/path/file.ts')

    // 4. list_sessions must omit plan and last_activity_at.
    const listed = await h.tools.call(parentCaller, 'list_sessions', {})
    expect(listed.isError).toBeUndefined()
    expect(h.validateList(listed.structuredContent).valid).toBe(true)
    const listedChild = (
      listed.structuredContent as { sessions: Record<string, unknown>[] }
    ).sessions.find((item) => item.id === child.id)
    expect(listedChild).toBeDefined()
    expect(listedChild?.plan).toBeUndefined()
    expect(listedChild?.last_activity_at).toBeUndefined()
    expect(resultText(listed)).not.toContain('Plan:')
    expect(resultText(listed)).not.toContain('Last activity:')

    // 5. Remote get_session forwards plan and last_activity_at from newer paired host, and tolerates legacy remote hosts omitting both.
    const remoteNew = await h.tools.call(parentCaller, 'get_session', {
      host: 'peer-host',
      id: child.id,
    })
    expect(remoteNew.isError).toBeUndefined()
    expect(h.validateGet(remoteNew.structuredContent).valid).toBe(true)
    expect(remoteNew.structuredContent).toMatchObject({
      plan: { done: 1, total: 3, current: expectedCurrent },
      last_activity_at: new Date(planAt).toISOString(),
    })
    expect(resultText(remoteNew)).toContain(`Plan: 1/3 done (current: ${expectedCurrent}).`)
    expect(resultText(remoteNew)).toContain(`Last activity: ${new Date(planAt).toISOString()}.`)

    h.setLegacyRemoteHost(true)
    const remoteLegacy = await h.tools.call(parentCaller, 'get_session', {
      host: 'peer-host',
      id: child.id,
    })
    expect(remoteLegacy.isError).toBeUndefined()
    expect(h.validateGet(remoteLegacy.structuredContent).valid).toBe(true)
    const remoteLegacyData = remoteLegacy.structuredContent as Record<string, unknown>
    expect(remoteLegacyData.plan).toBeUndefined()
    expect(remoteLegacyData.last_activity_at).toBeUndefined()
    expect(resultText(remoteLegacy)).not.toContain('Plan:')
    expect(resultText(remoteLegacy)).not.toContain('Last activity:')
    h.setLegacyRemoteHost(false)

    // 6. Finish Turn 1 -> last_activity_at clears when idle; starting Turn 2 without a new plan drops Turn 1's plan.
    const turn1End = h.advanceClock(30_000)
    h.finishTurn(childNative)
    await vi.waitFor(() => expect(h.sessions.summary(child.id).status).toBe('ready'))

    const idleAfterTurn1 = await h.tools.call(parentCaller, 'get_session', { id: child.id })
    expect(h.validateGet(idleAfterTurn1.structuredContent).valid).toBe(true)
    const idleData = idleAfterTurn1.structuredContent as Record<string, unknown>
    expect(idleData.updated_at).toBe(new Date(turn1End).toISOString())
    expect(idleData.last_activity_at).toBeUndefined()

    const turn2Start = h.advanceClock(30_000)
    await h.sessions.prompt(child.id, [{ type: 'text', text: 'Turn 2 without plan' }])
    await vi.waitFor(() => expect(h.getTurnSeq()).toBe(3))

    const turn2NoPlan = await h.tools.call(parentCaller, 'get_session', { id: child.id })
    expect(h.validateGet(turn2NoPlan.structuredContent).valid).toBe(true)
    const turn2Data = turn2NoPlan.structuredContent as Record<string, unknown>
    expect(turn2Data.plan).toBeUndefined()
    expect(turn2Data.updated_at).toBe(new Date(turn2Start).toISOString())
    expect(turn2Data.last_activity_at).toBe(new Date(turn2Start).toISOString())
    expect(resultText(turn2NoPlan)).not.toContain('Plan:')

    h.finishTurn(childNative)
    await vi.waitFor(() => expect(h.sessions.summary(child.id).status).toBe('ready'))
  })
})
