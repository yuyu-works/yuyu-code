import Foundation
import Synchronization
import os

// Independent client Data Lane (`Noise_IK` + `hello.role = "data"` + `StreamMux`) with strict
// relay policy enforcement (`.noOfficial` for Remote Desktop), automatic direct LAN/VPN &
// self-hosted relay dialing, WebRTC P2P (`kettu-data`) fallback, keepalive, and 60s idle close.

/// Thread-safe Noise-encrypted transport adapter for `StreamMux`.
/// Seals and writes frames atomically under a mutex so Noise nonces stay strictly ordered
/// across concurrent streams.
public final class NoiseStreamMuxTransport: StreamMuxTransport {
  private struct SendState {
    var channel: NoiseChannel
    var closed = false
  }

  private let transport: any Transport
  private let sendState: Mutex<SendState>
  private let scope = Mutex<RDStreamScope?>(nil)

  func restrict(to scope: RDStreamScope) { self.scope.withLock { $0 = scope } }

  public init(transport: any Transport, channel: NoiseChannel) {
    self.transport = transport
    self.sendState = Mutex(SendState(channel: channel))
  }

  public func sendJson(_ message: DataLaneControlMessage) throws {
    if case .open(_, let target, _, let meta) = message {
      // Even direct mux callers must use a checked, viewer-bound lane for a window.
      let allowed = scope.withLock { $0 }?.take(target, meta: meta) ?? (target != .core(service: .computerLive))
      guard allowed else {
        throw HostRequestError(code: "forbidden", message: "Unexpected stream on a desktop connection.")
      }
    }
    try sendRawJson(message.json)
  }

  public func sendRawJson(_ value: JSONValue) throws {
    try send(.json(value))
  }

  public func sendBytes(stream: UInt32, data: Data) throws {
    try send(.bytes(stream: stream, data: data))
  }

  public func bufferedBytes() -> Int {
    if let dc = transport as? DataChannelTransport {
      return dc.bufferedBytes
    }
    return 0
  }

  public func drained(below limit: Int) async {
    await transport.drained(below: limit)
  }

  func markClosed() {
    sendState.withLock { $0.closed = true }
  }

  private func send(_ message: NoiseChannel.Message) throws {
    try sendState.withLock { state in
      guard !state.closed else { throw TransportError.closed }
      let frames = try state.channel.seal(message)
      for frame in frames {
        try transport.send(frame)
      }
    }
  }
}

/// How far this device got on each path before a desktop dial failed.
public struct DataLaneFailure: Hashable, Sendable {
  public enum Direct: Error, Hashable, Sendable {
    case noAddresses, cellular, localNetworkDenied, unreachable, timedOut, handshake
  }
  public enum Peer: Hashable, Sendable {
    case offline, unsupported, negotiation, handshake
    case hostICEFailed(local: P2pFailureReason)
  }
  public enum Relay: Hashable, Sendable {
    case unavailable, failed, declined, approvalTimeout
    case bandwidth(String), streams(Int), nodeFailed(String)
    case updateHost, hostSignedOut, accountMismatch, disabledByHost

    /// Whether the node, or somebody asked about it, answered for good: no other way was open before
    /// it, so trying them again only puts that answer off.
    var endsAttempt: Bool {
      switch self {
      case .bandwidth, .streams, .declined, .approvalTimeout: true
      default: false
      }
    }
  }
  public var direct: Direct
  public var peer: Peer
  public var relay: Relay
}

extension DataLaneRouteKind {
  /// The stage of a desktop's dial this way comes by; nil for a node, which is asked by itself.
  var stage: ClientDataLane.DialStage? {
    switch self {
    case .lanDirect, .direct, .ssh: .dialingDirect
    case .p2p: .punchingP2p
    case .ownRelay, .officialRelay: .dialingRelay
    case .rdRelay, .communityRelay, .mainRelay: nil
    }
  }
}

/// Active client-side independent Data Lane (`role: "data"`).
public final class ClientDataLane: Sendable {
  /// Stage reported while dialing a new Data Lane.
  public enum DialStage: Sendable, Hashable, CaseIterable {
    case dialingDirect
    case punchingP2p
    case dialingRelay
  }

  /// When a lane that hears nothing is given up: it asks after `quiet`, and waits `answer`.
  struct Keepalive: Sendable {
    var quiet: Duration
    var answer: Duration
    static let standard = Keepalive(quiet: .seconds(10), answer: .seconds(5))
    /// A picture somebody watches. Its computer says something every other second.
    static let desktop = Keepalive(quiet: .seconds(3), answer: .seconds(3))
  }

  private struct State {
    var closed = false
    var closingReason: ClosingReason?
    var heardAt: ContinuousClock.Instant = .now
    var pingedAt: ContinuousClock.Instant?
    var idleTimer: Task<Void, Never>?
    var keepaliveTask: Task<Void, Never>?
    var readTask: Task<Void, Never>?
  }

  public let routeKind: DataLaneRouteKind
  public let welcomeVersion: Int
  public let welcomeFeatures: Set<String>
  public let mux: StreamMux

