// Host-side isolated team task executor (Phase 1 verification boundary).
//
// Coordinates:
// - Platform / adapter / sandbox compatibility checks (explicit `manual_only` refusal on
//   unsupported combinations; never degrades to a normal personal session).
// - "Will Load" manifest preview (repo instructions from verified commit, approved plain-text
//   team skills/prompts, intersected permissions, model destination, zero personal assets).
// - Clean standalone Git repository checkout on `team/<task>/attempt-<attempt>`.
// - Host-side Unix-socket allowlisting egress bridge (holding member's local intranet API key
//   strictly outside the sandbox).
// - Linux kernel namespace sandbox process (`unshare` + `pivot_root` or `bwrap`) driving a
//   per-run Pi RPC process with Kettu's team-only permission gate extension.
// - Per-tool one-time confirmation, emergency stop, and immediate revocation.

import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import {
  evaluateTeamExecutionSupport,
  excludedPersonalState,
  intersectTeamPermissions,
  TEAM_ISOLATION_MANIFEST_VERSION,
  teamAttemptBranchName,
  validateTeamModelDestination,
  type TeamAuditAction,
  type TeamAuditEvent,
  type TeamCheckSupportParams,
  type TeamExecutionManifest,
  type TeamExecutionSupport,
  type TeamIsolatedRunSnapshot,
  type TeamIsolatedRunStatus,
  type TeamPreviewManifestParams,
  type TeamRevokeTarget,
  type TeamStartRunParams,
  type TeamToolConfirmationDecision,
  type TeamToolConfirmationRequest,
  type TeamWorktreeInspection,
} from '@shared/team-isolation'
import { HostError, invalidParams, notFound } from '../errors'
import {
  PERMISSION_ENFORCED_VARIABLE,
  PERMISSION_GATE_VARIABLE,
  PERMISSION_NONCE_VARIABLE,
  PERMISSION_TITLE,
  PROJECT_TRUST_VARIABLE,
  PROVIDERS_VARIABLE,
} from '../pi/extension'
import { PiRpc } from '../pi/rpc'
import type { PiEvent, PiUiRequest } from '../pi/protocol'
import {
  createIsolatedTeamWorktree,
  inspectIsolatedWorktree,
  stageApprovedTeamSkills,
  validateApprovedTeamPrompts,
  validateApprovedTeamSkills,
  verifySourceRepository,
} from './clean-worktree'
import { BRIDGE_TOKEN_HEADER, startTeamEgressBridge, type TeamEgressBridge } from './egress-bridge'
import { buildSanitizedTeamEnv, SANDBOX_RUNTIME_DIR, SANDBOX_SKILLS_DIR } from './env-sanitizer'
import {
  EGRESS_PORT_PLACEHOLDER,
  probeLinuxSandbox,
  spawnInLinuxSandbox,
  type LinuxSandboxProbeResult,
  type LinuxSandboxProcess,
} from './linux-sandbox'
import { TeamPermissionGate } from './permission-gate'
import { TEAM_PI_EXTENSION_FILENAME, writeTeamPiExtension } from './team-pi-extension'

const PI_RPC_HANDSHAKE_TIMEOUT_MS = 15_000
const PI_RPC_PROMPT_TIMEOUT_MS = 120_000

export interface TeamAdapterLaunchOverride {
  /** Executable inside the pivoted sandbox (e.g. `/usr/local/bin/node`). */
  command: string
  /** Arguments passed to `command` inside the sandbox. */
  args: readonly string[]
  /** Optional host files copied read-only into `/sandbox-runtime/` before launch. */
  stageRuntimeFiles?: readonly { filename: string; content: string }[]
}

export interface TeamIsolationExecutorDeps {
  platform: Platform
  /** Isolated root directory on host for team run staging and worktrees (separate from personal data). */
  isolationRoot: string
  /** Optional host home path for asserting zero leakage into sandbox env. */
  hostHomeDir?: string
  /** Additional host paths (e.g. personal memory dir) that must never leak into sandbox env. */
  forbiddenHostPaths?: readonly string[]
  /** Resolves the local `pi` binary path on Linux; returns null when not installed. */
  resolvePiBinary?: () => Promise<string | null>
  /** Optional sandbox prober override for cross-platform unit tests. */
  probeSandbox?: () => Promise<LinuxSandboxProbeResult>
  /**
   * Optional adapter command override inside the SAME real Linux sandbox (used by integration
   * tests to run a deterministic Pi-RPC stub inside real Linux namespaces).
   */
  adapterOverride?: TeamAdapterLaunchOverride
  now?: () => number
  onRunChanged?: (snapshot: TeamIsolatedRunSnapshot) => void
  onConfirmationAsked?: (request: TeamToolConfirmationRequest) => void
  onConfirmationSettled?: (
    runId: string,
    requestId: string,
    outcome: 'allowed' | 'rejected' | 'timeout' | 'cancelled',
  ) => void
}

