import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { popLayout } from '../main/ets/theme/PopPlace.ts';
import {
  closedPop, popDuration, popFrame, popGlass, popRow, popRowDelay,
} from '../main/ets/theme/PopMotion.ts';

import { BackSteps } from '../main/ets/state/BackSteps.ts';
import * as motion from '../main/ets/theme/PopMotion.ts';
import * as place from '../main/ets/theme/PopPlace.ts';
import { all, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const button = { x: 19, y: 279, width: 36, height: 36, hostWidth: 390, hostHeight: 390 };
const layout = popLayout(button, 236, 210);

test('an anchored menu fits its host, turns away from an edge and caps its scrolling page', () => {
  const low = { ...button, x: 336, y: 570, hostHeight: 640, end: true, prefer: 'down' };
  const high = { ...low, x: 2, y: 24, end: false, prefer: 'up' };
  assert.deepEqual(popLayout(low, 220, 192).card, { x: 152, y: 372, width: 220, height: 192 });
  assert.deepEqual(popLayout(high, 220, 192).card, { x: 12, y: 66, width: 220, height: 192 });
  assert.deepEqual(popLayout({ ...high, x: 345 }, 220, 900).card, { x: 158, y: 66, width: 220, height: 562 });
  const middle = { ...high, y: 250, hostWidth: 190 };
  assert.deepEqual(popLayout(middle, 320, 150).card, { x: 12, y: 94, width: 166, height: 150 });
  assert.equal(popLayout(middle, 320, 400).up, false);
  assert.equal(popLayout({ ...low, hostHeight: 180, y: 115 }, 220, 400).card.height, 97);
});

test('a wide trigger starts at a 44 vp slice on the aligned side', () => {
  const wide = { ...button, width: 304, height: 52 };
  assert.deepEqual(popLayout(wide, 240, 172).start, { x: 19, y: 279, width: 44, height: 52 });
  assert.deepEqual(popLayout({ ...wide, end: true }, 240, 172).start, { x: 279, y: 279, width: 44, height: 52 });
  assert.equal(popLayout({ ...button, width: 280 }, 240, 172).start.width, 280);
});

const at = (ms) => popFrame(closedPop(), true, ms, false);
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.001, `${a} vs ${b}`);

test('only the glass grows from the button while the content stays anchored to the final card', () => {
  assert.equal(popDuration(true, false), 340);
  assert.equal(popDuration(false, false), 240);
  assert.deepEqual(popGlass(layout, at(0)), { ...layout.start, radius: 18 });
  const card = popGlass(layout, at(80));
  near(card.width, 36 + (236 - 36) * at(80).progress);
  assert.ok(card.y < button.y && card.y > layout.card.y && card.radius > 18 && card.radius < 22);
  assert.equal(at(0).opacity, 0);
  assert.equal(at(70).opacity, 1);
  near(at(130).angle, at(130).progress * 45);
  assert.deepEqual(popGlass(layout, at(340)), { ...layout.card, radius: 22 });
  assert.equal(at(340).angle, 45);
});

test('reveal starts beside the button, includes every row and never waits more than 120 ms', () => {
  assert.deepEqual([0, 1, 5, 6, 90].map(popRowDelay), [30, 46, 110, 120, 120]);
  assert.deepEqual(popRow(at(30), 4, 5, true), { opacity: 0, dy: 8 });
  assert.deepEqual(popRow(at(30), 0, 5, false), { opacity: 0, dy: -8 });
  near(popRow(at(110), 0, 4, false).opacity, 0.75);
  assert.equal(popRow(at(110), 0, 4, false).dy, -2);
  assert.equal(popRow(at(110), 3, 4, true).dy, 2);
  assert.equal(popRow(at(119), 0, 80, true).opacity, 0);
  assert.equal(popRow(at(280), 0, 80, true).opacity, 1);
});

test('reversals start with the current glass, rows and turn, even before the first fade completes', () => {
  for (const ms of [30, 80, 130, 200, 340]) {
    const opening = at(ms);
    assert.deepEqual(popFrame(opening, false, 0, false), opening);
    const closing = popFrame(opening, false, 42, false);
    assert.ok(closing.progress < opening.progress);
    assert.deepEqual(popFrame(closing, true, 0, false), closing);
  }
  const back = ms => popFrame(at(340), false, ms, false);
  assert.equal(popRow(back(80), 0, 5, true).opacity, 0);
  assert.equal(back(130).opacity, 1);
  assert.equal(back(220).opacity, 0);
  assert.equal(back(240).angle, 0);
  assert.deepEqual(popGlass(layout, back(240)), popGlass(layout, closedPop()));
});

