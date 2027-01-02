import Foundation

/// Pure scheduling and memory-budget rules for canvas page stills.
public enum CanvasStillPlan {
  public static let previewLimit = 3
  public static let maxStillPixels = 1_200.0
  public static let defaultMaxBytes = 32 * 1024 * 1024

  public struct Viewport: Hashable, Sendable {
    public var camera: Camera
    public var width, height, fitZoom, scale: Double
    public init(camera: Camera, width: Double, height: Double, fitZoom: Double = 1, scale: Double = 1) {
      self.camera = camera; self.width = width; self.height = height; self.fitZoom = fitZoom; self.scale = scale
    }
  }

  private struct Reach { let index: Int; let visible, inRange: Bool; let distance: Double }

  public static func stillPixelWidth(pageWidth: Double, fitZoom: Double, scale: Double) -> Double {
    guard pageWidth.isFinite, fitZoom.isFinite, scale.isFinite, pageWidth > 0, fitZoom > 0, scale > 0 else { return 1 }
    return max(1, min(maxStillPixels, (pageWidth * fitZoom * scale * 2).rounded()))
  }

  public static func stillPointWidth(pageWidth: Double, fitZoom: Double, scale: Double) -> Double {
    let s = scale.isFinite && scale > 0 ? scale : 1
    return stillPixelWidth(pageWidth: pageWidth, fitZoom: fitZoom, scale: s) / s
  }

  public static func isZoomedPastStill(pageWidth: Double, zoom: Double, fitZoom: Double, scale: Double) -> Bool {
    guard zoom.isFinite, fitZoom.isFinite, pageWidth.isFinite, scale.isFinite, zoom > fitZoom * 1.05, pageWidth > 0, scale > 0 else { return false }
    return pageWidth * zoom * scale >= stillPixelWidth(pageWidth: pageWidth, fitZoom: fitZoom, scale: scale) * 0.95
  }

  public static func isLegacy(_ pages: [PlacedPage]) -> Bool { pages.contains { $0.page.file == nil && !$0.page.blank } }

  public static func nextCapture(
    pages: [PlacedPage], viewport: Viewport, selected: Int, focused: Int? = nil, live: Set<Int> = [],
    stills: Set<Int> = [], opened: Set<Int> = [], stopped: Set<Int> = [], failed: Set<Int> = [], paused: Bool = false
  ) -> Int? {
    guard !paused, focused == nil, !pages.isEmpty else { return nil }
    let legacy = isLegacy(pages)
    return reach(pages, viewport).filter { r in
      r.inRange && r.index != selected && !pages[r.index].page.blank && !live.contains(r.index)
        && !stills.contains(r.index) && !stopped.contains(r.index) && !failed.contains(r.index)
        && (legacy || !opened.contains(r.index))
    }.min(by: nearer)?.index
  }

  public static func livePages(
    pages: [PlacedPage], viewport: Viewport, selected: Int, focused: Int? = nil, stopped: Set<Int> = [],
    failed: Set<Int> = [], capturing: Int? = nil, limit: Int = previewLimit
  ) -> [Int] {
    guard limit > 0, !pages.isEmpty else { return [] }
    let ok = { (i: Int) in pages.indices.contains(i) && !pages[i].page.blank && !stopped.contains(i) && !failed.contains(i) }
    if let focused { return ok(focused) ? [focused] : [] }
    var result = ok(selected) ? [selected] : []
    if isLegacy(pages) { return result }
    let cap = capturing.flatMap { ok($0) && !result.contains($0) ? $0 : nil }
    let steady = max(0, limit - (cap != nil ? 1 : 0))
    for r in reach(pages, viewport).filter({ $0.inRange && ok($0.index) && !result.contains($0.index) && $0.index != cap }).sorted(by: nearer)
    where result.count < steady && isZoomedPastStill(pageWidth: pages[r.index].page.width, zoom: viewport.camera.z, fitZoom: viewport.fitZoom, scale: viewport.scale)
    { result.append(r.index) }
    if let cap, result.count < limit { result.append(cap) }
    return result
  }

  public static func stillsToDrop(
    stills: [Int: Int], pages: [PlacedPage], viewport: Viewport, selected: Int,
    maxBytes: Int = defaultMaxBytes, memoryWarning: Bool = false
  ) -> [Int] {
    guard !stills.isEmpty else { return [] }
    let info = reach(pages, viewport)
    let ordered = stills.keys.sorted { a, b in
      let va = info.indices.contains(a), vb = info.indices.contains(b)
      if va != vb { return !va }
      guard va, vb else { return a > b }
      if !memoryWarning, (a == selected) != (b == selected) { return a != selected }
      if info[a].visible != info[b].visible { return !info[a].visible }
      return info[a].distance != info[b].distance ? info[a].distance > info[b].distance : a > b
    }
    if memoryWarning { return ordered.filter { !info.indices.contains($0) || !info[$0].visible } }
    var total = stills.values.reduce(0, +), dropped: [Int] = []
    for i in ordered where total > maxBytes { total -= stills[i] ?? 0; dropped.append(i) }
    return dropped
  }

  private static func nearer(_ a: Reach, _ b: Reach) -> Bool {
    a.visible != b.visible ? a.visible : (a.distance != b.distance ? a.distance < b.distance : a.index < b.index)
  }

  private static func reach(_ pages: [PlacedPage], _ vp: Viewport) -> [Reach] {
    guard vp.width > 0, vp.height > 0, vp.camera.z > 0 else { return [] }
    let a = vp.camera.visible(width: vp.width, height: vp.height)
    let rx = a.width * 1.5, ry = a.height * 1.5, cx = a.x + a.width / 2, cy = a.y + a.height / 2
    return pages.enumerated().map { i, p in
      let vis = p.x < a.x + a.width && p.x + p.page.width > a.x && p.y < a.y + a.height && p.y + p.page.height > a.y
      let dx = max(a.x - (p.x + p.page.width), p.x - (a.x + a.width), 0), dy = max(a.y - (p.y + p.page.height), p.y - (a.y + a.height), 0)
      return Reach(index: i, visible: vis, inRange: dx <= rx && dy <= ry, distance: hypot(p.x + p.page.width / 2 - cx, p.y + p.page.height / 2 - cy))
    }
  }
}
