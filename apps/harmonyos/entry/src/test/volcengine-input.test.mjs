import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { VoiceInputController } from '../main/ets/state/VoiceInputController.ts';
import { voiceFailure, voiceText } from '../main/ets/yuyu/YuyuVoiceText.ts';
import * as kit from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { launch } from './external-arrival.mjs';

const secret = 'fake-voice-canary-Q4TR9';
const spoken = 'dictation-canary-7359';
const key = { legacy: false, apiKey: ' ' + secret, resourceId: '', appId: '', accessToken: 'obsolete' };
const grant = (auth = key) => ({ auth, polish: kit.defaultPolish(), consent: true });
const account = id => ({ status: 'signedIn', reading: { account: { id } } });

test('the microphone permission explains both local and Volcengine recognition', () => {
  for (const locale of ['base', 'en_US', 'zh_CN']) {
    const path = new URL(`../main/resources/${locale}/element/voice.json`, import.meta.url);
    const reason = JSON.parse(readFileSync(path, 'utf8')).string.find(s => s.name === 'microphone_permission_reason').value;
    assert.match(reason, locale === 'zh_CN' ? /系统识别.*本机.*启用火山引擎.*录音.*发给火山引擎/ :
      /system recognition.*on this device.*enable Volcengine.*audio.*sent to Volcengine/i);
  }
});

function vaultFixture() {
  const out = [];
  const data = { row: null };
  const asset = {
    Tag: { ALIAS: 1, SECRET: 2, RETURN_TYPE: 3, ACCESSIBILITY: 4, SYNC_TYPE: 5, WRAP_TYPE: 6, CONFLICT_RESOLUTION: 7 },
    Accessibility: { DEVICE_UNLOCKED: 2 }, SyncType: { NEVER: 0 }, WrapType: { NEVER: 0 },
    ConflictResolution: { OVERWRITE: 1 }, ErrorCode: { NOT_FOUND: 404 }, ReturnType: { ALL: 1 },
    querySync() {
      if (data.readError) throw new Error(secret);
      if (!data.row) throw { code: 404 };
      return [data.row];
    },
    addSync(row) {
      if (data.writeError) throw new Error(secret);
      data.row = row;
    },
    removeSync() {
      if (data.removeError) throw new Error(secret);
      data.row = null;
    },
  };
  const restart = () => load('state/VoiceVault.ets', {
    ...kit, asset, AppStorage: { setOrCreate: (name, value) => {
      out.push([name, value]);
      if (name === 'voice.ownerRevision') data.onRevision?.();
    } },
  }).voiceVault;
  const vault = restart();
  vault.bind('official', account('alice'));
  return { vault, data, out, restart };
}

test('a company change interrupts before revoking the engine, even for a refreshed profile', () => {
  const scope = 'inst_0123456789abcdef01234567';
  for (const [server, next] of [[scope, account('bob')], [scope, { status: 'signedOut' }],
    ['official', { status: 'loading' }], ['official', account('alice')]]) {
    const { vault } = vaultFixture();
    vault.bind(scope, account('alice'));
    const events = [];
    vault.watch(() => events.push('revoked'));
    const stop = vault.watchAccount((owner) => events.push(owner));
    vault.bind(scope, { status: 'loading' });
    vault.bind(scope, account('alice'));
    assert.deepEqual(events, []);
    vault.willBind(server, next);
    assert.deepEqual(events, [kit.newSessionDraftKey(scope, 'alice')]);
    vault.bind(server, next);
    assert.equal(events.filter(event => event !== 'revoked').length, 1);
    stop();
  }
});

test('losing the active server also stops speech while the server list needs recovery', () => {
  const { vault } = vaultFixture();
  const events = [];
  vault.watchAccount(owner => events.push(owner));
  vault.bind(kit.RECOVERY_INSTANCE_ID, { status: 'signedOut' });
  assert.deepEqual(events, [kit.newSessionDraftKey('official', 'alice')]);
});

