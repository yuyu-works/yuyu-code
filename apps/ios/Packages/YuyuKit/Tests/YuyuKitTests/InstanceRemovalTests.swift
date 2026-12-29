import Foundation
import Security
import Testing

@testable import YuyuKit

struct InstanceRemovalTests {
  private let folder = TestFolder()
  private let credentials = SecretBox()
  private let keys = SecretBox()
  private let backup = BackupBox()
  private var registry: URL { folder.url.appending(path: "server-instances.json") }
  private var files: TeamFiles { TeamFiles(root: folder.url.appending(path: "teams")) }
  private var storage: InstanceRemoval {
    InstanceRemoval(
      base: folder.url, group: folder.url.appending(path: "group"),
      pictures: folder.url.appending(path: "pictures"), artifacts: folder.url.appending(path: "artifacts"),
      credentials: credentials, vault: TeamVault(store: keys), marks: backup.marks, forgetDefault: { _ in })
  }

  private func open() -> InstanceStore {
    InstanceStore(file: registry, managedConfig: { nil })
  }

  @discardableResult
  private func save(_ store: InstanceStore, number: Int = 1, at address: String? = nil) throws -> ServerInstance {
    let origin = address ?? "https://company-\(number).example"
    let discovery = InstanceDiscovery(
      instanceId: TeamWorld.id(number), mode: .selfHosted, name: "Company",
      identityProviders: [
        InstanceIdentityProvider(type: "oidc", issuer: "https://login.example", start: "/api/auth/oidc/start")
      ],
      endpoints: InstanceEndpoints(account: origin),
      minimumClientVersion: SemanticVersion(major: 1, minor: 0, patch: 0),
      modules: ["account"], egress: .internalOnly, recovery: .companyOptional)
    return try store.upsertCompany(discovery: discovery, origin: origin, pinnedCertificate: nil)
  }

  @Test func noRegistryIsStillAPersonalFirstLaunch() throws {
    let store = open()
    #expect(store.activeInstance.isOfficial)
    #expect(!store.hasSelectedInstance && !store.isRecoveryBlocked)
    store.retryCompanyRemovals(storage: storage)
    #expect(!FileManager.default.fileExists(atPath: registry.path))
    try store.markInitialSelection()
    let data = try Data(contentsOf: registry)
    let saved = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(Set(saved.keys) == ["version", "activeInstanceId", "hasSelectedInstance", "companyInstances"])
  }

  @Test func unreadableRegistryKeepsTheOriginalAndRetriesBeforeWriting() throws {
    let store = open()
    let server = try save(store)
    let other = try save(store, number: 2)
    try store.removeCompany(id: server.id)
    let original = try Data(contentsOf: registry)
    let damaged = Data("{".utf8)
    try damaged.write(to: registry)
    let restarted = open()
    #expect(throws: (any Error).self) { try restarted.markInitialSelection() }
    #expect(throws: (any Error).self) { try restarted.select(id: ServerInstance.officialId) }
    #expect(throws: (any Error).self) { try save(restarted) }
    #expect(try Data(contentsOf: registry) == damaged)

    try original.write(to: registry)
    try restarted.select(id: ServerInstance.officialId)
    #expect(restarted.companyInstances.map(\.id) == [other.id])
    #expect(throws: InstanceStoreError.removalPending) { try save(restarted) }
    restarted.retryCompanyRemovals(storage: storage)
    try save(restarted)
  }

  @Test func retriesPendingRemovalWhenTheRegistryBecomesReadable() throws {
    let store = open()
    let server = try save(store)
    let account = server.storageScope.keychainAccount
    try credentials.write(Data([1]), account: account)
    try store.removeCompany(id: server.id)
    let fm = FileManager.default
    let original = folder.url.appending(path: "original.json")
    try fm.moveItem(at: registry, to: original)
    try fm.createDirectory(at: registry, withIntermediateDirectories: true)
    let restarted = open()
    restarted.retryCompanyRemovals(storage: storage)
    #expect(credentials.items[account] != nil)
    try fm.removeItem(at: registry)
    try fm.moveItem(at: original, to: registry)
    restarted.retryCompanyRemovals(storage: storage)
    #expect(credentials.items[account] == nil)
    try save(restarted)
  }

