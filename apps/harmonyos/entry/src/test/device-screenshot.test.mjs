import assert from 'node:assert/strict';
import test from 'node:test';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { decodeFlexibleBase64, mediaBytesToDataUrl } from '../main/ets/state/MediaProtocol.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const album = 'file://media/Photo/1/test.png';

function viewer({ destinations = [album], failure, capture = async () => png } = {}) {
  const calls = [];
  const fileIo = {
    OpenMode: { CREATE: 1, TRUNC: 2, WRITE_ONLY: 4, READ_WRITE: 8 },
    async open(path) {
      calls.push(['open', path]);
      return { fd: path === album ? 2 : 1 };
    },
    async write(fd, buffer) {
      calls.push(['write', fd, Buffer.from(buffer).toString('base64')]);
      if (fd === 2 && failure === 'write') throw new Error('disk full');
      return fd === 2 && failure === 'short' ? 2 : buffer.byteLength;
    },
    async fsync(fd) { calls.push(['flush', fd]); },
    async close(file) {
      calls.push(['close', file.fd]);
      if (file.fd === 2 && failure === 'close') throw new Error('close failed');
    },
    async unlink(path) { calls.push(['unlink', path]); },
  };
  const photoAccessHelper = {
    PhotoType: { IMAGE: 1 },
    getPhotoAccessHelper: () => ({
      async showAssetsCreationDialog(sources, configs) {
        calls.push(['dialog', sources, configs]);
        return destinations;
      },
      async release() {},
    }),
  };
  const parts = {
    ...kit, emptySecuritySnapshot: () => ({ locked: false }), yuyuUiCopy, ...load('theme/TerminalDevicesStrings.ets'), decodeFlexibleBase64, mediaBytesToDataUrl,
    fileIo, photoAccessHelper, fileUri: { getUriFromPath: path => 'file://' + path },
    util: { generateRandomUUID: () => 'random' },
  };
  const { deviceDisconnectLabel } = load('components/LiveSurfaceParts.ets', parts);
  Object.assign(parts, { deviceDisconnectLabel }, load('yuyu/DeviceScreenshot.ets', parts));
  const { DeviceViewerPage } = load('pages/DeviceViewerPage.ets', parts);
  const page = Object.assign(new DeviceViewerPage.struct(), {
    hostId: 'host', embedded: true, palette: {}, language: 'zh-CN',
    device: { id: '1', name: 'Phone/Max', platform: 'ios', state: 'booted' },
    getUIContext: () => ({ getHostContext: () => ({ tempDir: '/tmp' }) }),
    store: {
      isHostConnected: () => true,
      deviceScreenshot: capture,
      showToast: message => calls.push(['toast', message]),
    },
  });
  return { page, calls };
}

test('approved capture writes the requested PNG and closes it before success', async () => {
  const { page, calls } = viewer();
  await page.captureScreenshot();
  const dialog = calls.find(([key]) => key === 'dialog');
  assert.ok(dialog, 'missing album confirmation');
  const temp = calls[0][1];
  assert.deepEqual(dialog[1], ['file://' + temp]);
  assert.match(dialog[2][0].title, /^Phone_Max-\d+$/);
  assert.equal(dialog[2][0].fileNameExtension, 'png');
  assert.equal(dialog[2][0].photoType, 1);
  assert.deepEqual(calls, [
    ['open', temp], ['write', 1, png], ['close', 1], dialog,
    ['open', album], ['write', 2, png], ['flush', 2], ['close', 2], ['unlink', temp], ['toast', '已保存设备截屏'],
  ]);
});

test('declining cleans up the preview without writing to Photos', async () => {
  const { page, calls } = viewer({ destinations: [] });
  await page.captureScreenshot();
  assert.deepEqual(calls.at(-1), ['toast', '未保存设备截屏']);
  assert.deepEqual(calls.map(([key]) => key), ['open', 'write', 'close', 'dialog', 'unlink', 'toast']);
});

for (const failure of ['write', 'short', 'close']) {
  test('album ' + failure + ' failure closes the file and never reports success', async () => {
    const { page, calls } = viewer({ failure });
    await page.captureScreenshot();
    assert.deepEqual(calls.slice(-3), [['close', 2], ['unlink', calls[0][1]], ['toast', '设备截屏保存失败']]);
  });
}

