import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY,
  REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES,
  RemoteDesktopControlDecoder,
  concatBytes,
  encodeBase64,
  encodeRemoteDesktopControlMessage,
  isRemoteDesktopCursorImageId,
  parseRemoteDesktopCursorImage,
  parseRemoteDesktopCursorState,
  utf8Encode,
} from '../main/ets/index.ts';

const VALID_ID = '1234567890abcdef';
const PNG_SIG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) !== 0 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(tag, data = new Uint8Array(0), crcXor = 0) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i);
  out.set(data, 8);
  const computed = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, (computed ^ crcXor) >>> 0);
  return out;
}

function ihdrData(width, height) {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = 8; // bit depth
  data[9] = 6; // RGBA
  return data;
}

function makePng(pixelWidth, pixelHeight, options = {}) {
  const parts = [PNG_SIG];
  if (options.ihdr !== false) {
    parts.push(pngChunk('IHDR', ihdrData(pixelWidth, pixelHeight), options.ihdrCrcXor ?? 0));
  }
  if (options.duplicateIhdr) {
    parts.push(pngChunk('IHDR', ihdrData(pixelWidth, pixelHeight)));
  }
  if (options.acTL) {
    const actl = new Uint8Array(8);
    new DataView(actl.buffer).setUint32(0, 2);
    parts.push(pngChunk('acTL', actl));
  }
  if (options.idat !== false) {
    const idatBytes = options.idatBytes ?? Uint8Array.of(0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01);
    parts.push(pngChunk('IDAT', idatBytes, options.idatCrcXor ?? 0));
  }
  if (options.iend !== false) {
    parts.push(pngChunk('IEND', options.iendBytes ?? new Uint8Array(0), options.iendCrcXor ?? 0));
  }
  if (options.trailing) {
    parts.push(options.trailing);
  }
  return concatBytes(parts);
}

function cursorImageMessage(overrides = {}) {
  const bytes = overrides._bytes ?? makePng(8, 8);
  const msg = {
    type: 'cursor.image',
    id: VALID_ID,
    width: 8,
    height: 8,
    hotX: 2,
    hotY: 3,
    png: encodeBase64(bytes),
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (key === '_bytes') continue;
    if (value === undefined) delete msg[key];
    else msg[key] = value;
  }
  return msg;
}

function encodeRawControlJson(json) {
  const body = utf8Encode(json);
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, body.length);
  out.set(body, 4);
  return out;
}

test('accepts valid 1x and 2x cursor images and clamps display size to 96 vp', () => {
  assert.equal(REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY, 'cursor.image');

  // Valid 1x image (8x8 points, 8x8 pixels)
  const oneXBytes = makePng(8, 8);
  const oneX = parseRemoteDesktopCursorImage(cursorImageMessage({
    width: 8, height: 8, hotX: 2, hotY: 3, _bytes: oneXBytes,
  }));
  assert.ok(oneX);
  assert.equal(oneX.id, VALID_ID);
  assert.equal(oneX.scale, 1);
  assert.equal(oneX.width, 8);
  assert.equal(oneX.height, 8);
  assert.equal(oneX.hotX, 2);
  assert.equal(oneX.hotY, 3);
  assert.equal(oneX.displayWidth, 8);
  assert.equal(oneX.displayHeight, 8);
  assert.equal(oneX.displayHotX, 2);
  assert.equal(oneX.displayHotY, 3);
  assert.deepEqual(oneX.bytes, oneXBytes);

  // Valid 2x image (4x4 points, 8x8 pixels)
  const twoXBytes = makePng(8, 8);
  const twoX = parseRemoteDesktopCursorImage(cursorImageMessage({
    width: 4, height: 4, hotX: 1, hotY: 2, _bytes: twoXBytes,
  }));
  assert.ok(twoX);
  assert.equal(twoX.scale, 2);
  assert.equal(twoX.displayWidth, 4);
  assert.equal(twoX.displayHeight, 4);
  assert.equal(twoX.displayHotX, 1);
  assert.equal(twoX.displayHotY, 2);

  // Oversized logical dimensions (within 1..128) scale proportionally to max side 96
  const wide = parseRemoteDesktopCursorImage(cursorImageMessage({
    width: 128, height: 64, hotX: 100, hotY: 16, _bytes: makePng(128, 64),
  }));
  assert.ok(wide);
  assert.equal(wide.scale, 1);
  assert.equal(wide.displayWidth, 96);
  assert.equal(wide.displayHeight, 48);
  assert.equal(wide.displayHotX, 75);
  assert.equal(wide.displayHotY, 12);

  // Boundary 128x128 @ 2x (256x256 pixels)
  const max2x = parseRemoteDesktopCursorImage(cursorImageMessage({
    width: 128, height: 128, hotX: 127, hotY: 0, _bytes: makePng(256, 256),
  }));
  assert.ok(max2x);
  assert.equal(max2x.scale, 2);
  assert.equal(max2x.displayWidth, 96);
  assert.equal(max2x.displayHeight, 96);
  assert.equal(max2x.displayHotX, 127 * 0.75);
  assert.equal(max2x.displayHotY, 0);
});

