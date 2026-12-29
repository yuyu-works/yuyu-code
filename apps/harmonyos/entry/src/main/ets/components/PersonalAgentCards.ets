// The cards for a job a Bot was given (#408): the receipt, which says who has it and how it is going,
// and the result, which says what came back.

import { LengthMetrics } from '@kit.ArkUI';
import {
  botJobFellThrough,
  botJobOfHandoff,
  botJobOfReceipt,
  botJobResultEntryId,
  canReassignBotJob,
  canRetryBotJob,
  formatDurationShort,
  markdownPlainText,
  parseMarkdown,
  previewableDeliverables,
  wordedText,
  yuyuPermissionBody,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  BotAvatar,
  BotJob,
  BotReceiptJob,
  BotView,
  FromHandoff,
  HandoffReply,
  MarkdownBlock,
  ThreadEntry,
} from '@yuyu/kit';
import { resolveRevisionTarget, RevisionTarget } from '../state/ArtifactRevision';
import type { AppStore } from '../state/AppStore';
import { grantLevelTitle } from '../theme/BotV2Strings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { botActionErrorWords, botJobFailureWords, botResultWords } from '../yuyu/YuyuBotRefusalText';
import {
  botJobStateText, personalAgentCopy, revisionPrompt, YuyuPersonalAgentCopy,
} from '../yuyu/YuyuPersonalAgentText';
import { copyArtifactText } from './ArtifactExportHelper';
import { BotAvatarView } from './BotAvatarView';
import { BotDeliverableList, workChatId } from './BotDeliverableList';
import { MarkdownText } from './MarkdownText';
import { BotJobSheetRequest } from './PersonalAgentSheets';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct JobAvatar {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop botName: string = '';
  /** Known where the Bot itself no longer is. */
  @Prop avatar: BotAvatar | undefined = undefined;
  @Prop avatarSize: number = 28;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  private bot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  private shown(): BotAvatar | undefined {
    return this.avatar ?? this.bot()?.avatar;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.shown() !== undefined) {
        BotAvatarView({
          avatar: this.shown()!,
          avatarSize: this.avatarSize,
          fallbackName: this.botName,
          botHostId: this.hostId,
          botId: this.botId,
          botUpdatedAt: this.bot()?.updatedAt ?? 0,
          customImageUrl: this.store.botAvatars[`${this.hostId}/${this.botId}`] ?? '',
          palette: this.palette,
          isDark: this.isDark,
          quiet: true,
          reduceMotion: this.store.reduceMotion,
        });
      } else {
        YuyuIcon({ icon: 'bot', iconSize: this.avatarSize * 0.54, tint: this.palette.ink2 });
      }
    }
    .width(this.avatarSize)
    .height(this.avatarSize)
    .borderRadius(8)
    .backgroundColor(this.shown() === undefined ? this.palette.subtle : Color.Transparent);
  }
}

// MARK: - Receipt

type HoldUp = 'none' | 'answer' | 'interrupted' | 'computer' | 'failure';
type JobDetail = 'where' | 'why' | 'sees';

/** Every job of a `bot_receipt` or `bot_handoff` entry. */
@Component
export struct PersonalAgentReceipts {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop sessionId: string;
  @Prop entry: ThreadEntry;
  @Prop highlighted: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBotChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenArtifact: (art: ArtifactSummary) => void = () => {};
  onShowResult: (entryId: string) => void = () => {};
  onOpenSheet?: (request: BotJobSheetRequest) => void;

  private places(): number[] {
    if (this.entry.botHandoff !== undefined) return [0];
    return (this.entry.botReceipt?.jobs ?? []).map((_job: BotReceiptJob, index: number): number => index);
  }

  private jobAt(index: number): BotJob {
    const context = this.store.botJobContext(this.hostId, this.sessionId);
    return this.entry.botHandoff !== undefined
      ? botJobOfHandoff(this.entry.botHandoff, context)
      : botJobOfReceipt(this.entry.botReceipt!.jobs[index], this.entry.botReceipt!.botId, context);
  }

  private resultEntryIdAt(index: number): string {
    const job = this.jobAt(index);
    return botJobResultEntryId(
      job.requestId, job.handoffId, this.store.botRequests, this.store.activeThread.entries) ?? '';
  }

