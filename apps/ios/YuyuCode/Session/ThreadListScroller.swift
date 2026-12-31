import SwiftUI
import UIKit
import YuyuKit

/// Schedules scroll requests on the conversation's backing `UICollectionView` outside
/// SwiftUI's `UpdateCycle`. Only resize compensation adjusts the offset during layout.
/// Neither path scrolls a detached list or an uncommitted batch.
///
/// Replacing `ScrollViewReader` + `ScrollViewProxy.scrollTo(_:anchor:)` on `List` avoids
/// `SwiftUI.UpdateCoalescingCollectionView.updateContent()` passing unvalidated index paths to
/// `UICollectionView.scrollToItem(at:at:animated:)`, which raises `NSInternalInconsistencyException`
/// (`SIGABRT`) on iOS 26 when the list shrinks or changes during reconnects.
final class ThreadListScroller {
  private struct Request {
    let generation: UInt64
    let isBottom: Bool
    let settle: Bool
    let landing: Bool
    let position: UICollectionView.ScrollPosition
    let animated: Bool
    let stopIfUserDragging: Bool
    let onlyIf: () -> Bool
    let onSettled: (() -> Void)?
    let resolveTarget: () -> ThreadListScrollPlan.Target?
  }

  private static let maxRetries = 8
  /// A thread that just opened may be drawn before its list is there.
  private static let maxLandingRetries = 40
  private static let retryInterval = Duration.milliseconds(16)
  /// 首段跳底动画等待分片（6 × 60ms = 360ms），既覆盖系统动画时长，也能在用户触屏时快速让位。
  private static let animationWaitSteps = 6
  private static let animationWaitSlice = Duration.milliseconds(60)
  /// 落地贴底收敛参数：处理下方自调整高度 cell 撑高 contentSize 与流式输出新增行。
  private static let maxSettlePasses = 12
  private static let settleInterval = Duration.milliseconds(40)
  /// Frame-paced settle cadence during initial session landing so narrow-width self-sizing
  /// converges quickly before the landing veil lifts.
  private static let maxLandingSettlePasses = 18
  private static let landingSettleInterval = Duration.milliseconds(16)
  private static let settleTolerance: Double = 2
  private static let requiredSettledChecks = 2
  /// Distance from the prior bottom within which synchronous `contentSize` growth keeps the
  /// viewport pinned to the bottom in the same Core Animation frame.
  private static let synchronousPinTolerance: Double = 48

  /// Follows the finger that moves the thread, such as for the header over a Bot's chat.
  let drag = ThreadDrag()
  private weak var collectionView: UICollectionView? {
    didSet {
      drag.follow(collectionView)
      if oldValue !== collectionView {
        stopWatchingEnd()
        observeContentSize(of: collectionView)
      }
    }
  }
  /// Returns true when synchronous bottom-pinning should follow `contentSize` expansions.
  var shouldPinBottom: (() -> Bool)?
  /// True while a settling bottom scroll request (landing or jump-to-bottom) is in progress.
  private(set) var isSettlingBottom = false
  /// True during the initial non-animated bottom landing when opening a session.
  private(set) var isLanding = false
  private var contentSizeObservation: NSKeyValueObservation?
  private var isAdjustingBottomOffset = false
  private var pendingBottomSync = false
  private weak var containerProbeView: UIView?
  private var requestGeneration: UInt64 = 0
  private var pendingRequest: Request?
  private var pendingTask: Task<Void, Never>?
  /// The upper edge of our last animation, before streaming may have resized the rows.
  private var sent: (upper: CGFloat, height: CGFloat, until: CFTimeInterval)?

  isolated deinit {
    contentSizeObservation?.invalidate()
    contentSizeObservation = nil
    drag.follow(nil)
    stopWatchingEnd()
    pendingTask?.cancel()
    pendingTask = nil
  }

  /// 记录会话 `List` 底层 `UICollectionView`（来自行内探测视图的直接祖先链）。
  /// 绝不在 UIKit 视图层级回调中同步触发滚动或修改 SwiftUI 状态。
  func attach(_ collectionView: UICollectionView) {
    let changed = self.collectionView !== collectionView
    self.collectionView = collectionView
    if changed, let request = pendingRequest {
      schedule(generation: request.generation)
    }
  }

