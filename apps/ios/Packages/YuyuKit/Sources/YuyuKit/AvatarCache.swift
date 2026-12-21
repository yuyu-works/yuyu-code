import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import Synchronization

/// Identifies a cached avatar picture while keeping separate accounts, remote authors, and
/// host-owned Bot photos strictly isolated from one another.
public enum AvatarKey: Hashable, Sendable {
  /// A signed-in account's avatar, partitioned by account id so switching accounts can never
  /// surface a previous account's picture even when the URL matches.
  case account(id: String, url: URL)
  /// A public remote avatar URL (such as a GitHub pull request or issue author photo).
  case remote(URL)
  /// A custom uploaded Bot photo on a specific host, versioned by filename and host `updatedAt`.
  case bot(hostId: String, botId: String, file: String, version: String? = nil)

  /// Deterministic, ASCII-safe filename used on disk inside the avatar cache folder.
  public var diskFileName: String {
    switch self {
    case .account(let id, let url):
      "\(Self.accountDiskPrefix(id: id))\(Self.hashHex(url.absoluteString, bytes: 16))"
    case .remote(let url):
      "\(Self.remoteDiskPrefix)\(Self.hashHex(url.absoluteString, bytes: 24))"
    case .bot(let hostId, let botId, let file, let version):
      "\(Self.botDiskPrefix(hostId: hostId, botId: botId))\(Self.hashHex(Self.botVariant(file: file, version: version), bytes: 16))"
    }
  }

  public static let remoteDiskPrefix = "r-"

  public static func accountDiskPrefix(id: String) -> String {
    "a-\(hashHex(id, bytes: 16))-"
  }

  public static func botDiskPrefix(hostId: String, botId: String) -> String {
    "b-\(hashHex("\(hostId)\0\(botId)", bytes: 16))-"
  }

  /// Stable version token derived from a `BotView`'s host-reported `updatedAt` millisecond
  /// timestamp. Hosts save uploaded Bot photos at a fixed `avatar.<ext>` path, so keying by
  /// `updatedAt` prevents an updated photo with the same filename from colliding with a stale one.
  public static func botVersion(updatedAt: Double?) -> String? {
    guard let updatedAt, updatedAt.isFinite, updatedAt > 0 else { return nil }
    return String(Int64(updatedAt.rounded()))
  }

  /// Resolves the cache key for an avatar view.
  ///
  /// Account avatars (`remote == false`) require a matching account scope and never fall back to
  /// `.remote(url)`, preventing an account picture from landing in the shared `r-*` namespace
  /// during sign-out, account switch, or stale view transitions.
  public static func resolve(
    url: URL?,
    accountId: String? = nil,
    signedInAccountId: String? = nil,
    signedInAvatarURL: URL? = nil,
    remote: Bool = false
  ) -> AvatarKey? {
    guard let url else { return nil }
    if remote {
      return .remote(url)
    }
    if let accountId, !accountId.isEmpty {
      return .account(id: accountId, url: url)
    }
    if let signedInAccountId, !signedInAccountId.isEmpty, signedInAvatarURL == url {
      return .account(id: signedInAccountId, url: url)
    }
    return nil
  }

  fileprivate var accountId: String? {
    if case .account(let id, _) = self { return id }
    return nil
  }

  fileprivate var isRemote: Bool {
    if case .remote = self { return true }
    return false
  }

  fileprivate var botScope: String? {
    if case .bot(let hostId, let botId, _, _) = self { return "\(hostId)\0\(botId)" }
    return nil
  }

  private static func botVariant(file: String, version: String?) -> String {
    if let version, !version.isEmpty {
      return "\(file)\0\(version)"
    }
    return file
  }

  private static func hashHex(_ text: String, bytes: Int) -> String {
    let digest = SHA256.hash(data: Data(text.utf8))
    return digest.prefix(bytes).map { String(format: "%02x", $0) }.joined()
  }
}

/// ImageIO thumbnail decoder used off the main thread so avatars are downsampled to their display
/// pixel size during decode instead of allocating full-resolution bitmaps.
public enum AvatarImageDecoder {
  /// Covers standard avatars up to 84pt at 3x Retina (252 px).
  public static let defaultMaxPixelSize = 256
  /// Upper bound for cropped/zoomed Bot photos (up to 4x crop on large tiles).
  public static let maxZoomedPixelSize = 512

  /// Computes a clamped pixel edge length for a view size in points, rounded up to 64 px buckets
  /// so small avatars decode to small bitmaps while avoiding micro-redecodes across nearby sizes.
  public static func targetPixelSize(
    displayPoints: CGFloat,
    displayScale: CGFloat = 3,
    cropScale: CGFloat = 1,
    maxPixelSize: Int = maxZoomedPixelSize
  ) -> Int {
    let safePoints = max(16, displayPoints.isFinite ? displayPoints : 44)
    let safeScale = max(1, min(3, displayScale.isFinite ? displayScale : 3))
    let safeCrop = max(1, min(4, cropScale.isFinite ? cropScale : 1))
    let requested = Int((safePoints * safeScale * safeCrop).rounded(.up))
    let bucketed = ((max(64, requested) + 63) / 64) * 64
    let ceiling = max(64, maxPixelSize)
    return min(ceiling, bucketed)
  }

  /// Decodes raw image bytes into an orientation-corrected thumbnail capped to `maxPixelSize`
  /// without upscaling images that are already smaller.
  public static func decodeThumbnail(
    from data: Data,
    maxPixelSize: Int = defaultMaxPixelSize
  ) -> CGImage? {
    let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions),
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
      let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
      width > 0, height > 0
    else { return nil }
    let naturalMax = Int(max(width, height).rounded(.up))
    let clampedMax = max(1, min(maxPixelSize, naturalMax))
    let thumbOptions: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: clampedMax,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary)
  }
}

/// The outcome of fetching raw image bytes for an avatar.
public enum AvatarFetchResult: Sendable, Equatable {
  /// Valid image bytes returned by the source.
  case image(Data)
  /// The source confirmed no usable picture exists (such as HTTP 404, non-image, or oversized).
  case missing
  /// Transient transport or server failure; keep any previously cached picture and retry later.
  case failure
}

/// The display state of one avatar slot, readable synchronously from memory on the first frame.
public enum AvatarPhase<Image: Sendable>: Sendable {
  /// No source exists or loading settled without a picture: draw the fallback (initial or icon).
  case empty
  /// First load or background disk hydration is pending: draw a neutral same-size placeholder.
  case loading
  /// A decoded picture is ready in memory: draw it immediately with no placeholder.
  case ready(Image)
}

extension AvatarPhase: Equatable where Image: Equatable {}