  private let transport: any Transport
  private let muxTransport: NoiseStreamMuxTransport
  private let idleTimeout: Duration
  private let quietInterval: Duration
  private let answerTimeout: Duration
  private let onEnded: (@Sendable () -> Void)?
  private let state = Mutex(State())

  /// Creates an active `ClientDataLane` from an already-welcomed `NoiseChannel` and `Transport`.
  public init(
    transport: any Transport,
    channel: NoiseChannel,
    routeKind: DataLaneRouteKind,
    welcomeVersion: Int,
    welcomeFeatures: Set<String>,
    idleTimeout: Duration = DataLaneConstants.idleTimeout,
    quietInterval: Duration = .seconds(10),
    answerTimeout: Duration = .seconds(5),
    onEnded: (@Sendable () -> Void)? = nil
  ) {
    self.transport = transport
    self.routeKind = routeKind
    self.welcomeVersion = welcomeVersion
    self.welcomeFeatures = welcomeFeatures
    self.idleTimeout = idleTimeout
    self.quietInterval = quietInterval
    self.answerTimeout = answerTimeout
    self.onEnded = onEnded

    let muxTransport = NoiseStreamMuxTransport(transport: transport, channel: channel)
    self.muxTransport = muxTransport

    // The lane owns its mux. A strong callback reference would retain every closed viewer.
    struct WeakLane { weak var lane: ClientDataLane? }
    let selfBox = Mutex(WeakLane())
    self.mux = StreamMux(
      role: .initiator,
      transport: muxTransport,
      onActiveCountChange: { count in
        selfBox.withLock { $0.lane }?.handleActiveCountChange(count)
      }
    )
    selfBox.withLock { $0.lane = self }

    // Dedicated receive channel for inbound decryption (receive cipher state is independent of send).
    let receiveChannel = channel
    let readTask = Task<Void, Never> { [weak self] in
      guard let self else { return }
      await self.readLoop(initialChannel: receiveChannel)
    }
    state.withLock { $0.readTask = readTask }

    if welcomeVersion >= keepaliveVersion {
      startKeepalive()
    }
    armIdleTimerIfNeeded()
  }

  public var isClosed: Bool {
    state.withLock { $0.closed }
  }

  public var activeStreams: Int {
    mux.activeCount
  }

  public var closingReason: ClosingReason? {
    state.withLock { $0.closingReason }
  }

  /// Called before a dedicated lane is handed to the viewer.
  func restrictDesktop(to viewerId: String, purpose: RDViewerPurpose? = nil) {
    muxTransport.restrict(to: RDStreamScope(viewerId: viewerId, purpose: purpose))
  }

  /// Opens a logical stream over this Data Lane.
  public func openStream(
    target: LaneTarget,
    initWindow: Int? = nil,
    meta: JSONObject? = nil,
    timeout: Duration = DataLaneConstants.defaultOpenTimeout
  ) async throws -> MuxStream {
    guard !isClosed else {
      throw HostRequestError(code: "unavailable", message: "Data lane is closed")
    }
    return try await mux.openStream(target: target, initWindow: initWindow, meta: meta, timeout: timeout)
  }

  /// Closes the Data Lane, cancelling all streams and tearing down the underlying transport.
  public func close() {
    end()
  }

  // MARK: - Handshake & Dialing

  /// Open one fresh, bidirectional window stream. The caller owns the stream and its
  /// lane. Neither a rejected open nor a failed feature check can start another route.
  public static func openComputerLive(
    via remote: RemoteChannel,
    viewerId: String,
    approveNode: (@Sendable (RDNode) async -> Bool)? = nil,
    onStage: (@Sendable (DialStage) -> Void)? = nil,
    onClose: @escaping @Sendable (HostRequestError) -> Void = { _ in }
  ) async throws -> (lane: ClientDataLane, stream: MuxStream) {
    try await openComputerLive(
      via: remote, viewerId: viewerId, approveNode: approveNode,
      approvalTimeout: RDViewerBinding.approvalTimeout, onStage: onStage, onClose: onClose)
  }

  static func openComputerLive(
    via remote: RemoteChannel,
    viewerId: String,
    approveNode: (@Sendable (RDNode) async -> Bool)? = nil,
    approvalTimeout: Duration,
    onStage: (@Sendable (DialStage) -> Void)? = nil,
    onClose: @escaping @Sendable (HostRequestError) -> Void = { _ in }
  ) async throws -> (lane: ClientDataLane, stream: MuxStream) {
    try Task.checkCancellation()
    guard UUID(uuidString: viewerId) != nil else {
      throw HostRequestError(code: "forbidden", message: "Invalid window viewer.")
    }
    let context = await remote.dataLaneContext()
    let disconnected = HostRequestError(code: "host_offline", message: "The host connection changed.")
    guard context.isConnected else { throw disconnected }
    guard context.supportsComputerLive else {
      throw HostRequestError(
        code: "unavailable", message: "Update the host to view a computer window.",
        reason: "update_host")
    }
    guard await remote.computerLiveCurrent(context) else { throw disconnected }
    let lane: ClientDataLane
    do {
      lane = try await dial(
        via: remote, context: context, policy: .noOfficial,
        computerLive: true, onStage: onStage)
      lane.restrictDesktop(to: viewerId, purpose: .computerLive)
    } catch let error as HostRequestError where error.isOfficialRelayRestricted && error.dataLaneFailure != nil {
      guard let approveNode, await remote.computerLiveCurrent(context) else { throw error }
      let (dedicated, _) = try await dialViewer(
        via: remote, context: context, viewerId: viewerId,
        purpose: .computerLive, original: error, approve: approveNode,
        approvalTimeout: approvalTimeout,
        onAttempt: { onStage?(.dialingRelay) }, onClose: { error, _ in onClose(error) })
      lane = dedicated
    }
    do {
      try Task.checkCancellation()
      guard await remote.computerLiveCurrent(context) else { throw disconnected }
      let stream = try await withTaskCancellationHandler {
        try await lane.openStream(
          target: .core(service: .computerLive),
          meta: ["v": 1, "viewerId": .string(viewerId)])
      } onCancel: {
        lane.close()
      }
      try Task.checkCancellation()
      guard await remote.computerLiveCurrent(context) else { throw disconnected }
      return (lane, stream)
    } catch {
      lane.close()
      try Task.checkCancellation()
      throw error
    }
  }