  /// 记录挂在 `List` 背景上的常驻容器探测视图，作为哨兵行未入屏或 `List` 重建时的兜底定位锚点。
  func attachContainerProbe(_ view: UIView) {
    containerProbeView = view
    guard collectionView == nil || collectionView?.window == nil else { return }
    if resolveLiveCollectionView() != nil, let request = pendingRequest {
      schedule(generation: request.generation)
    }
  }

  /// Less than `screens` screens of the thread are left above what is on screen, as the list itself
  /// stands: SwiftUI's own reading of it stops for a moment after rows are put above. False while the
  /// list is not in a window, as behind another page.
  func isNearTop(_ screens: CGFloat) -> Bool {
    guard let list = resolveLiveCollectionView() else { return false }
    return list.contentOffset.y + list.adjustedContentInset.top < list.bounds.height * screens
  }

  /// UIKit pins a bouncing list to its old top even when the first message moves down a page.
  /// Let the bounce finish before inserting. Away from the edge UIKit preserves momentum.
  var waitingAtTop: Bool {
    guard let list = resolveLiveCollectionView() else { return false }
    let top = list.contentOffset.y + list.adjustedContentInset.top
    return top < -0.5
      || (top < list.bounds.height
        && (list.isTracking || list.isDragging || list.isDecelerating || list.hasUncommittedUpdates))
  }

  /// True when the backing collection view currently rests within `settleTolerance` of its bottom.
  var isAtBottom: Bool {
    guard let list = resolveLiveCollectionView() else { return false }
    return remainingToBottom(list) <= Self.settleTolerance
  }

  /// Observes `contentSize` on the live `UICollectionView` so self-sizing cells, late-arriving
  /// formulas/icons, and top insertions while following advance `contentOffset.y` synchronously in
  /// the same Core Animation frame instead of drifting upward and snapping back a frame later.
  private func observeContentSize(of list: UICollectionView?) {
    contentSizeObservation?.invalidate()
    contentSizeObservation = nil
    guard let list else { return }
    contentSizeObservation = list.observe(\.contentSize, options: [.old, .new]) { [weak self] list, change in
      MainActor.assumeIsolated {
        self?.handleContentSizeChange(in: list, oldSize: change.oldValue, newSize: change.newValue)
      }
    }
  }

  private func handleContentSizeChange(in list: UICollectionView, oldSize: CGSize?, newSize: CGSize?) {
    guard list.window != nil,
      list.bounds.width.isFinite, list.bounds.height.isFinite,
      list.bounds.width > 0, list.bounds.height > 0,
      let newSize, newSize.height.isFinite, newSize.height > 0
    else { return }
    if !isLanding && !isSettlingBottom, let correctEndGrowth {
      correctEndGrowth()
      return
    }
    guard !isTakenElsewhere,
      !(list.isTracking || list.isDragging || list.isDecelerating),
      !list.isScrollAnimating, !list.hasUncommittedUpdates,
      shouldPinBottom?() == true
    else { return }

    let oldHeight = (oldSize?.height.isFinite == true && (oldSize?.height ?? 0) > 0) ? oldSize!.height : 0
    let deltaH = newSize.height - oldHeight
    guard abs(deltaH) > 0.5 else { return }

    if isLanding || isSettlingBottom {
      applyBottomOffsetSynchronously(in: list)
      return
    }

    guard oldHeight > 0, deltaH > 0.5 else { return }
    let oldRemaining = ThreadListScrollPlan.remainingToBottom(
      currentOffsetY: Double(list.contentOffset.y),
      contentHeight: Double(oldHeight),
      boundsHeight: Double(list.bounds.height),
      topInset: Double(list.adjustedContentInset.top),
      bottomInset: Double(list.adjustedContentInset.bottom)
    )
    if oldRemaining <= Self.synchronousPinTolerance {
      applyBottomOffsetSynchronously(in: list)
    }
  }

  private func applyBottomOffsetSynchronously(in list: UICollectionView) {
    guard !isAdjustingBottomOffset else {
      pendingBottomSync = true
      return
    }
    isAdjustingBottomOffset = true
    defer {
      isAdjustingBottomOffset = false
      pendingBottomSync = false
    }
    var remainingPasses = 4
    repeat {
      pendingBottomSync = false
      let targetY = CGFloat(
        ThreadListScrollPlan.bottomContentOffsetY(
          contentHeight: Double(list.contentSize.height),
          boundsHeight: Double(list.bounds.height),
          topInset: Double(list.adjustedContentInset.top),
          bottomInset: Double(list.adjustedContentInset.bottom)
        )
      )
      guard targetY.isFinite else { break }
      if abs(targetY - list.contentOffset.y) > 0.5 {
        list.contentOffset = CGPoint(x: list.contentOffset.x, y: targetY)
      }
      remainingPasses -= 1
    } while pendingBottomSync && remainingPasses > 0
  }

