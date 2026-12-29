import type {
  InstanceDiscoveryDocument,
  ManagedDevicePolicy,
  SavedInstanceRecord,
} from '@shared/instances'

// Waking, checking the account and renewing it can all happen together.
const REFRESH_GAP_MS = 30_000

/** The network guards also need to hear about expiry while the app is otherwise idle. */
export class RelayPolicy {
  private previous?: string
  private timer?: ReturnType<typeof setTimeout>
  private serial = 0
  private readonly seen = new WeakMap<SavedInstanceRecord, number>()
  private refreshFor?: SavedInstanceRecord
  private flight?: Promise<void>
  private readonly nextRead = new WeakMap<SavedInstanceRecord, number>()

  /** Share one public discovery request. The caller supplies the trusted instance transport. */
  refresh(
    instance: SavedInstanceRecord,
    tick: number,
    read: () => Promise<InstanceDiscoveryDocument | null>,
    apply: (document: InstanceDiscoveryDocument, order: number) => Promise<void>,
  ): Promise<void> | undefined {
    if (instance === this.refreshFor && this.flight) return this.flight
    if (tick < (this.nextRead.get(instance) ?? 0)) return
    this.refreshFor = instance
    this.nextRead.set(instance, tick + REFRESH_GAP_MS)
    const order = this.sent()
    const work = read()
      .then(async (doc) => {
        if (doc && this.flight === work) await apply(doc, order)
      })
      .finally(() => {
        if (this.flight === work) this.flight = undefined
      })
    this.flight = work
    return work
  }

  settled(): Promise<void> | undefined {
    return this.flight
  }

  sent(): number {
    return ++this.serial
  }

  outdated(instance: SavedInstanceRecord, order: number): boolean {
    return order < (this.seen.get(instance) ?? 0)
  }

  /** An absent policy has no version, so only a current reply can withdraw the grant. */
  take(instance: SavedInstanceRecord, document: InstanceDiscoveryDocument, order: number): boolean {
    const { policy, instanceId, mode } = document
    if (instance.id !== instanceId || instance.mode !== mode) return false
    if (this.outdated(instance, order)) return false
    const before = instance.policy
    const revision = Math.max(instance.lastPolicyVersion, before?.policyVersion ?? 0)
    if (policy && policy.policyVersion < revision) return false
    this.seen.set(instance, order)
    const latest = policy?.policyVersion ?? revision
    if (latest === revision) {
      if (policy?.allowedRelayOrigins?.length || !before?.allowedRelayOrigins?.length) return false
    }

    // Identity and receipt discovery are not permission to replace unrelated settings.
    const next = { ...before, policyVersion: latest }
    if (policy?.allowedRelayOrigins) next.allowedRelayOrigins = policy.allowedRelayOrigins
    else delete next.allowedRelayOrigins
    if (policy?.expiresAt) next.expiresAt = policy.expiresAt
    else if (policy && latest > revision) delete next.expiresAt
    instance.policy = next
    instance.lastPolicyVersion = latest
    return true
  }

  observe(
    origins: string[] | undefined,
    active: SavedInstanceRecord | null,
    managed: ManagedDevicePolicy | null,
    accountId: string | undefined,
    now: number,
    refresh: () => void,
  ): boolean {
    const next = origins && JSON.stringify([active?.id, accountId, origins])
    const changed = next !== this.previous
    this.previous = next
    if (!origins || active !== this.refreshFor) this.stop()
    else clearTimeout(this.timer)
    if (origins?.length) {
      const end = Math.min(
        ...[active?.policy?.expiresAt, managed?.expiresAt].flatMap((date) =>
          date ? [Date.parse(date)] : [],
        ),
      )
      if (Number.isFinite(end)) {
        // A long-lived grant can exceed the maximum delay of a single timer.
        this.timer = setTimeout(refresh, Math.min(2_147_483_647, Math.max(1, end - now)))
        this.timer.unref?.()
      }
    }
    return changed
  }

  stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.refreshFor = undefined
    this.flight = undefined
  }
}
