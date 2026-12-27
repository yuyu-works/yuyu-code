// Integration and unit tests for HarmonyOS remote discovery approval:
// - LiveSessions & HostSessions wire RPCs and remote.discovery events
// - AppStore connect fetch, live event sync, multi-host batching, disconnect cleanup, answer dispatch
// - SecurityLockModel approvalAuthDecision gating rules
// - ArkUI static contract checks (global sheet mounting, TurnDots without LoadingProgress, strings)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { all, controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import { effectiveAppLanguageTag } from '../main/ets/state/LanguagePreferenceSync.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { approvalAuthDecision, isAuthUnavailable } from '../main/ets/state/SecurityLockModel.ts';
import {
  pairFailConfirmationDetailText,
  pairFailConfirmationTitleText,
  pairFailGenericTagText,
} from '../main/ets/yuyu/YuyuPairingText.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';

const testDir = dirname(fileURLToPath(import.meta.url));
const pairVectors = JSON.parse(
  readFileSync(resolve(testDir, '../../../yuyu_kit/src/test/vectors/pair-code-vectors.json'), 'utf8'),
);

const readMain = (relPath) => readFileSync(new URL(`../main/${relPath}`, import.meta.url), 'utf8');

async function until(predicate) {
  for (let i = 0; i < 1000; i++) {
    if (predicate()) return;
    await delay(1);
  }
  assert.fail('Pairing requests did not settle');
}

function confirmEvent(requestId, overrides = {}) {
  const now = Date.now();
  return {
    requestId,
    request: {
      state: 'confirm',
      device: {
        name: overrides.deviceName ?? 'iPhone 16 Pro',
        model: 'iPhone17,1',
        kind: 'ios',
        platform: 'iOS 18.4',
        known: overrides.known ?? false,
      },
      code: overrides.code ?? '654321',
      startedAt: overrides.startedAt ?? now - 1000,
      expiresAt: overrides.expiresAt ?? now + 120_000,
      deviceConfirmed: overrides.deviceConfirmed ?? false,
      ...(overrides.transcript !== undefined ? { transcript: overrides.transcript } : {}),
      ...(overrides.group !== undefined ? { group: overrides.group } : {}),
    },
  };
}

test('LiveSessions and HostSessions encode RPCs and decode remote.discovery events', async () => {
  const wire = new LiveSessions('host-1', 'MacBook Pro');
  const pendingReq = wire.pendingDiscovery();
  assert.equal(pendingReq.method, 'remote.pendingDiscovery');
  assert.equal(pendingReq.params, null);

  const answerReq = wire.answerDiscovery(42, true, '  Alice Pad  ');
  assert.equal(answerReq.method, 'remote.answerDiscovery');
  assert.deepEqual(answerReq.params, { requestId: 42, add: true, name: 'Alice Pad' });

  const sent = [];
  const published = [];
  const client = new HostSessions(
    'host-1',
    'MacBook Pro',
    async (raw) => {
      const msg = JSON.parse(raw);
      sent.push(msg);
      if (msg.method === 'remote.pendingDiscovery') {
        client.receive({ type: 'response', id: msg.id, result: confirmEvent(12, { deviceConfirmed: true }) });
      } else if (msg.method === 'remote.answerDiscovery') {
        client.receive({ type: 'response', id: msg.id, result: msg.params.add ? null : 'gone' });
      }
    },
    (update) => {
      published.push(update);
    },
  );

  const pending = await client.pendingDiscovery();
  assert.equal(pending.requestId, 12);
  assert.equal(pending.request.state, 'confirm');
  assert.equal(pending.request.deviceConfirmed, true);

  assert.equal(await client.answerDiscovery(12, true, 'Alice Pad'), 'counted');
  assert.equal(await client.answerDiscovery(12, false, 'Alice Pad'), 'gone');

  // Direct and wrapped remote.discovery events publish immediately.
  client.receive({ type: 'remote.discovery', event: confirmEvent(15, { code: '112233' }) });
  client.receive({
    type: 'event',
    event: {
      type: 'remote.discovery',
      event: { requestId: 15, request: { state: 'closed', reason: 'cancelled' } },
    },
  });
  // Malformed discovery payload does not crash or emit a discoveryEvent.
  client.receive({ type: 'remote.discovery', event: { requestId: 0, request: { state: 'confirm' } } });

  const discoveryUpdates = published.filter((u) => u.discoveryEvent !== undefined);
  assert.equal(discoveryUpdates.length, 2);
  assert.equal(discoveryUpdates[0].discoveryEvent.requestId, 15);
  assert.equal(discoveryUpdates[0].discoveryEvent.request.state, 'confirm');
  assert.equal(discoveryUpdates[1].discoveryEvent.request.state, 'closed');
  assert.equal(discoveryUpdates[1].discoveryEvent.request.reason, 'cancelled');
  client.close();
});

