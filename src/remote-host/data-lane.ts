// 主机侧与客户端侧独立数据面（Data Lane）路由器与连接生命周期管理：
// - DataLaneRouter：提供 core 服务与 plugin 命名空间（含插件级/全局通配）注册接口，供上层模块解耦挂载；
// - HostDataLane：承载主机侧已认证配对设备的 `role: 'data'` 连接，零会话开销、60 秒空闲自动断开；
// - ClientDataLane / ClientDataLanePool：客户端按需惰性建连、复用、响应中继 drain 切路、非 bulk 回落限速与 60 秒空闲回收。

import { MEDIA_CHANNEL } from './rd-media/line'
import { PortRequestError, type PortError } from '@shared/port-rpc'
import { REMOTE_DESKTOP_CONTROL_CHANNEL, REMOTE_DESKTOP_ID } from '@shared/remote-desktop'
import type { Channel, ChannelMessage, ChannelSendOptions } from '@shared/remote/channel'
import type { DeviceChannel } from '@shared/remote/device-channel'
import type { PairedDevice } from '@shared/remote/device'
import {
  DATA_LANE_IDLE_MS,
  FALLBACK_RATE_LIMIT_BYTES_PER_SEC,
  formatInvalidDataLaneMessage,
  type CoreLaneService,
  type DataLaneControlMessage,
  type LaneTarget,
} from '@shared/remote/data-lane'
import {
  DEVICE_KEEPALIVE,
  HOST_KEEPALIVE,
  KEEPALIVE_VERSION,
  Keepalive,
  keepaliveMessage,
  TRANSFER_BEAT_MS,
  TRANSFER_PATIENCE_MS,
  type KeepaliveTimings,
  type Ping,
  type Pong,
} from '@shared/remote/keepalive'
import {
  parseClosing,
  type Closing,
  type ClosingReason,
  type Welcome,
} from '@shared/remote/protocol'
import {
  StreamMux,
  TokenBucketRateLimiter,
  type MuxIncomingRequest,
  type MuxStream,
  type OpenStreamOptions,
  type StreamRateLimiter,
} from '@shared/remote/stream-mux'
import type { Transport } from '@shared/remote/transport'
import type { LogFn } from '../agent-host/storage'
import type { Via } from './dial'
import { RelayPace } from './relay-pace'
import type { AcceptVia } from './server'

/** Relay policy for dialing or reusing a Data Lane connection. */
export type DataLaneRelayPolicy = 'any' | 'no-main' | 'no-community' | 'no-official'

/** Effective transport route used by a client Data Lane connection. */
export type DataLaneRouteKind =
  | 'lan-direct'
  | 'direct'
  | 'ssh'
  | 'p2p'
  | 'own-relay'
  | 'rd-relay'
  | 'official-relay'
  | 'community-relay'
  | 'main-relay'

/** One way to a host, for a caller that tries several at once and picks among them itself. */
export type DataLaneLeg = 'direct' | 'p2p' | 'relay'

function runsOnLeg(routeKind: DataLaneRouteKind, leg: DataLaneLeg | undefined): boolean {
  if (leg === 'p2p') return routeKind === 'p2p'
  if (leg === 'direct') {
    return routeKind === 'lan-direct' || routeKind === 'direct' || routeKind === 'ssh'
  }
  return true
}

/** Resolves a relay policy from `relayPolicy` and legacy `disallowMainRelay` flags. */
export function resolveDataLaneRelayPolicy(options?: {
  relayPolicy?: DataLaneRelayPolicy
  disallowMainRelay?: boolean
  allowMainRelay?: boolean
}): DataLaneRelayPolicy {
  if (options?.relayPolicy) return options.relayPolicy
  if (options?.disallowMainRelay === true || options?.allowMainRelay === false) return 'no-main'
  return 'any'
}

