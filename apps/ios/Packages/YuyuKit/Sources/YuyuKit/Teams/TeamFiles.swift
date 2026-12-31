import CryptoKit
import Foundation

/// What this phone saves of its teams, sealed with keys from its Keychain, so that without them the files say
/// nothing. They are left out of backups.
struct TeamFiles: Sendable {
  enum Trouble: Error {
    /// It does not open.
    case damaged
    /// It opens, and says something in a way this version of the app does not read.
    case unfamiliar
    /// A cached departure cannot be interpreted, so the state must stay untouched.
    case unreadableDeparture
  }

  let root: URL

  init(root: URL = URL.applicationSupportDirectory.appending(path: "teams", directoryHint: .isDirectory)) {
    self.root = root
  }

  /// Which account was last signed in to a server, and by account the teams that are saved, in the server's order.
  struct Index: Codable, Equatable, Sendable {
    var account: String
    var teams: [String: [String]] = [:]
  }

  private func folder(_ server: String) -> URL { root.appending(path: server, directoryHint: .isDirectory) }

  private func folder(_ place: TeamPlace) -> URL {
    folder(place.server).appending(path: place.name, directoryHint: .isDirectory)
  }

  static func isMissing(_ error: any Error) -> Bool {
    let error = error as NSError
    return
      (error.domain == NSCocoaErrorDomain
      && [NSFileReadNoSuchFileError, NSFileNoSuchFileError].contains(error.code))
      || (error.domain == NSPOSIXErrorDomain && error.code == Int(ENOENT))
  }

  /// Nil when there is no such file. One that cannot be read throws.
  private func contents(_ url: URL) throws -> Data? {
    do { return try Data(contentsOf: url) } catch {
      if Self.isMissing(error) { return nil }
      throw error
    }
  }

  private func write(_ data: Data, to url: URL) throws {
    let folder = url.deletingLastPathComponent()
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: NSNumber(value: Int16(0o700))])
    var root = root
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try root.setResourceValues(values)
    try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  /// Runs `clear` on the first launch after the app was installed, before anything is kept: the Keychain outlives
  /// the app, so it may still hold keys from before. A disk that cannot be read is no first launch.
  func beginInstall(clear: () throws -> Void) throws {
    let mark = root.appending(path: "installed")
    guard try contents(mark) == nil else { return }
    try clear()
    try write(Data(), to: mark)
  }

  /// Nil when there is none. One that says nothing here is as good as none, since the server has the list as well.
  func index(_ server: String) throws -> Index? {
    try contents(folder(server).appending(path: "index.json")).flatMap {
      try? JSONDecoder().decode(Index.self, from: $0)
    }
  }

  func write(_ index: Index, server: String) throws {
    try write(JSONEncoder().encode(index), to: folder(server).appending(path: "index.json"))
  }

  /// Nil when nothing was saved under `name`. It throws `Trouble` for something that cannot be used.
  func read<Value: Decodable>(_ name: String, of place: TeamPlace, key: SymmetricKey, as _: Value.Type = Value.self)
    throws -> Value?
  {
    guard let sealed = try contents(folder(place).appending(path: name)) else { return nil }
    guard let box = try? AES.GCM.SealedBox(combined: sealed),
      let plain = try? AES.GCM.open(box, using: key, authenticating: Data("\(place.name)/\(name)".utf8))
    else { throw Trouble.damaged }
    do { return try JSONDecoder().decode(Value.self, from: plain) } catch {
      if name == "state", Self.mayContainDeparture(plain) { throw Trouble.unreadableDeparture }
      throw Trouble.unfamiliar
    }
  }

  /// An older display cache can be rebuilt only if that cannot lose a pending leave or removal.
  private static func mayContainDeparture(_ data: Data) -> Bool {
    guard let state = try? JSONDecoder().decode(JSONValue.self, from: data) else { return true }
    if state["detail"]?["ending"] != nil { return true }
    guard let scopes = state["scopes"] else { return false }
    guard case .object(let byID) = scopes else { return true }
    return byID.values.contains { $0["departure"] != nil }
  }

  func write(_ value: some Encodable, as name: String, of place: TeamPlace, key: SymmetricKey) throws {
    let sealed = try AES.GCM.seal(
      JSONEncoder().encode(value), using: key, authenticating: Data("\(place.name)/\(name)".utf8))
    // Only a nonce of another length has no combined form.
    guard let bytes = sealed.combined else { throw Trouble.damaged }
    try write(bytes, to: folder(place).appending(path: name))
  }

  /// The names of all that was saved of a team.
  func names(of place: TeamPlace) throws -> [String] {
    do { return try FileManager.default.contentsOfDirectory(atPath: folder(place).path) } catch {
      if Self.isMissing(error) { return [] }
      throw error
    }
  }

  func delete(_ name: String, of place: TeamPlace) throws { try remove(folder(place).appending(path: name)) }

  func forget(_ place: TeamPlace) throws { try remove(folder(place)) }

  func forget(server: String) throws { try remove(folder(server)) }

  private func remove(_ url: URL) throws {
    do { try FileManager.default.removeItem(at: url) } catch  where Self.isMissing(error) {}
  }
}
