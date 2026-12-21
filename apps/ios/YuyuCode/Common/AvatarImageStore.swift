import SwiftUI
import UIKit
import YuyuKit

/// Shared in-memory and on-disk avatar cache for SwiftUI views.
///
/// Reads are synchronous so any avatar previously loaded in this session or persisted on disk
/// renders on the first frame without a placeholder or fallback flash. Per-key observation ensures
/// only views displaying a given avatar redraw when its fetch settles.
@MainActor
final class AvatarImageStore {
  static let shared = AvatarImageStore()

  static let folder = URL.cachesDirectory.appending(path: "Avatars", directoryHint: .isDirectory)

  private let cache: AvatarCache<UIImage>
  private let session: URLSession
  private let revisions = ObservedByKey<AvatarKey, Int>()
  private let gitURLCache = GitAvatarURLCache()
  private let gitRevisions = ObservedByKey<GitAuthorKey, Int>()

  private init() {
    self.session = AvatarCache<UIImage>.makeEphemeralSession()
    self.cache = AvatarCache<UIImage>(
      folder: Self.folder,
      decode: { UIImage(data: $0) })
  }

  /// Synchronously returns the display phase for `key` and subscribes the calling view to updates
  /// for that key alone.
  func phase(for key: AvatarKey) -> AvatarPhase<UIImage> {
    _ = revisions[key]
    return cache.phase(for: key)
  }

  /// Loads or revalidates a remote avatar URL (`.account` or `.remote`) when needed.
  func loadRemote(for key: AvatarKey) async {
    let url: URL
    switch key {
    case .account(_, let remoteURL), .remote(let remoteURL):
      url = remoteURL
    case .bot:
      return
    }
    guard cache.needsLoad(for: key) else { return }
    let session = self.session
    _ = await cache.load(for: key) {
      await AvatarCache<UIImage>.fetchRemote(url: url, session: session)
    }
    bump(key)
  }

  /// Loads or revalidates a custom Bot photo via its host RPC loader when needed.
  func loadCustom(for key: AvatarKey, fetch: @escaping @Sendable () async -> AvatarFetchResult) async {
    guard cache.needsLoad(for: key) else { return }
    _ = await cache.load(for: key, fetch: fetch)
    bump(key)
  }

  /// Warms the signed-in account's avatar in the background so screens that open later already hit
  /// memory on their first frame.
  func prefetch(accountId: String, url: URL) {
    let key = AvatarKey.account(id: accountId, url: url)
    guard cache.needsLoad(for: key) else { return }
    Task { await loadRemote(for: key) }
  }

  /// Synchronously populates the cache from local image bytes (for example right after uploading a
  /// Bot photo) and notifies observers of `key`.
  func store(_ data: Data, for key: AvatarKey) {
    if cache.store(data, for: key) != nil {
      bump(key)
    }
  }

  /// Evicts one cached avatar key and notifies any view observing it.
  func forget(_ key: AvatarKey) {
    cache.forget(key)
    bump(key)
  }

  /// Evicts all cached avatars (memory + disk) and cancels in-flight loads for `accountId`.
  func forgetAccount(_ accountId: String) {
    let affected = cache.forgetAccount(accountId)
    for key in affected {
      bump(key)
    }
  }

  /// Evicts all cached photos for a Bot across filename versions.
  func forgetBot(hostId: String, botId: String) {
    let affected = cache.forgetBot(hostId: hostId, botId: botId)
    for key in affected {
      bump(key)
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
      gitRevisions[key] = (gitRevisions[key] ?? 0) + 1
    }
    if case .url(let url) = after {
      await loadRemote(for: .remote(url))
    }
  }

  private func bump(_ key: AvatarKey) {
    revisions[key] = (revisions[key] ?? 0) + 1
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
/// Draws a cached picture synchronously on frame 1 (from memory or disk), shows a neutral
/// same-size placeholder while a first load or upstream URL lookup is pending, and renders
/// `fallback` only when no source exists or loading settled without a picture.
struct AvatarPicture<ClipShape: Shape, ImageContent: View, Fallback: View>: View {
  private struct LoadTrigger: Equatable {
    let key: AvatarKey?
    let canLoad: Bool
  }

  let key: AvatarKey?
  var pending = false
  var canLoad = true
  let shape: ClipShape
  var loader: (@Sendable () async -> AvatarFetchResult)? = nil
  @ViewBuilder let image: (UIImage) -> ImageContent
  @ViewBuilder let fallback: () -> Fallback

  var body: some View {
    Group {
      if let key {
        switch AvatarImageStore.shared.phase(for: key) {
        case .ready(let uiImage):
          image(uiImage)
        case .loading:
          if canLoad {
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
    .task(id: LoadTrigger(key: key, canLoad: canLoad)) {
      guard canLoad, let key else { return }
      if let loader {
        await AvatarImageStore.shared.loadCustom(for: key, fetch: loader)
      } else {
        await AvatarImageStore.shared.loadRemote(for: key)
      }
    }
  }
}

extension AvatarPicture where ImageContent == AnyView {
  init(
    key: AvatarKey?,
    pending: Bool = false,
    canLoad: Bool = true,
    shape: ClipShape,
    loader: (@Sendable () async -> AvatarFetchResult)? = nil,
    @ViewBuilder fallback: @escaping () -> Fallback
  ) {
    self.init(
      key: key,
      pending: pending,
      canLoad: canLoad,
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
