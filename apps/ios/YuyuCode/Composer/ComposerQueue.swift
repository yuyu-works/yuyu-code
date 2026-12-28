import SwiftUI
import UIKit
import YuyuKit

/// Messages sent while a turn runs, stacked behind the upper edge of `ComposerTray` in the same
/// visual language as the desktop `QueueStack`.
///
/// - A single queued item never collapses: it stays compact at its natural height with inline
///   Send now, Edit, and Remove actions directly reachable.
/// - Multiple items fold into stacked peek cards (up to two 6pt edges peeking above the front card).
///   Tapping or swiping up fans them into a perspective stack with 44pt touch steps.
/// - Queues larger than the visible window fold extra items into top peek edges and scroll like a
///   periscope when dragged vertically, snapping to whole cards on release.
struct ComposerQueue: View {
  let model: SessionModel
  let queue: [QueuedPrompt]
  let paused: Bool
  let running: Bool
  @Binding var open: Bool
  /// Stable global top Y of the composer tray below this queue, used to choose visible card capacity
  /// without layout feedback loops.
  var composerTopY: CGFloat = 0
  /// Whether the composer field currently holds keyboard focus.
  var keyboardFocused: Bool = false
  /// Whether the queue sits directly above `ComposerTray` and can tuck behind its upper edge.
  var tuckedUnderTray: Bool = true
  var board: SessionBoardWork?
  var openBoard: (() -> Void)?

  private var hasWork: Bool { openBoard != nil && board?.hasWork == true }
  private var extraHeight: CGFloat { hasWork ? max(0, 44 - CGFloat(ComposerQueueStackLayout.topBarHeight)) : 0 }

  @State private var selected: String?
  @State private var scrollOffset: Double = 0
  @State private var dragStartOffset: Double?
  @State private var rowGesture = QueueRowGesture()
  @State private var swipeOffset: CGFloat = 0
  @State private var dragSession: QueueDragSession?
  @State private var recentlyMovedId: String?
  @State private var recentlyMovedTask: Task<Void, Never>?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme

  private var isDraggingStack: Bool { rowGesture.owner == .stack }

  private var isSingle: Bool { queue.count == 1 }
  private var effectiveOpen: Bool { !isSingle && open }
  private var isLiveConnected: Bool { model.host.state.isConnected && model.cachedAt == nil }
  private var lockedIds: Set<String> { model.lockedQueueItemIds }

  private var capacity: Int {
    ComposerQueueStackLayout.visibleCapacity(
      composerTopY: Double(composerTopY),
      keyboardFocused: keyboardFocused
    )
  }

  private var maxOffset: Double {
    ComposerQueueStackLayout.maxOffset(count: queue.count, capacity: capacity)
  }

  private var rise: CGFloat {
    CGFloat(ComposerQueueStackLayout.rise(count: queue.count, open: effectiveOpen, capacity: capacity))
  }

  private var showsTopBar: Bool {
    ComposerQueueStackLayout.showsTopBar(count: queue.count, open: effectiveOpen, paused: paused)
  }

  private var topBarReserve: CGFloat {
    showsTopBar
      ? extraHeight + CGFloat(ComposerQueueStackLayout.topBarHeight + ComposerQueueStackLayout.topBarSpacing) : 0
  }

  private var bottomTuck: CGFloat {
    tuckedUnderTray ? CGFloat(ComposerQueueStackLayout.tuckHeight) : 0
  }

  private var totalVisibleHeight: CGFloat {
    CGFloat(
      ComposerQueueStackLayout.totalVisibleHeight(
        count: queue.count,
        open: effectiveOpen,
        paused: paused,
        capacity: capacity
      )
    )
  }

  private var containerHeight: CGFloat {
    totalVisibleHeight + bottomTuck + extraHeight
  }

  private var frontIndex: Int {
    ComposerQueueStackLayout.frontIndex(scrollOffset: scrollOffset, count: queue.count)
  }

  private var effectiveFocusedId: String? {
    if let selected, queue.contains(where: { $0.id == selected }) {
      return selected
    }
    return queue.indices.contains(frontIndex) ? queue[frontIndex].id : queue.first?.id
  }

  private var settleAnimation: Animation? {
    reduceMotion ? nil : .snappy(duration: 0.24)
  }

  private var reorderAnimation: Animation? {
    reduceMotion ? nil : .snappy(duration: 0.22, extraBounce: 0.04)
  }

