import Foundation
import Testing

@testable import YuyuKit

@MainActor
private final class ShareComputer: HostChannel {
  var requests: [(method: String, params: JSONValue)] = []
  var info: JSONValue = ["sharing": true]
  var refused: String?
  var reply: JSONValue = .null
  var write: JSONValue = ["failed": "network"]
  var duringRequest: ((String) -> Void)?

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    requests.append((method, params))
    duringRequest?(method)
    if method == refused { throw HostRequestError(code: "forbidden", message: "") }
    switch method {
    case "host.info": return info
    case "sharing.refresh", "sharing.status": return reply
    default: return write
    }
  }

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

@MainActor
@Suite struct ShareRequestTests {
  private let computer = ShareComputer()

  private func status(
    _ email: String? = "a@example.com", cloud: String = "one", page: Int? = nil,
    access: ShareAccess = .private, pending: String? = nil, unmatched: Bool? = nil, unreached: Bool = false
  ) -> JSONValue {
    let pages: [JSONValue] =
      page.map {
        [
          [
            "id": "a", "version": .int($0), "access": .string(access.rawValue),
            "code": access == .code ? "test" : .null, "publishedAt": 0, "url": "https://example.org/a",
          ]
        ]
      } ?? []
    var kettu: [String: JSONValue] = [
      "account": email.map { ["email": .string($0)] } ?? .null, "offered": .bool(email != nil),
    ]
    if unreached { kettu["unreached"] = true }
    var result: [String: JSONValue] = [
      "kettu": .object(kettu), "cloudflare": ["accountId": .string(cloud), "subdomain": "example"],
      "published": .array(pages),
    ]
    if let pending {
      var entry: JSONObject = [
        "id": .string(pending), "access": "private", "otherAccount": .bool(email != "a@example.com"),
      ]
      if let unmatched { entry["unmatched"] = .bool(unmatched) }
      result["unanswered"] = [.object(entry)]
    }
    return .object(result)
  }

  private func session(_ initial: JSONValue? = nil) async -> ShareSession {
    computer.reply = initial ?? status()
    let session = ShareSession(id: "a", client: HostClient(channel: computer))
    await session.open()
    computer.requests.removeAll()
    return session
  }

  private let input = ShareSession.Input(head: 11, shown: 11, cloudEnabled: true, connection: 1, allowed: true)

  @Test func unavailableDestinationEndsRetry() throws {
    let failure = SharePage.Failure(what: .publish, error: SharingFailure(reason: "storage_full", message: nil))
    func plan(_ status: SharingStatus) -> SharePage {
      SharePage(
        page: nil, status: status, head: 11, cloudEnabled: true, visitors: nil,
        doing: nil, failed: failure, target: .kettu, choice: .private)
    }
    #expect(try plan(status().decode()).buttons == [.retry])
    let remaining = try plan(status(nil).decode())
    #expect(remaining.note == .cloudflarePublic)
    #expect(remaining.buttons == [.publish])
  }

  @Test(arguments: [ShareAccess.private, .code])
  func oldButtonsNeverPublishToTheRemainingAccount(access: ShareAccess) async throws {
    let session = await session()
    session.select(access)
    let first = session.snapshot(input)
    let cloudOnly: SharingStatus = try status(nil).decode()
    session.receive(cloudOnly)
    await session.perform(.publish, from: first) { input }
    #expect(computer.requests.isEmpty)
    session.receive(try status().decode())
    await session.perform(.publish, from: session.snapshot(input)) { input }
    let retry = session.snapshot(input)
    #expect(retry.failed?.what == .publish)
    computer.requests.removeAll()
    session.receive(cloudOnly)
    await session.perform(.publish, from: retry) { input }
    #expect(computer.requests.isEmpty)
    let next = session.snapshot(input)
    #expect(next.failed == nil)
    #expect(next.destination == .cloudflare)
    await session.perform(.publish, from: next) { input }
    #expect(computer.requests.map(\.method) == ["sharing.publish"])
    #expect(computer.requests.first?.params["access"] == "public")
    #expect(computer.requests.first?.params["target"] == "cloudflare")
  }

