import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseSharingStatus } from '../main/ets/state/HostAdminProtocol.ts';

const examples = JSON.parse(readFileSync(new URL('./fixtures/share-page-cases.json', import.meta.url))).cases;

test('sharing preserves uncertainty, takedowns and the three service states on the wire', () => {
  const page = { id: 'a', url: 'https://page.example/', access: 'code', code: 'test' };
  for (const offered of [false, true, null, undefined]) {
    const status = parseSharingStatus({
      kettu: { offered, unreached: true }, published: [{ ...page, unconfirmed: 'public', takenDown: true }],
      unanswered: [{ id: 'b' }, { id: 'c', unmatched: true }]
    });
    assert.equal(status.kettu.offered, offered ?? undefined);
    assert.equal(status.kettu.unreached, true);
    assert.equal(status.published[0].takenDown, true);
    assert.equal(status.published[0].unconfirmed, 'public');
    assert.equal(status.published[0].code, undefined);
    assert.deepEqual(status.unanswered.map(x => [x.id, x.unmatched]), [['b', undefined], ['c', true]]);
  }
  const old = parseSharingStatus({ kettu: {}, published: [page] });
  assert.equal(old.published[0].code, 'test');
  assert.equal(old.published[0].unconfirmed, undefined);
  assert.equal(old.kettu.offered, undefined);
  assert.equal(old.unanswered, undefined);
});

test('all 34 sharing examples, including both company policies', async t => {
  const { sharePage } = await import('../main/ets/yuyu/share/SharePage.ts');
  assert.equal(examples.length, 34);
  for (const example of examples) {
    await t.test(example.id, () => {
      const s = example.page ?? example.new;
      const status = example.loaded ? parseSharingStatus({
        kettu: {
          account: s.signedIn === false ? null : { email: 'user@example.com' },
          offered: s.closed ? false : (example.page || s.targets.includes('kettu')) ? true : null,
          storage: { used: s.used * 100, limit: 100 }
        },
        cloudflare: (example.new?.targets.includes('cloudflare') || s.target === 'cloudflare')
          ? { accountId: 'demo' } : null,
        auto: { enabled: s.auto },
        published: example.page ? [{ ...s, id: 'a', url: 'https://page.example/', code: s.access === 'code' ? 'test' : null }] : []
      }) : undefined;
      const plan = sharePage({
        status, page: status?.published[0], choice: example.new?.choice ?? 'private', target: s?.target,
        head: s?.head, cloudEnabled: !s?.cloudOff, companyOff: s?.companyOff, visitors: s?.visitors,
        doing: example.doing ?? undefined, failed: example.failed ?? undefined
      });
      assert.deepEqual(Object.fromEntries(Object.keys(example.want).map(k => [k, plan[k] ?? null])), example.want);
    });
  }
});

import { ShareSession, countVisitors } from '../main/ets/yuyu/share/ShareSession.ts';
import { accessChange } from '../main/ets/yuyu/share/SharePage.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';

const url = 'https://page.example/';
const page = (access = 'code', changes = {}) => ({
  id: 'a', target: 'kettu', url, access, version: 11, code: access === 'code' ? 'test' : null, ...changes
});
const status = (published = [], changes = {}) => parseSharingStatus({
  kettu: { account: { email: 'a@example.com' }, offered: true }, published, ...changes
});
const pending = (unmatched, id = 'a') => status([], { unanswered: [{ id, unmatched }] });
const offline = () => status([], { kettu: { account: { email: 'a@example.com' }, unreached: true } });
const cloudflare = () => status([], { kettu: { account: null }, cloudflare: { accountId: 'cf' } });
const full = () => { throw new HostCallError('sharing_failed', 'Full', 'storage_full'); };
const timeout = () => { throw new Error('timeout'); };

async function phone(initial = status()) {
  const input = { connection: 1, head: 12, shown: 11, cloudEnabled: true, companyOff: false };
  const writes = [];
  let reads = 0;
  let capabilities = 0;
  const client = {
    input: () => input,
    publishes: async () => { capabilities++; return true; },
    refresh: async () => { reads++; return client.answer(); },
    answer: () => initial,
    write: async (method, params, current) => {
      await client.beforeFrame?.();
      if (!current()) throw new Error('cancelled');
      writes.push({ method, ...params });
      return client.commit();
    },
    commit: full, changed() {}
  };
  const session = new ShareSession('a', client);
  const now = () => session.snapshot();
  const button = () => now().serial;
  const press = (action = 'publish', confirmed = false, token = button()) => session.perform(token, action, confirmed);
  const item = (kind, token = button()) => session.item(token, kind, 'Access code');
  const choose = level => session.select(button(), level);
  await session.open();
  return { session, input, writes, reads: () => reads, capabilities: () => capabilities,
    client, now, button, press, item, choose };
}

