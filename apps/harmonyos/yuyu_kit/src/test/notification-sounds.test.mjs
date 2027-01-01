// Each kind of notification makes the sound chosen for it, once.

import { createHash } from 'node:crypto';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../main/ets/index.ts';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { usageLimitsDurationName, usageLimitsResetTime } from '../../../entry/src/main/ets/state/UsageLimitsFormat.ts';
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
function controller({ themed = [], refuse = () => false, dates = false, failWrite = () => false,
  failRead = () => false, failFlush = () => false, failCancel = () => false, active = [] } = {}) {
  const published = [];
  const notices = [];
  const cancelled = [];
  const played = [];
  const stored = new Map();
  const writes = [];
  const reads = [];
  const timers = [];
  let ids = 0;
  let lastWrite;
  const preferences = { getPreferencesSync: () => ({
    getSync(key, fallback) {
      if (failRead(key)) throw new Error('storage unavailable');
      reads.push(stored.get(key));
      return stored.get(key) ?? fallback;
    },
    putSync(key, value) {
      if (failWrite(key, value)) throw new Error('storage unavailable');
      lastWrite = key;
      writes.push(value);
      stored.set(key, value);
    },
    flush: async () => {
      if (failFlush(lastWrite)) {
        stored.delete(lastWrite);
        throw new Error('flush failed');
      }
    },
  }) };
  const parts = {
    ...load('theme/SystemTabletStrings.ets'), ...load('theme/RoutineStrings.ets', kit),
    usageLimitsDurationName, usageLimitsResetTime,
    ...kit, ...subscriptionAlerts, PublishedNotices, SUBSCRIPTION_DATES: dates, preferences, canIUse: () => true, hilog: { warn() {} },
    AppStorage: { setOrCreate() {} }, ...noticeAnswers, notificationPermissionOption, waitingNotification,
    cryptoFramework: { createMd(algorithm) {
      const hash = createHash(algorithm);
      return { updateSync: ({ data }) => hash.update(data), digestSync: () => ({ data: hash.digest() }) };
    } },
    util: { generateRandomUUID: () => `button-${ids++}` },
    wantAgent: { OperationType: {}, WantAgentFlags: {}, getWantAgent: async (info) => info },
    NOTIFICATION_STATE_KEY: 'n',
    notificationManager: {
      getActiveNotifications: async () => active,
      addSlot: async () => {}, isNotificationEnabledSync: () => true, SlotType: {}, ContentType: {},
      cancel: async id => {
        if (failCancel(id)) throw new Error('cancel refused');
        cancelled.push(id);
      },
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
  const subscriptionId = host => load('state/NotificationController.ets', parts).stableNotificationId('subscription/' + host);
  return { start, dates, stored, reads, writes, published, notices, cancelled, played, subscriptionId, runTimers: () => timers.splice(0).forEach((run) => run()) };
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

test('a plan alert without its computer stays silent, and news with a notification sounds once', async () => {
  const phone = controller();
  const app = phone.start();
  app.setSoundChoice('error', 'basso');
  app.setSoundChoice('approval', 'glass');
  assert.equal(app.handleHostSoundEvent('host:attention', { kind: 'plan-limit', level: 'reached' }), false);
  phone.runTimers();
  assert.deepEqual(phone.played, []);
  app.handleHostSoundEvent('host:attention', { kind: 'error' });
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

function subscriptionPhone(notificationController = {}, system = {}) {
  const sessionCardFeed = new SessionCardFeed({ save: () => true, async refresh() {} });
  sessionCardFeed.observe('local', { status: 'signedOut' });
  const { page, ability, messages } = launch({
    sessionCardFeed, SUBSCRIPTION_DATES: system.SUBSCRIPTION_DATES ?? true, showComputers() {}, notificationController,
    resolveLanguage: () => 'en',
    themeStore: { attachUIContext() {}, initialize() {}, handleHostWireEvent() {}, refresh() {} },
  }, { sessionCardFeed });
  const { store } = openApp(new Map(), {
    SUBSCRIPTION_DATES: true, APPEARANCE_KEY_HOST_FILTER: 'filter', writeAppearancePref() {}, ...system,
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

function agentPhone() {
  const phone = controller();
  const app = phone.start();
  app.setSoundChoice('error', 'basso');
  app.setSoundChoice('turnEnded', 'glass');
  const { page, ability, store } = subscriptionPhone(app, { SUBSCRIPTION_DATES: false });
  page.strings = () => ({ language: 'zh-CN' });
  store.hosts[0].version = '0.2.14';
  page.aboutToAppear();
  const send = async (attention, flat = false, host = 'one') => {
    const client = new HostSessions(host, 'Studio', async () => {}, update => store.receiveUpdate(host, update));
    const event = flat ? { type: 'host:attention', ...attention } : { type: 'attention', attention };
    client.receive(JSON.stringify({ type: 'event', event }));
    await tick();
    phone.runTimers();
  };
  const tap = notice => {
    ability.onNewWant(notice.wantAgent.wants[0]);
    page.consumeDeepLink();
  };
  return { ...phone, app, page, store, send, tap };
}

test('workflow alerts wait for this computer’s settings without waiting for its task list', async () => {
  for (const response of ['off', 'failed', 'private', 'on', 'reconnected']) {
    const { store, notices, published, played, app } = agentPhone();
    app.prefs.showDetails = true;
    Object.assign(store.hosts[0], { name: 'Mac', signal: 'connected', connection: 'direct', pushSupported: true });
    const connection = { pushSupported: true, connectionGeneration: 1 };
    store.connections.set('one', connection);
    const requests = [];
    const client = new HostSessions('one', 'Mac', async raw => { requests.push(JSON.parse(raw)); },
      update => store.receiveUpdate('one', update));
    store.clients.set('one', client);
    const read = store.refreshHostNotifications('one', true);
    const event = { type: 'attention', attention: {
      kind: 'task-ended', taskId: 't1', title: 'Secret project', body: 'Private step',
    } };
    client.receive({ type: 'event', event });
    await tick();
    assert.deepEqual([notices, played], [[], []], response);
    assert.deepEqual(requests.map(r => r.method), ['notifications.get']);
    const id = requests[0].id;
    if (response === 'reconnected') connection.connectionGeneration++;
    const choices = { turnEnded: response !== 'off', details: response !== 'private', permission: true };
    client.receive(response === 'failed'
      ? { type: 'error', id, error: { code: 'offline', message: 'Unavailable' } }
      : { type: 'response', id, result: { choices } });
    await read;
    await tick();
    assert.deepEqual(played, []);
    store.clients.delete('one');
    client.close();
    if (response !== 'private' && response !== 'on') {
      assert.deepEqual(published, [], response);
      continue;
    }
    assert.deepEqual(published, ['yuyu_sound_glass.wav']);
    const content = notices[0].content.normal;
    if (response === 'private') {
      assert.doesNotMatch(JSON.stringify(content), /Secret|Private/);
      assert.match(content.text, /Workflow ended/);
    } else {
      assert.deepEqual([content.title, content.text], ['Secret project', 'Private step']);
    }
  }
});

test('plan limits require an explicit opt-in for both the alert and sound, including legacy events', async () => {
  const { store, page, send, tap, notices, published, played, app } = agentPhone();
  const limit = { kind: 'plan-limit', agentId: 'codex', key: 'week', level: 'near', usedPercent: 91,
    title: 'Weekly limit 91% used', body: 'Studio',
    titleTemplate: { key: 'planLimitNotice.near', params: { limit: { key: 'planWindow.seven_day' }, percent: 91 } } };
  for (const choices of [undefined, {}, { permission: true }, { turnEnded: true, planLimits: false }]) {
    store.hostNotificationsByHost = choices ? { one: { choices } } : {};
    assert.equal(store.allowsLocalNotification('one', 'planLimits'), false);
    await send(limit);
    await send(limit, true);
  }
  assert.deepEqual([published, played], [[], []]);
  // A quota warning or reset is not a finished turn. Reaching the limit is not a failed turn either.
  app.prefs.turnEnded = false;
  app.prefs.errors = false;
  store.hostNotificationsByHost = { one: { choices: { planLimits: true, details: true } } };
  await send(limit);
  assert.deepEqual(published, ['yuyu_sound_glass.wav']);
  assert.deepEqual(played, []);
  assert.equal(notices[0].content.normal.title, '每周限额已用 91%');
  assert.equal(notices[0].content.normal.text, 'Studio');
  tap(notices[0]);
  assert.deepEqual(store.usageHosts().map(host => host.id), ['one']);
  assert.equal(page.currentTab, 3);

  const at = Date.UTC(2034, 3, 4, 12);
  await send({ ...limit, sessionId: 's1', level: 'reached', title: 'Build', titleTemplate: undefined,
    bodyTemplate: { key: 'planLimitNotice.sessionReached', params: {
      limit: { key: 'planWindow.five_hour' }, time: { key: 'planLimitNotice.resetTime', params: { time: at } },
    } } }, true);
  assert.deepEqual(published, ['yuyu_sound_glass.wav', 'yuyu_sound_basso.wav']);
  assert.equal(notices[1].id, notices[0].id);
  assert.match(notices[1].content.normal.text, /^5 小时限额已用完 · .*月.*日 重置$/);
  const opens = [];
  page.openSessionWithExternalPlan = id => opens.push(id);
  tap(notices[1]);
  assert.deepEqual(opens, ['one/s1']);
  app.prefs.showDetails = false;
  await send({ ...limit, key: undefined });
  await send({ ...limit, key: '' });
  assert.equal(notices[2].id, notices[3].id);
  assert.notEqual(notices[2].id, notices[0].id);
  assert.doesNotMatch(JSON.stringify(notices[2].content), /Studio|91|codex/);
  store.hostNotificationsByHost.other = { choices: { planLimits: true } };
  await send(limit, false, 'other');
  assert.notEqual(notices[4].id, notices[0].id);
  assert.deepEqual(played, []);
});

test('routine pauses follow routines alone, replace by agent and open this computer’s routines', async () => {
  const { store, page, send, tap, notices, published, played, app } = agentPhone();
  const pause = { kind: 'routine-paused', agentId: 'codex', title: 'On hold', body: 'Weekly limit reached',
    titleTemplate: { key: 'routines.pausedTitle', params: { agent: 'Studio' } },
    bodyTemplate: { key: 'routines.pausedReachedNoReset', params: { limit: 'seven_day', label: 'Weekly' } } };
  for (const choices of [{ permission: true }, { routines: false, planLimits: true }]) {
    store.hostNotificationsByHost = { one: { choices } };
    await send(pause);
    await send(pause, true);
  }
  assert.deepEqual([published, played], [[], []]);
  app.prefs.errors = false;
  store.hostNotificationsByHost.one.choices = { routines: true, details: true, planLimits: false };
  await send(pause);
  assert.deepEqual(published, ['yuyu_sound_basso.wav']);
  assert.equal(notices[0].content.normal.title, 'Studio 的定时任务先停着');
  assert.equal(notices[0].content.normal.text, '每周额度用完了');
  tap(notices[0]);
  assert.equal(page.currentTab, 2);
  assert.equal(store.selectedHostId, 'one');
  store.hostNotificationsByHost.one.choices.details = false;
  await send(pause, true);
  await send({ ...pause, agentId: 'other' });
  assert.doesNotMatch(JSON.stringify(notices[1].content), /Studio|Weekly|每周/);
  assert.equal(notices[0].id, notices[1].id);
  assert.notEqual(notices[0].id, notices[2].id);
  assert.deepEqual(played, []);
});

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

const awayHost = { ...expiryHost, choices: { ...expiryHost.choices, onlyAway: true } };
function reminder(days = 7, key = (days === 7 ? 'a' : 'b').repeat(32)) {
  const soon = { days, weekKey: 'a'.repeat(32), date: { day: '2027-01-10', source: 'exact' } };
  return { kind: 'subscription-expiry', level: 'soon', key, agentId: 'codex',
    items: [{ key, agentId: 'codex', group: 'c'.repeat(32), soon }] };
}

test('the default away-only choice sounds once for an away computer', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const send = away => app.handleHostSoundEvent('host:attention', { ...reminder(), away }, awayHost);
  assert.equal(send(true), true);
  assert.equal(send(true), false);
  await tick();
  assert.equal(phone.notices.length, 1);
  assert.equal(send(false), false);
  await tick();
  assert.ok(!phone.cancelled.includes(phone.notices[0].id));
  app.handleHostSoundEvent('host:attention', withdrawn, awayHost);
  await tick();
  assert.equal(phone.cancelled.at(-1), phone.notices[0].id);
});

test('a present or legacy computer waits for an explicit away signal unless away-only is off', async () => {
  const phone = controller({ dates: true });
  const app = phone.start();
  const send = (raw, source = awayHost) => app.handleHostSoundEvent('host:attention', raw, source);
  assert.equal(send(reminder()), false);
  assert.equal(send({ ...reminder(), away: 'true' }), false);
  assert.equal(send({ ...reminder(), away: false }), false);
  assert.equal(send({ ...reminder(), away: true }), true);
  await tick();
  assert.equal(send(reminder(1), expiryHost), true);
  await tick();
  assert.equal(phone.notices.length, 2);
});

test('a restart keeps per-item receipts across computers and the last day still sounds', async () => {
  const phone = controller({ dates: true });
  const batch = { ...reminder(), key: 'd'.repeat(32), items: [...reminder().items, ...reminder(7, 'e'.repeat(32)).items] };
  assert.equal(livePhone(phone).app.handleHostSoundEvent('host:attention', batch, expiryHost), true);
  await tick();
  const saved = JSON.stringify([...phone.stored]);
  assert.ok(saved.includes(reminder().key));
  assert.ok(saved.includes('e'.repeat(32)));
  assert.ok(!saved.includes(batch.key));
  assert.doesNotMatch(saved, /Studio|codex|2027-01-10|@/);
  const again = livePhone(phone).app;
  const other = { ...expiryHost, hostId: 'two' };
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(), other), false);
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(1), other), true);
  await tick();
  assert.equal(phone.notices.length, 2);
});

test('only successful deliveries leave bounded receipts without labels or untrusted keys', async () => {
  let refuse = true;
  const phone = controller({ dates: true, refuse: () => refuse });
  livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  refuse = false;
  const app = livePhone(phone).app;
  assert.equal(app.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
  await tick();
  app.handleHostSoundEvent('host:attention', reminder(7, 'someone@example.invalid'), expiryHost);
  await tick();
  assert.doesNotMatch(JSON.stringify([...phone.stored]), /someone|example|Studio|codex/);
  const items = Array.from({ length: 300 }, (_, i) => reminder(7, i.toString(16).padStart(32, '0')).items[0]);
  app.handleHostSoundEvent('host:attention', { ...reminder(), items }, expiryHost);
  await tick();
  const saved = JSON.stringify([...phone.stored]);
  assert.ok(!saved.includes(items.at(-257).key));
  assert.ok(saved.includes(items.at(-256).key));
  assert.ok(saved.includes(items.at(-1).key));
  assert.equal(livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(7, items.at(-1).key), expiryHost), false);
});

function livePhone(phone, owner = 'owner', scope = 'official') {
  const state = id => id === 'loading' ? { status: 'loading' } :
    typeof id === 'string' ? { status: 'signedIn', reading: { account: { id } } } : id ?? { status: 'signedOut' };
  const accountSession = { state: state(owner) };
  const app = phone.start();
  const { page, store } = subscriptionPhone(app, {
    accountSession, currentHostStorageScope: () => scope, SUBSCRIPTION_DATES: phone.dates, LiveHost: { forgetHost: async () => true },
    relayRegions: { accountChanged() {}, officialPinOf: () => null, setHostRoutePreference() {} },
  });
  store.clients.clear();
  store.connections.clear();
  store.botShareQueue = () => ({ accountChanged() {}, removeHost() {} });
  store.closePairingSheet = store.refreshDevices = () => {};
  delete store.accountChanged;
  page.aboutToAppear();
  store.onSessionCardChange = store.onCardUsage = null;
  const login = id => { accountSession.state = state(id); store.accountChanged(); };
  return { app, store, login, logout: () => login(null) };
}

function liveConnection(t, dates = true, owner = 'owner') {
  const phone = controller({ dates });
  const { store, login } = livePhone(phone, owner);
  for (const name of ['refreshHostAgents', 'syncRelayPrefer', 'loadHostList', 'readChangingLists', 'refreshBots',
    'refreshSshServers', 'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings', 'refreshStarState',
    'refreshCommands', 'refreshAgentOptions', 'refreshHostRemoteStatus', 'reconcileHostUpdateOnConnect']) {
    store[name] = async () => {};
  }
  const requests = [];
  const client = new HostSessions('one', 'Studio', async raw => {
    const request = JSON.parse(raw);
    if (request.method === 'notifications.get') requests.push(request);
    else queueMicrotask(() => client.receive({ type: 'error', id: request.id, error: { code: 'unknown_method' } }));
  }, update => store.receiveUpdate('one', update));
  t.after(() => { store.clients.delete('one'); client.close(); });
  store.clients.set('one', client);
  const link = { connectionGeneration: 0, pushSupported: false, accountChanged() {} };
  store.connections.set('one', link);
  const connect = async ({ resumed = link.connectionGeneration > 0, route = 'direct' } = {}) => {
    link.connectionGeneration++;
    store.connected({ id: 'one', name: 'Studio', version: '0.2.18', platform: 'darwin', route, addresses: [] },
      resumed, 'phone');
    await tick();
    assert.equal(requests.length, dates ? 1 : 0);
  };
  const answer = (choices, request = requests.shift()) => client.receive({ type: 'response', id: request.id, result: { choices } });
  const send = raw => client.receive({ type: 'event', event: { type: 'attention', attention: raw } });
  return { phone, store, connect, send, answer, requests, login };
}

test('a gated phone without push makes no extra request and keeps no expiry receipt', async t => {
  const { phone, store, connect, send } = liveConnection(t, false);
  await connect();
  store.receiveUpdate('one', { notificationsState: { choices: awayHost.choices } });
  send({ ...reminder(), away: true });
  await tick();
  assert.equal(phone.notices.length, 0);
  assert.ok(!JSON.stringify([...phone.stored]).includes(reminder().key));
});

test('connection without push reads choices and delays only the latest expiry snapshot until the reply', async t => {
  const { phone, store, connect, send, answer } = liveConnection(t);
  send({ ...reminder(), away: true });
  await connect();
  store.receiveUpdate('other', { notificationsState: { choices: awayHost.choices } });
  await tick();
  assert.equal(phone.notices.length, 0);
  answer(awayHost.choices);
  await tick();
  assert.equal(phone.notices.length, 1);
  await connect();
  send({ ...reminder(1), away: true });
  await tick();
  assert.equal(phone.notices.length, 1, 'the old connection cannot supply the choices');
  send(withdrawn);
  await tick();
  assert.equal(phone.cancelled.at(-1), phone.notices[0].id);
  answer(awayHost.choices);
  await tick();
  assert.equal(phone.notices.length, 1);
  await connect();
  send({ ...reminder(1), away: true });
  answer({ ...awayHost.choices, subscriptionExpiry: false });
  await tick();
  assert.equal(phone.notices.length, 1);
});

test('a resumed route keeps the latest expiry until the new connection confirms its choices', async t => {
  const { phone, connect, send, answer, requests } = liveConnection(t);
  await connect({ route: 'relay' });
  send({ ...reminder(), away: true });
  send({ ...reminder(1), away: true });
  const stale = requests.shift();
  await connect();
  answer(awayHost.choices, stale);
  await tick();
  assert.equal(phone.notices.length, 0, 'the old reply cannot release the retained snapshot');
  answer(awayHost.choices);
  await tick();
  assert.equal(phone.notices.length, 1);
  assert.ok(JSON.stringify([...phone.stored]).includes(reminder(1).key));
  assert.ok(!JSON.stringify([...phone.stored]).includes(reminder().key));
});

test('a withdrawal or a fresh session discards the previous route’s waiting expiry', async t => {
  const { phone, connect, send, answer, requests } = liveConnection(t);
  for (const resumed of [true, false]) {
    await connect({ route: 'relay' });
    send({ ...reminder(), away: true });
    const stale = requests.shift();
    await connect({ resumed });
    if (resumed) send(withdrawn);
    answer(awayHost.choices);
    answer(awayHost.choices, stale);
    await tick();
    assert.equal(phone.notices.length, 0);
  }
});

test('a route change ignores old replies while waiting for the new choices', async t => {
  const { phone, connect, send, answer, requests } = liveConnection(t);
  await connect();
  const older = requests.shift();
  await connect();
  send({ ...reminder(1), away: true });
  answer(awayHost.choices, older);
  await tick();
  assert.equal(phone.notices.length, 0, 'a stale reply cannot release the new snapshot');
  answer(awayHost.choices);
  await tick();
  assert.equal(phone.notices.length, 1);
});

test('a cold start waits for the owner before restoring receipts and clears an expired sign-in', async () => {
  const phone = controller({ dates: true });
  const send = app => app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  assert.equal(send(livePhone(phone, 'owner-a').app), true);
  await tick();
  phone.reads.length = 0;
  const loading = livePhone(phone, 'loading');
  assert.equal(send(loading.app), false);
  assert.ok(!JSON.stringify(phone.reads).includes(reminder().key));
  loading.login('owner-a');
  assert.equal(send(loading.app), false);
  const signedOut = livePhone(phone, null);
  assert.ok(!JSON.stringify([...phone.stored]).includes(reminder().key));
  signedOut.login('owner-b');
  assert.equal(send(signedOut.app), true);
  await tick();
  assert.equal(phone.notices.length, 2);
});

test('the same expiry belongs to a different account or server after a cold start', async () => {
  const phone = controller({ dates: true });
  for (const [owner, server] of [['owner-a', 'official'], ['owner-b', 'official'], ['owner-b', 'private-server']]) {
    const { app } = livePhone(phone, owner, server);
    assert.equal(app.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
    await tick();
    assert.doesNotMatch(JSON.stringify([...phone.stored]), /owner-|official|private-server/);
  }
  assert.equal(phone.notices.length, 3);
});

test('a vault read failure is not a sign-out and the same owner can recover the receipt', async () => {
  const phone = controller({ dates: true });
  const send = app => app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  assert.equal(send(livePhone(phone).app), true);
  await tick();
  const unavailable = { status: 'signedOut', error: 'storage', reading: null };
  const recovering = livePhone(phone, unavailable);
  assert.ok(JSON.stringify([...phone.stored]).includes(reminder().key));
  assert.equal(send(recovering.app), false);
  recovering.login('owner');
  assert.equal(send(recovering.app), false);
  recovering.login(unavailable);
  assert.ok(JSON.stringify([...phone.stored]).includes(reminder().key));
  recovering.logout();
  assert.ok(!JSON.stringify([...phone.stored]).includes(reminder().key));
  await tick();
  assert.equal(phone.notices.length, 1);
});

test('forgetting a computer before owner recovery removes only that computer’s receipts', async () => {
  const phone = controller({ dates: true });
  const { app } = livePhone(phone);
  const other = { ...expiryHost, hostId: 'other' };
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  app.handleHostSoundEvent('host:attention', reminder(1), other);
  await tick();
  const saved = [...phone.stored];
  const loading = livePhone(phone, 'loading');
  await loading.store.removeHost('other');
  for (const [name, value] of saved) assert.equal(phone.stored.get(name), value);
  loading.login('owner');
  const again = livePhone(phone).app;
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(1), other), true);
});

test('forgetting a computer while loading leaves another computer’s pending expiry intact', async () => {
  const phone = controller({ dates: true });
  const { store, login } = livePhone(phone, 'loading');
  store.receiveUpdate('one', { hostEvent: { type: 'host:attention', raw: { ...reminder(), away: true } } });
  await store.removeHost('other');
  login('owner');
  store.receiveUpdate('one', { notificationsState: { choices: awayHost.choices } });
  await tick();
  assert.equal(phone.notices.length, 1);
  assert.equal(phone.notices[0].wantAgent.wants[0].parameters.homeCard, 'usage/one');
});

const dayMs = 86400000;
test('an item can sound again fourteen UTC days after it was last seen', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 3, 23, 59) });
  const phone = controller({ dates: true });
  const send = app => app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  const { app } = livePhone(phone);
  assert.equal(send(app), true);
  await tick();
  t.mock.timers.tick(dayMs * 13 + 60000);
  assert.equal(send(app), true);
  await tick();
  t.mock.timers.tick(dayMs * 14);
  assert.equal(send(livePhone(phone).app), true);
  await tick();
  assert.equal(phone.notices.length, 3);
});

