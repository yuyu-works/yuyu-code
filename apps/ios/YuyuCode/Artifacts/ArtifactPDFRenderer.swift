import UIKit
import WebKit
import YuyuKit

enum ArtifactExportPhase: Equatable {
  case preparing, generating, page(Int, Int), checking
}

struct ArtifactPDF {
  let client: HostClient
  let id: String
  let version: Int
  let hostId: String?
  let sessionId: String?

  @MainActor func document(
    in window: UIWindow, path: String = ArtifactPaths.entry, only: CanvasPage? = nil,
    progress: @MainActor (ArtifactExportPhase) -> Void
  ) async throws -> ArtifactPDFDocument {
    let handler = ArtifactSchemeHandler(client: client, artifactId: id, sourceHostId: hostId, sessionId: sessionId)
    handler.exportVersion = version
    let content = try await handler.content(version)
    try Task.checkCancellation()
    guard content.version == version else { throw ArtifactFiles.failure }
    let manifest = content.isCanvasDocument ? try await handler.file(version, path: ArtifactPaths.canvas) : nil
    let plan = try await ArtifactPrintPlan.resolve(
      content, version: version, manifest: manifest, path: path, only: only)
    try Task.checkCancellation()
    let writer = try ArtifactPDFWriter()
    progress(.generating)
    switch plan {
    case .web(let path):
      try await capture(handler, in: window, path: path, page: nil, writer: writer, progress: progress)
    case .canvas(let pages):
      for (index, page) in pages.enumerated() {
        try Task.checkCancellation()
        progress(.page(index + 1, pages.count))
        try await capture(handler, in: window, path: path, page: page, writer: writer, progress: progress)
      }
    }
    try Task.checkCancellation()
    progress(.checking)
    return try await writer.finish()
  }

  private enum Event: Sendable {
    case loaded, ready([Double]), captured(Data)
  }

  /// The stream also interrupts a pending JavaScript or PDF callback on cancellation or process loss.
  @MainActor private func capture(
    _ handler: ArtifactSchemeHandler, in window: UIWindow, path: String, page: CanvasPage?,
    writer: ArtifactPDFWriter, progress: @MainActor (ArtifactExportPhase) -> Void
  ) async throws {
    guard let configuration = await ArtifactWeb.configuration(handler) else { throw ArtifactFiles.failure }
    try Task.checkCancellation()
    let url = handler.url(version: version, page: page, path: path)
    let guardian = ArtifactWebGuard(origin: handler.origin)
    guardian.home = url
    guardian.printing = true
    let legacy = page.flatMap { $0.file == nil ? $0 : nil }
    configuration.userContentController.addUserScript(ArtifactPrintPlan.printActivity(legacy: legacy != nil))
    let view = ArtifactWeb.webView(configuration, guard: guardian)
    view.frame = CGRect(x: 0, y: 0, width: page?.width ?? 820, height: page?.height ?? 1160)
    handler.desktopWidth = Int(view.bounds.width)
    view.scrollView.contentInsetAdjustmentBehavior = .never
    view.isUserInteractionEnabled = false
    view.accessibilityElementsHidden = true
    window.insertSubview(view, at: 0)
    let (events, sink) = AsyncThrowingStream<Event, any Error>.makeStream()
    let timeout = Task {
      try await Task.sleep(for: .seconds(30))
      sink.finish(throwing: URLError(.timedOut))
    }
    defer {
      timeout.cancel()
      sink.finish()
      guardian.retire(view)
      view.removeFromSuperview()
    }
    guardian.onFailed = { sink.finish(throwing: ArtifactFiles.failure) }
    guardian.onStopped = guardian.onFailed
    guardian.onLoaded = { sink.yield(.loaded) }
    guard view.load(URLRequest(url: url)) != nil else { throw ArtifactFiles.failure }
    var iterator = events.makeAsyncIterator()
    guard case .loaded? = try await iterator.next() else { throw CancellationError() }
    let arguments = ["group": legacy?.group ?? 0, "index": legacy?.index ?? 0]
    var crop: CGRect?
    while true {
      try Task.checkCancellation()
      guard !guardian.requests.invalidated else { throw ArtifactFiles.failure }
      let responses = handler.exportResponses
      view.callAsyncJavaScript(ArtifactPrintPlan.readyScript, arguments: arguments, in: nil, in: .defaultClient) {
        result in
        guard case .success(let value) = result, let rect = value as? [Double] else {
          sink.finish(throwing: ArtifactFiles.failure)
          return
        }
        sink.yield(.ready(rect))
      }
      guard case .ready(let rect)? = try await iterator.next(), !guardian.requests.invalidated, view.url == url
      else { throw ArtifactFiles.failure }
      // The probe tracks legacy requests by board. Only a standalone page owns every scheme task.
      if legacy == nil, guardian.requests.hasPendingLoads || responses != handler.exportResponses { continue }
      if !rect.isEmpty {
        guard legacy != nil, rect.count == 4, rect.allSatisfy({ $0.isFinite }),
          rect[0] >= 0, rect[1] >= 0, rect[2] > 0, rect[3] > 0, rect[2] <= 8000, rect[3] <= 8000
        else { throw ArtifactFiles.failure }
        crop = CGRect(x: rect[0], y: rect[1], width: rect[2], height: rect[3])
      }
      break
    }
    view.layoutIfNeeded()
    let rects: [CGRect]
    if page == nil {
      rects = try ArtifactPrintPlan.slices(size: view.scrollView.contentSize, pageHeight: view.bounds.height)
    } else {
      rects = [crop ?? view.bounds]
    }
    for (index, rect) in rects.enumerated() {
      try Task.checkCancellation()
      if page == nil { progress(.page(index + 1, rects.count)) }
      let config = WKPDFConfiguration()
      config.rect = rect
      view.createPDF(configuration: config) { result in
        switch result {
        case .success(let data): sink.yield(.captured(data))
        case .failure(let error): sink.finish(throwing: error)
        }
      }
      guard case .captured(let data)? = try await iterator.next(), !guardian.requests.invalidated, view.url == url
      else { throw ArtifactFiles.failure }
      try await writer.append(data)
      guard !guardian.requests.invalidated else { throw ArtifactFiles.failure }
    }
  }
}
