import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import * as choiceMenu from '../main/ets/state/ChoiceMenuModel.ts';
import { PublishedNotices } from '../main/ets/state/PublishedNotices.ts';
import * as subscriptionAlerts from '../main/ets/state/SubscriptionNotices.ts';
import { formatBotCount } from '../main/ets/state/BotCountText.ts';
import * as botFeedback from '../main/ets/state/BotActionFeedback.ts';
// The share sheet, the notification of a finished job and a Bot's settings (#408), pressed through on the
// app's own store. Every request is judged by the host's own checks.

import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { hostModule } from '../../../yuyu_kit/src/test/host-source.mjs';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import * as accessText from '../main/ets/yuyu/YuyuNewBotText.ts';
import { parseBotRequest, parseBotView } from '../main/ets/state/BotProtocol.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { SettingsScroll } from '../main/ets/state/SettingsScroll.ts';
import { settingsBack } from '../main/ets/state/SettingsTrail.ts';
import { notificationPermissionOption } from '../main/ets/state/NotificationActions.ts';
import * as noticeAnswers from '../main/ets/state/NotificationAnswers.ts';
import { movedBotChatsText } from '../main/ets/yuyu/YuyuBotMoveText.ts';
import { botActionErrorWords, shareRefusal } from '../main/ets/yuyu/YuyuBotRefusalText.ts';
import { personalAgentCopy, shareFailureReason, shareFailureText, shareFailureTitle } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { teamForPage, teamInFront } from '../main/ets/yuyu/YuyuTeamPageText.ts';
import { teamOverviewRows } from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { openApp } from './app-store.mjs';

const { createValidators } = await hostModule('agent-host/validate.ts');
const validators = createValidators('darwin', { personalAgentV1: true });

// What the computer's checks refused since the last test.
const invalid = [];
afterEach(() => assert.deepEqual(invalid.splice(0), []));

const copy = personalAgentCopy('en');
const settled = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate); };

const chatOf = (id, sessionId) =>
  ({ id, kind: id === 'main' ? 'main' : 'direct', sessionId, title: id, archived: false, createdAt: 1, updatedAt: 1 });
const rawBot = (id, name, more = {}) => ({
  id, name, handle: id.slice(4), description: '', agentId: 'claude-code', targets: [], roleMarkdown: '',
  scope: { level: 'commands', web: false }, status: 'idle', paused: false, createdAt: 1, updatedAt: 1,
  limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null, maxUnattendedRounds: null },
  notify: { waiting: true, done: true, failed: true },
  collab: { acceptHandoffs: true, private: false, exceptions: [] }, ...more,
});
const ASSISTANT = rawBot('bot-assist', 'My Assistant', { mainSessionId: 's-1', chats: [chatOf('main', 's-1')] });
const WRITER = rawBot('bot-writer', 'Writer');

/** A phone paired with one computer, whose Bots change as the host's do. */
function paired({ signal = 'connected', personal = 'bot-assist', bots = [ASSISTANT, WRITER], supported = true } = {}) {
  const told = [];
  const removed = [];
  const app = openApp(new Map(), {
    ...botFeedback, LiveHost: { pairingKey: id => id },
    showAppToast: (message) => told.push(message),
    cleanupStagedShareFiles: (uris) => removed.push(...uris),
    SharedFileError: class extends Error {}, botActionErrorWords, shareFailureText, shareRefusal,
  });
  const { store } = app;
  const mac = {
    store, told, removed, asked: [], refuse: null, muted: ['s-9'],
    bots: new Map(bots.map((bot) => [bot.id, structuredClone(bot)])),
    personal: { personalBotId: personal, routingMode: 'auto' },
  };
  const answers = {
    'bots.list': () => ({ bots: [...mac.bots.values()] }),
    'bots.update': ({ botId, changes }) => {
      const bot = mac.bots.get(botId);
      for (const [key, value] of Object.entries(changes)) {
        bot[key] = ['limits', 'notify', 'collab', 'routing'].includes(key) ? { ...bot[key], ...value } : value;
      }
      return bot;
    },
    'bots.setPaused': ({ botId, paused }) => Object.assign(mac.bots.get(botId), { paused }),
    'bots.resetMain': ({ botId }) => mac.bots.get(botId),
    'bots.setPersonal': (params) => Object.assign(mac.personal, {
      personalBotId: params.botId, ...(params.routingMode && { routingMode: params.routingMode }),
    }),
    'bots.sendMain': ({ botId }) => ({ bot: mac.bots.get(botId), sessionId: 's-new' }),
    'bots.sendChat': ({ botId }) => ({ bot: mac.bots.get(botId), sessionId: 's-1' }),
    'notifications.get': () => ({ choices: { muted: mac.muted } }),
    'notifications.set': ({ choices }) => ({ choices: { muted: mac.muted = choices.muted } }),
    'attachments.add': ({ source }) => ({
      id: mac.missingUploadId ? undefined : `up-${mac.asked.length}`, name: source.name, type: 'text/plain',
    }),
  };
  const client = new HostSessions('h1', 'Mac', async (raw, upload) => {
    if (store.hosts[0].signal !== 'connected') throw new Error('Not connected');
    const { id, method, params } = JSON.parse(raw);
    // The bytes travel beside the message, and the computer puts them back in their place.
    if (upload !== undefined) params.source.bytes = upload.buffer;
    const reply = (rest) => client.receive(JSON.parse(JSON.stringify({ id, ...rest })));
    let taken;
    try {
      // The desktop app answers for its own notifications and SSH servers, before the host is asked.
      taken = /^(notifications|sshVault)\./.test(method) ? params : validators[method](params);
    } catch (error) {
      invalid.push(`${method}: ${error.message}`);
      return reply({ type: 'error', error: { code: 'invalid_params', message: error.message } });
    }
    mac.asked.push([method, taken]);
    if (mac.refuse) return reply({ type: 'error', error: { code: 'internal', message: mac.refuse } });
    if (answers[method] === undefined) return reply({ type: 'error', error: { code: 'internal', message: 'No answer' } });
    return reply({ type: 'response', result: answers[method](taken) });
  }, update => {
    if (update.notificationsState) store.receiveUpdate('h1', update);
  });
  store.clients.set('h1', client);
  store.hosts = [{ id: 'h1', name: 'Mac', connection: signal === 'offline' ? 'offline' : 'direct', signal }];
  store.hostAgentsByHost = { h1: [{ id: 'pi', name: 'Pi' }] };
  store.connections.set('h1', { carriesBytes: true, personalAgentSupported: supported });
  store.personalAgentSupportedByHost = { h1: supported };
  store.personalBotIdByHost = { h1: personal };
  store.personalRoutingModeByHost = { h1: 'auto' };
  store.bots = bots.map((bot) => parseBotView(structuredClone(bot), 'h1'));
  store.connect = (next) => { store.hosts = [{ ...store.hosts[0], connection: 'direct', signal: next }]; };
  return mac;
}

