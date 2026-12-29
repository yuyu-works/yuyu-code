import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load, open } from './ets-page.mjs';

const source = readFileSync(new URL('../../../entry/src/main/ets/theme/Palette.ets', import.meta.url), 'utf8');

// ArkUI serializes translucent colors as AARRGGBB. Composite over the actual card before linearizing.
function rgb(hex, ground = [255, 255, 255]) {
  const bytes = hex.slice(1).match(/../g).map(v => Number.parseInt(v, 16));
  const alpha = bytes.length === 4 ? bytes.shift() / 255 : 1;
  return bytes.map((channel, i) => alpha * channel + (1 - alpha) * ground[i]);
}

function luminance(channels) {
  const [r, g, b] = channels.map(c => c / 255).map(c =>
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const mode of ['LIGHT', 'DARK']) {
  test('Overview and Inbox small text clears 4.5:1 on the ' + mode.toLowerCase() + ' built-in palette', () => {
    const start = source.indexOf('export const ' + mode + '_PALETTE: ThemePalette = {');
    assert.notEqual(start, -1);
    const fields = source.slice(start, source.indexOf('\n};', start));
    const colors = new Map([...fields.matchAll(/^\s+(\w+): '(#[\dA-Fa-f]+)'/gm)].map(m => [m[1], m[2]]));
    const check = (ink, background) => {
      const bg = rgb(colors.get(background), rgb(colors.get('card')));
      const fg = luminance(rgb(colors.get(ink), bg));
      const base = luminance(bg);
      const ratio = (Math.max(fg, base) + 0.05) / (Math.min(fg, base) + 0.05);
      assert.ok(ratio >= 4.5, mode + ' ' + ink + ' on ' + background + ' has contrast ' + ratio.toFixed(2));
    };
    for (const ground of ['app', 'desk', 'card', 'subtle', 'selected', 'controlTint', 'attTint', 'successTint', 'dangerTint']) {
      check('ink', ground);
      check('ink2', ground);
    }
    check('ink3', 'card');
    check('ink3', 'app');
    check('control', 'controlTint');
    const { DockActionRow } = load('components/DockActionRow.ets', {});
    const dock = open(DockActionRow, { palette: Object.fromEntries(colors), rowWidth: 320 });
    const action = { tone: 'main_danger' };
    colors.set('actionLabel', dock.inkOf(action));
    colors.set('actionFill', dock.fillOf(action));
    check('actionLabel', 'actionFill');
  });
}
