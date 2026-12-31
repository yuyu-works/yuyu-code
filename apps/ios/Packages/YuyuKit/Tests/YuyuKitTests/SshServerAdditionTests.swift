import Foundation
import Testing

@testable import YuyuKit

@Suite(ShownLanguageScope("en"))
@MainActor
struct SshServerAdditionTests {
  private let probe = "ssh.probeDraft"
  private let check = "ssh.probeServers"
  private let login = "sshVault.upsertCredential"
  private let save = "sshVault.upsertServer"
  private let trust = "sshVault.trustHostKeys"
  private let remove = "sshVault.deleteCredential"
  private let key: JSONValue = [
    "algorithm": "ssh-ed25519", "fingerprint": .string("SHA256:" + String(repeating: "A", count: 43)),
  ]
  private let server = SshServerUpsertInput(alias: "draft", host: "target", username: "user", jumpServerId: "jump")
  private let typed = SshCredentialUpsertInput(name: "new", authType: .sshAgent, agentProvider: .system)

  @MainActor private final class Vault: HostChannel {
    var calls: [(method: String, params: JSONValue)] = []
    var methods: [String] { calls.map(\.method) }
    var result: JSONValue = ["status": "unreachable"]
    var savedProbe: JSONValue = []
    var lostReply = false
    var skipTrust = false
    var changeTarget = false
    var rejected: Set<String> = []
    var server: JSONValue?
    var interruptOn: String?
    var interrupt: (() -> Void)?
    nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      calls.append((method, params))
      if interruptOn == nil || method == interruptOn {
        let action = interrupt
        interrupt = nil
        action?()
      }
      if rejected.contains(method) {
        throw HostRequestError(code: lostReply ? "timeout" : "invalid_params", message: "")
      }
      switch method {
      case "ssh.probeDraft": return result
      case "ssh.cancelDraftProbe": return .null
      case "ssh.probeServers": return savedProbe
      case "sshVault.upsertCredential": return ["id": "c"]
      case "sshVault.upsertServer":
        var row = try #require(params["input"]?.objectValue)
        row["id"] = "s"
        server = .object(row)
        if lostReply { throw HostRequestError(code: "timeout", message: "") }
        return .object(row)
      case "sshVault.deleteCredential": return ["servers": [], "credentials": []]
      case "sshVault.trustHostKeys":
        if !skipTrust, case .array(let entries)? = params["entries"], var row = server?.objectValue {
          row["hostKey"] = entries.first
          if changeTarget { row["host"] = "other" }
          server = .object(row)
        }
        fallthrough
      case "sshVault.get":
        let id = server?["credentialId"] ?? .string("c")
        return ["servers": .array([server].compactMap { $0 }), "credentials": [["id": id]]]
      default:
        Issue.record("Unexpected request")
        return .null
      }
    }