  struct HistoryAnchor {
    fileprivate weak var list: UICollectionView?
    fileprivate let generation: UInt64
    let id: String
    fileprivate let y: CGFloat
  }

  /// The leading sentinel can stay at y = 0 across a prepend. Remember a message instead.
  func historyAnchor(start: Int, hasStepSentBack: Bool, items: [ConversationItem]) -> HistoryAnchor? {
    guard let list = resolveLiveCollectionView(), !list.hasUncommittedUpdates, list.numberOfSections > 0 else {
      return nil
    }
    let count = list.numberOfItems(inSection: 0)
    let leading = ThreadListScrollPlan.leadingRowCount(hasEarlierSentinel: true, hasStepSentBack: hasStepSentBack)
    for path in list.indexPathsForVisibleItems.sorted() where path.section == 0 {
      let index = start + path.item - leading
      guard path.item >= leading, path.item < count, items.indices.contains(index),
        let frame = list.layoutAttributesForItem(at: path)?.frame,
        frame.height > 0, frame.maxY > list.contentOffset.y + list.adjustedContentInset.top,
        frame.minY < list.contentOffset.y + list.bounds.height - list.adjustedContentInset.bottom
      else { continue }
      return HistoryAnchor(
        list: list, generation: requestGeneration, id: items[index].id, y: frame.minY - list.contentOffset.y)
    }
    return nil
  }

  /// Correct only the displacement of that same message, after the new rows commit. A new
  /// gesture, jump, visit or list takes precedence over the correction.
  func restore(_ anchor: HistoryAnchor, resolve: () -> ThreadListScrollPlan.Target?) async {
    await Task.yield()
    var settled = 0
    for _ in 0..<Self.maxRetries {
      guard !Task.isCancelled, requestGeneration == anchor.generation,
        let list = anchor.list, list === resolveLiveCollectionView(),
        !list.isTracking, !list.isDragging, !list.isDecelerating, !list.isScrollAnimating,
        case .item(let row, let minimum) = resolve()
      else { return }
      if !list.hasUncommittedUpdates, list.bounds.height > 0, list.numberOfSections > 0,
        list.numberOfItems(inSection: 0) >= minimum, row >= 0, row < minimum,
        let frame = list.layoutAttributesForItem(at: IndexPath(item: row, section: 0))?.frame
      {
        let y = frame.minY - anchor.y
        guard y.isFinite else { return }
        if abs(y - list.contentOffset.y) > 0.5 {
          settled = 0
          list.setContentOffset(CGPoint(x: list.contentOffset.x, y: y), animated: false)
        } else {
          settled += 1
          if settled >= Self.requiredSettledChecks { return }
        }
      }
      try? await Task.sleep(for: Self.retryInterval)
    }
  }

  /// Only a thread that still fits on screen needs another page without a new scroll.
  var fitsViewport: Bool {
    guard let list = resolveLiveCollectionView(), !list.hasUncommittedUpdates, list.contentSize.height > 0 else {
      return false
    }
    let inset = list.adjustedContentInset
    return list.contentSize.height + inset.top + inset.bottom <= list.bounds.height
  }

  /// A batch or the trailing sentinel can lag behind the last scroll event. Only wait at
  /// the end itself: a later change in row heights must not turn a short drag into a return.
  func confirmEnd(_ confirmed: @escaping @MainActor () -> Void) -> Task<Void, Never>? {
    guard let list = resolveLiveCollectionView(), remainingToBottom(list) <= Self.settleTolerance else { return nil }
    if showsEnd(list) {
      confirmed()
      return nil
    }
    return Task { @MainActor [weak self, weak list] in
      for _ in 0..<Self.maxRetries {
        try? await Task.sleep(for: Self.retryInterval)
        guard !Task.isCancelled, let self, let list, list === self.resolveLiveCollectionView(),
          !list.isTracking, !list.isDragging, !list.isDecelerating,
          self.remainingToBottom(list) <= Self.settleTolerance
        else { return }
        if self.showsEnd(list) {
          confirmed()
          return
        }
      }
    }
  }