  var body: some View {
    ZStack(alignment: .top) {
      if showsTopBar {
        floatingTopBar
          .frame(height: CGFloat(ComposerQueueStackLayout.topBarHeight) + extraHeight)
          .padding(.horizontal, CGFloat(ComposerQueueStackLayout.horizontalMargin))
          .zIndex(200)
          .transition(.opacity)
      }

      cardDeck
    }
    .frame(maxWidth: .infinity)
    .frame(height: containerHeight, alignment: .top)
    .mask {
      if tuckedUnderTray {
        VStack(spacing: 0) {
          Color.black
          LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
            .frame(height: 8)
        }
      } else {
        Rectangle()
      }
    }
    .padding(.bottom, -bottomTuck)
    .animation(isDraggingStack ? nil : settleAnimation, value: effectiveOpen)
    .animation(isDraggingStack ? nil : settleAnimation, value: scrollOffset)
    .animation(settleAnimation, value: queue.count)
    .animation(dragSession == nil ? reorderAnimation : nil, value: queue.map(\.id))
    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: selected)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.22), value: recentlyMovedId)
    .onChange(of: queue.map(\.id)) { _, ids in
      if ids.count <= 1 {
        open = false
        scrollOffset = 0
        cancelRowGesture()
        clearRecentlyMoved()
      } else {
        scrollOffset = ComposerQueueStackLayout.clampedOffset(
          scrollOffset, count: ids.count, capacity: capacity)
        reconcileActiveDrag(ids: ids)
      }
      if let selected, !ids.contains(selected) {
        self.selected = nil
      }
      if let recentlyMovedId, !ids.contains(recentlyMovedId) {
        clearRecentlyMoved()
      }
    }
    .onChange(of: model.host.features) { _, _ in
      reconcileActiveDrag(ids: queue.map(\.id))
    }
    .onChange(of: lockedIds) { _, _ in
      reconcileActiveDrag(ids: queue.map(\.id))
    }
    .onChange(of: isLiveConnected) { _, live in
      if !live {
        cancelRowGesture()
      }
    }
    .onChange(of: model.id) { cancelRowGesture() }
    .onChange(of: capacity) { _, newCapacity in
      cancelRowGesture()
      scrollOffset = ComposerQueueStackLayout.clampedOffset(
        scrollOffset, count: queue.count, capacity: newCapacity)
    }
    .onChange(of: open) { _, isOpen in
      cancelRowGesture()
      if !isOpen {
        scrollOffset = 0
        clearRecentlyMoved()
      } else {
        selected = queue.first?.id
      }
    }
    .onDisappear {
      cancelRowGesture()
      clearRecentlyMoved()
    }
  }

  // MARK: Floating Top Control Bar

  /// Compact pill bar sitting above expanded cards (and above folded/single cards while paused)
  /// so pause status, scroll range, Resume, and Collapse never crowd queued message text.
  private var floatingTopBar: some View {
    HStack(spacing: 8) {
      HStack(spacing: 6) {
        if paused {
          pausedBadge
        }
        if effectiveOpen {
          if paused && hasWork {
            Text(verbatim: String(queue.count))
              .monospacedDigit()
              .accessibilityLabel(Text("\(queue.count) queued"))
          } else if queue.count > capacity && !paused {
            let start = min(queue.count, frontIndex + 1)
            let end = min(queue.count, start + capacity - 1)
            Text(verbatim: "\(start)–\(end) / \(queue.count)")
              .monospacedDigit()
          } else {
            Text("\(queue.count) queued")
              .monospacedDigit()
          }
        }
        if paused {
          Button {
            model.resumeQueue()
          } label: {
            // The word alone is too small to hit, so a press counts on 44 points around it: over the
            // badge's end and past the capsule, which stays as it is.
            Text("Resume")
              .fontWeight(.semibold)
              .foregroundStyle(Palette.control)
              .padding(.leading, 12)
              .padding(.trailing, 9)
              .frame(height: 44)
              .contentShape(Rectangle())
          }
          .buttonStyle(.asking)
          .padding(.leading, -12)
          .padding(.trailing, -9)
          .padding(.vertical, -10)
        }
      }
      .font(.system(size: 11.5, weight: .medium))
      .foregroundStyle(Palette.ink3)
      .padding(.leading, paused ? 4 : 9)
      .padding(.trailing, 9)
      .frame(height: 24)
      .background(Palette.app.opacity(0.92), in: Capsule())
      .overlay(Capsule().strokeBorder(Palette.lineSubtle, lineWidth: 0.5))
      .layoutPriority(1)

      if hasWork, let board, let openBoard {
        BoardWorkButton(work: board, compact: true, open: openBoard)
          .frame(maxWidth: .infinity, alignment: effectiveOpen ? .center : .trailing)
      } else {
        Spacer(minLength: 4)
      }

      if effectiveOpen {
        Button {
          collapseStack()
        } label: {
          HStack(spacing: 3) {
            if !hasWork || !paused { Text("Collapse") }
            Image(icon: .chevronDown).font(Typography.icon(11.5, .semibold))
          }
          .font(.system(size: 11.5, weight: .medium))
          .foregroundStyle(Palette.ink2)
          .padding(.horizontal, 10)
          .frame(height: 24)
          .background(Palette.card.opacity(0.95), in: Capsule())
          .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
          .shadow(color: .black.opacity(colorScheme == .dark ? 0.28 : 0.06), radius: 4, y: 1)
          .contentShape(Capsule().inset(by: -6))
        }
        .buttonStyle(.plain)
        .frame(minWidth: 44, minHeight: hasWork ? 44 : 24)
        .contentShape(Rectangle())
        .layoutPriority(1)
        .accessibilityLabel("Collapse")
      }
    }
    // Behind the buttons, so that the whole bar takes the swipe without cutting off what they take.
    .background { Color.clear.contentShape(Rectangle()) }
    .gesture(
      DragGesture(minimumDistance: 12).onEnded { drag in
        if effectiveOpen && drag.translation.height > 20 {
          collapseStack()
        }
      }
    )
  }

  private var pausedBadge: some View {
    HStack(spacing: 3) {
      Image(icon: .pause).font(Typography.icon(10))
      Text("Paused").font(.system(size: 11, weight: .semibold))
    }
    .foregroundStyle(Palette.warning)
    .padding(.horizontal, 6)
    .frame(height: 18)
    .background(Palette.warningTint, in: Capsule())
    .fixedSize()
  }

  // MARK: Stacked Card Deck

  /// Renders visible cards with continuous periscope placement anchored to the front card's top edge.
  private var cardDeck: some View {
    let baseTopY = topBarReserve + rise
    let focusedId = effectiveFocusedId
    let activeOffset = effectiveOpen ? scrollOffset : 0
    let activeDrag = effectiveOpen ? dragSession : nil
    let itemIds = queue.map(\.id)
    let visualPreviewIds: [String]? = activeDrag.map {
      QueueReorder.visualPreviewOrder(in: itemIds, draggingItemId: $0.itemId, targetMovableIndex: $0.targetIndex)
    }
    let visualSlotById: [String: Int] =
      visualPreviewIds.map { ids in
        Dictionary(uniqueKeysWithValues: ids.enumerated().map { ($0.element, $0.offset) })
      } ?? [:]
    let targetVisualIndex: Int? = activeDrag.flatMap { visualSlotById[$0.itemId] }

    return ZStack(alignment: .top) {
      if let targetVisualIndex {
        let targetPlacement = ComposerQueueStackLayout.placement(
          for: targetVisualIndex,
          count: queue.count,
          open: effectiveOpen,
          offset: activeOffset,
          capacity: capacity,
          tucked: tuckedUnderTray
        )
        if targetPlacement.isVisible {
          let targetShape = UnevenRoundedRectangle(
            topLeadingRadius: CGFloat(targetPlacement.topCornerRadius),
            bottomLeadingRadius: CGFloat(targetPlacement.bottomCornerRadius),
            bottomTrailingRadius: CGFloat(targetPlacement.bottomCornerRadius),
            topTrailingRadius: CGFloat(targetPlacement.topCornerRadius),
            style: .continuous
          )
          targetShape
            .fill(Palette.controlTint)
            .overlay(
              targetShape.strokeBorder(
                Palette.control.opacity(0.55),
                style: StrokeStyle(lineWidth: 1, dash: [5, 4])
              )
            )
            .padding(.horizontal, CGFloat(ComposerQueueStackLayout.horizontalMargin + targetPlacement.horizontalInset))
            .frame(maxWidth: .infinity)
            .frame(height: CGFloat(targetPlacement.height))
            .offset(y: baseTopY + CGFloat(targetPlacement.offsetY))
            .zIndex(targetPlacement.zIndex - 0.5)
            .allowsHitTesting(false)
            .animation(reorderAnimation, value: targetVisualIndex)
        }
      }

      ForEach(Array(queue.enumerated()), id: \.element.id) { index, item in
        let isDraggingThis = activeDrag?.itemId == item.id
        let displayIndex = visualSlotById[item.id] ?? index
        let basePlacement = ComposerQueueStackLayout.placement(
          for: isDraggingThis ? index : displayIndex,
          count: queue.count,
          open: effectiveOpen,
          offset: activeOffset,
          capacity: capacity,
          tucked: tuckedUnderTray
        )
        let placement =
          isDraggingThis
          ? ComposerQueueCardPlacement(
            offsetY: basePlacement.offsetY,
            depth: 0,
            horizontalInset: 0,
            height: ComposerQueueStackLayout.rowHeight,
            bottomPadding: ComposerQueueStackLayout.rowHeight - ComposerQueueStackLayout.rowStep,
            topCornerRadius: 13,
            bottomCornerRadius: 13,
            contentOpacity: 1,
            cardOpacity: 1,
            zIndex: 180,
            isInteractive: true,
            isVisible: true
          )
          : basePlacement
        // Keep the source recognizer alive when a long scroll takes its card out of view.
        let ownsTouch = rowGesture.itemId == item.id
        if placement.isVisible || ownsTouch {
          let isFocused = effectiveOpen && item.id == focusedId && placement.isInteractive
          let showActions = isSingle || isFocused
          let showFoldedCount = !isSingle && !effectiveOpen && index == 0

          let isPendingConfirmation = item.isOptimisticPending
          let isItemLocked = lockedIds.contains(item.id)
          let canReorderCard =
            effectiveOpen && isLiveConnected && !isPendingConfirmation && !isItemLocked
            && QueueReorder.canReorderItem(
              item.id, in: itemIds, features: model.host.features, lockedItemIds: lockedIds
            )
          let cardOffsetY: CGFloat =
            isDraggingThis
            ? baseTopY
              + clampedDragOffsetY(startOffsetY: basePlacement.offsetY, translationY: activeDrag?.translationY ?? 0)
            : baseTopY + CGFloat(placement.offsetY)

          QueueStackCard(
            number: (isDraggingThis ? (targetVisualIndex ?? index) : displayIndex) + 1,
            item: item,
            host: model.host,
            totalCount: queue.count,
            placement: placement,
            isOpenStack: effectiveOpen,
            isFocused: isFocused,
            showActions: showActions,
            showFoldedCount: showFoldedCount,
            canSendNow: running && (item.isSendable || (isPendingConfirmation && !item.content.isEmpty)),
            isPendingConfirmation: isPendingConfirmation,
            sendingNow: model.isSendingQueuedNow,
            editingQueued: model.isEditingQueued || model.rewinding || model.puttingBack,
            canReorder: canReorderCard,
            canMoveUp: canReorderCard
              && QueueReorder.plan(
                .moveUp, for: item.id, in: itemIds, features: model.host.features, lockedItemIds: lockedIds
              ) != nil,
            canMoveDown: canReorderCard
              && QueueReorder.plan(
                .moveDown, for: item.id, in: itemIds, features: model.host.features, lockedItemIds: lockedIds
              ) != nil,
            canMoveToFront: canReorderCard
              && QueueReorder.plan(
                .moveToFront, for: item.id, in: itemIds, features: model.host.features, lockedItemIds: lockedIds
              ) != nil,
            isDraggingReorder: isDraggingThis,
            isRecentlyMoved: !isDraggingThis && recentlyMovedId == item.id,
            swipeOffset: ownsTouch ? swipeOffset : 0,
            interacting: rowGesture.owner != nil,
            onTap: {
              guard rowGesture.owner == nil else { return }
              if !effectiveOpen && !isSingle {
                expandStack()
              } else if effectiveOpen {
                selected = item.id
              }
            },
            sendNow: { model.sendNow(item.id) },
            edit: { model.edit(item) },
            remove: { await model.unqueue(item.id) },
            onReorder: { action in
              performReorder(action, itemId: item.id)
            },
            gestures: QueueRowHandlers(
              begin: { start, delta in
                beginRowGesture(
                  start, itemId: item.id, delta: delta, canReorder: canReorderCard,
                  canRemove: !isPendingConfirmation && !showFoldedCount && !isItemLocked
                )
              },
              changed: updateRowGesture,
              ended: endRowGesture
            )
          )
          .padding(.horizontal, CGFloat(ComposerQueueStackLayout.horizontalMargin + placement.horizontalInset))
          .offset(y: cardOffsetY)
          .opacity(placement.cardOpacity)
          .zIndex(placement.zIndex)
          .allowsHitTesting(placement.isInteractive || ownsTouch)
          .animation(isDraggingThis ? nil : reorderAnimation, value: displayIndex)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
  }

  private func beginRowGesture(
    _ start: QueueRowGesture.Start, itemId: String, delta: CGPoint, canReorder: Bool, canRemove: Bool
  ) -> UInt64? {
    guard
      let token = rowGesture.begin(
        start, itemId: itemId, dx: delta.x, dy: delta.y, canReorder: canReorder, canRemove: canRemove
      )
    else { return nil }
    if rowGesture.owner == .reorder {
      guard effectiveOpen, isLiveConnected,
        let drag = QueueDragSession.begin(
          itemId: itemId, in: queue.map(\.id), features: model.host.features, lockedItemIds: lockedIds)
      else {
        rowGesture.cancel()
        return nil
      }
      dragSession = drag
      UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }
    updateRowGesture(token, delta)
    return token
  }

  private func updateRowGesture(_ token: UInt64, _ delta: CGPoint) {
    switch rowGesture.update(token: token, dx: delta.x, dy: delta.y) {
    case .reorder:
      guard effectiveOpen, isLiveConnected, let active = dragSession,
        let result = active.updated(translationY: delta.y, in: queue.map(\.id), lockedItemIds: lockedIds)
      else {
        cancelRowGesture()
        return
      }
      dragSession = result.session
      if result.targetChanged { UISelectionFeedbackGenerator().selectionChanged() }
    case .stack:
      scrollStack(translationY: delta.y)
    case .swipe:
      swipeOffset = min(0, delta.x)
    case .pending, nil: break
    }
  }

  private func scrollStack(translationY: CGFloat) {
    guard effectiveOpen, maxOffset > 0 else { return }
    let start = dragStartOffset ?? scrollOffset
    if dragStartOffset == nil { dragStartOffset = start }
    let raw = start + translationY / ComposerQueueStackLayout.dragTravelPerRow
    scrollOffset = ComposerQueueStackLayout.rubberBandOffset(raw: raw, maxOffset: maxOffset)
  }

  private func endRowGesture(_ token: UInt64, _ delta: CGPoint, _ velocityY: CGFloat, _ cancelled: Bool) {
    guard rowGesture.owns(token), let itemId = rowGesture.itemId else { return }
    guard !cancelled else {
      cancelRowGesture()
      return
    }
    let finish = rowGesture.finish(token: token, dx: delta.x, dy: delta.y)
    switch finish {
    case .drop:
      handleReorderDragEnded(translationY: delta.y)
    case .remove:
      withAnimation(settleAnimation) { swipeOffset = 0 }
      guard !lockedIds.contains(itemId), queue.contains(where: { $0.id == itemId && !$0.isOptimisticPending }) else {
        return
      }
      Task { await model.unqueue(itemId) }
    case .stack:
      if !effectiveOpen && !isSingle && delta.y < -14 {
        expandStack()
      } else if effectiveOpen && maxOffset == 0 && delta.y > 24 {
        collapseStack()
      } else {
        scrollStack(translationY: delta.y)
        settleScroll(velocityY: velocityY)
      }
    case nil:
      cancelRowGesture()
    }
  }

  private func settleScroll(velocityY: CGFloat) {
    guard dragStartOffset != nil else { return }
    dragStartOffset = nil
    let snapped = ComposerQueueStackLayout.snappedOffset(
      current: scrollOffset,
      predictedDeltaRows: velocityY * 0.15 / ComposerQueueStackLayout.dragTravelPerRow,
      count: queue.count,
      capacity: capacity
    )
    withAnimation(settleAnimation) { scrollOffset = snapped }
    syncFocusAfterScroll(to: snapped)
  }

  private func expandStack() {
    withAnimation(settleAnimation) {
      scrollOffset = 0
      selected = queue.first?.id
      open = true
    }
  }

  private func collapseStack() {
    withAnimation(settleAnimation) {
      scrollOffset = 0
      open = false
    }
  }

  private func syncFocusAfterScroll(to offset: Double) {
    let front = min(queue.count - 1, max(0, Int(offset.rounded())))
    let visibleRange = front..<min(queue.count, front + capacity)
    if let selected, let idx = queue.firstIndex(where: { $0.id == selected }), visibleRange.contains(idx) {
      return
    }
    if queue.indices.contains(front) {
      selected = queue[front].id
    }
  }

  private func clampedDragOffsetY(startOffsetY: Double, translationY: Double) -> CGFloat {
    let minY = -Double(rise) - 10
    let maxY = 10.0
    return CGFloat(min(max(startOffsetY + translationY, minY), maxY))
  }

  private func cancelRowGesture() {
    rowGesture.cancel()
    settleScroll(velocityY: 0)
    withAnimation(reorderAnimation) {
      dragSession = nil
      swipeOffset = 0
    }
  }

  private func reconcileActiveDrag(ids: [String]) {
    guard let active = dragSession else {
      if let itemId = rowGesture.itemId, !ids.contains(itemId) || lockedIds.contains(itemId) {
        cancelRowGesture()
      }
      return
    }
    guard effectiveOpen, isLiveConnected,
      let next = active.reconciled(with: ids, features: model.host.features, lockedItemIds: lockedIds)
    else {
      cancelRowGesture()
      return
    }
    dragSession = next
  }

  private func clearRecentlyMoved(ifMatching itemId: String? = nil) {
    if let itemId, recentlyMovedId != itemId { return }
    recentlyMovedTask?.cancel()
    recentlyMovedTask = nil
    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
      recentlyMovedId = nil
    }
  }

  private func flashMovedHighlight(for itemId: String) {
    recentlyMovedTask?.cancel()
    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
      recentlyMovedId = itemId
    }
    recentlyMovedTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(900))
      guard !Task.isCancelled else { return }
      withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) {
        if recentlyMovedId == itemId {
          recentlyMovedId = nil
        }
      }
    }
  }

  private func handleReorderDragEnded(translationY: CGFloat) {
    let active = dragSession?.ending(translationY: translationY)
    withAnimation(reorderAnimation) { dragSession = nil }
    guard let active, effectiveOpen, isLiveConnected else { return }
    if let committed = model.moveQueued(
      from: active,
      onRevert: {
        clearRecentlyMoved(ifMatching: active.itemId)
      })
    {
      announceMoved(committed)
    } else {
      UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.6)
    }
  }

  private func performReorder(_ action: QueueReorderAction, itemId: String) {
    guard rowGesture.owner == nil, effectiveOpen, isLiveConnected else { return }
    guard
      let plan = model.moveQueued(
        itemId, action: action,
        onRevert: {
          clearRecentlyMoved(ifMatching: itemId)
        })
    else { return }
    announceMoved(plan)
  }

  private func announceMoved(_ plan: QueueMovePlan) {
    selected = plan.itemId
    revealIndex(plan.destinationIndex)
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    flashMovedHighlight(for: plan.itemId)
    let announcement = String(
      localized: "Moved to position \(plan.position)",
      table: "Yuyu"
    )
    AccessibilityNotification.Announcement(announcement).post()
  }

  private func revealIndex(_ index: Int) {
    guard maxOffset > 0 else { return }
    let currentFront = frontIndex
    if index < currentFront {
      withAnimation(settleAnimation) {
        scrollOffset = ComposerQueueStackLayout.clampedOffset(
          Double(index), count: queue.count, capacity: capacity
        )
      }
    } else if index >= currentFront + capacity {
      withAnimation(settleAnimation) {
        scrollOffset = ComposerQueueStackLayout.clampedOffset(
          Double(index - capacity + 1), count: queue.count, capacity: capacity
        )
      }
    }
  }
}