interface LiveTeamRun {
  runId: string
  status: TeamIsolatedRunStatus
  manifest: TeamExecutionManifest
  createdAt: number
  updatedAt: number
  endedAt: number | null
  runDir: string
  workspacePath: string
  skillsPath: string
  egressDir: string | null
  bridge: TeamEgressBridge | null
  sandbox: LinuxSandboxProcess | null
  rpc: PiRpc | null
  gate: TeamPermissionGate
  audit: TeamAuditEvent[]
  stopReason: string | null
  revocationReason: string | null
  error: string | null
  stderrTail: string
  worktreePreserved: boolean
  stoppingPromise: Promise<TeamIsolatedRunSnapshot> | null
}

function piApiKindForProtocol(
  protocol: string,
): 'anthropic-messages' | 'openai-completions' | 'openai-responses' {
  if (protocol === 'anthropic') return 'anthropic-messages'
  if (protocol === 'responses') return 'openai-responses'
  return 'openai-completions'
}

export class TeamIsolationExecutor {
  private readonly runs = new Map<string, LiveTeamRun>()
  private readonly revokedScopes = new Set<string>()
  private readonly now: () => number

  constructor(private readonly deps: TeamIsolationExecutorDeps) {
    this.now = deps.now ?? Date.now
  }

  private async getProbe(): Promise<LinuxSandboxProbeResult> {
    if (this.deps.probeSandbox) return this.deps.probeSandbox()
    return probeLinuxSandbox({ platform: this.deps.platform })
  }

  /** Evaluates compatibility for a (platform, adapter, policy, model destination) combination. */
  async checkSupport(params: TeamCheckSupportParams): Promise<TeamExecutionSupport> {
    const probe = await this.getProbe()
    const effectivePermissions =
      params.teamPolicy !== undefined || params.projectRole !== undefined
        ? intersectTeamPermissions({
            now: this.now(),
            teamPolicy: params.teamPolicy,
            projectRole: params.projectRole ?? 'member',
            projectMaxLevel: params.projectMaxLevel,
            localBindingMaxLevel: params.localBindingMaxLevel,
            userChoice: params.userChoice ?? 'read',
            adapterMaxLevel: probe.available && params.harnessId === 'pi' ? 'commands' : 'none',
          })
        : null

    return evaluateTeamExecutionSupport({
      platform: this.deps.platform,
      harnessId: params.harnessId,
      sandboxBackend: probe.backend,
      sandboxReason: probe.reason,
      teamPolicy: params.teamPolicy,
      modelDestination: params.modelDestination,
      effectivePermissions,
    })
  }

  /**
   * Builds the complete "Will Load" manifest using only read-only repository metadata checks.
   * Never mutates the source repository, never starts a process, and never loads personal items.
   */
  async previewManifest(params: TeamPreviewManifestParams): Promise<TeamExecutionManifest> {
    const probe = await this.getProbe()
    const verifiedRepo = await verifySourceRepository({
      sourceRepoPath: params.sourceRepoPath,
      baseCommit: params.baseCommit,
      expectedRemoteUrl: params.expectedRemoteUrl,
    })

    const skills = validateApprovedTeamSkills(params.skills)
    const prompts = validateApprovedTeamPrompts(params.prompts)

    const adapterMaxLevel =
      this.deps.platform === 'linux' && params.harnessId === 'pi' && probe.available
        ? 'commands'
        : 'none'

    const permissions = intersectTeamPermissions({
      now: this.now(),
      teamPolicy: params.teamPolicy,
      projectRole: params.projectRole,
      projectMaxLevel: params.projectMaxLevel,
      localBindingMaxLevel: params.localBindingMaxLevel,
      userChoice: params.userChoice,
      adapterMaxLevel,
    })

    const modelChecked = validateTeamModelDestination(params.modelDestination, params.teamPolicy)
    const compatibility = evaluateTeamExecutionSupport({
      platform: this.deps.platform,
      harnessId: params.harnessId,
      sandboxBackend: probe.backend,
      sandboxReason: probe.reason,
      teamPolicy: params.teamPolicy,
      modelDestination: params.modelDestination,
      effectivePermissions: permissions,
    })

    return {
      schemaVersion: TEAM_ISOLATION_MANIFEST_VERSION,
      scope: { ...params.scope },
      compatibility,
      repository: {
        boundRepoId: params.boundRepoId,
        expectedRemoteUrl: verifiedRepo.remoteUrl,
        branch: teamAttemptBranchName(params.scope.taskId, params.scope.attempt),
        baseCommit: verifiedRepo.resolvedCommit,
        worktreeMode: 'isolated_clone',
        workspaceReadOnly: permissions.workspaceAccess !== 'isolated_worktree_rw',
        repoInstructions: verifiedRepo.repoInstructions,
      },
      skills,
      prompts,
      mcpServers: [],
      modelDestination: modelChecked.ok ? modelChecked.view : null,
      permissions,
      excludedPersonal: excludedPersonalState(),
      visibility: {
        fullTranscriptVisibility: 'local_only',
        publishedSummaryVisibility: 'project_members',
      },
    }
  }

