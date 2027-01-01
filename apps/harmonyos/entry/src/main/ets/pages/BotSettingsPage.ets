// Single-Page 8-Section Bot Settings — 1:1 port of Kettu for iOS BotSettingsView.swift (PR #222):
// - Identity card (52vp avatar + edit badge, Name @handle · on <Host>, summary -> Edit identity sheet).
// - Pinned horizontal 8-chip quick-jump bar (Role · Model · Access · Who can call it · Notifications ·
//   Limits · Computer · Pause or delete) synced with a single scrollable List.
// - Preserves ALL PR #120 capabilities: persistent Default chat level, pending grantAsks, place/SSH grants
//   preserving MCP tool grants, Bot-scoped MCP tool grants with Revoke, flexible webhook auth modes,
//   channel entries, routines, Private mode & handoff collaboration rules/exceptions, notifications,
//   guardrails & limits, Move home computer, Export .zip, Reset default chat, and BotDeleteSheet.

import { accountSession } from '../state/AccountState';
import { showAppAlert } from '../state/AppAlert';
import { HostCallError } from '../state/HostSessions';
import { securityLock } from '../state/SecurityLockStore';
import {
  chatLevelFollowAgentText,
  fullAccessVerifyPrompt,
  reconfirmFullChatLevelMessage,
  sshExecutionAction,
  sshExecutionMessage,
  sshExecutionTarget,
  botHandleCannotBeClearedText,
  sshServerChangedText,
} from '../yuyu/YuyuNewBotText';
import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import {
  allBotChats,
  BOT_GRANT_LEVELS,
  BOT_MOVE_KEEPS_CHATS_FEATURE,
  BOT_ROUTING_MAX_SPECIALTIES,
  BOT_ROUTING_SPECIALTY_CHARS,
  BOT_SSH_GRANT_LEVELS,
  botChannelConnectionFor,
  botChannelEffectiveMode,
  botChannelTakesPrivateChats,
  botChannelTitle,
  botGrantDisplayLabel,
  botGrantId,
  botChatDefault,
  botGrantIsFullAccess,
  botGrantKey,
  botGrantWithLevel,
  botGrantWithSshLevel,
  botMemoryScope,
  botSpaceTotalFileCount,
  botWorkSpendCopy,
  buildRoutingProfileForAutoRouteToggle,
  buildRoutingProfileForSpecialtiesSave,
  displayYuyuMcpToolName,
  displayYuyuServerName,
  effectiveAcceptAutoRoute,
  defaultBotAvatar,
  effectiveBotGrants,
  hostOffersBotSpend,
  isBotDefaultChat,
  isBotMcpToolGrant,
  isDefaultChoice,
  mcpToolGrantsOf,
  MEMORY_DRAFT_BODY_CHARS,
  MEMORY_DRAFT_DESCRIPTION_CHARS,
  MEMORY_DRAFT_TITLE_CHARS,
  mergeBotGrants,
  modelNameOnly,
  normalizeBotSettingsTab,
  parseMarkdown,
  preservingMcpToolGrants,
  removeBotMcpToolGrant,
  sanitizeBotHandleInput,
  standardBotCollab,
  standardBotNotify,
} from '@yuyu/kit';
import type {
  BotAvatar,
  BotChanges,
  BotChannelView,
  BotChat,
  BotChatDefault,
  BotCollab,
  BotGrant,
  BotGrantAsk,
  BotGrantLevel,
  BotGrantMcpTool,
  BotHandoffView,
  BotLimits,
  BotMemoryProposal,
  BotNotify,
  BotRoutingMode,
  BotRoutingProfile,
  BotSshGrantLevel,
  BotView,
  BotWebhook,
  BotWebhookAuthMode,
  BotWebhookSecretResult,
  BotWorkModel,
  ConfigChoice,
  HostSummary,
  MemoryDraft,
  ModelWords,
  NamedModelChoice,
  Routine,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botHandoffState } from '../state/BotHelpers';
