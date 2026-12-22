import CoreGraphics
import Foundation
import Testing
import YuyuKit

@Suite("AgentMarkArt")
struct AgentMarkArtTests {
  private static func agentMarkArtSource() throws -> String {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("YuyuCode/Theme/AgentMarkArt.swift")
    return try String(contentsOf: url, encoding: .utf8)
  }

  @Test func mapsDevEcoHarnessToValidInkEvenOddVectorMark() throws {
    let source = try Self.agentMarkArtSource()
    #expect(source.contains("case \"deveco\": deveco"))
    #expect(source.contains("    \"deveco\","))

    let marker = "private static let deveco: MarkArt = {"
    let start = try #require(source.range(of: marker)?.upperBound)
    let tail = source[start...]
    let end = try #require(tail.range(of: "\n  }()")?.lowerBound)
    let block = String(tail[..<end])

    #expect(block.contains("viewBox: CGRect(x: 0, y: 0, width: 24, height: 24)"))
    #expect(block.contains("MarkLayer(p0, paint: .ink, evenOdd: true)"))

    let regex = try NSRegularExpression(pattern: #"let p0 =\s*"([^"]+)""#)
    let range = NSRange(block.startIndex..<block.endIndex, in: block)
    let match = try #require(regex.firstMatch(in: block, range: range))
    let pathRange = try #require(Range(match.range(at: 1), in: block))
    let d = String(block[pathRange])

    let cgPath = SVGPath.parse(d)
    #expect(!cgPath.isEmpty)
    let box = cgPath.boundingBoxOfPath
    #expect(box.minX >= 0 && box.maxX <= 24.1)
    #expect(box.minY >= 0 && box.maxY <= 24.1)
    #expect(box.width > 20 && box.height > 15)
  }
}
