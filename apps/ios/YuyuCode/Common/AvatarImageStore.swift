import SwiftUI
import UIKit
import YuyuKit

/// Shared in-memory and on-disk avatar cache for SwiftUI views.
///
/// `phase(for:)` is a pure in-memory read so previously loaded avatars draw synchronously on the
/// first frame without touching disk or decoding on the main thread. Disk hydration, ImageIO
/// downsampling to display size, and disk writes all run off the main thread, and decoded bitmaps
/// are purged on system memory warnings.
@MainActor
final class AvatarImageStore {
  static let shared = AvatarImageStore()

  static let folder = URL.cachesDirectory.appending(path: "Avatars", directoryHint: .isDirectory)

  private let cache: AvatarCache<UIImage>
  private let session: URLSession
  private let revisions = ObservedByKey<AvatarKey, Int>()
  private let invalidations = ObservedByKey<AvatarKey, Int>()
  private let trimEpoch = ObservedValue<Int>()
  private let gitURLCache = GitAvatarURLCache()
  private let gitRevisions = ObservedByKey<GitAuthorKey, Int>()
  private var memoryWarningObserver: (any NSObjectProtocol)?

  private init() {
    self.session = AvatarCache<UIImage>.makeEphemeralSession()
    self.cache = AvatarCache<UIImage>(
      folder: Self.folder,
      decode: { data, maxPixelSize in
        AvatarImageDecoder.decodeThumbnail(from: data, maxPixelSize: maxPixelSize).map { UIImage(cgImage: $0) }
      })
    self.memoryWarningObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated {
        self?.trimMemory()
      }
    }
  }

  /// Synchronously returns the in-memory display phase for `key` and subscribes the calling view
  /// to updates for that key alone.
  func phase(for key: AvatarKey) -> AvatarPhase<UIImage> {
    _ = revisions[key]
    return cache.phase(for: key)
  }

  /// Whether a picture for `key` can draw now, subscribing the calling view to that key.
  func hasImage(for key: AvatarKey) -> Bool {
    if case .ready = phase(for: key) { return true }
    return false
  }

  /// Whether a disk-only hydration for `key` has already completed without finding a cached file.
  func isKnownDiskMiss(for key: AvatarKey) -> Bool {
    _ = revisions[key]
    return cache.isKnownDiskMiss(for: key)
  }

  /// Monotonic token observed by `AvatarPicture`'s `.task(id:)` so explicit invalidations or a
  /// memory-warning purge trigger re-hydration even when `key` stays unchanged.
  func reloadToken(for key: AvatarKey) -> Int {
    (invalidations[key] ?? 0) &+ (trimEpoch.value ?? 0)
  }

  /// Whether `key` already has a fresh decoded thumbnail in memory.
  func hasFreshMemoryImage(for key: AvatarKey) -> Bool {
    cache.hasFreshMemoryImage(for: key)
  }

  /// Releases decoded thumbnails from memory on a system memory warning while retaining disk files.
  func trimMemory() {
    cache.clearMemory()
    trimEpoch.value = (trimEpoch.value ?? 0) &+ 1
  }

  /// Loads or revalidates a remote avatar URL (`.account` or `.remote`) off the main thread.
  /// When `canFetch` is false, hydrates only from disk without issuing a network request.
  func loadRemote(
    for key: AvatarKey,
    maxPixelSize: Int = AvatarImageDecoder.defaultMaxPixelSize,
    canFetch: Bool = true
  ) async {
    let url: URL
    switch key {
    case .account(_, let remoteURL), .remote(let remoteURL):
      url = remoteURL
    case .bot:
      return
    }
    let effectiveCanFetch = canFetch && InstanceAvatarGate.shared.allows(url)
    guard cache.needsLoad(for: key, maxPixelSize: maxPixelSize, canFetch: effectiveCanFetch) else { return }
    let session = self.session
    _ = await cache.load(
      for: key,
      maxPixelSize: maxPixelSize,
      canFetch: effectiveCanFetch,
      onUpdate: { [weak self] in
        Task { @MainActor in self?.bump(key) }
      }
    ) {
      await AvatarCache<UIImage>.fetchRemote(url: url, session: session)
    }
    bump(key)
  }

  /// Loads or revalidates a custom Bot photo via its host RPC loader off the main thread.
  /// When `canFetch` is false (such as while connecting or when a host is offline), hydrates any
  /// previously cached file from disk without calling `fetch` or recording a failure backoff.
  func loadCustom(
    for key: AvatarKey,
    maxPixelSize: Int = AvatarImageDecoder.defaultMaxPixelSize,
    canFetch: Bool = true,
    fetch: (@Sendable () async -> AvatarFetchResult)?
  ) async {
    let allowNetwork = canFetch && fetch != nil
    guard cache.needsLoad(for: key, maxPixelSize: maxPixelSize, canFetch: allowNetwork) else { return }
    _ = await cache.load(
      for: key,
      maxPixelSize: maxPixelSize,
      canFetch: allowNetwork,
      onUpdate: { [weak self] in
        Task { @MainActor in self?.bump(key) }
      }
    ) {
      guard let fetch else { return .failure }
      return await fetch()
    }
    bump(key)
  }

  /// Warms the signed-in account's avatar in the background (hydrating from disk first when
  /// present) so screens that open later already hit memory on their first frame.
  func prefetch(accountId: String, url: URL) {
    guard InstanceAvatarGate.shared.allows(url) else { return }
    let key = AvatarKey.account(id: accountId, url: url)
    guard cache.needsLoad(for: key) else { return }
    Task { await loadRemote(for: key) }
  }

  /// Decodes raw bytes off the main thread, stores the thumbnail in memory, optionally prunes
  /// older sibling versions of the same Bot, writes original bytes to disk asynchronously, and
  /// notifies observers of `key`.
  func store(
    _ data: Data,
    for key: AvatarKey,
    maxPixelSize: Int = AvatarImageDecoder.defaultMaxPixelSize,
    pruneSiblingBotVersions: Bool = false
  ) async {
    if await cache.store(
      data, for: key, maxPixelSize: maxPixelSize, pruneSiblingBotVersions: pruneSiblingBotVersions)
      != nil
    {
      bump(key)
    }
  }

  /// Evicts one cached avatar key and triggers mounted views to re-evaluate.
  func forget(_ key: AvatarKey) {
    cache.forget(key)
    markInvalidated(key)
  }

  /// Evicts all cached avatars (memory + disk) for `accountId` AND shared `.remote` (`r-*`) entries
  /// and clears resolved GitHub author URLs so signing out or switching accounts leaves nothing behind.
  func forgetAccount(_ accountId: String) {
    let affected = cache.forgetAccount(accountId)
    for key in affected {
      markInvalidated(key)
    }
    let clearedGit = gitURLCache.clear()
    for key in clearedGit {
      gitRevisions[key] = (gitRevisions[key] ?? 0) &+ 1
    }
  }

  /// Evicts all cached photos for a Bot across filename and timestamp versions.
  func forgetBot(hostId: String, botId: String) {
    let affected = cache.forgetBot(hostId: hostId, botId: botId)
    for key in affected {
      markInvalidated(key)
    }
  }

  /// Invalidates stale versions of a Bot's photo while carrying over any currently displayed image
  /// under the new version key so background revalidation fetches the updated photo without flashing.
  func refreshBot(hostId: String, botId: String, file: String, version: String?) {
    let nextKey = AvatarKey.bot(hostId: hostId, botId: botId, file: file, version: version)
    let affected = cache.refreshBot(hostId: hostId, botId: botId, nextKey: nextKey)
    for key in affected {
      markInvalidated(key)
    }
  }

  /// Synchronously reads a GitHub author's resolved avatar URL state for `hostId` and `login`.
  func gitAuthorState(hostId: String, login: String) -> GitAvatarURLState {
    let key = GitAuthorKey(hostId: hostId, login: login)
    _ = gitRevisions[key]
    return gitURLCache.state(for: key)
  }

  /// Resolves a GitHub author login via `git.avatarUrl` and immediately starts fetching the image.
  func loadGitAuthor(
    hostId: String,
    login: String,
    resolve: @escaping @Sendable () async throws -> String?
  ) async {
    let key = GitAuthorKey(hostId: hostId, login: login)
    let before = gitURLCache.state(for: key)
    let after = await gitURLCache.resolve(for: key, using: resolve)
    if after != before {
      gitRevisions[key] = (gitRevisions[key] ?? 0) &+ 1
    }
    if case .url(let url) = after {
      await loadRemote(for: .remote(url))
    }
  }

  private func bump(_ key: AvatarKey) {
    revisions[key] = (revisions[key] ?? 0) &+ 1
  }

  private func markInvalidated(_ key: AvatarKey) {
    invalidations[key] = (invalidations[key] ?? 0) &+ 1
    bump(key)
  }
}

