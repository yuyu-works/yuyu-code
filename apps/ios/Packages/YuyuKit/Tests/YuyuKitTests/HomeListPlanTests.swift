import Foundation
import Testing
import YuyuKit

@Suite struct HomeListPlanTests {
  private struct Example: Decodable {
    let name: String
    let kind: HomeListPlan.Kind
    let max: Int
    let short: Int
    let items: [HomeListPlan.Item]
    let want: Expected
  }

  private struct Expected: Decodable {
    let opensByItself: Bool?
    let full: [String]
    let fullStack: HomeListPlan.Stack?
    let canShorten: Bool
    let short: [String]?
    let shortStack: HomeListPlan.Stack?
  }

  @Test(arguments: 0..<26)
  func homeList(_ index: Int) throws {
    let url = try #require(
      Bundle.module.url(forResource: "home-list-cases", withExtension: "json", subdirectory: "Resources"))
    let examples = try JSONDecoder().decode([Example].self, from: Data(contentsOf: url))
    try #require(examples.count == 26)
    let example = examples[index]
    let plan = HomeListPlan(kind: example.kind, items: example.items, max: example.max, short: example.short)
    let want = example.want
    if let opens = want.opensByItself { #expect(plan.opensByItself == opens, "\(example.name)") }
    #expect(plan.full == want.full, "\(example.name)")
    #expect(plan.fullStack == want.fullStack, "\(example.name)")
    #expect(plan.canShorten == want.canShorten, "\(example.name)")
    #expect(plan.short == want.short, "\(example.name)")
    #expect(plan.shortStack == want.shortStack, "\(example.name)")
  }
}
