/// Desktop releases that ship the corresponding upstream capabilities.
enum YuyuHostVersion {
  static let SINCE_KETTU_0_1_109 = "0.2.18"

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
