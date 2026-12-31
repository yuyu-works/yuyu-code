import Foundation
import Testing

@testable import YuyuKit

@Suite(ShownLanguageScope("en"))
@MainActor
struct SshServerAdditionTests {
  /// Answer the real wire calls. Interrupt a request before its receipt reaches the caller.
  @MainActor
  private final class Vault: HostChannel {
    var status = SshProbeStatus.authFailed
    var interrupt: ((String) -> Void)?
    var failing: String?
    var failureCode = "invalid_params"
    var credential = "c"
    var servers: [JSONValue] = []
    var credentials: [JSONValue] = []
    var calls: [String] = []
    var writes: [String?] = []
    var removed: [String] = []
    var ignoreRemoval = false
    var cascade = false

    nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      calls.append(method)
      interrupt?(method)
      if method == failing { throw HostRequestError(code: failureCode, message: "") }
      switch method {
      case "sshVault.upsertCredential":
        writes.append(params["input"]?["id"]?.stringValue)
        let item: JSONValue = ["id": .string(credential), "authType": "ssh_agent"]
        if !credentials.contains(item) { credentials.append(item) }
        return item
      case "sshVault.upsertServer":
        writes.append(params["input"]?["id"]?.stringValue)
        let linked = try #require(params["input"]?["credentialId"]?.stringValue)
        let item: JSONValue = ["id": "s", "credentialId": .string(linked), "updatedAt": 1]
        servers = [item]
        return item
      case "ssh.probeServers":
        #expect(params["serverIds"] == ["s"])
        return [
          ["serverId": "s", "status": .string(status.rawValue), "algorithm": "a", "fingerprint": "f"]
        ]
      case "sshVault.trustHostKeys":
        guard case .array(let entries)? = params["entries"] else {
          Issue.record("Missing trust entries")
          return .null
        }
        #expect(entries.first?["serverId"] == "s")
        #expect(entries.first?["fingerprint"] == "f")
        var server = try #require(servers.first?.objectValue)
        server["updatedAt"] = 2
        servers = [.object(server)]
      case "sshVault.bulkUpdateServers":
        #expect(params["ids"] == ["s"])
        #expect(params["patch"]?["credentialId"] == .null)
        servers = [["id": "s", "updatedAt": 3]]
      case "sshVault.deleteServers":
        #expect(params["ids"] == ["s"])
        removed.append("s")
        if !ignoreRemoval {
          if cascade, let linked = servers.first?["credentialId"] {
            credentials.removeAll { $0["id"] == linked }
          }
          servers = []
        }
      case "sshVault.deleteCredential":
        let id = try #require(params["id"]?.stringValue)
        removed.append(id)
        credentials.removeAll { $0["id"]?.stringValue == id }
      case "sshVault.get": break
      default: Issue.record("Unexpected request")
      }
      return ["servers": .array(servers), "credentials": .array(credentials)]
    }

