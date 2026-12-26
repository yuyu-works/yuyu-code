import { ProtocolError } from '@shared/team-crypto/cbor'
import { manager as isTeamManager, type State } from '@shared/team-crypto/chain'
import { verifyEnrollment } from '@shared/team-crypto/identity'
import { deviceID } from '@shared/team-crypto/suite'
import { bytesToUuid, fromBase64, type TeamsApi } from '@shared/teams'
import type { WireDeviceRequest } from './http'
import type { TeamTransportContext } from './manager'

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
