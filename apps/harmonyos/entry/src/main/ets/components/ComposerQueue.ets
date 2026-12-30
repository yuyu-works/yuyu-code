// Desktop-aligned periscope message queue stack (collapsed by default when 2+ items),
// ported 1:1 from Kettu for iOS ComposerQueue.swift.

import { accessibility } from '@kit.AccessibilityKit';
import { vibrator } from '@kit.SensorServiceKit';
import {
  beginQueueDrag,
  canReorderQueuedMessages,
  clampQueueDragTargetIndex,
  commitQueueDrag,
  isHorizontalLeftSwipe,
  isQueuedMessageSendable,
  isQueueRowDraggable,
  partitionQueueForSending,
  planQueueActionMove,
  QUEUE_REORDER_FEATURE,
  queueCardPlacement,
  queuedPromptSnippet,
  queueRowReorderOptions,
  reconcileQueueDrag,
  shouldCancelLeftSwipe,
  updateQueueDragTarget,
  YUYU_BUNDLE_NAME,
} from '@yuyu/kit';
import type {
  AttachmentRecord,
  QueueDragState,
  QueuedMessage,
  QueuedPromptSnippet,
  QueueMoveOutcome,
  QueueReorderAction,
  QueueReorderPlan,
  QueueRowReorderOptions,
  QueueSendingPartition,
} from '@yuyu/kit';
import { loadStoredStringPref, writeAppearancePref } from '../state/AppearancePrefs';
import type { HeldMessage } from '../state/ComposerDrafts';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { formatQueueMovedAnnouncement, yuyuQueueStrings } from '../yuyu/YuyuQueueText';
import { goesToWhenBackText, sendingStatusText, sendsWhenBackText } from '../yuyu/YuyuSessionText';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import type { SessionBoardWork } from '@yuyu/kit';
import { BoardWorkButton } from './BoardWorkButton';
import { YuyuIcon } from './YuyuIcon';

const QUEUE_REORDER_HINT_SEEN_KEY: string = 'queue_reorder_hint_seen';
const DRAG_SWIPE_COOLDOWN_MS: number = 300;
const POST_MOVE_A11Y_DELAY_MS: number = 100;

@Component
export struct ComposerQueue {
  @Prop @Watch('onSessionChanged') sessionId: string = '';
  @Prop @Watch('onQueuedStateChanged') queuedMessages: QueuedMessage[] = [];
  @Prop heldMessages: HeldMessage[] = [];
  @Prop queuePaused: boolean = false;
  @Prop board: SessionBoardWork | undefined = undefined;
  @Prop compact: boolean = false;
  openBoard: () => void = (): void => {};
  @Prop @Watch('onQueuedStateChanged') queuedSend: string = '';
  @Prop @Watch('onQueuedStateChanged') online: boolean = false;
  @Prop supportsSteering: boolean = false;
  @Prop @Watch('onQueuedStateChanged') queueReorderSupported: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State expanded: boolean = false;
  @State private pendingRev: number = 0;
  @State private draggingItemId: string = '';
  @State private dragOriginIndex: number = -1;
  @State private reduceMotionInsertIndex: number = -1;
  @State private highlightedItemId: string = '';
  @State private reorderHintSeen: boolean = false;

  private mounted: boolean = false;
  private activeDrag: QueueDragState | null = null;
  private dragDropped: boolean = false;
  private longPressActive: boolean = false;
  private dragCooldownUntil: number = 0;
  private suppressNextMoveCommit: boolean = false;
  private swipeItemId: string = '';
  private highlightTimer: number = -1;
  private a11yTimer: number = -1;

