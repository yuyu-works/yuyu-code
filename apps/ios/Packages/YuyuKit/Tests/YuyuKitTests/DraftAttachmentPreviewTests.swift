import Foundation
import Synchronization
import Testing

@testable import YuyuKit

struct DraftAttachmentPreviewTests {
  @Test func uploadingAndReadyLocalImagesBuildOrderedViewerSelection() {
    let fileId = UUID()
    let readyImageId = UUID()
    let pastedTextId = UUID()
    let uploadingImageId = UUID()
    let failedImageId = UUID()
    let mentionImageId = UUID()
    let pendingLoadImageId = UUID()

    let entries: [DraftAttachmentPreviewInput] = [
      DraftAttachmentPreviewInput(id: fileId, name: "notes.pdf", kind: .file, recordId: "att-file"),
      DraftAttachmentPreviewInput(
        id: readyImageId,
        name: "Image 1",
        kind: .image,
        hasLocalImageBytes: true,
        thumbDataURL: "data:image/jpeg;base64,/9j/4AAQ",
        recordId: "att-1"),
      DraftAttachmentPreviewInput(id: pastedTextId, name: "Pasted text 1", kind: .text, recordId: "att-text"),
      DraftAttachmentPreviewInput(
        id: uploadingImageId,
        name: "Image 2",
        kind: .image,
        hasLocalImageBytes: true,
        thumbDataURL: "data:image/jpeg;base64,/9j/4AAQ",
        recordId: nil),
      DraftAttachmentPreviewInput(
        id: failedImageId,
        name: "Image 3",
        kind: .image,
        isFailed: true,
        hasLocalImageBytes: true,
        thumbDataURL: "data:image/jpeg;base64,/9j/4AAQ"),
      DraftAttachmentPreviewInput(
        id: mentionImageId,
        name: "diagram.png",
        kind: .image,
        isMention: true,
        hasLocalImageBytes: true,
        recordId: "att-mention"),
      DraftAttachmentPreviewInput(
        id: pendingLoadImageId,
        name: "Image 4",
        kind: .image,
        hasLocalImageBytes: false,
        thumbDataURL: nil,
        recordId: nil),
    ]

    let selection = DraftAttachmentPreview.selection(from: entries, tapped: uploadingImageId)
    #expect(
      selection
        == DraftAttachmentPreviewSelection(
          items: [
            DraftAttachmentPreviewItem(
              draftId: readyImageId, name: "Image 1", source: .local(draftId: readyImageId)),
            DraftAttachmentPreviewItem(
              draftId: uploadingImageId, name: "Image 2", source: .local(draftId: uploadingImageId)),
          ],
          startIndex: 1))

