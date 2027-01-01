import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RemoteDesktopCursorCache,
  concatBytes,
  encodeBase64,
  parseRemoteDesktopCursorImage,
} from '../main/ets/index.ts';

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

function makeCursorImage(id, width = 8, height = 8, hotX = 2, hotY = 3, scale = 1) {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width * scale);
  view.setUint32(4, height * scale);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = concatBytes([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', Uint8Array.of(0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01)),
    pngChunk('IEND'),
  ]);
  const parsed = parseRemoteDesktopCursorImage({
    type: 'cursor.image', id, width, height, hotX, hotY, png: encodeBase64(png),
  });
  assert.ok(parsed);
  return parsed;
}

function hexId(n) {
  return n.toString(16).padStart(16, '0');
}

test('image before state, after state, never arriving, and deduplicated single decode', async () => {
  const decodedIds = [];
  const released = [];
  let changes = 0;
  const gates = new Map();

  const cache = new RemoteDesktopCursorCache({
    async decode(image) {
      decodedIds.push(image.id);
      const deferred = gates.get(image.id);
      if (deferred) await deferred.promise;
      return {
        id: image.id,
        released: 0,
        release() {
          this.released++;
          released.push(this.id);
        },
      };
    },
    onChange() { changes++; },
  });

  // Disabled before ready or when host lacks capability.
  const imgA = makeCursorImage(hexId(1), 4, 4, 1, 2, 2);
  const imgB = makeCursorImage(hexId(2), 16, 16, 8, 8, 1);
  assert.equal(cache.add(imgA), undefined);
  cache.ready('v-old', false);
  assert.equal(cache.enabled, false);
  assert.equal(cache.add(imgA), undefined);
  assert.equal(cache.select(true, imgA.id), undefined);
  assert.deepEqual(decodedIds, []);

  // Enable capability.
  cache.ready('v-1', true);
  assert.equal(cache.enabled, true);

  // 1) Image arrives BEFORE cursor.state.
  await cache.add(imgA);
  // Duplicate add does not decode again.
  assert.equal(cache.add(imgA), undefined);
  assert.deepEqual(decodedIds, [imgA.id]);
  const shownA = cache.select(true, imgA.id);
  assert.ok(shownA);
  assert.equal(shownA.id, imgA.id);
  assert.equal(shownA.width, 4);
  assert.equal(shownA.height, 4);
  assert.equal(shownA.hotX, 1);
  assert.equal(shownA.hotY, 2);
  assert.equal(changes, 0);

  // 2) Image arrives AFTER cursor.state -> swaps in immediately without another mouse move.
  assert.equal(cache.select(true, imgB.id), undefined);
  const gateB = Promise.withResolvers();
  gates.set(imgB.id, gateB);
  const jobB = cache.add(imgB);
  assert.ok(jobB);
  // Duplicate add while still decoding does not decode twice.
  assert.equal(cache.add(imgB), undefined);
  assert.deepEqual(decodedIds, [imgA.id, imgB.id]);
  assert.equal(cache.current(), undefined);
  gateB.resolve();
  await jobB;
  assert.equal(changes, 1);
  assert.equal(cache.current()?.id, imgB.id);

  // 3) Image NEVER arrives -> stays undefined so caller draws preset shape.
  assert.equal(cache.select(true, hexId(999)), undefined);
  assert.equal(cache.current(), undefined);

  // Hidden cursor does not show an image, even when cached.
  assert.equal(cache.select(false, imgA.id), undefined);
  assert.equal(cache.current(), undefined);
  assert.equal(cache.select(true, imgA.id)?.bitmap, shownA.bitmap);
  assert.deepEqual(released, []);

  cache.reset();
  assert.deepEqual(released, [imgA.id, imgB.id]);
});

