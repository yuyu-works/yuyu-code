// Inline tool permission approval card and collapsed AnsweredLine,
// ported from Kettu for iOS RequestCards.swift.

import {
  isDestructivePermission,
  isPermissionCancelled,
  isSessionApproval,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  parseMarkdown,
  permissionAllows,
  permissionRiskOf,
  permissionSubject,
  permissionTitle,
  permissionWasAllowed,
  wordedText,
} from '@yuyu/kit';
import type { DiffFile, PermissionOption, PermissionRequest, PermissionRisk } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { sessionStrings } from '../theme/SessionStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AskedAccessRows, showsAskedAccess } from './AskedAccessRows';
import { DiffBlock } from './DiffBlock';
import { YuyuIcon } from './YuyuIcon';
import { MarkdownText } from './MarkdownText';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import {
  permissionOptionLabel,
  RequestAgentHeading,
  RequestDoneLine,
  RequestReasonBar,
  RequestWaitingFooter,
} from './RequestCardParts';
import type { DoneLineTone } from './RequestCardParts';

interface DiffLineTotals {
  added: number;
  removed: number;
}

@Component
export struct ApprovalCard {
  @Prop request: PermissionRequest;
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop folder: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop online: boolean = true;
  @Prop isDark: boolean = false;
  @Prop answersInDock: boolean = false;
  @State note: string = '';
  @State fullDiffOpen: boolean = false;
  @State expandedSettled: boolean = false;
  @State private pendingRev: number = 0;
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  onRespond: (requestId: string, optionId: string, note?: string) => Promise<void> = async () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;

  aboutToDisappear(): void {
    this.pending.dispose();
  }

  private isBusy(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isGroupPending('approval');
  }

  private isOptionSpinning(optionId: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(optionId);
  }

  private kindIcon(): string {
    switch (this.request.toolKind) {
      case 'execute': return 'terminal';
      case 'edit':
      case 'move': return 'edit';
      case 'delete': return 'trash';
      case 'read': return 'file';
      case 'fetch': return 'globe';
      case 'search': return 'search';
      default: return 'sparkles';
    }
  }

  private wantsVerb(): string {
    const s = requestStrings(this.strings.language);
    switch (this.request.toolKind) {
      case 'execute': return s.runCommand;
      case 'edit': return s.editFile;
      case 'delete': return s.deleteFile;
      case 'move': return s.moveFile;
      case 'read': return s.readFile;
      case 'fetch': return s.fetchUrl;
      default: return this.request.title.length > 0 ? permissionTitle(this.request, this.strings.language) : s.runAction;
    }
  }

  private headingText(): string {
    const s = requestStrings(this.strings.language);
    const agent = this.agentName.length > 0 ? this.agentName : (this.agentId.length > 0 ? this.agentId : yuyuUiCopy(this.strings.language).agentFallback);
    return s.wantsTo.replace('{agent}', agent).replace('{what}', this.wantsVerb());
  }

  private subjectText(): string {
    return permissionSubject(this.request, this.folder, this.strings.language);
  }

  private riskLevel(): PermissionRisk {
    return permissionRiskOf(this.request);
  }

  private isDestructive(): boolean {
    return isDestructivePermission(this.request);
  }

  private riskBadgeText(): string {
    const risk = this.riskLevel();
    const s = requestStrings(this.strings.language);
    if (risk === 'destructive') return s.destructive;
    if (risk === 'risky') return s.risky;
    return '';
  }

  private allDiffs(): DiffFile[] {
    if (this.request.diffs !== undefined && this.request.diffs.length > 0) return this.request.diffs;
    return this.request.diff !== undefined ? [this.request.diff] : [];
  }

  private diffCounts(): DiffLineTotals {
    const list = this.allDiffs();
    let added = 0;
    let removed = 0;
    for (let i = 0; i < list.length; i++) {
      added += list[i].added;
      removed += list[i].removed;
    }
    const result: DiffLineTotals = { added, removed };
    return result;
  }

