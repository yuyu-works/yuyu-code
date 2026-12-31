import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import { BotAvatarCache } from '@yuyu/kit';

function memoryFiles() {
  const files = new Map();
  let failReads = false;
  return {
    files,
    setFailReads(v) {
      failReads = v;
    },
    ops: {
      read(path) {
        if (failReads) throw new Error('EIO');
        return files.get(path);
      },
      write(path, text) {
        files.set(path, text);
      },
      remove(path, recursive) {
        if (recursive) {
          const prefix = path.endsWith('/') ? path : `${path}/`;
          for (const key of Array.from(files.keys())) {
            if (key === path || key.startsWith(prefix)) files.delete(key);
          }
        } else {
          files.delete(path);
        }
      },
      list(path) {
        const prefix = path.endsWith('/') ? path : `${path}/`;
        const seen = new Set();
        const out = [];
        for (const key of files.keys()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          const slash = rest.indexOf('/');
          const child = slash < 0 ? key : prefix + rest.slice(0, slash);
          if (!seen.has(child)) {
            seen.add(child);
            out.push(child);
          }
        }
        return out;
      },
      size(path) {
        const prefix = path.endsWith('/') ? path : `${path}/`;
        let total = 0;
        for (const [key, value] of files.entries()) {
          if (key === path || key.startsWith(prefix)) total += Buffer.byteLength(value, 'utf8');
        }
        return total;
      },
    },
  };
}

function digest12(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
}

function pngDataUrl(text) {
  return `data:image/png;base64,${Buffer.from(text).toString('base64')}`;
}

function svgDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function makeBot(id, file, updatedAt = 1000, kind = 'image', hostId = 'host-1') {
  return {
    id,
    hostId,
    name: id,
    handle: id,
    avatar: kind === 'pack'
      ? { kind: 'pack', packId: 'p', avatarId: id, mode: 'fullBleed', file }
      : kind === 'image'
        ? { kind: 'image', file }
        : { kind: 'preset', preset: 'fox', palette: 'fox' },
    updatedAt,
    createdAt: 1000,
    status: 'idle',
    unread: false,
  };
}

test('a Bot picture saved in DeviceCache survives a cold start and is removed with its computer', () => {
  const { files, ops } = memoryFiles();
  const dataUrl = pngDataUrl('png-bytes');
  const first = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  first.saveAvatar('host-1', 'bot-1', 'avatar-idle.webp', dataUrl);
  first.saveAvatar('host-1', 'bot-1', 'avatar-working.webp', dataUrl);
  assert.equal(files.size, 2);
  assert.ok(first.size() > 0);

  // Removing on another host does not affect host-1.
  first.removeAvatars('host-2', 'bot-1');
  assert.equal(files.size, 2);

  // Pruning except one file leaves only that file.
  first.removeAvatars('host-1', 'bot-1', ['avatar-idle.webp']);
  assert.equal(files.size, 1);

  const coldStart = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  assert.equal(coldStart.avatar('host-1', 'bot-1', 'avatar-idle.webp'), dataUrl);
  assert.equal(coldStart.avatar('host-1', 'bot-1', 'avatar-working.webp'), undefined);

  // Removing the host removes its pictures too.
  coldStart.remove('host-1');
  assert.equal(files.size, 0);
  assert.equal(coldStart.size(), 0);
  assert.equal(coldStart.avatar('host-1', 'bot-1', 'avatar-idle.webp'), undefined);
});

test('content-named PNG and pack SVG avatars show on first frame offline after cold start and are never read again', async () => {
  const { ops } = memoryFiles();
  const disk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  const pngBytes = Buffer.from('atlas-png-v1');
  const pngFile = `avatar.${digest12(pngBytes)}.png`;
  const pngUrl = pngDataUrl(pngBytes);

  const svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24"/></svg>';
  const svgFile = `avatar-idle.${digest12(Buffer.from(svgText))}.svg`;
  const svgRawUrl = svgDataUrl(svgText);
  const rasterizedPngUrl = pngDataUrl('rasterized-svg-png');

  const botPng = makeBot('bot-png', pngFile);
  const botSvg = makeBot('bot-svg', svgFile, 1000, 'pack');
  let reads = 0;

  const firstRun = new BotAvatarCache(() => disk, () => {});
  await firstRun.load('host-1', 'bot-png', () => botPng, async () => { reads += 1; return pngUrl; }, async () => '');
  await firstRun.load('host-1', 'bot-svg', () => botSvg, async () => { reads += 1; return svgRawUrl; }, async () => rasterizedPngUrl);
  assert.equal(reads, 2);

  // Cold start offline: restoreFromDisk populates both immediately before any network call.
  const coldDisk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  const coldStart = new BotAvatarCache(() => coldDisk, () => {});
  coldStart.restoreFromDisk('host-1', [botPng, botSvg]);
  assert.equal(coldStart.urlFor('host-1', botPng), pngUrl);
  assert.equal(coldStart.urlFor('host-1', botSvg), rasterizedPngUrl);

  // Reconnects multiple times: content-named files are never read again.
  coldStart.onHostConnected('host-1');
  await coldStart.load('host-1', 'bot-png', () => botPng, async () => { reads += 1; return pngUrl; }, async () => '');
  await coldStart.load('host-1', 'bot-svg', () => botSvg, async () => { reads += 1; return svgRawUrl; }, async () => rasterizedPngUrl);
  coldStart.onHostConnected('host-1');
  await coldStart.load('host-1', 'bot-png', () => botPng, async () => { reads += 1; return pngUrl; }, async () => '');
  assert.equal(reads, 2);
});

