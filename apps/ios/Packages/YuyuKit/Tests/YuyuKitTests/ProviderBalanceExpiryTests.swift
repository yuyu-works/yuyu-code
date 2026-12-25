import Foundation
import Testing

@testable import YuyuKit

@Suite(.serialized) struct ProviderBalanceExpiryTests {
  private static let nowMs: Double = 1_798_200_000_000 // 2026-12-25T12:00:00Z
  private static let futureMs: Double = 1_798_740_000_000 // 2026-12-31T18:00:00Z
  private static let pastMs: Double = 1_796_126_400_000 // 2026-12-01T12:00:00Z

  private static func iosSource(_ relativePath: String) throws -> String {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent(relativePath)
    return try String(contentsOf: url, encoding: .utf8)
  }

  @Test func decodesOptionalExpiresAtFromHostBalances() throws {
    let payload: JSONValue = [
      ["label": "Add-on credits", "amount": 500, "currency": "credits", "expiresAt": .double(Self.futureMs)],
      ["label": "Org resource pack", "amount": 0, "currency": "credits", "expiresAt": .double(Self.pastMs)],
      ["label": "Balance", "amount": 12.5, "currency": "USD"],
      ["label": "NullExpiry", "amount": 3, "currency": "USD", "expiresAt": .null],
    ]
    let decoded = try payload.decode(as: [ProviderBalance].self)
    #expect(decoded.count == 4)
    #expect(decoded[0].expiresAt == Self.futureMs)
    #expect(decoded[1].expiresAt == Self.pastMs)
    #expect(decoded[2].expiresAt == nil)
    #expect(decoded[3].expiresAt == nil)
  }

  @Test func formatsActiveExpiredAndAbsentExpiryNotesForLocaleAndTimeZone() throws {
    let utc = try #require(TimeZone(identifier: "UTC"))
    let shanghai = try #require(TimeZone(identifier: "Asia/Shanghai"))
    let enUS = Locale(identifier: "en_US")
    let zhHans = Locale(identifier: "zh-Hans")

    let active = ProviderBalance(label: "Add-on credits", amount: 500, currency: "credits", expiresAt: Self.futureMs)
    #expect(active.expiryNote(now: Self.nowMs, locale: enUS, timeZone: utc) == "Expires Dec 31, 2026")
    #expect(active.expiryNote(now: Self.nowMs, locale: zhHans, timeZone: utc) == "2026年12月31日 到期")
    #expect(active.expiryNote(now: Self.nowMs, locale: zhHans, timeZone: shanghai) == "2027年1月1日 到期")

    let expired = ProviderBalance(label: "Org resource pack", amount: 0, currency: "credits", expiresAt: Self.pastMs)
    #expect(expired.expiryNote(now: Self.nowMs, locale: enUS, timeZone: utc) == "Expired Dec 1, 2026")
    #expect(expired.expiryNote(now: Self.nowMs, locale: zhHans, timeZone: utc) == "已于 2026年12月1日 过期")

    let exactNow = ProviderBalance(label: "Balance", amount: 10, currency: "credits", expiresAt: Self.nowMs)
    #expect(exactNow.expiryNote(now: Self.nowMs, locale: enUS, timeZone: utc) == "Expired Dec 25, 2026")

    let noExpiry = ProviderBalance(label: "Balance", amount: 10, currency: "USD")
    let zeroExpiry = ProviderBalance(label: "Balance", amount: 10, currency: "USD", expiresAt: 0)
    #expect(noExpiry.expiryNote(now: Self.nowMs, locale: enUS, timeZone: utc) == nil)
    #expect(zeroExpiry.expiryNote(now: Self.nowMs, locale: zhHans, timeZone: utc) == nil)
  }

  @Test func translatesDesktopBalanceLabelsAndPreservesUnknownNames() {
    let enUS = Locale(identifier: "en_US")
    let zhHans = Locale(identifier: "zh-Hans")
    let expected: [(String, String, String)] = [
      ("Balance", "Balance", "余额"),
      ("Prepaid balance", "Prepaid balance", "预付余额"),
      ("Extra usage", "Extra usage", "额外用量"),
      ("Add-on credits", "Add-on credits", "加购积分"),
      ("Org resource pack", "Org resource pack", "组织资源包"),
      ("Dedicated credits", "Dedicated credits", "专属积分"),
      ("Workspace AI Credits", "Workspace AI Credits", "Workspace AI 积分"),
      ("Recharge balance", "Recharge balance", "充值余额"),
      ("Bonus balance", "Bonus balance", "赠送余额"),
      ("Bonus credits", "Bonus credits", "赠送积分"),
      ("Paid overage on", "Paid overage on · charges so far", "已开启超额付费 · 目前费用"),
    ]
    for (raw, en, zh) in expected {
      #expect(ProviderBalance.localizedLabel(raw, locale: zhHans) == zh)
      #expect(ProviderBalance.localizedLabel(raw, locale: enUS) == en)
    }
    #expect(ProviderBalance.localizedLabel("G1 credits", locale: zhHans) == "G1 credits")
    #expect(ProviderBalance.localizedLabel("G1 credits", locale: enUS) == "G1 credits")
  }

