import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_IMAGE_BYTES, MAX_PIXELS, imageInfo, isForeignShareUri } from '@yuyu/kit';
import { parseExifOrientation } from '../main/ets/components/BotAvatarPhoto.ts';
import { setImmediate } from 'node:timers/promises';
import { DesktopClipboardImage } from '../main/ets/state/DesktopClipboardImage.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const png = 'image/png';
const jpeg = 'image/jpeg';
const uri = 'file://media/Photo/25/album/shot.png';
const active = () => true;

// Only headers are needed by the wire parser. ImageKit owns the pixel data.
function header(mime, width, height) {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);
  if (mime === png) {
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    view.setUint32(16, width);
    view.setUint32(20, height);
  } else {
    bytes.set([255, 216, 255, 192, 0, 17, 8]);
    view.setUint16(7, height);
    view.setUint16(9, width);
  }
  return bytes;
}

function clipboard({ text = '', shareOption = 2, address, pixels, data = new Map() } = {}) {
  const record = {
    getValidTypes(types) { return types.filter(type => data.has(type)); },
    async getData(type) { return data.get(type); },
  };
  return {
    hasType(type) {
      return data.has(type) || (type === 'text/plain' && !!text) ||
        (type === 'text/uri' && !!address) || (type === 'pixelMap' && !!pixels);
    },
    getPrimaryText: () => text, getPrimaryUri: () => address, getPrimaryPixelMap: () => pixels,
    getProperty: () => ({ shareOption }), getRecordCount: () => data.size ? 1 : 0, getRecord: () => record,
  };
}

function fixture(mime = png, width = 32, height = 20) {
  const f = {
    files: [], closed: [], frames: 1, exif: 'Top-left', operations: [], decodes: [], encodes: [], releases: [],
    writes: [], original: header(mime, width, height), sources: [],
  };
  function pixel(w, h) {
    return {
      async getImageInfo() { return { size: { width: w, height: h }, mimeType: mime }; },
      async flip(x, y) { f.operations.push(['flip', x, y]); },
      async rotate(angle) {
        f.operations.push(['rotate', angle]);
        await f.rotating?.();
        if (angle !== 180) [w, h] = [h, w];
      },
      async createScaledPixelMap(x, y) {
        f.operations.push(['scale', x, y]);
        return pixel(Math.round(w * x), Math.round(h * y));
      },
      async release() { f.releases.push('pixels'); await f.releasing?.(); },
    };
  }
  f.pixels = () => pixel(width, height);
  const image = {
    PropertyKey: { ORIENTATION: 'Orientation' }, DecodingDynamicRange: { SDR: 1 }, PixelMapFormat: { RGBA_8888: 3 },
    createImageSource(value) {
      f.sources.push(value);
      return {
        async getImageInfo() { return { size: { width, height }, mimeType: mime }; },
        async getFrameCount() { return f.frames; },
        async getImageProperty() { return f.exif; },
        async createPixelMap(options) {
          f.decodes.push(options);
          await f.decoding?.();
          return pixel(options.desiredSize.width, options.desiredSize.height);
        },
        async release() { f.releases.push('source'); },
      };
    },
    createImagePacker() {
      return {
        async packToData(map, options) {
          const size = (await map.getImageInfo()).size;
          f.encodes.push({ ...options, ...size });
          await f.packing?.();
          return header(options.format, size.width, size.height).buffer;
        },
        async release() { f.releases.push('packer'); },
      };
    },
  };
  let offset = 0;
  const fileIo = {
    OpenMode: { READ_ONLY: 0 }, WhenceType: { SEEK_SET: 0 },
    async open(address) {
      f.files.push(address);
      if (f.denied) throw new Error('No URI grant');
      return { fd: 4 };
    },
    async stat() { return { size: f.fileSize ?? f.original.length }; },
    lseek() { offset = 0; },
    async read(fd, buffer, options) {
      const size = Math.min(7, options?.length ?? buffer.byteLength, f.original.length - offset);
      new Uint8Array(buffer).set(f.original.subarray(offset, offset + size));
      offset += size;
      return size;
    },
    async close(file) { f.closed.push(file.fd); },
  };
  const pasteboard = {
    ShareOption: { CROSSDEVICE: 2 }, MIMETYPE_TEXT_PLAIN: 'text/plain',
    MIMETYPE_TEXT_URI: 'text/uri', MIMETYPE_PIXELMAP: 'pixelMap',
    createData: (type, bitmap) => ({ type, bitmap }),
    getSystemPasteboard: () => ({
      getChangeCount: () => f.change,
      async setData(value) {
        f.writes.push({ type: value.type, ...(await value.bitmap.getImageInfo()).size });
        await f.write?.();
      },
    }),
  };
  const bundleManager = {
    BundleFlag: { GET_BUNDLE_INFO_DEFAULT: 0 }, getBundleInfoForSelf: async () => ({ name: 'own.app' }),
  };
  const deps = { image, fileIo, pasteboard, bundleManager, parseExifOrientation, isForeignShareUri,
    imageInfo, MAX_IMAGE_BYTES, MAX_PIXELS };
  const { readDesktopImage, writeDesktopImage } = load('state/DesktopImage.ets', deps);
  Object.assign(f, load('state/DesktopPasteboard.ets', { pasteboard, writeDesktopImage, readDesktopImage }));
  f.read = (options, current = active) => readDesktopImage(clipboard(options), current);
  f.writeImage = (bytes = f.original, current = active) => writeDesktopImage(bytes, current);
  return f;
}

