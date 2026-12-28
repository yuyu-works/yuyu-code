import Foundation
import os

/// Something shared to Kettu from another app, waiting for the app to put it in a draft.
public struct PendingShare: Codable, Hashable, Sendable, Identifiable {
  /// Delivery lifecycle state for locally persisted Bot `send_now` shares.
  public enum DeliveryStatus: String, Codable, Hashable, Sendable {
    case queued
    case sending
    case failed

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = DeliveryStatus(rawValue: raw) ?? .queued
    }
  }

  /// Outcome of classifying a Bot share delivery error to prevent duplicate resends or conflict loops.
  public enum DeliveryErrorOutcome: Equatable, Sendable {
    /// Safe to retry automatically when the computer reconnects (RPC was not dispatched).
    case retryWhenOnline
    /// Stop automatic retries and persist `.failed` with manual retry/cancel controls. What was
    /// shared stays until the user sends it again or removes it, also when the computer refused it.
    case markFailed(uncertainDelivery: Bool)
  }

  /// Whether the main app sends the shared content immediately or leaves it in the composer draft.
  public enum Action: String, Codable, Hashable, Sendable {
    case sendNow = "send_now"
    case draft

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = Action(rawValue: raw) ?? .draft
    }
  }

  public enum Destination: Codable, Hashable, Sendable {
    case session(hostId: String, sessionId: String)
    /// New session on the host, in the project, with the agent when one was picked.
    case newSession(hostId: String, projectPath: String, agentId: String? = nil)
    /// A Bot (including the Personal Agent) on the host.
    case bot(hostId: String, botId: String, botName: String? = nil)

    public var hostId: String {
      switch self {
      case .session(let hostId, _), .newSession(let hostId, _, _), .bot(let hostId, _, _): hostId
      }
    }
  }

  /// A picture or file that came with the share, copied into its folder.
  public struct File: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Sendable { case image, file }

    /// The name a file other than a picture is attached under.
    public var name: String
    public var kind: Kind

    public init(name: String, kind: Kind) {
      let safe = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
      // "." and ".." name folders.
      self.name = safe.trimmingCharacters(in: CharacterSet(charactersIn: ".")).isEmpty ? "File" : safe
      self.kind = kind
    }
  }

  public var id: UUID
  public var sharedAt: Date
  public var destination: Destination
  /// The draft's text: the user's note, then the shared text and links.
  public var text: String
  public var files: [File]
  /// Requested delivery action; nil in shares saved by older app versions (defaults to `.draft`).
  public var action: Action?
  /// True when queued locally while the destination computer was offline.
  public var queuedOffline: Bool?
  /// Current delivery lifecycle state for `.sendNow` Bot shares; nil defaults to `.queued`.
  public var deliveryStatus: DeliveryStatus?
  /// Human-readable error shown when `deliveryStatus == .failed`.
  public var lastError: String?
  /// True when the send was cut off after it may have reached the computer.
  public var uncertainDelivery: Bool?
  /// Signed-in account ID when the share was created; nil in local-only mode or legacy shares.
  public var accountId: String?
  /// Private app-group metadata for the composer, never included in the shared text or files.
  public var agentAccountID: String?

  /// Effective delivery action, defaulting to `.draft` for legacy shares.
  public var effectiveAction: Action { action ?? .draft }

  /// True when waiting for an offline computer to reconnect before sending.
  public var isQueuedOffline: Bool { queuedOffline == true }

  /// Effective delivery lifecycle state, defaulting to `.queued` for legacy shares.
  public var effectiveDeliveryStatus: DeliveryStatus { deliveryStatus ?? .queued }

  /// True only when this share is safe to send automatically on reconnect or foreground return.
  public var isAutoRetryable: Bool { effectiveDeliveryStatus == .queued }

  public var draftFiles: [SessionDraft.SharedFile] {
    files.enumerated().map {
      .init(shareId: id, index: $0.offset, file: $0.element, owner: .init(accountId: accountId))
    }
  }

  public func isDraft(forHost hostId: String, botId: String) -> Bool {
    guard case .bot(let host, let bot, _) = destination else { return false }
    return effectiveAction == .draft && host == hostId && bot == botId
  }

  /// A manual retry applies only to the item and delivery state the person saw.
  public func shouldSend(retrying selected: PendingShare?) -> Bool {
    guard effectiveAction == .sendNow, !isSending else { return false }
    guard let selected else { return isAutoRetryable }
    return id == selected.id && destination == selected.destination
      && effectiveDeliveryStatus == selected.effectiveDeliveryStatus && mayHaveArrived == selected.mayHaveArrived
  }

  /// True when delivery stopped with an error or uncertain outcome requiring user review.
  public var isFailed: Bool { effectiveDeliveryStatus == .failed }

  /// True when sending it again could send it twice.
  public var mayHaveArrived: Bool { isFailed && uncertainDelivery == true }

  /// True while a delivery attempt is actively in flight.
  public var isSending: Bool { effectiveDeliveryStatus == .sending }

  public init(
    id: UUID = UUID(),
    sharedAt: Date = .now,
    destination: Destination,
    text: String,
    files: [File],
    action: Action? = nil,
    queuedOffline: Bool? = nil,
    deliveryStatus: DeliveryStatus? = nil,
    lastError: String? = nil,
    uncertainDelivery: Bool? = nil,
    accountId: String? = nil
  ) {
    self.id = id
    self.sharedAt = sharedAt
    self.destination = destination
    self.text = text
    self.files = files
    self.action = action
    self.queuedOffline = queuedOffline
    self.deliveryStatus = deliveryStatus
    self.lastError = lastError
    self.uncertainDelivery = uncertainDelivery
    self.accountId = accountId
  }

  /// Classifies a Bot share delivery error. Once `bots.sendMain` / `bots.sendChat` has been
  /// dispatched (`sendDispatched == true`), ambiguous transport errors (timeouts, disconnects)
  /// must NOT auto-resend because the RPC has no client idempotency key yet. What the computer
  /// refused (such as for a paused Bot) and a copied file that is gone also stop auto-retrying
  /// immediately to avoid infinite upload loops.
  public static func classifyDeliveryError(
    _ error: any Error,
    sendDispatched: Bool
  ) -> DeliveryErrorOutcome {
    let refusals: Set<String> = [
      "conflict", "not_found", "invalid_params", "permission_denied", "forbidden", "unsupported",
      "unknown_method", "method_not_found",
    ]
    if let hostError = error as? HostRequestError, refusals.contains(hostError.code) {
      return .markFailed(uncertainDelivery: false)
    }
    if let cocoa = error as? CocoaError, cocoa.code == .fileReadNoSuchFile {
      return .markFailed(uncertainDelivery: false)
    }
    if sendDispatched {
      return .markFailed(uncertainDelivery: true)
    }
    return .retryWhenOnline
  }

  /// The note, then each shared text and link once, a blank line between them.
  public static func draft(note: String, shared: [String]) -> String {
    var seen = Set<String>()
    return ([note] + shared)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty && seen.insert($0).inserted }
      .joined(separator: "\n\n")
  }
}

