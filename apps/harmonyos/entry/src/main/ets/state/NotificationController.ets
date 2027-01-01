// HarmonyOS NEXT local notification controller using @kit.NotificationKit (API 23+) and
// @kit.AbilityKit WantAgent deep-link routing (g13-system, harmonyos#64).
// Features:
// - Notification permission query & prompt (requestEnableNotification)
// - Persisted per-device notification preferences (requests, turnEnded, errors, liveUpdates, showDetails)
// - Approval notifications with Deny first then Allow once (destructive/locked omits Allow once)
// - Question notifications with inline NotificationUserInput reply where supported
// - Unified waiting count synced with system app badge & grouped live summary notification
// - Two notification button paths kept distinct:
//   1. Persisted NoticeSubjects tokens (`takePress` -> `Index.handleNoticePress`) for waiting
//      permission/question buttons and normal turn Mute buttons; URI always falls back to opening the page.
//      for personal-agent completion Mute and legacy parameter-only `notification_action` buttons.

import { common, Want, wantAgent, WantAgent } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { notificationManager } from '@kit.NotificationKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  buildNotificationDeepLinkUri,
  buildPersonalAgentNotificationSpec,
  hostMessageText,
  parseHostMessage,
  isQuietTurnNotice,
  parseHostSoundScenario,
  botWorkEditMissing,
  permissionNotice,
  permissionRiskOf,
  repliedText,
  resolveTurnEventSoundScenario,
  resolveWaitingItemSoundScenario,
  encodeHex,
  encodeNotificationSounds,
  utf8Encode,
  NOTIFICATION_SOUND_SCENARIOS,
  notificationSoundPlan,
  notificationToneFile,
  parseNotificationSounds,
  unifiedWaitingCount,
  workflowEndedText,
} from '@yuyu/kit';
import type {
  NotificationActionKind,
  NotificationDeepLinkParams,
  NotificationSoundChoice,
  NotificationSoundPlan,
  NotificationSoundScenario,
  PairingQueueNotificationSummary,
  PlanNoticeFormat,
  PrimaryDeliverable,
  TurnNoticeKind,
} from '@yuyu/kit';
import { notificationPermissionOption } from './NotificationActions';
import type { NotificationApprovalPolicy } from './NotificationActions';
import { noticeActionOf, NoticeSubjects, typedReply } from './NotificationAnswers';
import type { NoticePress, NoticeSubject } from './NotificationAnswers';
import { PublishedNotices } from './PublishedNotices';
import type { PublishedNotice } from './PublishedNotices';
import type { NeedItem } from './RequestStore';
import type { AppLanguage } from '../theme/Strings';
import { systemTabletStrings, SystemTabletStrings } from '../theme/SystemTabletStrings';
import { routineCopy } from '../theme/RoutineStrings';
import { usageLimitsDurationName, usageLimitsResetTime } from './UsageLimitsFormat';
import { SUBSCRIPTION_DATES } from './UsageSubscriptions';
import {
  activeSubscriptionKeys, DisplayedSubscriptions, SubscriptionInbox, subscriptionNotice, SubscriptionReceipts, SubscriptionRemovals,
} from './SubscriptionNotices';
import type { SubscriptionDelivery, SubscriptionNotice, SubscriptionNoticeSource } from './SubscriptionNotices';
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
const KEY_SUBJECTS: string = 'notifSubjects';
const KEY_PUBLISHED: string = 'notifPublished';
const KEY_EXPIRY: string = 'notifExpiry';
const KEY_SHOWN_EXPIRY: string = 'notifExpiryShown';
const KEY_REMOVED_EXPIRY: string = 'notifExpiryRemoved';

const GROUP_WAITING: string = 'kettu.waiting';
const GROUP_EVENTS: string = 'kettu.events';
const SUMMARY_NOTIFICATION_ID: number = 900001;
const PAIRING_NOTIFICATION_ID: number = 900002;
const DYNAMIC_ID_MIN: number = 100000;
const DYNAMIC_ID_SPAN: number = 700000;
const EXPIRY_ID_OFFSET: number = 1000000;
const BUNDLE_NAME: string = 'com.anzhiyu.yuyucode.harmonyos';
const ABILITY_NAME: string = 'EntryAbility';
/** What a button carries besides the page it opens. */
const PARAM_NOTICE: string = 'kettuNotice';
const PARAM_ACTION: string = 'kettuNotifAction';
const PARAM_OPTION: string = 'kettuOptionIndex';
const LOG_DOMAIN: number = 0x0000;
const LOG_TAG: string = 'YuyuNotifs';

interface AgentAlert {
  kind: 'routine-paused' | 'plan-limit';
  agentId: string;
  key?: string;
  sessionId?: string;
  title?: string;
  body?: string;
  titleTemplate?: Object;
  bodyTemplate?: Object;
}

const PLAN_FORMAT: PlanNoticeFormat = {
  window: (id: string, label: string, language: string): string | undefined =>
    hostMessageText({ key: 'planWindow.' + id, params: {} }, language) ??
      usageLimitsDurationName(id, label, language) ?? (label || undefined),
  time: (at: number, language: string): string => usageLimitsResetTime(at, Date.now(), language),
};

export interface LocalNotificationPrefs extends NotificationApprovalPolicy {
  requests: boolean;
  turnEnded: boolean;
  errors: boolean;
  liveUpdates: boolean;
}

export interface NotificationSnapshot {
  approvalReadFailed: boolean;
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
  /** The workflow that ended, instead of a session's turn. */
  taskId?: string;
  sessionTitle: string;
  agentName?: string;
  summaryText: string;
  isError: boolean;
  notice?: TurnNoticeKind;
  /** The background tasks left, when they can be counted. */
  backgroundTasks?: number;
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
    approvalReadFailed: false,
    enabled: false,
    permissionRequested: false,
    activeWaitingCount: 0,
    prefs: defaultLocalNotificationPrefs(),
    rev: 0,
  };
}

/** A button of a notification. */
interface NoticeButton {
  notice: string;
  action: NotificationActionKind;
  optionIndex?: number;
}

/** Deterministic positive 32-bit notification ID from a stable request/session key. */
export function stableNotificationId(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = hash >>> 0;
  const id = DYNAMIC_ID_MIN + (positive % DYNAMIC_ID_SPAN);
  return key.startsWith('subscription/') ? EXPIRY_ID_OFFSET + id : id;
}

