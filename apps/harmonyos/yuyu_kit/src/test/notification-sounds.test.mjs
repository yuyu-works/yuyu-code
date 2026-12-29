// Each kind of notification makes the sound chosen for it, once.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../main/ets/index.ts';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { SessionCardFeed } from '../../../entry/src/main/ets/form/SessionCardFeed.ts';
import { launch } from '../../../entry/src/test/external-arrival.mjs';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import * as subscriptionAlerts from '../../../entry/src/main/ets/state/SubscriptionNotices.ts';
import * as words from '../../../entry/src/main/ets/yuyu/YuyuSoundText.ts';
import { waitingNotification } from '../../../entry/src/main/ets/yuyu/YuyuWaitingText.ts';
import { notificationPermissionOption } from '../../../entry/src/main/ets/state/NotificationActions.ts';
import * as noticeAnswers from '../../../entry/src/main/ets/state/NotificationAnswers.ts';
import { PublishedNotices } from '../../../entry/src/main/ets/state/PublishedNotices.ts';
import { isNotificationSoundScenario } from '../../../../../src/shared/notification-sounds.ts';
import { all, controls, load, open, textOn } from './ets-page.mjs';
import { hostModule } from './host-source.mjs';

const rawfile = new URL('../../../entry/src/main/resources/rawfile/', import.meta.url);

/** The app's own controller, with the system's notifications and preferences given by the test. */
function controller({ themed = [], refuse = () => false, dates = false } = {}) {
  const published = [];
  const notices = [];
  const cancelled = [];
  const played = [];
  const stored = new Map();
  const timers = [];
  let ids = 0;
  const preferences = { getPreferencesSync: () => ({
    getSync: (key, fallback) => stored.get(key) ?? fallback, putSync: (key, value) => stored.set(key, value),
    flush: async () => {},
  }) };
  const parts = {
    ...kit, ...subscriptionAlerts, PublishedNotices, SUBSCRIPTION_DATES: dates, preferences, canIUse: () => true, hilog: { warn() {} },
    AppStorage: { setOrCreate() {} }, ...noticeAnswers, notificationPermissionOption, waitingNotification,
    util: { generateRandomUUID: () => `button-${ids++}` },
    wantAgent: { OperationType: {}, WantAgentFlags: {}, getWantAgent: async (info) => info },
    NOTIFICATION_STATE_KEY: 'n',
    notificationManager: {
      addSlot: async () => {}, isNotificationEnabledSync: () => true, SlotType: {}, ContentType: {},
      cancel: async id => { cancelled.push(id); },
      publish: async (request) => {
        if (refuse(request)) throw new Error('refused');
        notices.push(request);
        published.push(request.sound);
      },
    },
    themeSoundPlayer: {
      hasSound: (scenario) => themed.includes(scenario),
      playScenario: async (scenario) => played.push(`theme:${scenario}`),
      playAppTone: async (_, file) => played.push(file),
    },
    setTimeout: (run) => timers.push(run),
  };
  const start = () => {
    const { NotificationController } = load('state/NotificationController.ets', parts);
    const made = new NotificationController();
    made.initialize({});
    return made;
  };
  return { start, published, notices, cancelled, played, runTimers: () => timers.splice(0).forEach((run) => run()) };
}

test('the choices are kept, and unknown ones are left on the default', () => {
  const phone = controller();
  phone.start().setSoundChoice('error', 'basso');
  const again = phone.start();
  assert.equal(again.soundChoice('error'), 'basso');
  assert.equal(again.soundChoice('approval'), 'auto');
  const read = (text) => [...kit.parseNotificationSounds(text, kit.NOTIFICATION_SOUND_SCENARIOS)];
  assert.deepEqual(read('error:none,later:pop,bot:gong,:pop,turnEnded'), [['error', 'none']]);
  assert.deepEqual(read(''), []);
});

