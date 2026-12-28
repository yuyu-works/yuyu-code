import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import * as motion from '../main/ets/theme/PopMotion.ts';
import * as place from '../main/ets/theme/PopPlace.ts';

function home(enabled, backSteps = new BackSteps()) {
  const { Index } = load('pages/Index.ets', {
    ...kit, IOS_PARITY_UI: enabled, backSteps,
    emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: false }),
    securityLock: { cancelAuthentication() {} },
  });
  return Object.assign(new Index.struct(), { clearRoutes() {} });
}

test('only an enabled build has a demo route for the parts gallery', () => {
  const normal = home(kit.IOS_PARITY_UI);
  normal.navigateToDemoRoute('parity-parts');
  assert.ok(!normal.demoParts);
  const preview = home(true);
  preview.navigateToDemoRoute('parity-parts');
  assert.equal(preview.demoParts, true);
  preview.navigateToDemoRoute('unrelated');
  assert.equal(preview.demoParts, false);
});

function fixtures() {
  const backSteps = new BackSteps();
  const metrics = load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } });
  const scope = {
    ...metrics, ...motion, ...place, backSteps, scaledFont: n => n,
    withAlpha: color => color, glassOptions: () => ({}),
    curves: { springMotion() {} }, setTimeout: callback => callback(),
  };
  const { Drawer } = load('components/Drawer.ets', scope);
  const { PopMenu, PopEntry } = load('components/PopMenu.ets', scope);
  const ui = {
    getFocusController: () => ({ requestFocus() {} }),
    animateTo(options, fn) { fn(); options.onFinish?.(); },
    getMeasureUtils: () => ({ measureTextSize: () => ({ width: 64 }) }), px2vp: n => n,
    createAnimator: () => ({ cancel() {}, play() { this.onFinish(); } }),
  };
  return { backSteps, scope, Drawer, PopMenu, PopEntry, getUIContext: () => ui };
}

test('both side drawers bounce back through halfway and close beyond it, independent of speed', () => {
  for (const side of ['left', 'right']) {
    const { Drawer, getUIContext } = fixtures();
    let closes = 0;
    const drawer = open(Drawer, { side, open: true, getUIContext, onPutAway: () => closes++ });
    drawer.stage = { width: 390, height: 760 };
    const width = drawer.sideWidth();
    assert.ok(width > 0 && width < 390);
    const sign = side === 'left' ? -1 : 1;
    drawer.pull = sign * width / 3;
    assert.equal(drawer.offsetX(), drawer.pull);
    drawer.settle(drawer.pull, 4000 * sign);
    assert.equal(drawer.offsetX(), 0);
    drawer.settle(-sign * width, 0);
    drawer.settle(sign * width / 2, 0);
    assert.equal(closes, 0);
    drawer.settle(sign * (width / 2 + 1), -4000 * sign);
    assert.equal(closes, 1);
    drawer.aboutToDisappear();
  }
});

test('wrapped menu labels grow their viewport within the available space and shrink again', () => {
  const { PopMenu, PopEntry, getUIContext } = fixtures();
  const anchor = { x: 20, y: 24, width: 44, height: 44, hostWidth: 320, hostHeight: 360 };
  const menu = open(PopMenu, {
    open: true, anchor, getUIContext, textSizeIndex: 6, palette: { ink: '#111111' },
    entries: () => [PopEntry.row('Computer with a very long English name', '', () => {})],
  });
  menu.onWanted();
  const height = () => all(menu, 'Scroll')[0].height[0];
  const resize = height => all(menu, 'Column').find(node => node.onSizeChange)?.onSizeChange[0]({}, { height });
  const initial = height();
  resize(initial + 52);
  assert.equal(height(), initial + 52);
  resize(840);
  assert.deepEqual(menu.layout, place.popLayout(anchor, menu.pageWidth, 840));
  resize(initial);
  assert.equal(height(), initial);
  menu.aboutToDisappear();
});

test('app and system reduced motion skip drawer movement and fade menus in place across reversals', () => {
  for (const setting of ['reduceMotion', 'systemReduceMotion']) {
    const { Drawer, PopMenu, PopEntry, getUIContext, backSteps } = fixtures();
    const ui = getUIContext();
    let animated = 0;
    ui.animateTo = () => { animated++; };
    const props = { open: true, getUIContext, [setting]: true };
    const drawer = open(Drawer, { ...props, side: 'right' });
    assert.equal(drawer.mounted, true);
    drawer.open = false;
    drawer.onWanted();
    assert.equal(drawer.mounted, false);
    drawer.aboutToDisappear();
    assert.equal(animated, 0);

    const fades = [];
    ui.createAnimator = () => {
      const fade = { cancel() {}, play() {} };
      fades.push(fade);
      return fade;
    };
    const menu = open(PopMenu, {
      ...props, anchor: { x: 24, y: 30, width: 44, height: 44, hostWidth: 390, hostHeight: 600 },
      entries: () => [PopEntry.row('Open', '', () => {})],
    });
    const card = menu.glass();
    assert.equal(menu.frame.opacity, 0);
    fades[0].onFinish();
    assert.equal(menu.frame.opacity, 1);
    menu.open = false;
    menu.onWanted();
    fades[1].onFrame(0.5);
    const opacity = menu.frame.opacity;
    assert.ok(opacity > 0 && opacity < 1);
    assert.deepEqual(menu.glass(), card);
    assert.equal(menu.row(0).opacity, 1);
    assert.equal(Math.abs(menu.row(0).dy), 0);
    menu.open = true;
    menu.onWanted();
    fades[1].onFinish();
    assert.equal(menu.mounted, true);
    assert.equal(menu.frame.opacity, opacity);
    fades[2].onFrame(0.5);
    assert.ok(menu.frame.opacity > opacity && menu.frame.opacity < 1);
    assert.deepEqual(menu.glass(), card);
    menu.open = false;
    menu.onWanted();
    fades[3].onFinish();
    assert.equal(menu.mounted, false);
    assert.equal(backSteps.steps.length, 0);
    menu.aboutToDisappear();
  }
});

