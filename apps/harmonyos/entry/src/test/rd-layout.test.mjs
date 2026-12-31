import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_KEY_ROW, desktopHeight, desktopKeyStep, desktopLayout, desktopLift, desktopPicture, desktopTextScale,
  desktopNoticeBounds, desktopTileWidth, overlaps, within, shortcutWidths,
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

test('shortcut targets clear the fitted picture, toolbar and mouse on SE, phones, folds and tablets', () => {
  const sizes = [[320, 568], [402, 874], ...PHONES, ...TABLETS, [640, 700], [1280, 800]];
  for (const space of spaces(sizes)) {
    const base = desktopLayout(space);
    const plan = desktopLayout({ ...space, shortcuts: true, showsLatency: true });
    const strip = plan.shortcuts;
    if (base.sideways && base.picture.x - space.side < 66) {
      assert.equal(strip, undefined);
      continue;
    }
    const where = JSON.stringify(space);
    assert.ok(strip, where);
    if (plan.sideways) {
      assert.equal(strip.width, 58);
      assert.ok(strip.x >= space.side && strip.x + 58 <= plan.picture.x, where);
    } else if (plan.aside) {
      assert.ok(strip.x + strip.width <= plan.bar.x, where);
      assert.equal(strip.y + 22, plan.bar.y + 32);
    } else {
      assert.equal(strip.x, 8);
      assert.equal(strip.height, 44);
      assert.equal(plan.left.y, base.left.y - 52);
      assert.equal(plan.right.y, base.right.y - 52);
    }
    assert.deepEqual(plan.picture, desktopPicture(space.width, space.height, space.aspect, plan.free));
    const boxes = [...targets(plan), ['shortcuts', strip], ['picture', plan.picture]];
    for (const [name, spot] of boxes) {
      if (name !== 'picture') assert.ok(spot.width >= 44 && spot.height >= 44, where + name);
      assert.ok(within(spot, { ...space, x: 0, y: 0 }), where + name);
      for (const [other, rest] of boxes) {
        if (other !== name) assert.ok(!overlaps(spot, rest), where + name + other);
      }
    }
  }
});

test('latency fits its whole tappable label clear of the desktop and controls', () => {
  for (const [width, height, aspect, buttons, visible] of [
    [320, 568, 5 / 4, true, false],
    [360, 400, 3 / 2, false, false],
    [1152, 800, 16 / 9, true, false],
    [390, 844, 16 / 9, true, true],
    [874, 402, 16 / 9, true, true],
  ]) {
    for (const top of [0, 38]) {
      const space = { width, height, aspect, buttons, top, bottom: 28, side: 0, showsLatency: true, shortcuts: true };
      const plan = desktopLayout(space);
      const { latency, sideways, shortcuts, picture } = plan;
      const where = JSON.stringify(space);
      assert.ok(shortcuts, where);
      assert.equal(latency.height > 0, visible, where);
      if (!visible) continue;
      // The label can grow to its width constraint and 40 vp high at the largest text scale.
      const hit = { x: latency.x + (sideways ? 2 : 8), y: latency.y + (sideways ? latency.height - 44 : 4),
        width: latency.width - (sideways ? 4 : 0), height: 40 };
      assert.ok(within(hit, { ...space, x: 0, y: 0 }), where);
      for (const [name, target] of [...targets(plan), ['picture', picture], ['shortcuts', shortcuts]]) {
        assert.ok(!overlaps(hit, target), where + name);
      }
    }
  }
});

test('short landscape panes only reserve columns that fit inside the usable height', () => {
  for (const [room, side] of [[226, 0], [226, 38], [267, 0], [267, 38], [268, 0], [268, 38]]) {
    for (const buttons of [true, false]) {
      for (const showsLatency of [true, false]) {
        const space = { width: 640, height: room + 14, top: 0, side, bottom: 14, aspect: 16 / 9, buttons, showsLatency };
        const plain = desktopLayout({ ...space, showsLatency: room !== 226 });
        const plan = desktopLayout({ ...space, shortcuts: true });
        const where = JSON.stringify(space);
        for (const cell of plan.cells) {
          const usable = Math.min(room, cell.y + cell.height) - cell.y;
          assert.ok(cell.width >= 44 && cell.y >= 0 && usable >= 44, where + ' usable=' + usable);
        }
        assert.equal(plan.latency.height > 0, room !== 226, where);
        if ((buttons && room < 268) || room === 226 || side === 38) {
          assert.deepEqual(plan, plain, where);
          continue;
        }
        assert.ok(plan.shortcuts, where);
        const boxes = [...targets(plan).slice(0, buttons ? 8 : 4), ['shortcuts', plan.shortcuts], ['picture', plan.picture]];
        for (const [name, box] of boxes) {
          assert.ok(box.width >= 44 && box.height >= 44 && box.y >= 0 && box.y + 44 <= room, where + name);
          if (!plan.cells.includes(box)) assert.ok(box.y + box.height <= room + 0.001, where + name);
          for (const [other, rest] of boxes) {
            if (name !== other) assert.ok(!overlaps(box, rest), where + name + other);
          }
        }
      }
    }
  }
});