test('a notification brings the chosen tone, and still shows when the device refuses it', async () => {
  const phone = controller({ themed: ['bot'] });
  const app = phone.start();
  app.setSoundChoice('approval', 'glass');
  app.setSoundChoice('turnEnded', 'none');
  app.setSoundChoice('bot', 'system');
  for (const scenario of ['approval', 'turnEnded', 'bot', 'error']) await app.publishWithSound({}, scenario, false);
  assert.deepEqual(phone.published, ['yuyu_sound_glass.wav', 'yuyu_sound_none.wav', undefined, undefined]);
  assert.deepEqual(phone.played, []);
  app.setSoundChoice('bot', 'auto');
  await app.publishWithSound({}, 'bot', false);
  assert.deepEqual(phone.played, ['theme:bot']);

  const strict = controller({ refuse: (request) => request.sound !== undefined });
  const other = strict.start();
  other.setSoundChoice('approval', 'glass');
  assert.equal(await other.publishWithSound({}, 'approval', false), true);
  assert.deepEqual(strict.published, [undefined]);
});

test('the buttons work on a notification shown without its tone, and end when none is shown', async () => {
  const press = async (refuse) => {
    const app = controller({ refuse }).start();
    app.setSoundChoice('approval', 'glass');
    const notice = app.subjects.keep({ id: 7, sessionId: 'mac/s', requestId: 'r', entryId: '', actions: ['allow'] });
    const agent = await app.createWantAgent({ kind: 'session', hostId: 'mac', sessionId: 'mac/s' }, 2,
      { notice, action: 'allow' });
    const shown = await app.publishWithSound({ id: 7 }, 'approval', false);
    return [shown, app.takePress(agent.wants[0].parameters)?.action ?? null];
  };
  assert.deepEqual(await press((request) => request.sound !== undefined), [true, 'allow']);
  assert.deepEqual(await press(() => true), [false, null]);
});

test('a reached plan limit sounds like an error, and news with a notification sounds once', async () => {
  const phone = controller();
  const app = phone.start();
  app.setSoundChoice('error', 'basso');
  app.setSoundChoice('approval', 'glass');
  assert.equal(app.handleHostSoundEvent('host:attention', { kind: 'plan-limit', level: 'reached' }), true);
  phone.runTimers();
  assert.deepEqual(phone.played, ['yuyu_sound_basso.wav']);
  app.handleHostSoundEvent('host:attention', { kind: 'permission' });
  await app.publishWithSound({}, 'approval', false);
  phone.runTimers();
  assert.deepEqual(phone.played, ['yuyu_sound_basso.wav']);
  app.setSoundChoice('error', 'none');
  app.handleHostSoundEvent('host:attention', { kind: 'error' });
  phone.runTimers();
  assert.equal(phone.played.length, 1);
});

test('the waiting notification uses the same count in its title and hidden details', async () => {
  const phone = controller();
  const app = phone.start();
  app.createWantAgent = async () => undefined;
  const { systemTabletStrings } = load('theme/SystemTabletStrings.ets');
  for (const [lang, count, expected] of [
    ['en', 1, '1 needs you'], ['en', 2, '2 need you'], ['en', 8, '8 need you'],
    ['zh-CN', 1, '1 项等你处理'], ['zh-CN', 8, '8 项等你处理'],
  ]) {
    await app.publishWaitingSummary([], count, systemTabletStrings(lang), lang);
    const { title, text } = phone.notices.at(-1).content.normal;
    assert.equal(title, expected);
    assert.equal(text, expected + (lang === 'zh-CN' ? ' · 点击进入鱼鱼 Code 回复' : ' · Tap to answer in Yuyu Code'));
  }
});

test('the count of waiting requests is silent once they have a tone of their own', async () => {
  const phone = controller();
  const app = phone.start();
  app.createWantAgent = async () => undefined;
  const copy = load('theme/SystemTabletStrings.ets').systemTabletStrings('en');
  await app.publishWaitingSummary([], 2, copy, 'en');
  app.setSoundChoice('approval', 'glass');
  await app.publishWaitingSummary([], 2, copy, 'en');
  assert.deepEqual(phone.published, [undefined, 'yuyu_sound_none.wav']);
});

test('every kind of news has the same sound as on the desktop', () => {
  const source = readFileSync(new URL('../../../../../src/shared/attention.ts', import.meta.url), 'utf8');
  const desktop = new Function('isNotificationSoundScenario', `return ${stripTypeScriptTypes(
    /^export (function attentionSoundScenario[\s\S]*?^})/m.exec(source)[1])}`)(isNotificationSoundScenario);
  for (const message of [{ kind: 'permission' }, { kind: 'task-needs-you' }, { kind: 'error' }, { kind: 'routine-paused' },
    { kind: 'routine-ended' }, { kind: 'plan-limit', level: 'reached' }, { kind: 'plan-limit', level: 'near' },
    { kind: 'turn-ended' }, { kind: 'task-ended' }, { kind: 'turn-ended', soundScenario: 'bot' }]) {
    assert.equal(kit.parseHostSoundScenario('host:attention', message), desktop(message), message.kind);
  }
});