test('only cross-device clipboard images without text are read and private URIs are never opened', async () => {
  const f = fixture();
  for (const shared of [{ text: 'caption' }, { shareOption: 0 }, { shareOption: 1 }, { shareOption: null }]) {
    assert.equal(await f.read({ ...shared, address: uri, pixels: f.pixels() }), undefined);
  }
  for (const address of ['https://other/shot.png', 'file:///private/shot.png', 'file://own.app/a.png',
    'file://%6fwn.app/secret.png', 'file://other/photos/../secret.png']) {
    assert.equal(await f.read({ address }), undefined);
  }
  assert.equal(await f.read({ address: uri }, () => false), undefined);
  assert.deepEqual(f.files, []);
  assert.deepEqual(f.sources, []);
  f.denied = true;
  assert.equal(await f.read({ address: uri }), undefined);
  assert.deepEqual(f.files, [uri]);
});

test('an upright static PNG or JPEG retains its encoded bytes over short reads and custom records', async () => {
  for (const mime of [png, jpeg]) {
    const f = fixture(mime);
    const original = { mime, width: 32, height: 20, bytes: f.original };
    assert.deepEqual(await f.read({ address: uri }), original);
    assert.deepEqual(f.closed, [4]);
    const fromRecord = await f.read({ data: new Map([[mime, f.original.buffer]]) });
    assert.deepEqual(fromRecord, original);
    assert.equal(fromRecord.bytes.buffer, f.original.buffer);
    assert.deepEqual(f.decodes, []);
    assert.deepEqual(f.encodes, []);
    assert.deepEqual(f.releases, ['source', 'source']);
  }
});

test('oversized photos scale before decode and EXIF mirrors and rotations precede metadata-free JPEG', async () => {
  for (const [exif, operations] of [
    ['Top-left', []], ['2', [['flip', true, false]]], ['3', [['rotate', 180]]],
    ['Bottom-left', [['flip', false, true]]], ['5', [['flip', true, false], ['rotate', 270]]],
    ['Right-top', [['rotate', 90]]], ['7', [['flip', true, false], ['rotate', 90]]],
    ['Left-bottom', [['rotate', 270]]],
  ]) {
    const f = fixture('image/heic', 12000, 9000);
    f.exif = exif;
    const result = await f.read({ address: uri });
    assert.deepEqual(f.operations, operations);
    assert.equal(result.mime, jpeg);
    const desired = f.decodes[0].desiredSize;
    assert.ok(desired.width * desired.height <= MAX_PIXELS);
    assert.ok(desired.width * desired.height > MAX_PIXELS * 0.99);
    assert.ok(Math.abs(desired.width / desired.height - 4 / 3) < 0.001);
    assert.equal(result.width, operations.some(op => op[1] === 90 || op[1] === 270) ? desired.height : desired.width);
    assert.equal(f.encodes[0].quality, 90);
    assert.equal(f.encodes[0].needsPackProperties, false);
    assert.deepEqual(f.releases.sort(), ['packer', 'pixels', 'source']);
  }
});