test('a locked preview blocks back, then one press dismisses each of menu, drawer and gallery', () => {
  const { Drawer, PopMenu, PopEntry, scope, backSteps, getUIContext } = fixtures();
  const index = home(true, backSteps);
  index.navigateToDemoRoute('parity-parts');
  const log = [];
  const { YuyuPartsGallery } = load('yuyu/parity/YuyuPartsGallery.ets', { ...scope, IOS_PARITY_UI: true });
  const gallery = open(YuyuPartsGallery, { onLeave: () => {
    log.push('page');
    index.demoParts = false;
    gallery.aboutToDisappear();
  } });
  const drawer = open(Drawer, { open: true, side: 'right', getUIContext, onPutAway: () => {
    log.push('drawer');
    drawer.open = false;
    drawer.onWanted();
  } });
  drawer.onWanted();
  const menu = open(PopMenu, {
    open: true, anchor: { x: 10, y: 10, width: 40, height: 40, hostWidth: 390, hostHeight: 600 },
    getUIContext, entries: () => [PopEntry.row('Open', '', () => {})],
    onClose: () => { log.push('menu'); menu.open = false; menu.onWanted(); },
  });
  menu.onWanted();
  assert.equal(backSteps.steps.length, 3);
  index.security.locked = true;
  assert.equal(index.onBackPress(), true);
  assert.deepEqual(log, []);
  index.security.locked = false;
  for (const expected of [['menu'], ['menu', 'drawer'], ['menu', 'drawer', 'page']]) {
    assert.equal(index.onBackPress(), true);
    assert.deepEqual(log, expected);
  }
  assert.equal(backSteps.back(), false);
  assert.equal(backSteps.covered, false);
});

test('the preview shows both palettes, switches, menu variants and only local choices', () => {
  const { scope, backSteps, PopEntry } = fixtures();
  const parts = {
    ...scope, ...load('theme/AnswerColors.ets'), ...load('components/GlassParts.ets', scope),
    ...load('components/SoftSwitch.ets'), PopEntry, partsWords, $pulledUp: false,
  };
  const preview = enabled => load('yuyu/parity/YuyuPartsGallery.ets', { ...parts, IOS_PARITY_UI: enabled });
  const off = open(preview(false).YuyuPartsGallery, {});
  assert.equal(textOn(off), '');
  assert.equal(backSteps.covered, false);

  for (const language of ['zh-CN', 'en']) {
    const ui = {
      px2vp: n => n / 2,
      getComponentUtils: () => ({
        getRectangleById: id => id === 'parts-stage'
          ? { windowOffset: { x: 200, y: 100 }, size: { width: 720, height: 1200 } }
          : { windowOffset: { x: 244, y: id === 'parts-up' ? 1150 : 180 }, size: { width: 84, height: 84 } },
      }),
    };
    const page = open(preview(true).YuyuPartsGallery, { language, palette: { ink: '#141414' }, getUIContext: () => ui });
    const w = partsWords(language);
    const content = textOn(page);
    for (const label of [w.light, w.dark, w.up, w.down, w.long, w.nested, w.allow, w.deny]) {
      assert.ok(content.includes(label), label);
    }
    const switches = all(page, 'Toggle');
    assert.equal(switches.length, 2);
    switches[0].onChange[0](false);
    switches[1].onChange[0](true);
    assert.deepEqual([page.normalOn, page.smallOn], [false, true]);
    for (const sample of ['down', 'up', 'end', 'long', 'nested', 'drawer']) {
      page.showMenu(sample);
      assert.equal(page.anchor.plus, sample === 'up');
      assert.equal(page.anchor.end, sample === 'end');
      assert.equal(page.anchor.x, 22);
      assert.equal(page.anchor.hostHeight, 600);
      const entries = page.items();
      const height = place.popHeight(entries.map(entry => entry.kind), false, 44, 6, 0);
      const bounds = place.popLayout(page.anchor, 224, height);
      assert.equal(bounds.up, sample === 'up');
      if (sample === 'long') assert.ok(bounds.card.height < height);
      if (sample === 'nested' || sample === 'drawer') assert.ok(entries[0].more.length > 0);
    }
    page.items()[0].more[0].action();
    assert.equal(page.selected, w.recent);
    page.aboutToDisappear();
    assert.equal(backSteps.back(), false);
  }
});
