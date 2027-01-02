import Foundation
import Observation
import Testing
import YuyuKit
import os

@main struct InboxSyncTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

extension ConnectionState {
  var isConnected: Bool { self == .connected }
}

@MainActor final class HostModel: HostChannel {
  let id: String
  var state = ConnectionState.connected
  var welcomeGeneration = 1
  lazy var client = HostClient(channel: self)
  var clock: HostClock { client.clock }
  var pages = 0
  var page: (Int) throws -> JSONValue = { _ in ["items": []] }

  init(_ id: String) { self.id = id }
  func words(for error: any Error) -> String? { nil }
  func readLaterClock() {}

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try #require(method == "agentInbox.list")
    pages += 1
    return try page(pages)
  }
}

@Observable final class AppModel {
  var hosts: [HostModel] = []
  let agentInbox = AgentInboxStore()
  enum Tab { case home }
  enum Route: Equatable { case inboxDetail(InboxDetailRoute) }
  var paths: [Tab: [Route]] = [:]
  var opened: [String] = []
  let usesSplitSelection = false
  final class Owner { let isCurrent = true }
  final class Account { var pairingAccount = Owner() }
  let account = Account()
  let knownHosts = NSObject()
  func pairedBotHomeHost(_ id: String) -> HostModel? { hosts.first { $0.id == id } }
  func replaceTop(_ route: Route) { paths[.home] = [route] }
  func openExternalSession(hostId: String, sessionId: String, regular: Bool, revealRequestId: String?) {
    opened.append(sessionId)
    paths[.home] = []
  }
}

final class InboxDetailPage {
  let app: AppModel
  var current: InboxDetailRoute
  var isPageVisible = false
  var pendingSource: (owner: AppModel.Owner, store: NSObject, host: HostModel)?
  var loadingRoute: InboxDetailRoute?
  var resolvedThread: InboxSenderThread? { app.agentInbox.state.detail(for: current)?.thread }

  init(_ app: AppModel, _ route: InboxDetailRoute) {
    self.app = app
    current = route
    app.paths[.home] = [.inboxDetail(route)]
  }

  func run() async {
    if !isPageVisible { appear() }
    await load()
    changed(pendingDestination)
  }
}

final class NotificationsModel {
  static let shared = NotificationsModel()
  var signers: [String: HostModel] = [:]
  func host(signedAs key: String) -> HostModel? { signers[key] }
  var passes = 0
  func keepPushHosts() { passes += 1 }
  func clearMessageNotifications(hostId: String, matching: InboxReadNotifications) async {}
  func waitForPass(_ expected: Int) async throws {
    let limit = ContinuousClock.now + .seconds(2)
    while passes < expected && ContinuousClock.now < limit { await Task.yield() }
    try #require(passes == expected)
  }
}

@MainActor class StoreFixture {
  init() {}
  var time = 0.0
  var wake: (@MainActor () -> Void)?
  var deadline: Double?
  lazy var deferrals = InboxDeferralClock(now: { self.time }) { delay, wake in
    self.deadline = self.time + delay
    self.wake = wake
    return {
      self.deadline = nil; self.wake = nil
    }
  }
  var errors = [String: String]()
  var lastRemovals = [String: AgentInboxRemoveSenderResult]()
  var sentReplies = [String: String]()
  var drafts = [InboxDetailRoute: String]()
  func owns(_ host: HostModel) -> Bool { true }
  var defaults: UserDefaults?
  var account = "one"
  var sent: [String] = []
  func offlineReads(_ id: String) -> InboxReadCache? {
    defaults.map { InboxReadCache(site: "site", account: account, hostId: id, defaults: $0) }
  }
  func sendRead(host: HostModel, item: AgentInboxItem, unread: Bool) {
    sent.append("\(host.id)/\(item.id)/\(unread)")
  }
}

private func message(_ id: String, later: Double? = nil, unread: Bool = false) -> AgentInboxItem {
  AgentInboxItem(
    id: id, sessionId: "s", kind: later == nil ? .report : .handOff, renderKind: .report, title: id, taskTitle: "Task",
    createdAt: id == "a" ? 1 : 2, updatedAt: 3, unread: unread, laterAt: later)
}

private func list(_ items: [AgentInboxItem], more: Bool = false) throws -> JSONValue {
  [
    "items": try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(items)),
    "nextCursor": more ? "next" : .null,
  ]
}