const parts = {
  ...kit, ...botHelpers, personalAgentCopy, botActionErrorWords, scaledFont: (size) => size,
  BackStep: () => {},
  ListScroller: class { scrollToIndex() {} }, Scroller: class {}, setTimeout() {}, clearTimeout() {},
};
for (const path of ['theme/BotStrings.ets', 'theme/BotV2Strings.ets', 'components/Scrim.ets']) Object.assign(parts, load(path, parts));
const { SystemShareSheet } = load('components/SystemShareSheet.ets', parts);

const labels = (page) => controls(page).map(({ label }) => label);
async function press(page, label) {
  const found = controls(page).find((control) => control.label === label);
  assert.ok(found, `${label} is not among: ${labels(page).join(' | ')}`);
  found.press();
  await settled();
}

// MARK: Sharing

const pdfs = (count, from = 0) => Array.from({ length: count }, (_, i) =>
  ({ utd: 'com.adobe.pdf', uri: `file:///staged/f-${from + i}.pdf`, title: `f-${from + i}.pdf`, sizeBytes: 10 }));
const shared = (records, id = 'share-1') => kit.normalizeIncomingShareRecords(id, 1, records);
const note = { utd: 'general.plain-text', content: 'Quote for Li' };

/** The sheet as the app opens it, with what it told the app. */
function sharing(mac, payload) {
  const ends = [];
  const page = open(SystemShareSheet, {
    store: mac.store, palette: {}, lang: 'en', payload,
    onClose: (ending) => ends.push(ending),
    onOpenBot: (hostId, botId) => ends.push(`${hostId}/${botId}`),
    onOpenSession: (id) => ends.push(id),
    onPairComputer: () => ends.push('pair'),
  });
  return { page, ends };
}

const { sharePrimaryHandToIt: HAND, shareSecondaryDraft: DRAFT, shareCancel: CANCEL } = copy;

test('an all-oversized share counts equal filenames from different folders', () => {
  const files = pdfs(3).map((file, index) => ({
    ...file, title: index < 2 ? 'same.pdf' : 'other.pdf', sizeBytes: 30 * 1024 * 1024,
  }));
  const payload = shared(files);
  assert.deepEqual(payload.oversizedNames, ['same.pdf', 'same.pdf', 'other.pdf']);
  const { page } = sharing(paired(), payload);
  const text = textOn(page);
  assert.ok(text.includes(copy.shareOversizedNotice.replace('{name}', 'same.pdf') + ' × 2'));
  assert.ok(text.includes(copy.shareOversizedNotice.replace('{name}', 'other.pdf')));
});

test('discard names the edited share and only removes the version the user confirmed', async () => {
  for (const change of ['none', 'note', 'text', 'files', 'unanswered', 'newer', 'owner']) {
    const { store } = paired();
    const payload = shared([note, ...pdfs(1)]);
    const { page, ends } = sharing({ store }, payload);
    let item = { payload, owner: 'one', note: '', newSession: true, hostId: 'h1', projectPath: '/p' };
    page.saved = () => item;
    page.newSession = true;
    if (change === 'note') page.noteText = 'New instructions';
    const key = store.newDraftKey(payload.id);
    store.drafts.replace(key, {
      shareSends: change === 'unanswered' ? [{ hostId: 'h1', projectPath: '/p' }] : undefined,
      held: [], sharedFileIds: ['a'], text: change === 'text' ? 'Edited quote' : note.content,
      attachments: change === 'files' ? [] : [{ id: 'a', name: 'f-0.pdf', type: 'application/pdf' }],
    });
    if (change === 'owner' || change === 'newer') store.setDraft(key, 'Edited quote');
    const prompts = [];
    let answer = Promise.withResolvers();
    page.getUIContext = () => ({ getPromptAction: () => ({
      showDialog: (options) => { prompts.push(options); return answer.promise; },
    }) });
    await press(page, copy.shareDiscard);
    if (change === 'none') {
      assert.deepEqual(ends, ['discarded']);
      assert.deepEqual(prompts, []);
      continue;
    }
    assert.deepEqual(ends, []);
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].message.includes(change === 'files' ? 'f-0.pdf' :
      change === 'note' ? 'New instructions' : change === 'unanswered' ? note.content : 'Edited quote'));
    answer.resolve({ index: 0 });
    await settled();
    assert.deepEqual(ends, []);
    answer = Promise.withResolvers();
    await press(page, copy.shareDiscard);
    if (change === 'newer') store.setDraft(key, 'A later edit');
    if (change === 'owner') item = { ...item, owner: 'two' };
    answer.resolve({ index: 1 });
    await settled();
    assert.deepEqual(ends, ['newer', 'owner'].includes(change) ? [] : ['discarded']);
  }
});

test('share errors stay above the draft button and reserve room as the message grows', () => {
  const { page } = sharing(paired(), shared([note, ...pdfs(20)]));
  page.saved = () => page.payload;
  page.outerHeight = 490;
  const header = all(page, 'Column').find(c => c.onAreaChange);
  header.onAreaChange[0]({}, { height: 80 });
  const height = () => all(page, 'Scroll')[0].constraintSize[0].maxHeight;
  const before = height();
  page.submitError = copy.shareNotStored;
  const words = textOn(page);
  assert.ok(words.includes(copy.shareDiscard));
  assert.ok(words.indexOf(copy.shareDiscard) < words.indexOf(page.submitError));
  assert.ok(words.indexOf(page.submitError) < words.lastIndexOf(DRAFT));
  const warning = all(page, 'Row').find(row => row.onAreaChange);
  warning.onAreaChange[0]({}, { height: 180 });
  assert.equal(height(), before - 180);
  page.submitError = '';
  assert.equal(height(), before);
});