test('caps cache at 64 entries, evicts oldest first with release, and clears on new viewing session', async () => {
  const events = [];
  const bitmaps = new Map();
  const cache = new RemoteDesktopCursorCache({
    async decode(image) {
      const bm = {
        id: image.id,
        release() { events.push(['release', image.id]); },
      };
      bitmaps.set(image.id, bm);
      return bm;
    },
    onChange() { events.push(['change', cache.current()?.id ?? null]); },
  });

  cache.ready('v-1', true);
  for (let i = 0; i < 64; i++) {
    await cache.add(makeCursorImage(hexId(i)));
  }
  assert.equal(cache.size, 64);
  // Currently displaying the oldest entry (0).
  assert.equal(cache.select(true, hexId(0))?.bitmap, bitmaps.get(hexId(0)));
  assert.deepEqual(events, []);

  // 65th image evicts 0: onChange fires before release, and 1..64 remain cached.
  await cache.add(makeCursorImage(hexId(64)));
  assert.equal(cache.size, 64);
  assert.equal(cache.current(), undefined);
  assert.deepEqual(events, [['change', null], ['release', hexId(0)]]);
  assert.equal(cache.select(true, hexId(1))?.bitmap, bitmaps.get(hexId(1)));
  assert.equal(cache.select(true, hexId(64))?.bitmap, bitmaps.get(hexId(64)));

  // Switching to a new viewer (reconnect / host switch / account switch) clears and releases all 64.
  events.length = 0;
  cache.ready('v-2', true);
  assert.equal(cache.size, 0);
  assert.equal(cache.current(), undefined);
  assert.equal(events[0][0], 'change');
  assert.equal(events[0][1], null);
  const releasedIds = events.slice(1).map(([kind, id]) => {
    assert.equal(kind, 'release');
    return id;
  });
  assert.equal(releasedIds.length, 64);
  assert.equal(releasedIds[0], hexId(1));
  assert.equal(releasedIds[63], hexId(64));
});

test('in-flight decode that finishes after reset, new session, or eviction is released and never leaks across sessions', async () => {
  const released = [];
  let changes = 0;
  const gates = [];
  let seq = 0;

  const cache = new RemoteDesktopCursorCache({
    async decode(image) {
      const gate = Promise.withResolvers();
      const tag = `${image.id}#${++seq}`;
      gates.push({ id: image.id, tag, gate });
      await gate.promise;
      return {
        tag,
        release() { released.push(tag); },
      };
    },
    onChange() { changes++; },
  });

  // 1) Decode in flight while viewing session resets and a new session starts with the same image ID.
  cache.ready('v-1', true);
  const sameId = hexId(42);
  const staleJob = cache.add(makeCursorImage(sameId));
  cache.select(true, sameId);
  cache.ready('v-2', true);
  cache.select(true, sameId);
  const freshJob = cache.add(makeCursorImage(sameId));

  // Stale decode finishes first -> must be released and must NOT populate v-2.
  gates[0].gate.resolve();
  await staleJob;
  assert.deepEqual(released, [`${sameId}#1`]);
  assert.equal(cache.current(), undefined);
  assert.equal(changes, 0);

  // Fresh decode finishes -> shows up in v-2.
  gates[1].gate.resolve();
  await freshJob;
  assert.equal(cache.current()?.bitmap.tag, `${sameId}#2`);
  assert.equal(changes, 1);

  // 2) Decode in flight gets evicted before finishing -> released immediately when done.
  cache.reset();
  assert.deepEqual(released, [`${sameId}#1`, `${sameId}#2`]);
  gates.length = 0;
  released.length = 0;
  changes = 0;

  cache.ready('v-3', true);
  const slowId = hexId(0);
  const slowJob = cache.add(makeCursorImage(slowId));
  cache.select(true, slowId);
  for (let i = 1; i <= 64; i++) {
    const job = cache.add(makeCursorImage(hexId(i)));
    gates.at(-1).gate.resolve();
    await job;
  }
  assert.equal(cache.size, 64);
  gates[0].gate.resolve();
  await slowJob;
  assert.equal(released.length, 1);
  assert.ok(released[0].startsWith(`${slowId}#`));
  assert.equal(cache.current(), undefined);
  assert.equal(changes, 0);
  cache.reset();
});

test('decode failure is cached as failed and does not break fallback or retry endlessly', async () => {
  let attempts = 0;
  const cache = new RemoteDesktopCursorCache({
    async decode() {
      attempts++;
      throw new Error('corrupt decode');
    },
  });
  cache.ready('v-1', true);
  const img = makeCursorImage(hexId(7));
  cache.select(true, img.id);
  await cache.add(img);
  assert.equal(cache.current(), undefined);
  assert.equal(cache.add(img), undefined);
  assert.equal(attempts, 1);
});
