import CoreGraphics
import CoreTransferable
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Media classification for an item picked from the system photo library.
public enum PhotoLibraryMediaKind: Hashable, Sendable {
  case image
  case video
}

/// A temporary copy of a transferred file stored inside a unique staging directory so it outlives
/// `FileRepresentation`'s import callback and can be removed atomically once read.
public struct StagedAttachmentFile: Hashable, Sendable {
  public let url: URL
  public let directory: URL
  public let sourceFileName: String

  public init(url: URL, directory: URL, sourceFileName: String) {
    self.url = url
    self.directory = directory
    self.sourceFileName = sourceFileName
  }

  /// Removes the staging directory and its copied file; safe to call multiple times.
  public func cleanup() {
    try? FileManager.default.removeItem(at: directory)
  }
}

/// Re-encoded image bytes stripped of EXIF, GPS, IPTC, TIFF, MakerApple, and XMP metadata.
public struct SanitizedImage: Hashable, Sendable {
  public let data: Data
  public let fileExtension: String

  fileprivate init(data: Data, fileExtension: String) {
    self.data = data
    self.fileExtension = fileExtension
  }
}

/// Result of importing an image through `FileRepresentation`, carried as a value so size-limit
/// failures are not replaced by `CoreTransferable`'s generic `TransferableSupportError`.
public enum PhotoLibraryImageOutcome: Hashable, Sendable {
  case data(Data)
  case tooLarge(byteCount: Int64)
  case unreadable
  case failed(message: String)
}

/// `Transferable` wrapper that imports a photo-library image as a temporary file on disk and
/// checks its size before reading bytes into RAM.
public struct PickedImageTransfer: Transferable, Sendable {
  public let outcome: PhotoLibraryImageOutcome

  public init(outcome: PhotoLibraryImageOutcome) {
    self.outcome = outcome
  }

  public static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .image) { received in
      PickedImageTransfer(
        outcome: PhotoLibraryAttachment.readTransferredImage(
          from: received.file,
          maxBytes: ByteStreams.maxUpload
        )
      )
    }
  }
}

/// Result of importing a video through `FileRepresentation`, carried as a value so size-limit and
/// staging failures are not replaced by `CoreTransferable`'s generic `TransferableSupportError`.
public enum PhotoLibraryVideoOutcome: Hashable, Sendable {
  case staged(StagedAttachmentFile)
  case tooLarge(fileName: String, byteCount: Int64)
  case unreadable
  case failed(message: String)
}

/// `Transferable` wrapper that imports a photo-library video as a temporary file on disk instead of
/// loading the entire video into RAM.
public struct PickedVideoTransfer: Transferable, Sendable {
  public let outcome: PhotoLibraryVideoOutcome

  public init(outcome: PhotoLibraryVideoOutcome) {
    self.outcome = outcome
  }

  public static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .movie) { received in
      PickedVideoTransfer(
        outcome: PhotoLibraryAttachment.stageTransferredVideo(
          from: received.file,
          maxBytes: ByteStreams.maxUpload
        )
      )
    }
  }
}

/// Helpers for classifying photo-library items, normalizing video filenames/extensions, and safely
/// staging transferred video files on disk without loading oversized videos into RAM.
public enum PhotoLibraryAttachment {
  private static let tempExtensions: Set<String> = ["tmp", "temp", "part", "dat", "bin"]
  private static let fallbackVideoExtension = "mov"

  /// Whether `type` represents an image or Live Photo (which should stay on the image path).
  public static func isImageType(_ type: UTType) -> Bool {
    type.conforms(to: .image) || type.conforms(to: .livePhoto)
  }

  /// Whether `type` represents a video or movie container.
  public static func isVideoType(_ type: UTType) -> Bool {
    if type.conforms(to: .movie) || type.conforms(to: .video) {
      return true
    }
    if let ext = type.preferredFilenameExtension {
      return isVideoExtension(ext)
    }
    return false
  }

