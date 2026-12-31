import CoreGraphics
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

  private static func source(_ bytes: Data) throws -> (CGImageSource, RDClipImage, Int, Int) {
    guard !Task.isCancelled,
      let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
      CGImageSourceGetCount(source) > 0, let type = CGImageSourceGetType(source) as String?
    else { throw Failure.invalid }
    let still = type == UTType.heic.identifier || type == UTType.heif.identifier
    let index = still ? CGImageSourceGetPrimaryImageIndex(source) : 0
    guard index < CGImageSourceGetCount(source),
      let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int, width > 0,
      let height = properties[kCGImagePropertyPixelHeight] as? Int, height > 0
    else { throw Failure.invalid }
    let mime = type == UTType.png.identifier ? "image/png" : type == UTType.jpeg.identifier ? "image/jpeg" : ""
    return (
      source, Self(kind: "image", mime: mime, width: width, height: height),
      properties[kCGImagePropertyOrientation] as? Int ?? 1, index
    )
  }

  /// Inspect the bytes independently of the sender's declared format and dimensions.
  @concurrent func matches(_ bytes: Data) async -> Bool {
    guard supported, bytes.count <= Self.maxBytes, let (source, actual, _, _) = try? Self.source(bytes) else {
      return false
    }
    return actual == self && CGImageSourceGetStatus(source) == .statusComplete
  }

  /// Keep screenshots intact. Render the primary still or the first animation frame, applying
  /// orientation before writing a new JPEG with no properties copied from the original.
  @concurrent static func prepare(
    _ bytes: Data, outputLimit: Int = maxBytes
  ) async throws -> (RDClipImage, Data) {
    try autoreleasepool { try render(bytes, outputLimit: min(maxBytes, outputLimit)) }
  }

  private static func render(_ bytes: Data, outputLimit: Int) throws -> (RDClipImage, Data) {
    let (source, image, orientation, index) = try Self.source(bytes)
    let copy = image.supported && orientation == 1 && CGImageSourceGetCount(source) == 1
    if copy && bytes.count > maxBytes { throw Failure.large }
    guard CGImageSourceGetStatus(source) == .statusComplete else { throw Failure.invalid }
    // ImageIO can report dimensions and a complete source from the header alone.
    // Check the file terminator without decoding another full-size frame.
    if image.mime == "image/jpeg", !bytes.suffix(2).elementsEqual([0xff, 0xd9]) { throw Failure.invalid }
    if image.mime == "image/png" {
      let end = Data([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
      guard bytes.range(of: end, options: .backwards) != nil else { throw Failure.invalid }
    }
    if copy { return (image, bytes) }
    let pixels = Double(image.width) * Double(image.height)
    let scale = min(1, sqrt(Double(maxPixels) / pixels))
    let longest = Double(max(image.width, image.height))
    let shortest = Double(min(image.width, image.height))
    let side = max(1, Int((longest * scale).rounded(.down)))
    // ImageIO may round the shorter edge up by a pixel.
    let other = max(1, Int((shortest * Double(side) / longest).rounded(.up)))
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: min(side, maxPixels / other),
    ]
    try Task.checkCancellation()
    guard let frame = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary),
      CGImageSourceGetStatusAtIndex(source, index) == .statusComplete
    else {
      throw Failure.invalid
    }
    let result = Self(kind: "image", mime: "image/jpeg", width: frame.width, height: frame.height)
    guard result.supported else { throw Failure.large }
    try Task.checkCancellation()
    let output = JPEGOutput(limit: outputLimit)
    guard let consumer = output.consumer(),
      let writer = CGImageDestinationCreateWithDataConsumer(consumer, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw Failure.invalid }
    CGImageDestinationAddImage(writer, frame, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    try Task.checkCancellation()
    let finished = CGImageDestinationFinalize(writer)
    try Task.checkCancellation()
    guard !output.overflow else { throw Failure.large }
    guard finished, !output.bytes.isEmpty else { throw Failure.invalid }
    return (result, output.bytes)
  }

  /// Stop the encoder at the first chunk that would exceed the wire limit.
  private final class JPEGOutput {
    let limit: Int
    var bytes = Data()
    var overflow = false

    init(limit: Int) { self.limit = limit }

    func consumer() -> CGDataConsumer? {
      var callbacks = CGDataConsumerCallbacks(
        putBytes: { info, buffer, count in
          guard let info, !Task.isCancelled else { return 0 }
          let output = Unmanaged<JPEGOutput>.fromOpaque(info).takeUnretainedValue()
          guard !output.overflow, count <= output.limit - output.bytes.count else {
            output.overflow = true
            output.bytes = Data()
            return 0
          }
          output.bytes.append(buffer.assumingMemoryBound(to: UInt8.self), count: count)
          return count
        },
        releaseConsumer: { info in
          if let info { Unmanaged<JPEGOutput>.fromOpaque(info).release() }
        })
      let retained = Unmanaged.passRetained(self)
      guard let consumer = CGDataConsumer(info: retained.toOpaque(), callbacks: &callbacks) else {
        retained.release()
        return nil
      }
      return consumer
    }
  }
}
