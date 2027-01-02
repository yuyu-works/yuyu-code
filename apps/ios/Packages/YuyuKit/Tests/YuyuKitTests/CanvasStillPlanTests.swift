import Foundation
import Testing

@testable import YuyuKit

private func makePages(
  count: Int, width: Double = 390, height: Double = 844, legacy: Bool = false, blank: Set<Int> = []
) -> CanvasLayout {
  let pages = (0..<count).map { i in
    CanvasPage(
      name: "Page \(i + 1)", number: i + 1, group: 0, index: i + 1, width: width, height: height,
      file: legacy ? nil : "page-\(i + 1).html", id: "p\(i + 1)", blank: blank.contains(i))
  }
  return Canvas.layout([CanvasRow(title: nil, pages: pages)])
}

private func fittedViewport(_ layout: CanvasLayout, width: Double = 393, height: Double = 852, scale: Double = 3)
  -> CanvasStillPlan.Viewport
{
  let cam = Camera.fit(layout.box, width: width, height: height, top: 88, bottom: 84)
  return CanvasStillPlan.Viewport(camera: cam, width: width, height: height, fitZoom: cam.z, scale: scale)
}

@Suite struct CanvasStillPlanTests {
  @Test func stillWidthCapsAt1200PixelsAndScalesPoints() {
    // 7 mobile pages (390x844) on iPhone 3x: fit-all width * 3 * 2 < 1200.
    let seven = makePages(count: 7)
    let vp = fittedViewport(seven)
    let px = CanvasStillPlan.stillPixelWidth(pageWidth: 390, fitZoom: vp.fitZoom, scale: 3)
    #expect(px == (390 * vp.fitZoom * 3 * 2).rounded())
    #expect(px > 100 && px < 1200)
    #expect(abs(CanvasStillPlan.stillPointWidth(pageWidth: 390, fitZoom: vp.fitZoom, scale: 3) * 3 - px) < 0.01)

    // Large desktop pages on iPad 2x hit the 1200 px cap.
    let capped = CanvasStillPlan.stillPixelWidth(pageWidth: 1280, fitZoom: 0.4, scale: 2)
    #expect(capped == 1200)
    #expect(CanvasStillPlan.stillPointWidth(pageWidth: 1280, fitZoom: 0.4, scale: 2) == 600)
    #expect(CanvasStillPlan.stillPointWidth(pageWidth: 1280, fitZoom: 0.4, scale: 3) == 400)

    // Guard invalid inputs.
    #expect(CanvasStillPlan.stillPixelWidth(pageWidth: 0, fitZoom: 1, scale: 3) == 1)
    #expect(CanvasStillPlan.stillPixelWidth(pageWidth: .nan, fitZoom: 1, scale: 3) == 1)
  }