for (const action of ['access:private', 'access:public', 'newCode', 'unpublish']) {
  test(action + ' withholds a held code and all sending until the change settles', async () => {
    const f = await phone(status([page()]));
    const old = f.button();
    assert.equal(f.item('copy').text, url + '\nAccess code: test');
    assert.equal(f.item('code').text, 'TEST');
    assert.equal(f.item('send').sensitive, true);
    f.client.commit = () => {
      assert.equal(f.now().plan.scene, 'code');
      assert.equal(f.now().plan.selected, 'code');
      assert.equal(f.now().plan.open, true);
      assert.equal(f.item('copy', old), undefined);
      assert.equal(f.item('code', old), undefined);
      assert.equal(f.item('send', old), undefined);
      assert.equal(f.item('send'), undefined);
      assert.equal(f.item('code'), undefined);
      assert.equal(f.item('copy').text, url);
      throw new HostCallError('sharing_failed', 'No change', 'network', undefined, undefined, true);
    };
    await f.press(action, true);
    assert.equal(f.writes.length, 1);
    assert.equal(f.now().plan.notice, 'failed');
    assert.equal(f.item('code').text, 'TEST');
    if (action === 'unpublish' || action === 'access:public') {
      await f.press(action);
      assert.equal(f.writes.length, 1);
    }
    f.client.commit = timeout;
    await f.press(action, true);
    assert.equal(f.now().plan.head, 'accessUnconfirmed');
    assert.equal(f.item('send'), undefined);
    assert.equal(f.item('code'), undefined);
    assert.equal(f.item('copy').text, url);
    f.session.receive(status([page('code', { unconfirmed: 'public' })]));
    assert.equal(f.item('copy').text, url);
    f.session.receive(status([page('code', { code: 'next' })]));
    assert.equal(f.item('code').text, 'NEXT');
    assert.equal(f.item('copy', old), undefined);
  });
}

test('crossing the middle or cancelling never writes, release writes just the confirmed final level', async () => {
  const f = await phone(status([page('private')]));
  const plan = f.now().plan;
  assert.equal(accessChange(plan, 'code', false), undefined);
  assert.equal(accessChange(plan, 'public', false), undefined);
  assert.equal(accessChange(plan, 'private', true), undefined);
  const action = accessChange(plan, 'public', true);
  await f.press(action);
  await f.press('unpublish');
  assert.equal(f.writes.length, 0);
  f.client.commit = () => status([page('public')]);
  await Promise.all([f.press(action, true), f.press(action, true)]);
  assert.deepEqual(f.writes, [{ method: 'sharing.setAccess', id: 'a', access: 'public' }]);
  assert.equal(f.now().plan.selected, 'public');
});

for (const choice of ['private', 'code']) {
  for (const when of ['before', 'during', 'send']) {
    test(choice + ' retry rejects a different account, version, access or destination ' + when, async () => {
      for (const change of [f => f.session.receive(cloudflare()),
        f => f.session.receive(status([], { kettu: { account: { email: 'b@example.com' }, offered: true } })),
        f => f.session.receive(status([page()])), f => f.session.receive(pending(false)),
        f => f.session.receive(pending(true)), f => f.input.shown++, f => f.input.head++,
        f => f.input.companyOff = true, f => f.input.connection++]) {
        const f = await phone();
        f.choose(choice);
        await f.press();
        const old = f.button();
        if (when === 'before') change(f);
        if (when === 'during') f.client.answer = () => { change(f); return status(); };
        if (when === 'send') f.client.beforeFrame = () => change(f);
        await f.press('publish', false, old);
        await f.press('publish', false, old);
        assert.deepEqual(f.writes, [{ method: 'sharing.publish', id: 'a', version: 11, target: 'kettu', access: choice }]);
      }
    });
  }
}