  /// Runs a `Noise_IK` handshake + `hello { role: "data" }` + `welcome` over an already-connected `Transport`.
  public static func handshake(
    transport: any Transport,
    hostKey: Data,
    deviceKey: NoiseKeyPair,
    client: ClientInfo,
    routeKind: DataLaneRouteKind,
    p2pFeature: Bool = true,
    welcomeTimeout: Duration = DataLaneConstants.welcomeTimeout,
    idleTimeout: Duration = DataLaneConstants.idleTimeout,
    onEnded: (@Sendable () -> Void)? = nil
  ) async throws -> ClientDataLane {
    guard routeKind != .rdRelay else { transport.close(); throw TransportError.invalidAddress }
    return try await performHandshake(
      transport: transport, hostKey: hostKey, deviceKey: deviceKey, client: client,
      routeKind: routeKind, p2pFeature: p2pFeature, welcomeTimeout: welcomeTimeout, idleTimeout: idleTimeout,
      onEnded: onEnded)
  }

  static func performHandshake(
    transport: any Transport,
    hostKey: Data,
    deviceKey: NoiseKeyPair,
    client: ClientInfo,
    routeKind: DataLaneRouteKind,
    p2pFeature: Bool, rd: RDViewerBinding? = nil, computerLive: Bool = false,
    welcomeTimeout: Duration = DataLaneConstants.welcomeTimeout,
    idleTimeout: Duration = DataLaneConstants.idleTimeout, keepalive: Keepalive = .standard,
    onEnded: (@Sendable () -> Void)? = nil
  ) async throws -> ClientDataLane {
    try await open(
      transport: transport, client: client, routeKind: routeKind, p2pFeature: p2pFeature,
      welcomeTimeout: welcomeTimeout, idleTimeout: idleTimeout, keepalive: keepalive, onEnded: onEnded, rd: rd,
      computerLive: computerLive || rd?.purpose == .computerLive
    ) {
      var handshake = try NoiseHandshake(
        pattern: .ik, role: .initiator(remoteStaticKey: hostKey), staticKey: deviceKey)
      try transport.send(try handshake.writeMessage())
      _ = try handshake.readMessage(try await transport.receive())
      return try handshake.split()
    }
  }

  private static func open(
    transport: any Transport, client: ClientInfo, routeKind: DataLaneRouteKind, p2pFeature: Bool,
    welcomeTimeout: Duration = DataLaneConstants.welcomeTimeout,
    idleTimeout: Duration = DataLaneConstants.idleTimeout, keepalive: Keepalive = .standard,
    onEnded: (@Sendable () -> Void)?,
    rd: RDViewerBinding? = nil, computerLive: Bool = false, authenticate: () async throws -> NoiseTransportCiphers
  ) async throws -> ClientDataLane {
    if computerLive {
      let dedicated = rd?.purpose == .computerLive && routeKind == .rdRelay
      guard dedicated || (rd == nil && routeKind.satisfies(.noOfficial)) else {
        transport.close()
        throw officialRelayRestrictedError()
      }
    }
    let deadline = Task {
      guard (try? await Task.sleep(for: welcomeTimeout)) != nil else { return }
      transport.close()
    }
    defer { deadline.cancel() }

    do {
      var channel = NoiseChannel(ciphers: try await authenticate())
      let hello = helloMessage(client, role: .data, p2p: p2pFeature, rd: rd, computerLive: computerLive)
      for frame in try channel.seal(.json(hello)) {
        try transport.send(frame)
      }

      while true {
        try Task.checkCancellation()
        guard case .json(let value)? = try channel.open(try await transport.receive()) else { continue }
        if let welcome = Welcome(json: value) {
          guard welcome.features.contains(dataLaneFeature), rd == nil || welcome.features.contains(rdRelayFeature),
            !computerLive || welcome.features.contains(computerLiveFeature)
          else {
            transport.close()
            throw HostRequestError(
              code: "unavailable", message: "Host does not support the requested data lane",
              reason: computerLive ? "update_host" : nil)
          }
          return ClientDataLane(
            transport: transport,
            channel: channel,
            routeKind: routeKind,
            welcomeVersion: welcome.version,
            welcomeFeatures: welcome.features,
            idleTimeout: idleTimeout,
            quietInterval: keepalive.quiet,
            answerTimeout: keepalive.answer,
            onEnded: onEnded
          )
        }
        if value["type"]?.stringValue == "closing" {
          let reason = value["reason"]?.stringValue.flatMap(ClosingReason.init(rawValue:))
          transport.close()
          let code = (reason == .removed || reason == .otherAccount) ? "forbidden" : "host_offline"
          throw HostRequestError(
            code: code,
            message: reason.map { "Host closed data lane (\($0.rawValue))" } ?? "Host closed data lane"
          )
        }
        switch value["type"]?.stringValue {
        case "ping":
          for frame in try channel.seal(.json(["type": "pong"])) { try transport.send(frame) }
        case "pong":
          continue
        default:
          transport.close()
          throw HostRequestError(code: "unavailable", message: "Unexpected message before data lane welcome")
        }
      }
    } catch {
      transport.close()
      throw error
    }
  }

