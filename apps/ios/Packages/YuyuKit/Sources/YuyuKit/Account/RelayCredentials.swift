import CryptoKit
import Foundation
import Synchronization

extension RelayToken {
  var hasValidity: Bool { validUntil != nil || nodeTokens.values.contains { $0.validUntil != nil } }
}

/// The foreground and a cold notification can use the same sign-in at the same time.
/// Keep their grants and rejection history together. Only the account owns the lifetime.
final class RelayCredentials: Sendable {
  struct Vault: Sendable {
    let secrets: any SecretStore
    let item: String

    func remove() {
      do { try secrets.delete(account: item) } catch { try? secrets.write(Data(), account: item) }
    }
  }

  struct Binding: Codable, Equatable, Sendable {
    let origin: String
    let instance: String?
    let account: String
    var login: Data

    init(instance: ServerInstance, account: String, refresh: String) {
      origin = instance.origin
      self.instance = instance.instanceId
      self.account = account
      login = Data(SHA256.hash(data: Data(refresh.utf8)))
    }
  }

  private struct Record: Codable, Sendable {
    var binding: Binding?
    let main: String
    let received: Date
    var receipt: RelayReceipt?
    var grant: RelayToken
    var lostMain = false

    /// The signed catalog still supplies the destination and pin at dial time.
    mutating func prune(at date: Date, refused: [Data: Date]) -> Bool {
      guard grant.deadline.timeIntervalSince(receipt?.server ?? received) <= RelayToken.maximumLife,
        grant.deadline >= grant.expiresAt, !grant.token.hasPrefix("kr2."),
        grant.token.isEmpty == lostMain,
        grant.token.utf8.count <= Relay.maxAccessToken, refused[fingerprint(grant.token)] == nil
      else { return false }
      grant.nodeTokens = grant.nodeTokens.filter { id, node in
        RelayRegions.isRegionId(id) && node.token.utf8.count <= Relay.maxAccessToken
          && node.deadline > date && node.deadline >= node.expiresAt
          && node.deadline.timeIntervalSince(receipt?.server ?? received) <= RelayToken.maximumLife
          && RelayToken.ordinaryNode(node.token, id: id) && refused[fingerprint(node.token)] == nil
      }
      return (!lostMain && grant.deadline > date) || !grant.nodeTokens.isEmpty
    }
  }

  private static func fingerprint(_ token: String) -> Data { Data(SHA256.hash(data: Data(token.utf8))) }

  private struct State {
    let vault: Vault?
    let uptime: RelayUptime.Read
    var binding: Binding?
    var record: Record?
    var loaded = false
    var reading = false
    var readBinding: Binding?
    var retryReadAt: ContinuousClock.Instant?
    var ended = false
    var revision = UUID()
    var rejected: [Data: Date] = [:]
    var revalidatedBoot = false

    mutating func restore(_ data: Data?, from original: Binding) {
      loaded = true
      readBinding = nil
      guard let data else { return }
      guard var decoded = try? JSONDecoder().decode(Record.self, from: data),
        decoded.binding == original, decoded.lostMain || decoded.grant.token.hasPrefix(Relay.relayTokenPrefix),
        decoded.grant.nodeTokens.count <= RelayRegions.maxListed
      else { vault?.remove(); return }
      let count = decoded.grant.nodeTokens.count
      guard decoded.prune(at: decoded.receipt?.server ?? decoded.received, refused: rejected) else { vault?.remove(); return }
      decoded.binding = binding
      record = decoded
      if original != binding || count != decoded.grant.nodeTokens.count { save() }
    }

    mutating func save() {
      guard let vault else { return }
      guard let record, record.lostMain || record.grant.token.hasPrefix(Relay.relayTokenPrefix) else {
        return vault.remove()
      }
      do {
        try vault.secrets.write(try JSONEncoder().encode(record), account: vault.item)
      } catch {
        vault.remove()
      }
    }

    mutating func reset() {
      revision = UUID()
      loaded = true
      record = nil
      revalidatedBoot = false
      vault?.remove()
    }

    mutating func current(main: String, now: Date) -> RelayToken? {
      guard var held = record, held.main == main else { return nil }
      let date = held.receipt?.date(at: now, tick: uptime()) ?? now
      let expired = !held.lostMain && date >= held.grant.deadline
      if expired || held.grant.nodeTokens.values.contains(where: { $0.deadline <= date }) {
        if expired {
          if held.receipt == nil { held.grant.nodeTokens.removeAll() }
          held.lostMain = true
          held.grant.token = ""
        }
        held.grant.nodeTokens = held.grant.nodeTokens.filter { $0.value.deadline > date }
        // Expiry alone must not invalidate a renewal already on its way.
        record = held.lostMain && held.grant.nodeTokens.isEmpty ? nil : held
        save()
      }
      return record?.grant
    }
  }