  @Test func sevenPagesFillVisibleNearestFirstAndNeverExceedLimit() {
    let layout = makePages(count: 7)
    let vp = fittedViewport(layout)
    var stills: Set<Int> = [0]
    var opened: Set<Int> = [0]
    var order: [Int] = []

    while let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: stills, opened: opened)
    {
      let live = CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, capturing: next)
      #expect(live.count <= CanvasStillPlan.previewLimit)
      #expect(live == [0, next])
      order.append(next)
      stills.insert(next)
      opened.insert(next)
    }

    #expect(Set(order) == Set(1..<7))
    #expect(order.count == 6)
    // Already-opened pages never auto-reopen even if their stills are evicted later.
    #expect(
      CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: [], opened: opened) == nil)
  }

  @Test func selectedAtLastPageCapturesOthersAndKeepsLastLive() {
    let layout = makePages(count: 7)
    let vp = fittedViewport(layout)
    let last = 6
    let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: last, live: [last], opened: [last])
    #expect(next != nil && next != last)
    let live = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: vp, selected: last, capturing: next)
    #expect(live.first == last)
    #expect(live.count == 2)
  }

  @Test func thirtyPagesSkipBeyondOneAndHalfScreensUntilPanned() {
    let layout = makePages(count: 30, width: 1280, height: 800)
    let fit = fittedViewport(layout)
    // Zoom in onto page 0 (top-left) so far rows/columns lie beyond 1.5 screens.
    let zoomedLeft = CanvasStillPlan.Viewport(
      camera: Camera(x: 0, y: 0, z: 0.3), width: 393, height: 852, fitZoom: fit.fitZoom, scale: 3)
    var captured: Set<Int> = []
    var opened: Set<Int> = [0]
    while let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: zoomedLeft, selected: 0, live: [0], stills: captured, opened: opened)
    {
      captured.insert(next)
      opened.insert(next)
    }
    // Far bottom-right page 29 is well past 1.5 screens when zoomed at page 0.
    #expect(!captured.contains(29))
    #expect(captured.contains(1))

    // Pan to page 29: it enters range and becomes the next capture target.
    let p29 = layout.pages[29]
    let panToLast = CanvasStillPlan.Viewport(
      camera: Camera(x: -p29.x * 0.3 + 10, y: -p29.y * 0.3 + 100, z: 0.3),
      width: 393, height: 852, fitZoom: fit.fitZoom, scale: 3)
    let nextNear29 = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: panToLast, selected: 0, live: [0], stills: captured, opened: opened)
    #expect(nextNear29 == 29)
  }

  @Test func focusedPausedStoppedFailedAndBlankAreRespected() {
    let layout = makePages(count: 7, blank: [5])
    let vp = fittedViewport(layout)

    // Focused pauses capture and keeps only the focused page live.
    #expect(CanvasStillPlan.nextCapture(pages: layout.pages, viewport: vp, selected: 0, focused: 2) == nil)
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, focused: 2, capturing: 3) == [2])
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, focused: 2, stopped: [2]) == [])

    // Paused (dragging, pinching, background, memory pressure) halts capture.
    #expect(CanvasStillPlan.nextCapture(pages: layout.pages, viewport: vp, selected: 0, paused: true) == nil)

    // Stopped, failed, and blank pages are skipped by capture and live scheduling.
    let stopped: Set<Int> = [2]
    let failed: Set<Int> = [3]
    var opened: Set<Int> = [0]
    var picked: [Int] = []
    while let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: Set(picked),
      opened: opened, stopped: stopped, failed: failed)
    {
      picked.append(next)
      opened.insert(next)
    }
    #expect(Set(picked) == Set([1, 4, 6]))

    // Stopped or failed selected page does not re-open automatically or block other pages.
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, stopped: [0], capturing: 1) == [1])
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, failed: [0], capturing: 1) == [1])
  }

  @Test func zoomedInWakesNearbyPagesWithinLimitOfThree() {
    let layout = makePages(count: 7, width: 1280, height: 800)
    let fit = fittedViewport(layout)
    // Zoom in to 100% centered on page 3.
    let p3 = layout.pages[3]
    let zoomed = CanvasStillPlan.Viewport(
      camera: Camera(x: 196 - (p3.x + 640), y: 426 - (p3.y + 400), z: 1.0),
      width: 393, height: 852, fitZoom: fit.fitZoom, scale: 3)

    // Idle: selected + 2 nearest pages = 3.
    let idle = CanvasStillPlan.livePages(pages: layout.pages, viewport: zoomed, selected: 0)
    #expect(idle.count == 3)
    #expect(idle.first == 0)
    #expect(idle.contains(3))

    // While capturing a 4th page: steady shrinks to 2 so total stays <= 3.
    let withCap = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: zoomed, selected: 0, capturing: 6)
    #expect(withCap.count == 3)
    #expect(withCap.contains(0) && withCap.contains(3) && withCap.contains(6))

    // Stopped/failed nearby pages stay excluded even when zoomed in.
    let withStopped = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: zoomed, selected: 0, stopped: [3], failed: [2])
    #expect(!withStopped.contains(3) && !withStopped.contains(2))
    #expect(withStopped.count <= 3)
  }

  @Test func evictionDropsFarthestByBudgetAndKeepsVisibleOnMemoryWarning() {
    let layout = makePages(count: 30, width: 1280, height: 800)
    let fit = fittedViewport(layout)
    // View centered on page 0 at zoom 0.3: page 0 is visible; far pages (e.g. 29) are off-screen.
    let vp = CanvasStillPlan.Viewport(
      camera: Camera(x: 10, y: 80, z: 0.3), width: 393, height: 852, fitZoom: fit.fitZoom, scale: 3)
    let sizes = Dictionary(uniqueKeysWithValues: (0..<30).map { ($0, 1_000_000) })

    // Byte budget of 5 MB drops the 25 farthest stills and keeps page 0 (selected + visible).
    let byBudget = CanvasStillPlan.stillsToDrop(
      stills: sizes, pages: layout.pages, viewport: vp, selected: 0, maxBytes: 5_000_000)
    #expect(byBudget.count == 25)
    #expect(!byBudget.contains(0))
    #expect(byBudget.first == 29)

    // Memory warning drops every off-screen still and keeps only visible pages.
    let onWarn = Set(
      CanvasStillPlan.stillsToDrop(
        stills: sizes, pages: layout.pages, viewport: vp, selected: 29, memoryWarning: true))
    #expect(!onWarn.contains(0))
    #expect(onWarn.contains(29))
    #expect(onWarn.count > 20)
  }

  @Test func legacySingleHtmlKeepsOneLiveViewAndStillWalksPages() {
    let layout = makePages(count: 7, legacy: true)
    let vp = fittedViewport(layout)
    #expect(CanvasStillPlan.isLegacy(layout.pages))

    // Even when zoomed in with a capturing hint, legacy keeps only 1 live web view.
    let zoomed = CanvasStillPlan.Viewport(
      camera: Camera(x: 0, y: 0, z: 1.0), width: 393, height: 852, fitZoom: vp.fitZoom, scale: 3)
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: zoomed, selected: 0, capturing: 2) == [0])

    // nextCapture walks all non-selected pages even if opened contains them (CSS swap, no reload).
    let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: [0], opened: Set(0..<7))
    #expect(next != nil && next != 0)
  }
}