  // Dragging can stay true throughout deceleration. Only discount it after
  // tracking and the pan itself have both ended.
  private func hasActiveTouch(_ list: UICollectionView) -> Bool {
    if list.isTracking || (list.isDragging && !list.isDecelerating) { return true }
    let pan = list.panGestureRecognizer.state
    return pan == .began || pan == .changed
  }

  var coastingAtEnd: Bool {
    guard let list = resolveLiveCollectionView(), list.isDecelerating, !hasActiveTouch(list),
      remainingToBottom(list) <= Self.settleTolerance
    else { return false }
    return showsEnd(list)
  }

  private var endUpdates: UIUpdateLink?
  private var correctEndGrowth: (@MainActor () -> Void)?

  var watchingEnd: Bool { endUpdates != nil }

  private func stopWatchingEnd() {
    correctEndGrowth = nil
    endUpdates?.isEnabled = false
    endUpdates = nil
  }

  /// A self-sizing row can grow after this frame's update link has fired. Preserve the
  /// returned edge at the size change itself, without issuing a scroll request in layout.
  func watchEndGrowth(while following: @escaping @MainActor () -> Bool) {
    stopWatchingEnd()
    guard let list = resolveLiveCollectionView() else { return }
    var height = list.contentSize.height
    var previousOffset = list.contentOffset.y
    var adjusting = false
    let correctGrowth: @MainActor () -> Void = { [weak self, weak list] in
      guard let self, let list, list === self.collectionView, list.window != nil, following() else {
        self?.stopWatchingEnd()
        return
      }
      guard !adjusting else { return }
      defer { previousOffset = list.contentOffset.y }
      guard list.contentSize.height != height, !self.hasActiveTouch(list),
        !list.isScrollAnimating, !list.hasUncommittedUpdates,
        list.bounds.width > 0, list.bounds.height > 0, list.contentSize.height.isFinite, list.contentSize.height > 0
      else { return }
      let increase = list.contentSize.height - height
      height = list.contentSize.height
      guard increase > 0 else { return }
      // Self-sizing can also move the viewport up in the same layout pass.
      let growth = increase + max(0, previousOffset - list.contentOffset.y)
      let gap = CGFloat(self.remainingToBottom(list))
      // UIKit may already have compensated some or all of the growth. Never close
      // a gap that was there before the resize.
      // Match the scroll request threshold. Leaving even a point here can start
      // an animation that prevents compensation for the next line.
      guard gap > 0.5, gap <= growth + Self.settleTolerance else { return }
      adjusting = true
      defer { adjusting = false }
      UIView.performWithoutAnimation { list.contentOffset.y += min(growth, gap) }
    }
    correctEndGrowth = correctGrowth
    // A batch still in progress at notification time must wait for a safe update.
    var rows = list.numberOfSections > 0 ? list.numberOfItems(inSection: 0) : 0
    let updates = UIUpdateLink(view: list) { [weak self, weak list] link, _ in
      correctGrowth()
      guard let self, let list, self.endUpdates === link, !list.hasUncommittedUpdates,
        !self.hasActiveTouch(list), !list.isScrollAnimating, list.numberOfSections > 0
      else { return }
      let count = list.numberOfItems(inSection: 0)
      guard count != rows else { return }
      rows = count
      // UIKit still crossfades cells in a zero-duration SwiftUI insertion. The outgoing
      // status is already absent from visibleCells. Finish the list bounds and cell
      // transitions together: trimming history can move both by several screens.
      list.layer.removeAllAnimations()
      for view in list.subviews {
        if view is UICollectionViewCell {
          view.layer.removeAllAnimations()
        } else {
          // The scroll edge must move with the bounds or its blur sweeps across
          // the reply. Leave indicator fades and message content alone.
          view.layer.removeAnimation(forKey: "position")
        }
      }
    }
    endUpdates = updates
    updates.isEnabled = true
  }

  private func showsEnd(_ list: UICollectionView) -> Bool {
    guard !list.hasUncommittedUpdates, list.numberOfSections > 0 else { return false }
    let last = list.numberOfItems(inSection: 0) - 1
    return list.indexPathsForVisibleItems.contains { $0.section == 0 && $0.item == last }
  }

