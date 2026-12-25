// HarmonyOS NEXT local notification controller using @kit.NotificationKit (API 23+) and
// @kit.AbilityKit WantAgent deep-link routing (g13-system, harmonyos#64).
// Features:
// - Notification permission query & prompt (requestEnableNotification)
// - Persisted per-device notification preferences (requests, turnEnded, errors, liveUpdates, showDetails)
// - Approval notifications with Deny first then Allow once (destructive/locked omits Allow once)
// - Question notifications with inline NotificationUserInput reply where supported
// - Unified waiting count synced with system app badge & grouped live summary notification
// - Deterministic WantAgent deep links parsed via ExternalNavigationPlan in EntryAbility

import { common, Want, wantAgent, WantAgent } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { preferences } from '@kit.ArkData';
import { BusinessError } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  buildNotificationDeepLinkUri,
  buildPersonalAgentNotificationSpec,
  parseHostSoundScenario,
  permissionTitle,
  resolveTurnEventSoundScenario,
  resolveWaitingItemSoundScenario,
  encodeNotificationSounds,
  NOTIFICATION_SOUND_SCENARIOS,
  notificationSoundPlan,
  notificationToneFile,
  parseNotificationSounds,
  unifiedWaitingCount,
} from '@yuyu/kit';
import type {
  NotificationDeepLinkParams,
  NotificationSoundChoice,
  NotificationSoundPlan,
  NotificationSoundScenario,
  PairingQueueNotificationSummary,
  PrimaryDeliverable,
} from '@yuyu/kit';
import { NotificationButtons, notificationPermissionOption } from './NotificationActions';
import type { NotificationApprovalPolicy } from './NotificationActions';
import type { NeedItem } from './RequestStore';
import type { AppLanguage } from '../theme/Strings';
import { systemTabletStrings, SystemTabletStrings } from '../theme/SystemTabletStrings';
import { themeSoundPlayer } from '../theme/ThemeSoundPlayer';
import { shouldRepublishNotificationForLanguage } from './LanguagePreferenceSync';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';

export const NOTIFICATION_STATE_KEY: string = 'kettu_notification_state';
export const NOTIFICATION_INLINE_REPLY_KEY: string = 'kettuReplyText';

const PREFS_NAME: string = 'kettu-notifications';
const KEY_REQUESTS: string = 'notifRequests';
const KEY_TURN_ENDED: string = 'notifTurnEnded';
const KEY_ERRORS: string = 'notifErrors';
const KEY_LIVE_UPDATES: string = 'notifLiveUpdates';
const KEY_SOUNDS: string = 'notifSounds';
/** How long a tone waits for the notification of the same news, which then brings the sound itself. */
const TONE_WAIT_MS: number = 800;
const KEY_SHOW_DETAILS: string = 'notifShowDetails';
const KEY_REQUIRE_AUTH_ALLOW: string = 'notifRequireAuthAllow';
const KEY_REQUESTED_ONCE: string = 'notifRequestedOnce';

const GROUP_WAITING: string = 'kettu.waiting';
const GROUP_EVENTS: string = 'kettu.events';
const SUMMARY_NOTIFICATION_ID: number = 900001;
const PAIRING_NOTIFICATION_ID: number = 900002;
const DYNAMIC_ID_MIN: number = 100000;
const DYNAMIC_ID_SPAN: number = 700000;
const BUNDLE_NAME: string = 'com.anzhiyu.yuyucode.harmonyos';
const ABILITY_NAME: string = 'EntryAbility';
const LOG_DOMAIN: number = 0x0000;
const LOG_TAG: string = 'YuyuNotifs';

export interface LocalNotificationPrefs extends NotificationApprovalPolicy {
  requests: boolean;
  turnEnded: boolean;
  errors: boolean;
  liveUpdates: boolean;
}

export interface NotificationSnapshot {
  loaded: boolean;
  enabled: boolean;
  permissionRequested: boolean;
  activeWaitingCount: number;
  prefs: LocalNotificationPrefs;
  rev: number;
}

export interface TurnEventNoticeInput {
  hostId: string;
  botHomeHostId?: string | null;
  hostName: string;
  sessionId: string;
  sessionTitle: string;
  agentName?: string;
  summaryText: string;
  isError: boolean;
  isRoutine?: boolean;
  isSubtask?: boolean;
  isBot?: boolean;
  botId?: string;
  chatId?: string;
  botName?: string;
  requestId?: string;
  deliverableCount?: number;
  primaryDeliverable?: PrimaryDeliverable;
  supportsPersonalAgent?: boolean;
  sessionOrigin?: string;
  parentId?: string;
  soundScenario?: NotificationSoundScenario;
  routineId?: string;
}

export function defaultLocalNotificationPrefs(): LocalNotificationPrefs {
  return {
    requests: true,
    turnEnded: true,
    errors: true,
    liveUpdates: true,
    showDetails: true,
    requireAuthBeforeAllow: false,
  };
}

