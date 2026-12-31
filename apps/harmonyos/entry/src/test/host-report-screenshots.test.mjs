import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as trail from '../main/ets/state/SettingsTrail.ts';
import { launch } from './external-arrival.mjs';
import { recordReportRetries } from './report-retry.mjs';
import * as words from '../main/ets/yuyu/YuyuReportText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

function shot(value) {
  const bytes = Uint8Array.from([255, 216, 255, value, 0, 254, 255, 217]);
  return { bytes, preview: Buffer.from(bytes).toString('base64'), width: 123, height: 456 };
}

function report(hostId = '', online = true, parity = false) {
  const calls = [];
  const accountSession = {
    state: { status: 'signedIn' }, sessionGeneration: 3,
    async supportsReportAssistant() { return false; },
    async submitReport(report, version, id, current) {
      assert.ok(current());
      calls.push(['phone', report, version, id]);
      return 'KR-123ABC';
    },
  };
  const instance = kit.createOfficialInstanceRecord();
  const env = {
    scope: 'official', accountSession, calls, pairing: 'key', connection: 1, securityLock: { isLocked: false, lockCount: 1 },
    policy: kit.evaluateInstancePolicy(instance, '1.0.2', Date.now(), {}),
    photos: [shot(23), shot(41)],
    save: async bytes => { env.saved = bytes; return true; },
  };
  const guards = load('yuyu/parity/YuyuSettingsGuard.ets', {
    accountSession, accountScopeKey: () => env.scope, securityLock: env.securityLock,
  });
  const { YuyuReportRange } = load('yuyu/parity/YuyuReportRange.ets', {
    ...kit, ...words, ...load('theme/HostAdminStrings.ets'), scaledFont: value => value,
  });
  const { HostReportPage } = load('pages/HostReportPage.ets', {
    ...kit, ...words, ...load('theme/HostAdminStrings.ets'), ...load('theme/ProvidersThemesStrings.ets'),
    ...guards, YuyuReportRange, IOS_PARITY_UI: parity, rpcFailureWords: () => 'failed', scaledFont: size => size,
    util: { generateRandomUUID: randomUUID }, yuyuUiCopy, accountSession, getAppVersionName: () => '1.0.2',
    accountScopeKey: () => env.scope,
    instanceStore: { activePolicy: () => env.policy, activeScopeKey: () => env.scope },
    pickReportShots: async (...args) => env.pick ? env.pick(...args) : env.photos,
    maskReportShot: async () => {
      if (env.refuseMask) throw new Error('private image error');
      return shot(66);
    },
    pasteboard: { createData: (_, value) => value, getSystemPasteboard: () => ({
      setData: async value => { env.copied = value; },
    }) }, showAppToast() {},
    savePhoneReport: async (_, bytes) => env.save(bytes),
  });
  const store = {
    hosts: hostId ? [{ id: hostId, name: 'Studio' }] : [],
    cloudEnabledByHost: { [hostId]: true }, isHostConnected: () => online,
    hostById(id) { return this.hosts.find(h => h.id === id); },
    hostPairingKey: id => id + env.pairing, hostConnectionGeneration: () => env.connection,
    async draftHostProblemReport(id, language, error, allowed) {
      assert.ok(allowed());
      calls.push(['draft', id, language, error]);
      return 'Suggested steps';
    },
    phoneReportLog: new kit.PhoneReportLog(),
    async buildHostProblemReport(...args) {
      calls.push(['build', ...args]);
      return { ref: 'private-reference', files: [{ name: 'token=private-path.log', size: 3 }], size: 42 };
    },
    async submitHostProblemReport(id, ref, current) {
      assert.ok(current());
      calls.push(['host', id, ref]);
      return { id: 'KR-7F3K2Q' };
    },
  };
  const page = open(HostReportPage, {
    hostId, store, palette: {}, strings: { language: 'en' }, description: '  Screen went blank.  ',
    getUIContext: () => ({ getHostContext: () => ({}) }),
  });
  return { page, env, store, calls, HostReportPage };
}

test('only parity report drafts store and restore range, pairing and guard state', async () => {
  for (const parity of [false, true]) {
    const { page, store, HostReportPage } = report('host', true, parity);
    const route = {};
    page.reportRoute = () => route;
    await page.draft();
    page.phoneRangeKind = 'twoDays';
    await page.buildBundle();
    page.keptForPairing = 'hostkey';
    const fields = ['phoneRangeKind', 'previewAt', 'keptForPairing', 'draftGuard', 'previewGuard', 'extrasPairing'];
    const expected = fields.map(key => page[key]);
    page.aboutToDisappear();
    const draft = route.reportDraft;
    for (const key of fields) {
      assert.equal(Object.hasOwn(draft, key), parity, key);
      if (!parity) Object.defineProperty(draft, key, { get() { assert.fail('Unexpected read of ' + key); } });
    }
    const restored = open(HostReportPage, {
      store, hostId: 'host', strings: { language: 'en' }, palette: {}, reportRoute: () => route,
    });
    assert.equal(restored.candidate, 'Suggested steps');
    assert.ok(restored.phone);
    if (parity) assert.deepEqual(fields.map(key => restored[key]), expected);
  }
});

function reportStack(split = false, settings = false) {
  const { HostReportPage, store, env, calls } = report('host');
  const parts = { ...trail, HostReportPage, accountSession: env.accountSession, accountScopeKey: () => env.scope };
  if (settings) {
    const { SettingsPage } = load('pages/SettingsPage.ets', {
      ...kit, HostReportPage, getAppVersionName: () => '1', getAppVersionCode: () => 1, deviceInfo: {},
    });
    // Supply the settings links without starting the platform services.
    parts.SettingsPage = props => SettingsPage.struct.prototype.build.call({
      ...props, effectiveSubPage: () => props.subPage, livePalette: () => ({}),
    });
    Object.assign(parts, { $settingsSubPage: 'report', $settingsTrail: [], $settingsNotifHostId: '' });
  }
  const { page: shell } = launch(parts);
  Object.assign(shell.store, store, { requestsCameUp() {} });
  Object.assign(shell, {
    build: split ? shell.SplitDetailSlot : shell.CompactShellSlot,
    isSplitLayout: () => split, showsDockedSidebarNow: () => split, palette: () => ({}), isDark: () => false,
    getUIContext: () => ({ getHostContext: () => ({}) }),
  });
  const visible = () => mountedComponent(shell, HostReportPage);
  const cover = () => {
    shell.routeExternalDeepLink({ kind: 'overview', fromShortcut: true });
    assert.equal(visible(), undefined);
  };
  const back = () => { shell.popRoute(); return visible(); };
  if (settings) {
    shell.settingsScroll = { clear() {} };
    shell.openSettings('report');
  } else shell.openHostManage('host', 'report');
  return { shell, visible, cover, back, calls, env };
}

