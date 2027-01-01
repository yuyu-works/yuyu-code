import Foundation
import Testing

@testable import YuyuKit

struct InboxNotificationTests {
  private let first = AgentInboxItem(
    id: "one", sessionId: "same", kind: .handOff, renderKind: .question, title: "Choose a version", taskTitle: "Task",
    createdAt: 20, updatedAt: 20, unread: true)
  private let second = AgentInboxItem(
    id: "two", sessionId: "same", kind: .report, renderKind: .report, title: "Build results", taskTitle: "Task",
    createdAt: 10, updatedAt: 10, unread: true)
  private let cutoff = Date(timeIntervalSince1970: 100)

  private func notice(_ id: String?, kind: PushNotice.Kind = .turnEnded) -> PushNotice {
    PushNotice(
      host: "signer", hostName: "Mac", tag: "same", kind: kind, sessionId: "same", inboxItemId: id)
  }

  private var routine: PushNotice { notice(nil, kind: .routineEnded) }

  @Test func coldTapWaitsForItsOwnListBeforeOpeningTheSession() throws {
    let tap = notice(second.id)
    var state = AgentInboxReducerState()
    var summary = second
    summary.autoArchiveSummary = true
    state.applyList(hostId: "other", items: [summary])
    let route = try #require(tap.inboxRoute(on: "mac", in: state))
    #expect(state.detail(for: route) == nil)
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: first))
    #expect(tap.inboxRoute(on: "mac", in: state) == route)
    state.applyList(hostId: "mac", items: [first, summary])
    let ready = try #require(tap.inboxRoute(on: "mac", in: state))
    let detail = try #require(state.detail(for: ready))
    var tracker = InboxDetailReadTracker()
    let reads = tracker.automaticReads(thread: detail.thread, isPageVisible: true, isAppForeground: true)
    #expect(reads.map(\.item.id) == [second.id])
    state.applyList(hostId: "mac", items: [first])
    #expect(tap.inboxRoute(on: "mac", in: state) == nil)
    state.applyList(hostId: "mac", items: [second])
    #expect(tap.inboxRoute(on: "mac", in: state) == nil)
    summary.sessionId = "different"
    state.applyList(hostId: "mac", items: [summary])
    #expect(tap.inboxRoute(on: "mac", in: state) == nil)
  }

  @Test func lastConfirmedReadClearsOnlyOlderRoutineNotificationsInItsSession() throws {
    var state = AgentInboxReducerState()
    var unrelated = second
    unrelated.sessionId = "elsewhere"
    state.applyList(hostId: "mac", items: [first, unrelated])
    state.applyList(hostId: "other", items: [second])
    var read = first
    read.unread = false
    let event = AgentInboxChangedEvent(item: read)
    let change = state.applyHostEvent(hostId: "mac", event: event, through: cutoff)
    let scope = try #require(change)
    var old = routine
    #expect(scope.includes(old, signingId: "signer", deliveredAt: cutoff))
    #expect(!scope.includes(old, signingId: "other", deliveredAt: cutoff))
    #expect(!scope.includes(old, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
    #expect(!scope.includes(old.unanswered(typed: "Draft"), signingId: "signer", deliveredAt: cutoff))
    #expect(!scope.includes(old.unanswered(gone: true), signingId: "signer", deliveredAt: cutoff))
    old.kind = .permission
    #expect(!scope.includes(old, signingId: "signer", deliveredAt: cutoff))
    old.kind = .routineEnded
    old.sessionId = "elsewhere"
    #expect(!scope.includes(old, signingId: "signer", deliveredAt: cutoff))
    let echo = state.applyHostEvent(hostId: "mac", event: event, through: cutoff.addingTimeInterval(5))
    #expect(echo?.includes(routine, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)) != true)
  }

  @Test func pendingSiblingBlocksLegacyCleanupUntilItsOwnConfirmation() throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first, second])
    for item in [first, second] {
      state.markRead(ScopedAgentInboxItem(hostId: "mac", item: item), senderReadThrough: cutoff)
    }
    let late = cutoff.addingTimeInterval(30)
    for item in [second, first] {
      var read = item
      read.unread = false
      let event = AgentInboxChangedEvent(item: read)
      let change = state.applyHostEvent(hostId: "mac", event: event, through: late)
      let scope = try #require(change)
      #expect(scope.includes(notice(item.id), signingId: "signer", deliveredAt: cutoff))
      #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff) == (item.id == first.id))
      #expect(!scope.includes(routine, signingId: "signer", deliveredAt: late))
    }
  }

  @Test func restartReplaysOnlyTheOriginalOfflineRead() throws {
    let suite = "offline-inbox-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    func disk(_ account: String? = "alice", _ host: String = "mac", site: String = "home") -> InboxReadCache {
      InboxReadCache(site: site, account: account, hostId: host, defaults: defaults)
    }
    let tap = ScopedAgentInboxItem(hostId: "mac", item: first)
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first, second])
    state.markRead(tap, through: cutoff)
    state.deferRead(tap, offline: disk())
    #expect(disk(nil).isEmpty && disk("bob").isEmpty && disk("alice", "pc").isEmpty && disk(site: "work").isEmpty)
    state.clearPendingReads(hostId: "mac")
    state = AgentInboxReducerState()
    let list = AgentInboxListResponse(items: [first, second])
    state.applyRefresh(hostId: "mac", response: list, since: state, offline: disk())
    let retry = state.takeDeferredReads(hostId: "mac")
    #expect(retry == [first])
    #expect(state.unreadItems().map(\.item) == [second])
    #expect(state.pendingReadDates(hostId: "mac", item: first)?.through == cutoff)
    #expect(!disk().isEmpty)
    state.applyRefresh(hostId: "mac", response: list, since: state, offline: disk())
    let duplicate = state.takeDeferredReads(hostId: "mac")
    #expect(duplicate.isEmpty)
    var confirmed = first
    confirmed.unread = false
    let event = AgentInboxChangedEvent(item: confirmed)
    disk().received(event)
    state.applyEvent(hostId: "mac", event: event)
    #expect(disk().isEmpty)
    var newer = first
    newer.updatedAt += 1
    var replaced = first
    replaced.title = "Another question"
    for items in [[confirmed], [newer], [replaced], [second], []] {
      state.applyList(hostId: "mac", items: [first])
      state.markRead(tap)
      state.deferRead(tap, offline: disk())
      state = AgentInboxReducerState()
      state.applyRefresh(hostId: "mac", response: AgentInboxListResponse(items: items), since: state, offline: disk())
      let obsolete = state.takeDeferredReads(hostId: "mac")
      #expect(obsolete.isEmpty && disk().isEmpty)
    }
  }

  @Test func reconnectKeepsTheOfflineReadCutoffAndDoesNotAdvanceItOnTheNextList() {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first])
    let pending = ScopedAgentInboxItem(hostId: "mac", item: first)
    state.markRead(pending, through: cutoff)
    state.deferRead(pending)
    state.beginFullReload(hostId: "mac")
    #expect(state.hasDeferredReads(hostId: "mac"))
    #expect(state.items[pending.id]?.item.unread == false)
    let later = cutoff.addingTimeInterval(30)
    var current = first
    for step in 1...3 {
      let before = state
      if step == 2 { current.unread = false }
      state.applyRefresh(hostId: "mac", response: AgentInboxListResponse(items: [current]), since: before)
      let scope = state.confirmedNotifications(hostId: "mac", since: before)
      #expect(scope.includes(notice(first.id), signingId: "signer", deliveredAt: cutoff) == (step == 2))
      let known = state.confirmedNotifications(hostId: "mac")
      #expect(known.includes(notice(first.id), signingId: "signer", deliveredAt: cutoff) == (step != 1))
      #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff) == (step == 2))
      #expect(!scope.includes(routine, signingId: "signer", deliveredAt: later))
    }
  }

  @Test func quietResumeRechecksRemoteReadUntilFirstSuccessfulList() throws {
    var state = AgentInboxReducerState()
    var read = first
    read.unread = false
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: first))
    let early = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: read), through: cutoff)
    #expect(early?.includes(routine, signingId: "signer", deliveredAt: cutoff) == false)
    for _ in 0..<2 {
      state.beginFullReload(hostId: "mac")
      #expect(state.hasDeferredReads(hostId: "mac"))
      #expect(!state.hasDeferredReads(hostId: "other"))
      #expect(!state.canClearNotification(routine, hostId: "mac"))
    }
    let before = state
    state.applyList(hostId: "mac", items: [read])
    #expect(!state.hasDeferredReads(hostId: "mac"))
    let alerts = state.confirmedNotifications(hostId: "mac", since: before)
    #expect(alerts.includes(routine, signingId: "signer", deliveredAt: cutoff))
    let next = state
    state.applyList(hostId: "mac", items: [read])
    #expect(state.confirmedNotifications(hostId: "mac", since: next).isEmpty)
  }

  @Test func newUnreadWhileReadingDeliveredNotificationsProtectsTheSession() throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first])
    var read = first
    read.unread = false
    let change = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: read), through: cutoff)
    let scope = try #require(change)
    #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff))
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: second))
    #expect(!state.canClearNotification(routine, hostId: "mac"))
    #expect(state.canClearNotification(notice(first.id), hostId: "mac"))
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: first))
    #expect(!state.canClearNotification(notice(first.id), hostId: "mac"))
  }

  @Test(arguments: [PushNotice.Kind.turnEnded, .error])
  func ordinaryAlertsFollowOnlyTheLiveSession(kind: PushNotice.Kind) async throws {
    var state = AgentInboxReducerState()
    let alert = try #require(PushNotice(userInfo: notice(nil, kind: kind).userInfo))
    let unseen = kind == .turnEnded ? SessionAttention.unread : .error
    func checkSession() {
      #expect(!state.canClearNotification(alert, hostId: "mac", attention: nil))
      #expect(!state.canClearNotification(alert, hostId: "mac", attention: unseen))
      #expect(state.canClearNotification(alert, hostId: "mac", attention: SessionAttention.none))
    }
    checkSession()
    state.applyList(hostId: "mac", items: [first])
    checkSession()
    state.markRead(ScopedAgentInboxItem(hostId: "mac", item: first), through: cutoff)
    var read = first
    read.unread = false
    let recorder = CallRecorder(["agentInbox.markRead": ["item": try JSONValue(encoding: read)]])
    let receipt = try await HostClient(channel: recorder).agentInboxMarkRead(id: first.id)
    let change = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: receipt))
    let scope = try #require(change)
    #expect(!scope.includes(alert, signingId: "signer", deliveredAt: cutoff))
    #expect(scope.includes(notice(first.id, kind: kind), signingId: "signer", deliveredAt: cutoff))
    checkSession()
    let previous = state
    state.applyList(hostId: "mac", items: [read])
    let refreshed = state.confirmedNotifications(hostId: "mac", since: previous)
    #expect(!refreshed.includes(alert, signingId: "signer", deliveredAt: cutoff))
    checkSession()
  }

  @Test(arguments: [true, false])
  func firstListChecksALegacyReceiptThatArrivedEarly(hasSibling: Bool) async throws {
    var state = AgentInboxReducerState()
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: first))
    var read = first
    read.unread = false
    let recorder = CallRecorder(["agentInbox.markRead": ["item": try JSONValue(encoding: read)]])
    state.markRead(ScopedAgentInboxItem(hostId: "mac", item: first), through: cutoff)
    let receipt = try await HostClient(channel: recorder).agentInboxMarkRead(id: first.id)
    let early = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: receipt))
    let delivered = try #require(PushNotice(userInfo: routine.userInfo))
    #expect(early?.includes(delivered, signingId: "signer", deliveredAt: cutoff) == false)

    let previous = state
    state.applyList(hostId: "mac", items: hasSibling ? [read, second] : [read])
    let scope = state.confirmedNotifications(hostId: "mac", since: previous)
    #expect(scope.includes(delivered, signingId: "signer", deliveredAt: cutoff) == !hasSibling)
    #expect(!scope.includes(delivered, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
  }

  @Test(arguments: [InboxItemAction.later, .archive], [true, false])
  func actionOnReadCardUsesTapTime(action: InboxItemAction, eventFirst: Bool) async throws {
    var state = AgentInboxReducerState()
    var read = first
    read.unread = false
    state.applyList(hostId: "mac", items: [read])
    state.applyList(hostId: "other", items: [first])
    let optimistic = try #require(action.optimisticUpdate(of: read, nowMs: 30))
    let staged = state.stageItemAction(hostId: "mac", item: optimistic, through: cutoff)
    let token = try #require(staged)
    var confirmed = try #require(action.optimisticUpdate(of: read, nowMs: 40))
    confirmed.updatedAt = 40
    let method = action == .later ? "agentInbox.later" : "agentInbox.archive"
    let recorder = CallRecorder([method: ["item": try JSONValue(encoding: confirmed)]])
    let updated = try await action.request(client: HostClient(channel: recorder), itemId: read.id)
    let later = cutoff.addingTimeInterval(10)
    let event = AgentInboxChangedEvent(item: updated)
    let early = eventFirst ? state.applyHostEvent(hostId: "mac", event: event, through: later) : nil
    #expect(state.notificationCutoff(hostId: "mac", item: updated, through: later) == cutoff)
    state.replaceItem(hostId: "mac", expected: optimistic, with: updated)
    let receipt = state.notificationsForRead(hostId: "mac", item: updated, through: cutoff)
    state.finishItemAction(hostId: "mac", itemId: first.id, token: token)
    let echo = state.applyHostEvent(hostId: "mac", event: event, through: later)
    let scopes = [early, receipt, echo].compactMap { $0 }
    let old = cutoff.addingTimeInterval(-1)
    #expect(scopes.contains { $0.includes(routine, signingId: "signer", deliveredAt: old) })
    #expect(!scopes.contains { $0.includes(routine, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)) })
    #expect(!scopes.contains { $0.includes(routine, signingId: "other", deliveredAt: old) })
    #expect(!state.canClearNotification(routine, hostId: "other"))
  }

  @Test(arguments: [InboxItemAction.later, .archive])
  func failedActionOnReadCardCannotClearRoutine(action: InboxItemAction) async throws {
    var state = AgentInboxReducerState()
    var read = first
    read.unread = false
    state.applyList(hostId: "mac", items: [read])
    let optimistic = try #require(action.optimisticUpdate(of: read))
    let staged = state.stageItemAction(hostId: "mac", item: optimistic, through: cutoff)
    let token = try #require(staged)
    let method = action == .later ? "agentInbox.later" : "agentInbox.archive"
    let recorder = CallRecorder(errors: [method: HostRequestError(code: "conflict", message: "Rejected")])
    do {
      _ = try await action.request(client: HostClient(channel: recorder), itemId: read.id)
      Issue.record("Expected the action to fail")
    } catch is HostRequestError {
      state.rollbackItemAction(hostId: "mac", expected: optimistic, previous: read)
    }
    state.finishItemAction(hostId: "mac", itemId: first.id, token: token)
    #expect(!state.isSending(hostId: "mac", itemId: first.id))
    let before = state
    state.applyList(hostId: "mac", items: [read])
    let scope = state.confirmedNotifications(hostId: "mac", since: before)
    #expect(!scope.includes(routine, signingId: "signer", deliveredAt: cutoff))
    #expect(!state.hasDeferredReads(hostId: "mac"))
  }

  @Test(arguments: ["read", "later", "archive"], [true, false])
  func remoteActionBeforeFirstListWaitsForUnreadSiblings(action: String, hasSibling: Bool) async throws {
    try await checkEarlyAction(action, hasSibling: hasSibling, oldList: nil)
  }

  @Test(arguments: ["read", "later", "archive"], [true, false])
  func fullReloadWaitsForTheNewListBeforeClearingRoutines(action: String, hasSibling: Bool) async throws {
    try await checkEarlyAction(action, hasSibling: hasSibling, oldList: [])
    if action != "read" {
      var handOff = first
      handOff.unread = false
      try await checkEarlyAction(action, hasSibling: hasSibling, oldList: [handOff])
    }
  }

  private func checkEarlyAction(_ action: String, hasSibling: Bool, oldList: [AgentInboxItem]?) async throws {
    var state = AgentInboxReducerState()
    var read = first
    read.unread = false
    if let oldList {
      state.applyList(hostId: "mac", items: oldList)
      state.applyList(hostId: "other", items: [read])
      state.beginFullReload(hostId: "mac")
      #expect(state.loadedHosts == ["other"])
      #expect(state.items["mac/one"]?.item == oldList.first)
      #expect(state.canClearNotification(routine, hostId: "other"))
    }
    let start = state
    if action == "later" { read = try #require(InboxItemAction.later.optimisticUpdate(of: read)) }
    if action == "archive" { read = try #require(InboxItemAction.archive.optimisticUpdate(of: read)) }
    let change = try JSONValue(encoding: AgentInboxChangedEvent(item: read)).decode(as: AgentInboxChangedEvent.self)
    let early = state.applyHostEvent(hostId: "mac", event: change, through: cutoff)
    #expect(early?.includes(notice(first.id), signingId: "signer", deliveredAt: cutoff) == true)
    #expect(early?.includes(routine, signingId: "signer", deliveredAt: cutoff) == false)
    #expect(!state.canClearNotification(routine, hostId: "mac"))
    let before = state
    state.applyList(hostId: "other", items: [read])
    let other = state.confirmedNotifications(hostId: "other", since: before)
    #expect(!other.includes(routine, signingId: "signer", deliveredAt: cutoff))
    let listed = hasSibling ? [read, second] : [read]
    let recorder = CallRecorder(["agentInbox.list": ["items": try JSONValue(encoding: listed)]])
    let response = try await HostClient(channel: recorder).agentInboxListResponse(status: .all, finished: true)
    let prior = state
    state.applyRefresh(hostId: "mac", response: response, since: start)
    let scope = state.confirmedNotifications(hostId: "mac", since: prior)
    #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff) == !hasSibling)
    #expect(state.canClearNotification(routine, hostId: "mac") == !hasSibling)
    #expect(!scope.includes(routine, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
    #expect(!scope.includes(routine, signingId: "other", deliveredAt: cutoff))
    let next = state
    state.applyList(hostId: "mac", items: [read])
    let repeated = state.confirmedNotifications(hostId: "mac", since: next)
    #expect(!repeated.includes(routine, signingId: "signer", deliveredAt: cutoff))
  }

  @Test(arguments: [1, 200])
  func unreadSiblingOnTheLastPageProtectsRoutineAlerts(firstCount: Int) async throws {
    struct Pages: HostChannel {
      let head: [JSONValue]
      let tail: JSONValue
      let fail: Bool
      func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        #expect(method == "agentInbox.list")
        #expect(params["finished"]?.boolValue == true)
        guard let cursor = params["cursor"] else { return ["items": .array(head)] }
        if cursor == .null { return ["items": .array(head), "nextCursor": "open:11:a"] }
        #expect(cursor.stringValue == "open:11:a")
        if fail { throw HostRequestError(code: "timeout", message: "Busy") }
        return ["items": [tail]]
      }
    }

    var read = first
    read.unread = false
    let head = try (0..<firstCount).map { index in
      var item = read
      if index > 0 { item.id = "other-\(index)" }
      return try JSONValue(encoding: item)
    }
    for fail in [true, false] {
      var state = AgentInboxReducerState()
      _ = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: read), through: cutoff)
      let start = state
      let pages = Pages(head: head, tail: try JSONValue(encoding: second), fail: fail)
      do {
        let response = try await HostClient(channel: pages).agentInboxListResponse()
        #expect(!fail)
        state.applyRefresh(hostId: "mac", response: response, since: start)
        #expect(state.unreadItems().map(\.item.id) == [second.id])
        let scope = state.confirmedNotifications(hostId: "mac", since: start)
        #expect(!scope.includes(routine, signingId: "signer", deliveredAt: cutoff))
      } catch let error as HostRequestError {
        #expect(fail && error.code == "timeout")
        #expect(!state.loadedHosts.contains("mac"))
        #expect(state.hasDeferredReads(hostId: "mac"))
      }
      #expect(!state.canClearNotification(routine, hostId: "mac"))
    }
  }

  @Test func repeatingInboxCursorCannotConfirmAPartialList() async throws {
    let response: JSONValue = ["items": [try JSONValue(encoding: first)], "nextCursor": "open:20:one"]
    let recorder = CallRecorder(["agentInbox.list": response])
    do {
      _ = try await HostClient(channel: recorder).agentInboxListResponse()
      Issue.record("Expected an incomplete list to fail")
    } catch is HostRequestError {
      #expect(recorder.requests.count == 2)
    }
  }

  @Test func plainListDoesNotDismissNotifications() {
    var state = AgentInboxReducerState()
    var read = first
    read.unread = false
    for item in [read, first, read] {
      let previous = state
      state.applyList(hostId: "mac", items: [item])
      let scope = state.confirmedNotifications(hostId: "mac", since: previous)
      #expect(scope.isEmpty)
    }
  }

  @Test func firstListCanConfirmAnArchiveWithoutKeepingItsCard() throws {
    var state = AgentInboxReducerState()
    let archived = try #require(InboxItemAction.archive.optimisticUpdate(of: first))
    let event = AgentInboxChangedEvent(item: archived)
    _ = state.applyHostEvent(hostId: "mac", event: event, through: cutoff)
    let previous = state
    state.applyList(hostId: "mac", items: [])
    let confirmed = state.confirmedNotifications(hostId: "mac", since: previous)
    #expect(!confirmed.isEmpty)
    #expect(confirmed.includes(routine, signingId: "signer", deliveredAt: cutoff))
    #expect(state.canClearNotification(routine, hostId: "mac"))
  }

  @Test func failedMarkReadDoesNotDismissRoutineOnRefresh() async throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first])
    let snapshot = ScopedAgentInboxItem(hostId: "mac", item: first)
    state.markRead(snapshot, through: cutoff)
    let recorder = CallRecorder(errors: ["agentInbox.markRead": HostRequestError(code: "denied", message: "Denied")])
    do {
      try await HostClient(channel: recorder).agentInboxMarkRead(id: first.id)
      Issue.record("Expected the read to fail")
    } catch is HostRequestError {
      state.restoreUnread(snapshot)
    }
    #expect(state.unreadItems(hostId: "mac") == [snapshot])
    let before = state
    state.applyList(hostId: "mac", items: [first])
    #expect(state.confirmedNotifications(hostId: "mac", since: before).isEmpty)
  }

  @Test(arguments: [InboxItemAction.later, .archive])
  func remoteActionOnHistoryNeedsNoUnreadTransition(action: InboxItemAction) throws {
    var state = AgentInboxReducerState()
    var read = first
    read.unread = false
    state.applyList(hostId: "mac", items: [read])
    let changed = try #require(action.optimisticUpdate(of: read))
    let event = AgentInboxChangedEvent(item: changed)
    let change = state.applyHostEvent(hostId: "mac", event: event, through: cutoff)
    let scope = try #require(change)
    #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff))
    let later = cutoff.addingTimeInterval(10)
    let echo = state.applyHostEvent(hostId: "mac", event: event, through: later)
    #expect(echo?.includes(routine, signingId: "signer", deliveredAt: later) == false)
  }

  @Test(arguments: [InboxItemAction.later, .archive])
  func successfulActionHasItsOwnCutoffDuringAnEarlierRead(action: InboxItemAction) throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first])
    let snapshot = ScopedAgentInboxItem(hostId: "mac", item: first)
    state.markRead(snapshot, through: cutoff.addingTimeInterval(-10))
    let previous = try #require(state.items[snapshot.id]?.item)
    let changed = try #require(action.optimisticUpdate(of: previous))
    state.stageItemAction(hostId: "mac", item: changed, through: cutoff)
    let event = AgentInboxChangedEvent(item: changed)
    let change = state.applyHostEvent(hostId: "mac", event: event, through: cutoff.addingTimeInterval(10))
    let scope = try #require(change)
    #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(-1)))
    #expect(!scope.includes(routine, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
  }

  @Test(arguments: [InboxItemAction.later, .archive])
  func optimisticActionsDoNotCountAsConfirmedReads(action: InboxItemAction) throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first, second])
    let optimistic = try #require(action.optimisticUpdate(of: first))
    state.stageItemAction(hostId: "mac", item: optimistic, through: cutoff)
    var other = second
    other.unread = false
    let early = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: other))
    #expect(early?.includes(routine, signingId: "signer", deliveredAt: cutoff) == false)
    let confirmed = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: optimistic))
    let scope = try #require(confirmed)
    #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff))
    #expect(!scope.includes(routine, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
  }

  @Test(arguments: [InboxItemAction.later, .archive])
  func failedActionKeepsAnEarlierUnconfirmedRead(action: InboxItemAction) throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first, second])
    let pending = ScopedAgentInboxItem(hostId: "mac", item: first)
    state.markRead(pending, through: cutoff)
    let previous = try #require(state.items[pending.id]?.item)
    let optimistic = try #require(action.optimisticUpdate(of: previous))
    state.stageItemAction(hostId: "mac", item: optimistic)
    state.rollbackItemAction(hostId: "mac", expected: optimistic, previous: previous)
    var other = second
    other.unread = false
    let change = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: other))
    #expect(change?.includes(routine, signingId: "signer", deliveredAt: cutoff) == false)
    #expect(!state.canClearNotification(notice(first.id), hostId: "mac"))
    #expect(state.notificationCutoff(hostId: "mac", item: first) == cutoff)
    state.applyList(hostId: "mac", items: [first, other])
    let retry = state.takeDeferredReads(hostId: "mac")
    #expect(retry == [first])
  }

  @Test func rejectedReadWaitsForAListWithoutRetrying() {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first])
    let pending = ScopedAgentInboxItem(hostId: "mac", item: first)
    state.markRead(pending, through: cutoff)
    state.deferRead(pending, retry: false)
    #expect(!state.canClearNotification(notice(first.id), hostId: "mac"))
    #expect(!state.canClearNotification(routine, hostId: "mac"))
    state.applyList(hostId: "mac", items: [first])
    let retry = state.takeDeferredReads(hostId: "mac")
    #expect(retry.isEmpty)
    #expect(state.unreadItems(hostId: "mac") == [pending])
  }

  private func checkSingle(_ scope: InboxReadNotifications) {
    func clears(_ notice: PushNotice) -> Bool {
      scope.includes(notice, signingId: "signer", deliveredAt: cutoff)
    }
    #expect(clears(notice(first.id)))
    #expect(!clears(notice(second.id)))
    #expect(!clears(notice(nil)))
    #expect(!clears(routine))
    var other = notice(first.id)
    other.host = "other"
    #expect(!clears(other))
    other = notice(first.id)
    other.sessionId = "other"
    #expect(!clears(other))
    other = notice(first.id)
    other.typed = "Unsent reply"
    #expect(!clears(other))
    other = notice(first.id)
    other.kind = .permission
    #expect(!clears(other))
  }

  @Test func numberedWithdrawalKeepsTheOtherMessageUnderTheSameTag() throws {
    let signer = Relay.hostId(publicKey: Data(repeating: 1, count: 32))
    let push = try #require(
      PushContent(localJSON: [
        "v": 1, "host": .string(signer), "hostName": "Mac", "at": 100, "tag": "same", "kind": "withdraw",
        "sessionId": "same", "inboxItemId": .string(first.id),
      ]))
    #expect(push.facts.inboxItemId == first.id)
    var a = notice(first.id)
    var b = notice(second.id)
    a.host = signer
    b.host = signer
    func withdraw(_ items: [(String, PushNotice?)], _ id: String?) -> [String] {
      InboxReadNotifications.withdrawnIdentifiers(
        tag: push.tag, signingId: push.host, delivered: items, known: nil, inboxItemId: id)
    }
    let id = push.facts.inboxItemId
    #expect(withdraw([("b", b)], id).isEmpty)
    #expect(withdraw([("a", a)], id) == ["a"])
    #expect(withdraw([("a", a), ("b", b)], id) == ["a"])
    #expect(withdraw([("b", b)], nil) == ["b"])
    #expect(withdraw([("a", a), ("b", b)], nil).isEmpty)
    #expect(withdraw([("a", a.unanswered(typed: "Draft"))], id).isEmpty)
    #expect(withdraw([("a", a.unanswered(gone: true))], id).isEmpty)
    #expect(withdraw([("same", nil)], id).isEmpty)
    #expect(withdraw([("same", nil)], nil) == ["same"])
    var unnumbered = b
    unnumbered.inboxItemId = nil
    #expect(withdraw([("b", unnumbered)], id).isEmpty)
    #expect(withdraw([("b", unnumbered)], nil) == ["b"])
  }

  @Test(arguments: [true, false])
  func hiddenTurnAlertKeepsItsMessageIDThroughDelivery(synced: Bool) throws {
    let signer = Relay.hostId(publicKey: Data(repeating: 1, count: 32))
    let content = try #require(
      PushContent(localJSON: [
        "v": 1, "host": .string(signer), "hostName": "Studio", "at": 100, "tag": "same",
        "kind": "turn-ended", "sessionId": "same", "inboxItemId": .string(second.id),
      ]))
    let shown = try #require(PushPresentation(content))
    let delivered = try #require(PushNotice(userInfo: shown.notice.userInfo))
    #expect(delivered.inboxItemId == second.id)
    let known: InboxReadNotifications? = synced ? .message(first) : nil
    func withdraw(_ id: String?) -> [String] {
      InboxReadNotifications.withdrawnIdentifiers(
        tag: content.tag, signingId: signer, delivered: [("b", delivered)], known: known, inboxItemId: id)
    }
    #expect(withdraw(first.id).isEmpty)
    #expect(withdraw(second.id) == ["b"])
    #expect(withdraw(nil) == ["b"])
  }

  @Test func backgroundWithdrawalRemovesOneNoticeWithoutWaitingForTheApp() {
    let single = [(identifier: "one", notice: Optional(notice(first.id)))]
    let ids = InboxReadNotifications.withdrawnIdentifiers(
      tag: "same", signingId: "signer", delivered: single, known: nil)
    #expect(ids == ["one"])
    let feedback = notice(first.id).unanswered(typed: "Draft")
    let protected = InboxReadNotifications.withdrawnIdentifiers(
      tag: "same", signingId: "signer", delivered: [("one", feedback)], known: nil)
    #expect(protected.isEmpty)
    let fallback = InboxReadNotifications.withdrawnIdentifiers(
      tag: "same", signingId: "signer", delivered: [("same", nil)], known: nil)
    #expect(fallback == ["same"])
  }

  @Test(arguments: [true, false])
  func unnumberedWithdrawalFindsTheRequestBesideAnswerFeedback(typed: Bool) {
    func request(_ id: String, host: String = "signer") -> PushNotice {
      var request = notice(nil)
      request.kind = .permission
      request.requestId = id
      request.host = host
      return request
    }
    func withdraw(_ items: [(String, PushNotice?)], _ known: InboxReadNotifications? = nil) -> [String] {
      InboxReadNotifications.withdrawnIdentifiers(tag: "same", signingId: "signer", delivered: items, known: known)
    }
    let earlier = request("earlier")
    let feedback = ("feedback", Optional(typed ? earlier.unanswered(typed: "Draft") : earlier.unanswered(gone: true)))
    #expect(withdraw([feedback, ("request", request("r"))]) == ["request"])
    #expect(withdraw([feedback, feedback, ("request", request("r"))]) == ["request"])
    #expect(withdraw([feedback, ("request", request("r")), ("next", request("q"))]).isEmpty)
    #expect(withdraw([feedback, ("elsewhere", request("r", host: "other"))]).isEmpty)
    #expect(withdraw([feedback]).isEmpty)
    // A message still needs its own confirmed read.
    #expect(withdraw([feedback, ("message", notice(first.id))]).isEmpty)
    #expect(withdraw([feedback, ("message", notice(first.id))], .message(second)).isEmpty)
    #expect(withdraw([feedback, ("message", notice(first.id))], .message(first)) == ["message"])
    #expect(withdraw([feedback, ("request", request("r")), ("message", notice(first.id))]).isEmpty)
    #expect(withdraw([feedback, ("routine", routine)]).isEmpty)
    #expect(withdraw([feedback, ("same", nil)]).isEmpty)
  }

  @Test func sharedTagWaitsForConfirmedReadsAndRechecksAfterRefresh() async throws {
    var state = AgentInboxReducerState()
    var differentHost = notice(first.id)
    differentHost.host = "other"
    var differentSession = notice(first.id)
    differentSession.sessionId = "another"
    let delivered: [(identifier: String, notice: PushNotice?)] = [
      ("a", notice(first.id)), ("b", notice(second.id)), ("legacy", notice(nil)),
      ("feedback", notice(first.id).unanswered(gone: true)), ("elsewhere", differentHost),
      ("another", differentSession),
    ]
    func withdrawn(_ known: InboxReadNotifications?) -> [String] {
      InboxReadNotifications.withdrawnIdentifiers(
        tag: "same", signingId: "signer", delivered: delivered, known: known)
    }
    #expect(withdrawn(nil).isEmpty)
    state.applyList(hostId: "mac", items: [first, second])
    let pending = ScopedAgentInboxItem(hostId: "mac", item: first)
    state.markRead(pending)
    state.deferRead(pending)
    #expect(withdrawn(state.confirmedNotifications(hostId: "mac")).isEmpty)
    let before = state
    var read = first
    read.unread = false
    let recorder = CallRecorder([
      "agentInbox.list": ["items": [try JSONValue(encoding: read), try JSONValue(encoding: second)]]
    ])
    let response = try await HostClient(channel: recorder).agentInboxListResponse(status: .all, finished: true)
    state.applyRefresh(hostId: "mac", response: response, since: before)
    let known = state.confirmedNotifications(hostId: "mac", since: before)
    #expect(withdrawn(known) == ["a"])
    checkSingle(known)
    // The surviving notification is now alone, but a refresh is not a new withdrawal.
    state.applyList(hostId: "mac", items: [read, second])
    let refreshed = state.confirmedNotifications(hostId: "mac")
    #expect(!refreshed.includes(notice(second.id), signingId: "signer", deliveredAt: cutoff))
  }

  @Test func tagMatchingAloneCannotDismissIdentifiedMessagesWithTheSameTag() throws {
    for id in [first.id, second.id] {
      let delivered = try #require(PushNotice(userInfo: notice(id).userInfo))
      #expect(!delivered.shouldRemove(tag: "same", identifier: "same"))
      #expect(!delivered.shouldRemove(tag: "same", identifier: id))
    }
    let legacy = notice(nil)
    #expect(legacy.shouldRemove(tag: "same", identifier: "other"))
    #expect(legacy.shouldRemove(tag: "other", identifier: "other"))
    #expect(!legacy.shouldRemove(tag: "unrelated", identifier: "other"))
    #expect(!legacy.unanswered(gone: true).shouldRemove(tag: "same", identifier: "same"))
  }

  @Test func notificationReplyClearsOnlyTheMatchingMessageUnderASharedTag() {
    let notices = [notice(first.id), notice(second.id), notice(nil), notice(first.id).unanswered(typed: "Draft")]
    let removed = notices.filter { $0.shouldRemove(tag: "same", identifier: "same", inboxItemId: first.id) }
    #expect(removed == [notice(first.id)])
  }

  @Test(arguments: [InboxItemAction.later, .archive], [true, false])
  func laterAndArchiveKeepTheOtherNotification(action: InboxItemAction, unread: Bool) async throws {
    let method = action == .later ? "agentInbox.later" : "agentInbox.archive"
    var state = AgentInboxReducerState()
    var original = first
    original.unread = unread
    state.applyList(hostId: "mac", items: [original, second])
    let optimistic = try #require(action.optimisticUpdate(of: original, nowMs: 30))
    state.stageItemAction(hostId: "mac", item: optimistic, through: cutoff)
    var confirmed = optimistic
    confirmed.updatedAt = 40
    let recorder = CallRecorder([method: ["item": try JSONValue(encoding: confirmed)]])
    let updated = try await action.request(client: HostClient(channel: recorder), itemId: first.id)
    #expect(recorder.requests.map { $0.params["id"]?.stringValue } == [first.id])
    let through = state.notificationCutoff(hostId: "mac", item: updated)
    #expect(through == cutoff)
    let replaced = state.replaceItem(hostId: "mac", expected: optimistic, with: updated)
    #expect(replaced)
    let change = state.notificationsForRead(hostId: "mac", item: updated, through: through)
    checkSingle(try #require(change))
    #expect(state.unreadItems(hostId: "mac").map(\.item.id) == [second.id])
  }

  @Test func readReceiptAndRemoteChangesClearOnlyTheirOwnNotification() throws {
    var read = first
    read.unread = false
    let later = try #require(InboxItemAction.later.optimisticUpdate(of: first))
    let archived = try #require(InboxItemAction.archive.optimisticUpdate(of: first))
    for update in [read, later, archived] {
      var state = AgentInboxReducerState()
      state.applyList(hostId: "mac", items: [first, second])
      let scope = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: update))
      checkSingle(try #require(scope))
      #expect(state.unreadItems(hostId: "mac").map(\.item.id) == [second.id])
      let unread = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: second))
      #expect(unread == nil)
    }
  }

  @Test func localReadAndItsEchoKeepTheSiblingNotification() async throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first, second])
    let snapshot = ScopedAgentInboxItem(hostId: "mac", item: first)
    state.markRead(snapshot)
    var confirmed = first
    confirmed.unread = false
    let recorder = CallRecorder(["agentInbox.markRead": ["item": try JSONValue(encoding: confirmed)]])
    let updated = try await HostClient(channel: recorder).agentInboxMarkRead(id: first.id)
    for response in [updated, confirmed] {
      let scope = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: response))
      checkSingle(try #require(scope))
      #expect(state.pendingReadToken(for: snapshot) == nil)
      #expect(state.unreadItems(hostId: "mac").map(\.item.id) == [second.id])
    }
  }

  @Test(arguments: ["remote", "local", "echo", "failed"], [true, false])
  func batchBeforeFirstListKeepsOnlyConfirmedSessions(source: String, hasSibling: Bool) async throws {
    var state = AgentInboxReducerState()
    let unread = AgentInboxChangedEvent(item: first)
    _ = state.applyHostEvent(hostId: "mac", event: unread)
    let all = try JSONValue(encoding: AgentInboxChangedEvent(allRead: true)).decode(as: AgentInboxChangedEvent.self)
    let early: InboxReadNotifications?
    if source == "remote" {
      early = state.applyHostEvent(hostId: "mac", event: all, through: cutoff)
    } else {
      let started = state.beginMarkAllRead(hostId: "mac", through: cutoff)
      let token = try #require(started)
      if source == "echo" {
        _ = state.applyHostEvent(hostId: "mac", event: all, through: cutoff.addingTimeInterval(10))
      }
      let method = "agentInbox.markAllRead"
      let recorder = source == "local"
        ? CallRecorder([method: ["count": 1]])
        : CallRecorder(errors: [method: HostRequestError(code: "timeout", message: "No reply")])
      let result = try? await HostClient(channel: recorder).agentInboxMarkAllRead(mark: token)
      early = state.finishMarkAllRead(hostId: "mac", token: token, count: result?.count, marked: result?.marked == true)
    }
    if source == "failed" {
      #expect(early == nil)
      #expect(state.items["mac/one"]?.item.unread == true)
    } else {
      let confirmed = try #require(early)
      #expect(confirmed.includes(notice(first.id), signingId: "signer", deliveredAt: cutoff))
      #expect(!confirmed.includes(routine, signingId: "signer", deliveredAt: cutoff))
    }
    #expect(!state.canClearNotification(routine, hostId: "mac"))

    var read = first
    read.unread = false
    var extra = read
    extra.id = "extra"
    extra.sessionId = "elsewhere"
    var unrelated = routine
    unrelated.sessionId = extra.sessionId
    let listed = hasSibling ? [read, extra, second] : [read, extra]
    let previous = state
    state.applyList(hostId: "mac", items: listed)
    let scope = state.confirmedNotifications(hostId: "mac", since: previous)
    let shouldClear = !hasSibling && source != "failed"
    #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff) == shouldClear)
    #expect(state.canClearNotification(routine, hostId: "mac") == !hasSibling)
    #expect(!scope.includes(unrelated, signingId: "signer", deliveredAt: cutoff))
    #expect(!scope.includes(routine, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
    #expect(!scope.includes(routine, signingId: "other", deliveredAt: cutoff))
    let next = state
    state.applyList(hostId: "mac", items: [read])
    #expect(state.confirmedNotifications(hostId: "mac", since: next).isEmpty)
  }

  @Test func anotherReloadKeepsTheLaterOfSingleAndBatchCutoffs() throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first, second])
    state.beginFullReload(hostId: "mac")
    let started = state.beginMarkAllRead(hostId: "mac", through: cutoff.addingTimeInterval(-10))
    let token = try #require(started)
    var read = first
    read.unread = false
    let archived = try #require(InboxItemAction.archive.optimisticUpdate(of: read))
    _ = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: archived), through: cutoff)
    state.finishMarkAllRead(hostId: "mac", token: token, count: 2)
    state.beginFullReload(hostId: "mac")
    let previous = state
    state.applyList(hostId: "mac", items: [])
    let scope = state.confirmedNotifications(hostId: "mac", since: previous)
    #expect(scope.includes(routine, signingId: "signer", deliveredAt: cutoff))
    #expect(!scope.includes(routine, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
  }

  @Test func explicitSenderAndHostReadsKeepTheirCutoffAndClearLegacyNotifications() throws {
    for entireHost in [false, true] {
      var state = AgentInboxReducerState()
      state.applyList(hostId: "mac", items: [first, second])
      var scopes: [InboxReadNotifications] = []
      if entireHost {
        let batch = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(allRead: true), through: cutoff)
        scopes.append(try #require(batch))
      } else {
        for item in [first, second] {
          state.markRead(ScopedAgentInboxItem(hostId: "mac", item: item), senderReadThrough: cutoff)
          var read = item
          read.unread = false
          let scope = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: read))
          scopes.append(try #require(scope))
        }
      }
      func clears(_ id: String?, at date: Date) -> Bool {
        let alert = id == nil ? routine : notice(id)
        return scopes.contains { $0.includes(alert, signingId: "signer", deliveredAt: date) }
      }
      #expect(clears(first.id, at: cutoff))
      #expect(clears(second.id, at: cutoff))
      #expect(clears(nil, at: cutoff))
      #expect(!scopes.contains { $0.includes(notice(nil), signingId: "signer", deliveredAt: cutoff) })
      #expect(!clears("later", at: cutoff))
      #expect(!clears(nil, at: cutoff.addingTimeInterval(1)))
      #expect(state.unreadItems(hostId: "mac").isEmpty)
    }
  }
}