  build() {
    Column({ space: 8 }) {
      // By place alone: a row made from the job itself would keep the one it was first built with.
      ForEach(this.places(), (index: number) => {
        PersonalAgentReceiptRow({
          store: this.store,
          job: this.jobAt(index),
          resultEntryId: this.resultEntryIdAt(index),
          parentSessionId: this.sessionId,
          highlighted: this.highlighted,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          onOpenSession: (fullSessionId: string): void => this.onOpenSession(fullSessionId),
          onOpenBotChat: (hostId: string, botId: string, chatId: string): void =>
            this.onOpenBotChat(hostId, botId, chatId),
          onOpenArtifact: (art: ArtifactSummary): void => this.onOpenArtifact(art),
          onShowResult: (entryId: string): void => this.onShowResult(entryId),
          onOpenSheet: this.onOpenSheet,
        });
      }, (index: number): string => String(index));
    }
    .width('100%');
  }
}

@Component
struct PersonalAgentReceiptRow {
  @ObjectLink store: AppStore;
  @Prop job: BotJob;
  /** The entry with what came back; empty while the chat has none. */
  @Prop resultEntryId: string = '';
  @Prop parentSessionId: string = '';
  @Prop highlighted: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private detailsOpen: boolean = false;
  @State private busy: boolean = false;

  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBotChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenArtifact: (art: ArtifactSummary) => void = () => {};
  onShowResult: (entryId: string) => void = () => {};
  onOpenSheet?: (request: BotJobSheetRequest) => void;

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private hostName(): string {
    return this.store.hostById(this.job.hostId)?.name ?? '';
  }

  private isReassigned(): boolean {
    return this.job.reassignedTo !== undefined;
  }

  private ended(): boolean {
    return this.job.status === 'delivered' || botJobFellThrough(this.job.status);
  }

  /** Once the result has a card of its own, that one tells what came back or why nothing did. */
  private hasResult(): boolean {
    return this.ended() && this.resultEntryId.length > 0;
  }

  private headline(): string {
    const moved = this.job.reassignedTo;
    if (moved !== undefined) {
      const name = moved.botName ?? this.store.botById(this.job.hostId, moved.botId)?.name ?? '';
      return this.copy().statusReassignedTo.replace('{name}', name.length > 0 ? name : 'Bot');
    }
    if (!this.job.handedOff) return this.copy().handledBySelf;
    return this.copy().handedTo.replace('{name}', this.job.botName.length > 0 ? this.job.botName : 'Bot');
  }

  private stateText(): string {
    if (this.job.cutOff) return this.copy().statusInterrupted;
    return botJobStateText(this.job.status, this.job.stopped, this.lang) ?? '';
  }

  private stateInk(): string {
    switch (this.job.status) {
      case 'running': return this.palette.ink2;
      case 'waiting_host': return this.palette.warning;
      case 'waiting_user': return this.palette.att;
      case 'delivered': return this.palette.success;
      case 'failed': return this.palette.dangerStrong;
      default: return this.palette.ink3;
    }
  }

  private stateIcon(): string {
    switch (this.job.status) {
      case 'waiting_host':
      case 'expired': return 'clock';
      case 'delivered': return 'check';
      case 'failed': return 'alert';
      default: return '';
    }
  }

  private edgeColor(): string {
    if (this.isReassigned()) return this.palette.lineSubtle;
    switch (this.job.status) {
      case 'waiting_user': return this.palette.attRing;
      case 'waiting_host': return this.palette.warning;
      case 'failed': return this.palette.dangerBorder;
      default: return this.palette.line;
    }
  }

  // What holds the job up, and what can be done about it

  private holdUp(): HoldUp {
    if (this.isReassigned()) return 'none';
    if (this.job.cutOff) return 'interrupted';
    if (this.job.answerChatId.length > 0) return 'answer';
    if (this.job.status === 'waiting_host') return 'computer';
    const failed = !this.hasResult() && (this.job.status === 'failed' || this.job.status === 'expired');
    return failed && (this.holdUpText().length > 0 || canRetryBotJob(this.job) || canReassignBotJob(this.job))
      ? 'failure' : 'none';
  }