  /// Classifies a `PhotosPickerItem`'s `supportedContentTypes` into `.image` or `.video`.
  /// Images and Live Photos always stay on `.image`, even if paired with a movie representation.
  public static func mediaKind(for contentTypes: [UTType]) -> PhotoLibraryMediaKind {
    guard !contentTypes.isEmpty else { return .image }
    if contentTypes.contains(where: isImageType) {
      return .image
    }
    if contentTypes.contains(where: isVideoType) {
      return .video
    }
    return .image
  }

  /// Whether `ext` (without leading dot) is a recognized video file extension.
  public static func isVideoExtension(_ ext: String) -> Bool {
    let lower = ext.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !lower.isEmpty, isPlainExtension(lower) else { return false }
    if FilePath.mediaKind("file.\(lower)") == .video {
      return true
    }
    if let type = UTType(filenameExtension: lower) {
      return type.conforms(to: .movie) || type.conforms(to: .video)
    }
    return false
  }

  /// Whether `name` carries a recognized video extension.
  public static func isVideoFileName(_ name: String) -> Bool {
    isVideoExtension((name as NSString).pathExtension)
  }

  /// Best file extension for a video item from its `supportedContentTypes`, container header bytes,
  /// or default fallback (`mov`).
  public static func preferredVideoExtension(for contentTypes: [UTType], headerBytes: Data = Data()) -> String {
    for type in contentTypes where isVideoType(type) {
      if let ext = type.preferredFilenameExtension?.lowercased(), isPlainExtension(ext) {
        return ext
      }
    }
    if let sniffed = sniffVideoExtension(from: headerBytes) {
      return sniffed
    }
    return fallbackVideoExtension
  }

  /// Placeholder filename for a video before its exported filename is known.
  public static func defaultVideoFileName(baseName: String, contentTypes: [UTType]) -> String {
    let cleanBase = sanitizedBaseName(baseName) ?? "Video"
    return "\(cleanBase).\(preferredVideoExtension(for: contentTypes))"
  }

  /// Produces a safe, readable video filename with a valid video extension so the host preserves
  /// the extension and infers the right MIME type.
  public static func normalizedVideoFileName(
    sourceFileName: String,
    supportedContentTypes: [UTType],
    fallbackBaseName: String,
    headerBytes: Data = Data()
  ) -> String {
    let fallbackBase = sanitizedBaseName(fallbackBaseName) ?? "Video"
    let cleaned = sanitizedFileName(sourceFileName)

    guard let cleaned else {
      let ext = preferredVideoExtension(for: supportedContentTypes, headerBytes: headerBytes)
      return "\(fallbackBase).\(ext)"
    }

    let rawExt = (cleaned as NSString).pathExtension
    let rawBase = (cleaned as NSString).deletingPathExtension

    if isVideoExtension(rawExt) {
      if isSyntheticFileName(rawBase) {
        return "\(fallbackBase).\(rawExt.lowercased())"
      }
      return "\(rawBase).\(rawExt)"
    }

    let inferredExt = preferredVideoExtension(for: supportedContentTypes, headerBytes: headerBytes)
    if tempExtensions.contains(rawExt.lowercased()) {
      let base = isSyntheticFileName(rawBase) ? fallbackBase : rawBase
      return "\(base).\(inferredExt)"
    }

    let base = isSyntheticFileName(cleaned) ? fallbackBase : cleaned
    return "\(base).\(inferredExt)"
  }

  /// Pre-checks the size of `sourceURL` and reads bounded image bytes without loading oversized
  /// files into RAM.
  public static func readTransferredImage(
    from sourceURL: URL,
    maxBytes: Int = ByteStreams.maxUpload
  ) -> PhotoLibraryImageOutcome {
    let resolvedSource = sourceURL.resolvingSymlinksInPath()
    if let size = AttachmentFile.fileSize(at: resolvedSource) {
      if size > Int64(maxBytes) {
        return .tooLarge(byteCount: size)
      }
      if size == 0 {
        return .unreadable
      }
    }
    do {
      let bytes = try AttachmentFile.readBoundedBytes(at: resolvedSource, maxBytes: maxBytes)
      return bytes.isEmpty ? .unreadable : .data(bytes)
    } catch AttachmentFile.ReadFailure.tooLarge {
      return .tooLarge(byteCount: Int64(maxBytes) + 1)
    } catch {
      return .failed(message: error.localizedDescription)
    }
  }

