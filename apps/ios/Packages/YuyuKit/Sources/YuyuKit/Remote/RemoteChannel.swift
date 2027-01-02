import Foundation
import Synchronization
import os

/// The device's line to one host over its direct addresses and the Kettu relay: the Noise
/// handshake as the initiator, the hello and the host's welcome, then the host protocol as a
/// window's port carries it, `request` out and `response`, `error` and `event` in.
///
/// Each round tries every direct address and, for a host on the relay while this device is signed
/// in, the host's relays, all at once; the first handshake to finish carries the connection, and
/// when it drops the next round tries them all again. Each welcome replaces the host's addresses
/// and relays, which the channel keeps.
///
/// Once connected, it keeps the session on the fastest path, as the hosts' `paths.ts` ranks them by
/// measured round trips: in the foreground it tries the other paths to a finished handshake on a
/// network change, on coming back, a moment after a welcome on the relay, when the host sends new
/// addresses or regions and when the current path slows, and moves the session to one clearly
/// faster, resumed as after a drop but with no drop to show. Leaving the relay for a host that
/// keeps a standby, the relay connection stays open as the session's standby, carrying only pings,
/// and takes the session over at once when the path it moved to fails; a session that starts on
/// a path without a relay joins one. A move that gets no welcome leaves the session where it was,
/// since the system does not say when local network access is denied.
///
/// A channel made from a known host connects with Noise IK. One made from a pairing code pairs on
/// its first connection: Noise IKpsk1 with the code's secret, a hello that adds the device's name
/// and model, and the welcome once the host's owner adds the device. From then on it is that
/// host's channel, and every later connection is IK.
///
/// It connects once `messages()` or `pair()` is first called. In the foreground it reconnects with
/// backoff whenever the connection drops; in the background it waits for the foreground. A drop in
/// the background or just after coming back, which the host keeps the session through, stays out of
/// sight for a moment: the state stays connected while the session resumes, as when it moves, and
/// shows as reconnecting only when it takes longer or a round fails. Requests
/// made while it connects wait for the connection, as a window's do; those in flight when it drops
/// fail with `host_restarted`, unless the host keeps the device session.
///
/// A host of version 2 keeps the device session for a while after a drop: the channel counts and
/// acknowledges what the host sends, names its count and the welcome's token in the next hello,
/// keeps what is in flight, and sends again the requests the host did not read. From version 3 it
/// pings a host it has not heard from for a while, and ends a connection that stays silent after
/// a ping, as when the host hangs or its computer sleeps, so the next one resumes the session.
///
/// Binary values go as byte streams: a request's `JSONValue.bytes` are uploaded first, each named
/// in its place as `{"$stream": id}`, and a result's `{"$stream": id, "size": n}` are read from
/// the streams that follow it before the request resolves.
public actor RemoteChannel: HostChannel {
  public typealias Connect = @Sendable (DirectAddress) async throws -> any Transport

  /// How this device reaches hosts through the Kettu relay.
  public struct RelayAccess: Sendable {
    /// The main relay's origin, asked for every host on the relay. The token goes only to relays
    /// `Relay.isTrusted` takes under it and to the regions of a verified list, whatever a code or
    /// a host names.
    public var main: String
    /// What this device gives the relays, or nil when signed out or the service did not answer.
    /// A token a relay just refused is refreshed rather than given again.
    public var token: @Sendable (_ refused: String?) async -> String?
    /// The current sign-in, when available independently of the token provider.
    public var account: (@Sendable () -> String?)?
    var canUseOfficial: Bool { allowed() && (account == nil || account?() != nil) }
    /// Opens a socket to a relay, through the pin of a region at an IP address.
    public var open: @Sendable (URL, _ pin: String?) throws -> any RelaySocket
    /// Company rules can change after the socket opens, including when the user signs in.
    let recheckOwnRelay: (@Sendable (URL) throws -> Void)?
    let companySockets: CompanyRelaySockets?

    public func recheckCompanyRelays() { companySockets?.recheck() }

    /// The relay regions: the host's ranked by the whole path, and this device's fastest told to
    /// it. Without them, the relays a welcome names in their order.
    public var regions: RelayRegionService?
    /// How long a relay has to join before the next one is asked too.
    public var stagger: Duration = Relay.stagger
    /// Whether this device may use the relay now; off, it reaches hosts directly alone, as on
    /// the user's own network or VPN.
    public var allowed: @Sendable () -> Bool
    /// How a remote desktop reaches the node it was granted.
    var node = RDRelayDial.System()

    public init(
      main: String = Relay.main, token: @escaping @Sendable (_ refused: String?) async -> String?,
      account: (@Sendable () -> String?)? = nil, regions: RelayRegionService? = nil,
      allowed: @escaping @Sendable () -> Bool = { true },
      recheckOwnRelay: (@Sendable (URL) throws -> Void)? = nil,
      open: @escaping @Sendable (URL, _ pin: String?) throws -> any RelaySocket = {
        URLSessionRelaySocket(url: $0, pin: $1)
      }
    ) {
      self.main = main
      self.token = token
      self.account = account
      self.regions = regions
      self.allowed = allowed
      self.recheckOwnRelay = recheckOwnRelay
      self.companySockets = recheckOwnRelay == nil ? nil : CompanyRelaySockets()
      self.open = open
    }
  }

  /// Snapshot of connection parameters needed by `ClientDataLane` to dial an independent `role: "data"` lane.
  public struct DataLaneContext: Sendable {
    public let host: KnownHost
    public let client: ClientInfo
    public let deviceKey: @Sendable () throws -> NoiseKeyPair
    public let addresses: [DirectAddress]
    public let connect: Connect
    public let relay: RelayAccess?
    public let ownRelay: RelayEndpoint?
    /// All enabled self-hosted relays for this host in priority order (`sendsToken: false`).
    public let ownRelays: [RelayEndpoint]
    /// Relays permitted for Remote Desktop Data Lanes (self-hosted and paid Official Relay Pro
    /// ONLY; strictly excludes Community Sponsored Pool and primary fallback main relay).
    public let allowedRdRelays: [RelayEndpoint]
    /// Effective relay dialing mode for permitted Remote Desktop relays.
    public let rdRelayMode: RelayRoutingMode
    public let currentReach: HostReach?
    public let isOnOfficialRelay: Bool
    /// Whether the Control Lane is currently on a relay tier blocked for Remote Desktop
    /// (Community Sponsored Pool or primary fallback main relay). False on direct, self-hosted,
    /// and paid Official Relay (Pro).
    public let isOnBlockedRdRelay: Bool
    let controlConnection: Int
    public let hostFeatures: Set<String>
    public let hasLocalPeers: Bool
    public let isConnected: Bool
    /// The clock a desktop's ways are tried by.
    let clock: RemoteDesktopWatchdogClock
    /// The turn of the network it was made in, and whether the last punch in it came to nothing.
    let network: Int
    let punchFailed: Bool

    public var supportsDataLane: Bool { hostFeatures.contains(dataLaneFeature) }
    var readsReplaces: Bool { hostFeatures.contains(desktopReplacesFeature) }
    public var supportsP2p: Bool {
      hasLocalPeers && (hostFeatures.contains(P2PConstants.dataFeature) || hostFeatures.contains(P2PConstants.feature))
    }
  }

  /// One round's way to the host through the relay.
  private typealias RelayRoute = @Sendable () async throws -> (any Transport, HostReach)

  public struct Timing: Sendable {
    var attach: Duration = .seconds(15)
    /// Opening can load imported history from an agent. Refreshing an existing watch only reads state.
    var sessionOpen: Duration = .seconds(120)
    var sessionSnapshot: Duration = .seconds(60)
    /// How long one round may take, from trying the addresses to the host's welcome. While
    /// pairing it covers only the handshake, since the host's owner may take a while to answer.
    /// What the relay has to wait for its token is not counted, except while pairing.
    public var attempt: Duration = .seconds(10)
    /// How long pairing keeps trying the code's addresses before no handshake means unreachable.
    public var pairing: Duration = .seconds(15)
    /// How long a dropped connection shows as reconnecting before it shows as unreachable, what
    /// the relay waits for its token aside.
    public var reconnecting: Duration = .seconds(5)
    /// The wait after the first failed round, doubled after each one up to `maxBackoff`.
    public var backoff: Duration = .seconds(1)
    public var maxBackoff: Duration = .seconds(30)
    /// How long a host of version 2 keeps the device session after its connection drops.
    public var resume: Duration = .seconds(60)
    /// The same for a drop while the app is in the background, as the hosts keep it from then on.
    public var backgroundResume: Duration = .seconds(300)
    /// How long an acknowledgement waits for more messages to cover.
    public var ack: Duration = .milliseconds(20)
    /// How long a connection to a host of version 3 hears nothing before the channel pings.
    public var quiet: Duration = .seconds(10)
    /// How long the channel then waits for anything before it ends the connection.
    public var answer: Duration = .seconds(5)
    /// The same two while a request waits for its answer on a direct path, so a connection that
    /// stalled under it is noticed within seconds.
    public var waitingQuiet: Duration = .seconds(2)
    public var waitingAnswer: Duration = .seconds(3)
    /// Two-tier waiting-for-request-answer keepalive on relay sessions: ping after 3s quiet,
    /// trigger a non-destructive background path compare at +2s (5s total), and hard disconnect at
    /// +12s (15s total): a line that loses packets mostly comes back by itself within that.
    public var relayWaitingQuiet: Duration = .seconds(3)
    public var relayWaitingEarlyCompare: Duration = .seconds(2)
    public var relayWaitingAnswer: Duration = .seconds(12)
    /// How long a host of version 3 hears nothing from the device before it gives the connection
    /// up: its quiet spell, 15 s, and the answer it then waits for.
    public var hostSilence: Duration = .seconds(20)
    /// How long after a welcome on the relay, or the host's new addresses or regions, the paths are
    /// compared.
    public var compareAfter: Duration = .seconds(3)
    /// The least time from one comparison to the next that slow pings ask for.
    public var slowCompareGap: Duration = CompareSchedule.slowCompareGap
    var worseCompareGap: Duration = CompareSchedule.worseCompareGap
    /// How long after a comparison the paths it left in doubt are tried again.
    public var compareAgain: Duration = .seconds(10)
    /// How long a path tried beside the session's has to finish its handshake.
    public var probe: Duration = .seconds(4)
    /// How long the standby has to answer its promotion with a welcome.
    public var promote: Duration = .seconds(5)
    /// How long after a standby ended another is joined.
    public var rejoin: Duration = .seconds(10)
    /// How long a drop after coming back to the foreground, or one in the background, stays out of
    /// sight while the session resumes, counted from the later of the two.
    public var returning: Duration = .seconds(2)
    /// Anti-flap cooldown before failing back to a recovered higher-priority relay tier in
    /// priority routing mode (default 60 seconds).
    public var failbackCooldown: Duration = .seconds(60)
    /// The clock the paths' round trips are taken by, which a test may turn itself.
    var now: @Sendable () -> ContinuousClock.Instant = { .now }
    var uploadClock = UploadClock()
    var trialPause: PathTrial.Pause = { try await Task.sleep(for: $0) }
    /// The same for the ways to a desktop.
    var desktop = RemoteDesktopWatchdogClock.continuous

    public init() {}
  }

  private struct Session: Sendable {
    let transport: any Transport
    var channel: NoiseChannel
    /// The account named in this connection's hello, including when it changes roles.
    let account: String?
    /// The official relay policy before this connection was opened or promoted.
    let officialEpoch: Int
    /// The reader may still be unwinding after an account change closed the transport.
    var withdrawn = false
    /// The route this connection reached the host by.
    var reach: HostReach
    /// The protocol version of the welcome.
    var version = 1
    /// What the welcome offers.
    var features: Set<String> = []
    /// How long its handshake took, for a connection a round opened.
    var handshake: Duration?
    /// When the host last answered on it: its welcome, then each pong.
    var answeredAt = ContinuousClock.now
    var intentionalClose = false
    /// A handoff went out, so even a permitted old path may no longer own the session.
    var awaitingRedial = false
    var watchingRelaySince: ContinuousClock.Instant?

    /// The address this connection reached the host at, when it is a direct one.
    var address: DirectAddress? {
      if case .direct(let address) = reach { address } else { nil }
    }
  }

  /// How a connection ended.
  private enum Ending {
    case dropped
    /// The host said it closes, for a reason this side may not know yet; the session ends with it.
    case closing(ClosingReason?)
    /// Another connection took the session over; `held` came on this one meanwhile, unread.
    case moved(held: Data?)
    /// After a move that got no welcome, the host welcomed the session back on this connection.
    case reclaimed(Welcome)

    var isClosing: Bool {
      if case .closing = self { true } else { false }
    }
  }

  private enum Attempt: Sendable {
    case welcomed(Session, Welcome)
    case closing(ClosingReason, account: String?)
    /// No handshake finished; `relay` says why the relay did not reach the host.
    case failed(relay: RelayProblem?)
    /// The host took the connection, then dropped it without answering the handshake.
    case refused
    /// The handshake finished, but the connection ended without a welcome.
    case lost
  }

  /// The first connection of a channel made from a pairing code, until the host's welcome.
  private struct Pairing {
    let secret: Data
    let device: PairingDevice
    /// The code's addresses, kept for the host when its welcome lists none.
    let addresses: [DirectAddress]
    /// The code's relay, kept for the host when its welcome names none.
    let relay: HostRelay?
    var deadline: ContinuousClock.Instant?
    var waiter: CheckedContinuation<KnownHost, any Error>?
    var confirming: (@Sendable (String) -> Void)?
  }

  /// A connection the host welcomed in place of the session's, with the resume it answered.
  private struct Move {
    let session: Session
    let welcome: Welcome
    let resume: ResumeRequest?
  }

  /// A connection past its handshake, not yet greeted, and how long the handshake took.
  private struct Opened: Sendable {
    let transport: any Transport
    let ciphers: NoiseTransportCiphers
    let handshakeHash: Data
    let reach: HostReach
    let rtt: Duration
    let openedAt = ContinuousClock.now
    var trial: AsideConnection?

    var drained: Bool { (transport as? HandoffTransport)?.relay?.isDraining == true }
    var unavailable: Bool { drained || transport.relayWithdrawn }

    func close() {
      if let trial { trial.close() } else { transport.close() }
    }
  }

  /// A path to try beside the session's.
  private struct Candidate: Sendable {
    let open: @Sendable () async throws -> (any Transport, HostReach)
  }

  /// Outcome of probing one candidate path to a finished Noise handshake.
  private enum ProbeResult: Sendable {
    case opened(Opened)
    case failed(reach: HostReach?)
  }

  /// The host dropped the handshake before answering it.
  private struct Refused: Error {}

  /// No route finished a handshake; `relay` says why the relay did not reach the host.
  private struct Missed: Error {
    var relay: RelayProblem?
  }

  /// A request from `request(_:_:)`, until it settles.
  private struct Call {
    let method: String
    let params: JSONValue
    let companyAccount: String?
    let cancellation: OSAllocatedUnfairLock<Bool>
    let pending: Pending
    let shareGate: ShareRequestGate?
    let notificationAnswer: NotificationAnswerScope.Pending?
    let batchAnswer = BatchAnswerScope.active
    /// Said among the messages where its answer starts, for a caller that asked for its place.
    var mark: UUID?
    let asked = ContinuousClock.now
    /// The connection it went out on; nil while it waits for one.
    var connection: Int?
    /// The request itself went out, after its uploads ended.
    var posted = false
    /// Its request's id on the session, once it went out.
    var wire: Int?
    // A welcome can run on the actor before the cancellation handler's cleanup task.
    var cancelled: Bool { followers.isEmpty && cancellation.withLock { $0 } }
    var list: ListAnswers.Read?
    var unconditional = false
    var leader: Int?
    var followers: Set<Int> = []
    /// Its uploads, given up when it ends before its request goes out.
    var uploads: [UInt32] = []
    /// Its result while the streams it names come in, and what has come in.
    var result: JSONValue?
    var waiting: Set<UInt32> = []
    var received: [UInt32: Data] = [:]
  }

  /// Tracks an active `requests(_:)` batch until all child tasks register or the batch is aborted.
  private struct HoldingBatch {
    let count: Int
    var arrived = 0
  }

  /// 接收中的字节流种类：常规结果中的二进制占位字段流，或整条大 JSON 回答流（`response.stream`）。
  private enum DownloadKind {
    case field
    case response(deflated: Bool)
  }

  /// A stream of a result on its way. `size` is nil for unknown-length streams (e.g. live ZIP archives).
  private struct Download {
    let call: Int
    let size: Int?
    var kind: DownloadKind = .field
    var data = Data()
  }

  /// Upper bound for unknown-length streams over Control Lane (512 MiB) to guard device memory.
  static let maxUnknownStreamBytes = 512 * 1024 * 1024

  /// The data of a bytes message that fills one frame, as the hosts send their streams.
  static let bytesPerFrame = NoiseChannel.maxPayload - 4
  /// What the transport may hold before an upload waits for it, as the hosts' streams wait.
  static let highWater = 256 * 1024
  /// Messages received before they are acknowledged at once rather than a moment later.
  static let ackEvery = 32
  /// Stream bytes received before they are acknowledged at once.
  static let ackBytes = 256 * 1024
  /// How often a host that only turned this account away is tried again, as the desktop does.
  static let refusedRetry = Duration.seconds(10 * 60)

  private typealias Pending = CheckedContinuation<JSONValue, any Error>

  /// The host as this channel last heard of it, its addresses included.
  public private(set) var host: KnownHost
  /// 最近一次 `welcome` 中与 daemon 账号挂载相关的状态快照。
  public private(set) var latestAttachSnapshot: DaemonAttachSnapshot?
  private let client: ClientInfo
  /// The Kettu account this device is signed in to now, read for each hello.
  private let account: @Sendable () -> String?
  private let deviceKey: @Sendable () throws -> NoiseKeyPair
  private let store: KnownHostStore?
  private let storePairing: UUID?
  nonisolated let pendingHost: PendingHost?

  private let connect: Connect
  private let relay: RelayAccess?
  private let peers: (any PeerSystem)?
  nonisolated var desktopMedia: (any RDMediaSystem)? { peers as? any RDMediaSystem }
  private let timing: Timing

  private let stream: AsyncStream<ChannelMessage>
  private let continuation: AsyncStream<ChannelMessage>.Continuation
  private var runner: Task<Void, Never>?
  private var state: ConnectionState = .connecting
  private var foreground = true
  private var stopped = false
  /// A closing reason that does not reconnect ended the channel.
  private var ended = false
  /// Whether `retry()` starts an ended channel again: the host still knows this device, and only an
  /// update or another account was in the way.
  private var restartable = false
  private var failures = 0
  private var session: Session?
  /// Counts connections, so an upload stops once its connection ends.
  private var connection = 0
  /// A viewer can outlive its control connection. Check this synchronously when accepting a choice.
  private nonisolated let desktopControl = Mutex<Int?>(nil)
  nonisolated var desktopConnection: Int? { desktopControl.withLock { $0 } }

  private struct WindowSubscription {
    let connection: Int
    let account: String?
    let events: AsyncStream<ComputerLiveStatus>.Continuation
    var viewerId: String?
  }

  private var windows: [String: WindowSubscription] = [:]
  private var cancelledWindows: [String] = []
  /// A desktop on a connection of its own through a node.
  private struct RDViewer {
    let request: RDPreparation
    /// What this device could use when it asked for it.
    let context: DataLaneContext
    /// The connection the host last heard of it on.
    var connection: Int
    /// Its picture is open, so it goes on with the session, and not with one connection.
    var isOpen = false
  }

  private var rdViewers: [String: RDViewer] = [:]

  /// Independent data connections may use a different relay from the control session.
  private struct RelayLane {
    let origin: String
    let owner: String?
    weak var transport: RelayTransport?
    weak var lane: ClientDataLane?

    func close() {
      if let lane { lane.close() } else { transport?.close() }
    }
  }
  private var relayLanes: [ObjectIdentifier: RelayLane] = [:]
  /// The desktops whose node somebody is being asked about, which the host has not heard of yet.
  private var rdOpening: [String: RDPreparation] = [:]
  /// The open desktops that ended while the host could not be told. It is once the session is back.
  private var rdEnded: [RDViewerBinding] = []
  /// Rising on the session in the order the requests go, so the host's last one read says which
  /// went before it; the stream ids rise on it too.
  private var nextId = 1
  private var nextStream: UInt32 = 1
  /// The token of the last welcome, while the host keeps the session for the next hello to resume.
  private var resumeToken: String?
  /// The host's messages received on the session, JSON and stream bytes alike.
  private var received = 0
  private var unacked = 0
  private var unackedBytes = 0
  private var ackTimer: Task<Void, Never>?
  /// When the host stops keeping the session, while the channel cannot reach it.
  private var keptUntil: ContinuousClock.Instant?
  private var keptTimer: Task<Void, Never>?
  /// A round is under way; its welcome says whether a kept session went on.
  private var attempting = false
  /// Only the first redial after a withdrawn handoff keeps unsent calls past the UI timeout.
  private var redialingHandoff = false
  /// When the next round starts, while the loop waits for it after one that failed.
  private var nextRound: ContinuousClock.Instant?
  /// The round under way was given up for the next one, which starts at once.
  private var interrupted = false
  /// True when `reconnect()` cancelled an in-flight dial attempt so the loop redials immediately
  /// without sleeping or accepting a stale resumed session.
  private var forceRedial = false
  private var attemptAccount: String?
  /// Monotonic epoch bumped whenever official-relay access or signed-in account policy changes.
  private var officialPolicyEpoch = 0
  /// 当前尚未进入配对确认阶段的拨号任务；切网时若无活跃连接可立刻取消旧网拨号并重拨。
  private var activeAttempt: Task<Attempt, any Error>?
  /// All waits for a relay token in the round under way.
  private var tokenWait = RelayTokenWait()
  /// 是否处于仅蜂窝网络（无 Wi-Fi/有线且无 VPN）；开启时跳过局域网私有 IPv4 与 ULA IPv6 直连地址。
  private var cellularOnly = false
  /// When this device last changed its network, or came back to the foreground after the host gave
  /// its connections up.
  private var leftAt: ContinuousClock.Instant?
  /// Since when the app is in the background; nil in the foreground.
  private var awaySince: ContinuousClock.Instant?
  /// When the connection last carried anything from the host.
  private var heardAt = ContinuousClock.now
  /// When this side last sent anything on the connection, which the host last heard from it.
  private var sentAt = ContinuousClock.now
  /// When the app last came back to the foreground.
  private var cameForwardAt: ContinuousClock.Instant?
  /// A drop the screens are not shown yet, while the session resumes.
  private var quiet = false
  private var quietTimer: Task<Void, Never>?
  private var keepalive: Task<Void, Never>?
  /// When the keepalive next checks the connection.
  private var aliveDue: ContinuousClock.Instant?
  /// The pings that go though the host keeps sending. They only time the path: a connection is given
  /// up for one after a quiet spell alone.
  private var steadyPings = SteadyPings()
  /// When the keepalive pinged, until anything is heard after it.
  private var pingedAt: ContinuousClock.Instant?
  /// How long the in-flight ping waits before closing the connection (tightened to `waitingAnswer`
  /// on quick network-change verification).
  private var pingAnswerLimit: Duration?
  /// Optional delay after an in-flight waiting relay ping before running an early path compare.
  private var pingEarlyCompareLimit: Duration?
  /// Whether the in-flight ping already fired its one-shot early path compare.
  private var pingEarlyCompared = false
  /// When the current waiting-for-request-answer burst began.
  private var waitingSince: ContinuousClock.Instant?
  /// Connection id that requested an early path compare while a waiting relay ping was pending.
  private var earlyCompareConnection: Int?
  /// Requests until they settle, by an id of the channel's own; the queued ones wait to connect.
  private var calls: [Int: Call] = [:]
  private var lists = ListAnswers()
  private var nextCall = 1
  private var queued: [Int] = []
  /// Unlike new calls, these still belong to the kept session and expire with it.
  private var pausedResends: Set<Int> = []
  /// How many calls of each batch of `requests(_:)` have come so far, by the batch's first id.
  private var holding: [Int: HoldingBatch] = [:]
  /// The calls on the connection, by their requests' ids there.
  private var inFlight: [Int: Int] = [:]
  /// Uploads the host may still give up, to their calls.
  private var uploads: [UInt32: Int] = [:]
  var uploadQueue = UploadQueue()
  private var downloads: [UInt32: Download] = [:]
  private var sleeping: CheckedContinuation<Void, Never>?
  private var sleepTimer: Task<Void, Never>?
  /// When a host folded only for turning this account away was last tried.
  private var refusedTriedAt: ContinuousClock.Instant?
  private var reconnectingTimer: Task<Void, Never>?
  /// When the state turned to reconnecting.
  private var reconnectingSince = ContinuousClock.now
  /// When it turns unreachable, which a relay that waits for its token puts off.
  private var reconnectingUntil = ContinuousClock.now
  private var pairing: Pairing?
  private var discardingPairing = false
  private var awaitingApproval = false
  private var stalePairingRollback: Task<Bool, Never>?
  private var rollbackWelcome: UUID?
  private var rollbackPosted = false
  private var rollbackConfirmed = false
  private var attachMayHaveTakenEffect = false
  /// How pairing ended, for a `pair()` that comes after.
  private var paired: Result<KnownHost, any Error>?
  /// Why the relay did not reach the host on the last round that reached it by no route.
  private var missed: RelayProblem?
  /// What the channel last said of how it reaches the host.
  private var reach: HostReach?
  /// When the last connection ended, which a host offline is shown since.
  private var lastOnline: Date?
  /// From the hello of a connection taking the session over until it is welcomed or not; meanwhile
  /// what the session's connection brings waits unread, in `serve()` until `moveWaiter` lets it go.
  private var moving: (transport: any Transport, reach: HostReach, account: String?, sent: Bool)?
  private var moveWaiter: CheckedContinuation<Void, Never>?
  /// The connection the session moved to, for the run loop to go on on.
  private var moved: Move?
  /// Whether the connection the session moved from becomes its standby.
  private var keepAside = false
  /// After a move that got no welcome, until the host welcomes the session back on its connection;
  /// what comes before that welcome comes again after it.
  private var reclaiming = false
  private var reclaimed: ResumeRequest?
  /// While the standby takes the session over after its path failed; requests wait for it.
  private var promoting = false
  /// The standby/aside connection currently being promoted, so `reconnect()` or `stop()` can abort it.
  private var promotingAside: AsideConnection?
  /// Each path's round trips and failures, which moving to the fastest goes by.
  private(set) var times = PathTimes()
  /// Holds back the comparisons that slow pings ask for.
  private var compareSchedule: CompareSchedule
  /// Parallel dials register before opening so a policy change can also stop an unfinished dial.
  private final class ProbeRelays: Sendable {
    private let cloud = Mutex<[String: [HandoffTransport]]>([:])
    private let own = Mutex<[String: [HandoffTransport]]>([:])

    func dialing(_ endpoints: [RelayEndpoint]) {
      cloud.withLock { paths in
        for endpoint in endpoints where endpoint.sendsToken && paths[endpoint.origin] == nil {
          paths[endpoint.origin] = []
        }
      }
    }

    func joined(_ transport: HandoffTransport, at origin: String, isOwn: Bool) {
      if isOwn {
        own.withLock { $0[origin, default: []].append(transport) }
      } else {
        cloud.withLock { $0[origin, default: []].append(transport) }
      }
    }

    func closeWithdrawn(using access: RelayAccess) {
      for (origin, probes) in own.withLock({ $0 }) where access.barsOwnRelay(at: origin) {
        for probe in probes { probe.close() }
      }
    }

    var origins: [String] { cloud.withLock { Array($0.keys) } }

    func close(_ origin: String) {
      for transport in cloud.withLock({ $0[origin] ?? [] }) { transport.close() }
    }
  }

  /// A failing path can use handshakes already in flight without waiting for any padded pings.
  private final class Comparison {
    let relays = ProbeRelays()
    var opening: Task<[ProbeResult], Never>?
    var beside: Task<[ProbeResult], Never>?
    var trial: Task<[String: PathTrial.Measurement], Never>?
    var skipped = false
    var draining = false
    var waiters: [CheckedContinuation<Void, Never>] = []

    func skip() {
      skipped = true
      beside?.cancel()
      trial?.cancel()
    }
  }

  private var comparison: Comparison?
  private var changedNetwork = false
  /// A comparison waits until nothing in use would end with a move.
  private var putOff = false
  /// Leaves the path unless `putOffPing` is answered.
  private var putOffTimer: Task<Void, Never>?
  private var putOffPing: ContinuousClock.Instant?
  /// How many comparisons are under way to leave a path that fails; no other gets in their way.
  private var leaving = 0
  /// Somebody picked a relay, and no comparison has looked at it yet.
  private var asked = false
  private var compareTimer: Task<Void, Never>?
  private var compareAt: ContinuousClock.Instant?
  /// Tries the paths again that the last comparison left in doubt.
  private var compareAgainTimer: Task<Void, Never>?
  /// Timestamp of the latest connect or route move, for 60s anti-flap priority failback.
  private var lastMoveAt: ContinuousClock.Instant = .now
  /// Scheduled timer to probe higher-priority relay tiers once `timing.failbackCooldown` elapses.
  private var failbackTimer: Task<Void, Never>?
  /// Times the path of the connection by its pings.
  private var pings: PathPings?
  private var checkTimer: Task<Void, Never>?
  /// The comparisons that wait for the check of a round trip.
  private var checkWaiters: [CheckedContinuation<Void, Never>] = []
  /// The relay connection a move left, until the host makes it the standby or it ends.
  private var aside: AsideConnection?
  /// The relay connection kept beside a session on a path without one, once the host took it.
  private var standby: AsideConnection?
  private var joining = false
  /// Account that started the outstanding join, independent of later data-lane hellos.
  private var standbyJoinAccount: String?
  /// Monotonic identifier for the active `joinStandby` attempt so cancelling it does not clear a replacement join.
  private var standbyJoinId = 0
  /// The in-flight dial + handshake task for `joinStandby`, cancelled when relay access or account changes.
  private var standbyJoinTask: Task<Opened, any Error>?
  /// Monotonic epoch bumped whenever relay access, account, route preference, or host relay metadata changes.
  private var standbyJoinEpoch = 0
  private var joinTimer: Task<Void, Never>?
  /// Follows the relay regions, so the host hears of this device's fastest once they change.
  private var regionWatch: Task<Void, Never>?
  /// The `relay.prefer` sent on this connection, sent again only once it changes.
  private var sentPrefer: JSONValue?
  private var sentPreferSponsor: JSONValue?
  /// Active outbound P2P signaling offers keyed by attempt id.
  private var p2pOffers: [String: PeerOffer] = [:]
  /// Reusable established PeerConnection for single-PC dual-channel sharing.
  private var activePeer: PeerOffer?
  /// Those before it that the session's connection went under, for what is still open on them.
  private var leftPeers: [PeerOffer] = []
  /// Exponential backoff after failed P2P punches (15s -> 30s -> 60s -> 120s).
  private var p2pBackoff = P2pBackoff()
  /// Counts on whenever a punch may do what it did not before: this device changed its network, or
  /// the app came back.
  private var network = 0
  /// In which of them the last punch came to nothing. A desktop does not wait for the next one then.
  private var punchFailedIn: Int?

  /// - Parameters:
  ///   - deviceKey: the device's key, read for each connection, so it is made on first use.
  ///   - store: where the host's name, addresses and relays are kept once a welcome changes them.
  ///   - relay: how to reach hosts through the Kettu relay; without it, only directly.
  ///   - account: the Kettu account this device is signed in to now, which each hello names; a
  ///     host of another account is not dialed until it changes.
  public init(
    host: KnownHost, client: ClientInfo, deviceKey: @escaping @Sendable () throws -> NoiseKeyPair,
    store: KnownHostStore? = nil, relay: RelayAccess? = nil, account: @escaping @Sendable () -> String? = { nil },
    timing: Timing = Timing(), cellularOnly: Bool = false, peers: (any PeerSystem)? = nil,
    connect: @escaping Connect = { try await TCPTransport.connect(to: $0) }
  ) {
    self.init(
      host: host, pairing: nil, client: client, deviceKey: deviceKey, store: store, relay: relay, account: account,
      timing: timing, cellularOnly: cellularOnly, peers: peers, connect: connect)
  }

  /// A channel that pairs with the host of `code` on its first connection; `pair()` follows it.
  /// - Parameters:
  ///   - device: the name and model the host's owner sees before adding the device.
  ///   - store: where the host is kept once it welcomes the device, replacing one with its key.
  ///   - link: defer all writes until this link is accepted by the app.
  public init(
    pairing code: PairingCode, device: PairingDevice, client: ClientInfo,
    deviceKey: @escaping @Sendable () throws -> NoiseKeyPair, store: KnownHostStore? = nil, link: PairingStart? = nil,
    relay: RelayAccess? = nil, account: @escaping @Sendable () -> String? = { nil }, timing: Timing = Timing(),
    cellularOnly: Bool = false, peers: (any PeerSystem)? = nil,
    connect: @escaping Connect = { try await TCPTransport.connect(to: $0) }
  ) {
    self.init(
      host: KnownHost(name: "", publicKey: code.hostKey, addresses: code.addresses, relay: code.relay),
      pairing: Pairing(secret: code.secret, device: device, addresses: code.addresses, relay: code.relay),
      client: client, deviceKey: deviceKey, store: store, link: link, relay: relay, account: account, timing: timing,
      cellularOnly: cellularOnly, peers: peers, connect: connect)
  }

  private init(
    host: KnownHost, pairing: Pairing?, client: ClientInfo, deviceKey: @escaping @Sendable () throws -> NoiseKeyPair,
    store: KnownHostStore?, link: PairingStart? = nil, relay: RelayAccess?, account: @escaping @Sendable () -> String?,
    timing: Timing,
    cellularOnly: Bool, peers: (any PeerSystem)?, connect: @escaping Connect
  ) {
    self.host = host
    self.pairing = pairing
    self.client = client
    self.account = account
    self.deviceKey = deviceKey
    self.store = store
    storePairing = pairing == nil ? store?.pairingID(for: host.publicKey) : UUID()
    pendingHost = link.map { PendingHost($0, store: store) }
    self.relay = relay
    self.peers = peers
    self.timing = timing
    self.cellularOnly = cellularOnly
    self.compareSchedule = CompareSchedule(slowGap: timing.slowCompareGap, worseGap: timing.worseCompareGap)
    self.connect = connect
    (stream, continuation) = AsyncStream.makeStream()
  }

  public nonisolated func messages() -> AsyncStream<ChannelMessage> {
    Task { await start() }
    return stream
  }

  /// A session open, its watch and each import request must settle even on a responsive link.
  private func sessionLimit(_ method: String) -> Duration? {
    switch method {
    case "sessions.open", "sessions.discoverImportable", "sessions.importBatch": timing.sessionOpen
    case "sessions.watch", "sessions.unwatch", "sessions.snapshot", "sessions.show": timing.sessionSnapshot
    default: nil
    }
  }

  private func sessionDeadline(_ method: String, id: Int) -> Task<Void, Never>? {
    guard let limit = sessionLimit(method) else { return nil }
    return Task {
      guard (try? await Task.sleep(for: limit)) != nil else { return }
      finish(id, .failure(HostRequestError(code: "timeout", message: "The session request timed out.")))
    }
  }

  public func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try await asked(method, params, mark: nil)
  }

  public func request(_ method: String, _ params: JSONValue, mark: UUID) async throws
    -> (result: JSONValue, marked: Bool)
  {
    (try await asked(method, params, mark: mark), true)
  }

  // A company account can change while a LAN connection stays open.
  private var companyAccount: String? { relay?.recheckOwnRelay == nil ? nil : account() }

  private var acceptsRequests: Bool {
    !stopped && !ended && (state == .connecting || state == .reconnecting || session != nil || quiet || promoting)
  }

  private func asked(_ method: String, _ params: JSONValue, mark: UUID?) async throws -> JSONValue {
    guard acceptsRequests else {
      throw Self.offline
    }
    let id = nextCall
    nextCall += 1
    var deadline = sessionDeadline(method, id: id)
    if method == "pairing.rollback" {
      guard discardingPairing, canRollBack else { throw CancellationError() }
    }
    if method == "account.attach" {
      guard !Task.isCancelled, session != nil, !holdsRequests else { throw CancellationError() }
      deadline = Task {
        guard (try? await Task.sleep(for: timing.attach)) != nil else { return }
        finish(id, .failure(Self.dropped))
      }
    }
    defer { deadline?.cancel() }
    let answer = NotificationAnswerScope.forRequest(method)
    let owner = companyAccount
    let cancellation = OSAllocatedUnfairLock(initialState: false)
    return try await withTaskCancellationHandler {
      try Task.checkCancellation()
      return try await withCheckedThrowingContinuation { pending in
        if (session == nil || holdsRequests) && (BatchAnswerScope.active || Self.needsReconfirmation(method, params)) {
          pending.resume(throwing: HostRequestError.staleConfirmation)
          return
        }
        calls[id] = Call(
          method: method, params: params, companyAccount: owner, cancellation: cancellation, pending: pending,
          shareGate: ShareRequestGate.forRequest(method), notificationAnswer: answer, mark: mark)
        if session != nil && !holdsRequests { send(id) } else { queued.append(id) }
      }
    } onCancel: {
      cancellation.withLock { $0 = true }
      answer?.scope.cancel()
      Task { await self.cancel(id) }
    }
  }

  public func requests(_ list: [(method: String, params: JSONValue)]) async -> [Result<JSONValue, any Error>] {
    guard !list.isEmpty else { return [] }
    guard acceptsRequests else {
      return list.map { _ in .failure(Self.offline) }
    }
    let first = nextCall
    nextCall += list.count
    let owner = companyAccount
    let cancellation = OSAllocatedUnfairLock(initialState: false)
    holding[first] = HoldingBatch(count: list.count)
    defer { holding[first] = nil }
    return await withTaskGroup(of: (Int, Result<JSONValue, any Error>).self) { group in
      for (offset, call) in list.enumerated() {
        group.addTask {
          do {
            let result = try await self.held(
              first + offset, call, owner: owner, cancellation: cancellation, batch: first)
            return (offset, .success(result))
          } catch {
            return (offset, .failure(error))
          }
        }
      }
      var results = [Result<JSONValue, any Error>?](repeating: nil, count: list.count)
      for await (offset, result) in group { results[offset] = result }
      return results.map { $0 ?? .failure(Self.offline) }
    }
  }

  /// One call of `requests(_:)`. Its task may come after a later one's, so each waits until the
  /// whole batch has its calls, and the last to come sends them all in order.
  private func held(
    _ id: Int, _ call: (method: String, params: JSONValue), owner: String?, cancellation: OSAllocatedUnfairLock<Bool>,
    batch: Int
  ) async throws -> JSONValue {
    guard acceptsRequests, holding[batch] != nil else { throw Self.offline }
    let deadline = sessionDeadline(call.method, id: id)
    defer { deadline?.cancel() }
    let answer = NotificationAnswerScope.forRequest(call.method)
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { pending in
        guard acceptsRequests, var entry = holding[batch] else {
          pending.resume(throwing: Self.offline)
          return
        }
        calls[id] = Call(
          method: call.method, params: call.params, companyAccount: owner, cancellation: cancellation, pending: pending,
          shareGate: ShareRequestGate.forRequest(call.method), notificationAnswer: answer)
        if cancellation.withLock({ $0 }) { finish(id, .failure(CancellationError())) }
        entry.arrived += 1
        guard entry.arrived == entry.count else {
          holding[batch] = entry
          return
        }
        holding[batch] = nil
        for each in batch..<(batch + entry.count) where calls[each] != nil {
          if session != nil && !holdsRequests { send(each) } else { queued.append(each) }
        }
      }
    } onCancel: {
      cancellation.withLock { $0 = true }
      answer?.scope.cancel()
      Task { await self.cancel(id) }
    }
  }

  /// How long until it dials the host: zero while it does or is connected, nil when it does not plan
  /// to. The state does not tell: after the first try it keeps saying how the last one ended.
  public var timeToDial: Duration? {
    switch state {
    case .connecting, .reconnecting, .connected: .zero
    case .unreachable, .hostOffline: attempting ? .zero : nextRound.map { max(.zero, $0 - .now) }
    }
  }

  /// Whether the app is in the foreground, where a dropped connection is made again at once and
  /// the paths are compared on coming back.
  public func setForeground(_ foreground: Bool) {
    guard self.foreground != foreground else { return }
    self.foreground = foreground
    guard foreground else {
      awaySince = .now
      cancelComparison()
      releaseWindows()
      closeP2pConnections()
      return sendPace()
    }
    lists.active.removeAll()
    cameForwardAt = .now
    if isGivenUp { leftAt = .now }
    awaySince = nil
    failures = 0
    p2pBackoff.reset()
    network += 1
    if let session, session.version >= keepaliveVersion, ContinuousClock.now - sentAt >= timing.hostSilence {
      // The host gave the connection up while the app was away, whatever the socket says; the
      // session it keeps resumes on the next one.
      Logger.remote.info("Back after the host stopped waiting; reconnecting at once")
      session.transport.close()
    } else {
      sendPace()
      compareSoon(.zero)
      Task { await joinStandby() }
    }
    if quiet { showQuietDrop() }
    wake()
  }

  /// 更新当前是否处于仅蜂窝网络状态（不触发重连，供首次启动同步系统网络路径状态）。
  public func setCellularOnly(_ cellularOnly: Bool) {
    if cellularOnly && !self.cellularOnly { cancelComparison() }
    self.cellularOnly = cellularOnly
  }

  /// This device changed its network, as by joining or leaving a Wi-Fi, going on to cellular or
  /// turning a VPN on or off. No path is held back any more for what failed on the network before.
  public func networkChanged(cellularOnly: Bool? = nil) async {
    if let cellularOnly { self.cellularOnly = cellularOnly }
    network += 1
    guard !stopped, !ended else { return }
    leftAt = .now
    cancelComparison()
    changedNetwork = session != nil
    endCheck()
    pings?.networkChanged()
    times.networkChanged(at: timing.now())
    times.clearFailures()
    await relay?.regions?.clearFailures()
    checkPaths()
  }

  /// Has the connections there are answer within seconds and compares the paths at once, or without
  /// a session gives up the dial under way, which may hang on the network before, and dials again.
  private func checkPaths() {
    guard !stopped, !ended else { return }
    p2pBackoff.reset()
    aside?.verify(quiet: timing.waitingQuiet, answer: timing.waitingAnswer)
    standby?.verify(quiet: timing.waitingQuiet, answer: timing.waitingAnswer)
    guard let session else { return redial() }
    if session.version >= keepaliveVersion { pingNow(quick: true) }
    compareSoon(compareSchedule.immediateDelay())
  }

  /// Compares the paths to the host now, and moves the session when another is clearly faster.
  public func comparePaths() async {
    await compareNow()
  }

  /// Whether a connection beside the session's is its standby now.
  var hasStandby: Bool { standby?.isStanding == true }

  var queuedRequestCount: Int { queued.count }

  /// Urgent comparisons waiting for the current one, or nil between rounds.
  var comparisonWaiters: Int? { comparison?.waiters.count }

  /// Pairs with the host of the code the channel was made from, and returns the host as it is kept
  /// once the host welcomes this device; the channel then goes on as that host's. `confirming`
  /// runs once the IKpsk1 handshake finishes and the host is asking its owner, receiving the
  /// deterministic 6-digit out-of-band verification code derived from the handshake hash. It throws
  /// `PairingError`, or `CancellationError` once cancelled or stopped, which closes the connection
  /// and frees the code for another try. On a channel made from a known host it returns that host.
  public func pair(confirming: @escaping @Sendable (_ verificationCode: String) -> Void = { _ in }) async throws
    -> KnownHost
  {
    if let paired { return try paired.get() }
    guard pairing != nil else { return host }
    guard store?.open() != false else { throw PairingError.storage }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<KnownHost, any Error>) in
        guard pairing != nil, !stopped else { return waiter.resume(throwing: CancellationError()) }
        pairing?.waiter = waiter
        pairing?.confirming = confirming
        start()
      }
    } onCancel: {
      Task { await self.cancelBeforeWelcome() }
    }
  }

  private func cancelBeforeWelcome() {
    if pairing != nil { stop() }
  }

  private var canRollBack: Bool {
    guard !attachMayHaveTakenEffect, !host.wasRemoved, !stopped, !ended, !holdsRequests,
      !rollbackPosted, let rollbackWelcome, latestAttachSnapshot?.welcomeId == rollbackWelcome
    else { return false }
    return session?.features.contains(pairingRollbackFeature) == true
  }

  /// Returns true when only the owner can verify the device list. Never send a device id:
  /// the host grants rollback authority to this exact authenticated pairing session.
  func abandonPairing() async -> Bool {
    guard !discardingPairing, let pendingHost, pendingHost.stop() else { return false }
    discardingPairing = true
    defer { stop() }
    if let stalePairingRollback { return !(await stalePairingRollback.value) }
    guard case .success = paired else { return awaitingApproval }
    guard canRollBack else { return true }

    // The caller can already be cancelled. Closing the channel also releases a request
    // whose reply was lost, even when the host keeps the session for resumption.
    let timeout = Task {
      try await Task.sleep(for: .seconds(2))
      stop()
    }
    defer { timeout.cancel() }
    let cleanup = Task { try? await request("pairing.rollback", [:]) }
    let reply = await cleanup.value
    return !rollbackConfirmed && reply != "preserved"
  }

  /// A stale welcome consumed the code. Only this connection can undo the approval,
  /// and it must never carry queued requests or become a resumable session.
  private static func rollBackStalePairing(_ session: Session, _ welcome: Welcome) async -> Bool {
    let transport = session.transport
    defer { transport.close() }
    guard welcome.features.contains(pairingRollbackFeature) else { return false }
    let timeout = Task {
      try await Task.sleep(for: .seconds(2))
      transport.close()
    }
    defer { timeout.cancel() }
    var channel = session.channel
    do {
      let request: JSONValue = ["type": "request", "id": 1, "method": "pairing.rollback", "params": [:]]
      for frame in try channel.seal(.json(request)) { try transport.send(frame) }
      while true {
        guard case .json(let reply)? = try channel.open(try await transport.receive()) else { continue }
        if reply["type"] == "closing" { return reply["reason"] == "removed" }
        if reply["id"] == 1 { return reply["type"] == "response" && reply["result"] == "preserved" }
      }
    } catch {
      return false
    }
  }

  /// When the owner turned the Kettu relay on/off or changed network; kept own-relay connections
  /// stay undisturbed while Kettu-relay sessions are re-evaluated or ended.
  public func relayChanged() {
    guard !stopped, !ended else { return }
    cancelComparison()
    guard relay?.allowed() == false else { return checkPaths() }
    officialPolicyEpoch &+= 1
    cancelStandbyJoin()
    releaseRDViewers(withdrawn: true)
    if onKettuRelay(aside?.reach) {
      aside?.close()
      aside = nil
    }
    if onKettuRelay(standby?.reach) {
      standby?.close()
      standby = nil
    }
    if onKettuRelay(moving?.reach) { moving?.transport.close() }
    if onKettuRelay(moved?.session.reach) {
      moved?.session.transport.close()
      moved = nil
      keepAside = false
    }
    if onKettuRelay(promotingAside?.reach) { promotingAside?.transport.close() }
    // What a session on it opened peer to peer ends too, though a drop alone leaves that open.
    if session == nil || onKettuRelay(session?.reach) { closeP2pConnections() }
    if onKettuRelay(session?.reach) {
      session?.withdrawn = true
      session?.intentionalClose = true
      session?.transport.close()
    } else if session == nil {
      redial()
    } else if standby == nil, session?.reach.isRelay == false {
      // Allow re-joining an owner-hosted standby while on a direct path when Kettu relay goes off.
      Task { await joinStandby() }
    }
  }

  /// Updates this host's per-host relay route preference (`auto`, `own`, or `official`), persists
  /// it to the known-host store, and re-evaluates active or standby connections.
  public func setRelayRoutePreference(_ preference: RelayRoutePreference) async {
    guard host.relayRoutePreference != preference else { return }
    let previous = usableRoutePreference
    host.relayRoutePreference = preference
    // An old picker can still offer a withdrawn relay. Persist the choice but leave
    // existing paths and handshakes alone when the effective preference hasn't changed.
    let changed = routeChanged(from: previous)
    if changed {
      cancelStandbyJoin()
      lastMoveAt = .now - timing.failbackCooldown
      clearFailbackTimer()
    }
    keep()
    continuation.yield(.host(host))
    guard changed, !stopped, !ended else { return }
    if session == nil {
      redial()
    } else {
      await preferenceChanged()
    }
  }

  /// Updates stored official relay metadata from same-account discovery when this host is offline
  /// or disconnected, preserving any owner-hosted relay, seeds verified regional endpoints, and
  /// wakes the channel to reconnect immediately.
  @discardableResult
  public func healDiscoveredRelay(from discovered: AccountHost, main: String? = nil) async -> Bool {
    guard !stopped, !ended, !host.wasRemoved, pairing == nil, session == nil else { return false }
    guard discovered.publicKey == host.publicKey, Relay.isHostId(discovered.relayId) else { return false }
    let signedIn = account()
    if host.belongsElsewhere(signedIn: signedIn) && !host.onlyRefused(signedIn: signedIn) {
      return false
    }
    let effectiveMain = main ?? relay?.main ?? Relay.main
    let endpoints =
      discovered.relayEndpoints.isEmpty
      ? discovered.relays.map { RelayEndpoint(origin: $0) }
      : discovered.relayEndpoints
    var trustedUrls: [String] = []
    for endpoint in endpoints {
      if let origin = Relay.origin(of: endpoint.origin), Relay.isTrusted(origin, main: effectiveMain),
        !trustedUrls.contains(origin)
      {
        trustedUrls.append(origin)
      }
    }
    if trustedUrls.isEmpty {
      trustedUrls = [effectiveMain]
    }
    let knownOfficial = await relay?.regions?.officialOrigins() ?? []
    let preservedOwns = host.relay?.ownEndpoints(main: effectiveMain, officialOrigins: knownOfficial) ?? []
    let nextRelay = HostRelay(
      id: discovered.relayId,
      urls: trustedUrls,
      pin: nil,
      own: preservedOwns.first,
      owns: preservedOwns.isEmpty ? nil : preservedOwns,
      groups: host.relay?.groups,
      policy: host.relay?.policy)
    var updated = false
    if host.relay != nextRelay {
      host.relay = nextRelay
      updated = true
    }
    if let firstTrusted = trustedUrls.first, host.lastRelay != firstTrusted {
      host.lastRelay = firstTrusted
      updated = true
    }
    if host.onlyRefused(signedIn: signedIn) {
      host.refusedAccount = nil
      updated = true
    }
    if updated {
      keep()
      continuation.yield(.host(host))
    }
    if let regions = relay?.regions {
      await regions.seedDiscoveredHost(host.id, endpoints: endpoints)
    }
    redial()
    return true
  }

  /// Tries to connect at once rather than at the end of the wait after a failed round, as once this
  /// device signed in to the account the relay needs. A channel the host ended starts again, unless
  /// the host forgot this device: an update or signing in may have settled why.
  public func retry() {
    guard !stopped, session == nil else { return }
    if ended {
      guard restartable else { return }
      ended = false
      setState(.connecting)
      // `end()` was the last thing the loop before did.
      runner = Task { await run() }
    }
    // A host that only turned this account away is tried now, not at its next turn.
    refusedTriedAt = nil
    failures = 0
    wake()
  }

  /// Dials again at once, by the network and the route as they are now. The round under way is
  /// given up, also while it still reads its route and has no dial to cancel; a pairing one goes on.
  private func redial() {
    if attempting && pairing == nil {
      interrupted = true
      activeAttempt?.cancel()
    }
    failures = 0
    wake()
  }

  /// Recovers an unreachable host immediately: when no active session is held, behaves like
  /// `retry()`; when a live or half-open transport session (or quiet/promoting handoff) is still
  /// held, tears it down along with its resumable device session so the run loop dials a fresh
  /// non-resumed connection at once (transitioning `.reconnecting` -> `.connected`).
  public func reconnect() {
    guard !stopped, !ended else { return }
    failures = 0
    if session != nil || moved != nil || quiet || promoting || state == .connected {
      if session != nil { lastOnline = .now }
      forceRedial = attempting
      endQuiet(showing: false)
      compareTimer?.cancel()
      compareTimer = nil
      compareAt = nil
      clearCompareAgain()
      clearFailbackTimer()
      moved?.session.transport.close()
      moved = nil
      promotingAside?.close()
      promotingAside = nil
      closeAsides()
      closeP2pConnections()
      endSession()
      closeConnection()
      endMoving()
      setState(.reconnecting)
      redial()
      return
    }
    wake()
  }

  /// A list refresh can arrive without a sign-in. It cannot end a local peer or an allowed join.
  public func companyRelaysChanged() {
    refreshConnections(accountChanged: false)
  }

  /// Hosts of another account wait and hosts this account may reach are tried again at once.
  public func accountChanged() {
    lists.clear()
    refreshConnections(accountChanged: true)
  }

  private func refreshConnections(accountChanged: Bool) {
    guard !stopped, !ended else { return }
    let signedIn = account()
    if accountChanged, relay?.recheckOwnRelay != nil {
      for (id, call) in calls where !call.posted && call.companyAccount != signedIn {
        finish(id, .failure(CancellationError()))
      }
    }
    relay?.recheckCompanyRelays()
    if let relay { comparison?.relays.closeWithdrawn(using: relay) }
    for (id, path) in relayLanes {
      if path.transport == nil || path.lane?.isClosed == true {
        relayLanes[id] = nil
      } else if path.transport?.withdrawn == true || signedIn != path.owner
        || relay?.barsOwnRelay(at: path.origin) == true
      {
        relayLanes[id] = nil
        path.close()
      }
    }
    let elsewhere = accountChanged && host.belongsElsewhere(signedIn: signedIn)
    let changed = accountChanged && (signedIn == nil || signedIn != (attempting ? attemptAccount : session?.account))
    if changed { officialPolicyEpoch &+= 1 }
    // A direct connection can stay up across accounts. A visible page may already
    // have replaced its subscription by the time this notification arrives.
    for (id, window) in windows where window.account != signedIn { unsubscribeComputerLive(id) }
    for viewer in rdViewers.values where viewer.context.client.account != signedIn {
      releaseRD(viewer.request, withdrawn: true)
    }
    func mustDrop(_ reach: HostReach, _ account: String?) -> Bool {
      elsewhere || (onKettuRelay(reach) && (signedIn == nil || account != signedIn))
        || relay?.barsOwnRelay(reach) == true
    }
    if accountChanged { closeP2pConnections { elsewhere || signedIn == nil || $0.account != signedIn } }
    if let aside, mustDrop(aside.reach, aside.account) {
      aside.close()
      self.aside = nil
    }
    var closedStandby = false
    let cancelledStandbyJoin =
      accountChanged && joining && (signedIn == nil || signedIn != standbyJoinAccount || elsewhere)
    if cancelledStandbyJoin { cancelStandbyJoin() }
    if let standby, mustDrop(standby.reach, standby.account) {
      standby.close()
      self.standby = nil
      closedStandby = onKettuRelay(standby.reach) || relay?.barsOwnRelay(standby.reach) == true
    }
    if let moving, moving.transport.relayWithdrawn || mustDrop(moving.reach, moving.account) {
      moving.transport.close()
    }
    if let next = moved?.session, next.transport.relayWithdrawn || mustDrop(next.reach, next.account) {
      next.transport.close()
      moved = nil
      keepAside = false
      if next.transport.relayWithdrawn { redialAfterHandoff() }
    }
    if let kept = promotingAside, mustDrop(kept.reach, kept.account) {
      // Promotion has already transferred ownership of the transport to the caller.
      kept.transport.close()
    }
    if let session {
      if session.transport.relayWithdrawn || mustDrop(session.reach, session.account) {
        self.session?.withdrawn = true
        self.session?.intentionalClose = true
        keepAside = false
        session.transport.close()
      } else if closedStandby || cancelledStandbyJoin, standby == nil, !session.reach.isRelay {
        Task { await joinStandby() }
      }
      return
    }
    if changed || elsewhere {
      redial()
    } else {
      failures = 0
      wake()
    }
  }

  /// Asks the host to call this device `name`, cleaned up as the hosts do; the host answers with
  /// `deviceName` on every channel of this device.
  public func rename(_ name: String) throws {
    guard let name = normalizedDeviceName(name) else {
      throw HostRequestError(code: "invalid_params", message: Self.text("The name is empty."))
    }
    guard session != nil else { throw Self.offline }
    do {
      for frame in try session!.channel.seal(.json(["type": "rename", "name": .string(name)])) {
        try session!.transport.send(frame)
      }
    } catch {
      session?.transport.close()
      throw Self.dropped
    }
  }

  /// Ends the connection for good, as when the host is removed from the device.
  public func stop() {
    lists.clear()
    guard !stopped else { return }
    stopped = true
    closeRelayLanes()
    pendingHost?.stop()
    if let waiter = pairing?.waiter {
      paired = .failure(CancellationError())
      pairing = nil
      waiter.resume(throwing: CancellationError())
    }
    runner?.cancel()
    runner = nil
    activeAttempt?.cancel()
    activeAttempt = nil
    regionWatch?.cancel()
    regionWatch = nil
    compareTimer?.cancel()
    clearCompareAgain()
    clearFailbackTimer()
    moved?.session.transport.close()
    moved = nil
    promotingAside?.close()
    promotingAside = nil
    closeAsides()
    closeP2pConnections()
    reconnectingTimer?.cancel()
    quietTimer?.cancel()
    drop()
    failQueued()
    if !calls.isEmpty {
      let remaining = calls
      calls = [:]
      for (_, call) in remaining { settle(call, .failure(Self.offline)) }
    }
    wake()
    continuation.finish()
  }

  // MARK: Connecting

  private func start() {
    guard runner == nil, !stopped else { return }
    continuation.onTermination = { [weak self] _ in
      Task { await self?.stop() }
    }
    continuation.yield(.state(.connecting))
    if pairing != nil { pairing?.deadline = ContinuousClock.now + timing.pairing }
    runner = Task { await run() }
    if let regions = relay?.regions {
      let changes = regions.changes()
      regionWatch = Task { [weak self] in
        var lastPreference = await regions.currentPreference()
        for await _ in changes {
          guard let self else { return }
          let currentPreference = await regions.currentPreference()
          await self.leaveBarredRelays()
          await self.refreshReach()
          await self.sendPreference()
          if currentPreference != lastPreference {
            lastPreference = currentPreference
            await self.preferenceChanged()
          }
        }
      }
    }
  }

  private func run() async {
    // A host that removed this device is not dialed again.
    if host.wasRemoved {
      continuation.yield(.closing(.removed))
      return end()
    }
    while !stopped && !Task.isCancelled {
      // A direct connection that took the session over goes on at once.
      let move = moved
      moved = nil
      if !foreground && move == nil {
        await sleep(nil)
        continue
      }
      let client = helloClient()
      let signedIn = client.account
      // A redial can see the switch before accountChanged(), even if the host cannot be reached.
      if move == nil { closeP2pConnections { $0.account != signedIn } }
      // A host of another account than the device's now would only close it; it waits for a change.
      // One that only turned this account away is tried quietly at start and every 10 minutes, so
      // it comes back by itself once it signs in to this account again.
      if pairing == nil && move == nil && host.belongsElsewhere(signedIn: signedIn) {
        if state != .unreachable { setState(.unreachable) }
        let due = refusedTriedAt.map { $0 + Self.refusedRetry } ?? .now
        if !host.onlyRefused(signedIn: signedIn) || due > .now {
          await sleep(host.onlyRefused(signedIn: signedIn) ? due - .now : nil)
          continue
        }
        refusedTriedAt = .now
      }
      if pairing != nil && (pairingTimeLeft <= .zero || (host.addresses.isEmpty && host.relay == nil)) {
        return failPairing(Self.pairingFailure(missed) ?? .unreachable)
      }
      let resume = move != nil ? move?.resume : resumeToken.map { ResumeRequest(token: $0, received: received) }
      let result: Attempt
      if let move {
        result = .welcomed(move.session, move.welcome)
      } else {
        attempting = true
        attemptAccount = client.account
        result = await attempt(resume: resume, client: client)
        attempting = false
        attemptAccount = nil
        if redialingHandoff {
          redialingHandoff = false
          // The indicator can already be offline. A failed dial must still settle the queue
          // even when it will not cause another visible state change.
          if state == missedState {
            switch result {
            case .welcomed: break
            default: failQueued()
            }
          }
        }
        if interrupted {
          interrupted = false
          let fresh = forceRedial
          forceRedial = false
          switch result {
          case .welcomed(let session, let welcome) where fresh && resume != nil && welcome.resumed != nil:
            session.transport.close()
            continue
          case .welcomed:
            break
          default:
            continue
          }
        }
      }
      if pairing != nil, !stopped, let failure = pairingFailure(result) { return failPairing(failure) }
      switch result {
      case .welcomed(var session, let welcome):
        guard !stopped else { return session.transport.close() }
        // The sign-in and relay policy can change before a welcome arrives.
        let currentAccount = account()
        let staleAccount = onKettuRelay(session.reach) && session.account != currentAccount
        let staleRelay = !relayAllowed(session, signedIn: currentAccount)
        if staleRelay, pairing != nil {
          // Cleanup must survive cancellation of the pairing task.
          stalePairingRollback = Task { [session] in await Self.rollBackStalePairing(session, welcome) }
          return failPairing(staleAccount ? .wrongAccount : .unreachable)
        }
        if session.withdrawn || staleRelay || !welcomeAllowed(welcome, signedIn: currentAccount) {
          session.transport.close()
          if pairing == nil, let owner = welcome.account, let currentAccount, owner != currentAccount,
            host.account != owner
          {
            host.account = owner
            keep()
            continuation.yield(.host(host))
          }
          failures = 0
          continue
        }
        failures = 0
        session.version = welcome.version
        session.features = welcome.features
        lists.welcome(welcome)
        let resumed = resume != nil && welcome.resumed != nil
        let wasQuiet = quiet
        endQuiet(showing: false)
        if resumed {
          Logger.remote.info("Connected with protocol \(welcome.version); the device session went on")
        } else {
          Logger.remote.info("Connected with protocol \(welcome.version); a new device session")
          // The host has none of the last session, so what was in flight on it is lost.
          endSession()
          // Moving, or a quiet drop, without the session is a drop the screens read everything
          // again after.
          if move != nil || wasQuiet { setState(.reconnecting) }
        }
        keptTimer?.cancel()
        keptTimer = nil
        keptUntil = nil
        resumeToken = welcome.resume
        if let rtt = session.handshake { times.sample(session.reach.pathKey, rtt, at: timing.now()) }
        // A standby belongs to the session it was kept for.
        if !resumed { closeAsides() }
        if onKettuRelay(session.reach) { session.watchingRelaySince = timing.now() }
        self.session = session
        connection += 1
        let handoff = session.transport as? HandoffTransport
        uploadQueue = UploadQueue(
          route: handoff?.route ?? .direct, version: welcome.version, clock: timing.uploadClock,
          probes: handoff?.probes ?? ConnectionPings())
        let installed = connection
        desktopControl.withLock { $0 = installed }
        // A relay picked during the move need not wait for the anti-flap failback.
        lastMoveAt = asked ? .now - timing.failbackCooldown : .now
        clearFailbackTimer()
        // The hello just went.
        sentAt = .now
        missed = nil
        guard remember(welcome, via: session.reach) else { return failPairing(.storage) }
        continuation.yield(.host(host))
        continuation.yield(.features(welcome.features))
        continuation.yield(.terminal(allowed: welcome.terminal))
        sendPace()
        carryRDViewers()
        sentPrefer = nil
        sentPreferSponsor = nil
        Task {
          await leaveBarredRelays()
          await sendPreference()
        }
        if welcome.version >= keepaliveVersion { keepAlive(connection) }
        // A session that moved, or resumed after a quiet drop, went on with no drop for the screens
        // to see.
        if resumed && move == nil && !wasQuiet { continuation.yield(.resumed) }
        say(session.reach, always: true)
        setState(.connected)
        finishPairing()
        let again = resumed ? resending(after: welcome.resumed ?? 0) : []
        let waiting = (again + queued).sorted()
        queued = []
        for id in waiting { send(id) }
        // Calls the host read before the drop wait on for their answers here.
        expectAnswer()
        // On the relay the other paths are tried a moment later; off it, the relay joins as standby.
        if session.reach.isRelay {
          compareSoon(asked ? .zero : timing.compareAfter)
          Task { await scheduleFailbackCheck() }
        } else {
          clearFailbackTimer()
          if times.awayFrom(session.reach.pathKey, at: timing.now()) { compareSoon(PathTimes.awayCompareMs) }
          Task { await joinStandby() }
        }
        let ending = await serve()
        // The connection can cross the ten-minute mark between its last pong and its end.
        await confirmRelayStability()
        switch ending {
        case .moved(let held):
          // Left for the standby, the connection keeps being read there, from what came meanwhile.
          let old = self.session
          let keep = keepAside
          keepAside = false
          if keep, let old, let handoff = old.transport as? HandoffTransport {
            if let held { handoff.putBack(held) }
            aside?.close()
            aside = makeAside(handoff, old.channel, old.reach, old.handshake, account: old.account)
          }
          closeConnection(closingTransport: !keep)
          continue
        case .reclaimed(let welcome):
          if let current = self.session {
            moved = Move(session: current, welcome: welcome, resume: reclaimed)
          }
          reclaimed = nil
          closeConnection(closingTransport: false)
          continue
        default:
          break
        }
        // An uncommitted pairing belongs to this session. Do not replay its requests on
        // a replacement connection or let a pending token refresh send a delegation.
        if !stopped, pendingHost?.stop() == true {
          drop()
          failQueued()
          if case .closing(let reason?) = ending { hostClosed(reason, account: session.account) }
          return end()
        }
        if !stopped, case .dropped = ending, let session = self.session, !session.awaitingRedial {
          await failed(session.reach, since: session.answeredAt, unexpectedDrop: !session.intentionalClose)
        }
        var withdrawnHandoff = self.session?.awaitingRedial == true
        // A path that went while another connection is kept beside it: that one takes the
        // session over at once, with nothing to show.
        if case .dropped = ending, resumeToken != nil, let kept = takeAside() {
          lastOnline = .now
          closeConnection()
          promoting = true
          promotingAside = kept
          Logger.remote.info("The connection went; the standby takes the session over")
          let promotion = await promote(kept)
          promoting = false
          promotingAside = nil
          if stopped { return }
          if let move = promotion.move {
            moved = move
            continue
          }
          // The old session is already gone, so it cannot carry the redial flag.
          withdrawnHandoff = withdrawnHandoff || promotion.withdrawnAfterSend
        }
        var reason: ClosingReason?
        if case .closing(let said) = ending { reason = said }
        // A host that says why ends the session; one that just went keeps it for a while.
        redialingHandoff = withdrawnHandoff
        drop(keepingSession: resumeToken != nil && !ending.isClosing)
        if stopped { return }
        if discardingPairing {
          if let reason { hostClosed(reason, account: session.account) }
          return end()
        }
        if let reason {
          hostClosed(reason, account: session.account)
          if reason == .otherAccount && host.refusedAccount != nil { continue }
          if !reason.reconnects { return end(after: reason) }
        }
        // A dropped connection is tried again at once. One the host keeps the session through, while
        // the app is away or just back, is shown only if it lasts.
        if reason == nil && keptUntil != nil && (!foreground || isReturning) {
          quiet = true
          if foreground { showQuietDrop() }
        } else {
          setState(.reconnecting)
        }
        continue
      case .closing(let reason, let account):
        endSession()
        hostClosed(reason, account: account)
        if reason == .otherAccount && host.refusedAccount != nil { continue }
        if !reason.reconnects { return end(after: reason) }
      case .failed(let relay):
        expireKept()
        missed = relay
        say(.missed(relay: relay))
      case .refused, .lost:
        // A route reached the host, which ended the connection.
        expireKept()
        missed = nil
        say(.missed(relay: nil))
      }
      if stopped { return }
      failures += 1
      if pairing != nil {
        // The code's addresses are tried again until its deadline, as while the user answers the
        // system's local network prompt.
        await sleep(min(backoff(), max(pairingTimeLeft, .zero)))
        continue
      }
      // A round that failed shows a quiet drop at once.
      endQuiet(showing: true)
      // Before the first connection there is nothing to show meanwhile; after a drop, the
      // reconnecting state turns unreachable on its own timer, or here once a wait for a token
      // held that up.
      if state != .reconnecting || reconnectingSince + timing.reconnecting <= .now { setState(missedState) }
      let wait = backoff()
      continuation.yield(.waiting(attempt: failures + 1, until: Date.now + wait / .seconds(1)))
      nextRound = .now + wait
      await sleep(wait)
      nextRound = nil
    }
  }

  // MARK: Pairing

  private var pairingTimeLeft: Duration {
    pairing?.deadline.map { $0 - ContinuousClock.now } ?? timing.pairing
  }

  /// What a round that ends pairing says, or nil when it goes on. A code that reaches its host
  /// only through the relay ends at once when the relay will not take this device; one with
  /// addresses too is tried again until its deadline, as while the user answers the system's
  /// local network prompt.
  private func pairingFailure(_ result: Attempt) -> PairingError? {
    switch result {
    case .welcomed: nil
    case .failed(let relay): host.addresses.isEmpty ? Self.pairingFailure(relay) : nil
    case .closing(let reason, _): .closing(reason)
    case .refused: .codeNotValid
    case .lost: .dropped
    }
  }

  /// The pairing error a relay problem stands for, nil for one that trying again may get past.
  private static func pairingFailure(_ relay: RelayProblem?) -> PairingError? {
    switch relay {
    case .signedOut: .signedOut
    case .companyBlocked: .companyBlocked
    case .wrongAccount: .wrongAccount
    case .hostOffline, .unreachable, nil: nil
    }
  }

  private func confirmingStarted(verificationCode: String) {
    if pairing != nil { awaitingApproval = true }
    pairing?.confirming?(verificationCode)
  }

  private func finishPairing() {
    guard let waiter = pairing?.waiter else {
      pairing = nil
      return
    }
    paired = .success(host)
    pairing = nil
    waiter.resume(returning: host)
  }

  /// Ends the channel: a pairing that failed is not tried again on its own.
  private func failPairing(_ failure: PairingError) {
    // Older hosts can persist approval and then fail to open the session before welcome.
    if failure != .dropped && failure != .closing(.unavailable) { awaitingApproval = false }
    paired = .failure(failure)
    let waiter = pairing?.waiter
    pairing = nil
    ended = true
    setState(.unreachable)
    waiter?.resume(throwing: failure)
    stop()
  }

  /// What the next hello says of this device, with the account it is signed in to now.
  private func helloClient() -> ClientInfo {
    var client = client
    client.account = account()
    return client
  }

  private func backoff() -> Duration {
    let doubled = timing.backoff * (1 << min(failures - 1, 16))
    return min(doubled, timing.maxBackoff)
  }

  /// 当前网络环境下适合拨号的直连地址：仅蜂窝网络时跳过局域网私有 IPv4 与 ULA IPv6 地址，直接尝试公网或中继。
  private var dialableAddresses: [DirectAddress] {
    guard cellularOnly else { return host.addresses }
    return host.addresses.filter { !$0.isPrivateLAN }
  }

  /// Check the original hello and current policy after every dial, move or promotion.
  private func relayAllowed(_ session: Session, signedIn: String?) -> Bool {
    guard !session.transport.relayWithdrawn, permitsHandoff(to: session.reach, owner: session.account) else {
      return false
    }
    return !onKettuRelay(session.reach)
      || (relay?.canUseOfficial == true && session.officialEpoch == officialPolicyEpoch && session.account == signedIn)
  }

  private func welcomeAllowed(_ welcome: Welcome, signedIn: String?) -> Bool {
    if pairing != nil { return true }
    if host.belongsElsewhere(signedIn: signedIn), !host.onlyRefused(signedIn: signedIn) { return false }
    if let owner = welcome.account, let signedIn, owner != signedIn { return false }
    return true
  }

  /// One round: every address and the relay at once, the first finished handshake kept, then hello
  /// and welcome. The round has `timing.attempt` excluding waits for the relay token.
  private func attempt(resume: ResumeRequest?, client: ClientInfo) async -> Attempt {
    let epoch = officialPolicyEpoch
    let (host, deviceKey, connect) = (host, deviceKey, connect)
    let began = ContinuousClock.now
    let addresses = dialableAddresses
    tokenWait = RelayTokenWait()
    let timedOut = OSAllocatedUnfairLock(initialState: false)
    let relay = await relayRoute(inRound: pairing == nil, timedOut: timedOut)
    // Given up while the route was read, before there was a dial to cancel.
    if stopped || interrupted { return .failed(relay: nil) }
    let regions = self.relay?.regions != nil
    let hasP2p = self.peers != nil
    let pairing = pairing.map { (secret: $0.secret, device: $0.device) }
    let limit = pairing == nil ? timing.attempt : min(timing.attempt, pairingTimeLeft)
    let handshaken = OSAllocatedUnfairLock(initialState: false)
    let joinedRelay = OSAllocatedUnfairLock<HostReach?>(initialState: nil)
    let confirming: @Sendable (String) async -> Void = { [weak self] code in
      await self?.confirmingStarted(verificationCode: code)
    }
    let start = ContinuousClock.now
    let work = Task { () async throws -> Attempt in
      let key = try deviceKey()
      let opened = try await Self.handshake(
        addresses, within: limit, relay: relay, hostKey: host.publicKey, key: key, psk: pairing?.secret,
        now: timing.now, connect: connect)
      let (transport, ciphers, reach) = (opened.transport, opened.ciphers, opened.reach)
      // Do not send a hello (which can consume a pairing code) over a relay turned off mid-handshake.
      if transport.relayWithdrawn || !permitsHandoff(to: reach, owner: client.account)
        || (onKettuRelay(reach)
          && (self.relay?.canUseOfficial != true || epoch != officialPolicyEpoch || client.account != account()))
      {
        transport.close()
        if pairing == nil { interrupted = true }
        return .failed(relay: nil)
      }
      handshaken.withLock { $0 = true }
      if reach.isRelay { joinedRelay.withLock { $0 = reach } }
      do {
        var channel = NoiseChannel(ciphers: ciphers)
        let hello = helloMessage(
          client, pairing: pairing?.device, resume: resume, regions: regions, deviceListWatch: true, p2p: hasP2p,
          pairingRollback: pairing != nil, computerLive: true)
        for frame in try channel.seal(.json(hello)) {
          try transport.send(frame)
        }
        if pairing != nil, let verificationCode = PairingCode.verificationCode(handshakeHash: opened.handshakeHash) {
          await confirming(verificationCode)
        }
        while true {
          guard case .json(let value)? = try channel.open(try await transport.receive()) else { continue }
          if let welcome = Welcome(json: value) {
            return .welcomed(
              Session(
                transport: transport, channel: channel, account: client.account, officialEpoch: epoch,
                reach: reach, handshake: opened.rtt),
              welcome)
          }
          transport.close()
          if value["type"]?.stringValue == "closing",
            let reason = value["reason"]?.stringValue.flatMap(ClosingReason.init(rawValue:))
          {
            return .closing(reason, account: client.account)
          }
          return .lost
        }
      } catch {
        transport.close()
        throw error
      }
    }
    if pairing == nil { activeAttempt = work }
    defer { if activeAttempt == work { activeAttempt = nil } }
    let deadline = Task {
      while true {
        let now = ContinuousClock.now
        let ends = tokenWait.deadline(from: start, limit: limit, at: now)
        guard ends > now else { break }
        guard (try? await Task.sleep(until: ends)) != nil else { return }
      }
      // Once paired, the host's owner answers in their own time.
      if pairing != nil && handshaken.withLock({ $0 }) { return }
      if pairing == nil { timedOut.withLock { $0 = true } }
      work.cancel()
    }
    defer { deadline.cancel() }
    do {
      let attemptResult = try await withTaskCancellationHandler {
        try await work.value
      } onCancel: {
        work.cancel()
      }
      if case .lost = attemptResult, !interrupted, pairing == nil, let reach = joinedRelay.withLock({ $0 }) {
        await failed(reach, since: began)
      }
      return attemptResult
    } catch is Refused {
      return .refused
    } catch {
      Logger.remote.debug("A connection attempt failed")
      if handshaken.withLock({ $0 }) {
        if !interrupted, pairing == nil, let reach = joinedRelay.withLock({ $0 }) {
          await failed(reach, since: began)
        }
        return .lost
      }
      return .failed(relay: (error as? Missed)?.relay ?? (relay == nil ? nil : .unreachable))
    }
  }

  /// Select origins only. Each dial still resolves its endpoint and grant against current policy.
  private func carrierOrigins(current: HostReach, excluding: String?, standby: HostReach?) async -> [String] {
    guard let hostRelay = host.relay, let access = relay else { return [] }
    let origins: [String]
    if let regions = access.regions {
      let plan = await regions.rankedPlan(
        for: host.id, hostRelay: hostRelay, includeOfficial: access.canUseOfficial, excluding: excluding,
        routePreference: usableRoutePreference, awaitingToken: true)
      guard plan.mode == .auto else { return [] }
      origins = await regions.availableForComparison(plan.endpoints).map(\.origin)
    } else {
      let cloud =
        access.canUseOfficial && hostRelay.mayUseOfficial(main: access.main)
        ? Relay.relays(for: hostRelay, main: access.main, last: host.lastRelay) : []
      origins = cloud + hostRelay.ownEndpoints(main: access.main).map(\.url)
    }
    return times.carriers(origins, current: current.pathKey, standby: standby?.pathKey, at: timing.now())
  }

  /// Builds the relay dial route for this round, combining allowed cloud relay tiers and all
  /// enabled self-hosted own relays (dialed strictly without any account token), honoring host
  /// routing policy and per-host route override. With `onlyInDoubt` it takes only relays that the
  /// last comparison left in doubt. Relays that would beat a path which scores `beating` go first.
  /// `inRound` keeps its waits for a token as `tokenWait`.
  private func relayRoute(
    inRound: Bool = false,
    comparing: ProbeRelays? = nil,
    besideSession: Bool = false,
    excluding: String? = nil,
    onlyOrigin: String? = nil,
    onlyPicked: String? = nil,
    onlyInDoubt: Bool = false,
    maxTier: Int? = nil,
    exactTier: Int? = nil,
    skipDisconnectedOwn: Bool = false,
    beating: Double? = nil,
    timedOut: OSAllocatedUnfairLock<Bool>? = nil
  ) async -> RelayRoute? {
    guard let hostRelay = host.relay, let access = relay, !onlyInDoubt || times.doubtsRelay else { return nil }
    let knownOfficial = await access.regions?.officialOrigins() ?? []
    let owns: [OwnRelayEndpoint]
    if let regions = access.regions {
      owns = await regions.effectiveOwnEndpoints(for: host.id, hostRelay: hostRelay)
    } else {
      owns = hostRelay.ownEndpoints(main: access.main, officialOrigins: knownOfficial)
    }
    let usableOwns = owns.filter { $0.url != excluding && !access.barsOwnRelay(at: $0.url) }
    let hasOfficial = hostRelay.mayUseOfficial(main: access.main, officialOrigins: knownOfficial) && access.allowed()
    guard hasOfficial || !usableOwns.isEmpty else {
      // A blocked relay is a reason for a failed round, never a candidate for a comparison.
      guard comparing == nil, inRound || pairing != nil, owns.contains(where: { access.companyBlocks($0.url) })
      else { return nil }
      return { throw Missed(relay: .companyBlocked) }
    }

    let (hostId, timeout, main, lastRelay) = (host.id, timing.attempt, access.main, host.lastRelay)
    let isPairing = pairing != nil
    let routePreference = usableRoutePreference
    let regions = access.regions
    let pathTimes = self.times
    let drained: @Sendable (String, Bool, RelayTransport) -> Void = { [weak self] origin, isOwn, source in
      Task { await self?.regionDrained(origin, isOwn: isOwn, source: source) }
    }
    let dialed: @Sendable (String, RelayAttempt, Bool) -> Void = {
      [weak self, began = ContinuousClock.now] origin, attempt, isOfficial in
      // A second socket beside a healthy session says nothing about the session's health.
      if besideSession && attempt == .unreachable { return }
      Task { await self?.relayDialed(origin, attempt, isOfficial: isOfficial, since: began) }
    }
    let officialNamed =
      hasOfficial ? Relay.relays(for: hostRelay, main: main, last: lastRelay).filter { $0 != excluding } : []
    let account = access.account ?? account
    let waiting: @Sendable (Bool) async -> Void = { [weak self] waiting in
      if inRound { await self?.waitingForToken(waiting) }
    }

    return {
      let sortFallback: @Sendable ([RelayEndpoint]) -> [RelayEndpoint] = { list in
        guard list.count > 1 else { return list }
        let at = ContinuousClock.now
        return list.enumerated().sorted { lhs, rhs in
          let leftKey = "relay \(lhs.element.origin)"
          let rightKey = "relay \(rhs.element.origin)"
          let leftCooling = pathTimes.isCoolingDown(leftKey, at: at)
          let rightCooling = pathTimes.isCoolingDown(rightKey, at: at)
          if leftCooling != rightCooling { return !leftCooling }
          let leftPenalty = PathTimes.failurePenalty(for: pathTimes.recentFailureCount(leftKey, at: at))
          let rightPenalty = PathTimes.failurePenalty(for: pathTimes.recentFailureCount(rightKey, at: at))
          if leftPenalty != rightPenalty { return leftPenalty < rightPenalty }
          return lhs.offset < rhs.offset
        }.map(\.element)
      }

      let resolvePlan: @Sendable () async -> (endpoints: [RelayEndpoint], mode: RelayRoutingMode) = {
        let includeOfficial = hasOfficial && access.canUseOfficial
        var resolved: [RelayEndpoint]
        var mode: RelayRoutingMode
        if let regions {
          let plan = await regions.rankedPlan(
            for: hostId,
            hostRelay: hostRelay,
            includeOfficial: includeOfficial,
            excluding: excluding,
            routePreference: routePreference,
            forPairing: isPairing, awaitingToken: true)
          resolved = plan.endpoints.filter { $0.sendsToken || !access.barsOwnRelay(at: $0.origin) }
          mode = plan.mode
        } else {
          let fallback = Self.fallbackRelayPlan(
            hostRelay: hostRelay,
            officialNamed: includeOfficial ? officialNamed : [],
            ownEndpoints: usableOwns,
            routePreference: routePreference,
            main: main,
            excluding: excluding,
            pathTimes: pathTimes,
            sortFallback: sortFallback)
          resolved = fallback.endpoints
          mode = fallback.mode
        }

        // Propagate local `PathTimes` cooldown state into endpoint metadata for priority tiering.
        let at = ContinuousClock.now
        resolved = resolved.map { endpoint in
          var updated = endpoint
          if pathTimes.isCoolingDown("relay \(endpoint.origin)", at: at) {
            updated.coolingDown = true
          }
          return updated
        }

        // Optional tier filters for priority-mode background compare & failback probes.
        if let onlyOrigin { resolved = resolved.filter { $0.origin == onlyOrigin } }
        if let onlyPicked {
          resolved = resolved.filter { $0.origin == onlyPicked && $0.isPicked && !$0.coolingDown }
        } else if let exactTier {
          resolved = resolved.filter { $0.tier == exactTier }
        } else if let maxTier {
          resolved = resolved.filter { endpoint in
            guard let tier = endpoint.tier else { return false }
            return tier <= maxTier
          }
        }
        if onlyInDoubt { resolved = resolved.filter { pathTimes.inDoubt("relay \($0.origin)") } }
        if skipDisconnectedOwn {
          var filtered: [RelayEndpoint] = []
          for endpoint in resolved {
            if endpoint.coolingDown { continue }
            if !endpoint.sendsToken, let regions,
              await regions.isOwnRelayConnected(hostId: hostId, origin: endpoint.origin) == false
            {
              continue
            }
            filtered.append(endpoint)
          }
          resolved = filtered
        }
        if let beating {
          resolved = resolved.map { endpoint in
            guard let rttMs = endpoint.rttMs else { return endpoint }
            var updated = endpoint
            updated.isWorthMoving = pathTimes.isWorthMoving(
              to: PathRef(key: "relay \(endpoint.origin)", relay: true, penaltyMs: endpoint.penaltyMs),
              rttMs: Double(rttMs), from: beating, at: at)
            return updated
          }
          resolved = resolved.filter(\.isWorthMoving) + resolved.filter { !$0.isWorthMoving }
        }
        if let comparing {
          if let regions { resolved = await regions.availableForComparison(resolved) }
          comparing.dialing(resolved)
        }
        Logger.remote.debug("Trying \(resolved.count) relays")
        return (resolved, isPairing ? .auto : mode)
      }

      // A connection round already has a deadline that accounts for the token wait.
      let (result, endpoints, hadToken) = try await access.dial(
        id: hostRelay.id, timeout: inRound ? nil : timeout, stagger: isPairing ? .zero : access.stagger,
        roundExpired: { timedOut?.withLock { $0 } == true },
        plan: resolvePlan, waiting: waiting, comparing: comparing != nil, attempted: dialed)
      switch result {
      case .joined(let socket, let origin):
        let joinedEndpoint = endpoints.first { $0.origin == origin }
        let isOwn: Bool
        if let joinedEndpoint {
          isOwn = !joinedEndpoint.sendsToken
        } else {
          let isOfficial = await regions?.isOfficialOrigin(origin) ?? false
          isOwn = !isOfficial && owns.contains(where: { $0.url == origin }) && Relay.isOwn(origin, main: main)
        }
        Logger.remote.info("Joined the host through a relay")
        // Read through a handoff, so the connection can pass to the standby and back.
        let route = UploadQueue.route(origin: origin, main: main, endpoint: joinedEndpoint)
        let transport = HandoffTransport(
          RelayTransport(socket, reportingDrain: { drained(origin, isOwn, $0) }), route: route)
        comparing?.joined(transport, at: origin, isOwn: isOwn)
        if isOwn {
          if transport.relayWithdrawn || access.barsOwnRelay(at: origin) {
            transport.close()
            throw Missed(relay: .unreachable)
          }
          return (transport, .relay(origin: origin, region: nil, regionNames: [:], own: true))
        }
        return (transport, await Self.officialReach(origin: origin, main: main, regions: regions))
      case .offline: throw Missed(relay: .hostOffline)
      case .forbidden, .unauthorized:
        throw Missed(relay: endpoints.contains(where: \.sendsToken) ? .wrongAccount : .unreachable)
      case .refused: throw Missed(relay: .unreachable)
      case .unreachable:
        throw Missed(relay: hasOfficial && !hadToken && account() == nil ? .signedOut : .unreachable)
      }
    }
  }

  /// Fallback policy + endpoint planner when no `RelayRegionService` is attached (e.g. direct unit tests).
  private static func fallbackEffectivePolicy(
    hostRelay: HostRelay,
    ownEndpoints: [OwnRelayEndpoint],
    routePreference: RelayRoutePreference,
    main: String
  ) -> RelayRegionService.EffectiveRelayPolicy {
    let hostPolicy = hostRelay.policy
    let activeGroups = hostRelay.groups
    let hasCloud = !hostRelay.isOwn(main: main) || !(activeGroups?.isEmpty ?? true)
    var base: [String] = []
    func appendUnique(_ slot: String) {
      if !base.contains(slot) { base.append(slot) }
    }
    if let declared = hostPolicy?.order {
      for slot in declared where Relay.isPolicySlot(slot) { appendUnique(slot) }
    }
    if let activeGroups {
      if activeGroups.contains(.official) { appendUnique("official") }
      if activeGroups.contains(.community) { appendUnique("community") }
    } else if hasCloud {
      appendUnique("official")
      appendUnique("community")
    }
    for ep in ownEndpoints { appendUnique("own:\(ep.url)") }

    switch routePreference {
    case .auto:
      return RelayRegionService.EffectiveRelayPolicy(mode: .auto, order: base, hasHostPolicy: false)
    case .preferOfficial:
      return RelayRegionService.EffectiveRelayPolicy(
        mode: .priority, order: ["official"] + base.filter { $0 != "official" }, hasHostPolicy: true)
    case .preferCommunity:
      return RelayRegionService.EffectiveRelayPolicy(
        mode: .priority, order: ["community"] + base.filter { $0 != "community" }, hasHostPolicy: true)
    case .preferOwn(let origin):
      let slot = "own:\(Relay.origin(of: origin) ?? origin)"
      return RelayRegionService.EffectiveRelayPolicy(
        mode: .priority, order: [slot] + base.filter { $0 != slot }, hasHostPolicy: true)
    case .own:
      return RelayRegionService.EffectiveRelayPolicy(
        mode: .priority,
        order: base.filter { $0.hasPrefix("own:") } + base.filter { !$0.hasPrefix("own:") },
        hasHostPolicy: true)
    case .official:
      return RelayRegionService.EffectiveRelayPolicy(
        mode: .priority,
        order: base.filter { $0 == "official" || $0 == "community" }
          + base.filter { $0 != "official" && $0 != "community" },
        hasHostPolicy: true)
    case .follow:
      if let hostPolicy {
        return RelayRegionService.EffectiveRelayPolicy(mode: hostPolicy.mode, order: base, hasHostPolicy: true)
      }
      return RelayRegionService.EffectiveRelayPolicy(mode: .auto, order: base, hasHostPolicy: false)
    }
  }

  private static func fallbackSlotTier(
    origin: String,
    isOwn: Bool,
    main: String,
    order: [String]
  ) -> Int {
    if isOwn {
      return order.firstIndex(of: "own:\(origin)") ?? order.count
    }
    let normalizedMain = Relay.origin(of: main) ?? main
    if origin != normalizedMain, order.contains("official"), !order.contains("community") {
      return order.firstIndex(of: "official") ?? order.count
    }
    if let comm = order.firstIndex(of: "community") { return comm }
    if let off = order.firstIndex(of: "official") { return off }
    return order.count
  }

  private static func fallbackRelayPlan(
    hostRelay: HostRelay,
    officialNamed: [String],
    ownEndpoints: [OwnRelayEndpoint],
    routePreference: RelayRoutePreference,
    main: String,
    excluding: String?,
    pathTimes: PathTimes,
    sortFallback: ([RelayEndpoint]) -> [RelayEndpoint]
  ) -> (endpoints: [RelayEndpoint], mode: RelayRoutingMode) {
    let effective = fallbackEffectivePolicy(
      hostRelay: hostRelay, ownEndpoints: ownEndpoints, routePreference: routePreference, main: main)
    let normalizedMain = Relay.origin(of: main) ?? main
    let cloudEndpoints = sortFallback(
      officialNamed.map { origin in
        RelayEndpoint(
          origin: origin,
          group: origin == normalizedMain ? .main : .community)
      })
    let rawOwn = ownEndpoints.map {
      RelayEndpoint(origin: $0.url, pin: $0.pin, sendsToken: false, group: nil)
    }
    let includedOwn =
      (routePreference == .official && excluding != nil && !cloudEndpoints.isEmpty)
      ? []
      : rawOwn.filter { own in !cloudEndpoints.contains(where: { $0.origin == own.origin }) }
    let combined = cloudEndpoints + includedOwn
    if effective.mode == .priority {
      let at = ContinuousClock.now
      let annotated = combined.enumerated().map { idx, ep -> (ep: RelayEndpoint, tier: Int, cooling: Bool, idx: Int) in
        let tier = fallbackSlotTier(origin: ep.origin, isOwn: !ep.sendsToken, main: main, order: effective.order)
        let cooling = pathTimes.isCoolingDown("relay \(ep.origin)", at: at)
        var tagged = ep
        tagged.tier = tier
        tagged.coolingDown = cooling
        return (tagged, tier, cooling, idx)
      }
      let sorted = annotated.sorted { a, b in
        if a.cooling != b.cooling { return !a.cooling }
        if a.tier != b.tier { return a.tier < b.tier }
        return a.idx < b.idx
      }
      return (sorted.map(\.ep), .priority)
    }
    return (sortFallback(combined), .auto)
  }

  /// Resolves the effective routing policy and current relay's 0-based priority tier (nil in auto mode).
  private func effectivePolicyAndTier(
    for origin: String?
  ) async -> (policy: RelayRegionService.EffectiveRelayPolicy, currentTier: Int?) {
    guard let hostRelay = host.relay else {
      return (RelayRegionService.EffectiveRelayPolicy(mode: .auto, order: [], hasHostPolicy: false), nil)
    }
    let main = relay?.main ?? Relay.main
    if let regions = relay?.regions {
      let policy = await regions.resolveEffectivePolicy(
        for: host.id, hostRelay: hostRelay, routePreference: usableRoutePreference)
      let tier: Int?
      if let origin, policy.mode == .priority {
        tier = await regions.relayTier(
          for: origin, hostId: host.id, hostRelay: hostRelay, routePreference: usableRoutePreference)
      } else {
        tier = nil
      }
      return (policy, tier)
    }
    let owns = hostRelay.ownEndpoints(main: main)
    let policy = Self.fallbackEffectivePolicy(
      hostRelay: hostRelay, ownEndpoints: owns, routePreference: usableRoutePreference, main: main)
    let tier: Int?
    if let origin, policy.mode == .priority {
      let normalized = Relay.origin(of: origin) ?? origin
      let isOwn = owns.contains(where: { $0.url == normalized }) || Relay.isOwn(normalized, main: main)
      tier = Self.fallbackSlotTier(origin: normalized, isOwn: isOwn, main: main, order: policy.order)
    } else {
      tier = nil
    }
    return (policy, tier)
  }

  private func tierFor(origin: String, policy: RelayRegionService.EffectiveRelayPolicy) async -> Int? {
    guard policy.mode == .priority, let hostRelay = host.relay else { return nil }
    let main = relay?.main ?? Relay.main
    if let regions = relay?.regions {
      return await regions.relayTier(
        for: origin, hostId: host.id, hostRelay: hostRelay, routePreference: usableRoutePreference)
    }
    let normalized = Relay.origin(of: origin) ?? origin
    let owns = hostRelay.ownEndpoints(main: main)
    let isOwn = owns.contains(where: { $0.url == normalized }) || Relay.isOwn(normalized, main: main)
    return Self.fallbackSlotTier(origin: normalized, isOwn: isOwn, main: main, order: policy.order)
  }

  private func clearFailbackTimer() {
    failbackTimer?.cancel()
    failbackTimer = nil
  }

  /// Schedules a background failback probe when running on a lower-priority relay tier in
  /// `.priority` mode, enforcing the anti-flap cooldown (`timing.failbackCooldown`, default 60s)
  /// since the last route transition.
  private func scheduleFailbackCheck() async {
    guard !stopped, !ended, foreground, let session, case .relay(let origin, _, _, _) = session.reach else {
      clearFailbackTimer()
      return
    }
    let (policy, currentTier) = await effectivePolicyAndTier(for: origin)
    guard policy.mode == .priority, let currentTier, currentTier > 0 else {
      clearFailbackTimer()
      return
    }
    let elapsed = ContinuousClock.now - lastMoveAt
    if elapsed >= timing.failbackCooldown {
      clearFailbackTimer()
      compareSoon(.zero)
      return
    }
    guard failbackTimer == nil else { return }
    let wait = timing.failbackCooldown - elapsed
    failbackTimer = Task { [weak self] in
      guard (try? await Task.sleep(for: wait)) != nil else { return }
      await self?.fireFailbackCheck()
    }
  }

  private func fireFailbackCheck() {
    failbackTimer = nil
    guard !stopped, !ended, foreground, session?.reach.isRelay == true else { return }
    compareSoon(.zero)
  }

  /// Builds the official `HostReach` for `origin`, using `nil` / empty names for the main relay
  /// and verified region metadata (never exposing bare IPs as region text) for regional nodes.
  private static func officialReach(origin: String, main: String, regions: RelayRegionService?) async -> HostReach {
    let normalized = Relay.origin(of: origin) ?? origin
    let normalizedMain = Relay.origin(of: main) ?? main
    if normalized == normalizedMain {
      return .relay(origin: origin, region: nil, regionNames: [:], own: false)
    }
    let info = await regions?.regionInfo(origin)
    let region = info?.name ?? Relay.region(of: origin, main: main)
    let regionNames = info?.names ?? [:]
    return .relay(origin: origin, region: region, regionNames: regionNames, own: false)
  }

  /// Whether `reach` goes through the Kettu relay (including bare-IP pinned official regions),
  /// which turning the relay off on this device ends; a relay the host's owner runs is not it.
  private func onKettuRelay(_ reach: HostReach?) -> Bool {
    guard case .relay(_, _, _, let own)? = reach else { return false }
    return !own
  }

  /// An obsolete choice falls back to the host's order. Compare only the slots the company allows.
  private func routeChanged(from previous: RelayRoutePreference) -> Bool {
    let next = usableRoutePreference
    guard previous != next else { return false }
    guard next != host.relayRoutePreference, let relay, relay.recheckOwnRelay != nil else { return true }
    guard let advertised = host.relay else { return false }
    if relay.canUseOfficial && advertised.mayUseOfficial(main: relay.main) { return true }
    let allowed = advertised.ownEndpoints(main: relay.main).filter { !relay.barsOwnRelay(at: $0.url) }
    guard allowed.count > 1 else { return false }
    let slots = Set(allowed.map { "own:\($0.url)" })
    func policy(_ choice: RelayRoutePreference) -> RelayPolicy {
      let resolved = Self.fallbackEffectivePolicy(
        hostRelay: advertised, ownEndpoints: allowed, routePreference: choice, main: relay.main)
      return RelayPolicy(
        mode: resolved.mode, order: resolved.mode == .auto ? [] : resolved.order.filter(slots.contains))
    }
    return policy(previous) != policy(next)
  }

  /// Keep the stored choice, but a withdrawn address has no say in routing or standby rotation.
  private var usableRoutePreference: RelayRoutePreference {
    let choice = host.relayRoutePreference
    guard let relay, relay.recheckOwnRelay != nil else { return choice }
    switch choice {
    case .preferOwn(let origin):
      if relay.barsOwnRelay(at: origin) { return .follow }
    case .own:
      if let origin = host.relay?.ownEndpoint(main: relay.main)?.url, relay.barsOwnRelay(at: origin) {
        return .follow
      }
    default: break
    }
    return choice
  }

  /// Resolves the preferred relay origin for this specific host, or `nil` when neither the per-host
  /// route preference nor the global relay preference matches an available route on this host.
  private func currentPreferredOrigin(comparing current: String? = nil) async -> String? {
    let main = relay?.main ?? Relay.main
    let knownOfficial = await relay?.regions?.officialOrigins() ?? []
    if case .preferOwn(let targetOrigin) = usableRoutePreference {
      let normalized = Relay.origin(of: targetOrigin) ?? targetOrigin
      let owns = host.relay?.ownEndpoints(main: main, officialOrigins: knownOfficial) ?? []
      return owns.contains(where: { $0.url == normalized }) ? normalized : nil
    }
    if usableRoutePreference == .own {
      return host.relay?.ownEndpoint(main: main, officialOrigins: knownOfficial)?.url
    }
    guard let regions = relay?.regions else { return nil }
    let includeOfficial =
      (relay?.allowed() ?? false) && (host.relay?.isOwn(main: main, officialOrigins: knownOfficial) == false)
    let preferred = await regions.preferredOrigin(
      for: host.id,
      hostRelay: host.relay,
      includeOfficial: includeOfficial,
      routePreference: usableRoutePreference,
      comparing: current)
    if let preferred, !knownOfficial.contains(preferred), Relay.isOwn(preferred, main: main),
      relay?.barsOwnRelay(at: preferred) == true
    {
      return nil
    }
    return preferred
  }

  /// Race to the first authenticated address, using the same path selection as the control lane.
  static func openDirectDataPath(
    _ context: DataLaneContext, key: NoiseKeyPair, timeout: Duration
  ) async throws -> (any Transport, DirectAddress, NoiseTransportCiphers) {
    let progress = OSAllocatedUnfairLock(initialState: DataLaneFailure.Direct.unreachable)
    return try await withThrowingTaskGroup(of: Opened.self) { group in
      group.addTask {
        try await Task.sleep(for: timeout)
        throw DataLaneFailure.Direct.timedOut
      }
      group.addTask {
        try await handshake(
          context.addresses, relay: nil, hostKey: context.host.publicKey, key: key, psk: nil, now: { .now }
        ) {
          address in
          do {
            let transport = try await context.connect(address)
            progress.withLock { $0 = .handshake }
            return transport
          } catch TransportError.localNetworkDenied {
            progress.withLock { if $0 != .handshake { $0 = .localNetworkDenied } }
            throw TransportError.localNetworkDenied
          }
        }
      }
      defer { group.cancelAll() }
      do {
        guard let winner = try await group.next(), case .direct(let address) = winner.reach else {
          throw DataLaneFailure.Direct.unreachable
        }
        return (winner.transport, address, winner.ciphers)
      } catch {
        group.cancelAll()
        while let late = await group.nextResult() {
          if case .success(let opened) = late { opened.transport.close() }
        }
        try Task.checkCancellation()
        let result = progress.withLock { $0 }
        if result == .unreachable, error is DataLaneFailure.Direct { throw DataLaneFailure.Direct.timedOut }
        throw result
      }
    }
  }

  /// Connects to every address and through the relay at once, and returns the first connection
  /// whose handshake finishes; the others are closed. With `psk` it is the pairing handshake: when
  /// none finishes and a route took the connection and dropped it, it throws `Refused`. Another
  /// route may still finish meanwhile, as a proxy that takes every connection drops those it
  /// cannot pass on. Otherwise it throws `Missed`, with what the relay said. With `limit` that is all
  /// the time an address has, however long the relay takes.
  private static func handshake(
    _ addresses: [DirectAddress], within limit: Duration? = nil, relay: RelayRoute?, hostKey: Data,
    key: NoiseKeyPair, psk: Data?,
    now: @escaping @Sendable () -> ContinuousClock.Instant, connect: @escaping Connect
  ) async throws -> Opened {
    try await withThrowingTaskGroup(of: Opened.self) { group in
      @Sendable func shake(_ transport: any Transport, _ reach: HostReach) async throws -> Opened {
        try await Self.shake(transport, reach, hostKey: hostKey, key: key, psk: psk, now: now)
      }
      for address in addresses {
        group.addTask {
          let dial = Task { try await shake(try await connect(address), .direct(address)) }
          let deadline = Task {
            guard let limit, (try? await Task.sleep(for: limit)) != nil else { return }
            dial.cancel()
          }
          defer { deadline.cancel() }
          return try await withTaskCancellationHandler {
            try await dial.value
          } onCancel: {
            dial.cancel()
          }
        }
      }
      if let relay {
        group.addTask {
          let (transport, reach) = try await relay()
          return try await shake(transport, reach)
        }
      }
      var problem: RelayProblem?
      var refused = false
      while let result = await group.nextResult() {
        switch result {
        case .success(let won):
          // A withdrawn relay must not cancel another address still handshaking.
          guard !won.transport.relayWithdrawn else { continue }
          group.cancelAll()
          // One that finished meanwhile is closed too.
          while let other = await group.nextResult() {
            if case .success(let late) = other { late.transport.close() }
          }
          return won
        case .failure(let error):
          if error is Refused { refused = true }
          if let missed = error as? Missed { problem = missed.relay }
        }
      }
      // A relay that never answered within the round is as unreachable as one that refused.
      throw refused && psk != nil ? Refused() : Missed(relay: problem ?? (relay == nil ? nil : .unreachable))
    }
  }

  /// The Noise handshake as the initiator on a connection just opened, timed from the first
  /// message out to the answer in. The connection is closed when it fails.
  private static func shake(
    _ transport: any Transport, _ reach: HostReach, hostKey: Data, key: NoiseKeyPair, psk: Data?,
    now: @Sendable () -> ContinuousClock.Instant
  ) async throws -> Opened {
    do {
      var handshake = try NoiseHandshake(
        pattern: psk == nil ? .ik : .ikpsk1, role: .initiator(remoteStaticKey: hostKey), staticKey: key, psk: psk)
      let started = now()
      try transport.send(try handshake.writeMessage())
      let reply: Data
      do {
        reply = try await transport.receive()
      } catch {
        // A transport ends its reads when cancelled; that is the deadline, not the host.
        if Task.isCancelled || transport.relayWithdrawn { throw error }
        throw Refused()
      }
      let rtt = now() - started
      _ = try handshake.readMessage(reply)
      let handshakeHash = try handshake.handshakeHash
      return Opened(
        transport: transport, ciphers: try handshake.split(), handshakeHash: handshakeHash, reach: reach, rtt: rtt)
    } catch {
      transport.close()
      throw error
    }
  }

  // MARK: Moving

  /// Compares the paths after `delay`, once, however often it is asked meanwhile, the soonest.
  private func compareSoon(_ delay: Duration) {
    guard !stopped, !ended else { return }
    let at = ContinuousClock.now + delay
    if compareTimer != nil, let compareAt, compareAt <= at { return }
    compareTimer?.cancel()
    clearFailbackTimer()
    compareAt = at
    compareTimer = Task { [weak self] in
      guard (try? await Task.sleep(until: at)) != nil else { return }
      await self?.compareNow()
    }
  }

  /// Tries the paths again that a comparison left in doubt, unless another comparison comes first.
  private func compareAgain() {
    guard !stopped, !ended else { return }
    clearCompareAgain()
    compareAgainTimer = Task { [weak self, wait = timing.compareAgain] in
      guard (try? await Task.sleep(for: wait)) != nil else { return }
      await self?.compareDoubted()
    }
  }

  private func compareDoubted() async {
    compareAgainTimer = nil
    await compareNow(again: true)
  }

  private func clearCompareAgain() {
    compareAgainTimer?.cancel()
    compareAgainTimer = nil
  }

  private func pingPath() {
    if uploadQueue.pacing { pings?.hold(at: timing.now()) }
    uploadQueue.pinged(on: connection, path: true)
    sendJSON(["type": "ping"])
  }

  /// Does what timing the path asks for next.
  private func timePath(_ step: PathPings.Step) {
    if pings?.checking == nil { endCheck() }
    let now = timing.now()
    if pings?.foundBacklog == true { compareSoon(compareSchedule.backlogDelay(at: now)) }
    if let since = pings?.heldUpSince, let session, foreground, !inUse, !cellularOnly,
      session.features.contains(PathTrial.feature), times.question(session.reach.pathKey, at: now)
    {
      compareSoon(compareSchedule.worseDelay(since: since, at: now))
    }
    switch step {
    case .nothing: break
    case .check(let check, let limit):
      let current = connection
      // The heartbeat alone ends a silent connection, so this ping is not one of its own.
      pingPath()
      checkTimer = Task { [weak self] in
        guard (try? await Task.sleep(for: limit)) != nil else { return }
        await self?.checkUnanswered(check, on: current)
      }
    case .slow(let since):
      if let key = pings?.key, times.hasRisen(key, at: now) {
        compareSoon(compareSchedule.worseDelay(since: since, at: now))
      } else {
        compareSoon(compareSchedule.slowPingDelay(since: since, at: now))
      }
    }
  }

  private func checkUnanswered(_ check: PathPings.Check, on connection: Int) {
    guard self.connection == connection, let step = pings?.unanswered(check, &times, at: timing.now()) else { return }
    timePath(step)
  }

  /// Times the path no more until the next ping, as its connection is about to change.
  private func stopTiming() {
    pings?.stop()
    endCheck()
  }

  private func endCheck() {
    checkTimer?.cancel()
    checkTimer = nil
    let waiting = checkWaiters
    checkWaiters = []
    for waiter in waiting { waiter.resume() }
  }

  /// Returns once no check is under way, before which a comparison might go by a stall.
  private func pathChecked() async {
    guard pings?.checking != nil else { return }
    await withCheckedContinuation { checkWaiters.append($0) }
  }

  /// Whether a comparison is due as a ping is late, which the connection may yet answer.
  private var isEarlyCompare: Bool { earlyCompareConnection == connection && isPingPending }

  /// Whether the app has been in the background for as long as a host waits to hear from this device
  /// before it gives a connection up.
  private var isGivenUp: Bool { awaySince.map { ContinuousClock.now - $0 >= timing.hostSilence } ?? false }

  /// Whether this device left after `time`, for another network or for the background until the host
  /// gave its connections up. What last worked then, or was dialed then, ended with that, which says
  /// nothing of its path.
  private func left(since time: ContinuousClock.Instant) -> Bool {
    isGivenUp || leftAt.map { time < $0 } ?? false
  }

  /// Counts a failure of the path, which is tried after the others for a while, unless this device
  /// left since `alive`, when its connection last answered or its dial began.
  private func failed(_ reach: HostReach, since alive: ContinuousClock.Instant, unexpectedDrop: Bool = false) async {
    guard !left(since: alive) else { return }
    times.failed(reach.pathKey)
    if case .relay(let origin, _, _, _) = reach {
      await relay?.regions?.failed(origin: origin, unexpected: unexpectedDrop)
    }
  }

  /// A relay's try ended. One that did not reach it is a failure of its path, unless this device left
  /// since it was dialed. The region service counts the tries of a cloud relay (including bare-IP
  /// pinned regions) for the day and records its failure itself, never an owner-run relay's.
  private func relayDialed(
    _ origin: String, _ attempt: RelayAttempt, isOfficial: Bool, since began: ContinuousClock.Instant
  ) async {
    if attempt == .unreachable {
      guard !left(since: began) else { return }
      times.failed("relay \(origin)")
      if !isOfficial { await relay?.regions?.failed(origin: origin) }
    }
    if isOfficial { await relay?.regions?.dialed(origin, attempt) }
  }

  /// Whether a move would cut off something in use: a remote desktop through a node of its own, which
  /// a host may end with the connection it was asked for on, or the view of a window an agent uses.
  private var inUse: Bool { !rdViewers.isEmpty || !rdOpening.isEmpty || !windows.isEmpty }

  /// Has the paths compared once nothing is in use, rather than now. No path is tried meanwhile,
  /// however often a comparison is asked for.
  private func putOffCompare() {
    putOff = true
    useEnded()
    guard putOff, isPingPending, putOffPing != pingedAt else { return }
    // As after the network changed: a connection that went is left before its ping is given up.
    putOffPing = pingedAt
    putOffTimer?.cancel()
    putOffTimer = Task { [weak self, connection, pingedAt, wait = timing.relayWaitingEarlyCompare] in
      guard (try? await Task.sleep(for: wait)) != nil else { return }
      await self?.compareUnanswered(pingedAt, on: connection)
    }
  }

  private func compareUnanswered(_ ping: ContinuousClock.Instant?, on connection: Int) {
    guard self.connection == connection, pingedAt == ping, isPingPending else { return }
    earlyCompareConnection = connection
    comparison?.skip()
    // Closing the desktop cancels putOffTimer even if the probe has already started.
    compareSoon(.zero)
  }

  /// Something in use may have ended: a comparison put off begins, unless more is in use.
  private func useEnded() {
    guard putOff, session != nil, !inUse else { return }
    clearPutOff()
    compareSoon(.zero)
  }

  private func clearPutOff() {
    putOff = false
    putOffTimer?.cancel()
    putOffTimer = nil
    putOffPing = nil
  }

  /// `reach` as ranking knows it, with what its relay counts slower for its load.
  private static func pathRef(_ reach: HostReach, _ penalties: [String: Int]) -> PathRef {
    guard case .relay(let origin, _, _, let isOwn) = reach, !isOwn else { return PathRef(reach) }
    return PathRef(reach, penaltyMs: penalties[Relay.origin(of: origin) ?? origin] ?? 0)
  }

  static func mayMove(to reach: HostReach, via access: RelayAccess?) async -> Bool {
    if access?.barsOwnRelay(reach) == true { return false }
    guard case .relay(let origin, _, _, false) = reach else { return true }
    guard let access else { return false }
    if let regions = access.regions, await regions.excludes(origin, comparing: true) { return false }
    return access.canUseOfficial
  }

  private func cancelComparison() {
    comparison?.opening?.cancel()
    comparison?.skip()
    comparison = nil
  }

  private func trialPath(_ opened: inout Opened, penalties: [String: Int]) -> PathTrial.Path {
    let transport = opened.transport as? HandoffTransport ?? HandoffTransport(opened.transport)
    let connection = AsideConnection(
      transport: transport, channel: NoiseChannel(ciphers: opened.ciphers), reach: opened.reach,
      quiet: timing.quiet, answer: timing.answer, trial: true, events: { _, _ in })
    opened.trial = connection
    return PathTrial.Path(
      ref: Self.pathRef(opened.reach, penalties), connection: connection,
      handshakeMs: opened.rtt / .milliseconds(1), access: relay)
  }

  /// Tries the host's other paths, each to a finished handshake, and moves the session to the best
  /// when it is clearly better by composite score; when `failing` (or an early-compare relay ping
  /// remains unanswered), moves to the best other path that opened. With `again` it tries only those
  /// that the last comparison left in doubt. While a move would cut off something in use, only a
  /// failing path is left, or one for the relay somebody just picked; any other comparison waits.
  /// Returns whether the session moved.
  @discardableResult
  private func compareNow(failing: Bool = false, again: Bool = false) async -> Bool {
    if !again {
      compareTimer = nil
      compareAt = nil
    }
    if let comparison {
      guard failing || isEarlyCompare else { return false }
      let current = connection
      let unanswered = pingedAt
      comparison.draining = comparison.draining || failing
      comparison.skip()
      await withCheckedContinuation { comparison.waiters.append($0) }
      if moved != nil || connection != current { return true }
      // The old round may have been limited to a manual pick or a doubtful path.
      // Retry without that restriction only for the very same unanswered heartbeat.
      guard failing || (isEarlyCompare && pingedAt == unanswered) else { return false }
    }
    if !failing, !isEarlyCompare, !changedNetwork, !asked {
      let current = connection
      await pathChecked()
      guard connection == current else { return false }
    }
    let isEarlyCompare = isEarlyCompare
    guard failing || isEarlyCompare || leaving == 0 else { return false }
    guard !stopped, !ended, foreground || failing || isEarlyCompare, comparison == nil, !holdsRequests, let session,
      resumeToken != nil, session.version >= resumeVersion
    else { return false }
    if earlyCompareConnection == connection { earlyCompareConnection = nil }
    let from = connection
    let current = session.reach
    let suspect = failing || isEarlyCompare
    // A relay picked meanwhile makes it a comparison like any other.
    let again = again && !suspect && !asked
    let picked = asked
    if !suspect, !picked, inUse {
      putOffCompare()
      return false
    }
    let round = Comparison()
    comparison = round
    let switched = changedNetwork
    changedNetwork = false
    defer {
      for waiter in round.waiters { waiter.resume() }
      if comparison === round {
        comparison = nil
        if asked, moved == nil {
          compareSoon(.zero)
        } else if foreground, moved == nil, failbackTimer == nil, times.awayFrom(current.pathKey, at: timing.now()) {
          compareSoon(PathTimes.awayCompareMs)
        }
      }
    }
    if suspect { leaving += 1 }
    defer { if suspect { leaving -= 1 } }
    // One off a failing path takes the best there is, whatever was picked.
    if !suspect { asked = false }
    let currentOrigin: String? = if case .relay(let origin, _, _, _) = current { origin } else { nil }
    let preferredOrigin: String? = suspect ? nil : await currentPreferredOrigin(comparing: currentOrigin)
    let knownOfficial = await relay?.regions?.officialOrigins() ?? []
    let (effectivePolicy, currentTier) = await effectivePolicyAndTier(for: currentOrigin)
    let automatic = !suspect && !picked && !switched && preferredOrigin == nil && effectivePolicy.mode == .auto
    let paired = pairing == nil && pendingHost?.isPending != true && !discardingPairing
    var backlogMs = automatic && paired && !again ? pings?.backlogMs(times, at: timing.now()) ?? 0 : 0
    let mayTry = automatic && paired && foreground && !cellularOnly && session.features.contains(PathTrial.feature)
    let failbackReady = ContinuousClock.now - lastMoveAt >= timing.failbackCooldown
    let lockedOnPreferred = !suspect && current.isRelay && preferredOrigin != nil && currentOrigin == preferredOrigin
    let preferOfficialOverOwn =
      !suspect && host.relayRoutePreference == .official && (relay?.allowed() ?? false)
      && host.relay?.isOwn(main: relay?.main ?? Relay.main, officialOrigins: knownOfficial) == false
    // What another relay has to beat. One that would goes before those that only rank higher, as few
    // are tried; off a failing path any will do, and a preferred one is tried first anyway.
    let toBeat: Double? =
      suspect || preferredOrigin != nil
      ? nil : times.score(Self.pathRef(current, await relay?.regions?.regionPenalties() ?? [:]))
    var candidates: [Candidate] = []
    let connect = connect
    for address in dialableAddresses where address.key != session.address?.key {
      if again, !times.inDoubt(HostReach.direct(address).pathKey) { continue }
      candidates.append(
        Candidate { (try await connect(address), .direct(address)) })
    }
    let rawKept = standby?.isStanding == true ? standby : nil
    let kept: AsideConnection?
    if let rawKept, !(await standbyReachAllowed(rawKept.reach, owner: rawKept.account)) {
      if standby === rawKept { standby = nil }
      rawKept.close()
      kept = nil
    } else {
      kept = rawKept
    }
    if mayTry, backlogMs > 0 {
      let origins = await carrierOrigins(current: current, excluding: currentOrigin, standby: kept?.reach)
      for origin in origins {
        if let route = await relayRoute(comparing: round.relays, excluding: currentOrigin, onlyOrigin: origin) {
          candidates.append(Candidate(open: route))
        }
      }
    } else if case .relay(let origin, _, _, _) = current {
      if !lockedOnPreferred {
        if let preferredOrigin, effectivePolicy.mode == .priority, usableRoutePreference == .follow {
          if let route = await relayRoute(comparing: round.relays, excluding: origin, onlyPicked: preferredOrigin) {
            candidates.append(Candidate(open: route))
          }
        } else if !suspect, effectivePolicy.mode == .priority, let currentTier {
          if currentTier > 0, !again {
            if failbackReady {
              if let higherRoute = await relayRoute(
                comparing: round.relays, excluding: origin, maxTier: currentTier - 1, skipDisconnectedOwn: true)
              {
                candidates.append(Candidate(open: higherRoute))
              }
            } else {
              await scheduleFailbackCheck()
            }
          }
          if let sameTierRoute = await relayRoute(
            comparing: round.relays, excluding: origin, onlyInDoubt: again, exactTier: currentTier, beating: toBeat)
          {
            candidates.append(Candidate(open: sameTierRoute))
          }
        } else if let route = await relayRoute(
          comparing: round.relays, excluding: origin, onlyInDoubt: again, beating: toBeat)
        {
          candidates.append(Candidate(open: route))
        }
      }
    } else if standby == nil, let route = await relayRoute(comparing: round.relays, onlyInDoubt: again) {
      candidates.append(Candidate(open: route))
    }
    guard !candidates.isEmpty || kept != nil, let key = try? deviceKey() else { return false }
    var beside: Candidate?
    if mayTry, backlogMs == 0, times.inQuestion(current.pathKey, at: timing.now()) {
      if let address = session.address, dialableAddresses.contains(address) {
        beside = Candidate { (try await connect(address), .direct(address)) }
      } else if let currentOrigin,
        let route = await relayRoute(comparing: round.relays, besideSession: true, onlyOrigin: currentOrigin)
      {
        beside = Candidate(open: route)
      }
    }
    guard comparison === round, connection == from, !stopped else { return false }
    let began = ContinuousClock.now
    compareSchedule.started(at: timing.now())
    clearCompareAgain()
    let hostKey = host.publicKey
    let opening = Task { [candidates, timing] in
      await Self.probe(candidates, hostKey: hostKey, key: key, limit: timing.probe, now: timing.now)
    }
    round.opening = opening
    if let beside, !round.skipped {
      round.beside = Task { [timing] in
        await Self.probe([beside], hostKey: hostKey, key: key, limit: timing.probe, now: timing.now)
      }
    }
    let probed = await opening.value
    let ownResult = await round.beside?.value.first
    var own: Opened?
    if case .opened(let path)? = ownResult { own = path }
    defer { own?.close() }
    guard comparison === round, connection == from else {
      for case .opened(let path) in probed { path.close() }
      return false
    }
    var opened: [Opened] = []
    for result in probed {
      switch result {
      case .opened(let path):
        times.sample(path.reach.pathKey, path.rtt, at: timing.now())
        opened.append(path)
      case .failed(let reach):
        if let reach { await failed(reach, since: began) }
      }
    }
    let penalties = await relay?.regions?.regionPenalties() ?? [:]
    guard comparison === round, !stopped, connection == from, self.session != nil, !holdsRequests else {
      for path in opened { path.close() }
      return false
    }
    func makePathRef(_ reach: HostReach) -> PathRef { Self.pathRef(reach, penalties) }
    let currentPath = makePathRef(current)
    let keptPath = kept.map { makePathRef($0.reach) }
    if mayTry, !round.skipped, !inUse, foreground {
      var trials = opened.indices.map { trialPath(&opened[$0], penalties: penalties) }
      if let kept, let keptPath, kept.isStanding {
        let ms = kept.handshakeMs ?? times.rtt(keptPath.key) ?? 0
        trials.append(PathTrial.Path(ref: keptPath, connection: kept, handshakeMs: ms, access: relay))
      }
      let besidePath: PathTrial.Path?
      if var other = own {
        besidePath = trialPath(&other, penalties: penalties)
        own = other
      } else {
        besidePath = nil
      }
      let reading = pings?.reading(at: timing.now())
      let trying = Task { [times, trials, timing, backlogMs] in
        await PathTrial.run(
          times: times, current: currentPath, paths: trials, beside: besidePath, backlog: backlogMs > 0,
          now: timing.now, pause: timing.trialPause)
      }
      round.trial = trying
      let results = await trying.value
      round.trial = nil
      guard comparison === round, connection == from, !stopped, !holdsRequests else {
        for path in opened { path.close() }
        return false
      }
      if !round.skipped {
        let at = timing.now()
        for (key, result) in results {
          if key == current.pathKey, let reading,
            let more = pings?.countMore(since: reading, at: at), more >= Double(PathTimes.burstBytes)
          {
            times.disturbed(key, at: at)
          } else {
            result.record(key, in: &times, at: at)
          }
        }
      }
    }
    own?.close()
    own = nil
    // Another socket may have reported the drain. Ignore even a cached winning rate.
    var usable: [Opened] = []
    for path in opened {
      if await Self.mayMove(to: path.reach, via: relay), !path.unavailable, path.trial?.isOpen != false {
        usable.append(path)
      } else {
        path.close()
      }
    }
    opened = usable
    let canPromote: Bool
    if let kept {
      let allowed = await standbyReachAllowed(kept.reach, owner: kept.account)
      let available = await Self.mayMove(to: kept.reach, via: relay)
      canPromote = allowed && available && standby === kept
    } else {
      canPromote = false
    }
    guard comparison === round, connection == from else {
      for path in opened { path.close() }
      return false
    }
    if relay?.canUseOfficial != true || host.belongsElsewhere(signedIn: account()) {
      opened.removeAll { path in
        guard onKettuRelay(path.reach) else { return false }
        path.close()
        return true
      }
    }
    if round.skipped { backlogMs = 0 }
    let effectiveFailing = failing || round.draining || ((isEarlyCompare || round.skipped) && isPingPending)
    var paths = opened.map { makePathRef($0.reach) }
    if canPromote, let keptPath, kept?.isStanding == true, kept?.transport.relay?.isDraining != true {
      paths.insert(keptPath, at: 0)
    }
    let at = timing.now()
    let target: PathRef?
    if backlogMs > 0 {
      target = times.shouldCarry(from: currentPath, paths: paths, lastedMs: backlogMs, at: at)
    } else {
      let ranked = times.rank([currentPath] + paths, at: at)
      let best = effectiveFailing ? ranked.first { $0.key != currentPath.key } : ranked.first
      target = best.flatMap {
        times.shouldMove(from: currentPath, to: $0, failing: effectiveFailing, at: at) ? $0 : nil
      }
    }
    var preferredIndex: Int?
    if !effectiveFailing, !lockedOnPreferred, current.isRelay {
      if let preferredOrigin {
        preferredIndex = opened.firstIndex {
          if case .relay(let origin, _, _, _) = $0.reach { origin == preferredOrigin } else { false }
        }
      } else if preferOfficialOverOwn, !onKettuRelay(current) {
        preferredIndex = opened.firstIndex { onKettuRelay($0.reach) }
      }
    }
    var chosen: Int?
    if let target, !target.relay, let directIndex = opened.firstIndex(where: { $0.reach.pathKey == target.key }) {
      chosen = directIndex
    } else if let preferredIndex {
      chosen = preferredIndex
    } else if !effectiveFailing, preferredOrigin != nil, current.isRelay {
      // Only lock relay-to-relay switching when the preference actually applies to this host.
      chosen = target.flatMap { target in
        opened.firstIndex { $0.reach.pathKey == target.key && !$0.reach.isRelay }
      }
    } else if !effectiveFailing, effectivePolicy.mode == .priority, let currentTier, current.isRelay {
      // Priority mode anti-flap auto-failback + same-tier RTT improvement without downgrading tiers.
      var picked: Int?
      if currentTier > 0, ContinuousClock.now - lastMoveAt >= timing.failbackCooldown {
        var higherCandidates: [(index: Int, tier: Int, pathRef: PathRef)] = []
        for (idx, path) in opened.enumerated() {
          guard case .relay(let candOrigin, _, _, _) = path.reach,
            let candTier = await tierFor(origin: candOrigin, policy: effectivePolicy),
            candTier < currentTier
          else { continue }
          higherCandidates.append((idx, candTier, makePathRef(path.reach)))
        }
        if let bestTier = higherCandidates.map(\.tier).min() {
          let bestTierItems = higherCandidates.filter { $0.tier == bestTier }
          let rankedBest = times.rank(bestTierItems.map(\.pathRef))
          if let fastest = rankedBest.first,
            let matched = bestTierItems.first(where: { $0.pathRef.key == fastest.key })
          {
            picked = matched.index
          } else {
            picked = bestTierItems.first?.index
          }
        }
      }
      if picked == nil {
        var sameTierPaths: [(index: Int, pathRef: PathRef)] = []
        for (idx, path) in opened.enumerated() {
          guard case .relay(let candOrigin, _, _, _) = path.reach,
            let candTier = await tierFor(origin: candOrigin, policy: effectivePolicy),
            candTier == currentTier
          else { continue }
          sameTierPaths.append((idx, makePathRef(path.reach)))
        }
        if !sameTierPaths.isEmpty {
          let rankedSame = times.rank([currentPath] + sameTierPaths.map(\.pathRef))
          if let bestSame = rankedSame.first,
            times.shouldMove(from: currentPath, to: bestSame, failing: false),
            let matched = sameTierPaths.first(where: { $0.pathRef.key == bestSame.key })
          {
            picked = matched.index
          }
        }
      }
      chosen = picked
    } else if !effectiveFailing, preferOfficialOverOwn, current.isRelay, onKettuRelay(current) {
      chosen = target.flatMap { target in
        opened.firstIndex { $0.reach.pathKey == target.key && (!$0.reach.isRelay || onKettuRelay($0.reach)) }
      }
    } else {
      chosen = target.flatMap { target in opened.firstIndex { $0.reach.pathKey == target.key } }
    }
    guard comparison === round, connection == from else {
      for path in opened { path.close() }
      return false
    }
    var takesOver = chosen == nil && target != nil && target?.key == keptPath?.key
    // The path answered after all, or its use began during the handshakes.
    let waits = (chosen != nil || takesOver) && !effectiveFailing && !picked && inUse
    if waits {
      chosen = nil
      takesOver = false
    }
    for (index, path) in opened.enumerated() where index != chosen { path.close() }
    if !again, backlogMs == 0 {
      let next = chosen.map { makePathRef(opened[$0].reach) } ?? (takesOver ? target : nil)
      let others = opened.indices.filter { $0 != chosen }.map { makePathRef(opened[$0].reach) }
      let doubted = others.filter { times.doubt($0, from: next ?? currentPath, at: timing.now()) }
      if !doubted.isEmpty { compareAgain() }
    }
    if let chosen {
      let moved = await move(to: opened[chosen], from: from, round: round)
      if moved, !effectiveFailing, preferredOrigin == nil {
        times.moved(from: current.pathKey, to: opened[chosen].reach.pathKey, backlog: backlogMs > 0, at: timing.now())
      }
      if moved && !failing && effectiveFailing { await failed(current, since: session.answeredAt) }
      return moved
    }
    // The standby is the faster path: it takes the session over, and the host drops the other.
    if let kept, takesOver {
      let took = await takeOver(kept, from: from)
      if took, !effectiveFailing, preferredOrigin == nil {
        times.moved(from: current.pathKey, to: kept.reach.pathKey, backlog: backlogMs > 0, at: timing.now())
      }
      if took && !failing && effectiveFailing { await failed(current, since: session.answeredAt) }
      return took
    }
    if waits { putOffCompare() } else { times.settled(currentPath.key, at: timing.now()) }
    return false
  }

  /// Opens every candidate at once and finishes its handshake without a hello, for its round trip.
  /// Returns once each opened or failed, or after `limit`, which fails the rest, in their order.
  private static func probe(
    _ candidates: [Candidate], hostKey: Data, key: NoiseKeyPair, limit: Duration,
    now: @escaping @Sendable () -> ContinuousClock.Instant
  ) async -> [ProbeResult] {
    guard !candidates.isEmpty, !Task.isCancelled else { return [] }
    return await withTaskGroup(of: (Int, ProbeResult).self) { group in
      for (index, candidate) in candidates.enumerated() {
        group.addTask {
          guard let (transport, reach) = try? await candidate.open() else { return (index, .failed(reach: nil)) }
          guard let opened = try? await shake(transport, reach, hostKey: hostKey, key: key, psk: nil, now: now) else {
            return (index, .failed(reach: reach))
          }
          return (index, .opened(opened))
        }
      }
      group.addTask {
        try? await Task.sleep(for: limit)
        return (-1, .failed(reach: nil))
      }
      var results = [ProbeResult](repeating: .failed(reach: nil), count: candidates.count)
      var settled = 0
      for await (index, outcome) in group {
        guard index >= 0 else {
          group.cancelAll()
          continue
        }
        results[index] = outcome
        settled += 1
        if settled == candidates.count { group.cancelAll() }
      }
      return results
    }
  }

  /// Moves the device session onto a connection whose handshake just finished, unless the one it
  /// is on ended meanwhile. From the hello on, what the old connection brings waits unread: a host
  /// that takes the session over sends it again after the hello's count. Leaving the relay for a
  /// path without one, a host that keeps a standby keeps the relay connection as it, and drops it
  /// otherwise. Without a welcome the session stays where it was, taken back from a host that may
  /// have moved it already. Returns whether it moved.
  private func move(to target: Opened, from connection: Int, round: Comparison) async -> Bool {
    guard !stopped, self.connection == connection, let current = session, !holdsRequests, let token = resumeToken
    else {
      target.close()
      return false
    }
    let resume = ResumeRequest(token: token, received: received)
    let standbys = current.features.contains(standbyFeature)
    let keep = standbys && current.reach.isRelay && !target.reach.isRelay && current.transport is HandoffTransport
    stopTiming()
    let client = helloClient()
    let epoch = officialPolicyEpoch
    moving = (target.transport, target.reach, client.account, false)
    let transport: any Transport
    let readyChannel: NoiseChannel
    if let trial = target.trial {
      guard let ready = await trial.finishTrial(), !stopped, self.connection == connection else {
        target.transport.close()
        endMoving()
        return false
      }
      transport = trial.transport
      readyChannel = ready
    } else {
      transport = target.transport
      readyChannel = NoiseChannel(ciphers: target.ciphers)
    }
    guard await Self.mayMove(to: target.reach, via: relay), !target.unavailable,
      permitsHandoff(to: target.reach, owner: client.account),
      comparison === round, !stopped, self.connection == connection
    else {
      transport.close()
      endMoving()
      return false
    }
    let greeted = await greet(
      transport, readyChannel, client: client, resume: resume, regions: relay?.regions != nil,
      standby: keep ? .keep : nil, p2p: peers != nil, limit: timing.attempt)
    guard let (channel, welcome) = greeted, await Self.mayMove(to: target.reach, via: relay),
      permitsHandoff(to: target.reach, owner: client.account),
      !target.unavailable, !stopped, self.connection == connection, session != nil
    else {
      target.transport.close()
      if handoffWithdrawn {
        endMoving()
        return false
      }
      await failed(target.reach, since: target.openedAt)
      if !stopped, self.connection == connection, session != nil, standbys {
        Logger.remote.info("The new path got no welcome; taking the session back")
        reclaim(resume)
      } else {
        Logger.remote.info("The new path got no welcome; staying on the one before")
      }
      endMoving()
      return false
    }
    let next = Session(
      transport: transport, channel: channel, account: client.account, officialEpoch: epoch, reach: target.reach)
    let signedIn = account()
    guard relayAllowed(next, signedIn: signedIn), welcomeAllowed(welcome, signedIn: signedIn) else {
      transport.close()
      if !stopped, self.connection == connection, session != nil, standbys { reclaim(resume) }
      endMoving()
      return false
    }
    Logger.remote.info("Moving the device session to another path")
    moved = Move(session: next, welcome: welcome, resume: resume)
    keepAside = keep && session?.withdrawn == false
    // serve() sees the move once its read is let go of, or the connection ends under it.
    if keepAside, let handoff = current.transport as? HandoffTransport {
      handoff.release()
    } else {
      current.transport.close()
    }
    endMoving()
    return true
  }

  /// The standby takes the session over while the session's connection still works, as when it is
  /// the faster path; the host drops the other connection.
  private func takeOver(_ kept: AsideConnection, from connection: Int) async -> Bool {
    guard !stopped, self.connection == connection, session != nil, !holdsRequests, kept === standby else {
      return false
    }
    guard await standbyReachAllowed(kept.reach, owner: kept.account) else {
      if standby === kept { standby = nil }
      kept.close()
      return false
    }
    guard !stopped, self.connection == connection, let current = session, !holdsRequests, kept === standby else {
      return false
    }
    standby = nil
    stopTiming()
    moving = (kept.transport, kept.reach, kept.account, false)
    guard let move = await promote(kept).move, !stopped, self.connection == connection, session != nil else {
      Logger.remote.info("The standby could not take the session over")
      endMoving()
      return false
    }
    // This promotion itself holds requests. Verify it still owns the move after the policy check.
    guard await standbyReachAllowed(move.session.reach, owner: move.session.account),
      !move.session.transport.relayWithdrawn, permitsHandoff(to: move.session.reach, owner: move.session.account),
      !stopped, !ended, self.connection == connection, session?.withdrawn == false, !reclaiming, !promoting,
      let transport = moving?.transport as? HandoffTransport, transport === kept.transport
    else {
      Logger.remote.info("Dropping promoted standby that is no longer allowed")
      move.session.transport.close()
      endMoving()
      return false
    }
    Logger.remote.info("Moving the device session to the standby")
    moved = move
    current.transport.close()
    endMoving()
    return true
  }

  private var handoffWithdrawn: Bool {
    guard let moving, moving.sent else { return false }
    return moving.transport.relayWithdrawn || !permitsHandoff(to: moving.reach, owner: moving.account)
  }

  /// Once the host has read a promotion or resuming hello, it may already have closed the old
  /// connection and rotated the resume token. Leave unsent calls queued for the next welcome.
  private func redialAfterHandoff() {
    session?.awaitingRedial = true
    session?.intentionalClose = true
    session?.transport.close()
  }

  private func endMoving() {
    if moved == nil && handoffWithdrawn { redialAfterHandoff() }
    moving = nil
    moveWaiter?.resume()
    moveWaiter = nil
    // What was asked meanwhile goes on the connection the session stayed on; after a move, on the
    // new one once the run loop is on it.
    if moved == nil && session?.awaitingRedial != true {
      admitUploads()
      flushQueued()
    }
  }

  /// Requests wait instead of going out, while the session's connection may be about to change.
  private var holdsRequests: Bool {
    moving != nil || session?.awaitingRedial == true || reclaiming || promoting
      || (moved != nil && relay?.recheckOwnRelay != nil)
  }

  private func flushQueued() {
    tellRDEnded()
    guard session != nil, !holdsRequests, !queued.isEmpty || !pausedResends.isEmpty else { return }
    let waiting = pausedResends.isEmpty ? queued : (queued + pausedResends).sorted()
    queued = []
    pausedResends.removeAll()
    for id in waiting { send(id) }
  }

  /// After a move that got no welcome, asks the host to go on with the session on its connection:
  /// the host may have read that hello and moved the session already. The host's welcome follows,
  /// then again what it sent after `received`.
  private func reclaim(_ resume: ResumeRequest) {
    reclaimed = resume
    reclaiming = true
    if !sendJSON(["type": "standby.promote", "received": .int(resume.received)]) { return }
    let current = connection
    Task { [weak self, limit = timing.promote] in
      guard (try? await Task.sleep(for: limit)) != nil else { return }
      await self?.reclaimTimedOut(current)
    }
  }

  private func reclaimTimedOut(_ connection: Int) {
    guard reclaiming, self.connection == connection else { return }
    Logger.remote.info("The host did not take the session back; reconnecting")
    session?.transport.close()
  }

  /// Takes the session over on a connection kept aside: the host answers with a welcome naming what
  /// it read, as for a resuming hello. Only a withdrawal after sending can require a protected redial.
  private func promote(_ kept: AsideConnection) async -> (move: Move?, withdrawnAfterSend: Bool) {
    let epoch = officialPolicyEpoch
    guard await Self.mayMove(to: kept.reach, via: relay), !kept.transport.relayWithdrawn,
      kept.transport.relay?.isDraining != true,
      permitsHandoff(to: kept.reach, owner: kept.account),
      !stopped, let token = resumeToken
    else {
      kept.close()
      return (nil, false)
    }
    let resume = ResumeRequest(token: token, received: received)
    guard let (transport, channel) = await kept.promote(received: received) else {
      await failed(kept.reach, since: kept.heardAt)
      return (nil, false)
    }
    // The automatic promotion after a drop has no old connection or pending move.
    if (moving?.transport as? HandoffTransport) === transport { moving?.sent = true }
    guard let (channel, welcome) = await Self.welcome(on: transport, channel, limit: timing.promote),
      await Self.mayMove(to: kept.reach, via: relay), !transport.relayWithdrawn, transport.relay?.isDraining != true,
      permitsHandoff(to: kept.reach, owner: kept.account)
    else {
      let withdrawn = transport.relayWithdrawn || !permitsHandoff(to: kept.reach, owner: kept.account)
      transport.close()
      if !transport.relayWithdrawn { await failed(kept.reach, since: kept.heardAt) }
      return (nil, withdrawn)
    }
    let next = Session(
      transport: transport, channel: channel, account: kept.account, officialEpoch: epoch, reach: kept.reach)
    let signedIn = account()
    guard relayAllowed(next, signedIn: signedIn), welcomeAllowed(welcome, signedIn: signedIn) else {
      transport.close()
      return (nil, transport.relayWithdrawn)
    }
    return (Move(session: next, welcome: welcome, resume: resume), false)
  }

  /// The connection kept aside that takes the session over when its path fails: the one a move
  /// left, which the host may still have as the session's own, or the standby.
  private func takeAside() -> AsideConnection? {
    let signedIn = account()
    let officialBlocked =
      relay?.allowed() != true || host.belongsElsewhere(signedIn: signedIn)
      || (session?.account != nil && session?.account != signedIn)
    if let aside, aside.isOpen {
      self.aside = nil
      if onKettuRelay(aside.reach) && (officialBlocked || aside.account != signedIn) {
        aside.close()
      } else {
        return aside
      }
    }
    if let standby, standby.isStanding {
      self.standby = nil
      if onKettuRelay(standby.reach) && (officialBlocked || standby.account != signedIn) {
        standby.close()
      } else {
        return standby
      }
    }
    return nil
  }

  private func cancelStandbyJoin() {
    standbyJoinEpoch += 1
    standbyJoinTask?.cancel()
    standbyJoinTask = nil
    standbyJoinAccount = nil
    joining = false
  }

  /// No suspension between the final company check and handing the session to a candidate.
  private func permitsHandoff(to reach: HostReach, owner: String?) -> Bool {
    guard case .relay(_, _, _, true) = reach, let relay, relay.recheckOwnRelay != nil else { return true }
    return account() == owner && !relay.barsOwnRelay(reach)
  }

  /// Whether `reach` is currently permitted as a standby relay under the host's relay
  /// configuration, the official-relay setting, and the signed-in account.
  private func standbyReachAllowed(_ reach: HostReach, owner: String?) async -> Bool {
    guard case .relay(let origin, _, _, _) = reach,
      let access = relay, !access.barsOwnRelay(reach),
      let hostRelay = host.relay,
      let session, !session.withdrawn, !session.reach.isRelay
    else { return false }
    let main = access.main
    let normalized = Relay.origin(of: origin) ?? origin
    let knownOfficial = await access.regions?.officialOrigins() ?? []
    if onKettuRelay(reach) {
      guard access.canUseOfficial, await access.regions?.isBarred(origin) != true else { return false }
      let signedIn = account()
      if host.belongsElsewhere(signedIn: signedIn) { return false }
      guard signedIn == owner, session.account == nil || session.account == signedIn else { return false }
      guard hostRelay.mayUseOfficial(main: main, officialOrigins: knownOfficial) else { return false }
      let namedOfficial = Relay.relays(for: hostRelay, main: main, last: host.lastRelay)
        .contains { (Relay.origin(of: $0) ?? $0) == normalized }
      return namedOfficial || knownOfficial.contains(normalized)
    }
    let owns: [OwnRelayEndpoint]
    if let regions = access.regions {
      owns = await regions.effectiveOwnEndpoints(for: host.id, hostRelay: hostRelay)
    } else {
      owns = hostRelay.ownEndpoints(main: main, officialOrigins: knownOfficial)
    }
    return owns.contains { (Relay.origin(of: $0.url) ?? $0.url) == normalized }
      && permitsHandoff(to: reach, owner: owner)
  }

  private func canFinishStandbyJoin(
    _ reach: HostReach, from connection: Int, epoch: Int, joinId: Int, fromAccount: String?
  ) async -> Bool {
    guard !stopped, !ended, self.connection == connection, standbyJoinEpoch == epoch, standbyJoinId == joinId,
      session != nil, standby == nil, aside == nil
    else { return false }
    if onKettuRelay(reach), account() != fromAccount { return false }
    guard await standbyReachAllowed(reach, owner: fromAccount) else { return false }
    return !stopped && !ended && self.connection == connection && standbyJoinEpoch == epoch
      && standbyJoinId == joinId && session != nil && standby == nil && aside == nil
      && (!onKettuRelay(reach) || account() == fromAccount)
  }

  /// Opens a relay connection that the host keeps as the session's standby, for a session on a
  /// path without a relay, so losing that path loses nothing.
  private func joinStandby() async {
    guard !stopped, !ended, foreground, !joining, standby == nil, aside == nil, !holdsRequests, let session,
      !session.reach.isRelay, session.features.contains(standbyFeature), let token = resumeToken
    else { return }
    let from = connection
    let fromEpoch = standbyJoinEpoch
    let fromAccount = account()
    guard !host.belongsElsewhere(signedIn: fromAccount) else { return }
    standbyJoinId += 1
    let myId = standbyJoinId
    standbyJoinAccount = fromAccount
    joining = true
    defer {
      if standbyJoinId == myId {
        joining = false
        standbyJoinAccount = nil
        standbyJoinTask = nil
      }
    }
    guard let route = await relayRoute() else { return }
    guard !stopped, !ended, connection == from, standbyJoinEpoch == fromEpoch, standbyJoinId == myId,
      self.session != nil, standby == nil, aside == nil
    else { return }
    let (hostKey, deviceKey, limit) = (host.publicKey, deviceKey, timing.attempt)
    let now = timing.now
    let work = Task { [weak self] () async throws -> Opened in
      let (transport, reach) = try await route()
      guard !Task.isCancelled, let self else {
        transport.close()
        throw CancellationError()
      }
      guard
        await self.canFinishStandbyJoin(
          reach, from: from, epoch: fromEpoch, joinId: myId, fromAccount: fromAccount)
      else {
        transport.close()
        throw CancellationError()
      }
      return try await Self.shake(transport, reach, hostKey: hostKey, key: try deviceKey(), psk: nil, now: now)
    }
    standbyJoinTask = work
    let deadline = Task {
      guard (try? await Task.sleep(for: limit)) != nil else { return }
      work.cancel()
    }
    defer { deadline.cancel() }
    guard let opened = try? await work.value else { return }
    guard
      await canFinishStandbyJoin(
        opened.reach, from: from, epoch: fromEpoch, joinId: myId, fromAccount: fromAccount),
      await Self.mayMove(to: opened.reach, via: relay), !opened.unavailable,
      permitsHandoff(to: opened.reach, owner: fromAccount),
      let transport = opened.transport as? HandoffTransport
    else { return opened.transport.close() }
    var channel = NoiseChannel(ciphers: opened.ciphers)
    let client = helloClient()
    if onKettuRelay(opened.reach), client.account != fromAccount { return transport.close() }
    let hello = helloMessage(
      client, resume: ResumeRequest(token: resumeToken ?? token, received: received),
      regions: relay?.regions != nil, standby: .join, deviceListWatch: true, p2p: peers != nil, computerLive: true)
    do {
      for frame in try channel.seal(.json(hello)) { try transport.send(frame) }
    } catch {
      return transport.close()
    }
    times.sample(opened.reach.pathKey, opened.rtt, at: timing.now())
    Logger.remote.info("Keeping a standby connection")
    standby = makeAside(transport, channel, opened.reach, opened.rtt, account: client.account)
    await leaveBarredRelays()
  }

  /// Joins a standby again a while after one ended, so a relay that keeps dropping it is not
  /// dialed in a loop.
  private func joinSoon() {
    guard !stopped, joinTimer == nil else { return }
    joinTimer = Task { [weak self, rejoin = timing.rejoin] in
      guard (try? await Task.sleep(for: rejoin)) != nil else { return }
      await self?.rejoin()
    }
  }

  private func rejoin() async {
    joinTimer = nil
    await joinStandby()
  }

  /// A connection beside the session's, whose pings time its path.
  private func makeAside(
    _ transport: HandoffTransport, _ channel: NoiseChannel, _ reach: HostReach, _ handshake: Duration?, account: String?
  ) -> AsideConnection {
    AsideConnection(
      transport: transport, channel: channel, reach: reach, account: account,
      quiet: timing.quiet, answer: timing.answer, handshakeMs: handshake.map { $0 / .milliseconds(1) }
    ) { [weak self] kept, event in
      Task { await self?.asideEvent(kept, event) }
    }
  }

  private func asideEvent(_ kept: AsideConnection, _ event: AsideConnection.Event) async {
    switch event {
    case .rtt(let rtt):
      times.sample(kept.reach.pathKey, rtt, at: timing.now())
    case .standingBy:
      // The connection a move left is the standby now.
      guard kept === aside, kept.isOpen else { return }
      aside = nil
      guard await standbyReachAllowed(kept.reach, owner: kept.account), !stopped, !ended,
        kept.isOpen, session?.withdrawn == false
      else {
        // When it ended during the wait it was neither kept connection, so its end joined no other.
        if !kept.isOpen { joinSoon() }
        kept.close()
        return
      }
      let before = standby
      standby = kept
      if let before, before !== kept { before.close() }
    case .ended:
      guard kept === aside || kept === standby else { return }
      if kept === aside { aside = nil }
      if kept === standby { standby = nil }
      joinSoon()
    }
  }

  private func closeAsides() {
    cancelStandbyJoin()
    aside?.close()
    standby?.close()
    aside = nil
    standby = nil
    joinTimer?.cancel()
    joinTimer = nil
  }

  /// The hello on a connection whose handshake finished, and the host's welcome; nil when the
  /// connection ends, the host answers with anything else, or `limit` passes.
  private func greet(
    _ transport: any Transport, _ channel: NoiseChannel, client: ClientInfo, resume: ResumeRequest?,
    regions: Bool, standby: StandbyRequest? = nil, p2p: Bool = false, limit: Duration
  ) async -> (NoiseChannel, Welcome)? {
    var channel = channel
    do {
      let hello = helloMessage(
        client, resume: resume, regions: regions, standby: standby, deviceListWatch: true, p2p: p2p, computerLive: true)
      for frame in try channel.seal(.json(hello)) { try transport.send(frame) }
    } catch {
      return nil
    }
    moving?.sent = true
    return await Self.welcome(on: transport, channel, limit: limit)
  }

  /// The host's welcome on a connection, past its pings; nil when the connection ends, the host
  /// sends anything else or `limit` passes, which ends the connection.
  private static func welcome(on transport: any Transport, _ channel: NoiseChannel, limit: Duration) async
    -> (NoiseChannel, Welcome)?
  {
    let deadline = Task {
      guard (try? await Task.sleep(for: limit)) != nil else { return }
      transport.close()
    }
    defer { deadline.cancel() }
    var channel = channel
    do {
      while true {
        guard case .json(let value)? = try channel.open(try await transport.receive()) else { continue }
        if let welcome = Welcome(json: value) { return (channel, welcome) }
        switch value["type"]?.stringValue {
        case "pong": (transport as? HandoffTransport)?.probes.take(value)
        case "ping", "standby": continue
        default: return nil
        }
      }
    } catch {
      return nil
    }
  }

  // MARK: Connected

  /// Reads the host's messages until the connection ends.
  private func serve() async -> Ending {
    while let transport = session?.transport {
      let frame = try? await transport.receive()
      // While another connection takes the session over, the frame or the end waits to see how
      // that goes.
      if moving != nil { await withCheckedContinuation { moveWaiter = $0 } }
      if moved != nil { return .moved(held: frame) }
      guard let frame, session?.awaitingRedial == false else { return .dropped }
      pings?.received(frame.count)
      heardAt = .now
      steadyPings.heard(at: heardAt)
      pingedAt = nil
      pingAnswerLimit = nil
      pingEarlyCompareLimit = nil
      pingEarlyCompared = false
      let message: NoiseChannel.Message?
      do {
        message = try session!.channel.open(frame)
        if session?.channel.longPart == true { pings?.hold(at: timing.now()) }
      } catch let unreadable as NoiseChannel.Unreadable {
        // Only what it answers fails. While the session is taken back it comes again after the welcome.
        if !reclaiming { received(unreadable) }
        continue
      } catch {
        Logger.remote.error("The channel ended")
        return .dropped
      }
      if reclaiming {
        // The host's welcome takes the session back; what came before it comes again after it.
        guard case .json(let value)? = message else { continue }
        switch value["type"]?.stringValue {
        case "welcome":
          guard let welcome = Welcome(json: value) else { return .dropped }
          reclaiming = false
          return .reclaimed(welcome)
        case "pong":
          uploadQueue.probes.take(value)
        case "ping":
          sendJSON(["type": "pong"])
        case "closing":
          return .closing(value["reason"]?.stringValue.flatMap(ClosingReason.init(rawValue:)))
        default:
          break
        }
        continue
      }
      let value: JSONValue
      switch message {
      case .bytes(let stream, let data)?:
        pings?.hold(at: timing.now())
        received(data, on: stream)
        counted(bytes: data.count)
        continue
      case .json(let json)?: value = json
      case nil:
        continue
      }
      let type = value["type"]?.stringValue
      if type != "closing" && type != "ping" && type != "pong" { counted() }
      switch type {
      case "computer.live.status":
        if case .object(let message) = value, let status = ComputerLiveStatus(message) {
          windowStatus(status)
        }
      case "rd.prepared":
        if let id = value["viewerId"]?.stringValue, let pending = rdViewers[id]?.request,
          pending.connection == connection, pending.binding.matches(value)
        {
          pending.reply.continuation.yield(value)
          pending.reply.continuation.finish()
        }
      case "response":
        if let wire = value["id"]?.intValue, let id = inFlight.removeValue(forKey: wire) {
          if value["notModified"] == true {
            guard let call = calls[id], let read = call.list, lists.current(read), !call.unconditional else {
              finish(id, .failure(Self.brokenStream("list")))
              continue
            }
            if let result = lists.restore(read, tag: value["etag"]?.stringValue) {
              sayPlace(of: id)
              finish(id, .success(result))
            } else {
              calls[id]?.unconditional = true
              post(id, call.params)
            }
            continue
          }
          sayPlace(of: id)
          if value["result"] != nil { calls[id]?.list?.etag = value["etag"]?.stringValue }
          received(value["result"] ?? .null, for: id)
        }
      case "response.stream":
        if let wire = value["id"]?.intValue, let id = inFlight.removeValue(forKey: wire) {
          // Its place is where it starts: events come between its parts, and are not in it.
          sayPlace(of: id)
          calls[id]?.list?.etag = value["etag"]?.stringValue
          receivedStreamedResponse(value, for: id)
        } else if let stream = Self.streamId(value["stream"]) {
          // Given up before the host began to answer, which would send the whole of it all the same.
          sendJSON(Self.cancelling(stream))
        }
      case "error":
        if let wire = value["id"]?.intValue, let id = inFlight.removeValue(forKey: wire) {
          finish(id, .failure(Self.hostError(value["error"])))
        }
      case "stream.end":
        if let stream = Self.streamId(value["stream"]) { ended(stream) }
      case "stream.cancel":
        if let stream = Self.streamId(value["stream"]) { gaveUp(stream, value["error"]) }
      case "terminal":
        if case .bool(let allowed) = value["allowed"] { continuation.yield(.terminal(allowed: allowed)) }
      case "terminals.restarted":
        var ids: [String] = []
        if case .array(let items) = value["ids"] { ids = items.compactMap(\.stringValue) }
        continuation.yield(.terminalsRestarted(ids))
      case "event":
        if let type = value["event"]?["type"]?.stringValue,
          ["routine.", "bot.", "agents.", "agent.", "agentInbox.", "artifacts.", "usage.", "settings."].contains(
            where: type.hasPrefix)
        {
          lists.active.removeAll()
        }
        continuation.yield(.event(value["event"] ?? .null))
      case "addresses":
        if session != nil { remember(Welcome.addresses(value["addresses"]), at: session?.address) }
        // As when the host starts listening directly, or joined a network this device is on.
        if session?.reach.isRelay == true { compareSoon(timing.compareAfter) }
      case "renamed":
        if let name = value["name"]?.stringValue {
          host.deviceName = name
          keep()
          continuation.yield(.deviceName(name))
        }
      case "host.renamed":
        // A name the welcome could not carry is ignored.
        if let name = value["name"]?.stringValue, isHostName(name) {
          host.name = name
          keep()
          continuation.yield(.host(host))
        }
      case "relay":
        // The host moves to another relay, or to none, before it leaves the one it used: the next
        // round goes through the new one. A relay this side cannot read is ignored.
        if let moved = value["relay"] {
          if case .null = moved {
            host.relay = nil
          } else if let next = HostRelay(json: moved) {
            host.relay = next
          } else {
            continue
          }
          releaseRDViewers(withdrawn: true)
          host.lastRelay = nil
          keep()
          continuation.yield(.host(host))
        }
      case "resync":
        lists.active.removeAll()
        continuation.yield(.resync(sessionId: value["sessionId"]?.stringValue, seq: value["seq"]?.intValue))
      case "relay.regions":
        if let regions = relay?.regions, session?.features.contains(RelayRegions.channelFeature) == true {
          let hostId = host.id
          Task { await regions.hostRegions(hostId, message: value) }
          // The host may be signed in to a faster or preferred region now.
          if session?.reach.isRelay == true { compareSoon(timing.compareAfter) }
        }
      case "relay.sponsors":
        if let regions = relay?.regions, session?.features.contains(RelayRegions.sponsorsFeature) == true {
          let hostId = host.id
          Task { await regions.hostSponsors(hostId, message: value) }
          if session?.reach.isRelay == true { compareSoon(timing.compareAfter) }
        }
      case "relay.own":
        let mainOrigin = relay?.main ?? Relay.main
        let knownOfficial = await relay?.regions?.officialOrigins() ?? []
        if let message = RelayOwnMessage(json: value, main: mainOrigin, officialOrigins: knownOfficial) {
          let hostId = host.id
          if var updated = host.relay {
            var changedHost = false
            let nextOwns = message.owns?.map(\.endpoint)
            if message.own != updated.own {
              updated.own = message.own
              changedHost = true
            }
            if let nextOwns {
              let normalizedOwns: [OwnRelayEndpoint]? = nextOwns.isEmpty ? nil : nextOwns
              if normalizedOwns != updated.owns {
                updated.owns = normalizedOwns
                changedHost = true
              }
            } else if message.own == nil && updated.owns != nil {
              updated.owns = nil
              changedHost = true
            }
            if let nextGroups = message.groups, nextGroups != updated.groups {
              if !nextGroups.contains(.community) { releaseRDViewers(withdrawn: true) }
              updated.groups = nextGroups
              changedHost = true
            }
            if let nextPolicy = message.policy, nextPolicy != updated.policy {
              updated.policy = nextPolicy
              changedHost = true
            }
            if changedHost {
              host.relay = updated
              standbyJoinEpoch += 1
              keep()
              continuation.yield(.host(host))
              if let standby, !(await standbyReachAllowed(standby.reach, owner: standby.account)) {
                self.standby = nil
                standby.close()
              }
            }
          }
          if let regions = relay?.regions {
            Task { await regions.hostOwnRelay(hostId, message: message) }
          }
          if session?.reach.isRelay == true {
            compareSoon(timing.compareAfter)
            Task { await scheduleFailbackCheck() }
          }
        }
      case "ping":
        pings?.hold(at: timing.now())
        if session?.version ?? 0 >= keepaliveVersion { sendJSON(["type": "pong"]) }
      case "pong":
        if PathTrial.isPadded(value) { continue }
        session?.answeredAt = .now
        if uploadQueue.answered(value, on: connection),
          let step = pings?.answered(&times, behind: PathTrial.behind(value), at: timing.now())
        {
          timePath(step)
        }
        await confirmRelayStability()
      case "closing":
        // A reason this side does not know yet reconnects as after a drop.
        return .closing(value["reason"]?.stringValue.flatMap(ClosingReason.init(rawValue:)))
      default:
        if P2pMessage.isP2pMessage(value) {
          if let signal = P2pMessage(json: value) {
            p2pOffers[signal.id]?.signal(signal)
          }
          continue
        }
        // What a newer host adds is ignored.
        continue
      }
    }
    return .dropped
  }

  // MARK: Relay regions

  /// Only the same session can confirm recovery. Briefly joining a relay during a
  /// comparison, or spending ten minutes on a different path, cannot.
  private func confirmRelayStability() async {
    guard let since = session?.watchingRelaySince, case .relay(let origin, _, _, false)? = session?.reach else {
      return
    }
    let elapsed = timing.now() - since
    guard elapsed >= RelayHistory.stableAfter, !isGivenUp else { return }
    session?.watchingRelaySince = nil
    await relay?.regions?.stable(origin, after: elapsed)
  }

  /// Refreshes official relay region metadata on the live session, standby, and aside connections
  /// whenever verified region lists update (for example, once a bare-IP node's name arrives).
  private func refreshReach() async {
    guard !stopped, !ended, let regions = relay?.regions else { return }
    let main = relay?.main ?? Relay.main

    if let current = session?.reach, case .relay(let origin, _, _, false) = current {
      let updated = await Self.officialReach(origin: origin, main: main, regions: regions)
      if var activeSession = session, case .relay(let activeOrigin, _, _, false) = activeSession.reach,
        activeOrigin == origin, activeSession.reach != updated
      {
        activeSession.reach = updated
        session = activeSession
        say(updated)
      }
    }

    for kept in [standby, aside] {
      guard let kept, case .relay(let origin, _, _, false) = kept.reach else { continue }
      let updated = await Self.officialReach(origin: origin, main: main, regions: regions)
      if case .relay(let latestOrigin, _, _, false) = kept.reach, latestOrigin == origin, kept.reach != updated {
        kept.updateReach(updated)
      }
    }
  }

  /// Tells a host that hears of them this device's fastest relay regions, once timed, and again
  /// when they change.
  private func sendPreference() async {
    guard let regions = relay?.regions, session?.features.contains(RelayRegions.channelFeature) == true else {
      return
    }
    let current = connection
    if let prefer = await regions.preferMessage(), connection == current, session != nil, prefer != sentPrefer {
      sentPrefer = prefer
      sendJSON(prefer)
    }
    guard session?.features.contains(RelayRegions.sponsorsFeature) == true,
      let sponsors = await regions.preferSponsorMessage(), connection == current, session != nil,
      sponsors != sentPreferSponsor
    else { return }
    sentPreferSponsor = sponsors
    sendJSON(sponsors)
  }

  /// Ends what goes through a sponsor node once those are turned off. Asked again of each path as
  /// it is taken up, since one may have been on its way when they were.
  private func leaveBarredRelays() async {
    guard !stopped, !ended, let regions = relay?.regions else { return }
    func barred(_ reach: HostReach?) async -> Bool {
      guard case .relay(let origin, _, _, false)? = reach else { return false }
      return await regions.isBarred(origin)
    }
    if let round = comparison {
      for origin in round.relays.origins {
        guard await regions.isBarred(origin), comparison === round else { continue }
        round.relays.close(origin)
        cancelComparison()
        break
      }
    }
    if let kept = standby, await barred(kept.reach) {
      kept.close()
      if standby === kept { standby = nil }
    }
    if let kept = aside, await barred(kept.reach) { kept.close() }
    let current = connection
    if await barred(session?.reach), connection == current {
      session?.intentionalClose = true
      session?.transport.close()
    }
  }

  /// Re-evaluates active paths and standby connections when the relay preference changes.
  /// Only rotates a direct connection's standby socket when this host has a non-nil preferred
  /// origin that differs from the current standby (or when per-host official preference rejects an
  /// own-relay standby), avoiding unnecessary standby churn on unrelated hosts.
  private func preferenceChanged() async {
    guard !stopped, !ended else { return }
    cancelComparison()
    asked = true
    let preferred = await currentPreferredOrigin()
    let knownOfficial = await relay?.regions?.officialOrigins() ?? []
    if let standby {
      let standbyOrigin: String? = if case .relay(let origin, _, _, _) = standby.reach { origin } else { nil }
      let violatesOfficialPreference =
        (host.relayRoutePreference == .official || host.relayRoutePreference == .preferOfficial
          || host.relayRoutePreference == .preferCommunity)
        && (relay?.allowed() ?? false)
        && host.relay?.isOwn(main: relay?.main ?? Relay.main, officialOrigins: knownOfficial) == false
        && !onKettuRelay(standby.reach)
      if (preferred != nil && standbyOrigin != preferred) || violatesOfficialPreference {
        standby.close()
        self.standby = nil
        Task { await joinStandby() }
      }
    }
    if session?.reach.isRelay == true {
      compareSoon(.zero)
    } else if standby == nil, session?.reach.isRelay == false {
      Task { await joinStandby() }
    }
  }

  /// A relay the channel goes through says its region drains: official drains report to
  /// `RelayRegionService` while owner-hosted relay drains only trigger local path failover.
  private func regionDrained(_ origin: String, isOwn: Bool, source: RelayTransport) async {
    // An extra socket may use the very same origin as the session.
    let current = connection
    let leaving = (session?.transport as? HandoffTransport)?.relay === source
    if leaving {
      session?.intentionalClose = true
      comparison?.draining = true
      comparison?.skip()
    } else {
      source.close()
    }
    if !isOwn {
      await relay?.regions?.drained(origin)
    } else {
      await relay?.regions?.failed(origin: origin)
    }
    for kept in [aside, standby] where kept?.transport.relay === source { kept?.close() }
    guard leaving, connection == current, session != nil else { return }
    times.failed(HostReach.relay(origin: origin, region: nil, own: isOwn).pathKey)
    Logger.remote.info("The relay region drains; moving off it")
    if moved != nil { return }
    if await compareNow(failing: true) { return }
    if connection == current, case .relay(origin, _, _, isOwn)? = session?.reach { session?.transport.close() }
  }

  // MARK: The session

  /// One more of the host's messages came, `bytes` long when it was stream bytes; a host of
  /// version 2 hears of it at once after a burst, otherwise a moment after the last one.
  private func counted(bytes: Int = 0) {
    guard let session, session.version >= resumeVersion else { return }
    received += 1
    unacked += 1
    unackedBytes += bytes
    if unacked >= Self.ackEvery || unackedBytes >= Self.ackBytes { return acknowledge() }
    guard ackTimer == nil else { return }
    ackTimer = Task { [weak self, timing] in
      guard (try? await Task.sleep(for: timing.ack)) != nil else { return }
      await self?.acknowledge()
    }
  }

  private func acknowledge() {
    ackTimer?.cancel()
    ackTimer = nil
    guard unacked > 0, session != nil else { return }
    unacked = 0
    unackedBytes = 0
    sendJSON(["type": "ack", "received": .int(received)])
  }

  /// True while a keepalive ping is outstanding and nothing has been heard since it was sent.
  private var isPingPending: Bool {
    guard let pinged = pingedAt else { return false }
    return heardAt < pinged
  }

  private func activeWaitingQuiet(for session: Session) -> Duration {
    session.reach.isRelay ? timing.relayWaitingQuiet : timing.waitingQuiet
  }

  private func activeWaitingAnswer(for session: Session) -> Duration {
    session.reach.isRelay ? timing.relayWaitingAnswer : timing.waitingAnswer
  }

  private func activeEarlyCompareLimit(for session: Session, waiting: Bool, answerLimit: Duration) -> Duration? {
    guard waiting, session.reach.isRelay else { return nil }
    let early = timing.relayWaitingEarlyCompare
    guard early > .zero, early < answerLimit else { return nil }
    return early
  }

  private func nextPingAt(for session: Session, waiting: Bool) -> ContinuousClock.Instant {
    let idleAt = heardAt + timing.quiet
    guard waiting else { return idleAt }
    let base = waitingSince.map { max(heardAt, $0) } ?? heardAt
    return min(idleAt, base + activeWaitingQuiet(for: session))
  }

  /// When the keepalive checks a connection next that has no ping out.
  private func nextCheckAt(for session: Session, waiting: Bool) -> ContinuousClock.Instant {
    let quiet = nextPingAt(for: session, waiting: waiting)
    return steadyPings.due(after: timing.quiet).map { min(quiet, $0) } ?? quiet
  }

  /// Watches the connection with a host of version 3. Hearing anything only notes the time, so a
  /// busy connection costs no timer; the one timer checks what was heard since its ping, and one
  /// that fires late, as after the app was suspended, pings again rather than judge, since the
  /// answer may be waiting unread. It never ends a connection that answered.
  private func keepAlive(_ connection: Int) {
    heardAt = .now
    steadyPings = SteadyPings(at: heardAt)
    pingedAt = nil
    pingAnswerLimit = nil
    pingEarlyCompareLimit = nil
    pingEarlyCompared = false
    waitingSince = nil
    scheduleAlive(connection, at: .now + timing.quiet)
    guard let reach = session?.reach else { return }
    pings = PathPings(key: reach.pathKey, relay: reach.isRelay)
    if let step = pings?.begin(&times, at: timing.now()) { timePath(step) }
  }

  /// Starts the keepalive's one timer over, to check the connection next at `due`.
  private func scheduleAlive(_ connection: Int, at due: ContinuousClock.Instant) {
    keepalive?.cancel()
    aliveDue = due
    keepalive = Task { [weak self, timing] in
      var due = due
      while true {
        guard (try? await Task.sleep(until: due)) != nil, let self else { return }
        let now = ContinuousClock.now
        guard let next = await self.checkAlive(connection, at: now, late: now - due > timing.answer) else { return }
        due = next
      }
    }
  }

  /// One check of `keepAlive(_:)`: nil once the connection ended, or the time of the next one.
  private func checkAlive(_ connection: Int, at now: ContinuousClock.Instant, late: Bool) -> ContinuousClock.Instant? {
    guard self.connection == connection, let session else { return nil }
    let waiting = awaitsAnswer
    if !waiting { waitingSince = nil }
    let answerIn = pingAnswerLimit ?? (waiting ? activeWaitingAnswer(for: session) : timing.answer)
    let next: ContinuousClock.Instant
    if let pinged = pingedAt, heardAt < pinged, !late {
      let elapsed = now - pinged
      if elapsed >= answerIn {
        Logger.remote.info("The host did not answer a ping; ending the connection")
        // As if the network went, so the session resumes on the next connection.
        cancelComparison()
        session.transport.close()
        aliveDue = nil
        pingAnswerLimit = nil
        pingEarlyCompareLimit = nil
        pingEarlyCompared = false
        return nil
      }
      if let earlyLimit = pingEarlyCompareLimit, !pingEarlyCompared, elapsed >= earlyLimit {
        pingEarlyCompared = true
        earlyCompareConnection = connection
        comparison?.skip()
        compareSoon(.zero)
      }
      if let earlyLimit = pingEarlyCompareLimit, !pingEarlyCompared {
        next = pinged + earlyLimit
      } else {
        next = pinged + answerIn
      }
    } else if !late, now < nextPingAt(for: session, waiting: waiting) {
      pingedAt = nil
      pingAnswerLimit = nil
      pingEarlyCompareLimit = nil
      pingEarlyCompared = false
      if let due = steadyPings.due(after: timing.quiet), now >= due {
        steadyPings.pinged()
        pings?.pinged(&times, at: timing.now())
        pingPath()
      }
      next = nextCheckAt(for: session, waiting: waiting)
    } else {
      pingedAt = now
      let limit = waiting ? activeWaitingAnswer(for: session) : timing.answer
      let early = activeEarlyCompareLimit(for: session, waiting: waiting, answerLimit: limit)
      pingAnswerLimit = limit
      pingEarlyCompareLimit = early
      pingEarlyCompared = false
      // The last one may have gone before the app was suspended when this check comes late.
      if steadyPings.pinged() || late {
        pings?.pinged(&times, at: timing.now())
        pingPath()
      }
      next = now + (early ?? limit)
    }
    aliveDue = next
    return next
  }

  /// Sends a keepalive ping immediately to verify the connection; `quick: true` (e.g. on network
  /// change) tightens the wait to `timing.waitingAnswer` (3s) so dead sockets fail fast.
  private func pingNow(quick: Bool = false) {
    guard let session else { return }
    let now = ContinuousClock.now
    let waiting = awaitsAnswer
    let limit = quick ? timing.waitingAnswer : (waiting ? activeWaitingAnswer(for: session) : timing.answer)
    let early = quick ? nil : activeEarlyCompareLimit(for: session, waiting: waiting, answerLimit: limit)
    if let pinged = pingedAt, heardAt < pinged {
      // Tighten an already in-flight ping timeout on network change instead of waiting out the full limit.
      guard quick else { return }
      pingAnswerLimit = limit
      pingEarlyCompareLimit = nil
      let due = min(now + limit, pinged + limit)
      if aliveDue == nil || due < aliveDue! {
        scheduleAlive(connection, at: due)
      }
      return
    }
    pingedAt = now
    steadyPings.pinged()
    pings?.pinged(&times, at: timing.now())
    pingAnswerLimit = limit
    pingEarlyCompareLimit = early
    pingEarlyCompared = false
    pingPath()
    scheduleAlive(connection, at: now + (early ?? limit))
  }

  /// Whether a request on the connection waits for its answer with nothing of this side's still
  /// going up: a large upload can hold the ping's answer back longer than the quick check allows.
  private var awaitsAnswer: Bool {
    uploads.isEmpty && inFlight.values.contains { calls[$0] != nil }
  }

  /// A request went out: while it waits, a silent connection is checked within seconds instead of
  /// after the idle spell.
  private func expectAnswer() {
    guard let session, session.version >= keepaliveVersion, awaitsAnswer else { return }
    let now = ContinuousClock.now
    if waitingSince == nil { waitingSince = now }
    guard !isPingPending else { return }
    let due = nextPingAt(for: session, waiting: true)
    if let aliveDue, aliveDue <= due { return }
    scheduleAlive(connection, at: due)
  }

  /// How often a host of version 2 may send patches: as they come in the foreground, a batch a
  /// second in the background.
  private func sendPace() {
    guard let session, session.version >= resumeVersion else { return }
    sendJSON(["type": "pace", "ms": .int(foreground ? 0 : backgroundPaceMs)])
  }

  /// Matching the original list cannot tell if access was granted and revoked during a drop.
  private static func needsReconfirmation(_ method: String, _ params: JSONValue) -> Bool {
    switch method {
    case "settings.removeAgent": return true
    case "settings.update":
      guard case .array(let targets)? = params["disabledAgentIds"],
        case .array(let disabled)? = params["patch"]?["disabledAgents"]
      else { return false }
      return !Set(targets).isSubset(of: disabled)
    case "bots.update":
      guard case .array(let base)? = params["baseGrants"], case .array(let next)? = params["changes"]?["grants"]
      else { return false }
      return BotChangeDiff.widensGrants(
        before: base.map(BotGrant.decodePreservingUnknown), after: next.map(BotGrant.decodePreservingUnknown))
    default: return false
    }
  }

  /// The calls of the resumed session to send again: those whose requests the host did not read,
  /// with their uploads, which went with the connection. One given up meanwhile settles instead.
  private func resending(after read: Int) -> [Int] {
    // The calls still have a connection, so this welcome will reconsider them exactly once.
    pausedResends.removeAll()
    uploads = [:]
    var again: [Int] = []
    for (id, call) in calls where call.connection != nil && call.leader == nil {
      if let wire = call.wire, wire <= read { continue }
      if let wire = call.wire { inFlight[wire] = nil }
      calls[id]?.wire = nil
      calls[id]?.posted = false
      calls[id]?.uploads = []
      if call.cancelled {
        finish(id, .failure(CancellationError()))
        continue
      }
      if call.batchAnswer || Self.needsReconfirmation(call.method, call.params) {
        finish(id, .failure(HostRequestError.staleConfirmation))
        continue
      }
      again.append(id)
    }
    return again
  }

  /// Gives up the session the host kept once it would keep it no longer, unless a round that
  /// names it is under way, whose welcome says. No picture waits for that one.
  private func expireKept() {
    guard resumeToken != nil, session == nil, let keptUntil, ContinuousClock.now >= keptUntil else { return }
    endPictures()
    if !attempting { endSession() }
  }

  /// Ends the desktops that outlive a connection, which none does the session.
  private func endPictures() {
    releaseRDViewers()
    closeP2pConnections()
  }

  /// The device session is over: what went on it fails, and the next welcome starts a new one.
  private func endSession() {
    pausedResends.removeAll()
    resumeToken = nil
    lists.active.removeAll()
    endPictures()
    rdEnded = []
    keptUntil = nil
    keptTimer?.cancel()
    keptTimer = nil
    received = 0
    nextId = 1
    nextStream = 1
    inFlight = [:]
    uploads = [:]
    downloads = [:]
    let lost = calls.filter { $0.value.connection != nil }
    for (id, call) in lost {
      calls[id] = nil
      settle(call, .failure(Self.dropped))
    }
  }

  // MARK: Requests and streams

  /// Check only before writing. A request the host already read still waits for its receipt.
  private func maySend(_ id: Int, _ call: Call) -> Bool {
    // A welcome can arrive before the account change notification.
    guard !call.cancelled, call.companyAccount == companyAccount else {
      finish(id, .failure(CancellationError()))
      return false
    }
    guard let gate = call.shareGate else { return true }
    let decision = gate.decision(for: ObjectIdentifier(self)) { [weak self] in
      Task { await self?.flushQueued() }
    }
    if call.cancelled || decision == .invalidated {
      finish(id, .failure(CancellationError()))
      return false
    }
    guard decision == .paused else { return true }
    // An idle upload expires on the host. Discard the partial streams and start fresh on unlock.
    if !call.uploads.isEmpty {
      releaseUploads(call)
      calls[id]?.uploads = []
    }
    releaseSlot(id)
    if call.connection == nil { queued.append(id) } else { pausedResends.insert(id) }
    return false
  }

  /// Sends a call on the connection: its binary values first, each opened as an upload in its
  /// place, then the bytes, then the request that names them.
  private func send(_ id: Int) {
    guard session != nil, let call = calls[id], maySend(id, call) else { return }
    let files = Self.binaryValues(in: call.params)
    if files.contains(where: { $0.count > ByteStreams.maxUpload }) {
      return finish(id, .failure(HostRequestError(code: "invalid_params", message: Self.tooLarge)))
    }
    calls[id]?.connection = connection
    if files.isEmpty { return post(id, call.params) }
    uploadQueue.enqueue(id, count: files.count)
    admitUploads()
  }

  private func admitUploads() {
    guard session != nil, !holdsRequests, moved == nil else { return }
    while let id = uploadQueue.admit() {
      guard let call = calls[id], maySend(id, call) else { continue }
      openUploads(id, call)
    }
  }

  private func releaseSlot(_ id: Int, on expected: Int? = nil) {
    guard expected == nil || expected == connection else { return }
    if uploadQueue.release(id) { admitUploads() }
  }

  private func openUploads(_ id: Int, _ original: Call) {
    var call = original
    var streams: [(stream: UInt32, data: Data)] = []
    let params = placing(call.params, into: &streams)
    call.uploads = streams.map(\.stream)
    calls[id] = call
    // Opened here and in order, since each id has to be above the last one opened.
    for (stream, data) in streams {
      uploads[stream] = id
      sendJSON(["type": "stream.open", "stream": .int(Int(stream)), "size": .int(data.count)])
    }
    let current = connection
    uploadQueue.writing(id, task: Task { await upload(id, streams, then: params, on: current) })
  }

  /// The value with each binary value replaced by an upload's ref, the uploads kept in order.
  private func placing(_ value: JSONValue, into streams: inout [(stream: UInt32, data: Data)]) -> JSONValue {
    switch value {
    case .bytes(let data):
      let stream = nextStream
      nextStream += 2
      streams.append((stream, data))
      return ["$stream": .int(Int(stream))]
    case .array(let items):
      var placed: [JSONValue] = []
      for item in items { placed.append(placing(item, into: &streams)) }
      return .array(placed)
    case .object(let object):
      var placed: JSONObject = [:]
      for (key, item) in object { placed[key] = placing(item, into: &streams) }
      return .object(placed)
    default:
      return value
    }
  }

  /// A call's uploads a frame at a time, waiting while the connection is full so other messages
  /// get through, then its request. It stops once the call or its connection ends.
  private func upload(
    _ id: Int, _ streams: [(stream: UInt32, data: Data)], then params: JSONValue, on connection: Int
  ) async {
    let clock = uploadQueue.clock
    for (stream, data) in streams {
      var offset = 0
      while offset < data.count {
        let left = data.count - offset
        guard !Task.isCancelled, isOn(connection) else { return }
        if uploadQueue.pace != nil, !(await waitForUploadTurn(on: connection)) { return }
        guard let transport = transport(for: id, stream: stream, on: connection) else { return }
        let piece = uploadQueue.pace?.acquire(left, at: clock.now())
        let size = piece?.bytes ?? min(Self.bytesPerFrame, left)
        guard size > 0 else { return }
        if piece?.ping == true {
          uploadQueue.pinged(on: connection, path: false)
          guard sendJSON(["type": "ping"]) else { return }
        }
        let end = offset + size
        guard sendMessage(.bytes(stream: stream, data: data.subdata(in: offset..<end))) else { return }
        offset = end
        let buffered = uploadQueue.pace != nil ? (transport as? HandoffTransport)?.relay?.bufferedBytes ?? 0 : 0
        let since = buffered >= Self.highWater ? clock.now() : nil
        await transport.drained(below: Self.highWater)
        if let since, isOn(connection), !Task.isCancelled {
          uploadQueue.pace?.drained(buffered, since: since, at: clock.now())
        }
      }
      guard transport(for: id, stream: stream, on: connection) != nil else { return }
      sendJSON(["type": "stream.end", "stream": .int(Int(stream))])
    }
    guard let last = streams.last, transport(for: id, stream: last.stream, on: connection) != nil else { return }
    post(id, params)
    guard calls[id]?.posted == true else { return }
    uploadQueue.posted(
      id,
      timer: Task { [weak self] in
        do { try await clock.sleep(.seconds(30)) } catch { return }
        guard !Task.isCancelled else { return }
        await self?.releaseSlot(id, on: connection)
      })
  }

  /// App Lock can change at each drain, including the one just before the request.
  private func transport(for id: Int, stream: UInt32, on connection: Int) -> (any Transport)? {
    guard self.connection == connection, !Task.isCancelled, uploads[stream] == id,
      let call = calls[id], !call.cancelled, maySend(id, call)
    else { return nil }
    return session?.transport
  }

  private func post(_ id: Int, _ params: JSONValue) {
    guard session != nil, let call = calls[id] else { return }
    // Both queued calls and unread requests on a resumed session pass here before framing.
    if let answer = call.notificationAnswer {
      guard !call.cancelled, !stopped, !ended, let session, !session.withdrawn,
        answer.scope.permits(host: host, signedIn: account(), connectionAccount: session.account),
        timing.now() < answer.deadline
      else { return finish(id, .failure(CancellationError())) }
    }
    // A reconnect or a queued resend cannot inherit a different welcome's authority.
    if call.method == "pairing.rollback" && (!discardingPairing || !canRollBack) {
      return finish(id, .failure(CancellationError()))
    }
    // An attach can have waited for the connection. Check its owner again at dispatch.
    if call.method == "account.attach", let pendingHost {
      guard let account = params["account"]?["id"]?.stringValue, pendingHost.allowsDelegation(to: account) else {
        return finish(id, .failure(CancellationError()))
      }
    }
    var request: JSONObject = ["type": "request", "method": .string(call.method), "params": params]
    if let read = lists.begin(call.method, params), !call.unconditional {
      // Routine edits and Full access confirmations must recheck the host even during a refresh.
      if call.method != "routines.list", call.mark == nil, call.shareGate == nil,
        call.notificationAnswer == nil, !call.batchAnswer
      {
        if call.list == nil, let other = lists.active[read.key], let first = calls[other], !first.cancelled {
          calls[id]?.leader = other
          calls[other]?.followers.insert(id)
          return
        }
        lists.active[read.key] = id
      }
      calls[id]?.list = read
      request["ifNoneMatch"] = .string(read.condition)
    } else {
      lists.separateWrites(call.method)
    }
    let wire = nextId
    nextId += 1
    request["id"] = .int(wire)
    let frames: [Data]
    do {
      // Framing can outlast the caller or its deadline. Advance the live channel only on dispatch.
      var channel = session!.channel
      frames = try channel.seal(.json(.object(request)))
      guard !call.cancelled, call.companyAccount == companyAccount else {
        return finish(id, .failure(CancellationError()))
      }
      if let answer = call.notificationAnswer, answer.scope.isCancelled || timing.now() >= answer.deadline {
        return finish(id, .failure(CancellationError()))
      }
      session!.channel = channel
    } catch NoiseChannel.Failure.tooLong {
      return finish(
        id, .failure(HostRequestError(code: "invalid_params", message: Self.text("The request is too long."))))
    } catch NoiseChannel.Failure.notJSON {
      return finish(
        id, .failure(HostRequestError(code: "invalid_params", message: Self.text("The request is not valid."))))
    } catch {
      // The channel ended; serve() sees the transport close and reconnects.
      session?.transport.close()
      return finish(id, .failure(Self.dropped))
    }
    // Once a frame could leave, a lost answer says nothing about desktop login.
    if call.method == "account.attach" { attachMayHaveTakenEffect = true }
    if call.method == "pairing.rollback" { rollbackPosted = true }
    calls[id]?.posted = true
    calls[id]?.wire = wire
    inFlight[wire] = id
    do {
      for frame in frames { try session!.transport.send(frame) }
      sentAt = .now
      expectAnswer()
    } catch {
      session?.transport.close()
    }
  }

  /// A message whose text broke off after what it is: the call it answers fails alone. Anything
  /// else is lost, so the sessions on screen read their snapshots again.
  private func received(_ unreadable: NoiseChannel.Unreadable) {
    counted()
    let type = unreadable.head["type"]?.stringValue
    if type == "response" || type == "error" {
      if let wire = unreadable.head["id"]?.intValue, let id = inFlight.removeValue(forKey: wire) {
        finish(id, .failure(Self.broken(unreadable.failure)))
      }
      return
    }
    unreadable.failure.log("event", after: .zero)
    continuation.yield(.resync(sessionId: nil, seq: nil))
  }

  /// Says where a call's answer starts among the messages, before its result can return.
  private func sayPlace(of id: Int) {
    if let mark = calls[id]?.mark { continuation.yield(.answered(mark)) }
  }

  /// A call's result: it settles now, or once the streams it names have come in.
  private func received(_ result: JSONValue, for id: Int) {
    let streams = Self.streamRefs(in: result)
    guard let call = calls[id], !call.cancelled || streams.isEmpty else {
      // Given up meanwhile, and so are its streams.
      for (stream, _) in streams { sendJSON(Self.cancelling(stream)) }
      return finish(id, .failure(CancellationError()))
    }
    guard !streams.isEmpty else {
      if let read = call.list { lists.save(read, result: result) }
      return finish(id, .success(result))
    }
    calls[id]?.result = result
    calls[id]?.waiting = Set(streams.map(\.stream))
    for (stream, size) in streams { downloads[stream] = Download(call: id, size: size) }
  }

  /// 处理主机发来的流式大 JSON 回答头（`response.stream`），复用下载流管线分块收集并按需 raw deflate 解压还原。
  private func receivedStreamedResponse(_ message: JSONValue, for id: Int) {
    guard let call = calls[id] else { return }
    guard let stream = Self.streamId(message["stream"]),
      let size = message["size"]?.intValue,
      size >= 0, size <= NoiseChannel.maxMessage,
      downloads[stream] == nil
    else {
      if let stream = Self.streamId(message["stream"]) { sendJSON(Self.cancelling(stream)) }
      return finish(id, .failure(Self.brokenStream("header")))
    }
    let deflated: Bool
    switch message["encoding"]?.stringValue {
    case nil: deflated = false
    case "deflate": deflated = true
    default:
      sendJSON(Self.cancelling(stream))
      return finish(id, .failure(Self.brokenStream("encoding")))
    }
    guard !call.cancelled else {
      sendJSON(Self.cancelling(stream))
      return finish(id, .failure(CancellationError()))
    }
    calls[id]?.waiting = [stream]
    downloads[stream] = Download(call: id, size: size, kind: .response(deflated: deflated))
  }

  private func received(_ data: Data, on stream: UInt32) {
    // Bytes of a stream given up may still be on their way.
    guard downloads[stream] != nil else { return }
    downloads[stream]!.data.append(data)
    guard let download = downloads[stream] else { return }
    let limit = download.size ?? Self.maxUnknownStreamBytes
    guard download.data.count > limit else { return }
    downloads[stream] = nil
    calls[download.call]?.waiting.remove(stream)
    sendJSON(Self.cancelling(stream))
    finish(download.call, .failure(Self.brokenStream("tooLong")))
  }

  private func ended(_ stream: UInt32) {
    guard let download = downloads.removeValue(forKey: stream) else { return }
    calls[download.call]?.waiting.remove(stream)
    if let expected = download.size, download.data.count != expected {
      return finish(download.call, .failure(Self.brokenStream("size")))
    }
    switch download.kind {
    case .field:
      calls[download.call]?.received[stream] = download.data
      guard let call = calls[download.call], call.waiting.isEmpty else { return }
      finish(download.call, .success(Self.filled(call.result ?? .null, call.received)))
    case .response(let deflated):
      let json: Data
      do {
        json = deflated ? try RawDeflate.inflate(download.data, limit: NoiseChannel.maxMessage) : download.data
      } catch {
        let code = error as? NoiseChannel.Failure == .tooLong ? "tooLong" : "malformedDeflate"
        return finish(download.call, .failure(Self.broken(ReplyFailure(stage: .inflate, code: code))))
      }
      do {
        let result = try JSONValue(parsing: json)
        if let read = calls[download.call]?.list { lists.save(read, result: result, raw: json) }
        finish(download.call, .success(result))
      } catch {
        let failure = ReplyFailure(stage: .parse, code: String((error as NSError).code))
        finish(download.call, .failure(Self.broken(failure)))
      }
    }
  }

  /// The host gave a stream up: an upload it would not take, or a result it could not finish.
  private func gaveUp(_ stream: UInt32, _ error: JSONValue?) {
    if let id = uploads[stream] { return finish(id, .failure(Self.hostError(error)), gaveUp: stream) }
    guard let download = downloads.removeValue(forKey: stream) else { return }
    calls[download.call]?.waiting.remove(stream)
    finish(download.call, .failure(Self.hostError(error)))
  }

  /// Unsent work ends here. A posted request may already have been read, so keep its receipt.
  private func cancel(_ id: Int) {
    guard let call = calls[id] else { return }
    if !call.followers.isEmpty { return }
    if !call.posted || call.method == "account.attach" || sessionLimit(call.method) != nil || !call.waiting.isEmpty {
      return finish(id, .failure(CancellationError()))
    }
  }

  /// Settles a call once. The streams it leaves behind are given up: its result's still coming
  /// in, and its uploads when its request never went out.
  private func finish(_ id: Int, _ result: Result<JSONValue, any Error>, gaveUp: UInt32? = nil) {
    guard let call = calls.removeValue(forKey: id) else { return }
    if let leader = call.leader {
      calls[leader]?.followers.remove(id)
      if calls[leader]?.cancelled == true { cancel(leader) }
    }
    if let key = call.list?.key, lists.active[key] == id { lists.active[key] = nil }
    lists.separateWrites(call.method)
    if call.shareGate != nil { pausedResends.remove(id) }
    if let wire = call.wire, inFlight[wire] == id { inFlight[wire] = nil }
    if call.connection == nil { queued.removeAll { $0 == id } }
    for stream in call.waiting {
      downloads[stream] = nil
      sendJSON(Self.cancelling(stream))
    }
    releaseUploads(call, gaveUp: gaveUp)
    releaseSlot(id)
    if !awaitsAnswer { waitingSince = nil }
    if call.list != nil && call.cancellation.withLock({ $0 }) {
      settle(call, .failure(CancellationError()))
    } else {
      settle(call, result)
    }
    for follower in call.followers { finish(follower, result) }
  }

  private func releaseUploads(_ call: Call, gaveUp: UInt32? = nil) {
    for stream in call.uploads {
      uploads[stream] = nil
      if !call.posted && stream != gaveUp { sendJSON(Self.cancelling(stream)) }
    }
  }

  /// Gives a call its result, with a line in the log for one that failed.
  private func settle(_ call: Call, _ result: Result<JSONValue, any Error>) {
    if case .failure(let error) = result { ReplyFailure(error)?.log(call.method, after: .now - call.asked) }
    call.pending.resume(with: result)
  }

  /// Sends one message; false once it cannot, which ends the connection.
  @discardableResult
  private func sendMessage(_ message: NoiseChannel.Message) -> Bool {
    guard session != nil else { return false }
    do {
      for frame in try session!.channel.seal(message) { try session!.transport.send(frame) }
      sentAt = .now
      return true
    } catch {
      session?.transport.close()
      return false
    }
  }

  @discardableResult
  private func sendJSON(_ value: JSONValue) -> Bool { sendMessage(.json(value)) }

  private static func cancelling(_ stream: UInt32) -> JSONValue {
    ["type": "stream.cancel", "stream": .int(Int(stream))]
  }

  private static func streamId(_ value: JSONValue?) -> UInt32? {
    value?.intValue.flatMap(UInt32.init(exactly:))
  }

  /// The binary values in a request's params.
  private static func binaryValues(in value: JSONValue) -> [Data] {
    switch value {
    case .bytes(let data): [data]
    case .array(let items): items.flatMap(binaryValues)
    case .object(let object): object.values.flatMap(binaryValues)
    default: []
    }
  }

  /// A result's streams, `{"$stream": id, "size": n}` (or `{"$stream": id}` when length is unknown) where a binary value goes.
  private static func streamRefs(in value: JSONValue) -> [(stream: UInt32, size: Int?)] {
    switch value {
    case .object(let object):
      if let ref = streamRef(object) { return [ref] }
      return object.values.flatMap(streamRefs)
    case .array(let items): return items.flatMap(streamRefs)
    default: return []
    }
  }

  private static func streamRef(_ object: JSONObject) -> (stream: UInt32, size: Int?)? {
    guard let stream = streamId(object["$stream"]) else { return nil }
    if object.count == 1 { return (stream, nil) }
    guard object.count == 2, let size = object["size"]?.intValue, size >= 0 else { return nil }
    return (stream, size)
  }

  /// The result with each stream's bytes in its ref's place.
  private static func filled(_ value: JSONValue, _ received: [UInt32: Data]) -> JSONValue {
    switch value {
    case .object(let object):
      if let ref = streamRef(object) { return .bytes(received[ref.stream] ?? Data()) }
      return .object(object.mapValues { filled($0, received) })
    case .array(let items): return .array(items.map { filled($0, received) })
    default: return value
    }
  }

  /// Forgets the connection. A session the host keeps goes on with the next one, until the host
  /// would keep it no longer; otherwise the host will never answer or stream what is still on it.
  private func drop(keepingSession keep: Bool = false) {
    if session != nil { lastOnline = .now }
    closeConnection()
    // A connection kept beside it goes with the session, and with a path that failed with it.
    closeAsides()
    guard keep else { return endSession() }
    leaveP2pConnection()
    let kept = foreground ? timing.resume : timing.backgroundResume
    keptUntil = ContinuousClock.now + kept
    keptTimer?.cancel()
    keptTimer = Task { [weak self] in
      guard (try? await Task.sleep(for: kept)) != nil else { return }
      await self?.expireKept()
    }
  }

  /// Ends the connection, leaving the session to the next one; `closingTransport` false when the
  /// transport goes on elsewhere.
  private func closeConnection(closingTransport: Bool = true) {
    uploadQueue.close()
    desktopControl.withLock { $0 = nil }
    // A resumed session must never replay credentials or adopt a late receipt.
    for (id, call) in calls where call.method == "account.attach" {
      finish(id, .failure(Self.dropped))
    }
    // The next connection compares the paths by itself.
    cancelComparison()
    changedNetwork = false
    clearPutOff()
    rdOpening.removeAll()
    releaseWindows(notify: false)
    for viewer in rdViewers.values where !viewer.isOpen { releaseRD(viewer.request, notify: false) }
    if closingTransport { session?.transport.close() }
    session = nil
    connection += 1
    stopTiming()
    pings = nil
    reclaiming = false
    reclaimed = nil
    keepalive?.cancel()
    keepalive = nil
    aliveDue = nil
    pingedAt = nil
    pingAnswerLimit = nil
    pingEarlyCompareLimit = nil
    pingEarlyCompared = false
    waitingSince = nil
    earlyCompareConnection = nil
    // The hello that resumes the session says the count instead.
    ackTimer?.cancel()
    ackTimer = nil
    unacked = 0
    unackedBytes = 0
  }

  private func end(after reason: ClosingReason? = nil) {
    ended = true
    closeRelayLanes()
    restartable = reason?.forgetsDevice == false
    endQuiet(showing: false)
    setState(.unreachable)
    failQueued()
  }

  /// The host ended the connection for `reason`; a host that removed this device is kept so, and
  /// one of another account is marked as not the account the hello named.
  private func hostClosed(_ reason: ClosingReason, account: String?) {
    if reason == .removed, rollbackPosted, rollbackWelcome == latestAttachSnapshot?.welcomeId {
      rollbackConfirmed = true
    }
    if reason == .removed || reason == .otherAccount { lists.clear() }
    if reason == .removed && !host.wasRemoved {
      host.wasRemoved = true
      keep()
    }
    if reason == .otherAccount, let account, pairing == nil {
      host.refusedAccount = account
      refusedTriedAt = .now
      keep()
      continuation.yield(.host(host))
    }
    continuation.yield(.closing(reason))
  }

  private func failQueued() {
    let waiting = queued
    queued = []
    for id in waiting {
      if let call = calls.removeValue(forKey: id) { settle(call, .failure(Self.offline)) }
    }
    let heldBatches = holding
    holding = [:]
    for (batch, entry) in heldBatches {
      for id in batch..<(batch + entry.count) {
        if let call = calls.removeValue(forKey: id) { settle(call, .failure(Self.offline)) }
      }
    }
  }

  private func remember(_ welcome: Welcome, via reach: HostReach) -> Bool {
    var daemon = welcome.daemon
    daemon?.clientInfo.verifiedHostId = host.id
    latestAttachSnapshot = DaemonAttachSnapshot(
      account: welcome.account,
      deviceId: welcome.deviceId,
      features: welcome.features,
      daemon: daemon
    )
    latestAttachSnapshot?.welcomeId = UUID()
    if pairing != nil, pendingHost != nil, welcome.features.contains(pairingRollbackFeature) {
      rollbackWelcome = latestAttachSnapshot?.welcomeId
    }
    // A fresh welcome updates the connection, but carries neither the local route choice
    // nor the notification signing key learned over an earlier authenticated channel.
    if pendingHost != nil, pairing != nil,
      let previous = store?.hosts.first(where: { $0.publicKey == host.publicKey && !$0.wasRemoved })
    {
      host.relayRoutePreference = previous.relayRoutePreference
      host.signingKey = previous.signingKey
    }
    host.name = welcome.name
    host.platform = welcome.platform
    host.version = welcome.hostVersion
    host.account = welcome.account
    host.refusedAccount = nil
    if let name = welcome.deviceName {
      host.deviceName = name
      continuation.yield(.deviceName(name))
    }
    // A host that no longer uses the relay names none, and is reached directly alone; while
    // pairing, the code's relay stands in for a welcome that names none.
    host.relay = welcome.relay ?? pairing?.relay
    if case .relay(let origin, _, _, _) = reach { host.lastRelay = origin }
    // While pairing, the code's addresses stand in for a welcome that lists none.
    let addresses = welcome.addresses.isEmpty ? pairing?.addresses ?? [] : welcome.addresses
    var direct: DirectAddress?
    if case .direct(let address) = reach { direct = address }
    return remember(addresses, at: direct, adding: pairing != nil)
  }

  /// Bind both HTTP requests and the single attach to this authenticated welcome.
  /// Once delivery starts, even a missing reply can mean the computer is signed in.
  @MainActor
  public func attachDaemonAccount(
    using account: YuyuAccount, owner: PairingAccount, snapshot: DaemonAttachSnapshot, mode: DaemonDelegationMode,
    isAuthorized: @MainActor @Sendable () -> Bool, commit: () throws -> Bool
  ) async throws -> AccountAttachResult {
    guard let info = snapshot.daemon?.clientInfo, isAuthorized(), await permitsDelegation(snapshot, owner) else {
      throw CancellationError()
    }
    let delegated = try await account.delegateDaemon(
      clientInfo: info, mode: mode, owner: owner, approval: pendingHost?.pairingApproval,
      backfill: pendingHost?.isPending != true
    ) {
      guard await isAuthorized() else { return false }
      return await self.permitsDelegation(snapshot, owner)
    }
    guard !Task.isCancelled, owner.isCurrent, isAuthorized(), await permitsDelegation(snapshot, owner) else {
      await account.revokeUnused(delegated.refreshToken)
      throw CancellationError()
    }
    let result = try await attach(delegated, snapshot, owner, account)
    if result.status == .unsupported || result.status == .otherAccount {
      await account.revokeUnused(delegated.refreshToken)
    }
    guard !Task.isCancelled, isAuthorized(), await permitsDelegation(snapshot, owner) else { throw CancellationError() }
    if result.status == .attached || result.status == .alreadySignedIn {
      if let id = result.accountId, id != delegated.account.id {
        return AccountAttachResult(status: .otherAccount, accountId: id, clientId: nil)
      }
      if result.status == .attached || result.accountId != nil {
        guard isAuthorized(), await recordAttachment(snapshot, owner) else { throw CancellationError() }
      }
      if result.status == .attached {
        guard !Task.isCancelled, owner.isCurrent, isAuthorized(), try commit() else { throw CancellationError() }
      }
    }
    return result
  }

  private func permitsDelegation(_ snapshot: DaemonAttachSnapshot, _ owner: PairingAccount) -> Bool {
    guard !Task.isCancelled, !stopped, !ended, !discardingPairing, state == .connected,
      let session, !session.withdrawn, !holdsRequests, snapshot.welcomeId != nil, latestAttachSnapshot == snapshot,
      snapshot.account == nil, snapshot.features.contains(accountAttachFeature),
      let daemon = snapshot.daemon, !daemon.ownRelayOnly, daemon.clientInfo.verifiedHostId == host.id,
      let id = owner.id, owner.isCurrent, session.account == nil || session.account == id,
      pendingHost?.allowsDelegation(to: id) != false
    else { return false }
    return true
  }

  private func attach(
    _ credential: DelegatedDaemon, _ snapshot: DaemonAttachSnapshot, _ owner: PairingAccount, _ account: YuyuAccount
  ) async throws -> AccountAttachResult {
    guard permitsDelegation(snapshot, owner), credential.account.id == owner.id else {
      await account.revokeUnused(credential.refreshToken)
      throw CancellationError()
    }
    do {
      let reply = try await request("account.attach", HostClient.attachmentParameters(credential))
      let result = try HostClient.attachmentResult(reply)
      if result.status == .unsupported || result.status == .otherAccount { attachMayHaveTakenEffect = false }
      return result
    } catch {
      if !attachMayHaveTakenEffect { await account.revokeUnused(credential.refreshToken) }
      throw error
    }
  }

  private func recordAttachment(_ snapshot: DaemonAttachSnapshot, _ owner: PairingAccount) -> Bool {
    guard permitsDelegation(snapshot, owner), let id = owner.id else { return false }
    markDaemonAccountAttached(id)
    return true
  }

  /// 在通过 `account.attach` 成功为未登录 daemon 挂载账号后，同步更新本地主机缓存与快照。
  public func markDaemonAccountAttached(_ accountId: String) {
    host.account = accountId
    host.refusedAccount = nil
    if var snapshot = latestAttachSnapshot {
      snapshot.account = accountId
      latestAttachSnapshot = snapshot
    }
    keep()
    continuation.yield(.host(host))
  }

  /// Keeps the host's addresses for the next connection, and the one this connection used when
  /// the host does not list it, as a loopback or forwarded address.
  @discardableResult
  private func remember(_ addresses: [DirectAddress], at address: DirectAddress?, adding: Bool = false) -> Bool {
    var addresses = addresses
    if let address, !addresses.contains(where: { $0.key == address.key }) { addresses.append(address) }
    host.addresses = addresses
    return keep(adding: adding)
  }

  // MARK: Data Lane & WebRTC P2P

  // The subscription is local to one welcome. In particular these messages must not
  // enter the RPC queue that survives a transport handoff.
  public func subscribeComputerLive(requestId: String, sessionId: String) throws -> AsyncStream<ComputerLiveStatus> {
    let signedIn = account()
    guard foreground, !stopped, !ended, !holdsRequests, let session, !host.belongsElsewhere(signedIn: signedIn),
      windows[requestId] == nil, !cancelledWindows.contains(requestId), !Task.isCancelled
    else { throw TransportError.closed }
    guard session.features.contains(computerLiveFeature), session.features.contains(dataLaneFeature) else {
      throw HostRequestError(
        code: "unavailable", message: "Update the host to view a computer window.", reason: "update_host")
    }
    let events = AsyncStream<ComputerLiveStatus>.makeStream(bufferingPolicy: .bufferingNewest(8))
    events.continuation.onTermination = { [weak self] _ in
      Task { await self?.unsubscribeComputerLive(requestId) }
    }
    windows[requestId] = WindowSubscription(connection: connection, account: signedIn, events: events.continuation)
    guard
      sendJSON(["type": "computer.live.subscribe", "requestId": .string(requestId), "sessionId": .string(sessionId)])
    else {
      unsubscribeComputerLive(requestId)
      throw TransportError.closed
    }
    return events.stream
  }

  private func windowStatus(_ status: ComputerLiveStatus) {
    let id = status.requestId
    // A page can disappear before the first status supplies the lease to release.
    if let index = cancelledWindows.firstIndex(of: id) {
      cancelledWindows.remove(at: index)
      if !holdsRequests, let viewer = status.viewerId {
        sendJSON(["type": "computer.live.unsubscribe", "viewerId": .string(viewer)])
      }
      return
    }
    guard let window = windows[id], window.connection == connection,
      window.viewerId == nil || window.viewerId == status.viewerId
    else { return }
    windows[id]?.viewerId = status.viewerId
    guard window.account == account() else { return unsubscribeComputerLive(id) }
    window.events.yield(status)
    if status.state == .ended || status.state == .unavailable {
      windows.removeValue(forKey: id)?.events.finish()
      useEnded()
    }
  }

  public func renewComputerLive(_ requestId: String) -> Bool {
    guard foreground, !holdsRequests, let window = windows[requestId],
      window.connection == connection
    else { return false }
    guard window.account == account() else {
      unsubscribeComputerLive(requestId)
      return false
    }
    guard let id = window.viewerId else { return false }
    return sendJSON(["type": "computer.live.renew", "viewerId": .string(id)])
  }

  public func unsubscribeComputerLive(_ requestId: String) {
    guard let window = windows.removeValue(forKey: requestId) else { return }
    defer { useEnded() }
    window.events.finish()
    guard !holdsRequests, window.connection == connection else { return }
    if let id = window.viewerId {
      sendJSON(["type": "computer.live.unsubscribe", "viewerId": .string(id)])
    } else {
      if cancelledWindows.count == 16 { cancelledWindows.removeFirst() }
      cancelledWindows.append(requestId)
    }
  }

  private func releaseWindows(notify: Bool = true) {
    if notify {
      for id in windows.keys { unsubscribeComputerLive(id) }
    } else {
      for window in windows.values { window.events.finish() }
      windows.removeAll()
      cancelledWindows.removeAll()
    }
  }

  /// Begin tracking before the handshake, then check again as the lane passes to its viewer.
  func keepRelayLane(_ transport: RelayTransport, origin: String, owner: String?, lane: ClientDataLane? = nil) -> Bool {
    let id = ObjectIdentifier(transport)
    guard !stopped, !ended, !transport.withdrawn, account() == owner, let relay, !relay.barsOwnRelay(at: origin),
      lane == nil || (relayLanes[id]?.transport === transport && lane?.isClosed == false)
    else {
      relayLanes[id] = nil
      return false
    }
    relayLanes = relayLanes.filter { $0.value.transport != nil && $0.value.lane?.isClosed != true }
    relayLanes[id] = RelayLane(origin: origin, owner: owner, transport: transport, lane: lane)
    return true
  }

  private func closeRelayLanes() {
    let paths = relayLanes.values
    relayLanes.removeAll()
    for path in paths { path.close() }
  }

  func computerLiveCurrent(_ context: DataLaneContext) -> Bool {
    foreground && !stopped && !ended && !holdsRequests && connection == context.controlConnection
      && host.id == context.host.id && session?.features.contains(computerLiveFeature) == true
      && session?.features.contains(dataLaneFeature) == true && account() == context.client.account
  }

  /// Whether a desktop may still go through a node: one that is open on whichever connection the
  /// session has, any other only on the one of `context`.
  func rdCurrent(_ context: DataLaneContext, for request: RDPreparation? = nil) -> Bool {
    guard rdPermits(context) else { return false }
    if let request, let viewer = rdViewers[request.binding.viewerId], viewer.request === request, viewer.isOpen {
      return true
    }
    return !holdsRequests && session != nil && connection == context.controlConnection
  }

  /// Whether the host, its relay and what this device may use are those of `context`.
  private func rdPermits(_ context: DataLaneContext) -> Bool {
    !stopped && !ended && host.id == context.host.id && host.relay?.id == context.host.relay?.id
      && host.relay?.groups?.contains(.community) != false && relay?.allowed() == true
      && account() == context.client.account
  }

  /// Somebody is about to be asked about the node of a desktop: it is in use from now on, until
  /// `releaseRD(_:notify:)`, so the session does not move away under the question.
  func openRD(_ request: RDPreparation) {
    guard session != nil, request.connection == connection else { return }
    rdOpening[request.binding.viewerId] = request
  }

  func prepareRD(_ request: RDPreparation, context: DataLaneContext) async throws -> JSONValue {
    let id = request.binding.viewerId
    guard rdCurrent(context), session?.features.contains(rdRelayFeature) == true,
      request.connection == connection, rdViewers[id] == nil, !Task.isCancelled
    else { throw TransportError.closed }
    rdViewers[id] = RDViewer(request: request, context: context, connection: connection)
    rdOpening[id] = nil
    guard sendJSON(request.binding.message("rd.prepare")) else { throw TransportError.closed }
    // The host may take a while over it, but not over this. A dead connection is not waited for.
    checkConnection()
    let timeout = Task {
      guard (try? await Task.sleep(for: .seconds(15))) != nil else { return }
      request.reply.continuation.finish()
    }
    defer { timeout.cancel() }
    for await result in request.reply.stream {
      try Task.checkCancellation()
      guard rdCurrent(context), rdViewers[id]?.request === request else { throw TransportError.closed }
      return result
    }
    try Task.checkCancellation()
    throw TransportError.closed
  }

  /// The picture is open, on a connection of its own. From now on it stays while the session does.
  func keepRD(_ request: RDPreparation, context: DataLaneContext) -> Bool {
    let id = request.binding.viewerId
    guard rdCurrent(context), rdViewers[id]?.request === request else { return false }
    rdViewers[id]?.isOpen = true
    return true
  }

  func releaseRD(_ request: RDPreparation, notify: Bool = true, withdrawn: Bool = false) {
    let id = request.binding.viewerId
    defer { useEnded() }
    if rdOpening[id] === request { rdOpening[id] = nil }
    guard let viewer = rdViewers[id], viewer.request === request else { return }
    rdViewers[id] = nil
    if notify, session != nil, connection == viewer.connection, !holdsRequests {
      sendJSON(request.binding.message("rd.cancel"))
    } else if notify, viewer.isOpen, resumeToken != nil {
      rdEnded.append(request.binding)
    }
    request.invalidate(withdrawn: withdrawn)
  }

  /// `withdrawn` says that this device may not have them any more, so none is opened again by itself.
  private func releaseRDViewers(withdrawn: Bool = false) {
    for viewer in rdViewers.values { releaseRD(viewer.request, withdrawn: withdrawn) }
  }

  /// The session went on with this connection, and so do the pictures that are open, except those
  /// this device could not open now.
  private func carryRDViewers() {
    for (id, viewer) in rdViewers {
      rdViewers[id]?.connection = connection
      if !rdPermits(viewer.context) || session?.features.contains(rdRelayFeature) != true {
        releaseRD(viewer.request, withdrawn: true)
      }
    }
    tellRDEnded()
  }

  private func tellRDEnded() {
    guard session != nil, !holdsRequests else { return }
    for binding in rdEnded { sendJSON(binding.message("rd.cancel")) }
    rdEnded = []
  }

  /// Whether something new can be opened with the host now.
  public enum Readiness: Sendable {
    case ready
    /// The session has no connection that is known to work, which the state only tells once it lasts.
    case waiting
    /// The channel ended, and does not connect again by itself.
    case over
  }

  public var readiness: Readiness {
    if stopped || ended { return .over }
    return session != nil && !holdsRequests && !isPingPending ? .ready : .waiting
  }

  /// The same once the session's connection has answered.
  public func checkedReadiness() async -> Readiness {
    _ = await answers(on: connection)
    return readiness
  }

  /// Has the session's connection answer within seconds, as once another one to the host went: what
  /// took that may have taken this too.
  public func checkConnection() {
    guard let session, session.version >= keepaliveVersion else { return }
    pingNow(quick: uploads.isEmpty)
  }

  /// Whether the session is still on the connection a `dataLaneContext()` was made for.
  func isOn(_ connection: Int) -> Bool { session != nil && self.connection == connection }

  /// Whether the host answers there too, once something that went over it or beside it failed.
  func answers(on connection: Int) async -> Bool {
    guard isOn(connection) else { return false }
    checkConnection()
    while isOn(connection), isPingPending, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
    return isOn(connection)
  }

  /// Returns a snapshot of connection parameters for dialing an independent `role: "data"` lane.
  public func dataLaneContext() async -> DataLaneContext {
    let main = relay?.main ?? Relay.main
    let knownOfficial = await relay?.regions?.officialOrigins() ?? []
    let ownEndpoints: [RelayEndpoint]
    let allowedRdRelays: [RelayEndpoint]
    let rdRelayMode: RelayRoutingMode
    if let hostRelay = host.relay {
      if let regions = relay?.regions {
        let owns = await regions.effectiveOwnEndpoints(for: host.id, hostRelay: hostRelay)
        ownEndpoints = owns.map { RelayEndpoint(origin: $0.url, pin: $0.pin, sendsToken: false, group: nil) }
        let includeCloud = relay?.canUseOfficial ?? false
        let rdPlan = await regions.dataLaneRelayEndpoints(
          for: host.id,
          hostRelay: hostRelay,
          includeOfficial: includeCloud,
          policy: .noCommunity,
          routePreference: usableRoutePreference, awaitingToken: true)
        allowedRdRelays = rdPlan.endpoints
        rdRelayMode = rdPlan.mode
      } else {
        let owns = hostRelay.ownEndpoints(main: main, officialOrigins: knownOfficial)
        ownEndpoints = owns.map { RelayEndpoint(origin: $0.url, pin: $0.pin, sendsToken: false, group: nil) }
        allowedRdRelays = ownEndpoints
        rdRelayMode = hostRelay.policy?.mode ?? .auto
      }
    } else {
      ownEndpoints = []
      allowedRdRelays = []
      rdRelayMode = .auto
    }
    let isOnCloud = onKettuRelay(session?.reach)
    let isOnBlockedRdRelay: Bool
    if case .relay(let origin, _, _, false)? = session?.reach {
      if let regions = relay?.regions {
        isOnBlockedRdRelay = await regions.cloudRelayGroup(for: origin) != .official
      } else {
        isOnBlockedRdRelay = true
      }
    } else {
      isOnBlockedRdRelay = false
    }
    let usable = ownEndpoints.filter { relay?.barsOwnRelay(at: $0.origin) != true }
    return DataLaneContext(
      host: host,
      client: helloClient(),
      deviceKey: deviceKey,
      addresses: dialableAddresses,
      connect: connect,
      relay: relay,
      ownRelay: usable.first,
      ownRelays: usable,
      allowedRdRelays: allowedRdRelays.filter { $0.sendsToken || relay?.barsOwnRelay(at: $0.origin) != true },
      rdRelayMode: rdRelayMode,
      currentReach: session?.reach,
      isOnOfficialRelay: isOnCloud,
      isOnBlockedRdRelay: isOnBlockedRdRelay,
      controlConnection: connection,
      hostFeatures: session?.features ?? [],
      hasLocalPeers: peers != nil,
      isConnected: !stopped && !ended && session != nil,
      clock: timing.desktop,
      network: network,
      punchFailed: punchFailedIn == network
    )
  }

  /// Opens a WebRTC `kettu-data` DataChannel transport over the active encrypted Control Lane.
  /// Reuses an established PeerConnection when possible and records anonymous daily P2P punch stats.
  public func openP2pDataTransport(bypassBackoff: Bool = false) async throws -> DataChannelTransport {
    guard !stopped, !ended, let session, !session.withdrawn else {
      throw P2pPunchError(reason: .closed, message: "Host session is offline")
    }
    let features = session.features
    guard features.contains(P2PConstants.dataFeature) || features.contains(P2PConstants.feature) else {
      throw P2pPunchError(reason: .unsupported, message: "Host does not support WebRTC P2P")
    }
    guard let system = peers else {
      throw P2pPunchError(reason: .unsupported, message: "Peer-to-peer transport is unavailable")
    }
    try Task.checkCancellation()

    let currentConnection = connection
    if let active = activePeer, active.isReusable, active.account == session.account {
      do {
        let transport = try await active.openChannel(.data)
        if Task.isCancelled {
          transport.close()
          throw CancellationError()
        }
        p2pBackoff.recordSuccess()
        punchFailedIn = nil
        await relay?.regions?.recordP2pPunch(opened: true)
        return transport
      } catch is CancellationError {
        throw CancellationError()
      } catch {
        guard activePeer === active, connection == currentConnection, self.session != nil else { throw error }
        if active.isReusable { leftPeers.append(active) }
        activePeer = nil
      }
    }

    if bypassBackoff {
      p2pBackoff.reset()
    } else if !p2pBackoff.canAttempt() {
      let waitMs = p2pBackoff.retryAfterMs()
      throw P2pPunchError(
        reason: .rateLimited,
        message: "P2P punch cooling down (\(waitMs)ms)",
        retryAfterMs: waitMs
      )
    }

    let currentNetwork = network
    let (signalStream, signalContinuation) = AsyncStream.makeStream(of: P2pMessage.self)
    Task { [weak self] in
      for await message in signalStream {
        await self?.sendP2pMessage(message, onConnection: currentConnection)
      }
    }
    let offer = PeerOffer(system: system, label: .data, account: session.account) { message in
      signalContinuation.yield(message)
    }
    p2pOffers[offer.id] = offer

    defer {
      p2pOffers[offer.id] = nil
      signalContinuation.finish()
    }

    do {
      let transport = try await offer.waitForOpen()
      guard !Task.isCancelled, p2pOffers[offer.id] === offer else {
        transport.close()
        offer.close()
        throw CancellationError()
      }
      // Concurrent opens can both succeed. Keep the first peer reachable for revocation.
      if let activePeer, activePeer.isReusable { leftPeers.append(activePeer) }
      activePeer = offer
      p2pBackoff.recordSuccess()
      punchFailedIn = nil
      await relay?.regions?.recordP2pPunch(opened: true)
      return transport
    } catch {
      // One that nobody waited for any longer says nothing about the network.
      guard !Task.isCancelled, p2pOffers[offer.id] === offer else { throw CancellationError() }
      let punchError =
        (error as? P2pPunchError)
        ?? P2pPunchError(reason: .iceFailed, message: error.localizedDescription)
      // Nor does one from before the network changed, or whose signals had no connection any more.
      if network == currentNetwork, connection == currentConnection {
        p2pBackoff.recordFailure(reason: punchError.reason)
        punchFailedIn = currentNetwork
      }
      await relay?.regions?.recordP2pPunch(opened: false, reason: punchError.reason)
      throw punchError
    }
  }

  /// A desktop went on without its punch, which had its time in `network` and was not through.
  func leftPunch(in network: Int) {
    if network == self.network { punchFailedIn = network }
  }

  /// Closes any active or in-flight WebRTC P2P connections (e.g. on backgrounding or disconnect).
  public func closeP2pConnections() {
    closeP2pConnections { _ in true }
  }

  private func closeP2pConnections(where shouldClose: (PeerOffer) -> Bool) {
    leftPeers.removeAll { peer in
      guard shouldClose(peer) else { return false }
      peer.close()
      return true
    }
    for (id, offer) in p2pOffers where shouldClose(offer) {
      p2pOffers[id] = nil
      offer.close()
    }
    if let activePeer, shouldClose(activePeer) {
      activePeer.close()
      self.activePeer = nil
    }
  }

  /// The connection that carried their signals went. What is open on a peer goes on with the session,
  /// while the next channel asks for a peer of its own: the network may be another one now.
  private func leaveP2pConnection() {
    for offer in p2pOffers.values { offer.close() }
    p2pOffers.removeAll()
    leftPeers.removeAll { !$0.isReusable }
    if let activePeer { leftPeers.append(activePeer) }
    activePeer = nil
  }

  private func sendP2pMessage(_ message: P2pMessage, onConnection expected: Int) {
    guard !stopped, !ended, connection == expected, session != nil else { return }
    sendJSON(message.json)
  }

  // MARK: Notifications

  /// `notifications.get`: this device's notifications on the host, from protocol 4 on a host
  /// whose welcome offers `Push.feature`. The host's signing key is kept with it.
  public func notifications() async throws -> NotificationsState {
    try await notificationsRequest("notifications.get", .null)
  }

  /// `notifications.set`: this device's push target and choices on the host, as `notifications()`.
  public func setNotifications(_ update: NotificationsUpdate) async throws -> NotificationsState {
    try await notificationsRequest("notifications.set", update.json)
  }

  private func notificationsRequest(_ method: String, _ params: JSONValue) async throws -> NotificationsState {
    let result: JSONValue
    do {
      result = try await request(method, params)
    } catch let error as HostRequestError where error.code == "unavailable" {
      throw PushError.unsupported
    }
    guard let state = NotificationsState(json: result, hostVersion: host.version) else { throw PushError.invalidState }
    // A host on the relay is known by the same key there, so its notifications name the same id.
    if let relay = host.relay, relay.id != state.hostId { throw PushError.invalidState }
    if host.signingKey != state.hostKey {
      host.signingKey = state.hostKey
      keep()
    }
    return state
  }

  @discardableResult
  private func keep(adding: Bool = false) -> Bool {
    guard !discardingPairing else { return !adding }
    do {
      if let pendingHost {
        try pendingHost.save(host)
      } else if let storePairing {
        if adding {
          try store?.save(host, pairing: storePairing)
        } else {
          try store?.update(host, pairing: storePairing)
        }
      }
      return true
    } catch {
      Logger.remote.error("Could not keep the host")
      return !adding
    }
  }

  // MARK: State

  /// What a host reached by no route shows as: offline when the relay said so, else unreachable.
  private var missedState: ConnectionState {
    missed == .hostOffline ? .hostOffline(since: lastOnline) : .unreachable
  }

  /// Says how the channel reaches the host, once it changes, or `always`.
  private func say(_ next: HostReach, always: Bool = false) {
    guard always || next != reach else { return }
    reach = next
    continuation.yield(.reach(next))
  }

  private func setState(_ next: ConnectionState) {
    guard next != state else { return }
    state = next
    reconnectingTimer?.cancel()
    reconnectingTimer = nil
    if next == .reconnecting {
      reconnectingSince = .now
      turnUnreachable(at: reconnectingSince + timing.reconnecting)
    }
    switch next {
    case .unreachable, .hostOffline:
      if !redialingHandoff || !attempting { failQueued() }
    case .connecting, .connected, .reconnecting: break
    }
    continuation.yield(.state(next))
  }

  /// Shows a drop as unreachable at `time`, unless the session is back by then.
  private func turnUnreachable(at time: ContinuousClock.Instant) {
    reconnectingUntil = time
    reconnectingTimer?.cancel()
    reconnectingTimer = Task { [weak self] in
      guard (try? await Task.sleep(until: time)) != nil else { return }
      await self?.reconnectingTimedOut()
    }
  }

  private func reconnectingTimedOut() {
    // While the relay waits for its token, the host was not tried through it yet.
    guard state == .reconnecting, tokenWait.began == nil else { return }
    setState(missedState)
  }

  /// Puts off when a drop shows as unreachable by what the relay waited for its token meanwhile.
  private func waitingForToken(_ waiting: Bool) {
    let now = ContinuousClock.now
    let began = tokenWait.began
    tokenWait.update(waiting, at: now)
    guard !waiting, let began, state == .reconnecting else { return }
    turnUnreachable(at: reconnectingUntil + (now - max(began, reconnectingSince)))
  }

  /// Whether the app came back to the foreground a moment ago.
  private var isReturning: Bool {
    cameForwardAt.map { ContinuousClock.now - $0 < timing.returning } ?? false
  }

  /// Shows the quiet drop as reconnecting unless the session is back within `returning`.
  private func showQuietDrop() {
    quietTimer?.cancel()
    quietTimer = Task { [weak self, timing] in
      guard (try? await Task.sleep(for: timing.returning)) != nil else { return }
      await self?.endQuiet(showing: true)
    }
  }

  /// Ends a quiet drop: shown as reconnecting when it lasted, or gone once the session is back.
  private func endQuiet(showing: Bool) {
    quietTimer?.cancel()
    quietTimer = nil
    guard quiet else { return }
    quiet = false
    if showing && session == nil { setState(.reconnecting) }
  }

  /// Waits for `duration`, or until woken when nil; `wake()` ends it early.
  private func sleep(_ duration: Duration?) async {
    await withCheckedContinuation { continuation in
      sleeping = continuation
      if let duration {
        sleepTimer = Task { [weak self] in
          guard (try? await Task.sleep(for: duration)) != nil else { return }
          await self?.wake()
        }
      }
    }
  }

  private func wake() {
    sleepTimer?.cancel()
    sleepTimer = nil
    // The loop goes on only once this call has returned.
    if nextRound != nil { nextRound = .now }
    sleeping?.resume()
    sleeping = nil
  }

  // MARK: Errors

  private static func text(_ key: String.LocalizationValue) -> String { t(key) }

  private static var offline: HostRequestError {
    HostRequestError(code: "offline", message: text("The host is offline."), unsentLocally: true)
  }

  private static var dropped: HostRequestError {
    HostRequestError(code: "host_restarted", message: text("The connection to the host dropped."))
  }

  private static func brokenStream(_ code: String) -> HostRequestError {
    broken(ReplyFailure(stage: .receive, code: code))
  }

  private static func broken(_ failure: ReplyFailure) -> HostRequestError {
    HostRequestError(code: "internal", message: text("The host sent bytes that do not add up."), reply: failure)
  }

  /// Also what the app says before it tries.
  public static var tooLarge: String { text("Larger than 20 MB, the most a computer takes.") }

  private static func hostError(_ error: JSONValue?) -> HostRequestError {
    HostRequestError.from(hostError: error, fallbackMessage: text("The host sent a malformed error."))
  }
}
