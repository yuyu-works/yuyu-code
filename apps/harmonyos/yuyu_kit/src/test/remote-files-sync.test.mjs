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
  parseHostInboxStatus,
  parseRawFileRead,
  parseUserForwardsStatus,
} from '../../../entry/src/main/ets/state/RemoteFilesSyncProtocol.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';

test('HostDownloads reassembles unknown-length $stream responses for live file.archive ZIPs', async () => {
  const delivered = [];
  const cancelled = [];
  const downloads = new HostDownloads(
    (raw) => delivered.push(JSON.parse(raw)),
    (stream) => cancelled.push(stream),
  );

  const result = { filename: 'docs.zip', bytes: { $stream: 4 } };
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
  assert.deepEqual(Array.from(decodeBase64Url(parsed.bytesBase64)), [0x50, 0x4b, 0x03, 0x04, 0x00]);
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
  });
  assert.equal(details?.remoteDataControl, true);
  assert.equal(details?.configSync, true);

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
    hasKey: true,
    backend: 'own-relay',
    domains: ['settings', 'memory', 'secrets'],
    usedBytes: 4096,
    quotaBytes: 1073741824,
    autoTrustPairedKeyHandoff: true,
    requireExecutableGate: false,
  });
  assert.equal(sync.enabled, true);
  assert.equal(sync.backend, 'own-relay');
  assert.equal(sync.autoTrustPairedKeyHandoff, true);
  assert.equal(sync.requireExecutableGate, false);

  const rawRead = parseRawFileRead({ name: 'a.bin', size: 3, mimeType: 'application/octet-stream', offset: 0, length: 3, bytes: 'AQID' });
  assert.equal(rawRead?.name, 'a.bin');
  assert.equal(parseHostFsRoots({ roots: [{ id: 'home', label: 'Home', path: '/Users/a', kind: 'home' }] }).roots.length, 1);
  assert.equal(parseHostFsListDir({ path: '/Users/a', entries: [{ name: 'doc.pdf', path: '/Users/a/doc.pdf', kind: 'file', size: 12 }] }).entries.length, 1);
  assert.equal(parseUserForwardsStatus({ allowUserForwards: true, active: [] }).allowUserForwards, true);
  assert.equal(parseDiscoveredPorts([{ port: 3000, host: '127.0.0.1', label: 'vite' }]).length, 1);
  assert.equal(parseHostInboxStatus({ dir: '/tmp/inbox', requireConfirm: false, recent: [] }).dir, '/tmp/inbox');
});

test('LiveSessions builds exact wire requests for file.read, file.archive, fs.*, forwards.*, inbox.status, and sync.*', () => {
  const live = new LiveSessions();
  assert.equal(live.readRawFile('a.pdf', '/proj').method, 'file.read');
  assert.equal(live.archiveFiles(['docs'], '/proj', 'docs.zip').method, 'file.archive');
  assert.equal(live.fsRoots().method, 'fs.roots');
  assert.equal(live.fsListDir('/Users/a', true).method, 'fs.listDir');
  assert.equal(live.forwardsStatus().method, 'forwards.status');
  assert.equal(live.inboxStatus().method, 'inbox.status');
  assert.equal(live.syncState().method, 'sync.state');
  assert.equal(live.syncSetAutoTrustPairedKeyHandoff(true).method, 'sync.setAutoTrustPairedKeyHandoff');
  assert.equal(live.syncTrigger().method, 'sync.trigger');
});
