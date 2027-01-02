import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeBase64Url } from '../main/ets/crypto/BaseEncoding.ts';
import { isDocumentFilePath } from '../main/ets/model/RemoteFilesSyncModels.ts';
import { findStreamPlaceholders, HostDownloads } from '../main/ets/protocol/HostDownloads.ts';
import { parseMediaFileMeta } from '../../../entry/src/main/ets/state/MediaProtocol.ts';
import {
  encodeHostSettingsPatch,
  parseHostDetails,
  parseHostSettings,
} from '../../../entry/src/main/ets/state/HostAdminProtocol.ts';
import {
  parseDiscoveredPorts,
  parseFileArchiveResult,
  parseHostConfigSyncState,
  parseHostFsListDir,
  parseHostFsRoots,
  parseHostFsWrite,
  parseHostInboxStatus,
  parseRawFileRead,
  parseUserForwardsStatus,
} from '../../../entry/src/main/ets/state/RemoteFilesSyncProtocol.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { remoteTunnelViaLabel } from '../../../entry/src/main/ets/yuyu/YuyuRemoteText.ts';

test('HostDownloads reassembles unknown-length $stream responses for live file.archive ZIPs', async () => {
  const delivered = [];
  const cancelled = [];
  const downloads = new HostDownloads(
    (raw) => delivered.push(JSON.parse(raw)),
    (stream) => cancelled.push(stream),
  );

  const result = { kind: 'granted', archiveName: 'docs.zip', bytes: { $stream: 4 } };
  const placeholders = findStreamPlaceholders(result);
  assert.equal(placeholders.length, 1);
  assert.equal(placeholders[0].stream, 4);
  assert.equal(placeholders[0].size, undefined);

  downloads.beginPlaceholders(9, result, placeholders);
  downloads.append(4, new Uint8Array([0x50, 0x4b]));
  downloads.append(4, new Uint8Array([0x03, 0x04, 0x00]));
  await downloads.end(4, true);

  assert.equal(cancelled.length, 0);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].type, 'response');
  assert.equal(delivered[0].id, 9);
  const parsed = parseFileArchiveResult(delivered[0].result);
  assert.ok(parsed);
  assert.equal(parsed.filename, 'docs.zip');
  assert.equal(parseFileArchiveResult({ filename: 'old.zip', bytes: 'UEs' }).filename, 'old.zip');
  assert.deepEqual(Array.from(decodeBase64Url(parsed.bytesBase64)), [0x50, 0x4b, 0x03, 0x04, 0x00]);
});

test('a bad archive field, short stream or failed write never delivers a successful ZIP', async () => {
  const failures = [];
  const cancelled = [];
  const written = [];
  const downloads = new HostDownloads(
    () => assert.fail('incomplete ZIP'), stream => cancelled.push(stream), undefined,
    (request, reason) => failures.push([request, reason]),
  );
  for (const request of [1, 2, 3]) {
    downloads.expectArchive(request, async bytes => {
      written.push([...bytes]);
      if (request === 3) throw new Error('disk full');
    });
    const stream = request * 2;
    const field = { $stream: stream, size: 2 };
    const result = request === 1 ? { kind: 'granted', cover: field } : { kind: 'granted', bytes: field };
    downloads.beginPlaceholders(request, result, findStreamPlaceholders(result));
    await downloads.append(stream, Uint8Array.of(request));
    await downloads.end(stream, true);
  }
  assert.deepEqual(failures, [[1, 'invalid_message'], [2, 'invalid_message'], [3, 'invalid_message']]);
  assert.deepEqual(cancelled, [2, 6]);
  assert.deepEqual(written, [[2], [3]]);
});

test('MediaProtocol recognizes document kind and isDocumentFilePath matches PDF/Office', () => {
  const meta = parseMediaFileMeta({
    name: 'proposal.pdf',
    kind: 'document',
    mimeType: 'application/pdf',
    size: 4096,
  });
  assert.equal(meta?.kind, 'document');
  assert.equal(isDocumentFilePath('reports/proposal.pdf'), true);
  assert.equal(isDocumentFilePath('slides.pptx'), true);
  assert.equal(isDocumentFilePath('index.ts'), false);
});