test('reduced motion keeps the final geometry and rows still and changes the plus immediately', () => {
  assert.equal(popDuration(true, true), 150);
  assert.equal(popDuration(false, true), 120);
  const first = popFrame(closedPop(), true, 0, true);
  const last = popFrame(first, true, 150, true);
  const closing = popFrame(last, false, 40, true);
  assert.deepEqual(popGlass(layout, first), popGlass(layout, at(340)));
  assert.deepEqual(popGlass(layout, closing), popGlass(layout, first));
  assert.deepEqual(popRow(closing, 1, 10, true), { opacity: 1, dy: 0 });
  assert.deepEqual([first.angle, closing.angle], [45, 0]);
  assert.deepEqual([first.opacity, last.opacity, popFrame(last, false, 120, true).opacity], [0, 1, 0]);
  assert.ok(closing.opacity > 0 && closing.opacity < 1);
});

test('a mounted menu follows appearance changes and remeasures the current submenu', () => {
  const metrics = load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } });
  const { scaledFont } = load('theme/Typography.ets');
  const { PopMenu, PopEntry } = load('components/PopMenu.ets', {
    ...metrics, ...motion, ...place, backSteps: new BackSteps(), scaledFont,
    glassOptions: (_, dark) => ({ dark }), withAlpha: color => color,
  });
  const ui = {
    getFocusController: () => ({ requestFocus() {} }),
    getMeasureUtils: () => ({ measureTextSize: ({ fontSize }) => ({ width: parseFloat(fontSize) * 11 }) }),
    px2vp: n => n, createAnimator: () => ({ cancel() {}, play() { this.onFinish(); } }),
  };
  const further = PopEntry.further('Options', '', '', [PopEntry.row('Choose a computer', '', () => {})]);
  const light = { palette: { raised: 'white', ink: 'black' }, isDark: false, textSizeIndex: 2 };
  const dark = { palette: { raised: 'black', ink: 'white' }, isDark: true, textSizeIndex: 6 };
  const menu = open(PopMenu, { ...light, anchor: button, open: true, getUIContext: () => ui, entries: () => [further] });
  // Only @Prop fields are refreshed by the parent after the first render.
  const source = readFileSync(new URL('../main/ets/components/PopMenu.ets', import.meta.url), 'utf8');
  const props = new Set([...source.matchAll(/@Prop\s+(?:@Watch\('[^']+'\)\s+)?(\w+)/g)].map(match => match[1]));
  const update = values => {
    for (const [key, value] of Object.entries(values)) if (props.has(key)) menu[key] = value;
  };
  menu.pick(further, 0);
  const check = ({ palette, isDark, textSizeIndex }) => {
    const glass = all(menu, 'Stack').find(stack => stack.backgroundBlurStyle);
    assert.equal(glass.backgroundColor[0], palette.raised);
    assert.equal(glass.backgroundBlurStyle[1].dark, isDark);
    const item = all(menu, 'Text').at(-1);
    assert.equal(item.fontColor[0], palette.ink);
    assert.equal(item.fontSize[0], scaledFont(metrics.TypeSize.row, textSizeIndex));
    assert.equal(menu.title, 'Options');
  };
  assert.equal(menu.activeMenuStep, menu.step);
  check(light);
  const width = menu.layout.card.width;
  update(dark);
  check(dark);
  assert.ok(menu.layout.card.width > width);
  update(light);
  check(light);
  assert.equal(menu.layout.card.width, width);
  update({ bottomInset: 180 });
  menu.fitContent(700);
  assert.ok(menu.layout.card.y + menu.tall() <= button.hostHeight - 180);
  menu.open = false;
  menu.onWanted();
  assert.equal(menu.activeMenuStep, 0);
  menu.open = true;
  menu.onWanted();
  assert.ok(menu.activeMenuStep > 0);
  menu.aboutToDisappear();
  assert.equal(menu.activeMenuStep, 0);
});

test('an interrupted exit leaves the new menu up and only live rows take taps', () => {
  const backSteps = new BackSteps();
  const metrics = load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } });
  const { PopMenu, PopEntry } = load('components/PopMenu.ets', {
    ...metrics, ...motion, ...place, backSteps, scaledFont: n => n,
    display: { getDefaultDisplaySync: () => ({ width: button.hostWidth }) },
    glassOptions: () => ({}), withAlpha: color => color,
    KeyCode: { KEYCODE_ESCAPE: 99 }, KeyType: { Down: 1 },
  });
  const animations = [];
  let focused = '';
  const ui = {
    getFocusController: () => ({ requestFocus(id) { focused = id; } }),
    getMeasureUtils: () => ({ measureTextSize: () => ({ width: 84 }) }), px2vp: n => n,
    createAnimator: () => {
      const animator = { cancel() {}, play() {} };
      animations.push(animator);
      return animator;
    },
  };
  let hits = 0;
  let extra = false;
  const choose = PopEntry.row('Use', 'check', () => { hits++; });
  const toggle = PopEntry.row('Extra', '', () => { extra = !extra; }).staying();
  const further = PopEntry.further('Options', '', '', [choose]);
  const menu = open(PopMenu, {
    anchor: { ...button, plus: true }, open: true, getUIContext: () => ui, palette: {},
    entries: () => extra ? [toggle, further, choose] : [toggle, further],
    onClose: () => { menu.open = false; menu.onWanted(); },
  });
  assert.equal(backSteps.covered, true);
  assert.equal(animations.length, 1);
  animations[0].onFrame(0.4);
  assert.match(textOn(menu), /Extra.*Options/);
  assert.equal(focused, 'pop-menu-' + menu.step);
  const midway = menu.frame;
  const before = menu.tall();
  menu.pick(toggle, 0);
  assert.ok(extra && menu.tall() > before);
  assert.match(textOn(menu), /Use/);
  menu.pick(further, 1);
  assert.equal(menu.title, 'Options');
  assert.doesNotMatch(textOn(menu), /Extra/);
  assert.equal(animations.length, 1);
  menu.pick(choose, 0);
  assert.equal(hits, 1);
  assert.equal(menu.mounted, true);
  assert.equal(backSteps.covered, false);
  assert.deepEqual(menu.frame, midway);
  menu.pick(choose, 0);
  assert.equal(hits, 1);
  animations[1].onFrame(0.3);
  const closing = menu.frame;
  const closingGlass = menu.glass();
  menu.open = true;
  menu.onWanted();
  assert.deepEqual(menu.frame, closing);
  assert.deepEqual(menu.glass(), closingGlass);
  assert.equal(menu.title, 'Options');
  animations[1].onFinish();
  assert.equal(menu.mounted, true);
  assert.equal(backSteps.back(), true);
  menu.anchor = { ...button, id: 'another' };
  menu.open = true;
  menu.onWanted();
  assert.equal(menu.frame.progress, 0);
  assert.equal(menu.title, '');
  assert.equal(backSteps.back(), true);
  animations.at(-1).onFinish();
  assert.equal(menu.mounted, false);
  assert.equal(textOn(menu), '');
  assert.equal(backSteps.back(), false);
  menu.open = true;
  menu.onWanted();
  const handler = all(menu, 'Stack').find(stack => stack.onKeyEvent)?.onKeyEvent[0];
  assert.equal(handler({ type: 1, keyCode: 42 }), false);
  assert.equal(handler({ type: 1, keyCode: 99 }), true);
  assert.equal(menu.open, false);
  assert.equal(backSteps.back(), false);
  animations.at(-1).onFinish();
  menu.systemReduceMotion = true;
  menu.open = true;
  menu.onWanted();
  animations.at(-1).onFrame(0.4);
  assert.equal(menu.frame.progress, 1);
  assert.equal(menu.frame.angle, 45);
  assert.ok(menu.frame.opacity > 0 && menu.frame.opacity < 1);
  menu.aboutToDisappear();
  assert.equal(backSteps.covered, false);
});