export function emptyNotificationSnapshot(): NotificationSnapshot {
  return {
    loaded: false,
    enabled: false,
    permissionRequested: false,
    activeWaitingCount: 0,
    prefs: defaultLocalNotificationPrefs(),
    rev: 0,
  };
}

/** Deterministic positive 32-bit notification ID from a stable request/session key. */
export function stableNotificationId(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = hash >>> 0;
  return DYNAMIC_ID_MIN + (positive % DYNAMIC_ID_SPAN);
}

class NotificationController {
  readonly buttons: NotificationButtons = new NotificationButtons();
  private context: common.UIAbilityContext | undefined;
  private prefsStore: preferences.Preferences | undefined;
  private prefs: LocalNotificationPrefs = defaultLocalNotificationPrefs();
  private sounds: Map<NotificationSoundScenario, NotificationSoundChoice> = new Map();
  private soundedAt: Map<NotificationSoundScenario, number> = new Map();
  private loaded: boolean = false;
  private enabled: boolean = false;
  private permissionRequested: boolean = false;
  private activeWaitingCount: number = 0;
  private rev: number = 0;
  private publishedWaitingIds: Map<string, number> = new Map();
  private publishedSessionKeys: Map<string, Set<string>> = new Map();
  private summaryPublished: boolean = false;
  private lastPairingCardKey: string = '';
  private lastPublishedLanguage: AppLanguage | null = null;
  private lastPairingLanguage: AppLanguage | null = null;

  initialize(context: common.UIAbilityContext): void {
    this.context = context;
    try {
      this.prefsStore = preferences.getPreferencesSync(context, { name: PREFS_NAME });
    } catch {
      this.prefsStore = undefined;
    }
    this.prefs = this.readPrefs();
    this.sounds = parseNotificationSounds(this.readText(KEY_SOUNDS), NOTIFICATION_SOUND_SCENARIOS);
    this.permissionRequested = this.readBoolean(KEY_REQUESTED_ONCE, false);
    this.loaded = true;
    this.syncEnabledSync();
    this.publishState();
    void this.ensureSlots();
  }

  snapshot(): NotificationSnapshot {
    return {
      loaded: this.loaded,
      enabled: this.enabled,
      permissionRequested: this.permissionRequested,
      activeWaitingCount: this.activeWaitingCount,
      prefs: {
        requests: this.prefs.requests,
        turnEnded: this.prefs.turnEnded,
        errors: this.prefs.errors,
        liveUpdates: this.prefs.liveUpdates,
        showDetails: this.prefs.showDetails,
        requireAuthBeforeAllow: this.prefs.requireAuthBeforeAllow,
      },
      rev: this.rev,
    };
  }

  async refreshPermission(): Promise<boolean> {
    if (!canIUse('SystemCapability.Notification.Notification')) {
      this.enabled = false;
      this.publishState();
      return false;
    }
    try {
      const granted = await notificationManager.isNotificationEnabled();
      if (granted !== this.enabled) {
        this.enabled = granted;
        this.publishState();
      }
      return granted;
    } catch {
      this.syncEnabledSync();
      return this.enabled;
    }
  }

  /** Requests HarmonyOS system notification permission; resolves to final enabled status. */
  async requestPermission(contextOverride?: common.UIAbilityContext): Promise<boolean> {
    if (!canIUse('SystemCapability.Notification.Notification')) {
      this.enabled = false;
      this.publishState();
      return false;
    }
    const targetContext = contextOverride ?? this.context;
    this.permissionRequested = true;
    this.writePref(KEY_REQUESTED_ONCE, true);
    try {
      if (targetContext !== undefined) {
        await notificationManager.requestEnableNotification(targetContext);
      } else {
        await notificationManager.requestEnableNotification();
      }
      this.enabled = true;
      await this.ensureSlots();
    } catch (err) {
      const biz = err as BusinessError;
      // 1600004 = user denied, 1600013 = already enabled on some builds; re-check authoritative state.
      hilog.info(LOG_DOMAIN, LOG_TAG, 'requestEnableNotification ended code %{public}d', biz.code ?? 0);
      await this.refreshPermission();
    }
    this.publishState();
    return this.enabled;
  }

  setRequestsEnabled(on: boolean): void {
    const next = this.clonePrefs();
    next.requests = on;
    this.updatePrefs(next);
  }

  setTurnEndedEnabled(on: boolean): void {
    const next = this.clonePrefs();
    next.turnEnded = on;
    this.updatePrefs(next);
  }

  setErrorsEnabled(on: boolean): void {
    const next = this.clonePrefs();
    next.errors = on;
    this.updatePrefs(next);
  }

  setLiveUpdatesEnabled(on: boolean): void {
    const next = this.clonePrefs();
    next.liveUpdates = on;
    this.updatePrefs(next);
    if (!on && this.summaryPublished) {
      void this.cancelById(SUMMARY_NOTIFICATION_ID);
      this.summaryPublished = false;
    }
  }

  setShowDetails(on: boolean): void {
    const next = this.clonePrefs();
    next.showDetails = on;
    this.updatePrefs(next);
  }

