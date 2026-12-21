// Desktop-aligned periscope message queue stack (collapsed by default when 2+ items),
// ported 1:1 from Kettu for iOS ComposerQueue.swift.

import { isQueuedMessageSendable, queueCardPlacement, queuedPromptSnippet } from '@yuyu/kit';
import type { AttachmentRecord, QueuedMessage, QueuedPromptSnippet } from '@yuyu/kit';
import type { HeldMessage } from '../state/DraftStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { goesToWhenBackText, sendingStatusText, sendsWhenBackText } from '../yuyu/YuyuSessionText';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct ComposerQueue {
  @Prop queuedMessages: QueuedMessage[] = [];
  @Prop heldMessages: HeldMessage[] = [];
  @Prop queuePaused: boolean = false;
  @Prop queuedSend: string = '';
  @Prop online: boolean = false;
  @Prop supportsSteering: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State expanded: boolean = false;

  onQueue: (item: QueuedMessage, action: 'sendNow' | 'edit' | 'remove') => Promise<void> = async () => {};
  onRemoveHeld: (id: string) => void = () => {};
  onResume: () => Promise<void> = async () => {};
  agentNameFor: (agentId: string) => string = (id: string): string => id;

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
  private QueuedRow(item: QueuedMessage) {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink3 });
      Text(this.snippetText(item))
        .fontColor(this.palette.ink2)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Button() {
        YuyuIcon({ icon: 'send-up', iconSize: 15, tint: this.palette.control });
      }
      .width(28)
      .height(28)
      .backgroundColor(Color.Transparent)
      .accessibilityText(this.supportsSteering
        ? sessionStrings(this.language).queueSteerAction
        : sessionStrings(this.language).queueSendNowAction)
      .enabled(this.online && this.queuedSend.length === 0 && isQueuedMessageSendable(item))
      .onClick((): void => { void this.onQueue(item, 'sendNow'); });

      Button() {
        YuyuIcon({ icon: 'more', iconSize: 15, tint: this.palette.ink3 });
      }
      .width(28)
      .height(28)
      .backgroundColor(Color.Transparent)
      .accessibilityText(sessionStrings(this.language).more)
      .enabled(this.online)
      .bindMenu([
        {
          value: sessionStrings(this.language).queueEditAction,
          enabled: item.textOnly === true,
          action: (): void => { void this.onQueue(item, 'edit'); },
        },
        {
          value: sessionStrings(this.language).queueRemoveAction,
          action: (): void => { void this.onQueue(item, 'remove'); },
        },
      ]);
    }
    .width('100%')
    .padding({ left: 11, right: 6, top: 6, bottom: 6 })
    .backgroundColor(this.palette.subtle)
    .borderRadius(12)
    .border({ width: 0.5, color: this.palette.line })
    .gesture(
      PanGesture({ direction: PanDirection.Left, distance: 45 })
        .onActionEnd((): void => {
          if (this.online) void this.onQueue(item, 'remove');
        }),
    );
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
        TurnDots({ phase: 'chase', color: this.palette.warning, dotGridSize: 14 });
      } else {
        YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.attDot });
      }
      Column({ space: 1 }) {
        Text(this.heldText(item))
          .fontColor(this.palette.ink2)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.heldSubtitle(item))
          .fontColor(this.palette.ink3)
          .fontSize(scaledFont(11.5, this.textSizeIndex))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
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
        this.expanded = true;
      })
      .gesture(
        PanGesture({ direction: PanDirection.Up, distance: 20 })
          .onActionEnd((): void => {
            this.expanded = true;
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
                  this.expanded = false;
                });
              }
            }
            .width('100%')
            .padding({ left: 4, right: 4 });
          }

          Scroll() {
            Column({ space: 5 }) {
              ForEach(this.queuedMessages, (item: QueuedMessage) => {
                this.QueuedRow(item);
              }, (item: QueuedMessage): string => `${item.id}:${item.sendable}:${item.textOnly}:${item.text.length}`);

              ForEach(this.heldMessages, (item: HeldMessage) => {
                this.HeldRow(item);
              }, (item: HeldMessage): string => `${item.id}:${item.sending === true ? '1' : '0'}:${item.switchTo?.agentId ?? ''}`);
            }
            .width('100%');
          }
          .width('100%')
          .constraintSize({ maxHeight: 196 })
          .scrollBar(BarState.Off);
        }
      }
      .width('100%')
      .padding({ left: 10, right: 10, bottom: 6 });
    }
  }
}
