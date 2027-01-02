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
    let seven = makePages(count: 7)
    let vp = fittedViewport(seven)
    let px = CanvasStillPlan.stillPixelWidth(pageWidth: 390, fitZoom: vp.fitZoom, scale: 3)
    #expect(px == (390 * vp.fitZoom * 3 * 2).rounded())
    #expect(px > 100 && px < 1200)
    #expect(abs(CanvasStillPlan.stillPointWidth(pageWidth: 390, fitZoom: vp.fitZoom, scale: 3) * 3 - px) < 0.01)

    let capped = CanvasStillPlan.stillPixelWidth(pageWidth: 1280, fitZoom: 0.4, scale: 2)
    #expect(capped == 1200)
    #expect(CanvasStillPlan.stillPointWidth(pageWidth: 1280, fitZoom: 0.4, scale: 2) == 600)
    #expect(CanvasStillPlan.stillPointWidth(pageWidth: 1280, fitZoom: 0.4, scale: 3) == 400)

    #expect(CanvasStillPlan.stillPixelWidth(pageWidth: 0, fitZoom: 1, scale: 3) == 1)
    #expect(CanvasStillPlan.stillPixelWidth(pageWidth: .nan, fitZoom: 1, scale: 3) == 1)

    // Tall page (390x5000) caps proportionally at maxStillHeightPixels (3000 px) to avoid ~74 MB bitmaps.
    let tallPx = CanvasStillPlan.stillPixelWidth(pageWidth: 390, pageHeight: 5000, fitZoom: 1, scale: 3)
    #expect(tallPx == 234)
    #expect(tallPx * (5000.0 / 390.0) <= CanvasStillPlan.maxStillHeightPixels + 1)
    #expect(CanvasStillPlan.stillPointWidth(pageWidth: 390, pageHeight: 5000, fitZoom: 1, scale: 3) == 78)
    // Normal mobile page (390x844) is unaffected by the 3000 px height cap.
    #expect(CanvasStillPlan.stillPixelWidth(pageWidth: 390, pageHeight: 844, fitZoom: 1, scale: 3) == 1200)
  }

  @Test func sevenPagesFillVisibleNearestFirstAndNeverExceedLimit() {
    let layout = makePages(count: 7)
    let vp = fittedViewport(layout)
    var stills: Set<Int> = [0]
    var attempts: [Int: Int] = [:]
    var order: [Int] = []

    while let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: stills, attempts: attempts)
    {
      let live = CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, capturing: next)
      #expect(live.count <= CanvasStillPlan.previewLimit)
      #expect(live == [0, next])
      order.append(next)
      attempts[next, default: 0] += 1
      stills.insert(next)
    }

    #expect(Set(order) == Set(1..<7))
    #expect(order.count == 6)
    // Once pictured, pages do not automatically reopen.
    #expect(
      CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: stills, attempts: attempts) == nil)
  }

  @Test func interruptedCaptureRetriesStopsOncePicturedAndCapsAtMaxAttempts() {
    let layout = makePages(count: 7)
    let vp = fittedViewport(layout)
    var stills: Set<Int> = [0]
    var attempts: [Int: Int] = [:]

    let first = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: stills, attempts: attempts)
    #expect(first != nil)
    let target = first!

    // Interrupted (e.g. Focus / background / window detach) after attempt 1 with no still saved: retries on return.
    attempts[target, default: 0] += 1
    let retry1 = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: stills, attempts: attempts)
    #expect(retry1 == target)

    // Interrupted again on attempt 2: still allowed one more automatic try.
    attempts[target, default: 0] += 1
    let retry2 = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: stills, attempts: attempts)
    #expect(retry2 == target)

    // Reaches maxAutoAttempts (3) without getting a still: skipped so it never loops.
    attempts[target, default: 0] += 1
    #expect(attempts[target] == CanvasStillPlan.maxAutoAttempts)
    let afterCap = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: stills, attempts: attempts)
    #expect(afterCap != target)

    // A page that gets its still on attempt 1 is never automatically opened again.
    if let other = afterCap {
      attempts[other, default: 0] += 1
      stills.insert(other)
      let next = CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: stills, attempts: attempts)
      #expect(next != other)
    }
  }

  @Test func selectedAtLastPageCapturesOthersAndKeepsLastLive() {
    let layout = makePages(count: 7)
    let vp = fittedViewport(layout)
    let last = 6
    let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: last, live: [last])
    #expect(next != nil && next != last)
    let live = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: vp, selected: last, capturing: next)
    #expect(live.first == last)
    #expect(live.count == 2)
  }

  @Test func thirtyPagesSkipBeyondOneAndHalfScreensUntilPanned() {
    let layout = makePages(count: 30, width: 1280, height: 800)
    let fit = fittedViewport(layout)
    let zoomedLeft = CanvasStillPlan.Viewport(
      camera: Camera(x: 0, y: 0, z: 0.3), width: 393, height: 852, fitZoom: fit.fitZoom, scale: 3)
    var captured: Set<Int> = []
    var attempts: [Int: Int] = [:]
    while let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: zoomedLeft, selected: 0, live: [0], stills: captured, attempts: attempts)
    {
      captured.insert(next)
      attempts[next, default: 0] += 1
    }
    #expect(!captured.contains(29))
    #expect(captured.contains(1))

    let p29 = layout.pages[29]
    let panToLast = CanvasStillPlan.Viewport(
      camera: Camera(x: -p29.x * 0.3 + 10, y: -p29.y * 0.3 + 100, z: 0.3),
      width: 393, height: 852, fitZoom: fit.fitZoom, scale: 3)
    let nextNear29 = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: panToLast, selected: 0, live: [0], stills: captured, attempts: attempts)
    #expect(nextNear29 == 29)
  }

  @Test func focusedPausedStoppedFailedAndBlankAreRespected() {
    let layout = makePages(count: 7, blank: [5])
    let vp = fittedViewport(layout)

    #expect(CanvasStillPlan.nextCapture(pages: layout.pages, viewport: vp, selected: 0, focused: 2) == nil)
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, focused: 2, capturing: 3) == [2])
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, focused: 2, stopped: [2]) == [])

    #expect(CanvasStillPlan.nextCapture(pages: layout.pages, viewport: vp, selected: 0, paused: true) == nil)

    let stopped: Set<Int> = [2]
    let failed: Set<Int> = [3]
    var attempts: [Int: Int] = [:]
    var picked: [Int] = []
    while let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: Set(picked),
      attempts: attempts, stopped: stopped, failed: failed)
    {
      picked.append(next)
      attempts[next, default: 0] += 1
    }
    #expect(Set(picked) == Set([1, 4, 6]))

    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, stopped: [0], capturing: 1) == [1])
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: vp, selected: 0, failed: [0], capturing: 1) == [1])
  }

  @Test func zoomedInWakesNearbyPagesWithinLimitOfThreeAndRespectsShrunkStills() {
    let layout = makePages(count: 7, width: 1280, height: 800)
    let fit = fittedViewport(layout)
    let p3 = layout.pages[3]
    let zoomed = CanvasStillPlan.Viewport(
      camera: Camera(x: 196 - (p3.x + 640), y: 426 - (p3.y + 400), z: 1.0),
      width: 393, height: 852, fitZoom: fit.fitZoom, scale: 3)

    let idle = CanvasStillPlan.livePages(pages: layout.pages, viewport: zoomed, selected: 0)
    #expect(idle.count == 3)
    #expect(idle.first == 0)
    #expect(idle.contains(3))

    let withCap = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: zoomed, selected: 0, capturing: 6)
    #expect(withCap.count == 3)
    #expect(withCap.contains(0) && withCap.contains(3) && withCap.contains(6))

    let withStopped = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: zoomed, selected: 0, stopped: [3], failed: [2])
    #expect(!withStopped.contains(3) && !withStopped.contains(2))
    #expect(withStopped.count <= 3)

    // At zoom 0.15 (576 px on 3x), full-res 1200 px stills stay static while 320 px shrunk stills wake up.
    let mildZoom = 0.15
    let mild = CanvasStillPlan.Viewport(
      camera: Camera(x: 196 - (p3.x + 640) * mildZoom, y: 426 - (p3.y + 400) * mildZoom, z: mildZoom),
      width: 393, height: 852, fitZoom: fit.fitZoom, scale: 3)
    #expect(
      !CanvasStillPlan.isZoomedPastStill(
        pageWidth: 1280, zoom: mildZoom, fitZoom: fit.fitZoom, scale: 3, stillPixels: 1200))
    #expect(
      CanvasStillPlan.isZoomedPastStill(
        pageWidth: 1280, zoom: mildZoom, fitZoom: fit.fitZoom, scale: 3, stillPixels: 320))
    let mildFull = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: mild, selected: 0, stillWidths: [3: 1200])
    let mildShrunk = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: mild, selected: 0, stillWidths: [3: 320])
    #expect(!mildFull.contains(3))
    #expect(mildShrunk.contains(3))
  }

  @Test func trimShrinksBeforeDroppingShrinksOffscreenOnMemoryWarningAndAllowsRecapture() {
    let layout = makePages(count: 10, width: 1280, height: 800)
    let fit = fittedViewport(layout, width: 768, height: 1024, scale: 2)
    let vp = CanvasStillPlan.Viewport(
      camera: Camera(x: 10, y: 80, z: 0.45), width: 768, height: 1024, fitZoom: fit.fitZoom, scale: 2)
    // Rows wrap at 6 pages (0..5 on row 0, 6..9 on row 1), so page 5 is farthest from the viewport on page 0.
    let fullStills = Dictionary(
      uniqueKeysWithValues: (0..<10).map { ($0, CanvasStillPlan.StillInfo(bytes: 4_000_000, pixelWidth: 1200)) })

    let shrinkOnly = CanvasStillPlan.trimActions(
      stills: fullStills, pages: layout.pages, viewport: vp, selected: 0, maxBytes: 32_000_000)
    #expect(!shrinkOnly.isEmpty)
    #expect(shrinkOnly.allSatisfy { if case .shrink(_, 600) = $0 { true } else { false } })
    #expect(shrinkOnly.first == .shrink(5, targetPixelWidth: 600))

    // Memory warning shrinks off-screen stills to <= 320 px and leaves visible page 0 untouched.
    let warnActions = CanvasStillPlan.trimActions(
      stills: fullStills, pages: layout.pages, viewport: vp, selected: 0,
      maxBytes: 32_000_000, memoryWarning: true)
    #expect(warnActions.contains(.shrink(5, targetPixelWidth: CanvasStillPlan.memoryWarningMaxPixels)))
    #expect(!warnActions.contains { if case .shrink(0, _) = $0 { true } else { false } })
    #expect(!warnActions.contains { if case .drop = $0 { true } else { false } })

    // Only when total bytes STILL exceed budget after shrinking all stills does trimActions drop farthest pages.
    let tight = CanvasStillPlan.trimActions(
      stills: fullStills, pages: layout.pages, viewport: vp, selected: 0, maxBytes: 5_000_000)
    let firstDrop = tight.firstIndex { if case .drop = $0 { true } else { false } }
    let lastShrink = tight.lastIndex { if case .shrink = $0 { true } else { false } }
    #expect(firstDrop != nil && lastShrink != nil && lastShrink! < firstDrop!)
    let dropped: Set<Int> = Set(
      tight.compactMap { if case .drop(let i) = $0 { i } else { nil } })
    #expect(dropped.contains(5))
    #expect(!dropped.contains(0))

    // A dropped page can be recaptured when brought back into view (attempts still below maxAutoAttempts).
    let remaining = Set(0..<10).subtracting(dropped)
    let p5 = layout.pages[5]
    let panTo5 = CanvasStillPlan.Viewport(
      camera: Camera(x: -p5.x * 0.45 + 10, y: -p5.y * 0.45 + 80, z: 0.45),
      width: 768, height: 1024, fitZoom: fit.fitZoom, scale: 2)
    let recapture = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: panTo5, selected: 0, live: [0], stills: remaining, attempts: [5: 1])
    #expect(recapture == 5)
  }

  @Test func memoryWarningCooldownPausesThenResumesOneByOne() {
    let layout = makePages(count: 7)
    let vp = fittedViewport(layout)
    let warnedAt: TimeInterval = 100

    #expect(CanvasStillPlan.isMemoryPaused(warningAt: warnedAt, now: 100))
    #expect(CanvasStillPlan.isMemoryPaused(warningAt: warnedAt, now: 109.9))
    #expect(
      CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: [0],
        paused: CanvasStillPlan.isMemoryPaused(warningAt: warnedAt, now: 105)) == nil)

    // Resumes automatically after 10 seconds, capturing one page at a time.
    #expect(!CanvasStillPlan.isMemoryPaused(warningAt: warnedAt, now: 110))
    let resumedByTimer = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: [0],
      paused: CanvasStillPlan.isMemoryPaused(warningAt: warnedAt, now: 110))
    #expect(resumedByTimer != nil)
    let liveAfterTimer = CanvasStillPlan.livePages(
      pages: layout.pages, viewport: vp, selected: 0, capturing: resumedByTimer)
    #expect(liveAfterTimer == [0, resumedByTimer!])

    // Also resumes immediately when cleared after a gesture ends (warningAt == nil).
    #expect(!CanvasStillPlan.isMemoryPaused(warningAt: nil, now: 101))
    let resumedByGesture = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: [0],
      paused: CanvasStillPlan.isMemoryPaused(warningAt: nil, now: 101))
    #expect(resumedByGesture == resumedByTimer)
  }

  @Test func legacySingleHtmlKeepsOneLiveViewAndStillWalksPages() {
    let layout = makePages(count: 7, legacy: true)
    let vp = fittedViewport(layout)
    #expect(CanvasStillPlan.isLegacy(layout.pages))

    let zoomed = CanvasStillPlan.Viewport(
      camera: Camera(x: 0, y: 0, z: 1.0), width: 393, height: 852, fitZoom: vp.fitZoom, scale: 3)
    #expect(
      CanvasStillPlan.livePages(
        pages: layout.pages, viewport: zoomed, selected: 0, capturing: 2) == [0])

    let next = CanvasStillPlan.nextCapture(
      pages: layout.pages, viewport: vp, selected: 0, live: [0], stills: [0],
      attempts: Dictionary(uniqueKeysWithValues: (0..<7).map { ($0, 5) }))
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

    @Test func sevenFilePagesCaptureAllStillsKeepThemAcrossInterruptFocusAndDetachWithinLimit() async throws {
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
      var attempts: [Int: Int] = [:]
      var selected = 0
      var peakLive = 0
      var interruptedFourth: Int?

      func mount(_ index: Int, automatic: Bool) -> (view: WKWebView, waiter: LoadWaiter) {
        let waiter = LoadWaiter()
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 240), configuration: config)
        view.navigationDelegate = waiter
        live[index] = (view, waiter)
        peakLive = max(peakLive, live.count)
        if automatic { attempts[index, default: 0] += 1 }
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
      let sel = mount(selected, automatic: false)
      try await sel.waiter.wait()
      stills[selected] = try await snap(sel.view)

      // 2. Capture remaining pages one by one, interrupting the 4th page mid-capture to verify recovery.
      while let next = CanvasStillPlan.nextCapture(
        pages: layout.pages, viewport: vp, selected: selected, live: Set(live.keys),
        stills: Set(stills.keys), attempts: attempts)
      {
        let wanted = CanvasStillPlan.livePages(
          pages: layout.pages, viewport: vp, selected: selected, capturing: next)
        #expect(wanted.count <= CanvasStillPlan.previewLimit)
        for k in Array(live.keys) where !wanted.contains(k) { retire(k) }
        let cap = mount(next, automatic: true)
        #expect(live.count <= CanvasStillPlan.previewLimit)
        try await cap.waiter.wait()
        if stills.count == 3, interruptedFourth == nil {
          // Simulate forced release (e.g. entering Focus or background) mid-capture before snapshotting.
          interruptedFourth = next
          retire(next)
          #expect(stills[next] == nil)
          #expect(attempts[next] == 1)
          continue
        }
        stills[next] = try await snap(cap.view)
        retire(next)
      }

      let interrupted = try #require(interruptedFourth)
      #expect(attempts[interrupted] == 2)
      #expect(stills.count == 7)
      #expect(peakLive <= CanvasStillPlan.previewLimit)
      for i in 0..<7 {
        let expectedRuns = i == interrupted ? 2 : 1
        #expect(runs.counts[i] == expectedRuns, "Page \(i) run count mismatch")
        let rgb = try centerRGB(try #require(stills[i]))
        #expect(abs(Int(rgb.r) - Int(Self.palette[i].r)) < 30)
        #expect(abs(Int(rgb.g) - Int(Self.palette[i].g)) < 30)
        #expect(abs(Int(rgb.b) - Int(Self.palette[i].b)) < 30)
      }

      // 3. Focus page 3 (index 2), releasing others, then exit focus: all 7 stills remain and others do not re-run.
      selected = 2
      for k in Array(live.keys) where k != selected { retire(k) }
      let focused = live[selected] ?? mount(selected, automatic: false)
      try await focused.waiter.wait()
      #expect(
        CanvasStillPlan.nextCapture(
          pages: layout.pages, viewport: vp, selected: selected, focused: selected,
          live: Set(live.keys), stills: Set(stills.keys), attempts: attempts) == nil)
      #expect(
        CanvasStillPlan.nextCapture(
          pages: layout.pages, viewport: vp, selected: selected, live: Set(live.keys),
          stills: Set(stills.keys), attempts: attempts) == nil)
      #expect(stills.count == 7)

      // 4. Detach from window (release all live views) and re-attach: all 7 stills remain, only selected remounts.
      let runsBeforeDetach = runs.counts
      for k in Array(live.keys) { retire(k) }
      #expect(live.isEmpty)
      #expect(stills.count == 7)
      let wantedAfterReturn = CanvasStillPlan.livePages(pages: layout.pages, viewport: vp, selected: selected)
      #expect(wantedAfterReturn == [selected])
      let returned = mount(selected, automatic: false)
      try await returned.waiter.wait()
      #expect(stills.count == 7)
      #expect(peakLive <= CanvasStillPlan.previewLimit)
      for i in 0..<7 where i != selected {
        #expect(runs.counts[i] == runsBeforeDetach[i], "Pictured page \(i) must not re-run after focus or detach")
      }
      for k in Array(live.keys) { retire(k) }
    }

    @Test func legacySingleHtmlDocumentCapturesAllSevenPagesWithOneScriptRun() async throws {
      let sections = (0..<7).map { i in
        let c = Self.palette[i]
        return "<section data-page data-page-size=\"320x240\" "
          + "style=\"width:320px;height:240px;background:rgb(\(c.r),\(c.g),\(c.b))\"></section>"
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

      let swapStyle =
        "let s = window.__stillStyle || document.createElement('style');"
        + "if (!s.isConnected) { (document.head || document.documentElement).appendChild(s); window.__stillStyle = s; }"
        + "s.textContent = css; window.scrollTo(0, 0); await document.fonts.ready;"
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
