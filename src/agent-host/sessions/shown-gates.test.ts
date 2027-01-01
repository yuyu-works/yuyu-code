import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotCardFields } from '@shared/bot-card-fields'
import type { BotToolItem } from '@shared/bot-tools'
import type { AgentId } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import { inThreadWorker } from '../testing/thread-worker'
import { ThreadStore } from '../threads/store'
import type { SessionEvents } from './deps'

let dir = ''
const stops: (() => Promise<void>)[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-shown-gates-'))
})

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await rm(dir, { recursive: true, force: true })
})

const baseBot: BotCardFields = {
  name: 'Helper',
  handle: 'helper',
  description: '',
  avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
  agentId: 'codex',
  model: null,
  effort: null,
  targets: [],
  scope: { level: 'read', web: false },
  limits: {
    maxConcurrent: null,
    maxDaily: null,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  },
}

const skillTool: BotToolItem = {
  kind: 'skill',
  id: 'skill-1',
  name: 'review',
  source: 'local',
}

async function launch() {
  const targets = new Map<string, SessionTarget>()
  let acpIds = 0
  const connection = {
    isClosed: false,
    closed: new Promise<void>(() => {}),
    register: (id: string, target: SessionTarget) => targets.set(id, target),
    unregister: (id: string) => targets.delete(id),
    newSession: async () => ({ sessionId: `acp-${++acpIds}`, config: [], commands: [] }),
    resumeSession: async () => ({ config: [], commands: [] }),
    reopen: () => {},
    closeSession: async () => {},
    cancel: async () => {},
    prompt: async () => ({ stopReason: 'end_turn', tokens: null, models: [] }),
  }
  const runtime = {
    agentId: 'codex' as AgentId,
    init: { capabilities: { resumeSession: true, closeSession: true }, agentInfo: null },
    connection,
  }
  const agents = {
    has: () => true,
    name: () => 'Codex',
    isDisabled: () => false,
    assertEnabled: () => {},
    signedIn: () => {},
    status: () => ({ state: 'ready', capabilities: runtime.init.capabilities, limits: [] }),
    runtime: () => runtime,
    ensureReady: async () => runtime,
    whileOpening: (_id: string, start: Promise<unknown>) => start,
    runningConfig: () => null,
    environmentConfig: () => null,
    sessionsChanged: () => {},
    sessionActivityChanged: () => {},
    restoreConfig: (_id: string, config: unknown) => config,
    context: () => false,
    contextEstimates: () => false,
    usesRouter: () => false,
    set hooks(_hooks: unknown) {},
    onSignedIn: () => () => {},
    onAccountChanged: () => () => {},
  } as unknown as AgentManager
  const log = () => {}
  const threads = new ThreadStore({
    file: path.join(dir, 'threads.db'),
    createWorker: (data) => inThreadWorker(data),
    log,
  })
  const project = { path: dir, name: 'repo', addedAt: 1, lastOpenedAt: 1 }
  const sessions = new SessionManager({
    platform: 'darwin',
    agents,
    projects: {
      list: () => [project],
      find: () => project,
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, log),
    returned: returnedFile(dir, log),
    portOpen: () => false,
    threads,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () =>
      ({
        startModes: {},
        startedSessions: { working: null, reports: null, unarchived: null },
      }) as never,
  })
  await sessions.load()
  stops.push(async () => {
    sessions.shutdown()
    await sessions.flush()
    await threads.close()
  })
  const { id } = await sessions.create({ agentId: 'codex', projectPath: dir })
  return { sessions, sessionId: id }
}

