// Regression tests for CodeBuddy permission mode ranking (#11802, #11439) and unranked
// full-access routine permission auto-approval.

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isFullAccessMode } from '@shared/agents'
import {
  botModeAllowedByCeiling,
  isRankedHarness,
  normalizeModeAlias,
  resolveStepEffectivePermission,
  resolveWorkflowStepPermission,
  type TaskPermissionPolicy,
} from '@shared/permission-modes'
import { askingModeForScope } from '@shared/routines'
import type { AgentId, ConfigOption, ToolEntry, ToolKind } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { PermissionRequest, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import { ProjectHooksAnswers } from '../project-hooks'
import { ProjectMcpAnswers } from '../project-mcp'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { SessionManager } from '../sessions'
import { parseWorkflow } from '../workflow/format'
import { buildRemoteCreateParams } from '../workflow/remote'
import type { SessionEvents } from './deps'
import { lowerRemoteStepMode, lowerStepMode } from './lower-step-mode'
import { projectHooksFile, projectMcpFile, returnedFile, sessionsFile } from '../storage'

const FULL_CODEBUDDY_MODES = [
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'dontAsk',
  'bypassPermissions',
  'fullAccess',
] as const

const LEGACY_CODEBUDDY_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const

let dir: string
let repo: string
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-codebuddy-perm-'))
  repo = path.join(dir, 'repo')
  await mkdir(repo)
})

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    manager.shutdown()
    await manager.flush()
  }
  await rm(dir, { recursive: true, force: true })
})

async function setup(modesByAgent: Partial<Record<string, readonly string[]>>) {
  const configs = new Map<string, ConfigOption[]>()
  const targets = new Map<string, SessionTarget>()
  let seq = 0

  const makeConnection = (agentId: AgentId) => {
    const offered = modesByAgent[agentId] ?? FULL_CODEBUDDY_MODES
    return {
      isClosed: false,
      closed: new Promise<void>(() => {}),
      register: (id: string, target: SessionTarget) => targets.set(id, target),
      unregister: () => {},
      newSession: async () => {
        const sessionId = `acp-${++seq}`
        const config: ConfigOption[] = []
        if (offered.length) {
          config.push({
            id: 'mode',
            name: 'Permission Mode',
            category: 'mode',
            type: 'select',
            value: offered[0]!,
            choices: offered.map((value) => ({ value, name: value })),
          })
        }
        configs.set(sessionId, config)
        return { sessionId, config, commands: [] }
      },
      setConfigOption: async (id: string, optionId: string, value: string | boolean) => {
        const current = configs.get(id)!
        const opt = current.find((option) => option.id === optionId)
        if (
          opt?.type === 'select' &&
          typeof value === 'string' &&
          !opt.choices?.some((choice) => choice.value === value)
        ) {
          throw new Error(`Unsupported mode: ${value}`)
        }
        const next = current.map((option) =>
          option.id === optionId ? ({ ...option, value } as ConfigOption) : option,
        )
        configs.set(id, next)
        return next
      },
      prompt: async () => ({ stopReason: 'end_turn' as const }),
      cancel: async () => {},
      closeSession: async () => {},
    }
  }

  const runtimes = new Map<AgentId, ReturnType<typeof makeConnection>>()
  const runtimeOf = (agentId: AgentId) => {
    let conn = runtimes.get(agentId)
    if (!conn) {
      conn = makeConnection(agentId)
      runtimes.set(agentId, conn)
    }
    return {
      init: {
        capabilities: {
          loadSession: true,
          prompt: { image: false, audio: false, embeddedContext: false },
        },
      },
      connection: conn,
    }
  }

  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      has: () => true,
      isDisabled: () => false,
      assertEnabled: () => {},
      runningConfig: () => null,
      sessionsChanged: () => {},
      restoreConfig: (_agentId: string, config: unknown[]) => config,
      status: (agentId: AgentId) => ({
        capabilities: runtimeOf(agentId).init.capabilities,
        limits: [],
      }),
      whileOpening: (_agentId: string, start: Promise<unknown>) => start,
      runtime: (agentId: AgentId) => runtimeOf(agentId),
      ensureReady: async (agentId: AgentId) => runtimeOf(agentId),
      name: (agentId: AgentId) => (agentId === 'codebuddy' ? 'Codebuddy Code' : agentId),
      signedIn: () => {},
      sessionActivityChanged: () => {},
      offersFullAccess: () => true,
    } as unknown as AgentManager,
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
    git: () => null,
    events: new Proxy({} as SessionEvents, { get: () => () => {} }),
    settings: () => ({ startModes: {} }) as never,
    projectHooks: new ProjectHooksAnswers(projectHooksFile(dir, () => {})),
    projectMcp: new ProjectMcpAnswers(projectMcpFile(dir, () => {})),
  })
  managers.push(sessions)
  await sessions.load()
  return { sessions, targets }
}

