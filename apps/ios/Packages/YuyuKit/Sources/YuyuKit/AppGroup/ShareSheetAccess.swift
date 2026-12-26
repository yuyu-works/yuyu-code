import Foundation
import Synchronization

struct ShareLockSetting: Codable, Equatable {
  let enabled: Bool
  let delaySeconds: Int?
}

extension ShareLockSetting {
  init(from decoder: Decoder) throws {
    // Earlier versions published just the switch.
    if let enabled = try? decoder.singleValueContainer().decode(Bool.self) {
      self.init(enabled: enabled, delaySeconds: nil)
    } else {
      let values = try decoder.container(keyedBy: CodingKeys.self)
      try self.init(
        enabled: values.decode(Bool.self, forKey: .enabled),
        delaySeconds: values.decodeIfPresent(Int.self, forKey: .delaySeconds))
    }
  }
}

extension AppGroupFile where Value == ShareLockSetting {
  static func shareLock(in folder: URL) -> Self {
    Self(url: folder.appending(path: "share-lock.json"), protection: .completeFileProtectionUnlessOpen)
  }
}

/// The form and the file writer share one grant. Only an explicit off setting skips authentication.
public final class ShareSheetAccess: Sendable {
  private let setting: AppGroupFile<ShareLockSetting>?
  private let state: Mutex<AppLockState>

  private init(setting: AppGroupFile<ShareLockSetting>?, authenticated: Bool) {
    self.setting = setting
    state = Mutex(AppLockState(isEnabled: true, locked: !authenticated))
  }

  public static func publish(enabled: Bool, delaySeconds: Int = 0, in container: URL) throws {
    let file = AppGroupFile.shareLock(in: container)
    let value = ShareLockSetting(enabled: enabled, delaySeconds: delaySeconds)
    guard file.read() != value else { return }
    do {
      try file.write(value)
    } catch {
      // A missing setting requires authentication too.
      if enabled { try? FileManager.default.removeItem(at: file.url) }
      throw error
    }
  }

  @MainActor public static func authorize(
    in container: URL? = AppGroup.container,
    authenticate: @MainActor () async -> Bool
  ) async -> ShareSheetAccess? {
    let setting = container.map { AppGroupFile.shareLock(in: $0) }
    if setting?.read()?.enabled == false { return Self(setting: setting, authenticated: false) }
    guard await authenticate() else { return nil }
    return Self(setting: setting, authenticated: true)
  }

  public func enterBackground(now: Date = .now) { transition(to: .background, now: now) }
  public func enterForeground(now: Date = .now) { transition(to: .active, now: now) }

  private func transition(to phase: AppLockState.ScenePhase, now: Date) {
    let delay = setting?.read()?.delaySeconds ?? 0
    state.withLock { state in
      _ = state.sceneChanged(from: state.phase, to: phase, isEnabled: true, delaySeconds: delay, now: now)
    }
  }

  /// Turning off App Lock bypasses the grant but does not itself authenticate the sheet.
  public var isValid: Bool {
    setting?.read()?.enabled == false || state.withLock { $0.canProcessShares }
  }
}
