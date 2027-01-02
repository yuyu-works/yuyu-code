import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { openApp } from './app-store.mjs';
import { all, controls, load, mountedComponent, open, sheetsIn, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { SUBSCRIPTION_DATES } from '../main/ets/state/UsageSubscriptions.ts';
import { yuyuAgentText } from '../main/ets/yuyu/YuyuAgentText.ts';
import { setImmediate as noticeTick } from 'node:timers/promises';
import { load as loadPluginPage } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { tabComputers } from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import * as admin from '../main/ets/state/HostAdminProtocol.ts';
import { HostCallError, HostRequestNotStarted, HostSessions } from '../main/ets/state/HostSessions.ts';
import { agentsTurnedOff, harnessesToAddTo, parseRichAgentStatus, runHostHarnessUninstall, startModeChoices, takesStartMode } from '../main/ets/state/HostAgentsProtocol.ts';
import { encodeHostSettingsPatch, hostSupportsAgyAutoCompact, parseHostSettings, parseIdleReleaseState, parseInstalledPlugin, parseRelayRegionSamples } from '../main/ets/state/HostAdminProtocol.ts';
import { parsePluginSetting } from '../main/ets/state/BotProtocol.ts';
import { parsePluginSettingsList } from '../main/ets/state/MarketplaceProtocol.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import {
  AGENT_DOT_COLORS,
  isRawOfficialEndpoint,
  pluginSettingDescription,
  pluginSettingOptionTitle,
  pluginSettingTitle,
  pluginUpdateNeedsComputer,
  RELAY_URL,
} from '../../../yuyu_kit/src/main/ets/index.ts';

test('custom proxy exceptions can be cleared and untouched fields follow the latest computer settings', async () => {
  const { HostDiagnosticsPage } = load('pages/HostDiagnosticsPage.ets', {
    ...load('theme/HostAdminStrings.ets'), scaledFont: n => n, MONO_FONT_FAMILY: 'mono', showAppToast() {},
  });
  const writes = [];
  const proxy = { mode: 'custom', url: 'http://local', noProxy: 'localhost', applyToBrowser: true };
  const store = {
    hostSettingsByHost: { a: { proxy } }, textSizeIndex: 2, loadHostAdminCore: async () => {},
    updateHostSettingsPatch: async (host, patch) => { writes.push([host, encodeHostSettingsPatch(patch).proxy]); },
  };
  const page = open(HostDiagnosticsPage, { store, hostId: 'a', palette: {}, strings: { language: 'en' } });
  await noticeTick();
  assert.match(textOn(page), /Not through the proxy/);
  const inputs = () => all(page, 'TextInput');
  assert.equal(page.proxyExceptions(), 'localhost');
  inputs()[1].onChange[0](page.proxyExceptions());
  inputs()[0].onChange[0](' http://next ');
  proxy.noProxy = 'changed';
  await page.saveProxyUrl();
  assert.deepEqual(writes[0], ['a', { ...proxy, url: 'http://next' }]);
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /不经过代理/);
  inputs()[0].onChange[0](page.proxyAddress());
  inputs()[1].onChange[0]('   ');
  proxy.url = 'http://latest';
  await page.saveProxyUrl();
  assert.deepEqual(writes[1], ['a', { ...proxy, noProxy: '' }]);
  inputs()[1].onChange[0](' localhost, .internal ');
  await page.saveProxyUrl();
  assert.equal(writes[2][1].noProxy, 'localhost, .internal');
});

test('LiveSessions parses image-refs, decodes sessions.blob base64url, and hydrates tool-digests via sessions.entry', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const [, openReq] = wire.openSession('s1');
  const opened = wire.receive({
    type: 'response',
    id: openReq.id,
    result: {
      session: { id: 's1', agentId: 'claude', status: 'ready', projectPath: '/repo' },
      seq: 3,
      entries: [
        {
          id: 'u1',
          kind: 'user',
          at: 1000,
          content: [
            { type: 'text', text: 'Look at this' },
            { type: 'ref', ref: { kind: 'image', mimeType: 'image/png', blob: 'sha256-img1' } },
          ],
        },
        {
          id: 't1',
          kind: 'tool',
          at: 2000,
          title: 'Edit file',
          toolKind: 'edit',
          status: 'completed',
          rawInputDigest: { size: 4200, lines: 80 },
          content: [
            { type: 'digest', of: 'diff', size: 12000, path: 'src/app.ts', added: 42, removed: 7 },
            { type: 'ref', ref: { kind: 'image', mimeType: 'image/webp', blob: 'sha256-img2' } },
          ],
        },
      ],
    },
  });

  assert.equal(opened.thread.entries.length, 2);
  assert.deepEqual(opened.thread.entries[0].imageBlobs, [{ hash: 'sha256-img1', mimeType: 'image/png' }]);
  const tool = opened.thread.entries[1].tool;
  assert.equal(tool.digested, true);
  assert.deepEqual(tool.rawInputDigest, { size: 4200, lines: 80 });
  assert.equal(tool.contentDigests.length, 1);
  assert.deepEqual(tool.digestedDiffPaths, ['src/app.ts']);
  assert.deepEqual(tool.imageBlobs, [{ hash: 'sha256-img2', mimeType: 'image/webp' }]);

  // Fetch lazy blob (base64url without padding)
  const blobReq = wire.getSessionBlob('s1', 'sha256-img1');
  assert.equal(blobReq.method, 'sessions.blob');
  const blobUpdate = wire.receive({
    type: 'response',
    id: blobReq.id,
    result: { mimeType: 'image/png', bytes: 'SGVsbG8-_A' },
  });
  assert.equal(blobUpdate.sessionBlob.hash, 'sha256-img1');
  assert.equal(blobUpdate.sessionBlob.dataUrl, 'data:image/png;base64,SGVsbG8+/A==');

  // Hydrate digested tool entry via sessions.entry
  const entryReq = wire.getSessionEntry('s1', 't1');
  assert.equal(entryReq.method, 'sessions.entry');
  const hydratedUpdate = wire.receive({
    type: 'response',
    id: entryReq.id,
    result: {
      id: 't1',
      kind: 'tool',
      at: 2000,
      title: 'Edit file',
      toolKind: 'edit',
      status: 'completed',
      rawInput: '{"path":"src/app.ts"}',
      content: [{ type: 'diff', path: 'src/app.ts', oldText: 'old\n', newText: 'new\n' }],
    },
  });
  const hydratedTool = hydratedUpdate.thread.entries[1].tool;
  assert.equal(hydratedTool.digested, undefined);
  assert.equal(hydratedTool.diffs.length, 1);
  assert.equal(hydratedTool.rawInput, '{"path":"src/app.ts"}');
});

test('LiveSessions tracks session-list-delta revisions across listSessions(since) and events', () => {
  const wire = new LiveSessions('h1', 'Mac');
  assert.equal(wire.listRevision, undefined);
  const fullReq = wire.listSessions();
  assert.deepEqual(fullReq.params, {});
  const fullRes = wire.receive({
    type: 'response',
    id: fullReq.id,
    result: {
      revision: 12,
      full: true,
      changed: [{ id: 's1', agentId: 'claude', status: 'ready', updatedAt: 100 }],
      removed: [],
    },
  });
  assert.equal(wire.listRevision, 12);
  assert.equal(fullRes.sessions.length, 1);

  // Event advances revision
  wire.receive({
    type: 'event',
    event: {
      type: 'session.summary',
      rev: 13,
      summary: { id: 's2', agentId: 'codex', status: 'running', updatedAt: 200 },
    },
  });
  assert.equal(wire.listRevision, 13);

  // Incremental delta request carries since: 13
  const deltaReq = wire.listSessions(wire.listRevision);
  assert.deepEqual(deltaReq.params, { since: 13 });
  const deltaRes = wire.receive({
    type: 'response',
    id: deltaReq.id,
    result: {
      revision: 15,
      full: false,
      changed: [],
      removed: ['s1'],
    },
  });
  assert.equal(wire.listRevision, 15);
  assert.deepEqual(deltaRes.sessions.map(s => s.id), ['s2']);

  wire.reset();
  assert.equal(wire.listRevision, undefined);
});

test('LiveSessions freezes delta cursor across reconnect until sessions.list completes and advances across coalesced rev jumps once synced', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const fullReq = wire.listSessions();
  wire.receive({
    type: 'response',
    id: fullReq.id,
    result: {
      revision: 10,
      full: true,
      changed: [{ id: 's1', agentId: 'claude', status: 'running', updatedAt: 100 }],
      removed: [],
    },
  });
  assert.equal(wire.listRevision, 10);
  assert.equal(wire.needsSessionsSync, false);

  // Non-resumed reconnect marks baseline sync needed; s1 finished at rev 11 while offline.
  wire.identify('dev-1', false);
  assert.equal(wire.needsSessionsSync, true);

  // Live event for s2 (rev 12) arriving before sessions.list must NOT advance listRevision.
  wire.receive({
    type: 'event',
    event: {
      type: 'session.summary',
      rev: 12,
      summary: { id: 's2', agentId: 'codex', status: 'running', updatedAt: 200 },
    },
  });
  assert.equal(wire.listRevision, 10);

  // Reconnect delta using since: 10 brings s1 back to closed (idle).
  const deltaReq = wire.listSessions(wire.listRevision);
  assert.deepEqual(deltaReq.params, { since: 10 });
  const deltaRes = wire.receive({
    type: 'response',
    id: deltaReq.id,
    result: {
      revision: 12,
      full: false,
      changed: [{ id: 's1', agentId: 'claude', status: 'closed', updatedAt: 150 }],
      removed: [],
    },
  });
  assert.equal(wire.listRevision, 12);
  assert.equal(wire.needsSessionsSync, false);
  assert.equal(deltaRes.sessions.find(s => s.id === 's1')?.phase, 'idle');

  // Once synced, coalesced revision jumps (e.g. rev 13 coalesced into rev 14) advance normally.
  wire.receive({
    type: 'event',
    event: {
      type: 'session.summary',
      rev: 14,
      summary: { id: 's2', agentId: 'codex', status: 'ready', updatedAt: 300 },
    },
  });
  assert.equal(wire.listRevision, 14);
});

// A host whose list holds one session, and what the phone sent to it.
async function hostWithSession(summary) {
  const sent = [];
  const client = new HostSessions('h1', 'Mac', async raw => { sent.push(JSON.parse(raw)); }, () => {});
  const answer = (id, result) => client.receive({ type: 'response', id, result });
  const summarize = (rev, next) => client.receive({ type: 'event', event: { type: 'session.summary', rev, summary: next } });
  const list = client.call(client.wire.listSessions());
  answer(sent.at(-1).id, { revision: 5, full: true, changed: [summary], removed: [] });
  await list;
  return { client, sent, answer, summarize, row: update => update.sessions.find(session => session.id === summary.id) };
}

test('content read before a session ended does not bring its old state back to the list', async () => {
  const session = { id: 's1', agentId: 'claude', projectPath: '/repo', title: 'Fix', origin: 'user', createdAt: 1 };
  const reads = [
    ['running', wire => wire.snapshotSession('s1')],
    ['awaiting_permission', wire => wire.snapshotSession('s1')],
    ['running', wire => wire.request('sessions.snapshot', { sessionId: 's1' })],
    ['running', wire => wire.openSession('s1')[1]],
  ];
  for (const [status, read] of reads) {
    const waiting = status === 'awaiting_permission';
    const h = await hostWithSession({ ...session, status, attention: waiting ? 'permission' : 'none',
      permissionCount: waiting ? 1 : 0, turnStartedAt: 90, updatedAt: 100 });
    const reading = h.client.call(read(h.client.wire));
    const request = h.sent.at(-1);

    // The session ends while the long answer is on its way, and the short summary overtakes it.
    h.summarize(6, { ...session, status: 'closed', attention: 'none', permissionCount: 0, turnStartedAt: null, updatedAt: 120 });
    h.answer(request.id, {
      session: { ...session, status, turnStartedAt: 90, updatedAt: 100, usage: { used: 50, size: 200 } },
      entries: [{ kind: 'agent', id: 'e1', at: 95, markdown: 'Working on it' }],
      seq: 4,
    });
    const late = await reading;
    assert.equal(late.thread.entries.length, 1);
    assert.equal(h.row(late).status, 'closed', `${request.method} brought back ${status}`);
    assert.equal(h.row(late).phase, 'idle');
    assert.equal(h.row(late).startedAt, undefined);
    assert.equal(h.row(late).updatedAt, 120);
    assert.equal(h.row(late).contextPercent, 25);

    // Nothing has changed on the host since, so a sync of the list could not put it right.
    const syncing = h.client.call(h.client.wire.listSessions(h.client.wire.listRevision));
    assert.deepEqual(h.sent.at(-1).params, { since: 6 });
    h.answer(h.sent.at(-1).id, { revision: 6, full: false, changed: [], removed: [] });
    assert.equal(h.row(await syncing).phase, 'idle');
  }
});

test('content still corrects a row that no summary has changed since it was asked for', async () => {
  const session = { id: 's1', agentId: 'claude', projectPath: '/repo', title: 'Fix', origin: 'user', createdAt: 1 };
  const h = await hostWithSession({ ...session, status: 'ready', updatedAt: 100 });
  h.summarize(6, { ...session, status: 'running', turnStartedAt: 105, updatedAt: 105 });
  const reading = h.client.call(h.client.wire.snapshotSession('s1'));
  const request = h.sent.at(-1);
  // Another session's summary says nothing about this one.
  h.summarize(7, { ...session, id: 's2', status: 'running', updatedAt: 110 });
  h.answer(request.id, { session: { ...session, status: 'closed', turnStartedAt: null, updatedAt: 120 }, entries: [], seq: 4 });
  assert.equal(h.row(await reading).phase, 'idle');
});

