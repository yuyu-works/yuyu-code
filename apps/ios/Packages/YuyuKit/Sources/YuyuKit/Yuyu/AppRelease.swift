import Foundation

/// One release's notes bundled with the app, in English and Simplified Chinese.
public struct AppRelease: Identifiable, Equatable, Hashable, Sendable {
  public let version: String
  public let build: String
  public let date: Date
  public let en: [String]
  public let zh: [String]

  public init(version: String, build: String, date: Date, en: [String], zh: [String]) {
    self.version = version
    self.build = build
    self.date = date
    self.en = en
    self.zh = zh
  }

  /// Unique across builds that share the same marketing version.
  public var id: String { versionAndBuild }

  /// "1.0.1 (2552)": the version and its build, matching `AboutView.versionAndBuild`.
  public var versionAndBuild: String { build.isEmpty ? version : "\(version) (\(build))" }

  /// The notes in the language the interface currently shows, following in-app language switches.
  public var notes: [String] { YuyuBrand.showsChinese ? zh : en }

  /// The bundled releases, newest first, or empty if the resource cannot be read.
  public static let all: [AppRelease] = load()

  /// Loads releases from `ReleaseNotes.json` in `bundle`, parsing each `YYYY-MM-DD` date in the
  /// local calendar so it never shifts by a day across time zones. Returns empty on any failure.
  public static func load(from bundle: Bundle = .module, timeZone: TimeZone = .current) -> [AppRelease] {
    guard let url = bundle.url(forResource: "ReleaseNotes", withExtension: "json"),
      let data = try? Data(contentsOf: url)
    else { return [] }
    return load(from: data, timeZone: timeZone)
  }

  /// Decodes releases from JSON data, returning empty when the JSON is malformed or has no valid
  /// entries.
  public static func load(from data: Data, timeZone: TimeZone = .current) -> [AppRelease] {
    guard let raw = try? JSONDecoder().decode([RawRelease].self, from: data) else { return [] }
    return raw.compactMap { entry in
      guard !entry.version.isEmpty,
        !entry.build.isEmpty,
        !entry.en.isEmpty,
        !entry.zh.isEmpty,
        let date = parseDate(entry.date, timeZone: timeZone)
      else { return nil }
      return AppRelease(version: entry.version, build: entry.build, date: date, en: entry.en, zh: entry.zh)
    }
  }

  private struct RawRelease: Decodable {
    let version: String
    let build: String
    let date: String
    let en: [String]
    let zh: [String]
  }

  /// Parses `YYYY-MM-DD` at noon in `timeZone` on the Gregorian calendar so DST transitions at
  /// midnight and time-zone offsets never move the calendar day.
  private static func parseDate(_ value: String, timeZone: TimeZone) -> Date? {
    let parts = value.split(separator: "-", omittingEmptySubsequences: false)
    guard parts.count == 3,
      parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
      parts.allSatisfy({ $0.allSatisfy { $0.isASCII && $0.isNumber } }),
      let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2])
    else { return nil }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let components = DateComponents(year: year, month: month, day: day, hour: 12)
    guard let date = calendar.date(from: components) else { return nil }
    let roundTrip = calendar.dateComponents([.year, .month, .day], from: date)
    guard roundTrip.year == year, roundTrip.month == month, roundTrip.day == day else { return nil }
    return date
  }
}
