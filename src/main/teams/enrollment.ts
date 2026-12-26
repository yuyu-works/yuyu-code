import { ProtocolError } from '@shared/team-crypto/cbor'
import { verifyEnrollment } from '@shared/team-crypto/identity'
import { deviceID } from '@shared/team-crypto/suite'
import { bytesToUuid, fromBase64 } from '@shared/teams'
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
