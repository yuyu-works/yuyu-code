// Host-side isolated team task executor (Phase 1 verification boundary).
//
// Coordinates:
// - Platform / adapter / sandbox / Pi version / system Node compatibility checks (explicit
//   `manual_only` refusal on unsupported combinations; never degrades to a personal session).
// - "Will Load" manifest preview (repo instructions from verified commit, approved plain-text
//   team skills/prompts, intersected permissions, model destination, zero personal assets).
// - Clean standalone Git repository checkout on `team/<task>/attempt-<attempt>` exporting ONLY
//   objects reachable from `baseCommit` with locked `.git` metadata and strict symlink checks.
// - Host-side Unix-socket allowlisting egress bridge with fail-closed resolved-IP validation
//   (holding member's local intranet API key strictly outside the sandbox).
// - Linux kernel namespace sandbox (`unshare` + `pivot_root` or `bwrap`) delivering bootstrap
//   credentials strictly over one-shot anonymous pipe fd 3 (never in env or argv).
// - Per-tool one-time confirmation, serialized emergency stop, and race-free immediate revocation.

import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { BusySession } from '@shared/host-control'
import { createRedactor, type Redactor } from '@shared/log/redact'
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
  type TeamRunHold,
  type TeamStartRunParams,
  type TeamToolConfirmationDecision,
  type TeamToolConfirmationRequest,
  type TeamWorktreeInspection,
} from '@shared/team-isolation'
import { HostError, invalidParams, notFound } from '../errors'
import { tYuyu } from '../i18n'
import type { RequestMarker } from '../letter/marker' // yuyu: ours
import { PERMISSION_TITLE } from '../pi/extension'
import type { PiEvent, PiModel, PiState, PiUiRequest } from '../pi/protocol'
import { PiRpc } from '../pi/rpc'
import { writeFileAtomicExclusive } from '../storage'
import {
  createIsolatedTeamWorktree,
  inspectIsolatedWorktree,
  makeReadOnly,
  missingDirectory,
  removeIsolatedDirectory,
  runChangedFiles,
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
export const MIN_TEAM_PI_VERSION = '1.8.0'
const TEAM_PI_PROVIDER_KEY = 'yuyu_team_intranet'
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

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
  /** Moves whole directories to the system trash when available on this computer. */
  trash?: (paths: string[]) => Promise<void>
  /** Optional host home path for asserting zero leakage into sandbox env. */
  hostHomeDir?: string
  /** Additional host paths (e.g. personal memory dir) that must never leak into sandbox env. */
  forbiddenHostPaths?: readonly string[]
  /** Resolves the local `pi` binary path on Linux; returns null when not installed. */
  resolvePiBinary?: () => Promise<string | null>
  /** Resolves the installed `pi` CLI version string (must be >= 1.8.0). */
  resolvePiVersion?: (piBinaryPath: string) => Promise<string | null>
  /** Resolves a non-Electron system `node` binary under `/usr` or `/bin`. */
  resolveSystemNode?: () => Promise<string | null>
  /** Optional sandbox prober override for cross-platform unit tests. */
  probeSandbox?: () => Promise<LinuxSandboxProbeResult>
  /**
   * Optional adapter command override inside the SAME real Linux sandbox (used by integration
   * tests to run a deterministic Pi-RPC stub or real extension harness inside Linux namespaces).
   */
  adapterOverride?: TeamAdapterLaunchOverride
  /** yuyu: Adds the header that tells YUYU.API a request comes from Yuyu Code. */
  markRequests?: RequestMarker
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
  gitConfigSha256: string | null
  bridge: TeamEgressBridge | null
  sandbox: LinuxSandboxProcess | null
  rpc: PiRpc | null
  gate: TeamPermissionGate
  audit: TeamAuditEvent[]
  stopReason: string | null
  revocationReason: string | null
  revoked: boolean
  error: string | null
  stderrTail: string
  redactedSecrets: string[]
  worktreePreserved: boolean
  processesGone: boolean
  hold: TeamRunHold
  endWhenDone: boolean
  result: LocalRunResult | null
  /** How the agent's last message failed, or null when it did not. */
  agentError: string | null
  preparingPromise: Promise<void> | null
  stoppingPromise: Promise<{ snapshot: TeamIsolatedRunSnapshot; verifiedDead: boolean }> | null
}

/**
 * Lies beside a run's worktree, where the sandbox cannot reach it, for a later start of the host to
 * look at what the run left.
 */
interface WorktreeRecord {
  branch: string
  baseCommit: string
  gitConfigSha256: string
}
const WORKTREE_RECORD = 'worktree.json'

function piApiKindForProtocol(
  protocol: string,
): 'anthropic-messages' | 'openai-completions' | 'openai-responses' {
  if (protocol === 'anthropic') return 'anthropic-messages'
  if (protocol === 'responses') return 'openai-responses'
  return 'openai-completions'
}

