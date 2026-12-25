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
      ["label": "加油包", "amount": 500, "currency": "credits", "expiresAt": .double(Self.futureMs)],
      ["label": "组织资源包", "amount": 0, "currency": "credits", "expiresAt": .double(Self.pastMs)],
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

    let active = ProviderBalance(label: "加油包", amount: 500, currency: "credits", expiresAt: Self.futureMs)
    #expect(active.expiryNote(now: Self.nowMs, locale: enUS, timeZone: utc) == "Expires Dec 31, 2026")
    #expect(active.expiryNote(now: Self.nowMs, locale: zhHans, timeZone: utc) == "2026年12月31日 到期")
    #expect(active.expiryNote(now: Self.nowMs, locale: zhHans, timeZone: shanghai) == "2027年1月1日 到期")

    let expired = ProviderBalance(label: "组织资源包", amount: 0, currency: "credits", expiresAt: Self.pastMs)
    #expect(expired.expiryNote(now: Self.nowMs, locale: enUS, timeZone: utc) == "Expired Dec 1, 2026")
    #expect(expired.expiryNote(now: Self.nowMs, locale: zhHans, timeZone: utc) == "已于 2026年12月1日 过期")

    let exactNow = ProviderBalance(label: "Boundary", amount: 10, currency: "credits", expiresAt: Self.nowMs)
    #expect(exactNow.expiryNote(now: Self.nowMs, locale: enUS, timeZone: utc) == "Expired Dec 25, 2026")

    let noExpiry = ProviderBalance(label: "Balance", amount: 10, currency: "USD")
    let zeroExpiry = ProviderBalance(label: "Balance", amount: 10, currency: "USD", expiresAt: 0)
    #expect(noExpiry.expiryNote(now: Self.nowMs, locale: enUS, timeZone: utc) == nil)
    #expect(zeroExpiry.expiryNote(now: Self.nowMs, locale: zhHans, timeZone: utc) == nil)
  }

  @Test func expiryNoteDefaultsToShownLanguage() async throws {
    let utc = try #require(TimeZone(identifier: "UTC"))
    let active = ProviderBalance(label: "Add-on", amount: 500, currency: "credits", expiresAt: Self.futureMs)
    let expired = ProviderBalance(label: "Org pack", amount: 0, currency: "credits", expiresAt: Self.pastMs)

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(active.expiryNote(now: Self.nowMs, timeZone: utc)?.hasSuffix(" 到期") == true)
      #expect(expired.expiryNote(now: Self.nowMs, timeZone: utc)?.hasPrefix("已于 ") == true)
    }

    await ShownLanguageTestGate.withLanguage("en") {
      #expect(active.expiryNote(now: Self.nowMs, timeZone: utc)?.hasPrefix("Expires ") == true)
      #expect(expired.expiryNote(now: Self.nowMs, timeZone: utc)?.hasPrefix("Expired ") == true)
    }
  }

  @Test func usageViewsDisplayProviderBalanceExpiryNotes() throws {
    let limitsSource = try Self.iosSource("YuyuCode/Usage/UsageLimits.swift")
    let accountSource = try Self.iosSource("YuyuCode/Usage/UsageAccountPage.swift")
    #expect(limitsSource.contains(".expiryNote(now: now)"))
    #expect(accountSource.contains(".expiryNote(now: now)"))
  }
}
