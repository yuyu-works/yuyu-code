import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import YuyuKit

@Suite("Report image encoding", .serialized)
struct ReportImageTests {
  @Test("Oversized source files distinguish report animations from stills before decoding")
  func oversizedReportInputs() throws {
    let heics = try #require(UTType("public.heics"))
    let samples: [(UTType, Bool)] = [
      (.gif, true), (.png, true), (heics, true), (.png, false), (.heic, false), (.gif, false),
    ]
    for (type, animated) in samples {
      let data =
        try animated
        ? Self.animation(type: type, delays: [0.1, 0.2], loopCount: 3)
        : Self.makeImageWithEXIFAndGPS(type: type, width: 64, height: 48, orientation: 1)
      let url = URL.temporaryDirectory.appending(path: UUID().uuidString)
      try data.write(to: url)
      defer { try? FileManager.default.removeItem(at: url) }
      let file = try FileHandle(forWritingTo: url)
      try file.truncate(atOffset: UInt64(ByteStreams.maxUpload + 1))
      try file.close()
      let report = PhotoLibraryAttachment.ReportImageTransfer(from: url)
      #expect(report.outcome == .tooLarge(byteCount: Int64(ByteStreams.maxUpload + 1)))
      #expect(report.oversizedAnimation == animated, "\(type.identifier)")
      #expect(
        PhotoLibraryAttachment.ReportImageTransfer.animationHeader(Data(data.prefix(128))) == animated,
        "\(type.identifier)")
    }
  }

  @Test("Opaque HEIC and PNG images use JPEG and respect orientation")
  func opaquePhotos() throws {
    for type in [UTType.heic, .png] {
      let input = try Self.makeImageWithEXIFAndGPS(type: type, width: 320, height: 240, orientation: 6)
      let photo = try PhotoLibraryAttachment.stripImageMetadata(from: input)
      #expect(photo.fileExtension == "jpg")
      let source = try #require(CGImageSourceCreateWithData(photo.data as CFData, nil))
      #expect(CGImageSourceGetType(source) as String? == UTType.jpeg.identifier)
      let frame = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
      #expect(frame.width == 240)
      #expect(frame.height == 320)
    }
  }

  @Test("Large outputs shrink proportionally and preserve transparency")
  func scaledPhotos() throws {
    for opaque in [true, false] {
      let input = try Self.makeImageWithEXIFAndGPS(
        type: opaque ? .heic : .png, width: 512, height: 384, orientation: 6, alpha: opaque ? 1 : 0.35, noise: true)
      let photo = try PhotoLibraryAttachment.stripImageMetadata(from: input, maxBytes: 16_384)
      #expect(photo.data.count <= 16_384)
      #expect(photo.fileExtension == (opaque ? "jpg" : "png"))
      let source = try #require(CGImageSourceCreateWithData(photo.data as CFData, nil))
      let frame = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
      #expect(frame.height < 512)
      #expect(abs(4 * frame.width - 3 * frame.height) <= 4)
      #expect(AttachmentImage.hasTransparency(frame) == !opaque)
    }
  }

  @Test("Report animations keep every frame, delay and loop count")
  func animationFrames() throws {
    for type in [UTType.gif, .png, try #require(UTType("public.heics"))] {
      let data = try Self.animation(type: type, delays: [0.04, 0.23], loopCount: 3)
      let original = try #require(CGImageSourceCreateWithData(data as CFData, nil))
      let cleaned = try PhotoLibraryAttachment.stripImageMetadata(from: data)
      let source = try #require(CGImageSourceCreateWithData(cleaned.data as CFData, nil))
      try #require(CGImageSourceGetCount(original) == 2)
      try #require(CGImageSourceGetCount(source) == 2)
      #expect(cleaned.fileExtension == (type == .gif ? "gif" : "png"))
      let inputKeys = Self.animationKeys(for: type)
      let outputKeys = Self.animationKeys(for: type == .gif ? .gif : .png)
      let inputMetadata = CGImageSourceCopyProperties(original, nil) as? [CFString: Any]
      let outputMetadata = CGImageSourceCopyProperties(source, nil) as? [CFString: Any]
      let inputInfo = inputMetadata?[inputKeys.dictionary] as? [CFString: Any]
      let outputInfo = outputMetadata?[outputKeys.dictionary] as? [CFString: Any]
      let loops = try #require(inputInfo?[inputKeys.loop] as? Int)
      #expect(outputInfo?[outputKeys.loop] as? Int == loops)
      for index in 0..<2 {
        let before = CGImageSourceCopyPropertiesAtIndex(original, index, nil) as? [CFString: Any]
        let after = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
        let originalTiming = before?[inputKeys.dictionary] as? [CFString: Any]
        let timing = after?[outputKeys.dictionary] as? [CFString: Any]
        let expected = try #require(originalTiming?[inputKeys.unclamped] as? Double)
        let actual = try #require(timing?[outputKeys.unclamped] as? Double)
        #expect(abs(actual - expected) < 0.001)
        #expect(after?[kCGImagePropertyGPSDictionary] == nil)
        let exif = after?[kCGImagePropertyExifDictionary] as? [CFString: Any]
        #expect(exif?[kCGImagePropertyExifUserComment] == nil)
        let frame = try #require(CGImageSourceCreateImageAtIndex(source, index, nil))
        let sample = try #require(
          CGContext(
            data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        sample.draw(frame, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        let pixel = try #require(sample.data?.assumingMemoryBound(to: UInt8.self))
        #expect(pixel[index == 0 ? 0 : 2] > 200)
      }
    }
  }

  @Test("Animations over the frame, canvas, dimension or byte budgets fail explicitly")
  func boundedAnimation() throws {
    let long = try Self.animation(type: .gif, delays: Array(repeating: 0.1, count: 201), loopCount: 0)
    let short = try Self.animation(type: .png, delays: [0.1, 0.2], loopCount: 0)
    #expect(throws: PhotoLibraryAttachment.ReportImageFailure.animationTooLarge) {
      try PhotoLibraryAttachment.stripImageMetadata(from: long)
    }
    // The GIF logical screen is 640 x 540, with 200 small 64 x 48 update rectangles.
    var largeCanvas = try Self.animation(type: .gif, delays: Array(repeating: 0.1, count: 200), loopCount: 0)
    largeCanvas.replaceSubrange(6..<10, with: [0x80, 0x02, 0x1c, 0x02])
    #expect(throws: PhotoLibraryAttachment.ReportImageFailure.animationTooLarge) {
      try PhotoLibraryAttachment.stripImageMetadata(from: largeCanvas)
    }
    #expect(throws: PhotoLibraryAttachment.ReportImageFailure.animationTooLarge) {
      try PhotoLibraryAttachment.stripImageMetadata(from: short, maxPixelSize: 20)
    }
    #expect(throws: PhotoLibraryAttachment.ReportImageFailure.animationTooLarge) {
      try PhotoLibraryAttachment.stripImageMetadata(from: short, maxBytes: 16)
    }
    let cleaned = try PhotoLibraryAttachment.stripImageMetadata(from: short)
    let source = try #require(CGImageSourceCreateWithData(cleaned.data as CFData, nil))
    let metadata = CGImageSourceCopyProperties(source, nil) as? [CFString: Any]
    let info = metadata?[kCGImagePropertyPNGDictionary] as? [CFString: Any]
    #expect(info?[kCGImagePropertyAPNGLoopCount] as? Int == 0)
  }

  private static func animationKeys(for type: UTType) -> (
    dictionary: CFString, delay: CFString, unclamped: CFString, loop: CFString
  ) {
    switch type {
    case .gif:
      (
        kCGImagePropertyGIFDictionary, kCGImagePropertyGIFDelayTime, kCGImagePropertyGIFUnclampedDelayTime,
        kCGImagePropertyGIFLoopCount
      )
    case .png:
      (
        kCGImagePropertyPNGDictionary, kCGImagePropertyAPNGDelayTime, kCGImagePropertyAPNGUnclampedDelayTime,
        kCGImagePropertyAPNGLoopCount
      )
    default:
      (
        kCGImagePropertyHEICSDictionary, kCGImagePropertyHEICSDelayTime, kCGImagePropertyHEICSUnclampedDelayTime,
        kCGImagePropertyHEICSLoopCount
      )
    }
  }

  private static func animation(type: UTType, delays: [Double], loopCount: Int) throws -> Data {
    let (dictionary, delay, _, loop) = animationKeys(for: type)
    let out = NSMutableData()
    let destination = try #require(
      CGImageDestinationCreateWithData(out, type.identifier as CFString, delays.count, nil))
    CGImageDestinationSetProperties(destination, [dictionary: [loop: loopCount]] as CFDictionary)
    let context = try #require(
      CGContext(
        data: nil, width: 64, height: 48, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    for (index, seconds) in delays.enumerated() {
      context.setFillColor(
        red: index.isMultiple(of: 2) ? 1 : 0, green: 0, blue: index.isMultiple(of: 2) ? 0 : 1, alpha: 1)
      context.fill(CGRect(x: 0, y: 0, width: 64, height: 48))
      let properties: [CFString: Any] = [
        dictionary: [delay: seconds],
        kCGImagePropertyExifDictionary: [kCGImagePropertyExifUserComment: "Synthetic note \(index)"],
        kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 37, kCGImagePropertyGPSLatitudeRef: "N"],
      ]
      CGImageDestinationAddImage(destination, try #require(context.makeImage()), properties as CFDictionary)
    }
    try #require(CGImageDestinationFinalize(destination))
    return out as Data
  }

  @Test("stripImageMetadata removes EXIF, GPS, TIFF, IPTC metadata and bakes EXIF orientation into pixels")
  func stripsEXIFAndGPSMetadataFromJPEGAndPNG() throws {
    let jpegWithMetadata = try Self.makeImageWithEXIFAndGPS(
      type: .jpeg,
      width: 40,
      height: 20,
      orientation: 6  // 90 deg CW: display dimensions become 20 x 40
    )

    // Verify source genuinely contains GPS + EXIF + TIFF metadata before stripping.
    let beforeSource = try #require(CGImageSourceCreateWithData(jpegWithMetadata as CFData, nil))
    let beforeProps = try #require(CGImageSourceCopyPropertiesAtIndex(beforeSource, 0, nil) as? [CFString: Any])
    #expect(beforeProps[kCGImagePropertyGPSDictionary] != nil)
    #expect(beforeProps[kCGImagePropertyExifDictionary] != nil)

    let sanitized = try PhotoLibraryAttachment.stripImageMetadata(from: jpegWithMetadata)
    #expect(sanitized.fileExtension == "jpg")

    let allowedExifKeys: Set<String> = [
      kCGImagePropertyExifColorSpace as String,
      kCGImagePropertyExifPixelXDimension as String,
      kCGImagePropertyExifPixelYDimension as String,
    ]

    let afterSource = try #require(CGImageSourceCreateWithData(sanitized.data as CFData, nil))
    let afterProps = try #require(CGImageSourceCopyPropertiesAtIndex(afterSource, 0, nil) as? [CFString: Any])
    #expect(afterProps[kCGImagePropertyGPSDictionary] == nil)
    #expect(afterProps[kCGImagePropertyIPTCDictionary] == nil)
    #expect(afterProps[kCGImagePropertyMakerAppleDictionary] == nil)
    if let exif = afterProps[kCGImagePropertyExifDictionary] as? [String: Any] {
      #expect(Set(exif.keys).isSubset(of: allowedExifKeys), "Unexpected EXIF keys retained: \(exif.keys)")
    }
    if let tiff = afterProps[kCGImagePropertyTIFFDictionary] as? [CFString: Any] {
      #expect(tiff[kCGImagePropertyTIFFMake] == nil)
      #expect(tiff[kCGImagePropertyTIFFModel] == nil)
      #expect(tiff[kCGImagePropertyTIFFSoftware] == nil)
    }
    let rawASCII = String(decoding: sanitized.data, as: UTF8.self)
    #expect(!rawASCII.contains("Sensitive EXIF comment"))
    #expect(!rawASCII.contains("iPhone 17 Pro"))
    #expect(!rawASCII.contains("2026:12:29"))
    // Orientation 6 was physically applied into the output pixel dimensions (40x20 -> 20x40).
    let afterImage = try #require(CGImageSourceCreateImageAtIndex(afterSource, 0, nil))
    #expect(afterImage.width == 20)
    #expect(afterImage.height == 40)

    // PNG with EXIF/GPS stays PNG and strips all metadata.
    let pngWithMetadata = try Self.makeImageWithEXIFAndGPS(
      type: .png, width: 16, height: 16, orientation: 1, alpha: 0.35)
    let sanitizedPNG = try PhotoLibraryAttachment.stripImageMetadata(from: pngWithMetadata)
    #expect(sanitizedPNG.fileExtension == "png")
    let afterPNGSource = try #require(CGImageSourceCreateWithData(sanitizedPNG.data as CFData, nil))
    let afterPNGProps = try #require(CGImageSourceCopyPropertiesAtIndex(afterPNGSource, 0, nil) as? [CFString: Any])
    #expect(afterPNGProps[kCGImagePropertyGPSDictionary] == nil)
    #expect(afterPNGProps[kCGImagePropertyIPTCDictionary] == nil)
    if let pngExif = afterPNGProps[kCGImagePropertyExifDictionary] as? [String: Any] {
      #expect(Set(pngExif.keys).isSubset(of: allowedExifKeys), "Unexpected PNG EXIF keys retained: \(pngExif.keys)")
    }
    let rawPNGASCII = String(decoding: sanitizedPNG.data, as: UTF8.self)
    #expect(!rawPNGASCII.contains("Sensitive EXIF comment"))
    #expect(!rawPNGASCII.contains("iPhone 17 Pro"))

    let pngFrame = try #require(CGImageSourceCreateImageAtIndex(afterPNGSource, 0, nil))
    #expect(AttachmentImage.hasTransparency(pngFrame))

    #expect(throws: PhotoLibraryAttachment.ReportImageFailure.unreadable) {
      try PhotoLibraryAttachment.stripImageMetadata(from: Data("not an image".utf8))
    }
  }

  private static func makeImageWithEXIFAndGPS(
    type: UTType, width: Int, height: Int, orientation: Int, alpha: CGFloat = 1, noise: Bool = false
  ) throws -> Data {
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let context = try #require(
      CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
      ))
    context.setFillColor(red: 0.2, green: 0.5, blue: 0.8, alpha: alpha)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    if noise {
      let pixels = try #require(context.data?.assumingMemoryBound(to: UInt8.self))
      var seed: UInt32 = 1234
      for index in stride(from: 0, to: width * height * 4, by: 4) {
        for channel in 0..<3 {
          seed = seed &* 1664525 &+ 1013904223
          pixels[index + channel] = UInt8(seed >> 26)
        }
      }
    }
    let cgImage = try #require(context.makeImage())

    let out = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil))
    let properties: [CFString: Any] = [
      kCGImagePropertyOrientation: orientation,
      kCGImagePropertyExifDictionary: [
        kCGImagePropertyExifUserComment: "Sensitive EXIF comment",
        kCGImagePropertyExifDateTimeOriginal: "2026:12:29 05:09:17",
      ],
      kCGImagePropertyGPSDictionary: [
        kCGImagePropertyGPSLatitude: 37.7749,
        kCGImagePropertyGPSLatitudeRef: "N",
        kCGImagePropertyGPSLongitude: 122.4194,
        kCGImagePropertyGPSLongitudeRef: "W",
      ],
      kCGImagePropertyTIFFDictionary: [
        kCGImagePropertyTIFFMake: "Apple",
        kCGImagePropertyTIFFModel: "iPhone 17 Pro",
        kCGImagePropertyTIFFSoftware: "iOS 26.4",
      ],
    ]
    CGImageDestinationAddImage(destination, cgImage, properties as CFDictionary)
    #expect(CGImageDestinationFinalize(destination))
    return out as Data
  }
}
