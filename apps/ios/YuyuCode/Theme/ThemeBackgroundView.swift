import Synchronization
import YuyuKit
import SwiftUI
import UIKit

/// Renders a theme package's image background and overlay for an applicable surface (`window`,
/// `sidebar`, `thread`, or `composer`), respecting Reduce Transparency, Reduce Motion, and
/// protected trust surfaces.
struct ThemeBackgroundLayer: View {
  let region: YuyuThemeBackgroundRegion
  var fallbackRegion: YuyuThemeBackgroundRegion? = nil

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.yuyuProtectedSurface) private var protectedSurface
  @State private var themes = ThemeStore.shared

  var body: some View {
    let _ = themes.generation
    if !protectedSurface, !reduceTransparency,
      let resolved = activeBackground,
      let image = cachedImage(for: resolved)
    {
      GeometryReader { proxy in
        ZStack {
          imageView(image, fit: resolved.fit, position: resolved.position, size: proxy.size)
            .opacity(resolved.opacity)
            .blur(radius: resolved.blur)
            .clipped()

          if let overlay = resolved.overlay {
            Color(
              red: overlay.r,
              green: overlay.g,
              blue: overlay.b,
              opacity: overlay.a * resolved.overlayOpacity)
          }
        }
        .frame(width: proxy.size.width, height: proxy.size.height)
        .clipped()
      }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
  }

  private var activeBackground: YuyuResolvedBackground? {
    let mode: YuyuThemeMode = colorScheme == .dark ? .dark : .light
    if let direct = themes.resolvedBackground(
      for: region, mode: mode, reduceTransparency: reduceTransparency, reduceMotion: reduceMotion)
    {
      return direct
    }
    if let fallbackRegion {
      return themes.resolvedBackground(
        for: fallbackRegion, mode: mode, reduceTransparency: reduceTransparency, reduceMotion: reduceMotion)
    }
    return nil
  }

  private func cachedImage(for background: YuyuResolvedBackground) -> UIImage? {
    guard let url = themes.cachedAssetURL(for: background.assetPath) else { return nil }
    return ThemeBackgroundImageCache.shared.image(at: url, staticOnly: background.staticOnly)
  }

  @ViewBuilder
  private func imageView(_ image: UIImage, fit: YuyuThemeBackgroundFit, position: String, size: CGSize) -> some View {
    let alignment = Self.alignment(from: position)
    switch fit {
    case .cover:
      Image(uiImage: image)
        .resizable()
        .aspectRatio(contentMode: .fill)
        .frame(width: size.width, height: size.height, alignment: alignment)
    case .contain:
      Image(uiImage: image)
        .resizable()
        .aspectRatio(contentMode: .fit)
        .frame(width: size.width, height: size.height, alignment: alignment)
    case .fill:
      Image(uiImage: image)
        .resizable()
        .frame(width: size.width, height: size.height, alignment: alignment)
    case .tile:
      Image(uiImage: image)
        .resizable(resizingMode: .tile)
        .frame(width: size.width, height: size.height, alignment: alignment)
    }
  }

  private static func alignment(from position: String) -> Alignment {
    switch position.lowercased() {
    case "top": .top
    case "bottom": .bottom
    case "left": .leading
    case "right": .trailing
    case "top left", "left top": .topLeading
    case "top right", "right top": .topTrailing
    case "bottom left", "left bottom": .bottomLeading
    case "bottom right", "right bottom": .bottomTrailing
    default: .center
    }
  }
}

/// Lightweight in-memory image cache for decoded theme background files with background
/// downsampled prewarming and synchronous single-flight fallback so views never flash blank.
@MainActor
final class ThemeBackgroundImageCache {
  static let shared = ThemeBackgroundImageCache()

  private nonisolated final class DecodeSlot: @unchecked Sendable {
    let token = UUID()
    let result = Mutex<UIImage?>(nil)
    nonisolated init() {}
    nonisolated deinit {}
  }

  private nonisolated struct InFlight: @unchecked Sendable {
    let slot: DecodeSlot
    let workItem: DispatchWorkItem
  }

  private nonisolated struct State: @unchecked Sendable {
    var generation: UInt64 = 0
    var inFlight: [String: InFlight] = [:]
  }

  private nonisolated final class Backing: @unchecked Sendable {
    let cache = NSCache<NSString, UIImage>()
    let state = Mutex(State())
    let queue = DispatchQueue(
      label: "com.anzhiyu.yuyucode.theme-background-decode",
      qos: .userInitiated,
      attributes: .concurrent
    )

    nonisolated init() {
      cache.countLimit = 8
    }

    nonisolated deinit {}
  }

  private let backing = Backing()

  private init() {}

