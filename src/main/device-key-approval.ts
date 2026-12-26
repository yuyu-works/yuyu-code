import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { PAIRING_CONFIRM_TIMEOUT_MS } from '@shared/host-control'
import {
  foldedHost,
  HOSTS_FILE,
  hostDisplayName,
  parseKnownHost,
  type DeviceKeyPrompt,
} from '@shared/remote/hosts'
import type { Caller, IpcDeps, IpcHandle } from './ipc'
import { readJsonFile } from './json-file'
import { isDecision, pairingPage } from './pairing-approvals'
import type { RemoteHost } from './remote-host'
import { DeviceKeyDecryptionError } from './remote-identity'

// Without a device key the client never starts. Read its file without opening
// a second writable store or assuming a missing report means there are no hosts.
async function affectedHosts(dir: string, account: string | null) {
  const read = await readJsonFile(join(dir, ...HOSTS_FILE))
  const data =
    read.kind === 'ok' ? (read.value as { version?: unknown; hosts?: unknown } | null) : null
  const names: string[] = []
  if (data?.version !== 1 || !Array.isArray(data.hosts)) return { names, incomplete: true }
  let incomplete = false
  for (const item of data.hosts) {
    const host = parseKnownHost(item)
    if (!host) incomplete = true
    else if (
      !host.removed &&
      !foldedHost(host, account) &&
      (!host.account || host.account === account)
    )
      names.push(hostDisplayName(host))
  }
  return { names, incomplete }
}

interface PendingReset {
  approvalId: string
  failure: DeviceKeyDecryptionError
  active: () => boolean
}

class DeviceKeyApprovals {
  private readonly pending = new WeakMap<WebContents, PendingReset>()

  constructor(
    private readonly host: RemoteHost,
    private readonly dir: () => string,
    private readonly account: () => string | null,
  ) {}

  async retry(
    page: WebContents,
    local: () => boolean,
    prepare: unknown,
  ): Promise<'recovered' | 'failed' | DeviceKeyPrompt> {
    if (typeof prepare !== 'boolean') throw new Error('Invalid recovery request')
    this.pending.delete(page)
    const owner = pairingPage(page)
    const account = this.account()
    const epoch = this.host.daemonEpoch
    const active = () =>
      !owner.closed && local() && this.account() === account && this.host.daemonEpoch === epoch
    const result = await this.host.recoverDeviceKey(active)
    if (result === 'recovered') return result
    if (!prepare || !(result instanceof DeviceKeyDecryptionError) || !active()) return 'failed'
    const impact = await affectedHosts(this.dir(), account)
    if (!active()) return 'failed'
    const approvalId = randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + PAIRING_CONFIRM_TIMEOUT_MS
    this.pending.set(page, {
      approvalId,
      failure: result,
      active: () => Date.now() < expiresAt && active(),
    })
    return { approvalId, expiresAt, ...impact }
  }

  async answer(
    page: WebContents,
    answer: unknown,
  ): Promise<'recovered' | 'reset' | 'failed' | 'cancelled'> {
    if (!isDecision(answer, false)) throw new Error('Invalid recovery decision')
    const pending = this.pending.get(page)
    if (!pending || pending.approvalId !== answer.approvalId) return 'failed'
    this.pending.delete(page)
    if (!answer.approve) return 'cancelled'
    if (!pending.active()) return 'failed'
    const result = await this.host.recoverDeviceKey(pending.active, pending.failure)
    return result instanceof DeviceKeyDecryptionError ? 'failed' : result
  }
}

export function registerDeviceKeyIpc(
  handle: IpcHandle,
  localOwner: (caller: Caller, message: string) => () => boolean,
  { remoteHost, settings, account }: Pick<IpcDeps, 'remoteHost' | 'settings' | 'account'>,
): void {
  const keyApprovals = new DeviceKeyApprovals(
    remoteHost,
    () => settings.dataPath,
    () => account.signedIn()?.id ?? null,
  )
  handle('hosts:retry-device-key', 1, (caller, prepare) =>
    keyApprovals.retry(caller.event.sender, localOwner(caller, 'Recovery unavailable'), prepare),
  )
  handle('hosts:answer-device-key-reset', 1, (caller, answer) => {
    localOwner(caller, 'Recovery unavailable')
    return keyApprovals.answer(caller.event.sender, answer)
  })
}