/// Memory- and disk-backed avatar cache with pure in-memory synchronous reads for first-frame
/// rendering, background disk hydration and thumbnail decoding, lock-ordered asynchronous serial
/// disk writes, stale-while-revalidate refreshes, single-flight request deduplication with
/// max-size tracking, bounded failure/disk budgets, memory-warning eviction, and per-account /
/// per-Bot invalidation.
public final class AvatarCache<Image: Sendable>: Sendable {
  /// Maximum single image payload kept in memory or on disk.
  public static var maxBytes: Int { 2 * 1024 * 1024 }
  /// Maximum decoded thumbnails kept in memory at once.
  public static var maxMemoryEntries: Int { 64 }
  /// Maximum cached files kept on disk at once.
  public static var maxDiskEntries: Int { 256 }
  /// Maximum total bytes kept in the disk cache folder across all cached files.
  public static var maxDiskBytes: Int { 32 * 1024 * 1024 }
  /// Maximum failure backoff and disk-miss entries tracked in memory.
  public static var maxFailureEntries: Int { 256 }
  /// Soft freshness window before a cached picture silently revalidates in the background.
  public static var refreshInterval: TimeInterval { 10 * 60 }
  /// Maximum age a disk-cached picture is served before expiring.
  public static var diskRetention: TimeInterval { 14 * 86_400 }
  /// Backoff after a definitive miss (404 / non-image / undecodable).
  public static var missBackoff: TimeInterval { 10 * 60 }
  /// Backoff after a transient transport error.
  public static var failureBackoff: TimeInterval { 30 }

  public typealias Clock = @Sendable () -> Date
  public typealias Decoder = @Sendable (Data, Int) -> Image?
  public typealias Fetcher = @Sendable () async -> AvatarFetchResult

  private enum LoadAction {
    case settled(AvatarPhase<Image>)
    case awaitTask(Task<Image?, Never>)
  }

  private enum HydrateStep {
    case skip(needsNetwork: Bool, existing: Image?)
    case decode(Int)
    case abort
  }

  private enum HydrateCommit {
    case redoDecode(Int)
    case finished(Image, callbacks: [@Sendable () -> Void])
    case continueToFetch(callbacks: [@Sendable () -> Void])
    case abort
  }

  private enum FetchSetup {
    case run(Fetcher)
    case stop(Image?)
  }

  private enum FinishCommit {
    case redoDecode(Int)
    case done(Image?)
  }

  private struct MemoryEntry {
    let image: Image
    let cachedAt: Date
    let refreshAt: Date
    let maxPixelSize: Int
  }

  private struct FailureEntry {
    let until: Date
    let isMissing: Bool
  }

  private struct GenerationToken: Equatable, Sendable {
    let global: UInt64
    let key: UInt64
    let account: UInt64
    let remote: UInt64
    let bot: UInt64
  }

  private struct InFlightEntry {
    let id: UInt64
    var requestedMaxPixelSize: Int
    var canFetch: Bool
    var fetch: Fetcher?
    var onUpdates: [@Sendable () -> Void]
    var task: Task<Image?, Never>?
  }

  private struct State: @unchecked Sendable {
    var memory: [AvatarKey: MemoryEntry] = [:]
    var order: [AvatarKey] = []
    var failures: [AvatarKey: FailureEntry] = [:]
    var failureOrder: [AvatarKey] = []
    var diskMisses: Set<AvatarKey> = []
    var diskMissOrder: [AvatarKey] = []
    var inFlight: [AvatarKey: InFlightEntry] = [:]
    var pendingStores: [AvatarKey: Int] = [:]
    var nextLoadId: UInt64 = 0
    var inFlightJoinCount = 0
    var skippedStaleDiskOpsCount = 0
    var globalGeneration: UInt64 = 0
    var keyGeneration: [AvatarKey: UInt64] = [:]
    var accountGeneration: [String: UInt64] = [:]
    var remoteGeneration: UInt64 = 0
    var botGeneration: [String: UInt64] = [:]
  }

  private let folder: URL?
  private let maxBytes: Int
  private let maxMemoryEntries: Int
  private let maxDiskEntries: Int
  private let maxDiskBytes: Int
  private let maxFailureEntries: Int
  private let refreshInterval: TimeInterval
  private let diskRetention: TimeInterval
  private let missBackoff: TimeInterval
  private let failureBackoff: TimeInterval
  private let now: Clock
  private let decode: Decoder
  private let state = Mutex(State())
  /// Serial background queue ordering all disk reads, atomic writes, trimming, and deletions off
  /// the main thread. All mutating disk ops are enqueued while holding `state.withLock` so queue
  /// FIFO order strictly matches in-memory state transitions.
  private let diskQueue = DispatchQueue(label: "com.anzhiyu.yuyucode.avatar-cache.disk", qos: .utility)

  // Explicit nonisolated deinit avoids the synthesized back-deployed MainActor isolated deinit
  // crash on generic classes in Swift 6.3 under -O for iOS 18 targets (swiftlang/swift#87462).
  nonisolated deinit {}

  public init(
    folder: URL? = nil,
    maxBytes: Int = AvatarCache.maxBytes,
    maxMemoryEntries: Int = AvatarCache.maxMemoryEntries,
    maxDiskEntries: Int = AvatarCache.maxDiskEntries,
    maxDiskBytes: Int = AvatarCache.maxDiskBytes,
    maxFailureEntries: Int = AvatarCache.maxFailureEntries,
    refreshInterval: TimeInterval = AvatarCache.refreshInterval,
    diskRetention: TimeInterval = AvatarCache.diskRetention,
    missBackoff: TimeInterval = AvatarCache.missBackoff,
    failureBackoff: TimeInterval = AvatarCache.failureBackoff,
    now: @escaping Clock = Date.init,
    decode: @escaping Decoder
  ) {
    self.folder = folder
    self.maxBytes = maxBytes
    self.maxMemoryEntries = maxMemoryEntries
    self.maxDiskEntries = maxDiskEntries
    self.maxDiskBytes = maxDiskBytes
    self.maxFailureEntries = maxFailureEntries
    self.refreshInterval = refreshInterval
    self.diskRetention = diskRetention
    self.missBackoff = missBackoff
    self.failureBackoff = failureBackoff
    self.now = now
    self.decode = decode
  }

  public convenience init(
    folder: URL? = nil,
    maxBytes: Int = AvatarCache.maxBytes,
    maxMemoryEntries: Int = AvatarCache.maxMemoryEntries,
    maxDiskEntries: Int = AvatarCache.maxDiskEntries,
    maxDiskBytes: Int = AvatarCache.maxDiskBytes,
    maxFailureEntries: Int = AvatarCache.maxFailureEntries,
    refreshInterval: TimeInterval = AvatarCache.refreshInterval,
    diskRetention: TimeInterval = AvatarCache.diskRetention,
    missBackoff: TimeInterval = AvatarCache.missBackoff,
    failureBackoff: TimeInterval = AvatarCache.failureBackoff,
    now: @escaping Clock = Date.init,
    decode: @escaping @Sendable (Data) -> Image?
  ) {
    self.init(
      folder: folder,
      maxBytes: maxBytes,
      maxMemoryEntries: maxMemoryEntries,
      maxDiskEntries: maxDiskEntries,
      maxDiskBytes: maxDiskBytes,
      maxFailureEntries: maxFailureEntries,
      refreshInterval: refreshInterval,
      diskRetention: diskRetention,
      missBackoff: missBackoff,
      failureBackoff: failureBackoff,
      now: now,
      decode: { data, _ in decode(data) })
  }

