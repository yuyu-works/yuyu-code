#if os(macOS)
  import Foundation
  import PDFKit
  import Testing
  import WebKit

  @testable import YuyuKit

  // Exercise the actual isolated-world probe in an unattached web view. A missing frame callback
  // must neither hang this test nor count as proof that an image was painted.
  @MainActor private final class PrintProbe: NSObject, WKNavigationDelegate {
    let events = AsyncThrowingStream<[Double], any Error>.makeStream()
    let group: Int
    let index: Int
    let noFrames: Bool
    let requireLateImage: Bool

    init(group: Int, index: Int, noFrames: Bool, requireLateImage: Bool) {
      self.group = group
      self.index = index
      self.noFrames = noFrames
      self.requireLateImage = requireLateImage
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      let script = """
        if (noFrames) window.requestAnimationFrame = () => 0
        \(ArtifactPrintPlan.readyScript)
        """
      let arguments: [String: Any] = ["group": group, "index": index, "noFrames": noFrames]
      webView.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .defaultClient) { [events] result in
        switch result {
        case .success(let value):
          guard let rect = value as? [Double] else {
            events.continuation.finish(throwing: ArtifactPDFDocument.invalid)
            return
          }
          events.continuation.yield(rect)
          events.continuation.finish()
        case .failure(let error):
          events.continuation.finish(throwing: error)
        }
      }
    }

    func run(_ html: String) async throws -> [Double] {
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      config.userContentController.addUserScript(ArtifactPrintPlan.printTimers)
      let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
      view.navigationDelegate = self
      let deadline = Task {
        try await Task.sleep(for: .seconds(12))
        events.continuation.finish(throwing: URLError(.timedOut))
      }
      defer {
        deadline.cancel()
        view.stopLoading()
        view.navigationDelegate = nil
      }
      let source = index == 0 ? html : Artifacts.withStyle(html, css: Artifacts.pageStyle(group: group, index: index))
      view.loadHTMLString(source, baseURL: nil)
      var iterator = events.stream.makeAsyncIterator()
      guard let rect = try await iterator.next() else { throw CancellationError() }
      if requireLateImage { try checkLateContent(await view.pdf()) }
      return rect
    }

    // A decoded image in the DOM may still be absent from the captured PDF.
    private func checkLateContent(_ data: Data) throws {
      let pdf = try #require(PDFDocument(data: data))
      #expect(pdf.string?.contains("LATE") == true)
      let page = try #require(ArtifactPDFDocument.open(data).page(at: 1))
      let context = try #require(
        CGContext(
          data: nil, width: 320, height: 200, bitsPerComponent: 8, bytesPerRow: 1280,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.scaleBy(x: 0.25, y: 0.25)
      context.drawPDFPage(page)
      let pixels = UnsafeRawBufferPointer(start: try #require(context.data), count: 1280 * 200)
      let blue = stride(from: 0, to: pixels.count, by: 4).contains {
        pixels[$0 + 2] > 200 && pixels[$0] < 50
      }
      #expect(blue)
      withExtendedLifetime(context) {}
    }
  }

  @Suite @MainActor struct ArtifactPrintReadinessTests {
    private func probe(
      _ html: String, group: Int = 0, index: Int = 0, noFrames: Bool = true, late: Bool = false
    ) async throws -> [Double] {
      try await PrintProbe(group: group, index: index, noFrames: noFrames, requireLateImage: late).run(html)
    }

    @Test(arguments: ["", "<h1>Loading</h1>"])
    func waitsForLateImageWithOrWithoutInitialTitle(_ title: String) async throws {
      let result = try await probe(
        """
        <body>\(title)<script>
        setTimeout(text => {
          const image = new Image()
          image.onload = () => document.body.append(image, text)
          image.src = 'data:image/svg+xml,' + encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40">' +
            '<rect fill="blue" width="30" height="30"/></svg>')
        }, \(title.isEmpty ? 1300 : 3500), 'LATE')
        </script></body>
        """, noFrames: title.isEmpty, late: true)
      #expect(result == [])
    }

    @Test func cancelledTimersDoNotBlockExport() async throws {
      let html = """
        <body>Ready<script>
        clearTimeout(setTimeout(() => {}, 60000))
        clearInterval(setTimeout(() => {}, 60000))
        </script></body>
        """
      #expect(try await probe(html) == [])
    }

    @Test func measuresOnlyTheSelectedBoardIncludingItsFooter() async throws {
      let html = """
        <body><div data-page-group>
          <section data-page style="width:390px;height:844px">A<div style="margin-top:790px">Footer</div></section>
          <section data-page aria-busy="true"><img><img src="data:image/png,broken"><canvas></canvas>
          <script>
          const hidden = document.querySelector('canvas')
          hidden.animate([{opacity:0},{opacity:1}], 60000)
          setTimeout(() => hidden.remove(), 60000)
          setInterval(() => hidden.title = Date.now(), 30)
          const font = new FontFace('Hidden', 'url(data:font/woff2,broken)')
          document.fonts.add(font)
          font.load().catch(() => {})
          </script></section>
        </div></body>
        """
      #expect(try await probe(html, group: 1, index: 1) == [0, 0, 390, 844])
      let fixed = "<body><div data-page data-page-size='640x480' style='height:844px'>A</div></body>"
      #expect(try await probe(fixed, index: 1) == [])
    }

    @Test func rejectsMissingSelectedOrBelowFoldImages() async throws {
      let broken = "<img loading='lazy' src='data:image/png,broken'>"
      await #expect(throws: HostRequestError.self) {
        _ = try await probe("<body><div data-page>A</div><div data-page>B\(broken)</div>", index: 2)
      }
      await #expect(throws: HostRequestError.self) {
        _ = try await probe("<body><div data-page>A<img></div><div data-page>B</div>", index: 1)
      }
      await #expect(throws: HostRequestError.self) {
        _ = try await probe("<body><div style='height:3600px'>Title</div>\(broken)</body>")
      }
      #expect(try await probe("<body>Retry</body>") == [])
    }
  }
#endif
