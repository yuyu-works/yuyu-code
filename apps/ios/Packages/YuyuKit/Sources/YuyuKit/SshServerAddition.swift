import Foundation
import Observation

/// One manual add dialog. Only a successful probe or an explicit Keep starts a write.
@MainActor @Observable
public final class SshServerAddition {
  public enum Phase: Equatable, Sendable {
    case form, probing, confirm(SshProbeResult), refused(SshProbeStatus)
    case saving, saved, failed, unconfirmed, loginLeft, trustFailed
  }

  private struct Reply: Decodable {
    let status: SshProbeStatus
    let algorithm: String?
    let fingerprint: String?
  }

  private typealias Draft = (server: SshServerUpsertInput, credential: SshCredentialUpsertInput?)
  private let client: HostClient
  private let existing: Set<String>
  private let finished: @MainActor (Phase, Bool) -> Void
  private var dismissed = false
  private var draft: Draft?
  private var requestID: String?
  private var trusted: SshHostKey?
  public private(set) var phase = Phase.form

  public init(
    client: HostClient, snapshot: SshVaultFullSnapshot = .empty,
    finished: @escaping @MainActor (Phase, Bool) -> Void = { _, _ in }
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

  @discardableResult
  public func connect(_ server: SshServerUpsertInput, credential: SshCredentialUpsertInput?) -> Task<Void, Never>? {
    guard canConnect, server.id == nil, credential?.id == nil, (server.credentialId == nil) == (credential != nil)
    else { return nil }
    let old = draft?.server
    if old?.host != server.host || old?.port != server.port || old?.jumpServerId != server.jumpServerId {
      trusted = nil
    }
    draft = (server, credential)
    return probe((server, credential))
  }

  public func refuse() {
    guard case .confirm = phase else { return }
    cancel()
  }

  @discardableResult
  public func trust() -> Task<Void, Never>? {
    guard case .confirm(let result) = phase, let draft, let algorithm = result.algorithm,
      let fingerprint = result.fingerprint
    else { return nil }
    trusted = SshHostKey(algorithm: algorithm, fingerprint: fingerprint)
    return probe(draft)
  }

  @discardableResult
  public func keep() -> Task<Void, Never>? {
    guard case .refused = phase, let draft else { return nil }
    phase = .saving
    return Task { await save(draft, key: nil) }
  }

  @discardableResult
  public func cancel() -> Task<Void, Never>? {
    if phase == .saving {
      dismissed = true
      return nil
    }
    draft = nil
    trusted = nil
    phase = .form
    guard let id = requestID else { return nil }
    requestID = nil
    return Task { _ = try? await client.send("ssh.cancelDraftProbe", ["requestId": .string(id)]) }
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
      var key: SshHostKey?
      if let algorithm = reply?.algorithm, !algorithm.isEmpty, let print = reply?.fingerprint, !print.isEmpty {
        key = SshHostKey(algorithm: algorithm, fingerprint: print)
      }
      switch reply?.status {
      case .verified, .gitOnly:
        phase = .saving
        await save(draft, key: key ?? trusted)
      case .newFingerprint:
        guard let key else {
          phase = .refused(.error)
          return
        }
        phase = .confirm(
          SshProbeResult(
            serverId: id, alias: "", host: server.host, port: server.port, status: .newFingerprint,
            algorithm: key.algorithm, fingerprint: key.fingerprint))
      default: phase = .refused(reply?.status ?? .error)
      }
    }
  }

  private func save(_ draft: Draft, key: SshHostKey?) async {
    defer {
      self.draft = nil
      finished(phase, dismissed)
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
    if let key {
      // A recovered server may already have a key. Never replace it to finish an add.
      var stored = server.hostKey
      if stored == nil {
        let entry = SshTrustHostKeyEntry(serverId: server.id, algorithm: key.algorithm, fingerprint: key.fingerprint)
        let after = try? await client.trustSshHostKeys([entry])
        stored = after?.servers.first { $0.id == server.id && matches($0, input) }?.hostKey
      }
      guard stored?.algorithm == key.algorithm, stored?.fingerprint == key.fingerprint else {
        phase = .trustFailed
        return
      }
    }
    phase = .saved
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