  /// Pure in-memory synchronous lookup for the current display phase of `key`.
  ///
  /// Never performs disk I/O or image decoding on the caller's thread. Memory hits return `.ready`
  /// immediately on frame 1; cold misses return `.loading` until background disk hydration or
  /// network loading completes.
  public func phase(for key: AvatarKey) -> AvatarPhase<Image> {
    state.withLock { s in
      if let entry = s.memory[key] {
        Self.touchOrder(&s.order, key: key)
        return .ready(entry.image)
      }
      if s.failures[key] != nil {
        return .empty
      }
      return .loading
    }
  }

  /// Whether a disk-only hydration for `key` already checked disk and found no cached file.
  /// Pure in-memory check used by offline views to fall back to initials only after disk hydration
  /// settles with a miss.
  public func isKnownDiskMiss(for key: AvatarKey) -> Bool {
    state.withLock { $0.diskMisses.contains(key) }
  }

  /// Decodes raw bytes off the calling thread, stores the thumbnail in memory, optionally prunes
  /// older sibling versions of the same Bot, and enqueues the disk write inside `state.withLock`
  /// with generation-token verification.
  @discardableResult
  public func store(
    _ data: Data,
    for key: AvatarKey,
    maxPixelSize: Int = AvatarImageDecoder.defaultMaxPixelSize,
    pruneSiblingBotVersions: Bool = false
  ) async -> Image? {
    guard !data.isEmpty, data.count <= maxBytes else { return nil }
    let token = state.withLock { s -> GenerationToken in
      s.pendingStores[key, default: 0] += 1
      return Self.generationToken(for: key, in: s)
    }
    let decode = self.decode
    let image = await Task.detached(priority: .utility) {
      decode(data, maxPixelSize)
    }.value

    let timestamp = now()
    let (stored, cancelled) = state.withLock { s -> (Image?, [Task<Image?, Never>]) in
      if let count = s.pendingStores[key] {
        if count <= 1 {
          s.pendingStores.removeValue(forKey: key)
        } else {
          s.pendingStores[key] = count - 1
        }
      }
      guard let image else { return (nil, []) }
      guard Self.generationToken(for: key, in: s) == token else { return (nil, []) }

      // Advance keyGeneration so any earlier in-flight load or stale 404 disk removal for `key`
      // is rejected before mutating memory or disk.
      s.keyGeneration[key, default: 0] &+= 1
      var tasks: [Task<Image?, Never>] = []
      if let prior = s.inFlight.removeValue(forKey: key)?.task {
        tasks.append(prior)
      }

      if pruneSiblingBotVersions, case .bot(let hostId, let botId, _, _) = key {
        let scope = "\(hostId)\0\(botId)"
        let siblingKeys = Self.botKeys(in: s, scope: scope).filter { $0 != key }
        for sibling in siblingKeys {
          s.keyGeneration[sibling, default: 0] &+= 1
          s.memory.removeValue(forKey: sibling)
          Self.removeFailure(&s, key: sibling)
          Self.removeDiskMiss(&s, key: sibling)
          if let entry = s.inFlight.removeValue(forKey: sibling), let task = entry.task {
            tasks.append(task)
          }
        }
        s.order.removeAll { $0.botScope == scope && $0 != key }
      }

      let entry = MemoryEntry(
        image: image,
        cachedAt: timestamp,
        refreshAt: timestamp.addingTimeInterval(refreshInterval),
        maxPixelSize: maxPixelSize)
      Self.storeMemory(&s, key: key, entry: entry, limit: maxMemoryEntries)
      Self.removeFailure(&s, key: key)
      Self.removeDiskMiss(&s, key: key)

      let writeToken = Self.generationToken(for: key, in: s)
      if let folder = self.folder {
        if pruneSiblingBotVersions, case .bot(let hostId, let botId, _, _) = key {
          let prefix = AvatarKey.botDiskPrefix(hostId: hostId, botId: botId)
          let keepName = key.diskFileName
          enqueueDiskRemovalLocked(in: folder) { name in
            name.hasPrefix(prefix) && name != keepName
          }
        }
        enqueueDiskWriteLocked(
          data: data, key: key, token: writeToken, folder: folder, modifiedAt: timestamp)
      }
      return (image, tasks)
    }
    for task in cancelled { task.cancel() }
    return stored
  }

  /// Whether a background disk hydration, initial fetch, size upgrade, or stale revalidation
  /// should run for `key`. Pure in-memory check (never performs disk I/O).
  public func needsLoad(
    for key: AvatarKey,
    maxPixelSize: Int = AvatarImageDecoder.defaultMaxPixelSize,
    canFetch: Bool = true
  ) -> Bool {
    let current = now()
    return state.withLock { s in
      if let existing = s.inFlight[key],
        existing.requestedMaxPixelSize >= maxPixelSize,
        existing.canFetch || !canFetch
      {
        return false
      }
      if let entry = s.memory[key] {
        if entry.maxPixelSize < maxPixelSize {
          return true
        }
        if !canFetch || current < entry.refreshAt {
          return false
        }
      }
      if !canFetch {
        if s.diskMisses.contains(key) {
          return false
        }
        if let failure = s.failures[key], current < failure.until {
          return false
        }
        return true
      }
      if let failure = s.failures[key], current < failure.until {
        return false
      }
      return true
    }
  }

  /// Whether `key` already has a fresh in-memory picture (used to skip redundant invalidation
  /// right after a local upload committed the exact new version).
  public func hasFreshMemoryImage(for key: AvatarKey) -> Bool {
    let current = now()
    return state.withLock { s in
      guard let entry = s.memory[key] else { return false }
      return current < entry.refreshAt
    }
  }

  /// Number of times a `load` call attached to an already in-flight fetch (for deterministic tests).
  var inFlightJoinCount: Int {
    state.withLock { $0.inFlightJoinCount }
  }

  /// Current failure backoff dictionary count (for deterministic tests).
  var failureCount: Int {
    state.withLock { $0.failures.count }
  }

  /// Number of queued disk writes or removals skipped after their generation token became stale.
  var skippedStaleDiskOpsCount: Int {
    state.withLock { $0.skippedStaleDiskOpsCount }
  }

  /// Enqueues an arbitrary block onto `diskQueue` (for deterministic ordering tests).
  func enqueueDiskBarrierForTesting(_ block: @escaping @Sendable () -> Void) {
    diskQueue.async(execute: block)
  }

