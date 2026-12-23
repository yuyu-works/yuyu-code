// The reading serif reaches Chinese text, and the font a person picked comes before the theme's.

import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './ets-page.mjs';

const type = () => load('theme/Typography.ets', { AppStorage: { setOrCreate() {}, get() {} } });

test('the reading serif starts with the bundled one and goes on to serifs with Chinese', () => {
  const families = type().readingFontFamily('serif').split(',').map((name) => name.trim());
  assert.equal(families[0], 'Frost UI Serif');
  assert.ok(families.includes('Noto Serif CJK SC'));
  assert.equal(families.at(-1), 'serif');
});

test('a picked reading font comes before the theme prose font, which fills in for none', () => {
  const fonts = type();
  fonts.applyThemeFontFamilies('', 'Theme Prose', '', '');
  assert.equal(fonts.themeProseFontFamily('serif'), fonts.readingFontFamily('serif'));
  assert.equal(fonts.themeProseFontFamily('mono'), 'JetBrains Mono');
  assert.equal(fonts.themeProseFontFamily('system'), 'Theme Prose');
});
