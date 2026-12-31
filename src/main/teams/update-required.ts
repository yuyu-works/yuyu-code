import { createHash } from 'node:crypto'
import { isTeamUpdateBody } from '@shared/hosted-team-gate'
import type { TeamsSnapshot } from '@shared/teams'
import type { TeamHttpResult } from './http'
import type { TeamAccount, TeamAccountContext, TeamManagerOptions } from './manager'
import { currentSync, sameAccount, type TeamSyncs } from './sync-scope'
import { sameMembership } from './sync-detail'

export const updateFailure = { ok: false, code: 'client_upgrade_required' } as const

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
    private readonly changed: (account: TeamAccount, id?: string) => void,
  ) {}

  forget(storageKey: string): void {
    for (const [id, pause] of this.pauses) {
      if (pause.account.storageKey === storageKey) this.pauses.delete(id)
    }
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
    let pause = this.pauses.get(instanceId)
    if (!pause || !sameAccount(account, pause.account)) {
      pause = { account: { ...account }, teams: new Set(), list: false }
      this.pauses.set(instanceId, pause)
    }
    if (id) pause.teams.add(id)
    else pause.list = true
    this.changed(account, id)
  }

  /** Decorate only the IPC snapshot. Never persist a version-specific state or change a lock. */
  snapshot(snapshot: TeamsSnapshot): TeamsSnapshot {
    for (const [instanceId, { account, teams, list }] of this.pauses) {
      const current = this.syncs.find(instanceId)
      if (!current || !sameAccount(current, account)) continue
      if (list) snapshot.teamLists[instanceId] = 'update-required'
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
      const ctx = await resolve(instanceId)
      const account = this.syncs.find(instanceId)
      if (!ctx || !account || !sameAccount(ctx, account)) return ctx
      const scope = this.syncs.capture(account)
      return {
        ...ctx,
        fetcher: async (url, init) => {
          const path = new URL(url).pathname
          const id =
            /^\/api\/v1\/teams\/([^/]+)\//.exec(path)?.[1] ?? invitationId(path, init?.body)
          const list = path === '/api/v1/teams' && init?.method === 'GET'
          if ((id || path === '/api/v1/teams') && this.required(ctx, id)) {
            return Response.json({ error: updateFailure.code }, { status: 426 })
          }
          const response = await ctx.fetcher(url, init)
          if (response.status === 426 && (id || list)) {
            const body = await response
              .clone()
              .json()
              .catch(() => null)
            if (isTeamUpdateBody(body) && scope.current() && currentSync()) {
              this.require(instanceId, id)
            }
          }
          return response
        },
      }
    }
  }
}
