import Foundation

/// How smoothly what works moves in the closed Dynamic Island: the Bot's face and the running dots.
/// The user picks it in the app, and the widgets read it each time they draw. More pictures a second
/// look smoother and use more battery.
public enum IslandMotion: String, Codable, CaseIterable, Hashable, Sendable {
  case still, gentle, balanced, smooth, smoothest

  /// Animation timers keep a mirrored Live Activity redrawing in the Mac menu bar.
  /// Start them only when the user chooses motion in Settings › Notifications.
  public static let standard = IslandMotion.still

  /// The seconds one round of pictures takes, which the font that turns the pages sets.
  public static let round = 2

  public var picturesPerSecond: Int {
    switch self {
    case .still: 0
    case .gentle: 2
    case .balanced: 4
    case .smooth: 8
    case .smoothest: 12
    }
  }

  /// The pictures of one round; none when it holds still.
  public var pages: Int { picturesPerSecond * Self.round }
}

extension AppGroupFile {
  public static func islandMotion(in folder: URL) -> Self where Value == IslandMotion {
    Self(
      url: folder.appending(path: "island-motion.json"), protection: .completeFileProtectionUntilFirstUserAuthentication
    )
  }
}
