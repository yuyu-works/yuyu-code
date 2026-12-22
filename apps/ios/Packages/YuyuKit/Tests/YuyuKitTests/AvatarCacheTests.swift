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

  @Test func offlineDiskHydrationWorksWithoutFetchOrFailureBackoff() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let cachedKey = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.png", version: "100")
    let missingKey = AvatarKey.bot(hostId: "h1", botId: "b2", file: "avatar.png", version: "100")
    let bytes = Data("cached-bot-photo".utf8)
    let fetchedBytes = Data("fetched-after-connect".utf8)

    let firstSession = AvatarCache<Data>(folder: dir, refreshInterval: 60, now: clock.read, decode: { $0 })
    #expect(await firstSession.store(bytes, for: cachedKey) == bytes)
    await firstSession.flushDiskOperations()

    // Even after refreshInterval expires (stale disk file), an offline cold launch (canFetch: false)
    // must still hydrate the cached Bot photo from disk without calling fetch or recording failures.
    clock.advance(by: 120)
    let offlineSession = AvatarCache<Data>(folder: dir, refreshInterval: 60, now: clock.read, decode: { $0 })
    let fetches = Counter()
    #expect(offlineSession.phase(for: cachedKey) == .loading)
    #expect(!offlineSession.isKnownDiskMiss(for: cachedKey))
    #expect(offlineSession.needsLoad(for: cachedKey, canFetch: false))

    let hydrated = await offlineSession.load(for: cachedKey, canFetch: false) {
      fetches.increment()
      return .failure
    }
    #expect(hydrated == .ready(bytes))
    #expect(offlineSession.phase(for: cachedKey) == .ready(bytes))
    #expect(fetches.value == 0)
    #expect(offlineSession.failureCount == 0)
    #expect(!offlineSession.isKnownDiskMiss(for: cachedKey))

    // For a Bot photo absent from disk, canFetch: false settles as a known disk miss without
    // calling fetch or writing a 30 s failure backoff.
    let miss = await offlineSession.load(for: missingKey, canFetch: false) {
      fetches.increment()
      return .failure
    }
    #expect(miss == .loading)
    #expect(fetches.value == 0)
    #expect(offlineSession.failureCount == 0)
    #expect(offlineSession.isKnownDiskMiss(for: missingKey))
    #expect(!offlineSession.needsLoad(for: missingKey, canFetch: false))

    // Once the host connects (canFetch: true), the previously missed key fetches immediately.
    #expect(offlineSession.needsLoad(for: missingKey, canFetch: true))
    let loaded = await offlineSession.load(for: missingKey, canFetch: true) {
      fetches.increment()
      return .image(fetchedBytes)
    }
    #expect(loaded == .ready(fetchedBytes))
    #expect(fetches.value == 1)
    #expect(!offlineSession.isKnownDiskMiss(for: missingKey))
  }

  @Test func lockOrderedDiskQueuePreventsWriteAfterDeleteAndStaleRemovalAfterStore() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let cache = AvatarCache<Data>(folder: dir, now: clock.read, decode: { $0 })
    let botKey = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.png", version: "100")
    let acctKey = AvatarKey.account(id: "acct_race", url: try #require(URL(string: "https://example.com/a.png")))
    let staleKey = AvatarKey.bot(hostId: "h1", botId: "b2", file: "avatar.png", version: "200")
    let bytes = Data("payload-v1".utf8)
    let newerBytes = Data("payload-v2".utf8)

    // 1. Start acctKey's load so disk hydration finishes before pausing diskQueue, then pause
    //    diskQueue while store + finishLoad enqueue writes and forgetBot / forgetAccount run:
    //    stale writes must be skipped on token mismatch and neither file may appear on disk.
    let fetchStarted = AsyncStream<Void>.makeStream()
    let fetchRelease = AsyncStream<Void>.makeStream()
    let loadAcct = Task {
      await cache.load(for: acctKey) {
        fetchStarted.continuation.yield()
        for await _ in fetchRelease.stream { break }
        return .image(bytes)
      }
    }
    for await _ in fetchStarted.stream { break }

    let gate1 = DispatchSemaphore(value: 0)
    let entered1 = AsyncStream<Void>.makeStream()
    defer { gate1.signal() }
    cache.enqueueDiskBarrierForTesting {
      entered1.continuation.yield()
      gate1.wait()
    }
    for await _ in entered1.stream { break }

    fetchRelease.continuation.yield()
    fetchRelease.continuation.finish()
    #expect(await loadAcct.value == .ready(bytes))
    #expect(await cache.store(bytes, for: botKey) == bytes)
    cache.forgetBot(hostId: "h1", botId: "b1")
    cache.forgetAccount("acct_race")
    gate1.signal()
    await cache.flushDiskOperations()

    let afterDeleteNames = Set((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
    #expect(!afterDeleteNames.contains(botKey.diskFileName))
    #expect(!afterDeleteNames.contains(acctKey.diskFileName))
    #expect(cache.skippedStaleDiskOpsCount >= 2)

    // 2. Stale 404 removal queued before a newer store must skip on token mismatch and leave the
    //    newer store's file intact on disk.
    #expect(await cache.store(bytes, for: staleKey) == bytes)
    await cache.flushDiskOperations()
    clock.advance(by: 700)
    let skippedBefore = cache.skippedStaleDiskOpsCount

    let gate2 = DispatchSemaphore(value: 0)
    let entered2 = AsyncStream<Void>.makeStream()
    defer { gate2.signal() }
    cache.enqueueDiskBarrierForTesting {
      entered2.continuation.yield()
      gate2.wait()
    }
    for await _ in entered2.stream { break }

    // 404 enqueues a guarded disk removal with the older token, then store commits newerBytes.
    #expect(await cache.load(for: staleKey) { .missing } == .empty)
    #expect(await cache.store(newerBytes, for: staleKey) == newerBytes)
    gate2.signal()
    await cache.flushDiskOperations()

    let onDisk = try Data(contentsOf: dir.appending(path: staleKey.diskFileName))
    #expect(onDisk == newerBytes)
    #expect(cache.skippedStaleDiskOpsCount == skippedBefore + 1)
  }

  @Test func concurrentLargerLoadUpgradesSingleInFlightWithoutDuplicateFetchOrDowngrade() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let fetches = Counter()
    let decodedSizes = Mutex<[Int]>([])
    let cache = AvatarCache<Int>(
      folder: dir,
      decode: { _, maxPixelSize in
        decodedSizes.withLock { $0.append(maxPixelSize) }
        return maxPixelSize
      })
    let url = try #require(URL(string: "https://example.com/avatars/upgrade-inflight.png"))
    let key = AvatarKey.account(id: "acct_u", url: url)
    let raw = Data("shared-avatar-bytes".utf8)
    let started = AsyncStream<Void>.makeStream()
    let release = AsyncStream<Void>.makeStream()

    let smallTask = Task {
      await cache.load(for: key, maxPixelSize: 64) {
        fetches.increment()
        started.continuation.yield()
        for await _ in release.stream { break }
        return .image(raw)
      }
    }
    for await _ in started.stream { break }

    let largeTask = Task {
      await cache.load(for: key, maxPixelSize: 256) {
        fetches.increment()
        return .failure
      }
    }
    while cache.inFlightJoinCount == 0 {
      await Task.yield()
    }
    release.continuation.yield()
    release.continuation.finish()

    let smallPhase = await smallTask.value
    let largePhase = await largeTask.value
    #expect(fetches.value == 1)
    #expect(smallPhase == .ready(256))
    #expect(largePhase == .ready(256))
    #expect(cache.phase(for: key) == .ready(256))
    #expect(cache.failureCount == 0)
    #expect(decodedSizes.withLock { $0 } == [256])
  }

  @Test func storeBotPrunesOlderSiblingFilesAndSurvivesConcurrentRefreshButYieldsToForgetBot() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let v1Key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.png", version: "1000")
    let v2Key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.jpg", version: "2000")
    let v3Key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.jpg", version: "3000")
    let v4Key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.jpg", version: "4000")
    let v1 = Data("v1-png".utf8)
    let v2 = Data("v2-jpg".utf8)
    let v3 = Data("v3-jpg".utf8)
    let v4 = Data("v4-jpg".utf8)

    let decodeGate = Mutex<(entered: AsyncStream<Void>.Continuation, release: DispatchSemaphore)?>(nil)
    let cache = AvatarCache<Data>(
      folder: dir,
      decode: { data, _ in
        if let gate = decodeGate.withLock({ $0 }) {
          gate.entered.yield()
          gate.release.wait()
        }
        return data
      })

    #expect(await cache.store(v1, for: v1Key) == v1)
    await cache.flushDiskOperations()
    #expect(FileManager.default.fileExists(atPath: dir.appending(path: v1Key.diskFileName).path))

    // Storing v2 with pruneSiblingBotVersions removes older sibling v1 memory + disk file cleanly.
    #expect(await cache.store(v2, for: v2Key, pruneSiblingBotVersions: true) == v2)
    await cache.flushDiskOperations()
    #expect(cache.phase(for: v1Key) == .loading)
    #expect(cache.phase(for: v2Key) == .ready(v2))
    #expect(!FileManager.default.fileExists(atPath: dir.appending(path: v1Key.diskFileName).path))
    #expect(FileManager.default.fileExists(atPath: dir.appending(path: v2Key.diskFileName).path))

    // Concurrent WebSocket bot.changed -> refreshBot(nextKey: v3Key) arriving mid-decode must NOT
    // discard uploadBotAvatar's decoded v3 upload, and v2 stays visible until v3 commits.
    let entered3 = AsyncStream<Void>.makeStream()
    let release3 = DispatchSemaphore(value: 0)
    defer { release3.signal() }
    decodeGate.withLock { $0 = (entered3.continuation, release3) }
    let storeV3 = Task {
      await cache.store(v3, for: v3Key, pruneSiblingBotVersions: true)
    }
    for await _ in entered3.stream { break }
    cache.refreshBot(hostId: "h1", botId: "b1", nextKey: v3Key)
    #expect(cache.phase(for: v3Key) == .ready(v2))
    decodeGate.withLock { $0 = nil }
    release3.signal()

    #expect(await storeV3.value == v3)
    #expect(cache.phase(for: v3Key) == .ready(v3))
    #expect(cache.hasFreshMemoryImage(for: v3Key))
    await cache.flushDiskOperations()
    #expect(!FileManager.default.fileExists(atPath: dir.appending(path: v2Key.diskFileName).path))
    #expect(FileManager.default.fileExists(atPath: dir.appending(path: v3Key.diskFileName).path))

    // Concurrent bot.removed -> forgetBot arriving mid-decode MUST reject the upload completely.
    let entered4 = AsyncStream<Void>.makeStream()
    let release4 = DispatchSemaphore(value: 0)
    defer { release4.signal() }
    decodeGate.withLock { $0 = (entered4.continuation, release4) }
    let storeV4 = Task {
      await cache.store(v4, for: v4Key, pruneSiblingBotVersions: true)
    }
    for await _ in entered4.stream { break }
    cache.forgetBot(hostId: "h1", botId: "b1")
    decodeGate.withLock { $0 = nil }
    release4.signal()

    #expect(await storeV4.value == nil)
    #expect(cache.phase(for: v4Key) == .loading)
    await cache.flushDiskOperations()
    let remaining = Set((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
    #expect(remaining.isEmpty)
  }

  @Test func sizeUpgradeFromDiskRespectsOfflineFailureBackoff() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let fetches = Counter()
    let cache = AvatarCache<Int>(
      folder: dir,
      refreshInterval: 60,
      failureBackoff: 30,
      now: clock.read,
      decode: { _, size in size })
    let key = AvatarKey.bot(hostId: "h1", botId: "b1", file: "avatar.png", version: "1")
    let raw = Data("photo-bytes".utf8)

    #expect(
      await cache.load(for: key, maxPixelSize: 128) {
        fetches.increment()
        return .image(raw)
      } == .ready(128))
    await cache.flushDiskOperations()
    #expect(fetches.value == 1)

    // Become stale and enter 30 s offline failure backoff while retaining 128 px in memory.
    clock.advance(by: 61)
    #expect(
      await cache.load(for: key, maxPixelSize: 128) {
        fetches.increment()
        return .failure
      } == .ready(128))
    #expect(fetches.value == 2)

    // Requesting a larger 256 px thumbnail during failure backoff upgrades from disk with zero fetch.
    clock.advance(by: 5)
    #expect(cache.needsLoad(for: key, maxPixelSize: 256))
    #expect(
      await cache.load(for: key, maxPixelSize: 256) {
        fetches.increment()
        return .failure
      } == .ready(256))
    #expect(fetches.value == 2)
  }

  @Test func memoryDiskByteAndFailureBudgetsEvictOldestEntries() async throws {
    let dir = try makeTempFolder()
    defer { try? FileManager.default.removeItem(at: dir) }

    let clock = MutableClock()
    let cache = AvatarCache<Data>(
      folder: dir,
      maxMemoryEntries: 2,
      maxDiskEntries: 4,
      maxDiskBytes: 25,
      maxFailureEntries: 2,
      now: clock.read,
      decode: { $0 })

    let k1 = AvatarKey.remote(try #require(URL(string: "https://example.com/1.png")))
    let k2 = AvatarKey.remote(try #require(URL(string: "https://example.com/2.png")))
    let k3 = AvatarKey.remote(try #require(URL(string: "https://example.com/3.png")))
    let tenBytes = Data("0123456789".utf8)

    #expect(await cache.store(tenBytes, for: k1) == tenBytes)
    clock.advance(by: 1)
    #expect(await cache.store(tenBytes, for: k2) == tenBytes)
    clock.advance(by: 1)
    #expect(await cache.store(tenBytes, for: k3) == tenBytes)
    await cache.flushDiskOperations()

    // maxMemoryEntries = 2 evicts oldest k1 from memory while keeping k2 and k3.
    #expect(cache.phase(for: k1) == .loading)
    #expect(cache.phase(for: k2) == .ready(tenBytes))
    #expect(cache.phase(for: k3) == .ready(tenBytes))

    // maxDiskBytes = 25 evicts oldest k1 (10 bytes) so remaining disk files total 20 <= 25 bytes.
    let diskNames = Set((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
    #expect(!diskNames.contains(k1.diskFileName))
    #expect(diskNames.contains(k2.diskFileName))
    #expect(diskNames.contains(k3.diskFileName))

    // maxFailureEntries = 2 bounds failure backoff table.
    let f1 = AvatarKey.remote(try #require(URL(string: "https://example.com/f1.png")))
    let f2 = AvatarKey.remote(try #require(URL(string: "https://example.com/f2.png")))
    let f3 = AvatarKey.remote(try #require(URL(string: "https://example.com/f3.png")))
    #expect(await cache.load(for: f1) { .missing } == .empty)
    #expect(await cache.load(for: f2) { .missing } == .empty)
    #expect(await cache.load(for: f3) { .missing } == .empty)
    #expect(cache.failureCount == 2)
    #expect(cache.phase(for: f1) == .loading)
    #expect(cache.phase(for: f2) == .empty)
    #expect(cache.phase(for: f3) == .empty)
  }
}
