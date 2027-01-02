import Foundation
import Testing

@testable import YuyuKit

@Suite struct TallTextTests {
  private func parts(_ text: String, size: Double = 16) -> [String] {
    TallText.parts(AttributedString(text), size: size).map { String($0.characters) }
  }

  /// How tall `text` gets in a bubble of 290 points, in pixels at three to a point.
  private func height(_ text: String, size: Double) -> Double {
    let perLine = (290 / size).rounded(.down)
    let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
      .reduce(0) { $0 + max(1, (Double($1.count) / perLine).rounded(.up)) }
    return lines * size * 1.45 * 3
  }

  @Test func aLongMessageOnOneLineIsDrawnInPartsThatFit() {
    let sentence = "把这一段话原样留着，一个字也不要少。"
    for (text, size) in [
      (String(repeating: sentence, count: 280), 16.0), (String(repeating: sentence, count: 280), 53),
      (String(repeating: "字", count: 5000), 16),
    ] {
      #expect(height(text, size: size) > 16_384)
      let parts = parts(text, size: size)
      #expect(parts.count > 1)
      #expect(parts.joined() == text)
      #expect(parts.allSatisfy { height($0, size: size) < 16_384 })
    }
    #expect(parts(String(repeating: sentence, count: 280)).allSatisfy { $0.hasSuffix("。") })
  }

  @Test func partsEndAtALineBreakBeforeAnythingElse() {
    let line = "One line. And a little more"
    let text = Array(repeating: line, count: 400).joined(separator: "\n")
    let parts = parts(text)
    #expect(parts.count > 1)
    #expect(parts.joined(separator: "\n") == text)
    #expect(parts.allSatisfy { $0.hasPrefix("One") && $0.hasSuffix("more") })
  }

  @Test func shortMessagesStayWhole() {
    #expect(parts("") == [""])
    #expect(parts("Hi") == ["Hi"])
    #expect(parts(String(repeating: "word ", count: 200)).count == 1)
  }

  @Test func headingSizeNeverShrinksBelowBodySize() {
    #expect(TallText.headingSize(level: 1, bodySize: 17) == 19)
    #expect(TallText.headingSize(level: 2, bodySize: 17) == 19)
    #expect(TallText.headingSize(level: 3, bodySize: 17) == 17)
    #expect(TallText.headingSize(level: 6, bodySize: 28) == 28)
    #expect(TallText.headingSize(level: 2, bodySize: 28) == 30)
  }
}
