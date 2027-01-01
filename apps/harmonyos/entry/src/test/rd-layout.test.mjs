import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_KEY_ROW, desktopHeight, desktopKeyStep, desktopLayout, desktopLift, desktopPicture, desktopTextScale,
  desktopNoticeBounds, desktopTileWidth, fitCompactMacFace, fitShortcutWidths, fitWindowsShortcutFace, overlaps, shortcutCapWidth, splitWindowsShortcutTokens, verticalShortcutCaption, within,
} from '../main/ets/state/RemoteDesktopLayout.ts';

const PHONES = [[320, 640], [360, 640], [360, 780], [390, 844], [430, 932]];
// The first two are phones that fold open.
const TABLETS = [[683, 744], [741, 832], [744, 820], [800, 1280], [1024, 1366]];
// 16:9, a MacBook, 4:3, ultrawide, a display on its side, and before the first picture.
const ASPECTS = [16 / 9, 1.547, 4 / 3, 21 / 9, 9 / 16, 0];

function spaces(sizes) {
  const list = [];
  for (const [w, h] of sizes) {
    for (const [width, height, side] of [[w, h, 0], [h, w, 0], [h, w, 38]]) {
      for (const aspect of ASPECTS) {
        for (const bottom of [0, 28]) list.push({ width, height, top: 38, bottom, side, aspect });
      }
    }
  }
  return list;
}

const targets = l => [['windows', l.cells[0]], ['desktop', l.cells[1]], ['keyboard', l.cells[2]],
  ['controls', l.cells[3]], ['left', l.left], ['right', l.right], ['middle', l.middle], ['wheel', l.wheel]];

test('empty hand strip produces the exact same layout as trunk across phones, SE, folds and tablets', () => {
  const sizes = [[320, 568], [402, 874], ...PHONES, ...TABLETS, [640, 700], [1280, 800]];
  for (const space of spaces(sizes)) {
    for (const showsLatency of [false, true]) {
      for (const buttons of [false, true]) {
        const plain = desktopLayout({ ...space, showsLatency, buttons });
        const empty = desktopLayout({ ...space, showsLatency, buttons, shortcuts: false });
        assert.deepEqual(empty, plain, JSON.stringify({ space, showsLatency, buttons }));
        assert.equal(empty.shortcuts, undefined);
      }
    }
  }
});

test('hand strip never moves the four toolbar buttons and follows spec geometry on phones, folds and tablets', () => {
  const sizes = [[320, 568], [402, 874], ...PHONES, ...TABLETS, [640, 700], [1280, 800]];
  for (const space of spaces(sizes)) {
    const base = desktopLayout({ ...space, showsLatency: true });
    const plan = desktopLayout({ ...space, shortcuts: true, showsLatency: true });
    const strip = plan.shortcuts;
    const where = JSON.stringify(space);
    assert.ok(strip, where);
    // The four toolbar buttons and latency slot NEVER move.
    assert.deepEqual(plan.bar, base.bar, where);
    assert.deepEqual(plan.cells, base.cells, where);
    assert.deepEqual(plan.latency, base.latency, where);
    assert.ok(within(strip, { ...space, x: 0, y: 0 }), where);
    assert.ok(strip.width >= 44 && strip.height >= 44, where);
    if (plan.sideways) {
      assert.equal(strip.width, 64, where);
      assert.ok(strip.x >= space.side, where);
      if (base.picture.x - space.side >= 69) {
        // Fits in the left gutter: 5 vp left of picture, no overlap.
        assert.equal(strip.x, Math.max(space.side, base.picture.x - 64 - 5), where);
        assert.deepEqual(plan.picture, base.picture, where);
        assert.ok(!overlaps(strip, plan.picture), where);
      } else {
        // Tight gutter mirrors right toolbar: sits at left safe inset; picture shifts or runs under it.
        assert.equal(strip.x, space.side, where);
      }
    } else {
      // Portrait phone, unfolded foldable, and tablet: 44 high, 8 vp above bottom bar.
      assert.equal(strip.y, plan.bar.y - 52, where);
      assert.equal(strip.height, 44, where);
      assert.equal(strip.x, space.side, where);
      assert.ok(!overlaps(strip, plan.bar), where);
      if (base.left.y < base.bar.y) {
        // Mouse buttons lifted by 52 vp to clear the hand strip.
        assert.equal(plan.left.y, base.left.y - 52, where);
        assert.equal(plan.right.y, base.right.y - 52, where);
        assert.ok(!overlaps(strip, plan.left), where);
        assert.ok(!overlaps(strip, plan.right), where);
        assert.ok(!overlaps(strip, plan.middle), where);
        assert.ok(!overlaps(strip, plan.wheel), where);
      } else {
        // Wide tablet: mouse buttons sit beside bar; strip clears tall wheel.
        assert.equal(plan.left.y, base.left.y, where);
        assert.ok(!overlaps(strip, plan.wheel), where);
      }
    }
  }
});

