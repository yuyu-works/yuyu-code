// node --test apps/ios/tools/canvas-legacy-focus.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

function readCanvasUIView() {
  const full = readFileSync(new URL('../YuyuCode/Artifacts/CanvasView.swift', import.meta.url), 'utf8')
  const start = full.indexOf('final class CanvasUIView:')
  assert.ok(start >= 0, 'Missing CanvasUIView')
  return full.slice(start)
}

function extractMethod(source, signaturePrefix) {
  const escaped = signaturePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(new RegExp(`^( {2})${escaped}[\\s\\S]*?^\\1}`, 'm'))
  assert.ok(match, `Missing method starting with: ${signaturePrefix}`)
  return match[0].replace(/^ {2}private func /, '  func ')
}

function runCanvasHarness(driverCode) {
  const source = readCanvasUIView()
  const methods = [
    'private func releasePages(',
    'private func release(',
    'private func pauseCapture(',
    'private func moveLegacyFrame(',
    'private func showOnCanvas(',
    'private func isCurrent(',
    'private func mount(',
    'private func startReadyFlow(',
    'private func readyPage(',
    'func focus(',
    'private func showFocus(',
  ]
    .map((sig) => extractMethod(source, sig))
    .join('\n\n')

  const usesLegacyPage = source.includes('legacyPage')

  const input = `
import Foundation

struct CGSize { var width: Double = 390; var height: Double = 844 }
struct CGPoint { static let zero = CGPoint(); var x: Double = 0; var y: Double = 0 }
struct CGRect {
  static let zero = CGRect()
  var origin = CGPoint()
  var size = CGSize()
  var width: Double { size.width }
  var height: Double { size.height }
}
struct CanvasPage: Equatable {
  let name: String?; let number: Int; let group: Int; let index: Int
  let width: Double; let height: Double; let file: String?; let id: String?; let blank: Bool
}
struct PlacedPage: Equatable { let page: CanvasPage; let x: Double; let y: Double }
struct CanvasLayout: Equatable { var pages: [PlacedPage] = [] }
enum Artifacts {
  static func pageStyle(group: Int, index: Int) -> String { "page-css-g\\(group)-i\\(index)" }
}
enum CanvasStillPlan {
  static let maxAutoAttempts = 3
  struct Viewport {}
  struct StillInfo { var bytes: Int; var pixelWidth: Int; var shrunk: Bool }
  static func isLegacy(_ pages: [PlacedPage]) -> Bool { pages.contains { $0.page.file == nil && !$0.page.blank } }
}
enum FocusZoom { struct Insets {} }
enum UIAccessibility {
  enum Notification { case screenChanged }
  static func post(notification: Notification, argument: Any?) {}
}
final class UIImage {}
final class RequestGate { var invalidated = false }
final class ArtifactWebGuard {
  var home: URL? = URL(string: "kettu-artifact://host/_kettu/v/1/index.html")
  let requests = RequestGate()
  var onStopped: (() -> Void)?
  var onFailed: (() -> Void)?
  var onLoaded: (() -> Void)?
  func retire(_ view: WKWebView) { requests.invalidated = true }
}
final class ScrollView { var contentOffset = CGPoint.zero }
enum WKContentWorld { case defaultClient }
final class WKWebView {
  let scrollView = ScrollView()
  var isUserInteractionEnabled = false
  var visibleInArtifactViewer = true
  var appliedCSS: [String] = []
  var lastCSS: String? { appliedCSS.last }
  var onStyleApplied: ((String) -> Void)?
  var pauseNextStyle = false
  private var pausedStyleDone: (() -> Void)?

  func removeFromSuperview() {}
  func load(_ request: URLRequest) {}
  func callAsyncJavaScript(
    _ body: String, arguments: [String: Any], in frame: Any?, in world: WKContentWorld,
    completionHandler: @escaping (Result<Any, Error>) -> Void
  ) {
    if let css = arguments["css"] as? String {
      appliedCSS.append(css)
      onStyleApplied?(css)
      if pauseNextStyle {
        pauseNextStyle = false
        pausedStyleDone = { completionHandler(.success(())) }
        return
      }
    }
    Task { completionHandler(.success(())) }
  }
  func finishPausedStyle() {
    let cb = pausedStyleDone
    pausedStyleDone = nil
    cb?()
  }
}
struct CanvasFrame {
  let view: WKWebView
  let guardian: ArtifactWebGuard
  let onVisibleStop: () -> Void
  func retire() { guardian.retire(view); view.removeFromSuperview() }
}
final class CanvasWaitOnce {
  private var continuation: CheckedContinuation<Void, Never>?
  init(_ continuation: CheckedContinuation<Void, Never>) { self.continuation = continuation }
  func resume() { continuation?.resume(); continuation = nil }
}
final class CanvasPageView {
  var webReady = false
  var shownWeb: WKWebView?
  func show(_ web: WKWebView, ready: Bool = true) { shownWeb = web; webReady = ready }
  func showName(stopped: Bool = false, failed: Bool = false) { shownWeb = nil; webReady = false }
}
final class FocusedPageView {
  var frame = CGRect()
  let page: CanvasPage
  let webFrame: CanvasFrame?
  init(
    page: CanvasPage, frame: CanvasFrame?, name: String, safe: FocusZoom.Insets, bars: FocusZoom.Insets,
    onZoomChange: @escaping (Double, Bool, Bool) -> Void, onChromeChange: @escaping (Bool) -> Void,
    onStep: @escaping (Int) -> Void
  ) { self.page = page; self.webFrame = frame }
  func removeFromSuperview() {}
}
final class CanvasControls {
  weak var view: CanvasUIView?
  var selected = 0
  var focused: Int?
  var pageStopped = false
  var chromeHidden = false
  var focusZoom = 1.0
  var focusAtFit = true
  var canFillHeight = false
  func step(_ delta: Int) {}
}

final class CanvasUIView {
  static let paintScript = "paint"
  static let legacyStyleScript = "legacy"
  let controls = CanvasControls()
  var layout = CanvasLayout()
  var makeFrame: ((CanvasPage) -> CanvasFrame?)?
  var safeInsets = FocusZoom.Insets()
  var barInsets = FocusZoom.Insets()
  var bounds = CGRect()
  var window: Int? = 1
  var pageViews: [CanvasPageView] = []
  var live: [Int: CanvasFrame] = [:]
  var stills: [Int: (image: UIImage, info: CanvasStillPlan.StillInfo)] = [:]
  var stopped: Set<Int> = []
  var failed: Set<Int> = [], autoRetried: Set<Int> = [], loadedPages: Set<Int> = []
  var autoAttempts: [Int: Int] = [:]
  var snapshotTasks: [Int: Task<Void, Never>] = [:]
  var capturing: Int?
  var generation = 0
  var legacyLoaded = false, inBackground = false
  ${usesLegacyPage ? 'var legacyPage: Int?' : ''}
  var selected = 0
  var focusView: FocusedPageView?
  var softPaused = false
  var capturePaused: Bool { softPaused || controls.focused != nil || focusView != nil || inBackground }
  var isLegacyCanvas: Bool { CanvasStillPlan.isLegacy(layout.pages) }
  var viewport: CanvasStillPlan.Viewport { .init() }
  func needsStill(_ i: Int) -> Bool { stills[i] == nil || stills[i]?.info.shrunk == true }
  func stopGlide() {}
  func draw() {}
  func scheduleSync() {}
  func addSubview(_ view: FocusedPageView) {}
  func name(_ page: CanvasPage) -> String { page.name ?? "Page \\(page.number)" }
  func plannedLive(_ vp: CanvasStillPlan.Viewport, capturing: Int? = nil) -> [Int] { [selected] }
  func nextCapture(_ vp: CanvasStillPlan.Viewport, live: Set<Int>) -> Int? {
    guard !capturePaused, controls.focused == nil else { return nil }
    return layout.pages.indices.first { $0 != selected && !live.contains($0) && stills[$0] == nil }
  }

  var onCaptureStill: ((Int) async -> Bool)?
  func captureStill(_ view: WKWebView, at index: Int, canTake: () -> Bool) async -> Bool {
    if let hook = onCaptureStill { return await hook(index) }
    guard canTake() else { return false }
    stills[index] = (UIImage(), .init(bytes: 100, pixelWidth: 100, shrunk: false))
    return true
  }

${methods}
}

${driverCode}
`

  const result = spawnSync(
    'swift',
    [
      '-swift-version', '6',
      '-default-isolation', 'MainActor',
      '-enable-upcoming-feature', 'NonisolatedNonsendingByDefault',
      '-enable-upcoming-feature', 'InferIsolatedConformances',
      '-',
    ],
    { input, encoding: 'utf8', timeout: 60000 },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout.trim()
}

test('focusing page 1 while legacy sweep is on page 2 restores page 1 CSS and hides stale page on exit', () => {
  const out = runCanvasHarness(`
let canvas = CanvasUIView()
canvas.controls.view = canvas
canvas.layout = CanvasLayout(pages: (0..<4).map { i in
  PlacedPage(
    page: CanvasPage(name: "P\\(i+1)", number: i + 1, group: 0, index: i + 1, width: 390, height: 844, file: nil, id: "p\\(i+1)", blank: false),
    x: Double(i) * 440, y: 0)
})
canvas.pageViews = (0..<4).map { _ in CanvasPageView() }
let sharedView = WKWebView()
let sharedGuard = ArtifactWebGuard()
canvas.makeFrame = { _ in CanvasFrame(view: sharedView, guardian: sharedGuard, onVisibleStop: {}) }

var focusTriggered = false
var sweepReachedPage2 = false
var sawFocusOnPage1 = false
var readyWhenExitingMidStyle: Bool?

canvas.onCaptureStill = { index in
  if index == 0 {
    canvas.stills[0] = (UIImage(), .init(bytes: 100, pixelWidth: 100, shrunk: false))
    return true
  }
  if index == 1 && !focusTriggered {
    sweepReachedPage2 = true
    focusTriggered = true
    // Sweep has already injected page 2 CSS into sharedView; now user taps Focus on page 1!
    canvas.focus(0)
    return false
  }
  return false
}

let frame = canvas.mount(0, automatic: false)!
canvas.showOnCanvas(frame, at: 0, ready: false)
sharedGuard.onLoaded?()

for _ in 0..<80 {
  try? await Task.sleep(for: .milliseconds(20))
  if focusTriggered && canvas.snapshotTasks[0] == nil { break }
}
sawFocusOnPage1 = (sharedView.lastCSS == Artifacts.pageStyle(group: 0, index: 1))
let focusedCSS = sharedView.lastCSS ?? "nil"

// Also verify exiting Focus while legacy CSS is mid-switch does not expose stale web view as ready.
sharedView.pauseNextStyle = true
canvas.focus(2)
try? await Task.sleep(for: .milliseconds(30))
canvas.focus(nil)
readyWhenExitingMidStyle = canvas.pageViews[2].webReady
sharedView.finishPausedStyle()
for _ in 0..<40 {
  try? await Task.sleep(for: .milliseconds(20))
  if canvas.snapshotTasks[2] == nil { break }
}
let afterExitCSS = sharedView.lastCSS ?? "nil"

print("sweep=\\(sweepReachedPage2) focusCSS=\\(focusedCSS) ok=\\(sawFocusOnPage1) midExitReady=\\(String(describing: readyWhenExitingMidStyle)) afterExitCSS=\\(afterExitCSS)")
if !sweepReachedPage2 || !sawFocusOnPage1 || readyWhenExitingMidStyle != false || afterExitCSS != Artifacts.pageStyle(group: 0, index: 3) {
  exit(1)
}
`)
  assert.match(out, /sweep=true focusCSS=page-css-g0-i1 ok=true midExitReady=Optional\(false\) afterExitCSS=page-css-g0-i3/)
})

test('startReadyFlow guards bounds before reading layout.pages when version shrinks', () => {
  const out = runCanvasHarness(`
let canvas = CanvasUIView()
canvas.controls.view = canvas
canvas.layout = CanvasLayout(pages: (0..<6).map { i in
  PlacedPage(
    page: CanvasPage(name: "P\\(i+1)", number: i + 1, group: 0, index: i + 1, width: 390, height: 844, file: "p\\(i+1).html", id: "p\\(i+1)", blank: false),
    x: Double(i) * 440, y: 0)
})
canvas.pageViews = (0..<6).map { _ in CanvasPageView() }
let view = WKWebView()
let guardObj = ArtifactWebGuard()
let frame = CanvasFrame(view: view, guardian: guardObj, onVisibleStop: {})
canvas.live[5] = frame

// Start ready flow for page 5, then shrink layout to 2 pages before the Task executes.
canvas.startReadyFlow(index: 5, frame: frame)
canvas.generation += 1
canvas.releasePages()
canvas.layout = CanvasLayout(pages: Array(canvas.layout.pages.prefix(2)))
canvas.pageViews = Array(canvas.pageViews.prefix(2))

try? await Task.sleep(for: .milliseconds(50))
print("survived=true")
`)
  assert.equal(out, 'survived=true')
})

test('legacy onLoaded finds the mounted slot even if selected changed before syncLive', () => {
  const out = runCanvasHarness(`
let canvas = CanvasUIView()
canvas.controls.view = canvas
canvas.layout = CanvasLayout(pages: (0..<3).map { i in
  PlacedPage(
    page: CanvasPage(name: "P\\(i+1)", number: i + 1, group: 0, index: i + 1, width: 390, height: 844, file: nil, id: "p\\(i+1)", blank: false),
    x: Double(i) * 440, y: 0)
})
canvas.pageViews = (0..<3).map { _ in CanvasPageView() }
let sharedView = WKWebView()
let sharedGuard = ArtifactWebGuard()
canvas.makeFrame = { _ in CanvasFrame(view: sharedView, guardian: sharedGuard, onVisibleStop: {}) }

_ = canvas.mount(0, automatic: false)!
// User taps page 2 before page 1's initial HTML finishes loading, and before async syncLive moves live[0] -> live[1].
canvas.selected = 1
sharedGuard.onLoaded?()
try? await Task.sleep(for: .milliseconds(50))
print("legacyLoaded=\\(canvas.legacyLoaded) loaded0=\\(canvas.loadedPages.contains(0))")
if !canvas.legacyLoaded || !canvas.loadedPages.contains(0) { exit(1) }
`)
  assert.equal(out, 'legacyLoaded=true loaded0=true')
})
