import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A session as its host lists it.
func listedSession(
  _ id: String, updatedAt: Double = 1, status: String = "ready", attention: String = "none", origin: String = "user",
  parentId: String? = nil, botId: String? = nil, archivedAt: Double? = nil, isPrepared: Bool = false
) throws -> SessionSummary {
  let json: JSONValue = [
    "id": .string(id), "agentId": "codex", "projectPath": "/tmp/project", "scratch": false, "title": "Title",
    "status": .string(status), "attention": .string(attention), "permissionCount": attention == "permission" ? 1 : 0,
    "createdAt": 1, "updatedAt": .double(updatedAt), "parentId": parentId.map(JSONValue.string) ?? nil,
    "origin": .string(origin), "description": nil, "missing": false, "branch": nil, "pr": nil, "model": nil,
    "pinnedAt": nil, "archivedAt": archivedAt.map(JSONValue.double) ?? nil,
    "bot": botId.map { ["botId": .string($0), "role": "main"] } ?? nil,
    "prepared": isPrepared ? ["config": [], "commands": [], "notices": [], "openedAt": 1] : nil,
  ]
  return try json.decode()
}

/// The same session's thread, with one message.
func threadSnapshot(_ id: String, updatedAt: Double = 1, status: String = "ready", text: String = "Hi") -> JSONValue {
  [
    "session": [
      "id": .string(id), "agentId": "codex", "projectPath": "/tmp/project", "acpSessionId": nil,
      "status": .string(status), "title": "Title", "config": [], "commands": [], "usage": nil, "error": nil,
      "turnStartedAt": nil, "turnStartUsed": nil, "createdAt": 1, "updatedAt": .double(updatedAt), "parentId": nil,
      "origin": "user", "subagent": nil, "routine": nil, "queue": [], "queuePaused": false,
    ],
    "entries": [["kind": "user", "id": "e:1", "content": [["type": "text", "text": .string(text)]]]],
    "seq": 0,
  ]
}

private func thread(_ id: String, updatedAt: Double = 1, text: String = "Hi") throws -> ThreadState {
  try ThreadState(snapshot: threadSnapshot(id, updatedAt: updatedAt, text: text).decode())
}

@Suite struct DeviceCaches {
  private let folder = FileManager.default.temporaryDirectory.appending(path: "device-cache-\(UUID())")
  private let host = "mac"

  private func files() -> [String] {
    let all = FileManager.default.enumerator(atPath: folder.path)?.allObjects as? [String] ?? []
    return all.filter { $0.hasSuffix(".json") }
  }

  private func text(_ id: String, in cache: DeviceCache) -> String? {
    guard case .array(let content)? = cache.thread(id, on: host)?.entries.first?["content"] else { return nil }
    return content.first?["text"]?.stringValue
  }

  /// Saves a thread as reading it ahead does; whether it was kept.
  @discardableResult
  private func readAhead(_ id: String, updatedAt: Double = 1, into cache: DeviceCache) async throws -> Bool {
    try await cache.save(
      thread(id, updatedAt: updatedAt), read: cache.reading(id, on: host),
      listed: listedSession(id, updatedAt: updatedAt))
  }

  @Test func neitherOpenedThreadsNorThoseReadAheadPushOutTheOthers() async throws {
    let cache = DeviceCache(folder: folder)
    let start = Date(timeIntervalSinceNow: -100)
    for index in 0..<12 {
      cache.save(try thread("opened-\(index)"), on: host, at: start.addingTimeInterval(Double(index)))
    }
    cache.flushNow()
    for index in 0..<35 { try await readAhead("ahead-\(index)", updatedAt: Double(index), into: cache) }

    let opened = (0..<12).filter { cache.thread("opened-\($0)", on: host) != nil }
    let ahead = (0..<35).filter { cache.thread("ahead-\($0)", on: host) != nil }
    #expect(opened == Array(2..<12))
    // Of those read ahead the ones that changed last stay.
    #expect(ahead == Array(5..<35))

    // One of them that is opened takes the place of the one opened longest ago.
    cache.save(try thread("ahead-34"), on: host)
    cache.flushNow()
    #expect(cache.thread("opened-2", on: host) == nil)
    #expect((3..<12).allSatisfy { cache.thread("opened-\($0)", on: host) != nil })
    #expect((5..<35).allSatisfy { cache.thread("ahead-\($0)", on: host) != nil })
  }