test('portrait and landscape mock references match ph-strip and ph-side dimensions', () => {
  // Portrait reference (ph-strip: 402x874, pic 402x261, bar at 776, strip at 724)
  const portrait = desktopLayout({ width: 402, height: 874, top: 59, bottom: 34, side: 0, aspect: 1512 / 982, shortcuts: true });
  assert.deepEqual(portrait.bar, { x: 0, y: 776, width: 402, height: 64 });
  assert.deepEqual(portrait.shortcuts, { x: 0, y: 724, width: 402, height: 44 });
  assert.ok(Math.abs(portrait.picture.y - 306.5) < 1);
  assert.equal(portrait.left.y, desktopLayout({ width: 402, height: 874, top: 59, bottom: 34, side: 0, aspect: 1512 / 982 }).left.y - 52);

  // Landscape reference (ph-side: 874x402, pic 619x402 at x=127.5, left strip width=64 at x=58.5)
  const side = desktopLayout({ width: 874, height: 402, top: 0, bottom: 0, side: 40, aspect: 1512 / 982, shortcuts: true });
  assert.equal(side.sideways, true);
  assert.equal(side.shortcuts.width, 64);
  assert.ok(Math.abs(side.shortcuts.x - (side.picture.x - 69)) < 0.01);
  assert.ok(!overlaps(side.shortcuts, side.picture));

  // Landscape tight gutter (21:9 ultrawide): picture goes under left strip, mirroring right toolbar
  const ultra = desktopLayout({ width: 874, height: 402, top: 0, bottom: 0, side: 40, aspect: 21 / 9, shortcuts: true });
  assert.equal(ultra.shortcuts.x, 40);
  assert.equal(ultra.shortcuts.width, 64);
  assert.equal(overlaps(ultra.picture, ultra.shortcuts), true);
});

