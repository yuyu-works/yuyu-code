import Foundation
import Observation

/// One manual add dialog. Only a successful probe or an explicit Keep starts a write.
@MainActor @Observable
public final class SshServerAddition {
  public enum Phase: Equatable, Sendable {
    case form, probing, confirm(SshProbeResult), refused(SshProbeStatus, reason: Reason? = nil)
    case saving, saved, failed, unconfirmed, loginLeft, trustFailed
  }

  /// Only a successful sign-in with a confirmed key can mark a refreshed row as ready.
  public struct Connection: Sendable {
    fileprivate let result: SshProbeResult
    fileprivate let jumpServerId: String?
    fileprivate let credentialId: String?

    public func apply(to probes: inout [String: SshProbeResult], after snapshot: SshVaultFullSnapshot) {
      guard probes[result.serverId] == nil,
        let row = snapshot.servers.first(where: { $0.id == result.serverId }), row.deletedAt == nil,
        row.alias == result.alias, row.host == result.host, row.port == result.port, row.username == result.username,
        row.jumpServerId == jumpServerId, row.credentialId == credentialId,
        row.hostKey?.algorithm == result.algorithm, row.hostKey?.fingerprint == result.fingerprint
      else { return }
      probes[row.id] = result
    }
  }

  public enum Reason: Equatable, Sendable {
    case jumpChanged, jumpUnverified, jumpFailed, untrustedKey, unreadableHosts, unreadableKey, agentUnavailable
  }

  private struct Reply: Decodable {
    struct JumpKey: Decodable { let reason: String? }
    let jumpKey: JumpKey?
    let errorCode: String?
    let expectedAlgorithm: String?
    let expectedFingerprint: String?
    let status: SshProbeStatus
    let latencyMs: Double?
    let algorithm: String?
    let fingerprint: String?

    // The host's free-form error and jump alias can include private information.
    var reason: Reason? {
      if jumpKey != nil || errorCode == "jump_host_failed" {
        switch jumpKey?.reason {
        case "changed": return .jumpChanged
        case "unverified": return .jumpUnverified
        default: return .jumpFailed
        }
      }
      switch errorCode {
      case "host_key_untrusted": return .untrustedKey
      case "known_hosts_unreadable": return .unreadableHosts
      case "key_file_missing", "key_file_unreadable": return .unreadableKey
      case "agent_unavailable": return .agentUnavailable
      default: return nil
      }
    }
  }

  private typealias Draft = (server: SshServerUpsertInput, credential: SshCredentialUpsertInput?)
  private let client: HostClient
  private let existing: Set<String>
  private let finished: @MainActor (Phase, Bool, Connection?) -> Void
  private var dismissed = false
  private var draft: Draft?
  private var requestID: String?
  private var trusted: SshHostKey?
  private var keyCheck: Task<[SshProbeResult], any Error>?
  private var awaitingKey: (server: SshVaultServer, input: SshServerUpsertInput, reply: Reply)?
  public private(set) var phase = Phase.form

  public init(
    client: HostClient, snapshot: SshVaultFullSnapshot = .empty,
    finished: @escaping @MainActor (Phase, Bool, Connection?) -> Void = { _, _, _ in }
  ) {
    self.client = client
    self.finished = finished
    existing = Set(snapshot.servers.map(\.id) + snapshot.credentials.map(\.id))
  }

  public var target: String? {
    guard case .confirm(let probe) = phase else { return nil }
    let host = probe.host.contains(":") ? "[\(probe.host)]" : probe.host
    return "\(host):\(probe.port)"
  }

  public var canConnect: Bool {
    switch phase {
    case .form, .refused, .failed: true
    default: false
    }
  }

  private func valid(_ server: SshServerUpsertInput, _ credential: SshCredentialUpsertInput?) -> Bool {
    guard server.id == nil, credential?.id == nil, !server.host.isEmpty, !server.username.isEmpty,
      (1...65535).contains(server.port) else { return false }
    if let saved = server.credentialId { return !saved.isEmpty && credential == nil }
    guard let credential else { return false }
    switch credential.authType {
    case .managedPassword: return credential.password?.isEmpty == false
    case .managedKey: return credential.privateKey?.isEmpty == false
    case .keyFile: return credential.keyFilePath?.isEmpty == false
    case .sshAgent: return credential.agentProvider != .custom || credential.agentSocketPath?.isEmpty == false
    }
  }

  @discardableResult
  public func connect(_ server: SshServerUpsertInput, credential: SshCredentialUpsertInput?) -> Task<Void, Never>? {
    guard canConnect, valid(server, credential) else { return nil }
    let old = draft?.server
    if old?.host != server.host || old?.port != server.port || old?.jumpServerId != server.jumpServerId {
      trusted = nil
    }
    draft = (server, credential)
    return probe((server, credential))
  }