test('only an identical retry writes once after one check, even when tapped twice', async () => {
  const f = await phone();
  f.choose('code');
  const old = f.button();
  f.choose('private');
  await f.press('publish', false, old);
  assert.equal(f.writes.length, 0);
  await f.press();
  f.client.commit = () => status([page('private')]);
  await Promise.all([f.press(), f.press()]);
  assert.equal(f.reads(), 2);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.writes[1], f.writes[0]);
  assert.equal(f.now().plan.selected, 'private');
});

test('update retry always checks the original version and account, including at dispatch', async () => {
  for (const when of ['before', 'during', 'send', 'unchanged']) {
    const first = status([page()]);
    const f = await phone(first);
    await f.press('update');
    const old = f.button();
    if (when === 'before') f.input.head++;
    if (when === 'during') f.client.answer = () => status([page('code', { otherAccount: true })]);
    if (when === 'send') f.client.beforeFrame = () => f.input.head++;
    await f.press('update', false, old);
    assert.equal(f.writes.length, when === 'unchanged' ? 2 : 1);
    assert.ok(f.writes.every(w => w.version === 12 && w.method === 'sharing.update'));
  }
});

for (const republish of [false, true]) {
  for (const failure of [timeout, offline]) {
    test('storage refusal survives failed checks and read-only refreshes ' + failure.name + ' republish=' + republish, async () => {
      for (const final of [status([page()]), status(), pending(false), pending(true), cloudflare(),
        status([], { kettu: { account: { email: 'b@example.com' }, offered: true } })]) {
        const f = await phone(republish ? pending(true) : status());
        f.choose('code');
        await f.press();
        const retry = f.button();
        f.client.answer = failure;
        await f.press();
        f.client.answer = timeout;
        for (let i = 0; i < 3; i++) {
          assert.equal(f.now().data.failed.reason, 'storage_full');
          assert.equal(f.now().plan.notice, 'reason');
          assert.ok(f.now().plan.refreshProblem);
          assert.deepEqual(f.now().plan.buttons, ['refresh']);
          await f.press('publish', false, retry);
          await f.press();
          await f.session.open();
        }
        f.client.answer = () => final;
        await f.session.open();
        await f.press('publish', false, retry);
        assert.equal(f.reads(), 6);
        assert.equal(f.capabilities(), 5);
        assert.equal(f.writes.length, 1);
        assert.equal(f.now().data.failed, undefined);
        assert.equal(f.now().plan.link, !!final.published.length);
        assert.equal(f.now().availability === 'pending', final.unanswered?.[0]?.unmatched === false);
      }
    });
  }
}

test('lost first receipt, pending and unmatched require distinct new reads and presses', async () => {
  const f = await phone(pending(false, 'other'));
  f.client.commit = timeout;
  await f.press();
  const retry = f.button();
  assert.equal(f.now().plan.head, 'publishUnconfirmed');
  f.client.answer = () => pending(false);
  await f.press();
  assert.equal(f.now().availability, 'pending');
  await f.press();
  f.client.answer = () => pending(true);
  await f.session.open();
  assert.equal(f.now().plan.notice, 'unmatched');
  await f.press('publish', false, retry);
  assert.equal(f.writes.length, 1);
  f.client.commit = () => status([page()]);
  await f.press();
  assert.equal(f.writes.length, 2);
  assert.equal(f.now().plan.link, true);
});

test('a later event wins over stale refreshes, write failures and held buttons', async () => {
  const f = await phone();
  const old = f.button();
  f.client.commit = () => { f.session.receive(pending(true)); return timeout(); };
  await f.press();
  assert.equal(f.now().plan.notice, 'unmatched');
  assert.equal(f.now().data.failed, undefined);
  await f.press('publish', false, old);
  f.client.answer = () => { f.session.receive(status([page('private')])); return status(); };
  await f.session.open();
  assert.equal(f.now().plan.selected, 'private');
  assert.equal(f.writes.length, 1);
});