  /// Dials an independent `role: "data"` lane to the host of `remote`, strictly enforcing `policy`.
  ///
  /// Under `.noCommunity` (Remote Desktop), cross-network routing follows strict QoS order:
  /// 1. Direct LAN / VPN (`ctx.addresses`)
  /// 2. WebRTC P2P NAT traversal (`kettu-data`)
  /// 3. Permitted relays in effective chain order (self-hosted `own-relay` and paid Pro
  ///    `official-relay` ONLY; Community Sponsored Pool and main relay are strictly excluded).
  ///
  /// Under `.noOfficial`, ALL cloud relays (official Pro, community, and main) are excluded;
  /// only Direct LAN/VPN, self-hosted relays, and WebRTC P2P are permitted.
  public static func dial(
    via remote: RemoteChannel,
    policy: DataLaneRelayPolicy = .noCommunity,
    bypassP2pBackoff: Bool = false,
    timeout: Duration = .seconds(10),
    onStage: (@Sendable (DialStage) -> Void)? = nil,
    onEnded: (@Sendable () -> Void)? = nil
  ) async throws -> ClientDataLane {
    try await dial(
      via: remote, context: await remote.dataLaneContext(), policy: policy,
      computerLive: false, bypassP2pBackoff: bypassP2pBackoff, timeout: timeout, onStage: onStage, onEnded: onEnded)
  }

