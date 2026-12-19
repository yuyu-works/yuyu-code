import Foundation
import Testing

@testable import YuyuKit

@Suite struct ReadsSessionCost {
  private let locale = Locale(identifier: "en_US")

  private func usage(_ cost: String) throws -> SessionUsage {
    try JSONDecoder().decode(SessionUsage.self, from: Data(#"{"used":1,"size":2,"cost":\#(cost)}"#.utf8))
  }

  @Test func listsEveryCurrencyWithoutAddingThem() throws {
    let cost = try usage(#"{"amount":1.25,"currency":"CNY","others":[{"currency":"USD","amount":0.5}]}"#)
    #expect(cost.billedCost(subscribed: false)?.formatted(locale: locale) == "\u{2248} CN¥1.25 + $0.50")
  }

  @Test func aSubscriptionSeesOnlyAProvidersOwnPrices() throws {
    let custom = try usage(#"{"amount":1.25,"currency":"CNY","custom":true}"#)
    #expect(custom.billedCost(subscribed: true)?.formatted(locale: locale) == "\u{2248} CN¥1.25")
    let reported = try usage(#"{"amount":1.25,"currency":"USD"}"#)
    #expect(reported.billedCost(subscribed: true) == nil)
    #expect(reported.billedCost(subscribed: false)?.formatted(locale: locale) == "\u{2248} $1.25")
  }
}