test('animated inputs only encode frame zero and a PixelMap can be copied without a URI', async () => {
  for (const mime of ['image/gif', 'image/webp', png]) {
    const f = fixture(mime);
    f.frames = 3;
    assert.equal((await f.read({ address: uri })).mime, jpeg);
    assert.deepEqual(f.decodes.map(d => d.index), [0]);
    assert.equal(f.encodes.length, 1);
  }
  const f = fixture(png, 8000, 8000);
  f.packing = () => assert.deepEqual(f.releases, ['pixels']);
  const result = await f.read({ pixels: f.pixels() });
  assert.ok(result.width * result.height <= MAX_PIXELS);
  assert.equal(f.operations[0][0], 'scale');
  assert.deepEqual(f.releases.sort(), ['packer', 'pixels', 'pixels']);
});

test('an inaccessible URI falls back to a PixelMap on the same record and PNG animation is never passed through', async () => {
  const f = fixture();
  f.denied = true;
  const fallback = await f.read({ data: new Map([['text/uri', uri], ['pixelMap', f.pixels()]]) });
  assert.equal(fallback.mime, png);
  assert.deepEqual(f.files, [uri]);
  assert.deepEqual(f.releases.sort(), ['packer', 'pixels']);
  const animated = fixture();
  const bytes = new Uint8Array(53);
  bytes.set(animated.original);
  bytes.set([0, 0, 0, 8, 97, 99, 84, 76], 33);
  assert.equal((await animated.read({ data: new Map([[png, bytes.buffer]]) })).mime, jpeg);
  assert.deepEqual(animated.decodes.map(d => d.index), [0]);
});

test('oversized encoded data and cancelled packing release all resources without producing a transfer', async () => {
  const f = fixture(png);
  f.fileSize = MAX_IMAGE_BYTES + 1;
  assert.equal(await f.read({ address: uri }), 'large');
  assert.deepEqual(f.decodes, []);
  assert.deepEqual(f.closed, [4]);
  const photo = fixture('image/heif');
  let live = true;
  photo.packing = () => { live = false; };
  assert.equal(await photo.read({ address: uri }, () => live), undefined);
  assert.deepEqual(photo.closed, [4]);
  assert.deepEqual(photo.releases.sort(), ['packer', 'pixels', 'source']);
});

test('incoming images are checked before decode and published as a system PixelMap while still active', async () => {
  for (const mime of [png, jpeg]) {
    const f = fixture(mime);
    f.exif = 'Right-top';
    await f.writeImage();
    assert.deepEqual(f.writes, [{ type: 'pixelMap', width: 20, height: 32 }]);
    assert.deepEqual(f.releases.sort(), ['pixels', 'source']);
  }
  const stale = fixture();
  let live = true;
  stale.decoding = () => { live = false; };
  await stale.writeImage(stale.original, () => live);
  assert.deepEqual(stale.writes, []);
  assert.deepEqual(stale.releases.sort(), ['pixels', 'source']);
  const invalid = fixture();
  await assert.rejects(invalid.writeImage(Uint8Array.of(1, 2, 3)));
  await assert.rejects(invalid.writeImage(header(png, 9000, 9000)));
  assert.deepEqual(invalid.sources, []);
  await assert.rejects(invalid.writeImage(header(png, 20, 20)));
  await assert.rejects(invalid.writeImage(header(jpeg, 32, 20)));
  assert.deepEqual(invalid.decodes, []);
  assert.deepEqual(invalid.releases, ['source', 'source']);
  const failed = fixture();
  failed.write = () => { throw new Error('pasteboard unavailable'); };
  await assert.rejects(failed.writeImage());
  assert.deepEqual(failed.releases.sort(), ['pixels', 'source']);
});