test('tab menus scroll above the dock and request bar even in landscape or with wrapped text', () => {
  const trigger = { ...button, y: 380, hostHeight: 800, prefer: 'down' };
  assert.equal(popLayout(trigger, 260, 260, 90).up, false);
  assert.equal(popLayout(trigger, 260, 260, 160).up, true);
  for (const [hostHeight, y, inset, textHeight] of [[390, 238, 166, 560], [800, 230, 202, 940]]) {
    const { card } = popLayout({ ...trigger, hostHeight, y }, 260, textHeight, inset);
    assert.ok(card.y >= 12 && card.height > 0 && card.height < textHeight);
    assert.ok(card.y + card.height <= hostHeight - inset);
  }
  const inbox = readFileSync(new URL('../main/ets/yuyu/parity/YuyuNeedPage.ets', import.meta.url), 'utf8');
  assert.match(inbox, /Scroll\(\)[\s\S]*bottom: this.bottomInset \+ 40/);
  const overview = readFileSync(new URL('../main/ets/yuyu/parity/YuyuOverviewView.ets', import.meta.url), 'utf8');
  // During selection the batch bar itself reserves the dock space below the list.
  assert.match(overview, /contentEndOffset\(this.editing \? 14 : this.bottomInset \+ 14\);\s*if \(this.editing\) \{\s*this.BatchBar\(\)/);
  assert.match(overview, /private BatchBar\(\) \{[\s\S]*?\.margin\(\{ bottom: this.bottomInset \}\)/);
  for (const name of ['Home', 'Computers', 'Project', 'BotChats', 'Library', 'Routines']) {
    const page = readFileSync(new URL('../main/ets/yuyu/parity/Yuyu' + name + 'Page.ets', import.meta.url), 'utf8');
    assert.match(page, /PopMenu\(\{\s*bottomInset: this.bottomInset,/, name);
  }
});