test('the app has a file for each tone', () => {
  for (const tone of [...kit.NOTIFICATION_TONES, 'none']) {
    const file = new URL(kit.notificationToneFile(tone), rawfile);
    assert.ok(existsSync(file), tone);
    assert.equal(readFileSync(file).toString('latin1', 0, 4), 'RIFF');
  }
});

test('the settings page lists the sounds, plays a pick and shows it', () => {
  const choices = new Map();
  const heard = [];
  const { NotificationSoundRows } = load('components/NotificationSoundRows.ets', {
    ...kit, ...words, scaledFont: (size) => size, LengthMetrics: { vp: size => size },
    themeSoundPlayer: { hasSound: (scenario) => scenario === 'bot' },
    notificationController: {
      soundChoice: (scenario) => choices.get(scenario) ?? 'auto',
      setSoundChoice: (scenario, choice) => choices.set(scenario, choice),
      previewSound: (scenario) => heard.push(scenario),
    },
  });
  const page = open(NotificationSoundRows, { palette: {}, language: 'zh-CN' });
  assert.match(String(textOn(page)), /定时任务先停着或套餐额度用完/);
  assert.match(String(textOn(page)), /跟随主题/);
  const [first] = controls(page).filter(({ label }) => label === '低音');
  first.press();
  assert.equal(choices.get('approval'), 'basso');
  assert.deepEqual(heard, ['approval']);
  assert.match(String(textOn(page)), /低音/);
});

test('live subscription alerts use the host switch, the existing tones and a private tap destination', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  app.setSoundChoice('error', 'basso');
  app.setSoundChoice('turnEnded', 'glass');
  const host = { hostId: 'one', hostName: 'Studio Mac', language: 'zh-CN',
    choices: { subscriptionExpiry: true, onlyAway: true, details: true },
    agents: [{ id: 'claude-code~a', name: 'Studio', account: { email: 'mail@example.invalid', id: 'private-owner' } }] };
  const wire = new LiveSessions('one', 'Studio Mac');
  const event = { type: 'host:attention', kind: 'subscription-expiry', key: 'opaque-event', level: 'stopped',
    agentId: 'claude-code~a', title: 'mail@example.invalid', body: 'private-owner' };
  const deliver = async (input, source = host) => {
    const ev = wire.receive({ type: 'event', event: input }).hostEvent;
    app.handleHostSoundEvent(ev.type, ev.raw, source);
    await new Promise(setImmediate);
    phone.runTimers();
  };
  for (const choices of [{}, { subscriptionExpiry: false }]) await deliver(event, { ...host, choices });
  for (const front of [undefined, { local: false }, { local: true }]) await deliver({ ...event, front });
  assert.deepEqual(phone.published, []);
  host.choices.onlyAway = false;
  await deliver({ ...event, level: 'bad' });
  await deliver({ ...event, key: '' });
  assert.deepEqual(phone.published, []);
  await deliver(event);
  await deliver(event, { ...host, hostId: 'two', hostName: 'Other Mac' });
  assert.deepEqual(phone.published, ['yuyu_sound_basso.wav']);
  const notice = phone.notices[0];
  assert.match(notice.content.normal.title, /Studio.*停/);
  assert.equal(notice.content.normal.additionalText, '订阅到期 · Studio Mac');
  assert.doesNotMatch(JSON.stringify(notice), /@|private-owner|opaque-event/);
  assert.deepEqual(notice.wantAgent.wants[0].parameters, { homeCard: 'usage/one' });
  assert.equal(notice.wantAgent.wants[0].uri, undefined);
  assert.doesNotMatch(JSON.stringify(notice.wantAgent), /agentId|claude-code/);
  const group = { ...event, key: 'group', keys: ['next', 'more'], level: 'soon', agentId: undefined };
  await deliver(group, { ...host, choices: { ...host.choices, details: false } });
  assert.deepEqual(phone.published, ['yuyu_sound_basso.wav', 'yuyu_sound_glass.wav']);
  assert.deepEqual(phone.notices[1].content.normal, {
    title: '订阅到期', additionalText: 'Studio Mac', text: '有个订阅要你处理',
  });
  const usage = phone.notices[1].wantAgent.wants[0];
  assert.deepEqual(usage.parameters, { homeCard: 'usage/one' });
  assert.equal(usage.uri, undefined);
  await deliver({ ...event, level: 'soon', key: 'next' });
  assert.equal(phone.notices.length, 2);
  assert.deepEqual(phone.played, []);
});