function parseSemverTuple(raw: string): [number, number, number] | null {
  const match = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(raw.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function isPiVersionSupported(version: string | null | undefined): boolean {
  if (!version) return false
  const actual = parseSemverTuple(version)
  const min = parseSemverTuple(MIN_TEAM_PI_VERSION)!
  if (!actual) return false
  if (actual[0] !== min[0]) return actual[0] > min[0]
  if (actual[1] !== min[1]) return actual[1] > min[1]
  return actual[2] >= min[2]
}

/** Runs `<piBin> --version` in a minimal clean environment and extracts the semver version. */
export function probePiBinaryVersion(piBin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      piBin,
      ['--version'],
      {
        timeout: 5_000,
        env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp', NO_COLOR: '1' },
      },
      (error, stdout, stderr) => {
        if (error) {
          resolve(null)
          return
        }
        const combined = `${stdout ?? ''}\n${stderr ?? ''}`
        const parsed = parseSemverTuple(combined)
        resolve(parsed ? parsed.join('.') : null)
      },
    )
  })
}

function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.replaceAll(secret, '[REDACTED]')
    }
  }
  return out
}

/** Only the member's copy keeps the answer. No transcript, audit entry or run event carries it. */
export class LocalRunResult {
  private reply: string | null = null
  private readonly mask: Redactor

  constructor(secrets: readonly string[]) {
    const redact = createRedactor({ secrets: () => secrets })
    this.mask = (value) => redact(redactSecrets(value, secrets))
  }

  observe(event: PiEvent): void {
    if (event.type !== 'message_end' || event.message?.role !== 'assistant') return
    const { content, stopReason } = event.message
    if (stopReason === 'error' || stopReason === 'aborted') return
    let text = ''
    if (typeof content === 'string') text = content
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'text' && typeof part.text === 'string') text += part.text
      }
    }
    // Adjacent text blocks can be parts of the same credential.
    if (text.trim()) this.reply = this.mask(text)
  }

  async save(input: {
    runDir: string
    runId: string
    gitConfigSha256: string
    scope: { teamId: string; taskId: string }
  }): Promise<void> {
    const { runDir, runId, gitConfigSha256, scope } = input
    const { teamId, taskId } = scope
    const workspace = path.join(runDir, 'workspace')
    // Keep an answer even if the file list cannot be verified.
    const names = await runChangedFiles(workspace, gitConfigSha256).catch(() => null)
    const result = {
      version: 1,
      runId,
      teamId,
      taskId,
      reply: this.reply,
      changedFiles: names?.map(this.mask) ?? null,
    }
    await writeFileAtomicExclusive(path.join(runDir, 'result.json'), JSON.stringify(result), 0o600)
  }
}

export class TeamIsolationExecutor {
  private readonly runs = new Map<string, LiveTeamRun>()
  private readonly revokedScopes = new Set<string>()
  /** Runs revoked by ID, which one that has not begun yet must not outlive. */
  private readonly revokedRunIds = new Set<string>()
  private readonly now: () => number

  constructor(private readonly deps: TeamIsolationExecutorDeps) {
    this.now = deps.now ?? Date.now
  }

  private async getProbe(): Promise<LinuxSandboxProbeResult> {
    if (this.deps.probeSandbox) return this.deps.probeSandbox()
    return probeLinuxSandbox({ platform: this.deps.platform })
  }

  private async resolveSystemNode(probe: LinuxSandboxProbeResult): Promise<string | null> {
    if (this.deps.resolveSystemNode) return this.deps.resolveSystemNode()
    return probe.systemNodePath
  }

