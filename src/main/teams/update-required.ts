import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { isTeamUpdateBody } from '@shared/hosted-team-gate'
import type { TeamDetailSnapshot, TeamsSnapshot, TeamSummary } from '@shared/teams'
import type { TeamFailure } from './failures'
import type { TeamHttpClient, TeamHttpResult, WireTeamSummary } from './http'
import type { LocalTeam, TeamAccount, TeamAccountContext, TeamManagerOptions } from './manager'
import { currentSync, sameAccount, type TeamSyncs } from './sync-scope'
import { sameMembership } from './sync-detail'

export const updateFailure = { ok: false, code: 'client_upgrade_required' } as const

/** The restore probe has no team ID on the wire and shares the creation endpoint. */
export const restoreProbe = new AsyncLocalStorage<string>()

export function needsUpdate(reply: TeamHttpResult<unknown>): boolean {
  return (
    !reply.ok && reply.fromServer && reply.status === 426 && reply.errorCode === updateFailure.code
  )
}

/** Even an optional read must stop this pass before it can replace the offline copy. */
export class TeamUpdateRequired extends Error {}

export function checkedRead<T>(reply: TeamHttpResult<T>): TeamHttpResult<T> {
  if (needsUpdate(reply)) throw new TeamUpdateRequired()
  return reply
}

/** Preview and claim can precede a verified team ID. Never keep the invitation itself. */
function invitationId(path: string, body: unknown): string | undefined {
  if (!path.startsWith('/api/v1/team-invites/') || typeof body !== 'string') return
  const { token } = JSON.parse(body) as { token?: unknown }
  if (typeof token === 'string') return 'invite-' + createHash('sha256').update(token).digest('hex')
}

interface TeamViews {
  details: ReadonlyMap<string, TeamDetailSnapshot>
  forgetHandoffs(id: string): void
  changed(): void
  readSaved(account: TeamAccount, id: string): Promise<LocalTeam>
  offline(account: TeamAccount, id: string, local: LocalTeam): TeamDetailSnapshot
  show(detail: TeamDetailSnapshot): void
}

interface Pause {
  account: TeamAccount
  teams: Set<string>
  list: boolean
}

/** Memory only. The updated app starts with a fresh manager and the same verified data. */
export class TeamUpdates {
  private readonly pauses = new Map<string, Pause>()

  constructor(
    private readonly syncs: TeamSyncs,
    private readonly views: TeamViews,
  ) {}

  /** Whether time alone may bring what could not be read of a team. */
  needsRetry({ connection, deviceNotAllowed }: TeamSummary): boolean {
    return !deviceNotAllowed && (connection === 'offline' || connection === 'partial')
  }

  /** Check for an update again when the retry timer fires. */
  canRetry(summary: TeamSummary): boolean {
    const account = this.syncs.find(summary.instanceId)
    return this.needsRetry(summary) && !(account && this.required(account, summary.teamId))
  }

  /** On first open there may be no previous snapshot for the notice. */
  async showNotice(
    account: TeamAccount,
    teamId: string,
    listed?: readonly WireTeamSummary[] | null,
  ): Promise<TeamFailure> {
    if (this.views.details.has(teamId)) return updateFailure
    const row = listed?.find((team) => team.id === teamId)
    const local = await this.views.readSaved(account, teamId)
    if (!currentSync()) return { ok: false, code: 'unauthorized' }
    // Creation or enrollment can finish before the first list is available.
    const known =
      row ||
      local.localState.teamChain.length ||
      local.secrets?.pendingEnrollment ||
      local.localState.lockState.level === 'alarm'
    if (known && !local.localState.leftVoluntarily) {
      const detail = this.views.offline(account, teamId, local)
      if (row && !local.localState.cachedTeamName) detail.summary.name = row.name
      this.views.show(detail)
    }
    return updateFailure
  }

  forget(storageKey: string): void {
    for (const [id, pause] of this.pauses) {
      if (pause.account.storageKey === storageKey) this.pauses.delete(id)
    }
  }

  accountsChanged(accounts: readonly TeamAccount[]): void {
    for (const [id, pause] of this.pauses) {
      if (!accounts.some((a) => a.access !== 'signed-out' && sameAccount(a, pause.account))) {
        this.pauses.delete(id)
      }
    }
  }