test('a failed draft write keeps the share open and retries without repeating text or uploads', async () => {
  for (const bots of [[], [ASSISTANT], [WRITER]]) {
    const mac = paired({ bots, personal: bots[0]?.id ?? null });
    mac.store.sessions = [{ id: 'h1/s-1', hostId: 'h1', hostName: 'Mac', title: 'Draft', updatedAt: 1, origin: 'user' }];
    const { page, ends } = sharing(mac, shared([note, ...pdfs(20)]));
    const id = bots[0] === WRITER ? 'h1/bot:bot-writer' : 'h1/s-1';
    mac.store.setDraft(id, 'Before');
    const writes = [];
    mac.store.draftStorage.write = async (key, data) => {
      writes.push(JSON.parse(data));
      if (writes.length === 1) throw new Error('Disk full');
    };
    await press(page, DRAFT);
    assert.deepEqual(ends, []);
    assert.equal(page.submitError, copy.shareNotStored);
    assert.equal(writes.length, 1);
    await press(page, DRAFT);
    assert.equal(ends[0], 'drafted');
    assert.equal(writes.length, 2);
    assert.equal(writes[1].text, 'Before\n\nQuote for Li');
    assert.equal(writes[1].attachments.length, 20);
    assert.equal(mac.asked.filter(([method]) => method === 'attachments.add').length, 20);
  }
});

test('a replaced computer offers removal and explains how to share again in both languages', async () => {
  const mac = paired({ signal: 'offline' });
  const { store } = mac;
  store.savedHosts.set('h1', { id: 'h1' });
  await sharing(mac, shared([note])).page.submitHandToIt();
  store.hostPairingKey = () => JSON.stringify(['official', 'h1', 'repaired']);
  await store.flushOfflineBotShares('h1');
  const { BotShareQueueCard } = load('components/BotShareQueueCard.ets', { ...parts, shareFailureReason, shareFailureTitle });
  for (const lang of ['en', 'zh']) {
    const card = open(BotShareQueueCard, { store, palette: {}, lang, shares: store.offlineBotShares });
    const words = personalAgentCopy(lang);
    assert.match(textOn(card), lang === 'zh' ? /没送到/ : /not delivered/i);
    assert.match(textOn(card), lang === 'zh' ? /这台电脑重新配对过，请重新分享/ : /paired again.*share/i);
    assert.ok(!labels(card).includes(words.shareRetry));
    assert.ok(labels(card).includes(words.shareQueueRemove));
    if (lang === 'zh') await press(card, words.shareQueueRemove);
  }
  assert.deepEqual(store.offlineBotShares, []);
  assert.deepEqual(mac.asked, []);
});

test('a share goes to the assistant while its computer is there', async () => {
  const mac = paired();
  const { page, ends } = sharing(mac, shared([note, ...pdfs(1)]));
  assert.deepEqual(labels(page), ['', CANCEL, copy.shareNewSession, 'My Assistant', 'Writer', DRAFT, HAND]);
  all(page, 'TextInput')[0].onChange[0]('Use the old template');
  await press(page, HAND);
  assert.deepEqual(ends, ['handed_over', 'h1/bot-assist']);
  assert.deepEqual(mac.asked.map(([method]) => method), ['attachments.add', 'bots.sendChat']);
  const sent = mac.asked[1][1];
  assert.deepEqual([sent.botId, sent.chatId], ['bot-assist', 'main']);
  assert.deepEqual(sent.content.map((part) => part.text ?? part.ref.kind).sort(),
    ['Use the old template\n\nQuote for Li', 'attachment']);
  assert.deepEqual(mac.store.offlineBotShares, []);
});

test('a shared file with an unreadable receipt waits for a manual retry', async () => {
  const mac = paired();
  mac.missingUploadId = true;
  const { page } = sharing(mac, shared([note, ...pdfs(1)]));
  await press(page, HAND);
  await mac.store.refreshBots('h1');
  await settled();
  const writes = () => mac.asked.filter(([method]) => ['attachments.add', 'bots.sendChat'].includes(method));
  assert.deepEqual(writes().map(([method, params]) => [method, params.source?.bytes.byteLength]),
    [['attachments.add', 3]]);
  const [item] = kit.parseStoredBotShares(JSON.stringify(mac.store.offlineBotShares));
  assert.equal(item.status, 'failed');
  assert.equal(item.failure.kind, 'attachment_uncertain');
  assert.deepEqual(item.fileUris, [pdfs(1)[0].uri]);
  assert.deepEqual(mac.removed, []);
  assert.match(mac.told.at(-1), /attachment.*check/i);
  assert.match(shareFailureText(item, ASSISTANT.name, 'zh'), /附件.*核实/);

  mac.missingUploadId = false;
  await mac.store.retryOfflineBotShare(item.id);
  assert.deepEqual(writes().map(([method]) => method), ['attachments.add', 'attachments.add', 'bots.sendChat']);
  assert.deepEqual(mac.removed, item.fileUris);
});

test('a share goes to the Bot that was picked, also one without a chat, and into its draft', async () => {
  const mac = paired();
  const first = sharing(mac, shared([note]));
  await press(first.page, 'Writer');
  await press(first.page, HAND);
  assert.deepEqual(mac.asked.map(([method, { botId }]) => [method, botId]), [['bots.sendMain', 'bot-writer']]);
  assert.deepEqual(first.ends, ['handed_over', 'h1/bot-writer']);

  mac.asked.length = 0;
  const second = sharing(mac, shared([note, ...pdfs(1)]));
  await press(second.page, DRAFT);
  assert.deepEqual(mac.asked.map(([method]) => method), ['attachments.add']);
  assert.deepEqual(second.ends, ['drafted', 'h1/bot-assist']);
  assert.equal(mac.store.loadDraft('h1/s-1').text, 'Quote for Li');
});

for (const signal of ['connecting', 'offline']) {
  test(`a share waits for a computer that is ${signal}, and goes once it is there`, async () => {
    const mac = paired({ signal });
    const { page, ends } = sharing(mac, shared([note, ...pdfs(2)]));
    const waiting = signal === 'connecting'
      ? copy.shareConnectingBanner.replace('{host}', 'Mac') : copy.shareOfflineBanner;
    assert.ok(textOn(page).includes(waiting), textOn(page));
    // Its files need the computer, so they cannot go into a draft yet; words alone can.
    assert.ok(textOn(page).includes(copy.shareDraftNeedsComputer));
    assert.ok(!labels(page).includes(DRAFT) && labels(sharing(mac, shared([note])).page).includes(DRAFT));

    await press(page, HAND);
    assert.deepEqual([ends, mac.asked], [['handed_over', 'h1/bot-assist'], []]);
    assert.equal(mac.told.length, 1);
    mac.store.connect('connected');
    await mac.store.flushOfflineBotShares('h1');
    await settled();
    assert.deepEqual(mac.asked.map(([method]) => method), ['attachments.add', 'attachments.add', 'bots.sendChat']);
  });
}