/** Pings every few seconds while `mux` carries only file transfers; returns what stops it. */
function beatTransfers(mux: StreamMux, ping: () => void): () => void {
  const timer = setInterval(() => {
    if (mux.carriesOnly('file-transfer')) ping()
  }, TRANSFER_BEAT_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}

/** How much longer than usual a lane waits for an answer. */
function lanePatience(mux: StreamMux): number {
  return mux.carriesOnly('file-transfer') ? TRANSFER_PATIENCE_MS : 0
}

/** Picks the stricter of two relay policies (`no-official` > `no-community` > `no-main` > `any`). */
export function stricterRelayPolicy(
  a: DataLaneRelayPolicy,
  b: DataLaneRelayPolicy,
): DataLaneRelayPolicy {
  if (a === 'no-official' || b === 'no-official') return 'no-official'
  if (a === 'no-community' || b === 'no-community') return 'no-community'
  if (a === 'no-main' || b === 'no-main') return 'no-main'
  return 'any'
}

/** True when a Data Lane satisfies `policy`. */
export function laneSatisfiesRelayPolicy(
  lane: {
    viaOfficialRelay: boolean
    viaCommunityRelay?: boolean
    viaMainRelay: boolean
    routeKind?: DataLaneRouteKind
  },
  policy: DataLaneRelayPolicy,
): boolean {
  if (lane.routeKind === 'rd-relay') return false
  if (policy === 'no-official') {
    return !lane.viaOfficialRelay && !lane.viaCommunityRelay && !lane.viaMainRelay
  }
  if (policy === 'no-community') return !lane.viaCommunityRelay && !lane.viaMainRelay
  if (policy === 'no-main') return !lane.viaMainRelay
  return true
}

/** 主机侧收到一条已认证配对设备发起的入站数据面逻辑流请求。 */
export interface IncomingLaneRequest {
  /** Identifies streams on the same authenticated connection, even across a route change. */
  readonly laneId?: symbol
  readonly streamId: number
  /** 已通过 Noise_IK 认证且处于有效配对状态的对端设备信息。 */
  readonly device: PairedDevice
  /** 该数据面连接的接入路径：直连或中继。 */
  readonly via: 'direct' | 'relay'
  /** Explicit inbound transport origin (`lan-direct`, `direct`, `ssh`, `p2p`, `own-relay`, `official-relay`, `community-relay`, `main-relay`). */
  readonly acceptVia?: AcceptVia
  /** True when the Data Lane arrived via any Kettu cloud relay (official, community, or primary fallback). */
  readonly viaOfficialRelay?: boolean
  /** True when the Data Lane arrived via a free community relay pool node. */
  readonly viaCommunityRelay?: boolean
  /** True when the Data Lane arrived via the primary fallback main relay. */
  readonly viaMainRelay?: boolean
  /** Optional hook exposing underlying transport send-buffer bytes (e.g., SCTP `bufferedAmount`). */
  readonly bufferedBytes?: () => number
  readonly target: LaneTarget
  readonly initWindow: number
  readonly meta?: Record<string, unknown>
  /** 接受该逻辑流并同步返回激活的 `MuxStream`，同时自动回复 `lane.ack { ok: true }`。 */
  accept(options?: { initWindow?: number }): MuxStream
  /** 拒绝该逻辑流并向对端回复 `lane.ack { ok: false, error }`。 */
  reject(error?: PortError): void
}

/** 主机侧数据面流处理器签名。 */
export type DataLaneHandler = (request: IncomingLaneRequest) => void | Promise<void>

/**
 * 数据面流路由器：按 `core` 服务名或 `plugin` 命名空间分派入站逻辑流，
 * 供上层插件总线、受控端口转发与文件收件箱模块独立注册，无需改动 `server.ts` 内部实现。
 */
export class DataLaneRouter {
  private readonly coreHandlers = new Map<CoreLaneService, DataLaneHandler>()
  private readonly pluginHandlers = new Map<string, DataLaneHandler>()
  private readonly pluginWildcardByPlugin = new Map<string, DataLaneHandler>()
  private globalPluginWildcard: DataLaneHandler | null = null

  /** 注册核心内置服务处理器（如 `'forward'`、`'inbox'`、`'ports'`、`'sync'`）；返回注销函数。 */
  registerCore(service: CoreLaneService, handler: DataLaneHandler): () => void {
    this.coreHandlers.set(service, handler)
    return () => {
      if (this.coreHandlers.get(service) === handler) {
        this.coreHandlers.delete(service)
      }
    }
  }

  /** 注册指定插件与通道的精确处理器；返回注销函数。 */
  registerPlugin(pluginId: string, channel: string, handler: DataLaneHandler): () => void {
    const key = pluginRouteKey(pluginId, channel)
    this.pluginHandlers.set(key, handler)
    return () => {
      if (this.pluginHandlers.get(key) === handler) {
        this.pluginHandlers.delete(key)
      }
    }
  }

  /**
   * 注册插件通配处理器：
   * - 传入 `pluginId` 时匹配该插件下任意未被精确注册的通道；
   * - 省略 `pluginId` 时作为全局插件总线通配处理器，兜底接管所有插件流请求。
   */
  registerPluginWildcard(handler: DataLaneHandler, pluginId?: string): () => void {
    if (pluginId !== undefined) {
      this.pluginWildcardByPlugin.set(pluginId, handler)
      return () => {
        if (this.pluginWildcardByPlugin.get(pluginId) === handler) {
          this.pluginWildcardByPlugin.delete(pluginId)
        }
      }
    }
    this.globalPluginWildcard = handler
    return () => {
      if (this.globalPluginWildcard === handler) {
        this.globalPluginWildcard = null
      }
    }
  }

  /** 查询某核心服务是否已有注册处理器。 */
  hasCore(service: CoreLaneService): boolean {
    return this.coreHandlers.has(service)
  }

  /** 查询某插件与通道是否有匹配处理器（含插件级或全局通配）。 */
  hasPlugin(pluginId: string, channel: string): boolean {
    return (
      this.pluginHandlers.has(pluginRouteKey(pluginId, channel)) ||
      this.pluginWildcardByPlugin.has(pluginId) ||
      this.globalPluginWildcard !== null
    )
  }

  /** 按优先级解析目标对应的处理器：精确匹配优先于插件级通配，最后回落到全局插件通配。 */
  resolve(target: LaneTarget): DataLaneHandler | null {
    if (target.kind === 'core') {
      return this.coreHandlers.get(target.service) ?? null
    }
    return (
      this.pluginHandlers.get(pluginRouteKey(target.pluginId, target.channel)) ??
      this.pluginWildcardByPlugin.get(target.pluginId) ??
      this.globalPluginWildcard
    )
  }

  /** 将入站流请求派发给匹配的处理器；未注册或处理器抛错时以规范 `PortError` 拒绝。 */
  async dispatch(request: IncomingLaneRequest): Promise<void> {
    const handler = this.resolve(request.target)
    if (!handler) {
      const label =
        request.target.kind === 'core'
          ? `core:${request.target.service}`
          : `plugin:${request.target.pluginId}:${request.target.channel}`
      request.reject({
        code: 'unavailable',
        message: `No data lane handler registered for ${label}`,
      })
      return
    }
    try {
      await handler(request)
    } catch (error) {
      if (error instanceof PortRequestError) {
        request.reject({
          code: error.code,
          message: error.message,
          ...(error.data !== undefined ? { data: error.data } : {}),
        })
      } else {
        request.reject({
          code: 'internal',
          message:
            error instanceof Error && error.message ? error.message : 'Data lane handler failed',
        })
      }
    }
  }
}

function pluginRouteKey(pluginId: string, channel: string): string {
  return `${pluginId}\0${channel}`
}

/**
 * Whether what goes this way gives way to others. The main relay has no queue to keep short, and an
 * `official-relay` lets those who send take turns. The official nodes of the community group are
 * `community-relay` like any other there, and give way as well.
 */
function givesWay(route: AcceptVia | DataLaneRouteKind): boolean {
  return route === 'community-relay' || route === 'own-relay'
}

export interface HostDataLaneOptions {
  computerLive?: boolean
  device: PairedDevice
  via: 'direct' | 'relay'
  relay?: string | null
  acceptVia?: AcceptVia
  viaOfficialRelay?: boolean
  viaCommunityRelay?: boolean
  viaMainRelay?: boolean
  version: number
  channel: Channel
  transport: Transport
  router: DataLaneRouter
  log: LogFn
  idleMs?: number
  keepalive?: KeepaliveTimings
  /** Called before a lane that stopped answering ends, while its streams are still open. */
  onSilent?: () => void
  onEnded: () => void
}

/**
 * 主机侧单条独立数据面连接：不创建 `DeviceSession`、不推送会话补丁、不保留离线队列，
 * 专职在独立 Noise 加密通道上运行 `StreamMux` 并将入站流派发至 `DataLaneRouter`。
 */
export class HostDataLane {
  private readonly laneId = Symbol()
  readonly device: PairedDevice
  readonly via: 'direct' | 'relay'
  private readonly computerLive: boolean
  readonly acceptVia: AcceptVia
  readonly viaOfficialRelay: boolean
  readonly viaCommunityRelay: boolean
  readonly viaMainRelay: boolean
  readonly mux: StreamMux

  private readonly channel: Channel
  private readonly transport: Transport
  private readonly router: DataLaneRouter
  private readonly log: LogFn
  private readonly idleMs: number
  private readonly onEnded: () => void
  /** Gives way to others where `givesWay` says so, null elsewhere. */
  private readonly pace: RelayPace | null
  private keepalive: Keepalive | null = null
  private stopBeat: (() => void) | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private closing: Promise<void> | null = null
  private closed = false

  constructor(options: HostDataLaneOptions) {
    this.computerLive = options.computerLive === true && options.acceptVia !== undefined
    this.device = options.device
    this.via = options.via
    this.viaMainRelay = options.viaMainRelay === true || options.acceptVia === 'main-relay'
    this.viaCommunityRelay =
      options.viaCommunityRelay === true || options.acceptVia === 'community-relay'
    this.viaOfficialRelay =
      options.viaOfficialRelay === true || this.viaCommunityRelay || this.viaMainRelay
    this.acceptVia =
      options.acceptVia ??
      (this.viaMainRelay
        ? 'main-relay'
        : this.viaCommunityRelay
          ? 'community-relay'
          : this.viaOfficialRelay
            ? 'official-relay'
            : options.via === 'relay'
              ? 'own-relay'
              : 'direct')
    this.channel = options.channel
    this.transport = options.transport
    this.router = options.router
    this.log = options.log
    this.idleMs = options.idleMs ?? DATA_LANE_IDLE_MS
    this.onEnded = options.onEnded
    this.pace =
      givesWay(this.acceptVia) && options.version >= KEEPALIVE_VERSION
        ? new RelayPace({
            ping: () => this.ping(),
            route: options.relay ? ['host', options.relay, this.device.id] : undefined,
          })
        : null

    this.mux = new StreamMux({
      role: 'responder',
      transport: {
        sendJson: (message: DataLaneControlMessage) =>
          this.channel.send({ kind: 'json', value: message }, this.streamPriority(message.stream)),
        sendBytes: (stream: number, data: Uint8Array) =>
          this.channel.send({ kind: 'bytes', stream, data }, this.streamPriority(stream)),
        buffered: () => this.transport.buffered(),
        drained: () => this.transport.drained(),
      },
      rateLimiter: this.pace,
      onIncoming: (request: MuxIncomingRequest) => this.handleIncoming(request),
      onActiveCountChange: (count) => this.handleActiveCount(count),
      onInvalidMessage: (_value, info) => {
        const detail = formatInvalidDataLaneMessage(info)
        const action = info.repliedAck ? 'Rejected unsupported' : 'Ignored malformed'
        this.log('warn', `${action} data lane message from device ${this.device.id} (${detail})`)
      },
    })

    if (options.version >= KEEPALIVE_VERSION) {
      this.keepalive = new Keepalive({
        ...(options.keepalive ?? HOST_KEEPALIVE),
        ping: () => this.ping(),
        patienceMs: () => lanePatience(this.mux),
        silent: () => {
          this.log('info', `Data lane for device ${this.device.id} stopped answering`)
          options.onSilent?.()
          this.end()
        },
      })
      this.stopBeat = beatTransfers(this.mux, () => this.ping())
    }

    // 初始零活跃流时立即开始空闲计时，避免客户端建连后闲置占用中继槽位。
    this.armIdleTimer()
  }

  get activeStreams(): number {
    return this.mux.activeCount
  }

  get isClosed(): boolean {
    return this.closed
  }

  /** 接收一条来自已认证设备的加密通道消息。 */
  receive(message: ChannelMessage): void {
    if (this.closed || this.closing) return
    this.keepalive?.heard()
    if (message.kind === 'json') {
      const pingPong = keepaliveMessage(message.value)
      if (pingPong === 'ping') this.sendKeepalive({ type: 'pong' } satisfies Pong)
      if (pingPong === 'pong') this.pace?.answered()
      if (pingPong) return
    }
    this.mux.handleMessage(message)
  }

  /** 发送可选的 `closing` 原因帧后关闭该数据面连接。 */
  close(reason?: ClosingReason | Promise<ClosingReason>): Promise<void> {
    if (this.closed) return this.closing ?? Promise.resolve()
    if (this.closing) return this.closing
    this.closing = (async () => {
      // Media can keep sending independently while the channel queues the goodbye.
      this.stopStreams()
      if (reason) {
        if (typeof reason !== 'string') {
          reason = await reason
          if (this.closed) return
        }
        const closing: Closing = { type: 'closing', reason }
        await this.channel
          .send({ kind: 'json', value: closing }, { priority: 'high' })
          .catch(() => {})
      }
      this.end()
    })()
    return this.closing
  }

  /** 立即终止连接并释放多路复用器、空闲计时器与保活状态（幂等）。 */
  end(): void {
    if (this.closed) return
    this.closed = true
    this.stopStreams()
    this.transport.close()
    this.onEnded()
  }

  private stopStreams(): void {
    this.clearIdleTimer()
    this.keepalive?.stop()
    this.keepalive = null
    this.stopBeat?.()
    this.stopBeat = null
    this.mux.close({ code: 'unavailable', message: 'Host data lane closed' })
  }

  // The mux registers an accepted stream before sending its ack. Keep that ack and all
  // subsequent writes in the same queue so the first cursor cannot get there before the ack.
  private streamPriority(stream: number): ChannelSendOptions | undefined {
    const target = this.mux.getStream(stream)?.target
    return target?.kind === 'plugin' &&
      target.pluginId === REMOTE_DESKTOP_ID &&
      (target.channel === REMOTE_DESKTOP_CONTROL_CHANNEL || target.channel === MEDIA_CHANNEL)
      ? { priority: 'high' }
      : undefined
  }

  private handleIncoming(request: MuxIncomingRequest): Promise<void> {
    if (
      request.target.kind === 'core' &&
      request.target.service === 'computer-live' &&
      !this.computerLive
    ) {
      request.reject({
        code: 'forbidden',
        message: 'Window stream not negotiated',
        data: { reason: 'forbidden' },
      })
      return Promise.resolve()
    }
    return this.router.dispatch({
      laneId: this.laneId,
      streamId: request.streamId,
      device: this.device,
      via: this.via,
      acceptVia: this.acceptVia,
      viaOfficialRelay: this.viaOfficialRelay,
      viaCommunityRelay: this.viaCommunityRelay,
      viaMainRelay: this.viaMainRelay,
      bufferedBytes: () => this.transport.buffered(),
      target: request.target,
      initWindow: request.initWindow,
      ...(request.meta !== undefined ? { meta: request.meta } : {}),
      accept: (opts) => request.accept(opts),
      reject: (error) => request.reject(error),
    })
  }

  private handleActiveCount(count: number): void {
    if (this.closed || this.mux.isClosed) return
    if (count > 0) this.clearIdleTimer()
    else this.armIdleTimer()
  }

  private armIdleTimer(): void {
    if (this.closed || this.idleTimer || this.mux.activeCount > 0) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.closed && this.mux.activeCount === 0) {
        this.log('info', `Closing idle data lane for device ${this.device.id}`)
        this.end()
      }
    }, this.idleMs)
    this.idleTimer.unref?.()
  }

  private clearIdleTimer(): void {
    if (!this.idleTimer) return
    clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private ping(): void {
    this.pace?.pinged()
    this.sendKeepalive({ type: 'ping' } satisfies Ping)
  }

  private sendKeepalive(value: Ping | Pong): void {
    this.channel.send({ kind: 'json', value }, { priority: 'high' }).catch(() => {})
  }
}