test('HostAdminProtocol & RemoteFilesSyncProtocol parse and encode unlocked remote data & sync payloads', () => {
  const details = parseHostDetails({
    name: 'Studio Mac',
    system: 'darwin',
    arch: 'arm64',
    version: '0.1.60',
    kind: 'desktop',
    deviceId: 'dev-1',
    remoteDataControl: true,
    configSync: true,
    remoteDownloadOnly: true,
  });
  assert.equal(details?.remoteDataControl, true);
  assert.equal(details?.configSync, true);
  assert.equal(details?.remoteDownloadOnly, true);
  assert.equal(parseHostDetails({ name: 'Older Mac', version: '0.2.16' })?.remoteDownloadOnly, undefined);

  const settings = parseHostSettings({
    remote: {
      enabled: true,
      relay: true,
      allowUserForwards: true,
      allowLanForwards: false,
      inbox: { dir: '/tmp/inbox', requireConfirm: false },
    },
  });
  assert.equal(settings?.remote.allowUserForwards, true);
  assert.equal(settings?.remote.allowLanForwards, false);
  assert.equal(settings?.remote.inbox?.dir, '/tmp/inbox');

  const patch = encodeHostSettingsPatch({
    remote: { allowUserForwards: true, allowLanForwards: true, inboxRequireConfirm: true },
  });
  assert.deepEqual(patch, {
    remote: {
      allowUserForwards: true,
      allowLanForwards: true,
      inbox: { requireConfirm: true },
    },
  });

  const sync = parseHostConfigSyncState({
    status: 'idle',
    enabled: true,
    keyInitialized: true,
    backendId: 'own-relay',
    coreDomains: { settings: true, memory: true, secrets: false },
    usedBytes: 4096,
    quotaBytes: 1073741824,
    autoTrustPairedKeyHandoff: true,
    requireExecutableGate: false,
  });
  assert.equal(sync.enabled, true);
  assert.equal(sync.backendId, 'own-relay');
  assert.equal(sync.coreDomains.get('secrets'), false);
  assert.equal(sync.coreDomains.get('themes'), undefined);
  assert.equal(sync.autoTrustPairedKeyHandoff, true);
  assert.equal(sync.requireExecutableGate, false);

  const rawRead = parseRawFileRead({ kind: 'granted', name: 'a.bin', size: 3, mimeType: 'application/octet-stream', offset: 0, length: 3, bytes: 'AQID', mtimeMs: 1700000000000 });
  assert.equal(rawRead?.name, 'a.bin');
  assert.equal(parseUserForwardsStatus({ allowUserForwards: true, active: [] }).allowUserForwards, true);
  assert.equal(parseDiscoveredPorts([{ port: 3000, host: '127.0.0.1', label: 'vite' }]).length, 1);
  assert.equal(parseHostInboxStatus({ dir: '/tmp/inbox', requireConfirm: false, recent: [] }).dir, '/tmp/inbox');
  assert.equal(parseRawFileRead({ kind: 'not_found' }), undefined);
  assert.equal(parseFileArchiveResult({ kind: 'granted', archiveName: 'bundle.zip', entryCount: 2, bytes: 'UEs=' })?.filename, 'bundle.zip');
  assert.equal(parseFileArchiveResult({ kind: 'forbidden' }), undefined);
  const fsRoots = parseHostFsRoots({ home: 'C:\\Users\\a', sep: '\\', roots: [{ label: 'Home', path: 'C:\\Users\\a', kind: 'home' }] });
  assert.equal(fsRoots.roots.length, 1);
  assert.equal(fsRoots.sep, '\\');
  assert.equal(parseHostFsListDir({ path: '/', entries: [], truncated: true, total: 2100 }).total, 2100);
  assert.equal(parseHostFsListDir({ path: '/', entries: [] }).total, undefined);
  assert.equal(parseHostFsListDir({ path: '/Users/a', parent: '/Users', entries: [{ name: 'doc.pdf', path: '/Users/a/doc.pdf', kind: 'file', size: 12, mtimeMs: 1, hidden: false }], truncated: false }).entries.length, 1);
  const fsWrite = parseHostFsWrite({ version: 'v2', size: 42 });
  assert.equal(fsWrite?.version, 'v2');
  assert.equal(fsWrite?.size, 42);

  // Desktop wire shapes from user-forwards.ts and inbox.ts.
  const forwards = parseUserForwardsStatus({
    enabled: true,
    activeTunnels: [
      {
        id: 'tun-1',
        deviceId: 'dev-1',
        deviceName: 'Phone',
        host: '127.0.0.1',
        port: 5173,
        via: 'direct',
        relayLabel: null,
        openedAt: 1700000000000,
      },
      {
        id: 'tun-2',
        deviceId: 'dev-2',
        deviceName: 'Tablet',
        host: '::1',
        port: 8080,
        via: 'relay',
        relayLabel: 'Tokyo',
        openedAt: 1700000005000,
      },
    ],
  });
  assert.equal(forwards.enabled, true);
  assert.equal(forwards.activeTunnels.length, 2);
  assert.deepEqual(forwards.activeTunnels[0], {
    id: 'tun-1',
    tunnelId: 'tun-1', peerId: 'dev-1', targetHost: '127.0.0.1', targetPort: 5173, bytesIn: 0, bytesOut: 0,
    deviceId: 'dev-1',
    deviceName: 'Phone',
    host: '127.0.0.1',
    port: 5173,
    via: 'direct',
    relayLabel: undefined,
    openedAt: 1700000000000,
  });
  assert.equal(forwards.activeTunnels[1].via, 'relay');
  assert.equal(forwards.activeTunnels[1].relayLabel, 'Tokyo');

  assert.equal(parseUserForwardsStatus({ enabled: false, activeTunnels: [] }).enabled, false);
  // Missing fields on older hosts must not throw or guess enabled=true.
  const emptyForwards = parseUserForwardsStatus({});
  assert.equal(emptyForwards.enabled, false);
  assert.deepEqual(emptyForwards.activeTunnels, []);
  const minimalTunnel = parseUserForwardsStatus({
    enabled: true,
    activeTunnels: [{ id: 'tun-min', host: '::1', port: 9000 }],
  });
  assert.equal(minimalTunnel.activeTunnels.length, 1);
  assert.equal(minimalTunnel.activeTunnels[0].id, 'tun-min');
  assert.equal(minimalTunnel.activeTunnels[0].via, undefined);

  const ports = parseDiscoveredPorts([
    { host: '127.0.0.1', port: 3000, process: 'node' },
    { host: '::1', port: 8080 },
  ]);
  assert.equal(ports.length, 2);
  assert.equal(ports[0].host, '127.0.0.1');
  assert.equal(ports[0].port, 3000);
  assert.equal(ports[0].process, 'node');
  assert.equal(ports[1].process, undefined);

  const inbox = parseHostInboxStatus({
    resolvedDir: '/Users/demo/Downloads/Kettu',
    defaultDir: '/Users/demo/Downloads/Kettu',
    isCustomDir: false,
    freeBytes: 412000000000,
    requireConfirm: true,
    canAsk: false,
    minFreeBytes: 1000000000,
    activeTransfers: 1,
    recent: [
      {
        transferId: 'tx-1',
        filename: 'report.pdf',
        savedPath: '/Users/demo/Downloads/Kettu/report.pdf',
        sizeBytes: 2048,
        deviceId: 'dev-1',
        deviceName: 'Phone',
        receivedAt: 1700000100000,
        sha256Verified: true,
      },
    ],
  });
  assert.equal(inbox.resolvedDir, '/Users/demo/Downloads/Kettu');
  assert.equal(inbox.defaultDir, '/Users/demo/Downloads/Kettu');
  assert.equal(inbox.isCustomDir, false);
  assert.equal(inbox.freeBytes, 412000000000);
  assert.equal(inbox.requireConfirm, true);
  assert.equal(inbox.canAsk, false);
  assert.equal(inbox.minFreeBytes, 1000000000);
  assert.equal(inbox.activeTransfers, 1);
  assert.deepEqual(inbox.recent, [
    {
      transferId: 'tx-1',
      name: 'report.pdf', path: '/Users/demo/Downloads/Kettu/report.pdf', size: 2048, fromDevice: 'Phone',
      filename: 'report.pdf',
      savedPath: '/Users/demo/Downloads/Kettu/report.pdf',
      sizeBytes: 2048,
      deviceId: 'dev-1',
      deviceName: 'Phone',
      receivedAt: 1700000100000,
      sha256Verified: true,
    },
  ]);

  const minimalInbox = parseHostInboxStatus({ resolvedDir: '/inbox', freeBytes: null });
  assert.equal(minimalInbox.resolvedDir, '/inbox');
  assert.equal(minimalInbox.freeBytes, null);
  assert.equal(minimalInbox.canAsk, undefined);
  assert.equal(minimalInbox.requireConfirm, false);
  assert.deepEqual(minimalInbox.recent, []);

  // Also check desktop onlinePeers (`hostId`) and backend `disabled` flags in sync state.
  const syncWithPeers = parseHostConfigSyncState({
    status: 'idle',
    enabled: true,
    keyInitialized: true,
    backendId: 'kettu-cloud',
    availableBackends: [
      { id: 'kettu-cloud', name: 'Kettu Cloud', kind: 'official', disabled: true, description: 'Requires plan' },
      { id: 'own', name: 'Own Relay', kind: 'own-relay' },
    ],
    onlinePeers: [{ hostId: 'host-2', name: 'Studio', platform: 'darwin' }],
  });
  assert.equal(syncWithPeers.availableBackends[0].disabled, true);
  assert.equal(syncWithPeers.availableBackends[0].description, 'Requires plan');
  assert.equal(syncWithPeers.availableBackends[1].disabled, undefined);
  assert.deepEqual(syncWithPeers.onlinePeers, [{ hostId: 'host-2', name: 'Studio', platform: 'darwin' }]);
});

