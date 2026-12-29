import Foundation
import os

/// This device's side of the relay regions, as the hosts' `region-source.ts` and the desktop's
/// remote host keep them: the main relay's signed list for here, read again every 10 minutes with
/// its ETag and at once when a region fails; this device's round trip to each region, timed in the
/// foreground on a new list and every 4 hours; each host's regions with the host's leg, ranked by
/// the whole path; the relay token the relays take in place of the access token; and the day's
/// numbers, reported to the main relay once the day is over.
///
/// A region at an IP address is used only with a relay token, which is all such a region ever
/// gets. Without one, the access token goes to the main relay alone once it takes relay tokens.
public actor RelayRegionService {
  /// One request: its data and status, or a throw when nothing answered.
  public typealias Fetch = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)
  /// Endpoint-aware request supporting SPKI-pinned bare-IP regional nodes.
  public typealias PinnedFetch = @Sendable (RelayEndpoint, URLRequest) async throws -> (Data, HTTPURLResponse)
  /// This device's round trip to a region in milliseconds: the second `GET /v1/ping` on a warm
  /// connection, through the region's pin when it has one; nil when either failed.
  public typealias Ping = @Sendable (RelayEndpoint) async -> Int?

  public struct Timing: Sendable {
    /// How often the list and what the main relay offers are read again.
    public var check: TimeInterval = 10 * 60
    /// How soon after the last read a failed region may have the list read again.
    public var retryGap: TimeInterval = 30
    /// How long after the last time a region is timed again.
    public var measureEvery: TimeInterval = 4 * 60 * 60
    /// 测速失败后的最短重试间隔，避免一次短暂抖动让节点被冷落数小时。
    public var retryMeasure: TimeInterval = 5 * 60
    var waitGap: @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
    /// How long a region that said it drains is tried last.
    public var drained: TimeInterval = 2 * 60
    /// A relay token is renewed once less than this is left of it.
    public var renew: TimeInterval = 10 * 60
    /// The first look for a report after the service starts.
    public var firstReport: TimeInterval = 60

    public init() {}
  }

  /// What the screens show: the regions of this device's list, own relays, and its round trip to each.
  public struct Snapshot: Hashable, Sendable {
    /// The active regions of this device's list, in its order.
    public var regions: [ListedRegion] = []
    /// This device's round trip to each region timed, by origin, in milliseconds.
    public var roundTrips: [String: Int] = [:]
    /// This device's round trip to each owner-hosted relay timed, by origin, in milliseconds.
    public var ownRoundTrips: [String: Int] = [:]
    /// The name of every region this device knows of, by origin, from the lists.
    public var names: [String: String] = [:]
    /// Localized region display names keyed by origin for immediate language switching.
    public var localizedNames: [String: [String: String]] = [:]
    /// Known official region origins keyed by region id, including regions forwarded by hosts.
    public var originsById: [String: String] = [:]
    /// Known official region ids keyed by origin, including regions forwarded by hosts.
    public var idsByOrigin: [String: String] = [:]
    /// All known verified official relay origins, always including `main`.
    public var officialOrigins: Set<String> = []
    /// Effective cloud relay pool tier (`official`, `community`, or `main`) keyed by origin.
    public var groupsByOrigin: [String: RelayPoolTier] = [:]
    /// Cloud relay groups authorized in the active `kr1.` relay token (nil if no token / omitted).
    public var relayTokenGroups: [RelayGroup]?
    /// Friendly display names of known self-hosted relays keyed by normalized origin.
    public var ownNames: [String: String] = [:]
    /// The origins of the nodes other people share.
    public var sponsorOrigins: Set<String> = []
    /// Desktop routes in preference order from this sign-in's live main-relay view.
    public var rdNodes: [RDNode] = []
    public var rdNode: RDNode? { rdNodes.first }
    /// The serial of this device's list, nil before it has one.
    public var serial: Int?
    /// Current user-selected relay node preference.
    public var preference: RelayPreference = .automatic

    public init() {}
  }

  /// Resolved host routing policy combining host-declared policy and per-host client override.
  public struct EffectiveRelayPolicy: Hashable, Sendable {
    public var mode: RelayRoutingMode
    public var order: [String]
    public var hasHostPolicy: Bool

    public init(mode: RelayRoutingMode, order: [String], hasHostPolicy: Bool) {
      self.mode = mode
      self.order = order
      self.hasHostPolicy = hasHostPolicy
    }
  }

  /// Ordered relay candidates and effective dialing strategy for a host dial round.
  public struct RelayDialPlan: Hashable, Sendable {
    public var endpoints: [RelayEndpoint]
    public var mode: RelayRoutingMode
    public var effectivePolicy: EffectiveRelayPolicy

    public init(endpoints: [RelayEndpoint], mode: RelayRoutingMode, effectivePolicy: EffectiveRelayPolicy) {
      self.endpoints = endpoints
      self.mode = mode
      self.effectivePolicy = effectivePolicy
    }
  }

  /// Live multi-relay state pushed by a host over `relay.own`.
  private struct LiveHostRelayState: Equatable {
    var entries: [RelayOwnEntry] = []
    var groups: [RelayGroup]?
    var policy: RelayPolicy?
  }

  /// A verified official region remembered alongside the serial of the signed list it came from.
  private struct KnownRegion: Hashable {
    var region: ListedRegion
    var serial: Int
  }

  /// A host-forwarded signed region list that passed Ed25519 verification.
  private struct VerifiedForwarded {
    var signed: SignedRegionList
    var list: RegionList
  }

  /// Maximum number of verified forwarded region envelopes kept in memory and persisted to disk.
  private static let maxForwardedLists = 8
  private static let failureWindowSeconds: TimeInterval = 10 * 60
  private static let recentDropCooldownSeconds: TimeInterval = 90
  private static let repeatedFailureCooldownSeconds: TimeInterval = 15 * 60

  /// What is kept between launches.
  private struct Saved: Codable {
    var version = 1
    var signed: SignedRegionList?
    var forwarded: [SignedRegionList]?
    var etag: String?
    /// The newest serial seen, of any list.
    var serial = -1
    var stats = RelayStats()
    /// The sponsors' list and the newest serial seen of one, apart from the official list's.
    var sponsors: SignedRegionList?
    var sponsorSerial = -1

    enum CodingKeys: String, CodingKey {
      case version, signed, forwarded, etag, serial, stats, sponsors, sponsorSerial
    }

    init() {}

    init(from decoder: any Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      version = try container.decodeIfPresent(Int.self, forKey: .version) ?? 1
      signed = try container.decodeIfPresent(SignedRegionList.self, forKey: .signed)
      forwarded = try container.decodeIfPresent([SignedRegionList].self, forKey: .forwarded)
      etag = try container.decodeIfPresent(String.self, forKey: .etag)
      serial = try container.decodeIfPresent(Int.self, forKey: .serial) ?? -1
      stats = try container.decodeIfPresent(RelayStats.self, forKey: .stats) ?? RelayStats()
      sponsors = try container.decodeIfPresent(SignedRegionList.self, forKey: .sponsors)
      sponsorSerial = try container.decodeIfPresent(Int.self, forKey: .sponsorSerial) ?? -1
    }
  }

  public let main: String
  private let proRelay: Bool
  private let keys: [String: String]
  private let accessToken: @Sendable (_ refused: String?) async -> String?
  private let exchange: @Sendable () async throws -> RelayToken
  private let fetch: Fetch
  private let customFetch: Bool
  private let pinnedFetch: PinnedFetch?
  private let ping: Ping
  private let waitPing: Ping
  private let reachable: @Sendable (RelayEndpoint) -> Bool
  private let file: URL?
  private let timing: Timing
  private let now: @Sendable () -> Date

  private var saved = Saved()
  private var list: RegionList?
  /// The nodes other people share, nil before a list of them verified.
  private var sponsorList: RegionList?
  private var officialOnly: Bool
  private var nodeTokensAskedAt: Date?
  private let rdAccount: YuyuAccount?
  nonisolated var relayOwner: PairingAccount? { rdAccount?.pairingAccount }
  private var etagOwner: PairingAccount?
  private var rdView: RDView?
  private var rdBinding = UUID()
  private var rdRetries: [String: Date] = [:]
  private var rdRefresh: Task<Bool, Never>?
  /// The main relay's features, nil until read.
  private var features: Set<String>?
  private var featuresAt: Date?
  private var readingFeatures: Task<Void, Never>?
  private let localGrants = RelayCredentials()
  private var grants: RelayCredentials { relayOwner?.grants ?? localGrants }

  // A failed legacy renewal retires this revision for dialing without deleting the saved item.
  private var lapsedLegacy: (revision: UUID, fingerprint: Data?)?
  // A legacy server may issue a credential that already looks expired on a fast phone.
  // As before, offer that answer to the main relay for the requesting dial only.
  private var legacyOffer: (revision: UUID, token: String)?
  private var relay: RelayToken? {
    guard active, features?.contains(Relay.relayTokensFeature) != false else { return nil }
    let owner = relayOwner
    guard isOfThisSignIn(owner) else { return nil }
    let cache = owner?.grants ?? localGrants
    guard lapsedLegacy?.revision != cache.revision else { return nil }
    guard let held = cache.current(main: main, now: now()), !held.token.isEmpty || held.hasValidity else {
      return nil
    }
    return held
  }

  private var mainGrant: RelayToken? {
    guard let relay, !relay.token.isEmpty else { return nil }
    return relay
  }
  private(set) var exchanging: Task<RelayToken?, Never>?
  private var exchangeOwner: PairingAccount?
  private var tokenEpoch: UInt64 = 0
  private var reading: Task<Void, Never>?
  private var lastRead: Date?
  private var times: [String: (rtt: Int?, at: Date)] = [:]
  private static let waitsGapMs: Duration = .milliseconds(200)
  private var waits: [String: (usual: Double, extra: Double)] = [:]
  private var waitsDue: [String: Date] = [:]
  private var waitQueue: [ListedRegion] = []
  private var waitWorkers = 0
  private var waitGeneration = 0
  private var waitsChanged = false
  var timingWaits: Bool { waitWorkers > 0 }
  private var measuring: Set<String> = []
  /// Known owner-hosted relay endpoints registered from paired hosts or pushes, keyed by origin.
  private var ownRelays: [String: OwnRelayEndpoint] = [:]
  /// Measured device RTT to owner-hosted relays, kept separate from official daily stats.
  private var ownTimes: [String: (rtt: Int?, at: Date)] = [:]
  private var measuringOwn: Set<String> = []
  /// Each host's regions with its leg, by the host's id.
  private var hosts: [String: [HostLegRegion]] = [:]
  /// Each host's sponsor nodes with its leg, by the host's id.
  private var sponsorHosts: [String: [HostLegRegion]] = [:]
  /// Each host's live own relays, cloud groups, and routing policy reported over `relay.own`.
  private var hostOwn: [String: LiveHostRelayState] = [:]
  private var drainedUntil: [String: Date] = [:]
  /// Per-origin recent connection failure timestamps retained up to 15 minutes.
  private var regionFailures: [String: [Date]] = [:]
  /// Per-origin 15-minute repeated-failure cooldown deadlines (>= 2 failures within 10 minutes).
  private var regionRepeatedCooldownUntil: [String: Date] = [:]
  /// Monotonic sequence number of the latest failure per origin, for round-robin rotation while
  /// every candidate region is in cooldown (independent of wall-clock resolution or frozen clocks).
  private var lastFailureSequence: [String: Int] = [:]
  private var failureSequenceCounter = 0
  /// Kept apart from the signed lists and the anonymous report.
  private(set) var history: RelayHistory
  private let historyFile: URL?
  private var retryTimer: Task<Void, Never>?
  private var retryAt: Int64?
  private var retryOnReturn = false
  /// Every verified region by its origin alongside the newest serial it came from.
  private var known: [String: KnownRegion] = [:]
  /// Bounded list of verified host-forwarded signed lists ordered newest serial first.
  private var verifiedForwarded: [VerifiedForwarded] = []
  private var preference: RelayPreference = .automatic
  private var active = false
  private var foreground = false
  private var ticker: Task<Void, Never>?
  private var watchers: [UUID: AsyncStream<Void>.Continuation] = [:]

  /// - Parameters:
  ///   - keys: the keys a list may be signed with, `RelayRegions.keys(main:extra:)`.
  ///   - accessToken: the account's access token, refreshed when `refused`; nil while signed out.
  ///   - exchange: a relay token for the account; throws when none can be had now.
  ///   - file: where the list and the day's numbers are kept; nil keeps them in memory.
  ///   - reachable: whether the server in use lets this device contact a relay; one it does not is never timed.
  ///   - preference: initial user relay selection.
  public init(
    main: String, keys: [String: String] = RelayRegions.keys, file: URL?,
    accessToken: @escaping @Sendable (_ refused: String?) async -> String?,
    exchange: @escaping @Sendable () async throws -> RelayToken, fetch: Fetch? = nil,
    pinnedFetch: PinnedFetch? = nil, ping: Ping? = nil,
    reachable: @escaping @Sendable (RelayEndpoint) -> Bool = { _ in true },
    timing: Timing = Timing(), now: @escaping @Sendable () -> Date = Date.init,
    preference: RelayPreference = .automatic, officialOnly: Bool = false, proRelay: Bool = YuyuBrand.PRO_RELAY,
    rdAccount: YuyuAccount? = nil, active: Bool = false
  ) {
    self.active = active
    self.rdAccount = rdAccount
    self.officialOnly = officialOnly
    self.proRelay = proRelay
    self.main = main
    self.keys = keys
    self.file = file
    let historyFile = file?.appendingPathExtension("rests")
    self.historyFile = historyFile
    history = RelayHistory.restored(
      historyFile.flatMap { try? Data(contentsOf: $0) }, at: RelayHistory.milliseconds(now()))
    self.accessToken = accessToken
    self.exchange = exchange
    self.customFetch = fetch != nil
    self.fetch = fetch ?? Self.urlSession
    self.pinnedFetch = pinnedFetch
    let time = ping ?? Self.timePing
    self.reachable = reachable
    self.ping = { reachable($0) ? await time($0) : nil }
    let once = ping ?? Self.singlePing
    self.waitPing = { reachable($0) ? await once($0) : nil }
    self.timing = timing
    self.now = now
    self.preference = preference
    if let file, let data = try? Data(contentsOf: file) {
      do {
        let kept = try JSONDecoder().decode(Saved.self, from: data)
        saved = kept
        // A persisted ETag has no proof of the current login.
        if rdAccount != nil { saved.etag = nil }
        var maxSerial = kept.serial
        var loadedSignedList: RegionList?
        if let signed = kept.signed, let verified = RelayRegions.verify(signed, main: main, keys: keys) {
          self.list = verified
          loadedSignedList = verified
          maxSerial = max(maxSerial, verified.serial)
          // Keep the verified local list as a fallback even when a forwarded list advanced
          // `kept.serial`; clear the ETag so the next refresh fetches a newer local list promptly.
          if verified.serial < kept.serial {
            saved.etag = nil
          }
        } else {
          saved.signed = nil
          saved.etag = nil
        }

        var loadedForwarded: [VerifiedForwarded] = []
        for envelope in kept.forwarded ?? [] {
          guard let verified = RelayRegions.verify(envelope, main: main, keys: keys) else { continue }
          maxSerial = max(maxSerial, verified.serial)
          loadedForwarded.removeAll { $0.signed == envelope }
          loadedForwarded.append(VerifiedForwarded(signed: envelope, list: verified))
        }
        loadedForwarded.sort { $0.list.serial > $1.list.serial }
        if loadedForwarded.count > Self.maxForwardedLists {
          loadedForwarded = Array(loadedForwarded.prefix(Self.maxForwardedLists))
        }
        verifiedForwarded = loadedForwarded
        saved.forwarded = loadedForwarded.isEmpty ? nil : loadedForwarded.map(\.signed)
        saved.serial = maxSerial

        // Merge verified lists in ascending serial order; within the same serial, newer forwarded
        // envelopes overwrite older ones and the device's own list overrides forwarded lists.
        var ordered: [(list: RegionList, priority: Int, order: Int)] = []
        for (idx, item) in loadedForwarded.reversed().enumerated() {
          ordered.append((item.list, 0, idx))
        }
        if let loadedSignedList {
          ordered.append((loadedSignedList, 1, loadedForwarded.count))
        }
        ordered.sort { lhs, rhs in
          if lhs.list.serial != rhs.list.serial { return lhs.list.serial < rhs.list.serial }
          if lhs.priority != rhs.priority { return lhs.priority < rhs.priority }
          return lhs.order < rhs.order
        }
        for entry in ordered {
          for region in entry.list.regions {
            if let existing = known[region.origin], existing.serial > entry.list.serial {
              continue
            }
            known[region.origin] = KnownRegion(region: region, serial: entry.list.serial)
          }
        }
        if YuyuBrand.SPONSOR_NODES, let signed = kept.sponsors,
          let verified = RelayRegions.verify(signed, main: main, keys: keys, sponsors: true),
          verified.serial >= kept.sponsorSerial
        {
          sponsorList = verified
          sponsorList?.clearPoolPreference()
          for region in verified.regions where known[region.origin] == nil {
            known[region.origin] = KnownRegion(region: region, serial: verified.serial)
          }
        } else {
          saved.sponsors = nil
        }
      } catch {
        Logger.remote.error("The relay regions file is invalid: \(error.localizedDescription)")
      }
    }
  }

  /// Every change of the list, the round trips, a host's regions or the relay token, for the
  /// channels to tell their hosts and the screens to show.
  public nonisolated func changes() -> AsyncStream<Void> {
    let (stream, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let id = UUID()
    Task { await self.watch(id, continuation) }
    continuation.onTermination = { _ in Task { await self.unwatch(id) } }
    return stream
  }

  private func watch(_ id: UUID, _ continuation: AsyncStream<Void>.Continuation) { watchers[id] = continuation }
  private func unwatch(_ id: UUID) { watchers[id] = nil }

  private func changed() {
    scheduleRetries()
    for watcher in watchers.values { watcher.yield() }
  }

  // MARK: Running

  /// Whether this service may use the relay. The sign-in owns any grants shared with other services.
  public func setActive(_ active: Bool) {
    guard self.active != active else { return }
    self.active = active
    if !active {
      clearWaits()
      resetRD()
      rdRetries.removeAll()
      saved.etag = nil
      etagOwner = nil
      // A notification can stop while the foreground still owns the sign-in.
      localGrants.clear()
      cancelExchange()
      sponsorList?.clearPoolPreference()
    }
    reschedule()
    changed()
  }

  /// Invalidate pending token reads as well as exchanges, even if the relay stays enabled.
  public func clearRelayToken() {
    let had = relay != nil
    grants.clear()
    cancelExchange()
    if had { changed() }
  }

  private func cancelExchange(keepNodeLimit: Bool = false) {
    tokenEpoch &+= 1
    legacyOffer = nil
    if !keepNodeLimit { nodeTokensAskedAt = nil }
    exchanging?.cancel()
    exchanging = nil
    exchangeOwner = nil
  }

  /// In the background nothing is read or timed; back in front, what is due is.
  public func setForeground(_ foreground: Bool) {
    guard self.foreground != foreground else { return }
    self.foreground = foreground
    if !foreground {
      waitGeneration += 1
      waitQueue.removeAll()
      for (origin, due) in waitsDue where due == .distantFuture {
        waitsDue[origin] = now().addingTimeInterval(timing.retryMeasure)
      }
    }
    reschedule()
    scheduleRetries()
    if foreground && !ownRelays.isEmpty {
      let own = Array(ownRelays.values)
      Task { await self.measureOwn(own) }
    }
  }

  /// Updates the user's preferred relay selection across official regions and own relays.
  public func setPreference(_ preference: RelayPreference) {
    guard self.preference != preference else { return }
    self.preference = preference
    changed()
  }

  /// Whether only the project's own nodes may be used; sponsor nodes in use are left at once.
  public func setOfficialOnly(_ officialOnly: Bool) {
    guard self.officialOnly != officialOnly else { return }
    self.officialOnly = officialOnly
    resetRD()
    saved.etag = nil
    changed()
    if !officialOnly {
      Task {
        if active, foreground, rdAccount != nil { await read() }
        await measure(usableSponsors)
      }
    }
  }

  /// Whether sponsor nodes are used now.
  private var sponsorsOn: Bool { YuyuBrand.SPONSOR_NODES && !officialOnly }

  private var usableSponsors: [ListedRegion] {
    sponsorsOn ? (sponsorList?.regions ?? []).filter { $0.state == .active } : []
  }

  /// Whether `origin` is a sponsor node this device may not use now.
  public func isBarred(_ origin: String) -> Bool {
    !sponsorsOn && verifiedRegion(origin: origin)?.isSponsor == true
  }

  /// A reconnect can still use a draining region as a last resort. A move must not.
  func excludes(_ origin: String, comparing: Bool) -> Bool {
    isBarred(origin) || (comparing && isDrained(origin))
  }

  func availableForComparison(_ endpoints: [RelayEndpoint]) -> [RelayEndpoint] {
    endpoints.filter { !$0.sendsToken || !excludes($0.origin, comparing: true) }
  }

  /// Returns the current user relay preference.
  public func currentPreference() -> RelayPreference { preference }

  /// Registers owner-hosted relays declared by paired hosts and probes any due endpoints.
  public func registerOwnRelays(_ endpoints: [OwnRelayEndpoint]) async {
    var next: [String: OwnRelayEndpoint] = [:]
    for endpoint in endpoints {
      let origin = Relay.origin(of: endpoint.url) ?? endpoint.url
      guard !isOfficialOrigin(origin) else { continue }
      let prev = next[origin]
      next[origin] = OwnRelayEndpoint(
        url: origin,
        pin: endpoint.pin ?? prev?.pin,
        id: endpoint.id ?? prev?.id,
        name: endpoint.name ?? prev?.name)
    }
    for (_, state) in hostOwn {
      for entry in state.entries {
        guard !isOfficialOrigin(entry.url) else { continue }
        let prev = next[entry.url]
        next[entry.url] = OwnRelayEndpoint(
          url: entry.url,
          pin: prev?.pin ?? entry.pin,
          id: prev?.id ?? entry.id,
          name: prev?.name ?? entry.name)
      }
    }
    let before = ownRelays
    ownRelays = next
    let validOrigins = Set(next.keys)
    let beforeTimes = ownTimes.count
    ownTimes = ownTimes.filter { validOrigins.contains($0.key) }
    if before != next || ownTimes.count != beforeTimes { changed() }
    await measureOwn(Array(next.values))
  }

  /// Clears cached region and owner-hosted relay state for a host removed from this device.
  public func removeHost(_ hostId: String) {
    sponsorHosts.removeValue(forKey: hostId)
    let removedRegions = hosts.removeValue(forKey: hostId) != nil
    let removedOwn = hostOwn.removeValue(forKey: hostId) != nil
    if removedRegions || removedOwn { changed() }
  }

  /// Forces an immediate round-trip measurement of all official regions (when active) and known
  /// owner-hosted relays in the foreground.
  public func measureAll() async {
    guard foreground else { return }
    if active {
      retryBackgroundRenewal()
      await readFeatures()
      if features?.contains(Relay.regionsFeature) == true
        || (features == nil && (list != nil || !verifiedForwarded.isEmpty))
      {
        await read()
      }
      await measure(ownRegions + usableSponsors, all: true)
    }
    let own = Array(ownRelays.values)
    if !own.isEmpty {
      await measureOwn(own, all: true)
    }
  }

  private func reschedule() {
    ticker?.cancel()
    ticker = nil
    guard active && foreground else { return }
    let (check, first) = (timing.check, timing.firstReport)
    ticker = Task { [weak self] in
      await self?.tick(reporting: false)
      guard (try? await Task.sleep(for: .seconds(first))) != nil else { return }
      await self?.report()
      while (try? await Task.sleep(for: .seconds(check))) != nil {
        await self?.tick(reporting: true)
      }
    }
  }

  /// What is due: the main relay's features, the list, the regions to time and the report.
  private func tick(reporting: Bool) async {
    await readFeatures()
    // Held while in front, so hosts reached directly hear of this device's regions too.
    _ = await relayTokenNow()
    if features?.contains(Relay.regionsFeature) == true
      || (features == nil && (list != nil || !verifiedForwarded.isEmpty))
    {
      await read()
    }
    await measure(ownRegions + usableSponsors)
    if reporting { await report() }
  }

  // MARK: Remote Desktop

  /// A signed main response can advertise a route before a dedicated exchange. Only
  /// the latter supplies credentials, and only for this uninterrupted sign-in.
  private struct RDView {
    let owner: PairingAccount
    var serial: Int
    var candidates: [RDCandidate]
    var grants: [String: RDGrant]?

    mutating func narrow(to catalog: RegionList) {
      serial = catalog.serial
      candidates.removeAll { old in !catalog.rdCandidates.contains(where: old.matches) }
      let ids = Set(candidates.map { $0.node.id })
      grants = grants?.filter { ids.contains($0.key) }
    }
  }

  private var currentRD: RDView? {
    guard active, sponsorsOn, let view = rdView, view.owner.isCurrent,
      view.serial >= saved.sponsorSerial
    else { return nil }
    return view
  }

  private var rankedRD: [RDCandidate] {
    guard let view = currentRD else { return [] }
    let at = now()
    let eligible = view.candidates.filter { candidate in
      guard let grants = view.grants else { return true }
      return grants[candidate.node.id].map { $0.expiresAt > at } ?? false
    }
    return RDCandidate.ranked(eligible) { times[$0]?.rtt }
  }

  func rdAllowed(hostId: String, hostRelay: HostRelay) -> Bool {
    guard active, sponsorsOn, let owner = rdAccount?.pairingAccount, owner.id != nil, owner.isCurrent else {
      return false
    }
    if let groups = hostOwn[hostId]?.groups ?? hostRelay.groups { return groups.contains(.community) }
    return !hostRelay.isOwn(main: main, officialOrigins: officialOrigins())
  }

  /// A route may outlive a token rotation, but never a withdrawal followed by a re-add.
  func rdValid(_ grant: RDGrant) -> Bool {
    guard let current = currentRD?.grants?[grant.node.id] else { return false }
    let at = now()
    return grant.expiresAt > at && current.expiresAt > at && grant.sameRoute(as: current)
  }

  private func endRD(_ binding: UUID) {
    guard binding == rdBinding else { return }
    rdRetries.removeAll()
    resetRD()
  }

  private func resetRD() {
    rdView?.owner.removeObserver(rdBinding)
    rdBinding = UUID()
    rdRefresh?.cancel()
    rdRefresh = nil
    if rdView != nil {
      rdView = nil
      changed()
    }
  }

  private func updateRD(
    _ sponsors: RegionList?, official: RegionList, owner: PairingAccount, tokens: RelayToken? = nil
  ) {
    guard active, sponsorsOn, owner.isCurrent, owner.id != nil else { return }
    // Check the two signatures from this response before retaining any existing grants.
    var catalog = sponsors
    catalog?.rdCandidates.removeAll { $0.conflicts(with: official) }
    guard let catalog, !catalog.rdCandidates.isEmpty else {
      resetRD()
      return
    }
    if let view = rdView, view.owner !== owner { endRD(rdBinding) }
    if rdView == nil {
      let binding = rdBinding
      guard owner.observeEnd(binding, { [weak self] in Task { await self?.endRD(binding) } }) else { return }
      rdView = RDView(owner: owner, serial: catalog.serial, candidates: [])
    }
    guard var view = rdView else { return }
    view.narrow(to: catalog)
    view.candidates = catalog.rdCandidates
    if let tokens {
      let at = now()
      var grants: [String: RDGrant] = [:]
      for candidate in view.candidates {
        let node = candidate.node
        guard let credential = tokens.nodeTokens[node.id],
          var grant = RDGrant(node: node, credential: credential, now: at)
        else { continue }
        if let old = view.grants?[node.id], old.expiresAt > at,
          old.account == grant.account, old.family == grant.family
        {
          grant.binding = old.binding
        } else {
          grant.binding = UUID()
        }
        grants[node.id] = grant
      }
      view.grants = grants
    }
    rdView = view
    changed()
  }

  /// Rank new viewers only. Revalidation and rejection retries stay on the prepared route, and a
  /// viewer coming back to `node` gets that one or none.
  func rdGrant(for node: RDNode? = nil, renewing previous: RDGrant? = nil, refresh: Bool = false) async -> RDGrant? {
    guard active, sponsorsOn, !Task.isCancelled, let account = rdAccount else { return nil }
    let owner = account.pairingAccount
    guard owner.id != nil, owner.isCurrent else { return nil }
    if let view = rdView, view.owner !== owner { endRD(rdBinding) }
    if let previous, !rdValid(previous) { return nil }
    if !refresh {
      guard await fetchRDGrants(account, owner: owner) else { return nil }
      if let previous { return renewedGrant(previous, rejected: false) }
      if let best = bestGrant(for: node) { return best }
      guard node == nil else { return nil }
    }
    // One exchange supplies every missing token. Rate-limit refused credentials per node.
    guard let view = currentRD else { return nil }
    let ids = previous.map { [$0.node.id] } ?? view.candidates.map { $0.node.id }
    let at = now()
    rdRetries = rdRetries.filter { at.timeIntervalSince($0.value) < 60 }
    if let pending = rdRefresh {
      guard await pending.value else { return nil }
    } else {
      guard ids.contains(where: { rdRetries[$0] == nil }) else { return nil }
      for id in ids where rdRetries[id] == nil { rdRetries[id] = at }
      let task = Task { await self.fetchRDGrants(account, owner: owner) }
      rdRefresh = task
      let fetched = await task.value
      if !task.isCancelled { rdRefresh = nil }
      guard fetched, !task.isCancelled else { return nil }
    }
    guard !Task.isCancelled, owner.isCurrent else { return nil }
    if let previous { return renewedGrant(previous, rejected: true) }
    return bestGrant(for: node)
  }

  private func bestGrant(for node: RDNode?) -> RDGrant? {
    let ranked = rankedRD
    let best: RDCandidate?
    if let node {
      best = ranked.first { node.sameRoute(as: $0.node) }
    } else if case .official(let id) = preference {
      best = ranked.first { $0.node.id == id } ?? ranked.first
    } else {
      best = ranked.first
    }
    return best.flatMap { currentRD?.grants?[$0.node.id] }
  }

  private func renewedGrant(_ previous: RDGrant, rejected: Bool) -> RDGrant? {
    guard rdValid(previous), let grant = currentRD?.grants?[previous.node.id],
      grant.token != previous.token, rejected || grant.expiresAt > previous.expiresAt
    else { return nil }
    return grant
  }

  private func fetchRDGrants(_ account: YuyuAccount, owner: PairingAccount) async -> Bool {
    let binding = rdBinding
    guard owner.isCurrent, active, sponsorsOn, !Task.isCancelled,
      let tokens = try? await account.relayToken(remoteDesktop: true),
      owner.isCurrent, binding == rdBinding, !Task.isCancelled,
      tokens.token.hasPrefix(Relay.relayTokenPrefix), tokens.expiresAt > now(),
      let url = URL(string: main + Relay.regionsPath)
    else { return false }
    // Do not consult mirrors or reuse a disk ETag. Only the main relay receives kr1.
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("Bearer \(tokens.token)", forHTTPHeaderField: "Authorization")
    let answer = try? await fetchEndpoint(RelayEndpoint(origin: main), request)
    guard owner.isCurrent, binding == rdBinding, !Task.isCancelled else { return false }
    // An unavailable catalog cannot authorize a new dial or invalidate an existing lease.
    guard let (data, response) = answer, response.statusCode != 429, !(500...599).contains(response.statusCode)
    else { return false }
    guard response.statusCode == 200, response.url == url,
      let body = try? JSONDecoder().decode(JSONValue.self, from: data),
      let signed = SignedRegionList(json: body), let official = RelayRegions.verify(signed, main: main, keys: keys)
    else {
      resetRD()
      return false
    }
    guard take(official.serial) else { return false }
    if official.serial > list?.serial ?? -1 { saved.etag = nil }
    switch takeSponsors(body["sponsors"], personalized: true) {
    case .stale: return false
    case .invalid, .absent:
      resetRD()
      return false
    case .accepted:
      updateRD(sponsorList, official: official, owner: owner, tokens: tokens)
    }
    return binding == rdBinding && currentRD != nil
  }

  // MARK: Tokens

  /// What the relays get now: the relay token where the main relay takes them, else the access
  /// token; nil while signed out. `refused` is the token a relay just refused, which is renewed
  /// rather than given again. A relay token in hand is given at once: after a while away the main
  /// relay and the account service may each take seconds, and what they say is for the next dial.
  public func token(refused: String?) async -> String? {
    guard active else { return nil }
    let refusedRelay = refused?.hasPrefix(Relay.relayTokenPrefix) == true || (refused != nil && refused == relay?.token)
    if let refused, refusedRelay { refuse(refused) }
    if let held = relayTokenInHand() {
      askFeatures()
      if grants.needsRenewal(main: main, now: now(), within: timing.renew) { renewal() }
      return held.token
    }
    // A node can outlive the main grant. Its dial needs no account round trip.
    if mainGrant == nil, relay != nil {
      askFeatures()
      // On the first pass the nodes go first. After a main refusal the plan has already
      // tried its other routes, so join the exchange for the one remaining main attempt.
      if refusedRelay { return await mainIfNeeded(for: [RelayEndpoint(origin: main)], afterRefusal: true) }
      renewal()
      return nil
    }
    let owner = rdAccount?.pairingAccount
    let epoch = tokenEpoch
    let declined = refusedRelay ? nil : refused
    let cache = owner?.grants ?? localGrants
    if cache.restoring {
      let (events, signal) = AsyncStream<Void>.makeStream()
      if let id = cache.observeRestore(signal) {
        defer {
          cache.stopObserving(id)
          signal.finish()
        }
        let network = Task {
          defer { signal.finish() }
          return await self.requestToken(declined, owner: owner, epoch: epoch)
        }
        for await _ in events {
          guard active, epoch == tokenEpoch, isOfThisSignIn(owner) else { return nil }
          if let held = relayTokenInHand() { return held.token }
          if mainGrant == nil, relay != nil { return nil }
        }
        guard !Task.isCancelled else { return nil }
        return await network.value
      }
    }
    if let held = relayTokenInHand() { return held.token }
    return await requestToken(declined, owner: owner, epoch: epoch)
  }

  private func requestToken(_ declined: String?, owner: PairingAccount?, epoch: UInt64) async -> String? {
    // Keep the access provider's signed-out lookup, but never start one for a superseded login.
    guard active, epoch == tokenEpoch, owner === relayOwner, owner?.isCurrent != false else { return nil }
    let access = await accessToken(declined)
    guard active, epoch == tokenEpoch, isOfThisSignIn(owner) else { return nil }
    // The optional Keychain read may have finished while asking for access.
    guard let access else {
      if let held = relayTokenInHand() { return held.token }
      if mainGrant?.hasValidity == false { lapsedLegacy = (grants.revision, nil) }
      return nil
    }
    let reading = askFeatures()
    // Only a device that knows nothing of the main relay yet waits for what it takes.
    if features == nil && list == nil && verifiedForwarded.isEmpty { await reading?.value }
    guard active, epoch == tokenEpoch, isOfThisSignIn(owner) else { return nil }
    let token = await relayTokenNow() ?? access
    // The sign-in may have ended while the account service took its time.
    return active && epoch == tokenEpoch && isOfThisSignIn(owner) ? token : nil
  }

  /// Only wait for a missing main credential when no listed node in this plan can go first.
  func mainIfNeeded(for endpoints: [RelayEndpoint], afterRefusal: Bool = false) async -> String? {
    guard active, mainGrant == nil, relay != nil else { return relayTokenInHand()?.token }
    for endpoint in endpoints where endpoint.sendsToken && endpoint.origin != main {
      if authorizedForDial(endpoint)?.token != nil { return nil }
    }
    guard endpoints.contains(where: { $0.sendsToken && $0.origin == main }) else {
      // A single requested node may be missing from a batch with other usable routes.
      if endpoints.contains(where: { $0.sendsToken }), let exchanging { _ = await exchanging.value }
      return nil
    }
    let owner = relayOwner
    let epoch = tokenEpoch
    if let fresh = await renewRelayToken() { return fresh.token }
    // A main-only plan retains the legacy account fallback, even if another node has a grant.
    guard active, epoch == tokenEpoch, isOfThisSignIn(owner),
      !afterRefusal || !grants.isRateLimited,
      let access = await accessToken(nil), active, epoch == tokenEpoch, isOfThisSignIn(owner),
      !afterRefusal || !grants.isRateLimited
    else { return nil }
    return access
  }

  /// Only a caller whose policy admitted the fixed main relay may take this fallback.
  func mainFallback(owner: PairingAccount?) async -> String? {
    guard active, !isBarred(main), isOfThisSignIn(owner), !Task.isCancelled else { return nil }
    if let held = mainGrant { return held.token }
    let epoch = tokenEpoch
    let access = await accessToken(nil)
    guard active, epoch == tokenEpoch, !isBarred(main), isOfThisSignIn(owner), !Task.isCancelled else { return nil }
    return mainGrant?.token ?? access
  }

  /// Whether `owner` is the sign-in of now, which no token outlives.
  private func isOfThisSignIn(_ owner: PairingAccount?) -> Bool {
    guard let rdAccount else { return true }
    guard let owner, owner.id != nil else { return false }
    return owner === rdAccount.pairingAccount && owner.isCurrent
  }

  /// A legacy relay needs enough time to complete the handshake. Extended grants use the signed deadline.
  private func relayTokenInHand() -> RelayToken? {
    guard let held = mainGrant,
      held.hasValidity || held.expiresAt.timeIntervalSince(now()) > timing.retryGap
    else { return nil }
    return held
  }

  /// The relay token, renewed once under `renew` is left of it; nil where the main relay takes
  /// none, or when none can be had.
  private func relayTokenNow() async -> String? {
    let supportsRelayTokens =
      features?.contains(Relay.relayTokensFeature) ?? (list != nil || !verifiedForwarded.isEmpty || relay != nil)
    guard active, supportsRelayTokens else { return nil }
    if let held = relayTokenInHand() {
      if !grants.needsRenewal(main: main, now: now(), within: timing.renew) { return held.token }
      if held.hasValidity {
        renewal()
        return held.token
      }
    }
    DialToken.onRenewal?()
    return await renewRelayToken()?.token
  }

  /// A new relay token; without one, the one held while it lasts.
  private func renewRelayToken() async -> RelayToken? {
    guard active else { return nil }
    let epoch = tokenEpoch
    let owner = rdAccount?.pairingAccount
    let result = await renewal()?.value
    guard active, epoch == tokenEpoch, isOfThisSignIn(owner) else { return nil }
    if let result, isLegacyOffer(result.token) { return result }
    return mainGrant
  }

  private func retryBackgroundRenewal() {
    if relay?.hasValidity == true, grants.needsRenewal(main: main, now: now(), within: timing.renew) {
      renewal(immediate: true)
    }
  }

  /// The exchange for a new relay token under way, or a new one. One for a sign-in that ended is
  /// given up.
  @discardableResult
  private func renewal(immediate: Bool = false) -> Task<RelayToken?, Never>? {
    let owner = rdAccount?.pairingAccount
    if let exchanging, exchangeOwner === owner { return exchanging }
    exchanging?.cancel()
    let epoch = tokenEpoch
    let exchange = exchange
    let cache = owner?.grants ?? localGrants
    let revision = cache.revision
    guard cache.startRenewal(immediate: immediate) else { return nil }
    // Natural expiry during the exchange can remove this value before the socket finishes opening.
    let legacy = mainGrant.flatMap { $0.hasValidity ? nil : $0 }
    let task = Task { () -> RelayToken? in
      let fresh: RelayToken?
      var retryAfter: TimeInterval?
      do {
        fresh = try await exchange()
      } catch {
        if let refusal = error as? AccountServiceError, refusal.status == 429 {
          retryAfter = refusal.retryAfter
        }
        Logger.remote.warning("Could not get a relay token")
        fresh = nil
      }
      guard !Task.isCancelled, self.active, self.tokenEpoch == epoch else { return nil }
      cache.finishRenewal(revision: revision, succeeded: fresh != nil, retryAfter: retryAfter)
      // Concurrent catalog readers must see the token before any waiter resumes.
      return self.applyRelayToken(fresh, owner: owner, revision: revision, renewingLegacy: legacy)
    }
    exchanging = task
    exchangeOwner = owner
    return task
  }

  private func applyRelayToken(
    _ fresh: RelayToken?, owner: PairingAccount?, revision: UUID, renewingLegacy: RelayToken?
  ) -> RelayToken? {
    exchanging = nil
    guard isOfThisSignIn(owner), features?.contains(Relay.relayTokensFeature) != false else { return nil }
    let previous = relay
    legacyOffer = nil
    if let fresh, !fresh.hasValidity, fresh.expiresAt <= now(), fresh.token.hasPrefix(Relay.relayTokenPrefix),
      revision == grants.revision, !grants.wasRefused(fresh.token)
    {
      legacyOffer = (revision, fresh.token)
      return fresh
    }
    if let fresh {
      let cache = owner?.grants ?? localGrants
      let save = { cache.accept(fresh, main: self.main, now: self.now(), revision: revision) }
      if let owner { _ = owner.commit(save) } else { save() }
    } else if let previous = previous ?? renewingLegacy, !previous.hasValidity,
      previous.expiresAt.timeIntervalSince(now()) <= timing.retryGap
    {
      lapsedLegacy = (revision, RelayCredentials.fingerprint(previous.token))
    }
    let current = relay
    if previous?.relayGroups != current?.relayGroups || previous?.nodeTokens.keys != current?.nodeTokens.keys {
      changed()
    }
    return mainGrant
  }

  private var hasRelayToken: Bool { relay != nil }

  /// Check the credential actually sent. A late refusal must not erase its replacement.
  func refuse(_ sent: String) { refuse(sent, owner: relayOwner) }

  func refuse(_ sent: String, owner: PairingAccount?) {
    guard isOfThisSignIn(owner),
      (owner?.grants ?? localGrants).refuse(sent, main: main, now: now())
    else { return }
    let isNode = Relay.nodeOfToken(sent) != nil
    if relay?.hasValidity != true { cancelExchange(keepNodeLimit: isNode) }
    if isNode { askNodeTokens() }
    changed()
  }

  /// Ranking and the stagger within a tier use this device's verified view, even before renewal.
  private func withRouting(_ endpoint: RelayEndpoint, from region: ListedRegion) -> RelayEndpoint {
    var endpoint = endpoint
    endpoint.isSponsor = region.isSponsor
    endpoint.proPool = region.proPool
    return endpoint
  }

  /// `endpoints` with what each gets: the main relay the caller's token, a listed node the one made
  /// for it alone. A node without one is left out, and new tokens are asked for. While the main
  /// relay takes no relay tokens, there are none for nodes either, and the caller's token is never
  /// a sponsor node's to see.
  func authorized(_ endpoints: [RelayEndpoint]) -> [RelayEndpoint] {
    guard hasRelayToken else {
      return endpoints.filter { !$0.sendsToken || verifiedRegion(origin: $0.origin)?.isSponsor != true }
    }
    var missing = false
    let usable = endpoints.compactMap { endpoint -> RelayEndpoint? in
      guard endpoint.sendsToken else { return endpoint }
      if endpoint.origin == (Relay.origin(of: main) ?? main) { return mainGrant == nil ? nil : endpoint }
      guard let region = verifiedRegion(origin: endpoint.origin), let own = relay?.nodeTokens[region.id]
      else {
        missing = true
        return nil
      }
      var endpoint = withRouting(endpoint, from: region)
      endpoint.token = own.token
      return endpoint
    }
    if missing { askNodeTokens() }
    return usable
  }

  /// A plan made before the token arrived can contain nodes that need their own grant.
  /// Recheck the scope and pin here, including when a renewal replaced a cached grant.
  func authorizedForDial(_ endpoint: RelayEndpoint) -> RelayEndpoint? {
    guard endpoint.sendsToken, !isBarred(endpoint.origin) else { return nil }
    if endpoint.origin == (Relay.origin(of: main) ?? main) { return endpoint.token == nil ? endpoint : nil }
    if !hasRelayToken {
      guard endpoint.pin == nil, endpoint.token == nil, !endpoint.isSponsor,
        Relay.isTrusted(endpoint.origin, main: main), !allowed([endpoint.origin]).isEmpty
      else { return nil }
      return endpoint
    }
    guard let region = verifiedRegion(origin: endpoint.origin), region.pin == endpoint.pin,
      region.effectiveGroup != .official || relay?.relayGroups?.contains(.official) != false,
      let current = authorized([endpoint]).first, current.token != nil
    else { return nil }
    return current
  }

  private func isLegacyOffer(_ token: String) -> Bool {
    guard let legacyOffer, legacyOffer.token == token, features?.contains(Relay.relayTokensFeature) != false else {
      return false
    }
    return legacyOffer.revision == grants.revision && !grants.wasRefused(token)
  }

  /// Resolve again after opening the socket. A grant can expire or be replaced during TLS.
  func credential(for endpoint: RelayEndpoint, offered: String?, owner: PairingAccount?) async -> String? {
    guard active, isOfThisSignIn(owner), let current = authorizedForDial(endpoint) else { return nil }
    if let node = current.token { return node }
    let isMain = endpoint.origin == (Relay.origin(of: main) ?? main)
    if isMain, let grant = mainGrant { return grant.token }
    if isMain, let offered, isLegacyOffer(offered) { return offered }
    var candidate = offered
    if isMain, let offered, let lapsedLegacy, lapsedLegacy.revision == grants.revision,
      lapsedLegacy.fingerprint == RelayCredentials.fingerprint(offered), !grants.wasRefused(offered)
    {
      // The handshake started outside the legacy margin. Keep this socket and obtain access
      // without tying its cancellation to a shared sign-in refresh.
      let epoch = tokenEpoch
      let lookup = DialToken(timeout: nil, waiting: nil)
      candidate = await lookup.value { await self.mainFallback(owner: owner) }
      guard active, epoch == tokenEpoch, isOfThisSignIn(owner), !Task.isCancelled,
        !grants.wasRefused(offered), authorizedForDial(endpoint) != nil
      else { return nil }
      if let grant = mainGrant { return grant.token }
      guard lapsedLegacy.revision == grants.revision else { return nil }
    }
    guard let candidate, !grants.wasRefused(candidate), !candidate.hasPrefix(Relay.relayTokenPrefix),
      !candidate.hasPrefix("kr2."),
      isMain || features?.contains(Relay.relayTokensFeature) == false
    else { return nil }
    return candidate
  }

  /// Asks for new tokens because a node had none or did not take it, once a minute at most.
  private func askNodeTokens() {
    if relay?.hasValidity == true { renewal(); return }
    let at = now()
    if let asked = nodeTokensAskedAt, at.timeIntervalSince(asked) < 60 { return }
    nodeTokensAskedAt = at
    Task { _ = await renewRelayToken() }
  }

  /// Of the relays a welcome or a pairing code named, those the token in hand may go to: all with
  /// a relay token or while the main relay takes none, else the main relay alone.
  public func allowed(_ origins: [String]) -> [String] {
    if hasRelayToken { return origins }
    if let features, !features.contains(Relay.relayTokensFeature) { return origins }
    return origins.filter { $0 == main }
  }

  private func readFeatures() async { await askFeatures()?.value }

  /// The read of what the main relay offers under way, or the next one, at most every `check`;
  /// after one that failed, not again within `retryGap`.
  @discardableResult
  private func askFeatures() -> Task<Void, Never>? {
    let at = now()
    if let featuresAt, at.timeIntervalSince(featuresAt) < (features == nil ? timing.retryGap : timing.check) {
      return nil
    }
    if let readingFeatures { return readingFeatures }
    let main = main
    let owner = relayOwner
    let epoch = tokenEpoch
    let task = Task {
      defer { readingFeatures = nil }
      guard let url = URL(string: main + Relay.infoPath) else { return }
      var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      let read: Set<String>?
      if let (data, response) = try? await self.fetchEndpoint(RelayEndpoint(origin: main), request),
        response.statusCode == 200
      {
        read = RelayInfo(json: data)?.features
      } else {
        read = nil
      }
      guard epoch == tokenEpoch, owner === relayOwner, owner?.isCurrent != false else { return }
      if let read { features = read }
      featuresAt = now()
      // Capability discovery controls use, but does not refuse a specific credential.
      if let read, !read.contains(Relay.relayTokensFeature), active { changed() }
    }
    readingFeatures = task
    return task
  }

  // MARK: The list

  /// A region could not be reached, or said it drains: the list is read now, unless it just was.
  public func failed() {
    guard active, reading == nil else { return }
    if let lastRead, now().timeIntervalSince(lastRead) < timing.retryGap { return }
    Task { await self.tick(reporting: false) }
  }

  private func read() async {
    if let reading { return await reading.value }
    lastRead = now()
    let task = Task { await self.fetchList() }
    reading = task
    await task.value
    reading = nil
  }

  private func fetchList() async {
    if await fetchList(from: RelayEndpoint(origin: main), useETag: true) {
      return
    }
    // When main is unreachable or rejected, fall back to cached active regional mirrors using
    // their verified SPKI pins and verify the Ed25519 signature + serial before accepting.
    for region in activeRegionsOrdered().filter({ $0.origin != main }) {
      if await fetchList(from: region.endpoint, useETag: false) {
        return
      }
    }
  }

  /// Fetches `/v1/regions` from `endpoint`, verifying Ed25519 signature and monotonic serial.
  /// Returns true when the endpoint answered with a valid 304 or accepted signed list.
  private func fetchList(from endpoint: RelayEndpoint, useETag: Bool) async -> Bool {
    guard let url = URL(string: endpoint.origin + Relay.regionsPath) else { return false }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    let owner =
      endpoint.origin == main && mainGrant?.token.hasPrefix(Relay.relayTokenPrefix) == true
      ? relayOwner : nil
    // Without a sponsors' list and an ETag from this same sign-in, read the whole response.
    if useETag, let etag = saved.etag, list != nil, sponsorList != nil || !YuyuBrand.SPONSOR_NODES,
      rdAccount == nil || (owner?.isCurrent == true && owner === etagOwner)
    {
      request.setValue(etag, forHTTPHeaderField: "If-None-Match")
    }
    let binding = rdBinding
    // The main relay alone hears who asks, to order the list for the account's plan.
    var requestedToken: String?
    if endpoint.origin == main, let token = mainGrant?.token, rdAccount == nil || owner?.isCurrent == true {
      requestedToken = token
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }
    do {
      let (data, response) = try await fetchEndpoint(endpoint, request)
      if let owner, !owner.isCurrent { return false }
      if let requestedToken, response.statusCode == 401 || response.statusCode == 403 {
        refuse(requestedToken, owner: owner)
      }
      if response.statusCode == 304 { return true }
      guard response.statusCode == 200 else { throw RegionsError("it answered \(response.statusCode)") }
      let body = try? JSONDecoder().decode(JSONValue.self, from: data)
      // Taken first and apart, so that neither list costs the other when it is bad.
      let personalized = active && hasRelayToken && requestedToken == relay?.token && response.url == url
      let sponsors = takeSponsors(body?["sponsors"], personalized: personalized)
      let sponsorsGood = sponsors == .accepted || sponsors == .absent
      let authenticated = owner?.isCurrent == true && binding == rdBinding && response.url == url
      guard let body, let signed = SignedRegionList(json: body),
        let verified = RelayRegions.verify(signed, main: main, keys: keys)
      else {
        if authenticated { resetRD() }
        throw RegionsError("the list does not verify")
      }
      guard take(verified.serial) else {
        throw RegionsError("its serial \(verified.serial) is below \(saved.serial)")
      }
      if authenticated, let owner, sponsors != .stale {
        updateRD(sponsors == .accepted ? sponsorList : nil, official: verified, owner: owner)
      }
      let same = saved.signed == signed
      list = verified
      saved.signed = signed
      etagOwner = owner
      saved.etag = useETag && sponsorsGood ? response.value(forHTTPHeaderField: "ETag") : nil
      let knownChanged = rememberRegions(from: verified)
      save()
      guard !same || knownChanged else { return true }
      Logger.remote.info(
        "Relay regions \(verified.regions.map(\.id).joined(separator: ", "), privacy: .public), serial \(verified.serial)"
      )
      changed()
      Task { await measure(ownRegions, all: true) }
      return true
    } catch {
      // The list kept stays; caller may continue trying remaining regional mirrors.
      Logger.remote.warning(
        "Cannot read the relay regions from \(endpoint.origin, privacy: .public): \(String(describing: error))"
      )
      return false
    }
  }

  private enum SponsorResult { case absent, invalid, stale, accepted }

  /// A late signed response cannot revoke routes retained by a newer view.
  private func takeSponsors(_ json: JSONValue?, personalized: Bool) -> SponsorResult {
    guard YuyuBrand.SPONSOR_NODES, let json else { return .absent }
    guard let signed = SignedRegionList(json: json),
      var verified = RelayRegions.verify(signed, main: main, keys: keys, sponsors: true)
    else {
      Logger.remote.warning("The sponsors' relay list was refused")
      return .invalid
    }
    guard verified.serial >= saved.sponsorSerial else { return .stale }
    saved.sponsorSerial = verified.serial
    if !personalized { verified.clearPoolPreference() }
    let same = saved.sponsors == signed && sponsorList == verified
    sponsorList = verified
    saved.sponsors = signed
    rememberRegions(from: verified)
    save()
    if !same {
      changed()
      Task { await measure(usableSponsors, all: true) }
    }
    return .accepted
  }

  /// Sends an HTTP request to `endpoint`, routing SPKI-pinned bare-IP nodes over `RelayPin.get`
  /// in production while allowing custom test fetch closures to intercept all endpoints.
  private func fetchEndpoint(_ endpoint: RelayEndpoint, _ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    if let pinnedFetch {
      return try await pinnedFetch(endpoint, request)
    }
    if customFetch {
      return try await fetch(request)
    }
    if let pin = endpoint.pin {
      let path = request.url?.path.isEmpty == false ? request.url!.path : Relay.regionsPath
      let headers = request.allHTTPHeaderFields ?? [:]
      let timeout = request.timeoutInterval > 0 ? Duration.seconds(request.timeoutInterval) : .seconds(15)
      let response = try await RelayPin.get(
        origin: endpoint.origin, path: path, pin: pin, headers: headers, timeout: timeout)
      guard let url = request.url,
        let http = HTTPURLResponse(
          url: url, statusCode: response.statusCode, httpVersion: "HTTP/1.1", headerFields: response.headers)
      else {
        throw URLError(.badServerResponse)
      }
      return (response.body, http)
    }
    return try await fetch(request)
  }

  /// Active verified regions from the current list ordered best-first: non-draining &
  /// non-cooling-down first, cooling-down next, draining last, sorted by composite stability score
  /// (`effectiveRtt(deviceRtt) + penaltyMs + failurePenalty`) within each tier.
  private func activeRegionsOrdered(excluding: String? = nil) -> [ListedRegion] {
    let regions = ownRegions
    let at = now()
    let entries = regions.enumerated()
      .filter { $0.element.state == .active && $0.element.origin != excluding }
      .map { order, region -> (region: ListedRegion, tier: Int, score: Double?, unknownPenalty: Double, order: Int) in
        let penalty = Double(max(0, region.penaltyMs))
        let failPenalty = PathTimes.failurePenalty(for: recentFailureCount(region.origin, at: at))
        let score = wait(region.origin).map { PathTimes.effectiveRtt(Double($0)) + penalty + failPenalty }
        let tier =
          isDrained(region.origin, at: at)
          ? 2
          : isCoolingDown(region.origin, at: at)
            ? 1
            : 0
        return (region, tier, score, penalty + failPenalty, order)
      }
    return entries.sorted { lhs, rhs in
      if lhs.tier != rhs.tier { return lhs.tier < rhs.tier }
      switch (lhs.score, rhs.score) {
      case (let x?, let y?) where x != y: return x < y
      case (_?, nil): return true
      case (nil, _?): return false
      default: break
      }
      if lhs.unknownPenalty != rhs.unknownPenalty { return lhs.unknownPenalty < rhs.unknownPenalty }
      return lhs.order < rhs.order
    }.map(\.region)
  }

  /// Whether a list of `serial` may be taken, kept as the newest when it is.
  private func take(_ serial: Int) -> Bool {
    guard serial >= saved.serial else { return false }
    saved.serial = serial
    return true
  }

  /// Merges all regions from a verified list into `known`, keeping the highest serial per origin
  /// (breaking equal-serial ties in favor of the latest list) and purging any verified official
  /// origin that may have been misclassified as an owner-hosted relay before the list arrived.
  @discardableResult
  private func rememberRegions(from verified: RegionList) -> Bool {
    var updated = false
    for region in verified.regions {
      // The two lists count their serials apart, and an official region is no sponsor's.
      if let existing = known[region.origin] {
        if existing.region.isSponsor == region.isSponsor {
          if existing.serial > verified.serial { continue }
        } else if region.isSponsor {
          continue
        }
      }
      let next = KnownRegion(region: region, serial: verified.serial)
      if known[region.origin] != next {
        known[region.origin] = next
        updated = true
      }
      if ownRelays.removeValue(forKey: region.origin) != nil { updated = true }
      if ownTimes.removeValue(forKey: region.origin) != nil { updated = true }
      for hostId in Array(hostOwn.keys) {
        guard var state = hostOwn[hostId] else { continue }
        let beforeCount = state.entries.count
        state.entries.removeAll { $0.url == region.origin }
        if state.entries.count != beforeCount {
          updated = true
          if state.entries.isEmpty && state.groups == nil && state.policy == nil {
            hostOwn.removeValue(forKey: hostId)
          } else {
            hostOwn[hostId] = state
          }
        }
      }
    }
    return updated
  }

  /// Keeps a bounded cache of verified forwarded signed lists ordered newest serial first.
  private func keepForwarded(_ signed: SignedRegionList, _ verified: RegionList) {
    verifiedForwarded.removeAll { $0.signed == signed }
    verifiedForwarded.insert(VerifiedForwarded(signed: signed, list: verified), at: 0)
    verifiedForwarded.sort { $0.list.serial > $1.list.serial }
    if verifiedForwarded.count > Self.maxForwardedLists {
      verifiedForwarded = Array(verifiedForwarded.prefix(Self.maxForwardedLists))
    }
    saved.forwarded = verifiedForwarded.map(\.signed)
  }

  /// A list a host forwarded, verified, and refused below the newest serial. All regions in a
  /// verified forwarded list are merged into `known` and persisted so cross-region bare-IP nodes
  /// remain recognized across restarts. A missing local list or a newer serial than this device's
  /// own list triggers a local refresh.
  private func verify(_ signed: SignedRegionList) -> (list: RegionList, knownChanged: Bool)? {
    guard let forwarded = RelayRegions.verify(signed, main: main, keys: keys), take(forwarded.serial) else {
      return nil
    }
    let knownChanged = rememberRegions(from: forwarded)
    keepForwarded(signed, forwarded)
    if list == nil || forwarded.serial > list!.serial {
      if list != nil && forwarded.serial > list!.serial {
        saved.etag = nil
      }
      failed()
    }
    save()
    return (forwarded, knownChanged)
  }

  // MARK: Hosts

  /// A host's `relay.regions`: its list verified, each region resolved through that list, any
  /// cached verified forwarded lists (newest serial first), or this device's own list; unusable
  /// regions are skipped and newly discovered ones are timed.
  public func hostRegions(_ hostId: String, message json: JSONValue) async {
    guard active, let message = RelayRegionsMessage(json: json) else { return }
    let verified = verify(message.list)
    let forwarded = verified?.list
    var knownChanged = verified?.knownChanged ?? false
    var lists: [RegionList] = []
    if let forwarded { lists.append(forwarded) }
    for item in verifiedForwarded {
      if lists.first != item.list { lists.append(item.list) }
    }
    if let list { lists.append(list) }
    var resolved: [HostLegRegion] = []
    for (id, rtt) in message.regions {
      var matched: (region: ListedRegion, serial: Int)?
      for candidate in lists {
        if let found = candidate.region(id: id) {
          matched = (found, candidate.serial)
          break
        }
      }
      guard let matched, matched.region.state == .active else { continue }
      resolved.append(HostLegRegion(region: matched.region, hostRtt: rtt))
      if let existing = known[matched.region.origin], existing.serial > matched.serial {
        continue
      }
      let next = KnownRegion(region: matched.region, serial: matched.serial)
      if known[matched.region.origin] != next {
        known[matched.region.origin] = next
        knownChanged = true
      }
    }
    // A list that did not verify leaves what the host said before, unless this one resolved.
    guard !resolved.isEmpty || forwarded != nil else {
      if knownChanged { changed() }
      return
    }
    let before = hosts[hostId]
    hosts[hostId] = resolved
    if before != resolved || knownChanged { changed() }
    await measure(resolved.map(\.region))
  }

  /// A host's `relay.sponsors`, as `hostRegions` takes its `relay.regions`.
  public func hostSponsors(_ hostId: String, message json: JSONValue) async {
    guard YuyuBrand.SPONSOR_NODES, active,
      let message = RelayRegionsMessage(json: json, type: "relay.sponsors")
    else { return }
    var forwarded = RelayRegions.verify(message.list, main: main, keys: keys, sponsors: true)
    if let serial = forwarded?.serial, serial < saved.sponsorSerial { forwarded = nil }
    if let forwarded {
      saved.sponsorSerial = forwarded.serial
      if let view = rdView, forwarded.serial > view.serial {
        // Peers may withdraw an existing route, never grant one or change its rank.
        rdView?.narrow(to: forwarded)
        saved.etag = nil
        changed()
      }
      rememberRegions(from: forwarded)
      if forwarded.serial > sponsorList?.serial ?? -1 {
        saved.etag = nil
        failed()
      }
      save()
    }
    let lists = [forwarded, sponsorList].compactMap { $0 }
    let resolved = message.regions.compactMap { id, rtt -> HostLegRegion? in
      guard let region = lists.lazy.compactMap({ $0.region(id: id) }).first, region.state == .active else { return nil }
      return HostLegRegion(region: region, hostRtt: rtt)
    }
    guard !resolved.isEmpty || forwarded != nil else { return }
    let before = sponsorHosts[hostId]
    sponsorHosts[hostId] = resolved
    if before != resolved { changed() }
    if sponsorsOn { await measure(resolved.map(\.region)) }
  }

  /// The regions a host is signed in to, with its sponsor nodes while those are used.
  private func legs(of hostId: String) -> [HostLegRegion]? {
    guard let regions = hosts[hostId] else { return nil }
    return sponsorsOn ? regions + (sponsorHosts[hostId] ?? []) : regions
  }

  /// Refreshes load and plan preference before ranking, even for previously received host legs.
  private func withLatestRouting(_ regions: [HostLegRegion]) -> [HostLegRegion] {
    regions.map { leg in
      let latest = verifiedRegion(origin: leg.region.origin)
      var updated = leg
      updated.region.penaltyMs = latest?.penaltyMs ?? leg.region.penaltyMs
      updated.region.proPool = latest?.proPool
      return updated
    }
  }

  /// A host's regions in the order to try them: healthy first, cooling-down next, draining last,
  /// sorted by composite stability score within each tier; nil before the host said, or without a
  /// relay token.
  public func ranked(_ hostId: String) -> [ListedRegion]? {
    guard hasRelayToken else { return nil }
    return rankedRegions(hostId).map { available($0, origin: \.origin) }
  }

  private func available<T>(_ candidates: [T], origin: KeyPath<T, String>) -> [T] {
    let manual: String?
    if case .official(let id) = preference {
      manual = officialOrigin(forId: id)
    } else {
      manual = nil
    }
    return RelayRegions.available(
      candidates, origin: origin, history: history, main: main, manual: manual, at: RelayHistory.milliseconds(now())
    ) { url in
      // A positive deadline is cleared only when the retry answers or a new dial joins.
      // Do not race the reachability check with an automatic dial on the same network.
      (history.nodes[url]?.until ?? 0) > 0 && retryEndpoint(url) != nil
    }
  }

  private func rankedRegions(_ hostId: String) -> [ListedRegion]? {
    guard let regions = legs(of: hostId) else { return nil }
    let at = now()
    let ranked = RelayRegions.rank(
      withLatestRouting(regions),
      deviceRtt: { wait($0.origin) },
      failures: { recentFailureCount($0.origin, at: at) })
    let healthy = ranked.filter { !isDrained($0.origin, at: at) && !isCoolingDown($0.origin, at: at) }
    let coolingDown = ranked.filter { !isDrained($0.origin, at: at) && isCoolingDown($0.origin, at: at) }
      .sorted { lhs, rhs in
        (lastFailureSequence[lhs.origin] ?? 0) < (lastFailureSequence[rhs.origin] ?? 0)
      }
    let draining = ranked.filter { isDrained($0.origin, at: at) }
    return healthy + coolingDown + draining
  }

  /// Updates a host's own relay metadata, cloud groups, routing policy, and host-side leg RTT
  /// pushed via `relay.own`. Defends against verified official relay origins ever being admitted
  /// as owner-hosted relays.
  public func hostOwnRelay(_ hostId: String, message: RelayOwnMessage) async {
    let previous = hostOwn[hostId]
    var filtered: [RelayOwnEntry] = []
    for entry in message.entries {
      let origin = Relay.origin(of: entry.url) ?? entry.url
      if isOfficialOrigin(origin) {
        ownRelays.removeValue(forKey: origin)
        ownTimes.removeValue(forKey: origin)
        continue
      }
      var normalized = entry
      normalized.url = origin
      if !filtered.contains(where: { $0.url == origin }) {
        filtered.append(normalized)
      }
    }
    let nextGroups = message.groups ?? previous?.groups
    let nextPolicy = message.policy ?? previous?.policy
    let nextState = LiveHostRelayState(entries: filtered, groups: nextGroups, policy: nextPolicy)
    if nextState.entries.isEmpty && nextState.groups == nil && nextState.policy == nil {
      if hostOwn.removeValue(forKey: hostId) != nil { changed() }
      return
    }
    hostOwn[hostId] = nextState
    for entry in filtered {
      let prev = ownRelays[entry.url]
      ownRelays[entry.url] = OwnRelayEndpoint(
        url: entry.url,
        pin: entry.pin ?? prev?.pin,
        id: entry.id ?? prev?.id,
        name: entry.name ?? prev?.name)
    }
    if previous != nextState { changed() }
    if !filtered.isEmpty {
      await measureOwn(filtered.map(\.endpoint))
    }
  }

  /// Cloud relay pool tier (`official`, `community`, or `main`) for a cloud relay origin.
  public func cloudRelayGroup(for origin: String) -> RelayPoolTier {
    let normalized = Relay.origin(of: origin) ?? origin
    let normalizedMain = Relay.origin(of: main) ?? main
    if normalized == normalizedMain { return .main }
    if let verified = verifiedRegion(origin: normalized) {
      return verified.effectiveGroup
    }
    return .community
  }

  /// Whether the host last reported an active control connection to the given own relay origin
  /// (`nil` when unreported).
  public func isOwnRelayConnected(hostId: String, origin: String) -> Bool? {
    let normalized = Relay.origin(of: origin) ?? origin
    return hostOwn[hostId]?.entries.first(where: { $0.url == normalized })?.connected
  }

  /// Effective active own relay endpoints for `hostId`, anchored to `hostRelay`'s configured own
  /// endpoints and enriched with any live display metadata reported via `relay.own`.
  public func effectiveOwnEndpoints(for hostId: String, hostRelay: HostRelay) -> [OwnRelayEndpoint] {
    let knownOfficial = officialOrigins()
    let configured = hostRelay.ownEndpoints(main: main, officialOrigins: knownOfficial)
    guard !configured.isEmpty, let live = hostOwn[hostId], !live.entries.isEmpty else {
      return configured
    }
    let liveByUrl = Dictionary(live.entries.map { ($0.url, $0.endpoint) }, uniquingKeysWith: { _, last in last })
    return configured.map { ep in
      guard let liveEp = liveByUrl[ep.url] else { return ep }
      return OwnRelayEndpoint(
        url: ep.url,
        pin: ep.pin ?? liveEp.pin,
        id: ep.id ?? liveEp.id,
        name: ep.name ?? liveEp.name)
    }
  }

  /// Resolves the effective routing policy (`mode` and priority slot `order`) for a host by
  /// combining its host-declared policy with the client's per-host `routePreference` override.
  public func resolveEffectivePolicy(
    for hostId: String,
    hostRelay: HostRelay,
    routePreference: RelayRoutePreference
  ) -> EffectiveRelayPolicy {
    let live = hostOwn[hostId]
    let hostPolicy = live?.policy ?? hostRelay.policy
    let activeGroups = live?.groups ?? hostRelay.groups
    let owns = effectiveOwnEndpoints(for: hostId, hostRelay: hostRelay)
    let knownOfficial = officialOrigins()
    let hasCloud =
      !hostRelay.isOwn(main: main, officialOrigins: knownOfficial)
      || !(activeGroups?.isEmpty ?? true)

    func defaultOrder() -> [String] {
      var slots: [String] = []
      func appendUnique(_ slot: String) {
        if !slots.contains(slot) { slots.append(slot) }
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
      for ep in owns {
        appendUnique("own:\(ep.url)")
      }
      return proRelay ? slots : slots.filter { $0 != "official" }
    }

    let base = defaultOrder()
    switch !proRelay && routePreference == .preferOfficial ? .follow : routePreference {
    case .auto:
      return EffectiveRelayPolicy(mode: .auto, order: base, hasHostPolicy: false)
    case .preferOfficial:
      return EffectiveRelayPolicy(
        mode: .priority,
        order: ["official"] + base.filter { $0 != "official" },
        hasHostPolicy: true)
    case .preferCommunity:
      return EffectiveRelayPolicy(
        mode: .priority,
        order: ["community"] + base.filter { $0 != "community" },
        hasHostPolicy: true)
    case .preferOwn(let origin):
      let normalized = Relay.origin(of: origin) ?? origin
      let slot = "own:\(normalized)"
      return EffectiveRelayPolicy(
        mode: .priority,
        order: [slot] + base.filter { $0 != slot },
        hasHostPolicy: true)
    case .own:
      let ownSlots = base.filter { $0.hasPrefix("own:") }
      let rest = base.filter { !$0.hasPrefix("own:") }
      return EffectiveRelayPolicy(mode: .priority, order: ownSlots + rest, hasHostPolicy: true)
    case .official:
      let cloudSlots = base.filter { $0 == "official" || $0 == "community" }
      let rest = base.filter { $0 != "official" && $0 != "community" }
      return EffectiveRelayPolicy(mode: .priority, order: cloudSlots + rest, hasHostPolicy: true)
    case .follow:
      if let hostPolicy {
        return EffectiveRelayPolicy(mode: hostPolicy.mode, order: base, hasHostPolicy: true)
      }
      return EffectiveRelayPolicy(mode: .auto, order: base, hasHostPolicy: false)
    }
  }

  /// 0-based priority tier index of `origin` under the host's effective policy, or `nil` when in `.auto` mode.
  public func relayTier(
    for origin: String,
    hostId: String,
    hostRelay: HostRelay,
    routePreference: RelayRoutePreference
  ) -> Int? {
    let effective = resolveEffectivePolicy(for: hostId, hostRelay: hostRelay, routePreference: routePreference)
    guard effective.mode == .priority else { return nil }
    let normalized = Relay.origin(of: origin) ?? origin
    let isOwn = !isOfficialOrigin(normalized)
    return slotTierIndex(origin: normalized, isOwn: isOwn, order: effective.order)
  }

  private func slotTierIndex(origin: String, isOwn: Bool, order: [String]) -> Int {
    if isOwn {
      return order.firstIndex(of: "own:\(origin)") ?? order.count
    }
    let group = cloudRelayGroup(for: origin)
    if group == .official {
      return order.firstIndex(of: "official") ?? order.count
    }
    return order.firstIndex(of: "community") ?? order.count
  }

  /// A leftover node outside the discovery list cannot substitute for a main credential.
  public func discoveryCredentials(
    refused: String? = nil, owner expectedOwner: PairingAccount? = nil
  ) async -> (String?, [RelayEndpoint]) {
    let owner = expectedOwner ?? relayOwner
    guard active, isOfThisSignIn(owner) else { return (nil, []) }
    let token = await token(refused: refused)
    guard active, isOfThisSignIn(owner) else { return (nil, []) }
    if let refused {
      guard let token, token != refused, !isBarred(main) else { return (nil, []) }
      return (token, [RelayEndpoint(origin: main)])
    }
    let endpoints = discoveryEndpoints()
    if token != nil || endpoints.contains(where: { $0.token != nil }) { return (token, endpoints) }
    guard let fresh = await mainIfNeeded(for: [RelayEndpoint(origin: main)]), isOfThisSignIn(owner) else {
      return (nil, [])
    }
    let refreshed = discoveryEndpoints()
    if refreshed.isEmpty, !isBarred(main) { return (fresh, [RelayEndpoint(origin: main)]) }
    return (fresh, refreshed)
  }

  /// Official relay endpoints to query for account discovery (`GET /v1/hosts`): active verified
  /// regions (including SPKI-pinned bare-IP nodes when a relay token is held) plus `main`, ordered
  /// fastest-first so `AccountPairing` dials the fastest discovered node first.
  public func discoveryEndpoints() -> [RelayEndpoint] {
    var endpoints: [RelayEndpoint] = []
    let allowRegions = hasRelayToken || (features != nil && !features!.contains(Relay.relayTokensFeature))
    if allowRegions {
      for region in activeRegionsOrdered() {
        // Never send an account access token to a bare-IP pinned node without a relay token.
        if region.pin != nil && !hasRelayToken { continue }
        if !endpoints.contains(where: { $0.origin == region.origin }) {
          endpoints.append(region.endpoint)
        }
      }
    }
    if !endpoints.contains(where: { $0.origin == main }) {
      endpoints.append(RelayEndpoint(origin: main))
    }
    return available(authorized(endpoints), origin: \.origin)
  }

  /// Seeds a host's known active regions from account discovery so an offline host can dial
  /// verified regional endpoints (including pinned bare-IP nodes) immediately on auto-heal wake.
  public func seedDiscoveredHost(_ hostId: String, endpoints: [RelayEndpoint]) {
    guard !endpoints.isEmpty else { return }
    var existing = hosts[hostId] ?? []
    var added = false
    for endpoint in endpoints {
      let origin = Relay.origin(of: endpoint.origin) ?? endpoint.origin
      let verified = verifiedRegion(origin: origin)
      guard let region = verified, region.state == .active else { continue }
      if let pin = endpoint.pin, region.pin != pin { continue }
      if !existing.contains(where: { $0.region.origin == region.origin }) {
        existing.append(HostLegRegion(region: region, hostRtt: nil))
        added = true
      }
    }
    if added {
      hosts[hostId] = existing
      changed()
    }
  }

  /// Combined relay dial plan (ordered endpoints + effective routing mode) for `hostId`, factoring
  /// in host policy, per-host `routePreference`, global `preference`, cloud relay groups, token
  /// entitlement scopes, composite stability score, failure cooldowns, draining regions, multiple
  /// own relays, and (during pairing) top 3 fastest active verified cloud regions.
  public func rankedPlan(
    for hostId: String,
    hostRelay: HostRelay,
    includeOfficial: Bool,
    excluding: String? = nil,
    routePreference: RelayRoutePreference = .follow,
    forPairing: Bool = false,
    awaitingToken: Bool = false
  ) -> RelayDialPlan {
    // Only a dial rechecks these candidates with authorizedForDial before opening a socket.
    let pending = awaitingToken && mainGrant == nil && features?.contains(Relay.relayTokensFeature) != false
    let at = now()
    let knownOfficial = officialOrigins()
    let live = hostOwn[hostId]
    let activeGroups = live?.groups ?? hostRelay.groups
    let tokenGroups = pending || !isOfThisSignIn(relayOwner) ? nil : relay?.relayGroups
    let effective = resolveEffectivePolicy(for: hostId, hostRelay: hostRelay, routePreference: routePreference)

    func cloudGroupPermitted(_ origin: String) -> Bool {
      let pool = cloudRelayGroup(for: origin)
      if !proRelay && pool == .official { return false }
      if let tokenGroups, pool == .official && !tokenGroups.contains(.official) {
        return false
      }
      guard let activeGroups else { return true }
      if activeGroups.isEmpty { return false }
      if pool == .official { return activeGroups.contains(.official) }
      return activeGroups.contains(.community)
    }

    var cloudCandidates: [RelayEndpoint] = []
    let cloudAllowedByGroups = activeGroups == nil || !(activeGroups?.isEmpty ?? true)
    let hostHasCloud =
      !hostRelay.isOwn(main: main, officialOrigins: knownOfficial)
      || (activeGroups != nil && !(activeGroups?.isEmpty ?? true))

    if includeOfficial && cloudAllowedByGroups && hostHasCloud {
      // Apply rests once the named and authorized alternatives are known as well.
      let ranked = pending || hasRelayToken ? rankedRegions(hostId) : nil
      for region in ranked ?? [] where cloudGroupPermitted(region.origin) {
        cloudCandidates.append(region.endpoint)
      }
      if forPairing {
        let allowRegions =
          pending || hasRelayToken || (features != nil && !features!.contains(Relay.relayTokensFeature))
        if allowRegions {
          let active = activeRegionsOrdered(excluding: excluding)
            .filter { ($0.pin == nil || pending || hasRelayToken) && cloudGroupPermitted($0.origin) }
          let pairingRegions = available(active, origin: \.origin).prefix(3)
          for region in pairingRegions where !cloudCandidates.contains(where: { $0.origin == region.origin }) {
            cloudCandidates.append(region.endpoint)
          }
        }
      }
      if pending || hasRelayToken {
        for origin in hostRelay.officialURLs(main: main, officialOrigins: knownOfficial)
        where !Relay.isTrusted(origin, main: main) {
          guard let region = verifiedRegion(origin: origin), region.state == .active, region.pin != nil,
            cloudGroupPermitted(region.origin),
            !cloudCandidates.contains(where: { $0.origin == region.origin })
          else { continue }
          cloudCandidates.append(region.endpoint)
        }
      }
      let named = Relay.relays(for: hostRelay, main: main, last: nil)
      for origin in pending ? named : allowed(named)
      where cloudGroupPermitted(origin) && !cloudCandidates.contains(where: { $0.origin == origin }) {
        cloudCandidates.append(
          RelayEndpoint(
            origin: origin,
            penaltyMs: regionPenalty(origin),
            group: cloudRelayGroup(for: origin)))
      }
      // Cold-start safety: if host explicitly advertised only `official` URLs before the local region
      // list was fetched/verified, preserve the host's trusted non-main origins so pairing doesn't strand.
      if proRelay, cloudCandidates.isEmpty, activeGroups == [.official] {
        let fallbackNamed = hostRelay.urls.filter {
          $0 != main && Relay.isTrusted($0, main: main)
        }
        for origin in pending ? fallbackNamed : allowed(fallbackNamed)
        where !cloudCandidates.contains(where: { $0.origin == origin }) {
          cloudCandidates.append(
            RelayEndpoint(origin: origin, penaltyMs: regionPenalty(origin), group: .official))
        }
      }
    }

    cloudCandidates = cloudCandidates.filter { !isBarred($0.origin) }
    if pending {
      cloudCandidates = cloudCandidates.map { endpoint in
        guard let region = verifiedRegion(origin: endpoint.origin) else { return endpoint }
        return withRouting(endpoint, from: region)
      }
    } else {
      cloudCandidates = authorized(cloudCandidates)
    }
    // The current node still counts as an alternative. Excluding it before the fallback
    // would let a healthy session move straight back to the one resting beside it.
    cloudCandidates = available(cloudCandidates, origin: \.origin).filter { $0.origin != excluding }

    let ownInfos = effectiveOwnEndpoints(for: hostId, hostRelay: hostRelay)
    let ownEndpoints: [RelayEndpoint] = ownInfos.compactMap { info in
      guard info.url != excluding else { return nil }
      return RelayEndpoint(origin: info.url, pin: info.pin, sendsToken: false, group: nil)
    }

    func healthTier(for endpoint: RelayEndpoint) -> Int {
      if endpoint.sendsToken && isDrained(endpoint.origin, at: at) { return 2 }
      if isCoolingDown(endpoint.origin, at: at) { return 1 }
      return 0
    }

    /// The whole path's round trip through `endpoint`, and this device's leg of it.
    func roundTrips(through endpoint: RelayEndpoint) -> (full: Int?, device: Int?) {
      let device: Int?
      let hostLeg: Int?
      if !endpoint.sendsToken {
        device = ownTimes[endpoint.origin]?.rtt
        hostLeg = live?.entries.first(where: { $0.url == endpoint.origin })?.hostRtt
      } else {
        device = wait(endpoint.origin)
        hostLeg = legs(of: hostId)?.first(where: { $0.region.origin == endpoint.origin })?.hostRtt
      }
      return (device.flatMap { d in hostLeg.map { d + $0 } }, device)
    }

    func scores(for endpoint: RelayEndpoint) -> (full: Double?, device: Double?, unknownPenalty: Double) {
      let penalty =
        endpoint.sendsToken
        ? Double(max(0, verifiedRegion(origin: endpoint.origin)?.penaltyMs ?? endpoint.penaltyMs))
        : 0
      let failPenalty = PathTimes.failurePenalty(for: recentFailureCount(endpoint.origin, at: at))
      let (full, device) = roundTrips(through: endpoint)
      let handicap = endpoint.isSponsor && endpoint.proPool != .premium ? RelayRegions.sponsorHandicapMs : 0
      let fullScore = full.map { PathTimes.effectiveRtt(Double($0 + handicap)) + penalty + failPenalty }
      let deviceScore = device.map { PathTimes.effectiveRtt(Double($0 + handicap)) + penalty + failPenalty }
      return (fullScore, deviceScore, penalty + failPenalty)
    }

    func compareHealthAndScore(
      _ lhs: (endpoint: RelayEndpoint, order: Int),
      _ rhs: (endpoint: RelayEndpoint, order: Int)
    ) -> Bool {
      let leftTier = healthTier(for: lhs.endpoint)
      let rightTier = healthTier(for: rhs.endpoint)
      if leftTier != rightTier { return leftTier < rightTier }
      // While every endpoint in a comparison is cooling down, rotate least-recently-failed first
      // so a region with an unknown host leg (fullScore == nil) is never starved behind failing ones.
      if leftTier == 1 {
        let leftSeq = lastFailureSequence[lhs.endpoint.origin] ?? 0
        let rightSeq = lastFailureSequence[rhs.endpoint.origin] ?? 0
        if leftSeq != rightSeq { return leftSeq < rightSeq }
      }
      let a = scores(for: lhs.endpoint)
      let b = scores(for: rhs.endpoint)
      switch (a.full, b.full) {
      case (let x?, let y?) where x != y: return x < y
      case (nil, _?): return false
      case (_?, nil): return true
      default: break
      }
      switch (a.device, b.device) {
      case (let x?, let y?) where x != y: return x < y
      case (nil, _?): return false
      case (_?, nil): return true
      default: break
      }
      if a.unknownPenalty != b.unknownPenalty { return a.unknownPenalty < b.unknownPenalty }
      return lhs.order < rhs.order
    }

    func promote(_ targetOrigin: String, sendsToken: Bool, in list: [RelayEndpoint]) -> [RelayEndpoint] {
      guard
        let idx = list.firstIndex(where: {
          $0.sendsToken == sendsToken && $0.origin == targetOrigin && healthTier(for: $0) == 0
        })
      else {
        return list
      }
      var prioritized = list
      let chosen = prioritized.remove(at: idx)
      prioritized.insert(chosen, at: 0)
      return prioritized
    }

    // Legacy `routePreference == .official` during background compare (`excluding != nil`) omits own relays.
    let includedOwn: [RelayEndpoint]
    if routePreference == .official && excluding != nil && !cloudCandidates.isEmpty {
      includedOwn = []
    } else {
      includedOwn = ownEndpoints.filter { own in !cloudCandidates.contains(where: { $0.origin == own.origin }) }
    }

    let combined = cloudCandidates + includedOwn
    guard !combined.isEmpty else {
      return RelayDialPlan(endpoints: [], mode: effective.mode, effectivePolicy: effective)
    }

    if effective.mode == .priority {
      let preferredOfficialOrigin: String? =
        if case .official(let targetId) = preference {
          matchingOfficialOrigin(targetId: targetId, in: cloudCandidates)
        } else {
          nil
        }
      let normalizedMain = Relay.origin(of: main) ?? main
      let annotated = combined.enumerated().map {
        idx, endpoint -> (endpoint: RelayEndpoint, slotTier: Int, health: Int, isMain: Bool, order: Int) in
        let slot = slotTierIndex(origin: endpoint.origin, isOwn: !endpoint.sendsToken, order: effective.order)
        let health = healthTier(for: endpoint)
        var tagged = endpoint
        tagged.tier = slot
        tagged.coolingDown = health > 0
        tagged.rttMs = health < 2 ? roundTrips(through: endpoint).full : nil
        tagged.isPicked = endpoint.sendsToken && endpoint.origin == preferredOfficialOrigin
        return (tagged, slot, health, endpoint.sendsToken && endpoint.origin == normalizedMain, idx)
      }
      let sorted = annotated.sorted { lhs, rhs in
        if lhs.health != rhs.health { return lhs.health < rhs.health }
        if lhs.slotTier != rhs.slotTier { return lhs.slotTier < rhs.slotTier }
        if lhs.endpoint.sendsToken, rhs.endpoint.sendsToken, lhs.endpoint.isPicked != rhs.endpoint.isPicked {
          return lhs.endpoint.isPicked
        }
        if lhs.endpoint.sendsToken && rhs.endpoint.sendsToken && lhs.isMain != rhs.isMain {
          return !lhs.isMain
        }
        return compareHealthAndScore((lhs.endpoint, lhs.order), (rhs.endpoint, rhs.order))
      }
      return RelayDialPlan(endpoints: sorted.map(\.endpoint), mode: .priority, effectivePolicy: effective)
    }

    // Auto mode: composite RTT + stability score across all cloud and own relays, honoring global preference.
    let orderedAuto = combined.enumerated()
      .sorted { compareHealthAndScore(($0.element, $0.offset), ($1.element, $1.offset)) }
      .map { entry -> RelayEndpoint in
        var tagged = entry.element
        let health = healthTier(for: tagged)
        tagged.coolingDown = health > 0
        tagged.rttMs = health < 2 ? roundTrips(through: tagged).full : nil
        return tagged
      }
    guard orderedAuto.count > 1 else {
      return RelayDialPlan(endpoints: orderedAuto, mode: .auto, effectivePolicy: effective)
    }
    let finalized: [RelayEndpoint]
    switch preference {
    case .automatic:
      finalized = orderedAuto
    case .own(let targetOrigin):
      finalized = promote(targetOrigin, sendsToken: false, in: orderedAuto)
    case .official(let targetId):
      if let matched = matchingOfficialOrigin(targetId: targetId, in: orderedAuto) {
        finalized = promote(matched, sendsToken: true, in: orderedAuto)
      } else {
        finalized = orderedAuto
      }
    }
    return RelayDialPlan(endpoints: finalized, mode: .auto, effectivePolicy: effective)
  }

  /// Combined relay endpoints to try for `hostId` in priority order, factoring in host policy,
  /// per-host `routePreference`, global `preference`, composite stability score, failure cooldowns,
  /// draining regions, own-relay availability, and (during pairing) top 3 fastest active verified
  /// cloud regions.
  public func rankedEndpoints(
    for hostId: String,
    hostRelay: HostRelay,
    includeOfficial: Bool,
    excluding: String? = nil,
    routePreference: RelayRoutePreference = .follow,
    forPairing: Bool = false
  ) -> [RelayEndpoint] {
    rankedPlan(
      for: hostId,
      hostRelay: hostRelay,
      includeOfficial: includeOfficial,
      excluding: excluding,
      routePreference: routePreference,
      forPairing: forPairing
    ).endpoints
  }

  /// Relay endpoints permitted for a binary Data Lane (`policy`), preserving the host's effective
  /// routing order and mode. Under `.noCommunity` (Remote Desktop), ONLY self-hosted own relays
  /// and paid Official Relay (Pro) endpoints are returned; Community Sponsored Pool and main relay
  /// endpoints are strictly excluded.
  public func dataLaneRelayEndpoints(
    for hostId: String,
    hostRelay: HostRelay,
    includeOfficial: Bool,
    policy: DataLaneRelayPolicy,
    routePreference: RelayRoutePreference = .follow,
    awaitingToken: Bool = false
  ) -> (endpoints: [RelayEndpoint], mode: RelayRoutingMode) {
    let plan = rankedPlan(
      for: hostId,
      hostRelay: hostRelay,
      includeOfficial: policy != .noOfficial && includeOfficial,
      excluding: nil,
      routePreference: routePreference,
      forPairing: false,
      awaitingToken: awaitingToken)
    let normalizedMain = Relay.origin(of: main) ?? main
    let filtered = plan.endpoints.filter { endpoint in
      if !endpoint.sendsToken { return true }
      switch policy {
      case .any:
        return true
      case .noMain:
        return endpoint.group != .main && endpoint.origin != normalizedMain
      case .noCommunity:
        return endpoint.group == .official && endpoint.origin != normalizedMain
      case .noOfficial:
        return false
      }
    }
    return (filtered, plan.mode)
  }

  /// Under a host's priority policy a manual pick applies only when comparing a relay of
  /// the same or lower priority. Initial dialing still follows the host's tier order.
  public func preferredOrigin(
    for hostId: String,
    hostRelay: HostRelay?,
    includeOfficial: Bool,
    routePreference: RelayRoutePreference = .follow,
    comparing current: String? = nil
  ) -> String? {
    guard let hostRelay else { return nil }
    let at = now()
    let effective = resolveEffectivePolicy(for: hostId, hostRelay: hostRelay, routePreference: routePreference)
    if routePreference == .follow && effective.hasHostPolicy && effective.mode == .priority {
      guard let current, case .official = preference,
        let tier = relayTier(for: current, hostId: hostId, hostRelay: hostRelay, routePreference: routePreference)
      else { return nil }
      return rankedEndpoints(for: hostId, hostRelay: hostRelay, includeOfficial: includeOfficial)
        .first { $0.isPicked && !$0.coolingDown && ($0.tier ?? Int.max) <= tier }?.origin
    }
    let owns = effectiveOwnEndpoints(for: hostId, hostRelay: hostRelay)
    if case .preferOwn(let targetOrigin) = routePreference {
      let normalized = Relay.origin(of: targetOrigin) ?? targetOrigin
      guard owns.contains(where: { $0.url == normalized }) else { return nil }
      return isCoolingDown(normalized, at: at) ? nil : normalized
    }
    if routePreference == .own {
      guard let ownOrigin = owns.first?.url else { return nil }
      return isCoolingDown(ownOrigin, at: at) ? nil : ownOrigin
    }

    let endpoints = rankedEndpoints(
      for: hostId, hostRelay: hostRelay, includeOfficial: includeOfficial, routePreference: routePreference)
    guard !endpoints.isEmpty else { return nil }

    let resolved: (origin: String, sendsToken: Bool)?
    switch routePreference {
    case .preferOfficial:
      resolved = endpoints.first(where: { $0.sendsToken && $0.group == .official }).map { ($0.origin, true) }
    case .preferCommunity:
      resolved = endpoints.first(where: { $0.sendsToken && $0.group != .official }).map { ($0.origin, true) }
    case .official:
      if case .official(let targetId) = preference,
        let matched = matchingOfficialOrigin(targetId: targetId, in: endpoints)
      {
        resolved = (matched, true)
      } else {
        resolved = nil
      }
    case .follow, .auto:
      switch preference {
      case .automatic:
        resolved = nil
      case .own(let targetOrigin):
        resolved = endpoints.first(where: { !$0.sendsToken && $0.origin == targetOrigin }).map { ($0.origin, false) }
      case .official(let targetId):
        resolved = matchingOfficialOrigin(targetId: targetId, in: endpoints).map { ($0, true) }
      }
    case .own, .preferOwn:
      resolved = nil
    }
    guard let resolved else { return nil }
    if resolved.sendsToken && isDrained(resolved.origin, at: at) { return nil }
    if isCoolingDown(resolved.origin, at: at) { return nil }
    return resolved.origin
  }

  private func matchingOfficialOrigin(targetId: String, in endpoints: [RelayEndpoint]) -> String? {
    if targetId == "main" {
      return endpoints.first(where: { $0.sendsToken && $0.origin == main })?.origin
    }
    if let targetOrigin = officialOrigin(forId: targetId),
      let matched = endpoints.first(where: { $0.sendsToken && $0.origin == targetOrigin })
    {
      return matched.origin
    }
    return endpoints.first(where: {
      $0.sendsToken && Relay.region(of: $0.origin, main: main) == targetId
    })?.origin
  }

  /// Resolves a region id (`"main"` or region id) to its official relay origin when known,
  /// preferring the highest verified serial (and this device's own list on ties).
  public func officialOrigin(forId id: String) -> String? {
    if id == "main" { return main }
    let bestKnown = known.values
      .filter { $0.region.id == id }
      .max { lhs, rhs in
        if lhs.serial != rhs.serial { return lhs.serial < rhs.serial }
        return lhs.region.origin < rhs.region.origin
      }
    if let list, let listed = list.region(id: id) {
      if let bestKnown, bestKnown.serial > list.serial {
        return bestKnown.region.origin
      }
      return listed.origin
    }
    return bestKnown?.region.origin
  }

  /// Whether `reach` satisfies the user's explicit node selection (`false` under automatic mode).
  public func matchesPreference(_ reach: HostReach, hostRelay: HostRelay?) -> Bool {
    guard case .relay(let origin, _, _, let isOwn) = reach else { return false }
    switch preference {
    case .automatic:
      return false
    case .own(let targetOrigin):
      return isOwn && origin == targetOrigin
        && (hostRelay?.ownEndpoints(main: main, officialOrigins: officialOrigins()).contains { $0.url == targetOrigin }
          ?? false)
    case .official(let targetId):
      guard !isOwn else { return false }
      if targetId == "main" { return origin == main }
      if known[origin]?.region.id == targetId || list?.region(id: targetId)?.origin == origin { return true }
      return Relay.region(of: origin, main: main) == targetId
    }
  }

  /// Evaluate the last-resort rule across both lists before splitting the messages.
  private func preferenceRegions(sponsors: Bool) -> [ListedRegion] {
    let active = ownRegions.filter { $0.state == .active } + usableSponsors
    return available(active, origin: \.origin).filter { $0.isSponsor == sponsors }
  }

  /// What this device tells a host, `relay.prefer`: its fastest healthy regions by
  /// `effectiveRtt(deviceRtt) + penaltyMs`, excluding regions in 15-minute repeated-failure
  /// cooldown unless all active regions are cooling down; only with a relay token.
  public func preferMessage() -> JSONValue? {
    guard hasRelayToken, let serial = list?.serial, let signed = saved.signed else { return nil }
    let list = RegionList(serial: serial, regions: preferenceRegions(sponsors: false))
    let at = now()
    let cooling: (ListedRegion) -> Bool = { region in
      self.isRepeatedFailureCoolingDown(region.origin, at: at)
    }
    var selected = RelayRegions.fastest(list, deviceRtt: { wait($0.origin) }, isCoolingDown: cooling)
    if case .official(let preferredId) = preference {
      if preferredId == "main" {
        // Hosts are always connected to main, so never waste a regional slot on "main".
        let mainId = list.region(origin: main)?.id ?? "main"
        let nonMain = RegionList(
          serial: list.serial,
          regions: list.regions.filter { $0.id != mainId && $0.origin != main })
        selected = RelayRegions.fastest(nonMain, deviceRtt: { wait($0.origin) }, isCoolingDown: cooling)
      } else if let target = list.region(id: preferredId), target.state == .active,
        !isRepeatedFailureCoolingDown(target.origin, at: at)
      {
        selected = [target.id] + selected.filter { $0 != target.id }
        if selected.count > RelayRegions.preferred {
          selected = Array(selected.prefix(RelayRegions.preferred))
        }
      }
    }
    guard !selected.isEmpty else { return nil }
    return RelayRegions.preferMessage(selected, list: signed)
  }

  /// What this device tells a host that reads it, `relay.prefer-sponsor`: its fastest sponsor nodes
  /// and its leg to each. While the user chose one of them the legs stay out, as `regions` then decides.
  public func preferSponsorMessage() -> JSONValue? {
    guard hasRelayToken, sponsorsOn, let serial = sponsorList?.serial, let signed = saved.sponsors else { return nil }
    let list = RegionList(serial: serial, regions: preferenceRegions(sponsors: true))
    let at = now()
    let cooling: (ListedRegion) -> Bool = { self.isRepeatedFailureCoolingDown($0.origin, at: at) }
    var selected = RelayRegions.fastest(list, deviceRtt: { wait($0.origin) }, isCoolingDown: cooling)
    var legs: [(id: String, rtt: Int?)]?
    if case .official(let id) = preference, let chosen = list.region(id: id), chosen.state == .active {
      selected = Array(([id] + selected.filter { $0 != id }).prefix(RelayRegions.preferred))
    } else {
      legs = RelayRegions.legs(
        list, isTimed: { times[$0.origin] != nil }, deviceRtt: { wait($0.origin) }, isCoolingDown: cooling)
    }
    guard !selected.isEmpty else { return nil }
    return RelayRegions.preferMessage(selected, list: signed, sponsors: true, legs: legs)
  }

  /// Records an unexpected connection drop or dial/probe failure on `origin`, activating the
  /// 90-second single-drop cooldown and (after >= 2 failures within 10 minutes) the 15-minute
  /// repeated-failure cooldown. Notifies watchers when an official region enters repeated-failure
  /// cooldown or changes `preferMessage()`.
  public func failed(origin: String, unexpected: Bool = true) {
    let normalized = Relay.origin(of: origin) ?? origin
    let at = now()
    let official = isOfficialOrigin(normalized)
    let wasRepeated = official ? isRepeatedFailureCoolingDown(normalized, at: at) : false
    let preferBefore = official ? preferMessage() : nil
    if official, unexpected, !isDrained(normalized, at: at) {
      history.failed(normalized, main: main, at: RelayHistory.milliseconds(at))
      saveHistory()
      changed()
    }
    if let until = regionRepeatedCooldownUntil[normalized], at >= until {
      regionRepeatedCooldownUntil[normalized] = nil
    }
    var kept = retainedFailures(normalized, at: at)
    kept.append(at)
    regionFailures[normalized] = kept
    failureSequenceCounter += 1
    lastFailureSequence[normalized] = failureSequenceCounter
    let inWindow = kept.reduce(0) { count, recorded in
      let age = at.timeIntervalSince(recorded)
      return count + (age >= 0 && age <= Self.failureWindowSeconds ? 1 : 0)
    }
    if inWindow >= 2 {
      let until = at.addingTimeInterval(Self.repeatedFailureCooldownSeconds)
      if let existing = regionRepeatedCooldownUntil[normalized] {
        regionRepeatedCooldownUntil[normalized] = max(existing, until)
      } else {
        regionRepeatedCooldownUntil[normalized] = until
      }
    }
    if official {
      let nowRepeated = isRepeatedFailureCoolingDown(normalized, at: at)
      let preferAfter = preferMessage()
      if (!wasRepeated && nowRepeated) || preferBefore != preferAfter {
        changed()
      }
    }
  }

  /// Forgets every relay's failures, as once this device is on another network.
  func clearFailures() {
    let timed = !waits.isEmpty
    clearWaits()
    guard timed || !regionFailures.isEmpty || !regionRepeatedCooldownUntil.isEmpty else { return }
    regionFailures = [:]
    regionRepeatedCooldownUntil = [:]
    changed()
  }

  /// Number of failures recorded for `origin` within the 10-minute failure window.
  public func recentFailureCount(_ origin: String) -> Int {
    recentFailureCount(origin, at: now())
  }

  /// Whether `origin` is currently in 90-second single-drop or 15-minute repeated-failure cooldown.
  public func isCoolingDown(_ origin: String) -> Bool {
    isCoolingDown(origin, at: now())
  }

  /// Whether `origin` is currently in 15-minute repeated-failure cooldown.
  public func isRepeatedFailureCoolingDown(_ origin: String) -> Bool {
    isRepeatedFailureCoolingDown(origin, at: now())
  }

  /// Whether `origin` is currently marked as draining.
  public func isDrained(_ origin: String) -> Bool {
    isDrained(origin, at: now())
  }

  /// Server-reported load penalty in milliseconds for an official region from the newest verified
  /// signed list, or 0 for own/unknown relays.
  public func regionPenalty(_ origin: String) -> Int {
    let normalized = Relay.origin(of: origin) ?? origin
    guard isOfficialOrigin(normalized) else { return 0 }
    return verifiedRegion(origin: normalized)?.penaltyMs ?? 0
  }

  /// Verified server-reported load penalties in milliseconds keyed by normalized official origin.
  public func regionPenalties() -> [String: Int] {
    var penalties: [String: Int] = [:]
    for origin in officialOrigins() {
      let penalty = verifiedRegion(origin: origin)?.penaltyMs ?? 0
      if penalty > 0 { penalties[origin] = penalty }
    }
    return penalties
  }

  private func retainedFailures(_ origin: String, at: Date) -> [Date] {
    let normalized = Relay.origin(of: origin) ?? origin
    guard let existing = regionFailures[normalized], !existing.isEmpty else { return [] }
    return existing.filter { recorded in
      let age = at.timeIntervalSince(recorded)
      return age >= 0 && age <= Self.repeatedFailureCooldownSeconds
    }
  }

  private func recentFailureCount(_ origin: String, at: Date) -> Int {
    retainedFailures(origin, at: at).reduce(0) { count, recorded in
      let age = at.timeIntervalSince(recorded)
      return count + (age >= 0 && age <= Self.failureWindowSeconds ? 1 : 0)
    }
  }

  private func isRepeatedFailureCoolingDown(_ origin: String, at: Date) -> Bool {
    let normalized = Relay.origin(of: origin) ?? origin
    guard let until = regionRepeatedCooldownUntil[normalized] else { return false }
    return at < until
  }

  private func isCoolingDown(_ origin: String, at: Date) -> Bool {
    if isRepeatedFailureCoolingDown(origin, at: at) { return true }
    guard let last = retainedFailures(origin, at: at).last else { return false }
    let age = at.timeIntervalSince(last)
    return age >= 0 && age < Self.recentDropCooldownSeconds
  }

  private func isDrained(_ origin: String, at: Date) -> Bool {
    let normalized = Relay.origin(of: origin) ?? origin
    return (drainedUntil[normalized] ?? .distantPast) > at
  }

  /// Signed STUN servers from the verified region list (`host:port` / `[ipv6]:port`; ZERO TURN).
  /// Returns empty while official relay use is inactive (local mode or signed out).
  public func stunServers() -> [String] {
    guard active else { return [] }
    if let list, !list.stun.isEmpty {
      return list.stun
    }
    for item in verifiedForwarded where !item.list.stun.isEmpty {
      return item.list.stun
    }
    return []
  }

  /// Records one anonymous P2P NAT traversal outcome for the daily relay report.
  /// Ignored while official relay use is inactive (local mode or relay disabled).
  public func recordP2pPunch(opened: Bool, reason: P2pFailureReason? = nil) {
    guard active else { return }
    saved.stats.punched(opened: opened, reason: reason, at: now())
    save()
  }

  /// A relay's try ended: counted for the day, and one not reached records failure cooldown and
  /// triggers a region list refresh.
  public func dialed(_ origin: String, _ attempt: RelayAttempt) {
    switch attempt {
    case .answered, .refusedNodeToken: return
    case .joined:
      count(origin) { $0.connected($1, ok: true, at: $2) }
      if origin != main, isOfficialOrigin(origin) {
        history.joined(origin, at: RelayHistory.milliseconds(now()))
        saveHistory()
      }
    case .unreachable:
      count(origin) { $0.connected($1, ok: false, at: $2) }
      failed(origin: origin)
      failed()
    }
  }

  /// The relay a connection went through says its region drains: it is tried last for a while.
  public func drained(_ origin: String) {
    let normalized = Relay.origin(of: origin) ?? origin
    drainedUntil[normalized] = now().addingTimeInterval(timing.drained)
    failed()
  }

  /// The channel received a pong on the same connection after ten minutes.
  func stable(_ origin: String, after elapsed: Duration) {
    guard history.nodes[origin] != nil else { return }
    history.stable(origin, after: elapsed)
    saveHistory()
    changed()
  }

  /// Verified region entry for `origin` (including `main`), preferring the highest serial.
  private func verifiedRegion(origin: String) -> ListedRegion? {
    let normalized = Relay.origin(of: origin) ?? origin
    if let knownEntry = known[normalized] {
      if let list, let listed = list.region(origin: normalized), list.serial >= knownEntry.serial {
        return listed
      }
      if knownEntry.region.isSponsor {
        // A peer can forward a valid catalog for another plan, even at the same serial.
        if let sponsorList, sponsorList.serial >= knownEntry.serial,
          let local = sponsorList.region(origin: normalized), local.id == knownEntry.region.id
        {
          return local
        }
        var region = knownEntry.region
        region.proPool = sponsorList?.regions.contains { $0.proPool != nil } == true ? .sponsor : nil
        return region
      }
      return knownEntry.region
    }
    return list?.region(origin: normalized)
  }

  /// Returns verified metadata for a non-main official region origin, or `nil` for the main relay
  /// or an origin not yet seen in any verified signed list.
  public func regionInfo(_ origin: String) -> ListedRegion? {
    let normalized = Relay.origin(of: origin) ?? origin
    let normalizedMain = Relay.origin(of: main) ?? main
    guard normalized != normalizedMain else { return nil }
    return verifiedRegion(origin: normalized)
  }

  /// Returns all verified official relay origins currently known to this service, including `main`.
  public func officialOrigins() -> Set<String> {
    var origins: Set<String> = [Relay.origin(of: main) ?? main]
    for origin in known.keys {
      origins.insert(origin)
    }
    if let list {
      for region in list.regions {
        origins.insert(region.origin)
      }
    }
    return origins
  }

  /// Whether `origin` is a verified official Kettu relay (under `main`'s trusted domain or listed
  /// in a verified signed region list).
  public func isOfficialOrigin(_ origin: String) -> Bool {
    let normalized = Relay.origin(of: origin) ?? origin
    if Relay.isTrusted(normalized, main: main) { return true }
    return officialOrigins().contains(normalized)
  }

  /// The name of a region by its origin, from the lists; nil for the main relay or one unlisted.
  public func name(_ origin: String) -> String? {
    regionInfo(origin)?.name
  }

  public var snapshot: Snapshot {
    var snapshot = Snapshot()
    snapshot.regions = ownRegions.filter { $0.state == .active } + usableSponsors
    snapshot.serial = list?.serial
    snapshot.preference = preference
    for (origin, time) in times { if let rtt = time.rtt { snapshot.roundTrips[origin] = rtt } }
    for (origin, time) in ownTimes { if let rtt = time.rtt { snapshot.ownRoundTrips[origin] = rtt } }
    snapshot.officialOrigins = officialOrigins()
    snapshot.relayTokenGroups = isOfThisSignIn(relayOwner) ? relay?.relayGroups : nil
    for (origin, endpoint) in ownRelays {
      if let name = endpoint.name, !name.isEmpty {
        snapshot.ownNames[origin] = name
      }
    }

    let normalizedMain = Relay.origin(of: main) ?? main
    snapshot.groupsByOrigin[normalizedMain] = .main
    var idSerial: [String: Int] = [:]
    var originSerial: [String: Int] = [:]

    func apply(_ region: ListedRegion, serial: Int) {
      let origin = region.origin
      if (idSerial[region.id] ?? Int.min) <= serial {
        snapshot.originsById[region.id] = origin
        idSerial[region.id] = serial
      }
      if (originSerial[origin] ?? Int.min) <= serial {
        snapshot.idsByOrigin[origin] = region.id
        originSerial[origin] = serial
        snapshot.groupsByOrigin[origin] = origin == normalizedMain ? .main : region.effectiveGroup
        if origin != normalizedMain {
          snapshot.names[origin] = region.name
          if !region.names.isEmpty {
            snapshot.localizedNames[origin] = region.names
          } else {
            snapshot.localizedNames.removeValue(forKey: origin)
          }
        }
      }
    }

    snapshot.rdNodes = rankedRD.map(\.node)
    snapshot.sponsorOrigins = Set(known.values.filter(\.region.isSponsor).map(\.region.origin))
    let orderedKnown = known.values.sorted { lhs, rhs in
      if lhs.serial != rhs.serial { return lhs.serial < rhs.serial }
      return lhs.region.origin < rhs.region.origin
    }
    for entry in orderedKnown {
      apply(entry.region, serial: entry.serial)
    }
    if let list {
      for region in list.regions {
        apply(region, serial: list.serial)
      }
    }
    return snapshot
  }

  /// Probes due owner-hosted relay endpoints in the foreground without touching official stats.
  private func measureOwn(_ endpoints: [OwnRelayEndpoint], all: Bool = false) async {
    guard foreground else { return }
    let at = now()
    let due = endpoints.filter { endpoint in
      let origin = Relay.origin(of: endpoint.url) ?? endpoint.url
      guard !measuringOwn.contains(origin) else { return false }
      guard let last = ownTimes[origin], !all else { return true }
      let cooldown = last.rtt == nil ? timing.retryMeasure : timing.measureEvery
      return at.timeIntervalSince(last.at) >= cooldown
    }
    guard !due.isEmpty else { return }
    for endpoint in due {
      measuringOwn.insert(Relay.origin(of: endpoint.url) ?? endpoint.url)
    }
    let ping = ping
    let results = await withTaskGroup(of: (String, Int?).self) { group in
      for endpoint in due {
        let origin = Relay.origin(of: endpoint.url) ?? endpoint.url
        let target = RelayEndpoint(origin: origin, pin: endpoint.pin, sendsToken: false)
        group.addTask { (origin, await ping(target)) }
      }
      var pairs: [(String, Int?)] = []
      for await result in group { pairs.append(result) }
      return pairs
    }
    var differs = false
    for (origin, rtt) in results {
      measuringOwn.remove(origin)
      if ownTimes[origin]?.rtt != rtt { differs = true }
      ownTimes[origin] = (rtt, now())
    }
    if differs { changed() }
  }

  // MARK: Timing

  /// Once per network, independent of how many host channels are open.
  public func networkChanged() {
    retryBackgroundRenewal()
    clearFailures()
    guard !history.nodes.isEmpty else { return }
    retryOnReturn = true
    scheduleRetries()
  }

  /// A saved origin alone is never authority to contact a node.
  private func retryEndpoint(_ origin: String) -> RelayEndpoint? {
    guard let region = regionInfo(origin), region.state == .active,
      !region.isSponsor || sponsorsOn, proRelay || region.effectiveGroup != .official, reachable(region.endpoint)
    else { return nil }
    return region.endpoint
  }

  private func scheduleRetries() {
    guard active, foreground else {
      retryTimer?.cancel()
      retryTimer = nil
      retryAt = nil
      return
    }
    let at = RelayHistory.milliseconds(now())
    if retryOnReturn {
      retryOnReturn = false
      history.networkChanged(at: at)
      saveHistory()
      retryAt = nil
      retryTimer?.cancel()
    }
    let next = history.nodes.compactMap { origin, node -> Int64? in
      node.until > 0 && retryEndpoint(origin) != nil ? node.until : nil
    }.min()
    guard next != retryAt else { return }
    retryTimer?.cancel()
    retryAt = next
    guard let next else {
      retryTimer = nil
      return
    }
    retryTimer = Task { [weak self] in
      if next > at {
        guard (try? await Task.sleep(for: .milliseconds(next - at))) != nil else { return }
      }
      await self?.retryDueNodes()
    }
  }

  /// Only a due retry affects the escalation level. Routine speed tests continue independently.
  private func retryDueNodes() async {
    guard active, foreground, !Task.isCancelled else { return }
    let at = RelayHistory.milliseconds(now())
    let due = history.nodes.compactMap { origin, node -> (RelayEndpoint, Int64)? in
      guard node.until > 0, node.until <= at, let endpoint = retryEndpoint(origin) else { return nil }
      return (endpoint, node.until)
    }
    await withTaskGroup(of: (RelayEndpoint, Int64, Bool).self) { group in
      for (endpoint, deadline) in due {
        guard let url = URL(string: endpoint.origin + Relay.pingPath) else { continue }
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        group.addTask {
          // One answer, even a refusal, proves reachability. Do not sample a round trip.
          let reached = (try? await self.fetchEndpoint(endpoint, request)) != nil
          return (endpoint, deadline, reached)
        }
      }
      for await (endpoint, deadline, reached) in group {
        let origin = endpoint.origin
        guard active, foreground, !Task.isCancelled, retryEndpoint(origin) == endpoint,
          history.nodes[origin]?.until == deadline
        else { continue }
        history.retried(origin)
        if !reached {
          history.failed(origin, main: main, at: RelayHistory.milliseconds(now()))
        }
        saveHistory()
      }
    }
    guard !Task.isCancelled else { return }
    retryAt = nil
    retryTimer = nil
    changed()
  }

  /// The regions of this device's list worth timing: active and probe.
  private var ownRegions: [ListedRegion] {
    guard let list else { return [] }
    return proRelay ? list.regions : list.regions.filter { $0.effectiveGroup != .official }
  }

  /// Times the regions not timed within the last few hours, or all of them with `all`, as for a
  /// new list, four at a time; only in the foreground.
  private func measure(_ regions: [ListedRegion], all: Bool = false) async {
    guard active, foreground else { return }
    defer { timeWaits(regions) }
    let at = now()
    let due = regions.filter { region in
      guard proRelay || region.effectiveGroup != .official else { return false }
      guard !measuring.contains(region.origin) else { return false }
      guard let last = times[region.origin], !all else { return true }
      let cooldown = last.rtt == nil ? timing.retryMeasure : timing.measureEvery
      return at.timeIntervalSince(last.at) >= cooldown
    }
    guard !due.isEmpty else { return }
    for region in due { measuring.insert(region.origin) }
    let ping = ping
    let results = await withTaskGroup(of: (ListedRegion, Int?).self) { group in
      var results: [(ListedRegion, Int?)] = []
      var next = 0
      for _ in 0..<min(4, due.count) {
        let region = due[next]
        next += 1
        group.addTask { (region, await ping(region.endpoint)) }
      }
      while let result = await group.next() {
        results.append(result)
        if next < due.count {
          let region = due[next]
          next += 1
          group.addTask { (region, await ping(region.endpoint)) }
        }
      }
      return results
    }
    var differs = false
    for (region, rtt) in results {
      measuring.remove(region.origin)
      if times[region.origin]?.rtt != rtt { differs = true }
      times[region.origin] = (rtt, now())
      if let rtt {
        count(region.origin) { $0.sample($1, rtt: rtt, at: $2) }
      }
    }
    if differs { changed() }
  }

  // MARK: The report

  /// Sends the day before's report, once a day, to a main relay that takes it, with the relay token.
  private func wait(_ origin: String) -> Int? {
    RelayRegions.wait(times[origin]?.rtt, known: waits[origin])
  }

  private func clearWaits() {
    waitGeneration += 1
    waitQueue.removeAll()
    waitsDue.removeAll()
    waits.removeAll()
    waitsChanged = false
  }

  /// Queue only after the first pass. Overlapping list reads and manual measurements
  /// share the same four workers and never wait for this second pass.
  private func timeWaits(_ regions: [ListedRegion]) {
    guard active, foreground else { return }
    let at = now()
    for region in regions {
      let origin = region.origin
      guard proRelay || region.effectiveGroup != .official, !measuring.contains(origin),
        times[origin]?.rtt != nil, (waitsDue[origin] ?? .distantPast) <= at
      else { continue }
      waitsDue[origin] = .distantFuture
      waitQueue.append(region)
    }
    for _ in 0..<min(4 - waitWorkers, waitQueue.count) {
      waitWorkers += 1
      Task { await measureWaits() }
    }
  }

  private func measureWaits() async {
    defer {
      waitWorkers -= 1
      if !timingWaits, waitsChanged {
        waitsChanged = false
        changed()
      }
    }
    while !waitQueue.isEmpty {
      let region = waitQueue.removeFirst()
      let origin = region.origin
      let generation = waitGeneration
      let took = await manyOf(region, generation: generation)
      guard generation == waitGeneration else { continue }
      guard let took else {
        waitsDue[origin] = now().addingTimeInterval(timing.retryMeasure)
        continue
      }
      let before = wait(origin)
      let result = PathTimes.roundTrips(took)
      waits[origin] = (result.usual, result.extra)
      waitsDue[origin] = now().addingTimeInterval(timing.measureEvery)
      if before != wait(origin) { waitsChanged = true }
    }
  }

  private func manyOf(_ region: ListedRegion, generation: Int) async -> [Double]? {
    var took: [Double] = []
    for _ in 0..<PathTimes.waitsLeast {
      guard active, foreground else { return nil }
      await timing.waitGap(Self.waitsGapMs)
      guard active, foreground, generation == waitGeneration, !region.isSponsor || sponsorsOn,
        let ms = await waitPing(region.endpoint)
      else { return nil }
      took.append(Double(ms))
    }
    return took
  }

  private func report() async {
    let owner = relayOwner
    guard active, features?.contains(Relay.reportsFeature) == true, let token = await relayTokenNow(),
      isOfThisSignIn(owner), mainGrant?.token == token,
      let body = saved.stats.due(at: now()), let day = body["day"]?.stringValue,
      let url = URL(string: main + Relay.reportsPath)
    else { return }
    save()
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
    request.httpMethod = "POST"
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONEncoder().encode(body)
    do {
      let (_, response) = try await fetchEndpoint(RelayEndpoint(origin: main), request)
      let status = response.statusCode
      if status == 401 || status == 403 { refuse(token, owner: owner) }
      // A report the relay will never take is not sent again; it tries again tomorrow.
      if status < 500 && status != 401 && status != 429 {
        saved.stats.sent(day, at: now())
        save()
      }
      if status >= 300 { Logger.remote.warning("The relay took no round trip report: it answered \(status)") }
    } catch {
      Logger.remote.warning("Cannot send the round trip report: \(error.localizedDescription)")
    }
  }

  /// Counts for the day under the region's id; a region this device knows nothing of is not.
  private func count(_ origin: String, _ change: (inout RelayStats, String, Date) -> Void) {
    guard let id = origin == main ? (known[origin]?.region.id ?? "main") : known[origin]?.region.id else { return }
    change(&saved.stats, id, now())
    save()
  }

  private func saveHistory() {
    guard let historyFile else { return }
    do {
      try FileManager.default.createDirectory(
        at: historyFile.deletingLastPathComponent(), withIntermediateDirectories: true)
      try JSONEncoder().encode(history).write(
        to: historyFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    } catch {
      Logger.remote.error("Could not keep relay history")
    }
  }

  private func save() {
    guard let file else { return }
    do {
      try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      try JSONEncoder().encode(saved).write(
        to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    } catch {
      Logger.remote.error("Could not keep the relay regions: \(error.localizedDescription)")
    }
  }

  private struct RegionsError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
  }

  // MARK: The network

  private static let session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.waitsForConnectivity = false
    return URLSession(configuration: configuration)
  }()

  private static let urlSession: Fetch = { request in
    let (data, response) = try await session.data(for: request, delegate: NoRedirects())
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    return (data, http)
  }

  /// Each observation after the first pass costs one GET, including at a pinned node.
  private static let singlePing: Ping = { endpoint in
    if let pin = endpoint.pin {
      return await RelayPin.ping(origin: endpoint.origin, pin: pin, warmUp: false)
    }
    guard let url = URL(string: endpoint.origin + Relay.pingPath) else { return nil }
    let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
    let start = ContinuousClock.now
    guard let (_, response) = try? await RelayRegionService.urlSession(request),
      (200..<300).contains(response.statusCode)
    else { return nil }
    return Int(((ContinuousClock.now - start) / .milliseconds(1)).rounded())
  }

  /// One connection to the region, through its pin when it has one: the first request opens it,
  /// the second's round trip is the time.
  private static let timePing: Ping = { endpoint in
    // 带 SPKI 指纹的裸 IP 节点通过 Network.framework 直连测速，绕过 iOS ATS 对公网 IP 自签证书的拦截。
    if let pin = endpoint.pin {
      return await RelayPin.ping(origin: endpoint.origin, pin: pin)
    }
    guard let url = URL(string: endpoint.origin + Relay.pingPath) else { return nil }
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.waitsForConnectivity = false
    configuration.httpMaximumConnectionsPerHost = 1
    let session = URLSession(configuration: configuration)
    defer { session.finishTasksAndInvalidate() }
    let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
    func once() async -> Bool {
      guard let (_, response) = try? await session.data(for: request) else { return false }
      return (200..<300).contains((response as? HTTPURLResponse)?.statusCode ?? 0)
    }
    guard await once() else { return nil }
    let clock = ContinuousClock()
    let start = clock.now
    guard await once() else { return nil }
    return Int(((clock.now - start) / .milliseconds(1)).rounded())
  }
}