  private holdUpText(): string {
    if (this.job.cutOff) return this.copy().interruptedNote;
    if (this.job.status === 'waiting_user') {
      return this.job.waitingTitle.length > 0
        ? wordedText(this.job.waitingTitleMessage, yuyuPermissionBody(this.job.waitingTitle, this.lang === 'zh-CN'), this.lang)
        : this.copy().waitingForAnswer;
    }
    if (this.job.status === 'waiting_host') {
      const name = this.job.targetHostName.length > 0 ? this.job.targetHostName : this.hostName();
      return this.copy().waitingHostNote.replace('{host}', name);
    }
    return markdownPlainText(botJobFailureWords(this.job, this.lang));
  }

  private holdUpInk(): string {
    switch (this.job.status) {
      case 'waiting_user': return this.palette.att;
      case 'waiting_host': return this.palette.warning;
      case 'failed': return this.palette.danger;
      default: return this.palette.ink2;
    }
  }

  private holdUpTint(): string {
    switch (this.job.status) {
      case 'waiting_user': return this.palette.attTint;
      case 'waiting_host': return this.palette.warningTint;
      case 'failed': return this.palette.dangerTint;
      default: return this.palette.subtle;
    }
  }

  private holdUpIcon(): string {
    if (this.job.cutOff) return 'pause';
    switch (this.job.status) {
      case 'waiting_user': return 'bell';
      case 'waiting_host': return 'wifi-off';
      case 'failed': return 'alert-circle';
      default: return 'clock';
    }
  }

  private holdUpActs(): boolean {
    return (this.holdUp() !== 'computer' && this.holdUp() !== 'interrupted') || this.job.requestId.length > 0;
  }

  private canAct(): boolean {
    return !this.busy && this.store.isHostConnected(this.job.hostId);
  }

  private async act(run: () => Promise<void>): Promise<void> {
    if (!this.canAct()) return;
    this.busy = true;
    try {
      await run();
    } catch (error) {
      this.store.showToast(botActionErrorWords(
        error instanceof Error ? error : new Error(''), this.job.botName, this.copy().jobActionFailed, this.lang,
        this.hostName()), '', undefined, 'alert-circle');
    } finally {
      this.busy = false;
    }
  }

  private retry(): void {
    void this.act(async (): Promise<void> => {
      await this.store.retryBotRequest(this.job.hostId, this.job.requestId);
    });
  }

  private cancel(): void {
    void this.act((): Promise<void> => this.store.cancelBotRequest(this.job.hostId, this.job.requestId));
  }

  private openJobSheet(kind: 'reassign' | 'switch_computer'): void {
    if (this.onOpenSheet !== undefined && this.canAct()) this.onOpenSheet({ kind, job: this.job });
  }

  private sendBack(): void {
    if (this.onOpenSheet === undefined) return;
    this.onOpenSheet({
      kind: 'send_back',
      content: {
        hostId: this.job.hostId,
        botId: this.job.botId,
        title: this.job.title,
        summary: this.job.summary,
        deliverables: this.job.deliverables,
        parentSessionId: this.parentSessionId,
      },
    });
  }

  private offersReassign(): boolean {
    return this.onOpenSheet !== undefined && canReassignBotJob(this.job) && this.holdUp() !== 'failure';
  }

  private canCancel(): boolean {
    return !this.ended() && this.job.requestId.length > 0;
  }

  private workChat(): string {
    return workChatId(this.store, this.job.hostId, this.job.sessionId, this.job.sessionHostId);
  }

  private detailLabel(detail: JobDetail): string {
    if (detail === 'where') return this.copy().detailsWhereLabel;
    return detail === 'why' ? this.copy().detailsWhyLabel : this.copy().detailsCanSeeLabel;
  }

  private detailText(detail: JobDetail): string {
    if (detail === 'where') return this.whereText();
    if (detail === 'why') return this.job.byUser ? this.copy().detailsByUserValue : this.job.routingReason;
    return this.seesText();
  }

  private whereText(): string {
    if (this.job.workspace) {
      const owner = this.job.handedOff
        ? this.job.botName : (this.store.botById(this.job.hostId, this.job.originBotId)?.name ?? this.job.botName);
      return this.copy().detailsWorkspaceValue.replace('{name}', owner.length > 0 ? owner : 'Bot');
    }
    const host = this.job.targetHostName.length > 0 ? this.job.targetHostName : this.hostName();
    return [this.job.projectName, host].filter((part: string): boolean => part.length > 0).join(' · ');
  }

