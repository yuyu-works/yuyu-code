import Foundation

extension AppGroupFile where Value == Bool {
  static func shareLock(in folder: URL) -> Self {
    Self(url: folder.appending(path: "share-lock.json"), protection: .completeFileProtectionUnlessOpen)
  }
}

/// A single presentation of the share sheet. Only an explicit off setting skips authentication.
public struct ShareSheetAccess: Sendable {
  private let setting: AppGroupFile<Bool>?
  private let authenticated: Bool

  public static func publish(enabled: Bool, in container: URL) throws {
    let file = AppGroupFile.shareLock(in: container)
    guard file.read() != enabled else { return }
    do {
      try file.write(enabled)
    } catch {
      // A missing setting requires authentication too.
      if enabled { try? FileManager.default.removeItem(at: file.url) }
      throw error
    }
  }

  @MainActor public static func authorize(
    in container: URL? = AppGroup.container,
    authenticate: @MainActor () async -> Bool
  ) async -> Self? {
    let setting = container.map { AppGroupFile.shareLock(in: $0) }
    if setting?.read() == false { return Self(setting: setting, authenticated: false) }
    guard await authenticate() else { return nil }
    return Self(setting: setting, authenticated: true)
  }

  /// The user can turn App Lock on while the sheet is open.
  public var isValid: Bool { authenticated || setting?.read() == false }
}