  /// `first` goes before the other stages of a desktop, as the one the picture before came by.
  static func dial(
    via remote: RemoteChannel,
    context ctx: RemoteChannel.DataLaneContext,
    policy: DataLaneRelayPolicy,
    computerLive: Bool = false,
    first: DialStage? = nil,
    bypassP2pBackoff: Bool = false,
    timeout: Duration = .seconds(10),
    keepalive: Keepalive = .standard,
    onStage: (@Sendable (DialStage) -> Void)? = nil,
    onEnded: (@Sendable () -> Void)? = nil
  ) async throws -> ClientDataLane {
    let key = try ctx.deviceKey()
    let hostKey = ctx.host.publicKey

    let hasCloudHostRelay: Bool = {
      guard let hostRelay = ctx.host.relay else { return false }
      let main = ctx.relay?.main ?? Relay.main
      return hostRelay.urls.contains { Relay.isTrusted($0, main: main) } || ctx.isOnOfficialRelay
    }()

    let hostRelayId: String? = ctx.host.relay?.id
    let normalizedMain = Relay.origin(of: ctx.relay?.main ?? Relay.main) ?? (ctx.relay?.main ?? Relay.main)

    // Defense-in-depth filter for relay candidates permitted under `policy`.
    let permittedRelays: [RelayEndpoint] = {
      guard hostRelayId != nil, ctx.relay != nil else { return [] }
      if computerLive {
        // Preserve the desktop relay order, but only dial endpoints independently
        // identified as the owner's. No ordinary cloud socket is even attempted.
        return ctx.allowedRdRelays.filter { endpoint in
          !endpoint.sendsToken && endpoint.group == nil && endpoint.origin != normalizedMain
            && ctx.ownRelays.contains { $0.origin == endpoint.origin && $0.pin == endpoint.pin }
        }
      }
      switch policy {
      case .noOfficial:
        return ctx.ownRelays.filter { !$0.sendsToken }
      case .noCommunity:
        return ctx.allowedRdRelays.filter { endpoint in
          if !endpoint.sendsToken { return true }
          return endpoint.group == .official && endpoint.origin != normalizedMain
        }
      case .noMain:
        return ctx.allowedRdRelays.filter { endpoint in
          if !endpoint.sendsToken { return true }
          return endpoint.group != .main && endpoint.origin != normalizedMain
        }
      case .any:
        return ctx.allowedRdRelays
      }
    }()

    if policy == .noCommunity || computerLive {
      var failure = DataLaneFailure(
        direct: ctx.host.addresses.isEmpty ? .noAddresses : .cellular,
        peer: ctx.isConnected ? .unsupported : .offline, relay: .unavailable)

      // Direct, then peer to peer, then the permitted relays (self-hosted and paid official ones),
      // except that the stage the last picture came by goes first.
      var p2pError: HostRequestError?
      let stages = first.map { first in [first] + DialStage.allCases.filter { $0 != first } } ?? DialStage.allCases
      for stage in stages {
        switch stage {
        case .dialingDirect:
          guard !ctx.addresses.isEmpty else { continue }
          // A proxy accepting TCP is not proof that it can reach the paired host.
          onStage?(.dialingDirect)
          let directProbeTimeout: Duration =
            ((ctx.isOnOfficialRelay || ctx.isOnBlockedRdRelay) && (ctx.supportsP2p || !permittedRelays.isEmpty))
            ? min(timeout, DataLaneConstants.officialRelayDirectTimeout)
            : timeout
          do {
            let (transport, address, ciphers) = try await RemoteChannel.openDirectDataPath(
              ctx, key: key, timeout: directProbeTimeout)
            return try await open(
              transport: transport, client: ctx.client, routeKind: address.isPrivateLAN ? .lanDirect : .direct,
              p2pFeature: ctx.hasLocalPeers, keepalive: keepalive, onEnded: onEnded, computerLive: computerLive
            ) { ciphers }
          } catch is CancellationError {
            throw CancellationError()
          } catch let error as HostRequestError
            where error.code == "unavailable" || error.code == "forbidden" || error.isOfficialRelayRestricted
          {
            throw error
          } catch {
            try Task.checkCancellation()
            failure.direct = error as? DataLaneFailure.Direct ?? .handshake
          }

        case .punchingP2p:
          guard ctx.isConnected && ctx.supportsP2p else { continue }
          failure.peer = .negotiation
          do {
            return try await dialP2p(
              via: remote, ctx: ctx, hostKey: hostKey, deviceKey: key,
              bypassBackoff: bypassP2pBackoff, onStage: onStage, computerLive: computerLive, keepalive: keepalive,
              onOpened: { failure.peer = .handshake },
              onLocalDiagnosis: { failure.peer = .hostICEFailed(local: $0) },
              onEnded: onEnded
            )
          } catch is CancellationError {
            throw CancellationError()
          } catch let error as HostRequestError {
            if error.code == "unavailable" || error.code == "forbidden" {
              throw error
            }
            p2pError = error
          } catch {
            p2pError = officialRelayRestrictedError(p2pReason: .iceFailed)
          }

        case .dialingRelay:
          guard !permittedRelays.isEmpty, let hostRelayId, let access = ctx.relay else { continue }
          onStage?(.dialingRelay)
          failure.relay = .failed
          do {
            let (transport, routeKind) = try await dialPermittedRelays(
              relays: permittedRelays,
              hostRelayId: hostRelayId,
              mode: ctx.rdRelayMode,
              access: access,
              policy: policy,
              timeout: timeout
            )
            guard routeKind.satisfies(policy) else {
              transport.close()
              throw officialRelayRestrictedError(p2pReason: p2pError?.p2pReason ?? .unsupported)
            }
            return try await performHandshake(
              transport: transport,
              hostKey: hostKey,
              deviceKey: key,
              client: ctx.client,
              routeKind: routeKind,
              p2pFeature: ctx.hasLocalPeers,
              computerLive: computerLive,
              keepalive: keepalive,
              onEnded: onEnded
            )
          } catch is CancellationError {
            throw CancellationError()
          } catch let error as HostRequestError
            where error.code == "unavailable" || error.code == "forbidden" || error.isOfficialRelayRestricted
          {
            throw error
          } catch {
            if !computerLive {
              Logger.remote.debug("Permitted relay Data Lane dial failed: \(String(describing: error))")
            }
          }
        }
      }

      if p2pError != nil || ctx.isOnBlockedRdRelay || hasCloudHostRelay || (computerLive && ctx.host.relay != nil) {
        var error = p2pError ?? officialRelayRestrictedError(p2pReason: ctx.isConnected ? .unsupported : .closed)
        error.dataLaneFailure = failure
        throw error
      }
      var offline = HostRequestError(code: "host_offline", message: "The host is unreachable.")
      if computerLive { offline.dataLaneFailure = failure }
      throw offline
    }

    // Legacy `.noOfficial` / `.noMain` / `.any` flow.
    let canTryOwnRelay = !permittedRelays.isEmpty && hostRelayId != nil && ctx.relay != nil

    if policy == .noOfficial, ctx.addresses.isEmpty, !canTryOwnRelay {
      return try await dialP2p(
        via: remote, ctx: ctx, hostKey: hostKey, deviceKey: key,
        bypassBackoff: bypassP2pBackoff, onStage: onStage, onEnded: onEnded
      )
    }

    if !ctx.addresses.isEmpty || canTryOwnRelay {
      onStage?(.dialingDirect)
      let directProbeTimeout: Duration =
        (policy == .noOfficial && !canTryOwnRelay && ctx.isOnOfficialRelay && ctx.supportsP2p)
        ? min(timeout, DataLaneConstants.officialRelayDirectTimeout)
        : timeout

      do {
        let (transport, routeKind) = try await dialNonOfficialTransport(
          addresses: ctx.addresses,
          connect: ctx.connect,
          ownRelays: canTryOwnRelay ? permittedRelays.filter { !$0.sendsToken } : [],
          hostRelayId: hostRelayId,
          relayOpen: ctx.relay?.open,
          timeout: directProbeTimeout
        )
        guard routeKind.satisfies(policy) else {
          transport.close()
          throw officialRelayRestrictedError(p2pReason: .unsupported)
        }
        return try await handshake(
          transport: transport,
          hostKey: hostKey,
          deviceKey: key,
          client: ctx.client,
          routeKind: routeKind,
          p2pFeature: ctx.hasLocalPeers,
          onEnded: onEnded
        )
      } catch is CancellationError {
        throw CancellationError()
      } catch let error as HostRequestError
        where error.code == "unavailable" || error.code == "forbidden" || error.isOfficialRelayRestricted
      {
        throw error
      } catch {
        Logger.remote.debug("Direct/own-relay Data Lane dial failed: \(String(describing: error))")
      }
    }

    if policy == .noOfficial {
      if ctx.supportsP2p || hasCloudHostRelay || ctx.isOnOfficialRelay {
        return try await dialP2p(
          via: remote, ctx: ctx, hostKey: hostKey, deviceKey: key,
          bypassBackoff: bypassP2pBackoff, onStage: onStage, onEnded: onEnded
        )
      }
      throw HostRequestError(code: "host_offline", message: "The host is unreachable.")
    }

    if !permittedRelays.isEmpty, let hostRelayId, let access = ctx.relay {
      onStage?(.dialingRelay)
      let (transport, routeKind) = try await dialPermittedRelays(
        relays: permittedRelays,
        hostRelayId: hostRelayId,
        mode: ctx.rdRelayMode,
        access: access,
        policy: policy,
        timeout: timeout
      )
      guard routeKind.satisfies(policy) else {
        transport.close()
        throw officialRelayRestrictedError(p2pReason: .unsupported)
      }
      return try await handshake(
        transport: transport,
        hostKey: hostKey,
        deviceKey: key,
        client: ctx.client,
        routeKind: routeKind,
        p2pFeature: ctx.hasLocalPeers,
        onEnded: onEnded
      )
    }

    throw HostRequestError(code: "host_offline", message: "The host is unreachable.")
  }

