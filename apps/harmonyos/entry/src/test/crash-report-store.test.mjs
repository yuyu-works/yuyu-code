import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { launch as launchApp } from './external-arrival.mjs';
import * as words from '../main/ets/yuyu/YuyuReportText.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { recordReportRetries } from './report-retry.mjs';

const reasons = {
  UNKNOWN: 0, ABILITY_NOT_RESPONDING: 1, NORMAL: 2, CPP_CRASH: 3, JS_ERROR: 4, APP_FREEZE: 5,
  PERFORMANCE_CONTROL: 6, RESOURCE_CONTROL: 7, UPGRADE: 8, USER_REQUEST: 9, SIGNAL: 10,
};
const day = 86400000;

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'exit-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    now: Date.UTC(2026, 9, 18), scope: 'official', version: '1.2.3', sdkApiVersion: 23,
    accountSession: {
      state: { status: 'signedIn', reading: { account: { id: 'private-id', name: 'Private Name' } } },
      sessionGeneration: 1,
    },
    securityLock: { isLocked: false, lockCount: 0 },
  };
  const fileIo = {
    ...fs, OpenMode: { CREATE: 64, TRUNC: 512, READ_WRITE: 2 },
    accessSync: fs.existsSync, listFileSync: fs.readdirSync,
    readTextSync: path => fs.readFileSync(path, 'utf8'),
    openSync: path => ({ fd: fs.openSync(path, 'w') }),
    closeSync: file => fs.closeSync(file.fd),
    writeSync: (fd, data) => env.shortWrite ? 0 : fs.writeSync(fd, data),
  };
  const parts = {
    ...kit, util: { generateRandomUUID: randomUUID }, fileIo, accountScopeKey: () => env.scope, accountSession: env.accountSession,
    securityLock: env.securityLock, getAppVersionName: () => env.version, deviceInfo: env,
    AbilityConstant: { LastExitReason: reasons },
    cryptoFramework: {
      createMd(name) {
        const hash = createHash(name);
        return { updateSync: blob => hash.update(blob.data), digestSync: () => ({ data: hash.digest() }) };
      },
    },
  };
  const { CrashReportStore, EXIT_KEEP_MS } = load('state/CrashReportStore.ets', parts);
  const launch = (reason, at = env.now, message = '') => ({
    lastExitReason: reasons[reason] ?? reason, lastExitMessage: message,
    lastExitDetailInfo: { timestamp: at, exitMsg: 'private diagnostic', processName: 'private process' },
  });
  const create = () => new CrashReportStore(() => env.now);
  const start = (reason = 'NORMAL', at, message) => {
    const store = create();
    store.start(root, launch(reason, at, message));
    return store;
  };
  const files = () => fs.readdirSync(root, { recursive: true }).filter(p => p.endsWith('.json')).map(p => join(root, p));
  return { root, env, launch, create, start, files, parts: { ...parts, EXIT_KEEP_MS } };
}

