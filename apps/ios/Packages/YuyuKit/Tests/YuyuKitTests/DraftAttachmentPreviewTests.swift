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

  private static func makePreparedImage(bytes: Data, thumb: String = "data:image/jpeg;base64,/9j/4AAQ") -> PreparedImage
  {
    PreparedImage(thumb: thumb, width: 1200, height: 800, bytes: bytes, mimeType: "image/jpeg", scaled: true)
  }

  private static func makeAttachment(
    id: String, name: String = "Image 1", thumb: String? = "data:image/jpeg;base64,/9j/4AAQ"
  ) -> YuyuKit.Attachment {
    YuyuKit.Attachment(
      id: id, type: "image", name: name, uri: nil, mimeType: "image/jpeg", size: 1024, sent: nil, thumb: thumb,
      blob: nil)
  }

  private struct StubPipelineError: Error {}

  @Test func pipelineDoesNotStoreRawBytesBeforePrepareAndReleasesOnUploadSuccess() async {
    let draftId = UUID()
    let rawBytes = Data(repeating: 0xAA, count: 64 * 1024)
    let scaledBytes = Data(repeating: 0xBB, count: 1024)
    let thumb = "data:image/jpeg;base64,/9j/4AAQ"
    let memory = DraftAttachmentPreviewMemory(registry: nil)

    let sawNoBytesDuringPrepare = Mutex(false)
    let sawScaledBytesDuringUpload = Mutex(false)
    let sourceDuringUpload = Mutex<DraftAttachmentPreviewSource?>(nil)
    let uploadedRecord = Mutex<YuyuKit.Attachment?>(nil)

    await DraftAttachmentImagePipeline.run(
      id: draftId,
      memory: memory,
      load: { rawBytes },
      prepare: { input in
        #expect(input == rawBytes)
        // Must never expose unscaled raw bytes before preparation finishes.
        let hidden = !memory.hasBytes(for: draftId) && memory.data(for: draftId) == nil
        sawNoBytesDuringPrepare.withLock { $0 = hidden }
        return Self.makePreparedImage(bytes: scaledBytes, thumb: thumb)
      },
      canContinue: { true },
      onPrepared: { _ in },
      upload: { prepared in
        let stored = memory.data(for: draftId)
        sawScaledBytesDuringUpload.withLock {
          $0 = (stored == scaledBytes && stored != rawBytes && prepared.bytes == scaledBytes)
        }
        let uploadingItem = DraftAttachmentPreview.item(
          for: DraftAttachmentPreviewInput(
            id: draftId,
            name: "Image 1",
            kind: .image,
            hasLocalImageBytes: memory.hasBytes(for: draftId),
            thumbDataURL: prepared.thumb,
            recordId: nil))
        sourceDuringUpload.withLock { $0 = uploadingItem?.source }
        return Self.makeAttachment(id: "att-uploaded", thumb: prepared.thumb)
      },
      onUploaded: { record in
        uploadedRecord.withLock { $0 = record }
      },
      onFailed: { error in
        Issue.record("Unexpected failure: \(error)")
      }
    )

    #expect(sawNoBytesDuringPrepare.withLock { $0 })
    #expect(sawScaledBytesDuringUpload.withLock { $0 })
    #expect(sourceDuringUpload.withLock { $0 } == .local(draftId: draftId))
    // Preview bytes must be released as soon as upload succeeds.
    #expect(memory.data(for: draftId) == nil)
    #expect(!memory.hasBytes(for: draftId))
    #expect(memory.totalBytes == 0)

    let record = uploadedRecord.withLock { $0 }
    #expect(record?.id == "att-uploaded")
    let readyItem = DraftAttachmentPreview.item(
      for: DraftAttachmentPreviewInput(
        id: draftId,
        name: "Image 1",
        kind: .image,
        hasLocalImageBytes: memory.hasBytes(for: draftId),
        thumbDataURL: thumb,
        recordId: record?.id))
    #expect(readyItem?.source == .hostAttachment(id: "att-uploaded", fallbackThumbDataURL: thumb))
  }

  @Test func pipelineReleasesPreviewBytesOnFailureAndAbortsWhenCannotContinue() async {
    let failedId = UUID()
    let scaledBytes = Data(repeating: 0xCC, count: 512)
    let memory = DraftAttachmentPreviewMemory(registry: nil)
    let failedCalled = Mutex(false)

    await DraftAttachmentImagePipeline.run(
      id: failedId,
      memory: memory,
      load: { Data(repeating: 0x11, count: 4096) },
      prepare: { _ in Self.makePreparedImage(bytes: scaledBytes) },
      canContinue: { true },
      onPrepared: { _ in },
      upload: { _ in
        #expect(memory.data(for: failedId) == scaledBytes)
        throw StubPipelineError()
      },
      onUploaded: { _ in Issue.record("Upload should have failed") },
      onFailed: { _ in failedCalled.withLock { $0 = true } }
    )

    #expect(failedCalled.withLock { $0 })
    #expect(memory.data(for: failedId) == nil)
    #expect(memory.totalBytes == 0)

    let abortedId = UUID()
    let uploadCalled = Mutex(false)
    let preparedCalled = Mutex(false)

    await DraftAttachmentImagePipeline.run(
      id: abortedId,
      memory: memory,
      load: { Data(repeating: 0x22, count: 4096) },
      prepare: { _ in Self.makePreparedImage(bytes: scaledBytes) },
      canContinue: { false },
      onPrepared: { _ in preparedCalled.withLock { $0 = true } },
      upload: { _ in
        uploadCalled.withLock { $0 = true }
        return Self.makeAttachment(id: "att-never")
      },
      onUploaded: { _ in Issue.record("Should not upload when draft/host is gone") },
      onFailed: { error in Issue.record("Abort should not fail: \(error)") }
    )

    #expect(!preparedCalled.withLock { $0 })
    #expect(!uploadCalled.withLock { $0 })
    #expect(memory.data(for: abortedId) == nil)
    #expect(memory.totalBytes == 0)
  }

  @Test func leavingSessionReleasesPreviewBytesAndBlocksLatePreparedWritesUntilReentered() {
    let firstId = UUID()
    let lateId = UUID()
    let scaled = Data(repeating: 0xDD, count: 2048)
    let changeCount = Mutex(0)
    let memory = DraftAttachmentPreviewMemory(registry: nil) {
      changeCount.withLock { $0 += 1 }
    }

    #expect(memory.storePrepared(Self.makePreparedImage(bytes: scaled), for: firstId))
    #expect(memory.data(for: firstId) == scaled)
    #expect(memory.totalBytes == scaled.count)

    memory.didLeaveSession()
    #expect(!memory.isActive)
    #expect(memory.data(for: firstId) == nil)
    #expect(memory.totalBytes == 0)
    #expect(changeCount.withLock { $0 } == 2)

    // A preparation finishing after the user already left must not repopulate memory.
    #expect(!memory.storePrepared(Self.makePreparedImage(bytes: scaled), for: lateId))
    #expect(memory.data(for: lateId) == nil)
    #expect(memory.totalBytes == 0)

    // Re-entering the session allows new uploads to retain preview bytes again.
    memory.didEnterSession()
    #expect(memory.isActive)
    #expect(memory.storePrepared(Self.makePreparedImage(bytes: scaled), for: lateId))
    #expect(memory.data(for: lateId) == scaled)
  }

  @Test func memoryWarningReleasesPreviewBytesAcrossAllRegisteredStores() {
    let registry = DraftAttachmentPreviewRegistry()
    let idA = UUID()
    let idB = UUID()
    let bytesA = Data(repeating: 0x01, count: 1024)
    let bytesB = Data(repeating: 0x02, count: 2048)
    let changesA = Mutex(0)
    let changesB = Mutex(0)

    let storeA = DraftAttachmentPreviewMemory(registry: registry) { changesA.withLock { $0 += 1 } }
    let storeB = DraftAttachmentPreviewMemory(registry: registry) { changesB.withLock { $0 += 1 } }
    do {
      let transient = DraftAttachmentPreviewMemory(registry: registry)
      withExtendedLifetime(transient) {
        #expect(transient.storePrepared(Self.makePreparedImage(bytes: bytesA), for: UUID()))
        #expect(registry.liveCount == 3)
      }
    }
    #expect(registry.liveCount == 2)

    #expect(storeA.storePrepared(Self.makePreparedImage(bytes: bytesA), for: idA))
    #expect(storeB.storePrepared(Self.makePreparedImage(bytes: bytesB), for: idB))
    #expect(storeA.totalBytes == bytesA.count)
    #expect(storeB.totalBytes == bytesB.count)

    registry.handleMemoryWarning()

    #expect(storeA.data(for: idA) == nil)
    #expect(storeB.data(for: idB) == nil)
    #expect(storeA.totalBytes == 0)
    #expect(storeB.totalBytes == 0)
    #expect(changesA.withLock { $0 } == 2)
    #expect(changesB.withLock { $0 } == 2)
    // Memory warning clears bytes without permanently disabling an active on-screen composer.
    #expect(storeA.isActive)
    #expect(storeA.storePrepared(Self.makePreparedImage(bytes: bytesA), for: idA))
  }

  @Test func takingDraftForHeldQueueReleasesOnlyTakenPreviewBytes() {
    let taken1 = UUID()
    let taken2 = UUID()
    let kept = UUID()
    let scaled = Data(repeating: 0xEE, count: 1536)
    let memory = DraftAttachmentPreviewMemory(registry: nil)

    #expect(memory.storePrepared(Self.makePreparedImage(bytes: scaled), for: taken1))
    #expect(memory.storePrepared(Self.makePreparedImage(bytes: scaled), for: taken2))
    #expect(memory.storePrepared(Self.makePreparedImage(bytes: scaled), for: kept))
    #expect(memory.count == 3)

    memory.didTakeForHeldQueue([taken1, taken2])
    #expect(memory.data(for: taken1) == nil)
    #expect(memory.data(for: taken2) == nil)
    #expect(memory.data(for: kept) == scaled)
    #expect(memory.count == 1)

    memory.didSendAll()
    #expect(memory.data(for: kept) == nil)
    #expect(memory.totalBytes == 0)
  }

  @Test func previewLeaseRetainsBytesWhileViewerIsAliveAndReleasesOnDeinit() {
    let draftId = UUID()
    let bytes = Data([0x89, 0x50, 0x4E, 0x47, 0x01, 0x02])
    var lease: DraftPreviewLease? = DraftPreviewLease(bytesByDraftId: [draftId: bytes])
    #expect(lease != nil)
    #expect(DraftPreviewBytes.data(for: draftId) == bytes)
    lease = nil
    #expect(DraftPreviewBytes.data(for: draftId) == nil)
  }

  private final class DraftStubThumbnail: Sendable {}

  @Test func draftPreviewLoaderPropagatesCancellationWithoutFallback() async throws {
    let thumbBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    let thumbURL = "data:image/png;base64," + thumbBytes.base64EncodedString()
    let cache = MediaResourceCache<DraftStubThumbnail>()
    let hostCancelKey = MediaCacheKey.carried(hostId: "host-1", key: "draft\u{0}attachment\u{0}att-cancel")
    let hostFallbackKey = MediaCacheKey.carried(hostId: "host-1", key: "draft\u{0}attachment\u{0}att-fallback")
    let blobPrimaryCancelKey = MediaCacheKey.blob(hostId: "host-1", sessionId: "sess-1", hash: "sha256-primary")
    let blobSecondaryCancelKey = MediaCacheKey.blob(hostId: "host-1", sessionId: "sess-1", hash: "sha256-secondary")
    let blobFallbackKey = MediaCacheKey.blob(hostId: "host-1", sessionId: "sess-1", hash: "sha256-fallback")

    // 1. Cancelled hostAttachment read must rethrow CancellationError rather than decoding fallback.
    let (hostStarted, hostStartedCont) = AsyncStream<Void>.makeStream()
    let hostTask = Task {
      defer { hostStartedCont.finish() }
      return try await DraftAttachmentPreviewLoader.loadHostAttachment(fallbackThumbDataURL: thumbURL) {
        try await cache.loadImmutableBytes(for: hostCancelKey) {
          hostStartedCont.yield()
          hostStartedCont.finish()
          try await Task.sleep(for: .seconds(10))
          return Data([0x01])
        }
      }
    }
    for await _ in hostStarted { break }
    hostTask.cancel()
    await #expect(throws: CancellationError.self) {
      _ = try await hostTask.value
    }

    // Non-cancellation error still falls back silently to uncached thumbnail bytes.
    let hostFallback = try await DraftAttachmentPreviewLoader.loadHostAttachment(fallbackThumbDataURL: thumbURL) {
      try await cache.loadImmutableBytes(for: hostFallbackKey) {
        throw HostRequestError(code: "unknown_method", message: "Method not supported")
      }
    }
    #expect(hostFallback.data == thumbBytes)
    #expect(hostFallback.revision == 0)
    #expect(cache.currentRevision(for: hostFallbackKey) == nil)

    // 2. Cancelled sessionBlob primary read must not invoke attachment fallback or thumbnail decode.
    let attachmentFetchCount = Mutex(0)
    let (blobStarted, blobStartedCont) = AsyncStream<Void>.makeStream()
    let blobTask = Task {
      defer { blobStartedCont.finish() }
      return try await DraftAttachmentPreviewLoader.loadSessionBlob(
        attachmentId: "att-1",
        fallbackThumbDataURL: thumbURL,
        loadCached: { fetch in
          try await cache.loadImmutableBytes(for: blobPrimaryCancelKey, fetch: fetch)
        },
        fetchBlob: {
          blobStartedCont.yield()
          blobStartedCont.finish()
          try await Task.sleep(for: .seconds(10))
          return Data([0x02])
        },
        fetchAttachment: { _ in
          attachmentFetchCount.withLock { $0 += 1 }
          return Data([0xFF, 0xD8])
        }
      )
    }
    for await _ in blobStarted { break }
    blobTask.cancel()
    await #expect(throws: CancellationError.self) {
      _ = try await blobTask.value
    }
    #expect(attachmentFetchCount.withLock { $0 } == 0)

    // 3. Cancelled sessionBlob secondary attachment read must not fall back to thumbnail decode.
    let (attStarted, attStartedCont) = AsyncStream<Void>.makeStream()
    let attTask = Task {
      defer { attStartedCont.finish() }
      return try await DraftAttachmentPreviewLoader.loadSessionBlob(
        attachmentId: "att-2",
        fallbackThumbDataURL: thumbURL,
        loadCached: { fetch in
          try await cache.loadImmutableBytes(for: blobSecondaryCancelKey, fetch: fetch)
        },
        fetchBlob: {
          throw HostRequestError(code: "not_found", message: "Blob missing")
        },
        fetchAttachment: { _ in
          attachmentFetchCount.withLock { $0 += 1 }
          attStartedCont.yield()
          attStartedCont.finish()
          try await Task.sleep(for: .seconds(10))
          return Data([0x03])
        }
      )
    }
    for await _ in attStarted { break }
    attTask.cancel()
    await #expect(throws: CancellationError.self) {
      _ = try await attTask.value
    }
    #expect(attachmentFetchCount.withLock { $0 } == 1)

    // Non-cancellation failure on both blob and attachment falls back to uncached thumbnail bytes.
    let blobFallback = try await DraftAttachmentPreviewLoader.loadSessionBlob(
      attachmentId: "att-3",
      fallbackThumbDataURL: thumbURL,
      loadCached: { fetch in
        try await cache.loadImmutableBytes(for: blobFallbackKey, fetch: fetch)
      },
      fetchBlob: {
        throw HostRequestError(code: "not_found", message: "Blob missing")
      },
      fetchAttachment: { _ in
        throw HostRequestError(code: "unknown_method", message: "Method not supported")
      }
    )
    #expect(blobFallback.data == thumbBytes)
    #expect(blobFallback.revision == 0)
    #expect(cache.currentRevision(for: blobFallbackKey) == nil)
  }

  @Test func draftPreviewLoaderPropagatesCancellationOnNonCancellationError() async throws {
    let thumbBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    let thumbURL = "data:image/png;base64," + thumbBytes.base64EncodedString()
    let hostError = HostRequestError(code: "not_found", message: "Blob missing")

    // 1. loadHostAttachment: if load throws HostRequestError after task cancellation (mirroring
    // RemoteChannel.cancel leaving an in-flight RPC open until an error/drop arrives), must throw
    // CancellationError instead of decoding the fallback thumbnail.
    let (hostInFlight, hostInFlightCont) = AsyncStream<Void>.makeStream()
    let (hostRelease, hostReleaseCont) = AsyncStream<Void>.makeStream()
    let hostTask = Task {
      try await DraftAttachmentPreviewLoader.loadHostAttachment(fallbackThumbDataURL: thumbURL) {
        hostInFlightCont.yield()
        hostInFlightCont.finish()
        for await _ in hostRelease { break }
        throw hostError
      }
    }
    for await _ in hostInFlight { break }
    hostTask.cancel()
    hostReleaseCont.yield()
    hostReleaseCont.finish()
    await #expect(throws: CancellationError.self) {
      _ = try await hostTask.value
    }

    // 2. loadSessionBlob inner catch: if fetchBlob throws HostRequestError after cancellation
    // (including inside MediaResourceCache.loadImmutableBytes's SharedMediaOperation task), must
    // throw CancellationError with zero secondary fetchAttachment calls and no thumbnail fallback.
    let attachmentFetchCount = Mutex(0)
    let (blobInFlight, blobInFlightCont) = AsyncStream<Void>.makeStream()
    let (blobRelease, blobReleaseCont) = AsyncStream<Void>.makeStream()
    let (innerDone, innerDoneCont) = AsyncStream<Void>.makeStream()
    let cache = MediaResourceCache<DraftStubThumbnail>()
    let cacheKey = MediaCacheKey.blob(hostId: "host-1", sessionId: "sess-1", hash: "sha256-host-error-after-cancel")

    let cachedBlobTask = Task {
      try await DraftAttachmentPreviewLoader.loadSessionBlob(
        attachmentId: "att-after-cancel",
        fallbackThumbDataURL: thumbURL,
        loadCached: { fetch in
          try await cache.loadImmutableBytes(for: cacheKey) {
            defer {
              innerDoneCont.yield()
              innerDoneCont.finish()
            }
            return try await fetch()
          }
        },
        fetchBlob: {
          blobInFlightCont.yield()
          blobInFlightCont.finish()
          for await _ in blobRelease { break }
          throw hostError
        },
        fetchAttachment: { _ in
          attachmentFetchCount.withLock { $0 += 1 }
          return Data([0xFF, 0xD8])
        }
      )
    }
    for await _ in blobInFlight { break }
    cachedBlobTask.cancel()
    // The shared fetch is told of the cancellation by the time the caller is, and fails after that.
    await #expect(throws: CancellationError.self) {
      _ = try await cachedBlobTask.value
    }
    blobReleaseCont.yield()
    blobReleaseCont.finish()
    for await _ in innerDone { break }
    #expect(attachmentFetchCount.withLock { $0 } == 0)

    // 3. loadSessionBlob outer catch: if loadCached / fetchAttachment throws HostRequestError while
    // already cancelled, must throw CancellationError rather than decoding the fallback thumbnail.
    let (outerInFlight, outerInFlightCont) = AsyncStream<Void>.makeStream()
    let (outerRelease, outerReleaseCont) = AsyncStream<Void>.makeStream()
    let outerBlobTask = Task {
      try await DraftAttachmentPreviewLoader.loadSessionBlob(
        attachmentId: nil,
        fallbackThumbDataURL: thumbURL,
        loadCached: { _ in
          outerInFlightCont.yield()
          outerInFlightCont.finish()
          for await _ in outerRelease { break }
          throw hostError
        },
        fetchBlob: { Data([0x01]) },
        fetchAttachment: { _ in
          attachmentFetchCount.withLock { $0 += 1 }
          return Data([0x02])
        }
      )
    }
    for await _ in outerInFlight { break }
    outerBlobTask.cancel()
    outerReleaseCont.yield()
    outerReleaseCont.finish()
    await #expect(throws: CancellationError.self) {
      _ = try await outerBlobTask.value
    }
    #expect(attachmentFetchCount.withLock { $0 } == 0)
  }
}
