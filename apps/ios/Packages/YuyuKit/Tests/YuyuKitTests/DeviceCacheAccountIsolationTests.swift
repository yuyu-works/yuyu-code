import CryptoKit
import Foundation
import Testing

@testable import YuyuKit

@Suite("DeviceCacheAccountIsolation")
struct DeviceCacheAccountIsolationTests {
  private let folder = FileManager.default.temporaryDirectory.appending(
    path: "device-cache-account-iso-\(UUID().uuidString)", directoryHint: .isDirectory)

  private func makeLists(prefix: String, count: Int = 3, savedAt: Date = Date(timeIntervalSince1970: 1_700_000_000))
    throws -> CachedLists
  {
    let projects: [Project] = try (0..<2).map { index in
      let json: JSONValue = [
        "path": .string("/tmp/\(prefix)-proj-\(index)"),
        "name": .string("\(prefix)-proj-\(index)"),
        "missing": false,
        "lastOpenedAt": .double(1_700_000_000_000 - Double(index) * 1000),
        "pinnedAt": nil,
        "archivedAt": nil,
        "order": .int(index),
      ]
      return try json.decode()
    }
    let sessions: [SessionSummary] = try (0..<count).map { index in
      try listedSession(
        "\(prefix)-s-\(index)",
        updatedAt: Double(10_000 - index),
        status: index == 0 ? "awaiting_permission" : "ready",
        attention: index == 0 ? "permission" : "none"
      )
    }
    return CachedLists(
      savedAt: savedAt,
      sessions: sessions,
      projects: projects,
      agents: [],
      agentOptions: [],
      known: [.sessions, .projects, .agents, .agentOptions, .tasks, .bots]
    )
  }

  @Test func isolatesCachedListsAcrossAccountsAndSignOut() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let cache = DeviceCache(folder: folder)
    let listsA = try makeLists(prefix: "acct-a", count: 4)
    let listsB = try makeLists(prefix: "acct-b", count: 2)
    let listsLocal = try makeLists(prefix: "local", count: 1)

    cache.save(listsA, for: "mac-1", accountId: "account-A")
    cache.save(listsB, for: "mac-1", accountId: "account-B")
    cache.flushNow()

    let reloaded = DeviceCache(folder: folder)
    // Switching from account A to account B reads only B's lists.
    let readA = await reloaded.loadListsAsync("mac-1", accountId: "account-A")
    let readB = await reloaded.loadListsAsync("mac-1", accountId: "account-B")
    #expect(readA?.sessions.map(\.id) == listsA.sessions.map(\.id))
    #expect(readB?.sessions.map(\.id) == listsB.sessions.map(\.id))

    // Signing out (`accountId: nil`) must never surface account A's or B's lists.
    #expect(await reloaded.loadListsAsync("mac-1", accountId: nil) == nil)
    #expect(reloaded.lists("mac-1", accountId: nil) == nil)