  /// Hydrates `key` from disk off the main thread when present, and fetches/revalidates over the
  /// network when `canFetch` is true and the entry is missing or stale.
  ///
  /// Concurrent requests for the same `key` attach to the single in-flight task and raise its
  /// `requestedMaxPixelSize` / `canFetch` flags instead of cancelling and duplicating fetches.
  @discardableResult
  public func load(
    for key: AvatarKey,
    maxPixelSize: Int = AvatarImageDecoder.defaultMaxPixelSize,
    canFetch: Bool = true,
    onUpdate: (@Sendable () -> Void)? = nil,
    fetch: @escaping Fetcher
  ) async -> AvatarPhase<Image> {
    let current = now()

    let action = state.withLock { s -> LoadAction in
      if let entry = s.memory[key], entry.maxPixelSize >= maxPixelSize {
        if !canFetch || current < entry.refreshAt {
          Self.touchOrder(&s.order, key: key)
          return .settled(.ready(entry.image))
        }
      }
      if let failure = s.failures[key], current < failure.until {
        if let entry = s.memory[key], entry.maxPixelSize >= maxPixelSize {
          return .settled(.ready(entry.image))
        }
        if s.memory[key] == nil {
          return .settled(.empty)
        }
      }
      if !canFetch, s.memory[key] == nil, s.diskMisses.contains(key) {
        return .settled(.loading)
      }

      if var existing = s.inFlight[key], let task = existing.task {
        if maxPixelSize > existing.requestedMaxPixelSize {
          existing.requestedMaxPixelSize = maxPixelSize
        }
        if canFetch && !existing.canFetch {
          existing.canFetch = true
          existing.fetch = fetch
        } else if canFetch && existing.fetch == nil {
          existing.fetch = fetch
        }
        if let onUpdate {
          existing.onUpdates.append(onUpdate)
        }
        s.inFlight[key] = existing
        s.inFlightJoinCount += 1
        return .awaitTask(task)
      }

      let effectiveMaxPixelSize = max(maxPixelSize, s.memory[key]?.maxPixelSize ?? 0)
      let token = Self.generationToken(for: key, in: s)
      s.nextLoadId &+= 1
      let loadId = s.nextLoadId
      var entry = InFlightEntry(
        id: loadId,
        requestedMaxPixelSize: effectiveMaxPixelSize,
        canFetch: canFetch,
        fetch: canFetch ? fetch : nil,
        onUpdates: onUpdate.map { [$0] } ?? [],
        task: nil)
      // Detached so a disappearing view does not abort a fetch shared by another screen;
      // explicit invalidation (`forget*` / `clear`) cancels it directly.
      let task = Task.detached(priority: .utility) { [self] () -> Image? in
        await self.runLoad(key: key, loadId: loadId, token: token)
      }
      entry.task = task
      s.inFlight[key] = entry
      return .awaitTask(task)
    }

    switch action {
    case .settled(let resolved):
      return resolved
    case .awaitTask(let task):
      _ = await task.value
      return phase(for: key)
    }
  }

  /// Releases all decoded pictures from memory (for example on a system memory warning) while
  /// keeping disk cache files intact so subsequent loads hydrate without hitting the network.
  public func clearMemory() {
    state.withLock { s in
      s.memory.removeAll()
      s.order.removeAll()
      s.diskMisses.removeAll()
      s.diskMissOrder.removeAll()
    }
  }

  /// Removes a single key from memory and disk and cancels any in-flight load for it.
  public func forget(_ key: AvatarKey) {
    let task = state.withLock { s -> Task<Image?, Never>? in
      s.keyGeneration[key, default: 0] &+= 1
      s.memory.removeValue(forKey: key)
      s.order.removeAll { $0 == key }
      Self.removeFailure(&s, key: key)
      Self.removeDiskMiss(&s, key: key)
      let inFlightTask = s.inFlight.removeValue(forKey: key)?.task
      if let folder = self.folder {
        let name = key.diskFileName
        diskQueue.async {
          try? FileManager.default.removeItem(at: folder.appending(path: name))
        }
      }
      return inFlightTask
    }
    task?.cancel()
  }

  /// Evicts all memory and disk entries for `accountId` AND all shared `.remote` (`r-*`) entries,
  /// and cancels their in-flight loads so signing out or switching accounts leaves no prior user
  /// or session remote avatar behind.
  @discardableResult
  public func forgetAccount(_ accountId: String) -> [AvatarKey] {
    let accountPrefix = AvatarKey.accountDiskPrefix(id: accountId)
    let remotePrefix = AvatarKey.remoteDiskPrefix
    let (keys, tasks) = state.withLock { s -> ([AvatarKey], [Task<Image?, Never>]) in
      s.accountGeneration[accountId, default: 0] &+= 1
      s.remoteGeneration &+= 1
      var affected = Set<AvatarKey>()
      for key in s.memory.keys where key.accountId == accountId || key.isRemote { affected.insert(key) }
      for key in s.failures.keys where key.accountId == accountId || key.isRemote { affected.insert(key) }
      for key in s.diskMisses where key.accountId == accountId || key.isRemote { affected.insert(key) }
      for key in s.inFlight.keys where key.accountId == accountId || key.isRemote { affected.insert(key) }
      var cancelled: [Task<Image?, Never>] = []
      for key in affected {
        s.memory.removeValue(forKey: key)
        Self.removeFailure(&s, key: key)
        Self.removeDiskMiss(&s, key: key)
        if let entry = s.inFlight.removeValue(forKey: key), let task = entry.task {
          cancelled.append(task)
        }
      }
      s.order.removeAll { $0.accountId == accountId || $0.isRemote }
      if let folder = self.folder {
        enqueueDiskRemovalLocked(in: folder) { name in
          name.hasPrefix(accountPrefix) || name.hasPrefix(remotePrefix)
        }
      }
      return (Array(affected), cancelled)
    }
    for task in tasks { task.cancel() }
    return keys
  }

  /// Evicts all cached custom photos for a specific Bot on a host (across any filename or version).
  @discardableResult
  public func forgetBot(hostId: String, botId: String) -> [AvatarKey] {
    let scope = "\(hostId)\0\(botId)"
    let prefix = AvatarKey.botDiskPrefix(hostId: hostId, botId: botId)
    let (keys, tasks) = state.withLock { s -> ([AvatarKey], [Task<Image?, Never>]) in
      s.botGeneration[scope, default: 0] &+= 1
      let affected = Self.botKeys(in: s, scope: scope)
      var cancelled: [Task<Image?, Never>] = []
      for key in affected {
        s.memory.removeValue(forKey: key)
        Self.removeFailure(&s, key: key)
        Self.removeDiskMiss(&s, key: key)
        if let entry = s.inFlight.removeValue(forKey: key), let task = entry.task {
          cancelled.append(task)
        }
      }
      s.order.removeAll { $0.botScope == scope }
      if let folder = self.folder {
        enqueueDiskRemovalLocked(in: folder) { $0.hasPrefix(prefix) }
      }
      return (Array(affected), cancelled)
    }
    for task in tasks { task.cancel() }
    return keys
  }