@Test(arguments: [300_000.0, -300_000.0], [true, false])
func newClockSampleReschedulesOnlyItsInbox(offset: Double, listFirst: Bool) async throws {
  // 11:00 in Singapore and a spring daylight saving transition in New York.
  for stamp in ["2026-03-08T11:00:00+08:00", "2026-03-08T03:00:00-04:00"] {
    let due = try #require(ISO8601DateFormatter().date(from: stamp)).timeIntervalSince1970 * 1000
    let app = AppModel()
    let mac = HostModel("mac")
    let pc = HostModel("pc")
    app.hosts = [mac, pc]
    let store = app.agentInbox
    store.time = due - 600_000
    let a = message("a", later: due - offset)
    let b = message("b")
    mac.page = { _ in try list(listFirst ? [a, b] : [b]) }
    pc.page = { _ in try list([message("c", later: due + 600_000)]) }
    let observer = NotificationsModel()
    let follow = Task { await observer.followClocks(app) }
    defer { follow.cancel() }
    try await observer.waitForPass(1)
    if listFirst { await store.refresh(hosts: app.hosts) }
    mac.clock.read(hostNow: store.time - offset, at: Date(timeIntervalSince1970: store.time / 1000))
    try await observer.waitForPass(2)
    if !listFirst { await store.refresh(hosts: app.hosts) }
    if !listFirst { store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(item: a)) }
    let row = try #require(store.state.senderThread(hostId: mac.id, sender: a.resolvedSender))
    #expect(store.deadline == due)
    #expect(store.state.tabDot(nowMs: due - 1000) == .none)
    #expect(row.inboxRoute(nowMs: due - 1000) == row.messageRoute(for: b))
    #expect(row.indicator(nowMs: due - 1000) == .none)
    let wake = try #require(store.wake)
    store.time = due
    wake()
    #expect(store.state.tabDot(nowMs: store.deferrals.nowMs) == .waiting)
    #expect(row.indicator(nowMs: store.deferrals.nowMs) == .waiting)
    #expect(row.inboxRoute(nowMs: store.deferrals.nowMs) == row.messageRoute(for: a))
    #expect(store.deadline == due + 600_000)
    #expect(mac.pages == 1 && pc.pages == 1)
    app.hosts = [HostModel("mac"), pc]
    try await observer.waitForPass(3)
    #expect(store.state.clockOffsets[mac.id, default: 0] == 0)
    app.hosts = [pc]
    store.removeHost(mac.id)
    try await observer.waitForPass(4)
    mac.clock.read(hostNow: due, at: Date(timeIntervalSince1970: due / 1000))
    #expect(store.state.clockOffsets[mac.id] == nil)
  }
}

extension AgentInboxStore {
  fileprivate func readOffline(_ item: AgentInboxItem, on host: HostModel) {
    let snapshot = ScopedAgentInboxItem(hostId: host.id, item: item)
    applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: item))
    state.markRead(snapshot)
    state.deferRead(snapshot, offline: offlineReads(host.id))
  }
}

@Test(arguments: [true, false], [true, false])
func manualUnreadCancelsOnlyItsSavedRead(listFailed: Bool, replyFirst: Bool) async throws {
  let suite = UUID().uuidString
  let disk = try #require(UserDefaults(suiteName: suite))
  defer { disk.removePersistentDomain(forName: suite) }
  let mac = HostModel("mac")
  let pc = HostModel("pc")
  let a = message("a", unread: true)
  let b = message("b", unread: true)
  let store = AgentInboxStore()
  store.defaults = disk
  store.readOffline(a, on: mac)
  store.readOffline(b, on: mac)
  store.readOffline(a, on: pc)
  let other = AgentInboxStore()
  other.defaults = disk
  other.account = "two"
  other.readOffline(a, on: mac)
  let current = try #require(store.state.items["mac/a"]?.item)
  // An unchanged unread broadcast is not an explicit user action.
  store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(item: b))
  func acceptReply() { store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(item: a)) }
  func markUnread() {
    store.markRead(host: mac, item: current, unread: true)
    if replyFirst { acceptReply() }
  }
  if listFailed {
    mac.page = { _ in throw URLError(.timedOut) }
    await store.refresh(hosts: [mac])
    markUnread()
  }
  mac.page = { _ in
    if !listFailed { markUnread() }
    return try list([a, b])
  }
  await store.refresh(hosts: [mac])
  if !replyFirst { acceptReply() }
  #expect(store.sent.sorted() == ["mac/a/true", "mac/b/false"])
  #expect(store.state.items["mac/a"]?.item == a)

  let restart = AgentInboxStore()
  restart.defaults = disk
  mac.page = { _ in try list([a, b]) }
  pc.page = { _ in try list([a]) }
  await restart.refresh(hosts: [mac, pc])
  #expect(restart.sent.sorted() == ["mac/b/false", "pc/a/false"])
  #expect(restart.state.items["mac/a"]?.item == a)
  await other.refresh(hosts: [mac])
  #expect(other.sent == ["mac/a/false"])
}