export interface ClientDataLaneOptions {
  hostId: string
  channel: DeviceChannel
  via: Via
  viaOfficialRelay?: boolean
  viaCommunityRelay?: boolean
  viaMainRelay?: boolean
  routeKind?: DataLaneRouteKind
  welcome: Welcome
  rateLimited: boolean
  rateLimiter: StreamRateLimiter | null
  log: LogFn
  idleMs?: number
  keepalive?: KeepaliveTimings
  onEnded: () => void
}

/**
 * 客户端侧单条独立数据面连接：复用 Noise 通道运行 `StreamMux`，支持 60 秒空闲回收、
 * 响应中继 `drain` 排空并在回落非 `bulk` 中继时自动挂接温和发送限速器。
 */
export class ClientDataLane {
  readonly hostId: string
  readonly via: Via
  readonly viaOfficialRelay: boolean
  readonly viaCommunityRelay: boolean
  readonly viaMainRelay: boolean
  readonly routeKind: DataLaneRouteKind
  readonly welcome: Welcome
  readonly rateLimited: boolean
  readonly mux: StreamMux

  private readonly channel: DeviceChannel
  private readonly log: LogFn
  private readonly idleMs: number
  private readonly onEnded: () => void
  /** Gives way to others where `givesWay` says so, null elsewhere. */
  private readonly pace: RelayPace | null
  private keepalive: Keepalive | null = null
  private stopBeat: (() => void) | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  /** Those who wait for an answer, told whether one came. */
  private readonly asking = new Set<(answered: boolean) => void>()
  private incoming = 0
  private _draining = false
  private _closed = false
  private _closingReason: ClosingReason | null = null