test('LiveSessions decodes diagnostics, report, computer, updates, host.load, sharing, plugins, remote, notifications, agents, and repo folders', () => {
  const wire = new LiveSessions('h1', 'Mac');

  // Diagnostics + recording + debug mode
  const diagReq = wire.diagnosticsStatus();
  const diagRes = wire.receive({
    type: 'response',
    id: diagReq.id,
    result: {
      recording: { startedAt: 1000, sessionId: 's1' },
      verboseUntil: 999999,
      logsPath: '/Users/me/Library/Logs/Kettu',
      debugMode: { cdpKind: 'electron', cdpPort: 9222, inspectors: [9229] },
    },
  });
  assert.equal(diagRes.diagnosticsStatus.recording.startedAt, 1000);
  assert.equal(diagRes.diagnosticsStatus.debugMode.cdpPort, 9222);

  // Stop recording returns span + updated status
  const stopReq = wire.diagnosticsStopRecording();
  const stopRes = wire.receive({
    type: 'response',
    id: stopReq.id,
    result: { span: { from: 1000, to: 5000 }, status: { logsPath: '/tmp/logs' } },
  });
  assert.deepEqual(stopRes.diagnosticsStopResult.span, { from: 1000, to: 5000 });

  // Report with recorded span
  const repReq = wire.buildHostReport('Crash repro', { kind: 'span', from: 1000, to: 5000 }, {
    titles: true, messages: false, verbose: true, dumps: true,
  });
  assert.deepEqual(repReq.params.request.range, { kind: 'span', from: 1000, to: 5000 });
  assert.deepEqual(repReq.params.request.extras, ['titles', 'verbose', 'dumps']);
  const repRes = wire.receive({
    type: 'response',
    id: repReq.id,
    result: { ok: true, ref: 'rep-1', size: 2048, files: [{ path: 'main.log', size: 1024 }], zip: 'UEsDBBQ=' },
  });
  assert.equal(repRes.deviceReport.ref, 'rep-1');
  assert.equal(repRes.deviceReport.files[0].name, 'main.log');

  // Computer Use
  const cuaReq = wire.computerStatus();
  const cuaRes = wire.receive({
    type: 'response',
    id: cuaReq.id,
    result: {
      driver: true,
      accessibility: 'granted',
      screenRecording: 'denied',
      sessionType: 'wayland',
      desktop: 'GNOME',
    },
  });
  assert.equal(cuaRes.computerUseStatus.driver, true);
  assert.equal(cuaRes.computerUseStatus.accessibility, 'granted');
  assert.equal(cuaRes.computerUseStatus.screenRecording, 'denied');

  // Updates + event
  const updEvent = wire.receive({
    type: 'event',
    event: {
      type: 'updates.changed',
      status: {
        current: '0.1.50',
        mode: 'install',
        state: { kind: 'ready', version: '0.1.51', notes: { en: ['Fix bug'] } },
      },
    },
  });
  assert.equal(updEvent.updateStatus.stateKind, 'ready');
  assert.equal(updEvent.updateStatus.readyVersion, '0.1.51');
  assert.equal(updEvent.updateStatus.current, '0.1.50');

  // Host load event
  const loadEvent = wire.receive({
    type: 'event',
    event: {
      type: 'host.load',
      load: {
        at: 5000,
        cpu: { percent: 42, cores: 10 },
        memory: { used: 8e9, total: 16e9, state: 'plenty' },
        power: { systemWatts: 14.5 },
      },
    },
  });
  assert.equal(loadEvent.hostLoad.cpu.percent, 42);
  assert.equal(loadEvent.hostLoad.power.systemWatts, 14.5);

  // paths.complete preserves repoChildren
  const folderReq = wire.listFolder('/Users/me/Dev/');
  const folderRes = wire.receive({
    type: 'response',
    id: folderReq.id,
    result: {
      folder: '/Users/me/Dev',
      entries: [
        { kind: 'folder', name: 'Kettu', repo: true },
        { kind: 'folder', name: 'Notes', repo: false },
      ],
    },
  });
  assert.deepEqual(folderRes.folderListing.children, ['Kettu', 'Notes']);
  assert.deepEqual(folderRes.folderListing.repoChildren, ['Kettu']);

  // Notifications full choices
  const notifReq = wire.getNotifications();
  const notifRes = wire.receive({
    type: 'response',
    id: notifReq.id,
    result: {
      signedIn: true,
      target: { apns: true },
      choices: { permission: true, turnEnded: false, errors: true, routines: true, onlyAway: true, details: false, muted: ['s9'], tasks: true },
    },
  });
  assert.equal(notifRes.notificationsState.signedIn, true);
  assert.equal(notifRes.notificationsState.choices.turnEnded, false);
  assert.equal(notifRes.notificationsState.choices.tasks, true);
  assert.deepEqual(notifRes.mutedSessions, ['s9']);

  // Plugins list
  const plugReq = wire.listPlugins();
  const plugRes = wire.receive({
    type: 'response',
    id: plugReq.id,
    result: [{
      id: 'p1',
      source: { kind: 'kettu', id: 'l1' },
      enabled: true,
      contents: { name: 'Linear', title: 'Linear', permissions: ['network:api.linear.app', 'sessions.content'] },
      secretsSet: ['apiKey'],
    }],
  });
  assert.equal(plugRes.installedPlugins.length, 1);
  assert.equal(plugRes.installedPlugins[0].contents.title, 'Linear');
  assert.deepEqual(plugRes.installedPlugins[0].secretsSet, ['apiKey']);

  // Idle release
  const idleReq = wire.idleRelease();
  const idleRes = wire.receive({
    type: 'response',
    id: idleReq.id,
    result: { enabled: true, minutes: 30, liveCount: 4, releasedCount: 2, rules: [] },
  });
  assert.equal(idleRes.idleRelease.liveCount, 4);
});

test('parseRelayRegionSamples sanitizes bare IPs, URLs, and *.kettu.sh hostnames and never uses raw URL as id', () => {
  const samples = parseRelayRegionSamples({
    regions: [
      { url: 'https://47.77.214.74:34945', name: '47.77.214.74:34945', rttMs: 18 },
      { id: 'https://47.77.214.75:34945', url: 'https://47.77.214.75:34945', label: 'https://47.77.214.75:34945', rtt: 22 },
      { id: 'hk-1', url: 'https://hk.relay.kettu.sh', name: 'Hong Kong', names: { 'zh-CN': '香港' }, rttMs: 11 },
      { id: 'main', url: RELAY_URL, name: 'relay.kettu.sh', rttMs: 95 },
      { url: 'https://sg.relay.kettu.sh', label: 'sg.relay.kettu.sh', reachable: false },
    ],
  }, 'zh-CN', '主中继', '官方中继');

  assert.equal(samples.length, 5);
  assert.equal(samples[0].id, 'region-1');
  assert.equal(samples[0].label, '官方中继');
  assert.equal(samples[1].id, 'region-2');
  assert.equal(samples[1].label, '官方中继');
  assert.equal(samples[2].id, 'hk-1');
  assert.equal(samples[2].label, '香港');
  assert.equal(samples[3].id, 'main');
  assert.equal(samples[3].label, '主中继');
  assert.equal(samples[4].id, 'region-5');
  assert.equal(samples[4].label, '官方中继');

  for (const sample of samples) {
    assert.equal(isRawOfficialEndpoint(sample.id), false, `Sample id leaked raw endpoint: ${sample.id}`);
    assert.equal(isRawOfficialEndpoint(sample.label), false, `Sample label leaked raw endpoint: ${sample.label}`);
  }
});

