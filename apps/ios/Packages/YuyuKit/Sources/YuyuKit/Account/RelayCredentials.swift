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

    let defaults: @Sendable () -> UserDefaults

    init(secrets: any SecretStore, item: String, defaults: @escaping @Sendable () -> UserDefaults = { .standard }) {
      self.secrets = secrets
      self.item = item
      self.defaults = defaults
    }

    @discardableResult
    func remove() -> Bool {
      do { try secrets.delete(account: item) } catch {
        do { try secrets.write(Data(), account: item) } catch { return false }
      }
      return true
    }

    /// Empty means this sign-in discarded the complete item. No bearer or account ID leaves the Keychain.
    func pending(_ binding: Binding) -> Set<Data>? {
      (defaults().array(forKey: binding.marker) as? [Data]).map { Set($0) }
    }

    func mark(_ pending: Set<Data>?, for binding: Binding) {
      if let pending {
        defaults().set(Array(pending), forKey: binding.marker)
      } else {
        defaults().removeObject(forKey: binding.marker)
      }
    }
  }

  struct Binding: Codable, Equatable, Sendable {
    let origin: String
    let instance: String?
    let account: String
    var login: Data

    var marker: String {
      let parts = [origin, instance ?? "", account, login.base64EncodedString()]
      let encoded = parts.map { String($0.utf8.count) + ":" + $0 }.joined()
      return "relay-cleanup-v1." + fingerprint(encoded).base64EncodedString()
    }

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
    /// An empty directory response may retain nodes from a different exchange.
    var retainedReceipt: RelayReceipt?
    var grant: RelayToken
    var lostMain = false

    /// The signed catalog still supplies the destination and pin at dial time.
    mutating func prune(at date: Date, refused: [Data: TimeInterval]) -> Bool {
      guard grant.deadline.timeIntervalSince(receipt?.server ?? received) <= RelayToken.maximumLife,
        grant.deadline >= grant.expiresAt, !grant.token.hasPrefix("kr2."),
        grant.token.isEmpty == lostMain,
        grant.token.utf8.count <= Relay.maxAccessToken, refused[fingerprint(grant.token)] == nil
      else { return false }
      let nodeStart = retainedReceipt?.server ?? receipt?.server ?? received
      grant.nodeTokens = grant.nodeTokens.filter { id, node in
        RelayRegions.isRegionId(id) && node.token.utf8.count <= Relay.maxAccessToken
          && node.deadline > nodeStart && node.deadline >= node.expiresAt
          && node.deadline.timeIntervalSince(nodeStart) <= RelayToken.maximumLife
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
    var lookingUp: [UUID: AsyncStream<Void>.Continuation] = [:]
    var readBinding: Binding?
    var retryReadAt: ContinuousClock.Instant?
    var ended = false
    var revision = UUID()
    var rejected: [Data: TimeInterval] = [:]
    var pending: Set<Data>?
    var retryCleanupAt: TimeInterval = 0
    var writePending = false
    var awaitingNodes = false
    var revalidatedBoot = false
    var nextRenewal: TimeInterval = 0
    var rateLimitedUntil: TimeInterval = 0
    var failureDelay: TimeInterval = 60

    mutating func mark(_ value: Set<Data>?) {
      guard let vault, let binding else { return }
      if pending != value { vault.mark(value, for: binding) }
      pending = value
    }

    mutating func restore(_ data: Data?, from original: Binding) {
      loaded = true
      readBinding = nil
      let mergeNodes = awaitingNodes
      awaitingNodes = false
      guard let data else {
        if mergeNodes { save() } else { mark(nil) }
        return
      }
      guard pending?.isEmpty != true, var decoded = try? JSONDecoder().decode(Record.self, from: data),
        decoded.binding == original, decoded.lostMain || decoded.grant.token.hasPrefix(Relay.relayTokenPrefix),
        decoded.grant.nodeTokens.count <= RelayRegions.maxListed
      else { save(); return }
      let count = decoded.grant.nodeTokens.count
      if rejected[fingerprint(decoded.grant.token)] != nil {
        decoded.lostMain = true
        decoded.grant.token = ""
      }
      guard decoded.prune(at: decoded.receipt?.server ?? decoded.received, refused: rejected) else {
        save()
        return
      }
      if mergeNodes {
        // An empty directory won the race. Only fill in missing nodes, never the old main grant.
        if record?.main == decoded.main {
          record?.grant.nodeTokens = decoded.grant.nodeTokens
          record?.retainedReceipt = decoded.retainedReceipt ?? decoded.receipt
        }
        save()
        return
      }
      decoded.binding = binding
      record = decoded
      if original != binding || count != decoded.grant.nodeTokens.count || pending != nil { save() }
    }

    mutating func remove() {
      guard let vault else { return }
      writePending = false
      if vault.remove() {
        mark(nil)
      } else {
        if pending == nil { mark([]) }
        retryCleanupAt = uptime().seconds + 5
      }
    }

    mutating func save() {
      // A main grant can expire or be refused before the old node list finishes loading.
      guard !awaitingNodes else { return }
      if record?.lostMain == true, record?.grant.nodeTokens.isEmpty == true { record = nil }
      guard let vault else { return }
      guard let record else { remove(); return }
      guard record.lostMain || record.grant.token.hasPrefix(Relay.relayTokenPrefix) else { return }
      do {
        try vault.secrets.write(try JSONEncoder().encode(record), account: vault.item)
        writePending = false
        mark(nil)
      } catch {
        // A late refusal may still refer to the previous value on disk.
        writePending = true
        retryCleanupAt = uptime().seconds + 5
      }
    }

    mutating func reset() {
      revision = UUID()
      loaded = true
      awaitingNodes = false
      record = nil
      revalidatedBoot = false
      nextRenewal = 0
      rateLimitedUntil = 0
      failureDelay = 60
      mark([])
      remove()
    }

    mutating func current(main: String, now: Date) -> RelayToken? {
      if pending != nil || writePending, loaded, !ended, uptime().seconds >= retryCleanupAt { save() }
      guard var held = record, held.main == main else { return nil }
      let tick = uptime()
      let date = held.receipt?.date(at: now, tick: tick) ?? now
      let nodeDate = held.retainedReceipt?.date(at: now, tick: tick) ?? date
      let expired = !held.lostMain && date >= held.grant.deadline
      if expired || held.grant.nodeTokens.values.contains(where: { $0.deadline <= nodeDate }) {
        if expired {
          if held.receipt == nil && held.retainedReceipt == nil { held.grant.nodeTokens.removeAll() }
          held.lostMain = true
          held.grant.token = ""
        }
        held.grant.nodeTokens = held.grant.nodeTokens.filter { $0.value.deadline > nodeDate }
        // Expiry alone must not invalidate a renewal already on its way.
        record = held
        save()
      }
      if record?.lostMain == true, record?.grant.nodeTokens.isEmpty == true { return nil }
      return record?.grant
    }
  }

  private let state: Mutex<State>

  private let readClock: @Sendable () -> ContinuousClock.Instant

  init(
    vault: Vault? = nil, binding: Binding? = nil, uptime: @escaping RelayUptime.Read = RelayUptime.read,
    readClock: @escaping @Sendable () -> ContinuousClock.Instant = { .now }
  ) {
    self.readClock = readClock
    var initial = State(vault: vault, uptime: uptime, binding: binding)
    initial.loaded = vault == nil || binding == nil
    if let binding, let pending = vault?.pending(binding) {
      initial.pending = pending
      let until = uptime().seconds + RelayToken.maximumLife
      for key in pending { initial.rejected[key] = until }
    }
    state = Mutex(initial)
    restoreIfNeeded()
  }

  /// The optional Keychain item must not hold up startup, a dial or a replacement.
  private func restoreIfNeeded() {
    let read = state.withLock { state -> (Vault, Binding, UUID)? in
      guard !state.loaded, !state.ended, !state.reading, let vault = state.vault,
        let binding = state.readBinding ?? state.binding,
        state.retryReadAt.map({ $0 <= readClock() }) ?? true
      else { return nil }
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
        guard !state.loaded, !state.ended, state.readBinding == binding,
          state.awaitingNodes || (state.revision == revision && state.record == nil)
        else { return }
        switch result {
        case .success(let data):
          state.restore(data, from: binding)
          if state.record != nil {
            for lookup in state.lookingUp.values { lookup.yield(()) }
          }
        case .failure:
          state.retryReadAt = self.readClock().advanced(by: .seconds(5))
        }
      }
    }
  }

  var restoring: Bool { state.withLock { $0.reading } }

  /// Signal a concurrent first dial without making it wait for the optional read.
  func observeRestore(_ observer: AsyncStream<Void>.Continuation) -> UUID? {
    state.withLock { state in
      guard state.reading, !state.loaded else { return nil }
      let id = UUID()
      state.lookingUp[id] = observer
      return id
    }
  }

  func stopObserving(_ id: UUID) {
    state.withLock { $0.lookingUp[id] = nil }
  }

  var revision: UUID { state.withLock { $0.revision } }

  func matches(_ binding: Binding) -> Bool {
    state.withLock { $0.binding == binding }
  }

  func current(main: String, now: Date) -> RelayToken? {
    restoreIfNeeded()
    return state.withLock { $0.current(main: main, now: now) }
  }

  func needsRenewal(main: String, now: Date, within window: TimeInterval) -> Bool {
    state.withLock { state in
      guard let held = state.record, held.main == main else { return false }
      let tick = state.uptime()
      let nodes = held.retainedReceipt ?? held.receipt
      if !state.revalidatedBoot, held.receipt?.rebooted(tick) == true || nodes?.rebooted(tick) == true { return true }
      let date = held.receipt?.date(at: now, tick: tick) ?? now
      if held.lostMain || held.grant.expiresAt.timeIntervalSince(date) <= window { return true }
      guard let nodes else { return false }
      let nodeDate = nodes.date(at: now, tick: tick)
      return held.grant.nodeTokens.values.contains { $0.expiresAt.timeIntervalSince(nodeDate) <= window }
    }
  }

  var isRateLimited: Bool {
    state.withLock { $0.uptime().seconds < $0.rateLimitedUntil }
  }

  /// A foreground dial without a grant and the legacy handshake must never wait on backoff.
  func startRenewal(immediate: Bool) -> Bool {
    state.withLock { state in
      guard !state.ended else { return false }
      guard state.record?.grant.hasValidity == true else { return true }
      let now = state.uptime().seconds
      guard now >= state.rateLimitedUntil, immediate || now >= state.nextRenewal else { return false }
      state.revalidatedBoot = true
      state.nextRenewal = now + 60
      return true
    }
  }

  func finishRenewal(revision: UUID, succeeded: Bool, retryAfter: TimeInterval?) {
    state.withLock { state in
      guard !state.ended, state.record?.grant.hasValidity == true else { return }
      let now = state.uptime().seconds
      // A server wait belongs to the sign-in even if another service replaced the grant.
      if let retryAfter { state.rateLimitedUntil = max(state.rateLimitedUntil, now + retryAfter) }
      guard state.revision == revision else { return }
      state.nextRenewal = now + (succeeded ? 60 : state.failureDelay)
      state.failureDelay = succeeded ? 60 : min(state.failureDelay * 2, 600)
    }
  }

  /// Replacements and resets invalidate earlier exchanges. Individual refusals filter their answers.
  func accept(_ grant: RelayToken, main: String, now: Date, revision: UUID) {
    state.withLock { state in
      guard !state.ended, revision == state.revision else { return }
      let issued = grant.serverDate ?? now
      let receipt = grant.hasValidity ? RelayReceipt(server: issued, wall: now, tick: state.uptime()) : nil
      let tick = state.uptime().seconds
      state.rejected = state.rejected.filter { $0.value > tick || state.pending?.contains($0.key) == true }
      var record = Record(binding: state.binding, main: main, received: now, receipt: receipt, grant: grant)
      let replay = state.rejected[Self.fingerprint(grant.token)] != nil
      if replay {
        record.lostMain = true
        record.grant.token = ""
      }
      guard record.prune(at: issued, refused: state.rejected) else { return }
      if replay, var current = state.record, current.main == main, !current.lostMain {
        current.grant.nodeTokens = record.grant.nodeTokens
        current.retainedReceipt = record.receipt
        record = current
      }
      let emptyList = grant.emptyNodeList ?? grant.nodeTokens.isEmpty
      if emptyList,
        let previous = state.current(main: main, now: now), !previous.nodeTokens.isEmpty
      {
        record.grant.nodeTokens = previous.nodeTokens
        record.retainedReceipt = state.record?.retainedReceipt ?? state.record?.receipt
      }
      state.revision = UUID()
      state.awaitingNodes = !state.loaded && emptyList
      state.loaded = !state.awaitingNodes
      state.record = record
      state.revalidatedBoot = false
      state.save()
    }
  }

  func wasRefused(_ token: String) -> Bool {
    state.withLock { state in
      let key = Self.fingerprint(token)
      return state.pending?.contains(key) == true || (state.rejected[key] ?? 0) > state.uptime().seconds
    }
  }

  @discardableResult
  func refuse(_ token: String, main: String, now: Date) -> Bool {
    state.withLock { state in
      guard !state.ended, !token.isEmpty else { return false }
      let key = Self.fingerprint(token)
      let tick = state.uptime().seconds
      state.rejected = state.rejected.filter { $0.value > tick }
      // Even if a newer value won the race, a later exchange cannot bring this one back.
      state.rejected[key] = tick + RelayToken.maximumLife
      if state.writePending || !state.loaded, state.pending?.isEmpty != true {
        state.mark((state.pending ?? []).union([key]))
      }
      guard let held = state.current(main: main, now: now) else { return false }
      if held.token == token {
        state.record?.lostMain = true
        state.record?.grant.token = ""
      } else if let id = Relay.nodeOfToken(token), held.nodeTokens[id]?.token == token {
        state.record?.grant.nodeTokens[id] = nil
      } else {
        return false
      }
      if state.pending?.isEmpty != true { state.mark((state.pending ?? []).union([key])) }
      // A renewal already in flight can still supply a replacement for the surviving batch.
      // Its answer goes through the same rejected fingerprints as any later renewal.
      if state.record?.grant.hasValidity != true
        || (state.record?.lostMain == true && state.record?.grant.nodeTokens.isEmpty == true)
      {
        state.revision = UUID()
      }
      if held.token == token { state.nextRenewal = 0 }
      state.save()
      return true
    }
  }

  func rotate(to refresh: String) {
    state.withLock { state in
      guard !state.ended else { return }
      let previous = state.binding
      state.binding?.login = Self.fingerprint(refresh)
      if let pending = state.pending, let previous, let binding = state.binding, previous != binding {
        state.vault?.mark(pending, for: binding)
        state.vault?.mark(nil, for: previous)
      }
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