for (const [event, state] of [['profile change', account('bob')], ['sign out', { status: 'signedOut' }]]) {
  test('personal dictation is recovered before publishing a ' + event + ' with teams off', () => {
    const { vault } = vaultFixture();
    vault.bind('', account('alice'));
    const events = [];
    let publish;
    const { ability } = launch({}, {
      TEAM_INSTANCES: false, voiceVault: vault, accountScopeKey: () => '',
      accountAvatarStore: { ensureStorageInitialized() {}, onAccountState() {} },
      observeCardAccount() {},
      observeAccountState(after, before) {
        publish = state => { before(state); events.push('published'); after(state); };
      },
    });
    ability.onCreate({});
    vault.watch(() => events.push('revoked'));
    vault.watchAccount(owner => events.push(owner));
    publish(state);
    assert.deepEqual(events, [kit.newSessionDraftKey('official', 'alice'), 'published', 'revoked']);
  });
}

test('personal dictation and credentials are untouched by a same-account refresh', () => {
  for (const scope of ['', 'official']) {
    const { vault } = vaultFixture();
    vault.bind(scope, account('alice'));
    vault.save(grant(), true);
    const before = vault.revision;
    const events = [];
    vault.watch(() => events.push('revoked'));
    vault.watchAccount(owner => events.push(owner));
    vault.bind(scope, { status: 'loading' });
    vault.bind(scope, { ...account('alice'), busy: true });
    vault.bind(scope, account('alice'));
    assert.deepEqual(events, []);
    assert.equal(vault.revision, before);
    assert.equal(vault.load().selected, true);
    vault.bind(scope, account('bob'));
    assert.deepEqual(events, [kit.newSessionDraftKey('official', 'alice'), 'revoked']);
  }
});

test('the first personal sign-in never offers to restore guest dictation', () => {
  const { restart } = vaultFixture();
  const vault = restart();
  const interrupted = [];
  vault.watchAccount(owner => interrupted.push(owner));
  vault.bind('', { status: 'signedOut' });
  vault.bind('', { status: 'signingIn' });
  vault.bind('', account('alice'));
  assert.deepEqual(interrupted, []);
});

test('the unlocked, device-only asset keeps the selected login and consent, never UI storage', () => {
  const { vault, data, out } = vaultFixture();
  assert.equal(vault.load(), null);
  assert.throws(() => vault.save({ ...grant(), consent: false }, true), /consent/);
  assert.equal(data.row, null);
  vault.save(grant(), true);
  assert.deepEqual([4, 5, 6, 7].map(k => data.row.get(k)), [2, 0, 0, 1]);
  assert.equal(vault.load().auth.apiKey, secret);
  assert.equal(vault.load().auth.accessToken, '');
  assert.equal(vault.load().consent, true);
  assert.throws(() => vault.save(grant({ ...key, apiKey: 'key\r\nX-Test: value' }), true));
  assert.equal(vault.load().auth.apiKey, secret);
  vault.save(grant({ ...key, legacy: true, appId: 'app' }), true);
  assert.equal(vault.load().auth.apiKey, '');
  assert.equal(JSON.stringify(out).includes(secret), false);
  vault.clear();
  assert.equal(vault.load(), null);
});

test('sign-out, revocation, a new account and a new server stop use and delete the entire record', () => {
  for (const [scope, next] of [['official', { status: 'signedOut' }],
    ['official', { status: 'signedOut', error: 'expired' }], ['official', account('bob')], ['other', account('alice')]]) {
    const { vault, data } = vaultFixture();
    vault.save(grant(), true);
    const old = data.row;
    let cancelled = 0;
    vault.watch(() => cancelled++);
    vault.bind('official', account('alice'));
    assert.equal(cancelled, 0);
    vault.bind(scope, next);
    assert.equal(cancelled, 1);
    assert.equal(data.row, null);
    assert.equal(vault.load(), null);
    data.row = old;
    assert.equal(vault.load(), null);
  }
});