@Test(arguments: [1, 2], ["failure", "left", "resumed", "found", "absent", "offline", "switched", "dropped"])
func coldTapResolvesAfterListOrFailure(page: Int, scenario: String) async throws {
  let app = AppModel()
  let mac = HostModel("mac")
  app.hosts = [mac]
  let key = UUID().uuidString
  NotificationsModel.shared.signers[key] = mac
  defer { NotificationsModel.shared.signers[key] = nil }
  let tap = PushNotice(host: key, hostName: "Mac", tag: "s", kind: .turnEnded, sessionId: "s", inboxItemId: "a")
  let route = try #require(tap.inboxRoute(on: mac.id, in: app.agentInbox.state))
  let detail = InboxDetailPage(app, route)
  var a = message("a", unread: true)
  a.autoArchiveSummary = true
  let b = message("b", unread: true)
  mac.page = { number in
    if number < page { return try list([b], more: true) }
    switch scenario {
    case "found": return try list([a])
    case "absent": return try list([])
    case "resumed":
      if number > page { return try list([a]) }
      mac.welcomeGeneration += 1
    case "offline": mac.state = .reconnecting
    case "dropped": mac.state = .unreachable
    case "left":
      app.paths[.home] = []
      detail.isPageVisible = false
    case "switched": app.account.pairingAccount = AppModel.Owner()
    default: break
    }
    throw URLError(.timedOut)
  }
  await detail.run()
  #expect(detail.loadingRoute == nil)
  #expect(mac.pages == (scenario == "resumed" ? page + 1 : page))
  if scenario == "failure" || scenario == "absent" || scenario == "dropped" {
    #expect(app.opened == ["s"])
    #expect(app.paths[.home]?.isEmpty == true)
  } else {
    #expect(app.opened.isEmpty)
  }
  if scenario == "found" || scenario == "resumed" {
    #expect(app.paths[.home] == [.inboxDetail(.message(hostId: mac.id, itemId: "a", sessionId: "s"))])
  }
  if ["failure", "left", "offline", "dropped"].contains(scenario) {
    #expect(!app.agentInbox.state.loadedHosts.contains(mac.id))
    mac.state = .connected
    mac.page = { _ in try list([a, b]) }
    if scenario == "offline" {
      await detail.run()
      #expect(app.paths[.home] == [.inboxDetail(.message(hostId: mac.id, itemId: "a", sessionId: "s"))])
    } else {
      await app.agentInbox.refresh(hosts: [mac])
      detail.changed(tap.inboxRoute(on: mac.id, in: app.agentInbox.state))
      #expect(app.paths[.home]?.isEmpty == true)
      #expect(app.agentInbox.state.items["mac/b"]?.item.unread == true)
      #expect(app.agentInbox.sent.isEmpty)
    }
  }
}

@Test(arguments: ["offline", "unreachable", "connecting", "lost", "left", "switched", "unpaired", "unsigned"])
func coldTapUsesOriginalSessionOnlyWhileSelected(scenario: String) async throws {
  let app = AppModel()
  let mac = HostModel("mac")
  app.hosts = [mac]
  let key = UUID().uuidString
  NotificationsModel.shared.signers[key] = mac
  defer { NotificationsModel.shared.signers[key] = nil }
  let tap = PushNotice(host: key, hostName: "Mac", tag: "s", kind: .turnEnded, sessionId: "s", inboxItemId: "a")
  let route = try #require(tap.inboxRoute(on: mac.id, in: app.agentInbox.state))
  let detail = InboxDetailPage(app, route)
  switch scenario {
  case "offline": mac.state = .hostOffline(since: nil)
  case "unreachable": mac.state = .unreachable
  default: mac.state = .connecting
  }
  await detail.run()
  #expect(mac.pages == 0)
  if scenario == "offline" || scenario == "unreachable" {
    #expect(app.opened == ["s"])
    return
  }
  #expect(app.opened.isEmpty)
  if scenario == "connecting" { return }
  switch scenario {
  case "left": app.paths[.home] = []
  case "switched": app.account.pairingAccount = AppModel.Owner()
  case "unpaired": app.hosts = []
  case "unsigned": NotificationsModel.shared.signers[key] = nil
  default: break
  }
  mac.state = .hostOffline(since: nil)
  await detail.run()
  #expect(app.opened == (scenario == "lost" ? ["s"] : []))
  #expect(app.agentInbox.sent.isEmpty)
}

