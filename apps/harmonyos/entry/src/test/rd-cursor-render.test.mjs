import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as kit from '@yuyu/kit';
import { all, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as gestures from '../main/ets/state/RemoteDesktopGestures.ts';
import * as pointer from '../main/ets/state/RemoteDesktopPointer.ts';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';
import * as toolbar from '../main/ets/state/RemoteDesktopToolbarInput.ts';
import { DesktopMouseAxis } from '../main/ets/state/DesktopMouseAxis.ts';
import { desktopKeyModifiers } from '../main/ets/state/RemoteDesktopKeyboard.ts';
import { DesktopChoices, DesktopViewState, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';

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

function makeWireCursorImage(id, width, height, hotX, hotY, scale = 1) {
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
  return { type: 'cursor.image', id, width, height, hotX, hotY, png: kit.encodeBase64(png) };
}

class FakeCtx {
  constructor() {
    this.ops = [];
    this.paints = 0;
    this.fillStyle = '';
    this.strokeStyle = '';
    this.lineWidth = 1;
    this.lineJoin = '';
    this.lineCap = '';
    this.tx = 0;
    this.ty = 0;
    this.stack = [];
  }
  clearRect(x, y, w, h) {
    this.paints++;
    this.ops = [{ op: 'clear', x, y, w, h }];
  }
  save() { this.stack.push([this.tx, this.ty]); this.ops.push({ op: 'save' }); }
  restore() {
    const top = this.stack.pop() ?? [0, 0];
    this.tx = top[0];
    this.ty = top[1];
    this.ops.push({ op: 'restore' });
  }
  translate(x, y) { this.tx += x; this.ty += y; this.ops.push({ op: 'translate', x, y }); }
  rotate(a) { this.ops.push({ op: 'rotate', a }); }
  beginPath() { this.ops.push({ op: 'beginPath' }); }
  moveTo(x, y) { this.ops.push({ op: 'moveTo', x, y }); }
  lineTo(x, y) { this.ops.push({ op: 'lineTo', x, y }); }
  quadraticCurveTo(cx, cy, x, y) { this.ops.push({ op: 'quad', cx, cy, x, y }); }
  arc(x, y, r, s, e) { this.ops.push({ op: 'arc', x, y, r, s, e }); }
  closePath() { this.ops.push({ op: 'closePath' }); }
  stroke() { this.ops.push({ op: 'stroke', style: this.strokeStyle, width: this.lineWidth }); }
  fill() { this.ops.push({ op: 'fill', style: this.fillStyle }); }
}

const parts = { ...kit, ...gestures, ...pointer, ...layout, ...toolbar, desktopHaptic() {}, supportsVoiceInput: () => true, $r: s => s };

test('desktopCursorImagePlacement maps 1 pt = 1 vp, clamps > 96 proportionally, and aligns hotspot', () => {
  assert.deepEqual(
    pointer.desktopCursorImagePlacement(200, 150, { width: 32, height: 32, hotX: 16, hotY: 16 }),
    { x: 184, y: 134, width: 32, height: 32 },
  );
  assert.deepEqual(
    pointer.desktopCursorImagePlacement(200, 150, { width: 128, height: 64, hotX: 100, hotY: 16 }),
    { x: 125, y: 138, width: 96, height: 48 },
  );
  assert.deepEqual(
    pointer.desktopCursorImagePlacement(200, 150, { width: 64, height: 128, hotX: 16, hotY: 100 }),
    { x: 188, y: 75, width: 48, height: 96 },
  );
});

test('RemoteDesktopViewer gates cursor images on session.ready capability and resets on close', async t => {
  const ready = { supported: true, installed: true, enabled: true, permissionsReady: true };
  const img = makeWireCursorImage('1234567890abcdef', 16, 16, 4, 8, 2);
  const badImg = { ...img, id: '1234567890abcdeF' };
  const stateMsg = { x: 0.4, y: 0.6, visible: true, shape: 'ibeam', image: img.id };

  for (const capabilities of [['cursor.image'], []]) {
    const events = { ready: [], images: [], cursors: [], resets: 0 };
    let onControl;
    const viewer = new RemoteDesktopViewer({
      writeClipboard: async () => {},
      clipboardNotice() {},
      update() {},
      cursor(...args) { events.cursors.push(args); },
      cursorImage(picture) { events.images.push(picture); },
      cursorImagesReady(id, supported) { events.ready.push([id, supported]); },
      cursorImagesReset() { events.resets++; },
      video() {},
      resetDisplay() {},
      depth: () => 0,
      nowMs: () => 1000,
    }, '1.2.0');
    t.after(() => viewer.close('paused'));
    // Drive control messages directly as binary session does.
    const hostId = 'h-1';
    const pair = await kit.currentCryptoPrimitives().generateX25519KeyPair();
    const id = kit.encodeBase64Url(pair.publicKey);
    const link = {
      hostId, route: 'direct', features: [],
      async request(method) {
        if (method === 'remoteDesktop.status') return ready;
        return { viewerId: 'legacy-1', mode: 'control', activeDisplayIndex: 0, capabilities };
      },
    };
    // Verify legacy RPC never enables cursor images even if capabilities appear.
    const legacyEvents = { ready: [], cursors: [], images: [], resets: 0 };
    const legacyViewer = new RemoteDesktopViewer({
      writeClipboard: async () => {}, clipboardNotice() {}, update() {},
      cursor(...args) { legacyEvents.cursors.push(args); },
      cursorImage(p) { legacyEvents.images.push(p); },
      cursorImagesReady(v, s) { legacyEvents.ready.push([v, s]); },
      cursorImagesReset() { legacyEvents.resets++; },
      video() {}, resetDisplay() {}, depth: () => 0, nowMs: () => 1000,
    }, '1.2.0');
    await legacyViewer.start({ allowed: () => true, dispose() {}, link, options: { host: { id } } }, new DesktopChoices(), false);
    legacyViewer.event({ type: 'remoteDesktop.cursor', viewerId: 'legacy-1', ...stateMsg });
    assert.deepEqual(legacyEvents.ready, [['legacy-1', false]]);
    assert.deepEqual(legacyEvents.cursors, [[0.4, 0.6, true, 'ibeam']]);
    legacyViewer.close('paused');
    assert.equal(legacyEvents.resets, 1);

    // Binary control path via viewer.control():
    viewer.control({ type: 'session.ready', viewerId: 'rd_0123456789abcdef', activeDisplayIndex: 0, mode: 'control', capabilities });
    viewer.control(badImg);
    viewer.control(img);
    viewer.control({ type: 'cursor.state', ...stateMsg });
    viewer.control({ type: 'cursor.state', ...stateMsg, image: 'BAD' });
    const supported = capabilities.includes('cursor.image');
    assert.deepEqual(events.ready, [['rd_0123456789abcdef', supported]]);
    assert.equal(events.images.length, supported ? 1 : 0);
    if (supported) {
      assert.equal(events.images[0].id, img.id);
      assert.deepEqual(events.cursors, [
        [0.4, 0.6, true, 'ibeam', img.id],
        [0.4, 0.6, true, 'ibeam'],
      ]);
    } else {
      assert.deepEqual(events.cursors, [
        [0.4, 0.6, true, 'ibeam'],
        [0.4, 0.6, true, 'ibeam'],
      ]);
    }
    viewer.close('paused');
    assert.equal(events.resets, 1);
  }
});

test('RemoteDesktopCanvas aligns hotspot with presets across zoom/pan/rotate, hides when excluded, preserves drag ring, and moves without rebuilding', () => {
  let ctx;
  class TrackedCtx extends FakeCtx {
    constructor() { super(); ctx = this; }
  }
  const Visibility = { Visible: 'Visible', Hidden: 'Hidden' };
  const { RemoteDesktopCanvas } = load('components/RemoteDesktopCanvas.ets', {
    ...parts,
    DesktopMouseAxis,
    CanvasRenderingContext2D: TrackedCtx,
    Visibility,
    ImageFit: { Fill: 'Fill' },
    ImageInterpolation: { Medium: 'Medium' },
    DesktopMouseCursor: class { update() { return true; } restore() {} },
  });

  let activePicture = undefined;
  const canvas = open(RemoteDesktopCanvas, {
    videoSize: { width: 1600, height: 800 },
    free: { x: 0, y: 0, width: 400, height: 400 },
    trackpad: true,
    canControl: true,
    controlling: true,
    hasPicture: true,
    cursorX: 0.5,
    cursorY: 0.5,
    cursorVisible: true,
    cursorIncluded: false,
    cursorShape: 'ibeam',
    cursorPictureRev: 0,
    cursorPictureOf: () => activePicture,
    getUIContext: () => ({ animateTo: (_, change) => change(), vp2px: x => x }),
  });

  all(canvas, 'Stack')[0].onAreaChange[0]({}, { width: 400, height: 400 });
  all(canvas, 'Canvas')[0].onReady[0]();

  const applyWatch = (prop, value) => {
    canvas[prop] = value;
    for (const [name, method] of RemoteDesktopCanvas.struct.watches) {
      if (name === prop) canvas[method]();
    }
  };

  // Helper to verify hotspot of custom Image matches exact hotspot of preset Canvas.
  const verifyHotspotMatch = (label, expectedW, expectedH, expectedHotX, expectedHotY) => {
    const canvasNode = all(canvas, 'Canvas')[0];
    const imageNodes = all(canvas, 'Image');
    assert.equal(imageNodes.length, 1, label);
    const img = imageNodes[0];
    assert.equal(img.width[0], expectedW, `${label} width`);
    assert.equal(img.height[0], expectedH, `${label} height`);
    assert.equal(img.visibility[0], Visibility.Visible, `${label} visible`);
    assert.equal(img.syncLoad?.[0], true, `${label} syncLoad`);
    assert.equal(img.border, undefined, `${label} no border`);
    assert.equal(img.fillColor, undefined, `${label} no color tint`);
    const presetHotspotX = canvasNode.position[0].x + pointer.DESKTOP_POINTER_HOTSPOT;
    const presetHotspotY = canvasNode.position[0].y + pointer.DESKTOP_POINTER_HOTSPOT;
    const imgHotspotX = img.position[0].x + expectedHotX;
    const imgHotspotY = img.position[0].y + expectedHotY;
    assert.ok(Math.abs(imgHotspotX - presetHotspotX) < 1e-6, `${label} hotspot X (${imgHotspotX} vs ${presetHotspotX})`);
    assert.ok(Math.abs(imgHotspotY - presetHotspotY) < 1e-6, `${label} hotspot Y (${imgHotspotY} vs ${presetHotspotY})`);
  };

  // Initially no custom picture -> Canvas draws preset ibeam, no Image node.
  assert.equal(all(canvas, 'Image').length, 0);
  assert.ok(ctx.ops.some(op => op.op === 'stroke' && op.style === '#FFFFFF'));

  // Install oversized custom picture (128x64, hot 100,16 -> clamped to 96x48, hot 75,12).
  const brushBitmap = { tag: 'brush-pm' };
  activePicture = { id: '0000000000000001', bitmap: brushBitmap, width: 128, height: 64, hotX: 100, hotY: 16 };
  applyWatch('cursorPictureRev', 1);

  // Canvas cleared preset vector; Image drawn at 96x48 with hotspot aligned.
  assert.equal(ctx.ops.some(op => op.op === 'stroke'), false, 'preset vector hidden when custom image active');
  verifyHotspotMatch('normal 1x', 96, 48, 75, 12);

  // Zoom 2.5x + pan: custom cursor stays 96x48 vp (does NOT scale) and hotspot still matches preset!
  canvas.gestures.pinch({ x: 180, y: 210 }, 2.5, 35, -20);
  verifyHotspotMatch('zoomed 2.5x + panned', 96, 48, 75, 12);

  // Rotate to landscape (844x390): hotspot still matches preset and size stays 96x48 vp!
  canvas.free = { x: 0, y: 0, width: 844, height: 390 };
  all(canvas, 'Stack')[0].onAreaChange[0]({}, { width: 844, height: 390 });
  verifyHotspotMatch('rotated landscape', 96, 48, 75, 12);

  // Dragging ring stays at (DESKTOP_POINTER_HOTSPOT, DESKTOP_POINTER_HOTSPOT) without drawing preset vector!
  canvas.dragging = true;
  canvas.paintPointer();
  const arc = ctx.ops.find(op => op.op === 'arc');
  assert.ok(arc, 'drag ring still drawn');
  assert.equal(arc.x, pointer.DESKTOP_POINTER_HOTSPOT);
  assert.equal(arc.y, pointer.DESKTOP_POINTER_HOTSPOT);
  assert.equal(ctx.ops.filter(op => op.op === 'translate').length, 0, 'preset vector still omitted during drag');
  canvas.dragging = false;
  canvas.paintPointer();

  // Moving the pointer 50 times only updates position: never repaints Canvas or changes Image bitmap.
  const paintsBeforeMove = ctx.paints;
  const positions = [];
  for (let i = 1; i <= 50; i++) {
    const x = 0.1 + i * 0.01;
    const y = 0.2 + i * 0.01;
    applyWatch('cursorX', x);
    applyWatch('cursorY', y);
    const img = all(canvas, 'Image')[0];
    assert.equal(canvas.cursorPicture.bitmap, brushBitmap);
    positions.push([img.position[0].x, img.position[0].y]);
  }
  assert.equal(ctx.paints, paintsBeforeMove, 'cursor movement must not repaint Canvas');
  assert.notEqual(positions[0][0], positions[49][0]);

  // View-only mode (controlling=false, trackpad=false): draws custom cursor when visible & !cursorIncluded.
  canvas.controlling = false;
  canvas.trackpad = false;
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Visible);

  // cursorIncluded=true -> hides both Canvas and Image (no duplicate cursor).
  applyWatch('cursorIncluded', true);
  assert.equal(all(canvas, 'Canvas')[0].visibility[0], Visibility.Hidden);
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Hidden);
  applyWatch('cursorIncluded', false);
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Visible);

  // cursorVisible=false -> hides both Canvas and Image.
  applyWatch('cursorVisible', false);
  assert.equal(all(canvas, 'Canvas')[0].visibility[0], Visibility.Hidden);
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Hidden);
  applyWatch('cursorVisible', true);
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Visible);

  // Lock screen / no picture cover (hasPicture=false) -> hides both Canvas and Image.
  canvas.hasPicture = false;
  assert.equal(all(canvas, 'Canvas')[0].visibility[0], Visibility.Hidden);
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Hidden);
  canvas.hasPicture = true;
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Visible);

  // Clearing custom picture falls back cleanly to preset shape.
  activePicture = undefined;
  applyWatch('cursorPictureRev', 2);
  assert.equal(all(canvas, 'Image').length, 0);
  assert.ok(ctx.ops.some(op => op.op === 'stroke' && op.style === '#FFFFFF'));

  canvas.aboutToDisappear();
});