  private func remainingToBottom(_ list: UICollectionView) -> Double {
    ThreadListScrollPlan.remainingToBottom(
      currentOffsetY: Double(list.contentOffset.y),
      contentHeight: Double(list.contentSize.height),
      boundsHeight: Double(list.bounds.height),
      topInset: Double(list.adjustedContentInset.top),
      bottomInset: Double(list.adjustedContentInset.bottom)
    )
  }

  /// UIKit is taking the list somewhere this scroller did not send it, as after a tap on the status
  /// bar. Not so a list that SwiftUI lays out anew, which can stand at its top for a moment, or the
  /// way to an end that came closer, as when the phone turns.
  var isTakenElsewhere: Bool {
    guard let collectionView, collectionView.isScrollAnimating, !collectionView.hasUncommittedUpdates else {
      return false
    }
    guard let sent, CACurrentMediaTime() < sent.until else { return true }
    // Being short of our target is normal during an animation. Only travel above
    // its range on unchanged content indicates another scroll.
    let y = collectionView.contentOffset.y
    if y + collectionView.adjustedContentInset.top <= 2 { return true }
    return y < sent.upper - 2 && abs(collectionView.contentSize.height - sent.height) <= 2
  }

  /// Cancels any pending scroll request, such as when the user begins dragging, the screen leaves
  /// the window, or the displayed session changes.
  func cancel() {
    stopWatchingEnd()
    sent = nil
    requestGeneration &+= 1
    pendingRequest = nil
    isSettlingBottom = false
    isLanding = false
    pendingBottomSync = false
    pendingTask?.cancel()
    pendingTask = nil
  }

  /// 调度一次带边界校验的滚底请求；`settle` 为 `true` 时会在动画落定后持续收敛到真实最底端。
  func scrollToBottom(
    animated: Bool,
    stopIfUserDragging: Bool = true,
    settle: Bool = false,
    landing: Bool = false,
    onlyIf: @escaping () -> Bool = { true },
    onSettled: (() -> Void)? = nil,
    resolveTarget: @escaping () -> ThreadListScrollPlan.Target?
  ) {
    enqueue(
      isBottom: true,
      settle: settle,
      landing: landing,
      position: .bottom,
      animated: animated,
      stopIfUserDragging: stopIfUserDragging,
      onlyIf: onlyIf,
      onSettled: onSettled,
      resolveTarget: resolveTarget
    )
  }

  /// Schedules a bounds-checked scroll to a specific row in section 0 of the conversation `List`.
  func scrollToRow(
    position: UICollectionView.ScrollPosition = .top,
    animated: Bool,
    stopIfUserDragging: Bool = false,
    onlyIf: @escaping () -> Bool = { true },
    resolveTarget: @escaping () -> ThreadListScrollPlan.Target?
  ) {
    enqueue(
      isBottom: false,
      settle: false,
      landing: false,
      position: position,
      animated: animated,
      stopIfUserDragging: stopIfUserDragging,
      onlyIf: onlyIf,
      onSettled: nil,
      resolveTarget: resolveTarget
    )
  }

  private func enqueue(
    isBottom: Bool,
    settle: Bool,
    landing: Bool,
    position: UICollectionView.ScrollPosition,
    animated: Bool,
    stopIfUserDragging: Bool,
    onlyIf: @escaping () -> Bool,
    onSettled: (() -> Void)?,
    resolveTarget: @escaping () -> ThreadListScrollPlan.Target?
  ) {
    // 若用户主动触发的跳底收敛正在进行中，普通流式跟随请求不应打断并覆盖它。
    if let active = pendingRequest,
      ThreadListScrollPlan.shouldPreserveActiveRequest(
        activeIsSettlingBottom: active.isBottom && active.settle,
        incomingIsBottom: isBottom,
        incomingSettles: settle
      )
    {
      return
    }
    requestGeneration &+= 1
    let request = Request(
      generation: requestGeneration,
      isBottom: isBottom,
      settle: settle,
      landing: landing,
      position: position,
      animated: animated,
      stopIfUserDragging: stopIfUserDragging,
      onlyIf: onlyIf,
      onSettled: onSettled,
      resolveTarget: resolveTarget
    )
    pendingRequest = request
    isSettlingBottom = isBottom && settle
    isLanding = isBottom && landing
    schedule(generation: request.generation)
  }