test('shortcutCapWidth and fitShortcutWidths keep natural widths when fitting, peek 30%-70% via 0..32 extra when overflowing, and never clip measured text', () => {
  assert.deepEqual(fitShortcutWidths([], 390), []);
  const zh12 = ['切换应用', '截取选定区域', '⇧⌘T', '锁定屏幕', '聚焦搜索', '全选', '保存', '复制', '粘贴', '撤销', '展开所有窗口', '显示桌面'];
  const en12 = ['Switch app', 'Capture a selection', '⇧⌘T', 'Lock screen', 'Spotlight', 'Select all', 'Save', 'Copy', 'Paste', 'Undo', 'Mission Control', 'Show desktop'];
  // Measured width deliberately larger than the old estimate by +2 vp must still fit inside inner box (width - 26 - 1.5).
  const widerMeasure = (label, scale) => {
    let ems = 0;
    for (const ch of label) ems += /[a-z0-9 ]/.test(ch) ? 0.66 : 1;
    return Math.ceil(ems * 14 * scale) + 2;
  };
  for (const labels of [zh12, en12]) {
    for (const count of [1, 3, 12]) {
      const slice = labels.slice(0, count);
      for (const scale of [1, 1.3, 1.5]) {
        const room = 390;
        const natural = slice.map(label => shortcutCapWidth(widerMeasure(label, scale), room));
        const widths = fitShortcutWidths(natural, room);
        assert.equal(widths.length, count);
        const maxCap = room - 60;
        for (let i = 0; i < count; i++) {
          assert.ok(widths[i] >= 60 && widths[i] <= maxCap);
          assert.ok(widths[i] >= natural[i], 'overflow expansion never shrinks below natural width');
          const measured = widerMeasure(slice[i], scale);
          if (measured + 28.5 <= maxCap) {
            assert.ok(widths[i] - 26 - 1.5 >= measured, `clipped ${slice[i]} at scale ${scale}`);
          }
        }
        const total = natural.reduce((s, w) => s + w, 0) + 6 * (count - 1) + 16;
        if (total <= room) {
          assert.deepEqual(widths, natural, 'fitting rows must stay at natural width without stretching');
        } else {
          // Verify either a 0..32 extra peeks 30%..70% of the rightmost visible key, or natural fallback is used.
          const extra = widths[0] - natural[0];
          assert.ok(extra >= 0 && extra <= 32);
          if (extra > 0) {
            let x = 8;
            let peeked = false;
            for (const w of widths) {
              const ratio = (room - x) / w;
              if (ratio >= 0.3 && ratio <= 0.7) { peeked = true; break; }
              x += w + 6;
              if (x >= room) break;
            }
            assert.equal(peeked, true);
          }
        }
      }
    }
  }
  // Very long labels cap at room - 60 so they ellipsize cleanly instead of scrolling.
  const longNatural = ['长'.repeat(24), '保存'].map(label => shortcutCapWidth(widerMeasure(label, 1.5), 390));
  const longWidths = fitShortcutWidths(longNatural, 390);
  assert.equal(longWidths[0], 330);
  assert.ok(longWidths[1] >= 60 && longWidths[1] <= 330);
});

test('fitCompactMacFace keeps fitting keys on one line, stacks overflowing keys, and shrinks icons (>=11) and text (>=0.75) as needed', () => {
  const room = 56.5;
  const measure = (text, scale) => {
    let ems = 0;
    for (const ch of text) ems += /[A-Za-z0-9]/.test(ch) ? 0.65 : 1;
    return Math.ceil(ems * 12.5 * scale);
  };
  // ⇧⌘T (2*15 + 2*1.5 + 9 = 42 <= 56.5): single line at full size
  assert.deepEqual(fitCompactMacFace(2, 'T', 15, 1.5, room, measure), { stacked: false, iconSize: 15, textScale: 1 });
  // ⌘PgDn (15 + 1.5 + 33 = 49.5 <= 56.5): single line at full size
  assert.deepEqual(fitCompactMacFace(1, 'PgDn', 15, 1.5, room, measure), { stacked: false, iconSize: 15, textScale: 1 });
  // ⌃⌥⌘T (3*15 + 3*1.5 + 9 = 58.5 > 56.5): stacks to 2 lines, icons stay 15 (48 <= 56.5), text 1x
  assert.deepEqual(fitCompactMacFace(3, 'T', 15, 1.5, room, measure), { stacked: true, iconSize: 15, textScale: 1 });
  // ⇧⌘空格 (2*15 + 2*1.5 + 25 = 58 > 56.5): stacks to 2 lines, icons stay 15, 空格 fits at 1x
  assert.deepEqual(fitCompactMacFace(2, '空格', 15, 1.5, room, measure), { stacked: true, iconSize: 15, textScale: 1 });
  // ⌃⌥⇧⌘K (4*15 + 3*1.5 = 64.5 > 56.5): stacks and shrinks icons to 13 (4*13 + 4.5 = 56.5), >= 11
  const fourMods = fitCompactMacFace(4, 'K', 15, 1.5, room, measure);
  assert.equal(fourMods.stacked, true);
  assert.equal(fourMods.iconSize, 13);
  assert.ok(fourMods.iconSize >= 11 && 4 * fourMods.iconSize + 3 * 1.5 <= room);
  assert.equal(fourMods.textScale, 1);
  // Very narrow room floors iconSize at 11
  const tiny = fitCompactMacFace(4, 'K', 15, 1.5, 44, measure);
  assert.equal(tiny.stacked, true);
  assert.equal(tiny.iconSize, 11);
  // Wide main key (Backspace at 12.5*0.65*9 = 74 > 56.5): stacks and shrinks textScale within [0.75, 1]
  const wideMain = fitCompactMacFace(1, 'Backspace', 15, 1.5, room, measure);
  assert.equal(wideMain.stacked, true);
  assert.equal(wideMain.iconSize, 15);
  assert.ok(wideMain.textScale >= 0.75 && wideMain.textScale < 1);
  assert.ok(measure('Backspace', wideMain.textScale) <= room);
  // Ultra-wide main key floors textScale at 0.75
  const hugeMain = fitCompactMacFace(1, 'SuperLongKeyName', 15, 1.5, room, measure);
  assert.equal(hugeMain.stacked, true);
  assert.equal(hugeMain.textScale, 0.75);
  // 0 modifiers cannot stack, shrinks text directly
  const noMods = fitCompactMacFace(0, 'Backspace', 15, 1.5, room, measure);
  assert.equal(noMods.stacked, false);
  assert.ok(noMods.textScale >= 0.75 && noMods.textScale < 1);
});