test('covered reports keep the chosen logs, reviewed shots and both bundles through an overview shortcut', async () => {
  for (const split of [false, true]) {
    const { visible, cover, back, calls } = reportStack(split);
    const page = visible();
    page.description = 'Camera stopped';
    page.rangeKind = 'today';
    page.includeLog = false;
    page.extraMessages = true;
    page.extraDumps = false;
    await page.addShots();
    page.confirmShot();
    cover();
    const review = back();
    assert.equal(review.description, 'Camera stopped');
    assert.equal(review.checking, 1);
    await review.buildBundle();
    assert.equal(review.phone, null);
    review.confirmShot();
    await review.buildBundle();
    const phone = review.phone;
    const computer = review.builtReport();
    cover();
    const restored = back();
    assert.equal(restored.rangeKind, 'today');
    assert.equal(restored.includeLog, false);
    assert.equal(restored.includeComputer, true);
    assert.deepEqual(restored.selectedExtras(), { titles: true, messages: true, verbose: true, dumps: false });
    assert.equal(restored.shots.length, 2);
    assert.ok(phone && computer);
    assert.equal(restored.phone, phone);
    assert.equal(restored.builtReport(), computer);
    await restored.submitBundle();
    assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
    cover();
    assert.equal(back().description, '');
  }
});

test('refilling a covered report keeps its preview until the form actually changes', async () => {
  for (const settings of [false, true]) {
    const { visible, cover, back } = reportStack(false, settings);
    const page = visible();
    page.description = 'Screen went blank';
    page.rangeKind = 'today';
    page.includeLog = false;
    page.draftError = 'Example';
    page.candidate = 'Suggestion';
    await page.buildBundle();
    const phone = page.phone;
    const builtReport = page.builtReport();
    assert.ok(phone);
    cover();
    const restored = back();
    const [description, error] = all(restored, 'TextArea');
    description.onChange[0](restored.description);
    assert.equal(restored.phone, phone);
    error.onChange[0](restored.draftError);
    assert.equal(restored.candidate, 'Suggestion');
    const toggles = all(restored, 'Toggle');
    toggles[0].onChange[0](restored.includeComputer);
    toggles[1].onChange[0](restored.includeLog);
    controls(restored).find(button => button.label === 'Today').press();
    assert.equal(restored.phone, phone);
    assert.equal(restored.builtReport(), builtReport);
    if (settings) toggles[1].onChange[0](true);
    else description.onChange[0]('Changed');
    assert.equal(restored.phone, null);
    assert.equal(restored.builtReport(), null);
  }
});

test('covered reports stay with their route and computer and expire on back or account replacement', async () => {
  const { visible, shell, cover, back, env } = reportStack();
  shell.store.hosts.push({ id: 'second', name: 'Office' });
  shell.store.cloudEnabledByHost.second = true;
  visible().description = 'Studio';
  await visible().addShots();
  shell.openHostManage('second', 'report');
  assert.equal(visible().description, '');
  visible().description = 'Office';
  assert.equal(back().description, 'Studio');
  shell.openHostManage('second', 'report');
  assert.equal(visible().description, '');
  assert.equal(back().shots.length, 2);
  cover();
  env.accountSession.sessionGeneration++;
  shell.syncHostAccount();
  const next = back();
  assert.equal(next.description, '');
  assert.equal(next.shots.length, 0);
});

test('covered reports from settings restore the selected computer until the user leaves the form', async () => {
  const { visible, shell, cover, back } = reportStack(false, true);
  shell.store.hosts.push({ id: 'second', name: 'Office' });
  const page = visible();
  page.selectHost('second');
  page.description = 'From settings';
  cover();
  const restored = back();
  assert.equal(restored.selectedHostId, 'second');
  assert.equal(restored.description, 'From settings');
  shell.settingsSubPage = 'none';
  cover();
  shell.settingsSubPage = 'report';
  assert.equal(back().description, '');
});

test('covered reports accept late receipts without resending or keeping a submitted draft', async () => {
  for (const stage of ['computer', 'phone']) {
    for (const earlyReturn of [true, false]) {
      const { visible, cover, back, env, shell, calls } = reportStack();
      const page = visible();
      page.description = 'Original';
      page.includeComputer = stage === 'computer';
      await page.buildBundle();
      const answer = Promise.withResolvers();
      if (page.includeComputer) shell.store.submitHostProblemReport = () => answer.promise;
      else env.accountSession.submitReport = () => answer.promise;
      const pending = page.submitBundle();
      cover();
      if (earlyReturn) assert.equal(back().sending, true);
      answer.resolve(stage === 'computer' ? { id: 'KR-7F3K2Q' } : 'KR-123ABC');
      await pending;
      const restored = earlyReturn ? visible() : back();
      assert.equal(restored.sending, false);
      assert.equal(restored.description, stage === 'computer' ? 'Original' : '');
      assert.equal(restored.computerReceipt(), stage === 'computer' ? 'KR-7F3K2Q' : '');
      if (stage === 'phone') {
        assert.match(textOn(restored), /Report sent.*KR-123ABC/);
        assert.equal(restored.phone, null);
        assert.equal(restored.builtReport(), null);
        assert.equal(restored.shots.length, 0);
        cover();
        const returned = back();
        assert.match(textOn(returned), /Report sent.*KR-123ABC/);
        controls(returned).find(button => button.label === 'Done').press();
        cover();
        shell.openHostManage('host', 'report');
        assert.equal(visible().submitted, null);
      }
      assert.ok(!calls.some(call => call[0] === 'phone'));
    }
  }
});

test('covered reports keep both receipt numbers without storing the bundle or showing them to another account', async () => {
  for (const changeAccount of [false, true]) {
    const { visible, cover, back, env, shell } = reportStack(true);
    const page = visible();
    page.description = 'Original';
    await page.buildBundle();
    const answer = Promise.withResolvers();
    const sent = Promise.withResolvers();
    env.accountSession.submitReport = () => { sent.resolve(); return answer.promise; };
    const pending = page.submitBundle();
    await sent.promise;
    cover();
    answer.resolve('KR-123ABC');
    await pending;
    const route = shell.navStack.find(item => item.kind === 'host_report');
    assert.equal(route.reportDraft, undefined);
    if (changeAccount) {
      env.accountSession.sessionGeneration++;
      shell.syncHostAccount();
      assert.equal(route.reportReceipt, undefined);
    }
    const restored = back();
    assert.equal(route.reportReceipt, undefined);
    if (changeAccount) assert.doesNotMatch(textOn(restored), /KR-/);
    else assert.match(textOn(restored), /KR-123ABC.*KR-7F3K2Q/);
  }
});

test('report assistant selection stays out of saved drafts and can be cleared on retry', async () => {
  const { page, env, store, HostReportPage } = report();
  const route = {};
  page.reportRoute = () => route;
  env.accountSession.supportsReportAssistant = async () => true;
  const choices = [];
  env.accountSession.submitReport = async (...args) => {
    choices.push(args[4]);
    throw new kit.AccountError('invalid_request');
  };
  await page.buildBundle();
  assert.equal(page.assistantConsent, false);
  assert.ok(page.assistantAvailable);
  page.assistantConsent = true;
  await page.submitBundle();
  assert.deepEqual(choices, [true]);
  page.assistantConsent = false;
  await page.submitBundle();
  assert.deepEqual(choices, [true, false]);
  page.assistantConsent = true;
  page.aboutToDisappear();
  const next = open(HostReportPage, { store, palette: {}, strings: { language: 'zh-CN' }, reportRoute: () => route });
  await Promise.resolve();
  assert.ok(next.phone);
  assert.equal(next.assistantConsent, false);
  assert.match(textOn(next), /第三方 AI/);
});

