import Foundation
import Testing

@testable import YuyuKit

@Suite(.serialized) struct AppReleaseTests {
  @Test func loadsBundledReleaseNotesNewestFirst() throws {
    let releases = AppRelease.all
    #expect(!releases.isEmpty)

    let first = try #require(releases.first)
    #expect(first.versionAndBuild == "\(first.version) (\(first.build))")
    #expect(!first.en.isEmpty)
    #expect(first.en.count == first.zh.count)
    #expect(Set(releases.map(\.id)).count == releases.count)

    for (newer, older) in zip(releases, releases.dropFirst()) {
      let newerBuild = try #require(Int(newer.build))
      let olderBuild = try #require(Int(older.build))
      #expect(newerBuild > olderBuild)
      #expect(newer.date >= older.date)
      #expect(!older.en.isEmpty)
      #expect(older.en.count == older.zh.count)
    }
  }

  @Test func notesFollowShownLanguage() async throws {
    let first = try #require(AppRelease.all.first)
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(first.notes == first.zh)
      #expect(first.notes != first.en)
    }
    await ShownLanguageTestGate.withLanguage("en") {
      #expect(first.notes == first.en)
      #expect(first.notes != first.zh)
    }
  }

  @Test func parsesDatesInLocalCalendarWithoutTimeZoneShift() throws {
    let json = Data(
      """
      [
        {
          "version": "1.0.1",
          "build": "2552",
          "date": "2026-12-30",
          "en": ["Added release notes"],
          "zh": ["补齐更新说明"]
        }
      ]
      """.utf8)
    for offset in [-8 * 3600, 0, 9 * 3600] {
      let tz = try #require(TimeZone(secondsFromGMT: offset))
      let release = try #require(AppRelease.load(from: json, timeZone: tz).first)
      var calendar = Calendar(identifier: .gregorian)
      calendar.timeZone = tz
      let day = calendar.dateComponents([.year, .month, .day], from: release.date)
      #expect(day.year == 2026)
      #expect(day.month == 12)
      #expect(day.day == 30)
    }
  }

  @Test func returnsEmptyForMalformedData() {
    let badPayloads = [
      "",
      "{not json",
      "{}",
      #"[{"version":"1.0.1"}]"#,
      #"[{"version":"1.0.1","build":"2552","date":"2026-02-30","en":["a"],"zh":["b"]}]"#,
      #"[{"version":"1.0.1","build":"2552","date":"not-a-date","en":["a"],"zh":["b"]}]"#,
      #"[{"version":"1.0.1","build":"2552","date":"2026-12-30","en":[],"zh":[]}]"#,
    ]
    for payload in badPayloads {
      #expect(AppRelease.load(from: Data(payload.utf8)).isEmpty)
    }
  }
}
