import { ProtocolError } from '@shared/team-crypto/cbor'
import { manager as isTeamManager, type State } from '@shared/team-crypto/chain'
import { verifyEnrollment } from '@shared/team-crypto/identity'
import { deviceID } from '@shared/team-crypto/suite'
import {
  bytesToUuid,
  fromBase64,
  type TeamMemberRecord,
  type TeamProjectSummary,
  type TeamsApi,
} from '@shared/teams'
import type { TeamHttpClient, WireDeviceRequest, WireInviteRecord } from './http'
import type { TeamTransportContext } from './manager'
import type { StoredTeamSecrets } from './storage'

/** A request's own signed words. The server only passes them on, so what it adds must agree. */
export function readEnrollment(ctx: TeamTransportContext, teamId: string, wire: WireDeviceRequest) {
  const request = verifyEnrollment({
    body: fromBase64(wire.body),
    signature: fromBase64(wire.signature),
  })
  const same =
    bytesToUuid(request.instance) === ctx.instanceUuid &&
    bytesToUuid(request.team) === teamId &&
    bytesToUuid(request.request) === wire.requestId &&
    bytesToUuid(request.account) === wire.accountId &&
    bytesToUuid(deviceID(request)) === wire.deviceId
  if (!same) throw new ProtocolError('invalid_object')
  return request
}

function hasActiveDevice(state: State, accountHex: string): boolean {
  return [...state.devices.values()].some(
    (d) => !d.revoked && d.kind <= 2 && d.account === accountHex,
  )
}

type ApprovalMethod = Parameters<TeamsApi['approveDeviceRequest']>[0]['method']

/** Check who can approve the request before looking up another member's devices. */
export function approvalError(
  state: State,
  actor: string,
  target: string,
  method: ApprovalMethod,
): 'unauthorized' | 'member_has_device' | null {
  if (method === 'own-qr' || method === 'own-sas') {
    return actor === target && hasActiveDevice(state, target) ? null : 'unauthorized'
  }
  if (actor === target || !isTeamManager(state, actor) || target === state.owner) {
    return 'unauthorized'
  }
  if (!hasActiveDevice(state, target)) return null
  return method === 'admin-sas' ? 'member_has_device' : 'unauthorized'
}

/** Retrying an expired request loses its invite ID. Recover only the project, never link approval. */
export function inviteOf(
  secrets: StoredTeamSecrets | null,
  invites: readonly WireInviteRecord[],
  { accountId, inviteId }: Pick<WireDeviceRequest, 'accountId' | 'inviteId'>,
  projects: readonly TeamProjectSummary[],
): { open?: WireInviteRecord; projectId: string | null; recovered?: string } {
  const sent = inviteId ? secrets?.inviteSecrets[inviteId] : undefined
  if (sent?.targetAccountId === accountId) return { projectId: sent.projectId ?? null }
  if (!inviteId && secrets) {
    const recent = Object.entries(secrets.inviteSecrets)
      .filter(([, i]) => i.targetAccountId === accountId && i.projectId)
      .sort(([, a], [, b]) => b.createdAt - a.createdAt)
    for (const [id, { projectId }] of recent) {
      const project = projects.find((p) => p.projectId === projectId)
      if (project && !project.members.some((m) => m.accountId === accountId)) {
        return { projectId: project.projectId, recovered: id }
      }
    }
  }
  const open = invites.find(
    (row) => !row.accountId && (row.id === inviteId || row.claimedBy === accountId),
  )
  return { open, projectId: open?.projectId ?? null }
}

/** A saved invitation alone does not prove acceptance. Check the roster only for a possible gap. */
export async function notePendingInvitees(
  http: TeamHttpClient,
  secrets: StoredTeamSecrets,
  projects: TeamProjectSummary[],
  members: TeamMemberRecord[],
) {
  for (const project of projects) {
    if (project.myRole !== 'lead' || project.writesPaused || project.lockState.level !== 'none')
      continue
    const invited = Object.values(secrets.inviteSecrets)
      .filter((i) => i.projectId === project.projectId)
      .map((i) => i.targetAccountId)
    const missing = members.filter(
      (m) =>
        invited.includes(m.accountId) &&
        m.status === 'active' &&
        !m.projectIds.includes(project.projectId),
    )
    if (!missing.length) continue
    const roster = await http.listProjectMembers(project.teamId, project.projectId)
    if (!roster.ok) continue
    const pending = missing.filter((m) =>
      roster.data.members.some((p) => p.accountId === m.accountId),
    )
    if (pending.length) project.pendingInvitees = pending.map((m) => m.accountId)
  }
}
