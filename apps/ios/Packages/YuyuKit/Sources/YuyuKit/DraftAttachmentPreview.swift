import Foundation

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
  /// Local image bytes held by the composer draft (available while uploading as well as ready).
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