for (const status of [408, 502, 503]) {
  test(`checking a phone report after ${status} requires fresh consent and keeps the computer receipt`, async () => {
    const { page, env, calls } = report('host');
    const uploads = recordReportRetries(env.accountSession, status);
    const optIn = () => all(page, 'Toggle').find(toggle =>
      toggle.accessibilityText?.[0] === words.phoneReportWords('en').assistant).onChange[0](true);
    await page.buildBundle();
    optIn();
    await page.submitBundle();
    await page.submitBundle();
    assert.equal(uploads.length, 1);
    assert.equal(page.assistantConsent, false);
    controls(page).find(button => button.label === 'I checked my feedback list').press();
    await page.submitBundle();
    assert.deepEqual(uploads.map(form => form.getAll('assistantConsent')), [['v1'], []]);

    // The second upload was explicitly refused. The user can opt in and retry it directly.
    optIn();
    await page.submitBundle();
    assert.equal(page.submitted.id, 'KR-123ABC');
    assert.deepEqual(uploads.map(form => form.getAll('assistantConsent')), [['v1'], [], ['v1']]);
    const ids = uploads.map(form => form.get('submissionId'));
    assert.equal(new Set(ids).size, 3);
    for (const id of ids) assert.match(id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
    for (const form of uploads) assert.match(form.get('description'), /Computer: KR-7F3K2Q$/);
    assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  });
}

test('themed report placeholders stay readable and Done leaves no confirmation on the route', async () => {
  const { page } = report('host');
  page.palette = { ink2: '#aaaaaa' };
  assert.deepEqual(all(page, 'TextArea').map(area => area.placeholderColor?.[0]), [page.palette.ink2, page.palette.ink2]);
  const route = {};
  page.reportRoute = () => route;
  await page.buildBundle();
  await page.submitBundle();
  controls(page).find(button => button.label === 'Done').press();
  page.aboutToDisappear();
  assert.equal(route.reportDraft, undefined);
  assert.equal(route.reportReceipt, undefined);
});

test('both report entry points retain only the confirmation on repeated covers until the account changes', async () => {
  for (const settings of [false, true]) {
    const { visible, cover, back, env, shell, calls } = reportStack(true, settings);
    const page = visible();
    const route = page.reportRoute();
    page.description = 'Original';
    page.includeComputer = true;
    await page.buildBundle();
    await page.submitBundle();
    for (let i = 0; i < 2; i++) {
      cover();
      assert.equal(route.reportDraft, undefined);
      assert.ok(route.reportReceipt);
      assert.deepEqual(Object.keys(route.reportReceipt).sort(), ['computerReceipt', 'hostId', 'id', 'owner']);
      const restored = back();
      assert.match(textOn(restored), /KR-123ABC.*KR-7F3K2Q/);
      assert.equal(restored.description, '');
      assert.equal(restored.phone, null);
      assert.equal(restored.builtReport(), null);
    }
    assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
    cover();
    env.accountSession.sessionGeneration++;
    shell.syncHostAccount();
    assert.equal(route.reportReceipt, undefined);
    assert.equal(back().submitted, null);
  }
});

test('covered reports retain a computer receipt and the check before retrying an uncertain upload', async () => {
  const { visible, cover, back, calls, env } = reportStack();
  const page = visible();
  page.description = 'Unresponsive';
  await page.buildBundle();
  const send = env.accountSession.submitReport;
  env.accountSession.submitReport = async () => '';
  await page.submitBundle();
  cover();
  env.accountSession.submitReport = send;
  const restored = back();
  assert.equal(restored.computerReceipt(), 'KR-7F3K2Q');
  await restored.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  restored.checkFeedback = false;
  await restored.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
});

function files(report) {
  const zip = Buffer.from(report.bytes);
  const entries = new Map();
  let start = 0;
  while (zip.readUInt32LE(start) === 0x04034b50) {
    const length = zip.readUInt16LE(start + 26);
    const offset = start + 30 + length;
    const end = offset + zip.readUInt32LE(start + 18);
    entries.set(zip.toString('utf8', start + 30, offset), zip.subarray(offset, end));
    start = end;
  }
  return entries;
}

test('screenshots require review and only the remaining edited bytes reach the preview, ZIP and upload', async () => {
  const { page, env, calls } = report();
  assert.match(textOn(page), /Screenshots/);
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /截图/);
  await page.addShots();
  assert.equal(page.shots.length, 2);
  await page.buildBundle();
  assert.equal(page.phone, null);
  page.removeShot(0);
  page.reviewShot(0);
  await page.maskShot(0.5);
  page.confirmShot();
  await page.buildBundle();
  assert.deepEqual([...files(page.phone).keys()], ['description.txt', 'screenshot-1.jpg']);
  assert.deepEqual(files(page.phone).get('screenshot-1.jpg'), Buffer.from(shot(66).bytes));
  for (const original of env.photos) assert.equal(Buffer.from(page.phone.bytes).includes(original.bytes), false);
  await page.saveBundle();
  assert.deepEqual(env.saved, page.phone.bytes);
  await page.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['phone']);
  assert.deepEqual(calls[0][1].bytes, env.saved);
  assert.equal(page.submitted.id, 'KR-123ABC');
});

test('the host request preserves recorded bounds and carries no local filenames or phone data', async () => {
  const { page, calls } = report('host');
  page.recordedFrom = 100;
  page.recordedTo = 500;
  page.rangeKind = 'span';
  await page.addShots();
  page.confirmShot();
  page.confirmShot();
  page.description = 'Screen went blank.\nAuthorization: Bearer confidential';
  await page.buildBundle();
  assert.deepEqual(calls[0].slice(0, 5), ['build', 'host', 'Screen went blank.\n[redacted]',
    { kind: 'span', from: 100, to: 500 }, { titles: true, messages: false, verbose: true, dumps: true }]);
  assert.doesNotMatch(textOn(page), /private-path|private-reference|confidential/);
  assert.doesNotMatch(JSON.stringify(calls), /photos|screenshot|private.png/);
  assert.doesNotMatch(Buffer.from(page.phone.bytes).toString(), /private|confidential/);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(page.phone.description, /confidential/);
  page.invalidate();
  await page.submitBundle();
  assert.equal(page.builtReport(), null);
  assert.equal(page.phone, null);
  assert.equal(calls.length, 1);
});

