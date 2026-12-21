import CryptoKit
import Foundation
import Synchronization

/// Identifies a cached avatar picture while keeping separate accounts, remote authors, and
/// host-owned Bot photos strictly isolated from one another.
public enum AvatarKey: Hashable, Sendable {
  /// A signed-in account's avatar, partitioned by account id so switching accounts can never
  /// surface a previous account's picture even when the URL matches.
  case account(id: String, url: URL)
  /// A public remote avatar URL (such as a GitHub pull request or issue author photo).
  case remote(URL)
  /// A custom uploaded Bot photo on a specific host, versioned by filename.
  case bot(hostId: String, botId: String, file: String)

  /// Deterministic, ASCII-safe filename used on disk inside the avatar cache folder.
  public var diskFileName: String {
    switch self {
    case .account(let id, let url):
      "\(Self.accountDiskPrefix(id: id))\(Self.hashHex(url.absoluteString, bytes: 16))"
    case .remote(let url):
      "r-\(Self.hashHex(url.absoluteString, bytes: 24))"
    case .bot(let hostId, let botId, let file):
      "\(Self.botDiskPrefix(hostId: hostId, botId: botId))\(Self.hashHex(file, bytes: 16))"
    }
  }

  public static func accountDiskPrefix(id: String) -> String {
    "a-\(hashHex(id, bytes: 16))-"
  }

  public static func botDiskPrefix(hostId: String, botId: String) -> String {
    "b-\(hashHex("\(hostId)\0\(botId)", bytes: 16))-"
  }

  fileprivate var accountId: String? {
    if case .account(let id, _) = self { return id }
    return nil
  }

  fileprivate var botScope: String? {
    if case .bot(let hostId, let botId, _) = self { return "\(hostId)\0\(botId)" }
    return nil
  }