test('of more than 20 shared files 20 go, and the sheet says how many do not', async () => {
  const mac = paired();
  const { page } = sharing(mac, shared(pdfs(23)));
  assert.ok(textOn(page).includes(copy.shareLimitDroppedNotice.replace('{n}', '3')), textOn(page));
  await press(page, HAND);
  assert.equal(mac.asked.filter(([method]) => method === 'attachments.add').length, 20);
  assert.equal(mac.asked.at(-1)[1].content.filter(({ type }) => type === 'ref').length, 20);
});

test('without an assistant a share goes to another Bot, and without Bots to a session', async () => {
  const none = paired({ personal: null });
  const { page } = sharing(none, shared([note]));
  assert.ok(labels(page).includes(HAND) && textOn(page).includes(copy.shareHintSpecialist));

  for (const mac of [paired({ bots: [], personal: null }), paired({ supported: false })]) {
    mac.store.sessions = ['s-8', 's-9'].map((id, index) =>
      ({ id: `h1/${id}`, hostId: 'h1', hostName: 'Mac', title: id, updatedAt: index, origin: 'user' }));
    const session = sharing(mac, shared([note]));
    assert.deepEqual(labels(session.page), ['', CANCEL, copy.shareNewSession, 's-9 Mac check', 's-8 Mac', DRAFT]);
    await press(session.page, 's-8 Mac');
    await press(session.page, DRAFT);
    assert.deepEqual(session.ends, ['drafted', 'h1/s-8']);
    assert.equal(mac.store.loadDraft('h1/s-8').text, 'Quote for Li');
  }

  const empty = paired({ bots: [], personal: null });
  assert.deepEqual(labels(sharing(empty, shared([note])).page), ['', CANCEL, copy.shareNewSession]);
  empty.store.hosts = [];
  const unpaired = sharing(empty, shared([note]));
  await press(unpaired.page, copy.sharePairComputerAction);
  assert.deepEqual(unpaired.ends, ['cancelled', 'pair']);
});

test('an unknown account prompts another share after sign-in even without a paired computer', () => {
  const mac = paired();
  mac.store.hosts = [];
  const { page } = sharing(mac, null);
  page.loadError = 'login';
  assert.match(textOn(page), /Sign in, then share again/);
  assert.ok(!labels(page).includes(copy.sharePairComputerAction));
  page.lang = 'zh';
  assert.match(textOn(page), /登录好以后，再分享一次/);
});

test('a share that takes the place of another is the one on screen', () => {
  const { page } = sharing(paired(), shared([note, ...pdfs(1)]));
  assert.match(textOn(page), /Quote for Li/);
  page.payload = shared([{ utd: 'general.plain-text', content: 'Lunch at noon' }], 'share-2');
  assert.match(textOn(page), /Lunch at noon/);
  assert.doesNotMatch(textOn(page), /Quote for Li/);
});

// MARK: The notification of a finished job

/** The app's root page on this store, with the system's notifications given by the test. */
function phone(mac) {
  const published = [];
  const system = {
    ...parts, ...noticeAnswers, ...subscriptionAlerts, PublishedNotices, notificationPermissionOption,
    canIUse: () => true, hilog: { warn() {} }, AppStorage: { setOrCreate() {}, get() {} },
    NOTIFICATION_STATE_KEY: 'n', NOTIFICATION_INLINE_REPLY_KEY: 'r',
    preferences: { getPreferencesSync: () => ({ getSync: (_, or) => or, putSync() {}, flush: async () => {} }) },
    util: { generateRandomUUID: () => `button-${published.length}` },
    wantAgent: { OperationType: {}, WantAgentFlags: {}, getWantAgent: async (info) => info.wants[0] },
    notificationManager: {
      addSlot: async () => {}, isNotificationEnabledSync: () => true, SlotType: {}, ContentType: {},
      publish: async (request) => published.push(request),
    },
    themeSoundPlayer: { hasSound: () => false },
    systemTabletStrings: () => ({ notifActionOpen: 'Open', notifActionMute: 'Mute' }),
  };
  const { NotificationController } = load('state/NotificationController.ets', system);
  const controller = new NotificationController();
  controller.initialize({});
  const { Index } = load('pages/Index.ets', {
    ...system, IOS_PARITY_UI: false, teamForPage, teamInFront, teamOverviewRows, notificationController: controller,
    backSteps: new BackSteps(), SettingsScroll, settingsBack,
    resolveLanguage: () => 'en', deviceCache: () => undefined, artifactTitles: undefined,
    botAvatarImageStore: undefined, instanceStore: { activePolicy: () => ({}), markServerChosen() {} },
    themeStore: { attachUIContext() {}, initialize() {}, refresh: async () => {} },
    $rawfile: () => '', stringsFor: () => ({ language: 'en' }), $r: () => '',
    emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: false }),
    appUpdateStore: { checkForUpdates() {} },
  });
  const index = Object.assign(new Index.struct(), { store: mac.store });
  // Only what the page asks of the finished turns is wanted from its start.
  for (const name of ['attachArtifactTitles', 'attachBotAvatarImages', 'loadAppearance', 'setDesktopLocked',
    'loadOfflineBotShares', 'restoreHosts', 'syncNotificationsNow', 'saveStarRecord']) mac.store[name] = () => {};
  for (const name of ['onInstanceStateChanged', 'syncStatusBar', 'syncHostForeground', 'syncActiveMainTab', 'syncHostNetwork',
    'syncHostAccount', 'applyDemoLaunch', 'consumePairingLink', 'consumeDeepLink', 'consumeNotificationAction',
    'consumeSystemShare']) index[name] = () => {};
  index.getUIContext = () => ({ setKeyboardAvoidMode() {}, getFont: () => ({ registerFont() {} }) });
  index.aboutToAppear();
  const tap = async (want) => {
    const press = controller.takePress(want.parameters ?? {});
    if (press !== null) await index.handleNoticePress(press);
    else {
      const link = kit.parseExternalDeepLink(want.uri ?? '');
      if (link !== null) index.routeExternalDeepLink(link);
    }
    await settled();
    return index.navStack.at(-1);
  };
  return { published, tap };
}