  @Test func waitsForBothStoresAfterSwitchingAway() throws {
    let store = open()
    let server = try save(store)
    let scope = server.storageScope
    try store.select(id: server.id)
    let writingCache = DispatchSemaphore(value: 0)
    let writingDraft = DispatchSemaphore(value: 0)
    let releaseCache = DispatchSemaphore(value: 0)
    let releaseDraft = DispatchSemaphore(value: 0)
    defer {
      releaseCache.signal()
      releaseDraft.signal()
    }
    let cache = DeviceCache(
      folder: scope.deviceCacheFolder(base: folder.url),
      beforeWrite: { _ in
        writingCache.signal()
        releaseCache.wait()
      }, schedule: nil)
    let drafts = DraftStore(
      folder: scope.draftsFolder(base: folder.url),
      beforeWrite: { _ in
        writingDraft.signal()
        releaseDraft.wait()
      }, schedule: nil)
    store.trackWrites(for: server, cache: cache, drafts: drafts)
    cache.save(avatar: Data([1]), as: "avatar", of: "bot", on: "host")
    drafts.save(SessionDraft(text: "Old draft"), for: "session", on: "host", immediate: true)
    try store.select(id: ServerInstance.officialId)
    cache.flush()
    drafts.flush()
    try #require(writingCache.wait(timeout: .now() + 5) == .success)
    try #require(writingDraft.wait(timeout: .now() + 5) == .success)
    try store.removeCompany(id: server.id)
    store.retryCompanyRemovals(afterClosing: server, storage: storage, timeout: .milliseconds(10))
    #expect(cache.isDiscarded && drafts.isDiscarded)
    #expect(throws: InstanceStoreError.removalPending) { try save(store) }
    releaseCache.signal()
    cache.waitForQueue()
    store.retryCompanyRemovals(storage: storage)
    #expect(throws: InstanceStoreError.removalPending) { try save(store) }
    releaseDraft.signal()
    drafts.waitForQueue()
    let restarted = open()
    restarted.retryCompanyRemovals(storage: storage)
    try save(restarted)
    #expect(!FileManager.default.fileExists(atPath: cache.folder.path))
    #expect(!FileManager.default.fileExists(atPath: drafts.folder.path))
  }

  @Test func onlyACommittedRemovalStopsAllVisitsToThatCompany() throws {
    let store = open()
    let server = try save(store)
    let other = try save(store, number: 2)
    func visit(_ item: ServerInstance) -> (DeviceCache, DraftStore) {
      let cache = DeviceCache(folder: item.storageScope.deviceCacheFolder(base: folder.url))
      let drafts = DraftStore(folder: item.storageScope.draftsFolder(base: folder.url))
      store.trackWrites(for: item, cache: cache, drafts: drafts)
      return (cache, drafts)
    }
    let first = visit(server)
    let second = visit(server)
    let separate = visit(other)
    let personal = visit(.official())
    let fm = FileManager.default
    let before = folder.url.appending(path: "before.json")
    try fm.moveItem(at: registry, to: before)
    try fm.createDirectory(at: registry, withIntermediateDirectories: true)
    #expect(throws: (any Error).self) { try store.removeCompany(id: server.id) }
    #expect(!first.0.isDiscarded && !second.1.isDiscarded)
    try fm.removeItem(at: registry)
    try fm.moveItem(at: before, to: registry)
    try store.removeCompany(id: server.id)
    store.retryCompanyRemovals(afterClosing: server, storage: storage)
    try save(store)
    #expect(first.0.isDiscarded && first.1.isDiscarded)
    #expect(second.0.isDiscarded && second.1.isDiscarded)
    #expect(!separate.0.isDiscarded && !separate.1.isDiscarded)
    #expect(!personal.0.isDiscarded && !personal.1.isDiscarded)
  }

