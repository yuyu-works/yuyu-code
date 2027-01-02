// Host General Settings Page (1:1 port of GeneralSettingsPage.swift):
// - Prompt suggestions, session titles and Workflows toggles
// - Default agent and model for lightweight tasks
// - When idle sessions let their agent go (`sessions.idleRelease` says the rule in force)
// - Shell and the folder worktrees go to
// - Whether cloud features are on, which only the computer itself changes

import {
  botWorkSpendCopy,
  DEFAULT_IDLE_COMPACT_LEAD_MINUTES,
  DEFAULT_IDLE_COMPACT_MIN_PERCENT,
  IDLE_COMPACT_LEAD_MINUTES,
  IDLE_COMPACT_MIN_PERCENTS,
} from '@yuyu/kit';
import type {
  ConfigChoice, HostLightModelConfig, HostSettings, HostSettingsIdleSessionsPatch, HostSettingsPatch, IdleReleasePolicy, IdleReleaseState, LightAgentChoice,
  RichAgentStatus, SessionConfig,
} from '@yuyu/kit';
import type { AgentStartOptions } from '../state/BotProtocol';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { HostWireEvent } from '../state/LiveSessions';
import { gitFilesCopy } from '../theme/GitFilesStrings';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostSwitch } from '../components/HostSwitch';
import { PageTitleBar } from '../components/PageTitleBar';
import { computersWords } from '../yuyu/parity/YuyuComputersText';
import type { SettingChoice } from '../components/SettingChoices';
import { SettingChoices } from '../components/SettingChoices';
import { showAppToast, toastFailure } from '../components/ToastOverlay';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { yuyuAppText } from '../yuyu/YuyuAppText';
import { agentPasswordConsentText } from '../yuyu/YuyuHostText';
import { yuyuRoutineText } from '../yuyu/YuyuRoutineText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

type GeneralSwitch = 'strictPermissions' | 'agentPasswords' | 'backgroundFetch';
type GeneralSetting = GeneralSwitch | 'autoFixMaxFailures';

// Compare the original text first. Trimming applies only to new input.
function pathDiffers(draft: string, saved: string): boolean {
  return draft !== saved && draft.trim() !== saved;
}

