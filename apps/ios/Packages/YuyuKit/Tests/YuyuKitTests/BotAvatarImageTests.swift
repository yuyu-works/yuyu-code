import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import YuyuKit

@Suite("Bot photo avatar encoding")
struct BotAvatarImageTests {
  @Test("4000x3000 portrait photo with EXIF orientation 6 is oriented, cropped square, and compressed within 64 KiB")
  func largePortraitExifPhoto() throws {
    // Source pixels are 4000x3000 landscape with red on the left half and blue on the right half.
    // With EXIF orientation 6 (90° CW), display orientation is 3000x4000 portrait: red on top, blue on bottom.
    let raw = try Self.makeLargePhoto(width: 4000, height: 3000, orientation: 6, alpha: 255, type: .jpeg)
    #expect(raw.count > BotAvatarImage.maxBytes)

    let encoded = try BotAvatarImage.prepare(raw)
    #expect(encoded.mimeType == "image/jpeg")
    #expect(encoded.data.count > 0)
    #expect(encoded.data.count <= BotAvatarImage.maxBytes)
    #expect(encoded.dataBase64.utf8.count <= BotAvatarImage.maxBase64Chars)
    #expect(BotAvatarImage.sniffMime(encoded.data) == "image/jpeg")

    let source = try #require(CGImageSourceCreateWithData(encoded.data as CFData, nil))
    let frame = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    #expect(frame.width == BotAvatarImage.targetPixelSize)
    #expect(frame.height == BotAvatarImage.targetPixelSize)

    let topPixel = try Self.samplePixel(frame, x: 80, y: 20)
    let bottomPixel = try Self.samplePixel(frame, x: 80, y: 140)
    #expect(topPixel.r > 180 && topPixel.b < 90, "expected oriented top half to be red, got \(topPixel)")
    #expect(bottomPixel.b > 180 && bottomPixel.r < 90, "expected oriented bottom half to be blue, got \(bottomPixel)")
  }

  @Test("Transparent PNG stays PNG without flattening transparency and fits under 64 KiB")
  func transparentPngPreservesAlpha() throws {
    let raw = try Self.makeLargePhoto(width: 512, height: 384, orientation: 1, alpha: 120, type: .png)
    let encoded = try BotAvatarImage.prepare(raw)
    #expect(encoded.mimeType == "image/png")
    #expect(encoded.data.count <= BotAvatarImage.maxBytes)
    #expect(encoded.dataBase64.utf8.count <= BotAvatarImage.maxBase64Chars)
    #expect(BotAvatarImage.sniffMime(encoded.data) == "image/png")

    let source = try #require(CGImageSourceCreateWithData(encoded.data as CFData, nil))
    let frame = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    #expect(frame.width == frame.height)
    #expect(frame.width <= BotAvatarImage.targetPixelSize)
    #expect(AttachmentImage.hasTransparency(frame))
  }

