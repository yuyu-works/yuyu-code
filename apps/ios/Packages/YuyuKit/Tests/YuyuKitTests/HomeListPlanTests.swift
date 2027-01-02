import Foundation
import Testing
import YuyuKit

@Suite struct HomeListPlanTests {
  private struct Example: Decodable {
    let name: String
    let kind: HomeListPlan.Kind
    let max: Int
    let short: Int
    let total: Int?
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

  @Test(arguments: 0..<32)
  func homeList(_ index: Int) throws {
    let url = try #require(
      Bundle.module.url(forResource: "home-list-cases", withExtension: "json", subdirectory: "Resources"))
    let examples = try JSONDecoder().decode([Example].self, from: Data(contentsOf: url))
    try #require(examples.count == 32)
    let example = examples[index]
    let plan = HomeListPlan(
      kind: example.kind, items: example.items, max: example.max, short: example.short, total: example.total)
    let want = example.want
    if let opens = want.opensByItself { #expect(plan.opensByItself == opens, "\(example.name)") }
    #expect(plan.full == want.full, "\(example.name)")
    #expect(plan.fullStack == want.fullStack, "\(example.name)")
    #expect(plan.canShorten == want.canShorten, "\(example.name)")
    #expect(plan.short == want.short, "\(example.name)")
    #expect(plan.shortStack == want.shortStack, "\(example.name)")
  }

  @Test func keepsSelectedRowWhenUnlisted() {
    let items = (1...10).map { HomeListPlan.Item(id: "\($0)", state: .read) }
    let plan = HomeListPlan(kind: .project, items: items, max: 5, short: 1, keeping: "8")
    #expect(plan.full == ["1", "2", "3", "4", "5", "8"])
    #expect(plan.fullStack?.more == 4)
    #expect(plan.short == ["1", "8"])
    #expect(plan.shortStack?.more == 8)
  }

  @Test func preservesOriginalOrderWhenKeepingBothSelectedAndWaiting() {
    // Selected item (7) precedes waiting item (9); both must appear in original order [1..5, 7, 9].
    let items = (1...10).map { i in
      HomeListPlan.Item(id: "\(i)", state: i == 9 ? .wait : .read)
    }
    let plan = HomeListPlan(kind: .project, items: items, max: 5, short: 1, keeping: "7")
    #expect(plan.full == ["1", "2", "3", "4", "5", "7", "9"])
    #expect(plan.fullStack?.more == 3)
    #expect(plan.short == ["1", "7", "9"])
    #expect(plan.shortStack?.more == 7)

    // When waiting (7) precedes selected (9), order is still [1..5, 7, 9].
    let reversed = (1...10).map { i in
      HomeListPlan.Item(id: "\(i)", state: i == 7 ? .wait : .read)
    }
    let plan2 = HomeListPlan(kind: .project, items: reversed, max: 5, short: 1, keeping: "9")
    #expect(plan2.full == ["1", "2", "3", "4", "5", "7", "9"])
    #expect(plan2.short == ["1", "7", "9"])
  }

  @Test func tapShowMoreExpandsLoadedAndFetchesUnloaded() {
    // 5 of 20 loaded shown, 46 total, online -> expand loaded immediately and fetch remaining pages.
    let onlineExpand = HomeBotExpandAction.resolve(
      showingAll: false, shownCount: 5, loadedCount: 20, hasUnloaded: true, connected: true)
    #expect(onlineExpand == .showLoadedAndFetch)

    // Same state while offline -> show the 20 already on device without sending a request.
    let offlineFirst = HomeBotExpandAction.resolve(
      showingAll: false, shownCount: 5, loadedCount: 20, hasUnloaded: true, connected: false)
    #expect(offlineFirst == .showLoadedOnly)

    // Tapping again offline after all 20 loaded are shown -> offline notice.
    let offlineSecond = HomeBotExpandAction.resolve(
      showingAll: true, shownCount: 20, loadedCount: 20, hasUnloaded: true, connected: false)
    #expect(offlineSecond == .showOfflineNotice)

    // Reconnected after partial load (35 loaded, 11 still unloaded) -> continue fetching pages.
    let resumeFetch = HomeBotExpandAction.resolve(
      showingAll: true, shownCount: 35, loadedCount: 35, hasUnloaded: true, connected: true)
    #expect(resumeFetch == .fetchMore)

    // All 12 loaded locally -> expand in place without fetching.
    let localOnly = HomeBotExpandAction.resolve(
      showingAll: false, shownCount: 5, loadedCount: 12, hasUnloaded: false, connected: true)
    #expect(localOnly == .showLoadedOnly)
  }
}