test('DesktopStage swaps in late-arriving cursor images without waiting for movement and releases on reconnect/exit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const decodeGates = new Map();
  const released = [];
  let seq = 0;
  const fakeImage = {
    PixelMapFormat: { RGBA_8888: 3 },
    DecodingDynamicRange: { SDR: 1 },
    createImageSource(buffer) {
      const id = ++seq;
      const view = new DataView(buffer);
      const w = view.getUint32(16);
      const h = view.getUint32(20);
      return {
        async getImageInfo() { return { mimeType: 'image/png', size: { width: w, height: h } }; },
        async createPixelMap() {
          const gate = decodeGates.get(id);
          if (gate) await gate.promise;
          return {
            pmId: id,
            async getImageInfo() { return { size: { width: w, height: h } }; },
            async release() { released.push(id); },
          };
        },
        async release() {},
      };
    },
  };

  let drawnCanvas;
  let output;
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (_k, v) => v, putSync() {}, flush: async () => {},
  }) } });
  prefs.initializeAppearancePrefs({});
  const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
    ...load('state/DesktopCursorPictures.ets', { ...kit, image: fakeImage }),
    ...load('state/DesktopMouseDevices.ets', { canIUse: () => false }),
    emptyRelaySnapshot: () => ({ relayOn: true, rdNodes: [], preference: 'auto' }),
    relayRegions: { async refreshDesktopNodes() {} },
    ...parts, ...prefs, ...load('yuyu/RemoteDesktopStrings.ets'), ...load('theme/SessionStrings.ets'),
    DesktopChoices, DesktopViewState, desktopKeyModifiers,
    emptySecuritySnapshot: () => ({ locked: false }), resolveProtectedPalette: () => ({}),
    TransitionEffect: { translate: () => ({ animation() {} }) },
    RemoteDesktopVideoController: class { close() {} holdPicture() {} resetDisplay() {} },
    RemoteDesktopViewer: class {
      constructor(to) { output = this.output = to; }
      start() {}
      allowsNodes() { return false; }
      voiceActive() {}
      close() { this.output.cursorImagesReset?.(); }
      release() {}
      blurClipboard() {}
    },
    RemoteDesktopCanvas: props => { drawnCanvas = props; },
    RemoteDesktopControls: () => {},
    RemoteDesktopPanel: () => {},
  });

  const store = { hostOnline: () => false, onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }), hostPlugins: () => [], desktopConnection: () => ({
    observe: () => () => {},
  }) };
  const stage = open(DesktopStage, { store, hostId: 'h1', language: 'en', palette: {}, phone: true });
  const see = () => { textOn(stage); return drawnCanvas; };
  output.update({ ...new DesktopViewState(), phase: 'live', control: true, hasPicture: true });
  assert.equal(see().hasPicture, true);

  // Lock screen cover sets canvas.hasPicture=false.
  output.update({ ...new DesktopViewState(), phase: 'live', control: true, hasPicture: false, lockCover: true, screenLocked: true });
  assert.equal(see().hasPicture, false);
  output.update({ ...new DesktopViewState(), phase: 'live', control: true, hasPicture: true });
  assert.equal(see().hasPicture, true);

  const imgA = kit.parseRemoteDesktopCursorImage(makeWireCursorImage('aaaaaaaaaaaaaaaa', 24, 24, 12, 12, 2));
  const imgB = kit.parseRemoteDesktopCursorImage(makeWireCursorImage('bbbbbbbbbbbbbbbb', 32, 32, 0, 0, 1));
  output.cursorImagesReady('rd_1', true);

  // Image A arrives AFTER cursor.state -> initially falls back to preset, then swaps in when decode finishes without moving!
  const gate1 = Promise.withResolvers();
  decodeGates.set(1, gate1);
  output.cursor(0.5, 0.5, true, 'crosshair', imgA.id);
  const revBefore = see().cursorPictureRev;
  assert.equal(see().cursorPictureOf(), undefined);
  assert.equal(see().cursorShape, 'crosshair');

  output.cursorImage(imgA);
  gate1.resolve();
  await setImmediate();
  assert.ok(see().cursorPictureRev > revBefore, 'late image bumps rev without waiting for another mouse move');
  assert.equal(see().cursorPictureOf()?.id, imgA.id);
  assert.equal(see().cursorPictureOf()?.bitmap.pmId, 1);

  // Moving cursor with the same image does NOT bump cursorPictureRev!
  const revAtA = see().cursorPictureRev;
  output.cursor(0.6, 0.7, true, 'crosshair', imgA.id);
  assert.equal(see().cursorPictureRev, revAtA);

  // Image B arrives BEFORE cursor.state -> immediate swap on cursor.state!
  output.cursorImage(imgB);
  await setImmediate();
  output.cursor(0.6, 0.7, true, 'arrow', imgB.id);
  assert.equal(see().cursorPictureOf()?.id, imgB.id);

  // Reconnect (reopen) clears cache and releases both PixelMaps!
  stage.reopen();
  assert.equal(see().cursorPictureOf(), undefined);
  t.mock.timers.tick(200);
  assert.deepEqual(released.sort((a, b) => a - b), [1, 2]);

  stage.aboutToDisappear();
});

