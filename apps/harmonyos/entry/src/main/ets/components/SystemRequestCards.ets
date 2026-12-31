// System, configuration, MCP, memory, and plugin request cards & settled lines:
// - ProjectMcpCard (incl. ProjectMcpNotice & ProjectMcpLine)
// - ProjectHooksCard & ProjectHooksLine
// - McpChangeCard & McpChangeLine (with check status & Undo)
// - SettingsChangeCard & SettingsChangeLine (with expandable rows & Undo)
// - MemoryProposalCard & MemoryProposalLine
// - PluginDenialLine
// Ported from Kettu for iOS ProjectMcpCard.swift, McpChangeCards.swift, WaitingCards.swift,
// RecordLines.swift, MemoryCards.swift, and PluginThread.swift.

import {
  approvalCardCopy,
  canUndoMcpChange,
  displayYuyuToolTitle,
  folderTrustBodyText,
  folderTrustSettledText,
  folderTrustTitleText,
  canUndoSettingsChange,
  mcpChangeTurnsOn,
  projectMcpIsWhole,
  projectMcpWaits,
  SIGHT_STEPS,
  TargetSight,
  targetSightKey,
  textShownWhole,
  visibleInlineText,
  visibleText,
} from '@yuyu/kit';
import type {
  McpChangeDecision,
  McpChangeEntry,
  McpChangeSwitch,
  MemoryWriteEntry,
  PluginDenialEntry,
  ProjectHooksChoice,
  ProjectHooksEntry,
  ProjectHookSpec,
  ProjectMcpChoice,
  ProjectMcpEntry,
  ProjectMcpItem,
  ProjectMcpServer,
  SettingsChangeDecision,
  SettingsChangeEntry,
  SettingsChangeItem,
  ThreadEntry,
} from '@yuyu/kit';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { botV2Strings } from '../theme/BotV2Strings';
import { mcpStrings } from '../theme/McpStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { mcpTargetWords } from './McpChangeCards';
import { ExpandableCode } from './PermissionTargetBox';
import {
  RequestAgentHeading,
  RequestDoneLine,
  RequestWaitingFooter,
} from './RequestCardParts';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

// MARK: Project MCP & Project Settings

