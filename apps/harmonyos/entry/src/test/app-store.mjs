// The app's own store in Node, on a disk that outlives it and connected to one computer, `h1`.

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

import { appStoreFallbackError } from '../main/ets/state/LanguagePreferenceSync.ts';
import { formatRequestAnswerError } from '../main/ets/state/RequestAnswerFeedback.ts';
import { friendlyErrorWords, friendlyToastErrorWords } from '../main/ets/state/ErrorWords.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as agentSettings from '../main/ets/state/AgentSettingsModel.ts';
import { ATTACHMENT_COUNT, AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { joinDraftText, normalizeLoadedDraft, serializeDraftForStorage } from '../main/ets/state/DraftTypes.ts';
import { HostCallError, HostRequestNotStarted, HostSessions, isUnsentHostRequest } from '../main/ets/state/HostSessions.ts';
import { allowsNotificationKind } from '../main/ets/state/HostNotificationScope.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { transferQueuedShare } from '../main/ets/state/QueuedShareTransfer.ts';
import { SUBSCRIPTION_DATES } from '../main/ets/state/UsageSubscriptions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { ThreadReadAhead } from '../main/ets/state/ThreadReadAhead.ts';
import { encodeRoutineDraft, withRoutineRuns } from '../main/ets/state/RoutineProtocol.ts';
import { buildBotSpendParams, parseBotSpend } from '../main/ets/state/BotProtocol.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import * as subDraft from '../main/ets/state/SubSessionDraft.ts';
import * as notes from '../main/ets/state/WorkflowNote.ts';
import { fullAccessVerifyPrompt } from '../main/ets/yuyu/YuyuNewBotText.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { tabComputers } from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { yuyuSecurityText } from '../main/ets/yuyu/YuyuSecurityText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';

const SOURCE = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
  .replace(/^@Observed\r?\n/gm, ''))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');

/** `system` stands in for more of what the store imports. */
export function openApp(disk = new Map(), system = {}) {
  const app = { disk, calls: [], background: 0, uploads: 0, removed: [], answers: {} };
  class PreferencesDraftStorage {
    listPrefix(prefix) {
      return [...disk.keys()].filter(key => key.startsWith(prefix));
    }
    async removePrefix(prefix) {
      for (const key of disk.keys()) if (key.startsWith(prefix)) disk.delete(key);
    }
    read(id) {
      const v = disk.get(id);
      return v === undefined ? '' : (typeof v === 'string' ? v : JSON.stringify(v));
    }
    async write(id, encoded) {
      if (encoded === null) disk.delete(id);
      else if (id.endsWith('.unreadable')) disk.set(id, encoded);
      else disk.set(id, JSON.parse(encoded));
    }
  }
  const deps = {
    deviceInfo: {},
    systemDateTime: { getUptime: () => Date.now(), TimeType: { STARTUP: 0 } },
    cryptoFramework: { createMd(algorithm) {
      const hash = createHash(algorithm);
      return { updateSync: ({ data }) => hash.update(data), digestSync: () => ({ data: hash.digest() }) };
    } },
    ...kit, forgetHomeModes() {}, forgetBotChatOrder() {}, pruneBotChatOrdersForHost() { return false; }, SUBSCRIPTION_DATES, ...agentSettings, ...drafts, ...sends, ...subDraft, ...notes, ATTACHMENT_COUNT, AttachmentDraft, HostCallError,
    HostRequestNotStarted, HostSessions, isUnsentHostRequest, transferQueuedShare,
    joinDraftText, normalizeLoadedDraft, PreferencesDraftStorage,
    encodeRoutineDraft, personalAgentCopy, restoredTile, SessionSendCoordinator, ThreadReadAhead, withRoutineRuns, buildBotSpendParams, parseBotSpend, withSessionChanges, withThread,
    HarmonyChannelCompression: class {},
    currentHostStorageScope: () => 'official',
    relayRegions: { companyRelays: undefined },
    LiveHost: { pairingKey: id => JSON.stringify(['official', id, 0]) },
    deleteAppearancePref(key) { disk.delete(key); },
    appStoreFallbackError, formatRequestAnswerError, friendlyErrorWords, friendlyToastErrorWords,
    requestStrings: () => ({ requestGone: 'gone', requestsGone: '{n} gone' }),
    sessionStrings: () => ({ maybeArrived: '{host}' }),
    util: { generateRandomUUID: randomUUID },
    accountSession: { state: { status: 'signedOut' } },
    showAppToast: () => {},
    readDraft: (id) => structuredClone(disk.get(id) ?? { text: '', held: [] }),
    writeDraft: async (id, draft) => {
      const stored = serializeDraftForStorage(draft);
      if (stored.text.length === 0 && stored.attachments === undefined) disk.delete(id);
      else disk.set(id, structuredClone(stored));
    },
    beginOfflineShareLoad: () => ({ current: true }),
    savePendingShare: () => true,
    writeOfflineShares: async () => {},
    cleanupStagedShareFiles: () => {},
    attachmentName: (uri) => uri.split('/').pop(),
    prepareSharedFile: async () => ({ bytes: new Uint8Array(3), mimeType: 'text/plain', thumb: null }),
    finishInBackground: async (work) => {
      app.background++;
      try {
        return await work();
      } finally {
        app.background--;
      }
    },
    fullAccessVerifyPrompt, rpcFailureWords, targetComputerNotPairedText, yuyuSecurityText, tabComputers,
    allowsNotificationKind,
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: false } }) },
    securityLock: { mayChooseFullAccess: async () => true, confirmRoutineFullAccess: async () => true },
    ...system,
  };
  const store = new Function(...Object.keys(deps), `${SOURCE}\nreturn new AppStore();`)(...Object.values(deps));
  store.effectiveAppLanguage = () => 'en';
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }];
  store.connections.set('h1', { carriesBytes: true, personalAgentSupported: true });
  store.personalAgentSupportedByHost = { h1: true };
  store.clients.set('h1', {
    wire: new LiveSessions('h1', 'Mac'),
    async call(req) {
      app.calls.push({ method: req.method, params: req.params, background: app.background > 0 });
      if (req.method === 'attachments.add') {
        const name = req.params.source.name;
        return { attachment: { id: `up-${++app.uploads}`, name, type: 'text/plain' } };
      }
      if (req.method === 'attachments.remove') app.removed.push(req.params.id);
      if (req.method === 'bots.sendMain') return { botSendMain: { bot: store.bots[0], sessionId: 's-new' } };
      return app.answers[req.method] ?? {};
    },
  });
  app.store = store;
  return app;
}