@Test(arguments: ["before", "between", "after"], [true, false])
func inboxChangesInvalidateOnlyInFlightPages(order: String, removed: Bool) async {
  let store = AgentInboxStore()
  let mac = HostModel("mac")
  let pc = HostModel("pc")
  let a = message("a", unread: true)
  let b = message("b", unread: true)
  let other = message("other", unread: true)
  let updated = removed ? [b] : [message("a"), b]
  func change() {
    let event = removed ? AgentInboxChangedEvent(removedId: "a") : AgentInboxChangedEvent(allRead: true)
    store.applyEvent(hostId: mac.id, event: event)
    store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(item: b))
  }
  if order == "before" { change() }
  pc.page = { _ in try list([other]) }
  mac.page = { number in
    switch number {
    case 1: return try list(order == "before" ? updated : [a], more: true)
    case 2:
      // Hold page two until both changes have reached the store.
      if order == "between" { change() }
      return try list([message("old")])
    case 3:
      #expect(store.state.items["mac/a"] == nil)
      #expect(store.state.items["mac/old"] == nil)
      return try list(updated, more: true)
    case 4: return try list([message("new")])
    default: throw URLError(.badServerResponse)
    }
  }
  await store.refresh(hosts: [mac, pc])
  if order == "after" { change() }
  #expect(mac.pages == (order == "between" ? 4 : 2))
  #expect(pc.pages == 1)
  #expect(store.state.items["pc/other"]?.item == other)
  #expect(store.state.items["mac/a"]?.item == (removed ? nil : message("a")))
  #expect(store.state.items["mac/b"]?.item == b)
  if order == "between" {
    #expect(store.state.items["mac/old"] == nil)
    #expect(store.state.items["mac/new"] != nil)
  }
}

@Test(arguments: [true, false])
func failedReplacementKeepsUnnumberedAlert(previousList: Bool) async {
  let store = AgentInboxStore()
  let mac = HostModel("mac")
  let a = message("a", unread: true)
  let alert = PushNotice(host: "key", hostName: "Mac", tag: "s", kind: .routineEnded, sessionId: "s")
  if previousList {
    mac.page = { _ in try list([a]) }
    await store.refresh(hosts: [mac])
  } else {
    store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(item: message("seen")))
  }
  let start = mac.pages
  mac.page = { number in
    switch number - start {
    case 1: return try list([a], more: true)
    case 2:
      store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(allRead: true))
      store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(removedId: "other"))
      return try list([])
    case 3: return try list([message("a")], more: true)
    default: throw URLError(.timedOut)
    }
  }
  await store.refresh(hosts: [mac])
  #expect(mac.pages == start + 4)
  #expect(!store.state.loadedHosts.contains(mac.id))
  #expect(store.state.hasDeferredReads(hostId: mac.id))
  #expect(!store.state.canClearNotification(alert, hostId: mac.id))
  #expect(store.state.items["mac/a"]?.item.unread != true)
  mac.page = { _ in try list([message("a"), message("b", unread: true)]) }
  await store.refresh(hosts: [mac])
  #expect(store.state.loadedHosts.contains(mac.id))
  #expect(!store.state.canClearNotification(alert, hostId: mac.id))
  #expect(!store.state.hasDeferredReads(hostId: mac.id))
}

@Test(arguments: [true, false])
func invalidatedListRetriesOncePerConnection(reconnect: Bool) async {
  let store = AgentInboxStore()
  let mac = HostModel("mac")
  let b = message("b", unread: true)
  mac.page = { number in
    switch number {
    case 1: store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(allRead: true))
    case 2:
      if reconnect { mac.welcomeGeneration += 1 }
      store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(removedId: "a"))
    case 3: store.applyEvent(hostId: mac.id, event: AgentInboxChangedEvent(allRead: true))
    default: return try list([b])
    }
    return try list([message("a", unread: true)])
  }
  await store.refresh(hosts: [mac])
  #expect(mac.pages == (reconnect ? 4 : 2))
  #expect(store.state.loadedHosts.contains(mac.id) == reconnect)
  #expect(store.state.items["mac/a"] == nil)
  if !reconnect {
    mac.page = { _ in try list([b]) }
    await store.refresh(hosts: [mac])
    #expect(mac.pages == 3)
  }
  #expect(store.state.items["mac/b"]?.item == b)
}

@Test(arguments: ["loaded", "failed", "cancelled"])
func detailRefreshFollowsFullReloadUntilSettled(_ outcome: String) async {
  final class TaskBox { var task: Task<AgentInboxStore.ListResult, Never>? }
  let store = AgentInboxStore()
  let mac = HostModel("mac")
  let item = message("a", unread: true)
  let box = TaskBox()
  mac.page = { number in
    if number == 1 {
      if outcome == "cancelled" { box.task?.cancel() }
      store.beginFullReload(on: mac)
      return try list([item])
    }
    if outcome == "failed" { throw URLError(.timedOut) }
    return try list([item])
  }
  let waiting = Task { await store.refreshForDetail(on: mac) }
  box.task = waiting
  let result = await waiting.value
  switch outcome {
  case "loaded":
    #expect(result == .loaded && mac.pages == 2)
    #expect(store.state.items["mac/a"]?.item == item)
  case "failed":
    #expect(result == .failed && mac.pages == 2)
  default:
    #expect(result == .cancelled && mac.pages == 1)
  }
}