  private orderedInlineOptions(): PermissionOption[] {
    const destructive = this.isDestructive();
    const opts = destructive
      ? this.request.options.filter((o: PermissionOption): boolean => o.kind !== 'allow_always')
      : this.request.options;
    const deny = opts.find((o: PermissionOption): boolean => !permissionAllows(o.kind));
    const always = destructive ? undefined : opts.find((o: PermissionOption): boolean => o.kind === 'allow_always');
    const once = opts.find((o: PermissionOption): boolean => o.kind === 'allow_once');
    const out: PermissionOption[] = [];
    const seen = new Set<string>();
    const add = (opt: PermissionOption | undefined): void => {
      if (opt !== undefined && !seen.has(opt.optionId)) {
        seen.add(opt.optionId);
        out.push(opt);
      }
    };
    add(deny);
    for (let i = 0; i < opts.length; i++) {
      const o = opts[i];
      if (o !== deny && o !== always && o !== once) add(o);
    }
    add(always);
    add(once);
    return out;
  }

  private isDestructiveAllowOnce(option: PermissionOption): boolean {
    return this.isDestructive() && option.kind === 'allow_once';
  }

  private wasCancelled(): boolean {
    return isPermissionCancelled(this.request.resolvedOptionId, this.request.resultKind);
  }

  private settledTone(): DoneLineTone {
    if (this.wasCancelled()) return 'muted';
    if (this.request.toolStatus === 'error') return 'danger';
    if (this.request.resultKind === 'withdrawn') return 'muted';
    return permissionWasAllowed(this.request) ? 'ok' : 'danger';
  }

  private settledIcon(): string {
    if (this.wasCancelled() || this.request.resultKind === 'withdrawn') return 'minus-circle';
    return permissionWasAllowed(this.request) ? 'check-circle' : 'x-circle';
  }

  private settledText(): string {
    const s = requestStrings(this.strings.language);
    const allowed = permissionWasAllowed(this.request);
    let prefix = s.allowed;
    if (this.wasCancelled()) prefix = s.cancelled;
    else if (this.request.resultKind === 'withdrawn') prefix = s.withdrawn;
    else if (!allowed) prefix = s.denied;
    else if (this.request.resolvedOptionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) prefix = s.alwaysAllowForBot;
    else if (isSessionApproval(this.request.resolvedOptionId, this.request.resultKind)) prefix = s.allowForSession;
    else if (this.request.resultKind === 'allow_always') prefix = s.alwaysAllow;
    else if (this.request.resultLabel !== undefined && this.request.resultLabel.length > 0) {
      prefix = wordedText(this.request.resultMessage, this.request.resultLabel, this.strings.language);
    }
    const subj = this.subjectText();
    const tail = allowed && this.request.toolStatus === 'error' ? ` · ${s.failed}` : '';
    return subj.length > 0 ? `${prefix} · ${subj}${tail}` : `${prefix}${tail}`;
  }

  private hasSettledDetails(): boolean {
    return this.allDiffs().length > 0 || (this.request.toolOutput?.length ?? 0) > 0 ||
      (this.request.command?.length ?? 0) > 0 || (this.request.description?.length ?? 0) > 0 ||
      (this.request.answeredNote?.length ?? 0) > 0;
  }