  constructor(options: ClientDataLaneOptions) {
    this.hostId = options.hostId
    this.via = options.via
    this.viaMainRelay = options.viaMainRelay === true || options.routeKind === 'main-relay'
    this.viaCommunityRelay =
      options.viaCommunityRelay === true || options.routeKind === 'community-relay'
    this.viaOfficialRelay =
      options.viaOfficialRelay === true || this.viaCommunityRelay || this.viaMainRelay
    this.routeKind =
      options.routeKind ??
      ('peer' in options.via
        ? 'p2p'
        : 'relay' in options.via
          ? options.via.own
            ? 'own-relay'
            : this.viaMainRelay
              ? 'main-relay'
              : this.viaCommunityRelay
                ? 'community-relay'
                : 'official-relay'
          : 'direct')
    this.welcome = options.welcome
    this.rateLimited = options.rateLimited
    this.channel = options.channel
    this.log = options.log
    this.idleMs = options.idleMs ?? DATA_LANE_IDLE_MS
    this.onEnded = options.onEnded
    const answersPings = options.welcome.protocol >= KEEPALIVE_VERSION
    this.pace =
      givesWay(this.routeKind) && answersPings
        ? new RelayPace({
            ping: () => this.ping(),
            limiter: options.rateLimiter,
            route: 'relay' in options.via ? ['client', options.via.relay, this.hostId] : undefined,
          })
        : null

    this.mux = new StreamMux({
      role: 'initiator',
      transport: {
        sendJson: (message: DataLaneControlMessage) => this.channel.send(message),
        sendBytes: (stream: number, data: Uint8Array) => this.channel.sendBytes(stream, data),
        buffered: () => this.channel.buffered(),
        drained: () => this.channel.drained(),
      },
      rateLimiter: this.pace ?? options.rateLimiter,
      onActiveCountChange: (count) => this.handleActiveCount(count),
      onInvalidMessage: (_value, info) => {
        const detail = formatInvalidDataLaneMessage(info)
        const action = info.repliedAck ? 'Rejected unsupported' : 'Ignored malformed'
        this.log('warn', `${action} data lane message from host ${this.hostId} (${detail})`)
      },
    })

    if (answersPings) {
      this.keepalive = new Keepalive({
        ...(options.keepalive ?? DEVICE_KEEPALIVE),
        ping: () => this.ping(),
        patienceMs: () => lanePatience(this.mux),
        silent: () => {
          this.log('warn', `Data lane to host ${this.hostId} stopped answering`)
          this.close()
        },
      })
      this.stopBeat = beatTransfers(this.mux, () => this.ping())
    }

    this.channel.onMessage((value) => this.receiveJson(value))
    this.channel.onBytes((stream, data) => {
      if (this._closed) return
      this.incoming++
      this.keepalive?.heard()
      this.mux.handleBytes(stream, data)
    })
    void this.channel.closed.then(() => this.end())

    this.armIdleTimer()
  }