test('AppStore wires pendingDiscovery on connect, live events, PairGroup batching, answer, and disconnect', async (t) => {
  const source = stripTypeScriptTypes(
    readMain('ets/state/AppStore.ets').replace(/^@Observed\r?\n/gm, ''),
  )
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');

  const Store = new Function(
    ...Object.keys(kit),
    'securityLock',
    'HostCallError',
    'HostSessions',
    'normalizeLoadedDraft',
    'effectiveAppLanguageTag',
    'rpcFailureWords',
    'SessionSendCoordinator',
    'accountSession',
    'relayRegions',
    'refreshAccountComputers',
    'refreshOwnRelayComputers',
    'ownRelayDiscoveryStore',
    'deviceInfo',
    'i18n',
    ...Object.keys(drafts),
    'PreferencesDraftStorage',
    source + '\nreturn AppStore;',
  )(
    ...Object.values(kit),
    { isLocked: false },
    HostCallError,
    HostSessions,
    normalizeLoadedDraft,
    effectiveAppLanguageTag,
    rpcFailureWords,
    SessionSendCoordinator,
    { state: { status: 'signedIn', reading: { account: { id: 'acct-1' } } }, relayToken: async () => null },
    {
      relayOn: false,
      signedList: () => null,
      preferredRegions: () => [],
      regionName: () => null,
      registerOwnRelays: async () => {},
      failed: () => {},
    },
    async () => {},
    async () => {},
    {
      saveLink: async () => ({ ok: false, error: 'invalid_link' }),
      clearLink: async () => {},
      getSummary: () => ({ configured: false, url: '', label: '', pin: '', pinned: false, keyTail: '' }),
    },
    { marketName: 'Test Phone', osFullName: 'HarmonyOS' },
    { System: { getSystemLanguage: () => 'en' } },
    ...Object.values(drafts),
    class { read() { return ''; } async write() {} },
  );

  const store = new Store();
  t.after(() => store.closeConnections());

  const vec = pairVectors.group[0];
  const order = vec.hosts.map((h) => h.relayId);
  const rpcCalls = [];

  const attachHost = (hostId, hostName, relayId, pendingResult) => {
    const host = {
      id: hostId,
      hostKey: hostId,
      name: hostName,
      platform: 'darwin',
      version: '0.1.44',
      route: 'relay',
      addresses: [],
      relay: { id: relayId, urls: [kit.RELAY_URL] },
    };
    store.savedHosts.set(hostId, host);
    store.hosts = store.hosts.concat([
      {
        id: hostId,
        name: hostName,
        version: '0.1.44',
        platform: 'darwin',
        connection: 'relay',
        signal: 'connected',
        latencyMs: null,
        addresses: [],
        activeSessions: 0,
        needsYouCount: 0,
        pairedAt: Date.now(),
      },
    ]);
    const client = new HostSessions(
      hostId,
      hostName,
      async (raw) => {
        const req = JSON.parse(raw);
        rpcCalls.push({ hostId, method: req.method, params: req.params });
        if (req.method === 'remote.pendingDiscovery') {
          client.receive({ type: 'response', id: req.id, result: pendingResult });
        } else if (req.method === 'remote.answerDiscovery') {
          client.receive({ type: 'response', id: req.id, result: null });
        } else {
          client.receive({ type: 'response', id: req.id, result: [] });
        }
      },
      (update) => {
        store.receiveUpdate(hostId, update);
      },
    );
    store.clients.set(hostId, client);
    return client;
  };

  const clientA = attachHost(
    'host-a',
    'MacBook Pro',
    order[0],
    confirmEvent(1, {
      code: '111111',
      deviceConfirmed: false,
      transcript: { hash: vec.hosts[0].hash, hostNonce: vec.hosts[0].hostNonce, deviceNonce: vec.hosts[0].deviceNonce },
      group: { id: 'grp-app', hosts: order },
    }),
  );
  const clientB = attachHost(
    'host-b',
    'Mac mini',
    order[1],
    null,
  );

  // Initial connect fetch loads host-a's pending request.
  await store.refreshPendingDiscovery('host-a');
  await store.refreshPendingDiscovery('host-b');
  assert.equal(store.pendingPairingCount, 1);
  assert.equal(store.frontPairingRequest.ready, false);

  // Live remote.discovery event from host-b completes the PairGroup with the vector group code.
  clientB.receive({
    type: 'remote.discovery',
    event: confirmEvent(2, {
      code: '222222',
      deviceConfirmed: true,
      transcript: { hash: vec.hosts[1].hash, hostNonce: vec.hosts[1].hostNonce, deviceNonce: vec.hosts[1].deviceNonce },
      group: { id: 'grp-app', hosts: order },
    }),
  });
  await until(() => store.frontPairingRequest.ready);
  assert.equal(store.frontPairingRequest.code, vec.code);
  assert.equal(store.frontPairingRequest.deviceConfirmed, false);

  // Live update from host-a flips deviceConfirmed to true across the whole batch.
  clientA.receive({
    type: 'remote.discovery',
    event: confirmEvent(1, {
      code: '111111',
      deviceConfirmed: true,
      transcript: { hash: vec.hosts[0].hash, hostNonce: vec.hosts[0].hostNonce, deviceNonce: vec.hosts[0].deviceNonce },
      group: { id: 'grp-app', hosts: order },
    }),
  });
  await until(() => store.frontPairingRequest.deviceConfirmed);

  // Answering the batch sends answerDiscovery to both hosts and clears the front card.
  const outcome = await store.answerPairingRequest(store.frontPairingRequest.key, true, 'Work iPhone');
  assert.equal(outcome.settled, true);
  assert.equal(outcome.counted, true);
  assert.equal(store.frontPairingRequest, null);
  assert.equal(store.pendingPairingCount, 0);

  const answers = rpcCalls.filter((c) => c.method === 'remote.answerDiscovery');
  assert.deepEqual(answers, [
    { hostId: 'host-a', method: 'remote.answerDiscovery', params: { requestId: 1, add: true, name: 'Work iPhone' } },
    { hostId: 'host-b', method: 'remote.answerDiscovery', params: { requestId: 2, add: true, name: 'Work iPhone' } },
  ]);

  // Calling connected() fetches remote.pendingDiscovery, which brings back what host-a still asks.
  store.connected(store.savedHosts.get('host-a'), false, 'dev-1');
  await until(() => store.pendingPairingCount === 1);

  // Dismissing the approval sheet retains the request for the top banner without sending decline.
  await store.handleDiscoveryEvent('host-a', confirmEvent(9, { deviceConfirmed: true }));
  assert.equal(store.pendingPairingCount, 1);
  assert.equal(store.pairingRequestDismissed, false);
  const answerCountBeforeDismiss = rpcCalls.filter((c) => c.method === 'remote.answerDiscovery').length;
  store.dismissPairingRequestSheet();
  assert.equal(store.pairingRequestDismissed, true);
  assert.equal(store.pendingPairingCount, 1);
  assert.notEqual(store.frontPairingRequest, null);
  assert.equal(rpcCalls.filter((c) => c.method === 'remote.answerDiscovery').length, answerCountBeforeDismiss);

  // Reopening from the banner restores visibility.
  store.reopenPairingRequestSheet();
  assert.equal(store.pairingRequestDismissed, false);
  assert.notEqual(store.frontPairingRequest, null);

  // Disconnect cleanup clears both the request and dismissed state immediately.
  store.dismissPairingRequestSheet();
  assert.equal(store.pairingRequestDismissed, true);
  store.clearHostPairingRequests('host-a');
  assert.equal(store.frontPairingRequest, null);
  assert.equal(store.pendingPairingCount, 0);
  assert.equal(store.pairingRequestDismissed, false);
});