  @Test func theSessionsExpectedToBeOpenedGoLast() async throws {
    var limits = DeviceCache.Limits()
    limits.threadsPerHost = 1
    limits.threadsAheadPerHost = 2
    let cache = DeviceCache(folder: folder, limits: limits)
    cache.expect(["old", "left"], on: host)
    cache.save(try thread("left"), on: host, at: Date(timeIntervalSinceNow: -10))
    cache.save(try thread("last"), on: host)
    cache.flushNow()
    #expect(try await readAhead("old", updatedAt: 1, into: cache))
    // Said, so that it is not read again and again.
    #expect(try await readAhead("new", updatedAt: 9, into: cache) == false)
    #expect(["left", "last", "old", "new"].filter { cache.thread($0, on: host) != nil } == ["left", "last", "old"])
  }

  @Test func aDeletedThreadDoesNotComeBack() async throws {
    let cache = DeviceCache(folder: folder)
    cache.save(try thread("written"), on: host)
    cache.save(try thread("kept"), on: host)
    cache.flushNow()
    cache.save(try thread("written", text: "Later"), on: host)
    cache.save(try thread("waiting"), on: host)
    let reading = cache.reading("read", on: host)
    // A write is on its way too.
    cache.flush()
    cache.remove(["written", "waiting", "read"], on: host)
    #expect(try await cache.save(thread("read"), read: reading, listed: listedSession("read")) == false)
    cache.flushNow()

    #expect(await cache.notes(on: host).map { Array($0.keys) } == ["kept"])
    let next = DeviceCache(folder: folder)
    #expect(["written", "waiting", "read", "kept"].filter { next.thread($0, on: host) != nil } == ["kept"])
  }

  @Test func aDeletedThreadThatCouldNotBeWrittenIsNotTriedAgain() async throws {
    // A file where the folder belongs, so that nothing can be written.
    try Data().write(to: folder)
    let cache = DeviceCache(folder: folder)
    cache.save(try thread("deleted"), on: host)
    cache.save(try thread("kept"), on: host)
    cache.flushNow()
    cache.remove(["deleted"], on: host)
    try FileManager.default.removeItem(at: folder)
    cache.flushNow()
    #expect(["deleted", "kept"].filter { cache.thread($0, on: host) != nil } == ["kept"])
  }

  @Test func aThreadDeletedWhileItIsBeingWrittenDoesNotComeBack() async throws {
    // Nothing can be written there, so each write fails and would be tried again.
    try Data().write(to: folder)
    let cache = DeviceCache(folder: folder)
    let long = try thread("s", text: String(repeating: "Long. ", count: 80_000))
    for wait in 0..<8 {
      cache.save(long, on: host)
      cache.flush()
      try await Task.sleep(for: .milliseconds(wait))
      cache.remove(["s"], on: host)
      // Once what was under way is over.
      _ = await cache.notes(on: host)
      #expect(cache.thread("s", on: host) == nil)
    }
  }

  @Test func aThreadReadBeforeTheUserOpenedItIsDropped() async throws {
    let cache = DeviceCache(folder: folder)
    let reading = cache.reading("s", on: host)
    cache.save(try thread("s", updatedAt: 2, text: "Open"), on: host)
    let isKept = try await cache.save(
      thread("s", text: "Older"), read: reading, listed: listedSession("s"))
    #expect(!isKept)
    cache.flushNow()
    #expect(text("s", in: DeviceCache(folder: folder)) == "Open")
  }

  @Test func aThreadReadAfterItWasLastOpenReplacesASaveStillWaiting() async throws {
    let cache = DeviceCache(folder: folder)
    cache.save(try thread("s", text: "Open"), on: host)
    let isKept = try await cache.save(
      thread("s", updatedAt: 2, text: "Newer"), read: cache.reading("s", on: host),
      listed: listedSession("s", updatedAt: 2))
    #expect(isKept)
    cache.flushNow()
    #expect(text("s", in: cache) == "Newer")
    #expect(await cache.notes(on: host)?["s"]?.updatedAt == 2)
  }

  @Test func removingAHostLeavesNothingOfIt() async throws {
    let cache = DeviceCache(folder: folder)
    cache.save(try thread("opened"), on: host)
    cache.flushNow()
    try await readAhead("ahead", into: cache)
    #expect(files().count == 3)
    let reading = cache.reading("late", on: host)
    cache.save(try thread("waiting"), on: host)
    cache.remove(host)
    #expect(try await cache.save(thread("late"), read: reading, listed: listedSession("late")) == false)
    cache.flushNow()
    #expect(files().isEmpty)
    #expect(await cache.notes(on: host) == [:])
  }

