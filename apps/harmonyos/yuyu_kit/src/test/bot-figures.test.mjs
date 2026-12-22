import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BOT_AVATAR_OUTFITS,
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  BOT_AVATAR_SETS,
} from '../main/ets/model/BotModels.ts';
import { BotFigureLibrary, parseBotFigurePath } from '../main/ets/yuyu/YuyuMonsters.ts';

// The figures the app ships, as tools/yuyu/bot-figures.mjs exports them from the desktop's components.
const SHIPPED = readFileSync(
  new URL('../../../entry/src/main/resources/rawfile/bot-figures.json', import.meta.url),
  'utf8',
);
const STATES = ['idle', 'working', 'needs', 'paused', 'done'];
const STEP_NUMBERS = { M: 2, L: 2, C: 6, Z: 0 };

function shipped() {
  const library = BotFigureLibrary.parse(SHIPPED);
  assert.ok(library, 'the shipped figures load');
  return library;
}

function tone(role, weight, rest) {
  return { fixed: '', role, weight, rest };
}

test('every set draws each preset, state and size as a figure of its own', () => {
  const library = shipped();
  for (const preset of BOT_AVATAR_PRESETS) {
    for (const state of STATES) {
      for (const compact of [false, true]) {
        const where = `${preset} ${state} ${compact ? 'compact' : 'full'}`;
        const monster = library.figure('geo', preset, state, 'none', compact);
        const plush = library.figure('blob', preset, state, 'none', compact);
        assert.ok(monster, where);
        assert.ok(plush, where);
        assert.notStrictEqual(plush, monster, where);
        assert.equal(monster.felt, false, where);
        assert.equal(plush.felt, true, where);
        // A paused figure fades by itself; nothing else does.
        assert.equal(monster.fade < 1, state === 'paused', where);
        assert.equal(plush.fade < 1, state === 'paused', where);
      }
      // No monster wears an outfit any more: a stored one draws the monster as it is.
      const bare = library.figure('geo', preset, state, 'none', false);
      for (const outfit of BOT_AVATAR_OUTFITS) {
        const dressed = library.figure('geo', preset, state, outfit, false);
        assert.strictEqual(dressed, bare, `${preset} ${state} ${outfit}`);
      }
    }
  }
  assert.deepEqual(BOT_AVATAR_SETS, ['geo', 'blob']);
});

test('plush bodies start with a single dye mask before shading in every palette', () => {
  const library = shipped();
  for (const preset of BOT_AVATAR_PRESETS) {
    for (const state of STATES) {
      for (const compact of [false, true]) {
        const figure = library.figure('blob', preset, state, 'none', compact);
        const [mask] = figure.body[0];
        // Source-in colors all existing pixels, so the mask has to be the first paint.
        assert.equal(mask.felt, 'dye');
        assert.equal(mask.alpha, 1);
        const layers = [...figure.body, ...figure.beside].flat().filter(op => op.felt);
        assert.deepEqual(layers.map(op => op.felt), ['dye', 'shade']);
        const colors = BOT_AVATAR_PALETTES.map(palette => library.color(mask.fill, palette, '#8a8a8e'));
        assert.equal(new Set(colors).size, BOT_AVATAR_PALETTES.length);
      }
    }
  }
});

test('no figure wears an outfit, and what a set lacks is drawn as the monster', () => {
  const library = shipped();
  const figure = (set, preset, state, outfit, compact = false) =>
    library.figure(set, preset, state, outfit, compact);
  assert.strictEqual(figure('geo', 'owl', 'idle', 'crown', true), figure('geo', 'owl', 'idle', 'none', true));
  assert.strictEqual(figure('blob', 'owl', 'idle', 'crown'), figure('blob', 'owl', 'idle', 'none'));
  assert.strictEqual(figure('geo', 'owl', 'idle', 'cape'), figure('geo', 'owl', 'idle', 'none'));
  // A set from a newer app, a legacy id and an unknown preset.
  assert.strictEqual(figure('robot', 'owl', 'working', 'crown'), figure('geo', 'owl', 'working', 'none'));
  assert.strictEqual(figure('geo', 'sentinel', 'needs', 'none'), figure('geo', 'penguin', 'needs', 'none'));
  assert.strictEqual(figure('blob', 'unknown_future', 'idle', 'none'), figure('blob', 'fox', 'idle', 'none'));
  // A state with no figure anywhere ends on the idle fox.
  assert.strictEqual(figure('blob', 'owl', 'sleeping', 'none'), figure('geo', 'fox', 'idle', 'none'));
  assert.strictEqual(
    figure('geo', 'owl', 'sleeping', 'none', true),
    figure('geo', 'fox', 'idle', 'none', true),
  );
});

