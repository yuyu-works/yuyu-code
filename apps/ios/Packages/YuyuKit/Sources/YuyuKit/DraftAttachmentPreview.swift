import Foundation
import Synchronization

/// Minimal description of a composer draft attachment needed to build viewer items.
public struct DraftAttachmentPreviewInput: Equatable, Sendable {
  public enum Kind: Equatable, Sendable {
    case image
    case file
    case folder
    case text
  }

  public var id: UUID
  public var name: String
  public var kind: Kind
  public var isMention: Bool
  public var isFailed: Bool
  public var hasLocalImageBytes: Bool
  public var thumbDataURL: String?
  public var recordId: String?
  public var recordBlob: String?

  public init(
    id: UUID,
    name: String,
    kind: Kind,
    isMention: Bool = false,
    isFailed: Bool = false,
    hasLocalImageBytes: Bool = false,
    thumbDataURL: String? = nil,
    recordId: String? = nil,
    recordBlob: String? = nil
  ) {
    self.id = id
    self.name = name
    self.kind = kind
    self.isMention = isMention
    self.isFailed = isFailed
    self.hasLocalImageBytes = hasLocalImageBytes
    self.thumbDataURL = thumbDataURL
    self.recordId = recordId
    self.recordBlob = recordBlob
  }
}

/// Where the full-screen media viewer loads bytes for an unsent composer image attachment.
public enum DraftAttachmentPreviewSource: Equatable, Hashable, Sendable {
  /// Scaled local image bytes held while the composer attachment is uploading.
  case local(draftId: UUID)
  /// Restored draft image fetched from the host via `attachments.read`, with a thumbnail fallback.
  case hostAttachment(id: String, fallbackThumbDataURL: String?)
  /// Restored image linked to a session blob, falling back to `attachments.read` or its thumbnail.
  case sessionBlob(sessionId: String, hash: String, attachmentId: String?, fallbackThumbDataURL: String?)
  /// Thumbnail-only fallback when neither local bytes nor a host identifier is available.
  case thumbnail(draftId: UUID, dataURL: String)
}

/// One draft image entry ready to pass into the full-screen media viewer.
public struct DraftAttachmentPreviewItem: Equatable, Hashable, Sendable {
  public var draftId: UUID
  public var name: String
  public var source: DraftAttachmentPreviewSource

  public init(draftId: UUID, name: String, source: DraftAttachmentPreviewSource) {
    self.draftId = draftId
    self.name = name
    self.source = source
  }
}

/// Ordered previewable draft images and the tapped starting index for the media viewer.
public struct DraftAttachmentPreviewSelection: Equatable, Sendable {
  public var items: [DraftAttachmentPreviewItem]
  public var startIndex: Int

  public init(items: [DraftAttachmentPreviewItem], startIndex: Int) {
    self.items = items
    self.startIndex = startIndex
  }
}

/// Pure conversion from composer draft attachments to full-screen media viewer items.
public enum DraftAttachmentPreview {
  /// Whether `entry` can be opened in the full-screen image viewer.
  public static func canPreview(_ entry: DraftAttachmentPreviewInput, sessionId: String? = nil) -> Bool {
    item(for: entry, sessionId: sessionId) != nil
  }

  /// Resolves a single draft attachment into a viewer item, or nil when it is not a previewable image.
  public static func item(
    for entry: DraftAttachmentPreviewInput,
    sessionId: String? = nil
  ) -> DraftAttachmentPreviewItem? {
    guard entry.kind == .image, !entry.isMention, !entry.isFailed else { return nil }
    let thumb = nonEmpty(entry.thumbDataURL)
    let recordId = nonEmpty(entry.recordId)
    let recordBlob = nonEmpty(entry.recordBlob)
    let normalizedSessionId = nonEmpty(sessionId)

    let source: DraftAttachmentPreviewSource
    if entry.hasLocalImageBytes {
      source = .local(draftId: entry.id)
    } else if let normalizedSessionId, let recordBlob {
      source = .sessionBlob(
        sessionId: normalizedSessionId,
        hash: recordBlob,
        attachmentId: recordId,
        fallbackThumbDataURL: thumb)
    } else if let recordId {
      source = .hostAttachment(id: recordId, fallbackThumbDataURL: thumb)
    } else if let thumb {
      source = .thumbnail(draftId: entry.id, dataURL: thumb)
    } else {
      return nil
    }

    return DraftAttachmentPreviewItem(draftId: entry.id, name: entry.name, source: source)
  }