test('fixed-name avatar shows from disk offline and is read again once per connection', async () => {
  const { ops } = memoryFiles();
  const disk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  const bot = makeBot('bot-fixed', 'avatar.png');
  const urlV1 = pngDataUrl('fixed-v1');
  const urlV2 = pngDataUrl('fixed-v2');
  const urlV3 = pngDataUrl('fixed-v3');
  let currentUrl = urlV1;
  let reads = 0;

  const firstRun = new BotAvatarCache(() => disk, () => {});
  await firstRun.load('host-1', 'bot-fixed', () => bot, async () => { reads += 1; return currentUrl; }, async () => '');
  assert.equal(reads, 1);

  // Cold start offline: shows v1 from disk immediately.
  currentUrl = urlV2;
  const coldDisk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  const coldStart = new BotAvatarCache(() => coldDisk, () => {});
  coldStart.restoreFromDisk('host-1', [bot]);
  assert.equal(coldStart.urlFor('host-1', bot), urlV1);

  // Connection 1: re-reads once, updates to v2, second load on same connection makes 0 RPCs.
  coldStart.onHostConnected('host-1');
  await coldStart.load('host-1', 'bot-fixed', () => bot, async () => { reads += 1; return currentUrl; }, async () => '');
  await coldStart.load('host-1', 'bot-fixed', () => bot, async () => { reads += 1; return currentUrl; }, async () => '');
  assert.equal(reads, 2);
  assert.equal(coldStart.urlFor('host-1', bot), urlV2);

  // Connection 2: marked stale again, old v2 stays until v3 arrives, then re-read once.
  currentUrl = urlV3;
  coldStart.onHostConnected('host-1');
  assert.equal(coldStart.urlFor('host-1', bot), urlV2);
  await coldStart.load('host-1', 'bot-fixed', () => bot, async () => { reads += 1; return currentUrl; }, async () => '');
  await coldStart.load('host-1', 'bot-fixed', () => bot, async () => { reads += 1; return currentUrl; }, async () => '');
  assert.equal(reads, 3);
  assert.equal(coldStart.urlFor('host-1', bot), urlV3);
});

test('a read crossing a change is not stored under a content-named file', async () => {
  const { ops } = memoryFiles();
  const disk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  const bytesA = Buffer.from('picture-A');
  const bytesB = Buffer.from('picture-B');
  const fileA = `avatar.${digest12(bytesA)}.png`;
  const urlA = pngDataUrl(bytesA);
  const urlB = pngDataUrl(bytesB);
  const bot = makeBot('bot-1', fileA);

  const cache = new BotAvatarCache(() => disk, () => {});
  let response = urlB;
  let reads = 0;

  // Host returns picture B when we asked for A's content-named file: show it, never store under fileA.
  await cache.load('host-1', 'bot-1', () => bot, async () => { reads += 1; return response; }, async () => '');
  assert.equal(cache.urlFor('host-1', bot), urlB);
  assert.equal(cache.exactSnapshot()[`host-1/bot-1/${fileA}`], undefined);
  assert.equal(disk.avatar('host-1', 'bot-1', fileA), undefined);

  // Once picture A is returned, it IS stored in memory and on disk.
  response = urlA;
  await cache.load('host-1', 'bot-1', () => bot, async () => { reads += 1; return response; }, async () => '');
  assert.equal(reads, 2);
  assert.equal(cache.urlFor('host-1', bot), urlA);
  assert.equal(disk.avatar('host-1', 'bot-1', fileA), urlA);
});