    #expect(DraftAttachmentPreview.canPreview(entries[1]))
    #expect(DraftAttachmentPreview.canPreview(entries[3]))
    #expect(!DraftAttachmentPreview.canPreview(entries[0]))
    #expect(!DraftAttachmentPreview.canPreview(entries[2]))
    #expect(!DraftAttachmentPreview.canPreview(entries[4]))
    #expect(!DraftAttachmentPreview.canPreview(entries[5]))
    #expect(!DraftAttachmentPreview.canPreview(entries[6]))
    #expect(DraftAttachmentPreview.selection(from: entries, tapped: fileId) == nil)
    #expect(DraftAttachmentPreview.selection(from: entries, tapped: failedImageId) == nil)
    #expect(DraftAttachmentPreview.selection(from: entries, tapped: UUID()) == nil)
  }

  @Test func restoredImagesResolveHostAttachmentSessionBlobAndThumbnailFallbacks() {
    let hostImageId = UUID()
    let blobImageId = UUID()
    let thumbOnlyId = UUID()
    let blankStringsId = UUID()
    let thumbURL = "data:image/png;base64,iVBORw0KGgo="

    let hostEntry = DraftAttachmentPreviewInput(
      id: hostImageId,
      name: "restored.png",
      kind: .image,
      hasLocalImageBytes: false,
      thumbDataURL: thumbURL,
      recordId: "att-host-1")
    #expect(
      DraftAttachmentPreview.item(for: hostEntry)
        == DraftAttachmentPreviewItem(
          draftId: hostImageId,
          name: "restored.png",
          source: .hostAttachment(id: "att-host-1", fallbackThumbDataURL: thumbURL)))

    let blobEntry = DraftAttachmentPreviewInput(
      id: blobImageId,
      name: "rewound.jpg",
      kind: .image,
      hasLocalImageBytes: false,
      thumbDataURL: thumbURL,
      recordId: "att-rewound",
      recordBlob: "sha256-abc")
    #expect(
      DraftAttachmentPreview.item(for: blobEntry, sessionId: "sess-1")
        == DraftAttachmentPreviewItem(
          draftId: blobImageId,
          name: "rewound.jpg",
          source: .sessionBlob(
            sessionId: "sess-1",
            hash: "sha256-abc",
            attachmentId: "att-rewound",
            fallbackThumbDataURL: thumbURL)))
    // Without a session id, fall back to host attachment lookup.
    #expect(
      DraftAttachmentPreview.item(for: blobEntry, sessionId: nil)
        == DraftAttachmentPreviewItem(
          draftId: blobImageId,
          name: "rewound.jpg",
          source: .hostAttachment(id: "att-rewound", fallbackThumbDataURL: thumbURL)))

    let thumbOnlyEntry = DraftAttachmentPreviewInput(
      id: thumbOnlyId,
      name: "thumb-only.jpg",
      kind: .image,
      hasLocalImageBytes: false,
      thumbDataURL: thumbURL,
      recordId: nil)
    #expect(
      DraftAttachmentPreview.item(for: thumbOnlyEntry)
        == DraftAttachmentPreviewItem(
          draftId: thumbOnlyId,
          name: "thumb-only.jpg",
          source: .thumbnail(draftId: thumbOnlyId, dataURL: thumbURL)))

    let blankEntry = DraftAttachmentPreviewInput(
      id: blankStringsId,
      name: "blank.png",
      kind: .image,
      hasLocalImageBytes: false,
      thumbDataURL: "   ",
      recordId: "  ",
      recordBlob: "")
    #expect(DraftAttachmentPreview.item(for: blankEntry, sessionId: " ") == nil)
  }

  @Test func decodeDataURLHandlesValidAndMalformedPayloads() {
    let raw = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    let url = "data:image/png;base64," + raw.base64EncodedString()
    #expect(DraftAttachmentPreview.decodeDataURL(url) == raw)
    #expect(DraftAttachmentPreview.decodeDataURL("data:image/png;base64,") == nil)
    #expect(DraftAttachmentPreview.decodeDataURL("not-a-data-url") == nil)
    #expect(DraftAttachmentPreview.decodeDataURL(nil) == nil)
  }

  private final class AttachmentReadStubChannel: HostChannel, @unchecked Sendable {
    private let recorded = Mutex<[(method: String, id: String?)]>([])
    private let responder: @Sendable (String, JSONValue) -> JSONValue

    init(responder: @escaping @Sendable (String, JSONValue) -> JSONValue) {
      self.responder = responder
    }

    var calls: [(method: String, id: String?)] { recorded.withLock { $0 } }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      recorded.withLock { $0.append((method, params["id"]?.stringValue)) }
      return responder(method, params)
    }

    func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
  }

  @Test func hostClientReadAttachmentDecodesBytesAndRejectsMalformedAnswer() async throws {
    let expected = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])
    let okChannel = AttachmentReadStubChannel { _, _ in
      .object(["mimeType": .string("image/jpeg"), "bytes": .bytes(expected)])
    }
    let okClient = HostClient(channel: okChannel)
    let result = try await okClient.readAttachment("att-42")
    #expect(result.mimeType == "image/jpeg")
    #expect(result.bytes == expected)
    #expect(okChannel.calls.count == 1)
    #expect(okChannel.calls.first?.method == "attachments.read")
    #expect(okChannel.calls.first?.id == "att-42")

    let badChannel = AttachmentReadStubChannel { _, _ in .object(["mimeType": .string("image/jpeg")]) }
    let badClient = HostClient(channel: badChannel)
    await #expect(throws: HostRequestError.self) {
      _ = try await badClient.readAttachment("att-bad")
    }
  }
}