test('fitWindowsShortcutFace breaks after plus minimizing the wider line, keeps tokens intact, and shrinks when needed', () => {
  assert.deepEqual(splitWindowsShortcutTokens('Ctrl+Shift+Backspace'), ['Ctrl', 'Shift', 'Backspace']);
  assert.deepEqual(splitWindowsShortcutTokens('Win+Ctrl+Alt+Shift+F12'), ['Win', 'Ctrl', 'Alt', 'Shift', 'F12']);
  assert.deepEqual(splitWindowsShortcutTokens('Ctrl++'), ['Ctrl', '+']);
  assert.deepEqual(splitWindowsShortcutTokens('Win'), ['Win']);

  const measure = (text, scale) => {
    let ems = 0;
    for (const ch of text) ems += /[a-z0-9]/.test(ch) ? 0.6 : 0.78;
    return Math.ceil(ems * 12.5 * scale);
  };
  const sideRoom = 56.5;

  // Short combos stay on one line at 1x
  assert.deepEqual(fitWindowsShortcutFace('Win', sideRoom, measure), { lines: ['Win'], textScale: 1 });
  assert.deepEqual(fitWindowsShortcutFace('Win+D', sideRoom, measure), { lines: ['Win+D'], textScale: 1 });

  // Ctrl+Shift+Backspace splits as Ctrl+Shift+ / Backspace (narrowest max line), shrinks so both fit
  const bs = fitWindowsShortcutFace('Ctrl+Shift+Backspace', sideRoom, measure);
  assert.deepEqual(bs.lines, ['Ctrl+Shift+', 'Backspace']);
  assert.ok(bs.textScale < 1 && bs.textScale >= 0.5);
  for (const line of bs.lines) assert.ok(measure(line, bs.textScale) <= sideRoom, `overflowed ${line}`);
  assert.equal(bs.lines.join(''), 'Ctrl+Shift+Backspace');

  // Win+Ctrl+Alt+Shift+F12 splits after '+' minimizing the wider line and shrinks so both fit completely
  const f12 = fitWindowsShortcutFace('Win+Ctrl+Alt+Shift+F12', sideRoom, measure);
  assert.equal(f12.lines.length, 2);
  assert.ok(f12.lines[0].endsWith('+'), 'plus stays with preceding key');
  assert.equal(f12.lines.join(''), 'Win+Ctrl+Alt+Shift+F12');
  assert.ok(f12.textScale < 1 && f12.textScale >= 0.5);
  for (const line of f12.lines) assert.ok(measure(line, f12.textScale) <= sideRoom, `overflowed ${line}`);

  // Manage list right column (room = 133): short stays 1 line, Win+Ctrl+Alt+Shift+F12 wraps on '+' at 1x
  const manageMeasure = (text, scale) => {
    let ems = 0;
    for (const ch of text) ems += /[a-z0-9]/.test(ch) ? 0.6 : 0.78;
    return Math.ceil(ems * 14 * scale);
  };
  assert.deepEqual(fitWindowsShortcutFace('Ctrl+Shift+Esc', 133, manageMeasure), { lines: ['Ctrl+Shift+Esc'], textScale: 1 });
  const manageF12 = fitWindowsShortcutFace('Win+Ctrl+Alt+Shift+F12', 133, manageMeasure);
  assert.equal(manageF12.lines.length, 2);
  assert.ok(manageF12.lines[0].endsWith('+'));
  assert.equal(manageF12.lines.join(''), 'Win+Ctrl+Alt+Shift+F12');
  assert.equal(manageF12.textScale, 1);
  for (const line of manageF12.lines) assert.ok(manageMeasure(line, 1) <= 133);
});