test('parseHostSettings reads discoverability and own relay settings', () => {
  const parsed = parseHostSettings({
    remote: {
      enabled: true,
      relay: false,
      direct: { enabled: true, web: true, port: 41990, addresses: [{ host: '192.168.1.5', port: 41990 }] },
      discoverable: true,
      ownRelayEnabled: true,
      ownRelay: { url: 'https://relay.corp.test:7443', pin: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      ownRelayAccessKeySet: true,
    },
  });
  assert.ok(parsed);
  assert.equal(parsed.remote.discoverable, true);
  assert.equal(parsed.remote.ownRelayEnabled, true);
  assert.equal(parsed.remote.ownRelay, 'https://relay.corp.test:7443');
  assert.equal(parsed.remote.ownRelayPin, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');

  const off = parseHostSettings({
    remote: {
      enabled: true,
      relay: true,
      discoverable: false,
      ownRelayEnabled: false,
      ownRelay: 'https://relay.corp.test',
    },
  });
  assert.ok(off);
  assert.equal(off.remote.discoverable, false);
  assert.equal(off.remote.ownRelayEnabled, false);
  assert.equal(off.remote.ownRelay, 'https://relay.corp.test');
});

test('multi-relay host-admin RPCs, HostDetails.multiRelay, and settings fields roundtrip cleanly', () => {
  const wire = new LiveSessions();

  // HostDetails.multiRelay & capabilities
  const infoReq = wire.hostInfo();
  const infoRes = wire.receive({
    type: 'response',
    id: infoReq.id,
    result: {
      name: 'Mac Studio',
      system: 'darwin',
      arch: 'arm64',
      version: '0.1.73',
      kind: 'desktop',
      deviceId: 'dev-1',
      ownRelay: true,
      dualRelay: true,
      multiRelay: true,
      relayMeasure: true,
    },
  });
  assert.equal(infoRes.hostDetails.multiRelay, true);
  assert.equal(infoRes.hostDetails.dualRelay, true);
  assert.equal(infoRes.hostDetails.ownRelay, true);
  assert.equal(infoRes.hostDetails.relayMeasure, true);

  // Settings parsing with multi-relay fields
  const parsed = parseHostSettings({
    remote: {
      enabled: true,
      relay: true,
      relayMode: 'priority',
      officialRelay: true,
      communityRelay: true,
      ownRelays: [
        { id: 'home', name: 'Home NAS', url: 'https://nas.example:7443', pin: null, enabled: true },
        { id: 'corp', name: null, url: 'https://corp.example:8443', pin: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', enabled: false },
      ],
      relayOrder: ['own:home', 'official', 'community', 'own:corp'],
      webhookRelayId: 'home',
    },
  });
  assert.equal(parsed.remote.relayMode, 'priority');
  assert.equal(parsed.remote.officialRelay, true);
  assert.equal(parsed.remote.communityRelay, true);
  assert.equal(parsed.remote.ownRelays.length, 2);
  assert.equal(parsed.remote.ownRelays[0].name, 'Home NAS');
  assert.deepEqual(parsed.remote.relayOrder, ['own:home', 'official', 'community', 'own:corp']);
  assert.equal(parsed.remote.webhookRelayId, 'home');

  // Settings patch encoding for multi-relay fields
  const patchReq = wire.updateHostSettings({
    remote: {
      relayMode: 'auto',
      officialRelay: false,
      communityRelay: true,
      relayOrder: ['official', 'community', 'own:home'],
      webhookRelayId: null,
    },
  });
  assert.deepEqual(patchReq.params.patch.remote, {
    relayMode: 'auto',
    officialRelay: false,
    communityRelay: true,
    relayOrder: ['official', 'community', 'own:home'],
    webhookRelayId: null,
  });

  // Multi-relay RPC wire payloads (exact `key` field name matching desktop host-admin)
  const addReq = wire.remoteAddOwnRelay({
    url: 'https://nas.example:7443',
    key: 'krk_0123456789abcdef0123456789abcdef',
    pin: null,
    name: 'Home NAS',
  });
  assert.equal(addReq.method, 'remote.addOwnRelay');
  assert.deepEqual(addReq.params, {
    url: 'https://nas.example:7443',
    key: 'krk_0123456789abcdef0123456789abcdef',
    pin: null,
    name: 'Home NAS',
  });
  const addRes = wire.receive({
    type: 'response',
    id: addReq.id,
    result: { ok: true, id: 'home', url: 'https://nas.example:7443', pin: null, version: '0.1.9', features: ['web', 'sync'] },
  });
  assert.equal(addRes.ownRelayCheck.ok, true);
  assert.equal(addRes.ownRelayCheck.id, 'home');
  assert.deepEqual(addRes.ownRelayCheck.features, ['web', 'sync']);

  const failAdd = wire.remoteAddOwnRelay({ url: 'https://bad.example', key: null, pin: null });
  const failRes = wire.receive({ type: 'response', id: failAdd.id, result: { ok: false, problem: 'key_refused' } });
  assert.equal(failRes.ownRelayCheck.ok, false);
  assert.equal(failRes.ownRelayCheck.problem, 'key_refused');

  const updReq = wire.remoteUpdateOwnRelay({ id: 'home', name: 'Renamed', enabled: false });
  assert.equal(updReq.method, 'remote.updateOwnRelay');
  assert.deepEqual(updReq.params, { id: 'home', name: 'Renamed', enabled: false });

  const rmReq = wire.remoteRemoveOwnRelay('home');
  assert.equal(rmReq.method, 'remote.removeOwnRelay');
  assert.deepEqual(rmReq.params, { id: 'home' });

  const orderReq = wire.remoteReorderRelays(['official', 'own:home', 'community']);
  assert.equal(orderReq.method, 'remote.reorderRelays');
  assert.deepEqual(orderReq.params, { order: ['official', 'own:home', 'community'] });

  const modeReq = wire.remoteSetRelayMode('priority');
  assert.equal(modeReq.method, 'remote.setRelayMode');
  assert.deepEqual(modeReq.params, { mode: 'priority' });
});

test('Plugin settings parser supports multi-language objects on title, description, and options[].title', () => {
  const rawSettings = [
    {
      key: 'region',
      type: 'select',
      title: { en: 'API Region', 'zh-CN': '接口区域' },
      description: { en: 'Pick the closest endpoint.', 'zh-CN': '选择最近的服务器节点。' },
      default: 'us',
      options: [
        { value: 'us', title: { en: 'United States', 'zh-CN': '美国节点' } },
        { value: 'eu', title: 'Europe', titles: { 'zh-CN': '欧洲节点' } },
      ],
    },
    {
      key: 'autoSync',
      type: 'boolean',
      title: { 'zh-CN': '自动同步', en: 'Auto sync' },
      description: { 'zh-CN': '定时后台刷新。' },
      default: true,
    },
  ];

  const parsedList = parsePluginSettingsList(rawSettings);
  assert.equal(parsedList.length, 2);
  assert.equal(pluginSettingTitle(parsedList[0], 'zh-CN'), '接口区域');
  assert.equal(pluginSettingTitle(parsedList[0], 'en'), 'API Region');
  assert.equal(pluginSettingDescription(parsedList[0], 'zh-CN'), '选择最近的服务器节点。');
  assert.equal(pluginSettingDescription(parsedList[0], 'en'), 'Pick the closest endpoint.');
  assert.equal(pluginSettingOptionTitle(parsedList[0].options[0], 'zh-CN'), '美国节点');
  assert.equal(pluginSettingOptionTitle(parsedList[0].options[0], 'en'), 'United States');
  assert.equal(pluginSettingOptionTitle(parsedList[0].options[1], 'zh-CN'), '欧洲节点');
  assert.equal(pluginSettingDescription(parsedList[1], 'zh-CN'), '定时后台刷新。');

  // Verify HostAdminProtocol (`parseInstalledPlugin`) and BotProtocol (`parsePluginSetting`) share behavior.
  const installed = parseInstalledPlugin({
    id: 'plg-i18n',
    source: { kind: 'marketplace' },
    enabled: true,
    contents: {
      name: 'I18n Plugin',
      settings: rawSettings,
    },
    values: {},
    secretsSet: [],
  });
  assert.equal(pluginSettingTitle(installed.contents.settings[0], 'zh-CN'), '接口区域');
  assert.equal(pluginSettingOptionTitle(installed.contents.settings[0].options[0], 'zh-CN'), '美国节点');

  const botSetting = parsePluginSetting(rawSettings[0]);
  assert.equal(pluginSettingTitle(botSetting, 'zh-CN'), '接口区域');
  assert.equal(pluginSettingDescription(botSetting, 'en'), 'Pick the closest endpoint.');
});

test('host.submitReport preserves report_quota_exceeded server message and falls back by language', async () => {
  const { ReportNotSubmittedError } = await import('../main/ets/state/LiveSessions.ts');
  const {
    formatReportSubmitError,
    reportQuotaFallbackText,
    reportQuotaMessageText,
  } = await import('../main/ets/yuyu/YuyuReportText.ts');

  async function submitExpectFailure(response) {
    let sent = null;
    const host = new HostSessions(
      'h1',
      'Studio Mac',
      async (raw) => { sent = JSON.parse(raw); },
      () => {},
    );
    const pending = host.call(host.wire.submitReport('rep-quota'));
    assert.ok(sent, 'submitReport request should be sent');
    host.receive({ ...response, id: sent.id });
    let caught = null;
    try {
      await pending;
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, 'submitReport failure should reject');
    return caught;
  }

  // Server provides localized message -> prefer it verbatim (trimmed) in either app language.
  const withServerCopy = await submitExpectFailure({
    type: 'response',
    result: { ok: false, reason: 'report_quota_exceeded', message: '  Delete an old report first.  ' },
  });
  assert.ok(withServerCopy instanceof ReportNotSubmittedError);
  assert.equal(withServerCopy.reason, 'report_quota_exceeded');
  assert.equal(withServerCopy.serverMessage, '  Delete an old report first.  ');
  assert.equal(formatReportSubmitError(withServerCopy, 'en', 'fallback'), 'Delete an old report first.');
  assert.equal(formatReportSubmitError(withServerCopy, 'zh-CN', 'fallback'), 'Delete an old report first.');

  // Missing, blank, or raw-code message -> fall back to bilingual copy matching app language.
  for (const rawResult of [
    { ok: false, reason: 'report_quota_exceeded' },
    { ok: false, reason: 'report_quota_exceeded', message: '   ' },
    { ok: false, reason: 'report_quota_exceeded', message: 'report_quota_exceeded' },
  ]) {
    const err = await submitExpectFailure({ type: 'response', result: rawResult });
    assert.ok(err instanceof ReportNotSubmittedError);
    assert.equal(err.reason, 'report_quota_exceeded');
    const en = formatReportSubmitError(err, 'en', 'fallback');
    const zh = formatReportSubmitError(err, 'zh-CN', 'fallback');
    assert.equal(en, reportQuotaFallbackText('en'));
    assert.equal(zh, reportQuotaFallbackText('zh-CN'));
    assert.match(en, /My account › Feedback/);
    assert.match(zh, /我的账号 › 反馈/);
  }

  // Direct helper checks.
  assert.equal(reportQuotaMessageText('请清理旧报告。', 'en'), '请清理旧报告。');
  assert.equal(reportQuotaMessageText(undefined, 'zh-CN'), reportQuotaFallbackText('zh-CN'));

  // Rate limits have their own copy. No raw server text is shown.
  const rateLimited = await submitExpectFailure({
    type: 'response',
    result: { ok: false, reason: 'rate_limited' },
  });
  assert.ok(rateLimited instanceof ReportNotSubmittedError);
  assert.equal(rateLimited.reason, 'rate_limited');
  assert.equal(formatReportSubmitError(rateLimited, 'en', 'Failed to send report'), 'Too many reports. Try again later.');
  assert.equal(formatReportSubmitError(rateLimited, 'zh-CN', '发送报告失败'), '发送过于频繁，请稍后再试。');

  // RPC error frame carrying report_quota_exceeded reason also maps cleanly instead of showing raw code.
  const rpcQuota = await submitExpectFailure({
    type: 'error',
    error: { code: 'failed', message: 'Forbidden', data: { reason: 'report_quota_exceeded' } },
  });
  assert.equal(formatReportSubmitError(rpcQuota, 'en', 'fallback'), reportQuotaFallbackText('en'));
  assert.equal(formatReportSubmitError(rpcQuota, 'zh-CN', 'fallback'), reportQuotaFallbackText('zh-CN'));

  // Verify all three HarmonyOS report submission UI surfaces wire formatReportSubmitError.
  for (const rel of [
    'pages/HostReportPage.ets',
    'components/RequestDock.ets',
    'components/PublishReportCards.ets',
  ]) {
    const src = readFileSync(new URL(`../main/ets/${rel}`, import.meta.url), 'utf8');
    assert.match(src, /formatReportSubmitError\(/, `${rel} must format report submit errors`);
  }
});

test('held plugin updates retain desktop review requirements', () => {
  const plugin = parseInstalledPlugin({
    id: 'example', source: { kind: 'kettu', id: 'example' }, contents: { name: 'Demo' },
    held: { revision: 'next', updateToken: 'review' },
  });
  assert.equal(plugin.held.updateToken, 'review');
  assert.equal(pluginUpdateNeedsComputer(plugin), false);
  for (const held of [{ contents: {} }, { updateToken: 'review', contents: { name: 'Demo' } },
    { script: true }, { script: true, updateToken: 'review' }]) {
    assert.equal(pluginUpdateNeedsComputer(parseInstalledPlugin({ ...plugin, held })), true);
  }
  const wire = new LiveSessions('mac', 'Mac');
  assert.deepEqual(wire.applyPluginUpdate('example', ' A+b/=').params,
    { pluginId: 'example', updateToken: ' A+b/=' });
  assert.deepEqual(wire.applyPluginUpdate('example').params, { pluginId: 'example' });
  const ordinary = { ...plugin, held: { revision: 'next', permissions: ['sessions.summary'] } };
  assert.equal(pluginUpdateNeedsComputer(ordinary), false);
  assert.equal(pluginUpdateNeedsComputer({ ...ordinary, source: { kind: 'github' } }), true);
  for (const held of [{ permissions: ['process.run'] }, { declared: ['ssh'] }, { native: true },
    { servers: [{ name: 'extra' }] }, { allows: [{ kind: 'tool', name: 'demo' }] }]) {
    assert.equal(pluginUpdateNeedsComputer(parseInstalledPlugin({ ...ordinary, held })), true);
  }
  // Display risk must not broaden update approval on older clients.
  for (const name of ['yuyu.pages', 'yuyu.files.pick', 'yuyu.library', 'yuyu.media.export']) {
    assert.equal(pluginUpdateNeedsComputer({ ...ordinary, held: { permissions: [name] } }), true, name);
  }
  const previous = { ...ordinary, contents: { ...plugin.contents, permissions: ['yuyu.agents.delegate'] } };
  assert.equal(pluginUpdateNeedsComputer(previous), true);
  assert.equal(pluginUpdateNeedsComputer({ ...previous, held: undefined }), false);
});

test('the app lock stops new host changes and allows background reads', async t => {
  const sent = [];
  const reachedTransport = new Error('sent');
  const client = new HostSessions('mac', 'Mac', async (raw, upload, reply, canSend) => {
    const { method } = JSON.parse(raw);
    assert.ok(canSend());
    sent.push(method);
    throw reachedTransport;
  }, () => {});
  t.after(() => client.close());
  client.isAppLocked = () => true;
  for (const method of [
    'tasks.retry', 'market.addSkill', 'marketplace.setKeys', 'market.connect',
    'files.copy', 'files.create', 'files.rename', 'files.delete', 'files.upload', 'files.write',
    'fs.write', 'fs.mkdir', 'fs.rename', 'fs.delete', 'git.push', 'git.commitChanges', 'providers.setKey',
    'sshVault.setEnabled', 'sshVault.importServers', 'sshVault.upsertServer', 'sshVault.deleteServers',
    'sshVault.trustHostKeys', 'sshVault.upsertCredential', 'sshVault.deleteCredential',
    'updates.download', 'updates.downloadOnly', 'updates.restart', 'sessions.prompt', 'sessions.queue', 'terminals.input',
  ]) {
    await assert.rejects(client.call(client.wire.request(method)), HostRequestNotStarted, method);
    assert.equal(client.isAwaited, false, method);
  }
  assert.deepEqual(sent, []);
  const reads = ['notifications.get', 'sessions.list', 'sessions.snapshot', 'files.read', 'git.commit',
    'sshVault.queryAudit', 'updates.status'];
  for (const method of reads) {
    await assert.rejects(client.call(client.wire.request(method)), error => error === reachedTransport, method);
  }
  assert.deepEqual(sent, reads);
});

test('the app lock allows listing plugins but refuses plugin changes and bulk updates', async t => {
  const sent = [];
  const client = new HostSessions('mac', 'Mac', async raw => {
    const request = JSON.parse(raw);
    sent.push(request.method);
    client.receive({ type: 'response', id: request.id, result: [] });
  }, () => {});
  t.after(() => client.close());
  client.isAppLocked = () => true;
  const wire = client.wire;
  assert.deepEqual((await client.call(wire.listPlugins())).installedPlugins, []);
  for (const request of [
    wire.applyPluginUpdate('example', 'review'), wire.applyPluginUpdate('example'), wire.declinePluginUpdate('example'), wire.checkPluginUpdates(),
    wire.rollBackPlugin('example'), wire.uninstallPlugin('example'), wire.setPluginEnabled('example', true),
    wire.setPluginSetting('example', 'option', true), wire.setPluginSecret('example', 'key', null),
    wire.request('plugins.install'), wire.request('plugins.reload'), wire.request('plugins.setToolAgents'),
    wire.request('market.reloadSkill'),
  ]) {
    await assert.rejects(client.call(request), /Unlock the app|请先解锁应用/, request.method);
  }
  assert.deepEqual(sent, ['plugins.list']);
  client.isAppLocked = () => false;
  await client.call(wire.applyPluginUpdate('example'));
  assert.deepEqual(sent, ['plugins.list', 'plugins.applyUpdate']);
});

test('drafting uses only the chosen computer, language and screened explicit error', async () => {
  const { openApp } = await import('./app-store.mjs');
  const { store, calls } = openApp();
  const sent = [];
  const host = new HostSessions('h2', 'Studio', async raw => { sent.push(JSON.parse(raw)); }, () => {});
  store.clients.set('h2', host);
  store.hostOnline = id => id === 'h2';
  const draft = store.draftHostProblemReport('h2', 'zh-CN', '', () => true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'agents.draftReport');
  assert.deepEqual(sent[0].params, { origin: null, sessionId: null, agentId: null, error: null, language: 'zh-CN' });
  host.receive({ type: 'response', id: sent[0].id, result: { draft: '请重试\nBearer do-not-display', agent: null } });
  assert.equal(await draft, '请重试\n[redacted]');
  const next = store.draftHostProblemReport('h2', 'en', 'token=private\n' + '出错'.repeat(2300), () => true);
  assert.equal(sent[1].params.language, 'en');
  assert.equal(sent[1].params.error.length, 4000);
  assert.doesNotMatch(sent[1].params.error, /private/);
  host.receive({ type: 'response', id: sent[1].id, result: { draft: null, agent: 'Agent', fallbackFrom: null } });
  assert.equal(await next, '');
  const refused = store.draftHostProblemReport('h2', 'en', '', () => true);
  host.receive({ type: 'error', id: sent[2].id, error: { code: 'unknown_method', message: 'not available' } });
  await assert.rejects(refused);
  await assert.rejects(store.draftHostProblemReport('h1', 'en', '', () => true), /offline/);
  assert.equal(calls.length, 0);
});

test('draft errors redact split pairing codes before the wire limit', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const error = 'ABC2-\nDEF3\n' + '错'.repeat(3984) + '\nXYZ2 \r\n-KMN9';
  const request = wire.draftReport('zh-CN', error);
  assert.doesNotMatch(request.params.error, /ABC2|DEF3|XYZ2|KMN9/);
  assert.match(request.params.error, /错/);
});

test('reporting never treats a missing cloud setting as an affirmative answer', () => {
  const wire = new LiveSessions('h1', 'Mac');
  for (const enabled of [undefined, false, true]) {
    const req = wire.getHostSettings();
    assert.equal(wire.receive({ type: 'response', id: req.id, result: { cloud: { enabled } } }).cloudEnabled, enabled);
  }
});

test('late drafts stay optional, and a different computer, account or page never receives them', async () => {
  const { load, open } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const copy = await import('../main/ets/yuyu/YuyuReportText.ts');
  for (const change of ['edit', 'host', 'account', 'back', 'offline', 'refused', 'blank']) {
    const policy = kit.evaluateInstancePolicy(kit.createOfficialInstanceRecord(), '1.0.2', Date.now(), {});
    const accountSession = { state: { status: 'signedIn' }, sessionGeneration: 1 };
    const { HostReportPage } = load('pages/HostReportPage.ets', {
      ...kit, ...copy, IOS_PARITY_UI: false, accountSession, accountScopeKey: () => 'official',
      instanceStore: { activePolicy: () => policy, activeScopeKey: () => 'official' },
    });
    let online = true;
    const deferred = Promise.withResolvers();
    const calls = [];
    const store = {
      hosts: [{ id: 'first', name: 'Studio' }, { id: 'second', name: 'Office' }],
      cloudEnabledByHost: { first: true, second: true },
      isHostConnected: () => online, hostById(id) { return this.hosts.find(host => host.id === id); },
      draftHostProblemReport(...args) { calls.push(args); return deferred.promise; },
    };
    const page = open(HostReportPage, {
      store, palette: {}, strings: { language: 'en' }, description: 'Handwritten',
    });
    page.selectHost('second');
    const draft = page.draft();
    assert.deepEqual(calls[0].slice(0, 3), ['second', 'en', '']);
    assert.equal(page.includeComputer, false);
    if (change === 'edit') page.description = 'Edited';
    if (change === 'host') page.selectHost('first');
    if (change === 'account') accountSession.sessionGeneration++;
    if (change === 'back') page.aboutToDisappear();
    if (change === 'offline') online = false;
    if (change === 'refused') deferred.reject(new Error('unknown_method: token=private'));
    else deferred.resolve(change === 'blank' ? '   ' : 'Candidate');
    await draft;
    assert.equal(page.candidate, change === 'edit' ? 'Candidate' : '');
    assert.doesNotMatch(page.errorText, /private/);
    if (change === 'edit') {
      assert.equal(page.description, 'Edited');
      page.adoptDraft();
      assert.equal(page.description, 'Edited\n\nCandidate');
    } else {
      assert.equal(page.description, ['account', 'back'].includes(change) ? '' : 'Handwritten');
    }
  }
});

test('phone events ignore revoked pairings and computers from another account', async () => {
  const { openApp } = await import('./app-store.mjs');
  const owner = { scope: 'official', generation: 8 };
  const accountSession = { sessionGeneration: owner.generation, state: { reading: { account: { id: 'current' } } } };
  const phoneLog = store => store.phoneReportLog.text(owner, { kind: 'hour' });
  const host = { id: 'h1', hostKey: 'h1', name: 'private-name', platform: 'darwin', route: 'direct', addresses: [] };
  for (const reason of ['removed', 'rejected', 'other_account']) {
    const { store } = openApp(new Map(), { accountSession });
    store.showHost(host, 'unreachable', reason);
    assert.equal(phoneLog(store), '');
  }
  const { store } = openApp(new Map(), { accountSession });
  store.showHost({ ...host, account: 'old' }, 'unreachable', 'offline');
  assert.equal(phoneLog(store), '');
  store.showHost({ ...host, account: 'current' }, 'connected');
  assert.match(phoneLog(store), /connection connected$/);
  assert.doesNotMatch(phoneLog(store), /private-name|current|old/);
});

test('settings preserve false and non-preset Git limits and ignore replies older than an event', () => {
  const wire = new LiveSessions('h1', 'Mac');
  for (const n of [1, 4, 20, -1, 0, 1.2, 21, '3', undefined]) {
    const st = parseHostSettings({ general: { strictPermissions: false, agentPasswords: false },
      git: { backgroundFetch: false, autoFixMaxFailures: n } });
    assert.equal(st.general.strictPermissions, false);
    assert.equal(st.general.agentPasswords, false);
    assert.equal(st.git.backgroundFetch, false);
    assert.equal(st.git.autoFixMaxFailures, [1, 4, 20].includes(n) ? n : undefined);
  }
  assert.equal(parseHostSettings({}).general.strictPermissions, undefined);
  assert.equal(parseHostSettings({}).git.backgroundFetch, undefined);
  const stale = wire.getHostSettings();
  const patch = { general: { agentPasswords: false } };
  assert.deepEqual(wire.updateHostSettings(patch).params, { patch });
  assert.equal(wire.receive({ type: 'settings.changed', settings: patch }).hostSettings.general.agentPasswords, false);
  assert.equal(wire.receive({ type: 'response', id: stale.id, result: { general: { agentPasswords: true } } }).hostSettings, undefined);
});

function notifications(disk, computers, account = 'a', subscriptionDates = false) {
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (k, fallback) => disk.get(k) ?? fallback, hasSync: k => disk.has(k),
    putSync: (k, v) => disk.set(k, v), deleteSync: k => disk.delete(k),
    flush: async () => { if (disk.fail) throw new Error('full'); },
  }) } });
  prefs.initializeAppearancePrefs({});
  const { store } = openApp(disk, { ...prefs, SUBSCRIPTION_DATES: subscriptionDates, LiveHost: { forgetHost: async () => {} }, accountSession: { state: { status: 'signedIn', reading: { account: { id: account } } } } });
  store.hosts = Object.keys(computers).map(id => ({ id, name: id, signal: 'connected', connection: 'direct' }));
  const sent = [];
  for (const [hostId, choices] of Object.entries(computers)) {
    const client = new HostSessions(hostId, hostId, async (raw) => {
      const { id, method, params } = JSON.parse(raw);
      if (method === 'notifications.set') {
        sent.push({ hostId, params });
        Object.assign(choices, params.choices);
        if (disk.disconnect) {
          store.hosts.find(h => h.id === hostId).signal = 'offline';
          store.notifyHostConnectionChanged(hostId);
          throw new Error('Request cancelled');
        }
        if (disk.drop) throw new Error('Request cancelled');
      }
      client.receive({ id, type: 'response', result: { choices: structuredClone(choices) } });
    }, update => store.receiveUpdate(hostId, update));
    store.clients.set(hostId, client);
  }
  return { store, sent, read: () => Promise.all(store.hosts.map(h => store.refreshHostNotificationState(h.id))) };
}