function makeToolRequest(
  id: string,
  toolKind: ToolKind,
  locations: string[] = [],
  extra: Partial<PermissionRequest> = {},
): PermissionRequest {
  const entry: ToolEntry = {
    kind: 'tool',
    id,
    title: id,
    toolKind,
    status: 'pending',
    content: [],
    locations: locations.map((filePath) => ({ path: filePath })),
    permission: null,
    permissionResult: null,
  }
  return {
    toolCallId: `call-${id}`,
    toolEntryId: id,
    options: [
      { id: 'allow-once', name: 'Allow', kind: 'allow_once' },
      { id: 'reject', name: 'Deny', kind: 'reject_once' },
    ],
    output: { patches: [{ op: 'entry.add', entry }], effects: [] },
    ...extra,
  }
}

async function askWithTimeout(target: SessionTarget, request: PermissionRequest): Promise<boolean> {
  const abort = new AbortController()
  const answer = target.requestPermission(request, abort.signal)
  const resolved = await Promise.race([
    answer.then((res) => res !== 'cancelled'),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 60)),
  ])
  if (!resolved) {
    abort.abort()
    await answer.catch(() => {})
  }
  return resolved
}

async function currentMode(sessions: SessionManager, sessionId: string): Promise<string | null> {
  const snap = await sessions.open(sessionId)
  const opt = snap.session.config.find((option) => option.category === 'mode')
  return typeof opt?.value === 'string' ? opt.value : null
}

function startStep(
  sessions: SessionManager,
  agentId: AgentId,
  permission: TaskPermissionPolicy | null,
) {
  return sessions.createStep({
    agentId,
    projectPath: repo,
    worktree: null,
    prepare: false,
    options: {},
    permission,
    prompt: 'Check the file',
    title: 'Check',
    task: { taskId: 'task-1', stepId: 'check', roundId: 'round-2', stepName: 'Check' },
  })
}