test('when an avatar changes, the old picture stays until the new one arrives and old disk files are pruned', async () => {
  const { ops } = memoryFiles();
  const disk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  const bytesOld = Buffer.from('old-pic');
  const bytesNew = Buffer.from('new-pic');
  const fileOld = `avatar.${digest12(bytesOld)}.png`;
  const fileNew = `avatar.${digest12(bytesNew)}.png`;
  const urlOld = pngDataUrl(bytesOld);
  const urlNew = pngDataUrl(bytesNew);

  const cache = new BotAvatarCache(() => disk, () => {});
  let currentBot = makeBot('bot-1', fileOld, 1000);
  let reads = 0;

  await cache.load('host-1', 'bot-1', () => currentBot, async () => { reads += 1; return urlOld; }, async () => '');
  assert.equal(cache.urlFor('host-1', currentBot), urlOld);
  assert.equal(disk.avatar('host-1', 'bot-1', fileOld), urlOld);

  // Unrelated Bot update with the same content-named file does not invalidate or re-read.
  const renamedBot = makeBot('bot-1', fileOld, 2000);
  cache.onBotChanged(currentBot, renamedBot);
  currentBot = renamedBot;
  await cache.load('host-1', 'bot-1', () => currentBot, async () => { reads += 1; return urlOld; }, async () => '');
  assert.equal(reads, 1);

  // Avatar changes to a new content-named file: old picture stays until the new one arrives; old file pruned.
  const changedBot = makeBot('bot-1', fileNew, 3000);
  cache.onBotChanged(currentBot, changedBot);
  currentBot = changedBot;
  assert.equal(cache.urlFor('host-1', currentBot), urlOld);
  assert.equal(disk.avatar('host-1', 'bot-1', fileOld), undefined);

  await cache.load('host-1', 'bot-1', () => currentBot, async () => { reads += 1; return urlNew; }, async () => '');
  assert.equal(reads, 2);
  assert.equal(cache.urlFor('host-1', currentBot), urlNew);
  assert.equal(disk.avatar('host-1', 'bot-1', fileNew), urlNew);

  // Switching to a preset avatar clears disk and returns ''.
  const presetBot = makeBot('bot-1', '', 4000, 'preset');
  cache.onBotChanged(currentBot, presetBot);
  currentBot = presetBot;
  assert.equal(cache.urlFor('host-1', currentBot), '');
  assert.equal(disk.avatar('host-1', 'bot-1', fileNew), undefined);
});

test('corrupted saved lists and avatar files do not crash cold start and heal once online', async () => {
  const { files, ops, setFailReads } = memoryFiles();
  const disk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  const healthyBytes = Buffer.from('healthy-pic');
  const contentFile = `avatar.${digest12(healthyBytes)}.png`;
  const healthyUrl = pngDataUrl(healthyBytes);

  // Write valid lists + avatars, then corrupt them on disk.
  disk.saveLists('host-1', () => ({ savedAt: 1, sessions: [] }));
  disk.flush();
  disk.saveAvatar('host-1', 'bot-bad', contentFile, 'not a data url');
  disk.saveAvatar('host-1', 'bot-bad2', 'avatar.png', 'data:image/png;base64,');
  disk.saveAvatar('host-1', 'bot-svg-raw', 'avatar-idle.0123456789ab.svg', svgDataUrl('<svg width="10" height="10"/>'));
  disk.saveAvatar('host-1', 'bot-huge', 'avatar-huge.png', `data:image/png;base64,${'A'.repeat(5_600_000)}`);
  for (const key of Array.from(files.keys())) {
    if (key.endsWith('/lists.json')) files.set(key, '{truncated json');
  }

  // Cold start must not throw: corrupted lists return undefined, corrupted/empty/oversized/unrasterized avatars are ignored.
  const coldDisk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  assert.equal(coldDisk.lists('host-1'), undefined);
  const coldCache = new BotAvatarCache(() => coldDisk, () => {});
  const bot1 = makeBot('bot-bad', contentFile);
  const bot2 = makeBot('bot-bad2', 'avatar.png');
  const bot3 = makeBot('bot-svg-raw', 'avatar-idle.0123456789ab.svg', 1000, 'pack');
  const bot4 = makeBot('bot-huge', 'avatar-huge.png');
  coldCache.restoreFromDisk('host-1', [bot1, bot2, bot3, bot4]);
  assert.equal(coldCache.urlFor('host-1', bot1), '');
  assert.equal(coldCache.urlFor('host-1', bot2), '');
  assert.equal(coldCache.urlFor('host-1', bot3), '');
  assert.equal(coldCache.urlFor('host-1', bot4), '');

  // I/O read errors also do not throw.
  setFailReads(true);
  assert.equal(coldDisk.avatar('host-1', 'bot-bad', contentFile), undefined);
  setFailReads(false);

  // Once online, corrupted files heal from the computer.
  await coldCache.load('host-1', 'bot-bad', () => bot1, async () => healthyUrl, async () => '');
  await coldCache.load('host-1', 'bot-bad2', () => bot2, async () => healthyUrl, async () => '');
  assert.equal(coldCache.urlFor('host-1', bot1), healthyUrl);
  assert.equal(coldCache.urlFor('host-1', bot2), healthyUrl);
  assert.equal(coldDisk.avatar('host-1', 'bot-bad', contentFile), healthyUrl);
  assert.equal(coldDisk.avatar('host-1', 'bot-bad2', 'avatar.png'), healthyUrl);
});

