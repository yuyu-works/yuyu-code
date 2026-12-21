import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class MutableClock: Sendable {
  private let current: Mutex<Date>

  init(_ start: Date = Date(timeIntervalSince1970: 1_700_000_000)) {
    current = Mutex(start)
  }

  var now: Date { current.withLock { $0 } }
  var read: @Sendable () -> Date { { [self] in self.now } }

  func advance(by seconds: TimeInterval) {
    current.withLock { $0 = $0.addingTimeInterval(seconds) }
  }
}

private final class Counter: Sendable {
  private let storage = Mutex(0)
  var value: Int { storage.withLock { $0 } }

  @discardableResult
  func increment() -> Int {
    storage.withLock {
      $0 += 1
      return $0
    }
  }
}

private func makeTempFolder() throws -> URL {
  let dir = FileManager.default.temporaryDirectory
    .appending(path: "yuyu-avatar-cache-tests-\(UUID().uuidString)", directoryHint: .isDirectory)
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  return dir
}

@Suite struct AvatarCacheTests {
  @Test func firstLoadStartsLoadingThenReturnsReadySynchronouslyWithNoPlaceholder() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let fetches = Counter()
    let cache = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let url = try #require(URL(string: "https://example.com/avatars/u1.png"))
    let key = AvatarKey.account(id: "acct_1", url: url)
    let bytes = Data("png-bytes-1".utf8)

    // Before first load completes, a neutral placeholder phase (.loading) is shown, never .empty.
    #expect(cache.phase(for: key) == .loading)
    #expect(cache.needsLoad(for: key))

    let loaded = await cache.load(for: key) {
      fetches.increment()
      return .image(bytes)
    }
    #expect(loaded == .ready(bytes))
    #expect(fetches.value == 1)