test('submission number follows the crash description across restarts without storing it', t => {
  const { start, files } = fixture(t);
  const store = start('CPP_CRASH');
  const [draft] = store.list();
  assert.match(draft.submissionId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  assert.equal(store.submissionId(draft.id, 'first description'), draft.submissionId);
  assert.equal(start().submissionId(draft.id, 'first description'), draft.submissionId);
  const changed = start().submissionId(draft.id, 'changed description');
  assert.notEqual(changed, draft.submissionId);
  assert.equal(start().submissionId(draft.id, 'changed description'), changed);
  assert.doesNotMatch(fs.readFileSync(files()[0], 'utf8'), /description|assistantConsent/);
});

test('only process crashes, freezes and script errors produce reports, never a message alone', t => {
  const { start, env, files } = fixture(t);
  for (const reason of ['NORMAL', 'USER_REQUEST', 'SIGNAL', 'UNKNOWN', 'PERFORMANCE_CONTROL',
    'RESOURCE_CONTROL', 'UPGRADE', 99]) {
    assert.deepEqual(start(reason, ++env.now, 'JS_ERROR').list(), []);
  }
  assert.equal(files().length, 0);
  for (const [reason, kind] of [['CPP_CRASH', 'crash'], ['APP_FREEZE', 'freeze'],
    ['ABILITY_NOT_RESPONDING', 'freeze'], ['JS_ERROR', 'script']]) {
    assert.equal(start(reason, ++env.now).list()[0].kind, kind);
  }
});

test('raw diagnostics, paths, account fields and arbitrary build strings never reach disk', t => {
  const { start, env, files } = fixture(t);
  const privateText = 'private thread /Users/Private/name\npairing=WXYZ-2345\nlogin=alice@example.org';
  env.version = privateText;
  const [report] = start('JS_ERROR', env.now, 'TypeError: ' + privateText).list();
  assert.equal(report.detail, 'TypeError');
  assert.equal(report.version, '');
  assert.equal(start('CPP_CRASH', ++env.now, privateText).list()[0].detail, '');
  for (const path of files()) {
    const raw = fs.readFileSync(path, 'utf8');
    assert.doesNotMatch(path + raw, /private|alice|users|WXYZ|official|login|pairing/i);
    assert.deepEqual(Object.keys(JSON.parse(raw)).sort(),
      ['api', 'at', 'checkFeedback', 'detail', 'estimated', 'kind', 'seen', 'submissionId', 'version']);
    assert.ok(Buffer.byteLength(raw) <= 512);
  }
});

test('a repeated launch cannot revive a deleted exit, and a missing time is marked as estimated', t => {
  const { start, env, root, launch } = fixture(t);
  const at = env.now - 1000;
  const first = start('CPP_CRASH', at, 'SIGSEGV');
  assert.equal(first.list()[0].detail, 'SIGSEGV');
  const store = start('CPP_CRASH', at);
  assert.equal(store.list().length, 1);
  assert.ok(store.remove(store.list()[0].id));
  assert.deepEqual(start('CPP_CRASH', at).list(), []);
  const next = start('APP_FREEZE', 0);
  env.now++;
  next.start(root, launch('APP_FREEZE', 0));
  assert.equal(next.list().length, 1);
  assert.ok(next.list()[0].estimated);
});

test('account and server boundaries survive relaunch, including signed-out and unreadable accounts', t => {
  const { start, env } = fixture(t);
  const signedIn = env.accountSession.state;
  const store = start('JS_ERROR');
  const id = store.list()[0].id;
  env.accountSession.state = { status: 'signedIn', reading: { account: { id: 'second' } } };
  assert.deepEqual(store.list(), []);
  assert.equal(store.remove(id), false);
  env.accountSession.state = signedIn;
  env.scope = 'other';
  assert.deepEqual(store.list(), []);
  env.scope = 'official';
  env.accountSession.state = { status: 'signedOut', error: 'storage' };
  assert.deepEqual(start('CPP_CRASH', ++env.now).list(), []);
  env.accountSession.state = { status: 'signedOut' };
  assert.deepEqual(store.list(), []);
  assert.equal(start('APP_FREEZE', ++env.now).list().length, 1);
  env.accountSession.state = signedIn;
  assert.deepEqual(start().list().map(d => d.id), [id]);
});

test('locked launches keep the draft private and only viewing one changes its seen flag', t => {
  const { start, env } = fixture(t);
  const id = start('JS_ERROR').list()[0].id;
  env.securityLock.isLocked = true;
  const store = start('APP_FREEZE', ++env.now);
  assert.deepEqual(store.list(), []);
  assert.equal(store.markSeen(id), false);
  assert.equal(store.remove(id), false);
  env.securityLock.isLocked = false;
  assert.deepEqual(store.list().map(d => d.seen), [false, false]);
  assert.ok(store.markSeen(id));
  assert.deepEqual(start().list().map(d => d.seen), [false, true]);
});

test('age, count and file size stay bounded even for signed-out accounts and corrupt files', t => {
  const { start, files, env } = fixture(t);
  assert.deepEqual(start('JS_ERROR', env.now - 7 * day).list(), []);
  for (let i = 0; i < 10; i++) start('APP_FREEZE', ++env.now);
  assert.equal(files().length, 8);
  assert.equal(start().list()[0].at, env.now);
  const [a, b] = files();
  fs.writeFileSync(a, 'x'.repeat(513));
  fs.writeFileSync(b, JSON.stringify({ ...JSON.parse(fs.readFileSync(b)), detail: 'private conversation' }));
  assert.equal(start().list().length, 6);
  env.accountSession.state = { status: 'signedOut' };
  env.now += 7 * day;
  start();
  assert.deepEqual(files(), []);
});

test('an interrupted update preserves the complete draft and never marks another as seen', t => {
  const { start, env } = fixture(t);
  const store = start('JS_ERROR');
  const [report] = store.list();
  env.shortWrite = true;
  assert.equal(store.markSeen(report.id), false);
  assert.deepEqual(start().list(), [report]);
});

function review(t, signedIn = true) {
  const { start, env, parts } = fixture(t);
  env.now = Date.now() - 5000;
  if (!signedIn) env.accountSession.state = { status: 'signedOut', reading: null };
  start('APP_FREEZE');
  const crashReports = start('JS_ERROR', ++env.now, 'TypeError: private conversation');
  const calls = [];
  const policy = kit.evaluateInstancePolicy(kit.createOfficialInstanceRecord(), '1.2.3', env.now, {});
  const store = { hosts: [], cloudEnabledByHost: {}, textSizeIndex: 2 };
  env.accountSession.supportsReportAssistant = async () => false;
  env.accountSession.submitReport = async (report, version, host, allowed) => {
    assert.equal(host, '');
    assert.ok(allowed());
    calls.push(report);
    return env.submit ? env.submit(allowed) : 'KR-123ABC';
  };
  const scope = {
    ...parts, ...words, crashReports, ...load('theme/HostAdminStrings.ets'),
    instanceStore: { activePolicy: () => policy, activeScopeKey: () => env.scope },
    setTimeout: () => 1, clearTimeout() {}, scaledFont: size => size, emptySecuritySnapshot: () => ({ locked: false }),
    savePhoneReport: async (_, bytes, current) => {
      if (env.save) return env.save(current);
      assert.ok(current());
      env.saved = bytes;
      return true;
    },
  };
  const { reportServiceAllowed } = load('pages/HostReportPage.ets', scope);
  const { CrashReportCard } = load('components/CrashReportCard.ets', { ...scope, reportServiceAllowed });
  const show = (language = 'en') => open(CrashReportCard, {
    language, palette: {}, store, account: env.accountSession.state,
    security: { locked: env.securityLock.isLocked },
    getUIContext: () => ({ getHostContext: () => ({}) }),
  });
  return { env, store, calls, show, policy, crashReports, CrashReportCard };
}

function tap(page, label) {
  const button = controls(page).find(c => label.test(c.label));
  assert.ok(button, 'Expected ' + label + ' in ' + textOn(page));
  button.press();
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('Help opens one full preview offline and exports exactly that description without a sign-in', async t => {
  const { show, env, crashReports, calls } = review(t, false);
  const page = show();
  assert.match(textOn(page), /Unsent reports/);
  assert.doesNotMatch(textOn(page), /TypeError/);
  tap(page, /Script error/);
  assert.deepEqual(crashReports.list().map(d => d.seen), [true, false]);
  assert.match(textOn(page), /TypeError/);
  assert.match(textOn(page), /1\.2\.3/);
  assert.match(textOn(page), /HarmonyOS API 23/);
  assert.doesNotMatch(textOn(page), /private|Send report|redacted/i);
  tap(page, /Save phone ZIP/);
  await settle();
  const zip = Buffer.from(env.saved);
  const length = zip.readUInt32LE(18);
  const description = zip.subarray(30 + zip.readUInt16LE(26)).subarray(0, length).toString();
  assert.ok(textOn(page).includes(description));
  assert.deepEqual(env.saved, kit.makePhoneReport(description, '', []).bytes);
  assert.equal(crashReports.list().length, 2);
  assert.deepEqual(calls, []);
  const zh = show('zh-CN');
  tap(zh, /卡死/);
  assert.match(textOn(zh), /保存手机压缩包/);
  assert.doesNotMatch(textOn(zh), /TypeError|发送问题报告/);
});

test('a crash preview cannot carry report assistance to another draft', async t => {
  const { show, env } = review(t);
  env.accountSession.supportsReportAssistant = async () => true;
  const page = show();
  tap(page, /Script error/);
  await settle();
  assert.ok(page.assistantAvailable);
  assert.equal(page.assistantConsent, false);
  page.assistantConsent = true;
  tap(page, /Back/);
  tap(page, /Freeze/i);
  await settle();
  assert.equal(page.assistantConsent, false);
  const choices = [];
  env.accountSession.submitReport = async (...args) => { choices.push(args[4]); return 'KR-123ABC'; };
  await page.send();
  assert.deepEqual(choices, [false]);
});

test('checking an uncertain crash report requires fresh consent on the same preview', async t => {
  const { show, env, crashReports } = review(t);
  const uploads = recordReportRetries(env.accountSession);
  const page = show();
  tap(page, /Script error/);
  await settle();
  all(page, 'Toggle')[0].onChange[0](true);
  await page.send();
  await page.send();
  tap(page, /I checked my feedback list/);
  assert.equal(uploads.length, 1);
  await page.send();
  assert.deepEqual(uploads.map(form => form.getAll('assistantConsent')), [['v1'], []]);

  all(page, 'Toggle')[0].onChange[0](true);
  await page.send();
  assert.deepEqual(uploads.map(form => form.getAll('assistantConsent')), [['v1'], [], ['v1']]);
  const ids = uploads.map(form => form.get('submissionId'));
  assert.match(ids[0], /^[a-f0-9-]{36}$/);
  assert.equal(new Set(ids).size, 1);
  assert.equal(page.receipt, 'KR-123ABC');
  assert.deepEqual(crashReports.list().map(draft => draft.kind), ['freeze']);
});

test('manual upload requires an eligible service and a valid receipt removes only the reviewed report', async t => {
  const { show, store, crashReports, calls, policy } = review(t);
  const page = show();
  tap(page, /Script error/);
  assert.equal(calls.length, 0);
  store.hosts.push({ id: 'host' });
  assert.doesNotMatch(textOn(page), /Send report/);
  store.cloudEnabledByHost.host = true;
  policy.allowCloudSync = false;
  assert.doesNotMatch(textOn(page), /Send report/);
  policy.allowCloudSync = true;
  tap(page, /Send report/);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].files.map(f => f.name), ['description.txt']);
  assert.match(calls[0].description, /TypeError/);
  assert.doesNotMatch(Buffer.from(calls[0].bytes).toString(), /private|official|pairing/i);
  await settle();
  assert.match(textOn(page), /KR-123ABC/);
  assert.deepEqual(crashReports.list().map(d => [d.kind, d.seen]), [['freeze', false]]);
});

