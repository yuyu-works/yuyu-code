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
      self = DeliveryStatus(rawValue: raw) ?? .failed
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

  /// Only queued sends may be dispatched automatically. The store recognizes untouched legacy shares.
  public var isAutoRetryable: Bool {
    effectiveAction == .sendNow && deliveryStatus == .queued && uncertainDelivery != true && lastError == nil
  }

  public func belongs(to activeAccount: String?) -> Bool {
    (accountId == "" ? nil : accountId) == activeAccount
  }

  public func isDraft(forHost hostId: String, botId: String) -> Bool {
    guard case .bot(hostId, botId, _) = destination else { return false }
    return effectiveAction == .draft
  }

  /// A manual retry is for the exact item reviewed. A reconnect can only resume a known queued send.
  public func shouldSend(retrying selected: PendingShare?) -> Bool {
    guard case .bot = destination, effectiveAction == .sendNow, !isSending else { return false }
    guard let selected else { return isAutoRetryable }
    return self == selected
  }

  public var draftFiles: [SessionDraft.SharedFile] {
    files.enumerated().map {
      .init(shareId: id, index: $0.offset, file: $0.element, owner: .init(accountId: accountId))
    }
  }

  /// True when delivery stopped with an error or uncertain outcome requiring user review.
  public var isFailed: Bool {
    effectiveDeliveryStatus == .failed || (effectiveAction == .sendNow && !isSending && !isAutoRetryable)
  }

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
    if !sendDispatched, error as? AttachmentFile.ReadFailure == .tooLarge {
      return .markFailed(uncertainDelivery: false)
    }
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

  public static func shareKey(shareId: UUID, fileIndex: Int) -> String { "\(shareId.uuidString):\(fileIndex)" }
}

/// Durable placement progress stored beside `share.json` without rewriting the extension's record.
public struct PendingShareProgress: Codable, Hashable, Sendable {
  public var textPlaced = false
  public var opened = false
  public var completedFiles: Set<Int> = []
  public var overflowFiles: Set<Int> = []
  public var updatedAt: Date

  public init(
    textPlaced: Bool = false, opened: Bool = false, completedFiles: Set<Int> = [],
    overflowFiles: Set<Int> = [], updatedAt: Date = .now
  ) {
    self.textPlaced = textPlaced
    self.opened = opened
    self.completedFiles = completedFiles
    self.overflowFiles = overflowFiles
    self.updatedAt = updatedAt
  }
}

/// A share paired with its placement progress and on-disk file URLs.
public struct PendingShareEntry: Hashable, Sendable, Identifiable {
  public let share: PendingShare
  public let progress: PendingShareProgress
  public let fileURLs: [URL]
  public private(set) var progressReadable = true
  public var id: UUID { share.id }
  public var needsText: Bool { !share.text.isEmpty && !progress.textPlaced }
  public var remainingFileIndices: [Int] {
    share.files.indices.filter { !progress.completedFiles.contains($0) }
  }
  public var isComplete: Bool { !needsText && remainingFileIndices.isEmpty }
  public var lastActivity: Date { max(share.sharedAt, progress.updatedAt) }
  public func shareKey(for index: Int) -> String { PendingShare.shareKey(shareId: share.id, fileIndex: index) }
}

public struct PendingSharePlan: Equatable, Sendable {
  public let addText: Bool
  public let markTextAlreadyPlaced: Bool
  public let alreadyUploadedFiles: [Int]
  public let filesToAttach: [Int]
  public let overflowFiles: [Int]
}

public enum PendingSharePlanner {
  /// A retry authorizes just the row the user reviewed, including its original delivery state.
  public static func canRetry(
    _ preview: PendingShare, visible: PendingShare?, stored: PendingShare?, accountId: String?
  ) -> Bool {
    preview.belongs(to: accountId) && preview == visible && stored?.shouldSend(retrying: preview) == true
  }