const QUOTE = {
  kind: 'artifact', artifactId: 'art_quote1', version: 2, title: 'Quote', artifactType: 'sheet', hostId: null, projectPath: '',
};
const job = (status, more = {}) => parseBotRequest({
  id: 'req-1', botId: 'bot-writer', title: 'Quote for Li', prompt: 'Quote', status, summary: 'Priced as last time.',
  source: { kind: 'handoff', handoffId: 'ho-1' }, createdAt: 1, updatedAt: 1, ...more,
}, 'h1');
const HANDED_OVER = {
  ...ASSISTANT, chats: [chatOf('main', 's-1'), chatOf('c-2', 's-2')],
  handoffs: [{ id: 'ho-1', fromBotId: 'bot-assist', toBotId: 'bot-writer', fromSessionId: 's-2', title: 'Quote for Li', status: 'running' }],
};

/** The assistant's second chat gave the Writer a job, which is now done. */
async function finished(given, more = {}) {
  const mac = paired({ bots: [HANDED_OVER, WRITER], ...given });
  const app = phone(mac);
  mac.store.upsertBotRequest(job('running'));
  mac.store.upsertBotRequest(job('delivered', { deliverables: [QUOTE], ...more }));
  await settled();
  assert.equal(app.published.length, 1);
  const [{ content, wantAgent, actionButtons }] = app.published;
  return { mac, ...app, text: content.normal, body: wantAgent, buttons: new Map(actionButtons.map((b) => [b.title, b.wantAgent])) };
}

for (const signal of ['connected', 'connecting', 'offline']) {
  test(`the notification of a finished job leads to its result, its artifact and silence: ${signal}`, async () => {
    const { mac, tap, text, body, buttons } = await finished();
    mac.store.connect(signal);
    assert.deepEqual([text.title, text.text], ['Writer returned a result', 'Quote: Priced as last time.']);
    assert.deepEqual([...buttons.keys()], [copy.notifViewArtifactAction, 'Mute']);

    // The chat that asked for it, which is not the assistant's first.
    const chat = await tap(body);
    assert.deepEqual([chat.kind, chat.botId, chat.chatId, chat.revealRequestId], ['bot_chat', 'bot-assist', 'c-2', 'req-1']);
    const viewer = await tap(buttons.get(copy.notifViewArtifactAction));
    assert.deepEqual([viewer.kind, viewer.artifact.id, viewer.artifact.version, viewer.artifact.kind, viewer.artifactBotId],
      ['artifact_viewer', 'art_quote1', 2, 'sheet', 'bot-assist']);

    const after = await tap(buttons.get('Mute'));
    // What was silent stays so. Without the computer the chat opens, to mute it from there later.
    assert.deepEqual(mac.muted, signal === 'connected' ? ['s-9', 's-2'] : ['s-9']);
    assert.equal(mac.store.isSessionMuted('h1/s-2'), signal === 'connected');
    assert.equal(after.kind, signal === 'connected' ? 'artifact_viewer' : 'session');
  });
}

test('a finished job without an artifact opens its chat, also without an assistant, its Bot or its details', async () => {
  const file = { kind: 'file', name: 'quote.pdf', relativePath: 'quote.pdf', bytes: 10, hostId: null };
  const { tap, buttons } = await finished({ personal: null }, { deliverables: [file] });
  assert.deepEqual([...buttons.keys()], ['Open', 'Mute']);
  assert.equal((await tap(buttons.get('Open'))).chatId, 'c-2');

  // The hand-off is not loaded, so the Bot that did the job is all there is.
  const alone = await finished({ bots: [WRITER], personal: null });
  assert.deepEqual([(await alone.tap(alone.body)).botId, alone.navStack], ['bot-writer', undefined]);
});

// MARK: A Bot's settings

// The switches on the page as it was last drawn, each with what it was given.
let switches = [];
const { BotSettingsPage } = load('pages/BotSettingsPage.ets', {
  HostCallError,
  securityLock: { mayChooseFullAccess: async () => true }, ...accessText,
  ...parts, ...load('components/ChoiceMenu.ets', choiceMenu), friendlyErrorWords, formatBotCount, ...botFeedback,
  HostSwitch: (props) => switches.push(props), saveBotExportZip: async () => 'saved',
  botHandoffState: botHelpers.botHandoffState, botHasDeliveryRules: () => false, movedBotChatsText,
});

/** The settings of a Bot, the dialogs they open and where they lead. */
function settings(mac, botId = 'bot-assist') {
  const dialogs = [];
  const led = [];
  const { store } = mac;
  store.hosts = [...store.hosts, { id: 'h2', name: 'Studio', connection: 'direct', signal: 'connected' }];
  store.hostAgentsByHost = { h1: [{ id: 'claude-code', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }] };
  store.agentOptionsFor = () => ({ agentId: 'claude-code', config: [
    { category: 'model', choices: [{ value: 'opus', name: 'Opus' }] },
    { category: 'thought_level', choices: [{ value: 'high', name: 'High' }] },
  ] });
  const lead = (name) => (...args) => led.push([name, ...args]);
  const page = open(BotSettingsPage, {
    store, hostId: 'h1', botId, palette: {}, strings: { language: 'en' },
    getUIContext: () => ({ showAlertDialog: (dialog) => dialogs.push(dialog), getHostContext() {} }),
    ...Object.fromEntries(['onBack', 'onDeleted', 'onOpenPanel', 'onOpenChat', 'onOpenSession', 'onOpenRoutine', 'onOpenChannel',
      'onOpenWebhook'].map((name) => [name, lead(name)])),
  });
  return { page, dialogs, led };
}
const switchesOn = (page) => {
  switches = [];
  textOn(page);
  return switches;
};

const GRANTS = [
  { kind: 'folder', path: '/Users/me/work', level: 'edits', hostId: null },
  { kind: 'computer', level: 'read', hostId: null },
];