/// The shares waiting in a folder, one folder each with its record and its files. A share is put
/// together in a hidden folder and then renamed into place, so the app never reads half of one.
public struct PendingShareStore: Sendable {
  public let folder: URL

  private static let record = "share.json"
  /// The extension is ended seconds after it is dismissed, so an older hidden folder is leftovers.
  private static let staleAfter: TimeInterval = 3600

  public init(folder: URL) {
    self.folder = folder
  }

  /// `Shares` in the app group's container; nil without the entitlement.
  public static var appGroup: PendingShareStore? {
    AppGroup.container.map { PendingShareStore(folder: $0.appending(path: "Shares")) }
  }

  /// Adds `share`, copying in each of `sources` as the file at its index in `share.files`.
  public func add(_ share: PendingShare, copying sources: [URL], access: ShareSheetAccess) throws {
    try add(share, copying: sources, authorized: { access.isValid })
  }

  func add(_ share: PendingShare, copying sources: [URL], authorized: () -> Bool = { true }) throws {
    guard authorized() else { throw CocoaError(.userCancelled) }
    let manager = FileManager.default
    let staging = folder.appending(path: ".\(share.id.uuidString)")
    try manager.createDirectory(at: staging, withIntermediateDirectories: true)
    do {
      for (index, (file, source)) in zip(share.files, sources).enumerated() {
        // A folder each, so two files of one name keep it.
        let place = staging.appending(path: String(index))
        try manager.createDirectory(at: place, withIntermediateDirectories: false)
        try manager.copyItem(at: source, to: place.appending(path: file.name))
      }
      let data = try JSONEncoder().encode(share)
      try data.write(to: staging.appending(path: Self.record), options: .completeFileProtectionUnlessOpen)
      guard authorized() else { throw CocoaError(.userCancelled) }
      try manager.moveItem(at: staging, to: folder.appending(path: share.id.uuidString))
    } catch {
      try? manager.removeItem(at: staging)
      throw error
    }
  }