test('refusals can be retried, but an unknown outcome survives reopening until manually checked', async t => {
  const { show, env, calls, crashReports } = review(t);
  let page = show();
  tap(page, /Script error/);
  env.submit = async () => { throw new kit.AccountError('rate_limited'); };
  tap(page, /Send report/);
  await settle();
  assert.match(textOn(page), /Too many reports/);
  env.submit = async () => 'invalid';
  tap(page, /Send report/);
  await settle();
  assert.match(textOn(page), /may have arrived/);
  assert.equal(crashReports.list().length, 2);
  page.aboutToDisappear();
  page = show();
  tap(page, /Script error/);
  assert.doesNotMatch(textOn(page), /Send report/);
  tap(page, /I checked my feedback list/);
  assert.equal(calls.length, 2);
  assert.match(textOn(page), /Send report/);
});

test('deletion is confirmed for the selected report and cannot dismiss an unseen notice', t => {
  const { show, crashReports, calls } = review(t);
  const page = show();
  tap(page, /Script error/);
  tap(page, /Delete draft/);
  assert.equal(crashReports.list().length, 2);
  tap(page, /Cancel/);
  tap(page, /Delete draft/);
  tap(page, /Confirm deletion/);
  assert.deepEqual(crashReports.list().map(d => [d.kind, d.seen]), [['freeze', false]]);
  assert.doesNotMatch(textOn(page), /TypeError/);
  assert.deepEqual(calls, []);
});

