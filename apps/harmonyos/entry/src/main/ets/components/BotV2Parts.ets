// Reusable Bots v2 ArkUI primitives shared across BotPage, BotPanelPage, BotTasksView,
// BotMemoryView, BotSpaceView, BotThreadCardsV2, BotSettingsPage, and NewBotPage.
// Ported 1:1 from Kettu for iOS BotRoutes.swift, BotPanelView.swift, BotTasksView.swift, and BotPage.swift.

import { common } from '@kit.AbilityKit';
import { confirmBotDiscard } from '../yuyu/YuyuBotDiscard';
import { pasteboard } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import {
  botDeliveryAvailableActions,
  botDeliveryAwaitsChoice,
  botDeliveryCanActAfterChat,
  botDeliveryCanHold,
  botDeliveryIsUnfinished,
  decodeBase64Url,
} from '@yuyu/kit';
import type {
  BotDelivery,
  BotDeliveryAction,
  BotDeliveryCheck,
  BotDeliveryStep,
  BotDeliveryStepState,
  BotExportResult,
  BotGrantLevel,
  BotPausedCall,
  BotRequestStatus,
  BotSshGrantLevel,
  BotView,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  botV2Strings,
  deliveryStepTitle,
  grantLevelShort,
  grantLevelTitle,
  relativeTimeText,
  sshLevelTitle,
} from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { worktreeStrings } from '../theme/WorktreeStrings';
import { botGrantTone, botSshTone } from '../yuyu/YuyuBotStatus';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

/** Copies plain text to the HarmonyOS pasteboard and optionally shows a toast. */
export function copyPlainText(text: string, toastMessage: string = ''): void {
  if (text.length === 0) return;
  try {
    const board = pasteboard.getSystemPasteboard();
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    void board.setData(data).then((): void => {
      if (toastMessage.length > 0) {
        showAppToast(toastMessage, '', undefined, 'copy', 2.5);
      }
    }).catch((): void => {});
  } catch {
    // Clipboard unavailable.
  }
}