  /** A sign-in can reuse the same account, server and directory while a request is pending. */
  private session(account: TeamAccount): Pause {
    const previous = this.pauses.get(account.instanceId)
    if (previous && sameAccount(account, previous.account)) return previous
    const pause = { account: { ...account }, teams: new Set<string>(), list: false }
    this.pauses.set(account.instanceId, pause)
    return pause
  }

  currentLogin(account: TeamAccount): () => boolean {
    const login = this.session(account)
    return () => this.pauses.get(account.instanceId) === login
  }

  /** Wait for the other read before acting on an update from the list. */
  listAlongsideHistory(http: TeamHttpClient) {
    return http.listTeams().then(
      (res) => (res.ok ? res.data.teams : null),
      (error: unknown) => {
        if (error instanceof TeamUpdateRequired) return null
        throw error
      },
    )
  }

  listRequired(instanceId: string): boolean {
    const account = this.syncs.find(instanceId)
    return !!account && this.required(account)
  }

  required(account: TeamAccountContext, id?: string): boolean {
    const pause = this.pauses.get(account.instanceId)
    return (
      !!pause &&
      sameAccount(account, pause.account) &&
      (pause.list || (!!id && pause.teams.has(id)))
    )
  }

  require(instanceId: string, id?: string): void {
    const account = this.syncs.find(instanceId)
    if (!account || this.required(account, id)) return
    const pause = this.session(account)
    if (id) pause.teams.add(id)
    else pause.list = true
    for (const { summary } of this.views.details.values()) {
      if ((!id || summary.teamId === id) && sameMembership(summary, account)) {
        this.views.forgetHandoffs(summary.teamId)
      }
    }
    this.views.changed()
  }

  /** Decorate only the IPC snapshot. Never persist a version-specific state or change a lock. */
  snapshot(snapshot: TeamsSnapshot): TeamsSnapshot {
    for (const [instanceId, { account, teams, list }] of this.pauses) {
      if (!list && !teams.size) continue
      const current = this.syncs.find(instanceId)
      if (!current || !sameAccount(current, account)) continue
      if (list) snapshot.teamLists[instanceId] = 'update-required'
      if (teams.has('create')) (snapshot.creationUpdates ??= []).push(instanceId)
      snapshot.teams = snapshot.teams.map((summary) => {
        const { teamId } = summary
        if ((!list && !teams.has(teamId)) || !sameMembership(summary, account)) return summary
        const paused = {
          ...summary,
          connection: 'offline' as const,
          membersCurrent: false,
          updateRequired: true as const,
        }
        snapshot.byTeamId[teamId] = { ...snapshot.byTeamId[teamId]!, summary: paused }
        return paused
      })
    }
    return snapshot
  }

  /** All clients for this account, including background handoffs and task polling, share the pause. */
  wrap(resolve: TeamManagerOptions['resolveTransport']): TeamManagerOptions['resolveTransport'] {
    return async (instanceId) => {
      const account = this.syncs.find(instanceId)
      const current = account && this.currentLogin(account)
      const ctx = await resolve(instanceId)
      if (!ctx || !account || !sameAccount(ctx, account)) return ctx
      const scope = this.syncs.capture(account)
      return {
        ...ctx,
        fetcher: async (url, init) => {
          const path = new URL(url).pathname
          const post = path === '/api/v1/teams' && init?.method === 'POST'
          const id = post
            ? (restoreProbe.getStore() ?? 'create')
            : (/^\/api\/v1\/teams\/([^/]+)\//.exec(path)?.[1] ?? invitationId(path, init?.body))
          const list = path === '/api/v1/teams' && init?.method === 'GET'
          // A one-shot report belongs to an already completed local check.
          if (
            (id || path === '/api/v1/teams') &&
            !path.endsWith('/security-alarms') &&
            this.required(ctx, id)
          ) {
            return Response.json({ error: updateFailure.code }, { status: 426 })
          }
          const response = await ctx.fetcher(url, init)
          if (response.status === 426 && (id || list)) {
            const body = await response
              .clone()
              .json()
              .catch(() => null)
            if (isTeamUpdateBody(body) && current?.() && scope.current() && currentSync()) {
              this.require(instanceId, id)
            }
          }
          return response
        },
      }
    }
  }
}