  @Test func changedChoiceAccountAndVersionRejectTheOldButton() async throws {
    let session = await session()
    var selected = input
    selected.shown = 9
    await session.perform(.publish, from: session.snapshot(selected)) { selected }
    let retry = session.snapshot(selected)
    computer.requests.removeAll()
    selected.head = 12
    await session.perform(.publish, from: retry) { selected }
    #expect(computer.requests.allSatisfy { $0.method == "sharing.refresh" || $0.params["version"] == 9 })
    #expect(computer.requests.last?.params["version"] == 9)
    let old = session.snapshot(selected)
    computer.requests.removeAll()
    selected.shown = 12
    await session.perform(.publish, from: old) { selected }
    selected.shown = 9
    session.select(.public)
    await session.perform(.publish, from: old) { selected }
    session.select(.private)
    session.receive(try status("b@example.com").decode())
    await session.perform(.publish, from: retry) { selected }
    #expect(computer.requests.isEmpty)
    session.select(SharingTarget.cloudflare)
    await session.perform(.publish, from: session.snapshot(input)) { input }
    let cloudRetry = session.snapshot(input)
    computer.requests.removeAll()
    computer.reply = status(cloud: "two")
    await session.perform(.publish, from: cloudRetry) { input }
    #expect(computer.requests.map(\.method) == ["sharing.refresh"])
    #expect(session.snapshot(input).failed == nil)
  }

  @Test func updateFailureBelongsToTheAttemptedVersion() async throws {
    let session = await session(status(page: 11))
    var version = input
    version.head = 12
    await session.perform(.update, from: session.snapshot(version)) { version }
    let old = session.snapshot(version)
    #expect(old.failed?.what == .update)
    #expect(computer.requests.first?.params["version"] == 12)
    version.head = 13
    let next = session.snapshot(version)
    #expect(next.failed == nil)
    #expect(next.plan.notice == .newer)
    await session.perform(.update, from: old) { version }
    #expect(computer.requests.count == 1)
  }

  @Test func recheckOnceBeforeRetryingTheIdenticalRequest() async throws {
    let session = await session()
    session.select(.code)
    await session.perform(.publish, from: session.snapshot(input)) { input }
    let retry = session.snapshot(input)
    computer.reply = status(pending: "other")
    computer.requests.removeAll()
    async let first: Void = session.perform(.publish, from: retry) { input }
    async let second: Void = session.perform(.publish, from: retry) { input }
    _ = await (first, second)
    #expect(computer.requests.map(\.method) == ["sharing.refresh", "sharing.publish"])
    #expect(computer.requests.last?.params == ["id": "a", "version": 11, "target": "kettu", "access": "code"])
  }

  @Test func missingReceiptCanBeCheckedAgainWithoutPublishing() async throws {
    let session = await session()
    await session.perform(.publish, from: session.snapshot(input)) { input }
    computer.requests.removeAll()
    for next in [JSONValue.null, status(pending: "a"), status(unreached: true), status(page: 11)] {
      computer.reply = next
      let retry = session.snapshot(input)
      #expect(retry.failed?.what == .publish)
      await session.perform(.publish, from: retry) { input }
    }
    #expect(computer.requests.map(\.method) == Array(repeating: "sharing.refresh", count: 4))
    #expect(session.snapshot(input).failed == nil)
    #expect(session.snapshot(input).plan.link)
  }

  @Test(arguments: [false, true])
  func unmatchedRefreshEndsTheOldRetry(afterPending: Bool) async {
    let session = await session()
    await session.perform(.publish, from: session.snapshot(input)) { input }
    if afterPending {
      computer.reply = status(pending: "a", unmatched: false)
      await session.perform(.publish, from: session.snapshot(input)) { input }
      #expect(session.pending)
      #expect(session.snapshot(input).failed?.error.reason == "unconfirmed")
    }
    let retry = session.snapshot(input)
    computer.reply = status(pending: "a", unmatched: true)
    await session.perform(.publish, from: retry) { input }
    await session.perform(.publish, from: retry) { input }
    let checks = Array(repeating: "sharing.refresh", count: afterPending ? 2 : 1)
    #expect(computer.requests.map(\.method) == ["sharing.publish"] + checks)
    #expect(session.availability(input) == .ready)
    #expect(!session.pending)
    let fresh = session.snapshot(input)
    #expect(fresh.failed == nil)
    #expect(fresh.plan.notice == .unmatched)
    #expect(fresh.plan.buttons == [.publish])

    session.select(.code)
    computer.write = ["status": status(page: 11, access: .code)]
    await session.perform(.publish, from: session.snapshot(input)) { input }
    #expect(computer.requests.map(\.method) == ["sharing.publish"] + checks + ["sharing.publish"])
    #expect(computer.requests.last?.params == ["id": "a", "version": 11, "target": "kettu", "access": "code"])
    #expect(session.snapshot(input).plan.link)
    #expect(session.snapshot(input).plan.notice == nil)
  }