test('locked, covered and retired pages cannot expose a preview or finish exporting it', async t => {
  for (const change of ['lock', 'account', 'close']) {
    const { show, env, calls, crashReports } = review(t);
    env.securityLock.isLocked = true;
    assert.equal(textOn(show()), '');
    env.securityLock.isLocked = false;
    const page = show();
    tap(page, /Script error/);
    const oldSend = controls(page).find(c => c.label.includes('Send report')).press;
    let allowed;
    env.save = async current => { allowed = current; return false; };
    tap(page, /Save phone ZIP/);
    if (change === 'lock') {
      env.securityLock.isLocked = true;
      env.securityLock.lockCount++;
      page.security = { locked: true };
    } else if (change === 'account') {
      env.accountSession.sessionGeneration++;
      page.account = env.accountSession.state = { status: 'signedOut' };
    } else page.aboutToDisappear();
    assert.doesNotMatch(textOn(page), /TypeError|Send report/);
    assert.equal(allowed(), false);
    await settle();
    oldSend();
    assert.deepEqual(calls, []);
    assert.equal(crashReports.list().length, change === 'close' ? 2 : 0);
  }
});

test('a late response cannot send twice or clear a different report while the page is covered', async t => {
  const { show, env, calls, crashReports } = review(t);
  const deferred = Promise.withResolvers();
  let authorized;
  env.submit = allowed => { authorized = allowed; return deferred.promise; };
  const page = show();
  tap(page, /Script error/);
  tap(page, /Send report/);
  page.aboutToDisappear();
  assert.equal(authorized(), false);
  const other = show();
  tap(other, /App freeze/);
  deferred.resolve('KR-123ABC');
  await settle();
  assert.doesNotMatch(textOn(other), /KR-123ABC|TypeError/);
  assert.deepEqual(crashReports.list().map(d => d.kind), ['freeze']);
  assert.equal(calls.length, 1);
});

