import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { SessionCardFeed } from '../main/ets/form/SessionCardFeed.ts';
import * as home from '../main/ets/form/HomeSnapshot.ts';
import { homeData } from '../main/ets/form/HomeData.ts';

import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as copy from '../main/ets/yuyu/YuyuSessionCardText.ts';
import { utf8Encode } from '@yuyu/kit';
import { readSnapshot } from '../main/ets/form/SessionSnapshot.ts';

const host = { id: 'h', name: 'Private Mac', connection: 'direct', addresses: ['192.0.2.55'] };
const now = new Date(2026, 7, 2, 23, 55).getTime();
const day = new Date(2026, 7, 2).getTime();
const reset = now + 60_000;
const summary = {
  days: [{ day: 13, agentId: 'a', input: 42, cacheRead: 8 }, { day: 0, agentId: 'a', input: 12 }],
  models: [], projects: [], sources: {}, agents: [], pricesAsOf: '',
};
const agents = [{ id: 'codex', name: 'Private agent', state: 'ready', token: 'never',
  account: { kind: 'subscription', label: 'Private plan', email: 'hidden@example.org' },
  limits: [{ window: 'five_hour', label: '5h', observedAt: now, usedPercent: 80, resetsAt: reset, state: 'ok' }] }];
const bot = { id: 'a', name: 'Private Bot', hostId: 'h', status: 'needs_you', needsYouCount: 1, updatedAt: now };
const session = { hostId: 'h', id: 'h/one', title: 'Private session', phase: 'needs_you', updatedAt: now };
function cards() {
  const files = new Map();
  const calls = [];
  const feed = new SessionCardFeed({
    save(snapshot, name) {
      if (snapshot === null) files.delete(name);
      else files.set(name, JSON.stringify(snapshot));
      return true;
    },
    async refresh() {},
  });
  const update = (details = true, fresh) => feed.update([host], [session], details, fresh, false, [bot]);
  feed.observe('a', { status: 'signedOut' });
  update(true, 'h');
  feed.receivedBots('h');
  const ask = async (id, method) => {
    calls.push([id, method]);
    return method === 'agents.list' ? agents : summary;
  };
  const read = name => home.readHome(files.get(name));
  return { feed, files, calls, ask, update, read };
}

test('only installed usage widgets read, once per live computer in 15 minutes, never over an open page', async () => {
  const { feed, calls, ask } = cards();
  await feed.readUsage([], false, ask, now);
  await feed.readUsage(['Sessions', 'Bot'], false, ask, now);
  await feed.readUsage(['Usage', 'PlanLimits'], true, ask, now);
  assert.deepEqual(calls, []);
  await feed.readUsage(['Usage', 'Overview', 'PlanLimits'], false, ask, now);
  await feed.readUsage(['Usage', 'Overview'], false, ask, now + 899999);
  assert.deepEqual(calls.sort(), [['h', 'agents.list'], ['h', 'usage.summary']]);
  await feed.readUsage(['Usage'], false, ask, now + 900000);
  assert.equal(calls.length, 3);
});

test('old account replies, restored Bot names and sessions cannot populate the new owner', async () => {
  const { feed, update, files } = cards();
  const gate = Promise.withResolvers();
  const read = feed.readUsage(['Usage', 'Overview'], false, () => gate.promise, now);
  await settle();
  feed.observe('b', { status: 'signedOut' });
  update();
  assert.doesNotMatch(JSON.stringify([...files.values()]), /Private/);
  feed.update([host], [], true, 'h', false, []);
  gate.resolve(summary);
  await read;
  feed.update([host], [], true, undefined, false, []);
  assert.doesNotMatch(JSON.stringify([...files.values()]), /Private/);
  assert.equal(JSON.parse(files.get('Usage')).spend, undefined);
});

test('date the token totals and discard an expired limit even on a redraw without a host', async () => {
  const { feed, ask, read, update } = cards();
  await feed.readUsage(['Usage', 'Overview', 'PlanLimits'], false, ask, now);
  update();
  const usage = read('Usage');
  assert.equal(usage.spend.day, day);
  assert.deepEqual(usage.spend.days, [12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50]);
  const shown = (name, time) => homeData(name, read(name), false, time);
  assert.match(JSON.stringify(shown('Usage', now)), /50/);
  assert.match(JSON.stringify(shown('Usage', now)), /62/);
  assert.equal(shown('Usage', now + 3600000).rows[0].title, '08/02');
  assert.equal(homeData('Usage', usage, false, now, 2).rows.length, 1);
  assert.equal(homeData('Overview', read('Overview'), false, now, 3, 1.4).rows.length, 2);
  assert.match(shown('PlanLimits', now).rows[0].detail, /08\/02 23:56/);
  for (const name of ['PlanLimits', 'Overview']) {
    assert.match(JSON.stringify(shown(name, now)), /80%/);
    assert.doesNotMatch(JSON.stringify(shown(name, reset)), /80%/);
  }
  assert.deepEqual(shown('Overview', now).rows.slice(0, 3).map(row => row.link),
    ['session/h/one', 'bot/h/a', 'usage/h']);
});

