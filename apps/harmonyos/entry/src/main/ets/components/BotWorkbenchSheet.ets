// 4-segment Bot Workbench sheet (Work / Files / Channels / Details) + Workspace File Preview & ROLE.md Editor —
// 1:1 port of Kettu for iOS BotWorkbenchSheet.swift.

import { showAppAlert } from '../state/AppAlert';
import { LengthMetrics } from '@kit.ArkUI';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  authorizedBotTargets,
  isBotRequestInterrupted,
  isBotRequestTerminal,
  isBotRequestWorking,
  isBotSessionDetachEligible,
  isExternalBotSource,
  wordedText,
} from '@yuyu/kit';
import type {
  BotChannelView,
  BotHostProject,
  BotHostTarget,
  BotRequest,
  BotRoutineSummary,
  BotView,
  BotWorkspaceEntry,
  BotWorkspaceFileContent,
  BotWorkspaceList,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { backSteps } from '../state/BackSteps';
import { botActionFailedLead, botPauseActionKey, formatBotActionFailure } from '../state/BotActionFeedback';
import { friendlyErrorWords } from '../state/ErrorWords';
import { formatBytes } from '../state/DeviceCache';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { botPermissionLabel, botPlural, botStrings } from '../theme/BotStrings';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { formatBotRoutineScheduleText } from '../yuyu/YuyuServerCopy';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { formatRelativeClock } from '../pages/HomeSessionsTab';
import { BotAvatarView } from './BotAvatarView';
import { BotMiniTag, botModelWords, botProjectsChipLabel, BotSourceBadge } from './BotBadges';
import { BotChannelsGroupCard } from './BotChannelCardView';
import { BotChannelConfigSheet } from './BotChannelConfigSheet';
import { BotEditorSheet } from './BotEditorSheet';
import { BotProjectsSheet } from './BotProjectsSheet';
import { BotQuickDispatchSheet } from './BotQuickDispatchSheet';
import { YuyuButton } from './YuyuControls';
import { YuyuIcon } from './YuyuIcon';
import { SettingSwitch } from './SettingSwitch';
import { ToastOverlay } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { ModelNameLine } from './ComposerParts';

export type BotWorkbenchTab = 'work' | 'files' | 'channels' | 'details';

interface ManagedComputerRow {
  id: string;
  name: string;
  platform: string;
  online: boolean;
  isHome: boolean;
  projectNames: string[];
  workingCount: number;
  queuedCount: number;
}

@Component
export struct BotWorkbenchSheet {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop initialTab: BotWorkbenchTab = 'work';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @State tab: BotWorkbenchTab = 'work';
  @State archivingDone: boolean = false;
  @State quickDispatchOpen: boolean = false;
  @State projectsSheetOpen: boolean = false;
  @State editorOpen: boolean = false;
  @State roleEditorOpen: boolean = false;
  @State selectedChannel: BotChannelView | undefined = undefined;
  @State channelSheetOpen: boolean = false;
  @State busyRequestIds: string[] = [];
  @State rowErrors: Record<string, string> = {};
  @State detachedSessionIds: string[] = [];

  // Files tab state
  @State workspacePath: string = '';
  @State workspaceList: BotWorkspaceList | undefined = undefined;
  @State workspaceLoading: boolean = false;
  @State workspaceError: string = '';
  @State previewEntry: BotWorkspaceEntry | undefined = undefined;
  @State previewOpen: boolean = false;
  @State cleaning: boolean = false;
  @State revealing: boolean = false;
  @State bannerMessage: string = '';

  // Channels -> bound routines
  @State routines: BotRoutineSummary[] = [];
  @State routinesLoaded: boolean = false;

  // Details maintenance
  @State maintenanceBusy: boolean = false;

  onClose: () => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenMarketplace?: (hostId: string) => void;
  onOpenHostPlugins?: (hostId: string) => void;
  onDeleted: () => void = () => {};
  onResetMain: (updated: BotView) => void = () => {};

  aboutToDisappear(): void {
    this.closed = true;
  }

  aboutToAppear(): void {
    this.tab = this.initialTab;
    this.onTabActivated(this.tab);
  }

  private onTabActivated(next: BotWorkbenchTab): void {
    if (next === 'work') {
      if (this.store.isHostConnected(this.hostId)) void this.store.refreshBotTargets(this.hostId);
    } else if (next === 'files') {
      void this.loadWorkspace(this.workspacePath);
    } else if (next === 'channels') {
      void this.loadBoundRoutines();
    }
  }

  private selectTab(next: BotWorkbenchTab): void {
    this.tab = next;
    this.onTabActivated(next);
  }

  private liveBot(): BotView {
    return this.store.botById(this.hostId, this.bot.id) ?? this.bot;
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private hostConnected(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private requests(): BotRequest[] {
    return this.store.requestsForBot(this.hostId, this.bot.id)
      .filter((r: BotRequest): boolean => r.archivedAt === undefined)
      .sort((a: BotRequest, b: BotRequest): number => b.updatedAt - a.updatedAt);
  }

  private activeRequests(): BotRequest[] {
    return this.requests().filter((r: BotRequest): boolean => isBotRequestWorking(r.status));
  }

  private waitingHostRequests(): BotRequest[] {
    return this.requests().filter((r: BotRequest): boolean => r.status === 'waiting_host');
  }

  private completedRequests(): BotRequest[] {
    return this.requests().filter((r: BotRequest): boolean => isBotRequestTerminal(r.status));
  }

  private boundRoutines(): BotRoutineSummary[] {
    return this.routines.filter((r: BotRoutineSummary): boolean => r.botId === this.liveBot().id);
  }

  private managedComputers(): ManagedComputerRow[] {
    const rows: ManagedComputerRow[] = [];
    const seen = new Set<string>();
    const host = this.store.hostById(this.hostId);
    const discovered: BotHostTarget[] = host !== undefined ? this.store.discoveredTargetsForHost(host) : [];
    const authorized = authorizedBotTargets(this.liveBot(), discovered, this.hostId);
    const active = this.activeRequests();
    const waiting = this.waitingHostRequests();

    const makeRow = (
      id: string, name: string, platform: string, online: boolean, isHome: boolean, projectNames: string[],
    ): ManagedComputerRow => {
      const workingCount = active.filter((req: BotRequest): boolean =>
        (isHome && (req.targetHostId === null || req.targetHostId === undefined || req.targetHostId === this.hostId)) ||
        (!isHome && req.targetHostId === id)).length;
      const queuedCount = waiting.filter((req: BotRequest): boolean =>
        (isHome && (req.targetHostId === null || req.targetHostId === undefined || req.targetHostId === this.hostId)) ||
        (!isHome && req.targetHostId === id)).length;
      return { id, name, platform, online, isHome, projectNames, workingCount, queuedCount };
    };

    for (const target of authorized) {
      const id = target.isSelf ? '__self__' : (target.hostId ?? '__self__');
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push(makeRow(
        id,
        target.name.length > 0 ? target.name : this.hostName(),
        target.platform,
        target.online,
        target.isSelf,
        target.projects.map((p: BotHostProject): string => p.name),
      ));
    }

    for (const req of this.requests()) {
      const rid = req.targetHostId;
      if (rid === null || rid === undefined || rid === this.hostId || seen.has(rid)) continue;
      seen.add(rid);
      const disc = discovered.find((t: BotHostTarget): boolean => t.hostId === rid);
      const peer = this.store.hostById(rid);
      rows.push(makeRow(
        rid,
        disc?.name ?? peer?.name ?? (req.targetHostName.length > 0 ? req.targetHostName : rid),
        disc?.platform ?? peer?.platform ?? 'linux',
        disc?.online ?? (peer !== undefined && this.store.isHostConnected(peer.id)),
        false,
        [],
      ));
    }

    if (rows.length === 0) {
      rows.push(makeRow('__self__', this.hostName(), host?.platform ?? 'darwin', this.hostConnected(), true, []));
    }
    return rows;
  }

  private computerSubtitle(comp: ManagedComputerRow): string {
    const s = botStrings(this.strings.language);
    const parts: string[] = [];
    if (!comp.online) parts.push(s.offline);
    if (comp.projectNames.length > 0) {
      parts.push(comp.projectNames.slice(0, 3).join(', '));
    } else if (comp.isHome && this.liveBot().targets.length === 0 && this.liveBot().authorizedHosts === undefined) {
      parts.push(s.anyProject);
    }
    if (comp.workingCount > 0) parts.push(`${comp.workingCount} ${s.working}`);
    if (comp.queuedCount > 0) {
      parts.push(botPlural(comp.queuedCount, 'queued task', 'queued tasks', this.strings.language, '个排队任务'));
    }
    return parts.length > 0 ? parts.join(' · ') : s.ready;
  }

  private isDetachEligible(req: BotRequest): boolean {
    if (req.sessionId !== undefined && this.detachedSessionIds.includes(req.sessionId)) return false;
    const summary = req.sessionId !== undefined ? this.store.findSession(`${this.hostId}/${req.sessionId}`) : undefined;
    return isBotSessionDetachEligible(req.sessionId, req.targetHostId, this.hostId, summary, req.archivedAt);
  }

  private setRowError(reqId: string, msg: string): void {
    const next: Record<string, string> = {};
    for (const k of Object.keys(this.rowErrors)) {
      if (k === reqId && msg.length === 0) continue;
      next[k] = this.rowErrors[k];
    }
    if (msg.length > 0) next[reqId] = msg;
    this.rowErrors = next;
  }

  private setBusy(reqId: string, on: boolean): void {
    if (on) {
      if (!this.busyRequestIds.includes(reqId)) this.busyRequestIds = this.busyRequestIds.concat([reqId]);
    } else {
      this.busyRequestIds = this.busyRequestIds.filter((id: string): boolean => id !== reqId);
    }
  }

  private confirmDetach(req: BotRequest): void {
    const s = botStrings(this.strings.language);
    const hostId = this.hostId;
    const botId = this.liveBot().id;
    const sessionId = req.sessionId;
    const id = req.id;
    const current = (): BotRequest | undefined => this.requests().find((item: BotRequest): boolean =>
      item.id === id && item.sessionId === sessionId && this.isDetachEligible(item));
    showAppAlert(this.getUIContext(), {
      title: `${s.moveToRegularSession}?`,
      message: s.moveToRegularConfirmBody,
      primaryButton: { value: s.cancel, action: () => {} },
      secondaryButton: {
        value: s.moveToRegularSession,
        fontColor: this.palette.control,
        action: () => { void this.performDetach(hostId, req); },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.bot.id === botId &&
      this.store.botById(hostId, botId) !== undefined && current() !== undefined,
      (): void => {
        const next = current();
        if (next !== undefined) this.confirmDetach(next);
      });
  }

  private async performDetach(hostId: string, req: BotRequest): Promise<void> {
    if (req.sessionId === undefined) return;
    this.setBusy(req.id, true);
    this.setRowError(req.id, '');
    try {
      const ok = await this.store.detachBotSession(hostId, req.sessionId);
      if (ok) {
        this.detachedSessionIds = this.detachedSessionIds.concat([req.sessionId]);
        this.getUIContext().getPromptAction().showToast({ message: botStrings(this.strings.language).movedToRegularSessions });
      } else {
        this.setRowError(req.id, botStrings(this.strings.language).sessionNoLongerManaged);
      }
    } catch (error) {
      this.setRowError(req.id, friendlyErrorWords(error, this.strings.language));
    } finally {
      this.setBusy(req.id, false);
    }
  }

  private errorOf(req: BotRequest): string {
    return this.rowErrors[req.id] ?? wordedText(req.errorMessage, req.error ?? '', this.strings.language);
  }

  private async retryRequest(req: BotRequest): Promise<void> {
    this.setBusy(req.id, true);
    this.setRowError(req.id, '');
    try {
      const updated = await this.store.retryBotRequest(this.hostId, req.id);
      if (updated.status === 'failed' && updated.error !== undefined && updated.error.length > 0) {
        this.setRowError(req.id, wordedText(updated.errorMessage, friendlyErrorWords(updated.error, this.strings.language), this.strings.language));
      }
    } catch (error) {
      this.setRowError(req.id, friendlyErrorWords(error, this.strings.language));
    } finally {
      this.setBusy(req.id, false);
    }
  }

  private async cancelRequest(req: BotRequest): Promise<void> {
    this.setBusy(req.id, true);
    this.setRowError(req.id, '');
    try {
      await this.store.cancelBotRequest(this.hostId, req.id);
    } catch (error) {
      this.setRowError(req.id, friendlyErrorWords(error, this.strings.language));
    } finally {
      this.setBusy(req.id, false);
    }
  }

  private async archiveDone(): Promise<void> {
    if (!this.hostConnected() || this.archivingDone) return;
    this.archivingDone = true;
    try {
      await this.store.runBotAction(
        `bot:workbench:archiveDone:${this.hostId}/${this.liveBot().id}`,
        botActionFailedLead('bot_archive_done', this.strings.language),
        this.strings.language,
        async (): Promise<void> => {
          await this.store.archiveDoneBotRequests(this.hostId, this.liveBot().id);
        },
      );
    } finally {
      this.archivingDone = false;
    }
  }

  private async loadWorkspace(path: string): Promise<void> {
    if (!this.hostConnected()) return;
    this.workspaceLoading = true;
    this.workspaceError = '';
    try {
      this.workspaceList = await this.store.botWorkspaceList(this.hostId, this.liveBot().id, path.length > 0 ? path : undefined);
    } catch (error) {
      this.workspaceError = friendlyErrorWords(error, this.strings.language);
    } finally {
      this.workspaceLoading = false;
    }
  }

  private navigateUpWorkspace(): void {
    const idx = this.workspacePath.lastIndexOf('/');
    this.workspacePath = idx > 0 ? this.workspacePath.substring(0, idx) : '';
    void this.loadWorkspace(this.workspacePath);
  }

  private async revealWorkspace(): Promise<void> {
    if (!this.hostConnected() || this.revealing) return;
    this.revealing = true;
    this.bannerMessage = '';
    try {
      const ok = await this.store.botWorkspaceReveal(
        this.hostId,
        this.liveBot().id,
        this.workspacePath.length > 0 ? this.workspacePath : undefined,
      );
      this.bannerMessage = (ok ? botStrings(this.strings.language).openedWorkspaceOn : botStrings(this.strings.language).couldNotRevealOn)
        .replace('{host}', this.hostName());
    } catch (error) {
      this.bannerMessage = formatBotActionFailure(
        botActionFailedLead('bot_reveal_file', this.strings.language, this.hostName()),
        error,
        this.strings.language,
      );
    } finally {
      this.revealing = false;
    }
  }

  private confirmCleanWorkspace(): void {
    const s = botStrings(this.strings.language);
    const hostId = this.hostId;
    const botId = this.liveBot().id;
    const path = this.workspacePath;
    showAppAlert(this.getUIContext(), {
      title: s.cleanTempTitle,
      message: s.cleanTempBody,
      primaryButton: { value: s.cancel, action: () => {} },
      secondaryButton: {
        value: s.cleanTemp,
        fontColor: this.palette.dangerStrong,
        action: () => { void this.performCleanWorkspace(hostId, botId, path); },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.bot.id === botId &&
      this.store.botById(hostId, botId) !== undefined && this.workspacePath === path,
      (): void => this.confirmCleanWorkspace());
  }

  private async performCleanWorkspace(hostId: string, botId: string, path: string): Promise<void> {
    this.cleaning = true;
    this.bannerMessage = '';
    try {
      const removed = await this.store.botWorkspaceClean(hostId, botId, path.length > 0 ? path : undefined);
      if (removed > 0) {
        const removedText = botPlural(removed, 'file', 'files', this.strings.language, '个文件');
        this.bannerMessage = this.strings.language === 'zh-CN' ? `已清理 ${removedText}` : `Removed ${removedText}`;
      } else {
        this.bannerMessage = botStrings(this.strings.language).noTempFilesToClean;
      }
      await this.loadWorkspace(this.workspacePath);
    } catch (error) {
      this.bannerMessage = friendlyErrorWords(error, this.strings.language);
    } finally {
      this.cleaning = false;
    }
  }

  private async loadBoundRoutines(): Promise<void> {
    if (!this.hostConnected()) {
      this.routinesLoaded = true;
      return;
    }
    this.routines = await this.store.listBotRoutines(this.hostId);
    this.routinesLoaded = true;
  }

  private toggleRoutine(routine: BotRoutineSummary, enabled: boolean): Promise<boolean> {
    if (!this.hostConnected()) return Promise.resolve(false);
    const hostId = this.hostId;
    const botId = this.bot.id;
    return this.store.runBotAction(
      `bot:workbench:routine:${this.hostId}/${routine.id}`,
      botActionFailedLead(enabled ? 'bot_routine_enable' : 'bot_routine_disable', this.strings.language),
      this.strings.language,
      async (): Promise<void> => {
        await this.store.toggleBotRoutine(hostId, routine.id, enabled);
      },
      (): void => {
        if (this.closed || this.hostId !== hostId || this.bot.id !== botId) return;
        this.routines = this.routines.map((r: BotRoutineSummary): BotRoutineSummary =>
          r.id === routine.id ? {
            id: r.id, hostId: r.hostId, name: r.name, prompt: r.prompt,
            enabled, botId: r.botId, projectPath: r.projectPath, scheduleSummary: r.scheduleSummary,
            schedule: r.schedule,
          } : r);
      },
    );
  }

  private confirmResetMain(): void {
    if (!this.hostConnected() || this.maintenanceBusy) return;
    const s = botStrings(this.strings.language);
    const hostId = this.hostId;
    const botId = this.liveBot().id;
    showAppAlert(this.getUIContext(), {
      title: s.startFreshConfirmTitle,
      message: s.startFreshConfirmBody.replace('{name}', this.liveBot().name),
      primaryButton: { value: s.cancel, action: () => {} },
      secondaryButton: {
        value: s.startFreshMainThread,
        fontColor: this.palette.dangerStrong,
        action: () => { void this.performResetMain(hostId, botId); },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.bot.id === botId &&
      this.store.botById(hostId, botId) !== undefined,
      (): void => this.confirmResetMain());
  }

  private async performResetMain(hostId: string, botId: string): Promise<void> {
    if (this.closed || this.hostId !== hostId || this.bot.id !== botId || !this.hostConnected() || this.maintenanceBusy) return;
    this.maintenanceBusy = true;
    try {
      let updated: BotView | undefined = undefined;
      const ok = await this.store.runBotAction(
        `bot:workbench:resetMain:${hostId}/${botId}`,
        botActionFailedLead('bot_reset_chat', this.strings.language),
        this.strings.language,
        async (): Promise<void> => {
          updated = await this.store.resetBotMain(hostId, botId);
        },
      );
      if (ok && updated !== undefined && !this.closed && this.hostId === hostId && this.bot.id === botId) {
        this.onResetMain(updated);
        this.onClose();
      }
    } finally {
      this.maintenanceBusy = false;
    }
  }

  private confirmDelete(): void {
    if (!this.hostConnected() || this.maintenanceBusy) return;
    const s = botStrings(this.strings.language);
    const hostId = this.hostId;
    const botId = this.liveBot().id;
    this.getUIContext().showActionSheet({
      title: `${s.deleteBot}: ${this.liveBot().name}`,
      message: s.deleteBotConfirmBody,
      confirm: { value: s.cancel, action: () => {} },
      sheets: [
        {
          title: s.deleteBotKeepSessions,
          action: () => { void this.performDelete(hostId, botId, true); },
        },
        {
          title: s.deleteBotAndSessions,
          action: () => { void this.performDelete(hostId, botId, false); },
        },
      ],
    });
  }

  private async performDelete(hostId: string, botId: string, keepSessions: boolean): Promise<void> {
    if (this.closed || this.hostId !== hostId || this.bot.id !== botId || this.store.botById(hostId, botId) === undefined) return;
    if (!this.hostConnected() || this.maintenanceBusy) return;
    this.maintenanceBusy = true;
    try {
      await this.store.runBotAction(
        `bot:workbench:delete:${hostId}/${botId}`,
        botActionFailedLead('bot_delete', this.strings.language),
        this.strings.language,
        async (): Promise<void> => {
          await this.store.deleteBot(hostId, botId, keepSessions);
        },
        (): void => {
          if (this.closed || this.hostId !== hostId || this.bot.id !== botId) return;
          this.onClose();
          this.onDeleted();
        },
      );
    } finally {
      this.maintenanceBusy = false;
    }
  }

  @Builder
  private QuickDispatchSheetBuilder() {
    BotQuickDispatchSheet({
      store: this.store,
      hostId: this.hostId,
      bot: this.liveBot(),
      palette: this.palette,
      lang: this.strings.language,
      isDark: this.isDark,
      onClose: (): void => { this.quickDispatchOpen = false; },
      onDispatched: (req: BotRequest): void => {
        const place = req.projectName.length > 0 ? req.projectName : req.targetHostName;
        const msg = req.status === 'queued'
          ? (this.strings.language === 'zh-CN' ? `已排队：${place}` : `Queued for ${place}`)
          : (this.strings.language === 'zh-CN' ? `已派发到 ${place}` : `Dispatched to ${place}`);
        this.getUIContext().getPromptAction().showToast({ message: msg });
      },
    });
  }

  @Builder
  private ProjectsSheetBuilder() {
    BotProjectsSheet({
      store: this.store,
      hostId: this.hostId,
      bot: this.liveBot(),
      allowMention: false,
      palette: this.palette,
      lang: this.strings.language,
      isDark: this.isDark,
      onClose: (): void => { this.projectsSheetOpen = false; },
    });
  }

  @Builder
  private EditorSheetBuilder() {
    BotEditorSheet({
      store: this.store,
      initialHostId: this.hostId,
      editingBot: this.liveBot(),
      palette: this.palette,
      lang: this.strings.language,
      isDark: this.isDark,
      onClose: (): void => { this.editorOpen = false; },
    });
  }

  @Builder
  private ChannelConfigSheetBuilder() {
    if (this.selectedChannel !== undefined) {
      BotChannelConfigSheet({
        store: this.store,
        channel: this.selectedChannel,
        bot: this.liveBot(),
        palette: this.palette,
        lang: this.strings.language,
        isDark: this.isDark,
        onClose: (): void => { this.channelSheetOpen = false; },
        onOpenHostPlugins: this.onOpenHostPlugins !== undefined
          ? (hId: string): void => {
              this.onClose();
              if (this.onOpenHostPlugins !== undefined) this.onOpenHostPlugins(hId);
            }
          : undefined,
      });
    }
  }

  @Builder
  private RoleEditorSheetBuilder() {
    BotRoleEditorSheet({
      store: this.store,
      hostId: this.hostId,
      bot: this.liveBot(),
      palette: this.palette,
      lang: this.strings.language,
      onClose: (): void => { this.roleEditorOpen = false; },
    });
  }

  @Builder
  private FilePreviewSheetBuilder() {
    if (this.previewEntry !== undefined) {
      BotWorkspaceFilePreviewSheet({
        store: this.store,
        hostId: this.hostId,
        botId: this.liveBot().id,
        entry: this.previewEntry,
        palette: this.palette,
        lang: this.strings.language,
        onClose: (): void => { this.previewOpen = false; },
      });
    }
  }

  @Builder
  private WorkTab() {
    Scroll() {
      Column({ space: 0 }) {
        Column() {
          YuyuButton({
            text: botStrings(this.strings.language).quickDispatch,
            icon: 'bolt',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            enabledState: this.hostConnected(),
            onTap: (): void => { this.quickDispatchOpen = true; },
          });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 2, bottom: 4 });

        // Managed computers
        Row({ space: 6 }) {
          Text(botStrings(this.strings.language).managedComputers)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
          Text(`${this.managedComputers().length}`)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.faint);
          Blank();
          Text(botStrings(this.strings.language).editScope)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk)
            .onClick((): void => { this.projectsSheetOpen = true; });
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 14, bottom: 6 });

        Column({ space: 0 }) {
          ForEach(this.managedComputers(), (comp: ManagedComputerRow, index: number) => {
            if (index > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 55 });
            Row({ space: 11 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({
                  icon: comp.platform.toLowerCase().includes('linux') ? 'server' : 'computer',
                  iconSize: 15,
                  tint: this.palette.ink2,
                });
              }
              .width(30)
              .height(30)
              .borderRadius(8)
              .backgroundColor(this.palette.subtle);

              Column({ space: 2 }) {
                Row({ space: 6 }) {
                  Text(comp.name)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(comp.online
                    ? botStrings(this.strings.language).online
                    : botStrings(this.strings.language).offline)
                    .fontSize(scaledFont(11, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(comp.online ? this.palette.success : this.palette.ink3)
                    .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                    .backgroundColor(comp.online ? this.palette.successTint : this.palette.subtle)
                    .borderRadius(999)
                    .maxLines(1);
                  if (comp.isHome) {
                    BotMiniTag({
                      text: botStrings(this.strings.language).homeBadge,
                      palette: this.palette,
                      textSizeIndex: this.store.textSizeIndex,
                    });
                  }
                }
                Text(this.computerSubtitle(comp))
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
            }
            .width('100%')
            .constraintSize({ minHeight: 56 })
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => { this.projectsSheetOpen = true; });
          }, (c: ManagedComputerRow): string => c.id);
        }
        .backgroundColor(this.palette.card)
        .borderRadius(18)
        .border({ width: 0.5, color: this.palette.line })
        .margin({ left: 16, right: 16 });

        // Waiting for computer
        if (this.waitingHostRequests().length > 0) {
          Row({ space: 6 }) {
            Text(botStrings(this.strings.language).waitingForComputer)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            Text(`${this.waitingHostRequests().length}`)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.faint);
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 14, bottom: 6 });

          Column({ space: 0 }) {
            ForEach(this.waitingHostRequests(), (req: BotRequest, idx: number) => {
              if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              this.WaitingHostRow(req);
            }, (r: BotRequest): string => r.id);
          }
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });
        }

        // Active & queued
        if (this.activeRequests().length > 0) {
          Row({ space: 6 }) {
            Text(botStrings(this.strings.language).activeAndQueued)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            Text(`${this.activeRequests().length}`)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.faint);
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 14, bottom: 6 });

          Column({ space: 0 }) {
            ForEach(this.activeRequests(), (req: BotRequest, idx: number) => {
              if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              this.WorkRequestRow(req, false);
            }, (r: BotRequest): string => `${r.id}:${r.status}`);
          }
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });
        }

        // Completed
        if (this.completedRequests().length > 0) {
          Row({ space: 6 }) {
            Text(botStrings(this.strings.language).completed)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            Text(`${this.completedRequests().length}`)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.faint);
            Blank();
            Text(this.archivingDone ? '...' : botStrings(this.strings.language).archiveDone)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .opacity(!this.archivingDone && this.hostConnected() ? 1 : 0.45)
              .onClick((): void => {
                if (!this.archivingDone && this.hostConnected()) void this.archiveDone();
              });
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 14, bottom: 6 });

          Column({ space: 0 }) {
            ForEach(this.completedRequests(), (req: BotRequest, idx: number) => {
              if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              this.WorkRequestRow(req, true);
            }, (r: BotRequest): string => `${r.id}:${r.status}`);
          }
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });
        }

        if (this.waitingHostRequests().length === 0 && this.activeRequests().length === 0 &&
            this.completedRequests().length === 0) {
          Column({ space: 10 }) {
            Text(botStrings(this.strings.language).noDispatchedWork)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(botStrings(this.strings.language).noDispatchedWorkBody.replace('{name}', this.liveBot().name))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.Center);
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 22, bottom: 22 })
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16, top: 16 });
        }
      }
      .padding({ bottom: 28 });
    }
    .layoutWeight(1)
    .align(Alignment.Top)
    .scrollBar(BarState.Off);
  }

  @Builder
  private WaitingHostRow(req: BotRequest) {
    Column({ space: 8 }) {
      Text(req.title.length > 0 ? req.title : req.projectName)
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
      Row({ space: 5 }) {
        Text(`${req.targetHostName.length > 0 ? req.targetHostName : this.hostName()} ${botStrings(this.strings.language).offline}`)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.warning);
        if (req.projectName.length > 0) {
          Text(`· ${req.projectName}`)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1);
        }
      }
      if (this.errorOf(req).length > 0) {
        Text(this.errorOf(req))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.danger)
          .padding({ left: 10, right: 10, top: 7, bottom: 7 })
          .backgroundColor(this.palette.dangerTint)
          .borderRadius(10)
          .width('100%');
      }
      Row({ space: 8 }) {
        Row({ space: 5 }) {
          YuyuIcon({ icon: 'play', iconSize: 12, tint: this.palette.primaryInk });
          Text(this.busyRequestIds.includes(req.id) ? '...' : botStrings(this.strings.language).dispatchNow)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk);
        }
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .backgroundColor(this.palette.primaryBg)
        .borderRadius(9)
        .enabled(this.hostConnected() && !this.busyRequestIds.includes(req.id))
        .opacity(this.hostConnected() && !this.busyRequestIds.includes(req.id) ? 1 : 0.45)
        .onClick((): void => {
          if (this.hostConnected() && !this.busyRequestIds.includes(req.id)) void this.retryRequest(req);
        });

        Text(botStrings(this.strings.language).cancel)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(9)
          .enabled(this.hostConnected() && !this.busyRequestIds.includes(req.id))
          .opacity(this.hostConnected() && !this.busyRequestIds.includes(req.id) ? 1 : 0.45)
          .onClick((): void => {
            if (this.hostConnected() && !this.busyRequestIds.includes(req.id)) void this.cancelRequest(req);
          });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 14, right: 14, top: 11, bottom: 11 });
  }

  @Builder
  private WorkRequestRow(req: BotRequest, completed: boolean) {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        if (isExternalBotSource(req.source.kind)) {
          BotSourceBadge({
            kind: req.source.kind,
            label: req.source.channelShortLabel ?? req.source.channelTitle ?? '',
            compact: true,
            palette: this.palette,
            lang: this.strings.language,
            isDark: this.isDark,
            textSizeIndex: this.store.textSizeIndex,
          });
        }

        Column({ space: 2.5 }) {
          Text(req.title.length > 0 ? req.title : req.projectName)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (completed) {
            Text([
              req.targetHostName.length > 0 ? req.targetHostName : this.hostName(),
              req.projectName,
              (req.endedAt ?? req.updatedAt) > 0 ? formatRelativeClock(req.endedAt ?? req.updatedAt, this.strings) : '',
            ].filter((x: string): boolean => x.length > 0).join(' · '))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          } else {
            Row({ space: 5 }) {
              Text(req.status === 'waiting_user'
                ? (isBotRequestInterrupted(req)
                  ? personalAgentCopy(this.strings.language).statusInterrupted
                  : botStrings(this.strings.language).needsApproval)
                : botStrings(this.strings.language).running)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(req.status === 'waiting_user' ? this.palette.att : this.palette.success);
              if (req.projectName.length > 0) {
                Text(`· ${req.projectName}`)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1);
              }
            }
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        if (completed) {
          YuyuIcon({
            icon: req.status === 'failed' ? 'x-circle' : 'check',
            iconSize: 14,
            tint: req.status === 'failed' ? this.palette.dangerStrong : this.palette.ok,
          });
        } else {
          YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
        }
      }
      .width('100%')
      .onClick((): void => {
        if (req.sessionId !== undefined && req.sessionId.length > 0) {
          const targetHostId = req.targetHostId !== null && req.targetHostId !== undefined && req.targetHostId.length > 0
            ? req.targetHostId : this.hostId;
          this.onClose();
          this.onOpenSession(`${targetHostId}/${req.sessionId}`);
        }
      });

      if (this.errorOf(req).length > 0) {
        Text(this.errorOf(req))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.danger)
          .padding({ left: 10, right: 10, top: 7, bottom: 7 })
          .backgroundColor(this.palette.dangerTint)
          .borderRadius(10)
          .width('100%');
      }

      if (this.isDetachEligible(req) || req.status === 'failed') {
        Flex({ wrap: FlexWrap.Wrap }) {
          if (this.isDetachEligible(req)) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'unlink', iconSize: 12, tint: this.palette.ink2 });
              Text(botStrings(this.strings.language).moveToRegularSession)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink2);
            }
            .padding({ left: 9, right: 9, top: 5, bottom: 5 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(8)
            .margin({ right: 7, bottom: 4 })
            .enabled(this.hostConnected() && !this.busyRequestIds.includes(req.id))
            .opacity(this.hostConnected() && !this.busyRequestIds.includes(req.id) ? 1 : 0.45)
            .onClick((): void => {
              if (this.hostConnected() && !this.busyRequestIds.includes(req.id)) this.confirmDetach(req);
            });
          }
          if (req.status === 'failed') {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'refresh', iconSize: 12, tint: this.palette.ink });
              Text(botStrings(this.strings.language).retry)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink);
            }
            .padding({ left: 9, right: 9, top: 5, bottom: 5 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(8)
            .margin({ bottom: 4 })
            .enabled(this.hostConnected() && !this.busyRequestIds.includes(req.id))
            .opacity(this.hostConnected() && !this.busyRequestIds.includes(req.id) ? 1 : 0.45)
            .onClick((): void => {
              if (this.hostConnected() && !this.busyRequestIds.includes(req.id)) void this.retryRequest(req);
            });
          }
        }
        .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 14, right: 14, top: 10, bottom: 10 });
  }

  @Builder
  private FilesTab() {
    Column({ space: 0 }) {
      Scroll() {
        Column({ space: 0 }) {
          Row({ space: 6 }) {
            Text(botStrings(this.strings.language).botWorkspace)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            Text(botPlural((this.workspaceList?.entries.length ?? 0), 'item', 'items', this.strings.language, '项'))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.faint);
            Blank();
            Text((this.workspaceList?.displayPath.length ?? 0) > 0
              ? this.workspaceList!.displayPath
              : `bots/${this.liveBot().handle || this.liveBot().id}/workspace`)
              .fontFamily(MONO_FONT_FAMILY)
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontColor(this.palette.faint)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: '48%' });
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 6, bottom: 6 });

          if (this.workspacePath.length > 0) {
            Row({ space: 8 }) {
              Row({ space: 4 }) {
                YuyuIcon({ icon: 'chevron-left', iconSize: 12, tint: this.palette.primaryInk });
                Text(botStrings(this.strings.language).back)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
              .onClick((): void => this.navigateUpWorkspace());

              Text(`/${this.workspacePath}`)
                .fontFamily(MONO_FONT_FAMILY)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 20, right: 20, bottom: 8 });
          }

          if (this.workspaceLoading && this.workspaceList === undefined) {
            Column() {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
            }
            .width('100%')
            .padding({ top: 28, bottom: 28 })
            .backgroundColor(this.palette.card)
            .borderRadius(18)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });
          } else if (this.workspaceError.length > 0) {
            Column({ space: 8 }) {
              Text(this.workspaceError)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.danger);
              Text(botStrings(this.strings.language).tryAgain)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk)
                .onClick((): void => { void this.loadWorkspace(this.workspacePath); });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding(14)
            .backgroundColor(this.palette.card)
            .borderRadius(18)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });
          } else if ((this.workspaceList?.entries.length ?? 0) === 0) {
            Column({ space: 6 }) {
              Text(botStrings(this.strings.language).workspaceEmpty)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(botStrings(this.strings.language).workspaceEmptyBody.replace('{name}', this.liveBot().name))
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center);
            }
            .width('100%')
            .padding({ left: 20, right: 20, top: 24, bottom: 24 })
            .backgroundColor(this.palette.card)
            .borderRadius(18)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });
          } else {
            Column({ space: 0 }) {
              ForEach(this.workspaceList?.entries ?? [], (entry: BotWorkspaceEntry, idx: number) => {
                if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 55 });
                Row({ space: 11 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({
                      icon: entry.kind === 'folder' ? 'folder' : 'file',
                      iconSize: 15,
                      tint: entry.kind === 'folder'
                        ? this.palette.folder
                        : ((entry.name.endsWith('.md') || entry.name.endsWith('.txt')) ? this.palette.primaryInk : this.palette.ink2),
                    });
                  }
                  .width(30)
                  .height(30)
                  .borderRadius(8)
                  .backgroundColor((entry.kind === 'folder' || entry.name.endsWith('.md') || entry.name.endsWith('.txt'))
                    ? this.palette.primaryBg : this.palette.subtle);

                  Column({ space: 2 }) {
                    Row({ space: 6 }) {
                      Text(entry.name)
                        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                      if (entry.kind === 'folder' && entry.itemCount !== undefined) {
                        BotMiniTag({
                          text: `${entry.itemCount}`,
                          palette: this.palette,
                          textSizeIndex: this.store.textSizeIndex,
                        });
                      }
                    }
                    Text((entry.kind === 'folder'
                      ? (entry.itemCount !== undefined
                        ? botPlural(entry.itemCount, 'item', 'items', this.strings.language, '项')
                        : botStrings(this.strings.language).folder)
                      : formatBytes(entry.size)) +
                      (entry.updatedAt > 0 ? ` · ${formatRelativeClock(entry.updatedAt, this.strings)}` : ''))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1);
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
                }
                .width('100%')
                .constraintSize({ minHeight: 56 })
                .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                .onClick((): void => {
                  if (entry.kind === 'folder') {
                    this.workspacePath = entry.path;
                    void this.loadWorkspace(entry.path);
                  } else {
                    this.previewEntry = entry;
                    this.previewOpen = true;
                  }
                });
              }, (e: BotWorkspaceEntry): string => e.path);
            }
            .backgroundColor(this.palette.card)
            .borderRadius(18)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ left: 16, right: 16 });
          }

          // Storage & isolation
          Text(botStrings(this.strings.language).storageAndIsolation)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 20, right: 20, top: 14, bottom: 6 })
            .width('100%');

          Column({ space: 0 }) {
            Row() {
              Text(botStrings(this.strings.language).hostLocation)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
              Blank();
              Text(this.hostName()).fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
            }.width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 });
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            Row() {
              Text(botStrings(this.strings.language).workspaceSize)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
              Blank();
              Text(formatBytes(this.workspaceList?.totalBytes ?? 0))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
            }.width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 });
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            Row() {
              Text(botStrings(this.strings.language).writePolicy)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
              Blank();
              Text(botStrings(this.strings.language).botScratchOnly)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.success);
            }.width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 });
          }
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });

          if (this.bannerMessage.length > 0) {
            Text(this.bannerMessage)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .padding({ left: 20, right: 20, top: 10 })
              .width('100%');
          }

          Text(botStrings(this.strings.language).workspaceFooterNote)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 20, right: 20, top: 10 })
            .width('100%');
        }
        .padding({ bottom: 20 });
      }
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);

      Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
      Row({ space: 8 }) {
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.ink });
          Text(this.revealing ? '...' : botStrings(this.strings.language).revealOn.replace('{host}', this.hostName()))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .height(42)
        .justifyContent(FlexAlign.Center)
        .backgroundColor(this.palette.card)
        .borderRadius(12)
        .border({ width: 0.5, color: this.palette.line })
        .opacity(this.hostConnected() && !this.revealing ? 1 : 0.45)
        .onClick((): void => {
          if (this.hostConnected() && !this.revealing) void this.revealWorkspace();
        });

        Row({ space: 6 }) {
          YuyuIcon({ icon: 'trash', iconSize: 14, tint: this.palette.ink2 });
          Text(this.cleaning ? '...' : botStrings(this.strings.language).cleanTemp)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
        }
        .height(42)
        .padding({ left: 14, right: 14 })
        .justifyContent(FlexAlign.Center)
        .backgroundColor(this.palette.subtle)
        .borderRadius(12)
        .opacity(this.hostConnected() && !this.cleaning ? 1 : 0.45)
        .onClick((): void => {
          if (this.hostConnected() && !this.cleaning) this.confirmCleanWorkspace();
        });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .layoutWeight(1);
  }

  @Builder
  private ChannelsTab() {
    Scroll() {
      Column({ space: 0 }) {
        Row({ space: 6 }) {
          Text(botStrings(this.strings.language).boundChannels)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
          Text(`${this.store.channelsForHost(this.hostId).length}`)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.faint);
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 10, bottom: 6 });

        if (this.store.channelsForHost(this.hostId).length === 0) {
          Column({ space: 8 }) {
            Text(botStrings(this.strings.language).noChannelPlugins)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(botStrings(this.strings.language).noChannelPluginsBody)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            if (this.onOpenMarketplace !== undefined) {
              Row({ space: 5 }) {
                YuyuIcon({ icon: 'marketplace', iconSize: 14, tint: this.palette.control });
                Text(botStrings(this.strings.language).openMarketplacePlugins)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.control });
              }
              .padding({ left: 11, right: 11, top: 7, bottom: 7 })
              .borderRadius(10)
              .backgroundColor(this.palette.controlTint)
              .onClick((): void => {
                this.onClose();
                if (this.onOpenMarketplace !== undefined) {
                  this.onOpenMarketplace(this.hostId);
                }
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(14)
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });
        } else {
          Column() {
            BotChannelsGroupCard({
              store: this.store,
              channels: this.store.channelsForHost(this.hostId),
              bot: this.liveBot(),
              palette: this.palette,
              lang: this.strings.language,
              isDark: this.isDark,
              onSelect: (ch: BotChannelView): void => {
                this.selectedChannel = ch;
                this.channelSheetOpen = true;
              },
            });
          }
          .padding({ left: 16, right: 16 });
        }

        // Bound routines
        Row({ space: 6 }) {
          Text(botStrings(this.strings.language).boundRoutines)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
          Text(`${this.boundRoutines().length}`)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.faint);
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 16, bottom: 6 });

        if (!this.routinesLoaded && this.hostConnected()) {
          Column() {
            TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 18 });
          }
          .width('100%')
          .padding({ top: 18, bottom: 18 })
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });
        } else if (this.boundRoutines().length === 0) {
          Column({ space: 4 }) {
            Text(botStrings(this.strings.language).noRoutinesBound.replace('{name}', this.liveBot().name))
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(botStrings(this.strings.language).noRoutinesBoundBody)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(14)
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });
        } else {
          Column({ space: 0 }) {
            ForEach(this.boundRoutines(), (routine: BotRoutineSummary, idx: number) => {
              if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 55 });
              Row({ space: 11 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'clock', iconSize: 15, tint: this.palette.ink2 });
                }
                .width(30)
                .height(30)
                .borderRadius(8)
                .backgroundColor(this.palette.subtle);

                Column({ space: 2 }) {
                  Text(routine.name)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1);
                  Text(formatBotRoutineScheduleText(
                    routine.schedule?.every,
                    routine.schedule?.hours,
                    routine.schedule?.hour,
                    routine.schedule?.minute,
                    routine.scheduleSummary,
                    this.strings.language,
                  ))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)
                .opacity(this.hostConnected() ? 1 : 0.45);

                SettingSwitch({
                  on: routine.enabled,
                  usable: this.hostConnected() && !this.store.isBotActionBusy(`bot:workbench:routine:${this.hostId}/${routine.id}`),
                  onColor: this.palette.switchOn,
                  track: this.palette.track,
                  onSet: (isOn: boolean): Promise<boolean> => this.toggleRoutine(routine, isOn),
                });
              }
              .width('100%')
              .constraintSize({ minHeight: 56 })
              .padding({ left: 14, right: 14, top: 10, bottom: 10 });
            }, (r: BotRoutineSummary): string => `${r.id}:${r.enabled}`);
          }
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });
        }

        Text(botStrings(this.strings.language).channelsFooterNote)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ left: 20, right: 20, top: 12 })
          .width('100%');
      }
      .padding({ bottom: 28 });
    }
    .layoutWeight(1)
    .align(Alignment.Top)
    .scrollBar(BarState.Off);
  }

  @Builder
  private DetailsTab() {
    Scroll() {
      Column({ space: 0 }) {
        Text(botStrings(this.strings.language).statusAndLimits)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 20, right: 20, top: 10, bottom: 6 })
          .width('100%');

        Column({ space: 0 }) {
          Row() {
            Text(botStrings(this.strings.language).active)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink)
              .opacity(this.hostConnected() ? 1 : 0.45);
            Blank();
            SettingSwitch({
              on: !this.liveBot().paused,
              usable: this.hostConnected() && !this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.liveBot().id)),
              onColor: this.palette.switchOn,
              track: this.palette.track,
              onSet: (isOn: boolean): Promise<boolean> =>
                this.store.toggleBotPausedAction(this.hostId, this.liveBot().id, !isOn, this.strings.language),
            });
          }.width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 });
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row() {
            Text(botStrings(this.strings.language).todaysDispatches)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
            Blank();
            Text(this.liveBot().limits.maxDaily !== null
              ? `${this.liveBot().todayCount} / ${this.liveBot().limits.maxDaily}`
              : `${this.liveBot().todayCount}`)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
          }.width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 });
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row() {
            Text(this.liveBot().limits.maxConcurrent !== null
              ? botStrings(this.strings.language).concurrentCeiling
              : botStrings(this.strings.language).runningNow)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
            Blank();
            Text(this.liveBot().limits.maxConcurrent !== null
              ? `${this.liveBot().activeCount} / ${this.liveBot().limits.maxConcurrent}`
              : `${this.liveBot().activeCount}`)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
          }.width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 });
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row() {
            Text(botStrings(this.strings.language).permissionCeiling)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
            Blank();
            Row({ space: 4 }) {
              Text(botPermissionLabel(this.liveBot().scope.level, this.strings.language))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
          }
          .width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 })
          .onClick((): void => { this.editorOpen = true; });
        }
        .backgroundColor(this.palette.card)
        .borderRadius(18)
        .border({ width: 0.5, color: this.palette.line })
        .margin({ left: 16, right: 16 });

        Text(botStrings(this.strings.language).scopeAndInstructions)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 20, right: 20, top: 14, bottom: 6 })
          .width('100%');

        Column({ space: 0 }) {
          Row() {
            Text(botStrings(this.strings.language).managedProjects)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
            Blank();
            Row({ space: 4 }) {
              Text(this.liveBot().targets.length === 0
                ? botStrings(this.strings.language).anyProject
                : (this.strings.language === 'zh-CN' ? `已选 ${this.liveBot().targets.length} 项` : `${this.liveBot().targets.length} selected`))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
          }
          .width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 })
          .onClick((): void => { this.projectsSheetOpen = true; });
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row() {
            Text(botStrings(this.strings.language).defaultModel)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
            Blank();
            Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(4) } }) {
              ModelNameLine({
                words: botModelWords(this.liveBot(), this.store, this.hostId),
                textSize: scaledFont(13.5, this.store.textSizeIndex),
                nameColor: this.palette.ink,
                originColor: this.palette.ink3,
              }).flexShrink(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint }).flexShrink(0);
            }
            .width('auto')
            .constraintSize({ maxWidth: '72%' })
          }
          .width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 })
          .onClick((): void => { this.editorOpen = true; });
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row() {
            Text('ROLE.md')
              .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
            Blank();
            Row({ space: 4 }) {
              Text(this.liveBot().roleMarkdown.trim().length > 0
                ? botPlural(this.liveBot().roleMarkdown.split(/\r?\n/).length, 'line', 'lines', this.strings.language, '行')
                : botStrings(this.strings.language).empty)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
          }
          .width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 })
          .onClick((): void => { this.roleEditorOpen = true; });
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row() {
            Text(botStrings(this.strings.language).botMemories)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
            Blank();
            Text(botPlural(this.liveBot().memoryCount, 'entry', 'entries', this.strings.language, '条'))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
          }.width('100%').constraintSize({ minHeight: 46 }).padding({ left: 14, right: 14 });
        }
        .backgroundColor(this.palette.card)
        .borderRadius(18)
        .border({ width: 0.5, color: this.palette.line })
        .margin({ left: 16, right: 16 });

        Text(botStrings(this.strings.language).threadAndMaintenance)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 20, right: 20, top: 14, bottom: 6 })
          .width('100%');

        Column({ space: 8 }) {
          YuyuButton({
            text: botStrings(this.strings.language).startFreshMainThread,
            icon: 'refresh',
            buttonStyle: 'subtle',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            enabledState: this.hostConnected() && !this.maintenanceBusy,
            onTap: (): void => this.confirmResetMain(),
          });
          YuyuButton({
            text: botStrings(this.strings.language).deleteBot,
            icon: 'trash',
            buttonStyle: 'danger',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            enabledState: this.hostConnected() && !this.maintenanceBusy,
            onTap: (): void => this.confirmDelete(),
          });
        }
        .padding({ left: 16, right: 16 });
      }
      .padding({ bottom: 28 });
    }
    .layoutWeight(1)
    .align(Alignment.Top)
    .scrollBar(BarState.Off);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Header
        Row({ space: 11 }) {
          BotAvatarView({
          avatar: this.liveBot().avatar,
          avatarSize: 40,
          status: this.liveBot().needsYouCount > 0 ? 'needs_you' : this.liveBot().status,
          fallbackName: this.liveBot().name,
          ground: this.palette.desk,
          botHostId: this.hostId,
          botId: this.liveBot().id,
          botUpdatedAt: this.liveBot().updatedAt,
          customImageUrl: this.store.botAvatarUrl(this.hostId, this.liveBot().id),
          palette: this.palette,
          isDark: this.isDark,
          interactive: true,
          reduceMotion: this.store.reduceMotion,
        });

        Column({ space: 1.5 }) {
          Text(this.liveBot().name)
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text([
            this.liveBot().handle.length > 0 ? `@${this.liveBot().handle}` : '',
            this.hostName(),
            botProjectsChipLabel(this.liveBot(), this.strings.language),
          ].filter((x: string): boolean => x.length > 0).join(' · '))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 12 });

      // 4-segment tab switcher (explicit structural branches so ArkUI V1 re-renders cleanly)
      Row({ space: 4 }) {
        Text(this.activeRequests().length > 0
          ? `${botStrings(this.strings.language).tabWork} ${this.activeRequests().length}`
          : botStrings(this.strings.language).tabWork)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(this.tab === 'work' ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.tab === 'work' ? this.palette.ink : this.palette.ink3)
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .height(34)
          .borderRadius(9)
          .backgroundColor(this.tab === 'work' ? this.palette.card : Color.Transparent)
          .onClick((): void => this.selectTab('work'));

        Text(botStrings(this.strings.language).tabFiles)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(this.tab === 'files' ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.tab === 'files' ? this.palette.ink : this.palette.ink3)
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .height(34)
          .borderRadius(9)
          .backgroundColor(this.tab === 'files' ? this.palette.card : Color.Transparent)
          .onClick((): void => this.selectTab('files'));

        Text(botStrings(this.strings.language).tabChannels)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(this.tab === 'channels' ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.tab === 'channels' ? this.palette.ink : this.palette.ink3)
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .height(34)
          .borderRadius(9)
          .backgroundColor(this.tab === 'channels' ? this.palette.card : Color.Transparent)
          .onClick((): void => this.selectTab('channels'));

        Text(botStrings(this.strings.language).tabDetails)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(this.tab === 'details' ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.tab === 'details' ? this.palette.ink : this.palette.ink3)
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .height(34)
          .borderRadius(9)
          .backgroundColor(this.tab === 'details' ? this.palette.card : Color.Transparent)
          .onClick((): void => this.selectTab('details'));
      }
      .width('100%')
      .padding(3)
      .backgroundColor(this.palette.subtle)
      .borderRadius(12)
      .margin({ left: 16, right: 16, bottom: 12 });

      if (this.tab === 'work') {
        this.WorkTab();
      } else if (this.tab === 'files') {
        this.FilesTab();
      } else if (this.tab === 'channels') {
        this.ChannelsTab();
      } else {
        this.DetailsTab();
      }

      // Separate zero-size sheet anchors: ArkUI overwrites earlier .bindSheet() calls on the same node.
      Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.quickDispatchOpen, this.QuickDispatchSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        });
      Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.projectsSheetOpen, this.ProjectsSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        });
      Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.editorOpen, this.EditorSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        });
      Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.channelSheetOpen, this.ChannelConfigSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        });
      Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.roleEditorOpen, this.RoleEditorSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        });
      Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.previewOpen, this.FilePreviewSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      ToastOverlay({
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        bottomOffset: 24,
        language: this.strings.language,
      });
    }
    .width('100%')
    .height('100%');
  }
}

