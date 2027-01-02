import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import YuyuKit

@Suite struct ThemeBackgroundImageTests {
  private func makeSolidImage(width: Int, height: Int, r: CGFloat = 0.2, g: CGFloat = 0.5, b: CGFloat = 0.8) throws
    -> CGImage
  {
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
    guard
      let ctx = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: colorSpace,
        bitmapInfo: bitmapInfo)
    else {
      throw CocoaError(.coderInvalidValue)
    }
    ctx.setFillColor(red: r, green: g, blue: b, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    guard let image = ctx.makeImage() else { throw CocoaError(.coderInvalidValue) }
    return image
  }

  private func writePNG(to url: URL, width: Int, height: Int, orientation: Int? = nil) throws {
    let image = try makeSolidImage(width: width, height: height)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
      throw CocoaError(.fileWriteUnknown)
    }
    var props: [CFString: Any] = [:]
    if let orientation { props[kCGImagePropertyOrientation] = orientation }
    CGImageDestinationAddImage(dest, image, props.isEmpty ? nil : (props as CFDictionary))
    guard CGImageDestinationFinalize(dest) else { throw CocoaError(.fileWriteUnknown) }
  }

  private func writeJPEG(to url: URL, width: Int, height: Int, orientation: Int) throws {
    let image = try makeSolidImage(width: width, height: height)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
      throw CocoaError(.fileWriteUnknown)
    }
    let props = [kCGImagePropertyOrientation: orientation] as CFDictionary
    CGImageDestinationAddImage(dest, image, props)
    guard CGImageDestinationFinalize(dest) else { throw CocoaError(.fileWriteUnknown) }
  }

  private func writeAnimatedGIF(to url: URL, width: Int, height: Int) throws {
    let frame1 = try makeSolidImage(width: width, height: height, r: 0.9, g: 0.1, b: 0.1)
    let frame2 = try makeSolidImage(width: width, height: height, r: 0.1, g: 0.1, b: 0.9)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.gif.identifier as CFString, 2, nil) else {
      throw CocoaError(.fileWriteUnknown)
    }
    let gifProps = [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary
    CGImageDestinationSetProperties(dest, gifProps)
    let frameProps = [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.1]] as CFDictionary
    CGImageDestinationAddImage(dest, frame1, frameProps)
    CGImageDestinationAddImage(dest, frame2, frameProps)
    guard CGImageDestinationFinalize(dest) else { throw CocoaError(.fileWriteUnknown) }
  }

  @Test func largeStaticImageDownsamplesAndPreservesOriginalPointSize() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("theme-bg-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let url = dir.appendingPathComponent("wallpaper.png")
    try writePNG(to: url, width: 4000, height: 3000)

    let decoded = try #require(ThemeBackgroundImageDecoder.decode(at: url, staticOnly: false, maxPixelSize: 1200))
    guard case .bitmap(let cgImage, let pointScale, let originalPointSize) = decoded else {
      Issue.record("Expected downsampled static bitmap")
      return
    }
    #expect(max(cgImage.width, cgImage.height) == 1200)
    #expect(cgImage.width == 1200)
    #expect(cgImage.height == 900)
    #expect(originalPointSize == CGSize(width: 4000, height: 3000))
    // Preserves exact original point dimensions for .tile, .cover, .contain, .fill, and alignment.
    #expect(abs(CGFloat(cgImage.width) / pointScale - 4000) < 0.5)
    #expect(abs(CGFloat(cgImage.height) / pointScale - 3000) < 0.5)

    // Filename @2x scale preserves original @2x point dimensions.
    let retinaURL = dir.appendingPathComponent("pattern@2x.png")
    try writePNG(to: retinaURL, width: 4000, height: 3000)
    let decodedRetina = try #require(
      ThemeBackgroundImageDecoder.decode(at: retinaURL, staticOnly: false, maxPixelSize: 1200))
    guard case .bitmap(let retinaImg, let retinaScale, let retinaOriginal) = decodedRetina else {
      Issue.record("Expected downsampled retina bitmap")
      return
    }
    #expect(max(retinaImg.width, retinaImg.height) == 1200)
    #expect(retinaOriginal == CGSize(width: 2000, height: 1500))
    #expect(abs(CGFloat(retinaImg.width) / retinaScale - 2000) < 0.5)
    #expect(abs(CGFloat(retinaImg.height) / retinaScale - 1500) < 0.5)
  }

  @Test func smallTileImageIsNotShrunkOrUpscaled() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("theme-bg-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let url = dir.appendingPathComponent("tile.png")
    try writePNG(to: url, width: 128, height: 96)

    let decoded = try #require(ThemeBackgroundImageDecoder.decode(at: url, staticOnly: false, maxPixelSize: 2622))
    guard case .bitmap(let cgImage, let pointScale, let originalPointSize) = decoded else {
      Issue.record("Expected unscaled small tile bitmap")
      return
    }
    #expect(cgImage.width == 128)
    #expect(cgImage.height == 96)
    #expect(abs(pointScale - 1.0) < 1e-6)
    #expect(originalPointSize == CGSize(width: 128, height: 96))
  }

  @Test func exifRotatedImagePreservesUprightDimensions() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("theme-bg-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let url = dir.appendingPathComponent("rotated.jpg")
    try writeJPEG(to: url, width: 2400, height: 1200, orientation: 6)

    let decoded = try #require(ThemeBackgroundImageDecoder.decode(at: url, staticOnly: false, maxPixelSize: 800))
    guard case .bitmap(let cgImage, let pointScale, let originalPointSize) = decoded else {
      Issue.record("Expected upright rotated bitmap")
      return
    }
    #expect(cgImage.height == 800)
    #expect(cgImage.width == 400)
    #expect(originalPointSize == CGSize(width: 1200, height: 2400))
    #expect(abs(CGFloat(cgImage.width) / pointScale - 1200) < 0.5)
    #expect(abs(CGFloat(cgImage.height) / pointScale - 2400) < 0.5)
  }

  @Test func animatedImageStaysUnscaledWhenStaticOnlyIsFalseAndDownsamplesWhenTrue() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("theme-bg-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let url = dir.appendingPathComponent("stars.gif")
    try writeAnimatedGIF(to: url, width: 1600, height: 800)

    let animated = try #require(ThemeBackgroundImageDecoder.decode(at: url, staticOnly: false, maxPixelSize: 600))
    if case .animatedUnscaled = animated {
      // Expected: animated images must not be downsampled when staticOnly is false.
    } else {
      Issue.record("Expected .animatedUnscaled when staticOnly is false")
    }

    let frozen = try #require(ThemeBackgroundImageDecoder.decode(at: url, staticOnly: true, maxPixelSize: 600))
    guard case .bitmap(let cgImage, let pointScale, let originalPointSize) = frozen else {
      Issue.record("Expected frozen static frame when staticOnly is true")
      return
    }
    #expect(max(cgImage.width, cgImage.height) == 600)
    #expect(originalPointSize == CGSize(width: 1600, height: 800))
    #expect(abs(CGFloat(cgImage.width) / pointScale - 1600) < 0.5)
    #expect(abs(CGFloat(cgImage.height) / pointScale - 800) < 0.5)
  }

  @Test func prewarmURLsOrdersPreferredModeFirstDeduplicatesAndSkipsBuiltIn() {
    let darkURL = URL(fileURLWithPath: "/tmp/dark.png")
    let lightURL = URL(fileURLWithPath: "/tmp/light.png")
    let sharedURL = URL(fileURLWithPath: "/tmp/shared.png")

    let light = YuyuResolvedTheme(
      themeId: "t1",
      pinnedMode: nil,
      colors: [:],
      radii: .builtIn,
      fonts: .builtIn,
      backgrounds: [
        .window: YuyuResolvedBackground(assetPath: "assets/light.png"),
        .thread: YuyuResolvedBackground(assetPath: "assets/shared.png"),
      ],
      sounds: [:]
    )
    let dark = YuyuResolvedTheme(
      themeId: "t1",
      pinnedMode: nil,
      colors: [:],
      radii: .builtIn,
      fonts: .builtIn,
      backgrounds: [
        .window: YuyuResolvedBackground(assetPath: "assets/dark.png"),
        .composer: YuyuResolvedBackground(assetPath: "assets/shared.png"),
      ],
      sounds: [:]
    )
    let assets = [
      "assets/dark.png": darkURL,
      "assets/light.png": lightURL,
      "assets/shared.png": sharedURL,
    ]

    let darkFirst = ThemeBackgroundImageDecoder.prewarmURLs(
      light: light, dark: dark, preferredMode: .dark, assets: assets)
    #expect(darkFirst == [darkURL, sharedURL, lightURL])

    let lightFirst = ThemeBackgroundImageDecoder.prewarmURLs(
      light: light, dark: dark, preferredMode: .light, assets: assets)
    #expect(lightFirst == [lightURL, sharedURL, darkURL])

    let builtIn = ThemeBackgroundImageDecoder.prewarmURLs(
      light: .builtIn, dark: .builtIn, preferredMode: .light, assets: [:])
    #expect(builtIn.isEmpty)
  }
}