test('plan limits remain absent or retain their opt-in when switching a computer off and on', async () => {
  for (const optIn of [{}, { planLimits: true }]) {
    const phone = notifications(new Map(), { h1: { permission: true, ...optIn }, peer: { planLimits: true } });
    phone.store.hosts[0].version = '0.2.14';
    await phone.read();
    await phone.store.setHostNotificationsEnabled('h1', false);
    await phone.store.setHostNotificationsEnabled('h1', true);
    assert.deepEqual(phone.sent.map(request => request.params.choices), [
      optIn.planLimits ? { permission: false, planLimits: false } : { permission: false },
      { permission: true, ...optIn },
    ]);
  }
});

test('plan limits cannot be enabled by another computer when there is no saved switch list', async () => {
  const phone = notifications(new Map(), {
    h1: { permission: false, planLimits: false }, peer: { permission: true, planLimits: true },
  });
  await phone.read();
  await phone.store.setHostNotificationsEnabled('h1', true);
  assert.deepEqual(phone.sent, [{ hostId: 'h1', params: { choices: { permission: true, planLimits: false } } }]);
});

test('plan limits stay off after an explicit opt-out overrides an earlier master switch restore', async () => {
  const phone = notifications(new Map(), { h1: { permission: false, planLimits: true } });
  await phone.read();
  await phone.store.setHostNotificationsEnabled('h1', false);
  await phone.store.setHostNotificationsEnabled('h1', true);
  await phone.store.updateHostNotifications('h1', { planLimits: false });
  await phone.store.setHostNotificationsEnabled('h1', true);
  assert.deepEqual(phone.sent.at(-1).params.choices, { permission: true, planLimits: false });
});

test('notification choices survive off and restart without touching another computer or delivery preferences', async () => {
  const disk = new Map();
  const off = { permission: false, turnEnded: false, errors: false, routines: false };
  const computers = { h1: { ...off, tasks: true, muted: ['s1'], onlyAway: true, details: false }, h2: { ...off, errors: true } };
  const phone = notifications(disk, computers);
  assert.equal(phone.store.hostNotificationsEnabled('h1'), undefined);
  await phone.read();
  await phone.store.updateHostNotifications('h1', { turnEnded: true });
  assert.equal(phone.store.hostNotificationsEnabled('h1'), true);
  await phone.store.setHostNotificationsEnabled('h1', false);
  assert.deepEqual(phone.sent[1], { hostId: 'h1', params: { choices: { ...off, tasks: false } } });
  assert.equal(phone.store.hostNotificationsEnabled('h1'), false);
  assert.equal(phone.store.hostNotificationsEnabled('h2'), true);
  const reboot = notifications(disk, computers);
  await reboot.read();
  disk.drop = true;
  await reboot.store.setHostNotificationsEnabled('h1', true);
  assert.deepEqual(reboot.sent, [{ hostId: 'h1', params: { choices: { ...off, tasks: true, turnEnded: true } } }]);
  assert.deepEqual(reboot.store.hostNotificationsByHost.h1.choices.muted, ['s1']);
  assert.equal(computers.h1.details, false);
  assert.equal(computers.h1.onlyAway, true);
  assert.equal(computers.h2.errors, true);
});

test('the computer switch restores expiry separately and never writes hidden or unsupported kinds', async () => {
  const disk = new Map();
  const hosts = { mac: { planLimits: false, subscriptionExpiry: true }, old: { planLimits: true } };
  const phone = notifications(disk, hosts, 'a', true);
  await phone.read();
  assert.equal(phone.store.hostNotificationsEnabled('mac'), true);
  await phone.store.setHostNotificationsEnabled('mac', false);
  assert.deepEqual(phone.sent[0].params.choices, { planLimits: false, subscriptionExpiry: false });
  const reboot = notifications(disk, hosts, 'a', true);
  await reboot.read();
  await reboot.store.setHostNotificationsEnabled('mac', true);
  assert.deepEqual(reboot.sent[0].params.choices, { planLimits: false, subscriptionExpiry: true });
  await reboot.store.setHostNotificationsEnabled('old', false);
  assert.deepEqual(reboot.sent[1].params.choices, { planLimits: false });
  const hidden = notifications(new Map(), { mac: { planLimits: true, subscriptionExpiry: true } });
  await hidden.read();
  await hidden.store.setHostNotificationsEnabled('mac', false);
  assert.deepEqual(hidden.sent[0].params.choices, { planLimits: false });
  assert.equal(hidden.store.hostNotificationsEnabled('mac'), false);
  assert.equal(kit.notificationPatchMatches(hosts.mac, { subscriptionExpiry: false }), false);
});

test('the master switch leaves the dormant expiry choice alone until that computer upgrades', async () => {
  const computers = {
    old: { permission: true, subscriptionExpiry: true },
    current: { permission: false, subscriptionExpiry: true },
  };
  const { store, read, sent } = notifications(new Map(), computers, 'a', true);
  store.hostById('old').version = '0.2.17';
  store.hostById('current').version = '0.2.18';
  await read();
  await store.setHostNotificationsEnabled('old', false);
  assert.deepEqual(sent, [{ hostId: 'old', params: { choices: { permission: false } } }]);
  assert.equal(store.hostNotificationsEnabled('old'), false);
  assert.equal(store.hostNotificationsEnabled('current'), true);
  store.hostById('old').version = '0.2.18';
  await read();
  assert.equal(store.hostNotificationsEnabled('old'), true);
  await store.setHostNotificationsEnabled('old', false);
  assert.deepEqual(sent[1].params.choices, { permission: false, subscriptionExpiry: false });
});

test('a failed flush, unread or offline host never issues a notification write', async () => {
  const disk = new Map();
  disk.fail = true;
  const phone = notifications(disk, { h1: { permission: true, turnEnded: false, errors: false, routines: false }, old: {} });
  await phone.read();
  await assert.rejects(phone.store.setHostNotificationsEnabled('h1', false));
  assert.equal(phone.store.hostNotificationsEnabled('h1'), true);
  assert.equal(phone.store.hostNotificationsEnabled('old'), undefined);
  await phone.store.setHostNotificationsEnabled('old', true).catch(() => {});
  phone.store.hosts = [];
  await phone.store.setHostNotificationsEnabled('h1', false).catch(() => {});
  assert.deepEqual(phone.sent, []);
  assert.equal(disk.size, 0);
});

test('notification restore uses supported choices from peers or defaults when the saved types are unavailable', async () => {
  const disk = new Map();
  const off = { permission: false, turnEnded: false, errors: false, routines: false };
  const computers = { h1: { ...off, tasks: true }, h2: { ...off, routines: true } };
  const phone = notifications(disk, computers);
  await phone.read();
  await phone.store.setHostNotificationsEnabled('h1', false);
  const switched = notifications(disk, computers, 'b');
  await switched.read();
  await switched.store.setHostNotificationsEnabled('h1', true);
  assert.deepEqual(switched.sent[0].params, { choices: { ...off, tasks: false, routines: true } });
  const older = notifications(disk, { h1: { ...off } });
  await older.read();
  await older.store.setHostNotificationsEnabled('h1', true);
  assert.deepEqual(older.sent[0].params, { choices: { permission: true, turnEnded: true, errors: true, routines: false } });
});

test('empty notification sources explain system denial without requesting permission', () => {
  const { store } = notifications(new Map(), {});
  const { HostNotificationSources } = load('components/HostNotificationSources.ets', {
    tabComputers, scaledFont: n => n, emptyNotificationSnapshot: () => ({ loaded: true, enabled: false }),
    notificationController: { refreshPermission: async () => false },
  });
  const page = open(HostNotificationSources, { store, palette: {}, strings: { language: 'en' } });
  assert.match(textOn(page), /System notifications are off/);
  assert.match(textOn(page), /No paired computers/);
});

test('forgetting a pairing clears notification choices for that computer across accounts', async () => {
  const disk = new Map();
  const off = { permission: false, turnEnded: false, errors: false, routines: false };
  for (const owner of ['a', 'b']) {
    const phone = notifications(disk, { h1: { ...off, tasks: true } }, owner);
    await phone.read();
    await phone.store.setHostNotificationsEnabled('h1', false);
  }
  const phone = notifications(disk, { h1: { ...off }, h2: { ...off, routines: true } });
  await phone.read();
  await phone.store.setHostNotificationsEnabled('h2', false);
  phone.store.unreadableHostIds = ['h1'];
  phone.store.removableHostIds = ['h1'];
  assert.equal(await phone.store.removeUnreadableHosts(), null);
  const paired = notifications(disk, { h1: { ...off, tasks: false }, h2: { ...off } }, 'b');
  await paired.read();
  await paired.store.setHostNotificationsEnabled('h1', true);
  assert.equal(paired.sent[0].params.choices.tasks, false);
  assert.equal(disk.size, 1);
});

test('the notification source retries a failed first read once and still opens details on the left', async () => {
  const copy = await import('../main/ets/yuyu/YuyuServerCopy.ts');
  const { store } = notifications(new Map(), { h1: { permission: true } });
  const { NotificationSource } = load('components/HostNotificationSources.ets', { tabComputers, ...kit, ...copy, scaledFont: n => n });
  const read = store.refreshHostNotificationState.bind(store);
  const held = Promise.withResolvers();
  let reads = 0;
  store.refreshHostNotificationState = async id => {
    if (++reads === 1) throw new Error('Timed out');
    await held.promise;
    return read(id);
  };
  const opened = [];
  const source = open(NotificationSource, {
    store, hostId: 'h1', palette: {}, strings: { language: 'en', connectionOffline: 'Offline' },
    openDetails: id => opened.push(id),
  });
  await noticeTick();
  assert.equal(source.reading, 'failed');
  assert.equal(store.hostSwitchStatus('h1', 'notifications'), '');
  const [details, retry] = controls(source);
  details.press();
  assert.deepEqual(opened, ['h1']);
  store.hosts[0].signal = 'offline';
  retry.press();
  assert.equal(reads, 1);
  store.hosts[0].signal = 'connected';
  retry.press();
  retry.press();
  assert.equal(reads, 2);
  assert.match(retry.label, /Retry/);
  assert.equal(source.reading, 'loading');
  held.resolve();
  await noticeTick();
  assert.equal(source.reading, 'ready');
  source.aboutToDisappear();
});

test('the notification source tracks the detail page, offline state and reconnect', async () => {
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const copy = await import('../main/ets/yuyu/YuyuServerCopy.ts');
  const choices = { permission: true, turnEnded: false, errors: false, routines: false, muted: ['s1'] };
  const { store, sent } = notifications(new Map(), { h1: choices });
  const { NotificationSource } = load('components/HostNotificationSources.ets', { tabComputers, ...kit, ...copy });
  const { HostNotificationsSettingsPage } = load('pages/HostNotificationsSettingsPage.ets', { tabComputers, ...kit, ...copy, SUBSCRIPTION_DATES: false });
  const tick = () => new Promise(setImmediate);
  const props = { store, hostId: 'h1', palette: {}, strings: { language: 'en', connectionOffline: 'Offline' } };
  const source = open(NotificationSource, props);
  assert.equal(source.reading, 'loading');
  await tick();
  assert.equal(source.reading, 'ready');
  const detail = open(HostNotificationsSettingsPage, props);
  await tick();
  await detail.toggleKind('permission', false);
  await detail.toggleKind('tasks', true);
  assert.deepEqual(sent, [{ hostId: 'h1', params: { choices: { permission: false } } }]);
  assert.equal(store.hostNotificationsEnabled('h1'), false);
  store.hosts[0].signal = 'offline';
  store.notifyHostConnectionChanged('h1');
  assert.equal(source.status(), 'Offline');
  choices.errors = true;
  store.hosts[0].signal = 'connected';
  store.notifyHostConnectionChanged('h1');
  await tick();
  assert.equal(store.hostNotificationsEnabled('h1'), true);
  assert.deepEqual(detail.notifState().choices.muted, ['s1']);
  source.aboutToDisappear();
  detail.aboutToDisappear();
});

const channels = [
  { id: 'team', title: { en: 'Team', zh: '团队' }, description: { en: 'Shared room' } },
  { id: 'direct', title: { en: 'Private' } },
];
const pluginWith = (channelKinds = {}) => ({
  id: 'sample', contents: { channels, botChannels: [{ id: 'other' }] }, channelKinds,
});