  get draining(): boolean {
    return this._draining
  }

  get closed(): boolean {
    return this._closed
  }

  get activeStreams(): number {
    return this.mux.activeCount
  }

  get closingReason(): ClosingReason | null {
    return this._closingReason
  }

  /** 在当前数据面连接上打开一条新逻辑流。 */
  openStream(
    target: LaneTarget,
    meta?: Record<string, unknown>,
    options: OpenDataStreamOptions = {},
  ): Promise<MuxStream> {
    const openOptions: OpenStreamOptions = {
      ...(meta !== undefined ? { meta } : {}),
      ...(options.initWindow !== undefined ? { initWindow: options.initWindow } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    }
    return this.mux.openStream(target, openOptions)
  }

  /** Even part of a frame can arrive ahead of the pong on a busy connection. */
  get received(): number {
    return this.incoming
  }

  /** Whether the host answers here `within` so many milliseconds. */
  answers(within: number): Promise<boolean> {
    if (this._closed) return Promise.resolve(false)
    return new Promise((resolve) => {
      const done = (answered: boolean): void => {
        clearTimeout(timer)
        this.asking.delete(done)
        resolve(answered)
      }
      const timer = setTimeout(() => done(false), within)
      this.asking.add(done)
      this.ping()
    })
  }

  /** 标记所在中继节点正在排空：不再接纳新流；当 `closeIfIdle` 为 true 且无活跃流时立刻关闭。 */
  markDraining(closeIfIdle = true): void {
    if (this._closed || this._draining) return
    this._draining = true
    if (closeIfIdle && this.mux.activeCount === 0) {
      this.close()
    }
  }

  /** 主动关闭该客户端数据面连接。 */
  close(): void {
    if (this._closed) return
    this.end()
  }

  private ping(): void {
    this.pace?.pinged()
    this.channel.send({ type: 'ping' } satisfies Ping).catch(() => {})
  }

  private receiveJson(value: unknown): void {
    if (this._closed) return
    this.incoming++
    this.keepalive?.heard()
    const pingPong = keepaliveMessage(value)
    if (pingPong === 'ping') {
      this.channel.send({ type: 'pong' } satisfies Pong).catch(() => {})
      return
    }
    if (pingPong) {
      this.pace?.answered()
      for (const done of [...this.asking]) done(true)
      return
    }
    const closing = parseClosing(value)
    if (closing) {
      this._closingReason = closing.reason
      return
    }
    this.mux.handleJson(value)
  }

  private handleActiveCount(count: number): void {
    if (this._closed) return
    if (count > 0) {
      this.clearIdleTimer()
      return
    }
    if (this._draining) {
      this.close()
      return
    }
    this.armIdleTimer()
  }

  private armIdleTimer(): void {
    if (this._closed || this.idleTimer || this.mux.activeCount > 0) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this._closed && this.mux.activeCount === 0) {
        this.close()
      }
    }, this.idleMs)
    this.idleTimer.unref?.()
  }

  private clearIdleTimer(): void {
    if (!this.idleTimer) return
    clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private end(): void {
    if (this._closed) return
    this._closed = true
    this.clearIdleTimer()
    this.keepalive?.stop()
    this.keepalive = null
    this.stopBeat?.()
    for (const done of [...this.asking]) done(false)
    this.mux.close({
      code:
        this._closingReason === 'removed' || this._closingReason === 'other_account'
          ? 'forbidden'
          : 'unavailable',
      message: this._closingReason
        ? `Data lane closed by host (${this._closingReason})`
        : 'Data lane closed',
    })
    this.channel.close()
    this.onEnded()
  }
}