  /// Pre-checks the size of `sourceURL` and copies it into an isolated staging directory under
  /// `temporaryRoot`. Oversized files fail immediately without copying or loading bytes into RAM.
  public static func stageTransferredVideo(
    from sourceURL: URL,
    maxBytes: Int = ByteStreams.maxUpload,
    temporaryRoot: URL = FileManager.default.temporaryDirectory
  ) -> PhotoLibraryVideoOutcome {
    let resolvedSource = sourceURL.resolvingSymlinksInPath()
    let sourceName = sourceURL.lastPathComponent

    if let size = AttachmentFile.fileSize(at: resolvedSource) {
      if size > Int64(maxBytes) {
        return .tooLarge(fileName: sourceName, byteCount: size)
      }
      if size == 0 {
        return .unreadable
      }
    }

    let fileManager = FileManager.default
    let directory = temporaryRoot.appending(
      path: "KettuPickedVideo-\(UUID().uuidString)",
      directoryHint: .isDirectory
    )

    do {
      try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
      let initialName = sanitizedFileName(sourceName) ?? "video"
      let destination = directory.appending(path: initialName, directoryHint: .notDirectory)
      try fileManager.copyItem(at: resolvedSource, to: destination)

      if let copiedSize = AttachmentFile.fileSize(at: destination) {
        if copiedSize > Int64(maxBytes) {
          try? fileManager.removeItem(at: directory)
          return .tooLarge(fileName: sourceName, byteCount: copiedSize)
        }
        if copiedSize == 0 {
          try? fileManager.removeItem(at: directory)
          return .unreadable
        }
      }

      return .staged(
        StagedAttachmentFile(
          url: destination,
          directory: directory,
          sourceFileName: sourceName
        )
      )
    } catch {
      try? fileManager.removeItem(at: directory)
      return .failed(message: error.localizedDescription)
    }
  }

  /// Applies `supportedContentTypes` and `fallbackBaseName` to a transfer outcome, renaming the
  /// staged file inside its unique staging directory when its filename needs normalization.
  public static func finalizeVideoTransfer(
    _ outcome: PhotoLibraryVideoOutcome,
    supportedContentTypes: [UTType],
    fallbackBaseName: String
  ) -> PhotoLibraryVideoOutcome {
    switch outcome {
    case .tooLarge(let fileName, let byteCount):
      let normalized = normalizedVideoFileName(
        sourceFileName: fileName,
        supportedContentTypes: supportedContentTypes,
        fallbackBaseName: fallbackBaseName
      )
      return .tooLarge(fileName: normalized, byteCount: byteCount)
    case .unreadable:
      return .unreadable
    case .failed(let message):
      return .failed(message: message)
    case .staged(let staged):
      let header = peekHeaderBytes(at: staged.url)
      let normalized = normalizedVideoFileName(
        sourceFileName: staged.sourceFileName,
        supportedContentTypes: supportedContentTypes,
        fallbackBaseName: fallbackBaseName,
        headerBytes: header
      )
      guard normalized != staged.url.lastPathComponent else {
        return .staged(staged)
      }
      let renamedURL = staged.directory.appending(path: normalized, directoryHint: .notDirectory)
      do {
        let fileManager = FileManager.default
        if normalized.lowercased() == staged.url.lastPathComponent.lowercased() {
          let intermediate = staged.directory.appending(path: "\(UUID().uuidString).tmp", directoryHint: .notDirectory)
          try fileManager.moveItem(at: staged.url, to: intermediate)
          try fileManager.moveItem(at: intermediate, to: renamedURL)
        } else {
          try fileManager.moveItem(at: staged.url, to: renamedURL)
        }
        return .staged(
          StagedAttachmentFile(
            url: renamedURL,
            directory: staged.directory,
            sourceFileName: normalized
          )
        )
      } catch {
        staged.cleanup()
        return .failed(message: error.localizedDescription)
      }
    }
  }