test('plugin notices default to none and match channels by id in canonical order', () => {
  assert.deepEqual(parseInstalledPlugin({ id: 'old' }).contents.channels, []);
  const plugin = parseInstalledPlugin(pluginWith({ team: ['error', 'permission', 'error', 'other'] }));
  assert.deepEqual(plugin.contents.channels.map(c => c.id), ['team', 'direct']);
  assert.equal(plugin.contents.channels[0].title.zh, '团队');
  assert.equal(plugin.contents.channels[0].description.en, 'Shared room');
  assert.deepEqual(plugin.channelKinds.team, ['permission', 'error']);
  assert.deepEqual(plugin.channelKinds.direct, []);
});

function pluginPage() {
  const requests = [], errors = [];
  const { MarketplacePluginPage } = loadPluginPage('pages/MarketplacePluginPage.ets', {
    ...admin, ...kit, HostCallError, marketNotices: () => ({ failed: 'failed', unconfirmed: 'unknown' }),
  });
  const plugin = parseInstalledPlugin(pluginWith());
  const page = Object.assign(new MarketplacePluginPage.struct(), {
    hostId: 'A', pluginId: 'sample', strings: { language: 'en' },
    store: {
      hostPluginsByHost: { A: [plugin], B: [parseInstalledPlugin(pluginWith())] },
      showToast: msg => errors.push(msg),
      async refreshHostPlugins(host) { return this.hostPluginsByHost[host]; },
      requestHost: (...args) => {
        const reply = Promise.withResolvers();
        requests.push({ args, ...reply });
        return reply.promise;
      },
    },
  });
  return { page, requests, errors };
}

test('rapid notice toggles merge full selections and independent replies cannot clobber each other', async () => {
  const { page, requests } = pluginPage();
  const first = page.setChannelKind('team', 'error', true);
  void page.setChannelKind('team', 'permission', true);
  void page.setChannelKind('team', 'turnEnded', true);
  const other = page.setChannelKind('direct', 'routines', true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].args, ['A', 'plugins.setChannelKinds',
    { pluginId: 'sample', channel: 'team', kinds: ['error'] }]);
  requests[1].resolve(pluginWith({ direct: ['routines'] }));
  await other;
  requests[0].resolve(pluginWith({ team: ['error'] }));
  await noticeTick();
  assert.deepEqual(requests[2].args[2].kinds, ['permission', 'turnEnded', 'error']);
  requests[2].resolve(pluginWith({ team: ['turnEnded'] }));
  await first;
  assert.deepEqual(page.channelKinds('team'), ['turnEnded']);
  assert.deepEqual(page.channelKinds('direct'), ['routines']);
  const clear = page.setChannelKind('team', 'turnEnded', false);
  assert.deepEqual(requests[3].args[2].kinds, []);
  requests[3].resolve(pluginWith());
  await clear;
  assert.deepEqual(page.channelKinds('team'), []);
});

test('a notice edit during a list refresh survives the read and preserves other choices', async () => {
  const { page, requests } = pluginPage();
  const read = Promise.withResolvers();
  page.store.refreshHostPlugins = async host => {
    const plugins = await read.promise;
    page.store.hostPluginsByHost[host] = plugins;
    return plugins;
  };
  const first = page.setChannelKind('team', 'error', true);
  page.store.hostPluginsByHost.A = [parseInstalledPlugin(pluginWith())];
  requests[0].resolve(pluginWith({ team: ['error'] }));
  await noticeTick();
  await page.setChannelKind('team', 'permission', true);
  read.resolve([parseInstalledPlugin(pluginWith({ team: ['error', 'routines'] }))]);
  await noticeTick();
  assert.equal(requests.length, 2);
  const kinds = requests[1].args[2].kinds;
  assert.deepEqual(kinds.slice().sort(), ['error', 'permission', 'routines']);
  requests[1].resolve(pluginWith({ team: kinds }));
  await first;
  assert.deepEqual(page.channelKinds('team'), kinds);
});

test('notice failures restore confirmed choices and stale replies stay on the old computer', async () => {
  const { page, requests, errors } = pluginPage();
  const first = page.setChannelKind('team', 'planLimits', true);
  void page.setChannelKind('team', 'routines', true);
  assert.equal(requests.length, 1);
  requests[0].resolve(pluginWith({ team: ['planLimits'] }));
  await noticeTick();
  requests[1].reject(new Error('offline'));
  await first;
  assert.deepEqual(page.channelKinds('team'), ['planLimits']);
  assert.deepEqual(errors, ['failed']);
  const old = page.setChannelKind('team', 'turnEnded', true);
  page.hostId = 'B';
  const next = page.setChannelKind('team', 'permission', true);
  assert.deepEqual(requests[3].args, ['B', 'plugins.setChannelKinds',
    { pluginId: 'sample', channel: 'team', kinds: ['permission'] }]);
  requests[3].resolve(pluginWith({ team: ['permission'] }));
  await next;
  requests[2].resolve(pluginWith({ team: ['turnEnded'] }));
  await old;
  assert.deepEqual(page.channelKinds('team'), ['permission']);
  const unsupported = page.setChannelKind('team', 'error', true);
  requests[4].reject(new HostCallError('unknown_method', ''));
  await unsupported;
  assert.deepEqual(page.noticeChannels(), []);
});

test('after a save the next edit starts with the computer’s latest channel selection', async () => {
  const { page, requests } = pluginPage();
  const permission = page.setChannelKind('team', 'permission', true);
  requests[0].resolve(pluginWith({ team: ['permission'] }));
  await permission;
  assert.deepEqual(page.channelKinds('team'), ['permission']);
  page.store.hostPluginsByHost.A = [parseInstalledPlugin(pluginWith())];
  assert.deepEqual(page.channelKinds('team'), []);
  const ended = page.setChannelKind('team', 'turnEnded', true);
  assert.deepEqual(requests[1].args[2].kinds, ['turnEnded']);
  requests[1].resolve(pluginWith({ team: ['turnEnded'] }));
  await ended;
  assert.equal(page.noticeWrites.size, 0);
});

test('a lost channel reply reads the computer before claiming any result', async () => {
  for (const applied of [true, false, null]) {
    const { page, requests, errors } = pluginPage();
    const read = Promise.withResolvers();
    const reads = [];
    page.store.refreshHostPlugins = async host => {
      reads.push(host);
      const plugins = await read.promise;
      page.store.hostPluginsByHost[host] = plugins;
      return plugins;
    };
    const save = page.setChannelKind('team', 'permission', true);
    requests[0].reject(new Error('Request cancelled'));
    await noticeTick();
    assert.deepEqual(reads, ['A']);
    assert.deepEqual(errors, []);
    if (applied === null) read.reject(new Error('offline'));
    else read.resolve([parseInstalledPlugin(pluginWith(applied ? { team: ['permission'] } : {}))]);
    await save;
    assert.deepEqual(errors, applied === null ? ['unknown'] : applied ? [] : ['failed']);
    assert.deepEqual(page.channelKinds('team'), applied ? ['permission'] : []);
    assert.equal(page.noticeWrites.size, 0);
    if (applied === null) await page.setChannelKind('team', 'error', true);
    assert.equal(requests.length, 1);
  }
});

test('subscription expiry is optional per computer and only a deliberate edit sends it', () => {
  const one = new LiveSessions('one', 'Mac');
  const two = new LiveSessions('two', 'Mac');
  const reply = (wire, request, choices) => wire.receive({ type: 'response', id: request.id, ok: true,
    result: { choices } }).notificationsState.choices;
  for (const value of [undefined, null, 'false', 0]) {
    assert.equal(reply(two, two.getNotifications(), { subscriptionExpiry: value }).subscriptionExpiry, undefined);
  }
  const first = reply(one, one.getNotifications(), { planLimits: true, subscriptionExpiry: false });
  assert.equal(first.subscriptionExpiry, false);
  assert.equal(reply(two, two.getNotifications(), { subscriptionExpiry: true }).subscriptionExpiry, true);
  const limit = one.setNotifications({ planLimits: false });
  assert.deepEqual(limit.params, { choices: { planLimits: false } });
  assert.equal(reply(one, limit, { planLimits: false, subscriptionExpiry: false }).subscriptionExpiry, false);
  for (const value of [true, false]) {
    const update = two.setNotifications({ subscriptionExpiry: value });
    assert.deepEqual(update.params, { choices: { subscriptionExpiry: value } });
    assert.equal(reply(two, update, update.params.choices).subscriptionExpiry, value);
  }
  assert.equal(first.subscriptionExpiry, false);
});

test('local replies, errors and routine notices follow the sending computer, even when the active host differs', async () => {
  const choices = { permission: true, turnEnded: false, errors: true, routines: false, tasks: false };
  const { store, read } = notifications(new Map(), { h1: choices, h2: { ...choices, turnEnded: true, errors: false }, old: {} });
  store.selectedHostId = 'h2';
  const events = [];
  store.onTurnCompleted = event => events.push([event.hostId, event.sessionOrigin, event.isError]);
  function finish(hostId, phase = 'idle', origin = 'session') {
    const s = { hostId, id: hostId + '/s', phase: 'running', status: 'running', origin, updatedAt: 10 };
    store.emitTurnCompletions(hostId, [s], [{ ...s, phase, status: 'ready', updatedAt: 20 }]);
  }
  finish('h1');
  await read();
  finish('old');
  finish('h1');
  finish('h1', 'error');
  finish('h2');
  finish('h2', 'error');
  finish('h2', 'idle', 'task');
  store.emitRoutineRunCompletion('h2', { routineId: 'r', status: 'succeeded' });
  await store.setHostNotificationsEnabled('h1', false);
  finish('h1', 'error');
  finish('h2');
  assert.deepEqual(events, [
    ['h1', 'session', false], ['old', 'session', false], ['h1', 'session', true],
    ['h2', 'session', false], ['h2', 'session', false],
  ]);
});

test('local waiting alerts resync on choices without removing approvals and questions from the inbox', async () => {
  const choices = { permission: true, turnEnded: false, errors: false, routines: false, tasks: false };
  const { store, read } = notifications(new Map(), { h1: choices, h2: { ...choices, permission: false, tasks: true } });
  const inbox = [
    { hostId: 'h1', kind: 'session', id: 'approve', request: { kind: 'permission' } },
    { hostId: 'h1', kind: 'bot_work', id: 'ask', request: { kind: 'question' } },
    { hostId: 'h2', kind: 'session', id: 'second' },
    { hostId: 'h2', kind: 'task', id: 'task' },
    { hostId: 'h1', kind: 'routine_run', id: 'routine' },
  ];
  store.globalNeedItems = () => inbox;
  let alerts;
  store.onNotificationStateChanged = items => { alerts = items.map(item => item.id); };
  store.syncNotificationsNow();
  assert.equal(alerts.length, 5);
  await read();
  store.syncNotificationsNow();
  assert.deepEqual(alerts, ['approve', 'ask', 'task']);
  await store.setHostNotificationsEnabled('h1', false);
  assert.notEqual(store.notifSyncTimer, -1);
  store.syncNotificationsNow();
  assert.deepEqual(alerts, ['task']);
  assert.equal(store.overviewBlockingBadgeCount(), 5);
});

test('expiry alerts respect the feature flag without changing local alerts for older computers', async () => {
  const expiry = { type: 'host:attention', raw: { kind: 'subscription-expiry' } };
  const routine = { type: 'host:attention', raw: { kind: 'routine-ended' } };
  for (const enabled of [false, true]) {
    const { store, read } = notifications(new Map(), {
      on: { subscriptionExpiry: true, turnEnded: false },
      off: { subscriptionExpiry: false, turnEnded: true },
      old: { turnEnded: true },
    }, 'a', enabled);
    await read();
    assert.equal(store.allowsHostSound('on', expiry), enabled);
    const withdrawal = { ...expiry, raw: { ...expiry.raw, level: 'soon', key: 'empty', items: [], title: '', body: '' } };
    assert.equal(store.allowsHostSound('off', withdrawal), enabled);
    assert.equal(store.allowsHostSound('on', routine), enabled);
    assert.equal(store.allowsHostSound('off', { ...expiry, raw: { ...expiry.raw, soundScenario: 'turnEnded' } }), false);
    assert.equal(store.allowsHostSound('old', expiry), false);
    assert.equal(store.allowsHostSound('old', routine), true);
  }
});

test('only enabled computers contribute pairing alerts and live attention sounds', async () => {
  const { store, read } = notifications(new Map(), {
    h1: { permission: false, turnEnded: true, device: false, routines: false },
    h2: { permission: true, turnEnded: false, device: true, routines: true },
  });
  const now = Date.now();
  for (const [index, hostId] of ['h1', 'h2'].entries()) {
    await store.pairingQueue.applyEvent({ hostId, hostName: hostId, platform: 'linux' }, {
      requestId: 1, request: { state: 'confirm', startedAt: now + index, expiresAt: now + 60000,
        device: { name: 'Phone', model: 'Phone', kind: 'harmonyos', known: false },
        code: '123456', deviceConfirmed: false },
    });
  }
  assert.equal(store.pairingNotificationSummary().totalPendingCards, 2);
  await read();
  const summary = store.pairingNotificationSummary();
  assert.equal(summary.totalPendingCards, 1);
  assert.equal(summary.primaryHostName, 'h2');
  assert.equal(store.pairingQueue.size, 2);
  assert.equal(store.allowsHostSound('h1', { type: 'host:attention', raw: { kind: 'permission' } }), false);
  assert.equal(store.allowsHostSound('h1', { type: 'host:attention', raw: { kind: 'routine-ended' } }), false);
  assert.equal(store.allowsHostSound('h2', { type: 'host:sound', raw: { scenario: 'turnEnded' } }), false);
  assert.equal(store.allowsHostSound('h2', { type: 'host:attention', raw: { kind: 'permission' } }), true);
});

test('a lost notification receipt blocks both the source switch and category writes until reconnect reads choices', async () => {
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const copy = await import('../main/ets/yuyu/YuyuServerCopy.ts');
  const disk = new Map();
  disk.disconnect = true;
  const { store, sent } = notifications(disk, { h1: { permission: true, turnEnded: true } });
  const { NotificationSource } = load('components/HostNotificationSources.ets', { tabComputers, ...kit, ...copy });
  const parts = { tabComputers, ...kit, ...copy, SUBSCRIPTION_DATES: false, scaledFont: n => n };
  Object.assign(parts, load('theme/HostAdminStrings.ets', parts));
  const { HostNotificationsSettingsPage } = load('pages/HostNotificationsSettingsPage.ets', parts);
  const props = { store, hostId: 'h1', palette: {}, strings: { language: 'en', connectionOffline: 'Offline' } };
  const source = open(NotificationSource, props);
  const details = open(HostNotificationsSettingsPage, props);
  await new Promise(setImmediate);
  await source.change(false);
  assert.match(source.status(), /check.*reconnect/i);
  assert.match(textOn(details), /check.*reconnect/i);
  store.hosts[0].signal = 'connected';
  await store.updateHostNotifications('h1', { permission: false });
  assert.equal(sent.length, 1);
  store.notifyHostConnectionChanged('h1');
  await new Promise(setImmediate);
  assert.equal(store.hostNotificationsEnabled('h1'), false);
  assert.equal(store.hostSwitchStatus('h1', 'notifications'), '');
  assert.equal(source.reading, 'ready');
  assert.equal(sent.length, 1);
  source.aboutToDisappear();
  details.aboutToDisappear();
});