test('a privacy change removes all names without saving the transport or account', async () => {
  const { feed, ask, files, update, read } = cards();
  await feed.readUsage(['Usage', 'PlanLimits', 'Overview'], false, ask, now);
  update();
  assert.match(files.get('Overview'), /Private Bot/);
  assert.doesNotMatch(files.get('Overview'), /192\.0|never|hidden@/);
  update(false);
  assert.doesNotMatch(JSON.stringify([...files.values()]), /Private/);
  const data = read('Overview');
  assert.ok(data);
  for (const bad of [{ ...data, updatedAt: -1 }, { ...data, limits: [{ percent: '2' }] },
    { ...data, bots: [{ ...data.bots[0], title: 'x'.repeat(121) }] }]) {
    assert.equal(home.readHome(JSON.stringify(bad)), null);
  }
});

test('a tap can only open a current computer and a live Bot', () => {
  const { feed, update } = cards();
  const resolve = value => feed.destination(feed.link({ homeCard: value }), [host], [session], 'en');
  update();
  assert.equal(resolve('usage/h').hostId, 'h');
  assert.ok(resolve('usage/removed').notice);
  assert.equal(resolve('bot/h/a').botId, 'a');
  assert.ok(resolve('bot/h/removed').notice);
  assert.equal(feed.link({ homeCard: 'delete/h/one' }), null);
  assert.equal(feed.link({ params: 'null' }), null);
});

test('gallery supports the requested sizes and scheduled local redraws', () => {
  const forms = JSON.parse(readFileSync(new URL('../main/resources/base/profile/form_config.json', import.meta.url))).forms;
  for (const name of ['Usage', 'PlanLimits', 'Overview']) {
    const item = forms.find(form => form.name === name);
    assert.deepEqual(item.supportDimensions, name === 'Overview' ? ['2*4', '4*4'] : ['2*2', '2*4']);
    assert.ok(item.updateEnabled && item.updateDuration > 0);
  }
});


test('the open page supplies daily totals, ignores hourly and filtered replies and supersedes a slow widget', async () => {
  const { feed, read, update } = cards();
  const gate = Promise.withResolvers();
  const slow = feed.readUsage(['Usage'], false, () => gate.promise, now);
  const dayStarts = Array.from({ length: 15 }, (_, i) => day + (i - 13) * 86400000);
  const page = feed.pageRead('h', 'usage.summary', { scope: 'computer', dayStarts });
  page(summary);
  gate.resolve({ ...summary, days: [] });
  await slow;
  assert.equal(feed.pageRead('h', 'usage.summary', { scope: 'kettu', dayStarts }), undefined);
  assert.equal(feed.pageRead('h', 'usage.summary', { scope: 'computer', dayStarts: [0, 3600000] }), undefined);
  update();
  assert.equal(read('Usage').spend.days[13], 50);
});

test('foreground discovery and lock changes go through the actual launcher and extension bindings', async () => {
  const files = new Map();
  const fileIo = {
    accessSync: path => files.has(path), readTextSync: path => files.get(path), OpenMode: {},
    openSync: path => ({ fd: path }), closeSync() {}, unlinkSync: path => files.delete(path),
    writeSync(path, bytes) { files.set(path, Buffer.from(bytes).toString()); return bytes.byteLength; },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
  };
  const data = load('form/SessionCardData.ets', {
    ...copy, fileIo, readSnapshot, ...home, homeData, formBindingData: { createFormBindingData: v => v },
    i18n: { System: { getAppPreferredLanguage: () => 'zh-CN' } },
  });
  let enabled = false;
  let installed = [];
  const shown = new Map();
  const formProvider = {
    getPublishedRunningFormInfos: async () => installed.map(formName => ({ formName, formId: formName, dimension: 3 })),
    updateForm: async (id, data) => shown.set(id, data),
  };
  const widget = load('form/SessionWidget.ets', {
    ...data, fileIo, formProvider, utf8Encode, SessionCardFeed,
    securityLock: { snapshot: () => ({ enabled }) },
    notificationController: { snapshot: () => ({ prefs: { showDetails: true } }) },
  });
  const { calls, ask } = cards();
  const store = { sessionCardHosts: () => [host], sessions: [session], bots: [bot], requestHost: ask,
    cardForeground: () => true, usagePageOpen: false };
  widget.observeCardAccount('app', 'a', { status: 'signedOut' });
  widget.sessionCardFeed.receivedBots('h');
  widget.updateSessionCard(store, 'h');
  await settle();
  assert.equal(calls.length, 0);
  installed = ['Usage', 'PlanLimits', 'Overview'];
  await widget.readCardUsage(store);
  await settle();
  assert.equal(calls.length, 2);
  assert.match(JSON.stringify(shown.get('Overview')), /Private Bot/);
  enabled = true;
  widget.updateSessionCard(store);
  await settle();
  assert.doesNotMatch(JSON.stringify([...files.values(), ...shown.values()]), /Private/);
  assert.equal(data.storedSessionCard('app', 'Overview').heading, '总览');
  widget.observeCardAccount('app', 'b', { status: 'signedOut' });
  assert.equal(files.size, 0);
});
