import Foundation
import Testing

@testable import YuyuKit

@Suite struct QuotaBoardPlanTests {
  private typealias Plan = QuotaBoardPlan
  private typealias Object = [String: Any]

  private struct Input: Decodable {
    var left: Bool
    var sort: String
    var accounts: [Account]

    struct Account: Decodable {
      var id: String
      var risk: String
      var groups: [Group]
    }

    struct Group: Decodable {
      var kind: String
      var name: String?
      var windows: [Window]
    }

    struct Window: Decodable {
      var name: String
      var percent: Int
      var tone: String
      var reached: Bool
      var covered: Bool
      var money: Bool
      var resetsAt: Double?
      var runsOutAt: Double?

      func reading(index: Int) throws -> QuotaWindow {
        let limit = PlanLimit(
          window: String(index), label: name, usedPercent: Double(percent), resetsAt: resetsAt,
          state: reached ? .reached : .ok, observedAt: 0,
          amount: money ? .init(used: Double(percent), total: 100, unit: "USD") : nil, extraUsage: covered)
        var window = QuotaWindow(limit, now: 0)
        let tones: [String: QuotaWindow.Tone] = ["ok": .ok, "warn": .warn, "bad": .bad, "idle": .idle]
        window.tone = try #require(tones[tone])
        if let runsOutAt { window.status = .runsOut(runsOutAt) }
        return window
      }
    }

    func plan() throws -> Plan {
      let risks: [String: SubscriptionRisk] = ["stopped": .stopped, "login": .login, "soon": .soon, "other": .other]
      let items = try accounts.map { account in
        let groups = try account.groups.map { group in
          let kind: QuotaGroup.Kind =
            group.kind == "extra" ? .extraUsage : (group.name.map(QuotaGroup.Kind.models) ?? .plan)
          let windows = try group.windows.enumerated().map { try $0.element.reading(index: $0.offset) }
          return QuotaGroup(kind: kind, windows: windows)
        }
        return Plan.Account(id: account.id, risk: try #require(risks[account.risk]), groups: groups)
      }
      return Plan(accounts: items, sort: try #require(QuotaSort(rawValue: sort)), left: left)
    }
  }

  private func nullable<T>(_ value: T?) -> Any {
    if let value { return value }
    return NSNull()
  }

  private func title(_ title: Plan.Title) -> Object {
    switch title {
    case .none: ["kind": "none"]
    case .fine: ["kind": "fine"]
    case .allUsed: ["kind": "allUsed"]
    case .need(let count): ["kind": "need", "count": count]
    case .usable(let count): ["kind": "usable", "count": count]
    }
  }

  private func detail(_ detail: Plan.Detail) -> Object {
    switch detail {
    case .need(let stopped, let login, let soon):
      ["kind": "need", "stopped": stopped, "login": login, "soon": soon]
    case .back(let count, let at): ["kind": "back", "count": count, "at": nullable(at)]
    case .early(let count, let at): ["kind": "early", "count": count, "at": at]
    case .tightest(let percent, let at): ["kind": "tightest", "percent": percent, "at": nullable(at)]
    }
  }

  private func name(_ reading: Plan.Reading) -> String? {
    if case .models(let label)? = reading.group { return label }
    return nil
  }

  private func others(_ values: [Plan.Reading]) -> [[Any]] {
    values.map { [name($0) ?? $0.window.limit.label, $0.percent] }
  }

  private func card(_ card: Plan.Card) -> Object {
    switch card {
    case .row(let last, let rest):
      return [
        "row": true, "group": nullable(name(last)), "window": last.window.limit.label,
        "at": nullable(last.window.resetsAt), "others": others(rest),
      ]
    case .wide(let panels):
      let halves: [Object] = panels.map {
        [
          "name": nullable(name($0.main)), "big": $0.main.window.limit.label, "percent": $0.main.percent,
          "others": others($0.others),
        ]
      }
      return ["wide": true, "halves": halves]
    case .compact(let main, let rest, let more):
      guard let main else { return ["wide": false, "big": NSNull()] }
      return [
        "wide": false, "big": main.window.limit.label, "percent": main.percent,
        "others": others(rest), "more": more,
      ]
    }
  }

  @Test func includedProviderAddsAColumnWithoutChangingAccountOrder() {
    let limit = PlanLimit(
      window: "monthly", label: "Monthly", usedPercent: 62, resetsAt: nil, state: .ok,
      observedAt: 0, amount: .init(used: 24.8, total: 40, unit: "USD"))
    let plan = Plan(
      accounts: [.init(id: "account", risk: .other, groups: [])], sort: .custom, left: true,
      sources: [("provider", [limit].quotaGroups(now: 0))])
    #expect(plan.sections.first?.ids == ["account"])
    #expect(plan.columns.map(\.id) == ["account", "provider"])
    #expect(plan.columns.last?.reading?.percent == 38)
  }

  @Test(arguments: 0..<21)
  func sharedCases(_ index: Int) throws {
    let url = try #require(
      Bundle.module.url(forResource: "usage-board-cases", withExtension: "json", subdirectory: "Resources"))
    let file = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? Object)
    let cases = try #require(file["cases"] as? [Object])
    try #require(cases.count == 21)
    let item = cases[index]
    let input = try #require(item["input"] as? Object)
    let want = try #require(item["want"] as? NSDictionary)
    let plan = try JSONDecoder().decode(Input.self, from: JSONSerialization.data(withJSONObject: input)).plan()
    let groups: [Object] = plan.sections.map { ["id": $0.id.rawValue, "ids": $0.ids] }
    let columns: [Object] = plan.columns.map { column in
      [
        "id": column.id, "fill": nullable(column.reading?.percent),
        "tone": nullable(column.reading.map { String(describing: $0.window.tone) }),
      ]
    }
    let result: Object = [
      "title": title(plan.title), "sub": nullable(plan.detail.map(detail)), "columns": columns,
      "groups": groups, "cards": plan.cards.mapValues(card),
    ]
    #expect(NSDictionary(dictionary: result) == want)
  }
}