  /// Uploaded keys prevent duplicates. The original stays available if the host loses its copy.
  public static func plan(
    entry: PendingShareEntry, appliedShareIds: Set<UUID>, uploadedShareKeys: Set<String>,
    attachedShareKeys: Set<String>, existingAttachmentCount: Int, limit: Int = AttachmentLimits.count
  ) -> PendingSharePlan {
    let seenText = appliedShareIds.contains(entry.share.id)
    let remaining = entry.remainingFileIndices
    let uploaded = remaining.filter { uploadedShareKeys.contains(entry.shareKey(for: $0)) }
    let candidates = remaining.filter {
      let key = entry.shareKey(for: $0)
      return !uploadedShareKeys.contains(key) && !attachedShareKeys.contains(key)
    }
    let room = max(0, limit - existingAttachmentCount)
    return PendingSharePlan(
      addText: entry.needsText && !seenText, markTextAlreadyPlaced: entry.needsText && seenText,
      alreadyUploadedFiles: uploaded, filesToAttach: Array(candidates.prefix(room)),
      overflowFiles: Array(candidates.dropFirst(room))
    )
  }

  /// Whether a session or Bot share should navigate into its destination now. Persisting `opened`
  /// prevents a share whose files are waiting offline from popping open on every relaunch.
  public static func shouldOpenShare(
    _ entry: PendingShareEntry, isOpeningNewSession: Bool, openedShareIds: Set<UUID>
  ) -> Bool {
    !entry.progress.opened && !isOpeningNewSession && !openedShareIds.contains(entry.id)
  }

  /// Shares targeting a Bot that has no chat session yet, including records left open across an
  /// app restart or upgrade while their files waited.
  public static func emptyBotEntries(
    _ entries: [PendingShareEntry], hostId: String, botId: String, accountId: String? = nil
  ) -> [PendingShareEntry] {
    entries.filter { entry in
      entry.progressReadable && entry.share.belongs(to: accountId) && entry.share.isDraft(forHost: hostId, botId: botId)
    }
  }

  /// The latest share for New session that the page has not taken over yet, to open it with.
  public static func newSessionToOpen(_ entries: [PendingShareEntry]) -> PendingShareEntry? {
    entries.last { entry in
      guard entry.progressReadable, entry.share.effectiveAction == .draft, case .newSession = entry.share.destination
      else { return false }
      return !entry.progress.opened
    }
  }

  /// The shares whose files New session holds for this computer: those the page took over in
  /// any earlier visit, and the one it is `opening` with.
  public static func newSessionEntries(
    _ entries: [PendingShareEntry], hostId: String, opening: UUID?
  ) -> [PendingShareEntry] {
    entries.filter { entry in
      guard entry.progressReadable, entry.share.effectiveAction == .draft,
        case .newSession(hostId, _, _) = entry.share.destination else { return false }
      return entry.progress.opened || entry.id == opening
    }
  }

  /// How `SharedInbox` should handle a share targeting a Bot given the host's current Bot list.
  public enum BotDisposition: Equatable, Sendable {
    /// The Bot has a chat session ready to receive the share directly.
    case chatSession(String)
    /// The Bot exists without a chat session yet; its empty chat holds the draft and waiting files.
    case emptyBot
    /// The host is connected and its live Bot list loaded without this Bot; fall back to New session.
    case deletedBot
    /// The host is offline or its live Bot list has not loaded yet; keep waiting.
    case deferUntilBotsLoaded
  }

  public static func botDisposition(
    botExists: Bool, chatSessionId: String?, botsLoadedLive: Bool
  ) -> BotDisposition {
    guard botsLoadedLive else { return .deferUntilBotsLoaded }
    guard botExists else { return .deletedBot }
    if let chatSessionId, !chatSessionId.isEmpty { return .chatSession(chatSessionId) }
    return .emptyBot
  }

  /// Whether an empty-Bot share (whose Bot has no chat draft yet) should open and mark its text
  /// placed now. Deferred while a New session share occupies the navigation slot so the Bot's text
  /// is never marked placed before the Bot page can receive it.
  public static func shouldOpenEmptyBotShare(
    _ entry: PendingShareEntry, isOpeningNewSession: Bool, openedShareIds: Set<UUID>
  ) -> Bool {
    !entry.progress.opened && !isOpeningNewSession && !openedShareIds.contains(entry.id)
  }