test('a saved landscape preference uses the current 66 vp gutter, including side insets', () => {
  for (const side of [0, 38]) {
    const space = { width: 640, height: 360, top: 0, bottom: 0, side, aspect: 16 / 9, shortcuts: true,
      forceSideColumn: true };
    assert.equal(desktopLayout(space).shortcuts, undefined);
    assert.equal(desktopLayout({ ...space, width: 770 + 2 * side }).shortcuts, undefined);
    assert.ok(desktopLayout({ ...space, width: 772 + 2 * side }).shortcuts);
  }
});

test('the portrait reference keeps the middle button and wheel and puts shortcuts 10 vp above controls', () => {
  const space = { width: 402, height: 874, top: 54, bottom: 34, side: 0, aspect: 402 / 261 };
  const base = desktopLayout(space);
  const plan = desktopLayout({ ...space, shortcuts: true });
  assert.deepEqual(plan.shortcuts, { x: 8, y: 722, width: 386, height: 44 });
  assert.deepEqual(plan.middle, base.middle);
  assert.deepEqual(plan.wheel, base.wheel);
  assert.equal(plan.left.y + 32, 664);
});

test('large shortcut labels keep their width and the last visible key peeks halfway into the strip', () => {
  const labels = ['复制', '粘贴', '撤销', '切换应用', '截图'];
  assert.deepEqual(shortcutWidths(labels, 386, 1), [53, 53, 53, 82, 53, 48]);
  for (const room of [304, 360, 386, 430]) {
    for (const scale of [1, 1.3, 2]) {
      const widths = shortcutWidths([...labels, '提交代码', '保存', '搜索'], room, scale);
      let used = 0;
      for (const width of widths) {
        assert.ok(width >= 44);
        if (used + width > room) {
          assert.ok(Math.abs(used + width / 2 - room) < 0.01);
          break;
        }
        used += width + 6;
      }
    }
  }
});

test('a long first shortcut scrolls inside its key and leaves half the next one visible', () => {
  for (const room of [144, 304]) {
    for (const length of [12, 16]) {
      for (const next of ['复制', '移'.repeat(16)]) {
        const [first, second] = shortcutWidths(['长'.repeat(length), next, '保存'], room, 1.5);
        assert.ok(first >= 44 && second >= 44);
        assert.equal(first + 6 + second / 2, room);
      }
    }
  }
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

test('the ordinary desktop keeps the original latency slot when shortcut display is off', () => {
  const wide = desktopLayout({ width: 640, height: 640, top: 0, bottom: 28, side: 0, aspect: 1, showsLatency: true });
  assert.deepEqual(wide.latency, { x: 4, y: 0, width: 212, height: 48 });
});

test('an enabled sideways toolbar keeps its latency slot and width for every picture', () => {
  for (const side of [0, 38]) {
    const space = { width: 874, height: 402, top: 0, side, bottom: 14, shortcuts: true };
    const first = desktopLayout({ ...space, aspect: 0, showsLatency: true });
    for (const aspect of [4 / 3, 16 / 9, 21 / 9]) {
      for (const showsLatency of [false, true]) {
        const next = desktopLayout({ ...space, aspect, showsLatency });
        assert.deepEqual(next.cells, first.cells);
        assert.deepEqual(next.latency, first.latency);
        assert.deepEqual(next.bar, first.bar);
      }
    }
  }
});

test('the side label needs room beyond four full toolbar targets', () => {
  for (const side of [0, 38]) {
    const slot = Math.max(8, side / 2) + 44;
    for (const room of [176, 176 + slot - 1, 176 + slot, 176 + slot + 1]) {
      const space = { width: 640, height: room + 14, side, top: 0, bottom: 14, aspect: 16 / 9, shortcutToolbar: true };
      const plan = desktopLayout({ ...space, showsLatency: true });
      assert.equal(plan.latency.height, room < 176 + slot ? 0 : slot);
      assert.deepEqual(plan.cells, desktopLayout({ ...space, showsLatency: false }).cells);
      assert.ok(plan.cells.every(c => Math.min(room, c.y + c.height) - c.y >= 44));
    }
  }
});
