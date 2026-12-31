import { fromBase64, toBase64, type SigningDevice } from '@shared/teams'
import type { StoredTeamDeviceKey } from './storage'

export function toSigningDevice(stored: StoredTeamDeviceKey): SigningDevice {
  return {
    seed: fromBase64(stored.seedB64),
    secret: fromBase64(stored.secretB64),
    sign: fromBase64(stored.signB64),
    kem: fromBase64(stored.kemB64),
  }
}

export function envelopeMapToWire(
  map: Map<string, Uint8Array>,
): Array<{ deviceId: string; envelope: string }> {
  return [...map.entries()].map(([deviceId, env]) => ({
    deviceId,
    envelope: toBase64(env),
  }))
}

export function encodeEnvelopeJson(commit: { body: Uint8Array; signature: Uint8Array }) {
  return {
    body: toBase64(commit.body),
    signature: toBase64(commit.signature),
  }
}