test('LiveSessions builds exact wire requests for file.read, file.archive, fs.*, forwards.*, and inbox.status', () => {
  const live = new LiveSessions();
  assert.equal(live.readRawFile('a.pdf', '/proj').method, 'file.read');
  const archive = live.archiveFiles(['docs'], '/proj', 'docs.zip');
  assert.equal(archive.method, 'file.archive');
  assert.deepEqual(archive.params, { paths: ['docs'], projectPath: '/proj', archiveName: 'docs.zip' });
  assert.equal(live.fsRoots().method, 'fs.roots');
  assert.equal(live.fsListDir('/Users/a', true).method, 'fs.listDir');
  assert.equal(live.forwardsStatus().method, 'forwards.status');
  assert.equal(live.inboxStatus().method, 'inbox.status');
  assert.equal(live.syncSetEnabled(true).method, 'sync.setEnabled');
});

test('forwards.status, forwards.changed, and forwards.listPorts decode host wire keys and legacy fallbacks (#299)', () => {
  const disabled = parseUserForwardsStatus({ enabled: false, activeTunnels: [] });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.allowUserForwards, false);
  assert.equal(disabled.allowLanForwards, undefined);
  assert.equal(disabled.activeTunnels.length, 0);
  assert.equal(disabled.active.length, 0);

  const hostPayload = {
    enabled: true,
    activeTunnels: [
      {
        id: 't1',
        deviceId: 'd1',
        deviceName: 'Phone',
        host: '::1',
        port: 8080,
        via: 'relay',
        relayLabel: 'Tokyo',
        openedAt: 123,
      },
      {
        id: 't2',
        deviceId: 'd2',
        deviceName: 'Tablet',
        host: '127.0.0.1',
        port: 3000,
        via: 'direct',
        relayLabel: null,
        openedAt: 456,
      },
    ],
  };
  const active = parseUserForwardsStatus(hostPayload);
  assert.equal(active.enabled, true);
  assert.equal(active.allowUserForwards, true);
  assert.equal(active.activeTunnels.length, 2);
  assert.equal(active.active.length, 2);
  assert.equal(active.activeTunnels[0].id, 't1');
  assert.equal(active.activeTunnels[0].tunnelId, 't1');
  assert.equal(active.activeTunnels[0].deviceId, 'd1');
  assert.equal(active.activeTunnels[0].peerId, 'd1');
  assert.equal(active.activeTunnels[0].deviceName, 'Phone');
  assert.equal(active.activeTunnels[0].host, '::1');
  assert.equal(active.activeTunnels[0].targetHost, '::1');
  assert.equal(active.activeTunnels[0].port, 8080);
  assert.equal(active.activeTunnels[0].targetPort, 8080);
  assert.equal(active.activeTunnels[0].via, 'relay');
  assert.equal(active.activeTunnels[0].relayLabel, 'Tokyo');
  assert.equal(active.activeTunnels[0].openedAt, 123);
  assert.equal(active.activeTunnels[0].bytesIn, 0);
  assert.equal(active.activeTunnels[0].bytesOut, 0);
  assert.equal(active.activeTunnels[1].via, 'direct');
  assert.equal(active.activeTunnels[1].relayLabel, undefined);

  // Live forwards.changed event decodes host status and ignores missing status safely.
  const live = new LiveSessions();
  const changed = live.receive({ type: 'event', event: { type: 'forwards.changed', status: hostPayload } });
  assert.ok(changed);
  assert.equal(changed.forwardsStatus?.enabled, true);
  assert.equal(changed.forwardsStatus?.activeTunnels.length, 2);
  assert.equal(changed.forwardsStatus?.activeTunnels[0].host, '::1');
  assert.equal(changed.hostEvent?.type, 'forwards.changed');
  const malformed = live.receive({ type: 'event', event: { type: 'forwards.changed' } });
  assert.ok(malformed);
  assert.equal(malformed.forwardsStatus, undefined);

  // Legacy / older host fallbacks (missing new fields must never crash or yield undefined strings).
  const legacyAllowed = parseUserForwardsStatus({
    allowed: false,
    allowLan: true,
    activeTunnels: [{ tunnelId: 'old-1', targetHost: '127.0.0.1', targetPort: 5173 }],
  });
  assert.equal(legacyAllowed.enabled, false);
  assert.equal(legacyAllowed.allowUserForwards, false);
  assert.equal(legacyAllowed.allowLanForwards, true);
  assert.equal(legacyAllowed.activeTunnels.length, 1);
  assert.equal(legacyAllowed.activeTunnels[0].id, 'old-1');
  assert.equal(legacyAllowed.activeTunnels[0].deviceId, '');
  assert.equal(legacyAllowed.activeTunnels[0].deviceName, '');
  assert.equal(legacyAllowed.activeTunnels[0].via, undefined);
  assert.equal(legacyAllowed.activeTunnels[0].relayLabel, undefined);

  const emptyOldHost = parseUserForwardsStatus({});
  assert.equal(emptyOldHost.enabled, false);
  assert.deepEqual(emptyOldHost.activeTunnels, []);
  const nullOldHost = parseUserForwardsStatus(null);
  assert.equal(nullOldHost.enabled, false);
  assert.deepEqual(nullOldHost.activeTunnels, []);

  // Listening ports decode host + process, legacy address + label, and IPv6 ::1.
  const ports = parseDiscoveredPorts([
    { host: '::1', port: 8080, process: 'node' },
    { address: '::1', port: 5173, label: 'vite' },
    { host: '127.0.0.1', port: 3000 },
  ]);
  assert.equal(ports.length, 3);
  assert.equal(ports[0].host, '::1');
  assert.equal(ports[0].port, 8080);
  assert.equal(ports[0].process, 'node');
  assert.equal(ports[1].host, '::1');
  assert.equal(ports[1].label, 'vite');
  assert.equal(ports[2].process, undefined);
  assert.deepEqual(parseDiscoveredPorts(null), []);
});