  /**
   * Checks runtime adapter prerequisites (system Node, loopback tool when egress is required,
   * and real Pi CLI presence + version >= 1.8.0 when not using `adapterOverride`).
   */
  private async checkAdapterRuntime(
    probe: LinuxSandboxProbeResult,
    harnessId: TeamCheckSupportParams['harnessId'],
    needsLoopback: boolean,
  ): Promise<
    | { ok: true; systemNodePath: string; piBinaryPath: string | null }
    | {
        ok: false
        reasonCode: 'sandbox_unavailable' | 'unsupported_adapter'
        reason: string
      }
  > {
    const systemNodePath = await this.resolveSystemNode(probe)
    if (!systemNodePath) {
      return {
        ok: false,
        reasonCode: 'sandbox_unavailable',
        reason:
          'A system Node.js runtime under /usr or /bin is required for Linux isolated execution; handle manually.',
      }
    }
    if (needsLoopback && !probe.hasLoopbackTool) {
      return {
        ok: false,
        reasonCode: 'sandbox_unavailable',
        reason:
          'Linux loopback interface setup (iproute2 or bwrap) is unavailable for allowlisted API egress; handle manually.',
      }
    }
    if (this.deps.adapterOverride) {
      return { ok: true, systemNodePath, piBinaryPath: null }
    }
    if (harnessId !== 'pi') {
      return {
        ok: false,
        reasonCode: 'unsupported_adapter',
        reason: `Adapter "${harnessId}" has not passed team isolation verification.`,
      }
    }
    const piBinaryPath = (await this.deps.resolvePiBinary?.()) ?? null
    if (!piBinaryPath) {
      return {
        ok: false,
        reasonCode: 'unsupported_adapter',
        reason:
          'Pi CLI binary is not installed under a read-only system path on this Linux host; handle manually.',
      }
    }
    const piVersion = this.deps.resolvePiVersion
      ? await this.deps.resolvePiVersion(piBinaryPath)
      : await probePiBinaryVersion(piBinaryPath)
    if (!isPiVersionSupported(piVersion)) {
      return {
        ok: false,
        reasonCode: 'unsupported_adapter',
        reason: `Pi CLI >= ${MIN_TEAM_PI_VERSION} is required for isolated team execution (found: ${piVersion ?? 'unknown'}). Handle this task manually.`,
      }
    }
    return { ok: true, systemNodePath, piBinaryPath }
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

    const base = evaluateTeamExecutionSupport({
      platform: this.deps.platform,
      harnessId: params.harnessId,
      sandboxBackend: probe.backend,
      sandboxReason: probe.reason,
      sandboxRemedy: probe.remedy,
      teamPolicy: params.teamPolicy,
      modelDestination: params.modelDestination,
      effectivePermissions,
    })
    if (!base.supported) return base

    const needsLoopback =
      effectivePermissions !== null
        ? effectivePermissions.networkAccess === 'allowlisted_api_only'
        : params.modelDestination !== undefined && params.modelDestination !== null
    const runtime = await this.checkAdapterRuntime(probe, params.harnessId, needsLoopback)
    if (!runtime.ok) {
      return {
        supported: false,
        mode: 'manual_only',
        platform: this.deps.platform,
        harnessId: params.harnessId,
        sandboxBackend: probe.backend,
        reasonCode: runtime.reasonCode,
        reason: runtime.reason,
      }
    }
    return base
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
      remoteName: params.remoteName,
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
    let compatibility = evaluateTeamExecutionSupport({
      platform: this.deps.platform,
      harnessId: params.harnessId,
      sandboxBackend: probe.backend,
      sandboxReason: probe.reason,
      sandboxRemedy: probe.remedy,
      teamPolicy: params.teamPolicy,
      modelDestination: params.modelDestination,
      effectivePermissions: permissions,
    })

    if (compatibility.supported) {
      const runtime = await this.checkAdapterRuntime(
        probe,
        params.harnessId,
        permissions.networkAccess === 'allowlisted_api_only',
      )
      if (!runtime.ok) {
        compatibility = {
          supported: false,
          mode: 'manual_only',
          platform: this.deps.platform,
          harnessId: params.harnessId,
          sandboxBackend: probe.backend,
          reasonCode: runtime.reasonCode,
          reason: runtime.reason,
        }
      }
    }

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

    if (this.isScopeRevoked(params.scope)) {
      throw new HostError('forbidden', 'Team, project, or task scope has been revoked.')
    }

    const probe = await this.getProbe()
    if (!probe.available || probe.backend === 'none') {
      throw new HostError(
        'unsupported',
        probe.reason ?? 'Linux namespace isolation is unavailable on this host.',
      )
    }

    const runtime = await this.checkAdapterRuntime(
      probe,
      params.harnessId,
      manifest.permissions.networkAccess === 'allowlisted_api_only',
    )
    if (!runtime.ok) {
      throw new HostError('unsupported', runtime.reason)
    }

    let adapterCommand: string
    let adapterArgs: string[]
    if (this.deps.adapterOverride) {
      adapterCommand = this.deps.adapterOverride.command
      adapterArgs = [...this.deps.adapterOverride.args]
    } else {
      adapterCommand = runtime.piBinaryPath!
      adapterArgs = [
        '--mode',
        'rpc',
        '--no-themes',
        '--no-extensions',
        '--no-skills',
        '--no-approve',
        '--no-session',
        '--provider',
        TEAM_PI_PROVIDER_KEY,
        '--model',
        manifest.modelDestination.modelId,
        '-e',
        `${SANDBOX_RUNTIME_DIR}/${TEAM_PI_EXTENSION_FILENAME}`,
      ]
      for (const skill of manifest.skills) {
        adapterArgs.push('--skill', `${SANDBOX_SKILLS_DIR}/${skill.id}`)
      }
    }

    const runId = params.runId ?? randomUUID()
    if (this.runs.has(runId)) throw new HostError('conflict', 'A run with this ID exists already.')
    if (this.revokedRunIds.has(runId)) throw new HostError('forbidden', 'The run was revoked.')
    const createdAt = this.now()
    const runDir = this.runDirOf(runId)
    const workspacePath = path.join(runDir, 'workspace')
    const skillsPath = path.join(runDir, 'team-skills')
    const runtimeDir = path.join(runDir, 'runtime')
    const egressDir =
      manifest.permissions.networkAccess === 'allowlisted_api_only'
        ? path.join(runDir, 'egress')
        : null

    const permissionNonce = randomBytes(32).toString('hex')
    const bridgeToken = randomBytes(32).toString('hex')
    const redactedSecrets = [
      permissionNonce,
      bridgeToken,
      ...(params.modelDestination?.localApiKey ? [params.modelDestination.localApiKey] : []),
    ]

    // Register the run in `preparing` BEFORE any async I/O so concurrent `revoke()` calls always
    // discover and abort in-flight startups without TOCTOU races.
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
      gitConfigSha256: null,
      bridge: null,
      sandbox: null,
      rpc: null,
      gate: null as unknown as TeamPermissionGate,
      audit: [],
      stopReason: null,
      revocationReason: null,
      revoked: false,
      error: null,
      stderrTail: '',
      redactedSecrets,
      worktreePreserved: false,
      processesGone: false,
      hold: 'none',
      endWhenDone: params.endWhenDone ?? false,
      result: params.endWhenDone ? new LocalRunResult(redactedSecrets) : null,
      agentError: null,
      preparingPromise: null,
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

    const assertNotRevokedOrStopped = (): void => {
      if (
        live.revoked ||
        live.status === 'revoked' ||
        live.status === 'stopping' ||
        live.status === 'stopped' ||
        this.isScopeRevoked(params.scope)
      ) {
        live.revoked = true
        throw new HostError('forbidden', 'Team, project, or task scope was revoked during startup.')
      }
    }

    const prepare = async (): Promise<void> => {
      assertNotRevokedOrStopped()
      await mkdir(runDir, { recursive: true, mode: 0o700 })

      const verifiedRepo = await verifySourceRepository({
        sourceRepoPath: params.sourceRepoPath,
        baseCommit: params.baseCommit,
        expectedRemoteUrl: params.expectedRemoteUrl,
        remoteName: params.remoteName,
      })
      assertNotRevokedOrStopped()

      const preparedWorktree = await createIsolatedTeamWorktree({
        sourceRepoRoot: verifiedRepo.canonicalRepoRoot,
        baseCommit: verifiedRepo.resolvedCommit,
        workspacePath,
        taskId: params.scope.taskId,
        attempt: params.scope.attempt,
        originUrl: verifiedRepo.originUrl,
        rejectEscapingSymlinks: true,
      })
      live.gitConfigSha256 = preparedWorktree.gitConfigSha256
      live.worktreePreserved = true
      const record: WorktreeRecord = {
        branch: manifest.repository.branch,
        baseCommit: manifest.repository.baseCommit,
        gitConfigSha256: preparedWorktree.gitConfigSha256,
      }
      await writeFile(path.join(runDir, WORKTREE_RECORD), JSON.stringify(record), { mode: 0o600 })
      assertNotRevokedOrStopped()

      await stageApprovedTeamSkills(skillsPath, params.skills)
      await writeTeamPiExtension(runtimeDir)
      if (this.deps.adapterOverride?.stageRuntimeFiles) {
        for (const item of this.deps.adapterOverride.stageRuntimeFiles) {
          const dest = path.join(runtimeDir, item.filename)
          await writeFile(dest, item.content, { encoding: 'utf8', mode: 0o444 })
          await chmod(dest, 0o444)
        }
      }
      assertNotRevokedOrStopped()

      if (egressDir && params.modelDestination) {
        await mkdir(egressDir, { recursive: true, mode: 0o755 })
        const { baseUrl, headers = {} } = params.modelDestination
        live.bridge = await startTeamEgressBridge({
          socketPath: path.join(egressDir, 'api.sock'),
          targetBaseUrl: params.modelDestination.baseUrl,
          bridgeToken,
          authKind: params.modelDestination.authKind,
          localApiKey: params.modelDestination.localApiKey ?? null,
          customHeaders: this.deps.markRequests?.(headers, baseUrl) ?? headers, // yuyu: ours
          allowedCidrs: params.teamPolicy?.allowedApiCidrs,
        })
        live.bridge.setHeld(live.hold === 'all')
      }
      assertNotRevokedOrStopped()

      const bridgedBaseUrl = `http://127.0.0.1:${EGRESS_PORT_PLACEHOLDER}${manifest.modelDestination!.basePath}`
      const piProviderPayload = {
        providerKey: TEAM_PI_PROVIDER_KEY,
        name: manifest.modelDestination!.providerName,
        baseUrl: bridgedBaseUrl,
        apiKey: bridgeToken,
        api: piApiKindForProtocol(manifest.modelDestination!.protocol),
        model: manifest.modelDestination!.modelId,
        headers: {
          [BRIDGE_TOKEN_HEADER]: bridgeToken,
        },
        models: [
          {
            id: manifest.modelDestination!.modelId,
            name: manifest.modelDestination!.modelId,
            reasoning: false,
            input: ['text'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128_000,
            maxTokens: 8_192,
          },
        ],
      }

      // Bootstrap secrets travel exclusively via one-shot anonymous pipe fd 3 (never in env/argv).
      const bootstrapPayload = JSON.stringify({
        providers: [piProviderPayload],
        permissionGate: true,
        permissionNonce,
      })
      const sanitizedEnv = buildSanitizedTeamEnv()

      const sandbox = await spawnInLinuxSandbox({
        probe,
        runDir,
        workspacePath,
        workspaceReadOnly: manifest.repository.workspaceReadOnly,
        skillsPath,
        runtimeDir,
        egressDir,
        nodeBinaryPath: runtime.systemNodePath,
        command: adapterCommand,
        args: adapterArgs,
        env: sanitizedEnv,
        bootstrapPayload,
        verifyEnvContext: {
          hostHomeDir: this.deps.hostHomeDir ?? os.homedir(),
          forbiddenPathSubstrings: this.deps.forbiddenHostPaths,
          forbiddenSecrets: redactedSecrets,
        },
        onStderr: (chunk) => {
          const safeChunk = redactSecrets(chunk, live.redactedSecrets)
          live.stderrTail = `${live.stderrTail}${safeChunk}`.slice(-4000)
        },
      })
      live.sandbox = sandbox
      assertNotRevokedOrStopped()

      const rpc = new PiRpc(sandbox.child.stdin!, sandbox.child.stdout!, {
        event: (event) => this.handlePiEvent(live, event),
        traffic: () => {},
        garbage: () => {},
      })
      live.rpc = rpc

      void sandbox.exited.then(async ({ code, signal }) => {
        await live.bridge?.close().catch(() => {})
        live.gate.close('Sandbox process exited.')
        if (live.status === 'running' || live.status === 'awaiting_confirmation') {
          // An adapter can finish without sending agent_settled first.
          if (code === 0 && live.endWhenDone) return this.endDone(live, false)
          live.processesGone = (await sandbox.killTree()).verifiedDead
        }
        if (live.status === 'running' || live.status === 'awaiting_confirmation') {
          live.result = null
          live.status = code === 0 ? 'completed' : 'failed'
          live.endedAt = this.now()
          live.updatedAt = live.endedAt
          if (code !== 0) {
            live.error = redactSecrets(
              `Isolated adapter exited (${code ?? signal ?? 'unknown'}). ${live.stderrTail.trim()}`.trim(),
              live.redactedSecrets,
            )
            live.audit.push({ at: live.endedAt, action: 'run_failed' })
          } else {
            live.audit.push({ at: live.endedAt, action: 'run_completed' })
          }
          this.emitRunChanged(live)
        }
      })

      // Handshake: verify RPC liveness and bind/confirm the team intranet model.
      const targetModelId = manifest.modelDestination!.modelId
      const matchesTarget = (model: PiModel | null | undefined): boolean =>
        Boolean(model && model.provider === TEAM_PI_PROVIDER_KEY && model.id === targetModelId)

      const state1 = await rpc.request<PiState>({ type: 'get_state' }, PI_RPC_HANDSHAKE_TIMEOUT_MS)
      assertNotRevokedOrStopped()

      const avail = await rpc.request<{ models?: PiModel[] }>(
        { type: 'get_available_models' },
        PI_RPC_HANDSHAKE_TIMEOUT_MS,
      )
      assertNotRevokedOrStopped()

      const targetModel = (avail?.models ?? []).find((m) => matchesTarget(m))
      if (!targetModel) {
        throw new Error(
          `Team model ${TEAM_PI_PROVIDER_KEY}/${targetModelId} was not registered by isolated adapter.`,
        )
      }

      if (!matchesTarget(state1?.model)) {
        await rpc.request(
          { type: 'set_model', provider: targetModel.provider, modelId: targetModel.id },
          PI_RPC_HANDSHAKE_TIMEOUT_MS,
        )
        assertNotRevokedOrStopped()
        const state2 = await rpc.request<PiState>(
          { type: 'get_state' },
          PI_RPC_HANDSHAKE_TIMEOUT_MS,
        )
        assertNotRevokedOrStopped()
        if (!matchesTarget(state2?.model)) {
          throw new Error(
            `Isolated adapter failed to activate team model ${TEAM_PI_PROVIDER_KEY}/${targetModelId}.`,
          )
        }
      }

      assertNotRevokedOrStopped()

      live.status = 'running'
      live.updatedAt = this.now()
      live.audit.push({ at: live.updatedAt, action: 'run_started' })
      this.emitRunChanged(live)
    }

    const preparingPromise = (async () => {
      try {
        await prepare()
      } catch (error) {
        live.result = null
        live.gate.close('Isolated run failed to start.')
        await live.bridge?.close().catch(() => {})
        if (live.egressDir) {
          await rm(live.egressDir, { recursive: true, force: true }).catch(() => {})
        }
        const killed = await live.sandbox?.killTree().catch(() => null)
        live.processesGone = !live.sandbox || killed?.verifiedDead === true
        live.rpc?.end()

        const wasRevoked =
          live.revoked || live.status === 'revoked' || this.isScopeRevoked(params.scope)
        if (wasRevoked) {
          live.revoked = true
          if (live.status !== 'revoked') {
            live.status = 'revoked'
            live.endedAt = this.now()
            live.updatedAt = live.endedAt
            live.revocationReason ??= 'revoked_during_startup'
            live.audit.push({ at: live.endedAt, action: 'revoked', code: live.revocationReason })
            this.emitRunChanged(live)
          }
          if (error instanceof HostError && error.code === 'forbidden') throw error
          throw new HostError(
            'forbidden',
            'Team, project, or task scope was revoked during startup.',
          )
        }

        if (live.status !== 'stopped') {
          live.status = 'failed'
          live.endedAt = this.now()
          live.updatedAt = live.endedAt
          const rawMessage = [
            error instanceof Error ? error.message : String(error),
            live.stderrTail.trim(),
          ]
            .filter(Boolean)
            .join(' | stderr: ')
          live.error = redactSecrets(rawMessage, live.redactedSecrets)
          live.audit.push({ at: live.endedAt, action: 'run_failed' })
          this.emitRunChanged(live)
          throw new Error(live.error, { cause: error })
        }
        throw error
      }
    })()

    live.preparingPromise = preparingPromise
    try {
      await preparingPromise
    } finally {
      live.preparingPromise = null
    }

    if (params.initialPrompt && params.initialPrompt.trim() !== '') {
      void this.sendPrompt(runId, params.initialPrompt).catch((promptError) => {
        if (live.status === 'running' || live.status === 'awaiting_confirmation') {
          live.error = redactSecrets(
            promptError instanceof Error ? promptError.message : String(promptError),
            live.redactedSecrets,
          )
          live.updatedAt = this.now()
          live.audit.push({
            at: live.updatedAt,
            action: 'run_failed',
            code: 'initial_prompt_failed',
          })
          this.emitRunChanged(live)
          if (live.endWhenDone) {
            live.agentError = live.error
            this.endDone(live, false)
          }
        }
      })
    }

    return this.snapshotOf(live)
  }

  /** Sends a prompt turn to a live isolated run (refuses stopped/revoked runs). */
  async sendPrompt(runId: string, text: string): Promise<{ ok: true; data?: unknown }> {
    const live = this.runs.get(runId)
    if (!live) throw notFound(`Unknown team isolated run: ${runId}`)
    if (
      live.revoked ||
      live.status === 'revoked' ||
      live.status === 'stopped' ||
      live.status === 'stopping' ||
      live.status === 'failed' ||
      live.status === 'completed' ||
      !live.rpc
    ) {
      throw new HostError('forbidden', `Team isolated run "${runId}" is ${live.status}.`)
    }
    const data = await live.rpc.request({ type: 'prompt', message: text }, PI_RPC_PROMPT_TIMEOUT_MS)
    return { ok: true, ...(data !== undefined ? { data } : {}) }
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
    if (
      live.revoked ||
      live.status === 'revoked' ||
      live.status === 'stopped' ||
      live.status === 'stopping'
    ) {
      throw new HostError('forbidden', `Cannot approve tools on ${live.status} run "${runId}".`)
    }
    if (live.hold !== 'none' && decision === 'allow_once') {
      throw new HostError('conflict', `Nothing can be allowed while run "${runId}" is on hold.`)
    }
    const answered = live.gate.answer(requestId, decision)
    if (!answered) {
      throw notFound(`Pending tool confirmation "${requestId}" was not found or already settled.`)
    }
    return this.snapshotOf(live)
  }

  /** Makes a live run wait, or go on again. What it does already is not interrupted. */
  hold(runId: string, hold: TeamRunHold): TeamIsolatedRunSnapshot {
    const live = this.runs.get(runId)
    if (!live) throw notFound(`Unknown team isolated run: ${runId}`)
    live.hold = hold
    live.gate.setHold(hold)
    live.bridge?.setHeld(hold === 'all')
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
   * cuts the egress bridge, and atomically kills every process tree (including runs still in
   * `preparing`).
   */
  async revoke(
    target: TeamRevokeTarget,
    reason = 'access_revoked',
  ): Promise<{ revokedRunIds: string[]; verifiedDead: boolean }> {
    if ('teamId' in target) {
      this.revokedScopes.add(this.scopeKey(target.teamId, target.projectId, target.taskId))
    } else {
      this.revokedRunIds.add(target.runId)
    }
    const matching = [...this.runs.values()].filter((live) => {
      if ('runId' in target) return live.runId === target.runId
      if (live.manifest.scope.teamId !== target.teamId) return false
      if (target.projectId && live.manifest.scope.projectId !== target.projectId) return false
      if (target.taskId && live.manifest.scope.taskId !== target.taskId) return false
      return true
    })

    // Mark every matching run revoked synchronously before any await so in-flight `startRun`
    // steps immediately abort at the next boundary.
    for (const live of matching) {
      live.revoked = true
      live.revocationReason = reason
    }

    const revokedRunIds: string[] = []
    let allDead = true
    for (const live of matching) {
      revokedRunIds.push(live.runId)
      const killed = await this.terminateRunWithVerification(live, 'revoked', reason, true)
      if (!killed.verifiedDead) allDead = false
    }
    return { revokedRunIds, verifiedDead: allDead }
  }

  /** The runs that quitting would stop, as `Sessions.busy` lists the sessions. */
  busy(): BusySession[] {
    const going = [...this.runs.values()].filter((live) => live.endedAt === null)
    return going.map(({ runId, createdAt, manifest: { scope, compatibility } }) => ({
      sessionId: runId,
      agentId: compatibility.harnessId,
      title: tYuyu('teamTasks.busy.plain'),
      turnStartedAt: createdAt,
      background: null,
      teamTask: { teamId: scope.teamId, projectId: scope.projectId, taskId: scope.taskId },
    }))
  }

  getRun(runId: string): TeamIsolatedRunSnapshot | null {
    const live = this.runs.get(runId)
    return live ? this.snapshotOf(live) : null
  }

  listRuns(): TeamIsolatedRunSnapshot[] {
    return [...this.runs.values()].map((live) => this.snapshotOf(live))
  }

  /** Where all of a run is. The ID may come from a client. */
  private runDirOf(runId: string): string {
    if (!RUN_ID.test(runId)) throw notFound(`Unknown team isolated run: ${runId}`)
    return path.join(this.deps.isolationRoot, 'runs', runId)
  }

  /** What an earlier start of the host wrote about a run's worktree. */
  private async worktreeRecord(runId: string): Promise<WorktreeRecord | undefined> {
    const run = this.runDirOf(runId)
    try {
      const file = path.join(run, WORKTREE_RECORD)
      return JSON.parse(await readFile(file, 'utf8')) as WorktreeRecord
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // Trash moves the whole run. Preparation may stop before the workspace exists.
      if ((await missingDirectory(run)) || (await missingDirectory(path.join(run, 'workspace'))))
        return undefined
      throw notFound(`Unknown team isolated run: ${runId}`)
    }
  }

  /** Inspects a preserved isolated worktree after verifying `.git` integrity. */
  async inspectWorktree(runId: string): Promise<TeamWorktreeInspection> {
    const live = this.runs.get(runId)
    if (!live || (live.processesGone && !live.worktreePreserved)) {
      const record = await this.worktreeRecord(runId)
      if (record === undefined) {
        return {
          ...{ runId, branch: '', baseCommit: '', exists: false },
          ...{ headCommit: null, dirtyFiles: [], aheadCommits: 0 },
        }
      }
      const { branch, baseCommit, gitConfigSha256 } = record
      return inspectIsolatedWorktree({
        ...{ runId, branch, baseCommit, expectedConfigSha256: gitConfigSha256 },
        workspacePath: path.join(this.runDirOf(runId), 'workspace'),
      })
    }
    return inspectIsolatedWorktree({
      runId,
      workspacePath: live.workspacePath,
      branch: live.manifest.repository.branch,
      baseCommit: live.manifest.repository.baseCommit,
      expectedConfigSha256: live.gitConfigSha256 ?? undefined,
    })
  }

  /** The folder of a run's worktree, for the member to go on in. */
  async worktreeFolder(runId: string): Promise<string> {
    const folder = path.join(this.runDirOf(runId), 'workspace')
    const found = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!found?.isDirectory()) throw notFound(`No worktree is left of the run: ${runId}`)
    return folder
  }

  /**
   * Explicitly deletes a stopped/completed run's isolated worktree ONLY after user confirmation.
   * Refuses while a run is still active or if `confirmed !== true`.
   */
  async cleanupWorktree(
    runId: string,
    confirmed: boolean,
    expectedDigest?: string,
  ): Promise<{ removed: boolean; reason?: 'trash_failed' }> {
    if (!confirmed) {
      throw invalidParams('Explicit user confirmation is required to delete a team worktree.')
    }
    const live = this.runs.get(runId)
    if (live && !live.processesGone) {
      throw new HostError('conflict', 'Stop the isolated run before cleaning up its worktree.')
    }
    const runDir = live?.runDir ?? this.runDirOf(runId)
    if (expectedDigest !== undefined) {
      if (!this.deps.trash) return { removed: false, reason: 'trash_failed' }
      const current = await this.inspectWorktree(runId).catch(() => null)
      if (!current?.exists || current.contentDigest !== expectedDigest) return { removed: false }
      // A writer that opened a file before the lock can still save after its last read.
      // Move the original tree into the trash so those writes remain recoverable.
      try {
        await this.deps.trash([runDir])
      } catch {
        return { removed: false, reason: 'trash_failed' }
      }
    } else {
      await removeIsolatedDirectory(runDir)
    }
    if (!live) return { removed: true }
    live.worktreePreserved = false
    live.updatedAt = this.now()
    this.emitRunChanged(live)
    return { removed: true }
  }

  /** Makes what a run left read-only, once its member may no longer work on the task. */
  async lockWorktree(runId: string): Promise<void> {
    if (this.runs.get(runId)?.endedAt === null) {
      throw new HostError('conflict', 'Stop the isolated run before locking its worktree.')
    }
    await makeReadOnly(path.join(this.runDirOf(runId), 'workspace'))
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
    live.result?.observe(event)
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const { stopReason, errorMessage } = event.message
      live.agentError = stopReason === 'error' ? errorMessage || 'The model request failed.' : null
    } else if (event.type === 'agent_settled' && live.endWhenDone) {
      this.endDone(live, event.aborted ?? false)
    }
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

  /** Ends a run whose agent has nothing left to do. Its worktree stays. */
  private endDone(live: LiveTeamRun, aborted: boolean): void {
    if (live.status !== 'running' && live.status !== 'awaiting_confirmation') return
    const failed = aborted || live.agentError !== null
    if (failed) live.error = redactSecrets(live.agentError ?? 'Aborted.', live.redactedSecrets)
    void this.terminateRunWithVerification(
      live,
      failed ? 'failed' : 'completed',
      failed ? 'agent_failed' : 'agent_done',
      false,
    )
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
    finalStatus: 'stopped' | 'revoked' | 'completed' | 'failed',
    reason: string,
    isRevocation: boolean,
  ): Promise<{ snapshot: TeamIsolatedRunSnapshot; verifiedDead: boolean }> {
    if (isRevocation) {
      live.revoked = true
      live.revocationReason = reason
    }

    // Serialize concurrent emergencyStop / revoke so two stop sequences never race or double-kill.
    if (live.stoppingPromise) {
      const prior = await live.stoppingPromise
      if (isRevocation && live.status !== 'revoked') {
        const endedAt = this.now()
        live.status = 'revoked'
        live.endedAt ??= endedAt
        live.updatedAt = endedAt
        live.revocationReason = reason
        live.audit.push({ at: endedAt, action: 'revoked', code: reason })
        this.emitRunChanged(live)
      }
      return { snapshot: this.snapshotOf(live), verifiedDead: prior.verifiedDead }
    }

    const runStop = (async (): Promise<{
      snapshot: TeamIsolatedRunSnapshot
      verifiedDead: boolean
    }> => {
      let verifiedDead = true
      live.status = 'stopping'
      live.updatedAt = this.now()
      live.gate.close(isRevocation ? `Run revoked: ${reason}` : `Run stopped: ${reason}`)

      // Cut egress and unblock any in-flight handshake immediately.
      await live.bridge?.close().catch(() => {})
      if (live.sandbox) {
        const res = await live.sandbox.killTree()
        if (!res.verifiedDead) verifiedDead = false
      }
      live.rpc?.end()

      // If startRun was mid-preparation, wait for its catch/cleanup to settle, then verify again
      // so nothing spawned at the exact race boundary can survive.
      if (live.preparingPromise) {
        await live.preparingPromise.catch(() => {})
        await live.bridge?.close().catch(() => {})
        if (live.sandbox) {
          const res = await live.sandbox.killTree()
          if (!res.verifiedDead) verifiedDead = false
        }
        live.rpc?.end()
      }

      if (live.egressDir) {
        await rm(live.egressDir, { recursive: true, force: true }).catch(() => {})
      }

      // No writer remains. Finish the private copy before announcing completion or allowing
      // cleanup. Even a full disk must not hold up stop confirmation or discard the workspace.
      const { result, runDir, runId, gitConfigSha256 } = live
      live.result = null
      if (
        result &&
        verifiedDead &&
        finalStatus === 'completed' &&
        !live.revoked &&
        gitConfigSha256
      ) {
        const scope = live.manifest.scope
        await result.save({ runDir, runId, gitConfigSha256, scope }).catch(() => {
          live.error = 'The local result could not be saved.'
        })
      }

      const endedAt = this.now()
      const effectiveFinal = live.revoked || isRevocation ? 'revoked' : finalStatus
      live.processesGone = verifiedDead
      live.status = effectiveFinal
      live.endedAt = endedAt
      live.updatedAt = endedAt
      if (effectiveFinal === 'revoked') {
        live.revocationReason ??= reason
        live.audit.push({ at: endedAt, action: 'revoked', code: live.revocationReason })
      } else if (effectiveFinal === 'completed' || effectiveFinal === 'failed') {
        live.audit.push({ at: endedAt, action: `run_${effectiveFinal}`, code: reason })
      } else {
        live.stopReason = reason
        live.audit.push({ at: endedAt, action: 'emergency_stop', code: reason })
      }
      this.emitRunChanged(live)
      return { snapshot: this.snapshotOf(live), verifiedDead }
    })()

    live.stoppingPromise = runStop
    return runStop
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
      processesGone: live.processesGone,
      stopReason: live.stopReason,
      revocationReason: live.revocationReason,
      error: live.error,
    }
  }
}

export type { TeamAuditAction }