test('subscription alerts do not copy unsafe labels or reveal details hidden on the device', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const source = { hostId: 'mac', hostName: 'mail@example.invalid', language: 'en',
    choices: { subscriptionExpiry: true, details: true }, agents: [{ id: 'codex', name: 'mail@example.invalid' }] };
  const event = { kind: 'subscription-expiry', key: 'one', level: 'soon', agentId: 'codex' };
  app.handleHostSoundEvent('host:attention', event, source);
  await new Promise(setImmediate);
  assert.doesNotMatch(JSON.stringify(phone.notices[0].content), /mail|@/);
  app.prefs.showDetails = false;
  source.agents[0].name = 'Office';
  app.handleHostSoundEvent('host:attention', { ...event, key: 'two' }, source);
  await new Promise(setImmediate);
  assert.doesNotMatch(JSON.stringify(phone.notices[1].content), /Office|mail|@/);
});

test('subscription alerts keep account identifiers and routes out of labels and tap data', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const route = 'abcdef01'.repeat(4);
  const source = { hostId: 'one', hostName: 'Studio PRIVATE-OWNER', language: 'en',
    choices: { subscriptionExpiry: true, details: true },
    agents: [{ id: 'codex', name: 'Studio ' + route, account: { id: 'private-owner' } }] };
  const event = { kind: 'subscription-expiry', key: '1'.repeat(32), level: 'soon',
    agentId: 'codex', route, hostId: 'other', title: 'mail@example.invalid', body: 'private-owner' };
  app.handleHostSoundEvent('host:attention', event, source);
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 1);
  assert.doesNotMatch(JSON.stringify(phone.notices), /@|private-owner|abcdef01|codex|other/i);
  assert.deepEqual(phone.notices[0].wantAgent.wants[0].parameters, { homeCard: 'usage/one' });
});

function subscriptionPhone(notificationController = {}) {
  const sessionCardFeed = new SessionCardFeed({ save: () => true, async refresh() {} });
  sessionCardFeed.observe('local', { status: 'signedOut' });
  const { page, ability, messages } = launch({
    sessionCardFeed, SUBSCRIPTION_DATES: true, showComputers() {}, notificationController,
    themeStore: { attachUIContext() {}, initialize() {}, handleHostWireEvent() {} },
  }, { sessionCardFeed });
  const { store } = openApp(new Map(), {
    SUBSCRIPTION_DATES: true, APPEARANCE_KEY_HOST_FILTER: 'filter', writeAppearancePref() {},
  });
  const agent = { id: 'codex', name: 'Studio', account: { id: 'first' } };
  Object.assign(store, page.store, {
    onHostEvent: store.onHostEvent,
    hosts: [{ id: 'one' }, { id: 'other' }], selectedHostId: 'other', sessions: [],
    hostRichAgents: () => [agent], closeSession() {}, showArtifactLibrary() {},
  });
  Object.assign(page, {
    store, linkHostsReady: true, isGated: () => false, isSplitLayout: () => true,
    openHostAgentDetail: () => assert.fail('A profile id cannot verify an account'),
  });
  page.account.status = 'signedOut';
  return { sessionCardFeed, agent, page, ability, messages, store };
}