@Component
export struct ProjectMcpCard {
  @Prop @Watch('syncSight') entry: ProjectMcpEntry;
  @Prop agentName: string = '';
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  /** How much of the commands is on the screen, for the buttons at the bottom of the session. */
  private sight: TargetSight = new TargetSight();
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (entryId: string, decision: ProjectMcpChoice) => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
    this.sight.forget();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('project_mcp');
  }

  private isSpinning(choice: ProjectMcpChoice): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`pmcp:${choice}`);
  }

  private async submit(choice: ProjectMcpChoice): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `pmcp:${choice}`,
      async (): Promise<void> => {
        await this.onAnswer(this.entry.id, choice);
      },
      {
        groupKey: 'project_mcp',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private noticeSummary(): string {
    const parts: string[] = [];
    for (let i = 0; i < this.entry.servers.length; i++) parts.push(this.entry.servers[i].name);
    for (let i = 0; i < (this.entry.items?.length ?? 0); i++) {
      parts.push(this.entry.items![i].target);
    }
    return requestStrings(this.lang).projectMcpNotice.replace('{items}', parts.join(', '));
  }

  private isFolderTrust(): boolean {
    return this.entry.folderTrust === true;
  }

  private settledText(): string {
    if (this.isFolderTrust()) return folderTrustSettledText(this.entry.decision, this.lang);
    const s = requestStrings(this.lang);
    if (this.entry.decision === 'use') return s.projectMcpUsed;
    if (this.entry.decision === 'all') return s.projectMcpUsedAll;
    if (this.entry.decision === 'timeout') return s.timedOut;
    return s.projectMcpSkipped;
  }

  private sightKey(): string {
    const row: ThreadEntry = { id: this.entry.id, kind: 'project_mcp', createdAt: 0, projectMcp: this.entry };
    return targetSightKey(row);
  }

  syncSight(): void {
    this.sight.sync(this.sightKey(), true);
  }

  private reportSight(part: number): void {
    this.sight.report(this.sightKey(), part, true);
  }

  build() {
    if (this.entry.notice === true) {
      RequestDoneLine({
        icon: 'folder',
        tone: 'muted',
        text: this.noticeSummary(),
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
      });
    } else if (!projectMcpWaits(this.entry)) {
      RequestDoneLine({
        icon: this.entry.decision === 'use' || this.entry.decision === 'all' ? 'check-circle' : 'x-circle',
        tone: this.entry.decision === 'use' || this.entry.decision === 'all' ? 'ok' : 'muted',
        text: this.settledText(),
        deviceName: this.entry.device?.name ?? '',
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: this.isFolderTrust() || projectMcpIsWhole(this.entry) ? 'folder' : 'mcp',
            title: this.isFolderTrust()
              ? folderTrustTitleText(this.agentName || yuyuUiCopy(this.lang).agentFallback, this.lang)
              : (projectMcpIsWhole(this.entry)
                ? requestStrings(this.lang).projectSettingsTitle
                : requestStrings(this.lang).projectMcpTitle.replace('{n}', String(this.entry.servers.length))),
            palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          Text(this.isFolderTrust()
            ? folderTrustBodyText(this.agentName || yuyuUiCopy(this.lang).agentFallback, this.lang)
            : (projectMcpIsWhole(this.entry)
              ? requestStrings(this.lang).projectSettingsBody.replace('{agent}', this.agentName || yuyuUiCopy(this.lang).agentFallback)
              : requestStrings(this.lang).projectMcpBody))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.approvalPalette().ink2)
            .width('100%');

          if ((this.entry.files?.length ?? 0) > 0) {
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(this.entry.files ?? [], (f: string) => {
                Text(visibleText(f))
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.approvalPalette().ink2)
                  .padding({ left: 7, right: 7, top: 3, bottom: 3 })
                  .margin({ right: 6, bottom: 5 })
                  .backgroundColor(this.approvalPalette().subtle)
                  .borderRadius(7);
              }, (f: string): string => f);
            }
            .width('100%');
          }

          if (this.entry.servers.length > 0 || (this.entry.items?.length ?? 0) > 0) {
            Column({ space: 5 }) {
              ForEach(this.entry.servers, (srv: ProjectMcpServer) => {
                Column({ space: 1 }) {
                  Text(visibleText(srv.name))
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().ink);
                  if (srv.target.length > 0) {
                    Text(visibleText(srv.target))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.approvalPalette().ink3)
                      .wordBreak(WordBreak.BREAK_ALL);
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }, (srv: ProjectMcpServer): string => `${srv.name}:${srv.target}`);

              ForEach(this.entry.items ?? [], (item: ProjectMcpItem, idx: number) => {
                Row({ space: 6 }) {
                  Text(item.kind)
                    .fontSize(scaledFont(11, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().ink3)
                    .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                    .backgroundColor(this.approvalPalette().card)
                    .borderRadius(5);
                  Text(visibleText(item.target))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.approvalPalette().ink)
                    .wordBreak(WordBreak.BREAK_ALL)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);
              }, (_item: ProjectMcpItem, idx: number): string => `pmi-${idx}`);
            }
            .width('100%')
            .padding(10)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(11)
            .onAreaChange((_old: Area, next: Area): void => { this.sight.setCardHeight(Number(next.height)); })
          .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => this.reportSight(part));
          }

          if ((this.entry.selfRun?.length ?? 0) > 0) {
            Text(visibleText(requestStrings(this.lang).selfRunNote.replace('{names}', (this.entry.selfRun ?? []).join(', '))))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink3)
              .width('100%');
          }
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.approvalPalette().line).strokeWidth(0.5);
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('skip')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().danger, dotGridSize: 12 });
                }
                Text(this.isFolderTrust() ? approvalCardCopy(this.lang).folderTrustSkip : requestStrings(this.lang).dontUseAction)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.approvalPalette().danger);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().dangerTint)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('skip'); });
            if (!this.isFolderTrust()) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('all')) {
                    TurnDots({ phase: 'chase', color: this.approvalPalette().ink, dotGridSize: 12 });
                  }
                  Text(requestStrings(this.lang).useAllAction)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.approvalPalette().ink);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.approvalPalette().subtle)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { void this.submit('all'); });
            }
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('use')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12 });
                }
                Text(this.isFolderTrust() ? approvalCardCopy(this.lang).folderTrustAction : requestStrings(this.lang).useAction)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('use'); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.approvalPalette().lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({ palette: this.approvalPalette(), lang: this.lang, textSizeIndex: this.textSizeIndex });
        }
      }
      .width('100%')
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({ width: 0.5, color: this.approvalPalette().line });
    }
  }
}

