import Foundation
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
