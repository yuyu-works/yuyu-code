import type { PairedDevice } from './remote/device'
import type { DeviceSessionReport } from './remote/sessions'
import type { DirectAddress } from './remote/protocol'
import type { RelayConnection, RelayRegionStatus, RelayStatus } from './remote/relay-host'
import type { NodeTokens, RelayGroup, RelayRoutingMode } from './remote/relay'
import type { RelayDeadline, RelayGrant } from './remote/relay-time'

/** A self-hosted relay entry handed to remote-host with its isolated access key. */
export interface OwnRelayInit {
  id?: string
  name?: string | null
  url: string
  pin: string | null
  /** The relay's access key. Never logged. */
  key: string
}

/** What the remote host starts the relay with. */
export interface RelayInit {
  /** The main relay's origin, which lists the regions. */
  url: string
  /** Whether any cloud relay pool (official or community) is enabled. */
  enabled: boolean
  /** Whether the paid official relay pool is enabled on this host. */
  officialEnabled?: boolean
  /** Whether the community relay pool is enabled on this host. */
  communityEnabled?: boolean
  /** Cloud relay groups entitled by the signed-in account. */
  relayGroups?: RelayGroup[]
  /** Host routing mode (`'priority'` or `'auto'`). */
  mode?: RelayRoutingMode
  /** Host routing slot priority order (`'official'`, `'community'`, `'own:<id>'`). */
  order?: string[]
  /**
   * The 32-byte Ed25519 seed the host signs in with, in base64; absent while remote access is
   * off. Never logged.
   */
  key?: string
  /** The account's access token; null while this computer is not signed in. Never logged. */
  token: string | null
  /**
   * The relay token the relays get in the access token's place, once the main relay takes them;
   * null or absent before. Never logged.
   */
  relayToken?: string | null
  /** Same-machine deadlines for the relay token, absent from older parents. */
  relayDeadline?: RelayDeadline
  /** Preserve a refusal across a child restart while individual node grants remain usable. */
  accessRefused?: boolean
  ordinary?: RelayGrant
  /** What each listed node gets instead, by region id. Never logged. */
  nodeTokens?: NodeTokens
  /** Whether nodes other people share are passed over. */
  officialOnly?: boolean
  /** Legacy primary self-hosted relay; null or absent for none. */
  own?: OwnRelayInit | null
  /** All enabled self-hosted relays in host priority order, each with its own access key. */
  owns?: OwnRelayInit[]
  /** Applies to local registrations and to self-hosted routes advertised by paired hosts. */
  allowedRelayOrigins?: string[]
  /** Explicit host-selected official relay region ids, or null/absent for automatic selection. */
  regions?: string[] | null
  /** Serialized client-side relay preference (`'auto'`, `'official:<id>'`, or `'own:<origin>'`). */
  preference?: string
}

/** What the remote host reports to main, for Settings. */
export interface RemoteHostStatus {
  /** The host's X25519 public key, in base64, for pairing codes. */
  publicKey: string
  plainTextKey: boolean
  devices: PairedDevice[]
  /** The ids of the devices with a session open now. */
  online: string[]
  /** Each connected device's session: its path, relay, round trip and standby. */
  sessions?: DeviceSessionReport[]
  /**
   * Connections refused since the remote host started: at their first message, or by the limits
   * on direct connections' handshakes.
   */
  refused: number
  direct: DirectStatus
  /**
   * The port channels from SSH reach, on 127.0.0.1 alone; null when none could listen. Absent
   * in the desktop app.
   */
  sshPort?: number | null
  /** Combined cloud relays the host signs in to and how each is doing. */
  relays: RelayStatus[]
  /** Paid official-tier relay connections when enabled and entitled. */
  officialRelays?: RelayStatus[]
  /** Community-tier and fallback main relay connections when enabled. */
  communityRelays?: RelayStatus[]
  /** Every usable cloud region from the signed list with connection state and measured RTT. */
  availableRelays?: RelayRegionStatus[]
  /** Legacy primary self-hosted relay status, kept for backward compatibility. */
  ownRelay?: OwnRelayStatus
  /** All enabled self-hosted relays with their live status, version, RTT, and features. */
  ownRelays?: OwnRelayStatus[]
}

/** Live status of one self-hosted relay reported by the remote host. */
export interface OwnRelayStatus {
  id?: string
  name?: string | null
  url?: string
  pinned?: boolean
  /** The relay program's version, null until it says. */
  version: string | null
  /** The host's round trip to it in milliseconds, null before the first. */
  rtt: number | null
  /** It serves the web client, which a browser pairs on. */
  web: boolean
  /** Independent connection state of the own relay socket. */
  connection?: RelayConnection
  /** Discovered features from `GET /v1`, when known. */
  features?: string[]
}

/** Direct connections, as the remote host runs them. */
export type DirectStatus =
  | { state: 'off' }
  /**
   * `port` is open on every interface, or on the addresses in `on` alone when the owner picked
   * where to listen; `addresses` are what devices are told, the owner's first. `unavailable` says
   * which of the picked ones it is not open on now.
   */
  | {
      state: 'listening'
      port: number
      addresses: DirectAddress[]
      on?: string[]
      unavailable?: DirectUnavailable[]
    }
  /** The port is open nowhere. Picked interfaces and addresses are tried again by themselves. */
  | {
      state: 'failed'
      port: number
      reason: DirectUnavailable['reason']
      unavailable?: DirectUnavailable[]
    }

/** A picked interface or address direct connections do not listen on, and why. */
export interface DirectUnavailable {
  /** As the owner types it: an address, or an interface's name. */
  target: string
  /** `address_missing`: the computer does not have it now. */
  reason: 'port_in_use' | 'not_permitted' | 'address_missing' | 'other'
}