test('preview and an unconfirmed upload keep both original fields until a valid receipt', async () => {
  const { page, env, store, calls } = report('host');
  const original = '  搜索 token 后页面闪退，重启无效  ';
  const error = 'Authorization: Bearer private-error';
  page.description = original;
  page.draftError = error;
  await page.buildBundle();
  assert.equal(page.description, original);
  assert.equal(page.draftError, error);
  assert.equal(page.phone.description, '[redacted]');
  assert.equal(calls[0][2], '[redacted]');
  assert.doesNotMatch(textOn(page), /token|private-error/);
  await page.saveBundle();
  assert.doesNotMatch(Buffer.from(env.saved).toString(), /token|private-error/);
  const send = env.accountSession.submitReport;
  env.accountSession.submitReport = async () => '';
  await page.submitBundle();
  assert.equal(page.description, original);
  assert.equal(page.draftError, error);
  controls(page).find(button => button.label === 'I checked my feedback list').press();
  const reply = Promise.withResolvers();
  store.draftHostProblemReport = () => reply.promise;
  const pending = page.draft();
  env.accountSession.submitReport = send;
  await page.submitBundle();
  assert.equal(calls.at(-1)[1].description, '[redacted]');
  assert.equal(page.submitted.id, 'KR-123ABC');
  reply.resolve('Late draft');
  await pending;
  assert.equal(page.description, '');
  assert.equal(page.draftError, '');
  assert.equal(page.candidate, '');
});

test('computer and phone reports share the same copy without split pairing codes', async () => {
  const { page, calls } = report('host');
  page.description = 'Screen froze.\nABC2-\nDEF3';
  await page.buildBundle();
  const description = files(page.phone).get('description.txt').toString();
  assert.doesNotMatch(description, /ABC2|DEF3/);
  assert.match(description, /Screen froze\./);
  assert.equal(calls[0][2], description);
  await page.submitBundle();
  assert.equal(calls[2][1].description, description);
  assert.doesNotMatch(JSON.stringify(calls), /ABC2|DEF3/);
});

test('a phone-only report works offline and never promotes an offline computer or sends blank text', async () => {
  const { page, env, store, calls } = report('offline', false);
  env.accountSession.state.status = 'signedOut';
  store.phoneReportLog.record({ scope: 'official', generation: 3 }, 'disconnected');
  page.description = '  ';
  await page.buildBundle();
  await page.submitBundle();
  assert.equal(page.phone, null);
  page.description = 'test';
  await page.buildBundle();
  await page.submitBundle();
  await page.saveBundle();
  assert.deepEqual(calls, []);
  assert.equal(files(page.phone).get('description.txt').toString(), 'test');
  assert.match(files(page.phone).get('phone.log').toString(), /disconnected/);
  assert.deepEqual(env.saved, page.phone.bytes);
  page.aboutToDisappear();
  assert.equal(page.phone, null);
});

test('a change in policy, destination, account, generation or computer vetoes both submissions', async () => {
  for (const change of [
    env => { env.policy.allowPublicSharing = false; },
    env => { env.policy.allowCloudSync = false; },
    env => { env.policy.policyBlocked = true; },
    env => { env.policy.isPrivateInstance = true; },
    env => { env.policy.origin = 'https://other.example'; },
    env => { env.accountSession.state.status = 'signedOut'; },
    env => { env.accountSession.sessionGeneration++; },
    env => { env.scope = 'other'; },
    (_, store) => { store.cloudEnabledByHost.host = false; },
    (_, store) => { delete store.cloudEnabledByHost.host; },
    (_, store) => { store.hosts.push({ id: 'other', cloudEnabled: false }); },
    (_, store) => { store.isHostConnected = () => false; },
  ]) {
    const { page, env, store, calls } = report('host');
    await page.buildBundle();
    assert.equal(calls.length, 1);
    change(env, store);
    await page.submitBundle();
    assert.equal(calls.length, 1, String(change));
    assert.equal(page.submitted, null);
  }
  const { page, env, calls } = report('host');
  env.policy.allowPublicSharing = false;
  page.selectHost('');
  await page.buildBundle();
  await page.submitBundle();
  await page.saveBundle();
  assert.deepEqual(calls, []);
  assert.ok(env.saved);
});

test('a lost computer submission reply leaves delivery uncertain and the phone unsent', async () => {
  for (const reason of ['Request cancelled', 'host_restarted', 'Request timed out']) {
    const { page, store, calls } = report('host');
    page.strings = { language: 'zh-CN' };
    await page.buildBundle();
    const preview = page.phone;
    store.submitHostProblemReport = async () => {
      calls.push(['host']);
      store.isHostConnected = () => false;
      throw new Error(reason);
    };
    await page.submitBundle();
    assert.match(page.errorText, /不确定有没有送到/);
    assert.doesNotMatch(page.errorText, /失败|重试/);
    assert.equal(page.phone, preview);
    assert.equal(page.submitted, null);
    assert.equal(page.computerReceipt(), '');
    assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  }
});

test('editing phone attachments after a 413 keeps the computer receipt across previews', async () => {
  const { page, env, store, calls } = report('host');
  await page.addShots();
  page.confirmShot();
  page.confirmShot();
  await page.buildBundle();
  const send = env.accountSession.submitReport;
  env.accountSession.submitReport = async () => {
    calls.push(['too large']);
    throw new kit.AccountError('report_too_large');
  };
  await page.submitBundle();
  assert.match(page.errorText, /Remove attachments/);
  page.removeShot(0);
  await page.buildBundle();
  assert.equal(page.computerReceipt(), 'KR-7F3K2Q');
  assert.match(textOn(page), /KR-7F3K2Q/);
  assert.deepEqual(files(page.phone).get('screenshot-1.jpg'), Buffer.from(shot(41).bytes));
  env.photos = [shot(55)];
  await page.addShots();
  await page.maskShot(0.3);
  page.confirmShot();
  const toggles = all(page, 'Toggle');
  toggles[1].onChange[0](false);
  assert.equal(page.includeLog, false);
  store.isHostConnected = () => false;
  await page.buildBundle();
  assert.equal(page.computerReceipt(), 'KR-7F3K2Q');
  env.accountSession.submitReport = send;
  await page.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'too large', 'phone']);
  assert.equal(calls[3][3], 'KR-7F3K2Q');
  assert.deepEqual(files(calls[3][1]).get('screenshot-2.jpg'), Buffer.from(shot(66).bytes));
  assert.equal(page.submitted.id, 'KR-123ABC');
});

test('an uncertain phone upload keeps the draft and requires a feedback check before resending', async () => {
  for (const issue of ['report_unconfirmed', 'missing']) {
    const { page, env, calls } = report(issue === 'missing' ? '' : 'host');
    page.strings = { language: 'zh-CN' };
    page.description = '闪退';
    await page.addShots();
    page.confirmShot();
    page.confirmShot();
    await page.buildBundle();
    const preview = page.phone;
    const send = env.accountSession.submitReport;
    let attempts = 0;
    env.accountSession.submitReport = async () => {
      attempts++;
      if (issue === 'missing') return '';
      throw new kit.AccountError(issue);
    };
    await page.submitBundle();
    assert.match(textOn(page), /不确定有没有送到.*反馈/);
    assert.doesNotMatch(textOn(page), /只需重试|重新生成|发送失败/);
    assert.equal(page.description, '闪退');
    assert.equal(page.phone, preview);
    assert.equal(page.shots.length, 2);
    assert.equal(page.submitted, null);
    await page.saveBundle();
    await page.submitBundle();
    assert.equal(attempts, 1);
    assert.equal(env.saved, preview.bytes);
    env.accountSession.submitReport = send;
    controls(page).find(button => button.label === '已核对反馈列表').press();
    assert.equal(page.submitted, null);
    await page.submitBundle();
    assert.equal(page.submitted.id, 'KR-123ABC');
    assert.equal(calls.at(-1)[3], issue === 'missing' ? '' : 'KR-7F3K2Q');
  }
});