test('host subscription snapshots reach the paired usage card once and withdrawals stay silent', async () => {
  const { HostAdmin } = await hostModule('main/host-admin.ts');
  const { DEFAULT_SETTINGS } = await hostModule('shared/settings.ts');
  const { expiryMessage } = await hostModule('agent-host/subscription-notices.ts');
  const phone = controller({ dates: true });
  const { agent, page, ability, store } = subscriptionPhone(phone.start());
  page.aboutToAppear();
  const client = new HostSessions('one', 'Studio', async () => {}, update => store.receiveUpdate('one', update));
  const receive = event => client.receive(JSON.stringify({ type: 'event', event }));
  const admin = new HostAdmin({ settings: { get: () => DEFAULT_SETTINGS }, send: receive });
  const item = { agentId: agent.id, group: 'a'.repeat(32), key: 'b'.repeat(32) };
  const event = { type: 'host:attention', ...expiryMessage([item], 'en') };
  const withdrawal = { type: 'host:attention', kind: 'subscription-expiry', level: 'soon',
    key: 'c'.repeat(32), items: [], title: '', body: '' };
  store.hostNotificationsByHost = { one: { choices: { subscriptionExpiry: false } } };
  admin.attention(event);
  store.hostNotificationsByHost.one.choices.subscriptionExpiry = true;
  admin.attention(withdrawal);
  receive(withdrawal);
  await new Promise(setImmediate);
  assert.deepEqual(phone.notices, []);

  admin.attention(event);
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 1);
  const priorCancellations = phone.cancelled.length;
  store.hostNotificationsByHost.one.choices.subscriptionExpiry = false;
  admin.attention(withdrawal);
  await new Promise(setImmediate);
  assert.deepEqual(phone.cancelled.slice(priorCancellations), [phone.notices[0].id]);
  store.hostNotificationsByHost.one.choices.subscriptionExpiry = true;
  admin.attention(event);
  receive({ type: 'host:attention', kind: event.kind, key: item.key, level: event.level, agentId: agent.id });
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 1);
  const want = phone.notices[0].wantAgent.wants[0];
  assert.deepEqual(want.parameters, { homeCard: 'usage/one' });
  agent.account = { id: 'second' };
  ability.onNewWant(want);
  page.consumeDeepLink();
  assert.deepEqual(store.usageHosts().map(host => host.id), ['one']);
  assert.equal(page.currentTab, 3);
});

const expiryHost = { hostId: 'one', hostName: 'Studio', language: 'en', agents: [],
  choices: { subscriptionExpiry: true, onlyAway: false, details: true } };
const expired = { kind: 'subscription-expiry', level: 'stopped', key: 'first',
  items: [{ key: 'first', agentId: 'codex' }], agentId: 'codex' };
const withdrawn = { kind: 'subscription-expiry', level: 'soon', key: 'empty', items: [], title: '', body: '' };

test('an explicit empty subscription snapshot reaches the controller on both wire paths', () => {
  const wire = new LiveSessions('one', 'Studio');
  const flat = { type: 'host:attention', ...withdrawn };
  for (const event of [flat, { type: 'attention', attention: withdrawn }]) {
    assert.deepEqual(wire.receive({ type: 'event', event })?.hostEvent,
      { type: 'host:attention', raw: event.attention ?? flat });
  }
});

test('withdrawal while creating a tap releases only that computer’s pending subscription keys', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const other = { ...expiryHost, hostId: 'two' };
  const send = (raw, host = expiryHost) => app.handleHostSoundEvent('host:attention', raw, host);
  const second = { ...expired, key: 'second', items: [{ key: 'second' }] };
  assert.equal(send(expired), true);
  assert.equal(send(second, other), true);
  send(withdrawn);
  await new Promise(setImmediate);
  assert.deepEqual(phone.notices.map(n => n.wantAgent.wants[0].parameters.homeCard), ['usage/two']);
  assert.ok(!phone.cancelled.includes(phone.notices[0].id));
  assert.equal(send(expired), true);
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 2);
  send(withdrawn);
  await new Promise(setImmediate);
  assert.equal(phone.cancelled.at(-1), phone.notices[1].id);
  assert.equal(send(expired), false);
});

test('changing the notification owner retires displayed and pending alerts without muting the new login', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const send = (host, event) => app.handleHostSoundEvent('host:attention', event, host);
  app.syncSubscriptionOwner('first');
  assert.equal(send(expiryHost, expired), true);
  await new Promise(setImmediate);
  const id = phone.notices[0].id;
  app.syncSubscriptionOwner('first');
  assert.equal(send(expiryHost, expired), false);
  assert.equal(send({ ...expiryHost, hostId: 'two' },
    { ...expired, key: 'second', items: [{ key: 'second' }] }), true);
  app.syncSubscriptionOwner('second');
  await new Promise(setImmediate);
  assert.deepEqual(phone.cancelled, [id]);
  assert.equal(phone.notices.length, 1);
  assert.equal(send(expiryHost, expired), true);
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 2);
});