  private func schedule(generation: UInt64) {
    pendingTask?.cancel()
    pendingTask = Task { @MainActor [weak self] in
      await self?.execute(generation: generation)
    }
  }

  private func execute(generation: UInt64) async {
    // 始终先跳出当前 SwiftUI UpdateCycle / 布局回合，再读取 UICollectionView 状态或触发滚动。
    await Task.yield()

    let retries = pendingRequest?.settle == true ? Self.maxLandingRetries : Self.maxRetries
    for attempt in 0...retries {
      guard !Task.isCancelled,
        generation == requestGeneration,
        let request = pendingRequest,
        request.generation == generation
      else {
        return
      }
      guard request.onlyIf() else {
        clearIfCurrent(generation)
        return
      }
      guard let target = request.resolveTarget() else {
        clearIfCurrent(generation)
        return
      }

      let remainingRetries = retries - attempt
      guard let collectionView = resolveLiveCollectionView() else {
        if remainingRetries > 0 {
          try? await Task.sleep(for: Self.retryInterval)
          continue
        }
        clearIfCurrent(generation)
        return
      }

      if request.stopIfUserDragging, collectionView.isTracking || collectionView.isDragging {
        clearIfCurrent(generation)
        return
      }

      let bounds = collectionView.bounds
      let hasNonZeroBounds =
        bounds.width.isFinite && bounds.height.isFinite && bounds.width > 0 && bounds.height > 0
      let hasWindow = collectionView.window != nil
      let hasUncommittedUpdates = collectionView.hasUncommittedUpdates

      let sectionItemCounts: [Int]
      if hasWindow, hasNonZeroBounds, !hasUncommittedUpdates, collectionView.dataSource != nil {
        let sectionCount = collectionView.numberOfSections
        var counts: [Int] = []
        counts.reserveCapacity(max(0, sectionCount))
        if sectionCount > 0 {
          for section in 0..<sectionCount {
            counts.append(collectionView.numberOfItems(inSection: section))
          }
        }
        sectionItemCounts = counts
      } else {
        sectionItemCounts = []
      }

      switch ThreadListScrollPlan.resolve(
        target: target,
        hasWindow: hasWindow,
        hasNonZeroBounds: hasNonZeroBounds,
        hasUncommittedUpdates: hasUncommittedUpdates,
        sectionItemCounts: sectionItemCounts,
        remainingRetries: remainingRetries
      ) {
      case .ready(let section, let item):
        switch target {
        case .bottom:
          // 等待首帧布局产出有效的 contentSize，避免过早算出 0 高度导致未滚动。
          let contentHeight = collectionView.contentSize.height
          if (!contentHeight.isFinite || contentHeight <= 0), remainingRetries > 0 {
            try? await Task.sleep(for: Self.retryInterval)
            continue
          }
          scrollCollectionToBottom(collectionView, animated: request.animated)
          if request.landing, !request.animated, !collectionView.hasUncommittedUpdates {
            // Force immediate narrow-width cell measurement at the bottom viewport while the
            // landing veil is still up, collapsing initial self-sizing passes into one frame.
            collectionView.layoutIfNeeded()
            scrollCollectionToBottom(collectionView, animated: false)
          }
          var settled = true
          if request.settle {
            settled = await settleToBottom(
              generation: generation,
              request: request,
              initialAnimated: request.animated
            )
          }
          let notify = settled && pendingRequest?.generation == generation ? request.onSettled : nil
          clearIfCurrent(generation)
          notify?()
          return

        case .item:
          clearIfCurrent(generation)
          // Final defensive guard directly before UIKit's bounds assertion.
          guard collectionView.window != nil,
            !collectionView.hasUncommittedUpdates,
            collectionView.dataSource != nil,
            section >= 0,
            section < collectionView.numberOfSections,
            item >= 0,
            item < collectionView.numberOfItems(inSection: section)
          else {
            return
          }
          collectionView.scrollToItem(
            at: IndexPath(item: item, section: section),
            at: request.position,
            animated: request.animated
          )
          return
        }

      case .retry:
        try? await Task.sleep(for: Self.retryInterval)

      case .drop:
        clearIfCurrent(generation)
        return
      }
    }

    clearIfCurrent(generation)
  }

