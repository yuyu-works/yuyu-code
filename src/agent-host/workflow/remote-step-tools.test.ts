import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import {
  carriesTool,
  parseBotToolSet,
  resolveBotTools,
  type BotToolLibrary,
  type BotToolSet,
} from '@shared/bot-tools'
import type { HostBridgeCall, HostBridgeCreateSessionParams } from '@shared/host-dispatch'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import { PortRequestError } from '@shared/port-rpc'
import type { HostStatus } from '@shared/remote/hosts'
import { handleHostBridgeCall } from '../../main/host-bridge'
import type { AgentManager } from '../agents'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import type { SessionEvents } from '../sessions/deps'
import { SessionToolSets } from '../sessions/session-tool-sets'
import { returnedFile, sessionsFile } from '../storage'
import { createValidators } from '../validate'
import { TaskEngine, type TaskEngineDeps } from './engine'
import { emptyWorkflowsFile, WorkflowLibrary } from './library'
import type { WorkflowAgent } from './picks'
import { stepToolSet } from './remote'

const HOST = 'host-mini'
const dirs: string[] = []
const closers: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'kettu-remote-tools-')))
  dirs.push(dir)
  return dir
}

const TWO_REMOTE_STEPS = (project: string) => `format: 2
name: Remote Tools Flow
steps:
  - id: first
    name: First
    prompt: Use named tools.
    next: second
    options:
      host: mac-mini
      project: ${JSON.stringify(project)}
      tools:
        skills: [skill-step, skill-missing, skill-off]
        mcp: [mcp-step, mcp-missing]
  - id: second
    name: Second
    prompt: Plain follow-up step.
    next: done
    options:
      host: mac-mini
      project: ${JSON.stringify(project)}
`

const LOCAL_AGENT_EMPTY_TOOLS: WorkflowAgent = {
  id: 'claude-code',
  name: 'Claude Code',
  harness: 'claude-code',
  disabled: false,
  missing: false,
  account: { kind: 'account', label: 'Plan' },
  apiKey: false,
  kettu: true,
  models: [{ value: 'opus', name: 'opus', note: null, efforts: [] }],
  efforts: null,
  limits: () => [],
  skills: new Set(),
  mcp: new Set(),
}

function remoteLibrary(): BotToolLibrary {
  const skills = [
    {
      id: 'local:skill-step-disabled',
      name: 'skill-step',
      source: 'local',
      on: false,
      agents: [],
      description: 'Disabled local duplicate with same name',
      addedAt: 1,
    },
    {
      id: 'catalog:skill-step',
      name: 'skill-step',
      source: 'catalog',
      on: true,
      agents: [],
      description: 'Step skill',
      addedAt: 1,
    },
    {
      id: 'local:skill-other',
      name: 'skill-other',
      source: 'local',
      on: true,
      agents: 'all',
      description: 'Global skill',
      addedAt: 1,
    },
    {
      id: 'catalog:skill-off',
      name: 'skill-off',
      source: 'catalog',
      on: false,
      agents: 'all',
      description: 'Disabled skill',
      addedAt: 1,
    },
  ] as unknown as MarketSkill[]
  const mcp = [
    {
      id: 'registry:mcp-step',
      name: 'mcp-step',
      source: 'registry',
      on: true,
      agents: [],
      spec: { type: 'http', url: 'https://example.invalid/mcp' },
      addedAt: 1,
    },
    {
      id: 'manual:mcp-other',
      name: 'mcp-other',
      source: 'manual',
      on: true,
      agents: 'all',
      spec: { type: 'http', url: 'https://example.invalid/other' },
      addedAt: 1,
    },
  ] as unknown as MarketServer[]
  return { skills, mcp }
}

