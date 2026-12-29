import Darwin
import Foundation

/// A confirmation applies to one registration and one uninterrupted sign-in.
public struct CompanyRemoval: Sendable {
  public let server: ServerInstance
  let session: CompanySession
  let revision: Int
  private let owner: PairingAccount?

  public init?(_ server: ServerInstance, account: AccountStore, owner: PairingAccount?) {
    guard let session = account.session, session.scope == server.storageScope else { return nil }
    self.server = server
    self.session = session
    self.revision = session.signInRevision
    self.owner = owner
  }

  public func matches(_ saved: ServerInstance?, owner: PairingAccount?) -> Bool {
    saved?.storageScope == server.storageScope && saved?.addedAt == server.addedAt
      && self.owner === owner && owner?.isCurrent != false && session.signInRevision == revision
  }
}

/// Local data owned by a company server. It can take several launches to clear every store.
struct InstanceRemoval: Sendable {
  let base: URL
  let group: URL
  let pictures: URL
  let artifacts: URL
  let credentials: any TeamSecretStore
  let vault: TeamVault
  let marks: TeamMarks
  let forgetDefault: @Sendable (String) -> Void

  static var device: InstanceRemoval {
    InstanceRemoval(
      base: .applicationSupportDirectory, group: AppGroup.container ?? .applicationSupportDirectory,
      pictures: PictureCache.defaultDiskRoot, artifacts: ArtifactCache.defaultDiskRoot,
      credentials: KeychainStore(service: "sh.kettu.ios"), vault: TeamVault(), marks: .standard,
      forgetDefault: { UserDefaults.standard.removeObject(forKey: $0) })
  }

  func clear(_ scope: InstanceStorageScope, hosts: Set<String>, keeping: [InstanceStorageScope]) throws {
    guard !scope.isOfficial, let root = scope.instanceRootFolder(base: base) else {
      throw InstanceStoreError.cannotRemoveOfficial
    }
    // Every operation is safe to repeat. One unavailable store must not hold up the others.
    var failure: (any Error)?
    func attempt(_ body: () throws -> Void) {
      do { try body() } catch { failure = error }
    }

    attempt {
      // Use the namespace rather than the relay index, which may itself be incomplete.
      for item in try credentials.accounts()
      where item == scope.keychainAccount || item == scope.keychainAccount + "-probe"
        || item.hasPrefix(scope.ownRelayKeychainNamespace)
      {
        attempt { try credentials.delete(account: item) }
      }
    }
    attempt {
      try TeamSync.forget(
        server: scope.instanceKey, vault: vault, files: TeamFiles(root: base.appending(path: "teams")), marks: marks)
    }
    for key in [
      scope.deviceIdDefaultsKey, scope.hostFilterDefaultsKey, scope.hostOrderDefaultsKey, scope.openTeamDefaultsKey,
    ] {
      forgetDefault(key)
    }

    // Only app-owned data. A checkout the user kept is not a cache.
    attempt { try remove(scope.deviceCacheFolder(base: base)) }
    attempt { try remove(scope.draftsFolder(base: base)) }
    attempt { try remove(scope.relayRegionsFile(base: group)) }
    if group != base { attempt { try remove(scope.relayRegionsFile(base: base)) } }
    attempt {
      // Keep the old list until the last shared cache is handled, even across a restart.
      let file = scope.knownHostsFile(base: base)
      let removed = try hosts.union(hostIds(file, removing: true))
      if !removed.isEmpty {
        let remaining = try keeping.flatMap { try hostIds($0.knownHostsFile(base: base)) }
        for id in InstanceStorageScope.hostIdsToPurge(removed: removed, remaining: remaining) {
          try remove(PictureCache.diskFolder(for: id, under: pictures))
          try remove(ArtifactCache.diskFolder(for: id, under: artifacts))
        }
      }
      try remove(file)
      try removePairingBackups(in: root)
    }
    if let failure { throw failure }
  }

  private func hostIds(_ file: URL, removing: Bool = false) throws -> [String] {
    let data: Data
    do { data = try Data(contentsOf: file) } catch let error where TeamFiles.isMissing(error) { return [] }
    // A removed server can no longer repair damaged records. Only purge caches we can identify.
    // An unknown pairing on a server we keep could share any of them, so wait for it to be repaired.
    guard let list = PairingFile(data, previous: []) else {
      if removing { return [] }
      throw InstanceStoreError.removalPending
    }
    return try list.entries.compactMap {
      guard let key = $0.publicKey, key.count == 32 else {
        if removing { return nil }
        throw InstanceStoreError.removalPending
      }
      return KnownHost.deviceId(key)
    }
  }

  private func removePairingBackups(in root: URL) throws {
    let names: [String]
    do { names = try FileManager.default.contentsOfDirectory(atPath: root.path) } catch
      where TeamFiles.isMissing(error)
    {
      return
    }
    let backups = names.filter { $0.wholeMatch(of: /known-hosts\.damaged-[0-9]+\.json/) != nil }
    for name in backups { try remove(root.appending(path: name)) }
    // Never recurse into the root, even if something appeared here since the listing.
    _ = rmdir(root.path(percentEncoded: false))
  }

  private func remove(_ url: URL) throws {
    do { try FileManager.default.removeItem(at: url) } catch let error where TeamFiles.isMissing(error) {}
  }
}