  /// Builds the ordered list of previewable draft images and the index matching `tapped`.
  public static func selection(
    from entries: [DraftAttachmentPreviewInput],
    tapped draftId: UUID,
    sessionId: String? = nil
  ) -> DraftAttachmentPreviewSelection? {
    let items = entries.compactMap { item(for: $0, sessionId: sessionId) }
    guard let startIndex = items.firstIndex(where: { $0.draftId == draftId }) else { return nil }
    return DraftAttachmentPreviewSelection(items: items, startIndex: startIndex)
  }

  /// Decodes a base64 image data URL (`data:image/...;base64,...`) into raw bytes.
  public static func decodeDataURL(_ dataURL: String?) -> Data? {
    guard let dataURL, let comma = dataURL.firstIndex(of: ",") else { return nil }
    let payload = String(dataURL[dataURL.index(after: comma)...])
    guard !payload.isEmpty, let data = Data(base64Encoded: payload, options: .ignoreUnknownCharacters), !data.isEmpty
    else { return nil }
    return data
  }

  private static func nonEmpty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
      return nil
    }
    return trimmed
  }
}

/// Holds in-memory draft image bytes only while a full-screen viewer presentation is alive.
public enum DraftPreviewBytes {
  private static let active = Mutex<[UUID: [UUID: Data]]>([:])

  public static func register(_ bytesByDraftId: [UUID: Data]) -> UUID {
    let token = UUID()
    guard !bytesByDraftId.isEmpty else { return token }
    active.withLock { $0[token] = bytesByDraftId }
    return token
  }

  public static func release(_ token: UUID) {
    active.withLock { _ = $0.removeValue(forKey: token) }
  }

  public static func data(for draftId: UUID) -> Data? {
    active.withLock { sessions in
      for bytes in sessions.values {
        if let found = bytes[draftId] { return found }
      }
      return nil
    }
  }
}

/// Releases registered draft image bytes automatically when the viewer presentation is dismissed.
public final class DraftPreviewLease: Sendable {
  public let token: UUID

  public init(bytesByDraftId: [UUID: Data]) {
    self.token = DraftPreviewBytes.register(bytesByDraftId)
  }

  deinit {
    DraftPreviewBytes.release(token)
  }
}

/// Weakly tracks live draft preview stores so memory warnings release every active draft's bytes.
public final class DraftAttachmentPreviewRegistry: Sendable {
  public static let shared = DraftAttachmentPreviewRegistry()

  private struct WeakBox: @unchecked Sendable {
    weak var value: DraftAttachmentPreviewMemory?
  }

  private let entries = Mutex<[UUID: WeakBox]>([:])

  public init() {}

  func register(_ memory: DraftAttachmentPreviewMemory, token: UUID) {
    entries.withLock { entries in
      entries = entries.filter { $0.value.value != nil }
      entries[token] = WeakBox(value: memory)
    }
  }

  func unregister(token: UUID) {
    entries.withLock { _ = $0.removeValue(forKey: token) }
  }

  /// Releases in-memory preview bytes across every live draft store.
  public func handleMemoryWarning() {
    let live: [DraftAttachmentPreviewMemory] = entries.withLock { entries in
      var active: [DraftAttachmentPreviewMemory] = []
      var kept: [UUID: WeakBox] = [:]
      for (token, box) in entries {
        if let value = box.value {
          kept[token] = box
          active.append(value)
        }
      }
      entries = kept
      return active
    }
    for memory in live {
      memory.didReceiveMemoryWarning()
    }
  }

  /// Number of currently live registered stores.
  public var liveCount: Int {
    entries.withLock { entries in
      entries = entries.filter { $0.value.value != nil }
      return entries.count
    }
  }
}

/// Owns a draft's scaled in-memory preview bytes during upload and releases them on upload
/// completion, failure, removal, held-queue staging, leaving the session, or memory warnings.
public final class DraftAttachmentPreviewMemory: Sendable {
  private struct State: Sendable {
    var bytesByDraftId: [UUID: Data] = [:]
    var isActive: Bool
    var onChange: (@Sendable () -> Void)?
  }