  /// 直接使用与 `ThreadOutlineScroll.toEnd` 完全一致的底部偏移公式驱动 `setContentOffset`，
  /// 规避 `scrollToItem` 在 0pt/估算高度尾行与底部 `safeAreaInset` 下的欠滚或无响应问题。
  private func scrollCollectionToBottom(_ collectionView: UICollectionView, animated: Bool) {
    let targetY = CGFloat(
      ThreadListScrollPlan.bottomContentOffsetY(
        contentHeight: Double(collectionView.contentSize.height),
        boundsHeight: Double(collectionView.bounds.height),
        topInset: Double(collectionView.adjustedContentInset.top),
        bottomInset: Double(collectionView.adjustedContentInset.bottom)
      )
    )
    guard targetY.isFinite else { return }
    // 若列表正处于惯性减速，先刹停惯性再启动滚底，防止 UIKit 减速动画吞掉本次跳转。
    if collectionView.isDecelerating {
      collectionView.setContentOffset(collectionView.contentOffset, animated: false)
    }
    guard abs(targetY - collectionView.contentOffset.y) > 0.5 else { return }
    if animated {
      sent = (
        min(targetY, collectionView.contentOffset.y), collectionView.contentSize.height, CACurrentMediaTime() + 0.6
      )
    }
    collectionView.setContentOffset(
      CGPoint(x: collectionView.contentOffset.x, y: targetY),
      animated: animated
    )
  }

  /// 主动跳底动画结束后做多拍贴底校验：下方自调整高度 cell 撑高 `contentSize` 或流式新增行时，
  /// 自动无跳变补齐剩余距离直到真正贴合最底端；一旦用户触屏拖拽立即停手让位。
  private func settleToBottom(
    generation: UInt64,
    request: Request,
    initialAnimated: Bool
  ) async -> Bool {
    let interval = request.landing && !initialAnimated ? Self.landingSettleInterval : Self.settleInterval
    let maxPasses = request.landing && !initialAnimated ? Self.maxLandingSettlePasses : Self.maxSettlePasses

    if initialAnimated {
      for _ in 0..<Self.animationWaitSteps {
        try? await Task.sleep(for: Self.animationWaitSlice)
        guard !Task.isCancelled,
          generation == requestGeneration,
          request.onlyIf(),
          let collectionView = resolveLiveCollectionView(),
          !(collectionView.isTracking || collectionView.isDragging)
        else {
          return false
        }
      }
    } else {
      try? await Task.sleep(for: interval)
    }

    var settledChecks = 0
    var lastContentHeight: Double?
    for _ in 0..<maxPasses {
      guard !Task.isCancelled,
        generation == requestGeneration,
        request.onlyIf(),
        let collectionView = resolveLiveCollectionView(),
        collectionView.window != nil,
        !(collectionView.isTracking || collectionView.isDragging)
      else {
        return false
      }

      if !collectionView.hasUncommittedUpdates {
        let currentHeight = Double(collectionView.contentSize.height)
        let remaining = remainingToBottom(collectionView)
        let heightChanged = lastContentHeight.map { abs(currentHeight - $0) > 1.0 } ?? false
        lastContentHeight = currentHeight
        if remaining > Self.settleTolerance || (request.landing && heightChanged) {
          settledChecks = 0
          if remaining > Self.settleTolerance {
            scrollCollectionToBottom(collectionView, animated: false)
          }
        } else {
          settledChecks += 1
          if settledChecks >= Self.requiredSettledChecks {
            return true
          }
        }
      }

      try? await Task.sleep(for: interval)
    }
    return !Task.isCancelled && generation == requestGeneration && request.onlyIf()
  }

  /// 返回当前仍在窗口中的宿主 `UICollectionView`；若引用丢失或已离屏，则通过常驻容器探测视图自动重绑。
  private func resolveLiveCollectionView() -> UICollectionView? {
    if let collectionView, collectionView.window != nil {
      return collectionView
    }
    guard let probe = containerProbeView, let window = probe.window else {
      return nil
    }
    // Only the probe's own page: during a push the page below is still in the window, and its list
    // may be the only one there while the thread is on its way.
    guard let page = page(of: probe) else { return nil }
    let probeFrame = probe.convert(probe.bounds, to: window)
    guard let matched = findMatchingCollectionView(in: page, window: window, probeFrame: probeFrame) else {
      return nil
    }
    self.collectionView = matched
    return matched
  }