@Component
struct BotWorkspaceFilePreviewSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop entry: BotWorkspaceEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State fileContent: BotWorkspaceFileContent | undefined = undefined;
  @State loading: boolean = true;
  @State errorMessage: string = '';
  @State copied: boolean = false;
  @State revealing: boolean = false;
  onClose: () => void = () => {};

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private async revealOnComputer(): Promise<void> {
    if (!this.store.isHostConnected(this.hostId) || this.revealing) return;
    this.revealing = true;
    try {
      await this.store.runBotAction(
        `bot:reveal:${this.hostId}/${this.botId}/${this.entry.path}`,
        botActionFailedLead('bot_reveal_file', this.lang, this.hostName()),
        this.lang,
        async (): Promise<void> => {
          const ok = await this.store.botWorkspaceReveal(this.hostId, this.botId, this.entry.path);
          if (!ok) {
            throw new Error('');
          }
        },
      );
    } finally {
      this.revealing = false;
    }
  }

  aboutToAppear(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.errorMessage = '';
    try {
      this.fileContent = await this.store.botWorkspaceRead(this.hostId, this.botId, this.entry.path);
    } catch (error) {
      this.errorMessage = friendlyErrorWords(error, this.lang);
    } finally {
      this.loading = false;
    }
  }

  private copyContent(): void {
    if (this.fileContent === undefined) return;
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.fileContent.content);
      void pasteboard.getSystemPasteboard().setData(data);
    } catch { /* ignore */ }
    this.copied = true;
    setTimeout((): void => { this.copied = false; }, 1500);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(this.entry.name)
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1);
          Text(`${formatBytes(this.entry.size)} · ${this.entry.path}`)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 12 });

      if (this.loading) {
        Column() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 });
        }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else if (this.errorMessage.length > 0) {
        Column({ space: 6 }) {
          Text(botStrings(this.lang).couldNotReadFile)
            .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
          Text(this.errorMessage).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.danger);
        }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center).padding(20);
      } else if (this.fileContent !== undefined && this.fileContent.binary) {
        Column({ space: 6 }) {
          Text(botStrings(this.lang).binaryFile)
            .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
          Text(botStrings(this.lang).binaryFileBody.replace('{host}', this.store.hostById(this.hostId)?.name ?? this.hostId))
            .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
        }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center).padding(20);
      } else if (this.fileContent !== undefined) {
        Scroll() {
          Column({ space: 10 }) {
            if (this.fileContent.truncated) {
              Text(botStrings(this.lang).previewTruncated)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            Text(this.fileContent.content)
              .fontFamily(MONO_FONT_FAMILY)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .copyOption(CopyOptions.LocalDevice)
              .width('100%')
              .padding(14)
              .backgroundColor(this.palette.codeBlock)
              .borderRadius(14)
              .border({ width: 0.5, color: this.palette.line });
          }
          .padding({ left: 16, right: 16, bottom: 24 });
        }
        .layoutWeight(1)
        .align(Alignment.Top);

        if (this.fileContent.content.length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          Row({ space: 8 }) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: this.copied ? 'check' : 'copy', iconSize: 14, tint: this.palette.ink });
              Text(this.copied ? botStrings(this.lang).copied : botStrings(this.lang).copyText)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
            .layoutWeight(1)
            .height(42)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.palette.card)
            .borderRadius(12)
            .border({ width: 0.5, color: this.palette.line })
            .onClick((): void => this.copyContent());

            Row({ space: 5 }) {
              YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.ink2 });
              Text(this.revealing ? '...' : botStrings(this.lang).reveal)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2);
            }
            .height(42)
            .padding({ left: 14, right: 14 })
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.palette.subtle)
            .borderRadius(12)
            .enabled(this.store.isHostConnected(this.hostId) && !this.revealing)
            .opacity(this.store.isHostConnected(this.hostId) && !this.revealing ? 1 : 0.45)
            .onClick((): void => {
              void this.revealOnComputer();
            });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 18 });
        }
      }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      ToastOverlay({
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        bottomOffset: 84,
        language: this.lang,
      });
    }
    .width('100%')
    .height('100%');
  }
}

