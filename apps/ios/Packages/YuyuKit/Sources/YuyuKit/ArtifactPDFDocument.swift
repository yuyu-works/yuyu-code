import CoreGraphics
import CoreText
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
        let box = page.getBoxRect(.cropBox).intersection(page.getBoxRect(.mediaBox))
        guard !box.isEmpty, box.minX.isFinite, box.minY.isFinite, box.width.isFinite, box.height.isFinite
        else { throw invalid }
        if first == nil, let png = try thumbnail(page, box: box) { first = (index, png) }
      }
    }
    guard let (index, png) = first else { throw invalid }
    return Self(data: data, thumbnail: png, previewPage: index, pageCount: pdf.numberOfPages)
  }

  private static func thumbnail(_ page: CGPDFPage, box: CGRect) throws -> Data? {
    let rotated = page.rotationAngle % 180 != 0
    let pageRect = CGRect(
      x: 0, y: 0, width: rotated ? box.height : box.width, height: rotated ? box.width : box.height)
    let scale = 1024 / max(box.width, box.height)
    guard scale.isFinite else { throw invalid }
    let width = max(1, Int((pageRect.width * scale).rounded()))
    let height = max(1, Int((pageRect.height * scale).rounded()))
    let rect = CGRect(x: 0, y: 0, width: width, height: height)
    let scaleX = rect.width / pageRect.width
    let scaleY = rect.height / pageRect.height
    guard scaleX.isFinite, scaleY.isFinite else { throw invalid }
    guard
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { throw invalid }
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(rect)
    // The PDF transform only scales down. Let it position and rotate the crop at its native
    // size, then map both axes to the exact pixel bounds so no margin counts as page content.
    context.scaleBy(x: scaleX, y: scaleY)
    context.concatenate(page.getDrawingTransform(.cropBox, rect: pageRect, rotate: 0, preserveAspectRatio: false))
    context.drawPDFPage(page)
    guard let pixels = context.data else { throw invalid }
    let samples = UnsafeRawBufferPointer(start: pixels, count: width * height * 4)
    // The background can be any color. Allow for rounding noise but keep even a small mark.
    let background = ((height / 2) * width + width / 2) * 4
    let hasInk = stride(from: 0, to: samples.count, by: 4).contains { offset in
      abs(Int(samples[offset]) - Int(samples[background])) > 2
        || abs(Int(samples[offset + 1]) - Int(samples[background + 1])) > 2
        || abs(Int(samples[offset + 2]) - Int(samples[background + 2])) > 2
    }
    guard hasInk else { return nil }
    return try png(context)
  }

  public func previewCaption() -> String.LocalizationValue {
    if previewPage > 1 { return "Preview of page \(previewPage) · \(pageCount) pages" }
    if pageCount == 1 { return "PDF preview · 1 page" }
    return "PDF preview · \(pageCount) pages"
  }

  /// A separate opt-in image, never a substitute for the PDF in a file activity.
  @concurrent public func card(title: String, caption: String) async throws -> Data {
    try Task.checkCancellation()
    guard let source = CGImageSourceCreateWithData(thumbnail as CFData, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
      let context = CGContext(
        data: nil, width: 1080, height: 1320, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { throw Self.invalid }
    context.setFillColor(gray: 0.95, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 1080, height: 1320))
    let scale = 976 / CGFloat(max(image.width, image.height))
    let width = CGFloat(image.width) * scale
    let height = CGFloat(image.height) * scale
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 540 - width / 2, y: 540 - height / 2, width: width, height: height))
    context.setFillColor(gray: 0, alpha: 1)
    func line(_ string: String, size: CGFloat, y: CGFloat) {
      let font = CTFontCreateWithName("Helvetica-Bold" as CFString, size, nil)
      let attributes = [NSAttributedString.Key(kCTFontAttributeName as String): font]
      func make(_ text: String) -> CTLine {
        CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes) as CFAttributedString)
      }
      let full = make(string)
      context.textPosition = CGPoint(x: 52, y: y)
      CTLineDraw(CTLineCreateTruncatedLine(full, 976, .end, make("…")) ?? full, context)
    }
    line(ArtifactShareFile.safeTitle(title), size: 56, y: 1200)
    line(caption, size: 34, y: 1118)
    return try Self.png(context)
  }

  private static func png(_ context: CGContext) throws -> Data {
    let bytes = NSMutableData()
    guard let image = context.makeImage(),
      let destination = CGImageDestinationCreateWithData(
        bytes as CFMutableData, UTType.png.identifier as CFString, 1, nil)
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
    guard let consumer = CGDataConsumer(data: bytes as CFMutableData),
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