test('inbox.status and inbox.changed decode host resolvedDir, isCustomDir, freeBytes, recent metadata, and legacy fallbacks (#300)', () => {
  const customPayload = {
    resolvedDir: '/custom',
    defaultDir: '/inbox',
    isCustomDir: true,
    freeBytes: 5000000000,
    requireConfirm: false,
    minFreeBytes: 536870912,
    activeTransfers: 2,
    recent: [
      {
        transferId: 'x',
        filename: 'notes.txt',
        savedPath: '/custom/notes.txt',
        sizeBytes: 8,
        deviceId: 'd',
        deviceName: 'Phone',
        receivedAt: 123,
        sha256Verified: true,
      },
    ],
  };
  const custom = parseHostInboxStatus(customPayload);
  assert.equal(custom.resolvedDir, '/custom');
  assert.equal(custom.dir, '/custom');
  assert.equal(custom.defaultDir, '/inbox');
  assert.equal(custom.isCustomDir, true);
  assert.equal(custom.isDefaultDir, false);
  assert.equal(custom.freeBytes, 5000000000);
  assert.equal(custom.availableBytes, 5000000000);
  assert.equal(custom.requireConfirm, false);
  assert.equal(custom.minFreeBytes, 536870912);
  assert.equal(custom.activeTransfers, 2);
  assert.equal(custom.recent.length, 1);
  assert.equal(custom.recent[0].transferId, 'x');
  assert.equal(custom.recent[0].filename, 'notes.txt');
  assert.equal(custom.recent[0].name, 'notes.txt');
  assert.equal(custom.recent[0].savedPath, '/custom/notes.txt');
  assert.equal(custom.recent[0].path, '/custom/notes.txt');
  assert.equal(custom.recent[0].sizeBytes, 8);
  assert.equal(custom.recent[0].size, 8);
  assert.equal(custom.recent[0].deviceId, 'd');
  assert.equal(custom.recent[0].deviceName, 'Phone');
  assert.equal(custom.recent[0].fromDevice, 'Phone');
  assert.equal(custom.recent[0].receivedAt, 123);
  assert.equal(custom.recent[0].sha256Verified, true);

  // Default inbox with null freeBytes (unreadable disk space) vs 0 freeBytes.
  const noSpace = parseHostInboxStatus({
    resolvedDir: '/inbox',
    defaultDir: '/inbox',
    isCustomDir: false,
    freeBytes: null,
    requireConfirm: true,
    minFreeBytes: 0,
    activeTransfers: 0,
    recent: [],
  });
  assert.equal(noSpace.resolvedDir, '/inbox');
  assert.equal(noSpace.isCustomDir, false);
  assert.equal(noSpace.isDefaultDir, true);
  assert.equal(noSpace.freeBytes, null);
  assert.equal(noSpace.availableBytes, undefined);
  assert.equal(noSpace.requireConfirm, true);

  const zeroSpace = parseHostInboxStatus({
    resolvedDir: '/inbox',
    isCustomDir: false,
    freeBytes: 0,
    requireConfirm: false,
    recent: [],
  });
  assert.equal(zeroSpace.freeBytes, 0);
  assert.equal(zeroSpace.availableBytes, 0);

  // Live inbox.changed event decodes host status and ignores missing status safely.
  const live = new LiveSessions();
  const changed = live.receive({ type: 'event', event: { type: 'inbox.changed', status: customPayload } });
  assert.ok(changed);
  assert.equal(changed.inboxStatus?.resolvedDir, '/custom');
  assert.equal(changed.inboxStatus?.isCustomDir, true);
  assert.equal(changed.inboxStatus?.freeBytes, 5000000000);
  assert.equal(changed.inboxStatus?.recent[0].filename, 'notes.txt');
  assert.equal(changed.hostEvent?.type, 'inbox.changed');
  const malformed = live.receive({ type: 'event', event: { type: 'inbox.changed' } });
  assert.ok(malformed);
  assert.equal(malformed.inboxStatus, undefined);

  // Older host omitting new fields falls back cleanly without crashing or undefined strings.
  const legacy = parseHostInboxStatus({
    dir: '/legacy/inbox',
    isDefaultDir: false,
    availableBytes: 4096,
    requireConfirm: true,
    recent: [{ name: 'old.txt', path: '/legacy/inbox/old.txt', size: 42, fromDevice: 'Pad', receivedAt: 77 }],
  });
  assert.equal(legacy.resolvedDir, '/legacy/inbox');
  assert.equal(legacy.dir, '/legacy/inbox');
  assert.equal(legacy.isCustomDir, true);
  assert.equal(legacy.isDefaultDir, false);
  assert.equal(legacy.freeBytes, 4096);
  assert.equal(legacy.recent[0].filename, 'old.txt');
  assert.equal(legacy.recent[0].savedPath, '/legacy/inbox/old.txt');
  assert.equal(legacy.recent[0].sizeBytes, 42);
  assert.equal(legacy.recent[0].deviceName, 'Pad');
  assert.equal(legacy.recent[0].transferId, '');
  assert.equal(legacy.recent[0].deviceId, '');

  const bareOldHost = parseHostInboxStatus({ dir: '/old', requireConfirm: false, recent: [] });
  assert.equal(bareOldHost.resolvedDir, '/old');
  assert.equal(bareOldHost.isCustomDir, false);
  assert.equal(bareOldHost.isDefaultDir, true);
  assert.equal(bareOldHost.freeBytes, null);
  assert.equal(bareOldHost.activeTransfers, 0);
  assert.equal(bareOldHost.minFreeBytes, 0);

  const nullOldHost = parseHostInboxStatus(null);
  assert.equal(nullOldHost.resolvedDir, '');
  assert.equal(nullOldHost.isCustomDir, false);
  assert.equal(nullOldHost.freeBytes, null);
  assert.deepEqual(nullOldHost.recent, []);

  // Own remote text never renders undefined when optional tunnel fields are omitted.
  assert.equal(remoteTunnelViaLabel('en', 'direct', undefined), 'Direct');
  assert.equal(remoteTunnelViaLabel('zh-CN', 'relay', 'Tokyo'), '中继 · Tokyo');
  assert.equal(remoteTunnelViaLabel('en', 'relay', undefined), 'Relay');
  assert.equal(remoteTunnelViaLabel('zh-CN', undefined, undefined), '');
});