test('computer receipts copy separately before and after the phone succeeds', async () => {
  const { page, env } = report('host', true, true);
  page.includeComputer = true;
  await page.buildBundle();
  const send = env.accountSession.submitReport;
  env.accountSession.submitReport = async () => { throw new kit.AccountError('network'); };
  await page.submitBundle();
  assert.ok(all(page, 'Row').some(row => row.accessibilityText?.[0] === 'Copy ID KR-7F3K2Q'));
  const copy = () => controls(page).find(c => c.label.includes('KR-7F3K2Q')).press();
  copy();
  assert.equal(env.copied, 'KR-7F3K2Q');
  env.accountSession.submitReport = send;
  await page.submitBundle();
  assert.equal(page.submitted.id, 'KR-123ABC');
  env.copied = '';
  copy();
  assert.equal(env.copied, 'KR-7F3K2Q');
  const stale = controls(page).find(c => c.label.includes('KR-7F3K2Q'));
  env.accountSession.sessionGeneration++;
  env.copied = '';
  stale.press();
  assert.equal(env.copied, '');
});

test('after computer success a single manual retry sends only the phone ZIP with the receipt', async () => {
  const { page, env, calls } = report('host');
  await page.buildBundle();
  const send = env.accountSession.submitReport;
  env.accountSession.submitReport = async () => { throw new kit.AccountError('network'); };
  await Promise.all([page.submitBundle(), page.submitBundle()]);
  assert.equal(page.submitted, null);
  assert.match(textOn(page), /KR-7F3K2Q/);
  assert.match(page.errorText, /network|connect|offline/i);
  await page.saveBundle();
  assert.ok(env.saved);
  page.selectHost('host');
  env.accountSession.submitReport = send;
  await page.submitBundle();
  assert.equal(page.submitted.id, 'KR-123ABC');
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
  assert.equal(calls[2][3], 'KR-7F3K2Q');
});

test('leaving or switching accounts during a build discards all old content and attachments', async () => {
  for (const change of [(env, page) => page.aboutToDisappear(), env => env.accountSession.sessionGeneration++]) {
    const { page, env, store } = report('host');
    store.buildHostProblemReport = async () => {
      change(env, page);
      return { ref: 'old', files: [], size: 1 };
    };
    page.description = 'previous account';
    await page.buildBundle();
    assert.equal(page.phone, null);
    assert.equal(page.builtReport(), null);
    assert.equal(page.description, '');
    assert.deepEqual(page.shots, []);
  }
});
test('photo access failures, cancelled exports, stale pickers and short writes never report success', async () => {
  let uris = [];
  const writes = [];
  const fileIo = {
    OpenMode: {}, open: async () => ({ fd: 42 }), close: async () => {},
    stat: async () => { throw new Error('permission denied'); },
    write: async (_, buffer) => { writes.push(buffer); return buffer.byteLength - 1; },
    fsync: async () => {}, truncate: async () => { writes.length = 0; },
  };
  const picker = {
    DocumentViewPicker: class { async save() { return uris; } }, DocumentSaveOptions: class {},
  };
  const { pickReportShots, savePhoneReport } = load('state/PhoneReportFiles.ets', {
    fileIo, picker, pickAttachments: async () => ['file:///photos/key-private.png'],
  });
  await assert.rejects(pickReportShots({}, 4, () => true), /permission denied/);
  const bytes = Uint8Array.of(10, 20);
  assert.equal(await savePhoneReport({}, bytes, () => true), false);
  uris = ['save.zip'];
  assert.equal(await savePhoneReport({}, bytes, () => false), false);
  assert.equal(writes.length, 0);
  await assert.rejects(savePhoneReport({}, bytes, () => true), /write_failed/);
  fileIo.write = async () => { throw new Error('disk full'); };
  await assert.rejects(savePhoneReport({}, bytes, () => true), /write_failed/);
  assert.equal(writes.length, 0);
});

test('oversized screenshots and unreadable files give different advice', async () => {
  const { page, env } = report();
  let size = 21 * 1024 * 1024;
  const { pickReportShots } = load('state/PhoneReportFiles.ets', {
    fileIo: {
      OpenMode: {}, open: async () => ({ fd: 42 }), close: async () => {}, stat: async () => ({ size }),
    },
    pickAttachments: async () => ['file:///private.png'],
  });
  env.pick = pickReportShots;
  await page.addShots();
  assert.match(page.errorText, /too large/i);
  size = 0;
  await page.addShots();
  assert.match(page.errorText, /could not read/i);
  assert.deepEqual(page.shots, []);
});

test('photo decoding re-encodes pixels without metadata and the mask overwrites the entire chosen row', async () => {
  const encoded = [];
  let released = 0;
  const src = () => {
    const pixels = new Uint8Array(3 * 100 * 4);
    return {
      getImageInfo: async () => ({ mimeType: 'image/jpeg', size: { width: 3, height: 100 } }),
      createPixelMap: async () => ({
        getImageInfo: async () => ({ size: { width: 3, height: 100 } }),
        getPixelBytesNumber: () => pixels.length,
        readPixelsToBuffer: async buffer => { new Uint8Array(buffer).set(pixels); },
        writeBufferToPixels: async buffer => { pixels.set(new Uint8Array(buffer)); },
        release: async () => { released++; }, pixels,
      }),
      release: async () => { released++; },
    };
  };
  const { pickReportShots, maskReportShot } = load('state/PhoneReportFiles.ets', {
    fileIo: {
      OpenMode: {}, open: async () => ({ fd: 42 }), close: async () => {}, stat: async () => ({ size: 200 }),
    },
    pickAttachments: async () => ['file:///user/GPS-token=private.png'],
    image: {
      createImageSource: src, PixelMapFormat: {}, DecodingDynamicRange: {},
      createImagePacker: () => ({
        packToData: async (map, options) => {
          assert.equal(options.needsPackProperties, false);
          assert.equal(options.format, 'image/jpeg');
          encoded.push(map.pixels);
          return shot(encoded.length).bytes.buffer;
        },
        release: async () => { released++; },
      }),
    },
    util: { Base64Helper: class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); } } },
  });
  const [photo] = await pickReportShots({}, 1, () => true);
  const masked = await maskReportShot(photo, 0.5);
  assert.doesNotMatch(JSON.stringify(masked), /GPS|private/);
  assert.ok(encoded[1].subarray(50 * 12, 51 * 12).every(v => v === 255));
  assert.equal(encoded[1][0], 0);
  assert.deepEqual(masked.bytes, shot(2).bytes);
  assert.equal(released, 6);
});

