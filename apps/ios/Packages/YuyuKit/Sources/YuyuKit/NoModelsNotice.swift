import Foundation

/// What the model picker shows in the model area when an agent lists no selectable models.
public enum ModelPickerNoModelsNotice: Equatable, Sendable {
  case none
  case agentManaged
  case updateHost

  /// Minimum desktop host version that lists selectable models for OpenClaw.
  public static let openClawModelsMinHostVersion = "0.2.19"

  /// Resolves whether to show a no-models explanation and which copy to use.
  /// Never shows while loading, offline, signed out, when official sources are turned off,
  /// when the list or session failed to load, or when selectable models exist. Only shows
  /// the update prompt for OpenClaw harnesses on a host explicitly known to be older than
  /// 0.2.19 (unknown and `0.0.0` dev builds use the ordinary message).
  public static func resolve(
    hasModels: Bool,
    loading: Bool = false,
    online: Bool = true,
    signedOut: Bool = false,
    officialDisabled: Bool = false,
    loadFailed: Bool = false,
    agentId: String,
    harnessId: String? = nil,
    hostVersion: String?
  ) -> ModelPickerNoModelsNotice {
    guard !hasModels, !loading, online, !signedOut, !officialDisabled, !loadFailed else { return .none }
    let rawHarness = harnessId?.trimmingCharacters(in: .whitespacesAndNewlines)
    let resolvedHarness = AgentProviderRouting.harnessId(
      of: rawHarness?.isEmpty == false ? rawHarness! : agentId
    ).lowercased()
    if resolvedHarness == "openclaw", isKnownOlderThan(hostVersion, openClawModelsMinHostVersion) {
      return .updateHost
    }
    return .agentManaged
  }

  /// True only when `version` is a known non-zero semver strictly older than `floor`.
  /// Unknown, empty, malformed, and `0.0.0` dev versions return false.
  public static func isKnownOlderThan(_ version: String?, _ floor: String) -> Bool {
    FleetUpdateCoordinator.compareVersions(version, "0.0.0") > 0
      && FleetUpdateCoordinator.compareVersions(version, floor) < 0
  }
}