  @Test func removesEveryAddressOfTheInstallationAcrossRestarts() throws {
    let store = open()
    let old = try save(store)
    let other = try save(store, number: 2)
    let personal = ServerInstance.official()
    let moved = try save(store, at: "https://moved.example")
    #expect(old.id == moved.id && old.storageScope != moved.storageScope)
    let fm = FileManager.default
    let shared = KnownHost(name: "Shared", publicKey: Data(repeating: 7, count: 32), addresses: [])
    let separate = KnownHost(name: "Personal", publicKey: Data(repeating: 8, count: 32), addresses: [])
    let picture = PictureCache.diskFolder(for: shared.id, under: storage.pictures)
    try fm.createDirectory(at: picture, withIntermediateDirectories: true)
    for server in [old, moved, other, personal] {
      let scope = server.storageScope
      try credentials.write(Data([1]), account: scope.keychainAccount)
      try KnownHostStore(file: scope.knownHostsFile(base: folder.url)).save(server.isOfficial ? separate : shared)
      try fm.createDirectory(at: scope.draftsFolder(base: folder.url), withIntermediateDirectories: true)
      let place = TeamPlace(server: scope.instanceKey, account: "a", team: "t")
      try files.write([1], as: "state", of: place, key: storage.vault.cacheKey(of: place))
    }
    let copy = try #require(old.storageScope.instanceRootFolder(base: folder.url)).appending(path: "checkout")
    try fm.createDirectory(at: copy, withIntermediateDirectories: true)
    try save(store, number: 2, at: "https://also-moved.example")
    try open().removeCompany(id: moved.id)
    let restarted = open()
    #expect(throws: InstanceStoreError.removalPending) { try save(restarted) }
    restarted.retryCompanyRemovals(storage: storage)
    try save(restarted)
    for server in [old, moved, other, personal] {
      let scope = server.storageScope
      let kept = server.id != old.id
      #expect((credentials.items[scope.keychainAccount] != nil) == kept)
      #expect(fm.fileExists(atPath: scope.knownHostsFile(base: folder.url).path) == kept)
      #expect(fm.fileExists(atPath: scope.draftsFolder(base: folder.url).path) == kept)
      let place = TeamPlace(server: scope.instanceKey, account: "a", team: "t")
      #expect(try files.names(of: place).isEmpty != kept)
    }
    #expect(fm.fileExists(atPath: picture.path))
    #expect(fm.fileExists(atPath: copy.path))
  }

  @Test func cannotBypassUnfinishedCleanupByChangingAddresses() throws {
    let store = open()
    let old = try save(store)
    let next = "https://moved.example"
    let cache = DeviceCache(folder: old.storageScope.deviceCacheFolder(base: folder.url))
    let drafts = DraftStore(folder: old.storageScope.draftsFolder(base: folder.url))
    store.trackWrites(for: old, cache: cache, drafts: drafts)
    let moved = try save(store, at: next)
    let fm = FileManager.default
    let blocked = old.storageScope.knownHostsFile(base: folder.url)
    try fm.createDirectory(at: blocked, withIntermediateDirectories: true)
    try credentials.write(Data([1]), account: moved.storageScope.keychainAccount)
    try store.removeCompany(id: moved.id)
    #expect(cache.isDiscarded && drafts.isDiscarded)
    store.retryCompanyRemovals(storage: storage)
    #expect(credentials.items[moved.storageScope.keychainAccount] != nil)
    store.retryCompanyRemovals(afterClosing: moved, storage: storage)
    #expect(credentials.items[moved.storageScope.keychainAccount] == nil)
    #expect(throws: InstanceStoreError.removalPending) { try save(store, at: next) }
    let restarted = open()
    #expect(throws: InstanceStoreError.removalPending) { try save(restarted, at: "https://third.example") }
    try fm.removeItem(at: blocked)
    restarted.retryCompanyRemovals(storage: storage)
    try save(restarted, at: next)
    let data = try Data(contentsOf: registry)
    let saved = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(saved["removedCompanies"] == nil && saved["companyStorage"] == nil)
  }