test('Requests about plugins, agents and the shell use the names the computer reads', () => {
  const live = new LiveSessions();
  const sent = (request) => [request.method, request.params];
  assert.deepEqual(sent(live.setPluginEnabled('p1', false)), ['plugins.setEnabled', { pluginId: 'p1', enabled: false }]);
  assert.deepEqual(sent(live.setPluginSetting('p1', 'k', 'v')), ['plugins.setSetting', { pluginId: 'p1', key: 'k', value: 'v' }]);
  assert.deepEqual(sent(live.setPluginSecret('p1', 'k', null)), ['plugins.setSecret', { pluginId: 'p1', key: 'k', value: null }]);
  assert.deepEqual(sent(live.applyPluginUpdate('p1')), ['plugins.applyUpdate', { pluginId: 'p1' }]);
  assert.deepEqual(sent(live.declinePluginUpdate('p1')), ['plugins.declineUpdate', { pluginId: 'p1' }]);
  assert.deepEqual(sent(live.rollBackPlugin('p1')), ['plugins.rollBack', { pluginId: 'p1' }]);
  assert.deepEqual(sent(live.uninstallPlugin('p1')), ['plugins.uninstall', { pluginId: 'p1' }]);
  assert.deepEqual(sent(live.setShellPath('/bin/zsh')), ['settings.setShellPath', { path: '/bin/zsh' }]);
  assert.deepEqual(sent(live.removeCustomAgent('a1')), ['settings.removeAgent', { agentId: 'a1', trash: false }]);
  assert.deepEqual(sent(live.installAgentMethod('a1', 'npm')), ['agents.install', { agentId: 'a1', method: 'npm' }]);
  assert.deepEqual(live.pinWorkflowStep('w1', 's1', { agentId: 'a1' }).params, {
    workflowId: 'w1', stepId: 's1', pick: { agentId: 'a1', model: null, effort: null },
  });
  assert.deepEqual(sent(live.setAgentApiKey('a1', 'k')), ['agents.setApiKey', { agentId: 'a1', key: 'k' }]);
  // A key for one of the agent's providers must not become the key of the agent itself.
  assert.deepEqual(sent(live.setAgentApiKey('a1', 'k', 'openrouter')), [
    'agents.providerAction', { agentId: 'a1', providerId: 'openrouter', action: 'set-key', key: 'k' },
  ]);
});

