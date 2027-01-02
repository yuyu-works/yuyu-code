import Foundation

/// Pure scheduling and memory-budget rules for canvas page stills.
public enum CanvasStillPlan {
  public static let previewLimit = 3
  public static let maxStillPixels = 1_200.0
  public static let maxStillHeightPixels = 3_000.0
  public static let defaultMaxBytes = 32 * 1024 * 1024
  public static let maxAutoAttempts = 3
  public static let memoryWarningMaxPixels = 320
  public static let minShrunkPixels = 160
  public static let memoryWarningCooldown: TimeInterval = 10

  public struct Viewport: Hashable, Sendable {
    public var camera: Camera
    public var width, height, fitZoom, scale: Double
    public init(camera: Camera, width: Double, height: Double, fitZoom: Double = 1, scale: Double = 1) {
      (self.camera, self.width, self.height, self.fitZoom, self.scale) = (camera, width, height, fitZoom, scale)
    }
  }

  public struct StillInfo: Hashable, Sendable {
    public var bytes, pixelWidth: Int
    public var shrunk: Bool
    public init(bytes: Int, pixelWidth: Int, shrunk: Bool = false) {
      (self.bytes, self.pixelWidth, self.shrunk) = (bytes, pixelWidth, shrunk)
    }
  }

  public enum StillAction: Hashable, Sendable {
    case shrink(Int, targetPixelWidth: Int)
    case drop(Int)
  }

  private typealias Reach = (index: Int, visible: Bool, inRange: Bool, distance: Double)

  public static func stillPixelWidth(
    pageWidth: Double, pageHeight: Double = 0, fitZoom: Double, scale: Double
  ) -> Double {
    guard pageWidth.isFinite, fitZoom.isFinite, scale.isFinite, pageWidth > 0, fitZoom > 0, scale > 0 else { return 1 }
    let hCap =
      pageHeight.isFinite && pageHeight > 0
      ? (maxStillHeightPixels * pageWidth / pageHeight).rounded(.down) : maxStillPixels
    return max(1, min(maxStillPixels, hCap, (pageWidth * fitZoom * scale * 2).rounded()))
  }

  public static func stillPointWidth(
    pageWidth: Double, pageHeight: Double = 0, fitZoom: Double, scale: Double
  ) -> Double {
    let s = scale.isFinite && scale > 0 ? scale : 1
    return stillPixelWidth(pageWidth: pageWidth, pageHeight: pageHeight, fitZoom: fitZoom, scale: s) / s
  }

  public static func isZoomedPastStill(
    pageWidth: Double, pageHeight: Double = 0, zoom: Double, fitZoom: Double, scale: Double, stillPixels: Int? = nil
  ) -> Bool {
    guard zoom.isFinite, fitZoom.isFinite, pageWidth.isFinite, scale.isFinite,
      zoom > fitZoom * 1.05, pageWidth > 0, scale > 0
    else { return false }
    let limit =
      stillPixels.map { max(1, Double($0)) }
      ?? stillPixelWidth(pageWidth: pageWidth, pageHeight: pageHeight, fitZoom: fitZoom, scale: scale)
    return pageWidth * zoom * scale >= limit * 0.95
  }

  public static func isMemoryPaused(warningAt: TimeInterval?, now: TimeInterval) -> Bool {
    warningAt.map { now - $0 < memoryWarningCooldown } ?? false
  }
  public static func isLegacy(_ p: [PlacedPage]) -> Bool { p.contains { $0.page.file == nil && !$0.page.blank } }

  public static func nextCapture(
    pages: [PlacedPage], viewport: Viewport, selected: Int, focused: Int? = nil, live: Set<Int> = [],
    stills: Set<Int> = [], attempts: [Int: Int] = [:], stopped: Set<Int> = [], failed: Set<Int> = [],
    paused: Bool = false, maxAttempts: Int = maxAutoAttempts
  ) -> Int? {
    guard !paused, focused == nil, !pages.isEmpty else { return nil }
    let legacy = isLegacy(pages)
    return reach(pages, viewport).filter { r in
      r.inRange && r.index != selected && !pages[r.index].page.blank && !live.contains(r.index)
        && !stills.contains(r.index) && !stopped.contains(r.index) && !failed.contains(r.index)
        && (legacy || (attempts[r.index] ?? 0) < maxAttempts)
    }.min(by: nearer)?.index
  }

