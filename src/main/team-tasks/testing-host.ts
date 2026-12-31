// An agent host for tests of the runs of team tasks. Its runs do nothing until a test says so, and
// it refuses what the real one refuses.

import type { HostEvent } from '@shared/agent-host'
import type { Platform } from '@shared/platform'
import type { PortError } from '@shared/port-rpc'
import type { ModelProvider } from '@shared/providers'
import {
  evaluateTeamExecutionSupport,
  excludedPersonalState,
  intersectTeamPermissions,
  validateTeamModelDestination,
  type TeamExecutionManifest,
  type TeamIsolatedRunSnapshot,
  type TeamPreviewManifestParams,
  type TeamRunHold,
  type TeamStartRunParams,
  type TeamToolConfirmationRequest,
} from '@shared/team-isolation'
import type { RunHost } from './run'

const refuse = (code: PortError['code'], message: string): never => {
  // A port gives its errors as plain objects.
  throw { code, message } satisfies PortError
}

export function testProvider(changes: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: 'own-models',
    name: 'Own models',
    endpoints: { chat: 'https://models.shanque.example/v1' },
    authKind: 'bearer',
    headers: {},
    key: { set: true, last4: '1234' },
    models: [{ id: 'coder', contextWindow: null, price: null, enabled: true, source: 'custom' }],
    ...changes,
  } as ModelProvider
}

export class FakeHost {
  /** What was asked, in order. */
  readonly asked: Array<{ method: string; params: unknown }> = []
  readonly runs = new Map<string, TeamIsolatedRunSnapshot>()
  readonly missingWorktrees = new Set<string>()
  readonly holds: TeamRunHold[] = []
  providers = [testProvider()]
  platform: Platform = 'linux'
  dirtyFiles: string[] = []
  /** Whether all of a run is seen to be gone once it is ended. */
  dies = true
  trashFailed = false
  counts = { ignoredFiles: 0, otherCommits: 0, stashCount: 0 }
  /** Runs before a request is served. */
  before: (method: string) => Promise<void> = async () => {}
  private readonly revoked = new Set<string>()
  private listener: { onEvent: (event: HostEvent) => void; onClose: () => void } | null = null

  readonly connect = (onEvent: (event: HostEvent) => void, onClose: () => void): RunHost => {
    const listener = { onEvent, onClose }
    this.listener = listener
    return {
      request: async (method, params) => {
        if (this.listener !== listener) refuse('host_restarted', 'The agent host stopped')
        this.asked.push({ method, params: structuredClone(params) })
        await this.before(method)
        return structuredClone(await this.serve(method, params as never)) as never
      },
    }
  }

  /** The host goes away, and its runs with it. */
  crash(): void {
    const listener = this.listener
    this.listener = null
    this.runs.clear()
    listener?.onClose()
  }
  did(method: string): unknown[] {
    return this.asked.filter((a) => a.method === `teamIsolation.${method}`).map((a) => a.params)
  }
  get run(): TeamIsolatedRunSnapshot {
    return [...this.runs.values()].at(-1)!
  }

  /** The agent is done, or cannot go on. */
  end(status: 'completed' | 'failed'): void {
    this.change(this.run, { status, processesGone: this.dies, endedAt: 1 })
  }
  /** A tool wants to be allowed. */
  want(requestId: string): void {
    const { run } = this
    const pendingConfirmations = [
      ...run.pendingConfirmations,
      { requestId, runId: run.runId, command: 'pnpm test' } as TeamToolConfirmationRequest,
    ]
    this.change(run, { status: 'awaiting_confirmation', pendingConfirmations })
  }

  private change(run: TeamIsolatedRunSnapshot, changes: Partial<TeamIsolatedRunSnapshot>) {
    Object.assign(run, changes)
    this.listener?.onEvent({ type: 'teamIsolation.changed', run: structuredClone(run) })
    return run
  }