test('showsDesktopPointer follows the seven-rule precedence table', () => {
  // [label, [trackpad, control, cursorIncluded, buttons, cursorVisible, hasPicture, inView, mouseOver, hidingCursor], expected]
  const table = [
    // 1. No picture or out of view -> never draw.
    ['1a. no picture suppresses trackpad', [true, true, false, true, true, false, true, false, false], false],
    ['1b. no picture suppresses mouse', [false, true, false, false, true, false, true, true, true], false],
    ['1c. out of view suppresses trackpad', [true, true, false, true, true, true, false, false, false], false],
    ['1d. out of view suppresses view-only', [false, false, false, false, true, true, false, false, false], false],
    // 2. Picture already includes a visible cursor -> never stack a second one.
    ['2a. included + visible suppresses mouse', [false, true, true, false, true, true, true, true, true], false],
    ['2b. included + visible suppresses trackpad', [true, true, true, true, true, true, true, false, false], false],
    ['2c. included + visible suppresses direct touch with buttons', [false, true, true, true, true, true, true, false, false], false],
    ['2d. included + visible suppresses view-only', [false, false, true, false, true, true, true, false, false], false],
    // 3. Control + hardware mouse over picture -> draw only when system cursor is hidden.
    ['3a. mouse over + hidden system cursor draws (visible=true)', [false, true, false, false, true, true, true, true, true], true],
    ['3b. mouse over + hidden system cursor draws (visible=false, included=true)', [false, true, true, false, false, true, true, true, true], true],
    ['3c. mouse over + unhidden system cursor does not draw even in trackpad', [true, true, false, true, true, true, true, true, false], false],
    // 4. Control + trackpad -> draw even when host hides cursor or marks cursorIncluded with visible=false.
    ['4a. control + trackpad draws when visible=true', [true, true, false, false, true, true, true, false, false], true],
    ['4b. control + trackpad draws when visible=false (headless Windows)', [true, true, false, false, false, true, true, false, false], true],
    ['4c. control + trackpad draws when included=true & visible=false', [true, true, true, false, false, true, true, false, false], true],
    // 5. Picture includes cursor (with visible=false, outside mouse/trackpad) -> do not draw.
    ['5a. direct touch with buttons suppressed when cursorIncluded=true', [false, true, true, true, false, true, true, false, false], false],
    ['5b. view-only suppressed when cursorIncluded=true & visible=false', [false, false, true, false, false, true, true, false, false], false],
    // 6. Control + direct touch (not cursorIncluded) -> draw only when on-screen mouse buttons are shown.
    ['6a. direct touch without buttons does not draw (visible=true)', [false, true, false, false, true, true, true, false, false], false],
    ['6b. direct touch without buttons does not draw (visible=false)', [false, true, false, false, false, true, true, false, false], false],
    ['6c. direct touch with buttons draws (visible=true)', [false, true, false, true, true, true, true, false, false], true],
    ['6d. direct touch with buttons draws (visible=false)', [false, true, false, true, false, true, true, false, false], true],
    // 7. View-only (not cursorIncluded) -> draw only when host reports cursor visible.
    ['7a. view-only draws when visible=true (trackpad=false)', [false, false, false, false, true, true, true, false, false], true],
    ['7b. view-only draws when visible=true (trackpad=true)', [true, false, false, true, true, true, true, false, false], true],
    ['7c. view-only hides when visible=false (trackpad=false)', [false, false, false, false, false, true, true, false, false], false],
    ['7d. view-only hides when visible=false (trackpad=true, buttons=true)', [true, false, false, true, false, true, true, true, true], false],
  ];
  for (const [label, args, expected] of table) {
    assert.equal(gestures.showsDesktopPointer(...args), expected, label);
  }
});