  public enum ReportImageFailure: Error, Equatable, Sendable {
    case unreadable, tooLarge, animationTooLarge
  }

  /// Only reports distinguish oversized animations. Inspect the temporary file while it is still available.
  public struct ReportImageTransfer: Transferable, Sendable {
    public let outcome: PhotoLibraryImageOutcome
    public let oversizedAnimation: Bool

    init(from url: URL) {
      outcome = PhotoLibraryAttachment.readTransferredImage(from: url)
      if case .tooLarge = outcome {
        oversizedAnimation = Self.animationHeader(PhotoLibraryAttachment.peekHeaderBytes(at: url, limit: 64 * 1024))
      } else {
        oversizedAnimation = false
      }
    }

    public static var transferRepresentation: some TransferRepresentation {
      FileRepresentation(importedContentType: .image) { received in
        ReportImageTransfer(from: received.file)
      }
    }

    // A bounded prefix may not contain a complete frame. Accept only positive animation hints.
    static func animationHeader(_ header: Data) -> Bool {
      guard let source = CGImageSourceCreateWithData(header as CFData, nil) else { return false }
      switch CGImageSourceGetType(source) as String? {
      case "public.heics":
        return true
      case UTType.png.identifier:
        let properties = CGImageSourceCopyProperties(source, nil) as? [CFString: Any]
        let png = properties?[kCGImagePropertyPNGDictionary] as? [CFString: Any]
        return png?[kCGImagePropertyAPNGLoopCount] != nil || CGImageSourceGetCount(source) > 1
      case UTType.gif.identifier:
        let application = Data([0x21, 0xff, 0x0b])
        return ["NETSCAPE2.0", "ANIMEXTS1.0"].contains { header.range(of: application + Data($0.utf8)) != nil }
          || CGImageSourceGetCount(source) > 1
      default:
        return false
      }
    }
  }