export interface OpenDataStreamOptions {
  /** 本端期望的初始接收窗口（字节），缺省为 `DEFAULT_STREAM_WINDOW_BYTES`。 */
  initWindow?: number
  /** 等待 `lane.ack` 的超时时间（毫秒）。 */
  timeoutMs?: number
  /** 可选取消信号，作用于按需建连与开流握手阶段。 */
  signal?: AbortSignal
  /** Relay restriction policy (`'any'`, `'no-main'`, or `'no-official'`). */
  relayPolicy?: DataLaneRelayPolicy
  /** Legacy alias for `relayPolicy: 'no-main'`. */
  disallowMainRelay?: boolean
  /** When true, bypasses client P2P failure backoff for explicit user reconnect actions. */
  bypassP2pBackoff?: boolean
  /**
   * Keeps off the host's direct addresses. The connection is this stream's and others' that ask
   * the same: what other streams use stays as it is.
   */
  relayOnly?: boolean
  /** Told the connection the stream is to open on, once there is one. */
  onLane?(lane: ClientDataLane): void
}

export interface ConnectLaneOptions {
  leg: DataLaneLeg
  /** Ends the dial too, once nobody else waits for this way. */
  signal: AbortSignal
  relayPolicy?: DataLaneRelayPolicy
  bypassP2pBackoff?: boolean
}

export interface DialDataLaneOptions {
  /** Relay restriction policy (`'any'`, `'no-main'`, or `'no-official'`). */
  relayPolicy?: DataLaneRelayPolicy
  /** Legacy alias for `relayPolicy: 'no-main'` when false. */
  allowMainRelay?: boolean
  /** When true, bypasses client P2P failure backoff for explicit user reconnect actions. */
  bypassP2pBackoff?: boolean
  /** Keeps off the host's direct addresses. */
  relayOnly?: boolean
  /** Tries this way and no other. */
  leg?: DataLaneLeg
  /** Punches anew, as the peer connection there is no longer answers. */
  newPeer?: boolean
}

/** 底层数据面拨号结果，由 `HostClient` 完成直连/SSH/P2P/中继选路及握手后交付给连接池。 */
export interface DialedDataLane {
  channel: DeviceChannel
  via: Via
  /** True when established over any Kettu cloud relay (official, community, or primary fallback). */
  viaOfficialRelay?: boolean
  /** True when established over a community relay pool node. */
  viaCommunityRelay?: boolean
  /** True when established over the primary fallback main relay. */
  viaMainRelay?: boolean
  /** Effective route classification for viewer telemetry and diagnostics. */
  routeKind?: DataLaneRouteKind
  welcome: Welcome
  /** 是否经由非 `bulk` 官方中继节点回落连接；为 true 时自动启用保守发送限速。 */
  rateLimited: boolean
  /** 若连接建立前即已收到排空通知则为 true。 */
  alreadyDrained: boolean
  /** 注册该中继连接的排空监听，收到 `drain` 时回调。 */
  onDrained(listener: () => void): () => void
}

export interface OpenedDataStream {
  stream: MuxStream
  lane: ClientDataLane
}

export interface ClientDataLanePoolOptions {
  /** 按主机 ID 拨号建立 `role: 'data'` 连接并完成 welcome 验证。 */
  dial(hostId: string, signal: AbortSignal, options?: DialDataLaneOptions): Promise<DialedDataLane>
  log: LogFn
  idleMs?: number
  keepalive?: KeepaliveTimings
  /** 非 `bulk` 中继回落路径上的保守发送速率上限（字节/秒）。 */
  fallbackRateBytesPerSec?: number
  now?: () => number
}

interface PendingDial {
  hostId: string
  controller: AbortController
  promise: Promise<ClientDataLane>
  /** Callers that have not given up. */
  waiting: number
}

/** How long a connection already there has to answer before somebody relies on it. */
const REUSED_LANE_ANSWER_MS = 1_500

/**
 * 客户端多主机 Data Lane 按需连接池：
 * - 首次为某主机调用 `openDataStream` 时惰性建立独立 `role: 'data'` 连接，并发调用合并复用同一建连；
 * - 收到中继 `drain` 时将旧连接移出活跃槽位继续服务存量流，新流自动拨号切换至健康节点；
 * - 零活跃流超过 `idleMs`（默认 60 秒）后自动断开释放中继槽位。
 */
export class ClientDataLanePool {
  private readonly activeLanes = new Map<string, ClientDataLane>()
  /** Relayed connections beside a host's active one, for streams that keep off direct addresses. */
  private readonly relayedLanes = new Map<string, ClientDataLane>()
  private readonly drainingLanes = new Map<string, Set<ClientDataLane>>()
  private readonly pendingDials = new Map<string, PendingDial>()
  private closed = false

  constructor(private readonly options: ClientDataLanePoolOptions) {}

  /** 获取某主机当前活跃的客户端数据面连接（若尚未按需建立或已排空则返回 null）。 */
  getActiveLane(hostId: string): ClientDataLane | null {
    const lane = this.activeLanes.get(hostId) ?? null
    return lane && !lane.closed && !lane.draining ? lane : null
  }

  /** A host's connection through a relay that takes new streams, if there is one. */
  getRelayedLane(hostId: string): ClientDataLane | null {
    const active = this.getActiveLane(hostId)
    if (active && 'relay' in active.via) return active
    const lane = this.relayedLanes.get(hostId) ?? null
    return lane && !lane.closed && !lane.draining ? lane : null
  }

  /** Has a connection through a relay ready for streams opened with `relayOnly`. */
  async readyRelay(hostId: string, options: OpenDataStreamOptions = {}): Promise<void> {
    await this.acquireLane(hostId, options.signal, {
      relayPolicy: resolveDataLaneRelayPolicy(options),
      relayOnly: true,
    })
  }