test('host files keep the computer home and separator', () => {
  const result = { home: 'C:\\Users\\鱼', sep: '\\', roots: [{ path: 'C:\\', label: 'C:', kind: 'drive' }] };
  assert.deepEqual(parseHostFsRoots(result), result);
});

test('host files keep link targets and access flags', () => {
  const result = { path: '/', parent: null, entries: [
    { name: '资料 #1', path: '/资料 #1', kind: 'symlink', targetKind: 'dir',
      readable: false, writable: true, hidden: false, size: 12, mtimeMs: 42 },
  ], truncated: true };
  assert.deepEqual(parseHostFsListDir(result), result);
  assert.throws(() => parseHostFsListDir({ path: '/' }));
});

test('host files accept a write receipt without a path and reject incomplete receipts', () => {
  const result = { version: 'abc', size: 0 };
  assert.deepEqual(parseHostFsWrite(result), result);
  assert.equal(parseHostFsWrite({ path: '/a', size: 0 }), undefined);
  assert.equal(parseHostFsWrite({ version: 'abc' }), undefined);
});

test('host files request text and read back its version', () => {
  const live = new LiveSessions();
  const request = live.fsRead('/a', true);
  assert.deepEqual(request.params, { path: '/a', asText: true });
  const result = { kind: 'text', text: 'ok', version: 'v1', size: 2, path: '/a', editable: true };
  assert.deepEqual(live.receive({ type: 'response', id: request.id, result }).fileContent, result);
});