    var client: HostClient { HostClient(channel: self) }
    func start() -> SshServerAddition { SshServerAddition(client: client, snapshot: .empty) }
  }

  private var server: SshServerUpsertInput { SshServerUpsertInput(alias: "", host: "", username: "") }
  private var login: SshServerAddition.SignIn {
    .new(SshCredentialUpsertInput(name: "new", authType: .sshAgent, agentProvider: .system))
  }

  @Test(arguments: [SshProbeStatus.authFailed, .unreachable, .error, .newFingerprint, .mismatch])
  func closeAfterProbe(_ status: SshProbeStatus) async {
    let vault = Vault()
    vault.status = status
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    #expect(vault.removed.isEmpty)
    if status == .newFingerprint || status == .mismatch {
      #expect(add.fingerprint?.status == status)
    } else {
      #expect(add.refusal == status)
    }
    let pending = await add.close()?.value
    #expect(pending == nil)
    #expect(vault.removed == ["s", "c"])
  }

  @Test func trustStillNeedsAConnection() async {
    let vault = Vault()
    vault.status = .newFingerprint
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    vault.status = .authFailed
    await add.trust()?.value
    #expect(vault.calls.suffix(2) == ["sshVault.trustHostKeys", "ssh.probeServers"])
    #expect(add.refusal == .authFailed)
    await add.close()?.value
    #expect(vault.removed == ["s", "c"])
  }

  @Test func partialSaveHasNoServerToRemove() async {
    let vault = Vault()
    vault.failing = "sshVault.upsertServer"
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    await add.close()?.value
    #expect(vault.removed == ["c"])
    #expect(!vault.calls.contains("sshVault.deleteServers"))
  }

  @Test(arguments: [SshProbeStatus.verified, .gitOnly, .authFailed, .newFingerprint])
  func keepSuccessOrExplicitChoice(_ status: SshProbeStatus) async {
    let vault = Vault()
    vault.status = status
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    if status == .authFailed { add.keep() }
    if status == .newFingerprint {
      vault.status = .verified
      await add.trust()?.value
    }
    #expect(add.kept)
    await add.close()?.value
    #expect(vault.removed.isEmpty)
  }

  @Test func protectSavedSignInFromCascadingDelete() async {
    let vault = Vault()
    vault.cascade = true
    vault.credentials = [["id": "existing"]]
    let add = vault.start()
    await add.connect(server, signIn: .kept("existing"))?.value
    await add.close()?.value
    #expect(vault.credentials == [["id": "existing"]])
    #expect(!vault.calls.contains("sshVault.upsertCredential"))
    #expect(vault.calls.suffix(2) == ["sshVault.bulkUpdateServers", "sshVault.deleteServers"])
    #expect(vault.removed == ["s"])
  }

  @Test func neverDeleteWhileSavedSignInIsAttached() async {
    let vault = Vault()
    vault.failing = "sshVault.bulkUpdateServers"
    let add = vault.start()
    await add.connect(server, signIn: .kept("existing"))?.value
    let pending = await add.close()?.value
    #expect(pending?.serverID == "s")
    #expect(pending?.credentialIDs == [])
    #expect(vault.removed.isEmpty)
  }

  @Test func editIsNotAnAddition() async {
    let vault = Vault()
    let add = vault.start()
    var editing = server
    editing.id = "existing"
    await add.connect(editing, signIn: login)?.value
    await add.close()?.value
    #expect(vault.calls.isEmpty)
  }

  @Test(arguments: ["sshVault.upsertCredential", "sshVault.upsertServer", "ssh.probeServers", "sshVault.trustHostKeys"])
  func closeDuringRequest(_ method: String) async {
    let vault = Vault()
    let add = vault.start()
    var cleanup: Task<SshAdditionCleanup?, Never>?
    vault.interrupt = { [weak add] call in
      if call == method { cleanup = add?.close() }
    }
    vault.status = .newFingerprint
    await add.connect(server, signIn: login)?.value
    if method == "sshVault.trustHostKeys" { await add.trust()?.value }
    #expect(cleanup != nil)
    await cleanup?.value
    #expect(vault.removed == (method == "sshVault.upsertCredential" ? ["c"] : ["s", "c"]))
    #expect(vault.calls.filter { $0 == "ssh.probeServers" }.count <= 1)
  }

  @Test func closeTwiceAndRetryConnectionUseTheSameEntries() async {
    let vault = Vault()
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    await add.connect(server, signIn: login)?.value
    #expect(vault.writes == [nil, nil, "c", "s"])
    let first = add.close()
    let second = add.close()
    await first?.value
    await second?.value
    #expect(vault.removed == ["s", "c"])
  }

  @Test func replacementOnlyKeepsTheLoginThatConnected() async {
    let vault = Vault()
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    vault.credential = "second"
    vault.status = .verified
    await add.connect(server, signIn: login)?.value
    await add.close()?.value
    #expect(vault.removed == ["c"])
  }

  @Test func alreadyRemovedByServerDelete() async {
    let vault = Vault()
    vault.cascade = true
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    let pending = await add.close()?.value
    #expect(pending == nil)
    #expect(vault.removed == ["s"])
    #expect(vault.credentials.isEmpty)
  }

  @Test func retryAfterPartialSaveUpdatesTheSameLogin() async {
    let vault = Vault()
    vault.failing = "sshVault.upsertServer"
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    vault.failing = nil
    await add.connect(server, signIn: login)?.value
    await add.close()?.value
    #expect(vault.writes == [nil, "c", nil])
    #expect(vault.removed == ["s", "c"])
  }

  @Test func missingReceiptDoesNotCreateAnotherCopy() async {
    let vault = Vault()
    vault.failing = "sshVault.upsertServer"
    vault.failureCode = "timeout"
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    #expect(add.unconfirmed)
    vault.failing = nil
    await add.connect(server, signIn: login)?.value
    await add.close()?.value
    #expect(vault.calls.filter { $0 == "sshVault.upsertServer" }.count == 1)
    #expect(vault.removed == ["c"])
  }

  @Test func retryProtectsALoginEditedWhileOffline() async throws {
    let vault = Vault()
    vault.cascade = true
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    vault.failing = "sshVault.get"
    vault.failureCode = "offline"
    let result = await add.close()?.value
    let pending = try #require(result)
    vault.failing = nil
    vault.credentials = [["id": "c", "updatedAt": 4]]
    let left = await pending.remove(using: vault.client)
    #expect(left?.changed == true)
    #expect(vault.removed.isEmpty)
    #expect(vault.credentials.count == 1)
  }

  @Test func retryOnlyWhatIsLeft() async throws {
    let vault = Vault()
    let add = vault.start()
    await add.connect(server, signIn: login)?.value
    vault.ignoreRemoval = true
    let first = await add.close()?.value
    let pending = try #require(first)
    #expect(pending.serverID == "s")
    #expect(pending.credentialIDs == ["c"])
    #expect(vault.removed == ["s"])
    vault.ignoreRemoval = false
    vault.failing = "sshVault.deleteCredential"
    let next = await pending.remove(using: vault.client)
    let last = try #require(next)
    #expect(last.serverID == nil)
    #expect(last.credentialIDs == ["c"])
    vault.failing = nil
    let done = await last.remove(using: vault.client)
    #expect(done == nil)
    #expect(vault.removed == ["s", "s", "c"])
  }
}