async function pairedPeer(state: string, library: BotToolLibrary) {
  let opened = 0
  const prompts: { sessionId: string; text: string }[] = []
  const runtime = {
    agentId: 'claude-code',
    kettu: true,
    init: { capabilities: { resumeSession: true } },
    connection: {
      isClosed: false,
      register: () => {},
      unregister: () => {},
      reopen: () => {},
      newSession: async () => ({ sessionId: `acp-${++opened}`, config: [] }),
      resumeSession: async () => ({ config: [] }),
      closeSession: async () => {},
      prompt: (_acpId: string, content: { type: string; text?: string }[]) => {
        prompts.push({
          sessionId: `acp-${opened}`,
          text: content.map((c) => c.text ?? '').join('\n'),
        })
        return new Promise(() => {})
      },
      cancel: async () => {},
    },
  }
  const toolSets = new SessionToolSets({
    library: () => library,
    bot: () => undefined,
    botAbove: () => null,
    ready: () => 'ready',
  })
  const sessions = new SessionManager({
    platform: process.platform as 'darwin' | 'linux' | 'win32',
    agents: {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      environmentConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: () => ({ capabilities: runtime.init.capabilities, limits: [] }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: () => runtime,
      ensureReady: async () => runtime,
      name: () => 'Claude Code',
      signedIn: () => {},
      authRequired: () => {},
      hasContext: () => false,
      offersFullAccess: () => true,
      refreshLimits: async () => {},
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      find: () => undefined,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(state, () => {}),
    returned: returnedFile(state, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(state, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {} }) as never,
    botTools: toolSets,
  })
  await sessions.load()
  closers.push(async () => {
    sessions.shutdown()
    await sessions.flush()
  })
  return { sessions, toolSets, prompts }
}

async function createOnPeer(
  version: string,
  tools: BotToolSet | undefined,
  readSettings: () => Promise<unknown>,
  perHostTimeoutMs?: number,
) {
  const methods: string[] = []
  const creates: HostBridgeCreateSessionParams[] = []
  const answer = await handleHostBridgeCall({
    call: {
      kind: 'create_session',
      hostId: HOST,
      params: {
        agentId: 'claude-code',
        projectPath: '/srv/app',
        remoteStartedBy: { hostId: 'origin', sessionId: 'task-1', ...(tools ? { tools } : {}) },
      },
    },
    hosts: [{ id: HOST, version } as HostStatus],
    openHostIds: new Set([HOST]),
    perHostTimeoutMs,
    callHost: async (_id, method, payload) => {
      methods.push(method)
      if (method === 'settings.get') return readSettings()
      if (method === 'sessions.create') creates.push(payload as HostBridgeCreateSessionParams)
      return { id: 'step-1', status: 'running' }
    },
  })
  expect(answer.ok).toBe(true)
  expect(creates).toHaveLength(1)
  return { methods, sent: creates[0]!.remoteStartedBy?.tools }
}

describe('remote workflow step skills and MCP servers (#11117)', () => {
  it.each(['0.2.14', '0.2.17'])('resolves named step tools for a %s peer', async (version) => {
    const library = remoteLibrary()
    library.skills[1]!.agents = 'all'
    library.mcp[0]!.agents = 'all'
    const tools = stepToolSet({ skills: ['skill-step', 'skill-off'], mcp: ['mcp-step'] })!
    const { sent, methods } = await createOnPeer(version, tools, async () => ({
      marketplace: library,
    }))
    // The old parser keeps only the original fields. Resolution then uses ID or source and name.
    const parsed = parseBotToolSet(sent)!
    const carry = resolveBotTools(
      {
        installed: parsed.installed,
        items: parsed.items.map(({ kind, id, name, source }) => ({ kind, id, name, source })),
      },
      library,
    )
    expect(carriesTool('skill', library.skills[1]!, carry, 'claude-code')).toBe(true)
    expect(carriesTool('mcp', library.mcp[0]!, carry, 'claude-code')).toBe(true)
    expect(carriesTool('skill', library.skills[0]!, carry, 'claude-code')).toBe(false)
    expect(carriesTool('skill', library.skills[2]!, carry, 'claude-code')).toBe(false)
    expect(carriesTool('skill', library.skills[3]!, carry, 'claude-code')).toBe(false)
    expect(carriesTool('mcp', library.mcp[1]!, carry, 'claude-code')).toBe(false)
    expect(methods).toEqual(['settings.get', 'sessions.create'])
    expect(sent).toMatchObject({
      installed: false,
      items: [
        { id: 'catalog:skill-step', source: 'catalog' },
        { name: 'skill-off' },
        { id: 'registry:mcp-step', source: 'registry' },
      ],
    })
    expect(sent!.items[2]).not.toHaveProperty('spec')
    expect(tools.items[0]!.id).toBe('skill-step')
  })

  it('keeps the native tool selection of a current peer or a legacy sender', async () => {
    const tools = stepToolSet({ skills: ['skill-step'], mcp: [] })!
    const settings = async () => ({ marketplace: remoteLibrary() })
    const current = await createOnPeer('0.2.18', tools, settings)
    expect(current).toEqual({ methods: ['sessions.create'], sent: tools })
    for (const version of ['0.2.17', '0.2.18']) {
      const legacy = await createOnPeer(version, undefined, settings)
      expect(legacy).toEqual({ methods: ['sessions.create'], sent: undefined })
    }
  })

  it('keeps the closed list on a failed or slow lookup and reads it again on retry', async () => {
    const tools = stepToolSet({ skills: [], mcp: ['mcp-step'] })!
    const delayed = Promise.withResolvers<unknown>()
    const failed = await createOnPeer('0.2.17', tools, async () => {
      throw new Error('Temporarily unavailable')
    })
    expect(failed.sent).toEqual(tools)
    const slow = await createOnPeer('0.2.17', tools, () => delayed.promise, 5)
    expect(slow.sent).toEqual(tools)
    const settings = { marketplace: remoteLibrary() }
    delayed.resolve(settings)
    const retry = await createOnPeer('0.2.17', tools, async () => settings)
    expect(retry.sent?.items[0]?.id).toBe('registry:mcp-step')
    expect(slow.methods).toEqual(['settings.get', 'sessions.create'])
  })

  it('carries only the step named tools to the paired computer, isolates the next step, and reports missing tools', async () => {
    const remoteRepo = tempDir()
    const peerState = tempDir()
    const lib = remoteLibrary()
    const peer = await pairedPeer(peerState, lib)
    const validators = createValidators(process.platform as 'darwin' | 'linux' | 'win32')
    const bridgeCalls: HostBridgeCall[] = []
    let turnClock = 0

    const callHost = async (
      _hostId: string,
      method: string,
      payload: unknown,
    ): Promise<unknown> => {
      const params = validators[method as 'sessions.create'](payload)
      if (method === 'sessions.toolCatalog') return { agents: [], roles: [] }
      if (method === 'sessions.create') {
        const created = await peer.sessions.create(params)
        return created
      }
      if (method === 'sessions.toolInspect') {
        const sid = (payload as { sessionId: string }).sessionId
        return {
          summary: {
            id: sid,
            status: 'ready',
            permissionCount: 0,
            projectPath: remoteRepo,
            lastTurn: { endedAt: ++turnClock, reason: 'done' },
          },
          lastReply: '```kettu-step-report\n{"outcome":"Done","note":"Finished step."}\n```',
          mode: null,
          choices: { model: null, effort: null },
          held: false,
        }
      }
      return null
    }

    const data = emptyWorkflowsFile()
    const library = new WorkflowLibrary({
      dir: tempDir(),
      file: { load: async () => data, save: () => {}, flush: async () => {} },
      // Coordinator has NO skills or MCP servers installed locally.
      knownTools: () => ({ mcp: new Set(), skills: new Set() }),
      log: () => {},
    })
    await library.load()
    const entry = await library.add({
      kind: 'file',
      name: 'remote-tools.yaml',
      text: TWO_REMOTE_STEPS(remoteRepo),
    })
    expect(entry.problems).toEqual([])
    await library.approve(entry.id, entry.hash)

    const deps: TaskEngineDeps = {
      store: { put: async () => null, all: async () => [], remove: async () => null },
      library,
      sessions: {
        createStep: async () => ({ id: 'local-1' }) as SessionSummary,
        send: async () => {},
        cancel: async () => {},
        withdrawPending: () => {},
        delete: async () => {},
        has: () => false,
      },
      worktrees: null,
      titleTask: async () => null,
      git: {
        isRepo: async () => false,
        checkedOut: async () => null,
        head: async () => null,
        uncommitted: async () => [],
        merging: async () => false,
        conflicts: async () => [],
        merge: async () => ({ merged: true, conflicts: [], error: null }),
        contains: async () => false,
        snapshot: async () => '',
        changedSince: async () => [],
      },
      documents: {
        written: async () => ({ ok: false, why: 'not_found' }),
        openComments: async () => [],
      },
      resolveProject: async (p) => p,
      agents: () => [LOCAL_AGENT_EMPTY_TOOLS],
      defaultStepAgent: () => ({ mode: 'session' }),
      optionsOf: () => ({}),
      pickOf: (agentId) => ({ agentId, model: 'opus', effort: null }),
      events: { changed: () => {}, removed: () => {}, attention: () => {} },
      remote: {
        selfHostId: () => 'host-local',
        selfHostName: () => 'Local Mac',
        call: async (call) => {
          bridgeCalls.push(call)
          if (call.kind === 'list_targets') {
            return {
              ok: true,
              data: [
                {
                  hostId: HOST,
                  name: 'mac-mini',
                  platform: process.platform,
                  online: true,
                  self: false,
                  projects: [{ path: remoteRepo, name: 'repo' }],
                  agents: [
                    {
                      id: 'claude-code',
                      name: 'Claude Code',
                      harnessId: 'claude-code',
                      harnessName: 'Claude Code',
                      ready: true,
                      status: 'ready',
                      mcp: true,
                    },
                  ],
                  load: null,
                },
              ],
            }
          }
          const host = {
            id: HOST,
            name: 'mac-mini',
            version: '0.2.18',
            connection: { state: 'connected' },
          } as unknown as HostStatus
          return handleHostBridgeCall({
            call,
            hosts: [host],
            openHostIds: new Set([HOST]),
            callHost,
          })
        },
      },
      log: () => {},
    }

    const engine = new TaskEngine(deps)
    closers.push(() => engine.close())
    await engine.load()

    const settle = async () => {
      for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 15))
    }

    const task = await engine.start({
      projectPath: tempDir(),
      workflowId: entry.id,
      text: 'Run remote steps with tools',
      agentId: 'claude-code',
      options: { model: 'opus' },
    })
    await settle()

    // 1. Step 1 starts cleanly (never blocked by coordinator's empty library) and carries tools.
    const view1 = engine.get(task.id)
    const firstRound = view1.rounds.find((r) => r.stepId === 'first')!
    expect(firstRound.state).toBe('working')
    expect(firstRound.sessionId).toBeTruthy()
    expect(firstRound.missingTools).toEqual(['skill-missing', 'skill-off', 'mcp-missing'])

    const firstCreate = bridgeCalls.find(
      (c): c is Extract<HostBridgeCall, { kind: 'create_session' }> => c.kind === 'create_session',
    )
    expect(firstCreate?.params.remoteStartedBy?.tools).toBeDefined()
    expect(firstCreate?.params.remoteStartedBy?.tools?.installed).toBe(false)

    // On Computer B: Step 1 gets ONLY enabled skill-step and mcp-step, and NO other skills or MCP servers.
    const rec1 = peer.sessions.toolRecord(firstRound.sessionId!)!
    const carry1 = peer.toolSets.carryOf(rec1)
    expect(carry1).not.toBeNull()
    expect(peer.toolSets.leavesOwnOut(rec1)).toBe(true)
    expect(carriesTool('skill', lib.skills[0]!, carry1, 'claude-code')).toBe(false) // disabled local duplicate
    expect(carriesTool('skill', lib.skills[1]!, carry1, 'claude-code')).toBe(true) // enabled catalog skill-step
    expect(carriesTool('skill', lib.skills[2]!, carry1, 'claude-code')).toBe(false) // skill-other
    expect(carriesTool('skill', lib.skills[3]!, carry1, 'claude-code')).toBe(false) // skill-off
    expect(carriesTool('mcp', lib.mcp[0]!, carry1, 'claude-code', remoteRepo)).toBe(true) // mcp-step
    expect(carriesTool('mcp', lib.mcp[1]!, carry1, 'claude-code', remoteRepo)).toBe(false) // mcp-other
    // Opening prompt on Computer B also notes the missing tools.
    expect(peer.prompts[0]?.text).toContain('skill-missing')
    expect(peer.prompts[0]?.text).toContain('mcp-missing')

    // 2. Step 1 finishes -> Step 2 starts on Computer B and does NOT get Step 1's tools.
    engine.onRemoteEvent({
      kind: 'session_update',
      hostId: HOST,
      summary: {
        id: firstRound.sessionId!,
        status: 'ready',
        permissionCount: 0,
        projectPath: remoteRepo,
        lastTurn: { endedAt: 1, reason: 'done' },
      } as unknown as SessionSummary,
    })
    await settle()

    const view2 = engine.get(task.id)
    const secondRound = view2.rounds.find((r) => r.stepId === 'second')!
    expect(secondRound.state).toBe('working')
    expect(secondRound.sessionId).toBeTruthy()
    expect(secondRound.missingTools).toBeUndefined()

    const rec2 = peer.sessions.toolRecord(secondRound.sessionId!)!
    const carry2 = peer.toolSets.carryOf(rec2)
    expect(carry2).toBeNull()
    expect(carriesTool('skill', lib.skills[1]!, carry2, 'claude-code')).toBe(false) // skill-step
    expect(carriesTool('mcp', lib.mcp[0]!, carry2, 'claude-code', remoteRepo)).toBe(false) // mcp-step
  })

  it('does not retry a restricted step without its tools on an older paired computer', async () => {
    const hosts: HostStatus[] = [
      {
        id: 'old-host',
        name: 'Old Mac',
        platform: 'darwin',
        connection: { state: 'connected' },
      } as unknown as HostStatus,
    ]
    const seenPayloads: Record<string, unknown>[] = []
    const callHost = async (_hostId: string, method: string, payload: unknown) => {
      if (method === 'settings.get') return { marketplace: remoteLibrary() }
      expect(method).toBe('sessions.create')
      const body = payload as Record<string, unknown>
      seenPayloads.push(body)
      const starter = body.remoteStartedBy as Record<string, unknown> | undefined
      if (starter && 'tools' in starter) {
        throw new PortRequestError({
          code: 'invalid_params',
          message: 'unknown field remoteStartedBy.tools',
        })
      }
      return { id: 'old-s1', status: 'running', projectPath: '/srv/app' }
    }

    const answer = await handleHostBridgeCall({
      hosts,
      openHostIds: new Set(['old-host']),
      callHost,
      call: {
        kind: 'create_session',
        hostId: 'old-host',
        params: {
          agentId: 'claude-code',
          projectPath: '/srv/app',
          allowedPaths: ['docs/'],
          prompt: [{ type: 'text', text: 'Work' }],
          remoteStartedBy: {
            hostId: 'local-1',
            hostName: 'Local',
            sessionId: 'task-1',
            tools: {
              items: [
                {
                  kind: 'skill',
                  id: 'skill-step',
                  name: 'skill-step',
                  source: 'local',
                  byName: true,
                },
              ],
              installed: false,
            },
          },
        },
      },
    })

    expect(answer.ok).toBe(false)
    expect(seenPayloads).toHaveLength(1)
    expect(seenPayloads[0]?.allowedPaths).toEqual(['docs/'])
    expect(seenPayloads[0]?.remoteStartedBy).toHaveProperty('tools')
  })
})
