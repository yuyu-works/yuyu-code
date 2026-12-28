import Foundation

/// A document uses its page files in reading order. Only a regular web page prints by scroll extent.
public enum ArtifactPrintPlan: Sendable, Equatable {
  case web(String)
  case canvas([CanvasPage])

  /// Retain only a version-relative HTML filename. The private origin, query and fragment
  /// must never become part of the activity item or the path sent to the host.
  public static func webPath(
    _ url: URL, scheme: String, origin: String, version: Int, files: Set<String>
  ) -> String? {
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
      parts.scheme == scheme, parts.percentEncodedHost == origin,
      parts.user == nil, parts.password == nil, parts.port == nil,
      let served = ArtifactPaths.served(percentEncodedPath: parts.percentEncodedPath, query: parts.queryItems ?? []),
      served.version == version, served.page == nil, ArtifactPaths.isHTML(served.path),
      files.isEmpty ? served.path == ArtifactPaths.entry : files.contains(served.path)
    else { return nil }
    return served.path
  }

  @concurrent public static func resolve(
    _ content: ArtifactContent, version: Int, manifest: Data?, path: String = ArtifactPaths.entry,
    only: CanvasPage? = nil
  ) async throws -> Self {
    guard content.version == version, version > 0, !content.isUnknown, content.type == nil else {
      throw ArtifactPDFDocument.invalid
    }
    var pages: [CanvasPage]
    if content.isCanvasDocument {
      guard let manifest else { throw ArtifactPDFDocument.invalid }
      let doc = try CanvasDocument.parse(manifest)
      let files = Set(content.files.map(\.path))
      pages = doc.canvases.flatMap { doc.layout(canvas: $0.id, has: files.contains).pages.map(\.page) }
        .sorted { $0.number < $1.number }
      guard !pages.isEmpty, pages.count == doc.pages.count else { throw ArtifactPDFDocument.invalid }
    } else {
      pages = Canvas.rows(html: content.html).flatMap(\.pages)
      if pages.count < 2 {
        guard only == nil, ArtifactPaths.pathProblem(path) == nil, ArtifactPaths.isHTML(path), content.has(path)
        else { throw ArtifactPDFDocument.invalid }
        return .web(path)
      }
    }
    if let only { pages = pages.filter { $0 == only } }
    guard (1...ArtifactPDFDocument.maxPages).contains(pages.count),
      pages.allSatisfy({ page in
        guard let file = page.file else { return !content.isCanvasDocument }
        return !page.blank && ArtifactPaths.pathProblem(file) == nil && ArtifactPaths.isHTML(file)
      })
    else { throw ArtifactPDFDocument.invalid }
    return .canvas(pages)
  }

  public static func slices(size: CGSize, pageHeight: CGFloat) throws -> [CGRect] {
    guard size.width.isFinite, size.width > 0, size.width <= 8192,
      size.height.isFinite, size.height > 0, pageHeight.isFinite, pageHeight > 0,
      size.height <= pageHeight * CGFloat(ArtifactPDFDocument.maxPages)
    else { throw ArtifactPDFDocument.invalid }
    return (0..<Int(ceil(size.height / pageHeight))).map { index in
      let y = CGFloat(index) * pageHeight
      return CGRect(x: 0, y: y, width: size.width, height: min(pageHeight, size.height - y))
    }
  }
}