  @Test func unmatchedEventRequiresANewButtonEvenWithTheSameSelection() async throws {
    let session = await session(status(pending: "other", unmatched: true))
    let old = session.snapshot(input)
    #expect(old.plan.notice == nil)
    #expect(session.availability(input) == .ready)
    let unmatched = status(pending: "a", unmatched: true)
    session.receive(try unmatched.decode())
    await session.perform(.publish, from: old) { input }
    #expect(computer.requests.isEmpty)
    #expect(session.snapshot(input).plan.notice == .unmatched)

    session.close()
    computer.reply = status(pending: "a")
    await session.open()
    #expect(session.availability(input) == .pending)
    computer.reply = unmatched
    await session.open()
    #expect(session.availability(input) == .ready)
    #expect(session.snapshot(input).plan.notice == .unmatched)
    session.close()
    await session.open()
    let reopened = session.snapshot(input)
    #expect(reopened.plan.notice == .unmatched)
    session.receive(try status(page: 11, pending: "a", unmatched: true).decode())
    await session.perform(.publish, from: reopened) { input }
    #expect(session.snapshot(input).plan.link)
    #expect(session.snapshot(input).plan.notice == nil)
    let reads = ["host.info", "sharing.refresh"]
    #expect(computer.requests.map(\.method) == reads + reads + reads)
  }

  @Test func pendingRetryExpiresWhenTheComputerReportsAnUnmatchedPage() async throws {
    let session = await session()
    await session.perform(.publish, from: session.snapshot(input)) { input }
    session.receive(try status(pending: "a").decode())
    let retry = session.snapshot(input)
    #expect(retry.failed?.error.reason == "unconfirmed")
    session.receive(try status(pending: "a", unmatched: true).decode())
    await session.perform(.publish, from: retry) { input }
    #expect(computer.requests.map(\.method) == ["sharing.publish"])
    #expect(session.snapshot(input).failed == nil)
    #expect(session.snapshot(input).plan.notice == .unmatched)
  }

  @Test func latePublishFailureCannotRestoreRetryAfterAnUnmatchedEvent() async throws {
    let session = await session()
    let changed: SharingStatus = try status(pending: "a", unmatched: true).decode()
    computer.duringRequest = { method in
      if method == "sharing.publish" { session.receive(changed) }
    }
    await session.perform(.publish, from: session.snapshot(input)) { input }
    computer.duringRequest = nil
    #expect(computer.requests.map(\.method) == ["sharing.publish"])
    #expect(session.snapshot(input).failed == nil)
    #expect(session.snapshot(input).plan.notice == .unmatched)
  }

  @Test func unmatchedEventDuringRetryCannotSwitchToPublicCloudflare() async throws {
    let session = await session()
    await session.perform(.publish, from: session.snapshot(input)) { input }
    let retry = session.snapshot(input)
    let changed: SharingStatus = try status(nil, pending: "a", unmatched: true).decode()
    computer.duringRequest = { method in
      if method == "sharing.refresh" { session.receive(changed) }
    }
    await session.perform(.publish, from: retry) { input }
    computer.duringRequest = nil
    await session.perform(.publish, from: retry) { input }
    #expect(computer.requests.map(\.method) == ["sharing.publish", "sharing.refresh"])
    #expect(computer.requests.first?.params["access"] == "private")
    let fresh = session.snapshot(input)
    #expect(fresh.failed == nil)
    #expect(fresh.plan.notice == .unmatched)
    #expect(fresh.plan.note == .cloudflarePublic)
    await session.perform(.publish, from: fresh) { input }
    #expect(computer.requests.map(\.method) == ["sharing.publish", "sharing.refresh", "sharing.publish"])
    #expect(computer.requests.last?.params == ["id": "a", "version": 11, "target": "cloudflare", "access": "public"])
  }

  @Test func failedRepublishCanBeCheckedWhenTheSameUnmatchedRecordRemains() async {
    let session = await session(status(pending: "a", unmatched: true))
    await session.perform(.publish, from: session.snapshot(input)) { input }
    let retry = session.snapshot(input)
    #expect(retry.failed?.what == .publish)
    await session.perform(.publish, from: retry) { input }
    #expect(computer.requests.map(\.method) == ["sharing.publish", "sharing.refresh"])
    let fresh = session.snapshot(input)
    #expect(fresh.failed == nil)
    #expect(fresh.plan.notice == .unmatched)
    #expect(fresh.plan.buttons == [.publish])
    computer.write = ["status": status(page: 11)]
    await session.perform(.publish, from: fresh) { input }
    #expect(computer.requests.map(\.method) == ["sharing.publish", "sharing.refresh", "sharing.publish"])
    #expect(session.snapshot(input).plan.link)
  }