    // Saving local lists does not disturb signed-in scopes.
    reloaded.save(listsLocal, for: "mac-1", accountId: nil)
    reloaded.flushNow()
    #expect(await reloaded.loadListsAsync("mac-1", accountId: nil)?.sessions.map(\.id) == ["local-s-0"])
    #expect(await reloaded.loadListsAsync("mac-1", accountId: "account-A")?.sessions.map(\.id) == listsA.sessions.map(\.id))
  }

  @Test func removeListsPurgesOnlyTargetAccountAcrossHosts() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let cache = DeviceCache(folder: folder)
    let listsA1 = try makeLists(prefix: "a1")
    let listsA2 = try makeLists(prefix: "a2")
    let listsB1 = try makeLists(prefix: "b1")

    cache.save(listsA1, for: "mac-1", accountId: "account-A")
    cache.save(listsA2, for: "mac-2", accountId: "account-A")
    cache.save(listsB1, for: "mac-1", accountId: "account-B")
    cache.flushNow()

    // Also queue a pending unsaved list for account A to verify pending writes are cancelled too.
    cache.save(try makeLists(prefix: "a1-pending"), for: "mac-1", accountId: "account-A")
    cache.removeLists(accountId: "account-A")
    cache.flushNow()
    cache.waitForQueue()

    let reloaded = DeviceCache(folder: folder)
    #expect(await reloaded.loadListsAsync("mac-1", accountId: "account-A") == nil)
    #expect(await reloaded.loadListsAsync("mac-2", accountId: "account-A") == nil)
    #expect(await reloaded.loadListsAsync("mac-1", accountId: "account-B")?.sessions.map(\.id) == listsB1.sessions.map(\.id))
  }

  @Test func removingComputerPurgesListsForEveryAccount() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let cache = DeviceCache(folder: folder)
    cache.save(try makeLists(prefix: "a"), for: "mac-1", accountId: "account-A")
    cache.save(try makeLists(prefix: "b"), for: "mac-1", accountId: "account-B")
    cache.save(try makeLists(prefix: "local"), for: "mac-1", accountId: nil)
    cache.flushNow()

    cache.remove("mac-1")

    let reloaded = DeviceCache(folder: folder)
    #expect(await reloaded.loadListsAsync("mac-1", accountId: "account-A") == nil)
    #expect(await reloaded.loadListsAsync("mac-1", accountId: "account-B") == nil)
    #expect(await reloaded.loadListsAsync("mac-1", accountId: nil) == nil)
  }

  @Test func neverReadsLegacyUnscopedListsFile() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let hostHash = SHA256.hash(data: Data("mac-1".utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    let legacyDir = folder.appending(path: hostHash, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: legacyDir, withIntermediateDirectories: true)
    let legacyFile = legacyDir.appending(path: "lists.json")
    struct Envelope: Encodable {
      var version = 1
      var content: CachedLists
    }
    let legacyLists = try makeLists(prefix: "legacy-acct-a")
    try JSONEncoder().encode(Envelope(content: legacyLists)).write(to: legacyFile)

    let cache = DeviceCache(folder: folder)
    // Legacy unscoped files have unknown account ownership and must never be drawn for any scope.
    #expect(await cache.loadListsAsync("mac-1", accountId: "account-B") == nil)
    #expect(await cache.loadListsAsync("mac-1", accountId: nil) == nil)

    // Writing a scoped list cleans up the legacy unscoped file.
    cache.save(try makeLists(prefix: "acct-b"), for: "mac-1", accountId: "account-B")
    cache.flushNow()
    #expect(!FileManager.default.fileExists(atPath: legacyFile.path))
  }

  @Test func removeLegacyUnscopedListsDeletesLegacyFilesAcrossHostsWithoutTouchingScopedLists() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let cache = DeviceCache(folder: folder)
    cache.save(try makeLists(prefix: "scoped-a"), for: "mac-1", accountId: "account-A")
    cache.save(try makeLists(prefix: "scoped-b"), for: "mac-2", accountId: nil)
    cache.flushNow()

    struct Envelope: Encodable {
      var version = 1
      var content: CachedLists
    }
    var legacyFiles: [URL] = []
    for hostId in ["mac-1", "mac-2", "offline-mac-3"] {
      let hostHash = SHA256.hash(data: Data(hostId.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
      let hostDir = folder.appending(path: hostHash, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: hostDir, withIntermediateDirectories: true)
      let legacyFile = hostDir.appending(path: "lists.json")
      try JSONEncoder().encode(Envelope(content: try makeLists(prefix: "legacy-\(hostId)"))).write(to: legacyFile)
      legacyFiles.append(legacyFile)
    }

    cache.removeLegacyUnscopedLists()
    cache.waitForQueue()

    for legacyFile in legacyFiles {
      #expect(!FileManager.default.fileExists(atPath: legacyFile.path))
    }
    let reloaded = DeviceCache(folder: folder)
    #expect(await reloaded.loadListsAsync("mac-1", accountId: "account-A")?.sessions.count == 3)
    #expect(await reloaded.loadListsAsync("mac-2", accountId: nil)?.sessions.count == 3)
  }

  @Test func offMainPreparationMatchesSynchronousHostCacheAndTreeAtScale() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let lists = try makeLists(prefix: "scale", count: 350)
    let cache = DeviceCache(folder: folder)
    cache.save(lists, for: "mac-scale", accountId: "account-A")
    cache.flushNow()

    let reloaded = DeviceCache(folder: folder)
    let loaded = try #require(await reloaded.loadListsAsync("mac-scale", accountId: "account-A"))
    #expect(loaded == lists)

    let prepared = HostCacheHydration.prepare(loaded, accountId: "account-A")
    var syncCache = HostCache()
    syncCache.load(loaded)
    let syncBuilt = HomeTreeBuilder.build(
      summaries: syncCache.summaries,
      tasks: syncCache.tasks,
      projects: syncCache.projects
    )
    #expect(prepared.cache.summaries == syncCache.summaries)
    #expect(prepared.cache.projects == syncCache.projects)
    let preparedById = Dictionary(uniqueKeysWithValues: prepared.treeNodes.map { ($0.id, $0) })
    let syncById = Dictionary(uniqueKeysWithValues: syncBuilt.nodes.map { ($0.id, $0) })
    #expect(preparedById == syncById)
    for (idx, node) in prepared.treeNodes.enumerated() {
      #expect(prepared.treeIndex.places[node.id] == idx)
    }
    #expect(prepared.treeIndex.parents == syncBuilt.index.parents)
    #expect(prepared.treeIndex.kids == syncBuilt.index.kids)
    #expect(prepared.treeIndex.agents == syncBuilt.index.agents)
    #expect(prepared.treeIndex.registeredProjectPaths == syncBuilt.index.registeredProjectPaths)
    #expect(prepared.permissionCount == 1)
    #expect(prepared.accountId == "account-A")
  }

  @Test func shouldApplyRejectsStaleAccountLiveReloadingOrRemovedHydration() {
    #expect(
      HostCacheHydration.shouldApply(
        loadedAccountId: "acct-A", currentAccountId: "acct-A",
        hasLiveData: false, isReloadingLists: false, hostRemoved: false, belongsElsewhere: false
      )
    )
    #expect(
      !HostCacheHydration.shouldApply(
        loadedAccountId: "acct-A", currentAccountId: "acct-B",
        hasLiveData: false, isReloadingLists: false, hostRemoved: false, belongsElsewhere: false
      )
    )
    #expect(
      !HostCacheHydration.shouldApply(
        loadedAccountId: "acct-A", currentAccountId: nil,
        hasLiveData: false, isReloadingLists: false, hostRemoved: false, belongsElsewhere: false
      )
    )
    #expect(
      !HostCacheHydration.shouldApply(
        loadedAccountId: "acct-A", currentAccountId: "acct-A",
        hasLiveData: true, isReloadingLists: false, hostRemoved: false, belongsElsewhere: false
      )
    )
    // Late hydration returning after a list reload started must not overwrite HostCache and clobber
    // the in-flight sessions sync token.
    #expect(
      !HostCacheHydration.shouldApply(
        loadedAccountId: "acct-A", currentAccountId: "acct-A",
        hasLiveData: false, isReloadingLists: true, hostRemoved: false, belongsElsewhere: false
      )
    )
    #expect(
      !HostCacheHydration.shouldApply(
        loadedAccountId: "acct-A", currentAccountId: "acct-A",
        hasLiveData: false, isReloadingLists: false, hostRemoved: true, belongsElsewhere: false
      )
    )
    #expect(
      !HostCacheHydration.shouldApply(
        loadedAccountId: "acct-A", currentAccountId: "acct-A",
        hasLiveData: false, isReloadingLists: false, hostRemoved: false, belongsElsewhere: true
      )
    )
  }
}