  /// Invalidates stale versions of a Bot's photo (deleting old disk files and cancelling stale
  /// loads) while carrying over any currently displayed in-memory image under `nextKey` with an
  /// expired `refreshAt` so updates revalidate without flashing a placeholder.
  ///
  /// Preserves any concurrent in-flight `store` targeting the exact `nextKey` (such as a local
  /// `uploadBotAvatar` decoding concurrently with the host's `bot.changed` event), while rejecting
  /// older sibling keys.
  @discardableResult
  public func refreshBot(hostId: String, botId: String, nextKey: AvatarKey) -> [AvatarKey] {
    let scope = "\(hostId)\0\(botId)"
    let prefix = AvatarKey.botDiskPrefix(hostId: hostId, botId: botId)
    let keepName = nextKey.diskFileName
    let (keys, tasks) = state.withLock { s -> ([AvatarKey], [Task<Image?, Never>]) in
      var affected = Self.botKeys(in: s, scope: scope)
      var carried: MemoryEntry?
      for (key, entry) in s.memory where key.botScope == scope {
        if carried == nil || entry.cachedAt > (carried?.cachedAt ?? .distantPast) {
          carried = entry
        }
      }
      var cancelled: [Task<Image?, Never>] = []
      for key in affected {
        if key != nextKey {
          s.keyGeneration[key, default: 0] &+= 1
        }
        s.memory.removeValue(forKey: key)
        Self.removeFailure(&s, key: key)
        Self.removeDiskMiss(&s, key: key)
        if let entry = s.inFlight.removeValue(forKey: key), let task = entry.task {
          cancelled.append(task)
        }
      }
      // If no store for `nextKey` is currently decoding, bump `keyGeneration[nextKey]` as well so
      // any queued stale write for `nextKey` cannot race past this refresh.
      if s.pendingStores[nextKey] == nil {
        s.keyGeneration[nextKey, default: 0] &+= 1
      }
      s.order.removeAll { $0.botScope == scope }
      if let carried {
        let stale = MemoryEntry(
          image: carried.image,
          cachedAt: .distantPast,
          refreshAt: .distantPast,
          maxPixelSize: carried.maxPixelSize)
        Self.storeMemory(&s, key: nextKey, entry: stale, limit: maxMemoryEntries)
      }
      affected.insert(nextKey)
      if let folder = self.folder {
        enqueueDiskRemovalLocked(in: folder) { name in
          name.hasPrefix(prefix) && name != keepName
        }
      }
      return (Array(affected), cancelled)
    }
    for task in tasks { task.cancel() }
    return keys
  }

  /// Evicts all entries from memory and disk and cancels all in-flight loads.
  public func clear() {
    let tasks = state.withLock { s -> [Task<Image?, Never>] in
      s.globalGeneration &+= 1
      let tasks = s.inFlight.values.compactMap(\.task)
      s.inFlight.removeAll()
      s.memory.removeAll()
      s.order.removeAll()
      s.failures.removeAll()
      s.failureOrder.removeAll()
      s.diskMisses.removeAll()
      s.diskMissOrder.removeAll()
      if let folder = self.folder {
        enqueueDiskRemovalLocked(in: folder) { _ in true }
      }
      return tasks
    }
    for task in tasks { task.cancel() }
  }

  /// Waits for all previously enqueued background disk operations to finish.
  public func flushDiskOperations() async {
    await withCheckedContinuation { continuation in
      diskQueue.async {
        continuation.resume()
      }
    }
  }

  // MARK: Helpers for URL & data-URL sources

  /// Builds an ephemeral, cookie-free, URLCache-free HTTP fetcher so cached responses or cookies
  /// from one account can never leak into another account's avatar request.
  public static func makeEphemeralSession(timeout: TimeInterval = 15) -> URLSession {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    configuration.timeoutIntervalForRequest = timeout
    configuration.timeoutIntervalForResource = timeout
    return URLSession(configuration: configuration)
  }

