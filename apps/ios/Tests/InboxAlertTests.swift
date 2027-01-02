import Foundation
import Testing
import YuyuKit

// board-list.sh compiles these tests with the app's list and notification entry points.
extension HostModel {
  fileprivate func accept(_ list: SessionListDelta, token: SessionsSyncToken, unread: [String] = []) -> Bool {
    let sync = SessionListSync(delta: list, sessions: list.changed, runState: false, unread: unread)
    return applySessionList(sync, token: token, clearPrepared: true)
  }
}

extension BoardListReads {
  @Test(arguments: [PushNotice.Kind.turnEnded, .error], [true, false])
  func sessionDeletionSurvivesInterruptedReload(kind: PushNotice.Kind, previouslyListed: Bool) async throws {
    let host = try await liveHost(visible: false)
    let id = previouslyListed ? "A" : "new"
    var session = try #require(host.cache.summaries["A"])
    session.id = id
    session.attention = .unread
    let other = HostModel(info: HostInfo(id: "other", name: "Other", kind: .desktop), channel: BoardChannel())
    other.cache.apply(.sessionSummary(session))
    let inbox = AgentInboxReducerState()
    let alert = PushNotice(host: "signer", hostName: "Mac", tag: id, kind: kind, sessionId: id)
    func clears(_ alert: PushNotice, on computer: HostModel) -> Bool {
      inbox.canClearNotification(
        alert, hostId: computer.id, attention: computer.cache.summaries[id]?.attention,
        deletedSessions: computer.deletedSessions)
    }
    if previouslyListed { host.cache.apply(.sessionSummary(session)) }
    let stale = host.cache.beginSessionsSync(supportsDelta: true)
    let partial = host.cache.beginSessionsSync(supportsDelta: true)
    let removal = SessionListDelta(
      revision: 3, full: previouslyListed, changed: [], removed: previouslyListed ? [] : [id])
    #expect(!host.accept(removal, token: stale))
    let gap = SessionListDelta(revision: 2, full: true, changed: [], removed: [])
    #expect(host.accept(gap, token: partial, unread: [id]))
    #expect(!host.deletedSessions.contains(id))
    #expect(!clears(alert, on: host))

    let current = host.cache.beginSessionsSync(supportsDelta: true)
    #expect(current.since == 2)
    #expect(host.accept(removal, token: current))
    #expect(host.deletedSessions.contains(id))
    #expect(other.deletedSessions.isEmpty)
    #expect(clears(alert, on: host))
    // Disconnect before the other lists return. The next list has no removal to report.
    host.cache.markSessionsNeedSync()
    let next = host.cache.beginSessionsSync(supportsDelta: true)
    #expect(host.accept(SessionListDelta(revision: 4, full: true, changed: [], removed: []), token: next))
    #expect(clears(alert, on: host))
    #expect(!clears(alert, on: other))
    #expect(!clears(alert.unanswered(typed: "Draft"), on: host))
    var numbered = alert
    numbered.inboxItemId = "A"
    #expect(!clears(numbered, on: host))
    var routine = alert
    routine.kind = .routineEnded
    #expect(!clears(routine, on: host))
    host.cache.apply(.sessionSummary(session))
    #expect(!clears(alert, on: host))
  }