describe('CodeBuddy permission ranking and modes (#11802, #11439)', () => {
  it('starts a resumed ask step in default mode with a legacy task choice', async () => {
    const { sessions } = await setup({ codebuddy: LEGACY_CODEBUDDY_MODES })
    const permission = resolveStepEffectivePermission(
      { source: 'explicit', level: null, agentId: 'codebuddy', mode: 'acceptEdits' },
      null,
      null,
      { level: 'ask' },
    )
    const step = await startStep(sessions, 'codebuddy', permission)
    expect(await currentMode(sessions, step.id)).toBe('default')
  })

  it('lowers a wider step through the session mode picker without remembering it', async () => {
    const { sessions } = await setup({ codebuddy: LEGACY_CODEBUDDY_MODES })
    const step = await startStep(sessions, 'codebuddy', {
      source: 'explicit',
      level: 'full-access',
    })
    expect(await currentMode(sessions, step.id)).toBe('bypassPermissions')
    const change = vi.spyOn(sessions, 'setConfigOption')
    await lowerStepMode(sessions, step.id, 'ask')
    expect(change).toHaveBeenCalledWith(step.id, 'mode', 'default', { remember: false })
    expect(await currentMode(sessions, step.id)).toBe('default')
    expect(sessions.toolRecord(step.id)?.permissionPolicy?.level).toBe('ask')
    await sessions.setConfigOption(step.id, 'mode', 'acceptEdits', { remember: false })
    expect(await currentMode(sessions, step.id)).toBe('acceptEdits')
  })

  it('leaves a step at or below the new task level alone', async () => {
    const { sessions } = await setup({ codebuddy: LEGACY_CODEBUDDY_MODES })
    const step = await startStep(sessions, 'codebuddy', { source: 'explicit', level: 'ask' })
    const change = vi.spyOn(sessions, 'setConfigOption')
    await lowerStepMode(sessions, step.id, 'ask')
    await lowerStepMode(sessions, step.id, 'auto')
    expect(change).not.toHaveBeenCalled()
    expect(await currentMode(sessions, step.id)).toBe('default')
  })

  it.each([
    ['opencode', ['build', 'plan'], 'build'],
    ['kimi', ['default', 'yolo', 'auto'], 'default'],
    ['gemini', [], null],
  ] as const)(
    'keeps the native mode of a %s step started from Claude auto',
    async (agentId, modes, expected) => {
      const { sessions } = await setup({ [agentId]: modes })
      const step = await startStep(sessions, agentId, {
        source: 'explicit',
        agentId: 'claude-code',
        mode: 'auto',
        level: 'auto',
      })
      expect(await currentMode(sessions, step.id)).toBe(expected)
      const change = vi.spyOn(sessions, 'setConfigOption')
      await lowerStepMode(sessions, step.id, 'ask')
      expect(change).not.toHaveBeenCalled()
      expect(await currentMode(sessions, step.id)).toBe(expected)
    },
  )

  it('only lowers the originating remote step and confirms its saved mode', async () => {
    const { sessions } = await setup({ codebuddy: LEGACY_CODEBUDDY_MODES })
    const { id } = await sessions.create({
      projectPath: repo,
      agentId: 'codebuddy',
      options: { mode: 'bypassPermissions' },
      permissionMode: 'full-access',
      remoteStartedBy: { hostId: 'there', hostName: 'There', sessionId: 'origin' },
      prompt: [{ type: 'text', text: 'Check' }],
    })
    const change = {
      sessionId: id,
      starterId: 'origin',
      agentId: 'codebuddy',
      level: 'ask',
    } as const
    expect(await currentMode(sessions, id)).toBe('bypassPermissions')
    await lowerRemoteStepMode(sessions, { ...change, starterId: 'other' })
    expect(await currentMode(sessions, id)).toBe('bypassPermissions')
    expect(await lowerRemoteStepMode(sessions, change)).toEqual({ mode: 'default' })
    expect(await currentMode(sessions, id)).toBe('default')
    expect(sessions.toolRecord(id)?.permissionPolicy?.level).toBe('ask')
    await lowerRemoteStepMode(sessions, { ...change, level: 'accept-edits' })
    expect(await currentMode(sessions, id)).toBe('default')
  })

  it('keeps a lower choice that reached the config queue before the remote change', async () => {
    const { sessions } = await setup({ codebuddy: FULL_CODEBUDDY_MODES })
    const { id } = await sessions.create({
      projectPath: repo,
      agentId: 'codebuddy',
      options: { mode: 'bypassPermissions' },
      permissionMode: 'full-access',
      remoteStartedBy: { hostId: 'there', sessionId: 'origin' },
      prompt: [{ type: 'text', text: 'Check' }],
    })
    const apply = sessions.setConfigOption.bind(sessions)
    vi.spyOn(sessions, 'setConfigOption').mockImplementationOnce(async (...args) => {
      await apply(id, 'mode', 'default', { remember: false })
      await apply(...args)
    })
    const result = await lowerRemoteStepMode(sessions, {
      sessionId: id,
      starterId: 'origin',
      agentId: 'codebuddy',
      level: 'auto',
    })
    expect(result.mode).toBe('default')
    expect(await currentMode(sessions, id)).toBe('default')
  })

  it('starts a remote step with the saved asking mode on a legacy CodeBuddy', async () => {
    const { sessions } = await setup({ codebuddy: LEGACY_CODEBUDDY_MODES })
    const step = parseWorkflow(`format: 2
name: Check
steps:
  - id: check
    name: Check
    prompt: Check the file
    next: done
    options:
      permission: accept-edits
`).workflow!.steps[0]!
    const params = buildRemoteCreateParams({
      step,
      pick: { agentId: 'codebuddy', model: null, effort: null },
      projectPath: repo,
      permission: resolveStepEffectivePermission(
        { source: 'explicit', level: null, agentId: 'codebuddy', mode: 'default' },
        null,
        null,
        { level: 'accept-edits' },
      ),
      catalog: null,
      promptText: step.prompt,
      title: step.name,
      selfHostId: 'local',
      coordinatorName: 'Local',
      originSessionId: 'origin',
    })
    const received = await sessions.create(params)
    expect(await currentMode(sessions, received.id)).toBe('default')
    const olderSender = await sessions.create({ ...params, options: {}, permissionMode: 'ask' })
    expect(await currentMode(sessions, olderSender.id)).toBe('default')
  })

  it('ranks CodeBuddy modes, recognizes fullAccess, and maps scope asking mode', () => {
    expect(isRankedHarness('codebuddy')).toBe(true)
    expect(isFullAccessMode('fullAccess')).toBe(true)
    expect(normalizeModeAlias('codebuddy', 'auto')).toBe('auto')
    expect(normalizeModeAlias('codebuddy', 'accept-edits')).toBe('acceptEdits')
    expect(normalizeModeAlias('codebuddy', 'full-access')).toBe('bypassPermissions')
    expect(askingModeForScope('codebuddy', 'read')).toBe('default')
    expect(askingModeForScope('codebuddy', 'edit')).toBe('default')
    expect(askingModeForScope('codebuddy', 'commands')).toBe('default')
    expect(botModeAllowedByCeiling('codebuddy', 'acceptEdits', 'write')).toBe(true)
    expect(botModeAllowedByCeiling('codebuddy', 'auto', 'write')).toBe(false)
    expect(botModeAllowedByCeiling('codebuddy', 'bypassPermissions', 'commands')).toBe(false)
    expect(botModeAllowedByCeiling('codebuddy', 'fullAccess', 'commands')).toBe(false)
    expect(
      resolveWorkflowStepPermission({
        policy: { source: 'explicit', level: 'auto' },
        targetAgentId: 'codebuddy',
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'auto' }, fullAccess: false })
  })

  it('starts CodeBuddy routines in bypassPermissions for full-access, auto for auto, and default when blank', async () => {
    const { sessions, targets } = await setup({ codebuddy: FULL_CODEBUDDY_MODES })

    const fullRun = await sessions.createRun({
      agentId: 'codebuddy',
      projectPath: repo,
      options: {},
      prompt: 'Run with full access',
      routine: { routineId: 'r-cb-1', runId: 'run-1', trigger: 'manual', scheduledFor: null },
      scope: { level: 'commands', web: false },
      mode: askingModeForScope('codebuddy', 'commands'),
      permissionMode: 'full-access',
    })
    expect(await currentMode(sessions, fullRun.id)).toBe('bypassPermissions')
    const fullTarget = targets.get((await sessions.open(fullRun.id)).session.acpSessionId!)!
    expect(await askWithTimeout(fullTarget, makeToolRequest('cb-bash', 'execute'))).toBe(true)
    expect(await askWithTimeout(fullTarget, makeToolRequest('cb-other', 'other'))).toBe(true)
    expect(
      await askWithTimeout(
        fullTarget,
        makeToolRequest('cb-question', 'other', [], {
          questions: [
            {
              header: 'Confirm',
              question: 'Continue?',
              options: [],
              multiSelect: false,
              allowsText: true,
              secret: false,
            },
          ],
        }),
      ),
    ).toBe(false)

    const autoRun = await sessions.createRun({
      agentId: 'codebuddy',
      projectPath: repo,
      options: {},
      prompt: 'Run in auto mode',
      routine: { routineId: 'r-cb-2', runId: 'run-2', trigger: 'manual', scheduledFor: null },
      scope: { level: 'commands', web: false },
      mode: askingModeForScope('codebuddy', 'commands'),
      permissionMode: 'auto',
    })
    expect(await currentMode(sessions, autoRun.id)).toBe('auto')

    const scopedRun = await sessions.createRun({
      agentId: 'codebuddy',
      projectPath: repo,
      options: {},
      prompt: 'Run in default scope',
      routine: { routineId: 'r-cb-3', runId: 'run-3', trigger: 'manual', scheduledFor: null },
      scope: { level: 'commands', web: false },
      mode: askingModeForScope('codebuddy', 'commands'),
      permissionMode: null,
    })
    expect(await currentMode(sessions, scopedRun.id)).toBe('default')
    const scopedTarget = targets.get((await sessions.open(scopedRun.id)).session.acpSessionId!)!
    expect(await askWithTimeout(scopedTarget, makeToolRequest('cb-scoped-cmd', 'execute'))).toBe(
      true,
    )
    expect(await askWithTimeout(scopedTarget, makeToolRequest('cb-scoped-other', 'other'))).toBe(
      false,
    )
  })

  it('honors auto when assigning a CodeBuddy sub-session and clamps to parent ceiling', async () => {
    const { sessions } = await setup({
      'claude-code': ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'],
      codebuddy: FULL_CODEBUDDY_MODES,
    })

    const parent = await sessions.create({
      agentId: 'claude-code',
      projectPath: repo,
      options: { mode: 'auto' },
    })
    expect(await currentMode(sessions, parent.id)).toBe('auto')

    const childAuto = await sessions.create({
      agentId: 'codebuddy',
      projectPath: repo,
      startedBy: parent.id,
      options: { mode: 'auto' },
    })
    expect(await currentMode(sessions, childAuto.id)).toBe('auto')

    const narrowParent = await sessions.create({
      agentId: 'claude-code',
      projectPath: repo,
      options: { mode: 'acceptEdits' },
    })
    const clampedChild = await sessions.create({
      agentId: 'codebuddy',
      projectPath: repo,
      startedBy: narrowParent.id,
      options: { mode: 'auto' },
    })
    expect(await currentMode(sessions, clampedChild.id)).toBe('acceptEdits')
  })

  it('keeps Bot permission ceiling below requested CodeBuddy mode', async () => {
    const { sessions } = await setup({ codebuddy: FULL_CODEBUDDY_MODES })

    const writeCapped = await sessions.create({
      agentId: 'codebuddy',
      projectPath: repo,
      bot: { botId: 'bot-1', role: 'work', sourceKind: 'main' },
      scope: { level: 'edit', web: false },
      permissionMode: 'accept-edits',
      options: { mode: 'auto' },
    })
    expect(await currentMode(sessions, writeCapped.id)).toBe('acceptEdits')

    const readCapped = await sessions.create({
      agentId: 'codebuddy',
      projectPath: repo,
      bot: { botId: 'bot-1', role: 'work', sourceKind: 'main' },
      scope: { level: 'read', web: false },
      permissionMode: 'ask',
      options: { mode: 'bypassPermissions' },
    })
    expect(await currentMode(sessions, readCapped.id)).toBe('default')

    const scopedBot = await sessions.create({
      agentId: 'codebuddy',
      projectPath: repo,
      bot: { botId: 'bot-1', role: 'work', sourceKind: 'channel' },
      scope: { level: 'edit', web: false },
      options: { mode: 'auto' },
    })
    expect(await currentMode(sessions, scopedBot.id)).toBe('default')
  })

  it('falls back to a narrower offered mode when an older CodeBuddy omits auto', async () => {
    const { sessions } = await setup({
      'claude-code': ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'],
      codebuddy: LEGACY_CODEBUDDY_MODES,
    })

    const routineRun = await sessions.createRun({
      agentId: 'codebuddy',
      projectPath: repo,
      options: {},
      prompt: 'Auto on legacy CodeBuddy',
      routine: {
        routineId: 'r-legacy',
        runId: 'run-legacy',
        trigger: 'manual',
        scheduledFor: null,
      },
      scope: { level: 'commands', web: false },
      mode: askingModeForScope('codebuddy', 'commands'),
      permissionMode: 'auto',
    })
    expect(await currentMode(sessions, routineRun.id)).toBe('acceptEdits')

    const parent = await sessions.create({
      agentId: 'claude-code',
      projectPath: repo,
      options: { mode: 'auto' },
    })
    const child = await sessions.create({
      agentId: 'codebuddy',
      projectPath: repo,
      startedBy: parent.id,
      options: { mode: 'auto' },
    })
    expect(await currentMode(sessions, child.id)).toBe('acceptEdits')
  })

  it.each(['auto', 'accept-edits'] as const)(
    'applies %s to an unranked routine',
    async (permissionMode) => {
      const { sessions, targets } = await setup({ gemini: ['default', 'autoEdit', 'yolo'] })
      const run = await sessions.createRun({
        agentId: 'gemini',
        projectPath: repo,
        options: {},
        prompt: 'Update the project',
        routine: { routineId: 'edit', runId: 'run-edit', trigger: 'manual', scheduledFor: null },
        scope: { level: 'commands', web: false },
        mode: null,
        permissionMode,
      })
      const target = targets.get((await sessions.open(run.id)).session.acpSessionId!)!
      const files = [path.join(repo, 'a.ts')]
      expect(await askWithTimeout(target, makeToolRequest('edit', 'edit', files))).toBe(true)
      const entry = (await sessions.snapshot(run.id))?.entries.find((item) => item.id === 'edit')
      expect(entry?.kind === 'tool' && entry.permissionResult).toMatchObject({ by: 'routine' })
      expect(
        await askWithTimeout(target, makeToolRequest('ask', 'edit', files, { mustAsk: true })),
      ).toBe(false)
      expect(
        await askWithTimeout(target, makeToolRequest('risk', 'edit', files, { risk: 'risky' })),
      ).toBe(false)
      if (permissionMode === 'accept-edits') {
        expect(await askWithTimeout(target, makeToolRequest('cmd', 'execute'))).toBe(false)
      }
    },
  )

  it('auto-approves plain tools for unranked harnesses in full-access routines while still prompting on questions and after mode switch', async () => {
    const { sessions, targets } = await setup({
      gemini: ['default', 'read-only', 'autoEdit', 'yolo'],
    })

    const run = await sessions.createRun({
      agentId: 'gemini',
      projectPath: repo,
      options: {},
      prompt: 'Unranked full access routine',
      routine: { routineId: 'r-unranked', runId: 'run-u1', trigger: 'manual', scheduledFor: null },
      scope: { level: 'commands', web: false },
      mode: null,
      permissionMode: 'full-access',
    })
    expect(await currentMode(sessions, run.id)).toBe('default')
    const target = targets.get((await sessions.open(run.id)).session.acpSessionId!)!

    expect(await askWithTimeout(target, makeToolRequest('u-bash', 'execute'))).toBe(true)
    expect(await askWithTimeout(target, makeToolRequest('u-other', 'other'))).toBe(true)
    expect(
      await askWithTimeout(target, makeToolRequest('u-must', 'execute', [], { mustAsk: true })),
    ).toBe(true)
    expect(
      await askWithTimeout(
        target,
        makeToolRequest('u-delete', 'execute', [], { risk: 'destructive' }),
      ),
    ).toBe(false)
    const snap = await sessions.snapshot(run.id)
    const bashEntry = snap?.entries.find((e) => e.id === 'u-bash')
    expect(bashEntry?.kind === 'tool' ? bashEntry.permissionResult : null).toEqual({
      optionId: 'allow-once',
      kind: 'allow_once',
      by: 'routine',
    })

    expect(
      await askWithTimeout(
        target,
        makeToolRequest('u-plugin', 'execute', [], { askedByPlugin: true }),
      ),
    ).toBe(false)

    // User questions never auto-approve.
    expect(
      await askWithTimeout(
        target,
        makeToolRequest('u-question', 'other', [], {
          questions: [
            {
              header: 'Confirm',
              question: 'Proceed?',
              options: [],
              multiSelect: false,
              allowsText: true,
              secret: false,
            },
          ],
        }),
      ),
    ).toBe(false)

    // After the user explicitly picks a non-full mode, the start policy no longer auto-approves.
    await sessions.setConfigOption(run.id, 'mode', 'default')
    expect(await askWithTimeout(target, makeToolRequest('u-after-pick', 'execute'))).toBe(false)
  })
})