  public func refuse() {
    guard case .confirm = phase else { return }
    if awaitingKey != nil {
      awaitingKey = nil
      phase = .trustFailed
      finished(phase, dismissed, nil)
      return
    }
    draft = nil
    trusted = nil
    phase = .form
  }

  @discardableResult
  public func trust() -> Task<Void, Never>? {
    guard case .confirm(let result) = phase, result.status == .newFingerprint,
      let key = Self.key(result.algorithm, result.fingerprint) else { return nil }
    if let pending = awaitingKey {
      awaitingKey = nil
      phase = .saving
      return Task {
        var connection: Connection?
        defer { finished(phase, dismissed, connection) }
        // A saved probe has no jump or credential ID. Check both before accepting its key.
        guard let snapshot = try? await client.sshVaultDetails(),
          let current = snapshot.servers.first(where: { $0.id == pending.server.id }),
          matches(current, pending.input) else {
          phase = .trustFailed
          return
        }
        connection = await record(key, on: current, input: pending.input, reply: pending.reply)
      }
    }
    guard let draft else { return nil }
    trusted = key
    return probe(draft)
  }

  @discardableResult
  public func keep(_ server: SshServerUpsertInput, credential: SshCredentialUpsertInput?) -> Task<Void, Never>? {
    guard case .refused = phase, valid(server, credential) else { return nil }
    draft = nil
    trusted = nil
    phase = .saving
    return Task { await save((server, credential), reply: nil) }
  }

  @discardableResult
  public func cancel() -> Task<Void, Never>? {
    if phase == .saving {
      dismissed = true
      keyCheck?.cancel()
      return nil
    }
    if awaitingKey != nil {
      dismissed = true
      refuse()
      return nil
    }
    draft = nil
    trusted = nil
    phase = .form
    guard let id = requestID else { return nil }
    requestID = nil
    return Task { _ = try? await client.send("ssh.cancelDraftProbe", ["requestId": .string(id)]) }
  }