// MARK: Project Hooks

@Component
export struct ProjectHooksCard {
  @Prop @Watch('syncSight') entry: ProjectHooksEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  /** How much of the commands is on the screen, for the buttons at the bottom of the session. */
  private sight: TargetSight = new TargetSight();
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (entryId: string, decision: ProjectHooksChoice) => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
    this.sight.forget();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('project_hooks');
  }

  private isSpinning(choice: ProjectHooksChoice): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`phooks:${choice}`);
  }

  private async submit(choice: ProjectHooksChoice): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `phooks:${choice}`,
      async (): Promise<void> => {
        await this.onAnswer(this.entry.id, choice);
      },
      {
        groupKey: 'project_hooks',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    if (this.entry.decision === 'use') return s.projectHooksRan;
    if (this.entry.decision === 'all') return s.projectHooksAlways;
    if (this.entry.decision === 'timeout') return s.timedOut;
    return s.projectHooksSkipped;
  }

  private sightKey(): string {
    const row: ThreadEntry = { id: this.entry.id, kind: 'project_hooks', createdAt: 0, projectHooks: this.entry };
    return targetSightKey(row);
  }

  syncSight(): void {
    this.sight.sync(this.sightKey(), true);
  }

  private reportSight(part: number): void {
    this.sight.report(this.sightKey(), part, true);
  }

  build() {
    if (this.entry.decision !== undefined) {
      RequestDoneLine({
        icon: this.entry.decision === 'use' || this.entry.decision === 'all' ? 'check-circle' : 'x-circle',
        tone: this.entry.decision === 'use' || this.entry.decision === 'all' ? 'ok' : 'muted',
        text: this.settledText(),
        deviceName: this.entry.device?.name ?? '',
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: 'terminal',
            title: requestStrings(this.lang).projectHooksTitle.replace('{n}', String(this.entry.hooks.length)),
            palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          Text(requestStrings(this.lang).projectHooksBody)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.approvalPalette().ink2)
            .width('100%');
          Column({ space: 5 }) {
            ForEach(this.entry.hooks, (h: ProjectHookSpec, idx: number) => {
              Row({ space: 6 }) {
                Text(visibleText(h.event))
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().ink2)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .backgroundColor(this.approvalPalette().card)
                  .borderRadius(6);
                Text(visibleText(h.target))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.approvalPalette().ink)
                  .wordBreak(WordBreak.BREAK_ALL)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);
            }, (_h: ProjectHookSpec, idx: number): string => `hk-${idx}`);
          }
          .width('100%')
          .padding(10)
          .backgroundColor(this.approvalPalette().subtle)
          .borderRadius(11)
          .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => this.reportSight(part));
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.approvalPalette().line).strokeWidth(0.5);
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('skip')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().danger, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).dontRunHooks)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.approvalPalette().danger);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().dangerTint)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('skip'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('all')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().ink, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).alwaysRunHooks)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().subtle)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('all'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('use')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).runHooks)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('use'); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.approvalPalette().lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({ palette: this.approvalPalette(), lang: this.lang, textSizeIndex: this.textSizeIndex });
        }
      }
      .width('100%')
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({ width: 1, color: this.approvalPalette().attRing });
    }
  }
}

// MARK: MCP Library Change

@Component
export struct McpChangeCard {
  @Prop @Watch('syncSight') entry: McpChangeEntry;
  @Prop hostName: string = '';
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @Prop clockOffset: number = 0;
  /** How much of the commands is on the screen, for the buttons at the bottom of the session. */
  private sight: TargetSight = new TargetSight();
  @State private pendingTick: number = 0;
  @State expandedSettled: boolean = false;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (entryId: string, decision: McpChangeDecision) => Promise<void> = async () => {};
  onUndo: (entryId: string) => Promise<void> = async () => {};
  onOpenMcpServer?: (serverId: string) => void;