test("a computer's settings are read where it keeps them", () => {
  const settings = parseHostSettings({
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: '  codex~b  ', sessionTitles: true },
    proxy: { mode: 'custom', url: 'http://127.0.0.1:7890', noProxy: 'localhost', applyToBrowser: true },
    terminal: { shellPath: '/bin/zsh' },
    git: { worktreeRoot: '/work/trees' },
    updates: { automatic: 'notify', channel: 'stable' },
    idleSessions: { release: 'never', outOfView: 5, inView: 15, limit: null },
  });
  assert.deepEqual(
    [settings.general.defaultAgent, settings.general.defaultAgentUnset, settings.general.lastUsedAgent],
    ['', 'last', 'codex~b'],
  );
  assert.deepEqual(settings.proxy, { mode: 'custom', url: 'http://127.0.0.1:7890', noProxy: 'localhost', applyToBrowser: true });
  assert.deepEqual(
    [settings.terminal.shellPath, settings.git.worktreeRoot, settings.updates.automatic, settings.idleSessions.release],
    ['/bin/zsh', '/work/trees', 'notify', 'never'],
  );
  const bare = parseHostSettings({});
  assert.deepEqual(
    [bare.proxy.mode, bare.general.defaultAgentUnset, bare.general.lastUsedAgent, bare.git.worktreeRoot],
    ['environment', undefined, undefined, ''],
  );
  for (const bad of ['', '   ', null, 123, false]) {
    assert.equal(parseHostSettings({ general: { lastUsedAgent: bad } }).general.lastUsedAgent, undefined);
  }

  const rule = { outOfView: 5, inView: 15, limit: null, now: false };
  assert.deepEqual(parseIdleReleaseState({ memory: 'plenty', rule, fallback: [] }).rule, { outOfView: 5, inView: 15, limit: null });
  assert.deepEqual(parseIdleReleaseState({ memory: 'plenty', rule: null, fallback: [] }).rule, undefined);
});

test("changes to a computer's settings name only what it takes", () => {
  // Anything beside the mode has the whole change refused, except with a proxy of one's own.
  assert.deepEqual(encodeHostSettingsPatch({ proxy: { mode: 'off', url: 'http://127.0.0.1:7890' } }), { proxy: { mode: 'off' } });
  assert.deepEqual(
    encodeHostSettingsPatch({ proxy: { mode: 'custom', url: 'http://127.0.0.1:7890' } }),
    { proxy: { mode: 'custom', url: 'http://127.0.0.1:7890', noProxy: '' } },
  );
  const patch = {
    general: { defaultAgent: null, defaultAgentUnset: 'ask' },
    terminal: { shellPath: null },
    git: { worktreeRoot: null },
    updates: { automatic: 'off' },
    idleSessions: { release: 'auto' },
    diagnostics: { verboseUntil: 1000 },
  };
  assert.deepEqual(encodeHostSettingsPatch(patch), patch);
});

const agentStatus = {
  id: 'claude-code~work', name: 'Work', harnessId: 'claude-code', harnessName: 'Claude Code', isDefault: false,
  state: 'ready', color: 'rose', apiKey: null, canLogout: false, account: { kind: 'account', label: 'Plan', email: null },
  binaryOverride: null, program: { command: 'claude', onPath: true },
  providers: [
    { id: 'one', name: 'One', methods: [{ type: 'key', label: 'API key' }], accounts: [{ id: null, label: 'Key', method: 'key' }] },
    { id: 'two', name: 'Two', methods: [{ type: 'oauth', label: 'Browser' }], accounts: [] },
  ],
};

test('an agent offers only what its computer takes for it', () => {
  const added = parseRichAgentStatus(agentStatus);
  assert.deepEqual([added.added, added.color, added.supportsApiKey, added.supportsLogout], [true, '#C0466C', false, false]);
  assert.deepEqual([added.takesProgram, added.program, added.binary], [true, 'claude', undefined]);
  assert.deepEqual(added.providers.map((p) => [p.takesKey, p.connected]), [[true, true], [false, false]]);

  const own = parseRichAgentStatus({
    ...agentStatus, id: 'codex', harnessId: 'codex', isDefault: true, color: undefined, program: null,
    apiKey: { set: false, providers: false }, canLogout: true,
  });
  assert.deepEqual([own.added, own.color, own.takesProgram, own.supportsApiKey, own.supportsLogout], [false, undefined, false, true, true]);
  // One a plugin brought leaves with the plugin.
  assert.equal(parseRichAgentStatus({ ...agentStatus, plugin: { id: 'p', name: 'P', icon: null } }).added, false);

  const single = parseRichAgentStatus({ ...agentStatus, id: 'gemini', harnessId: 'gemini', isDefault: true });
  assert.deepEqual(harnessesToAddTo([added, own, single]).map((a) => a.id), ['codex']);
});

test('an agent is turned off, and its new sessions get a mode, in the settings the computer keeps', () => {
  const settings = parseHostSettings({ disabledAgents: ['codex'], startModes: { codex: 'plan' } });
  assert.deepEqual([settings.disabledAgents, settings.startModes], [['codex'], { codex: 'plan' }]);
  assert.deepEqual(agentsTurnedOff(['codex'], 'gemini', false), ['codex', 'gemini']);
  assert.deepEqual(agentsTurnedOff(['codex'], 'codex', false), ['codex']);
  assert.deepEqual(agentsTurnedOff(['codex', 'gemini'], 'codex', true), ['gemini']);
  assert.deepEqual(encodeHostSettingsPatch({ disabledAgents: [], startModes: { codex: null } }), { disabledAgents: [], startModes: { codex: null } });
});

test('a mode for new sessions is offered only where the computer takes one', () => {
  assert.deepEqual(
    ['qoder', 'qoder-cn', 'claude-code', 'codex', 'deepseek', 'antigravity', 'grok', 'pi', 'omp', 'opencode', 'droid', 'gemini', 'added-by-a-plugin'].map((id) => takesStartMode(id)),
    [true, true, true, true, true, true, true, true, true, false, false, false, false],
  );
  const baseSettings = parseHostSettings({});
  const piOnSettings = parseHostSettings({ agents: { pi: { permissionModes: true } } });
  const piOffSettings = parseHostSettings({ agents: { pi: { permissionModes: false } } });
  assert.equal(baseSettings.agents, undefined);
  assert.equal(piOnSettings.agents?.pi?.permissionModes, true);
  assert.equal(piOffSettings.agents?.pi?.permissionModes, false);

  const modeConfig = {
    id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'default',
    choices: [
      { value: 'default', name: 'Ask' },
      { value: 'dontAsk', name: "Don't ask" },
      { value: 'acceptEdits', name: 'Accept edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'yolo', name: 'Full access' },
      { value: 'other', name: 'Other' },
      { value: '', name: 'Empty' },
      { value: 'a'.repeat(65), name: 'Too long' },
    ],
  };
  const opt = (agentId, config = [modeConfig]) => ({ agentId, config });
  for (const id of ['qoder', 'qoder-cn', 'qoder-cn~work']) {
    assert.deepEqual(startModeChoices(baseSettings, opt(id)).map((c) => c.value), ['default', 'acceptEdits', 'auto', 'yolo'], id);
    assert.deepEqual(startModeChoices(baseSettings, opt(id), '0.2.17'), [], `${id}@0.2.17`);
    assert.deepEqual(startModeChoices(baseSettings, opt(id), '0.2.18').map((c) => c.value), ['default', 'acceptEdits', 'auto', 'yolo'], `${id}@0.2.18`);
    assert.deepEqual(startModeChoices(baseSettings, opt(id), '0.2.19').map((c) => c.value), ['default', 'acceptEdits', 'auto', 'yolo'], `${id}@0.2.19`);
  }
  assert.deepEqual(
    startModeChoices(baseSettings, opt('codex')).map((c) => c.value),
    ['default', 'dontAsk', 'acceptEdits', 'auto', 'yolo', 'other'],
  );
  assert.deepEqual(
    startModeChoices(baseSettings, opt('codex'), '0.2.17').map((c) => c.value),
    ['default', 'dontAsk', 'acceptEdits', 'auto', 'yolo', 'other'],
  );
  assert.deepEqual(startModeChoices(baseSettings, opt('pi')), []);
  assert.deepEqual(startModeChoices(piOffSettings, opt('pi')), []);
  assert.deepEqual(
    startModeChoices(piOnSettings, opt('pi')).map((c) => c.value),
    ['default', 'dontAsk', 'acceptEdits', 'auto', 'yolo', 'other'],
  );
  assert.deepEqual(startModeChoices(baseSettings, opt('opencode')), []);
  assert.deepEqual(startModeChoices(baseSettings, opt('qoder', [{ ...modeConfig, category: 'model' }])), []);
  assert.deepEqual(startModeChoices(baseSettings, opt('qoder', [])), []);

  // Verify HostAgentDetailPage filters Qoder/Pi choices and keeps an unlisted stored start mode visible.
  const pageParts = {
    ...kit, ...load('theme/HostAdminStrings.ets'), ...load('theme/ProvidersThemesStrings.ets'),
    SUBSCRIPTION_DATES, startModeChoices, takesStartMode, yuyuAgentText, showAppToast() {},
    securityLock: { snapshot: () => ({ locked: false }), mayChooseFullAccess: async () => true },
    fullAccessVerifyPrompt: () => '',
    scaledFont: size => size, LengthMetrics: { vp: size => size },
  };
  const { HostAgentDetailPage } = load('pages/HostAgentDetailPage.ets', pageParts);
  const sent = [];
  const renderPage = (agentId, harnessId, settings, config = [modeConfig], version = undefined) => {
    const store = {
      hostRichAgentsByHost: { h1: [parseRichAgentStatus({ id: agentId, name: agentId, harnessId, isDefault: true, state: 'ready' })] },
      hostSettingsByHost: { h1: settings },
      agentOptionsByHost: { h1: [{ agentId, config }] },
      hostEnvironmentByHost: {}, hostDetailsByHost: version ? { h1: { version } } : {}, hostAdminRevision: 1, textSizeIndex: 2,
      hostById() {}, hostSignal: () => 'connected', hostConnectionGeneration: () => 1, offersCodexDeviceSignInFor: () => false,
      async updateHostSettingsPatch(id, patch) { sent.push([id, patch]); },
      async refreshHostAgents() {}, async refreshHostEnvironment() {}, async refreshAgentOptions() {},
      async refreshHostSettings() {}, async fetchHostAutoCompact() {},
    };
    return open(HostAgentDetailPage, { store, hostId: 'h1', agentId, palette: {}, strings: { language: 'en' } });
  };
  // Pi off hides mode picker; Pi on shows it.
  const piOffView = renderPage('pi', 'pi', piOffSettings);
  assert.ok(!controls(piOffView).some((c) => c.label === 'Default'));
  const piOnView = renderPage('pi', 'pi', piOnSettings);
  assert.ok(controls(piOnView).some((c) => c.label === 'Default'));
  assert.ok(controls(piOnView).some((c) => c.label === 'Auto'));
  // Qoder shows only the 4 allowed choices plus Default, and keeps an unlisted stored mode ("dontAsk") visible as chosen.
  const qoderView = renderPage('qoder', 'qoder', parseHostSettings({ startModes: { qoder: 'dontAsk' } }));
  const qoderLabels = controls(qoderView).map((c) => c.label);
  assert.ok(qoderLabels.includes('Ask') && qoderLabels.includes('Accept edits') && qoderLabels.includes('Auto') && qoderLabels.includes('Full access'));
  assert.ok(!qoderLabels.includes('Other'));
  assert.ok(qoderLabels.includes("Don't ask"));
  assert.equal(qoderView.storedUnlistedStartModeLabel(), "Don't ask");
  // An unlisted custom stored mode not even in raw choices keeps its raw name.
  const customView = renderPage('qoder', 'qoder', parseHostSettings({ startModes: { qoder: 'legacy-mode' } }));
  assert.ok(controls(customView).some((c) => c.label === 'legacy-mode'));
  assert.equal(customView.storedUnlistedStartModeLabel(), 'legacy-mode');
  // Qoder on a 0.2.17 host hides start-mode choices and refuses setStartMode writes; 0.2.18+ shows them.
  const qoderOldView = renderPage('qoder', 'qoder', parseHostSettings({}), [modeConfig], '0.2.17');
  assert.ok(!controls(qoderOldView).some((c) => c.label === 'Default'));
  qoderOldView.setStartMode('auto');
  qoderOldView.setStartMode('');
  assert.deepEqual(sent, []);
  const qoder018View = renderPage('qoder', 'qoder', parseHostSettings({}), [modeConfig], '0.2.18');
  assert.ok(controls(qoder018View).some((c) => c.label === 'Auto'));

  // A reconnect updates the summary before the old details are read again.
  let version = ' 0.2.18 ';
  qoderOldView.store.hostById = id => ({ version: id === 'h1' ? version : '0.2.17' });
  const auto = controls(qoderOldView).find(choice => choice.label === 'Auto');
  assert.ok(auto);
  version = '0.2.17';
  auto.press();
  assert.deepEqual(sent, []);
  qoder018View.store.hostById = () => ({ version });
  assert.ok(!controls(qoder018View).some(choice => choice.label === 'Auto'));
  version = '   ';
  assert.ok(controls(qoder018View).some(choice => choice.label === 'Auto'));
  assert.equal(qoderOldView.hostVersion(), '0.2.17');
  qoderOldView.store.hostDetailsByHost = {};
  assert.equal(qoderOldView.hostVersion(), undefined);
});

test('the sheets of the pages for agents bring their own close button, so the system adds none', async () => {
  const sheets = sheetsIn();
  for (const name of ['HostAgentsPage', 'HostAgentDetailPage', 'HostHarnessesPage']) {
    const bindings = sheets.filter(({ file }) => file === `pages/${name}.ets`);
    assert.ok(bindings.length > 0, name);
    for (const { options } of bindings) assert.match(options, /\bshowClose\s*:\s*false\b/, name);
    if (name === 'HostHarnessesPage') {
      // The page loader erases ArkUI's two-way binding marker.
      const log = bindings.find(({ content }) => content === 'LogSheetModal');
      assert.ok(log, name);
      assert.match(log.options, /\.bindSheet\(\s*\$\$this\.showLogSheet\s*,/);
    }
  }

  const copied = [];
  const parts = {
    ...kit, ...load('theme/HostAdminStrings.ets'), ...load('theme/ProvidersThemesStrings.ets'),
    SUBSCRIPTION_DATES, startModeChoices, takesStartMode, yuyuAgentText, showAppToast() {},
    scaledFont: size => size, LengthMetrics: { vp: size => size },
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain', createData: (type, text) => ({ type, text }),
      getSystemPasteboard: () => ({ async setData(data) { copied.push(data); } }),
    },
  };
  const { HarnessLogSheet } = load('components/AgentKeySheet.ets', parts);
  const press = (view, label) => {
    const buttons = controls(view).filter(button => button.label === label);
    assert.equal(buttons.length, 1, label);
    buttons[0].press();
  };
  for (const [name, entry] of [
    ['HostAgentDetailPage', 'View install log chevron-right'],
    ['HostHarnessesPage', 'View install log'],
  ]) {
    const Page = load(`pages/${name}.ets`, { ...parts, HarnessLogSheet })[name];
    const wire = new LiveSessions('h1', 'Mac');
    const agent = { id: 'gemini', name: 'Gemini', harnessId: 'gemini', isDefault: true, state: 'ready' };
    const task = { kind: 'install', state: 'running', progress: ['starting', 'last line'] };
    const store = {
      hostRichAgentsByHost: {}, hostSettingsByHost: {}, hostEnvironmentByHost: {}, textSizeIndex: 2,
      hostById() {}, hostSignal: () => 'connected', offersCodexDeviceSignInFor: () => false,
      async refreshHostAgents() {}, async refreshHostEnvironment() {}, async refreshAgentOptions() {},
      async refreshHostSettings() {}, async fetchHostAutoCompact() {},
    };
    const report = current => {
      const status = { ...agent, task: current };
      store.hostRichAgentsByHost.h1 = [wire.receive({ type: 'agent.status', status }).richAgentChanged];
    };
    report(task);
    const page = open(Page, { store, hostId: 'h1', agentId: agent.id, palette: {}, strings: { language: 'en' } });
    const binding = () => {
      const logs = all(page, 'Column').map(c => c.bindSheet).filter(args => args?.[1] === page.LogSheetModal);
      assert.equal(logs.length, 1, name);
      assert.equal(logs[0][2].showClose, false, name);
      return logs[0];
    };
    const mounted = () => mountedComponent(page, HarnessLogSheet);
    assert.equal(binding()[0], false, name);
    press(page, entry);
    const log = mounted();
    assert.ok(log, name);
    assert.deepEqual(controls(log).map(c => c.label), ['Close', 'Copy log', 'Cancel task']);

    // The wire clears the task. The open sheet owns the last output until dismissed.
    report(null);
    assert.equal(binding()[0], true, name);
    assert.equal(mounted(), log, name);
    assert.equal(log.task, undefined);
    assert.deepEqual(controls(log).map(c => c.label), ['Close', 'Copy log']);
    assert.ok(!controls(page).some(c => c.label === entry));
    press(log, 'Copy log');
    await noticeTick();
    assert.deepEqual(copied.splice(0), [{ type: 'text/plain', text: 'starting\nlast line' }]);
    press(log, 'Close');
    assert.equal(binding()[0], false, name);
    assert.equal(mounted(), undefined, name);

    report(task);
    press(page, entry);
    assert.ok(mounted(), name);
    report(null);
    assert.ok(mounted(), name);
    store.hostRichAgentsByHost.h1 = [];
    assert.equal(mounted(), undefined, name);
    if (name === 'HostAgentDetailPage') {
      // The detail must dismiss the sheet itself, even if its builder would render nothing.
      const [visible, , options] = binding();
      assert.equal(visible, false);
      assert.equal(typeof options.onDisappear, 'function');
      options.onDisappear();
      report(task);
      assert.equal(binding()[0], false);
      assert.equal(mounted(), undefined);
    }
  }
});

test('changes to an agent have the shape the computer takes', () => {
  const wire = new LiveSessions();
  const sent = (request) => [request.method, request.params];
  assert.deepEqual(sent(wire.addAgent('codex', 'Work', null)), ['settings.addAgent', { harnessId: 'codex', name: 'Work', folder: null }]);
  assert.deepEqual(sent(wire.setAgentBinary('codex', '/opt/codex')), ['settings.setAgentBinary', { harnessId: 'codex', path: '/opt/codex' }]);
  assert.deepEqual(sent(wire.setAgentColor('codex~work', 'teal')), ['settings.setAgentColor', { agentId: 'codex~work', color: 'teal' }]);
  assert.deepEqual(AGENT_DOT_COLORS.map((c) => c.id), ['teal', 'violet', 'amber', 'rose', 'green', 'slate']);
  assert.deepEqual(sent(wire.setAutoCompact('codex', null, null)), ['agents.setAutoCompact', { agentId: 'codex', change: { model: null, value: null } }]);

  const asked = wire.autoCompactSettings('codex');
  assert.deepEqual(sent(asked), ['agents.autoCompact', { agentId: 'codex' }]);
  const answer = { unit: 'percent', min: 10, max: 100, all: 85, allOther: null, models: null, file: null };
  const { autoCompactSettings } = wire.receive({ type: 'response', id: asked.id, result: answer });
  assert.deepEqual([autoCompactSettings.unit, autoCompactSettings.all], ['percent', 85]);
});

test('detailed records are turned on and off in the settings of the computer', () => {
  assert.deepEqual(encodeHostSettingsPatch({ diagnostics: { verboseUntil: null } }), { diagnostics: { verboseUntil: null } });
  // What the page shows is read from the settings too, as the status says nothing of it.
  const read = path => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
  const store = read('state/AppStore.ets');
  const from = store.indexOf('async setDiagnosticsVerbose(');
  const set = store.slice(from, store.indexOf('\n  }', from));
  assert.match(set, /verboseUntil: verbose \? .+ : null/);
  assert.doesNotMatch(set, /clearDiagnosticsVerbose/);
  const section = read('components/HostDiagnosticsSection.ets');
  assert.match(section, /hostSettingsByHost\[this\.hostId\]\?\.diagnostics\?\.verboseUntil/);
  assert.match(section, /canClearVerbose === true && !isHostVerboseActive/);
});

function notificationAccounts() {
  const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'a' } } } };
  const { store } = openApp(new Map(), { accountSession, relayRegions: { accountChanged() {} } });
  store.botShareQueue = () => ({ accountChanged() {} });
  store.closePairingSheet = store.refreshDevices = () => {};
  const host = { id: 'h1', hostKey: 'h1', name: 'Private Mac', platform: 'darwin', route: 'direct', addresses: [], account: 'a' };
  store.connections.get('h1').accountChanged = () => {
    if (accountSession.state.reading.account.id === 'a') store.showHost(host, 'connected');
    else store.showHost(host, 'unreachable', 'other_account');
  };
  store.accountChanged();
  store.sessions = [{ id: 'h1/private-session', hostId: 'h1', title: 'Private title' }];
  const muted = ['private-session', 'private-id'];
  const state = { signedIn: true, choices: { permission: true, turnEnded: false, errors: false, muted } };
  store.mutedSessionsByHost.h1 = muted;
  store.hostNotificationsByHost.h1 = state;
  function change() {
    accountSession.state.reading.account.id = 'b';
    store.accountChanged();
  }
  return { store, state, muted, change };
}