@Component
export struct HostGeneralSettingsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('switchHost') hostId: string = '';
  @Prop section: '' | 'permissions' | 'developerTools' = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State shellPathDraft: string = '';
  @State worktreeDirDraft: string = '';
  @State private shellBase: string = '';
  @State private worktreeBase: string = '';
  @State idleState: IdleReleaseState | null = null;
  @State lightAgents: LightAgentChoice[] = [];
  @State lightRead: 'loading' | 'ready' | 'failed' = 'loading';
  @State pinning: boolean = false;
  @State lightAgentId: string = '';
  @State savingLight: boolean = false;
  @State saving: boolean = false;
  /** Why the computer did not take a field, shown under it until the next Save. */
  @State shellProblem: string = '';
  @State worktreeProblem: string = '';

  @State changing: boolean = false;
  @State fresh: boolean = false;
  @State reading: boolean = false;
  private visit: number = 0;
  private stopWatching: () => void = () => {};
  private stopSettings: () => void = () => {};

  aboutToAppear(): void {
    this.stopWatching = this.store.onHostConnectionChange((id: string): void => {
      if (id === '' || id === this.hostId) void this.load(false);
    });
    this.stopSettings = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
      if (id === this.hostId && event.type === 'settings.changed') this.syncPaths();
    });
    void this.load(true);
  }

  aboutToDisappear(): void {
    this.visit++;
    this.fresh = false;
    this.stopWatching();
    this.stopSettings();
  }

  private switchHost(): void {
    this.shellPathDraft = '';
    this.shellProblem = '';
    this.worktreeProblem = '';
    this.worktreeDirDraft = '';
    this.shellBase = '';
    this.worktreeBase = '';
    this.lightAgents = [];
    this.pinning = false;
    this.lightAgentId = '';
    this.idleState = null;
    void this.load(true);
  }

  private async load(initial: boolean): Promise<void> {
    const visit = ++this.visit;
    const id = this.hostId;
    this.fresh = false;
    this.reading = this.store.hostOnline(id);
    const before = this.settings();
    if (before !== undefined) this.syncPaths(before);
    if (!this.reading) return;
    if (initial || this.store.hostRichAgentsByHost[id] === undefined) void this.store.refreshHostAgents(id);
    const read = await this.store.refreshHostSettings(id);
    if (visit !== this.visit || id !== this.hostId) return;
    this.reading = false;
    const st = this.settings();
    this.fresh = read && st !== undefined && this.store.hostOnline(id);
    if (st !== undefined) this.syncPaths(st);
    if (!this.fresh) return;
    void this.loadLightChoices();
    await this.loadIdleRule();
  }

  private async loadIdleRule(): Promise<void> {
    try {
      const id = this.hostId;
      const visit = this.visit;
      const idle = await this.store.fetchIdleRelease(id);
      if (visit === this.visit && id === this.hostId) this.idleState = idle ?? null;
    } catch {
      // Computers without it show only the choice.
    }
  }

  private async loadLightChoices(): Promise<void> {
    const visit = this.visit;
    const id = this.hostId;
    this.lightRead = 'loading';
    try {
      const list = await this.store.fetchHostLightAgents(id);
      if (visit !== this.visit || id !== this.hostId) return;
      const ready = list.length === 0 || await this.store.refreshAgentOptions(id);
      if (visit !== this.visit || id !== this.hostId) return;
      this.lightAgents = list;
      this.lightRead = ready ? 'ready' : 'failed';
    } catch {
      if (visit === this.visit && id === this.hostId) this.lightRead = 'failed';
    }
  }

  private lightMode(): string {
    return this.pinning ? 'pinned' : this.settings()?.general.lightModel?.mode ?? 'small';
  }

  private selectedLightAgent(): string {
    return this.lightAgentId || this.settings()?.general.lightModel?.agentId || '';
  }

  private lightModels(): ConfigChoice[] {
    const id = this.selectedLightAgent();
    if (!this.lightAgents.some((agent: LightAgentChoice): boolean => agent.agentId === id)) return [];
    const agent = (this.store.agentOptionsByHost[this.hostId] ?? [])
      .find((row: AgentStartOptions): boolean => row.agentId === id);
    const option = agent?.config.find((row: SessionConfig): boolean => row.category === 'model');
    return option?.choices.filter((item: ConfigChoice): boolean => item.value.trim().length > 0) ?? [];
  }

  private async saveLight(value: HostLightModelConfig): Promise<void> {
    if (!this.canChange() || this.savingLight) return;
    const visit = this.visit;
    this.savingLight = true;
    try {
      await this.store.updateHostSettingsPatch(this.hostId, { general: { lightModel: value } });
      if (visit !== this.visit) return;
      this.pinning = false;
      this.lightAgentId = '';
    } catch (err) {
      if (visit === this.visit) {
        showAppToast(rpcFailureWords(err, this.strings.language, yuyuUiCopy(this.strings.language).saveFailed));
      }
    } finally {
      this.savingLight = false;
    }
  }

  private settings(): HostSettings | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId];
  }

  private setting(field: GeneralSetting): boolean | number | undefined {
    const st = this.settings();
    if (field === 'strictPermissions') return st?.general.strictPermissions;
    if (field === 'agentPasswords') return st?.general.agentPasswords;
    if (field === 'backgroundFetch') return st?.git.backgroundFetch;
    return st?.git.autoFixMaxFailures;
  }

  private checking(field?: GeneralSetting): string {
    return this.store.hostSwitchStatus(this.hostId, 'settings', field);
  }

  private offered(field: GeneralSetting): boolean {
    return this.setting(field) !== undefined || this.checking(field) !== '';
  }

  private canChange(): boolean {
    return this.fresh && !this.changing && this.checking() === '' && this.store.hostOnline(this.hostId);
  }

  private async changeSetting(field: GeneralSetting, next: boolean | number): Promise<void> {
    const original = this.setting(field);
    if (!this.canChange() || original === undefined || original === next) return;
    const id = this.hostId;
    const visit = this.visit;
    const active = (): boolean => visit === this.visit && id === this.hostId && this.setting(field) === original;
    const patch: HostSettingsPatch = {};
    if (field === 'autoFixMaxFailures') {
      if (typeof next !== 'number' || ![1, 2, 3, 5, 10, 20].includes(next)) return;
      patch.git = { autoFixMaxFailures: next };
    } else {
      if (typeof next !== 'boolean') return;
      if (field === 'backgroundFetch') patch.git = { backgroundFetch: next };
      else if (field === 'strictPermissions') patch.general = { strictPermissions: next };
      else patch.general = { agentPasswords: next };
    }
    this.changing = true;
    try {
      await this.store.updateHostSettingsPatch(id, patch, active);
      if (visit === this.visit && this.checking() === '' && this.setting(field) !== next) {
        throw new Error(yuyuUiCopy(this.strings.language).saveFailed);
      }
    } finally {
      this.changing = false;
    }
  }

  private enabledAgents(): RichAgentStatus[] {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    const all = this.store.hostRichAgentsByHost[this.hostId] ?? [];
    return all.filter((agent: RichAgentStatus): boolean => this.store.canSetHostDefaultAgent(this.hostId, agent.id));
  }

  private async saveDefault(agentId: string, unset?: 'ask' | 'last'): Promise<void> {
    if (!this.canChange()) return;
    const id = this.hostId;
    const visit = this.visit;
    this.changing = true;
    try {
      await this.store.setHostDefaultAgent(id, agentId, (): boolean => visit === this.visit && id === this.hostId, unset);
    } finally {
      this.changing = false;
    }
  }

  private unsetSelected(choice: 'ask' | 'last'): boolean {
    const general = this.settings()?.general;
    return general?.defaultAgent === '' && (general.defaultAgentUnset ?? 'ask') === choice;
  }

  @Builder
  private UnsetDefault(choice: 'ask' | 'last') {
    Button(choice === 'ask' ? providersThemesStrings(this.strings.language).askEachTimeLabel :
      hostAdminStrings(this.strings.language).generalLastUsedAgent)
      .enabled(this.canChange() && this.settings()?.general.defaultAgent !== undefined &&
        this.settings()?.disabledAgents !== undefined)
      .height(32).padding({ left: 12, right: 12 })
      .fontSize(scaledFont(13, this.store.textSizeIndex))
      .fontColor(this.unsetSelected(choice) ? this.palette.onFill : this.palette.ink2)
      .backgroundColor(this.unsetSelected(choice) ? this.palette.control : this.palette.card)
      .border({ width: 0.5, color: this.palette.line }).borderRadius(16)
      .onClick((): void => {
        const mode = choice === 'ask' && this.settings()?.general.defaultAgentUnset === undefined ? undefined : choice;
        toastFailure(this.saveDefault('', mode), this.strings.language);
      });
  }

  private async setIdleRelease(release: string): Promise<void> {
    await this.store.updateHostSettingsPatch(this.hostId, { idleSessions: { release } });
    await this.loadIdleRule();
  }

  private idleCompactMinPercentChoices(): SettingChoice[] {
    const out: SettingChoice[] = [];
    for (let i = 0; i < IDLE_COMPACT_MIN_PERCENTS.length; i++) {
      const percent = IDLE_COMPACT_MIN_PERCENTS[i];
      out.push({ value: `${percent}`, label: `${percent}%` });
    }
    return out;
  }

  private idleCompactLeadMinuteChoices(): SettingChoice[] {
    const template = hostAdminStrings(this.strings.language).generalIdleCompactLeadOption;
    const out: SettingChoice[] = [];
    for (let i = 0; i < IDLE_COMPACT_LEAD_MINUTES.length; i++) {
      const minutes = IDLE_COMPACT_LEAD_MINUTES[i];
      out.push({ value: `${minutes}`, label: template.replace('{minutes}', `${minutes}`) });
    }
    return out;
  }

  private async setIdleCompact(compact: boolean): Promise<void> {
    await this.store.updateHostSettingsPatch(this.hostId, { idleSessions: { compact } });
  }

  private async setIdleCompactBotMain(compactBotMain: boolean): Promise<void> {
    const idle: HostSettingsIdleSessionsPatch = { compactBotMain };
    const patch: HostSettingsPatch = { idleSessions: idle };
    await this.store.updateHostSettingsPatch(this.hostId, patch);
  }

  private async setIdleCompactMinPercent(raw: string): Promise<void> {
    const parsed = Number(raw);
    if (!IDLE_COMPACT_MIN_PERCENTS.includes(parsed)) return;
    await this.store.updateHostSettingsPatch(this.hostId, { idleSessions: { compactMinPercent: parsed } });
  }

  private async setIdleCompactLeadMinutes(raw: string): Promise<void> {
    const parsed = Number(raw);
    if (!IDLE_COMPACT_LEAD_MINUTES.includes(parsed)) return;
    await this.store.updateHostSettingsPatch(this.hostId, { idleSessions: { compactLeadMinutes: parsed } });
  }

  private async setIdleCompactShortCache(compactShortCache: boolean): Promise<void> {
    await this.store.updateHostSettingsPatch(this.hostId, { idleSessions: { compactShortCache } });
  }

  private idleRuleLine(rule: IdleReleasePolicy): string {
    return hostAdminStrings(this.strings.language).generalIdleRule
      .replace('{out}', `${rule.outOfView}`).replace('{in}', `${rule.inView}`);
  }

  private problemText(error: Error): string {
    const copy = hostAdminStrings(this.strings.language);
    if (error.message === 'offline') return copy.hostOfflineNotice;
    return friendlyErrorWords(error, this.strings.language, copy.generalRefused);
  }

  private shellEdited(): boolean {
    return pathDiffers(this.shellPathDraft, this.shellBase);
  }

  private worktreeEdited(): boolean {
    return pathDiffers(this.worktreeDirDraft, this.worktreeBase);
  }

  private syncPaths(st: HostSettings | undefined = this.settings()): void {
    if (st === undefined) return;
    if (!this.shellEdited() || !pathDiffers(this.shellPathDraft, st.terminal.shellPath)) {
      this.shellBase = st.terminal.shellPath;
      this.shellPathDraft = this.shellBase;
    }
    if (!this.worktreeEdited() || !pathDiffers(this.worktreeDirDraft, st.git.worktreeRoot)) {
      this.worktreeBase = st.git.worktreeRoot;
      this.worktreeDirDraft = this.worktreeBase;
    }
  }

  private currentPath(shell: boolean): string {
    const st = this.settings();
    return shell ? st?.terminal.shellPath ?? '' : st?.git.worktreeRoot ?? '';
  }

  private pathConflict(shell: boolean): boolean {
    const current = this.currentPath(shell);
    return shell ? this.shellEdited() && current !== this.shellBase && pathDiffers(this.shellPathDraft, current) :
      this.worktreeEdited() && current !== this.worktreeBase && pathDiffers(this.worktreeDirDraft, current);
  }

  private resolvePath(shell: boolean, shown: string, keepMine: boolean): void {
    if (this.saving || !this.pathConflict(shell) || shown !== this.currentPath(shell)) return;
    if (shell) {
      this.shellBase = shown;
      if (!keepMine) this.shellPathDraft = shown;
    } else {
      this.worktreeBase = shown;
      if (!keepMine) this.worktreeDirDraft = shown;
    }
  }

  private canSavePaths(): boolean {
    const st = this.settings();
    return st !== undefined && this.fresh && !this.saving && this.store.hostOnline(this.hostId) &&
      !this.pathConflict(true) && !this.pathConflict(false) &&
      ((this.shellEdited() && pathDiffers(this.shellPathDraft, st.terminal.shellPath)) ||
        (this.worktreeEdited() && pathDiffers(this.worktreeDirDraft, st.git.worktreeRoot)));
  }

  /** Each field is saved for itself, so one the computer refuses does not hold back the other. */
  private async saveTextFields(): Promise<void> {
    if (!this.canSavePaths()) return;
    const id = this.hostId;
    const visit = this.visit;
    const active = (): boolean => visit === this.visit && id === this.hostId;
    const zh = this.strings.language === 'zh-CN';
    this.saving = true;
    this.shellProblem = '';
    this.worktreeProblem = '';
    // The answer would be behind the keyboard.
    this.getUIContext().getFocusController().clearFocus();
    const copy = hostAdminStrings(this.strings.language);
    try {
      const read = await this.store.refreshHostSettings(id);
      if (!active()) return;
      if (!read) {
        this.fresh = false;
        showAppToast(yuyuUiCopy(this.strings.language).saveFailed);
        return;
      }
      this.syncPaths();
      if (this.pathConflict(true) || this.pathConflict(false)) return;
      const shell = this.shellPathDraft.trim();
      const folder = this.worktreeDirDraft.trim();
      const changeShell = this.shellEdited();
      const changeFolder = this.worktreeEdited();
      const beforeShell = this.settings();
      if (changeShell) {
        try {
          if (shell) await this.store.setHostShellPath(id, shell);
          else await this.store.updateHostSettingsPatch(id, { terminal: { shellPath: null } });
        } catch (err) {
          if (active() && this.shellPathDraft.trim() === shell) this.shellProblem = this.problemText(err as Error);
        }
      }
      if (!active()) return;
      // The shell write can succeed even if its readback fails. Never write the
      // folder against the old snapshot when no reply or push replaced it.
      if (changeShell && changeFolder && this.settings() === beforeShell) {
        const refreshed = await this.store.refreshHostSettings(id);
        if (!active()) return;
        if (!refreshed) {
          this.fresh = false;
          showAppToast(yuyuUiCopy(this.strings.language).saveFailed);
          return;
        }
      }
      this.syncPaths();
      if (changeFolder && this.worktreeEdited() && !this.pathConflict(false)) {
        try {
          await this.store.updateHostSettingsPatch(id, { git: { worktreeRoot: folder || null } });
        } catch (err) {
          if (active() && this.worktreeDirDraft.trim() === folder) this.worktreeProblem = this.problemText(err as Error);
        }
      }
      if (!active()) return;
      let refreshed = true;
      if ((changeShell && this.settings()?.terminal.shellPath !== shell) ||
        (changeFolder && this.settings()?.git.worktreeRoot !== folder)) {
        refreshed = await this.store.refreshHostSettings(id);
      }
      if (!active()) return;
      const shellSaved = this.settings()?.terminal.shellPath === shell;
      const folderSaved = this.settings()?.git.worktreeRoot === folder;
      if (changeShell && shellSaved && this.shellPathDraft.trim() === shell) this.shellProblem = '';
      if (changeFolder && folderSaved && this.worktreeDirDraft.trim() === folder) this.worktreeProblem = '';
      this.syncPaths();
      if ((!changeShell || shellSaved) && (!changeFolder || folderSaved)) {
        showAppToast(copy.generalSaved, '', undefined, 'check-circle');
      } else if (refreshed && changeShell && changeFolder && shellSaved !== folderSaved) {
        if (shellSaved) showAppToast(zh ? 'Shell 已保存，工作树目录未保存' : 'Shell saved. Worktree folder not saved.');
        else showAppToast(zh ? '工作树目录已保存，Shell 未保存' : 'Worktree folder saved. Shell not saved.');
      } else {
        const refused: string[] = [];
        if (changeShell && !shellSaved) refused.push(copy.generalShellPath);
        if (changeFolder && !folderSaved) refused.push(copy.generalWorktreeDir);
        showAppToast(copy.generalNotSaved.replace('{fields}', refused.join(', ')), '', undefined, 'alert');
      }
    } finally {
      this.saving = false;
    }
  }

  @Builder
  private PathConflict(shell: boolean) {
    if (this.pathConflict(shell)) {
      ForEach([this.currentPath(shell)], (latest: string) => {
        Column({ space: 6 }) {
          Text(gitFilesCopy(this.strings.language).conflictTitle.replace('{file}',
            shell ? 'Shell' : hostAdminStrings(this.strings.language).generalWorktreeDir))
            .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink);
          Text(latest || providersThemesStrings(this.strings.language).defaultLabel)
            .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
          Row({ space: 8 }) {
            Button(gitFilesCopy(this.strings.language).reloadFromHost)
              .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
              .onClick((): void => this.resolvePath(shell, latest, false));
            Button(gitFilesCopy(this.strings.language).keepMine)
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
              .onClick((): void => this.resolvePath(shell, latest, true));
          }.enabled(!this.saving);
        }.alignItems(HorizontalAlign.Start).width('100%');
      }, (latest: string): string => latest);
    }
  }

  @Builder
  private CheckResult(field: GeneralSetting) {
    Text(this.checking(field))
      .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
      .constraintSize({ maxWidth: '45%' })
      .onClick((): void => { if (this.store.hostOnline(this.hostId)) void this.load(false); });
  }

  @Builder
  private SwitchRow(field: GeneralSwitch) {
    Row({ space: 10 }) {
      Column({ space: 2 }) {
        Text(this.switchTitle(field))
          .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
        Text(this.switchNote(field))
          .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
        if (field === 'agentPasswords') {
          Text(agentPasswordConsentText(this.strings.language))
            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      if (this.checking(field) !== '') {
        this.CheckResult(field);
      } else {
        HostSwitch({
          label: this.switchTitle(field),
          usable: this.canChange(),
          on: this.setting(field) === true,
          current: (): boolean => this.setting(field) === true,
          change: (on: boolean): Promise<void> => this.changeSetting(field, on),
          palette: this.palette, language: this.strings.language,
        });
      }
    }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 });
  }

  private switchTitle(field: GeneralSwitch): string {
    const zh = this.strings.language === 'zh-CN';
    if (field === 'strictPermissions') return zh ? '严格权限' : 'Strict permissions';
    if (field === 'agentPasswords') return zh ? '允许智能体输入密码' : 'Let agents type passwords';
    return zh ? 'Git 后台获取' : 'Fetch Git updates in the background';
  }

  private switchNote(field: GeneralSwitch): string {
    const zh = this.strings.language === 'zh-CN';
    if (field === 'strictPermissions') return zh ?
      '智能体或 Bot 改设置、操作 Bot、打开新网站或用终端前都先询问；关闭时仅拦截高风险操作。' :
      'Ask before agents or Bots edit settings, manage Bots, open new sites, or use terminals. Off asks only for high-risk actions.';
    if (field === 'agentPasswords') return zh ?
      '允许智能体输入你提供或项目里的密码和验证码；输入内容会经过对应的模型服务商。' :
      'Let agents type provided passwords and codes; typed input passes through their model provider.';
    return zh ? '定期从远程仓库获取更新。' : 'Check remote repositories periodically for changes.';
  }

  @Builder
  private LightButton(label: () => string, selected: () => boolean, choose: () => void) {
    Button(label())
      .height(32).padding({ left: 12, right: 12 }).borderRadius(16)
      .fontSize(scaledFont(13, this.store.textSizeIndex))
      .fontColor(selected() ? this.palette.onFill : this.palette.ink2)
      .backgroundColor(selected() ? this.palette.control : this.palette.card)
      .enabled(this.canChange() && !this.savingLight).onClick(choose);
  }

  @Builder
  private LightPicker() {
    Column({ space: 8 }) {
      Text(yuyuAppText(this.strings.language).generalLightModel)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
        .fontColor(this.palette.ink3).padding({ left: 4 });
      Scroll() {
        Row({ space: 8 }) {
          this.LightButton((): string => this.strings.language === 'zh-CN' ? '选一个小模型' : 'Pick a small model',
            (): boolean => this.lightMode() === 'small', (): void => { void this.saveLight({ mode: 'small' }); });
          this.LightButton((): string => this.strings.language === 'zh-CN' ? '和会话一样' : 'Same as the session',
            (): boolean => this.lightMode() === 'session', (): void => { void this.saveLight({ mode: 'session' }); });
          this.LightButton((): string => this.strings.language === 'zh-CN' ? '指定一个模型' : 'A specific model',
            (): boolean => this.lightMode() === 'pinned', (): void => { this.pinning = true; });
        }
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
      if (this.lightMode() === 'pinned' && this.fresh) {
        if (this.lightRead === 'loading') {
          Text(hostAdminStrings(this.strings.language).loading).fontColor(this.palette.ink3);
        } else if (this.lightRead === 'failed') {
          Row({ space: 8 }) {
            Text(this.strings.language === 'zh-CN' ? '未能读取模型' : 'Could not load models')
              .fontColor(this.palette.ink2);
            Button(hostAdminStrings(this.strings.language).retry)
              .onClick((): void => { if (this.lightRead === 'failed') void this.loadLightChoices(); });
          }
        } else if (this.lightAgents.length === 0) {
          Text(this.strings.language === 'zh-CN' ? '没有可用的智能体' : 'No agents available')
            .fontColor(this.palette.ink3);
        } else {
          Scroll() {
            Row({ space: 8 }) {
              ForEach(this.lightAgents, (agent: LightAgentChoice) => {
                this.LightButton((): string => agent.name, (): boolean => agent.agentId === this.selectedLightAgent(),
                  (): void => { this.lightAgentId = agent.agentId; });
              }, (agent: LightAgentChoice): string => agent.agentId + ':' + agent.name);
            }
          }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
          if (this.selectedLightAgent() && this.lightModels().length === 0) {
            Text(this.strings.language === 'zh-CN' ? '没有可用的模型' : 'No models available')
              .fontColor(this.palette.ink3);
          } else {
            Scroll() {
              Row({ space: 8 }) {
                ForEach(this.lightModels(), (model: ConfigChoice) => {
                  this.LightButton((): string => model.name || model.value, (): boolean =>
                    this.settings()?.general.lightModel?.agentId === this.selectedLightAgent() &&
                    this.settings()?.general.lightModel?.model === model.value, (): void => {
                      void this.saveLight({ mode: 'pinned', agentId: this.selectedLightAgent(), model: model.value });
                    });
                }, (model: ConfigChoice): string => this.selectedLightAgent() + ':' + model.value + ':' + model.name);
              }
            }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
          }
        }
      }
    }.alignItems(HorizontalAlign.Start).width('100%');
  }

  private readStatus(): string {
    const zh = this.strings.language === 'zh-CN';
    const cached = this.settings() !== undefined;
    if (!this.store.hostOnline(this.hostId)) {
      if (cached) return zh ? '电脑离线，显示上次读取的设置' : 'Offline. Showing cached settings.';
      return hostAdminStrings(this.strings.language).offline;
    }
    if (this.reading) {
      if (cached) return zh ? '正在刷新，显示上次读取的设置' : 'Refreshing. Showing cached settings.';
      return hostAdminStrings(this.strings.language).loading;
    }
    if (cached) return zh ? '刷新失败，显示上次读取的设置' : 'Refresh failed. Showing cached settings.';
    return zh ? '未能读取设置' : 'Could not load settings';
  }

  build() {
    Column() {
      PageTitleBar({
        title: this.section === 'permissions' ? computersWords(this.strings.language).permissions :
          this.section === 'developerTools' ? computersWords(this.strings.language).developer :
            hostAdminStrings(this.strings.language).generalTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (!this.fresh) {
            Row({ space: 12 }) {
              Text(this.readStatus()).fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink2).layoutWeight(1);
              if (this.store.hostOnline(this.hostId) && !this.reading) {
                Button(hostAdminStrings(this.strings.language).retry)
                  .onClick((): void => { if (!this.reading) void this.load(false); });
              }
            }.width('100%').padding(14).borderRadius(14).backgroundColor(this.palette.card);
          }
          if (this.settings() !== undefined) {
            if (this.section !== 'developerTools' && (this.offered('strictPermissions') || this.offered('agentPasswords'))) {
              Column() {
                if (this.offered('strictPermissions')) {
                  this.SwitchRow('strictPermissions');
                }
                if (this.offered('agentPasswords')) {
                  this.SwitchRow('agentPasswords');
                }
              }.borderRadius(14).backgroundColor(this.palette.card).width('100%');
            } else if (this.section === 'permissions') {
              Text(this.strings.language === 'zh-CN' ? '这台电脑没有提供权限设置。' :
                'This computer does not offer permission settings.')
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink3);
            }

            if (!this.section) {
              // Core toggles
              Column() {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(hostAdminStrings(this.strings.language).generalPromptSuggestions)
                      .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                    Text(hostAdminStrings(this.strings.language).generalPromptSuggestionsHint)
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  HostSwitch({
                    on: this.settings()!.general.promptSuggestions !== false,
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.settings()!.general.promptSuggestions !== false,
                    change: async (isOn: boolean): Promise<void> => {
                      await this.store.updateHostSettingsPatch(this.hostId, { general: { promptSuggestions: isOn } });
                    },
                  });
                }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');

                Divider().color(this.palette.lineSubtle).margin({ left: 14 });

                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(providersThemesStrings(this.strings.language).sessionTitlesLabel)
                      .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                    Text(providersThemesStrings(this.strings.language).sessionTitlesSub)
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  HostSwitch({
                    on: this.settings()!.general.sessionTitles !== false,
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.settings()!.general.sessionTitles !== false,
                    change: async (isOn: boolean): Promise<void> => {
                      await this.store.updateHostSettingsPatch(this.hostId, { general: { sessionTitles: isOn } });
                    },
                  });
                }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');

                if (this.settings()!.workflow !== undefined) {
                  Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                  Row() {
                    Text(hostAdminStrings(this.strings.language).generalWorkflowsEnabled)
                      .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
                    HostSwitch({
                      on: this.settings()!.workflow!.enabled,
                      palette: this.palette,
                      language: this.strings.language,
                      current: (): boolean => this.settings()!.workflow!.enabled,
                      change: async (isOn: boolean): Promise<void> => {
                        await this.store.updateHostSettingsPatch(this.hostId, { workflow: { enabled: isOn } });
                      },
                    });
                  }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');
                }

                if (this.settings()!.cloud !== undefined) {
                  Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                  Row() {
                    Column({ space: 2 }) {
                      Text(hostAdminStrings(this.strings.language).generalCloudEnabled)
                        .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                      Text(hostAdminStrings(this.strings.language).generalOnComputerOnly)
                        .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                    }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                    Text(this.settings()?.cloud?.enabled === true
                      ? hostAdminStrings(this.strings.language).generalOn : hostAdminStrings(this.strings.language).generalOff)
                      .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');
                }
              }
              .borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');

              // Default agent picker (Ask each time / enabled agents)
              Column({ space: 8 }) {
                Text(providersThemesStrings(this.strings.language).defaultAgentLabel)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor(this.palette.ink3).padding({ left: 4 });
                Scroll() {
                  Row({ space: 8 }) {
                    this.UnsetDefault('ask');
                    if (this.settings()?.general.defaultAgentUnset !== undefined) {
                      this.UnsetDefault('last');
                    }
                    ForEach(this.enabledAgents(), (agent: RichAgentStatus) => {
                      Button(agent.name + ' · ' + agent.id)
                        .enabled(this.canChange())
                        .accessibilityText(agent.name + ' ' + (agent.account?.email ?? '') + ' ' + agent.id)
                        .height(32).padding({ left: 12, right: 12 })
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontColor(this.store.configuredStartAgentId(this.hostId) === agent.id ? this.palette.onFill : this.palette.ink2)
                        .backgroundColor(this.store.configuredStartAgentId(this.hostId) === agent.id ? this.palette.control : this.palette.card)
                        .border({ width: 0.5, color: this.palette.line }).borderRadius(16)
                        .onClick((): void => {
                          toastFailure(this.saveDefault(agent.id), this.strings.language);
                        });
                    }, (agent: RichAgentStatus): string => `def-agent-${agent.id}-${this.store.hostAdminRevision}`);
                  }
                }
                .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
                Text(providersThemesStrings(this.strings.language).defaultAgentFooter)
                  .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3).padding({ left: 4 });
              }.alignItems(HorizontalAlign.Start).width('100%');

              if (this.settings()?.general.lightModel !== undefined || this.lightAgents.length > 0) {
                this.LightPicker();
              }

              if ((this.settings()?.idleSessions?.release ?? '').length > 0) {
                Column({ space: 8 }) {
                  Text(hostAdminStrings(this.strings.language).generalIdleRelease)
                    .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                  if (this.idleState?.rule !== undefined) {
                    Text(this.idleRuleLine(this.idleState.rule))
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }
                  SettingChoices({
                    choices: [
                      { value: 'auto', label: hostAdminStrings(this.strings.language).generalIdleAuto },
                      { value: 'custom', label: hostAdminStrings(this.strings.language).generalIdleCustom },
                      { value: 'never', label: hostAdminStrings(this.strings.language).generalIdleNever },
                    ],
                    value: this.settings()?.idleSessions?.release ?? '',
                    palette: this.palette, textStep: this.store.textSizeIndex,
                    onPick: (release: string): Promise<void> => this.setIdleRelease(release),
                  });
                }
                .alignItems(HorizontalAlign.Start)
                .padding(14).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }

              if (this.settings()?.idleSessions?.compact !== undefined) {
                Column({ space: 10 }) {
                  Row({ space: 10 }) {
                    Column({ space: 4 }) {
                      Text(hostAdminStrings(this.strings.language).generalIdleCompact)
                        .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                      Text(hostAdminStrings(this.strings.language).generalIdleCompactDesc)
                        .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                    }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                    HostSwitch({
                      label: hostAdminStrings(this.strings.language).generalIdleCompact,
                      usable: this.canChange(),
                      on: this.settings()?.idleSessions?.compact === true,
                      current: (): boolean => this.settings()?.idleSessions?.compact === true,
                      change: (on: boolean): Promise<void> => this.setIdleCompact(on),
                      palette: this.palette, language: this.strings.language,
                    });
                  }.width('100%');

                  Text(hostAdminStrings(this.strings.language).generalIdleCompactSupport)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);

                  if (this.settings()?.idleSessions?.compact === true) {
                    if (this.settings()?.idleSessions?.compactMinPercent !== undefined) {
                      Divider().color(this.palette.lineSubtle);
                      Column({ space: 6 }) {
                        Text(hostAdminStrings(this.strings.language).generalIdleCompactMinPercent)
                          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
                        Text(hostAdminStrings(this.strings.language).generalIdleCompactMinPercentDesc)
                          .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                        SettingChoices({
                          choices: this.idleCompactMinPercentChoices(),
                          value: `${this.settings()?.idleSessions?.compactMinPercent ?? DEFAULT_IDLE_COMPACT_MIN_PERCENT}`,
                          palette: this.palette, textStep: this.store.textSizeIndex,
                          onPick: (raw: string): Promise<void> => this.setIdleCompactMinPercent(raw),
                        });
                      }.alignItems(HorizontalAlign.Start).width('100%');
                    }

                    if (this.settings()?.idleSessions?.compactLeadMinutes !== undefined) {
                      Divider().color(this.palette.lineSubtle);
                      Column({ space: 6 }) {
                        Text(hostAdminStrings(this.strings.language).generalIdleCompactLeadMinutes)
                          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
                        Text(hostAdminStrings(this.strings.language).generalIdleCompactLeadMinutesDesc)
                          .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                        SettingChoices({
                          choices: this.idleCompactLeadMinuteChoices(),
                          value: `${this.settings()?.idleSessions?.compactLeadMinutes ?? DEFAULT_IDLE_COMPACT_LEAD_MINUTES}`,
                          palette: this.palette, textStep: this.store.textSizeIndex,
                          onPick: (raw: string): Promise<void> => this.setIdleCompactLeadMinutes(raw),
                        });
                      }.alignItems(HorizontalAlign.Start).width('100%');
                    }

                    if (this.settings()?.idleSessions?.compactShortCache !== undefined) {
                      Divider().color(this.palette.lineSubtle);
                      Row({ space: 10 }) {
                        Column({ space: 2 }) {
                          Text(hostAdminStrings(this.strings.language).generalIdleCompactShortCache)
                            .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
                          Text(hostAdminStrings(this.strings.language).generalIdleCompactShortCacheDesc)
                            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                        HostSwitch({
                          label: hostAdminStrings(this.strings.language).generalIdleCompactShortCache,
                          usable: this.canChange(),
                          on: this.settings()?.idleSessions?.compactShortCache === true,
                          current: (): boolean => this.settings()?.idleSessions?.compactShortCache === true,
                          change: (on: boolean): Promise<void> => this.setIdleCompactShortCache(on),
                          palette: this.palette, language: this.strings.language,
                        });
                      }.width('100%');
                    }
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .padding(14).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }

              if (typeof this.settings()?.idleSessions?.compactBotMain === 'boolean') {
                Column({ space: 10 }) {
                  Row({ space: 10 }) {
                    Column({ space: 4 }) {
                      Text(botWorkSpendCopy(this.strings.language).idleCompactBotMainTitle)
                        .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                      Text(botWorkSpendCopy(this.strings.language).idleCompactBotMainDesc)
                        .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                    }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                    HostSwitch({
                      label: botWorkSpendCopy(this.strings.language).idleCompactBotMainTitle,
                      usable: this.canChange(),
                      on: this.settings()?.idleSessions?.compactBotMain === true,
                      current: (): boolean => this.settings()?.idleSessions?.compactBotMain === true,
                      change: (on: boolean): Promise<void> => this.setIdleCompactBotMain(on),
                      palette: this.palette, language: this.strings.language,
                    });
                  }.width('100%');
                }
                .alignItems(HorizontalAlign.Start)
                .padding(14).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }

              // The plan use that pauses the computer's routines, which is changed there
              if (this.settings()!.general.routinePausePercent !== undefined) {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(yuyuRoutineText(this.strings.language).pauseAt)
                      .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                    Text(yuyuRoutineText(this.strings.language).pauseAtDetail)
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  Text(`${Math.round(this.settings()!.general.routinePausePercent!)}%`)
                    .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                }
                .padding(14).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }
            }
            if (this.section !== 'permissions') {
              if (this.offered('backgroundFetch') || this.offered('autoFixMaxFailures')) {
                Column() {
                  if (this.offered('backgroundFetch')) {
                    this.SwitchRow('backgroundFetch');
                  }
                  if (this.offered('autoFixMaxFailures')) {
                    Row({ space: 10 }) {
                      Text(this.strings.language === 'zh-CN' ? '自动修复连续失败上限' : 'Consecutive AutoFix failure limit')
                        .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
                      if (this.checking('autoFixMaxFailures') !== '') {
                        this.CheckResult('autoFixMaxFailures');
                      } else {
                        Button(String(this.setting('autoFixMaxFailures')))
                          .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                          .enabled(this.canChange())
                          .bindMenu([1, 2, 3, 5, 10, 20].map((n: number): MenuElement => {
                            return {
                              value: String(n),
                              action: (): void => toastFailure(this.changeSetting('autoFixMaxFailures', n), this.strings.language),
                            };
                          }));
                      }
                    }.padding(14).width('100%');
                  }
                }.borderRadius(14).backgroundColor(this.palette.card).width('100%');
              }

              // Shell and Git paths
              Column({ space: 12 }) {
                Column({ space: 4 }) {
                  Text(this.strings.language === 'zh-CN' ? 'Shell 程序路径' : 'Shell executable')
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  TextInput({ text: this.shellPathDraft, placeholder: hostAdminStrings(this.strings.language).generalShellOwn })
                    .height(40).borderRadius(10).backgroundColor(this.palette.subtle)
                    .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink).placeholderColor(this.palette.ink2).enabled(!this.saving)
                    .onChange((v: string): void => {
                      if (this.saving || v === this.shellPathDraft) return;
                      this.shellPathDraft = v;
                      if (this.shellBase !== this.currentPath(true)) this.syncPaths();
                    });
                  Text(this.shellProblem.length > 0 ? this.shellProblem : hostAdminStrings(this.strings.language).generalShellHint)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.shellProblem.length > 0 ? this.palette.danger : this.palette.ink3);
                  this.PathConflict(true);
                }.alignItems(HorizontalAlign.Start).width('100%');

                Column({ space: 4 }) {
                  Text(hostAdminStrings(this.strings.language).generalWorktreeDir)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  TextInput({ text: this.worktreeDirDraft, placeholder: hostAdminStrings(this.strings.language).generalWorktreeBeside })
                    .height(40).borderRadius(10).backgroundColor(this.palette.subtle)
                    .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink).placeholderColor(this.palette.ink2).enabled(!this.saving)
                    .onChange((v: string): void => {
                      if (this.saving || v === this.worktreeDirDraft) return;
                      this.worktreeDirDraft = v;
                      if (this.worktreeBase !== this.currentPath(false)) this.syncPaths();
                    });
                  Text(this.worktreeProblem.length > 0 ? this.worktreeProblem : hostAdminStrings(this.strings.language).generalWorktreeHint)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.worktreeProblem.length > 0 ? this.palette.danger : this.palette.ink3);
                  this.PathConflict(false);
                }.alignItems(HorizontalAlign.Start).width('100%');

                Button(this.saving ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).save)
                  .width('100%').height(42).borderRadius(12)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                  .enabled(this.canSavePaths())
                  .onClick((): void => { void this.saveTextFields(); });
              }
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