test('a half-written content-named avatar truncated on disk is ignored on cold start and healed online', async () => {
  const rawBytes = Buffer.alloc(400 * 1024);
  for (let i = 0; i < rawBytes.length; i++) rawBytes[i] = (i * 31) & 0xff;
  const contentFile = `avatar.${digest12(rawBytes)}.png`;
  const healthyUrl = `data:image/png;base64,${rawBytes.toString('base64')}`;
  const bot = makeBot('bot-big', contentFile);

  for (const cut of [100001, 100002, 100003, 100004]) {
    const { files, ops } = memoryFiles();
    const disk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
    const writer = new BotAvatarCache(() => disk, () => {});
    await writer.load('host-1', 'bot-big', () => bot, async () => healthyUrl, async () => '');
    assert.equal(files.size, 1);

    // Simulate the process being killed mid-write at `cut` characters.
    const [storedPath, storedValue] = Array.from(files.entries())[0];
    files.set(storedPath, storedValue.slice(0, cut));

    const coldDisk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
    const coldCache = new BotAvatarCache(() => coldDisk, () => {});
    coldCache.restoreFromDisk('host-1', [bot]);
    assert.equal(coldCache.urlFor('host-1', bot), '', `cut=${cut} must not display truncated file`);

    // Once online, it must re-read once and overwrite disk with the complete picture.
    let reads = 0;
    coldCache.onHostConnected('host-1');
    await coldCache.load('host-1', 'bot-big', () => bot, async () => { reads += 1; return healthyUrl; }, async () => '');
    assert.equal(reads, 1, `cut=${cut} must re-read once online`);
    assert.equal(coldCache.urlFor('host-1', bot), healthyUrl);

    // Next cold start offline must now show the healed copy with 0 reads.
    const nextDisk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
    const nextCache = new BotAvatarCache(() => nextDisk, () => {});
    nextCache.restoreFromDisk('host-1', [bot]);
    assert.equal(nextCache.urlFor('host-1', bot), healthyUrl);
  }
});

test('a legacy avatar file without the end marker is treated as missing and re-saved online without error', async () => {
  const { files, ops } = memoryFiles();
  const payload = Buffer.from('legacy-format-pic');
  const file = `avatar.${digest12(payload)}.png`;
  const healthyUrl = pngDataUrl(payload);
  const bot = makeBot('bot-legacy', file);

  // Seed via saveAvatar to get the exact path, then strip the trailing end marker to simulate old format.
  const seedDisk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  seedDisk.saveAvatar('host-1', 'bot-legacy', file, healthyUrl);
  const [storedPath] = Array.from(files.keys());
  files.set(storedPath, healthyUrl);

  const coldDisk = new DeviceCache('/cache/host-cache', ops, undefined, 10, 20);
  assert.equal(coldDisk.avatar('host-1', 'bot-legacy', file), undefined);
  const coldCache = new BotAvatarCache(() => coldDisk, () => {});
  coldCache.restoreFromDisk('host-1', [bot]);
  assert.equal(coldCache.urlFor('host-1', bot), '');

  let reads = 0;
  coldCache.onHostConnected('host-1');
  await coldCache.load('host-1', 'bot-legacy', () => bot, async () => { reads += 1; return healthyUrl; }, async () => '');
  assert.equal(reads, 1);
  assert.equal(coldCache.urlFor('host-1', bot), healthyUrl);
  assert.equal(files.get(storedPath), `${healthyUrl}\n`);
  assert.equal(coldDisk.avatar('host-1', 'bot-legacy', file), healthyUrl);
});