test('service outages, missing capability, no permission, sign-out and reconnect stay distinct', async () => {
  const f = await phone(offline());
  assert.equal(f.now().availability, 'unreached');
  f.client.answer = () => status([], { kettu: {} });
  await f.session.open();
  assert.equal(f.now().plan.note, 'signInOrCloudflare');
  f.client.publishes = async () => false;
  await f.session.open();
  assert.equal(f.now().availability, 'unsupported');
  f.client.publishes = async () => { throw new HostCallError('forbidden', 'Forbidden'); };
  await f.session.open();
  assert.equal(f.now().availability, 'forbidden');
  f.input.connection = -1;
  await f.session.open();
  assert.equal(f.now().availability, 'failed');
  f.input.connection++;
  f.client.publishes = async () => true;
  f.client.answer = () => status([page()]);
  await f.session.open();
  assert.equal(countVisitors(f.now()), true);
  for (const p of [page('private'), page('code', { unconfirmed: 'code' }), page('public', { target: 'cloudflare' })]) {
    f.session.receive(status([p]));
    assert.equal(countVisitors(f.now()), false);
  }
  assert.equal(f.writes.length, 0);
});

import { shareExample, preview, previewResult } from '../main/ets/yuyu/share/ShareExamples.ts';
import { caption, showPicture, atLevel } from '../main/ets/yuyu/share/ShareLayout.ts';
import { heading, notice, subtitle, explanation, buttonName } from '../main/ets/yuyu/share/SharePageText.ts';

test('all gallery IDs produce the approved controls and readable copy in both languages', () => {
  for (const { id, want } of examples) {
    const snapshot = preview(shareExample(id, 100000), 1);
    const { data, plan } = snapshot;
    assert.deepEqual(Object.fromEntries(Object.keys(want).map(k => [k, plan[k] ?? null])), want, id);
    for (const zh of [true, false]) {
      const lines = plan.sub.flat().map(part => subtitle(part, data, 100000, zh, false));
      if (plan.head) lines.push(heading(plan.head, data, zh));
      if (plan.note) lines.push(explanation(plan.note, 'Computer', zh));
      if (plan.notice) lines.push(notice(snapshot, 'Computer', zh).title);
      for (const button of plan.buttons) lines.push(buttonName(button, zh));
      for (const line of lines) assert.ok(line && !/undefined|NaN|Kettu/.test(line), id + ' ' + line);
    }
  }
});

test('the caption fits above the scarf and sunset at both phone widths and enlarged sizes', () => {
  for (const width of [320, 360, 390, 412, 440, 600, 800]) {
    for (const scale of [0.85, 1, 1.08, 1.16, 1.25]) {
      for (const zh of [true, false]) {
        const sky = caption(width, scale, zh, 'public', 1);
        assert.ok(sky.top + sky.line + sky.gap + sky.subLine <= width * 0.294 + 0.001);
        assert.ok(sky.left + sky.subWidth <= width * 0.56);
        const code = caption(width, scale, zh, 'code', 3);
        assert.ok(code.top + 2 * code.line + code.gap + 3 * code.subLine <= width * 0.433 + 0.001);
        assert.ok(code.left + code.subWidth <= width * 0.38);
      }
    }
  }
  assert.equal(showPicture(360, 360, 680, 2, 1), true);
  for (const sizes of [[390, 390, 559, 2, 1], [380, 940, 590, 2, 1], [801, 801, 1200, 2, 1],
    [440, 440, 960, 5, 1.24], [440, 440, 960, 6, 1.32], [440, 440, 960, 2, 1.3]]) {
    assert.equal(showPicture(...sizes), false);
  }
  assert.deepEqual([-15, 58, 164, 280, 345].map(x => atLevel(x, 330)), ['private', 'private', 'code', 'public', 'public']);
});

import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { publishedArtifactShortUrl } from '../../../yuyu_kit/src/main/ets/index.ts';
import * as layout from '../main/ets/yuyu/share/ShareLayout.ts';
import * as copy from '../main/ets/yuyu/share/SharePageText.ts';
import * as plans from '../main/ets/yuyu/share/SharePage.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';

const parts = {
  ...layout, ...copy, ...plans, publishedArtifactShortUrl, ShareSession, countVisitors,
  scaledFont: (size, step) => size * [0.85, 0.92, 1, 1.08, 1.16, 1.24, 1.32][step],
  TransitionEffect: { OPACITY: { animation: () => ({}) } },
  YuyuType: { button: { size: 16 }, buttonSmall: { size: 14 } },
  emptyInstanceSnapshot: () => ({ policy: { allowPublicSharing: true } }),
  artifactCopy: () => ({ accessCode: 'Access code' }),
};
Object.assign(parts, load('components/YuyuControls.ets', parts));
Object.assign(parts, load('yuyu/share/ShareLevels.ets', parts));
Object.assign(parts, load('yuyu/share/SharePageView.ets', parts));