test('a page reloading on account change sees the completed removal, never a transient storage error', () => {
  const { vault, data } = vaultFixture();
  vault.save(grant(), true);
  let state;
  data.onRevision = () => { state = vault.load(); };
  vault.bind('official', account('bob'));
  assert.equal(state, null);
});

test('a broken asset or failed write is not missing, and failed removal blocks reuse', () => {
  const { vault, data } = vaultFixture();
  vault.save(grant(), true);
  const saved = data.row;
  data.row = new Map([[2, kit.utf8Encode('broken ' + secret)]]);
  assert.throws(() => vault.load(), error => !error.stack.includes(secret));
  data.row = saved;
  data.writeError = true;
  assert.throws(() => vault.save(grant(), true), /storage/);
  assert.equal(data.row, saved);
  data.writeError = false;
  data.removeError = true;
  assert.throws(() => vault.clear(), /storage/);
  assert.throws(() => vault.bind('official', account('bob')), /storage/);
  assert.equal(vault.load(), null);
  data.removeError = false;
  vault.clear();
  assert.equal(vault.load(), null);
});

test('a failed removal stays cleared across restarts until deletion succeeds', () => {
  const { vault, data, out, restart } = vaultFixture();
  vault.save(grant(), true);
  data.removeError = true;
  assert.throws(() => vault.clear(), /storage/);
  const marker = data.row;
  assert.equal(kit.utf8Decode(marker.get(2)), 'pending-removal');
  const blocked = restart();
  assert.throws(() => blocked.bind('official', account('alice')), /storage/);
  assert.equal(blocked.load(), null);
  assert.ok(blocked.needsRemoval);
  assert.equal(out.findLast(([key]) => key === 'voice.volcengine')[1], false);
  assert.equal(data.row, marker);
  data.removeError = false;
  const recovered = restart();
  recovered.bind('official', account('alice'));
  assert.equal(data.row, null);
  assert.equal(recovered.load(), null);
  assert.equal(recovered.needsRemoval, false);
});

const settle = () => new Promise(resolve => setImmediate(resolve));

async function recording(t, options = {}) {
  const { vault, out } = vaultFixture();
  vault.save(grant(), true);
  const events = [], frames = [], replies = [], waiters = [];
  const policy = { allowOfficialAccount: true };
  const draft = { target: 'one', text: 'ab', caret: 1 };
  let interrupt, read, started = 0, connections = 0, stopped = 0, closed = 0, locked = false;
  function push(value) {
    if (waiters.length) waiters.shift()(value);
    else replies.push(value);
  }
  class FakeSocket {
    async connect(auth, check) {
      assert.equal(check(), true);
      assert.equal(auth.apiKey, secret);
      connections++;
      await options.connect;
    }
    async read() {
      const next = replies.length ? replies.shift() : await new Promise(resolve => waiters.push(resolve));
      if (next instanceof Error) throw next;
      return next;
    }
    async send(data, check) {
      assert.ok(check());
      const frame = Buffer.from(data);
      frames.push({ sequence: frame.readInt32BE(4), body: gunzipSync(frame.subarray(12)) });
    }
    close() { closed++; push(new Error(secret)); }
  }
  const audio = {
    AudioSamplingRate: { SAMPLE_RATE_16000: 16000 }, AudioChannel: { CHANNEL_1: 1 },
    AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 's16le' }, AudioEncodingType: { ENCODING_TYPE_RAW: 'raw' },
    SourceType: { SOURCE_TYPE_MIC: 'mic' },
    async createAudioCapturer({ streamInfo, capturerInfo }) {
      assert.deepEqual(streamInfo, { samplingRate: 16000, channels: 1, sampleFormat: 's16le', encodingType: 'raw' });
      assert.equal(capturerInfo.source, 'mic');
      await options.capture;
      return {
        on(name, cb) { if (name === 'readData') read = cb; if (name === 'audioInterrupt') interrupt = cb; }, off() {},
        async start() { started++; }, async stop() { stopped++; }, async release() {},
      };
    },
  };
  const service = load('state/VolcengineVoiceInput.ets', {
    ...kit, audio, voiceVault: vault, HarmonyAsrSocket: FakeSocket, DEMO_LAUNCH_KEY: 'demo', AppStorage: { get: () => '' },
    instanceStore: { activePolicy: () => policy },
    HarmonyChannelCompression: class {
      async deflate(data) { if (data.length === 6400) await options.compress; return gzipSync(data); }
      async inflate(data) { return gunzipSync(data); }
    },
    hilog: { warn: (...args) => out.push(args), info: (...args) => out.push(args), error: (...args) => out.push(args) },
  });
  const record = vault.load();
  record.consent = options.consent ?? true;
  if (options.private) policy.isPrivateInstance = true;
  const engine = new service.VolcengineVoiceInput(record, vault.revision, options.test ?? false);
  const controller = new VoiceInputController({
    supported: true, request: async () => true, create: async () => engine,
    draft: () => ({ ...draft }), canCapture: () => !locked,
    interrupted: options.interrupted,
    insert: text => events.push(text),
    changed: () => { if (controller.phase === 'failed') events.push(controller.failure); },
  });
  t.after(vault.watchAccount(owner => controller.accountChanged(owner)));
  t.after(() => controller.cancel());
  await controller.start();
  await settle();
  return {
    controller, frames, events, draft, vault, out,
    state: () => ({ connections, started, stopped, closed }),
    interrupt: () => interrupt(),
    lock: () => { locked = true; },
    pcm: data => read?.(data.buffer),
    disconnect: () => push(new Error(secret + spoken)),
    reply(json, final = false, binaryError = 0) {
      const body = gzipSync(Buffer.from(binaryError ? json : JSON.stringify(json)));
      const frame = Buffer.alloc(12 + body.length);
      frame.writeInt32BE(binaryError ? 0x11f01100 : final ? 0x11931100 : 0x11911100);
      frame.writeInt32BE(binaryError || (final ? -2 : 2), 4);
      frame.writeInt32BE(body.length, 8);
      body.copy(frame, 12);
      push(frame);
    },
  };
}

