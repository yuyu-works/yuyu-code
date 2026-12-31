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

  @Test func sessionWithdrawalCannotDismissIdentifiedMessagesWithTheSameTag() throws {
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
    state.applyEvent(hostId: "mac", event: AgentInboxChangedEvent(item: optimistic))
    var confirmed = optimistic
    confirmed.updatedAt = 40
    let recorder = CallRecorder([method: ["item": try JSONValue(encoding: confirmed)]])
    let updated = try await action.request(client: HostClient(channel: recorder), itemId: first.id)
    #expect(recorder.requests.map { $0.params["id"]?.stringValue } == [first.id])
    let replaced = state.replaceItem(hostId: "mac", expected: optimistic, with: updated)
    #expect(replaced)
    checkSingle(.message(updated))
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