  @Test func changedEventWinsOverAnOlderRefresh() async throws {
    for event in [
      status(nil), status("other@example.com"), status(page: 11), status(pending: "a", unmatched: true),
      status("other@example.com", pending: "a", unmatched: true),
    ] {
      let session = await session()
      await session.perform(.publish, from: session.snapshot(input)) { input }
      let changed: SharingStatus = try event.decode()
      computer.requests.removeAll()
      computer.duringRequest = { method in
        if method == "sharing.refresh" { session.receive(changed) }
      }
      await session.perform(.publish, from: session.snapshot(input)) { input }
      computer.duringRequest = nil
      #expect(computer.requests.map(\.method) == ["sharing.refresh"])
      #expect(session.status == changed)
      #expect(session.snapshot(input).failed == nil)
    }
  }

  @Test func openingAndReconnectingReadCapabilitiesAndPagesAgain() async throws {
    let session = ShareSession(id: "a", client: HostClient(channel: computer))
    #expect(session.availability(input) == .loading)
    var next = input
    next.allowed = false
    #expect(session.availability(next) == .forbidden)
    computer.info = ["sharing": false]
    await session.open()
    #expect(session.availability(input) == .unsupported)
    #expect(computer.requests.map(\.method) == ["host.info"])
    computer.info = ["sharing": true]
    computer.refused = "sharing.refresh"
    await session.open()
    #expect(session.availability(input) == .forbidden)
    computer.refused = nil
    await session.open()
    #expect(session.availability(input) == .failed)
    computer.reply = ["kettu": ["account": ["email": "a@example.com"], "offered": .null, "unreached": true]]
    await session.open()
    #expect(session.availability(input) == .unreached)
    computer.reply = status(pending: "a")
    await session.open()
    #expect(session.availability(input) == .pending)
    computer.reply = status(page: 11)
    await session.open()
    #expect(session.availability(input) == .ready)
    let old = session.snapshot(input)
    #expect(old.plan.selected == .private)
    next = input
    next.connection = 2
    computer.reply = status(page: 11, access: .public)
    await session.open()
    #expect(session.snapshot(next).plan.selected == .public)
    await session.perform(.unpublish, from: old, confirmed: true) { next }
    #expect(computer.requests.allSatisfy { ["host.info", "sharing.refresh"].contains($0.method) })
  }

  @Test func accessChangeKeepsCopyAndOpenButSuspendsSending() async throws {
    let session = await session(status(page: 11, access: .code))
    for level in [ShareAccess.private, .public] {
      let before = session.snapshot(input)
      #expect(before.plan.canSend)
      if level == .public { computer.write = ["status": status(page: 11, access: .public)] }
      computer.duringRequest = { _ in
        let waiting = session.snapshot(input).plan
        #expect(waiting.selected == .code && waiting.scene == .code)
        #expect(waiting.open && waiting.buttons.contains(.copyLinkAndCode))
        #expect(!waiting.canSend)
      }
      await session.perform(.access(level), from: before, confirmed: level == .public) { input }
      computer.duringRequest = nil
      let after = session.snapshot(input)
      #expect(after.plan.canSend)
      #expect(after.plan.selected == (level == .public ? .public : .code))
    }
  }

  @Test(arguments: [SharePage.Action.access(.public), .unpublish])
  func cancellingNeverSendsEvenOnRetry(_ action: SharePage.Action) async {
    let session = await session(status(page: 11))
    for _ in 0..<2 {
      let button = session.snapshot(input)
      await session.perform(action, from: button) { input }
      #expect(computer.requests.isEmpty)
      await session.perform(action, from: button, confirmed: true) { input }
      #expect(computer.requests.count == 1)
      #expect(session.snapshot(input).failed?.what == action)
      computer.requests.removeAll()
    }
  }

  @Test func crossingTheMiddleCommitsOnlyTheReleasedLevel() async {
    let session = await session(status(page: 11, access: .public))
    let button = session.snapshot(input)
    for (level, ended) in [(ShareAccess.code, false), (.private, false), (.private, true)] {
      if let action = button.plan.accessChange(to: level, ended: ended) {
        await session.perform(action, from: button) { input }
      }
      if !ended { #expect(computer.requests.isEmpty) }
    }
    #expect(computer.requests.map(\.method) == ["sharing.setAccess"])
    #expect(computer.requests.first?.params["access"] == "private")
  }
}