function animateTo(options, update) {
  assert.equal(options.duration, 450);
  update();
  options.onFinish?.();
}

test('redraw every example on the same ArkUI page across light, dark, large and landscape layouts', () => {
  const view = open(parts.SharePageView, {
    palette: {}, title: 'Report', computer: 'Computer', now: 100000, snapshot: preview(shareExample('loading', 0), 0),
    getUIContext: () => ({ animateTo })
  });
  for (const zh of [false, true]) {
    for (const [widthVp, screen, room, step, dark] of [
      [360, 360, 640, 2, false], [440, 440, 950, 4, true], [390, 900, 420, 2, false],
      [360, 360, 720, 6, true], [840, 840, 1300, 2, false]
    ]) {
      Object.assign(view, { widthVp, screen, room, step, dark, zh });
      for (const [i, { id }] of examples.entries()) {
        const snapshot = preview(shareExample(id, 100000), i + 1);
        view.snapshot = snapshot;
        const words = textOn(view);
        const plan = snapshot.plan;
        assert.ok(words.includes(heading(plan.head, snapshot.data, zh)), id + ' ' + words);
        assert.equal(all(view, 'SharePicture').length, Number(!!plan.scene && view.painted()));
        if (plan.notice) assert.ok(words.includes(notice(snapshot, 'Computer', zh).title), id + ' ' + words);
        for (const button of plan.buttons) assert.ok(words.includes(buttonName(button, zh)), id + ' ' + words);
        assert.equal(words.includes('7K4M'), plan.code, id);
        assert.equal(words.includes('Access code') || words.includes('访问密码'), plan.levels !== 'none', id);
      }
    }
  }
});

test('real segmented controls handle taps, drag cancellation, crossing and delayed confirmation', async () => {
  const f = await phone(status([page('private')]));
  let dialog;
  const view = open(parts.SharePageView, {
    palette: {}, snapshot: f.now(), zh: true,
    getUIContext: () => ({ animateTo, showAlertDialog: options => { dialog = options; } }),
    onAct: (serial, action, confirmed) => f.press(action, confirmed, serial)
  });
  const row = mountedComponent(view, parts.ShareLevels);
  const down = () => all(row, 'Stack')[0].onTouch[0]({ type: 'TouchType.Down', changedTouches: [{ x: 30 }] });
  const pan = () => all(row, 'Stack')[0].priorityGesture[0].set;
  down();
  pan().onActionUpdate[0]({ offsetX: 128 });
  pan().onActionCancel[0]();
  assert.equal(f.writes.length, 0);
  down();
  pan().onActionUpdate[0]({ offsetX: 128 });
  pan().onActionUpdate[0]({ offsetX: 265 });
  pan().onActionEnd[0]({ offsetX: 265 });
  assert.equal(f.writes.length, 0);
  dialog.primaryButton.action();
  assert.equal(f.writes.length, 0);
  controls(row).find(c => c.label.endsWith('公开')).press();
  f.session.receive(status([page('code')]));
  dialog.secondaryButton.action();
  assert.equal(f.writes.length, 0);
  view.snapshot = f.now();
  f.client.commit = () => status([page('public')]);
  controls(view).find(c => c.label.endsWith('公开')).press();
  dialog.secondaryButton.action();
  await new Promise(setImmediate);
  assert.deepEqual(f.writes, [{ method: 'sharing.setAccess', id: 'a', access: 'public' }]);
});

test('the live channel distinguishes unchanged refusals, events, visitor counts and late reads', async () => {
  const sent = [];
  let saved;
  const client = new HostSessions('h', 'Computer', async raw => { sent.push(JSON.parse(raw)); },
    update => { if (update.sharingStatus) saved = update.sharingStatus; });
  const answer = async (request, result) => {
    const pending = client.call(request);
    await new Promise(setImmediate);
    assert.equal(sent.at(-1).method, request.method);
    client.receive({ type: 'response', id: sent.at(-1).id, result });
    return pending;
  };
  const wire = client.wire;
  await assert.rejects(answer(wire.request('sharing.newCode', { id: 'a' }), { failed: 'network', unchanged: true }),
    err => err instanceof HostCallError && err.sharingUnchanged === true && err.reason === 'network');
  const raw = { kettu: { account: { email: 'a@example.com' }, offered: true }, published: [page()] };
  assert.equal((await answer(wire.request('sharing.publish', { id: 'a' }), { status: raw })).sharingStatus.published[0].access, 'code');
  const pendingRead = client.call(wire.refreshSharing());
  await new Promise(setImmediate);
  client.receive({ type: 'event', event: { type: 'sharing.changed', status: { ...raw, published: [page('private')] } } });
  client.receive({ type: 'response', id: sent.at(-1).id, result: raw });
  assert.equal((await pendingRead).sharingStatus, undefined);
  assert.equal(saved.published[0].access, 'private');
  assert.equal((await answer(wire.shareVisitors('a'), 3)).shareVisitors, 3);
  assert.deepEqual(sent.at(-1).params, { id: 'a' });
});