test('verticalShortcutCaption keeps <=4 CJK chars on one line, splits 5 as 2+3 and 6..8 as 4+rest, and preserves English', () => {
  assert.equal(verticalShortcutCaption('保存'), '保存');
  assert.equal(verticalShortcutCaption('全屏化'), '全屏化');
  assert.equal(verticalShortcutCaption('切换应用'), '切换应用');
  assert.equal(verticalShortcutCaption('锁定屏幕'), '锁定屏幕');
  assert.equal(verticalShortcutCaption('聚焦搜索'), '聚焦搜索');
  assert.equal(verticalShortcutCaption('任务管理器'), '任务\n管理器');
  assert.equal(verticalShortcutCaption('截取选定区域'), '截取选定\n区域');
  assert.equal(verticalShortcutCaption('截取整个大屏幕'), '截取整个\n大屏幕');
  assert.equal(verticalShortcutCaption('重开关掉的标签页'), '重开关掉\n的标签页');
  // When system font scale makes 4 chars too wide for one line, let ArkUI wrap naturally without forced breaks.
  assert.equal(verticalShortcutCaption('截取选定区域', false), '截取选定区域');
  assert.equal(verticalShortcutCaption('任务管理器', false), '任务管理器');
  // English wraps by word naturally.
  assert.equal(verticalShortcutCaption('Switch app'), 'Switch app');
  assert.equal(verticalShortcutCaption('Capture a selection'), 'Capture a selection');
});

test('notices stay centered in the free area beside the toolbar, latency and open side panel', () => {
  for (const space of spaces([...PHONES, ...TABLETS])) {
    for (const showsLatency of [true, false]) {
      const plan = desktopLayout({ ...space, showsLatency });
      const { free, bar, latency, panel, sideways, aside } = plan;
      for (const open of [true, false]) {
        const bounds = desktopNoticeBounds(plan, open);
        const where = JSON.stringify({ space, open, showsLatency, bounds });
        const right = open && aside ? panel.x : free.x + free.width;
        assert.ok(within(bounds, free), where);
        assert.ok(bounds.x >= free.x + 12 && bounds.x + bounds.width <= right - 12, where);
        assert.equal(bounds.width, Math.min(480, right - free.x - 24), where);
        assert.equal(bounds.x * 2 + bounds.width, free.x + right, where);
        if (sideways) {
          assert.ok(!overlaps(bounds, bar), where);
          assert.ok(!overlaps(bounds, latency), where);
        }
        if (open && aside) assert.ok(!overlaps(bounds, panel), where);
        if (!aside) assert.deepEqual([bounds.x, bounds.width], [space.side + 12, space.width - 2 * space.side - 24]);
      }
    }
  }
});

test('every target on the screen is at least 48 by 48, stays inside and overlaps no other', () => {
  for (const space of spaces([...PHONES, ...TABLETS])) {
    const list = targets(desktopLayout(space));
    for (const [name, a] of list) {
      const where = name + ' ' + JSON.stringify(space) + ' ' + JSON.stringify(a);
      assert.ok(a.width >= 48 && a.height >= 48, where);
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= space.width + 0.001 &&
        a.y + a.height <= space.height - space.bottom + 0.001, where);
      for (const [other, b] of list) if (other !== name) assert.ok(!overlaps(a, b), where + ' ' + other);
    }
  }
});