test('no consent or private server means no connection, no microphone, no audio', async t => {
  for (const options of [{ consent: false }, { private: true }]) {
    const r = await recording(t, options);
    assert.equal(r.state().connections, 0);
    assert.equal(r.state().started, 0);
    assert.equal(r.frames.length, 0);
  }
});

test('switching to a company server closes cloud capture before sending queued audio and keeps only the last text', async t => {
  const kept = [];
  const pending = Promise.withResolvers();
  const r = await recording(t, { compress: pending.promise,
    interrupted: (draft, text, owner) => kept.push([draft.target, text, owner]) });
  r.reply({ result: { text: 'first' } });
  r.reply({ result: { text: 'revision' } });
  r.pcm(new Uint8Array(6400));
  await settle();
  r.vault.bind('inst_0123456789abcdef01234567', { status: 'loading' });
  assert.equal(r.controller.active, false);
  pending.resolve();
  r.reply({ result: { text: 'late' } }, true);
  await settle();
  assert.deepEqual(kept, [['one', 'arevisionb', kit.newSessionDraftKey('official', 'alice')]]);
  assert.deepEqual(r.frames.map(f => f.sequence), [1]);
  assert.deepEqual(r.state(), { started: 1, stopped: 1, connections: 1, closed: 1 });
  assert.deepEqual(r.events, []);
});

test('flush a partial read once, use only the final revision, and ignore text after isFinal', async t => {
  const r = await recording(t);
  const pcm = Uint8Array.from({ length: 12904 }, (_, i) => i);
  r.pcm(pcm.slice(0, 3000));
  r.pcm(pcm.slice(3000));
  r.reply({ result: { text: 'hello' } });
  r.reply({ result: { text: 'hello world' } });
  await settle();
  r.controller.finish();
  r.controller.finish();
  await settle();
  assert.deepEqual(r.frames.map(f => f.sequence), [1, 2, 3, -4]);
  assert.deepEqual(r.frames.slice(1).map(f => f.body.length), [6400, 6400, 104]);
  assert.deepEqual(Buffer.concat(r.frames.slice(1).map(f => f.body)), Buffer.from(pcm));
  assert.deepEqual(r.events, []);
  r.reply({ result: [{ text: 'Hello, world!' }] }, true);
  r.reply({ result: { text: 'late' } }, true);
  await settle();
  assert.deepEqual(r.events, ['aHello, world!b']);
  assert.deepEqual(r.state(), { started: 1, stopped: 1, connections: 1, closed: 1 });
});