test('the sheet follows only its computer, pauses visitors in the background and refreshes on reconnect', async () => {
  let notify;
  let event;
  let generation = 1;
  const calls = [];
  const timers = [];
  const store = {
    inForeground: true, hostOnline: () => true, hostClockNow: () => 100000, hostConnectionGeneration: () => generation,
    hostSharingByHost: {}, isHostCloudEnabled: () => true, onHostConnectionChange(fn) { notify = fn; return () => { notify = null; }; },
    onHostEvent(fn) { event = fn; return () => { event = null; }; },
    hostPublishes: async id => { calls.push('info ' + id); return true; },
    refreshHostSharing: async id => { calls.push('refresh ' + id); return status([page()]); },
    shareVisitors: async (id, art) => { calls.push('visitors ' + id + '/' + art); return 4; }
  };
  const { ArtifactShareSheet } = load('yuyu/share/ShareSheet.ets', {
    ...parts, setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: () => {}
  });
  const sheet = open(ArtifactShareSheet, { store, headVersion: 11, art: { hostId: 'h', id: 'a' } });
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['info h', 'refresh h', 'visitors h/a']);
  assert.equal(sheet.snapshot.data.visitors, 4);
  assert.equal(timers.at(-1).ms, 15000);
  store.inForeground = false;
  timers.at(-1).fn();
  assert.equal(calls.length, 3);
  store.inForeground = true;
  notify('');
  await new Promise(setImmediate);
  assert.equal(calls.length, 4);
  store.hostSharingByHost.h = status([page('private')]);
  event('another', { type: 'sharing.changed' });
  assert.equal(sheet.snapshot.plan.scene, 'code');
  event('h', { type: 'sharing.changed' });
  timers.at(-1).fn();
  assert.equal(calls.length, 4);
  generation++;
  notify('h');
  await new Promise(setImmediate);
  assert.deepEqual(calls.slice(4), ['info h', 'refresh h', 'visitors h/a']);
  sheet.aboutToDisappear();
  timers.at(-1).fn();
  assert.equal(calls.length, 7);
  assert.equal(notify, null);
  assert.equal(event, null);
});

test('copying a code is local to this device and expiry leaves a later copy alone', () => {
  let revision = 0;
  let cleared = 0;
  let scope;
  const timers = [];
  const board = {
    setDataSync: () => { revision++; }, getChangeCount: () => revision,
    clearDataSync: () => { cleared++; }
  };
  const pasteboard = {
    getSystemPasteboard: () => board, ShareOption: { LOCALDEVICE: 'local' },
    createData: () => ({ getProperty: () => ({}), setProperty: prop => { scope = prop.shareOption; } })
  };
  const { copyItem } = load('yuyu/share/ShareSheet.ets', {
    ...parts, pasteboard, setTimeout: (fn, ms) => timers.push({ fn, ms })
  });
  copyItem({ text: 'test', sensitive: true });
  assert.equal(scope, 'local');
  assert.equal(timers[0].ms, 60000);
  copyItem({ text: url, sensitive: false });
  timers[0].fn();
  assert.equal(cleared, 0);
  copyItem({ text: 'test', sensitive: true });
  timers[1].fn();
  assert.equal(cleared, 1);
});

test('an unrelated host event during a lost write cannot restore the old access code', async () => {
  for (const result of [timeout, () => undefined, () => status([page('public')])]) {
    const f = await phone(status([page()]));
    f.client.commit = () => {
      f.session.receive(status([page(), page('public', { id: 'another' })]));
      return result();
    };
    await f.press('access:public', true);
    assert.equal(f.now().plan.head, 'accessUnconfirmed');
    assert.equal(f.item('code'), undefined);
    assert.equal(f.item('send'), undefined);
    assert.equal(f.item('copy').text, url);
    assert.equal(f.writes.length, 1);
  }
});