  private static func hashHex(_ text: String, bytes: Int) -> String {
    let digest = SHA256.hash(data: Data(text.utf8))
    return digest.prefix(bytes).map { String(format: "%02x", $0) }.joined()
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

/// The display state of one avatar slot, readable synchronously on the first frame.
public enum AvatarPhase<Image: Sendable>: Sendable {
  /// No source exists or loading settled without a picture: draw the fallback (initial or icon).
  case empty
  /// First load is still pending with no cached picture yet: draw a neutral same-size placeholder.
  case loading
  /// A picture is ready from memory, disk, or network: draw it immediately with no placeholder.
  case ready(Image)
}

extension AvatarPhase: Equatable where Image: Equatable {}

/// Memory- and disk-backed avatar cache with synchronous reads for first-frame rendering,
/// stale-while-revalidate background refreshes, request deduplication, failure backoff, and
/// per-account / per-Bot eviction.
public final class AvatarCache<Image: Sendable>: Sendable {
  /// Maximum image payload kept in memory or on disk.
  public static var maxBytes: Int { 2 * 1024 * 1024 }
  /// Maximum decoded pictures kept in memory at once.
  public static var maxMemoryEntries: Int { 128 }
  /// Maximum cached files kept on disk at once.
  public static var maxDiskEntries: Int { 256 }
  /// Soft freshness window before a cached picture silently revalidates in the background.
  public static var refreshInterval: TimeInterval { 10 * 60 }
  /// Maximum age a disk-cached picture is served before expiring.
  public static var diskRetention: TimeInterval { 14 * 86_400 }
  /// Backoff after a definitive miss (404 / non-image / undecodable).
  public static var missBackoff: TimeInterval { 10 * 60 }
  /// Backoff after a transient transport error.
  public static var failureBackoff: TimeInterval { 30 }

  public typealias Clock = @Sendable () -> Date
  public typealias Decoder = @Sendable (Data) -> Image?
  public typealias Fetcher = @Sendable () async -> AvatarFetchResult

  private enum LoadAction {
    case settled(AvatarPhase<Image>)
    case awaitTask(Task<Image?, Never>)
  }

  private enum DiskOp {
    case none
    case write(Data, String, Date)
    case remove(String)
  }

  private struct MemoryEntry {
    let image: Image
    let cachedAt: Date
    let refreshAt: Date
  }

  private struct FailureEntry {
    let until: Date
    let isMissing: Bool
  }

  private struct GenerationToken: Equatable {
    let global: UInt64
    let key: UInt64
    let account: UInt64
    let bot: UInt64
  }

  private struct InFlightEntry {
    let id: UInt64
    let task: Task<Image?, Never>
  }

  private struct State: @unchecked Sendable {
    var memory: [AvatarKey: MemoryEntry] = [:]
    var order: [AvatarKey] = []
    var failures: [AvatarKey: FailureEntry] = [:]
    var inFlight: [AvatarKey: InFlightEntry] = [:]
    var nextLoadId: UInt64 = 0
    var inFlightJoinCount = 0
    var diskIndex: Set<String> = []
    var diskIndexLoaded = false
    var globalGeneration: UInt64 = 0
    var keyGeneration: [AvatarKey: UInt64] = [:]
    var accountGeneration: [String: UInt64] = [:]
    var botGeneration: [String: UInt64] = [:]
  }

  private let folder: URL?
  private let maxBytes: Int
  private let maxMemoryEntries: Int
  private let maxDiskEntries: Int
  private let refreshInterval: TimeInterval
  private let diskRetention: TimeInterval
  private let missBackoff: TimeInterval
  private let failureBackoff: TimeInterval
  private let now: Clock
  private let decode: Decoder
  private let state = Mutex(State())

  // Explicit nonisolated deinit avoids the synthesized back-deployed MainActor isolated deinit
  // crash on generic classes in Swift 6.3 under -O for iOS 18 targets (swiftlang/swift#87462).
  nonisolated deinit {}

  public init(
    folder: URL? = nil,
    maxBytes: Int = AvatarCache.maxBytes,
    maxMemoryEntries: Int = AvatarCache.maxMemoryEntries,
    maxDiskEntries: Int = AvatarCache.maxDiskEntries,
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
    self.refreshInterval = refreshInterval
    self.diskRetention = diskRetention
    self.missBackoff = missBackoff
    self.failureBackoff = failureBackoff
    self.now = now
    self.decode = decode
  }

  /// Synchronously returns the current display phase for `key`.
  ///
  /// When a previously fetched picture is present in memory or on disk, this returns `.ready`
  /// immediately on the first frame so callers never flash a placeholder or fallback initial.
  public func phase(for key: AvatarKey) -> AvatarPhase<Image> {
    let check = state.withLock { s -> (phase: AvatarPhase<Image>?, diskCheck: (URL, GenerationToken)?) in
      if let entry = s.memory[key] {
        Self.touchOrder(&s.order, key: key)
        return (.ready(entry.image), nil)
      }
      if let folder = self.folder {
        Self.ensureDiskIndexLoaded(&s, folder: folder)
        let name = key.diskFileName
        if s.diskIndex.contains(name) {
          let token = Self.generationToken(for: key, in: s)
          return (nil, (folder.appending(path: name), token))
        }
      }
      if s.failures[key] != nil {
        return (.empty, nil)
      }
      return (.loading, nil)
    }

    if let immediate = check.phase {
      return immediate
    }

    if let (file, token) = check.diskCheck {
      let current = now()
      if let disk = Self.readDiskFile(
        file, now: current, maxBytes: maxBytes, diskRetention: diskRetention, decode: decode)
      {
        return state.withLock { s in
          if let entry = s.memory[key] {
            Self.touchOrder(&s.order, key: key)
            return .ready(entry.image)
          }
          guard Self.generationToken(for: key, in: s) == token else {
            return s.failures[key] != nil ? .empty : .loading
          }
          let effectiveCachedAt = min(disk.modifiedAt, current)
          let entry = MemoryEntry(
            image: disk.image,
            cachedAt: effectiveCachedAt,
            refreshAt: effectiveCachedAt.addingTimeInterval(refreshInterval))
          Self.storeMemory(&s, key: key, entry: entry, limit: maxMemoryEntries)
          s.failures.removeValue(forKey: key)
          return .ready(disk.image)
        }
      } else {
        // Disk entry was expired, unreadable, or corrupt: remove it and fall through cleanly.
        try? FileManager.default.removeItem(at: file)
        return state.withLock { s in
          s.diskIndex.remove(key.diskFileName)
          if let entry = s.memory[key] {
            Self.touchOrder(&s.order, key: key)
            return .ready(entry.image)
          }
          return s.failures[key] != nil ? .empty : .loading
        }
      }
    }

    return .loading
  }

  /// Synchronously stores raw bytes into both memory and disk caches, returning the decoded image
  /// if valid. Useful immediately after uploading a new Bot photo so no round-trip is needed.
  @discardableResult
  public func store(_ data: Data, for key: AvatarKey) -> Image? {
    guard !data.isEmpty, data.count <= maxBytes, let image = decode(data) else { return nil }
    let timestamp = now()
    state.withLock { s in
      let entry = MemoryEntry(
        image: image,
        cachedAt: timestamp,
        refreshAt: timestamp.addingTimeInterval(refreshInterval))
      Self.storeMemory(&s, key: key, entry: entry, limit: maxMemoryEntries)
      s.failures.removeValue(forKey: key)
      if let folder = self.folder {
        Self.ensureDiskIndexLoaded(&s, folder: folder)
        s.diskIndex.insert(key.diskFileName)
      }
    }
    if let folder = self.folder {
      Self.writeDiskFile(data: data, name: key.diskFileName, folder: folder, modifiedAt: timestamp)
      trimDiskCacheIfNeeded(folder: folder)
    }
    return image
  }

  /// Whether a background or initial load should be triggered for `key` right now.
  public func needsLoad(for key: AvatarKey) -> Bool {
    _ = phase(for: key)
    let current = now()
    return state.withLock { s in
      if s.inFlight[key] != nil { return false }
      if let entry = s.memory[key] {
        if current < entry.refreshAt { return false }
      }
      if let failure = s.failures[key], current < failure.until {
        return false
      }
      return true
    }
  }

  /// Number of times a `load` call attached to an already in-flight fetch (for deterministic tests).
  var inFlightJoinCount: Int {
    state.withLock { $0.inFlightJoinCount }
  }

  /// Ensures `key` is loaded or revalidated if stale, deduplicating concurrent requests for the
  /// same key. Returns the resulting phase once settled.
  @discardableResult
  public func load(for key: AvatarKey, fetch: @escaping Fetcher) async -> AvatarPhase<Image> {
    // Hydrate from disk synchronously first so fresh disk entries never hit the network.
    _ = phase(for: key)
    let current = now()

    let action = state.withLock { s -> LoadAction in
      if let entry = s.memory[key], current < entry.refreshAt {
        Self.touchOrder(&s.order, key: key)
        return .settled(.ready(entry.image))
      }
      if let failure = s.failures[key], current < failure.until {
        if let entry = s.memory[key] {
          return .settled(.ready(entry.image))
        }
        return .settled(.empty)
      }
      if let existing = s.inFlight[key] {
        s.inFlightJoinCount += 1
        return .awaitTask(existing.task)
      }
      let token = Self.generationToken(for: key, in: s)
      s.nextLoadId &+= 1
      let loadId = s.nextLoadId
      // Detached so a disappearing view does not abort a fetch shared by another screen;
      // explicit invalidation (`forget*` / `clear`) cancels it directly.
      let task = Task.detached(priority: .utility) { [self] () -> Image? in
        let result = await fetch()
        if Task.isCancelled {
          self.clearInFlight(for: key, loadId: loadId)
          return nil
        }
        return self.finishLoad(key: key, loadId: loadId, token: token, result: result)
      }
      s.inFlight[key] = InFlightEntry(id: loadId, task: task)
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

  /// Removes a single key from memory and disk and cancels any in-flight load for it.
  public func forget(_ key: AvatarKey) {
    let task = state.withLock { s -> Task<Image?, Never>? in
      s.keyGeneration[key, default: 0] &+= 1
      s.memory.removeValue(forKey: key)
      s.order.removeAll { $0 == key }
      s.failures.removeValue(forKey: key)
      s.diskIndex.remove(key.diskFileName)
      return s.inFlight.removeValue(forKey: key)?.task
    }
    task?.cancel()
    if let folder {
      try? FileManager.default.removeItem(at: folder.appending(path: key.diskFileName))
    }
  }

  /// Evicts all memory and disk entries for `accountId` and cancels its in-flight loads so a
  /// sign-out or account switch can never reveal or repopulate the previous account's picture.
  @discardableResult
  public func forgetAccount(_ accountId: String) -> [AvatarKey] {
    let prefix = AvatarKey.accountDiskPrefix(id: accountId)
    let (keys, tasks, filesToDelete) = state.withLock { s -> ([AvatarKey], [Task<Image?, Never>], [String]) in
      s.accountGeneration[accountId, default: 0] &+= 1
      var affected = Set<AvatarKey>()
      for key in s.memory.keys where key.accountId == accountId { affected.insert(key) }
      for key in s.failures.keys where key.accountId == accountId { affected.insert(key) }
      for key in s.inFlight.keys where key.accountId == accountId { affected.insert(key) }
      var cancelled: [Task<Image?, Never>] = []
      for key in affected {
        s.memory.removeValue(forKey: key)
        s.failures.removeValue(forKey: key)
        if let entry = s.inFlight.removeValue(forKey: key) { cancelled.append(entry.task) }
      }
      s.order.removeAll { $0.accountId == accountId }
      if let folder = self.folder {
        Self.ensureDiskIndexLoaded(&s, folder: folder)
      }
      let matchingFiles = s.diskIndex.filter { $0.hasPrefix(prefix) }
      for file in matchingFiles { s.diskIndex.remove(file) }
      return (Array(affected), cancelled, Array(matchingFiles))
    }
    for task in tasks { task.cancel() }
    if let folder {
      for file in filesToDelete {
        try? FileManager.default.removeItem(at: folder.appending(path: file))
      }
    }
    return keys
  }

  /// Evicts all cached custom photos for a specific Bot on a host (across any filename version).
  @discardableResult
  public func forgetBot(hostId: String, botId: String) -> [AvatarKey] {
    let scope = "\(hostId)\0\(botId)"
    let prefix = AvatarKey.botDiskPrefix(hostId: hostId, botId: botId)
    let (keys, tasks, filesToDelete) = state.withLock { s -> ([AvatarKey], [Task<Image?, Never>], [String]) in
      s.botGeneration[scope, default: 0] &+= 1
      var affected = Set<AvatarKey>()
      for key in s.memory.keys where key.botScope == scope { affected.insert(key) }
      for key in s.failures.keys where key.botScope == scope { affected.insert(key) }
      for key in s.inFlight.keys where key.botScope == scope { affected.insert(key) }
      var cancelled: [Task<Image?, Never>] = []
      for key in affected {
        s.memory.removeValue(forKey: key)
        s.failures.removeValue(forKey: key)
        if let entry = s.inFlight.removeValue(forKey: key) { cancelled.append(entry.task) }
      }
      s.order.removeAll { $0.botScope == scope }
      if let folder = self.folder {
        Self.ensureDiskIndexLoaded(&s, folder: folder)
      }
      let matchingFiles = s.diskIndex.filter { $0.hasPrefix(prefix) }
      for file in matchingFiles { s.diskIndex.remove(file) }
      return (Array(affected), cancelled, Array(matchingFiles))
    }
    for task in tasks { task.cancel() }
    if let folder {
      for file in filesToDelete {
        try? FileManager.default.removeItem(at: folder.appending(path: file))
      }
    }
    return keys
  }

  /// Evicts all entries from memory and disk and cancels all in-flight loads.
  public func clear() {
    let (tasks, filesToDelete) = state.withLock { s -> ([Task<Image?, Never>], [String]) in
      s.globalGeneration &+= 1
      let tasks = s.inFlight.values.map(\.task)
      s.inFlight.removeAll()
      s.memory.removeAll()
      s.order.removeAll()
      s.failures.removeAll()
      if let folder = self.folder {
        Self.ensureDiskIndexLoaded(&s, folder: folder)
      }
      let files = Array(s.diskIndex)
      s.diskIndex.removeAll()
      return (tasks, files)
    }
    for task in tasks { task.cancel() }
    if let folder {
      for file in filesToDelete {
        try? FileManager.default.removeItem(at: folder.appending(path: file))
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

  private func finishLoad(key: AvatarKey, loadId: UInt64, token: GenerationToken, result: AvatarFetchResult) -> Image? {
    let decodedImage: Image?
    let validBytes: Data?
    let normalizedResult: AvatarFetchResult
    switch result {
    case .image(let data) where !data.isEmpty && data.count <= maxBytes:
      if let image = decode(data) {
        decodedImage = image
        validBytes = data
        normalizedResult = .image(data)
      } else {
        decodedImage = nil
        validBytes = nil
        normalizedResult = .missing
      }
    case .image:
      decodedImage = nil
      validBytes = nil
      normalizedResult = .missing
    case .missing:
      decodedImage = nil
      validBytes = nil
      normalizedResult = .missing
    case .failure:
      decodedImage = nil
      validBytes = nil
      normalizedResult = .failure
    }

    let done = now()

    let (returned, diskOp) = state.withLock { s -> (Image?, DiskOp) in
      if s.inFlight[key]?.id == loadId {
        s.inFlight.removeValue(forKey: key)
      }
      guard Self.generationToken(for: key, in: s) == token else {
        return (nil, .none)
      }
      switch normalizedResult {
      case .image:
        guard let image = decodedImage, let bytes = validBytes else { return (nil, .none) }
        let entry = MemoryEntry(
          image: image,
          cachedAt: done,
          refreshAt: done.addingTimeInterval(refreshInterval))
        Self.storeMemory(&s, key: key, entry: entry, limit: maxMemoryEntries)
        s.failures.removeValue(forKey: key)
        if let folder = self.folder {
          Self.ensureDiskIndexLoaded(&s, folder: folder)
          s.diskIndex.insert(key.diskFileName)
          return (image, .write(bytes, key.diskFileName, done))
        }
        return (image, .none)
      case .missing:
        s.failures[key] = FailureEntry(until: done.addingTimeInterval(missBackoff), isMissing: true)
        s.memory.removeValue(forKey: key)
        s.order.removeAll { $0 == key }
        let name = key.diskFileName
        let hadDisk = s.diskIndex.remove(name) != nil
        return (nil, hadDisk ? .remove(name) : .none)
      case .failure:
        s.failures[key] = FailureEntry(until: done.addingTimeInterval(failureBackoff), isMissing: false)
        // Retain any previously cached picture when a background revalidation fails offline.
        return (s.memory[key]?.image, .none)
      }
    }

    if let folder {
      switch diskOp {
      case .none:
        break
      case .write(let bytes, let name, let modifiedAt):
        Self.writeDiskFile(data: bytes, name: name, folder: folder, modifiedAt: modifiedAt)
        trimDiskCacheIfNeeded(folder: folder)
      case .remove(let name):
        try? FileManager.default.removeItem(at: folder.appending(path: name))
      }
    }
    return returned
  }

  private func clearInFlight(for key: AvatarKey, loadId: UInt64) {
    state.withLock { s in
      if s.inFlight[key]?.id == loadId {
        s.inFlight.removeValue(forKey: key)
      }
    }
  }

  private func trimDiskCacheIfNeeded(folder: URL) {
    let count = state.withLock { $0.diskIndex.count }
    guard count > maxDiskEntries else { return }
    let fm = FileManager.default
    guard
      let urls = try? fm.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: [.contentModificationDateKey], options: [.skipsHiddenFiles])
    else { return }
    guard urls.count > maxDiskEntries else { return }
    let sorted = urls.sorted { lhs, rhs in
      let lDate =
        (try? lhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
      let rDate =
        (try? rhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
      return lDate < rDate
    }
    let excess = sorted.count - maxDiskEntries
    let removedNames = sorted.prefix(excess).map { url -> String in
      try? fm.removeItem(at: url)
      return url.lastPathComponent
    }
    state.withLock { s in
      for name in removedNames { s.diskIndex.remove(name) }
    }
  }

  private static func generationToken(for key: AvatarKey, in s: State) -> GenerationToken {
    GenerationToken(
      global: s.globalGeneration,
      key: s.keyGeneration[key] ?? 0,
      account: key.accountId.flatMap { s.accountGeneration[$0] } ?? 0,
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

  private static func touchOrder(_ order: inout [AvatarKey], key: AvatarKey) {
    order.removeAll { $0 == key }
    order.append(key)
  }

  private static func ensureDiskIndexLoaded(_ s: inout State, folder: URL) {
    guard !s.diskIndexLoaded else { return }
    s.diskIndexLoaded = true
    if let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) {
      s.diskIndex = Set(names.filter { !$0.hasPrefix(".") })
    }
  }

  private static func readDiskFile(
    _ file: URL,
    now: Date,
    maxBytes: Int,
    diskRetention: TimeInterval,
    decode: Decoder
  ) -> (image: Image, modifiedAt: Date)? {
    guard
      let modified = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
      now.timeIntervalSince(modified) < diskRetention,
      let data = try? Data(contentsOf: file),
      !data.isEmpty,
      data.count <= maxBytes,
      let image = decode(data)
    else { return nil }
    return (image, modified)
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
          guard (s.hostGeneration[key.hostId] ?? 0) == hostGen else { return nil }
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