test('a reopened preview follows the in-flight report through its receipt', async t => {
  for (const outcome of ['received', 'refused', 'unknown']) {
    const { show, env, calls, crashReports } = review(t);
    const pending = Promise.withResolvers();
    env.submit = () => pending.promise;
    const first = show();
    tap(first, /Script error/);
    tap(first, /Send report/);
    first.aboutToDisappear();
    const next = show();
    tap(next, /Script error/);
    assert.match(textOn(next), /Sending report/);
    assert.doesNotMatch(textOn(next), /may have arrived|I checked my feedback list|Send report/);
    if (outcome === 'received') pending.resolve('KR-123ABC');
    else pending.reject(new kit.AccountError(outcome === 'refused' ? 'rate_limited' : 'service'));
    await settle();
    assert.equal(calls.length, 1);
    assert.doesNotMatch(textOn(next), /Sending report|Could not update/);
    if (outcome === 'received') {
      assert.match(textOn(next), /App freeze/);
      assert.doesNotMatch(textOn(next), /Script error|TypeError|may have arrived/);
      assert.equal(crashReports.list().length, 1);
    } else if (outcome === 'refused') {
      assert.match(textOn(next), /Send report/);
      assert.doesNotMatch(textOn(next), /may have arrived/);
    } else {
      assert.match(textOn(next), /I checked my feedback list/);
      assert.doesNotMatch(textOn(next), /Send report/);
    }
  }
});

test('switching accounts keeps the receipt with the original draft', async t => {
  const { show, env, crashReports } = review(t);
  const pending = Promise.withResolvers();
  env.submit = () => pending.promise;
  const page = show();
  tap(page, /Script error/);
  tap(page, /Send report/);
  const account = env.accountSession.state;
  env.accountSession.state = { status: 'signedIn', reading: { account: { id: 'other' } } };
  env.accountSession.sessionGeneration++;
  page.contextChanged();
  pending.reject(new kit.AccountError('rate_limited'));
  await settle();
  assert.deepEqual(crashReports.list(), []);
  assert.doesNotMatch(textOn(page), /Script error|TypeError|Too many reports/);
  env.accountSession.state = account;
  env.accountSession.sessionGeneration++;
  assert.equal(crashReports.list()[0].checkFeedback, false);
});

test('a refusal while locked updates only the report that was submitted', async t => {
  const { show, env, crashReports } = review(t);
  const pending = Promise.withResolvers();
  env.submit = () => pending.promise;
  const first = show();
  tap(first, /Script error/);
  tap(first, /Send report/);
  env.securityLock.isLocked = true;
  env.securityLock.lockCount++;
  first.contextChanged();
  pending.reject(new kit.AccountError('rate_limited'));
  await settle();
  assert.deepEqual(crashReports.list(), []);
  assert.doesNotMatch(textOn(first), /Script error|TypeError|feedback/);
  env.securityLock.isLocked = false;
  assert.deepEqual(crashReports.list().map(d => [d.kind, d.checkFeedback]), [['script', false], ['freeze', false]]);
  const next = show();
  tap(next, /Script error/);
  assert.match(textOn(next), /Send report/);
  assert.doesNotMatch(textOn(next), /may have arrived/);
});

test('internal errors and transport failures never make a draft safe to retry on their own', async t => {
  for (const code of ['service', 'report_unconfirmed']) {
    const { show, env, calls, crashReports } = review(t);
    const page = show();
    tap(page, /Script error/);
    env.submit = async () => { throw new kit.AccountError(code); };
    tap(page, /Send report/);
    await settle();
    assert.equal(calls.length, 1);
    assert.equal(crashReports.list()[0].checkFeedback, true);
    assert.doesNotMatch(textOn(page), /Send report/);
  }
});

