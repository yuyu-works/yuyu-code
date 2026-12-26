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
  Object.assign(parts, load('yuyu/DeviceScreenshot.ets', parts));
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
  buttons.find(item => item.label === '截屏').press();
  assert.equal(count, 1, 'duplicate screenshot request');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(([key]) => key === 'dialog').length, 1);
  await page.captureScreenshot();
  assert.equal(count, 2);
});

test('viewer offers no recording controls or timer', () => {
  const { page } = viewer();
  assert.ok(!controls(page).some(item => item.label.includes('录屏')), 'recording still offered');
  page.recording = true;
  assert.doesNotMatch(textOn(page), /正在录屏/);
});
