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
    case loaded, ready, captured(Data)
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
      view.stopLoading()
      view.navigationDelegate = nil
      view.uiDelegate = nil
      view.removeFromSuperview()
      withExtendedLifetime(guardian) {}
    }
    guardian.onFailed = { sink.finish(throwing: ArtifactFiles.failure) }
    guardian.onStopped = guardian.onFailed
    guardian.onLoaded = { sink.yield(.loaded) }
    guard view.load(URLRequest(url: url)) != nil else { throw ArtifactFiles.failure }
    var iterator = events.makeAsyncIterator()
    guard case .loaded? = try await iterator.next() else { throw CancellationError() }
    view.callAsyncJavaScript(Self.readyScript, in: nil, in: .defaultClient) { result in
      guard case .success(let ready) = result, ready as? Bool == true else {
        sink.finish(throwing: ArtifactFiles.failure)
        return
      }
      sink.yield(.ready)
    }
    guard case .ready? = try await iterator.next(), view.url == url else { throw ArtifactFiles.failure }
    view.layoutIfNeeded()
    let rects: [CGRect]
    if page == nil {
      rects = try ArtifactPrintPlan.slices(size: view.scrollView.contentSize, pageHeight: view.bounds.height)
    } else {
      rects = [view.bounds]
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
      guard case .captured(let data)? = try await iterator.next(), view.url == url else { throw ArtifactFiles.failure }
      try await writer.append(data)
    }
  }

  /// Observe the rendered document in an isolated world. Force lazy images below the fold to decode,
  /// and let asynchronous charts finish drawing even when they never change the surrounding DOM.
  private static let readyScript = """
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    let changed = true, previous = '', stable = 0
    const observer = new MutationObserver(() => { changed = true })
    observer.observe(document.documentElement, { subtree:true, childList:true, attributes:true, characterData:true })
    const probe = document.createElement('canvas')
    probe.width = probe.height = 32
    const ctx = probe.getContext('2d', { willReadFrequently:true })
    const decoded = new WeakMap()
    try {
      while (document.readyState === 'complete') {
        changed = false
        for (const image of document.images) {
          if (!image.currentSrc && !image.hasAttribute('src') && !image.hasAttribute('srcset')) {
            if (image.hasAttribute('data-src') || image.offsetWidth) changed = true
            continue
          }
          if (image.loading === 'lazy') image.loading = 'eager'
          if (decoded.get(image) !== image.currentSrc || !image.complete) {
            await image.decode()
            decoded.set(image, image.currentSrc)
          }
        }
        await document.fonts.ready
        await frame()
        if ([...document.fonts].some(font => font.status === 'error')) return false
        const busy = document.querySelector('[aria-busy="true"]') || document.getAnimations().some(a =>
          a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))
        let signature = document.documentElement.scrollHeight + ':' + document.documentElement.scrollWidth
        let pending = false
        for (const canvas of document.querySelectorAll('canvas')) {
          if (!canvas.offsetWidth || !canvas.offsetHeight || !canvas.width || !canvas.height) continue
          ctx.clearRect(0,0,32,32)
          ctx.drawImage(canvas,0,0,32,32)
          if (!ctx.getImageData(0,0,32,32).data.some(v => v)) pending = true
          signature += probe.toDataURL()
        }
        if (changed || busy || pending || signature !== previous) stable = 0
        else if (++stable >= 3) return true
        previous = signature
      }
      return false
    } finally { observer.disconnect() }
    """
}