  private static func fingerprint(_ value: String?) -> String? {
    guard let value, value.range(of: #"^SHA256:[A-Za-z0-9+/]{43}\z"#, options: .regularExpression) != nil
    else { return nil }
    return value
  }

  private static func key(_ algorithm: String?, _ value: String?) -> SshHostKey? {
    guard let algorithm, let fingerprint = Self.fingerprint(value),
      algorithm.range(of: #"^[A-Za-z0-9._@+-]{1,128}\z"#, options: .regularExpression) != nil
    else { return nil }
    return SshHostKey(algorithm: algorithm, fingerprint: fingerprint)
  }

  private func probe(_ draft: Draft) -> Task<Void, Never> {
    let id = UUID().uuidString
    let server = draft.server
    var login: JSONObject
    if let saved = server.credentialId {
      login = ["kind": "saved", "credentialId": .string(saved)]
    } else {
      login = draft.credential?.json.objectValue ?? [:]
      login.removeValue(forKey: "name")
      login["kind"] = "typed"
    }
    var params: JSONObject = [
      "requestId": .string(id), "host": .string(server.host), "port": .int(server.port),
      "username": .string(server.username), "login": .object(login),
    ]
    if let jump = server.jumpServerId { params["jumpServerId"] = .string(jump) }
    if let trusted {
      params["trustedKey"] = ["algorithm": .string(trusted.algorithm), "fingerprint": .string(trusted.fingerprint)]
    }
    requestID = id
    phase = .probing
    return Task {
      guard requestID == id else { return }
      let reply: Reply? = try? await client.call("ssh.probeDraft", .object(params))
      guard requestID == id else { return }
      requestID = nil
      guard let reply else {
        phase = .refused(.error)
        return
      }
      if let reason = reply.reason {
        phase = .refused(reply.status, reason: reason)
        return
      }
      switch reply.status {
      case .verified, .gitOnly:
        phase = .saving
        await save(draft, reply: reply)
      case .newFingerprint, .mismatch:
        let key = Self.key(reply.algorithm, reply.fingerprint)
        guard reply.status == .mismatch || key != nil else {
          phase = .refused(.error)
          return
        }
        let expected = Self.key(reply.expectedAlgorithm, reply.expectedFingerprint)
        phase = .confirm(
          SshProbeResult(
            serverId: "", alias: server.alias, host: server.host, port: server.port, status: reply.status,
            algorithm: key?.algorithm, fingerprint: Self.fingerprint(reply.fingerprint),
            expectedAlgorithm: expected?.algorithm ?? trusted?.algorithm,
            expectedFingerprint: Self.fingerprint(reply.expectedFingerprint) ?? trusted?.fingerprint))
      default: phase = .refused(reply.status)
      }
    }
  }

  private func save(_ draft: Draft, reply: Reply?) async {
    var connection: Connection?
    defer {
      self.draft = nil
      if awaitingKey == nil { finished(phase, dismissed, connection) }
    }
    var input = draft.server
    var created: SshCredentialMeta?
    if let credential = draft.credential {
      do {
        let login = try await client.upsertSshCredential(credential)
        guard !login.id.isEmpty, !existing.contains(login.id) else {
          phase = .unconfirmed
          return
        }
        created = login
        input.credentialId = login.id
      } catch {
        phase = rejected(error) ? .failed : .unconfirmed
        return
      }
    }
    let server: SshVaultServer
    do {
      server = try await client.upsertSshServer(input)
    } catch {
      guard let found = await recover(input, created: created, rejected: rejected(error)) else { return }
      server = found
    }
    guard matches(server, input) else {
      phase = .unconfirmed
      return
    }
    guard let reply else {
      phase = .saved
      return
    }
    if let key = Self.key(reply.algorithm, reply.fingerprint) ?? trusted {
      connection = await record(key, on: server, input: input, reply: reply)
      return
    }

    // A Git-only response can omit the key known to the computer. Ask for the
    // saved server's key, but never trust this later offer without confirmation.
    guard !dismissed else {
      phase = .trustFailed
      return
    }
    let lookup = Task { try await client.probeSshServers([server.id]) }
    keyCheck = lookup
    let results = try? await lookup.value
    keyCheck = nil
    guard !dismissed, results?.count == 1, let offer = results?.first, offer.status == .newFingerprint,
      offer.serverId == server.id, offer.alias == server.alias, offer.host == server.host,
      offer.port == server.port, offer.username == server.username,
      Self.key(offer.algorithm, offer.fingerprint) != nil else {
      phase = .trustFailed
      return
    }
    awaitingKey = (server, input, reply)
    phase = .confirm(offer)
  }

  private func record(
    _ key: SshHostKey, on server: SshVaultServer, input: SshServerUpsertInput, reply: Reply
  ) async -> Connection? {
    // A recovered server may already have a key. Never replace it to finish an add.
    var stored = server.hostKey
    if stored == nil {
      let entry = SshTrustHostKeyEntry(serverId: server.id, algorithm: key.algorithm, fingerprint: key.fingerprint)
      let after = try? await client.trustSshHostKeys([entry])
      stored = after?.servers.first { $0.id == server.id && matches($0, input) }?.hostKey
    }
    guard stored?.algorithm == key.algorithm, stored?.fingerprint == key.fingerprint else {
      phase = .trustFailed
      return nil
    }
    phase = .saved
    let result = SshProbeResult(
      serverId: server.id, alias: server.alias, host: server.host, port: server.port, username: server.username,
      status: reply.status, algorithm: key.algorithm, fingerprint: key.fingerprint,
      latencyMs: reply.latencyMs.flatMap { Int(exactly: $0.rounded()) })
    return Connection(result: result, jumpServerId: server.jumpServerId, credentialId: server.credentialId)
  }

  private func matches(_ server: SshVaultServer, _ input: SshServerUpsertInput) -> Bool {
    !server.id.isEmpty && !existing.contains(server.id) && server.deletedAt == nil && server.alias == input.alias
      && server.host == input.host && server.port == input.port && server.username == input.username
      && server.jumpServerId == input.jumpServerId && server.credentialId == input.credentialId
  }

  private func rejected(_ error: any Error) -> Bool {
    guard let error = error as? HostRequestError else { return false }
    return error.unsentLocally || error.code == "invalid_params" || error.code == "unknown_method"
  }

  /// Missing lists cannot prove absence. A lost receipt can hide a successful write.
  private struct Vault: Decodable {
    let servers: [SshVaultServer]
    let credentials: [SshCredentialMeta]
  }

  private func recover(
    _ input: SshServerUpsertInput, created: SshCredentialMeta?, rejected: Bool
  ) async -> SshVaultServer? {
    if !rejected {
      guard let vault: Vault = try? await client.call("sshVault.get") else {
        phase = .unconfirmed
        return nil
      }
      if let match = vault.servers.first(where: { matches($0, input) }) { return match }
      if let created {
        guard vault.credentials.contains(where: { $0.id == created.id && $0.updatedAt == created.updatedAt }),
          !vault.servers.contains(where: { $0.credentialId == created.id })
        else {
          phase = .unconfirmed
          return nil
        }
      }
    }
    if let created {
      guard let after: Vault = try? await client.call("sshVault.deleteCredential", ["id": .string(created.id)]),
        !after.credentials.contains(where: { $0.id == created.id })
      else {
        phase = .loginLeft
        return nil
      }
    }
    phase = .failed
    return nil
  }
}
