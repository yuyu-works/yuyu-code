// A Bot can take ownership of a share. A project always opens an editable draft.

import {
  BOT_SHARE_QUEUE_MAX,
  composeSharedPrompt,
  hasUnconfirmedShareSend,
  orderPinnedProjects,
  orderShareCandidateBots,
  pickDefaultShareBot,
  recentShareSessions,
} from '@yuyu/kit';
import type {
  AttachmentRecord,
  BotView,
  HostSummary,
  IncomingShareItem,
  IncomingSharePayload,
  PendingSystemShare,
  Project,
  SessionSummary,
  SharedDraftState,
  SharedItemKind,
  ShareEnding,
} from '@yuyu/kit';
import { TOP_INSET_KEY, BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { BotAvatarView } from './BotAvatarView';
import { Scrim } from './Scrim';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

const RECENT_PROJECT_COUNT = 3;

interface ShareProject {
  host: HostSummary;
  project: Project;
}

interface ShareProjects {
  rows: ShareProject[];
}

// The inbox keeps the same object across sheet rebuilds and replaces it on each edit.
interface ShareSubmission {
  resume?: (error: string, outcome?: string) => void;
}

const submissions = new WeakMap<PendingSystemShare, ShareSubmission>();

function canShareToProject(project: Project): boolean {
  return !project.missing && project.archivedAt === undefined && !!project.path;
}

@Component
export struct SystemShareSheet {
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop loading: boolean = false;
  @Prop @Watch('onPayloadChanged') payload: IncomingSharePayload | null = null;
  @Prop loadError: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State newSession: boolean = false;
  @State selectedHostId: string = '';
  @State projectPath: string = '';
  @State projects: Project[] = [];
  @State showAllProjects: boolean = false;
  @State private selectedAgentId: string = '';
  private agentByHost: Map<string, string> = new Map();
  private loginByHost: Map<string, string> = new Map();
  @State projectStatus: string = '';
  private projectRequest: number = 0;
  private active: boolean = false;
  onNewSession: (hostId: string, path: string, shareId: string) => void = () => {};

  @State selectedBotKey: string = '';
  @State selectedSessionId: string = '';
  @State noteText: string = '';
  @State submitting: boolean = false;
  @State submitError: string = '';
  @State outerHeight: number = 0;
  @State chromeHeight: number = 0;
  @State errorHeight: number = 0;

  private shownPayloadId: string = '';

  saved: (id: string) => PendingSystemShare | undefined = () => undefined;
  save: (item: PendingSystemShare) => boolean = () => false;
  onClose: (ending: ShareEnding, id: string) => void = () => {};
  /** While true the files are in use: the sheet must stay, and a newer share has to wait. */
  onBusyChange: (busy: boolean, id: string) => void = () => {};
  onPairComputer: () => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};

  aboutToAppear(): void {
    this.active = true;
    this.onPayloadChanged();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.projectRequest++;
  }

  /** A newer share replaced the one shown; the note and the error were about the old one. */
  onPayloadChanged(): void {
    const id = this.payload?.id ?? '';
    if (id === this.shownPayloadId) return;
    this.shownPayloadId = id;
    const item = this.saved(id);
    const submission = item && submissions.get(item);
    this.submitting = submission !== undefined;
    this.noteText = item?.note ?? '';
    this.submitError = '';
    this.projectRequest++;
    this.selectedHostId = '';
    this.projectPath = '';
    this.projects = [];
    this.showAllProjects = false;
    this.selectedAgentId = '';
    this.agentByHost.clear();
    this.loginByHost.clear();
    if (item?.hostId && item.agentId) {
      this.agentByHost.set(item.hostId, item.agentId);
      this.loginByHost.set(item.hostId, item.agentAccountId ?? '');
    }
    this.projectStatus = '';
    this.newSession = item?.newSession ?? false;
    this.selectDefaultTarget();
    if (submission && item) {
      submission.resume = (error: string, outcome?: string): void => {
        if (!this.active || this.shownPayloadId !== id) return;
        this.submitting = false;
        if (outcome === 'imported') {
          if (item.newSession && item.hostId && item.projectPath && this.saved(id) === item &&
            this.canShowResult(id) && this.store.hasSharedDraft(id)) {
            this.onNewSession(item.hostId, item.projectPath, id);
            return;
          }
        }
        if (item.newSession && item.hostId && this.saved(id) === item) {
          if (outcome === 'projects_unsupported') {
            this.selectedHostId = item.hostId;
            this.projectPath = item.projectPath;
            this.projectStatus = 'unsupported';
            return;
          }
          if (outcome === 'project') {
            this.selectedHostId = item.hostId;
            this.projectPath = '';
            this.projectStatus = 'error';
            this.submitError = error;
            return;
          }
          void this.loadProjects(item.hostId, item.projectPath);
        }
        this.submitError = error;
      };
    } else if (item?.newSession && item.hostId) {
      void this.loadProjects(item.hostId, item.projectPath);
    }
  }

  private rememberShare(): boolean {
    if (!this.active || this.submitting) return false;
    const item = this.saved(this.shownPayloadId);
    if (!item) return false;
    const agentId = this.newSession && this.selectedAgentId ? this.selectedAgentId : undefined;
    const agentAccountId = agentId ? this.loginByHost.get(this.selectedHostId) || undefined : undefined;
    if (item.note === this.noteText && item.hostId === this.selectedHostId && item.agentId === agentId &&
      item.agentAccountId === agentAccountId && item.projectPath === this.projectPath &&
      item.newSession === this.newSession) return true;
    const ok = this.save({ owner: item.owner, payload: item.payload, note: this.noteText,
      hostId: this.selectedHostId, projectPath: this.projectPath, newSession: this.newSession, agentId, agentAccountId });
    if (!ok) this.submitError = this.copy().shareNotStored;
    return ok;
  }

  private async loadProjects(hostId: string, restore: string = ''): Promise<void> {
    if (this.submitting) return;
    const request = ++this.projectRequest;
    this.newSession = true;
    this.selectedHostId = hostId;
    const options = hostId && this.store.hasSharedDraft(this.shownPayloadId)
      ? this.store.draftOptions(this.store.newDraftKey(this.shownPayloadId)) : undefined;
    if (!this.agentByHost.has(hostId) && options?.hostId === hostId && options.agentId && !options.automaticAgent) {
      this.agentByHost.set(hostId, options.agentId);
      this.loginByHost.set(hostId, options.accountId ?? '');
    }
    this.selectedAgentId = this.agentByHost.get(hostId) ?? '';
    this.projectPath = restore;
    this.projects = [];
    this.showAllProjects = false;
    this.submitError = '';
    this.rememberShare();
    if (!hostId || !this.store.isHostConnected(hostId)) {
      this.projectStatus = hostId ? 'offline' : '';
      return;
    }
    this.projectStatus = 'loading';
    if (this.store.hostAgentsByHost[hostId] === undefined) void this.store.refreshHostAgents(hostId);
    try {
      const list = await this.store.listProjects(hostId, true);
      if (!this.active || this.projectRequest !== request) return;
      const active = list.filter(canShareToProject);
      const pinned = active.filter((p: Project): boolean => p.pinnedAt !== undefined);
      const recent = active.filter((p: Project): boolean => p.pinnedAt === undefined);
      recent.sort((a: Project, b: Project): number => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
      this.projects = orderPinnedProjects(pinned, this.store.noProjectByHost[hostId]?.pinnedProjectOrder).concat(recent);
      this.showAllProjects = this.projects.findIndex((p: Project): boolean => p.path === restore) >= RECENT_PROJECT_COUNT;
      this.projectStatus = active.length ? 'ready' : 'empty';
      if (restore && !active.some((p: Project): boolean => p.path === restore)) {
        this.pickProject('');
        this.submitError = this.copy().shareMissingProject;
      }
    } catch (err) {
      if (request === this.projectRequest) {
        this.projectStatus = err instanceof Error && err.message === 'projects_unsupported' ? 'unsupported' : 'error';
      }
    }
  }

  private projectRows(): ShareProject[] {
    const rows: ShareProject[] = [];
    if (this.newSession) {
      const host = this.store.hostById(this.selectedHostId);
      if (host) {
        for (const project of this.projects) rows.push({ host, project });
      }
      return rows;
    }
    // Only suggest cached projects. Choosing one reads it back from its computer.
    for (const host of this.store.hosts) {
      if (!this.store.isHostConnected(host.id)) continue;
      for (const project of this.store.projectsForHost(host.id)) {
        if (canShareToProject(project)) rows.push({ host, project });
      }
    }
    return rows.sort((a: ShareProject, b: ShareProject): number => b.project.lastOpenedAt - a.project.lastOpenedAt);
  }

  private pickProject(path: string): void {
    if (this.submitting || (path && !this.projects.some((p: Project): boolean => p.path === path))) return;
    this.projectPath = path;
    this.submitError = '';
    this.rememberShare();
  }

  private projectAgents(): LiveAgent[] {
    return this.store.hostAgentsByHost[this.selectedHostId] ?? [];
  }

  private pickedAgentId(): string | undefined {
    if (!this.newSession) return undefined;
    // Only the editor's fresh list can establish that a saved choice is gone.
    return this.selectedAgentId || (this.projectPath ? this.store.defaultStartAgentForHost(this.selectedHostId)?.id : undefined);
  }

  private pickedAgentName(): string {
    const id = this.pickedAgentId();
    return this.projectAgents().find((agent: LiveAgent): boolean => agent.id === id)?.name || id || '';
  }

  private agentMenu(): MenuElement[] {
    const request = this.projectRequest;
    const path = this.projectPath;
    return this.projectAgents().map((agent: LiveAgent): MenuElement => ({
      value: agent.name || agent.id,
      action: (): void => {
        if (!this.active || this.submitting || this.store.sharesBlocked || !this.newSession ||
          request !== this.projectRequest || path !== this.projectPath || !this.store.isHostConnected(this.selectedHostId) ||
          !this.projectAgents().some((a: LiveAgent): boolean => a.id === agent.id)) return;
        this.selectedAgentId = agent.id;
        this.agentByHost.set(this.selectedHostId, agent.id);
        this.loginByHost.set(this.selectedHostId, this.store.sessionLoginId(this.selectedHostId, agent.id) ?? '');
        this.submitError = '';
        this.rememberShare();
      },
    }));
  }

  private projectNotice(): string {
    if (!this.selectedHostId) return '';
    if (!this.store.isHostConnected(this.selectedHostId) || this.projectStatus === 'offline') return this.copy().shareHostOffline;
    if (this.projectStatus === 'loading') return this.copy().shareLoadingItems;
    if (this.projectStatus === 'empty') return this.copy().shareNoProjects;
    if (this.projectStatus === 'unsupported') return this.copy().shareProjectsUnsupported;
    if (this.projectStatus === 'error') return this.copy().shareProjectsFailed;
    return '';
  }

  private oversizedNotices(names: string[]): string {
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    const lines: string[] = [];
    counts.forEach((count: number, name: string): void => {
      const notice = this.copy().shareOversizedNotice.replace('{name}', name);
      lines.push(count > 1 ? `${notice} × ${count}` : notice);
    });
    return lines.join('\n');
  }

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private candidateBots(): BotView[] {
    return orderShareCandidateBots(
      this.store.bots,
      this.store.personalBotIdMap(),
      this.store.personalAgentSupportedHostSet(),
      this.store.onlineHostSet(),
    );
  }

  private hasBotTargets(): boolean {
    return !this.newSession && this.store.anyHostSupportsPersonalAgent() && this.candidateBots().length > 0;
  }

  private hasPersonalAgentMode(): boolean {
    return this.selectedSessionId.length === 0 && this.hasBotTargets();
  }

  private recentSessions(): SessionSummary[] {
    return recentShareSessions(this.store.sessions, this.selectedSessionId);
  }

  private botKey(bot: BotView): string {
    return `${bot.hostId}/${bot.id}`;
  }

  private selectDefaultTarget(): void {
    this.selectedBotKey = '';
    this.selectedSessionId = '';
    if (this.newSession) return;
    const picked = pickDefaultShareBot(
      this.store.bots,
      this.store.personalBotIdMap(),
      this.store.personalAgentSupportedHostSet(),
      this.store.onlineHostSet(),
    );
    if (picked !== null) {
      this.selectedBotKey = this.botKey(picked);
    } else {
      const sessions = this.recentSessions();
      if (sessions.length > 0) {
        this.selectedSessionId = sessions[0].id;
      }
    }
  }

  private selectedBot(): BotView | undefined {
    const bots = this.candidateBots();
    if (bots.length === 0) return undefined;
    const match = bots.find((b: BotView): boolean => this.botKey(b) === this.selectedBotKey);
    return match;
  }

  private selectedSession(): SessionSummary | undefined {
    const list = this.recentSessions();
    if (list.length === 0) return undefined;
    const match = list.find((s: SessionSummary): boolean => s.id === this.selectedSessionId);
    return match;
  }

  private selectedBotIsOnline(): boolean {
    const bot = this.selectedBot();
    return bot !== undefined && this.store.isHostConnected(bot.hostId);
  }

  private selectedBotHost(): HostSummary | undefined {
    return this.store.hostById(this.selectedBot()?.hostId ?? '');
  }

  private isConnecting(): boolean {
    const signal = this.store.hostSignal(this.selectedBotHost());
    return signal === 'connecting' || signal === 'reconnecting';
  }

  private waitingText(): string {
    const c = this.copy();
    return this.isConnecting()
      ? c.shareConnectingBanner.replace('{host}', this.selectedBotHost()?.name ?? '')
      : c.shareOfflineBanner;
  }

  private draftState(): SharedDraftState {
    const files = this.payload === null ? 0 : this.fileUrisOf(this.payload).length;
    if (this.newSession) return this.selectedHostId
      ? this.store.sharedSessionState(this.shownPayloadId, this.selectedHostId, files) : 'ready';
    if (this.hasPersonalAgentMode()) {
      const bot = this.selectedBot();
      return bot === undefined ? 'ready' : this.store.sharedDraftStateFor(bot.hostId, bot.id, '', files, this.shownPayloadId);
    }
    const session = this.selectedSession();
    return session === undefined ? 'ready' : this.store.sharedDraftStateFor(session.hostId, '', session.id, files, this.shownPayloadId);
  }

  private selectedTargetUnconfirmed(): boolean {
    return this.newSession && !!this.selectedHostId && !!this.projectPath &&
      hasUnconfirmedShareSend(this.store.sharedDraftForDiscard(this.shownPayloadId).shareSends,
        this.selectedHostId, this.projectPath);
  }

  /** Why the files cannot go into the draft now; empty when they can. */
  private draftNotice(): string {
    const c = this.copy();
    switch (this.draftState()) {
      case 'connecting':
      case 'offline': return c.shareDraftNeedsComputer;
      case 'unsupported': return c.shareUploadUnsupported;
      case 'full': return c.shareDraftFull + ' ' + (this.payload ? this.fileNamesOf(this.payload).join(', ') : '');
      default: return '';
    }
  }

  private selectedBotIsPersonal(): boolean {
    const bot = this.selectedBot();
    return bot !== undefined && this.store.isPersonalBot(bot);
  }

  private submissionWarning(): string {
    if (this.submitError) return this.submitError;
    return this.saved(this.shownPayloadId)?.reviewHandoff ? this.copy().shareQueueUncertainHint : '';
  }

  private canSubmitNow(): boolean {
    if (!this.hasPersonalAgentMode() || this.saved(this.shownPayloadId)?.reviewHandoff) return false;
    if (this.loading || this.submitting || this.payload === null || this.payload.items.length === 0) {
      return false;
    }
    const bot = this.selectedBot();
    if (bot === undefined) return false;
    if (bot.paused) return false;
    return true;
  }

  private canSaveDraft(): boolean {
    if (this.loading || this.submitting || this.payload === null || this.payload.items.length === 0) {
      return false;
    }
    if (this.newSession) return this.projectStatus === 'ready' && this.store.isHostConnected(this.selectedHostId) &&
      this.projects.some((p: Project): boolean => p.path === this.projectPath) && this.draftState() === 'ready';
    const target = this.hasPersonalAgentMode() ? this.selectedBot() : this.selectedSession();
    return target !== undefined && this.draftState() === 'ready';
  }

  private scrollMaxHeight(): number {
    if (this.outerHeight <= 0 || this.chromeHeight <= 0) {
      return 380;
    }
    const buttons = 8 + 46 + Math.max(16, this.bottomInset + 12);
    const warning = this.submissionWarning().length > 0 ? this.errorHeight : 0;
    const avail = this.outerHeight - this.topInset - this.chromeHeight - buttons - warning - 40;
    return Math.max(0, Math.min(440, avail));
  }

  private previewHeaderLabel(p: IncomingSharePayload): string {
    const c = this.copy();
    const parts: string[] = [];
    if (p.textCount > 0) {
      parts.push(p.items.some((i: IncomingShareItem): boolean => i.kind === 'link') ? c.shareLinkLabel : c.shareTextLabel);
    }
    if (p.imageCount > 0) {
      parts.push(c.shareImagesCount.replace('{n}', String(p.imageCount)));
    }
    if (p.fileCount > 0) {
      parts.push(c.shareFilesCount.replace('{n}', String(p.fileCount)));
    }
    return parts.length > 0 ? parts.join(' · ') : c.shareCountItems.replace('{n}', String(p.items.length));
  }

  private previewText(): string {
    if (this.newSession && this.store.hasSharedDraft(this.shownPayloadId)) {
      return this.store.draftText(this.store.newDraftKey(this.shownPayloadId));
    }
    return this.payload?.combinedText ?? '';
  }

  private firstImageUri(p: IncomingSharePayload): string {
    for (let i = 0; i < p.fileItems.length; i++) {
      if (p.fileItems[i].kind === 'image' && (p.fileItems[i].uri ?? '').length > 0) {
        return p.fileItems[i].uri!;
      }
    }
    return '';
  }

  private fileUrisOf(p: IncomingSharePayload): string[] {
    const out: string[] = [];
    for (let i = 0; i < p.fileItems.length; i++) {
      if ((p.fileItems[i].uri ?? '').length > 0) out.push(p.fileItems[i].uri!);
    }
    return out;
  }

  private fileNamesOf(p: IncomingSharePayload): string[] {
    const out: string[] = [];
    for (let i = 0; i < p.fileItems.length; i++) {
      if ((p.fileItems[i].uri ?? '').length > 0) out.push(p.fileItems[i].title);
    }
    return out;
  }

  private fileKindsOf(p: IncomingSharePayload): SharedItemKind[] {
    const out: SharedItemKind[] = [];
    for (let i = 0; i < p.fileItems.length; i++) {
      if ((p.fileItems[i].uri ?? '').length > 0) out.push(p.fileItems[i].kind);
    }
    return out;
  }

  private beginSubmission(id: string): PendingSystemShare | undefined {
    const item = this.saved(id);
    if (item) submissions.set(item, {});
    this.submitting = true;
    this.submitError = '';
    this.onBusyChange(true, id);
    return item;
  }

  private endSubmission(id: string, item: PendingSystemShare | undefined, outcome?: string): void {
    if (this.shownPayloadId === id) this.submitting = false;
    if (item) {
      const submission = submissions.get(item);
      submissions.delete(item);
      submission?.resume?.(this.submitError, outcome);
    }
    this.onBusyChange(false, id);
  }

  private canFinishSubmission(id: string, item: PendingSystemShare | undefined): boolean {
    // A successful Bot claim hides the item before the sheet closes.
    const current = this.saved(id);
    return !current || current === item;
  }

  private async discardShare(): Promise<void> {
    const id = this.shownPayloadId;
    const item = this.saved(id);
    if (!this.active || this.submitting || !item || this.payload?.id !== id) return;
    const draft = this.store.sharedDraftForDiscard(id);
    const ids = draft.sharedFileIds;
    const files = draft.attachments ?? [];
    const note = this.noteText;
    const edited = this.store.sharedDraftNeedsConfirmation(id) || !!draft.shareSends?.length || !!note.trim() ||
      !!item.note.trim() || (ids !== undefined &&
      (draft.text !== composeSharedPrompt(item.payload, '') || files.length !== item.payload.fileItems.length ||
        files.some((file: AttachmentRecord, i: number): boolean => file.id !== ids[i])));
    if (edited) {
      const copy = this.copy();
      const text = (draft.text || item.payload.combinedText).trim();
      const names = this.fileNamesOf(item.payload);
      for (const file of files) if (!names.includes(file.name)) names.push(file.name);
      const details = [note && !text.startsWith(note) ? note : '', text, names.join(', ')]
        .filter((part: string): boolean => !!part).map((part: string): string =>
          part.length > 100 ? part.slice(0, 100) + '…' : part).join('\n');
      this.submitting = true;
      try {
        const answer = await this.getUIContext().getPromptAction().showDialog({
          title: copy.shareDiscard,
          message: copy.shareDiscardEdited + '\n\n' + details,
          buttons: [
            { text: copy.shareCancel, color: this.palette.ink2 },
            { text: copy.shareDiscard, color: this.palette.dangerStrong },
          ],
        });
        if (answer.index !== 1 || !this.active || this.shownPayloadId !== id || this.saved(id) !== item ||
          this.noteText !== note || this.store.sharedDraftForDiscard(id) !== draft) return;
      } catch {
        return;
      } finally {
        if (this.shownPayloadId === id) this.submitting = false;
      }
    }
    this.onClose('discarded', id);
  }

  private canShowResult(id: string): boolean {
    return this.active && this.shownPayloadId === id && !this.store.sharesBlocked;
  }

  private async submitHandToIt(): Promise<void> {
    const bot = this.selectedBot();
    const p = this.payload;
    if (bot === undefined || p === null || this.store.sharesBlocked || !this.canSubmitNow()) return;
    const c = this.copy();
    const item = this.beginSubmission(p.id);
    try {
      const accepted = await this.store.handOverToBot(
        bot,
        composeSharedPrompt(p, this.noteText),
        p.items[0]?.title ?? bot.name,
        this.fileUrisOf(p),
        this.fileNamesOf(p),
        this.fileKindsOf(p),
        p.id,
      );
      if (!accepted) {
        this.submitError = c.shareQueueFull.replace('{n}', String(BOT_SHARE_QUEUE_MAX));
        return;
      }
      if (!this.canFinishSubmission(p.id, item)) return;
      if (this.canShowResult(p.id) && !this.store.isHostConnected(bot.hostId)) {
        this.store.showToast((this.isConnecting() ? c.shareQueuedConnectingToast : c.shareQueuedOfflineToast)
          .replace('{host}', this.selectedBotHost()?.name ?? '')
          .replace('{name}', bot.name), '', undefined, 'clock');
      }
      this.onClose('handed_over', p.id);
      if (this.canShowResult(p.id)) this.onOpenBot(bot.hostId, bot.id);
    } catch (error) {
      this.submitError = (error as Error).message === 'share_claim_changed' ? c.shareClaimChanged : c.shareNotStored;
    } finally {
      this.endSubmission(p.id, item);
    }
  }

  private async submitSaveDraft(): Promise<void> {
    const p = this.payload;
    if (p === null || this.store.sharesBlocked || !this.canSaveDraft()) return;
    if (this.newSession) {
      const host = this.selectedHostId;
      const path = this.projectPath;
      const request = this.projectRequest;
      if (!this.rememberShare()) return;
      const current = (): boolean => this.active && this.projectRequest === request && this.payload?.id === p.id &&
        this.selectedHostId === host && this.projectPath === path && this.newSession;
      const item = this.beginSubmission(p.id);
      let outcome = '';
      try {
        await this.store.importSessionShare(p.id, host, path, composeSharedPrompt(p, this.noteText),
          this.fileUrisOf(p), this.fileNamesOf(p), this.fileKindsOf(p), current);
        outcome = 'imported';
        if (current() && this.canShowResult(p.id)) this.onNewSession(host, path, p.id);
      } catch (error) {
        const reason = (error as Error).message;
        outcome = reason;
        if (reason === 'projects_unsupported') {
          if (current()) this.projectStatus = 'unsupported';
          return;
        }
        if (current() && reason === 'project') {
          this.projectPath = '';
          this.projectStatus = 'error';
        }
        this.submitError = reason === 'storage' ? this.copy().shareNotStored :
          reason === 'project' ? this.copy().shareMissingProject :
          reason === 'share_upload_unconfirmed' ? this.copy().shareUploadUnconfirmed :
          reason === 'extra' ? this.copy().shareExtraFiles : this.copy().shareImportFailed;
      } finally {
        this.endSubmission(p.id, item, outcome);
      }
      return;
    }
    const bot = this.hasPersonalAgentMode() ? this.selectedBot() : undefined;
    const session = bot === undefined ? this.selectedSession() : undefined;
    const targetName = bot?.name ?? session?.title ?? '';
    const targetHostId = bot?.hostId ?? session?.hostId ?? '';

    const item = this.beginSubmission(p.id);
    try {
      await this.store.saveSharedToDraft(
        targetHostId,
        bot?.id ?? '',
        session?.id ?? '',
        composeSharedPrompt(p, this.noteText),
        this.fileUrisOf(p),
        this.fileNamesOf(p),
        this.fileKindsOf(p),
        p.id,
      );
      if (!this.canFinishSubmission(p.id, item)) return;
      if (this.canShowResult(p.id)) {
        this.store.showToast(this.copy().shareSavedDraftToast.replace('{name}', targetName));
      }
      this.onClose('drafted', p.id);
      if (!this.canShowResult(p.id)) return;
      if (bot !== undefined) this.onOpenBot(bot.hostId, bot.id);
      else if (session !== undefined) this.onOpenSession(session.id);
    } catch (error) {
      this.submitError = this.store.shareErrorText(error as Error, targetName, targetHostId);
    } finally {
      this.endSubmission(p.id, item);
    }
  }

  private draftLabel(): string {
    if (!this.newSession) return this.copy().shareSecondaryDraft;
    return this.submitting ? this.copy().shareOpening : this.copy().shareEdit;
  }

  @Builder
  private ProjectChoices() {
    Column({ space: 8 }) {
      Text(this.copy().sharePickHost)
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .width('100%');
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.store.hosts, (host: HostSummary) => {
            Text(host.name)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.selectedHostId === host.id ? this.palette.control : this.palette.ink)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: 220 })
              .padding(10)
              .borderRadius(14)
              .backgroundColor(this.selectedHostId === host.id ? this.palette.controlTint : this.palette.subtle)
              .onClick((): void => { void this.loadProjects(host.id); });
          }, (h: HostSummary): string => JSON.stringify([h.id, h.name, this.selectedHostId]));
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .width('100%');
      if (this.projectNotice()) {
        Text(this.projectNotice())
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');
        if (this.projectStatus !== 'loading') {
          Text(this.copy().shareRetry)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.control)
            .padding(8)
            .onClick((): void => { void this.loadProjects(this.selectedHostId, this.projectPath); });
        }
      } else {
        this.ProjectRows({ rows: this.projectRows() });
      }
    }
    .width('100%')
    .enabled(!this.submitting);
  }

  @Builder
  private AgentChoice() {
    Row({ space: 6 }) {
      Text(this.copy().shareAgent)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink2);
      Text(this.pickedAgentName())
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1);
      YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.control });
    }
    .constraintSize({ minHeight: 44, maxWidth: '100%' })
    .padding({ left: 10, right: 10 })
    .borderRadius(12)
    .backgroundColor(this.palette.controlTint)
    .bindMenu(this.agentMenu());
  }

  @Builder
  private ProjectRows($$: ShareProjects) {
    if ($$.rows.length > 0) {
      Column({ space: 8 }) {
        Text(this.copy().shareNewSessionIn)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .width('100%');
        ForEach(this.showAllProjects ? $$.rows : $$.rows.slice(0, RECENT_PROJECT_COUNT), (row: ShareProject) => {
          Column({ space: 2 }) {
            Text(row.project.name)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.newSession && this.projectPath === row.project.path ? this.palette.control : this.palette.ink)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(row.host.name + ' · ' + row.project.path)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .width('100%')
          .padding(10)
          .borderRadius(12)
          .backgroundColor(this.newSession && this.projectPath === row.project.path ? this.palette.controlTint : this.palette.card)
          .onClick((): void => {
            if (!this.newSession) void this.loadProjects(row.host.id, row.project.path);
            else if (this.selectedHostId === row.host.id) this.pickProject(row.project.path);
          });
          if (this.newSession && this.projectPath === row.project.path && this.projectAgents().length > 1) {
            this.AgentChoice();
          }
        }, (row: ShareProject): string => JSON.stringify([row.host.id, row.host.name, row.project.path,
          row.project.name, this.newSession, this.projectPath]));
        if (!this.showAllProjects && $$.rows.length > RECENT_PROJECT_COUNT) {
          Text(this.copy().shareAllProjects)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.control)
            .width('100%')
            .constraintSize({ minHeight: 44 })
            .onClick((): void => { this.showAllProjects = true; });
        }
      }
      .width('100%')
      .enabled(!this.submitting);
    }
  }

  @Builder
  private BotTargetChip(bot: BotView) {
    Row({ space: 6 }) {
      BotAvatarView({
        avatar: bot.avatar,
        avatarSize: 20,
        fallbackName: bot.name,
        botHostId: bot.hostId,
        botId: bot.id,
        botUpdatedAt: bot.updatedAt,
        customImageUrl: this.store.botAvatars[`${bot.hostId}/${bot.id}`] ?? '',
        palette: this.palette,
        isDark: this.isDark,
        quiet: true,
        reduceMotion: this.store.reduceMotion,
      });
      Text(bot.name)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontWeight(this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot)
          ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot)
          ? this.palette.control : this.palette.ink)
        .maxLines(1);
    }
    .padding({ left: 8, right: 12, top: 7, bottom: 7 })
    .borderRadius(999)
    .backgroundColor(this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot)
      ? this.palette.controlTint : this.palette.subtle)
    .border({
      width: this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot) ? 1.2 : 0.5,
      color: this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot)
        ? this.palette.control : this.palette.line,
    })
    .opacity(bot.paused ? 0.6 : 1)
    .accessibilityText(this.store.isPersonalBot(bot) ? `${bot.name}, ${this.copy().assistantBadge}` : bot.name)
    .onClick((): void => {
      if (this.submitting) return;
      this.selectedSessionId = '';
      this.selectedBotKey = this.botKey(bot);
      this.submitError = '';
    });
  }

  @Builder
  private PreviewCard() {
    Row({ space: 12 }) {
      Column({ space: 4 }) {
        Text(this.previewHeaderLabel(this.payload!))
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        if (this.previewText().length > 0) {
          Text(this.previewText())
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        } else if (this.payload!.fileItems.length > 0) {
          Text(this.payload!.fileItems.map((f: IncomingShareItem): string => f.title).slice(0, 3).join('\n'))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      if (this.firstImageUri(this.payload!).length > 0) {
        Image(this.firstImageUri(this.payload!))
          .width(52)
          .height(52)
          .borderRadius(10)
          .objectFit(ImageFit.Cover)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line });
      } else if (this.payload!.fileItems.length > 0) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'file', iconSize: 22, tint: this.palette.ink2 });
        }
        .width(48)
        .height(48)
        .borderRadius(10)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({ width: 0.5, color: this.palette.line })
    .alignItems(VerticalAlign.Top);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({
        tint: this.palette.scrim,
        onBack: (): void => {
          this.onClose('paused', this.shownPayloadId);
        },
      });

      Column({ space: 0 }) {
        Column({ space: 0 }) {
          Row() {
            Column()
              .width(36)
              .height(4)
              .borderRadius(2)
              .backgroundColor(this.palette.lineStrong);
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 10, bottom: 8 });

          Row() {
            Text(this.copy().shareCancel)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontColor(this.palette.control)
              .padding({ top: 4, bottom: 4, right: 8 })
              .accessibilityText(this.copy().shareCancel)
              .onClick((): void => {
                this.onClose('paused', this.shownPayloadId);
              });
            Blank();
            Text(this.copy().shareSheetTitle)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1);
            Blank();
            Text(this.copy().shareCancel)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .opacity(0);
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 10 })
          .alignItems(VerticalAlign.Center);
        }
        .onAreaChange((_oldVal: Area, nextVal: Area): void => {
          const h = Number(nextVal.height);
          if (Number.isFinite(h) && h > 0) this.chromeHeight = h;
        });

        Scroll() {
          Column({ space: 12 }) {
            if (this.loading) {
              Column({ space: 10 }) {
                Row({ space: 8 }) {
                  TurnDots({
                    phase: 'read',
                    color: this.palette.ink3,
                    dotGridSize: 16,
                    reduceMotion: this.store.reduceMotion,
                  });
                  Text(this.copy().shareLoadingItems)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
                .width('100%')
                .justifyContent(FlexAlign.Center)
                .padding({ top: 18, bottom: 18 });
              }
              .width('100%')
              .padding(14)
              .backgroundColor(this.palette.subtle)
              .borderRadius(14);
            } else if (this.loadError === 'login') {
              Text(this.copy().shareSignInFirst)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center)
                .padding(18);
            } else if (this.store.hosts.length === 0) {
              Column({ space: 10 }) {
                YuyuIcon({ icon: 'computer', iconSize: 28, tint: this.palette.ink3 });
                Text(this.copy().shareNoComputersTitle)
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.copy().shareNoComputersBody)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .textAlign(TextAlign.Center);
                Button(this.copy().sharePairComputerAction, { type: ButtonType.Normal })
                  .width('100%')
                  .height(44)
                  .borderRadius(12)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .backgroundColor(this.palette.primaryBg)
                  .onClick((): void => {
                    this.onClose('cancelled', this.shownPayloadId);
                    this.onPairComputer();
                  });
              }
              .width('100%')
              .padding(18)
              .alignItems(HorizontalAlign.Center);
            } else if (this.payload === null || this.payload.items.length === 0) {
              Column({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 24, tint: this.palette.warning });
                Text(this.loadError === 'storage' ? this.copy().shareNotStored : this.loadError.length > 0 ? this.copy().shareReadFailed : this.copy().shareNothingUsable)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .textAlign(TextAlign.Center);
                if (this.payload?.unreadableNames?.length) {
                  Text(this.copy().shareReadFailed + ' ' + (this.payload?.unreadableNames ?? []).join(', '))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
                if (this.payload !== null && this.payload.oversizedNames.length > 0) {
                  Text(this.oversizedNotices(this.payload.oversizedNames))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
              }
              .width('100%')
              .padding(18)
              .alignItems(HorizontalAlign.Center);
            } else {
              if (!this.newSession || !this.store.hasSharedDraft(this.shownPayloadId)) {
                Text(this.newSession ? this.copy().shareChooseOther : this.copy().shareNewSession)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .width('100%')
                  .padding(12)
                  .backgroundColor(this.palette.controlTint)
                  .borderRadius(12)
                  .enabled(!this.submitting)
                  .onClick((): void => {
                    if (this.newSession) {
                      this.projectRequest++;
                      this.newSession = false;
                      this.showAllProjects = false;
                      this.selectDefaultTarget();
                      this.rememberShare();
                    } else {
                      void this.loadProjects('');
                    }
                  });
              }
              if (this.newSession) {
                this.ProjectChoices();
              } else if (this.hasBotTargets()) {
                Column({ space: 7 }) {
                  Text(this.copy().shareTargetLabel)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .width('100%');

                  Scroll() {
                    Row({ space: 8 }) {
                      ForEach(this.candidateBots(), (bot: BotView) => {
                        this.BotTargetChip(bot);
                      }, (b: BotView): string => `${this.botKey(b)}:${this.selectedBotKey}:${b.paused ? 1 : 0}`);
                    }
                  }
                  .scrollable(ScrollDirection.Horizontal)
                  .scrollBar(BarState.Off)
                  .width('100%');

                  if (this.hasPersonalAgentMode()) {
                    Text(this.selectedBotIsPersonal()
                      ? this.copy().shareHintPersonal
                      : this.copy().shareHintSpecialist)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .width('100%');
                  }
                }
                .width('100%');
              }
              if (!this.newSession) {
                this.ProjectRows({ rows: this.projectRows() });
              }
              if (!this.newSession && (!this.hasBotTargets() || this.recentSessions().length > 0)) {
                Column({ space: 8 }) {
                  Text(this.copy().shareRecentSessionsLabel)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .width('100%');
                  if (this.recentSessions().length === 0) {
                    Text(this.store.personalAgentSupportedHostSet().size > 0
                      ? this.copy().shareNoBotsOnSupportedHostBody
                      : this.copy().shareNoSessionsBody)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .width('100%');
                  } else {
                    Column({ space: 0 }) {
                      ForEach(this.recentSessions(), (sess: SessionSummary, idx: number) => {
                        if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                        Row({ space: 10 }) {
                          Column({ space: 2 }) {
                            Text(sess.title)
                              .fontSize(scaledFont(14, this.store.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis });
                            Text(sess.hostName)
                              .fontSize(scaledFont(12, this.store.textSizeIndex))
                              .fontColor(this.palette.ink3)
                              .maxLines(1);
                          }
                          .layoutWeight(1)
                          .alignItems(HorizontalAlign.Start);
                          if (this.selectedSessionId === sess.id) {
                            YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                          }
                        }
                        .width('100%')
                        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                        .onClick((): void => {
                          if (this.submitting) return;
                          this.selectedBotKey = '';
                          this.selectedSessionId = sess.id;
                          this.submitError = '';
                        });
                      }, (s: SessionSummary): string => `${s.id}:${this.selectedSessionId}`);
                    }
                    .backgroundColor(this.palette.card)
                    .borderRadius(12)
                    .border({ width: 0.5, color: this.palette.line });
                  }
                }
                .width('100%');
              }

              this.PreviewCard();

              if (this.payload.oversizedNames.length > 0) {
                ForEach(this.payload.oversizedNames, (name: string) => {
                  Text(this.copy().shareOversizedNotice.replace('{name}', name))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.warning)
                    .width('100%');
                }, (n: string, i: number): string => `ov-${i}-${n}`);
              }

              if (this.payload.droppedCount > 0) {
                Text(this.copy().shareLimitDroppedNotice.replace('{n}', String(this.payload.droppedCount)))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .width('100%');
              }

              if (this.payload.droppedNames?.length || this.payload.unreadableNames?.length) {
                Text((this.payload.droppedNames ?? []).concat(this.payload.unreadableNames ?? []).join('、'))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .width('100%');
              }
              if (this.payload.unreadableNames?.length) {
                Text(this.copy().shareReadFailed)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .width('100%');
              }

              TextInput({ text: this.noteText, placeholder: this.copy().shareNotePlaceholder })
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .padding({ left: 12, right: 12, top: 11, bottom: 11 })
                .width('100%')
                .enabled(!this.submitting && (!this.newSession || !this.store.hasSharedDraft(this.shownPayloadId)))
                .onChange((val: string): void => {
                  if (!this.active || this.submitting || this.store.sharesBlocked) return;
                  this.noteText = val;
                  this.rememberShare();
                });

              // Handing over also works while the computer is not there: the share waits for it.
              if (this.hasPersonalAgentMode() && !this.selectedBotIsOnline()) {
                Row({ space: 7 }) {
                  YuyuIcon({
                    icon: 'clock',
                    iconSize: 15,
                    tint: this.isConnecting() ? this.palette.ink3 : this.palette.warning,
                  });
                  Text(this.waitingText())
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.isConnecting() ? this.palette.ink3 : this.palette.warning)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
              }

              if (this.selectedTargetUnconfirmed()) {
                Text(this.copy().shareSendUnconfirmed)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong)
                  .width('100%');
              }

              if (this.draftNotice().length > 0) {
                Text(this.draftNotice())
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              }

              if (this.hasPersonalAgentMode() && this.selectedBot()?.paused === true) {
                Row({ space: 7 }) {
                  YuyuIcon({ icon: 'pause', iconSize: 15, tint: this.palette.warning });
                  Text(this.copy().sharePausedBanner)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.warning)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
              }
            }
            if (this.payload !== null && this.saved(this.shownPayloadId) !== undefined) {
              Text(this.copy().shareDiscard)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .padding(10)
                .enabled(!this.submitting)
                .onClick((): void => { void this.discardShare(); });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 12 });
        }
        .constraintSize({ maxHeight: this.scrollMaxHeight() })
        .scrollBar(BarState.Off);

        if (!this.loading && this.store.hosts.length > 0 && this.payload !== null && this.payload.items.length > 0) {
          if (this.submissionWarning().length > 0) {
            Row({ space: 7 }) {
              YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
              Text(this.submissionWarning())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .backgroundColor(this.palette.dangerTint)
            .borderRadius(10)
            .onAreaChange((_oldVal: Area, nextVal: Area): void => {
              const h = Number(nextVal.height);
              if (Number.isFinite(h) && h > 0) this.errorHeight = h;
            });
          }
          Row({ space: 10 }) {
            Button(this.draftLabel(), { type: ButtonType.Normal })
              .layoutWeight(1)
              .padding({ left: 6, right: 6 })
              .height(46)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.newSession ? this.palette.primaryInk : this.palette.ink)
              .backgroundColor(this.newSession ? this.palette.primaryBg : this.palette.card)
              .border({ width: 0.5, color: this.palette.lineStrong })
              .borderRadius(23)
              .enabled(this.canSaveDraft())
              .opacity(this.canSaveDraft() ? 1 : 0.45)
              .accessibilityText(this.draftLabel())
              .onClick((): void => { void this.submitSaveDraft(); });

            if (this.hasPersonalAgentMode()) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.submitting) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.control,
                      dotGridSize: 14,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                  Text(this.submitting ? this.copy().shareSendingLabel : this.copy().sharePrimaryHandToIt)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control);
                }
              }
              .layoutWeight(1)
              .height(46)
              .backgroundColor(this.palette.controlTint)
              .border({ width: 0.8, color: this.palette.control })
              .borderRadius(23)
              .enabled(this.canSubmitNow())
              .opacity(this.canSubmitNow() ? 1 : 0.45)
              .accessibilityText(this.copy().sharePrimaryHandToIt)
              .onClick((): void => { void this.submitHandToIt(); });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 8, bottom: Math.max(16, this.bottomInset + 12) });
        } else {
          Blank().height(Math.max(12, this.bottomInset + 8));
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 520 })
      .backgroundColor(this.palette.app)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line })
      .shadow({ radius: 24, color: this.isDark ? '#66000000' : '#26000000', offsetY: -4 });
    }
    .width('100%')
    .height('100%')
    .onAreaChange((_oldVal: Area, nextVal: Area): void => {
      const h = Number(nextVal.height);
      if (Number.isFinite(h) && h > 0) this.outerHeight = h;
    });
  }
}