/** A saved archive can authorize deletion. Only a complete write to the chosen destination counts. */
export async function saveBotExportZip(
  context: common.UIAbilityContext,
  exported: BotExportResult,
): Promise<string> {
  const bytes = decodeBase64Url(exported.bytesBase64);
  if (bytes === null || bytes.length === 0) {
    throw new Error('Invalid archive payload');
  }
  const safeName = exported.fileName.length > 0 ? exported.fileName : 'bot-backup.zip';
  const saveOpts = new picker.DocumentSaveOptions();
  saveOpts.newFileNames = [safeName];
  saveOpts.fileSuffixChoices = ['.zip'];
  const uris = await new picker.DocumentViewPicker(context).save(saveOpts);
  if (uris.length === 0 || uris[0].length === 0) return '';
  const file = await fileIo.open(uris[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    const written = await fileIo.write(file.fd, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    if (written !== bytes.byteLength) throw new Error('Incomplete archive');
  } finally {
    await fileIo.close(file);
  }
  return safeName;
}

@Component
export struct BotGrantLevelPill {
  @Prop level: BotGrantLevel = 'read';
  @Prop compact: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Text(this.compact ? grantLevelShort(this.level, this.lang) : grantLevelTitle(this.level, this.lang))
      .fontSize(scaledFont(this.compact ? 10.5 : 11.5, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(botGrantTone(this.level, this.palette).ink)
      .padding({
        left: this.compact ? 6 : 8,
        right: this.compact ? 6 : 8,
        top: this.compact ? 2.5 : 3.5,
        bottom: this.compact ? 2.5 : 3.5,
      })
      .backgroundColor(botGrantTone(this.level, this.palette).tint)
      .borderRadius(999)
      .maxLines(1);
  }
}

@Component
export struct BotSshLevelPill {
  @Prop level: BotSshGrantLevel = 'read';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Text(sshLevelTitle(this.level, this.lang))
      .fontSize(scaledFont(11, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(botSshTone(this.level, this.palette).ink)
      .padding({ left: 7, right: 7, top: 3, bottom: 3 })
      .backgroundColor(botSshTone(this.level, this.palette).tint)
      .borderRadius(999)
      .maxLines(1);
  }
}

@Component
export struct BotNotDoneStatusDot {
  @Prop status: BotRequestStatus = 'failed';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private label(): string {
    const zh = this.lang === 'zh-CN';
    if (this.status === 'failed') return zh ? '失败' : 'Failed';
    if (this.status === 'approval_timeout') return zh ? '已超时' : 'Timed out';
    return zh ? '已停止' : 'Stopped';
  }

  private ink(): string {
    if (this.status === 'failed') return this.palette.dangerStrong;
    if (this.status === 'approval_timeout') return this.palette.warning;
    return this.palette.ink2;
  }

  private tint(): string {
    if (this.status === 'failed') return this.palette.dangerTint;
    if (this.status === 'approval_timeout') return this.palette.warningTint;
    return this.palette.subtle;
  }

  build() {
    Text(this.label())
      .fontSize(scaledFont(11, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.ink())
      .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
      .borderRadius(999)
      .backgroundColor(this.tint())
      .maxLines(1);
  }
}

/**
 * Centered empty-state stage shared across Bot detail deskForm pages (Tasks / Memory / Space / Work Record),
 * ported 1:1 from iOS BotDetailEmptyStage (PR #142).
 */
@Component
export struct BotDetailEmptyStage {
  @Prop icon: string = 'task-daily';
  @Prop title: string = '';
  @Prop description: string = '';
  @Prop footnote: string = '';
  @Prop actionLabel: string = '';
  @Prop actionIcon: string = 'plus';
  @Prop actionEnabled: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onAction: () => void = () => {};

  build() {
    Column({ space: 0 }) {
      Column({ space: 0 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: this.icon, iconSize: 23, tint: this.palette.ink3 });
        }
        .width(52)
        .height(52)
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .margin({ bottom: 14 });

        Text(this.title)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center);

        if (this.description.length > 0) {
          Text(this.description)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center)
            .constraintSize({ maxWidth: 272 })
            .margin({ top: 6 });
        }

        if (this.actionLabel.length > 0) {
          Row({ space: 6 }) {
            if (this.actionIcon.length > 0) {
              YuyuIcon({ icon: this.actionIcon, iconSize: 15, tint: this.palette.primaryInk });
            }
            Text(this.actionLabel)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk);
          }
          .padding({ left: 16, right: 16, top: 9, bottom: 9 })
          .borderRadius(999)
          .backgroundColor(this.palette.primaryBg)
          .opacity(this.actionEnabled ? 1 : 0.45)
          .enabled(this.actionEnabled)
          .margin({ top: 16 })
          .onClick((): void => {
            if (this.actionEnabled) this.onAction();
          });
        }
      }
      .width('100%')
      .padding({ top: 64, bottom: 40, left: 20, right: 20 })
      .alignItems(HorizontalAlign.Center);

      if (this.footnote.length > 0) {
        Text(this.footnote)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center)
          .padding({ top: 10, bottom: 8, left: 20, right: 20 });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center);
  }
}

/** Reusable 3-state code delivery block shared by BotTaskDetailSheet and BotDeliveryCard. */
@Component
export struct BotDeliveryDetailBlock {
  private closed: boolean = false;
  @Prop delivery: BotDelivery;
  @Prop workActive: boolean = false;
  @Prop branch: string = '';
  @Prop busy: boolean = false;
  @Prop spinnerAction: string = '';
  @Prop disabledState: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop confirmsDiscard: boolean = true;
  onAction: (action: BotDeliveryAction) => void = () => {};

  aboutToDisappear(): void {
    this.closed = true;
  }

  private requestDiscard(): void {
    if (!this.confirmsDiscard) {
      this.onAction('discard');
      return;
    }
    const action = this.onAction;
    const delivery = this.delivery;
    confirmBotDiscard(this.getUIContext(), this.palette, this.lang, (): void => {
      action('discard');
    }, (): boolean => !this.closed && this.delivery === delivery && this.onAction === action);
  }

  private s() {
    return botV2Strings(this.lang);
  }

  private canActAfterChat(): boolean {
    return !this.workActive && botDeliveryCanActAfterChat(this.delivery);
  }

  private canResume(): boolean {
    return botDeliveryIsUnfinished(this.delivery) || (this.canActAfterChat() &&
      this.delivery.steps.some((step: BotDeliveryStep): boolean => step.kind !== 'cleanup'));
  }

