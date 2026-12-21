// Desktop-aligned periscope message queue stack (collapsed by default when 2+ items),
// ported 1:1 from Kettu for iOS ComposerQueue.swift.

import { accessibility } from '@kit.AccessibilityKit';
import { vibrator } from '@kit.SensorServiceKit';
import {
  beginQueueDrag,
  canReorderQueuedMessages,
  commitQueueDrag,
  isQueuedMessageSendable,
  planQueueActionMove,
  QUEUE_REORDER_FEATURE,
  queueCardPlacement,
  queuedPromptSnippet,
  queueRowReorderOptions,
  reconcileQueueDrag,
  updateQueueDragTarget,
  YUYU_BUNDLE_NAME,
} from '@yuyu/kit';
import type {
  QueueDragState,
  QueuedMessage,
  QueuedPromptSnippet,
  QueueReorderAction,
  QueueReorderPlan,
  QueueRowReorderOptions,
} from '@yuyu/kit';
import type { HeldMessage } from '../state/DraftStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { formatQueueMovedAnnouncement, yuyuQueueStrings } from '../yuyu/YuyuQueueText';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct ComposerQueue {
  @Prop @Watch('onQueuedStateChanged') queuedMessages: QueuedMessage[] = [];
  @Prop heldMessages: HeldMessage[] = [];
  @Prop queuePaused: boolean = false;
  @Prop @Watch('onQueuedStateChanged') queuedSend: string = '';
  @Prop @Watch('onQueuedStateChanged') online: boolean = false;
  @Prop supportsSteering: boolean = false;
  @Prop @Watch('onQueuedStateChanged') queueReorderSupported: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State expanded: boolean = false;
  @State private draggingItemId: string = '';
  @State private highlightedItemId: string = '';

  private activeDrag: QueueDragState | null = null;
  private activeDragSeq: number = 0;
  private suppressNextMoveCommit: boolean = false;
  private dragCleanupTimer: number = -1;
  private highlightTimer: number = -1;

  onQueue: (item: QueuedMessage, action: 'sendNow' | 'edit' | 'remove') => Promise<void> = async () => {};
  onMoveQueued: (itemId: string, beforeItemId: string | null) => Promise<boolean> = async () => false;
  onRemoveHeld: (id: string) => void = () => {};
  onResume: () => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.clearDragCleanupTimer();
    this.clearHighlightTimer();
    this.activeDrag = null;
    this.draggingItemId = '';
    this.highlightedItemId = '';
    this.suppressNextMoveCommit = false;
  }

  private clearDragCleanupTimer(): void {
    if (this.dragCleanupTimer >= 0) {
      clearTimeout(this.dragCleanupTimer);
      this.dragCleanupTimer = -1;
    }
  }

  private clearHighlightTimer(): void {
    if (this.highlightTimer >= 0) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = -1;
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
      if (this.highlightedItemId !== itemId) {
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
    this.clearDragCleanupTimer();
    this.activeDrag = null;
    this.draggingItemId = '';
    this.suppressNextMoveCommit = suppressCommit;
  }

  onQueuedStateChanged(): void {
    if (this.activeDrag === null) {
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
    }
  }

  private effectiveFeatures(): string[] {
    return this.queueReorderSupported ? [QUEUE_REORDER_FEATURE] : [];
  }

  private canReorder(): boolean {
    return this.online && canReorderQueuedMessages(this.queuedMessages.length, this.effectiveFeatures());
  }

  private queuedIds(): string[] {
    const ids: string[] = [];
    for (let i = 0; i < this.queuedMessages.length; i++) {
      ids.push(this.queuedMessages[i].id);
    }
    return ids;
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

  private announceMoved(position: number): void {
    const announcement = formatQueueMovedAnnouncement(this.language, position);
    try {
      const eventInfo: accessibility.EventInfo = new accessibility.EventInfo(
        'announceForAccessibility',
        YUYU_BUNDLE_NAME,
        'common',
      );
      eventInfo.textAnnouncedForAccessibility = announcement;
      void accessibility.sendAccessibilityEvent(eventInfo).catch((): void => {});
    } catch {
      // Accessibility service may be unavailable outside a device runtime.
    }
  }

  private async performMove(plan: QueueReorderPlan, withHaptic: boolean): Promise<void> {
    const moved = await this.onMoveQueued(plan.itemId, plan.beforeItemId);
    if (!moved) {
      return;
    }
    if (withHaptic) {
      this.triggerHaptic('haptic.effect.soft');
    }
    this.flashMovedRow(plan.itemId);
    const currentIndex = this.queuedIndexOf(plan.itemId);
    const position = (currentIndex >= 0 ? currentIndex : plan.toIndex) + 1;
    this.announceMoved(position);
  }

  private handleDragStart(index: number): void {
    this.clearDragCleanupTimer();
    this.clearHighlightTimer();
    this.highlightedItemId = '';
    this.activeDragSeq += 1;
    this.suppressNextMoveCommit = false;
    this.activeDrag = beginQueueDrag(this.queuedIds(), index, this.effectiveFeatures(), this.queuedSend);
    this.draggingItemId = this.activeDrag !== null ? this.activeDrag.itemId : '';
    if (this.activeDrag !== null) {
      this.triggerHaptic('haptic.effect.sharp');
    }
  }

  private handleDragMoveThrough(_from: number, to: number): void {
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
    }
  }

  private handleDragDrop(): void {
    const wasDragging = this.draggingItemId.length > 0;
    this.draggingItemId = '';
    if (wasDragging) {
      this.triggerHaptic('haptic.effect.soft');
    }
    const seq = this.activeDragSeq;
    this.clearDragCleanupTimer();
    this.dragCleanupTimer = setTimeout((): void => {
      this.dragCleanupTimer = -1;
      if (this.activeDragSeq === seq) {
        this.activeDrag = null;
        this.suppressNextMoveCommit = false;
      }
    }, 0);
  }

  private handleDragMove(from: number, to: number): void {
    this.clearDragCleanupTimer();
    if (this.suppressNextMoveCommit) {
      this.suppressNextMoveCommit = false;
      this.activeDrag = null;
      this.draggingItemId = '';
      return;
    }
    const drag = this.activeDrag;
    this.activeDrag = null;
    this.draggingItemId = '';
    const plan = commitQueueDrag(drag, this.queuedIds(), from, to, this.effectiveFeatures(), this.queuedSend);
    if (plan === null) {
      return;
    }
    void this.performMove(plan, false);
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
    const names = (item.attachments ?? []).map((record): string => record.name);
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
          .enabled(item.textOnly === true)
          .onClick((): void => { void this.onQueue(item, 'edit'); });
        MenuItem({ content: sessionStrings(this.language).queueRemoveAction })
          .onClick((): void => { void this.onQueue(item, 'remove'); });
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
    .accessibilityText(yuyuQueueStrings(this.language).reorderHandle);
  }

  @Builder
  private QueuedRow(item: QueuedMessage) {
    Row({ space: 6 }) {
      if (this.canReorder()) {
        this.DragGripHandle(this.draggingItemId === item.id);
      } else {
        YuyuIcon({
          icon: 'clock',
          iconSize: 14,
          tint: this.palette.ink3,
        });
      }
      Text(this.snippetText(item))
        .fontColor(this.palette.ink2)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Button() {
        YuyuIcon({ icon: 'send-up', iconSize: 15, tint: this.palette.control });
      }
      .width(36)
      .height(36)
      .backgroundColor(Color.Transparent)
      .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
      .accessibilityText(this.supportsSteering
        ? sessionStrings(this.language).queueSteerAction
        : sessionStrings(this.language).queueSendNowAction)
      .enabled(this.online && this.queuedSend.length === 0 && isQueuedMessageSendable(item))
      .onClick((): void => { void this.onQueue(item, 'sendNow'); });

      Button() {
        YuyuIcon({ icon: 'more', iconSize: 15, tint: this.palette.ink3 });
      }
      .width(36)
      .height(36)
      .backgroundColor(Color.Transparent)
      .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
      .accessibilityText(sessionStrings(this.language).more)
      .enabled(this.online)
      .bindMenu((): void => { this.QueuedRowMenu(item); });
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .padding({ left: this.canReorder() ? 6 : 11, right: 4, top: 4, bottom: 4 })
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
    .scale(this.draggingItemId === item.id && !this.reduceMotion ? { x: 1.015, y: 1.015 } : { x: 1, y: 1 })
    .shadow(this.draggingItemId === item.id && !this.reduceMotion
      ? { radius: 10, color: '#24000000', offsetY: 4 }
      : { radius: 0, color: Color.Transparent })
    .animation({ duration: this.reduceMotion ? 0 : 180, curve: Curve.EaseOut })
    .accessibilityDescription(this.canReorder() ? yuyuQueueStrings(this.language).reorderHandle : '')
    .gesture(
      PanGesture({ direction: PanDirection.Left, distance: 45 })
        .onActionEnd((): void => {
          if (this.online && this.draggingItemId.length === 0) void this.onQueue(item, 'remove');
        }),
    );
  }

  @Builder
  private HeldRow(item: HeldMessage) {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.attDot });
      Text(this.heldText(item))
        .fontColor(this.palette.ink2)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Button() {
        YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink3 });
      }
      .width(28)
      .height(28)
      .backgroundColor(Color.Transparent)
      .accessibilityText(sessionStrings(this.language).queueRemoveAction)
      .onClick((): void => this.onRemoveHeld(item.id));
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
        YuyuIcon({ icon: 'queue', iconSize: 14, tint: this.queuePaused ? this.palette.att : this.palette.ink3 });
        Column({ space: 1 }) {
          Row({ space: 6 }) {
            Text(sessionStrings(this.language).queueCountHeader.replace('{count}', String(this.totalCount())))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (this.queuePaused) {
              Text(sessionStrings(this.language).queuePausedBadge)
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontColor(this.palette.att)
                .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                .borderRadius(5)
                .backgroundColor(this.palette.attTint);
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

        if (this.queuePaused) {
          Text(sessionStrings(this.language).queueResume)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 6, right: 6, top: 4, bottom: 4 })
            .onClick((): void => {
              if (this.online) void this.onResume();
            });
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

  build() {
    if (this.totalCount() > 0 || this.queuePaused) {
      Column({ space: 5 }) {
        if (this.totalCount() >= 2 && !this.expanded) {
          this.CollapsedPeriscopeStack();
        } else {
          if (this.totalCount() >= 2 || this.queuePaused) {
            Row({ space: 8 }) {
              if (this.totalCount() > 0) {
                Text(sessionStrings(this.language).queueCountHeader.replace('{count}', String(this.totalCount())))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
              }
              if (this.queuePaused) {
                Text(sessionStrings(this.language).queuePausedBadge)
                  .fontSize(scaledFont(11, this.textSizeIndex))
                  .fontColor(this.palette.att)
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .borderRadius(5)
                  .backgroundColor(this.palette.attTint);
              }
              Blank();
              if (this.queuePaused) {
                Text(sessionStrings(this.language).queueResume)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .onClick((): void => {
                    if (this.online) void this.onResume();
                  });
              }
              if (this.totalCount() >= 2) {
                Row({ space: 3 }) {
                  Text(sessionStrings(this.language).queueCollapse)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.ink3 });
                }
                .padding({ left: 6, right: 4, top: 2, bottom: 2 })
                .onClick((): void => {
                  this.setExpandedState(false);
                });
              }
            }
            .width('100%')
            .padding({ left: 4, right: 4 });
          }

          if (this.totalCount() > 0) {
            List({ space: 5 }) {
              if (this.canReorder()) {
                ForEach(this.queuedMessages, (item: QueuedMessage) => {
                  ListItem() {
                    this.QueuedRow(item);
                  }
                }, (item: QueuedMessage): string => `${item.id}:${item.sendable}:${item.textOnly}:${item.text.length}`)
                  .onMove(
                    (from: number, to: number): void => {
                      this.handleDragMove(from, to);
                    },
                    {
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
                ForEach(this.queuedMessages, (item: QueuedMessage) => {
                  ListItem() {
                    this.QueuedRow(item);
                  }
                }, (item: QueuedMessage): string => `${item.id}:${item.sendable}:${item.textOnly}:${item.text.length}`);
              }

              ForEach(this.heldMessages, (item: HeldMessage) => {
                ListItem() {
                  this.HeldRow(item);
                }
              }, (item: HeldMessage): string => item.id);
            }
            .width('100%')
            .constraintSize({ maxHeight: 196 })
            .scrollBar(BarState.Off)
            .edgeEffect(this.reduceMotion ? EdgeEffect.None : EdgeEffect.Spring);

            if (this.canReorder()) {
              Text(yuyuQueueStrings(this.language).reorderHandle)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 4, right: 4, top: 1 });
            }
          }
        }
      }
      .width('100%')
      .padding({ left: 10, right: 10, bottom: 6 });
    }
  }
}