test('the picture is whole and in the middle of the screen, and moves only out from under the toolbar', () => {
  for (const space of spaces([...PHONES, ...TABLETS])) {
    const { picture, free, bar, sideways } = desktopLayout(space);
    const where = JSON.stringify(space) + ' ' + JSON.stringify(picture);
    const middle = desktopPicture(space.width, space.height, space.aspect);
    assert.ok(within(picture, { x: 0, y: 0, width: space.width + 0.001, height: space.height + 0.001 }), where);
    if (within(middle, free)) assert.ok(Math.hypot(picture.x - middle.x, picture.y - middle.y) < 0.001, where);
    // Only a tablet makes it smaller, and no smaller than it has to be.
    const room = Math.min(space.width, space.height) < 600 ? space : free;
    const scale = Math.min(room.width / middle.width, room.height / middle.height);
    assert.ok(Math.abs(picture.width - middle.width * scale) < 0.001 &&
      Math.abs(picture.height - middle.height * scale) < 0.001, where);
    // Under the toolbar only on a phone with nowhere left to go.
    if (overlaps(picture, bar)) assert.equal(sideways ? picture.x : picture.y, 0, where);
    if (room === free) assert.ok(!overlaps(picture, bar), where);
  }
  assert.deepEqual(desktopPicture(360, 780, 16 / 9), { x: 0, y: 288.75, width: 360, height: 202.5 });
});

test('a picture that the toolbar would cover moves just as far as the bar on its other side allows', () => {
  // A small phone on its side, with the camera next to the toolbar.
  const aside = desktopLayout({ width: 780, height: 360, top: 38, bottom: 0, side: 38, aspect: 16 / 9 });
  assert.deepEqual([aside.bar.x, aside.picture.x, aside.picture.width], [678, 38, 640]);
  // A display that stands on its side.
  const tall = desktopLayout({ width: 390, height: 844, top: 38, bottom: 28, side: 0, aspect: 9 / 16 });
  assert.ok(Math.abs(tall.picture.y + tall.picture.height - tall.bar.y) < 0.001 && tall.picture.y > 38);
});

test('an upright phone has the toolbar at the bottom and the mouse buttons on the bar below the picture', () => {
  const l = desktopLayout({ width: 390, height: 844, top: 38, bottom: 28, side: 0, aspect: 16 / 9 });
  assert.deepEqual(l.bar, { x: 0, y: 752, width: 390, height: 64 });
  assert.deepEqual(l.cells.map(c => c.x), [0, 97.5, 195, 292.5]);
  assert.deepEqual([l.left.x + 32, l.left.y + 32], [147, 692]);
  assert.equal(l.right.x - l.left.x, 96);
  const end = l.picture.y + l.picture.height;
  // The disc is 6 smaller than its target on each side.
  assert.equal(l.middle.y + 6 - end, 12);
  assert.equal(l.wheel.y - end, 12);
  assert.equal(390 - l.middle.x - 32, 88);
  assert.equal(390 - l.wheel.x - 24, 32);
  assert.deepEqual(l.free, { x: 0, y: 38, width: 390, height: 714 });
  assert.equal(l.aside, false);
  assert.ok(l.panel.height <= 844 * 0.45 && l.panel.y + l.panel.height === l.bar.y);
});

test('without room below the picture the mouse buttons float on it above the toolbar', () => {
  const l = desktopLayout({ width: 360, height: 780, top: 38, bottom: 28, side: 0, aspect: 9 / 16 });
  assert.ok(within(l.middle, l.picture));
  assert.equal(l.middle.y + 64, l.left.y);
  assert.equal(l.wheel.y, l.middle.y + 6);
});