  private seesText(): string {
    if (this.job.workspace) return this.copy().detailsRequestOnlyValue;
    if (this.job.projectName.length === 0 || this.job.level === undefined) return this.job.projectName;
    return `${this.job.projectName} · ${grantLevelTitle(this.job.level, this.lang)}`;
  }

  private tapHead(): void {
    if (this.isReassigned()) return;
    if (this.hasResult()) this.onShowResult(this.resultEntryId);
    else this.detailsOpen = !this.detailsOpen;
  }

  @Builder
  private MoreMenu() {
    Menu() {
      if (this.offersReassign()) {
        MenuItem({ content: this.copy().reassignAction })
          .enabled(this.canAct())
          .onClick((): void => this.openJobSheet('reassign'));
      }
      MenuItem({ content: this.detailsOpen ? this.copy().hideDetailsAction : this.copy().detailsAction })
        .onClick((): void => { this.detailsOpen = !this.detailsOpen; });
      if (this.workChat().length > 0) {
        MenuItem({ content: this.copy().openSessionAction })
          .onClick((): void => this.onOpenSession(this.workChat()));
      }
      if (this.canCancel()) {
        MenuItem({ content: this.copy().cancelTaskAction })
          .enabled(this.canAct())
          .onClick((): void => this.cancel());
      }
    }
  }

  @Builder
  private Head() {
    Row({ space: 8 }) {
      Row({ space: 10 }) {
        JobAvatar({
          store: this.store,
          hostId: this.job.hostId,
          botId: this.job.botId,
          botName: this.job.botName,
          palette: this.palette,
          isDark: this.isDark,
        })
          .opacity(this.isReassigned() ? 0.5 : 1);

        Column({ space: 3 }) {
          Flex({
            wrap: FlexWrap.Wrap,
            justifyContent: FlexAlign.SpaceBetween,
            alignItems: ItemAlign.Center,
            space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(2) },
          }) {
            Text(this.headline())
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.isReassigned() ? this.palette.ink3 : this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (!this.isReassigned() && this.stateText().length > 0) {
              Row({ space: 4 }) {
                if (this.job.status === 'running') {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.fox,
                    dotGridSize: 11,
                    reduceMotion: this.store.reduceMotion,
                  });
                } else if (this.job.status !== 'waiting_user' && this.stateIcon().length > 0) {
                  YuyuIcon({ icon: this.stateIcon(), iconSize: 13, tint: this.stateInk() });
                }
                Text(this.stateText())
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.stateInk());
                if (this.hasResult()) {
                  YuyuIcon({ icon: 'arrow-down', iconSize: 11, tint: this.stateInk() });
                }
              }
              .alignItems(VerticalAlign.Center);
            }
          }
          .width('100%');

          if (this.job.title.length > 0) {
            Text(this.job.title)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.isReassigned() ? this.palette.ink3 : this.palette.ink2)
              .decoration({
                type: this.isReassigned() ? TextDecorationType.LineThrough : TextDecorationType.None,
                color: this.palette.ink3,
              })
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%');
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
      .accessibilityGroup(true)
      .onClick((): void => this.tapHead());

