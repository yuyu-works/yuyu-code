import Foundation
import YuyuKit

/// Full-screen viewer presentation payload for unsent composer image attachments.
struct DraftImagePresentation: Identifiable {
  let id = UUID()
  let host: HostModel
  let target: MediaTarget
  let lease: DraftPreviewLease
}

/// Bridges composer `DraftAttachments` to `YuyuKit.DraftAttachmentPreview` and `MediaViewer`.
@MainActor enum DraftAttachmentViewer {
  static func previewInput(for attachment: DraftAttachment, in attachments: DraftAttachments)
    -> DraftAttachmentPreviewInput
  {
    let kind: DraftAttachmentPreviewInput.Kind =
      switch attachment.kind {
      case .image: .image
      case .video, .file: .file
      case .folder: .folder
      case .text: .text
      }
    return DraftAttachmentPreviewInput(
      id: attachment.id,
      name: attachment.name,
      kind: kind,
      isMention: attachment.mention != nil,
      isFailed: attachment.failure != nil,
      hasLocalImageBytes: attachments.hasPreviewData(for: attachment.id),
      thumbDataURL: attachment.thumbDataURL ?? attachment.record?.thumb,
      recordId: attachment.record?.id,
      recordBlob: attachment.record?.blob)
  }

  static func previewItem(
    for attachment: DraftAttachment,
    in attachments: DraftAttachments,
    sessionId: String? = nil
  ) -> MediaItem? {
    DraftAttachmentPreview.item(for: previewInput(for: attachment, in: attachments), sessionId: sessionId)
      .map { MediaItem(draftPreview: $0) }
  }

  static func presentation(
    from attachments: DraftAttachments,
    tapped draftId: UUID,
    sessionId: String? = nil
  ) -> DraftImagePresentation? {
    guard let host = attachments.host else { return nil }
    let inputs = attachments.items.map { previewInput(for: $0, in: attachments) }
    guard let selection = DraftAttachmentPreview.selection(from: inputs, tapped: draftId, sessionId: sessionId) else {
      return nil
    }
    var localBytes: [UUID: Data] = [:]
    for entry in selection.items {
      if case .local(let id) = entry.source, let bytes = attachments.previewData(for: id) {
        localBytes[id] = bytes
      }
    }
    let lease = DraftPreviewLease(bytesByDraftId: localBytes)
    let mediaItems = selection.items.map { entry in
      MediaItem(draftPreview: entry, thumb: inputs.first { $0.id == entry.draftId }?.thumbDataURL)
    }
    return DraftImagePresentation(
      host: host,
      target: MediaTarget(items: mediaItems, index: selection.startIndex),
      lease: lease)
  }
}