  /**
   * Starts an isolated team execution driven by a local mock or verified task request.
   * Refuses unsupported platforms/adapters, revoked scopes, or policy violations (fail closed).
   */
  async startRun(params: TeamStartRunParams): Promise<TeamIsolatedRunSnapshot> {
    if (this.isScopeRevoked(params.scope)) {
      throw new HostError('forbidden', 'Team, project, or task scope has been revoked.')
    }

    const manifest = await this.previewManifest({
      ...params,
      modelDestination: params.modelDestination
        ? {
            providerName: params.modelDestination.providerName,
            protocol: params.modelDestination.protocol,
            baseUrl: params.modelDestination.baseUrl,
            modelId: params.modelDestination.modelId,
            authKind: params.modelDestination.authKind,
            credentialSource: params.modelDestination.credentialSource,
            headers: params.modelDestination.headers,
          }
        : null,
    })

    if (!manifest.compatibility.supported || !manifest.modelDestination) {
      throw new HostError(
        'unsupported',
        manifest.compatibility.reason ??
          'Automatic isolated team execution is not supported for this combination; handle manually.',
      )
    }

    const probe = await this.getProbe()
    if (!probe.available || probe.backend === 'none') {
      throw new HostError(
        'unsupported',
        probe.reason ?? 'Linux namespace isolation is unavailable on this host.',
      )
    }

    // Resolve adapter command before creating filesystem state.
    let adapterCommand: string
    let adapterArgs: string[]
    if (this.deps.adapterOverride) {
      adapterCommand = this.deps.adapterOverride.command
      adapterArgs = [...this.deps.adapterOverride.args]
    } else {
      const piBin = (await this.deps.resolvePiBinary?.()) ?? null
      if (!piBin) {
        throw new HostError(
          'unsupported',
          'Pi CLI binary is not installed under a read-only system path on this Linux host.',
        )
      }
      adapterCommand = piBin
      adapterArgs = [
        '--mode',
        'rpc',
        '--no-themes',
        '--no-extensions',
        '--no-skills',
        '--no-approve',
        '--no-session',
        '-e',
        `${SANDBOX_RUNTIME_DIR}/${TEAM_PI_EXTENSION_FILENAME}`,
      ]
      for (const skill of manifest.skills) {
        adapterArgs.push('--skill', `${SANDBOX_SKILLS_DIR}/${skill.id}`)
      }
    }

    const runId = randomUUID()
    const createdAt = this.now()
    const runDir = path.join(this.deps.isolationRoot, 'runs', runId)
    const workspacePath = path.join(runDir, 'workspace')
    const skillsPath = path.join(runDir, 'team-skills')
    const runtimeDir = path.join(runDir, 'runtime')
    const egressDir =
      manifest.permissions.networkAccess === 'allowlisted_api_only'
        ? path.join(runDir, 'egress')
        : null

    await mkdir(runDir, { recursive: true, mode: 0o700 })

    const verifiedRepo = await verifySourceRepository({
      sourceRepoPath: params.sourceRepoPath,
      baseCommit: params.baseCommit,
      expectedRemoteUrl: params.expectedRemoteUrl,
    })

    await createIsolatedTeamWorktree({
      sourceRepoRoot: verifiedRepo.canonicalRepoRoot,
      baseCommit: verifiedRepo.resolvedCommit,
      workspacePath,
      taskId: params.scope.taskId,
      attempt: params.scope.attempt,
    })

    await stageApprovedTeamSkills(skillsPath, params.skills)
    await writeTeamPiExtension(runtimeDir)
    if (this.deps.adapterOverride?.stageRuntimeFiles) {
      const { writeFile, chmod } = await import('node:fs/promises')
      for (const item of this.deps.adapterOverride.stageRuntimeFiles) {
        const dest = path.join(runtimeDir, item.filename)
        await writeFile(dest, item.content, { encoding: 'utf8', mode: 0o444 })
        await chmod(dest, 0o444)
      }
    }

    const permissionNonce = randomBytes(32).toString('hex')
    const bridgeToken = randomBytes(32).toString('hex')
    let bridge: TeamEgressBridge | null = null

    if (egressDir && params.modelDestination) {
      await mkdir(egressDir, { recursive: true, mode: 0o755 })
      bridge = await startTeamEgressBridge({
        socketPath: path.join(egressDir, 'api.sock'),
        targetBaseUrl: params.modelDestination.baseUrl,
        bridgeToken,
        authKind: params.modelDestination.authKind,
        localApiKey: params.modelDestination.localApiKey ?? null,
        customHeaders: params.modelDestination.headers,
      })
    }

    const bridgedBaseUrl = `http://127.0.0.1:${EGRESS_PORT_PLACEHOLDER}${manifest.modelDestination.basePath}`
    const piProviderPayload = {
      providerKey: 'yuyu_team_intranet',
      name: manifest.modelDestination.providerName,
      baseUrl: bridgedBaseUrl,
      apiKey: bridgeToken,
      api: piApiKindForProtocol(manifest.modelDestination.protocol),
      model: manifest.modelDestination.modelId,
      headers: {
        [BRIDGE_TOKEN_HEADER]: bridgeToken,
      },
      models: [
        {
          id: manifest.modelDestination.modelId,
          name: manifest.modelDestination.modelId,
          reasoning: false,
          input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
      ],
    }

    const sanitizedEnv = buildSanitizedTeamEnv({
      bootstrapEnv: {
        [PROVIDERS_VARIABLE]: JSON.stringify([piProviderPayload]),
        [PERMISSION_GATE_VARIABLE]: '1',
        [PERMISSION_ENFORCED_VARIABLE]: '1',
        [PERMISSION_NONCE_VARIABLE]: permissionNonce,
        [PROJECT_TRUST_VARIABLE]: 'no',
      },
    })

    const live: LiveTeamRun = {
      runId,
      status: 'preparing',
      manifest,
      createdAt,
      updatedAt: createdAt,
      endedAt: null,
      runDir,
      workspacePath,
      skillsPath,
      egressDir,
      bridge,
      sandbox: null,
      rpc: null,
      gate: null as unknown as TeamPermissionGate,
      audit: [],
      stopReason: null,
      revocationReason: null,
      error: null,
      stderrTail: '',
      worktreePreserved: true,
      stoppingPromise: null,
    }
    const gate = new TeamPermissionGate({
      runId,
      permissionNonce,
      permissions: manifest.permissions,
      hostWorkspacePath: workspacePath,
      hostSkillsPath: skillsPath,
      confirmWrites: params.confirmWrites ?? true,
      confirmationTimeoutMs: params.confirmationTimeoutMs,
      now: this.now,
      onConfirmationRequested: (request) => {
        if (live.status === 'running') {
          live.status = 'awaiting_confirmation'
          live.updatedAt = this.now()
          this.emitRunChanged(live)
        }
        this.deps.onConfirmationAsked?.(request)
      },
      onConfirmationSettled: (requestId, outcome) => {
        if (live.status === 'awaiting_confirmation' && gate.pendingRequests().length === 0) {
          live.status = 'running'
          live.updatedAt = this.now()
          this.emitRunChanged(live)
        }
        this.deps.onConfirmationSettled?.(runId, requestId, outcome)
      },
      onAudit: (entry) => {
        live.audit.push({ at: this.now(), ...entry })
        live.updatedAt = this.now()
      },
    })
    live.gate = gate
    this.runs.set(runId, live)

    try {
      const sandbox = await spawnInLinuxSandbox({
        probe,
        runDir,
        workspacePath,
        workspaceReadOnly: manifest.repository.workspaceReadOnly,
        skillsPath,
        runtimeDir,
        egressDir,
        command: adapterCommand,
        args: adapterArgs,
        env: sanitizedEnv,
        verifyEnvContext: {
          hostHomeDir: this.deps.hostHomeDir ?? os.homedir(),
          forbiddenPathSubstrings: this.deps.forbiddenHostPaths,
          forbiddenSecrets: params.modelDestination?.localApiKey
            ? [params.modelDestination.localApiKey]
            : [],
        },
        onStderr: (chunk) => {
          live.stderrTail = `${live.stderrTail}${chunk}`.slice(-4000)
        },
      })
      live.sandbox = sandbox

      const rpc = new PiRpc(sandbox.child.stdin!, sandbox.child.stdout!, {
        event: (event) => this.handlePiEvent(live, event),
        traffic: () => {},
        garbage: () => {},
      })
      live.rpc = rpc

      void sandbox.exited.then(async ({ code, signal }) => {
        await live.bridge?.close().catch(() => {})
        live.gate.close('Sandbox process exited.')
        if (
          live.status === 'running' ||
          live.status === 'awaiting_confirmation' ||
          live.status === 'preparing'
        ) {
          live.status = code === 0 ? 'completed' : 'failed'
          live.endedAt = this.now()
          live.updatedAt = live.endedAt
          if (code !== 0) {
            live.error =
              `Isolated adapter exited (${code ?? signal ?? 'unknown'}). ${live.stderrTail.trim()}`.trim()
            live.audit.push({ at: live.endedAt, action: 'run_failed' })
          } else {
            live.audit.push({ at: live.endedAt, action: 'run_completed' })
          }
          this.emitRunChanged(live)
        }
      })

      // Handshake with the isolated Pi-RPC process.
      await rpc.request({ type: 'get_state' }, PI_RPC_HANDSHAKE_TIMEOUT_MS)

      if (live.status === 'preparing') {
        live.status = 'running'
        live.updatedAt = this.now()
        live.audit.push({ at: live.updatedAt, action: 'run_started' })
        this.emitRunChanged(live)
      }

      if (params.initialPrompt && params.initialPrompt.trim() !== '') {
        void this.sendPrompt(runId, params.initialPrompt).catch(() => {})
      }

      return this.snapshotOf(live)
    } catch (error) {
      live.gate.close('Isolated run failed to start.')
      await live.bridge?.close().catch(() => {})
      await live.sandbox?.killTree().catch(() => {})
      live.status = 'failed'
      live.endedAt = this.now()
      live.updatedAt = live.endedAt
      live.error = [error instanceof Error ? error.message : String(error), live.stderrTail.trim()]
        .filter(Boolean)
        .join(' | stderr: ')
      live.audit.push({ at: live.endedAt, action: 'run_failed' })
      this.emitRunChanged(live)
      throw new Error(live.error, { cause: error })
    }
  }

  /** Sends a prompt turn to a live isolated run (refuses stopped/revoked runs). */
  async sendPrompt(runId: string, text: string): Promise<{ ok: true }> {
    const live = this.runs.get(runId)
    if (!live) throw notFound(`Unknown team isolated run: ${runId}`)
    if (
      live.status === 'revoked' ||
      live.status === 'stopped' ||
      live.status === 'stopping' ||
      live.status === 'failed' ||
      live.status === 'completed' ||
      !live.rpc
    ) {
      throw new HostError('forbidden', `Team isolated run "${runId}" is ${live.status}.`)
    }
    await live.rpc.request({ type: 'prompt', message: text }, PI_RPC_PROMPT_TIMEOUT_MS)
    return { ok: true }
  }

  /** Answers a pending per-tool one-time confirmation (`allow_once` or `reject_once`). */
  answerToolConfirmation(
    runId: string,
    requestId: string,
    decision: TeamToolConfirmationDecision,
  ): TeamIsolatedRunSnapshot {
    const live = this.runs.get(runId)
    if (!live) throw notFound(`Unknown team isolated run: ${runId}`)
    if (decision !== 'allow_once' && decision !== 'reject_once') {
      throw invalidParams('Team tool confirmation only accepts allow_once or reject_once.')
    }
    if (live.status === 'revoked' || live.status === 'stopped' || live.status === 'stopping') {
      throw new HostError('forbidden', `Cannot approve tools on ${live.status} run "${runId}".`)
    }
    const answered = live.gate.answer(requestId, decision)
    if (!answered) {
      throw notFound(`Pending tool confirmation "${requestId}" was not found or already settled.`)
    }
    return this.snapshotOf(live)
  }

  /**
   * Immediately terminates the sandbox PID namespace process tree, closes the egress bridge,
   * and rejects all pending tool confirmations while preserving un-delivered worktree files.
   */
  emergencyStop(runId: string, reason = 'user_emergency_stop'): Promise<TeamIsolatedRunSnapshot> {
    const live = this.runs.get(runId)
    if (!live) return Promise.reject(notFound(`Unknown team isolated run: ${runId}`))
    return this.terminateRun(live, 'stopped', reason, false)
  }

  /**
   * Immediately revokes a run (or every run matching a team/project/task scope):
   * records revocation so future starts/approvals are blocked, rejects all pending confirmations,
   * cuts the egress bridge, and atomically kills every process tree.
   */
  async revoke(
    target: TeamRevokeTarget,
    reason = 'access_revoked',
  ): Promise<{ revokedRunIds: string[]; verifiedDead: boolean }> {
    if ('teamId' in target) {
      this.revokedScopes.add(this.scopeKey(target.teamId, target.projectId, target.taskId))
    }
    const matching = [...this.runs.values()].filter((live) => {
      if ('runId' in target) return live.runId === target.runId
      if (live.manifest.scope.teamId !== target.teamId) return false
      if (target.projectId && live.manifest.scope.projectId !== target.projectId) return false
      if (target.taskId && live.manifest.scope.taskId !== target.taskId) return false
      return true
    })

    const revokedRunIds: string[] = []
    let allDead = true
    for (const live of matching) {
      revokedRunIds.push(live.runId)
      const killed = await this.terminateRunWithVerification(live, 'revoked', reason, true)
      if (!killed.verifiedDead) allDead = false
    }
    return { revokedRunIds, verifiedDead: allDead }
  }

  getRun(runId: string): TeamIsolatedRunSnapshot | null {
    const live = this.runs.get(runId)
    return live ? this.snapshotOf(live) : null
  }

  listRuns(): TeamIsolatedRunSnapshot[] {
    return [...this.runs.values()].map((live) => this.snapshotOf(live))
  }

  /** Inspects a preserved isolated worktree before explicit user cleanup. */
  async inspectWorktree(runId: string): Promise<TeamWorktreeInspection> {
    const live = this.runs.get(runId)
    if (!live) throw notFound(`Unknown team isolated run: ${runId}`)
    return inspectIsolatedWorktree({
      runId,
      workspacePath: live.workspacePath,
      branch: live.manifest.repository.branch,
      baseCommit: live.manifest.repository.baseCommit,
    })
  }

  /**
   * Explicitly deletes a stopped/completed run's isolated worktree ONLY after user confirmation.
   * Refuses while a run is still active or if `confirmed !== true`.
   */
  async cleanupWorktree(runId: string, confirmed: boolean): Promise<{ removed: boolean }> {
    if (!confirmed) {
      throw invalidParams('Explicit user confirmation is required to delete a team worktree.')
    }
    const live = this.runs.get(runId)
    if (!live) throw notFound(`Unknown team isolated run: ${runId}`)
    if (
      live.status === 'preparing' ||
      live.status === 'running' ||
      live.status === 'awaiting_confirmation' ||
      live.status === 'stopping'
    ) {
      throw new HostError('conflict', 'Stop the isolated run before cleaning up its worktree.')
    }
    await rm(live.runDir, { recursive: true, force: true })
    live.worktreePreserved = false
    live.updatedAt = this.now()
    this.emitRunChanged(live)
    return { removed: true }
  }

  /** Stops all live isolated team runs during host shutdown without deleting worktrees. */
  async shutdown(): Promise<void> {
    const active = [...this.runs.values()].filter(
      (live) =>
        live.status === 'preparing' ||
        live.status === 'running' ||
        live.status === 'awaiting_confirmation',
    )
    await Promise.all(
      active.map((live) =>
        this.terminateRun(live, 'stopped', 'host_shutdown', false).catch(() => undefined),
      ),
    )
  }

  /** Returns the host-side isolated workspace path (for host diagnostics/tests only). */
  workspacePathOf(runId: string): string | null {
    return this.runs.get(runId)?.workspacePath ?? null
  }

  /** Returns the host PID of the sandbox root wrapper (for process-tree tests only). */
  sandboxPidOf(runId: string): number | null {
    return this.runs.get(runId)?.sandbox?.pid ?? null
  }

  private handlePiEvent(live: LiveTeamRun, event: PiEvent): void {
    if (event.type !== 'extension_ui_request') return
    const req = event as PiUiRequest
    // Only `__kettu_permission__` confirm dialogs are handled; every other UI dialog is denied.
    if (req.method === 'confirm' && req.title === PERMISSION_TITLE) {
      void live.gate
        .handleGateConfirm(req.message)
        .then((confirmed) => {
          live.rpc?.answer(req.id, { confirmed })
        })
        .catch(() => {
          live.rpc?.answer(req.id, { confirmed: false })
        })
      return
    }
    if (req.method === 'confirm') {
      live.rpc?.answer(req.id, { confirmed: false })
    } else if (req.method === 'select' || req.method === 'input' || req.method === 'editor') {
      live.rpc?.answer(req.id, { cancelled: true })
    }
  }

  private terminateRun(
    live: LiveTeamRun,
    finalStatus: 'stopped' | 'revoked',
    reason: string,
    isRevocation: boolean,
  ): Promise<TeamIsolatedRunSnapshot> {
    return this.terminateRunWithVerification(live, finalStatus, reason, isRevocation).then(
      (res) => res.snapshot,
    )
  }

  private async terminateRunWithVerification(
    live: LiveTeamRun,
    finalStatus: 'stopped' | 'revoked',
    reason: string,
    isRevocation: boolean,
  ): Promise<{ snapshot: TeamIsolatedRunSnapshot; verifiedDead: boolean }> {
    if (live.stoppingPromise && !isRevocation) {
      return { snapshot: await live.stoppingPromise, verifiedDead: true }
    }
    let verifiedDead = true
    const runStop = (async (): Promise<TeamIsolatedRunSnapshot> => {
      live.status = 'stopping'
      live.updatedAt = this.now()
      live.gate.close(isRevocation ? `Run revoked: ${reason}` : `Run stopped: ${reason}`)

      // Cut egress immediately so no in-flight or new intranet API requests succeed.
      await live.bridge?.close().catch(() => {})
      if (live.egressDir) {
        await rm(live.egressDir, { recursive: true, force: true }).catch(() => {})
      }

      // Atomically terminate the entire Linux PID namespace tree.
      if (live.sandbox) {
        const res = await live.sandbox.killTree()
        verifiedDead = res.verifiedDead
      }
      live.rpc?.end()

      const endedAt = this.now()
      live.status = finalStatus
      live.endedAt = endedAt
      live.updatedAt = endedAt
      if (isRevocation) {
        live.revocationReason = reason
        live.audit.push({ at: endedAt, action: 'revoked', code: reason })
      } else {
        live.stopReason = reason
        live.audit.push({ at: endedAt, action: 'emergency_stop', code: reason })
      }
      this.emitRunChanged(live)
      return this.snapshotOf(live)
    })()

    live.stoppingPromise = runStop
    const snapshot = await runStop
    return { snapshot, verifiedDead }
  }

  private scopeKey(teamId: string, projectId?: string, taskId?: string): string {
    return [teamId, projectId ?? '*', taskId ?? '*'].join('\0')
  }

  private isScopeRevoked(scope: { teamId: string; projectId: string; taskId: string }): boolean {
    return (
      this.revokedScopes.has(this.scopeKey(scope.teamId)) ||
      this.revokedScopes.has(this.scopeKey(scope.teamId, scope.projectId)) ||
      this.revokedScopes.has(this.scopeKey(scope.teamId, scope.projectId, scope.taskId))
    )
  }

  private emitRunChanged(live: LiveTeamRun): void {
    this.deps.onRunChanged?.(this.snapshotOf(live))
  }

  private snapshotOf(live: LiveTeamRun): TeamIsolatedRunSnapshot {
    return {
      runId: live.runId,
      status: live.status,
      manifest: live.manifest,
      createdAt: live.createdAt,
      updatedAt: live.updatedAt,
      endedAt: live.endedAt,
      pendingConfirmations: live.gate.pendingRequests(),
      audit: [...live.audit],
      worktreePreserved: live.worktreePreserved,
      stopReason: live.stopReason,
      revocationReason: live.revocationReason,
      error: live.error,
    }
  }
}

export type { TeamAuditAction }
