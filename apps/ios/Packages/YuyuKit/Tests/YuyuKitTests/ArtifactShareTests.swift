import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import YuyuKit

#if canImport(UIKit)
  import LinkPresentation
  import UIKit
#endif

@Suite struct ArtifactPrintPlans {
  private func canvas(_ files: [String]) -> ArtifactContent {
    let listed = files.map { ArtifactFileInfo(path: $0, size: 30, type: ArtifactPaths.contentType($0)) }
    return ArtifactContent(title: "QA", version: 7, html: "", files: listed)
  }

  private func manifest() throws -> Data {
    let url = try #require(
      Bundle.module.url(forResource: "canvas", withExtension: "json", subdirectory: "Resources/ArtifactShare/canvas"))
    return try Data(contentsOf: url)
  }

  @Test func printsEveryFrameWithoutIndexOrOnlyTheSelectedFrame() async throws {
    let manifest = try manifest()
    let content = canvas(["canvas.json", "detail.html", "home.html"])
    let plan = try await ArtifactPrintPlan.resolve(content, version: 7, manifest: manifest)
    guard case .canvas(let pages) = plan else {
      Issue.record("Expected two canvas frames")
      return
    }
    #expect(pages.compactMap(\.file) == ["home.html", "detail.html"])
    #expect(pages.map(\.width) == [390, 390])
    #expect(pages.map(\.height) == [844, 844])
    let detail = try #require(pages.last)
    let selected = try await ArtifactPrintPlan.resolve(content, version: 7, manifest: manifest, only: detail)
    #expect(selected == .canvas([detail]))
  }

  @Test func refusesMissingFramesWrongVersionsAndForeignSelections() async throws {
    let manifest = try manifest()
    let incomplete = canvas(["canvas.json", "home.html"])
    await #expect(throws: HostRequestError.self) {
      _ = try await ArtifactPrintPlan.resolve(incomplete, version: 7, manifest: manifest)
    }
    let content = canvas(["canvas.json", "home.html", "detail.html"])
    await #expect(throws: HostRequestError.self) {
      _ = try await ArtifactPrintPlan.resolve(content, version: 8, manifest: manifest)
    }
    let other = CanvasPage(name: nil, number: 2, group: 0, index: 2, width: 390, height: 844, file: "outside.html")
    await #expect(throws: HostRequestError.self) {
      _ = try await ArtifactPrintPlan.resolve(content, version: 7, manifest: manifest, only: other)
    }
  }

  @Test func exportsOnlyTheLoadedHTMLFileOfThisOriginAndVersion() async throws {
    let files = ["index.html", "detail.html", "child.html", "folder/detail page.htm", "image.svg"]
    let content = canvas(files)
    func path(_ address: String) -> String? {
      guard let url = URL(string: address) else { return nil }
      return ArtifactPrintPlan.webPath(
        url, scheme: "kettu-artifact", origin: "qa", version: content.version, files: Set(files))
    }
    let root = "kettu-artifact://qa/_kettu/v/7/"
    #expect(path(root) == "index.html")
    let loaded = try #require(path(root + "detail.html?private=qa#section"))
    let plan = try await ArtifactPrintPlan.resolve(content, version: 7, manifest: nil, path: loaded)
    #expect(plan == .web("detail.html"))
    #expect(path(root + "folder/detail%20page.htm") == "folder/detail page.htm")
    for invalid in [
      "https://qa/_kettu/v/7/detail.html", "kettu-artifact://other/_kettu/v/7/detail.html",
      "kettu-artifact://qa:8080/_kettu/v/7/detail.html", "kettu-artifact://user@qa/_kettu/v/7/detail.html",
      "kettu-artifact://qa/_kettu/v/6/detail.html", root + "missing.html", root + "image.svg",
      root + "%2E%2E/detail.html", root + "index.html?page=0.2",
    ] {
      #expect(path(invalid) == nil)
    }
  }

  @Test func preservesLegacyGroupsAndLongPageTail() async throws {
    let html = """
      <body><div data-page="A" data-page-size="360x750"></div>
      <div data-page-group="group"><div data-page="B" data-page-size="640x480"></div></div></body>
      """
    let content = ArtifactContent(title: "QA", version: 2, html: html)
    let plan = try await ArtifactPrintPlan.resolve(content, version: 2, manifest: nil)
    guard case .canvas(let pages) = plan else {
      Issue.record("Lost legacy frame selection")
      return
    }
    #expect(pages.map(\.group) == [0, 1])
    #expect(pages.map(\.index) == [1, 1])
    #expect(pages.map(\.width) == [360, 640])
    let rects = try ArtifactPrintPlan.slices(size: CGSize(width: 820, height: 3100), pageHeight: 1160)
    #expect(rects.map(\.minY) == [0, 1160, 2320])
    #expect(rects.map(\.height) == [1160, 1160, 780])
    #expect(throws: HostRequestError.self) {
      try ArtifactPrintPlan.slices(size: .zero, pageHeight: 1160)
    }
  }

  @Test func keepsVersionAndProxyScopeOnManifestAndRelativeFiles() async throws {
    let content = canvas(["canvas.json", "home.html", "detail.html"])
    let manifest = try manifest()
    let channel = CallRecorder([
      "artifacts.read": try JSONValue(encoding: content),
      "artifacts.file": ["bytes": .bytes(manifest)],
    ])
    let client = HostClient(channel: channel)
    let version = try await client.readArtifact("art_qa", version: 7, hostId: "other", sessionId: "qa-chat")
    let data = try await client.artifactFile(
      "art_qa", version: 7, path: "canvas.json", hostId: "other", sessionId: "qa-chat")
    let plan = try await ArtifactPrintPlan.resolve(version, version: 7, manifest: data)
    guard case .canvas(let pages) = plan else {
      Issue.record("Lost proxy frames")
      return
    }
    for path in pages.compactMap(\.file) {
      _ = try await client.artifactFile("art_qa", version: 7, path: path, hostId: "other", sessionId: "qa-chat")
    }
    await #expect(throws: HostRequestError.self) {
      _ = try await client.checkedArtifactPDF("art_qa", version: 7, hostId: "other")
    }
    #expect(channel.requests.map(\.method) == ["artifacts.read", "artifacts.file", "artifacts.file", "artifacts.file"])
    for request in channel.requests {
      #expect(request.params["hostId"] == .string("other"))
      #expect(request.params["sessionId"] == .string("qa-chat"))
      #expect(request.params["version"] == .int(7))
    }
  }
}

