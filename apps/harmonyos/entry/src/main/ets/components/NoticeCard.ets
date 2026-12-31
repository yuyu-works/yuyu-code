// Thread notice card with Retry, Resume, Switch agent, Retry with backup, View usage,
// and Copy details actions, aligned with Desktop, iOS EntryViews.swift, and Android NoticeCard.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  containsArtifactLink,
  formatNoticeCopyText,
  hasAnyNoticeAction,
  noticeDescriptionOf,
  noticeTitleOf,
  parseMarkdown,
  resolveNoticeMcpServerAction,
  resolveNoticePresentation,
} from '@yuyu/kit';
import type {
  NoticeCardActions,
  NoticeMcpServerAction,
  NoticePresentation,
  NoticePrimaryAction,
  ThreadEntry,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import {
  noticeCopiedText,
  noticeCopyDetailsText,
  noticeMcpServerAccessibilityText,
  noticeMcpServerActionText,
  noticeResumeText,
  noticeRetryingText,
  noticeRetryText,
  noticeRetryWithBackupText,
  noticeSwitchAgentText,
  noticeViewUsageText,
  sessionContinueNewConversationText,
  sessionErrorDetailsText,
} from '../yuyu/YuyuSessionRecoveryText';
import { localizeTurnFailedTitle } from '../yuyu/YuyuServerCopy';
import { MarkdownText } from './MarkdownText';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct NoticeCard {
  @Prop entry: ThreadEntry;
  @Prop actions: NoticeCardActions | undefined = undefined;
  @Prop actionBusy: boolean = false;
  @Prop @Watch('onDetailTextChanged') detailText: string = '';
  @Prop showStartOver: boolean = false;
  @Prop startOverBusy: boolean = false;
  @Prop canSwitchAgent: boolean = false;
  @Prop backupName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpenLocalLink?: (rawTarget: string) => void;
  onOpenArtifactLink?: (rawUrl: string) => void;
  onRetry: () => void = () => {};
  onStartOver: () => void = () => {};
  onResume: () => void = () => {};
  onSwitchAgent: () => void = () => {};
  onRetryWithBackup: () => void = () => {};
  onViewUsage: () => void = () => {};
  onOpenMcpServer?: (serverId: string) => void;

  @State private detailExpanded: boolean = false;
  @State private copied: boolean = false;
  private copiedTimer: number = -1;

  private onDetailTextChanged(): void {
    this.detailExpanded = false;
  }

  aboutToDisappear(): void {
    clearTimeout(this.copiedTimer);
  }

  private presentation(): NoticePresentation {
    return resolveNoticePresentation(this.entry);
  }

  private cardBg(): string {
    const tone = this.presentation().tone;
    if (tone === 'error') return this.palette.dangerTint;
    if (tone === 'warning') return this.palette.warningTint;
    return this.palette.subtle;
  }

  private cardBorder(): string {
    return this.presentation().tone === 'error' ? this.palette.dangerBorder : this.palette.line;
  }

  private accentColor(): string {
    const tone = this.presentation().tone;
    if (tone === 'error') return this.palette.dangerStrong;
    if (tone === 'warning') return this.palette.warning;
    return this.palette.ink2;
  }

  private primaryAction(): NoticePrimaryAction {
    return this.actions?.primaryAction ?? null;
  }

  private allowAgentSwitch(): boolean {
    return this.actions?.allowAgentSwitch === true;
  }

  private showUsageAction(): boolean {
    return this.actions?.showUsageAction === true;
  }

  private showCopyDetails(): boolean {
    return this.actions?.showCopyDetails === true;
  }

  private mcpServerAction(): NoticeMcpServerAction | undefined {
    if (this.onOpenMcpServer === undefined) return undefined;
    return resolveNoticeMcpServerAction(this.entry);
  }

  private hasAnyActionButton(): boolean {
    return hasAnyNoticeAction(this.actions) || this.mcpServerAction() !== undefined;
  }

  private displayedTitle(): string {
    const raw = noticeTitleOf(this.entry, this.lang);
    if (raw.length === 0) return '';
    return localizeTurnFailedTitle(
      raw,
      this.entry.severity,
      this.entry.noticeCause,
      this.entry.noticeAfter,
      this.lang,
    );
  }

  private copyDetails(): void {
    const title = this.displayedTitle();
    const description = noticeDescriptionOf(this.entry, this.lang);
    const content = title.length > 0 && description.length > 0
      ? `${title}\n${description}`
      : (title.length > 0 ? title : formatNoticeCopyText(this.entry, this.lang));
    if (content.length === 0) return;
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, content);
      void pasteboard.getSystemPasteboard().setData(data).then((): void => {
        this.copied = true;
        clearTimeout(this.copiedTimer);
        this.copiedTimer = setTimeout((): void => { this.copied = false; }, 1800);
      }).catch((): void => {});
    } catch {
      // Clipboard unavailable.
    }
  }

  build() {
    Row({ space: 10 }) {
      YuyuIcon({
        icon: this.presentation().icon,
        iconSize: 17,
        tint: this.accentColor(),
      })
        .margin({ top: 2 });

      Column({ space: 4 }) {
        if (this.displayedTitle().length > 0) {
          if (containsArtifactLink(this.displayedTitle())) {
            MarkdownText({
              blocks: parseMarkdown(this.displayedTitle()),
              palette: this.palette,
              language: this.lang,
              textSizeIndex: this.textSizeIndex,
              isDark: this.isDark,
              onOpenLocalLink: this.onOpenLocalLink,
              onOpenArtifactLink: this.onOpenArtifactLink,
            });
          } else {
            Text(this.displayedTitle())
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.presentation().tone === 'error' ? this.palette.dangerStrong : this.palette.threadInk)
              .copyOption(CopyOptions.LocalDevice)
              .width('100%');
          }
        }
        if (noticeDescriptionOf(this.entry, this.lang).length > 0) {
          if (containsArtifactLink(noticeDescriptionOf(this.entry, this.lang))) {
            MarkdownText({
              blocks: parseMarkdown(noticeDescriptionOf(this.entry, this.lang)),
              palette: this.palette,
              language: this.lang,
              textSizeIndex: this.textSizeIndex,
              isDark: this.isDark,
              onOpenLocalLink: this.onOpenLocalLink,
              onOpenArtifactLink: this.onOpenArtifactLink,
            });
          } else {
            Text(noticeDescriptionOf(this.entry, this.lang))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .lineHeight(scaledFont(19, this.textSizeIndex))
              .copyOption(CopyOptions.LocalDevice)
              .width('100%');
          }
        }

        if (this.detailText.trim().length > 0) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 4 }) {
              Text(sessionErrorDetailsText(this.lang, this.detailExpanded))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2);
              YuyuIcon({
                icon: this.detailExpanded ? 'chevron-up' : 'chevron-down',
                iconSize: 13,
                tint: this.palette.ink2,
              });
            }
          }
          .backgroundColor(Color.Transparent)
          .padding({ top: 4, bottom: 2 })
          .onClick((): void => { this.detailExpanded = !this.detailExpanded; });

          if (this.detailExpanded) {
            Text(this.detailText.trim())
              .fontFamily(MONO_FONT_FAMILY)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .lineHeight(scaledFont(17, this.textSizeIndex))
              .copyOption(CopyOptions.LocalDevice)
              .width('100%')
              .padding(10)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(8);
          }
        }

        if (this.hasAnyActionButton() || this.showStartOver) {
          Flex({ wrap: FlexWrap.Wrap }) {
            if (this.primaryAction() === 'retry') {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.actionBusy && !this.startOverBusy) {
                    TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12 });
                  } else {
                    YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.ink });
                  }
                  Text(this.actionBusy && !this.startOverBusy ? noticeRetryingText(this.lang) : noticeRetryText(this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .constraintSize({ minHeight: 48 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .margin({ right: 6, top: 6 })
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(9)
              .enabled(!this.actionBusy && !this.startOverBusy)
              .opacity(this.actionBusy || this.startOverBusy ? 0.55 : 1)
              .onClick((): void => this.onRetry());
            } else if (this.primaryAction() === 'resume') {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: 'play', iconSize: 13, tint: this.palette.ink });
                  Text(noticeResumeText(this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .constraintSize({ minHeight: 48 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .margin({ right: 6, top: 6 })
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(9)
              .enabled(!this.actionBusy)
              .opacity(this.actionBusy ? 0.55 : 1)
              .onClick((): void => this.onResume());
            }

            if (this.showStartOver) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.startOverBusy) {
                    TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12 });
                  }
                  Text(sessionContinueNewConversationText(this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .constraintSize({ minHeight: 48 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .margin({ right: 6, top: 6 })
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(9)
              .enabled(!this.actionBusy && !this.startOverBusy)
              .opacity(this.actionBusy || this.startOverBusy ? 0.55 : 1)
              .onClick((): void => this.onStartOver());
            }

            if (this.allowAgentSwitch() && this.canSwitchAgent) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: 'swap', iconSize: 13, tint: this.palette.ink });
                  Text(noticeSwitchAgentText(this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .constraintSize({ minHeight: 48 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .margin({ right: 6, top: 6 })
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(9)
              .enabled(!this.actionBusy)
              .opacity(this.actionBusy ? 0.55 : 1)
              .onClick((): void => this.onSwitchAgent());
            }

            if (this.allowAgentSwitch() && this.backupName.length > 0) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.primaryInk });
                  Text(noticeRetryWithBackupText(this.lang, this.backupName))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk)
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .constraintSize({ minHeight: 48 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .margin({ right: 6, top: 6 })
              .borderRadius(9)
              .backgroundColor(this.palette.primaryBg)
              .enabled(!this.actionBusy)
              .opacity(this.actionBusy ? 0.55 : 1)
              .onClick((): void => this.onRetryWithBackup());
            }

            if (this.showUsageAction()) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: 'usage', iconSize: 13, tint: this.palette.ink });
                  Text(noticeViewUsageText(this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .constraintSize({ minHeight: 48 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .margin({ right: 6, top: 6 })
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(9)
              .onClick((): void => this.onViewUsage());
            }

            if (this.showCopyDetails()) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: this.copied ? 'check' : 'copy', iconSize: 13, tint: this.palette.ink2 });
                  Text(this.copied ? noticeCopiedText(this.lang) : noticeCopyDetailsText(this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink2)
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .constraintSize({ minHeight: 48 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .margin({ right: 6, top: 6 })
              .borderRadius(9)
              .backgroundColor(Color.Transparent)
              .onClick((): void => this.copyDetails());
            }

            if (this.mcpServerAction() !== undefined) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: 'mcp', iconSize: 13, tint: this.palette.ink });
                  Text(noticeMcpServerActionText(this.mcpServerAction()!.kind, this.lang))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .flexShrink(1);
                }
                .alignItems(VerticalAlign.Center);
              }
              .constraintSize({ minHeight: 48 })
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .margin({ right: 6, top: 6 })
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(9)
              .accessibilityText(noticeMcpServerAccessibilityText(this.mcpServerAction()!.kind, this.lang))
              .onClick((): void => {
                const action = this.mcpServerAction();
                if (action !== undefined && this.onOpenMcpServer !== undefined) {
                  this.onOpenMcpServer(action.serverId);
                }
              });
            }
          }
          .width('100%');
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .padding(12)
    .borderRadius(14)
    .backgroundColor(this.cardBg())
    .border({ width: 0.5, color: this.cardBorder() });
  }
}
