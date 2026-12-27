import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import YuyuKit

@Suite struct ArtifactExistingPDFs {
  private func sample(_ name: String) throws -> Data {
    let file = try #require(
      Bundle.module.url(
        forResource: name, withExtension: "pdf", subdirectory: "Resources/ArtifactShare/primary"))
    let data = try Data(contentsOf: file)
    #expect(data.count == 4096)
    return data
  }

  // Replace only the graphic's drawing operators, keeping the stream length and xref offsets intact.
  private func solid(_ color: String) throws -> Data {
    var data = try sample("graphic")
    let original = "q 0.15 0.42 0.68 rg 44 100 206 156 re f Q"
    let range = try #require(data.range(of: Data(original.utf8)))
    let fill = "q \(color) 0 0 320 480 re f Q".padding(toLength: range.count, withPad: " ", startingAt: 0)
    data.replaceSubrange(range, with: fill.utf8)
    return data
  }

  // Keep the media outside the crop white. Only the drawing inside the rotated crop should count.
  private func croppedPDF(_ box: CGRect, rotation: Int, drawing: String) -> Data {
    let crop = "\(box.minX) \(box.minY) \(box.maxX) \(box.maxY)"
    let objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [-64 -64 2200 2200] /CropBox [\(crop)] "
        + "/Rotate \(rotation) /Resources << >> /Contents 4 0 R >>",
      "<< /Length \(drawing.utf8.count) >>\nstream\n\(drawing)\nendstream",
    ]
    var pdf = "%PDF-1.4\n"
    var xref = "xref\n0 5\n0000000000 65535 f \n"
    for (index, object) in objects.enumerated() {
      xref += String(format: "%010ld 00000 n \n", pdf.utf8.count)
      pdf += "\(index + 1) 0 obj\n\(object)\nendobj\n"
    }
    let offset = pdf.utf8.count
    pdf += xref + "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n\(offset)\n%%EOF\n"
    return Data(pdf.utf8)
  }

  @Test(arguments: [0, 90, 180, 270])
  func distinguishesFractionalSolidCropsFromEdgeDetails(_ rotation: Int) async throws {
    for box in [
      CGRect(x: 17.25, y: 31.5, width: 319.5, height: 481.25),
      CGRect(x: -12.75, y: 18.5, width: 1694.5, height: 640.25),
    ] {
      let fill = "0.1 0.3 0.7 rg \(box.minX) \(box.minY) \(box.width) \(box.height) re f"
      let solid = croppedPDF(box, rotation: rotation, drawing: fill)
      await #expect(throws: HostRequestError.self) {
        _ = try await ArtifactPDFDocument.check(solid)
      }
      let edge = "1 g \(box.maxX - 1) \(box.minY) 1 12 re f"
      let marked = croppedPDF(box, rotation: rotation, drawing: fill + "\n" + edge)
      let pdf = try await ArtifactPDFDocument.check(marked)
      let source = try #require(CGImageSourceCreateWithData(pdf.thumbnail as CFData, nil))
      let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
      let landscape = rotation % 180 == 0 ? box.width > box.height : box.height > box.width
      #expect(max(image.width, image.height) <= 1024)
      #expect((image.width > image.height) == landscape)
    }
  }

  @Test func keepsAnImageOnlyCrop() async throws {
    let bytes = croppedPDF(
      CGRect(x: 12, y: 16, width: 100, height: 80), rotation: 90,
      drawing: "q 24 0 0 24 30 40 cm BI /W 2 /H 1 /CS /RGB /BPC 8 /F /AHx ID FF00000000FF> EI Q")
    let pdf = try await ArtifactPDFDocument.check(bytes)
    #expect(pdf.previewPage == 1)
    #expect(pdf.data == bytes)
  }

  @Test func skipsSolidCoversWithTheSameByteCountAsTheBody() async throws {
    let writer = try ArtifactPDFWriter()
    for bytes in try [sample("blank"), solid("0.96 g"), solid("0.1 0.3 0.7 rg")] {
      await #expect(throws: HostRequestError.self) {
        _ = try await ArtifactPDFDocument.check(bytes)
      }
      try await writer.append(bytes)
    }
    try await writer.append(sample("body"))
    let pdf = try await writer.finish()
    #expect(pdf.pageCount == 4)
    #expect(pdf.previewPage == 4)
    for name in ["body", "graphic"] {
      let data = try sample(name)
      for payload in [JSONValue.bytes(data), .string(data.base64EncodedString())] {
        let client = HostClient(channel: CallRecorder(["artifacts.printPdf": payload]))
        #expect(try await client.printArtifactPdf("art_qa", version: 2) == data)
      }
    }
  }

  private func client(_ data: Data, name: String = "QA.PDF") -> HostClient {
    HostClient(
      channel: CallRecorder([
        "file.read": [
          "kind": "granted", "name": .string(name), "bytes": .bytes(data),
        ]
      ]))
  }

  @Test func rejectsBlankAndDamagedDownloadsAndFallbacks() async throws {
    for data in try [sample("blank"), solid("0.96 g"), Data("%PDF-1.4\n%%EOF".utf8), Data("broken".utf8)] {
      let host = client(data)
      await #expect(throws: HostRequestError.self) {
        _ = try await host.artifactShareDownload(path: "QA.PDF", projectPath: "/qa")
      }
      await #expect(throws: HostRequestError.self) {
        _ = try await ArtifactShareFile.write(data, title: "QA", ext: "pdf")
      }
    }
  }

  @Test func existingFilesKeepOriginalBytesTypeAndPreview() async throws {
    let bytes = try sample("graphic")
    let pdf = try await ArtifactPDFDocument.check(bytes)
    let downloaded = try await client(bytes).artifactShareDownload(path: "QA.PDF", projectPath: "/qa")
    let fallback = try await ArtifactShareFile.write(bytes, title: "QA", ext: "PDF")
    for item in [downloaded, fallback] {
      #expect(item.type == .pdf)
      #expect(item.url.lastPathComponent == "QA.PDF")
      #expect(item.thumbnail == pdf.thumbnail)
      #expect(try Data(contentsOf: item.url) == bytes)
    }
    let text = Data("QA".utf8)
    let note = try await client(text, name: "note.txt").artifactShareDownload(path: "note.txt", projectPath: "/qa")
    #expect(note.thumbnail == nil)
    #expect(try Data(contentsOf: note.url) == text)
    withExtendedLifetime((downloaded, fallback, note)) {}
  }

  @Test func workspacePDFUsesMetadataEvenWithoutAnExtension() async throws {
    let damaged = BotWorkspaceFileContent(path: "report", content: "broken")
    let host = client(Data("broken".utf8), name: "report")
    for folder in [nil, "/qa"] {
      var file = damaged
      file.workspacePath = folder
      let input = file
      await #expect(throws: HostRequestError.self) {
        _ = try await host.artifactShareFile(input, path: "report", name: "report", mimeType: "Application/PDF; v=1")
      }
      await #expect(throws: HostRequestError.self) {
        _ = try await host.artifactShareFile(input, path: "report.pdf", name: "report", mimeType: nil)
      }
    }
  }

  @Test func completeTextFallbackKeepsPDFBytesAndRejectsPartialPreviews() async throws {
    // Make the binary marker comment ASCII without moving the cross-reference table.
    var bytes = try sample("body")
    let marker = try #require(bytes.range(of: Data([0xe2, 0xe3, 0xcf, 0xd3])))
    bytes.replaceSubrange(marker, with: "TEST".utf8)
    let host = client(bytes, name: "report")
    let contents = try #require(String(data: bytes, encoding: .utf8))
    let file = BotWorkspaceFileContent(path: "report", content: contents, size: Int64(bytes.count))
    for folder in [nil, "/qa"] {
      var input = file
      input.workspacePath = folder
      let shared = try await host.artifactShareFile(input, path: "report", name: "report", mimeType: nil)
      #expect(shared.type == .pdf)
      #expect(shared.url.lastPathComponent == "report.pdf")
      #expect(shared.thumbnail != nil)
      #expect(try Data(contentsOf: shared.url) == bytes)
      withExtendedLifetime(shared) {}
    }
    for bad in [
      BotWorkspaceFileContent(path: "report", content: contents, truncated: true),
      BotWorkspaceFileContent(path: "report", content: contents, binary: true),
      BotWorkspaceFileContent(path: "report", content: contents, size: Int64(bytes.count + 1)),
    ] {
      await #expect(throws: HostRequestError.self) {
        _ = try await host.artifactShareFile(bad, path: "report", name: "report.pdf", mimeType: nil)
      }
    }
  }

  @Test(arguments: ["Project.code-workspace", ".gitignore", String(repeating: "项目", count: 40) + ".md"])
  func preservesWorkspaceTextFilenamesWithoutADownload(_ name: String) async throws {
    let channel = CallRecorder()
    let file = BotWorkspaceFileContent(path: name, content: "QA")
    let shared = try await HostClient(channel: channel).artifactShareFile(
      file, path: name, name: name, mimeType: "text/plain")
    let saved = shared.url.lastPathComponent
    if name.utf8.count > 160 {
      #expect(saved.utf8.count <= 160)
      #expect(saved.hasSuffix(".md"))
      #expect(!saved.dropLast(3).isEmpty && name.hasPrefix(saved.dropLast(3)))
    } else {
      #expect(saved == name)
    }
    #expect(channel.requests.isEmpty)
    #expect(try Data(contentsOf: shared.url) == Data(file.content.utf8))
    withExtendedLifetime(shared) {}
  }

  @Test func confinesTextFallbackToItsOwnFile() async throws {
    let host = HostClient(channel: CallRecorder())
    let file = BotWorkspaceFileContent(path: "note", content: "QA")
    for name in [".", "..", "../note.md", "a\\b:c\n.md"] {
      let shared = try await host.artifactShareFile(file, path: "note", name: name, mimeType: nil)
      let url = shared.url.standardizedFileURL
      let folder = url.deletingLastPathComponent()
      #expect(folder.lastPathComponent.hasPrefix("artifact-"))
      #expect(
        folder.deletingLastPathComponent().path == FileManager.default.temporaryDirectory.standardizedFileURL.path)
      #expect(!url.lastPathComponent.contains(where: { "/\\:\n".contains($0) }))
      #expect(try Data(contentsOf: url) == Data(file.content.utf8))
      withExtendedLifetime(shared) {}
    }
    await #expect(throws: HostRequestError.self) {
      _ = try await ArtifactShareFile.write(Data(), title: "note", ext: "../txt")
    }
    await #expect(throws: HostRequestError.self) {
      _ = try await host.artifactShareFile(file, path: "note", name: "bad.pdf ", mimeType: nil)
    }
    let partial = BotWorkspaceFileContent(path: "note", content: "QA", size: 3)
    await #expect(throws: HostRequestError.self) {
      _ = try await host.artifactShareFile(partial, path: "note", name: "note.txt", mimeType: nil)
    }
  }

  @Test func deniedDownloadCannotFallBackToPreviewText() async throws {
    let channel = CallRecorder(["file.read": ["kind": "forbidden"]])
    let file = BotWorkspaceFileContent(path: "QA.txt", content: "preview", workspacePath: "/qa")
    do {
      _ = try await HostClient(channel: channel).artifactShareFile(
        file, path: file.path, name: file.path, mimeType: nil)
      Issue.record("Shared a denied file")
    } catch let error as HostRequestError {
      #expect(error.code == "forbidden")
    }
    #expect(channel.requests.map(\.method) == ["file.read"])
  }

  @Test func delayedBatchReleasesOnlyItsOwnTemporaryFiles() async throws {
    let bytes = try sample("graphic")
    let (release, signal) = AsyncStream<Void>.makeStream()
    defer { signal.finish() }
    func handoff() async throws -> ([URL], Task<Void, Never>) {
      let host = client(bytes)
      let pdf = try await host.artifactShareDownload(path: "QA.PDF", projectPath: "/qa")
      let note = BotWorkspaceFileContent(path: "note.txt", content: "QA")
      let text = try await host.artifactShareFile(note, path: note.path, name: note.path, mimeType: "text/plain")
      let retained = ArtifactShareFile.retainAfterHandoff([pdf, text]) {
        for await _ in release { break }
      }
      return ([pdf.url, text.url], retained)
    }
    let (files, retained) = try await handoff()
    #expect(try Data(contentsOf: files[0]) == bytes)
    #expect(try Data(contentsOf: files[1]) == Data("QA".utf8))
    signal.finish()
    await retained.value
    let deadline = ContinuousClock.now + .seconds(5)
    for url in files {
      let directory = url.deletingLastPathComponent().path
      while FileManager.default.fileExists(atPath: directory), ContinuousClock.now < deadline {
        try await Task.sleep(for: .milliseconds(20))
      }
      #expect(!FileManager.default.fileExists(atPath: directory))
    }
    #expect(try sample("graphic") == bytes)
  }
}
