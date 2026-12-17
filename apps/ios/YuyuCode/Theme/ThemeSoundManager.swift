import AVFoundation
import CryptoKit
import Foundation
import YuyuKit

/// Applies active theme notification sounds: plays supported cached audio files in the foreground
/// and stages notification-compatible sound files into the App Group `Library/Sounds/` directory
/// for `YuyuNotifications`, falling back cleanly to the default sound whenever omitted or unsupported.
@MainActor
final class ThemeSoundManager {
  static let shared = ThemeSoundManager()

  private var activeSounds: [YuyuNotificationSoundScenario: URL] = [:]
  private var player: AVAudioPlayer?

  private init() {}

  func apply(
    themeId: String,
    sounds: [YuyuNotificationSoundScenario: String],
    assetURLs: [String: URL]
  ) {
    var resolved: [YuyuNotificationSoundScenario: URL] = [:]
    for (scenario, relativePath) in sounds {
      if let url = assetURLs[relativePath], YuyuThemePath.isPlayableAudioOnIOS(relativePath) {
        resolved[scenario] = url
      }
    }
    activeSounds = resolved
    stageNotificationSounds(themeId: themeId, resolved: resolved)
  }

  func clear() {
    activeSounds = [:]
    player?.stop()
    player = nil
    stageNotificationSounds(themeId: YuyuThemeConstants.builtinId, resolved: [:])
  }

  /// Plays the active theme's sound for `notice` while the app is in the foreground.
  /// Returns true when playback started cleanly; false instructs the caller to use default sound.
  @discardableResult
  func playForegroundSound(
    for notice: PushNotice,
    sessionOrigin: SessionOrigin? = nil,
    hasParentSession: Bool = false
  ) -> Bool {
    guard
      let scenario = Self.scenario(
        for: notice,
        sessionOrigin: sessionOrigin,
        hasParentSession: hasParentSession)
    else { return false }
    return playForegroundSound(for: scenario)
  }

  /// Plays the active theme's sound for `kind` while the app is in the foreground.
  /// Returns true when playback started cleanly; false instructs the caller to use default sound.
  @discardableResult
  func playForegroundSound(
    for kind: PushNotice.Kind,
    explicit: YuyuNotificationSoundScenario? = nil,
    sessionOrigin: SessionOrigin? = nil,
    hasParentSession: Bool = false
  ) -> Bool {
    guard
      let scenario = Self.scenario(
        for: kind,
        explicit: explicit,
        sessionOrigin: sessionOrigin,
        hasParentSession: hasParentSession)
    else { return false }
    return playForegroundSound(for: scenario)
  }

  @discardableResult
  func playForegroundSound(for scenario: YuyuNotificationSoundScenario) -> Bool {
    guard let url = activeSounds[scenario], FileManager.default.fileExists(atPath: url.path) else {
      return false
    }
    do {
      let audioPlayer = try AVAudioPlayer(contentsOf: url)
      // Respect iOS notification cue length cap and avoid looping.
      guard audioPlayer.duration > 0, audioPlayer.duration <= 30 else { return false }
      audioPlayer.prepareToPlay()
      guard audioPlayer.play() else { return false }
      player = audioPlayer
      return true
    } catch {
      return false
    }
  }

  static func scenario(
    for kind: PushNotice.Kind,
    explicit: YuyuNotificationSoundScenario? = nil,
    sessionOrigin: SessionOrigin? = nil,
    hasParentSession: Bool = false
  ) -> YuyuNotificationSoundScenario? {
    YuyuNotificationSoundScenario.scenario(
      for: kind,
      explicit: explicit,
      sessionOrigin: sessionOrigin,
      hasParentSession: hasParentSession)
  }

  static func scenario(
    for notice: PushNotice,
    sessionOrigin: SessionOrigin? = nil,
    hasParentSession: Bool = false
  ) -> YuyuNotificationSoundScenario? {
    YuyuNotificationSoundScenario.scenario(
      for: notice,
      sessionOrigin: sessionOrigin,
      hasParentSession: hasParentSession)
  }

  /// Stages `.wav` / `.aiff` / `.caf` theme audio cues into `AppGroup.container/Library/Sounds/`
  /// so `UNNotificationSound(named:)` in `YuyuNotifications` can play them on push delivery.
  private func stageNotificationSounds(
    themeId: String,
    resolved: [YuyuNotificationSoundScenario: URL]
  ) {
    guard let container = AppGroup.container else { return }
    let soundsDir = container.appendingPathComponent("Library/Sounds", isDirectory: true)
    let file = AppGroupFile.themeNotificationSounds(in: container)

    // Remove previously staged theme sounds (`kettu-theme-*`) before staging the active set.
    if let existing = try? FileManager.default.contentsOfDirectory(at: soundsDir, includingPropertiesForKeys: nil) {
      for item in existing where item.lastPathComponent.hasPrefix("kettu-theme-") {
        try? FileManager.default.removeItem(at: item)
      }
    }

    guard themeId != YuyuThemeConstants.builtinId, !resolved.isEmpty else {
      try? file.write(ThemeNotificationSoundsSnapshot())
      return
    }

    try? FileManager.default.createDirectory(at: soundsDir, withIntermediateDirectories: true)
    var stagedMap: [String: String] = [:]
    for (scenario, sourceURL) in resolved {
      guard YuyuThemePath.isNotificationSoundCompatible(sourceURL.path),
        let data = try? Data(contentsOf: sourceURL),
        data.count <= YuyuThemeConstants.maxAudioBytes
      else { continue }
      let digest = SHA256.hash(data: data).prefix(6).map { String(format: "%02x", $0) }.joined()
      let ext = sourceURL.pathExtension.lowercased()
      let stagedName = "kettu-theme-\(scenario.rawValue)-\(digest).\(ext)"
      let targetURL = soundsDir.appendingPathComponent(stagedName)
      do {
        try data.write(to: targetURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        stagedMap[scenario.rawValue] = stagedName
      } catch {
        continue
      }
    }
    try? file.write(ThemeNotificationSoundsSnapshot(themeId: themeId, files: stagedMap))
  }
}
