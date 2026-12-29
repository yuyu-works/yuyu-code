import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { BrowserWindow, WebContents } from 'electron'
import { PAIRING_CONFIRM_TIMEOUT_MS } from '@shared/host-control'
import { foldedHost, HOSTS_FILE, hostDisplayName, type DeviceKeyPrompt } from '@shared/remote/hosts'
import { HOSTS_VERSION, parseHostsFile } from '../remote-host/hosts'
import type { Caller, IpcDeps, IpcHandle } from './ipc'
import { readJsonFile } from './json-file'
import { isDecision, pairingPage } from './pairing-approvals'
import type { RemoteHost } from './remote-host'
import { DeviceKeyDecryptionError } from './remote-identity'
import { hasPendingFrame } from './subframes'

// Without a device key the client never starts. Read its file without opening
// a second writable store or assuming a missing report means there are no hosts.
async function affectedHosts(dir: string, account: string | null) {
  const read = await readJsonFile(join(dir, ...HOSTS_FILE))
  const data = read.kind === 'ok' ? (read.value as Record<string, unknown> | null) : null
  const names: string[] = []
  if (data?.version !== HOSTS_VERSION) return { names, incomplete: true }
  let incomplete = false
  const parsed = await parseHostsFile(data, () => {
    incomplete = true
  }).catch(() => null)
  if (!parsed || typeof parsed === 'string') return { names, incomplete: true }

  // Match HostStore: the last valid row for an id determines its name and visibility.
  const byId = new Map(parsed.hosts.map((host) => [host.id, host]))
  for (const host of byId.values()) {
    if (host.removed) continue
    if (foldedHost(host, account)) incomplete = true
    else names.push(hostDisplayName(host))
  }
  return { names, incomplete }
}

interface PendingReset {
  approvalId: string
  failure: DeviceKeyDecryptionError
  active: () => boolean
}

class DeviceKeyApprovals {
  private readonly views = new WeakMap<WebContents, () => boolean>()
  private readonly pending = new WeakMap<WebContents, PendingReset>()

  constructor(
    private readonly host: RemoteHost,
    private readonly dir: () => string,
    private readonly account: () => string | null,
  ) {}

  // Leaving the local settings view also revokes any write still waiting for storage.
  setView(page: WebContents, visible: unknown): void {
    if (typeof visible !== 'boolean') throw new Error('Invalid recovery view')
    this.pending.delete(page)
    if (!visible) {
      this.views.delete(page)
      return
    }
    const owner = pairingPage(page)
    const current = (): boolean => !owner.closed && this.views.get(page) === current
    this.views.set(page, current)
  }

  private view(page: WebContents): () => boolean {
    const current = this.views.get(page)
    if (!current?.()) throw new Error('Recovery unavailable')
    return current
  }

  async retry(
    page: WebContents,
    local: () => boolean,
    prepare: unknown,
  ): Promise<'recovered' | 'failed' | DeviceKeyPrompt> {
    if (typeof prepare !== 'boolean') throw new Error('Invalid recovery request')
    this.pending.delete(page)
    const current = this.view(page)
    const account = this.account()
    const epoch = this.host.daemonEpoch
    const active = () =>
      current() && local() && this.account() === account && this.host.daemonEpoch === epoch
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
    this.view(page)
    const pending = this.pending.get(page)
    if (!pending || pending.approvalId !== answer.approvalId) return 'failed'
    this.pending.delete(page)
    if (!answer.approve) return 'cancelled'
    if (!pending.active()) return 'failed'
    const result = await this.host.recoverDeviceKey(pending.active, pending.failure)
    return result instanceof DeviceKeyDecryptionError ? 'failed' : result
  }
}

type CallerCheck = (event: Caller['event']) => boolean

export function createLocalOwnerGuard(isTrusted: CallerCheck, canReloadWindow: CallerCheck) {
  return ({ event, window, deferred }: Caller, message: string) => {
    const active = () =>
      !deferred &&
      !!window &&
      !window.isDestroyed() &&
      window.isFocused() &&
      !hasPendingFrame(event.sender) &&
      isTrusted(event) &&
      canReloadWindow(event)
    if (!active()) throw new Error(message)
    return active
  }
}

export function registerDeviceKeyIpc(
  handle: IpcHandle,
  localOwner: ReturnType<typeof createLocalOwnerGuard>,
  { remoteHost, settings, account }: Pick<IpcDeps, 'remoteHost' | 'settings' | 'account'>,
): void {
  const keyApprovals = new DeviceKeyApprovals(
    remoteHost,
    () => settings.dataPath,
    () => account.signedIn()?.id ?? null,
  )
  handle('hosts:set-device-key-view', 1, ({ event }, visible) =>
    keyApprovals.setView(event.sender, visible),
  )
  // Share one listener per focus interval. A blur also revokes a decision
  // already consumed by answer() while the system is unlocking storage.
  const focus = new WeakMap<BrowserWindow, symbol>()
  handle('hosts:retry-device-key', 1, (caller, prepare) => {
    const local = localOwner(caller, 'Recovery unavailable')
    const window = caller.window!
    if (!focus.has(window)) {
      focus.set(window, Symbol())
      window.once('blur', () => focus.delete(window))
    }
    const started = focus.get(window)
    return keyApprovals.retry(
      caller.event.sender,
      () => focus.get(window) === started && local(),
      prepare,
    )
  })
  handle('hosts:answer-device-key-reset', 1, (caller, answer) => {
    localOwner(caller, 'Recovery unavailable')
    return keyApprovals.answer(caller.event.sender, answer)
  })
}