test('headless Windows reporting visible=false always shows preset arrow in trackpad mode without custom picture', () => {
  let ctx;
  class TrackedCtx extends FakeCtx {
    constructor() { super(); ctx = this; }
  }
  const Visibility = { Visible: 'Visible', Hidden: 'Hidden' };
  const { RemoteDesktopCanvas } = load('components/RemoteDesktopCanvas.ets', {
    ...parts,
    DesktopMouseAxis,
    CanvasRenderingContext2D: TrackedCtx,
    Visibility,
    ImageFit: { Fill: 'Fill' },
    ImageInterpolation: { Medium: 'Medium' },
    DesktopMouseCursor: class { update() { return true; } restore() {} },
  });

  // Even if a decoded custom picture exists, host visible=false must draw the preset arrow and never the picture.
  const brush = { id: '0000000000000001', bitmap: { tag: 'brush' }, width: 32, height: 32, hotX: 16, hotY: 16 };
  const canvas = open(RemoteDesktopCanvas, {
    videoSize: { width: 1920, height: 1080 },
    free: { x: 0, y: 0, width: 400, height: 400 },
    trackpad: true,
    canControl: true,
    controlling: true,
    hasPicture: true,
    cursorX: 0.5,
    cursorY: 0.5,
    cursorVisible: false,
    cursorIncluded: false,
    cursorShape: 'arrow',
    cursorPictureRev: 1,
    cursorPictureOf: () => brush,
    getUIContext: () => ({ animateTo: (_, change) => change(), vp2px: x => x }),
  });

  all(canvas, 'Stack')[0].onAreaChange[0]({}, { width: 400, height: 400 });
  all(canvas, 'Canvas')[0].onReady[0]();

  const applyWatch = (prop, value) => {
    canvas[prop] = value;
    for (const [name, method] of RemoteDesktopCanvas.struct.watches) {
      if (name === prop) canvas[method]();
    }
  };

  for (const cursorIncluded of [false, true]) {
    applyWatch('cursorIncluded', cursorIncluded);
    // Repeated headless Windows cursor.state updates with visible=false keep the preset arrow visible.
    for (const [x, y] of [[0.2, 0.3], [0.6, 0.4], [0.8, 0.7]]) {
      applyWatch('cursorX', x);
      applyWatch('cursorY', y);
      assert.equal(all(canvas, 'Canvas')[0].visibility[0], Visibility.Visible, 'arrow stays visible (included=' + cursorIncluded + ')');
      assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Hidden, 'custom picture stays hidden when visible=false (included=' + cursorIncluded + ')');
      assert.ok(ctx.ops.some(op => op.op === 'fill' && op.style === '#11151C'), 'preset arrow is painted');
    }
  }

  // Once the host reports visible=true with cursorIncluded=false, the custom picture appears; hiding reverts to preset arrow.
  applyWatch('cursorIncluded', false);
  applyWatch('cursorVisible', true);
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Visible);
  assert.equal(ctx.ops.some(op => op.op === 'fill' && op.style === '#11151C'), false);

  applyWatch('cursorVisible', false);
  assert.equal(all(canvas, 'Canvas')[0].visibility[0], Visibility.Visible);
  assert.equal(all(canvas, 'Image')[0].visibility[0], Visibility.Hidden);
  assert.ok(ctx.ops.some(op => op.op === 'fill' && op.style === '#11151C'));

  canvas.aboutToDisappear();
});
