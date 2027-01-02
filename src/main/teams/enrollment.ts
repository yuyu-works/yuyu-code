import { ProtocolError } from '@shared/team-crypto/cbor'
import { manager as isTeamManager, type State } from '@shared/team-crypto/chain'
import {
  confirmCode,
  fingerprint,
  safetyCode,
  verifyEnrollment,
} from '@shared/team-crypto/identity'
import { deviceID } from '@shared/team-crypto/suite'
import {
  bytesToUuid,
  fromBase64,
  type TeamDetailSnapshot,
  type TeamMemberRecord,
  type TeamSasChallengeView,
  type TeamProjectSummary,
  type TeamsApi,
} from '@shared/teams'
import type {
  TeamHttpClient,
  WireDeviceRequest,
  WireDeviceRequestDetail,
  WireInviteRecord,
} from './http'
import type { TeamTransportContext } from './manager'
import type { StoredPendingEnrollment, StoredTeamSecrets } from './storage'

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

/**
 * The open invite that a request came of, if it was one, and the project that the invite is for.
 * What this computer kept of a personal invite that it sent counts. Of any other invite there is
 * only the server's word, so whoever approves has to see the project first.
 */
export function inviteOf(
  secrets: StoredTeamSecrets | null,
  invites: readonly WireInviteRecord[],
  { accountId, inviteId }: Pick<WireDeviceRequest, 'accountId' | 'inviteId'>,
): { open: WireInviteRecord | undefined; projectId: string | null } {
  const sent = inviteId ? secrets?.inviteSecrets[inviteId] : undefined
  if (sent?.targetAccountId === accountId) {
    return { open: undefined, projectId: sent.projectId ?? null }
  }
  const open = invites.find(
    (row) => !row.accountId && (row.id === inviteId || row.claimedBy === accountId),
  )
  return { open, projectId: open?.projectId ?? null }
}

/**
 * A saved invitation alone does not prove acceptance. Check the roster only for a possible gap.
 * `listed`: whether the members and projects of this pass came. Without them no roster is asked for.
 */
export async function notePendingInvitees(
  {
    http,
    secrets,
    last,
    restoring,
  }: {
    http: TeamHttpClient
    secrets: StoredTeamSecrets | null
    last: TeamDetailSnapshot | null
    restoring: boolean
  },
  projects: TeamProjectSummary[],
  members: TeamMemberRecord[],
  listed: boolean,
) {
  if (!secrets || restoring) return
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
    const roster = listed && (await http.listProjectMembers(project.teamId, project.projectId))
    if (!roster || !roster.ok) {
      const known = last?.projects.find((p) => p.projectId === project.projectId)?.pendingInvitees
      const pending = known?.filter((id) => missing.some((m) => m.accountId === id))
      if (pending?.length) project.pendingInvitees = pending
      project.pendingInviteesUnread = true
      continue
    }
    const pending = missing.filter((m) =>
      roster.data.members.some((p) => p.accountId === m.accountId),
    )
    if (pending.length) project.pendingInvitees = pending.map((m) => m.accountId)
  }
}

/** The last live check can reject a typo, never authorize a device. Always re-read before approval. */
export function mismatchedGroups(
  ctx: TeamTransportContext,
  secrets: StoredTeamSecrets,
  wire: WireDeviceRequestDetail,
  params: Parameters<TeamsApi['approveDeviceRequest']>[0],
  now: number,
): boolean {
  const device = secrets.device
  const local = secrets.approverChallenges[params.requestId]
  const mine = wire.challenges.find((c) => c.approverDeviceId === device?.deviceId)
  if (
    !device ||
    !local ||
    !mine ||
    !wire.revealedNonce ||
    wire.status !== 'pending' ||
    wire.requestId !== params.requestId ||
    !(Date.parse(mine.expiresAt) > now) ||
    !(Date.parse(wire.expiresAt) > now) ||
    (params.method === 'own-sas') !== (ctx.accountId === wire.accountId)
  )
    return false
  let expected: string
  try {
    const request = readEnrollment(ctx, params.teamId, wire)
    expected = safetyCode(
      request,
      fromBase64(wire.revealedNonce),
      { sign: fromBase64(device.signB64), kem: fromBase64(device.kemB64) },
      fromBase64(local.approverNonceB64),
      fromBase64(mine.nonce),
    )
  } catch {
    return false
  }
  try {
    confirmCode(expected, params.confirmedSafetyCodeGroups ?? [])
    return false
  } catch {
    return true
  }
}

/** The check that this computer has locked, from what it saved of it. */
export function lockedChallenge(pe: StoredPendingEnrollment): TeamSasChallengeView | null {
  const { lockedApproverDeviceId, lockedApproverNonceB64, lockedCheck } = pe
  const { lockedApproverSignB64, lockedApproverKemB64 } = pe
  if (!lockedCheck || !lockedApproverDeviceId || !lockedApproverNonceB64) return null
  if (!lockedApproverSignB64 || !lockedApproverKemB64) return null
  return {
    approverAccountId: lockedCheck.approverAccountId,
    approverName: lockedCheck.approverName,
    approverDeviceId: lockedApproverDeviceId,
    approverFingerprint: fingerprint({
      sign: fromBase64(lockedApproverSignB64),
      kem: fromBase64(lockedApproverKemB64),
    }),
    nonceBase64: lockedApproverNonceB64,
    expiresAt: lockedCheck.expiresAt,
  }
}

/** Posting a challenge changes just the request the user is already looking at. */
export function challengeStarted(
  detail: TeamDetailSnapshot,
  wire: WireDeviceRequest,
  expiresAt: string,
) {
  const request = detail.enrollmentRequests.find((r) => r.requestId === wire.requestId)
  if (
    !request ||
    request.deviceId !== wire.deviceId ||
    request.accountId !== wire.accountId ||
    request.approverChallengeSent
  )
    return null
  const started = { ...request, approverChallengeSent: true, checkExpiresAt: expiresAt }
  return {
    ...detail,
    enrollmentRequests: detail.enrollmentRequests.map((r) => (r === request ? started : r)),
  }
}

/** A finished check must no longer keep the members page from polling for new requests. */
export function withoutRequest(detail: TeamDetailSnapshot, requestId: string) {
  const enrollmentRequests = detail.enrollmentRequests.filter((r) => r.requestId !== requestId)
  if (enrollmentRequests.length === detail.enrollmentRequests.length) return null
  return {
    ...detail,
    enrollmentRequests,
    summary: { ...detail.summary, pendingApprovalsCount: enrollmentRequests.length },
  }
}