test('a quiet replay renews only the items still present and writes at most once per UTC day', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 3) });
  const phone = controller({ dates: true });
  const { app } = livePhone(phone);
  const both = { ...reminder(), items: [...reminder().items, ...reminder(1).items] };
  assert.equal(app.handleHostSoundEvent('host:attention', both, expiryHost), true);
  await tick();
  t.mock.timers.tick(dayMs * 13);
  const idle = { ...awayHost, hostId: 'other' };
  const repeat = app => app.handleHostSoundEvent('host:attention', { ...reminder(), away: false }, idle);
  const writes = () => phone.writes.filter(value => String(value).includes(reminder().key)).length;
  const before = writes();
  assert.equal(repeat(app), false);
  assert.equal(repeat(app), false);
  assert.equal(repeat(livePhone(phone).app), false);
  assert.equal(writes(), before + 1);
  t.mock.timers.tick(dayMs * 13);
  const { app: again, store } = livePhone(phone);
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(1), expiryHost), true);
  await tick();
  await store.removeHost('other');
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
  await store.removeHost('one');
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
});

test('a disabled category still refreshes a delivered item but never claims a new one', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 3) });
  const phone = controller({ dates: true });
  const { app, store } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  t.mock.timers.tick(dayMs * 13);
  store.receiveUpdate('one', { notificationsState: { choices: { ...awayHost.choices, subscriptionExpiry: false } } });
  const raw = { ...reminder(), away: true, items: [...reminder().items, ...reminder(1).items] };
  store.receiveUpdate('one', { hostEvent: { type: 'host:attention', raw } });
  await tick();
  assert.equal(phone.notices.length, 1);
  t.mock.timers.tick(dayMs * 13);
  const { app: again } = livePhone(phone);
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(1), expiryHost), true);
});