test('failed masking removes the unsafe shot and never exposes the underlying error', async () => {
  const { page, env } = report();
  env.refuseMask = true;
  env.photos = [shot(99)];
  await page.addShots();
  await page.maskShot(0.5);
  assert.equal(page.shots.length, 0);
  assert.doesNotMatch(page.errorText, /private/);
  await page.buildBundle();
  assert.deepEqual([...files(page.phone).keys()], ['description.txt']);
});

test('the computer selection and name follow a second choice on the same form', () => {
  const { page, store } = report('host');
  store.hosts.push({ id: 'second', name: 'Office' });
  store.cloudEnabledByHost.second = true;
  assert.match(textOn(page), /Include logs from Studio/);
  page.selectHost('second');
  assert.match(textOn(page), /Include logs from Office/);
  assert.doesNotMatch(textOn(page), /Include logs from Studio/);
});

test('local computer labels stay distinct while report uploads hide addresses and credentials', async () => {
  for (const parity of [false, true]) {
    const { page, store, calls } = report('host', true, parity);
    store.hosts[0].name = 'build-a.local';
    store.hosts.push({ id: 'second', name: 'build-b.local' },
      { id: 'hidden', name: 'Authorization: Bearer private-error.local' });
    store.cloudEnabledByHost.second = true;
    store.cloudEnabledByHost.hidden = true;
    const buttons = controls(page);
    assert.ok(buttons.some(button => /^build-a(?:\.local)?$/.test(button.label)));
    const second = buttons.find(button => /^build-b(?:\.local)?$/.test(button.label));
    assert.ok(second);
    assert.match(textOn(page), /Include logs from build-a/);
    assert.doesNotMatch(textOn(page), /private-error/);
    second.press();
    assert.equal(page.selectedHostId, 'second');
    assert.match(textOn(page), /Include logs from build-b/);
    assert.doesNotMatch(textOn(page), /Include logs from build-a|private-error/);
    page.includeComputer = true;
    page.description = 'Screen froze.\nbuild-a.local\nbuild-b.local\nAuthorization: Bearer private-error';
    await page.buildBundle();
    const expected = 'Screen froze.\n[redacted]\n[redacted]\n[redacted]';
    assert.deepEqual(calls[0].slice(0, 3), ['build', 'second', expected]);
    assert.match(textOn(page), /build-b(?:\.local)? · 42 B/);
    await page.submitBundle();
    assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
    assert.equal(calls[2][1].description, expected);
    assert.equal(files(calls[2][1]).get('description.txt').toString(), expected);
  }
});

test('revocation during computer submission blocks the phone stage and retains the receipt', async () => {
  const { page, store, env, calls } = report('host');
  const submit = store.submitHostProblemReport;
  store.submitHostProblemReport = async (...args) => {
    const receipt = await submit(...args);
    env.policy.allowCloudSync = false;
    return receipt;
  };
  await page.buildBundle();
  await page.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  assert.equal(page.computerReceipt(), 'KR-7F3K2Q');
  env.policy.allowCloudSync = true;
  await page.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
});

function parityReport() {
  const context = report('', true, true);
  const { HostReportPage, store } = context;
  store.hosts = [{ id: 'studio', name: 'Studio' }, { id: 'office', name: 'Office' }];
  store.cloudEnabledByHost = { studio: true, office: true };
  store.selectedHostId = 'office';
  const route = {};
  const reopen = () => open(HostReportPage, {
    store, palette: {}, strings: { language: 'en' }, description: 'Handwritten', reportRoute: () => route,
  });
  return { ...context, reopen, page: reopen() };
}

function pressReport(page, name) {
  const button = controls(page).find(c => c.label === name);
  assert.ok(button, name + ' in ' + textOn(page));
  button.press();
}

test('the preferred online computer drafts only on request and does not opt in to computer logs', async () => {
  const { page, calls, store } = parityReport();
  assert.match(textOn(page), /Draft with Office/);
  assert.deepEqual(calls, []);
  pressReport(page, 'Studio');
  pressReport(page, 'Draft with Studio');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['draft', 'studio', 'en', '']]);
  assert.equal(store.selectedHostId, 'office');
  assert.equal(page.description, 'Handwritten');
  pressReport(page, 'Append draft');
  assert.equal(page.description, 'Handwritten\n\nSuggested steps');
  await page.buildBundle();
  assert.ok(page.phone);
  assert.equal(page.builtReport(), null);
  assert.equal(calls.length, 1);
});

test('draft replies and adoption belong to the same pairing, connection and unlock cycle', async () => {
  for (const change of [env => env.pairing += '2', env => env.connection++, env => env.securityLock.lockCount++]) {
    const { page, store, env, reopen } = parityReport();
    const pending = Promise.withResolvers();
    store.draftHostProblemReport = async (_id, _lang, _text, allowed) => {
      await pending.promise;
      assert.equal(allowed(), false);
      return 'Late';
    };
    const waiting = page.draft();
    change(env);
    pending.resolve();
    await waiting;
    assert.equal(page.candidate, '');
    store.draftHostProblemReport = async () => 'Ready';
    await page.draft();
    assert.equal(page.candidate, 'Ready');
    page.aboutToDisappear();
    change(env);
    const restored = reopen();
    restored.adoptDraft();
    assert.equal(restored.description, 'Handwritten');
    assert.equal(restored.candidate, '');
  }
});

test('a retired preview cannot submit to a replacement or continue past a lock', async () => {
  for (const change of [env => env.pairing += '2', env => env.connection++, env => env.securityLock.lockCount++]) {
    const { page, env, calls, reopen } = parityReport();
    page.includeComputer = true;
    await page.buildBundle();
    page.aboutToDisappear();
    const restored = reopen();
    change(env);
    await restored.submitBundle();
    assert.deepEqual(calls.map(call => call[0]), ['build']);
    assert.equal(restored.phone, null);
    assert.match(restored.errorText, /preview/i);
  }
});

test('locking after a computer receipt stops the phone request and never resends the computer bundle', async () => {
  const { page, store, env, calls } = parityReport();
  page.includeComputer = true;
  const send = store.submitHostProblemReport;
  store.submitHostProblemReport = async (...args) => {
    const result = await send(...args);
    env.securityLock.lockCount++;
    return result;
  };
  await page.buildBundle();
  await page.submitBundle();
  assert.equal(page.computerReceipt(), 'KR-7F3K2Q');
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  await page.buildBundle();
  await page.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
});

function replaceOffice(store, env) {
  env.pairing += '-new';
  store.hosts = [store.hosts[0], { id: 'office', name: 'Repaired' }];
}

