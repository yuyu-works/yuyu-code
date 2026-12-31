// Inline tool permission approval card and collapsed AnsweredLine,
// ported from Kettu for iOS RequestCards.swift.

import { backSteps } from '../state/BackSteps';
import {
  ASKED_ACCESS_FOLD_LIMIT,
  askedAccess,
  AnswerPause,
  boxAllowStep,
  foldedAllowStep,
  hostMessage,
  isDestructivePermission,
  listHasHidden,
  permissionDiffHasHidden,
  permissionDiffs,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_READ_ONLY_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
  parseMarkdown,
  mayAllowPermission,
  permissionAllows,
  SIGHT_STEPS,
  TargetSight,
  permissionOpenKey,
  permissionToVerify,
  permissionRiskOf,
  rejectOnceFirst,
  permissionTarget,
  permissionTargetLine,
  permissionTitle,
  requestVerdict,
  wordedText,
} from '@yuyu/kit';
import type { AllowStep, DiffFile, PermissionOption, PermissionRequest, PermissionRisk } from '@yuyu/kit';
import { resolveProtectedPalette } from '../theme/Palette';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { ownAnswers } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { sessionStrings } from '../theme/SessionStrings';
import { formatFileCount, yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { scaledFont } from '../theme/Typography';
import { AskedAccessRows, showsAskedAccess } from './AskedAccessRows';
import { ANSWER_WAIT_OPACITY } from './AnswerSwitch';
import { DiffBlock } from './DiffBlock';
import { YuyuIcon } from './YuyuIcon';
import { MarkdownText } from './MarkdownText';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { confirmAllowUnseen, PermissionTargetBox } from './PermissionTargetBox';
import {
  permissionOptionLabel,
  ReadOnlyStepScope,
  RequestAgentHeading,
  RequestDoneLine,
  RequestWaitingFooter,
} from './RequestCardParts';
import type { DoneLineTone } from './RequestCardParts';

interface DiffLineTotals {
  added: number;
  removed: number;
}

@Component
export struct ApprovalCard {
  private closed: boolean = false;
  @Prop @Watch('syncSight') request: PermissionRequest;
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop folder: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop online: boolean = true;
  @Prop isDark: boolean = false;
  @Prop answersInDock: boolean = false;
  @Prop fieldAnchorPrefix: string = '';
  @State note: string = '';
  @State fullDiffOpen: boolean = false;
  @State expandedSettled: boolean = false;
  @State private pendingRev: number = 0;
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  @State @Watch('syncSight') openedKey: string = '';
  @State accessOpenedKey: string = '';
  @State @Watch('syncSight') diffOpenedKey: string = '';
  private sight: TargetSight = new TargetSight();
  @State answersWait: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
  });
  onRespond: (requestId: string, optionId: string, note?: string) => Promise<void> = async () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.pause.dispose();
    this.pending.dispose();
    this.sight.forget();
  }

  private targetAndDiffShownWhole(): boolean {
    return mayAllowPermission(this.request, this.targetOpen() ? 'open' : 'box', this.folder) && !this.hasHiddenDiff();
  }

  syncSight(): void {
    if (this.request.resolvedOptionId !== undefined || this.allDiffs().length === 0) {
      this.sight.forget();
    } else {
      this.sight.sync(permissionOpenKey(this.request), this.targetAndDiffShownWhole());
    }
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

  onFieldFocus: (fieldId: string) => void = () => {};
  onFieldBlur: (fieldId: string) => void = () => {};

  private noteFieldId(): string {
    return this.fieldAnchorPrefix.length > 0 ? `${this.fieldAnchorPrefix}:note` : '';
  }

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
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

  /** The target on one line, for places that show it whole elsewhere or on a tap. */
  private subjectText(): string {
    return permissionTargetLine(permissionTarget(this.request, this.folder), this.strings.language === 'zh-CN');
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
    return permissionDiffs(this.request);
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

  private targetOpen(): boolean {
    return this.openedKey === permissionOpenKey(this.request);
  }

  private setTargetOpen(open: boolean): void {
    const wasOpen = this.targetOpen();
    this.openedKey = open ? permissionOpenKey(this.request) : '';
    if (open && !wasOpen && this.request.resolvedOptionId === undefined) this.pause.reveal();
    this.syncSight();
  }

  private accessOpen(): boolean {
    return this.accessOpenedKey === permissionOpenKey(this.request);
  }

  private setAccessOpen(open: boolean): void {
    if (open && this.hasHiddenAccess()) this.pause.reveal();
    this.accessOpenedKey = open ? permissionOpenKey(this.request) : '';
  }

  private diffOpen(): boolean {
    return this.diffOpenedKey === permissionOpenKey(this.request);
  }

  private setDiffOpen(open: boolean): void {
    if (open && this.hasHiddenDiff()) this.pause.reveal();
    this.diffOpenedKey = open ? permissionOpenKey(this.request) : '';
    this.syncSight();
  }

  private hasHiddenAccess(): boolean {
    return listHasHidden(askedAccess(this.request, this.strings.language).length, ASKED_ACCESS_FOLD_LIMIT, this.accessOpen());
  }

  private hasHiddenDiff(): boolean {
    return permissionDiffHasHidden(this.request, this.diffOpen());
  }

  private expandAll(): void {
    this.setTargetOpen(true);
    this.setAccessOpen(true);
    this.setDiffOpen(true);
  }

  private allowStep(): AllowStep {
    const base = boxAllowStep(this.request, this.targetOpen(), true, this.folder);
    return foldedAllowStep(base, this.hasHiddenAccess() || this.hasHiddenDiff());
  }

  /** Without its command a request is answered here only, also while the buttons at the bottom stand in for the rest. */
  private showsAnswers(): boolean {
    return !this.answersInDock || this.allowStep() === 'warn';
  }

  private orderedInlineOptions(): PermissionOption[] {
    const destructive = this.isDestructive();
    const step = this.allowStep();
    const mayAllow = step === 'now' || step === 'warn';
    const opts = this.request.options.filter((o: PermissionOption): boolean =>
      permissionAllows(o.kind) ? mayAllow && !(destructive && o.kind === 'allow_always') : true);
    const deny = rejectOnceFirst(opts).find((o: PermissionOption): boolean => !permissionAllows(o.kind));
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

  private settledTone(): DoneLineTone {
    const verdict = requestVerdict(this.request);
    if (verdict === 'cancelled' || verdict === 'withdrawn') return 'muted';
    if (verdict === 'denied' || this.request.toolStatus === 'error') return 'danger';
    return verdict === 'allowed' ? 'ok' : 'muted';
  }

  private settledIcon(): string {
    const verdict = requestVerdict(this.request);
    if (verdict === 'allowed') return 'check-circle';
    return verdict === 'denied' ? 'x-circle' : 'minus-circle';
  }

  private settledText(): string {
    const s = requestStrings(this.strings.language);
    const verdict = requestVerdict(this.request);
    let prefix = s.allowed;
    if (verdict === 'cancelled') prefix = s.cancelled;
    else if (verdict === 'withdrawn') prefix = s.withdrawn;
    else if (verdict === 'denied') prefix = s.denied;
    else if (verdict === 'unknown') prefix = s.answered;
    else if (this.request.resultKind === 'allow_always' && this.request.resolvedOptionId === KETTU_ALLOW_READ_ONLY_OPTION_ID) {
      prefix = wordedText(hostMessage('permission.allowReadOnly'), s.allowed, this.strings.language);
    }
    else if (this.request.resolvedOptionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) prefix = s.alwaysAllowForBot;
    else if (
      this.request.resolvedOptionId === KETTU_ALLOW_SESSION_OPTION_ID ||
      (this.request.resultKind === 'allow_always' && (
        this.request.resolvedOptionId === 'allow_session' ||
        this.request.resolvedOptionId === 'allow_for_session' ||
        this.request.resolvedOptionId === 'allow_permissions_session' ||
        this.request.resolvedOptionId === 'kettu:allow-session'
      ))
    ) prefix = s.allowForSession;
    else if (this.request.resultKind === 'allow_always') prefix = s.alwaysAllow;
    else if (this.request.resultLabel !== undefined && this.request.resultLabel.length > 0) {
      prefix = wordedText(this.request.resultMessage, this.request.resultLabel, this.strings.language);
    }
    const subj = this.subjectText();
    // A call that was denied counts as failed on the computer, but it never ran.
    const ran = verdict === 'allowed' || verdict === 'unknown';
    const tail = ran && this.request.toolStatus === 'error' ? ` · ${s.failed}` : '';
    return subj.length > 0 ? `${prefix} · ${subj}${tail}` : `${prefix}${tail}`;
  }

  private hasSettledDetails(): boolean {
    // The line above is one line long, so the whole target always stands below it.
    return true;
  }

  private respond(option: PermissionOption): void {
    if (this.closed || !this.hostForeground || this.answersWait || !this.online || this.isBusy() ||
      this.request.resolvedOptionId !== undefined) return;
    if (permissionAllows(option.kind)) {
      const step = this.allowStep();
      if (step === 'warn') {
        const key = permissionToVerify(this.request, option.optionId);
        if (key === undefined) return;
        const respond = this.onRespond;
        confirmAllowUnseen(this.getUIContext(), this.request, this.strings.language, (): void => {
          this.send(option);
        }, (): boolean => !this.closed && this.onRespond === respond &&
          this.request.resolvedOptionId === undefined && permissionToVerify(this.request, option.optionId) === key);
        return;
      }
      if (step !== 'now') return;
    }
    this.send(option);
  }

  private send(option: PermissionOption): void {
    if (this.closed || !this.hostForeground || this.answersWait || !this.online || this.isBusy() ||
      this.request.resolvedOptionId !== undefined) return;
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
            .fontColor((this.request.resolvedOptionId !== undefined ? this.palette : this.approvalPalette()).ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Row({ space: 6 }) {
            Text(`+${this.diffCounts().added}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor((this.request.resolvedOptionId !== undefined ? this.palette : this.approvalPalette()).added);
            Text(`-${this.diffCounts().removed}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor((this.request.resolvedOptionId !== undefined ? this.palette : this.approvalPalette()).removed);
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        Button(requestStrings(this.strings.language).close)
          .height(32)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor((this.request.resolvedOptionId !== undefined ? this.palette : this.approvalPalette()).ink)
          .backgroundColor((this.request.resolvedOptionId !== undefined ? this.palette : this.approvalPalette()).subtle)
          .borderRadius(16)
          .onClick((): void => { this.fullDiffOpen = false; });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 14, bottom: 12 })
      .border({ width: { bottom: 0.5 }, color: (this.request.resolvedOptionId !== undefined ? this.palette : this.approvalPalette()).lineSubtle });

      Scroll() {
        Column({ space: 12 }) {
          ForEach(this.allDiffs(), (diff: DiffFile, idx: number) => {
            DiffBlock({ diff, palette: (this.request.resolvedOptionId !== undefined ? this.palette : this.approvalPalette()), textSizeIndex: this.textSizeIndex, language: this.strings.language });
          }, (diff: DiffFile, idx: number): string => `${diff.path}:${idx}`);
        }
        .width('100%')
        .padding(14);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor((this.request.resolvedOptionId !== undefined ? this.palette : this.approvalPalette()).card);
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
            PermissionTargetBox({
              request: this.request,
              folder: this.folder,
              open: this.targetOpen(),
              waiting: false,
              palette: this.palette,
              lang: this.strings.language,
              textSizeIndex: this.textSizeIndex,
              onOpenChange: (open: boolean): void => this.setTargetOpen(open),
            });
            if (this.request.answeredNote !== undefined && this.request.answeredNote.length > 0) {
              Text(this.request.answeredNote)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .width('100%');
            }
            ForEach(this.allDiffs(), (diff: DiffFile, idx: number) => {
              DiffBlock({ diff, palette: this.palette, textSizeIndex: this.textSizeIndex, language: this.strings.language });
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
            palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          Column({ space: 9 }) {
            PermissionTargetBox({
              request: this.request,
              folder: this.folder,
              open: this.targetOpen(),
              inThread: this.allDiffs().length === 0,
              palette: this.approvalPalette(),
              lang: this.strings.language,
              textSizeIndex: this.textSizeIndex,
              onOpenChange: (open: boolean): void => this.setTargetOpen(open),
            });

            if (this.allDiffs().length > 0) {
              Row({ space: 7 }) {
                YuyuIcon({ icon: this.kindIcon(), iconSize: 15, tint: this.approvalPalette().ink3 });
                if (this.allDiffs().length > 1) {
                  Text(formatFileCount(this.allDiffs().length, this.strings.language))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().ink2);
                }
                Text(`+${this.diffCounts().added}`)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().added);
                Text(`-${this.diffCounts().removed}`)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().removed);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              if (this.hasHiddenDiff()) {
                Column() {
                  DiffBlock({ diff: this.allDiffs()[0], palette: this.approvalPalette(), textSizeIndex: this.textSizeIndex, language: this.strings.language });
                }
                .width('100%')
                .constraintSize({ maxHeight: 190 })
                .clip(true);
              } else {
                Column({ space: 8 }) {
                  ForEach(this.allDiffs(), (diff: DiffFile, idx: number) => {
                    DiffBlock({ diff, palette: this.approvalPalette(), textSizeIndex: this.textSizeIndex, language: this.strings.language });
                  }, (diff: DiffFile, idx: number): string => `open-${diff.path}:${idx}`);
                }
                .width('100%');
              }

              Text(requestStrings(this.strings.language).showFullDiff)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().control)
                .padding({ top: 2, bottom: 2 })
                .onClick((): void => {
                  this.setDiffOpen(true);
                  this.fullDiffOpen = true;
                });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .onAreaChange((_old: Area, next: Area): void => {
            if (this.allDiffs().length > 0) this.sight.setCardHeight(Number(next.height));
          })
          .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
            if (this.allDiffs().length > 0) {
              this.sight.report(permissionOpenKey(this.request), part, this.targetAndDiffShownWhole());
            }
          });

          if (showsAskedAccess(this.request, this.strings.language)) {
            AskedAccessRows({
              permission: this.request,
              palette: this.approvalPalette(),
              lang: this.strings.language,
              textSizeIndex: this.textSizeIndex,
              expanded: this.accessOpen(),
              onExpandedChange: (open: boolean): void => this.setAccessOpen(open),
            });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(12);

        if (this.showsAnswers()) {
          Divider().color(this.approvalPalette().line).strokeWidth(0.5);
          Column({ space: 8 }) {
            if (this.request.options.some((option: PermissionOption): boolean => option.takesNote === true)) {
              TextArea({ text: this.note, placeholder: sessionStrings(this.strings.language).note })
                .id(this.noteFieldId())
                .constraintSize({ minHeight: 40, maxHeight: 95 })
                .fontColor(this.approvalPalette().ink)
                .placeholderColor(this.approvalPalette().faint)
                .backgroundColor(this.approvalPalette().subtle)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onFocus((): void => {
                  const id = this.noteFieldId();
                  if (id.length > 0) this.onFieldFocus(id);
                })
                .onBlur((): void => {
                  const id = this.noteFieldId();
                  if (id.length > 0) this.onFieldBlur(id);
                })
                .onDisAppear((): void => {
                  const id = this.noteFieldId();
                  if (id.length > 0) this.onFieldBlur(id);
                })
                .onChange((text: string): void => { this.note = text; });
            }
            ReadOnlyStepScope({
              options: this.orderedInlineOptions(), lang: this.strings.language,
              palette: this.approvalPalette(), textSizeIndex: this.textSizeIndex,
            });
            Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
              ForEach(this.orderedInlineOptions(), (option: PermissionOption) => {
                if (this.isDestructiveAllowOnce(option)) {
                  Button() {
                    Row({ space: 6 }) {
                      if (this.isOptionSpinning(option.optionId)) {
                        TurnDots({ phase: 'chase', color: this.approvalPalette().danger, dotGridSize: 12 });
                      }
                      Text(permissionOptionLabel(option, this.strings.language))
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().danger);
                    }
                  }
                    .backgroundColor(this.approvalPalette().card)
                    .border({ width: 0.5, color: this.approvalPalette().line })
                    .stateStyles({
                      normal: {
                        .backgroundColor(this.approvalPalette().card)
                      },
                      pressed: {
                        .backgroundColor(this.approvalPalette().dangerTint)
                      },
                    })
                    .borderRadius(10)
                    .height(36)
                    .enabled(this.online && !this.isBusy() && !this.answersWait)
                    .opacity(this.online && (!this.isBusy() || this.isOptionSpinning(option.optionId)) ? 1 : 0.55)
                    .padding({ left: 13, right: 13 })
                    .margin({ right: 8, bottom: 6 })
                    .onClick((): void => this.respond(option));
                } else if (option.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) {
                  Button() {
                    Row({ space: 5 }) {
                      if (this.isOptionSpinning(option.optionId)) {
                        TurnDots({ phase: 'chase', color: this.approvalPalette().control, dotGridSize: 12 });
                      } else {
                        YuyuIcon({ icon: 'bot', iconSize: 14, tint: this.approvalPalette().control });
                      }
                      Text(permissionOptionLabel(option, this.strings.language))
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().control);
                    }
                  }
                  .backgroundColor(this.approvalPalette().controlTint)
                  .border({ width: 0.5, color: this.approvalPalette().control })
                  .borderRadius(10)
                  .height(36)
                  .enabled(this.online && !this.isBusy() && !this.answersWait)
                  .opacity(this.online && (!this.isBusy() || this.isOptionSpinning(option.optionId)) ? 1 : 0.55)
                  .padding({ left: 12, right: 12 })
                  .margin({ right: 8, bottom: 6 })
                  .onClick((): void => { this.respond(option); });
                } else if (option.kind === 'reject_always') {
                  Button() {
                    Row({ space: 5 }) {
                      YuyuIcon({ icon: 'minus-circle', iconSize: 14, tint: this.approvalPalette().dangerStrong });
                      Text(requestStrings(this.strings.language).alwaysDeny)
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().dangerStrong);
                    }
                  }
                  .backgroundColor(this.approvalPalette().card)
                  .border({ width: 1, color: this.approvalPalette().dangerBorder })
                  .borderRadius(10)
                  .height(36)
                  .enabled(this.online && !this.isBusy() && !this.answersWait)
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
                            ? this.approvalPalette().primaryInk
                            : option.tone === 'danger'
                              ? this.approvalPalette().danger
                              : this.approvalPalette().ink,
                          dotGridSize: 12,
                        });
                      }
                      Text(permissionOptionLabel(option, this.strings.language))
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(
                          option.tone === 'primary'
                            ? this.approvalPalette().primaryInk
                            : option.tone === 'danger'
                              ? this.approvalPalette().danger
                              : this.approvalPalette().ink
                        );
                    }
                  }
                    .backgroundColor(
                      option.tone === 'primary'
                        ? this.approvalPalette().primaryBg
                        : option.tone === 'danger'
                          ? this.approvalPalette().dangerTint
                          : this.approvalPalette().subtle
                    )
                    .borderRadius(10)
                    .height(36)
                    .enabled(this.online && !this.isBusy() && !this.answersWait)
                    .opacity(this.online && (!this.isBusy() || this.isOptionSpinning(option.optionId)) ? 1 : 0.55)
                    .padding({ left: 13, right: 13 })
                    .margin({ right: 8, bottom: 6 })
                    .onClick((): void => this.respond(option));
                }
              }, (option: PermissionOption): string => `${this.request.requestId}:${option.optionId}:${option.kind}:${this.isDestructive() ? 1 : 0}`);

              if (this.allowStep() === 'open') {
                Button(requestStrings(this.strings.language).targetOpen)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk)
                  .backgroundColor(this.approvalPalette().primaryBg)
                  .borderRadius(10)
                  .height(36)
                  .enabled(!this.answersWait)
                  .padding({ left: 13, right: 13 })
                  .margin({ right: 8, bottom: 6 })
                  .onClick((): void => {
                    if (!this.answersWait) this.expandAll();
                  });
              }
            }
            .width('100%')
            .enabled(!this.answersWait)
            .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1);
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.approvalPalette().lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            palette: this.approvalPalette(),
            lang: this.strings.language,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({ width: 1, color: this.isDestructive() ? this.approvalPalette().dangerBorder : this.approvalPalette().attRing })
      .bindSheet($$this.fullDiffOpen, this.FullDiffSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.LARGE,
        dragBar: true,
        showClose: false,
        backgroundColor: this.approvalPalette().card,
      });
    }
  }
}