  /// Dials permitted Data Lane relays (self-hosted own relays and/or paid Official Pro relays) in
  /// effective chain order. Never sends an account token to any self-hosted relay and fail-closes
  /// if any endpoint violates `policy`.
  private static func dialPermittedRelays(
    relays: [RelayEndpoint],
    hostRelayId: String,
    mode: RelayRoutingMode,
    access: RemoteChannel.RelayAccess,
    policy: DataLaneRelayPolicy,
    timeout: Duration
  ) async throws -> (any Transport, DataLaneRouteKind) {
    let normalizedMain = Relay.origin(of: access.main) ?? access.main
    let needsToken = relays.contains(where: \.sendsToken)
    var token: String? = needsToken ? await access.token(nil) : nil
    let activeRelays = token == nil ? relays.filter { !$0.sendsToken } : relays
    guard !activeRelays.isEmpty else { throw TransportError.closed }

    var result = try await Relay.dial(
      relays: activeRelays,
      id: hostRelayId,
      token: token,
      timeout: timeout,
      stagger: access.stagger,
      mode: mode,
      open: access.open
    )
    if result.isOfficialAuthRefusal,
      let currentToken = token, let fresh = await access.token(currentToken), fresh != currentToken
    {
      token = fresh
      result = try await Relay.dial(
        relays: activeRelays,
        id: hostRelayId,
        token: fresh,
        timeout: timeout,
        stagger: access.stagger,
        mode: mode,
        open: access.open
      )
    }
    guard case .joined(let socket, let origin) = result else {
      throw TransportError.closed
    }
    let matched = activeRelays.first { $0.origin == origin }
    let routeKind: DataLaneRouteKind
    if let matched, !matched.sendsToken {
      routeKind = .ownRelay
    } else if let matched, matched.group == .official, origin != normalizedMain {
      routeKind = .officialRelay
    } else if origin == normalizedMain {
      routeKind = .mainRelay
    } else {
      routeKind = .communityRelay
    }
    guard routeKind.satisfies(policy) else {
      socket.close()
      throw officialRelayRestrictedError(p2pReason: .unsupported)
    }
    return (RelayTransport(socket), routeKind)
  }

  /// Builds the canonical fail-closed relay restriction error with optional NAT diagnostics.
  public static func officialRelayRestrictedError(
    p2pReason: P2pFailureReason? = nil,
    retryAfterMs: Int? = nil
  ) -> HostRequestError {
    HostRequestError(
      code: "restricted",
      message:
        YuyuBrand.PRO_RELAY
        ? "Remote Desktop is not available over the Community Sponsored Pool or main relay. Connect on the same network, via VPN, peer-to-peer, Official Relay (Pro), or a self-hosted relay."
        : ShownLanguage.localized(
          "Remote Desktop requires a direct connection, VPN, peer-to-peer connection or a self-hosted relay.",
          table: "Yuyu"),
      key: "remoteDesktop.officialRelayRestricted",
      officialRelayRestricted: true,
      p2pReason: p2pReason,
      retryAfterMs: retryAfterMs
    )
  }