  /**
   * A connection over one way, for a caller that opens its streams there itself. One that is there
   * already has to answer first: after a sleep it may be gone without anybody having noticed.
   */
  async connect(hostId: string, options: ConnectLaneOptions): Promise<ClientDataLane> {
    if (this.closed) {
      throw new PortRequestError({ code: 'unavailable', message: 'Data lane pool is closed' })
    }
    const { signal, ...wanted } = options
    const existing = this.reusable(hostId, wanted)
    let newPeer = false
    if (existing) {
      if (await existing.answers(REUSED_LANE_ANSWER_MS)) return existing
      signal.throwIfAborted()
      this.moveToDraining(hostId, existing, true)
      newPeer = options.leg === 'p2p'
    }
    return this.acquireLane(hostId, signal, { ...wanted, ...(newPeer ? { newPeer } : {}) })
  }

  private reusable(hostId: string, options: DialDataLaneOptions): ClientDataLane | null {
    const { leg, relayOnly } = options
    const lane =
      relayOnly || leg === 'relay' ? this.getRelayedLane(hostId) : this.getActiveLane(hostId)
    if (!lane || !laneSatisfiesRelayPolicy(lane, resolveDataLaneRelayPolicy(options))) return null
    return runsOnLeg(lane.routeKind, leg) ? lane : null
  }

  /** 返回某主机（或所有主机）当前仍存活的数据面连接总数（含排空收尾中的连接）。 */
  laneCount(hostId?: string): number {
    if (hostId !== undefined) {
      const active = this.activeLanes.has(hostId) ? 1 : 0
      const relayed = this.relayedLanes.has(hostId) ? 1 : 0
      const draining = this.drainingLanes.get(hostId)?.size ?? 0
      return active + relayed + draining
    }
    let total = this.activeLanes.size + this.relayedLanes.size
    for (const set of this.drainingLanes.values()) total += set.size
    return total
  }

  /**
   * 按需在目标主机的数据面上打开一条逻辑流，同时返回底层 `ClientDataLane`（含实际路径信息）。
   * 若复用的既有连接在开流瞬间恰好因空闲超时断开，自动透明重建一次后重试。
   */
  async openDataStreamWithLane(
    hostId: string,
    target: LaneTarget,
    meta?: Record<string, unknown>,
    options: OpenDataStreamOptions = {},
  ): Promise<OpenedDataStream> {
    if (this.closed) {
      throw new PortRequestError({ code: 'unavailable', message: 'Data lane pool is closed' })
    }
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error ? options.signal.reason : new Error('Aborted')
    }

    const relayPolicy = resolveDataLaneRelayPolicy(options)
    const relayOnly = options.relayOnly === true
    const reused = relayOnly ? this.getRelayedLane(hostId) : this.getActiveLane(hostId)
    if (reused && laneSatisfiesRelayPolicy(reused, relayPolicy)) {
      options.onLane?.(reused)
      try {
        const stream = await reused.openStream(target, meta, options)
        return { stream, lane: reused }
      } catch (error) {
        // 仅当复用的旧通道在开流瞬间断开且调用方未主动取消时，透明重建一次新通道重试。
        if (!reused.closed || options.signal?.aborted || this.closed) throw error
      }
    }

