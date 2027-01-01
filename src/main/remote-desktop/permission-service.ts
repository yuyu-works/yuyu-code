import { PortRequestError } from '@shared/port-rpc'
import type { RemoteDesktopHostStatus, RemoteDesktopPermissionKind } from '@shared/remote-desktop'
import type { RemoteDesktopHostServiceDeps } from './host-service'
import type { RemoteDesktopPluginBridge, RemoteDesktopPluginState } from './plugin-bridge'

interface PermissionHost {
  platform: NodeJS.Platform
  bridge: RemoteDesktopPluginBridge
  enabled(): boolean
  epoch(): number
  busy(): boolean
  state(): RemoteDesktopPluginState
  update(state: RemoteDesktopPluginState, probed: boolean): void
  status(): RemoteDesktopHostStatus
  broadcast(): void
  wake(): Promise<unknown>
  warn(message: string): void
}

export class DesktopPermissions {
  private connecting = 0
  private pending = false
  private restarting?: Promise<void>
  stoppingForGrant = false

  constructor(
    private readonly deps: RemoteDesktopHostServiceDeps,
    protected readonly host: PermissionHost,
  ) {}

  // Count the entire handshake, including display wake, before opening any streams.
  async connect<T>(work: () => Promise<T>): Promise<T> {
    this.connecting++
    try {
      return await work()
    } finally {
      this.connecting--
      this.idle()
    }
  }

  idle(): void {
    if (!this.pending) return
    void this.screenPermissionGranted().catch((error: unknown) =>
      this.host.warn(`Failed to refresh screen access: ${String(error)}`),
    )
  }

  /** A helper started before the grant can keep reporting the old value indefinitely. */
  async screenPermissionGranted(): Promise<void> {
    if (this.restarting) return this.restarting
    const { host } = this
    this.pending = false
    if (host.platform !== 'darwin' || !host.enabled() || !this.deps.program) return
    if (this.connecting || host.busy()) {
      this.pending = true
      return
    }
    if (host.state().permissions.screenRecording) return
    const epoch = host.epoch()
    this.restarting = this.restart(epoch)
    try {
      await this.restarting
    } finally {
      this.restarting = undefined
    }
  }

  private async restart(epoch: number): Promise<void> {
    this.stoppingForGrant = true
    try {
      await this.host.bridge.stop()
    } finally {
      this.stoppingForGrant = false
    }
    if (this.host.epoch() === epoch) await this.probe(true)
  }

  private readonly assertEnabled = (): void => {
    if (this.host.enabled()) return
    throw new PortRequestError({
      code: 'unavailable',
      message: 'Turn on Remote Desktop on this computer first',
    })
  }

  async start(program: string, restarting = false): Promise<RemoteDesktopPluginState> {
    const epoch = this.host.epoch()
    if (!restarting && this.restarting) await this.restarting
    this.assertEnabled()
    const state = await this.host.bridge.ensureStarted(program, this.assertEnabled)
    this.assertEnabled()
    if (this.host.epoch() === epoch) this.host.update(state, state.version !== null)
    return state
  }

  async probe(restarting = false): Promise<RemoteDesktopHostStatus> {
    const { program } = this.deps
    const { host } = this
    if (!this.deps.supported || !program || !host.enabled()) return host.status()
    try {
      await this.start(program, restarting)
      host.update(await host.bridge.probe(), true)
    } catch (error) {
      if (!host.enabled()) return host.status()
      throw error
    }
    const { permissions, displays } = host.state()
    if (
      host.platform === 'darwin' &&
      permissions.screenRecording &&
      permissions.accessibility &&
      !displays.length
    )
      await host.wake()
    host.broadcast()
    return host.status()
  }

  async handleRequestPermission(
    program: string,
    permission: RemoteDesktopPermissionKind,
  ): Promise<RemoteDesktopHostStatus> {
    const { host } = this
    const epoch = host.epoch()
    const enabled = () => host.enabled() && host.epoch() === epoch
    const ask = (kind: RemoteDesktopPermissionKind, active = enabled) =>
      this.connect(async () => {
        if (!enabled() || !active()) return
        await this.start(program)
        if (!enabled() || !active()) return
        host.update(await host.bridge.requestPermission(kind), true)
        host.broadcast()
      })
    this.assertEnabled()
    if (host.platform === 'darwin' && this.deps.guidePermission) {
      await this.deps.guidePermission(permission, ask, enabled)
    } else await ask(permission)
    return host.status()
  }
}

// Keep the cached status after a probe. A grant can restart the helper as a connection
// finishes, so count that refresh too and serialize every start with an idle stop.
export class HostPermissions extends DesktopPermissions {
  private bridgeOps = 0
  idleStopInFlight: Promise<void> | null = null

  override async connect<T>(work: () => Promise<T>): Promise<T> {
    this.bridgeOps++
    try {
      return await super.connect(work)
    } finally {
      this.bridgeOps--
    }
  }

  override async start(program: string, restarting = false): Promise<RemoteDesktopPluginState> {
    if (this.idleStopInFlight) await this.idleStopInFlight
    return super.start(program, restarting)
  }

  override async screenPermissionGranted(): Promise<void> {
    this.bridgeOps++
    try {
      if (this.idleStopInFlight) await this.idleStopInFlight
      await super.screenPermissionGranted()
    } finally {
      this.bridgeOps--
    }
  }

  async stopIfIdle(available: () => boolean): Promise<void> {
    const { host } = this
    const { bridge } = host
    const idle = () =>
      !this.bridgeOps &&
      !this.idleStopInFlight &&
      bridge.runState.state === 'running' &&
      host.enabled() &&
      !host.busy() &&
      available()
    if (!idle()) return
    const stop = () => this.stopIdleBridge(bridge)
    if (bridge.stopAfterAudioRecovery) return bridge.stopAfterAudioRecovery(idle, stop)
    return stop()
  }

  private async stopIdleBridge(bridge: RemoteDesktopPluginBridge): Promise<void> {
    // stop() can emit the empty snapshot and off synchronously. Mark the stop first.
    const stopped = Promise.withResolvers<void>()
    this.idleStopInFlight = stopped.promise
    try {
      await bridge.stop().catch(() => {})
    } finally {
      this.idleStopInFlight = null
      stopped.resolve()
    }
  }
}