import { botActionFailedLead, botPauseActionKey } from '../state/BotActionFeedback';
import { formatBotCount } from '../state/BotCountText';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { AgentStartOptions, LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import { routineCopy } from '../theme/RoutineStrings';
import {
  botChatDisplayTitle,
  botV2Strings,
  byteSizeText,
  grantLevelShort,
  grantLevelTitle,
  relativeTimeText,
  sshLevelTitle,
  webhookAuthModeBadge,
} from '../theme/BotV2Strings';
import type { BotPanelTab, BotSettingsTab } from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotAddResourceSheet } from '../components/BotAddResourceSheet';
import { BotAvatarPickerSheet } from '../components/BotAvatarPickerSheet';
import { BotAvatarView } from '../components/BotAvatarView';
import { BotPluginIconTile, botHasDeliveryRules } from '../components/BotBadges';
import { BotDeleteSheet } from '../components/BotDeleteSheet';
import { BotGrantLevelPicker } from '../components/BotGrantLevelPicker';
import {
  BotGrantLevelPill,
  BotSshLevelPill,
  saveBotExportZip,
} from '../components/BotV2Parts';
import { ChoiceMenu, ChoiceMenuRows } from '../components/ChoiceMenu';
import type { ChoiceMenuItem } from '../components/ChoiceMenu';
import { botRemovalSummary, botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import { YuyuIcon } from '../components/YuyuIcon';
import { HostSwitch } from '../components/HostSwitch';
import { HostMarkdownText } from '../components/ArtifactLinkHosts';
import { TurnDots } from '../components/TurnDots';
import { movedBotChatsText } from '../yuyu/YuyuBotMoveText';
import { botActionErrorWords } from '../yuyu/YuyuBotRefusalText';
import { personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { BotNewWebhookSheet, BotWebhookSecretSheet } from './BotWebhookDetailPage';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow, BackStep } from '../components/BackStep';
import { Scrim } from '../components/Scrim';
import { ModelMenuItem, ModelNameLine } from '../components/ComposerParts';

type BotLimitField = 'concurrent' | 'daily' | 'time' | 'rounds';
type BotSettingsSectionKey =
  | 'role'
  | 'model'
  | 'access'
  | 'whoCanCall'
  | 'notifications'
  | 'limits'
  | 'computer'
  | 'pauseOrDelete';

const SETTINGS_SECTION_KEYS: BotSettingsSectionKey[] = [
  'role',
  'model',
  'access',
  'whoCanCall',
  'notifications',
  'limits',
  'computer',
  'pauseOrDelete',
];

const CONCURRENT_LIMIT_CHOICES: number[] = [1, 2, 3, 4, 5, 6, 8, 10];
const DAILY_LIMIT_CHOICES: number[] = [10, 20, 50, 100, 200, 500];
const TIME_LIMIT_CHOICES: number[] = [15, 30, 60, 120, 240];
const UNATTENDED_ROUND_CHOICES: number[] = [5, 10, 20, 50];
const ROUTING_MODES: BotRoutingMode[] = ['auto', 'confirm'];

function agentOptionsOnHost(store: AppStore, hostId: string, agentId: string): AgentStartOptions | undefined {
  return (store.agentOptionsByHost[hostId] ?? [])
    .find((o: AgentStartOptions): boolean => o.agentId === agentId);
}

function placeAndSshGrantsOf(bot: BotView): BotGrant[] {
  return effectiveBotGrants(bot).filter((g: BotGrant): boolean => !isBotMcpToolGrant(g));
}

@Component
export struct BotSettingsPage {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop @Watch('cancelPendingConfirmation') hostId: string;
  @Prop @Watch('cancelPendingConfirmation') botId: string;
  @Prop initialTab: BotSettingsTab = 'brain';
  initialRow: string = '';
  private openedAtRow: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  onBack: () => void = () => {};
  onDeleted: () => void = () => {};
  onOpenChannel: (hostId: string, botId: string, channelKey: string) => void = () => {};
  onOpenWebhook: (hostId: string, botId: string, webhookId: string) => void = () => {};
  onOpenPanel: (hostId: string, botId: string, tab: BotPanelTab) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onOpenMarketplace?: (hostId: string) => void;

  @State activeSection: BotSettingsSectionKey = 'role';
  // Identity & ROLE.md editor states
  @State identitySheetOpen: boolean = false;
  @State nameDraft: string = '';
  @State handleDraft: string = '';
  @State descDraft: string = '';
  @State savingIdentity: boolean = false;
  private identityBaseName?: string;
  private identityBaseHandle?: string;
  private identityBaseDesc?: string;
  private identitySaveGen: number = 0;

  @State roleEditorOpen: boolean = false;
  @State roleEditMode: boolean = false;
  @State roleDraft: string = '';
  @State roleDirty: boolean = false;
  @State savingRole: boolean = false;
  @State specialtiesDraft: string = '';
  @State savingPersonal: boolean = false;
  @State savingGrants: boolean = false;
  @State savingRouting: boolean = false;

  @State exporting: boolean = false;
  @State movingHome: boolean = false;

  // Auxiliary stats
  @State memoryCount: number = 0;
  @State spaceFileCount: number = 0;
  @State spaceTotalBytes: number = 0;

  // Quick-add Bot memory sheet state
  @State addMemoryOpen: boolean = false;
  @State memDraftTitle: string = '';
  @State memDraftDesc: string = '';
  @State memDraftBody: string = '';
  @State savingMemory: boolean = false;
  @State memError: string = '';

  // Modals / Sheets
  @State avatarPickerOpen: boolean = false;
  @State addResourceOpen: boolean = false;
  @State deleteSheetOpen: boolean = false;
  @State newWebhookOpen: boolean = false;
  @State createdWebhookSecret: BotWebhookSecretResult | null = null;
  @State createdWebhookAuthMode: BotWebhookAuthMode = 'signature';

  private listScroller: ListScroller = new ListScroller();
  private pillScroller: Scroller = new Scroller();
  private initScrollTimer: number = -1;

  aboutToAppear(): void {
    const normalized = normalizeBotSettingsTab(this.initialTab);
    if (!this.openedAtRow) this.activeSection = this.sectionForInitialTab(normalized);
    this.syncDraftsFromBot();
    void this.store.refreshAgentOptions(this.hostId);
    void this.store.refreshBotTargets(this.hostId);
    void this.store.refreshSshServers(this.hostId);
    void this.store.refreshRoutines(this.hostId);
    void this.loadAuxiliaryStats();
    if (this.openedAtRow) return;
    const row = this.initialRow;
    this.initialRow = '';
    if (row) {
      this.openedAtRow = true;
      this.locateRow(row);
    } else if (this.activeSection !== 'role') {
      const target = this.activeSection;
      this.initScrollTimer = setTimeout((): void => {
        this.jumpToSection(target, false);
      }, 120);
    }
  }

  // A native alert can disappear with its page without delivering a button event.
  private cancelSshConfirmation?: () => void;

  private clearIdentityBase(): void {
    this.identityBaseName = undefined;
    this.identityBaseHandle = undefined;
    this.identityBaseDesc = undefined;
  }

  private cancelPendingConfirmation(): void {
    this.cancelSshConfirmation?.();
    this.cancelSshConfirmation = undefined;
    this.identitySaveGen++;
    this.identitySheetOpen = false;
    this.savingIdentity = false;
    this.clearIdentityBase();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.cancelPendingConfirmation();
    if (this.initScrollTimer >= 0) {
      clearTimeout(this.initScrollTimer);
      this.initScrollTimer = -1;
    }
  }

  private rowAnchor(row: string): string {
    return `bot-settings:${encodeURIComponent(this.hostId)}:${encodeURIComponent(this.botId)}:${row}`;
  }

  private rowSection(row: string): BotSettingsSectionKey | undefined {
    switch (row) {
      case 'identity': return 'role';
      case 'agent': return 'model';
      case 'projects':
      case 'servers':
      case 'workspace': return 'access';
      case 'channels':
      case 'webhooks':
      case 'routines':
      case 'others':
      case 'guardrails': return 'whoCanCall';
      case 'notifications': return 'notifications';
      case 'limits': return 'limits';
      case 'home': return 'computer';
      case 'lifecycle': return 'pauseOrDelete';
      default: return undefined;
    }
  }

  private locateRow(row: string): void {
    const section = this.rowSection(row);
    if (!section || securityLock.snapshot().locked) return;
    const host = this.hostId;
    const bot = this.botId;
    const owner = this.store.workflowOwner();
    const account = accountSession.sessionGeneration;
    const connection = this.store.hostConnectionGeneration(host);
    const locks = securityLock.lockCount;
    const current = (): boolean => !this.closed && this.hostId === host && this.botId === bot &&
      this.store.workflowOwner() === owner && account === accountSession.sessionGeneration &&
      this.store.hostConnectionGeneration(host) === connection && locks === securityLock.lockCount &&
      !securityLock.snapshot().locked;
    this.initScrollTimer = setTimeout((): void => {
      if (!current() || !this.bot()) return;
      if (row === 'routines' && !this.currentBotRoutines().length) {
        this.store.showToast(botV2Strings(this.lang()).taskNotFound);
        return;
      }
      if (row === 'identity') this.listScroller.scrollToIndex(0, false, ScrollAlign.START);
      else this.jumpToSection(section, false);
      if (section !== 'access' && section !== 'whoCanCall') return;
      // The List lays out a whole section at a time. Measure the actual row after that layout.
      this.initScrollTimer = setTimeout((): void => {
        if (!current() || !this.bot()) return;
        const context = this.getUIContext();
        const components = context.getComponentUtils();
        const view = components.getRectangleById(this.rowAnchor('list'));
        let key = row;
        if (row === 'servers' || row === 'projects') {
          const grants = this.currentPlaceAndSshGrants();
          const index = grants.findIndex((grant: BotGrant): boolean => (grant.kind === 'ssh') === (row === 'servers'));
          if (index < 0 && grants.length > 0) {
            const words = botV2Strings(this.lang());
            this.store.showToast(row === 'servers' ? words.noSshGrantsYet :
              words.noHostGrantsYet.replace('{name}', this.currentBotName()));
            return;
          }
          key = index < 0 ? 'resources' : `grant:${index}:${row}`;
        }
        const item = components.getRectangleById(this.rowAnchor(key));
        if (view.size.height > 0 && item.size.height > 0) {
          this.listScroller.scrollBy(0, context.px2vp(item.windowOffset.y - view.windowOffset.y));
        }
      }, 60);
    }, 120);
  }

  private sectionForInitialTab(tab: BotSettingsTab): BotSettingsSectionKey {
    switch (tab) {
      case 'access': return 'access';
      case 'triggers': return 'whoCanCall';
      case 'system': return 'computer';
      default: return 'role';
    }
  }

  private jumpToSection(key: BotSettingsSectionKey, smooth: boolean = true): void {
    this.activeSection = key;
    const idx = SETTINGS_SECTION_KEYS.indexOf(key);
    if (idx >= 0) {
      // List item 0 is Identity Card; sections start at ListItem index 1.
      this.listScroller.scrollToIndex(idx + 1, smooth, ScrollAlign.START);
    }
  }

  private async loadAuxiliaryStats(): Promise<void> {
    if (!this.online()) return;
    try {
      const mem = await this.store.listMemory(this.hostId, botMemoryScope(this.botId));
      this.memoryCount = mem.length;
    } catch { /* ignore */ }
    try {
      await this.store.botMemoryProposals(this.hostId, this.botId);
    } catch { /* ignore */ }
    try {
      const space = await this.store.botSpaceList(this.hostId, this.botId);
      this.spaceFileCount = botSpaceTotalFileCount(space);
      this.spaceTotalBytes = space.totalBytes;
    } catch { /* ignore */ }
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private online(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private bot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  // Menu builders get a snapshot when opened. Check the target again on selection.
  private menuBot(shown: BotView): BotView | undefined {
    const live = this.bot();
    if (this.closed || !this.online() || live === undefined || live.id !== shown.id || live.hostId !== shown.hostId) {
      return undefined;
    }
    return live;
  }

  private menuGrantsCurrent(shown: BotView): boolean {
    const live = this.menuBot(shown);
    return live !== undefined && JSON.stringify(this.grants(live)) === JSON.stringify(this.grants(shown));
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 };
  }

  private proposals(): BotMemoryProposal[] {
    return this.store.botMemoryProposalsFor(this.hostId, this.botId);
  }

  private syncDraftsFromBot(): void {
    const b = this.bot();
    if (b === undefined) return;
    this.syncIdentityDrafts(b);
    this.roleDraft = b.roleMarkdown;
    this.specialtiesDraft = (b.routing?.specialties ?? []).join(this.lang() === 'zh-CN' ? '、' : ', ');
  }

  private syncIdentityDrafts(b: BotView): void {
    const name = b.name ?? '';
    const handle = b.handle ?? '';
    const desc = b.description ?? '';
    this.nameDraft = name;
    this.handleDraft = handle;
    this.descDraft = desc;
    this.identityBaseName = name.trim();
    this.identityBaseHandle = sanitizeBotHandleInput(handle);
    this.identityBaseDesc = desc.trim();
  }

  private buildIdentityChanges(b: BotView): BotChanges | undefined {
    const trimmedName = (this.nameDraft ?? '').trim();
    if (trimmedName.length === 0) return undefined;
    const changes: BotChanges = {};
    let changed = false;
    const currentName = (b.name ?? '').trim();
    const baseName = this.identityBaseName ?? currentName;
    if (trimmedName !== baseName && trimmedName !== currentName) {
      changes.name = trimmedName;
      changed = true;
    }
    const cleanHandle = sanitizeBotHandleInput(this.handleDraft ?? '');
    const currentHandle = sanitizeBotHandleInput(b.handle ?? '');
    const baseHandle = this.identityBaseHandle ?? currentHandle;
    if (cleanHandle.length > 0 && cleanHandle !== baseHandle && cleanHandle !== currentHandle) {
      changes.handle = cleanHandle;
      changed = true;
    }
    const trimmedDesc = (this.descDraft ?? '').trim();
    const currentDesc = (b.description ?? '').trim();
    const baseDesc = this.identityBaseDesc ?? currentDesc;
    if (trimmedDesc !== baseDesc && trimmedDesc !== currentDesc) {
      changes.description = trimmedDesc;
      changed = true;
    }
    return changed ? changes : undefined;
  }

  private handleCleared(b?: BotView): boolean {
    const live = b ?? this.bot();
    if (live === undefined) return false;
    const currentHandle = sanitizeBotHandleInput(live.handle ?? '');
    const baseHandle = this.identityBaseHandle ?? currentHandle;
    const cleanHandle = sanitizeBotHandleInput(this.handleDraft ?? '');
    return (baseHandle.length > 0 || currentHandle.length > 0) && cleanHandle.length === 0;
  }

  private canSaveIdentity(): boolean {
    if (this.nameDraft.trim().length === 0 || this.savingIdentity || !this.online()) return false;
    const b = this.bot();
    if (b !== undefined && this.handleCleared(b) && this.buildIdentityChanges(b) === undefined) return false;
    return true;
  }

  private personalCopy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang());
  }

  private parseSpecialtiesInput(raw: string): string[] {
    const parts = raw.split(/[,，、;\n]+/);
    const out: string[] = [];
    for (let i = 0; i < parts.length && out.length < BOT_ROUTING_MAX_SPECIALTIES; i++) {
      const cleaned = parts[i].trim().slice(0, BOT_ROUTING_SPECIALTY_CHARS);
      if (cleaned.length > 0 && !out.includes(cleaned)) {
        out.push(cleaned);
      }
    }
    return out;
  }

  private async togglePersonalAssistant(bot: BotView, enable: boolean): Promise<void> {
    if (!this.online() || this.savingPersonal) return;
    this.savingPersonal = true;
    const c = this.personalCopy();
    try {
      await this.store.setPersonalBot(this.hostId, enable ? bot.id : null);
      this.store.showToast(
        enable ? c.personalBotUpdatedToast.replace('{name}', bot.name) : c.personalBotClearedToast,
        '',
        undefined,
        'check-circle',
      );
    } catch (error) {
      this.showPersonalError(error as Error, bot);
    } finally {
      this.savingPersonal = false;
    }
  }

  /** Undefined until the computer has said which one it uses. */
  private routingMode(): BotRoutingMode | undefined {
    return this.store.personalRoutingModeByHost[this.hostId];
  }

  private routingModeName(mode: BotRoutingMode): string {
    return mode === 'confirm'
      ? this.personalCopy().settingsRoutingModeConfirm : this.personalCopy().settingsRoutingModeAuto;
  }

  private async saveRoutingMode(bot: BotView, mode: BotRoutingMode): Promise<void> {
    const live = this.menuBot(bot);
    if (live === undefined || !this.store.isPersonalBot(live) || this.savingPersonal || mode === this.routingMode()) return;
    this.savingPersonal = true;
    try {
      await this.store.setPersonalBot(this.hostId, live.id, mode);
    } catch (error) {
      this.showPersonalError(error as Error, live);
    } finally {
      this.savingPersonal = false;
    }
  }

  private showPersonalError(error: Error, bot: BotView): void {
    this.store.showToast(botActionErrorWords(
      error, bot.name, this.personalCopy().jobActionFailed, this.lang(), this.store.hostById(this.hostId)?.name),
      '', undefined, 'alert');
  }

  private async saveRouting(bot: BotView, routing: BotRoutingProfile): Promise<boolean> {
    if (!this.online() || this.savingRouting) return false;
    this.savingRouting = true;
    try {
      await this.store.updateBot(this.hostId, this.botId, { routing });
      return true;
    } catch (error) {
      this.showPersonalError(error as Error, bot);
      return false;
    } finally {
      this.savingRouting = false;
    }
  }

  private async saveAutoRoute(bot: BotView, accept: boolean): Promise<void> {
    await this.saveRouting(bot, buildRoutingProfileForAutoRouteToggle(bot, accept));
  }

  private async saveSpecialties(bot: BotView): Promise<void> {
    const parsed = this.parseSpecialtiesInput(this.specialtiesDraft);
    if (!await this.saveRouting(bot, buildRoutingProfileForSpecialtiesSave(bot, parsed))) return;
    this.specialtiesDraft = parsed.join(this.lang() === 'zh-CN' ? '、' : ', ');
    this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
  }

  private specialtiesDirty(bot: BotView): boolean {
    const saved = (bot.routing?.specialties ?? []).join('|');
    const draft = this.parseSpecialtiesInput(this.specialtiesDraft).join('|');
    return saved !== draft;
  }

  private settingActionKey(suffix: string): string {
    return `bot:settings:${this.hostId}/${this.botId}:${suffix}`;
  }

  private queueBotPatch(
    keySuffix: string,
    buildChanges: (bot: BotView) => BotChanges | undefined,
    stillConfirmed?: () => boolean,
  ): Promise<boolean> {
    const store = this.store;
    const hostId = this.hostId;
    const botId = this.botId;
    const lang = this.lang();
    if (this.closed || (this.savingGrants && keySuffix.startsWith('grant:')) || !store.isHostConnected(hostId)) return Promise.resolve(false);
    const generation = store.hostConnectionGeneration(hostId);
    const owned = store.botWriteGuard(hostId);
    return store.runQueuedBotAction(
      `bot:settingsQueue:${hostId}/${botId}`,
      `bot:settings:${hostId}/${botId}:${keySuffix}`,
      botActionFailedLead('bot_setting', lang),
      lang,
      async (): Promise<void> => {
        if (!store.isHostConnected(hostId) || generation !== store.hostConnectionGeneration(hostId)) return;
        const latest = store.botById(hostId, botId);
        if (latest === undefined) return;
        const changes = buildChanges(latest);
        if (changes === undefined) return;
        let canSend: (() => boolean) | undefined;
        if (changes.grants !== undefined || changes.chatLevel !== undefined) {
          // Earlier actions may have replaced the grants while this edit waited its turn.
          const grants = effectiveBotGrants(latest);
          if (changes.grants !== undefined) changes.baseGrants = grants;
          const before = JSON.stringify(grants);
          const name = latest.name;
          const home = this.hostName();
          const level = latest.chatLevel;
          const follow = changes.chatLevel === null ? this.chatDefault() : undefined;
          if (changes.chatLevel === null && follow === undefined) return;
          const locks = securityLock.lockCount;
          const current = (): boolean => {
            const live = store.botById(hostId, botId);
            return !this.closed && this.hostId === hostId && this.botId === botId && owned() &&
              !securityLock.isLocked && securityLock.lockCount === locks && store.isHostConnected(hostId) &&
              generation === store.hostConnectionGeneration(hostId) && this.hostName() === home &&
              live !== undefined && live.id === botId && live.name === name && live.chatLevel === level &&
              (!stillConfirmed || stillConfirmed()) && (!follow || this.chatDefault()?.key === follow.key) &&
              JSON.stringify(effectiveBotGrants(live)) === before;
          };
          if (!current()) return;
          const elevated = (changes.grants ?? []).filter((next: BotGrant): boolean =>
            botGrantIsFullAccess(next) && !grants.some((old: BotGrant): boolean =>
              botGrantId(old) === botGrantId(next) && botGrantIsFullAccess(old)));
          const ssh = elevated.filter((g: BotGrant): boolean => g.kind === 'ssh');
          const keys: string[] = [];
          const labels: string[] = [];
          for (const grant of ssh) {
            const target = sshExecutionTarget(grant, store.sshServersForHost(hostId));
            if (target === undefined) {
              store.showToast(sshServerChangedText(lang), '', undefined, 'alert');
              return;
            }
            keys.push(target.key);
            labels.push(target.label);
          }
          const sameTargets = (): boolean => ssh.every((g: BotGrant, index: number): boolean =>
            sshExecutionTarget(g, store.sshServersForHost(hostId))?.key === keys[index]);
          if (ssh.length > 0) {
            const accepted = await new Promise<boolean>((resolve) => {
              const finish = (allowed: boolean): void => {
                if (this.cancelSshConfirmation === cancel) this.cancelSshConfirmation = undefined;
                resolve(allowed);
              };
              const cancel = (): void => finish(false);
              this.cancelSshConfirmation = cancel;
              const s = botV2Strings(lang);
              showAppAlert(this.getUIContext(), {
                title: s.sshLevelLabel,
                message: sshExecutionMessage(lang, name, home, labels),
                primaryButton: { value: s.cancel, action: cancel },
                secondaryButton: {
                  value: sshExecutionAction(lang),
                  fontColor: this.palette.dangerStrong,
                  action: (): void => finish(true),
                },
              }, (): boolean => current() && sameTargets(), cancel);
            });
            if (!accepted || !current() || !sameTargets()) return;
          }
          const needsAuth = elevated.length > 0 ||
            ((changes.chatLevel === 'full' || follow?.full === true) && level !== 'full');
          if (needsAuth && !await securityLock.mayChooseFullAccess(fullAccessVerifyPrompt(lang))) return;
          if (!current() || !sameTargets()) return;
          if (ssh.length > 0) {
            const vault = await store.getSshVault(hostId);
            if (!current() || !sameTargets() || ssh.some((g: BotGrant, index: number): boolean =>
              sshExecutionTarget(g, vault.servers)?.key !== keys[index])) {
              store.showToast(sshServerChangedText(lang), '', undefined, 'alert');
              return;
            }
          }
          canSend = (): boolean => current() && sameTargets();
        }
        const editsGrants = changes.grants !== undefined;
        if (editsGrants && this.savingGrants) return;
        if (editsGrants) this.savingGrants = true;
        try {
          await store.updateBot(hostId, botId, changes, canSend);
        } catch (error) {
          if (editsGrants && error instanceof HostCallError && error.code === 'conflict') {
            throw new Error(lang === 'zh-CN' ? 'Bot 授权已更改，请刷新后重试。' :
              'Bot access changed. Refresh and try again.');
          }
          throw error as Error;
        } finally {
          if (editsGrants) this.savingGrants = false;
        }
      },
    );
  }

  private async saveIdentity(): Promise<void> {
    const b = this.bot();
    if (b === undefined || !this.online() || this.savingIdentity) return;
    if (this.nameDraft.trim().length === 0) return;
    const changes = this.buildIdentityChanges(b);
    if (changes === undefined) {
      if (this.handleCleared(b)) return;
      this.identitySheetOpen = false;
      this.clearIdentityBase();
      return;
    }
    const hostId = this.hostId;
    const botId = this.botId;
    const saveGen = ++this.identitySaveGen;
    this.savingIdentity = true;
    try {
      await this.store.updateBot(hostId, botId, changes);
      if (!this.closed && saveGen === this.identitySaveGen && this.hostId === hostId && this.botId === botId) {
        this.identitySheetOpen = false;
        this.clearIdentityBase();
        this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
      }
    } catch (error) {
      if (!this.closed && saveGen === this.identitySaveGen) {
        this.store.showToast(friendlyErrorWords(error, this.lang()), '', undefined, 'alert');
      }
    } finally {
      if (saveGen === this.identitySaveGen) {
        this.savingIdentity = false;
      }
    }
  }

  private async saveRoleMarkdown(): Promise<void> {
    const b = this.bot();
    if (b === undefined || !this.online() || this.savingRole) return;
    this.savingRole = true;
    try {
      await this.store.updateBot(this.hostId, this.botId, {
        roleMarkdown: this.roleDraft,
      });
      this.roleDirty = false;
      this.roleEditMode = false;
      this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
    } catch (error) {
      this.store.showToast(friendlyErrorWords(error, this.lang()), '', undefined, 'alert');
    } finally {
      this.savingRole = false;
    }
  }

  private async saveQuickMemory(): Promise<void> {
    const title = this.memDraftTitle.trim();
    if (title.length === 0 || !this.online() || this.savingMemory) return;
    this.savingMemory = true;
    this.memError = '';
    try {
      const draft: MemoryDraft = {
        title: title.slice(0, MEMORY_DRAFT_TITLE_CHARS),
        description: this.memDraftDesc.trim().slice(0, MEMORY_DRAFT_DESCRIPTION_CHARS),
        body: this.memDraftBody.trim().slice(0, MEMORY_DRAFT_BODY_CHARS),
      };
      await this.store.saveMemory(this.hostId, botMemoryScope(this.botId), null, draft);
      this.memoryCount += 1;
      this.addMemoryOpen = false;
      this.memDraftTitle = '';
      this.memDraftDesc = '';
      this.memDraftBody = '';
      this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
    } catch (error) {
      this.memError = friendlyErrorWords(error, this.lang());
    } finally {
      this.savingMemory = false;
    }
  }

  private sectionLabel(key: BotSettingsSectionKey): string {
    const s = botV2Strings(this.lang());
    switch (key) {
      case 'role': return s.settingsJumpRole;
      case 'model': return s.settingsJumpModel;
      case 'access': return s.settingsJumpAccess;
      case 'whoCanCall': return s.settingsJumpWhoCanCall;
      case 'notifications': return s.settingsJumpNotifications;
      case 'limits': return s.settingsJumpLimits;
      case 'computer': return s.settingsJumpComputer;
      case 'pauseOrDelete': return s.settingsJumpPauseOrDelete;
    }
  }

  private sectionHasAttention(key: BotSettingsSectionKey, bot: BotView | undefined): boolean {
    if (bot === undefined) return false;
    if (key === 'role') return this.proposals().length > 0;
    if (key === 'access') return (bot.grantAsks?.length ?? 0) > 0;
    return false;
  }

  private agentOptionsFor(agentId: string): AgentStartOptions | undefined {
    return agentOptionsOnHost(this.store, this.hostId, agentId);
  }

  private currentAgentId(): string {
    return this.bot()?.agentId ?? '';
  }

  private currentModelId(): string {
    return this.bot()?.model ?? '';
  }

  private currentEffortId(): string {
    return this.bot()?.effort ?? '';
  }

  private currentChatLevel(): BotGrantLevel | '' {
    return this.bot()?.chatLevel ?? '';
  }

  private currentBotName(): string {
    return this.bot()?.name ?? '';
  }

  private currentBotHandle(): string {
    return this.bot()?.handle ?? '';
  }

  private currentBotDescription(): string {
    return this.bot()?.description ?? '';
  }

  private currentBotAvatar(): BotAvatar {
    return this.bot()?.avatar ?? defaultBotAvatar();
  }

  private currentRoleMarkdown(): string {
    return this.bot()?.roleMarkdown ?? '';
  }

  private currentRoleChangedAt(): number {
    return this.bot()?.roleChangedAt ?? 0;
  }

  private currentRoleLineCount(): number {
    const trimmed = this.currentRoleMarkdown().trim();
    if (trimmed.length === 0) return 0;
    return trimmed.split(/\r?\n/).length;
  }

  private currentRolePreviewMarkdown(): string {
    return this.roleDirty ? this.roleDraft : this.currentRoleMarkdown();
  }

  private currentMemoryCount(): number {
    return this.bot()?.memoryCount ?? 0;
  }

  private currentBotPaused(): boolean {
    return this.bot()?.paused === true;
  }

  private currentAllGrants(): BotGrant[] {
    const bot = this.bot();
    return bot !== undefined ? this.grants(bot) : [];
  }

  private currentCollab(): BotCollab {
    const bot = this.bot();
    return bot !== undefined ? this.collab(bot) : standardBotCollab();
  }

  private currentNotify(): BotNotify {
    const bot = this.bot();
    return bot !== undefined ? this.notify(bot) : standardBotNotify();
  }

  private currentDirectChats(): BotChat[] {
    const bot = this.bot();
    return bot !== undefined ? this.directChats(bot) : [];
  }

  private isDefaultChat(chat: BotChat): boolean {
    const bot = this.bot();
    return bot !== undefined && isBotDefaultChat(bot, chat);
  }

  private currentWebhooks(): BotWebhook[] {
    return this.bot()?.webhooks ?? [];
  }

  private currentBotRoutines(): Routine[] {
    return this.store.routines.filter((r: Routine): boolean => r.hostId === this.hostId && r.botId === this.botId);
  }

  private currentHandoffs(): BotHandoffView[] {
    return this.bot()?.handoffs ?? [];
  }

  private currentChannelStatus(ch: BotChannelView): string {
    const s = botV2Strings(this.lang());
    const isPrivate = this.currentCollab().isPrivate;
    const isConnections = botChannelEffectiveMode(ch) === 'connections';
    const conn = isConnections ? botChannelConnectionFor(ch, this.botId) : undefined;
    const connected = isConnections ? conn !== undefined : ch.state === 'connected';
    const base = isConnections
      ? (conn?.identity?.label ?? (connected ? s.channelConnectedStatus : s.channelNotConnectedStatus))
      : (connected ? s.channelConnectedStatus : s.channelNotConnectedStatus);
    if (!isPrivate || !connected || conn?.conflict === true) {
      return base;
    }
    if (botChannelTakesPrivateChats(ch, this.botId)) {
      return `${base} · ${this.lang() === 'zh-CN' ? '只听你的' : 'only you'}`;
    }
    return this.lang() === 'zh-CN' ? '已关闭，私密' : 'Off, private';
  }

  private currentGrantAsks(): BotGrantAsk[] {
    return this.bot()?.grantAsks ?? [];
  }

  private modelChoices(): ConfigChoice[] {
    const agentId = this.currentAgentId();
    if (agentId.length === 0) return [];
    return this.store.selectableModelChoices(this.hostId, agentId, this.currentModelId());
  }

  private modelMenuChoices(): NamedModelChoice[] {
    const agentId = this.currentAgentId();
    if (agentId.length === 0) return [];
    return this.modelChoices().map((choice: ConfigChoice): NamedModelChoice => ({
      value: choice.value,
      words: this.store.modelWordsFor(this.hostId, agentId, choice.value),
    }));
  }

  private effortChoices(): ConfigChoice[] {
    const agentId = this.currentAgentId();
    if (agentId.length === 0) return [];
    const opt = this.agentOptionsFor(agentId);
    const modelOpt = opt?.config.find((c): boolean => c.category === 'model');
    const defaultModel = typeof modelOpt?.value === 'string' ? modelOpt.value : undefined;
    const activeModel = this.currentModelId() || defaultModel;
    const choices = this.store.selectableEffortOption(this.hostId, agentId, activeModel)?.choices ?? [];
    return choices.filter((c: ConfigChoice): boolean => !isDefaultChoice(c));
  }

  private currentModelWords(): ModelWords {
    const model = this.currentModelId();
    if (model.length === 0) {
      return modelNameOnly(botV2Strings(this.lang()).agentDefault);
    }
    return this.store.modelWordsFor(this.hostId, this.currentAgentId(), model);
  }

  private currentEffortLabel(): string {
    const effort = this.currentEffortId();
    if (effort.length === 0) return botV2Strings(this.lang()).agentDefault;
    return this.store.formatEffortChoiceLabel(this.hostId, this.currentAgentId(), this.currentModelId(), effort) ?? effort;
  }

  private supportsBotWorkSpend(): boolean {
    return hostOffersBotSpend(this.store, this.hostId);
  }

  private currentWorkModel(): BotWorkModel | undefined {
    return this.bot()?.work;
  }

  private currentWorkAgentId(): string {
    return this.currentWorkModel()?.agentId ?? '';
  }

  private currentWorkModelId(): string {
    return this.currentWorkModel()?.model ?? '';
  }

  private currentWorkEffortId(): string {
    return this.currentWorkModel()?.effort ?? '';
  }

  private currentWorkAgentLabel(): string {
    const work = this.currentWorkModel();
    if (work === undefined || work.agentId.length === 0) {
      return botWorkSpendCopy(this.lang()).workSameAsMain;
    }
    return this.store.agentNameForHost(this.hostId, work.agentId);
  }

  private workModelChoices(): ConfigChoice[] {
    const agentId = this.currentWorkAgentId();
    if (agentId.length === 0) return [];
    return this.store.selectableModelChoices(this.hostId, agentId, this.currentWorkModelId());
  }

  private workModelMenuChoices(): NamedModelChoice[] {
    const agentId = this.currentWorkAgentId();
    if (agentId.length === 0) return [];
    return this.workModelChoices().map((choice: ConfigChoice): NamedModelChoice => {
      const item: NamedModelChoice = {
        value: choice.value,
        words: this.store.modelWordsFor(this.hostId, agentId, choice.value),
      };
      return item;
    });
  }

  private workEffortChoices(): ConfigChoice[] {
    const agentId = this.currentWorkAgentId();
    if (agentId.length === 0) return [];
    const opt = this.agentOptionsFor(agentId);
    const modelOpt = opt?.config.find((c): boolean => c.category === 'model');
    const defaultModel = typeof modelOpt?.value === 'string' ? modelOpt.value : undefined;
    const activeModel = this.currentWorkModelId() || defaultModel;
    const choices = this.store.selectableEffortOption(this.hostId, agentId, activeModel)?.choices ?? [];
    return choices.filter((c: ConfigChoice): boolean => !isDefaultChoice(c));
  }

  private currentWorkModelWords(): ModelWords {
    const model = this.currentWorkModelId();
    if (model.length === 0) {
      return modelNameOnly(botV2Strings(this.lang()).agentDefault);
    }
    return this.store.modelWordsFor(this.hostId, this.currentWorkAgentId(), model);
  }

  private currentWorkEffortLabel(): string {
    const effort = this.currentWorkEffortId();
    if (effort.length === 0) return botV2Strings(this.lang()).agentDefault;
    return this.store.formatEffortChoiceLabel(
      this.hostId,
      this.currentWorkAgentId(),
      this.currentWorkModelId(),
      effort,
    ) ?? effort;
  }

  private grants(bot: BotView): BotGrant[] {
    return effectiveBotGrants(bot);
  }

  private grantLabel(g: BotGrant): string {
    return botGrantDisplayLabel(g, this.store, this.hostId, this.lang());
  }

  private placeAndSshGrants(bot: BotView): BotGrant[] {
    return placeAndSshGrantsOf(bot);
  }

  private currentPlaceAndSshGrants(): BotGrant[] {
    const bot = this.bot();
    return bot !== undefined ? this.placeAndSshGrants(bot) : [];
  }

  private chatDefault(): BotChatDefault | undefined {
    const agentId = this.currentAgentId();
    if (!agentId || !this.store.hasCurrentBotDefaults(this.hostId)) return undefined;
    const matches = (this.store.agentOptionsByHost[this.hostId] ?? [])
      .filter((row: AgentStartOptions): boolean => row.agentId === agentId);
    if (matches.length !== 1) return undefined;
    const target = botChatDefault(agentId, matches[0].startMode, matches[0].config);
    // An agent event does not identify the login that supplied its options.
    if (this.store.hostRichAgent(this.hostId, agentId)) {
      const listed = this.store.listedAgentOptions(this.hostId, agentId);
      if (!listed || botChatDefault(agentId, listed.startMode, listed.config)?.key !== target?.key) return undefined;
    } else if (this.store.hostRichAgentsByHost?.[this.hostId] !== undefined) {
      return undefined;
    }
    return target;
  }

  private confirmFullChatLevel(follow: boolean = false): void {
    const bot = this.bot();
    if (bot === undefined || !this.online() || this.closed || securityLock.isLocked) return;
    const level = bot.chatLevel;
    const created = bot.createdAt;
    const locks = securityLock.lockCount;
    const target = follow ? this.chatDefault() : undefined;
    if (follow ? level === undefined || target === undefined : level === 'full') return;
    const generation = this.store.hostConnectionGeneration(this.hostId);
    const hostId = this.hostId;
    const owner = this.store.botWriteGuard(hostId);
    const agentId = this.currentAgentId();
    const owned = follow && this.store.hostRichAgent(hostId, agentId) ?
      this.store.hostAccountGuard(hostId, agentId, owner) : owner;
    const botId = this.botId;
    const name = bot.name;
    const home = this.hostName();
    const current = (): boolean => !this.closed && this.online() && this.hostId === hostId && this.botId === botId &&
      this.bot()?.id === botId && owned() && this.store.hostConnectionGeneration(hostId) === generation &&
      this.bot()?.name === name && this.hostName() === home && this.bot()?.chatLevel === level &&
      this.bot()?.createdAt === created && securityLock.lockCount === locks &&
      (target === undefined || this.chatDefault()?.key === target.key);
    const save = (): void => {
      void this.queueBotPatch(follow ? 'chatLevel:follow' : 'chatLevel:full', (): BotChanges | undefined => {
        if (!current()) return undefined;
        return { chatLevel: follow ? null : 'full' };
      }, current);
    };
    if (follow && (!target?.full || level === 'full')) {
      save();
      return;
    }
    const s = botV2Strings(this.lang());
    showAppAlert(this.getUIContext(), {
      title: s.fullAccessConfirmTitle,
      message: reconfirmFullChatLevelMessage(this.lang(), name, home),
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.grantFullAccessAction,
        fontColor: this.palette.dangerStrong,
        action: save,
      },
    }, current, (): void => this.confirmFullChatLevel(follow));
  }

  private currentMcpToolGrants(): BotGrantMcpTool[] {
    const bot = this.bot();
    return bot !== undefined ? mcpToolGrantsOf(this.grants(bot)) : [];
  }

  private grantById(grantId: string): BotGrant | undefined {
    return this.currentPlaceAndSshGrants().find((g: BotGrant): boolean => botGrantId(g) === grantId);
  }

  private isSshGrant(grantId: string): boolean {
    return this.grantById(grantId)?.kind === 'ssh';
  }

  private isPlaceGrant(grantId: string): boolean {
    const g = this.grantById(grantId);
    return g !== undefined && g.kind !== 'ssh' && g.kind !== 'mcp_tool';
  }

  private grantLevelOf(grantId: string): string {
    const g = this.grantById(grantId);
    if (g === undefined || g.kind === 'mcp_tool') return '';
    return g.level;
  }

  private updateGrantLevelById(grantId: string, nextLevel: BotGrantLevel): void {
    const original = this.bot();
    if (original === undefined || !this.online() || !this.isPlaceGrant(grantId)) return;
    if (nextLevel === 'full' && this.grantLevelOf(grantId) === 'full') return;
    const before = JSON.stringify(this.grants(original));
    const apply = (): void => {
      void this.queueBotPatch(`grant:level:${grantId}:${nextLevel}`, (bot: BotView): BotChanges | undefined => {
        const all = effectiveBotGrants(bot);
        if (nextLevel === 'full' && JSON.stringify(all) !== before) return undefined;
        if (!all.some((g: BotGrant): boolean => botGrantId(g) === grantId)) return undefined;
        const edited = placeAndSshGrantsOf(bot).map((g: BotGrant): BotGrant =>
          botGrantId(g) === grantId ? botGrantWithLevel(g, nextLevel) : g);
        return { grants: preservingMcpToolGrants(edited, all) };
      });
    };
    if (nextLevel === 'full') {
      const s = botV2Strings(this.lang());
      const hostId = this.hostId;
      const botId = this.botId;
      const generation = this.store.hostConnectionGeneration(hostId);
      showAppAlert(this.getUIContext(), {
        title: s.fullAccessConfirmTitle,
        message: s.fullAccessConfirmBody,
        primaryButton: { value: s.cancel, action: (): void => {} },
        secondaryButton: {
          value: s.grantFullAccessAction,
          fontColor: this.palette.dangerStrong,
          action: (): void => apply(),
        },
      }, (): boolean => !this.closed && this.hostId === hostId && this.bot()?.id === botId &&
        this.online() && generation === this.store.hostConnectionGeneration(hostId) &&
        JSON.stringify(this.currentAllGrants()) === before,
        (): void => this.updateGrantLevelById(grantId, nextLevel));
      return;
    }
    apply();
  }

  private updateGrantSshLevelById(grantId: string, nextLevel: BotSshGrantLevel): void {
    void this.queueBotPatch(`grant:sshLevel:${grantId}:${nextLevel}`, (bot: BotView): BotChanges => {
      const all = effectiveBotGrants(bot);
      const edited = placeAndSshGrantsOf(bot).map((g: BotGrant): BotGrant =>
        botGrantId(g) === grantId ? botGrantWithSshLevel(g, nextLevel) : g);
      return { grants: preservingMcpToolGrants(edited, all) };
    });
  }

  private removeGrantById(grantId: string): void {
    void this.queueBotPatch(`grant:remove:${grantId}`, (bot: BotView): BotChanges => {
      const all = effectiveBotGrants(bot);
      const edited = placeAndSshGrantsOf(bot).filter((g: BotGrant): boolean => botGrantId(g) !== grantId);
      return { grants: preservingMcpToolGrants(edited, all) };
    });
  }

  private addGrants(added: BotGrant[]): void {
    const addedCopy = added.slice();
    const key = addedCopy.map((g: BotGrant): string => botGrantId(g)).sort().join(',');
    void this.queueBotPatch(`grant:add:${key}`, (bot: BotView): BotChanges => {
      const all = effectiveBotGrants(bot);
      const merged = mergeBotGrants(placeAndSshGrantsOf(bot), addedCopy);
      return { grants: preservingMcpToolGrants(merged, all) };
    });
  }

  private revokeMcpToolGrant(server: string, tool: string): void {
    if (!this.online()) return;
    void this.queueBotPatch(`grant:revokeMcp:${server}:${tool}`, (bot: BotView): BotChanges => ({
      grants: removeBotMcpToolGrant(effectiveBotGrants(bot), server, tool),
    }));
  }

  private collab(bot: BotView): BotCollab {
    return bot.collab ?? standardBotCollab();
  }

  private notify(bot: BotView): BotNotify {
    return bot.notify ?? standardBotNotify();
  }

  private handoffStatusText(ho: BotHandoffView): string {
    const lang = this.lang();
    if (ho.reassignedTo !== undefined) {
      const targetName = ho.reassignedTo.botName ?? this.store.botById(this.hostId, ho.reassignedTo.botId)?.name ?? '';
      return personalAgentCopy(lang).statusReassignedTo.replace('{name}', targetName.length > 0 ? targetName : 'Bot');
    }
    const s = botStrings(lang);
    if (ho.status === 'completed') return s.completed;
    const status = botHandoffState(this.hostId, ho, this.store.botRequests).status;
    switch (status) {
      case 'waiting_user': return s.needsApproval;
      case 'waiting_host': return s.waitingHost;
      case 'queued': return s.queued;
      case 'delivered': return s.done;
      case 'failed': return s.failed;
      case 'cancelled': return s.cancelled;
      case 'expired': return s.expired;
      default: return s.running;
    }
  }

  private handoffStatusInk(ho: BotHandoffView): string {
    if (ho.reassignedTo !== undefined) return this.palette.ink3;
    if (ho.status === 'completed') return this.palette.success;
    switch (botHandoffState(this.hostId, ho, this.store.botRequests).status) {
      case 'waiting_user': return this.palette.att;
      case 'waiting_host': return this.palette.warning;
      case 'queued':
      case 'cancelled':
      case 'expired':
        return this.palette.ink3;
      case 'failed':
        return this.palette.dangerStrong;
      default: return this.palette.success;
    }
  }

  private handoffStatusTint(ho: BotHandoffView): string {
    if (ho.reassignedTo !== undefined) return this.palette.subtle;
    if (ho.status === 'completed') return this.palette.successTint;
    switch (botHandoffState(this.hostId, ho, this.store.botRequests).status) {
      case 'waiting_user': return this.palette.attTint;
      case 'waiting_host': return this.palette.warningTint;
      case 'queued':
      case 'cancelled':
      case 'expired':
        return this.palette.subtle;
      case 'failed':
        return this.palette.dangerTint;
      default: return this.palette.successTint;
    }
  }

  private updateCollab(patchAccept?: boolean, patchPrivate?: boolean, patchExceptions?: string[], keySuffix: string = 'collab'): Promise<boolean> {
    return this.queueBotPatch(keySuffix, (bot: BotView): BotChanges => {
      const cur = bot.collab ?? standardBotCollab();
      const next: BotCollab = {
        acceptHandoffs: patchAccept !== undefined ? patchAccept : cur.acceptHandoffs,
        isPrivate: patchPrivate !== undefined ? patchPrivate : cur.isPrivate,
        exceptions: patchExceptions !== undefined ? patchExceptions : cur.exceptions.slice(),
      };
      return { collab: next };
    });
  }

  private toggleCollabException(otherBotId: string): void {
    void this.queueBotPatch(`collab-ex:${otherBotId}`, (bot: BotView): BotChanges => {
      const cur = bot.collab ?? standardBotCollab();
      const nextExceptions = cur.exceptions.includes(otherBotId)
        ? cur.exceptions.filter((id: string): boolean => id !== otherBotId)
        : cur.exceptions.concat([otherBotId]);
      const next: BotCollab = {
        acceptHandoffs: cur.acceptHandoffs,
        isPrivate: cur.isPrivate,
        exceptions: nextExceptions,
      };
      return { collab: next };
    });
  }

  private updateNotify(waiting?: boolean, done?: boolean, failed?: boolean, keySuffix: string = 'notify'): Promise<boolean> {
    return this.queueBotPatch(keySuffix, (bot: BotView): BotChanges => {
      const cur = bot.notify ?? standardBotNotify();
      const next: BotNotify = {
        waiting: waiting !== undefined ? waiting : cur.waiting,
        done: done !== undefined ? done : cur.done,
        failed: failed !== undefined ? failed : cur.failed,
      };
      return { notify: next };
    });
  }

  private toggleBotPaused(): void {
    const bot = this.bot();
    if (bot === undefined || !this.online()) return;
    void this.store.toggleBotPausedAction(this.hostId, this.botId, !bot.paused, this.lang());
  }

  private directChats(bot: BotView): BotChat[] {
    return allBotChats(bot).filter((c: BotChat): boolean => !c.archived && c.kind !== 'channel');
  }

  private chatTitle(chat: BotChat): string {
    const sessTitle = chat.sessionId !== undefined
      ? this.store.findSession(`${this.hostId}/${chat.sessionId}`)?.title
      : undefined;
    return botChatDisplayTitle(chat, sessTitle, this.lang());
  }

  private currentLimitValue(field: BotLimitField): number | null {
    const bot = this.bot();
    if (bot === undefined) return null;
    switch (field) {
      case 'concurrent': return bot.limits.maxConcurrent;
      case 'daily': return bot.limits.maxDaily;
      case 'time': return bot.limits.timeLimitMinutes;
      default: return bot.limits.maxUnattendedRounds;
    }
  }

  private limitChoices(field: BotLimitField, current: number | null): number[] {
    let base: number[];
    switch (field) {
      case 'concurrent': base = CONCURRENT_LIMIT_CHOICES; break;
      case 'daily': base = DAILY_LIMIT_CHOICES; break;
      case 'time': base = TIME_LIMIT_CHOICES; break;
      default: base = UNATTENDED_ROUND_CHOICES; break;
    }
    if (current === null || base.includes(current)) {
      return base;
    }
    const merged: number[] = base.slice();
    merged.push(current);
    merged.sort((a: number, b: number): number => a - b);
    return merged;
  }

  private formatLimitChoice(field: BotLimitField, value: number | null): string {
    if (value === null) return botV2Strings(this.lang()).unlimitedLabel;
    const zh = this.lang() === 'zh-CN';
    switch (field) {
      case 'concurrent':
        return zh ? `${value} 段` : `${value} ${value === 1 ? 'session' : 'sessions'}`;
      case 'daily':
        return zh ? `${value} 段会话` : `${value} ${value === 1 ? 'session' : 'sessions'}`;
      case 'time':
        if (value >= 60 && value % 60 === 0) {
          const hrs = value / 60;
          return zh ? `${hrs} 小时` : `${hrs} hr`;
        }
        return zh ? `${value} 分钟` : `${value} min`;
      default:
        return zh ? `${value} 轮` : `${value} ${value === 1 ? 'round' : 'rounds'}`;
    }
  }

  private setLimit(field: BotLimitField, value: number | null): void {
    const keyVal = value === null ? 'unlimited' : String(value);
    void this.queueBotPatch(`limit:${field}:${keyVal}`, (bot: BotView): BotChanges => {
      const next: Partial<BotLimits> = {};
      if (field === 'concurrent') next.maxConcurrent = value;
      else if (field === 'daily') next.maxDaily = value;
      else if (field === 'time') next.timeLimitMinutes = value;
      else next.maxUnattendedRounds = value;
      return { limits: next };
    });
  }

  private otherOnlineHosts(): HostSummary[] {
    return this.store.hosts.filter((h: HostSummary): boolean => h.id !== this.hostId && this.store.isHostConnected(h.id));
  }

  private peerBots(): BotView[] {
    return this.store.bots.filter((b: BotView): boolean => b.hostId === this.hostId && b.id !== this.botId);
  }

  private hostChannels(): BotChannelView[] {
    return this.store.botChannels.filter((c: BotChannelView): boolean => c.hostId === this.hostId);
  }

  private async exportZip(): Promise<void> {
    if (!this.online() || this.exporting) return;
    this.exporting = true;
    try {
      const hostId = this.hostId;
      const botId = this.botId;
      const generation = this.store.hostConnectionGeneration(hostId);
      const res = await this.store.exportBot(hostId, botId);
      if (this.closed || this.hostId !== hostId || this.botId !== botId ||
        this.store.hostConnectionGeneration(hostId) !== generation) return;
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const saved = await saveBotExportZip(ctx, res);
      if (saved.length > 0) {
        this.store.showToast(botV2Strings(this.lang()).exportedZipToast.replace('{file}', saved), '', undefined, 'download');
      }
    } catch (error) {
      this.store.showToast(friendlyErrorWords(error, this.lang()), '', undefined, 'alert');
    } finally {
      this.exporting = false;
    }
  }

  private confirmMoveHome(targetHost: HostSummary): void {
    const b = this.bot();
    if (b === undefined) return;
    const s = botV2Strings(this.lang());
    let message = s.moveHomeConfirmBody;
    // A chat has a session from its first message on.
    if (allBotChats(b).some((c: BotChat): boolean => (c.sessionId ?? '').length > 0)) {
      const kept = this.store.hostWelcomeFeatures(this.hostId).includes(BOT_MOVE_KEEPS_CHATS_FEATURE);
      message += `\n\n${movedBotChatsText(this.lang(), this.hostName(), kept)}`;
    }
    const hostId = this.hostId;
    const botId = this.botId;
    const targetId = targetHost.id;
    showAppAlert(this.getUIContext(), {
      title: s.moveHomeConfirmTitle.replace('{name}', b.name).replace('{host}', targetHost.name),
      message,
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.moveAction,
        fontColor: this.palette.control,
        action: (): void => { void this.performMoveHome(hostId, botId, targetId); },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.bot()?.id === botId &&
      this.store.hostById(targetId) !== undefined,
      (): void => {
        const next = this.store.hostById(targetId);
        if (next !== undefined) this.confirmMoveHome(next);
      });
  }

  private async performMoveHome(hostId: string, botId: string, targetHostId: string): Promise<void> {
    if (this.movingHome) return;
    this.movingHome = true;
    try {
      await this.store.moveBotHome(hostId, botId, targetHostId);
      this.store.showToast(botV2Strings(this.lang()).movedHomeToast, '', undefined, 'check-circle');
      this.onDeleted();
    } catch (error) {
      this.store.showToast(friendlyErrorWords(error, this.lang()), '', undefined, 'alert');
    } finally {
      this.movingHome = false;
    }
  }

  private confirmResetDefaultChat(): void {
    const b = this.bot();
    if (b === undefined || !this.online() || this.store.isBotActionBusy(this.settingActionKey('resetMain'))) return;
    const s = botV2Strings(this.lang());
    const hostId = this.hostId;
    const botId = this.botId;
    showAppAlert(this.getUIContext(), {
      title: s.resetDefaultChatTitle,
      message: s.resetDefaultChatBody.replace('{name}', b.name),
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.resetAction,
        fontColor: this.palette.dangerStrong,
        action: (): void => {
          void this.store.runBotAction(
            this.settingActionKey('resetMain'),
            botActionFailedLead('bot_reset_chat', this.lang()),
            this.lang(),
            async (): Promise<void> => {
              await this.store.resetBotMain(hostId, botId);
            },
            (): void => {
              this.store.showToast(s.resetDefaultChatToast, '', undefined, 'refresh');
            },
          );
        },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.bot()?.id === botId,
      (): void => this.confirmResetDefaultChat());
  }

  private grantAskTitle(ask: BotGrantAsk): string {
    const s = botV2Strings(this.lang());
    if (ask.unregisterProjectOnly === true) return botRemovalTitle(this.lang());
    if (ask.ssh !== undefined) return s.sshAccessAskTitle;
    if (ask.registerProjectOnly === true) {
      const target = (ask.projectName ?? '').length > 0 ? ask.projectName! : ask.hostName;
      return `${s.registerProjectAskTitle} · ${target}`;
    }
    return (ask.projectName ?? '').length > 0 ? ask.projectName! : ask.hostName;
  }

  private grantAskSubtitle(ask: BotGrantAsk): string {
    if (ask.unregisterProjectOnly === true) return botRemovalSummary(ask, this.lang());
    const s = botV2Strings(this.lang());
    if (ask.ssh !== undefined) {
      return `${ask.ssh.alias} · ${sshLevelTitle(ask.ssh.level, this.lang())}`;
    }
    return s.requestingGrantOn
      .replace('{host}', ask.hostName)
      .replace('{level}', grantLevelShort(ask.level, this.lang()));
  }

  // MARK: Menus

  private agentMenuItems(): ChoiceMenuItem[] {
    const shown = this.bot();
    if (shown === undefined) return [];
    const activeId = shown.agentId;
    return (this.store.hostAgentsByHost[this.hostId] ?? []).map((agent: LiveAgent): ChoiceMenuItem => ({
      key: `ag-${agent.id}`,
      label: agent.name,
      selected: activeId === agent.id,
      action: (): void => {
        if (this.menuBot(shown) === undefined) return;
        void this.queueBotPatch(`agent:${agent.id}`, (): BotChanges => ({
          agentId: agent.id,
          clearModel: true,
          clearEffort: true,
        }));
      },
    }));
  }

  @Builder
  private RoutingModeMenu(bot: BotView) {
    Menu() {
      ForEach(ROUTING_MODES, (mode: BotRoutingMode) => {
        MenuItem({ content: (this.routingMode() === mode ? '✓ ' : '') + this.routingModeName(mode) })
          .onClick((): void => { void this.saveRoutingMode(bot, mode); });
      }, (mode: BotRoutingMode): string => `rm-${mode}`);
    }
  }

  @Builder
  private AgentMenu() {
    ChoiceMenu({ items: this.agentMenuItems(), lang: this.lang() });
  }

  @Builder
  private ModelMenu(shown: BotView) {
    Menu() {
      MenuItem(ModelMenuItem('', modelNameOnly(botV2Strings(this.lang()).agentDefault),
        this.currentModelId().length === 0, this.palette))
        .onClick((): void => {
          if (this.menuBot(shown)?.agentId !== shown.agentId) return;
          void this.queueBotPatch('model:__default__', (bot: BotView): BotChanges | undefined =>
            bot.agentId === shown.agentId ? { clearModel: true, clearEffort: true } : undefined);
        });
      ForEach(this.modelMenuChoices(), (choice: NamedModelChoice) => {
        MenuItem(ModelMenuItem('', choice.words, this.currentModelId() === choice.value, this.palette))
          .onClick((): void => {
            if (this.menuBot(shown)?.agentId !== shown.agentId) return;
            const store = this.store;
            const hostId = this.hostId;
            const modelValue = choice.value;
            void this.queueBotPatch(`model:${modelValue}`, (bot: BotView): BotChanges | undefined => {
              if (bot.agentId !== shown.agentId) return undefined;
              const nextEffort = store.selectableEffortOption(hostId, bot.agentId, modelValue);
              const effort = bot.effort ?? '';
              const keep = nextEffort?.choices.some((c: ConfigChoice): boolean => c.value === effort) === true;
              return {
                model: modelValue,
                clearEffort: effort.length > 0 && !keep ? true : undefined,
              };
            });
          });
      }, (c: NamedModelChoice): string =>
        `sm-${this.currentAgentId()}-${c.value}-${this.currentModelId() === c.value ? '1' : '0'}`);
    }
  }

  private effortMenuItems(): ChoiceMenuItem[] {
    const shown = this.bot();
    if (shown === undefined) return [];
    const active = shown.effort ?? '';
    const matches = (bot: BotView | undefined): boolean =>
      bot !== undefined && bot.agentId === shown.agentId && bot.model === shown.model;
    const items: ChoiceMenuItem[] = [{
      key: 'se-default',
      label: botV2Strings(this.lang()).agentDefault,
      selected: active.length === 0,
      action: (): void => {
        if (!matches(this.menuBot(shown))) return;
        void this.queueBotPatch('effort:__default__', (bot: BotView): BotChanges | undefined =>
          matches(bot) ? { clearEffort: true } : undefined);
      },
    }];
    const choices = this.effortChoices();
    for (let i = 0; i < choices.length; i++) {
      const choice = choices[i];
      items.push({
        key: `se-${choice.value}`,
        label: this.store.formatEffortChoiceLabel(this.hostId, this.currentAgentId(), this.currentModelId(), choice.value) ?? choice.name,
        selected: active === choice.value,
        action: (): void => {
          if (!matches(this.menuBot(shown))) return;
          void this.queueBotPatch(`effort:${choice.value}`, (bot: BotView): BotChanges | undefined =>
            matches(bot) ? { effort: choice.value } : undefined);
        },
      });
    }
    return items;
  }

  @Builder
  private EffortMenu() {
    ChoiceMenu({ items: this.effortMenuItems(), lang: this.lang() });
  }

  private workAgentMenuItems(): ChoiceMenuItem[] {
    const shown = this.bot();
    if (shown === undefined || !this.supportsBotWorkSpend()) return [];
    const activeWork = shown.work;
    const sameItem: ChoiceMenuItem = {
      key: 'wag-same',
      label: botWorkSpendCopy(this.lang()).workSameAsMain,
      selected: activeWork === undefined,
      action: (): void => {
        if (this.menuBot(shown) === undefined || !this.supportsBotWorkSpend()) return;
        void this.queueBotPatch('work:same', (bot: BotView): BotChanges | undefined => {
          if (!this.supportsBotWorkSpend() || bot.work === undefined) return undefined;
          const patch: BotChanges = { work: null };
          return patch;
        });
      },
    };
    const items: ChoiceMenuItem[] = [sameItem];
    const agents = this.store.hostAgentsByHost[this.hostId] ?? [];
    for (let i = 0; i < agents.length; i++) {
      const agent = agents[i];
      const item: ChoiceMenuItem = {
        key: `wag-${agent.id}`,
        label: agent.name,
        selected: activeWork !== undefined && activeWork.agentId === agent.id,
        action: (): void => {
          const live = this.menuBot(shown);
          if (live === undefined || !this.supportsBotWorkSpend()) return;
          if (live.work !== undefined && live.work.agentId === agent.id) return;
          void this.queueBotPatch(`work:agent:${agent.id}`, (bot: BotView): BotChanges | undefined => {
            if (!this.supportsBotWorkSpend()) return undefined;
            if (bot.work !== undefined && bot.work.agentId === agent.id) return undefined;
            const nextWork: BotWorkModel = { agentId: agent.id, model: null, effort: null };
            const patch: BotChanges = { work: nextWork };
            return patch;
          });
        },
      };
      items.push(item);
    }
    return items;
  }

  @Builder
  private WorkAgentMenu() {
    ChoiceMenu({ items: this.workAgentMenuItems(), lang: this.lang() });
  }

  @Builder
  private WorkModelMenu(shown: BotView) {
    Menu() {
      MenuItem(ModelMenuItem('', modelNameOnly(botV2Strings(this.lang()).agentDefault),
        this.currentWorkModelId().length === 0, this.palette))
        .onClick((): void => {
          const shownWork = shown.work;
          if (shownWork === undefined || !this.supportsBotWorkSpend()) return;
          if (this.menuBot(shown)?.work?.agentId !== shownWork.agentId) return;
          void this.queueBotPatch('work:model:__default__', (bot: BotView): BotChanges | undefined => {
            if (!this.supportsBotWorkSpend() || bot.work?.agentId !== shownWork.agentId) return undefined;
            const nextWork: BotWorkModel = { agentId: bot.work.agentId, model: null, effort: null };
            const patch: BotChanges = { work: nextWork };
            return patch;
          });
        });
      ForEach(this.workModelMenuChoices(), (choice: NamedModelChoice) => {
        MenuItem(ModelMenuItem('', choice.words, this.currentWorkModelId() === choice.value, this.palette))
          .onClick((): void => {
            const shownWork = shown.work;
            if (shownWork === undefined || !this.supportsBotWorkSpend()) return;
            if (this.menuBot(shown)?.work?.agentId !== shownWork.agentId) return;
            const store = this.store;
            const hostId = this.hostId;
            const modelValue = choice.value;
            void this.queueBotPatch(`work:model:${modelValue}`, (bot: BotView): BotChanges | undefined => {
              if (!this.supportsBotWorkSpend() || bot.work?.agentId !== shownWork.agentId) return undefined;
              const nextEffort = store.selectableEffortOption(hostId, bot.work.agentId, modelValue);
              const effort = bot.work.effort ?? '';
              const keep = effort.length > 0 && nextEffort?.choices.some((c: ConfigChoice): boolean => c.value === effort) === true;
              const nextWork: BotWorkModel = {
                agentId: bot.work.agentId,
                model: modelValue,
                effort: keep ? bot.work.effort : null,
              };
              const patch: BotChanges = { work: nextWork };
              return patch;
            });
          });
      }, (c: NamedModelChoice): string =>
        `wsm-${this.currentWorkAgentId()}-${c.value}-${this.currentWorkModelId() === c.value ? '1' : '0'}`);
    }
  }

  private workEffortMenuItems(): ChoiceMenuItem[] {
    const shown = this.bot();
    const shownWork = shown?.work;
    if (shown === undefined || shownWork === undefined || !this.supportsBotWorkSpend()) return [];
    const active = shownWork.effort ?? '';
    const matches = (bot: BotView | undefined): boolean =>
      bot !== undefined &&
      bot.work !== undefined &&
      bot.work.agentId === shownWork.agentId &&
      bot.work.model === shownWork.model;
    const defaultItem: ChoiceMenuItem = {
      key: 'wse-default',
      label: botV2Strings(this.lang()).agentDefault,
      selected: active.length === 0,
      action: (): void => {
        if (!this.supportsBotWorkSpend() || !matches(this.menuBot(shown))) return;
        void this.queueBotPatch('work:effort:__default__', (bot: BotView): BotChanges | undefined => {
          if (!this.supportsBotWorkSpend() || !matches(bot) || bot.work === undefined) return undefined;
          const nextWork: BotWorkModel = { agentId: bot.work.agentId, model: bot.work.model, effort: null };
          const patch: BotChanges = { work: nextWork };
          return patch;
        });
      },
    };
    const items: ChoiceMenuItem[] = [defaultItem];
    const choices = this.workEffortChoices();
    for (let i = 0; i < choices.length; i++) {
      const choice = choices[i];
      const item: ChoiceMenuItem = {
        key: `wse-${choice.value}`,
        label: this.store.formatEffortChoiceLabel(
          this.hostId,
          this.currentWorkAgentId(),
          this.currentWorkModelId(),
          choice.value,
        ) ?? choice.name,
        selected: active === choice.value,
        action: (): void => {
          if (!this.supportsBotWorkSpend() || !matches(this.menuBot(shown))) return;
          void this.queueBotPatch(`work:effort:${choice.value}`, (bot: BotView): BotChanges | undefined => {
            if (!this.supportsBotWorkSpend() || !matches(bot) || bot.work === undefined) return undefined;
            const nextWork: BotWorkModel = {
              agentId: bot.work.agentId,
              model: bot.work.model,
              effort: choice.value,
            };
            const patch: BotChanges = { work: nextWork };
            return patch;
          });
        },
      };
      items.push(item);
    }
    return items;
  }

  @Builder
  private WorkEffortMenu() {
    ChoiceMenu({ items: this.workEffortMenuItems(), lang: this.lang() });
  }

  private grantLevelMenuItems(shown: BotView, grantId: string): ChoiceMenuItem[] {
    const active = this.grantLevelOf(grantId);
    if (this.isSshGrant(grantId)) {
      return BOT_SSH_GRANT_LEVELS.map((lvl: BotSshGrantLevel): ChoiceMenuItem => ({
        key: `gl-s-${grantId}-${lvl}`,
        label: sshLevelTitle(lvl, this.lang()),
        selected: active === lvl,
        action: (): void => {
          if (active !== lvl && this.menuGrantsCurrent(shown)) this.updateGrantSshLevelById(grantId, lvl);
        },
      }));
    }
    if (this.isPlaceGrant(grantId)) {
      return BOT_GRANT_LEVELS.map((lvl: BotGrantLevel): ChoiceMenuItem => ({
        key: `gl-l-${grantId}-${lvl}`,
        label: grantLevelTitle(lvl, this.lang()),
        selected: active === lvl,
        action: (): void => {
          if (this.menuGrantsCurrent(shown)) this.updateGrantLevelById(grantId, lvl);
        },
      }));
    }
    return [];
  }

  @Builder
  private GrantLevelMenu(shown: BotView, grantId: string) {
    Menu() {
      ChoiceMenuRows({ items: this.grantLevelMenuItems(shown, grantId), lang: this.lang() });
      MenuItemGroup() {
        MenuItem({ content: botV2Strings(this.lang()).removeAction })
          .onClick((): void => {
            if (this.menuGrantsCurrent(shown)) this.removeGrantById(grantId);
          });
      }
    }
  }

  @Builder
  private MoveHomeMenu() {
    Menu() {
      ForEach(this.otherOnlineHosts(), (h: HostSummary) => {
        MenuItem({ content: h.name })
          .onClick((): void => this.confirmMoveHome(h));
      }, (h: HostSummary): string => `mh-${h.id}`);
    }
  }

  private limitMenuItems(field: BotLimitField): ChoiceMenuItem[] {
    const shown = this.bot();
    if (shown === undefined) return [];
    const current = this.currentLimitValue(field);
    const items: ChoiceMenuItem[] = [{
      key: `lim-${field}-null`,
      label: botV2Strings(this.lang()).unlimitedLabel,
      selected: current === null,
      action: (): void => {
        if (this.menuBot(shown) !== undefined) this.setLimit(field, null);
      },
    }];
    const choices = this.limitChoices(field, current);
    for (let i = 0; i < choices.length; i++) {
      const n = choices[i];
      items.push({
        key: `lim-${field}-${n}`,
        label: this.formatLimitChoice(field, n),
        selected: current === n,
        action: (): void => {
          if (this.menuBot(shown) !== undefined) this.setLimit(field, n);
        },
      });
    }
    return items;
  }

  @Builder
  private LimitMenu(field: BotLimitField) {
    ChoiceMenu({ items: this.limitMenuItems(field), lang: this.lang() });
  }

  @Builder
  private LimitOptionRow(field: BotLimitField, label: string, hint: string) {
    Row({ space: 10 }) {
      Column({ space: 2 }) {
        Text(label)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink);
        Text(hint)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      Row({ space: 4 }) {
        Text(this.formatLimitChoice(field, this.currentLimitValue(field)))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontWeight(this.currentLimitValue(field) !== null ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(this.currentLimitValue(field) !== null ? this.palette.ink : this.palette.ink3);
        YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .enabled(this.online())
    .opacity(this.online() ? 1 : 0.45)
    .bindMenu(this.LimitMenu(field));
  }

  @Builder
  private SectionHeading(title: string, trailingAction?: string, onAction?: () => void) {
    Row({ space: 8 }) {
      Text(title)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .layoutWeight(1);
      if (trailingAction !== undefined && trailingAction.length > 0 && onAction !== undefined && this.online()) {
        Row({ space: 3 }) {
          YuyuIcon({ icon: 'plus', iconSize: 12, tint: this.palette.control });
          Text(trailingAction)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
        }
        .enabled(!this.savingGrants)
        .onClick((): void => onAction());
      }
    }
    .width('100%')
    .padding({ left: 4, right: 4, top: 8, bottom: 4 });
  }

  // MARK: Modals (Edit Identity, ROLE.md Reader/Editor, Quick Add Memory)

  @Builder
  private IdentityEditorModal() {
    if (this.identitySheetOpen) {
      Stack({ alignContent: Alignment.Bottom }) {
        Scrim({ tint: '#55000000', onBack: (): void => { if (!this.savingIdentity) this.identitySheetOpen = false; } });

        Column({ space: 12 }) {
          Column().width(36).height(4).borderRadius(2).backgroundColor(this.palette.faint).margin({ top: 10 });

          Row() {
            Text(botV2Strings(this.lang()).editIdentityTitle)
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(botV2Strings(this.lang()).close)
            .onClick((): void => { if (!this.savingIdentity) this.identitySheetOpen = false; });
          }
          .width('100%')
          .padding({ left: 18, right: 16 });

          Column({ space: 10 }) {
            TextInput({ text: this.nameDraft, placeholder: botStrings(this.lang()).namePlaceholder })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(42)
              .onChange((v: string): void => { this.nameDraft = v; });

            Row({ space: 4 }) {
              Text('@').fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink3);
              TextInput({ text: this.handleDraft, placeholder: 'handle' })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(Color.Transparent)
                .layoutWeight(1)
                .constraintSize({ minHeight: 38 })
                .padding({ top: 6, bottom: 6 })
                .onChange((v: string): void => { this.handleDraft = sanitizeBotHandleInput(v); });
            }
            .width('100%')
            .padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(11);

            if (this.handleCleared()) {
              Text(botHandleCannotBeClearedText(this.lang()))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .width('100%')
                .padding({ left: 4, right: 4 });
            }

            TextInput({ text: this.descDraft, placeholder: botStrings(this.lang()).oneLineRolePlaceholder })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(42)
              .onChange((v: string): void => { this.descDraft = v; });

            Row({ space: 10 }) {
              Button(botV2Strings(this.lang()).cancel, { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(42)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .enabled(!this.savingIdentity)
                .onClick((): void => { this.identitySheetOpen = false; });

              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.savingIdentity) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang()).save)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
              .layoutWeight(1)
              .height(42)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(12)
              .opacity(this.canSaveIdentity() ? 1 : 0.45)
              .enabled(this.canSaveIdentity())
              .onClick((): void => { void this.saveIdentity(); });
            }
            .width('100%')
            .padding({ top: 4 });
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
      .width('100%')
      .height('100%');
    }
  }

  @Builder
  private RoleEditorOverlay() {
    if (this.roleEditorOpen) {
      Column({ space: 0 }) {
        // Full-screen ROLE.md header
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink });
            BackStep({ over: false, onBack: (): void => { this.roleEditorOpen = false; } });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang()).close)
          .onClick((): void => { this.roleEditorOpen = false; });

          Text('ROLE.md')
            .fontSize(scaledFont(15.5, this.store.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);

          // Preview / Edit pill toggle
          Row({ space: 2 }) {
            Text(botV2Strings(this.lang()).previewMode)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(!this.roleEditMode ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(!this.roleEditMode ? this.palette.ink : this.palette.ink3)
              .padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .backgroundColor(!this.roleEditMode ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .onClick((): void => { this.roleEditMode = false; });
            Text(botV2Strings(this.lang()).editMode)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(this.roleEditMode ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.roleEditMode ? this.palette.ink : this.palette.ink3)
              .padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .backgroundColor(this.roleEditMode ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .enabled(this.online())
              .opacity(this.online() ? 1 : 0.45)
              .onClick((): void => {
                if (!this.online()) return;
                if (!this.roleDirty) {
                  this.roleDraft = this.currentRoleMarkdown();
                }
                this.roleEditMode = true;
              });
          }
          .padding(2.5)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10);

          if (this.roleEditMode) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 4 }) {
                if (this.savingRole) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 11, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang()).save)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .height(34)
            .padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(999)
            .enabled(this.online() && !this.savingRole)
            .onClick((): void => { void this.saveRoleMarkdown(); });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 10 })
        .alignItems(VerticalAlign.Center);

        if (this.roleEditMode) {
          Column() {
            TextArea({
              text: this.roleDraft,
              placeholder: botV2Strings(this.lang()).roleMarkdownPlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.card)
              .borderRadius(14)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%')
              .height('100%')
              .padding(14)
              .onChange((v: string): void => {
                if (v !== this.roleDraft) {
                  this.roleDraft = v;
                  this.roleDirty = true;
                }
              });
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 14, right: 14, bottom: 16 + this.bottomInset });
        } else {
          Scroll() {
            Column() {
              if (this.currentRolePreviewMarkdown().trim().length === 0) {
                Text(botV2Strings(this.lang()).roleMarkdownPlaceholder)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              } else {
                HostMarkdownText({
                  store: this.store,
                  hostId: this.hostId,
                  blocks: parseMarkdown(this.currentRolePreviewMarkdown(), { allowReplyCards: false }),
                  palette: this.palette,
                  language: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  isDark: this.isDark,
                });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 16, right: 16, top: 14, bottom: 28 + this.bottomInset })
            .backgroundColor(this.palette.card)
            .borderRadius(16)
            .border({ width: 0.5, color: this.palette.line });
          }
          .align(Alignment.Top)
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 14, right: 14, bottom: 12 })
          .scrollBar(BarState.Off);
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);
    }
  }

  @Builder
  private QuickAddMemoryModal() {
    if (this.addMemoryOpen) {
      Stack({ alignContent: Alignment.Bottom }) {
        Scrim({ tint: '#55000000', onBack: (): void => { if (!this.savingMemory) this.addMemoryOpen = false; } });

        Column({ space: 10 }) {
          Column().width(36).height(4).borderRadius(2).backgroundColor(this.palette.faint).margin({ top: 10 });

          Row() {
            Text(botV2Strings(this.lang()).addMemory)
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(botV2Strings(this.lang()).close)
            .onClick((): void => { if (!this.savingMemory) this.addMemoryOpen = false; });
          }
          .width('100%')
          .padding({ left: 18, right: 16 });

          Column({ space: 10 }) {
            TextInput({
              text: this.memDraftTitle,
              placeholder: botV2Strings(this.lang()).memoryTitlePlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(42)
              .maxLength(MEMORY_DRAFT_TITLE_CHARS)
              .onChange((v: string): void => { this.memDraftTitle = v; });

            TextInput({
              text: this.memDraftDesc,
              placeholder: botV2Strings(this.lang()).memoryDescPlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(40)
              .maxLength(MEMORY_DRAFT_DESCRIPTION_CHARS)
              .onChange((v: string): void => { this.memDraftDesc = v; });

            TextArea({
              text: this.memDraftBody,
              placeholder: botV2Strings(this.lang()).memoryBodyPlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .constraintSize({ minHeight: 96, maxHeight: 180 })
              .maxLength(MEMORY_DRAFT_BODY_CHARS)
              .onChange((v: string): void => { this.memDraftBody = v; });

            if (this.memError.length > 0) {
              Text(this.memError)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .width('100%');
            }

            Row({ space: 10 }) {
              Button(botV2Strings(this.lang()).cancel, { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(42)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .enabled(!this.savingMemory)
                .onClick((): void => { this.addMemoryOpen = false; });

              Button(botV2Strings(this.lang()).save, { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(42)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(12)
                .enabled(this.memDraftTitle.trim().length > 0 && !this.savingMemory && this.online())
                .onClick((): void => { void this.saveQuickMemory(); });
            }
            .width('100%')
            .padding({ top: 4 });
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius({ topLeft: 24, topRight: 24 })
        .border({ width: { top: 0.5 }, color: this.palette.line });
      }
      .width('100%')
      .height('100%');
    }
  }

  // MARK: Single-Page 8 Sections

  @Builder
  private IdentityCard() {
    Row({ space: 13 }) {
      Stack({ alignContent: Alignment.BottomEnd }) {
        BotAvatarView({
          avatar: this.currentBotAvatar(),
          avatarSize: 52,
          fallbackName: this.currentBotName(),
          botHostId: this.hostId,
          botId: this.botId,
          botUpdatedAt: this.bot()?.updatedAt ?? 0,
          customImageUrl: this.store.botAvatarUrl(this.hostId, this.botId),
          palette: this.palette,
          isDark: this.isDark,
          quiet: true,
          reduceMotion: this.store.reduceMotion,
        });
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'edit', iconSize: 10, tint: this.palette.onFill });
        }
        .width(20)
        .height(20)
        .borderRadius(10)
        .backgroundColor(this.palette.control)
        .opacity(this.online() ? 1 : 0.45);
      }
      .enabled(this.online())
      .onClick((): void => { if (this.online()) this.avatarPickerOpen = true; });

      Column({ space: 2 }) {
        Text(this.currentBotName())
          .fontSize(scaledFont(16.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.currentBotHandle().length > 0 ? `@${this.currentBotHandle()} · ${this.hostName()}` : this.hostName())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.currentBotDescription().length > 0) {
          Text(this.currentBotDescription())
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      .enabled(this.online())
      .onClick((): void => {
        this.syncIdentityDrafts(this.bot()!);
        this.identitySheetOpen = true;
      });

      YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint })
        .opacity(this.online() ? 1 : 0.45);
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line })
    .alignItems(VerticalAlign.Center);
  }

  // Section 1: Role (ROLE.md summary row + Bot Memory summary)
  @Builder
  private RoleSection() {
    Column({ space: 8 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpRole);

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'doc', iconSize: 15, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.palette.subtle);

          Column({ space: 2 }) {
            Row({ space: 6 }) {
              Text('ROLE.md')
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              if (botHasDeliveryRules(this.currentRoleMarkdown())) {
                Text(botV2Strings(this.lang()).deliveryRulesBadge)
                  .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(999);
              }
            }
            .alignItems(VerticalAlign.Center);

            Text(formatBotCount(
              this.currentRoleLineCount(),
              botV2Strings(this.lang()).roleLineCount,
              botV2Strings(this.lang()).roleLinesCount,
            ) +
              (this.currentRoleChangedAt() > 0
                ? ` · ${relativeTimeText(this.currentRoleChangedAt(), this.lang())}`
                : ''))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
        }
        .width('100%')
        .padding(13)
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          this.roleDraft = this.currentRoleMarkdown();
          this.roleDirty = false;
          this.roleEditMode = false;
          this.roleEditorOpen = true;
        });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 53 });

        // Bot memory compact row + quick add
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'brain',
              iconSize: 15,
              tint: this.proposals().length > 0 ? this.palette.att : this.palette.ink2,
            });
          }
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.proposals().length > 0 ? this.palette.attTint : this.palette.subtle);

          Column({ space: 1 }) {
            Text(botV2Strings(this.lang()).memorySummaryHeader)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(formatBotCount(
              Math.max(this.memoryCount, this.currentMemoryCount()),
              botV2Strings(this.lang()).memoryCount,
              botV2Strings(this.lang()).memoriesCount,
            ))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          .onClick((): void => this.onOpenPanel(this.hostId, this.botId, 'memory'));

          if (this.proposals().length > 0) {
            Text(botV2Strings(this.lang()).pendingProposalsBadge.replace('{n}', String(this.proposals().length)))
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.att)
              .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
              .backgroundColor(this.palette.attTint)
              .borderRadius(999);
          } else if (this.online()) {
            Text(botV2Strings(this.lang()).addAction)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .backgroundColor(this.palette.controlTint)
              .borderRadius(999)
              .onClick((): void => {
                this.memDraftTitle = '';
                this.memDraftDesc = '';
                this.memDraftBody = '';
                this.memError = '';
                this.addMemoryOpen = true;
              });
          }
          YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
        }
        .width('100%')
        .padding(13)
        .alignItems(VerticalAlign.Center)
        .onClick((): void => this.onOpenPanel(this.hostId, this.botId, 'memory'));
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Hidden while the computer does not offer a personal assistant.
      if (this.bot() !== undefined && this.store.hostSupportsPersonalAgent(this.hostId)) {
        Column({ space: 0 }) {
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text(this.personalCopy().settingsPersonalToggleTitle)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(this.personalCopy().settingsPersonalToggleDesc)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            HostSwitch({
              on: this.store.isPersonalBot(this.bot()!),
              usable: this.online() && !this.savingPersonal,
              tint: this.palette.control,
              label: this.personalCopy().settingsPersonalToggleTitle,
              palette: this.palette,
              language: this.lang(),
              current: (): boolean => this.store.isPersonalBot(this.bot()!),
              change: (on: boolean): Promise<void> => this.togglePersonalAssistant(this.bot()!, on),
            });
          }
          .width('100%')
          .padding(14)
          .alignItems(VerticalAlign.Center);

          if (this.store.isPersonalBot(this.bot()!)) {
            if (this.routingMode() !== undefined) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

              Row({ space: 8 }) {
                Column({ space: 2 }) {
                  Text(this.personalCopy().settingsRoutingModeTitle)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(this.routingMode() === 'confirm'
                    ? this.personalCopy().settingsRoutingModeConfirmDesc
                    : this.personalCopy().settingsRoutingModeAutoDesc)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
                Text(this.routingModeName(this.routingMode()!))
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding(14)
              .alignItems(VerticalAlign.Center)
              .enabled(this.online() && !this.savingPersonal)
              .bindMenu(this.RoutingModeMenu(this.bot()!));
            }
          } else {
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text(this.personalCopy().settingsAutoRouteTitle)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.personalCopy().settingsAutoRouteDesc)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              HostSwitch({
                on: effectiveAcceptAutoRoute(this.bot()!),
                usable: this.online() && !this.savingRouting,
                tint: this.palette.control,
                label: this.personalCopy().settingsAutoRouteTitle,
                palette: this.palette,
                language: this.lang(),
                current: (): boolean => effectiveAcceptAutoRoute(this.bot()!),
                change: (on: boolean): Promise<void> => this.saveAutoRoute(this.bot()!, on),
              });
            }
            .width('100%')
            .padding(14)
            .alignItems(VerticalAlign.Center);

            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

            Column({ space: 7 }) {
              Row({ space: 8 }) {
                Text(this.personalCopy().settingsSpecialtiesTitle)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                if (this.specialtiesDirty(this.bot()!)) {
                  Text(botV2Strings(this.lang()).save)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                    .backgroundColor(this.palette.controlTint)
                    .borderRadius(999)
                    .enabled(this.online())
                    .onClick((): void => { void this.saveSpecialties(this.bot()!); });
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              TextInput({
                text: this.specialtiesDraft,
                placeholder: this.personalCopy().settingsSpecialtiesPlaceholder,
              })
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .padding({ left: 11, right: 11, top: 9, bottom: 9 })
                .enabled(this.online() && !this.savingRouting)
                .onChange((v: string): void => { this.specialtiesDraft = v; });

              Text(this.personalCopy().settingsSpecialtiesHint)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
            }
            .width('100%')
            .padding(14)
            .alignItems(HorizontalAlign.Start);
          }
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%');
  }

  // Section 2: Model (Agent / Model / Effort + persistent Default chat level)
  @Builder
  private ModelSection() {
    Column({ space: 6 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpModel);

      Column({ space: 0 }) {
        Row({ space: 8 }) {
          Text(botV2Strings(this.lang()).agentLabel)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink);
          Text(this.store.agentNameForHost(this.hostId, this.currentAgentId()))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.End)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 13, bottom: 13 })
        .enabled(this.online())
        .opacity(this.online() ? 1 : 0.45)
        .bindMenu(this.AgentMenu);

        if (this.modelChoices().length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(8) } }) {
            Text(botV2Strings(this.lang()).modelLabel)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .flexGrow(1)
              .flexShrink(0);
            ModelNameLine({
              words: this.currentModelWords(),
              textSize: scaledFont(13.5, this.store.textSizeIndex),
              nameColor: this.palette.ink2,
              originColor: this.palette.ink3,
            }).flexShrink(1);
            YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint }).flexShrink(0);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 })
          .enabled(this.online())
          .opacity(this.online() ? 1 : 0.45)
          .bindMenu(this.ModelMenu(this.bot()!));
        }

        if (this.effortChoices().length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row({ space: 8 }) {
            Text(botV2Strings(this.lang()).effortLabel)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink);
            Text(this.currentEffortLabel())
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.End)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 })
          .enabled(this.online())
          .opacity(this.online() ? 1 : 0.45)
          .bindMenu(this.EffortMenu);
        }

        if (this.supportsBotWorkSpend()) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text(botWorkSpendCopy(this.lang()).workSectionLabel)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink);
              Text(botWorkSpendCopy(this.lang()).workSectionDesc)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            Text(this.currentWorkAgentLabel())
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.End)
              .constraintSize({ maxWidth: '45%' })
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 })
          .alignItems(VerticalAlign.Center)
          .enabled(this.online())
          .opacity(this.online() ? 1 : 0.45)
          .bindMenu(this.WorkAgentMenu);

          if (this.currentWorkModel() !== undefined && this.workModelChoices().length > 0) {
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(8) } }) {
              Text(botV2Strings(this.lang()).modelLabel)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .flexGrow(1)
                .flexShrink(0);
              ModelNameLine({
                words: this.currentWorkModelWords(),
                textSize: scaledFont(13.5, this.store.textSizeIndex),
                nameColor: this.palette.ink2,
                originColor: this.palette.ink3,
              }).flexShrink(1);
              YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint }).flexShrink(0);
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 13, bottom: 13 })
            .enabled(this.online())
            .opacity(this.online() ? 1 : 0.45)
            .bindMenu(this.WorkModelMenu(this.bot()!));
          }

          if (this.currentWorkModel() !== undefined && this.workEffortChoices().length > 0) {
            Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            Row({ space: 8 }) {
              Text(botV2Strings(this.lang()).effortLabel)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink);
              Text(this.currentWorkEffortLabel())
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .textAlign(TextAlign.End)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 13, bottom: 13 })
            .enabled(this.online())
            .opacity(this.online() ? 1 : 0.45)
            .bindMenu(this.WorkEffortMenu);
          }
        }

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text(botV2Strings(this.lang()).defaultChatLevel)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
          Row({ space: 6 }) {
            Text(chatLevelFollowAgentText(this.lang()))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.currentChatLevel() === '' ? this.palette.control : this.palette.ink2)
              .layoutWeight(1);
            if (this.currentChatLevel() === '') {
              YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
            }
          }
          .width('100%')
          .constraintSize({ minHeight: 40 })
          .accessibilitySelected(this.currentChatLevel() === '')
          .enabled(this.online() && this.currentChatLevel() !== '' && this.chatDefault() !== undefined)
          .opacity(this.currentChatLevel() !== '' && this.chatDefault() === undefined ? 0.45 : 1)
          .onClick((): void => this.confirmFullChatLevel(true));
          BotGrantLevelPicker({
            selected: this.currentChatLevel(),
            palette: this.palette,
            lang: this.lang(),
            textSizeIndex: this.store.textSizeIndex,
            dangerFull: true,
            radius: 9,
            disabled: !this.online(),
            onSelect: (lvl: BotGrantLevel): void => {
              if (!this.online()) return;
              if (lvl === 'full') {
                this.confirmFullChatLevel();
              } else {
                void this.queueBotPatch(`chatLevel:${lvl}`, (): BotChanges => ({ chatLevel: lvl }));
              }
            },
          });
        }
        .width('100%')
        .padding(14)
        .opacity(this.online() ? 1 : 0.45);
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%');
  }

  // Section 3: Access (pending grantAsks, place/SSH grants, MCP tool grants, <Bot>'s files)
  @Builder
  private AccessSection() {
    Column({ space: 8 }) {
      this.SectionHeading(
        botV2Strings(this.lang()).settingsJumpAccess,
        botV2Strings(this.lang()).addResourceTitle,
        (): void => { this.addResourceOpen = true; },
      );

      // Pending grantAsks banners
      if (this.currentGrantAsks().length > 0) {
        ForEach(this.currentGrantAsks(), (ask: BotGrantAsk) => {
          Row({ space: 10 }) {
            Column().width(8).height(8).borderRadius(4).backgroundColor(this.palette.attDot);
            Column({ space: 2 }) {
              Text(this.grantAskTitle(ask))
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(this.grantAskSubtitle(ask))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.att)
                .maxLines(ask.unregisterProjectOnly === true ? 5 : 1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            Row({ space: 3 }) {
              Text(botV2Strings(this.lang()).reviewAction)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att);
              YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.att });
            }
          }
          .width('100%')
          .padding({ left: 13, right: 13, top: 11, bottom: 11 })
          .backgroundColor(this.palette.attTint)
          .borderRadius(14)
          .border({ width: 0.5, color: this.palette.attRing })
          .onClick((): void => this.onOpenSession(`${this.hostId}/${ask.sessionId}`));
        }, (ask: BotGrantAsk): string => `ga-${ask.id}:${ask.level}:${ask.unregisterProjectOnly === true}:${ask.hostName}:${ask.projectName ?? ''}`);
      }

      // Place & SSH grants card
      if (this.currentPlaceAndSshGrants().length === 0) {
        Column({ space: 8 }) {
          Text(botV2Strings(this.lang()).noResourcesGranted)
            .id(this.rowAnchor('resources'))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(botV2Strings(this.lang()).noResourcesGrantedBody.replace('{name}', this.currentBotName()))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);
          if (this.online()) {
            Button(botV2Strings(this.lang()).addResourceTitle, { type: ButtonType.Normal })
              .height(36)
              .padding({ left: 14, right: 14 })
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(!this.savingGrants)
              .onClick((): void => { this.addResourceOpen = true; });
          }
        }
        .width('100%')
        .padding(16)
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      } else {
        Column({ space: 0 }) {
          ForEach(this.currentPlaceAndSshGrants(), (grant: BotGrant, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 40 });
            Row({ space: 10 }) {
              YuyuIcon({
                icon: grant.kind === 'ssh' ? 'terminal' : (grant.kind === 'computer' ? 'computer' : 'folder'),
                iconSize: 16,
                tint: grant.kind === 'folder' || grant.kind === 'project' ? this.palette.folder : this.palette.ink2,
              });
              Column({ space: 2 }) {
                Text(this.grantLabel(grant))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .wordBreak(WordBreak.BREAK_ALL);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Row({ space: 4 }) {
                if (grant.kind === 'ssh') {
                  BotSshLevelPill({
                    level: grant.level,
                    palette: this.palette,
                    lang: this.lang(),
                    textSizeIndex: this.store.textSizeIndex,
                  });
                } else if (grant.kind !== 'mcp_tool') {
                  BotGrantLevelPill({
                    level: grant.level,
                    palette: this.palette,
                    lang: this.lang(),
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }
                YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.faint });
              }
              .enabled(this.online() && !this.savingGrants)
              .opacity(this.online() ? 1 : 0.45)
              .bindMenu(this.GrantLevelMenu(this.bot()!, botGrantId(grant)));
            }
            .width('100%')
            .id(this.rowAnchor(`grant:${idx}:${grant.kind === 'ssh' ? 'servers' : 'projects'}`))
            .padding({ left: 13, right: 13, top: 11, bottom: 11 });
          }, (g: BotGrant, idx: number): string => `${this.hostId}/${this.botId}:${idx}:${botGrantKey(g)}`);
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }

      // Bot-scoped MCP tool grants (PR #120)
      Column({ space: 6 }) {
        Text(botV2Strings(this.lang()).mcpToolGrantsHeader)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        if (this.currentMcpToolGrants().length === 0) {
          Text(botV2Strings(this.lang()).noMcpToolGrants)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
            .padding(13)
            .backgroundColor(this.palette.card)
            .borderRadius(14)
            .border({ width: 0.5, color: this.palette.line });
        } else {
          Column({ space: 0 }) {
            ForEach(this.currentMcpToolGrants(), (grant: BotGrantMcpTool, idx: number) => {
              if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 53 });
              Row({ space: 10 }) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'mcp', iconSize: 15, tint: this.palette.iconInk });
                }
                .width(30)
                .height(30)
                .borderRadius(9)
                .backgroundColor(this.palette.subtle);

                Column({ space: 1 }) {
                  Text(displayYuyuMcpToolName(grant.server, grant.tool))
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(displayYuyuServerName(grant.server, this.lang() === 'zh-CN'))
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);

                Button(botV2Strings(this.lang()).revokeAction, { type: ButtonType.Normal })
                  .height(30)
                  .padding({ left: 10, right: 10 })
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.dangerStrong)
                  .backgroundColor(this.palette.dangerTint)
                  .borderRadius(8)
                  .enabled(this.online() && !this.savingGrants)
                  .onClick((): void => this.revokeMcpToolGrant(grant.server, grant.tool));
              }
              .width('100%')
              .padding({ left: 13, right: 13, top: 10, bottom: 10 });
            }, (g: BotGrantMcpTool, idx: number): string => `${idx}:mcp-${g.server}\0${g.tool}`);
          }
          .width('100%')
          .backgroundColor(this.palette.card)
          .borderRadius(14)
          .border({ width: 0.5, color: this.palette.line });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);

      // <Bot>'s files row
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'folder', iconSize: 15, tint: this.palette.folder });
        }
        .width(30)
        .height(30)
        .borderRadius(9)
        .backgroundColor(this.palette.subtle);

        Column({ space: 1 }) {
          Text(botV2Strings(this.lang()).filesTab)
            .id(this.rowAnchor('workspace'))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(this.spaceTotalBytes > 0
            ? `${formatBotCount(
              this.spaceFileCount,
              botV2Strings(this.lang()).fileCount,
              botV2Strings(this.lang()).filesCount,
            )} · ${byteSizeText(this.spaceTotalBytes)}`
            : botV2Strings(this.lang()).workspaceQuickSubtitle)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
      }
      .width('100%')
      .padding({ left: 13, right: 13, top: 11, bottom: 11 })
      .backgroundColor(this.palette.card)
      .borderRadius(14)
      .border({ width: 0.5, color: this.palette.line })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => this.onOpenPanel(this.hostId, this.botId, 'space'));
    }
    .width('100%');
  }

  // Section 4: Who can call it (Direct chats, Channels, Webhooks w/ PR #120 auth badges, Routines, Private & Handoffs)
  @Builder
  private WhoCanCallSection() {
    Column({ space: 8 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpWhoCanCall);

      // Direct chats
      Column({ space: 0 }) {
        Text(botV2Strings(this.lang()).directChatsHeader)
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 14, right: 14, top: 11, bottom: 6 })
          .width('100%');

        if (this.currentDirectChats().length === 0) {
          Text(botV2Strings(this.lang()).noDirectChats)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 14, right: 14, bottom: 12 })
            .width('100%');
        } else {
          ForEach(this.currentDirectChats().slice(0, 6), (chat: BotChat, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 46 });
            Row({ space: 10 }) {
              YuyuIcon({
                icon: this.isDefaultChat(chat) ? 'star-filled' : 'chat',
                iconSize: 14,
                tint: this.isDefaultChat(chat) ? this.palette.control : this.palette.ink3,
              });
              Text(this.chatTitle(chat))
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => this.onOpenChat(this.hostId, this.botId, chat.id));
          }, (chat: BotChat, idx: number): string =>
            `${idx}:dc-${chat.id}-${this.isDefaultChat(chat) ? '1' : '0'}-${this.chatTitle(chat)}`);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Installed chat channels
      Column({ space: 0 }) {
        Text(botV2Strings(this.lang()).channelsSection)
          .id(this.rowAnchor('channels'))
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 14, right: 14, top: 11, bottom: 6 })
          .width('100%');

        if (this.hostChannels().length === 0) {
          Column({ space: 7 }) {
            Text(botV2Strings(this.lang()).noChannelsInstalled)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink2);
            Text(botV2Strings(this.lang()).channelPluginMarketplaceHint)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            if (this.onOpenMarketplace !== undefined) {
              Row({ space: 5 }) {
                YuyuIcon({ icon: 'marketplace', iconSize: 13.5, tint: this.palette.control });
                Text(botStrings(this.lang()).openMarketplacePlugins)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.control });
              }
              .padding({ left: 10, right: 10, top: 6, bottom: 6 })
              .borderRadius(9)
              .backgroundColor(this.palette.controlTint)
              .onClick((): void => {
                if (this.onOpenMarketplace !== undefined) {
                  this.onOpenMarketplace(this.hostId);
                }
              });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 14, right: 14, bottom: 12 });
        } else {
          ForEach(this.hostChannels(), (ch: BotChannelView, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 58 });
            Row({ space: 10 }) {
              BotPluginIconTile({
                channel: ch,
                tileSize: 32,
                radius: 8,
                palette: this.palette,
                lang: this.lang(),
                isDark: this.isDark,
              });
              Column({ space: 1 }) {
                Text(botChannelTitle(ch, this.lang()))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.currentChannelStatus(ch))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => this.onOpenChannel(this.hostId, this.botId, ch.channelKey));
          }, (ch: BotChannelView, idx: number): string =>
            `${idx}:ch-${ch.channelKey}-${ch.state}-${this.currentChannelStatus(ch)}`);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Webhooks (PR #120 flexible auth modes)
      Column({ space: 0 }) {
        Row() {
          Text(botV2Strings(this.lang()).webhooksHeader)
            .id(this.rowAnchor('webhooks'))
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
          if (this.online() && !this.currentCollab().isPrivate) {
            Row({ space: 3 }) {
              YuyuIcon({ icon: 'plus', iconSize: 12, tint: this.palette.control });
              Text(botV2Strings(this.lang()).newWebhookAction)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
            }
            .onClick((): void => { this.newWebhookOpen = true; });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 6 });

        if (this.currentCollab().isPrivate) {
          Text(botV2Strings(this.lang()).privateNoWebhooksFooter)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 14, right: 14, bottom: 12 })
            .width('100%');
        } else if (this.currentWebhooks().length === 0) {
          Text(botV2Strings(this.lang()).noWebhooksYet)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 14, right: 14, bottom: 12 })
            .width('100%');
        } else {
          ForEach(this.currentWebhooks(), (wh: BotWebhook, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(wh.name)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(`${grantLevelShort(wh.maxLevel, this.lang())}${wh.project !== undefined ? ` · ${wh.project.name}` : ''}`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Text(wh.enabled ? botV2Strings(this.lang()).webhookEnabled : botStrings(this.lang()).paused)
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(wh.enabled ? this.palette.success : this.palette.ink3)
                .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                .backgroundColor(wh.enabled ? this.palette.successTint : this.palette.subtle)
                .borderRadius(999)
                .maxLines(1);

              Text(webhookAuthModeBadge(wh.authMode, this.lang()))
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(wh.authMode === 'none'
                  ? this.palette.warning
                  : (wh.authMode === 'token' ? this.palette.ink3 : this.palette.ink3))
                .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                .backgroundColor(wh.authMode === 'none'
                  ? this.palette.warningTint
                  : (wh.authMode === 'token' ? this.palette.subtle : this.palette.subtle))
                .borderRadius(999);

              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => this.onOpenWebhook(this.hostId, this.botId, wh.id));
          }, (wh: BotWebhook, idx: number): string =>
            `${idx}:wh-${wh.id}-${wh.enabled ? '1' : '0'}-${wh.name}-${wh.authMode}-${wh.maxLevel}-${wh.project?.name ?? ''}`);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Bot Routines
      if (this.currentBotRoutines().length > 0) {
        Column({ space: 0 }) {
          Text(botV2Strings(this.lang()).botRoutinesHeader)
            .id(this.rowAnchor('routines'))
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 14, right: 14, top: 11, bottom: 6 })
            .width('100%');

          ForEach(this.currentBotRoutines(), (routine: Routine, idx: number) => {
            if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 40 });
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'routines', iconSize: 15, tint: routine.enabled ? this.palette.ink2 : this.palette.ink3 });
              Text(routine.name)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              Text(routine.enabled ? botV2Strings(this.lang()).webhookEnabled : routineCopy(this.lang()).sectionOff)
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(routine.enabled ? this.palette.success : this.palette.ink3)
                .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                .backgroundColor(routine.enabled ? this.palette.successTint : this.palette.subtle)
                .borderRadius(999)
                .maxLines(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .onClick((): void => this.onOpenRoutine(this.hostId, routine.id));
          }, (r: Routine, idx: number): string => `${idx}:br-${r.id}-${r.enabled ? '1' : '0'}-${r.name}`);
        }
        .width('100%')
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }

      // Collaboration & Private mode card
      Column({ space: 0 }) {
        if (!this.currentCollab().isPrivate) {
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(botV2Strings(this.lang()).acceptHandoffsLabel)
                .id(this.rowAnchor('others'))
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink);
              Text(botV2Strings(this.lang()).acceptHandoffsBody)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)
            .opacity(this.online() ? 1 : 0.45);
            HostSwitch({
              on: this.currentCollab().acceptHandoffs,
              usable: this.online() && !this.store.isBotActionBusy(this.settingActionKey('collab-accept')),
              palette: this.palette,
              language: this.lang(),
              current: (): boolean => this.currentCollab().acceptHandoffs,
              change: async (v: boolean): Promise<void> => {
                await this.updateCollab(v, undefined, undefined, 'collab-accept');
              },
            });
          }
          .width('100%')
          .padding(14);

          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
        }

        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(botV2Strings(this.lang()).privateBotLabel)
              .id(this.rowAnchor('guardrails'))
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink);
            Text(botV2Strings(this.lang()).privateBotBody)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          .opacity(this.online() ? 1 : 0.45);
          HostSwitch({
            on: this.currentCollab().isPrivate,
            usable: this.online() && !this.store.isBotActionBusy(this.settingActionKey('collab-private')),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.currentCollab().isPrivate,
            change: async (v: boolean): Promise<void> => {
              await this.updateCollab(undefined, v, undefined, 'collab-private');
            },
          });
        }
        .id(this.currentCollab().isPrivate ? this.rowAnchor('others') : '')
        .width('100%')
        .padding(14);

        if (this.currentCollab().isPrivate) {
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.palette.warning });
            Text(botV2Strings(this.lang()).privateModeActiveNote)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.warning)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 14, right: 14, bottom: 12 })
          .alignItems(VerticalAlign.Top);
        }

        if (this.currentCollab().isPrivate && this.peerBots().length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Column({ space: 8 }) {
            Text(botV2Strings(this.lang()).collabAllowExceptions)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(this.peerBots(), (peer: BotView) => {
                Text(peer.name)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(this.currentCollab().exceptions.includes(peer.id) ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(this.currentCollab().exceptions.includes(peer.id) ? this.palette.primaryInk : this.palette.ink2)
                  .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                  .margin({ right: 6, bottom: 6 })
                  .backgroundColor(this.currentCollab().exceptions.includes(peer.id) ? this.palette.primaryBg : this.palette.subtle)
                  .borderRadius(999)
                  .enabled(this.online())
                  .onClick((): void => { if (this.online()) this.toggleCollabException(peer.id); });
              }, (p: BotView): string =>
                `peer-${p.id}-${p.name}-${this.currentCollab().exceptions.includes(p.id) ? '1' : '0'}`);
            }
            .width('100%')
            .enabled(this.online());
          }
          .width('100%')
          .padding(14)
          .opacity(this.online() ? 1 : 0.45);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      // Recent handoffs
      if (this.currentHandoffs().length > 0) {
        Column({ space: 8 }) {
          Text(botV2Strings(this.lang()).recentHandoffsHeader)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .width('100%');
          ForEach(this.currentHandoffs().slice(0, 10), (ho: BotHandoffView) => {
            Row({ space: 8 }) {
              Column({ space: 1 }) {
                Text(ho.title)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(1);
                Text(relativeTimeText(ho.createdAt, this.lang()))
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              Text(this.handoffStatusText(ho))
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.handoffStatusInk(ho))
                .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                .backgroundColor(this.handoffStatusTint(ho))
                .borderRadius(999)
                .maxLines(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }, (ho: BotHandoffView): string => `${ho.id}:${this.handoffStatusText(ho)}:${this.handoffStatusInk(ho)}`);
        }
        .width('100%')
        .padding(14)
        .backgroundColor(this.palette.card)
        .borderRadius(15)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%');
  }

  // Section 5: Notifications
  @Builder
  private NotificationsSection() {
    Column({ space: 6 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpNotifications);

      Column({ space: 0 }) {
        Row() {
          Text(botV2Strings(this.lang()).notifyWhenWaiting)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1)
            .opacity(this.online() ? 1 : 0.45);
          HostSwitch({
            on: this.currentNotify().waiting,
            usable: this.online() && !this.store.isBotActionBusy(this.settingActionKey('notify-waiting')),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.currentNotify().waiting,
            change: async (v: boolean): Promise<void> => {
              await this.updateNotify(v, undefined, undefined, 'notify-waiting');
            },
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row() {
          Text(botV2Strings(this.lang()).notifyWhenDone)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1)
            .opacity(this.online() ? 1 : 0.45);
          HostSwitch({
            on: this.currentNotify().done,
            usable: this.online() && !this.store.isBotActionBusy(this.settingActionKey('notify-done')),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.currentNotify().done,
            change: async (v: boolean): Promise<void> => {
              await this.updateNotify(undefined, v, undefined, 'notify-done');
            },
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row() {
          Text(botV2Strings(this.lang()).notifyWhenFailed)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1)
            .opacity(this.online() ? 1 : 0.45);
          HostSwitch({
            on: this.currentNotify().failed,
            usable: this.online() && !this.store.isBotActionBusy(this.settingActionKey('notify-failed')),
            palette: this.palette,
            language: this.lang(),
            current: (): boolean => this.currentNotify().failed,
            change: async (v: boolean): Promise<void> => {
              await this.updateNotify(undefined, undefined, v, 'notify-failed');
            },
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%');
  }

  // Section 6: Limits
  @Builder
  private LimitsSection() {
    Column({ space: 6 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpLimits);

      Column({ space: 0 }) {
        this.LimitOptionRow(
          'concurrent',
          botV2Strings(this.lang()).maxConcurrentLabel,
          botV2Strings(this.lang()).maxConcurrentHint,
        );
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
        this.LimitOptionRow(
          'daily',
          botV2Strings(this.lang()).maxDailyLabel,
          botV2Strings(this.lang()).maxDailyHint,
        );
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
        this.LimitOptionRow(
          'time',
          botV2Strings(this.lang()).timeLimitLabel,
          botV2Strings(this.lang()).timeLimitHint,
        );
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
        this.LimitOptionRow(
          'rounds',
          botV2Strings(this.lang()).unattendedRoundsLabel,
          botV2Strings(this.lang()).unattendedRoundsHint,
        );
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%');
  }

  // Section 7: Computer
  @Builder
  private ComputerSection() {
    Column({ space: 6 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpComputer);

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'computer', iconSize: 16, tint: this.palette.ink2 });
          Text(botV2Strings(this.lang()).livesOn)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink);
          Text(this.hostName())
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.End)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 });

        if (this.otherOnlineHosts().length > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'computer', iconSize: 16, tint: this.palette.control });
            Text(botV2Strings(this.lang()).moveHomeComputerAction)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.control)
              .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
          }
          .width('100%')
          .padding(14)
          .enabled(this.online() && !this.movingHome)
          .opacity(this.online() && !this.movingHome ? 1 : 0.45)
          .bindMenu(this.MoveHomeMenu);
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });
    }
    .width('100%');
  }

  // Section 8: Pause or delete
  @Builder
  private PauseOrDeleteSection() {
    Column({ space: 8 }) {
      this.SectionHeading(botV2Strings(this.lang()).settingsJumpPauseOrDelete);

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: this.currentBotPaused() ? 'play' : 'pause', iconSize: 16, tint: this.palette.ink2 });
          Text(this.currentBotPaused()
            ? botV2Strings(this.lang()).resumeNamedBot.replace('{name}', this.currentBotName())
            : botV2Strings(this.lang()).pauseNamedBot.replace('{name}', this.currentBotName()))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .enabled(this.online() && !this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.botId)))
        .opacity(this.online() && !this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.botId)) ? 1 : 0.45)
        .onClick((): void => this.toggleBotPaused());

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row({ space: 10 }) {
          YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 });
          Text(botV2Strings(this.lang()).resetDefaultChatAction)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .enabled(this.online() && !this.store.isBotActionBusy(this.settingActionKey('resetMain')))
        .opacity(this.online() && !this.store.isBotActionBusy(this.settingActionKey('resetMain')) ? 1 : 0.45)
        .onClick((): void => { if (this.online()) this.confirmResetDefaultChat(); });

        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

        Row({ space: 10 }) {
          YuyuIcon({ icon: 'download', iconSize: 16, tint: this.palette.ink2 });
          Text(this.exporting ? '...' : botV2Strings(this.lang()).exportBotZipAction)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(14)
        .enabled(this.online() && !this.exporting)
        .opacity(this.online() && !this.exporting ? 1 : 0.45)
        .onClick((): void => { void this.exportZip(); });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(15)
      .border({ width: 0.5, color: this.palette.line });

      Button(botV2Strings(this.lang()).deleteNamedBotAction.replace('{name}', this.currentBotName()), { type: ButtonType.Normal })
        .width('100%')
        .height(44)
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.dangerStrong)
        .backgroundColor(this.palette.dangerTint)
        .borderRadius(14)
        .enabled(this.online())
        .onClick((): void => { this.deleteSheetOpen = true; });
    }
    .width('100%');
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Top bar
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            Column()
              .width(38)
              .height(38)
              .borderRadius(19)
              .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                inactiveColor: this.palette.card,
              });
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .width(38)
          .height(38)
          .borderRadius(19)
          .border({ width: 0.5, color: this.glassBorder() })
          .shadow(this.glassShadow())
          .onClick((): void => this.onBack());

          Column({ space: 1 }) {
            Text(botV2Strings(this.lang()).botSettings)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (this.bot() !== undefined) {
              Text(this.bot()!.name)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 8 });

        // Pinned horizontal 8-chip quick-jump bar
        if (this.bot() !== undefined) {
          Scroll(this.pillScroller) {
            Row({ space: 6 }) {
              ForEach(SETTINGS_SECTION_KEYS, (key: BotSettingsSectionKey) => {
                Row({ space: 5 }) {
                  Text(this.sectionLabel(key))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(this.activeSection === key ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.activeSection === key ? this.palette.primaryInk : this.palette.ink2)
                    .maxLines(1);
                  if (this.sectionHasAttention(key, this.bot())) {
                    Column()
                      .width(6)
                      .height(6)
                      .borderRadius(3)
                      .backgroundColor(this.activeSection === key ? this.palette.primaryInk : this.palette.attDot);
                  }
                }
                .padding({ left: 11, right: 11, top: 6.5, bottom: 6.5 })
                .backgroundColor(this.activeSection === key ? this.palette.primaryBg : this.palette.card)
                .borderRadius(999)
                .border({ width: 0.5, color: this.activeSection === key ? this.palette.primaryBg : this.palette.line })
                .onClick((): void => this.jumpToSection(key, true));
              }, (k: BotSettingsSectionKey): string =>
                `jmp-${k}-${this.activeSection === k ? 'on' : 'off'}-${this.sectionHasAttention(k, this.bot()) ? 'att' : 'ok'}`);
            }
            .padding({ left: 14, right: 14 });
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%')
          .padding({ bottom: 8 });
        }

        if (this.bot() === undefined) {
          Column({ space: 8 }) {
            YuyuIcon({ icon: 'bot', iconSize: 36, tint: this.palette.ink3 });
            Text(botStrings(this.lang()).botNotFound)
              .fontSize(scaledFont(17, this.store.textSizeIndex))
              .fontColor(this.palette.ink);
          }
          .layoutWeight(1)
          .width('100%')
          .justifyContent(FlexAlign.Center);
        } else {
          List({ space: 12, scroller: this.listScroller }) {
            // Index 0: Identity card
            ListItem() {
              this.IdentityCard();
            }
            // Index 1: Section 1 — Role
            ListItem() {
              this.RoleSection();
            }
            // Index 2: Section 2 — Model
            ListItem() {
              this.ModelSection();
            }
            // Index 3: Section 3 — Access
            ListItem() {
              this.AccessSection();
            }
            // Index 4: Section 4 — Who can call it
            ListItem() {
              this.WhoCanCallSection();
            }
            // Index 5: Section 5 — Notifications
            ListItem() {
              this.NotificationsSection();
            }
            // Index 6: Section 6 — Limits
            ListItem() {
              this.LimitsSection();
            }
            // Index 7: Section 7 — Computer
            ListItem() {
              this.ComputerSection();
            }
            // Index 8: Section 8 — Pause or delete
            ListItem() {
              this.PauseOrDeleteSection();
            }
            // Index 9: Bottom safe-area padding
            ListItem() {
              Column().height(36 + this.bottomInset);
            }
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 14, right: 14, top: 4 })
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring)
          .id(this.rowAnchor('list'))
          .onScrollIndex((firstIndex: number): void => {
            if (firstIndex >= 1 && firstIndex <= SETTINGS_SECTION_KEYS.length) {
              const key = SETTINGS_SECTION_KEYS[firstIndex - 1];
              if (key !== this.activeSection) {
                this.activeSection = key;
              }
            }
          });
        }
      }
      .width('100%')
      .height('100%');

      if (this.avatarPickerOpen && this.bot() !== undefined) {
        BotAvatarPickerSheet({
          store: this.store,
          hostId: this.hostId,
          botId: this.botId,
          botName: this.bot()!.name,
          initialAvatar: this.bot()!.avatar,
          currentCustomImageUrl: this.store.botAvatarUrl(this.hostId, this.botId),
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.avatarPickerOpen = false; },
          onPickAvatar: (avatar: BotAvatar): void => {
            const avatarKey = `${avatar.kind}:${avatar.preset ?? ''}:${avatar.text ?? ''}:${avatar.palette ?? ''}:${avatar.file ?? ''}:${avatar.crop?.x ?? ''}:${avatar.crop?.y ?? ''}:${avatar.crop?.scale ?? ''}:${avatar.pack?.packId ?? ''}:${avatar.pack?.avatarId ?? ''}`;
            void this.queueBotPatch(`avatar:${avatarKey}`, (): BotChanges => ({ avatar }));
          },
          onPhotoUploaded: (): void => {},
        });
      }

      if (this.addResourceOpen && this.bot() !== undefined) {
        BotAddResourceSheet({
          store: this.store,
          hostId: this.hostId,
          existingGrants: this.currentAllGrants(),
          palette: this.palette,
          lang: this.lang(),
          onDismiss: (): void => { this.addResourceOpen = false; },
          onAddGrants: (added: BotGrant[]): void => this.addGrants(added),
        });
      }

      if (this.deleteSheetOpen && this.bot() !== undefined) {
        BotDeleteSheet({
          store: this.store,
          hostId: this.hostId,
          bot: this.bot()!,
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          onDismiss: (): void => { this.deleteSheetOpen = false; },
          onDeleted: (): void => this.onDeleted(),
        });
      }

      if (this.newWebhookOpen) {
        BotNewWebhookSheet({
          store: this.store,
          hostId: this.hostId,
          botId: this.botId,
          palette: this.palette,
          lang: this.lang(),
          onDismiss: (): void => { this.newWebhookOpen = false; },
          onCreated: (res: BotWebhookSecretResult): void => {
            const matched = (res.bot.webhooks ?? []).find((w: BotWebhook): boolean => w.id === res.webhookId);
            const authMode: BotWebhookAuthMode = matched?.authMode ?? 'signature';
            this.createdWebhookAuthMode = authMode;
            if (authMode === 'none' && res.secret.length === 0) {
              this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
            } else {
              this.createdWebhookSecret = res;
            }
          },
        });
      }

      if (this.createdWebhookSecret !== null) {
        BotWebhookSecretSheet({
          url: this.createdWebhookSecret.url,
          secret: this.createdWebhookSecret.secret,
          authMode: this.createdWebhookAuthMode,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onDismiss: (): void => { this.createdWebhookSecret = null; },
          onCopied: (msg: string): void => this.store.showToast(msg, '', undefined, 'copy'),
        });
      }

      this.IdentityEditorModal();
      this.QuickAddMemoryModal();
      this.RoleEditorOverlay();
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