  private let state: Mutex<State>
  private let registryToken = UUID()
  private let registry: DraftAttachmentPreviewRegistry?

  public init(
    active: Bool = true,
    registry: DraftAttachmentPreviewRegistry? = .shared,
    onChange: (@Sendable () -> Void)? = nil
  ) {
    self.state = Mutex(State(isActive: active, onChange: onChange))
    self.registry = registry
    registry?.register(self, token: registryToken)
  }

  deinit {
    registry?.unregister(token: registryToken)
  }

  public func setOnChange(_ handler: (@Sendable () -> Void)?) {
    state.withLock { $0.onChange = handler }
  }

  /// Marks an image as preparing; never stores unscaled raw bytes before `prepare` completes.
  public func beginPreparing(_ id: UUID) {
    let handler = state.withLock { state -> (@Sendable () -> Void)? in
      guard state.bytesByDraftId.removeValue(forKey: id) != nil else { return nil }
      return state.onChange
    }
    handler?()
  }

  /// Stores scaled bytes produced by `AttachmentImage.prepare` while the owning draft is active.
  @discardableResult
  public func storePrepared(_ prepared: PreparedImage, for id: UUID) -> Bool {
    let result = state.withLock { state -> (stored: Bool, onChange: (@Sendable () -> Void)?) in
      guard state.isActive, !prepared.bytes.isEmpty else { return (false, nil) }
      state.bytesByDraftId[id] = prepared.bytes
      return (true, state.onChange)
    }
    result.onChange?()
    return result.stored
  }

  /// Releases local preview bytes once the host holds the uploaded attachment record.
  public func didUpload(_ id: UUID) {
    remove(id)
  }

  /// Releases local preview bytes when preparation or upload fails.
  public func didFail(_ id: UUID) {
    remove(id)
  }

  /// Releases local preview bytes when the attachment tile is removed.
  public func didRemove(_ id: UUID) {
    remove(id)
  }

  /// Keeps only preview bytes belonging to `ids` (for example after restoring a rewound draft).
  public func retainOnly(_ ids: Set<UUID>) {
    let handler = state.withLock { state -> (@Sendable () -> Void)? in
      let before = state.bytesByDraftId.count
      state.bytesByDraftId = state.bytesByDraftId.filter { ids.contains($0.key) }
      return state.bytesByDraftId.count != before ? state.onChange : nil
    }
    handler?()
  }

  /// Releases local preview bytes for items moved into the offline/pending held send queue.
  public func didTakeForHeldQueue(_ ids: [UUID]) {
    guard !ids.isEmpty else { return }
    let handler = state.withLock { state -> (@Sendable () -> Void)? in
      var removed = false
      for id in ids where state.bytesByDraftId.removeValue(forKey: id) != nil {
        removed = true
      }
      return removed ? state.onChange : nil
    }
    handler?()
  }

  /// Releases all local preview bytes once a draft is sent or replaced.
  public func didSendAll() {
    clearBytes()
  }

  /// Marks the owning session as off-screen and releases all retained preview bytes.
  public func didLeaveSession() {
    let handler = state.withLock { state -> (@Sendable () -> Void)? in
      state.isActive = false
      guard !state.bytesByDraftId.isEmpty else { return nil }
      state.bytesByDraftId.removeAll()
      return state.onChange
    }
    handler?()
  }

  /// Re-enables local preview retention while the owning session is on screen.
  public func didEnterSession() {
    state.withLock { $0.isActive = true }
  }

  /// Releases all retained preview bytes in response to a system memory warning.
  public func didReceiveMemoryWarning() {
    clearBytes()
  }

  public func data(for id: UUID) -> Data? {
    state.withLock { $0.bytesByDraftId[id] }
  }

  public func hasBytes(for id: UUID) -> Bool {
    state.withLock { $0.bytesByDraftId[id] != nil }
  }

  public var isActive: Bool {
    state.withLock { $0.isActive }
  }

  public var count: Int {
    state.withLock { $0.bytesByDraftId.count }
  }