  /// Prewarms background images on a background queue at screen pixel bounds so the first render
  /// hits memory instead of decoding on the main thread.
  func prewarm(_ urls: [URL], staticOnly: Bool, maxPixelSize: Int? = nil) {
    guard !urls.isEmpty else { return }
    let limit = max(1, maxPixelSize ?? Self.screenMaxPixelSize())
    var workItems: [DispatchWorkItem] = []

    for url in urls {
      let key = Self.cacheKey(url: url, staticOnly: staticOnly)
      if backing.cache.object(forKey: key as NSString) != nil { continue }
      let work: DispatchWorkItem? = backing.state.withLock { state in
        if state.inFlight[key] != nil { return nil }
        let gen = state.generation
        let backing = self.backing
        let slot = DecodeSlot()
        let item = DispatchWorkItem(qos: .userInitiated) {
          #if DEBUG
            let bgStart = Speed2Probe.threadCpuMs()
          #endif
          let decoded = Self.decodeImage(at: url, staticOnly: staticOnly, maxPixelSize: limit)
          #if DEBUG
            let bgElapsed = max(0, Speed2Probe.threadCpuMs() - bgStart)
            Speed2Probe.update {
              $0.themeBgBgPrewarmCalls += 1
              $0.themeBgBgPrewarmCpuMs += bgElapsed
            }
          #endif
          slot.result.withLock { $0 = decoded }
          backing.state.withLock { state in
            if state.generation == gen, let decoded {
              backing.cache.setObject(decoded, forKey: key as NSString)
            }
            if state.inFlight[key]?.slot.token == slot.token {
              state.inFlight.removeValue(forKey: key)
            }
          }
        }
        state.inFlight[key] = InFlight(slot: slot, workItem: item)
        return item
      }
      if let work { workItems.append(work) }
    }

    for item in workItems {
      backing.queue.async(execute: item)
    }
  }

  func image(at url: URL, staticOnly: Bool) -> UIImage? {
    let key = Self.cacheKey(url: url, staticOnly: staticOnly)
    if let cached = backing.cache.object(forKey: key as NSString) {
      #if DEBUG
        Speed2Probe.update { $0.themeBgCacheHits += 1 }
      #endif
      return cached
    }

    let (inflight, generation): (InFlight?, UInt64) = backing.state.withLock { state in
      (state.inFlight[key], state.generation)
    }
    if let inflight {
      // Wait on the in-flight background decode (with QoS boost) instead of returning nil or
      // decoding a second copy concurrently.
      #if DEBUG
        let waitStart = ContinuousClock.now
      #endif
      inflight.workItem.wait()
      #if DEBUG
        let waitedMs = (ContinuousClock.now - waitStart) / .milliseconds(1)
        Speed2Probe.update {
          $0.themeBgCoalescedWaits += 1
          $0.themeBgCoalescedWaitMs += waitedMs
        }
      #endif
      if let cached = backing.cache.object(forKey: key as NSString) { return cached }
      if let decoded = inflight.slot.result.withLock({ $0 }) { return decoded }
    }

    #if DEBUG
      let mainStart = Speed2Probe.threadCpuMs()
    #endif
    let decoded = Self.decodeImage(at: url, staticOnly: staticOnly, maxPixelSize: Self.screenMaxPixelSize())
    #if DEBUG
      let mainElapsed = max(0, Speed2Probe.threadCpuMs() - mainStart)
      Speed2Probe.update {
        $0.themeBgMainDecodeCalls += 1
        $0.themeBgMainDecodeCpuMs += mainElapsed
      }
    #endif
    if let decoded {
      backing.state.withLock { state in
        if state.generation == generation {
          backing.cache.setObject(decoded, forKey: key as NSString)
        }
      }
    }
    return decoded
  }

  func clear() {
    let pending = backing.state.withLock { state -> [InFlight] in
      state.generation &+= 1
      let items = Array(state.inFlight.values)
      state.inFlight.removeAll()
      return items
    }
    for item in pending { item.workItem.cancel() }
    backing.cache.removeAllObjects()
  }

  private nonisolated static func cacheKey(url: URL, staticOnly: Bool) -> String {
    "\(url.path)|\(staticOnly)"
  }

  private static func screenMaxPixelSize() -> Int {
    if let screen = UIApplication.shared.connectedScenes
      .lazy.compactMap({ ($0 as? UIWindowScene)?.screen }).first
    {
      let native = screen.nativeBounds
      let longest = max(native.width, native.height)
      if longest > 0 { return Int(longest.rounded(.up)) }
    }
    return UIDevice.current.userInterfaceIdiom == .pad ? 2752 : 2868
  }

  private nonisolated static func decodeImage(at url: URL, staticOnly: Bool, maxPixelSize: Int) -> UIImage? {
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    switch ThemeBackgroundImageDecoder.decode(at: url, staticOnly: staticOnly, maxPixelSize: maxPixelSize) {
    case .bitmap(let cgImage, let pointScale, _):
      return UIImage(cgImage: cgImage, scale: pointScale, orientation: .up)
    case .animatedUnscaled:
      return UIImage(contentsOfFile: url.path)
    case nil:
      return UIImage(contentsOfFile: url.path)
    }
  }
}