  private stepColor(state: BotDeliveryStepState): string {
    switch (state) {
      case 'done': return this.palette.online;
      case 'running': return this.palette.fox;
      case 'failed': return this.palette.danger;
      default: return this.palette.disabled;
    }
  }

  private choiceSummary(): string {
    if (this.delivery.choice === 'merge') {
      return this.s().mergedInto.replace('{base}', this.delivery.base ?? 'base');
    }
    return this.s().pushedBranchForPr;
  }

  build() {
    Column({ space: 10 }) {
      if (this.delivery.summary.length > 0) {
        Text(this.delivery.summary)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');
      }

      if (this.delivery.files !== undefined && this.delivery.added !== undefined && this.delivery.removed !== undefined) {
        Row({ space: 8 }) {
          if (this.branch.length > 0) {
            Row({ space: 3 }) {
              YuyuIcon({ icon: 'branch', iconSize: 12, tint: this.palette.ink2 });
              Text(this.branch)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: 140 });
            }
          }
          Text(`${this.delivery.files} ${this.lang === 'zh-CN' ? '个文件' : 'files'}`)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink2);
          Text(`+${this.delivery.added}`)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.online);
          Text(`-${this.delivery.removed}`)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.danger);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }

      if (this.delivery.checks.length > 0) {
        Scroll() {
          Row({ space: 6 }) {
            ForEach(this.delivery.checks, (chk: BotDeliveryCheck, idx: number) => {
              Row({ space: 4 }) {
                YuyuIcon({
                  icon: chk.ok ? 'check' : 'close',
                  iconSize: 11,
                  tint: chk.ok ? this.palette.online : this.palette.danger,
                });
                Text(chk.count !== undefined ? `${chk.name} (${chk.count})` : chk.name)
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2);
              }
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .borderRadius(999)
              .backgroundColor(chk.ok ? this.palette.successTint : this.palette.dangerTint);
            }, (chk: BotDeliveryCheck, idx: number): string => `${idx}:${chk.name}:${chk.ok ? 1 : 0}`);
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%');
      }

      if (this.delivery.steps.length > 0) {
        Column({ space: 6 }) {
          if (this.delivery.rule !== undefined && this.delivery.rule.length > 0) {
            Text(this.delivery.rule)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
          }
          ForEach(this.delivery.steps, (step: BotDeliveryStep, idx: number) => {
            Row({ space: 8 }) {
              if (step.state === 'running') {
                TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12, reduceMotion: this.reduceMotion });
              } else {
                YuyuIcon({
                  icon: step.state === 'done' ? 'check-circle' : (step.state === 'failed' ? 'x-circle' : 'circle'),
                  iconSize: 14,
                  tint: this.stepColor(step.state),
                });
              }
              Text(deliveryStepTitle(step, this.lang))
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(step.state === 'running' ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(step.state === 'failed' ? this.palette.danger : this.palette.ink)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }, (step: BotDeliveryStep, idx: number): string => `${idx}:${step.kind}:${step.state}:${step.pr ?? ''}`);
        }
        .width('100%')
        .padding(10)
        .borderRadius(10)
        .backgroundColor(this.palette.subtle);
      }

      if (this.delivery.empty === true) {
        Text(this.s().noFileChanges)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      } else if (this.delivery.choice === 'discard') {
        Text(this.delivery.cleanedAt === undefined
          ? worktreeStrings(this.lang).discardedKept : worktreeStrings(this.lang).discardedCleaned)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      } else if (this.delivery.cleanedAt !== undefined) {
        Text(this.s().worktreeCleanedUp)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      } else if (this.canResume() && this.delivery.choice === undefined) {
        Column({ space: 8 }) {
          Text(this.s().deliveryUnfinishedNotice)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.warning)
            .width('100%');
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.spinnerAction === 'continue') {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.reduceMotion });
                }
                Text(this.s().continueDelivery)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(!this.busy && !this.disabledState)
              .onClick((): void => this.onAction('continue'));
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.spinnerAction === 'discard') {
                  TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.reduceMotion });
                }
                Text(this.s().discard)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .enabled(!this.busy && !this.disabledState)
              .onClick((): void => this.requestDiscard());
          }
          .width('100%');
        }
        .width('100%');
      } else if (botDeliveryAwaitsChoice(this.delivery) || botDeliveryIsUnfinished(this.delivery) || this.canActAfterChat()) {
        if (this.canResume()) {
          Text(this.s().deliveryUnfinishedNotice)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.warning)
            .width('100%');
        }
        Row({ space: 8 }) {
          if (botDeliveryAvailableActions(this.delivery).includes('push_pr')) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.spinnerAction === 'push_pr') {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.reduceMotion });
                }
                Text(this.s().pushAndPr)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(!this.busy && !this.disabledState)
              .onClick((): void => this.onAction('push_pr'));
          }
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              if (this.spinnerAction === 'merge') {
                TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.reduceMotion });
              }
              Text(this.s().merge)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
            .layoutWeight(1)
            .height(36)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(!this.busy && !this.disabledState)
            .onClick((): void => this.onAction('merge'));
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              if (this.spinnerAction === 'discard') {
                TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.reduceMotion });
              }
              Text(this.s().discard)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink2);
            }
          }
            .height(36)
            .padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(!this.busy && !this.disabledState)
            .onClick((): void => this.requestDiscard());
        }
        .width('100%');
      } else if (botDeliveryCanHold(this.delivery)) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 5 }) {
            if (this.spinnerAction === 'hold') {
              TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.reduceMotion });
            }
            Text(this.s().holdBeforeMerging)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
          }
        }
          .width('100%')
          .height(36)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .enabled(!this.busy && !this.disabledState)
          .onClick((): void => this.onAction('hold'));
      } else if (this.delivery.held === true && this.delivery.passedAt === undefined) {
        Row({ space: 8 }) {
          Text(this.s().heldBeforeMerging)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.warning)
            .layoutWeight(1);
          Row({ space: 5 }) {
            if (this.spinnerAction === 'continue') {
              TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.reduceMotion });
            }
            Text(this.s().continueAction)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk);
          }
            .opacity(!this.busy && !this.disabledState ? 1 : 0.45)
            .onClick((): void => {
              if (!this.busy && !this.disabledState) this.onAction('continue');
            });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      } else if (this.delivery.choice !== undefined) {
        Text(this.choiceSummary())
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}

