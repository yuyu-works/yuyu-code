import Foundation
import Testing
import YuyuKit

@main struct BoardListTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

/// Hold each sessions.list so that messages, screen changes and replies have a definite order.
@MainActor final class BoardChannel: HostChannel {
  nonisolated let events = AsyncStream.makeStream(of: ChannelMessage.self)
  nonisolated func messages() -> AsyncStream<ChannelMessage> { events.stream }
  var cursors: [Int?] = []
  var pending: CheckedContinuation<JSONValue, any Error>?

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    guard method == "sessions.list" else { return [] }
    cursors.append(params["since"]?.intValue)
    try #require(pending == nil)
    return try await withCheckedThrowingContinuation { pending = $0 }
  }

  func reply(_ gap: HostListGap? = nil, full: Bool = true) async throws {
    try await waitUntil { self.pending != nil }
    let read = try #require(pending)
    pending = nil
    if gap == .whole {
      read.resume(throwing: HostRequestError(code: "internal", message: "Try later"))
    } else {
      let item: JSONValue = [
        "id": "A", "agentId": "a", "projectPath": "/p", "scratch": false, "status": "running", "attention": "none",
        "permissionCount": 0, "createdAt": 1, "updatedAt": 2, "origin": "user", "missing": false,
      ]
      read.resume(returning: [
        "revision": .int(cursors.count), "full": .bool(full), "removed": [],
        "changed": gap == .part ? [item, ["id": "B"]] : [item],
      ])
    }
  }
}

private func waitUntil(at location: SourceLocation = #_sourceLocation, _ ready: () -> Bool) async throws {
  let deadline = ContinuousClock.now + .seconds(4)
  while !ready() && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
  try #require(ready(), sourceLocation: location)
}

@Suite struct BoardListReads {
  private let channel = BoardChannel()
  private var known: KnownHost { KnownHost(name: "Mac", publicKey: Data(repeating: 1, count: 32), addresses: []) }

  private func start() -> HostModel {
    let host = HostModel(info: known.info, channel: channel)
    host.start()
    host.loadInitialLists()
    return host
  }

  private func liveHost(visible: Bool = true) async throws -> HostModel {
    let host = start()
    try await channel.reply()
    try await waitUntil { host.idle }
    if visible { host.screens.appear(UUID(), sessionId: "A") }
    #expect(host.board.liveTask("t") != nil)
    return host
  }

  private func expectUpdating(_ host: HostModel) {
    #expect(host.board.status == .updating)
    #expect(host.board.runningCount == 0)
    #expect(host.board.liveTask("t") == nil)
  }

  @Test func accountOnlyHostMessageRefreshesOnce() async throws {
    let host = try await liveHost()
    var login = known
    login.account = "user"
    channel.events.continuation.yield(.host(login))
    try await waitUntil { host.account == login.account }
    expectUpdating(host)
    try await waitUntil { channel.pending != nil }
    channel.events.continuation.yield(.host(login))
    try await channel.reply()
    try await waitUntil { host.idle }
    login.name = "New name"
    channel.events.continuation.yield(.host(login))
    try await waitUntil { host.info.name == login.name }
    #expect(host.idle)
    login.addresses = [DirectAddress(host: "example.local", port: 42)]
    channel.events.continuation.yield(.host(login))
    try await waitUntil { host.directAddresses == login.addresses }
    #expect(host.idle)
    #expect(channel.cursors == [0, 0])
    #expect(host.board.liveTask("t") != nil)
  }

  @Test(arguments: [HostListGap?.none, .whole, .part])
  func loginSupersedesOutstandingList(_ old: HostListGap?) async throws {
    let host = start()
    try await waitUntil { channel.pending != nil }
    var login = known
    login.account = "user"
    channel.events.continuation.yield(.host(login))
    try await waitUntil { host.account == login.account }
    try await channel.reply(old)
    try await waitUntil { channel.pending != nil }
    expectUpdating(host)
    #expect(host.gaps.isEmpty)
    try await channel.reply()
    try await waitUntil { host.idle }
    #expect(channel.cursors == [0, 0])
    #expect(host.board.live)
  }

  @Test func supersededFailureDoesNotOfferRetry() async throws {
    let host = try await liveHost()
    channel.events.continuation.yield(.resync(sessionId: nil, seq: nil))
    try await waitUntil { channel.pending != nil }
    var login = known
    login.account = "user"
    channel.events.continuation.yield(.host(login))
    try await waitUntil { host.account == login.account }
    try await channel.reply(.whole)
    try await waitUntil { channel.pending != nil }
    #expect(host.gaps.isEmpty)
    expectUpdating(host)
    try await channel.reply()
    try await waitUntil { host.idle }
    #expect(channel.cursors == [0, 0, 0])
    #expect(host.board.live)
  }

  @Test func deltaCannotReplaceInvalidatedList() async throws {
    let host = try await liveHost(visible: false)
    channel.events.continuation.yield(.resync(sessionId: nil, seq: nil))
    try await channel.reply(full: false)
    try await waitUntil { host.idle }
    #expect(host.gaps[.sessions] == .whole)
    expectUpdating(host)
    host.retry()
    try await channel.reply()
    try await waitUntil { host.idle }
    #expect(channel.cursors == [0, 0, 0])
    #expect(host.gaps.isEmpty)
    #expect(host.board.live)
  }