for (const [method, build, params] of [
  ['fs.write', live => live.fsWrite('/a', 'hi', 'v'), { path: '/a', text: 'hi', version: 'v' }],
  ['fs.delete', live => live.fsDelete(['/a']), { paths: ['/a'] }],
  ['files.upload', live => live.filesUpload('/p', 'a'), { projectPath: '/p', path: 'a', source: { bytes: null } }],
]) {
  test('host files build ' + method, () => {
    const request = build(new LiveSessions());
    assert.equal(request.method, method);
    assert.deepEqual(request.params, params);
  });
}

test('files.list keeps empty folders and distinguishes ignored entries from an older host', () => {
  const live = new LiveSessions();
  function list(extra) {
    const { id } = live.listFiles('/p');
    return live.receive({ type: 'response', id, result: { paths: ['main.ts'], ...extra } }).fileList;
  }
  assert.equal(list({}).ignored, undefined);
  assert.equal(list({}).ignoredFolders, undefined);
  assert.deepEqual(list({ ignored: [], ignoredFolders: [] }).ignoredFolders, []);
  assert.deepEqual(list({ folders: ['empty'], ignored: ['.env', null], ignoredFolders: ['out'] }), {
    paths: ['main.ts'], folders: ['empty'], ignored: ['.env'], ignoredFolders: ['out'], truncated: false,
  });
});