  onQueue: (item: QueuedMessage, action: 'sendNow' | 'edit' | 'remove') => Promise<boolean> = async () => false;
  onMoveQueued: (itemId: string, beforeItemId: string | null) => Promise<QueueMoveOutcome> = async () => 'unchanged';
  onRemoveHeld: (id: string) => void = () => {};
  onRestoreHeld: (id: string) => void = () => {};
  onResume: () => Promise<boolean> = async () => false;
  agentNameFor: (agentId: string) => string = (id: string): string => id;

  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });

  private isActionPending(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isPending(key);
  }

  private isActionSpinning(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(key);
  }

  private isItemPending(itemId: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isGroupPending(`item:${itemId}`);
  }

  private runQueueAction(item: QueuedMessage, action: 'sendNow' | 'edit' | 'remove'): void {
    if (!this.online) return;
    if (action === 'sendNow' && (this.queuedSend.length > 0 || !isQueuedMessageSendable(item))) return;
    if (action === 'edit' && item.textOnly !== true) return;
    const key = `${action}:${item.id}`;
    void this.pending.run(
      key,
      async (): Promise<void> => {
        const ok = await this.onQueue(item, action);
        if (!ok) throw new Error('action_failed');
      },
      {
        groupKey: `item:${item.id}`,
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private runResume(): void {
    if (!this.online) return;
    void this.pending.run(
      'resume',
      async (): Promise<void> => {
        const ok = await this.onResume();
        if (!ok) throw new Error('action_failed');
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  aboutToAppear(): void {
    this.mounted = true;
    this.reorderHintSeen = loadStoredStringPref(QUEUE_REORDER_HINT_SEEN_KEY, '') === '1';
  }

  aboutToDisappear(): void {
    this.pending.dispose();
    this.mounted = false;
    this.clearHighlightTimer();
    this.clearA11yTimer();
    this.activeDrag = null;
    this.dragDropped = false;
    this.longPressActive = false;
    this.dragCooldownUntil = 0;
    this.swipeItemId = '';
    this.draggingItemId = '';
    this.dragOriginIndex = -1;
    this.reduceMotionInsertIndex = -1;
    this.highlightedItemId = '';
    this.suppressNextMoveCommit = false;
  }

  onSessionChanged(): void {
    this.pending.reset();
    this.clearHighlightTimer();
    this.clearA11yTimer();
    this.expanded = false;
    this.highlightedItemId = '';
    this.reduceMotionInsertIndex = -1;
    this.swipeItemId = '';
    this.dragCooldownUntil = 0;
    this.cancelActiveDrag(true);
  }

  private clearHighlightTimer(): void {
    if (this.highlightTimer >= 0) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = -1;
    }
  }

  private clearA11yTimer(): void {
    if (this.a11yTimer >= 0) {
      clearTimeout(this.a11yTimer);
      this.a11yTimer = -1;
    }
  }

  private triggerHaptic(effectId: string): void {
    try {
      vibrator.startVibration(
        { type: 'preset', effectId, count: 1 },
        { id: 0, usage: 'touch' },
      ).catch((): void => {});
    } catch {
      // Haptics are optional on emulators and devices without linear motors.
    }
  }

  private setExpandedState(next: boolean): void {
    if (this.expanded === next) {
      return;
    }
    if (this.reduceMotion) {
      this.expanded = next;
      return;
    }
    try {
      this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseOut }, (): void => {
        this.expanded = next;
      });
    } catch {
      this.expanded = next;
    }
  }

  private flashMovedRow(itemId: string): void {
    this.clearHighlightTimer();
    this.highlightedItemId = itemId;
    this.highlightTimer = setTimeout((): void => {
      this.highlightTimer = -1;
      if (!this.mounted || this.highlightedItemId !== itemId) {
        return;
      }
      if (this.reduceMotion) {
        this.highlightedItemId = '';
        return;
      }
      try {
        this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, (): void => {
          if (this.highlightedItemId === itemId) {
            this.highlightedItemId = '';
          }
        });
      } catch {
        if (this.highlightedItemId === itemId) {
          this.highlightedItemId = '';
        }
      }
    }, 900);
  }

  private cancelActiveDrag(suppressCommit: boolean): void {
    this.activeDrag = null;
    this.dragDropped = false;
    this.longPressActive = false;
    this.draggingItemId = '';
    this.dragOriginIndex = -1;
    this.reduceMotionInsertIndex = -1;
    this.swipeItemId = '';
    this.dragCooldownUntil = Date.now() + DRAG_SWIPE_COOLDOWN_MS;
    this.suppressNextMoveCommit = suppressCommit;
  }

  onQueuedStateChanged(): void {
    if (this.activeDrag === null || this.dragDropped) {
      return;
    }
    if (!this.online) {
      this.cancelActiveDrag(true);
      return;
    }
    const nextDrag = reconcileQueueDrag(
      this.activeDrag,
      this.queuedIds(),
      this.effectiveFeatures(),
      this.queuedSend,
    );
    if (nextDrag.cancelled) {
      this.cancelActiveDrag(true);
    } else {
      this.activeDrag = nextDrag;
      this.dragOriginIndex = nextDrag.currentIndex;
    }
  }

  private effectiveFeatures(): string[] {
    return this.queueReorderSupported ? [QUEUE_REORDER_FEATURE] : [];
  }

  private canReorder(): boolean {
    return this.online && canReorderQueuedMessages(this.queuedMessages.length, this.effectiveFeatures());
  }

  private isRowSending(itemId: string): boolean {
    return this.queuedSend.length > 0 && this.queuedSend === itemId;
  }

  private isRowDraggable(item: QueuedMessage): boolean {
    return this.online && !this.isItemPending(item.id) && isQueueRowDraggable(this.queuedIds(), item.id, this.effectiveFeatures(), this.queuedSend);
  }

  private isRowMenuReorderable(item: QueuedMessage): boolean {
    if (!this.canReorder()) {
      return false;
    }
    const opts = this.rowReorderOptions(item.id);
    return opts.canMoveUp || opts.canMoveDown || opts.canMoveToFront;
  }

  private isDragGuardActive(now: number): boolean {
    return this.longPressActive
      || this.draggingItemId.length > 0
      || (this.activeDrag !== null && !this.dragDropped)
      || now < this.dragCooldownUntil;
  }

  private queuedIds(): string[] {
    const ids: string[] = [];
    for (let i = 0; i < this.queuedMessages.length; i++) {
      ids.push(this.queuedMessages[i].id);
    }
    return ids;
  }

  private queuedItemKey(item: QueuedMessage): string {
    return `${item.id}:${item.sendable}:${item.textOnly}:${item.text.length}`;
  }

  private moreButtonId(itemId: string): string {
    return `queue-more-${itemId}`;
  }

  private sendingPartition(): QueueSendingPartition<QueuedMessage> {
    return partitionQueueForSending(this.queuedMessages, this.queuedSend);
  }

  private sendingPrefix(): QueuedMessage[] {
    return this.sendingPartition().prefix;
  }

  private sendingSingleton(): QueuedMessage[] {
    const item = this.sendingPartition().sending;
    return item !== null ? [item] : [];
  }

  private sendingSuffix(): QueuedMessage[] {
    return this.sendingPartition().suffix;
  }

  private sendingSuffixOffset(): number {
    return this.sendingPartition().sendingIndex + 1;
  }

  private queuedIndexOf(itemId: string): number {
    for (let i = 0; i < this.queuedMessages.length; i++) {
      if (this.queuedMessages[i].id === itemId) {
        return i;
      }
    }
    return -1;
  }

  private rowReorderOptions(itemId: string): QueueRowReorderOptions {
    return queueRowReorderOptions(this.queuedIds(), itemId, this.effectiveFeatures(), this.queuedSend);
  }

  private markReorderHintSeen(): void {
    if (this.reorderHintSeen) {
      return;
    }
    this.reorderHintSeen = true;
    writeAppearancePref(QUEUE_REORDER_HINT_SEEN_KEY, '1');
  }

  private focusMovedRowControl(itemId: string): void {
    try {
      const focusEvent: accessibility.EventInfo = new accessibility.EventInfo(
        'requestFocusForAccessibility',
        YUYU_BUNDLE_NAME,
        'common',
      );
      focusEvent.customId = this.moreButtonId(itemId);
      void accessibility.sendAccessibilityEvent(focusEvent).catch((): void => {});
    } catch {
      // Accessibility service may be unavailable outside a device runtime.
    }
  }

  private announceMoved(position: number, nonInterrupting: boolean): void {
    const announcement = formatQueueMovedAnnouncement(this.language, position);
    try {
      const eventInfo: accessibility.EventInfo = new accessibility.EventInfo(
        nonInterrupting ? 'announceForAccessibilityNotInterrupt' : 'announceForAccessibility',
        YUYU_BUNDLE_NAME,
        'common',
      );
      eventInfo.textAnnouncedForAccessibility = announcement;
      void accessibility.sendAccessibilityEvent(eventInfo).catch((): void => {});
    } catch {
      // Accessibility service may be unavailable outside a device runtime.
    }
  }

  private schedulePostMoveAccessibility(
    moveSessionId: string,
    itemId: string,
    fallbackToIndex: number,
    restoreFocus: boolean,
  ): void {
    this.clearA11yTimer();
    this.a11yTimer = setTimeout((): void => {
      this.a11yTimer = -1;
      if (!this.mounted || this.sessionId !== moveSessionId) {
        return;
      }
      const currentIndex = this.queuedIndexOf(itemId);
      const position = (currentIndex >= 0 ? currentIndex : fallbackToIndex) + 1;
      if (restoreFocus) {
        this.focusMovedRowControl(itemId);
      }
      this.announceMoved(position, restoreFocus);
    }, POST_MOVE_A11Y_DELAY_MS);
  }

  private async performMove(plan: QueueReorderPlan, fromMenu: boolean): Promise<void> {
    const moveSessionId = this.sessionId;
    const outcome = await this.onMoveQueued(plan.itemId, plan.beforeItemId);
    if (!this.mounted || this.sessionId !== moveSessionId) {
      return;
    }
    if (outcome === 'failed') {
      showAppToast(yuyuQueueStrings(this.language).moveFailed, '', undefined, 'alert');
      return;
    }
    if (outcome !== 'moved') {
      return;
    }
    this.markReorderHintSeen();
    if (fromMenu) {
      this.triggerHaptic('haptic.effect.soft');
    }
    this.flashMovedRow(plan.itemId);
    this.schedulePostMoveAccessibility(moveSessionId, plan.itemId, plan.toIndex, fromMenu);
  }

  private handleDragLongPress(_index: number): void {
    this.longPressActive = true;
    this.swipeItemId = '';
  }

  private handleDragStart(index: number): void {
    this.clearHighlightTimer();
    this.highlightedItemId = '';
    this.swipeItemId = '';
    this.longPressActive = true;
    this.dragDropped = false;
    this.suppressNextMoveCommit = false;
    this.activeDrag = beginQueueDrag(this.queuedIds(), index, this.effectiveFeatures(), this.queuedSend);
    if (this.activeDrag === null) {
      this.suppressNextMoveCommit = true;
      this.draggingItemId = '';
      this.dragOriginIndex = -1;
      this.longPressActive = false;
      return;
    }
    this.draggingItemId = this.activeDrag.itemId;
    this.dragOriginIndex = this.activeDrag.currentIndex;
    this.triggerHaptic('haptic.effect.sharp');
  }

  private handleDragMoveThrough(_from: number, to: number): void {
    this.swipeItemId = '';
    if (this.activeDrag === null || this.activeDrag.cancelled) {
      return;
    }
    const nextDrag = updateQueueDragTarget(
      this.activeDrag,
      this.queuedIds(),
      to,
      this.effectiveFeatures(),
      this.queuedSend,
    );
    if (nextDrag.cancelled) {
      this.cancelActiveDrag(true);
    } else {
      this.activeDrag = nextDrag;
      this.dragOriginIndex = nextDrag.currentIndex;
    }
  }

  private handleDragDrop(): void {
    const wasDragging = this.draggingItemId.length > 0;
    this.draggingItemId = '';
    this.dragOriginIndex = -1;
    this.reduceMotionInsertIndex = -1;
    this.longPressActive = false;
    this.dragDropped = true;
    this.swipeItemId = '';
    this.dragCooldownUntil = Date.now() + DRAG_SWIPE_COOLDOWN_MS;
    if (wasDragging) {
      this.triggerHaptic('haptic.effect.soft');
    }
  }

  private handleDragMove(from: number, to: number): void {
    this.longPressActive = false;
    this.dragDropped = false;
    this.swipeItemId = '';
    this.dragCooldownUntil = Date.now() + DRAG_SWIPE_COOLDOWN_MS;
    if (this.suppressNextMoveCommit) {
      this.suppressNextMoveCommit = false;
      this.activeDrag = null;
      this.draggingItemId = '';
      this.dragOriginIndex = -1;
      return;
    }
    const drag = this.activeDrag;
    this.activeDrag = null;
    this.draggingItemId = '';
    this.dragOriginIndex = -1;
    const plan = commitQueueDrag(drag, this.queuedIds(), from, to, this.effectiveFeatures(), this.queuedSend);
    if (plan === null) {
      return;
    }
    void this.performMove(plan, false);
  }

  private canStartReduceMotionDrag(itemIndex: number): boolean {
    if (!this.reduceMotion || !this.canReorder()) {
      return false;
    }
    if (itemIndex < 0 || itemIndex >= this.queuedMessages.length) {
      return false;
    }
    return this.isRowDraggable(this.queuedMessages[itemIndex]);
  }

  private handleMenuMove(item: QueuedMessage, action: QueueReorderAction): void {
    const plan = planQueueActionMove(this.queuedIds(), item.id, action, this.effectiveFeatures(), this.queuedSend);
    if (plan === null) {
      return;
    }
    void this.performMove(plan, true);
  }

  private totalCount(): number {
    return this.queuedMessages.length + this.heldMessages.length;
  }

  private heldText(item: HeldMessage): string {
    const names = (item.attachments ?? []).map((record: AttachmentRecord): string => record.name);
    const parts: string[] = [];
    if (item.text.trim().length > 0) parts.push(item.text.trim());
    for (let i = 0; i < names.length; i++) {
      if (names[i].length > 0) parts.push(names[i]);
    }
    return parts.join(' · ');
  }

  private snippetText(item: QueuedMessage): string {
    const snippet: QueuedPromptSnippet = queuedPromptSnippet(item);
    if (snippet.kind === 'text') return snippet.text;
    if (snippet.kind === 'attachments') {
      return this.language === 'zh-CN' ? `${snippet.count} 个附件` : `${snippet.count} attachment${snippet.count === 1 ? '' : 's'}`;
    }
    if (snippet.kind === 'comments') {
      return this.language === 'zh-CN' ? `${snippet.count} 条评论` : `${snippet.count} comment${snippet.count === 1 ? '' : 's'}`;
    }
    return '';
  }

  private topSnippet(): string {
    if (this.queuedMessages.length > 0) {
      return this.snippetText(this.queuedMessages[0]);
    }
    if (this.heldMessages.length > 0) {
      return this.heldText(this.heldMessages[0]);
    }
    return '';
  }

  @Builder
  private QueuedRowMenu(item: QueuedMessage) {
    Menu() {
      if (this.canReorder()) {
        MenuItemGroup() {
          MenuItem({ content: yuyuQueueStrings(this.language).moveUp })
            .enabled(this.rowReorderOptions(item.id).canMoveUp)
            .onClick((): void => { this.handleMenuMove(item, 'up'); });
          MenuItem({ content: yuyuQueueStrings(this.language).moveDown })
            .enabled(this.rowReorderOptions(item.id).canMoveDown)
            .onClick((): void => { this.handleMenuMove(item, 'down'); });
          MenuItem({ content: yuyuQueueStrings(this.language).moveToFront })
            .enabled(this.rowReorderOptions(item.id).canMoveToFront)
            .onClick((): void => { this.handleMenuMove(item, 'front'); });
        }
      }
      MenuItemGroup() {
        MenuItem({ content: sessionStrings(this.language).queueEditAction })
          .enabled(item.textOnly === true && !this.isItemPending(item.id))
          .onClick((): void => this.runQueueAction(item, 'edit'));
        MenuItem({ content: sessionStrings(this.language).queueRemoveAction })
          .enabled(!this.isItemPending(item.id))
          .onClick((): void => this.runQueueAction(item, 'remove'));
      }
    }
  }

  @Builder
  private DragGripHandle(dragging: boolean) {
    Column({ space: 2.5 }) {
      Row({ space: 2.5 }) {
        Column().width(3).height(3).borderRadius(1.5).backgroundColor(dragging ? this.palette.control : this.palette.ink3);
        Column().width(3).height(3).borderRadius(1.5).backgroundColor(dragging ? this.palette.control : this.palette.ink3);
      }
      Row({ space: 2.5 }) {
        Column().width(3).height(3).borderRadius(1.5).backgroundColor(dragging ? this.palette.control : this.palette.ink3);
        Column().width(3).height(3).borderRadius(1.5).backgroundColor(dragging ? this.palette.control : this.palette.ink3);
      }
      Row({ space: 2.5 }) {
        Column().width(3).height(3).borderRadius(1.5).backgroundColor(dragging ? this.palette.control : this.palette.ink3);
        Column().width(3).height(3).borderRadius(1.5).backgroundColor(dragging ? this.palette.control : this.palette.ink3);
      }
    }
    .width(28)
    .height(36)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .responseRegion({ x: -8, y: -4, width: 44, height: 44 })
    .accessibilityLevel('no-hide-descendants');
  }

  @Builder
  private StaticClockLead() {
    Column() {
      YuyuIcon({
        icon: 'clock',
        iconSize: 14,
        tint: this.palette.ink3,
      });
    }
    .width(28)
    .height(36)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .accessibilityLevel('no-hide-descendants');
  }

  @Builder
  private ReduceMotionDragPreview(item: QueuedMessage) {
    Row({ space: 6 }) {
      this.DragGripHandle(true);
      Text(this.snippetText(item))
        .fontColor(this.palette.ink2)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
    }
    .width('90%')
    .constraintSize({ minHeight: 44, maxWidth: 340 })
    .padding({ left: 6, right: 12, top: 4, bottom: 4 })
    .backgroundColor(this.palette.raised)
    .borderRadius(12)
    .border({ width: 1, color: this.palette.control });
  }

  @Builder
  private QueuedRow(item: QueuedMessage) {
    Row({ space: 6 }) {
      if (this.isRowDraggable(item)) {
        this.DragGripHandle(this.draggingItemId === item.id);
      } else {
        this.StaticClockLead();
      }
      Text(this.snippetText(item))
        .fontColor(this.palette.ink2)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Button() {
        if (this.isActionSpinning(`sendNow:${item.id}`)) {
          TurnDots({
            phase: 'chase',
            color: this.palette.control,
            dotGridSize: 13,
            reduceMotion: this.reduceMotion,
          });
        } else {
          YuyuIcon({ icon: 'send-up', iconSize: 15, tint: this.palette.control });
        }
      }
      .width(36)
      .height(36)
      .backgroundColor(Color.Transparent)
      .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
      .accessibilityText(this.supportsSteering
        ? sessionStrings(this.language).queueSteerAction
        : sessionStrings(this.language).queueSendNowAction)
      .enabled(this.online && !this.isItemPending(item.id) && this.queuedSend.length === 0 && isQueuedMessageSendable(item))
      .opacity(this.online && !this.isItemPending(item.id) && isQueuedMessageSendable(item)
        ? (this.queuedSend.length > 0 && !this.isActionPending(`sendNow:${item.id}`) ? 0.45 : 1)
        : (this.isActionPending(`sendNow:${item.id}`) ? 1 : 0.45))
      .onClick((): void => this.runQueueAction(item, 'sendNow'));

      Button() {
        if (this.isActionSpinning(`edit:${item.id}`) || this.isActionSpinning(`remove:${item.id}`)) {
          TurnDots({
            phase: 'chase',
            color: this.palette.ink3,
            dotGridSize: 13,
            reduceMotion: this.reduceMotion,
          });
        } else {
          YuyuIcon({ icon: 'more', iconSize: 15, tint: this.palette.ink3 });
        }
      }
      .id(this.moreButtonId(item.id))
      .width(36)
      .height(36)
      .backgroundColor(Color.Transparent)
      .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
      .accessibilityText(sessionStrings(this.language).more)
      .enabled(this.online && !this.isItemPending(item.id))
      .opacity(this.online && (!this.isItemPending(item.id) || this.isActionPending(`edit:${item.id}`) || this.isActionPending(`remove:${item.id}`)) ? 1 : 0.45)
      .bindMenu(this.QueuedRowMenu(item));
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .padding({ left: 6, right: 4, top: 4, bottom: 4 })
    .backgroundColor(this.draggingItemId === item.id
      ? this.palette.raised
      : (this.highlightedItemId === item.id ? this.palette.controlTint : this.palette.subtle))
    .borderRadius(12)
    .border({
      width: (this.draggingItemId === item.id || this.highlightedItemId === item.id) ? 1 : 0.5,
      color: (this.draggingItemId === item.id || this.highlightedItemId === item.id)
        ? this.palette.control
        : this.palette.line,
    })
    .opacity(this.isActionPending(`remove:${item.id}`) ? 0.65 : 1)
    .scale(this.draggingItemId === item.id && !this.reduceMotion ? { x: 1.015, y: 1.015 } : { x: 1, y: 1 })
    .shadow(this.draggingItemId === item.id && !this.reduceMotion
      ? { radius: 10, color: '#24000000', offsetY: 4 }
      : { radius: 0, color: Color.Transparent })
    .animation({ duration: this.reduceMotion ? 0 : 180, curve: Curve.EaseOut })
    .accessibilityDescription(this.isRowMenuReorderable(item)
      ? yuyuQueueStrings(this.language).reorderRowAccessibilityHint
      : '')
    .gesture(
      PanGesture({ direction: PanDirection.Left, distance: 45 })
        .onActionStart((_event: GestureEvent): void => {
          if (this.online && !this.isRowSending(item.id) && !this.isItemPending(item.id) && !this.isDragGuardActive(Date.now())) {
            this.swipeItemId = item.id;
          } else {
            this.swipeItemId = '';
          }
        })
        .onActionUpdate((event: GestureEvent): void => {
          if (this.swipeItemId !== item.id) {
            return;
          }
          if (this.isDragGuardActive(Date.now()) || shouldCancelLeftSwipe(event.offsetX, event.offsetY)) {
            this.swipeItemId = '';
          }
        })
        .onActionEnd((event: GestureEvent): void => {
          const armed = this.swipeItemId === item.id;
          this.swipeItemId = '';
          if (
            armed
            && this.online
            && !this.isRowSending(item.id) && !this.isItemPending(item.id)
            && !this.isDragGuardActive(Date.now())
            && isHorizontalLeftSwipe(event.offsetX, event.offsetY, 45)
          ) {
            this.runQueueAction(item, 'remove');
          }
        })
        .onActionCancel((): void => {
          this.swipeItemId = '';
        }),
    );
  }

  private heldItemKey(item: HeldMessage): string {
    return `${item.id}:${item.sending === true}:${item.switchTo?.agentId ?? ''}:${item.send?.unsure === true}:${item.send?.needsReview === true}`;
  }

  private heldSubtitle(item: HeldMessage): string {
    if (item.sending === true) return sendingStatusText(this.language);
    if (item.switchTo !== undefined && item.switchTo.agentId.length > 0) {
      return goesToWhenBackText(this.language, this.agentNameFor(item.switchTo.agentId));
    }
    return sendsWhenBackText(this.language);
  }

  @Builder
  private HeldRow(item: HeldMessage) {
    Row({ space: 8 }) {
      if (item.sending === true) {
        TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 14 });
      } else {
        YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink3 });
      }
      Column({ space: 2 }) {
        Text(this.heldText(item))
          .fontColor(this.palette.ink2)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (item.denyRequestId !== undefined || item.send?.needsReview === true) {
          Text(yuyuQueueStrings(this.language).reviewSend)
            .fontColor(this.palette.warning)
            .fontSize(scaledFont(12, this.textSizeIndex));
          Button(yuyuQueueStrings(this.language).restoreDraft)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint)
            .onClick((): void => this.onRestoreHeld(item.id));
        } else if (item.send?.unsure === true) {
          Text(sessionStrings(this.language).notSureArrived)
            .fontColor(this.palette.warning)
            .fontSize(scaledFont(12, this.textSizeIndex));
        } else {
          Text(this.heldSubtitle(item))
            .fontColor(this.palette.ink3)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      if (item.sending !== true) {
        Button() {
          YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink3 });
        }
        .width(28)
        .height(28)
        .backgroundColor(Color.Transparent)
        .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
        .accessibilityText(sessionStrings(this.language).queueRemoveAction)
        .onClick((): void => this.onRemoveHeld(item.id));
      }
    }
    .width('100%')
    .padding({ left: 11, right: 6, top: 6, bottom: 6 })
    .backgroundColor(this.palette.subtle)
    .borderRadius(12)
    .border({ width: 0.5, color: this.palette.line });
  }

  @Builder
  private CollapsedPeriscopeStack() {
    Column({ space: 0 }) {
      // Up to 2 peek strips sitting behind the front card
      if (this.totalCount() >= 3) {
        Row()
          .width('88%')
          .height(6)
          .borderRadius({ topLeft: 8, topRight: 8 })
          .backgroundColor(this.palette.subtle)
          .border({ width: { top: 0.5, left: 0.5, right: 0.5 }, color: this.palette.line })
          .opacity(queueCardPlacement(2, this.totalCount(), false, 0, 4).cardOpacity);
      }
      if (this.totalCount() >= 2) {
        Row()
          .width('94%')
          .height(7)
          .borderRadius({ topLeft: 10, topRight: 10 })
          .backgroundColor(this.palette.subtle)
          .border({ width: { top: 0.5, left: 0.5, right: 0.5 }, color: this.palette.line })
          .opacity(queueCardPlacement(1, this.totalCount(), false, 0, 4).cardOpacity);
      }

      // Front summary card
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'queue', iconSize: 14, tint: this.queuePaused ? this.palette.warning : this.palette.ink3 });
        Column({ space: 1 }) {
          Row({ space: 6 }) {
            Text(sessionStrings(this.language).queueCountHeader.replace('{count}', String(this.totalCount())))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (this.queuePaused && !this.hasWork()) {
              Text(sessionStrings(this.language).queuePausedBadge)
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontColor(this.palette.warning)
                .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                .borderRadius(5)
                .backgroundColor(this.palette.warningTint);
            }
          }
          if (this.topSnippet().length > 0) {
            Text(this.topSnippet())
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (this.queuePaused && !this.hasWork()) {
          Row({ space: 5 }) {
            if (this.isActionSpinning('resume')) {
              TurnDots({
                phase: 'chase',
                color: this.palette.control,
                dotGridSize: 11,
                reduceMotion: this.reduceMotion,
              });
            }
            Text(sessionStrings(this.language).queueResume)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
          .alignItems(VerticalAlign.Center)
          .padding({ left: 6, right: 6, top: 4, bottom: 4 })
          .opacity(this.online && !this.isActionPending('resume') ? 1 : (this.isActionSpinning('resume') ? 1 : 0.45))
          .onClick((): void => this.runResume());
        }
        YuyuIcon({ icon: 'chevron-up', iconSize: 14, tint: this.palette.ink3 });
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 8, bottom: 8 })
      .borderRadius(13)
      .backgroundColor(this.palette.subtle)
      .border({ width: 0.5, color: this.palette.line })
      .onClick((): void => {
        this.setExpandedState(true);
      })
      .gesture(
        PanGesture({ direction: PanDirection.Up, distance: 20 })
          .onActionEnd((): void => {
            this.setExpandedState(true);
          }),
      );
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center);
  }

  private hasWork(): boolean {
    return this.board?.hasWork === true;
  }

  private shared(): boolean {
    return this.queuePaused || (this.totalCount() >= 2 && this.expanded);
  }

  @Builder
  private Work() {
    if (this.board !== undefined && this.hasWork()) {
      BoardWorkButton({
        work: this.board, reduceMotion: this.reduceMotion, language: this.language, palette: this.palette,
        textSizeIndex: this.textSizeIndex, compact: this.compact || this.shared(), onOpen: this.openBoard,
      });
    }
  }

  build() {
    if (this.totalCount() > 0 || this.queuePaused || this.hasWork()) {
      Column({ space: 5 }) {
        if (!this.shared()) {
          this.Work();
        }
        if (this.shared() && (this.hasWork() || this.totalCount() < 2 || this.expanded)) {
          Row({ space: 8 }) {
            if (this.totalCount() > 0) {
              Text(this.hasWork() && this.queuePaused ? String(this.totalCount()) :
                sessionStrings(this.language).queueCountHeader.replace('{count}', String(this.totalCount())))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
            }
            if (this.queuePaused) {
              Text(sessionStrings(this.language).queuePausedBadge)
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontColor(this.palette.warning)
                .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                .borderRadius(5)
                .backgroundColor(this.palette.warningTint);
            }
            if (!this.hasWork()) {
              Blank();
            }
            if (this.queuePaused) {
              Row({ space: 5 }) {
                if (this.isActionSpinning('resume')) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.control,
                    dotGridSize: 11,
                    reduceMotion: this.reduceMotion,
                  });
                }
                Text(sessionStrings(this.language).queueResume)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
              }
              .alignItems(VerticalAlign.Center)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .constraintSize({ minWidth: 44, minHeight: 44 })
              .opacity(this.online && !this.isActionPending('resume') ? 1 : (this.isActionSpinning('resume') ? 1 : 0.45))
              .onClick((): void => this.runResume());
            }
            if (this.hasWork()) {
              Column() {
                this.Work();
              }.layoutWeight(1);
            }
            if (this.totalCount() >= 2 && this.expanded) {
              Row({ space: 3 }) {
                if (!this.hasWork() || !this.queuePaused) {
                  Text(sessionStrings(this.language).queueCollapse)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.ink3 });
              }
              .padding({ left: 6, right: 4, top: 2, bottom: 2 })
              .constraintSize({ minWidth: 44, minHeight: 44 })
              .accessibilityText(sessionStrings(this.language).queueCollapse)
              .onClick((): void => {
                this.setExpandedState(false);
              });
            }
          }
          .width('100%')
          .padding({ left: 4, right: 4 });
        }
        if (this.totalCount() >= 2 && !this.expanded) {
          this.CollapsedPeriscopeStack();
        } else {
          if (this.totalCount() > 0) {
            if (this.reduceMotion) {
              // Under Reduce Motion, avoid ForEach.onMove's built-in spring shuffle/placement animation
              // and use static insertion lines via List item-drag callbacks instead.
              List({ space: 5 }) {
                ForEach(this.queuedMessages, (item: QueuedMessage, index: number) => {
                  ListItem() {
                    Column({ space: 3 }) {
                      if (this.reduceMotionInsertIndex === index
                        && this.draggingItemId.length > 0
                        && this.dragOriginIndex > index) {
                        Row()
                          .width('100%')
                          .height(2)
                          .borderRadius(1)
                          .backgroundColor(this.palette.control);
                      }
                      this.QueuedRow(item);
                      if (this.reduceMotionInsertIndex === index
                        && this.draggingItemId.length > 0
                        && this.dragOriginIndex >= 0
                        && this.dragOriginIndex < index) {
                        Row()
                          .width('100%')
                          .height(2)
                          .borderRadius(1)
                          .backgroundColor(this.palette.control);
                      }
                    }
                    .width('100%');
                  }
                }, (item: QueuedMessage): string => this.queuedItemKey(item));

                ForEach(this.heldMessages, (item: HeldMessage) => {
                  ListItem() {
                    this.HeldRow(item);
                  }
                }, (item: HeldMessage): string => this.heldItemKey(item));
              }
              .width('100%')
              .constraintSize({ maxHeight: 196 })
              .scrollBar(BarState.Off)
              .edgeEffect(EdgeEffect.None)
              .chainAnimation(false)
              .onItemDragStart((_event: ItemDragInfo, itemIndex: number): CustomBuilder => {
                if (!this.canStartReduceMotionDrag(itemIndex)) {
                  this.suppressNextMoveCommit = true;
                  return;
                }
                const previewItem = this.queuedMessages[itemIndex];
                this.handleDragStart(itemIndex);
                this.reduceMotionInsertIndex = itemIndex;
                return (): void => {
                  this.ReduceMotionDragPreview(previewItem);
                };
              })
              .onItemDragMove((_event: ItemDragInfo, _itemIndex: number, insertIndex: number): void => {
                if (this.activeDrag === null || this.activeDrag.cancelled) {
                  return;
                }
                const target = clampQueueDragTargetIndex(insertIndex, this.queuedMessages.length);
                if (target < 0) {
                  return;
                }
                this.reduceMotionInsertIndex = target;
                this.handleDragMoveThrough(this.activeDrag.currentIndex, target);
              })
              .onItemDragLeave((_event: ItemDragInfo, _itemIndex: number): void => {
                this.reduceMotionInsertIndex = -1;
              })
              .onItemMove((_from: number, _to: number): boolean =>
                this.reduceMotion && this.activeDrag !== null && !this.activeDrag.cancelled)
              .onItemDrop((_event: ItemDragInfo, itemIndex: number, insertIndex: number, isSuccess: boolean): void => {
                const target = clampQueueDragTargetIndex(insertIndex, this.queuedMessages.length);
                this.handleDragDrop();
                if (isSuccess && target >= 0) {
                  this.handleDragMove(itemIndex, target);
                } else {
                  this.cancelActiveDrag(false);
                }
              });
            } else {
              List({ space: 5 }) {
                if (this.canReorder()) {
                  if (this.sendingSingleton().length === 0) {
                    ForEach(this.queuedMessages, (item: QueuedMessage) => {
                      ListItem() {
                        this.QueuedRow(item);
                      }
                    }, (item: QueuedMessage): string => this.queuedItemKey(item))
                      .onMove(
                        (from: number, to: number): void => {
                          this.handleDragMove(from, to);
                        },
                        {
                          onLongPress: (index: number): void => {
                            this.handleDragLongPress(index);
                          },
                          onDragStart: (index: number): void => {
                            this.handleDragStart(index);
                          },
                          onMoveThrough: (from: number, to: number): void => {
                            this.handleDragMoveThrough(from, to);
                          },
                          onDrop: (_index: number): void => {
                            this.handleDragDrop();
                          },
                        },
                      );
                  } else {
                    if (this.sendingPrefix().length >= 2) {
                      ForEach(this.sendingPrefix(), (item: QueuedMessage) => {
                        ListItem() {
                          this.QueuedRow(item);
                        }
                      }, (item: QueuedMessage): string => this.queuedItemKey(item))
                        .onMove(
                          (from: number, to: number): void => {
                            this.handleDragMove(from, to);
                          },
                          {
                            onLongPress: (index: number): void => {
                              this.handleDragLongPress(index);
                            },
                            onDragStart: (index: number): void => {
                              this.handleDragStart(index);
                            },
                            onMoveThrough: (from: number, to: number): void => {
                              this.handleDragMoveThrough(from, to);
                            },
                            onDrop: (_index: number): void => {
                              this.handleDragDrop();
                            },
                          },
                        );
                    } else {
                      ForEach(this.sendingPrefix(), (item: QueuedMessage) => {
                        ListItem() {
                          this.QueuedRow(item);
                        }
                      }, (item: QueuedMessage): string => this.queuedItemKey(item));
                    }

                    // Keep the item currently being sent outside ForEach.onMove so long press cannot lift it.
                    ForEach(this.sendingSingleton(), (item: QueuedMessage) => {
                      ListItem() {
                        this.QueuedRow(item);
                      }
                    }, (item: QueuedMessage): string => this.queuedItemKey(item));

                    if (this.sendingSuffix().length >= 2) {
                      ForEach(this.sendingSuffix(), (item: QueuedMessage) => {
                        ListItem() {
                          this.QueuedRow(item);
                        }
                      }, (item: QueuedMessage): string => this.queuedItemKey(item))
                        .onMove(
                          (from: number, to: number): void => {
                            const offset = this.sendingSuffixOffset();
                            this.handleDragMove(from + offset, to + offset);
                          },
                          {
                            onLongPress: (index: number): void => {
                              this.handleDragLongPress(index + this.sendingSuffixOffset());
                            },
                            onDragStart: (index: number): void => {
                              this.handleDragStart(index + this.sendingSuffixOffset());
                            },
                            onMoveThrough: (from: number, to: number): void => {
                              const offset = this.sendingSuffixOffset();
                              this.handleDragMoveThrough(from + offset, to + offset);
                            },
                            onDrop: (_index: number): void => {
                              this.handleDragDrop();
                            },
                          },
                        );
                    } else {
                      ForEach(this.sendingSuffix(), (item: QueuedMessage) => {
                        ListItem() {
                          this.QueuedRow(item);
                        }
                      }, (item: QueuedMessage): string => this.queuedItemKey(item));
                    }
                  }
                } else {
                  ForEach(this.queuedMessages, (item: QueuedMessage) => {
                    ListItem() {
                      this.QueuedRow(item);
                    }
                  }, (item: QueuedMessage): string => this.queuedItemKey(item));
                }

                ForEach(this.heldMessages, (item: HeldMessage) => {
                  ListItem() {
                    this.HeldRow(item);
                  }
                }, (item: HeldMessage): string => this.heldItemKey(item));
              }
              .width('100%')
              .constraintSize({ maxHeight: 196 })
              .scrollBar(BarState.Off)
              .edgeEffect(EdgeEffect.Spring)
              .chainAnimation(false);
            }

            if (this.canReorder() && !this.reorderHintSeen) {
              Text(yuyuQueueStrings(this.language).reorderHandle)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 4, right: 4, top: 1 })
                .accessibilityLevel('no');
            }
          }
        }
      }
      .width('100%')
      .padding({ left: 10, right: 10, bottom: 6 });
    }
  }
}