  aboutToDisappear(): void {
    this.pendingActions.dispose();
    this.sight.forget();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('mcp_change');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`mcp:${action}`);
  }

  private async submit(decision: McpChangeDecision): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `mcp:${decision}`,
      async (): Promise<void> => {
        await this.onAnswer(this.entry.id, decision);
      },
      {
        groupKey: 'mcp_change',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async undo(): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      'mcp:undo',
      async (): Promise<void> => {
        await this.onUndo(this.entry.id);
      },
      {
        groupKey: 'mcp_change',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private titleText(): string {
    const s = requestStrings(this.lang);
    if (this.entry.action === 'add' && this.entry.server !== undefined) {
      return s.mcpAddTitle.replace('{name}', visibleInlineText(this.entry.server.title)).replace('{host}', this.hostName);
    }
    const what = this.entry.items.length === 1
      ? visibleInlineText(this.entry.items[0].title)
      : String(this.entry.items.length);
    return (mcpChangeTurnsOn(this.entry) ? s.mcpSwitchOnTitle : s.mcpSwitchOffTitle).replace('{what}', what);
  }

  private switchScope(item: McpChangeSwitch): string {
    return mcpTargetWords(item.target, this.lang);
  }

  private checkBadge(): string {
    const check = this.entry.outcome?.check;
    const s = requestStrings(this.lang);
    if (this.entry.action === 'add' && this.entry.outcome?.kind === 'done' && check === undefined) return s.mcpChecking;
    if (check === undefined) return '';
    if (check.state === 'connected') return s.mcpConnectedTools.replace('{n}', String(check.tools ?? 0));
    if (check.state === 'needs-sign-in') return s.mcpNeedsSignIn;
    if (check.state === 'project-only') return s.mcpProjectOnly;
    return check.reason ?? s.failed;
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    const out = this.entry.outcome;
    if (out === undefined) return '';
    if (out.kind === 'done') {
      if (out.undone === true) return s.mcpUndoneLine;
      if (this.entry.action === 'add') {
        const base = s.mcpAddedLine.replace('{name}', visibleInlineText(this.entry.server?.title ?? ''));
        const badge = this.checkBadge();
        return badge.length > 0 ? `${base} · ${badge}` : base;
      }
      return s.mcpSwitchedLine.replace('{n}', String(this.entry.items.length));
    }
    if (out.kind === 'failed') return `${s.failed}: ${out.message ?? ''}`;
    if (out.kind === 'expired') return s.timedOut;
    if (out.kind === 'ended') return mcpStrings(this.lang).endedLine;
    return s.mcpDeclinedLine;
  }

  private sightKey(): string {
    const row: ThreadEntry = { id: this.entry.id, kind: 'mcp_change', createdAt: 0, mcpChange: this.entry };
    return targetSightKey(row);
  }

  syncSight(): void {
    this.sight.sync(this.sightKey(), true);
  }

  private reportSight(part: number): void {
    this.sight.report(this.sightKey(), part, true);
  }

  build() {
    if (this.entry.outcome !== undefined) {
      Column({ space: 6 }) {
        RequestDoneLine({
          icon: this.entry.outcome.kind === 'done' && this.entry.outcome.undone !== true ? 'check-circle' : 'x-circle',
          tone: this.entry.outcome.kind === 'done' && this.entry.outcome.undone !== true
            ? 'ok' : (this.entry.outcome.kind === 'failed' ? 'danger' : 'muted'),
          text: this.settledText(),
          deviceName: this.entry.device?.name ?? '',
          trailingLabel: canUndoMcpChange(this.entry) && this.online
            ? requestStrings(this.lang).undo
            : (this.entry.action === 'add' &&
              this.entry.outcome.kind === 'done' &&
              this.entry.outcome.undone !== true &&
              this.entry.server !== undefined &&
              this.onOpenMcpServer !== undefined
              ? mcpStrings(this.lang).openAction
              : ''),
          trailingDisabled: this.isBusy(),
          trailingBusy: this.isSpinning('undo'),
          expandable: this.entry.items.length > 1,
          expanded: this.expandedSettled,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onTrailingClick: (): void => {
            if (canUndoMcpChange(this.entry) && this.online) {
              void this.undo();
            } else if (this.entry.server !== undefined && this.onOpenMcpServer !== undefined) {
              this.onOpenMcpServer(this.entry.server.serverId);
            }
          },
          onToggleExpand: (): void => { this.expandedSettled = !this.expandedSettled; },
        });

        if (this.expandedSettled && this.entry.items.length > 0) {
          Column({ space: 5 }) {
            ForEach(this.entry.items, (sw: McpChangeSwitch, idx: number) => {
              Row({ space: 6 }) {
                Text(visibleText(sw.title))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                if (this.switchScope(sw).length > 0) {
                  Text(visibleText(this.switchScope(sw)))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1);
                }
                Text((this.entry.outcome?.undone === true ? sw.from : sw.to) ? 'ON' : 'OFF')
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor((this.entry.outcome?.undone === true ? sw.from : sw.to) ? this.palette.ok : this.palette.ink3);
              }
              .width('100%');
            }, (_sw: McpChangeSwitch, idx: number): string => `mcps-${idx}`);
          }
          .width('100%')
          .padding(10)
          .backgroundColor(this.palette.subtle)
          .borderRadius(11);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: 'mcp',
            title: visibleText(this.titleText()),
            palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          if (this.entry.action === 'add' && this.entry.server !== undefined) {
            Column({ space: 5 }) {
              Row({ space: 8 }) {
                Text(this.entry.server.type === 'http'
                  ? requestStrings(this.lang).mcpRemoteLabel
                  : requestStrings(this.lang).mcpCommandLabel)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink3)
                  .width(68);
                Text(visibleText(this.entry.server.target))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.approvalPalette().ink)
                  .wordBreak(WordBreak.BREAK_ALL)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);

              if (this.entry.server.oauth === true) {
                Text(requestStrings(this.lang).mcpAuthOAuth)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2);
              }

              if (this.entry.server.values.length > 0) {
                Row({ space: 8 }) {
                  Text(requestStrings(this.lang).mcpEnvLabel)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.approvalPalette().ink3)
                    .width(68);
                  Text(visibleText(this.entry.server.values.map((v): string => v.name).join(', ')))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.approvalPalette().ink2)
                    .layoutWeight(1);
                }
                .width('100%');
              }

              Row({ space: 8 }) {
                Text(requestStrings(this.lang).mcpAgentsLabel)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink3)
                  .width(68);
                Text(visibleText(this.entry.server.agents !== undefined && this.entry.server.agents.length > 0
                  ? this.entry.server.agents.join(', ')
                  : requestStrings(this.lang).mcpAllAgents))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2)
                  .layoutWeight(1);
              }
              .width('100%');
            }
            .width('100%')
            .padding(10)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(11)
            .onAreaChange((_old: Area, next: Area): void => { this.sight.setCardHeight(Number(next.height)); })
            .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => this.reportSight(part));
          } else if (this.entry.items.length > 0) {
            Column({ space: 5 }) {
              ForEach(this.entry.items, (sw: McpChangeSwitch, idx: number) => {
                Row({ space: 6 }) {
                  Text(visibleText(sw.title))
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().ink)
                    .layoutWeight(1);
                  if (this.switchScope(sw).length > 0) {
                    Text(visibleText(this.switchScope(sw)))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.approvalPalette().ink3)
                      .maxLines(1);
                  }
                  Text(`${sw.from ? 'ON' : 'OFF'} → ${sw.to ? 'ON' : 'OFF'}`)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(sw.to ? this.approvalPalette().ok : this.approvalPalette().ink2);
                }
                .width('100%');
              }, (_sw: McpChangeSwitch, idx: number): string => `mcpw-${idx}`);
            }
            .width('100%')
            .padding(10)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(11);
          }
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.approvalPalette().line).strokeWidth(0.5);
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().danger, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).dontAction)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().danger);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.approvalPalette().dangerTint)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('decline'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('confirm')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12 });
                }
                Text(this.entry.action === 'add'
                  ? requestStrings(this.lang).mcpAddAction
                  : (mcpChangeTurnsOn(this.entry)
                    ? requestStrings(this.lang).mcpTurnOnAction
                    : requestStrings(this.lang).mcpTurnOffAction))
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.approvalPalette().primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('confirm'); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.approvalPalette().lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt,
            clockOffset: this.clockOffset,
            closes: true,
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({ width: 1, color: this.approvalPalette().attRing });
    }
  }
}

