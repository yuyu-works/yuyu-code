import Foundation
import ImageIO
import UniformTypeIdentifiers

struct RDClipImage: Codable, Equatable, Sendable {
  static let maxBytes = 20 * 1024 * 1024
  static let maxPixels = 40_000_000
  let kind: String
  let mime: String
  let width: Int
  let height: Int

  var supported: Bool {
    kind == "image" && (mime == "image/png" || mime == "image/jpeg")
      && width > 0 && height > 0 && width <= Self.maxPixels / height
  }
  var type: String { mime == "image/png" ? UTType.png.identifier : UTType.jpeg.identifier }

  enum Failure: Error { case invalid, large }

  private static func source(_ bytes: Data) throws -> (CGImageSource, RDClipImage, Int) {
    guard !Task.isCancelled,
      let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
      CGImageSourceGetCount(source) > 0, let type = CGImageSourceGetType(source) as String?,
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int, width > 0,
      let height = properties[kCGImagePropertyPixelHeight] as? Int, height > 0
    else { throw Failure.invalid }
    let mime = type == UTType.png.identifier ? "image/png" : type == UTType.jpeg.identifier ? "image/jpeg" : ""
    return (
      source, Self(kind: "image", mime: mime, width: width, height: height),
      properties[kCGImagePropertyOrientation] as? Int ?? 1
    )
  }

  /// Inspect the bytes independently of the sender's declared format and dimensions.
  @concurrent func matches(_ bytes: Data) async -> Bool {
    guard supported, bytes.count <= Self.maxBytes, let (source, actual, _) = try? Self.source(bytes) else {
      return false
    }
    return actual == self && CGImageSourceGetStatus(source) == .statusComplete
  }

  /// Keep ordinary screenshots intact. Render just frame zero of a photo or animation, applying
  /// orientation before writing a new JPEG with no properties copied from the original.
  @concurrent static func prepare(_ bytes: Data) async throws -> (RDClipImage, Data) {
    let (source, image, orientation) = try Self.source(bytes)
    if image.supported, orientation == 1, CGImageSourceGetCount(source) == 1 {
      guard bytes.count <= maxBytes else { throw Failure.large }
      return (image, bytes)
    }
    let pixels = Double(image.width) * Double(image.height)
    let scale = min(1, sqrt(Double(maxPixels) / pixels))
    let side = max(1, Int((Double(max(image.width, image.height)) * scale).rounded(.down)))
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: side,
    ]
    try Task.checkCancellation()
    guard let frame = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      throw Failure.invalid
    }
    let result = Self(kind: "image", mime: "image/jpeg", width: frame.width, height: frame.height)
    guard result.supported else { throw Failure.large }
    try Task.checkCancellation()
    let output = NSMutableData()
    guard let writer = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw Failure.invalid }
    CGImageDestinationAddImage(writer, frame, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    guard CGImageDestinationFinalize(writer), output.length > 0 else { throw Failure.invalid }
    guard output.length <= maxBytes else { throw Failure.large }
    return (result, output as Data)
  }
}
