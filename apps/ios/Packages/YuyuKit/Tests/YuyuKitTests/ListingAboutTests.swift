import Foundation
import Testing

@testable import YuyuKit

private let english = "Push notifications to your phone through ntfy."

private func listing(description: String = "Notify", about: String? = english, locales: String = "null") throws
  -> MarketListing
{
  let about = try String(decoding: JSONEncoder().encode(about), as: UTF8.self)
  let json = """
    {"id":"1","handle":"demo","slug":"ntfy","name":"ntfy","kind":"agent-plugin","description":"\(description)",\
    "about":\(about),"visibility":"public","version":"1.0.0","updatedAt":"","locales":\(locales)}
    """
  return try JSONDecoder().decode(MarketListing.self, from: Data(json.utf8))
}

@Test func aTranslatedAboutIsShownInTheReadersLanguage() throws {
  let exact = try listing(
    locales: #"{"zh-CN":{"description":"通知","about":"通过 ntfy 推送。"},"zh":{"about":"通用"},"en":{"about":"English"}}"#)
  let own = MarketShownText(text: "通过 ntfy 推送。")
  #expect(exact.shownAbout(locale: "zh-CN") == own)
  #expect(exact.shownAbout(locale: "zh_cn") == own)
  #expect(exact.shownLead(locale: "zh-CN") == own)
  #expect(exact.shownAbout(locale: "zh-TW") == MarketShownText(text: "通用"))
  #expect(exact.shownAbout(locale: "en") == MarketShownText(text: "English"))

  // A blank translation is none, and English under `locales` comes before the author's own text.
  let blank = try listing(locales: #"{"zh-CN":{"about":"  "},"en":{"about":"English"}}"#)
  #expect(blank.shownAbout(locale: "zh-CN") == MarketShownText(text: "English", englishFallback: true))
}

@Test func anEnglishAboutDoesNotReplaceATranslatedDescription() throws {
  let short = try listing(locales: #"{"zh-CN":{"description":"把提醒推送到手机"}}"#)
  #expect(short.shownAbout(locale: "zh-CN") == MarketShownText(text: english, englishFallback: true))
  #expect(short.shownLead(locale: "zh-CN") == MarketShownText(text: "把提醒推送到手机"))
  #expect(short.shownLead(locale: "en") == MarketShownText(text: english))

  let raw = try listing(description: "把提醒推送到手机")
  #expect(raw.shownLead(locale: "zh-CN") == MarketShownText(text: "把提醒推送到手机"))
}

@Test func anAuthorsOwnChineseIsNotMarkedEnglish() throws {
  let chinese = "把 Kettu 的提醒推送到手机，支持 GitHub 和 Slack。"
  let own = try listing(about: chinese)
  #expect(own.shownAbout(locale: "zh-CN") == MarketShownText(text: chinese))
  #expect(own.shownLead(locale: "zh-CN") == MarketShownText(text: chinese))

  let hinted = "Connects issues to your agents. Supports Chinese (中文) labels."
  #expect(try listing(about: hinted).shownAbout(locale: "zh-CN")?.englishFallback == true)
}

@Test func anUntranslatedAboutIsMarkedEnglishOnlyOutsideEnglish() throws {
  let plain = try listing()
  #expect(plain.shownLead(locale: "zh-CN") == MarketShownText(text: english, englishFallback: true))
  #expect(plain.shownLead(locale: "en-US") == MarketShownText(text: english))

  let none = try listing(about: nil)
  #expect(none.shownAbout(locale: "zh-CN") == nil)
  #expect(none.shownLead(locale: "zh-CN") == MarketShownText(text: "Notify"))
}
