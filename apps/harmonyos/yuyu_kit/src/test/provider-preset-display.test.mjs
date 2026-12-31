import assert from 'node:assert/strict';
import test from 'node:test';

import {
  consoleInText,
  presetConsoleName,
  presetDescription,
  presetDisplayName,
} from '../main/ets/index.ts';
import {
  matchesProviderPresetQuery,
  parseHostModelProvider,
  parseProviderPreset,
} from '../../../entry/src/main/ets/state/ProvidersProtocol.ts';

test('Provider presets follow the app language and retain both search names', () => {
  const preset = parseProviderPreset({
    id: 'yuyu',
    name: 'YUYU.API',
    zhName: '鱼鱼API',
    description: 'Dual-route',
    zhDescription: '双线加速',
    consoleName: 'YUYU.API Dashboard',
    zhConsoleName: '鱼鱼控制台',
    icon: 'yuyu',
  });
  assert.equal(preset.icon, 'yuyu');
  assert.equal(presetDisplayName(preset, 'zh-CN'), '鱼鱼API');
  assert.equal(presetDescription(preset, 'zh-CN'), '双线加速');
  assert.equal(presetConsoleName(preset, 'zh-CN'), '鱼鱼控制台');
  assert.equal(presetDisplayName(preset, 'en'), 'YUYU.API');
  assert.equal(presetDescription(preset, 'en'), 'Dual-route');
  assert.equal(presetConsoleName(preset, 'en'), 'YUYU.API Dashboard');
  for (const query of ['yuyu.api', '鱼鱼', 'dual-route', '双线']) {
    assert.ok(matchesProviderPresetQuery(preset, query));
  }
  const saved = parseHostModelProvider({ id: 'saved', name: 'YUYU.API', icon: 'yuyu', presetId: 'yuyu' });
  assert.equal(saved.name, 'YUYU.API');
  assert.equal(saved.icon, 'yuyu');
  assert.equal(saved.presetId, 'yuyu');
});

test('Missing and empty translations use the desktop fallback order', () => {
  const preset = parseProviderPreset({ id: 'a', name: 'A', description: 'English', consoleName: 'Console' });
  assert.equal(presetDisplayName(preset, 'zh-CN'), 'A');
  assert.equal(presetDescription(preset, 'zh-CN'), 'English');
  assert.equal(presetConsoleName(preset, 'zh-CN'), 'A');
  assert.equal(presetConsoleName({ ...preset, zhName: '甲', zhConsoleName: '' }, 'zh-CN'), '甲');
  const empty = { ...preset, zhName: '', zhDescription: '', consoleName: '', zhConsoleName: '' };
  assert.equal(presetDisplayName(empty, 'zh-CN'), 'A');
  assert.equal(presetDescription(empty, 'zh-CN'), 'English');
  assert.equal(presetConsoleName(empty, 'zh-CN'), 'A');
  assert.equal(presetConsoleName(empty, 'en'), 'A');
  assert.equal(presetDescription({ ...empty, description: undefined }, 'zh-CN'), undefined);
});

test('Only Latin letters and digits at the edges get spaces in Chinese sentences', () => {
  assert.equal(consoleInText('鱼鱼API', 'zh-CN'), '鱼鱼API ');
  assert.equal(consoleInText('3号', 'zh-CN'), ' 3号');
  assert.equal(consoleInText('AI2', 'zh-CN'), ' AI2 ');
  assert.equal(consoleInText('AI2', 'en'), 'AI2');
  assert.equal(consoleInText('鱼鱼', 'zh-CN'), '鱼鱼');
  assert.equal(consoleInText('', 'zh-CN'), '');
});