@Component
struct BotRoleEditorSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State draft: string = '';
  @State saving: boolean = false;
  @State errorMessage: string = '';
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.draft = this.bot.roleMarkdown;
  }

  private async save(): Promise<void> {
    this.saving = true;
    this.errorMessage = '';
    try {
      await this.store.updateBot(this.hostId, this.bot.id, { roleMarkdown: this.draft });
      this.onClose();
    } catch (error) {
      this.errorMessage = friendlyErrorWords(error, this.lang);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text('ROLE.md')
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(botStrings(this.lang).roleStandingInstructions.replace('{name}', this.bot.name))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 12 });

      TextArea({ text: this.draft })
        .fontFamily(MONO_FONT_FAMILY)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .backgroundColor(this.palette.card)
        .borderRadius(16)
        .border({ width: 0.5, color: this.palette.line })
        .padding(12)
        .margin({ left: 16, right: 16, bottom: 8 })
        .layoutWeight(1)
        .onChange((v: string): void => { this.draft = v; });

      if (this.errorMessage.length > 0) {
        Text(this.errorMessage)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.danger)
          .padding({ left: 20, right: 20, bottom: 8 })
          .width('100%');
      }

      Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
      Column() {
        YuyuButton({
          text: this.saving ? '...' : botStrings(this.lang).saveRoleMd,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          enabledState: !this.saving && this.store.isHostConnected(this.hostId),
          onTap: (): void => { void this.save(); },
        });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