/// Neutral same-size placeholder shown only on a first load before any picture is cached.
struct AvatarPlaceholder<ClipShape: Shape>: View {
  let shape: ClipShape
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var dimmed = false

  var body: some View {
    shape
      .fill(Palette.selected)
      .opacity(dimmed ? 0.55 : 1)
      .onAppear {
        guard !reduceMotion else { return }
        withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
          dimmed = true
        }
      }
  }
}

/// Shared avatar picture view backed by `AvatarImageStore`.
///
/// Draws a cached thumbnail synchronously on frame 1 from memory, hydrates from disk off the main
/// thread even when `canLoad` is false (e.g. while a host is connecting or offline), shows a
/// neutral same-size placeholder while loading or connecting, and renders `fallback` only when no
/// source exists or loading/offline disk hydration settled without a picture.
struct AvatarPicture<ClipShape: Shape, ImageContent: View, Fallback: View>: View {
  private struct LoadTrigger: Equatable {
    let key: AvatarKey?
    let canLoad: Bool
    let reloadToken: Int
    let maxPixelSize: Int
  }

  let key: AvatarKey?
  var pending = false
  var canLoad = true
  var maxPixelSize = AvatarImageDecoder.defaultMaxPixelSize
  let shape: ClipShape
  var loader: (@Sendable () async -> AvatarFetchResult)? = nil
  @ViewBuilder let image: (UIImage) -> ImageContent
  @ViewBuilder let fallback: () -> Fallback

