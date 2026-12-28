import { evaluateAnswerOutcome } from '../state/RequestAnswerFeedback';
// An agent's suggestion of a workflow in its conversation, or one it wrote to keep: what it plans,
// who does each step, what its tools still need and the answers, with the rest behind the button
// at its corner. Once answered it is one line.

import { isWorkflowSuggestionWaiting } from '@yuyu/kit';
import type {
  McpMarketConnection, WorkflowSuggestionItem, WorkflowSuggestionProgress, WorkflowSuggestionReply,
  WorkflowSuggestionTool,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { backSteps } from '../state/BackSteps';
import type { ThemePalette } from '../theme/Palette';
import { requestStrings } from '../theme/RequestStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { workflowCopy } from '../theme/WorkflowStrings';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { fill, returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import {
  listed, suggestedPlaces, suggestionAllows, suggestionApproval, suggestionItemText, suggestionPromise,
  suggestionPublisher, suggestionSource, suggestionStartText, suggestionSummary, suggestionTitle, suggestedName,
  toolNeeds,
} from '../yuyu/YuyuWorkflowSuggestion';
import type { SuggestedStep, ToolNeed } from '../yuyu/YuyuWorkflowSuggestion';
import { DottedGround, StepArrow } from './DottedGround';
import { DrawerBar } from './Drawer';
import { ExpandableCode } from './PermissionTargetBox';
import { RequestDoneLine } from './RequestCardParts';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { WorkflowButton, WorkflowCardHead, WorkflowTextButton, WorkflowTile } from './WorkflowCardParts';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct WorkflowSuggestionCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop sessionId: string = '';
  @Prop card: WorkflowSuggestionItem;
  @Prop agentName: string = '';
  @Prop @Watch('readNeeds') online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State private needs: ToolNeed[] = [];
  @State private showingDetails: boolean = false;
  @State private file: string = '';
  @State private readingFile: boolean = false;
  @State private fileOpen: boolean = false;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => { this.pendingTick++; });
  onOpenMcpServer?: (hostId: string, serverId: string) => void;

  aboutToAppear(): void {
    this.readNeeds();
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  /** What its tools still need, by what the computer keeps; nothing is held up by what is not known. */
  readNeeds(): void {
    if (!this.online || this.card.purpose === 'save' || this.card.answer.kind !== 'waiting') return;
    const asking = this.card.tools.filter((tool: WorkflowSuggestionTool): boolean => tool.setup !== 'none');
    if (asking.length === 0) return;
    const signs = asking.some((tool: WorkflowSuggestionTool): boolean => tool.setup === 'sign-in');
    const none: Record<string, McpMarketConnection> = {};
    Promise.all([
      this.store.fetchMcpLibraryServers(this.hostId),
      signs ? this.store.fetchMcpConnections(this.hostId) : Promise.resolve(none),
    ]).then((read): void => {
      this.needs = toolNeeds(asking, read[0], read[1]);
    }).catch((): void => {});
  }

  private saves(): boolean {
    return this.card.purpose === 'save';
  }

  private starting(): boolean {
    return this.card.answer.kind === 'starting';
  }

  /** The tools that hold Start up; a retry asks the computer again instead. */
  private missing(): ToolNeed[] {
    return this.saves() || this.card.answer.kind !== 'waiting' ? [] : this.needs;
  }

  private answers(): boolean {
    return this.online && this.store.activeSummary?.archivedAt === undefined;
  }

  private busy(): boolean {
    const _tick = this.pendingTick;
    void _tick;
    return this.pendingActions.isGroupPending('workflow');
  }

  private spins(reply: WorkflowSuggestionReply): boolean {
    const _tick = this.pendingTick;
    void _tick;
    return this.pendingActions.isShowingSpinner(`wf:${reply}`);
  }

  private async submit(reply: WorkflowSuggestionReply): Promise<void> {
    if (!this.answers()) return;
    await this.pendingActions.run(
      `wf:${reply}`,
      async (): Promise<void> => {
        const outcome = await this.store.answerWorkflowSuggestion(this.sessionId, this.card.id, reply);
        const decision = evaluateAnswerOutcome(outcome, this.lang);
        if (!decision.leaveRequest) throw new Error(decision.message);
      },
      {
        groupKey: 'workflow',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private readFile(): void {
    if (this.readingFile || !this.online) return;
    this.readingFile = true;
    this.store.loadWorkflowSuggestionFile(this.sessionId, this.card.id).then((text: string): void => {
      this.file = text;
    }).catch((err: Error): void => {
      showAppToast(pendingErrorMessage(err, false, this.lang), '', undefined, 'alert-circle', 2.8);
    }).finally((): void => { this.readingFile = false; });
  }

  private kept(): boolean {
    return this.card.answer.kind === 'started' || this.card.answer.kind === 'saved';
  }

  private settledText(): string {
    const copy = requestStrings(this.lang);
    const name = this.card.title ?? suggestedName(this.card, this.lang);
    if (this.card.answer.kind === 'started') return copy.workflowStartedLine.replace('{name}', name);
    if (this.card.answer.kind === 'saved') return copy.workflowSavedLine.replace('{name}', name);
    return this.card.answer.kind === 'not_saved' ? copy.workflowNotSavedLine : copy.workflowDeclinedLine;
  }

  private items(): WorkflowSuggestionProgress[] {
    return (this.card.answer.items ?? []).filter((item: WorkflowSuggestionProgress): boolean =>
      suggestionItemText(item, this.lang).length > 0);
  }

  /** Nothing after the one that failed was tried. */
  private skipped(index: number): boolean {
    const failed = this.items().findIndex((item: WorkflowSuggestionProgress): boolean => item.state === 'failed');
    return failed >= 0 && index > failed;
  }

  private note(): string {
    const copy = returnCopy(this.lang);
    if (this.starting()) return copy.starting;
    if (this.card.answer.kind === 'failed') return copy.retryNote;
    const missing = this.missing();
    if (missing.length > 0) {
      return fill(copy.connectFirst, 'names',
        listed(missing.map((need: ToolNeed): string => need.title), this.lang));
    }
    return this.saves() ? copy.approvesSave : '';
  }

  @Builder
  private ItemMark(state: string) {
    if (state === 'running') {
      TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 14, reduceMotion: this.store.reduceMotion });
    } else {
      YuyuIcon({
        icon: state === 'done' ? 'check-circle' : state === 'failed' ? 'x-circle' : 'circle', iconSize: 16,
        tint: state === 'done' ? this.palette.ok : state === 'failed' ? this.palette.dangerStrong : this.palette.faint,
      });
    }
  }

  @Builder
  private Progress() {
    Column({ space: 9 }) {
      ForEach(this.items(), (item: WorkflowSuggestionProgress, index: number) => {
        Row({ space: 9 }) {
          Stack() {
            this.ItemMark(item.state);
          }
          .width(16)
          .height(scaledFont(20, this.store.textSizeIndex));
          Column({ space: 2 }) {
            Text(item.itemKind === 'add' && item.detail !== undefined
              ? `${suggestionItemText(item, this.lang)} · ${fill(returnCopy(this.lang).release, 'n', item.detail)}`
              : suggestionItemText(item, this.lang))
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .lineHeight(scaledFont(20, this.store.textSizeIndex))
              .fontColor(this.skipped(index) ? this.palette.ink3 : this.palette.ink);
            if (item.state === 'failed' && (item.error ?? '').length > 0) {
              Text(item.error)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .lineHeight(scaledFont(18, this.store.textSizeIndex))
                .fontColor(this.palette.danger);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);
      }, (item: WorkflowSuggestionProgress, index: number): string => `${index}:${JSON.stringify(item)}`);
    }
    .width('100%')
    .margin({ top: 12 })
    .padding({ left: 13, right: 13, top: 11, bottom: 11 })
    .borderRadius(14)
    .backgroundColor(this.palette.subtle);
  }

  @Builder
  private Tools() {
    ForEach(this.missing(), (need: ToolNeed) => {
      Row({ space: 9 }) {
        WorkflowTile({ side: 28, icon: 'mcp', markSize: 16, tint: this.palette.ink2, palette: this.palette });
        Text(need.title)
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Text(need.need === 'keys' ? returnCopy(this.lang).needsKeys : returnCopy(this.lang).signIn)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.warning)
          .maxLines(1);
        if (need.serverId.length > 0 && this.onOpenMcpServer !== undefined) {
          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 44 })
      .margin({ top: 8 })
      .accessibilityGroup(true)
      .onClick((): void => {
        if (need.serverId.length > 0) this.onOpenMcpServer?.(this.hostId, need.serverId);
      });
    }, (need: ToolNeed): string => JSON.stringify(need));
  }

  @Builder
  private Fact(label: string, value: string) {
    if (value.length > 0) {
      Row({ space: 12 }) {
        Text(label)
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width(84);
        Text(value)
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
      .padding({ top: 11, bottom: 11 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
  }

  @Builder
  private DetailsSheet() {
    Column() {
      DrawerBar({
        title: returnCopy(this.lang).details, closeLabel: workflowCopy(this.lang).close, palette: this.palette,
        isDark: this.isDark, textSizeIndex: this.store.textSizeIndex,
        onClose: (): void => { this.showingDetails = false; },
      });
      Scroll() {
        Column() {
          Text(suggestedName(this.card, this.lang))
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .lineHeight(scaledFont(22, this.store.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .width('100%');
          Text(suggestionSource(this.card, this.agentName, this.lang))
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .lineHeight(scaledFont(20, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%')
            .margin({ top: 3, bottom: 12 });
          this.Fact(returnCopy(this.lang).given, this.saves() ? '' : this.card.task);
          this.Fact(returnCopy(this.lang).publisher, suggestionPublisher(this.card, this.lang));
          this.Fact(returnCopy(this.lang).lets, suggestionAllows(this.card, this.lang));
          Row({ space: 9 }) {
            YuyuIcon({ icon: 'code', iconSize: 17, tint: this.palette.ink2 });
            Text(returnCopy(this.lang).viewFile)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            if (this.readingFile) {
              TurnDots({
                phase: 'chase', color: this.palette.ink3, dotGridSize: 14, reduceMotion: this.store.reduceMotion,
              });
            } else if (this.file.length === 0) {
              YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
            }
          }
          .width('100%')
          .constraintSize({ minHeight: 46 })
          .border({ width: { top: 0.5 }, color: this.palette.line })
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.readFile());
          if (this.file.length > 0) {
            Column() {
              ExpandableCode({
                content: this.file, open: this.fileOpen, palette: this.palette, lang: this.lang,
                textSizeIndex: this.store.textSizeIndex,
                onOpenChange: (open: boolean): void => { this.fileOpen = open; },
              });
            }
            .width('100%')
            .padding(12)
            .borderRadius(14)
            .backgroundColor(this.palette.codeBlock);
          }
          if (!this.saves() && this.card.answer.kind === 'waiting') {
            Row({ space: 9 }) {
              YuyuIcon({ icon: 'flowchart', iconSize: 17, tint: this.palette.ink2 });
              Text(returnCopy(this.lang).anotherWay)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .layoutWeight(1);
            }
            .width('100%')
            .constraintSize({ minHeight: 46 })
            .border({ width: { top: 0.5 }, color: this.palette.line })
            .opacity(this.answers() ? 1 : 0.45)
            .enabled(this.answers() && !this.busy())
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => {
              this.showingDetails = false;
              void this.submit('another');
            });
          }
          if (suggestionApproval(this.card, this.lang).length > 0) {
            Text(suggestionApproval(this.card, this.lang))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .margin({ top: 10 });
          }
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 2, bottom: 24 });
      }
      .width('100%')
      .constraintSize({ maxHeight: '70%' })
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: false });
    }
    .width('100%');
  }

  build() {
    Column() {
      if (!isWorkflowSuggestionWaiting(this.card)) {
        RequestDoneLine({
          icon: this.kept() ? 'check-circle' : 'x-circle', tone: this.kept() ? 'ok' : 'muted',
          text: this.settledText(), deviceName: this.card.device?.name ?? '', palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
      } else {
        Column() {
          WorkflowCardHead({
            icon: 'flowchart', title: suggestionTitle(this.card, this.lang),
            detail: suggestionSummary(this.card, this.lang), lines: 2, more: returnCopy(this.lang).more,
            palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            onMore: (): void => { this.showingDetails = true; },
          });
          if (this.card.workflow !== undefined && this.card.workflow.steps.length > 0) {
            SuggestedSteps({
              places: suggestedPlaces(this.card, this.lang), palette: this.palette, isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex,
            })
              .margin({ top: 13 });
          }
          if (!this.saves()) {
            Text(suggestionPromise(this.card, this.lang))
              .fontSize(scaledFont(15.5, this.store.textSizeIndex))
              .lineHeight(scaledFont(23, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .width('100%')
              .margin({ top: 11 });
          }
          if (this.items().length > 0) {
            this.Progress();
          } else {
            this.Tools();
          }
          Row({ space: 10 }) {
            WorkflowButton({
              label: this.saves() ? returnCopy(this.lang).notNow : returnCopy(this.lang).doHere,
              busy: this.spins(this.saves() ? 'not_save' : 'decline'),
              usable: this.answers() && !this.starting() && !this.busy(), palette: this.palette,
              textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
              onTap: (): void => { void this.submit(this.saves() ? 'not_save' : 'decline'); },
            }).layoutWeight(1);
            WorkflowButton({
              label: suggestionStartText(this.card, this.lang), primary: true,
              busy: this.starting() || this.spins(this.saves() ? 'save' : 'start'),
              usable: this.answers() && !this.busy() && this.missing().length === 0, palette: this.palette,
              textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
              onTap: (): void => { void this.submit(this.saves() ? 'save' : 'start'); },
            }).layoutWeight(1);
          }
          .width('100%')
          .margin({ top: 14 });
          if (this.note().length > 0) {
            Text(this.note())
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .lineHeight(scaledFont(18, this.store.textSizeIndex))
              .fontColor(this.missing().length > 0 ? this.palette.warning : this.palette.ink3)
              .textAlign(TextAlign.Center)
              .width('100%')
              .margin({ top: 11 });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 14, right: 14, top: 13, bottom: 14 })
        .borderRadius(18)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%')
    .bindSheet($$this.showingDetails, this.DetailsSheet, {
      height: SheetSize.FIT_CONTENT,
      dragBar: true,
      showClose: false,
      backgroundColor: this.palette.card,
      onWillAppear: (): void => backSteps.notifyCover(),
    });
  }
}

/** The steps from left to right on dotted paper, who does each over its name. */
@Component
struct SuggestedSteps {
  @Prop places: SuggestedStep[][] = [];
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @State private tall: number = 0;

  private across(): number {
    return Math.max(1, Math.min(this.textSizeIndex > 4 ? 2 : 4, this.places.length));
  }

  private lines(): number[] {
    const starts: number[] = [];
    for (let i = 0; i < this.places.length; i += this.across()) starts.push(i);
    return starts;
  }

  private columns(): number[] {
    return Array.from<number, number>({ length: this.across() }, (_value: number, index: number): number => index);
  }

  @Builder
  private Place(steps: SuggestedStep[]) {
    Column({ space: 10 }) {
      ForEach(steps, (step: SuggestedStep) => {
        Column({ space: 7 }) {
          WorkflowTile({
            side: 30, raised: true, who: step.who, markSize: 15, palette: this.palette, isDark: this.isDark,
          });
          Text(step.name)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .lineHeight(scaledFont(18, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .width('100%');
      }, (step: SuggestedStep): string => JSON.stringify(step));
    }
    .width('100%');
  }

  @Builder
  private Arrow(shown: boolean) {
    Stack() {
      if (shown) {
        StepArrow({ color: this.palette.lineStrong });
      }
    }
    .width(18)
    .height(30);
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      DottedGround({ palette: this.palette, isDark: this.isDark }).height(this.tall);
      Column({ space: 14 }) {
        ForEach(this.lines(), (start: number) => {
          Row() {
            ForEach(this.columns(), (column: number) => {
              if (column > 0) {
                this.Arrow(start + column < this.places.length);
              }
              Stack({ alignContent: Alignment.TopEnd }) {
                if (start + column < this.places.length) {
                  this.Place(this.places[start + column]);
                }
                if (column === this.across() - 1 && start + column + 1 < this.places.length) {
                  // It goes on in the next line, past the edge.
                  Stack() {
                    this.Arrow(true);
                  }
                  .translate({ x: 18 });
                }
              }
              .layoutWeight(1);
            }, (column: number): string => `${column}:${JSON.stringify(this.places[start + column] ?? [])}`);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);
        }, (start: number): string => `${start}/${this.across()}/${this.textSizeIndex}:${JSON.stringify(this.places)}`);
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 14, bottom: 12 })
      .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
        if (typeof next.height === 'number') this.tall = next.height;
      });
    }
    .width('100%')
    .borderRadius(14)
    .backgroundColor(this.palette.codeBlock)
    .clip(true)
    .accessibilityGroup(true);
  }
}