test('files.listFolder uses a project-relative path and leaves path completion alone', () => {
  const live = new LiveSessions();
  assert.equal(live.listFolder('/p').method, 'paths.complete');
  const request = live.listProjectFolder('/p', 'out/lib');
  assert.equal(request.method, 'files.listFolder');
  assert.deepEqual(request.params, { projectPath: '/p', path: 'out/lib' });
  const result = { folders: ['out/lib/sub'], files: ['out/lib/a.js'], truncated: true };
  assert.deepEqual(live.receive({ type: 'response', id: request.id, result }).projectFolder, result);
  const { id } = live.listProjectFolder('/p', 'out');
  assert.ok(live.receive({ type: 'response', id, result: {} }).error);
});

test('fs.roots uses explicit home, falls back to the home entry and accepts missing home', () => {
  const live = new LiveSessions();
  function home(roots, home) {
    const { id } = live.fsRoots();
    return live.receive({ type: 'response', id, result: { roots, home } }).homeFolder;
  }
  assert.equal(home([{ kind: 'root', path: '/' }, { kind: 'home', path: '/me' }]), '/me');
  assert.equal(home([{ kind: 'root', path: '/' }]), undefined);
  assert.equal(home([{ kind: 'drive', path: 'D:/' }], 'D:/me'), 'D:/me');
});