    // Subsequent synchronous reads (e.g. opening You or Account view) render .ready on frame 1
    // with zero placeholder frame and do not re-fetch while fresh.
    #expect(cache.phase(for: key) == .ready(bytes))
    #expect(!cache.needsLoad(for: key))
    let again = await cache.load(for: key) {
      fetches.increment()
      return .image(Data("should-not-run".utf8))
    }
    #expect(again == .ready(bytes))
    #expect(fetches.value == 1)
  }

  @Test func diskCacheReturnsReadySynchronouslyAcrossColdStartWithNoPlaceholder() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let url = try #require(URL(string: "https://example.com/avatars/cold.png"))
    let key = AvatarKey.account(id: "acct_cold", url: url)
    let bytes = Data("persisted-avatar-bytes".utf8)

    let firstSession = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let firstPhase = await firstSession.load(for: key) { .image(bytes) }
    #expect(firstPhase == .ready(bytes))

    // Simulate a fresh app launch with an empty memory cache pointing at the same disk directory.
    let secondSession = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let fetches = Counter()

    // First synchronous read hits disk immediately -> .ready, never .loading or .empty.
    #expect(secondSession.phase(for: key) == .ready(bytes))
    #expect(!secondSession.needsLoad(for: key))

    let afterLoad = await secondSession.load(for: key) {
      fetches.increment()
      return .image(Data("network-should-not-run".utf8))
    }
    #expect(afterLoad == .ready(bytes))
    #expect(fetches.value == 0)
  }

  @Test func staleWhileRevalidateKeepsPictureOnOfflineErrorAndEvictsOn404() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let cache = AvatarCache<Data>(
      folder: dir, refreshInterval: 60, missBackoff: 600, failureBackoff: 30, now: clock.read, decode: { $0 })
    let url = try #require(URL(string: "https://example.com/avatars/refresh.png"))
    let key = AvatarKey.account(id: "acct_refresh", url: url)
    let v1 = Data("avatar-v1".utf8)
    let v2 = Data("avatar-v2".utf8)

    #expect(await cache.load(for: key) { .image(v1) } == .ready(v1))

    // After refreshInterval elapses, synchronous read STILL returns v1 (no flash to placeholder).
    clock.advance(by: 61)
    #expect(cache.phase(for: key) == .ready(v1))
    #expect(cache.needsLoad(for: key))

    // Transient network failure keeps showing v1.
    #expect(await cache.load(for: key) { .failure } == .ready(v1))
    #expect(cache.phase(for: key) == .ready(v1))

    // After failure backoff, a successful refresh replaces v1 with v2 seamlessly.
    clock.advance(by: 31)
    #expect(await cache.load(for: key) { .image(v2) } == .ready(v2))
    #expect(cache.phase(for: key) == .ready(v2))

    // After refreshInterval, HTTP 404 (.missing) clears memory + disk and falls back to .empty.
    clock.advance(by: 61)
    #expect(await cache.load(for: key) { .missing } == .empty)
    #expect(cache.phase(for: key) == .empty)

    let coldRestart = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    #expect(coldRestart.phase(for: key) == .loading)
  }

  @Test func firstLoadFailureFallsBackToEmptyAndBacksOffWithoutSkeletonLoop() async throws {
    let clock = MutableClock()
    let fetches = Counter()
    let cache = AvatarCache<Data>(
      folder: nil, missBackoff: 600, failureBackoff: 30, now: clock.read, decode: { $0 })
    let url = try #require(URL(string: "https://example.com/avatars/missing.png"))
    let key = AvatarKey.remote(url)

    #expect(cache.phase(for: key) == .loading)
    #expect(
      await cache.load(for: key) {
        fetches.increment()
        return .missing
      } == .empty)
    #expect(cache.phase(for: key) == .empty)
    #expect(!cache.needsLoad(for: key))

    // Within backoff, load does not re-hit the network.
    clock.advance(by: 100)
    #expect(
      await cache.load(for: key) {
        fetches.increment()
        return .image(Data("late".utf8))
      } == .empty)
    #expect(fetches.value == 1)

    // Even after backoff expires, synchronous phase stays .empty until a retry succeeds.
    clock.advance(by: 600)
    #expect(cache.phase(for: key) == .empty)
    #expect(cache.needsLoad(for: key))

    let recovered = Data("recovered-bytes".utf8)
    #expect(
      await cache.load(for: key) {
        fetches.increment()
        return .image(recovered)
      } == .ready(recovered))
    #expect(fetches.value == 2)
    #expect(cache.phase(for: key) == .ready(recovered))
  }

  @Test func accountPartitioningPreventsCrossAccountLeakWithSameURL() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let cache = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let sharedURL = try #require(URL(string: "https://example.com/api/v1/account/avatar"))
    let keyA = AvatarKey.account(id: "acct_alice", url: sharedURL)
    let keyB = AvatarKey.account(id: "acct_bob", url: sharedURL)
    let aliceBytes = Data("alice-photo".utf8)
    let bobBytes = Data("bob-photo".utf8)

    #expect(await cache.load(for: keyA) { .image(aliceBytes) } == .ready(aliceBytes))

    // Account B with the exact same URL must NOT hit Account A's memory or disk cache.
    #expect(cache.phase(for: keyB) == .loading)
    #expect(await cache.load(for: keyB) { .image(bobBytes) } == .ready(bobBytes))
    #expect(cache.phase(for: keyA) == .ready(aliceBytes))
    #expect(cache.phase(for: keyB) == .ready(bobBytes))

    // After a cold restart, both accounts still stay isolated on disk.
    let reopened = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    #expect(reopened.phase(for: keyA) == .ready(aliceBytes))
    #expect(reopened.phase(for: keyB) == .ready(bobBytes))
  }

  @Test func forgetAccountEvictsMemoryDiskAndInFlightLoadsWithoutAffectingOtherAccounts() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let cache = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let url = try #require(URL(string: "https://example.com/avatar.png"))
    let keyA = AvatarKey.account(id: "acct_a", url: url)
    let keyB = AvatarKey.account(id: "acct_b", url: url)
    let remoteKey = AvatarKey.remote(url)

    let bytesA = Data("a-bytes".utf8)
    let bytesB = Data("b-bytes".utf8)
    let bytesRemote = Data("remote-bytes".utf8)

    #expect(await cache.load(for: keyA) { .image(bytesA) } == .ready(bytesA))
    #expect(await cache.load(for: keyB) { .image(bytesB) } == .ready(bytesB))
    #expect(await cache.load(for: remoteKey) { .image(bytesRemote) } == .ready(bytesRemote))

    let forgotten = cache.forgetAccount("acct_a")
    #expect(forgotten == [keyA])
    #expect(cache.phase(for: keyA) == .loading)
    #expect(cache.phase(for: keyB) == .ready(bytesB))
    #expect(cache.phase(for: remoteKey) == .ready(bytesRemote))

    // Disk file for acct_a must also be gone on a fresh cache instance.
    let cold = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    #expect(cold.phase(for: keyA) == .loading)
    #expect(cold.phase(for: keyB) == .ready(bytesB))

    // An in-flight fetch for acct_a that resolves AFTER forgetAccount must not repopulate cache.
    let started = AsyncStream<Void>.makeStream()
    let release = AsyncStream<Void>.makeStream()
    let inFlightTask = Task {
      await cache.load(for: keyA) {
        started.continuation.yield()
        for await _ in release.stream { break }
        return .image(bytesA)
      }
    }
    for await _ in started.stream { break }
    cache.forgetAccount("acct_a")
    release.continuation.yield()
    release.continuation.finish()
    _ = await inFlightTask.value

    #expect(cache.phase(for: keyA) == .loading)
  }

  @Test func concurrentLoadsDeduplicateToSingleFetch() async throws {
    let cache = AvatarCache<Data>(folder: nil, decode: { $0 })
    let key = AvatarKey.bot(hostId: "host-1", botId: "bot-1", file: "avatar.webp")
    let fetches = Counter()
    let bytes = Data("bot-photo".utf8)
    let started = AsyncStream<Void>.makeStream()
    let release = AsyncStream<Void>.makeStream()

    let task1 = Task {
      await cache.load(for: key) {
        fetches.increment()
        started.continuation.yield()
        for await _ in release.stream { break }
        return .image(bytes)
      }
    }
    for await _ in started.stream { break }

    let task2 = Task {
      await cache.load(for: key) {
        fetches.increment()
        return .image(Data("duplicate".utf8))
      }
    }

    // Wait deterministically until task2 attaches to task1's in-flight fetch before releasing.
    while cache.inFlightJoinCount == 0 {
      await Task.yield()
    }
    release.continuation.yield()
    release.continuation.finish()

    let p1 = await task1.value
    let p2 = await task2.value
    #expect(p1 == .ready(bytes))
    #expect(p2 == .ready(bytes))
    #expect(fetches.value == 1)
  }

  @Test func botPhotoStoreVersionIsolationAndForgetBot() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let cache = AvatarCache<Data>(folder: dir, decode: { $0 })
    let v1Key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "v1.webp")
    let v2Key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "v2.webp")
    let otherBotKey = AvatarKey.bot(hostId: "h1", botId: "b2", file: "v1.webp")

    let v1 = Data("v1".utf8)
    let v2 = Data("v2".utf8)
    let other = Data("other".utf8)

    #expect(cache.store(v1, for: v1Key) == v1)
    #expect(cache.store(other, for: otherBotKey) == other)
    #expect(cache.phase(for: v1Key) == .ready(v1))
    // A new filename never serves the old cached photo.
    #expect(cache.phase(for: v2Key) == .loading)

    cache.forgetBot(hostId: "h1", botId: "b1")
    #expect(cache.store(v2, for: v2Key) == v2)
    #expect(cache.phase(for: v1Key) == .loading)
    #expect(cache.phase(for: v2Key) == .ready(v2))
    #expect(cache.phase(for: otherBotKey) == .ready(other))

    // Verify cold start only finds v2 and otherBot, not evicted v1.
    let reopened = AvatarCache<Data>(folder: dir, decode: { $0 })
    #expect(reopened.phase(for: v1Key) == .loading)
    #expect(reopened.phase(for: v2Key) == .ready(v2))
    #expect(reopened.phase(for: otherBotKey) == .ready(other))
  }

  @Test func dataURLImageDataParsesValidBitmapsAndRejectsSvgOrMalformed() {
    let raw = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A])
    let valid = "data:image/png;base64,\(raw.base64EncodedString())"
    #expect(AvatarCache<Data>.dataURLImageData(from: valid) == raw)

    let svg = "data:image/svg+xml;base64,\(Data("<svg/>".utf8).base64EncodedString())"
    #expect(AvatarCache<Data>.dataURLImageData(from: svg) == nil)
    #expect(AvatarCache<Data>.dataURLImageData(from: "data:text/plain;base64,aGk=") == nil)
    #expect(AvatarCache<Data>.dataURLImageData(from: "data:image/png,not-base64") == nil)
    #expect(AvatarCache<Data>.dataURLImageData(from: valid, maxBytes: 2) == nil)
  }

  @Test func redirectGuardRefusesHttpsDowngradeAndNonHttpSchemes() throws {
    let https = try #require(URL(string: "https://github.com/octocat.png"))
    let httpsTarget = try #require(URL(string: "https://avatars.githubusercontent.com/u/1?v=4"))
    let httpTarget = try #require(URL(string: "http://avatars.githubusercontent.com/u/1"))
    let fileTarget = try #require(URL(string: "file:///etc/passwd"))

    #expect(AvatarRedirectGuard.isAllowedRedirect(from: https, to: httpsTarget))
    #expect(!AvatarRedirectGuard.isAllowedRedirect(from: https, to: httpTarget))
    #expect(!AvatarRedirectGuard.isAllowedRedirect(from: https, to: fileTarget))
    #expect(AvatarRedirectGuard.isAllowedRedirect(from: httpTarget, to: httpsTarget))
  }

  @Test func gitAuthorURLCacheReturnsSynchronouslyAfterResolveAndHandlesMissing() async throws {
    let clock = MutableClock()
    let calls = Counter()
    let urlCache = GitAvatarURLCache(entryTTL: 600, failureBackoff: 30, now: clock.read)
    let key = GitAuthorKey(hostId: "host-1", login: "Octocat")
    let sameLoginDifferentCase = GitAuthorKey(hostId: "host-1", login: "octocat")
    let expectedURL = try #require(URL(string: "https://avatars.githubusercontent.com/u/583231?v=4"))

    #expect(urlCache.state(for: key) == .loading)

    let resolved = await urlCache.resolve(for: key) {
      calls.increment()
      return expectedURL.absoluteString
    }
    #expect(resolved == .url(expectedURL))
    #expect(calls.value == 1)

    // Synchronous read hits immediately on sheet reopen (case-insensitive login).
    #expect(urlCache.state(for: sameLoginDifferentCase) == .url(expectedURL))
    #expect(
      await urlCache.resolve(for: sameLoginDifferentCase) {
        calls.increment()
        return nil
      } == .url(expectedURL))
    #expect(calls.value == 1)

    // Missing / unsupported host caches .missing and avoids skeleton on reopen.
    let missingKey = GitAuthorKey(hostId: "host-old", login: "someone")
    #expect(urlCache.state(for: missingKey) == .loading)
    struct Unsupported: Error {}
    #expect(
      await urlCache.resolve(for: missingKey) {
        calls.increment()
        throw Unsupported()
      } == .missing)
    #expect(urlCache.state(for: missingKey) == .missing)

    urlCache.forgetHost("host-1")
    #expect(urlCache.state(for: key) == .loading)
  }
}