#if os(macOS)
  import AppKit
  import WebKit

  @MainActor
  private final class CanvasTestScheme: NSObject, WKURLSchemeHandler {
    let pages: [String: String]
    let requests = ArtifactPageRequests()

    init(_ pages: [String: String]) { self.pages = pages }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
      guard let load = requests.start(task), let url = load.url else { return }
      let html = pages[url.lastPathComponent]
      let response = HTTPURLResponse(
        url: url, statusCode: html == nil ? 404 : 200, httpVersion: "HTTP/1.1",
        headerFields: ["Content-Type": html == nil ? "text/plain" : "text/html; charset=utf-8"])!
      load.respond(response, data: Data((html ?? "").utf8))
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) { requests.stop(task) }
  }

  @MainActor
  private final class RunRecorder: NSObject, WKScriptMessageHandler {
    var counts: [Int: Int] = [:]

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      if let index = (message.body as? NSNumber)?.intValue { counts[index, default: 0] += 1 }
    }
  }

  @MainActor
  private final class LoadWaiter: NSObject, WKNavigationDelegate {
    private var continuation: CheckedContinuation<Void, any Error>?
    private var finished = false

    func wait() async throws {
      if finished { return }
      try await withCheckedThrowingContinuation { cont in
        continuation = cont
        Task { @MainActor [weak self] in
          try? await Task.sleep(for: .seconds(15))
          guard let self, let pending = self.continuation else { return }
          self.continuation = nil
          pending.resume(throwing: URLError(.timedOut))
        }
      }
    }

    private func complete() {
      finished = true
      continuation?.resume()
      continuation = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { complete() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { complete() }
    func webView(
      _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error
    ) { complete() }
  }

  @MainActor
  private func centerRGB(_ image: NSImage) throws -> (r: UInt8, g: UInt8, b: UInt8) {
    let cg = try #require(image.cgImage(forProposedRect: nil, context: nil, hints: nil))
    let ctx = try #require(
      CGContext(
        data: nil, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
    return try withExtendedLifetime(ctx) {
      let data = UnsafeRawBufferPointer(start: try #require(ctx.data), count: cg.width * cg.height * 4)
      let at = ((cg.height / 2) * cg.width + (cg.width / 2)) * 4
      return (data[at], data[at + 1], data[at + 2])
    }
  }

  @Suite @MainActor struct CanvasStillWebViewTests {
    private static let palette: [(r: UInt8, g: UInt8, b: UInt8)] = [
      (230, 60, 60), (60, 180, 75), (60, 110, 230), (235, 190, 40),
      (160, 70, 210), (40, 190, 200), (235, 120, 45),
    ]

    @Test func sevenFilePagesCaptureAllStillsKeepThemAcrossFocusAndDetachWithinLimit() async throws {
      let layout = makePages(count: 7, width: 320, height: 240)
      let vp = fittedViewport(layout, width: 400, height: 600, scale: 2)
      var htmlByFile: [String: String] = [:]
      for i in 0..<7 {
        let c = Self.palette[i]
        htmlByFile["page-\(i + 1).html"] = """
          <!doctype html><html><body style="margin:0;width:320px;height:240px;background:rgb(\(c.r),\(c.g),\(c.b))">
          <script>window.webkit.messageHandlers.run.postMessage(\(i))</script>
          </body></html>
          """
      }
      let scheme = CanvasTestScheme(htmlByFile)
      let runs = RunRecorder()
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      config.setURLSchemeHandler(scheme, forURLScheme: "test-canvas")
      config.userContentController.add(runs, name: "run")
      defer {
        scheme.requests.invalidate()
        config.userContentController.removeScriptMessageHandler(forName: "run")
      }

      var live: [Int: (view: WKWebView, waiter: LoadWaiter)] = [:]
      var stills: [Int: NSImage] = [:]
      var opened: Set<Int> = []
      var selected = 0
      var peakLive = 0

      func mount(_ index: Int) -> (view: WKWebView, waiter: LoadWaiter) {
        let waiter = LoadWaiter()
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 240), configuration: config)
        view.navigationDelegate = waiter
        live[index] = (view, waiter)
        peakLive = max(peakLive, live.count)
        opened.insert(index)
        view.load(URLRequest(url: URL(string: "test-canvas://board/page-\(index + 1).html")!))
        return (view, waiter)
      }

      func retire(_ index: Int) {
        guard let item = live.removeValue(forKey: index) else { return }
        item.view.stopLoading()
        item.view.navigationDelegate = nil
      }

      func snap(_ view: WKWebView) async throws -> NSImage {
        let snapCfg = WKSnapshotConfiguration()
        snapCfg.rect = CGRect(x: 0, y: 0, width: 320, height: 240)
        snapCfg.snapshotWidth = NSNumber(
          value: CanvasStillPlan.stillPointWidth(pageWidth: 320, fitZoom: vp.fitZoom, scale: vp.scale))
        snapCfg.afterScreenUpdates = true
        return try await view.takeSnapshot(configuration: snapCfg)
      }

      // 1. Open canvas: selected page 0 mounts live and captures its still.
      let sel = mount(selected)
      try await sel.waiter.wait()
      stills[selected] = try await snap(sel.view)

      // 2. Capture remaining pages one by one via CanvasStillPlan, never exceeding 3 live views.
      while let next = CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: selected, live: Set(live.keys),
        stills: Set(stills.keys), opened: opened)
      {
        let wanted = CanvasStillPlan.livePages(
          pages: layout.pages, viewport: vp, selected: selected, capturing: next)
        #expect(wanted.count <= CanvasStillPlan.previewLimit)
        for k in Array(live.keys) where !wanted.contains(k) { retire(k) }
        let cap = mount(next)
        #expect(live.count <= CanvasStillPlan.previewLimit)
        try await cap.waiter.wait()
        stills[next] = try await snap(cap.view)
        retire(next)
      }

      #expect(stills.count == 7)
      #expect(peakLive <= CanvasStillPlan.previewLimit)
      for i in 0..<7 {
        #expect(runs.counts[i] == 1, "Page \(i) should run once during initial fill")
        let rgb = try centerRGB(try #require(stills[i]))
        #expect(abs(Int(rgb.r) - Int(Self.palette[i].r)) < 30)
        #expect(abs(Int(rgb.g) - Int(Self.palette[i].g)) < 30)
        #expect(abs(Int(rgb.b) - Int(Self.palette[i].b)) < 30)
      }

      // 3. Focus page 3 (index 2), releasing others, then exit focus: all 7 stills remain and others do not re-run.
      selected = 2
      for k in Array(live.keys) where k != selected { retire(k) }
      let focused = live[selected] ?? mount(selected)
      try await focused.waiter.wait()
      #expect(CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: selected, focused: selected,
        live: Set(live.keys), stills: Set(stills.keys), opened: opened) == nil)
      // Exit focus back to canvas overview.
      #expect(CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: selected, live: Set(live.keys),
        stills: Set(stills.keys), opened: opened) == nil)
      #expect(stills.count == 7)

      // 4. Detach from window (release all live views) and re-attach: all 7 stills remain, only selected remounts.
      for k in Array(live.keys) { retire(k) }
      #expect(live.isEmpty)
      #expect(stills.count == 7)
      let wantedAfterReturn = CanvasStillPlan.livePages(pages: layout.pages, viewport: vp, selected: selected)
      #expect(wantedAfterReturn == [selected])
      let returned = mount(selected)
      try await returned.waiter.wait()
      #expect(stills.count == 7)
      #expect(peakLive <= CanvasStillPlan.previewLimit)
      for i in 0..<7 where i != selected {
        #expect(runs.counts[i] == 1, "Non-selected page \(i) must not re-run after focus or detach")
      }
      for k in Array(live.keys) { retire(k) }
    }

    @Test func legacySingleHtmlDocumentCapturesAllSevenPagesWithOneScriptRun() async throws {
      let sections = (0..<7).map { i in
        let c = Self.palette[i]
        return "<section data-page data-page-size=\"320x240\" style=\"width:320px;height:240px;background:rgb(\(c.r),\(c.g),\(c.b))\"></section>"
      }.joined()
      let html = """
        <!doctype html><html><body style="margin:0">\(sections)
        <script>window.webkit.messageHandlers.run.postMessage(0)</script>
        </body></html>
        """
      let layout = Canvas.layout(Canvas.rows(html: html))
      #expect(layout.pages.count == 7)
      #expect(CanvasStillPlan.isLegacy(layout.pages))
      let vp = fittedViewport(layout, width: 400, height: 600, scale: 2)

      let scheme = CanvasTestScheme(["index.html": html])
      let runs = RunRecorder()
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      config.setURLSchemeHandler(scheme, forURLScheme: "test-canvas")
      config.userContentController.add(runs, name: "run")
      let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 240), configuration: config)
      let waiter = LoadWaiter()
      view.navigationDelegate = waiter
      defer {
        scheme.requests.invalidate()
        view.stopLoading()
        view.navigationDelegate = nil
        config.userContentController.removeScriptMessageHandler(forName: "run")
      }

      view.load(URLRequest(url: URL(string: "test-canvas://board/index.html")!))
      try await waiter.wait()

      let swapStyle = """
        let s=window.__kettuStillStyle;
        if(!s||!s.isConnected){s=document.createElement('style');(document.head||document.documentElement).appendChild(s);window.__kettuStillStyle=s;}
        s.textContent=css;window.scrollTo(0,0);await document.fonts.ready;
        """
      var stills: [Int: NSImage] = [:]

      func capturePage(_ index: Int) async throws {
        let p = layout.pages[index].page
        _ = try await view.callAsyncJavaScript(
          swapStyle, arguments: ["css": Artifacts.pageStyle(group: p.group, index: p.index)],
          in: nil, contentWorld: .defaultClient)
        let snapCfg = WKSnapshotConfiguration()
        snapCfg.rect = CGRect(x: 0, y: 0, width: p.width, height: p.height)
        snapCfg.snapshotWidth = NSNumber(
          value: CanvasStillPlan.stillPointWidth(pageWidth: p.width, fitZoom: vp.fitZoom, scale: vp.scale))
        snapCfg.afterScreenUpdates = true
        stills[index] = try await view.takeSnapshot(configuration: snapCfg)
      }

      try await capturePage(0)
      while let next = CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: Set(stills.keys))
      {
        try await capturePage(next)
      }

      #expect(stills.count == 7)
      #expect(runs.counts[0] == 1, "Legacy single-HTML script must execute only once across all 7 pages")
      for i in 0..<7 {
        let rgb = try centerRGB(try #require(stills[i]))
        #expect(abs(Int(rgb.r) - Int(Self.palette[i].r)) < 30, "Page \(i) red mismatch: \(rgb)")
        #expect(abs(Int(rgb.g) - Int(Self.palette[i].g)) < 30, "Page \(i) green mismatch: \(rgb)")
        #expect(abs(Int(rgb.b) - Int(Self.palette[i].b)) < 30, "Page \(i) blue mismatch: \(rgb)")
      }
    }
  }
#endif