test('correcting a future clock allows the first new stop and suppresses its repeat', async t => {
  let now = Date.UTC(2028, 0, 2);
  t.mock.method(Date, 'now', () => now);
  for (const restart of [false, true]) {
    now = Date.UTC(2028, 0, 2);
    const phone = controller({ dates: true });
    const { app } = livePhone(phone);
    const key = 'f'.repeat(32);
    const stop = { ...expired, key, items: [{ ...expired.items[0], key }] };
    assert.equal(app.handleHostSoundEvent('host:attention', stop, expiryHost), true);
    await tick();
    app.handleHostSoundEvent('host:attention', withdrawn, expiryHost);
    await tick();
    now = Date.UTC(2027, 0, 2) + dayMs * 15;
    const corrected = restart ? livePhone(phone).app : app;
    const send = () => corrected.handleHostSoundEvent('host:attention', stop, { ...expiryHost, hostId: 'other' });
    assert.equal(send(), true);
    await tick();
    assert.equal(send(), false);
    assert.equal(phone.notices.length, 2);
  }
});

const vaultUnavailable = { status: 'signedOut', error: 'storage', reading: null };
for (const resumed of [false, true]) {
  test(resumed ? 'a resumed route keeps the waiting expiry after owner recovery' :
    'a fresh session drops the waiting expiry after owner recovery', async t => {
    const { phone, connect, send, answer, requests, login } = liveConnection(t, true, vaultUnavailable);
    await connect();
    send({ ...reminder(), away: true });
    requests.shift();
    login('owner');
    await tick();
    assert.equal(requests.length, 1);
    requests.shift();
    await connect({ resumed, route: 'relay' });
    assert.equal(phone.notices.length, 0);
    answer(awayHost.choices);
    await tick();
    assert.equal(phone.notices.length, resumed ? 1 : 0);
  });
}