test('creation error codes never become write destinations', async () => {
  for (const code of ['-3006', '-2004', '-203']) {
    const { page, calls } = viewer({ destinations: [code] });
    await page.captureScreenshot();
    assert.deepEqual(calls.at(-1), ['toast', '设备截屏保存失败']);
    assert.equal(calls.filter(([key]) => key === 'open').length, 1);
  }
});

test('missing or unavailable screenshots never open the dialog', async () => {
  for (const capture of [async () => null, async () => '', async () => { throw new Error('offline'); }]) {
    const { page, calls } = viewer({ capture });
    await page.captureScreenshot();
    assert.deepEqual(calls, [['toast', '未能截取设备画面']]);
  }
});

test('unreadable PNG data fails before staging a preview', async () => {
  const { page, calls } = viewer({ capture: async () => 'bm90IGFuIGltYWdl' });
  page.language = 'en';
  await page.captureScreenshot();
  assert.deepEqual(calls, [['toast', 'Could not save screenshot']]);
});

test('camera and menu share one pending save and allow retry after cancellation', async () => {
  let count = 0;
  const { page, calls } = viewer({ destinations: [], capture: async () => { count++; return png; } });
  const buttons = controls(page);
  buttons.find(item => item.label === 'camera').press();
  page.moreMenuItems().find(item => item.label === '截屏').action();
  assert.equal(count, 1, 'duplicate screenshot request');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(([key]) => key === 'dialog').length, 1);
  await page.captureScreenshot();
  assert.equal(count, 2);
});

test('recording needs live video and exposes stop and elapsed time in both layouts', () => {
  const { page } = viewer();
  assert.ok(!page.moreMenuItems().some(item => item.label === '录屏'));
  page.liveVideo = true;
  assert.ok(page.moreMenuItems().some(item => item.label === '录屏'));
  page.recording = true;
  page.elapsed = 65;
  for (const embedded of [true, false]) {
    page.embedded = embedded;
    assert.match(textOn(page), /正在录屏.*01:05/);
    assert.ok(controls(page).some(item => item.label.includes('停止录屏')));
  }
});

function recording(failure, orientation = 'portrait') {
  const calls = [], chunks = [];
  let now = 50;
  const io = {
    now: () => now,
    async write(bytes) {
      calls.push('write');
      if (failure === 'disk') throw new Error('disk');
      if (failure === 'short') throw new Error('short');
      chunks.push(Buffer.from(bytes));
    },
    async close() { calls.push('close'); if (failure === 'close') throw new Error('close'); },
    async request() {
      calls.push('request');
      if (failure === 'denied') throw new Error('denied');
      return failure === 'cancel' ? [] : [album];
    },
    async copy() { calls.push('copy'); if (failure === 'copy') throw new Error('short'); },
    async remove() { calls.push('remove'); },
  };
  const screen = { orientation, width: 320, height: 640, codec: 'avc1.64001f' };
  const description = new Uint8Array([1,100,0,31,255,225,0,2,103,66,1,0,2,104,206]);
  const writer = new kit.DeviceRecording(io);
  const append = (key, ms) => {
    now += ms;
    writer.append(screen, description, { key, bytes: new Uint8Array([0,0,0,2,key ? 101 : 65,136]) });
  };
  return { writer, append, calls, chunks, advance: ms => { now += ms; } };
}

test('zero usable frames never create a movie or ask for album access', async () => {
  const { writer, append, calls } = recording();
  append(false, 100);
  assert.equal(await writer.finish(), 'empty');
  assert.deepEqual(calls, []);
});

test('disconnect keeps the playable prefix, closes once and defers consent until foreground', async () => {
  const { writer, calls, append, advance, chunks } = recording();
  append(false, 300);
  append(true, 500);
  append(false, 50);
  advance(950);
  const end = writer.finish();
  assert.equal(end, writer.finish());
  append(true, 8000);
  assert.equal(await end, 'ready');
  assert.equal(calls.at(-1), 'close');
  const movie = Buffer.concat(chunks);
  assert.equal(movie.toString('ascii', 4, 8), 'ftyp');
  assert.equal(movie.readUInt32BE(movie.indexOf('mvhd') + 20), 1000);
  assert.equal(movie.readUInt32BE(movie.indexOf('stsz') + 12), 2);
  assert.equal(await writer.save(), 'saved');
  assert.equal(await writer.save(), 'saved');
  assert.deepEqual(calls.filter(v => v !== 'write'), ['close','request','copy','remove']);
});

