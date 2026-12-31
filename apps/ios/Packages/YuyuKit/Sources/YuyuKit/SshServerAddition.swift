import Foundation
import Observation

/// One manual addition, including retries. The writes have no draft mode on the computer.
@MainActor @Observable
public final class SshServerAddition {
  public enum SignIn {
    case kept(String)
    case new(SshCredentialUpsertInput)
  }

  private let client: HostClient
  private let previousServers: Set<String>
  private let previousCredentials: Set<String>
  private var made = SshAdditionCleanup()
  private var work: Task<Void, Never>?
  private var closed = false

  public var busy: Bool { work != nil }
  public var serverID: String? { made.serverID }
  public private(set) var fingerprint: SshProbeResult?
  public private(set) var refusal: SshProbeStatus?
  public private(set) var failed = false
  public private(set) var kept = false
  public private(set) var unconfirmed = false

  public init(client: HostClient, snapshot: SshVaultFullSnapshot) {
    self.client = client
    previousServers = Set(snapshot.servers.map(\.id))
    previousCredentials = Set(snapshot.credentials.map(\.id))
  }

  @discardableResult
  public func connect(_ server: SshServerUpsertInput, signIn: SignIn) -> Task<Void, Never>? {
    guard !closed, !kept, !busy, !unconfirmed, fingerprint == nil, server.id == nil else { return nil }
    refusal = nil
    failed = false
    work = Task {
      defer { work = nil }
      guard !closed else { return }
      var input = server
      do {
        switch signIn {
        case .kept(let id):
          input.credentialId = id
        case .new(var login):
          // Changing the kind of login can return another ID even when replacing the last one.
          login.id = made.credentialIDs.last
          let saved = try await client.upsertSshCredential(login)
          let id = saved.id
          guard !id.isEmpty, !previousCredentials.contains(id) else {
            unconfirmed = true
            return
          }
          if !made.credentialIDs.contains(id) { made.credentialIDs.append(id) }
          made.credentialUpdates[id] = saved.updatedAt
          input.credentialId = id
        }
        guard !closed else { return }
        input.id = made.serverID
        let saved = try await client.upsertSshServer(input)
        guard !saved.id.isEmpty, !previousServers.contains(saved.id) else {
          unconfirmed = true
          return
        }
        made.serverID = saved.id
        made.linkedID = input.credentialId
        made.updatedAt = saved.updatedAt
      } catch {
        // A missing receipt is not permission to create another copy or guess an ID to delete.
        if let request = error as? HostRequestError,
          request.unsentLocally || ["invalid", "invalid_params", "unknown_method"].contains(request.code)
        {
          failed = true
        } else {
          unconfirmed = true
        }
        return
      }
      await check()
    }
    return work
  }

  @discardableResult
  public func trust() -> Task<Void, Never>? {
    guard !closed, !busy, let fingerprint, let entry = fingerprint.trustEntry else { return nil }
    failed = false
    work = Task {
      defer { work = nil }
      guard !closed else { return }
      do {
        let snapshot = try await client.trustSshHostKeys([entry])
        if let server = snapshot.activeServers.first(where: { $0.id == fingerprint.serverId }) {
          made.updatedAt = server.updatedAt
        }
        await check()
      } catch {
        failed = true
      }
    }
    return work
  }

  private func check() async {
    guard !closed, let serverID else { return }
    let results = try? await client.probeSshServers([serverID])
    guard !closed else { return }
    fingerprint = nil
    let result = results?.first { $0.serverId == serverID }
    switch result?.status {
    case .verified, .gitOnly: kept = true
    case .newFingerprint, .mismatch:
      if result?.trustEntry != nil { fingerprint = result } else { refusal = .error }
    default: refusal = result?.status ?? .error
    }
  }

  public func keep() {
    guard !closed, !busy, refusal != nil else { return }
    kept = true
  }

  /// Mark the decision synchronously. A late receipt still belongs to this attempt, even after
  /// the drawer and its presenter are gone. Never cancel a write and lose the ID it returns.
  public func close() -> Task<SshAdditionCleanup?, Never>? {
    guard !closed else { return nil }
    closed = true
    return Task {
      await work?.value
      if kept {
        made.serverID = nil
        if let linked = made.linkedID { made.credentialIDs.removeAll { $0 == linked } }
      }
      return await made.remove(using: client)
    }
  }
}

extension SshProbeResult {
  public var trustEntry: SshTrustHostKeyEntry? {
    guard let algorithm, !algorithm.isEmpty, let fingerprint, !fingerprint.isEmpty else { return nil }
    return SshTrustHostKeyEntry(
      serverId: serverId, algorithm: algorithm, fingerprint: fingerprint, publicKeyBase64: publicKeyBase64,
      hostPattern: hostPattern, replace: status == .mismatch ? true : nil)
  }
}

/// Only the IDs still to be removed. No form fields, probe errors or sign-in material survive.
public struct SshAdditionCleanup: Identifiable, Sendable {
  public let id = UUID()
  public fileprivate(set) var serverID: String?
  public fileprivate(set) var credentialIDs: [String] = []
  public private(set) var changed = false
  fileprivate var credentialUpdates: [String: Double] = [:]
  fileprivate var linkedID: String?
  fileprivate var updatedAt: Double = 0

  /// Require both lists here. Missing fields in a partial snapshot cannot confirm a deletion.
  private struct Receipt: Decodable {
    let servers: [SshVaultServer]
    let credentials: [SshCredentialMeta]
  }

  public func remove(using client: HostClient) async -> Self? {
    guard serverID != nil || !credentialIDs.isEmpty else { return nil }
    var left = self
    do {
      var vault: Receipt = try await client.call("sshVault.get")
      // Check the login first: removing its last server can remove the login in the same call.
      left.changed = vault.credentials.contains { login in
        login.deletedAt == nil && credentialIDs.contains(login.id) && credentialUpdates[login.id] != login.updatedAt
      }
      if left.changed { return left }
      if let serverID {
        if let server = vault.servers.first(where: { $0.id == serverID && $0.deletedAt == nil }) {
          // A user may have changed the entry on another device before a retry.
          guard server.credentialId == linkedID, server.updatedAt == updatedAt else {
            left.changed = true
            return left
          }
          let ids: JSONValue = [.string(serverID)]
          if let linkedID, !credentialIDs.contains(linkedID) {
            // Deleting the last server using a saved login would also delete that login.
            vault = try await client.call(
              "sshVault.bulkUpdateServers", ["ids": ids, "patch": ["credentialId": .null]])
            guard let detached = vault.servers.first(where: { $0.id == serverID }),
              detached.credentialId == nil
            else { return left }
            left.linkedID = nil
            left.updatedAt = detached.updatedAt
          }
          vault = try await client.call("sshVault.deleteServers", ["ids": ids])
          guard !vault.servers.contains(where: { $0.id == serverID && $0.deletedAt == nil }) else { return left }
        }
        left.serverID = nil
      }
      for id in credentialIDs {
        if vault.credentials.contains(where: { $0.id == id && $0.deletedAt == nil }) {
          vault = try await client.call("sshVault.deleteCredential", ["id": .string(id)])
          guard !vault.credentials.contains(where: { $0.id == id && $0.deletedAt == nil }) else { return left }
        }
        left.credentialIDs.removeAll { $0 == id }
      }
      return nil
    } catch {
      return left
    }
  }
}
