import Foundation
import Testing

@testable import YuyuKit

@Suite(.serialized) struct PlanLimitWindowNameTests {
  private func makeLimit(_ window: String, _ label: String) -> PlanLimit {
    PlanLimit(
      window: window, label: label, usedPercent: 40, resetsAt: nil, state: .ok, observedAt: 1)
  }

  @Test func localizesDurationBasedWindowsInEnglishAndChinese() async {
    let cases: [(window: String, label: String, en: String, zh: String)] = [
      ("24_hour", "24-hour", "24-hour", "24 小时"),
      ("3_hour", "3-hour", "3-hour", "3 小时"),
      ("1_hour", "1-hour", "1-hour", "1 小时"),
      ("30_minute", "30-minute", "30-minute", "30 分钟"),
      ("1_minute", "1-minute", "1-minute", "1 分钟"),
      ("3_day", "3-day", "3-day", "3 天"),
      ("daily", "Daily", "Daily", "每日"),
      ("1_day", "Daily", "Daily", "每日"),
      ("openrouter:24_hour", "OpenRouter · 24-hour", "OpenRouter · 24-hour", "OpenRouter · 24 小时"),
      ("openrouter:daily", "OpenRouter · Daily", "OpenRouter · Daily", "OpenRouter · 每日"),
      ("openrouter:24_hour", "24-hour", "24-hour", "24 小时"),
      ("credits", "Credits", "Credits", "Credits"),
      ("openrouter:credits", "OpenRouter · Credits", "OpenRouter · Credits", "OpenRouter · Credits"),
      ("0_hour", "Custom", "Custom", "Custom"),
    ]

    await ShownLanguageTestGate.withLanguage("en") {
      for item in cases {
        let limit = makeLimit(item.window, item.label)
        #expect(limit.localizedWindowName == item.en, "en windowName for \(item.window)")
        #expect(limit.localizedTitle.name == item.en, "en title for \(item.window)")
        #expect(limit.localizedTitle.model == nil, "en title.model for \(item.window)")
      }
    }

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      for item in cases {
        let limit = makeLimit(item.window, item.label)
        #expect(limit.localizedWindowName == item.zh, "zh windowName for \(item.window)")
        #expect(limit.localizedTitle.name == item.zh, "zh title for \(item.window)")
        #expect(limit.localizedTitle.model == nil, "zh title.model for \(item.window)")
      }
    }
  }

  @Test func preservesExistingNamedAndScopedWindows() async {
    let fiveHour = makeLimit("five_hour", "5-hour")
    let sevenDay = makeLimit("seven_day", "Weekly")
    let opus = makeLimit("seven_day_opus", "Weekly · Opus")
    let sonnet = makeLimit("seven_day_sonnet", "Weekly · Sonnet")
    let monthly = makeLimit("monthly", "Monthly")
    let annual = makeLimit("annual", "Annual")
    let gemini = makeLimit("five_hour_gemini_models", "5-hour · Gemini Models")
    let fable = makeLimit("seven_day_fable", "Weekly · Fable")

    await ShownLanguageTestGate.withLanguage("en") {
      #expect(fiveHour.localizedWindowName == "5 hours")
      #expect(fiveHour.localizedTitle.name == "5-hour")
      #expect(fiveHour.localizedTitle.model == nil)

      #expect(sevenDay.localizedWindowName == "Weekly")
      #expect(sevenDay.localizedTitle.name == "7-day")
      #expect(sevenDay.localizedTitle.model == nil)

      #expect(opus.localizedWindowName == "Weekly · Opus")
      #expect(opus.localizedTitle.name == "7-day")
      #expect(opus.localizedTitle.model == "Opus")

      #expect(sonnet.localizedWindowName == "Weekly · Sonnet")
      #expect(sonnet.localizedTitle.name == "7-day")
      #expect(sonnet.localizedTitle.model == "Sonnet")

      #expect(monthly.localizedWindowName == "Monthly")
      #expect(monthly.localizedTitle.name == "Monthly")

      #expect(annual.localizedWindowName == "Annual")
      #expect(annual.localizedTitle.name == "Annual")

      #expect(gemini.localizedWindowName == "5-hour · Gemini")
      #expect(gemini.localizedTitle.name == "5-hour")
      #expect(gemini.localizedTitle.model == "Gemini")

      #expect(fable.localizedWindowName == "Weekly · Fable")
      #expect(fable.localizedTitle.name == "7-day")
      #expect(fable.localizedTitle.model == "Fable")
    }

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(fiveHour.localizedWindowName == "5 小时")
      #expect(fiveHour.localizedTitle.name == "5 小时")

      #expect(sevenDay.localizedWindowName == "每周")
      #expect(sevenDay.localizedTitle.name == "7 天")

      #expect(opus.localizedWindowName == "每周 · Opus")
      #expect(opus.localizedTitle.name == "7 天")
      #expect(opus.localizedTitle.model == "Opus")

      #expect(sonnet.localizedWindowName == "每周 · Sonnet")
      #expect(monthly.localizedWindowName == "每月")
      #expect(monthly.localizedTitle.name == "每月")
      #expect(annual.localizedWindowName == "每年")
      #expect(annual.localizedTitle.name == "每年")

      #expect(gemini.localizedWindowName == "5 小时 · Gemini")
      #expect(gemini.localizedTitle.name == "5 小时")
      #expect(gemini.localizedTitle.model == "Gemini")

      #expect(fable.localizedWindowName == "每周 · Fable")
      #expect(fable.localizedTitle.name == "7 天")
      #expect(fable.localizedTitle.model == "Fable")
    }
  }

  @Test func staticHelperReturnsNilForUnrecognizedWindowIds() async {
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(PlanLimit.localizedLengthWindowName(window: "24_hour", label: "24-hour") == "24 小时")
      #expect(PlanLimit.localizedLengthWindowName(window: "daily", label: "Daily") == "每日")
      #expect(PlanLimit.localizedLengthWindowName(window: "1_day", label: "Daily") == "每日")
      #expect(PlanLimit.localizedLengthWindowName(window: "openrouter:3_day", label: "OpenRouter · 3-day") == "OpenRouter · 3 天")
      #expect(PlanLimit.localizedLengthWindowName(window: "credits", label: "Credits") == nil)
      #expect(PlanLimit.localizedLengthWindowName(window: "seven_day_opus", label: "Weekly · Opus") == "每周 · Opus")
      #expect(PlanLimit.localizedLengthWindowName(window: "five_hour_gemini_models", label: "5-hour · Gemini Models") == "5 小时 · Gemini")
      #expect(PlanLimit.localizedLengthWindowName(window: "openrouter:credits", label: "OpenRouter · Credits") == nil)
    }
  }
}
