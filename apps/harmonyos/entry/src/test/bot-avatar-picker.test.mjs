import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const sheet = readFileSync(new URL('../main/ets/components/BotAvatarPickerSheet.ets', import.meta.url), 'utf8');

test('a short screen keeps the title bar and gives the list room for both rows of swatches', async () => {
  // Node cannot render ArkUI. Check that the measured sheet uses the layout we exercise here.
  assert.match(sheet, /avatarPickerLayout\(this\.roomWidth, this\.roomHeight, this\.topInset, this\.headHeight, this\.roomTop\)/);
  assert.match(sheet, /if \(this\.layout\(\)\.sideBySide\) \{\s*this\.WideCharacters\(\)/);
  const { avatarPickerLayout } = await import('../main/ets/components/BotAvatarPickerLayout.ts');
  for (const [width, height, inset, header] of [
    [640, 320, 39, 48], [568, 320, 39, 52], [800, 360, 48, 52], [540, 296, 40, 52],
  ]) {
    const layout = avatarPickerLayout(width, height, inset, header);
    assert.ok(layout.compact && layout.sideBySide);
    assert.ok(layout.listHeight >= 180 && layout.listHeight <= 480);
    assert.ok(inset + header + layout.listHeight + 12 <= height);
  }
  const portrait = avatarPickerLayout(360, 640, 39, 196);
  assert.equal(portrait.compact, false);
  assert.equal(portrait.sideBySide, false);
  assert.equal(portrait.listHeight, 381);
  assert.equal(avatarPickerLayout(430, 932, 48, 196).listHeight, 480);
  const narrow = avatarPickerLayout(320, 350, 39, 48);
  assert.ok(narrow.compact && !narrow.sideBySide);
  assert.ok(narrow.listHeight >= 160);
});

test('a sheet below the status bar does not subtract the inset twice', async () => {
  const { avatarPickerLayout } = await import('../main/ets/components/BotAvatarPickerLayout.ts');
  // The 640 by 320 vp window gives the sheet 281 vp below the 39 vp status bar.
  const full = avatarPickerLayout(640, 320, 39, 48, 0);
  const inset = avatarPickerLayout(640, 281, 39, 48, 39);
  assert.deepEqual(inset, full);
  assert.ok(inset.listHeight >= 186 + 20);
  assert.equal(avatarPickerLayout(640, 300, 39, 48, 20).listHeight, full.listHeight);
});

test('changing the palette repaints each existing character canvas without replacing grid items', () => {
  const start = sheet.indexOf('ForEach(BOT_AVATAR_PRESETS');
  assert.notEqual(start, -1);
  const grid = sheet.slice(start, sheet.indexOf('.columnsTemplate', start));
  assert.match(grid, /\(preset: BotAvatarPreset\): string => preset\);/);
  assert.match(grid, /BotFigureCanvas\(\{[^}]*paletteKey: this\.selectedPalette,/);
  assert.match(grid, /\.accessibilitySelected\(this\.selectedPreset === preset\)/);
});
