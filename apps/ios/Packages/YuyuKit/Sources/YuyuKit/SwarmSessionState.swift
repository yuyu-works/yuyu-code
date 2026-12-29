import Foundation

/// Bounded LRU cache of per-`(hostId, sessionId)` models that references host instances weakly so
/// removed or deallocated hosts are never retained.
public struct HostSessionModelCache<Host: AnyObject, Model> {
  public struct Key: Hashable, Sendable {
    public let hostId: String
    public let sessionId: String

    public init(hostId: String, sessionId: String) {
      self.hostId = hostId
      self.sessionId = sessionId
    }
  }

  private struct Entry {
    weak var host: Host?
    let model: Model
  }

  private var entries: [Key: Entry] = [:]
  private var order: [Key] = []
  public let maxEntries: Int

  public init(maxEntries: Int = 24) {
    self.maxEntries = max(1, maxEntries)
  }

  public var count: Int { entries.count }
  public var isEmpty: Bool { entries.isEmpty }

  /// Returns the cached model for `(host, sessionId)` when still associated with the same host
  /// instance, or creates and caches a new one while pruning dead hosts and bounding idle entries.
  public mutating func getOrCreate(
    host: Host,
    hostId: String,
    sessionId: String,
    isActive: (Model) -> Bool = { _ in false },
    onEvict: (Model) -> Void = { _ in },
    make: () -> Model
  ) -> Model {
    pruneDead(onEvict: onEvict)
    let key = Key(hostId: hostId, sessionId: sessionId)
    if let existing = entries[key] {
      if existing.host === host {
        touch(key)
        return existing.model
      }
      entries.removeValue(forKey: key)
      order.removeAll { $0 == key }
      onEvict(existing.model)
    }
    let model = make()
    entries[key] = Entry(host: host, model: model)
    touch(key)
    evictOverflow(isActive: isActive, onEvict: onEvict)
    return model
  }

  /// Looks up a cached model only if its entry still points to the exact `host` instance.
  public mutating func cached(
    host: Host,
    hostId: String,
    sessionId: String,
    onEvict: (Model) -> Void = { _ in }
  ) -> Model? {
    let key = Key(hostId: hostId, sessionId: sessionId)
    guard let existing = entries[key] else { return nil }
    guard let retainedHost = existing.host else {
      entries.removeValue(forKey: key)
      order.removeAll { $0 == key }
      onEvict(existing.model)
      return nil
    }
    return retainedHost === host ? existing.model : nil
  }

  /// Looks up a cached model by `(hostId, sessionId)`, pruning and returning `nil` once its host
  /// has been released.
  public mutating func cached(
    hostId: String,
    sessionId: String,
    onEvict: (Model) -> Void = { _ in }
  ) -> Model? {
    let key = Key(hostId: hostId, sessionId: sessionId)
    guard let existing = entries[key] else { return nil }
    guard existing.host != nil else {
      entries.removeValue(forKey: key)
      order.removeAll { $0 == key }
      onEvict(existing.model)
      return nil
    }
    return existing.model
  }

  /// Evicts every entry belonging to `hostId` (plus any entries whose weak host was released).
  public mutating func removeHost(_ hostId: String, onEvict: (Model) -> Void = { _ in }) {
    let victims = entries.compactMap { key, entry in
      (key.hostId == hostId || entry.host == nil) ? key : nil
    }
    guard !victims.isEmpty else { return }
    let victimSet = Set(victims)
    order.removeAll { victimSet.contains($0) }
    for key in victims {
      if let removed = entries.removeValue(forKey: key) {
        onEvict(removed.model)
      }
    }
  }

