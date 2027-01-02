import CoreGraphics
import Foundation
import ImageIO

/// Result of decoding a theme background image file for display.
public nonisolated enum ThemeBackgroundDecoded: Sendable {
  /// A static or frozen frame decoded to at most `maxPixelSize` on its longest edge, with
  /// `pointScale` calibrated so `(cgImage.width / pointScale, cgImage.height / pointScale)`
  /// preserves the original upright image's point dimensions for tiling, cropping, and alignment.
  case bitmap(cgImage: CGImage, pointScale: CGFloat, originalPointSize: CGSize)
  /// A multi-frame animated image when `staticOnly` is false: callers must load it unscaled.
  case animatedUnscaled
}

/// Decodes theme background images off the main thread without inflating huge originals when
/// downsampling to screen pixel bounds is valid.
public enum ThemeBackgroundImageDecoder {
  /// Returns the `@2x` / `@3x` filename scale convention matching `UIImage(contentsOfFile:)`.
  public nonisolated static func filenameScale(for url: URL) -> CGFloat {
    let stem = url.deletingPathExtension().lastPathComponent
    if stem.hasSuffix("@3x") { return 3 }
    if stem.hasSuffix("@2x") { return 2 }
    return 1
  }

  /// Decodes `url` to at most `maxPixelSize` pixels on its longest side unless it is a multi-frame
  /// animated image with `staticOnly == false`.
  ///
  /// The returned `pointScale` preserves the original upright image's point size so SwiftUI
  /// `.tile`, `.cover`, `.contain`, `.fill`, and alignment behave identically to the full image.
  public nonisolated static func decode(
    at url: URL,
    staticOnly: Bool,
    maxPixelSize: Int
  ) -> ThemeBackgroundDecoded? {
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithURL(url as CFURL, sourceOptions) else {
      return nil
    }
    let frameCount = CGImageSourceGetCount(source)
    guard frameCount > 0 else { return nil }
    if !staticOnly && frameCount > 1 {
      return .animatedUnscaled
    }
    let baseScale = filenameScale(for: url)
    guard
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let rawWidth = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
      let rawHeight = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
      rawWidth > 0, rawHeight > 0
    else {
      if let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) {
        let size = CGSize(width: CGFloat(cgImage.width) / baseScale, height: CGFloat(cgImage.height) / baseScale)
        return .bitmap(cgImage: cgImage, pointScale: baseScale, originalPointSize: size)
      }
      return nil
    }

    let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
    let turned = orientation >= 5 && orientation <= 8
    let uprightPixels =
      turned
      ? CGSize(width: rawHeight, height: rawWidth)
      : CGSize(width: rawWidth, height: rawHeight)
    let longest = max(uprightPixels.width, uprightPixels.height)
    let limit = max(1, maxPixelSize)
    let targetMax = min(Int(longest.rounded(.up)), limit)

    let thumbOptions: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: targetMax,
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary) else {
      if let fallback = CGImageSourceCreateImageAtIndex(source, 0, nil) {
        let size = CGSize(width: uprightPixels.width / baseScale, height: uprightPixels.height / baseScale)
        return .bitmap(cgImage: fallback, pointScale: baseScale, originalPointSize: size)
      }
      return nil
    }
    let decodedLongest = CGFloat(max(cgImage.width, cgImage.height))
    let ratio = decodedLongest / longest
    let pointScale = max(CGFloat.leastNonzeroMagnitude, baseScale * ratio)
    let originalPointSize = CGSize(width: uprightPixels.width / baseScale, height: uprightPixels.height / baseScale)
    return .bitmap(cgImage: cgImage, pointScale: pointScale, originalPointSize: originalPointSize)
  }

  /// Collects unique local asset URLs to prewarm from light and dark resolved themes, ordering
  /// `preferredMode` first so the currently visible surface finishes decoding first.
  public static func prewarmURLs(
    light: YuyuResolvedTheme,
    dark: YuyuResolvedTheme,
    preferredMode: YuyuThemeMode,
    assets: [String: URL]
  ) -> [URL] {
    let ordered = preferredMode == .dark ? [dark, light] : [light, dark]
    var seen: Set<String> = []
    var urls: [URL] = []
    for theme in ordered {
      for region in YuyuThemeBackgroundRegion.allCases {
        guard let background = theme.backgrounds[region],
          let normalized = YuyuThemePath.normalizeAssetPath(background.assetPath),
          let url = assets[normalized],
          seen.insert(url.path).inserted
        else { continue }
        urls.append(url)
      }
    }
    return urls
  }
}