private struct QueueRowHandlers {
  let begin: (QueueRowGesture.Start, CGPoint) -> UInt64?
  let changed: (UInt64, CGPoint) -> Void
  let ended: (UInt64, CGPoint, CGFloat, Bool) -> Void
}

/// A stationary touch lifts the message. A pan that starts first scrolls or swipes,
/// except on the grip where it lifts immediately. Neither recognizer covers the controls.
private struct QueueRowRecognizer: UIGestureRecognizerRepresentable {
  let start: QueueRowGesture.Start
  let handlers: QueueRowHandlers
  var enabled = true

  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    var token: UInt64?
    var origin = CGPoint.zero
    weak var touch: UITouch?

    // A fast pan can begin and end with zero UIKit translation and no changed event.
    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
      guard recognizer.numberOfTouches == 0 else { return false }
      self.touch = touch
      origin = touch.location(in: nil)
      return true
    }
  }

  func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

  func makeUIGestureRecognizer(context: Context) -> UIGestureRecognizer {
    if start == .hold {
      let press = UILongPressGestureRecognizer()
      press.minimumPressDuration = 0.25
      press.allowableMovement = 8
      press.isEnabled = enabled
      return press
    }
    let pan = UIPanGestureRecognizer()
    pan.maximumNumberOfTouches = 1
    pan.delegate = context.coordinator
    return pan
  }

  func updateUIGestureRecognizer(_ recognizer: UIGestureRecognizer, context: Context) {
    if recognizer.isEnabled != enabled { recognizer.isEnabled = enabled }
  }

  func handleUIGestureRecognizerAction(_ recognizer: UIGestureRecognizer, context: Context) {
    let coordinator = context.coordinator
    // The card moves with the finger. Use window coordinates to avoid feeding its offset back.
    let point = coordinator.touch?.location(in: nil) ?? recognizer.location(in: nil)
    if recognizer.state == .began && coordinator.touch == nil { coordinator.origin = point }
    let pan = recognizer as? UIPanGestureRecognizer
    let delta = CGPoint(x: point.x - coordinator.origin.x, y: point.y - coordinator.origin.y)
    switch recognizer.state {
    case .began:
      coordinator.token = handlers.begin(start, delta)
    case .changed:
      if let token = coordinator.token { handlers.changed(token, delta) }
    case .ended, .cancelled, .failed:
      guard let token = coordinator.token else { return }
      coordinator.token = nil
      handlers.ended(token, delta, pan?.velocity(in: nil).y ?? 0, recognizer.state != .ended)
    default: break
    }
  }
}

