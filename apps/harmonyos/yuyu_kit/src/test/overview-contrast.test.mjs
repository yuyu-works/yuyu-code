import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';
import { load, open, textNodes } from './ets-page.mjs';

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
  const contrast = () => {
    const start = source.indexOf('export const ' + mode + '_PALETTE: ThemePalette = {');
    assert.notEqual(start, -1);
    const fields = source.slice(start, source.indexOf('\n};', start));
    const colors = new Map([...fields.matchAll(/^\s+(\w+): '(#[\dA-Fa-f]+)'/gm)].map(m => [m[1], m[2]]));
    const check = (ink, background, minimum = 4.5) => {
      const bg = rgb(colors.get(background), rgb(colors.get('card')));
      const fg = luminance(rgb(colors.get(ink), bg));
      const base = luminance(bg);
      const ratio = (Math.max(fg, base) + 0.05) / (Math.min(fg, base) + 0.05);
      assert.ok(ratio >= minimum, mode + ' ' + ink + ' on ' + background + ' has contrast ' + ratio.toFixed(2));
    };
    return { colors, check, palette: Object.fromEntries(colors) };
  };

  test('Overview and Inbox small text clears 4.5:1 on the ' + mode.toLowerCase() + ' built-in palette', () => {
    const { colors, check, palette } = contrast();
    for (const ground of ['app', 'desk', 'card', 'subtle', 'selected', 'controlTint', 'attTint', 'successTint', 'dangerTint']) {
      check('ink', ground);
      check('ink2', ground);
    }
    check('ink3', 'card');
    check('ink3', 'app');
    check('control', 'controlTint');
    const { DockActionRow } = load('components/DockActionRow.ets', {});
    const dock = open(DockActionRow, { palette, rowWidth: 320 });
    for (const tone of ['main_danger', 'danger']) {
      colors.set(tone, dock.inkOf({ tone }));
      colors.set('actionFill', dock.fillOf({ tone }));
      check(tone, 'actionFill');
    }
  });

  test(mode + ' permission warnings remain legible on the request and the code block', () => {
    const { colors, check, palette } = contrast();
    const { PermissionTargetBox } = load('components/PermissionTargetBox.ets', {
      ...kit, ...load('theme/RequestStrings.ets'), scaledFont: n => n,
    });
    const request = { title: 'Build', toolKind: 'execute', command: 'make …', clippedDetails: ['command'] };
    const page = open(PermissionTargetBox, { request, palette, showNotes: false });
    const label = textNodes(page).find(t => t.text === kit.permissionBlockedText(request, false));
    colors.set('warningText', label.set.fontColor[0]);
    check('warningText', 'app');
    const missing = open(PermissionTargetBox, { request: { ...request, command: '' }, palette, showNotes: false });
    const warning = textNodes(missing).find(t => t.text === kit.missingTargetText(missing.target(), false));
    colors.set('missingText', warning.set.fontColor[0]);
    check('missingText', 'codeBlock');
  });

  test(mode + ' workflow arrows and active borders are visible both on cards and in the detail view', () => {
    const { colors, check, palette } = contrast();
    const { YuyuOverviewFlowViews } = load('yuyu/parity/YuyuOverviewFlowViews.ets');
    const ctx = { setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} };
    const page = open(YuyuOverviewFlowViews, { palette, ctx, task: {} });
    for (const background of ['card', 'desk', 'selected']) check('ink3', background, 3);
    for (const went of [false, true]) {
      page.line({ went, points: [{ x: 0, y: 0 }, { x: 9, y: 0 }] });
      colors.set('arrow', ctx.strokeStyle);
      for (const background of ['card', 'desk', 'selected']) check('arrow', background, 3);
    }
  });
}