test('after pairing again the visible actions can keep or remove the old reference and send', async () => {
  for (const keep of [true, false]) {
    const { page, store, env, calls, reopen } = parityReport();
    const send = env.accountSession.submitReport;
    env.accountSession.submitReport = async () => { throw new kit.AccountError('network'); };
    all(page, 'Toggle')[1].onChange[0](true);
    pressReport(page, 'Preview report');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(textOn(page), /Office · 42 B/);
    pressReport(page, 'Send report');
    await new Promise(resolve => setImmediate(resolve));
    env.accountSession.submitReport = send;

    page.aboutToDisappear();
    replaceOffice(store, env);
    const restored = reopen();
    assert.match(textOn(restored), /previous pairing with Office.*KR-7F3K2Q/);
    assert.doesNotMatch(textOn(restored), /Recent messages|Crash dumps/);
    assert.doesNotMatch(textOn(restored), /Retry phone upload|Send report/);
    pressReport(restored, keep ? 'Keep reference' : 'Remove reference');
    pressReport(restored, 'Preview report');
    if (keep) assert.match(textOn(restored), /Office · 42 B.*KR-7F3K2Q/);
    else assert.doesNotMatch(textOn(restored), /Office · 42 B|KR-7F3K2Q/);
    pressReport(restored, keep ? 'Retry phone upload' : 'Send report');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
    assert.equal(calls.at(-1)[3], keep ? 'KR-7F3K2Q' : '');
    assert.match(textOn(restored), /Report sent.*KR-123ABC/);
    assert.equal(textOn(restored).includes('KR-7F3K2Q'), keep);
  }
});

test('after phone failure a fresh preview needs a choice before linking the previous pairing', async () => {
  const { page, env, calls, store, reopen } = parityReport();
  const send = env.accountSession.submitReport;
  env.accountSession.submitReport = async () => { throw new kit.AccountError('network'); };
  all(page, 'Toggle')[1].onChange[0](true);
  await page.buildBundle();
  const original = page.builtReport();
  await page.submitBundle();
  assert.equal(page.computerReceipt(), 'KR-7F3K2Q');
  env.accountSession.submitReport = send;
  page.aboutToDisappear();
  replaceOffice(store, env);
  const restored = reopen();
  await restored.submitBundle();
  assert.equal(restored.phone, null);
  await restored.buildBundle();
  assert.equal(restored.builtReport(), original);
  assert.match(textOn(restored), /Office · 42 B/);
  assert.doesNotMatch(textOn(restored), /Repaired · 42 B|Include logs from Repaired|Retry phone upload/);
  assert.match(textOn(restored), /previous pairing with Office/);
  assert.match(textOn(restored), /KR-7F3K2Q/);
  await restored.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  pressReport(restored, 'Keep reference');
  assert.match(textOn(restored), /Retry phone upload/);
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  assert.equal(restored.submitted, null);
  restored.aboutToDisappear();
  const kept = reopen();
  assert.match(textOn(kept), /Office · 42 B/);
  pressReport(kept, 'Retry phone upload');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(kept.submitted.id, 'KR-123ABC');
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
  assert.equal(calls.at(-1)[3], 'KR-7F3K2Q');
});

test('a receipt arriving across a lock can be detached without contacting the new pairing', async () => {
  const { page, store, env, calls, reopen } = parityReport();
  const send = store.submitHostProblemReport;
  store.submitHostProblemReport = async (...args) => {
    const result = await send(...args);
    env.securityLock.lockCount++;
    return result;
  };
  page.includeComputer = true;
  await page.buildBundle();
  await page.submitBundle();
  assert.equal(page.phone, null);
  page.aboutToDisappear();
  replaceOffice(store, env);
  const restored = reopen();
  restored.strings = { language: 'zh-CN' };
  await restored.buildBundle();
  assert.match(textOn(restored), /Office · 42 B/);
  assert.match(textOn(restored), /这份日志来自上一次配对的 Office/);
  assert.doesNotMatch(textOn(restored), /重试发送手机包/);
  pressReport(restored, '取消关联');
  assert.equal(restored.computerReceipt(), '');
  assert.equal(restored.includeComputer, false);
  assert.equal(restored.builtReport(), null);
  assert.doesNotMatch(textOn(restored), /KR-7F3K2Q/);
  await restored.buildBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  await restored.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
  assert.equal(calls.at(-1)[3], '');
});

test('a late computer receipt keeps its original bundle even if the route is covered during pairing', async () => {
  for (const earlyReturn of [false, true]) {
    const { page, store, env, calls, reopen } = parityReport();
    const answer = Promise.withResolvers();
    const submit = store.submitHostProblemReport;
    store.submitHostProblemReport = async (...args) => {
      const result = await submit(...args);
      await answer.promise;
      return result;
    };
    page.includeComputer = true;
    await page.buildBundle();
    const pending = page.submitBundle();
    page.aboutToDisappear();
    replaceOffice(store, env);
    const returned = earlyReturn ? reopen() : undefined;
    answer.resolve();
    await pending;
    const restored = returned ?? reopen();
    await restored.buildBundle();
    assert.match(textOn(restored), /previous pairing with Office/);
    assert.match(textOn(restored), /Office · 42 B.*KR-7F3K2Q/);
    pressReport(restored, 'Keep reference');
    replaceOffice(store, env);
    await restored.submitBundle();
    await restored.buildBundle();
    assert.match(textOn(restored), /Keep reference/);
    await restored.submitBundle();
    assert.deepEqual(calls.map(call => call[0]), ['build', 'host']);
  }
});

test('a rename within the same pairing keeps the name recorded at build time without a pairing warning', async () => {
  const { page, store, env, calls } = parityReport();
  const send = env.accountSession.submitReport;
  page.includeComputer = true;
  await page.buildBundle();
  store.hosts[1].name = 'Renamed';
  env.accountSession.submitReport = async () => { throw new kit.AccountError('network'); };
  await page.submitBundle();
  env.accountSession.submitReport = send;
  assert.match(textOn(page), /Office · 42 B/);
  assert.doesNotMatch(textOn(page), /Renamed · 42 B|previous pairing|Keep reference/);
  await page.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
  assert.equal(calls.at(-1)[3], 'KR-7F3K2Q');
});

test('classic report retries keep the existing computer selection and upload flow', async () => {
  const { page, store, env, calls } = report('office');
  const send = env.accountSession.submitReport;
  await page.buildBundle();
  env.accountSession.submitReport = async () => { throw new kit.AccountError('network'); };
  await page.submitBundle();
  env.accountSession.submitReport = send;
  env.pairing += '-new';
  store.hosts[0].name = 'Renamed';
  assert.match(textOn(page), /Renamed · 42 B/);
  assert.doesNotMatch(textOn(page), /Keep reference|Remove reference/);
  await page.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build', 'host', 'phone']);
  assert.equal(calls.at(-1)[3], 'KR-7F3K2Q');
});