test('every path reads as the steps its letters name, and every step points at a path the file has', () => {
  const library = shipped();
  const raw = JSON.parse(SHIPPED);
  raw.paths.forEach((d, index) => {
    const letters = d.match(/[MLCZ]/g) ?? [];
    const steps = library.path(index);
    assert.equal(steps.length, letters.length, `path ${index}`);
    steps.forEach((step, at) => {
      assert.equal(step.op, letters[at], `path ${index} step ${at}`);
      assert.equal(step.nums.length, STEP_NUMBERS[step.op], `path ${index} step ${at}`);
      assert.ok(step.nums.every(Number.isFinite), `path ${index} step ${at}`);
    });
  });
  assert.deepEqual(library.path(raw.paths.length), []);

  const inFile = (index) => Number.isInteger(index) && index >= 0 && index < raw.paths.length;
  for (const set of BOT_AVATAR_SETS) {
    for (const preset of BOT_AVATAR_PRESETS) {
      for (const state of STATES) {
        for (const outfit of BOT_AVATAR_OUTFITS) {
          for (const compact of [false, true]) {
            const figure = library.figure(set, preset, state, outfit, compact);
            for (const op of [...figure.body, ...figure.beside].flat()) {
              const where = `${set} ${preset} ${state} ${outfit} ${compact} ${JSON.stringify(op)}`;
              if (op.felt.length > 0) {
                assert.ok(op.felt === 'dye' || op.felt === 'shade', where);
                assert.equal(op.path, -1, where);
                assert.equal(op.rect.length, 4, where);
                assert.ok(op.matrix.length === 0 || op.matrix.length === 6, where);
              } else {
                assert.ok(inFile(op.path), where);
                assert.ok(op.fill !== null || op.gradient !== null || op.stroke !== null, where);
              }
              assert.ok(op.clips.every((clip) => inFile(clip.path)), where);
            }
          }
        }
      }
    }
  }
});

test('paths read numbers apart by spaces, commas or a sign, and leave out a step without its numbers', () => {
  assert.deepEqual(parseBotFigurePath('M10 20L-5.5 3C1 2 3 4 5 6Z'), [
    { op: 'M', nums: [10, 20] },
    { op: 'L', nums: [-5.5, 3] },
    { op: 'C', nums: [1, 2, 3, 4, 5, 6] },
    { op: 'Z', nums: [] },
  ]);
  assert.deepEqual(parseBotFigurePath('M1-2L.5-.25ZM3,4L5 6Z'), [
    { op: 'M', nums: [1, -2] },
    { op: 'L', nums: [0.5, -0.25] },
    { op: 'Z', nums: [] },
    { op: 'M', nums: [3, 4] },
    { op: 'L', nums: [5, 6] },
    { op: 'Z', nums: [] },
  ]);
  assert.deepEqual(parseBotFigurePath('M1L2 3C1 2 3'), [{ op: 'L', nums: [2, 3] }]);
  assert.deepEqual(parseBotFigurePath(''), []);
});

test('a tone mixes its part of the palette or of the theme text, alpha first as ArkUI writes it', () => {
  const library = shipped();
  const raw = JSON.parse(SHIPPED);
  assert.equal(raw.palettes.fox.body, '#fa5615');
  // 0xfa * 0.5 + 0x10, 0x56 * 0.5 + 0x20 and 0x15 * 0.5 + 0x30, rounded.
  assert.equal(library.color(tone('body', 0.5, 0x102030), 'fox', '#000000'), '#8d4b3b');
  assert.equal(library.color(tone('body', 2, 0x808080), 'fox', '#000000'), '#ffffaa');
  const orange = { fixed: '#FF8800', role: '', weight: 1, rest: 0 };
  assert.equal(library.color(orange, 'fox', '#000000'), '#ff8800');
  assert.equal(library.color(orange, 'fox', '#000000', 0.5), 'rgba(255, 136, 0, 0.5)');
  // The theme's text as it is, or mixed without the alpha ArkUI puts first.
  assert.equal(library.color(tone('text', 1, 0), 'fox', '#99FF0000'), '#99FF0000');
  assert.equal(library.color(tone('text', 0.5, 0), 'fox', '#80112233'), '#09111a');
  assert.equal(library.color(tone('text', 1, 0), 'fox', '#80112233', 0.5), 'rgba(17, 34, 51, 0.5)');
  assert.equal(library.color(tone('text', 1, 0x000001), 'fox', '#abc'), '#aabbcd');

  const colors = new Set();
  const figure = library.figure('geo', 'owl', 'working', 'crown', false);
  for (const palette of BOT_AVATAR_PALETTES) {
    for (const op of [...figure.body, ...figure.beside].flat()) {
      for (const each of [op.fill, op.stroke, ...(op.gradient?.stops ?? []).map((stop) => stop.tone)]) {
        if (each === null) continue;
        const color = library.color(each, palette, '#8a8a8e');
        assert.match(color, /^#[0-9a-f]{6}$/, `${palette} ${JSON.stringify(each)}`);
        colors.add(`${palette}:${color}`);
      }
    }
  }
  // Each palette colors the figure its own way.
  const byPalette = BOT_AVATAR_PALETTES.map((palette) =>
    [...colors]
      .filter((entry) => entry.startsWith(`${palette}:`))
      .map((entry) => entry.slice(palette.length + 1))
      .sort()
      .join(),
  );
  assert.equal(new Set(byPalette).size, BOT_AVATAR_PALETTES.length);
});

test('a file of another version, or no figure file at all, gives no library', () => {
  const empty = { version: 1, grid: 512, palettes: {}, paths: [], layers: [], figures: {} };
  const library = BotFigureLibrary.parse(JSON.stringify(empty));
  assert.ok(library);
  assert.equal(library.figure('geo', 'fox', 'idle', 'none', false), null);
  for (const text of [
    JSON.stringify({ ...empty, version: 2 }),
    JSON.stringify({ ...empty, version: '1' }),
    JSON.stringify({ ...empty, paths: undefined }),
    JSON.stringify({ ...empty, layers: {} }),
    JSON.stringify({ ...empty, figures: null }),
    JSON.stringify({ ...empty, palettes: 'fox' }),
    'null',
    '[]',
    '{',
    '',
  ]) {
    assert.equal(BotFigureLibrary.parse(text), null, text);
  }
});
