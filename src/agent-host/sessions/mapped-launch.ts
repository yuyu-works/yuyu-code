import type { AgentId, Patch } from '@shared/thread'
import type { AgentRuntime } from '../agent-manager/deps'
import type {
  AgentConnection,
  OpenedSession,
  PermissionAnswer,
  PermissionRequest,
  SessionOptions,
  SessionSetup,
} from '../connection'
import { MappedDriveResolver, type ResolvedLaunchPath } from '../mapped-paths'
import { CONTEXT_REPORT, runReport } from '../reports'
import type { SessionRecord, WorktreeRecord } from '../storage'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'
import { SessionMappedCwd } from './mapped-cwd'
import { isPastRequest } from './past-requests'
import { removedWhileStarting, routineStartCancelled } from './start-cancelled'
import { workDir } from './worktree-records'

interface LaunchHost {
  readonly deps: SessionManagerDeps
  readonly live: ReadonlyMap<string, Live>
  readonly records: ReadonlyMap<string, SessionRecord>
  nextId(live: Live): string
  emit(live: Live, patches: readonly Patch[]): void
  save(live: Live): void
}

interface LaunchOptions {
  launch: ResolvedLaunchPath
  attach: SessionOptions
}

/** Uses the verified drive for the agent while the manager keeps the canonical project identity. */
export class MappedSessionLaunch extends SessionMappedCwd {
  constructor(private readonly host: LaunchHost) {
    const { deps } = host
    super({
      platform: deps.platform,
      resolver:
        deps.mappedDriveResolver ??
        new MappedDriveResolver({ platform: deps.platform, realpath: deps.realpath }),
      preferredRoots: (projectPath) => deps.projects.mappedDriveRoots?.(projectPath) ?? [],
      ...(deps.hasClaudeInstructions ? { hasClaudeInstructions: deps.hasClaudeInstructions } : {}),
    })
  }

  extraRoots(record: SessionRecord, roots: readonly string[]): Promise<string[]> {
    return this.resolveAdditionalDirectories(roots, record.projectOwner ?? record.projectPath)
  }

  async probeOptions(
    record: SessionRecord,
    connection: AgentConnection,
    canonicalCwd: string,
  ): Promise<OpenedSession> {
    const cwd = await this.resolveProbeCwd(canonicalCwd, record.projectOwner ?? record.projectPath)
    return connection.newSession(cwd, { hidden: 'options' })
  }

  /** Each attempt verifies its own path. Only the caller knows which attempt was adopted. */
  async openNew(
    live: Live,
    connection: AgentConnection,
    canonicalCwd: string,
    options: SessionOptions,
    gone?: () => boolean,
    aborted?: () => boolean,
  ): Promise<LaunchOptions & { setup: OpenedSession }> {
    const check = (): void => {
      if (gone?.()) throw removedWhileStarting()
      if (aborted?.()) throw routineStartCancelled()
    }
    check()
    const launch = await this.resolveForNew(live.record, canonicalCwd)
    check()
    const attach = this.withCanonicalCwd(options, canonicalCwd, launch.cwd)
    const setup = await connection.newSession(launch.cwd, attach)
    return { setup, attach, launch }
  }

  trackPrepared(agentId: AgentId, setup: OpenedSession, launch: ResolvedLaunchPath): void {
    this.host.deps.prepared?.add({ agentId, acpSessionId: setup.sessionId, cwd: launch.cwd })
  }

  async forFork(
    source: SessionRecord,
    own: WorktreeRecord | null,
    options: () => Promise<SessionOptions>,
  ): Promise<LaunchOptions> {
    const cwd = own ? (own.cwd ?? own.path) : workDir(source)
    const launch = await this.resolveForFork(source, cwd, Boolean(own))
    const attach = this.withCanonicalCwd(await options(), cwd, launch.cwd)
    return { launch, attach }
  }

  recordFork(record: SessionRecord, launch: ResolvedLaunchPath): void {
    if (launch.mapping) record.launchCwd = launch.cwd
    else delete record.launchCwd
  }

  async openExisting(
    live: Live,
    record: SessionRecord,
    canonicalCwd: string,
    attach: SessionOptions,
    open: (cwd: string, options: SessionOptions) => Promise<SessionSetup>,
  ): Promise<SessionSetup> {
    const launch = await this.resolveForExisting(record, canonicalCwd)
    const options = this.withCanonicalCwd(attach, canonicalCwd, launch.cwd)
    const setup = await open(launch.cwd, options)
    this.recordExistingLaunch(live, launch)
    return setup
  }

  resume(
    live: Live,
    record: SessionRecord,
    connection: AgentConnection,
    cwd: string,
    attach: SessionOptions,
  ): Promise<SessionSetup> {
    return this.openExisting(live, record, cwd, attach, (launchCwd, options) =>
      connection.resumeSession(record.acpSessionId, launchCwd, options),
    )
  }

  async contextOptions(
    record: SessionRecord,
    options: () => Promise<SessionOptions>,
  ): Promise<LaunchOptions> {
    const cwd = workDir(record)
    const launch = await this.resolveForExisting(record, cwd)
    const attach = this.withCanonicalCwd(await options(), cwd, launch.cwd)
    return { launch, attach }
  }

  async contextReport(
    record: SessionRecord,
    runtime: AgentRuntime,
    log: (message: string) => void,
  ): Promise<string[]> {
    const { connection } = runtime
    const canonicalCwd = workDir(record)
    const launch = await this.resolveForExisting(record, canonicalCwd)
    return runReport(
      runtime,
      async () =>
        (
          await connection.forkSession(record.acpSessionId, launch.cwd, {
            hidden: 'context',
            ...(launch.cwd !== canonicalCwd ? { canonicalCwd } : {}),
            ...(record.branchLeafId !== undefined ? { branchLeafId: record.branchLeafId } : {}),
          })
        ).sessionId,
      CONTEXT_REPORT,
      log,
    )
  }

  withVerifiedPermission(
    live: Live,
    request: PermissionRequest,
    signal: AbortSignal,
    proceed: (normalized: PermissionRequest) => Promise<PermissionAnswer>,
  ): Promise<PermissionAnswer> {
    const past = (): boolean => isPastRequest(live, request, this.host.live, this.host.records)
    if (past()) return Promise.resolve('cancelled')
    const finish = (): Promise<PermissionAnswer> => {
      const output = this.normalizeOutput(live, request.output)
      return proceed(output === request.output ? request : { ...request, output })
    }
    if (!this.needsPermissionVerify(live, request.output)) return finish()
    return this.verifyBeforePermission(live, request.output).then(() => {
      if (signal.aborted || past()) return 'cancelled'
      return finish()
    })
  }

  async maybeEmitClaudeUncNotice(live: Live): Promise<void> {
    const launchCwd = live.activeMappedDrive
      ? (live.record.launchCwd ?? workDir(live.record))
      : workDir(live.record)
    const hasStored =
      live.partial && this.host.deps.threads
        ? async (): Promise<boolean> => {
            const stored = await this.host.deps.threads!.byKind(live.id, 'notice').catch(() => null)
            return (stored?.entries ?? []).some(
              ({ entry }) =>
                entry.kind === 'notice' &&
                entry.noticeCopy?.kind === 'claude_unc_instructions_skipped',
            )
          }
        : undefined
    const patch = await this.claudeUncNoticePatch(
      live,
      launchCwd,
      () => this.host.nextId(live),
      hasStored,
    )
    if (!patch || live.closing || this.host.live.get(live.id) !== live) return
    this.host.emit(live, [patch])
    if (live.saved) this.host.save(live)
  }
}