    const lane = await this.acquireLane(hostId, options.signal, {
      relayPolicy,
      allowMainRelay: relayPolicy === 'any',
      ...(options.bypassP2pBackoff ? { bypassP2pBackoff: true } : {}),
      ...(relayOnly ? { relayOnly } : {}),
    })
    options.onLane?.(lane)
    const stream = await lane.openStream(target, meta, options)
    return { stream, lane }
  }

  /**
   * 按需在目标主机的数据面上打开一条逻辑流。
   * 若复用的既有连接在开流瞬间恰好因空闲超时断开，自动透明重建一次后重试。
   */
  async openDataStream(
    hostId: string,
    target: LaneTarget,
    meta?: Record<string, unknown>,
    options: OpenDataStreamOptions = {},
  ): Promise<MuxStream> {
    const opened = await this.openDataStreamWithLane(hostId, target, meta, options)
    return opened.stream
  }

  /** 关闭指定主机的所有数据面连接及进行中的拨号。 */
  closeHost(hostId: string): void {
    for (const [key, pending] of [...this.pendingDials.entries()]) {
      if (pending.hostId !== hostId) continue
      this.pendingDials.delete(key)
      pending.controller.abort(new Error('Host data lane closed'))
    }
    const active = this.activeLanes.get(hostId)
    if (active) {
      this.activeLanes.delete(hostId)
      active.close()
    }
    const relayed = this.relayedLanes.get(hostId)
    if (relayed) {
      this.relayedLanes.delete(hostId)
      relayed.close()
    }
    const draining = this.drainingLanes.get(hostId)
    if (draining) {
      this.drainingLanes.delete(hostId)
      for (const lane of [...draining]) lane.close()
    }
  }

  /** 关闭所有主机的全部数据面连接并拒绝后续建连。 */
  closeAll(): void {
    if (this.closed) return
    this.closed = true
    const hostIds = new Set<string>([
      ...[...this.pendingDials.values()].map((pending) => pending.hostId),
      ...this.activeLanes.keys(),
      ...this.relayedLanes.keys(),
      ...this.drainingLanes.keys(),
    ])
    for (const hostId of hostIds) this.closeHost(hostId)
  }

  private async acquireLane(
    hostId: string,
    signal?: AbortSignal,
    dialOptions: DialDataLaneOptions = {},
  ): Promise<ClientDataLane> {
    const relayPolicy = resolveDataLaneRelayPolicy(dialOptions)
    const { leg } = dialOptions
    const relayOnly = dialOptions.relayOnly === true || leg === 'relay'
    const existing = this.reusable(hostId, dialOptions)
    if (existing) return existing

    const dialKey = [
      hostId,
      ...(relayPolicy === 'any' ? [] : [relayPolicy]),
      ...(relayOnly ? ['relay'] : []),
      ...(leg ? [`leg:${leg}`] : []),
    ].join('\0')
    let pending = this.pendingDials.get(dialKey)
    if (!pending) {
      const controller = new AbortController()
      const promise = this.dialAndWrap(hostId, controller.signal, {
        relayPolicy,
        allowMainRelay: relayPolicy === 'any',
        ...(dialOptions.bypassP2pBackoff ? { bypassP2pBackoff: true } : {}),
        ...(relayOnly ? { relayOnly } : {}),
        ...(leg ? { leg } : {}),
        ...(dialOptions.newPeer ? { newPeer: true } : {}),
      }).finally(() => {
        if (this.pendingDials.get(dialKey)?.controller === controller) {
          this.pendingDials.delete(dialKey)
        }
      })
      // 避免单次调用取消后孤立建连失败触发未捕获 Rejection
      promise.catch(() => {})
      pending = { hostId, controller, promise, waiting: 0 }
      this.pendingDials.set(dialKey, pending)
    }
    const dial = pending
    dial.waiting++

    if (!signal) return dial.promise
    return new Promise<ClientDataLane>((resolve, reject) => {
      const onAbort = (): void => {
        // Any other dial goes on, and what it reaches serves the next stream to the host.
        if (--dial.waiting === 0 && leg) dial.controller.abort()
        reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
      }
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
      dial.promise.then(
        (lane) => {
          signal.removeEventListener('abort', onAbort)
          resolve(lane)
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  private async dialAndWrap(
    hostId: string,
    signal: AbortSignal,
    dialOptions: DialDataLaneOptions,
  ): Promise<ClientDataLane> {
    const dialed = await this.options.dial(hostId, signal, dialOptions)
    if (this.closed || signal.aborted) {
      dialed.channel.close()
      throw new PortRequestError({ code: 'unavailable', message: 'Data lane dial aborted' })
    }

    const rateLimiter = dialed.rateLimited
      ? new TokenBucketRateLimiter({
          bytesPerSecond: this.options.fallbackRateBytesPerSec ?? FALLBACK_RATE_LIMIT_BYTES_PER_SEC,
          now: this.options.now,
        })
      : null

    let unsubscribeDrain: (() => void) | null = null
    const viaMainRelay = dialed.viaMainRelay === true || dialed.routeKind === 'main-relay'
    const viaCommunityRelay =
      dialed.viaCommunityRelay === true || dialed.routeKind === 'community-relay'
    const viaOfficialRelay = dialed.viaOfficialRelay === true || viaCommunityRelay || viaMainRelay
    const lane = new ClientDataLane({
      hostId,
      channel: dialed.channel,
      via: dialed.via,
      viaOfficialRelay,
      viaCommunityRelay,
      viaMainRelay,
      ...(dialed.routeKind ? { routeKind: dialed.routeKind } : {}),
      welcome: dialed.welcome,
      rateLimited: dialed.rateLimited,
      rateLimiter,
      log: this.options.log,
      idleMs: this.options.idleMs,
      keepalive: this.options.keepalive,
      onEnded: () => {
        unsubscribeDrain?.()
        unsubscribeDrain = null
        if (this.activeLanes.get(hostId) === lane) {
          this.activeLanes.delete(hostId)
        }
        if (this.relayedLanes.get(hostId) === lane) this.relayedLanes.delete(hostId)
        const set = this.drainingLanes.get(hostId)
        if (set) {
          set.delete(lane)
          if (set.size === 0) this.drainingLanes.delete(hostId)
        }
      },
    })

    if (dialed.alreadyDrained) {
      // 握手刚完成中继就已发出 drain：放进排空集合允许首条流正常收尾，同时不再接纳后续新流。
      this.moveToDraining(hostId, lane, false)
    } else if (dialOptions.relayOnly) {
      const previous = this.relayedLanes.get(hostId)
      if (previous) this.moveToDraining(hostId, previous, true)
      this.relayedLanes.set(hostId, lane)
      unsubscribeDrain = dialed.onDrained(() => this.moveToDraining(hostId, lane, true))
    } else {
      const previous = this.activeLanes.get(hostId)
      if (previous && previous !== lane) {
        const degradesPrevious =
          !previous.closed &&
          !previous.draining &&
          ((viaOfficialRelay && !previous.viaOfficialRelay) ||
            (viaCommunityRelay && !previous.viaCommunityRelay) ||
            (viaMainRelay && !previous.viaMainRelay) ||
            (lane.routeKind === 'p2p' && runsOnLeg(previous.routeKind, 'direct')))
        if (degradesPrevious) {
          // Do not replace a stronger lane with a more restricted relay's or a punched one.
          this.moveToDraining(hostId, lane, false)
          return lane
        }
        this.moveToDraining(hostId, previous, true)
      }
      this.activeLanes.set(hostId, lane)
      unsubscribeDrain = dialed.onDrained(() => {
        this.moveToDraining(hostId, lane, true)
      })
    }

    return lane
  }

  private moveToDraining(hostId: string, lane: ClientDataLane, closeIfIdle: boolean): void {
    if (lane.closed) return
    if (this.activeLanes.get(hostId) === lane) {
      this.activeLanes.delete(hostId)
    }
    if (this.relayedLanes.get(hostId) === lane) this.relayedLanes.delete(hostId)
    let set = this.drainingLanes.get(hostId)
    if (!set) {
      set = new Set()
      this.drainingLanes.set(hostId, set)
    }
    set.add(lane)
    lane.markDraining(closeIfIdle)
  }
}