  @Test func localizesBalanceUnitsAndFormatsAmountsLikeDesktopPlanBalance() {
    let enUS = Locale(identifier: "en_US")
    let zhHans = Locale(identifier: "zh-Hans")

    let addOn = ProviderBalance(label: "Add-on credits", amount: 500, currency: "credits", expiresAt: Self.futureMs)
    #expect(addOn.localizedLabel(locale: zhHans) == "加购积分")
    #expect(addOn.formattedAmount(locale: zhHans) == "500 积分")
    #expect(addOn.localizedLabel(locale: enUS) == "Add-on credits")
    #expect(addOn.formattedAmount(locale: enUS) == "500 credits")

    let requests = ProviderBalance(label: "Extra usage", amount: 1200, currency: "requests")
    #expect(requests.formattedAmount(locale: zhHans) == "1,200 高级请求")
    #expect(requests.formattedAmount(locale: enUS) == "1,200 premium requests")

    let custom = ProviderBalance(label: "G1 credits", amount: 12.5, currency: "tokens")
    #expect(custom.formattedAmount(locale: zhHans) == "12.5 tokens")
    #expect(custom.formattedAmount(locale: enUS) == "12.5 tokens")

    let threeLetterNonCurrency = ProviderBalance(label: "Custom", amount: 500, currency: "pts")
    #expect(threeLetterNonCurrency.formattedAmount(locale: zhHans) == "500 pts")

    let usd = ProviderBalance(label: "Balance", amount: 12.5, currency: "USD")
    #expect(usd.formattedAmount(locale: enUS) == "$12.50")
  }

  @Test func expiryNoteAndLocalizationDefaultToShownLanguage() async throws {
    let utc = try #require(TimeZone(identifier: "UTC"))
    let active = ProviderBalance(label: "Add-on credits", amount: 500, currency: "credits", expiresAt: Self.futureMs)
    let expired = ProviderBalance(label: "Org resource pack", amount: 0, currency: "credits", expiresAt: Self.pastMs)

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(active.localizedLabel() == "加购积分")
      #expect(active.formattedAmount() == "500 积分")
      #expect(active.expiryNote(now: Self.nowMs, timeZone: utc)?.hasSuffix(" 到期") == true)
      #expect(expired.expiryNote(now: Self.nowMs, timeZone: utc)?.hasPrefix("已于 ") == true)
    }

    await ShownLanguageTestGate.withLanguage("en") {
      #expect(active.localizedLabel() == "Add-on credits")
      #expect(active.formattedAmount() == "500 credits")
      #expect(active.expiryNote(now: Self.nowMs, timeZone: utc)?.hasPrefix("Expires ") == true)
      #expect(expired.expiryNote(now: Self.nowMs, timeZone: utc)?.hasPrefix("Expired ") == true)
    }
  }

  @Test func usageViewsDisplayLocalizedBalanceLabelsUnitsAndExpiryNotes() throws {
    let quotaSource = try Self.iosSource("YuyuCode/Usage/QuotaView.swift")
    let formatSource = try Self.iosSource("YuyuCode/Usage/UsageFormat.swift")
    #expect(quotaSource.components(separatedBy: ".expiryNote(now: now)").count - 1 >= 3)
    #expect(quotaSource.components(separatedBy: ".localizedLabel()").count - 1 >= 3)
    #expect(formatSource.contains("ProviderBalance.formattedAmount"))
    for hostFile in [
      "YuyuCode/Hosts/ProviderPages.swift",
      "YuyuCode/Hosts/ComputerParts.swift",
      "YuyuCode/Hosts/ComputerPage.swift",
      "YuyuCode/Hosts/AgentsPages.swift",
    ] {
      let source = try Self.iosSource(hostFile)
      #expect(source.contains(".formattedAmount()"), "\(hostFile) should format balances with formattedAmount()")
    }
  }
}
