import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_KEY_ROW, desktopHeight, desktopLayout, desktopLift, desktopPicture, desktopTileWidth, overlaps,
} from '../main/ets/state/RemoteDesktopLayout.ts';

const PHONES = [[320, 640], [360, 640], [360, 780], [390, 844], [430, 932]];
const TABLETS = [[744, 820], [800, 1280], [1024, 1366]];
// 16:9, a MacBook, 4:3, ultrawide, a display on its side, and before the first picture.
const ASPECTS = [16 / 9, 1.547, 4 / 3, 21 / 9, 9 / 16, 0];

function spaces(sizes) {
  const list = [];
  for (const [w, h] of sizes) {
    for (const [width, height, side] of [[w, h, 0], [h, w, 0], [h, w, 38]]) {
      for (const aspect of ASPECTS) {
        for (const bottom of [0, 28]) list.push({ width, height, bottom, side, aspect });
      }
    }
  }
  return list;
}

const targets = l => [['windows', l.cells[0]], ['desktop', l.cells[1]], ['keyboard', l.cells[2]],
  ['controls', l.cells[3]], ['left', l.left], ['right', l.right], ['middle', l.middle], ['wheel', l.wheel]];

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

test('the picture is centered in the whole screen, whatever stands around it', () => {
  for (const space of spaces([...PHONES, ...TABLETS])) {
    const { picture } = desktopLayout(space);
    assert.ok(Math.abs(picture.x * 2 + picture.width - space.width) < 0.001);
    assert.ok(Math.abs(picture.y * 2 + picture.height - space.height) < 0.001);
  }
  assert.deepEqual(desktopPicture(360, 780, 16 / 9), { x: 0, y: 288.75, width: 360, height: 202.5 });
});

test('an upright phone has the toolbar at the bottom and the mouse buttons on the bar below the picture', () => {
  const l = desktopLayout({ width: 390, height: 844, bottom: 28, side: 0, aspect: 16 / 9 });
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
  assert.equal(l.shaded, false);
  assert.equal(l.aside, false);
  assert.ok(l.panel.height <= 844 * 0.45 && l.panel.y + l.panel.height === l.bar.y);
});

test('without room below the picture the mouse buttons float on it above the toolbar', () => {
  const l = desktopLayout({ width: 360, height: 780, bottom: 28, side: 0, aspect: 9 / 16 });
  assert.equal(l.shaded, true);
  assert.ok(overlaps(l.picture, l.middle));
  assert.equal(l.middle.y + 64, l.left.y);
  assert.equal(l.wheel.y, l.middle.y + 6);
});

test('a phone on its side has the toolbar at the right in the opposite order', () => {
  const l = desktopLayout({ width: 844, height: 390, bottom: 20, side: 38, aspect: 4 / 3 });
  assert.deepEqual(l.bar, { x: 730, y: 0, width: 114, height: 390 });
  assert.deepEqual(l.cells.map(c => c.y), [277.5, 185, 92.5, 0]);
  assert.equal(l.cells[0].width, 76);
  assert.deepEqual([l.left.x + 32, l.left.y + 32], [374, 326]);
  assert.deepEqual([l.middle.x + 32, l.middle.y + 32], [642, 195]);
  assert.deepEqual([l.wheel.x + 48, l.wheel.y + 56], [730, 195]);
  assert.deepEqual(l.panel, { x: 400, y: 0, width: 330, height: 390 });
  assert.equal(l.shaded, false);
});

test('a toolbar at the side gets narrower before it goes over the picture', () => {
  const bar = (aspect, side) => {
    const { bar, cells, shaded } = desktopLayout({ width: 844, height: 390, bottom: 0, side, aspect });
    return [cells[0].width, bar.width, shaded];
  };
  // 16:10 leaves 110 beside the picture.
  assert.deepEqual(bar(1.6, 0), [76, 76, false]);
  assert.deepEqual(bar(1.6, 40), [70, 110, false]);
  assert.deepEqual(bar(1.6, 60), [64, 124, true]);
  assert.deepEqual(bar(21 / 9, 0), [64, 64, true]);
});

test('a tablet keeps a narrow toolbar in the middle and takes the panel from the right', () => {
  for (const [width, height] of [[1280, 800], [800, 1280]]) {
    const l = desktopLayout({ width, height, bottom: 20, side: 0, aspect: 16 / 10 });
    assert.equal(l.sideways, false);
    assert.equal(l.bar.width, 480);
    assert.equal(l.bar.x * 2 + 480, width);
    assert.equal(l.aside, true);
    assert.deepEqual(l.panel, { x: width - 360, y: 0, width: 360, height: l.bar.y });
  }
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