  public static func livePages(
    pages: [PlacedPage], viewport: Viewport, selected: Int, focused: Int? = nil, stopped: Set<Int> = [],
    failed: Set<Int> = [], stillWidths: [Int: Int] = [:], capturing: Int? = nil, limit: Int = previewLimit
  ) -> [Int] {
    guard limit > 0, !pages.isEmpty else { return [] }
    func ok(_ i: Int) -> Bool {
      pages.indices.contains(i) && !pages[i].page.blank && !stopped.contains(i) && !failed.contains(i)
    }
    if let focused { return ok(focused) ? [focused] : [] }
    var result = ok(selected) ? [selected] : []
    if isLegacy(pages) { return result }
    let cap = capturing.flatMap { ok($0) && !result.contains($0) ? $0 : nil }
    let steady = max(0, limit - (cap != nil ? 1 : 0))
    for item in reach(pages, viewport).sorted(by: nearer) where result.count < steady && item.inRange {
      let i = item.index
      guard ok(i), !result.contains(i), i != cap else { continue }
      if isZoomedPastStill(
        pageWidth: pages[i].page.width, pageHeight: pages[i].page.height, zoom: viewport.camera.z,
        fitZoom: viewport.fitZoom, scale: viewport.scale, stillPixels: stillWidths[i])
      { result.append(i) }
    }
    if let cap, result.count < limit { result.append(cap) }
    return result
  }

  public static func trimActions(
    stills: [Int: StillInfo], pages: [PlacedPage], viewport: Viewport, selected: Int,
    maxBytes: Int = defaultMaxBytes, memoryWarning: Bool = false
  ) -> [StillAction] {
    guard !stills.isEmpty else { return [] }
    let info = reach(pages, viewport)
    var state = stills
    var total = stills.values.reduce(0) { $0 + $1.bytes }
    var actions: [StillAction] = []
    func drop(_ i: Int) {
      total -= state.removeValue(forKey: i)?.bytes ?? 0
      actions.append(.drop(i))
    }
    for i in stills.keys.sorted(by: >) where !info.indices.contains(i) { drop(i) }
    let ordered = state.keys.sorted { a, b in
      (a == selected) != (b == selected) ? a != selected
        : info[a].visible != info[b].visible ? !info[a].visible
        : info[a].distance != info[b].distance ? info[a].distance > info[b].distance : a > b
    }
    func shrink(_ i: Int, to target: Int) {
      guard let cur = state[i], target < cur.pixelWidth else { return }
      let r = Double(target) / Double(max(1, cur.pixelWidth))
      let next = max(1, Int((Double(cur.bytes) * r * r).rounded()))
      total -= cur.bytes - next
      state[i] = StillInfo(bytes: next, pixelWidth: target, shrunk: true)
      actions.append(.shrink(i, targetPixelWidth: target))
    }
    for i in ordered where memoryWarning && !info[i].visible { shrink(i, to: memoryWarningMaxPixels) }
    for i in ordered where total > maxBytes {
      if let cur = state[i], !cur.shrunk { shrink(i, to: max(minShrunkPixels, cur.pixelWidth / 2)) }
    }
    for i in ordered where total > maxBytes { drop(i) }
    return actions
  }

  private static func nearer(_ a: Reach, _ b: Reach) -> Bool {
    a.visible != b.visible ? a.visible : (a.distance != b.distance ? a.distance < b.distance : a.index < b.index)
  }

  private static func reach(_ pages: [PlacedPage], _ vp: Viewport) -> [Reach] {
    guard vp.width > 0, vp.height > 0, vp.camera.z > 0 else { return [] }
    let a = vp.camera.visible(width: vp.width, height: vp.height)
    let (rx, ry, cx, cy) = (a.width * 1.5, a.height * 1.5, a.x + a.width / 2, a.y + a.height / 2)
    return pages.enumerated().map { i, p in
      let vis = p.x < a.x + a.width && p.x + p.page.width > a.x && p.y < a.y + a.height && p.y + p.page.height > a.y
      let dx = max(a.x - (p.x + p.page.width), p.x - (a.x + a.width), 0)
      let dy = max(a.y - (p.y + p.page.height), p.y - (a.y + a.height), 0)
      return (i, vis, dx <= rx && dy <= ry, hypot(p.x + p.page.width / 2 - cx, p.y + p.page.height / 2 - cy))
    }
  }
}
