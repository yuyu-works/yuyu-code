// Tests Personal Agent designation, Bot.routing persistence/sync safety, and atomic bots.reassign (Refs #408).

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, HostEvent } from '@shared/agent-host'
import {
  DEFAULT_BOT_LIMITS,
  effectiveBotAcceptAutoRoute,
  type BotGlobalSettings,
} from '@shared/bots'
import type { HostSyncBotPersonaItem } from '@shared/config-sync-bridge'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import {
  applyPatches,
  isThreadEntry,
  type BotHandoffEntry,
  type Patch,
  type SessionView,
  type ThreadState,
} from '@shared/thread'
import { HostError } from '../errors'
import type { BotWorkPermissionSnapshot } from '../sessions/deps'
import { BotManager, type BotSessionBridge } from './manager'

function makeHostSettings(bots: BotGlobalSettings): HostSettings {
  return {
    locale: 'en',
    initialSetupDone: true,
    agents: {},
    addedAgents: [],
    disabledAgents: [],
    proxy: { mode: 'environment' },
    git: { ...DEFAULT_SETTINGS.git },
    mcp: { kettu: { off: [] } },
    marketplace: { mcp: [], skills: [] },
    startModes: {},
    idleSessions: DEFAULT_SETTINGS.idleSessions,
    workflow: DEFAULT_SETTINGS.workflow,
    startedSessions: DEFAULT_SETTINGS.startedSessions,
    bots,
    usage: { fromComputer: false },
    sessionTitles: true,
    promptSuggestions: true,
    continueAfterLimit: true,
    agentPasswords: false,
    lightModel: { mode: 'small' },
    defaultAgent: 'claude-code',
    computerUse: DEFAULT_SETTINGS.computerUse,
    downloadService: false,
  }
}

function claudeCode(): AgentStatus {
  return {
    id: 'claude-code',
    name: 'Claude Code',
    harnessId: 'claude-code',
    harnessName: 'Claude Code',
    isDefault: true,
    hidden: false,
    disabled: false,
    apiKey: null,
    state: 'ready',
    version: '1.0.0',
    package: null,
    signIn: 'signed-in',
    authMethods: [],
    canLogout: false,
    account: null,
    limits: [],
    detail: null,
    installUrl: null,
    progress: [],
    launchCommand: 'claude',
    binaryOverride: null,
    binaryCommand: null,
    update: null,
    updateCheckedAt: null,
    updateSkipped: false,
    task: null,
    installMethods: [],
    cli: null,
    configDir: null,
    kettuServer: { runs: true, active: true },
    capabilities: {
      loadSession: true,
      listSessions: true,
      resumeSession: true,
      closeSession: true,
      deleteSession: true,
      forkSession: false,
      forkAtMessage: false,
      steering: true,
      reports: false,
      context: false,
      liveContext: false,
      account: false,
      mcpHttp: true,
      prompt: null,
    },
  }
}

/** A question a job's work session asks the user. */
function question(
  workSessionId: string,
  botId: string,
  requestId: string,
): BotWorkPermissionSnapshot {
  return {
    workSessionId,
    botId,
    requestId,
    toolEntryId: `tool-${requestId}`,
    toolTitle: 'Question',
    toolKind: 'other',
    agentId: 'claude-code',
    hostId: null,
    hostName: null,
    projectPath: '',
    locations: [],
    permission: {
      requestId,
      options: [{ id: 'without', name: 'Without shipping', kind: 'allow_once' }],
      questions: [
        {
          header: 'Shipping',
          question: 'Is shipping included?',
          multiSelect: false,
          options: [{ label: 'Without shipping' }],
          allowsText: false,
          secret: false,
        },
      ],
    },
    reason: 'question',
    requiresUser: true,
  }
}