  private let state: Mutex<State>

  private let readClock: @Sendable () -> ContinuousClock.Instant

  init(vault: Vault? = nil, binding: Binding? = nil, uptime: @escaping RelayUptime.Read = RelayUptime.read,
       readClock: @escaping @Sendable () -> ContinuousClock.Instant = { .now }) {
    self.readClock = readClock
    state = Mutex(State(vault: vault, uptime: uptime, binding: binding))
    restoreIfNeeded()
  }

  /// The optional Keychain item must not hold up startup, a dial or a replacement.
  private func restoreIfNeeded() {
    let read = state.withLock { state -> (Vault, Binding, UUID)? in
      guard !state.loaded, !state.ended, !state.reading, let vault = state.vault,
        let binding = state.readBinding ?? state.binding,
        state.retryReadAt.map({ $0 <= readClock() }) ?? true else { return nil }
      state.reading = true
      state.readBinding = binding
      return (vault, binding, state.revision)
    }
    guard let (vault, binding, revision) = read else { return }
    DispatchQueue.global(qos: .utility).async { [weak self] in
      let result = Result { try vault.secrets.read(account: vault.item) }
      guard let self else { return }
      self.state.withLock { state in
        state.reading = false
        guard !state.loaded, !state.ended, state.revision == revision,
          state.readBinding == binding, state.record == nil else { return }
        switch result {
        case .success(let data):
          state.restore(data, from: binding)
        case .failure:
          state.retryReadAt = self.readClock().advanced(by: .seconds(5))
        }
      }
    }
  }

  var restoring: Bool { state.withLock { $0.reading } }

  var revision: UUID { state.withLock { $0.revision } }

  func matches(_ binding: Binding) -> Bool {
    state.withLock { $0.binding == binding }
  }

  func current(main: String, now: Date) -> RelayToken? {
    restoreIfNeeded()
    return state.withLock { $0.current(main: main, now: now) }
  }

  var tick: TimeInterval { state.withLock { $0.uptime().seconds } }

  func needsRenewal(main: String, now: Date, within window: TimeInterval) -> Bool {
    state.withLock { state in
      guard let held = state.record, held.main == main else { return false }
      let tick = state.uptime()
      if let receipt = held.receipt, receipt.rebooted(tick), !state.revalidatedBoot { return true }
      let date = held.receipt?.date(at: now, tick: tick) ?? now
      return held.grant.expiresAt.timeIntervalSince(date) <= window
    }
  }

  func startedRenewal() { state.withLock { $0.revalidatedBoot = true } }

  /// A result that predates a refusal, replacement or explicit reset cannot restore it.
  func accept(_ grant: RelayToken, main: String, now: Date, revision: UUID) {
    state.withLock { state in
      guard !state.ended, revision == state.revision else { return }
      let issued = grant.serverDate ?? now
      let receipt = grant.hasValidity ? RelayReceipt(server: issued, wall: now, tick: state.uptime()) : nil
      state.rejected = state.rejected.filter { $0.value > issued }
      var record = Record(binding: state.binding, main: main, received: now, receipt: receipt, grant: grant)
      guard record.prune(at: issued, refused: state.rejected) else { return }
      state.revision = UUID()
      state.loaded = true
      state.record = record
      state.revalidatedBoot = false
      state.save()
    }
  }

  @discardableResult
  func refuse(_ token: String, main: String, now: Date) -> Bool {
    state.withLock { state in
      guard let held = state.current(main: main, now: now) else { return false }
      if !token.isEmpty, held.token == token {
        state.rejected[Self.fingerprint(token)] = held.deadline
        state.reset()
        return true
      }
      guard let id = Relay.nodeOfToken(token), let node = held.nodeTokens[id], node.token == token else { return false }
      state.rejected[Self.fingerprint(token)] = node.deadline
      state.record?.grant.nodeTokens[id] = nil
      if state.record?.lostMain == true, state.record?.grant.nodeTokens.isEmpty == true {
        state.reset()
        return true
      }
      state.revision = UUID()
      state.save()
      return true
    }
  }

  func rotate(to refresh: String) {
    state.withLock { state in
      guard !state.ended else { return }
      state.binding?.login = Self.fingerprint(refresh)
      if state.record != nil {
        let binding = state.binding
        state.record?.binding = binding
        state.save()
      }
    }
  }

  func clear(ending: Bool = false) {
    state.withLock { state in
      guard !state.ended else { return }
      state.reset()
      state.ended = ending
    }
  }
}
