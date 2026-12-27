#if os(macOS)
  import Foundation
  import PDFKit
  import Testing
  import WebKit

  @testable import YuyuKit

  // Serve the page and its resources on one private origin. A hidden board never answers.
  @MainActor private final class PrintFixture: NSObject, WKURLSchemeHandler {
    let html: String
    let requests = ArtifactPageRequests()

    init(_ html: String) { self.html = html }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
      guard let load = requests.start(task), let url = load.url else { return }
      let type: String
      let body: String
      let delay: Duration
      switch url.lastPathComponent {
      case "index.html":
        (type, body, delay) = ("text/html", html, .zero)
      case "late.svg":
        type = "image/svg+xml"
        body = """
          <svg xmlns="http://www.w3.org/2000/svg" width="60" height="40">
          <rect fill="blue" width="30" height="30"/></svg>
          """
        delay = .milliseconds(2400)
      case "body.txt":
        (type, body, delay) = ("text/plain", "LATE", .milliseconds(3200))
      case "hidden.txt":
        return
      default:
        (type, body, delay) = ("text/plain", "", .zero)
      }
      guard
        let response = HTTPURLResponse(
          url: url, statusCode: body.isEmpty ? 404 : 200, httpVersion: "HTTP/1.1",
          headerFields: ["Content-Type": type, "X-Content-Type-Options": "nosniff"])
      else { return }
      load.work = Task {
        guard load.open(response) else { return }
        if url.query != "fast" {
          do { try await Task.sleep(for: delay) } catch { return }
        }
        load.write(Data(body.utf8), last: true)
      }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
      requests.stop(task)
    }
  }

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

    func run(_ html: String, serve: Bool, expectedText: String?) async throws -> [Double] {
      let source = index == 0 ? html : Artifacts.withStyle(html, css: Artifacts.pageStyle(group: group, index: index))
      let fixture = PrintFixture(source)
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      if serve { config.setURLSchemeHandler(fixture, forURLScheme: "test-print") }
      config.userContentController.addUserScript(ArtifactPrintPlan.printActivity(legacy: index > 0))
      let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
      view.navigationDelegate = self
      let deadline = Task {
        try await Task.sleep(for: .seconds(12))
        events.continuation.finish(throwing: URLError(.timedOut))
      }
      defer {
        deadline.cancel()
        fixture.requests.invalidate()
        view.stopLoading()
        view.navigationDelegate = nil
      }
      if serve {
        view.load(URLRequest(url: URL(string: "test-print://sample/index.html")!))
      } else {
        view.loadHTMLString(source, baseURL: nil)
      }
      var iterator = events.stream.makeAsyncIterator()
      guard let rect = try await iterator.next() else { throw CancellationError() }
      if requireLateImage || expectedText != nil {
        let data = try await view.pdf()
        let pdf = try #require(PDFDocument(data: data))
        #expect(pdf.string?.contains(expectedText ?? "LATE") == true)
        if requireLateImage { try checkLateImage(data) }
      }
      return rect
    }

    // A decoded image in the DOM may still be absent from the captured PDF.
    private func checkLateImage(_ data: Data) throws {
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
      _ html: String, group: Int = 0, index: Int = 0, noFrames: Bool = true, late: Bool = false, serve: Bool = false,
      expectedText: String? = nil
    ) async throws -> [Double] {
      try await PrintProbe(group: group, index: index, noFrames: noFrames, requireLateImage: late).run(
        html, serve: serve, expectedText: expectedText)
    }

    @Test(arguments: [0, 1])
    func waitsForReplacementOfInitialBodyText(_ index: Int) async throws {
      let content = """
        <h1>Report</h1><p id="result">Preparing the figures…</p>
        <script>
          setTimeout(() => document.getElementById('result').textContent = 'FINAL', 5001)
        </script>
        """
      let html =
        index == 0
        ? "<body>\(content)</body>"
        : "<body><section data-page data-page-size='640x480'>\(content)</section><section data-page>B</section></body>"
      #expect(try await probe(html, index: index, expectedText: "FINAL") == [])
    }

    @Test(arguments: [30000, 60000])
    func staticBodyDoesNotWaitForCleanup(_ delay: Int) async throws {
      let html = """
        <body><h1>Report</h1><p>Complete figures</p>
        <script>setTimeout(() => console.clear(), \(delay))</script></body>
        """
      let started = ContinuousClock.now
      #expect(try await probe(html, expectedText: "Complete figures") == [])
      #expect(ContinuousClock.now - started < .seconds(8))
    }

    @Test(arguments: ["Loading 50%", "Rendering 2 / 5"])
    func singleProgressUpdateDoesNotFinishTheReport(_ progress: String) async throws {
      let html = """
        <body><h1>Report</h1><p id="result"></p>
        <script>
          const result = document.getElementById('result')
          setTimeout(() => result.textContent = '\(progress)', 500)
          setTimeout(() => result.textContent = 'FINAL', 8000)
        </script></body>
        """
      #expect(try await probe(html, expectedText: "FINAL") == [])
    }

    @Test(arguments: ["Complete 100%", "50% of respondents agreed"])
    func finishedReportDoesNotWaitForFallback(_ text: String) async throws {
      let html = """
        <body><h1>Report</h1><p id="result"></p>
        <script>
          const result = document.getElementById('result')
          setTimeout(() => result.textContent = '\(text)', 500)
          setTimeout(() => {}, 10000)
        </script></body>
        """
      let started = ContinuousClock.now
      #expect(try await probe(html, expectedText: text) == [])
      #expect(ContinuousClock.now - started < .seconds(8))
    }

    @Test(arguments: ["", "0%"], [true, false])
    func progressUpdatesDoNotReplaceTheFinalBody(_ initial: String, _ pauses: Bool) async throws {
      let html = """
        <body><h1>Report</h1><p id="result">\(initial)</p>
        <script>
          const result = document.getElementById('result')
          const increment = \(pauses ? 25 : 5)
          let step = 0
          const timer = setInterval(() => {
            result.textContent = 'Loading ' + (++step * increment) + '%'
            if (\(pauses) && step === 2) clearInterval(timer)
          }, 500)
          setTimeout(() => {
            clearInterval(timer)
            result.textContent = 'FINAL'
          }, 8000)
        </script></body>
        """
      #expect(try await probe(html, expectedText: "FINAL") == [])
    }

    @Test func ignoresHiddenBoardFetchAfterReadingBody() async throws {
      let html = """
        <body><section data-page data-page-size="640x480" aria-busy="true">Selected<script>
          const board = document.currentScript.parentElement
          fetch('body.txt?fast').then(r => r.text()).then(() => fetch('body.txt'))
            .then(r => r.text()).then(text => board.append(text))
        </script></section>
        <section data-page><script>
          fetch('body.txt?fast').then(r => r.text()).then(() => {
            fetch('hidden.txt')
            document.querySelector('[aria-busy]').removeAttribute('aria-busy')
          })
        </script></section></body>
        """
      #expect(try await probe(html, index: 1, serve: true, expectedText: "LATE") == [])
    }

    @Test func ignoresHiddenBoardFetchAfterAwait() async throws {
      let html = """
        <body><section data-page data-page-size="640x480" aria-busy="true">Selected</section>
        <section data-page><script>
          setTimeout(async () => {
            await fetch('body.txt?fast')
            document.querySelector('[aria-busy]').removeAttribute('aria-busy')
            await fetch('hidden.txt')
          }, 50)
        </script></section></body>
        """
      let started = ContinuousClock.now
      #expect(try await probe(html, index: 1, serve: true, expectedText: "Selected") == [])
      #expect(ContinuousClock.now - started < .seconds(8))
    }

    @Test(arguments: [true, false])
    func waitsForSelectedBoardImageAndBodyOnly(_ imageLast: Bool) async throws {
      let html = """
        <body><div data-page-group>
        <section data-page data-page-size="640x480">Selected<script>
          const board = document.currentScript.parentElement
          setTimeout(async () => {
            await fetch('body.txt?fast')
            const image = new Image()
            image.onload = () => board.append(image)
            image.src = 'late.svg\(imageLast ? "" : "?fast")'
            fetch('body.txt\(imageLast ? "?fast" : "")').then(r => r.text()).then(text => board.append(text))
          }, 50)
        </script></section>
        <section data-page><script>
          setTimeout(async () => {
            await fetch('body.txt?fast')
            await fetch('hidden.txt')
          }, 50)
        </script>
        <script src="hidden.js"></script></section>
        </div></body>
        """
      #expect(try await probe(html, group: 1, index: 1, late: true, serve: true) == [])
    }

    @Test func missingScriptRejectsPlaceholderAndAllowsRetry() async throws {
      await #expect(throws: HostRequestError.self) {
        _ = try await probe("<body><h1>Loading</h1><script src='missing.js'></script></body>", serve: true)
      }
      #expect(try await probe("<body><h1>Report</h1><p>Ready</p></body>", serve: true) == [])
    }

    @Test(arguments: [10000, 60000])
    func renderedBodyDoesNotWaitForFallbackOrCleanup(_ delay: Int) async throws {
      let html = """
        <body><h1>Report</h1><script>
        setTimeout(() => document.body.append('Ready'), 50)
        setTimeout(() => {}, \(delay))
        </script></body>
        """
      let started = ContinuousClock.now
      #expect(try await probe(html) == [])
      #expect(ContinuousClock.now - started < .seconds(8))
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