  @Test(arguments: [true, false])
  func removalStillNeedsTheSignInThatConfirmedIt(changesAccount: Bool) throws {
    let store = open()
    let server = try save(store)
    let account = AccountStore(store: credentials, scope: server.storageScope)
    let session = try #require(account.session)
    let originalVisit = session.removals
    func signIn(_ id: String, visit: Int) throws {
      let record = AccountStore.Stored(
        refreshToken: nil, accessToken: "test", accessExpiresAt: Date.now.addingTimeInterval(600),
        instanceId: server.instanceId, origin: server.origin,
        account: SignedInAccount(
          profile: AccountProfile(id: id, email: "", name: nil, avatarURL: nil),
          subscription: "self-hosted", plan: nil, usage: nil))
      _ = try session.adopt(record, nil, removals: visit)
    }
    try signIn("one", visit: originalVisit)
    let confirmed = try #require(CompanyRemoval(server, account: account, owner: nil))
    #expect(confirmed.matches(server, owner: nil))
    // A sign-in completes while the server is processing the request to revoke this phone.
    let next = changesAccount ? "two" : "one"
    try signIn(next, visit: originalVisit)
    #expect(!confirmed.matches(server, owner: nil))
    #expect(throws: InstanceStoreError.notFound) { try store.removeCompany(confirmed, owner: nil) }
    store.retryCompanyRemovals(afterClosing: server, storage: storage)
    #expect(try account.signedInId() == next)
    #expect(open().companyInstances.map(\.id) == [server.id])

    let current = try #require(CompanyRemoval(server, account: account, owner: nil))
    try store.removeCompany(current, owner: nil)
    store.retryCompanyRemovals(afterClosing: server, storage: storage)
    try save(store)
    try signIn("new", visit: session.removals)
    #expect(throws: CancellationError.self) { try signIn("late", visit: originalVisit) }
    #expect(try account.signedInId() == "new")
  }

  @Test func aReplyFromThePreviousAddressCannotRestoreItsAccount() throws {
    let store = open()
    let origin = "https://\(UUID().uuidString.lowercased()).example"
    let first = try save(store, at: origin)
    let old = CompanySession.shared(first.storageScope, in: credentials)
    let visit = old.removals
    let record = AccountStore.Stored(
      refreshToken: nil, accessToken: "test", accessExpiresAt: Date.now.addingTimeInterval(600),
      instanceId: first.instanceId, origin: first.origin,
      account: SignedInAccount(
        profile: AccountProfile(id: "first", email: "", name: nil, avatarURL: nil),
        subscription: "self-hosted", plan: nil, usage: nil))
    _ = try old.adopt(record, nil, removals: visit)
    let moved = try save(store, at: "https://moved.example")
    let account = AccountStore(store: credentials, scope: moved.storageScope)
    let confirmed = try #require(CompanyRemoval(moved, account: account, owner: nil))
    try store.removeCompany(confirmed, owner: nil)
    store.retryCompanyRemovals(afterClosing: moved, storage: storage)
    try save(store, at: origin)
    #expect(throws: CancellationError.self) { try old.adopt(record, nil, removals: visit) }
    try old.update(record, removals: visit)
    #expect(credentials.items.isEmpty)
    _ = try old.adopt(record, nil, removals: old.removals)
    old.discard(removals: visit)
    #expect(credentials.items[first.storageScope.keychainAccount] != nil)
  }

  @Test func aMoveInvalidatesAnEarlierRemovalConfirmation() throws {
    let store = open()
    let server = try save(store)
    let account = AccountStore(store: credentials, scope: server.storageScope)
    let confirmed = try #require(CompanyRemoval(server, account: account, owner: nil))
    let moved = try save(store, at: "https://moved.example")
    #expect(throws: InstanceStoreError.notFound) { try store.removeCompany(confirmed, owner: nil) }
    #expect(open().companyInstances.map(\.origin) == [moved.origin])
  }