test('a late tap cannot revive a withdrawn subscription or release its replacement', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const make = app.createWantAgent.bind(app);
  let release;
  app.createWantAgent = () => new Promise(resolve => { release = resolve; });
  const send = raw => app.handleHostSoundEvent('host:attention', raw, expiryHost);
  assert.equal(send(expired), true);
  send(withdrawn);
  app.createWantAgent = make;
  assert.equal(send(expired), true);
  await new Promise(setImmediate);
  release({});
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 1);
  assert.equal(send(expired), false);
});

test('a newer snapshot can withdraw one member while the mixed alert is waiting', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const soon = { key: 'second', agentId: 'other', soon: { days: 3 } };
  const batch = { kind: expired.kind, level: 'stopped', key: 'batch', keys: ['first', 'second'],
    items: [expired.items[0], soon] };
  const send = raw => app.handleHostSoundEvent('host:attention', raw, expiryHost);
  app.setSoundChoice('error', 'basso');
  app.setSoundChoice('turnEnded', 'glass');
  send(batch);
  send({ ...expired, key: soon.key, level: 'soon', agentId: soon.agentId, items: [soon] });
  await new Promise(setImmediate);
  assert.deepEqual(phone.published, ['yuyu_sound_glass.wav']);
  assert.equal(send(expired), true);
  await new Promise(setImmediate);
  assert.deepEqual(phone.published, ['yuyu_sound_glass.wav', 'yuyu_sound_basso.wav']);
});

test('renewing one account retires an already shown mixed alert without sounding again', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  app.setSoundChoice('error', 'basso');
  app.setSoundChoice('turnEnded', 'glass');
  const soon = { key: 'second', agentId: 'other', soon: { days: 3 } };
  const batch = { kind: expired.kind, level: 'stopped', key: 'batch', keys: ['first', 'second'],
    items: [expired.items[0], soon] };
  const remaining = { kind: expired.kind, level: 'soon', key: soon.key, agentId: soon.agentId, items: [soon] };
  const send = async (raw, host = expiryHost) => {
    app.handleHostSoundEvent('host:attention', raw, host);
    await new Promise(setImmediate);
    phone.runTimers();
  };
  await send(batch);
  const original = phone.notices[0];
  assert.equal(original.content.normal.title, '2 accounts need your attention');
  assert.deepEqual(phone.published, ['yuyu_sound_basso.wav']);
  await send(batch);
  await send(remaining, { ...expiryHost, hostId: 'two' });
  assert.ok(!phone.cancelled.includes(original.id));
  assert.equal(phone.notices.length, 1);

  await send(remaining);
  if (phone.notices.length === 1) {
    assert.ok(phone.cancelled.includes(original.id), 'the two-account alert is no longer accurate');
  } else {
    assert.equal(phone.notices.length, 2);
    const replacement = phone.notices[1];
    assert.equal(replacement.id, original.id);
    assert.notEqual(replacement.content.normal.title, original.content.normal.title);
    assert.equal(replacement.isAlertOnce, true);
    assert.ok(!phone.cancelled.includes(original.id));
  }
  assert.deepEqual(phone.played, []);
});

test('withdrawal waits for a publish in flight and runs before a fresh alert', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const steps = [];
  let finish;
  app.publishRequest = async () => {
    steps.push('post');
    if (steps.length === 1) await new Promise(resolve => { finish = resolve; });
    return true;
  };
  app.cancelById = async () => { steps.push('cancel'); };
  const send = raw => app.handleHostSoundEvent('host:attention', raw, expiryHost);
  send(expired);
  await new Promise(setImmediate);
  send(withdrawn);
  send(expired);
  await new Promise(setImmediate);
  assert.deepEqual(steps, ['post']);
  finish();
  await new Promise(setImmediate);
  assert.deepEqual(steps, ['post', 'cancel', 'post']);
});

test('withdrawal during a refused tone prevents the fallback publish', async () => {
  let app;
  const phone = controller({ dates: true, refuse: request => {
    if (request.sound === undefined) return false;
    app.handleHostSoundEvent('host:attention', withdrawn, expiryHost);
    return true;
  } });
  app = phone.start();
  app.setSoundChoice('error', 'basso');
  app.handleHostSoundEvent('host:attention', expired, expiryHost);
  await new Promise(setImmediate);
  assert.deepEqual(phone.notices, []);
});

