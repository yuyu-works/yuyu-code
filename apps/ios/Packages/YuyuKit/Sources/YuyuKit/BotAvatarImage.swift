import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Prepares custom Bot photo avatars on iOS to match the desktop's square 160 px / 64 KiB contract.
public enum BotAvatarImage {
  /// Target square edge length in pixels, matching desktop `BOT_AVATAR_TARGET_PX`.
  public static let targetPixelSize = 160
  /// Maximum raw image bytes accepted by `bots.uploadAvatar` (`BOT_AVATAR_MAX_BYTES`).
  public static let maxBytes = 64 * 1024
  /// Maximum Base64 character count accepted by `bots.uploadAvatar` validator.
  public static let maxBase64Chars = 120_000

  private static let pngFallbackSizes = [targetPixelSize, 128, 96, 64]
  private static let jpegQualities: [Double] = [0.85, 0.75, 0.5]
  private static let jpegFallbackSizes = [128, 96, 64]
  private static let maxThumbnailDecodePx = 4096

  public enum Failure: Error, Equatable, Sendable {
    case unreadable
    case tooLarge
  }

  public struct Encoded: Equatable, Sendable {
    public let mimeType: String
    public let data: Data
    public let dataBase64: String

    public init(mimeType: String, data: Data, dataBase64: String) {
      self.mimeType = mimeType
      self.data = data
      self.dataBase64 = dataBase64
    }
  }

  /// Decodes raw photo bytes with EXIF orientation applied, center-crops to a square at 160 px,
  /// and compresses to satisfy both the raw-byte and Base64 limits. Images with transparent pixels
  /// stay on PNG (scaling down if needed) and never flatten onto JPEG.
  public static func prepare(
    _ raw: Data,
    maxBytes: Int = BotAvatarImage.maxBytes,
    maxBase64Chars: Int = BotAvatarImage.maxBase64Chars
  ) throws -> Encoded {
    let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
    guard !raw.isEmpty,
      let source = CGImageSourceCreateWithData(raw as CFData, sourceOptions),
      CGImageSourceGetCount(source) > 0
    else {
      throw Failure.unreadable
    }
    let index = CGImageSourceGetPrimaryImageIndex(source)
    guard let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any],
      let pixelWidth = properties[kCGImagePropertyPixelWidth] as? Int,
      let pixelHeight = properties[kCGImagePropertyPixelHeight] as? Int,
      pixelWidth > 0, pixelHeight > 0
    else {
      throw Failure.unreadable
    }
    let orientation = properties[kCGImagePropertyOrientation] as? Int ?? 1
    let (displayWidth, displayHeight) = orientation >= 5 ? (pixelHeight, pixelWidth) : (pixelWidth, pixelHeight)

    var squares: [Int: CGImage] = [:]
    func square(of size: Int) throws -> CGImage {
      if let cached = squares[size] { return cached }
      let drawn = try renderSquare(
        source: source, index: index, displayWidth: displayWidth, displayHeight: displayHeight, targetSize: size)
      squares[size] = drawn
      return drawn
    }

    let primary = try square(of: targetPixelSize)
    let transparent = AttachmentImage.hasTransparency(primary)

    func tryEncode(_ size: Int, type: UTType, mime: String, quality: Double? = nil) throws -> Encoded? {
      let image = try square(of: size)
      guard let bytes = encodeImage(image, type: type, quality: quality) else { return nil }
      guard sniffMime(bytes) == mime else { return nil }
      guard !bytes.isEmpty, bytes.count <= maxBytes else { return nil }
      let base64 = bytes.base64EncodedString()
      guard base64.utf8.count <= maxBase64Chars else { return nil }
      return Encoded(mimeType: mime, data: bytes, dataBase64: base64)
    }

    if transparent {
      for size in pngFallbackSizes {
        if let encoded = try tryEncode(size, type: .png, mime: "image/png") {
          return encoded
        }
      }
      throw Failure.tooLarge
    }

