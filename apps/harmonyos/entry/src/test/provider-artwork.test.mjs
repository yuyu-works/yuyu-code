import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const { presets } = JSON.parse(read('src/agent-host/providers/presets.json'));
const ios = 'apps/ios/YuyuCode';
const android = 'apps/android/app/src/main';
const harmony = 'apps/harmonyos/entry/src/main';

function checkLayer(name) {
  const set = `${ios}/Resources/Assets.xcassets/${name}.imageset`;
  assert.equal(JSON.parse(read(set + '/Contents.json')).images[0].filename, name + '.png');
  const png = read(`${set}/${name}.png`);
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.deepEqual(read(`${android}/res/drawable-nodpi/${name}.png`), png);
  assert.deepEqual(read(`${harmony}/resources/base/media/${name}.png`), png);
}

test('every provider preset has matching artwork on all three mobile clients', () => {
  const mappings = [
    read(ios + '/Theme/ProviderArtwork.swift'),
    read(android + '/kotlin/com/anzhiyu/yuyucode/android/theme/ProviderArtwork.kt'),
    read(harmony + '/ets/theme/ProviderArtwork.ets'),
  ].map(file => file.toString());
  for (const { id, icon } of presets) {
    if (id === 'cliproxy') {
      assert.equal(icon, 'cliproxy'); // The native computer symbol.
      continue;
    }
    const name = 'provider_' + icon;
    for (const mapping of mappings) {
      // Each generated switch groups all aliases before its resource reference.
      for (const key of [id, icon]) {
        const start = mapping.indexOf(`"${key}"`);
        assert.ok(start >= 0, key);
        assert.equal(mapping.slice(start).match(/provider_\w+/)?.[0], name, key);
      }
    }
    checkLayer(name);
    if (mappings.some(mapping => mapping.includes(name + '_accent'))) {
      assert.ok(mappings.every(mapping => mapping.includes(name + '_accent')), icon);
      checkLayer(name + '_accent');
    }
  }
});