  /// Whether New session may take over a share for `shareHostId` now. When another computer still
  /// holds unsent attachments on the page, a share for a different computer waits until those
  /// attachments are sent or removed.
  public static func canTakeNewSessionShare(shareHostId: String?, holderHostId: String?) -> Bool {
    guard let holderHostId, let shareHostId else { return true }
    return holderHostId == shareHostId
  }
}

/// The shares waiting in a folder, one folder each with its record and its files. A share is put
/// together in a hidden folder and then renamed into place, so the app never reads half of one.
public struct PendingShareStore: Sendable {
  public let folder: URL

  private static let record = "share.json"
  private static let progressRecord = "progress.json"
  /// The extension is ended seconds after it is dismissed, so an older hidden folder is leftovers.
  private static let staleAfter: TimeInterval = 3600
  public static let retentionAfter: TimeInterval = 14 * 86_400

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
    guard sources.count == share.files.count else { throw CocoaError(.fileReadNoSuchFile) }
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

  /// Unreadable records and unsent shares survive unless an explicit retention period was supplied.
  public func pendingEntries(
    now: Date = .now, retention: TimeInterval = .infinity
  ) -> [PendingShareEntry] {
    let manager = FileManager.default
    guard let entries = try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.creationDateKey])
    else { return [] }
    var out: [PendingShareEntry] = []
    for entry in entries {
      let created = (try? entry.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? now
      if entry.lastPathComponent.hasPrefix(".") {
        if now.timeIntervalSince(created) > Self.staleAfter { try? manager.removeItem(at: entry) }
        continue
      }
      let data: Data
      do {
        data = try Data(contentsOf: entry.appending(path: Self.record))
      } catch {
        continue
      }
      guard let share = try? JSONDecoder().decode(PendingShare.self, from: data),
        share.id.uuidString == entry.lastPathComponent
      else { continue }
      guard let progress = readProgress(in: entry, fallback: share.sharedAt) else {
        // Keep unreadable shares visible to account and host revocation, but never replay or expire them.
        out.append(
          PendingShareEntry(
            share: share, progress: PendingShareProgress(updatedAt: now),
            fileURLs: fileURLs(for: share), progressReadable: false))
        continue
      }
      let item = PendingShareEntry(
        share: restoringOriginalHandoff(share, data: data, in: entry), progress: progress,
        fileURLs: share.files.indices.map { fileURL(for: share, index: $0) })
      if (item.isComplete && item.progress.opened) || now.timeIntervalSince(item.lastActivity) > retention {
        try? manager.removeItem(at: entry)
        continue
      }
      out.append(item)
    }
    return out.sorted { $0.share.sharedAt < $1.share.sharedAt }
  }

  /// Reads only the reviewed record. Never consume another share in response to one user action.
  public func entry(_ id: UUID) -> PendingShareEntry? {
    let directory = shareFolder(id)
    guard let data = try? Data(contentsOf: directory.appending(path: Self.record)),
      let share = try? JSONDecoder().decode(PendingShare.self, from: data), share.id == id
    else { return nil }
    guard let progress = readProgress(in: directory, fallback: share.sharedAt) else { return nil }
    return PendingShareEntry(
      share: restoringOriginalHandoff(share, data: data, in: directory), progress: progress,
      fileURLs: fileURLs(for: share))
  }

  /// The previous extension wrote no status. The app always persisted "sending" before dispatch.
  /// Recognize only the original extension shape, including omitted (not null) optional fields.
  private func restoringOriginalHandoff(_ share: PendingShare, data: Data, in directory: URL) -> PendingShare {
    guard share.action == .sendNow, share.deliveryStatus == nil,
      case .bot(let host, let bot, let name?) = share.destination, !host.isEmpty, !bot.isEmpty, !name.isEmpty,
      share.lastError == nil, share.uncertainDelivery == nil, share.queuedOffline != false,
      share.accountId != "", share.agentAccountID == nil, !share.text.isEmpty || !share.files.isEmpty,
      !FileManager.default.fileExists(atPath: directory.appending(path: Self.progressRecord).path),
      let raw = try? JSONDecoder().decode(JSONValue.self, from: data), raw == (try? JSONValue(encoding: share)),
      share.files.allSatisfy({ $0 == PendingShare.File(name: $0.name, kind: $0.kind) }),
      fileURLs(for: share).allSatisfy({ FileManager.default.isReadableFile(atPath: $0.path) })
    else { return share }
    // Normalize on read only. The inbox still checks the owner, live Bot and current record before sending.
    var queued = share
    queued.deliveryStatus = .queued
    return queued
  }

  /// Restore only a still-pending index of the same share. A redirect invalidates the old tray.
  public func draftFile(
    key: String, hostId: String, accountId: String?, destination: PendingShare.Destination?
  ) -> (entry: PendingShareEntry, index: Int)? {
    let parts = key.split(separator: ":", omittingEmptySubsequences: false)
    guard parts.count == 2, let id = UUID(uuidString: String(parts[0])), let index = Int(parts[1]),
      let current = entry(id), current.share.effectiveAction == .draft,
      current.share.destination.hostId == hostId, current.share.belongs(to: accountId),
      current.share.destination == destination, current.remainingFileIndices.contains(index),
      current.shareKey(for: index) == key else { return nil }
    return (current, index)
  }

  public func pending(now: Date = .now) -> [PendingShare] {
    pendingEntries(now: now).map(\.share)
  }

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

  public func fileURL(for share: PendingShare, index: Int) -> URL {
    shareFolder(share.id).appending(path: String(index)).appending(path: share.files[index].name)
  }

  public func markTextPlaced(_ shareId: UUID, now: Date = .now) {
    updateProgress(shareId, now: now) { $0.textPlaced = true }
  }

  @discardableResult
  public func markOpened(_ shareId: UUID, textPlaced: Bool = false, now: Date = .now) -> Bool {
    updateProgress(shareId, now: now) {
      $0.opened = true
      if textPlaced { $0.textPlaced = true }
    }
  }

  public func markFileCompleted(_ shareId: UUID, index: Int, now: Date = .now) {
    guard let current = entry(shareId), current.share.effectiveAction == .draft,
      current.share.files.indices.contains(index),
      updateProgress(shareId, now: now, { $0.completedFiles.insert(index) })
    else { return }
    // After the progress: a kill in between leaves stray bytes, not a waiting file that is gone.
    try? FileManager.default.removeItem(at: shareFolder(shareId).appending(path: String(index)))
  }

  public func markFilesOverflow(_ shareId: UUID, indices: [Int], now: Date = .now) {
    // Capacity is temporary. Keep these indices eligible on the next visit.
    updateProgress(shareId, now: now) { $0.overflowFiles.formUnion(indices) }
  }

  /// Retargets a share to a new destination (such as falling back to New session after a Bot is
  /// deleted), keeping remaining files on disk and resetting placement state so the new
  /// destination opens and receives the share's text and files. Writes progress before rewriting
  /// `share.json` so a crash mid-redirect stays idempotent.
  @discardableResult
  public func redirect(
    _ shareId: UUID, to destination: PendingShare.Destination, resetPlacement: Bool = true, now: Date = .now
  ) -> PendingShareEntry? {
    let entry = shareFolder(shareId)
    guard let data = try? Data(contentsOf: entry.appending(path: Self.record)),
      var share = try? JSONDecoder().decode(PendingShare.self, from: data)
    else { return nil }
    guard var progress = readProgress(in: entry, fallback: share.sharedAt),
      share.id == shareId, share.effectiveAction == .draft, case .bot = share.destination,
      case .newSession = destination, destination.hostId == share.destination.hostId
    else { return nil }
    share.action = .draft
    if resetPlacement {
      progress.opened = false
      progress.textPlaced = false
    }
    progress.updatedAt = now
    share.destination = destination
    let updated = PendingShareEntry(
      share: share, progress: progress,
      fileURLs: share.files.indices.map { fileURL(for: share, index: $0) })
    guard !updated.isComplete else { return nil }
    do {
      try JSONEncoder().encode(progress).write(to: entry.appending(path: Self.progressRecord), options: writeOptions)
      try JSONEncoder().encode(share).write(to: entry.appending(path: Self.record), options: writeOptions)
      return updated
    } catch {
      return nil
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
      try data.write(to: recordURL, options: writeOptions)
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
    try data.write(to: recordURL, options: writeOptions)
  }

  /// Cancels and removes `shareId` only when it is NOT actively in flight (`inFlightIds`) and not
  /// persisted in `.sending` state, preventing disk-delete races with active attachment reads.
  @discardableResult
  public func cancelIfNotInFlight(_ shareId: UUID, inFlightIds: Set<UUID>) -> Bool {
    guard !inFlightIds.contains(shareId) else { return false }
    guard let match = entry(shareId)?.share, case .bot = match.destination,
      match.effectiveAction == .sendNow, !match.isSending else { return false }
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
    now: Date = .now,
    matching: (PendingShare) -> Bool = { _ in true }
  ) -> [PendingShare] {
    let items = pendingEntries(now: now).filter(\.progressReadable).map(\.share)
    return items.map { share in
      guard matching(share), share.effectiveAction == .sendNow,
        share.effectiveDeliveryStatus == .sending, !inFlightIds.contains(share.id) else {
        return share
      }
      var recovered = share
      recovered.queuedOffline = true
      recovered.deliveryStatus = .failed
      recovered.lastError = uncertainMessage
      recovered.uncertainDelivery = true
      return updateIfPresent(recovered) ? recovered : share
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

  /// Cancels immediate sends, preserving drafts for the inbox to redirect from `(hostId, botId)`.
  @discardableResult
  public func pruneForBot(
    hostId: String, botId: String, now: Date = .now, matching: (PendingShare) -> Bool = { _ in true }
  ) -> [PendingShare] {
    prune(now: now) { share in
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return matching(share) && share.effectiveAction == .sendNow && destHostId == hostId && destBotId == botId
    }
  }

  /// A missing Bot cancels automatic sends. Draft shares can still open in New session.
  @discardableResult
  public func pruneMissingBots(
    hostId: String,
    validBotIds: Set<String>,
    now: Date = .now,
    matching: (PendingShare) -> Bool = { _ in true }
  ) -> [PendingShare] {
    prune(now: now) { share in
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return matching(share) && share.effectiveAction == .sendNow && destHostId == hostId
        && !validBotIds.contains(destBotId)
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
  public func remove(_ share: PendingShare) { try? FileManager.default.removeItem(at: shareFolder(share.id)) }

  public func remove(host hostId: String) {
    for entry in pendingEntries(retention: .infinity) where entry.share.destination.hostId == hostId {
      remove(entry.share)
    }
  }

  private func shareFolder(_ id: UUID) -> URL { folder.appending(path: id.uuidString) }

  private func readProgress(in entry: URL, fallback: Date) -> PendingShareProgress? {
    do {
      let data = try Data(contentsOf: entry.appending(path: Self.progressRecord))
      return try JSONDecoder().decode(PendingShareProgress.self, from: data)
    } catch CocoaError.fileReadNoSuchFile {
      return PendingShareProgress(updatedAt: fallback)
    } catch {
      return nil
    }
  }

  @discardableResult
  private func updateProgress(_ shareId: UUID, now: Date, _ mutate: (inout PendingShareProgress) -> Void) -> Bool {
    let entry = shareFolder(shareId)
    guard let data = try? Data(contentsOf: entry.appending(path: Self.record)),
      let share = try? JSONDecoder().decode(PendingShare.self, from: data)
    else { return false }
    guard var progress = readProgress(in: entry, fallback: share.sharedAt) else { return false }
    mutate(&progress)
    progress.updatedAt = now
    guard share.id == shareId, share.effectiveAction == .draft else { return false }
    do {
      try JSONEncoder().encode(progress).write(to: entry.appending(path: Self.progressRecord), options: writeOptions)
      if PendingShareEntry(share: share, progress: progress, fileURLs: []).isComplete {
        try FileManager.default.removeItem(at: entry)
      }
      return true
    } catch { return false }
  }

  private var writeOptions: Data.WritingOptions {
    #if os(iOS)
      [.atomic, .completeFileProtectionUnlessOpen]
    #else
      [.atomic]
    #endif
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