  /// Follows the responders, not the superviews: once a page has appeared, SwiftUI keeps a responder
  /// of its own between the page's view and its controller.
  private func page(of probe: UIView) -> UIView? {
    var responder = probe.next
    while let current = responder {
      if let controller = current as? UIViewController {
        return controller.viewIfLoaded
      }
      responder = current.next
    }
    return nil
  }

  private func findMatchingCollectionView(
    in root: UIView,
    window: UIWindow,
    probeFrame: CGRect
  ) -> UICollectionView? {
    var candidates: [UICollectionView] = []
    var stack: [UIView] = [root]
    while let current = stack.popLast() {
      if current.isHidden || current.alpha <= 0.01 { continue }
      if let collectionView = current as? UICollectionView, collectionView.window === window {
        candidates.append(collectionView)
      }
      stack.append(contentsOf: current.subviews)
    }
    guard !candidates.isEmpty else { return nil }
    let frames = candidates.map { $0.convert($0.bounds, to: window) }
    guard
      let matchedIndex = ThreadListScrollPlan.bestMatchingCollectionIndex(
        probeFrame: probeFrame,
        candidates: frames
      )
    else {
      return nil
    }
    return candidates[matchedIndex]
  }

  private func clearIfCurrent(_ generation: UInt64) {
    if pendingRequest?.generation == generation {
      pendingRequest = nil
      isSettlingBottom = false
      isLanding = false
      pendingTask = nil
    }
  }
}

/// Says how far the finger that moves the thread is from where it went down, as the list's own pan
/// has it. That is the finger's way alone, whatever else moves the thread.
final class ThreadDrag: NSObject {
  var moved: ((_ y: CGFloat, _ began: Bool) -> Void)?
  var cancelled: (() -> Void)?
  private weak var pan: UIPanGestureRecognizer?

  fileprivate func follow(_ list: UICollectionView?) {
    let next = list?.panGestureRecognizer
    guard next !== pan else { return }
    pan?.removeTarget(self, action: #selector(panned))
    next?.addTarget(self, action: #selector(panned))
    pan = next
  }

  @objc private func panned(_ pan: UIPanGestureRecognizer) {
    if pan.state == .cancelled || pan.state == .failed {
      cancelled?()
      return
    }
    guard pan.state == .began || pan.state == .changed else { return }
    moved?(pan.translation(in: pan.view?.window).y, pan.state == .began)
  }
}

/// Non-interactive probe placed inside conversation `List` sentinel rows so `ThreadListScroller`
/// captures the exact ancestor `UICollectionView` backing this `SessionScreen` (never a sibling
/// sidebar `List` in split view).
struct ThreadListProbe: UIViewRepresentable {
  let scroller: ThreadListScroller

  func makeUIView(context: Context) -> ProbeView {
    let view = ProbeView()
    view.isUserInteractionEnabled = false
    view.backgroundColor = .clear
    view.scroller = scroller
    return view
  }

  func updateUIView(_ view: ProbeView, context: Context) {
    view.scroller = scroller
    view.attachIfPossible()
  }

  final class ProbeView: UIView {
    weak var scroller: ThreadListScroller?

    override func didMoveToSuperview() {
      super.didMoveToSuperview()
      attachIfPossible()
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      attachIfPossible()
    }

    func attachIfPossible() {
      guard let scroller else { return }
      var candidate = superview
      while let view = candidate {
        if let collectionView = view as? UICollectionView {
          scroller.attach(collectionView)
          return
        }
        candidate = view.superview
      }
    }
  }
}

/// 挂在会话 `List` 背景层的常驻非交互探测视图：即便顶部/底部哨兵行未入屏或 `List` 重建，
/// 也能通过窗口几何匹配可靠找回当前会话对应的 `UICollectionView`。
struct ThreadListContainerProbe: UIViewRepresentable {
  let scroller: ThreadListScroller

  func makeUIView(context: Context) -> ContainerProbeView {
    let view = ContainerProbeView()
    view.isUserInteractionEnabled = false
    view.backgroundColor = .clear
    view.scroller = scroller
    return view
  }

  func updateUIView(_ view: ContainerProbeView, context: Context) {
    view.scroller = scroller
    view.registerIfPossible()
  }

  final class ContainerProbeView: UIView {
    weak var scroller: ThreadListScroller?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      registerIfPossible()
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      registerIfPossible()
    }

    func registerIfPossible() {
      guard let scroller else { return }
      scroller.attachContainerProbe(self)
    }
  }
}
