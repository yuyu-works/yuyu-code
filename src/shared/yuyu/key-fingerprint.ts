// How a computer's key is written for people to compare, the same on the desktop and both phones:
// the first 8 bytes of its SHA-256 as 4 groups of hex, `967e be35 961d 9404`.

import { DEVICE_ID, deviceId } from '../remote/device'

const SHOWN_DIGITS = 16

/** The fingerprint in a computer's id, which holds its key's SHA-256; empty when it is not one. */
export function fingerprintText(id: string): string {
  return DEVICE_ID.test(id) ? id.slice(0, SHOWN_DIGITS).match(/.{4}/g)!.join(' ') : ''
}

/** The fingerprint of an X25519 public key. */
export async function keyFingerprint(publicKey: Uint8Array): Promise<string> {
  return fingerprintText(await deviceId(publicKey))
}