  setRequireAuthBeforeAllow(on: boolean): void {
    const next = this.clonePrefs();
    next.requireAuthBeforeAllow = on;
    this.updatePrefs(next);
  }

  /**
   * Reconciles active waiting NeedItems and pending pairing requests against HarmonyOS
   * local notifications and app icon badge count.
   * - Publishes new approval/question notifications (Deny first, then Allow once; inline reply on questions)
   * - Withdraws resolved notifications immediately
   * - Updates unified waiting count badge & live summary notification
   */
  async syncWaitingItems(
    items: NeedItem[],
    pendingPairingCount: number,
    isForeground: boolean,
    language: AppLanguage,
    activeSessionId: string | null = null,
  ): Promise<void> {
    const totalWaiting = unifiedWaitingCount(items.length, pendingPairingCount);
    if (totalWaiting !== this.activeWaitingCount) {
      this.activeWaitingCount = totalWaiting;
      this.publishState();
    }

    if (!canIUse('SystemCapability.Notification.Notification')) {
      return;
    }

    void this.syncBadgeNumber(totalWaiting);

    const activeKeys = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      activeKeys.add(items[i].id);
    }

    // Withdraw any notifications whose waiting request was already answered or dismissed.
    const existingEntries = Array.from(this.publishedWaitingIds.entries());
    for (let i = 0; i < existingEntries.length; i++) {
      const key = existingEntries[i][0];
      const notifId = existingEntries[i][1];
      if (!activeKeys.has(key)) {
        this.publishedWaitingIds.delete(key);
        this.untrackSessionNotification(key);
        await this.cancelById(notifId);
      }
    }

    if (!this.enabled) {
      return;
    }

    const copy = systemTabletStrings(language);
    const languageChanged = shouldRepublishNotificationForLanguage(this.lastPublishedLanguage, language);