  @Test(.serialized, arguments: ["idle", "unread", "other", "unpaired", "repaired"], [true, false])
  func notificationQueryAcrossRetry(scenario: String, listFirst: Bool) async throws {
    let host = try await liveHost(visible: false)
    var pairing = known
    pairing.signingKey = Data(repeating: 2, count: 32)
    let signer = try #require(pairing.signingId)
    let app = AlertApp(pairing: pairing, host: host)
    host.app = app
    let notifications = NotificationsModel(app: app)
    let store = app.agentInbox
    let cutoff = Date(timeIntervalSince1970: 100)
    var a = AgentInboxItem(
      id: "a", sessionId: "s", kind: .report, renderKind: .report, title: "A", taskTitle: "Task",
      createdAt: 10, updatedAt: 10, unread: true)
    var b = a
    b.id = "b"
    b.title = "B"
    store.state.applyList(hostId: host.id, items: [a])
    let event = store.state.applyHostEvent(
      hostId: host.id, event: AgentInboxChangedEvent(allRead: true), through: cutoff)
    let batch = try #require(event)
    a.unread = false
    func mergeList() -> InboxReadNotifications {
      let before = store.state
      store.state.applyList(hostId: host.id, items: scenario == "unread" ? [a, b] : [a])
      return store.state.confirmedNotifications(hostId: host.id, since: before)
    }

    let alert = PushNotice(host: signer, hostName: "Mac", tag: "s", kind: .routineEnded, sessionId: "s")
    var numbered = alert
    numbered.inboxItemId = a.id
    var foreign = alert
    foreign.host = "other"
    let center = UNUserNotificationCenter()
    UNUserNotificationCenter.instance = center
    center.delivered = [
      Alert("old", alert, cutoff.addingTimeInterval(-1)), Alert("late", alert, cutoff.addingTimeInterval(1)),
      Alert("numbered", numbered, cutoff), Alert("foreign", foreign, cutoff),
    ]
    let query = Task { await notifications.clearMessageNotifications(hostId: host.id, matching: batch) }
    defer { center.release() }
    try await waitUntil { center.pending != nil }
    let generation = host.connectionRecovery.reloadGeneration
    host.connectionRecovery.reloadFailed(generation: generation)
    host.retry()
    #expect(!store.state.loadedHosts.contains(host.id))
    try await channel.reply()
    try await waitUntil { host.idle }
    switch scenario {
    case "other":
      app.paired = HostModel(info: HostInfo(id: "other", name: "Other", kind: .desktop), channel: BoardChannel())
    case "unpaired": app.paired = nil
    case "repaired": app.paired = HostModel(info: pairing.info, channel: BoardChannel())
    default: break
    }
    if listFirst { #expect(mergeList().isEmpty) }
    center.release()
    await query.value
    let paired = scenario == "idle" || scenario == "unread"
    if !listFirst {
      #expect(center.removed == (paired ? ["numbered"] : []))
      let deferred = mergeList()
      #expect(deferred.isEmpty == (scenario != "idle"))
      if !deferred.isEmpty { await notifications.clearMessageNotifications(hostId: host.id, matching: deferred) }
    }
    var expected = paired ? ["numbered"] : []
    if scenario == "idle" { expected.append("old") }
    #expect(center.removed.sorted() == expected)
    #expect(mergeList().isEmpty)
  }
}

final class AgentInboxStore {
  var state = AgentInboxReducerState()
  func beginFullReload(on host: HostModel) { state.beginFullReload(hostId: host.id) }
}

final class AlertApp {
  struct Pairings { var hosts: [KnownHost] }
  let agentInbox = AgentInboxStore()
  let foreground = true
  let knownHosts: Pairings
  var paired: HostModel?

  init(pairing: KnownHost, host: HostModel) {
    knownHosts = Pairings(hosts: [pairing])
    paired = host
  }

  func syncOwnRelays() {}
}

private struct Alert {
  let identifier: String
  let content: PushNotice
  let date: Date
  var request: Self { self }

  init(_ id: String, _ notice: PushNotice, _ date: Date) {
    identifier = id
    content = notice
    self.date = date
  }
}

private final class UNUserNotificationCenter {
  static var instance = UNUserNotificationCenter()
  static func current() -> UNUserNotificationCenter { instance }
  var delivered: [Alert] = []
  var removed: [String] = []
  var pending: CheckedContinuation<Void, Never>?
  private var held = true

  func deliveredNotifications() async -> [Alert] {
    if held { await withCheckedContinuation { pending = $0 } }
    return delivered
  }

  func release() {
    held = false
    pending?.resume()
    pending = nil
  }

  func removeDeliveredNotifications(withIdentifiers ids: [String]) { removed += ids }
}

private struct PushOpener { static func shared() -> Self { Self() } }

private final class NotificationsModel {
  let app: AlertApp?
  init(app: AlertApp) { self.app = app }
  func host(signedAs id: String) -> HostModel? {
    guard app?.knownHosts.hosts.first?.signingId == id else { return nil }
    return app?.paired
  }
  static func notice(of content: PushNotice, opener: PushOpener) -> PushNotice? { content }
}
