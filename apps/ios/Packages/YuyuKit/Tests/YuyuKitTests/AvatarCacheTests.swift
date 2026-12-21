import CoreGraphics
import Foundation
import ImageIO
import Synchronization
import Testing
import UniformTypeIdentifiers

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

private func makeSolidPNG(width: Int, height: Int) throws -> Data {
  let colorSpace = CGColorSpaceCreateDeviceRGB()
  guard
    let ctx = CGContext(
      data: nil,
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: width * 4,
      space: colorSpace,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  else {
    throw CancellationError()
  }
  ctx.setFillColor(red: 0.9, green: 0.4, blue: 0.2, alpha: 1)
  ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
  guard let cgImage = ctx.makeImage() else { throw CancellationError() }
  let data = NSMutableData()
  guard
    let dest = CGImageDestinationCreateWithData(
      data as CFMutableData, UTType.png.identifier as CFString, 1, nil)
  else {
    throw CancellationError()
  }
  CGImageDestinationAddImage(dest, cgImage, nil)
  guard CGImageDestinationFinalize(dest) else { throw CancellationError() }
  return data as Data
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

  @Test func phaseNeverDecodesOnCallerThreadAndDiskHydratesInBackgroundWithMemoryWarningClear() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let url = try #require(URL(string: "https://example.com/avatars/cold.png"))
    let key = AvatarKey.account(id: "acct_cold", url: url)
    let bytes = Data("persisted-avatar-bytes".utf8)

    let firstSession = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let firstPhase = await firstSession.load(for: key) { .image(bytes) }
    #expect(firstPhase == .ready(bytes))
    await firstSession.flushDiskOperations()

    // Simulate a fresh app launch with an empty memory cache pointing at the same disk directory.
    let decodeCalls = Counter()
    let secondSession = AvatarCache<Data>(
      folder: dir,
      now: clock.read,
      decode: { data, _ in
        decodeCalls.increment()
        return data
      })
    let fetches = Counter()

    // Pure in-memory phase(for:) must never touch disk or invoke decode synchronously.
    #expect(secondSession.phase(for: key) == .loading)
    #expect(decodeCalls.value == 0)

    // Background load hydrates & decodes from disk off the caller thread with zero network fetch.
    let hydrated = await secondSession.load(for: key) {
      fetches.increment()
      return .image(Data("network-should-not-run".utf8))
    }
    #expect(hydrated == .ready(bytes))
    #expect(fetches.value == 0)
    #expect(decodeCalls.value == 1)
    #expect(secondSession.phase(for: key) == .ready(bytes))

    // Memory warning clears decoded in-memory entries while keeping disk files intact.
    secondSession.clearMemory()
    #expect(secondSession.phase(for: key) == .loading)
    #expect(secondSession.needsLoad(for: key))

    let rehydrated = await secondSession.load(for: key) {
      fetches.increment()
      return .image(Data("network-still-should-not-run".utf8))
    }
    #expect(rehydrated == .ready(bytes))
    #expect(fetches.value == 0)
    #expect(decodeCalls.value == 2)
  }

  @Test func imageDecoderDownsamplesLargePicturesAndPreservesSmallOnes() throws {
    let largePNG = try makeSolidPNG(width: 1024, height: 768)
    let smallPNG = try makeSolidPNG(width: 64, height: 64)

    let downsampled = try #require(AvatarImageDecoder.decodeThumbnail(from: largePNG, maxPixelSize: 256))
    #expect(downsampled.width <= 256)
    #expect(downsampled.height <= 256)
    #expect(downsampled.width == 256)
    #expect(downsampled.height == 192)

    // Smaller images must not be upscaled past their natural pixel dimensions.
    let preserved = try #require(AvatarImageDecoder.decodeThumbnail(from: smallPNG, maxPixelSize: 256))
    #expect(preserved.width == 64)
    #expect(preserved.height == 64)

    // targetPixelSize scales to display size in 64 px buckets and caps zoomed crops at maxZoomedPixelSize.
    #expect(AvatarImageDecoder.targetPixelSize(displayPoints: 20, displayScale: 3) == 64)
    #expect(AvatarImageDecoder.targetPixelSize(displayPoints: 36, displayScale: 3) == 128)
    #expect(AvatarImageDecoder.targetPixelSize(displayPoints: 56, displayScale: 3) == 192)
    #expect(AvatarImageDecoder.targetPixelSize(displayPoints: 76, displayScale: 3) == 256)
    #expect(AvatarImageDecoder.targetPixelSize(displayPoints: 84, displayScale: 3, cropScale: 4) == 512)
  }

  @Test func largerDisplaySizeUpgradesFromDiskWithoutNetworkOrPlaceholder() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let fetches = Counter()
    let decodedSizes = Mutex<[Int]>([])
    let cache = AvatarCache<Int>(
      folder: dir,
      now: clock.read,
      decode: { _, maxPixelSize in
        decodedSizes.withLock { $0.append(maxPixelSize) }
        return maxPixelSize
      })
    let key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.png", version: "100")
    let raw = Data("full-resolution-bot-photo".utf8)

    #expect(
      await cache.load(for: key, maxPixelSize: 128) {
        fetches.increment()
        return .image(raw)
      } == .ready(128))
    #expect(fetches.value == 1)

    // Opening a larger tile still renders the 128 px image immediately (no placeholder) while
    // re-decoding from disk at 256 px without hitting the network.
    #expect(cache.phase(for: key) == .ready(128))
    #expect(cache.needsLoad(for: key, maxPixelSize: 256))
    #expect(
      await cache.load(for: key, maxPixelSize: 256) {
        fetches.increment()
        return .failure
      } == .ready(256))
    #expect(fetches.value == 1)
    #expect(decodedSizes.withLock { $0 } == [128, 256])
  }

  @MainActor
  @Test func decodeNeverRunsOnMainThreadForLoadHydrationOrStore() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let mainThreadDecodes = Counter()
    let totalDecodes = Counter()
    let makeCache = {
      AvatarCache<Data>(
        folder: dir,
        now: clock.read,
        decode: { data, _ in
          totalDecodes.increment()
          if Thread.isMainThread { mainThreadDecodes.increment() }
          return data
        })
    }

    let url = try #require(URL(string: "https://example.com/avatars/main-check.png"))
    let key = AvatarKey.account(id: "acct_main", url: url)
    let bytes = Data("off-main-png".utf8)

    let first = makeCache()
    #expect(await first.load(for: key) { .image(bytes) } == .ready(bytes))
    await first.flushDiskOperations()

    let second = makeCache()
    #expect(second.phase(for: key) == .loading)
    #expect(await second.load(for: key) { .failure } == .ready(bytes))

    let botKey = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.png", version: "2")
    #expect(await second.store(bytes, for: botKey) == bytes)
    await second.flushDiskOperations()

    #expect(totalDecodes.value == 3)
    #expect(mainThreadDecodes.value == 0)
  }

  @Test func storeDecodesOffMainAndPersistsOnBackgroundDiskQueue() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let seenPixelSize = Mutex<Int?>(nil)
    let cache = AvatarCache<Data>(
      folder: dir,
      now: clock.read,
      decode: { data, maxPixelSize in
        seenPixelSize.withLock { $0 = maxPixelSize }
        return data
      })
    let key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.png", version: "1000")
    let bytes = Data("uploaded-bot-png".utf8)

    let stored = await cache.store(bytes, for: key, maxPixelSize: 384)
    #expect(stored == bytes)
    #expect(seenPixelSize.withLock { $0 } == 384)
    #expect(cache.phase(for: key) == .ready(bytes))

    await cache.flushDiskOperations()

    let reopened = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let fetches = Counter()
    let hydrated = await reopened.load(for: key) {
      fetches.increment()
      return .failure
    }
    #expect(hydrated == .ready(bytes))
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
    await cache.flushDiskOperations()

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
    await cache.flushDiskOperations()

    let coldRestart = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let fetches = Counter()
    #expect(
      await coldRestart.load(for: key) {
        fetches.increment()
        return .missing
      } == .empty)
    #expect(fetches.value == 1)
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

  @Test func accountKeyResolutionNeverFallsBackToRemoteNamespace() throws {
    let url = try #require(URL(string: "https://example.com/api/v1/account/avatar"))
    let otherURL = try #require(URL(string: "https://example.com/api/v1/account/other"))

    // Non-remote (account) avatars must NEVER fall back to .remote(url) when account context is missing or mismatched.
    #expect(AvatarKey.resolve(url: url, remote: false) == nil)
    #expect(AvatarKey.resolve(url: url, accountId: "", remote: false) == nil)
    #expect(
      AvatarKey.resolve(url: url, signedInAccountId: "acct_a", signedInAvatarURL: otherURL, remote: false) == nil)
    #expect(AvatarKey.resolve(url: url, signedInAccountId: "", signedInAvatarURL: url, remote: false) == nil)

    // Matching signed-in account or explicit accountId resolves into the partitioned account namespace.
    #expect(
      AvatarKey.resolve(url: url, signedInAccountId: "acct_a", signedInAvatarURL: url, remote: false)
        == .account(id: "acct_a", url: url))
    #expect(
      AvatarKey.resolve(url: url, accountId: "acct_explicit", remote: false) == .account(id: "acct_explicit", url: url))

    // Only explicit remote == true resolves into the public .remote namespace.
    #expect(AvatarKey.resolve(url: url, remote: true) == .remote(url))
    #expect(AvatarKey.resolve(url: nil, remote: true) == nil)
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
    await cache.flushDiskOperations()

    // Account B with the exact same URL must NOT hit Account A's memory or disk cache.
    #expect(cache.phase(for: keyB) == .loading)
    let fetchesB = Counter()
    #expect(
      await cache.load(for: keyB) {
        fetchesB.increment()
        return .image(bobBytes)
      } == .ready(bobBytes))
    #expect(fetchesB.value == 1)
    await cache.flushDiskOperations()

    // After a cold restart, both accounts still stay isolated on disk.
    let reopened = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    #expect(await reopened.load(for: keyA) { .failure } == .ready(aliceBytes))
    #expect(await reopened.load(for: keyB) { .failure } == .ready(bobBytes))
  }

  @Test func forgetAccountEvictsAccountAndRemoteEntriesInMemoryDiskAndInFlight() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let cache = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let url = try #require(URL(string: "https://example.com/avatar.png"))
    let remoteURL = try #require(URL(string: "https://avatars.githubusercontent.com/u/1?v=4"))
    let keyA = AvatarKey.account(id: "acct_a", url: url)
    let keyB = AvatarKey.account(id: "acct_b", url: url)
    let remoteKey = AvatarKey.remote(remoteURL)
    let botKey = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.png", version: "100")

    let bytesA = Data("a-bytes".utf8)
    let bytesB = Data("b-bytes".utf8)
    let bytesRemote = Data("remote-bytes".utf8)
    let bytesBot = Data("bot-bytes".utf8)

    #expect(await cache.load(for: keyA) { .image(bytesA) } == .ready(bytesA))
    #expect(await cache.load(for: keyB) { .image(bytesB) } == .ready(bytesB))
    #expect(await cache.load(for: remoteKey) { .image(bytesRemote) } == .ready(bytesRemote))
    #expect(await cache.load(for: botKey) { .image(bytesBot) } == .ready(bytesBot))
    await cache.flushDiskOperations()

    let forgotten = Set(cache.forgetAccount("acct_a"))
    #expect(forgotten == Set([keyA, remoteKey]))
    #expect(cache.phase(for: keyA) == .loading)
    #expect(cache.phase(for: remoteKey) == .loading)
    #expect(cache.phase(for: keyB) == .ready(bytesB))
    #expect(cache.phase(for: botKey) == .ready(bytesBot))
    await cache.flushDiskOperations()

    // Both acct_a (a-*) AND remote (r-*) files must be gone on disk, while acct_b and bot remain.
    let diskNames = Set((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
    #expect(!diskNames.contains(keyA.diskFileName))
    #expect(!diskNames.contains(remoteKey.diskFileName))
    #expect(!diskNames.contains { $0.hasPrefix(AvatarKey.remoteDiskPrefix) })
    #expect(diskNames.contains(keyB.diskFileName))
    #expect(diskNames.contains(botKey.diskFileName))

    // In-flight fetches for BOTH acct_a and .remote that resolve AFTER forgetAccount must be dropped.
    let inFlightURL = try #require(URL(string: "https://example.com/avatar-inflight.png"))
    let inFlightRemoteURL = try #require(URL(string: "https://avatars.githubusercontent.com/u/2?v=4"))
    let inFlightKeyA = AvatarKey.account(id: "acct_a", url: inFlightURL)
    let inFlightRemoteKey = AvatarKey.remote(inFlightRemoteURL)
    let startedA = AsyncStream<Void>.makeStream()
    let startedRemote = AsyncStream<Void>.makeStream()
    let release = AsyncStream<Void>.makeStream()
    let taskA = Task {
      await cache.load(for: inFlightKeyA) {
        startedA.continuation.yield()
        for await _ in release.stream { break }
        return .image(bytesA)
      }
    }
    let taskRemote = Task {
      await cache.load(for: inFlightRemoteKey) {
        startedRemote.continuation.yield()
        for await _ in release.stream { break }
        return .image(bytesRemote)
      }
    }
    for await _ in startedA.stream { break }
    for await _ in startedRemote.stream { break }
    cache.forgetAccount("acct_a")
    release.continuation.yield()
    release.continuation.finish()
    _ = await taskA.value
    _ = await taskRemote.value

    #expect(cache.phase(for: inFlightKeyA) == .loading)
    #expect(cache.phase(for: inFlightRemoteKey) == .loading)
  }

  @Test func concurrentLoadsDeduplicateToSingleFetch() async throws {
    let cache = AvatarCache<Data>(folder: nil, decode: { $0 })
    let key = AvatarKey.bot(hostId: "host-1", botId: "bot-1", file: "avatar.webp", version: "1")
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

  @Test func botSameFilenameWithUpdatedVersionRefreshesAndForgetBotEvictsAllVersions() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let cache = AvatarCache<Data>(folder: dir, decode: { $0 })
    // Host saves uploaded Bot photos at fixed `avatar.png`; updatedAt differentiates versions.
    let v1Key = AvatarKey.bot(
      hostId: "h1", botId: "b1", file: "avatar.png", version: AvatarKey.botVersion(updatedAt: 1_700_000_001_000))
    let v2Key = AvatarKey.bot(
      hostId: "h1", botId: "b1", file: "avatar.png", version: AvatarKey.botVersion(updatedAt: 1_700_000_002_000))
    let otherBotKey = AvatarKey.bot(
      hostId: "h1", botId: "b2", file: "avatar.png", version: AvatarKey.botVersion(updatedAt: 1_700_000_001_000))

    let v1 = Data("old-avatar-png".utf8)
    let v2 = Data("new-avatar-png".utf8)
    let other = Data("other-bot-png".utf8)

    #expect(await cache.store(v1, for: v1Key) == v1)
    #expect(await cache.store(other, for: otherBotKey) == other)
    await cache.flushDiskOperations()

    #expect(v1Key.diskFileName != v2Key.diskFileName)
    #expect(cache.phase(for: v1Key) == .ready(v1))
    // Same filename with newer updatedAt must NEVER hit the stale v1 entry.
    #expect(cache.phase(for: v2Key) == .loading)

    // refreshBot carries over v1 for stale-while-revalidate, deletes stale v1 disk file, and marks v2 due to load.
    let affected = Set(cache.refreshBot(hostId: "h1", botId: "b1", nextKey: v2Key))
    #expect(affected.contains(v1Key))
    #expect(affected.contains(v2Key))
    #expect(cache.phase(for: v2Key) == .ready(v1))
    #expect(cache.needsLoad(for: v2Key))
    await cache.flushDiskOperations()

    let afterRefreshDisk = Set((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
    #expect(!afterRefreshDisk.contains(v1Key.diskFileName))
    #expect(afterRefreshDisk.contains(otherBotKey.diskFileName))

    // Loading v2 fetches the new bytes and updates seamlessly.
    #expect(await cache.load(for: v2Key) { .image(v2) } == .ready(v2))
    #expect(cache.phase(for: v2Key) == .ready(v2))
    await cache.flushDiskOperations()

    // Deleting the Bot (forgetBot) evicts memory + disk for b1 without touching b2.
    cache.forgetBot(hostId: "h1", botId: "b1")
    await cache.flushDiskOperations()
    #expect(cache.phase(for: v2Key) == .loading)
    #expect(cache.phase(for: otherBotKey) == .ready(other))

    let finalDisk = Set((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
    #expect(!finalDisk.contains(v2Key.diskFileName))
    #expect(finalDisk.contains(otherBotKey.diskFileName))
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

  @Test func gitAuthorURLCacheReturnsSynchronouslyAfterResolveAndClearsOnSignOut() async throws {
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

    let cleared = urlCache.clear()
    #expect(cleared.count == 2)
    #expect(urlCache.state(for: key) == .loading)
    #expect(urlCache.state(for: missingKey) == .loading)
  }
}