  private static func dialP2p(
    via remote: RemoteChannel,
    ctx: RemoteChannel.DataLaneContext,
    hostKey: Data,
    deviceKey: NoiseKeyPair,
    bypassBackoff: Bool,
    onStage: (@Sendable (DialStage) -> Void)?,
    computerLive: Bool = false,
    keepalive: Keepalive = .standard,
    onOpened: () -> Void = {},
    onLocalDiagnosis: (P2pFailureReason) -> Void = { _ in },
    onEnded: (@Sendable () -> Void)?
  ) async throws -> ClientDataLane {
    guard ctx.isConnected else {
      throw officialRelayRestrictedError(p2pReason: .closed)
    }
    guard ctx.supportsP2p else {
      throw officialRelayRestrictedError(p2pReason: .unsupported)
    }
    onStage?(.punchingP2p)

    let transport: DataChannelTransport
    do {
      transport = try await remote.openP2pDataTransport(bypassBackoff: bypassBackoff)
    } catch is CancellationError {
      throw CancellationError()
    } catch let error as P2pPunchError {
      if let local = error.localDiagnosis { onLocalDiagnosis(local) }
      throw officialRelayRestrictedError(p2pReason: error.reason, retryAfterMs: error.retryAfterMs)
    } catch {
      throw officialRelayRestrictedError(p2pReason: .iceFailed)
    }

    onOpened()
    do {
      return try await performHandshake(
        transport: transport,
        hostKey: hostKey,
        deviceKey: deviceKey,
        client: ctx.client,
        routeKind: .p2p,
        p2pFeature: ctx.hasLocalPeers,
        computerLive: computerLive,
        keepalive: keepalive,
        onEnded: onEnded
      )
    } catch is CancellationError {
      transport.close()
      throw CancellationError()
    } catch let error as HostRequestError {
      transport.close()
      if error.code == "unavailable" || error.code == "forbidden" || error.isOfficialRelayRestricted {
        throw error
      }
    } catch {
      transport.close()
      try Task.checkCancellation()
    }
    throw officialRelayRestrictedError(p2pReason: .closed)
  }

  private final class DirectFailureCounter: Sendable {
    private let count: Mutex<Int>

    init(_ initial: Int) {
      self.count = Mutex(initial)
    }

    func failOne() -> Bool {
      count.withLock { remaining in
        remaining -= 1
        return remaining == 0
      }
    }
  }

  /// Races direct LAN/VPN TCP addresses and (after a short direct head-start) owner-hosted
  /// self-hosted relays (`sendsToken: false`). Never touches any cloud relay.
  private static func dialNonOfficialTransport(
    addresses: [DirectAddress],
    connect: @escaping RemoteChannel.Connect,
    ownRelay: RelayEndpoint? = nil,
    ownRelays: [RelayEndpoint] = [],
    hostRelayId: String?,
    relayOpen: (@Sendable (URL, _ pin: String?) throws -> any RelaySocket)?,
    timeout: Duration
  ) async throws -> (any Transport, DataLaneRouteKind) {
    struct DialOutcome: Sendable {
      let transport: any Transport
      let routeKind: DataLaneRouteKind
    }
    enum Event: Sendable {
      case connected(DialOutcome)
      case directFailed
      case ownRelayFailed
      case timedOut
    }

    let safeOwns = (ownRelays.isEmpty ? ownRelay.map { [$0] } ?? [] : ownRelays).filter { !$0.sendsToken }
    let directCount = addresses.count
    let hasOwnRelay = !safeOwns.isEmpty && hostRelayId != nil && relayOpen != nil
    let headStart: Duration = (directCount > 0 && hasOwnRelay) ? DataLaneConstants.directHeadStart : .zero
    let (directFailedStream, directFailedContinuation) = AsyncStream.makeStream(of: Void.self)
    let remainingDirect = DirectFailureCounter(directCount)

    return try await withThrowingTaskGroup(of: Event.self) { group in
      group.addTask {
        try? await Task.sleep(for: timeout)
        return .timedOut
      }

      for address in addresses {
        group.addTask {
          do {
            let transport = try await connect(address)
            let kind: DataLaneRouteKind = address.isPrivateLAN ? .lanDirect : .direct
            return .connected(DialOutcome(transport: transport, routeKind: kind))
          } catch {
            if remainingDirect.failOne() {
              directFailedContinuation.yield(())
              directFailedContinuation.finish()
            }
            return .directFailed
          }
        }
      }

      if hasOwnRelay, let hostRelayId, let relayOpen {
        group.addTask {
          if headStart > .zero {
            await Self.waitHeadStart(headStart, until: directFailedStream)
          }
          guard !Task.isCancelled else { return .ownRelayFailed }
          let result = try? await Relay.dial(
            relays: safeOwns,
            id: hostRelayId,
            token: nil,
            timeout: timeout,
            open: relayOpen
          )
          if case .joined(let socket, _) = result {
            return .connected(DialOutcome(transport: RelayTransport(socket), routeKind: .ownRelay))
          }
          return .ownRelayFailed
        }
      }

      defer {
        directFailedContinuation.finish()
        group.cancelAll()
      }

      var pendingAttempts = directCount + (hasOwnRelay ? 1 : 0)
      while let event = try await group.next() {
        switch event {
        case .connected(let winner):
          group.cancelAll()
          while let late = try? await group.next() {
            if case .connected(let extra) = late { extra.transport.close() }
          }
          return (winner.transport, winner.routeKind)
        case .directFailed, .ownRelayFailed:
          pendingAttempts -= 1
          if pendingAttempts <= 0 {
            throw TransportError.closed
          }
        case .timedOut:
          throw TransportError.closed
        }
      }
      throw TransportError.closed
    }
  }

