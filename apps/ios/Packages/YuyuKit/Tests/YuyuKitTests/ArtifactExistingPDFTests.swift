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
}