// MARK: Settings Change

@Component
export struct SettingsChangeCard {
  @Prop @Watch('syncSight') entry: SettingsChangeEntry;
  @Prop hostName: string = '';
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @State private pendingTick: number = 0;
  @Prop clockOffset: number = 0;
  @State expandedSettled: boolean = false;
  private sight: TargetSight = new TargetSight();
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (entryId: string, decision: SettingsChangeDecision) => Promise<void> = async () => {};
  onUndo: (entryId: string) => Promise<void> = async () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
    this.sight.forget();
  }

  private sightKey(): string {
    const row: ThreadEntry = { id: this.entry.id, kind: 'settings_change', createdAt: 0, settingsChange: this.entry };
    return targetSightKey(row);
  }

  syncSight(): void {
    if (!this.entry.asked || this.entry.outcome !== undefined) this.sight.forget();
    else this.sight.sync(this.sightKey(), true);
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('settings_change');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`settings:${action}`);
  }

  private async submit(decision: SettingsChangeDecision): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `settings:${decision}`,
      async (): Promise<void> => {
        await this.onAnswer(this.entry.id, decision);
      },
      {
        groupKey: 'settings_change',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async undo(): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      'settings:undo',
      async (): Promise<void> => {
        await this.onUndo(this.entry.id);
      },
      {
        groupKey: 'settings_change',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    const out = this.entry.outcome;
    if (out === undefined) return '';
    if (out.kind === 'changed') {
      if (out.undone === true) return s.settingsUndoneLine;
      if (this.entry.items.length === 1) {
        const it = this.entry.items[0];
        return `${it.name}: ${it.from.text} → ${it.to.text}`;
      }
      return s.settingsChangedLine.replace('{n}', String(this.entry.items.length));
    }
    if (out.kind === 'failed') return `${s.failed}: ${out.message ?? ''}`;
    if (out.kind === 'expired') return s.settingsExpiredLine;
    return s.settingsDeclinedLine;
  }

  build() {
    if (!this.entry.asked || this.entry.outcome !== undefined) {
      Column({ space: 6 }) {
        RequestDoneLine({
          icon: this.entry.outcome?.kind === 'changed' && this.entry.outcome.undone !== true
            ? 'check-circle' : 'x-circle',
          tone: this.entry.outcome?.kind === 'changed' && this.entry.outcome.undone !== true
            ? 'ok' : (this.entry.outcome?.kind === 'failed' ? 'danger' : 'muted'),
          text: this.settledText(),
          deviceName: this.entry.device?.name ?? '',
          trailingLabel: canUndoSettingsChange(this.entry) && this.online ? requestStrings(this.lang).undo : '',
          trailingDisabled: this.isBusy(),
          trailingBusy: this.isSpinning('undo'),
          expandable: this.entry.items.length > 1,
          expanded: this.expandedSettled,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onTrailingClick: (): void => { void this.undo(); },
          onToggleExpand: (): void => { this.expandedSettled = !this.expandedSettled; },
        });

        if (this.expandedSettled && this.entry.items.length > 0) {
          Column({ space: 6 }) {
            ForEach(this.entry.items, (it: SettingsChangeItem, idx: number) => {
              Column({ space: 2 }) {
                Text(visibleText(it.place.length > 0 ? `${it.place} › ${it.name}` : it.name))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Row({ space: 6 }) {
                  Text(visibleText(it.from.text))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .decoration({ type: TextDecorationType.LineThrough })
                    .wordBreak(WordBreak.BREAK_ALL)
                    .constraintSize({ maxWidth: '42%' });
                  Text('→')
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  Text(visibleText(it.to.text))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .wordBreak(WordBreak.BREAK_ALL)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }, (it: SettingsChangeItem, idx: number): string => `sc-${it.id}-${idx}`);
          }
          .width('100%')
          .padding(10)
          .backgroundColor(this.palette.subtle)
          .borderRadius(11);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: 'settings',
            title: requestStrings(this.lang).settingsChangeTitle
              .replace('{n}', String(this.entry.items.length))
              .replace('{host}', visibleText(this.hostName)),
            palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });

          Column({ space: 8 }) {
            ForEach(this.entry.items, (it: SettingsChangeItem, idx: number) => {
              Column({ space: 3 }) {
                Text(visibleText(it.place.length > 0 ? `${it.place} › ${it.name}` : it.name))
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().ink);
                Row({ space: 6 }) {
                  Text(visibleText(it.from.text))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.approvalPalette().ink3)
                    .decoration({ type: TextDecorationType.LineThrough })
                    .wordBreak(WordBreak.BREAK_ALL)
                    .constraintSize({ maxWidth: '42%' });
                  Text('→')
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.approvalPalette().ink3);
                  Text(visibleText(it.to.text))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().ink)
                    .wordBreak(WordBreak.BREAK_ALL)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);
                if (it.warning !== undefined && it.warning.length > 0) {
                  Row({ space: 6 }) {
                    YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.approvalPalette().warning });
                    Text(visibleText(it.warning))
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.approvalPalette().warning)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .padding({ left: 8, right: 8, top: 6, bottom: 6 })
                  .backgroundColor(this.approvalPalette().warningTint)
                  .borderRadius(8);
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }, (it: SettingsChangeItem, idx: number): string => `sw-${it.id}-${idx}`);
          }
          .width('100%')
          .padding(10)
          .backgroundColor(this.approvalPalette().subtle)
          .borderRadius(11);
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.approvalPalette().line).strokeWidth(0.5);
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('keep')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().danger, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).settingsKeepAction)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().danger);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.approvalPalette().dangerTint)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('keep'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('change')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).settingsChangeAction)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.approvalPalette().primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit('change'); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.approvalPalette().lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt ?? 0,
            clockOffset: this.clockOffset,
            closes: true,
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({ width: 1, color: this.approvalPalette().attRing })
      .onAreaChange((_old: Area, next: Area): void => {
        this.sight.setCardHeight(Number(next.height));
      })
      .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
        this.sight.report(this.sightKey(), part, true);
      });
    }
  }
}

