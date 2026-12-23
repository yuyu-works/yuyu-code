import Foundation
import Testing

@testable import YuyuKit

/// The ICP filing on the About page: shown only when the build has a number, exactly as it was filed, and
/// looked up in the ministry's own registry.
@Suite struct ICPFilingTests {
  @Test(arguments: ["", " ", "   ", "\u{3000}", "\n\t "]) func isAbsentWithoutANumber(configured: String) {
    #expect(ICPFiling(number: configured) == nil)
  }

  @Test(arguments: ["湘ICP备2023015794号-4A", "  湘ICP备2023015794号-4A", "湘ICP备2023015794号-4A \n"])
  func keepsTheNumberAsFiled(configured: String) {
    #expect(ICPFiling(number: configured)?.number == "湘ICP备2023015794号-4A")
  }

  @Test func opensTheMinistrysRegistry() {
    #expect(ICPFiling.registry.absoluteString == "https://beian.miit.gov.cn/")
  }
}