  /// Fetches remote image bytes via `session`, refusing non-http(s) URLs, HTTPS-to-HTTP
  /// downgrades, non-image payloads, SVGs, and oversized bodies.
  public static func fetchRemote(
    url: URL,
    session: URLSession,
    maxBytes: Int = AvatarCache.maxBytes
  ) async -> AvatarFetchResult {
    guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", url.host != nil else {
      return .missing
    }
    var request = URLRequest(url: url)
    request.setValue("image/png,image/webp,image/jpeg,image/gif,image/*;q=0.8", forHTTPHeaderField: "Accept")
    let delegate = AvatarRedirectGuard()
    do {
      let (data, response) = try await session.data(for: request, delegate: delegate)
      guard let http = response as? HTTPURLResponse else { return .failure }
      if http.statusCode == 404 || http.statusCode == 410 { return .missing }
      guard (200...299).contains(http.statusCode) else { return .failure }
      if let mime = http.mimeType?.lowercased(), !mime.isEmpty {
        guard mime.hasPrefix("image/"), !mime.contains("svg") else { return .missing }
      }
      guard !data.isEmpty, data.count <= maxBytes else { return .missing }
      return .image(data)
    } catch is CancellationError {
      return .failure
    } catch {
      return .failure
    }
  }

  /// Extracts raw bitmap bytes from a `data:image/...;base64,...` URL (excluding SVG).
  public static func dataURLImageData(from dataURL: String, maxBytes: Int = AvatarCache.maxBytes) -> Data? {
    let trimmed = dataURL.trimmingCharacters(in: .whitespacesAndNewlines)
    let lower = trimmed.lowercased()
    guard lower.hasPrefix("data:image/"), !lower.hasPrefix("data:image/svg") else { return nil }
    guard let comma = trimmed.firstIndex(of: ",") else { return nil }
    let header = lower[..<comma]
    guard header.contains(";base64") else { return nil }
    let payload = String(trimmed[trimmed.index(after: comma)...])
    guard let data = Data(base64Encoded: payload, options: .ignoreUnknownCharacters),
      !data.isEmpty, data.count <= maxBytes
    else { return nil }
    return data
  }

  // MARK: Private implementation

  private func runLoad(key: AvatarKey, loadId: UInt64, token: GenerationToken) async -> Image? {
    defer { clearInFlight(for: key, loadId: loadId) }

    if let hydrated = await hydrateFromDisk(key: key, loadId: loadId, token: token) {
      if hydrated.done {
        return hydrated.image
      }
    }

    if Task.isCancelled { return nil }

    let setup = state.withLock { s -> FetchSetup in
      guard let entry = s.inFlight[key], entry.id == loadId,
        Self.generationToken(for: key, in: s) == token,
        !Task.isCancelled
      else {
        return .stop(nil)
      }
      let current = now()
      if let mem = s.memory[key], mem.maxPixelSize >= entry.requestedMaxPixelSize, current < mem.refreshAt {
        s.inFlight.removeValue(forKey: key)
        return .stop(mem.image)
      }
      if !entry.canFetch {
        if s.memory[key] == nil {
          Self.recordDiskMiss(&s, key: key, limit: maxFailureEntries)
        }
        s.inFlight.removeValue(forKey: key)
        return .stop(s.memory[key]?.image)
      }
      if let failure = s.failures[key], current < failure.until {
        s.inFlight.removeValue(forKey: key)
        return .stop(s.memory[key]?.image)
      }
      guard let fetch = entry.fetch else {
        s.inFlight.removeValue(forKey: key)
        return .stop(s.memory[key]?.image)
      }
      return .run(fetch)
    }

    let fetch: Fetcher
    switch setup {
    case .stop(let image):
      return image
    case .run(let fn):
      fetch = fn
    }

    let result = await fetch()
    if Task.isCancelled { return nil }
    return finishLoad(key: key, loadId: loadId, token: token, result: result)
  }

  private func hydrateFromDisk(
    key: AvatarKey,
    loadId: UInt64,
    token: GenerationToken
  ) async -> (image: Image, done: Bool)? {
    guard let folder else { return nil }

    let step = state.withLock { s -> HydrateStep in
      guard let entry = s.inFlight[key], entry.id == loadId,
        Self.generationToken(for: key, in: s) == token,
        !Task.isCancelled
      else {
        return .abort
      }
      if let existing = s.memory[key], existing.maxPixelSize >= entry.requestedMaxPixelSize {
        return .skip(needsNetwork: true, existing: existing.image)
      }
      return .decode(entry.requestedMaxPixelSize)
    }

    var targetPixelSize: Int
    switch step {
    case .abort:
      return nil
    case .skip:
      return nil
    case .decode(let size):
      targetPixelSize = size
    }

    let file = folder.appending(path: key.diskFileName)
    let readAt = now()
    guard
      let diskPayload = await readDiskBytesAsync(
        file, now: readAt, maxBytes: maxBytes, diskRetention: diskRetention)
    else { return nil }

    while true {
      if Task.isCancelled { return nil }
      guard let image = decode(diskPayload.data, targetPixelSize) else {
        state.withLock { s in
          guard s.inFlight[key]?.id == loadId, Self.generationToken(for: key, in: s) == token else { return }
          enqueueDiskFileRemovalLocked(key: key, token: token, folder: folder)
        }
        return nil
      }

      let current = now()
      let effectiveCachedAt = min(diskPayload.modifiedAt, current)
      let refreshAt = effectiveCachedAt.addingTimeInterval(refreshInterval)
      let commit = state.withLock { s -> HydrateCommit in
        guard let inFlight = s.inFlight[key], inFlight.id == loadId,
          Self.generationToken(for: key, in: s) == token,
          !Task.isCancelled
        else {
          return .abort
        }
        if inFlight.requestedMaxPixelSize > targetPixelSize {
          return .redoDecode(inFlight.requestedMaxPixelSize)
        }
        let committedImage: Image
        if let existing = s.memory[key], existing.maxPixelSize > targetPixelSize {
          committedImage = existing.image
        } else {
          committedImage = image
          let memEntry = MemoryEntry(
            image: image,
            cachedAt: effectiveCachedAt,
            refreshAt: refreshAt,
            maxPixelSize: targetPixelSize)
          Self.storeMemory(&s, key: key, entry: memEntry, limit: maxMemoryEntries)
        }
        Self.removeDiskMiss(&s, key: key)

        let inFailureBackoff = s.failures[key].map { current < $0.until } ?? false
        let needsRefresh = current >= refreshAt
        let callbacks = inFlight.onUpdates
        if !inFlight.canFetch || !needsRefresh || inFailureBackoff {
          if !inFailureBackoff {
            Self.removeFailure(&s, key: key)
          }
          s.inFlight.removeValue(forKey: key)
          return .finished(committedImage, callbacks: callbacks)
        }
        return .continueToFetch(callbacks: callbacks)
      }

      switch commit {
      case .abort:
        return nil
      case .redoDecode(let largerSize):
        targetPixelSize = largerSize
        continue
      case .finished(let finalImage, let callbacks):
        for cb in callbacks { cb() }
        return (finalImage, true)
      case .continueToFetch(let callbacks):
        for cb in callbacks { cb() }
        return (image, false)
      }
    }
  }

  private func finishLoad(
    key: AvatarKey,
    loadId: UInt64,
    token: GenerationToken,
    result: AvatarFetchResult
  ) -> Image? {
    switch result {
    case .image(let data) where !data.isEmpty && data.count <= maxBytes:
      var targetPixelSize: Int? = state.withLock { s in
        guard let inFlight = s.inFlight[key], inFlight.id == loadId,
          Self.generationToken(for: key, in: s) == token,
          !Task.isCancelled
        else { return nil }
        return max(inFlight.requestedMaxPixelSize, s.memory[key]?.maxPixelSize ?? 0)
      }

      while let pixelSize = targetPixelSize {
        if Task.isCancelled { return nil }
        guard let image = decode(data, pixelSize) else {
          return commitNonImageResult(key: key, loadId: loadId, token: token, isMissing: true)
        }
        let done = now()
        let commit = state.withLock { s -> FinishCommit in
          guard let inFlight = s.inFlight[key], inFlight.id == loadId,
            Self.generationToken(for: key, in: s) == token,
            !Task.isCancelled
          else {
            return .done(nil)
          }
          let latestTarget = max(inFlight.requestedMaxPixelSize, s.memory[key]?.maxPixelSize ?? 0)
          if latestTarget > pixelSize {
            return .redoDecode(latestTarget)
          }
          s.inFlight.removeValue(forKey: key)
          let entry = MemoryEntry(
            image: image,
            cachedAt: done,
            refreshAt: done.addingTimeInterval(refreshInterval),
            maxPixelSize: pixelSize)
          Self.storeMemory(&s, key: key, entry: entry, limit: maxMemoryEntries)
          Self.removeFailure(&s, key: key)
          Self.removeDiskMiss(&s, key: key)
          if let folder = self.folder {
            enqueueDiskWriteLocked(data: data, key: key, token: token, folder: folder, modifiedAt: done)
          }
          return .done(image)
        }
        switch commit {
        case .redoDecode(let largerSize):
          targetPixelSize = largerSize
        case .done(let image):
          return image
        }
      }
      return nil

    case .image, .missing:
      return commitNonImageResult(key: key, loadId: loadId, token: token, isMissing: true)

    case .failure:
      return commitNonImageResult(key: key, loadId: loadId, token: token, isMissing: false)
    }
  }

  private func commitNonImageResult(
    key: AvatarKey,
    loadId: UInt64,
    token: GenerationToken,
    isMissing: Bool
  ) -> Image? {
    let done = now()
    return state.withLock { s -> Image? in
      guard s.inFlight[key]?.id == loadId,
        Self.generationToken(for: key, in: s) == token,
        !Task.isCancelled
      else {
        return nil
      }
      s.inFlight.removeValue(forKey: key)
      if isMissing {
        Self.recordFailure(
          &s, key: key,
          entry: FailureEntry(until: done.addingTimeInterval(missBackoff), isMissing: true),
          limit: maxFailureEntries)
        Self.removeDiskMiss(&s, key: key)
        s.memory.removeValue(forKey: key)
        s.order.removeAll { $0 == key }
        if let folder = self.folder {
          enqueueDiskFileRemovalLocked(key: key, token: token, folder: folder)
        }
        return nil
      } else {
        Self.recordFailure(
          &s, key: key,
          entry: FailureEntry(until: done.addingTimeInterval(failureBackoff), isMissing: false),
          limit: maxFailureEntries)
        // Retain any previously cached picture when a background revalidation fails offline.
        return s.memory[key]?.image
      }
    }
  }

  private func clearInFlight(for key: AvatarKey, loadId: UInt64) {
    state.withLock { s in
      if s.inFlight[key]?.id == loadId {
        s.inFlight.removeValue(forKey: key)
      }
    }
  }

  private func readDiskBytesAsync(
    _ file: URL,
    now: Date,
    maxBytes: Int,
    diskRetention: TimeInterval
  ) async -> (data: Data, modifiedAt: Date)? {
    await withCheckedContinuation { continuation in
      diskQueue.async {
        continuation.resume(
          returning: Self.readDiskBytes(
            file, now: now, maxBytes: maxBytes, diskRetention: diskRetention))
      }
    }
  }

  /// Must be called while holding `state.withLock` so `diskQueue` FIFO order matches lock order.
  private func enqueueDiskWriteLocked(
    data: Data,
    key: AvatarKey,
    token: GenerationToken,
    folder: URL,
    modifiedAt: Date
  ) {
    let name = key.diskFileName
    let maxEntries = maxDiskEntries
    let maxBytes = maxDiskBytes
    diskQueue.async { [self] in
      let stillValid = self.state.withLock { s -> Bool in
        if Self.generationToken(for: key, in: s) == token {
          return true
        }
        s.skippedStaleDiskOpsCount += 1
        return false
      }
      guard stillValid else { return }
      Self.writeDiskFile(data: data, name: name, folder: folder, modifiedAt: modifiedAt)
      Self.trimDiskCache(in: folder, maxEntries: maxEntries, maxTotalBytes: maxBytes)
    }
  }

  /// Must be called while holding `state.withLock` so stale removals never delete a newer store.
  private func enqueueDiskFileRemovalLocked(
    key: AvatarKey,
    token: GenerationToken,
    folder: URL
  ) {
    let name = key.diskFileName
    diskQueue.async { [self] in
      let stillValid = self.state.withLock { s -> Bool in
        if Self.generationToken(for: key, in: s) == token {
          return true
        }
        s.skippedStaleDiskOpsCount += 1
        return false
      }
      guard stillValid else { return }
      try? FileManager.default.removeItem(at: folder.appending(path: name))
    }
  }

  /// Must be called while holding `state.withLock` so deletions execute strictly in lock order.
  private func enqueueDiskRemovalLocked(
    in folder: URL,
    matching predicate: @escaping @Sendable (String) -> Bool
  ) {
    diskQueue.async {
      Self.removeDiskFiles(in: folder, matching: predicate)
    }
  }

  private static func trimDiskCache(in folder: URL, maxEntries: Int, maxTotalBytes: Int) {
    let fm = FileManager.default
    guard
      let urls = try? fm.contentsOfDirectory(
        at: folder,
        includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey],
        options: [.skipsHiddenFiles])
    else { return }
    var items: [(url: URL, date: Date, size: Int)] = []
    var totalBytes = 0
    items.reserveCapacity(urls.count)
    for url in urls {
      let values = try? url.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
      let date = values?.contentModificationDate ?? .distantPast
      let size = max(0, values?.fileSize ?? 0)
      totalBytes += size
      items.append((url, date, size))
    }
    guard items.count > maxEntries || totalBytes > maxTotalBytes else { return }
    items.sort { $0.date < $1.date }
    var remaining = items.count
    for item in items {
      guard remaining > maxEntries || totalBytes > maxTotalBytes else { break }
      try? fm.removeItem(at: item.url)
      remaining -= 1
      totalBytes = max(0, totalBytes - item.size)
    }
  }

  private static func removeDiskFiles(in folder: URL, matching predicate: (String) -> Bool) {
    let fm = FileManager.default
    guard let names = try? fm.contentsOfDirectory(atPath: folder.path) else { return }
    for name in names where !name.hasPrefix(".") && predicate(name) {
      try? fm.removeItem(at: folder.appending(path: name))
    }
  }

  private static func botKeys(in s: State, scope: String) -> Set<AvatarKey> {
    var result = Set<AvatarKey>()
    for key in s.memory.keys where key.botScope == scope { result.insert(key) }
    for key in s.failures.keys where key.botScope == scope { result.insert(key) }
    for key in s.diskMisses where key.botScope == scope { result.insert(key) }
    for key in s.inFlight.keys where key.botScope == scope { result.insert(key) }
    for key in s.pendingStores.keys where key.botScope == scope { result.insert(key) }
    return result
  }

  private static func generationToken(for key: AvatarKey, in s: State) -> GenerationToken {
    GenerationToken(
      global: s.globalGeneration,
      key: s.keyGeneration[key] ?? 0,
      account: key.accountId.flatMap { s.accountGeneration[$0] } ?? 0,
      remote: key.isRemote ? s.remoteGeneration : 0,
      bot: key.botScope.flatMap { s.botGeneration[$0] } ?? 0)
  }

  private static func storeMemory(_ s: inout State, key: AvatarKey, entry: MemoryEntry, limit: Int) {
    s.memory[key] = entry
    touchOrder(&s.order, key: key)
    while s.order.count > limit {
      let oldest = s.order.removeFirst()
      s.memory.removeValue(forKey: oldest)
    }
  }

  private static func recordFailure(_ s: inout State, key: AvatarKey, entry: FailureEntry, limit: Int) {
    s.failures[key] = entry
    touchOrder(&s.failureOrder, key: key)
    while s.failureOrder.count > limit {
      let oldest = s.failureOrder.removeFirst()
      s.failures.removeValue(forKey: oldest)
    }
  }

  private static func removeFailure(_ s: inout State, key: AvatarKey) {
    if s.failures.removeValue(forKey: key) != nil {
      s.failureOrder.removeAll { $0 == key }
    }
  }

  private static func recordDiskMiss(_ s: inout State, key: AvatarKey, limit: Int) {
    s.diskMisses.insert(key)
    touchOrder(&s.diskMissOrder, key: key)
    while s.diskMissOrder.count > limit {
      let oldest = s.diskMissOrder.removeFirst()
      s.diskMisses.remove(oldest)
    }
  }

  private static func removeDiskMiss(_ s: inout State, key: AvatarKey) {
    if s.diskMisses.remove(key) != nil {
      s.diskMissOrder.removeAll { $0 == key }
    }
  }

  private static func touchOrder(_ order: inout [AvatarKey], key: AvatarKey) {
    order.removeAll { $0 == key }
    order.append(key)
  }

  private static func readDiskBytes(
    _ file: URL,
    now: Date,
    maxBytes: Int,
    diskRetention: TimeInterval
  ) -> (data: Data, modifiedAt: Date)? {
    guard
      let modified = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
    else { return nil }
    guard now.timeIntervalSince(modified) < diskRetention else {
      try? FileManager.default.removeItem(at: file)
      return nil
    }
    guard let data = try? Data(contentsOf: file), !data.isEmpty, data.count <= maxBytes else {
      try? FileManager.default.removeItem(at: file)
      return nil
    }
    return (data, modified)
  }

  private static func writeDiskFile(data: Data, name: String, folder: URL, modifiedAt: Date) {
    let file = folder.appending(path: name)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try? data.write(to: file, options: .atomic)
    try? FileManager.default.setAttributes([.modificationDate: modifiedAt], ofItemAtPath: file.path)
  }
}