test('cancel, background, lock, session or owner change stop queued sends and discard late results', async t => {
  for (const stop of [
    r => r.controller.cancel(), r => r.controller.interrupt('background'), r => r.controller.interrupt('locked'),
    r => r.lock(), r => { r.draft.target = 'other'; }, r => r.vault.bind('official', account('bob')),
    r => r.vault.save(grant(), false),
    r => r.vault.clear(), r => r.vault.bind('official', { status: 'signedOut', error: 'expired' }),
  ]) {
    const pending = Promise.withResolvers();
    const r = await recording(t, { compress: pending.promise });
    r.reply({ result: { text: spoken } });
    r.pcm(new Uint8Array(6400));
    await settle();
    stop(r);
    r.pcm(new Uint8Array(12800));
    pending.resolve();
    r.reply({ result: { text: spoken } }, true);
    await settle();
    assert.deepEqual(r.frames.map(f => f.sequence), [1]);
    assert.equal(r.state().stopped, 1);
    assert.equal(r.state().closed, 1);
    assert.deepEqual(r.events, []);
  }
});

test('late socket and microphone creation never begin capturing', async t => {
  for (const stage of ['connect', 'capture']) {
    const pending = Promise.withResolvers();
    const r = await recording(t, { [stage]: pending.promise });
    r.controller.cancel();
    pending.resolve();
    await settle();
    assert.equal(r.state().started, 0);
    assert.equal(r.frames.length, stage === 'connect' ? 0 : 1);
  }
});

test('an error before close keeps the latest words before reporting the category, without raw errors', async t => {
  const { SettingsPage } = load('pages/SettingsPage.ets', {
    ...kit, getAppVersionName: () => '1', getAppVersionCode: () => 1, deviceInfo: {},
  });
  for (const [kind, code] of [['credentials', 403], ['network', 45000081], ['quota', 45000001], ['server', 55000031]]) {
    const r = await recording(t);
    r.reply({ result: { text: 'old' } });
    r.reply({ result: { text: spoken } });
    if (kind === 'quota') r.reply('quota exceeded for ' + secret, false, code);
    else r.reply({ status_code: code, message: secret + spoken }, true);
    r.disconnect();
    await settle();
    assert.deepEqual(r.events, ['a' + spoken + 'b', kind]);
    for (const lang of ['en', 'zh-CN']) {
      assert.equal(voiceFailure(lang, r.events[1]), voiceText(lang)[kind]);
      assert.ok(voiceFailure(lang, kind).includes(lang === 'en' ? 'Volcengine' : '火山引擎'));
    }
    const diagnostics = SettingsPage.struct.prototype.diagnosticsSummary.call({
      store: { hosts: [], draft: r.events[0] }, abi: () => 'arm64', account: account('alice'), relaySnapshot: {},
      appearanceKey: () => 'system', resolvedSelectedThemeName: () => 'default', voiceVault: r.vault,
    });
    const log = JSON.stringify([r.out, r.events.slice(1)]);
    const report = kit.makePhoneReport(diagnostics, log, []);
    for (const value of [secret, spoken]) {
      assert.equal(log.includes(value), false);
      assert.equal(diagnostics.includes(value), false);
      assert.equal(r.frames.some(frame => frame.body.includes(value)), false);
      assert.equal(Buffer.from(report.bytes).includes(value), false);
    }
  }
});

test('a missing last packet is a network failure even with a partial', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const r = await recording(t);
  r.reply({ result: { text: spoken } });
  await settle();
  r.controller.finish();
  t.mock.timers.tick(12000);
  assert.deepEqual(r.events, ['a' + spoken + 'b', 'network']);
});