class NotificationController implements SubscriptionDelivery {
  private context: common.UIAbilityContext | undefined;
  private prefsStore: preferences.Preferences | undefined;
  private prefs: LocalNotificationPrefs = defaultLocalNotificationPrefs();
  private sounds: Map<NotificationSoundScenario, NotificationSoundChoice> = new Map();
  private expiryEvents?: SubscriptionReceipts;
  private expiryInbox?: SubscriptionInbox;
  private expiryRemovals?: SubscriptionRemovals;
  private expiryWrites: Map<string, number> = new Map();
  private unreadRemovals: Map<string, number> = new Map();
  private retryExpiryRead?: () => void;
  private pendingExpiry: Set<SubscriptionNotice> = new Set();
  private shownExpiry: DisplayedSubscriptions = new DisplayedSubscriptions('');
  private expirySync: Promise<void> = Promise.resolve();
  private agentAlertSync: Promise<void> = Promise.resolve();
  private soundedAt: Map<NotificationSoundScenario, number> = new Map();
  private loaded: boolean = false;
  private approvalReadFailed: boolean = false;
  private savingApproval: boolean = false;
  private deferredPrefs: Map<string, boolean | string> = new Map();
  private enabled: boolean = false;
  private permissionRequested: boolean = false;
  private activeWaitingCount: number = 0;
  private waitingRevision: number = 0;
  private waitingSync: Promise<void> = Promise.resolve();
  private rev: number = 0;
  private publishedWaitingIds: Map<string, number> = new Map();
  private publishedDigests: Map<string, string> = new Map();
  /** The same across restarts, so that what an earlier run left in the shade can be taken away. */
  private notices: PublishedNotices = new PublishedNotices((text: string): void => this.writePref(KEY_PUBLISHED, text));
  private publishedSessionKeys: Map<string, Set<string>> = new Map();
  /** True at first: an earlier run may have left it in the shade. */
  private summaryPublished: boolean = true;
  private lastPairingCardKey: string = '';
  private lastPublishedLanguage: AppLanguage | null = null;
  private lastPairingLanguage: AppLanguage | null = null;
  private subjects: NoticeSubjects = new NoticeSubjects(
    (text: string): void => this.writePref(KEY_SUBJECTS, text),
    (): string => util.generateRandomUUID(false),
  );

  initialize(context: common.UIAbilityContext): void {
    this.context = context;
    try {
      this.prefsStore = preferences.getPreferencesSync(context, { name: PREFS_NAME });
    } catch {
      this.prefsStore = undefined;
    }
    this.loadPreferences();
    this.loaded = true;
    this.syncEnabledSync();
    this.publishState();
    void this.ensureSlots();
  }

