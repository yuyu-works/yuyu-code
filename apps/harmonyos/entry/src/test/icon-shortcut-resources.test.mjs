import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseIconShortcut } from '../../../yuyu_kit/src/main/ets/model/ExternalNavigationPlan.ts';

const read = path => readFileSync(new URL('../main/' + path, import.meta.url), 'utf8');
const json = path => JSON.parse(read(path));

test('the launcher lists four localized, navigation-only shortcuts to the entry ability in order', () => {
  const { module } = json('module.json5');
  const { app } = json('../../../AppScope/app.json5');
  const entry = module.abilities.find(ability => ability.name === 'EntryAbility');
  const config = entry.metadata?.find(item => item.name === 'ohos.ability.shortcuts');
  assert.equal(config?.resource, '$profile:shortcuts_config');
  const { shortcuts } = json('resources/base/profile/shortcuts_config.json');
  const destinations = ['new_session', 'overview', 'usage', 'scan_pair'];
  assert.equal(shortcuts.length, destinations.length);
  assert.equal(new Set(shortcuts.map(item => item.shortcutId)).size, shortcuts.length);
  assert.equal(new Set(shortcuts.map(item => item.icon)).size, shortcuts.length);
  for (const [index, item] of shortcuts.entries()) {
    assert.ok(item.shortcutId);
    assert.match(item.label, /^\$string:\w+$/);
    assert.match(item.icon, /^\$media:\w+$/);
    assert.deepEqual(item.wants, [{
      bundleName: app.bundleName, moduleName: module.name, abilityName: entry.name,
      parameters: { yuyuShortcut: destinations[index] },
    }]);
    assert.equal(parseIconShortcut(item.wants[0].parameters.yuyuShortcut)?.kind, destinations[index]);
    for (const theme of ['base', 'dark']) {
      const svg = read('resources/' + theme + '/media/' + item.icon.split(':')[1] + '.svg');
      assert.match(svg, /viewBox="0 0 24 24"/);
      assert.match(svg, /<path d="M/);
    }
  }
  for (const locale of ['base', 'en_US', 'zh_CN']) {
    const { string } = json('resources/' + locale + '/element/icon_shortcuts.json');
    const labels = new Map(string.map(item => ['$string:' + item.name, item.value]));
    assert.deepEqual(shortcuts.map(item => labels.get(item.label)), locale === 'zh_CN'
      ? ['新建会话', '等你处理的', '用量', '扫码配对']
      : ['New session', 'Needs you', 'Usage', 'Scan to pair']);
  }
});
