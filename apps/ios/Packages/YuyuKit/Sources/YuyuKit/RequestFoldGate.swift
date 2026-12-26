import Foundation
import Observation

/// Tracks folded, clipped, or scrolled-off sections inside an approval surface so Allow never fires
/// while unseen content remains hidden. Reject and cancel actions never consult this gate.
@MainActor
@Observable
public final class RequestFoldGate {
  private struct Section {
    let owner: UUID
    var isWhole: Bool
    var reveal: @MainActor () -> Void
  }

  private var sections: [String: Section] = [:]
  private var pausedUntil: ContinuousClock.Instant?
  private var scrollSections: [String: Section] = [:]

  public init() {}

  /// Registers or updates whether collapsible section `id` currently shows all of its content.
  public func report(_ id: String, owner: UUID, whole: Bool, reveal: @escaping @MainActor () -> Void = {}) {
    sections[id] = Section(owner: owner, isWhole: whole, reveal: reveal)
  }

  /// Registers or updates whether a scrollable dock container `id` has been reviewed to its bottom.
  public func reportScroll(_ id: String, owner: UUID, reviewed: Bool, scrollMore: @escaping @MainActor () -> Void = {})
  {
    scrollSections[id] = Section(owner: owner, isWhole: reviewed, reveal: scrollMore)
  }

  /// A replacement can register the same section before its predecessor disappears.
  public func remove(_ id: String, owner: UUID) {
    if sections[id]?.owner == owner { sections.removeValue(forKey: id) }
    if scrollSections[id]?.owner == owner { scrollSections.removeValue(forKey: id) }
  }

  /// Clears all tracked sections when switching to a different request.
  public func reset() {
    pausedUntil = nil
    sections.removeAll()
    scrollSections.removeAll()
  }

  /// Clears sections from previous requests, keeping only sections whose exact request identifier
  /// matches `requestKey` (`id == requestKey` or `"<section>:\(requestKey)"`), avoiding substring
  /// collisions such as `"e:12"` matching `"e:1"`.
  public func reset(keeping requestKey: String) {
    guard !requestKey.isEmpty else {
      sections.removeAll()
      scrollSections.removeAll()
      return
    }
    sections = sections.filter { id, _ in Self.belongs(sectionId: id, to: requestKey) }
    scrollSections = scrollSections.filter { id, _ in Self.belongs(sectionId: id, to: requestKey) }
  }

  private static func belongs(sectionId: String, to requestKey: String) -> Bool {
    if sectionId == requestKey || sectionId.hasPrefix("\(requestKey)#") { return true }
    guard let colon = sectionId.firstIndex(of: ":") else { return false }
    let suffix = sectionId[sectionId.index(after: colon)...]
    return suffix == requestKey || suffix.hasPrefix("\(requestKey)#")
  }

  /// True when any overflowing approval scroll container has not yet been scrolled to its bottom.
  public var hasUnscrolledOverflow: Bool {
    scrollSections.values.contains { !$0.isWhole }
  }

  /// True when every registered collapsible and scrollable section currently shows all of its content.
  public var allWhole: Bool {
    sections.values.allSatisfy(\.isWhole) && scrollSections.values.allSatisfy(\.isWhole)
  }

  /// Call on expansion when the approval button can move under a second tap.
  public func pauseAfterExpansion(at now: ContinuousClock.Instant = .now) {
    pausedUntil = now + AnswerPause.length
  }

  /// Reveal any hidden sections and hold approval through the post-expansion pause.
  @discardableResult
  public func revealIfFolded(at now: ContinuousClock.Instant = .now) -> Bool {
    let folded = sections.values.filter { !$0.isWhole } + scrollSections.values.filter { !$0.isWhole }
    guard !folded.isEmpty else { return pausedUntil.map { now < $0 } ?? false }
    for section in folded {
      section.reveal()
    }
    return true
  }
}

/// Tracks whether a fixed-height scrollable approval dock (`DockScroll`) has shown its full content
/// down to the bottom for a specific request `key`. Fails closed until valid geometry is measured,
/// re-locks whenever content grows taller than what has been seen, and resets on request switches.
public struct DockScrollReview: Hashable, Sendable {
  /// Points of slack at the bottom edge to absorb pixel rounding and bounce settling.
  public static let bottomTolerance: Double = 8
  /// Minimum overflow height (in points) before scrolling to the bottom is required.
  public static let overflowThreshold: Double = 1
  /// Maximum viewport height (`DockScroll.maxHeight`) accepted as a valid dock measurement.
  public static let maxViewport: Double = 300

