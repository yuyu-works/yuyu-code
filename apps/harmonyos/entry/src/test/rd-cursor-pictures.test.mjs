import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const PNG_SIG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) !== 0 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(tag, data = new Uint8Array(0)) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function makeCursorImage(id, width, height, hotX, hotY, scale = 1) {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width * scale);
  view.setUint32(4, height * scale);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = kit.concatBytes([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', Uint8Array.of(0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01)),
    pngChunk('IEND'),
  ]);
  const parsed = kit.parseRemoteDesktopCursorImage({
    type: 'cursor.image', id, width, height, hotX, hotY, png: kit.encodeBase64(png),
  });
  assert.ok(parsed);
  return parsed;
}

test('DesktopCursorPictures decodes via ImageSource, verifies dimensions, and releases sources and PixelMaps', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sourcesReleased = [];
  const pixelsReleased = [];
  let nextDecodeInfo = null;
  let nextPixelInfo = null;
  let seq = 0;

  const image = {
    PixelMapFormat: { RGBA_8888: 3 },
    DecodingDynamicRange: { SDR: 1 },
    createImageSource(buffer) {
      assert.ok(buffer instanceof ArrayBuffer);
      const id = ++seq;
      const view = new DataView(buffer);
      const w = view.getUint32(16);
      const h = view.getUint32(20);
      return {
        async getImageInfo() {
          return nextDecodeInfo ?? { mimeType: 'image/png', size: { width: w, height: h } };
        },
        async createPixelMap() {
          const pmId = id;
          return {
            pmId,
            async getImageInfo() {
              return nextPixelInfo ?? { size: { width: w, height: h } };
            },
            async release() {
              pixelsReleased.push(pmId);
            },
          };
        },
        async release() {
          sourcesReleased.push(id);
        },
      };
    },
  };

  const { DesktopCursorPictures } = load('state/DesktopCursorPictures.ets', { ...kit, image });
  let changes = 0;
  const pictures = new DesktopCursorPictures(() => changes++);
  pictures.ready('v-1', true);

  // Decode a 2x cursor and display it.
  const img1 = makeCursorImage('0000000000000001', 16, 16, 4, 8, 2);
  await pictures.add(img1);
  assert.deepEqual(sourcesReleased, [1]);
  const shown = pictures.select(true, img1.id);
  assert.ok(shown);
  assert.equal(shown.bitmap.pmId, 1);
  assert.equal(shown.width, 16);
  assert.equal(shown.height, 16);
  assert.equal(shown.hotX, 4);
  assert.equal(shown.hotY, 8);

  // Unpublished image is released immediately on reset; published image releases after the 200ms render grace.
  const img2 = makeCursorImage('0000000000000002', 8, 8, 0, 0, 1);
  await pictures.add(img2);
  pictures.reset();
  assert.equal(changes, 1);
  assert.deepEqual(pixelsReleased, [2]);
  t.mock.timers.tick(200);
  assert.deepEqual(pixelsReleased, [2, 1]);

  // Mismatched decoded PixelMap size is immediately released and rejected.
  pictures.ready('v-2', true);
  nextPixelInfo = { size: { width: 99, height: 99 } };
  const img3 = makeCursorImage('0000000000000003', 8, 8, 0, 0, 1);
  await pictures.add(img3);
  assert.equal(pictures.select(true, img3.id), undefined);
  assert.deepEqual(pixelsReleased, [2, 1, 3]);
  assert.deepEqual(sourcesReleased, [1, 2, 3]);
});