test('a second change in a Bot\'s settings keeps the first', async () => {
  const mac = paired({ bots: [ASSISTANT, { ...WRITER, grants: GRANTS }] });
  const { page } = settings(mac, 'bot-writer');
  textOn(page);
  for (const choice of ['3 sessions', '50 sessions']) await press(page, choice);
  const { limits } = mac.bots.get('bot-writer');
  assert.deepEqual([limits.maxConcurrent, limits.maxDaily], [3, 50]);

  // The seven switches: the assistant, automatic hand-offs, two of who may call it and three notifications.
  // Toggle private last because turning private on hides Accept handoffs (7 -> 6 switches).
  assert.equal(switchesOn(page).length, 7);
  for (const at of [1, 2, 4, 5, 6, 3]) await switchesOn(page)[at].change(!switchesOn(page)[at].on);
  assert.equal(switchesOn(page).length, 6);
  const { routing, collab, notify } = mac.bots.get('bot-writer');
  assert.equal(routing.acceptAutoRoute, false);
  assert.deepEqual([collab.acceptHandoffs, collab.private], [false, true]);
  assert.deepEqual(notify, { waiting: false, done: false, failed: false });
  for (const { on, current } of switchesOn(page)) assert.equal(current(), on);
  // And back.
  await switchesOn(page)[1].change(true);
  assert.equal(mac.bots.get('bot-writer').routing.acceptAutoRoute, true);

  await switchesOn(page)[0].change(true);
  assert.equal(mac.personal.personalBotId, 'bot-writer');
  assert.equal(switchesOn(page)[0].on, true);
});

test('what is typed in a Bot\'s specialties stays when its name is opened', async () => {
  const mac = paired();
  const { page } = settings(mac, 'bot-writer');
  all(page, 'TextInput')[0].onChange[0]('quotes, letters');
  await controls(page).find(({ label }) => label.startsWith('Writer @writer')).press();
  assert.equal(page.identitySheetOpen, true);
  await press(page, 'Save');
  assert.deepEqual(mac.bots.get('bot-writer').routing.specialties, ['quotes', 'letters']);
});

/** Presses everything on a new page each time, and gives what came of it. */
async function pressAll(given, refuse = null) {
  const results = [];
  for (let at = 0, count = 1; at < count; at++) {
    const mac = paired({ bots: [ASSISTANT, { ...WRITER, grants: GRANTS, chats: [chatOf('main', 's-3')], mainSessionId: 's-3' }], ...given });
    const { page, dialogs, led } = settings(mac, 'bot-writer');
    page.specialtiesDraft = 'quotes';
    await settled();
    const found = controls(page);
    count = found.length;
    mac.asked = [];
    mac.told.length = 0;
    mac.refuse = refuse;
    const state = () => JSON.stringify(Object.entries(page).filter(([, value]) => typeof value !== 'object' && typeof value !== 'function'));
    const old = state();
    found[at].press();
    for (const { secondaryButton } of dialogs) secondaryButton.action();
    await settled();
    results.push({ label: found[at].label, asked: mac.asked, told: [...mac.told], led, moved: state() !== old });
  }
  return results;
}

for (const signal of ['connected', 'connecting', 'offline']) {
  test(`nothing in a Bot's settings can be pressed in vain: ${signal}`, async () => {
    const results = await pressAll({ signal });
    // The part the page is already at.
    assert.equal(results.splice(results.findIndex(({ label }) => label === 'Role'), 1).length, 1);
    assert.deepEqual(results.filter(({ asked, led, moved }) => asked.length + led.length === 0 && !moved).map(({ label }) => label), []);
    if (signal !== 'connected') assert.deepEqual(results.flatMap(({ asked }) => asked), []);
    else assert.ok(results.filter(({ asked }) => asked.length > 0).length > 30, `${results.length}`);
  });
}

test('a Bot\'s settings say why the computer refused a change', async () => {
  const results = await pressAll({}, 'The disk is full');
  const refused = results.filter(({ asked }) => asked.length > 0);
  assert.ok(refused.length > 30);
  assert.deepEqual(refused.filter(({ told }) => !/disk is full/.test(told.join())).map(({ label }) => label), []);
});


test('BotSettingsPage labels cancelled and expired handoffs distinctly instead of Failed', () => {
  const palette = {
    ink: '#111', ink2: '#444', ink3: '#777', subtle: '#eee',
    success: '#0a0', successTint: '#efe', dangerStrong: '#c00', dangerTint: '#fee',
    att: '#b50', attTint: '#ffe', warning: '#b60', warningTint: '#ffd',
    card: '#fff', line: '#ddd', lineSubtle: '#eee', desk: '#fafafa',
    control: '#06c', primaryBg: '#111', primaryInk: '#fff',
  };
  const handoffs = [
    {
      id: 'ho-cancelled',
      fromBotId: 'bot-assist',
      toBotId: 'bot-writer',
      title: 'Cancelled task',
      status: 'failed',
      summary: 'Task "Cancelled task" was cancelled.',
      createdAt: 100,
      endedAt: 200,
    },
    {
      id: 'ho-expired',
      fromBotId: 'bot-assist',
      toBotId: 'bot-writer',
      title: 'Expired task',
      status: 'failed',
      summary: 'Task "Expired task" expired.',
      createdAt: 101,
      endedAt: 201,
    },
    {
      id: 'ho-expired-by-req',
      fromBotId: 'bot-assist',
      toBotId: 'bot-writer',
      title: 'Expired via request',
      status: 'failed',
      createdAt: 102,
      endedAt: 202,
    },
    {
      id: 'ho-failed',
      fromBotId: 'bot-assist',
      toBotId: 'bot-writer',
      title: 'Broken task',
      status: 'failed',
      summary: 'Task "Broken task" failed.',
      createdAt: 103,
      endedAt: 203,
    },
  ];
  const requests = [
    {
      id: 'req-exp',
      hostId: 'h1',
      botId: 'bot-writer',
      status: 'expired',
      updatedAt: 202,
      endedAt: 202,
      source: { kind: 'handoff', handoffId: 'ho-expired-by-req' },
    },
  ];

  for (const [lang, expectedCancelled, expectedExpired, expectedFailed] of [
    ['zh-CN', '已取消', '已过期', '失败'],
    ['en', 'Cancelled', 'Expired', 'Failed'],
  ]) {
    const mac = paired({
      bots: [{ ...ASSISTANT, handoffs }, WRITER],
      requests,
    });
    const { store } = mac;
    store.botRequests = requests;
    const page = open(BotSettingsPage, {
      store,
      hostId: 'h1',
      botId: 'bot-assist',
      palette,
      strings: { language: lang },
    });
    page.activeSection = 'collab';
    const shown = textOn(page);
    assert.ok(shown.includes(expectedCancelled), `${lang}: expected "${expectedCancelled}" in handoffs, got: ${shown}`);
    assert.ok(shown.includes(expectedExpired), `${lang}: expected "${expectedExpired}" in handoffs, got: ${shown}`);
    assert.ok(shown.includes(expectedFailed), `${lang}: expected "${expectedFailed}" in handoffs, got: ${shown}`);
    assert.equal(page.handoffStatusText(handoffs[0]), expectedCancelled);
    assert.equal(page.handoffStatusText(handoffs[1]), expectedExpired);
    assert.equal(page.handoffStatusText(handoffs[2]), expectedExpired);
    assert.equal(page.handoffStatusText(handoffs[3]), expectedFailed);
    // Cancelled & expired use neutral muted ink/tint, not failure danger red.
    assert.equal(page.handoffStatusInk(handoffs[0]), palette.ink3);
    assert.equal(page.handoffStatusTint(handoffs[0]), palette.subtle);
    assert.equal(page.handoffStatusInk(handoffs[1]), palette.ink3);
    assert.equal(page.handoffStatusTint(handoffs[1]), palette.subtle);
    assert.equal(page.handoffStatusInk(handoffs[3]), palette.dangerStrong);
    assert.equal(page.handoffStatusTint(handoffs[3]), palette.dangerTint);
    page.aboutToDisappear?.();
  }
});