test('mixed subscription snapshots deduplicate each item at its own level across computers', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const soon = { key: 'second', agentId: 'other', soon: { days: 3 } };
  const batch = { kind: expired.kind, level: 'stopped', key: 'batch', keys: ['first', 'second'],
    items: [expired.items[0], soon] };
  const send = raw => app.handleHostSoundEvent('host:attention', raw, { ...expiryHost, hostId: 'two' });
  assert.equal(app.handleHostSoundEvent('host:attention', batch, expiryHost), true);
  await new Promise(setImmediate);
  assert.equal(send({ ...expired, key: soon.key, level: 'soon', items: [soon] }), false);
  assert.equal(send(expired), false);
  assert.equal(send({ ...expired, key: soon.key, items: [{ key: soon.key }] }), true);
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 2);
});

test('nested attention accepts only subscription alerts and never borrows outer fields', () => {
  const wire = new LiveSessions('one', 'Studio');
  const event = { type: 'attention', kind: 'subscription-expiry', level: 'soon', key: 'outer' };
  const alert = { kind: 'subscription-expiry', level: 'stopped', key: 'inner', agentId: 'codex',
    items: [{ key: 'inner', agentId: 'codex' }] };
  assert.deepEqual(wire.receive({ ...event, attention: alert }), { hostEvent: { type: 'host:attention', raw: alert } });
  for (const attention of [undefined, null, [], 'bad', { kind: 'permission' }, { kind: 'plan-limit' },
    { kind: 'subscription-expiry', items: [] }, { kind: 'subscription-expiry', items: 'bad' }]) {
    assert.equal(wire.receive({ type: 'event', event: { ...event, attention } }), null);
  }
  const flat = { type: 'host:attention', kind: 'permission' };
  assert.deepEqual(wire.receive(flat).hostEvent, { type: 'host:attention', raw: flat });
});

test('a subscription tap after the profile changes opens only its paired computer', async () => {
  const phone = controller({ dates: true });
  const { agent, page, ability, store } = subscriptionPhone();
  const source = { hostId: 'one', hostName: 'Studio', agents: [agent], language: 'en',
    choices: { subscriptionExpiry: true, details: true } };
  const event = { kind: 'subscription-expiry', key: '1'.repeat(32), level: 'soon',
    agentId: agent.id, route: 'abcdef01'.repeat(4) };
  phone.start().handleHostSoundEvent('host:attention', event, source);
  await new Promise(setImmediate);
  const want = phone.notices[0].wantAgent.wants[0];
  agent.account = { id: 'second' };
  ability.onNewWant(want);
  page.consumeDeepLink();
  assert.equal(store.selectedHostId, 'one');
  assert.equal(page.currentTab, 3);
  for (const fields of [{}, { route: 'bad' }, { keys: ['two', 'three'] }]) {
    const notice = subscriptionAlerts.subscriptionNotice({ ...event, ...fields }, source, true, new Set());
    assert.deepEqual(notice.link, { kind: 'usage', hostId: 'one' });
  }
});

test('subscription taps recheck the phone account and restored pairing after unlock', () => {
  for (const change of ['none', 'unpaired', 'owner']) {
    const { sessionCardFeed, page, ability, messages, store } = subscriptionPhone();
    page.security.locked = true;
    page.linkHostsReady = false;
    ability.onCreate({ parameters: { homeCard: 'usage/one' } });
    page.consumeDeepLink();
    assert.ok(page.pendingDeepLink);
    page.security.locked = false;
    page.consumeDeepLink();
    assert.equal(store.selectedHostId, 'other');
    if (change === 'unpaired') store.hosts.shift();
    if (change === 'owner') sessionCardFeed.observe('local', { status: 'signedIn', reading: { account: { id: 'next' } } });
    page.linkHostsReady = true;
    page.consumeDeepLink();
    assert.equal(store.selectedHostId, change === 'none' ? 'one' : 'other');
    assert.equal(messages.length, change === 'none' ? 0 : 1);
  }
});