@Suite struct ArtifactFileHandoff {
  @Test(arguments: [
    (["graphic", "body"], "PDF preview · 2 pages"),
    (["blank", "graphic", "body", "graphic", "body"], "Preview of page 2 · 5 pages"),
    (["body"], "PDF preview · 1 page"),
  ])
  func previewCaptionNamesOnlyLaterPages(pages: [String], expected: String) async throws {
    let writer = try ArtifactPDFWriter()
    for name in pages { try await writer.append(artifactSample(name)) }
    let pdf = try await writer.finish()
    #expect(String(localized: pdf.previewCaption(), table: "Yuyu", locale: Locale(identifier: "en")) == expected)
  }

  @Test func reopensMergedPagesAndChecksActualDrawingOrder() async throws {
    let writer = try ArtifactPDFWriter()
    for name in ["blank", "graphic", "body"] {
      try await writer.append(artifactSample(name))
    }
    let checked = try await writer.finish()
    #expect(checked.pageCount == 3)
    #expect(checked.previewPage == 2)
    let doc = try ArtifactPDFDocument.open(checked.data)
    #expect(doc.numberOfPages == 3)
    var drawings: [String] = []
    for number in 1...doc.numberOfPages {
      let page = try #require(doc.page(at: number))
      #expect(page.getBoxRect(.mediaBox).size == CGSize(width: 320, height: 480))
      let context = try #require(
        CGContext(
          data: nil, width: 320, height: 480, bitsPerComponent: 8, bytesPerRow: 1280,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.setFillColor(gray: 1, alpha: 1)
      context.fill(CGRect(x: 0, y: 0, width: 320, height: 480))
      context.drawPDFPage(page)
      let pixels = UnsafeRawBufferPointer(start: try #require(context.data), count: 1280 * 480)
      let colored = stride(from: 0, to: pixels.count, by: 4).contains {
        abs(Int(pixels[$0]) - Int(pixels[$0 + 2])) > 150
      }
      drawings.append(colored ? "graphic" : pixels.contains(where: { $0 < 128 }) ? "text" : "white")
      withExtendedLifetime(context) {}
    }
    #expect(drawings == ["white", "graphic", "text"])
    await #expect(throws: HostRequestError.self) {
      _ = try await ArtifactPDFDocument.check(checked.data, expectedPages: 4)
    }
  }

  #if canImport(UIKit)
    @Test @MainActor func readsFilesAndPreviewsOffTheMainActor() async throws {
      let bytes = try artifactSample("cover")
      let pdf = try await ArtifactPDFDocument.check(bytes)
      let card = try await pdf.card(title: "Cover", caption: "3 pages")
      let document = try await ArtifactShareFile.write(bytes, title: "Cover", ext: "pdf", thumbnail: pdf.thumbnail)
      let image = try await ArtifactShareFile.write(card, title: "Preview", ext: "png", thumbnail: card)
      let items = [ArtifactActivityItem(document), ArtifactActivityItem(image)]
      let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)

      try await Task.detached {
        dispatchPrecondition(condition: .notOnQueue(.main))
        for (item, type, title, expected) in [
          (items[0], UTType.pdf, "Cover", bytes), (items[1], .png, "Preview", card),
        ] {
          // Go through the Objective-C protocol just like a provider requesting the actual file.
          let source: any UIActivityItemSource = item
          let url = try #require(source.activityViewController(sheet, itemForActivityType: nil) as? URL)
          #expect(source.activityViewControllerPlaceholderItem(sheet) as? URL == url)
          #expect(source.activityViewController?(sheet, dataTypeIdentifierForActivityType: nil) == type.identifier)
          #expect(source.activityViewController?(sheet, subjectForActivityType: nil) == title)
          #expect(url.isFileURL)
          #expect(url.lastPathComponent == title + "." + (type.preferredFilenameExtension ?? ""))
          #expect(try await Self.readRepresentation(url, type: type) == expected)
          let thumbnail = source.activityViewController?(
            sheet, thumbnailImageForActivityType: nil, suggestedSize: CGSize(width: 100, height: 100))
          #expect(thumbnail != nil)
          let metadata = try #require(source.activityViewControllerLinkMetadata?(sheet))
          #expect(metadata.title == title)
          #expect(metadata.imageProvider != nil && metadata.iconProvider != nil)
          #expect(metadata.originalURL == nil && metadata.url == nil)
        }
      }.value
    }
  #endif