  /// Evicts all dead-host entries and all idle entries (`!isActive(model)`) under memory pressure.
  public mutating func trimMemory(
    isActive: (Model) -> Bool,
    onEvict: (Model) -> Void = { _ in }
  ) {
    let victims = entries.compactMap { key, entry in
      (entry.host == nil || !isActive(entry.model)) ? key : nil
    }
    guard !victims.isEmpty else { return }
    let victimSet = Set(victims)
    order.removeAll { victimSet.contains($0) }
    for key in victims {
      if let removed = entries.removeValue(forKey: key) {
        onEvict(removed.model)
      }
    }
  }

  private mutating func touch(_ key: Key) {
    order.removeAll { $0 == key }
    order.append(key)
  }

  private mutating func pruneDead(onEvict: (Model) -> Void) {
    let dead = entries.compactMap { $0.value.host == nil ? $0.key : nil }
    guard !dead.isEmpty else { return }
    let deadSet = Set(dead)
    order.removeAll { deadSet.contains($0) }
    for key in dead {
      if let removed = entries.removeValue(forKey: key) {
        onEvict(removed.model)
      }
    }
  }

  private mutating func evictOverflow(isActive: (Model) -> Bool, onEvict: (Model) -> Void) {
    while entries.count > maxEntries,
      let victim = order.first(where: { key in
        guard let entry = entries[key] else { return true }
        return entry.host == nil || !isActive(entry.model)
      })
    {
      order.removeAll { $0 == victim }
      if let removed = entries.removeValue(forKey: victim) {
        onEvict(removed.model)
      }
    }
  }
}

/// Core pending-approval fetch cache and optimistic-answer state for a Swarm session.
/// Failed `sessions.requests` reads are never cached as empty, and optimistic answers suppress
/// synthetic `"pending"` fallbacks until the member leaves the waiting set.
public struct SwarmApprovalRequestState: Sendable {
  public struct RequestBucket: Sendable {
    public let signature: String
    public let entries: [ThreadEntry]
    public let askedAt: [String: Double]

    public init(signature: String, entries: [ThreadEntry], askedAt: [String: Double]) {
      self.signature = signature
      self.entries = entries
      self.askedAt = askedAt
    }
  }

  private struct InFlight: Sendable {
    let signature: String
    let token: Int
  }

  public private(set) var buckets: [String: RequestBucket] = [:]
  public private(set) var optimisticallyAnswered: Set<SwarmApprovalKey> = []
  private var inFlight: [String: InFlight] = [:]
  private var nextToken = 0

  public init() {}

  public func bucket(for sessionId: String) -> RequestBucket? {
    buckets[sessionId]
  }

  /// A loaded thread may still show just the request we answered before the latest fetch.
  public func waitingEntries(sessionId: String, thread: [ThreadEntry]) -> [ThreadEntry] {
    func unanswered(_ entry: ThreadEntry) -> Bool {
      !isOptimisticallyAnswered(SwarmApprovalKey(sessionId: sessionId, entryId: entry.id))
    }
    let live = thread.filter(unanswered)
    return live.isEmpty ? (buckets[sessionId]?.entries.filter(unanswered) ?? []) : live
  }

  public func needsPrune(waitingSessionIds: Set<String>) -> Bool {
    buckets.keys.contains { !waitingSessionIds.contains($0) }
      || inFlight.keys.contains { !waitingSessionIds.contains($0) }
      || optimisticallyAnswered.contains { !waitingSessionIds.contains($0.sessionId) }
  }

  public mutating func prune(waitingSessionIds: Set<String>) {
    for id in buckets.keys where !waitingSessionIds.contains(id) {
      buckets.removeValue(forKey: id)
    }
    for id in inFlight.keys where !waitingSessionIds.contains(id) {
      inFlight.removeValue(forKey: id)
    }
    optimisticallyAnswered = optimisticallyAnswered.filter { waitingSessionIds.contains($0.sessionId) }
  }

  public func shouldFetch(sessionId: String, signature: String, force: Bool = false) -> Bool {
    if !force {
      if buckets[sessionId]?.signature == signature { return false }
      if inFlight[sessionId]?.signature == signature { return false }
    }
    return true
  }

