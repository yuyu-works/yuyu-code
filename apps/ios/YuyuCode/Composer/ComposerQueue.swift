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

  @State private var selected: String?
  @State private var scrollOffset: Double = 0
  @State private var dragStartOffset: Double?
  @State private var isDraggingStack = false
  @State private var stackGestureLatch = QueueStackGestureLatch()
  @State private var dragSession: QueueDragSession?
  @State private var activeDragGeneration: UInt64 = 0
  @State private var recentlyMovedId: String?
  @State private var recentlyMovedTask: Task<Void, Never>?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme

  private static let deckCoordinateSpace = "composer-queue-deck"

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
    showsTopBar ? CGFloat(ComposerQueueStackLayout.topBarHeight + ComposerQueueStackLayout.topBarSpacing) : 0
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
    totalVisibleHeight + bottomTuck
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
          .frame(height: CGFloat(ComposerQueueStackLayout.topBarHeight))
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
        cancelReorderDrag()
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
        cancelReorderDrag()
      }
    }
    .onChange(of: capacity) { _, newCapacity in
      scrollOffset = ComposerQueueStackLayout.clampedOffset(
        scrollOffset, count: queue.count, capacity: newCapacity)
    }
    .onChange(of: open) { _, isOpen in
      if !isOpen {
        scrollOffset = 0
        dragStartOffset = nil
        isDraggingStack = false
        cancelReorderDrag()
        clearRecentlyMoved()
      } else {
        selected = queue.first?.id
      }
    }
    .onDisappear {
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
          if queue.count > capacity && !paused {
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

      Spacer(minLength: 4)

      if effectiveOpen {
        Button {
          collapseStack()
        } label: {
          HStack(spacing: 3) {
            Text("Collapse")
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
        if placement.isVisible {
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
            ? baseTopY + clampedDragOffsetY(startOffsetY: basePlacement.offsetY, translationY: activeDrag?.translationY ?? 0)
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
            activeDragGeneration: activeDragGeneration,
            deckCoordinateSpace: Self.deckCoordinateSpace,
            onTap: {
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
            onReorderDragChanged: { translationY in
              handleReorderDragChanged(itemId: item.id, translationY: translationY)
            },
            onReorderDragEnded: {
              handleReorderDragEnded()
            },
            onReorderDragDeactivated: { generation in
              handleReorderDragDeactivated(itemId: item.id, generation: generation)
            }
          )
          .padding(.horizontal, CGFloat(ComposerQueueStackLayout.horizontalMargin + placement.horizontalInset))
          .offset(y: cardOffsetY)
          .opacity(placement.cardOpacity)
          .zIndex(placement.zIndex)
          .allowsHitTesting(placement.isInteractive)
          .animation(isDraggingThis ? nil : reorderAnimation, value: displayIndex)
        }
      }
    }
    .coordinateSpace(name: Self.deckCoordinateSpace)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .simultaneousGesture(verticalStackDragGesture)
  }

  /// Handles upward swipe-to-expand while folded, periscope vertical scrolling when expanded with
  /// overflow items, and downward swipe-to-collapse when all items already fit.
  private var verticalStackDragGesture: some Gesture {
    DragGesture(minimumDistance: 10)
      .onChanged { drag in
        guard !isSingle else { return }
        guard stackGestureLatch.beginOrContinueStackDrag(reorderActive: dragSession != nil) else { return }
        let dx = drag.translation.width
        let dy = drag.translation.height
        // Yield horizontal drags to per-card swipe-to-remove.
        guard abs(dy) > abs(dx) * 1.25 else { return }

        if effectiveOpen && maxOffset > 0 {
          if dragStartOffset == nil {
            dragStartOffset = scrollOffset
            isDraggingStack = true
          }
          let start = dragStartOffset ?? scrollOffset
          let raw = start + Double(dy) / ComposerQueueStackLayout.dragTravelPerRow
          scrollOffset = ComposerQueueStackLayout.rubberBandOffset(raw: raw, maxOffset: maxOffset)
        }
      }
      .onEnded { drag in
        let wasDraggingStack = isDraggingStack
        let ownsTouch = stackGestureLatch.finishStackDrag(reorderActive: dragSession != nil)
        defer {
          dragStartOffset = nil
          isDraggingStack = false
        }
        guard !isSingle, ownsTouch else { return }
        let dx = drag.translation.width
        let dy = drag.translation.height
        guard abs(dy) > abs(dx) * 1.25 else { return }

        if !effectiveOpen {
          if dy < -14 {
            expandStack()
          }
          return
        }

        if maxOffset == 0 {
          if dy > 24 {
            collapseStack()
          }
          return
        }

        guard wasDraggingStack else { return }

        let predictedExtra =
          Double(drag.predictedEndTranslation.height - dy) / ComposerQueueStackLayout.dragTravelPerRow
        let snapped = ComposerQueueStackLayout.snappedOffset(
          current: scrollOffset,
          predictedDeltaRows: predictedExtra * 0.45,
          count: queue.count,
          capacity: capacity
        )
        withAnimation(settleAnimation) {
          scrollOffset = snapped
        }
        syncFocusAfterScroll(to: snapped)
      }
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

  private func cancelReorderDrag() {
    dragSession = nil
  }

  private func reconcileActiveDrag(ids: [String]) {
    guard let active = dragSession else { return }
    let generation = activeDragGeneration
    guard isLiveConnected else {
      cancelReorderDrag()
      releaseReorderClaimAfterMidDragCancel(generation: generation)
      return
    }
    let next = active.reconciled(with: ids, features: model.host.features, lockedItemIds: lockedIds)
    dragSession = next
    if next == nil {
      releaseReorderClaimAfterMidDragCancel(generation: generation)
    }
  }

  private func releaseReorderClaimAfterMidDragCancel(generation: UInt64) {
    Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(400))
      stackGestureLatch.releaseReorderClaimIfIdle(generation: generation, reorderActive: dragSession != nil)
    }
  }

  private func releaseReorderClaimDeferred(generation: UInt64) {
    Task { @MainActor in
      stackGestureLatch.releaseReorderClaimIfIdle(generation: generation, reorderActive: dragSession != nil)
    }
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

  private func handleReorderDragChanged(itemId: String, translationY: CGFloat) {
    guard effectiveOpen, isLiveConnected else { return }
    let ids = queue.map(\.id)
    if dragSession == nil {
      guard let started = QueueDragSession.begin(
        itemId: itemId, in: ids, features: model.host.features, lockedItemIds: lockedIds
      ) else {
        return
      }
      activeDragGeneration = stackGestureLatch.claimForReorder()
      dragSession = started
      selected = itemId
      UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }
    guard let active = dragSession, active.itemId == itemId else { return }
    guard let result = active.updated(translationY: Double(translationY), in: ids, lockedItemIds: lockedIds) else {
      withAnimation(reorderAnimation) {
        cancelReorderDrag()
      }
      return
    }
    dragSession = result.session
    if result.targetChanged {
      UISelectionFeedbackGenerator().selectionChanged()
    }
  }

  private func handleReorderDragEnded() {
    let generation = activeDragGeneration
    guard let active = dragSession else {
      releaseReorderClaimDeferred(generation: generation)
      return
    }
    withAnimation(reorderAnimation) {
      cancelReorderDrag()
    }
    releaseReorderClaimDeferred(generation: generation)
    if let committed = model.moveQueued(from: active, onRevert: {
      clearRecentlyMoved(ifMatching: active.itemId)
    }) {
      announceMoved(committed)
    } else {
      UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.6)
    }
  }

  private func handleReorderDragDeactivated(itemId: String, generation: UInt64) {
    if dragSession?.itemId == itemId && activeDragGeneration == generation {
      withAnimation(reorderAnimation) {
        cancelReorderDrag()
      }
    }
    releaseReorderClaimDeferred(generation: generation)
  }

  private func performReorder(_ action: QueueReorderAction, itemId: String) {
    guard isLiveConnected else { return }
    guard let plan = model.moveQueued(itemId, action: action, onRevert: {
      clearRecentlyMoved(ifMatching: itemId)
    }) else { return }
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
  let activeDragGeneration: UInt64
  let deckCoordinateSpace: String
  let onTap: () -> Void
  let sendNow: () -> Void
  let edit: () -> Void
  let remove: () async -> Void
  let onReorder: (QueueReorderAction) -> Void
  let onReorderDragChanged: (CGFloat) -> Void
  let onReorderDragEnded: () -> Void
  let onReorderDragDeactivated: (UInt64) -> Void

  @State private var dragX: CGFloat = 0
  @GestureState private var dragHandleActive = false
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

  var body: some View {
    let contentAlpha = (isFocused || isDraggingReorder || isRecentlyMoved) ? 1.0 : placement.contentOpacity
    HStack(spacing: canReorder ? 6 : 8) {
      if canReorder {
        Image(icon: .drag)
          .font(Typography.icon(15))
          .foregroundStyle(isDraggingReorder ? Palette.control : (isFocused ? Palette.ink2 : Palette.ink3))
          .frame(width: 24, height: 44)
          .contentShape(Rectangle().inset(by: -10))
          .highPriorityGesture(
            DragGesture(minimumDistance: 4, coordinateSpace: .named(deckCoordinateSpace))
              .updating($dragHandleActive) { _, active, _ in
                active = true
              }
              .onChanged { drag in
                onReorderDragChanged(drag.translation.height)
              }
              .onEnded { _ in
                onReorderDragEnded()
              }
          )
          .onChange(of: dragHandleActive) { wasActive, isActive in
            if wasActive && !isActive {
              let generation = activeDragGeneration
              Task { @MainActor in
                onReorderDragDeactivated(generation)
              }
            }
          }
          .accessibilityHidden(true)
      }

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
      } else if showActions {
        HStack(spacing: 2) {
          if canSendNow {
            action(.send, label: "Send now", primary: true, disabled: sendingNow || isPendingConfirmation, run: sendNow)
          }
          action(.edit, label: "Edit", disabled: editingQueued || isPendingConfirmation, run: edit)
          if canReorder {
            Menu {
              reorderMenuItems
            } label: {
              AskingIcon { Image(icon: .more).font(Typography.icon(15)) }
                .foregroundStyle(Palette.ink2)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .menuOrder(.fixed)
            // Takes 28 points in the row as the buttons beside it do. A menu ignores a content shape
            // past its label, and those buttons' reach past theirs, so it goes over them.
            .padding(.horizontal, -8)
            .zIndex(1)
            .accessibilityLabel(Text("Reorder", tableName: "Yuyu"))
          }
          action(.close, label: "Remove", disabled: isPendingConfirmation) { Task { await remove() } }
        }
      }
    }
    .opacity(contentAlpha)
    .padding(.leading, canReorder ? 4 : 10)
    .padding(.trailing, showActions ? 6 : 11)
    .padding(.bottom, CGFloat(placement.bottomPadding))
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
    .offset(x: dragX)
    .onTapGesture(perform: onTap)
    .simultaneousGesture(
      DragGesture(minimumDistance: 16)
        .onChanged { drag in
          guard !isDraggingReorder, !isPendingConfirmation, showActions || !showFoldedCount else { return }
          if abs(drag.translation.width) > abs(drag.translation.height) * 1.3 {
            dragX = min(0, drag.translation.width)
          }
        }
        .onEnded { drag in
          guard !isDraggingReorder, !isPendingConfirmation, showActions || !showFoldedCount else { return }
          let isHorizontal = abs(drag.translation.width) > abs(drag.translation.height) * 1.3
          if isHorizontal && drag.translation.width < -90 {
            withAnimation(.easeOut(duration: 0.18)) { dragX = -400 }
            Task {
              await remove()
              // One that is still queued comes back into view.
              withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) { dragX = 0 }
            }
          } else if dragX != 0 {
            withAnimation(.spring(response: 0.3, dampingFraction: 0.86)) { dragX = 0 }
          }
        }
    )
    .contextMenu {
      if canReorder {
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
      }
    }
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
          Button { onReorder(.moveUp) } label: { Text("Move up", tableName: "Yuyu") }
        }
        if canMoveDown {
          Button { onReorder(.moveDown) } label: { Text("Move down", tableName: "Yuyu") }
        }
        if canMoveToFront {
          Button { onReorder(.moveToFront) } label: { Text("Move to front", tableName: "Yuyu") }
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
        .contentShape(Rectangle().inset(by: -8))
    }
    .buttonStyle(.asking)
    .disabled(disabled)
    .opacity(disabled ? 0.45 : 1)
    .accessibilityLabel(Text(label))
  }
}

/// Messages the computer has not taken: those written while it is being reached again, each
/// removable, which go in order once it is back, and those on their way.
struct HeldMessages: View {
  let model: SessionModel

  var body: some View {
    ComposerTab {
      VStack(alignment: .leading, spacing: 4) {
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
    return Text("Goes to \(model.host.agentName(agent)) when it is back", tableName: "Yuyu")
  }
}