  private static func readRepresentation(_ url: URL, type: UTType) async throws -> Data {
    let provider = try #require(NSItemProvider(contentsOf: url))
    return try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadFileRepresentation(for: type, openInPlace: false) { copy, _, error in
        guard let copy else { return continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)) }
        continuation.resume(with: Result { try Data(contentsOf: copy) })
      }
    }
  }

  @Test func delayedReceiverReadsTheSamePDFAndASeparateImage() async throws {
    let bytes = try artifactSample("cover")
    let pdf = try await ArtifactPDFDocument.check(bytes)
    #expect(pdf.previewPage == 2)
    #expect(pdf.pageCount == 3)
    let title = String(repeating: "QA/台:账\n", count: 60)
    let image = try await pdf.card(title: title, caption: "3 pages")
    #expect(CGImageSourceCreateWithData(image as CFData, nil) != nil)
    let (release, signal) = AsyncStream<Void>.makeStream()
    defer { signal.finish() }
    func handoff() async throws -> (URL, URL, Task<Void, Never>) {
      let file = try await ArtifactShareFile.write(bytes, title: title, ext: "pdf", thumbnail: pdf.thumbnail)
      let card = try await ArtifactShareFile.write(image, title: title, ext: "png", thumbnail: image)
      #expect(file.type == .pdf)
      #expect(card.type == .png)
      #expect(file.thumbnail == pdf.thumbnail)
      #expect(file.title.utf8.count <= 160)
      #expect(!file.title.contains("/"))
      #expect(file.url.lastPathComponent == file.title + ".pdf")
      #expect(card.url.lastPathComponent == file.title + ".png")
      let retained = ArtifactShareFile.retainAfterHandoff([file, card]) {
        for await _ in release { break }
      }
      return (file.url, card.url, retained)
    }
    // Only URLs survive the sender's scope. The receiver opens both after the callback returns.
    let (file, card, retained) = try await handoff()
    let received = try await Self.readRepresentation(file, type: .pdf)
    #expect(received == bytes)
    #expect(try await Self.readRepresentation(card, type: .png) == image)
    let reopened = try await ArtifactPDFDocument.check(received)
    #expect(reopened.pageCount == 3)
    #expect(reopened.previewPage == 2)
    signal.finish()
    await retained.value
  }
}