test('changing accounts clears the notification choices and muted sessions and ignores late replies', async () => {
  const { store, state, muted, change } = notificationAccounts();
  store.accountChanged();
  assert.deepEqual(store.mutedSessionsByHost.h1, muted);
  const read = Promise.withResolvers();
  store.clients.get('h1').call = () => read.promise;
  const loading = store.refreshHostNotifications('h1');
  const writing = store.setSessionMuted('h1/private-id', false);
  change();
  assert.equal(store.hosts[0].connectionReason, 'other_account');
  assert.deepEqual(store.mutedSessionsByHost, {});
  assert.deepEqual(store.hostNotificationsByHost, {});
  const reply = { notificationsState: state, mutedSessions: muted };
  store.receiveUpdate('h1', reply);
  read.resolve(reply);
  await loading;
  assert.equal(await writing, false);
  assert.deepEqual(store.mutedSessionsByHost, {});
  assert.deepEqual(store.hostNotificationsByHost, {});
});

test('notification rows and detail reject a different account even on a stale click or a failed refresh', async () => {
  const { store, state, change } = notificationAccounts();
  const copy = await import('../main/ets/yuyu/YuyuServerCopy.ts');
  const parts = {
    ...kit, ...copy, tabComputers, SUBSCRIPTION_DATES: false, scaledFont: n => n,
    emptyNotificationSnapshot: () => ({ loaded: true, enabled: true }),
    notificationController: { refreshPermission: async () => true }, toastFailure() {},
  };
  Object.assign(parts, load('theme/HostAdminStrings.ets', parts), load('theme/ProvidersThemesStrings.ets', parts));
  const { HostNotificationSources } = load('components/HostNotificationSources.ets', parts);
  const { HostNotificationsSettingsPage } = load('pages/HostNotificationsSettingsPage.ets', parts);
  const calls = [];
  store.refreshHostNotificationState = async () => { calls.push('read'); throw new Error('offline'); };
  store.updateHostNotifications = async () => calls.push('write');
  const props = { store, palette: {}, strings: { language: 'en', connectionOffline: 'Offline' } };
  const sources = open(HostNotificationSources, { ...props, openDetails: id => calls.push(id) });
  const detail = open(HostNotificationsSettingsPage, { ...props, hostId: 'h1' });
  await noticeTick();
  assert.match(textOn(detail), /Private title/);
  const row = controls(sources).find(it => it.label.includes('Private Mac'));
  const unmute = controls(detail).find(it => it.label.includes('Unmute'));
  assert.ok(row && unmute);
  calls.length = 0;
  change();
  store.hostNotificationsByHost.h1 = state;
  row.press();
  unmute.press();
  const direct = open(HostNotificationsSettingsPage, { ...props, hostId: 'h1' });
  await noticeTick();
  assert.doesNotMatch(textOn(sources) + textOn(detail) + textOn(direct), /Private Mac|Private title|private-id/);
  assert.match(textOn(sources), /No paired computers/);
  assert.deepEqual(calls, []);
  store.hosts = [...store.hosts, { id: 'h2', name: 'Current Mac', signal: 'offline' }];
  assert.match(textOn(sources), /Current Mac/);
  assert.doesNotMatch(textOn(sources), /Private Mac/);
  for (const page of [detail, direct]) page.aboutToDisappear();
});

