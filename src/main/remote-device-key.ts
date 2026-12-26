import { importKeyPair } from '@shared/remote/noise'
import { deviceId } from '@shared/remote/device'
import type { RemoteHostDeps } from './remote-host'
import { DeviceKeyDecryptionError, type RemoteIdentity } from './remote-identity'

export type DeviceKeyResult = 'recovered' | 'reset' | 'failed' | DeviceKeyDecryptionError

/** Read platform information before changing the key. A failed platform
 * lookup must never leave a half-loaded identity or authorize a reset. */
export async function readOutboundDevice(
  deps: RemoteHostDeps,
  active?: () => boolean,
  approved?: DeviceKeyDecryptionError,
): Promise<{ identity: RemoteIdentity; platform: string; reset: boolean }> {
  const platform = await deps.devicePlatform()
  try {
    return { identity: await deps.deviceKey(!!active), platform, reset: false }
  } catch (error) {
    if (
      !(error instanceof DeviceKeyDecryptionError) ||
      !approved ||
      !active ||
      !active() ||
      !deps.resetDeviceKey
    )
      throw error
    const identity = await deps.resetDeviceKey(approved, active)
    return { identity, platform, reset: true }
  }
}

export async function deriveDeviceId(privateKeyBase64: string): Promise<string | null> {
  try {
    const raw = Buffer.from(privateKeyBase64, 'base64')
    if (raw.length !== 32) return null
    const pair = await importKeyPair(raw)
    return await deviceId(pair.publicKey)
  } catch {
    return null
  }
}
