import Foundation
import Testing

@testable import YuyuKit

@MainActor
private final class ShareComputer: HostChannel {
  var requests: [(method: String, params: JSONValue)] = []
  var info: JSONValue = ["sharing": true]
  var reply: JSONValue = .null
  var write: JSONValue = ["failed": "network"]
  var duringRequest: ((String) -> Void)?

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    requests.append((method, params))
    duringRequest?(method)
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
    access: ShareAccess = .private, pending: String? = nil, unreached: Bool = false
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
    if let pending { result["unanswered"] = [["id": .string(pending), "access": "private", "otherAccount": false]] }
    return .object(result)
  }

  private func session(_ initial: JSONValue? = nil) async -> ShareSession {
    computer.reply = initial ?? status()
    let session = ShareSession(id: "a", client: HostClient(channel: computer))
    await session.load()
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

  @Test func changedEventWinsOverAnOlderRefresh() async throws {
    for event in [status(nil), status("other@example.com"), status(page: 11)] {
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
}