  /// Starts tracking a fetch attempt for `(sessionId, signature)` and returns its monotonic token,
  /// or `nil` when `shouldFetch` is false.
  public mutating func beginFetch(sessionId: String, signature: String, force: Bool = false) -> Int? {
    guard shouldFetch(sessionId: sessionId, signature: signature, force: force) else { return nil }
    nextToken += 1
    let token = nextToken
    inFlight[sessionId] = InFlight(signature: signature, token: token)
    return token
  }

  /// Commits a successful `sessions.requests` response only when `token` is still the active fetch
  /// attempt for `sessionId`.
  @discardableResult
  public mutating func recordSuccess(
    sessionId: String,
    signature: String,
    token: Int,
    entries: [ThreadEntry],
    askedAt: [String: Double]
  ) -> Bool {
    guard inFlight[sessionId]?.token == token else { return false }
    inFlight.removeValue(forKey: sessionId)
    buckets[sessionId] = RequestBucket(signature: signature, entries: entries, askedAt: askedAt)
    return true
  }

  /// Clears in-flight tracking for a failed or cancelled fetch without caching an empty bucket so
  /// subsequent retries or reloads refetch cleanly.
  public mutating func recordFailure(sessionId: String, token: Int) {
    if inFlight[sessionId]?.token == token {
      inFlight.removeValue(forKey: sessionId)
    }
  }

  public mutating func markOptimisticallyAnswered(_ key: SwarmApprovalKey) {
    optimisticallyAnswered.insert(key)
  }

  public mutating func clearOptimisticallyAnswered(_ key: SwarmApprovalKey) {
    optimisticallyAnswered.remove(key)
  }

  public func isOptimisticallyAnswered(_ key: SwarmApprovalKey) -> Bool {
    optimisticallyAnswered.contains(key)
  }

  public func hasOptimisticAnswer(for sessionId: String) -> Bool {
    optimisticallyAnswered.contains { $0.sessionId == sessionId }
  }

  /// Whether a waiting session with zero rendered approval entries should fall back to a synthetic
  /// `"pending"` placeholder. Never synthesizes one when the user already optimistically answered
  /// waiting entries for `sessionId`.
  public func shouldSynthesizePendingPlaceholder(
    sessionId: String,
    addedCount: Int,
    skippedOptimistic: Bool
  ) -> Bool {
    addedCount == 0 && !skippedOptimistic && !hasOptimisticAnswer(for: sessionId)
  }

  public mutating func reset() {
    buckets.removeAll()
    optimisticallyAnswered.removeAll()
    inFlight.removeAll()
  }
}

/// Resolution result for an approval-open request targeted at a specific Swarm member approval.
public enum SwarmApprovalOpenResolution: Equatable, Sendable {
  case open(taskId: String)
  case wait
  case clear
}

/// Strictly resolves an approval-open request against derived lane tasks without ever falling back
/// to another Swarm member's waiting approval.
public func resolveSwarmApprovalOpenTarget(
  tasks: [SwarmLaneTask],
  requestedSessionId: String,
  requestedEntryId: String?,
  loaded: Bool
) -> SwarmApprovalOpenResolution {
  let sessionWaiting = tasks.filter {
    $0.status == .waiting && $0.approval?.sessionId == requestedSessionId
  }

  if let wanted = requestedEntryId, !wanted.isEmpty, wanted != "pending" {
    if let exact = sessionWaiting.first(where: { $0.approval?.entryId == wanted }) {
      return .open(taskId: exact.id)
    }
    if !loaded || sessionWaiting.contains(where: { $0.approval?.entryId == "pending" }) {
      return .wait
    }
    return .clear
  }

  if let real = sessionWaiting.first(where: { $0.approval?.entryId != "pending" }) {
    return .open(taskId: real.id)
  }
  if let placeholder = sessionWaiting.first {
    return .open(taskId: placeholder.id)
  }
  return loaded ? .clear : .wait
}
