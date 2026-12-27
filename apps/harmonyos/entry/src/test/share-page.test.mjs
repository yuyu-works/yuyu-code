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

import { all, controls, load, mountedComponent, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { publishedArtifactShortUrl } from '../../../yuyu_kit/src/main/ets/index.ts';
import * as layout from '../main/ets/yuyu/share/ShareLayout.ts';
import * as copy from '../main/ets/yuyu/share/SharePageText.ts';
import * as plans from '../main/ets/yuyu/share/SharePage.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';

const parts = {
  ...layout, ...copy, ...plans, publishedArtifactShortUrl, ShareSession, countVisitors,
  $r: key => key, DrawerSize: { cardRadius: 30 },
  scaledFont: (size, step) => size * [0.85, 0.92, 1, 1.08, 1.16, 1.24, 1.32][step],
  TransitionEffect: { OPACITY: { animation: () => ({}) } },
  YuyuType: { button: { size: 16 }, buttonSmall: { size: 14 } },
  emptyInstanceSnapshot: () => ({ policy: { allowPublicSharing: true } }),
  artifactCopy: () => ({ accessCode: 'Access code' }),
};
Object.assign(parts, load('components/YuyuControls.ets', parts));
Object.assign(parts, load('yuyu/share/ShareLevels.ets', parts));
Object.assign(parts, load('yuyu/share/ShareMotion.ets', parts));
Object.assign(parts, load('yuyu/share/SharePicture.ets', parts));
Object.assign(parts, load('yuyu/share/SharePageView.ets', parts));

function createAnimator() {
  return { play() { this.onFinish(); }, cancel() {} };
}

test('redraw every example on the same ArkUI page across light, dark, large and landscape layouts', () => {
  const view = open(parts.SharePageView, {
    palette: {}, title: 'Report', computer: 'Computer', now: 100000, snapshot: preview(shareExample('loading', 0), 0),
    getUIContext: () => ({ createAnimator })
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
    getUIContext: () => ({ createAnimator, showAlertDialog: options => { dialog = options; } }),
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
    hostSharingByHost: {}, hostPairingKey: id => id, isHostCloudEnabled: () => true,
    onHostConnectionChange(fn) { notify = fn; return () => { notify = null; }; },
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
  const changed = { type: 'sharing.changed', sharingStatus: store.hostSharingByHost.h };
  event('another', changed);
  assert.equal(sheet.snapshot.plan.scene, 'code');
  event('h', changed);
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

function shareTransition(still = false, step = 2, dark = false) {
  const animations = [];
  const view = open(parts.SharePageView, {
    palette: { ink: 'plain' }, zh: true, room: 810, screen: 366, widthVp: 366, step, still, dark,
    snapshot: preview(shareExample('private-auto', 0), 1),
    getUIContext: () => ({ createAnimator(options) {
      const animator = { ...options, play() {}, cancel() { this.cancelled = true; } };
      animations.push(animator);
      return animator;
    } })
  });
  textOn(view);
  return {
    view, animations,
    images: () => all(view, 'Image'),
    ink: () => textNodes(view)[0].set.fontColor[0],
    change(id) {
      view.snapshot = preview(shareExample(id, 0), view.snapshot.serial + 1);
      textOn(view);
    }
  };
}

test('reduced motion keeps the painted layer and ink until the replacement decodes', () => {
  const f = shareTransition(true);
  const decode = { loadingStatus: 1 };
  assert.equal(f.ink(), 'plain');
  f.images()[0].onComplete[0](decode);
  assert.equal(f.ink(), '#FFFFFF');
  for (const [id, before, after] of [
    ['code-watch', '#FFFFFF', '#1c2750'], ['private-auto', '#1c2750', '#FFFFFF']
  ]) {
    f.change(id);
    assert.equal(f.images().length, 2);
    assert.ok(f.images().every(image => !image.syncLoad[0] && image.scale[0].x === 1));
    assert.equal(f.ink(), before);
    const loaded = f.images()[1].onComplete[0];
    loaded({ loadingStatus: 0 });
    assert.equal(f.ink(), before);
    loaded(decode);
    assert.equal(f.ink(), after);
    assert.equal(f.images().length, 1);
  }
  assert.equal(f.animations.length, 0);
});

test('only the requested decode and its fade can advance the illustration or caption', () => {
  const f = shareTransition();
  const decode = { loadingStatus: 1 };
  f.images()[0].onComplete[0](decode);
  const picture = mountedComponent(f.view, parts.SharePicture);
  const original = picture.layers[0].id;
  f.change('code-watch');
  const late = f.images()[1].onComplete[0];
  f.change('private-auto');
  assert.equal(f.images().length, 1);
  f.change('code-watch');
  late(decode);
  assert.equal(picture.layers[0].id, original);
  assert.equal(f.animations.some(a => a.duration === 450), false);
  const loaded = f.images()[1].onComplete[0];
  loaded(decode);
  loaded(decode);
  const fades = f.animations.filter(a => a.duration === 450);
  assert.equal(fades.length, 1);
  assert.equal(f.images()[1].scale[0].x, 1.03);
  fades[0].onFrame(0.3);
  assert.equal(f.ink(), '#FFFFFF');
  fades[0].onFrame(0.7);
  assert.equal(f.ink(), '#1c2750');
  const code = picture.layers[1].id;
  f.change('public');
  assert.equal(f.images().length, 2);
  assert.equal(picture.layers[0].id, code);
  f.images()[1].onComplete[0](decode);
  fades[0].onFrame(0.1);
  fades[0].onFinish();
  assert.equal(f.images().length, 2);
  assert.equal(f.ink(), '#1c2750');
  f.animations.at(-1).onFinish();
  assert.equal(f.images().length, 1);
  assert.equal(f.ink(), '#FFFFFF');
});

test('a dark return keeps the decoded base, reverses in place and ignores callbacks after dismissal', () => {
  const f = shareTransition(false, 2, true);
  const decode = { loadingStatus: 1 };
  f.images()[0].onComplete[0](decode);
  const picture = mountedComponent(f.view, parts.SharePicture);
  const opacity = () => all(picture, 'Stack').filter(s => s.opacity).map(s => s.opacity[0]);
  f.change('code-watch');
  f.images()[1].onComplete[0](decode);
  f.animations.at(-1).onFinish();
  const code = picture.layers[0];
  assert.equal(code.image, 'app.media.share_code_dark');
  f.change('private-auto');
  assert.equal(picture.layers[0].id, code.id);
  assert.deepEqual(opacity(), [1, 0]);
  f.images()[1].onComplete[0](decode);
  const returning = f.animations.at(-1);
  returning.onFrame(0.75);
  assert.deepEqual(opacity(), [1, 0.75]);
  f.change('code-watch');
  returning.onFinish();
  assert.deepEqual(opacity(), [1, 0.75]);
  f.animations.at(-1).onFinish();
  assert.deepEqual(opacity(), [1]);
  assert.equal(picture.layers[0].id, code.id);
  assert.equal(f.ink(), '#FFFFFF');
  f.view.dark = false;
  const late = f.images()[1].onComplete[0];
  const count = f.animations.length;
  f.view.step = 6;
  assert.equal(f.images().length, 0);
  late(decode);
  assert.equal(f.animations.length, count);
  f.view.step = 2;
  assert.equal(f.ink(), 'plain');
});

test('the phone sheet keeps one bottom edge as its scroll content expands and contracts', () => {
  for (const step of [2, 6]) {
    for (const still of [false, true]) {
      const f = shareTransition(still, step);
      const check = () => {
        const panel = all(f.view, 'Column')[0];
        assert.equal(panel.height?.[0], 730);
        assert.equal(panel.justifyContent[0], 'FlexAlign.End');
        const scroll = all(f.view, 'Scroll')[0];
        assert.equal(scroll.constraintSize[0].maxHeight, 730);
        assert.equal(scroll.align[0], 'Alignment.Top');
        const password = all(f.view, 'Column').find(c => c.clip && c.justifyContent?.[0] === 'FlexAlign.Center');
        assert.equal(password.height[0], f.view.passwordHeight);
        assert.equal(password.animation, undefined);
        assert.ok(textOn(f.view).includes('取消发布'));
      };
      check();
      f.change('code-watch');
      assert.ok(textOn(f.view).includes('发给别人'));
      check();
      if (!still) {
        const opening = f.animations[0];
        assert.equal(opening.duration, 350);
        opening.onFrame(0.5);
        check();
        const halfway = f.view.passwordHeight;
        assert.ok(halfway > 0 && halfway < f.view.codeHeight());
        f.change('private-auto');
        opening.onFinish();
        assert.equal(f.view.passwordHeight, halfway);
        f.animations.at(-1).onFinish();
      } else {
        assert.equal(f.view.passwordHeight, f.view.codeHeight());
        f.change('private-auto');
        assert.equal(f.animations.length, 0);
      }
      check();
      assert.equal(f.view.passwordHeight, 0);
      f.view.zh = false;
      f.view.room = 630;
      f.change('code-watch');
      assert.equal(all(f.view, 'Scroll')[0].constraintSize[0].maxHeight, 550);
      assert.ok(textOn(f.view).includes('Unpublish'));
      f.view.screen = 900;
      assert.equal(all(f.view, 'Column')[0].height[0], undefined);
    }
  }
});

import { stripTypeScriptTypes } from 'node:module';
import { setImmediate as settle, setTimeout as delay } from 'node:timers/promises';

// Run the sheet, store calls and wire decoder together. Only the transport and platform APIs are fake.
const appStore = readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8');
const sharingCalls = appStore.slice(appStore.indexOf('  async hostPublishes('), appStore.indexOf('  async loadHostSharingStatus('));
const SharingStore = new Function(stripTypeScriptTypes('class Store {\n' + sharingCalls + '\n}') + '\nreturn Store;')();
const rawStatus = (published = [], changes = {}) => ({
  kettu: { account: { email: 'a@example.com' }, offered: true },
  cloudflare: { accountId: 'cf' }, published, ...changes
});

function sharingComputer() {
  const writes = [];
  const reads = [];
  const copied = [];
  const sent = [];
  const events = new Set();
  const connections = new Set();
  const clients = new Map();
  const store = Object.assign(new SharingStore(), {
    inForeground: true, generation: 1, hostSharingByHost: {}, hostClockNow: () => 1,
    hostOnline: () => store.generation >= 0, hostConnectionGeneration: () => store.generation,
    hostWriteGuard: () => () => true, isHostCloudEnabled: () => true,
    hostPairingKey: id => id,
    requireHostClient: id => client(id),
    onHostEvent(fn) { events.add(fn); return () => events.delete(fn); },
    onHostConnectionChange(fn) { connections.add(fn); return () => connections.delete(fn); }
  });
  const host = {
    status: rawStatus(), writes, reads, copied, sent, info: () => ({ sharing: true }), refresh: () => host.status,
    push(status, id = 'h') {
      client(id).receive({ type: 'event', event: { type: 'sharing.changed', status } });
    },
    async disconnect() {
      client('h').close();
      await host.connect(-1);
    },
    async connect(generation) {
      store.generation = generation;
      connections.forEach(fn => fn('h'));
      await settle();
    },
    async open(version = 11, id = 'a', hostId = 'h') {
      const sheet = open(ArtifactShareSheet, { store, art: { id, hostId }, headVersion: version, shownVersion: version });
      sheet.getUIContext = () => ({ getHostContext: () => ({}) });
      for (let n = 0; n < 1000 && sheet.snapshot.availability === 'loading'; n++) await delay(1);
      assert.notEqual(sheet.snapshot.availability, 'loading');
      return {
        view: () => sheet.snapshot,
        choose: value => sheet.session.select(sheet.snapshot.serial, value),
        act: (what = 'publish', confirmed = false, serial = sheet.snapshot.serial) =>
          sheet.session.perform(serial, what, confirmed),
        item: (kind, serial = sheet.snapshot.serial) => sheet.session.item(serial, kind, 'Access code'),
        transfer: (kind, serial = sheet.snapshot.serial) => sheet.transfer(serial, kind),
        refresh: () => sheet.session.open(),
        close: () => sheet.aboutToDisappear()
      };
    }
  };
  const { ArtifactShareSheet } = load('yuyu/share/ShareSheet.ets', {
    ...parts, setTimeout: () => 0, clearTimeout() {}, canIUse: () => true,
    pasteboard: {
      getSystemPasteboard: () => ({ setDataSync: data => copied.push(data.text), getChangeCount: () => copied.length }),
      ShareOption: { LOCALDEVICE: 'local' },
      createData: (_, text) => ({ text, getProperty: () => ({}), setProperty() {} })
    },
    systemShare: {
      SharedData: class { constructor(record) { this.text = record.content; } },
      ShareController: class {
        constructor(data) { this.data = data; }
        async show() { sent.push(this.data.text); }
      },
      SharePreviewMode: {}, SelectionMode: {}
    }
  });
  function client(id) {
    if (clients.has(id)) return clients.get(id);
    const connection = new HostSessions(id, 'Computer', async (raw, upload, onResponse, current, mode) => {
      const { id: request, method, params } = JSON.parse(raw);
      const reply = result => connection.receive({ type: 'response', id: request, result });
      const fail = code => connection.receive({ type: 'error', id: request, error: { code } });
      if (method === 'sharing.visitors') return reply(1);
      if (method === 'host.info' || method === 'sharing.refresh') {
        reads.push(method);
        const result = method === 'host.info' ? host.info() : host.refresh();
        if (result === undefined) fail('unavailable');
        else reply(result);
        return;
      }
      if (!current(false, true)) throw new Error('cancelled');
      writes.push({ host: id, method, params, mode, reply, fail });
    }, update => {
      if (update.sharingStatus) store.hostSharingByHost[id] = update.sharingStatus;
      if (update.hostEvent) events.forEach(fn => fn(id, update.hostEvent));
    });
    clients.set(id, connection);
    return connection;
  }
  return host;
}

for (const [target, access, version, next] of [
  ['cloudflare', 'public', 12, 'private'], ['kettu', 'private', 11, 'public'], ['kettu', 'code', 12, 'cloudflare']
]) {
  test('a pending ' + access + ' publish survives dismissal, a new viewer and reconnect before ' + next, async () => {
    const host = sharingComputer();
    const first = await host.open();
    first.choose(target);
    first.choose(access);
    const result = first.act();
    await settle();
    first.close();
    const second = await host.open(version);
    second.choose(next);
    void second.act();
    await host.connect(-1);
    await host.connect(2);
    second.choose(next);
    void second.act();
    second.close();
    const list = await host.open(version);
    const held = list.view().serial;
    list.choose(next);
    void list.act();
    await settle();
    // The host serializes by artifact. Later publishes update the existing target.
    let saved;
    for (const { params: p } of host.writes) {
      if (!saved) saved = { target: p.target, access: p.access };
      saved.version = p.version;
      if (p.target === 'kettu' && saved.target === 'kettu') saved.access = p.access;
    }
    assert.deepEqual({ count: host.writes.length, saved }, { count: 1, saved: { version: 11, target, access } });
    assert.equal(host.writes[0].mode, 'noReplay');
    assert.equal(list.view().availability, 'pending');
    host.status = rawStatus([page(access, { target })]);
    host.push(host.status);
    assert.equal(list.view().plan.selected, target === 'kettu' ? access : undefined);
    assert.equal(list.view().plan.link, true);
    host.writes[0].reply({ status: rawStatus() });
    await result;
    await list.act('publish', false, held);
    await list.act('access:public');
    assert.equal(host.writes.length, 1);
    assert.equal(list.view().plan.link, true);
    list.close();
  });
}

test('a detached refusal releases only its own publish and invalidates presses held while checking', async () => {
  const host = sharingComputer();
  const first = await host.open();
  const result = first.act();
  await settle();
  first.close();
  const next = await host.open();
  const held = next.view().serial;
  const other = await host.open(11, 'b');
  const remote = await host.open(11, 'a', 'j');
  const unrelated = [other.act(), remote.act()];
  await settle();
  assert.deepEqual(host.writes.map(w => [w.host, w.params.id]), [['h', 'a'], ['h', 'b'], ['j', 'a']]);
  host.writes[0].reply({ failed: 'storage_full' });
  await result;
  await settle();
  void next.act('publish', false, held);
  await settle();
  assert.equal(host.writes.length, 3);
  assert.deepEqual(next.view().plan.buttons, ['publish']);
  const fresh = next.act();
  await settle();
  assert.equal(host.writes.length, 4);
  for (const w of host.writes.slice(1)) w.reply({ failed: 'storage_full' });
  await Promise.all([...unrelated, fresh]);
  for (const sheet of [next, other, remote]) sheet.close();
});

test('an unanswered publish stays read-only across account changes until an explicit unmatched result', async () => {
  const host = sharingComputer();
  const first = await host.open();
  const result = first.act();
  await settle();
  first.close();
  host.status = rawStatus([], { kettu: { account: { email: 'b@example.com' }, offered: true } });
  const other = await host.open(12);
  void other.act();
  await settle();
  assert.equal(host.writes.length, 1);
  host.writes[0].fail('unavailable');
  await result;
  other.close();
  host.status = rawStatus([], { unanswered: [{ id: 'a' }] });
  const next = await host.open();
  assert.equal(next.view().availability, 'pending');
  const held = next.view().serial;
  host.status = rawStatus([], { unanswered: [{ id: 'a', unmatched: true }] });
  await next.refresh();
  assert.equal(next.view().plan.notice, 'unmatched');
  await next.act('publish', false, held);
  assert.equal(host.writes.length, 1);
  const fresh = next.act();
  await settle();
  assert.equal(host.writes.length, 2);
  host.writes[1].reply({ status: rawStatus([page('private')]) });
  await fresh;
  assert.equal(next.view().plan.selected, 'private');
  next.close();
});

function linkOnly(sheet) {
  assert.equal(sheet.item('link')?.text, url);
  assert.deepEqual(sheet.item('copy'), { text: url, sensitive: false });
  assert.equal(sheet.item('code'), undefined);
  assert.equal(sheet.item('send'), undefined);
}

for (const action of ['newCode', 'access:public', 'access:private', 'unpublish']) {
  test(action + ' cannot expose a cached code after lost confirmation, refresh, push or reopen', async () => {
    const host = sharingComputer();
    host.status = rawStatus([page()]);
    const sheet = await host.open();
    const held = sheet.view().serial;
    const result = sheet.act(action, true);
    await settle();
    assert.equal(host.writes.length, 1);
    host.writes[0].reply({ failed: 'network' });
    await result;
    linkOnly(sheet);
    host.status = rawStatus([page()], { kettu: { ...host.status.kettu, unreached: true } });
    await sheet.refresh();
    linkOnly(sheet);
    assert.equal(sheet.item('send', held), undefined);
    sheet.close();
    const list = await host.open();
    linkOnly(list);
    host.push(host.status);
    linkOnly(list);
    assert.equal(await list.transfer('copy'), true);
    assert.equal(await list.transfer('code'), false);
    assert.equal(await list.transfer('send'), false);
    assert.deepEqual(host.copied, [url]);
    assert.deepEqual(host.sent, []);
    host.push(rawStatus([page('code', { unconfirmed: 'public' })]));
    host.push(host.status);
    linkOnly(list);
    const old = list.view().serial;
    const access = action === 'newCode' ? 'code' : action.slice(7);
    host.status = rawStatus(action === 'unpublish' ? [] : [page(access, { code: access === 'code' ? 'next' : null })]);
    await list.refresh();
    assert.equal(list.item('copy', old), undefined);
    assert.equal(list.item('code')?.text, access === 'code' ? 'NEXT' : undefined);
    assert.equal(list.item('send')?.text, access === 'code' ? url + '\nAccess code: next' : access === 'public' ? url : undefined);
    await list.transfer('send');
    assert.deepEqual(host.sent, access === 'code' ? [url + '\nAccess code: next'] : access === 'public' ? [url] : []);
    assert.equal(list.view().plan.link, action !== 'unpublish');
    assert.equal(host.writes.length, 1);
    list.close();
  });
}

test('a change awaiting a reply survives reopen, then an explicit unchanged reply restores the code', async () => {
  const host = sharingComputer();
  host.status = rawStatus([page()]);
  const first = await host.open();
  const result = first.act('newCode');
  await settle();
  first.close();
  const next = await host.open();
  linkOnly(next);
  const held = next.view().serial;
  host.writes[0].reply({ failed: 'network', unchanged: true });
  await result;
  await settle();
  assert.equal(next.item('send', held), undefined);
  assert.equal(next.item('send').text, url + '\nAccess code: test');
  assert.equal(host.writes.length, 1);
  next.close();
});

test('a status event cannot grant sharing access before the capability check succeeds', async () => {
  const host = sharingComputer();
  host.info = () => { host.push(rawStatus([page()])); return undefined; };
  const sheet = await host.open();
  assert.equal(sheet.view().availability, 'failed');
  assert.equal(sheet.item('copy'), undefined);
  assert.equal(sheet.item('send'), undefined);
  assert.deepEqual(host.reads, ['host.info']);
  host.info = () => ({ sharing: true });
  host.status = rawStatus([page()]);
  await sheet.refresh();
  assert.equal(sheet.item('code').text, 'TEST');
  sheet.close();
});

async function refusedPublish(host) {
  const sheet = await host.open();
  const result = sheet.act();
  await settle();
  host.writes[0].reply({ failed: 'storage_full' });
  await result;
  host.refresh = () => undefined;
  await sheet.act();
  assert.deepEqual(sheet.view().plan.buttons, ['refresh']);
  return sheet;
}

test('a successful refresh matching the preceding event clears a failed retry check once', async () => {
  const host = sharingComputer();
  const sheet = await refusedPublish(host);
  host.refresh = () => { host.push(host.status); return host.status; };
  await sheet.refresh();
  assert.equal(sheet.view().data.failed, undefined);
  assert.deepEqual(sheet.view().plan.buttons, ['publish']);
  assert.equal(host.writes.length, 1);
  assert.equal(host.reads.filter(m => m === 'sharing.refresh').length, 3);
  sheet.close();
});

test('partial sharing statuses keep the original refusal and allow only another read', async () => {
  const host = sharingComputer();
  const sheet = await refusedPublish(host);
  for (const partial of [{ published: [] }, { published: [], kettu: null }, { published: [], kettu: [] }, { kettu: {} }]) {
    host.push(partial);
    host.refresh = () => partial;
    await sheet.refresh();
    assert.equal(sheet.view().data.failed?.reason, 'storage_full');
    assert.deepEqual(sheet.view().plan.buttons, ['refresh']);
    await sheet.act();
  }
  host.refresh = () => ({ kettu: {}, published: [page()] });
  await sheet.refresh();
  assert.equal(sheet.item('code')?.text, 'TEST');
  assert.equal(host.writes.length, 1);
  sheet.close();
});

test('a detached publish success is reconciled even if its reply follows a newer empty refresh', async () => {
  const host = sharingComputer();
  const first = await host.open();
  const result = first.act();
  await settle();
  first.close();
  const next = await host.open(12);
  host.status = rawStatus([page('private')]);
  host.writes[0].reply({ status: host.status });
  await result;
  await settle();
  assert.equal(next.view().plan.selected, 'private');
  assert.equal(next.view().plan.notice, 'newer');
  await next.act('access:public');
  assert.equal(host.writes.length, 1);
  next.close();
});

async function lostPublish(access) {
  const host = sharingComputer();
  const first = await host.open(11);
  first.choose(access);
  const result = first.act();
  await settle();
  assert.deepEqual(host.writes.map(w => [w.method, w.mode, w.params]), [
    ['sharing.publish', 'noReplay', { id: 'a', version: 11, target: 'kettu', access }]
  ]);
  await host.disconnect();
  await result;
  first.close();
  await host.connect(2);
  return host;
}

for (const [update, access] of [['automatic', 'private'], ['manual', 'code']]) {
  test('a refresh after a lost publish finds only the ' + update + ' update to version 12', async () => {
    const host = await lostPublish(access);
    const latest = page(access, { version: 12, url: url + 'latest' });
    host.status = rawStatus([latest], { auto: { enabled: update === 'automatic' } });
    const next = await host.open(12);
    const reopened = next.view();
    next.close();
    const sheet = await host.open(12);
    assert.equal(host.reads.filter(m => m === 'sharing.refresh').length, 3);
    assert.deepEqual([reopened, sheet.view()].map(s => [s.data.page?.version, s.availability]),
      [[12, 'ready'], [12, 'ready']]);
    assert.equal(sheet.item('link')?.text, latest.url);
    assert.equal(sheet.item('code')?.text, latest.code?.toUpperCase());
    assert.equal(sheet.view().plan.selected, access);
    assert.equal(sheet.view().plan.levels, 'on');
    assert.equal(sheet.view().plan.notice, undefined);
    void sheet.act('publish');
    void sheet.act('update');
    void sheet.act('access:public');
    await settle();
    assert.equal(host.writes.length, 1);
    const confirmed = sheet.act('access:public', true);
    await settle();
    assert.deepEqual(host.writes.slice(1).map(w => [w.method, w.params]),
      [['sharing.setAccess', { id: 'a', access: 'public' }]]);
    host.writes[1].reply({ status: rawStatus([page('public', { version: 12, url: latest.url })]) });
    await confirmed;
    assert.equal(sheet.view().plan.selected, 'public');
    sheet.close();
  });
}

test('a later version cannot settle a publish while its request is still in flight', async () => {
  const host = sharingComputer();
  const first = await host.open(11);
  const result = first.act();
  await settle();
  first.close();
  host.status = rawStatus([page('private', { version: 12 })]);
  const next = await host.open(12);
  assert.equal(next.view().availability, 'pending');
  host.writes[0].fail('unavailable');
  await result;
  await next.refresh();
  assert.equal(next.view().plan.selected, 'private');
  assert.equal(host.writes.length, 1);
  next.close();
});

test('only a confirmed refresh for the same page can settle a lost publish with a later version', async () => {
  const host = await lostPublish('public');
  const latest = page('public', { version: 12 });
  const sheet = await host.open(12);
  assert.equal(sheet.view().availability, 'pending');
  host.push(rawStatus([latest]));
  assert.equal(sheet.view().availability, 'pending');
  for (host.status of [
    rawStatus([page('public', { version: 10 })]),
    rawStatus([{ ...latest, id: 'b' }]),
    rawStatus([{ ...latest, target: 'cloudflare' }]),
    rawStatus([latest], { kettu: { account: { email: 'b@example.com' }, offered: true } }),
    rawStatus([{ ...latest, otherAccount: true }]),
    rawStatus([latest], { kettu: { ...host.status.kettu, unreached: true } }),
    rawStatus([], { unanswered: [{ id: 'a', access: 'public', unmatched: true }] }),
    rawStatus(),
    rawStatus([{ ...latest, unconfirmed: 'public' }])
  ]) {
    await sheet.refresh();
    assert.equal(sheet.view().availability, 'pending');
    assert.equal(sheet.item('link'), undefined);
  }
  host.status = rawStatus([latest]);
  await sheet.refresh();
  assert.equal(sheet.view().plan.selected, 'public');
  assert.equal(host.writes.length, 1);
  sheet.close();
});

test('pending changes protect their own page across sign-out without mutating another account or artifact', async () => {
  const host = sharingComputer();
  host.status = rawStatus([page()]);
  const first = await host.open();
  const result = first.act('newCode');
  await settle();
  first.close();
  host.writes[0].reply({ failed: 'network' });
  await result;
  host.status = rawStatus([page('code', { otherAccount: true, accountEmail: 'a@example.com' })], { kettu: { account: null } });
  const next = await host.open();
  linkOnly(next);
  const other = page('code', { id: 'b', code: 'safe' });
  host.status = rawStatus([page('code', { url: url + 'b', code: 'second' }), other],
    { kettu: { account: { email: 'b@example.com' }, offered: true } });
  host.push(host.status);
  assert.equal(next.item('code').text, 'SECOND');
  const adjacent = await host.open(11, 'b');
  assert.equal(adjacent.item('code').text, 'SAFE');
  const cached = rawStatus([page(), other]);
  cached.kettu.unreached = true;
  host.push(cached);
  linkOnly(next);
  assert.equal(adjacent.item('code').text, 'SAFE');
  host.status = rawStatus([page(), other]);
  await next.refresh();
  assert.equal(next.item('code').text, 'TEST');
  assert.equal(host.writes.length, 1);
  adjacent.close();
  next.close();
});

test('an unrelated event cannot clear a lost change, but a later confirmed event can', async () => {
  const host = sharingComputer();
  host.status = rawStatus([page()]);
  const sheet = await host.open();
  const result = sheet.act('newCode');
  await settle();
  host.writes[0].reply({ failed: 'network' });
  await result;
  host.push(rawStatus([page(), page('private', { id: 'other' })]));
  linkOnly(sheet);
  host.push(rawStatus([page('code', { code: 'new' })]));
  assert.equal(sheet.item('code').text, 'NEW');
  assert.equal(host.writes.length, 1);
  sheet.close();
});

test('the same unmatched receipt cannot settle a republish that is still in flight', async () => {
  const host = sharingComputer();
  host.status = rawStatus([], { unanswered: [{ id: 'a', unmatched: true }] });
  const first = await host.open();
  const result = first.act();
  await settle();
  first.close();
  const next = await host.open();
  host.push(host.status);
  void next.act();
  await settle();
  assert.equal(host.writes.length, 1);
  assert.equal(next.view().availability, 'pending');
  host.writes[0].reply({ failed: 'network' });
  await result;
  await next.refresh();
  assert.equal(next.view().plan.notice, 'unmatched');
  next.close();
});

test('a second change stays protected when a previous reply finally arrives', async () => {
  const host = sharingComputer();
  host.status = rawStatus([page()]);
  const first = await host.open();
  const late = first.act('newCode');
  await settle();
  first.close();
  const next = await host.open();
  host.status = rawStatus([page('code', { code: 'next' })]);
  host.push(host.status);
  assert.equal(next.item('code').text, 'NEXT');
  const second = next.act('newCode');
  await settle();
  host.writes[0].reply({ failed: 'network', unchanged: true });
  await late;
  linkOnly(next);
  host.writes[1].reply({ failed: 'network' });
  await second;
  host.status.kettu.unreached = true;
  await next.refresh();
  linkOnly(next);
  assert.equal(host.writes.length, 2);
  next.close();
});

test('after a lost change, a different account cannot establish whether the old code changed', async () => {
  const host = sharingComputer();
  host.status = rawStatus([page()]);
  const sheet = await host.open();
  const result = sheet.act('newCode');
  await settle();
  host.writes[0].reply({ failed: 'network' });
  await result;
  host.push(rawStatus([page('code', { url: url + 'other', code: 'second' })],
    { kettu: { account: { email: 'b@example.com' }, offered: true } }));
  host.push(host.status);
  linkOnly(sheet);
  await sheet.refresh();
  assert.equal(sheet.item('code').text, 'TEST');
  sheet.close();
});

test('a partial reply in the retry itself does not drop the storage error or retry the write', async () => {
  const host = sharingComputer();
  const sheet = await host.open();
  const result = sheet.act();
  await settle();
  host.writes[0].reply({ failed: 'storage_full' });
  await result;
  host.refresh = () => ({ published: [] });
  await sheet.act();
  assert.equal(sheet.view().data.failed?.reason, 'storage_full');
  assert.deepEqual(sheet.view().plan.buttons, ['refresh']);
  assert.equal(host.writes.length, 1);
  sheet.close();
});

for (const [field, broken] of [
  ['missing receipt id', { unanswered: [{ unmatched: true }] }],
  ['blank receipt id', { unanswered: [{ id: ' ' }] }],
  ['invalid receipt list', { unanswered: {} }],
  ['missing access', { published: [page('code', { access: undefined })] }],
  ['invalid access', { published: [page('unknown')] }]
]) {
  test('a sharing query with ' + field + ' preserves the refusal and never retries a write', async () => {
    const host = sharingComputer();
    const sheet = await host.open();
    const publish = sheet.act();
    await settle();
    host.writes[0].reply({ failed: 'storage_full' });
    await publish;
    const partial = { ...rawStatus(), ...broken };
    host.refresh = () => partial;
    const retry = sheet.act();
    await settle();
    assert.equal(host.writes.length, 1);
    await retry;
    host.push(partial);
    await sheet.refresh();
    assert.equal(sheet.view().data.failed?.reason, 'storage_full');
    assert.deepEqual(sheet.view().plan.buttons, ['refresh']);
    assert.throws(() => parseSharingStatus(partial));
    host.refresh = () => ({ kettu: { account: { email: 'a@example.com' }, offered: true }, published: [] });
    await sheet.refresh();
    assert.deepEqual(sheet.view().plan.buttons, ['publish']);
    assert.equal(host.writes.length, 1);
    sheet.close();
  });
}

test('a lost republish needs an ordered receipt from the original account and access level', async () => {
  const host = sharingComputer();
  const receipt = (unmatched, changes = {}) => rawStatus([], {
    unanswered: [{ id: 'a', access: 'private', otherAccount: false, unmatched, ...changes }]
  });
  host.status = receipt(true);
  const sheet = await host.open();
  const write = sheet.act();
  await settle();
  host.writes[0].fail('unavailable');
  await write;
  sheet.close();
  const next = await host.open();
  for (host.status of [receipt(false, { otherAccount: true }), receipt(true), receipt(false, { access: 'public' }),
    receipt(true), rawStatus(), receipt(false), receipt(true, { otherAccount: true }), receipt(true, { access: 'code' })]) {
    await next.refresh();
    assert.equal(next.view().availability, 'pending');
    await next.act();
  }
  host.status = receipt(true);
  await next.refresh();
  assert.equal(next.view().plan.notice, 'unmatched');
  assert.equal(host.writes.length, 1);
  const retry = next.act();
  await settle();
  assert.equal(host.writes.length, 2);
  host.writes[1].reply({ status: rawStatus([page('private')]) });
  await retry;
  assert.equal(next.view().plan.selected, 'private');
  next.close();
});

for (const action of ['newCode', 'access:public', 'access:private', 'unpublish']) {
  test(action + ' cannot be settled by an unchanged list while the host may still be queued', async () => {
    const host = sharingComputer();
    host.status = rawStatus([page()]);
    const sheet = await host.open();
    const write = sheet.act(action, true);
    await settle();
    host.writes[0].fail('internal');
    await write;
    await sheet.refresh();
    linkOnly(sheet);
    sheet.close();
    const next = await host.open();
    linkOnly(next);
    host.push(rawStatus([page('code', { code: 'second' })], {
      kettu: { account: { email: 'other@example.com' }, offered: true }
    }));
    host.push(host.status);
    await next.refresh();
    linkOnly(next);
    await next.transfer('copy');
    await next.transfer('code');
    await next.transfer('send');
    assert.deepEqual([host.copied, host.sent], [[url], []]);
    assert.equal(host.writes.length, 1);
    const access = action === 'newCode' ? 'code' : action.slice(7);
    host.status = rawStatus(action === 'unpublish' ? [] : [page(access, { code: access === 'code' ? 'next' : null })]);
    await next.refresh();
    assert.equal(next.view().plan.selected, action === 'unpublish' ? 'private' : access);
    assert.equal(next.item('code')?.text, action === 'newCode' ? 'NEXT' : undefined);
    assert.equal(next.view().plan.link, action !== 'unpublish');
    next.close();
  });
}

test('a delayed offline event cannot roll a confirmed code back', async () => {
  const host = sharingComputer();
  host.status = rawStatus([page()]);
  const offline = rawStatus([page()], { kettu: { ...host.status.kettu, unreached: true } });
  const sheet = await host.open();
  host.push(offline);
  assert.equal(sheet.item('code').text, 'TEST');
  host.push(host.status);
  const write = sheet.act('newCode');
  await settle();
  host.status = rawStatus([page('code', { code: 'next' })]);
  host.writes[0].reply({ status: host.status });
  await write;
  assert.equal(sheet.item('code').text, 'NEXT');
  host.push(offline);
  await sheet.transfer('copy');
  await sheet.transfer('code');
  await sheet.transfer('send');
  assert.equal(sheet.item('code')?.text, 'NEXT');
  assert.deepEqual(host.copied, [url + '\nAccess code: next', 'NEXT']);
  assert.deepEqual(host.sent, [url + '\nAccess code: next']);
  sheet.close();
});

test('switching accounts and reopening cannot revive a superseded offline code', async () => {
  const host = sharingComputer();
  host.status = rawStatus([page()]);
  const sheet = await host.open();
  const write = sheet.act('newCode');
  await settle();
  const latest = page('code', { code: 'next' });
  host.writes[0].reply({ status: rawStatus([latest]) });
  await write;
  assert.equal(sheet.item('code').text, 'NEXT');
  host.push(rawStatus([page('code', { code: 'second' })], {
    kettu: { account: { email: 'b@example.com' }, offered: true, unreached: true }
  }));
  assert.equal(sheet.item('code').text, 'SECOND');
  host.status.kettu.unreached = true;
  host.push(host.status);
  linkOnly(sheet);
  sheet.close();
  const next = await host.open();
  linkOnly(next);
  await next.transfer('code');
  await next.transfer('send');
  assert.deepEqual([host.copied, host.sent], [[], []]);
  host.status.published = [latest];
  await next.refresh();
  assert.equal(next.item('code').text, 'NEXT');
  next.close();
});

test('an unreachable empty cache cannot turn an uncertain unpublish into a fresh publish', async () => {
  const host = sharingComputer();
  host.status = rawStatus([page()]);
  const sheet = await host.open();
  const result = sheet.act('unpublish', true);
  await settle();
  host.writes[0].reply({ failed: 'network' });
  await result;
  sheet.close();
  host.status = rawStatus();
  host.status.kettu.unreached = true;
  const next = await host.open();
  next.choose('cloudflare');
  void next.act();
  await settle();
  assert.equal(host.writes.length, 1);
  host.status = rawStatus();
  await next.refresh();
  assert.deepEqual(next.view().plan.buttons, ['publish']);
  next.close();
});