  public var totalBytes: Int {
    state.withLock { $0.bytesByDraftId.values.reduce(0) { $0 + $1.count } }
  }

  private func remove(_ id: UUID) {
    let handler = state.withLock { state -> (@Sendable () -> Void)? in
      guard state.bytesByDraftId.removeValue(forKey: id) != nil else { return nil }
      return state.onChange
    }
    handler?()
  }

  private func clearBytes() {
    let handler = state.withLock { state -> (@Sendable () -> Void)? in
      guard !state.bytesByDraftId.isEmpty else { return nil }
      state.bytesByDraftId.removeAll()
      return state.onChange
    }
    handler?()
  }
}

/// Coordinates preparing and uploading a draft image without exposing unscaled raw bytes to
/// preview storage, releasing scaled bytes once upload finishes, fails, or aborts.
public enum DraftAttachmentImagePipeline {
  public static func run(
    id: UUID,
    memory: DraftAttachmentPreviewMemory,
    load: @escaping @Sendable () async throws -> Data,
    prepare: @escaping @Sendable (Data) throws -> PreparedImage = { try AttachmentImage.prepare($0) },
    canContinue: @escaping @MainActor () -> Bool,
    onPrepared: @escaping @MainActor (PreparedImage) -> Void,
    upload: @escaping @MainActor (PreparedImage) async throws -> Attachment,
    onUploaded: @escaping @MainActor (Attachment) -> Void,
    onFailed: @escaping @MainActor (any Error) -> Void
  ) async {
    memory.beginPreparing(id)
    do {
      // Keep raw bytes scoped to the detached preparation step so unscaled image data drops
      // before scaled preview retention or network upload starts.
      let prepared = try await loadAndPrepare(load: load, prepare: prepare)
      guard await canContinue() else {
        memory.didRemove(id)
        return
      }
      _ = memory.storePrepared(prepared, for: id)
      await onPrepared(prepared)
      let record = try await upload(prepared)
      memory.didUpload(id)
      await onUploaded(record)
    } catch {
      memory.didFail(id)
      await onFailed(error)
    }
  }

  private static func loadAndPrepare(
    load: @escaping @Sendable () async throws -> Data,
    prepare: @escaping @Sendable (Data) throws -> PreparedImage
  ) async throws -> PreparedImage {
    let raw = try await load()
    return try await Task.detached(priority: .userInitiated) {
      try prepare(raw)
    }.value
  }
}

/// Resolves remote bytes for restored draft image previews while propagating task cancellation
/// instead of decoding thumbnail fallbacks or issuing secondary fetches.
public enum DraftAttachmentPreviewLoader {
  public static func loadHostAttachment(
    isolation: isolated (any Actor)? = #isolation,
    fallbackThumbDataURL: String?,
    load: () async throws -> MediaBytesPayload
  ) async throws -> MediaBytesPayload {
    do {
      return try await load()
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      try Task.checkCancellation()
      // Return thumbnail fallback uncached so reconnecting can fetch full resolution later.
      guard let fallback = DraftAttachmentPreview.decodeDataURL(fallbackThumbDataURL) else { throw error }
      return MediaBytesPayload(data: fallback, media: nil, revision: 0, contentChanged: false, isThumbnail: true)
    }
  }

  public static func loadSessionBlob(
    isolation: isolated (any Actor)? = #isolation,
    attachmentId: String?,
    fallbackThumbDataURL: String?,
    loadCached: (@escaping @Sendable () async throws -> Data) async throws -> MediaBytesPayload,
    fetchBlob: @escaping @Sendable () async throws -> Data,
    fetchAttachment: @escaping @Sendable (String) async throws -> Data
  ) async throws -> MediaBytesPayload {
    do {
      return try await loadCached {
        do {
          return try await fetchBlob()
        } catch is CancellationError {
          throw CancellationError()
        } catch {
          try Task.checkCancellation()
          if let attachmentId {
            return try await fetchAttachment(attachmentId)
          }
          throw error
        }
      }
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      try Task.checkCancellation()
      guard let fallback = DraftAttachmentPreview.decodeDataURL(fallbackThumbDataURL) else { throw error }
      return MediaBytesPayload(data: fallback, media: nil, revision: 0, contentChanged: false, isThumbnail: true)
    }
  }
}