test('a short backward clock correction keeps recent drafts and their collection time', t => {
  const { start, env, files, root } = fixture(t);
  const at = env.now - 5000;
  const store = start('JS_ERROR', at);
  const [draft] = store.list();
  env.now -= 60_000;
  assert.deepEqual(store.list(), [draft]);
  assert.deepEqual(start('JS_ERROR', at).list(), [draft]);
  assert.equal(files().length, 1);
  assert.equal(fs.readFileSync(join(root, 'exit-reports', 'last-exit'), 'utf8'), String(at));
  env.now += 62_000;
  assert.deepEqual(store.list(), [draft]);
  assert.ok(store.remove(draft.id));
  env.now -= 60_000;
  assert.deepEqual(start('JS_ERROR', at).list(), []);
  env.now += 60_000;
  assert.deepEqual(start('JS_ERROR', at).list(), []);
});

test('timestamps far ahead of the clock cannot block collecting new reports', t => {
  const { start, env } = fixture(t);
  start('JS_ERROR');
  env.now -= day;
  const list = start('APP_FREEZE').list();
  assert.deepEqual(list.map(draft => draft.kind), ['freeze']);
});

test('the deduplication timestamp expires with the drafts, even if the account is gone', t => {
  const { start, env, root } = fixture(t);
  start('JS_ERROR');
  env.now += 7 * day;
  env.accountSession.state = { status: 'signedOut' };
  start();
  assert.deepEqual(fs.readdirSync(join(root, 'exit-reports')), []);
});

test('an unrecognized clock value uses the reopening time and never drops a fresh fault', t => {
  const { start, env } = fixture(t);
  const [draft] = start('JS_ERROR', env.now * 1000).list();
  assert.equal(draft.at, env.now);
  assert.ok(draft.estimated);
});

test('a nonnumeric system property cannot add arbitrary text to a draft', t => {
  const { start, env, files } = fixture(t);
  env.sdkApiVersion = '/home/private/conversation';
  start('JS_ERROR');
  assert.ok(files().every(p => !fs.readFileSync(p, 'utf8').includes('private')));
});

test('opening Help leaves notices unread and locking unmounts the whole preview', t => {
  const { store, env, crashReports, CrashReportCard } = review(t, false);
  const { SettingsPage } = load('pages/SettingsPage.ets', {
    ...kit, CrashReportCard, getAppVersionName: () => '1.2.3', getAppVersionCode: () => 1, deviceInfo: {},
    providersThemesStrings: () => ({}), scaledFont: n => n, HELP_FAQ_ITEMS: [],
    YuyuType: { section: { size: 12 } }, LengthMetrics: { vp: n => n },
  });
  const help = Object.assign(Object.create(SettingsPage.struct.prototype), {
    build: SettingsPage.struct.prototype.HelpContent, security: { locked: false },
    store, palette: {}, livePalette: () => ({}), strings: { language: 'en' }, StarRow() {},
  });
  assert.match(textOn(help), /Unsent reports/);
  assert.deepEqual(crashReports.list().map(d => d.seen), [false, false]);
  tap(help, /Script error/);
  assert.match(textOn(help), /TypeError/);
  env.securityLock.isLocked = help.security.locked = true;
  assert.doesNotMatch(textOn(help), /Unsent reports|TypeError/);
  env.securityLock.isLocked = help.security.locked = false;
  assert.match(textOn(help), /Unsent reports/);
  assert.doesNotMatch(textOn(help), /TypeError/);
  assert.deepEqual(crashReports.list().map(d => d.seen), [true, false]);
});

test('cold launch captures the restored account before processing a new sign-in link', t => {
  const { root, env, launch, create } = fixture(t);
  const restored = env.accountSession.state;
  env.accountSession.state = { status: 'loading' };
  const reports = create();
  const { ability } = launchApp({}, {
    initializeAccount() { env.accountSession.state = restored; },
    crashReports: reports,
  });
  ability.context.filesDir = root;
  ability.completeSignInFrom = () => {
    env.accountSession.state = { status: 'signedIn', reading: { account: { id: 'next' } } };
  };
  ability.onCreate({}, launch('JS_ERROR', env.now, 'TypeError: private conversation'));
  ability.onNewWant({}, launch('APP_FREEZE', ++env.now));
  assert.deepEqual(reports.list(), []);
  env.accountSession.state = restored;
  assert.deepEqual(reports.list().map(d => d.detail), ['TypeError']);
});