test('an unrelated event cannot erase a storage refusal when the retry check times out', async () => {
  const f = await phone();
  await f.press();
  f.client.answer = () => {
    f.session.receive(status([page('code', { id: 'another' })]));
    return timeout();
  };
  await f.press();
  await f.session.open();
  assert.equal(f.now().data.failed?.reason, 'storage_full');
  assert.equal(f.now().plan.refreshProblem, 'checkFailed');
  assert.deepEqual(f.now().plan.buttons, ['refresh']);
  assert.equal(f.writes.length, 1);
});

test('a press held across a change cannot copy or send under a different selection', async () => {
  const f = await phone(status([page()]));
  const items = [];
  const view = open(parts.SharePageView, {
    palette: {}, snapshot: f.now(), zh: true,
    onItem: async (token, kind) => { items.push(f.item(kind, token)); return true; }
  });
  const down = () => all(view, 'Column').find(c => c.onTouch).onTouch[0]({ type: 'TouchType.Down' });
  for (const label of ['发给别人', '复制链接和密码', 'TEST']) {
    const button = controls(view).find(c => c.label === label);
    down();
    f.session.receive(status([page('code', { version: f.now().data.page.version + 1 })]));
    view.snapshot = f.now();
    await button.press();
    assert.deepEqual(items, []);
  }
  await view.transfer('link', f.button());
  assert.equal(view.mainLabel(), '✓ 已复制');
  await view.transfer('copy', f.button());
  assert.equal(view.mainLabel(), '✓ 已复制，60 秒后清除');
  view.aboutToDisappear();
});

test('a status without a matching receipt is not evidence of a write', async () => {
  const f = await phone();
  f.client.commit = () => status();
  await f.press();
  assert.equal(f.now().plan.head, 'publishUnconfirmed');
  assert.equal(f.writes.length, 1);
  f.session.receive(status([page()]));
  f.client.commit = () => { f.input.head++; return undefined; };
  await f.press('newCode');
  assert.equal(f.now().plan.head, 'accessUnconfirmed');
  assert.equal(f.item('send'), undefined);
  assert.equal(f.item('copy').text, url);
});

test('choosing Cloudflare requires a new publish even when the other target disappears', async () => {
  const both = status([], { cloudflare: { accountId: 'cf' } });
  const f = await phone(both);
  assert.equal(f.now().plan.publishTo, true);
  f.choose('code');
  await f.press();
  const retry = f.button();
  f.choose('cloudflare');
  f.session.receive(cloudflare());
  assert.equal(f.now().data.failed, undefined);
  assert.equal(f.now().plan.levels, 'none');
  await f.press('publish', false, retry);
  assert.equal(f.writes.length, 1);
  f.client.commit = () => status([page('public', { target: 'cloudflare' })]);
  await f.press();
  assert.deepEqual(f.writes.map(w => [w.target, w.access]), [['kettu', 'code'], ['cloudflare', 'public']]);
});

test('the host opens a link before confirmation and stale links never reach it', async () => {
  const f = await phone(status([page()]));
  const steps = [];
  const store = { inForeground: true, openHostSharedLink: async (host, id) => {
    steps.push([host, id]);
    return url + 'confirmed';
  } };
  const { ArtifactShareSheet } = load('yuyu/share/ShareSheet.ets', {
    ...parts, askLinkConfirmation: link => steps.push(link)
  });
  const sheet = { store, host: 'computer', artifact: 'a', session: f.session, onClose: () => steps.push('close') };
  const openLink = ArtifactShareSheet.struct.prototype.openLink.bind(sheet);
  await openLink(f.button());
  assert.deepEqual(steps, [['computer', 'a'], 'close', url + 'confirmed']);
  const old = f.button();
  const opening = openLink(old);
  f.session.receive(status([]));
  await opening;
  await openLink(old);
  assert.equal(steps.length, 4);
});