    func start() -> SshServerAddition { SshServerAddition(client: HostClient(channel: self)) }
  }

  private func reply(_ status: SshProbeStatus) -> JSONValue {
    .object((key.objectValue ?? [:]).merging(["status": .string(status.rawValue)]) { _, new in new })
  }

  @Test(arguments: [SshProbeStatus.authFailed, .unreachable, .newFingerprint, .error])
  func closeWithoutWriting(_ status: SshProbeStatus) async {
    let vault = Vault()
    let add = vault.start()
    vault.result = reply(status)
    await add.connect(server, credential: typed)?.value
    if status == .newFingerprint {
      #expect(add.target != nil)
    } else {
      #expect(add.phase == .refused(status))
    }
    await add.cancel()?.value
    #expect(add.phase == .form)
    #expect(vault.methods == [probe])
  }

  @Test(arguments: [false, true], [false, true])
  func verifiedInOrder(saved: Bool, lostReply: Bool) async {
    let vault = Vault()
    vault.lostReply = lostReply
    vault.result = reply(.verified)
    let add = vault.start()
    var input = server
    if saved { input.credentialId = "existing" }
    let first = add.connect(input, credential: saved ? nil : typed)
    input.host = "other"
    input.port = 2222
    await first?.value
    #expect(vault.server?["host"] == "target")
    #expect(vault.server?["port"] == 22)
    var methods = saved ? [probe, save] : [probe, login, save]
    if lostReply { methods.append("sshVault.get") }
    #expect(vault.methods == methods + [trust])
    let params = vault.calls.first?.params
    let expected: JSONValue = saved
      ? ["kind": "saved", "credentialId": "existing"]
      : ["kind": "typed", "authType": "ssh_agent", "agentProvider": "system"]
    #expect(params?["login"] == expected)
    #expect(params?["signIn"] == nil)
    #expect(params?["username"] == "user")
    #expect(params?["jumpServerId"] == "jump")
    #expect(vault.server?["credentialId"]?.stringValue == (saved ? "existing" : "c"))
    let entries: JSONValue = [
      ["serverId": "s", "algorithm": "ssh-ed25519", "fingerprint": key["fingerprint"] ?? .null]
    ]
    #expect(vault.calls.last?.params["entries"] == entries)
    #expect(add.phase == .saved)
  }

  @Test(arguments: [22, 2222])
  func frozenTargetAndTrust(port: Int) async {
    let vault = Vault()
    let add = vault.start()
    var input = server
    input.port = port
    vault.result = reply(.newFingerprint)
    let first = add.connect(input, credential: typed)
    input.host = "other"
    input.port += 1
    await first?.value
    #expect(add.target == "target:\(port)")
    #expect(vault.calls.first?.params["trustedKey"] == nil)
    vault.result = reply(.authFailed)
    await add.trust()?.value
    #expect(add.phase == .refused(.authFailed))
    #expect(vault.calls.last?.params["trustedKey"] == key)
    #expect(vault.calls.last?.params["port"]?.intValue == port)
    #expect(vault.calls.last?.params["host"] == "target")
    var corrected = typed
    corrected.agentProvider = .onePassword
    input = server
    input.port = port
    vault.result = ["status": "git_only"]
    await add.connect(input, credential: corrected)?.value
    #expect(vault.methods == [probe, probe, probe, login, save, trust])
    #expect(vault.calls.last { $0.method == probe }?.params["trustedKey"] == key)
    #expect(vault.calls.last { $0.method == login }?.params["input"]?["agentProvider"] == "1password")
  }

  @Test func changingJumpDropsTrust() async {
    let vault = Vault()
    let add = vault.start()
    vault.result = reply(.newFingerprint)
    await add.connect(server, credential: typed)?.value
    vault.result = reply(.authFailed)
    await add.trust()?.value
    var direct = server
    direct.jumpServerId = nil
    await add.connect(direct, credential: typed)?.value
    #expect(vault.calls.last?.params["trustedKey"] == nil)
    #expect(vault.calls.last?.params["jumpServerId"] == nil)
  }

  @Test func cancelAndIgnoreLateSuccess() async {
    let vault = Vault()
    let add = vault.start()
    vault.result = reply(.verified)
    var cancellation: Task<Void, Never>?
    vault.interrupt = { cancellation = add.cancel() }
    let first = add.connect(server, credential: typed)
    let second = add.connect(server, credential: typed)
    #expect(second == nil)
    await first?.value
    await cancellation?.value
    #expect(vault.methods == [probe, "ssh.cancelDraftProbe"])
    let id = vault.calls.first?.params["requestId"]?.stringValue
    #expect(id != nil && id == vault.calls.last?.params["requestId"]?.stringValue)
  }

  @Test func keepFinishesSavingAfterClose() async {
    let vault = Vault()
    var closed = false
    let add = SshServerAddition(client: HostClient(channel: vault)) { _, dismissed, connection in
      closed = dismissed
      #expect(connection == nil)
    }
    await add.connect(server, credential: typed)?.value
    vault.interrupt = { _ = add.cancel() }
    await add.keep(server, credential: typed)?.value
    #expect(closed)
    #expect(vault.methods == [probe, login, save])
    #expect(add.phase == .saved)
  }

  @Test(arguments: [false, true])
  func rejectedServerOnlyRemovesNewLogin(saved: Bool) async {
    let vault = Vault()
    vault.rejected = [save]
    let add = vault.start()
    var input = server
    if saved { input.credentialId = "existing" }
    await add.connect(input, credential: saved ? nil : typed)?.value
    await add.keep(input, credential: saved ? nil : typed)?.value
    #expect(vault.methods == (saved ? [probe, save] : [probe, login, save, remove]))
    if !saved { #expect(vault.calls.last?.params["id"] == "c") }
  }

  @Test func noReplyWithoutWriteRequiresARead() async {
    let vault = Vault()
    vault.lostReply = true
    vault.rejected = [save, remove]
    let add = vault.start()
    await add.connect(server, credential: typed)?.value
    await add.keep(server, credential: typed)?.value
    #expect(vault.methods == [probe, login, save, "sshVault.get", remove])
    #expect(add.phase == .loginLeft)
  }

  @Test func unknownSaveAndFailedTrustNeverRemoveLogin() async {
    for failure in ["sshVault.get", trust, "skipped", "changed"] {
      let vault = Vault()
      vault.result = reply(.verified)
      vault.lostReply = true
      vault.skipTrust = failure == "skipped"
      vault.changeTarget = failure == "changed"
      vault.rejected = [failure]
      let add = SshServerAddition(client: HostClient(channel: vault)) { _, _, connection in
        #expect(connection == nil)
      }
      await add.connect(server, credential: typed)?.value
      #expect(add.phase == (failure == "sshVault.get" ? .unconfirmed : .trustFailed))
      #expect(!vault.methods.contains(remove))
    }
  }

  @Test(arguments: ["existing", "changed", "empty"])
  func keepUsesEditedForm(_ edit: String) async {
    let vault = Vault()
    let add = vault.start()
    vault.result = reply(.authFailed)
    var input = server
    await add.connect(input, credential: typed)?.value
    switch edit {
    case "existing": input.credentialId = "existing"
    case "changed":
      input.host = "other"
      input.port = 2222
      input.jumpServerId = nil
    default: input.username = ""
    }
    await add.keep(input, credential: input.credentialId == nil ? typed : nil)?.value
    if edit == "empty" {
      #expect(vault.methods == [probe])
    } else {
      #expect(vault.methods == (edit == "existing" ? [probe, save] : [probe, login, save]))
      input.credentialId = input.credentialId ?? "c"
      #expect(vault.calls.last?.params["input"] == input.json)
    }
  }

  private var offered: JSONValue {
    ["serverId": "s", "alias": "draft", "host": "target", "port": 22, "username": "user",
     "status": "new_fingerprint", "algorithm": "ssh-ed25519", "fingerprint": key["fingerprint"] ?? .null]
  }

  @Test(arguments: ["trust", "decline", "close", "empty", "missing", "wrong", "rebound"])
  func gitOnlyNeedsConfirmationWithoutKey(_ action: String) async {
    let vault = Vault()
    var connection: SshServerAddition.Connection?
    let add = SshServerAddition(client: HostClient(channel: vault)) { _, _, result in connection = result }
    vault.result = ["status": "git_only", "latencyMs": 31]
    var answer = offered.objectValue ?? [:]
    if action == "wrong" { answer["host"] = "other" }
    if action == "missing" { answer.removeValue(forKey: "fingerprint") }
    vault.savedProbe = action == "empty" ? [] : [.object(answer)]
    await add.connect(server, credential: typed)?.value
    #expect(vault.methods == [probe, login, save, check])
    #expect(connection == nil)
    #expect(vault.calls.last?.params["serverIds"] == ["s"])
    if ["empty", "missing", "wrong"].contains(action) {
      #expect(add.phase == .trustFailed)
      return
    }
    guard case .confirm(let result) = add.phase else {
      Issue.record("The saved server needs a fingerprint check")
      return
    }
    #expect(add.target == "target:22")
    #expect(result.serverId == "s")
    #expect(result.fingerprint == key["fingerprint"]?.stringValue)
    if action == "rebound" {
      var row = vault.server?.objectValue ?? [:]
      row["credentialId"] = "other"
      vault.server = .object(row)
      await add.trust()?.value
      #expect(add.phase == .trustFailed)
      #expect(vault.methods == [probe, login, save, check, "sshVault.get"])
    } else if action == "trust" {
      let first = add.trust()
      #expect(add.trust() == nil)
      await first?.value
      #expect(vault.methods == [probe, login, save, check, "sshVault.get", trust])
      #expect(add.phase == .saved)
      #expect(connection != nil)
    } else {
      if action == "close" { await add.cancel()?.value } else { add.refuse() }
      #expect(add.phase == .trustFailed)
      #expect(vault.methods == [probe, login, save, check])
    }
  }

  @Test func closeDuringSavedKeyLookup() async {
    let vault = Vault()
    var notified = false
    let add = SshServerAddition(client: HostClient(channel: vault)) { phase, dismissed, connection in
      notified = dismissed && phase == .trustFailed && connection == nil
    }
    vault.result = reply(.newFingerprint)
    await add.connect(server, credential: typed)?.value
    add.refuse()
    #expect(add.phase == .form)
    vault.result = ["status": "git_only", "latencyMs": 31]
    vault.savedProbe = [offered]
    vault.interruptOn = check
    vault.interrupt = { _ = add.cancel() }
    await add.connect(server, credential: typed)?.value
    #expect(vault.methods == [probe, probe, login, save, check])
    #expect(vault.calls.last { $0.method == probe }?.params["trustedKey"] == nil)
    #expect(add.target == nil)
    #expect(notified)
  }

  @Test(arguments: [SshProbeStatus.verified, .gitOnly])
  func refreshedListKeepsProbe(_ status: SshProbeStatus) async throws {
    let vault = Vault()
    let client = HostClient(channel: vault)
    var added: SshServerAddition.Connection?
    let add = SshServerAddition(client: client) { _, _, result in added = result }
    if status == .gitOnly {
      vault.result = reply(.newFingerprint)
      await add.connect(server, credential: typed)?.value
      vault.result = ["status": "git_only", "latencyMs": 37]
      await add.trust()?.value
    } else {
      var response = reply(status).objectValue ?? [:]
      response["latencyMs"] = 37
      vault.result = .object(response)
      await add.connect(server, credential: typed)?.value
    }
    let snapshot = try await client.sshVaultDetails()
    let row = try #require(snapshot.activeServers.first)
    #expect(row.lastCheck == nil)
    let connection = try #require(added)
    var probes: [String: SshProbeResult] = [:]
    var changed = snapshot
    changed.servers[0].host = "other"
    connection.apply(to: &probes, after: changed)
    #expect(probes.isEmpty)
    connection.apply(to: &probes, after: snapshot)
    #expect(probes["s"]?.serverId == row.id)
    #expect(probes["s"]?.latencyMs == 37)
    let health = SshServerHealth.status(of: row, probes: probes)
    #expect(health == (status == .verified ? .ready(ms: 37) : .gitOnly))
    let tally = SshServerHealth.tally(snapshot.activeServers, probes: probes)
    #expect(tally.ready == (status == .verified ? 1 : 0))
    #expect(tally.waiting == 0)
    let attempts = status == .verified ? [probe] : [probe, probe]
    #expect(vault.methods == attempts + [login, save, trust, "sshVault.get"])
  }

  @Test(arguments: [false, true])
  func compareChangedKey(afterTrust: Bool) async {
    let vault = Vault()
    let add = vault.start()
    let before = key["fingerprint"] ?? .null
    let now = JSONValue.string("SHA256:" + String(repeating: "B", count: 43))
    let mismatch: JSONValue = [
      "status": "mismatch", "expectedAlgorithm": "ssh-ed25519", "expectedFingerprint": before,
      "algorithm": "ssh-ed25519", "fingerprint": now, "errorCode": "host_key_changed",
    ]
    vault.result = afterTrust ? reply(.newFingerprint) : mismatch
    var input = server
    input.port = 2222
    let first = add.connect(input, credential: typed)
    input.host = "other"
    await first?.value
    if afterTrust {
      vault.result = mismatch
      await add.trust()?.value
    }
    guard case .confirm(let result) = add.phase else {
      Issue.record("Both fingerprints should be available for comparison")
      return
    }
    #expect(add.target == "target:2222")
    #expect(result.status == .mismatch)
    #expect(result.expectedFingerprint == before.stringValue)
    #expect(result.fingerprint == now.stringValue)
    #expect(add.trust() == nil)
    if afterTrust { add.refuse() } else { await add.cancel()?.value }
    #expect(add.phase == .form)
    #expect(vault.methods == (afterTrust ? [probe, probe] : [probe]))
  }

  @Test(arguments: ["changed", "unverified", "unreachable"])
  func jumpFailureIsNotTargetTrust(_ reason: String) async {
    let vault = Vault()
    let add = vault.start()
    var failure: JSONObject = ["status": "unreachable", "errorCode": "jump_host_failed", "error": "raw"]
    if reason != "unreachable" { failure["jumpKey"] = ["reason": .string(reason)] }
    vault.result = .object(failure)
    await add.connect(server, credential: typed)?.value
    let expected: SshServerAddition.Reason
    switch reason {
    case "changed": expected = .jumpChanged
    case "unverified": expected = .jumpUnverified
    default: expected = .jumpFailed
    }
    #expect(add.phase == .refused(.unreachable, reason: expected))
    #expect(add.target == nil)
    #expect(add.trust() == nil)
    #expect(vault.methods == [probe])
  }
}