describe('shown part gates on approval cards', () => {
  it('blocks confirming a bot_change with tool changes unless shown declares tools, and allows decline or create with createdBotId', async () => {
    const { sessions, sessionId } = await launch()

    const updateAsk = sessions.botAsked(
      sessionId,
      {
        action: 'update',
        botId: 'bot-1',
        bot: { ...baseBot, ownTools: [skillTool] },
        before: baseBot,
        sessions: null,
      },
      60_000,
    )!
    let settled = false
    void updateAsk.answer.then(() => {
      settled = true
    })

    expect(() => sessions.answerBotChange(sessionId, updateAsk.entryId, 'confirm')).toThrowError(
      expect.objectContaining({ code: 'restricted' }),
    )
    // createdBotId must never bypass the gate on an update card.
    expect(() =>
      sessions.answerBotChange(
        sessionId,
        updateAsk.entryId,
        'confirm',
        undefined,
        undefined,
        'bot-1',
      ),
    ).toThrowError(expect.objectContaining({ code: 'restricted' }))
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(
      (await sessions.snapshot(sessionId)).entries.find((e) => e.id === updateAsk.entryId),
    ).toMatchObject({ kind: 'bot_change', outcome: null })

    sessions.answerBotChange(
      sessionId,
      updateAsk.entryId,
      'confirm',
      undefined,
      undefined,
      undefined,
      ['tools'],
    )
    await expect(updateAsk.answer).resolves.toMatchObject({ decision: 'confirm' })

    // Decline never requires shown.
    const declineAsk = sessions.botAsked(
      sessionId,
      {
        action: 'update',
        botId: 'bot-1',
        bot: { ...baseBot, installedTools: false },
        before: baseBot,
        sessions: null,
      },
      60_000,
    )!
    sessions.answerBotChange(sessionId, declineAsk.entryId, 'decline')
    await expect(declineAsk.answer).resolves.toEqual({ decision: 'decline' })

    // Create with createdBotId (user already created the Bot on New Bot page) does not require tools.
    const createAsk = sessions.botAsked(
      sessionId,
      {
        action: 'create',
        botId: null,
        bot: { ...baseBot, ownTools: [skillTool] },
        before: null,
        sessions: null,
      },
      60_000,
    )!
    sessions.answerBotChange(
      sessionId,
      createAsk.entryId,
      'confirm',
      undefined,
      undefined,
      'bot-new',
    )
    await expect(createAsk.answer).resolves.toMatchObject({
      decision: 'confirm',
      createdBotId: 'bot-new',
    })
  })

  it('checks the project result only for a permanent higher grant', async () => {
    const { sessions, sessionId } = await launch()
    const ask = () =>
      sessions.botTargetAccessAsked(
        sessionId,
        {
          botId: 'bot-1',
          botName: 'Helper',
          botHandle: 'helper',
          hostId: null,
          hostName: 'This Mac',
          platform: 'darwin',
          online: true,
          alreadyAuthorizedHost: true,
          requestedProjectPath: '/repo',
          requestedProjectName: 'repo',
          requestedFolder: true,
          grantsChecked: true,
          existingComputerGrantLevel: 'write',
          level: 'commands',
          availableProjects: [],
          existingProjects: [],
          reason: 'Register',
        },
        60_000,
      )!
    const project = ask()
    const approve = (level: 'read' | 'write' | 'commands') =>
      sessions.answerBotTargetAccess(
        sessionId,
        project.entryId,
        'allow_permanent',
        'selected_projects',
        ['/repo'],
        undefined,
        level,
        true,
        undefined,
        ['handoff'],
      )
    expect(() => approve('read')).toThrowError(expect.objectContaining({ code: 'restricted' }))
    approve('write')
    await expect(project.answer).resolves.toMatchObject({
      decision: 'allow_permanent',
      level: 'write',
    })
    for (const decision of ['allow_once', 'allow_permanent', 'decline'] as const) {
      const folder = ask()
      sessions.answerBotTargetAccess(
        sessionId,
        folder.entryId,
        decision,
        'selected_projects',
        ['/repo'],
        undefined,
        'read',
      )
      await expect(folder.answer).resolves.toMatchObject({ decision })
    }
  })

  it('blocks allowing a bot_target_access handoff unless shown declares handoff, while decline needs no shown', async () => {
    const { sessions, sessionId } = await launch()
    const makeAsk = () => ({
      botId: 'bot-1',
      botName: 'Helper',
      botHandle: 'helper',
      hostId: null,
      hostName: 'This Mac',
      platform: 'darwin' as const,
      online: true,
      alreadyAuthorizedHost: false,
      requestedProjectPath: null,
      requestedProjectName: null,
      availableProjects: [],
      existingProjects: [],
      reason: 'Hand off check',
      handoff: { botId: 'bot-2', name: 'Ops', handle: 'ops', text: 'Check deploys' },
    })

    const asked = sessions.botTargetAccessAsked(sessionId, makeAsk(), 60_000)!
    let settled = false
    void asked.answer.then(() => {
      settled = true
    })

    expect(() =>
      sessions.answerBotTargetAccess(sessionId, asked.entryId, 'allow_once'),
    ).toThrowError(expect.objectContaining({ code: 'restricted' }))
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(
      (await sessions.snapshot(sessionId)).entries.find((e) => e.id === asked.entryId),
    ).toMatchObject({ kind: 'bot_target_access', outcome: null })

    sessions.answerBotTargetAccess(
      sessionId,
      asked.entryId,
      'allow_once',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ['handoff'],
    )
    await expect(asked.answer).resolves.toMatchObject({ decision: 'allow_once' })

    const ask = makeAsk()
    const long = 'a'.repeat(501)
    const request = (text: string) =>
      sessions.botTargetAccessAsked(
        sessionId,
        {
          ...ask,
          reason: long.slice(0, 500),
          handoff: { ...ask.handoff, text, textLength: long.length },
        },
        60_000,
      )!
    const allow = (id: string, full: boolean) =>
      sessions.answerBotTargetAccess(
        sessionId,
        id,
        'allow_once',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        full ? ['handoff', 'handoffFullText'] : ['handoff'],
      )
    for (const full of [false, true]) {
      const whole = request(long)
      allow(whole.entryId, full)
      await expect(whole.answer).resolves.toMatchObject({
        decision: 'allow_once',
        projectPaths: [],
      })
      for (const text of ['', long.slice(0, 500)]) {
        const partial = request(text)
        expect(() => allow(partial.entryId, full)).toThrowError(
          expect.objectContaining({ code: 'restricted' }),
        )
        sessions.answerBotTargetAccess(sessionId, partial.entryId, 'decline')
        await expect(partial.answer).resolves.toEqual({ decision: 'decline' })
      }
    }

    const declineAsked = sessions.botTargetAccessAsked(sessionId, makeAsk(), 60_000)!
    sessions.answerBotTargetAccess(sessionId, declineAsked.entryId, 'decline')
    await expect(declineAsked.answer).resolves.toEqual({ decision: 'decline' })
  })

  it('blocks confirming a plugin extension_change with allowedTools unless shown declares allowedTools', async () => {
    const { sessions, sessionId } = await launch()
    const makeInstall = (kind: 'plugin' | 'skill', allowedTools?: string[]) => ({
      action: 'install' as const,
      install: {
        kind,
        installedId: null,
        listingId: null,
        name: 'demo',
        title: 'Demo',
        publisher: null,
        trust: 'community' as const,
        sourceKind: 'local' as const,
        sourceLabel: '/tmp/demo',
        risk: 'high' as const,
        ...(allowedTools ? { allowedTools } : {}),
      },
      items: [],
    })

    const pluginAsk = sessions.extensionAsked(
      sessionId,
      makeInstall('plugin', ['Bash(git:*)']),
      60_000,
    )!
    let settled = false
    void pluginAsk.answer.then(() => {
      settled = true
    })

    expect(() => sessions.answerExtension(sessionId, pluginAsk.entryId, 'confirm')).toThrowError(
      expect.objectContaining({ code: 'restricted' }),
    )
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(
      (await sessions.snapshot(sessionId)).entries.find((e) => e.id === pluginAsk.entryId),
    ).toMatchObject({ kind: 'extension_change', outcome: null })

    sessions.answerExtension(sessionId, pluginAsk.entryId, 'confirm', undefined, ['allowedTools'])
    await expect(pluginAsk.answer).resolves.toEqual({ decision: 'confirm' })

    // Decline never requires shown.
    const declineAsk = sessions.extensionAsked(
      sessionId,
      makeInstall('plugin', ['Bash(git:*)']),
      60_000,
    )!
    sessions.answerExtension(sessionId, declineAsk.entryId, 'decline')
    await expect(declineAsk.answer).resolves.toEqual({ decision: 'decline' })

    // Skill allowedTools does not require shown.
    const skillAsk = sessions.extensionAsked(
      sessionId,
      makeInstall('skill', ['Bash(git:*)']),
      60_000,
    )!
    sessions.answerExtension(sessionId, skillAsk.entryId, 'confirm')
    await expect(skillAsk.answer).resolves.toEqual({ decision: 'confirm' })
  })
})