/// Refuses HTTPS-to-HTTP downgrades, non-http(s) schemes, and excessive redirect chains while
/// allowing normal HTTPS redirects (such as `github.com/<user>.png` -> `avatars.githubusercontent.com`).
final class AvatarRedirectGuard: NSObject, URLSessionTaskDelegate, Sendable {
  private let redirects = Mutex(0)
  static let maxRedirects = 5

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? {
    guard Self.isAllowedRedirect(from: response.url, to: request.url) else {
      return nil
    }
    let allowed = redirects.withLock { count -> Bool in
      guard count < Self.maxRedirects else { return false }
      count += 1
      return true
    }
    return allowed ? request : nil
  }

  static func isAllowedRedirect(from source: URL?, to target: URL?) -> Bool {
    guard let target, let targetScheme = target.scheme?.lowercased(),
      targetScheme == "https" || targetScheme == "http",
      target.host != nil
    else { return false }
    if source?.scheme?.lowercased() == "https", targetScheme != "https" {
      return false
    }
    return true
  }
}

/// Identifies a GitHub author lookup on a specific host (`git.avatarUrl`).
public struct GitAuthorKey: Hashable, Sendable {
  public let hostId: String
  public let login: String

  public init(hostId: String, login: String) {
    self.hostId = hostId
    self.login = login.lowercased()
  }
}