// MARK: Global Memory Proposal

@Component
export struct MemoryProposalCard {
  @Prop @Watch('syncSight') entry: MemoryWriteEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @State private pendingTick: number = 0;
  @State @Watch('syncSight') bodyOpenedKey: string = '';
  private sight: TargetSight = new TargetSight();
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswer: (entryId: string, remember: boolean) => Promise<void> = async () => {};

  private bodyKey(): string {
    return `${this.entry.id}\n${this.entry.draft?.body ?? ''}`;
  }

  private bodyOpen(): boolean {
    return this.bodyOpenedKey === this.bodyKey();
  }

  private bodyShownWhole(): boolean {
    const body = this.entry.draft?.body ?? '';
    return body.length === 0 || textShownWhole(body, this.bodyOpen());
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
    this.sight.forget();
  }

  private sightKey(): string {
    const row: ThreadEntry = { id: this.entry.id, kind: 'memory', createdAt: 0, memoryWrite: this.entry };
    return targetSightKey(row);
  }

  private setBodyOpen(open: boolean): void {
    this.bodyOpenedKey = open ? this.bodyKey() : '';
    this.syncSight();
  }

  syncSight(): void {
    if (this.entry.status !== 'proposed') this.sight.forget();
    else this.sight.sync(this.sightKey(), this.bodyShownWhole());
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('memory');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`memory:${action}`);
  }

  private async submit(remember: boolean): Promise<void> {
    if (!this.online) return;
    if (remember && !this.bodyShownWhole()) return;
    await this.pendingActions.run(
      remember ? 'memory:allow' : 'memory:deny',
      async (): Promise<void> => {
        await this.onAnswer(this.entry.id, remember);
      },
      {
        groupKey: 'memory',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private displayTitle(): string {
    return this.entry.draft?.title || this.entry.title;
  }

  private headingText(): string {
    const s = requestStrings(this.lang);
    const title = this.displayTitle();
    if (this.entry.action === 'update') return s.memoryUpdateTitle.replace('{title}', title);
    if (this.entry.action === 'forget') return s.memoryForgetTitle.replace('{title}', title);
    return s.memoryRememberTitle.replace('{title}', title);
  }

  private allowLabel(): string {
    const s = requestStrings(this.lang);
    if (this.entry.action === 'update') return s.updateAction;
    if (this.entry.action === 'forget') return s.forgetAction;
    return s.rememberAction;
  }

  private denyLabel(): string {
    const s = requestStrings(this.lang);
    return this.entry.action === 'forget' ? s.keepAction : s.dontAction;
  }

  private settledText(): string {
    const s = requestStrings(this.lang);
    const title = this.displayTitle();
    if (this.entry.status === 'accepted' || this.entry.status === 'written') {
      if (this.entry.action === 'update') return s.memoryUpdated.replace('{title}', title);
      if (this.entry.action === 'forget') return s.memoryForgot.replace('{title}', title);
      return s.memoryRemembered.replace('{title}', title);
    }
    if (this.entry.status === 'undone') return s.memoryUndone.replace('{title}', title);
    return s.memoryDeclined.replace('{title}', title);
  }

  build() {
    if (this.entry.status !== 'proposed') {
      RequestDoneLine({
        icon: this.entry.status === 'accepted' || this.entry.status === 'written' ? 'check-circle' : 'x-circle',
        tone: this.entry.status === 'accepted' || this.entry.status === 'written' ? 'ok' : 'muted',
        text: this.settledText(),
        deviceName: this.entry.device?.name ?? '',
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
      });
    } else {
      Column({ space: 0 }) {
        Column({ space: 8 }) {
          RequestAgentHeading({
            icon: 'brain',
            title: visibleText(this.headingText()),
            palette: this.approvalPalette(),
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          if (this.entry.layer === 'global') {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'globe', iconSize: 12, tint: this.approvalPalette().ink2 });
              Text(botV2Strings(this.lang).globalMemoryAlwaysAsks)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink2);
            }
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(999);
          } else if (this.entry.layer === 'bot') {
            Text(botV2Strings(this.lang).botMemoryProposedNote)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink3)
              .width('100%');
          }

          if (this.entry.draft !== undefined &&
            (this.entry.draft.description.length > 0 || this.entry.draft.body.length > 0)) {
            Column({ space: 5 }) {
              if (this.entry.draft.description.length > 0) {
                Text(visibleText(this.entry.draft.description))
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().ink)
                  .width('100%');
              }
              if (this.entry.draft.body.length > 0) {
                ExpandableCode({
                  content: this.entry.draft.body,
                  open: this.bodyOpen(),
                  palette: this.approvalPalette(),
                  lang: this.lang,
                  textSizeIndex: this.textSizeIndex,
                  onOpenChange: (open: boolean): void => { this.setBodyOpen(open); },
                });
              }
            }
            .width('100%')
            .padding(10)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(11);
          }
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.approvalPalette().line).strokeWidth(0.5);
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('deny')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().danger, dotGridSize: 12 });
                }
                Text(this.denyLabel())
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.approvalPalette().danger);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.approvalPalette().dangerTint)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .onClick((): void => { void this.submit(false); });
            if (this.bodyShownWhole()) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('allow')) {
                    TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12 });
                  }
                  Text(this.allowLabel())
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().primaryInk);
                }
              }
                .layoutWeight(1)
                .height(38)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { void this.submit(true); });
            } else {
              Button(requestStrings(this.lang).targetOpen)
                .layoutWeight(1)
                .height(38)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().primaryInk)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(10)
                .onClick((): void => { this.setBodyOpen(true); });
            }
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.approvalPalette().lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({ palette: this.approvalPalette(), lang: this.lang, textSizeIndex: this.textSizeIndex });
        }
      }
      .width('100%')
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({ width: 1, color: this.approvalPalette().attRing })
      .onAreaChange((_old: Area, next: Area): void => {
        this.sight.setCardHeight(Number(next.height));
      })
      .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
        this.sight.report(this.sightKey(), part, this.bodyShownWhole());
      });
    }
  }
}

// MARK: Plugin Denial Line

@Component
export struct PluginDenialLine {
  @Prop entry: PluginDenialEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 7 }) {
      YuyuIcon({ icon: 'shield', iconSize: 14, tint: this.palette.dangerStrong });
      Column({ space: 2 }) {
        Text(requestStrings(this.lang).pluginDenied
          .replace('{plugin}', this.entry.plugin)
          .replace('{request}', displayYuyuToolTitle(this.entry.request, this.lang === 'zh-CN', 'execute')))
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .maxLines(2);
        if (this.entry.reason.length > 0) {
          Text(this.entry.reason)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.threadFaint)
            .maxLines(3);
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .constraintSize({ minHeight: 24 });
  }
}