  /// Re-encode report images from oriented pixels, carrying only playback timing for animations.
  public static func stripImageMetadata(
    from data: Data,
    maxPixelSize: Int = 4096,
    jpegQuality: Double = 0.88,
    maxBytes: Int = ByteStreams.maxUpload
  ) throws -> SanitizedImage {
    let options = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithData(data as CFData, options),
      CGImageSourceGetCount(source) > 0, CGImageSourceGetStatus(source) == .statusComplete
    else { throw ReportImageFailure.unreadable }

    let count = CGImageSourceGetCount(source)
    let limit = min(maxPixelSize, 4096)
    if count > 1 {
      // ImageIO builds the full frame info array when copying container properties.
      guard count <= 200 else { throw ReportImageFailure.animationTooLarge }
      let type = CGImageSourceGetType(source) as String?
      let properties = CGImageSourceCopyProperties(source, nil) as? [CFString: Any]
      if let animation = AnimationFormat(type: type, properties: properties) {
        return try encodeAnimation(
          source, count: count, format: animation, metadata: properties?[animation.key] as? [CFString: Any],
          maxPixelSize: limit, maxBytes: maxBytes)
      }
      // A HEIF photo can contain other still images without being an animation.
      guard type == UTType.heic.identifier || type == UTType.heif.identifier else {
        throw ReportImageFailure.unreadable
      }
    }

    let index = CGImageSourceGetPrimaryImageIndex(source)
    let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
    let longest = max(
      properties?[kCGImagePropertyPixelWidth] as? Int ?? limit,
      properties?[kCGImagePropertyPixelHeight] as? Int ?? limit)
    var side = min(longest, limit)
    while side > 0 {
      let result: SanitizedImage? = try autoreleasepool {
        let image = try orientedFrame(source, index: index, side: side)
        // yuyu: An opaque HEIC often decodes into an RGBA buffer.
        let transparent = AttachmentImage.hasTransparency(image)
        let type: UTType = transparent ? .png : .jpeg
        let bytes = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil) else {
          throw ReportImageFailure.unreadable
        }
        let quality = [kCGImageDestinationLossyCompressionQuality: jpegQuality] as CFDictionary
        CGImageDestinationAddImage(destination, image, transparent ? nil : quality)
        guard CGImageDestinationFinalize(destination), bytes.length > 0 else {
          throw ReportImageFailure.unreadable
        }
        guard bytes.length <= maxBytes else { return nil }
        return SanitizedImage(data: bytes as Data, fileExtension: transparent ? "png" : "jpg")
      }
      if let result { return result }
      side = side * 3 / 4
    }
    throw ReportImageFailure.tooLarge
  }

  private static func orientedFrame(_ source: CGImageSource, index: Int, side: Int) throws -> CGImage {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: side,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    // yuyu: Do not bypass the size limit or orientation transform on a decoding failure.
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary),
      CGImageSourceGetStatusAtIndex(source, index) == .statusComplete
    else { throw ReportImageFailure.unreadable }
    return image
  }

  private enum AnimationFormat {
    case gif, png, heics

    init?(type: String?, properties: [CFString: Any]?) {
      if type == UTType.gif.identifier {
        self = .gif
      } else if type == UTType.png.identifier {
        self = .png
      } else if type == "public.heics" || properties?[kCGImagePropertyHEICSDictionary] != nil {
        self = .heics
      } else {
        return nil
      }
    }

    var key: CFString {
      switch self {
      case .gif: kCGImagePropertyGIFDictionary
      case .png: kCGImagePropertyPNGDictionary
      case .heics: kCGImagePropertyHEICSDictionary
      }
    }

    var loop: CFString {
      switch self {
      case .gif: kCGImagePropertyGIFLoopCount
      case .png: kCGImagePropertyAPNGLoopCount
      case .heics: kCGImagePropertyHEICSLoopCount
      }
    }

    var canvas: (width: CFString, height: CFString) {
      switch self {
      case .gif: (kCGImagePropertyGIFCanvasPixelWidth, kCGImagePropertyGIFCanvasPixelHeight)
      case .png: (kCGImagePropertyAPNGCanvasPixelWidth, kCGImagePropertyAPNGCanvasPixelHeight)
      case .heics: (kCGImagePropertyHEICSCanvasPixelWidth, kCGImagePropertyHEICSCanvasPixelHeight)
      }
    }

    var delay: CFString {
      switch self {
      case .gif: kCGImagePropertyGIFDelayTime
      case .png: kCGImagePropertyAPNGDelayTime
      case .heics: kCGImagePropertyHEICSDelayTime
      }
    }

    var unclamped: CFString {
      switch self {
      case .gif: kCGImagePropertyGIFUnclampedDelayTime
      case .png: kCGImagePropertyAPNGUnclampedDelayTime
      case .heics: kCGImagePropertyHEICSUnclampedDelayTime
      }
    }
  }

  private static func encodeAnimation(
    _ source: CGImageSource, count: Int, format: AnimationFormat, metadata: [CFString: Any]?,
    maxPixelSize: Int, maxBytes: Int
  ) throws -> SanitizedImage {
    var remainingPixels = 64_000_000
    // A small update rectangle can still require a full composited canvas for every frame.
    if let width = metadata?[format.canvas.width] as? Int,
      let height = metadata?[format.canvas.height] as? Int
    {
      guard width > 0, height > 0 else { throw ReportImageFailure.unreadable }
      guard max(width, height) <= maxPixelSize, width <= remainingPixels / count / height else {
        throw ReportImageFailure.animationTooLarge
      }
    }
    // ImageIO's HEICS encoder changes frame delays and loop counts. APNG carries both.
    let output: AnimationFormat = format == .gif ? .gif : .png
    let type: UTType = output == .gif ? .gif : .png
    let bytes = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, count, nil) else {
      throw ReportImageFailure.unreadable
    }
    if let loops = metadata?[format.loop] as? Int {
      CGImageDestinationSetProperties(destination, [output.key: [output.loop: loops]] as CFDictionary)
    }
    for index in 0..<count {
      try autoreleasepool {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int, width > 0,
          let height = properties[kCGImagePropertyPixelHeight] as? Int, height > 0,
          let frame = properties[format.key] as? [CFString: Any],
          let seconds = (frame[format.unclamped] ?? frame[format.delay]) as? Double,
          seconds.isFinite, seconds >= 0
        else { throw ReportImageFailure.unreadable }
        guard max(width, height) <= maxPixelSize, width <= remainingPixels / height else {
          throw ReportImageFailure.animationTooLarge
        }
        remainingPixels -= width * height
        let image = try orientedFrame(source, index: index, side: max(width, height))
        let timing = [output.key: [output.delay: seconds]] as CFDictionary
        CGImageDestinationAddImage(destination, image, timing)
        guard bytes.length <= maxBytes else { throw ReportImageFailure.animationTooLarge }
      }
    }
    guard CGImageDestinationFinalize(destination), bytes.length > 0 else { throw ReportImageFailure.unreadable }
    guard bytes.length <= maxBytes else { throw ReportImageFailure.animationTooLarge }
    guard let check = CGImageSourceCreateWithData(bytes as CFData, nil), CGImageSourceGetCount(check) == count else {
      throw ReportImageFailure.unreadable
    }
    return SanitizedImage(data: bytes as Data, fileExtension: output == .gif ? "gif" : "png")
  }

  /// Sniffs common video container signatures from the first 12 bytes of a file.
  static func sniffVideoExtension(from headerBytes: Data) -> String? {
    let bytes = [UInt8](headerBytes.prefix(12))
    if bytes.count >= 12,
      bytes[4] == 0x66, bytes[5] == 0x74, bytes[6] == 0x79, bytes[7] == 0x70
    {
      // ISO BMFF `ftyp` box: `qt  ` is QuickTime (.mov), other brands (isom/mp42/avc1/...) are MP4.
      if bytes[8] == 0x71, bytes[9] == 0x74, bytes[10] == 0x20, bytes[11] == 0x20 {
        return "mov"
      }
      return "mp4"
    }
    if bytes.count >= 4,
      bytes[0] == 0x1A, bytes[1] == 0x45, bytes[2] == 0xDF, bytes[3] == 0xA3
    {
      return "webm"
    }
    return nil
  }

  private static func peekHeaderBytes(at url: URL, limit: Int = 12) -> Data {
    guard let handle = try? FileHandle(forReadingFrom: url) else { return Data() }
    defer { try? handle.close() }
    return (try? handle.read(upToCount: limit)) ?? Data()
  }

  private static func isPlainExtension(_ ext: String) -> Bool {
    guard !ext.isEmpty, ext.count <= 16 else { return false }
    return ext.unicodeScalars.allSatisfy { scalar in
      (scalar >= "a" && scalar <= "z") || (scalar >= "0" && scalar <= "9")
    }
  }

  private static func sanitizedFileName(_ raw: String) -> String? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
      trimmed != ".",
      trimmed != "..",
      !trimmed.contains("/"),
      !trimmed.contains("\\"),
      !trimmed.contains("\0")
    else { return nil }
    return trimmed
  }

  private static func sanitizedBaseName(_ raw: String) -> String? {
    guard let cleaned = sanitizedFileName(raw) else { return nil }
    return cleaned
  }

  private static func isSyntheticFileName(_ baseName: String) -> Bool {
    let trimmed = baseName.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty || trimmed == "." || trimmed == ".." {
      return true
    }
    let lowered = trimmed.lowercased()
    if lowered.hasPrefix("version="), lowered.contains("uuid=") {
      return true
    }
    if UUID(uuidString: trimmed) != nil {
      return true
    }
    return false
  }
}
