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
}

final class NotificationsModel {
  static let shared = NotificationsModel()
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

private func list(_ items: [AgentInboxItem]) throws -> JSONValue {
  ["items": try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(items))]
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