test('alternate plain text on this or a later record wins before any picture is read', async () => {
  for (const later of [false, true]) {
    const data = clipboard({ data: new Map([[png, new ArrayBuffer(8)]]) });
    const records = later ? ['', 'notes'] : ['notes'];
    const reads = [];
    data.getRecordCount = () => records.length;
    data.getRecord = index => ({
      getValidTypes: types => types.filter(type => type === 'text/plain' || type === png),
      getData: async type => { reads.push(type); return records[index]; },
    });
    const board = { getData: async () => data, getChangeCount: () => 3 };
    const { desktopPaste } = load('state/DesktopPasteboard.ets', {
      pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain', ShareOption: { CROSSDEVICE: 2 }, getSystemPasteboard: () => board },
    });
    assert.deepEqual(await desktopPaste(active, false), { text: 'notes', shareable: true });
    assert.deepEqual(reads, records.map(() => 'text/plain'));
    data.getProperty = () => ({ shareOption: 1 });
    assert.deepEqual(await desktopPaste(active, false), { text: '', shareable: false, notice: 'localOnly' });
    assert.equal(reads.length, records.length);
  }
});

test('remember the successful pasteboard write before releasing pixels, not after a newer copy', async () => {
  const f = fixture();
  f.change = 8;
  f.write = () => { f.change++; };
  const observed = [];
  f.releasing = () => { observed.push('release'); f.change++; };
  const result = await f.desktopWriteImage(f.original, active, count => observed.push(count));
  assert.deepEqual(observed, [9, 'release']);
  assert.equal(result, 9);
});

test('cancel and repaste keep only the newest photo until native processing releases its pixels', async () => {
  for (const phase of ['decoding', 'rotating', 'packing']) {
    const gate = Promise.withResolvers();
    const f = fixture('image/heif', 6000, 5000);
    f.exif = 'Right-top';
    f[phase] = () => gate.promise;
    const reads = [], offers = [];
    const images = new DesktopClipboardImage({
      active, invalidateText() {}, publish() {}, notice(code) { assert.fail(code); },
    });
    images.connected({ cancel() {}, offer() { offers.push(true); return 1; } });
    for (let i = 1; i <= 3; i++) {
      images.cancel();
      images.paste(i, current => {
        reads.push([i, f.releases.filter(r => r === 'pixels').length]);
        return f.read({ address: uri }, current);
      }, images.target, images.revision);
      await setImmediate();
    }
    const started = reads.slice();
    gate.resolve();
    await setImmediate();
    images.reset();
    assert.deepEqual(started, [[1, 0]], phase);
    assert.deepEqual(reads, [[1, 0], [3, 1]], phase);
    assert.equal(offers.length, 1);
    assert.equal(f.releases.filter(r => r === 'pixels').length, 2);
  }
});

test('a broken alternate text does not hide a later text or authorize a fallback image', async () => {
  const data = clipboard();
  const records = [null, 'still text'];
  data.getRecordCount = () => records.length;
  data.getRecord = i => ({
    getValidTypes: () => ['text/plain'],
    async getData() { if (!records[i]) throw Error('unavailable'); return records[i]; },
  });
  const { desktopPaste } = load('state/DesktopPasteboard.ets', {
    pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain', ShareOption: { CROSSDEVICE: 2 },
      getSystemPasteboard: () => ({ getData: async () => data, getChangeCount: () => 1 }) },
  });
  assert.deepEqual(await desktopPaste(active, false), { text: 'still text', shareable: true });
  records.pop();
  await assert.rejects(desktopPaste(active, false));
});