  @Test func clearingEverythingVoidsWhatIsBeingRead() async throws {
    let cache = DeviceCache(folder: folder)
    try await readAhead("ahead", into: cache)
    let reading = cache.reading("late", on: host)
    cache.removeAll()
    #expect(cache.clearings == 1)
    #expect(try await cache.save(thread("late"), read: reading, listed: listedSession("late")) == false)
    #expect(files().isEmpty)
    #expect(await cache.notes(on: host) == [:])
  }

  @Test func knowsHowOldEachThreadIsAfterALaunchAndFromAnOlderVersion() async throws {
    let cache = DeviceCache(folder: folder)
    cache.save(try thread("opened", updatedAt: 5), on: host)
    cache.flushNow()
    try await readAhead("ahead", updatedAt: 7, into: cache)
    let notes = try #require(await cache.notes(on: host))
    #expect(notes.mapValues(\.updatedAt) == ["opened": 5, "ahead": 7])
    #expect(await DeviceCache(folder: folder).notes(on: host) == notes)

    // An older version kept no notes beside the threads.
    let file = try #require(files().first { $0.hasSuffix("threads.json") })
    try FileManager.default.removeItem(at: folder.appending(path: file))
    #expect(await DeviceCache(folder: folder).notes(on: host) == notes)
  }