@Suite struct ArtifactShareRecovery {
  private let manager = FileManager.default
  private let now = Date(timeIntervalSince1970: 1_800_000_000)

  private func sample(in folder: URL, modified: Date) throws -> URL {
    try manager.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(component: "report.pdf")
    try Data("sample".utf8).write(to: url)
    try manager.setAttributes([.modificationDate: modified], ofItemAtPath: folder.path)
    return url
  }

  @Test func relaunchDuringLateReadReclaimsTheBatchWithoutAnotherShare() throws {
    let root = manager.temporaryDirectory.appending(component: UUID().uuidString)
    defer { try? manager.removeItem(at: root) }
    let sender = ArtifactShareStorage(root: root)
    let receiver = ArtifactShareStorage(root: root)
    let old = now.addingTimeInterval(-86_400)
    let first = try sample(in: sender.newDirectory(), modified: old)
    let download = try sample(in: root.appending(component: "kettu-dl-" + UUID().uuidString), modified: old)
    let second = try sender.adoptDownload(download)
    #expect(!manager.fileExists(atPath: download.deletingLastPathComponent().path))
    #expect(second.lastPathComponent == download.lastPathComponent)
    let live = try sample(in: receiver.newDirectory(), modified: old)
    let handoff = now.addingTimeInterval(-30)
    ArtifactShareStorage.markHandoff(in: first.deletingLastPathComponent(), at: old)
    for url in [first, second] {
      ArtifactShareStorage.markHandoff(in: url.deletingLastPathComponent(), at: handoff)
    }
    #expect(receiver.recover(launched: now, now: now))
    #expect(receiver.recover(launched: now, now: handoff.addingTimeInterval(119)))
    for url in [first, second, live] { #expect(try Data(contentsOf: url) == Data("sample".utf8)) }
    #expect(!receiver.recover(launched: now, now: handoff.addingTimeInterval(120)))
    for url in [first, second] { #expect(!manager.fileExists(atPath: url.deletingLastPathComponent().path)) }
    #expect(!receiver.recover(launched: now, now: now.addingTimeInterval(86_400)))
    #expect(try Data(contentsOf: live) == Data("sample".utf8))
  }

  @Test func onlyRecoversOwnedDirectoriesFromPastLaunches() throws {
    let root = manager.temporaryDirectory.appending(component: UUID().uuidString)
    defer { try? manager.removeItem(at: root) }
    let previous = ArtifactShareStorage(root: root)
    let current = ArtifactShareStorage(root: root)
    let old = now.addingTimeInterval(-86_400)
    let finished = try sample(in: previous.newDirectory(), modified: old)
    ArtifactShareStorage.markHandoff(in: finished.deletingLastPathComponent(), at: old)
    let interrupted = try sample(in: previous.newDirectory(), modified: old)
    let legacy = try sample(in: root.appending(component: "artifact-" + UUID().uuidString), modified: old)
    let original = try sample(in: root.appending(component: "original"), modified: old)
    let download = try sample(in: root.appending(component: "kettu-dl-" + UUID().uuidString), modified: old)
    let other = try sample(in: root.appending(component: "artifact-share-other"), modified: old)
    let mixed = try sample(in: previous.newDirectory(), modified: old)
    let extra = mixed.deletingLastPathComponent().appending(component: "unrelated.txt")
    try Data("sample".utf8).write(to: extra)
    let regular = URL(filePath: previous.newDirectory().path, directoryHint: .notDirectory)
    try Data("sample".utf8).write(to: regular)
    let link = previous.newDirectory()
    try manager.createSymbolicLink(at: link, withDestinationURL: original.deletingLastPathComponent())
    #expect(throws: HostRequestError.self) { try previous.adoptDownload(original) }
    #expect(current.recover(launched: now, now: now))
    #expect(!manager.fileExists(atPath: finished.path))
    #expect(manager.fileExists(atPath: interrupted.path))
    #expect(manager.fileExists(atPath: legacy.path))
    #expect(!current.recover(launched: now, now: now.addingTimeInterval(86_400)))
    #expect(!manager.fileExists(atPath: interrupted.path))
    #expect(!manager.fileExists(atPath: legacy.path))
    for url in [
      original, download, other, mixed, extra, regular, link.appending(component: original.lastPathComponent),
    ] {
      #expect(try Data(contentsOf: url) == Data("sample".utf8))
    }
  }

  @Test func repeatedShortLaunchesDoNotResetAnInterruptedHandoff() throws {
    let root = manager.temporaryDirectory.appending(component: UUID().uuidString)
    defer { try? manager.removeItem(at: root) }
    let sender = ArtifactShareStorage(root: root)
    let file = try sample(in: sender.newDirectory(), modified: now.addingTimeInterval(-86_400))
    for seconds in [0, 30, 119, 120] {
      let launch = now.addingTimeInterval(TimeInterval(seconds))
      let storage = ArtifactShareStorage(root: root)
      #expect(storage.recover(launched: launch, now: launch) == (seconds < 120))
      #expect(manager.fileExists(atPath: file.path) == (seconds < 120))
    }
  }
}

@Suite struct ArtifactExportAttempts {
  @Test(arguments: [true, false])
  @MainActor func navigationOrVersionChangeDiscardsPreparedFiles(_ navigate: Bool) async throws {
    let job = ArtifactExportJob()
    let path = navigate ? "index.html" : nil
    job.updateSource(version: 7, path: path)
    let (events, sink) = AsyncStream<String>.makeStream()
    defer { sink.finish() }
    var release: CheckedContinuation<Void, Never>?
    await withCheckedContinuation { (started: CheckedContinuation<Void, Never>) in
      job.start {
        await withCheckedContinuation { (pending: CheckedContinuation<Void, Never>) in
          release = pending
          started.resume()
        }
        sink.yield(Task.isCancelled ? "cancelled" : "returned")
        return "stale"
      } complete: { _ in
        sink.yield("stale")
      }
    }
    #expect(!job.updateSource(version: 7, path: path))
    if navigate {
      #expect(job.updateSource(version: 7, path: nil))
      job.updateSource(version: 7, path: "detail.html")
    } else {
      #expect(job.updateSource(version: 8, path: nil))
    }
    // Returning to the original page must not revive the first handoff.
    job.updateSource(version: 7, path: path)
    let pending = try #require(release)
    pending.resume()
    var iterator = events.makeAsyncIterator()
    let returned = await iterator.next()
    #expect(returned == "cancelled")
    let accepted = job.start {
      "fresh"
    } complete: { _ in
      sink.yield("fresh")
    }
    try #require(accepted)
    let handedOff = await iterator.next()
    #expect(handedOff == "fresh")
  }

  @Test @MainActor func rejectsDoubleTapAndIgnoresLateReplyAfterRetry() async throws {
    let job = ArtifactExportJob()
    let (responses, receiver) = AsyncStream<String>.makeStream()
    defer { receiver.finish() }
    var release: CheckedContinuation<String, Never>?
    await withCheckedContinuation { (started: CheckedContinuation<Void, Never>) in
      job.start {
        await withCheckedContinuation { (pending: CheckedContinuation<String, Never>) in
          release = pending
          started.resume()
        }
      } complete: { result in
        receiver.yield((try? result.get()) ?? "error")
      }
    }
    let accepted = job.start {
      "duplicate"
    } complete: { _ in
      receiver.yield("duplicate")
    }
    #expect(!accepted)
    job.cancel()
    let retried = job.start {
      "retry"
    } complete: { result in
      receiver.yield((try? result.get()) ?? "error")
    }
    #expect(retried)
    let old = try #require(release)
    old.resume(returning: "late")
    var iterator = responses.makeAsyncIterator()
    let first = await iterator.next()
    #expect(first == "retry")
    receiver.finish()
    let extra = await iterator.next()
    #expect(extra == nil)
  }

  @Test @MainActor func timeoutFailsAndFreesTheNextAttempt() async {
    let job = ArtifactExportJob()
    let (pending, unblock) = AsyncStream<Void>.makeStream()
    defer { unblock.finish() }
    let timedOut = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
      job.start(timeout: .zero) {
        for await _ in pending { break }
      } complete: { result in
        if case .failure(let error) = result {
          done.resume(returning: (error as? URLError)?.code == .timedOut)
        } else {
          done.resume(returning: false)
        }
      }
    }
    #expect(timedOut)
    let accepted = job.start {
      "retry"
    } complete: { _ in
    }
    #expect(accepted)
    job.cancel()
  }
}