/// Renders a resolved `QueuedPromptSnippet` with localized fallbacks for comment-only,
/// attachment-only, or empty items.
private struct QueueSnippetText: View {
  let snippet: QueuedPromptSnippet

  var body: some View {
    switch snippet {
    case .text(let value):
      Text(verbatim: value)
    case .comments(let count):
      Text("^[\(count) comment](inflect: true)")
    case .attachments(let count):
      Text("^[\(count) attachment](inflect: true)")
    case .empty:
      Text("Queued message")
    }
  }
}

/// A single stacked queue card whose shape, tint, and inline controls adapt smoothly between the
/// tucked front tab and an expanded periscope row. A horizontal swipe left removes the item.
private struct QueueStackCard: View {
  let number: Int
  let item: QueuedPrompt
  let host: HostModel
  let totalCount: Int
  let placement: ComposerQueueCardPlacement
  let isOpenStack: Bool
  let isFocused: Bool
  let showActions: Bool
  let showFoldedCount: Bool
  let canSendNow: Bool
  let isPendingConfirmation: Bool
  let sendingNow: Bool
  let editingQueued: Bool
  let canReorder: Bool
  let canMoveUp: Bool
  let canMoveDown: Bool
  let canMoveToFront: Bool
  let isDraggingReorder: Bool
  let isRecentlyMoved: Bool
  let swipeOffset: CGFloat
  let interacting: Bool
  let onTap: () -> Void
  let sendNow: () -> Void
  let edit: () -> Void
  let remove: () async -> Void
  let onReorder: (QueueReorderAction) -> Void
  let gestures: QueueRowHandlers

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var cardShape: UnevenRoundedRectangle {
    UnevenRoundedRectangle(
      topLeadingRadius: CGFloat(placement.topCornerRadius),
      bottomLeadingRadius: CGFloat(placement.bottomCornerRadius),
      bottomTrailingRadius: CGFloat(placement.bottomCornerRadius),
      topTrailingRadius: CGFloat(placement.topCornerRadius),
      style: .continuous
    )
  }