      if (!this.isReassigned()) {
        if (this.offersReassign() && !this.ended()) {
          Text(this.copy().reassignAction)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 8, right: 8, top: 5, bottom: 5 })
            .borderRadius(8)
            .backgroundColor(this.palette.controlTint)
            .opacity(this.canAct() ? 1 : 0.45)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => this.openJobSheet('reassign'));
        }
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'more', iconSize: 15, tint: this.palette.ink3 });
        }
        .width(28)
        .height(28)
        .accessibilityText(this.copy().moreAction)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .bindMenu(this.MoreMenu);
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private Action(label: string, strong: boolean, offline: boolean, onTap: () => void) {
    Text(label)
      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(strong ? this.palette.control : this.palette.ink2)
      .padding({ left: 10, right: 10, top: 7, bottom: 7 })
      .borderRadius(9)
      .backgroundColor(strong ? this.palette.controlTint : this.palette.card)
      .border({ width: strong ? 0 : 0.5, color: this.palette.line })
      .opacity(offline || this.canAct() ? 1 : 0.45)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick(onTap);
  }

  @Builder
  private HoldUpStrip() {
    Column({ space: 8 }) {
      if (this.holdUpText().length > 0) {
        Row({ space: 7 }) {
          YuyuIcon({ icon: this.holdUpIcon(), iconSize: 13, tint: this.holdUpInk() })
            .margin({ top: 2 });
          Text(this.holdUpText())
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.holdUpInk())
            .maxLines(4)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);
      }
      if (this.holdUpActs()) {
        Flex({
          wrap: FlexWrap.Wrap,
          space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(6) },
        }) {
          if (this.holdUp() === 'answer') {
            this.Action(this.copy().respondAction, true, true, (): void =>
              this.onOpenBotChat(this.job.hostId, this.job.requestBotId, this.job.answerChatId));
          } else if (this.holdUp() === 'interrupted') {
            this.Action(this.copy().resumeAction, true, false, (): void => this.retry());
          } else if (this.holdUp() === 'computer') {
            if (this.onOpenSheet !== undefined) {
              this.Action(this.copy().switchComputerAction, false, false,
                (): void => this.openJobSheet('switch_computer'));
            }
            this.Action(this.copy().cancelTaskAction, false, false, (): void => this.cancel());
          } else {
            if (canRetryBotJob(this.job)) {
              this.Action(this.copy().retryTaskAction, false, false, (): void => this.retry());
            }
            if (this.onOpenSheet !== undefined && canReassignBotJob(this.job)) {
              this.Action(this.copy().handToSomeoneElse, false, false,
                (): void => this.openJobSheet('reassign'));
            }
          }
        }
        .width('100%');
      }
    }
    .width('100%')
    .padding({
      left: this.holdUpText().length > 0 ? 10 : 0,
      right: this.holdUpText().length > 0 ? 10 : 0,
      top: this.holdUpText().length > 0 ? 8 : 0,
      bottom: this.holdUpText().length > 0 ? 8 : 0,
    })
    .borderRadius(11)
    .backgroundColor(this.holdUpText().length > 0 ? this.holdUpTint() : Color.Transparent);
  }

  @Builder
  private Detail(detail: JobDetail) {
    if (this.detailText(detail).length > 0) {
      Row({ space: 8 }) {
        Text(this.detailLabel(detail))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .constraintSize({ minWidth: 78 });
        Text(this.detailText(detail))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);
    }
  }

  build() {
    Column({ space: 9 }) {
      this.Head();

      if (!this.isReassigned()) {
        if (this.holdUp() !== 'none') {
          this.HoldUpStrip();
        }
        if (!this.hasResult()) {
          if (this.job.summary.length > 0) {
            Text(markdownPlainText(this.job.summary))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%');
          }
          if (this.job.deliverables.length > 0) {
            BotDeliverableList({
              store: this.store,
              hostId: this.job.hostId,
              ownerBotId: this.job.botId,
              parentSessionId: this.parentSessionId,
              items: this.job.deliverables,
              palette: this.palette,
              lang: this.lang,
              onOpenArtifact: (art: ArtifactSummary): void => this.onOpenArtifact(art),
              onOpenSession: (fullSessionId: string): void => this.onOpenSession(fullSessionId),
            });
          }
          if (this.onOpenSheet !== undefined && previewableDeliverables(this.job.deliverables).length > 0) {
            Row() {
              this.Action(this.copy().resultSendBack, true, true, (): void => this.sendBack());
            }
            .width('100%');
          }
        }
        if (this.detailsOpen) {
          Column({ space: 6 }) {
            this.Detail('where');
            this.Detail('why');
            this.Detail('sees');
          }
          .width('100%')
          .padding({ left: 11, right: 11, top: 9, bottom: 9 })
          .borderRadius(11)
          .backgroundColor(this.palette.subtle);
        }
      }
    }
    .width('100%')
    .padding({ left: 12, right: 10, top: 10, bottom: 10 })
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({ width: this.edgeColor() === this.palette.line || this.isReassigned() ? 0.5 : 1, color: this.edgeColor() })
    .outline({ width: this.highlighted ? 2 : 0, color: this.palette.control, radius: 14 });
  }
}

// MARK: - Result