test('old subscription links discard agent hints and cannot show another computer after unpairing', () => {
  const usage = { kind: 'usage', hostId: 'one' };
  const old = 'kettu://usage?hostId=one&agentId=codex';
  assert.equal(kit.buildNotificationDeepLinkUri({ ...usage, agentId: 'codex' }), kit.buildNotificationDeepLinkUri(usage));
  assert.equal(kit.parseExternalDeepLink(old + '&kettuHostId=other'), null);
  assert.equal(kit.parseExternalDeepLink('yuyu://usage?agentId=codex'), null);
  assert.equal(kit.parseExternalDeepLink('yuyu://usage?route=ignored'), null);
  assert.deepEqual(kit.parseExternalDeepLink('yuyu://usage'), { kind: 'usage' });
  for (const removed of [false, true]) {
    const { page, ability, store } = subscriptionPhone();
    ability.onNewWant({ uri: old + '&route=' + 'abcdef01'.repeat(4) });
    assert.deepEqual(JSON.parse(page.pendingDeepLink).link, usage);
    if (removed) store.hosts.shift();
    page.consumeDeepLink();
    assert.deepEqual(store.usageHosts().map(host => host.id), removed ? [] : ['one']);
  }
});

test('the gate, local notification choices and system refusal all apply to live expiry alerts', async () => {
  const event = { kind: 'subscription-expiry', key: 'a', level: 'stopped', agentId: 'codex', soundScenario: 'error' };
  const host = { hostId: 'one', hostName: 'Mac', language: 'en', agents: [], choices: { subscriptionExpiry: true } };
  assert.equal(controller().start().handleHostSoundEvent('host:attention', event, host), false);
  let fail = true;
  const phone = controller({ dates: true, refuse: () => fail, themed: ['error'] });
  const app = phone.start();
  app.prefs.errors = false;
  assert.equal(app.handleHostSoundEvent('host:attention', event, host), false);
  app.prefs.errors = true;
  assert.equal(app.handleHostSoundEvent('host:attention', event, host), true);
  await new Promise(setImmediate);
  fail = false;
  assert.equal(app.handleHostSoundEvent('host:attention', event, host), true);
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 1);
  assert.deepEqual(phone.played, []);
});

test('sound names reserve scaled space while the picker and preview can wrap together', () => {
  const { NotificationSoundRows } = load('components/NotificationSoundRows.ets', {
    ...kit, ...words, ...load('theme/Typography.ets'), LengthMetrics: { vp: size => size },
    themeSoundPlayer: { hasSound: () => false },
    notificationController: { soundChoice: () => 'auto' },
  });
  const page = open(NotificationSoundRows, { palette: {}, language: 'en', textSizeIndex: 6 });
  const count = kit.NOTIFICATION_SOUND_SCENARIOS.length;
  assert.match(textOn(page), /Turn finished/);
  assert.match(textOn(page), /System default/);
  assert.equal(all(page, 'Flex').length, count);
  const labels = () => all(page, 'Column').filter(col => col.flexGrow?.[0] === 1);
  const large = labels();
  assert.equal(large.length, count);
  assert.ok(large.every(label => label.flexShrink[0] === 0 && parseFloat(label.width[0]) >= 145));
  assert.equal(all(page, 'Row').filter(row => row.flexShrink?.[0] === 0).length, count);
  page.textSizeIndex = 2;
  assert.ok(labels().every(label => label.flexShrink[0] === 1));
  assert.equal(all(page, 'Row').filter(row => row.bindMenu).length, count);
});

test('reset clears all device overrides together only after a current confirmation', () => {
  const device = controller();
  const app = device.start();
  app.setSoundChoice('approval', 'glass');
  app.setSoundChoice('error', 'none');
  const { NotificationSoundRows } = load('components/NotificationSoundRows.ets', {
    ...kit, ...words, scaledFont: n => n, LengthMetrics: { vp: n => n }, notificationController: app,
    themeSoundPlayer: { hasSound: () => false },
  });
  let generation = 1;
  const page = open(NotificationSoundRows, {
    palette: {}, guard: () => { const captured = generation; return () => captured === generation; },
  });
  const press = label => controls(page).find(c => c.label === label).press();
  assert.doesNotMatch(textOn(page), /Reset to defaults/);
  page.allowReset = true;
  press('Reset to defaults');
  press('Cancel');
  assert.equal(app.soundChoice('error'), 'none');
  press('Reset to defaults');
  generation++;
  press('Reset all sounds');
  assert.equal(app.soundChoice('approval'), 'glass');
  press('Reset to defaults');
  press('Reset all sounds');
  assert.doesNotMatch(textOn(page), /Reset to defaults/);
  const restored = device.start();
  for (const key of kit.NOTIFICATION_SOUND_SCENARIOS) assert.equal(restored.soundChoice(key), 'auto');
  assert.deepEqual(device.played, []);
});