for (const [failure, result] of [['denied','denied'],['cancel','cancel'],['disk','disk'],['short','short'],
  ['close','failed'],['copy','short']]) {
  test('video ' + failure + ' reports no success and removes its temporary file', async () => {
    const { writer, calls, append } = recording(failure);
    append(true, 100);
    assert.equal(await writer.save(), result);
    assert.equal(calls.at(-1), 'remove');
    if (['disk','short','close'].includes(failure)) assert.ok(!calls.includes('request'));
  });
}

test('a slow movie sink bounds the queue and resumes only at a keyframe', async () => {
  const { writer, append, chunks } = recording();
  append(true, 0);
  for (let i = 0; i < 100; i++) append(false, 10);
  await new Promise(resolve => setImmediate(resolve));
  append(false, 10);
  append(true, 10);
  await writer.finish();
  const movie = Buffer.concat(chunks);
  assert.equal(movie.readUInt32BE(movie.indexOf('stsz') + 12), 13);
});

test('a video goes through the video dialog after close and a partial album write fails', async () => {
  const calls = [];
  const fileIo = {
    OpenMode: { CREATE: 1, TRUNC: 2, READ_ONLY: 4, WRITE_ONLY: 8 },
    async open(path) { return { fd: path === album ? 2 : 1 }; },
    async write(fd, bytes) { return fd === 2 ? 1 : bytes.byteLength; },
    async fsync(fd) { calls.push(['sync',fd]); },
    async close(file) { calls.push(['close',file.fd]); },
    async unlink(path) { calls.push(['remove',path]); },
    async stat() { return { size: 12 }; }, async read() { return 12; },
  };
  const photoAccessHelper = {
    PhotoType: { VIDEO: 2 },
    getPhotoAccessHelper: () => ({
      async showAssetsCreationDialog(sources, [config]) {
        calls.push(['consent',sources[0],config.photoType,config.fileNameExtension]);
        return [album];
      },
      async release() {},
    }),
  };
  const { deviceMovieIO } = load('yuyu/DeviceMovie.ets', {
    fileIo, photoAccessHelper, fileUri: { getUriFromPath: path => 'file://' + path },
    util: { generateRandomUUID: () => 'random' }, systemDateTime: { getUptime: () => 10, TimeType: {} },
    HOST_FOREGROUND_KEY: 'active', APP_INACTIVE_PRIVACY_KEY: 'private',
    AppStorage: { get: key => key === 'active' }, securityLock: { snapshot: () => ({ locked: false }) },
  });
  const writer = new kit.DeviceRecording(deviceMovieIO({ tempDir: '/tmp' }));
  writer.append({ width: 320, height: 640, codec: 'avc1' }, new Uint8Array([1]), { key: true, bytes: new Uint8Array([1]) });
  assert.equal(await writer.save(), 'short');
  assert.deepEqual(calls, [['sync',1],['close',1],['consent','file:///tmp/random.mp4',2,'mp4'],
    ['close',2],['close',1],['remove','/tmp/random.mp4']]);
});

test('landscape simulator movies carry the same clockwise quarter turn as the preview', async () => {
  const { writer, chunks, append } = recording(undefined, 'landscape_left');
  append(true, 0);
  await writer.finish();
  const movie = Buffer.concat(chunks);
  const offset = movie.indexOf('tkhd') + 44;
  assert.deepEqual(Array.from({ length: 9 }, (_, i) => movie.readInt32BE(offset + i * 4)),
    [0,65536,0,-65536,0,0,640 * 65536,0,0x40000000]);
});

test('disconnect explains which devices stay connected, keep running or shut down', () => {
  const { page } = viewer();
  const disconnect = (kind, bootedByHost) => {
    Object.assign(page.device, { kind, bootedByHost, problems: [] });
    return page.moreMenuItems().find(item => item.key === 'disconnect').label;
  };
  assert.match(disconnect('physical', false), /保持连接/);
  assert.match(disconnect('emulator', false), /保持开启/);
  assert.match(disconnect('simulator', true), /同时关闭/);
});

test('the device menu cannot disconnect a device on another server', async () => {
  const { page } = viewer();
  const sent = [];
  page.openedScope = page.store.hostViewScope = 'original server';
  page.store.deviceClose = async () => sent.push('close');
  const disconnect = page.moreMenuItems().find(item => item.key === 'disconnect');
  page.store.hostViewScope = 'another server';
  disconnect.action();
  await Promise.resolve();
  assert.deepEqual(sent, []);
  assert.equal(page.moreMenuItems().length, 0);
});