test('test sends only a 600 ms sample and never treats a rejected sample as success', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const r = await recording(t, { test: true });
  for (let i = 0; i < 3; i++) { t.mock.timers.tick(200); await settle(); }
  assert.equal(r.state().started, 0);
  assert.deepEqual(r.frames.map(frame => frame.sequence), [1, 2, 3, 4, -5]);
  assert.equal(r.frames.at(-1).body.length, 0);
  r.reply({ code: 45000002, message: 'empty audio' }, true);
  await settle();
  assert.deepEqual(r.events, ['audio']);
});

test('no echoed credential reaches the draft', async t => {
  const r = await recording(t);
  r.reply({ result: { text: spoken + ' ' + secret } }, true);
  await settle();
  assert.ok(r.events[0].includes(spoken));
  assert.equal(r.events[0].includes(secret), false);
});

function settingsFixture() {
  const { vault, data, out } = vaultFixture();
  const alerts = [], probes = [];
  const security = { locked: false };
  const { VoiceSettings } = load('pages/VoiceSettings.ets', {
    ...kit, voiceText, voiceFailure, voiceVault: vault, allowsVolcengine: () => true,
    securityLock: { snapshot: () => security, lockCount: 0 }, emptySecuritySnapshot: () => security,
    HOST_FOREGROUND_KEY: 'foreground', APP_INACTIVE_PRIVACY_KEY: 'inactive', SECURITY_LOCK_STATE_KEY: 'lock',
    AppStorage: { get: key => ({ foreground: true, inactive: false, lock: security })[key] },
    VolcengineVoiceInput: class {
      constructor(grant, revision, test) {
        assert.equal(grant.consent, true);
        assert.equal(revision, vault.revision);
        assert.equal(test, true);
      }
      start(listener) { probes.push(listener); }
      cancel() {}
    },
  });
  const page = Object.assign(new VoiceSettings.struct(), {
    language: 'en', palette: {}, getUIContext: () => ({ showAlertDialog: options => alerts.push(options) }),
  });
  page.aboutToAppear();
  page.apiKey = secret;
  return { page, vault, data, out, alerts, probes, security };
}

test('declining, closing or changing owner while consent is visible cannot activate or send', () => {
  for (const testing of [false, true]) {
    for (const action of ['decline', 'close', 'lock', 'switch']) {
      const { page, vault, alerts, probes, security } = settingsFixture();
      page.submit(testing);
      assert.equal(probes.length, 0);
      assert.equal(vault.load(), null);
      assert.match(alerts[0].message, /Volcengine/);
      if (action === 'decline') alerts[0].primaryButton.action();
      if (action === 'close') page.aboutToDisappear();
      if (action === 'lock') security.locked = true;
      if (action === 'switch') vault.bind('official', account('bob'));
      alerts[0].secondaryButton.action();
      assert.equal(probes.length, 0);
      assert.equal(vault.load(), null);
    }
  }
});

test('a test needs consent, does not save, and late results after closing are ignored', () => {
  const { page, vault, alerts, probes } = settingsFixture();
  page.submit(true);
  alerts[0].secondaryButton.action();
  assert.equal(probes.length, 1);
  assert.equal(vault.load(), null);
  page.aboutToDisappear();
  probes[0].complete();
  assert.equal(page.apiKey, '');
  assert.equal(page.feedback(), '');
});

test('activation masks credentials and failed removal stays visible until retry', () => {
  const { page, vault, alerts, data, out } = settingsFixture();
  page.submit(false);
  alerts[0].secondaryButton.action();
  assert.equal(vault.load().selected, true);
  assert.equal(page.apiKey, '');
  assert.equal(page.maskedKey, kit.maskVoiceSecret(secret));
  assert.equal(JSON.stringify(out).includes(secret), false);
  page.useSystem();
  assert.equal(vault.load().selected, false);
  assert.equal(vault.load().consent, true);
  data.removeError = true;
  page.confirmClear();
  alerts.at(-1).secondaryButton.action();
  assert.equal(page.feedback(), voiceText('en').clearError);
  data.removeError = false;
  page.confirmClear();
  alerts.at(-1).secondaryButton.action();
  assert.equal(vault.load(), null);
  assert.equal(page.maskedKey, '');
});

