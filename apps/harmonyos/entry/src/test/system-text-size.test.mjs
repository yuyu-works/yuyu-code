import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const root = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const type = await import(`data:text/javascript,${encodeURIComponent(
  stripTypeScriptTypes(read('entry/src/main/ets/theme/Typography.ets')))}`);

test('the app asks for the text size of the system, up to the size its pages are laid out for', () => {
  const profile = /"configuration":\s*"\$profile:(\w+)"/.exec(read('AppScope/app.json5'));
  assert.ok(profile, 'app.json5 names no configuration');
  const { configuration } = JSON.parse(read(`AppScope/resources/base/profile/${profile[1]}.json`));
  assert.equal(configuration.fontSizeScale, 'followSystem');
  assert.equal(Number(configuration.fontSizeMaxScale), type.MAX_SYSTEM_FONT_SCALE);
  assert.ok(type.MAX_SYSTEM_FONT_SCALE <= Math.max(...type.TEXT_SCALE_STEPS));
});

test('the scale counted with is the one the text is drawn at', () => {
  assert.equal(type.followedFontScale(0.85), 0.85);
  assert.equal(type.followedFontScale(1.15), 1.15);
  assert.equal(type.followedFontScale(2), 1.3);
  assert.equal(type.followedFontScale(0), 1);
  assert.match(read('entry/src/main/ets/entryability/EntryAbility.ets'),
    /const scale = followedFontScale\(config\.fontSizeScale \?\? 1\);\s+setSystemFontScale\(scale\);/);
});

test('a size picked in the app stays the same when the system asks for more than the app follows', () => {
  type.setTextSizePinned(true);
  type.setSystemFontScale(type.followedFontScale(2));
  assert.ok(Math.abs(type.scaledFont(16, 2) * type.MAX_SYSTEM_FONT_SCALE - 16) < 0.1);
  type.setTextSizePinned(false);
  assert.equal(type.scaledFont(16, 2), 16);
  assert.equal(type.systemScaleStepIndex(), type.TEXT_SCALE_STEPS.length - 1);
});

test('the slider follows the size of the system while Appearance is open', () => {
  const page = read('entry/src/main/ets/pages/SettingsPage.ets');
  assert.match(page, /@StorageLink\(SYSTEM_FONT_SCALE_KEY\) @Watch\('placeSlider'\) systemFontScale/);
  const body = /  placeSlider\(\): void \{\n([\s\S]*?)\n  \}/.exec(page)[1];
  const place = new Function('systemScaleStepIndex', body);
  const shown = { store: { textSizeFollowsSystem: true, textSizeIndex: 4 }, systemFontScale: 1.3 };
  place.call(shown, type.systemScaleStepIndex);
  assert.equal(shown.sliderPos, type.TEXT_SCALE_STEPS.length - 1);
  shown.systemFontScale = 0.85;
  place.call(shown, type.systemScaleStepIndex);
  assert.equal(shown.sliderPos, type.systemScaleStepIndex(0.85));
  shown.store.textSizeFollowsSystem = false;
  place.call(shown, type.systemScaleStepIndex);
  assert.equal(shown.sliderPos, 4);
});