/** Modal sheet listing external channel/webhook calls turned away while the Bot was paused. */
@Component
export struct BotPausedCallsSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop bot: BotView;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onDismiss: () => void = () => {};

  private calls(): BotPausedCall[] {
    return this.bot.pausedCalls ?? [];
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onDismiss() });

      Column({ space: 0 }) {
        Row() {
          Text(botV2Strings(this.lang).turnedAwayWhilePaused)
            .fontSize(scaledFont(16.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Button(botV2Strings(this.lang).done)
            .height(32)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.control)
            .backgroundColor(Color.Transparent)
            .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 12, top: 14, bottom: 10 })
        .alignItems(VerticalAlign.Center);

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

        if (this.calls().length === 0) {
          BotDetailEmptyStage({
            icon: 'pause',
            title: botV2Strings(this.lang).noPausedCalls,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
          });
        } else {
          List({ space: 0 }) {
            ForEach(this.calls(), (call: BotPausedCall, idx: number) => {
              ListItem() {
                Column({ space: 4 }) {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ bottom: 8 });
                  }
                  Row({ space: 6 }) {
                    YuyuIcon({
                      icon: call.source === 'webhook' ? 'link' : 'plug',
                      iconSize: 13,
                      tint: this.palette.ink2,
                    });
                    Text(call.title)
                      .fontSize(scaledFont(14.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    if (call.chatTitle !== undefined && call.chatTitle.length > 0) {
                      Text(`· ${call.chatTitle}`)
                        .fontSize(scaledFont(13, this.textSizeIndex))
                        .fontColor(this.palette.ink2)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .flexShrink(1);
                    }
                    Blank();
                    Text(relativeTimeText(call.at, this.lang))
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);

                  if (call.text.length > 0) {
                    Text(call.text)
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .maxLines(3)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .width('100%');
                  }
                }
                .width('100%')
                .padding({ left: 18, right: 18, top: 8, bottom: 10 });
              }
            }, (call: BotPausedCall): string => call.id);
          }
          .width('100%')
          .constraintSize({ maxHeight: 420 })
          .scrollBar(BarState.Off);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 22, topRight: 22 })
      .padding({ bottom: 20 + this.bottomInset });
    }
    .width('100%')
    .height('100%');
  }
}