test('SecurityLockModel approvalAuthDecision strictly gates enrolled and real devices with emulator fallback', () => {
  const enrolledBio = { face: 'available', fingerprint: 'unsupported', pin: 'available' };
  const enrolledPinOnly = { face: 'unsupported', fingerprint: 'unsupported', pin: 'available' };
  const notEnrolledDevice = { face: 'notEnrolled', fingerprint: 'unsupported', pin: 'notEnrolled' };
  const unavailableEnv = { face: 'unsupported', fingerprint: 'unsupported', pin: 'unsupported' };

  assert.equal(isAuthUnavailable(unavailableEnv), true);
  assert.equal(isAuthUnavailable(notEnrolledDevice), false);
  assert.equal(isAuthUnavailable(enrolledPinOnly), false);

  assert.equal(approvalAuthDecision(enrolledBio), 'authenticate');
  assert.equal(approvalAuthDecision(enrolledPinOnly), 'authenticate');
  assert.equal(approvalAuthDecision(notEnrolledDevice), 'not_enrolled');
  assert.equal(approvalAuthDecision(unavailableEnv), 'fallback_unavailable');
});

test('HarmonyOS ArkUI sheets, Index, SecurityLockStore, and Strings uphold design and security invariants', () => {
  const indexSrc = readMain('ets/pages/Index.ets');
  assert.match(indexSrc, /import \{ PairingRequestSheet \} from '\.\.\/components\/PairingRequestSheet'/);

  assert.match(indexSrc, /this\.store\.dismissPairingRequestSheet\(\)/);
  assert.match(indexSrc, /PairingRequestSheet\(/);
  assert.ok(
    indexSrc.indexOf('this.PairingRequestOverlay()') <
      indexSrc.indexOf('AppLockOverlay({'),
    'PairingRequestSheet must render beneath AppLockOverlay',
  );

  const sheetSrc = readMain('ets/components/PairingRequestSheet.ets');
  assert.doesNotMatch(sheetSrc, /LoadingProgress/, 'Must never use a spinning LoadingProgress indicator');
  assert.match(sheetSrc, /TurnDots\(/, 'Must use Kettu native 3x3 TurnDots indicator');
  assert.match(sheetSrc, /securityLock\.confirmIdentity\(/, 'Must gate Allow on HarmonyOS biometric/PIN auth');
  assert.match(sheetSrc, /formatDiscoveryCode\(/, 'Must format 6-digit code as XXX XXX');
  assert.match(sheetSrc, /MAX_DISCOVERY_DEVICE_NAME_LENGTH/, 'Must enforce 64-char device name cap');
  assert.match(sheetSrc, /discOneWayNotice/, 'Must display D4 one-way authorization notice');
  assert.match(sheetSrc, /discLater/, 'Must expose Later dismiss action');
  assert.match(sheetSrc, /this\.onDismiss\(\)/, 'Later action must trigger onDismiss callback');

  const hostsSrc = readMain('ets/pages/HostsView.ets');
  assert.match(hostsSrc, /reopenPairingRequestSheet\(\)/, 'Computers top banner must reopen dismissed approval sheet');

  const dotsSrc = readMain('ets/components/TurnDots.ets');
  assert.match(dotsSrc, /for \(let index = 0; index < 9; index\+\+\)/, 'TurnDots must draw a 3x3 dot matrix');
  assert.doesNotMatch(dotsSrc, /LoadingProgress/);

  const lockSrc = readMain('ets/state/SecurityLockStore.ets');
  assert.match(lockSrc, /async confirmIdentity\(/);
  assert.match(lockSrc, /approvalAuthDecision\(/);

  const stringsSrc = readMain('ets/theme/Strings.ets');
  for (const key of [
    'discTitleSingle',
    'discTitleGroup',
    'discCodeHintWaiting',
    'discDontAdd',
    'discAllow',
    'discLater',
    'discOneWayNotice',
    'discAuthPrompt',
    'hostsPendingApprovalTitle',
    'hostsPendingReview',
  ]) {
    const matches = stringsSrc.match(new RegExp(`\\b${key}:`, 'g')) ?? [];
    assert.equal(matches.length, 3, `Expected interface + EN + ZH entries for ${key}`);
  }
});

test('pairing failure copy stays outside upstream tables and preserves the unreachable timeout badge', () => {
  assert.equal(pairFailConfirmationTitleText('en'), 'Pairing confirmation interrupted');
  assert.equal(pairFailConfirmationTitleText('zh-CN'), '配对确认中断');
  assert.match(pairFailConfirmationDetailText('en'), /2 minutes/);
  assert.match(pairFailConfirmationDetailText('zh-CN'), /2 分钟/);
  assert.equal(pairFailGenericTagText('en'), 'Pairing failed');
  assert.equal(pairFailGenericTagText('zh-CN'), '配对失败');

  const sheet = readMain('ets/pages/PairingSheet.ets');
  assert.match(sheet, /case 'confirmation_incomplete':\s*return pairFailConfirmationDetailText\(this\.strings\.language\);/);
  assert.match(sheet, /failure === 'confirmation_incomplete'[\s\S]*pairFailConfirmationTitleText\(this\.strings\.language\)/);
  assert.match(
    sheet,
    /if \(this\.store\.pairing\.failure === 'unreachable'\)\s*\{\s*return this\.st\(\)\.pairFailUnreachableTag;\s*\}\s*return pairFailGenericTagText\(this\.strings\.language\);/,
  );

  const upstreamTable = readMain('ets/theme/SystemTabletStrings.ets');
  assert.doesNotMatch(upstreamTable, /\bpairFailConfirmationTitle\b|\bpairFailConfirmationDetail\b/);
  assert.match(upstreamTable, /pairFailUnreachableTag: 'No connection in 15 s'/);
  assert.match(upstreamTable, /pairFailUnreachableTag: '15 秒内未连上'/);
});

test('locking hides pairing controls and unlocking presents the current request', async () => {
  const sent = [];
  const parts = {
    ...kit, scaledFont: (n) => n, YuyuType: { button: { size: 14 } },
    setInterval: () => 1, clearInterval() {},
    securityLock: { confirmIdentity: async () => 'success' },
  };
  const { PairingRequestSheet } = load('components/PairingRequestSheet.ets', parts);
  const { Index } = load('pages/Index.ets', { ...parts, PairingRequestSheet });
  const strings = {
    language: 'en', discAllow: 'Allow', discDontAdd: 'Decline', discLater: 'Later',
    discTitleSingle: '{device} on {host}', discExpiresInMinSec: '{min}:{sec}',
    discOneWayNotice: '{device} to {host}',
  };
  const card = (key) => ({
    ...confirmEvent(1, { deviceConfirmed: true, deviceName: key }).request,
    key, ready: true, expectedHosts: ['h1'], targets: [{ hostName: 'Mac', platform: 'darwin' }],
  });
  const store = {
    frontPairingRequest: card('First'), pendingPairingCount: 1,
    async answerPairingRequest(...args) { sent.push(args); return { settled: true }; },
    dismissPairingRequestSheet() {},
  };
  const page = Object.assign(Object.create(Index.struct.prototype), {
    store, security: { locked: false }, protectedPalette: () => ({}), strings: () => strings,
    build: Index.struct.prototype.PairingRequestOverlay, onSecurityChange() {}, syncStatusBar() {},
  });
  const allow = () => controls(page).find((control) => control.label === 'Allow');
  assert.ok(allow());
  assert.match(textOn(page), /First on Mac/);
  page.security.locked = true;
  store.frontPairingRequest = card('Second');
  assert.equal(all(page, 'Stack')[0].visibility?.[0], 'Visibility.Hidden');
  assert.deepEqual(controls(page), []);
  assert.deepEqual(sent, []);
  page.security.locked = false;
  assert.equal(all(page, 'Stack')[0].visibility?.[0], 'Visibility.Visible');
  assert.match(textOn(page), /Second on Mac/);
  allow().press();
  await until(() => sent.length > 0);
  assert.deepEqual(sent, [['Second', true, 'Second']]);
});