  public var key: String
  public var contentHeight: Double
  public var viewportHeight: Double
  public var visibleBottom: Double
  public var maxSeenBottom: Double

  public init(
    key: String = "",
    contentHeight: Double = 0,
    viewportHeight: Double = 0,
    visibleBottom: Double = 0,
    maxSeenBottom: Double = 0
  ) {
    self.key = key
    self.contentHeight = contentHeight
    self.viewportHeight = viewportHeight
    self.visibleBottom = visibleBottom
    self.maxSeenBottom = maxSeenBottom
  }

  /// True once both content and viewport heights have valid positive finite measurements.
  public var isMeasured: Bool {
    contentHeight.isFinite && viewportHeight.isFinite && contentHeight > 0 && viewportHeight > 0
  }

  /// True when the content exceeds the viewport height and therefore requires scrolling.
  public var overflows: Bool {
    isMeasured && contentHeight > viewportHeight + Self.overflowThreshold
  }

  /// True only when valid geometry is measured and either everything fits in the viewport or the
  /// user has scrolled far enough to see the bottom of the content.
  public var isReviewedToBottom: Bool {
    guard isMeasured else { return false }
    if !overflows { return true }
    return maxSeenBottom >= contentHeight - Self.bottomTolerance
  }

  /// Next scroll offset `y` when advancing one viewport down toward unseen bottom content.
  public var nextScrollTargetY: Double {
    guard overflows else { return 0 }
    let maxOffset = max(0, contentHeight - viewportHeight)
    let currentTop = max(0, visibleBottom - viewportHeight)
    let step = max(viewportHeight - 40, 1)
    return min(maxOffset, currentTop + step)
  }

  /// Clears measurements for a new request key so stale scroll progress never carries over.
  public mutating func reset(key: String) {
    self.key = key
    contentHeight = 0
    viewportHeight = 0
    visibleBottom = 0
    maxSeenBottom = 0
  }

  /// Applies a fresh geometry reading for `key`, resetting first if `key` changed.
  public mutating func update(
    key: String,
    contentHeight: Double,
    viewportHeight: Double,
    visibleBottom: Double
  ) {
    if key != self.key {
      reset(key: key)
    }
    guard contentHeight.isFinite, viewportHeight.isFinite, visibleBottom.isFinite,
      contentHeight > 0, viewportHeight > 0,
      viewportHeight <= Self.maxViewport + Self.overflowThreshold
    else {
      return
    }
    // Reflow can move unseen text above the old high-water mark.
    if contentHeight < self.contentHeight { maxSeenBottom = isReviewedToBottom ? contentHeight : 0 }
    self.contentHeight = contentHeight
    self.viewportHeight = viewportHeight
    let clampedBottom: Double
    if contentHeight <= viewportHeight + Self.overflowThreshold {
      clampedBottom = contentHeight
    } else {
      clampedBottom = min(contentHeight, max(0, visibleBottom))
    }
    self.visibleBottom = clampedBottom
    self.maxSeenBottom = max(self.maxSeenBottom, clampedBottom)
  }
}

/// Pairs a measured layout height with the request/content key it was measured for, so
/// `onGeometryChange` always re-fires across request changes (even at identical heights) and
/// stale heights from a previous request never leak into a new one.
public struct FoldHeightSample: Hashable, Sendable {
  public var key: String
  public var height: Double

  public init(key: String = "", height: Double = 0) {
    self.key = key
    self.height = height
  }

  /// Returns `height` only when this sample was measured for `expectedKey`, otherwise `0`.
  public func height(for expectedKey: String) -> Double {
    key == expectedKey ? height : 0
  }
}

/// Builds a scroll-review key combining a request identifier with a digest of its current content
/// so an in-place content update on the same request resets `DockScroll` progress and re-locks
/// Allow even when the replacement content is the same height or shorter.
public enum DockScrollKey {
  public static func make<Content: Hashable>(requestKey: String, content: Content) -> String {
    var hasher = Hasher()
    content.hash(into: &hasher)
    let digest = UInt64(bitPattern: Int64(hasher.finalize()))
    return "\(requestKey)#\(String(digest, radix: 16))"
  }
}
