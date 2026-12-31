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

  private func notice(_ id: String?) -> PushNotice {
    PushNotice(
      host: "signer", hostName: "Mac", tag: "same", kind: .turnEnded, sessionId: "same", inboxItemId: id)
  }

  @Test func lastConfirmedReadClearsOnlyOlderLegacyNotificationsInItsSession() throws {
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
    var old = notice(nil)
    for kind in [PushNotice.Kind.turnEnded, .routineEnded, .error] {
      old.kind = kind
      #expect(scope.includes(old, signingId: "signer", deliveredAt: cutoff))
      #expect(!scope.includes(old, signingId: "other", deliveredAt: cutoff))
      #expect(!scope.includes(old, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
      #expect(!scope.includes(old.unanswered(typed: "Draft"), signingId: "signer", deliveredAt: cutoff))
      #expect(!scope.includes(old.unanswered(gone: true), signingId: "signer", deliveredAt: cutoff))
    }
    old.kind = .permission
    #expect(!scope.includes(old, signingId: "signer", deliveredAt: cutoff))
    old.kind = .routineEnded
    old.sessionId = "elsewhere"
    #expect(!scope.includes(old, signingId: "signer", deliveredAt: cutoff))
    let echo = state.applyHostEvent(hostId: "mac", event: event, through: cutoff.addingTimeInterval(5))
    #expect(echo?.includes(notice(nil), signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)) != true)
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
      #expect(scope.includes(notice(nil), signingId: "signer", deliveredAt: cutoff) == (item.id == first.id))
      #expect(!scope.includes(notice(nil), signingId: "signer", deliveredAt: late))
    }
  }

  @Test func reconnectKeepsTheOfflineReadCutoffAndDoesNotAdvanceItOnTheNextList() {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first])
    let pending = ScopedAgentInboxItem(hostId: "mac", item: first)
    state.markRead(pending, through: cutoff)
    state.deferRead(pending)
    let later = cutoff.addingTimeInterval(30)
    var current = first
    for step in 1...3 {
      let before = state
      if step == 2 { current.unread = false }
      state.applyRefresh(hostId: "mac", response: AgentInboxListResponse(items: [current]), since: before)
      let scope = state.confirmedNotifications(hostId: "mac", since: before, through: later)
      #expect(scope.includes(notice(first.id), signingId: "signer", deliveredAt: cutoff) == (step != 1))
      #expect(scope.includes(notice(nil), signingId: "signer", deliveredAt: cutoff) == (step == 2))
      #expect(!scope.includes(notice(nil), signingId: "signer", deliveredAt: later))
    }
  }

  @Test func newUnreadWhileReadingDeliveredNotificationsProtectsTheSession() throws {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first])
    var read = first
    read.unread = false
    let change = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: read), through: cutoff)
    let scope = try #require(change)
    #expect(scope.includes(notice(nil), signingId: "signer", deliveredAt: cutoff))
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: second))
    #expect(!state.canClearNotification(notice(nil), hostId: "mac"))
    #expect(state.canClearNotification(notice(first.id), hostId: "mac"))
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: first))
    #expect(!state.canClearNotification(notice(first.id), hostId: "mac"))
  }

  @Test func sessionAttentionCannotDismissAnInboxAlertBeforeTheListArrives() {
    var state = AgentInboxReducerState()
    state.applyList(hostId: "other", items: [])
    #expect(!state.usesSessionAttention(hostId: "mac", sessionId: first.sessionId))
    state.applyList(hostId: "mac", items: [first])
    #expect(!state.usesSessionAttention(hostId: "mac", sessionId: first.sessionId))
    #expect(state.usesSessionAttention(hostId: "mac", sessionId: "ordinary"))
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
    var legacy = notice(nil)
    legacy.kind = .routineEnded
    let delivered = try #require(PushNotice(userInfo: legacy.userInfo))
    #expect(early?.includes(delivered, signingId: "signer", deliveredAt: cutoff) == false)

    let previous = state
    state.applyList(hostId: "mac", items: hasSibling ? [read, second] : [read])
    let scope = state.confirmedNotifications(hostId: "mac", since: previous)
    #expect(scope.includes(delivered, signingId: "signer", deliveredAt: cutoff) == !hasSibling)
    #expect(!scope.includes(delivered, signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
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
    #expect(early?.includes(notice(nil), signingId: "signer", deliveredAt: cutoff) == false)
    let confirmed = state.applyHostEvent(hostId: "mac", event: AgentInboxChangedEvent(item: optimistic))
    let scope = try #require(confirmed)
    #expect(scope.includes(notice(nil), signingId: "signer", deliveredAt: cutoff))
    #expect(!scope.includes(notice(nil), signingId: "signer", deliveredAt: cutoff.addingTimeInterval(1)))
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
    #expect(change?.includes(notice(nil), signingId: "signer", deliveredAt: cutoff) == false)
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
    #expect(!state.canClearNotification(notice(nil), hostId: "mac"))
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

  @Test(arguments: [InboxItemAction.later, .archive])
  func laterAndArchiveKeepTheOtherNotification(action: InboxItemAction) async throws {
    let method = action == .later ? "agentInbox.later" : "agentInbox.archive"
    var state = AgentInboxReducerState()
    state.applyList(hostId: "mac", items: [first, second])
    let optimistic = try #require(action.optimisticUpdate(of: first, nowMs: 30))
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
        scopes.contains { $0.includes(notice(id), signingId: "signer", deliveredAt: date) }
      }
      #expect(clears(first.id, at: cutoff))
      #expect(clears(second.id, at: cutoff))
      #expect(clears(nil, at: cutoff))
      #expect(!clears("later", at: cutoff))
      #expect(!clears(nil, at: cutoff.addingTimeInterval(1)))
      #expect(state.unreadItems(hostId: "mac").isEmpty)
    }
  }
}