    for quality in jpegQualities {
      if let encoded = try tryEncode(targetPixelSize, type: .jpeg, mime: "image/jpeg", quality: quality) {
        return encoded
      }
    }
    for size in jpegFallbackSizes {
      if let encoded = try tryEncode(size, type: .jpeg, mime: "image/jpeg", quality: 0.5) {
        return encoded
      }
    }
    for size in pngFallbackSizes {
      if let encoded = try tryEncode(size, type: .png, mime: "image/png") {
        return encoded
      }
    }
    throw Failure.tooLarge
  }

  /// Sniffs the real image format from leading magic bytes.
  public static func sniffMime(_ data: Data) -> String? {
    let bytes = [UInt8](data.prefix(12))
    if bytes.count >= 8,
      bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47,
      bytes[4] == 0x0D, bytes[5] == 0x0A, bytes[6] == 0x1A, bytes[7] == 0x0A
    {
      return "image/png"
    }
    if bytes.count >= 12,
      bytes[0] == 0x52, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x46,
      bytes[8] == 0x57, bytes[9] == 0x45, bytes[10] == 0x42, bytes[11] == 0x50
    {
      return "image/webp"
    }
    if bytes.count >= 3,
      bytes[0] == 0xFF, bytes[1] == 0xD8, bytes[2] == 0xFF
    {
      return "image/jpeg"
    }
    return nil
  }

  private static func renderSquare(
    source: CGImageSource,
    index: Int,
    displayWidth: Int,
    displayHeight: Int,
    targetSize: Int
  ) throws -> CGImage {
    let longest = max(displayWidth, displayHeight)
    let shortest = max(1, min(displayWidth, displayHeight))
    let wantedLong = Int(ceil(Double(targetSize) * Double(longest) / Double(shortest)))
    let maxPixelSize = min(longest, max(targetSize, min(wantedLong, maxThumbnailDecodePx)))
    let thumbOptions: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    guard let oriented = CGImageSourceCreateThumbnailAtIndex(source, index, thumbOptions as CFDictionary),
      oriented.width > 0, oriented.height > 0
    else {
      throw Failure.unreadable
    }
    let side = min(oriented.width, oriented.height)
    let cropRect = CGRect(
      x: (oriented.width - side) / 2,
      y: (oriented.height - side) / 2,
      width: side,
      height: side
    )
    guard let cropped = oriented.cropping(to: cropRect) else {
      throw Failure.unreadable
    }
    guard let context = CGContext(
      data: nil,
      width: targetSize,
      height: targetSize,
      bitsPerComponent: 8,
      bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
      throw Failure.unreadable
    }
    context.interpolationQuality = .high
    context.clear(CGRect(x: 0, y: 0, width: targetSize, height: targetSize))
    context.draw(cropped, in: CGRect(x: 0, y: 0, width: targetSize, height: targetSize))
    guard let rendered = context.makeImage() else {
      throw Failure.unreadable
    }
    return rendered
  }

  private static func encodeImage(_ image: CGImage, type: UTType, quality: Double?) -> Data? {
    let out = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil) else {
      return nil
    }
    if let quality {
      let options = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
      CGImageDestinationAddImage(destination, image, options)
    } else {
      CGImageDestinationAddImage(destination, image, nil)
    }
    guard CGImageDestinationFinalize(destination), out.length > 0 else {
      return nil
    }
    return out as Data
  }
}

/// Tracks single-flight sequencing and lifecycle for photo decode, compression, upload, and retry
/// inside `BotAvatarPicker` so slow stale runs cannot overwrite newer results or write after close.
public struct BotAvatarUploadGate: Equatable, Sendable {
  public private(set) var sequence: Int = 0
  public private(set) var inFlight: Bool = false
  public private(set) var dismissed: Bool = false

  public init() {}

  /// Begins a new pick/upload/retry turn if idle and not dismissed; returns its token or `nil`.
  public mutating func begin() -> Int? {
    guard !inFlight, !dismissed else { return nil }
    sequence &+= 1
    inFlight = true
    return sequence
  }

  /// Whether an in-flight step with `token` is still active and permitted to send or mutate UI state.
  public func isCurrent(_ token: Int) -> Bool {
    !dismissed && inFlight && token == sequence
  }

  /// Ends the active turn when `token` matches the current sequence.
  public mutating func finish(_ token: Int) {
    if token == sequence {
      inFlight = false
    }
  }

  /// Invalidates any in-flight turn when the picker disappears.
  public mutating func dismiss() {
    dismissed = true
    sequence &+= 1
    inFlight = false
  }

  /// Whether Done should be disabled (while busy, or while a failed photo preview is awaiting retry).
  public func blocksDone(isPhotoMode: Bool, hasPendingUpload: Bool) -> Bool {
    inFlight || (isPhotoMode && hasPendingUpload)
  }
}