/// Synchronous lookup state for resolving a GitHub author login to its avatar URL.
public enum GitAvatarURLState: Equatable, Sendable {
  /// Lookup has not settled yet (show neutral placeholder while resolving).
  case loading
  /// Resolved to a valid remote avatar URL.
  case url(URL)
  /// Host has no avatar for this login or does not support `git.avatarUrl` (show fallback initial).
  case missing
}

/// Deduplicated, TTL-backed cache for `git.avatarUrl` RPC lookups so reopening a pull request or
/// issue sheet shows previously resolved GitHub author avatars on the first frame.
public final class GitAvatarURLCache: Sendable {
  public static var entryTTL: TimeInterval { 10 * 60 }
  public static var failureBackoff: TimeInterval { 30 }
  public static var maxEntries: Int { 256 }

  public typealias Clock = @Sendable () -> Date

  private enum ResolveAction {
    case settled(GitAvatarURLState)
    case awaitTask(Task<URL?, Never>)
  }

  private struct Entry {
    let url: URL?
    let expiresAt: Date
  }

  private struct InFlightEntry {
    let id: UInt64
    let task: Task<URL?, Never>
  }

  private struct State: @unchecked Sendable {
    var entries: [GitAuthorKey: Entry] = [:]
    var order: [GitAuthorKey] = []
    var inFlight: [GitAuthorKey: InFlightEntry] = [:]
    var nextLoadId: UInt64 = 0
    var globalGeneration: UInt64 = 0
    var hostGeneration: [String: UInt64] = [:]
  }

  private let entryTTL: TimeInterval
  private let failureBackoff: TimeInterval
  private let maxEntries: Int
  private let now: Clock
  private let state = Mutex(State())

  public init(
    entryTTL: TimeInterval = GitAvatarURLCache.entryTTL,
    failureBackoff: TimeInterval = GitAvatarURLCache.failureBackoff,
    maxEntries: Int = GitAvatarURLCache.maxEntries,
    now: @escaping Clock = Date.init
  ) {
    self.entryTTL = entryTTL
    self.failureBackoff = failureBackoff
    self.maxEntries = maxEntries
    self.now = now
  }

  /// Synchronously reads the resolved URL state for `key`.
  public func state(for key: GitAuthorKey) -> GitAvatarURLState {
    state.withLock { s in
      if let entry = s.entries[key] {
        Self.touch(&s.order, key: key)
        if let url = entry.url { return .url(url) }
        return .missing
      }
      return .loading
    }
  }

  /// Resolves `key` via `resolve` if not yet cached or expired, deduplicating concurrent calls.
  @discardableResult
  public func resolve(
    for key: GitAuthorKey,
    using resolve: @escaping @Sendable () async throws -> String?
  ) async -> GitAvatarURLState {
    let current = now()

    let action = state.withLock { s -> ResolveAction in
      if let entry = s.entries[key], current < entry.expiresAt {
        Self.touch(&s.order, key: key)
        return .settled(entry.url.map(GitAvatarURLState.url) ?? .missing)
      }
      if let existing = s.inFlight[key] {
        return .awaitTask(existing.task)
      }
      let globalGen = s.globalGeneration
      let hostGen = s.hostGeneration[key.hostId] ?? 0
      s.nextLoadId &+= 1
      let loadId = s.nextLoadId
      let task = Task.detached(priority: .utility) { [self] () -> URL? in
        let result: Result<URL?, Error>
        do {
          let raw = try await resolve()
          if let raw, !raw.isEmpty, let url = URL(string: raw),
            let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", url.host != nil
          {
            result = .success(url)
          } else {
            result = .success(nil)
          }
        } catch {
          result = .failure(error)
        }
        let done = self.now()
        return self.state.withLock { s in
          if s.inFlight[key]?.id == loadId {
            s.inFlight.removeValue(forKey: key)
          }
          guard s.globalGeneration == globalGen, (s.hostGeneration[key.hostId] ?? 0) == hostGen else { return nil }
          switch result {
          case .success(let url):
            let entry = Entry(url: url, expiresAt: done.addingTimeInterval(self.entryTTL))
            Self.store(&s, key: key, entry: entry, limit: self.maxEntries)
            return url
          case .failure:
            // Preserve a previously resolved URL if a refresh fails transiently.
            if let existing = s.entries[key], let url = existing.url {
              let entry = Entry(url: url, expiresAt: done.addingTimeInterval(self.failureBackoff))
              Self.store(&s, key: key, entry: entry, limit: self.maxEntries)
              return url
            }
            let entry = Entry(url: nil, expiresAt: done.addingTimeInterval(self.failureBackoff))
            Self.store(&s, key: key, entry: entry, limit: self.maxEntries)
            return nil
          }
        }
      }
      s.inFlight[key] = InFlightEntry(id: loadId, task: task)
      return .awaitTask(task)
    }

    switch action {
    case .settled(let resolved):
      return resolved
    case .awaitTask(let task):
      _ = await task.value
      return state(for: key)
    }
  }

  /// Clears cached URL lookups for a host.
  public func forgetHost(_ hostId: String) {
    let tasks = state.withLock { s -> [Task<URL?, Never>] in
      s.hostGeneration[hostId, default: 0] &+= 1
      let keys = s.entries.keys.filter { $0.hostId == hostId }
      for key in keys { s.entries.removeValue(forKey: key) }
      s.order.removeAll { $0.hostId == hostId }
      var cancelled: [Task<URL?, Never>] = []
      for key in Array(s.inFlight.keys) where key.hostId == hostId {
        if let entry = s.inFlight.removeValue(forKey: key) { cancelled.append(entry.task) }
      }
      return cancelled
    }
    for task in tasks { task.cancel() }
  }

  /// Clears all cached GitHub author URL lookups and cancels in-flight RPCs (e.g. on sign-out).
  @discardableResult
  public func clear() -> [GitAuthorKey] {
    let (keys, tasks) = state.withLock { s -> ([GitAuthorKey], [Task<URL?, Never>]) in
      s.globalGeneration &+= 1
      let keys = Array(Set(s.entries.keys).union(s.inFlight.keys))
      let tasks = s.inFlight.values.map(\.task)
      s.entries.removeAll()
      s.order.removeAll()
      s.inFlight.removeAll()
      return (keys, tasks)
    }
    for task in tasks { task.cancel() }
    return keys
  }

  private static func store(_ s: inout State, key: GitAuthorKey, entry: Entry, limit: Int) {
    s.entries[key] = entry
    touch(&s.order, key: key)
    while s.order.count > limit {
      let oldest = s.order.removeFirst()
      s.entries.removeValue(forKey: oldest)
    }
  }

  private static func touch(_ order: inout [GitAuthorKey], key: GitAuthorKey) {
    order.removeAll { $0 == key }
    order.append(key)
  }
}