  @Test func whatCannotBeReadNowIsNotTakenForMissing() async throws {
    var limits = DeviceCache.Limits()
    limits.threadsPerHost = 1
    limits.threadsAheadPerHost = 1
    let cache = DeviceCache(folder: folder, limits: limits)
    try await readAhead("ahead", into: cache)
    // As while the phone is locked.
    let file = folder.appending(path: try #require(files().first { $0.hasSuffix("threads.json") }))
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
    let next = DeviceCache(folder: folder, limits: limits)
    #expect(await next.notes(on: host) == nil)
    try await readAhead("more", into: next)
    #expect(["ahead", "more"].allSatisfy { next.thread($0, on: host) != nil })
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    #expect(await next.notes(on: host)?.count == 2)
  }

  @Test func aSessionThatChangedWhileItWasReadIsReadOnce() throws {
    // Listed at 5, and at 8 by the time its thread was read: the list says 8 a moment later.
    let cached = CachedThread(
      savedAt: .now, session: try thread("s", updatedAt: 8).sessionJSON, entries: [])
    let note = try #require(CachedThreadNote(cached, listed: listedSession("s", updatedAt: 5)))
    #expect(try note.isCurrent(with: listedSession("s", updatedAt: 5)))
    #expect(try note.isCurrent(with: listedSession("s", updatedAt: 8)))
    #expect(try !note.isCurrent(with: listedSession("s", updatedAt: 9)))
    #expect(try !note.isCurrent(with: listedSession("s", updatedAt: 8, attention: "permission")))
  }

  /// Blocks a synchronous cache write deterministically until the test releases it.
  private final class SyncGate: Sendable {
    private let entered = AsyncStream<Void>.makeStream()
    private let proceed = DispatchSemaphore(value: 0)
    private let released = Mutex(false)

    func pause() {
      entered.continuation.yield()
      proceed.wait()
    }

    func waitUntilEntered() async {
      for await _ in entered.stream { return }
    }

    func release() {
      let shouldSignal = released.withLock { done -> Bool in
        guard !done else { return false }
        done = true
        return true
      }
      if shouldSignal { proceed.signal() }
    }
  }

  private func companyScope(under base: URL) throws -> (store: InstanceStore, instance: ServerInstance, root: URL) {
    let origin = "https://yuyu.company.example"
    let store = InstanceStore(file: base.appending(path: "server-instances.json"), managedConfig: { nil })
    let saved = try store.upsertCompany(
      discovery: InstanceDiscovery(
        instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab", mode: .selfHosted, name: "Company",
        identityProviders: [
          InstanceIdentityProvider(
            type: "oidc", issuer: "https://login.company.example", start: "/api/auth/oidc/start")
        ],
        endpoints: InstanceEndpoints(account: origin),
        minimumClientVersion: SemanticVersion(major: 1, minor: 0, patch: 0), modules: ["account"],
        egress: .internalOnly, recovery: .companyOptional),
      origin: origin, pinnedCertificate: nil, activate: true)
    let root = try #require(saved.storageScope.instanceRootFolder(base: base))
    return (store, saved, root)
  }

  /// Shared per-host caches (`PictureCache`, `ArtifactCache`) are deleted only for hosts not known to
  /// any remaining server (such as Official).
  @Test func onlyPurgesSharedHostCachesNotKnownToRemainingServers() {
    #expect(
      InstanceStorageScope.hostIdsToPurge(
        removed: ["shared-mac", "company-only-mac"],
        remaining: ["shared-mac", "official-only-mac"]
      ) == ["company-only-mac"])
    #expect(
      InstanceStorageScope.hostIdsToPurge(
        removed: ["shared-mac"],
        remaining: ["shared-mac"]
      ).isEmpty)
    #expect(
      InstanceStorageScope.hostIdsToPurge(
        removed: ["company-a", "company-b"],
        remaining: [String]()
      ) == ["company-a", "company-b"])
  }

  @Test func discardingStopsScheduledWritesAfterRemovingCompanyServer() async throws {
    let base = FileManager.default.temporaryDirectory.appending(path: "company-remove-\(UUID())")
    defer { try? FileManager.default.removeItem(at: base) }
    let (store, company, root) = try companyScope(under: base)
    let scope = company.storageScope
    try scope.ensurePrivateDirectories(base: base)

    let cacheTimers = Mutex<[@Sendable () -> Void]>([])
    let draftTimers = Mutex<[@Sendable () -> Void]>([])
    let cache = DeviceCache(
      folder: scope.deviceCacheFolder(base: base), delay: 0, longestWait: 0, beforeWrite: nil,
      schedule: { _, run in cacheTimers.withLock { $0.append(run) } })
    let drafts = DraftStore(
      folder: scope.draftsFolder(base: base), delay: 0, beforeWrite: nil,
      schedule: { _, run in draftTimers.withLock { $0.append(run) } })
    let lists = CachedLists(
      savedAt: .now, sessions: [try listedSession("s1")], projects: [], agents: [], agentOptions: [])
    cache.save(lists, for: host)
    cache.save(try thread("s1", text: "Recent chat"), on: host)
    cache.save(threadOf: "s2", on: host) { try? thread("s2", text: "Live chat") }
    drafts.save(SessionDraft(text: "Unsent reply"), for: "s1", on: host)
    drafts.saveNewSession(SessionDraft(text: "New prompt"), on: host)
    #expect(!cacheTimers.withLock({ $0 }).isEmpty)
    #expect(!draftTimers.withLock({ $0 }).isEmpty)

    _ = try store.removeCompany(id: company.id)
    cache.discard()
    drafts.discard()
    if FileManager.default.fileExists(atPath: root.path) {
      try FileManager.default.removeItem(at: root)
    }

    // Fire the timers scheduled before removal, plus late calls on the retired stores.
    for run in cacheTimers.withLock({ $0 }) { run() }
    for run in draftTimers.withLock({ $0 }) { run() }
    cache.save(lists, for: host)
    cache.flush()
    drafts.save(SessionDraft(text: "Late draft"), for: "s1", on: host)
    drafts.flush()
    await drafts.flushAndWait()
    cache.waitForQueue()
    drafts.waitForQueue()

    #expect(!FileManager.default.fileExists(atPath: root.path))
  }

  @Test func aSupersededDraftCannotAcknowledgeTheFirstShare() async throws {
    let base = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: base) }
    let gate = SyncGate()
    defer { gate.release() }
    let first = Mutex(true)
    let drafts = DraftStore(
      folder: base,
      beforeWrite: { _ in
        if first.withLock({ pending in
          defer { pending = false }
          return pending
        }) { gate.pause() }
      }, schedule: { _, _ in })
    let attempt = Task {
      await drafts.saveAndFlush(SessionDraft(text: "First", appliedShares: [UUID()]), for: "s", on: "h")
    }
    await gate.waitUntilEntered()
    drafts.save(SessionDraft(text: "Replacement"), for: "s", on: "h")
    gate.release()
    let acknowledged = await attempt.value
    #expect(!acknowledged)
    await drafts.flushAndWait()
    #expect(DraftStore(folder: base).draft("s", on: "h")?.text == "Replacement")
  }

  @Test func discardingStopsAWriteAlreadyUnderWay() async throws {
    let base = FileManager.default.temporaryDirectory.appending(path: "company-inflight-\(UUID())")
    defer { try? FileManager.default.removeItem(at: base) }

    let cacheGate = SyncGate()
    defer { cacheGate.release() }
    let cacheWrites = Mutex(0)
    let cacheFolder = base.appending(path: "host-cache", directoryHint: .isDirectory)
    let cache = DeviceCache(
      folder: cacheFolder, delay: 60, longestWait: 60,
      beforeWrite: { _ in
        let count = cacheWrites.withLock { n -> Int in
          n += 1
          return n
        }
        if count == 1 { cacheGate.pause() }
      },
      schedule: nil)
    let lists = CachedLists(
      savedAt: Date(timeIntervalSince1970: 100), sessions: [try listedSession("s1")],
      projects: [], agents: [], agentOptions: [])
    cache.save(lists, for: host)
    cache.save(try thread("s1", text: "Second item"), on: host, at: Date(timeIntervalSince1970: 200))
    cache.flush()
    await cacheGate.waitUntilEntered()

    let discardingCache = Task.detached { cache.discard() }
    while !cache.isDiscarded { await Task.yield() }
    cacheGate.release()
    await discardingCache.value
    #expect(!FileManager.default.fileExists(atPath: cacheFolder.path))
    #expect(cacheWrites.withLock { $0 } == 1)

    let draftGate = SyncGate()
    defer { draftGate.release() }
    let draftWrites = Mutex(0)
    let draftsFolder = base.appending(path: "drafts", directoryHint: .isDirectory)
    let drafts = DraftStore(
      folder: draftsFolder, delay: 60,
      beforeWrite: { _ in
        let count = draftWrites.withLock { n -> Int in
          n += 1
          return n
        }
        if count == 1 { draftGate.pause() }
      },
      schedule: nil)
    drafts.save(SessionDraft(text: "First draft"), for: "s1", on: host)
    drafts.save(SessionDraft(text: "Second draft"), for: "s2", on: host)
    drafts.flush()
    await draftGate.waitUntilEntered()

    let discardingDrafts = Task.detached { drafts.discard() }
    while !drafts.isDiscarded { await Task.yield() }
    draftGate.release()
    await discardingDrafts.value
    // Calling `flushAndWait()` after `discard()` returns immediately without hanging or writing.
    await drafts.flushAndWait()
    #expect(!FileManager.default.fileExists(atPath: draftsFolder.path))
    #expect(draftWrites.withLock { $0 } == 1)
  }

  @MainActor
  private final class LiveThreadHolder {
    var state: ThreadState
    init(_ state: ThreadState) { self.state = state }
  }

  @MainActor
  @Test func switchingServerWithoutRemovingStillWritesPendingCaches() async throws {
    let base = FileManager.default.temporaryDirectory.appending(path: "company-switch-\(UUID())")
    defer { try? FileManager.default.removeItem(at: base) }
    let (_, company, _) = try companyScope(under: base)
    let scope = company.storageScope
    try scope.ensurePrivateDirectories(base: base)

    let cacheFolder = scope.deviceCacheFolder(base: base)
    let draftsFolder = scope.draftsFolder(base: base)
    let cache = DeviceCache(folder: cacheFolder, delay: 60, longestWait: 60)
    let drafts = DraftStore(folder: draftsFolder, delay: 60)
    let lists = CachedLists(
      savedAt: .now, sessions: [try listedSession("s1")], projects: [], agents: [], agentOptions: [])
    cache.save(lists, for: host)
    var holder: LiveThreadHolder? = LiveThreadHolder(try thread("s1", text: "Kept on switch"))
    cache.save(threadOf: "s1", on: host) { [weak holder] in holder?.state }
    drafts.save(SessionDraft(text: "Keep this draft"), for: "s1", on: host)

    // Simulate switching servers without removing: settle live closures before dropping models, then flush.
    cache.settleAll()
    holder = nil
    cache.flush()
    await drafts.flushAndWait()
    cache.waitForQueue()

    let reloadedCache = DeviceCache(folder: cacheFolder)
    let reloadedDrafts = DraftStore(folder: draftsFolder)
    #expect(reloadedCache.lists(host)?.sessions.map(\.id) == ["s1"])
    #expect(text("s1", in: reloadedCache) == "Kept on switch")
    #expect(reloadedDrafts.draft("s1", on: host)?.text == "Keep this draft")
  }
}