@Component
export struct PersonalAgentResultCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop result: FromHandoff;
  /** The job it belongs to, which knows how it ended when it did not finish. */
  @Prop job: BotJob;
  @Prop parentSessionId: string = '';
  @Prop highlighted: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  private blocks: MarkdownBlock[] = [];

  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenArtifact: (art: ArtifactSummary) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;
  onAskToRevise?: (target: RevisionTarget, prompt: string) => void;
  onOpenSheet?: (request: BotJobSheetRequest) => void;

  aboutToAppear(): void {
    this.blocks = parseMarkdown(this.said().trim());
  }

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private revisionTarget(): RevisionTarget | undefined {
    const prefix = this.hostId + '/';
    if (this.result.failed || !this.onAskToRevise || !this.parentSessionId.startsWith(prefix)) return undefined;
    return resolveRevisionTarget(this.store, this.hostId, this.parentSessionId.slice(prefix.length), true);
  }

  private revise(): void {
    const target = this.revisionTarget();
    if (target && this.onAskToRevise) this.onAskToRevise(target, revisionPrompt(this.result.title, this.lang));
  }

  /** The words to pass on, which a job that did not finish has none of. */
  private reply(): HandoffReply | undefined {
    return this.result.failed ? undefined : this.result.reply;
  }

  private replyWords(): string {
    return markdownPlainText(this.reply()?.text ?? '');
  }

  /** The result without the words to pass on, which stand apart. */
  private said(): string {
    return this.reply()?.rest ?? this.result.result;
  }

  private words(): string {
    return botResultWords(this.said(), this.job);
  }

  private failure(): string {
    if (!this.result.failed) return '';
    const why = botJobFailureWords(this.job, this.lang);
    return why === this.words() ? '' : markdownPlainText(why);
  }

  private isEmpty(): boolean {
    return this.words().length === 0 && this.job.deliverables.length === 0 && this.reply() === undefined;
  }

  private hasFiles(): boolean {
    return previewableDeliverables(this.job.deliverables).length > 0;
  }

  private canSendBack(): boolean {
    return this.onOpenSheet !== undefined && (this.words().length > 0 || this.hasFiles());
  }

  private failedForGood(): boolean {
    return this.result.failed && !(this.job.status === 'expired' || this.job.status === 'cancelled');
  }

  private name(): string {
    if (this.result.name.length > 0) return this.result.name;
    return this.job.botName.length > 0 ? this.job.botName : 'Bot';
  }

  private stateLine(): string {
    let words = this.copy().statusReturned;
    if (this.result.failed) {
      words = this.failedForGood()
        ? this.copy().statusFailed : (botJobStateText(this.job.status, this.job.stopped, this.lang) ?? '');
    }
    const took = this.result.tookMs >= 1000 ? formatDurationShort(this.result.tookMs, this.lang === 'zh-CN') : '';
    return took.length > 0 ? `${words} · ${this.copy().resultTook.replace('{time}', took)}` : words;
  }

  private sendBack(): void {
    if (this.onOpenSheet === undefined) return;
    this.onOpenSheet({
      kind: 'send_back',
      content: {
        hostId: this.hostId,
        botId: this.result.botId,
        title: this.result.title,
        summary: this.words(),
        reply: this.replyWords(),
        deliverables: this.job.deliverables,
        parentSessionId: this.parentSessionId,
      },
    });
  }

  private copyWords(): void {
    if (!copyArtifactText(markdownPlainText(this.words()))) return;
    this.store.showToast(this.copy().resultCopiedSummaryToast, '', undefined, 'check-circle');
  }

  private copyReply(): void {
    if (!copyArtifactText(this.replyWords())) return;
    this.store.showToast(this.copy().resultCopiedReplyToast, '', undefined, 'check-circle');
  }

  @Builder
  private ReplyBlock() {
    Row({ space: 6 }) {
      Column({ space: 2 }) {
        if ((this.reply()?.label ?? '').length > 0) {
          Text(this.reply()?.label ?? '')
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%');
        }
        Text(this.replyWords())
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .copyOption(CopyOptions.LocalDevice)
          .width('100%');
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'copy', iconSize: 15, tint: this.palette.ink3 });
      }
      .width(32)
      .height(32)
      .accessibilityText(this.copy().resultCopyReply)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => this.copyReply());
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .padding({ left: 10 })
    .border({ width: { left: 2 }, color: this.palette.line });
  }

  @Builder
  private WideAction(label: string, strong: boolean, needsHost: boolean, onTap: () => void) {
    Button({ type: ButtonType.Normal }) {
      Text(label)
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(strong ? this.palette.control : this.palette.ink)
        .maxLines(1);
    }
    .flexGrow(1)
    .height(42)
    .padding({ left: 14, right: 14 })
    .backgroundColor(strong ? this.palette.controlTint : this.palette.card)
    .border({ width: strong ? 0.8 : 0.5, color: strong ? this.palette.control : this.palette.lineStrong })
    .borderRadius(21)
    .enabled(!needsHost || this.store.isHostConnected(this.hostId))
    .opacity(!needsHost || this.store.isHostConnected(this.hostId) ? 1 : 0.45)
    .onClick(onTap);
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        JobAvatar({
          store: this.store,
          hostId: this.hostId,
          botId: this.result.botId,
          botName: this.name(),
          avatar: this.result.avatar,
          avatarSize: 22,
          palette: this.palette,
          isDark: this.isDark,
        });
        Flex({
          wrap: FlexWrap.Wrap,
          alignItems: ItemAlign.Center,
          space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(1) },
        }) {
          Text(this.name())
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.stateLine())
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.failedForGood() ? this.palette.dangerStrong : this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .accessibilityGroup(true);

      if (this.result.title.length > 0) {
        Text(this.result.title)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .width('100%');
      }

      if (this.failure().length > 0) {
        Text(this.failure())
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.failedForGood() ? this.palette.danger : this.palette.ink2)
          .width('100%');
      }

      if (this.words().length > 0) {
        MarkdownText({
          blocks: this.blocks,
          palette: this.palette,
          language: this.lang,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          onOpenArtifactLink: this.onOpenArtifactLink,
        });
        if (this.reply() === undefined) {
          Row({ space: 4 }) {
            YuyuIcon({ icon: 'copy', iconSize: 13, tint: this.palette.control });
            Text(this.copy().resultCopySummary)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.control);
          }
          .padding({ top: 4, bottom: 4, right: 8 })
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.copyWords());
        }
      } else if (!this.result.failed && this.isEmpty()) {
        Text(this.copy().resultEmpty)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      }

      if (this.job.deliverables.length > 0) {
        BotDeliverableList({
          store: this.store,
          hostId: this.hostId,
          ownerBotId: this.result.botId,
          parentSessionId: this.parentSessionId,
          items: this.job.deliverables,
          palette: this.palette,
          lang: this.lang,
          onOpenArtifact: (art: ArtifactSummary): void => this.onOpenArtifact(art),
          onOpenSession: (fullSessionId: string): void => this.onOpenSession(fullSessionId),
        });
      }

      if (this.reply() !== undefined) {
        this.ReplyBlock();
      }

      if (!this.result.failed) {
        Flex({
          wrap: FlexWrap.Wrap,
          space: { main: LengthMetrics.vp(10), cross: LengthMetrics.vp(8) },
        }) {
          if (this.revisionTarget() !== undefined) {
            this.WideAction(this.copy().resultAskToRevise, false, true, (): void => this.revise());
          }
          if (this.reply() !== undefined && !this.hasFiles()) {
            this.WideAction(this.copy().resultCopyReply, true, false, (): void => this.copyReply());
          } else if (this.canSendBack()) {
            this.WideAction(this.copy().resultSendBack, true, false, (): void => this.sendBack());
          }
        }
        .width('100%')
        .margin({ top: 2 });
      } else if (this.onOpenSheet !== undefined && canReassignBotJob(this.job)) {
        Flex() {
          this.WideAction(this.copy().handToSomeoneElse, false, true, (): void => {
            if (this.onOpenSheet !== undefined) this.onOpenSheet({ kind: 'reassign', job: this.job });
          });
        }
        .width('100%')
        .margin({ top: 2 });
      }
    }
    .width('100%')
    .padding(14)
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({
      width: this.failedForGood() ? 1 : 0.5,
      color: this.failedForGood() ? this.palette.dangerBorder : this.palette.line,
    })
    .outline({ width: this.highlighted ? 2 : 0, color: this.palette.control, radius: 16 });
  }
}
