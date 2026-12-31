import { importKeyPair } from '@shared/remote/noise'
import { deviceId } from '@shared/remote/device'
import type { RemoteHostDeps } from './remote-host'
import { createLogger } from './log'
import {
  DeviceKeyCreationError,
  DeviceKeyDecryptionError,
  loadDeviceKey,
  resetDeviceKey,
  type IdentityCipher,
  type RemoteIdentity,
} from './remote-identity'

const log = createLogger('remote-host')

export function deviceKeyStore(
  dir: string,
  cipher: IdentityCipher,
): Pick<RemoteHostDeps, 'deviceKey' | 'resetDeviceKey'> {
  let creating = false
  return {
    deviceKey: async (retry) => {
      const resume = retry && creating
      creating = false
      try {
        return await loadDeviceKey(dir, cipher, resume ? 'first-use' : retry)
      } catch (error) {
        creating = error instanceof DeviceKeyCreationError
        throw error
      }
    },
    resetDeviceKey: (failure, active) => resetDeviceKey(dir, cipher, failure, active),
  }
}

export type DeviceKeyResult = 'recovered' | 'reset' | 'failed' | DeviceKeyDecryptionError

export class OutboundDevice {
  identity: RemoteIdentity | null = null
  id: string | null = null
  platform = ''
  failure: DeviceKeyDecryptionError | true | null = null
  private loading: Promise<DeviceKeyResult> | null = null
  private generation = 0
  private failedAt = -1

  constructor(private readonly deps: RemoteHostDeps) {}

  async load(): Promise<RemoteIdentity | null> {
    if (!this.identity && !this.failure) {
      this.loading ??= this.read().finally(() => {
        this.loading = null
      })
      await this.loading
    }
    return this.identity
  }

  invalidateApproval(): void {
    this.generation++
  }

  async recover(
    active: () => boolean,
    approved?: DeviceKeyDecryptionError,
  ): Promise<DeviceKeyResult> {
    const generation = this.generation
    const current = () => generation === this.generation && active()
    if (!current() || !this.failure) return 'failed'
    if (approved && (approved !== this.failure || generation !== this.failedAt)) return 'failed'
    return this.read(current, approved)
  }

  private async read(
    active?: () => boolean,
    approved?: DeviceKeyDecryptionError,
  ): Promise<DeviceKeyResult> {
    const generation = this.generation
    try {
      const { identity, platform, reset } = await readOutboundDevice(this.deps, active, approved)
      this.id = await deriveDeviceId(identity.privateKey)
      this.identity = identity
      this.platform = platform
      this.failure = null
      return reset ? 'reset' : 'recovered'
    } catch (error) {
      log.error('Cannot connect to other hosts without the device key', error)
      this.failure = error instanceof DeviceKeyDecryptionError ? error : true
      this.failedAt = generation
      return this.failure === true ? 'failed' : this.failure
    } finally {
      this.deps.hostsChanged?.()
    }
  }
}

/** Read platform information before changing the key. A failed platform
 * lookup must never leave a half-loaded identity or authorize a reset. */
async function readOutboundDevice(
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