  snapshot(): NotificationSnapshot {
    return {
      loaded: this.loaded,
      approvalReadFailed: this.approvalReadFailed,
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

  onDetailsChanged: (() => void) | null = null;

  setShowDetails(on: boolean): void {
    const next = this.clonePrefs();
    next.showDetails = on;
    this.updatePrefs(next);
    this.onDetailsChanged?.();
  }

  retryApprovalPreference(): void {
    if (!this.approvalReadFailed || this.savingApproval) return;
    if (!this.prefsStore) {
      if (!this.context) return;
      try {
        this.prefsStore = preferences.getPreferencesSync(this.context, { name: PREFS_NAME });
      } catch {
        return;
      }
      // Saving a sound or switch writes a group of values, so restore the full snapshot first.
      this.loadPreferences();
    } else {
      this.prefs.requireAuthBeforeAllow = this.readApprovalPreference();
    }
    this.publishState();
  }

  async setRequireAuthBeforeAllow(on: boolean): Promise<boolean> {
    const store = this.prefsStore;
    if (!store || this.approvalReadFailed || this.savingApproval) return false;
    this.savingApproval = true;
    try {
      const existed = store.hasSync(KEY_REQUIRE_AUTH_ALLOW);
      const previous = this.prefs.requireAuthBeforeAllow;
      store.putSync(KEY_REQUIRE_AUTH_ALLOW, on);
      try {
        await store.flush();
      } catch {
        // Restore the shared cache before any unrelated preference can flush it.
        if (existed) store.putSync(KEY_REQUIRE_AUTH_ALLOW, previous);
        else store.deleteSync(KEY_REQUIRE_AUTH_ALLOW);
        await store.flush();
        return false;
      }
      this.prefs.requireAuthBeforeAllow = on;
      return true;
    } catch {
      return false;
    } finally {
      this.savingApproval = false;
      this.deferredPrefs.forEach((value: boolean | string, key: string): void => this.writePref(key, value));
      this.deferredPrefs.clear();
      this.publishState();
    }
  }

  /**
   * Reconciles active waiting NeedItems and pending pairing requests against HarmonyOS
   * local notifications and app icon badge count.
   * - Publishes new approval/question notifications (Deny first, then Allow once; inline reply on questions)
   * - Withdraws resolved notifications immediately, and those an earlier run left once `known` says that
   *   what waits there has been read
   * - Updates unified waiting count badge & live summary notification
   */
  async syncWaitingItems(
    items: NeedItem[],
    pendingPairingCount: number,
    isForeground: boolean,
    language: AppLanguage,
    activeSessionId: string | null = null,
    known: (notice: PublishedNotice) => boolean = (): boolean => false,
    contentOf: (item: NeedItem) => string = (): string => '',
  ): Promise<void> {
    const totalWaiting = unifiedWaitingCount(items.length, pendingPairingCount);
    if (totalWaiting !== this.activeWaitingCount) {
      this.activeWaitingCount = totalWaiting;
      this.publishState();
    }

    if (!canIUse('SystemCapability.Notification.Notification')) {
      return;
    }

    // Capture which requests are known before the queue can advance to a different account or list.
    const activeKeys = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      activeKeys.add(items[i].id);
    }
    const leftBehind = this.notices.gone(activeKeys, known);
    // Capture the posting account and both pairings before a queued publication can change owners.
    const content = items.map(contentOf);

    // A new account can arrive while the system is still accepting the previous notification.
    // Reconcile in order so the next pass can withdraw every completed publication.
    const revision = ++this.waitingRevision;
    const sync = this.waitingSync.then((): Promise<void> =>
      this.reconcileWaiting(revision, items, totalWaiting, isForeground, language, activeSessionId, activeKeys, leftBehind, content));
    this.waitingSync = sync.catch((): void => {});
    await sync;
  }

  private async reconcileWaiting(revision: number, items: NeedItem[], totalWaiting: number,
    isForeground: boolean, language: AppLanguage, activeSessionId: string | null,
    activeKeys: Set<string>, leftBehind: PublishedNotice[], content: string[]): Promise<void> {
    if (revision !== this.waitingRevision) return;
    await this.syncBadgeNumber(totalWaiting);

    for (const notice of leftBehind) {
      if (revision !== this.waitingRevision) return;
      if (this.publishedWaitingIds.has(notice.key)) continue;
      this.notices.remove(notice.key);
      await this.cancelById(notice.id);
    }

    // Withdraw any notifications whose waiting request was already answered or dismissed.
    const existingEntries = Array.from(this.publishedWaitingIds.entries());
    for (let i = 0; i < existingEntries.length; i++) {
      if (revision !== this.waitingRevision) return;
      const key = existingEntries[i][0];
      const notifId = existingEntries[i][1];
      if (!activeKeys.has(key)) {
        this.publishedWaitingIds.delete(key);
        this.publishedDigests.delete(key);
        this.notices.remove(key);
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
        if (revision !== this.waitingRevision) return;
        const item = items[i];
        const alreadyPublished = this.publishedWaitingIds.has(item.id);
        const digest = await NoticeSubjects.digest(content[i]);
        if (revision !== this.waitingRevision) return;
        if (alreadyPublished && !languageChanged && this.publishedDigests.get(item.id) === digest) continue;
        // Skip local alert while the user is actively viewing this exact session in the foreground.
        if (isForeground && activeSessionId !== null && item.sessionId === activeSessionId) {
          continue;
        }
        await this.publishWaitingItem(item, language, copy, digest, alreadyPublished);
      }
    }
    if (revision !== this.waitingRevision) return;
    this.lastPublishedLanguage = language;

    // Live summary notification groups waiting counts in the shade when >= 2 items wait (or liveUpdates enabled).
    if (this.prefs.liveUpdates && totalWaiting > 0 && !isForeground) {
      await this.publishWaitingSummary(items, totalWaiting, copy, language === 'zh-CN');
    } else if (this.summaryPublished && (totalWaiting === 0 || isForeground || !this.prefs.liveUpdates)) {
      this.summaryPublished = false;
      await this.cancelById(SUMMARY_NOTIFICATION_ID);
    }
  }

  /**
   * Publishes a local notification when a turn finishes or errors while the user isn't watching. A
   * reply that left background tasks says so, and once they end its notification, if it is still
   * there, says it is finished without alerting again.
   */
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
      : input.taskId !== undefined ? `turn:${input.hostId}:task:${input.taskId}:done`
        : `turn:${input.hostId}:${input.sessionId}:${input.isError ? 'err' : 'done'}`);
    const quiet = !isPersonalAgentCompletion && input.notice !== undefined && isQuietTurnNotice(input.notice);
    if (quiet && !(await this.isShown(notifId))) return;
    if (!isPersonalAgentCompletion && input.notice === 'resumed') {
      await this.cancelById(notifId);
      return;
    }
    const waitsOnTasks = !isPersonalAgentCompletion && (input.notice === 'replied' || input.notice === 'left');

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
        const notice = this.subjects.keep({
          id: notifId,
          sessionId: input.sessionId,
          requestId: '',
          entryId: '',
          actions: ['mute'],
        });
        const muteAgent = await this.createWantAgent(spec.primaryLink, notifId + 2, { notice, action: 'mute' });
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
        : input.taskId !== undefined ? workflowEndedText(language)
          : waitsOnTasks ? repliedText(input.backgroundTasks, language)
            : (input.isRoutine === true ? copy.notifRoutineFinished : copy.notifTurnFinished);
      meta = input.agentName !== undefined && input.agentName.length > 0
        ? `${prefix} · ${input.hostName} · ${input.agentName}`
        : `${prefix} · ${input.hostName}`;
      const summary = waitsOnTasks && input.summaryText.length > 0
        ? `${prefix} · ${input.summaryText}` : input.summaryText;
      body = this.prefs.showDetails
        ? (summary.length > 0 ? summary : meta)
        : prefix;

