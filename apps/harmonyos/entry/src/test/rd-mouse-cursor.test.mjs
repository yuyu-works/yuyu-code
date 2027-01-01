import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const DEFAULT = 0;
const HAND = 19;
const TEXT = 26;
const CUSTOM = -100;

function fixture() {
  const calls = [];
  const styles = new Map([[1, HAND], [2, TEXT]]);
  const pixels = [];
  const pointer = {
    PointerStyle: { DEFAULT, DEVELOPER_DEFINED_ICON: CUSTOM, LASER_CURSOR: 49, LASER_CURSOR_DOT: 50, LASER_CURSOR_DOT_RED: 51 },
    getPointerStyleSync(id) {
      calls.push(['read', id]);
      return styles.get(id);
    },
    setCustomCursorSync(id, map, x, y) {
      assert.equal(map, pixels[0]);
      calls.push(['hide', id, x, y]);
      styles.set(id, CUSTOM);
    },
    setPointerStyleSync(id, style) {
      calls.push(['restore', id, style]);
      styles.set(id, style);
    },
    setPointerVisibleSync() { calls.push(['process']); },
  };
  const image = {
    AlphaType: { PREMUL: 2 }, PixelMapFormat: { RGBA_8888: 3 },
    createPixelMapSync(buffer, options) {
      const map = { buffer, options };
      pixels.push(map);
      return map;
    },
  };
  const { DesktopMouseCursor } = load('state/DesktopMouseCursor.ets', { image, pointer });
  const ui = { id: 1, getWindowId() { return this.id; } };
  const create = () => new DesktopMouseCursor();
  return { ui, cursor: create(), create, styles, calls, pixels, pointer, image };
}

test('only the desktop window gets a transparent pointer, once per entry, and gets its original style back', () => {
  const { ui, cursor, styles, calls, pixels } = fixture();
  cursor.restore();
  assert.equal(cursor.update(ui, false), false);
  assert.deepEqual([calls, pixels], [[], []]);
  assert.equal(cursor.update(ui, true), true);
  assert.deepEqual([...styles.values()], [CUSTOM, TEXT]);
  assert.equal(pixels.length, 1);
  assert.deepEqual([...new Uint8Array(pixels[0].buffer)], [0, 0, 0, 0]);
  assert.deepEqual(pixels[0].options, { size: { width: 1, height: 1 }, pixelFormat: 3, alphaType: 2 });
  const before = calls.length;
  for (let i = 0; i < 100; i++) assert.equal(cursor.update(ui, true), true);
  assert.equal(calls.length, before);
  assert.equal(cursor.update(ui, false), false);
  cursor.restore();
  assert.deepEqual([...styles.values()], [HAND, TEXT]);
  assert.deepEqual(calls.filter(([action]) => action !== 'read'), [['hide', 1, 0, 0], ['restore', 1, HAND]]);
});

test('pointer state survives layout resets and follows the actual window without clobbering another hover target', () => {
  const { ui, cursor, styles, calls, pixels } = fixture();
  cursor.update(ui, true);
  styles.set(1, DEFAULT);
  assert.equal(cursor.update(ui, true, true), true);
  assert.equal(styles.get(1), CUSTOM);
  ui.id = 2;
  assert.equal(cursor.update(ui, true), true);
  assert.deepEqual([...styles.values()], [DEFAULT, CUSTOM]);
  assert.equal(pixels.length, 1);
  styles.set(2, HAND);
  cursor.restore();
  assert.equal(styles.get(2), HAND);
  assert.equal(calls.some(([action]) => action === 'process'), false);
});

test('a departing canvas cannot unhide its replacement and a pre-existing custom icon is left alone', () => {
  const { ui, cursor, create, styles, calls } = fixture();
  const next = create();
  cursor.update(ui, true);
  assert.equal(next.update(ui, true), true);
  cursor.restore();
  assert.equal(styles.get(1), CUSTOM);
  next.restore();
  assert.equal(styles.get(1), HAND);
  styles.set(1, CUSTOM);
  assert.equal(cursor.update(ui, true), false);
  cursor.restore();
  assert.equal(styles.get(1), CUSTOM);
  assert.deepEqual(calls.filter(([action]) => action === 'restore'), [['restore', 1, HAND]]);
});

test('a missing window, unsupported API or failed image creation never disables the system pointer', () => {
  const { ui, cursor, calls, styles, pointer, image } = fixture();
  for (const id of [undefined, -1, 0, NaN]) {
    ui.id = id;
    assert.equal(cursor.update(ui, true), false);
  }
  assert.deepEqual(calls, []);
  ui.id = 1;
  const create = image.createPixelMapSync;
  image.createPixelMapSync = () => undefined;
  assert.equal(cursor.update(ui, true), false);
  image.createPixelMapSync = create;
  const hide = pointer.setCustomCursorSync;
  pointer.setCustomCursorSync = () => { throw new Error('Unsupported'); };
  assert.equal(cursor.update(ui, true), false);
  assert.equal(styles.get(1), HAND);
  pointer.setCustomCursorSync = hide;
  assert.equal(cursor.update(ui, true), true);
  ui.getWindowId = () => { throw new Error('Detached'); };
  assert.equal(cursor.update(ui, true), false);
  assert.equal(styles.get(1), HAND);
  assert.equal(calls.some(([action]) => action === 'process'), false);
});

test('if a previous style cannot be restored the default is applied to that window only', () => {
  const { ui, cursor, styles, pointer } = fixture();
  cursor.update(ui, true);
  const restore = pointer.setPointerStyleSync;
  pointer.setPointerStyleSync = (id, style) => {
    if (style !== DEFAULT) throw new Error('Unavailable');
    restore(id, style);
  };
  cursor.restore();
  assert.deepEqual([...styles.values()], [DEFAULT, TEXT]);
});