  @Test func aLateTeamReplyCannotWriteIntoTheNextVisit() async throws {
    let store = open()
    let server = try save(store)
    let key = server.storageScope.instanceKey
    let world = TeamWorld()
    let member = world.join("Member")
    _ = world.project("Project", with: [member])
    let place = TeamPlace(server: key, account: member.id, team: world.id)
    try files.beginInstall {}
    let device = TeamSuite.generateDevice()
    world.add(device, of: member)
    try storage.vault.write(TeamVault.Device(device), as: .device, of: place)

    // Hold an actual reply even if the client cancels the request.
    let replies = AsyncStream.makeStream(of: CheckedContinuation<Void, Never>.self)
    let api = TeamServer(base: TeamWorld.url) { request in
      let reply = try await world.fetch(request)
      if request.url!.path().contains("envelopes") {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
          if case .terminated = replies.continuation.yield(continuation) { continuation.resume() }
        }
      }
      return reply
    } access: { _ in
      .token(member.id)
    }
    let account = try #require(
      TeamAccount(server: key, id: member.id, api: api, isOn: true) { world.identify() })
    let sync = TeamSync(account, vault: storage.vault, files: files, marks: backup.marks, time: world.time)
    let look = Task {
      defer { replies.continuation.finish() }
      await sync.refresh(open: world.id)
    }
    var waiting = replies.stream.makeAsyncIterator()
    let held = await waiting.next()
    let reply = try #require(held)
    replies.continuation.finish()
    do { try store.removeCompany(id: server.id) } catch {
      reply.resume()
      throw error
    }
    let end = Task { await sync.end() }
    while await !sync.isOver { await Task.yield() }
    store.retryCompanyRemovals(storage: storage)
    #expect(throws: InstanceStoreError.removalPending) { try save(store) }
    reply.resume()
    await end.value
    store.retryCompanyRemovals(afterClosing: server, storage: storage)
    try save(store)
    #expect(try files.names(of: place).isEmpty)
    #expect(keys.items.isEmpty)
    try files.write([1], as: "new", of: place, key: storage.vault.cacheKey(of: place))
    await look.value
    await sync.refresh(open: world.id)
    open().retryCompanyRemovals(storage: storage)
    #expect(try files.names(of: place) == ["new"])
  }

  @Test func cannotReuseCompanyStorageUntilTheLastWriterEnds() throws {
    let store = open()
    let server = try save(store)
    try store.removeCompany(id: server.id)
    #expect(throws: (any Error).self) { try save(store) }
    store.retryCompanyRemovals(storage: storage)
    #expect(throws: (any Error).self) { try save(store) }

    // A write from the old sync can land after the user chose Remove.
    let account = server.storageScope.keychainAccount
    try credentials.write(Data([1]), account: account)
    store.retryCompanyRemovals(afterClosing: server, storage: storage)
    #expect(credentials.items[account] == nil)
    try save(store)
    try credentials.write(Data([2]), account: account)
    open().retryCompanyRemovals(storage: storage)
    #expect(credentials.items[account] == Data([2]))
  }

  @Test func retriesAcrossLaunchesAndBeforeAddingAgain() throws {
    let store = open()
    let server = try save(store)
    let scope = server.storageScope
    let other = try save(store, number: 2).storageScope
    for saved in [scope, other, ServerInstance.official().storageScope] {
      try credentials.write(Data([1]), account: saved.keychainAccount)
      // Even a relay entry left without its index belongs to just this server.
      try credentials.write(Data([2]), account: saved.ownRelayKeychainNamespace + "kettu-own-relay-discovery-key.a")
      for person in ["a", "b"] {
        let place = TeamPlace(server: saved.instanceKey, account: person, team: "same")
        backup.marks.add(place)
        try files.write([person], as: "state", of: place, key: storage.vault.cacheKey(of: place))
      }
    }
    let place = TeamPlace(server: scope.instanceKey, account: "a", team: "same")
    try store.removeCompany(id: server.id)
    // The app ended before the first cleanup. Reading the registry alone must not run it.
    let next = open()
    #expect(next.companyInstances.map(\.storageScope) == [other])
    #expect(try files.names(of: place) == ["state"])
    let saved = try String(contentsOf: registry, encoding: .utf8)
    #expect(!saved.contains(server.displayHost))
    keys.trouble = errSecInteractionNotAllowed
    next.retryCompanyRemovals(storage: storage)
    #expect(try files.names(of: place).isEmpty)
    #expect(!backup.marks.has(place))
    #expect(credentials.items.count == 4 && credentials.items[scope.keychainAccount] == nil)
    #expect(throws: InstanceStoreError.removalPending) { try save(next) }

    let restarted = open()
    restarted.retryCompanyRemovals(storage: storage)
    #expect(throws: InstanceStoreError.removalPending) { try save(restarted) }
    keys.trouble = nil
    restarted.retryCompanyRemovals(storage: storage)
    try save(restarted)
    #expect(keys.items.count == 4)
    #expect(keys.items.keys.allSatisfy { !$0.hasPrefix(scope.instanceKey + ".") })
    for saved in [other, ServerInstance.official().storageScope] {
      let kept = TeamPlace(server: saved.instanceKey, account: "a", team: "same")
      #expect(try files.names(of: kept) == ["state"])
      #expect(backup.marks.has(kept))
      #expect(credentials.items[saved.keychainAccount] == Data([1]))
    }
  }

  @Test func oneRefusedKeyDoesNotStopTheRest() throws {
    struct RefusingFirst: TeamSecretStore {
      let box: SecretBox
      func read(account: String) throws -> Data? { try box.read(account: account) }
      func add(_ secret: Data, account: String) throws -> Data { try box.add(secret, account: account) }
      func write(_ secret: Data, account: String) throws { try box.write(secret, account: account) }
      func accounts() throws -> [String] { try box.accounts().sorted() }
      func delete(account: String) throws {
        if account == "a.first" { throw KeychainError(status: errSecNotAvailable) }
        try box.delete(account: account)
      }
    }
    keys.items = ["a.first": Data([1]), "a.second": Data([2]), "b.first": Data([3])]
    let vault = TeamVault(store: RefusingFirst(box: keys))
    #expect(throws: KeychainError.self) { try vault.forget(server: "a") }
    #expect(keys.items == ["a.first": Data([1]), "b.first": Data([3])])
  }

  @Test func rechecksSharedCachesAndPreservesCodeCopies() throws {
    let store = open()
    let server = try save(store)
    let scope = server.storageScope
    let hosts = KnownHostStore(file: scope.knownHostsFile(base: folder.url))
    let shared = KnownHost(name: "Shared", publicKey: Data(repeating: 1, count: 32), addresses: [])
    let privateHost = KnownHost(name: "Private", publicKey: Data(repeating: 2, count: 32), addresses: [])
    try hosts.save(shared)
    let root = try #require(scope.instanceRootFolder(base: folder.url))
    let copy = root.appending(path: "checkout")
    let drafts = scope.draftsFolder(base: folder.url)
    let fm = FileManager.default
    for dir in [copy, drafts, storage.pictures, storage.artifacts] {
      try fm.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    for host in [shared, privateHost] {
      for base in [storage.pictures, storage.artifacts] {
        try fm.createDirectory(
          at: ArtifactCache.diskFolder(for: host.id, under: base), withIntermediateDirectories: true)
      }
    }
    try store.removeCompany(id: server.id, activeHostIds: [privateHost.id])
    // Until we can read the personal pairings there is no telling which caches to keep.
    let personal = ServerInstance.official().storageScope.knownHostsFile(base: folder.url)
    try fm.createDirectory(at: personal, withIntermediateDirectories: true)
    store.retryCompanyRemovals(afterClosing: server, storage: storage)
    #expect(throws: InstanceStoreError.removalPending) { try save(store) }
    try fm.removeItem(at: personal)
    // Even one unidentified pairing on a server we keep could share the cache.
    try Data(#"{"hosts":[{}]}"#.utf8).write(to: personal)
    store.retryCompanyRemovals(storage: storage)
    #expect(throws: InstanceStoreError.removalPending) { try save(store) }
    try fm.removeItem(at: personal)
    try KnownHostStore(file: personal).save(shared)
    open().retryCompanyRemovals(storage: storage)
    for base in [storage.pictures, storage.artifacts] {
      #expect(fm.fileExists(atPath: ArtifactCache.diskFolder(for: shared.id, under: base).path))
      #expect(!fm.fileExists(atPath: ArtifactCache.diskFolder(for: privateHost.id, under: base).path))
    }
    #expect(fm.fileExists(atPath: copy.path))
    #expect(!fm.fileExists(atPath: drafts.path))
    #expect(!fm.fileExists(atPath: hosts.file.path))
    try save(open())
  }

  @Test(arguments: [false, true])
  func damagedPairingsOnTheRemovedServerDoNotBlockAddingItAgain(_ wholeFile: Bool) throws {
    let store = open()
    let server = try save(store)
    let file = server.storageScope.knownHostsFile(base: folder.url)
    let fm = FileManager.default
    try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    let host = KnownHost(name: "Desk", publicKey: Data(repeating: 3, count: 32), addresses: [])
    var list = PairingFile()
    list.entries = [PairingFile.Entry(bytes: Data("{}".utf8)), try PairingFile.Entry(host, pairing: UUID())]
    let data = wholeFile ? Data("{".utf8) : list.data
    try data.write(to: file)
    let backup = try PairingFile.backup(data, beside: file)
    let known = PictureCache.diskFolder(for: host.id, under: storage.pictures)
    let unknown = PictureCache.diskFolder(for: "another-host", under: storage.pictures)
    for cache in [known, unknown] { try fm.createDirectory(at: cache, withIntermediateDirectories: true) }

    // With no usable rows, only the hosts remembered at removal can be identified.
    try store.removeCompany(id: server.id, activeHostIds: wholeFile ? [host.id] : [])
    let restarted = open()
    restarted.retryCompanyRemovals(storage: storage)
    #expect(!fm.fileExists(atPath: file.path))
    #expect(!fm.fileExists(atPath: backup.path))
    #expect(!fm.fileExists(atPath: known.path))
    #expect(fm.fileExists(atPath: unknown.path))
    try save(restarted)
  }

  @Test func aReadFailureOnTheRemovedServerStillRequiresRetry() throws {
    let store = open()
    let server = try save(store)
    let file = server.storageScope.knownHostsFile(base: folder.url)
    let fm = FileManager.default
    try fm.createDirectory(at: file, withIntermediateDirectories: true)
    try store.removeCompany(id: server.id)
    store.retryCompanyRemovals(afterClosing: server, storage: storage)
    #expect(throws: InstanceStoreError.removalPending) { try save(store) }
    try fm.removeItem(at: file)
    store.retryCompanyRemovals(storage: storage)
    try save(store)
  }

  @Test func cannotForgetAJobUntilTheRegistryAcceptsTheChange() throws {
    let store = open()
    let server = try save(store)
    let account = server.storageScope.keychainAccount
    try credentials.write(Data([1]), account: account)
    let fm = FileManager.default
    let saved = folder.url.appending(path: "before.json")
    try fm.moveItem(at: registry, to: saved)
    try fm.createDirectory(at: registry, withIntermediateDirectories: true)
    #expect(throws: (any Error).self) { try store.removeCompany(id: server.id) }
    store.retryCompanyRemovals(storage: storage)
    #expect(credentials.items[account] == Data([1]))
    #expect(store.companyInstances.map(\.id) == [server.id])
    try fm.removeItem(at: registry)
    try fm.moveItem(at: saved, to: registry)

    try store.removeCompany(id: server.id)
    try fm.moveItem(at: registry, to: saved)
    try fm.createDirectory(at: registry, withIntermediateDirectories: true)
    store.retryCompanyRemovals(afterClosing: server, storage: storage)
    #expect(credentials.items[account] == nil)
    try fm.removeItem(at: registry)
    try fm.moveItem(at: saved, to: registry)
    #expect(throws: InstanceStoreError.removalPending) { try save(store) }
    store.retryCompanyRemovals(storage: storage)
    try save(store)
  }

  @Test func ignoresInvalidRemovalPathsAndServersStillSaved() throws {
    let store = open()
    let server = try save(store)
    let scope = server.storageScope
    var json = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: registry)) as? [String: Any])
    json["removedCompanies"] = [scope.instanceKey: [String](), "official": [], "../": []]
    try JSONSerialization.data(withJSONObject: json).write(to: registry)
    let own = ServerInstance.official().storageScope
    for item in [scope, own] { try credentials.write(Data([3]), account: item.keychainAccount) }
    open().retryCompanyRemovals(storage: storage)
    #expect(credentials.items.count == 2)
    #expect(open().companyInstances.map(\.storageScope) == [scope])
  }
}