  @Test(arguments: [HostListGap.whole, .part], [true, false])
  func retryAfterExhaustion(gap: HostListGap, switchSession: Bool) async throws {
    let host = try await liveHost(visible: false)
    let a = SessionModel(host: host, id: "A")
    let screen = UUID()
    await a.appear(screen)
    channel.events.continuation.yield(.resync(sessionId: nil, seq: nil))
    for _ in 0..<4 {
      try await waitUntil { channel.pending != nil }
      expectUpdating(host)
      try await channel.reply(gap)
    }
    try await waitUntil { host.idle }
    #expect(host.gaps[.sessions] == gap)
    #expect(channel.cursors == [0, 0, 0, 0, 0])
    let b = SessionModel(host: host, id: "B")
    if switchSession {
      b.prefetch()
      #expect(host.idle)
      a.disappear(screen)
      #expect(host.screens.sessionIds == ["B"])
      #expect(host.idle)
      await b.appear(screen)
      #expect(b.tapClaim == nil)
    } else {
      host.retry()
      host.retry()
    }
    try await waitUntil { channel.pending != nil }
    expectUpdating(host)
    try await channel.reply()
    try await waitUntil { host.idle }
    if switchSession {
      a.prefetch()
      b.disappear(screen)
      await a.appear(screen)
      #expect(host.screens.sessionIds == ["A"])
      #expect(host.idle)
    }
    #expect(channel.cursors == [0, 0, 0, 0, 0, 0])
    #expect(host.gaps.isEmpty)
    #expect(host.board.liveTask("t") != nil)
  }
}

// The script adds the app methods to these fixtures. The connection and session snapshot
// stay live throughout, so only the list can gate actions.
extension KnownHost {
  var info: HostInfo { HostInfo(id: id, name: name, kind: .desktop) }
}

extension ConnectionState {
  var isConnected: Bool { self == .connected }
}

final class HostModel {
  let client: HostClient
  let screens: SessionScreens
  var info: HostInfo
  var id: String { info.id }
  var deletedSessions = Set<String>()
  var cache = HostCache() { didSet { publish() } }
  var boardListReady = false
  var gaps: [HostList: HostListGap] = [:]
  var connectionRecovery = HostConnectionRecovery()
  var state: ConnectionState { connectionRecovery.displayedState }
  var task, reloadTask, sessionsRefreshTask, boardListRetry: Task<Void, Never>?
  var boardListRecovery = BoardListRecovery()
  var sessionsRefreshPending = false, sessionsRefreshForceFull = false
  var readingLists = false, hasLiveSessionSync = false, hasLiveBotsSync = false, hasCompleteAgentList = false
  var botListFailed = false
  var botsLoadedLive: Bool { state.isConnected && hasLiveBotsSync && gaps[.bots] == nil }
  var reportsRunState = false, triedAgain = false
  var account, refusedAccount, relayId: String?
  var directAddresses: [DirectAddress] = []
  var knownRelay: HostRelay?
  var relayRoutePreference = RelayRoutePreference.follow
  var cachedAt, nextTry, previousShareAgents: Date?
  var recentSessions: [String] = []
  var sessionModels: [String: SessionModel] = [:]
  static let keptThreads = 5
  let features: Set<String> = [sessionListDeltaFeature]
  let welcomeGeneration = 1
  weak var app: AlertApp?
  let readAhead: HostModel? = nil
  let remote: RemoteChannel? = nil, closing: ClosingReason? = nil, ownRelayEndpoint: OwnRelayEndpoint? = nil
  let isOffline = false, isRestartingForUpdate = false, needsSessionAccountPick = false
  var arrival = HostArrival()

  init(info: HostInfo, channel: BoardChannel) {
    self.info = info
    client = HostClient(channel: channel)
    screens = SessionScreens(client: client)
  }

  func loadInitialLists() {
    startReload(generation: connectionRecovery.channelStateChanged(.connected, resuming: false)!)
  }

  var idle: Bool { reloadTask == nil && sessionsRefreshTask == nil && boardListRetry == nil }
  var board: SessionBoardWork {
    SessionBoardWork(
      id: screens.sessionIds.first ?? "A", summaries: cache.summaries,
      index: HomeTreeBuilder.build(summaries: cache.summaries, tasks: [:], projects: []).index,
      tasks: [BackgroundTask(id: "t", kind: "shell", title: "Build", status: .running, startedAt: 1)],
      connected: state.isConnected, loaded: boardListReady, listGap: gaps[.sessions] != nil)
  }

  func reopenScreens(generation: Int) async {}
  func scheduleReleaseThreads() {}
  func refreshBotsAfterWelcome() {}
  func readResumedSettings() {}
  func synced() {}
  func saveLists() {}
  func deleteSavedThreads(of: Set<String>) {}
  func discardDrafts(of: Set<String>) {}
  func forgetPictures(of: Set<String>, explicitlyRemoved: Set<String>) {}
}

final class SessionModel {
  let host: HostModel
  let id: String
  var tapClaim: UUID?
  var choosingAgent = false

  init(host: HostModel, id: String) {
    self.host = host
    self.id = id
  }
  func load() async {}
  func cancelSnapshotRetry() {}
  func receive(_ run: [PatchBatch]) {}
  func resync(through: Int? = nil) {}
}
