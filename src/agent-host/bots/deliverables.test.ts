// Tests BotDeliverable auto-collection, delivery directory safety, parent-session read-only
// deliverable allowlist, and cross-host read-only artifact proxy (Refs #408).

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, HostEvent } from '@shared/agent-host'
import {
  mergeBotDeliverables,
  normalizeBotDeliverables,
  type BotDeliverable,
  type BotRemoteAnswer,
  type BotRemoteCall,
} from '@shared/bots'
import { DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import {
  applyPatchInPlace,
  type BotHandoffEntry,
  type BotReceiptJob,
  type FromSession,
  type SessionView,
  type ThreadState,
} from '@shared/thread'
import { ArtifactStore } from '../artifacts/store'
import { ArtifactTools } from '../artifacts/tools'
import { HostError } from '../errors'
import { startThreadService } from '../threads/service'
import { ThreadStoreError, type ThreadStore } from '../threads/store'
import { BotManager, type BotSessionBridge } from './manager'

function makeHostSettings(): HostSettings {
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
    bots: { maxConcurrent: 6, allowAgentHandoff: true },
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

describe('BotDeliverable collection, allowlist, and cross-host read proxy', () => {
  let dir: string
  let projectDir: string
  let outsideDir: string
  let manager: BotManager
  let events: HostEvent[]
  let receiptJobs: BotReceiptJob[]
  let handoffUpdates: Array<{
    sessionId: string
    entryId: string
    changes: {
      status?: 'sent' | 'completed' | 'failed'
      summary?: string | null
      endedAt?: number
      deliverables?: BotDeliverable[]
    }
  }>
  let reportsDelivered: Array<{ sessionId: string; text: string; from: FromSession }>
  let mainMessages: Array<{ sessionId: string; text: string }>
  let remoteHandler: (call: BotRemoteCall) => Promise<BotRemoteAnswer>
  let remoteCalls: BotRemoteCall[]
  let artifactMetaMap: Map<
    string,
    {
      title: string
      version: number
      artifactType: 'page' | 'document' | 'sheet' | 'slides' | 'canvas'
      projectPath: string
    }
  >

  async function startManager(): Promise<void> {
    let seq = 1
    const sessions: BotSessionBridge = {
      createMainSession: vi.fn(async () => ({ sessionId: `main-${seq++}` })),
      createWorkSession: vi.fn(async () => ({ sessionId: `work-${seq++}`, branch: null })),
      sendMessage: vi.fn<BotSessionBridge['sendMessage']>(async (sessionId, content) => {
        const text = content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
        mainMessages.push({ sessionId, text })
      }),
      deliverReport: vi.fn(async (sessionId, text, from) => {
        reportsDelivered.push({ sessionId, text, from })
        return true
      }),
      readLatestReply: vi.fn(async () => 'Work completed cleanly.'),
      stopSession: vi.fn(async () => {}),
      archiveSession: vi.fn(async () => {}),
      deleteSession: vi.fn(async () => {}),
      countBotWorkSessions: () => 0,
      isSessionRunning: () => false,
      upsertReceiptJob: vi.fn((_chatSessionId, _botId, job) => {
        receiptJobs.push(job)
      }),
      addHandoffEntry: vi.fn(() => `handoff-entry-${seq++}`),
      updateHandoffEntry: vi.fn((sessionId, entryId, changes) => {
        handoffUpdates.push({ sessionId, entryId, changes })
      }),
      addBotEvent: vi.fn(),
      markBotContextDirty: vi.fn(),
    }
    manager = new BotManager({
      userDataPath: dir,
      personalAgentV1: true,
      platform: process.platform,
      hostName: () => 'Home Mac',
      agents: () => [claudeCode()],
      settings: makeHostSettings,
      projects: () => [{ path: projectDir, name: 'ClientApp', missing: false, lastOpenedAt: 0 }],
      sessions,
      readArtifactMeta: async (artifactId) => artifactMetaMap.get(artifactId) ?? null,
      remote: async (call) => {
        remoteCalls.push(call)
        return remoteHandler(call)
      },
      reportDebounceMs: 10,
      emit: (event) => {
        events.push(event)
      },
      log: () => {},
    })
    await manager.load()
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-bot-deliverables-'))
    projectDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-deliv-project-'))
    outsideDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-deliv-outside-'))
    events = []
    receiptJobs = []
    handoffUpdates = []
    reportsDelivered = []
    mainMessages = []
    remoteCalls = []
    artifactMetaMap = new Map()
    remoteHandler = async () => ({ ok: false, code: 'offline', message: 'Host is offline.' })
    await startManager()
  })

  afterEach(async () => {
    await manager.dispose()
    await rm(dir, { recursive: true, force: true })
    await rm(projectDir, { recursive: true, force: true })
    await rm(outsideDir, { recursive: true, force: true })
  })

  it('normalizes and deduplicates BotDeliverable items and rejects traversal paths', () => {
    const normalized = normalizeBotDeliverables([
      {
        kind: 'artifact',
        artifactId: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
        version: 1,
        title: 'Weekly Draft',
        artifactType: 'document',
        hostId: null,
        projectPath: '/work/app',
      },
      {
        kind: 'artifact',
        artifactId: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
        version: 3,
        title: 'Weekly Final',
        artifactType: 'document',
        hostId: null,
        projectPath: '/work/app',
      },
      {
        kind: 'file',
        name: 'escape.txt',
        relativePath: '../escape.txt',
        bytes: 10,
        hostId: null,
      },
      {
        kind: 'file',
        name: 'report.pdf',
        relativePath: 'notes/deliveries/req-1/report.pdf',
        bytes: 512,
        mimeType: 'application/pdf',
        hostId: null,
      },
      { kind: 'code_change', requestId: 'req-1' },
    ])
    expect(normalized).toEqual([
      {
        kind: 'artifact',
        artifactId: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
        version: 3,
        title: 'Weekly Final',
        artifactType: 'document',
        hostId: null,
        projectPath: '/work/app',
      },
      {
        kind: 'file',
        name: 'report.pdf',
        relativePath: 'notes/deliveries/req-1/report.pdf',
        bytes: 512,
        mimeType: 'application/pdf',
        hostId: null,
      },
      { kind: 'code_change', requestId: 'req-1' },
    ])

    const merged = mergeBotDeliverables(normalized, [
      {
        kind: 'artifact',
        artifactId: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
        version: 2,
        title: 'Stale',
        artifactType: 'document',
        hostId: null,
        projectPath: '/work/app',
      },
    ])
    expect(merged[0]).toMatchObject({ version: 3, title: 'Weekly Final' })
  })

  it('auto-collects local ArtifactService.wrote artifacts and notes/deliveries/<id>/ files safely', async () => {
    const bot = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const main = await manager.sendMain({ botId: bot.id, text: 'Prepare the report' })
    const req = await manager.dispatch({
      botId: bot.id,
      targetHostId: null,
      projectPath: '',
      workspace: true,
      title: 'Weekly Summary',
      prompt: 'Write the weekly summary.',
      source: { kind: 'main', sessionId: main.sessionId },
    })

    // Workspace work sessions receive the delivery folder hint in workContext.
    const ctx = await manager.workContext(bot.id, req.sessionId!)
    expect(ctx).toContain(`notes/deliveries/${req.id}/`)

    // Hook ArtifactService.wrote for create -> update -> delete lifecycle.
    const artDoc = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'
    const artTemp = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D4'
    artifactMetaMap.set(artDoc, {
      title: 'Weekly Report v1',
      version: 1,
      artifactType: 'document',
      projectPath: projectDir,
    })
    artifactMetaMap.set(artTemp, {
      title: 'Scratch Page',
      version: 1,
      artifactType: 'page',
      projectPath: projectDir,
    })

    await manager.recordWorkArtifact(req.sessionId!, {
      artifactId: artDoc,
      title: 'Weekly Report v1',
      action: 'create',
      version: 1,
    })
    await manager.recordWorkArtifact(req.sessionId!, {
      artifactId: artTemp,
      title: 'Scratch Page',
      action: 'create',
      version: 1,
    })

    artifactMetaMap.set(artDoc, {
      title: 'Weekly Report v2',
      version: 2,
      artifactType: 'document',
      projectPath: projectDir,
    })
    await manager.recordWorkArtifact(req.sessionId!, {
      artifactId: artDoc,
      title: 'Weekly Report v2',
      action: 'update',
      version: 2,
    })
    await manager.recordWorkArtifact(req.sessionId!, {
      artifactId: artTemp,
      title: 'Scratch Page',
      action: 'delete',
      version: null,
    })

    // Save a plain deliverable file, a hidden dotfile, and an escaping symlink in notes/deliveries/<id>/.
    const deliveryDir = path.join(dir, 'bots', bot.id, 'workspace', 'notes', 'deliveries', req.id)
    await mkdir(deliveryDir, { recursive: true })
    await writeFile(path.join(deliveryDir, 'summary.md'), '# Weekly Summary\n', 'utf8')
    await writeFile(path.join(deliveryDir, '.hidden'), 'ignore', 'utf8')
    const secretFile = path.join(outsideDir, 'secret.txt')
    await writeFile(secretFile, 'do not leak', 'utf8')
    await symlink(secretFile, path.join(deliveryDir, 'escape.txt'))

    // Finish the work session so delivery files are collected and persisted.
    await manager.onLocalSessionUpdate({
      sessionId: req.sessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })

    const savedReq = (await manager.list()).requests.find((r) => r.id === req.id)
    expect(savedReq?.deliverables).toEqual([
      {
        kind: 'artifact',
        artifactId: artDoc,
        version: 2,
        title: 'Weekly Report v2',
        artifactType: 'document',
        hostId: null,
        projectPath: projectDir,
      },
      {
        kind: 'file',
        name: 'summary.md',
        relativePath: `notes/deliveries/${req.id}/summary.md`,
        bytes: Buffer.byteLength('# Weekly Summary\n', 'utf8'),
        mimeType: 'text/markdown',
        hostId: null,
      },
    ])

    // Receipt job carries the same deliverables.
    const latestReceipt = receiptJobs.filter((j) => j.requestId === req.id).at(-1)
    expect(latestReceipt?.deliverables).toEqual(savedReq?.deliverables)

    // Restart manager and confirm deliverables survive persistence.
    await manager.dispose()
    await startManager()
    const reloaded = (await manager.list()).requests.find((r) => r.id === req.id)
    expect(reloaded?.deliverables).toEqual(savedReq?.deliverables)
  })

  it('aggregates work artifacts and notes/handoffs/<id>/ files onto BotHandoffView, BotHandoffEntry, and FromHandoff', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const specialist = await manager.create({
      name: 'Report Bot',
      handle: 'report',
      agentId: 'claude-code',
    })
    const personalMain = await manager.sendMain({ botId: personal.id, text: 'Ask Report Bot' })
    const started = await manager.handoff({
      sessionId: personalMain.sessionId,
      botId: specialist.id,
      text: 'Generate the Q4 report deck.',
      title: 'Q4 Report Deck',
    })

    const specialistView = (await manager.list()).bots.find((b) => b.id === specialist.id)
    const liveHandoff = specialistView?.handoffs?.find((h) => h.status === 'running')
    expect(liveHandoff).toBeDefined()

    const artId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E1'
    artifactMetaMap.set(artId, {
      title: 'Q4 Slides',
      version: 1,
      artifactType: 'slides',
      projectPath: projectDir,
    })
    await manager.recordWorkArtifact(started.botSessionId!, {
      artifactId: artId,
      title: 'Q4 Slides',
      action: 'create',
      version: 1,
    })

    // Save a handoff file inside notes/handoffs/<handoffId>/.
    const handoffDir = path.join(
      dir,
      'bots',
      specialist.id,
      'workspace',
      'notes',
      'handoffs',
      liveHandoff!.id,
    )
    await mkdir(handoffDir, { recursive: true })
    await writeFile(path.join(handoffDir, 'deck-notes.md'), '# Notes\n', 'utf8')

    // Finish specialist's work session so the handoff settles and reports back to Personal.
    await manager.onLocalSessionUpdate({
      sessionId: started.botSessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })

    const expectedDeliverables: BotDeliverable[] = [
      {
        kind: 'artifact',
        artifactId: artId,
        version: 1,
        title: 'Q4 Slides',
        artifactType: 'slides',
        hostId: null,
        projectPath: projectDir,
      },
      {
        kind: 'file',
        name: 'deck-notes.md',
        relativePath: `notes/handoffs/${liveHandoff!.id}/deck-notes.md`,
        bytes: Buffer.byteLength('# Notes\n', 'utf8'),
        mimeType: 'text/markdown',
        hostId: null,
      },
    ]

    const afterBot = (await manager.list()).bots.find((b) => b.id === specialist.id)
    const settledHandoff = afterBot?.handoffs?.find((h) => h.id === liveHandoff!.id)
    expect(settledHandoff?.status).toBe('completed')
    expect(settledHandoff?.deliverables).toEqual(expectedDeliverables)

    const latestEntryUpdate = handoffUpdates.at(-1)
    expect(latestEntryUpdate?.changes.deliverables).toEqual(expectedDeliverables)

    const deliveredReport = reportsDelivered.at(-1)
    expect(deliveredReport?.from.handoff?.deliverables).toEqual(expectedDeliverables)
    expect(deliveredReport?.text).toContain('Q4 Slides')

    // Parent session (personalMain) is now allowed read-only access to the handoff's artifact.
    expect(manager.resolveDeliverableArtifact(personalMain.sessionId, artId)).toMatchObject({
      hostId: null,
      projectPath: projectDir,
      title: 'Q4 Slides',
      artifactType: 'slides',
    })
    expect(manager.resolveDeliverableArtifact('unrelated-session', artId)).toBeNull()
  })

  it('collects remote work artifacts, enforces allowlist on proxyRemoteArtifact, and degrades cleanly when offline', async () => {
    const bot = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
      grants: [{ kind: 'project', hostId: 'host-mac-pro', path: '/remote/repo', level: 'full' }],
    })
    const main = await manager.sendMain({ botId: bot.id, text: 'Run on Mac Pro' })

    const remoteArtId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D9'
    const remoteDeliverable: BotDeliverable = {
      kind: 'artifact',
      artifactId: remoteArtId,
      version: 1,
      title: 'Remote Analysis',
      artifactType: 'sheet',
      hostId: 'host-mac-pro',
      projectPath: '/remote/repo',
    }
    let remoteOnline = true
    remoteHandler = async (call) => {
      if (call.kind === 'list_targets') {
        return {
          ok: true,
          data: [
            {
              hostId: 'host-mac-pro',
              name: 'Mac Pro',
              platform: 'darwin',
              online: true,
              self: false,
              projects: [{ path: '/remote/repo', name: 'repo' }],
              agents: [{ id: 'claude-code', name: 'Claude Code', ready: true, mcp: true }],
              load: { cpuPct: 10, memPct: 20, workingSessions: 0 },
            },
          ],
        }
      }
      if (call.kind === 'dispatch_session') {
        return { ok: true, data: { sessionId: 'remote-work-1', branch: null } }
      }
      if (call.kind === 'read_session_reply') {
        return { ok: true, data: 'Done on Mac Pro.' }
      }
      if (call.kind === 'read_session_artifacts') {
        return { ok: true, data: [remoteDeliverable] }
      }
      if (call.kind === 'read_artifact') {
        if (!remoteOnline) return { ok: false, code: 'offline', message: 'Host offline' }
        return {
          ok: true,
          data: {
            title: 'Remote Analysis',
            version: 1,
            html: '',
            type: { name: 'sheet', format: 'v1' },
            strict: false,
            files: [{ path: 'sheet.json', size: 12, type: 'application/json', hash: 'abc' }],
          },
        }
      }
      return { ok: true, data: null }
    }

    const req = await manager.dispatch({
      botId: bot.id,
      targetHostId: 'host-mac-pro',
      projectPath: '/remote/repo',
      title: 'Remote Audit',
      prompt: 'Audit remote repo.',
      source: { kind: 'main', sessionId: main.sessionId },
    })
    await manager.onRemoteEvent({
      kind: 'session_update',
      hostId: 'host-mac-pro',
      sessionId: req.sessionId!,
      status: 'ready',
      permissionCount: 0,
      error: null,
      lastTurnEndedAt: Date.now(),
    })

    const finished = (await manager.list()).requests.find((r) => r.id === req.id)
    expect(finished?.deliverables).toEqual([remoteDeliverable])

    // The chat's next notification names the computer, so a device opens the artifact from there.
    await expect
      .poll(() => manager.peekTurnEndedPushMeta(bot.id, main.sessionId)?.primaryDeliverable)
      .toEqual({
        kind: 'artifact',
        title: 'Remote Analysis',
        artifactId: remoteArtId,
        hostId: 'host-mac-pro',
      })

    // 1. Registered remote deliverable can be proxied read-only.
    const proxied = (await manager.proxyRemoteArtifact({
      hostId: 'host-mac-pro',
      op: 'read',
      id: remoteArtId,
      sessionId: main.sessionId,
    })) as { title: string }
    expect(proxied.title).toBe('Remote Analysis')

    // 2. Unregistered artifact ID is strictly forbidden BEFORE touching remote bridge.
    const callsBeforeForbidden = remoteCalls.length
    await expect(
      manager.proxyRemoteArtifact({
        hostId: 'host-mac-pro',
        op: 'read',
        id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2FF',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(remoteCalls.length).toBe(callsBeforeForbidden)

    // 3. Wrong parent sessionId is strictly forbidden.
    await expect(
      manager.proxyRemoteArtifact({
        hostId: 'host-mac-pro',
        op: 'read',
        id: remoteArtId,
        sessionId: 'unrelated-session',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })

    // 4. Offline remote host throws host_offline with deliverable metadata for graceful UI fallback.
    remoteOnline = false
    await expect(
      manager.proxyRemoteArtifact({
        hostId: 'host-mac-pro',
        op: 'read',
        id: remoteArtId,
      }),
    ).rejects.toMatchObject({
      code: 'host_offline',
      data: {
        reason: 'host_offline',
        hostId: 'host-mac-pro',
        deliverable: remoteDeliverable,
      },
    })
  })

  it('enforces strict parent-session read-only allowlist in ArtifactTools without permitting writes or cross-session leaks', async () => {
    const storeDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-deliv-artifacts-'))
    const pending = new Map<number, { resolve(value: unknown): void; reject(e: unknown): void }>()
    let nextId = 0
    const handle = startThreadService(
      { file: path.join(storeDir, 'threads.db'), contentDir: path.join(storeDir, 'content') },
      (reply) => {
        if (reply.type !== 'result' && reply.type !== 'error') return
        const waiting = pending.get(reply.id)
        pending.delete(reply.id)
        if (reply.type === 'result') waiting?.resolve(reply.value)
        else waiting?.reject(new ThreadStoreError(reply.message, reply.code, reply.data))
      },
    )
    const ask =
      (op: 'artifact' | 'runtime') =>
      (name: string, params: unknown): Promise<unknown> =>
        new Promise((resolve, reject) => {
          const id = ++nextId
          pending.set(id, { resolve, reject })
          handle({ id, op, call: { name, params } as never })
        })
    const threads = { artifact: ask('artifact'), runtime: ask('runtime') } as unknown as ThreadStore
    try {
      const store = new ArtifactStore({
        threads,
        contentDir: path.join(storeDir, 'content'),
        log: () => {},
        changed: () => {},
        version: () => {},
        activity: () => {},
      })

      const parentSessionId = 'parent-main-1'
      const unrelatedSessionId = 'other-session-2'
      const botWorkspace = path.join(dir, 'parent-workspace')
      const delivered = await store.create({
        project: projectDir,
        sessionId: 'work-sess-1',
        title: 'Client Proposal',
        pages: 1,
        note: null,
        files: [{ path: 'index.html', data: Buffer.from('<h1>Proposal</h1>', 'utf8') }],
      })
      const secretOther = await store.create({
        project: projectDir,
        sessionId: 'other-work-2',
        title: 'Unrelated Secret',
        pages: 1,
        note: null,
        files: [{ path: 'index.html', data: Buffer.from('<h1>Top Secret</h1>', 'utf8') }],
      })

      const remoteArtId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E5'
      let remoteOffline = false
      const tools = new ArtifactTools({
        store,
        sessionTitle: () => 'Test Session',
        runningTurn: () => null,
        resolveDeliverableArtifact: (sid, artId) => {
          if (sid === parentSessionId && artId === delivered.id) {
            return { hostId: null, projectPath: projectDir, title: 'Client Proposal' }
          }
          if (sid === parentSessionId && artId === remoteArtId) {
            return { hostId: 'host-studio', projectPath: '/studio/app', title: 'Studio Deck' }
          }
          return null
        },
        readRemoteArtifact: async (params) => {
          if (remoteOffline) {
            throw new HostError('host_offline', 'Source computer offline', {
              reason: 'host_offline',
              hostId: params.hostId,
            })
          }
          if (params.op === 'read') {
            return {
              title: 'Studio Deck',
              version: 2,
              html: '<p>Remote deck html</p>',
              type: null,
              strict: false,
              files: [{ path: 'index.html', size: 23, type: 'text/html', hash: 'h1' }],
            }
          }
          return [
            { version: 2, createdAt: 1_700_000_000_000, author: 'work', note: null, size: 23 },
          ]
        },
      })

      const parentCaller = { sessionId: parentSessionId, project: botWorkspace }
      const unrelatedCaller = { sessionId: unrelatedSessionId, project: botWorkspace }
      const externalCaller = {
        sessionId: parentSessionId,
        project: botWorkspace,
        external: { starterId: 'ext-1', label: 'ext', transport: 'http' as const },
      }

      // 1. Parent session can read delivered cross-project artifact and list its versions.
      const readRes = await tools.call(parentCaller, 'read_artifact', { id: delivered.id })
      expect(readRes.isError).toBeFalsy()
      expect((readRes.structuredContent as { text: string }).text).toContain('<h1>Proposal</h1>')

      const verRes = await tools.call(parentCaller, 'list_artifact_versions', {
        id: delivered.id,
      })
      expect(verRes.isError).toBeFalsy()

      // 2. Parent session CANNOT modify or delete the cross-project deliverable (strictly read-only!).
      const updateRes = await tools.call(parentCaller, 'update_artifact', {
        id: delivered.id,
        base_version: 1,
        html: '<h1>Tampered</h1>',
      })
      expect(updateRes.isError).toBe(true)
      const deleteRes = await tools.call(parentCaller, 'delete_artifact', {
        id: delivered.id,
      })
      expect(deleteRes.isError).toBe(true)

      // 3. Parent session CANNOT read an unrelated artifact in the same project.
      const leakRes = await tools.call(parentCaller, 'read_artifact', { id: secretOther.id })
      expect(leakRes.isError).toBe(true)

      // 4. Unrelated session CANNOT read the delivered artifact.
      const crossSessionRes = await tools.call(unrelatedCaller, 'read_artifact', {
        id: delivered.id,
      })
      expect(crossSessionRes.isError).toBe(true)

      // 5. External MCP caller NEVER gets parent-session deliverable allowlist.
      const externalRes = await tools.call(externalCaller, 'read_artifact', {
        id: delivered.id,
      })
      expect(externalRes.isError).toBe(true)

      // 6. Parent session can read a cross-host deliverable when online, and sees offline message when offline.
      const remoteRead = await tools.call(parentCaller, 'read_artifact', { id: remoteArtId })
      expect(remoteRead.isError).toBeFalsy()
      expect((remoteRead.structuredContent as { text: string; host_id: string }).text).toContain(
        'Remote deck html',
      )
      expect((remoteRead.structuredContent as { host_id: string }).host_id).toBe('host-studio')

      remoteOffline = true
      const offlineRead = await tools.call(parentCaller, 'read_artifact', { id: remoteArtId })
      expect(offlineRead.isError).toBe(true)
      const offlineText = (offlineRead.content[0] as { text: string }).text
      expect(offlineText).toContain('offline')
    } finally {
      await rm(storeDir, { recursive: true, force: true })
    }
  })

  it('clears deleted deliverables from the bot_handoff thread entry via explicit empty array patch', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const specialist = await manager.create({
      name: 'Temp Bot',
      handle: 'temp-bot',
      agentId: 'claude-code',
    })
    const personalMain = await manager.sendMain({ botId: personal.id, text: 'Run temp job' })
    const started = await manager.handoff({
      sessionId: personalMain.sessionId,
      botId: specialist.id,
      text: 'Create then delete a temp artifact.',
      title: 'Temp Artifact Job',
    })

    const thread: ThreadState = { session: {} as SessionView, order: [], byId: {} }
    const entryId = started.entryId
    const initialEntry: BotHandoffEntry = {
      kind: 'bot_handoff',
      id: entryId,
      botId: specialist.id,
      botName: specialist.name,
      botHandle: specialist.handle,
      botSessionId: started.botSessionId,
      prompt: 'Create then delete a temp artifact.',
      status: 'sent',
      summary: null,
      after: null,
    }
    applyPatchInPlace(thread, { op: 'entry.add', entry: initialEntry })

    const tempArt = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2F9'
    artifactMetaMap.set(tempArt, {
      title: 'Temporary Draft',
      version: 1,
      artifactType: 'document',
      projectPath: projectDir,
    })

    handoffUpdates = []
    await manager.recordWorkArtifact(started.botSessionId!, {
      artifactId: tempArt,
      title: 'Temporary Draft',
      action: 'create',
      version: 1,
    })
    for (const upd of handoffUpdates) {
      applyPatchInPlace(thread, { op: 'entry.update', id: upd.entryId, changes: upd.changes })
    }
    expect((thread.byId[entryId] as BotHandoffEntry).deliverables).toHaveLength(1)

    handoffUpdates = []
    await manager.recordWorkArtifact(started.botSessionId!, {
      artifactId: tempArt,
      title: 'Temporary Draft',
      action: 'delete',
      version: null,
    })
    for (const upd of handoffUpdates) {
      applyPatchInPlace(thread, { op: 'entry.update', id: upd.entryId, changes: upd.changes })
    }
    expect((thread.byId[entryId] as BotHandoffEntry).deliverables).toEqual([])

    handoffUpdates = []
    await manager.onLocalSessionUpdate({
      sessionId: started.botSessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })
    for (const upd of handoffUpdates) {
      applyPatchInPlace(thread, { op: 'entry.update', id: upd.entryId, changes: upd.changes })
    }
    const finalRow = thread.byId[entryId] as BotHandoffEntry
    expect(finalRow.status).toBe('completed')
    expect(finalRow.deliverables).toEqual([])
  })

  it('persists reassignedFrom/reassignedTo alongside deliverables across restart', async () => {
    const personal = await manager.create({
      name: 'Personal',
      handle: 'personal',
      agentId: 'claude-code',
    })
    const specialist = await manager.create({
      name: 'Writer Bot',
      handle: 'writer',
      agentId: 'claude-code',
    })
    const main = await manager.sendMain({ botId: personal.id, text: 'Draft proposal' })
    const initial = await manager.dispatch({
      botId: personal.id,
      targetHostId: null,
      projectPath: '',
      workspace: true,
      title: 'Client Proposal',
      prompt: 'Write the client proposal.',
      source: { kind: 'main', sessionId: main.sessionId },
    })

    const reassigned = await manager.reassign({
      requestId: initial.id,
      target: { kind: 'bot', botId: specialist.id },
    })
    const handoffId = reassigned.handoff!.id
    const replacementReq = (await manager.list()).requests.find(
      (r) => r.source.kind === 'handoff' && r.source.handoffId === handoffId,
    )!

    const artId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2AA'
    artifactMetaMap.set(artId, {
      title: 'Final Proposal',
      version: 1,
      artifactType: 'document',
      projectPath: projectDir,
    })
    await manager.recordWorkArtifact(replacementReq.sessionId!, {
      artifactId: artId,
      title: 'Final Proposal',
      action: 'create',
      version: 1,
    })
    await manager.onLocalSessionUpdate({
      sessionId: replacementReq.sessionId!,
      status: 'ready',
      permissionCount: 0,
      lastTurnEndedAt: Date.now(),
    })

    await manager.dispose()
    await startManager()

    const list = await manager.list()
    const reloadedOldReq = list.requests.find((r) => r.id === initial.id)
    expect(reloadedOldReq?.reassignedTo).toMatchObject({
      kind: 'bot',
      botId: specialist.id,
      handoffId,
    })
    const reloadedSpec = list.bots.find((b) => b.id === specialist.id)
    const reloadedHandoff = reloadedSpec?.handoffs?.find((h) => h.id === handoffId)
    expect(reloadedHandoff?.reassignedFrom).toMatchObject({
      kind: 'self',
      botId: personal.id,
      requestId: initial.id,
    })
    expect(reloadedHandoff?.deliverables).toEqual([
      {
        kind: 'artifact',
        artifactId: artId,
        version: 1,
        title: 'Final Proposal',
        artifactType: 'document',
        hostId: null,
        projectPath: projectDir,
      },
    ])
  })
})
