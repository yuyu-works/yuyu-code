// The desktop app as a device of other hosts: one connection to each known host, kept up with
// backoff, pairing with the host of a pasted link, and adding a machine over SSH. Each session's
// host protocol reaches main through a port of its own, with its binary values carried as byte
// streams. A host of version 2 keeps the session through a drop for a while: the link
// acknowledges what it receives, resumes with the welcome's token, keeps main's port, and sends
// again the requests the host did not read.

import { TWO_WAY_FEATURE, canPairTwoWay } from '@shared/remote/two-way'
import type { TwoWayPairing, TwoWayPeer, OfferedHost } from './two-way'
import { PRO_RELAY, SPONSOR_NODES } from '@shared/yuyu/features'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import type { BrowserForward } from '@shared/browser'
import type { DaemonGrantAnswer, DaemonTarget } from '@shared/host-control'
import { portError } from '@shared/hosts-text'
import { LOCAL_ONLY } from '@shared/log/process-log'
import {
  RD_RELAY_FEATURE,
  type RdRelayBinding,
  type RdRelayGrant,
  type RdRelayReason,
} from '@shared/remote/rd-relay'
import { REMOTE_DESKTOP_ID, type RemoteDesktopViewerError } from '@shared/remote-desktop'
import { READS_REPLACES_FEATURE } from '@shared/remote-desktop-comeback'
import { RdRelayControl } from './rd-relay-control'
import { isHostGone, RdRelayFailure, type RdRelay } from './rd-relay'
import type { PortChannel } from '@shared/port-channel'
import { PortRequestError } from '@shared/port-rpc'
import { Acknowledger } from '@shared/remote/acks'
import type { ChannelMessage } from '@shared/remote/channel'
import { DATA_LANE_FEATURE, type LaneTarget } from '@shared/remote/data-lane'
import { addressKey, isLocalHost } from '@shared/remote/address'
import { deviceId, normalizeDeviceName, isDeviceModel } from '@shared/remote/device'
import { startDeviceChannel, type DeviceChannel } from '@shared/remote/device-channel'
import {
  DISCOVER_PROLOGUE,
  deviceDiscovery,
  parseReverseGrant,
  REVERSE_HOST_FEATURE,
  reverseHostRelay,
  type DiscoveredHost,
  type DiscoveredHosts,
  type PairGroup,
  type PairTranscript,
  type ReverseGrant,
  type ReverseHost,
} from '@shared/remote/discovery'
import type { AccountAttachResult } from '@shared/remote/host-admin'
import {
  behindOf,
  DEVICE_KEEPALIVE,
  DEVICE_RELAY_KEEPALIVE,
  Keepalive,
  KEEPALIVE_VERSION,
  keepaliveMessage,
  RELAY_WAITING_EARLY_COMPARE_MS,
  type KeepaliveTimings,
  type Ping,
  type Pong,
} from '@shared/remote/keepalive'
import {
  AWAY_COMPARE_MS,
  CARRY_RATIO,
  CompareTimer,
  MOVE_RATIO,
  PathPings,
  PathTimes,
  PROBE_TIMEOUT_MS,
  RECENT_DROP_COOLDOWN_MS,
  clearlyBetter,
  effectiveRtt,
  failurePenalty,
  rankPaths,
  shouldCarry,
  shouldMove,
  type PathRef,
} from '@shared/remote/paths'
import {
  foldedHost,
  mergeHostAliases,
  normalizeHostDisplayName,
  normalizeHostRelayRoute,
  PAIR_HOST_TIMEOUT_MS,
  sameSshAddress,
  sameWslDistro,
  type ClientRelayNodes,
  type ClientRelayOfficialNode,
  type ClientRelayOwnNode,
  type HostConnection,
  type RelayProblem,
  type HostPairingFailure,
  type HostPairingState,
  type HostRelayRoute,
  type HostStatus,
  type KnownHost,
  type SshAddFailure,
  type SshAddress,
  type SshManageAction,
  type SshManageFailure,
  type SshManageResult,
  type SshRoute,
  type WslAddFailure,
  type WslManageAction,
  type WslManageFailure,
  type WslManageResult,
  type WslPauseReason,
  type WslRoute,
  type WslStartupMode,
} from '@shared/remote/hosts'
import type { KeyPair } from '@shared/remote/noise'
import {
  isP2pMessage,
  P2P_DATA_FEATURE,
  P2P_DATA_LABEL,
  P2P_FEATURE,
  P2pBackoff,
  P2pPunchError,
  parseP2p,
  PeerOffer,
  type P2pFailureReason,
  type PeerSystem,
} from '@shared/remote/p2p'
import type { Transport } from '@shared/remote/transport'
import {
  isPadded,
  PATH_TRIAL_FEATURE,
  PathTrial,
  timePaths,
  tryChannel,
  tryPaths,
  type TimedPath,
} from '@shared/remote/trial'
import { pairingCode, type PairingPayload } from '@shared/remote/pairing'
import {
  HOSTS_FEATURE,
  MAX_ENABLED_OWN_RELAYS,
  MAX_REGIONS,
  decodeRelayBytes,
  hostOwnRelays,
  hostsPath,
  parseRelayHosts,
  parseRelayInfo,
  relayInfoPath,
  relayOrigin,
  isOwnRelay,
  relayList,
  trustedRelay,
  type HostRelay,
  type OwnRelayEndpoint,
  type RelayGroup,
  type RelayPolicy,
  type RelayRegion,
  type RelayRoutingMode,
} from '@shared/remote/relay'
import { dialRelay, type RelayAttempt, type RelayEndpoint } from '@shared/remote/relay-device'
import {
  REGIONS_CHANNEL_FEATURE,
  SPONSORS_CHANNEL_FEATURE,
  SPONSOR_HANDICAP_MS,
  parseRelayOwn,
  parseRelayPreference,
  serializeRelayPreference,
  sortOfficialRelayNodes,
  type ListedRegion,
  type RankedRegion,
  type RelayPreferMessage,
  type RelayPreferSponsorMessage,
  type RelayPreference,
} from '@shared/remote/relay-regions'
import { webSocketTransport } from '@shared/remote/websocket-transport'
import {
  ACCOUNT_ATTACH_FEATURE,
  BROWSER_FEATURE,
  COMMAND_REFS_FEATURE,
  IMAGE_REFS_FEATURE,
  PLUGIN_AGENTS_FEATURE,
  PLUGIN_FRAMES_FEATURE,
  PLUGIN_PAGES_FEATURE,
  MAX_PACE_MS,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  RESPONSE_STREAM_FEATURE,
  RESUME_MS,
  RESUME_VERSION,
  STANDBY_FEATURE,
  STRUCTURED_DIFF_FEATURE,
  TOOL_DIGESTS_FEATURE,
  TOOL_OUTPUT_APPEND_FEATURE,
  isAccountId,
  isClientId,
  parseAddresses,
  parseClosing,
  parseHostRenamed,
  parseRelayMoved,
  parseWelcome,
  type ClosingReason,
  type DirectAddress,
  type Hello,
  type Pace,
  type Welcome,
} from '@shared/remote/protocol'
import { AsideConnection } from '@shared/remote/standby'
import { BYTES_FEATURE } from '@shared/remote/streams'
import type { RemoteTransferRoute } from '@shared/remote/transfers'
import type { MuxStream } from '@shared/remote/stream-mux'
import type { LogFn } from '../agent-host/storage'
import { compareVersions } from '../agent-host/versions'
import { updaterUserAgent } from '../main/update-sources'
import { ClientForwards } from './client-forwards'
import { MainPort } from './client-main-port'
import {
  ClientDataLanePool,
  resolveDataLaneRelayPolicy,
  stricterRelayPolicy,
  ClientDataLane,
  type DataLaneLeg,
  type DataLaneRelayPolicy,
  type DataLaneRouteKind,
  type DialDataLaneOptions,
  type DialedDataLane,
  type OpenDataStreamOptions,
  type OpenedDataStream,
} from './data-lane'
import {
  dial,
  pathKey,
  probe,
  RelayMissed,
  type Candidate,
  type Connect,
  type RelayRoute,
  type Via,
} from './dial'
import { publicKeyBytes } from './devices'
import { connectTransport } from './direct'
import type { HostStore } from './hosts'
import { LinkRequests, type RequestWire } from './link-requests'
import {
  INSTALL_TIMEOUT_MS,
  isRemoteDownloadFailure,
  lastLines,
  parseSetupReport,
  parseUninstallReport,
  relayInstallOverSsh,
  runSsh,
  SETUP_TIMEOUT_MS,
  setupScript,
  SSH_LOOPBACK,
  SshForward,
  SYSTEM_SSH,
  uninstallRun,
  unsupportedSystem,
  verifiedInstallPlan,
  type SshDevice,
  type SshHostInfo,
  type SshProblem,
  type SshProgram,
  type SshRun,
  type SshSetupReport,
} from './ssh'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import {
  defaultWslProgram,
  isWslDownloadFailure,
  isWslUnsupportedInstallOutput,
  parseWslSetupReport,
  relayInstallOverWsl,
  runWsl,
  startSystemdServiceScript,
  WSL_KEEPALIVE_STOP_TIMEOUT_MS,
  WslForward,
  WslKeepalive,
  wslSetupScript,
  type WslPidListener,
  type WslProblem,
  type WslProgram,
  type WslRun,
  type WslSetupReport,
} from './wsl'

/** How long a known host has from the handshake to its welcome. */
const WELCOME_TIMEOUT_MS = 15_000

/** How long a standby has to answer the promotion with a welcome. */
const PROMOTE_TIMEOUT_MS = 5_000

/** How often the network interfaces are read for a change, which compares the paths again. */
const NETWORK_CHECK_MS = 5_000

/** How long after a welcome on the relay the direct addresses are tried. */
const COMPARE_AFTER_MS = 3_000

/** Anti-flap cooldown before failing back to a recovered higher-priority relay tier. */
export const FAILBACK_COOLDOWN_MS = 60_000

/** The most other relay regions a comparison tries. */
const MAX_REGION_CANDIDATES = 2

/** The most fastest active community regions included in a cold-start or pairing dial race. */
const PAIRING_FAST_REGIONS = 3

/** Minimum interval between automatic background relay-discovery heal probes for offline hosts. */
const AUTO_HEAL_COOLDOWN_MS = 60_000

/** 数据面拨号时直连地址相对中继的优先窗口（毫秒）：局域网直连直接胜出且不占用中继槽位。 */
const DATA_LANE_DIRECT_HEAD_START_MS = 250

/** How long after a standby ended another is joined. */
const REJOIN_MS = 10_000

/** The longest wait between tries, which a host that needs an update also waits. */
const MAX_RETRY_MS = 60_000
/** How often a host that turned this computer away as another account's is tried again. */
const TURNED_AWAY_MS = 10 * 60_000

/** How long a host that just added this computer has to take its own host in turn. */
const REVERSE_TIMEOUT_MS = 20_000

/** 为未登录的 daemon 挂载账号凭证时的加密 RPC 超时时间。 */
const ACCOUNT_ATTACH_TIMEOUT_MS = 20_000

const PAIRING_ROLLBACK = 'pairing-rollback-v2'
const PAIRING_ROLLBACK_TIMEOUT_MS = 5_000

/** Messages kept while a new pairing's session has no link yet; more are dropped. */
const MAX_QUEUED = 1000
/** How many messages wait for the session's next connection: a punch says a few dozen at most. */
const MAX_UNSENT = 64
/** How long a way to the host waits for the session it has to be asked over. */
const SESSION_WAIT_MS = 10_000
/** How long the host has to come to a relay, and this computer to meet it there. */
const RD_RELAY_JOIN_MS = 30_000
/**
 * How long the host then has to answer there. TCP waits twice as long after each loss, so on a bad
 * line a new connection is through sooner than an answer this late.
 */
const RD_RELAY_ANSWER_MS = 8_000
/** How long a host has to answer its session, once it is gone from such a relay. */
const RD_HOST_ANSWER_MS = 3_000
/** By then a relay has found out that a connection's line broke, and freed its place. */
const RELAY_NOTICES_MS = 60_000
/** How long to wait before asking a relay again that still counts such a connection. */
const RELAY_PLACE_WAITS_MS = [1_000, 2_000, 5_000]

/** How long a try through SSH has, which may log in through jump hosts first. */
const SSH_TIMEOUT_MS = 45_000

/** Interval (ms) between WSL cold-start port probes while a freshly launched daemon boots. */
const WSL_COLD_START_PROBE_INTERVAL_MS = 500

/** Maximum additional WSL cold-start port probes on initial boot/restart before backing off. */
const WSL_COLD_START_PROBES = 10

/** How `kettu ssh-setup` exits when the daemon is not running, as `kettu status` does. */
const NOT_RUNNING = 3

/** About 1 s after the first failure, doubling to a minute, give or take a fifth. */
export function retryDelay(failures: number): number {
  const base = Math.min(MAX_RETRY_MS, 1000 * 2 ** Math.max(0, failures - 1))
  return Math.round(base * (0.8 + Math.random() * 0.4))
}

/**
 * A relay region that a connection joined through says it drains; `leave` closes that connection,
 * whose session then reconnects through another region.
 */
export type RegionDrained = (url: string, leave: () => void) => void

/** The relay regions as this computer reaches hosts through them. */
export interface ClientRegions {
  /** A host's `relay.regions`. */
  hostRegions(hostId: string, value: unknown): Promise<void>
  /** A host's `relay.sponsors`. */
  hostSponsors?(hostId: string, value: unknown): Promise<void>
  /** The host's regions in the order to try them; null where those of `GET /v1` are used. */
  ranked(hostId: string): RankedRegion[] | null
  /** 数据面专用官方中继排序：优先非排空 `bulk` 节点，无健康 `bulk` 时回落常规节点并标记限速。 */
  rankedForData?(hostId: string): { regions: RankedRegion[]; fallbackRateLimited: boolean } | null
  /** 判断指定官方中继 origin 是否带有 `bulk: true` 大流量标记。 */
  regionBulk?(url: string): boolean
  /**
   * Active official regions from the verified signed list, sorted by measured device RTT
   * (including bare-IP pinned nodes with verified pins). Empty when no relay token is held.
   */
  activeRegions?(): RankedRegion[]
  /** What to tell a host of this computer's fastest regions; null before they are timed. */
  preferMessage(): RelayPreferMessage | null
  /** The same of the sponsor nodes, for a host that reads it. */
  preferSponsorMessage?(): RelayPreferSponsorMessage | null
  /** A relay's try ended, for the day's report. */
  dialed(url: string, outcome: RelayAttempt): void
  /** The relay a session went through says its region drains. */
  drained(url: string): void
  /** Records a connection drop or failure on an official relay region. */
  failed?(url: string): void
  /** Whether an official region is currently marked as draining. */
  isDrained?(url: string): boolean
  /** Whether an official region is currently cooling down after recent failures. */
  isCoolingDown?(url: string): boolean
  /** Authoritative group classification (`'official'`, `'community'`, or `'main'`) from the signed list. */
  regionGroup?(url: string): RelayGroup | 'main' | null
  /** Server-reported load penalty in ms for an official region, or 0. */
  regionPenalty?(url: string): number
  /**
   * Of the relays a welcome, a code or `GET /v1` named, those that may get the token in hand: all
   * with a relay token or where the main relay takes none, else the main relay alone.
   */
  allowed(urls: string[]): string[]
  /** Whether `url` is a verified official Kettu relay origin (domain or signed-list node). */
  isOfficialUrl?(url: string): boolean
  /** The id the signed list gives the region at `url`, or null. */
  regionId?(url: string): string | null
  /** The name the signed list gives the region at `url`, or null. */
  regionName?(url: string): string | null
  /** Localized name map for the region at `url` from the signed list, or null. */
  regionNames?(url: string): Record<string, string> | null
  /** Unified RTT for the official region at `url`, or null when unmeasured. */
  regionRtt?(url: string): number | null
  /** Current client-side relay preference. */
  getPreference?(): RelayPreference
  /** Updates the client-side relay preference; returns true when it changed. */
  setPreference?(next: RelayPreference): boolean
  /** Last measured device-to-own-relay RTT for `origin`, or null when unmeasured. */
  ownRtt?(origin: string): number | null
  /** Measures device-to-own-relay RTT for self-hosted relays without sending Kettu tokens. */
  measureOwnRelays?(relays: readonly RelayRegion[], all?: boolean): Promise<void>
  /** Forces a fresh RTT probe across all official regions and known own relays. */
  measureClientRelays?(ownRelays?: readonly RelayRegion[]): Promise<void>
  /** 所有可选官方中继区域，支持按当前使用中的节点集合优先排序。 */
  officialNodes?(inUseUrls?: ReadonlySet<string>): {
    id: string
    url: string
    name?: string
    names?: Record<string, string>
    group?: RelayGroup
    operator?: 'sponsor'
    remoteDesktop?: boolean
    rtt: number | null
  }[]
  /** Whether `url` is a node someone shares. */
  isSponsor?(url: string): boolean
  proPool?(url: string): ListedRegion['proPool']
  /** Whether `url` is such a node while Use official nodes only is on: none is dialed or kept. */
  barred?(url: string): boolean
}

/** The Kettu relay, as this computer reaches hosts through it. */
export interface RelayClient {
  /** The main relay's origin, tried for every host on the relay. */
  main: string
  /**
   * What this computer gives the relays now: its relay token, or its access token where they
   * take no other; null while it is signed in to no Kettu account.
   */
  token(): string | null
  /**
   * What the cloud relay at `url` gets instead of `token`: a listed node its own token, or null
   * while there is none, when it is not asked. Absent, every cloud relay gets `token`.
   */
  tokenFor?(url: string): string | null
  /** A listed node has no token here, or did not take it: new ones are to be had. */
  nodeRefused?(url: string): void
  /** Opens a socket to a relay, through the pin of a region at an IP address. */
  openSocket(url: string, pin?: string): WebSocket
  /** The relay regions; without them, the relays of `GET /v1` in their order. */
  regions?: ClientRegions
  /** An official relay refused the active credential (4401); `token` is the credential refused. */
  unauthorized?(token: string): void
  /**
   * Reads JSON from a relay's URL, with the relay/access token as a bearer token when given and
   * optional certificate pin for verified IP-based regions; rejects when the relay cannot be
   * reached. Without it the account's hosts cannot be listed.
   */
  fetchJson?(url: string, token?: string, pin?: string): Promise<{ status: number; body: unknown }>
  /** Legacy single enabled self-hosted relay for host discovery. */
  ownRelay?(): { url: string; pin: string | null; key: string } | null
  /** All enabled self-hosted relays (each with its own isolated key) for multi-relay host discovery. */
  ownRelays?(): readonly {
    id?: string
    name?: string | null
    url: string
    pin: string | null
    key: string
  }[]
}

/** 经 `GET /v1/hosts` 列出主机的中继端点；`own: true` 表示来自自建中继。 */
type DiscoveredRelay = { url: string; pin?: string; own?: true }

/** A host of the account that may be paired with, and the relays that listed it. */
type AccountHost = DiscoveredHost & { relays: DiscoveredRelay[] }

type AccountHosts =
  { state: 'ok'; hosts: AccountHost[] } | Exclude<DiscoveredHosts, { state: 'ok' }>

export interface HostClientOptions {
  rdRelay?: RdRelay
  rdNodeName?(grant: RdRelayGrant): string
  twoWay?: TwoWayPairing
  /** The desktop app's own key as a device, separate from its key as a host. */
  key: KeyPair
  hosts: HostStore
  /** Who says hello: kind `desktop` or `daemon`, the app's version and the system. */
  client: Hello['client']
  /** 是否在 hello 能力位里声明支持内置浏览器调用；缺省为 true，无头 daemon 设为 false。 */
  browser?: boolean
  /** This computer's name, which pairing suggests. */
  name(): string
  /**
   * The Kettu account this computer is signed in to, which its hellos name; null or absent for
   * none. Hosts of another account are folded away and not connected.
   */
  account?(): string | null
  /** A port to main for a welcomed host's session; null when there is none yet, and asked again. */
  openMainPort?(hostId: string): Promise<PortChannel | null>
  /** 可选直连事件路由钩子：高频事件直发渲染窗口，主进程仅保留控制面和轻量元数据。 */
  dispatchToMain?(hostId: string, message: unknown, toMain: (msg: unknown) => void): void
  /** 远端主机连接关闭时通知直连事件路由器清理对应主机的节流器。 */
  hostPortClosed?(hostId: string): void
  /** The hosts or their connections changed. */
  changed(): void
  /** How a pairing goes, for the Add host that pasted its link. */
  pairing(pairId: number, state: HostPairingState): void
  /**
   * Letting a host this computer was just added to use it in turn: this computer's own host as
   * that host keeps it, null while it serves no devices through the relay, and adding that
   * host's device here, false when it could not be.
   */
  reverse?: { own(): ReverseHost | null; grant(grant: ReverseGrant): Promise<boolean> }
  daemonAccount?: {
    epoch(): number | null
    grant(target: DaemonTarget, ready: () => boolean): Promise<DaemonGrantAnswer>
    check(): void
  }
  log: LogFn
  connect?: Connect
  /** The relay; absent, hosts are reached directly alone. */
  relay?: RelayClient
  /** WebRTC peer-to-peer backend for direct NAT traversal; null/absent disables P2P. */
  peers?(): PeerSystem | null
  /** Reports anonymous aggregate P2P punch outcomes for the daily relay report. */
  punched?(opened: boolean, reason?: P2pFailureReason): void
  /** Initial client-side relay preference (`'auto'`, `'official:<id>'`, or `'own:<origin>'`). */
  relayPreference?: RelayPreference | string
  /** How long a try has to finish a handshake. */
  timeoutMs?: number
  /** The same through SSH. */
  sshTimeoutMs?: number
  /** The ssh to run; the system's by default. */
  ssh?: SshProgram
  /** The wsl.exe to run on Windows; `%SystemRoot%\System32\wsl.exe` by default. */
  wsl?: WslProgram
  /** How long a WSL bridge dial may wait for a finished handshake. */
  wslTimeoutMs?: number
  /** How long stopping a WSL keepalive waits for its child tree to exit before continuing. */
  wslKeepaliveStopTimeoutMs?: number
  /** Interval (ms) between WSL cold-start port probes while a newly started daemon boots. */
  wslProbeIntervalMs?: number
  /** Maximum additional WSL cold-start port probes before falling back to retry backoff. */
  wslColdStartProbes?: number
  /** Reports spawned/exited `wsl.exe` PIDs to Main for crash-orphan cleanup. */
  onWslPid?: WslPidListener
  /** Optional override for local-download + WSL-pipe install fallback. */
  relayWslInstall?: (params: {
    distro: string
    version: string
    system: SshSetupReport['system']
    noService?: boolean
    checksums?: string
    signal: AbortSignal
  }) => Promise<WslRun | null>
  /**
   * The script that installs the daemon's `version`; the release's own by default, which carries
   * the checksums of its packages as verified against the release key. Rejects when none could be.
   */
  installScript?: (version: string, signal: AbortSignal) => Promise<string>
  /** The hosts the user disconnected before this process restarted, which stay so. */
  disconnected?: readonly string[]
  /**
   * Optional override for the local-download + SSH-pipe fallback used when remote `install.sh`
   * cannot reach download sources directly.
   */
  relayInstall?: (params: {
    address: SshAddress
    version: string
    system: SshSetupReport['system']
    checksums?: string
    signal: AbortSignal
  }) => Promise<SshRun | null>
  retryDelay?: (failures: number) => number
  now?: () => number
  /** When a quiet host is pinged and given up, DEVICE_KEEPALIVE unless a test shortens it. */
  keepalive?: KeepaliveTimings
  /** How long a dropped resumable session stays held before closing; RESUME_MS unless a test shortens it. */
  resumeMs?: number
  /** A host's ranked relay regions changed: it said its regions, or this computer timed its own. */
  regionsChanged?(hostId: string): void
  /** How often the network interfaces are read for a change; null reads them never. */
  networkCheckMs?: number | null
  /** Optional network interface reader override, for deterministic tests. */
  networkInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>
  /** How long a host has to answer about a Remote Desktop, unless a test shortens it. */
  rdAnswerMs?: number
  /** Delay before comparing alternate paths after a relay or address update. */
  compareAfterMs?: number
  /** When paths left in doubt are tried again, COMPARE_AGAIN_MS unless a test shortens it. */
  compareAgainMs?: number
  /** How long a known host has to welcome this computer; 15 s when absent. */
  welcomeTimeoutMs?: number
  /** Anti-flap cooldown (ms) before failing back to a recovered higher-priority relay tier; defaults to 60s. */
  failbackCooldownMs?: number
  /** Minimum interval (ms) between automatic background relay-discovery heals; null disables it. */
  autoHealMs?: number | null
  /** This computer's own host public key (base64), excluded during background relay auto-heal. */
  ownKey?(): Promise<string | null>
  /** Local ports owned by Kettu itself that browser forwards must never bind directly. */
  isForwardPortReserved?(port: number): boolean
  /** 客户端数据面零活跃流时的空闲回收超时（毫秒），默认 60 秒。 */
  dataLaneIdleMs?: number
  /** 数据面回落至非 `bulk` 官方中继时的保守发送速率上限（字节/秒）。 */
  dataLaneFallbackRateBytesPerSec?: number
  /** 数据面拨号时直连相对中继的优先等待窗口（毫秒），默认 250 ms。 */
  dataLaneDirectHeadStartMs?: number
}

type SessionEnd = { welcomed: boolean; reason: ClosingReason | null }

interface SessionHandlers {
  welcomed(welcome: Welcome): void
  addresses(addresses: DirectAddress[]): void
  renamed(name: string): void
  hostRenamed(name: string): void
  /**
   * The host protocol's messages and stream bytes, and the channel's own the session does not
   * read itself; until a handler takes them they wait, as while a pairing is being added.
   */
  message?(message: ChannelMessage): void
  ended(end: SessionEnd): void
}

/** One connection to a host past its handshake: its welcome, then the host protocol around it. */
class HostSession {
  readonly rd = new RdRelayControl()
  welcome: Welcome | null = null
  private closing = false
  private attachAllowed = false
  daemonEpoch?: number
  skipDaemonBackfill = false

  canAttach(welcome: Welcome): boolean {
    return this.attachAllowed && this.open && !this.closing && this.welcome === welcome
  }
  private handlers: SessionHandlers = IGNORED
  private reason: ClosingReason | null = null
  private readonly waiting: ChannelMessage[] = []
  private over = false
  private timer: ReturnType<typeof setTimeout> | null = null
  /** From version 3, notices a host that stopped answering on an open connection. */
  private keepalive: Keepalive | null = null
  /** Times the path by this connection's pings, once a link has the session. */
  private pings: PathPings | null = null
  /** Called after each answered ping of `pings`. */
  private timed: (() => void) | null = null
  private waitingRequests = false
  private takenOver = false
  /** 尚未交接给 HostLink 前发出的内部控制 RPC（固定 id=0，不推进服务端 lastRequest）。 */
  private pendingPreCall: ((answer: { result: unknown } | { error: string }) => void) | null = null
  /** 交接给 HostLink 前已在本会话内消费掉的 outbox 消息数，供交接后精确对齐 ack 序号。 */
  private preConsumed = 0
  private returnCommit: { id: string; resolve(saved: boolean): void } | null = null
  /** Whoever waits for the host's next answer to a ping. */
  private readonly asking = new Set<(answered: boolean) => void>()

  constructor(
    readonly channel: DeviceChannel,
    readonly via: Via,
    private readonly log: LogFn,
    private readonly timings: KeepaliveTimings = 'relay' in via
      ? DEVICE_RELAY_KEEPALIVE
      : DEVICE_KEEPALIVE,
    /** Early non-destructive path compare callback for waiting relay requests. */
    private readonly earlyCompare?: () => void,
  ) {}

  get open(): boolean {
    return this.welcome !== null && !this.over
  }

  get removedOnClose(): boolean {
    return this.over && this.reason === 'removed'
  }

  /**
   * Has `pings` time the path from the welcome on, or from now when that came before; `timed`
   * hears of each answer.
   */
  timePath(pings: PathPings, timed: () => void): void {
    this.pings = pings
    this.timed = timed
    if (this.keepalive) pings.begin()
  }

  /** Resolves once the path's last round trip is not being checked. */
  async pathChecked(): Promise<void> {
    await this.pings?.checked()
  }

  /** How long, in ms, more has waited at the host than the path carries; 0 while it does not. */
  get backlogMs(): number {
    return this.pings?.backlogMs ?? 0
  }

  /** Counts from now on how much comes in beyond what always does. */
  countMore(): () => number {
    return this.pings?.countMore() ?? (() => 0)
  }

  /** True while a keepalive ping is outstanding with no traffic heard since it was sent. */
  get pingPending(): boolean {
    return this.keepalive?.pingPending ?? false
  }

  /** Updates whether this session currently has requests waiting for an answer. */
  setWaiting(waiting: boolean): void {
    this.waitingRequests = waiting
    this.keepalive?.setWaiting(waiting)
  }

  /**
   * Reads the host's messages from here on, the ones already waiting first, so `handlers` are set
   * before any arrives. Without a welcome within `welcomeTimeoutMs` the connection ends; null
   * waits as long as the host's owner takes to decide on a pairing. A connection taken over from
   * aside skips what came on it before the welcome: the host's standby notice, or what the session
   * sent there before, which the host sends again after it.
   */
  start(handlers: SessionHandlers, welcomeTimeoutMs: number | null, takenOver = false): void {
    this.handlers = handlers
    this.takenOver = takenOver
    if (welcomeTimeoutMs !== null) {
      this.timer = setTimeout(() => {
        if (this.welcome) return
        // Ended now, as when a host goes silent later: a stopped one never finishes the close.
        this.channel.close()
        this.end()
      }, welcomeTimeoutMs)
    }
    this.channel.onMessage((value) => this.receive(value))
    this.channel.onBytes((stream, data) => {
      this.keepalive?.heard()
      this.pings?.hold()
      this.pass({ kind: 'bytes', stream, data })
    })
    this.channel.onPart((long) => {
      this.keepalive?.coming()
      if (long) this.pings?.hold()
    })
    void this.channel.closed.then(() => this.end())
  }

  /** Hands the session to whoever takes it from here, as a link takes a pairing's. */
  handOver(handlers: SessionHandlers): void {
    this.handlers = handlers
    if (!handlers.message) return
    for (const message of this.waiting.splice(0)) handlers.message(message)
  }

  /** 读取并清零交接前消费掉的 outbox 消息计数，由 HostLink.adopt 同步给 ack 追踪器。 */
  consumePreCount(): number {
    const count = this.preConsumed
    this.preConsumed = 0
    return count
  }

  /** Finish on this authenticated channel before exposing it as a host link. */
  commitReturn(id: string): Promise<boolean> {
    if (!this.open || this.returnCommit) return Promise.resolve(false)
    return new Promise((resolve) => {
      this.returnCommit = { id, resolve }
      this.send({ type: 'two-way', step: 'done', id })
    })
  }

  /** One pre-adoption request at a time. Id 0 stays outside the link's request sequence. */
  callBeforeAdopt(
    method: 'account.attach' | 'pairing.rollback',
    params: unknown,
    timeoutMs: number,
  ): Promise<{ result: unknown } | { error: string }> {
    if (!this.open || this.pendingPreCall) return Promise.resolve({ error: 'unavailable' })
    return new Promise((resolve) => {
      const finish = (answer: { result: unknown } | { error: string }): void => {
        if (this.pendingPreCall !== finish) return
        this.pendingPreCall = null
        clearTimeout(timer)
        resolve(answer)
      }
      const timer = setTimeout(() => finish({ error: 'timeout' }), timeoutMs)
      this.pendingPreCall = finish
      this.send({ type: 'request', id: 0, method, params })
    })
  }

  send(value: unknown): void {
    this.channel.send(value).catch((error: unknown) => {
      if ((value as { method?: unknown } | null)?.method === 'account.attach') return
      this.log('warn', `A message for a host could not be sent: ${(error as Error).message}`)
    })
  }

  /** What main's requests go on while this session is the link's. */
  wire(): RequestWire {
    const { channel } = this
    return {
      send: (value) => this.send(value),
      sendBytes: (stream, data) => channel.sendBytes(stream, data),
      buffered: () => channel.buffered(),
      drained: () => channel.drained(),
      bytes: this.welcome?.features.includes(BYTES_FEATURE) ?? false,
    }
  }

  close(): void {
    this.closing = true
    this.rd.close()
    this.channel.close()
  }

  ping(): void {
    this.send({ type: 'ping' } satisfies Ping)
  }

  /** Pings now, as after the network changed, so a connection that went is noticed soon. */
  pingNow(): void {
    this.keepalive?.pingNow()
  }

  /** Whether the host answers here `within` so many milliseconds. */
  answers(within: number): Promise<boolean> {
    if (!this.open || !this.keepalive) return Promise.resolve(false)
    return new Promise((resolve) => {
      const done = (answered: boolean): void => {
        clearTimeout(timer)
        this.asking.delete(done)
        resolve(answered)
      }
      const timer = setTimeout(() => done(false), within)
      this.asking.add(done)
      if (this.pings) this.pings.ping()
      else this.ping()
    })
  }

  private answered(answered: boolean): void {
    for (const done of [...this.asking]) done(answered)
  }

  /**
   * Gives the connection up without ending it, as a move does with the one it leaves: nothing more
   * is read or handled here, and its end is not the session's.
   */
  release(): DeviceChannel {
    this.over = true
    this.rd.close()
    if (this.timer) clearTimeout(this.timer)
    this.keepalive?.stop()
    this.pings?.stop()
    this.answered(false)
    this.waiting.length = 0
    this.handlers = IGNORED
    return this.channel
  }

  private receive(value: unknown): void {
    if (this.over) return
    if (this.keepalive) {
      this.keepalive.heard()
      const own = keepaliveMessage(value)
      if (own === 'ping') {
        this.send({ type: 'pong' } satisfies Pong)
        this.pings?.hold()
      }
      if (own === 'pong') {
        this.pings?.pong(behindOf(value))
        this.timed?.()
        this.answered(true)
      }
      if (own) return
    }
    const type = (value as { type?: unknown } | null)?.type
    if (type === 'closing') {
      this.closing = true
      this.rd.close()
      this.reason = parseClosing(value)?.reason ?? null
      return
    }
    if (!this.welcome) {
      const welcome = parseWelcome(value)
      if (!welcome) {
        // Before it may come what a trial of this path asked for and waited for no longer.
        if (this.takenOver || isPadded(value)) return
        this.log('warn', 'A host answered the hello with something that is no welcome')
        return this.channel.close()
      }
      // parseWelcome tolerates older peers and ignores malformed optional account fields.
      // Require an explicit owner welcome with neither account nor client for delegation.
      const raw = value as Record<string, unknown>
      this.attachAllowed =
        raw.role === 'owner' && raw.account === undefined && raw.clientId === undefined
      this.welcome = welcome
      if (this.timer) clearTimeout(this.timer)
      if (welcome.protocol >= KEEPALIVE_VERSION) {
        this.keepalive = new Keepalive({
          ...this.timings,
          ping: () => (this.pings ? this.pings.ping() : this.ping()),
          beat: () => (this.pings ? this.pings.beat() : this.ping()),
          ...(this.earlyCompare ? { earlyCompare: () => this.earlyCompare?.() } : {}),
          // Ended now as if the network went, so the link reconnects and resumes the session: a
          // stopped host never finishes the close.
          silent: () => {
            this.log('warn', 'A host stopped answering; connecting again')
            this.channel.close()
            this.end()
          },
        })
        this.pings?.begin()
        if (this.waitingRequests) this.keepalive.setWaiting(true)
      }
      return this.handlers.welcomed(welcome)
    }
    const fields = value as Record<string, unknown>
    if (type === 'addresses') this.handlers.addresses(parseAddresses(fields.addresses))
    else if (type === 'renamed') {
      const name = normalizeDeviceName(fields.name)
      if (name) this.handlers.renamed(name)
    } else if (type === 'host.renamed') {
      const name = parseHostRenamed(value)
      if (name) this.handlers.hostRenamed(name)
    }
    // The link counts these too, and keeps the session's own from main.
    this.pass({ kind: 'json', value })
  }

  private pass(message: ChannelMessage): void {
    if (this.over || !this.welcome) return
    // 拦截交接前内部 RPC（id=0）的响应并计入已消费 outbox 计数，其他消息保留给 HostLink。
    if (this.returnCommit && message.kind === 'json') {
      const raw = message.value as Record<string, unknown> | null
      if (raw?.type === 'two-way' && raw.step === 'saved' && raw.id === this.returnCommit.id) {
        this.preConsumed++
        this.returnCommit.resolve(true)
        this.returnCommit = null
        return
      }
    }
    if (this.pendingPreCall && message.kind === 'json') {
      const value = message.value as {
        type?: unknown
        id?: unknown
        result?: unknown
        error?: unknown
      } | null
      if (value && value.id === 0 && (value.type === 'response' || value.type === 'error')) {
        this.preConsumed++
        const resolve = this.pendingPreCall
        if (value.type === 'response') resolve({ result: value.result })
        else {
          const code = (value.error as { code?: unknown } | undefined)?.code
          resolve({ error: typeof code === 'string' ? code : 'internal' })
        }
        return
      }
    }
    if (this.handlers.message) this.handlers.message(message)
    else if (this.waiting.length < MAX_QUEUED) this.waiting.push(message)
  }

  private end(): void {
    if (this.over) return
    this.over = true
    this.rd.close()
    if (this.timer) clearTimeout(this.timer)
    this.keepalive?.stop()
    this.pings?.stop()
    this.answered(false)
    this.waiting.length = 0
    this.returnCommit?.resolve(false)
    this.returnCommit = null
    this.pendingPreCall?.({ error: 'closed' })
    this.handlers.ended({ welcomed: this.welcome !== null, reason: this.reason })
  }
}

const IGNORED: SessionHandlers = {
  welcomed: () => {},
  addresses: () => {},
  renamed: () => {},
  hostRenamed: () => {},
  ended: () => {},
}

/** The session's own messages, which main never hears. */
const OWN: ReadonlySet<unknown> = new Set([
  'addresses',
  'relay',
  'renamed',
  'host.renamed',
  'terminal',
  'relay.regions',
  'relay.sponsors',
  'relay.own',
  'direct-session-learned',
])

/** How often at most a path's changing round trip sends the hosts' status again. */
const RTT_REPORT_MS = 5_000

/** The connection to one known host, tried again with backoff until it is forgotten. */
class HostLink {
  connection: HostConnection = { state: 'connecting' }
  private session: HostSession | null = null
  private trying: AbortController | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private failures = 0
  private closed = false
  /** Main's port for the host's session, kept while the host keeps the session. */
  private readonly mainPort: MainPort
  /** Main's requests not answered yet, sent again when the host did not read them. */
  private readonly requests: LinkRequests
  /** The token of the last welcome, while the host keeps the session for this link to resume. */
  private resumeToken: string | null = null
  private keptTimer: ReturnType<typeof setTimeout> | null = null
  private keptUntil = 0
  /** A host reached over SSH was asked for its port since it was last online. */
  private askedPort = false
  private readonly acks = new Acknowledger((ack) => this.session?.send(ack))
  /** The host's dev servers that its agents opened in this computer's browser. */
  private readonly forwards: ClientForwards
  /** The streams this side opens, uploads and forwards alike, are odd and each above the last. */
  private streams = 1
  /** The relay that joined last, tried first next time. */
  private lastRelay: string | null = null
  /** Each path's round trips and failures, which moving to the fastest goes by. */
  private readonly times: PathTimes
  /** The round trip Settings last heard of, and when. */
  private reportedRtt: number | null = null
  private rttReportedAt = 0
  /** Timestamp of the last initial connect or route move, for 60s anti-flap failback. */
  private lastMoveAt = 0
  /** Scheduled anti-flap failback timer when running on a lower-priority relay tier. */
  private failbackTimer: ReturnType<typeof setTimeout> | null = null
  /** A connection that takes the session over, by a move or a promotion, until its welcome. */
  private taking: HostSession | null = null
  /** The connection a move left, until the host makes it the standby or it ends. */
  private aside: AsideConnection<Via> | null = null
  /** Whether the move asked the host to keep that connection as the standby. */
  private keepAside = false
  /** The relay connection kept beside a session on a path without one, once the host took it. */
  private standby: AsideConnection<Via> | null = null
  /** What the last welcome's host offers: resuming the session, and keeping a standby for it. */
  private resumable = false
  private standbys = false
  /** The last patch pace (ms) sent to the host on the current resumable session. */
  private sentPaceMs = 0
  private comparing: Promise<boolean> | null = null
  private readonly trial = new PathTrial()
  /** Somebody picked a relay here, and no comparison has looked at it yet. */
  private asked = false
  private pickTimer: ReturnType<typeof setTimeout> | null = null
  /** The remote desktops open on relays of their own, which a move ends on hosts up to 0.2.9. */
  private desktops = 0
  /** When the last of them ended, or null: the relay may not have noticed yet. */
  private desktopEndedAt: number | null = null
  /** Aborted once the host's session is gone, and with it what runs beside its connections. */
  private hostSession = new AbortController()
  /** What waits for the session's next connection. */
  private readonly unsent: unknown[] = []
  /** Told of the next welcome. */
  private readonly awaiting = new Set<() => void>()
  /** A comparison waits until nothing in use would end with a move, and when to look again. */
  private putOff = false
  private useTimer: ReturnType<typeof setTimeout> | null = null
  private joining = false
  private readonly compares = new CompareTimer((again) => {
    // A relay picked meanwhile makes it a comparison like any other.
    void this.compare(false, undefined, again && !this.asked)
  })
  private joinTimer: ReturnType<typeof setTimeout> | null = null
  private daemonAttaching = false
  private lastDaemonAttempt?: number
  /** Active P2P offers awaiting answers/candidates on this Control Lane session, keyed by offer id. */
  private readonly p2pOffers = new Map<string, PeerOffer>()
  /** Reusable established RTCPeerConnection for dual-channel (`kettu` / `kettu-data`) sharing. */
  private activePeer: PeerOffer | null = null
  /** Exponential backoff after failed P2P punches (reset on network wake or explicit retry). */
  private readonly p2pBackoff: P2pBackoff
  /** The last punch came to nothing, on the network this computer is still on. */
  private punchFailed = false
  /** Active keepalive / non-systemd daemon supervisor for a local WSL 2 host. */
  private wslKeepalive: WslKeepalive | null = null
  /** Previously stopped keepalive instances that still have exiting child processes. */
  private readonly stoppingWslKeepalives = new Set<WslKeepalive>()
  /** Non-null when a local WSL 2 host is intentionally idle, manually disconnected, or tripped. */
  private wslPause: WslPauseReason | null = null
  /** The user disconnected the host: nothing but the user connects it again. */
  private paused = false
  /** Active maintenance tokens (update/uninstall); non-empty suspends auto-reconnect and keepalive respawn. */
  private readonly wslMaintenance = new Set<symbol>()

  constructor(
    private readonly client: HostClient,
    readonly id: string,
  ) {
    this.forwards = new ClientForwards({
      send: (message) => {
        if (!this.session?.open) return false
        this.session.send(message)
        return true
      },
      sendBytes: (stream, data) =>
        this.session?.open ? this.session.channel.sendBytes(stream, data) : null,
      nextStream: () => this.nextStream(),
      ...(client.options.isForwardPortReserved
        ? { isPortReserved: client.options.isForwardPortReserved }
        : {}),
      released: () => this.useEnded(),
      log: client.options.log,
    })
    this.mainPort = new MainPort({
      hostId: id,
      open: client.options.openMainPort,
      retryDelay: (failures) => client.retryDelay(failures),
      received: (data) => this.fromMain(data),
      log: client.options.log,
    })
    this.requests = new LinkRequests({
      toMain: (message) => this.toMain(message),
      nextStream: () => this.nextStream(),
      waitingChanged: (waiting) => this.session?.setWaiting(waiting),
      log: client.options.log,
    })
    this.times = new PathTimes(client.options.now)
    this.p2pBackoff = new P2pBackoff(undefined, undefined, client.options.now ?? Date.now)
  }

  private get host(): KnownHost | null {
    return this.client.options.hosts.get(this.id)
  }

  twoWayPeer(): TwoWayPeer | 'offline' | 'unsupported' {
    const session = this.session
    const host = this.host
    if (!host || host.removed || !session?.open || !session.welcome || this.folded())
      return 'offline'
    if (host.ssh || session.welcome.daemon || !session.welcome.features.includes(TWO_WAY_FEATURE))
      return 'unsupported'
    return {
      session,
      target: { kind: 'host', id: host.id },
      name: host.displayName ?? host.pairingName ?? host.name,
      addedAt: host.addedAt,
      current: () =>
        !this.closed &&
        session.open &&
        this.session === session &&
        !!this.host &&
        !this.host.removed &&
        !this.folded(),
      send: (value) => session.send(value),
    }
  }

  private get wslMaintaining(): boolean {
    return this.wslMaintenance.size > 0
  }

  private nextStream(): number {
    const stream = this.streams
    this.streams += 2
    return stream
  }

  start(): void {
    if (this.host?.removed) return this.set({ state: 'stopped', reason: 'removed' })
    if (this.folded()) {
      this.set({ state: 'stopped', reason: 'other_account' })
      // One that only turned this computer away may have signed back in since: asked quietly.
      if (!this.anotherAccount()) this.schedule(0)
      return
    }
    if (this.host?.wsl && this.host.wsl.startup !== 'on_launch') {
      this.wslPause = 'idle'
      this.set({ state: 'offline', wslPaused: 'idle' })
      return
    }
    void this.connect()
  }

  /** Whether the host is folded away as another account's, which the list leaves out. */
  private folded(): boolean {
    const host = this.host
    return host !== null && foldedHost(host, this.client.account())
  }

  /** Whether the host's account, from its last welcome, is another than this computer's. */
  private anotherAccount(): boolean {
    const current = this.client.account()
    const account = this.host?.account
    return current !== null && account !== undefined && account !== null && account !== current
  }

  /**
   * This computer signed in to another account, or out: a host of another account stops being
   * connected, and one of this account is tried again.
   */
  accountChanged(): void {
    if (this.closed || this.host?.removed || this.paused) return
    if (this.folded()) {
      if (this.stoppedFor('other_account')) return
      this.cancel()
      this.drop()
      this.lose()
      this.set({ state: 'stopped', reason: 'other_account' })
      if (!this.anotherAccount()) this.schedule(TURNED_AWAY_MS)
      return
    }
    if (!this.stoppedFor('other_account')) {
      const session = this.session
      if (session?.open && session.welcome && this.client.needsDaemonAttach(session.welcome)) {
        this.scheduleDaemonAttach(session, session.welcome)
      }
      return
    }
    if (this.host?.wsl && (this.wslPause !== null || this.wslMaintaining)) return
    this.failures = 0
    this.set({ state: 'connecting' })
    void this.connect()
  }

  /**
   * The computer woke or its network changed: a host not connected is tried now, and the paths to
   * one that is are compared again, its connection pinged so one that went is noticed soon.
   */
  wake(networkChanged = false): void {
    if (networkChanged) this.times.networkChanged()
    this.p2pBackoff.reset()
    this.punchFailed = false
    if (this.host?.wsl && (this.wslPause !== null || this.wslMaintaining)) return
    const session = this.session
    if (this.closed || !session?.open) return this.retry()
    session.pingNow()
    this.compareSoon(0)
  }

  /** Tries now, as after the computer woke, unless the host said not to. */
  retry(): void {
    if (this.closed || this.session || this.trying || this.paused) return
    if (this.host?.wsl && (this.wslPause !== null || this.wslMaintaining)) return
    if (this.stoppedFor('removed', 'update_client', 'other_account')) return
    this.failures = 0
    this.cancel()
    void this.connect()
  }

  /**
   * Tries at once a host not connected, a try under way given up for a fresh one, and asks the
   * daemon of a host added over SSH for its port again: after its route changed, Kettu there was
   * updated, or the user asked. Settles once the try did.
   */
  async reconnectNow(): Promise<void> {
    this.askedPort = false
    if (this.host?.wsl) {
      return this.wakeWslNow()
    }
    if (this.closed || this.session || this.paused) return
    if (this.stoppedFor('removed', 'update_client', 'other_account')) return
    this.failures = 0
    this.cancel()
    await this.connect()
  }

  /** The user asked for the host again, which also ends their own disconnect. */
  async reconnectByUser(): Promise<void> {
    if (this.paused) {
      this.paused = false
      this.set({ state: 'connecting' })
    }
    await this.reconnectNow()
  }

  /** Whether the user disconnected the host and did not ask for it again. */
  get disconnected(): boolean {
    return this.paused || this.wslPause === 'disconnected'
  }

  /**
   * The user disconnects this computer from the host, which stays known: its session ends and it
   * is not tried again until they reconnect it. False for a host that is not connected to anyway.
   */
  disconnect(): boolean {
    const host = this.host
    if (this.closed || !host || host.removed || this.folded()) return false
    if (host.wsl) {
      this.disconnectWslNow()
      return true
    }
    this.paused = true
    this.cancel()
    this.drop()
    this.lose()
    this.set({ state: 'offline', disconnected: true })
    return true
  }

  /**
   * Suspends auto-reconnect, cancels pending timers/dials, and drops any live session for a local
   * WSL 2 host while update or uninstall runs.
   */
  beginWslMaintenance(): symbol {
    const token = Symbol('wsl-maintenance')
    this.wslMaintenance.add(token)
    this.cancel()
    this.drop()
    this.lose()
    if (this.host?.wsl && !this.stoppedFor('removed', 'update_client', 'other_account')) {
      this.set(
        this.wslPause !== null
          ? { state: 'offline', wslPaused: this.wslPause }
          : { state: 'offline' },
      )
    }
    return token
  }

  /**
   * Ends WSL maintenance suspension for `token`. When `resume` is true and no other maintenance
   * token remains active, resumes normal connection behavior while honoring any `wslPause`.
   */
  endWslMaintenance(token: symbol, options?: { resume?: boolean }): void {
    if (!this.wslMaintenance.delete(token)) return
    if (this.wslMaintaining || this.closed || !this.host?.wsl) return
    if (!options?.resume) return
    if (this.wslPause !== null) {
      this.set({ state: 'offline', wslPaused: this.wslPause })
      return
    }
    if (this.stoppedFor('removed', 'update_client', 'other_account')) return
    this.failures = 0
    this.askedPort = false
    this.set({ state: 'connecting' })
    void this.connect()
  }

  /** Explicitly wakes a local WSL 2 host, acquires its keepalive handle, and connects. */
  async wakeWslNow(options?: { forceRestartKeepalive?: boolean }): Promise<void> {
    if (this.closed || this.wslMaintaining) return
    const wsl = this.host?.wsl
    if (!wsl) return
    if (this.stoppedFor('removed', 'update_client', 'other_account')) return
    this.wslPause = null
    this.askedPort = false
    this.failures = 0
    this.cancel()
    if (options?.forceRestartKeepalive) {
      this.drop()
      this.lose()
      await this.stopWslKeepalive()
      if (this.closed || this.wslMaintaining || this.wslPause !== null) return
    }
    const currentWsl = this.host?.wsl
    if (!currentWsl) return
    this.ensureWslKeepalive(currentWsl).resetCircuit()
    if (this.session?.open) return
    this.set({ state: 'connecting' })
    await this.connect()
  }

  /** Explicitly disconnects a local WSL 2 host and releases Kettu's own keepalive handle. */
  disconnectWslNow(): void {
    if (this.closed || !this.host?.wsl) return
    this.wslPause = 'disconnected'
    this.cancel()
    this.drop()
    this.lose()
    this.detachWslKeepalive()
    this.set({ state: 'offline', wslPaused: 'disconnected' })
  }

  private detachWslKeepalive(): void {
    const keepalive = this.wslKeepalive
    this.wslKeepalive = null
    if (keepalive) this.trackStoppingWslKeepalive(keepalive)
  }

  private trackStoppingWslKeepalive(keepalive: WslKeepalive): void {
    keepalive.stop()
    if (!keepalive.hasLiveChildren) return
    this.stoppingWslKeepalives.add(keepalive)
    void keepalive.waitForLiveExits().finally(() => {
      this.stoppingWslKeepalives.delete(keepalive)
    })
  }

  /**
   * Releases Kettu's keepalive handle temporarily and waits for its child tree (and any
   * previously stopped keepalive children for this host) to exit, bounded by `timeoutMs`.
   */
  async stopWslKeepalive(timeoutMs: number = this.client.wslKeepaliveStopTimeoutMs): Promise<void> {
    this.detachWslKeepalive()
    if (this.stoppingWslKeepalives.size === 0) return
    const pending = [...this.stoppingWslKeepalives]
    await Promise.all(pending.map((item) => item.stopAndWait(timeoutMs)))
    for (const item of pending) {
      this.stoppingWslKeepalives.delete(item)
    }
  }

  /** Applies an updated WSL startup policy; wakes an idle host when switched to `on_launch`. */
  wslStartupChanged(startup: WslStartupMode): void {
    if (this.closed || !this.host?.wsl || this.wslMaintaining) return
    if (startup === 'on_launch' && this.wslPause === 'idle') {
      void this.wakeWslNow()
    }
  }

  private ensureWslKeepalive(route: WslRoute, adoptExisting?: WslKeepalive | null): WslKeepalive {
    if (adoptExisting && adoptExisting !== this.wslKeepalive) {
      if (this.wslKeepalive) this.trackStoppingWslKeepalive(this.wslKeepalive)
      this.wslKeepalive = adoptExisting
    }
    if (!this.wslKeepalive) {
      this.wslKeepalive = new WslKeepalive({
        program: this.client.wsl,
        distro: route.distro,
        managedRun: route.managedRun === true,
        onPid: this.client.options.onWslPid,
        onUnexpectedExit: (_code, tripped) => {
          if (this.closed || this.wslPause !== null || this.wslMaintaining) return
          if (tripped) {
            this.wslPause = 'stopped_externally'
            this.cancel()
            this.drop()
            this.lose()
            this.detachWslKeepalive()
            this.set({ state: 'offline', wslPaused: 'stopped_externally' })
            this.client.options.log(
              'warn',
              `WSL keepalive for ${route.distro} stopped externally ${3} times; pausing auto-wake`,
            )
            return
          }
          // Re-acquire keepalive if the distro restarted unexpectedly and we are still active.
          if (this.host?.wsl && !this.closed && this.wslPause === null && !this.wslMaintaining) {
            this.wslKeepalive?.ensure()
          }
        },
        now: this.client.options.now,
      })
    } else {
      this.wslKeepalive.setManagedRun(route.managedRun === true)
    }
    this.wslKeepalive.ensure()
    return this.wslKeepalive
  }

  /** Takes a pairing's welcomed session in place of the one it had, if any. */
  adopt(session: HostSession, wslKeepalive?: WslKeepalive | null): void {
    // yuyu: pairing tried the daemon's sign-in, so a reconnect must not try it again unasked.
    if (session.skipDaemonBackfill) this.lastDaemonAttempt = session.daemonEpoch
    this.cancel()
    this.drop()
    this.wslPause = null
    this.paused = false
    if (this.host?.wsl) {
      this.ensureWslKeepalive(this.host.wsl, wslKeepalive)
    } else if (wslKeepalive) {
      wslKeepalive.stop()
    }
    this.lastRelay = 'relay' in session.via ? session.via.relay : null
    this.session = session
    const preConsumed = session.consumePreCount()
    // Welcomed first, so what came after the welcome counts on the new session.
    if (session.open) {
      // Nothing timed its path while it was a pairing's.
      this.times.sample(pathKey(session.via), session.channel.handshakeMs)
      this.timePath(session)
      this.welcomed(session, session.welcome!, false)
      if (session.welcome!.protocol >= RESUME_VERSION) {
        for (let i = 0; i < preConsumed; i++) this.acks.counted(0)
      }
    }
    session.handOver(this.handlersFor(session, false))
    if (!session.open) this.ended(session, { welcomed: true, reason: null })
  }

  /** The owner changed the addresses here: a host not reached is tried at them at once. */
  addressesChanged(): void {
    if (this.connection.state !== 'online') this.retry()
  }

  rename(name: string): boolean {
    if (!this.session?.open) return false
    this.session.send({ type: 'rename', name })
    return true
  }

  /** Sends the client's current outbound patch pace to this host when connected and supported. */
  syncPace(session: HostSession | null = this.session): void {
    if (!session?.open || !this.resumable) return
    const paceMs = this.client.pace()
    if (paceMs === this.sentPaceMs) return
    this.sentPaceMs = paceMs
    session.send({ type: 'pace', ms: paceMs } satisfies Pace)
  }

  /** A request of this computer's own on the host's session: its result, or why it failed. */
  async call(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<{ result: unknown } | { error: string }> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<Record<string, unknown>>((resolve) => {
      timer = setTimeout(() => resolve({ type: 'error', error: { code: 'timeout' } }), timeoutMs)
    })
    const answer = await Promise.race([this.requests.call(method, params), late])
    clearTimeout(timer)
    if (answer.type === 'response') return { result: answer.result }
    const code = (answer.error as { code?: unknown } | undefined)?.code
    return { error: typeof code === 'string' ? code : 'internal' }
  }

  /**
   * Forwards a direct renderer window RPC request on this host's active or resumable session.
   * Returns false when the host has no open session.
   */
  sendDirectRequest(message: Record<string, unknown>): boolean {
    if (this.closed || (!this.session?.open && this.resumeToken === null)) return false
    this.requests.request(message)
    return true
  }

  /** Gives up a request `sendDirectRequest` took. */
  cancelDirectRequest(id: number): void {
    this.requests.cancel(id)
  }

  /** A port on this computer that reaches `forward` on the host; null without its session. */
  forward(
    sessionId: string,
    forward: BrowserForward,
    reservedPorts?: readonly number[],
  ): Promise<number | null> {
    if (!this.mainPort.opened) return Promise.resolve(null)
    return this.forwards.listen(sessionId, forward, reservedPorts)
  }

  /** The session's page is gone, so its forwards go. */
  closeForwards(sessionId: string): void {
    this.forwards.close(sessionId)
  }

  /**
   * The Kettu relay may no longer be used, as after signing out or turning Kettu cloud off: a
   * session through it ends, as does a try that may be dialing it, and the host is tried again
   * without it.
   */
  leaveRelay(): void {
    if (this.closed) return
    // A relay of the host's owner takes no account, so a session through it goes on.
    const kettu = (via: Via): boolean =>
      'relay' in via && !(via.own !== undefined ? via.own : this.client.ownRelayUrl(via.relay))
    if (this.leave(kettu)) return
    if (this.host?.relay && this.client.isOwnRelay(this.host.relay)) return
    if (this.trying) {
      this.cancel()
      this.retry()
    }
  }

  /** Ends what goes through a path `match` names, or may be about to; the host is tried again. */
  leaveVia(match: (via: Via) => boolean): void {
    if (this.closed || this.leave(match) || !this.trying) return
    this.cancel()
    this.retry()
  }

  /** Closes the connections on a path `match` names: whether the session was one. */
  private leave(match: (via: Via) => boolean): boolean {
    for (const kept of [this.aside, this.standby]) if (kept && match(kept.via)) kept.close()
    if (!this.session || !match(this.session.via)) return false
    this.session.close()
    return true
  }

  /** Forgotten, or the client stops: the connection ends and is not tried again. */
  close(): void {
    this.closed = true
    this.wslMaintenance.clear()
    this.cancel()
    this.compares.stop()
    this.trial.end()
    if (this.joinTimer) clearTimeout(this.joinTimer)
    this.joinTimer = null
    if (this.pickTimer) clearTimeout(this.pickTimer)
    this.pickTimer = null
    this.stopPutOff()
    this.clearFailbackTimer()
    if (this.wslKeepalive) {
      this.wslKeepalive.stop()
      this.wslKeepalive = null
    }
    this.stoppingWslKeepalives.clear()
    this.drop()
    this.lose()
  }

  private stoppedFor(...reasons: string[]): boolean {
    return this.connection.state === 'stopped' && reasons.includes(this.connection.reason)
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.trying?.abort()
    this.trying = null
  }

  /** Ends the session without its end counting as the host's. */
  private drop(): void {
    const session = this.session
    if (session) this.client.options.twoWay?.disconnected(session)
    this.session = null
    this.taking = null
    this.acks.pause()
    this.requests.detach()
    session?.close()
    this.closeAsides()
  }

  private async connect(): Promise<void> {
    const host = this.host
    if (this.closed || this.session || this.trying || !host || host.removed || this.paused) return
    if (host.wsl && this.wslMaintaining) return
    if (host.wsl && this.wslPause !== null) {
      this.set({ state: 'offline', wslPaused: this.wslPause })
      return
    }
    if (this.anotherAccount()) return this.set({ state: 'stopped', reason: 'other_account' })
    const { options } = this.client
    const trying = (this.trying = new AbortController())
    const hostKey = publicKeyBytes(host.publicKey)!
    const resume = this.resumeToken
      ? { token: this.resumeToken, received: this.acks.received }
      : null
    const epoch = options.daemonAccount?.epoch()
    const hello = { ...this.client.hello(), ...(resume ? { resume } : {}) }
    const route = host.ssh ?? null
    const wslRoute = !route ? (host.wsl ?? null) : null
    if (wslRoute) {
      this.ensureWslKeepalive(wslRoute)
    }
    const forward = route ? new SshForward(this.client.ssh, route) : null
    const wslForward = wslRoute
      ? new WslForward(this.client.wsl, wslRoute.distro, this.client.options.onWslPid)
      : null
    const relay = route || wslRoute ? null : this.relayRoute(host)
    const result = await dial({
      addresses: route
        ? [{ host: SSH_LOOPBACK, port: route.port }]
        : wslRoute
          ? [{ host: SSH_LOOPBACK, port: wslRoute.port }]
          : host.addresses,
      connect: forward?.connect ?? wslForward?.connect ?? this.client.connect,
      relay: typeof relay === 'function' ? relay : null,
      start: (transport) =>
        startDeviceChannel({ transport, hostKey, key: options.key, hello: null }),
      hello,
      timeoutMs: route
        ? this.client.sshTimeoutMs
        : wslRoute
          ? this.client.wslTimeoutMs
          : this.client.timeoutMs,
      signal: trying.signal,
    })
    if (this.trying !== trying) {
      if (result.kind === 'open') result.channel.close()
      return
    }
    this.trying = null
    if (result.kind === 'aborted') return
    if (result.kind !== 'open') {
      if (route && this.mayAskPort(forward!.problem())) return this.askPort(route)
      if (wslRoute && this.mayAskWslPort(wslForward!.problem())) return this.askWslPort(wslRoute)
      const problem = result.kind === 'unreachable' ? result.relay : undefined
      return this.failed(problem ?? (typeof relay === 'string' ? relay : undefined))
    }
    if ('relay' in result.via) this.lastRelay = result.via.relay
    this.times.sample(pathKey(result.via), result.channel.handshakeMs)
    const session = this.newSession(result.channel, result.via)
    session.daemonEpoch = epoch ?? undefined
    this.session = session
    session.start(this.handlersFor(session, resume !== null), this.client.welcomeTimeoutMs)
  }

  /** A connection past its handshake, whose pings time its path. */
  private newSession(channel: DeviceChannel, via: Via): HostSession {
    const { options } = this.client
    const session: HostSession = new HostSession(
      channel,
      via,
      options.log,
      options.keepalive,
      () => {
        if (this.session === session && session.open && !this.closed) {
          void this.compareEarly(session)
        }
      },
    )
    this.timePath(session)
    return session
  }

  /** Has the session's pings time its path, whose last sample is the session's handshake. */
  private timePath(session: HostSession): void {
    const key = pathKey(session.via)
    // Another path may do better now.
    const slow = (since: number, risen: boolean): void => {
      if (this.session !== session || this.closed) return
      if (risen) this.compares.worse(since)
      else this.compares.slow(since)
    }
    const backlog = (): void => {
      if (this.session === session && !this.closed) this.compares.backlog()
    }
    const heldUp = (since: number): void => {
      if (this.session !== session || this.closed || !this.mayTry) return
      if (this.times.question(key)) this.compares.worse(since)
    }
    session.timePath(
      new PathPings(this.times, key, () => session.ping(), slow, {
        relay: 'relay' in session.via,
        received: () => session.channel.received,
        backlog,
        heldUp,
      }),
      () => {
        if (this.session === session && !this.closed) this.timedPath(key)
      },
    )
  }

  /** Server-reported load penalty in ms for an official relay URL, or 0 for own/unknown relays. */
  private relayPenalty(url: string): number {
    if (this.client.ownRelayUrl(url)) return 0
    const regions = this.client.options.relay?.regions
    const direct = regions?.regionPenalty?.(url)
    if (direct !== undefined) return direct
    return this.client.relayRegions(this.id)?.find((region) => region.url === url)?.penaltyMs ?? 0
  }

  private pathRefOf(via: Via): PathRef {
    if (!('relay' in via)) return { key: pathKey(via), relay: false }
    return {
      key: pathKey(via),
      relay: true,
      penaltyMs: this.relayPenalty(via.relay),
      handicapMs: this.client.isOrdinarySponsor(via.relay) ? SPONSOR_HANDICAP_MS : 0,
    }
  }

  /** Compares the paths after `delay`, once, however often it is asked meanwhile, the soonest. */
  private compareSoon(delay: number): void {
    if (this.closed) return
    if (delay === 0) this.trial.end()
    this.compares.soon(delay)
  }

  /** A remote desktop runs on a relay of its own until `ended`. */
  useDesktop(ended: AbortSignal): void {
    if (ended.aborted) return
    this.desktops++
    ended.addEventListener(
      'abort',
      () => {
        this.desktops--
        this.useEnded()
      },
      { once: true },
    )
  }

  /** Whether the paths may be tried: the host answers that, and the user picked and ordered none. */
  private get mayTry(): boolean {
    const { host, session } = this
    if (!host || !session?.welcome?.features.includes(PATH_TRIAL_FEATURE)) return false
    if (this.preferredRelayUrl(host) !== null) return false
    const { via } = session
    return !('relay' in via) || this.client.relayTierFor(host.relay, this.id, via.relay) === null
  }

  /** Whether a move would cut off something in use: a remote desktop, or a forward's transfer. */
  private get inUse(): boolean {
    return this.desktops > 0 || this.forwards.usedFor() > 0
  }

  /**
   * Has the paths compared once nothing is in use, rather than now. No path is tried meanwhile,
   * however often a comparison is asked for.
   */
  private putOffCompare(session: HostSession): void {
    this.putOff = true
    this.useEnded()
    if (!session.pingPending) return
    // As after the network changed: a connection that went is left before its ping is given up.
    const timer = setTimeout(() => {
      if (this.session === session && session.pingPending) void this.compareEarly(session)
    }, RELAY_WAITING_EARLY_COMPARE_MS)
    timer.unref?.()
  }

  /** Something in use may have ended: a comparison put off begins, or waits for the rest. */
  private useEnded(): void {
    if (!this.putOff || this.closed || !this.session?.open || this.desktops > 0) return
    if (this.useTimer) clearTimeout(this.useTimer)
    this.useTimer = null
    const ms = this.forwards.usedFor()
    if (ms > 0) {
      this.useTimer = setTimeout(() => this.useEnded(), ms)
      this.useTimer.unref?.()
      return
    }
    this.putOff = false
    this.compareSoon(0)
  }

  private stopPutOff(): void {
    this.putOff = false
    if (this.useTimer) clearTimeout(this.useTimer)
    this.useTimer = null
  }

  /**
   * One comparison at a time: one asked while another runs gets false, but for one that leaves a
   * failing path, which waits for no trial.
   */
  private async compare(
    failing = false,
    earlySession?: HostSession,
    again = false,
  ): Promise<boolean> {
    if ((failing || earlySession) && this.trial.end()) await this.comparing
    if (this.comparing) return false
    const comparing = this.compareNow(failing, earlySession, again).finally(() => {
      this.comparing = null
      // A relay picked meanwhile; one picked during a move waits for its welcome.
      if (this.asked && !this.taking) this.compareSoon(0)
      const on = this.session && pathKey(this.session.via)
      if (on && this.times.awayFrom(on)) this.compareSoon(AWAY_COMPARE_MS)
    })
    this.comparing = comparing
    return comparing
  }

  /** Non-destructive background path compare triggered when a relay request ping goes unanswered. */
  private compareEarly(session: HostSession): Promise<boolean> {
    return this.compare(false, session)
  }

  /**
   * Tries the host's other paths, each to a finished handshake, and moves the session to the best
   * when it is clearly better by composite score, or while more waits than the current path carries,
   * to one that carries clearly more. Respects manual relay preference while always allowing direct
   * LAN routes to win over relays. With `again`, tries only the paths left in doubt.
   * While a move would cut off something in use, only a failing path is left, or one for the relay
   * somebody just picked; any other comparison waits.
   */
  private async compareNow(
    failing: boolean,
    earlySession: HostSession | undefined,
    again: boolean,
  ): Promise<boolean> {
    const suspect = failing || earlySession !== undefined
    if (!suspect) await this.session?.pathChecked()
    const session = this.session
    const host = this.host
    if (this.taking) return false
    const { asked } = this
    this.asked = false
    if (this.closed || !session?.open || !host || host.ssh || host.wsl) return false
    if (!this.resumable || this.resumeToken === null) return false
    if (!suspect && !asked && this.inUse) {
      this.putOffCompare(session)
      return false
    }
    const preferred = this.preferredRelayUrl(host)
    const effective = this.client.resolveEffectivePolicy(host.relay, this.id)
    const currentTier =
      'relay' in session.via && effective.mode === 'priority'
        ? this.client.relayTierFor(host.relay, this.id, session.via.relay)
        : null
    // The user's own order of the relays stands, whatever they carry.
    const backlogMs =
      suspect || asked || again || preferred !== null || currentTier !== null
        ? 0
        : session.backlogMs
    const candidates = this.candidates(host, session.via, suspect, asked, backlogMs > 0).filter(
      ({ key }) => !again || this.times.inDoubt(key),
    )
    const standby = this.standby?.standby ? this.standby : null
    if (candidates.length === 0 && !standby) return false
    const { options } = this.client
    const hostKey = publicKeyBytes(host.publicKey)!
    const on = this.pathRefOf(session.via)
    const times = this.mayTry && !suspect && backlogMs === 0
    const same = times && this.times.inQuestion(on.key) ? this.sameAgain(host, session.via) : null
    this.compares.started()
    const probed = await probe(
      same ? [...candidates, same] : candidates,
      (transport) => startDeviceChannel({ transport, hostKey, key: options.key, hello: null }),
      PROBE_TIMEOUT_MS,
    )
    const beside = same ? probed.pop()!.channel : null
    for (const { via, key, channel } of probed) {
      if (channel && via) this.times.sample(pathKey(via), channel.handshakeMs)
      else this.times.failed(key)
    }
    const opened = probed.flatMap(({ via, channel }) =>
      via && channel ? [{ ...this.pathRefOf(via), via, channel }] : [],
    )
    let tried = true
    if (this.mayTry && backlogMs > 0) {
      const waiting = standby ? pathKey(standby.via) : ''
      const others = [
        ...opened.map(({ key, channel }) => ({
          key,
          run: () => tryChannel(channel, this.times.least(key) ?? channel.handshakeMs),
        })),
        ...(standby
          ? [{ key: waiting, run: () => standby.tryPath(this.times.least(waiting) ?? 0) }]
          : []),
      ]
      tried = await this.trial.run(tryPaths(this.times, others))
    } else if (times) {
      const others: TimedPath[] = [...opened]
      if (standby) {
        const { channel, onPadded: padded } = standby
        others.push({ ...this.pathRefOf(standby.via), channel, padded })
      }
      const own = beside && { channel: beside, burst: session.countMore() }
      tried = await this.trial.run(timePaths(this.times, on, others, own))
    }
    beside?.close()
    if (!tried || this.session !== session || !session.open || this.taking) {
      for (const { channel } of opened) channel.close()
      return false
    }
    const current = this.pathRefOf(session.via)
    const effectiveFailing = failing || (earlySession === session && session.pingPending)
    const now = (this.client.options.now ?? Date.now)()
    const failbackCooldown = this.client.options.failbackCooldownMs ?? FAILBACK_COOLDOWN_MS
    let move: PathRef | null = null
    let target: (typeof opened)[number] | null = null
    const chosen = !effectiveFailing && preferred === null && currentTier === null
    const kept: PathRef[] = standby?.standby ? [this.pathRefOf(standby.via)] : []
    if (!effectiveFailing && preferred !== null) {
      // Direct LAN always wins over relay; when already on direct or on the selected relay,
      // background comparisons never move to another relay node.
      const directOpened = opened.filter((path) => !path.relay)
      if (directOpened.length > 0) {
        const rankedDirect = rankPaths([current, ...directOpened], this.times)
        const bestDirect = rankedDirect[0]
        if (bestDirect && shouldMove(current, bestDirect, this.times, false)) {
          move = bestDirect
          target = directOpened.find((path) => path === bestDirect) ?? null
        }
      }
      if (!target && 'relay' in session.via && session.via.relay !== preferred) {
        // Switching to the manually chosen reachable relay bypasses MOVE_RATIO immediately.
        target = opened.find((path) => 'relay' in path.via && path.via.relay === preferred) ?? null
        move = target
      }
    } else if (!effectiveFailing && effective.mode === 'priority' && currentTier !== null) {
      // Direct LAN always wins over relay.
      const directOpened = opened.filter((path) => !path.relay)
      if (directOpened.length > 0) {
        const rankedDirect = rankPaths([current, ...directOpened], this.times)
        const bestDirect = rankedDirect[0]
        if (bestDirect && shouldMove(current, bestDirect, this.times, false)) {
          move = bestDirect
          target = directOpened.find((path) => path === bestDirect) ?? null
        }
      }
      if (!target && 'relay' in session.via) {
        const picked = this.pickedRelay(host, session.via.relay)
        if (picked !== null) {
          target = opened.find((path) => 'relay' in path.via && path.via.relay === picked) ?? null
          move = target
        }
      }
      // Anti-flap auto-failback: when on a lower-priority relay tier and >= 60s have elapsed
      // since the last move, seamlessly promote back to the highest-priority reachable tier.
      if (!target && currentTier > 0 && now - this.lastMoveAt >= failbackCooldown) {
        const higher = opened
          .flatMap((path) => {
            if (!('relay' in path.via)) return []
            const tier = this.client.relayTierFor(host.relay, this.id, path.via.relay)
            return tier !== null && tier < currentTier ? [{ path, tier }] : []
          })
          .sort((a, b) => a.tier - b.tier)
        if (higher.length > 0) {
          const bestTier = higher[0]!.tier
          const sameBestTier = higher
            .filter((item) => item.tier === bestTier)
            .map((item) => item.path)
          const bestInTier = rankPaths(sameBestTier, this.times)[0] ?? sameBestTier[0]!
          target = sameBestTier.find((path) => path === bestInTier) ?? sameBestTier[0]!
          move = target
        }
      }
      // Within the same tier, allow RTT-based improvement via MOVE_RATIO without downgrading tiers.
      if (!target) {
        const better = opened.filter(
          (path) =>
            'relay' in path.via &&
            this.client.relayTierFor(host.relay, this.id, path.via.relay) === currentTier &&
            shouldMove(current, path, this.times, false),
        )
        target = rankPaths(better, this.times)[0] ?? null
        move = target
      }
    } else if (backlogMs > 0) {
      move = shouldCarry(current, [...kept, ...opened], this.times, backlogMs)
      target = opened.find((path) => path === move) ?? null
    } else {
      // Off a failing or unresponsive path, the best of the others will do.
      const better = [...kept, ...opened].filter((path) =>
        shouldMove(current, path, this.times, effectiveFailing),
      )
      move = rankPaths(better, this.times)[0] ?? null
      target = opened.find((path) => path === move) ?? null
    }
    // The path answered after all, or its use began during the handshakes.
    const waits = move !== null && !effectiveFailing && !asked && this.inUse
    if (waits) {
      move = null
      target = null
    }
    for (const path of opened) {
      if (path === target) continue
      path.channel.close()
      if (!again && backlogMs === 0 && this.times.doubt(path, move ?? current)) {
        this.compares.again(this.client.options.compareAgainMs)
      }
    }
    if (move && chosen) this.times.moved(current.key, move.key, backlogMs > 0)
    if (target) {
      this.move(target.channel, target.via)
      return true
    }
    // The standby is the faster path: it takes the session over and the direct path goes.
    if (move && standby && move === kept[0]) {
      this.promote(standby)
      return true
    }
    if (waits) this.putOffCompare(session)
    else this.times.settled(current.key)
    return false
  }

  /**
   * The paths to try beside `current`: the other direct addresses, the relay without a standby,
   * and from the relay the regions that may be clearly faster. With a `backlog`, any region that
   * may carry more.
   */
  private candidates(
    host: KnownHost,
    current: Via,
    failing = false,
    asked = false,
    backlog = false,
  ): Candidate[] {
    // What was just picked is tried alone: an address that never answers would hold it up.
    if (asked && !failing && 'relay' in current) {
      const picked = this.preferredRelayUrl(host) ?? this.pickedRelay(host, current.relay)
      if (picked !== null && picked !== current.relay) {
        return this.regionCandidates(host, current.relay, false, true)
      }
    }
    const list: Candidate[] = []
    for (const address of host.addresses) {
      if ('address' in current && addressKey(address) === addressKey(current.address)) continue
      list.push(this.addressCandidate(address))
    }
    if ('relay' in current) {
      return [
        ...list,
        ...(backlog
          ? this.carrierCandidates(host, current)
          : this.regionCandidates(host, current.relay, failing)),
      ]
    }
    if (!failing && this.preferredRelayUrl(host) !== null) return list
    if (backlog && this.standby) return [...list, ...this.carrierCandidates(host, current)]
    const relay = this.standby ? null : this.relayRoute(host)
    if (typeof relay === 'function') {
      const url = this.lastRelay ?? this.client.options.relay?.main ?? ''
      list.push(relayCandidate({ url, route: relay }))
    }
    return list
  }

  /** The path at `via` once more, beside the session that is on it. */
  private sameAgain(host: KnownHost, via: Via): Candidate | null {
    if ('address' in via) return this.addressCandidate(via.address)
    if (!('relay' in via)) return null
    const routes = this.client.regionRoutes(host.relay, this.id, (_, leave) => leave(), this.times)
    const same = routes.find(({ url }) => url === via.relay)
    return same ? relayCandidate(same) : null
  }

  private addressCandidate(address: DirectAddress): Candidate {
    return {
      key: pathKey({ address }),
      open: async (signal) => ({
        transport: await this.client.connect(address, signal),
        via: { address },
      }),
    }
  }

  /**
   * The host's other ranked regions for a session on the relay at `current`: when the current
   * relay is healthy, probes candidates whose estimated composite score may beat it; when the
   * current relay has recent failures, load penalty, jitter, or is suspect/failing, allows healthy
   * cross-region/overseas candidates to be probed regardless of raw RTT.
   */
  private regionCandidates(
    host: KnownHost,
    current: string,
    failing = false,
    asked = false,
  ): Candidate[] {
    const preferred = this.preferredRelayUrl(host)
    const routes = this.client.regionRoutes(
      host.relay,
      this.id,
      (url, leave) => this.regionDrained(url, leave),
      this.times,
    )
    if (!failing && preferred !== null) {
      if (current === preferred) return []
      const chosen = routes.find((entry) => entry.url === preferred)
      return chosen ? [relayCandidate(chosen)] : []
    }
    const effective = this.client.resolveEffectivePolicy(host.relay, this.id)
    let others = routes.filter(({ url }) => url !== current)
    if (!failing && effective.mode === 'priority') {
      const currentTier = this.client.relayTierFor(host.relay, this.id, current)
      if (currentTier !== null) {
        const now = (this.client.options.now ?? Date.now)()
        const failbackCooldown = this.client.options.failbackCooldownMs ?? FAILBACK_COOLDOWN_MS
        const regions = this.client.options.relay?.regions
        const candidates: typeof routes = []
        const picked = this.pickedRelay(host, current)
        if (picked !== null && picked !== current) {
          const chosen = routes.find((entry) => entry.url === picked)
          if (chosen && (asked || !this.times.isCoolingDown(pathKey({ relay: picked })))) {
            candidates.push(chosen)
          }
          this.checkPickLater()
        }
        if (currentTier > 0) {
          if (now - this.lastMoveAt >= failbackCooldown) {
            for (const entry of routes) {
              if (entry.url === current) continue
              const tier = this.client.relayTierFor(host.relay, this.id, entry.url)
              if (tier === null || tier >= currentTier || entry.url === picked) continue
              const key = pathKey({ relay: entry.url })
              if (this.times.isCoolingDown(key)) continue
              if (
                !entry.own &&
                (regions?.isCoolingDown?.(entry.url) || regions?.isDrained?.(entry.url))
              ) {
                continue
              }
              if (entry.own && this.client.ownRelayConnected(this.id, entry.url) === false) {
                continue
              }
              candidates.push(entry)
            }
          } else {
            this.scheduleFailbackCheck()
          }
        }
        if (candidates.length > 0) {
          return candidates.slice(0, MAX_REGION_CANDIDATES).map(relayCandidate)
        }
        if (picked === current) return []
        // Only probe same-tier relays for RTT optimization while healthy; never downgrade tiers.
        others = others.filter(
          ({ url }) => this.client.relayTierFor(host.relay, this.id, url) === currentTier,
        )
      }
    }
    const currentKey = pathKey({ relay: current })
    const currentPenalty = this.relayPenalty(current)
    const currentRef = this.pathRefOf({ relay: current })
    const currentScore = this.times.score(currentRef)
    const currentDegraded =
      failing ||
      currentPenalty > 0 ||
      this.times.recentFailureCount(currentKey) > 0 ||
      this.times.heldUp(currentRef) > 0 ||
      this.times.inQuestion(currentKey) ||
      this.times.isCoolingDown(currentKey)
    const scoreOf = ({ url, rtt }: (typeof routes)[number]): number | null => {
      if (rtt === null) return null
      const path = this.pathRefOf({ relay: url })
      // What it holds up is in what each end timed to it. Its own pings say more, once enough did.
      if (this.times.extraWait(path.key) !== null) return this.times.score(path)
      return this.times.scoreAt(path, rtt, 0)
    }
    const worthMoving = (entry: (typeof routes)[number]): boolean => {
      const score = scoreOf(entry)
      return score !== null && currentScore !== null && clearlyBetter(score, currentScore)
    }
    return (
      others
        .filter((entry) => {
          const score = scoreOf(entry)
          if (currentDegraded || score === null || currentScore === null) return true
          return score <= currentScore * MOVE_RATIO
        })
        // Only a few are tried, so a node worth the move goes before those that rank higher only by
        // its handicap. Off a failing relay any will do, and the rank decides.
        .sort((a, b) => (failing ? 0 : Number(worthMoving(b)) - Number(worthMoving(a))))
        .slice(0, MAX_REGION_CANDIDATES)
        .map(relayCandidate)
    )
  }

  /**
   * The host's relay regions that may carry clearly more than `current`: those known to, then
   * those nobody knows it of, by their rank. The standby is looked at anyway.
   */
  private carrierCandidates(host: KnownHost, current: Via): Candidate[] {
    if (this.client.resolveEffectivePolicy(host.relay, this.id).mode === 'priority') return []
    const least = (this.times.pace(pathKey(current)) ?? 0) * CARRY_RATIO
    const standby = this.standby ? pathKey(this.standby.via) : null
    const paceOf = (url: string): number | null => this.times.pace(pathKey({ relay: url }))
    return this.client
      .regionRoutes(host.relay, this.id, (url, leave) => this.regionDrained(url, leave), this.times)
      .filter(({ url }) => {
        const key = pathKey({ relay: url })
        if (key === pathKey(current) || key === standby) return false
        return this.times.mayTry(key) || (paceOf(url) ?? 0) >= least
      })
      .sort((a, b) => (paceOf(b.url) ?? 0) - (paceOf(a.url) ?? 0))
      .slice(0, MAX_REGION_CANDIDATES)
      .map(relayCandidate)
  }

  /** Target relay URL when a manual relay preference matches a route on `host`; null otherwise. */
  private preferredRelayUrl(host: KnownHost): string | null {
    return this.client.preferredRelayUrl(host.relay, this.id)
  }

  /** The relay picked on this computer, for a session on `current` of a host that orders its own. */
  private pickedRelay(host: KnownHost, current: string): string | null {
    const picked = this.client.pickedRelayUrl(host.relay, this.id, current)
    if (picked === null || this.client.options.relay?.regions?.isDrained?.(picked)) return null
    return picked
  }

  /** Goes back to the picked relay once it may answer again: nothing else compares by itself. */
  private checkPickLater(): void {
    if (this.closed || this.pickTimer) return
    this.pickTimer = setTimeout(() => {
      this.pickTimer = null
      if (this.session?.open && 'relay' in this.session.via) this.compareSoon(0)
    }, RECENT_DROP_COOLDOWN_MS + PROBE_TIMEOUT_MS)
    this.pickTimer.unref?.()
  }

  /** The client's manual relay preference changed: switch paths right away when applicable. */
  preferenceChanged(): void {
    if (this.closed) return
    const session = this.session
    if (session?.open) {
      if ('relay' in session.via) {
        this.asked = true
        this.compareSoon(0)
        return
      }
      // Keep the direct connection, but rotate any standby relay socket to the newly preferred node.
      const host = this.host
      const preferred = host ? this.preferredRelayUrl(host) : null
      if (
        this.standby &&
        preferred !== null &&
        'relay' in this.standby.via &&
        this.standby.via.relay !== preferred
      ) {
        this.standby.close()
        this.standby = null
        void this.joinStandby(session)
      }
      return
    }
    if (!this.trying && !this.stoppedFor('removed', 'update_client', 'other_account')) {
      this.retry()
    }
  }

  /** The route through the host's relay regions, best first, which leaves a draining one. */
  private relayRoute(host: KnownHost): RelayRoute | RelayProblem | null {
    return this.client.relayRoute(
      host.relay,
      this.lastRelay,
      this.id,
      (url, leave) => this.regionDrained(url, leave),
      {
        times: this.times,
        onUnreachable: (url) => this.times.failed(pathKey({ relay: url })),
      },
    )
  }

  /**
   * A region one of this link's connections goes through drains: the session moves off it to
   * another path, or reconnects to resume elsewhere when none opens; any other connection leaves.
   */
  private regionDrained(url: string, leave: () => void): void {
    const session = this.session
    if (!session?.open || !('relay' in session.via) || session.via.relay !== url || this.taking) {
      return leave()
    }
    this.times.failed(pathKey(session.via))
    void (async () => {
      // A comparison under way may move the session already; a failing one follows it.
      this.trial.end()
      while (this.comparing) await this.comparing
      const moved = this.session === session && (await this.compare(true))
      if (!moved && this.session === session) leave()
    })()
  }

  /**
   * Re-evaluates relay metadata (`own`, `region`, `regionNames`) for an online relay session
   * after the signed region list updates or a host forwards `relay.regions`.
   */
  refreshConnectionMetadata(): boolean {
    if (this.closed || this.connection.state !== 'online' || !('relay' in this.connection)) {
      return false
    }
    const via =
      this.session?.open && 'relay' in this.session.via ? this.session.via : viaOf(this.connection)
    const next = this.online(via, this.connection.terminal === true, this.connection.features)
    if (sameHostConnection(this.connection, next)) return false
    this.connection = next
    return true
  }

  /**
   * The host's regions or this computer's legs to them changed: refreshes online relay metadata
   * and schedules a path comparison when the session is on a relay.
   */
  regionsChanged(notify = true): void {
    if (this.closed) return
    const updated = this.refreshConnectionMetadata()
    if (updated && notify) this.client.options.changed()
    const session = this.session
    if (session?.open && 'relay' in session.via) {
      this.compareSoon(this.client.options.compareAfterMs ?? COMPARE_AFTER_MS)
    }
  }

  /**
   * Moves the session to a connection past its handshake. From the hello on, the old connection
   * carries nothing of the session: the host sends again on the new one what came after what was
   * counted here, and says which requests it read. Leaving the relay, it is kept as the standby.
   */
  private move(channel: DeviceChannel, via: Via): void {
    const from = this.session
    const token = this.resumeToken
    if (!from?.open || token === null) return channel.close()
    const keep = this.standbys && 'relay' in from.via && !('relay' in via)
    this.forwards.dropConnections()
    this.acks.pause()
    this.requests.detach()
    this.aside?.close()
    this.aside = this.setAside(from.release(), from.via)
    this.keepAside = keep
    if ('relay' in via) this.lastRelay = via.relay
    const session = this.newSession(channel, via)
    session.daemonEpoch = from?.daemonEpoch
    session.skipDaemonBackfill = from?.skipDaemonBackfill ?? false
    this.session = session
    this.taking = session
    session.start(this.handlersFor(session, true), this.client.welcomeTimeoutMs)
    session.send({
      ...this.client.hello(),
      resume: { token, received: this.acks.received },
      ...(keep ? { standby: 'keep' as const } : {}),
    } satisfies Hello)
    this.logPath(`Moving to host ${this.id} over ${wayOf(via)}`, {
      ...this.pathForLog(via),
      from: this.pathForLog(from.via),
      behindMs: from.backlogMs,
    })
  }

  /**
   * Takes the session over on a connection kept aside: the standby, or the one a failed move left,
   * which the host may still have as the session's own. Nothing shows a drop meanwhile.
   */
  private promote(aside: AsideConnection<Via>): void {
    if (aside === this.aside) this.aside = null
    if (aside === this.standby) this.standby = null
    const from = this.session
    if (from && from !== this.taking) from.release().close()
    this.forwards.dropConnections()
    this.acks.pause()
    this.requests.detach()
    const session = this.newSession(aside.promote(this.acks.received), aside.via)
    session.daemonEpoch = from?.daemonEpoch
    session.skipDaemonBackfill = from?.skipDaemonBackfill ?? false
    this.session = session
    this.taking = session
    session.start(this.handlersFor(session, true), PROMOTE_TIMEOUT_MS, true)
    this.logPath(
      `Taking the session to host ${this.id} over on the standby`,
      this.pathForLog(aside.via),
    )
  }

  /** How the session gets to its host, by the kind of path; `local` is for this computer alone. */
  private logPath(what: string, local: Record<string, unknown>): void {
    this.client.options.log('info', what, { [LOCAL_ONLY]: local })
  }

  /** A path by the name of its relay, never its address, and how quick it is, as far as known. */
  private pathForLog(via: Via): Record<string, unknown> {
    const key = pathKey(via)
    const rounded = (value: number | null): number | null => value && Math.round(value)
    return {
      ...('relay' in via ? { node: this.client.relayName(via.relay) } : {}),
      ms: rounded(this.times.rtt(key)),
      extraMs: rounded(this.times.extraWait(key)),
      bytesPerSec: rounded(this.times.pace(key)),
    }
  }

  /** A connection aside of the session, whose pings time its path. */
  private setAside(channel: DeviceChannel, via: Via): AsideConnection<Via> {
    const key = pathKey(via)
    const { keepalive } = this.client.options
    const aside: AsideConnection<Via> = new AsideConnection(channel, via, {
      ...(keepalive ? { timings: keepalive } : {}),
      rtt: (ms) => this.times.sample(key, ms),
      standingBy: () => this.standingBy(aside),
      ended: () => {
        if (aside !== this.aside && aside !== this.standby) return
        if (aside === this.aside) this.aside = null
        if (aside === this.standby) this.standby = null
        // Joined again after a while, so a relay that keeps dropping it is not dialed in a loop.
        this.joinSoon()
      },
    })
    return aside
  }

  /** Joins a standby again later, for a session still on a path without one. */
  private joinSoon(): void {
    if (this.closed || this.joinTimer) return
    this.joinTimer = setTimeout(() => {
      this.joinTimer = null
      const session = this.session
      if (session?.open && !this.taking) void this.joinStandby(session)
    }, REJOIN_MS)
  }

  /** The host made `aside` the standby: once a move that left it is done, it is the link's. */
  private standingBy(aside: AsideConnection<Via>): void {
    if (aside !== this.aside || this.taking) return
    this.aside = null
    this.setStandby(aside)
  }

  private setStandby(aside: AsideConnection<Via>): void {
    const before = this.standby
    this.standby = aside
    if (before && before !== aside) before.close()
  }

  private closeAsides(): void {
    const { aside, standby } = this
    this.aside = null
    this.standby = null
    aside?.close()
    standby?.close()
  }

  /**
   * Opens a relay connection that the host keeps as the session's standby, for a session on a
   * path without a relay, so losing that path loses nothing.
   */
  private async joinStandby(session: HostSession): Promise<void> {
    const host = this.host
    const token = this.resumeToken
    if (this.joining || this.standby || this.aside || !this.standbys || token === null) return
    if (!host || host.ssh || host.wsl || 'relay' in session.via) return
    const relay = this.relayRoute(host)
    if (typeof relay !== 'function') return
    this.joining = true
    const { options } = this.client
    const hostKey = publicKeyBytes(host.publicKey)!
    const result = await dial({
      addresses: [],
      connect: this.client.connect,
      relay,
      start: (transport) =>
        startDeviceChannel({ transport, hostKey, key: options.key, hello: null }),
      hello: {
        ...this.client.hello(),
        resume: { token, received: this.acks.received },
        standby: 'join',
      } satisfies Hello,
      timeoutMs: this.client.timeoutMs,
    })
    this.joining = false
    if (result.kind !== 'open') return
    if (this.closed || this.session !== session || !session.open || this.standby || this.aside) {
      return result.channel.close()
    }
    if ('relay' in result.via) this.lastRelay = result.via.relay
    this.times.sample(pathKey(result.via), result.channel.handshakeMs)
    this.standby = this.setAside(result.channel, result.via)
  }

  /**
   * Whether to ask the daemon for its port: once between two connections, when ssh got through
   * but the channel did not, as when the daemon started again on another port.
   */
  private mayAskPort(problem: SshProblem | null): boolean {
    return !this.askedPort && (problem === 'refused' || problem === null)
  }

  /** Runs the setup script for the port alone, and tries it at once when it changed. */
  private async askPort(route: SshRoute): Promise<void> {
    this.askedPort = true
    const trying = (this.trying = new AbortController())
    const setup = await this.client.sshSetup(route, null, trying.signal)
    if (this.trying !== trying) return
    this.trying = null
    const info = setup?.report.host
    const host = this.host
    if (host?.ssh && info && info.publicKey === host.publicKey && info.port !== host.ssh.port) {
      this.client.options.hosts.update(this.id, { ssh: { ...host.ssh, port: info.port } })
      return this.connect()
    }
    this.failed()
  }

  private mayAskWslPort(problem: WslProblem | null): boolean {
    return !this.askedPort && (problem === 'refused' || problem === null)
  }

  /**
   * Probes the WSL distro after a refused/missed dial: starts `kettu.service` if systemd is up
   * and the daemon hasn't booted yet, polls through the cold-start window when Kettu supervises
   * `kettu run` directly, updates the loopback port or `managedRun` mode if changed, and retries.
   */
  private async askWslPort(route: WslRoute): Promise<void> {
    this.askedPort = true
    const trying = (this.trying = new AbortController())
    let setup = await this.client.wslSetup(route.distro, null, trying.signal)
    if (this.trying !== trying) return
    if (setup && !setup.report.host && setup.report.version) {
      if (setup.report.systemd === true) {
        await runWsl(this.client.wsl, route.distro, startSystemdServiceScript(), {
          timeoutMs: SETUP_TIMEOUT_MS,
          signal: trying.signal,
        })
        if (this.trying !== trying) return
        const probes = this.failures === 0 ? Math.min(4, this.client.wslColdStartProbes) : 1
        for (let attempt = 0; attempt < probes && !setup?.report.host; attempt++) {
          if (attempt > 0) await sleep(this.client.wslProbeIntervalMs, trying.signal)
          if (this.trying !== trying) return
          setup = await this.client.wslSetup(route.distro, null, trying.signal)
          if (this.trying !== trying) return
        }
      } else if (setup.report.systemd === false || route.managedRun) {
        if (!this.wslMaintaining && this.wslPause === null) {
          this.ensureWslKeepalive({ ...route, managedRun: true })
        }
        const probes = this.failures === 0 ? this.client.wslColdStartProbes : 0
        for (let attempt = 0; attempt < probes && !setup?.report.host; attempt++) {
          await sleep(this.client.wslProbeIntervalMs, trying.signal)
          if (this.trying !== trying) return
          setup = await this.client.wslSetup(route.distro, null, trying.signal)
          if (this.trying !== trying) return
        }
      }
    }
    this.trying = null
    if (this.closed || this.wslMaintaining) return
    const info = setup?.report.host
    const host = this.host
    if (host?.wsl && info && info.publicKey === host.publicKey) {
      const nextManagedRun = setup?.report.systemd === false
      const changed =
        info.port !== host.wsl.port || (host.wsl.managedRun === true) !== nextManagedRun
      if (changed) {
        this.client.options.hosts.update(this.id, {
          wsl: {
            ...host.wsl,
            port: info.port,
            ...(nextManagedRun ? { managedRun: true } : { managedRun: undefined }),
          },
        })
      }
      return this.connect()
    }
    if (!info) this.askedPort = false
    this.failed()
  }

  /** `askedResume`: the session's hello named the last one, which the host may have kept. */
  private handlersFor(session: HostSession, askedResume: boolean): SessionHandlers {
    const mine = (): boolean => this.session === session
    return {
      welcomed: (welcome) => {
        if (mine()) this.welcomed(session, welcome, askedResume)
      },
      addresses: (addresses) => {
        if (mine()) this.addresses(addresses, session.via)
      },
      renamed: (name) => {
        if (!mine()) return
        this.client.options.hosts.update(this.id, { deviceName: name })
        this.client.options.changed()
      },
      hostRenamed: (name) => {
        if (!mine()) return
        const previous = this.host
        const aliases = mergeHostAliases(name, previous?.aliases, [
          previous?.name,
          previous?.displayName,
        ])
        this.client.options.hosts.update(this.id, {
          name,
          displayName: undefined,
          aliases,
        })
        this.client.options.changed()
      },
      message: (message) => {
        if (mine()) this.message(session, message)
      },
      ended: (end) => {
        if (!mine()) return
        this.session = null
        this.ended(session, end)
      },
    }
  }

  private welcomed(session: HostSession, welcome: Welcome, askedResume: boolean): void {
    const { hosts, now } = this.client.options
    const resumed = askedResume && this.resumeToken !== null && welcome.resumed !== undefined
    if (this.keptTimer) clearTimeout(this.keptTimer)
    this.keptTimer = null
    // A new session: main's port for the last one goes, and with it what was in flight.
    if (!resumed) this.lose()
    this.resumeToken = welcome.resume ?? null
    this.askedPort = false
    // A host added over SSH or local WSL is reached through it alone, whatever addresses it has.
    const previous = this.host
    const localTunnel = previous?.ssh !== undefined || previous?.wsl !== undefined
    const identity = welcomeIdentity(welcome, previous)
    const systemName = welcome.host.systemName ?? previous?.systemName
    const clearDisplayName =
      previous?.displayName !== undefined &&
      (welcome.host.name !== previous.name || welcome.host.name === previous.displayName)
    hosts.update(this.id, {
      name: welcome.host.name,
      ...(systemName !== undefined ? { systemName } : {}),
      ...(welcome.host.deviceId ? { deviceId: welcome.host.deviceId } : {}),
      ...(clearDisplayName ? { displayName: undefined } : {}),
      platform: welcome.host.platform,
      version: welcome.host.version,
      deviceName: welcome.device.name,
      addresses: localTunnel
        ? []
        : merged(session.via, welcome.addresses, previous?.addresses ?? []),
      // A host that no longer uses the relay says none, and is reached directly alone.
      relay: welcome.relay ?? ('relay' in session.via ? previous?.relay : undefined),
      lastOnlineAt: (now ?? Date.now)(),
      removed: false,
      account: identity.account,
      clientId: identity.clientId,
      aliases: identity.aliases,
      otherAccount: undefined,
    })
    // A host of another account than the one this computer is signed in to is folded.
    if (this.folded()) {
      this.client.options.log('info', `Host ${this.id} is another account's; leaving it`)
      this.drop()
      this.lose()
      return this.set({ state: 'stopped', reason: 'other_account' })
    }
    this.failures = 0
    this.stopPutOff()
    this.client.clearHealedRelays(this.id)
    this.set(this.online(session.via, welcome.terminal, welcome.features))
    // The host read main's requests up to the one it names; the rest go again.
    this.requests.attach(session.wire(), resumed ? welcome.resumed!.request : 0)
    for (const message of this.unsent.splice(0)) session.send(message)
    for (const done of [...this.awaiting]) done()
    if (!resumed) this.mainPort.open()
    this.sendPreference()
    this.resumable = welcome.protocol >= RESUME_VERSION
    this.standbys = welcome.features.includes(STANDBY_FEATURE)
    if (!resumed) this.sentPaceMs = 0
    this.syncPace(session)
    if (this.taking === session) this.taking = null
    this.lastMoveAt = (now ?? Date.now)()
    this.clearFailbackTimer()
    // Once another round trip checked the handshake's, to say how quick the path is.
    void session.pathChecked().then(() => {
      if (this.session !== session || localTunnel) return
      const path = this.pathForLog(session.via)
      this.logPath(`Host ${this.id}'s session is on ${wayOf(session.via)}`, path)
    })
    this.settleAside(resumed)
    // A session on a path without a relay keeps one on standby; one on the relay tries the rest.
    if (!('relay' in session.via)) void this.joinStandby(session)
    else {
      if (this.asked) this.compareSoon(0)
      else if (this.host?.addresses.length) {
        this.compareSoon(this.client.options.compareAfterMs ?? COMPARE_AFTER_MS)
      }
      this.scheduleFailbackCheck()
      const { relay } = session.via
      const picked = this.host && this.pickedRelay(this.host, relay)
      if (picked && picked !== relay) this.checkPickLater()
    }
    // 对存量未登录且非纯自建中继的 daemon 执行后台静默补登，不阻塞也不踢掉既有连接。
    if (this.client.needsDaemonAttach(welcome)) {
      this.scheduleDaemonAttach(session, welcome)
    }
  }

  private clearFailbackTimer(): void {
    if (this.failbackTimer) clearTimeout(this.failbackTimer)
    this.failbackTimer = null
  }

  /**
   * Schedules a background failback probe when running on a lower-priority relay tier in
   * `'priority'` mode, enforcing the 60s anti-flap cooldown since the last route transition.
   */
  private scheduleFailbackCheck(): void {
    if (this.closed) return
    const session = this.session
    const host = this.host
    if (!session?.open || !('relay' in session.via) || !host?.relay || host.ssh || host.wsl) {
      this.clearFailbackTimer()
      return
    }
    const effective = this.client.resolveEffectivePolicy(host.relay, this.id)
    if (effective.mode !== 'priority') {
      this.clearFailbackTimer()
      return
    }
    const currentTier = this.client.relayTierFor(host.relay, this.id, session.via.relay)
    if (currentTier === null || currentTier <= 0) {
      this.clearFailbackTimer()
      return
    }
    const now = (this.client.options.now ?? Date.now)()
    const cooldown = this.client.options.failbackCooldownMs ?? FAILBACK_COOLDOWN_MS
    const wait = Math.max(0, cooldown - (now - this.lastMoveAt))
    if (wait === 0) {
      this.clearFailbackTimer()
      this.compareSoon(0)
      return
    }
    if (this.failbackTimer) return
    this.failbackTimer = setTimeout(() => {
      this.failbackTimer = null
      if (!this.closed && this.session?.open && 'relay' in this.session.via) {
        this.compareSoon(0)
      }
    }, wait)
    this.failbackTimer.unref?.()
  }

  private scheduleDaemonAttach(session: HostSession, welcome: Welcome): void {
    if (this.closed || this.daemonAttaching || this.session !== session) return
    if (session.skipDaemonBackfill || !session.canAttach(welcome)) return
    // Resuming a link may create a new HostSession. A transport change is not
    // approval to repeat a grant whose first result may have been lost.
    const epoch = this.client.options.daemonAccount?.epoch()
    if (epoch == null || this.lastDaemonAttempt === epoch) return
    if (session.daemonEpoch !== undefined && session.daemonEpoch !== epoch) return
    this.lastDaemonAttempt = epoch
    session.skipDaemonBackfill = true
    void this.backfillDaemon(session, welcome)
  }

  private async backfillDaemon(session: HostSession, welcome: Welcome): Promise<void> {
    this.daemonAttaching = true
    try {
      const host = this.host
      if (!host || host.removed || this.folded()) return
      const outcome = await this.client.attachDaemon(
        session,
        welcome,
        this.id,
        host.publicKey,
        undefined,
        () =>
          !this.closed &&
          this.session === session &&
          this.connection.state === 'online' &&
          this.host?.addedAt === host.addedAt &&
          !this.host?.removed &&
          !this.folded(),
        (params) => this.requests.attachAccount(params, ACCOUNT_ATTACH_TIMEOUT_MS),
      )
      if (this.closed || this.session !== session || !session.canAttach(welcome)) return
      if (outcome.kind === 'attached' || outcome.kind === 'already_signed_in') {
        const updatedWelcome: Welcome = {
          ...welcome,
          account: outcome.account,
          ...(outcome.clientId ? { clientId: outcome.clientId } : {}),
        }
        session.welcome = updatedWelcome
        this.client.options.hosts.update(this.id, {
          account: outcome.account,
          ...(outcome.clientId ? { clientId: outcome.clientId } : {}),
          otherAccount: undefined,
        })
        this.client.options.changed()
        return
      }
      if (outcome.kind === 'other_account') {
        const currentAccount = this.client.account()
        this.client.options.hosts.update(this.id, {
          ...(outcome.accountId ? { account: outcome.accountId } : {}),
          ...(currentAccount ? { otherAccount: currentAccount } : {}),
        })
        this.accountChanged()
        return
      }
    } finally {
      this.daemonAttaching = false
    }
  }

  /** A welcome after a move: the connection it left becomes the standby once the host says so. */
  private settleAside(resumed: boolean): void {
    const aside = this.aside
    if (!aside) return
    if (!resumed || !this.keepAside) {
      this.aside = null
      aside.close()
      return
    }
    if (!aside.standby) return
    this.aside = null
    this.setStandby(aside)
  }

  /** Tells a host that hears of them this computer's fastest relay regions. */
  sendPreference(): void {
    const session = this.session
    if (!session?.open || !session.welcome!.features.includes(REGIONS_CHANNEL_FEATURE)) return
    const regions = this.client.options.relay?.regions
    const prefer = regions?.preferMessage()
    if (prefer) session.send(prefer)
    if (!session.welcome!.features.includes(SPONSORS_CHANNEL_FEATURE)) return
    const sponsors = regions?.preferSponsorMessage?.()
    if (sponsors) session.send(sponsors)
  }

  /** A request from main goes now, or once the host is back; it is kept until answered. */
  private fromMain(data: unknown): void {
    const { type, id } = (data ?? {}) as { type?: unknown; id?: unknown }
    if (type === 'request' && typeof id === 'number' && Number.isSafeInteger(id)) {
      return this.requests.request(data as Record<string, unknown>)
    }
    if (type !== 'two-way' && this.session?.open) this.session.send(data)
  }

  private message(session: HostSession, message: ChannelMessage): void {
    if (session.welcome!.protocol >= RESUME_VERSION) {
      this.acks.counted(message.kind === 'bytes' ? message.data.length : 0)
    }
    if (message.kind === 'bytes') {
      if (this.forwards.bytes(message.stream, message.data)) return
      return this.requests.bytes(message.stream, message.data)
    }
    const value = message.value
    if (typeof value !== 'object' || value === null) return
    if (isP2pMessage(value)) {
      const signal = parseP2p(value)
      if (signal) this.p2pOffers.get(signal.id)?.signal(signal)
      return
    }
    const { type, allowed } = value as { type?: unknown; allowed?: unknown }
    if (type === 'rd.prepared') return session.rd.receive(value)
    if (type === 'two-way') {
      const peer = this.twoWayPeer()
      if (typeof peer !== 'string' && peer.session === session)
        this.client.options.twoWay?.receive(peer, value as Record<string, unknown>)
      return
    }
    // The host moves to another relay: reached through that one from now on.
    if (type === 'relay') {
      const moved = parseRelayMoved(value)
      if (moved === undefined || !this.host || this.host.ssh || this.host.wsl) return
      const main = this.client.options.relay?.main
      if (
        !moved ||
        (main && hostOwnRelays(moved, main).length === 0 && !moved.policy && !moved.groups)
      ) {
        this.client.setOwnRelayState(this.id, null)
      }
      this.client.options.hosts.update(this.id, { relay: moved ?? undefined })
      this.client.options.changed()
      this.scheduleFailbackCheck()
      this.client.options.log(
        'info',
        `Host ${this.id} moves to ${moved ? 'another relay' : 'no relay'}`,
      )
      return
    }
    if (type === 'relay.regions' || type === 'relay.sponsors') {
      const regions = this.client.options.relay?.regions
      if (regions && session.welcome!.features.includes(REGIONS_CHANNEL_FEATURE)) {
        const taken =
          type === 'relay.regions'
            ? regions.hostRegions(this.id, value)
            : regions.hostSponsors?.(this.id, value)
        void taken?.then(() => {
          if (this.closed) return
          const updated = this.client.refreshOnlineRelayMetadata()
          this.regionsChanged(false)
          if (updated) this.client.options.changed()
          this.client.options.regionsChanged?.(this.id)
        })
      }
      return
    }
    if (type === 'relay.own') {
      const main = this.client.options.relay?.main
      if (!main) return
      const parsed = parseRelayOwn(value, main)
      if (!parsed) return
      const owns =
        parsed.owns && parsed.owns.length > 0
          ? parsed.owns.map((entry) => ({
              ...(entry.id !== undefined ? { id: entry.id } : {}),
              ...(entry.name !== undefined ? { name: entry.name } : {}),
              url: entry.url,
              ...(entry.pin !== undefined ? { pin: entry.pin } : {}),
              hostRtt: entry.rtt,
              ...(entry.connected !== undefined ? { connected: entry.connected } : {}),
            }))
          : parsed.own
            ? [
                {
                  url: parsed.own.url,
                  ...(parsed.own.pin !== undefined ? { pin: parsed.own.pin } : {}),
                  hostRtt: parsed.own.rtt,
                },
              ]
            : []
      const hasState = owns.length > 0 || parsed.groups !== undefined || parsed.policy !== undefined
      this.client.setOwnRelayState(
        this.id,
        hasState
          ? {
              owns,
              ...(parsed.groups !== undefined ? { groups: parsed.groups } : {}),
              ...(parsed.policy !== undefined ? { policy: parsed.policy } : {}),
            }
          : null,
      )
      this.regionsChanged()
      this.scheduleFailbackCheck()
      this.client.options.regionsChanged?.(this.id)
      return
    }
    // The owner allowed devices the terminal, or stopped allowing it.
    if (type === 'terminal' && this.connection.state === 'online') {
      return this.set(this.online(session.via, allowed === true, session.welcome?.features))
    }
    if (OWN.has(type) || this.forwards.message(value)) return
    this.requests.received(value as Record<string, unknown>)
  }

  private toMain(message: unknown): void {
    const sendMain = (payload: unknown): void => this.mainPort.send(payload)
    const dispatch = this.client.options.dispatchToMain
    if (dispatch) dispatch(this.id, message, sendMain)
    else sendMain(message)
  }

  private addresses(addresses: DirectAddress[], answered: Via): void {
    const host = this.host
    if (!host || host.ssh || host.wsl) return
    this.client.options.hosts.update(this.id, {
      addresses: merged(answered, addresses, host.addresses),
    })
    this.client.options.changed()
    // The host may have joined a network this computer is on.
    if ('relay' in answered && addresses.length > 0) {
      this.compareSoon(this.client.options.compareAfterMs ?? COMPARE_AFTER_MS)
    }
  }

  private ended(session: HostSession, { welcomed, reason }: SessionEnd): void {
    this.trial.end()
    this.client.options.twoWay?.disconnected(session)
    this.forwards.dropConnections()
    if (this.closed || this.paused) return
    this.acks.pause()
    this.requests.detach()
    // A move or a promotion that failed before its welcome leaves the session the host kept.
    const taking = this.taking === session
    if (taking) this.taking = null
    if (this.host?.wsl && this.wslMaintaining) {
      if (welcomed || taking) this.lose()
      return
    }
    const { hosts } = this.client.options
    if (welcomed) hosts.online(this.id)
    if (reason === null) {
      this.times.failed(pathKey(session.via))
      if (
        'relay' in session.via &&
        !(session.via.own !== undefined
          ? session.via.own
          : this.client.ownRelayUrl(session.via.relay))
      ) {
        this.client.options.relay?.regions?.failed?.(session.via.relay)
      }
    }
    // A host that says why ends the session; one that just went keeps it for a while.
    const kept =
      (welcomed || taking) && reason === null && this.resumeToken !== null && this.resumable
    if (kept) {
      // Counted from the first drop, which a promotion or a move after it does not put off.
      if (!this.keptTimer) {
        const resumeMs = this.client.options.resumeMs ?? RESUME_MS
        this.keptUntil = performance.now() + resumeMs
        this.scheduleKeptExpiry(resumeMs)
      }
      // The connection a move left, or the standby, takes the session over at once.
      const aside = this.aside?.open ? this.aside : this.standby?.standby ? this.standby : null
      if (aside) return this.promote(aside)
    } else if (welcomed || taking) {
      this.lose()
    }
    if (reason === 'expired') {
      // This direction expired. The owner did not revoke the other grant.
      this.client.options.twoWay?.hostExpired(this.id)
      void this.client.remove(this.id, false)
      return
    }
    if (reason === 'removed') {
      hosts.update(this.id, { removed: true })
      void this.client.options.twoWay?.hostRemoved(this.id, 'peer')
      return this.set({ state: 'stopped', reason: 'removed' })
    }
    if (reason === 'update_client') return this.set({ state: 'stopped', reason })
    if (reason === 'other_account') {
      const current = this.client.account()
      if (current !== null) hosts.update(this.id, { otherAccount: current })
      this.lose()
      this.set({ state: 'stopped', reason })
      // It may sign back in to this computer's account; nothing else would say so.
      return this.schedule(TURNED_AWAY_MS)
    }
    if (reason === 'update_host') {
      this.set({ state: 'stopped', reason })
      return this.schedule(MAX_RETRY_MS)
    }
    if (this.host?.wsl && this.wslPause !== null) {
      return this.set({ state: 'offline', wslPaused: this.wslPause })
    }
    if (!welcomed && !taking) return this.failed()
    // Reconnecting in place: the host shows as offline only once a try fails.
    this.failures = 0
    this.set({ state: 'connecting' })
    this.schedule(this.client.retryDelay(1))
  }

  /**
   * The host's session on a connection that is up, waiting a while for the next one: a way to the
   * host that needs it asked over is often wanted just as the network changed under both.
   */
  async connected(signal: AbortSignal): Promise<HostSession | null> {
    const current = (): HostSession | null =>
      this.session?.open && !this.session.rd.signal.aborted ? this.session : null
    if (current() || this.closed || signal.aborted) return current()
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.awaiting.delete(done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, SESSION_WAIT_MS)
      this.awaiting.add(done)
      signal.addEventListener('abort', done, { once: true })
    })
    return signal.aborted ? null : current()
  }

  /** Whether the host still answers on `session`, and the link has not left that connection. */
  async answersOn(session: HostSession, within: number): Promise<boolean> {
    return this.session === session && (await session.answers(within)) && this.session === session
  }

  /** Lasts as long as the host's session, however many connections that takes. */
  get sessionSignal(): AbortSignal {
    return this.hostSession.signal
  }

  /** Says it on the session's connection, or its next one while the host keeps the session. */
  tell(message: unknown): void {
    if (this.session?.open) return this.session.send(message)
    if (this.resumeToken !== null && this.unsent.length < MAX_UNSENT) this.unsent.push(message)
  }

  /** A remote desktop on a relay of its own ended here. */
  desktopLeft(): void {
    this.desktopEndedAt = performance.now()
  }

  /** Whether the relay may not have noticed yet, as after the line broke. */
  get desktopEndedLately(): boolean {
    return (
      this.desktopEndedAt !== null && performance.now() - this.desktopEndedAt < RELAY_NOTICES_MS
    )
  }

  /** Returns live capability & route metadata for this host's Control Lane session. */
  routeInfo(): HostRouteInfo {
    const session = this.session
    const online = session?.open === true
    const features = online ? (session.welcome?.features ?? []) : []
    const onCloudRelay =
      online &&
      'relay' in session.via &&
      !(session.via.own !== undefined
        ? session.via.own
        : this.client.ownRelayUrl(session.via.relay))
    const cloudGroup =
      onCloudRelay && session && 'relay' in session.via
        ? this.client.cloudRelayGroup(session.via.relay, this.id)
        : null
    const onBlockedRdRelay = cloudGroup === 'community' || cloudGroup === 'main'
    const routeKind = online
      ? classifyRouteKind(session.via, {
          ssh: Boolean(this.host?.ssh),
          onCloudRelay,
          cloudGroup,
        })
      : null
    return {
      online,
      supportsDataLane: features.includes(DATA_LANE_FEATURE),
      supportsP2p: features.includes(P2P_DATA_FEATURE) || features.includes(P2P_FEATURE),
      onOfficialRelay: onCloudRelay,
      onBlockedRdRelay,
      routeKind,
      punchFailed: this.punchFailed,
      readsReplaces: features.includes(READS_REPLACES_FEATURE),
    }
  }

  /**
   * Opens a WebRTC `kettu-data` DataChannel transport to this host using encrypted signaling over
   * the active Control Lane session. Reuses an established `RTCPeerConnection` when available
   * (single-PC dual-channel) and enforces client backoff unless `bypassBackoff` is set.
   */
  async openP2pDataTransport(
    signal: AbortSignal,
    options?: { bypassBackoff?: boolean; newPeer?: boolean },
  ): Promise<{ transport: Transport; retryAfterMs?: number }> {
    const session = this.session
    if (this.closed || !session?.open || !session.welcome) {
      throw new P2pPunchError('closed', 'Host Control Lane session is offline')
    }
    const features = session.welcome.features
    if (!features.includes(P2P_DATA_FEATURE) && !features.includes(P2P_FEATURE)) {
      throw new P2pPunchError('unsupported', 'Host does not support WebRTC P2P')
    }
    const system = this.client.options.peers?.() ?? null
    if (!system) {
      throw new P2pPunchError('unsupported', 'Local WebRTC backend is unavailable')
    }
    if (signal.aborted) {
      const error = new Error('P2P dial aborted')
      error.name = 'AbortError'
      throw error
    }

    // Single RTCPeerConnection dual-channel fast path: reuse open PC with 0 extra ICE!
    if (this.activePeer?.isReusable && !options?.newPeer) {
      try {
        const transport = await this.activePeer.openChannel(P2P_DATA_LABEL)
        if (signal.aborted) {
          transport.close()
          const error = new Error('P2P dial aborted')
          error.name = 'AbortError'
          throw error
        }
        this.p2pBackoff.recordSuccess()
        this.client.options.punched?.(true)
        return { transport }
      } catch {
        this.activePeer = null
      }
    }

    if (options?.bypassBackoff) {
      this.p2pBackoff.reset()
    } else if (!this.p2pBackoff.canAttempt()) {
      const waitMs = this.p2pBackoff.retryAfterMs()
      const err = new P2pPunchError('rate_limited', `P2P punch cooling down (${waitMs}ms)`)
      throw Object.assign(err, { retryAfterMs: waitMs })
    }

    const offer = new PeerOffer({
      system,
      label: P2P_DATA_LABEL,
      log: (line) => this.client.options.log('info', `Host ${this.id}: P2P ${line}`),
      send: (message) => this.tell(message),
    })
    this.p2pOffers.set(offer.id, offer)
    const onAbort = (): void => {
      offer.close()
    }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      const transport = await offer.opened
      if (signal.aborted) {
        transport.close()
        const error = new Error('P2P dial aborted')
        error.name = 'AbortError'
        throw error
      }
      this.activePeer = offer
      this.p2pBackoff.recordSuccess()
      this.punchFailed = false
      this.client.options.punched?.(true)
      return { transport }
    } catch (error) {
      if (signal.aborted) {
        const abortErr = new Error('P2P dial aborted')
        abortErr.name = 'AbortError'
        throw abortErr
      }
      const reason: P2pFailureReason = error instanceof P2pPunchError ? error.reason : 'ice_failed'
      this.p2pBackoff.recordFailure(reason)
      this.punchFailed = true
      this.client.options.punched?.(false, reason)
      throw error instanceof P2pPunchError ? error : new P2pPunchError(reason)
    } finally {
      signal.removeEventListener('abort', onAbort)
      this.p2pOffers.delete(offer.id)
    }
  }

  private closeP2pOffers(): void {
    for (const offer of [...this.p2pOffers.values()]) offer.close()
    this.p2pOffers.clear()
    this.activePeer = null
  }

  /** The host's session is gone, or no longer to be resumed: main's port for it closes. */
  private lose(): void {
    this.clearFailbackTimer()
    this.closeAsides()
    this.closeP2pOffers()
    this.hostSession.abort()
    this.hostSession = new AbortController()
    this.unsent.length = 0
    if (this.keptTimer) clearTimeout(this.keptTimer)
    this.keptTimer = null
    this.resumeToken = null
    this.acks.reset()
    this.requests.lose()
    this.forwards.closeAll()
    this.mainPort.close()
    this.client.options.hostPortClosed?.(this.id)
  }

  private scheduleKeptExpiry(delay: number): void {
    // A failed dial can check the deadline while the original timer is still pending.
    this.keptTimer ??= setTimeout(() => {
      this.keptTimer = null
      this.expireKept()
    }, Math.ceil(delay))
  }

  /** Gives up the session the host kept once it would keep it no longer. */
  private expireKept(): void {
    if (this.resumeToken === null || this.session) return
    const remaining = this.keptUntil - performance.now()
    if (remaining > 0) return this.scheduleKeptExpiry(remaining)
    const wasTrying = this.trying !== null
    this.lose()
    if (wasTrying) {
      // Drop the stale-resume dial so the host cannot resume a session whose state we discarded,
      // then reconnect fresh without a resume token.
      this.cancel()
      void this.connect()
    }
  }

  private failed(relay?: RelayProblem): void {
    this.failures++
    this.expireKept()
    // A host that needs an update keeps saying so, and waits the longest, between its tries.
    if (this.stoppedFor('update_host')) return this.schedule(MAX_RETRY_MS)
    if (this.stoppedFor('other_account')) return this.schedule(TURNED_AWAY_MS)
    if (this.host?.wsl && this.wslMaintaining) return
    if (this.host?.wsl && this.wslPause !== null) {
      return this.set({ state: 'offline', wslPaused: this.wslPause })
    }
    this.set(relay ? { state: 'offline', relay } : { state: 'offline' })
    if (
      !this.host?.ssh &&
      !this.host?.wsl &&
      !this.host?.removed &&
      (relay === 'host_offline' || relay === 'unreachable')
    ) {
      this.client.maybeAutoHeal()
    }
    this.schedule(this.client.retryDelay(this.failures))
  }

  private schedule(delay: number): void {
    if (this.closed || this.paused) return
    if (this.host?.wsl && this.wslMaintaining) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.connect()
    }, delay)
  }

  private set(connection: HostConnection): void {
    this.connection = connection
    this.client.options.changed()
  }

  /**
   * The path's round trip moved enough to tell Settings, at most every few seconds: the status
   * carries it, and nothing else would send the status again.
   */
  private timedPath(key: string): void {
    const rtt = this.times.rtt(key)
    if (rtt === null) return
    const now = Date.now()
    const before = this.reportedRtt
    const moved = before === null || Math.abs(rtt - before) >= Math.max(5, before * 0.2)
    if (!moved || now - this.rttReportedAt < RTT_REPORT_MS) return
    this.reportedRtt = rtt
    this.rttReportedAt = now
    this.client.options.changed()
  }

  /** The connection with what this side measured of its path: the round trip and the standby. */
  timedConnection(): HostConnection {
    const connection = this.connection
    if (connection.state !== 'online') return connection
    const rtt = this.times.rtt(pathKey(viaOf(connection)))
    const standby = this.standby?.via
    const standbyRelay = standby && 'relay' in standby ? standby.relay : null
    if (rtt === null && standbyRelay === null) return connection
    return {
      ...connection,
      ...(rtt !== null ? { rtt: Math.round(rtt) } : {}),
      ...(standbyRelay !== null ? { standbyRelay } : {}),
    }
  }

  /** Online through `via`, naming the relay's region when the signed list names it. */
  private online(via: Via, terminal: boolean, features?: readonly string[]): HostConnection {
    const allowed = {
      ...(terminal ? { terminal: true as const } : {}),
      ...(features && features.length > 0 ? { features: [...features] } : {}),
    }
    if ('peer' in via) return { state: 'online', peer: true, ...allowed }
    if (!('relay' in via)) return { state: 'online', address: via.address, ...allowed }
    return { ...this.client.relayedConnection(via), ...allowed }
  }
}

/** Transient macOS peer-to-peer and internal virtual interfaces that do not carry host routes. */
const IGNORED_NETWORK_INTERFACE = /^(?:awdl|llw|anpi)/i

/** True when `address` is non-routable link-local (IPv6 `fe80::/10` or IPv4 `169.254.0.0/16`). */
function isLinkLocalAddress(address: string): boolean {
  return (
    /^fe[89ab][0-9a-f]:/i.test(address) ||
    address.startsWith('169.254.') ||
    /^::ffff:169\.254\./i.test(address)
  )
}

/**
 * The routable addresses of this computer's interfaces, which change with the network it is on.
 * Excludes loopback/internal entries, link-local addresses (`fe80::/10`, `169.254.0.0/16`), and
 * volatile macOS peer-to-peer / internal interfaces (`awdl*`, `llw*`, `anpi*`) while preserving
 * routable VPN addresses on `utun*` interfaces.
 */
export function networkPrint(interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>): string {
  try {
    return Object.entries(interfaces ?? networkInterfaces())
      .filter(([name]) => !IGNORED_NETWORK_INTERFACE.test(name))
      .flatMap(([name, entries]) =>
        (entries ?? [])
          .filter((entry) => !entry.internal && !isLinkLocalAddress(entry.address))
          .map((entry) => `${name} ${entry.address}`),
      )
      .sort()
      .join('\n')
  } catch {
    return ''
  }
}

function relayViaOf(joined: { relay: string; own?: boolean }): Via {
  return { relay: joined.relay, ...(joined.own !== undefined ? { own: joined.own } : {}) }
}

/** The path through the relay at `url`, to try beside the one a session is on. */
function relayCandidate({ url, route }: { url: string; route: RelayRoute }): Candidate {
  return {
    key: pathKey({ relay: url }),
    open: async (signal) => {
      const joined = await route(signal)
      return { transport: joined.transport, via: relayViaOf(joined) }
    },
  }
}

/** The kind of path `via` is, for the log. */
function wayOf(via: Via): string {
  return 'relay' in via ? 'the relay' : 'peer' in via ? 'peer to peer' : 'a direct address'
}

function viaOf(connection: Extract<HostConnection, { state: 'online' }>): Via {
  if ('peer' in connection) return { peer: true }
  return 'relay' in connection ? { relay: connection.relay } : { address: connection.address }
}

function sameStringRecord(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (a[key] !== b[key]) return false
  }
  return true
}

function sameStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function sameHostConnection(a: HostConnection, b: HostConnection): boolean {
  if (a.state !== 'online' || b.state !== 'online') return false
  if ('relay' in a && 'relay' in b) {
    return (
      a.relay === b.relay &&
      a.own === b.own &&
      a.region === b.region &&
      sameStringRecord(a.regionNames, b.regionNames) &&
      a.terminal === b.terminal &&
      sameStringList(a.features, b.features)
    )
  }
  return false
}

/**
 * The answering address first, then the host's own list, or what was kept while it sends none;
 * a session through the relay answered at no address.
 */
function merged(answered: Via, told: DirectAddress[], kept: DirectAddress[]): DirectAddress[] {
  const rest = told.length > 0 ? told : kept
  return 'address' in answered ? [answered.address, ...rest] : rest
}

type PairingCleanup = NonNullable<Extract<HostPairingState, { state: 'failed' }>['cleanup']>

/** Pairing with the host of a pasted link, until it is added or the pairing ends. */
class Pairing {
  private rollbackWelcome: Welcome | null = null
  private finishing?: Promise<void>
  private readonly aborting = new AbortController()
  private session: HostSession | null = null
  private done = false

  constructor(
    private readonly client: HostClient,
    readonly pairId: number,
    private readonly expectedHostId?: string,
    private readonly epoch = client.options.daemonAccount?.epoch(),
  ) {}

  async run(payload: PairingPayload, model: string): Promise<void> {
    const { expectedHostId } = this
    const { options } = this.client
    const publicKey = Buffer.from(payload.hostKey).toString('base64')
    const hostId = await deviceId(payload.hostKey)
    if (this.done) return
    if (this.epoch !== options.daemonAccount?.epoch()) return this.finish('signed_out')
    const existing = options.hosts.get(hostId)
    if (
      expectedHostId !== undefined &&
      (hostId !== expectedHostId || !existing || existing.publicKey !== publicKey)
    ) {
      return this.finish('other_host')
    }
    this.say({ state: 'connecting' })
    const relay = this.client.relayRoute(payload.relay, null, undefined, undefined, {
      includeFastRegions: true,
    })
    // For an already-paired host, try the known-device Noise IK handshake over the link's relay
    // and addresses first so the host welcomes immediately without needing owner re-approval.
    const known =
      existing !== null && !existing.removed && !existing.ssh && existing.publicKey === publicKey
    if (known) {
      const outcome = await this.tryKnown(payload, publicKey, relay)
      if (outcome === 'done' || this.done) return
    }
    if (this.epoch !== options.daemonAccount?.epoch()) return this.finish('signed_out')
    // Only a code handshake can bind rollback to this particular approval.
    const hello = this.client.hello(model)
    const offerRollback =
      expectedHostId === undefined &&
      options.client.kind === 'desktop' &&
      !!options.daemonAccount &&
      hello.account !== undefined
    if (offerRollback) hello.features = [...(hello.features ?? []), PAIRING_ROLLBACK]
    const result = await dial({
      addresses: payload.addresses,
      connect: this.client.connect,
      relay: typeof relay === 'function' ? relay : null,
      start: (transport) =>
        startDeviceChannel({
          transport,
          hostKey: payload.hostKey,
          key: options.key,
          psk: payload.secret,
          hello: null,
        }),
      hello,
      timeoutMs: this.client.timeoutMs,
      signal: this.aborting.signal,
    })
    if (result.kind === 'aborted') return
    if (this.done) {
      if (result.kind === 'open') result.channel.close()
      return
    }
    if (result.kind === 'dropped') return this.finish('void')
    if (result.kind === 'unreachable') {
      const problem = result.relay ?? (typeof relay === 'string' ? relay : null)
      if (problem === 'wrong_account' || problem === 'signed_out') return this.finish(problem)
      return this.finish('unreachable')
    }
    const code = await pairingCode(result.channel.handshakeHash)
    if (this.done) {
      result.channel.close()
      return
    }
    this.say({ state: 'confirm', code })
    const session = new HostSession(result.channel, result.via, options.log, options.keepalive)
    this.session = session
    session.start(
      {
        welcomed: (welcome) => void this.added(session, publicKey, payload, welcome, offerRollback),
        addresses: () => {},
        renamed: () => {},
        hostRenamed: () => {},
        ended: ({ reason }) =>
          this.finish(
            reason === 'rejected' ||
              reason === 'update_client' ||
              reason === 'update_host' ||
              reason === 'other_account'
              ? reason
              : 'void',
          ),
      },
      null,
    )
  }

  /**
   * Verifies an already-paired host over the link's relay/addresses with a known-device Noise IK
   * handshake. Returns `'done'` once updated, aborted or failed on a non-auth error; `'fallback'`
   * when the host no longer knows this device and the pairing PSK handshake should run instead.
   */
  private async tryKnown(
    payload: PairingPayload,
    publicKey: string,
    relay: RelayRoute | RelayProblem | null,
  ): Promise<'done' | 'fallback'> {
    const { options } = this.client
    const result = await dial({
      addresses: payload.addresses,
      connect: this.client.connect,
      relay: typeof relay === 'function' ? relay : null,
      start: (transport) =>
        startDeviceChannel({
          transport,
          hostKey: payload.hostKey,
          key: options.key,
          hello: null,
        }),
      hello: this.client.hello(),
      timeoutMs: this.client.timeoutMs,
      signal: this.aborting.signal,
    })
    if (result.kind === 'aborted') return 'done'
    if (this.done) {
      if (result.kind === 'open') result.channel.close()
      return 'done'
    }
    // The host dropped the IK handshake because it no longer holds this device's key.
    if (result.kind === 'dropped') return 'fallback'
    if (result.kind === 'unreachable') {
      const problem = result.relay ?? (typeof relay === 'string' ? relay : null)
      if (problem === 'wrong_account' || problem === 'signed_out') this.finish(problem)
      else this.finish('unreachable')
      return 'done'
    }
    const session = new HostSession(result.channel, result.via, options.log, options.keepalive)
    this.session = session
    const answer = await new Promise<
      { kind: 'welcomed'; welcome: Welcome } | { kind: 'ended'; reason: ClosingReason | null }
    >((resolve) => {
      session.start(
        {
          welcomed: (welcome) => resolve({ kind: 'welcomed', welcome }),
          addresses: () => {},
          renamed: () => {},
          hostRenamed: () => {},
          ended: ({ reason }) => resolve({ kind: 'ended', reason }),
        },
        WELCOME_TIMEOUT_MS,
      )
    })
    if (answer.kind === 'welcomed') {
      await this.added(session, publicKey, payload, answer.welcome, false)
      return 'done'
    }
    if (this.session === session) this.session = null
    if (this.done) return 'done'
    if (answer.reason === 'removed') return 'fallback'
    if (
      answer.reason === 'update_client' ||
      answer.reason === 'update_host' ||
      answer.reason === 'other_account'
    ) {
      this.finish(answer.reason)
      return 'done'
    }
    this.finish('unreachable')
    return 'done'
  }

  close(): Promise<void> {
    return this.finish()
  }

  /** Only a v2 code handshake can release the approval owned by this connection. */
  private async rollback(session: HostSession, welcome: Welcome): Promise<PairingCleanup> {
    if (!welcome.features.includes(PAIRING_ROLLBACK) || !session.canAttach(welcome))
      return 'unconfirmed'
    try {
      const answer = await session.callBeforeAdopt(
        'pairing.rollback',
        {},
        PAIRING_ROLLBACK_TIMEOUT_MS,
      )
      if ('error' in answer)
        return answer.error === 'closed' && session.removedOnClose ? 'removed' : 'unconfirmed'
      return answer.result === 'preserved' ? 'preserved' : 'unconfirmed'
    } catch {
      return 'unconfirmed'
    }
  }

  private async added(
    session: HostSession,
    publicKey: string,
    payload: PairingPayload,
    welcome: Welcome,
    rollbackOffered: boolean,
  ): Promise<void> {
    // Claim cleanup before yielding. Close and a grant failure share this one attempt.
    session.handOver(IGNORED)
    // A targeted relay update is connection-only, including after a code fallback
    // and when the live link adopts this session.
    const relayUpdate = this.expectedHostId !== undefined
    const needsAttach = !relayUpdate && this.client.needsDaemonAttach(welcome, rollbackOffered)
    if (relayUpdate) session.daemonEpoch = this.epoch ?? undefined
    session.skipDaemonBackfill = relayUpdate || needsAttach
    if (rollbackOffered && needsAttach) this.rollbackWelcome = welcome
    let effectiveWelcome = welcome
    const key = publicKeyBytes(publicKey)
    const id = key ? await deviceId(key) : null
    if (this.done && welcome.daemon) return
    // Logout can otherwise turn a required grant into a connection-only success.
    if (welcome.daemon && this.epoch !== this.client.options.daemonAccount?.epoch())
      return this.finish('signed_out')
    if (needsAttach) {
      const outcome = await this.client.attachDaemon(
        session,
        welcome,
        id,
        publicKey,
        this.pairId,
        () =>
          !this.done &&
          this.session === session &&
          this.epoch === this.client.options.daemonAccount?.epoch(),
        (params) => {
          // Once sent, even a dropped response can mean the daemon is signed in.
          this.rollbackWelcome = null
          return session.callBeforeAdopt('account.attach', params, ACCOUNT_ATTACH_TIMEOUT_MS)
        },
      )
      if (this.done) return
      if (outcome.kind === 'unconfirmed') this.rollbackWelcome = null
      if (outcome.kind === 'attached' || outcome.kind === 'already_signed_in') {
        effectiveWelcome = {
          ...welcome,
          account: outcome.account,
          ...(outcome.clientId ? { clientId: outcome.clientId } : {}),
        }
        session.welcome = effectiveWelcome
      } else if (outcome.kind === 'device_limit') {
        return this.finish('device_limit', outcome.detail)
      } else {
        return this.finish(
          outcome.kind === 'failed' || outcome.kind === 'stale' ? 'unreachable' : outcome.kind,
        )
      }
    }
    const kept = await keepHost(
      this.client,
      session,
      effectiveWelcome,
      publicKey,
      {
        addresses: payload.addresses,
        relay: payload.relay,
      },
      () => !this.done || !effectiveWelcome.daemon,
    )
    if (!kept) return this.finish('save_failed', undefined, !!effectiveWelcome.account)
    if (this.done) return
    this.done = true
    this.client.ended(this)
    this.say({
      state: 'added',
      host: kept.status,
      ...(kept.updated ? { updated: true as const } : {}),
    })
  }

  private finish(reason?: HostPairingFailure, detail?: string, signedIn?: boolean): Promise<void> {
    if (this.done) return this.finishing ?? Promise.resolve()
    this.done = true
    this.aborting.abort()
    this.finishing = this.complete(reason, detail, signedIn)
    return this.finishing
  }

  private async complete(
    reason?: HostPairingFailure,
    detail?: string,
    signedIn?: boolean,
  ): Promise<void> {
    const session = this.session
    const cleanup =
      session && this.rollbackWelcome
        ? await this.rollback(session, this.rollbackWelcome)
        : undefined
    if (reason || !session?.welcome || session.welcome.daemon) session?.close()
    this.client.ended(this)
    if (reason)
      this.say({
        state: 'failed',
        reason,
        ...(detail ? { detail } : {}),
        ...(cleanup ? { cleanup } : {}),
        ...(signedIn !== undefined ? { signedIn } : {}),
      })
  }

  private say(state: HostPairingState): void {
    this.client.options.pairing(this.pairId, state)
  }
}

/** Account client id and prior-name aliases derived from a host's welcome and previous record. */
function welcomeIdentity(
  welcome: Welcome,
  previous?: Pick<KnownHost, 'name' | 'displayName' | 'account' | 'clientId' | 'aliases'> | null,
): { account: string | null; clientId: string | undefined; aliases: string[] | undefined } {
  const account = welcome.account ?? null
  const sameAccount = account !== null && previous?.account === account
  const clientId =
    account === null
      ? undefined
      : (welcome.clientId ?? (sameAccount ? previous?.clientId : undefined))
  const aliases = mergeHostAliases(welcome.host.name, previous?.aliases, [
    welcome.host.systemName,
    previous?.name,
    welcome.host.name !== previous?.name ? previous?.displayName : undefined,
  ])
  return { account, clientId, aliases }
}

/**
 * Keeps a host that welcomed this computer after a pairing, as its link's connection; null when
 * it could not be kept. `paired`: the addresses and relay the pairing knew it by. When the key
 * matches an already-paired non-SSH host (not removed), updates its relay and addresses in place
 * while preserving `addedAt`.
 */
async function keepHost(
  client: HostClient,
  session: HostSession,
  welcome: Welcome,
  publicKey: string,
  paired: { addresses: DirectAddress[]; relay: HostRelay | undefined },
  active: () => boolean = () => true,
): Promise<{ status: HostStatus; updated: boolean } | null> {
  // Its end until the link takes it is the link's to handle, as it reconnects.
  session.handOver(IGNORED)
  const key = publicKeyBytes(publicKey)
  const id = key ? await deviceId(key) : null
  const existing = id ? client.options.hosts.get(id) : null
  const updating =
    existing !== null && !existing.removed && !existing.ssh && existing.publicKey === publicKey
  const relay = welcome.relay ?? ('relay' in session.via ? paired.relay : undefined)
  const addresses = merged(session.via, welcome.addresses, paired.addresses)
  let host: KnownHost | null
  if (updating) {
    const identity = welcomeIdentity(welcome, existing)
    const systemName = welcome.host.systemName ?? existing.systemName
    const clearDisplayName =
      existing.displayName !== undefined &&
      (welcome.host.name !== existing.name || welcome.host.name === existing.displayName)
    host = await client.options.hosts.updatePairing(existing.id, {
      name: welcome.host.name,
      ...(systemName !== undefined ? { systemName } : {}),
      ...(welcome.host.deviceId ? { deviceId: welcome.host.deviceId } : {}),
      ...(clearDisplayName ? { displayName: undefined } : {}),
      platform: welcome.host.platform,
      version: welcome.host.version,
      addresses,
      deviceName: welcome.device.name,
      relay,
      lastOnlineAt: (client.options.now ?? Date.now)(),
      removed: false,
      account: identity.account,
      clientId: identity.clientId,
      aliases: identity.aliases,
      otherAccount: undefined,
    })
  } else {
    const identity = welcomeIdentity(welcome)
    host = await client.options.hosts.add({
      publicKey,
      name: welcome.host.name,
      ...(welcome.host.systemName ? { systemName: welcome.host.systemName } : {}),
      ...(welcome.host.deviceId ? { deviceId: welcome.host.deviceId } : {}),
      platform: welcome.host.platform,
      version: welcome.host.version,
      addresses,
      deviceName: welcome.device.name,
      ...(relay ? { relay } : {}),
      account: identity.account,
      ...(identity.clientId ? { clientId: identity.clientId } : {}),
      ...(identity.aliases ? { aliases: identity.aliases } : {}),
    })
  }
  if (!host) {
    client.options.log('warn', 'A host that welcomed this computer could not be kept')
    session.close()
    return null
  }
  if (!active()) return null
  return { status: client.adopt(host, session), updated: updating }
}

/** Why pairing with a host of the account ended, from the host's closing reason. */
function discoveryFailure(reason: ClosingReason | null): HostPairingFailure {
  switch (reason) {
    case 'rejected':
    case 'busy':
    case 'cooling_down':
    case 'update_client':
    case 'update_host':
    case 'other_account':
      return reason
    case 'remote_off':
    case 'stopping':
    case 'unavailable':
      return 'host_offline'
    default:
      return 'void'
  }
}

/**
 * Pairing with a host of the same Kettu account that the relay lists: the IK handshake with the
 * discovery prologue to the listed key, the code both screens show, and then both the host's
 * owner and this computer's user have to say yes.
 */
class DiscoveryPairing {
  private readonly aborting = new AbortController()
  private session: HostSession | null = null
  private code: string | null = null
  private transcript: PairTranscript | null = null
  private matched = false
  private done = false
  private reverse = false

  constructor(
    private readonly client: HostClient,
    readonly pairId: number,
  ) {}

  async run(
    relayId: string,
    ownKey: string | null,
    model: string,
    group: PairGroup | null,
  ): Promise<void> {
    const { options } = this.client
    this.say({ state: 'connecting' })
    // Listed again, so the key and relays are the relay's now and not a page's.
    const account = this.client.account()
    const listed = await this.client.accountHosts(ownKey)
    if (this.done) return
    if (listed.state !== 'ok') {
      return this.fail(listed.state === 'signed_out' ? 'signed_out' : 'unreachable')
    }
    const found = listed.hosts.find((host) => host.relayId === relayId)
    if (!found) return this.fail('host_offline')
    const relayClient = options.relay
    if (!relayClient) return this.fail('unreachable')
    const token = relayClient.token()
    const hasOwn = found.relays.some((entry) => entry.own === true)
    if (!token && !hasOwn) return this.fail('signed_out')
    const endpoints = this.client.discoveryRelayEndpoints(found.relays, token)
    if (endpoints.length === 0) return this.fail('unreachable')
    const relay = this.client.relayVia(relayId, token, endpoints)
    const result = await dial({
      addresses: [],
      connect: this.client.connect,
      relay,
      start: (transport) =>
        startDeviceChannel({
          transport,
          hostKey: new Uint8Array(Buffer.from(found.publicKey, 'base64')),
          key: options.key,
          prologue: DISCOVER_PROLOGUE,
          hello: null,
        }),
      timeoutMs: this.client.timeoutMs,
      signal: this.aborting.signal,
    })
    if (result.kind === 'aborted') return
    if (this.done) {
      if (result.kind === 'open') result.channel.close()
      return
    }
    // A host that drops the handshake no longer lets devices find it, or is not signed in.
    if (result.kind === 'dropped') return this.fail('host_offline')
    if (result.kind === 'unreachable') {
      const problem = result.relay
      if (problem === 'wrong_account' || problem === 'signed_out' || problem === 'host_offline') {
        return this.fail(problem)
      }
      return this.fail('unreachable')
    }
    const exchange = await deviceDiscovery(result.channel, group ?? undefined)
    if (this.done) return result.channel.close()
    if (!('code' in exchange)) return this.fail(discoveryFailure(exchange.closing))
    this.code = exchange.code
    this.transcript = exchange.transcript
    const session = new HostSession(exchange.channel, result.via, options.log, options.keepalive)
    this.session = session
    session.start(
      {
        welcomed: (welcome) => void this.added(session, found, welcome, account),
        addresses: () => {},
        renamed: () => {},
        hostRenamed: () => {},
        ended: ({ reason }) => this.fail(discoveryFailure(reason)),
      },
      null,
    )
    session.send(this.client.hello(model))
    this.say({
      state: 'compare',
      code: exchange.code,
      matched: false,
      transcript: exchange.transcript,
    })
  }

  /**
   * This computer's user saw the same code on both screens, or not, which ends the pairing;
   * `reverse`: once added, the host is let use this computer too.
   */
  match(match: boolean, reverse = false): void {
    if (this.done) return
    if (!match) return this.fail('void')
    if (!this.session || this.code === null || this.transcript === null || this.matched) return
    this.matched = true
    this.reverse = reverse
    this.session.send({ type: 'pair-confirm' })
    this.say({ state: 'compare', code: this.code, matched: true, transcript: this.transcript })
  }

  /** Add host closed: a pairing the host has not added ends, and the host's request with it. */
  close(): void {
    if (this.done) return
    this.done = true
    this.aborting.abort()
    if (!this.session?.welcome) this.session?.close()
    this.client.ended(this)
  }

  private async added(
    session: HostSession,
    found: AccountHost,
    welcome: Welcome,
    account: string | null,
  ): Promise<void> {
    const main = this.client.options.relay?.main
    const ownEntry = found.relays.find((entry) => entry.own === true)
    const officialRelays = found.relays.filter((entry) => !entry.own)
    const domainUrls = officialRelays
      .filter((entry) => !entry.pin && (!main || trustedRelay(entry.url, main)))
      .map((entry) => entry.url)
    const fallbackUrls =
      domainUrls.length > 0 ? domainUrls : officialRelays.length > 0 && main ? [main] : []
    const fallbackRelay: HostRelay = {
      id: found.relayId,
      urls: fallbackUrls,
      ...(ownEntry
        ? {
            own: {
              url: ownEntry.url,
              ...(ownEntry.pin ? { pin: ownEntry.pin } : {}),
            },
          }
        : {}),
    }
    const kept = await keepHost(this.client, session, welcome, found.publicKey, {
      addresses: [],
      relay: fallbackRelay,
    })
    if (!kept) return this.fail('void')
    if (this.done) return
    this.done = true
    this.client.ended(this)
    const { status, updated } = kept
    const extra = {
      ...(updated ? { updated: true as const } : {}),
      ...(account && account === this.client.account() && officialRelays.length > 0
        ? { discoveredAccount: account }
        : {}),
    }
    if (!this.reverse) return this.say({ state: 'added', host: status, ...extra })
    // The channel was verified by the codes, so the host takes this computer's own host on it.
    const reverse = welcome.features.includes(REVERSE_HOST_FEATURE)
      ? await this.client.grantReverse(status.id)
      : 'unsupported'
    this.say({ state: 'added', host: this.client.statusOf(status.id) ?? status, reverse, ...extra })
  }

  private fail(reason: HostPairingFailure): void {
    if (this.done) return
    this.done = true
    this.aborting.abort()
    this.session?.close()
    this.client.ended(this)
    this.say({ state: 'failed', reason })
  }

  private say(state: HostPairingState): void {
    this.client.options.pairing(this.pairId, state)
  }
}

/** What a failed ssh means for adding a machine. */
const SSH_FAILURES: Record<SshProblem, SshAddFailure> = {
  missing: 'ssh_missing',
  unreachable: 'ssh_unreachable',
  auth: 'ssh_auth',
  host_unknown: 'ssh_host_unknown',
  host_changed: 'ssh_host_changed',
  forwarding: 'ssh_forwarding',
  // The forward reached nothing, after the daemon said where it listens.
  refused: 'ssh_not_running',
}

/**
 * Adding a machine over SSH: the daemon is installed when missing and updated when older than
 * this app, never moved back from a newer one; this computer's key is recorded on it, which the
 * login proves the user may do, and the channel opens through ssh. The host is kept once it
 * welcomes this computer.
 */
class SshAdding {
  private readonly aborting = new AbortController()
  private session: HostSession | null = null
  private done = false

  constructor(
    private readonly client: HostClient,
    readonly pairId: number,
    private readonly epoch = client.options.daemonAccount?.epoch(),
  ) {}

  async run(address: SshAddress, model: string): Promise<void> {
    const { options } = this.client
    const wanted = options.client.version
    const device: SshDevice = {
      publicKey: Buffer.from(options.key.publicKey).toString('base64'),
      name: normalizeDeviceName(options.name()) ?? PRODUCT_NAME,
      kind: options.client.kind,
      platform: options.client.platform,
      model: isDeviceModel(model) ? model : '',
    }
    this.say({ state: 'ssh', step: 'connecting' })
    let setup = await this.setup(address, device)
    if (!setup) return
    if (this.epoch !== options.daemonAccount?.epoch()) return this.fail('signed_out')
    const unsupported = unsupportedSystem(setup.report.system)
    if (unsupported) return this.fail('ssh_unsupported', unsupported)
    const installed = setup.report.version
    const running = setup.report.host?.version ?? null
    const older =
      installed === null ||
      compareVersions(installed, wanted) < 0 ||
      (running !== null && compareVersions(running, wanted) < 0)
    // A daemon running in the foreground cannot be restarted over SSH, so connect to it as it is.
    if (older && !(setup.report.service === false && setup.report.host !== null)) {
      this.say(
        installed === null
          ? { state: 'ssh', step: 'installing', version: wanted }
          : { state: 'ssh', step: 'updating', from: running ?? installed, to: wanted },
      )
      let plan: { script: string; checksums?: string }
      try {
        plan = await this.client.installPlan(wanted, this.aborting.signal)
      } catch (error) {
        if (this.done) return
        return this.fail('ssh_install', lastLines((error as Error).message))
      }
      let install = await this.ssh(address, plan.script, INSTALL_TIMEOUT_MS)
      if (!install) return
      if (install.code !== 0 && isRemoteDownloadFailure(install)) {
        this.client.options.log(
          'info',
          `Remote daemon download failed on ${address.target}; retrying via local download and SSH pipe transfer`,
        )
        const relayed = await this.client.relayInstall({
          address,
          version: wanted,
          system: setup.report.system,
          checksums: plan.checksums,
          signal: this.aborting.signal,
        })
        if (!relayed || this.done) return
        if (relayed.problem) {
          return this.fail(SSH_FAILURES[relayed.problem], lastLines(relayed.stderr))
        }
        if (relayed.code === 255 || relayed.code === null) {
          return this.fail('ssh_failed', lastLines(relayed.stderr))
        }
        install = relayed
      }
      if (install.code !== 0) {
        return this.fail('ssh_install', lastLines(`${install.stdout}\n${install.stderr}`))
      }
      this.say({ state: 'ssh', step: 'adding' })
      setup = await this.setup(address, device)
      if (!setup) return
    } else {
      // The login's run already recorded this computer, or found the daemon down.
      this.say({ state: 'ssh', step: 'adding' })
    }
    const info = setup.report.host
    const hostKey = info ? publicKeyBytes(info.publicKey) : null
    if (!info || !hostKey) {
      if (setup.report.failed === NOT_RUNNING) return this.fail('ssh_not_running')
      return this.fail('ssh_failed', lastLines(setup.run.stderr))
    }
    this.say({ state: 'ssh', step: 'opening' })
    const forward = new SshForward(this.client.ssh, address)
    const result = await dial({
      addresses: [{ host: SSH_LOOPBACK, port: info.port }],
      connect: forward.connect,
      start: (transport) =>
        startDeviceChannel({ transport, hostKey, key: options.key, hello: null }),
      hello: this.client.hello(),
      timeoutMs: this.client.sshTimeoutMs,
      signal: this.aborting.signal,
    })
    if (result.kind === 'aborted') return
    if (this.done) {
      if (result.kind === 'open') result.channel.close()
      return
    }
    if (result.kind !== 'open') {
      const problem = forward.problem()
      return this.fail(problem ? SSH_FAILURES[problem] : 'ssh_failed', forward.detail())
    }
    const session = new HostSession(result.channel, result.via, options.log, options.keepalive)
    this.session = session
    session.start(
      {
        welcomed: (welcome) => void this.added(session, address, info, welcome),
        addresses: () => {},
        renamed: () => {},
        hostRenamed: () => {},
        ended: ({ reason }) =>
          reason === 'update_client' || reason === 'update_host'
            ? this.fail(reason)
            : this.fail('ssh_failed', forward.detail()),
      },
      WELCOME_TIMEOUT_MS,
    )
  }

  /** Add host closed: what runs over ssh stops, and a host not welcomed yet is not kept. */
  close(): void {
    if (this.done) return
    this.done = true
    this.aborting.abort()
    if (!this.session?.welcome || this.session.welcome.daemon) this.session?.close()
    this.client.ended(this)
  }

  /** The setup script's run and report, or null once adding failed or ended. */
  private async setup(
    address: SshAddress,
    device: SshDevice,
  ): Promise<{ run: SshRun; report: SshSetupReport } | null> {
    const run = await this.ssh(address, setupScript(device), SETUP_TIMEOUT_MS)
    if (!run) return null
    const report = parseSetupReport(run.stdout)
    // No POSIX shell answered, as on Windows.
    if (!report.system) {
      this.fail('ssh_unsupported')
      return null
    }
    return { run, report }
  }

  /** A script's run once ssh got through, or null once adding failed for ssh or ended. */
  private async ssh(
    address: SshAddress,
    script: string,
    timeoutMs: number,
  ): Promise<SshRun | null> {
    const run = await runSsh(this.client.ssh, address, script, {
      timeoutMs,
      signal: this.aborting.signal,
    })
    if (!run || this.done) return null
    if (run.problem) this.fail(SSH_FAILURES[run.problem], lastLines(run.stderr))
    else if (run.code === 255 || run.code === null) this.fail('ssh_failed', lastLines(run.stderr))
    else return run
    return null
  }

  private async added(
    session: HostSession,
    address: SshAddress,
    info: SshHostInfo,
    welcome: Welcome,
  ): Promise<void> {
    session.handOver(IGNORED)
    let effectiveWelcome = welcome
    const key = publicKeyBytes(info.publicKey)
    const hostId = key ? await deviceId(key) : null
    if (this.done && welcome.daemon) return session.close()
    if (welcome.daemon && this.epoch !== this.client.options.daemonAccount?.epoch())
      return this.fail('signed_out')
    const previousSameSsh = this.client.options.hosts
      .list()
      .find((kept) => kept.ssh && sameSshAddress(kept.ssh, address))
    if (this.client.needsDaemonAttach(welcome)) {
      session.skipDaemonBackfill = true
      const outcome = await this.client.attachDaemon(
        session,
        welcome,
        hostId,
        info.publicKey,
        this.pairId,
        () =>
          !this.done &&
          this.session === session &&
          this.epoch === this.client.options.daemonAccount?.epoch(),
        (params) => session.callBeforeAdopt('account.attach', params, ACCOUNT_ATTACH_TIMEOUT_MS),
      )
      if (this.done) return session.close()
      if (outcome.kind === 'attached' || outcome.kind === 'already_signed_in') {
        effectiveWelcome = {
          ...welcome,
          account: outcome.account,
          ...(outcome.clientId ? { clientId: outcome.clientId } : {}),
        }
        session.welcome = effectiveWelcome
      } else if (outcome.kind === 'device_limit') {
        // SSH setup provides no proof that it created a new pairing.
        return this.fail('device_limit', outcome.detail)
      } else {
        return this.fail(
          outcome.kind === 'failed' || outcome.kind === 'stale' ? 'ssh_failed' : outcome.kind,
        )
      }
    }
    // The key the handshake was made to, as the daemon printed it over the login.
    const identity = welcomeIdentity(effectiveWelcome)
    const inheritedDisplayName =
      previousSameSsh?.displayName && previousSameSsh.displayName !== effectiveWelcome.host.name
        ? previousSameSsh.displayName
        : undefined
    const host = await this.client.options.hosts.add({
      publicKey: info.publicKey,
      name: effectiveWelcome.host.name,
      ...(effectiveWelcome.host.systemName ? { systemName: effectiveWelcome.host.systemName } : {}),
      ...(effectiveWelcome.host.deviceId ? { deviceId: effectiveWelcome.host.deviceId } : {}),
      ...(inheritedDisplayName ? { displayName: inheritedDisplayName } : {}),
      platform: effectiveWelcome.host.platform,
      version: effectiveWelcome.host.version,
      addresses: [],
      deviceName: effectiveWelcome.device.name,
      ssh: { ...address, port: info.port },
      ...(identity.account !== null ? { account: identity.account } : {}),
      ...(identity.clientId ? { clientId: identity.clientId } : {}),
      ...(identity.aliases ? { aliases: identity.aliases } : {}),
    })
    if (!host) {
      this.client.options.log('warn', 'A host added over SSH could not be kept')
      session.close()
      return this.fail('save_failed', undefined, !!effectiveWelcome.account)
    }
    if (this.done && welcome.daemon) return session.close()
    // The login reaches one daemon, so a host kept at this address is it before it reset its key.
    for (const kept of this.client.options.hosts.list()) {
      if (kept.id !== host.id && kept.ssh && sameSshAddress(kept.ssh, address)) {
        await this.client.remove(kept.id)
      }
    }
    const status = this.client.adopt(host, session)
    if (this.done) return
    this.done = true
    this.client.ended(this)
    this.say({ state: 'added', host: status })
  }

  private fail(reason: HostPairingFailure, detail?: string, signedIn?: boolean): void {
    if (this.done) return
    this.done = true
    this.aborting.abort()
    this.session?.close()
    this.client.ended(this)
    this.say({
      state: 'failed',
      reason,
      ...(detail ? { detail } : {}),
      ...(signedIn !== undefined ? { signedIn } : {}),
    })
  }

  private say(state: HostPairingState): void {
    this.client.options.pairing(this.pairId, state)
  }
}

const failure = (reason: SshManageFailure, detail?: string): SshManageResult => ({
  ok: false,
  reason,
  ...(detail ? { detail } : {}),
})

/** What an action ends with once the client stopped under it. */
const STOPPED = failure('ssh_failed')

/** Why a script's run failed for ssh itself, or null when ssh got through. */
function sshFailure(run: SshRun): SshManageResult | null {
  if (run.problem) return failure(SSH_FAILURES[run.problem], lastLines(run.stderr))
  if (run.code === 255 || run.code === null) return failure('ssh_failed', lastLines(run.stderr))
  return null
}

/**
 * What the page of a host added over SSH does to it there: updating it to this computer's version
 * as adding does, moving it to another address of the same machine, uninstalling it, and trying
 * it now. Where the daemon there says its key, it must be the host's, so another machine at the
 * address is never changed.
 */
class SshManaging {
  constructor(
    private readonly client: HostClient,
    private readonly host: KnownHost,
    private readonly route: SshRoute,
    private readonly signal: AbortSignal,
  ) {}

  run(action: SshManageAction): Promise<SshManageResult> {
    switch (action.kind) {
      case 'update':
        return this.update()
      case 'address':
        return this.move(action.address)
      case 'uninstall':
        return this.uninstall(action.data)
      case 'reconnect':
        return this.client.reconnect(this.host.id).then(() => ({ ok: true }))
    }
  }

  private async update(): Promise<SshManageResult> {
    const wanted = this.client.options.client.version
    const setup = await this.setup(this.route)
    if ('failed' in setup) return setup.failed
    const { report } = setup
    const unsupported = unsupportedSystem(report.system)
    if (unsupported) return failure('ssh_unsupported', unsupported)
    if (report.host && report.host.publicKey !== this.host.publicKey) return failure('other_host')
    const installed = report.version
    const running = report.host?.version ?? null
    const needsInstall =
      installed === null ||
      compareVersions(installed, wanted) < 0 ||
      (running !== null && compareVersions(running, wanted) < 0)
    if (needsInstall) {
      // Aligned with DaemonUpdater: a foreground daemon without a service cannot be restarted over SSH.
      if (report.service === false) return failure('update_foreground')
      let plan: { script: string; checksums?: string }
      try {
        plan = await this.client.installPlan(wanted, this.signal)
      } catch (error) {
        return this.signal.aborted
          ? STOPPED
          : failure('ssh_install', lastLines((error as Error).message))
      }
      let install = await runSsh(this.client.ssh, this.route, plan.script, {
        timeoutMs: INSTALL_TIMEOUT_MS,
        signal: this.signal,
      })
      if (!install) return STOPPED
      const failed = sshFailure(install)
      if (failed) return failed
      if (install.code !== 0 && isRemoteDownloadFailure(install)) {
        this.client.options.log(
          'info',
          `Remote daemon download failed on ${this.route.target}; retrying via local download and SSH pipe transfer`,
        )
        const relayed = await this.client.relayInstall({
          address: this.route,
          version: wanted,
          system: report.system,
          checksums: plan.checksums,
          signal: this.signal,
        })
        if (!relayed) return STOPPED
        const relayFailed = sshFailure(relayed)
        if (relayFailed) return relayFailed
        install = relayed
      }
      if (install.code !== 0) {
        return failure('ssh_install', lastLines(`${install.stdout}\n${install.stderr}`))
      }
    }
    // The install restarted the daemon, whose session ends; a try failing meanwhile waits no more.
    void this.client.reconnect(this.host.id)
    return { ok: true }
  }

  private async move(address: SshAddress): Promise<SshManageResult> {
    if (sameSshAddress(address, this.route) && address.identityFile === this.route.identityFile) {
      return { ok: true }
    }
    const setup = await this.setup(address)
    if ('failed' in setup) return setup.failed
    const { report, run } = setup
    const info = report.host
    if (!info) {
      // No Kettu at all there, so not this host's daemon.
      if (report.version === null) return failure('other_host')
      if (report.failed === NOT_RUNNING) return failure('ssh_not_running')
      return failure('ssh_failed', lastLines(run.stderr))
    }
    if (info.publicKey !== this.host.publicKey) return failure('other_host')
    const { hosts, changed } = this.client.options
    if (!hosts.update(this.host.id, { ssh: { ...address, port: info.port } })) {
      return failure('unknown_host')
    }
    changed()
    // A session open on the old address reaches the same daemon and stays.
    void this.client.reconnect(this.host.id)
    return { ok: true }
  }

  private async uninstall(data: boolean): Promise<SshManageResult> {
    // An open session proves the daemon at the address has the host's key.
    if (!this.client.online(this.host.id)) {
      const setup = await this.setup(this.route)
      if ('failed' in setup) return setup.failed
      const info = setup.report.host
      if (info && info.publicKey !== this.host.publicKey) return failure('other_host')
    }
    const run = await runSsh(this.client.ssh, this.route, uninstallRun(data), {
      timeoutMs: SETUP_TIMEOUT_MS,
      signal: this.signal,
    })
    if (!run) return STOPPED
    const failed = sshFailure(run)
    if (failed) return failed
    const report = parseUninstallReport(run.stdout)
    if (run.code === 0 && report.done) {
      await this.client.remove(this.host.id)
      return { ok: true }
    }
    if (report.foreign) return failure('uninstall_foreign', report.foreign)
    if (report.running) return failure('uninstall_running')
    return failure('uninstall_failed', lastLines(`${run.stdout}\n${run.stderr}`))
  }

  /** The setup script's run at `address` without recording a device, once ssh got through. */
  private async setup(
    address: SshAddress,
  ): Promise<{ failed: SshManageResult } | { run: SshRun; report: SshSetupReport }> {
    const setup = await this.client.sshSetup(address, null, this.signal)
    if (!setup) return { failed: STOPPED }
    const failed = sshFailure(setup.run)
    if (failed) return { failed }
    // No POSIX shell answered, as on Windows.
    if (!setup.report.system) return { failed: failure('ssh_unsupported') }
    return setup
  }
}

const WSL_FAILURES: Record<WslProblem, WslAddFailure> = {
  missing: 'wsl_missing',
  not_found: 'wsl_failed',
  uninitialized: 'wsl_uninitialized',
  unsupported_version: 'wsl_unsupported_version',
  refused: 'wsl_not_running',
}

const wslManageFailure = (reason: WslManageFailure, detail?: string): WslManageResult => ({
  ok: false,
  reason,
  ...(detail ? { detail } : {}),
})

const WSL_STOPPED = wslManageFailure('wsl_failed')

function wslRunFailure(run: WslRun): WslManageResult | null {
  if (run.problem) {
    return wslManageFailure(WSL_FAILURES[run.problem], lastLines(`${run.stdout}\n${run.stderr}`))
  }
  if (run.code === null) return wslManageFailure('wsl_failed', lastLines(run.stderr))
  return null
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

/**
 * Adds or links a local WSL 2 distribution on Windows: wakes the distribution, probes systemd and
 * installed Kettu daemon version, installs/upgrades if needed (with local-download relay fallback),
 * starts the daemon (via systemd or Kettu-managed `kettu run`), registers this computer's device
 * key, opens the `WslForward` E2EE channel, and links in-place to any already-paired host sharing
 * the same public key.
 */
class WslAdding {
  private readonly aborting = new AbortController()
  private session: HostSession | null = null
  private keepalive: WslKeepalive | null = null
  private done = false
  private readonly epoch: ReturnType<NonNullable<HostClient['options']['daemonAccount']>['epoch']>

  constructor(
    private readonly client: HostClient,
    readonly pairId: number,
  ) {
    this.epoch = client.options.daemonAccount?.epoch() ?? null
  }

  async run(distro: string, startup: WslStartupMode, model: string): Promise<void> {
    const { options } = this.client
    const wanted = options.client.version
    const device: SshDevice = {
      publicKey: Buffer.from(options.key.publicKey).toString('base64'),
      name: normalizeDeviceName(options.name()) ?? PRODUCT_NAME,
      kind: options.client.kind,
      platform: options.client.platform,
      model: isDeviceModel(model) ? model : '',
    }

    this.say({ state: 'wsl', step: 'waking' })
    this.say({ state: 'wsl', step: 'connecting' })
    let setup = await this.setup(distro, device)
    if (!setup) return
    const unsupported = unsupportedSystem(setup.report.system)
    if (unsupported) return this.fail('wsl_unsupported', unsupported)

    const systemd = setup.report.systemd !== false
    const managedRun = !systemd
    const installed = setup.report.version
    const running = setup.report.host?.version ?? null
    const older =
      installed === null ||
      compareVersions(installed, wanted) < 0 ||
      (running !== null && compareVersions(running, wanted) < 0)

    if (older && !(setup.report.service === false && setup.report.host !== null && !managedRun)) {
      this.say(
        installed === null
          ? { state: 'wsl', step: 'installing', version: wanted }
          : { state: 'wsl', step: 'updating', from: running ?? installed, to: wanted },
      )
      let plan: { script: string; checksums?: string }
      try {
        plan = await this.client.installPlan(wanted, this.aborting.signal, {
          noService: managedRun,
        })
      } catch (error) {
        if (this.done) return
        return this.fail('wsl_install', lastLines((error as Error).message))
      }
      let install = await this.wsl(distro, plan.script, INSTALL_TIMEOUT_MS)
      if (!install) return
      if (install.code !== 0 && isWslDownloadFailure(install)) {
        this.client.options.log(
          'info',
          `WSL daemon download failed in ${distro}; retrying via local download and stdin transfer`,
        )
        const relayed = await this.client.relayWslInstall({
          distro,
          version: wanted,
          system: setup.report.system,
          noService: managedRun,
          checksums: plan.checksums,
          signal: this.aborting.signal,
        })
        if (!relayed || this.done) return
        if (relayed.problem) {
          return this.fail(WSL_FAILURES[relayed.problem], lastLines(relayed.stderr))
        }
        if (relayed.code === null) {
          return this.fail('wsl_failed', lastLines(relayed.stderr))
        }
        install = relayed
      }
      if (install.code !== 0) {
        const output = `${install.stdout}\n${install.stderr}`
        return this.fail(
          isWslUnsupportedInstallOutput(output) ? 'wsl_unsupported' : 'wsl_install',
          lastLines(output),
        )
      }
      this.say({ state: 'wsl', step: 'adding' })
      setup = await this.setup(distro, device)
      if (!setup) return
    } else {
      this.say({ state: 'wsl', step: 'adding' })
    }

    // Ensure daemon is running inside WSL (start systemd service or launch Kettu-managed `kettu run`).
    if (!setup.report.host) {
      if (systemd) {
        await runWsl(this.client.wsl, distro, startSystemdServiceScript(), {
          timeoutMs: SETUP_TIMEOUT_MS,
          signal: this.aborting.signal,
        })
        if (this.done) return
        for (let attempt = 0; attempt < 4 && !setup.report.host && !this.done; attempt++) {
          if (attempt > 0) await sleep(1_000, this.aborting.signal)
          if (this.done) return
          const next = await this.setup(distro, device)
          if (!next) return
          setup = next
        }
      } else {
        this.keepalive = new WslKeepalive({
          program: this.client.wsl,
          distro,
          managedRun: true,
          onPid: this.client.options.onWslPid,
          now: this.client.options.now,
        })
        this.keepalive.ensure()
        for (let attempt = 0; attempt < 10 && !setup.report.host && !this.done; attempt++) {
          await sleep(1_000, this.aborting.signal)
          if (this.done) return
          const next = await this.setup(distro, device)
          if (!next) return
          setup = next
        }
      }
    }

    const info = setup.report.host
    const hostKey = info ? publicKeyBytes(info.publicKey) : null
    if (!info || !hostKey) {
      if (setup.report.failed === NOT_RUNNING) return this.fail('wsl_not_running')
      return this.fail('wsl_failed', lastLines(`${setup.run.stdout}\n${setup.run.stderr}`))
    }

    this.say({ state: 'wsl', step: 'opening' })
    const forward = new WslForward(this.client.wsl, distro, this.client.options.onWslPid)
    const result = await dial({
      addresses: [{ host: SSH_LOOPBACK, port: info.port }],
      connect: forward.connect,
      start: (transport) =>
        startDeviceChannel({ transport, hostKey, key: options.key, hello: null }),
      hello: this.client.hello(),
      timeoutMs: this.client.wslTimeoutMs,
      signal: this.aborting.signal,
    })
    if (result.kind === 'aborted') return
    if (this.done) {
      if (result.kind === 'open') result.channel.close()
      return
    }
    if (result.kind !== 'open') {
      const problem = forward.problem()
      return this.fail(problem ? WSL_FAILURES[problem] : 'wsl_failed', forward.detail())
    }
    const session = new HostSession(result.channel, result.via, options.log, options.keepalive)
    this.session = session
    session.start(
      {
        welcomed: (welcome) => void this.added(session, distro, startup, managedRun, info, welcome),
        addresses: () => {},
        renamed: () => {},
        hostRenamed: () => {},
        ended: ({ reason }) =>
          reason === 'update_client' || reason === 'update_host'
            ? this.fail(reason)
            : this.fail('wsl_failed', forward.detail()),
      },
      WELCOME_TIMEOUT_MS,
    )
  }

  close(): void {
    if (this.done) return
    this.done = true
    this.aborting.abort()
    if (!this.session?.welcome) {
      this.session?.close()
      this.keepalive?.stop()
      this.keepalive = null
    }
    this.client.ended(this)
  }

  private async setup(
    distro: string,
    device: SshDevice,
  ): Promise<{ run: WslRun; report: WslSetupReport } | null> {
    const run = await this.wsl(distro, wslSetupScript(device), SETUP_TIMEOUT_MS)
    if (!run) return null
    const report = parseWslSetupReport(run.stdout)
    if (!report.system) {
      const detail = lastLines(`${run.stdout}\n${run.stderr}`)
      const problem = wslRunFailure(run)
      if (problem && !problem.ok) this.fail(problem.reason as HostPairingFailure, problem.detail)
      else this.fail('wsl_unsupported', detail)
      return null
    }
    return { run, report }
  }

  private async wsl(distro: string, script: string, timeoutMs: number): Promise<WslRun | null> {
    const run = await runWsl(this.client.wsl, distro, script, {
      timeoutMs,
      signal: this.aborting.signal,
    })
    if (!run || this.done) return null
    if (run.problem) {
      this.fail(WSL_FAILURES[run.problem], lastLines(`${run.stdout}\n${run.stderr}`))
      return null
    }
    if (run.code === null) {
      this.fail('wsl_failed', lastLines(run.stderr))
      return null
    }
    return run
  }

  private async added(
    session: HostSession,
    distro: string,
    startup: WslStartupMode,
    managedRun: boolean,
    info: SshHostInfo,
    welcome: Welcome,
  ): Promise<void> {
    session.handOver(IGNORED)
    let effectiveWelcome = welcome
    const key = publicKeyBytes(info.publicKey)
    const hostId = key ? await deviceId(key) : null
    const existingById = hostId ? this.client.options.hosts.get(hostId) : null
    const previousSameDistro = this.client.options.hosts
      .list()
      .find((kept) => kept.wsl && sameWslDistro(kept.wsl, { distro }))
    const linkedExistingPaired = Boolean(existingById && !existingById.removed && !existingById.wsl)

    if (this.client.needsDaemonAttach(welcome)) {
      session.skipDaemonBackfill = true
      const outcome = await this.client.attachDaemon(
        session,
        welcome,
        hostId,
        info.publicKey,
        this.pairId,
        () =>
          !this.done &&
          this.session === session &&
          this.epoch === this.client.options.daemonAccount?.epoch(),
        (params) => session.callBeforeAdopt('account.attach', params, ACCOUNT_ATTACH_TIMEOUT_MS),
      )
      if (this.done) return session.close()
      if (outcome.kind === 'attached' || outcome.kind === 'already_signed_in') {
        effectiveWelcome = {
          ...welcome,
          account: outcome.account,
          ...(outcome.clientId ? { clientId: outcome.clientId } : {}),
        }
        session.welcome = effectiveWelcome
      } else if (outcome.kind === 'device_limit') {
        // WSL setup provides no proof that it created a new pairing.
        return this.fail('device_limit', outcome.detail)
      } else {
        return this.fail(
          outcome.kind === 'failed' || outcome.kind === 'stale' ? 'wsl_failed' : outcome.kind,
        )
      }
    }
    const identity = welcomeIdentity(effectiveWelcome, existingById ?? previousSameDistro ?? null)
    const inheritedSource = existingById ?? previousSameDistro
    const inheritedDisplayName =
      inheritedSource?.displayName && inheritedSource.displayName !== effectiveWelcome.host.name
        ? inheritedSource.displayName
        : undefined
    const host = await this.client.options.hosts.add({
      publicKey: info.publicKey,
      name: effectiveWelcome.host.name,
      ...(effectiveWelcome.host.systemName ? { systemName: effectiveWelcome.host.systemName } : {}),
      ...(effectiveWelcome.host.deviceId ? { deviceId: effectiveWelcome.host.deviceId } : {}),
      ...(inheritedDisplayName ? { displayName: inheritedDisplayName } : {}),
      platform: effectiveWelcome.host.platform,
      version: effectiveWelcome.host.version,
      addresses: [],
      deviceName: effectiveWelcome.device.name,
      wsl: {
        distro,
        port: info.port,
        startup,
        ...(managedRun ? { managedRun: true } : {}),
      },
      ...(identity.account !== null ? { account: identity.account } : {}),
      ...(identity.clientId ? { clientId: identity.clientId } : {}),
      ...(identity.aliases ? { aliases: identity.aliases } : {}),
    })
    if (!host) {
      this.client.options.log('warn', 'A host added via WSL could not be kept')
      session.close()
      return this.fail('wsl_failed')
    }
    // Replace any stale host entry that targeted this exact WSL distro before a key reset.
    for (const kept of this.client.options.hosts.list()) {
      if (kept.id !== host.id && kept.wsl && sameWslDistro(kept.wsl, { distro })) {
        await this.client.remove(kept.id)
      }
    }
    const adoptedKeepalive = this.keepalive
    this.keepalive = null
    const status = this.client.adopt(host, session, adoptedKeepalive)
    if (this.done) return
    this.done = true
    this.client.ended(this)
    this.say({
      state: 'added',
      host: status,
      ...(linkedExistingPaired ? { updated: true as const } : {}),
    })
  }

  private fail(reason: HostPairingFailure, detail?: string): void {
    if (this.done) return
    this.done = true
    this.aborting.abort()
    this.session?.close()
    this.keepalive?.stop()
    this.keepalive = null
    this.client.ended(this)
    this.say({ state: 'failed', reason, ...(detail ? { detail } : {}) })
  }

  private say(state: HostPairingState): void {
    this.client.options.pairing(this.pairId, state)
  }
}

/**
 * Management actions for a local WSL 2 host: update, uninstall, wake, disconnect, and startup
 * policy changes.
 */
class WslManaging {
  constructor(
    private readonly client: HostClient,
    private readonly host: KnownHost,
    private readonly route: WslRoute,
    private readonly signal: AbortSignal,
  ) {}

  run(action: WslManageAction): Promise<WslManageResult> {
    switch (action.kind) {
      case 'update':
        return this.update()
      case 'uninstall':
        return this.uninstall(action.data)
      case 'wake':
        return this.client.wakeWsl(this.host.id).then(() => ({ ok: true }))
      case 'disconnect':
        this.client.disconnectWsl(this.host.id)
        return Promise.resolve({ ok: true })
      case 'startup':
        this.client.setWslStartup(this.host.id, action.startup)
        return Promise.resolve({ ok: true })
    }
  }

  private async update(): Promise<WslManageResult> {
    const wanted = this.client.options.client.version
    const setup = await this.setup(this.route.distro)
    if ('failed' in setup) return setup.failed
    const { report } = setup
    const unsupported = unsupportedSystem(report.system)
    if (unsupported) return wslManageFailure('wsl_unsupported', unsupported)
    if (report.host && report.host.publicKey !== this.host.publicKey) {
      return wslManageFailure('other_host')
    }
    const systemd = report.systemd !== false
    const managedRun = !systemd
    const installed = report.version
    const running = report.host?.version ?? null
    const needsInstall =
      installed === null ||
      compareVersions(installed, wanted) < 0 ||
      (running !== null && compareVersions(running, wanted) < 0)

    if (needsInstall) {
      if (report.service === false && !this.route.managedRun && !managedRun) {
        return wslManageFailure('update_foreground')
      }
      const maintenance = this.client.beginWslMaintenance(this.host.id)
      let installedOk = false
      try {
        if (this.route.managedRun || managedRun) {
          await this.client.stopWslKeepalive(this.host.id)
          if (this.signal.aborted) return WSL_STOPPED
        }
        let plan: { script: string; checksums?: string }
        try {
          plan = await this.client.installPlan(wanted, this.signal, { noService: managedRun })
        } catch (error) {
          return this.signal.aborted
            ? WSL_STOPPED
            : wslManageFailure('wsl_install', lastLines((error as Error).message))
        }
        let install = await runWsl(this.client.wsl, this.route.distro, plan.script, {
          timeoutMs: INSTALL_TIMEOUT_MS,
          signal: this.signal,
        })
        if (!install) return WSL_STOPPED
        const failed = wslRunFailure(install)
        if (failed) return failed
        if (install.code !== 0 && isWslDownloadFailure(install)) {
          const relayed = await this.client.relayWslInstall({
            distro: this.route.distro,
            version: wanted,
            system: report.system,
            noService: managedRun,
            checksums: plan.checksums,
            signal: this.signal,
          })
          if (!relayed) return WSL_STOPPED
          const relayFailed = wslRunFailure(relayed)
          if (relayFailed) return relayFailed
          install = relayed
        }
        if (install.code !== 0) {
          const output = `${install.stdout}\n${install.stderr}`
          return wslManageFailure(
            isWslUnsupportedInstallOutput(output) ? 'wsl_unsupported' : 'wsl_install',
            lastLines(output),
          )
        }
        const currentRoute = this.client.options.hosts.get(this.host.id)?.wsl ?? this.route
        this.client.options.hosts.update(this.host.id, {
          wsl: {
            ...currentRoute,
            ...(managedRun ? { managedRun: true } : { managedRun: undefined }),
          },
        })
        installedOk = true
      } finally {
        this.client.endWslMaintenance(this.host.id, maintenance, { resume: !installedOk })
      }
    } else if ((this.route.managedRun === true) !== managedRun) {
      const currentRoute = this.client.options.hosts.get(this.host.id)?.wsl ?? this.route
      this.client.options.hosts.update(this.host.id, {
        wsl: {
          ...currentRoute,
          ...(managedRun ? { managedRun: true } : { managedRun: undefined }),
        },
      })
    }

    if (this.signal.aborted) return WSL_STOPPED
    await this.client.wakeWsl(this.host.id, {
      forceRestartKeepalive: needsInstall && (this.route.managedRun === true || managedRun),
    })
    return { ok: true }
  }

  private async uninstall(data: boolean): Promise<WslManageResult> {
    if (!this.client.online(this.host.id)) {
      const setup = await this.setup(this.route.distro)
      if ('failed' in setup) return setup.failed
      const { host } = setup.report
      if (host && host.publicKey !== this.host.publicKey) {
        return wslManageFailure('other_host')
      }
    }
    const maintenance = this.client.beginWslMaintenance(this.host.id)
    let removed = false
    try {
      await this.client.stopWslKeepalive(this.host.id)
      if (this.signal.aborted) return WSL_STOPPED
      const run = await runWsl(this.client.wsl, this.route.distro, uninstallRun(data), {
        timeoutMs: SETUP_TIMEOUT_MS,
        signal: this.signal,
      })
      if (!run) return WSL_STOPPED
      const failed = wslRunFailure(run)
      if (failed) return failed
      const report = parseUninstallReport(run.stdout)
      if (report.foreign) return wslManageFailure('uninstall_foreign', report.foreign)
      if (report.running) return wslManageFailure('uninstall_running')
      if (report.done && run.code === 0) {
        await this.client.remove(this.host.id)
        removed = true
        return { ok: true }
      }
      return wslManageFailure('uninstall_failed', lastLines(`${run.stdout}\n${run.stderr}`))
    } finally {
      this.client.endWslMaintenance(this.host.id, maintenance, { resume: !removed })
    }
  }

  private async setup(
    distro: string,
  ): Promise<{ failed: WslManageResult } | { run: WslRun; report: WslSetupReport }> {
    const setup = await this.client.wslSetup(distro, null, this.signal)
    if (!setup) return { failed: WSL_STOPPED }
    const failed = wslRunFailure(setup.run)
    if (failed) return { failed }
    if (!setup.report.system) return { failed: wslManageFailure('wsl_unsupported') }
    return setup
  }
}

/** Live host-reported self-hosted relays, active cloud groups, and routing policy per host. */
interface LiveOwnRelayEntry {
  id?: string
  name?: string
  url: string
  pin?: string
  hostRtt: number | null
  connected?: boolean
}

interface LiveHostRelayState {
  owns: LiveOwnRelayEntry[]
  groups?: RelayGroup[]
  policy?: RelayPolicy
}

function permittedRelayGroups(groups?: RelayGroup[]): RelayGroup[] | undefined {
  return PRO_RELAY ? groups : groups?.filter((group) => group !== 'official')
}

export class HostClient {
  readonly connect: Connect
  readonly timeoutMs: number
  readonly welcomeTimeoutMs: number
  readonly sshTimeoutMs: number
  readonly wslTimeoutMs: number
  readonly wslKeepaliveStopTimeoutMs: number
  readonly wslProbeIntervalMs: number
  readonly wslColdStartProbes: number
  readonly ssh: SshProgram
  readonly wsl: WslProgram
  readonly installScript: (version: string, signal: AbortSignal) => Promise<string>
  readonly installPlan: (
    version: string,
    signal: AbortSignal,
    options?: { noService?: boolean },
  ) => Promise<{ script: string; checksums?: string }>
  readonly relayInstall: (params: {
    address: SshAddress
    version: string
    system: SshSetupReport['system']
    checksums?: string
    signal: AbortSignal
  }) => Promise<SshRun | null>
  readonly relayWslInstall: (params: {
    distro: string
    version: string
    system: SshSetupReport['system']
    noService?: boolean
    checksums?: string
    signal: AbortSignal
  }) => Promise<WslRun | null>
  readonly retryDelay: (failures: number) => number
  private readonly links = new Map<string, HostLink>()
  /** 各主机按需复用、支持排空切路与 60 秒空闲回收的独立数据面连接池。 */
  private readonly dataLanes: ClientDataLanePool
  /** The open connections through cloud relays, by the relay each goes through. */
  private readonly cloudPaths = new Map<{ close(): void }, string>()
  private readonly pairings = new Map<number, Pairing | SshAdding | WslAdding | DiscoveryPairing>()
  /** The hosts an action of their page runs on, which stopping the client aborts. */
  private readonly managing = new Map<string, AbortController>()
  /** Latest host-reported own relays, groups, and routing policy per paired host. */
  private readonly ownRelays = new Map<string, LiveHostRelayState>()
  /** Discovered official relays cached for auto-healed offline hosts until they welcome again. */
  private readonly healedRelays = new Map<string, DiscoveredRelay[]>()
  private relayPreference: RelayPreference
  /** Desired patch pace (ms) requested from connected remote hosts; 0 for foreground streaming. */
  private paceMs = 0
  private stopped = false
  private autoHealing: Promise<void> | null = null
  private pendingAutoHeal = false
  private lastAutoHealAt = -Infinity
  private networkTimer: ReturnType<typeof setInterval> | null = null
  private network = ''

  constructor(readonly options: HostClientOptions) {
    this.connect = options.connect ?? connectTransport
    this.timeoutMs = options.timeoutMs ?? PAIR_HOST_TIMEOUT_MS
    this.welcomeTimeoutMs = options.welcomeTimeoutMs ?? WELCOME_TIMEOUT_MS
    this.sshTimeoutMs = options.sshTimeoutMs ?? SSH_TIMEOUT_MS
    this.wslTimeoutMs = options.wslTimeoutMs ?? SSH_TIMEOUT_MS
    this.wslKeepaliveStopTimeoutMs =
      options.wslKeepaliveStopTimeoutMs ?? WSL_KEEPALIVE_STOP_TIMEOUT_MS
    this.wslProbeIntervalMs = options.wslProbeIntervalMs ?? WSL_COLD_START_PROBE_INTERVAL_MS
    this.wslColdStartProbes = options.wslColdStartProbes ?? WSL_COLD_START_PROBES
    this.ssh = options.ssh ?? SYSTEM_SSH
    this.wsl = options.wsl ?? defaultWslProgram()
    const signedRequests = (signal: AbortSignal) => ({
      fetch,
      userAgent: updaterUserAgent(options.client.version, options.client.platform, process.arch),
      signal,
    })
    this.installPlan = options.installScript
      ? async (version, signal) => ({ script: await options.installScript!(version, signal) })
      : (version, signal, planOpts) =>
          verifiedInstallPlan(version, signedRequests(signal), process.env, planOpts)
    this.installScript =
      options.installScript ??
      (async (version, signal) => (await this.installPlan(version, signal)).script)
    this.relayInstall =
      options.relayInstall ??
      (({ address, version, system, checksums, signal }) =>
        relayInstallOverSsh({
          program: this.ssh,
          address,
          version,
          system,
          requests: signedRequests(signal),
          ...(checksums ? { checksums } : {}),
          signal,
          log: (level, message) => options.log(level, message),
        }))
    this.relayWslInstall =
      options.relayWslInstall ??
      (({ distro, version, system, noService, checksums, signal }) =>
        relayInstallOverWsl({
          program: this.wsl,
          distro,
          version,
          system,
          noService,
          requests: signedRequests(signal),
          ...(checksums ? { checksums } : {}),
          signal,
          log: (level, message) => options.log(level, message),
        }))
    this.retryDelay = options.retryDelay ?? retryDelay
    this.relayPreference =
      options.relayPreference !== undefined
        ? typeof options.relayPreference === 'string'
          ? parseRelayPreference(options.relayPreference)
          : options.relayPreference
        : (options.relay?.regions?.getPreference?.() ?? { kind: 'automatic' })
    if (options.relayPreference !== undefined) {
      options.relay?.regions?.setPreference?.(this.relayPreference)
    }
    this.dataLanes = new ClientDataLanePool({
      dial: (hostId, signal, dialOptions) => this.dialDataLane(hostId, signal, dialOptions),
      log: options.log,
      idleMs: options.dataLaneIdleMs,
      keepalive: options.keepalive,
      fallbackRateBytesPerSec: options.dataLaneFallbackRateBytesPerSec,
      now: options.now,
    })
  }

  /** Current client-side relay preference. */
  getRelayPreference(): RelayPreference {
    return this.relayPreference
  }

  /**
   * Updates the client-side relay preference, syncs `DeviceRegions`, notifies online hosts via
   * `relay.prefer`, and triggers immediate route re-evaluation across links.
   */
  setRelayPreference(next: RelayPreference | string): void {
    const parsed = typeof next === 'string' ? parseRelayPreference(next) : next
    const same = serializeRelayPreference(parsed) === serializeRelayPreference(this.relayPreference)
    this.relayPreference = parsed
    this.options.relay?.regions?.setPreference?.(parsed)
    if (same) return
    for (const link of this.links.values()) {
      link.sendPreference()
      link.preferenceChanged()
    }
    this.options.changed()
  }

  /** Records or clears live own-relay/policy metadata pushed by `relay.own` for a host. */
  setOwnRelayState(hostId: string, state: LiveHostRelayState | null): void {
    const before = this.ownRelays.get(hostId) ?? null
    if (state) {
      this.ownRelays.set(hostId, state)
      if (state.owns.length > 0) {
        void this.options.relay?.regions?.measureOwnRelays?.(
          state.owns.map((own) => ({
            id: own.id ?? 'own',
            url: own.url,
            ...(own.pin ? { pin: own.pin } : {}),
          })),
        )
      }
    } else {
      this.ownRelays.delete(hostId)
    }
    const beforeShape = before
      ? JSON.stringify({
          owns: before.owns.map((o) => [o.id ?? '', o.name ?? '', o.url, o.pin ?? '']),
          groups: before.groups ?? null,
          policy: before.policy ?? null,
        })
      : null
    const nextShape = state
      ? JSON.stringify({
          owns: state.owns.map((o) => [o.id ?? '', o.name ?? '', o.url, o.pin ?? '']),
          groups: state.groups ?? null,
          policy: state.policy ?? null,
        })
      : null
    if (beforeShape !== nextShape) {
      this.options.changed()
    }
  }

  /** Legacy single-own-relay helper kept for callers and tests. */
  setOwnRelay(
    hostId: string,
    own: { url: string; pin?: string; hostRtt: number | null } | null,
  ): void {
    this.setOwnRelayState(hostId, own ? { owns: [own] } : null)
  }

  /** Live connection status reported by `relay.own` for a host's own relay URL, if known. */
  ownRelayConnected(hostId: string, origin: string): boolean | undefined {
    const live = this.ownRelays.get(hostId)
    return live?.owns.find((entry) => entry.url === origin)?.connected
  }

  /** Deduplicated own relays known from paired hosts (stored metadata plus live `relay.own`). */
  knownOwnRelays(): (RelayRegion & { id: string; name?: string })[] {
    const main = this.options.relay?.main
    const byUrl = new Map<string, RelayRegion & { id: string; name?: string }>()
    const currentAccount = this.account()
    for (const host of this.options.hosts.list()) {
      if (host.removed || foldedHost(host, currentAccount)) continue
      const candidates: OwnRelayEndpoint[] = []
      const live = this.ownRelays.get(host.id)
      if (live) {
        for (const entry of live.owns) {
          candidates.push({
            ...(entry.id ? { id: entry.id } : {}),
            ...(entry.name ? { name: entry.name } : {}),
            url: entry.url,
            ...(entry.pin ? { pin: entry.pin } : {}),
          })
        }
      }
      if (main && host.relay) {
        for (const stored of hostOwnRelays(host.relay, main)) {
          if (!candidates.some((item) => item.url === stored.url)) candidates.push(stored)
        }
      }
      for (const candidate of candidates) {
        const existing = byUrl.get(candidate.url)
        if (!existing || (!existing.pin && candidate.pin) || (!existing.name && candidate.name)) {
          byUrl.set(candidate.url, {
            id: candidate.id ?? existing?.id ?? 'own',
            url: candidate.url,
            ...((candidate.name ?? existing?.name)
              ? { name: candidate.name ?? existing?.name }
              : {}),
            ...((candidate.pin ?? existing?.pin) ? { pin: candidate.pin ?? existing?.pin } : {}),
          })
        }
      }
    }
    return [...byUrl.values()]
  }

  /** End-to-end RTT estimate (`hostRtt + deviceRtt`) for a host's own relay when both legs are known. */
  private ownRelayTotalRtt(hostId: string | undefined, origin: string): number | null {
    const deviceRtt = this.options.relay?.regions?.ownRtt?.(origin) ?? null
    const hostRtt = hostId
      ? (this.ownRelays.get(hostId)?.owns.find((entry) => entry.url === origin)?.hostRtt ?? null)
      : null
    return deviceRtt !== null && hostRtt !== null ? deviceRtt + hostRtt : null
  }

  /** Resolves all effective self-hosted relay endpoints for `relay` / `hostId` in priority order. */
  private ownRelaysFor(
    relay: HostRelay,
    hostId: string | undefined,
    main: string,
  ): OwnRelayEndpoint[] {
    const live = hostId ? this.ownRelays.get(hostId) : undefined
    const declared = hostOwnRelays(relay, main)
    const out: OwnRelayEndpoint[] = []
    const add = (entry: OwnRelayEndpoint): void => {
      if (out.some((existing) => existing.url === entry.url)) return
      out.push(entry)
    }
    if (live && live.owns.length > 0) {
      for (const entry of live.owns) {
        add({
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.name ? { name: entry.name } : {}),
          url: entry.url,
          ...(entry.pin ? { pin: entry.pin } : {}),
        })
      }
      // Keep any declared own relay if live didn't drop it via explicit policy; if live has policy, live owns list is authoritative.
      if (!live.policy) {
        for (const entry of declared) add(entry)
      }
      return out
    }
    for (const entry of declared) add(entry)
    return out
  }

  /** Authoritative cloud relay group for `url`: `'main'`, `'official'`, or `'community'`. */
  cloudRelayGroup(url: string, hostId?: string): RelayGroup | 'main' {
    if (this.isMainOfficialRelay(url)) return 'main'
    const regions = this.options.relay?.regions
    const direct = regions?.regionGroup?.(url)
    if (direct) return direct
    if (hostId) {
      const fromRanked = this.relayRegions(hostId)?.find((r) => r.url === url)?.group
      if (fromRanked) return fromRanked
    }
    const fromActive = regions?.activeRegions?.().find((r) => r.url === url)?.group
    if (fromActive) return fromActive
    const fromNodes = regions?.officialNodes?.().find((n) => n.url === url)?.group
    if (fromNodes) return fromNodes
    return 'community'
  }

  /**
   * Resolves the effective routing mode and slot order for a host by combining the host's
   * advertised policy (`relay.own` or `HostRelay.policy`) with any per-host `relayRoute` override.
   */
  resolveEffectivePolicy(
    relay: HostRelay | undefined,
    hostId: string | undefined,
  ): { mode: RelayRoutingMode; order: string[]; hasHostPolicy: boolean } {
    const main = this.options.relay?.main ?? ''
    const live = hostId ? this.ownRelays.get(hostId) : undefined
    const hostPolicy = live?.policy ?? relay?.policy
    const owns = relay && main ? this.ownRelaysFor(relay, hostId, main) : []
    const defaultOrder = (): string[] => {
      const slots: string[] = []
      if (hostPolicy?.order) {
        for (const slot of hostPolicy.order) {
          if (!slots.includes(slot)) slots.push(slot)
        }
      }
      for (const own of owns) {
        const slot = `own:${own.url}`
        if (!slots.includes(slot)) slots.push(slot)
      }
      if (!slots.includes('official')) slots.push('official')
      if (!slots.includes('community')) slots.push('community')
      return slots
    }

    const route = this.hostRelayRoutePreference(hostId)

    if (route === 'auto') {
      return { mode: 'auto', order: defaultOrder(), hasHostPolicy: hostPolicy !== undefined }
    }
    if (route === 'prefer:official') {
      const rest = defaultOrder().filter((slot) => slot !== 'official')
      return { mode: 'priority', order: ['official', ...rest], hasHostPolicy: true }
    }
    if (route === 'prefer:community') {
      const rest = defaultOrder().filter((slot) => slot !== 'community')
      return { mode: 'priority', order: ['community', ...rest], hasHostPolicy: true }
    }
    if (route.startsWith('prefer:own:')) {
      const targetSlot = `own:${route.slice('prefer:own:'.length)}`
      const rest = defaultOrder().filter((slot) => slot !== targetSlot)
      return { mode: 'priority', order: [targetSlot, ...rest], hasHostPolicy: true }
    }
    if (route === 'own') {
      const ownSlots = owns.map((own) => `own:${own.url}`)
      const rest = defaultOrder().filter((slot) => !slot.startsWith('own:'))
      return { mode: 'priority', order: [...ownSlots, ...rest], hasHostPolicy: true }
    }
    if (route === 'official') {
      const cloudSlots = defaultOrder().filter(
        (slot) => slot === 'official' || slot === 'community',
      )
      const rest = defaultOrder().filter((slot) => slot !== 'official' && slot !== 'community')
      return { mode: 'priority', order: [...cloudSlots, ...rest], hasHostPolicy: true }
    }
    // `follow` (default): honor host policy when declared; legacy hosts without policy default to auto.
    if (hostPolicy) {
      return { mode: hostPolicy.mode, order: defaultOrder(), hasHostPolicy: true }
    }
    return { mode: 'auto', order: defaultOrder(), hasHostPolicy: false }
  }

  /**
   * Computes the 0-based priority tier index of `url` under the host's effective policy, or null
   * when the effective routing mode is `'auto'`.
   */
  relayTierFor(
    relay: HostRelay | undefined,
    hostId: string | undefined,
    url: string,
  ): number | null {
    const effective = this.resolveEffectivePolicy(relay, hostId)
    if (effective.mode !== 'priority') return null
    const isOwn = this.ownRelayUrl(url)
    return this.slotTierIndex(url, isOwn, hostId, effective.order)
  }

  private slotTierIndex(
    url: string,
    isOwn: boolean,
    hostId: string | undefined,
    order: readonly string[],
  ): number {
    if (isOwn) {
      const idx = order.indexOf(`own:${url}`)
      return idx >= 0 ? idx : order.length
    }
    const group = this.cloudRelayGroup(url, hostId)
    if (group === 'official') {
      const idx = order.indexOf('official')
      return idx >= 0 ? idx : order.length
    }
    const idx = order.indexOf('community')
    return idx >= 0 ? idx : order.length
  }

  /** Resolves the URL of an official region id from ranked entries, signed list, or main origin. */
  private officialUrlForId(
    id: string,
    ranked: readonly RankedRegion[],
    main: string,
  ): string | null {
    const inRanked = ranked.find((region) => region.id === id)
    if (inRanked) return inRanked.url
    if (id === 'main') return main
    const listed = this.options.relay?.regions?.officialNodes?.().find((node) => node.id === id)
    return listed?.url ?? null
  }

  /** Clears cached discovery-healed relay endpoints once a host welcomes again. */
  clearHealedRelays(hostId: string): void {
    this.healedRelays.delete(hostId)
  }

  /** Sets the per-host relay route override (`'follow'`, `'auto'`, `'prefer:*'`, or legacy `'own'`/`'official'`). */
  setHostRelayRoute(id: string, route: HostRelayRoute): boolean {
    if (!PRO_RELAY && route === 'prefer:official') return false
    const host = this.options.hosts.get(id)
    if (!host) return false
    const next = route === 'follow' ? undefined : route
    if (next === host.relayRoute) return true
    if (!this.options.hosts.update(id, { relayRoute: next })) return false
    // Config sync counts this and the display name as here at once, so a crash must not lose them.
    void this.options.hosts.flush()
    this.links.get(id)?.preferenceChanged()
    this.options.changed()
    return true
  }

  private hostRelayRoutePreference(hostId: string | undefined): HostRelayRoute {
    if (!hostId) return 'follow'
    const route = normalizeHostRelayRoute(this.options.hosts.get(hostId)?.relayRoute) ?? 'follow'
    return !PRO_RELAY && route === 'prefer:official' ? 'follow' : route
  }

  /**
   * 为发现结果构建已校验的拨号端点列表：
   * - 官方中继端点仅在具备账号令牌时携带 `token`（保留已验签的区域 IP 节点指纹）；
   * - 自建中继端点严格使用 `token: null` 并保留自身证书指纹，绝不向自建中继发送账号令牌。
   */
  discoveryRelayEndpoints(
    discovered: readonly DiscoveredRelay[],
    token: string | null,
  ): RelayEndpoint[] {
    const client = this.options.relay
    if (!client) return []
    const activeByUrl = new Map(
      (client.regions?.activeRegions?.() ?? []).map((region) => [region.url, region]),
    )
    const hasOfficial = discovered.some((entry) => !entry.own)
    const domainCandidates = [
      ...discovered.filter((entry) => !entry.own && !entry.pin).map((entry) => entry.url),
      ...(hasOfficial ? [client.main] : []),
    ].filter((url) => trustedRelay(url, client.main))
    const allowedDomain = new Set(
      client.regions ? client.regions.allowed(domainCandidates) : domainCandidates,
    )
    const endpoints: RelayEndpoint[] = []
    const seen = new Set<string>()
    for (const entry of discovered) {
      if (seen.has(entry.url)) continue
      if (entry.own) {
        seen.add(entry.url)
        endpoints.push({
          url: entry.url,
          ...(entry.pin ? { pin: entry.pin } : {}),
          token: null,
        })
        continue
      }
      if (!token) continue
      if (entry.pin) {
        const verified = activeByUrl.get(entry.url)
        if (verified?.pin === entry.pin) {
          seen.add(entry.url)
          endpoints.push({ url: entry.url, pin: entry.pin, token })
        }
      } else if (allowedDomain.has(entry.url)) {
        seen.add(entry.url)
        endpoints.push({ url: entry.url, token })
      }
    }
    if (token && hasOfficial && !seen.has(client.main) && allowedDomain.has(client.main)) {
      endpoints.push({ url: client.main, token })
    }
    return endpoints
  }

  /**
   * Target relay URL when a per-host route override or global manual relay preference locks onto
   * a specific available route on `relay`, or null in automatic / host-priority mode.
   */
  preferredRelayUrl(relay: HostRelay | undefined, hostId: string): string | null {
    const client = this.options.relay
    if (!relay || !client) return null
    const hostRoute = this.hostRelayRoutePreference(hostId)
    const owns = this.ownRelaysFor(relay, hostId, client.main)
    if (hostRoute === 'own') {
      return owns[0]?.url ?? null
    }
    if (hostRoute.startsWith('prefer:own:')) {
      const targetOrigin = hostRoute.slice('prefer:own:'.length)
      return owns.find((entry) => entry.url === targetOrigin)?.url ?? null
    }
    const effective = this.resolveEffectivePolicy(relay, hostId)
    // When host has an explicit priority policy and client is following it, use tiered priority
    // failover & 60s failback instead of hard-locking a single global URL.
    if (hostRoute === 'follow' && effective.hasHostPolicy && effective.mode === 'priority') {
      return null
    }
    return this.chosenRelayUrl(relay, hostId)
  }

  /**
   * The cloud relay picked on this computer, for a session on `current` of a host whose order of
   * relays is followed: null where the host puts `current` before it.
   */
  pickedRelayUrl(relay: HostRelay | undefined, hostId: string, current: string): string | null {
    if (!relay || this.relayPreference.kind !== 'official') return null
    if (this.hostRelayRoutePreference(hostId) !== 'follow') return null
    const tier = this.relayTierFor(relay, hostId, current)
    const picked = tier === null ? null : this.chosenRelayUrl(relay, hostId)
    if (tier === null || picked === null) return null
    return this.relayTierFor(relay, hostId, picked)! <= tier ? picked : null
  }

  private chosenRelayUrl(relay: HostRelay, hostId: string): string | null {
    const client = this.options.relay
    if (!client) return null
    const hostRoute = this.hostRelayRoutePreference(hostId)
    const pref = this.relayPreference
    const owns = this.ownRelaysFor(relay, hostId, client.main)
    const useGlobalPref = hostRoute === 'follow' || hostRoute === 'auto'
    if (useGlobalPref && pref.kind === 'automatic') return null
    if (useGlobalPref && pref.kind === 'own') {
      return owns.find((entry) => entry.url === pref.origin)?.url ?? null
    }
    if (!client.token()) return null
    const live = this.ownRelays.get(hostId)
    const activeGroups = permittedRelayGroups(live?.groups ?? relay.groups)
    const cloudAllowedByGroups = activeGroups === undefined || activeGroups.length > 0
    const hasCloud =
      cloudAllowedByGroups &&
      (relay.urls.some((url) => trustedRelay(url, client.main)) ||
        (activeGroups !== undefined && activeGroups.length > 0))
    if (!hasCloud) return null
    const ranked = this.relayRegions(hostId) ?? []
    const named = [
      ...new Set([
        ...relay.urls,
        ...(activeGroups === undefined || activeGroups.includes('community') ? [client.main] : []),
      ]),
    ].filter((url) => trustedRelay(url, client.main))
    const allowed = client.regions ? client.regions.allowed(named) : named
    const active = ranked.length === 0 ? (client.regions?.activeRegions?.() ?? []) : []
    if (hostRoute === 'prefer:official') {
      const official =
        ranked.find((r) => this.cloudRelayGroup(r.url, hostId) === 'official') ??
        active.find((r) => this.cloudRelayGroup(r.url, hostId) === 'official')
      return (
        official?.url ?? allowed.find((u) => this.cloudRelayGroup(u, hostId) === 'official') ?? null
      )
    }
    if (hostRoute === 'prefer:community') {
      const community =
        ranked.find((r) => this.cloudRelayGroup(r.url, hostId) !== 'official') ??
        active.find((r) => this.cloudRelayGroup(r.url, hostId) === 'community')
      return (
        community?.url ??
        allowed.find((u) => this.cloudRelayGroup(u, hostId) !== 'official') ??
        null
      )
    }
    if (pref.kind === 'official') {
      const targetUrl = this.officialUrlForId(pref.id, ranked, client.main)
      if (
        targetUrl &&
        (ranked.some((region) => region.url === targetUrl) || allowed.includes(targetUrl))
      ) {
        return targetUrl
      }
      if (useGlobalPref) return null
    }
    if (hostRoute === 'official') {
      return ranked[0]?.url ?? allowed[0] ?? null
    }
    return null
  }

  /**
   * Orders relay candidates by effective routing policy (`'priority'` slot tiers or `'auto'`
   * composite stability score) while honoring draining/cooldown penalties and manual preferences.
   */
  private orderRelayEntries<
    T extends { url: string; rtt: number | null; penaltyMs: number; own: boolean },
  >(
    officialEntries: readonly T[],
    ownEntries: readonly T[],
    relay: HostRelay,
    hostId: string | undefined,
    last: string | null,
    ranked: readonly RankedRegion[],
    times?: PathTimes,
  ): { entry: T; tier: number; coolingDown: boolean; picked?: boolean }[] {
    const client = this.options.relay!
    const enrich = (entry: T, order: number) => {
      const key = pathKey({ relay: entry.url })
      const drained = !entry.own && client.regions?.isDrained?.(entry.url) === true
      const failures = times ? times.recentFailureCount(key) : 0
      const coolingDown =
        (times ? times.isCoolingDown(key) : false) ||
        (!entry.own && client.regions?.isCoolingDown?.(entry.url) === true)
      const healthTier = drained ? 2 : coolingDown ? 1 : 0
      const failPen = failurePenalty(failures)
      const handicap = !entry.own && this.isOrdinarySponsor(entry.url) ? SPONSOR_HANDICAP_MS : 0
      const score =
        entry.rtt !== null ? effectiveRtt(entry.rtt + handicap) + entry.penaltyMs + failPen : null
      return {
        entry,
        order,
        healthTier,
        coolingDown: coolingDown || drained,
        score,
        unknownPenalty: entry.penaltyMs + failPen,
      }
    }
    const compareHealthScore = (
      a: ReturnType<typeof enrich>,
      b: ReturnType<typeof enrich>,
    ): number => {
      if (a.healthTier !== b.healthTier) return a.healthTier - b.healthTier
      if (a.score !== null && b.score !== null && a.score !== b.score) return a.score - b.score
      if (a.score === null && b.score !== null) return 1
      if (a.score !== null && b.score === null) return -1
      if (a.unknownPenalty !== b.unknownPenalty) return a.unknownPenalty - b.unknownPenalty
      if (last && a.healthTier === 0 && a.score === null && b.score === null) {
        if (a.entry.url === last && b.entry.url !== last) return -1
        if (b.entry.url === last && a.entry.url !== last) return 1
      }
      return a.order - b.order
    }

    const effective = this.resolveEffectivePolicy(relay, hostId)
    const hostRoute = this.hostRelayRoutePreference(hostId)
    const pref = this.relayPreference

    // Priority mode (from host policy or explicit per-host override): assign slot tiers strictly.
    if (effective.mode === 'priority') {
      const all = [
        ...officialEntries.map((entry, idx) => ({
          ...enrich(entry, idx),
          slotTier: this.slotTierIndex(entry.url, false, hostId, effective.order),
          isMain: this.isMainOfficialRelay(entry.url),
        })),
        ...ownEntries.map((entry, idx) => ({
          ...enrich(entry, officialEntries.length + idx),
          slotTier: this.slotTierIndex(entry.url, true, hostId, effective.order),
          isMain: false,
        })),
      ]
      // The cloud node picked on this computer goes first within its tier.
      const preferredOfficialUrl =
        pref.kind === 'official' ? this.officialUrlForId(pref.id, ranked, client.main) : null
      all.sort((a, b) => {
        // Healthy tiers always come before cooling-down/drained endpoints so failover is 0ms.
        if (a.healthTier !== b.healthTier) return a.healthTier - b.healthTier
        if (a.slotTier !== b.slotTier) return a.slotTier - b.slotTier
        if (preferredOfficialUrl && !a.entry.own && !b.entry.own) {
          if (a.entry.url === preferredOfficialUrl && b.entry.url !== preferredOfficialUrl)
            return -1
          if (b.entry.url === preferredOfficialUrl && a.entry.url !== preferredOfficialUrl) return 1
        }
        // Within the community tier, try regional community nodes before fallback main.
        if (!a.entry.own && !b.entry.own && a.isMain !== b.isMain) {
          return a.isMain ? 1 : -1
        }
        return compareHealthScore(a, b)
      })
      return all.map((item) => ({
        entry: item.entry,
        tier: item.slotTier,
        coolingDown: item.coolingDown,
        picked: !item.entry.own && item.entry.url === preferredOfficialUrl,
      }))
    }

    // Auto mode: composite RTT + stability score across all cloud and own relays,
    // still honoring explicit global `relayPreference` when healthy.
    const sortedOfficial = officialEntries
      .map((entry, order) => enrich(entry, order))
      .sort(compareHealthScore)
    if (pref.kind === 'official') {
      const targetUrl = this.officialUrlForId(pref.id, ranked, client.main)
      if (targetUrl) {
        const index = sortedOfficial.findIndex(
          (item) => item.entry.url === targetUrl && item.healthTier === 0,
        )
        if (index > 0) {
          const chosen = sortedOfficial[index]!
          sortedOfficial.splice(index, 1)
          sortedOfficial.unshift(chosen)
        }
      }
    }
    const sortedOwns = ownEntries
      .map((entry, idx) => enrich(entry, officialEntries.length + idx))
      .sort(compareHealthScore)
    if ((hostRoute === 'follow' || hostRoute === 'auto') && pref.kind === 'official') {
      return [...sortedOfficial, ...sortedOwns].map((item, idx) => ({
        entry: item.entry,
        tier: idx,
        coolingDown: item.coolingDown,
      }))
    }
    if (pref.kind === 'own') {
      const matchIndex = sortedOwns.findIndex((item) => item.entry.url === pref.origin)
      if (matchIndex >= 0) {
        const chosen = sortedOwns[matchIndex]!
        const otherOwns = sortedOwns.filter((_, i) => i !== matchIndex)
        const others = [...sortedOfficial, ...otherOwns].sort(compareHealthScore)
        if (chosen.healthTier === 0) {
          return [chosen, ...others].map((item, idx) => ({
            entry: item.entry,
            tier: idx,
            coolingDown: item.coolingDown,
          }))
        }
        const healthyOthers = others.filter((item) => item.healthTier === 0)
        const restOthers = others.filter((item) => item.healthTier > 0)
        return [...healthyOthers, chosen, ...restOthers].map((item, idx) => ({
          entry: item.entry,
          tier: idx,
          coolingDown: item.coolingDown,
        }))
      }
    }
    const combined = [...sortedOfficial, ...sortedOwns].sort(compareHealthScore)
    return combined.map((item, idx) => ({
      entry: item.entry,
      tier: idx,
      coolingDown: item.coolingDown,
    }))
  }

  /**
   * Verified active cloud regions for cold-start connections when in-memory `DeviceRegions.ranked`
   * is empty: up to `MAX_REGIONS` permitted `'official'` nodes (since official relays have no
   * `main` fallback) plus up to `PAIRING_FAST_REGIONS` fastest permitted `'community'` nodes.
   */
  private coldStartActiveRegions(
    hostId: string | undefined,
    groupPermitted: (url: string) => boolean,
  ): RankedRegion[] {
    const active = (this.options.relay?.regions?.activeRegions?.() ?? []).filter((region) =>
      groupPermitted(region.url),
    )
    const picked: RankedRegion[] = []
    const seen = new Set<string>()
    let officialCount = 0
    let communityCount = 0
    for (const region of active) {
      if (seen.has(region.url)) continue
      const group = this.cloudRelayGroup(region.url, hostId)
      if (group === 'official') {
        if (officialCount >= MAX_REGIONS) continue
        officialCount++
      } else if (group === 'community') {
        if (communityCount >= PAIRING_FAST_REGIONS) continue
        communityCount++
      } else {
        continue
      }
      seen.add(region.url)
      picked.push(region)
    }
    return picked
  }

  /**
   * How to reach a host through its relays (official, community, and/or multiple self-hosted):
   * honors host policy + per-host `relayRoute` + global `relayPreference`, dials tier-by-tier in
   * `'priority'` mode or composite score in `'auto'` mode, enforces zero token leakage for own
   * relays (`own: true, token: null`), and returns `signed_out` when only cloud relays exist
   * while signed out.
   */
  relayRoute(
    relay: HostRelay | undefined,
    last: string | null,
    hostId?: string,
    drained?: RegionDrained,
    options?: {
      includeFastRegions?: boolean
      times?: PathTimes
      onUnreachable?: (url: string) => void
    },
  ): RelayRoute | RelayProblem | null {
    const client = this.options.relay
    if (!relay || !client) return null
    const owns = this.ownRelaysFor(relay, hostId, client.main)
    const token = client.token()
    const live = hostId ? this.ownRelays.get(hostId) : undefined
    const activeGroups = permittedRelayGroups(live?.groups ?? relay.groups)
    const cloudAllowedByGroups = activeGroups === undefined || activeGroups.length > 0
    const hasOfficial =
      cloudAllowedByGroups &&
      (relay.urls.some((url) => trustedRelay(url, client.main)) ||
        (activeGroups !== undefined && activeGroups.length > 0))
    const ranked = token && hasOfficial && hostId ? (this.relayRegions(hostId) ?? []) : []
    const officialEndpoints: {
      url: string
      endpoint: RelayEndpoint
      rtt: number | null
      penaltyMs: number
      own: boolean
    }[] = []
    const groupPermitted = (url: string): boolean => {
      if (!activeGroups) return PRO_RELAY || this.cloudRelayGroup(url, hostId) !== 'official'
      const group = this.cloudRelayGroup(url, hostId)
      if (group === 'official') return activeGroups.includes('official')
      return activeGroups.includes('community')
    }
    if (token && hasOfficial) {
      // The account's token goes ONLY to verified Kettu cloud relays, never to own relays.
      const named = [
        ...new Set([
          ...relay.urls,
          ...(activeGroups === undefined || activeGroups.includes('community')
            ? [client.main]
            : []),
        ]),
      ].filter((url) => trustedRelay(url, client.main))
      const urls = (client.regions ? client.regions.allowed(named) : named).filter(groupPermitted)
      for (const region of ranked) {
        if (!groupPermitted(region.url)) continue
        officialEndpoints.push({
          url: region.url,
          endpoint: region.pin
            ? { url: region.url, pin: region.pin, token, own: false }
            : { url: region.url, token, own: false },
          rtt: region.rtt,
          penaltyMs: region.penaltyMs ?? client.regions?.regionPenalty?.(region.url) ?? 0,
          own: false,
        })
      }
      if (ranked.length === 0) {
        const coldActive = this.coldStartActiveRegions(hostId, groupPermitted)
        const activeByUrl = new Map(coldActive.map((region) => [region.url, region]))
        if (hostId) {
          const healed = this.healedRelays.get(hostId)
          if (healed && healed.length > 0) {
            for (const endpoint of this.discoveryRelayEndpoints(healed, token)) {
              if (!groupPermitted(endpoint.url)) continue
              if (officialEndpoints.some((entry) => entry.url === endpoint.url)) continue
              const matched = activeByUrl.get(endpoint.url)
              officialEndpoints.push({
                url: endpoint.url,
                endpoint: { ...endpoint, own: false },
                rtt: matched?.rtt ?? null,
                penaltyMs: matched?.penaltyMs ?? client.regions?.regionPenalty?.(endpoint.url) ?? 0,
                own: false,
              })
            }
          }
        }
        for (const region of coldActive) {
          if (officialEndpoints.some((entry) => entry.url === region.url)) continue
          officialEndpoints.push({
            url: region.url,
            endpoint: region.pin
              ? { url: region.url, pin: region.pin, token, own: false }
              : { url: region.url, token, own: false },
            rtt: region.rtt,
            penaltyMs: region.penaltyMs ?? client.regions?.regionPenalty?.(region.url) ?? 0,
            own: false,
          })
        }
      }
      for (const url of urls) {
        if (officialEndpoints.some((entry) => entry.url === url)) continue
        officialEndpoints.push({
          url,
          endpoint: { url, token, own: false },
          rtt: null,
          penaltyMs: client.regions?.regionPenalty?.(url) ?? 0,
          own: false,
        })
      }
    }
    // Own relays NEVER receive Kettu account or relay tokens (`own: true, token: null`).
    const ownEntries = owns.map((own) => ({
      url: own.url,
      endpoint: {
        url: own.url,
        ...(own.pin ? { pin: own.pin } : {}),
        token: null,
        own: true,
      } satisfies RelayEndpoint,
      rtt: this.ownRelayTotalRtt(hostId, own.url),
      penaltyMs: 0,
      own: true,
    }))
    if (ownEntries.length === 0 && officialEndpoints.length === 0) {
      return !token && hasOfficial ? 'signed_out' : null
    }
    const effective = this.resolveEffectivePolicy(relay, hostId)
    const ordered = this.orderRelayEntries(
      officialEndpoints,
      ownEntries,
      relay,
      hostId,
      last,
      ranked,
      options?.times,
    )
    return this.relayVia(
      relay.id,
      token,
      ordered.map(({ entry, tier, coolingDown, picked }) => ({
        ...entry.endpoint,
        tier,
        ...(coolingDown ? { coolingDown: true } : {}),
        ...(picked ? { picked: true } : {}),
      })),
      drained,
      options?.onUnreachable,
      {
        mode: effective.mode,
        ...(options?.times
          ? {
              isCoolingDown: (url: string) => options.times!.isCoolingDown(pathKey({ relay: url })),
            }
          : {}),
      },
    )
  }

  /**
   * A route through each of a host's ranked cloud regions plus all enabled self-hosted relays,
   * ordered by effective policy, failure cooldown, and composite stability score, for background
   * path comparison and anti-flap failback.
   */
  regionRoutes(
    relay: HostRelay | undefined,
    hostId: string,
    drained?: RegionDrained,
    times?: PathTimes,
  ): { url: string; rtt: number | null; penaltyMs: number; own: boolean; route: RelayRoute }[] {
    const client = this.options.relay
    if (!relay || !client) return []
    const token = client.token()
    const live = this.ownRelays.get(hostId)
    const activeGroups = permittedRelayGroups(live?.groups ?? relay.groups)
    const cloudAllowedByGroups = activeGroups === undefined || activeGroups.length > 0
    const hasOfficial =
      cloudAllowedByGroups &&
      (relay.urls.some((url) => trustedRelay(url, client.main)) ||
        (activeGroups !== undefined && activeGroups.length > 0))
    const groupPermitted = (url: string): boolean => {
      if (!activeGroups) return PRO_RELAY || this.cloudRelayGroup(url, hostId) !== 'official'
      const group = this.cloudRelayGroup(url, hostId)
      if (group === 'official') return activeGroups.includes('official')
      return activeGroups.includes('community')
    }
    const ranked = token && hasOfficial ? (this.relayRegions(hostId) ?? []) : []
    const officialEntries: {
      url: string
      rtt: number | null
      penaltyMs: number
      own: boolean
      route: RelayRoute
    }[] = ranked
      .filter((region) => groupPermitted(region.url))
      .map((region) => ({
        url: region.url,
        rtt: region.rtt,
        penaltyMs: region.penaltyMs ?? client.regions?.regionPenalty?.(region.url) ?? 0,
        own: false,
        route: this.relayVia(
          relay.id,
          token,
          [
            region.pin
              ? { url: region.url, pin: region.pin, token, own: false }
              : { url: region.url, token, own: false },
          ],
          drained,
        ),
      }))
    if (token && hasOfficial) {
      if (ranked.length === 0) {
        const coldActive = this.coldStartActiveRegions(hostId, groupPermitted)
        const activeByUrl = new Map(coldActive.map((region) => [region.url, region]))
        const healed = this.healedRelays.get(hostId)
        if (healed && healed.length > 0) {
          for (const endpoint of this.discoveryRelayEndpoints(healed, token)) {
            if (!groupPermitted(endpoint.url)) continue
            if (officialEntries.some((entry) => entry.url === endpoint.url)) continue
            const matched = activeByUrl.get(endpoint.url)
            officialEntries.push({
              url: endpoint.url,
              rtt: matched?.rtt ?? null,
              penaltyMs: matched?.penaltyMs ?? client.regions?.regionPenalty?.(endpoint.url) ?? 0,
              own: false,
              route: this.relayVia(relay.id, token, [{ ...endpoint, own: false }], drained),
            })
          }
        }
        for (const region of coldActive) {
          if (officialEntries.some((entry) => entry.url === region.url)) continue
          officialEntries.push({
            url: region.url,
            rtt: region.rtt,
            penaltyMs: region.penaltyMs ?? client.regions?.regionPenalty?.(region.url) ?? 0,
            own: false,
            route: this.relayVia(
              relay.id,
              token,
              [
                region.pin
                  ? { url: region.url, pin: region.pin, token, own: false }
                  : { url: region.url, token, own: false },
              ],
              drained,
            ),
          })
        }
      }
      const named = [
        ...new Set([
          ...relay.urls,
          ...(activeGroups === undefined || activeGroups.includes('community')
            ? [client.main]
            : []),
        ]),
      ].filter((url) => trustedRelay(url, client.main))
      const allowed = (client.regions ? client.regions.allowed(named) : named).filter(
        groupPermitted,
      )
      for (const url of allowed) {
        if (officialEntries.some((entry) => entry.url === url)) continue
        officialEntries.push({
          url,
          rtt: null,
          penaltyMs: client.regions?.regionPenalty?.(url) ?? 0,
          own: false,
          route: this.relayVia(relay.id, token, [{ url, token, own: false }], drained),
        })
      }
    }
    const owns = this.ownRelaysFor(relay, hostId, client.main)
    const ownEntries = owns
      .filter((own) => !officialEntries.some((entry) => entry.url === own.url))
      .map((own) => ({
        url: own.url,
        rtt: this.ownRelayTotalRtt(hostId, own.url),
        penaltyMs: 0,
        own: true,
        route: this.relayVia(
          relay.id,
          null,
          [{ url: own.url, ...(own.pin ? { pin: own.pin } : {}), token: null, own: true }],
          drained,
        ),
      }))

    return this.orderRelayEntries(
      officialEntries,
      ownEntries,
      relay,
      hostId,
      null,
      ranked,
      times,
    ).map(({ entry: { url, rtt, penaltyMs, own, route } }) => ({
      url,
      rtt,
      penaltyMs,
      own,
      route,
    }))
  }

  /** Client-side relay selection snapshot for Settings › Hosts. */
  relayNodes(): ClientRelayNodes {
    const activeUrls = new Set<string>()
    for (const link of this.links.values()) {
      if (link.connection.state === 'online' && 'relay' in link.connection) {
        activeUrls.add(link.connection.relay)
      }
    }
    const client = this.options.relay
    const listed = client?.regions?.officialNodes?.(activeUrls) ?? []
    const official: ClientRelayOfficialNode[] = listed.map((node) => ({
      ...node,
      inUse: activeUrls.has(node.url),
    }))
    if (official.length === 0 && client && client.token() !== null) {
      official.push({
        id: 'main',
        url: client.main,
        rtt: null,
        inUse: activeUrls.has(client.main),
      })
    }
    for (const link of this.links.values()) {
      if (
        link.connection.state !== 'online' ||
        !('relay' in link.connection) ||
        link.connection.own
      ) {
        continue
      }
      const url = link.connection.relay
      if (official.some((node) => node.url === url)) continue
      const id = client?.regions?.regionId?.(url) ?? (url === client?.main ? 'main' : null)
      if (!id) continue
      const directGroup = client?.regions?.regionGroup?.(url)
      const explicitGroup =
        (directGroup === 'official' || directGroup === 'community' ? directGroup : undefined) ??
        this.relayRegions(link.id)?.find((r) => r.url === url)?.group ??
        client?.regions?.activeRegions?.().find((r) => r.url === url)?.group
      official.push({
        id,
        url,
        ...(link.connection.region !== undefined ? { name: link.connection.region } : {}),
        ...(link.connection.regionNames ? { names: link.connection.regionNames } : {}),
        ...(explicitGroup ? { group: explicitGroup } : {}),
        ...(client?.regions?.isSponsor?.(url) ? { operator: 'sponsor' as const } : {}),
        rtt: client?.regions?.regionRtt?.(url) ?? null,
        inUse: true,
      })
    }
    const own: ClientRelayOwnNode[] = this.knownOwnRelays().map((relay) => ({
      ...(relay.id !== 'own' ? { id: relay.id } : {}),
      ...(relay.name ? { name: relay.name } : {}),
      origin: relay.url,
      rtt: client?.regions?.ownRtt?.(relay.url) ?? null,
      inUse: activeUrls.has(relay.url),
    }))
    return {
      preference: serializeRelayPreference(this.relayPreference),
      official: sortOfficialRelayNodes(official),
      own,
    }
  }

  /** Re-probes all official regions and known hosts' own relays, then notifies listeners. */
  async measureRelays(): Promise<void> {
    const ownRelays = this.knownOwnRelays()
    if (this.options.relay?.regions?.measureClientRelays) {
      await this.options.relay.regions.measureClientRelays(ownRelays)
    } else if (ownRelays.length > 0) {
      await this.options.relay?.regions?.measureOwnRelays?.(ownRelays, true)
    }
    this.options.changed()
  }

  /** Re-emits the host and relay-node snapshot after shared official relay RTTs update. */
  relayNodesChanged(): void {
    this.options.changed()
  }

  /**
   * A host's relay regions in the order to try them, each with the whole path's round trip when
   * known; null before the host said which it is signed in to, or where the relays take the
   * access token and so only those of `GET /v1` are used.
   */
  relayRegions(hostId: string): RankedRegion[] | null {
    return this.options.relay?.regions?.ranked(hostId) ?? null
  }

  /** Re-evaluates relay metadata on every online host link; returns true if any changed. */
  refreshOnlineRelayMetadata(): boolean {
    let changed = false
    for (const link of this.links.values()) {
      if (link.refreshConnectionMetadata()) changed = true
    }
    return changed
  }

  /**
   * This computer's signed region list or RTTs changed: refreshes online relay metadata, pushes
   * updated preferences when `prefer` is set, and asks relay sessions to compare paths.
   */
  regionsChanged(prefer: boolean): void {
    for (const link of this.links.values()) {
      if (prefer) link.sendPreference()
      link.regionsChanged(false)
      this.options.regionsChanged?.(link.id)
    }
    this.options.changed()
  }

  /**
   * Joins the host with relay id `id` through the first of `relays` that can. A region that
   * drains is left by closing the connection, unless `drained` decides when.
   */
  relayVia(
    id: string,
    token: string | null,
    relays: RelayEndpoint[],
    drained: RegionDrained = (_url, leave) => leave(),
    onUnreachable?: (url: string) => void,
    dialOptions?: { mode?: RelayRoutingMode; isCoolingDown?: (url: string) => boolean },
  ): RelayRoute {
    const client = this.options.relay!
    const regions = client.regions
    const isOwnEndpoint = (endpoint: RelayEndpoint): boolean =>
      endpoint.own === true || (endpoint.token !== undefined ? endpoint.token : token) === null
    const isOwnUrl = (url: string): boolean => {
      const matched = relays.find((endpoint) => endpoint.url === url)
      return matched ? isOwnEndpoint(matched) : this.ownRelayUrl(url)
    }
    // Enforce zero token leakage: sanitize every endpoint before dialing.
    const safeRelays = (): RelayEndpoint[] =>
      relays.flatMap((endpoint): RelayEndpoint[] => {
        if (isOwnEndpoint(endpoint) || !this.isOfficialRelayUrl(endpoint.url)) {
          return [{ ...endpoint, own: true, token: null }]
        }
        if (regions?.barred?.(endpoint.url)) return []
        if (!client.tokenFor) return [{ ...endpoint, own: false }]
        const given = client.tokenFor(endpoint.url)
        // A node without a token of its own is not asked; the main relay's is not for it.
        if (given === null) {
          client.nodeRefused?.(endpoint.url)
          return []
        }
        const node = !this.isMainOfficialRelay(endpoint.url)
        const sponsor = this.isOrdinarySponsor(endpoint.url)
        return [
          {
            ...endpoint,
            own: false,
            token: given,
            ...(node ? { node } : {}),
            ...(sponsor ? { sponsor } : {}),
          },
        ]
      })
    return async (signal) => {
      let joined: { close(): void } | null = null
      let unauthorized = false
      const dial = () =>
        dialRelay({
          relays: safeRelays(),
          id,
          token,
          openSocket: client.openSocket,
          timeoutMs: this.timeoutMs,
          ...(dialOptions?.mode ? { mode: dialOptions.mode } : {}),
          ...(dialOptions?.isCoolingDown ? { isCoolingDown: dialOptions.isCoolingDown } : {}),
          signal,
          attempted: (url, outcome) => {
            if (outcome === 'unreachable') onUnreachable?.(url)
            if (!isOwnUrl(url)) regions?.dialed(url, outcome)
          },
          refused: (url) => {
            if (isOwnUrl(url)) return
            if (client.tokenFor && !this.isMainOfficialRelay(url)) client.nodeRefused?.(url)
            else unauthorized = true
          },
          drained: (url) => {
            if (!isOwnUrl(url)) regions?.drained(url)
            drained(url, () => joined?.close())
          },
        })
      let result = await dial()
      // Use official nodes only was turned on meanwhile: the others are tried instead.
      while (
        result.kind === 'joined' &&
        !isOwnUrl(result.relay) &&
        regions?.barred?.(result.relay)
      ) {
        result.socket.close(1000)
        result = await dial()
      }
      switch (result.kind) {
        case 'joined': {
          const transport = await webSocketTransport(result.socket, true)
          joined = transport
          const own = isOwnUrl(result.relay)
          if (!own) {
            this.cloudPaths.set(transport, result.relay)
            transport.onClose(() => this.cloudPaths.delete(transport))
          }
          return { transport, relay: result.relay, own }
        }
        case 'offline':
          throw new RelayMissed('host_offline')
        case 'forbidden':
          throw new RelayMissed('wrong_account')
        case 'aborted':
          throw new Error('Dialing is over')
        default:
          if (unauthorized && token !== null) client.unauthorized?.(token)
          throw new RelayMissed('unreachable')
      }
    }
  }

  /** Whether a host's relay uses ONLY the owner's own relay(s) rather than cloud relays. */
  isOwnRelay(relay: HostRelay): boolean {
    const main = this.options.relay?.main
    return main !== undefined && isOwnRelay(relay, main)
  }

  /**
   * Whether a relay origin belongs to a host's own self-hosted relay: false for any domain under
   * the Kettu relay or any verified cloud region, and true only when explicitly declared as `own`
   * / `owns` by a paired host (via stored `host.relay` or live `relay.own`).
   */
  ownRelayUrl(url: string): boolean {
    const relay = this.options.relay
    if (!relay || this.isOfficialRelayUrl(url)) return false
    for (const state of this.ownRelays.values()) {
      if (state.owns.some((entry) => entry.url === url)) return true
    }
    for (const host of this.options.hosts.list()) {
      if (host.relay && hostOwnRelays(host.relay, relay.main).some((entry) => entry.url === url)) {
        return true
      }
    }
    return false
  }

  /** Whether `url` is a sponsor node that counts as slower: any but one that is premium to Pro. */
  isOrdinarySponsor(url: string): boolean {
    const regions = this.options.relay?.regions
    return regions?.isSponsor?.(url) === true && regions.proPool?.(url) !== 'premium'
  }

  private isOfficialRelayUrl(url: string): boolean {
    const relay = this.options.relay
    if (!relay) return false
    if (trustedRelay(url, relay.main)) return true
    const regions = relay.regions
    if (!regions) return false
    if (regions.isOfficialUrl?.(url)) return true
    if (regions.regionName?.(url) || regions.regionId?.(url)) return true
    if (regions.activeRegions?.().some((region) => region.url === url)) return true
    for (const host of this.options.hosts.list()) {
      if (regions.ranked(host.id)?.some((region) => region.url === url)) return true
      if (regions.rankedForData?.(host.id)?.regions.some((region) => region.url === url)) {
        return true
      }
    }
    return false
  }

  private readNetworkPrint(): string {
    try {
      return networkPrint((this.options.networkInterfaces ?? networkInterfaces)())
    } catch {
      return ''
    }
  }

  /** Starts a connection to each known host, and watches the network for a change. */
  start(): void {
    for (const host of this.options.hosts.list()) {
      const link = this.linkFor(host.id)
      if (!this.options.disconnected?.includes(host.id) || !link.disconnect()) link.start()
    }
    const ownRelays = this.knownOwnRelays()
    if (ownRelays.length > 0) {
      void this.options.relay?.regions?.measureOwnRelays?.(ownRelays)
    }
    const every =
      this.options.networkCheckMs === undefined ? NETWORK_CHECK_MS : this.options.networkCheckMs
    if (every === null || this.networkTimer) return
    this.network = this.readNetworkPrint()
    this.networkTimer = setInterval(() => {
      const network = this.readNetworkPrint()
      if (network === this.network) return
      this.network = network
      this.options.log('info', 'The network changed; comparing the paths to hosts again')
      for (const link of this.links.values()) link.wake(true)
    }, every)
    this.networkTimer.unref?.()
  }

  list(): HostStatus[] {
    return this.options.hosts.list().map((host) => this.status(host))
  }

  /** The Kettu account this computer is signed in to now, null for none. */
  account(): string | null {
    return this.options.account?.() ?? null
  }

  /** This computer signed in to another account, or out: each host is kept or folded for it. */
  accountChanged(): void {
    if (this.stopped) return
    const currentAccount = this.account()
    for (const host of this.options.hosts.list()) {
      if (foldedHost(host, currentAccount)) this.dataLanes.closeHost(host.id)
    }
    for (const link of this.links.values()) link.accountChanged()
  }

  /** 判断当前 welcome 是否属于一台需要代签发挂载账号的未登录 daemon（豁免纯自建中继）。 */
  needsDaemonAttach(welcome: Welcome, offeredAtHello = false): boolean {
    return (
      this.options.client.kind === 'desktop' &&
      this.options.daemonAccount !== undefined &&
      (offeredAtHello || this.account() !== null) &&
      welcome.account === undefined &&
      welcome.daemon !== undefined &&
      !welcome.daemon.ownRelayOnly &&
      welcome.features.includes(ACCOUNT_ATTACH_FEATURE)
    )
  }

  async attachDaemon(
    session: HostSession,
    welcome: Welcome,
    hostId: string | null,
    publicKey: string,
    pairId: number | undefined,
    active: () => boolean,
    attach: (params: unknown) => Promise<{ result: unknown } | { error: string }>,
  ): Promise<DaemonAttachOutcome> {
    const bridge = this.options.daemonAccount
    const epoch = bridge?.epoch()
    const account = this.account()
    const key = publicKeyBytes(publicKey)
    if (!bridge || epoch == null || !account || !hostId || !key || !welcome.daemon)
      return { kind: 'stale' }
    session.daemonEpoch ??= epoch
    const original = this.options.hosts.get(hostId)
    const current = (): boolean => {
      const known = this.options.hosts.get(hostId)
      return (
        !this.stopped &&
        active() &&
        session.canAttach(welcome) &&
        this.needsDaemonAttach(welcome) &&
        account === this.account() &&
        epoch === bridge.epoch() &&
        session.daemonEpoch === epoch &&
        known?.addedAt === original?.addedAt &&
        known?.removed === original?.removed &&
        (!known || (known.publicKey === publicKey && !foldedHost(known, account)))
      )
    }
    let sent = false
    try {
      if (!current() || (await deviceId(key)) !== hostId) return { kind: 'stale' }
      const localDeviceId = await deviceId(this.options.key.publicKey)
      if (localDeviceId !== welcome.device.id || !current()) return { kind: 'stale' }
      const grant = await bridge.grant(
        {
          hostId,
          publicKey,
          pairId,
          epoch,
          clientInfo: welcome.daemon.clientInfo,
        },
        current,
      )
      if (grant?.ok === false && grant.reason === 'unconfirmed') return { kind: 'unconfirmed' }
      if (!current()) return { kind: 'stale' }
      if (grant?.ok === false) {
        if (grant.reason === 'device_limit') {
          const detail =
            grant.devices !== undefined && grant.maxDevices !== undefined
              ? String(grant.devices) + '/' + String(grant.maxDevices)
              : undefined
          return { kind: 'device_limit', detail }
        }
        if (grant.reason === 'conflict' || grant.reason === 'request_revoked')
          return { kind: grant.reason }
        return { kind: 'failed' }
      }
      if (grant?.ok !== true || !isClientId(grant.familyId)) return { kind: 'failed' }
      const { id, email, name, avatarUrl } = grant.account ?? {}
      if (
        id !== account ||
        !isAccountId(id) ||
        typeof email !== 'string' ||
        !email.trim() ||
        email.length > 320 ||
        (name !== null && (typeof name !== 'string' || name.length > 100)) ||
        (avatarUrl !== null && (typeof avatarUrl !== 'string' || avatarUrl.length > 2048)) ||
        typeof grant.subscription !== 'string' ||
        !grant.subscription.trim() ||
        grant.subscription.length > 64 ||
        typeof grant.refreshToken !== 'string' ||
        !/^ycr_[A-Za-z0-9_-]{43}$/.test(grant.refreshToken)
      )
        return { kind: 'failed' }
      sent = true
      const answer = await attach({
        account: { id, email, name, avatarUrl },
        subscription: grant.subscription,
        refreshToken: grant.refreshToken,
      })
      if (!current() || 'error' in answer) return { kind: 'unconfirmed' }
      const result = parseAccountAttachResult(answer.result)
      if (result?.status === 'other_account' && result.accountId && result.accountId !== account) {
        return { kind: 'other_account', accountId: result.accountId }
      }
      if (!result || result.accountId !== account) return { kind: 'unconfirmed' }
      if (result.status === 'already_signed_in') {
        return { kind: 'already_signed_in', account, clientId: result.clientId ?? undefined }
      }
      if (
        result.status !== 'attached' ||
        (result.clientId !== null && result.clientId !== grant.familyId)
      ) {
        return { kind: 'unconfirmed' }
      }
      bridge.check()
      return { kind: 'attached', account, clientId: grant.familyId }
    } catch {
      return { kind: sent ? 'unconfirmed' : 'failed' }
    }
  }

  /** Current outbound patch pace (ms) requested from connected remote hosts. */
  pace(): number {
    return this.paceMs
  }

  /** Sets how often connected remote hosts may batch patches (0 for immediate streaming). */
  setPace(ms: number): void {
    if (!Number.isFinite(ms)) return
    const next = Math.min(MAX_PACE_MS, Math.max(0, Math.round(ms)))
    if (next === this.paceMs) return
    this.paceMs = next
    if (this.stopped) return
    for (const link of this.links.values()) link.syncPace()
  }

  hello(model?: string): Hello {
    const hello: Hello = {
      type: 'hello',
      protocol: { min: MIN_PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      client: this.options.client,
      // Main runs the browser calls of the turns this computer sends; pages expand digested tools on demand.
      features: [
        ...(this.options.rdRelay ? [RD_RELAY_FEATURE] : []),
        ...(this.options.twoWay && canPairTwoWay(this.options.client) ? [TWO_WAY_FEATURE] : []),
        ...(this.options.browser !== false ? [BROWSER_FEATURE] : []),
        IMAGE_REFS_FEATURE,
        COMMAND_REFS_FEATURE,
        TOOL_DIGESTS_FEATURE,
        TOOL_OUTPUT_APPEND_FEATURE,
        STRUCTURED_DIFF_FEATURE,
        RESPONSE_STREAM_FEATURE,
        PLUGIN_PAGES_FEATURE,
        PLUGIN_FRAMES_FEATURE,
        PLUGIN_AGENTS_FEATURE,
        ...(this.options.relay?.regions ? [REGIONS_CHANNEL_FEATURE] : []),
        ...(SPONSOR_NODES && this.options.relay?.regions?.hostSponsors
          ? [SPONSORS_CHANNEL_FEATURE]
          : []),
      ],
    }
    const account = this.account()
    if (account !== null) hello.account = account
    if (model === undefined) return hello
    const name = normalizeDeviceName(this.options.name()) ?? PRODUCT_NAME
    return { ...hello, device: { name, model: isDeviceModel(model) ? model : '' } }
  }

  /**
   * Pairs with the host a link names; its progress goes to `options.pairing` under `pairId`.
   * With `expectedHostId`, update only the route for that host without requesting a login.
   */
  pair(pairId: number, payload: PairingPayload, model: string, expectedHostId?: string): void {
    if (this.stopped || this.pairings.has(pairId)) return
    const pairing = new Pairing(this, pairId, expectedHostId)
    this.pairings.set(pairId, pairing)
    void pairing.run(payload, model)
  }

  /**
   * Adds the machine at an SSH address; its progress goes to `options.pairing` under `pairId`.
   * Several run at once, each under its own id.
   */
  addSsh(pairId: number, address: SshAddress, model: string): void {
    if (this.stopped || this.pairings.has(pairId)) return
    const adding = new SshAdding(this, pairId)
    this.pairings.set(pairId, adding)
    void adding.run(address, model)
  }

  /** Adds or links a local WSL 2 distribution on Windows; progress goes to `options.pairing`. */
  addWsl(pairId: number, distro: string, startup: WslStartupMode, model: string): void {
    if (this.stopped || this.pairings.has(pairId)) return
    const adding = new WslAdding(this, pairId)
    this.pairings.set(pairId, adding)
    void adding.run(distro, startup, model)
  }

  closePairing(pairId: number): void {
    this.pairings.get(pairId)?.close()
  }

  /**
   * 汇总所有可用中继（官方中继 + 本机配置的自建中继）上的可配对在线电脑，按 `relayId` 去重合并，
   * 排除本机自身公钥与已配对电脑；官方令牌与自建中继访问密钥严格隔离，互不混发。
   */
  async accountHosts(ownKey: string | null): Promise<AccountHosts> {
    const client = this.options.relay
    const fetchJson = client?.fetchJson
    if (!client || !fetchJson) return { state: 'unavailable' }
    const configuredOwns: { url: string; pin: string | null; key: string }[] = []
    const addConfiguredOwn = (
      entry: { url: string; pin: string | null; key: string } | null | undefined,
    ): void => {
      if (!entry || configuredOwns.some((existing) => existing.url === entry.url)) return
      configuredOwns.push(entry)
    }
    if (client.ownRelays) {
      for (const entry of client.ownRelays()) addConfiguredOwn(entry)
    } else {
      addConfiguredOwn(client.ownRelay?.())
    }
    const hasOwn = configuredOwns.length > 0
    const initialToken = client.token()
    if (!initialToken && !hasOwn) return { state: 'signed_out' }

    const officialTargets: DiscoveredRelay[] = []
    let officialToken: string | null = null
    if (initialToken) {
      let regions: Parameters<typeof relayList>[1] = []
      let mainSupportsHosts = true
      try {
        const { status, body } = await fetchJson(`${client.main}${relayInfoPath()}`)
        const info = status === 200 ? parseRelayInfo(body) : null
        if (info && !info.features.includes(HOSTS_FEATURE)) mainSupportsHosts = false
        else if (info) regions = info.regions
      } catch {
        // The main relay alone is asked.
      }
      // Read the latest token so sign-out during info probe never reuses a stale credential.
      officialToken = mainSupportsHosts ? client.token() : null
      if (officialToken) {
        const targetsByUrl = new Map<string, DiscoveredRelay>()
        for (const region of client.regions?.activeRegions?.() ?? []) {
          if (!targetsByUrl.has(region.url)) {
            targetsByUrl.set(region.url, {
              url: region.url,
              ...(region.pin ? { pin: region.pin } : {}),
            })
          }
        }
        const listed = relayList(client.main, regions).map((region) => region.url)
        const allowedDomain = client.regions ? client.regions.allowed(listed) : listed
        for (const url of allowedDomain) {
          if (!targetsByUrl.has(url)) targetsByUrl.set(url, { url })
        }
        officialTargets.push(...targetsByUrl.values())
      }
    }

    // Strict key isolation: cloud targets get ONLY `officialToken`, and each own relay gets ONLY its own `key`.
    const targets: { target: DiscoveredRelay; bearer: string }[] = officialTargets.flatMap(
      (target) => {
        const bearer = client.tokenFor ? client.tokenFor(target.url) : officialToken
        return bearer ? [{ target, bearer }] : []
      },
    )
    for (const own of configuredOwns) {
      targets.push({
        target: { url: own.url, ...(own.pin ? { pin: own.pin } : {}), own: true },
        bearer: own.key,
      })
    }
    if (targets.length === 0) {
      return initialToken ? { state: 'unavailable' } : { state: 'signed_out' }
    }

    const answers = await Promise.all(
      targets.map(async ({ target, bearer }) => {
        try {
          const { status, body } = await fetchJson(
            `${target.url}${hostsPath()}`,
            bearer,
            target.pin,
          )
          if (status === 401)
            return target.own
              ? ('own_unauthorized' as const)
              : client.tokenFor && !this.isMainOfficialRelay(target.url)
                ? null
                : ('unauthorized' as const)
          return status === 200 ? parseRelayHosts(body) : null
        } catch {
          return null
        }
      }),
    )
    if (!answers.some(Array.isArray)) {
      if (officialToken && answers.includes('unauthorized')) {
        client.unauthorized?.(officialToken)
        if (!hasOwn) return { state: 'signed_out' }
      }
      return { state: 'unavailable' }
    }
    const pairedByKey = new Map<string, KnownHost>()
    for (const host of this.options.hosts.list()) {
      if (!host.removed) pairedByKey.set(host.publicKey, host)
    }
    const byId = new Map<string, AccountHost>()
    const seenPairedOfficial = new Map<
      string,
      { host: KnownHost; relayId: string; relays: DiscoveredRelay[] }
    >()
    const seenPairedOwn = new Map<
      string,
      { host: KnownHost; relayId: string; relays: DiscoveredRelay[] }
    >()
    answers.forEach((answer, i) => {
      if (!Array.isArray(answer)) return
      const { target } = targets[i]!
      for (const entry of answer) {
        const publicKey = Buffer.from(decodeRelayBytes(entry.key)!).toString('base64')
        if (publicKey === ownKey) continue
        const existing = pairedByKey.get(publicKey)
        if (existing) {
          if (target.own) {
            const healedOwn = seenPairedOwn.get(existing.id)
            if (healedOwn) {
              if (!healedOwn.relays.some((item) => item.url === target.url)) {
                healedOwn.relays.push(target)
              }
            } else {
              seenPairedOwn.set(existing.id, {
                host: existing,
                relayId: entry.id,
                relays: [target],
              })
            }
          } else {
            const healed = seenPairedOfficial.get(existing.id)
            if (healed) {
              if (!healed.relays.some((item) => item.url === target.url)) healed.relays.push(target)
            } else {
              seenPairedOfficial.set(existing.id, {
                host: existing,
                relayId: entry.id,
                relays: [target],
              })
            }
          }
          continue
        }
        const kept = byId.get(entry.id)
        if (kept) {
          if (kept.publicKey !== publicKey) continue
          if (!kept.relays.some((item) => item.url === target.url)) kept.relays.push(target)
          if (!kept.clientId && entry.clientId) kept.clientId = entry.clientId
          // 若同时经官方中继发现，则保留官方优先语义，清空仅自建中继标记。
          if (!target.own && kept.ownRelay) delete kept.ownRelay
          continue
        }
        byId.set(entry.id, {
          relayId: entry.id,
          publicKey,
          name: entry.name,
          platform: entry.platform as DiscoveredHost['platform'],
          ...(entry.clientId ? { clientId: entry.clientId } : {}),
          ...(target.own ? { ownRelay: target.url } : {}),
          relays: [target],
        })
      }
    })
    this.healOfflineHosts(seenPairedOfficial.values(), client.main)
    this.healOfflineOwnHosts(seenPairedOwn.values(), client.main)
    return { state: 'ok', hosts: [...byId.values()] }
  }

  /**
   * Auto-heals already-paired offline non-SSH hosts spotted on the same account's official relays:
   * refreshes stored official relay id/urls (preserving any own relay), caches verified regional
   * endpoints for fast reconnection, and wakes the link immediately.
   */
  private healOfflineHosts(
    spotted: Iterable<{ host: KnownHost; relayId: string; relays: DiscoveredRelay[] }>,
    main: string,
  ): void {
    let updatedAny = false
    for (const { host: known, relayId, relays } of spotted) {
      if (known.removed || known.ssh || known.wsl) continue
      const link = this.links.get(known.id)
      if (link?.connection.state === 'online') continue
      if (
        link?.connection.state === 'stopped' &&
        (link.connection.reason === 'removed' ||
          link.connection.reason === 'update_client' ||
          link.connection.reason === 'other_account')
      ) {
        continue
      }
      const domainUrls: string[] = []
      for (const entry of relays) {
        if (!entry.pin && trustedRelay(entry.url, main) && !domainUrls.includes(entry.url)) {
          domainUrls.push(entry.url)
        }
      }
      const allowMain =
        known.relay?.groups === undefined || known.relay.groups.includes('community')
      if (allowMain && !domainUrls.includes(main)) domainUrls.push(main)
      const existingOwns = known.relay ? hostOwnRelays(known.relay, main) : []
      const existingOwn = existingOwns[0] ?? null
      const nextRelay: HostRelay = {
        id: relayId,
        urls: domainUrls,
        ...(existingOwn ? { own: existingOwn } : {}),
        ...(existingOwns.length > 1 ? { owns: existingOwns } : {}),
        ...(known.relay?.groups ? { groups: known.relay.groups } : {}),
        ...(known.relay?.policy ? { policy: known.relay.policy } : {}),
      }
      const prev = known.relay
      const relayChanged =
        !prev ||
        prev.id !== nextRelay.id ||
        domainUrls.some((url) => !prev.urls.includes(url)) ||
        prev.urls.some((url) => !trustedRelay(url, main)) ||
        prev.pin !== undefined ||
        prev.own?.url !== nextRelay.own?.url ||
        prev.own?.pin !== nextRelay.own?.pin
      const prevHealed = this.healedRelays.get(known.id)
      const hasNewRegional = relays.some(
        (entry) =>
          entry.pin !== undefined &&
          !prevHealed?.some((kept) => kept.url === entry.url && kept.pin === entry.pin),
      )
      if (relayChanged || hasNewRegional) {
        this.healedRelays.set(known.id, relays)
        if (relayChanged) {
          this.options.hosts.update(known.id, { relay: nextRelay })
          updatedAny = true
        }
        this.options.log(
          'info',
          `Auto-healed relay for offline host ${known.id} from account discovery`,
        )
        if (link) void link.reconnectNow()
      } else if (link?.connection.state === 'offline') {
        link.retry()
      }
    }
    if (updatedAny) this.options.changed()
  }

  /**
   * Auto-heals already-paired offline non-SSH hosts spotted on configured self-hosted relays:
   * merges spotted own endpoints into `known.relay.owns` / `own` while strictly isolating cloud
   * `urls` and self-hosted endpoints so cloud tokens are never sent to self-hosted relays.
   */
  private healOfflineOwnHosts(
    spotted: Iterable<{ host: KnownHost; relayId: string; relays: DiscoveredRelay[] }>,
    main: string,
  ): void {
    let updatedAny = false
    for (const { host: initial, relayId, relays } of spotted) {
      // Re-read fresh record in case `healOfflineHosts` just updated cloud URLs in the same pass.
      const known = this.options.hosts.get(initial.id)
      if (!known || known.removed || known.ssh || known.wsl) continue
      const link = this.links.get(known.id)
      if (link?.connection.state === 'online') continue
      if (
        link?.connection.state === 'stopped' &&
        (link.connection.reason === 'removed' ||
          link.connection.reason === 'update_client' ||
          link.connection.reason === 'other_account')
      ) {
        continue
      }
      const prev = known.relay
      const live = this.ownRelays.get(known.id)
      const existingCloudUrls = (prev?.urls ?? []).filter((url) => trustedRelay(url, main))
      const existingOwns = prev ? hostOwnRelays(prev, main) : []
      const mergedOwns: OwnRelayEndpoint[] = existingOwns.map((entry) => ({ ...entry }))
      for (const entry of relays) {
        if (!entry.own || trustedRelay(entry.url, main)) continue
        const idx = mergedOwns.findIndex((existing) => existing.url === entry.url)
        if (idx >= 0) {
          const existing = mergedOwns[idx]!
          mergedOwns[idx] = {
            ...(existing.id ? { id: existing.id } : {}),
            ...(existing.name ? { name: existing.name } : {}),
            url: entry.url,
            ...(entry.pin ? { pin: entry.pin } : {}),
          }
        } else if (mergedOwns.length < MAX_ENABLED_OWN_RELAYS) {
          mergedOwns.push({
            url: entry.url,
            ...(entry.pin ? { pin: entry.pin } : {}),
          })
        }
      }
      if (mergedOwns.length === 0) continue
      const primaryOwn = mergedOwns[0]!
      const groups = prev?.groups ?? live?.groups
      const policy = prev?.policy ?? live?.policy
      const hasCloud = existingCloudUrls.length > 0 || (groups !== undefined && groups.length > 0)
      const nextRelay: HostRelay =
        !hasCloud && mergedOwns.length === 1 && !policy && groups === undefined
          ? {
              id: relayId,
              urls: [primaryOwn.url],
              ...(primaryOwn.pin ? { pin: primaryOwn.pin } : {}),
              own: primaryOwn,
            }
          : {
              id: relayId,
              urls: existingCloudUrls,
              own: primaryOwn,
              owns: mergedOwns,
              ...(groups !== undefined ? { groups } : {}),
              ...(policy ? { policy } : {}),
            }
      const relayChanged = JSON.stringify(prev ?? null) !== JSON.stringify(nextRelay)
      if (relayChanged) {
        this.ownRelays.delete(known.id)
        this.options.hosts.update(known.id, { relay: nextRelay })
        updatedAny = true
        this.options.log(
          'info',
          `Auto-healed self-hosted relay for offline host ${known.id} from own-relay discovery`,
        )
        if (link) void link.reconnectNow()
      } else if (link?.connection.state === 'offline') {
        link.retry()
      }
    }
    if (updatedAny) this.options.changed()
  }

  /** Whether any relay discovery source (cloud token or configured own relay) is available. */
  private hasDiscoverySource(): boolean {
    const relay = this.options.relay
    if (!relay?.fetchJson) return false
    if (relay.token() !== null) return true
    if (relay.ownRelays) return relay.ownRelays().length > 0
    return relay.ownRelay?.() != null
  }

  /** Whether any non-SSH, non-removed, non-folded paired host is currently offline. */
  private hasOfflineNonSshHost(): boolean {
    const currentAccount = this.account()
    for (const host of this.options.hosts.list()) {
      if (host.removed || host.ssh || host.wsl || foldedHost(host, currentAccount)) continue
      const link = this.links.get(host.id)
      if (link?.connection.state === 'offline') return true
    }
    return false
  }

  /**
   * Triggers a rate-limited, single-flight background `accountHosts()` probe to auto-heal offline
   * non-SSH hosts that moved onto a configured self-hosted or official relay.
   */
  maybeAutoHeal(options?: { force?: boolean }): void {
    if (this.stopped) return
    const cooldown =
      this.options.autoHealMs === undefined ? AUTO_HEAL_COOLDOWN_MS : this.options.autoHealMs
    if (cooldown === null) return
    if (!this.hasDiscoverySource()) return
    if (this.autoHealing) {
      if (options?.force) this.pendingAutoHeal = true
      return
    }
    const now = (this.options.now ?? Date.now)()
    if (!options?.force && now - this.lastAutoHealAt < cooldown) return
    this.lastAutoHealAt = now
    const run = (async () => {
      try {
        const ownKey = (await this.options.ownKey?.().catch(() => null)) ?? null
        if (this.stopped) return
        await this.accountHosts(ownKey)
      } catch {
        // Best-effort background probe; normal link retry backoff continues.
      }
    })()
    this.autoHealing = run
    void run.finally(() => {
      if (this.autoHealing === run) {
        this.autoHealing = null
        if (this.pendingAutoHeal && !this.stopped && this.hasOfflineNonSshHost()) {
          this.pendingAutoHeal = false
          this.maybeAutoHeal({ force: true })
        } else {
          this.pendingAutoHeal = false
        }
      }
    })
  }

  /** Local configured self-hosted relays changed: auto-heal any offline non-SSH hosts right away. */
  ownRelaysChanged(): void {
    if (this.stopped || !this.hasOfflineNonSshHost()) return
    this.maybeAutoHeal({ force: true })
  }

  /** The hosts of the account or own relay this computer may pair with. */
  async discover(ownKey: string | null): Promise<DiscoveredHosts> {
    const listed = await this.accountHosts(ownKey)
    if (listed.state !== 'ok') return listed
    return {
      state: 'ok',
      hosts: listed.hosts.map(({ relayId, publicKey, name, platform, clientId, ownRelay }) => ({
        relayId,
        publicKey,
        name,
        platform,
        ...(clientId ? { clientId } : {}),
        ...(ownRelay ? { ownRelay } : {}),
      })),
    }
  }

  /**
   * Pairs with a host `discover` listed, in the batch `group` names if any; its progress goes to
   * `options.pairing` under `pairId`.
   */
  pairDiscovered(
    pairId: number,
    relayId: string,
    ownKey: string | null,
    model: string,
    group: PairGroup | null = null,
  ): void {
    if (this.stopped || this.pairings.has(pairId)) return
    const pairing = new DiscoveryPairing(this, pairId)
    this.pairings.set(pairId, pairing)
    void pairing.run(relayId, ownKey, model, group)
  }

  /**
   * Hands a host that just added this computer this computer's own host, and adds the device
   * that host answers with here.
   */
  async grantReverse(hostId: string): Promise<'added' | 'failed' | 'unsupported'> {
    const reverse = this.options.reverse
    const own = reverse?.own()
    const link = this.links.get(hostId)
    if (!reverse || !own || !link) return 'failed'
    const answer = await link.call('remote.addReverseHost', own, REVERSE_TIMEOUT_MS)
    if ('error' in answer) {
      this.options.log('warn', `A host did not take this computer as a host: ${answer.error}`)
      return 'failed'
    }
    if (answer.result === 'unsupported') return 'unsupported'
    const grant = parseReverseGrant(answer.result)
    if (!grant) {
      this.options.log('warn', 'A host answered remote.addReverseHost with no device')
      return 'failed'
    }
    return (await reverse.grant(grant)) ? 'added' : 'failed'
  }

  /**
   * Keeps the host of a computer this one just added as a host here, reached through the relay
   * it named, and connects to it: this computer's device as that host then adds it, or null when
   * it cannot be kept.
   */
  async addReverseHost(host: ReverseHost): Promise<ReverseGrant | null> {
    if (this.stopped) return null
    const name = normalizeDeviceName(this.options.name()) ?? PRODUCT_NAME
    const kept = await this.options.hosts.add({
      publicKey: host.publicKey,
      name: host.name,
      platform: host.platform,
      version: host.version,
      addresses: [],
      deviceName: name,
      relay: reverseHostRelay(host),
      ...(this.account() !== null ? { account: this.account() } : {}),
    })
    if (!kept) return null
    // A link that was there, as for a host removed and added back, tries again with what is kept.
    this.links.get(kept.id)?.close()
    this.links.delete(kept.id)
    this.linkFor(kept.id).start()
    this.options.changed()
    return {
      deviceKey: Buffer.from(this.options.key.publicKey).toString('base64'),
      name,
      platform: this.options.client.platform,
    }
  }

  twoWayPeer(id: string): TwoWayPeer | 'offline' | 'unsupported' {
    return this.links.get(id)?.twoWayPeer() ?? 'offline'
  }

  /** Dial the offered key under the normal account and relay policy before publishing it. */
  async keepTwoWayHost(
    host: OfferedHost,
    exchangeId: string,
    signal: AbortSignal,
    link: (session: object) => Promise<(() => Promise<void>) | null>,
  ): Promise<'added' | 'failed' | 'offline' | 'unsupported'> {
    const hostKey = publicKeyBytes(host.publicKey)
    if (this.stopped || !hostKey) return 'offline'
    const relay = this.relayRoute(host.relay, null)
    const { key, hosts, log, keepalive } = this.options
    const result = await dial({
      addresses: host.addresses,
      connect: this.connect,
      relay: typeof relay === 'function' ? relay : null,
      start: (transport) => startDeviceChannel({ transport, hostKey, key, hello: null }),
      hello: this.hello(),
      timeoutMs: this.timeoutMs,
      signal,
    })
    if (result.kind !== 'open') return 'offline'
    const session = new HostSession(result.channel, result.via, log, keepalive)
    const close = () => session.close()
    signal.addEventListener('abort', close, { once: true })
    let rollback: (() => Promise<void>) | null = null
    let adopted = false
    try {
      if (signal.aborted) return 'offline'
      const welcome = await new Promise<Welcome | null>((resolve) => {
        session.start(
          { ...IGNORED, welcomed: resolve, ended: () => resolve(null) },
          WELCOME_TIMEOUT_MS,
        )
      })
      if (!welcome || !session.open || signal.aborted) return 'offline'
      if (welcome.daemon || !welcome.features.includes(TWO_WAY_FEATURE)) return 'unsupported'
      if (
        welcome.device.id !== (await deviceId(key.publicKey)) ||
        (welcome.account && this.account() && welcome.account !== this.account())
      )
        return 'failed'
      if (this.stopped || signal.aborted) return 'offline'
      rollback = await link(session)
      if (!rollback || signal.aborted || this.stopped) return 'failed'
      // Keep the locally known device name as the alias. The regular welcome
      // handler still tracks the peer's current hostname separately.
      const localName = normalizeHostDisplayName(host.name)
      const kept = await hosts.add(
        {
          ...host,
          name: welcome.host.name,
          ...(localName && localName !== welcome.host.name ? { displayName: localName } : {}),
          deviceName: welcome.device.name,
          account: welcome.account ?? null,
        },
        true,
      )
      if (!kept) return 'failed'
      if (
        signal.aborted ||
        this.stopped ||
        !(await session.commitReturn(exchangeId)) ||
        signal.aborted ||
        !session.open ||
        !(await hosts.commitReturn(kept)) ||
        this.stopped ||
        signal.aborted ||
        hosts.get(kept.id) !== kept
      ) {
        hosts.discardReturn(kept)
        if (hosts.get(kept.id) === kept) await hosts.remove(kept.id)
        return 'offline'
      }
      this.adopt(kept, session)
      adopted = true
      return 'added'
    } finally {
      signal.removeEventListener('abort', close)
      if (!adopted) {
        try {
          await rollback?.()
        } finally {
          close()
        }
      }
    }
  }

  /** A known host with its connection now, or null when it is not known. */
  statusOf(id: string): HostStatus | null {
    const host = this.options.hosts.get(id)
    return host ? this.status(host) : null
  }

  /** Whether this computer's user saw the same code as the host's; false ends the pairing. */
  matchPairing(pairId: number, match: boolean, reverse = false): void {
    const pairing = this.pairings.get(pairId)
    if (pairing instanceof DiscoveryPairing) pairing.match(match, reverse)
  }

  /** Runs the setup script on a machine: its run, and what it printed; null once aborted. */
  async sshSetup(
    address: SshAddress,
    device: SshDevice | null,
    signal: AbortSignal,
  ): Promise<{ run: SshRun; report: SshSetupReport } | null> {
    const run = await runSsh(this.ssh, address, setupScript(device), {
      timeoutMs: SETUP_TIMEOUT_MS,
      signal,
    })
    return run && { run, report: parseSetupReport(run.stdout) }
  }

  /**
   * Runs an action of the page of a host added over SSH; one at a time for each host. Reconnect
   * also tries any other known host at once, as a view waiting for it asks.
   */
  async manageSsh(id: string, action: SshManageAction): Promise<SshManageResult> {
    const host = this.options.hosts.get(id)
    if (!this.stopped && host && !host.ssh && action.kind === 'reconnect') {
      await this.reconnect(id)
      return { ok: true }
    }
    if (this.stopped || !host?.ssh) return failure('unknown_host')
    if (this.managing.has(id)) return failure('busy')
    const aborting = new AbortController()
    this.managing.set(id, aborting)
    try {
      return await new SshManaging(this, host, host.ssh, aborting.signal).run(action)
    } finally {
      if (this.managing.get(id) === aborting) this.managing.delete(id)
    }
  }

  /** Runs the setup script inside a local WSL distribution. */
  async wslSetup(
    distro: string,
    device: SshDevice | null,
    signal: AbortSignal,
  ): Promise<{ run: WslRun; report: WslSetupReport } | null> {
    const run = await runWsl(this.wsl, distro, wslSetupScript(device), {
      timeoutMs: SETUP_TIMEOUT_MS,
      signal,
    })
    return run && { run, report: parseWslSetupReport(run.stdout) }
  }

  /** Runs a management action on a local WSL 2 host; serialized per host. */
  async manageWsl(id: string, action: WslManageAction): Promise<WslManageResult> {
    const host = this.options.hosts.get(id)
    if (this.stopped || !host?.wsl) return wslManageFailure('unknown_host')
    if (action.kind === 'disconnect' || action.kind === 'startup') {
      return new WslManaging(this, host, host.wsl, new AbortController().signal).run(action)
    }
    if (this.managing.has(id)) return wslManageFailure('busy')
    const aborting = new AbortController()
    this.managing.set(id, aborting)
    try {
      return await new WslManaging(this, host, host.wsl, aborting.signal).run(action)
    } finally {
      if (this.managing.get(id) === aborting) this.managing.delete(id)
    }
  }

  /**
   * Suspends auto-reconnect, cancels pending timers/dials, and drops active sessions and data
   * lanes for a local WSL 2 host while update or uninstall runs.
   */
  beginWslMaintenance(id: string): symbol | null {
    this.dataLanes.closeHost(id)
    return this.links.get(id)?.beginWslMaintenance() ?? null
  }

  /** Ends WSL maintenance suspension started by `beginWslMaintenance`. */
  endWslMaintenance(id: string, token: symbol | null, options?: { resume?: boolean }): void {
    if (!token) return
    this.links.get(id)?.endWslMaintenance(token, options)
  }

  /** Explicitly wakes a local WSL 2 host and waits for its connection try to settle. */
  wakeWsl(id: string, options?: { forceRestartKeepalive?: boolean }): Promise<void> {
    return this.links.get(id)?.wakeWslNow(options) ?? Promise.resolve()
  }

  /** Explicitly disconnects a local WSL 2 host and releases its keepalive handle. */
  disconnectWsl(id: string): void {
    this.links.get(id)?.disconnectWslNow()
  }

  /** Stops Kettu's keepalive handle for a local WSL 2 host and waits for its child tree to exit. */
  stopWslKeepalive(id: string, timeoutMs?: number): Promise<void> {
    return this.links.get(id)?.stopWslKeepalive(timeoutMs) ?? Promise.resolve()
  }

  /** Updates the startup policy of a local WSL 2 host. */
  setWslStartup(id: string, startup: WslStartupMode): void {
    const host = this.options.hosts.get(id)
    if (!host?.wsl) return
    if (host.wsl.startup !== startup) {
      this.options.hosts.update(id, { wsl: { ...host.wsl, startup } })
      this.options.changed()
    }
    this.links.get(id)?.wslStartupChanged(startup)
  }

  /** Tries a host not connected at once, as the user asked; settles once the try did. */
  reconnect(id: string): Promise<void> {
    return this.links.get(id)?.reconnectByUser() ?? Promise.resolve()
  }

  /** Disconnects from a host until the user reconnects it; it stays known and is told nothing. */
  disconnect(id: string): boolean {
    const link = this.links.get(id)
    if (!link?.disconnect()) return false
    this.dataLanes.closeHost(id)
    return true
  }

  online(id: string): boolean {
    return this.links.get(id)?.connection.state === 'online'
  }

  /** Renames this computer on a host it is connected to; false when it is not. */
  rename(id: string, name: string): boolean {
    return this.links.get(id)?.rename(name) ?? false
  }

  /** Sets or clears a local display name for a known host; false when it is not known. */
  setDisplayName(id: string, displayName: string | null): boolean {
    const host = this.options.hosts.get(id)
    if (!host) return false
    const normalized = displayName === null ? null : normalizeHostDisplayName(displayName)
    const next = normalized && normalized !== host.name ? normalized : undefined
    if (next === host.displayName) return true
    if (
      !this.options.hosts.update(id, {
        displayName: next,
        pairingName: next ?? normalizeDeviceName(host.name) ?? undefined,
      })
    )
      return false
    void this.options.hosts.flush()
    this.options.changed()
    return true
  }

  /** Writes the known hosts now, resolving to whether all of them reached the disk. */
  hostsWritten(): Promise<boolean> {
    return this.options.hosts.flushWritten()
  }

  /** Forwards a direct renderer window RPC request to an active or resumable host link. */
  sendDirectRequest(
    hostId: string,
    message: { type: 'request'; id: number; method: string; params: unknown },
  ): boolean {
    if (this.stopped) return false
    return this.links.get(hostId)?.sendDirectRequest(message) ?? false
  }

  /** Gives up a request `sendDirectRequest` took, whose window no longer waits for it. */
  cancelDirectRequest(hostId: string, id: number): void {
    this.links.get(hostId)?.cancelDirectRequest(id)
  }

  /** A port on this computer that reaches a dev server on a host; null when none can. */
  forward(
    id: string,
    sessionId: string,
    forward: BrowserForward,
    reservedPorts?: readonly number[],
  ): Promise<number | null> {
    return this.links.get(id)?.forward(sessionId, forward, reservedPorts) ?? Promise.resolve(null)
  }

  closeForwards(id: string, sessionId: string): void {
    this.links.get(id)?.closeForwards(sessionId)
  }

  setAddresses(id: string, addresses: DirectAddress[]): boolean {
    if (!this.options.hosts.update(id, { addresses })) return false
    this.options.changed()
    this.links.get(id)?.addressesChanged()
    return true
  }

  /**
   * 按需在目标主机上打开一条独立数据面（Data Lane）逻辑流：
   * - 首次调用时惰性建立独立 `role: 'data'` Noise_IK 连接，不与控制面共用连接；
   * - 选路严格优先 SSH / 直连地址，其次官方 `bulk` 中继节点，无 `bulk` 时回落常规中继并启用温和限速；
   * - 响应中继 `drain` 为新流自动切换健康节点，零活跃流 60 秒后自动断开释放槽位。
   */
  openDataStream(
    hostId: string,
    target: LaneTarget,
    meta?: Record<string, unknown>,
    options?: OpenDataStreamOptions,
  ): Promise<MuxStream> {
    const targetPolicy = dataLaneRelayPolicy(target)
    const optionPolicy = resolveDataLaneRelayPolicy(options)
    const relayPolicy = stricterRelayPolicy(targetPolicy, optionPolicy)
    return this.dataLanes.openDataStream(hostId, target, meta, {
      ...options,
      relayPolicy,
    })
  }

  /**
   * A connection to a host through a relay marked for Remote Desktop, outside the pool and for one
   * viewer alone. It ends with `signal`, and with the host's session rather than the connection of
   * it that it was asked for on.
   */
  async openRdRelay(hostId: string, options: OpenRdRelayOptions): Promise<RdRelayPath> {
    const { viewerId, signal, allowed, comesBack, reached } = options
    const relay = this.options.rdRelay
    const host = this.options.hosts.get(hostId)
    const link = this.links.get(hostId)
    const hostKey = host && publicKeyBytes(host.publicKey)
    const groups = this.ownRelays.get(hostId)?.groups ?? host?.relay?.groups
    if (
      !relay ||
      this.stopped ||
      !link ||
      !host?.relay ||
      !hostKey ||
      host.ssh ||
      host.removed ||
      foldedHost(host, this.account()) ||
      !this.account() ||
      this.isOwnRelay(host.relay) ||
      (groups && !groups.includes('community'))
    )
      throw new RdRelayFailure('unavailable')
    const [session, grant] = await Promise.all([
      link.connected(signal),
      relay.pick(comesBack).catch(() => null),
    ])
    if (!session?.welcome || !grant || signal.aborted) throw new RdRelayFailure('unavailable')
    reached('listed')
    const nodeName = this.options.rdNodeName?.(grant) ?? grant.name
    const { message } = portError('restricted', 'remoteDesktop.officialRelayRestricted')
    const diagnostic = (
      relayReason: NonNullable<RemoteDesktopViewerError['relayReason']>,
    ): RemoteDesktopViewerError => ({
      code: 'restricted',
      message,
      officialRelayRestricted: true,
      directReason: host.addresses.length ? 'failed' : 'unavailable',
      relayReason,
      nodeName,
      maxStreams: grant.maxStreams,
    })
    const failure = (
      reason: NonNullable<RemoteDesktopViewerError['relayReason']>,
      lineBroke = false,
    ): PortRequestError =>
      new PortRequestError({
        ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
        data: { ...diagnostic(reason), lineBroke },
      })
    if (!session.welcome.features.includes(RD_RELAY_FEATURE)) throw failure('unsupported')
    const lifetime = new AbortController()
    const active = AbortSignal.any([signal, lifetime.signal, link.sessionSignal])
    relay.watch(grant, () => lifetime.abort(), active)
    try {
      if (active.aborted || !(await allowed(nodeName, active)) || active.aborted) {
        throw new RdRelayFailure('unavailable')
      }
      const binding = { viewerId, regionId: grant.id, generation: grant.generation }
      for (let attempt = 0; ; attempt++) {
        try {
          const join = { hostKey, relay, grant, binding, active, reached }
          const joined = await this.joinRdRelay(link, join)
          // Without one the session moved to another connection, and is asked again there.
          if (!joined && attempt < 2) continue
          if (!joined) throw new RdRelayFailure('failed')
          return {
            lane: joined.lane,
            nodeName,
            problem: () => {
              const { why } = joined.left
              return why === 'busy' || why === 'account-limit' || why === 'forbidden'
                ? diagnostic(why)
                : null
            },
            hostLeft: async () => {
              const { left, session: opened } = joined
              const within = this.options.rdAnswerMs ?? RD_HOST_ANSWER_MS
              return left.hostGone && link.answersOn(opened, within)
            },
          }
        } catch (error) {
          // The relay still counts this link's last picture, whose line broke without a goodbye.
          const full = error instanceof RdRelayFailure && error.reason === 'account-limit'
          if (active.aborted || !full || !link.desktopEndedLately) throw error
          await pause(RELAY_PLACE_WAITS_MS[attempt] ?? RELAY_PLACE_WAITS_MS.at(-1)!, active)
        }
      }
    } catch (error) {
      lifetime.abort()
      if (error instanceof PortRequestError && error.code === 'forbidden') throw error
      const reason = error instanceof RdRelayFailure ? error.reason : 'failed'
      if (signal.aborted || reason === 'unavailable') throw new RdRelayFailure('unavailable')
      if (reason === 'signed-out') throw failure('host-signed-out')
      if (reason === 'policy') throw failure('host-disabled')
      throw failure(reason, !(error instanceof RdRelayFailure) || error.lineBroke)
    }
  }

  /** Has the host wait at the relay, meets it there and opens the encrypted connection. */
  private async joinRdRelay(
    link: HostLink,
    options: {
      hostKey: Uint8Array
      relay: RdRelay
      grant: RdRelayGrant
      binding: RdRelayBinding
      active: AbortSignal
      reached(step: string): void
    },
  ): Promise<JoinedRdRelay | null> {
    const { hostKey, relay, grant, binding, active, reached } = options
    const session = await link.connected(active)
    const relayId = this.options.hosts.get(link.id)?.relay?.id
    if (!session || !relayId) throw new RdRelayFailure('failed')
    const ended = new AbortController()
    const end = (): void => ended.abort()
    active.addEventListener('abort', end, { once: true })
    // What the host only reserved goes with the connection it was asked for on.
    session.rd.signal.addEventListener('abort', end, { once: true, signal: ended.signal })
    link.useDesktop(ended.signal)
    const left: JoinedRdRelay['left'] = { why: null, hostGone: false }
    let timeout = setTimeout(end, RD_RELAY_JOIN_MS)
    try {
      active.throwIfAborted()
      const there = session.rd
        .prepare(binding, ended.signal, (msg) => session.send(msg))
        .then(() => {
          reached('host there')
          const cancel = (): void => link.tell({ type: 'rd.cancel', ...binding })
          ended.signal.addEventListener('abort', cancel, { once: true })
        })
      there.catch(() => {})
      const lost = (reason: RdRelayReason, code?: number): void => {
        left.why = reason
        left.hostGone = isHostGone(code)
        end()
      }
      const transport = await relay.connect(relayId, grant, ended.signal, lost, there)
      reached('met')
      ended.signal.addEventListener('abort', () => link.desktopLeft(), { once: true })
      clearTimeout(timeout)
      timeout = setTimeout(end, this.options.rdAnswerMs ?? RD_RELAY_ANSWER_MS)
      const { opened } = await startDeviceChannel({
        transport,
        hostKey,
        key: this.options.key,
        hello: { ...this.hello(), role: 'data', rd: binding } satisfies Hello,
      })
      const channel = await Promise.race([opened, aborted(ended.signal)])
      const welcome = await waitDataLaneWelcome(channel, WELCOME_TIMEOUT_MS, ended.signal)
      if (
        !welcome.features.includes(DATA_LANE_FEATURE) ||
        !welcome.features.includes(RD_RELAY_FEATURE)
      ) {
        throw new RdRelayFailure('failed')
      }
      ended.signal.throwIfAborted()
      const lane = new ClientDataLane({
        channel,
        welcome,
        hostId: link.id,
        via: { relay: grant.url, own: false },
        routeKind: 'rd-relay',
        viaCommunityRelay: true,
        rateLimited: false,
        rateLimiter: null,
        log: this.options.log,
        onEnded: end,
      })
      // From here on the host keeps it beside the session, whatever becomes of that connection.
      session.rd.signal.removeEventListener('abort', end)
      ended.signal.addEventListener('abort', () => lane.close(), { once: true })
      return { lane, left, session }
    } catch (error) {
      end()
      if (session.rd.signal.aborted && !active.aborted) return null
      throw left.why ? new RdRelayFailure(left.why) : error
    } finally {
      clearTimeout(timeout)
    }
  }

  /** Opens a Data Lane logical stream and returns both the stream and its active lane metadata. */
  openDataStreamWithLane(
    hostId: string,
    target: LaneTarget,
    meta?: Record<string, unknown>,
    options?: OpenDataStreamOptions,
  ): Promise<OpenedDataStream> {
    const targetPolicy = dataLaneRelayPolicy(target)
    const optionPolicy = resolveDataLaneRelayPolicy(options)
    const relayPolicy = stricterRelayPolicy(targetPolicy, optionPolicy)
    return this.dataLanes.openDataStreamWithLane(hostId, target, meta, {
      ...options,
      relayPolicy,
    })
  }

  /**
   * One way to a host as a connection, for Remote Desktop: it tries several ways at once and opens
   * its streams on the one it picks. Its relays are the user's own and the official ones.
   */
  connectDataLane(
    hostId: string,
    leg: DataLaneLeg,
    signal: AbortSignal,
    bypassP2pBackoff = false,
  ): Promise<ClientDataLane> {
    return this.dataLanes.connect(hostId, {
      leg,
      signal,
      relayPolicy: 'no-community',
      bypassP2pBackoff,
    })
  }

  /**
   * Has a connection through a relay ready for streams to `target` that ask for `relayOnly`, while
   * the streams already open go on as they are. Fails when no relay reaches the host.
   */
  readyDataRelay(hostId: string, target: LaneTarget, signal?: AbortSignal): Promise<void> {
    return this.dataLanes.readyRelay(hostId, {
      relayPolicy: dataLaneRelayPolicy(target),
      ...(signal ? { signal } : {}),
    })
  }

  /** Returns live Control Lane route & feature metadata for a known host. */
  hostRouteInfo(hostId: string): HostRouteInfo {
    const link = this.links.get(hostId)
    return (
      link?.routeInfo() ?? {
        online: false,
        supportsDataLane: false,
        supportsP2p: false,
        onOfficialRelay: false,
        onBlockedRdRelay: false,
        routeKind: null,
      }
    )
  }

  /** 返回指定主机当前活跃的客户端数据面连接（未建立或已排空时返回 null）。 */
  dataLane(hostId: string): ClientDataLane | null {
    return this.dataLanes.getActiveLane(hostId)
  }

  /** 返回当前存活的客户端数据面连接总数（可按主机 ID 过滤）。 */
  dataLaneCount(hostId?: string): number {
    return this.dataLanes.laneCount(hostId)
  }

  /** 主动关闭指定主机的所有客户端数据面连接。 */
  closeDataLane(hostId: string): void {
    this.dataLanes.closeHost(hostId)
  }

  /** How `via` reads as a host's connection through a relay. */
  relayedConnection(
    via: Extract<Via, { relay: string }>,
  ): Extract<HostConnection, { state: 'online'; relay: string }> {
    const own = via.own !== undefined ? via.own : this.ownRelayUrl(via.relay)
    if (own) return { state: 'online', relay: via.relay, own: true }
    const region = this.options.relay?.regions?.regionName?.(via.relay) ?? null
    const regionNames = this.options.relay?.regions?.regionNames?.(via.relay) ?? null
    return {
      state: 'online',
      relay: via.relay,
      ...(region ? { region } : {}),
      ...(regionNames ? { regionNames } : {}),
    }
  }

  /** What the relay at `url` is called, for a log that never says where it is. */
  relayName(url: string): string {
    const own = this.knownOwnRelays().find((relay) => relay.url === url)
    if (own) return own.name ?? 'own relay'
    const regions = this.options.relay?.regions
    return regions?.regionName?.(url) ?? regions?.regionId?.(url) ?? 'unlisted relay'
  }

  /** The way a data lane runs, as a host's connection reads. */
  laneRoute(lane: Pick<ClientDataLane, 'via' | 'routeKind'>): RemoteTransferRoute {
    const { via } = lane
    return {
      ...(lane.routeKind === 'ssh' ? { ssh: true as const } : {}),
      connection:
        'peer' in via
          ? { state: 'online', peer: true }
          : 'relay' in via
            ? this.relayedConnection(via)
            : { state: 'online', address: via.address },
    }
  }

  /** Forgets a host here. Only a linked two-way grant is also revoked. */
  async remove(id: string, linked = true): Promise<boolean> {
    const { hosts, twoWay } = this.options
    const revoker = linked && hosts.get(id) ? twoWay : undefined
    revoker?.cancelHost(id)
    this.dataLanes.closeHost(id)
    this.links.get(id)?.close()
    this.links.delete(id)
    this.healedRelays.delete(id)
    const removed = await hosts.remove(id, !!revoker)
    if (await revoker?.hostRemoved(id, 'local')) await hosts.finishRevocations([id])
    if (removed) this.options.changed()
    return removed
  }

  /** The relay's token is gone: no host stays reached through the relay. */
  leaveRelay(): void {
    for (const host of this.options.hosts.list()) {
      const lanes = [this.dataLanes.getActiveLane(host.id), this.dataLanes.getRelayedLane(host.id)]
      if (lanes.some((lane) => lane && 'relay' in lane.via && !lane.via.own)) {
        this.dataLanes.closeHost(host.id)
      }
    }
    for (const link of this.links.values()) link.leaveRelay()
  }

  /** No host stays reached through the cloud relays `match` names. */
  leaveRelays(match: (region: { url: string }) => boolean): void {
    const through = (via: Via): boolean => 'relay' in via && match({ url: via.relay })
    for (const host of this.options.hosts.list()) {
      const lanes = [this.dataLanes.getActiveLane(host.id), this.dataLanes.getRelayedLane(host.id)]
      if (lanes.some((lane) => lane && through(lane.via))) this.dataLanes.closeHost(host.id)
    }
    for (const link of this.links.values()) link.leaveVia(through)
    // Also what is joined but still in its handshake, and lanes that only end their last streams.
    for (const [path, url] of [...this.cloudPaths]) if (match({ url })) path.close()
  }

  /**
   * The computer woke, maybe on another network: the hosts not connected are tried now, and the
   * paths to those that are compared again.
   */
  resume(): void {
    const last = this.network
    this.network = this.readNetworkPrint()
    for (const link of this.links.values()) link.wake(this.network !== last)
  }

  /** Retries hosts that are not currently connected, e.g. after a fresh relay token arrives. */
  retryOffline(): void {
    for (const link of this.links.values()) link.retry()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.pendingAutoHeal = false
    if (this.networkTimer) clearInterval(this.networkTimer)
    this.networkTimer = null
    this.dataLanes.closeAll()
    const finishing = [...this.pairings.values()].map((pairing) => pairing.close())
    for (const aborting of this.managing.values()) aborting.abort()
    for (const link of this.links.values()) link.close()
    this.links.clear()
    await Promise.all(finishing)
    await this.options.hosts.flush()
  }

  /**
   * Builds a Data Lane relay route honoring `relayPolicy` (`'any'`, `'no-main'`, `'no-community'`,
   * `'no-official'`), host effective priority/auto policy, multi-own relays (with `token: null`),
   * and bulk-node preference for non-RD transfers.
   */
  private dataRelayRoute(
    relay: HostRelay | undefined,
    hostId: string,
    drained: RegionDrained,
    options?: { relayPolicy?: DataLaneRelayPolicy },
  ): RelayRoute | RelayProblem | 'main_relay_restricted' | 'official_relay_restricted' | null {
    const client = this.options.relay
    if (!relay || !client) return null
    const relayPolicy = options?.relayPolicy ?? 'any'
    const allowOfficialGroup = relayPolicy !== 'no-official'
    const allowCommunityGroup = relayPolicy === 'any' || relayPolicy === 'no-main'
    const allowMainRelay = relayPolicy === 'any'
    const owns = this.ownRelaysFor(relay, hostId, client.main)
    const token = client.token()
    const live = this.ownRelays.get(hostId)
    const activeGroups = permittedRelayGroups(live?.groups ?? relay.groups)
    const cloudAllowedByGroups = activeGroups === undefined || activeGroups.length > 0
    const hasOfficial =
      cloudAllowedByGroups &&
      (relay.urls.some((url) => trustedRelay(url, client.main)) ||
        (activeGroups !== undefined && activeGroups.length > 0))
    const officialEndpoints: {
      url: string
      endpoint: RelayEndpoint
      rtt: number | null
      penaltyMs: number
      bulk: boolean
      own: boolean
    }[] = []
    let excludedMainRelay = false
    let excludedBlockedRelay = false

    const groupPermittedByHost = (url: string): boolean => {
      if (!activeGroups) return PRO_RELAY || this.cloudRelayGroup(url, hostId) !== 'official'
      const group = this.cloudRelayGroup(url, hostId)
      if (group === 'official') return activeGroups.includes('official')
      return activeGroups.includes('community')
    }

    if (hasOfficial && !allowOfficialGroup) {
      excludedBlockedRelay = true
    } else if (token && hasOfficial) {
      const seen = new Set<string>()
      const addCloud = (region: {
        url: string
        pin?: string
        rtt?: number | null
        bulk?: boolean
      }): void => {
        if (!groupPermittedByHost(region.url)) return
        const group = this.cloudRelayGroup(region.url, hostId)
        if (group === 'main') {
          if (!allowMainRelay) {
            excludedMainRelay = true
            if (relayPolicy === 'no-community') excludedBlockedRelay = true
            return
          }
        } else if (group === 'community') {
          if (!allowCommunityGroup) {
            excludedBlockedRelay = true
            return
          }
        } else if (group === 'official') {
          if (!allowOfficialGroup) {
            excludedBlockedRelay = true
            return
          }
        }
        if (seen.has(region.url)) return
        seen.add(region.url)
        officialEndpoints.push({
          url: region.url,
          endpoint: region.pin
            ? { url: region.url, pin: region.pin, token, own: false }
            : { url: region.url, token, own: false },
          rtt: region.rtt ?? null,
          penaltyMs: client.regions?.regionPenalty?.(region.url) ?? 0,
          bulk: region.bulk === true || client.regions?.regionBulk?.(region.url) === true,
          own: false,
        })
      }

      const forData = client.regions?.rankedForData?.(hostId)
      if (forData) {
        for (const region of forData.regions) addCloud(region)
      }
      const ranked = this.relayRegions(hostId) ?? []
      const rankedBulk = ranked.filter((region) => region.bulk === true)
      const rankedRegular = ranked.filter((region) => region.bulk !== true)
      for (const region of rankedBulk) addCloud(region)
      for (const region of rankedRegular) addCloud(region)
      if ((!forData || forData.regions.length === 0) && ranked.length === 0) {
        const coldActive = this.coldStartActiveRegions(hostId, groupPermittedByHost)
        const coldBulk = coldActive.filter((region) => region.bulk === true)
        const coldRegular = coldActive.filter((region) => region.bulk !== true)
        for (const region of coldBulk) addCloud(region)
        for (const region of coldRegular) addCloud(region)
      }

      const named = [
        ...new Set([
          ...relay.urls,
          ...(activeGroups === undefined || activeGroups.includes('community')
            ? [client.main]
            : []),
        ]),
      ].filter((url) => trustedRelay(url, client.main))
      const allowed = client.regions ? client.regions.allowed(named) : named
      for (const url of allowed) {
        addCloud({ url })
      }
    }

    const ownEntries = owns.map((own) => ({
      url: own.url,
      endpoint: {
        url: own.url,
        ...(own.pin ? { pin: own.pin } : {}),
        token: null,
        own: true,
      } satisfies RelayEndpoint,
      rtt: this.ownRelayTotalRtt(hostId, own.url),
      penaltyMs: 0,
      bulk: true,
      own: true,
    }))

    if (ownEntries.length === 0 && officialEndpoints.length === 0) {
      if (excludedBlockedRelay) return 'official_relay_restricted'
      if (!token && hasOfficial) return 'signed_out'
      if (!allowMainRelay && excludedMainRelay) return 'main_relay_restricted'
      return null
    }

    const effective = this.resolveEffectivePolicy(relay, hostId)
    const ranked = this.relayRegions(hostId) ?? []
    if (
      effective.mode === 'priority' ||
      relayPolicy === 'no-community' ||
      relayPolicy === 'no-official'
    ) {
      const ordered = this.orderRelayEntries(
        officialEndpoints,
        ownEntries,
        relay,
        hostId,
        null,
        ranked,
      )
      return this.relayVia(
        relay.id,
        token,
        ordered.map(({ entry, tier, coolingDown, picked }) => ({
          ...entry.endpoint,
          tier,
          ...(coolingDown ? { coolingDown: true } : {}),
          ...(picked ? { picked: true } : {}),
        })),
        drained,
        undefined,
        { mode: effective.mode },
      )
    }

    const hostRoute = this.hostRelayRoutePreference(hostId)
    const pref = this.relayPreference
    const bulkOfficial = officialEndpoints.filter((entry) => entry.bulk).map((e) => e.endpoint)
    const regularOfficial = officialEndpoints.filter((entry) => !entry.bulk).map((e) => e.endpoint)
    const officialList = [...bulkOfficial, ...regularOfficial]
    const ownList = ownEntries.map((entry) => entry.endpoint)

    let endpoints: RelayEndpoint[]
    if (hostRoute === 'own' && ownList.length > 0) {
      endpoints = [...ownList, ...officialList]
    } else if (hostRoute === 'official') {
      endpoints = ownList.length > 0 ? [...officialList, ...ownList] : officialList
    } else if (pref.kind === 'own' && ownList.some((entry) => entry.url === pref.origin)) {
      const preferredOwn = ownList.filter((entry) => entry.url === pref.origin)
      const restOwn = ownList.filter((entry) => entry.url !== pref.origin)
      endpoints = [...preferredOwn, ...restOwn, ...officialList]
    } else if (ownList.length > 0 && bulkOfficial.length === 0) {
      endpoints = [...ownList, ...regularOfficial]
    } else if (ownList.length > 0) {
      endpoints = [...bulkOfficial, ...ownList, ...regularOfficial]
    } else {
      endpoints = officialList
    }
    // The node picked on this computer goes before the bulk ones too, while it is well.
    const picked =
      pref.kind === 'official' ? this.officialUrlForId(pref.id, ranked, client.main) : null
    if (
      picked !== null &&
      !client.regions?.isDrained?.(picked) &&
      !client.regions?.isCoolingDown?.(picked)
    ) {
      endpoints = [
        ...endpoints.filter((entry) => entry.url === picked),
        ...endpoints.filter((entry) => entry.url !== picked),
      ]
    }

    return this.relayVia(relay.id, token, endpoints, drained)
  }

  /** 判断中继 URL 是否指向官方保底主中继（`relay.main`）。 */
  private isMainOfficialRelay(url: string): boolean {
    const main = this.options.relay?.main
    if (!main) return false
    const mainOrigin = relayOrigin(main)
    return mainOrigin !== null && relayOrigin(url) === mainOrigin
  }

  /** 判断官方中继 origin 是否属于 `bulk: true` 大流量节点。 */
  private isBulkOfficialRelay(url: string, hostId: string): boolean {
    const regions = this.options.relay?.regions
    if (!regions) return false
    if (regions.regionBulk?.(url)) return true
    if (regions.rankedForData?.(hostId)?.regions.some((r) => r.url === url && r.bulk === true)) {
      return true
    }
    if (regions.ranked(hostId)?.some((r) => r.url === url && r.bulk === true)) return true
    if (regions.activeRegions?.().some((r) => r.url === url && r.bulk === true)) return true
    return false
  }

  /**
   * 为指定主机拨号建立一条独立的 `role: 'data'` Noise_IK 连接并完成 welcome 验证。
   * 选路优先级：SSH > 直连地址（优先窗口） > 官方 `bulk` 中继 / 自建中继 > 常规官方中继（触发温和限速）。
   */
  private async dialDataLane(
    hostId: string,
    signal: AbortSignal,
    dialOptions?: DialDataLaneOptions,
  ): Promise<DialedDataLane> {
    if (this.stopped) {
      throw new PortRequestError({ code: 'unavailable', message: 'Host client is stopped' })
    }
    const host = this.options.hosts.get(hostId)
    if (!host || host.removed) {
      throw new PortRequestError({ code: 'not_found', message: `Host ${hostId} is not known` })
    }
    if (foldedHost(host, this.account())) {
      throw new PortRequestError({
        code: 'forbidden',
        message: `Host ${hostId} belongs to another account`,
      })
    }
    if (this.links.get(hostId)?.disconnected) {
      throw new PortRequestError({
        code: 'unavailable',
        message: `The user disconnected host ${hostId}`,
      })
    }
    const hostKey = publicKeyBytes(host.publicKey)
    if (!hostKey) {
      throw new PortRequestError({ code: 'invalid_params', message: 'Invalid host public key' })
    }

    let alreadyDrained = false
    const drainListeners = new Set<() => void>()
    const onRelayDrained: RegionDrained = () => {
      // 不立即强拆已有长流：仅标记该数据面进入排空态，后续新流立刻走健康节点。
      alreadyDrained = true
      for (const listener of [...drainListeners]) listener()
    }

    const relayPolicy = resolveDataLaneRelayPolicy(dialOptions)
    const hello: Hello = { ...this.hello(), role: 'data' }
    const { leg } = dialOptions ?? {}
    const route = host.ssh ?? null
    const wslRoute = !route ? (host.wsl ?? null) : null
    if (leg && leg !== 'direct' && (route || wslRoute)) {
      throw new PortRequestError({
        code: 'host_offline',
        message: `Host ${hostId} is reached through its tunnel alone`,
      })
    }
    const forward = route ? new SshForward(this.ssh, route) : null
    const wslForward = wslRoute
      ? new WslForward(this.wsl, wslRoute.distro, this.options.onWslPid)
      : null
    const rawRelay =
      route || wslRoute
        ? null
        : this.dataRelayRoute(host.relay, hostId, onRelayDrained, { relayPolicy })
    const addresses = route
      ? [{ host: SSH_LOOPBACK, port: route.port }]
      : wslRoute
        ? [{ host: SSH_LOOPBACK, port: wslRoute.port }]
        : dialOptions?.relayOnly || (leg && leg !== 'direct')
          ? []
          : host.addresses
    const link = this.links.get(hostId) ?? null
    if (leg === 'p2p') await link?.connected(signal)
    const linkInfo = link?.routeInfo() ?? null
    const isRemoteDesktopOrdered = relayPolicy === 'no-community' || relayPolicy === 'no-official'
    const canTryP2p =
      !route &&
      !wslRoute &&
      !dialOptions?.relayOnly &&
      isRemoteDesktopOrdered &&
      link !== null &&
      linkInfo !== null &&
      linkInfo.online &&
      linkInfo.supportsP2p &&
      (this.options.peers?.() ?? null) !== null

    const finishLane = async (channel: DeviceChannel, via: Via): Promise<DialedDataLane> => {
      const viaCloudRelay = 'relay' in via && !via.own
      const cloudGroup = viaCloudRelay ? this.cloudRelayGroup(via.relay, hostId) : null
      const viaMainRelay = cloudGroup === 'main'
      const viaCommunityRelay = cloudGroup === 'community'
      if (relayPolicy === 'no-official' && viaCloudRelay) {
        channel.close()
        throw new PortRequestError({
          ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
          data: { officialRelayRestricted: true, p2pReason: 'unsupported' },
        })
      }
      if (relayPolicy === 'no-community' && (viaCommunityRelay || viaMainRelay)) {
        channel.close()
        throw new PortRequestError({
          ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
          data: { officialRelayRestricted: true, p2pReason: 'unsupported' },
        })
      }
      if (relayPolicy === 'no-main' && viaMainRelay) {
        channel.close()
        throw new PortRequestError(portError('restricted', 'remoteDesktop.mainRelayRestricted'))
      }

      let welcome: Welcome
      try {
        welcome = await waitDataLaneWelcome(channel, WELCOME_TIMEOUT_MS, signal)
      } catch (error) {
        channel.close()
        throw error
      }

      if (!welcome.features.includes(DATA_LANE_FEATURE)) {
        channel.close()
        throw new PortRequestError({
          code: 'unavailable',
          message: `Host ${hostId} does not support data lanes`,
        })
      }

      const rateLimited =
        viaCloudRelay &&
        cloudGroup !== 'official' &&
        'relay' in via &&
        !this.isBulkOfficialRelay(via.relay, hostId)
      const routeKind = classifyRouteKind(via, {
        ssh: Boolean(route),
        onCloudRelay: viaCloudRelay,
        cloudGroup,
      })

      return {
        channel,
        via,
        viaOfficialRelay: viaCloudRelay,
        viaCommunityRelay,
        viaMainRelay,
        routeKind,
        welcome,
        rateLimited,
        alreadyDrained,
        onDrained: (listener) => {
          drainListeners.add(listener)
          return () => {
            drainListeners.delete(listener)
          }
        },
      }
    }

    const tryP2pDataLane = async (): Promise<DialedDataLane> => {
      if (!link || !canTryP2p) {
        throw new PortRequestError({
          ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
          data: {
            officialRelayRestricted: true,
            p2pReason: linkInfo?.online ? 'unsupported' : 'closed',
          },
        })
      }
      let transport: Transport
      try {
        ;({ transport } = await link.openP2pDataTransport(signal, {
          bypassBackoff: dialOptions?.bypassP2pBackoff,
          newPeer: dialOptions?.newPeer,
        }))
      } catch (error) {
        if (signal.aborted) {
          const abortErr = new Error('Data lane dial aborted')
          abortErr.name = 'AbortError'
          throw abortErr
        }
        const p2pReason: P2pFailureReason =
          error instanceof P2pPunchError ? error.reason : 'ice_failed'
        const retryAfterMs = (error as { retryAfterMs?: number } | null)?.retryAfterMs
        throw new PortRequestError({
          ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
          data: {
            officialRelayRestricted: true,
            p2pReason,
            ...(typeof retryAfterMs === 'number' && retryAfterMs > 0 ? { retryAfterMs } : {}),
          },
        })
      }

      let timer: ReturnType<typeof setTimeout> | undefined
      const onAbort = (): void => transport.close()
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        timer = setTimeout(() => transport.close(), this.timeoutMs)
        const { opened } = await startDeviceChannel({
          transport,
          hostKey,
          key: this.options.key,
          hello: null,
        })
        const channel = await opened
        clearTimeout(timer)
        timer = undefined
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) {
          channel.close()
          const abortErr = new Error('Data lane dial aborted')
          abortErr.name = 'AbortError'
          throw abortErr
        }
        channel.send(hello).catch(() => channel.close())
        return await finishLane(channel, { peer: true })
      } catch (error) {
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        transport.close()
        if (error instanceof PortRequestError || (error as Error)?.name === 'AbortError') {
          throw error
        }
        throw new PortRequestError({
          ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
          data: { officialRelayRestricted: true, p2pReason: 'ice_failed' },
        })
      }
    }

    let connectFn: Connect = forward?.connect ?? wslForward?.connect ?? this.connect
    let relayFn: RelayRoute | null = typeof rawRelay === 'function' ? rawRelay : null

    // Remote Desktop strict staged order:
    // 1. Direct / SSH -> 2. P2P NAT Traversal -> 3. Allowed relays (own & official ONLY, in chain order).
    // A handshake that ends is no refusal there. The host takes this key for its session, while ssh
    // that does not get through ends one, and so does a proxy here that takes every connection.
    if (isRemoteDesktopOrdered && !route && !wslRoute) {
      // Stage 1: Direct LAN / WAN addresses first.
      if (addresses.length > 0) {
        const directTimeoutMs =
          !leg && (canTryP2p || relayFn !== null) ? Math.min(this.timeoutMs, 1_500) : this.timeoutMs
        const directResult = await dial({
          addresses,
          connect: connectFn,
          relay: null,
          start: (transport) =>
            startDeviceChannel({ transport, hostKey, key: this.options.key, hello: null }),
          hello,
          timeoutMs: directTimeoutMs,
          signal,
        })
        if (directResult.kind === 'aborted') {
          const error = new Error('Data lane dial aborted')
          error.name = 'AbortError'
          throw error
        }
        if (directResult.kind === 'open') {
          return finishLane(directResult.channel, directResult.via)
        }
      }

      if (leg === 'direct') {
        throw new PortRequestError({
          code: 'host_offline',
          message: `Host ${hostId} answers at no address of its own`,
        })
      }

      // Stage 2: WebRTC P2P NAT Traversal.
      if (leg === 'p2p') return tryP2pDataLane()
      let p2pError: unknown = null
      if (canTryP2p) {
        try {
          return await tryP2pDataLane()
        } catch (error) {
          if (
            signal.aborted ||
            (error as Error)?.name === 'AbortError' ||
            (error instanceof PortRequestError && error.code !== 'restricted')
          )
            throw error
          p2pError = error
        }
      }

      // Stage 3: Permitted relays (`own-relay` & `official-relay` ONLY) in effective chain order.
      if (relayFn) {
        const relayResult = await dial({
          addresses: [],
          connect: connectFn,
          relay: relayFn,
          start: (transport) =>
            startDeviceChannel({ transport, hostKey, key: this.options.key, hello: null }),
          hello,
          timeoutMs: this.timeoutMs,
          signal,
        })
        if (relayResult.kind === 'aborted') {
          const error = new Error('Data lane dial aborted')
          error.name = 'AbortError'
          throw error
        }
        if (relayResult.kind === 'open') {
          return finishLane(relayResult.channel, relayResult.via)
        }
        const problem = relayResult.kind === 'unreachable' ? relayResult.relay : undefined
        if (problem === 'wrong_account')
          throw new PortRequestError({ code: 'forbidden', message: 'Relay refused the account' })
        if (p2pError) throw p2pError
        throw new PortRequestError({
          code: 'host_offline',
          message: problem
            ? `Could not open data lane to host ${hostId}: ${problem}`
            : `Host ${hostId} is unreachable for data lane`,
        })
      }

      if (p2pError) throw p2pError
      if (rawRelay === 'official_relay_restricted') {
        return tryP2pDataLane()
      }
      if (rawRelay === 'main_relay_restricted') {
        throw new PortRequestError(portError('restricted', 'remoteDesktop.mainRelayRestricted'))
      }
      const problem = typeof rawRelay === 'string' ? rawRelay : undefined
      throw new PortRequestError({
        code: problem === 'wrong_account' ? 'forbidden' : 'host_offline',
        message: problem
          ? `Could not open data lane to host ${hostId}: ${problem}`
          : `Host ${hostId} is unreachable for data lane`,
      })
    }

    if (addresses.length === 0 && rawRelay === 'main_relay_restricted') {
      throw new PortRequestError(portError('restricted', 'remoteDesktop.mainRelayRestricted'))
    }
    if (addresses.length === 0 && rawRelay === 'official_relay_restricted') {
      return tryP2pDataLane()
    }

    const directTimeoutMs = route
      ? this.sshTimeoutMs
      : wslRoute
        ? this.wslTimeoutMs
        : this.timeoutMs

    // When both direct addresses and relays exist, give direct a short head start.
    if (!route && !wslRoute && addresses.length > 0 && relayFn) {
      const headStartMs = this.options.dataLaneDirectHeadStartMs ?? DATA_LANE_DIRECT_HEAD_START_MS
      let pendingDirect = addresses.length
      let resolveAllDirectFailed!: () => void
      const allDirectFailed = new Promise<void>((resolve) => {
        resolveAllDirectFailed = resolve
      })
      const baseConnect = connectFn
      connectFn = async (address, connectSignal) => {
        try {
          return await baseConnect(address, connectSignal)
        } catch (error) {
          pendingDirect--
          if (pendingDirect <= 0) resolveAllDirectFailed()
          throw error
        }
      }
      const baseRelay = relayFn
      relayFn = async (relaySignal) => {
        if (headStartMs > 0) {
          await waitHeadStart(headStartMs, allDirectFailed, relaySignal)
        }
        return baseRelay(relaySignal)
      }
    }

    const result = await dial({
      addresses,
      connect: connectFn,
      relay: relayFn,
      start: (transport) =>
        startDeviceChannel({ transport, hostKey, key: this.options.key, hello: null }),
      hello,
      timeoutMs: directTimeoutMs,
      signal,
    })

    if (result.kind === 'aborted') {
      const error = new Error('Data lane dial aborted')
      error.name = 'AbortError'
      throw error
    }
    if (result.kind === 'dropped' && !isRemoteDesktopOrdered) {
      throw new PortRequestError({
        code: 'forbidden',
        message: `Host ${hostId} refused the data lane handshake`,
      })
    }
    if (result.kind !== 'open') {
      if (rawRelay === 'main_relay_restricted') {
        throw new PortRequestError(portError('restricted', 'remoteDesktop.mainRelayRestricted'))
      }
      const missed = result.kind === 'unreachable' ? result.relay : undefined
      const problem = missed ?? (typeof rawRelay === 'string' ? rawRelay : undefined)
      throw new PortRequestError({
        code: problem === 'wrong_account' ? 'forbidden' : 'host_offline',
        message: problem
          ? `Could not open data lane to host ${hostId}: ${problem}`
          : `Host ${hostId} is unreachable for data lane`,
      })
    }

    return finishLane(result.channel, result.via)
  }

  /** A pairing's welcomed session becomes its host's connection. */
  adopt(host: KnownHost, session: HostSession, wslKeepalive?: WslKeepalive | null): HostStatus {
    if (this.stopped) {
      session.close()
      wslKeepalive?.stop()
      return this.status(host)
    }
    const link = this.linkFor(host.id)
    link.adopt(session, wslKeepalive)
    this.options.changed()
    return this.status(this.options.hosts.get(host.id) ?? host)
  }

  ended(pairing: { pairId: number }): void {
    this.pairings.delete(pairing.pairId)
  }

  private linkFor(id: string): HostLink {
    let link = this.links.get(id)
    if (!link) {
      link = new HostLink(this, id)
      this.links.set(id, link)
    }
    return link
  }

  private status(host: KnownHost): HostStatus {
    const fallback: HostConnection = host.removed
      ? { state: 'stopped', reason: 'removed' }
      : { state: 'offline' }
    return { ...host, connection: this.links.get(host.id)?.timedConnection() ?? fallback }
  }
}

/** 单次为未登录 daemon 代签发并挂载账号凭证的最终结果。 */
type DaemonAttachOutcome =
  | { kind: 'attached'; account: string; clientId: string }
  | { kind: 'already_signed_in'; account: string; clientId?: string }
  | { kind: 'other_account'; accountId: string | null }
  | { kind: 'device_limit'; detail?: string }
  | { kind: 'stale' | 'failed' | 'request_revoked' | 'conflict' | 'unconfirmed' }

/** 校验并解析 daemon 对 `account.attach` 的返回值。 */
function parseAccountAttachResult(value: unknown): AccountAttachResult | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { status, accountId, clientId } = value as Record<string, unknown>
  if (
    status !== 'attached' &&
    status !== 'already_signed_in' &&
    status !== 'other_account' &&
    status !== 'unsupported'
  ) {
    return null
  }
  if (accountId !== null && !isAccountId(accountId)) return null
  if (clientId !== null && !isClientId(clientId)) return null
  return { status, accountId, clientId }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return waitHeadStart(ms, new Promise<void>(() => {}), signal)
}

/** Rejects once `signal` is aborted, beside something that does not end with it by itself. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const end = (): void => reject(new Error('Aborted'))
    if (signal.aborted) end()
    else signal.addEventListener('abort', end, { once: true })
  })
}

/** 等待直连优先窗口：直连全部失败或窗口超时后立即放行中继拨号；取消信号中止时立即拒绝。 */
function waitHeadStart(
  ms: number,
  allDirectFailed: Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      const error = new Error('Dialing is over')
      error.name = 'AbortError'
      return reject(error)
    }
    let done = false
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const finish = (): void => {
      if (done) return
      done = true
      cleanup()
      resolve()
    }
    const onAbort = (): void => {
      if (done) return
      done = true
      cleanup()
      const error = new Error('Dialing is over')
      error.name = 'AbortError'
      reject(error)
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', onAbort, { once: true })
    void allDirectFailed.then(finish)
  })
}

/** 等待主机响应数据面 `hello` 的 `welcome` 帧；若收到 `closing`、超时或断连则以规范错误拒绝。 */
function waitDataLaneWelcome(
  channel: DeviceChannel,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<Welcome> {
  return new Promise<Welcome>((resolve, reject) => {
    if (signal.aborted) {
      const error = new Error('Data lane dial aborted')
      error.name = 'AbortError'
      return reject(error)
    }
    let settled = false
    let closingReason: ClosingReason | null = null
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const succeed = (welcome: Welcome): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(welcome)
    }
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onAbort = (): void => {
      const error = new Error('Data lane dial aborted')
      error.name = 'AbortError'
      fail(error)
    }
    const timer = setTimeout(() => {
      fail(
        new PortRequestError({
          code: 'timeout',
          message: 'Timed out waiting for data lane welcome',
        }),
      )
    }, timeoutMs)

    signal.addEventListener('abort', onAbort, { once: true })
    channel.onMessage((value) => {
      if (settled) return
      const closing = parseClosing(value)
      if (closing) {
        closingReason = closing.reason
        fail(
          new PortRequestError({
            code:
              closing.reason === 'removed' || closing.reason === 'other_account'
                ? 'forbidden'
                : 'unavailable',
            message: `Host closed data lane: ${closing.reason}`,
          }),
        )
        return
      }
      const welcome = parseWelcome(value)
      if (!welcome) {
        fail(
          new PortRequestError({
            code: 'unavailable',
            message: 'Host answered data lane hello with an invalid welcome',
          }),
        )
        return
      }
      succeed(welcome)
    })
    void channel.closed.then(() => {
      if (settled) return
      fail(
        new PortRequestError({
          code:
            closingReason === 'removed' || closingReason === 'other_account'
              ? 'forbidden'
              : 'host_offline',
          message: closingReason
            ? `Host closed data lane: ${closingReason}`
            : 'Data lane closed before welcome',
        }),
      )
    })
  })
}

/**
 * Returns the relay restriction policy for a Data Lane target.
 * `sh.kettu.remote-desktop` blocks `community-relay` and `main-relay` (`'no-community'`) while
 * allowing `lan-direct`, `direct`, `ssh`, `p2p`, `own-relay`, and paid `official-relay`.
 */
export function dataLaneRelayPolicy(target: LaneTarget): DataLaneRelayPolicy {
  if (target.kind === 'plugin' && target.pluginId === REMOTE_DESKTOP_ID) {
    return 'no-community'
  }
  return 'any'
}

/**
 * Returns true when a Data Lane target must never traverse the official primary fallback relay
 * (continuous video streaming targets such as `sh.kettu.remote-desktop`).
 */
export function disallowsMainOfficialRelay(target: LaneTarget): boolean {
  return dataLaneRelayPolicy(target) !== 'any'
}

export interface OpenRdRelayOptions {
  viewerId: string
  signal: AbortSignal
  /** Nothing reaches the relay before this says yes. */
  allowed(nodeName: string, signal: AbortSignal): Promise<boolean>
  /** The picture ran through a relay until now, and goes on through that one. */
  comesBack: boolean
  /** Notes for the log how far it got by now. */
  reached(step: string): void
}

interface JoinedRdRelay {
  lane: ClientDataLane
  /** What the relay said as it ended the connection. */
  left: { why: RdRelayReason | null; hostGone: boolean }
  /** The connection the host was asked over. */
  session: HostSession
}

/** A connection to a host through a relay marked for Remote Desktop. */
export interface RdRelayPath {
  lane: ClientDataLane
  nodeName: string
  /** Why the relay ended it, where it said so. */
  problem(): RemoteDesktopViewerError | null
  /**
   * Whether it ended because the host left the relay by itself: it still answers on the connection
   * it was asked over. On a later one it may be an older host, whose pictures end with the first.
   */
  hostLeft(): Promise<boolean>
}

/** Live Control Lane capability and route metadata for a known host. */
export interface HostRouteInfo {
  online: boolean
  supportsDataLane: boolean
  supportsP2p: boolean
  onOfficialRelay: boolean
  onBlockedRdRelay: boolean
  routeKind: DataLaneRouteKind | null
  /** The last punch to it came to nothing, on the network this computer is still on. */
  punchFailed?: boolean
  /** It gives a viewer that comes back what its owner allows, which may be nothing. */
  readsReplaces?: boolean
}

/** Classifies an established Control or Data Lane transport path into a `DataLaneRouteKind`. */
export function classifyRouteKind(
  via: Via,
  options: {
    ssh: boolean
    onCloudRelay: boolean
    cloudGroup: RelayGroup | 'main' | null
  },
): DataLaneRouteKind {
  if (options.ssh) return 'ssh'
  if ('peer' in via) return 'p2p'
  if ('relay' in via) {
    if (!options.onCloudRelay) return 'own-relay'
    if (options.cloudGroup === 'main') return 'main-relay'
    if (options.cloudGroup === 'community') return 'community-relay'
    return 'official-relay'
  }
  return isLocalHost(via.address.host) ? 'lan-direct' : 'direct'
}