      const openLink: NotificationDeepLinkParams = input.taskId !== undefined
        ? { kind: 'task', hostId: input.hostId, taskId: input.taskId }
        : input.isRoutine === true
          ? { kind: 'routine', hostId: input.hostId, routineId: input.routineId, sessionId: input.sessionId }
          : { kind: 'session', hostId: input.hostId, sessionId: input.sessionId };
      tapAgent = await this.createWantAgent(openLink, notifId);
      if (tapAgent !== undefined) {
        buttons.push({ title: copy.notifActionOpen, wantAgent: tapAgent });
      }
      // Turn Mute uses the persisted NoticeSubjects token path (`takePress` -> `handleNoticePress`).
      if (input.taskId === undefined) {
        const notice = this.subjects.keep({
          id: notifId, sessionId: input.sessionId, requestId: '', entryId: '', actions: ['mute'],
        });
        const muteAgent = await this.createWantAgent({
          kind: 'session',
          hostId: input.hostId,
          sessionId: input.sessionId,
        }, notifId + 1, { notice, action: 'mute' });
        if (muteAgent !== undefined) {
          buttons.push({ title: copy.notifActionMute, wantAgent: muteAgent });
        }
      }
    }

    const request: notificationManager.NotificationRequest = {
      id: notifId,
      notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      groupName: GROUP_EVENTS,
      tapDismissed: true,
      isAlertOnce: quiet,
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
    await this.publishWithSound(request, scenario, quiet);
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

  resetSoundChoices(): boolean {
    if (!this.prefsStore) return false;
    try {
      this.prefsStore.putSync(KEY_SOUNDS, '');
      void this.prefsStore.flush().catch((): void => {});
    } catch {
      return false;
    }
    this.sounds.clear();
    this.publishState();
    return true;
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
    stillCurrent?: () => boolean,
  ): Promise<boolean> {
    const plan = this.soundPlan(scenario);
    if (plan.source === 'app') {
      request.sound = plan.file;
      if (await this.publishRequest(request, true)) {
        if (!silent) this.soundedAt.set(scenario, Date.now());
        return true;
      }
      // A device that refuses the tone still shows the notification.
      if (stillCurrent && !stillCurrent()) return false;
      request.sound = undefined;
    }
    const ok = await this.publishRequest(request);
    if (ok && !silent && plan.source === 'theme') void themeSoundPlayer.playScenario(scenario);
    return ok;
  }

  get subscriptionInbox(): SubscriptionInbox | undefined {
    if (!SUBSCRIPTION_DATES) return undefined;
    if (!this.expiryInbox) this.expiryInbox = new SubscriptionInbox(this);
    return this.expiryInbox;
  }

  selectSubscriptionOwner(owner: string, hosts?: string[]): void {
    this.flushSubscriptionRemovals();
    this.retryExpiryRead = undefined;
    const fingerprint = this.subscriptionFingerprint(owner);
    if (this.expiryEvents?.owner === fingerprint) {
      this.finishRemovedSubscriptions();
      return;
    }
    let saved = '';
    if (this.expiryEvents) {
      this.expiryInbox?.disconnect();
      this.forgetSubscriptions(undefined, hosts);
    } else {
      const receipts = this.readStoredText(KEY_EXPIRY);
      const displayed = this.readStoredText(KEY_SHOWN_EXPIRY) ?? this.readStoredText(KEY_SHOWN_EXPIRY);
      if (receipts === undefined || displayed === undefined || !this.removedSubscriptions()) {
        // Never clear a removal or start a fresh receipt book on a failed read.
        this.retryExpiryRead = (): void => this.selectSubscriptionOwner(owner, hosts);
        return;
      }
      saved = receipts;
      this.shownExpiry = new DisplayedSubscriptions(displayed);
      // Earlier clients saved a login but no notification ids. Never infer members from receipts.
      if (!this.shownExpiry.owner && /^[a-f0-9]{32}\n/.test(saved)) {
        this.shownExpiry.owner = saved.slice(0, 32);
        this.shownExpiry.legacy = true;
        void this.saveExpiryState(KEY_SHOWN_EXPIRY, this.shownExpiry.encode());
      }
      if (this.shownExpiry.owner && this.shownExpiry.owner !== fingerprint) this.retireDisplayedSubscriptions(hosts);
    }
    this.expiryEvents = new SubscriptionReceipts(fingerprint, saved);
    const current = this.expiryEvents.encode();
    if (current !== saved) void this.saveExpiryState(KEY_EXPIRY, current);
    this.finishRemovedSubscriptions();
  }

  observeSubscriptions(keys?: Set<string>): void {
    this.flushSubscriptionRemovals();
    if (!this.expiryInbox?.readingOwner) this.retryExpiryRead?.();
    if (this.expiryEvents?.observe(keys)) void this.saveExpiryState(KEY_EXPIRY, this.expiryEvents.encode());
  }

  private subscriptionReceipts(): SubscriptionReceipts {
    if (!this.expiryEvents) this.expiryEvents = new SubscriptionReceipts('', '');
    return this.expiryEvents;
  }

  private subscriptionFingerprint(value: string): string {
    try {
      const digest = cryptoFramework.createMd('SHA256');
      digest.updateSync({ data: utf8Encode(value) });
      return encodeHex(digest.digestSync().data).slice(0, 32);
    } catch {
      // This fallback stays in memory only.
      return '/' + value;
    }
  }

  // Legacy alerts shared ids with turns and requests. Preserve their buttons and tap tokens.
  private async cancelExpiry(id: number): Promise<boolean> {
    if (id < EXPIRY_ID_OFFSET) {
      try {
        const shown = await notificationManager.getActiveNotifications();
        const request = shown.find((item: notificationManager.NotificationRequest): boolean => item.id === id);
        if (!request || request.groupName !== GROUP_EVENTS || request.actionButtons?.length ||
          this.subjects.hasId(id)) return true;
      } catch {
        return false;
      }
    }
    return this.cancelById(id);
  }

  private async retireLegacyExpiry(id: number): Promise<boolean> {
    const old = id - EXPIRY_ID_OFFSET;
    if (!this.shownExpiry.members.has(old)) return true;
    if (!await this.cancelExpiry(old)) return false;
    this.shownExpiry.members.delete(old);
    void this.saveExpiryState(KEY_SHOWN_EXPIRY, this.shownExpiry.encode());
    return true;
  }

  private retireDisplayedSubscriptions(hosts: string[] = []): void {
    // Look up ids after any in-flight publish, before the new login can post to the same id.
    this.expirySync = this.expirySync.then(async (): Promise<void> => {
      const ids = new Set<number>(Array.from(this.shownExpiry.members.keys()));
      for (const host of hosts) {
        const id = stableNotificationId('subscription/' + host);
        ids.add(id);
        if (this.shownExpiry.legacy) ids.add(id - EXPIRY_ID_OFFSET);
      }
      for (const id of ids) {
        if (await this.cancelExpiry(id)) this.shownExpiry.members.delete(id);
        else if (!this.shownExpiry.members.has(id)) this.shownExpiry.members.set(id, []);
      }
      if (!this.shownExpiry.members.size) this.shownExpiry = new DisplayedSubscriptions('');
      void this.saveExpiryState(KEY_SHOWN_EXPIRY, this.shownExpiry.encode());
    });
  }

  private removedSubscriptions(): SubscriptionRemovals | undefined {
    if (!this.expiryRemovals) {
      const saved = this.readStoredText(KEY_REMOVED_EXPIRY) ?? this.readStoredText(KEY_REMOVED_EXPIRY);
      if (saved === undefined) return undefined;
      this.expiryRemovals = new SubscriptionRemovals(saved);
    }
    const removed = this.expiryRemovals;
    this.unreadRemovals.forEach((id: number, sender: string): void => {
      removed.pending.set(sender, id);
      removed.dirty = true;
    });
    this.unreadRemovals.clear();
    return removed;
  }

  // A late failed flush must not retry an old login, removal or replacement over a newer write.
  private async saveExpiryState(key: string, text: string): Promise<boolean> {
    const revision = (this.expiryWrites.get(key) ?? 0) + 1;
    this.expiryWrites.set(key, revision);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.expiryWrites.get(key) !== revision || !this.prefsStore) return false;
      if (this.savingApproval) {
        this.deferredPrefs.set(key, text);
        return false;
      }
      try {
        this.prefsStore.putSync(key, text);
        await this.prefsStore.flush();
        return true;
      } catch {
        // Retry once while this is still the latest value.
      }
    }
    return false;
  }

  flushSubscriptionRemovals(): void {
    const removed = this.unreadRemovals.size ? this.removedSubscriptions() : this.expiryRemovals;
    if (!removed?.dirty) return;
    const text = removed.encode();
    void this.saveExpiryState(KEY_REMOVED_EXPIRY, text).then((saved: boolean): void => {
      if (saved && removed.encode() === text) removed.dirty = false;
    });
  }

  subscriptionPaired(hostId: string): void {
    // Until the owner is known the old receipts still need to be removed on restore.
    if (!this.expiryEvents || this.expiryInbox?.readingOwner) return;
    const removed = this.removedSubscriptions();
    if (removed?.pending.delete(this.subscriptionFingerprint(hostId))) removed.dirty = true;
    this.flushSubscriptionRemovals();
  }

  private finishRemovedSubscriptions(): void {
    const removed = this.removedSubscriptions();
    const receipts = this.expiryEvents;
    if (!receipts || !removed?.pending.size) return;
    const batch = new Map<string, number>();
    removed.pending.forEach((id: number, sender: string): void => {
      if (removed.clearing.has(sender)) return;
      removed.clearing.add(sender);
      batch.set(sender, id);
      receipts.forget(sender);
    });
    if (!batch.size) return;
    const saved = this.saveExpiryState(KEY_EXPIRY, receipts.encode());
    this.expirySync = this.expirySync.then(async (): Promise<void> => {
      const cancelled = new Set<number>();
      for (const id of batch.values()) {
        const retired = await this.retireLegacyExpiry(id);
        if (!await this.cancelExpiry(id)) continue;
        if (retired) cancelled.add(id);
        this.shownExpiry.members.delete(id);
      }
      const complete = await saved && await this.saveExpiryState(KEY_SHOWN_EXPIRY, this.shownExpiry.encode());
      batch.forEach((id: number, sender: string): void => {
        removed.clearing.delete(sender);
        if (complete && cancelled.has(id) && removed.pending.delete(sender)) removed.dirty = true;
      });
      this.flushSubscriptionRemovals();
    });
  }

  forgetSubscriptions(hostId?: string, hosts: string[] = []): void {
    for (const pending of this.pendingExpiry) {
      if (hostId === undefined || pending.link.hostId === hostId) this.pendingExpiry.delete(pending);
    }
    if (hostId !== undefined) {
      this.unreadRemovals.set(this.subscriptionFingerprint(hostId), stableNotificationId('subscription/' + hostId));
      this.flushSubscriptionRemovals();
      if (!this.expiryInbox?.readingOwner) this.finishRemovedSubscriptions();
      return;
    }
    this.retryExpiryRead = undefined;
    this.retireDisplayedSubscriptions(hosts);
    this.subscriptionReceipts().forget();
    void this.saveExpiryState(KEY_EXPIRY, '');
  }

  /** Handles live `host:sound` and `host:attention` events across all 5 notification sound scenarios. */
  handleHostSoundEvent(eventType: string, raw: Object | null | undefined, source?: SubscriptionNoticeSource): boolean {
    if (eventType === 'host:attention' && raw && (raw as Record<string, Object>)['kind'] === 'subscription-expiry') {
      if (!SUBSCRIPTION_DATES || !source?.hostId) return false;
      const active = activeSubscriptionKeys(raw);
      if (!this.expiryInbox?.readingOwner) this.observeSubscriptions(active);
      if (!canIUse('SystemCapability.Notification.Notification')) return false;
      const id = stableNotificationId('subscription/' + source.hostId);
      if (active !== undefined) {
        for (const pending of this.pendingExpiry) {
          if (pending.link.hostId === source.hostId && pending.keys.some((key: string): boolean => !active.has(key))) {
            this.pendingExpiry.delete(pending);
          }
        }
        // Check after an in-flight publish. A smaller set may be entirely deduplicated,
        // leaving no replacement for a notification that still lists a renewed account.
        this.expirySync = this.expirySync.then(async (): Promise<void> => {
          const latest = this.shownExpiry.members.get(id);
          const legacy = this.shownExpiry.members.get(id - EXPIRY_ID_OFFSET);
          const shown = latest ?? legacy;
          const current = new Set<string>();
          if (shown) {
            for (const key of active) current.add(this.subscriptionFingerprint(key));
          }
          if (active.size === 0 || shown?.some((key: string): boolean => !current.has(key))) {
            await this.retireLegacyExpiry(id);
            if (await this.cancelById(id) && this.shownExpiry.members.delete(id)) {
              void this.saveExpiryState(KEY_SHOWN_EXPIRY, this.shownExpiry.encode());
            }
          } else if (latest && legacy) {
            await this.retireLegacyExpiry(id);
          }
        });
        if (active.size === 0) return false;
      }
      if (!this.enabled || this.expiryInbox?.readingOwner || this.retryExpiryRead) return false;
      const seen = this.subscriptionReceipts().seen();
      for (const pending of this.pendingExpiry) {
        for (const key of pending.keys) seen.add(key);
      }
      const notice = subscriptionNotice(raw, source, this.prefs.showDetails, seen);
      if (!notice || (notice.stopped ? !this.prefs.errors : !this.prefs.turnEnded)) return false;
      this.pendingExpiry.add(notice);
      void this.publishSubscription(notice, id);
      return true;
    }
    const scenario = parseHostSoundScenario(eventType, raw);
    if (scenario === null) return false;
    // These alerts have their own switches. The turn scenario selects only the tone.
    const alert = raw as AgentAlert | undefined;
    if (eventType === 'host:attention' && (alert?.kind === 'plan-limit' || alert?.kind === 'routine-paused')) {
      if (!source?.hostId || !this.enabled || !canIUse('SystemCapability.Notification.Notification') ||
        typeof alert.agentId !== 'string' || !alert.agentId.trim()) return false;
      if (alert.kind === 'plan-limit' ? source.choices?.planLimits !== true : source.choices?.routines !== true) return false;
      // Publish in arrival order so a slow WantAgent cannot replace a newer notice. The notification plays its own tone.
      this.agentAlertSync = this.agentAlertSync.then(() => this.publishAgentAlert(alert, source, scenario))
        .catch((): void => { hilog.warn(LOG_DOMAIN, LOG_TAG, 'Could not publish an agent notification'); });
      return true;
    }
    if (scenario === 'approval' && !this.prefs.requests) return false;
    if (scenario === 'error' && !this.prefs.errors) return false;
    if ((scenario === 'turnEnded' || scenario === 'subtask' || scenario === 'bot') && !this.prefs.turnEnded) {
      return false;
    }
    this.playSound(scenario);
    return true;
  }

  private async publishAgentAlert(alert: AgentAlert, source: SubscriptionNoticeSource,
    scenario: NotificationSoundScenario): Promise<void> {
    const hostId = source.hostId;
    const plan = alert.kind === 'plan-limit';
    const key = plan && typeof alert.key === 'string' && alert.key.trim() ? alert.key.trim() : alert.agentId;
    const id = stableNotificationId(`${alert.kind}:${hostId}:${key}`);
    const sessionId = typeof alert.sessionId === 'string' ? alert.sessionId.trim() : '';
    const link: NotificationDeepLinkParams = !plan ? { kind: 'routine', hostId } :
      sessionId && !sessionId.includes('/') ? { kind: 'session', hostId, sessionId } : { kind: 'usage', hostId };
    const language: AppLanguage = source.language === 'zh-CN' ? 'zh-CN' : 'en';
    const details = this.prefs.showDetails && source.choices?.details !== false;
    const heading = plan ? systemTabletStrings(language).notifPlanLimit : routineCopy(language).pausedUsageNote;
    const title = details ? hostMessageText(parseHostMessage(alert.titleTemplate), language, PLAN_FORMAT) ??
      (typeof alert.title === 'string' ? alert.title : '') : '';
    const body = details ? hostMessageText(parseHostMessage(alert.bodyTemplate), language, PLAN_FORMAT) ??
      (typeof alert.body === 'string' ? alert.body : '') : '';
    const request: notificationManager.NotificationRequest = {
      id, notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      groupName: GROUP_EVENTS, tapDismissed: true, wantAgent: await this.createWantAgent(link, id),
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: { title: title || source.hostName || heading, text: body || heading, additionalText: title ? source.hostName : '' },
      },
    };
    await this.publishWithSound(request, scenario, false);
  }

  // Only live alerts from a connected computer. Let the notification deliver the tone once.
  private async publishSubscription(notice: SubscriptionNotice, id: number): Promise<void> {
    const tap = await this.createWantAgent(notice.link, id);
    if (!this.pendingExpiry.has(notice)) return;
    const request: notificationManager.NotificationRequest = {
      id, notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      groupName: GROUP_EVENTS, tapDismissed: true, wantAgent: tap,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: { title: notice.title, text: notice.text, additionalText: notice.additionalText },
      },
    };
    this.expirySync = this.expirySync.then(async (): Promise<void> => {
      const current = (): boolean => this.pendingExpiry.has(notice);
      if (!current()) return;
      // Keep the sound in the system slot. An additional theme playback could bypass Do Not Disturb.
      const receipts = this.subscriptionReceipts();
      // A restart between replacement and saving the new row must never recover the old members.
      if (this.shownExpiry.members.has(id)) {
        await this.saveExpiryState(KEY_SHOWN_EXPIRY, this.shownExpiry.encode(id));
        if (!current()) return;
      }
      const sent = await this.publishWithSound(request, notice.stopped ? 'error' : 'turnEnded', true, current);
      if (sent) {
        this.shownExpiry.owner = receipts.owner;
        this.shownExpiry.members.set(id, notice.keys.map((key: string): string => this.subscriptionFingerprint(key)));
      }
      if (sent || this.shownExpiry.members.has(id)) void this.saveExpiryState(KEY_SHOWN_EXPIRY, this.shownExpiry.encode());
      if (!this.pendingExpiry.delete(notice) || !sent) return;
      this.subscriptionPaired(notice.link.hostId);
      receipts.remember(notice.keys, this.subscriptionFingerprint(notice.link.hostId));
      void this.saveExpiryState(KEY_EXPIRY, receipts.encode());
      // Keep the old alert visible if the system refuses the replacement.
      await this.retireLegacyExpiry(id);
    });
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
    const tapAgent = await this.createWantAgent({ kind: 'pairing_requests' }, PAIRING_NOTIFICATION_ID);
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
        this.publishedDigests.delete(list[i]);
        this.notices.remove(list[i]);
        await this.cancelById(id);
      }
    }
  }

  /** The button that `params` come from, or null when it is not one of a notification that still waits for its answer. */
  takePress(params: Record<string, string>): NoticePress | null {
    const notice = params[PARAM_NOTICE];
    const action = noticeActionOf(params[PARAM_ACTION]);
    if (notice === undefined) return null;
    const subject = this.subjects.take(notice, action);
    if (subject === null || action === undefined) return null;
    this.notices.removeId(subject.id);
    void this.cancelById(subject.id);
    const rawOption = params[PARAM_OPTION];
    const parsedOption = rawOption !== undefined && rawOption.length > 0 ? Number(rawOption) : NaN;
    const optionIndex = Number.isInteger(parsedOption) ? parsedOption : undefined;
    const optionLabel = optionIndex !== undefined &&
      subject.options !== undefined &&
      optionIndex >= 0 &&
      optionIndex < subject.options.length &&
      subject.options[optionIndex].length > 0
      ? subject.options[optionIndex]
      : undefined;
    return {
      action,
      sessionId: subject.sessionId,
      requestId: subject.requestId,
      entryId: subject.entryId, itemId: subject.itemId, digest: subject.digest,
      replyText: typedReply(params, NOTIFICATION_INLINE_REPLY_KEY),
      optionIndex,
      optionLabel,
    };
  }

  async cancelAll(): Promise<void> {
    this.publishedWaitingIds.clear();
    this.publishedDigests.clear();
    this.notices.clear();
    this.publishedSessionKeys.clear();
    this.subjects.clear();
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
    digest: string,
    silent: boolean = false,
  ): Promise<void> {
    const revision = this.waitingRevision;
    const zh = language === 'zh-CN';
    const notifId = stableNotificationId(`need:${item.id}`);
    const openReq = item.request?.asks ?? item.request;
    const permission = openReq?.entry?.permission;
    const question = openReq?.entry?.question;
    const isPermission = openReq?.kind === 'permission' && permission !== undefined;
    const isQuestion = openReq?.kind === 'questions' && question !== undefined;
    const isSecretQuestion = isQuestion && question !== undefined &&
      (question.secret === true || question.prompts?.some(prompt => prompt.secret === true) === true);

    const showDetails = this.prefs.showDetails;
    const title = showDetails ? item.title : item.hostName;
    const kindTag = isQuestion ? copy.notifQuestion : copy.notifNeedsApproval;
    const subMeta = `${kindTag} · ${item.hostName}`;

    let bodyText = copy.notifHiddenBody;
    let expandedText = copy.notifHiddenBody;
    let allowsOnce = true;
    if (showDetails) {
      if (isPermission && permission !== undefined) {
        const notice = permissionNotice(permission, item.folder, zh);
        bodyText = notice.body;
        expandedText = notice.expanded;
        allowsOnce = notice.allowOnce && !botWorkEditMissing(item.request, item.kind === 'bot_work');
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

    // Before requests arrive, a session id can also match an unrelated report in the inbox.
    const summary = !item.request && item.hostId.length > 0 && item.id === item.sessionId &&
      item.id.startsWith(item.hostId + '/') && item.id.length > item.hostId.length + 1;
    const tapParams: NotificationDeepLinkParams = summary
      ? { kind: 'session', hostId: item.hostId, sessionId: item.sessionId }
      : { kind: 'overview', inbox: true, hostId: item.hostId, itemId: item.id,
          sessionId: item.sessionId, entryId: openReq?.entryId };
    const tapAgent = await this.createWantAgent(tapParams, notifId);
    if (revision !== this.waitingRevision) return;
    const actionButtons: notificationManager.NotificationActionButton[] = [];
    const subject = (
      requestId: string,
      actions: NotificationActionKind[],
      options?: string[],
    ): NoticeSubject => ({
      id: notifId, itemId: item.id, digest, sessionId: item.sessionId ?? '', requestId, entryId: openReq?.entryId ?? '', actions, options,
    });

    if (digest && isPermission && permission !== undefined) {
      const isDestructive = permissionRiskOf(permission) === 'destructive';
      // Destructive commands, redacted notifications, auth-before-allow, requests asking for extra access,
      // missing/truncated/multi-step commands, or requests without a one-time allow option omit Allow once.
      const canAllowFromShade = showDetails && allowsOnce && !isDestructive && !this.prefs.requireAuthBeforeAllow &&
        notificationPermissionOption(permission, 'allow', this.prefs) !== undefined;
      const canDenyFromShade = notificationPermissionOption(permission, 'deny', this.prefs) !== undefined;
      const offeredActions: NotificationActionKind[] = [];
      if (canDenyFromShade) offeredActions.push('deny');
      if (canAllowFromShade) offeredActions.push('allow');
      const notice = offeredActions.length > 0
        ? this.subjects.keep(subject(permission.requestId, offeredActions))
        : '';
      // System order per g13-system & harmonyos#64: Deny FIRST, then Allow once.
      if (canDenyFromShade) {
        const denyAgent = await this.createWantAgent(tapParams, notifId + 1, { notice, action: 'deny' });
        if (denyAgent !== undefined) {
          actionButtons.push({ title: copy.notifActionDeny, wantAgent: denyAgent });
        }
      }

      if (canAllowFromShade) {
        const allowAgent = await this.createWantAgent(tapParams, notifId + 2, { notice, action: 'allow' });
        if (allowAgent !== undefined) {
          actionButtons.push({ title: copy.notifActionAllowOnce, wantAgent: allowAgent });
        }
      } else if (tapAgent !== undefined) {
        actionButtons.push({ title: copy.notifActionOpen, wantAgent: tapAgent });
      }
    } else if (isQuestion && question !== undefined) {
      const canInlineReply = digest.length > 0 && showDetails && !question.submitted && !question.questionEnd &&
        !isSecretQuestion && !question.multiSelect && !question.prompts?.[0]?.multiSelect &&
        (question.prompts === undefined || question.prompts.length <= 1);
      if (canInlineReply) {
        // Offer up to 2 short option buttons alongside Reply when concise choices exist.
        const quickChoices = Math.min(question.choices.length, 2);
        const offeredOptions: string[] = [];
        for (let c = 0; c < quickChoices; c++) {
          const choiceLabel = question.choices[c].label.trim();
          offeredOptions.push(choiceLabel.length > 0 && choiceLabel.length <= 24 ? choiceLabel : '');
        }
        // Inline reply uses HarmonyOS NotificationUserInput (API 23+); requires no unlock like Deny.
        const notice = this.subjects.keep(subject(
          question.requestId,
          ['reply'],
          offeredOptions.some((label: string): boolean => label.length > 0) ? offeredOptions : undefined,
        ));
        const replyAgent = await this.createWantAgent(tapParams, notifId + 3, { notice, action: 'reply' });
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
        for (let c = 0; c < offeredOptions.length && actionButtons.length < 3; c++) {
          const choiceLabel = offeredOptions[c];
          if (choiceLabel.length === 0) continue;
          const choiceAgent = await this.createWantAgent(tapParams, notifId + 4 + c, {
            notice, action: 'reply', optionIndex: c,
          });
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

    const useLongText = expandedText.includes('\n') || expandedText.length > bodyText.length || bodyText.length > 72;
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

    if (revision !== this.waitingRevision) {
      if (!this.publishedWaitingIds.has(item.id)) this.subjects.forget(notifId);
      return;
    }
    const scenario = resolveWaitingItemSoundScenario(item.kind, item.session?.origin);
    const ok = await this.publishWithSound(request, scenario, silent);
    if (ok) {
      this.publishedWaitingIds.set(item.id, notifId);
      this.publishedDigests.set(item.id, digest);
      const hostIds: string[] = [item.hostId];
      if (item.botHomeHostId !== undefined && item.botHomeHostId !== item.hostId) hostIds.push(item.botHomeHostId);
      this.notices.add({ key: item.id, id: notifId, hostIds, sessionId: item.sessionId ?? '' });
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
    zh: boolean = false,
  ): Promise<void> {
    const title = (totalWaiting === 1 ? copy.notifNeedsYouCountOne : copy.notifNeedYouCount)
      .replace('{n}', String(totalWaiting));
    let body = (totalWaiting === 1 ? copy.notifHiddenSummaryOne : copy.notifHiddenSummary)
      .replace('{n}', String(totalWaiting));
    if (this.prefs.showDetails && items.length > 0) {
      const first = items[0];
      const firstReq = first.request?.asks ?? first.request;
      const firstPermission = firstReq?.kind === 'permission' ? firstReq.entry?.permission : undefined;
      const permCmd = firstPermission !== undefined
        ? permissionNotice(firstPermission, first.folder, zh).body
        : firstReq?.entry?.question?.prompt ?? '';
      body = permCmd.length > 0 ? `${first.title} · ${permCmd}` : `${first.title} · ${first.hostName}`;
    }
    const revision = this.waitingRevision;
    const overviewAgent = await this.createWantAgent({ kind: 'overview', inbox: true }, SUMMARY_NOTIFICATION_ID);
    if (revision !== this.waitingRevision) return;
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

  private async createWantAgent(
    params: NotificationDeepLinkParams,
    requestCodeOrButtonIndex: number = 0,
    button?: NoticeButton,
  ): Promise<WantAgent | undefined> {
    try {
      const targetWant: Want = {
        bundleName: this.context?.abilityInfo?.bundleName ?? BUNDLE_NAME,
        abilityName: ABILITY_NAME,
      };
      const wantParams: Record<string, Object> = {};
      if (params.kind === 'usage' && params.hostId) {
        // The usage card path checks the current owner and pairing after unlock. A URI takes precedence over it.
        wantParams['homeCard'] = 'usage/' + params.hostId;
      } else {
        // A button without a valid notice token can still open its page.
        targetWant.uri = buildNotificationDeepLinkUri(params);
        if (params.hostId !== undefined) wantParams['kettuHostId'] = params.hostId;
      }
      if (params.sessionId !== undefined) wantParams['kettuSessionId'] = params.sessionId;
      if (params.entryId !== undefined) wantParams['kettuEntryId'] = params.entryId;
      if (params.taskId !== undefined) wantParams['kettuTaskId'] = params.taskId;
      if (params.botId !== undefined) wantParams['kettuBotId'] = params.botId;
      if (params.chatId !== undefined) wantParams['kettuChatId'] = params.chatId;
      if (params.routineId !== undefined) wantParams['kettuRoutineId'] = params.routineId;
      if (button !== undefined) {
        wantParams[PARAM_NOTICE] = button.notice;
        wantParams[PARAM_ACTION] = button.action;
        if (button.optionIndex !== undefined) wantParams[PARAM_OPTION] = String(button.optionIndex);
      }
      targetWant.parameters = wantParams;
      const requestCode: number = requestCodeOrButtonIndex;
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
      if (request.id !== undefined && !willRetry) this.subjects.forget(request.id);
      hilog.warn(LOG_DOMAIN, LOG_TAG, 'publish notification %{public}d failed code %{public}d',
        request.id ?? 0, biz.code ?? 0);
      return false;
    }
  }

  /** Whether a notification of this app is still in the shade. */
  private async isShown(id: number): Promise<boolean> {
    try {
      const shown = await notificationManager.getActiveNotifications();
      return shown.some((request: notificationManager.NotificationRequest): boolean => request.id === id);
    } catch {
      return false;
    }
  }

  private async cancelById(id: number): Promise<boolean> {
    this.subjects.forget(id);
    try {
      await notificationManager.cancel(id);
      return true;
    } catch {
      // Keep an explicit removal pending if cancellation could not be confirmed.
      return false;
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
    this.publishState();
  }

  private loadPreferences(): void {
    this.prefs = this.readPrefs();
    this.sounds = parseNotificationSounds(this.readText(KEY_SOUNDS), NOTIFICATION_SOUND_SCENARIOS);
    this.permissionRequested = this.readBoolean(KEY_REQUESTED_ONCE, false);
    this.restoreSubjects();
    this.restoreNotices();
  }

  private readPrefs(): LocalNotificationPrefs {
    const d = defaultLocalNotificationPrefs();
    return {
      requests: this.readBoolean(KEY_REQUESTS, d.requests),
      turnEnded: this.readBoolean(KEY_TURN_ENDED, d.turnEnded),
      errors: this.readBoolean(KEY_ERRORS, d.errors),
      liveUpdates: this.readBoolean(KEY_LIVE_UPDATES, d.liveUpdates),
      showDetails: this.readBoolean(KEY_SHOW_DETAILS, d.showDetails),
      requireAuthBeforeAllow: this.readApprovalPreference(),
    };
  }

  private readApprovalPreference(): boolean {
    if (this.savingApproval) return this.prefs.requireAuthBeforeAllow;
    try {
      const value = this.prefsStore?.getSync(KEY_REQUIRE_AUTH_ALLOW, false);
      if (typeof value === 'boolean') {
        this.approvalReadFailed = false;
        return value;
      }
    } catch {
      // A missing key defaults to off, but an unreadable setting must require verification.
    }
    this.approvalReadFailed = true;
    return true;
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
    return this.readStoredText(key) ?? '';
  }

  private readStoredText(key: string): string | undefined {
    try {
      if (!this.prefsStore) return undefined;
      const val = this.prefsStore.getSync(key, '');
      return typeof val === 'string' ? val : '';
    } catch {
      return undefined;
    }
  }

  private writeText(key: string, value: string): void {
    this.writePref(key, value);
  }

  private restoreSubjects(): void {
    try {
      const saved = this.prefsStore?.getSync(KEY_SUBJECTS, '');
      if (typeof saved === 'string' && saved.length > 0) this.subjects.restore(saved);
    } catch {
      // The buttons of earlier notifications open their session then.
    }
  }

  private restoreNotices(): void {
    try {
      const saved = this.prefsStore?.getSync(KEY_PUBLISHED, '');
      if (typeof saved === 'string' && saved.length > 0) this.notices.restore(saved);
    } catch {
      return;
    }
    void this.forgetDismissed();
  }

  private async forgetDismissed(): Promise<void> {
    if (!canIUse('SystemCapability.Notification.Notification')) return;
    try {
      const shown = await notificationManager.getActiveNotifications();
      this.notices.keepShown(shown.map((request: notificationManager.NotificationRequest): number => request.id ?? 0));
    } catch {
      // They stay listed; taking one away that is not shown does nothing.
    }
  }

  private writePref(key: string, value: boolean | string): void {
    if (typeof value === 'string' && (key === KEY_EXPIRY || key === KEY_SHOWN_EXPIRY || key === KEY_REMOVED_EXPIRY)) {
      void this.saveExpiryState(key, value);
      return;
    }
    this.flushSubscriptionRemovals();
    if (this.savingApproval) {
      this.deferredPrefs.set(key, value);
      return;
    }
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
