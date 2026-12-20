import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// The built-in example: it answers on this device alone, plays answers and messages back, turns
/// other actions down and leaves the settings as they were.
@Suite(.serialized) struct SampleTests {
  /// Counts the shared session's requests that would leave this device, and fails them.
  private final class Trap: URLProtocol {
    static let caught = Mutex<[String]>([])

    override class func canInit(with request: URLRequest) -> Bool {
      guard let host = request.url?.host(), !["127.0.0.1", "localhost", "::1"].contains(host) else { return false }
      return true
    }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
      Self.caught.withLock { $0.append(request.url?.absoluteString ?? "") }
      client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
    }
    override func stopLoading() {}
  }

  private func waited(_ channel: SampleChannel, from snapshot: SessionSnapshot) async throws -> ThreadState {
    var thread = try ThreadState(snapshot: snapshot)
    var seq = snapshot.seq
    for await message in channel.messages() {
      guard case .event(let json) = message, json["type"]?.stringValue == "session.patches" else { continue }
      let batch: PatchBatch = try #require(json["batch"]).decode()
      seq = try thread.apply([batch], after: seq)
      if thread.session.status == .ready { return thread }
    }
    return thread
  }

  @Test func readsWithoutTheNetwork() async throws {
    URLProtocol.registerClass(Trap.self)
    defer { URLProtocol.unregisterClass(Trap.self) }
    for channel in [SampleChannel.mac {}, .pc {}] {
      let client = HostClient(channel: channel)
      let sessions = try await client.sessions()
      #expect(sessions.count == 2)
      #expect(try await client.projects().count == 1)
      #expect(try await client.agents().map(\.id) == ["claude-code", "codex"])
      #expect(try await client.agentOptions().isEmpty)
      let now = Date.now.timeIntervalSince1970 * 1000
      #expect(try await client.usageTotal(from: now - 7 * 86_400_000, to: now).total > 0)
      _ = try await client.usageStatus()
      for session in sessions { _ = try ThreadState(snapshot: try await client.watchAndOpen(session.id)) }
    }
    let account = YuyuAccount(
      service: AccountService(fetch: SampleAccount.fetch), store: SampleAccount.store(),
      client: AccountClientInfo(name: "", os: "", arch: "", version: nil), language: { "en" })
    #expect(await account.check() == .signedOut)
    _ = try? await account.submitReport(bundle: Data(), description: "", version: "", platform: "")
    let regions = SampleAccount.regions(main: Relay.main)
    await regions.setActive(true)
    await regions.setForeground(true)
    await regions.measureAll()
    await regions.setActive(false)
    #expect(Trap.caught.withLock { $0 } == [])
  }

  @Test(arguments: ["allow-once", "reject-once"])
  func playsAnAnswerBack(option: String) async throws {
    let channel = SampleChannel.mac(pace: .zero) {}
    let client = HostClient(channel: channel)
    let opened = try await client.watchAndOpen(Sample.waitingSession)
    #expect(try await client.requests(Sample.waitingSession).entries.count == 1)
    try await client.respondToPermission(Sample.waitingSession, requestId: Sample.request, optionId: option)
    let thread = try await waited(channel, from: opened)
    guard case .tool(let command) = thread.entries.first(where: { $0.id == Sample.command }) else {
      Issue.record("The command is gone")
      return
    }
    #expect(command.status == (option == "allow-once" ? .completed : .failed))
    #expect(command.permission == nil)
    #expect(try await client.requests(Sample.waitingSession).entries.isEmpty)
    // Opened again it is the same thread, and the list no longer waits on it.
    let again = try ThreadState(snapshot: try await client.watchAndOpen(Sample.waitingSession))
    #expect(again.entries.map(\.id) == thread.entries.map(\.id))
    #expect(try await client.sessions().allSatisfy { $0.permissionCount == 0 })
  }

  @Test func answersAMessage() async throws {
    let channel = SampleChannel.pc(pace: .zero) {}
    let client = HostClient(channel: channel)
    let opened = try await client.watchAndOpen("sample-export")
    #expect(try await client.queue("sample-export", content: [.text("Hello")]) == nil)
    let thread = try await waited(channel, from: opened)
    #expect(thread.entries.count == opened.entries.count + 3)
  }

  @Test func turnsOtherActionsDown() async throws {
    let refusals = Mutex(0)
    let channel = SampleChannel.mac { refusals.withLock { $0 += 1 } }
    let client = HostClient(channel: channel)
    await #expect(throws: CancellationError.self) { try await client.archive("sample-grid") }
    await #expect(throws: CancellationError.self) { try await client.cancel("sample-grid") }
    #expect(refusals.withLock { $0 } == 2)
    // What only reads is left out quietly.
    await #expect(throws: HostRequestError.self) { _ = try await channel.request("settings.get", .null) }
    #expect(refusals.withLock { $0 } == 2)
    #expect(SampleChannel.acts("sessions.setConfigOption"))
    #expect(SampleChannel.acts("settings.update"))
    #expect(SampleChannel.acts("sessions.sideAsk"))
    #expect(SampleChannel.acts("sessions.markUnread"))
    #expect(!SampleChannel.acts("sessions.sideAgents"))
    #expect(!SampleChannel.acts("workflows.settings"))
    #expect(!SampleChannel.acts("sessions.runningWork"))
    #expect(!SampleChannel.acts("updates.status"))
  }

  @Test func leavesTheSettingsAsTheyWere() throws {
    let name = "sample-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    defaults.set("mine", forKey: "computerFilter")
    let before = try #require(defaults.persistentDomain(forName: name)) as NSDictionary
    let kept = SampleDefaults(defaults, domain: name)

    // Nothing was kept, so nothing is undone.
    kept.restore()
    #expect(defaults.string(forKey: "computerFilter") == "mine")

    kept.keep()
    defaults.set("sample-mac", forKey: "computerFilter")
    defaults.set(["sample-mac"], forKey: "recents")
    // As at the next launch, of an app ended while the example showed.
    SampleDefaults(defaults, domain: name).restore()
    #expect(try #require(defaults.persistentDomain(forName: name)) as NSDictionary == before)
  }
}