test('a phone on its side has the toolbar at the right in the opposite order', () => {
  const l = desktopLayout({ width: 844, height: 390, top: 38, bottom: 20, side: 38, aspect: 4 / 3 });
  assert.deepEqual(l.bar, { x: 730, y: 0, width: 114, height: 390 });
  assert.deepEqual(l.cells.map(c => c.y), [277.5, 185, 92.5, 0]);
  assert.equal(l.cells[0].width, 76);
  assert.deepEqual([l.left.x + 32, l.left.y + 32], [374, 326]);
  assert.deepEqual([l.middle.x + 32, l.middle.y + 32], [642, 195]);
  assert.deepEqual([l.wheel.x + 48, l.wheel.y + 56], [730, 195]);
  assert.deepEqual(l.panel, { x: 400, y: 0, width: 330, height: 390 });
  assert.deepEqual(l.free, { x: 38, y: 0, width: 692, height: 370 });
});

test('a toolbar at the side gets narrower, then the picture moves, before one goes over the other', () => {
  const bar = (aspect, side) => {
    const { bar, cells, picture } = desktopLayout({ width: 844, height: 390, top: 38, bottom: 0, side, aspect });
    return [cells[0].width, bar.width, picture.x, overlaps(picture, bar)];
  };
  // 16:10 leaves 110 beside the picture.
  assert.deepEqual(bar(1.6, 0), [76, 76, 110, false]);
  assert.deepEqual(bar(1.6, 40), [70, 110, 110, false]);
  assert.deepEqual(bar(1.6, 60), [64, 124, 96, false]);
  assert.deepEqual(bar(21 / 9, 0), [64, 64, 0, true]);
});

test('a tablet keeps a narrow toolbar in the middle and takes the panel from the right', () => {
  for (const [width, height] of [[1280, 800], [800, 1280]]) {
    const l = desktopLayout({ width, height, top: 38, bottom: 20, side: 0, aspect: 16 / 10 });
    assert.equal(l.sideways, false);
    assert.equal(l.bar.width, 480);
    assert.equal(l.bar.x * 2 + 480, width);
    assert.equal(l.aside, true);
    assert.deepEqual(l.panel, { x: width - 360, y: 0, width: 360, height: l.bar.y });
  }
});

test('a wide tablet has the mouse buttons beside the toolbar, clear of the picture', () => {
  for (const [width, height] of [[1024, 640], [1061, 744], [1228, 800], [1280, 800], [1440, 960]]) {
    for (const aspect of ASPECTS) {
      const { picture, bar, left, right, middle } = desktopLayout({ width, height, top: 0, bottom: 28, side: 0, aspect });
      for (const spot of [left, right, middle]) {
        assert.ok(!overlaps(spot, picture) && spot.x >= bar.x + bar.width && spot.y === bar.y, `${width} ${aspect}`);
      }
    }
  }
});

test('a nearly square screen has the picture above the mouse buttons, as large as before', () => {
  for (const [width, height] of [[683, 744], [744, 683], [741, 832], [832, 741], [813, 747]]) {
    for (const aspect of [16 / 9, 1.6, 1.547]) {
      const { picture, left, right, middle, free } = desktopLayout({ width, height, top: 0, bottom: 28, side: 0, aspect });
      for (const spot of [left, right, middle]) assert.ok(!overlaps(spot, picture), `${width} ${aspect}`);
      assert.equal(picture.width, width);
      // Gestures place the picture by the same part of the screen.
      assert.deepEqual(desktopPicture(width, height, aspect, free), picture);
    }
  }
  // Under a camera that leaves too little room, it goes up to that.
  const l = desktopLayout({ width: 832, height: 741, top: 38, bottom: 28, side: 0, aspect: 1.547 });
  assert.equal(l.picture.y, 38);
});

test('tiles that do not all fit leave half of one at the edge of the panel', () => {
  for (const panel of [320, 330, 360, 390, 412, 430]) {
    for (const scale of [0.85, 1, 1.15, 1.3, 2]) {
      for (let count = 2; count <= 5; count++) {
        const tile = desktopTileWidth(panel, count, scale);
        const where = `${count} tiles of ${tile} in ${panel}, text ${scale}`;
        assert.ok(tile >= 72, where);
        if (14 + count * (tile + 10) - 10 + 14 <= panel + 0.001) continue;
        assert.ok(Math.abs((panel - 14) % (tile + 10) - tile / 2) < 0.001, where);
      }
    }
  }
  assert.equal(desktopTileWidth(390, 3, 1), 80);
  assert.ok(desktopTileWidth(390, 3, 1.3) > 90);
});