describe('Personal Agent configuration, Bot.routing and bots.reassign', () => {
  let dir: string
  let projectDir: string
  let forbiddenDir: string
  let manager: BotManager
  let events: HostEvent[]
  let botSettings: BotGlobalSettings
  let savedMemories: Array<{
    botId: string
    draft: { title: string; description: string; body: string }
  }>
  let saveMemoryBehavior: 'ok' | 'null' | 'throw'
  let latestReply: string
  let workPrompts: string[]
  let sendMessageSpy: ReturnType<typeof vi.fn<BotSessionBridge['sendMessage']>>
  let stopSessionSpy: ReturnType<typeof vi.fn<NonNullable<BotSessionBridge['stopSession']>>>
  let deliverReportSpy: ReturnType<typeof vi.fn<NonNullable<BotSessionBridge['deliverReport']>>>
  let awaitsTurnSpy: ReturnType<typeof vi.fn<NonNullable<BotSessionBridge['awaitsTurn']>>>
  let upsertReceiptJobSpy: ReturnType<typeof vi.fn<BotSessionBridge['upsertReceiptJob']>>
  let addHandoffEntrySpy: ReturnType<typeof vi.fn<BotSessionBridge['addHandoffEntry']>>
  let updateHandoffEntrySpy: ReturnType<typeof vi.fn<BotSessionBridge['updateHandoffEntry']>>
  let addWorkRequestSpy: ReturnType<
    typeof vi.fn<NonNullable<BotSessionBridge['addBotWorkRequestEntry']>>
  >
  let settleWorkRequestSpy: ReturnType<
    typeof vi.fn<NonNullable<BotSessionBridge['settleBotWorkRequestEntry']>>
  >
  let markBotContextDirtySpy: ReturnType<
    typeof vi.fn<NonNullable<BotSessionBridge['markBotContextDirty']>>
  >

  function botJsonOf(botId: string): string {
    return path.join(dir, 'bots', botId, 'bot.json')
  }

  async function startManager(): Promise<void> {
    let seq = 1
    sendMessageSpy = vi.fn<BotSessionBridge['sendMessage']>(async () => {})
    stopSessionSpy = vi.fn<NonNullable<BotSessionBridge['stopSession']>>(async () => {})
    deliverReportSpy = vi.fn<NonNullable<BotSessionBridge['deliverReport']>>(async () => true)
    awaitsTurnSpy = vi.fn<NonNullable<BotSessionBridge['awaitsTurn']>>(() => false)
    upsertReceiptJobSpy = vi.fn<BotSessionBridge['upsertReceiptJob']>()
    addHandoffEntrySpy = vi.fn<BotSessionBridge['addHandoffEntry']>(() => `handoff-entry-${seq++}`)
    updateHandoffEntrySpy = vi.fn<BotSessionBridge['updateHandoffEntry']>()
    addWorkRequestSpy = vi.fn<NonNullable<BotSessionBridge['addBotWorkRequestEntry']>>(
      async () => `card-${seq++}`,
    )
    settleWorkRequestSpy = vi.fn<NonNullable<BotSessionBridge['settleBotWorkRequestEntry']>>(
      () => true,
    )
    markBotContextDirtySpy = vi.fn<NonNullable<BotSessionBridge['markBotContextDirty']>>()
    const sessions: BotSessionBridge = {
      createMainSession: vi.fn(async () => ({ sessionId: `main-${seq++}` })),
      createWorkSession: vi.fn(async ({ prompt }) => {
        workPrompts.push(prompt)
        return { sessionId: `work-${seq++}`, branch: null }
      }),
      sendMessage: sendMessageSpy,
      deliverReport: deliverReportSpy,
      awaitsTurn: awaitsTurnSpy,
      readLatestReply: vi.fn(async () => latestReply),
      stopSession: stopSessionSpy,
      archiveSession: vi.fn(async () => {}),
      deleteSession: vi.fn(async () => {}),
      countBotWorkSessions: () => 0,
      isSessionRunning: () => false,
      upsertReceiptJob: upsertReceiptJobSpy,
      addHandoffEntry: addHandoffEntrySpy,
      updateHandoffEntry: updateHandoffEntrySpy,
      addBotWorkRequestEntry: addWorkRequestSpy,
      settleBotWorkRequestEntry: settleWorkRequestSpy,
      respondWorkPermission: vi.fn(async (_sessionId, _requestId, answer) =>
        'optionId' in answer
          ? { optionId: answer.optionId, kind: 'allow_once' as const }
          : ('cancelled' as const),
      ),
      addBotEvent: vi.fn(),
      markBotContextDirty: markBotContextDirtySpy,
    }
    manager = new BotManager({
      userDataPath: dir,
      personalAgentV1: true,
      platform: process.platform,
      hostName: () => 'Test Mac',
      agents: () => [claudeCode()],
      settings: () => makeHostSettings(botSettings),
      projects: () => [
        { path: projectDir, name: 'AllowedApp', missing: false, lastOpenedAt: 0 },
        { path: forbiddenDir, name: 'SecretApp', missing: false, lastOpenedAt: 0 },
      ],
      sessions,
      saveBotMemory: async (botId, draft) => {
        if (saveMemoryBehavior === 'throw') throw new Error('disk full')
        if (saveMemoryBehavior === 'null') return null
        savedMemories.push({ botId, draft })
        return `mem-${savedMemories.length}`
      },
      updateBotGlobalSettings: async (patch) => {
        botSettings = { ...botSettings, ...patch }
      },
      emit: (event) => {
        events.push(event)
      },
      reportDebounceMs: 10,
      log: () => {},
    })
    await manager.load()
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-personal-agent-'))
    projectDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-pa-allowed-'))
    forbiddenDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-pa-forbidden-'))
    events = []
    savedMemories = []
    saveMemoryBehavior = 'ok'
    latestReply = 'done'
    workPrompts = []
    botSettings = { maxConcurrent: 6, allowAgentHandoff: true }
    await startManager()
  })

  afterEach(async () => {
    await manager.dispose()
    await rm(dir, { recursive: true, force: true })
    await rm(projectDir, { recursive: true, force: true })
    await rm(forbiddenDir, { recursive: true, force: true })
  })

  it('persists Bot.routing, omits default routing on disk, supports null reset, and preserves local defaultTarget across sync', async () => {
    const bot = await manager.create({
      name: 'Weekly Reporter',
      handle: 'weekly',
      agentId: 'claude-code',
      routing: {
        acceptAutoRoute: true,
        specialties: ['weekly report', 'status summary', 'weekly report'],
        examples: ['Compile Friday updates into a weekly report'],
        defaultTarget: { hostId: null, projectPath: projectDir },
      },
    })

    expect(bot.routing).toEqual({
      acceptAutoRoute: true,
      specialties: ['weekly report', 'status summary'],
      examples: ['Compile Friday updates into a weekly report'],
      defaultTarget: { hostId: null, projectPath: projectDir },
    })

    // Restart and confirm bot.json persisted routing cleanly.
    await manager.dispose()
    await startManager()
    const reloaded = (await manager.list()).bots.find((item) => item.id === bot.id)
    expect(reloaded?.routing).toEqual(bot.routing)

    // Partial update preserves untouched routing fields.
    const updated = await manager.update(bot.id, {
      routing: { acceptAutoRoute: false },
    })
    expect(updated.routing).toEqual({
      acceptAutoRoute: false,
      specialties: ['weekly report', 'status summary'],
      examples: ['Compile Friday updates into a weekly report'],
      defaultTarget: { hostId: null, projectPath: projectDir },
    })

    // Cloud sync persona update updates portable routing fields while preserving local defaultTarget.
    const syncedPersona: HostSyncBotPersonaItem = {
      kind: 'bot_persona',
      id: bot.id,
      name: bot.name,
      handle: bot.handle,
      description: 'Synced weekly bot',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: 'claude-code',
      model: null,
      effort: null,
      roleMarkdown: '',
      limits: DEFAULT_BOT_LIMITS,
      routing: {
        acceptAutoRoute: true,
        specialties: ['weekly report', 'kpi'],
        examples: ['Draft weekly KPI digest'],
      },
    }
    const work = { agentId: 'codex' as const, model: 'fast', effort: null }
    await manager.syncUpsertPersona({ ...syncedPersona, work })
    const syncRes = await manager.syncUpsertPersona(syncedPersona)
    expect(syncRes.status).toBe('updated')
    const afterSync = (await manager.list()).bots.find((item) => item.id === bot.id)
    expect(afterSync?.work).toEqual(work)
    await manager.syncUpsertPersona({ ...syncedPersona, work: null })
    expect((await manager.list()).bots.find((item) => item.id === bot.id)?.work).toBeUndefined()
    expect(afterSync?.routing).toEqual({
      acceptAutoRoute: true,
      specialties: ['weekly report', 'kpi'],
      examples: ['Draft weekly KPI digest'],
      defaultTarget: { hostId: null, projectPath: projectDir },
    })

    // Resetting routing to null removes the key from bot.json completely.
    const cleared = await manager.update(bot.id, { routing: null })
    expect(cleared.routing).toBeUndefined()
    const rawOnDisk = JSON.parse(await readFile(botJsonOf(bot.id), 'utf8')) as Record<
      string,
      unknown
    >
    expect('routing' in rawOnDisk).toBe(false)

    // Syncing a brand-new Bot persona applies portable routing with defaultTarget null.
    const newSynced = await manager.syncUpsertPersona({
      ...syncedPersona,
      id: 'bot-synced010203',
      name: 'Synced Specialist',
      handle: 'synced-spec',
    })
    expect(newSynced.status).toBe('created')
    const createdSynced = (await manager.list()).bots.find((item) => item.id === 'bot-synced010203')
    expect(createdSynced?.routing).toEqual({
      acceptAutoRoute: true,
      specialties: ['weekly report', 'kpi'],
      examples: ['Draft weekly KPI digest'],
      defaultTarget: null,
    })
  })

  it('designates, updates, clears, and auto-clears personalBotId and routingMode via bots.setPersonal', async () => {
    const initial = await manager.list()
    expect(initial.personalBotId).toBeNull()
    expect(initial.routingMode).toBe('auto')

    const personal = await manager.create({
      name: 'Personal Assistant',
      handle: 'personal',
      agentId: 'claude-code',
    })

    const setRes = await manager.setPersonal({ botId: personal.id, routingMode: 'confirm' })
    expect(setRes).toEqual({ personalBotId: personal.id, routingMode: 'confirm' })
    expect(botSettings.personalBotId).toBe(personal.id)
    expect(botSettings.routingMode).toBe('confirm')
    expect(events).toContainEqual({
      type: 'bot.personalChanged',
      personalBotId: personal.id,
      routingMode: 'confirm',
    })

    const listed = await manager.list()
    expect(listed.personalBotId).toBe(personal.id)
    expect(listed.routingMode).toBe('confirm')

    // Clearing personalBotId preserves existing routingMode when routingMode is omitted.
    const cleared = await manager.setPersonal({ botId: null })
    expect(cleared).toEqual({ personalBotId: null, routingMode: 'confirm' })

    // Invalid and missing IDs are rejected without mutating settings.
    await expect(manager.setPersonal({ botId: 'not-a-bot-id' })).rejects.toThrow(HostError)
    await expect(manager.setPersonal({ botId: 'bot-deadbeef0000' })).rejects.toThrow(HostError)

    // Re-designate and verify deleting the Bot clears personalBotId and emits bot.personalChanged.
    await manager.setPersonal({ botId: personal.id, routingMode: 'auto' })
    events = []
    await manager.delete(personal.id)
    expect(botSettings.personalBotId).toBeNull()
    expect(events).toContainEqual({
      type: 'bot.personalChanged',
      personalBotId: null,
      routingMode: 'auto',
    })
    expect((await manager.list()).personalBotId).toBeNull()
  })

  it('refuses relocated Bots in bots.setPersonal and clears personalBotId on relocation', async () => {
    const bot = await manager.create({
      name: 'Portable Personal',
      handle: 'portable-pa',
      agentId: 'claude-code',
    })
    await manager.setPersonal({ botId: bot.id })
    events = []

    await manager.syncUpsertPersona({
      kind: 'bot_persona',
      id: bot.id,
      name: bot.name,
      handle: bot.handle,
      description: '',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: 'claude-code',
      model: null,
      effort: null,
      roleMarkdown: '',
      limits: DEFAULT_BOT_LIMITS,
      relocatedTo: { hostId: 'host-other', hostName: 'Office Mac', at: Date.now() },
    })

    expect(botSettings.personalBotId).toBeNull()
    expect(events).toContainEqual({
      type: 'bot.personalChanged',
      personalBotId: null,
      routingMode: 'auto',
    })
    await expect(manager.setPersonal({ botId: bot.id })).rejects.toMatchObject({
      code: 'conflict',
    })

    // Even if settings on disk still reference a relocated Bot, bots.list reports null.
    botSettings = { ...botSettings, personalBotId: bot.id }
    expect((await manager.list()).personalBotId).toBeNull()
  })

  it('reassigns an active BotRequest to a specialist Bot, records bidirectional links, and saves routing memory', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const specialist = await manager.create({
      name: 'Finance Bot',
      handle: 'finance',
      agentId: 'claude-code',
    })
    await manager.setPersonal({ botId: personal.id })

    const activeReq = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Q3 Invoice Check',
      prompt: 'Audit the Q3 invoices and produce a summary table.',
      source: { kind: 'main' },
    })
    expect(activeReq.status).toBe('running')

    const reassigned = await manager.reassign({
      requestId: activeReq.id,
      target: { kind: 'bot', botId: specialist.id },
      rememberRule: true,
      ruleNote: 'Send all invoice audits to Finance Bot.',
    })

    expect(reassigned.previousRequestId).toBe(activeReq.id)
    expect(reassigned.handoff).toBeDefined()
    expect(reassigned.handoff?.toBotId).toBe(specialist.id)
    expect(reassigned.handoff?.fromBotId).toBe(personal.id)
    expect(reassigned.handoff?.reassignedFrom).toMatchObject({
      kind: 'self',
      botId: personal.id,
      requestId: activeReq.id,
    })
    expect(reassigned.rememberedMemoryId).toBe('mem-1')
    expect(savedMemories).toHaveLength(1)
    expect(savedMemories[0]?.botId).toBe(personal.id)
    expect(savedMemories[0]?.draft.description).toContain('Send all invoice audits to Finance Bot.')

    const list = await manager.list()
    const oldReq = list.requests.find((r) => r.id === activeReq.id)
    expect(oldReq?.status).toBe('cancelled')
    expect(oldReq?.reassignedTo).toMatchObject({
      kind: 'bot',
      botId: specialist.id,
      handoffId: reassigned.handoff?.id,
    })
    expect(oldReq?.supersededBy).toBe(oldReq?.reassignedTo?.requestId)

    // Double reassign is refused with conflict.
    await expect(
      manager.reassign({
        requestId: activeReq.id,
        target: { kind: 'self' },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('reassigns a live handoff silently to another Bot and then from ended handoff to self with grant checks', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const botA = await manager.create({
      name: 'Ops Bot',
      handle: 'ops',
      agentId: 'claude-code',
    })
    const botB = await manager.create({
      name: 'Report Bot',
      handle: 'report',
      agentId: 'claude-code',
    })

    // Seed an active request on personal and reassign it to botA to produce a live handoff.
    const initialReq = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: '',
      workspace: true,
      title: 'Weekly Metrics',
      prompt: 'Build the weekly metrics digest.',
      source: { kind: 'main' },
    })
    const first = await manager.reassign({
      requestId: initialReq.id,
      target: { kind: 'bot', botId: botA.id },
    })
    const liveHandoffId = first.handoff!.id

    // Reassign the live handoff from botA to botB via its linked requestId.
    const linkedReq = (await manager.list()).requests.find(
      (r) => r.source.kind === 'handoff' && r.source.handoffId === liveHandoffId,
    )
    expect(linkedReq).toBeDefined()

    sendMessageSpy.mockClear()
    deliverReportSpy.mockClear()
    const second = await manager.reassign({
      requestId: linkedReq!.id,
      target: { kind: 'bot', botId: botB.id },
    })

    expect(second.previousHandoffId).toBe(liveHandoffId)
    expect(second.handoff?.toBotId).toBe(botB.id)
    expect(second.handoff?.reassignedFrom).toMatchObject({
      kind: 'bot',
      botId: botA.id,
      handoffId: liveHandoffId,
    })
    // Silent settlement: no failure report delivered back into personal's main chat.
    expect(deliverReportSpy).not.toHaveBeenCalled()

    // Old handoff is in history with reassignedTo pointing to the new handoff.
    const botAView = (await manager.list()).bots.find((b) => b.id === botA.id)
    const endedHandoff = botAView?.handoffs?.find((h) => h.id === liveHandoffId)
    expect(endedHandoff?.status).toBe('failed')
    expect(endedHandoff?.reassignedTo).toMatchObject({
      kind: 'bot',
      botId: botB.id,
      handoffId: second.handoff?.id,
    })

    // Now reassign the second live handoff to self with an authorized project.
    const toSelf = await manager.reassign({
      handoffId: second.handoff!.id,
      target: { kind: 'self', hostId: null, projectPath: projectDir },
    })
    expect(toSelf.previousHandoffId).toBe(second.handoff!.id)
    expect(toSelf.request?.botId).toBe(personal.id)
    expect(toSelf.request?.projectPath).toBe(projectDir)
    expect(toSelf.request?.prompt).toBe('Build the weekly metrics digest.')
    expect(toSelf.request?.reassignedFrom).toMatchObject({
      kind: 'bot',
      botId: botB.id,
      handoffId: second.handoff!.id,
    })
  })

  it('validates grants and target state atomically before cancelling running work', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const pausedBot = await manager.create({
      name: 'Paused Bot',
      handle: 'paused-bot',
      agentId: 'claude-code',
    })
    await manager.setPaused(pausedBot.id, true)

    const running = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Important Task',
      prompt: 'Keep running if reassignment fails.',
      source: { kind: 'main' },
    })
    stopSessionSpy.mockClear()

    // 1. Unauthorized project must fail with forbidden and leave running work untouched.
    await expect(
      manager.reassign({
        requestId: running.id,
        target: { kind: 'self', hostId: null, projectPath: forbiddenDir },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })

    // 2. Paused target Bot must fail with conflict and leave running work untouched.
    await expect(
      manager.reassign({
        requestId: running.id,
        target: { kind: 'bot', botId: pausedBot.id },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })

    // 3. Reassigning to the same active target must fail with conflict.
    await expect(
      manager.reassign({
        requestId: running.id,
        target: { kind: 'self', hostId: null, projectPath: projectDir },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })

    // 4. Reassigning a Bot's own request to itself as a Bot target must fail with conflict.
    await expect(
      manager.reassign({
        requestId: running.id,
        target: { kind: 'bot', botId: personal.id },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })

    // Verify original work was NEVER cancelled or mutated.
    expect(stopSessionSpy).not.toHaveBeenCalled()
    const stillRunning = (await manager.list()).requests.find((r) => r.id === running.id)
    expect(stillRunning?.status).toBe('running')
    expect(stillRunning?.reassignedTo).toBeUndefined()
  })

  it('succeeds even when saving the optional routing memory fails', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const specialist = await manager.create({
      name: 'Docs Bot',
      handle: 'docs',
      agentId: 'claude-code',
    })
    const req = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: '',
      workspace: true,
      title: 'Release Notes',
      prompt: 'Draft release notes.',
      source: { kind: 'main' },
    })

    saveMemoryBehavior = 'throw'
    const res = await manager.reassign({
      requestId: req.id,
      target: { kind: 'bot', botId: specialist.id },
      rememberRule: true,
      ruleNote: 'Always send release notes to Docs Bot.',
    })
    expect(res.handoff?.toBotId).toBe(specialist.id)
    expect(res.rememberedMemoryId).toBeNull()
  })

  it('preserves the original running request and retryability when destination rejects on maxDaily', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const limitedBot = await manager.create({
      name: 'Daily Capped Bot',
      handle: 'capped',
      agentId: 'claude-code',
      limits: { maxConcurrent: 2, maxDaily: 1 },
    })
    const fallbackBot = await manager.create({
      name: 'Fallback Bot',
      handle: 'fallback',
      agentId: 'claude-code',
    })

    // Consume limitedBot's single daily slot.
    await manager.dispatch({
      botId: limitedBot.id,
      targetHostId: null,
      projectPath: '',
      workspace: true,
      title: 'Already Ran Today',
      prompt: 'Count toward daily limit.',
      source: { kind: 'main' },
    })

    const running = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Keep Running On Reject',
      prompt: 'Do not cancel me when destination rejects.',
      source: { kind: 'main' },
    })
    stopSessionSpy.mockClear()

    await expect(
      manager.reassign({
        requestId: running.id,
        target: { kind: 'bot', botId: limitedBot.id },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })

    expect(stopSessionSpy).not.toHaveBeenCalled()
    const afterReject = (await manager.list()).requests.find((r) => r.id === running.id)
    expect(afterReject?.status).toBe('running')
    expect(afterReject?.reassignedTo).toBeUndefined()
    expect(afterReject?.supersededBy).toBeUndefined()

    // The untouched running request remains reassignable to a valid destination.
    const retried = await manager.reassign({
      requestId: running.id,
      target: { kind: 'bot', botId: fallbackBot.id },
    })
    expect(retried.handoff?.toBotId).toBe(fallbackBot.id)
  })

  it('serializes concurrent bots.reassign calls for the same request so only one replacement starts', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const botA = await manager.create({
      name: 'Bot A',
      handle: 'bot-a',
      agentId: 'claude-code',
    })
    const botB = await manager.create({
      name: 'Bot B',
      handle: 'bot-b',
      agentId: 'claude-code',
    })

    const main = await manager.sendMain({ botId: personal.id, text: 'Start task' })
    const running = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Concurrent Target',
      prompt: 'Run only once.',
      source: { kind: 'main', sessionId: main.sessionId },
    })

    const outcomes = await Promise.allSettled([
      manager.reassign({
        requestId: running.id,
        target: { kind: 'bot', botId: botA.id },
      }),
      manager.reassign({
        requestId: running.id,
        target: { kind: 'bot', botId: botB.id },
      }),
    ])

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled')
    const rejected = outcomes.filter((o) => o.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'conflict' })

    const activeReplacements = (await manager.list()).requests.filter(
      (r) => r.id !== running.id && r.status === 'running',
    )
    expect(activeReplacements).toHaveLength(1)

    // Also serialize concurrent calls where one passes handoffId and the other passes its linked requestId.
    const winnerHandoff = (
      fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<BotManager['reassign']>>>
    ).value.handoff!
    const linkedReq = (await manager.list()).requests.find(
      (r) => r.source.kind === 'handoff' && r.source.handoffId === winnerHandoff.id,
    )!
    const thirdBot = await manager.create({
      name: 'Bot C',
      handle: 'bot-c',
      agentId: 'claude-code',
    })
    const fourthBot = await manager.create({
      name: 'Bot D',
      handle: 'bot-d',
      agentId: 'claude-code',
    })
    const handoffRace = await Promise.allSettled([
      manager.reassign({
        handoffId: winnerHandoff.id,
        target: { kind: 'bot', botId: thirdBot.id },
      }),
      manager.reassign({
        requestId: linkedReq.id,
        target: { kind: 'bot', botId: fourthBot.id },
      }),
    ])
    expect(handoffRace.filter((o) => o.status === 'fulfilled')).toHaveLength(1)
    expect(handoffRace.filter((o) => o.status === 'rejected')).toHaveLength(1)
  })

  it('injects compact Personal Agent routing catalog respecting privacy, pause, and acceptAutoRoute, and resolves Stage A rules', async () => {
    const personal = await manager.create({
      name: 'My Assistant',
      handle: 'me',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const weekly = await manager.create({
      name: 'Weekly Reporter',
      handle: 'weekly',
      description: 'Compiles Friday team updates and release metrics into a clean summary report.',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'write' }],
      routing: {
        acceptAutoRoute: true,
        specialties: ['weekly report', 'status summary'],
        defaultTarget: { hostId: null, projectPath: projectDir },
      },
    })
    await manager.create({
      name: 'Manual Only',
      handle: 'manual',
      agentId: 'claude-code',
      routing: { acceptAutoRoute: false, specialties: ['manual'] },
    })
    const privateDefault = await manager.create({
      name: 'Private Vault',
      handle: 'vault',
      agentId: 'claude-code',
    })
    await manager.update(privateDefault.id, {
      collab: { private: true, exceptions: [personal.id] },
    })
    const privateOptedIn = await manager.create({
      name: 'Private Finance',
      handle: 'finance',
      description: 'Prepares confidential customer quotes.',
      agentId: 'claude-code',
    })
    await manager.update(privateOptedIn.id, {
      collab: { private: true, exceptions: [personal.id] },
      routing: { acceptAutoRoute: true, specialties: ['quotes'] },
    })
    const privateHidden = await manager.create({
      name: 'Secret Hidden',
      handle: 'secret',
      agentId: 'claude-code',
    })
    await manager.update(privateHidden.id, {
      collab: { private: true, exceptions: [] },
      routing: { acceptAutoRoute: true, specialties: ['hidden'] },
    })
    const noHandoffs = await manager.create({
      name: 'Solo Bot',
      handle: 'solo',
      agentId: 'claude-code',
    })
    await manager.update(noHandoffs.id, { collab: { acceptHandoffs: false } })
    const pausedBot = await manager.create({
      name: 'Paused Bot',
      handle: 'paused',
      agentId: 'claude-code',
    })
    await manager.update(pausedBot.id, { paused: true })

    await manager.setPersonal({ botId: personal.id, routingMode: 'auto' })

    const preamble = await manager.mainContextPreamble(personal.id)
    expect(preamble).toContain('## Personal Agent routing')
    expect(preamble).toContain('routingMode=auto')
    expect(preamble).toContain('@weekly')
    expect(preamble).toContain('@finance')
    expect(preamble).not.toContain('@manual')
    expect(preamble).not.toContain('@vault')
    expect(preamble).not.toContain('@secret')
    expect(preamble).not.toContain('@solo')
    expect(preamble).not.toContain('@paused')

    const catalogSection =
      preamble!.split('### Specialist Bot routing catalog')[1]?.split('\n\n')[0] ?? ''
    const catalogLines = catalogSection
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- @'))
    expect(catalogLines).toHaveLength(2)
    for (const line of catalogLines) {
      expect(line.slice(2).length).toBeLessThanOrEqual(120)
    }

    // Confirm routingMode=confirm updates the preamble instructions, and specialist Bots do not get the catalog.
    await manager.setPersonal({ botId: personal.id, routingMode: 'confirm' })
    const confirmPreamble = await manager.mainContextPreamble(personal.id)
    expect(confirmPreamble).toContain('routingMode=confirm')
    const specialistPreamble = await manager.mainContextPreamble(weekly.id)
    expect(specialistPreamble).not.toContain('### Specialist Bot routing catalog')

    // Stage A deterministic routing: explicit @handle and unique eligible project owner.
    const explicit = await manager.matchPersonalRoute({ text: '@weekly compile friday notes' })
    expect(explicit).toMatchObject({ botId: weekly.id, stage: 'explicit_handle' })
    const byProject = await manager.matchPersonalRoute({
      text: 'Update changelog',
      hostId: null,
      projectPath: projectDir,
    })
    expect(byProject).toMatchObject({ botId: weekly.id, stage: 'unique_project_owner' })
    const deniedPrivate = await manager.matchPersonalRoute({ text: '@secret leak data' })
    expect(deniedPrivate).toBeNull()
  })

  it('persists routingReason and target location on receipt jobs and handoff cards', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const specialist = await manager.create({
      name: 'Weekly Bot',
      handle: 'weekly',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'write' }],
      routing: {
        acceptAutoRoute: true,
        specialties: ['weekly report'],
        defaultTarget: { hostId: null, projectPath: projectDir },
      },
    })
    const main = await manager.sendMain({ botId: personal.id, text: 'Handle this' })

    const req = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Fix Build',
      prompt: 'Fix the failing build.',
      routingReason: 'Matched AllowedApp project; no specialist Bot owns build fixes.',
      source: { kind: 'main', sessionId: main.sessionId },
    })
    expect(req.routingReason).toBe(
      'Matched AllowedApp project; no specialist Bot owns build fixes.',
    )
    expect(upsertReceiptJobSpy).toHaveBeenCalledWith(
      main.sessionId,
      personal.id,
      expect.objectContaining({
        requestId: req.id,
        targetHostId: null,
        targetHostName: 'Test Mac',
        projectName: 'AllowedApp',
        routingReason: 'Matched AllowedApp project; no specialist Bot owns build fixes.',
      }),
    )

    const handed = await manager.handoff({
      botId: specialist.id,
      sessionId: main.sessionId,
      title: 'Weekly Report',
      text: 'Compile this week updates.',
      routingReason: 'Matches Weekly Bot specialty: weekly report.',
    })
    expect(addHandoffEntrySpy).toHaveBeenCalledWith(
      main.sessionId,
      expect.objectContaining({
        handoffId: expect.stringMatching(/^ho-/),
        botId: specialist.id,
        routingReason: 'Matches Weekly Bot specialty: weekly report.',
        targetHostId: null,
        targetHostName: 'Test Mac',
        projectPath: projectDir,
        projectName: 'AllowedApp',
      }),
    )
    expect(handed.requestId).toBeTruthy()

    // Restart and confirm routingReason + target fields survive on both BotRequest and BotHandoffView.
    await manager.dispose()
    await startManager()
    const afterRestart = await manager.list()
    expect(afterRestart.requests.find((r) => r.id === req.id)?.routingReason).toBe(
      'Matched AllowedApp project; no specialist Bot owns build fixes.',
    )
    const specView = afterRestart.bots.find((b) => b.id === specialist.id)
    expect(specView?.handoffs?.[0]).toMatchObject({
      routingReason: 'Matches Weekly Bot specialty: weekly report.',
      targetHostId: null,
      targetHostName: 'Test Mac',
      projectPath: projectDir,
      projectName: 'AllowedApp',
    })
  })

  it('distinguishes legacy sync omitting routing from explicit null reset in syncUpsertPersona', async () => {
    const bot = await manager.create({
      name: 'Billing Bot',
      handle: 'billing',
      agentId: 'claude-code',
      routing: {
        acceptAutoRoute: false,
        specialties: ['invoices', 'quotes'],
        examples: ['Generate invoice for client'],
        defaultTarget: { hostId: null, projectPath: projectDir },
      },
    })

    // Older sync client omits `routing` entirely: must keep local routing fields intact.
    const legacyPersona: HostSyncBotPersonaItem = {
      kind: 'bot_persona',
      id: bot.id,
      name: 'Billing Bot Renamed',
      handle: bot.handle,
      description: 'Edited on an older device',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: 'claude-code',
      model: null,
      effort: null,
      roleMarkdown: '',
      limits: DEFAULT_BOT_LIMITS,
    }
    await manager.syncUpsertPersona(legacyPersona)
    const afterLegacy = (await manager.list()).bots.find((b) => b.id === bot.id)
    expect(afterLegacy?.name).toBe('Billing Bot Renamed')
    expect(afterLegacy?.routing).toEqual({
      acceptAutoRoute: false,
      specialties: ['invoices', 'quotes'],
      examples: ['Generate invoice for client'],
      defaultTarget: { hostId: null, projectPath: projectDir },
    })

    // Newer sync client explicitly passes `routing: null`: clears portable fields, keeps local defaultTarget.
    await manager.syncUpsertPersona({ ...legacyPersona, routing: null })
    const afterExplicitReset = (await manager.list()).bots.find((b) => b.id === bot.id)
    expect(afterExplicitReset?.routing).toEqual({
      acceptAutoRoute: true,
      specialties: [],
      examples: [],
      defaultTarget: { hostId: null, projectPath: projectDir },
    })
  })

  it('defaults private Bots to acceptAutoRoute=false consistently across BotView, persistence, and catalog', async () => {
    const bot = await manager.create({
      name: 'HR Bot',
      handle: 'hr',
      agentId: 'claude-code',
      routing: { specialties: ['payroll'] },
    })
    expect(effectiveBotAcceptAutoRoute(bot)).toBe(true)

    // Flipping private on automatically defaults acceptAutoRoute to false unless explicitly opted in.
    const priv = await manager.update(bot.id, { collab: { private: true } })
    expect(priv.routing?.acceptAutoRoute).toBe(false)
    expect(effectiveBotAcceptAutoRoute(priv)).toBe(false)

    // Clearing routing to null on a private Bot still exposes acceptAutoRoute=false to clients and omits routing on disk.
    const privDefault = await manager.update(bot.id, { routing: null })
    expect(privDefault.routing?.acceptAutoRoute).toBe(false)
    expect(effectiveBotAcceptAutoRoute(privDefault)).toBe(false)
    const rawDefault = JSON.parse(await readFile(botJsonOf(bot.id), 'utf8')) as Record<
      string,
      unknown
    >
    expect('routing' in rawDefault).toBe(false)

    // Explicitly opting a private Bot into acceptAutoRoute=true persists across restart.
    const privEnabled = await manager.update(bot.id, { routing: { acceptAutoRoute: true } })
    expect(privEnabled.routing?.acceptAutoRoute).toBe(true)
    expect(effectiveBotAcceptAutoRoute(privEnabled)).toBe(true)

    await manager.dispose()
    await startManager()
    const reloaded = (await manager.list()).bots.find((b) => b.id === bot.id)
    expect(reloaded?.routing?.acceptAutoRoute).toBe(true)
    expect(effectiveBotAcceptAutoRoute(reloaded)).toBe(true)
  })

  it('marks ended handoffs after restart with originalPromptUnavailable and accepts explicit prompt on bots.reassign', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const first = await manager.create({
      name: 'First Bot',
      handle: 'first',
      agentId: 'claude-code',
    })
    const second = await manager.create({
      name: 'Second Bot',
      handle: 'second',
      agentId: 'claude-code',
    })
    const main = await manager.sendMain({ botId: personal.id, text: 'Start handoffs' })

    const h1 = await manager.handoff({
      botId: first.id,
      sessionId: main.sessionId,
      title: 'Task One',
      text: 'Original detailed prompt one.',
    })
    const h2 = await manager.handoff({
      botId: first.id,
      sessionId: main.sessionId,
      title: 'Task Two',
      text: 'Original detailed prompt two.',
    })
    const reqs = (await manager.list()).requests
    for (const r of reqs) {
      if (r.sessionId) {
        await manager.onLocalSessionUpdate({
          sessionId: r.sessionId,
          status: 'ready',
          permissionCount: 0,
          lastTurnEndedAt: Date.now(),
        })
      }
    }

    // Before restart, original prompt is in memory so originalPromptUnavailable is absent.
    const beforeRestart = (await manager.list()).bots.find((b) => b.id === first.id)?.handoffs ?? []
    expect(beforeRestart.every((h) => h.originalPromptUnavailable === undefined)).toBe(true)

    // After restart, ended handoffs lose in-memory raw prompt and expose originalPromptUnavailable: true.
    await manager.dispose()
    await startManager()
    const afterRestart = (await manager.list()).bots.find((b) => b.id === first.id)?.handoffs ?? []
    const endedOne = afterRestart.find((h) => h.title === 'Task One')!
    const endedTwo = afterRestart.find((h) => h.title === 'Task Two')!
    expect(endedOne.originalPromptUnavailable).toBe(true)
    expect(endedTwo.originalPromptUnavailable).toBe(true)

    // Reassigning without a replacement prompt flags originalPromptUnavailable on the result.
    const resFallback = await manager.reassign({
      handoffId: endedOne.id,
      target: { kind: 'bot', botId: second.id },
    })
    expect(resFallback.originalPromptUnavailable).toBe(true)

    // Reassigning with a user-completed prompt uses it verbatim and clears the flag.
    const resCompleted = await manager.reassign({
      handoffId: endedTwo.id,
      target: { kind: 'bot', botId: second.id },
      prompt: 'Restored full instructions with exact constraints.',
    })
    expect(resCompleted.originalPromptUnavailable).toBeUndefined()
    const replacementReq = (await manager.list()).requests.find(
      (r) => r.source.kind === 'handoff' && r.source.handoffId === resCompleted.handoff?.id,
    )
    expect(replacementReq?.prompt).toContain('Restored full instructions with exact constraints.')
    expect(h1.requestId).toBeTruthy()
    expect(h2.requestId).toBeTruthy()
  })

  it('aggregates deliverable metadata for Bot turn-ended push notifications and consumes it once', async () => {
    const personal = await manager.create({
      name: 'My Assistant',
      handle: 'me',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const main = await manager.sendMain({ botId: personal.id, text: 'Draft the weekly report' })
    const req = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Weekly Report',
      prompt: 'Create weekly report document.',
      source: { kind: 'main', sessionId: main.sessionId },
    })
    await manager.recordWorkArtifact(req.sessionId!, {
      artifactId: 'art_weekly_01',
      action: 'create',
      version: 1,
      title: 'Week 3 Engineering Report',
    })
    await manager.onLocalSessionUpdate({
      sessionId: req.sessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })

    // Wait briefly for batched report flush if asynchronous, or inspect pending push meta directly.
    await expect
      .poll(() => manager.peekTurnEndedPushMeta(personal.id, main.sessionId))
      .toMatchObject({
        botId: personal.id,
        botName: 'My Assistant',
        requestId: req.id,
        deliverableCount: 1,
        primaryDeliverable: {
          kind: 'artifact',
          title: 'Week 3 Engineering Report',
          artifactId: 'art_weekly_01',
        },
      })

    const consumed = manager.consumeTurnEndedPushMeta(personal.id, main.sessionId)
    expect(consumed).toEqual({
      botId: personal.id,
      botName: 'My Assistant',
      requestId: req.id,
      deliverableCount: 1,
      primaryDeliverable: {
        kind: 'artifact',
        title: 'Week 3 Engineering Report',
        artifactId: 'art_weekly_01',
        hostId: null,
      },
    })

    // Next unrelated turn in the same chat must not re-send stale deliverable counts.
    expect(manager.consumeTurnEndedPushMeta(personal.id, main.sessionId)).toEqual({
      botId: personal.id,
      botName: 'My Assistant',
    })
  })

  it('names a finished job in the notice of the turn that reports it, not of the turn still running', async () => {
    const personal = await manager.create({
      name: 'My Assistant',
      handle: 'me',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const helper = await manager.create({
      name: 'Quotes',
      handle: 'quotes',
      agentId: 'claude-code',
    })
    const main = await manager.sendMain({ botId: personal.id, text: 'Quote January for East' })
    const finish = async (sessionId: string, artifactId: string): Promise<void> => {
      await manager.recordWorkArtifact(sessionId, {
        artifactId,
        action: 'create',
        version: 1,
        title: artifactId,
      })
      await manager.onLocalSessionUpdate({
        sessionId,
        status: 'ready',
        permissionCount: 0,
        lastTurnEndedAt: Date.now(),
      })
    }
    const nothing = { botId: personal.id, botName: 'My Assistant' }

    // The user has written again, so what comes back waits in line behind the turn that answers.
    awaitsTurnSpy.mockReturnValue(true)
    const handed = await manager.handoff({
      botId: helper.id,
      sessionId: main.sessionId,
      title: 'January quote',
      text: 'Write the January quote.',
    })
    const job = (await manager.list()).requests.find((r) => r.id === handed.requestId)!
    await finish(job.sessionId!, 'art_quote')
    await vi.waitFor(() => expect(deliverReportSpy).toHaveBeenCalledOnce())
    const own = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Weekly report',
      prompt: 'Write the weekly report.',
      source: { kind: 'main', sessionId: main.sessionId },
    })
    const sent = sendMessageSpy.mock.calls.length
    await finish(own.sessionId!, 'art_weekly')
    await vi.waitFor(() => expect(sendMessageSpy.mock.calls.length).toBeGreaterThan(sent))
    await manager.recordWorkArtifact(main.sessionId, {
      artifactId: 'art_answer',
      action: 'create',
      version: 1,
      title: 'art_answer',
    })

    // The turn still running ends: its notice names only what that turn made itself.
    expect(manager.consumeTurnEndedPushMeta(personal.id, main.sessionId)).toMatchObject({
      deliverableCount: 1,
      primaryDeliverable: { artifactId: 'art_answer' },
    })
    // A turn that fails or is muted takes nothing from the reports behind it either.
    manager.clearPendingPushDeliveries(main.sessionId)

    // The quote's report gets its turn while the weekly report's still waits.
    const quoteText = deliverReportSpy.mock.calls[0]![1]
    awaitsTurnSpy.mockImplementation((_, text) => text !== quoteText)
    expect(manager.consumeTurnEndedPushMeta(personal.id, main.sessionId)).toMatchObject({
      requestId: job.id,
      deliverableCount: 1,
      primaryDeliverable: { artifactId: 'art_quote' },
    })
    awaitsTurnSpy.mockReturnValue(false)
    expect(manager.consumeTurnEndedPushMeta(personal.id, main.sessionId)).toMatchObject({
      requestId: own.id,
      deliverableCount: 1,
      primaryDeliverable: { artifactId: 'art_weekly' },
    })
    expect(manager.consumeTurnEndedPushMeta(personal.id, main.sessionId)).toEqual(nothing)
  })

  it('refuses bots.reassign to non-whitelisted private Bots or Bots rejecting handoffs without cancelling source work', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const secret = await manager.create({
      name: 'Secret Bot',
      handle: 'secret',
      agentId: 'claude-code',
    })
    await manager.update(secret.id, { collab: { private: true, exceptions: [] } })

    const noHandoffs = await manager.create({
      name: 'Solo Bot',
      handle: 'solo',
      agentId: 'claude-code',
    })
    await manager.update(noHandoffs.id, { collab: { acceptHandoffs: false } })

    const whitelisted = await manager.create({
      name: 'Private Allowed',
      handle: 'priv-ok',
      agentId: 'claude-code',
    })
    await manager.update(whitelisted.id, { collab: { private: true, exceptions: [personal.id] } })

    const main = await manager.sendMain({ botId: personal.id, text: 'Run task' })
    const running = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Protected Task',
      prompt: 'Do not reassign to forbidden bots.',
      source: { kind: 'main', sessionId: main.sessionId },
    })
    stopSessionSpy.mockClear()

    await expect(
      manager.reassign({
        requestId: running.id,
        target: { kind: 'bot', botId: secret.id },
      }),
    ).rejects.toMatchObject({ code: 'forbidden', data: { reason: 'bot_private' } })

    await expect(
      manager.reassign({
        requestId: running.id,
        target: { kind: 'bot', botId: noHandoffs.id },
      }),
    ).rejects.toMatchObject({ code: 'forbidden', data: { reason: 'handoffs_disabled' } })

    expect(stopSessionSpy).not.toHaveBeenCalled()
    const stillRunning = (await manager.list()).requests.find((r) => r.id === running.id)
    expect(stillRunning?.status).toBe('running')
    expect(stillRunning?.reassignedTo).toBeUndefined()

    // Private Bot that explicitly whitelisted the originating Bot succeeds.
    const allowedRes = await manager.reassign({
      requestId: running.id,
      target: { kind: 'bot', botId: whitelisted.id },
    })
    expect(allowedRes.handoff?.toBotId).toBe(whitelisted.id)
  })

  it('tracks child project dispatches from handoff_to_bot folder work for target sync, deliverables, and cascading reassign cancellation', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const specialistA = await manager.create({
      name: 'Spec A',
      handle: 'spec-a',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'write' }],
    })
    const specialistB = await manager.create({
      name: 'Spec B',
      handle: 'spec-b',
      agentId: 'claude-code',
    })
    const main = await manager.sendMain({ botId: personal.id, text: 'Fix project bug' })

    const handed = await manager.handoff({
      botId: specialistA.id,
      sessionId: main.sessionId,
      title: 'Fix Bug',
      text: 'Fix build in AllowedApp.',
    })
    const parentReq = (await manager.list()).requests.find((r) => r.id === handed.requestId)!
    expect(parentReq.workspace).toBe(true)

    // Specialist A's folder-work session dispatches a real project child work session via parentSessionId.
    const childReq = await manager.dispatch({
      botId: specialistA.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Fix Build in AllowedApp',
      prompt: 'Edit AllowedApp files.',
      parentSessionId: parentReq.sessionId!,
    })
    expect(childReq.parentRequestId).toBe(parentReq.id)
    expect(childReq.source.kind).toBe('handoff')

    // Live handoff view must now reflect the child project location (not empty workspace).
    const specView = (await manager.list()).bots.find((b) => b.id === specialistA.id)
    const liveHandoffView = specView?.handoffs?.find((h) => h.status === 'running')
    expect(liveHandoffView).toMatchObject({
      projectPath: projectDir,
      projectName: 'AllowedApp',
    })
    expect(liveHandoffView?.workspace).toBeUndefined()

    // Child delivery files aggregate into handoff deliverables when the child finishes.
    const childDeliveryDir = path.join(
      dir,
      'bots',
      specialistA.id,
      'workspace',
      'notes',
      'deliveries',
      childReq.id,
    )
    await mkdir(childDeliveryDir, { recursive: true })
    await writeFile(path.join(childDeliveryDir, 'patch-notes.md'), '# Notes\n', 'utf8')
    await manager.onLocalSessionUpdate({
      sessionId: childReq.sessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })
    const afterChildDone = (await manager.list()).bots
      .find((b) => b.id === specialistA.id)
      ?.handoffs?.find((h) => h.id === liveHandoffView!.id)
    expect(afterChildDone?.deliverables).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'file', name: 'patch-notes.md' })]),
    )

    // Start a second active child project session and reassign the live handoff to Spec B:
    // BOTH the folder-work parent session AND the active project child session must be cancelled.
    const activeChild = await manager.dispatch({
      botId: specialistA.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Run Checks',
      prompt: 'Run long checks.',
      parentSessionId: parentReq.sessionId!,
    })
    stopSessionSpy.mockClear()

    await manager.reassign({
      handoffId: liveHandoffView!.id,
      target: { kind: 'bot', botId: specialistB.id },
    })

    const allReqs = (await manager.list()).requests
    expect(allReqs.find((r) => r.id === parentReq.id)?.status).toBe('cancelled')
    expect(allReqs.find((r) => r.id === activeChild.id)?.status).toBe('cancelled')
    expect(stopSessionSpy).toHaveBeenCalledWith(parentReq.sessionId)
    expect(stopSessionSpy).toHaveBeenCalledWith(activeChild.sessionId)
  })

  it('clears BotHandoffEntry workspace flag with JSON-safe workspace: false when switching to a project', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const specialist = await manager.create({
      name: 'Spec',
      handle: 'spec',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'write' }],
    })
    const main = await manager.sendMain({ botId: personal.id, text: 'Delegate' })
    const handed = await manager.handoff({
      botId: specialist.id,
      sessionId: main.sessionId,
      title: 'Project Job',
      text: 'Work on AllowedApp.',
    })
    const addArgs = addHandoffEntrySpy.mock.calls.at(-1)![1]
    expect(addArgs.workspace).toBe(true)

    const initialEntry: BotHandoffEntry = {
      kind: 'bot_handoff',
      id: handed.entryId,
      handoffId: addArgs.handoffId,
      botId: addArgs.botId,
      botName: addArgs.botName,
      botHandle: addArgs.botHandle,
      botSessionId: addArgs.botSessionId,
      prompt: addArgs.prompt,
      status: 'sent',
      summary: null,
      targetHostId: addArgs.targetHostId,
      targetHostName: addArgs.targetHostName,
      projectPath: addArgs.projectPath,
      projectName: addArgs.projectName,
      workspace: addArgs.workspace,
      after: null,
    }
    const parentReq = (await manager.list()).requests.find((r) => r.id === handed.requestId)!
    updateHandoffEntrySpy.mockClear()

    await manager.dispatch({
      botId: specialist.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Child Project',
      prompt: 'Run inside AllowedApp.',
      parentSessionId: parentReq.sessionId!,
    })

    const lastUpdate = updateHandoffEntrySpy.mock.calls.at(-1)?.[2]
    expect(lastUpdate).toMatchObject({
      projectPath: projectDir,
      projectName: 'AllowedApp',
      workspace: false,
    })

    // Simulate wire JSON serialization + client patch replay.
    const wirePatch: Patch = JSON.parse(
      JSON.stringify({ op: 'entry.update', id: initialEntry.id, changes: lastUpdate }),
    ) as Patch
    const initialState: ThreadState = {
      session: {} as SessionView,
      order: [initialEntry.id],
      byId: { [initialEntry.id]: initialEntry },
    }
    const replayed = applyPatches(initialState, [wirePatch])
    const updatedEntry = replayed.byId[initialEntry.id] as BotHandoffEntry
    expect(updatedEntry.projectPath).toBe(projectDir)
    expect(updatedEntry.workspace).toBe(false)
    expect(isThreadEntry(updatedEntry)).toBe(true)
  })

  it('updates original BotHandoffEntry.reassignedTo when reassigning an ended handoff even after restart', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const first = await manager.create({
      name: 'First Bot',
      handle: 'first',
      agentId: 'claude-code',
    })
    const second = await manager.create({
      name: 'Second Bot',
      handle: 'second',
      agentId: 'claude-code',
    })
    const main = await manager.sendMain({ botId: personal.id, text: 'Start' })
    const handed = await manager.handoff({
      botId: first.id,
      sessionId: main.sessionId,
      title: 'Finished Job',
      text: 'Original prompt.',
    })
    const req = (await manager.list()).requests.find((r) => r.id === handed.requestId)!
    await manager.onLocalSessionUpdate({
      sessionId: req.sessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })

    // Restart so the ended handoff is loaded strictly from bots-handoffs.json history.
    await manager.dispose()
    await startManager()
    updateHandoffEntrySpy.mockClear()

    const ended = (await manager.list()).bots.find((b) => b.id === first.id)!.handoffs![0]!
    expect(ended.status).toBe('completed')

    await manager.reassign({
      handoffId: ended.id,
      target: { kind: 'bot', botId: second.id },
      prompt: 'Restored instructions.',
    })

    expect(updateHandoffEntrySpy).toHaveBeenCalledWith(
      main.sessionId,
      handed.entryId,
      expect.objectContaining({
        reassignedTo: expect.objectContaining({ kind: 'bot', botId: second.id }),
      }),
    )
    const patchArg = updateHandoffEntrySpy.mock.calls.find(
      (call) => call[1] === handed.entryId,
    )?.[2]
    expect(patchArg?.status).toBeUndefined()
    expect(patchArg?.summary).toBeUndefined()
  })

  it('covers review suggestions: push delivery rollback, CJK punctuation Stage A, legacy sync private tightening, and byUser child lock key', async () => {
    const personal = await manager.create({
      name: 'My Assistant',
      handle: 'me',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'full' }],
    })
    const weekly = await manager.create({
      name: 'Weekly',
      handle: 'weekly',
      agentId: 'claude-code',
      routing: { acceptAutoRoute: true, specialties: ['weekly'] },
    })
    await manager.setPersonal({ botId: personal.id, routingMode: 'auto' })

    // Suggestion 3: CJK fullwidth punctuation after @handle still matches Stage A.
    const cjkMatch = await manager.matchPersonalRoute({ text: '@weekly\uFF1AWeekly update' })
    expect(cjkMatch).toMatchObject({ botId: weekly.id, stage: 'explicit_handle' })

    // Suggestion 5: legacy sync omitting routing while turning a Bot private tightens acceptAutoRoute to false.
    const legacyPrivateSync: HostSyncBotPersonaItem = {
      kind: 'bot_persona',
      id: weekly.id,
      name: weekly.name,
      handle: weekly.handle,
      description: weekly.description,
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
      agentId: 'claude-code',
      model: null,
      effort: null,
      roleMarkdown: '',
      limits: DEFAULT_BOT_LIMITS,
      collab: { acceptHandoffs: true, private: true, exceptions: [] },
    }
    await manager.syncUpsertPersona(legacyPrivateSync)
    const afterPrivateSync = (await manager.list()).bots.find((b) => b.id === weekly.id)
    expect(afterPrivateSync?.routing?.acceptAutoRoute).toBe(false)
    expect(effectiveBotAcceptAutoRoute(afterPrivateSync)).toBe(false)

    // Suggestion 2: failed report delivery rolls back pendingPushDeliveries instead of leaking stale metadata.
    const main = await manager.sendMain({ botId: personal.id, text: 'Run report' })
    const req = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Failing Wakeup',
      prompt: 'Produce doc.',
      source: { kind: 'main', sessionId: main.sessionId },
    })
    await manager.recordWorkArtifact(req.sessionId!, {
      artifactId: 'art_fail_wake',
      action: 'create',
      version: 1,
      title: 'Should Not Leak',
    })
    sendMessageSpy.mockRejectedValueOnce(new Error('session closed'))
    await manager.onLocalSessionUpdate({
      sessionId: req.sessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(manager.peekTurnEndedPushMeta(personal.id, main.sessionId)).toEqual({
      botId: personal.id,
      botName: 'My Assistant',
    })

    // Suggestion 1: external settings updates can dirty open Personal Agent chats.
    markBotContextDirtySpy.mockClear()
    manager.markPersonalBotContextsDirty()
    expect(markBotContextDirtySpy).toHaveBeenCalledWith(main.sessionId)

    // Suggestion 2 (cont.): paused handoff report (`deliverReport === false`) rolls back push meta,
    // and explicit clear drops queued metadata (used when Bot notifications are muted or turns error).
    const helperBot = await manager.create({
      name: 'Helper Bot',
      handle: 'helper',
      agentId: 'claude-code',
    })
    const pausedHand = await manager.handoff({
      botId: helperBot.id,
      sessionId: main.sessionId,
      title: 'Paused Report Handoff',
      text: 'Produce artifact while reports paused.',
    })
    const pausedReq = (await manager.list()).requests.find((r) => r.id === pausedHand.requestId)!
    await manager.recordWorkArtifact(pausedReq.sessionId!, {
      artifactId: 'art_paused_handoff',
      action: 'create',
      version: 1,
      title: 'Paused Artifact',
    })
    deliverReportSpy.mockResolvedValueOnce(false)
    await manager.onLocalSessionUpdate({
      sessionId: pausedReq.sessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })
    expect(manager.peekTurnEndedPushMeta(personal.id, main.sessionId)).toEqual({
      botId: personal.id,
      botName: 'My Assistant',
    })

    await manager.recordWorkArtifact(main.sessionId, {
      artifactId: 'art_direct_chat',
      action: 'create',
      version: 1,
      title: 'Muted Turn Artifact',
    })
    expect(manager.peekTurnEndedPushMeta(personal.id, main.sessionId)?.deliverableCount).toBe(1)
    manager.clearPendingPushDeliveries(main.sessionId)
    expect(manager.peekTurnEndedPushMeta(personal.id, main.sessionId)).toEqual({
      botId: personal.id,
      botName: 'My Assistant',
    })

    // Suggestion 6: concurrent bots.reassign on byUser main-chat handoffId and its child requestId serializes under one lock.
    const targetA = await manager.create({
      name: 'Target A',
      handle: 'target-a',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: null, path: projectDir, level: 'write' }],
    })
    const targetB = await manager.create({
      name: 'Target B',
      handle: 'target-b',
      agentId: 'claude-code',
    })
    const targetC = await manager.create({
      name: 'Target C',
      handle: 'target-c',
      agentId: 'claude-code',
    })
    const userHandoff = await manager.handoff({
      botId: targetA.id,
      sessionId: main.sessionId,
      title: 'User Mention Job',
      text: 'Handle via main chat.',
      byUser: true,
    })
    const byUserChild = await manager.dispatch({
      botId: targetA.id,
      targetHostId: null,
      projectPath: projectDir,
      title: 'Main Chat Child',
      prompt: 'Run child task.',
      source: { kind: 'main', sessionId: userHandoff.botSessionId },
    })
    const activeUserHandoff = (await manager.list()).bots
      .find((b) => b.id === targetA.id)!
      .handoffs!.find((h) => h.status === 'running')!
    const race = await Promise.allSettled([
      manager.reassign({
        handoffId: activeUserHandoff.id,
        target: { kind: 'bot', botId: targetB.id },
      }),
      manager.reassign({
        requestId: byUserChild.id,
        target: { kind: 'bot', botId: targetC.id },
      }),
    ])
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(race.filter((r) => r.status === 'rejected')).toHaveLength(1)
  })

  it('gives the Personal Agent the words to send on apart from the result', async () => {
    const quotes = await manager.create({
      name: 'Quotes',
      handle: 'quotes',
      agentId: 'claude-code',
    })
    const personal = await manager.create({
      name: 'My Assistant',
      handle: 'me',
      agentId: 'claude-code',
    })
    const other = await manager.create({ name: 'Ops', handle: 'ops', agentId: 'claude-code' })
    await manager.setPersonal({ botId: personal.id })
    latestReply = 'The quote is ready.\n\nReply to Mr. Wang:\n> Hello, here is the quote.'

    const handOut = async (botId: string): Promise<{ prompt: string; handoff: unknown }> => {
      const { sessionId } = await manager.sendMain({ botId, text: 'Quote these models' })
      const { requestId } = await manager.handoff({
        botId: quotes.id,
        sessionId,
        title: 'Quote',
        text: 'Quote these models.',
      })
      const request = (await manager.list()).requests.find((item) => item.id === requestId)!
      deliverReportSpy.mockClear()
      await manager.onLocalSessionUpdate({
        sessionId: request.sessionId!,
        status: 'ready',
        permissionCount: 0,
        lastTurnEndedAt: Date.now(),
      })
      await expect.poll(() => deliverReportSpy.mock.calls.length).toBe(1)
      return { prompt: workPrompts.at(-1)!, handoff: deliverReportSpy.mock.calls[0]![2].handoff }
    }

    const assistant = await handOut(personal.id)
    expect(assistant.prompt).toContain('end your answer with the words to send')
    expect(assistant.handoff).toMatchObject({
      result: latestReply,
      replySuggestion: {
        label: 'Reply to Mr. Wang',
        text: 'Hello, here is the quote.',
        rest: 'The quote is ready.',
      },
    })

    // Any other Bot hands work out as before.
    const plain = await handOut(other.id)
    expect(plain.prompt).not.toContain('words to send')
    expect(plain.handoff).toMatchObject({ result: latestReply })
    expect(plain.handoff).not.toHaveProperty('replySuggestion')
  })

  /** An assistant whose chat handed a quote to Quotes, whose work asks the user something. */
  async function handOutAndAsk(requestId: string, asked: Partial<BotWorkPermissionSnapshot> = {}) {
    const assistant = await manager.create({
      name: 'My Assistant',
      handle: 'me',
      agentId: 'claude-code',
    })
    const quotes = await manager.create({
      name: 'Quotes',
      handle: 'quotes',
      agentId: 'claude-code',
    })
    await manager.setPersonal({ botId: assistant.id })
    const own = await manager.sendMain({ botId: quotes.id, text: 'Hello' })
    const chat = await manager.sendMain({ botId: assistant.id, text: 'Quote Acme' })
    const handed = await manager.handoff({
      botId: quotes.id,
      sessionId: chat.sessionId,
      title: 'Acme quote',
      text: 'Quote Acme from the January price list.',
    })
    const job = (await manager.list()).requests.find((item) => item.id === handed.requestId)!
    await manager.onWorkPermissionRequested({
      ...question(job.sessionId!, quotes.id, requestId),
      ...asked,
    })
    return { assistant, quotes, own: own.sessionId, chat: chat.sessionId, job }
  }

  const viewOf = async (id: string) => (await manager.list()).bots.find((bot) => bot.id === id)!
  const requestOf = async (id: string) =>
    (await manager.list()).requests.find((item) => item.id === id)!
  const lastEmitted = (id: string) =>
    events.findLast((event) => event.type === 'bot.changed' && event.bot.id === id) as Extract<
      HostEvent,
      { type: 'bot.changed' }
    >

  it('asks a handed-out job’s question in the assistant’s chat, and only there', async () => {
    const { assistant, quotes, own, chat, job } = await handOutAndAsk('ask-1')

    expect(addWorkRequestSpy).toHaveBeenCalledExactlyOnceWith(
      chat,
      expect.objectContaining({
        kind: 'bot_work_request',
        workSessionTitle: 'Acme quote',
        askedBy: { botId: quotes.id, botName: 'Quotes' },
      }),
    )
    expect(await requestOf(job.id)).toMatchObject({
      status: 'waiting_user',
      escalatedSessionId: chat,
    })
    // The question counts once, for the Bot whose chat it waits in.
    expect(await viewOf(quotes.id)).toMatchObject({ needsYouCount: 0, status: 'running' })
    expect(await viewOf(assistant.id)).toMatchObject({ needsYouCount: 1, status: 'needs_you' })
    expect(lastEmitted(quotes.id).bot).toMatchObject({ needsYouCount: 0, status: 'running' })
    expect(lastEmitted(assistant.id).bot).toMatchObject({ needsYouCount: 1, status: 'needs_you' })

    const answer = { optionId: 'without' }
    await expect(manager.answerEscalatedWorkRequest(own, 'ask-1', answer)).rejects.toThrow()
    await manager.answerEscalatedWorkRequest(chat, 'ask-1', answer)
    expect(settleWorkRequestSpy).toHaveBeenCalledExactlyOnceWith(
      chat,
      'ask-1',
      expect.objectContaining(answer),
    )
    expect(await requestOf(job.id)).toMatchObject({ status: 'running' })
    expect(lastEmitted(assistant.id).bot).toMatchObject({ needsYouCount: 0 })
    expect(lastEmitted(assistant.id).bot.status).not.toBe('needs_you')
  })

  it('moves the question to the Bot’s own chat when the assistant’s chat goes', async () => {
    const goes: Record<string, (assistantId: string) => Promise<unknown>> = {
      archived: async (id) => manager.archiveChat(id, (await viewOf(id)).defaultChatId ?? 'main'),
      'no longer the assistant': () => manager.setPersonal({ botId: null }),
      deleted: (id) => manager.delete(id),
    }
    for (const [how, go] of Object.entries(goes)) {
      await manager.dispose()
      await rm(dir, { recursive: true, force: true })
      await startManager()
      const { assistant, quotes, own, chat, job } = await handOutAndAsk('ask-2')
      expect(addWorkRequestSpy.mock.calls.at(-1)?.[0], how).toBe(chat)

      await go(assistant.id)
      expect(settleWorkRequestSpy, how).toHaveBeenCalledExactlyOnceWith(chat, 'ask-2', 'withdrawn')
      const [askedIn, card] = addWorkRequestSpy.mock.calls.at(-1)!
      expect(askedIn, how).toBe(own)
      expect(card, how).not.toHaveProperty('askedBy')
      expect(await requestOf(job.id), how).toMatchObject({
        status: 'waiting_user',
        escalatedSessionId: own,
      })
      expect(await viewOf(quotes.id), how).toMatchObject({ needsYouCount: 1, status: 'needs_you' })
      await manager.answerEscalatedWorkRequest(own, 'ask-2', { optionId: 'without' })
      expect((await requestOf(job.id)).status, how).toBe('running')
    }
  })

  it('keeps the key of what a job waits on when its question moves', async () => {
    const toolTitle = 'https network access to example.com'
    const toolTitleTemplate = {
      key: 'codex.approval.networkTitle',
      params: { protocol: 'https', host: 'example.com' },
    } as const
    const options = [{ id: 'once', name: 'Allow once', kind: 'allow_once' as const }]
    const permission = { requestId: 'ask-4', options }
    const { own, chat, job } = await handOutAndAsk('ask-4', {
      toolTitle,
      toolTitleTemplate,
      permission,
    })
    const waits = { waitingTitle: toolTitle, waitingTitleTemplate: toolTitleTemplate }
    expect(await requestOf(job.id)).toMatchObject({ ...waits, escalatedSessionId: chat })

    await manager.setPersonal({ botId: null })
    expect(await requestOf(job.id)).toMatchObject({ ...waits, escalatedSessionId: own })
    expect(addWorkRequestSpy.mock.calls.at(-1)?.[1]).toMatchObject({ toolTitle, toolTitleTemplate })
  })

  it('leaves a job another Bot handed out to the chat of the Bot doing it', async () => {
    const lead = await manager.create({ name: 'Lead', handle: 'lead', agentId: 'claude-code' })
    const quotes = await manager.create({
      name: 'Quotes',
      handle: 'quotes',
      agentId: 'claude-code',
    })
    const own = await manager.sendMain({ botId: quotes.id, text: 'Hello' })
    const chat = await manager.sendMain({ botId: lead.id, text: 'Quote Acme' })
    const handed = await manager.handoff({
      botId: quotes.id,
      sessionId: chat.sessionId,
      title: 'Acme quote',
      text: 'Quote Acme.',
    })
    const job = await requestOf(handed.requestId!)
    await manager.onWorkPermissionRequested(question(job.sessionId!, quotes.id, 'ask-3'))
    const [askedIn, card] = addWorkRequestSpy.mock.calls.at(-1)!
    expect(askedIn).toBe(own.sessionId)
    expect(card).not.toHaveProperty('askedBy')
    expect(await viewOf(quotes.id)).toMatchObject({ needsYouCount: 1, status: 'needs_you' })
  })
})