test('rejects every invalid cursor.image without affecting subsequent control messages', () => {
  const goodMsg = cursorImageMessage({ id: 'abcdef0123456789', width: 4, height: 4, hotX: 1, hotY: 2, _bytes: makePng(8, 8) });
  const goodParsed = parseRemoteDesktopCursorImage(goodMsg);
  assert.ok(goodParsed);

  const validPng = encodeBase64(makePng(8, 8));
  const cases = [
    ['oversized JSON (> 48 KiB)', cursorImageMessage({ extra: 'x'.repeat(REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES) })],
    ['oversized base64 png (> 48 KiB)', cursorImageMessage({ png: 'A'.repeat(REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES + 4) })],
    ['width 0', cursorImageMessage({ width: 0, hotX: 0 })],
    ['width 129', cursorImageMessage({ width: 129, _bytes: makePng(129, 8) })],
    ['height 0', cursorImageMessage({ height: 0, hotY: 0 })],
    ['height 129', cursorImageMessage({ height: 129, _bytes: makePng(8, 129) })],
    ['non-integer width', cursorImageMessage({ width: 4.1 })],
    ['dimension mismatch (width 1x, height 2x)', cursorImageMessage({ width: 8, height: 4, _bytes: makePng(8, 8) })],
    ['dimension mismatch (3x pixels)', cursorImageMessage({ width: 4, height: 4, _bytes: makePng(12, 12) })],
    ['dimension mismatch (half pixels)', cursorImageMessage({ width: 16, height: 16, _bytes: makePng(8, 8) })],
    ['animated PNG with acTL', cursorImageMessage({ _bytes: makePng(8, 8, { acTL: true }) })],
    ['bad IHDR CRC', cursorImageMessage({ _bytes: makePng(8, 8, { ihdrCrcXor: 1 }) })],
    ['bad IDAT CRC', cursorImageMessage({ _bytes: makePng(8, 8, { idatCrcXor: 0x10 }) })],
    ['bad IEND CRC', cursorImageMessage({ _bytes: makePng(8, 8, { iendCrcXor: 0xff }) })],
    ['uppercase hex id', cursorImageMessage({ id: '1234567890abcdeF' })],
    ['short id', cursorImageMessage({ id: 'a' })],
    ['long id', cursorImageMessage({ id: '1234567890abcdef0' })],
    ['non-hex id', cursorImageMessage({ id: '1234567890abcdeg' })],
    ['hotX negative', cursorImageMessage({ hotX: -1 })],
    ['hotX equals width', cursorImageMessage({ width: 8, hotX: 8 })],
    ['hotY negative', cursorImageMessage({ hotY: -1 })],
    ['hotY equals height', cursorImageMessage({ height: 8, hotY: 8 })],
    ['non-integer hotX', cursorImageMessage({ hotX: 1.5 })],
    ['trailing byte after IEND', cursorImageMessage({ _bytes: makePng(8, 8, { trailing: Uint8Array.of(0x00) }) })],
    ['trailing chunk after IEND', cursorImageMessage({ _bytes: makePng(8, 8, { trailing: pngChunk('tEXt', utf8Encode('a\0b')) }) })],
    ['non-empty IEND', cursorImageMessage({ _bytes: makePng(8, 8, { iendBytes: Uint8Array.of(0) }) })],
    ['missing IEND', cursorImageMessage({ _bytes: makePng(8, 8, { iend: false }) })],
    ['missing IDAT', cursorImageMessage({ _bytes: makePng(8, 8, { idat: false }) })],
    ['empty IDAT', cursorImageMessage({ _bytes: makePng(8, 8, { idatBytes: new Uint8Array(0) }) })],
    ['duplicate IHDR', cursorImageMessage({ _bytes: makePng(8, 8, { duplicateIhdr: true }) })],
    ['truncated base64', cursorImageMessage({ png: validPng.slice(0, -16) })],
    ['non-multiple-of-4 base64', cursorImageMessage({ png: validPng.slice(0, -1) })],
    ['base64 with whitespace', cursorImageMessage({ png: validPng.slice(0, 4) + '\n' + validPng.slice(4) })],
    ['base64url chars', cursorImageMessage({ png: validPng.replace('+', '-').slice(0, -4) + '____' })],
    ['wrong type', cursorImageMessage({ type: 'cursor.state' })],
  ];

  for (const [label, bad] of cases) {
    assert.equal(parseRemoteDesktopCursorImage(bad), null, `direct parse must reject: ${label}`);

    const decoder = new RemoteDesktopControlDecoder();
    const wire = concatBytes([
      encodeRemoteDesktopControlMessage(bad),
      encodeRemoteDesktopControlMessage(goodMsg),
    ]);
    const decoded = decoder.push(wire);
    assert.equal(decoded.ok, true, `control stream must stay alive for: ${label}`);
    const accepted = decoded.messages
      .filter(m => m.type === 'cursor.image')
      .map(parseRemoteDesktopCursorImage)
      .filter(Boolean);
    assert.equal(accepted.length, 1, `only the following valid image should survive: ${label}`);
    assert.deepEqual(accepted[0], goodParsed, `following image must be intact after: ${label}`);
  }

  // Wire JSON padded with spaces past 48 KiB is dropped by the control decoder without disrupting later messages.
  const paddedJson = JSON.stringify(cursorImageMessage()) + ' '.repeat(REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES);
  const decoder = new RemoteDesktopControlDecoder();
  const decoded = decoder.push(concatBytes([
    encodeRawControlJson(paddedJson),
    encodeRemoteDesktopControlMessage(goodMsg),
  ]));
  assert.equal(decoded.ok, true);
  assert.equal(decoded.messages.length, 1);
  assert.deepEqual(parseRemoteDesktopCursorImage(decoded.messages[0]), goodParsed);
});