  /// The shares waiting, the oldest first. Protected files may be temporarily unavailable.
  public func pending(now: Date = .now) -> [PendingShare] {
    let manager = FileManager.default
    guard let entries = try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.creationDateKey])
    else { return [] }
    var shares: [PendingShare] = []
    for entry in entries {
      if entry.lastPathComponent.hasPrefix(".") {
        let created = (try? entry.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? now
        if now.timeIntervalSince(created) > Self.staleAfter { try? manager.removeItem(at: entry) }
        continue
      }
      guard let data = try? Data(contentsOf: entry.appending(path: Self.record)) else { continue }
      do {
        shares.append(try JSONDecoder().decode(PendingShare.self, from: data))
      } catch {
        Logger.appGroup.error("Skipped a share that cannot be decoded: \(error.localizedDescription)")
      }
    }
    return shares.sorted { $0.sharedAt < $1.sharedAt }
  }

  /// Takes a share out of the store. Its files move into `directory`, and their new places are
  /// returned in the order of `share.files`.
  public func take(_ share: PendingShare, into directory: URL) throws -> [URL] {
    let manager = FileManager.default
    let moved = directory.appending(path: share.id.uuidString)
    try manager.createDirectory(at: directory, withIntermediateDirectories: true)
    try? manager.removeItem(at: moved)
    try manager.moveItem(at: folder.appending(path: share.id.uuidString), to: moved)
    try? manager.removeItem(at: moved.appending(path: Self.record))
    return share.files.enumerated().map { index, file in
      moved.appending(path: String(index)).appending(path: file.name)
    }
  }

  /// Returns the current on-disk file URLs for `share` without removing it from the store.
  public func fileURLs(for share: PendingShare) -> [URL] {
    let base = folder.appending(path: share.id.uuidString)
    return share.files.enumerated().map { index, file in
      base.appending(path: String(index)).appending(path: file.name)
    }
  }

  /// Returns true when `shareId`'s directory still exists on disk in this store.
  public func contains(_ shareId: UUID) -> Bool {
    FileManager.default.fileExists(atPath: folder.appending(path: shareId.uuidString).path)
  }

  /// Atomically rewrites `share`'s metadata record in place only if its folder still exists,
  /// ensuring a cancelled or completed share is never resurrected on disk.
  @discardableResult
  public func updateIfPresent(_ share: PendingShare) -> Bool {
    let base = folder.appending(path: share.id.uuidString)
    guard FileManager.default.fileExists(atPath: base.path) else { return false }
    let recordURL = base.appending(path: Self.record)
    guard let data = try? JSONEncoder().encode(share) else { return false }
    do {
      try data.write(to: recordURL, options: [.atomic, .completeFileProtectionUnlessOpen])
      return true
    } catch {
      return false
    }
  }

  /// Atomically rewrites `share`'s metadata record in place while keeping its copied files intact.
  public func update(_ share: PendingShare) throws {
    let base = folder.appending(path: share.id.uuidString)
    let recordURL = base.appending(path: Self.record)
    let data = try JSONEncoder().encode(share)
    try data.write(to: recordURL, options: [.atomic, .completeFileProtectionUnlessOpen])
  }

  /// Cancels and removes `shareId` only when it is NOT actively in flight (`inFlightIds`) and not
  /// persisted in `.sending` state, preventing disk-delete races with active attachment reads.
  @discardableResult
  public func cancelIfNotInFlight(_ shareId: UUID, inFlightIds: Set<UUID>) -> Bool {
    guard !inFlightIds.contains(shareId) else { return false }
    guard let match = pending().first(where: { $0.id == shareId }) else { return false }
    guard !match.isSending else { return false }
    remove(match)
    return true
  }

  /// Converts any share persisted in `.sending` state that is NOT actively in flight (e.g. left
  /// behind after the app was killed mid-send) into `.failed` so relaunch/reconnect never
  /// silently duplicates an already-dispatched Bot handoff.
  @discardableResult
  public func recoverInterruptedSending(
    inFlightIds: Set<UUID>,
    uncertainMessage: String,
    now: Date = .now
  ) -> [PendingShare] {
    let items = pending(now: now)
    return items.map { share in
      guard share.effectiveDeliveryStatus == .sending, !inFlightIds.contains(share.id) else {
        return share
      }
      var recovered = share
      recovered.queuedOffline = true
      recovered.deliveryStatus = .failed
      recovered.lastError = uncertainMessage
      recovered.uncertainDelivery = true
      _ = updateIfPresent(recovered)
      return recovered
    }
  }

  /// Removes every pending share belonging to another account on account switch, or clears all
  /// pending shares on sign-out (`activeAccountId == nil`).
  @discardableResult
  public func pruneForAccountChange(activeAccountId: String?, now: Date = .now) -> [PendingShare] {
    prune(now: now) { share in
      guard let activeAccountId, !activeAccountId.isEmpty else { return true }
      return share.accountId != activeAccountId
    }
  }

  /// Removes every pending share targeting `hostId`.
  @discardableResult
  public func pruneForHost(_ hostId: String, now: Date = .now) -> [PendingShare] {
    prune(now: now) { $0.destination.hostId == hostId }
  }

  /// Removes every pending Bot share targeting `(hostId, botId)`.
  @discardableResult
  public func pruneForBot(hostId: String, botId: String, now: Date = .now) -> [PendingShare] {
    prune(now: now) { share in
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return destHostId == hostId && destBotId == botId
    }
  }

  /// Removes pending Bot shares on `hostId` whose Bot ID is absent from `validBotIds`.
  @discardableResult
  public func pruneMissingBots(
    hostId: String,
    validBotIds: Set<String>,
    now: Date = .now
  ) -> [PendingShare] {
    prune(now: now) { share in
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return destHostId == hostId && !validBotIds.contains(destBotId)
    }
  }

  private func prune(now: Date, where shouldRemove: (PendingShare) -> Bool) -> [PendingShare] {
    var removed: [PendingShare] = []
    for share in pending(now: now) where shouldRemove(share) {
      remove(share)
      removed.append(share)
    }
    return removed
  }

  /// Removes a share and its files, as when its host is gone.
  public func remove(_ share: PendingShare) {
    try? FileManager.default.removeItem(at: folder.appending(path: share.id.uuidString))
  }
}

/// Serializes offline Bot share deliveries per host ID in FIFO order so multiple queued items
/// for the same computer never race each other on reconnect.
public final class PendingShareHostSerialQueue: @unchecked Sendable {
  private let lock = NSLock()
  private var tails: [String: Task<Void, Never>] = [:]

  public init() {}

  @discardableResult
  public func enqueue(
    hostId: String,
    operation: @escaping @Sendable () async -> Void
  ) -> Task<Void, Never> {
    lock.lock()
    let previous = tails[hostId]
    let next = Task {
      if let previous { _ = await previous.value }
      await operation()
    }
    tails[hostId] = next
    lock.unlock()
    return next
  }
}