test('sharing shows three recent projects across online computers and rechecks the chosen path', async () => {
  const mac = paired();
  const { store } = mac;
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Laptop' },
    { id: 'h3', name: 'Offline', signal: 'offline', connection: 'offline' });
  store.hostAgentsByHost.h2 = [];
  const projects = [1, 3, 5, 7].map(lastOpenedAt => ({
    name: 'App ' + lastOpenedAt, path: '/' + lastOpenedAt, lastOpenedAt,
  }));
  store.hostProjectsByHost = {
    h1: [{ name: 'Also', path: '/1', lastOpenedAt: 6 }],
    h2: [...projects, { ...projects[0], missing: true, lastOpenedAt: 9 },
      { ...projects[1], archivedAt: 1, lastOpenedAt: 8 }],
    h3: [{ name: 'Hidden', path: '/offline', lastOpenedAt: 10 }],
  };
  const reads = [];
  store.listProjects = async (id, strict) => { reads.push([id, strict]); return projects; };
  const { page } = sharing(mac, shared([note]));
  const rows = () => labels(page).filter(label => label.includes(' · /'));
  assert.deepEqual(rows(), ['App 7 Laptop · /7', 'Also Mac · /1', 'App 5 Laptop · /5']);
  await press(page, 'All projects');
  assert.deepEqual(rows().slice(3), ['App 3 Laptop · /3', 'App 1 Laptop · /1']);
  assert.deepEqual(reads, []);
  await press(page, 'App 1 Laptop · /1');
  assert.deepEqual(reads, [['h2', true]]);
  assert.equal(page.selectedHostId, 'h2');
  assert.equal(page.projectPath, '/1');
  assert.ok(rows().includes('App 1 Laptop · /1'));
  assert.ok(labels(page).includes(copy.shareEdit));
  assert.ok(!labels(page).includes(HAND));
  assert.deepEqual(mac.asked, []);
  await press(page, 'Laptop');
  assert.equal(rows().length, 3);
  page.lang = 'zh-CN';
  await press(page, '全部项目');
  assert.equal(rows().length, 4);
});

test('a share picks an agent per computer and ignores actions from the previous menu', async () => {
  const mac = paired();
  const { store } = mac;
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Laptop' });
  store.listProjects = async () => [{ name: 'App', path: '/app' }];
  store.hostAgentsByHost = {
    h1: [{ id: 'pi', name: 'Pi' }, { id: 'codex', name: 'Codex' }],
    h2: [{ id: 'other', name: 'Other' }],
  };
  const payload = shared([note]);
  let record = { owner: 'me', payload, note: '', hostId: '', projectPath: '', newSession: false };
  const openShare = () => open(SystemShareSheet, {
    store, palette: {}, lang: 'en', payload, saved: () => record,
    save: next => { record = next; return true; },
  });
  const page = openShare();
  store.hostRichAgentsByHost = { h1: [{ id: 'codex', account: { id: 'first' } }] };
  store.defaultStartAgentForHost = () => store.hostAgentsByHost.h1[1];
  const menu = () => all(page, 'Row').find(row => row.bindMenu)?.bindMenu[0];
  await press(page, copy.shareNewSession);
  await press(page, 'Mac');
  assert.equal(menu(), undefined);
  await press(page, 'App Mac · /app');
  assert.equal(record.agentId, undefined);
  assert.ok(textOn(page).includes('Codex'));
  const choices = menu();
  assert.deepEqual(choices?.map(item => item.value), ['Pi', 'Codex']);
  choices[1].action();
  assert.equal(record.agentAccountId, 'first');
  assert.equal(record.payload.agentAccountId, undefined);
  assert.equal(record.agentId, 'codex');
  assert.ok(textOn(page).includes('Codex'));
  await press(page, 'Laptop');
  await press(page, 'App Laptop · /app');
  choices[0].action();
  assert.equal(menu(), undefined);
  assert.equal(record.agentId, undefined);
  await press(page, 'Mac');
  await press(page, 'App Mac · /app');
  assert.equal(record.agentId, 'codex');
  page.aboutToDisappear();
  // The cached list can be older than the choice. It must not silently replace the agent on disk.
  const available = store.hostAgentsByHost.h1;
  store.hostAgentsByHost = { h1: available.slice(0, 1) };
  const restored = openShare();
  await settled();
  assert.equal(record.agentId, 'codex');
  store.hostAgentsByHost = { h1: available };
  assert.ok(textOn(restored).includes('Codex'));
  assert.deepEqual(mac.asked, []);
});

test('choosing New session with an assistant hides handoff until another destination is chosen', async () => {
  const mac = paired();
  const { page, ends } = sharing(mac, shared([note]));
  mac.store.listProjects = async () => [{ name: 'Project', path: '/p' }];
  await press(page, copy.shareNewSession);
  assert.ok(!labels(page).includes(HAND));
  await press(page, 'Mac');
  await press(page, 'Project Mac · /p');
  assert.ok(labels(page).includes(copy.shareEdit));
  await page.submitHandToIt();
  assert.deepEqual(mac.asked, []);
  await press(page, CANCEL);
  assert.deepEqual(ends, ['paused']);
});