test('parses cursor.state image id only when enabled and valid', () => {
  assert.equal(isRemoteDesktopCursorImageId(VALID_ID), true);
  assert.equal(isRemoteDesktopCursorImageId('1234567890abcdeF'), false);

  const base = { type: 'cursor.state', x: 0.25, y: 0.75, visible: true, shape: 'ibeam', image: VALID_ID };
  assert.deepEqual(parseRemoteDesktopCursorState(base, true), {
    x: 0.25, y: 0.75, visible: true, shape: 'ibeam', image: VALID_ID,
  });
  assert.deepEqual(parseRemoteDesktopCursorState(base, false), {
    x: 0.25, y: 0.75, visible: true, shape: 'ibeam',
  });
  assert.equal(Object.hasOwn(parseRemoteDesktopCursorState(base, false), 'image'), false);

  for (const badId of ['1234567890abcdeF', 'short', 42, null, undefined]) {
    const parsed = parseRemoteDesktopCursorState({ ...base, image: badId }, true);
    assert.deepEqual(parsed, { x: 0.25, y: 0.75, visible: true, shape: 'ibeam' });
    assert.equal(Object.hasOwn(parsed, 'image'), false);
  }

  assert.deepEqual(parseRemoteDesktopCursorState({ x: -1, y: 2, shape: 'unknown' }, true), {
    x: 0, y: 1, visible: true, shape: 'arrow',
  });
  assert.deepEqual(parseRemoteDesktopCursorState({ x: 0.5, y: 0.5, visible: false }, true), {
    x: 0.5, y: 0.5, visible: false, shape: 'arrow',
  });
  assert.equal(parseRemoteDesktopCursorState({ x: NaN, y: 0.5, visible: true }, true), null);
  assert.equal(parseRemoteDesktopCursorState({ x: 0.5, y: 0.5, visible: 'yes' }, true), null);
});