test('harness uninstall encodes agents patch, respects install state, and writes uninstalled setting', async () => {
  assert.deepEqual(
    encodeHostSettingsPatch({ agents: { antigravity: { uninstalled: true, enabled: false } } }),
    { agents: { antigravity: { uninstalled: true, enabled: false } } },
  );

  // Not-installed and already-uninstalled default harnesses must not advertise supportsUninstall.
  const notInstalled = parseRichAgentStatus({
    id: 'antigravity',
    name: 'Google Antigravity',
    harnessId: 'antigravity',
    isDefault: true,
    registered: true,
    uninstalled: false,
    state: 'not-installed',
    cli: { command: 'agy', installed: null },
    package: null,
    release: null,
    binaryOverride: null,
  });
  assert.equal(notInstalled.supportsUninstall, false);

  const alreadyUninstalled = parseRichAgentStatus({
    id: 'codex',
    name: 'Codex',
    harnessId: 'codex',
    isDefault: true,
    registered: false,
    uninstalled: true,
    state: 'ready',
    cli: { command: 'codex', installed: { path: '/usr/local/bin/codex', version: '1.0.0' } },
  });
  assert.equal(alreadyUninstalled.supportsUninstall, false);

  const installedCli = parseRichAgentStatus({
    id: 'codex',
    name: 'Codex',
    harnessId: 'codex',
    isDefault: true,
    registered: true,
    uninstalled: false,
    state: 'ready',
    cli: { command: 'codex', installed: { path: '/usr/local/bin/codex', version: '1.0.0' } },
  });
  assert.equal(installedCli.supportsUninstall, true);

  // LiveSessions.uninstallAgent sends removeProgram and parses program-uninstall errors.
  const wire = new LiveSessions();
  const req = wire.uninstallAgent('antigravity');
  assert.deepEqual([req.method, req.params], ['agents.uninstall', { agentId: 'antigravity', removeProgram: false }]);
  const resp = wire.receive({ type: 'response', id: req.id, result: { command: 'brew uninstall agy', error: 'cli busy' } });
  assert.equal(resp.agentUninstallError, 'cli busy');

  // Uninstall sequence calls agents.uninstall -> settings.removeAgent for registered agents -> settings.update uninstalled.
  const steps = [];
  const allAgents = [
    { id: 'codex', harnessId: 'codex', registered: true },
    { id: 'codex~work', harnessId: 'codex', registered: true },
    { id: 'codex~off', harnessId: 'codex', registered: false },
    { id: 'claude-code', harnessId: 'claude-code', registered: true },
  ];
  const err = await runHostHarnessUninstall('codex', allAgents, {
    uninstall: async (id, removeProgram) => { steps.push(['uninstall', id, removeProgram]); return 'cli failed'; },
    removeAgent: async (id) => { steps.push(['removeAgent', id]); },
    markUninstalled: async (id) => { steps.push(['markUninstalled', id]); },
  }, false);
  assert.equal(err, 'cli failed');
  assert.deepEqual(steps, [
    ['uninstall', 'codex', false],
    ['removeAgent', 'codex'],
    ['removeAgent', 'codex~work'],
    ['markUninstalled', 'codex'],
  ]);

  // Failing settings.update surfaces the error instead of succeeding silently.
  await assert.rejects(
    () => runHostHarnessUninstall('codex', allAgents, {
      uninstall: async () => undefined,
      removeAgent: async () => {},
      markUninstalled: async () => { throw new Error('settings refused'); },
    }, false),
    /settings refused/,
  );

  // Verify AppStore.uninstallHostAgent and HostAgentDetailPage wire the flow and surface failures.
  const read = path => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
  const store = read('state/AppStore.ets');
  const fnStart = store.indexOf('async uninstallHostAgent(');
  const fnBody = store.slice(fnStart, store.indexOf('\n  }', fnStart));
  assert.match(fnBody, /runHostHarnessUninstall/);
  assert.match(fnBody, /uninstalled:\s*true/);
  const page = read('pages/HostAgentDetailPage.ets');
  assert.match(page, /this\.change\([\s\S]*?uninstallHostAgent/);
});

test('OpenCode provider connection respects account needsAuth and legacy hosts without the field', () => {
  const parsed = parseRichAgentStatus({
    id: 'opencode', name: 'OpenCode', harnessId: 'opencode', isDefault: true, state: 'ready',
    providers: [
      {
        id: 'expired-only', name: 'Expired Only',
        methods: [{ type: 'oauth', label: 'Sign in' }],
        accounts: [{ id: 'c1', label: 'Work', method: 'oauth', needsAuth: true }],
      },
      {
        id: 'mixed', name: 'Mixed',
        methods: [{ type: 'oauth', label: 'Sign in' }],
        accounts: [
          { id: 'c1', label: 'Expired', method: 'oauth', needsAuth: true },
          { id: 'c2', label: 'Active', method: 'oauth', needsAuth: false, active: true },
        ],
      },
      {
        id: 'all-expired', name: 'All Expired',
        methods: [{ type: 'oauth', label: 'Sign in' }],
        accounts: [
          { id: 'c1', label: 'One', method: 'oauth', needsAuth: true },
          { id: 'c2', label: 'Two', method: 'oauth', needsAuth: true },
        ],
      },
      {
        id: 'legacy', name: 'Legacy',
        methods: [{ type: 'key', label: 'API key' }],
        accounts: [{ id: 'c1', label: 'Key', method: 'key' }],
      },
      {
        id: 'empty', name: 'Empty',
        methods: [{ type: 'oauth', label: 'Sign in' }],
        accounts: [],
      },
    ],
  });

  const byId = new Map(parsed.providers.map((p) => [p.id, p]));
  assert.equal(byId.get('expired-only').connected, false);
  assert.equal(byId.get('expired-only').accounts[0].needsAuth, true);
  assert.equal(byId.get('mixed').connected, true);
  assert.deepEqual(byId.get('mixed').accounts.map((a) => a.needsAuth), [true, false]);
  assert.equal(byId.get('all-expired').connected, false);
  assert.equal(byId.get('legacy').connected, true);
  assert.equal(byId.get('legacy').accounts[0].needsAuth, undefined);
  assert.equal(byId.get('empty').connected, false);
});

test('Antigravity hides threshold changes on older Yuyu computers and keeps other agent settings', async () => {
  const { HostAgentDetailPage } = load('pages/HostAgentDetailPage.ets', kit);
  const sent = [];
  let summaryVersion = '';
  const store = {
    hostDetailsByHost: {}, hostSettingsByHost: { h1: parseHostSettings({}) },
    hostById: () => ({ version: summaryVersion }), hostSignal: () => 'connected',
    async updateHostSettingsPatch(id, patch) { sent.push([id, encodeHostSettingsPatch(patch)]); },
  };
  const page = Object.assign(new HostAgentDetailPage.struct(), {
    store, hostId: 'h1', agentId: 'antigravity', strings: { language: 'en' },
  });
  for (const version of ['0.2.14', '0.2.15', '0.2.16', '0.2.17', '0.2.18-rc.1', '0.0.0', 'unknown']) {
    store.hostDetailsByHost.h1 = { version };
    assert.equal(page.agyAutoCompactSupported(), false, version);
    await page.setAgyAutoCompact(75);
  }
  assert.deepEqual(sent, []);
  store.hostDetailsByHost.h1 = { version: '0.2.18' };
  summaryVersion = '0.2.17';
  assert.equal(page.agyAutoCompactSupported(), false);
  await page.setAgyAutoCompact(75);
  assert.deepEqual(sent, []);
  summaryVersion = '0.2.18';
  store.hostDetailsByHost.h1 = { version: '0.2.17' };
  assert.equal(page.agyAutoCompactSupported(), true);
  await page.setAgyAutoCompact(false);
  assert.deepEqual(sent, [['h1', { agents: { antigravity: { autoCompactThreshold: false } } }]]);
  const agents = { antigravity: { enabled: true, autoCompactThreshold: 75 }, codex: { uninstalled: true } };
  assert.deepEqual(encodeHostSettingsPatch({ agents }), { agents });
});

test('idleSessions.compact* and agents.antigravity.autoCompactThreshold parse and encode cleanly', () => {
  // Older host omits compact* fields and agents.antigravity.autoCompactThreshold: keep undefined so UI gates hide them.
  const older = parseHostSettings({
    idleSessions: { release: 'auto', outOfView: 5, inView: 30, limit: null },
    agents: { antigravity: { name: 'Agy' } },
  });
  assert.equal(older.idleSessions.release, 'auto');
  assert.equal(older.idleSessions.compact, undefined);
  assert.equal(older.idleSessions.compactMinPercent, undefined);
  assert.equal(older.idleSessions.compactLeadMinutes, undefined);
  assert.equal(older.idleSessions.compactShortCache, undefined);
  assert.equal(older.agents, undefined);
  assert.equal(hostSupportsAgyAutoCompact('0.1.108', older), false);

  // Newer host sends idle compact policy fields and Antigravity numeric threshold.
  const newer = parseHostSettings({
    idleSessions: {
      release: 'auto',
      compact: true,
      compactMinPercent: 60,
      compactLeadMinutes: 10,
      compactShortCache: true,
    },
    agents: {
      antigravity: { autoCompactThreshold: 75 },
      codex: { autoCompactThreshold: 5 }, // out of range ignored
    },
  });
  assert.deepEqual(newer.idleSessions, {
    release: 'auto',
    compact: true,
    compactMinPercent: 60,
    compactLeadMinutes: 10,
    compactShortCache: true,
  });
  assert.deepEqual(newer.agents, { antigravity: { autoCompactThreshold: 75 } });
  assert.equal(hostSupportsAgyAutoCompact('0.1.108', newer), true);

  // Explicit false disables Antigravity threshold compaction and still signals field presence.
  const disabledAgy = parseHostSettings({
    agents: { antigravity: { autoCompactThreshold: false } },
  });
  assert.deepEqual(disabledAgy.agents, { antigravity: { autoCompactThreshold: false } });
  assert.equal(hostSupportsAgyAutoCompact('0.1.108', disabledAgy), true);

  // Partial idleSessions patches omit undefined keys so older hosts never reject unknown fields.
  assert.deepEqual(encodeHostSettingsPatch({ idleSessions: { compact: true } }), { idleSessions: { compact: true } });
  assert.deepEqual(
    encodeHostSettingsPatch({ idleSessions: { compactMinPercent: 70, compactLeadMinutes: 5, compactShortCache: false } }),
    { idleSessions: { compactMinPercent: 70, compactLeadMinutes: 5, compactShortCache: false } },
  );
  assert.deepEqual(
    encodeHostSettingsPatch({ agents: { antigravity: { autoCompactThreshold: false } } }),
    { agents: { antigravity: { autoCompactThreshold: false } } },
  );
  assert.deepEqual(
    encodeHostSettingsPatch({ agents: { antigravity: { autoCompactThreshold: 80 } } }),
    { agents: { antigravity: { autoCompactThreshold: 80 } } },
  );
  assert.deepEqual(
    encodeHostSettingsPatch({ agents: { antigravity: { autoCompactThreshold: null } } }),
    { agents: { antigravity: { autoCompactThreshold: null } } },
  );
  assert.deepEqual(
    encodeHostSettingsPatch({ agents: { antigravity: { enabled: true } } }),
    { agents: { antigravity: { enabled: true } } },
  );
});

test('LiveSessions parses compaction entry status & trigger and SessionStrings formats bilingual labels', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const [, openReq] = wire.openSession('s1');
  const opened = wire.receive({
    type: 'response',
    id: openReq.id,
    result: {
      session: { id: 's1', agentId: 'antigravity', status: 'ready', projectPath: '/repo' },
      seq: 4,
      entries: [
        { id: 'c1', kind: 'compaction', at: 1000, status: 'in_progress', summary: '', trigger: 'threshold' },
        { id: 'c2', kind: 'compaction', at: 2000, status: 'completed', summary: 'Kept key state', trigger: 'idle' },
        { id: 'c3', kind: 'compaction', at: 3000, status: 'completed', summary: '', trigger: 'user' },
        { id: 'c4', kind: 'compaction', at: 4000, status: 'failed', summary: '' },
      ],
    },
  });
  const [c1, c2, c3, c4] = opened.thread.entries;
  assert.deepEqual(c1.compaction, { status: 'in_progress', trigger: 'threshold' });
  assert.equal(c1.streaming, true);
  assert.deepEqual(c2.compaction, { status: 'completed', trigger: 'idle' });
  assert.equal(c2.streaming, false);
  assert.equal(c2.text, 'Kept key state');
  assert.deepEqual(c3.compaction, { status: 'completed', trigger: 'user' });
  assert.deepEqual(c4.compaction, { status: 'failed' });

  // Live entry.update transitions compaction status while preserving trigger.
  const patched = wire.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 's1',
        seq: 5,
        patches: [
          { op: 'entry.update', id: 'c1', changes: { status: 'completed', summary: 'Done' } },
        ],
      },
    },
  });
  const updated = patched.thread.entries.find((e) => e.id === 'c1');
  assert.deepEqual(updated.compaction, { status: 'completed', trigger: 'threshold' });
  assert.equal(updated.streaming, false);
  assert.equal(updated.text, 'Done');

  // Verify bilingual compactionLabel copy in SessionStrings.ets across triggers and statuses.
  const stringsSource = stripTypeScriptTypes(
    readFileSync(new URL('../main/ets/theme/SessionStrings.ets', import.meta.url), 'utf8'),
  ).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const compactionLabel = new Function(...Object.keys(kit), `${stringsSource}\nreturn compactionLabel;`)(...Object.values(kit));

  assert.equal(compactionLabel('in_progress', 'idle', 'en'), 'Compacting context automatically while idle…');
  assert.equal(compactionLabel('completed', 'idle', 'zh-CN'), '空闲时已自动压缩上下文');
  assert.equal(compactionLabel('failed', 'idle', 'en'), "Couldn't compact the context automatically while idle");
  assert.equal(compactionLabel('cancelled', 'idle', 'zh-CN'), '已取消空闲时的自动压缩');
  assert.equal(compactionLabel('in_progress', 'threshold', 'en'), 'Context reached threshold, compacting automatically…');
  assert.equal(compactionLabel('completed', 'threshold', 'zh-CN'), '上下文已达阈值，已自动压缩');
  assert.equal(compactionLabel('failed', 'threshold', 'en'), "Couldn't compact the context automatically at threshold");
  assert.equal(compactionLabel('cancelled', 'threshold', 'zh-CN'), '已取消阈值触发的自动压缩');
  assert.equal(compactionLabel('completed', 'user', 'en'), 'Context compacted at your request');
  assert.equal(compactionLabel('completed', 'user', 'zh-CN'), '已按你的要求压缩上下文');
  assert.equal(compactionLabel('completed', undefined, 'en'), 'Context compacted');
  assert.equal(compactionLabel('completed', 'unknown_future', 'zh-CN'), '上下文已压缩');
  assert.equal(compactionLabel('failed', undefined, 'en'), "Couldn't compact the context");
  assert.equal(compactionLabel('cancelled', undefined, 'zh-CN'), '已取消压缩');
});

test('SessionUsage and LiveSessions apply autoCompactWindow as the effective context cap', () => {
  assert.equal(kit.effectiveContextSize({ used: 467_000, size: 1_000_000, autoCompactWindow: 500_000 }), 500_000);
  assert.equal(kit.effectiveContextSize({ used: 467_000, size: 1_000_000 }), 1_000_000);
  assert.equal(kit.effectiveContextSize({ used: 100_000, size: 200_000, autoCompactWindow: 500_000 }), 200_000);
  assert.equal(kit.effectiveContextSize(undefined), 0);

  const wire = new LiveSessions('h1', 'Mac');
  const [, openReq] = wire.openSession('s-compact');
  const opened = wire.receive({
    type: 'response',
    id: openReq.id,
    result: {
      session: {
        id: 's-compact',
        agentId: 'claude-code',
        status: 'ready',
        projectPath: '/repo',
        usage: { used: 467_000, size: 1_000_000, autoCompactWindow: 500_000 },
      },
      seq: 1,
      entries: [],
    },
  });
  assert.equal(opened.thread.usage.size, 1_000_000);
  assert.equal(opened.thread.usage.autoCompactWindow, 500_000);
  assert.equal(Math.round(opened.thread.contextPercent), 93);

  const summaryRes = wire.receive({
    type: 'event',
    event: {
      type: 'session.summary',
      summary: {
        id: 's-compact',
        agentId: 'claude-code',
        status: 'ready',
        updatedAt: 2000,
        usage: { used: 467_000, size: 1_000_000, autoCompactWindow: 500_000 },
      },
    },
  });
  assert.equal(Math.round(summaryRes.sessions[0].contextPercent), 93);
});

test('LiveSessions skips malformed session rows and removed IDs without dropping valid updates, preserves existing full-list rows with readable IDs, and still rejects non-list replies', () => {
  const wire = new LiveSessions('h1', 'Mac');

  // 1. Full list with 3 rows where 1 is corrupt -> receives the 2 valid rows.
  const req1 = wire.listSessions();
  const res1 = wire.receive({
    type: 'response',
    id: req1.id,
    result: {
      revision: 10,
      full: true,
      changed: [
        { id: 's1', agentId: 'claude', title: 'First', status: 'ready', updatedAt: 100 },
        { id: 's-bad', agentId: '', status: 'ready', updatedAt: 110 },
        { id: 's2', agentId: 'codex', title: 'Second', status: 'running', updatedAt: 120 },
      ],
      removed: [],
    },
  });
  assert.equal(wire.listRevision, 10);
  assert.deepEqual(res1.sessions.map(s => s.id).sort(), ['s1', 's2']);

  // 2. Full reload where an existing session (s2) is malformed but its id is readable -> preserved instead of deleted; unreadable row skipped.
  const req2 = wire.listSessions();
  const res2 = wire.receive({
    type: 'response',
    id: req2.id,
    result: [
      { id: 's1', agentId: 'claude', title: 'First v2', status: 'ready', updatedAt: 130 },
      { id: 's2', agentId: 'codex', usage: 'corrupt', updatedAt: 140 },
      null,
      { agentId: 'claude', title: 'No id' },
    ],
  });
  assert.deepEqual(res2.sessions.map(s => s.id).sort(), ['s1', 's2']);
  assert.equal(res2.sessions.find(s => s.id === 's1')?.title, 'First v2');
  assert.equal(res2.sessions.find(s => s.id === 's2')?.title, 'Second');

  // 3. Delta with 1 malformed row and 1 malformed removed id -> valid change updates, valid removal deletes, revision advances.
  const req3 = wire.listSessions(10);
  const res3 = wire.receive({
    type: 'response',
    id: req3.id,
    result: {
      revision: 12,
      full: false,
      changed: [
        { id: 's1', agentId: 'claude', title: 'First v3', status: 'closed', updatedAt: 150 },
        { id: 's3', agentId: 'claude', usage: 42 },
        'not-an-object',
      ],
      removed: ['s2', null, '', 99],
    },
  });
  assert.equal(wire.listRevision, 12);
  assert.deepEqual(res3.sessions.map(s => s.id), ['s1']);
  assert.equal(res3.sessions[0].title, 'First v3');
  assert.deepEqual(res3.sessionListRemovedIds, ['s2']);

  // 4. Whole reply is not a valid session list -> still throws and keeps existing sessions untouched.
  for (const badResult of [
    null,
    'oops',
    123,
    {},
    { full: 'yes', revision: 13, changed: [] },
    { full: false, revision: 'bad', changed: [] },
    { full: false, revision: 13, changed: 'not-array' },
    { full: false, revision: 13, changed: [], removed: 'not-array' },
  ]) {
    const badReq = wire.listSessions(12);
    const badRes = wire.receive({ type: 'response', id: badReq.id, result: badResult });
    assert.equal(badRes?.error?.method, 'sessions.list');
    assert.equal(badRes?.sessions, undefined);
    assert.equal(wire.needsSessionsSync, true);
  }
  // Existing valid session list stays intact after malformed list replies.
  const checkReq = wire.listSessions();
  const checkRes = wire.receive({
    type: 'response',
    id: checkReq.id,
    result: { revision: 13, full: false, changed: [], removed: [] },
  });
  assert.deepEqual(checkRes.sessions.map(s => s.id), ['s1']);
});