test('a failed marker write never claims removal or deletes the saved record', () => {
  const { page, vault, alerts, data } = settingsFixture();
  vault.save(grant(), true);
  const saved = data.row;
  data.writeError = true;
  page.confirmClear();
  alerts.at(-1).secondaryButton.action();
  assert.equal(data.row, saved);
  assert.equal(page.feedback(), voiceText('en').clearError);
  assert.doesNotMatch(page.feedback(), /disabled/i);
  assert.doesNotMatch(voiceText('zh').clearError, /已停用/);
  data.writeError = false;
  page.confirmClear();
  alerts.at(-1).secondaryButton.action();
  assert.equal(data.row, null);
  assert.equal(page.feedback(), voiceText('en').cleared);
});

test('only fresh credentials and consent can replace a pending removal', () => {
  const { page, vault, alerts, data } = settingsFixture();
  vault.save(grant(), true);
  data.removeError = true;
  page.confirmClear();
  alerts.at(-1).secondaryButton.action();
  const marker = data.row;
  page.useCloud();
  assert.equal(page.editing, true);
  assert.equal(page.maskedKey, '');
  page.submit(false);
  assert.equal(page.feedback(), voiceText('en').invalid);
  page.apiKey = 'replacement-key';
  page.submit(false);
  assert.equal(alerts.at(-1).title, voiceText('en').consentTitle);
  alerts.at(-1).primaryButton.action();
  assert.equal(data.row, marker);
  page.submit(false);
  data.writeError = true;
  alerts.at(-1).secondaryButton.action();
  assert.equal(data.row, marker);
  assert.equal(vault.load(), null);
  data.writeError = false;
  page.submit(false);
  alerts.at(-1).secondaryButton.action();
  assert.equal(vault.load().auth.apiKey, 'replacement-key');
  assert.equal(vault.needsRemoval, false);
  assert.equal(vault.load().selected, true);
});

test('an offline foreground check cannot confirm the old profile or discard its speech', async () => {
  for (const online of [false, true]) {
    const { vault } = vaultFixture();
    const session = { state: account('alice'), setForeground() {} };
    const saved = [];
    vault.bind('', session.state);
    vault.suspend(owner => saved.push(owner));
    const { ability } = launch({}, {
      accountSession: session, voiceVault: vault, securityLock: { onForeground() {} },
      notificationController: { refreshPermission() {} }, instanceStore: { refreshPolicy() {} },
      inlineMathStore: { retryRetainedFailures() {} },
      setTeamsInFront() {}, relayRegions: { setForeground() {} },
      refreshAccount: async () => {
        // A failed check republishes the cached reading even when its error is hidden.
        session.state = online ? account('alice') : { ...session.state, busy: false };
        vault.bind('', session.state);
      },
    });
    ability.syncNetwork = () => {};
    ability.syncSystemReduceMotion = () => {};
    ability.onForeground();
    await new Promise(resolve => setImmediate(resolve));
    vault.bind('', account('bob'));
    assert.deepEqual(saved, online ? [] : [kit.newSessionDraftKey('official', 'alice')]);
  }
});

test('an incoming call preserves the latest cloud revision without sending or accepting a late final', async t => {
  const saved = [];
  const r = await recording(t, { interrupted: (draft, text) => saved.push([draft.target, text]) });
  r.reply({ result: { text: 'one' } });
  r.reply({ result: { text: 'one two' } });
  await settle();
  r.interrupt();
  r.reply({ result: { text: 'late' } }, true);
  await settle();
  assert.deepEqual(saved, [['one', 'aone twob']]);
  assert.deepEqual(r.events, []);
  assert.equal(r.state().stopped, 1);
});