test('the edge of the row of keys cuts through one of them while there are more', () => {
  for (let room = 260; room < 945; room++) {
    const step = desktopKeyStep(room);
    assert.ok(step >= 54 && step < 62, `${step} in ${room}`);
    let end = 0;
    let key = 0;
    while (end + step <= room) {
      end += step;
      if (++key % 4 === 0 && key < 16) end += 9;
    }
    const shown = (room - end) / step;
    assert.ok(shown > 0.299 && shown < 0.701, `${shown} of key ${key} in ${room}`);
  }
  assert.equal(desktopKeyStep(945), 54);
});

test('text grows with the system only while its longest part fits', () => {
  assert.equal(desktopTextScale(58, 13, 4.45), 58 / 57.85);
  assert.equal(desktopTextScale(40, 13, 4.45), 1);
  assert.equal(desktopTextScale(200, 13, 4.45), 1.3);
});

test('the keyboard leaves the picture its size, and other changes of the window do not', () => {
  assert.equal(desktopHeight(480, 780), 780);
  assert.equal(desktopHeight(780, 780), 780);
  // A window title bar is not a keyboard.
  assert.equal(desktopHeight(743, 780), 743);
});

test('the picture moves up only as far as the pointer needs above the keyboard', () => {
  for (const [width, height, visible] of [[360, 780, 480], [844, 390, 190]]) {
    const picture = desktopPicture(width, height, 16 / 9);
    const end = visible - DESKTOP_KEY_ROW;
    assert.equal(desktopLift(picture.y, picture, visible), 0);
    for (let y = picture.y; y <= picture.y + picture.height; y += 5) {
      const lift = desktopLift(y, picture, visible);
      assert.ok(lift >= 0 && y - lift <= end - 24, width + ' ' + y);
    }
    // Without a system keyboard, only the row of keys can cover the picture.
    const covered = Math.max(0, picture.y + picture.height + DESKTOP_KEY_ROW - height);
    assert.ok(desktopLift(picture.y + picture.height, picture, height) <= (covered && covered + 24));
  }
});

test('latency reserves the top of the landscape toolbar even without a reading', () => {
  for (const space of spaces(PHONES)) {
    const old = desktopLayout(space);
    const next = desktopLayout({ ...space, showsLatency: true });
    assert.ok(next.latency, 'room for a latency reading');
    assert.deepEqual(next.picture, old.picture);
    if (!old.sideways) {
      assert.deepEqual(next.cells, old.cells);
      assert.equal(next.latency.y, space.top);
      continue;
    }
    assert.equal(next.latency.x, old.bar.x);
    assert.equal(next.latency.height, Math.max(8, space.side / 2) + 44);
    assert.equal(next.latency.width, next.cells[0].width);
    assert.equal(next.cells[3].y, next.latency.height);
    assert.equal(next.cells[0].y + next.cells[0].height, space.height);
    for (const cell of next.cells) {
      assert.ok(cell.height >= 48);
      assert.ok(!overlaps(cell, next.latency));
    }
    assert.equal(old.cells[3].y, 0);
  }
});

test('the ordinary desktop keeps the original latency slot regardless of hand shortcuts', () => {
  const wide = desktopLayout({ width: 640, height: 640, top: 0, bottom: 28, side: 0, aspect: 1, showsLatency: true });
  const withHand = desktopLayout({ width: 640, height: 640, top: 0, bottom: 28, side: 0, aspect: 1, showsLatency: true, shortcuts: true });
  assert.deepEqual(wide.latency, { x: 4, y: 0, width: 212, height: 48 });
  assert.deepEqual(withHand.latency, wide.latency);
  assert.deepEqual(withHand.bar, wide.bar);
  assert.deepEqual(withHand.cells, wide.cells);
});
