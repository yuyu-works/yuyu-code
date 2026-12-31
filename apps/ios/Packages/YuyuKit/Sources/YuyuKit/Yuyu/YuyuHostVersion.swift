import Foundation

/// Desktop releases that ship the corresponding upstream capabilities.
public enum YuyuHostVersion {
  static let SINCE_KETTU_0_1_109 = "0.2.18"
  static let SINCE_KETTU_0_1_112 = "0.2.19"

  public static func supportsAntigravityThreshold(
    _ version: String?, reported: HostSettings.Harness.AutoCompactThreshold?
  ) -> Bool {
    reported != nil || supportsAgentSetting(version, since: SINCE_KETTU_0_1_109)
  }

  /// An explicit settings response takes precedence. Older hosts already sent continuesAt.
  public static func supportsQuotaPolicy(_ version: String?, reported: Bool?) -> Bool {
    reported ?? supportsAgentSetting(version, since: SINCE_KETTU_0_1_112)
  }

  /// Agent settings also work on development builds and versioned previews.
  static func supportsAgentSetting(_ version: String?, since: String) -> Bool {
    guard var raw = version?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return false }
    if raw.hasPrefix("v") || raw.hasPrefix("V") { raw.removeFirst() }
    let core = raw.split(separator: "-", maxSplits: 1).first.map(String.init) ?? raw
    if core == "0.0.0" { return true }
    guard core.split(separator: ".").compactMap({ Int($0) }).count >= 3 else { return false }
    return FleetUpdateCoordinator.compareVersions(core, since) >= 0
  }

  /// Unknown, development and prerelease builds cannot establish support.
  static func knownSince(_ version: String?, _ since: String) -> Bool {
    guard let version, version != "0.0.0" else { return false }
    let parts = version.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3,
      parts.allSatisfy({ part in
        guard let number = UInt(part), number <= Int.max else { return false }
        return String(number) == part
      })
    else { return false }
    return FleetUpdateCoordinator.compareVersions(version, since) >= 0
  }
}