for (const condition of ['pending', 'unmatched', 'destination', 'refusal']) {
  test('an outage preserves ' + condition + ' and a read-only recovery issues no write', async () => {
    const f = await phone();
    f.choose('code');
    if (condition === 'refusal') await f.press();
    const old = f.button();
    const outage = offline();
    if (condition === 'destination') outage.kettu.accountEmail = 'b@example.com';
    if (condition === 'pending' || condition === 'unmatched') {
      outage.unanswered = [{ id: 'a', unmatched: condition === 'unmatched' }];
    }
    f.session.receive(outage);
    assert.equal(f.now().plan.refreshProblem, 'unreached');
    const warning = f.now().availability === 'ready' ? notice(f.now(), 'Computer', false).detail :
      copy.readProblem(f.now(), false);
    assert.match(warning, /reach the sharing service/);
    if (condition === 'pending') assert.match(warning, /last publish/);
    if (condition === 'unmatched') assert.match(warning, /may already be online/);
    if (condition === 'destination') assert.match(warning, /account changed/);
    if (condition === 'refusal') assert.equal(f.now().data.failed.reason, 'storage_full');
    await f.press('publish', false, old);
    await f.press();
    const back = status();
    back.kettu.accountEmail = outage.kettu.accountEmail;
    back.unanswered = outage.unanswered;
    f.client.answer = () => back;
    await f.session.open();
    assert.equal(f.now().plan.refreshProblem, undefined);
    assert.equal(f.now().data.choice, 'code');
    assert.equal(f.writes.length, condition === 'refusal' ? 1 : 0);
    assert.equal(f.reads(), 2);
  });
}

test('a cached audience survives an outage with a second, public destination available', async () => {
  const f = await phone();
  f.choose('code');
  for (const cf of [undefined, { accountId: 'cf' }]) {
    const old = f.button();
    const cached = status([], { cloudflare: cf });
    cached.kettu.unreached = true;
    f.session.receive(cached);
    const active = f.now();
    assert.equal(active.plan.selected, 'code');
    assert.equal(active.plan.publishTo, !!cf);
    assert.equal(active.plan.notice, 'unreached');
    assert.deepEqual(active.plan.buttons, ['refresh']);
    await f.press('publish', false, old);
    await f.press();
    f.client.answer = () => status();
    await f.session.open();
    await f.press('publish', false, active.serial);
    assert.equal(f.now().plan.selected, 'code');
    assert.equal(f.writes.length, 0);
  }
});

test('only a debug demo launch opens the gallery, where changing access is simulated', () => {
  const timers = [];
  const BuildProfile = { DEBUG: false };
  const { ShareGallery } = load('yuyu/share/ShareGallery.ets', {
    ...parts, BuildProfile, preview, shareExample, previewResult,
    setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: () => {}
  });
  const demo = JSON.stringify({ enabled: true, route: 'artifacts', shareExample: 'code-watch' });
  open(ShareGallery, { demo });
  BuildProfile.DEBUG = true;
  open(ShareGallery, { demo: JSON.stringify({ route: 'artifacts', shareExample: 'code-watch' }) });
  assert.equal(timers.length, 0);
  const sheet = open(ShareGallery, { demo });
  timers.shift().fn();
  assert.equal(sheet.visible, true);
  assert.equal(sheet.snapshot.plan.selected, 'code');
  sheet.act(sheet.snapshot.serial, 'access:private');
  assert.equal(sheet.snapshot.plan.selected, 'code');
  assert.equal(sheet.snapshot.plan.spinner, 'private');
  assert.equal(timers[0].ms, 600);
  timers.shift().fn();
  assert.equal(sheet.snapshot.plan.selected, 'private');
  assert.equal(sheet.snapshot.plan.code, false);
});

test('illustrations retain only the current and outgoing images and respect reduced motion', () => {
  const animations = [];
  const { SharePicture } = load('yuyu/share/SharePicture.ets', { $r: key => key });
  const view = open(SharePicture, {
    scene: 'private', getUIContext: () => ({ animateTo(options, update) { animations.push(options); update(); } })
  });
  const count = () => all(view, 'Image').length;
  assert.equal(count(), 1);
  view.scene = 'code';
  assert.equal(count(), 2);
  assert.equal(animations[0].duration, 450);
  view.scene = 'public';
  assert.equal(count(), 2);
  animations[0].onFinish();
  assert.equal(count(), 2);
  animations[1].onFinish();
  assert.equal(count(), 1);
  view.still = true;
  view.scene = 'private';
  assert.equal(count(), 1);
  assert.equal(animations.length, 2);
});
