import Foundation
import Testing
import YuyuKit

@Suite("Host state across interruptions")
struct HostStateBoundaryTests {
  @Test func lostChannelReceiptDoesNotSwallowTheRevert() {
    var queue = PluginSwitchQueue<[String]>()
    _ = queue.enqueue(stored: [], next: ["permission"])
    let first = queue.nextStep()
    #expect(first == .send(["permission"]))
    _ = queue.enqueue(stored: [], next: [])
    queue.markUncertain("offline")
    #expect(queue.confirmed == nil)
    #expect(queue.error == "offline")
    let next = queue.nextStep()
    #expect(next == .send([]))
    queue.markSaved([])
    #expect(queue.error == nil)
  }

  @Test func agentChangesDuringReadBackStillGoOut() {
    var queue = PluginSwitchQueue<MarketAgents>()
    _ = queue.enqueue(stored: .all, next: .some([]))
    _ = queue.nextStep()
    queue.markUncertain("timeout")
    #expect(queue.needsReadBack)
    _ = queue.enqueue(stored: .all, next: .all)
    queue.readBack(.all)
    #expect(queue.error == "timeout")
    let step = queue.nextStep()
    #expect(step == .send(.all))
    queue.markUncertain("offline")
    queue.finish(error: "offline", keepingErrorInQueue: false)
    #expect(queue.error == "offline")
    let retry = queue.enqueue(stored: .all, next: .all)
    #expect(retry)
  }

  @Test func readBackClearsOnlyAConfirmedChoice() {
    for stored in [true, false] {
      var queue = PluginSwitchQueue<Bool>()
      _ = queue.enqueue(stored: false, next: true)
      _ = queue.nextStep()
      queue.markUncertain("timeout")
      queue.readBack(stored)
      #expect(queue.confirmed == stored)
      #expect(queue.error == (stored ? nil : "timeout"))
    }
  }

  @Test func legacySharedFileStaysOnItsComputer() {
    #expect(SessionDraft.keepOnHostSwitch(hasAppliedShares: false, hasShareKeys: false, hasSharedFile: true))
    #expect(SessionDraft.keepOnHostSwitch(hasAppliedShares: true, hasShareKeys: false, hasSharedFile: false))
    #expect(SessionDraft.keepOnHostSwitch(hasAppliedShares: false, hasShareKeys: true, hasSharedFile: false))
    #expect(!SessionDraft.keepOnHostSwitch(hasAppliedShares: false, hasShareKeys: false, hasSharedFile: false))
  }

  @Test func failedRepliesRequireTheOriginalOwnerAfterBackgroundDelivery() throws {
    let owner = PushNotice.ReplyOwner(account: "a", instance: "one", host: "paired")
    for kind in [PushNotice.Kind.permission, .turnEnded] {
      let notice = PushNotice(host: "signer", hostName: "Mac", tag: "tag", kind: kind, sessionId: "s")
      let failed = notice.unanswered(typed: "draft", owner: owner)
      let opened = try #require(PushNotice(userInfo: failed.userInfo))
      #expect(opened.replyText(for: owner) == "draft")
      #expect(opened.replyText(for: .init(account: "b", instance: "one", host: "paired")) == nil)
      #expect(opened.replyText(for: .init(account: "a", instance: "two", host: "paired")) == nil)
      #expect(opened.replyText(for: .init(account: "a", instance: "one", host: "other")) == nil)
      #expect(opened.replyText(for: nil) == nil)
      #expect(PushNotice.ReplyOwner(account: nil, instance: "one", host: "paired") == nil)
      #expect(notice.unanswered(typed: "old").replyText(for: owner) == nil)
      #expect(opened.replyText(for: owner) == "draft")
    }
  }

  @Test func reconnectAndQuietWelcomeInvalidatePinSupport() {
    var connection = HostConnectionRecovery()
    connection.channelStateChanged(.connected, resuming: false)
    let first = connection.pinRevision
    connection.recordSidebarPins(true, revision: first)
    #expect(connection.supportsSidebarPins)
    let pending = connection.pinRevision
    connection.channelStateChanged(.reconnecting, resuming: false)
    #expect(!connection.supportsSidebarPins)
    connection.channelStateChanged(.connected, resuming: true)
    connection.recordSidebarPins(true, revision: pending)
    #expect(!connection.supportsSidebarPins)
    connection.recordSidebarPins(true, revision: connection.pinRevision)
    #expect(connection.supportsSidebarPins)
    connection.resetSidebarPins()
    #expect(!connection.supportsSidebarPins)
    let beforeEvent = connection.pinRevision
    connection.recordSidebarPins(false, revision: beforeEvent)
    connection.recordSidebarPins(true, revision: beforeEvent)
    #expect(!connection.supportsSidebarPins)
  }
}
