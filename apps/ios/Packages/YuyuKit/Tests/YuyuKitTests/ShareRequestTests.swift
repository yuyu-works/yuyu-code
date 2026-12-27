import Foundation
import Testing

@testable import YuyuKit

@MainActor
private final class ShareComputer: HostChannel {
  var requests: [(method: String, params: JSONValue)] = []
  var info: JSONValue = ["sharing": true]
  var refused: String?
  var timedOut: String?
  var reply: JSONValue = .null
  var write: JSONValue = ["failed": "network"]
  var duringRequest: ((String) -> Void)?

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    requests.append((method, params))
    duringRequest?(method)
    if method == refused { throw HostRequestError(code: "forbidden", message: "") }
    if method == timedOut { throw HostRequestError(code: "timeout", message: "") }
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
    _ email: String? = "a@example.com", cloud: String? = "one", page: Int? = nil,
    access: ShareAccess = .private, unconfirmed: ShareAccess? = nil, code: String = "test",
    pending: String? = nil, unmatched: Bool? = nil, unreached: Bool = false, offered: Bool? = true
  ) -> JSONValue {
    let pages: [JSONValue] =
      page.map {
        var item: JSONObject = [
          "id": "a", "version": .int($0), "access": .string(access.rawValue),
          "code": access == .code ? .string(code) : .null, "publishedAt": 0, "url": "https://example.org/a",
        ]
        if let unconfirmed { item["unconfirmed"] = .string(unconfirmed.rawValue) }
        return [.object(item)]
      } ?? []
    var kettu: [String: JSONValue] = [
      "account": email.map { ["email": .string($0)] } ?? .null,
      "offered": offered.map { .bool(email != nil && $0) } ?? .null,
    ]
    if unreached { kettu["unreached"] = true }
    var result: [String: JSONValue] = [
      "kettu": .object(kettu), "cloudflare": cloud.map { ["accountId": .string($0), "subdomain": "example"] } ?? .null,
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

  @Test(arguments: [false, true])
  func recheckOnceBeforeRetryingTheIdenticalRequest(lostReceipt: Bool) async throws {
    let session = await session()
    session.select(.code)
    computer.write = ["failed": "storage_full"]
    if lostReceipt { computer.timedOut = "sharing.publish" }
    await session.perform(.publish, from: session.snapshot(input)) { input }
    computer.timedOut = nil
    if lostReceipt { session.receive(try status(pending: "a").decode()) }
    let retry = session.snapshot(input)
    #expect(retry.plan.head == (lostReceipt ? .publishUnconfirmed : .publishFailed))
    computer.reply = status(pending: "other")
    computer.write = ["status": status(page: 11, access: .code)]
    computer.requests.removeAll()
    async let first: Void = session.perform(.publish, from: retry) { input }
    async let second: Void = session.perform(.publish, from: retry) { input }
    _ = await (first, second)
    #expect(computer.requests.map(\.method) == ["sharing.refresh", "sharing.publish"])
    #expect(computer.requests.last?.params == ["id": "a", "version": 11, "target": "kettu", "access": "code"])
    #expect(session.snapshot(input).plan.buttons == [.copyLinkAndCode, .send])
  }

  @Test func changingTheShownVersionDuringTheCheckCancelsTheRetry() async {
    let session = await session()
    var current = input
    computer.write = ["failed": "storage_full"]
    await session.perform(.publish, from: session.snapshot(current)) { current }
    let retry = session.snapshot(current)
    computer.duringRequest = { method in
      if method == "sharing.refresh" { current.shown = 10 }
    }
    await session.perform(.publish, from: retry) { current }
    computer.duringRequest = nil
    session.discardStaleFailure(current)
    await session.perform(.publish, from: retry) { input }
    #expect(session.snapshot(current).failed == nil)
    #expect(computer.requests.map(\.method) == ["sharing.publish", "sharing.refresh"])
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
    #expect(session.availability(input).canRefresh)
    #expect(session.status == nil)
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

  @Test(arguments: [SharePage.Action.access(.private), .access(.public), .newCode, .unpublish])
  func changingAccessOnlyCopiesTheLinkUntilTheAnswer(_ action: SharePage.Action) async throws {
    let session = await session(status(page: 11, access: .code))
    let method: String
    let success: JSONValue
    switch action {
    case .access(let level):
      method = "sharing.setAccess"
      success = status(page: 11, access: level)
    case .newCode:
      method = "sharing.newCode"
      success = status(page: 11, access: .code, code: "next")
    case .unpublish:
      method = "sharing.unpublish"
      success = status()
    default: return
    }
    for unchanged in [true, false] {
      let before = session.snapshot(input)
      let original = try #require(session.item(from: before, now: input))
      #expect(original.code == "test" && original.canSend)
      #expect(before.plan.buttons == [.copyLinkAndCode, .send])
      computer.write = unchanged ? ["failed": "network", "unchanged": true] : ["status": success]
      computer.duringRequest = { [input] request in
        #expect(request == method)
        let waiting = session.snapshot(input)
        #expect(waiting.plan.selected == .code && waiting.plan.scene == .code)
        #expect(waiting.plan.open && waiting.plan.code)
        #expect(waiting.plan.buttons == [.copyLink, .send])
        #expect(!waiting.plan.canSend)
        // Include a press which began before the change and ends before the view redraws.
        for button in [before, waiting] {
          let item = session.item(from: button, now: input)
          #expect(item?.url == "https://example.org/a")
          #expect(item?.code == nil)
          #expect(item?.canSend == false)
        }
      }
      await session.perform(action, from: before, confirmed: true) { input }
      computer.duringRequest = nil
      #expect(session.item(from: before, now: input) == nil)
      let after = session.snapshot(input)
      let item = session.item(from: after, now: input)
      if unchanged {
        #expect(after.failed?.what == action)
        #expect(after.plan.notice == .failed)
        #expect(item == original)
      } else {
        #expect(after.failed == nil)
        #expect(item?.code == (action == .newCode ? "next" : nil))
        #expect(after.plan.canSend == (action == .newCode || action == .access(.public)))
        #expect(after.plan.link == (action != .unpublish))
        if case .access(let level) = action { #expect(after.plan.selected == level) }
      }
    }
    #expect(computer.requests.map(\.method) == [method, method])
  }

  @Test(arguments: [SharePage.Action.access(.public), .unpublish])
  func cancellingNeverSendsEvenOnRetry(_ action: SharePage.Action) async {
    let session = await session(status(page: 11))
    computer.write = ["failed": "network", "unchanged": true]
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

  @Test(arguments: [SharePage.Action.access(.public), .unpublish])
  func dismissalRetiresTheQuestionAndHeldButtons(_ action: SharePage.Action) async throws {
    let session = await session(status(page: 11, access: .code))
    let gate = SharePageGate()
    let button = session.snapshot(input)
    let item = try #require(session.item(from: button, now: input))
    let held = gate.generation
    let first = try #require(gate.ask(action))
    #expect(gate.item(item, from: held) == nil)
    #expect(gate.item(item, from: gate.generation) == nil)
    #expect(gate.ask(action) == nil)
    gate.dismiss(first)
    #expect(gate.item(item, from: held) == nil)
    #expect(gate.item(item, from: first) == nil)
    #expect(gate.item(item, from: gate.generation) == item)

    let next = try #require(gate.ask(action == .unpublish ? .access(.public) : .unpublish))
    gate.dismiss(first)
    let late = gate.confirm(first) { chosen in
      await session.perform(chosen, from: button, confirmed: true) { input }
    }
    await late?.value
    #expect(late == nil)
    #expect(gate.item(item, from: gate.generation) == nil)
    gate.dismiss(next)
    #expect(gate.item(item, from: gate.generation) == item)
    #expect(computer.requests.isEmpty)
  }

  @Test(arguments: [SharePage.Action.access(.public), .unpublish])
  func confirmationProtectsOutputBeforeTheTaskAndAcrossRedraws(_ action: SharePage.Action) async throws {
    let session = await session(status(page: 11, access: .code))
    let gate = SharePageGate()
    for unchanged in [true, false] {
      let button = session.snapshot(input)
      let original = try #require(session.item(from: button, now: input))
      let held = gate.generation
      let question = try #require(gate.ask(action))
      // The native sheet can stop intercepting touches before delivering its answer.
      await Task.yield()
      #expect(gate.item(original, from: held) == nil)
      #expect(gate.item(original, from: gate.generation) == nil)
      #expect(session.doing == nil)
      let success = action == .unpublish ? status() : status(page: 11, access: .public)
      computer.write = unchanged ? ["failed": "network", "unchanged": true] : ["status": success]
      computer.duringRequest = { _ in
        let drawn = session.snapshot(input)
        #expect(drawn.plan.open)
        for snapshot in [button, drawn] {
          let live = session.item(from: snapshot, now: input)
          #expect(gate.item(live, from: held) == nil)
          let safe = gate.item(live, from: gate.generation)
          #expect(safe?.url == original.url && safe?.code == nil && safe?.canSend == false)
        }
      }
      let task = gate.confirm(question) { chosen in
        await session.perform(chosen, from: button, confirmed: true) { input }
      }
      gate.dismiss(question)
      let duplicate = gate.confirm(question) { _ in Issue.record("The same answer ran twice") }
      #expect(duplicate == nil)
      let waiting = gate.generation
      #expect(session.doing == nil)
      #expect(gate.changing == action)
      #expect(gate.item(original, from: held) == nil)
      #expect(gate.item(original, from: question) == nil)
      let safe = gate.item(original, from: waiting)
      #expect(safe?.url == original.url && safe?.code == nil && safe?.canSend == false)
      #expect(gate.ask(action) == nil)
      await task?.value
      computer.duringRequest = nil
      #expect(gate.changing == nil)
      #expect(gate.item(original, from: held) == nil)
      #expect(gate.item(original, from: waiting) == nil)
      let live = session.item(from: session.snapshot(input), now: input)
      let restored = gate.item(live, from: gate.generation)
      if unchanged {
        #expect(restored == original)
      } else if action == .unpublish {
        #expect(restored == nil)
      } else {
        #expect(restored?.code == nil && restored?.canSend == true)
      }
    }
    let method = action == .unpublish ? "sharing.unpublish" : "sharing.setAccess"
    #expect(computer.requests.map(\.method) == [method, method])
  }

  @Test func aStaleConfirmationCannotChangeTheNewPageOrLeaveItBlocked() async throws {
    let session = await session(status(page: 11, access: .code))
    let gate = SharePageGate()
    let button = session.snapshot(input)
    let question = try #require(gate.ask(.unpublish))
    let task = gate.confirm(question) { chosen in
      await session.perform(chosen, from: button, confirmed: true) { input }
    }
    session.receive(try status(page: 12, access: .code, code: "next").decode())
    await task?.value
    #expect(computer.requests.isEmpty)
    let next = session.snapshot(input)
    let live = session.item(from: next, now: input)
    #expect(gate.item(live, from: gate.generation)?.code == "next")
    let retry = try #require(gate.ask(.access(.public)))
    await gate.confirm(retry) { chosen in
      await session.perform(chosen, from: next, confirmed: true) { input }
    }?.value
    let uncertain = session.item(from: session.snapshot(input), now: input)
    let safe = gate.item(uncertain, from: gate.generation)
    #expect(safe?.url == live?.url && safe?.code == nil && safe?.canSend == false)
    session.receive(try status(page: 12, access: .code, code: "last").decode())
    let restored = session.item(from: session.snapshot(input), now: input)
    #expect(gate.item(restored, from: gate.generation)?.code == "last")
    #expect(session.item(from: next, now: input) == nil)
    #expect(computer.requests.map(\.method) == ["sharing.setAccess"])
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

  @Test(arguments: [SharePage.Action.access(.private), .newCode, .unpublish])
  func uncertainChangeWithholdsTheOldCodeUntilConfirmed(_ action: SharePage.Action) async throws {
    let session = await session(status(page: 11, access: .code))
    let original = session.snapshot(input)
    let pending = status(page: 11, access: .code, unconfirmed: .code, unreached: true)
    let changed: SharingStatus = try pending.decode()
    computer.duringRequest = { _ in
      #expect(!session.snapshot(input).plan.canSend)
      #expect(session.item(from: original, now: input)?.code == nil)
      session.receive(changed)
    }
    await session.perform(action, from: original, confirmed: true) { input }
    computer.duringRequest = nil

    func checkPending() {
      let snapshot = session.snapshot(input)
      #expect(snapshot.failed == nil)
      #expect(session.page?.code == nil)
      #expect(session.page?.openTo == nil)
      #expect(session.page?.unconfirmed == .code)
      #expect(snapshot.plan.head == .accessUnconfirmed)
      #expect(snapshot.plan.notice == .accessUnconfirmed)
      #expect(snapshot.plan.refreshProblem == .unreached && snapshot.plan.canRefresh)
      #expect(snapshot.plan.link && snapshot.plan.open)
      #expect(snapshot.plan.selected == nil && !snapshot.plan.code)
      #expect(!snapshot.plan.canSend)
      #expect(snapshot.plan.buttons == [.copyLink])
      #expect(session.item(from: snapshot, now: input)?.code == nil)
    }
    checkPending()
    await session.perform(action, from: original, confirmed: true) { input }
    await session.perform(.newCode, from: session.snapshot(input)) { input }
    session.close()
    computer.reply = pending
    await session.open()
    checkPending()
    computer.reply = action == .unpublish ? status() : status(page: 11)
    await session.open()
    let resolved = session.snapshot(input).plan
    #expect(!resolved.canSend && !resolved.code)
    #expect(resolved.link == (action != .unpublish))
    #expect(resolved.notice == nil)
    let method =
      action == .unpublish ? "sharing.unpublish" : action == .newCode ? "sharing.newCode" : "sharing.setAccess"
    #expect(
      computer.requests.map(\.method) == [method, "host.info", "sharing.refresh", "host.info", "sharing.refresh"])

    session.receive(try status(page: 11, unconfirmed: .public).decode())
    #expect(session.page?.unconfirmed == .public)
    #expect(session.snapshot(input).plan.head == .accessUnconfirmed)
    session.receive(try status(page: 11, access: .public).decode())
    #expect(session.snapshot(input).plan.buttons == [.copyLink, .send])
    session.receive(changed)
    session.receive(try status(page: 11, access: .code, code: "next").decode())
    #expect(session.page?.code == "next")
    #expect(session.snapshot(input).plan.buttons == [.copyLinkAndCode, .send])
    #expect(session.snapshot(input).plan.canSend)
  }

  @Test func lostAccessReplyBeforeTheEventAffectsOnlyThisArtifact() async throws {
    var initial: SharingStatus = try status(page: 11, access: .code).decode()
    var other = try #require(initial.page("a"))
    other.id = "b"
    initial.published.insert(other, at: 0)
    let session = await session()
    session.receive(initial)
    let button = session.snapshot(input)
    await session.perform(.access(.public), from: button, confirmed: true) { input }
    #expect(session.page?.unconfirmed == .public)
    #expect(session.page?.code == nil)
    #expect(session.status?.page("b") == other)
    #expect(!session.snapshot(input).plan.canSend)
    session.receive(try status(page: 11, access: .code, unconfirmed: .public).decode())
    #expect(session.snapshot(input).plan.buttons == [.copyLink])
    initial.published[0].unconfirmed = .public
    session.receive(initial)
    #expect(session.snapshot(input).plan.canSend)
    #expect(session.page?.code == "test")
    await session.perform(.access(.public), from: button, confirmed: true) { input }
    #expect(computer.requests.map(\.method) == ["sharing.setAccess"])
  }

  @Test(arguments: [false, true])
  func publishHeadingFollowsTheReceiptThroughChecksAndReconnects(timeout: Bool) async throws {
    let session = await session()
    computer.write = ["failed": "storage_full"]
    if timeout { computer.timedOut = "sharing.publish" }
    await session.perform(.publish, from: session.snapshot(input)) { input }
    let first = session.snapshot(input)
    #expect(first.plan.head == (timeout ? .publishUnconfirmed : .publishFailed))
    computer.timedOut = "sharing.refresh"
    await session.perform(.publish, from: first) { input }
    let unknown = session.snapshot(input)
    #expect(unknown.failed == first.failed)
    #expect(unknown.plan.head == first.plan.head)
    #expect(unknown.plan.refreshProblem == .checkFailed)
    #expect(unknown.plan.canRefresh)
    await session.perform(.publish, from: first) { input }
    computer.timedOut = nil
    computer.reply = status(pending: "a", unreached: true)
    await session.perform(.publish, from: unknown) { input }
    #expect(session.snapshot(input).plan.head == .publishUnconfirmed)
    #expect(session.snapshot(input).plan.notice == .reason)
    #expect(session.snapshot(input).plan.refreshProblem == .unreached)
    session.close()
    await session.open()
    #expect(session.availability(input) == .pending)
    #expect(session.snapshot(input).plan.refreshProblem == .unreached)
    computer.reply = status(pending: "a", unmatched: true, unreached: true)
    await session.open()
    #expect(session.snapshot(input).plan.notice == .unmatched)
    #expect(session.snapshot(input).plan.refreshProblem == .unreached)
    #expect(session.snapshot(input).plan.canRefresh)
    await session.perform(.publish, from: unknown) { input }
    session.receive(try status(page: 11).decode())
    #expect(session.snapshot(input).plan.head == .private)
    #expect(session.snapshot(input).plan.refreshProblem == nil)
    #expect(
      computer.requests.map(\.method) == [
        "sharing.publish", "sharing.refresh", "sharing.refresh", "host.info", "sharing.refresh", "host.info",
        "sharing.refresh",
      ])
  }

  @Test(arguments: [false, true], [false, true])
  func failedCheckPreservesTheRefusalUntilAReadOnlyRefresh(timeout: Bool, republish: Bool) async {
    let record = republish ? "a" : "other"
    let initial = status(cloud: nil, pending: record, unmatched: true)
    let session = await session(initial)
    session.select(.code)
    computer.write = ["failed": "storage_full"]
    await session.perform(.publish, from: session.snapshot(input)) { input }
    let retry = session.snapshot(input)
    if timeout {
      computer.timedOut = "sharing.refresh"
    } else {
      computer.reply = status(cloud: nil, pending: record, unmatched: true, unreached: true, offered: nil)
    }
    await session.perform(.publish, from: retry) { input }
    let checked = session.snapshot(input)
    #expect(session.availability(input) == .ready)
    #expect(checked.failed?.error.reason == "storage_full")
    #expect(checked.plan.head == .publishFailed)
    #expect(checked.plan.notice == .reason && checked.plan.canRefresh)
    #expect(checked.plan.refreshProblem == (timeout ? .checkFailed : .unreached))
    #expect(checked.plan.selected == .code && checked.destination == .kettu)
    #expect(computer.requests.map(\.method) == ["sharing.publish", "sharing.refresh"])

    let refusal = SharingFailure(reason: "storage_full", message: nil)
    for timedOut in [true, false, true] {
      computer.timedOut = timedOut ? "sharing.refresh" : nil
      computer.reply = .null
      await session.open()
      let problem = session.availability(input)
      #expect(problem == .checkFailed(refusal))
      #expect(problem.canRefresh)
      await session.perform(.publish, from: session.snapshot(input)) { input }
    }

    computer.timedOut = nil
    computer.reply = initial
    await session.open()
    #expect(session.availability(input) == .ready)
    let refreshed = session.snapshot(input)
    #expect(refreshed.failed == nil && refreshed.plan.refreshProblem == nil)
    #expect(refreshed.plan.notice == (republish ? .unmatched : nil))
    #expect(refreshed.plan.head == .new && refreshed.plan.buttons == [.publish])
    #expect(refreshed.plan.selected == .code)
    for old in [retry, checked] {
      await session.perform(.publish, from: old) { input }
    }
    let reads = Array(repeating: ["host.info", "sharing.refresh"], count: 4).flatMap { $0 }
    #expect(computer.requests.map(\.method) == ["sharing.publish", "sharing.refresh"] + reads)
  }

  private func failedRefresh(lostReceipt: Bool = false) async -> ShareSession {
    let session = await session()
    computer.write = ["failed": "storage_full"]
    if lostReceipt { computer.timedOut = "sharing.publish" }
    await session.perform(.publish, from: session.snapshot(input)) { input }
    computer.timedOut = "sharing.refresh"
    await session.perform(.publish, from: session.snapshot(input)) { input }
    await session.open()
    return session
  }

  @Test(arguments: [false, true])
  func readOnlyRefreshUsesTheActualPublishResult(lostReceipt: Bool) async {
    let session = await failedRefresh(lostReceipt: lostReceipt)
    if lostReceipt {
      #expect(session.availability(input) == .failed)
    } else {
      #expect(session.availability(input) == .checkFailed(.init(reason: "storage_full", message: nil)))
    }
    computer.timedOut = nil
    computer.reply = status(pending: "a")
    await session.open()
    #expect(session.availability(input) == .pending)
    computer.reply = status(page: 11)
    await session.open()
    #expect(session.availability(input) == .ready)
    #expect(session.snapshot(input).plan.link)
    #expect(computer.requests.filter { $0.method == "sharing.publish" }.count == 1)
  }

  @Test func readOnlyRefusalRequiresTheSameSelectionAndPermission() async {
    let session = await failedRefresh()
    var changed = input
    changed.connection = 2
    #expect(session.availability(changed) == .failed)
    changed = input
    changed.shown = 10
    #expect(session.availability(changed) == .failed)
    changed = input
    changed.allowed = false
    #expect(session.availability(changed) == .forbidden)
    #expect(!session.availability(changed).canRefresh)

    computer.timedOut = "host.info"
    await session.open()
    #expect(session.availability(input) == .failed)
    computer.timedOut = nil
    computer.refused = "sharing.refresh"
    await session.open()
    #expect(session.availability(input) == .forbidden)
    #expect(!session.availability(input).canRefresh)
    computer.info = ["sharing": false]
    await session.open()
    #expect(session.availability(input) == .unsupported)
    #expect(!session.availability(input).canRefresh)
    #expect(computer.requests.filter { $0.method == "sharing.publish" }.count == 1)
  }

  @Test(arguments: [false, true])
  func newerStatusDisplacesTheRefusalEvenWhenTheRefreshThrows(accountChanged: Bool) async throws {
    let session = await failedRefresh()
    let changed: SharingStatus = try status(accountChanged ? "b@example.com" : "a@example.com").decode()
    computer.duringRequest = { method in
      if method == "sharing.refresh" { session.receive(changed) }
    }
    await session.open()
    computer.duringRequest = nil
    #expect(session.availability(input) == .failed)
    #expect(computer.requests.filter { $0.method == "sharing.publish" }.count == 1)
  }

  @Test(arguments: [false, true])
  func publishedPageKeepsItsActionsWhenTheServiceIsUnreachable(newer: Bool) async throws {
    let version = newer ? 10 : 11
    let session = await session(status(page: version, access: .code, unreached: true))
    let offline = session.snapshot(input)
    #expect(offline.plan.notice == (newer ? .newer : .unreached))
    #expect(offline.plan.refreshProblem == .unreached && offline.plan.canRefresh)
    #expect(offline.plan.open && offline.plan.selected == .code && offline.plan.levels == .on)
    #expect(offline.plan.unpublish == .on && offline.plan.canSend)
    #expect(session.item(from: offline, now: input)?.code == "test")
    await session.perform(.unpublish, from: offline) { input }
    await session.perform(.access(.public), from: offline) { input }
    #expect(computer.requests.isEmpty)
    computer.reply = status(page: version, access: .code)
    await session.open()
    await session.perform(.unpublish, from: offline, confirmed: true) { input }
    let refreshed = session.snapshot(input)
    #expect(refreshed.plan.notice == (newer ? .newer : nil))
    #expect(!refreshed.plan.canRefresh && refreshed.plan.refreshProblem == nil)
    #expect(session.item(from: refreshed, now: input)?.code == "test")
    #expect(computer.requests.map(\.method) == ["host.info", "sharing.refresh"])

    var external: SharingStatus = try status(page: 11, access: .public, unreached: true).decode()
    external.published[0].target = .cloudflare
    session.receive(external)
    let cloud = session.snapshot(input)
    #expect(cloud.plan.notice == nil && !cloud.plan.canRefresh)
    #expect(cloud.plan.buttons == [.copyLink, .send])
  }

  @Test func refreshKeepsTheFailedUnpublishAndStillRequiresConfirmation() async {
    let session = await session(status(page: 11, access: .code, unreached: true))
    computer.write = ["failed": "network", "unchanged": true]
    await session.perform(.unpublish, from: session.snapshot(input), confirmed: true) { input }
    let failed = session.snapshot(input)
    #expect(failed.plan.notice == .failed && failed.plan.canRefresh)
    #expect(failed.plan.refreshProblem == .unreached && failed.plan.unpublish == .on)
    computer.reply = status(page: 11, access: .code)
    await session.open()
    let recovered = session.snapshot(input)
    #expect(recovered.plan.notice == .failed && !recovered.plan.canRefresh)
    #expect(recovered.failed?.what == .unpublish)
    await session.perform(.unpublish, from: failed, confirmed: true) { input }
    await session.perform(.unpublish, from: recovered) { input }
    #expect(computer.requests.map(\.method) == ["sharing.unpublish", "host.info", "sharing.refresh"])
  }

  @Test(arguments: [true, false])
  func unreachedServiceKeepsTheChosenAudienceUntilRefresh(withCloudflare: Bool) async throws {
    let session = await session()
    session.select(.code)
    let before = session.snapshot(input)
    computer.reply = status(cloud: withCloudflare ? "one" : nil, unreached: true)
    session.receive(try computer.reply.decode())
    let cached = session.snapshot(input)
    #expect(cached.plan.notice == .unreached)
    #expect(cached.destination == .kettu && cached.plan.selected == .code)
    #expect(cached.plan.publishTo == withCloudflare)
    await session.perform(.publish, from: before) { input }
    await session.perform(.publish, from: cached) { input }
    await session.open()
    #expect(session.snapshot(input).plan.notice == .unreached)
    computer.reply = status()
    await session.open()
    await session.perform(.publish, from: cached) { input }
    #expect(computer.requests.map(\.method) == ["host.info", "sharing.refresh", "host.info", "sharing.refresh"])
    #expect(session.snapshot(input).plan.notice == nil)
    #expect(session.snapshot(input).plan.selected == .code)
    if withCloudflare {
      session.receive(try status(unreached: true, offered: nil).decode())
      let offline = session.snapshot(input)
      #expect(offline.plan.publishTo && offline.destination == .kettu)
      #expect(offline.plan.notice == .unreached)
      session.select(SharingTarget.cloudflare)
      #expect(session.snapshot(input).plan.note == .cloudflarePublic)
    }
    await session.perform(.publish, from: session.snapshot(input)) { input }
    #expect(computer.requests.count == 5)
    #expect(computer.requests.last?.method == "sharing.publish")
    #expect(computer.requests.last?.params["target"] == (withCloudflare ? "cloudflare" : "kettu"))
    #expect(computer.requests.last?.params["access"] == (withCloudflare ? "public" : "code"))
    let retry = session.snapshot(input)
    session.receive(try status("b@example.com", cloud: "two", unreached: true).decode())
    #expect(session.snapshot(input).plan.notice == .destinationChanged)
    #expect(session.snapshot(input).plan.refreshProblem == .unreached)
    #expect(session.snapshot(input).plan.canRefresh)
    await session.perform(.publish, from: retry) { input }
    #expect(computer.requests.count == 5)
    computer.reply = status("b@example.com", cloud: "two")
    await session.open()
    #expect(session.snapshot(input).plan.refreshProblem == nil)
    #expect(session.snapshot(input).plan.notice == .destinationChanged)
    #expect(computer.requests.dropFirst(5).map(\.method) == ["host.info", "sharing.refresh"])
  }
}