  private respond(option: PermissionOption): void {
    if (!this.online || this.isBusy()) return;
    const noteArg = option.takesNote ? this.note : undefined;
    void this.pending.run(
      option.optionId,
      async (): Promise<void> => {
        await this.onRespond(this.request.requestId, option.optionId, noteArg);
      },
      {
        groupKey: 'approval',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  @Builder
  private FullDiffSheet() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(this.subjectText())
            .fontSize(scaledFont(16, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Row({ space: 6 }) {
            Text(`+${this.diffCounts().added}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.added);
            Text(`-${this.diffCounts().removed}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.removed);
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        Button(requestStrings(this.strings.language).close)
          .height(32)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(16)
          .onClick((): void => { this.fullDiffOpen = false; });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 14, bottom: 12 })
      .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle });

      Scroll() {
        Column({ space: 12 }) {
          ForEach(this.allDiffs(), (diff: DiffFile, idx: number) => {
            DiffBlock({ diff, palette: this.palette, textSizeIndex: this.textSizeIndex });
          }, (diff: DiffFile, idx: number): string => `${diff.path}:${idx}`);
        }
        .width('100%')
        .padding(14);
      }
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }

  build() {
    if (this.request.resolvedOptionId !== undefined) {
      Column({ space: 6 }) {
        RequestDoneLine({
          icon: this.settledIcon(),
          tone: this.settledTone(),
          text: this.settledText(),
          deviceName: this.request.answeredDevice?.name ?? '',
          expandable: this.hasSettledDetails(),
          expanded: this.expandedSettled,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onToggleExpand: (): void => { this.expandedSettled = !this.expandedSettled; },
        });

        if (this.expandedSettled) {
          Column({ space: 8 }) {
            if (this.request.command !== undefined && this.request.command.length > 0) {
              Text(`$ ${this.request.command}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .width('100%')
                .padding(9)
                .backgroundColor(this.palette.codeBlock)
                .borderRadius(9);
            }
            if (this.request.description !== undefined && this.request.description.length > 0) {
              RequestReasonBar({ reason: this.request.description, palette: this.palette, textSizeIndex: this.textSizeIndex });
            }
            if (this.request.answeredNote !== undefined && this.request.answeredNote.length > 0) {
              Text(this.request.answeredNote)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .width('100%');
            }
            ForEach(this.allDiffs(), (diff: DiffFile, idx: number) => {
              DiffBlock({ diff, palette: this.palette, textSizeIndex: this.textSizeIndex });
            }, (diff: DiffFile, idx: number): string => `settled-${diff.path}:${idx}`);
            if (this.request.toolOutput !== undefined && this.request.toolOutput.length > 0) {
              MarkdownText({
                blocks: parseMarkdown(this.request.toolOutput),
                palette: this.palette,
                language: this.strings.language,
                textSizeIndex: this.textSizeIndex,
                onOpenArtifactLink: this.onOpenArtifactLink,
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(10)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else {
      Column({ space: 0 }) {
        Column({ space: 9 }) {
          RequestAgentHeading({
            agentId: this.agentId,
            agentName: this.agentName,
            title: this.headingText(),
            badgeText: this.riskBadgeText(),
            badgeDanger: true,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          if (this.request.diff !== undefined) {
            Row({ space: 7 }) {
              YuyuIcon({ icon: this.kindIcon(), iconSize: 15, tint: this.palette.ink3 });
              Text(this.subjectText())
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              Text(`+${this.diffCounts().added}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.added);
              Text(`-${this.diffCounts().removed}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.removed);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            Column() {
              DiffBlock({ diff: this.request.diff, palette: this.palette, textSizeIndex: this.textSizeIndex });
            }
            .width('100%')
            .constraintSize({ maxHeight: 190 })
            .clip(true);

            Text(requestStrings(this.strings.language).showFullDiff)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .padding({ top: 2, bottom: 2 })
              .onClick((): void => { this.fullDiffOpen = true; });
          } else {
            Row({ space: 8 }) {
              YuyuIcon({ icon: this.kindIcon(), iconSize: 15, tint: this.palette.ink3 });
              Text(this.subjectText())
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .maxLines(4)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .backgroundColor(this.palette.codeBlock)
            .borderRadius(11)
            .border({ width: 0.5, color: this.palette.line });
          }

          if (showsAskedAccess(this.request, this.strings.language)) {
            AskedAccessRows({
              permission: this.request,
              palette: this.palette,
              lang: this.strings.language,
              textSizeIndex: this.textSizeIndex,
            });
          }

          if (this.request.reason !== undefined && this.request.reason.length > 0 &&
            this.request.reason !== this.subjectText()) {
            RequestReasonBar({
              reason: this.request.reason,
              palette: this.palette,
              textSizeIndex: this.textSizeIndex,
            });
          } else if (this.request.description !== undefined && this.request.description.length > 0 &&
            this.request.description !== this.subjectText()) {
            RequestReasonBar({
              reason: this.request.description,
              palette: this.palette,
              textSizeIndex: this.textSizeIndex,
            });
          } else if (this.request.summary.length > 0 && this.request.summary !== this.subjectText() &&
            this.request.summary !== this.request.description) {
            RequestReasonBar({
              reason: this.request.summary,
              palette: this.palette,
              textSizeIndex: this.textSizeIndex,
            });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Column({ space: 8 }) {
            if (this.request.options.some((option: PermissionOption): boolean => option.takesNote === true)) {
              TextArea({ text: this.note, placeholder: sessionStrings(this.strings.language).note })
                .constraintSize({ minHeight: 40, maxHeight: 95 })
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onChange((text: string): void => { this.note = text; });
            }
            Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
              ForEach(this.orderedInlineOptions(), (option: PermissionOption) => {
                if (this.isDestructiveAllowOnce(option)) {
                  Button() {
                    Row({ space: 6 }) {
                      if (this.isOptionSpinning(option.optionId)) {
                        TurnDots({ phase: 'chase', color: this.palette.danger, dotGridSize: 12 });
                      }
                      Text(permissionOptionLabel(option, this.strings.language))
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.danger);
                    }
                  }
                    .backgroundColor(this.palette.card)
                    .border({ width: 0.5, color: this.palette.line })
                    .stateStyles({
                      normal: {
                        .backgroundColor(this.palette.card)
                      },
                      pressed: {
                        .backgroundColor(this.palette.dangerTint)
                      },
                    })
                    .borderRadius(10)
                    .height(36)
                    .enabled(this.online && !this.isBusy())
                    .opacity(this.online && (!this.isBusy() || this.isOptionSpinning(option.optionId)) ? 1 : 0.55)
                    .padding({ left: 13, right: 13 })
                    .margin({ right: 8, bottom: 6 })
                    .onClick((): void => this.respond(option));
                } else if (option.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) {
                  Button() {
                    Row({ space: 5 }) {
                      if (this.isOptionSpinning(option.optionId)) {
                        TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 12 });
                      } else {
                        YuyuIcon({ icon: 'bot', iconSize: 14, tint: this.palette.control });
                      }
                      Text(permissionOptionLabel(option, this.strings.language))
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.control);
                    }
                  }
                  .backgroundColor(this.palette.controlTint)
                  .border({ width: 0.5, color: this.palette.control })
                  .borderRadius(10)
                  .height(36)
                  .enabled(this.online && !this.isBusy())
                  .opacity(this.online && (!this.isBusy() || this.isOptionSpinning(option.optionId)) ? 1 : 0.55)
                  .padding({ left: 12, right: 12 })
                  .margin({ right: 8, bottom: 6 })
                  .onClick((): void => this.respond(option));
                } else {
                  Button() {
                    Row({ space: 6 }) {
                      if (this.isOptionSpinning(option.optionId)) {
                        TurnDots({
                          phase: 'chase',
                          color: option.tone === 'primary'
                            ? this.palette.primaryInk
                            : option.tone === 'danger'
                              ? this.palette.danger
                              : this.palette.ink,
                          dotGridSize: 12,
                        });
                      }
                      Text(permissionOptionLabel(option, this.strings.language))
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(
                          option.tone === 'primary'
                            ? this.palette.primaryInk
                            : option.tone === 'danger'
                              ? this.palette.danger
                              : this.palette.ink
                        );
                    }
                  }
                    .backgroundColor(
                      option.tone === 'primary'
                        ? this.palette.primaryBg
                        : option.tone === 'danger'
                          ? this.palette.dangerTint
                          : this.palette.subtle
                    )
                    .borderRadius(10)
                    .height(36)
                    .enabled(this.online && !this.isBusy())
                    .opacity(this.online && (!this.isBusy() || this.isOptionSpinning(option.optionId)) ? 1 : 0.55)
                    .padding({ left: 13, right: 13 })
                    .margin({ right: 8, bottom: 6 })
                    .onClick((): void => this.respond(option));
                }
              }, (option: PermissionOption): string => `${option.optionId}:${this.isDestructive() ? 1 : 0}`);
            }
            .width('100%');
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            palette: this.palette,
            lang: this.strings.language,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.isDestructive() ? this.palette.dangerBorder : this.palette.attRing })
      .bindSheet($$this.fullDiffOpen, this.FullDiffSheet, {
        height: SheetSize.LARGE,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.card,
      });
    }
  }
}