test('computer diagnostics are opt-in, invalidate both previews and clear when logs are removed', async () => {
  const { page, calls } = parityReport();
  const off = { titles: false, messages: false, verbose: false, dumps: false };
  const labels = /Session titles|Recent messages|Detailed records|Crash dumps/;
  assert.doesNotMatch(textOn(page), labels);
  all(page, 'Toggle')[1].onChange[0](true);
  assert.match(textOn(page), /Session titles.*Recent messages.*Detailed records.*Crash dumps/s);
  assert.deepEqual(page.selectedExtras(), off);
  await page.buildBundle();
  assert.deepEqual(calls[0][4], off);
  for (const [index, key] of Object.keys(off).entries()) {
    all(page, 'Toggle')[index + 2].onChange[0](true);
    assert.equal(page.phone, null);
    assert.equal(page.builtReport(), null);
    await page.buildBundle();
    assert.deepEqual(calls.at(-1)[4], { ...off, [key]: true });
    all(page, 'Toggle')[index + 2].onChange[0](false);
    assert.equal(page.phone, null);
    assert.equal(page.builtReport(), null);
    await page.buildBundle();
    assert.deepEqual(calls.at(-1)[4], off);
  }
  all(page, 'Toggle')[5].onChange[0](true);
  all(page, 'Toggle')[1].onChange[0](false);
  assert.doesNotMatch(textOn(page), labels);
  all(page, 'Toggle')[1].onChange[0](true);
  assert.deepEqual(page.selectedExtras(), off);
});

test('computer diagnostics stay with their pairing through a failed preview, retry and route restore', async () => {
  const { page, calls, store, env, reopen } = parityReport();
  all(page, 'Toggle')[1].onChange[0](true);
  const messages = all(page, 'Toggle')[3];
  assert.ok(messages);
  messages.onChange[0](true);
  const build = store.buildHostProblemReport;
  store.buildHostProblemReport = async () => { throw new Error('offline'); };
  await page.buildBundle();
  assert.equal(page.phone, null);
  store.buildHostProblemReport = build;
  page.aboutToDisappear();
  const restored = reopen();
  await restored.buildBundle();
  assert.deepEqual(calls[0][4], { titles: false, messages: true, verbose: false, dumps: false });
  replaceOffice(store, env);
  await restored.submitBundle();
  assert.deepEqual(calls.map(call => call[0]), ['build']);
  await restored.buildBundle();
  assert.deepEqual(calls[1][4], { titles: false, messages: false, verbose: false, dumps: false });
  all(restored, 'Toggle')[5].onChange[0](true);
  await restored.buildBundle();
  assert.deepEqual(calls[2][4], { titles: false, messages: false, verbose: false, dumps: true });
});

test('separate log windows drive the phone filter and computer request, stay on the route and invalidate preview', async () => {
  const { page, calls, store, reopen } = parityReport();
  const owner = { scope: 'official', generation: 3 };
  store.phoneReportLog.record(owner, 'connected', Date.now() - 3 * 3600000);
  store.phoneReportLog.record(owner, 'disconnected', Date.now() - 30000);
  assert.match(textOn(page), /Phone log time range/);
  assert.doesNotMatch(textOn(page), /Computer log time range/);
  all(page, 'Toggle')[1].onChange[0](true);
  assert.match(textOn(page), /Computer log time range/);
  assert.equal(page.rangeKind, 'today');
  pressReport(page, 'Last 2 days');
  controls(page).filter(c => c.label === 'Last hour')[1].press();
  assert.equal(page.rangeKind, 'hour');
  assert.deepEqual(calls, []);
  await page.buildBundle();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 4), ['build', 'office', 'Handwritten', { kind: 'hour' }]);
  assert.deepEqual(calls[0][4], { titles: false, messages: false, verbose: false, dumps: false });
  assert.match(page.phone.log, /connection connected/);
  assert.match(page.phone.log, /disconnected/);
  assert.match(textOn(page), /Phone log time range · Last 2 days[\s\S]*Computer log time range · Last hour/);
  page.aboutToDisappear();
  const restored = reopen();
  assert.match(textOn(restored), /Phone log time range · Last 2 days/);
  pressReport(restored, 'Last hour');
  assert.equal(restored.phone, null);
  await restored.buildBundle();
  assert.doesNotMatch(restored.phone.log, /connection connected/);
  assert.match(restored.phone.log, /disconnected/);
  assert.deepEqual(calls.map(call => call[0]), ['build', 'build']);
});

test('only enabled log sources offer a window and recorded spans stay exact for the computer', async () => {
  const { HostReportPage, store, calls } = parityReport();
  const from = Date.now() - 120000;
  const page = open(HostReportPage, {
    store, palette: {}, strings: { language: 'zh-CN' }, description: 'Problem',
    hostId: 'studio', recordedFrom: from, recordedTo: from + 60000,
  });
  assert.equal(page.includeComputer, false);
  assert.match(textOn(page), /手机日志时段 · 已录制时段/);
  const toggles = all(page, 'Toggle');
  toggles[0].onChange[0](false);
  toggles[1].onChange[0](true);
  assert.doesNotMatch(textOn(page), /手机日志时段/);
  assert.match(textOn(page), /电脑日志时段 · 已录制时段/);
  await page.buildBundle();
  assert.deepEqual(calls[0][3], { kind: 'span', from, to: from + 60000 });
  assert.equal(page.phone.log, '');
  assert.equal(calls.length, 1);
});

test('unavailable log sources and private servers never offer a computer draft', async () => {
  const { page, store, env, calls } = parityReport();
  store.isHostConnected = () => false;
  assert.doesNotMatch(textOn(page), /Draft with|Computer log time range/);
  store.isHostConnected = () => true;
  env.policy.isPrivateInstance = true;
  assert.doesNotMatch(textOn(page), /Choose a computer|Draft with|Computer log time range/);
  await page.draft();
  await page.buildBundle();
  await page.submitBundle();
  assert.deepEqual(calls, []);
  assert.ok(page.phone);
});

test('uncertain receipt explains withdrawal and where to stop AI', () => {
  assert.match(words.phoneReportWords('en').uncertain, /does not withdraw.*stop AI/);
  assert.match(words.phoneReportWords('zh').uncertain, /取消勾选不会撤回.*停止 AI/);
});

test('the new report preview asks separately for each submission and forgets the choice on return', async () => {
  const { page, env, reopen } = parityReport();
  env.accountSession.supportsReportAssistant = async () => true;
  const sent = [];
  env.accountSession.submitReport = async (_phone, _version, _receipt, current, consent, id) => {
    assert.ok(current());
    sent.push({ consent, id });
    throw new kit.AccountError('invalid_request');
  };
  const toggle = screen => all(screen, 'Toggle').find(item =>
    item.accessibilityText?.[0] === words.phoneReportWords('en').assistant);
  await page.buildBundle();
  assert.equal(page.assistantConsent, false);
  toggle(page).onChange[0](true);
  await page.submitBundle();
  page.aboutToDisappear();
  const next = reopen();
  await Promise.resolve();
  assert.ok(toggle(next));
  assert.equal(next.assistantConsent, false);
  await next.submitBundle();
  assert.deepEqual(sent.map(item => item.consent), [true, false]);
  assert.ok(sent[0].id && sent[1].id && sent[0].id !== sent[1].id);
});