    if (this.prefs.requests) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const alreadyPublished = this.publishedWaitingIds.has(item.id);
        if (alreadyPublished && !languageChanged) {
          continue;
        }
        // Skip local alert while the user is actively viewing this exact session in the foreground.
        if (isForeground && activeSessionId !== null && item.sessionId === activeSessionId) {
          continue;
        }
        await this.publishWaitingItem(item, language, copy, alreadyPublished);
      }
    }
    this.lastPublishedLanguage = language;

    // Live summary notification groups waiting counts in the shade when >= 2 items wait (or liveUpdates enabled).
    if (this.prefs.liveUpdates && totalWaiting > 0 && !isForeground) {
      await this.publishWaitingSummary(items, totalWaiting, copy);
    } else if (this.summaryPublished && (totalWaiting === 0 || isForeground || !this.prefs.liveUpdates)) {
      this.summaryPublished = false;
      await this.cancelById(SUMMARY_NOTIFICATION_ID);
    }
  }

  /** Publishes a local notification when a turn finishes or errors while the user isn't watching. */
  async publishTurnEvent(input: TurnEventNoticeInput, language: AppLanguage): Promise<void> {
    if (!this.enabled || !canIUse('SystemCapability.Notification.Notification')) {
      return;
    }
    if (input.isError && !this.prefs.errors) {
      return;
    }
    if (!input.isError && !this.prefs.turnEnded) {
      return;
    }
    const copy = systemTabletStrings(language);
    // A Bot's plain reply in its chat is a turn like any other.
    const isPersonalAgentCompletion = input.isBot === true &&
      input.supportsPersonalAgent === true && input.requestId !== undefined;
    const notifId = stableNotificationId(isPersonalAgentCompletion
      ? `bot-done:${input.botHomeHostId ?? input.hostId}:${input.requestId}:${input.isError ? 'err' : 'done'}`
      : `turn:${input.hostId}:${input.sessionId}:${input.isError ? 'err' : 'done'}`);

    let title: string;
    let body: string;
    let meta: string;
    let tapAgent: WantAgent | undefined;
    const buttons: notificationManager.NotificationActionButton[] = [];

    if (isPersonalAgentCompletion) {
      const paCopy = personalAgentCopy(language);
      const spec = buildPersonalAgentNotificationSpec(
        {
          hostId: input.hostId,
          botHomeHostId: input.botHomeHostId,
          hostName: input.hostName,
          sessionId: input.sessionId,
          sessionTitle: input.sessionTitle,
          botId: input.botId,
          chatId: input.chatId,
          botName: input.botName,
          requestId: input.requestId,
          summaryText: input.summaryText,
          isError: input.isError,
          deliverableCount: input.deliverableCount,
          primaryDeliverable: input.primaryDeliverable,
          supportsPersonalAgent: true,
        },
        this.prefs.showDetails,
        language === 'zh-CN',
        notifId,
      );
      title = spec.title;
      body = spec.body;
      meta = spec.meta;
      tapAgent = await this.createWantAgent(spec.primaryLink, 0);
      const artifactAgent = spec.artifactLink !== undefined
        ? await this.createWantAgent(spec.artifactLink, 1) : undefined;
      if (artifactAgent !== undefined) {
        buttons.push({ title: paCopy.notifViewArtifactAction, wantAgent: artifactAgent });
      } else if (tapAgent !== undefined) {
        buttons.push({ title: copy.notifActionOpen, wantAgent: tapAgent });
      }
      if (input.sessionId.length > 0) {
        const muteAgent = await this.createWantAgent({
          kind: 'notification_action',
          action: 'mute',
          hostId: input.hostId,
          sessionId: input.sessionId,
          notificationId: notifId,
        }, 2);
        if (muteAgent !== undefined) {
          buttons.push({ title: copy.notifActionMute, wantAgent: muteAgent });
        }
      }
    } else {
      title = this.prefs.showDetails
        ? (input.sessionTitle.length > 0 ? input.sessionTitle : input.hostName)
        : input.hostName;
      const prefix = input.isError
        ? copy.notifError
        : (input.isRoutine === true ? copy.notifRoutineFinished : copy.notifTurnFinished);
      meta = input.agentName !== undefined && input.agentName.length > 0
        ? `${prefix} · ${input.hostName} · ${input.agentName}`
        : `${prefix} · ${input.hostName}`;
      body = this.prefs.showDetails
        ? (input.summaryText.length > 0 ? input.summaryText : meta)
        : copy.notifHiddenBody;

      const openLink: NotificationDeepLinkParams = input.isRoutine === true
        ? { kind: 'routine', hostId: input.hostId, routineId: input.routineId, sessionId: input.sessionId, notificationId: notifId }
        : { kind: 'session', hostId: input.hostId, sessionId: input.sessionId, notificationId: notifId };
      tapAgent = await this.createWantAgent(openLink);
      if (tapAgent !== undefined) {
        buttons.push({ title: copy.notifActionOpen, wantAgent: tapAgent });
      }
      const muteAgent = await this.createWantAgent({
        kind: 'notification_action',
        action: 'mute',
        hostId: input.hostId,
        sessionId: input.sessionId,
        notificationId: notifId,
      }, 1);
      if (muteAgent !== undefined) {
        buttons.push({ title: copy.notifActionMute, wantAgent: muteAgent });
      }
    }

    const request: notificationManager.NotificationRequest = {
      id: notifId,
      notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      groupName: GROUP_EVENTS,
      tapDismissed: true,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title,
          text: body,
          additionalText: meta,
        },
      },
      wantAgent: tapAgent,
      actionButtons: buttons.length > 0 ? buttons : undefined,
    };
    const scenario = resolveTurnEventSoundScenario({
      isError: input.isError,
      isSubtask: input.isSubtask,
      isRoutine: input.isRoutine,
      isBot: input.isBot,
      sessionOrigin: input.sessionOrigin,
      parentId: input.parentId,
      soundScenario: input.soundScenario,
    });
    await this.publishWithSound(request, scenario, false);
  }

  soundChoice(scenario: NotificationSoundScenario): NotificationSoundChoice {
    return this.sounds.get(scenario) ?? 'auto';
  }

  setSoundChoice(scenario: NotificationSoundScenario, choice: NotificationSoundChoice): void {
    const next: Map<NotificationSoundScenario, NotificationSoundChoice> = new Map();
    this.sounds.forEach((value: NotificationSoundChoice, key: NotificationSoundScenario): void => {
      next.set(key, value);
    });
    next.set(scenario, choice);
    this.sounds = next;
    this.writeText(KEY_SOUNDS, encodeNotificationSounds(next));
    this.publishState();
  }

  private soundPlan(scenario: NotificationSoundScenario): NotificationSoundPlan {
    return notificationSoundPlan(this.soundChoice(scenario), themeSoundPlayer.hasSound(scenario));
  }

  /** Plays what is chosen for news from a computer. The system's own sound comes only with a notification. */
  private playSound(scenario: NotificationSoundScenario): void {
    const plan = this.soundPlan(scenario);
    if (plan.source === 'theme') {
      void themeSoundPlayer.playScenario(scenario);
    } else if (plan.source === 'app' && !plan.silent) {
      const heard = Date.now();
      setTimeout((): void => {
        if (this.context === undefined || (this.soundedAt.get(scenario) ?? 0) >= heard - TONE_WAIT_MS) return;
        void themeSoundPlayer.playAppTone(this.context, plan.file);
      }, TONE_WAIT_MS);
    }
  }

  /** Plays the choice for `scenario` at once, for the settings page. */
  previewSound(scenario: NotificationSoundScenario): void {
    const plan = this.soundPlan(scenario);
    if (plan.source === 'theme') {
      void themeSoundPlayer.playScenario(scenario);
    } else if (plan.source === 'app' && !plan.silent && this.context !== undefined) {
      void themeSoundPlayer.playAppTone(this.context, plan.file);
    }
  }

  /** Publishes with the sound chosen for `scenario`; the system plays the app's tone, or its own without one. */
  private async publishWithSound(
    request: notificationManager.NotificationRequest,
    scenario: NotificationSoundScenario,
    silent: boolean,
  ): Promise<boolean> {
    const plan = this.soundPlan(scenario);
    if (plan.source === 'app') {
      request.sound = plan.file;
      if (await this.publishRequest(request, true)) {
        if (!silent) this.soundedAt.set(scenario, Date.now());
        return true;
      }
      // A device that refuses the tone still shows the notification.
      request.sound = undefined;
    }
    const ok = await this.publishRequest(request);
    if (ok && !silent && plan.source === 'theme') void themeSoundPlayer.playScenario(scenario);
    return ok;
  }

  /** Handles live `host:sound` and `host:attention` events across all 5 notification sound scenarios. */
  handleHostSoundEvent(eventType: string, raw: Object | null | undefined): boolean {
    const scenario = parseHostSoundScenario(eventType, raw);
    if (scenario === null) return false;
    if (scenario === 'approval' && !this.prefs.requests) return false;
    if (scenario === 'error' && !this.prefs.errors) return false;
    if ((scenario === 'turnEnded' || scenario === 'subtask' || scenario === 'bot') && !this.prefs.turnEnded) {
      return false;
    }
    this.playSound(scenario);
    return true;
  }

  /** Publishes or withdraws the local notification for incoming remote device pairing requests. */
  async syncPairingRequestNotification(
    summary: PairingQueueNotificationSummary | null,
    isForeground: boolean,
    language: AppLanguage,
  ): Promise<void> {
    if (!canIUse('SystemCapability.Notification.Notification')) {
      return;
    }
    if (summary === null || isForeground || !this.enabled || !this.prefs.requests) {
      if (this.lastPairingCardKey.length > 0) {
        this.lastPairingCardKey = '';
        this.lastPairingLanguage = null;
        await this.cancelById(PAIRING_NOTIFICATION_ID);
      }
      return;
    }
    const sameCard = summary.cardKey === this.lastPairingCardKey;
    if (sameCard && !shouldRepublishNotificationForLanguage(this.lastPairingLanguage, language)) {
      return;
    }
    this.lastPairingCardKey = summary.cardKey;
    this.lastPairingLanguage = language;
    const copy = systemTabletStrings(language);
    const codeText = summary.code !== null ? summary.code : '------';
    const body = this.prefs.showDetails
      ? copy.notifPairingBody.replace('{device}', summary.deviceName).replace('{code}', codeText)
      : copy.notifHiddenBody;
    const tapAgent = await this.createWantAgent({
      kind: 'pairing_requests',
      notificationId: PAIRING_NOTIFICATION_ID,
    });
    const request: notificationManager.NotificationRequest = {
      id: PAIRING_NOTIFICATION_ID,
      notificationSlotType: notificationManager.SlotType.SOCIAL_COMMUNICATION,
      groupName: GROUP_WAITING,
      isAlertOnce: sameCard,
      tapDismissed: true,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title: copy.notifPairingRequest,
          text: body,
          additionalText: summary.primaryHostName,
        },
      },
      wantAgent: tapAgent,
    };
    await this.publishRequest(request);
  }

  /** Cancels any active notifications associated with a session (e.g. when opened or answered). */
  async cancelForSession(sessionId: string): Promise<void> {
    const keys = this.publishedSessionKeys.get(sessionId);
    if (keys === undefined) {
      return;
    }
    const list = Array.from(keys);
    this.publishedSessionKeys.delete(sessionId);
    for (let i = 0; i < list.length; i++) {
      const id = this.publishedWaitingIds.get(list[i]);
      if (id !== undefined) {
        this.publishedWaitingIds.delete(list[i]);
        await this.cancelById(id);
      }
    }
  }

  async cancelNotificationId(id: number): Promise<void> {
    await this.cancelById(id);
  }

  async cancelAll(): Promise<void> {
    this.buttons.clear();
    this.publishedWaitingIds.clear();
    this.publishedSessionKeys.clear();
    this.summaryPublished = false;
    this.lastPairingCardKey = '';
    this.lastPublishedLanguage = null;
    this.lastPairingLanguage = null;
    if (!canIUse('SystemCapability.Notification.Notification')) {
      return;
    }
    try {
      await notificationManager.cancelAll();
      await this.syncBadgeNumber(0);
    } catch {
      // Ignore cancellation errors if notifications are unavailable.
    }
  }

  // ---------- Private Helpers ----------

  private async publishWaitingItem(
    item: NeedItem,
    language: AppLanguage,
    copy: SystemTabletStrings,
    silent: boolean = false,
  ): Promise<void> {
    const notifId = stableNotificationId(`need:${item.id}`);
    const openReq = item.request?.asks ?? item.request;
    const permission = openReq?.entry?.permission;
    const question = openReq?.entry?.question;
    const isPermission = openReq?.kind === 'permission' && permission !== undefined;
    const isQuestion = openReq?.kind === 'questions' && question !== undefined;
    const isSecretQuestion = isQuestion && question !== undefined && question.secret === true;

    const showDetails = this.prefs.showDetails;
    const title = showDetails ? item.title : item.hostName;
    const kindTag = isQuestion ? copy.notifQuestion : copy.notifNeedsApproval;
    const subMeta = `${kindTag} · ${item.hostName}`;

    let bodyText = copy.notifHiddenBody;
    let expandedText = copy.notifHiddenBody;
    if (showDetails) {
      if (isPermission && permission !== undefined) {
        const cmd = (permission.toolKind === 'execute' ? permission.command ?? '' : permission.summary).trim();
        bodyText = cmd.length > 0 ? copy.notifWantsToRun.replace('{cmd}', cmd) : permissionTitle(permission, language);
        expandedText = permission.description !== undefined && permission.description.length > 0
          ? `${bodyText}\n${permission.description}`
          : bodyText;
      } else if (isQuestion && question !== undefined) {
        const prompt = question.prompt.trim();
        bodyText = prompt.length > 0 ? copy.notifAsksPrefix.replace('{q}', prompt) : copy.notifQuestion;
        if (question.choices.length > 0 && !isSecretQuestion) {
          const numbered: string[] = [];
          const count = Math.min(question.choices.length, 3);
          for (let idx = 0; idx < count; idx++) {
            numbered.push(`${idx + 1}. ${question.choices[idx].label}`);
          }
          expandedText = `${bodyText}\n${numbered.join('  ')}`;
        } else {
          expandedText = bodyText;
        }
      } else {
        bodyText = `${kindTag} · ${item.hostName}`;
        expandedText = bodyText;
      }
    }

    const tapParams = this.deepLinkForNeedItem(item, notifId);
    const tapAgent = await this.createWantAgent(tapParams);
    const actionButtons: notificationManager.NotificationActionButton[] = [];

    if (isPermission && permission !== undefined) {
      // System order per g13-system & harmonyos#64: Deny FIRST, then Allow once.
      if (notificationPermissionOption(permission, 'deny', this.prefs) !== undefined) {
        const denyAgent = await this.createWantAgent({
          kind: 'notification_action',
          action: 'deny',
          hostId: item.hostId,
          sessionId: item.sessionId,
          requestId: permission.requestId,
          notificationId: notifId,
        }, 1);
        if (denyAgent !== undefined) {
          actionButtons.push({ title: copy.notifActionDeny, wantAgent: denyAgent });
        }
      }

      // Destructive commands, redacted notifications, or auth-before-allow omit Allow once.
      if (notificationPermissionOption(permission, 'allow', this.prefs) !== undefined) {
        const allowAgent = await this.createWantAgent({
          kind: 'notification_action',
          action: 'allow',
          hostId: item.hostId,
          sessionId: item.sessionId,
          requestId: permission.requestId,
          notificationId: notifId,
        }, 2);
        if (allowAgent !== undefined) {
          actionButtons.push({ title: copy.notifActionAllowOnce, wantAgent: allowAgent });
        }
      } else if (tapAgent !== undefined) {
        actionButtons.push({ title: copy.notifActionOpen, wantAgent: tapAgent });
      }
    } else if (isQuestion && question !== undefined) {
      const canInlineReply = showDetails &&
        !isSecretQuestion &&
        !question.multiSelect &&
        (question.prompts === undefined || question.prompts.length <= 1);
      if (canInlineReply) {
        // Inline reply uses HarmonyOS NotificationUserInput (API 23+); requires no unlock like Deny.
        const replyAgent = await this.createWantAgent({
          kind: 'notification_action',
          action: 'reply',
          hostId: item.hostId,
          sessionId: item.sessionId,
          requestId: question.requestId,
          notificationId: notifId,
        }, 3);
        if (replyAgent !== undefined) {
          const userInput: notificationManager.NotificationUserInput = {
            inputKey: NOTIFICATION_INLINE_REPLY_KEY,
          };
          actionButtons.push({
            title: copy.notifActionReply,
            wantAgent: replyAgent,
            userInput,
          });
        }
        // Offer up to 2 short option buttons alongside Reply when concise choices exist.
        const quickChoices = Math.min(question.choices.length, 2);
        for (let c = 0; c < quickChoices && actionButtons.length < 3; c++) {
          const choiceLabel = question.choices[c].label.trim();
          if (choiceLabel.length === 0 || choiceLabel.length > 24) continue;
          const choiceAgent = await this.createWantAgent({
            kind: 'notification_action',
            action: 'reply',
            hostId: item.hostId,
            sessionId: item.sessionId,
            requestId: question.requestId,
            optionIndex: c,
            notificationId: notifId,
          }, 4 + c);
          if (choiceAgent !== undefined) {
            actionButtons.push({ title: choiceLabel, wantAgent: choiceAgent });
          }
        }
      } else if (tapAgent !== undefined) {
        actionButtons.push({ title: copy.notifActionOpen, wantAgent: tapAgent });
      }
    } else if (tapAgent !== undefined) {
      actionButtons.push({ title: copy.notifActionOpen, wantAgent: tapAgent });
    }

    const useLongText = expandedText.length > bodyText.length || bodyText.length > 72;
    const content: notificationManager.NotificationContent = useLongText
      ? {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_LONG_TEXT,
        longText: {
          title,
          text: bodyText,
          additionalText: subMeta,
          longText: expandedText,
          briefText: subMeta,
          expandedTitle: title,
        },
      }
      : {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title,
          text: bodyText,
          additionalText: subMeta,
        },
      };

    const request: notificationManager.NotificationRequest = {
      id: notifId,
      notificationSlotType: notificationManager.SlotType.SOCIAL_COMMUNICATION,
      groupName: GROUP_WAITING,
      isAlertOnce: silent,
      tapDismissed: true,
      badgeNumber: 1,
      content,
      wantAgent: tapAgent,
      actionButtons: actionButtons.length > 0 ? actionButtons : undefined,
    };

    const scenario = resolveWaitingItemSoundScenario(item.kind, item.session?.origin);
    const ok = await this.publishWithSound(request, scenario, silent);
    if (ok) {
      this.publishedWaitingIds.set(item.id, notifId);
      if (item.sessionId !== undefined && item.sessionId.length > 0) {
        let set = this.publishedSessionKeys.get(item.sessionId);
        if (set === undefined) {
          set = new Set<string>();
          this.publishedSessionKeys.set(item.sessionId, set);
        }
        set.add(item.id);
      }
    }
  }

  private async publishWaitingSummary(
    items: NeedItem[],
    totalWaiting: number,
    copy: SystemTabletStrings,
  ): Promise<void> {
    const title = copy.notifNeedYouCount.replace('{n}', String(totalWaiting));
    let body = copy.notifHiddenSummary.replace('{n}', String(totalWaiting));
    if (this.prefs.showDetails && items.length > 0) {
      const first = items[0];
      const asked = (first.request?.asks ?? first.request)?.entry;
      const permCmd = asked?.permission?.command ?? asked?.question?.prompt ?? '';
      body = permCmd.length > 0 ? `${first.title} · ${permCmd}` : `${first.title} · ${first.hostName}`;
    }
    const overviewAgent = await this.createWantAgent({
      kind: 'overview',
      notificationId: SUMMARY_NOTIFICATION_ID,
    });
    const buttons: notificationManager.NotificationActionButton[] = [];
    if (overviewAgent !== undefined) {
      buttons.push({ title: copy.notifActionViewAll, wantAgent: overviewAgent });
    }
    const request: notificationManager.NotificationRequest = {
      id: SUMMARY_NOTIFICATION_ID,
      notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      groupName: GROUP_WAITING,
      isAlertOnce: true,
      tapDismissed: true,
      badgeNumber: totalWaiting,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title,
          text: body,
          additionalText: title,
        },
      },
      wantAgent: overviewAgent,
      actionButtons: buttons.length > 0 ? buttons : undefined,
    };
    // Each request rings with its own tone, or not at all; the system's sound here would be heard over it.
    if (this.soundPlan('approval').source === 'app') request.sound = notificationToneFile('none');
    const ok = await this.publishRequest(request);
    if (ok) {
      this.summaryPublished = true;
    }
  }

  private deepLinkForNeedItem(item: NeedItem, notifId: number): NotificationDeepLinkParams {
    if (item.kind === 'task' && item.task !== undefined) {
      return { kind: 'task', hostId: item.hostId, taskId: item.task.id, notificationId: notifId };
    }
    if (item.kind === 'routine_run') {
      return {
        kind: 'routine',
        hostId: item.hostId,
        routineId: item.routine?.id,
        sessionId: item.sessionId,
        notificationId: notifId,
      };
    }
    if (item.kind === 'bot_work' && item.sessionId === undefined && item.botId !== undefined) {
      return {
        kind: 'bot',
        hostId: item.botHomeHostId ?? item.hostId,
        botId: item.botId,
        notificationId: notifId,
      };
    }
    if (item.sessionId !== undefined && item.sessionId.length > 0) {
      return {
        kind: 'session',
        hostId: item.hostId,
        sessionId: item.sessionId,
        entryId: item.request?.entryId,
        notificationId: notifId,
      };
    }
    return { kind: 'overview', notificationId: notifId };
  }

  private async createWantAgent(
    params: NotificationDeepLinkParams,
    buttonIndex: number = 0,
  ): Promise<WantAgent | undefined> {
    try {
      const targetWant: Want = {
        bundleName: this.context?.abilityInfo?.bundleName ?? BUNDLE_NAME,
        abilityName: ABILITY_NAME,
      };
      if (params.kind === 'notification_action') {
        targetWant.parameters = this.buttons.register(util.generateRandomUUID(), params);
      } else {
        targetWant.uri = buildNotificationDeepLinkUri(params);
      }
      // Parameter-only buttons need distinct WantAgents even for adjacent notification IDs.
      const requestCode = (params.notificationId ?? 0) * 10 + buttonIndex;
      const info: wantAgent.WantAgentInfo = {
        wants: [targetWant],
        actionType: wantAgent.OperationType.START_ABILITY,
        requestCode,
        actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
      };
      return await wantAgent.getWantAgent(info);
    } catch (err) {
      const biz = err as BusinessError;
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'getWantAgent failed code %{public}d', biz.code ?? 0);
      return undefined;
    }
  }

  /** Its buttons stop working once it could not be shown, unless it is about to be published again. */
  private async publishRequest(
    request: notificationManager.NotificationRequest,
    willRetry: boolean = false,
  ): Promise<boolean> {
    try {
      await notificationManager.publish(request);
      return true;
    } catch (err) {
      const biz = err as BusinessError;
      if (request.id !== undefined && !willRetry) this.buttons.cancel(request.id);
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'publish notification %{public}d failed code %{public}d',
        request.id ?? 0, biz.code ?? 0);
      return false;
    }
  }

  private async cancelById(id: number): Promise<void> {
    this.buttons.cancel(id);
    try {
      await notificationManager.cancel(id);
    } catch {
      // Ignore already-dismissed notification ids.
    }
  }

  private async syncBadgeNumber(count: number): Promise<void> {
    try {
      await notificationManager.setBadgeNumber(Math.max(0, count));
    } catch {
      // Badge capability may be unavailable on Previewer or restricted devices.
    }
  }

  private async ensureSlots(): Promise<void> {
    if (!canIUse('SystemCapability.Notification.Notification')) {
      return;
    }
    try {
      await notificationManager.addSlot(notificationManager.SlotType.SOCIAL_COMMUNICATION);
    } catch {
      // Slot may already exist or not be supported on simulator.
    }
    try {
      await notificationManager.addSlot(notificationManager.SlotType.SERVICE_INFORMATION);
    } catch {
      // Slot may already exist or not be supported on simulator.
    }
  }

  private syncEnabledSync(): void {
    if (!canIUse('SystemCapability.Notification.Notification')) {
      this.enabled = false;
      return;
    }
    try {
      this.enabled = notificationManager.isNotificationEnabledSync();
    } catch {
      this.enabled = false;
    }
  }

  private untrackSessionNotification(itemKey: string): void {
    const entries = Array.from(this.publishedSessionKeys.entries());
    for (let i = 0; i < entries.length; i++) {
      const sessionId = entries[i][0];
      const set = entries[i][1];
      if (set.delete(itemKey) && set.size === 0) {
        this.publishedSessionKeys.delete(sessionId);
      }
    }
  }

  private clonePrefs(): LocalNotificationPrefs {
    return {
      requests: this.prefs.requests,
      turnEnded: this.prefs.turnEnded,
      errors: this.prefs.errors,
      liveUpdates: this.prefs.liveUpdates,
      showDetails: this.prefs.showDetails,
      requireAuthBeforeAllow: this.prefs.requireAuthBeforeAllow,
    };
  }

  private updatePrefs(next: LocalNotificationPrefs): void {
    this.prefs = next;
    this.writePref(KEY_REQUESTS, next.requests);
    this.writePref(KEY_TURN_ENDED, next.turnEnded);
    this.writePref(KEY_ERRORS, next.errors);
    this.writePref(KEY_LIVE_UPDATES, next.liveUpdates);
    this.writePref(KEY_SHOW_DETAILS, next.showDetails);
    this.writePref(KEY_REQUIRE_AUTH_ALLOW, next.requireAuthBeforeAllow);
    this.publishState();
  }

  private readPrefs(): LocalNotificationPrefs {
    const d = defaultLocalNotificationPrefs();
    return {
      requests: this.readBoolean(KEY_REQUESTS, d.requests),
      turnEnded: this.readBoolean(KEY_TURN_ENDED, d.turnEnded),
      errors: this.readBoolean(KEY_ERRORS, d.errors),
      liveUpdates: this.readBoolean(KEY_LIVE_UPDATES, d.liveUpdates),
      showDetails: this.readBoolean(KEY_SHOW_DETAILS, d.showDetails),
      requireAuthBeforeAllow: this.readBoolean(KEY_REQUIRE_AUTH_ALLOW, d.requireAuthBeforeAllow),
    };
  }

  private readBoolean(key: string, fallback: boolean): boolean {
    try {
      const val = this.prefsStore?.getSync(key, fallback);
      return typeof val === 'boolean' ? val : fallback;
    } catch {
      return fallback;
    }
  }

  private readText(key: string): string {
    try {
      const val = this.prefsStore?.getSync(key, '');
      return typeof val === 'string' ? val : '';
    } catch {
      return '';
    }
  }

  private writeText(key: string, value: string): void {
    if (this.prefsStore === undefined) return;
    try {
      this.prefsStore.putSync(key, value);
      void this.prefsStore.flush().catch((): void => {});
    } catch {
      // Ignore transient preference flush failures.
    }
  }

  private writePref(key: string, value: boolean): void {
    if (this.prefsStore === undefined) {
      return;
    }
    try {
      this.prefsStore.putSync(key, value);
      void this.prefsStore.flush().catch((): void => {});
    } catch {
      // Ignore transient preference flush failures.
    }
  }

  private publishState(): void {
    this.rev += 1;
    AppStorage.setOrCreate<NotificationSnapshot>(NOTIFICATION_STATE_KEY, this.snapshot());
  }
}

export const notificationController: NotificationController = new NotificationController();