  private var cardFill: Color {
    if isDraggingReorder || isFocused || isRecentlyMoved {
      return Palette.queueFocused
    }
    let mixFraction = min(placement.depth, 3.0) * 0.20
    return Palette.queueFront.mix(with: Palette.app, by: mixFraction)
  }

  private var borderColor: Color {
    if isDraggingReorder { return Palette.control }
    if isRecentlyMoved { return Palette.control.opacity(0.65) }
    return isFocused ? Palette.lineStrong : Palette.line
  }

  private var borderLineWidth: CGFloat {
    if isDraggingReorder { return 1.25 }
    if isRecentlyMoved { return 1.0 }
    return 0.5
  }

  private var shadowOpacity: Double {
    let dark = colorScheme == .dark
    if isDraggingReorder { return dark ? 0.56 : 0.16 }
    if isFocused { return dark ? 0.44 : 0.08 }
    if isOpenStack { return dark ? 0.34 : 0.05 }
    return 0
  }

  private var message: some View {
    HStack(spacing: canReorder ? 6 : 8) {
      Text(number, format: .number)
        .font(.system(size: 11, weight: .semibold).monospacedDigit())
        .foregroundStyle((isFocused || isDraggingReorder) ? Palette.primaryInk : Palette.ink3)
        .frame(width: 18, height: 18)
        .background(
          (isFocused || isDraggingReorder) ? Palette.primaryBg : Palette.card,
          in: RoundedRectangle(cornerRadius: 6, style: .continuous)
        )
        .overlay {
          if !isFocused && !isDraggingReorder {
            RoundedRectangle(cornerRadius: 6, style: .continuous)
              .strokeBorder(Palette.lineStrong, lineWidth: 0.5)
          }
        }

      VStack(alignment: .leading, spacing: 1) {
        QueueSnippetText(snippet: item.previewSnippet)
          .font(.system(size: 14))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          .truncationMode(.tail)

        // Show origin metadata for comments, Kettu notices, remote devices, and other sessions.
        if let comments = item.comments {
          Text("\(comments.count) comments on passages")
            .font(.caption2)
            .foregroundStyle(.tertiary)
            .lineLimit(1)
        } else if item.kettu == true {
          Text("From Kettu")
            .font(.caption2)
            .foregroundStyle(.tertiary)
            .lineLimit(1)
        } else if item.from == nil, let device = item.device, device.name != host.deviceName {
          Text("From \(Text(verbatim: device.name).foregroundStyle(.secondary))")
            .font(.caption2)
            .foregroundStyle(.tertiary)
            .lineLimit(1)
        }
        if let from = item.from {
          HStack(spacing: 4) {
            let sender = host.summary(from.sessionId)
            if let sender { AgentMark(sender.agentId, size: 10) }
            if let title = sender?.title ?? from.title {
              Text("From \(Text(verbatim: title).foregroundStyle(.secondary))").lineLimit(1)
            } else {
              Text("From another session")
            }
          }
          .font(.caption2)
          .foregroundStyle(.tertiary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if showFoldedCount {
        HStack(spacing: 3) {
          Text("\(totalCount) queued")
            .font(.system(size: 12, weight: .medium))
            .monospacedDigit()
          Image(icon: .chevronUp)
            .font(Typography.icon(12, .semibold))
        }
        .foregroundStyle(Palette.ink3)
        .fixedSize()
      }
    }
    .padding(.leading, canReorder ? 0 : 10)
    .padding(.trailing, showActions ? 6 : 11)
    .padding(.bottom, CGFloat(placement.bottomPadding))
    .frame(maxWidth: .infinity)
    .frame(height: CGFloat(placement.height))
    .contentShape(Rectangle())
    .gesture(QueueRowRecognizer(start: .pan, handlers: gestures))
  }

  var body: some View {
    let contentAlpha = (isFocused || isDraggingReorder || isRecentlyMoved) ? 1.0 : placement.contentOpacity
    HStack(spacing: 0) {
      HStack(spacing: 0) {
        if canReorder {
          Image(icon: .drag)
            .font(Typography.icon(15))
            .foregroundStyle(isDraggingReorder ? Palette.control : (isFocused ? Palette.ink2 : Palette.ink3))
            .frame(width: 24, height: 44)
            .padding(.leading, 4)
            .padding(.trailing, 6)
            .padding(.bottom, CGFloat(placement.bottomPadding))
            .frame(height: CGFloat(placement.height))
            .contentShape(Rectangle())
            .gesture(QueueRowRecognizer(start: .handle, handlers: gestures))
            .accessibilityHidden(true)
        }
        message
      }
      .contentShape(Rectangle())
      .gesture(QueueRowRecognizer(start: .hold, handlers: gestures, enabled: canReorder))
      .onTapGesture(perform: onTap)

      if showActions {
        HStack(spacing: 0) {
          if canSendNow {
            action(.send, label: "Send now", primary: true, disabled: sendingNow || isPendingConfirmation, run: sendNow)
          }
          action(.edit, label: "Edit", disabled: editingQueued || isPendingConfirmation, run: edit)
          if canReorder {
            Menu {
              reorderMenuItems
              Divider()
              if canSendNow {
                Button(action: sendNow) {
                  Label("Send now", image: .send)
                }
                .disabled(sendingNow)
              }
              Button(action: edit) {
                Label("Edit", image: .edit)
              }
              .disabled(editingQueued)
              Button(role: .destructive) {
                Task { await remove() }
              } label: {
                Label("Remove", image: .close)
              }
            } label: {
              AskingIcon { Image(icon: .more).font(Typography.icon(15)) }
                .foregroundStyle(Palette.ink2)
                .frame(width: 36, height: 44)
                .contentShape(Rectangle())
            }
            .menuOrder(.fixed)
            .accessibilityLabel("More")
          }
          action(.close, label: "Remove", disabled: isPendingConfirmation) { Task { await remove() } }
        }
        .padding(.bottom, CGFloat(placement.bottomPadding))
        .padding(.trailing, 2)
        .disabled(interacting)
      }
    }
    .opacity(contentAlpha)
    .frame(maxWidth: .infinity)
    .frame(height: CGFloat(placement.height), alignment: .center)
    .background {
      cardShape
        .fill(cardFill)
        .overlay {
          if isRecentlyMoved {
            cardShape.fill(Palette.controlTint)
          }
        }
        .shadow(
          color: .black.opacity(shadowOpacity),
          radius: isDraggingReorder ? 12 : (isFocused ? 8 : 4),
          y: isDraggingReorder ? 6 : (isFocused ? 3 : 1)
        )
    }
    .overlay(cardShape.strokeBorder(borderColor, lineWidth: borderLineWidth))
    .scaleEffect(isDraggingReorder && !reduceMotion ? 1.02 : 1.0)
    .contentShape(cardShape)
    .offset(x: swipeOffset)
    .accessibilityElement(children: showFoldedCount ? .combine : .contain)
    .accessibilityHint(showFoldedCount ? Text("Expands the queued messages") : Text(verbatim: ""))
    .accessibilityActions {
      if !isPendingConfirmation {
        Button("Remove") {
          Task { await remove() }
        }
      }
      if canReorder {
        if canMoveUp {
          Button {
            onReorder(.moveUp)
          } label: {
            Text("Move up", tableName: "Yuyu")
          }
        }
        if canMoveDown {
          Button {
            onReorder(.moveDown)
          } label: {
            Text("Move down", tableName: "Yuyu")
          }
        }
        if canMoveToFront {
          Button {
            onReorder(.moveToFront)
          } label: {
            Text("Move to front", tableName: "Yuyu")
          }
        }
      }
    }
  }

  @ViewBuilder
  private var reorderMenuItems: some View {
    Button {
      onReorder(.moveUp)
    } label: {
      Label {
        Text("Move up", tableName: "Yuyu")
      } icon: {
        Image(icon: .arrowUp)
      }
    }
    .disabled(!canMoveUp)

    Button {
      onReorder(.moveDown)
    } label: {
      Label {
        Text("Move down", tableName: "Yuyu")
      } icon: {
        Image(icon: .arrowDown)
      }
    }
    .disabled(!canMoveDown)

    Button {
      onReorder(.moveToFront)
    } label: {
      Label {
        Text("Move to front", tableName: "Yuyu")
      } icon: {
        Image(systemName: "arrow.up.to.line")
      }
    }
    .disabled(!canMoveToFront)
  }

  private func action(
    _ icon: ImageResource,
    label: LocalizedStringKey,
    primary: Bool = false,
    disabled: Bool = false,
    run: @escaping () -> Void
  ) -> some View {
    Button(action: run) {
      AskingIcon { Image(icon: icon).font(Typography.icon(15)) }
        .foregroundStyle(primary ? Palette.primaryInk : Palette.ink2)
        .loadingInk(primary ? Palette.primaryInk : Palette.ink2)
        .frame(width: 28, height: 28)
        .background(primary ? Palette.primaryBg : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .frame(width: 36, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.asking)
    .disabled(disabled)
    .opacity(disabled ? 0.45 : 1)
    .accessibilityLabel(Text(label))
  }
}

/// Messages the computer has not taken: those written while it is being reached again, each
/// removable, which go in order once it is back, and those on their way. A switch of agent
/// waits for the current turn to finish.
struct HeldMessages: View {
  let model: SessionModel

  var body: some View {
    ComposerTab {
      VStack(alignment: .leading, spacing: 4) {
        ForEach(model.unconfirmed) { message in
          HStack(spacing: 8) {
            Image(icon: .clock).font(Typography.icon(14)).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 1) {
              Text(verbatim: message.text.isEmpty ? (message.comments.first?.note ?? "") : message.text)
                .font(.system(size: 14.5)).foregroundStyle(Palette.ink).lineLimit(1)
              (model.host.state.isConnected ? Text("Checking whether it arrived") : Text("Checks when it is back"))
                .font(.caption).foregroundStyle(.tertiary)
            }
            Spacer(minLength: 4)
            Button {
              withAnimation(.easeOut(duration: 0.18)) { model.putBackUnconfirmed(message) }
            } label: {
              Image(icon: .undo).font(Typography.icon(14)).foregroundStyle(Palette.ink3)
                .frame(width: 30, height: 30).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Put back in the message box")
          }
        }
        ForEach(model.heldCards) { message in
          HStack(spacing: 8) {
            Group {
              if message.isSending {
                ProgressView().controlSize(.mini)
              } else {
                Image(icon: .clock).font(Typography.icon(14)).foregroundStyle(.secondary)
              }
            }
            .frame(width: 16)
            VStack(alignment: .leading, spacing: 1) {
              Text(verbatim: message.text.isEmpty ? (message.comments.first?.note ?? "") : message.text)
                .font(.system(size: 14.5)).foregroundStyle(Palette.ink).lineLimit(1)
              what(message).font(.caption).foregroundStyle(.tertiary)
            }
            Spacer(minLength: 4)
            if message.isWaiting {
              Button {
                withAnimation(.easeOut(duration: 0.18)) { model.removeHeld(message) }
              } label: {
                Image(icon: .close).font(Typography.icon(14)).foregroundStyle(Palette.ink3)
                  .frame(width: 30, height: 30).contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .accessibilityLabel("Remove")
            }
          }
          .frame(minHeight: 30)
        }
      }
    }
  }

  private func what(_ message: HeldMessage) -> Text {
    if message.isSending { return Text("Sending…") }
    guard let agent = message.switchTo?.agentId else { return Text("Sends when it is back") }
    if model.host.state.isConnected {
      return Text("Goes to \(model.host.agentName(agent)) after this turn")
    }
    return Text("Goes to \(model.host.agentName(agent)) when it is back", tableName: "Yuyu")
  }
}
