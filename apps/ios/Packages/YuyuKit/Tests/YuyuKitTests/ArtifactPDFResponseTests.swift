import Foundation
import Testing

@testable import YuyuKit

func artifactSample(_ name: String, ext: String = "pdf") throws -> Data {
  let url = try #require(
    Bundle.module.url(forResource: name, withExtension: ext, subdirectory: "Resources/ArtifactShare"))
  return try Data(contentsOf: url)
}

@Suite struct ArtifactPDFResponses {
  @Test func rejectsEmptyTruncatedAndBlankHostPrints() async throws {
    let blank = try artifactSample("blank")
    let broken = Data("%PDF-1.7\n%%EOF".utf8)
    for bytes in [Data(), broken, blank] {
      let channel = CallRecorder(["artifacts.printPdf": .bytes(bytes)])
      let client = HostClient(channel: channel)
      await #expect(throws: HostRequestError.self) {
        _ = try await client.printArtifactPdf("art_qa", version: 3)
      }
      #expect(channel.requests.count == 1)
    }
  }

  @Test func rejectsBlankBase64ThroughTypedExport() async throws {
    let response = try artifactSample("blank").base64EncodedString()
    for kind in [ArtifactKind.document, .slides, .sheet] {
      let channel = CallRecorder(["artifacts.printPdf": .string(response)])
      let client = HostClient(channel: channel)
      await #expect(throws: HostRequestError.self) {
        _ = try await client.exportTypedArtifact("art_qa", version: 3, kind: kind, format: .pdf, title: "QA")
      }
      #expect(channel.requests.map(\.method) == ["artifacts.printPdf"])
    }
  }

  @Test func acceptsSmallTextImageAndBlankCoverWithoutChangingBytes() async throws {
    for sample in ["body", "graphic", "tiny", "cover"] {
      let bytes = try artifactSample(sample)
      let channel = CallRecorder(["artifacts.printPdf": .bytes(bytes)])
      let client = HostClient(channel: channel)
      #expect(try await client.printArtifactPdf("art_qa", version: 3) == bytes)
    }
  }
}