test('an early expiry belongs to the first connection and cannot follow a new session', async t => {
  const { phone, connect, send, answer, requests } = liveConnection(t);
  send({ ...reminder(), away: true });
  await connect();
  const stale = requests.shift();
  await connect({ resumed: false, route: 'relay' });
  answer(awayHost.choices, stale);
  answer(awayHost.choices);
  await tick();
  assert.equal(phone.notices.length, 0);
});

test('forgetting a computer survives a restart before the owner is known', async () => {
  const phone = controller({ dates: true });
  const { app } = livePhone(phone);
  const other = { ...expiryHost, hostId: 'other' };
  assert.equal(app.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
  assert.equal(app.handleHostSoundEvent('host:attention', reminder(1), other), true);
  await tick();
  const [kept, removed] = phone.notices;
  const saved = [...phone.stored];
  await livePhone(phone, vaultUnavailable).store.removeHost('other');
  for (const [name, value] of saved) assert.equal(phone.stored.get(name), value);
  const restored = livePhone(phone, 'loading');
  restored.store.hosts = restored.store.hosts.filter(h => h.id === 'one');
  restored.login('owner');
  await tick();
  assert.equal(restored.app.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
  assert.ok(!JSON.stringify([...phone.stored]).includes(reminder(1).key));
  assert.ok(phone.cancelled.includes(removed.id));
  assert.ok(!phone.cancelled.includes(kept.id));
  assert.equal(restored.app.handleHostSoundEvent('host:attention', reminder(1), expiryHost), true);
});

function failOnce(matches) {
  let failed = false;
  return (...args) => {
    if (failed || !matches(...args)) return false;
    failed = true;
    return true;
  };
}

test('an interrupted removal write is retried before owner recovery', async () => {
  for (const retry of ['observe', 'background']) {
    const phone = controller({ dates: true, failWrite: failOnce((key, text) => key === 'notifExpiryRemoved' && text) });
    const { app } = livePhone(phone);
    app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
    app.handleHostSoundEvent('host:attention', reminder(1), { ...expiryHost, hostId: 'other' });
    await tick();
    const cold = livePhone(phone, vaultUnavailable);
    await cold.store.removeHost('other');
    if (retry === 'observe') cold.app.observeSubscriptions();
    else {
      delete cold.store.setForeground; // Remove the launch fixture's stub and use AppStore.
      cold.store.setForeground(false);
    }
    await tick();
    const restored = livePhone(phone).app;
    await tick();
    assert.deepEqual(phone.cancelled, [phone.notices[1].id], retry);
    assert.equal(restored.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
    assert.equal(restored.handleHostSoundEvent('host:attention', reminder(1), expiryHost), true);
    await tick();
  }
});

test('an interrupted removal reset cannot cancel or replay a replacement after restart', async () => {
  const phone = controller({ dates: true, failWrite: failOnce((key, text) => key === 'notifExpiryRemoved' && !text) });
  const { app, store } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  await store.removeHost('one');
  await tick();
  assert.equal(app.handleHostSoundEvent('host:attention', reminder(1), expiryHost), true);
  await tick();
  const restored = livePhone(phone).app;
  await tick();
  assert.deepEqual(phone.cancelled, [phone.notices[0].id]);
  assert.equal(restored.handleHostSoundEvent('host:attention', reminder(1), expiryHost), false);
  assert.equal(phone.notices.length, 2);
});

test('pairing again retires a pending removal before another publication', async () => {
  const phone = controller({ dates: true, failCancel: failOnce(() => true) });
  const { app, store } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  await store.removeHost('one');
  await tick();
  assert.ok(phone.stored.get('notifExpiryRemoved'));
  store.subscriptionInbox.paired('one');
  await tick();
  assert.equal(phone.stored.get('notifExpiryRemoved'), '');
});

test('malformed or non-text expiry data allows a fresh delivery and deduplicates after restart', async () => {
  for (const [key, value] of [['notifExpiry', 'broken'], ['notifExpiry', 42],
    ['notifExpiryShown', true], ['notifExpiryRemoved', 42]]) {
    const phone = controller({ dates: true });
    phone.stored.set(key, value);
    const send = () => livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
    assert.equal(send(), true, key + '/' + value);
    await tick();
    assert.equal(send(), false);
    await tick();
    assert.equal(phone.notices.length, 1);
  }
});

test('an interrupted receipt read preserves unrelated receipts and the pending removal', async () => {
  let recovering = false;
  const phone = controller({ dates: true, failRead: failOnce(key => recovering && key === 'notifExpiry') });
  const { app } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  app.handleHostSoundEvent('host:attention', reminder(1), { ...expiryHost, hostId: 'other' });
  await tick();
  await livePhone(phone, vaultUnavailable).store.removeHost('other');
  const saved = phone.stored.get('notifExpiry');
  recovering = true;
  livePhone(phone);
  await tick();
  assert.equal(phone.stored.get('notifExpiry'), saved);
  assert.ok(phone.stored.get('notifExpiryRemoved'));
  const restored = livePhone(phone).app;
  await tick();
  assert.equal(restored.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
  assert.equal(restored.handleHostSoundEvent('host:attention', reminder(1), expiryHost), true);
  assert.deepEqual(phone.cancelled, [phone.notices[1].id]);
});

test('a failed cleanup leaves the explicit removal available for the next restart', async () => {
  for (const field of ['notifExpiry', 'notifExpiryShown']) {
    let blocked = false;
    const phone = controller({ dates: true, failWrite: key => blocked && key === field });
    livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
    await tick();
    await livePhone(phone, vaultUnavailable).store.removeHost('one');
    blocked = true;
    livePhone(phone);
    await tick();
    assert.ok(phone.stored.get('notifExpiryRemoved'));
    blocked = false;
    const restored = livePhone(phone);
    await tick();
    assert.equal(phone.stored.get('notifExpiryRemoved'), '');
    assert.equal(restored.app.handleHostSoundEvent('host:attention', reminder(), { ...expiryHost, hostId: 'other' }), true);
    await tick();
    assert.equal(phone.notices.length, 2);
  }
});

test('a removal stays pending until the system notification can be retired', async () => {
  const phone = controller({ dates: true });
  const { app, store } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  app.cancelById = async () => false;
  await store.removeHost('one');
  await tick();
  assert.ok(phone.stored.get('notifExpiryRemoved'));
  livePhone(phone);
  await tick();
  assert.deepEqual(phone.cancelled, [phone.notices[0].id]);
  assert.equal(phone.stored.get('notifExpiryRemoved'), '');
});

test('unreadable removal records do not authorize a cancellation or silence new alerts', async () => {
  for (const text of ['bad', '1\ninvalid:103499', '2\n' + 'a'.repeat(32) + ':103499']) {
    const phone = controller({ dates: true });
    phone.stored.set('notifExpiryRemoved', text);
    const { app } = livePhone(phone);
    assert.equal(app.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
    await tick();
    assert.deepEqual(phone.cancelled, []);
    assert.equal(phone.notices.length, 1);
  }
});

test('forgetting a computer with the vault unavailable invalidates a pending tap', async () => {
  const phone = controller({ dates: true });
  const { app, login, store } = livePhone(phone);
  let release;
  app.createWantAgent = () => new Promise(resolve => { release = resolve; });
  assert.equal(app.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
  login(vaultUnavailable);
  await store.removeHost('one');
  assert.ok(!store.hosts.some(h => h.id === 'one'));
  release({});
  await tick();
  assert.equal(phone.notices.length, 0);
});

const stopKey = 'f'.repeat(32);
const stopped = { ...expired, key: stopKey, items: [{ ...expired.items[0], key: stopKey }] };
const mixedExpiry = { kind: stopped.kind, level: 'stopped', key: 'd'.repeat(32), keys: [stopped.key, reminder().key],
  items: [...stopped.items, ...reminder().items] };

test('pairing before the receipt book loads still clears the previous pairing', async () => {
  const phone = controller({ dates: true });
  livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  const cold = livePhone(phone, vaultUnavailable);
  await cold.store.removeHost('one');
  cold.store.subscriptionInbox.paired('one');
  await tick();
  const restored = livePhone(phone).app;
  await tick();
  assert.equal(restored.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
  await tick();
  assert.equal(phone.notices.length, 2);
});

test('a failed late flush cannot restore an old receipt after removal', async () => {
  const phone = controller({ dates: true });
  const { app } = livePhone(phone);
  let reject;
  const store = app.prefsStore;
  const flush = store.flush;
  store.flush = () => {
    store.flush = flush;
    return new Promise((_, fail) => { reject = fail; });
  };
  const old = app.saveExpiryState('notifExpiry', 'old');
  assert.equal(await app.saveExpiryState('notifExpiry', ''), true);
  reject(new Error('late failure'));
  assert.equal(await old, false);
  assert.equal(phone.stored.get('notifExpiry'), '');
});

test('logout retires a legacy expiry but leaves a turn that reused its id', async () => {
  for (const replaced of ['buttons', 'subject', null]) {
    const active = [];
    const phone = controller({ dates: true, active });
    livePhone(phone).app.handleHostSoundEvent('host:attention', stopped, expiryHost);
    await tick();
    const notice = phone.notices[0];
    const id = notice.id - 1000000;
    active.push({ ...notice, id, actionButtons: replaced === 'buttons' ? [{ title: 'Open' }] : undefined });
    phone.stored.set('notifExpiryShown', phone.stored.get('notifExpiryShown').replace(notice.id + ':', id + ':'));
    const restored = livePhone(phone);
    if (replaced === 'subject') {
      restored.app.subjects.keep({ id, sessionId: 'one/s', requestId: '', entryId: '', actions: ['mute'] });
    }
    restored.logout();
    await tick();
    assert.equal(phone.cancelled.includes(id), !replaced);
  }
});

test('a refused replacement keeps the active legacy alert until a successful post', async () => {
  const active = [];
  let blocked = false;
  const phone = controller({ dates: true, active, refuse: () => blocked });
  livePhone(phone).app.handleHostSoundEvent('host:attention', stopped, expiryHost);
  await tick();
  const notice = phone.notices[0];
  const id = notice.id - 1000000;
  active.push({ ...notice, id });
  phone.stored.set('notifExpiryShown', phone.stored.get('notifExpiryShown').replace(notice.id + ':', id + ':'));
  const restored = livePhone(phone);
  blocked = true;
  restored.app.handleHostSoundEvent('host:attention', mixedExpiry, expiryHost);
  await tick();
  assert.deepEqual(phone.cancelled, []);
  blocked = false;
  restored.app.handleHostSoundEvent('host:attention', mixedExpiry, expiryHost);
  await tick();
  assert.deepEqual(phone.cancelled, [id]);
});

test('an expiry uses a separate id range from turn and request notifications', async () => {
  const phone = controller({ dates: true });
  const { app, logout } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  const id = phone.notices[0].id;
  assert.ok(id >= 1000000);
  logout();
  await tick();
  assert.ok(phone.cancelled.includes(id));
  assert.ok(phone.cancelled.every(value => value >= 1000000));
});

for (const failure of ['failWrite', 'failFlush']) {
  test('an expiry receipt survives a single ' + failure + ' and restart', async () => {
    const phone = controller({ dates: true, [failure]: failOnce(key => key === 'notifExpiry') });
    livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
    await tick();
    assert.equal(livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
    assert.equal(phone.notices.length, 1);
  });
}

for (const failure of ['failWrite', 'failRead']) {
  test('a renewal retires the restored batch after one ' + failure, async () => {
    let restarting = false;
    const phone = controller({ dates: true, [failure]: failOnce(key =>
      key === 'notifExpiryShown' && (restarting || failure === 'failWrite')) });
    livePhone(phone).app.handleHostSoundEvent('host:attention', mixedExpiry, expiryHost);
    await tick();
    restarting = true;
    const restored = livePhone(phone).app;
    assert.equal(restored.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
    await tick();
    assert.deepEqual(phone.cancelled, [phone.notices[0].id]);
  });
}

test('a removal survives a missed write without a foreground change before restart', async () => {
  const phone = controller({ dates: true, failWrite: failOnce(key => key === 'notifExpiryRemoved') });
  livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  await livePhone(phone, vaultUnavailable).store.removeHost('one');
  await tick();
  const restored = livePhone(phone).app;
  await tick();
  assert.deepEqual(phone.cancelled, [phone.notices[0].id]);
  assert.equal(restored.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
});

test('a missed removal read cannot hide a deletion or silence a paired computer', async () => {
  let restarting = false;
  const phone = controller({ dates: true, failRead: failOnce(key => restarting && key === 'notifExpiryRemoved') });
  livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  await livePhone(phone, vaultUnavailable).store.removeHost('one');
  restarting = true;
  const restored = livePhone(phone).app;
  await tick();
  assert.deepEqual(phone.cancelled, [phone.notices[0].id]);
  assert.equal(restored.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
});

test('an interrupted replacement write cannot make the previous membership retract the new alert', async () => {
  let replacing = false;
  const phone = controller({ dates: true, failWrite: failOnce((key, text) =>
    replacing && key === 'notifExpiryShown' && text.includes('\n')) });
  const { app } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', stopped, expiryHost);
  await tick();
  replacing = true;
  app.handleHostSoundEvent('host:attention', mixedExpiry, expiryHost);
  await tick();
  assert.equal(phone.notices.length, 2);
  assert.equal(livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
  await tick();
  assert.deepEqual(phone.cancelled, []);
});

test('an interrupted membership write still lets logout retire every paired computer', async () => {
  let second = false;
  const phone = controller({ dates: true, failWrite: failOnce(key => second && key === 'notifExpiryShown') });
  const { app } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', stopped, expiryHost);
  await tick();
  second = true;
  app.handleHostSoundEvent('host:attention', reminder(), { ...expiryHost, hostId: 'other' });
  await tick();
  assert.equal(phone.notices.length, 2);
  livePhone(phone).logout();
  await tick();
  assert.deepEqual(new Set(phone.cancelled), new Set(phone.notices.map(n => n.id)));
});

for (const logout of [false, true]) {
  test('an interrupted cancellation keeps the displayed row for ' + (logout ? 'logout' : 'renewal'), async () => {
    const phone = controller({ dates: true, failCancel: failOnce(() => true) });
    const first = livePhone(phone);
    first.app.handleHostSoundEvent('host:attention', mixedExpiry, expiryHost);
    await tick();
    const id = phone.notices[0].id;
    if (logout) first.logout();
    else first.app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
    await tick();
    assert.ok(phone.stored.get('notifExpiryShown').includes(id + ':'));
    const next = livePhone(phone, 'loading');
    next.store.hosts = [];
    next.login(logout ? null : 'owner');
    if (!logout) next.app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
    await tick();
    assert.ok(phone.cancelled.includes(id));
  });
}

for (const alreadySent of [false, true]) {
  test(alreadySent ? 'after restart a renewal keeps the accurate single-account alert' :
    'after restart a renewal retires the mixed alert without sounding again', async () => {
    const phone = controller({ dates: true });
    const { app } = livePhone(phone);
    const soon = reminder();
    const batch = mixedExpiry;
    if (alreadySent) {
      assert.equal(app.handleHostSoundEvent('host:attention', stopped, expiryHost), true);
      await tick();
    }
    assert.equal(app.handleHostSoundEvent('host:attention', batch, expiryHost), true);
    await tick();
    const shown = phone.notices.at(-1);
    assert.equal(shown.content.normal.title === '2 accounts need your attention', !alreadySent);
    const before = phone.cancelled.length;
    const restored = livePhone(phone).app;
    assert.equal(restored.handleHostSoundEvent('host:attention', soon, expiryHost), false);
    await tick();
    assert.equal(phone.notices.length, alreadySent ? 2 : 1);
    assert.deepEqual(phone.cancelled.slice(before), alreadySent ? [] : [shown.id]);
  });
}

test('unavailable or unrecognized displayed membership never blocks a new alert or retracts a repeat', async () => {
  for (const saved of [undefined, 'broken', '2:' + 'a'.repeat(32)]) {
    const phone = controller({ dates: true, failWrite: key => key === 'notifExpiryShown' && saved === undefined });
    const { app } = livePhone(phone);
    assert.equal(app.handleHostSoundEvent('host:attention', stopped, expiryHost), true);
    await tick();
    if (saved !== undefined) phone.stored.set('notifExpiryShown', saved);
    const again = livePhone(phone).app;
    assert.equal(again.handleHostSoundEvent('host:attention', stopped, expiryHost), false);
    assert.equal(again.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
    await tick();
    assert.deepEqual(phone.cancelled, []);
    assert.equal(phone.notices.length, 2);
  }
});

for (const offset of [-1, 15]) {
  test(offset < 0 ? 'signing out after a clock correction and restart retires the old alert' :
    'signing out after receipt expiry and restart retires the old alert', async t => {
    let now = Date.UTC(2027, 0, 2);
    t.mock.method(Date, 'now', () => now);
    const phone = controller({ dates: true });
    const { app } = livePhone(phone);
    assert.equal(app.handleHostSoundEvent('host:attention', stopped, expiryHost), true);
    await tick();
    const id = phone.notices[0].id;
    now += offset * dayMs;
    const restored = livePhone(phone);
    assert.ok(restored.store.hosts.some(h => h.id === 'one'));
    restored.logout();
    await tick();
    assert.ok(phone.cancelled.includes(id));
  });
}

test('legacy receipts do not identify the displayed members but logout still retires paired alerts', async () => {
  const active = [];
  const phone = controller({ dates: true, active });
  const { app } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', stopped, expiryHost);
  await tick();
  const id = phone.notices[0].id - 1000000;
  active.push({ ...phone.notices[0], id });
  phone.stored.delete('notifExpiryShown');
  const restored = livePhone(phone);
  assert.equal(restored.app.handleHostSoundEvent('host:attention', stopped, expiryHost), false);
  await tick();
  assert.deepEqual(phone.cancelled, []);
  restored.logout();
  await tick();
  assert.ok(phone.cancelled.includes(id));
  assert.equal(phone.cancelled.length, 3);
});

test('a cold login change withdraws the previous owner’s alerts even without a current pairing list', async () => {
  const phone = controller({ dates: true });
  livePhone(phone, 'first').app.handleHostSoundEvent('host:attention', stopped, expiryHost);
  await tick();
  const restored = livePhone(phone, 'loading');
  restored.store.hosts = [];
  restored.login('second');
  await tick();
  assert.deepEqual(phone.cancelled, [phone.notices[0].id]);
  assert.equal(restored.app.handleHostSoundEvent('host:attention', stopped, expiryHost), true);
  await tick();
  assert.equal(phone.notices.length, 2);
});

test('signing out drops receipts and snapshots that were still waiting for choices or a tap', async () => {
  const phone = controller({ dates: true });
  const { app, store, logout } = livePhone(phone);
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  await tick();
  assert.equal(phone.notices.length, 1);
  store.receiveUpdate('one', { hostEvent: { type: 'host:attention', raw: { ...reminder(1), away: true } } });
  app.handleHostSoundEvent('host:attention', reminder(7, 'd'.repeat(32)), { ...expiryHost, hostId: 'other' });
  logout();
  store.receiveUpdate('one', { notificationsState: { choices: awayHost.choices } });
  await tick();
  assert.equal(phone.notices.length, 1);
  assert.ok(phone.cancelled.includes(phone.notices[0].id));
  assert.ok(!JSON.stringify([...phone.stored]).includes(reminder().key));
  assert.equal(livePhone(phone).app.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
});

test('removing a computer clears only its receipts and keeps the others across restart', async () => {
  const phone = controller({ dates: true });
  const { app } = livePhone(phone);
  const other = { ...expiryHost, hostId: 'other' };
  app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  app.handleHostSoundEvent('host:attention', reminder(1), other);
  await tick();
  const { store, app: rebooted } = livePhone(phone);
  assert.equal(rebooted.handleHostSoundEvent('host:attention', reminder(), expiryHost), false);
  await store.removeHost('one');
  await tick();
  assert.ok(phone.cancelled.includes(phone.notices[0].id));
  assert.ok(!phone.cancelled.includes(phone.notices[1].id));
  const again = livePhone(phone).app;
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(1), other), false);
  assert.equal(again.handleHostSoundEvent('host:attention', reminder(), expiryHost), true);
});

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
  const { app, login } = livePhone(phone, 'first');
  const send = (host, event) => app.handleHostSoundEvent('host:attention', event, host);
  assert.equal(send(expiryHost, expired), true);
  await new Promise(setImmediate);
  const id = phone.notices[0].id;
  login('first');
  assert.equal(send(expiryHost, expired), false);
  assert.equal(send({ ...expiryHost, hostId: 'two' },
    { ...expired, key: 'second', items: [{ key: 'second' }] }), true);
  login('second');
  await new Promise(setImmediate);
  assert.deepEqual(new Set(phone.cancelled), new Set([id, phone.subscriptionId('other')]));
  assert.equal(phone.notices.length, 1);
  assert.equal(send(expiryHost, expired), true);
  await new Promise(setImmediate);
  assert.equal(phone.notices.length, 2);
});

test('a login change retires an in-flight publish before the new login posts to the same id', async () => {
  const phone = controller({ dates: true });
  const { app, login } = livePhone(phone, 'first');
  const steps = [];
  let finish;
  app.publishRequest = async request => {
    steps.push(['post', request.id]);
    if (steps.length === 1) await new Promise(resolve => { finish = resolve; });
    return true;
  };
  app.cancelById = async id => { steps.push(['cancel', id]); return true; };
  const send = () => app.handleHostSoundEvent('host:attention', reminder(), expiryHost);
  assert.equal(send(), true);
  await tick();
  login('second');
  assert.equal(send(), true);
  await tick();
  const id = steps[0][1];
  assert.deepEqual(steps, [['post', id]]);
  finish();
  await tick();
  assert.deepEqual(steps, [['post', id], ['cancel', id], ['cancel', phone.subscriptionId('other')], ['post', id]]);
  assert.equal(send(), false);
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

test('nested attention rejects malformed alerts and never borrows outer fields', () => {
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

test('plan notices await the same computer and account before alerting once', async () => {
  for (const response of ['on', 'off', 'reconnected', 'account', 'retry', 'immediate']) {
    const { store, published, runTimers } = agentPhone();
    Object.assign(store.hosts[0], { signal: 'connected', connection: 'direct', pushSupported: true });
    const connection = { pushSupported: true, connectionGeneration: 1 };
    store.connections.set('one', connection);
    const requests = [];
    const client = new HostSessions('one', 'Mac', async raw => requests.push(JSON.parse(raw)),
      update => store.receiveUpdate('one', update));
    store.clients.set('one', client);
    let read = store.refreshHostNotifications('one', true);
    client.receive({ type: 'event', event: { type: 'attention', attention: {
      kind: 'plan-limit', agentId: 'codex', key: 'week', level: 'near', usedPercent: 91,
      title: 'Weekly limit 91% used', body: 'Studio',
    } } });
    store.receiveUpdate('other', { notificationsState: { choices: { planLimits: true } } });
    await tick();
    runTimers();
    assert.deepEqual(published, []);
    if (response === 'reconnected') connection.connectionGeneration++;
    if (response === 'account') store.accountConnectionEpoch++;
    if (response === 'retry') {
      client.receive({ type: 'error', id: requests[0].id, error: { code: 'offline', message: 'Offline' } });
      await read;
      read = store.refreshHostNotifications('one');
    }
    const choices = { planLimits: response !== 'off' };
    client.receive({ type: 'response', id: requests.at(-1).id, result: { choices } });
    if (response === 'immediate') {
      client.receive({ type: 'event', event: { type: 'attention', attention: {
        kind: 'plan-limit', agentId: 'codex', key: 'day', level: 'near', usedPercent: 91,
        title: 'Day limit 91% used', body: 'Studio',
      } } });
    }
    await read;
    if (response !== 'immediate') store.receiveUpdate('one', { notificationsState: { choices: { planLimits: true } } });
    await tick();
    runTimers();
    assert.equal(published.length, response === 'immediate' ? 2 : ['on', 'retry'].includes(response) ? 1 : 0, response);
    client.close();
  }
});

function quotaConnection(t) {
  const { store } = agentPhone();
  Object.assign(store.hosts[0], { signal: 'connected', connection: 'direct', pushSupported: true });
  const connection = { pushSupported: true, connectionGeneration: 1 };
  store.connections.set('one', connection);
  const requests = [], events = [];
  const client = new HostSessions('one', 'Mac', async raw => requests.push(JSON.parse(raw)),
    update => store.receiveUpdate('one', update));
  store.clients.set('one', client);
  t.after(() => { store.clients.delete('one'); client.close(); });
  store.onHostEvent((id, event) => {
    if (event.raw.kind === 'plan-limit' && store.allowsHostSound(id, event)) events.push(event.raw.key);
  });
  const attend = attention => client.receive({ type: 'event', event: { type: 'attention', attention } });
  const send = key => attend({ kind: 'plan-limit', agentId: 'codex', key, level: 'near', usedPercent: 91 });
  const reply = (enabled, id = requests.at(-1).id) => client.receive(enabled === null
    ? { type: 'error', id, error: { code: 'offline', message: 'Offline' } }
    : { type: 'response', id, result: { choices: { planLimits: enabled } } });
  const read = () => store.refreshHostNotifications('one');
  const set = () => client.call(client.wire.setNotifications({ planLimits: true }));
  return { store, client, connection, requests, events, attend, send, reply, read, set };
}

for (const enabled of [true, false]) {
  test('a failed quota preference refresh preserves confirmed ' + enabled, async t => {
    const f = quotaConnection(t);
    let read = f.read();
    f.reply(enabled);
    await read;
    read = f.read();
    f.send('week');
    f.reply(null);
    await read;
    f.send('day');
    assert.deepEqual(f.events, enabled ? ['week', 'day'] : []);
    const write = f.set();
    f.reply(true);
    await write;
    assert.deepEqual(f.events, enabled ? ['week', 'day'] : []);
  });
}

test('unconfirmed quota events retry after failure and keep every distinct key', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = quotaConnection(t);
  const read = f.read();
  const keys = Array.from({ length: 65 }, (_, i) => 'limit-' + i);
  keys.forEach(f.send);
  f.send(keys[0]);
  f.reply(null);
  await read;
  t.mock.timers.tick(2000);
  await tick();
  assert.equal(f.requests.length, 2);
  f.reply(true);
  await tick();
  assert.deepEqual(f.events, keys);
});

test('only the current quota read can release a backlog, never an opt-in write', async t => {
  const f = quotaConnection(t);
  const first = f.read();
  f.send('old');
  const second = f.read();
  f.reply(true, f.requests[0].id);
  await first;
  f.send('second');
  assert.deepEqual(f.events, []);
  const write = f.set();
  f.reply(true);
  await write;
  assert.deepEqual(f.events, []);
  f.reply(true, f.requests[1].id);
  await second;
  f.send('new');
  assert.deepEqual(f.events, ['new']);
});

test('the first quota read retries before an event arrives and ignores a retired connection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = quotaConnection(t);
  const first = f.read();
  f.reply(null);
  await first;
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(f.requests.length, 2);
  f.connection.connectionGeneration++;
  const current = f.read();
  f.send('week');
  f.reply(true, f.requests[1].id);
  await tick();
  assert.deepEqual(f.events, []);
  f.reply(true);
  await current;
  assert.deepEqual(f.events, ['week']);
});

// Two failed reads leave nothing scheduled until an alert or the foreground asks again.
async function pausedQuota(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = quotaConnection(t);
  delete f.store.setForeground; // Remove the launch fixture's stub and use AppStore.
  for (const link of f.store.connections.values()) link.setForeground = () => {};
  for (const name of ['readChangingLists', 'measureHostClock', 'refreshDevices', 'onCardUsage']) f.store[name] = () => {};
  const reads = () => f.requests.filter(r => r.method === 'notifications.get');
  const answer = async enabled => { f.reply(enabled, reads().at(-1).id); await tick(); };
  const wait = async ms => { t.mock.timers.tick(ms); await tick(); };
  const comeBack = async () => { f.store.setForeground(false); f.store.setForeground(true); await tick(); };
  void f.read();
  await answer(null);
  await wait(1000);
  assert.equal(reads().length, 2);
  await answer(null);
  return { ...f, reads, answer, wait, comeBack };
}

test('failed quota reads stop after one quick retry while no alert waits', async t => {
  const f = await pausedQuota(t);
  for (const ms of [2000, 30000, 60000]) await f.wait(ms);
  assert.equal(f.reads().length, 2);
});

for (const enabled of [true, false]) {
  test('a new quota alert resumes one paused read and honors ' + enabled, async t => {
    const f = await pausedQuota(t);
    f.send('week');
    f.send('week');
    await f.comeBack();
    await f.wait(2000);
    assert.equal(f.reads().length, 3);
    f.send('week');
    await f.comeBack();
    await f.wait(5000);
    assert.equal(f.reads().length, 3);
    await f.answer(enabled);
    assert.deepEqual(f.events, enabled ? ['week'] : []);
    await f.comeBack();
    await f.wait(60000);
    assert.equal(f.reads().length, 3);
  });

  test('returning to the foreground resumes one paused quota read and honors ' + enabled, async t => {
    const f = await pausedQuota(t);
    await f.comeBack();
    await f.comeBack();
    assert.equal(f.reads().length, 3);
    await f.answer(null);
    await f.wait(60000);
    assert.equal(f.reads().length, 3);
    await f.comeBack();
    assert.equal(f.reads().length, 4);
    f.send('week');
    await f.answer(enabled);
    assert.deepEqual(f.events, enabled ? ['week'] : []);
    await f.comeBack();
    assert.equal(f.reads().length, 4);
  });
}

test('the foreground leaves offline, unsupported and confirmed quota choices alone', async t => {
  const f = await pausedQuota(t);
  f.store.hosts[0].signal = 'offline';
  await f.comeBack();
  assert.equal(f.reads().length, 2);
  f.store.hosts[0].signal = 'connected';
  await f.comeBack();
  assert.equal(f.reads().length, 3);
  f.client.receive({ type: 'error', id: f.reads().at(-1).id, error: { code: 'unknown_method', message: 'Unknown' } });
  await tick();
  await f.comeBack();
  await f.wait(60000);
  assert.equal(f.reads().length, 3);
  const write = f.set();
  f.reply(true);
  await write;
  await f.comeBack();
  assert.equal(f.reads().length, 3);
});

test('a held expiry reminder keeps its settings read retrying until it is delivered', async t => {
  const f = await pausedQuota(t);
  const delivered = [];
  f.store.subscriptionInbox = new subscriptionAlerts.SubscriptionInbox({ observeSubscriptions() {} });
  f.store.onHostEvent((_id, event) => {
    if (event.raw.kind === 'subscription-expiry') delivered.push(event.raw.key);
  });
  const notice = reminder();
  f.attend(notice);
  await tick();
  assert.equal(f.reads().length, 3);
  await f.answer(null);
  await f.wait(2000);
  assert.equal(f.reads().length, 4);
  assert.deepEqual(delivered, []);
  await f.answer(true);
  assert.deepEqual(delivered, [notice.key]);
});

test('any other alert resumes one paused settings read without starting a poll', async t => {
  const f = await pausedQuota(t);
  for (const sessionId of ['s1', 's2']) f.attend({ kind: 'permission', sessionId, title: 'Approve', body: 'Run' });
  await tick();
  assert.equal(f.reads().length, 3);
  await f.answer(null);
  await f.wait(60000);
  assert.equal(f.reads().length, 3);
});

test('a path probe without a welcome preserves the current quota read and confirmed choice', async t => {
  const f = quotaConnection(t);
  f.connection.welcomeGeneration = 1;
  const read = f.read();
  f.send('week');
  f.connection.connectionGeneration++;
  f.reply(true);
  await read;
  f.connection.connectionGeneration++;
  f.send('day');
  assert.deepEqual(f.events, ['week', 'day']);
});