  var body: some View {
    let reloadToken = key.map { AvatarImageStore.shared.reloadToken(for: $0) } ?? 0
    Group {
      if let key {
        switch AvatarImageStore.shared.phase(for: key) {
        case .ready(let uiImage):
          image(uiImage)
        case .loading:
          if canLoad || pending || !AvatarImageStore.shared.isKnownDiskMiss(for: key) {
            AvatarPlaceholder(shape: shape)
          } else {
            fallback()
          }
        case .empty:
          fallback()
        }
      } else if pending {
        AvatarPlaceholder(shape: shape)
      } else {
        fallback()
      }
    }
    .clipShape(shape)
    .task(
      id: LoadTrigger(
        key: key, canLoad: canLoad, reloadToken: reloadToken, maxPixelSize: maxPixelSize)
    ) {
      guard let key else { return }
      if case .bot = key {
        await AvatarImageStore.shared.loadCustom(
          for: key, maxPixelSize: maxPixelSize, canFetch: canLoad, fetch: loader)
      } else if let loader {
        await AvatarImageStore.shared.loadCustom(
          for: key, maxPixelSize: maxPixelSize, canFetch: canLoad, fetch: loader)
      } else {
        await AvatarImageStore.shared.loadRemote(
          for: key, maxPixelSize: maxPixelSize, canFetch: canLoad)
      }
    }
  }
}

extension AvatarPicture where ImageContent == AnyView {
  init(
    key: AvatarKey?,
    pending: Bool = false,
    canLoad: Bool = true,
    maxPixelSize: Int = AvatarImageDecoder.defaultMaxPixelSize,
    shape: ClipShape,
    loader: (@Sendable () async -> AvatarFetchResult)? = nil,
    @ViewBuilder fallback: @escaping () -> Fallback
  ) {
    self.init(
      key: key,
      pending: pending,
      canLoad: canLoad,
      maxPixelSize: maxPixelSize,
      shape: shape,
      loader: loader,
      image: { uiImage in
        AnyView(
          Image(uiImage: uiImage)
            .resizable()
            .interpolation(.high)
            .scaledToFill()
        )
      },
      fallback: fallback)
  }
}
