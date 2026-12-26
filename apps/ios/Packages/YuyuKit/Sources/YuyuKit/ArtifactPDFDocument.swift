import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// PDF bytes and a thumbnail of the first page with visible ink, derived from those same bytes.
public struct ArtifactPDFDocument: Sendable {
  public let data: Data
  public let thumbnail: Data
  public let previewPage: Int
  public let pageCount: Int

  static let maxBytes = 64 * 1024 * 1024
  static let maxPages = 512
  static var invalid: HostRequestError {
    HostRequestError(code: "export_failed", message: t("The host sent a malformed answer."))
  }

  static func open(_ data: Data) throws -> CGPDFDocument {
    guard data.count <= maxBytes, data.starts(with: "%PDF-".utf8),
      data.suffix(1024).range(of: Data("%%EOF".utf8)) != nil,
      let provider = CGDataProvider(data: data as CFData), let pdf = CGPDFDocument(provider),
      pdf.isUnlocked, (1...maxPages).contains(pdf.numberOfPages)
    else { throw invalid }
    return pdf
  }

  @concurrent public static func check(_ data: Data, expectedPages: Int? = nil) async throws -> Self {
    try Task.checkCancellation()
    let pdf = try open(data)
    guard expectedPages == nil || expectedPages == pdf.numberOfPages else { throw invalid }
    var first: (Int, Data)?
    for index in 1...pdf.numberOfPages {
      try Task.checkCancellation()
      try autoreleasepool {
        guard let page = pdf.page(at: index) else { throw invalid }
        let box = page.getBoxRect(.cropBox)
        guard box.width.isFinite, box.height.isFinite, !box.isEmpty else { throw invalid }
        if first == nil, let png = try thumbnail(page, box: box) { first = (index, png) }
      }
    }
    guard let (index, png) = first else { throw invalid }
    return Self(data: data, thumbnail: png, previewPage: index, pageCount: pdf.numberOfPages)
  }

  private static func thumbnail(_ page: CGPDFPage, box: CGRect) throws -> Data? {
    let rotated = page.rotationAngle % 180 != 0
    let scale = 1024 / max(box.width, box.height)
    guard scale.isFinite else { throw invalid }
    let width = max(1, Int(((rotated ? box.height : box.width) * scale).rounded()))
    let height = max(1, Int(((rotated ? box.width : box.height) * scale).rounded()))
    let rect = CGRect(x: 0, y: 0, width: width, height: height)
    guard let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { throw invalid }
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(rect)
    context.concatenate(page.getDrawingTransform(.cropBox, rect: rect, rotate: 0, preserveAspectRatio: true))
    context.drawPDFPage(page)
    guard let pixels = context.data else { throw invalid }
    let samples = UnsafeRawBufferPointer(start: pixels, count: width * height * 4)
    guard samples.contains(where: { $0 != 255 }) else { return nil }
    let bytes = NSMutableData()
    guard let image = context.makeImage(),
      let destination = CGImageDestinationCreateWithData(bytes, UTType.png.identifier as CFString, 1, nil)
    else { throw invalid }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { throw invalid }
    return bytes as Data
  }
}

/// Append one WebKit capture at a time, retaining neither web views nor an array of page bitmaps.
public actor ArtifactPDFWriter {
  private let bytes = NSMutableData()
  private var output: CGContext?
  private var count = 0

  public init() throws {
    guard let consumer = CGDataConsumer(data: bytes),
      let context = CGContext(consumer: consumer, mediaBox: nil, nil)
    else { throw ArtifactPDFDocument.invalid }
    output = context
  }

  public func append(_ data: Data) throws {
    try Task.checkCancellation()
    guard let output, count < ArtifactPDFDocument.maxPages else { throw ArtifactPDFDocument.invalid }
    let pdf = try ArtifactPDFDocument.open(data)
    guard pdf.numberOfPages == 1, let page = pdf.page(at: 1) else { throw ArtifactPDFDocument.invalid }
    var box = page.getBoxRect(.mediaBox)
    guard !box.isEmpty, box.width.isFinite, box.height.isFinite else { throw ArtifactPDFDocument.invalid }
    let bounds = Data(bytes: &box, count: MemoryLayout<CGRect>.size)
    output.beginPDFPage([kCGPDFContextMediaBox as String: bounds] as CFDictionary)
    output.drawPDFPage(page)
    output.endPDFPage()
    guard bytes.length <= ArtifactPDFDocument.maxBytes else { throw ArtifactPDFDocument.invalid }
    count += 1
  }

  public func finish() async throws -> ArtifactPDFDocument {
    guard let output else { throw ArtifactPDFDocument.invalid }
    output.closePDF()
    self.output = nil
    return try await ArtifactPDFDocument.check(bytes as Data, expectedPages: count)
  }
}