  private static func waitHeadStart(_ duration: Duration, until earlySignal: AsyncStream<Void>) async {
    await withTaskGroup(of: Void.self) { group in
      group.addTask {
        try? await Task.sleep(for: duration)
      }
      group.addTask {
        for await _ in earlySignal { break }
      }
      _ = await group.next()
      group.cancelAll()
    }
  }

  // MARK: - Read loop, Keepalive & Idle Cleanup

  private func readLoop(initialChannel: NoiseChannel) async {
    var channel = initialChannel
    while !isClosed {
      let frame: Data
      do {
        frame = try await transport.receive()
      } catch {
        break
      }
      state.withLock {
        $0.heardAt = .now
        $0.pingedAt = nil
      }
      let message: NoiseChannel.Message?
      do {
        message = try channel.open(frame)
      } catch {
        break
      }
      switch message {
      case .bytes(let stream, let data)?:
        mux.handleBytes(stream: stream, data: data)
      case .json(let value)?:
        handleInboundJson(value)
      case nil:
        continue
      }
    }
    end()
  }

  private func handleInboundJson(_ value: JSONValue) {
    guard let type = value["type"]?.stringValue else { return }
    switch type {
    case "ping":
      try? muxTransport.sendRawJson(["type": "pong"])
    case "pong":
      break
    case "closing":
      let reason = value["reason"]?.stringValue.flatMap(ClosingReason.init(rawValue:))
      state.withLock { $0.closingReason = reason }
      end()
    default:
      mux.handleJson(value)
    }
  }

  private func startKeepalive() {
    let task = Task { [weak self, quietInterval, answerTimeout, tick = min(.seconds(1), quietInterval)] in
      while !Task.isCancelled {
        try? await Task.sleep(for: tick)
        guard let self, !self.isClosed else { return }
        let now = ContinuousClock.now
        enum Action {
          case none
          case sendPing
          case timedOut
        }
        let action = self.state.withLock { state -> Action in
          if let pinged = state.pingedAt, state.heardAt < pinged {
            return now - pinged >= answerTimeout ? .timedOut : .none
          }
          if now - state.heardAt >= quietInterval {
            state.pingedAt = now
            return .sendPing
          }
          return .none
        }
        switch action {
        case .none:
          break
        case .sendPing:
          if (try? self.muxTransport.sendRawJson(["type": "ping"])) == nil {
            self.end()
            return
          }
        case .timedOut:
          self.end()
          return
        }
      }
    }
    state.withLock { $0.keepaliveTask = task }
  }

  private func handleActiveCountChange(_ count: Int) {
    guard !isClosed else { return }
    if count > 0 {
      cancelIdleTimer()
    } else {
      armIdleTimerIfNeeded()
    }
  }

  private func armIdleTimerIfNeeded() {
    let timer = Task { [weak self, idleTimeout] in
      guard (try? await Task.sleep(for: idleTimeout)) != nil, let self else { return }
      if !self.isClosed, self.mux.activeCount == 0 {
        self.end()
      }
    }
    let replaced = state.withLock { state -> Task<Void, Never>? in
      guard !state.closed, state.idleTimer == nil, mux.activeCount == 0 else { return timer }
      state.idleTimer = timer
      return nil
    }
    replaced?.cancel()
  }

  private func cancelIdleTimer() {
    let timer = state.withLock { state -> Task<Void, Never>? in
      let t = state.idleTimer
      state.idleTimer = nil
      return t
    }
    timer?.cancel()
  }

  private func end() {
    let teardown = state.withLock {
      state -> (
        reason: ClosingReason?, idle: Task<Void, Never>?, keepalive: Task<Void, Never>?, read: Task<Void, Never>?
      )? in
      guard !state.closed else { return nil }
      state.closed = true
      let info = (state.closingReason, state.idleTimer, state.keepaliveTask, state.readTask)
      state.idleTimer = nil
      state.keepaliveTask = nil
      state.readTask = nil
      return info
    }
    guard let teardown else { return }
    teardown.idle?.cancel()
    teardown.keepalive?.cancel()
    teardown.read?.cancel()
    muxTransport.markClosed()
    let code = (teardown.reason == .removed || teardown.reason == .otherAccount) ? "forbidden" : "unavailable"
    let msg = teardown.reason.map { "Data lane closed by host (\($0.rawValue))" } ?? "Data lane closed"
    mux.close(HostRequestError(code: code, message: msg))
    transport.close()
    onEnded?()
  }
}