  @Test("Images that still exceed the budget at minimum size fail with tooLarge, and corrupt bytes fail unreadable")
  func rejectsImpossibleBudgetAndCorruptData() throws {
    let raw = try Self.makeLargePhoto(width: 512, height: 512, orientation: 1, alpha: 120, type: .png)
    #expect(throws: BotAvatarImage.Failure.tooLarge) {
      try BotAvatarImage.prepare(raw, maxBytes: 16, maxBase64Chars: 24)
    }
    #expect(throws: BotAvatarImage.Failure.unreadable) {
      try BotAvatarImage.prepare(Data([0x00, 0x01, 0x02, 0x03]))
    }
  }

  @Test("Upload gate prevents double-tap, invalidates canceled runs, allows subsequent picks, and blocks Done on failed preview")
  func uploadGateLifecycle() throws {
    var gate = BotAvatarUploadGate()
    let firstToken = gate.begin()
    let first = try #require(firstToken)
    #expect(gate.inFlight)
    #expect(gate.isCurrent(first))
    // Double-tap while in flight is rejected.
    #expect(gate.begin() == nil)
    #expect(gate.blocksDone(isPhotoMode: true, hasPendingUpload: false))

    // Finishing the active turn allows a retry, and the old token is stale.
    gate.finish(first)
    #expect(!gate.inFlight)
    #expect(!gate.isCurrent(first))
    // Pending failed upload in photo mode keeps Done disabled, but character/letter mode stays enabled.
    #expect(gate.blocksDone(isPhotoMode: true, hasPendingUpload: true))
    #expect(!gate.blocksDone(isPhotoMode: false, hasPendingUpload: true))

    let retryToken = gate.begin()
    let retry = try #require(retryToken)
    #expect(retry != first)
    #expect(!gate.isCurrent(first))
    #expect(gate.isCurrent(retry))

    // Canceling in-flight invalidates the active run (e.g. when a full-screen system picker
    // covers the drawer or the drawer closes), yet allows a new pick once the user returns.
    gate.cancelInFlight()
    #expect(!gate.isCurrent(retry))
    #expect(!gate.inFlight)

    let afterCancelToken = gate.begin()
    let afterCancel = try #require(afterCancelToken)
    #expect(afterCancel != retry)
    #expect(!gate.isCurrent(retry))
    #expect(gate.isCurrent(afterCancel))
    // Late finish from the invalidated run must not clear the new turn.
    gate.finish(retry)
    #expect(gate.inFlight)
    #expect(gate.isCurrent(afterCancel))
  }

  private static func makeLargePhoto(
    width: Int,
    height: Int,
    orientation: Int,
    alpha: UInt8,
    type: UTType
  ) throws -> Data {
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let halfW = width / 2
    let quarterW = width / 4
    pixels.withUnsafeMutableBufferPointer { buf in
      guard let base = buf.baseAddress else { return }
      var state: UInt32 = 2431
      for y in 0..<height {
        let rowBase = y * width * 4
        for x in 0..<width {
          state = state &* 1_664_525 &+ 1_013_904_223
          let jitter = UInt8((state >> 24) & 0x1F)
          let idx = rowBase + x * 4
          let isLeft = x < halfW
          let r: UInt8 = isLeft ? (220 - jitter) : jitter
          let g: UInt8 = jitter
          let b: UInt8 = isLeft ? jitter : (220 - jitter)
          if alpha == 255 {
            base[idx] = r
            base[idx + 1] = g
            base[idx + 2] = b
            base[idx + 3] = 255
          } else {
            let a: UInt8 = x < quarterW ? 0 : alpha
            base[idx] = UInt8((Int(r) * Int(a)) / 255)
            base[idx + 1] = UInt8((Int(g) * Int(a)) / 255)
            base[idx + 2] = UInt8((Int(b) * Int(a)) / 255)
            base[idx + 3] = a
          }
        }
      }
    }
    return try pixels.withUnsafeMutableBytes { buf -> Data in
      let ctx = try #require(
        CGContext(
          data: buf.baseAddress,
          width: width,
          height: height,
          bitsPerComponent: 8,
          bytesPerRow: width * 4,
          space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
      )
      let cgImage = try #require(ctx.makeImage())
      let out = NSMutableData()
      let dest = try #require(CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil))
      var props: [CFString: Any] = [kCGImagePropertyOrientation: orientation]
      if type == .jpeg {
        props[kCGImageDestinationLossyCompressionQuality] = 0.98
      }
      CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
      #expect(CGImageDestinationFinalize(dest))
      return out as Data
    }
  }

  private static func samplePixel(_ image: CGImage, x: Int, y: Int) throws -> (r: UInt8, g: UInt8, b: UInt8, a: UInt8) {
    let w = image.width
    let h = image.height
    var bytes = [UInt8](repeating: 0, count: w * h * 4)
    let ok = bytes.withUnsafeMutableBytes { buf -> Bool in
      guard
        let ctx = CGContext(
          data: buf.baseAddress,
          width: w,
          height: h,
          bitsPerComponent: 8,
          bytesPerRow: w * 4,
          space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
      else { return false }
      ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
      return true
    }
    try #require(ok)
    let idx = (y * w + x) * 4
    return (bytes[idx], bytes[idx + 1], bytes[idx + 2], bytes[idx + 3])
  }
}