test('an incoming share can choose a session even with a personal Bot', async () => {
  const mac = paired();
  mac.store.sessions = ['first', 'second'].map((id, updatedAt) => ({
    id: `h1/${id}`, hostId: 'h1', hostName: 'Mac', title: id, updatedAt, origin: 'user',
  }));
  const { page, ends } = sharing(mac, shared([note]));
  assert.ok(labels(page).includes(HAND));
  await press(page, 'first Mac');
  assert.ok(!labels(page).includes(HAND));
  assert.equal(page.canSubmitNow(), false);
  await press(page, 'Writer');
  assert.ok(labels(page).includes(HAND));
  await press(page, 'first Mac');
  mac.store.sessions = mac.store.sessions.slice(1);
  assert.equal(page.canSaveDraft(), false);
  await press(page, 'second Mac');
  await press(page, DRAFT);
  assert.deepEqual(ends, ['drafted', 'h1/second']);
  assert.equal(mac.store.loadDraft('h1/second').text, 'Quote for Li');
  assert.deepEqual(mac.asked, []);
});

for (const action of ['handed_over', 'drafted']) {
  test('a completed ' + action + ' share stays private when access changes', async () => {
    const mac = paired({ signal: 'offline' });
    const { page, ends } = sharing(mac, shared([note]));
    mac.store.connections.get('h1').setDesktopLocked = () => {};
    const complete = Promise.withResolvers();
    const started = Promise.withResolvers();
    const method = action === 'drafted' ? 'saveSharedToDraft' : 'handOverToBot';
    mac.store[method] = () => { started.resolve(); return complete.promise; };
    const submitting = action === 'drafted' ? page.submitSaveDraft() : page.submitHandToIt();
    await started.promise;
    mac.store.setDesktopLocked(true);
    complete.resolve(true);
    await submitting;
    assert.deepEqual(ends, [action]);
    assert.deepEqual(mac.told, []);
    assert.equal(page.submitting, false);
  });
}

for (const [bot, method] of [[ASSISTANT, 'bots.sendChat'], [WRITER, 'bots.sendMain']]) {
  for (const fail of [false, true]) {
    test('a rebuilt share sheet shares one ' + method + ' save' + (fail ? ' and can retry its failure' : ''), async () => {
      const mac = paired({ personal: bot.id, bots: [bot] });
      const payload = shared([note]);
      const started = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const writes = [];
      mac.store.botShareQueue().io.save = async items => {
        writes.push(structuredClone(items));
        if (writes.length === 1) {
          started.resolve();
          await finish.promise;
          if (fail) throw new Error('Disk full');
        }
      };
      mac.store.connections.get('h1').setDesktopLocked = () => {};
      const first = sharing(mac, payload);
      const saving = first.page.submitHandToIt();
      await started.promise;
      mac.store.setDesktopLocked(true);
      first.page.aboutToDisappear();
      await mac.store.flushOfflineBotShares('h1');
      mac.store.setDesktopLocked(false);
      const second = sharing(mac, payload);
      const repeated = second.page.submitHandToIt();
      await settled();
      const beforeSave = [writes.length, mac.asked.length, second.ends.length];
      finish.resolve();
      await Promise.all([saving, repeated]);
      await settled();
      assert.deepEqual(beforeSave, [1, 0, 0]);
      if (fail) {
        assert.equal(first.page.submitError, copy.shareNotStored);
        assert.equal(second.page.submitError, copy.shareNotStored);
        assert.deepEqual(mac.asked, []);
        assert.deepEqual(mac.store.offlineBotShares, []);
        await second.page.submitHandToIt();
        await settled();
      }
      assert.deepEqual(second.ends, ['handed_over', 'h1/' + bot.id]);
      await sharing(mac, payload).page.submitHandToIt();
      await settled();
      assert.deepEqual(mac.asked.map(([name]) => name), [method]);
      await sharing(mac, shared([note], 'another')).page.submitHandToIt();
      await settled();
      assert.deepEqual(mac.asked.map(([name]) => name), [method, method]);
    });
  }
}

test('a changed Bot claim leaves the edited note open without navigating to the new Bot', async () => {
  const mac = paired({ signal: 'offline' });
  const payload = shared([note]);
  await sharing(mac, payload).page.submitHandToIt();
  const { page, ends } = sharing(mac, payload);
  await press(page, 'Writer');
  page.noteText = 'Keep these edits';
  await page.submitHandToIt();
  assert.deepEqual(ends, []);
  assert.equal(page.noteText, 'Keep these edits');
  assert.equal(page.submitError, copy.shareClaimChanged);
  assert.equal(mac.store.offlineBotShares.length, 1);
});

test('a covered share sheet leaves its original item available', async () => {
  const mac = paired();
  const { page, ends } = sharing(mac, shared([note]));
  mac.store.connections.get('h1').setDesktopLocked = () => {};
  mac.store.setDesktopLocked(true);
  await page.submitHandToIt();
  await page.submitSaveDraft();
  assert.deepEqual(ends, []);
  assert.deepEqual(mac.store.offlineBotShares, []);
  assert.deepEqual(mac.asked, []);
  assert.deepEqual(mac.told, []);
});

test('both share actions have equal space for their English labels', () => {
  const { page } = sharing(paired(), shared([note]));
  const buttons = all(page, 'Button').filter(b => [DRAFT, HAND].includes(b.accessibilityText?.[0]));
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].layoutWeight[0], buttons[1].layoutWeight[0]);
});

test('failed shares offer retry, copy text and remove in order', () => {
  const { store } = paired();
  const { BotShareQueueCard } = load('components/BotShareQueueCard.ets', { ...parts, shareFailureReason, shareFailureTitle });
  const share = { id: 'one', botId: 'bot', hostId: 'h1', botName: 'Helper', promptText: 'Hello', status: 'failed', fileNames: [] };
  for (const lang of ['en', 'zh']) {
    const card = open(BotShareQueueCard, { store, palette: {}, lang, shares: [share] });
    assert.deepEqual(labels(card), lang === 'en' ? ['Retry', 'Copy text', 'Remove'] : ['重试', '复制文本', '移除']);
  }
});