  private serve(method: string, params: never): unknown {
    const { runId } = (params ?? {}) as { runId: string }
    const known = () => this.runs.get(runId) ?? refuse('not_found', 'Unknown run')
    switch (method.replace('teamIsolation.', '')) {
      case 'providers.list':
        return this.providers
      case 'checkSupport':
        return this.support()
      case 'previewManifest':
        return this.manifest(params)
      case 'startRun':
        return this.start(params)
      case 'getRun':
        return this.runs.get(runId) ?? null
      case 'hold':
        known()
        this.holds.push((params as { hold: TeamRunHold }).hold)
        return known()
      case 'answerToolConfirmation': {
        const { requestId, decision } = params as { requestId: string; decision: string }
        if (this.holds.at(-1) !== 'none' && this.holds.length && decision === 'allow_once')
          refuse('conflict', 'On hold')
        const left = known().pendingConfirmations.filter((c) => c.requestId !== requestId)
        if (left.length === known().pendingConfirmations.length) refuse('not_found', 'Settled')
        const status = left.length ? 'awaiting_confirmation' : 'running'
        const action =
          decision === 'allow_once' ? 'tool_confirmation_allowed' : 'tool_confirmation_rejected'
        const audit = [...known().audit, { requestId, action, at: 12 } as const]
        return this.change(known(), { status, pendingConfirmations: left, audit })
      }
      case 'revoke': {
        const { target } = params as { target: { runId: string } }
        this.revoked.add(target.runId)
        const run = this.runs.get(target.runId)
        const processesGone = run?.processesGone || this.dies
        const ended = { processesGone, endedAt: 1, pendingConfirmations: [] }
        if (run) this.change(run, { status: 'revoked', ...ended })
        return { revokedRunIds: run ? [target.runId] : [], verifiedDead: processesGone }
      }
      case 'inspectWorktree': {
        if (this.missingWorktrees.has(runId)) {
          return {
            ...{ runId, branch: '', baseCommit: '', exists: false },
            ...{ headCommit: null, dirtyFiles: [], aheadCommits: 0 },
          }
        }
        const { branch, baseCommit } = known().manifest.repository
        const { dirtyFiles } = this
        const headCommit = baseCommit
        return {
          runId,
          branch,
          baseCommit,
          exists: true,
          dirtyFiles,
          aheadCommits: 0,
          headCommit,
          ...this.counts,
        }
      }
      case 'openWorktree':
        return void known()
      case 'cleanupWorktree': {
        if (this.trashFailed) return { removed: false, reason: 'trash_failed' }
        // One that it does not know can only have been left by a host before it.
        const run = this.runs.get(runId)
        if (run && !run.processesGone) refuse('conflict', 'Stop the run first')
        if (run) this.change(run, { worktreePreserved: false })
        return { removed: true }
      }
      case 'lockWorktree':
        if (this.runs.get(runId)?.endedAt === null) refuse('conflict', 'Stop the run first')
        return undefined
      default:
        return refuse('unknown_method', method)
    }
  }

  private support(params?: TeamPreviewManifestParams) {
    return evaluateTeamExecutionSupport({
      platform: this.platform,
      harnessId: 'pi',
      sandboxBackend: 'linux-bwrap',
      ...(params
        ? {
            teamPolicy: params.teamPolicy,
            modelDestination: params.modelDestination,
            effectivePermissions: this.permissions(params),
          }
        : {}),
    })
  }
  private permissions({ teamPolicy, projectRole, userChoice }: TeamPreviewManifestParams) {
    return intersectTeamPermissions({
      ...{ teamPolicy, projectRole, userChoice },
      adapterMaxLevel: 'commands',
    })
  }

  private manifest(params: TeamPreviewManifestParams): TeamExecutionManifest {
    const { scope, boundRepoId, expectedRemoteUrl, baseCommit, skills, prompts } = params
    const model = validateTeamModelDestination(params.modelDestination, params.teamPolicy)
    return {
      schemaVersion: 1,
      scope,
      compatibility: this.support(params),
      repository: {
        ...{ boundRepoId, expectedRemoteUrl, baseCommit },
        ...{ branch: `task/${scope.attempt}`, worktreeMode: 'isolated_clone' },
        ...{ workspaceReadOnly: false, repoInstructions: [] },
      },
      skills: (skills ?? []).map(({ id, name, version, filename, sha256 }) => ({
        ...{ id, name, version, filename, sha256 },
        ...{ source: 'team_approved', format: 'plain_text' },
      })),
      prompts: (prompts ?? []).map(({ id, name, version, sha256 }) => ({
        ...{ id, name, version, sha256, source: 'team_approved' },
      })),
      mcpServers: [],
      modelDestination: model.ok ? model.view : null,
      permissions: this.permissions(params),
      excludedPersonal: excludedPersonalState(),
      visibility: {
        fullTranscriptVisibility: 'local_only',
        publishedSummaryVisibility: 'project_members',
      },
    }
  }

  private start(params: TeamStartRunParams): TeamIsolatedRunSnapshot {
    const runId = params.runId!
    if (this.revoked.has(runId)) refuse('forbidden', 'The run was revoked')
    const manifest = this.manifest(params)
    if (!manifest.compatibility.supported) refuse('unsupported', 'Not here')
    const run: TeamIsolatedRunSnapshot = {
      ...{ runId, status: 'running', manifest, createdAt: 1, updatedAt: 1, endedAt: null },
      ...{ pendingConfirmations: [], audit: [], worktreePreserved: true, processesGone: false },
      ...{ stopReason: null, revocationReason: null, error: null },
    }
    this.runs.set(runId, run)
    return this.change(run, {})
  }
}
