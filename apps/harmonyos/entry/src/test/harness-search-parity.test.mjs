import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { harnessSearchAliases, matchesHarnessSearch } from '../../../yuyu_kit/src/main/ets/model/HarnessSearch.ts';
import {
  filterPresetsByCategory,
  matchesProviderPresetQuery,
  parseProviderPresets,
} from '../main/ets/state/ProvidersProtocol.ts';

function readRepo(relPath) {
  return readFileSync(new URL(`../../../../../${relPath}`, import.meta.url), 'utf8');
}

function parseDesktopAliases(source) {
  const block = source.match(/const HARNESS_SEARCH_ALIASES[\s\S]*?=\s*\{([\s\S]*?)\n\}/)?.[1];
  assert.ok(block, 'desktop HARNESS_SEARCH_ALIASES block must exist');
  const map = {};
  for (const match of block.matchAll(/^\s*['"]?([a-z0-9-]+)['"]?\s*:\s*\[([^\]]*)\]/gm)) {
    map[match[1]] = [...match[2].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
  }
  return map;
}

function parseSwiftAliases(source) {
  const block = source.match(/public static let aliases:\s*\[String:\s*\[String\]\]\s*=\s*\[([\s\S]*?)\n  \]/)?.[1];
  assert.ok(block, 'iOS HarnessSearch.aliases block must exist');
  const map = {};
  for (const match of block.matchAll(/^\s*"([a-z0-9-]+)"\s*:\s*\[([^\]]*)\]/gm)) {
    map[match[1]] = [...match[2].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  }
  return map;
}

function parseKotlinAliases(source) {
  const block = source.match(/val aliases:\s*Map<String,\s*List<String>>\s*=\s*mapOf\(([\s\S]*?)\n    \)/)?.[1];
  assert.ok(block, 'Android HarnessSearch.aliases block must exist');
  const map = {};
  for (const match of block.matchAll(/^\s*"([a-z0-9-]+)"\s+to\s+listOf\(([^)]*)\)/gm)) {
    map[match[1]] = [...match[2].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  }
  return map;
}

function parseHarmonyAliases(source) {
  const block = source.match(/export const HARNESS_SEARCH_ALIASES[\s\S]*?=\s*\{([\s\S]*?)\n\};/)?.[1];
  assert.ok(block, 'HarmonyOS HARNESS_SEARCH_ALIASES block must exist');
  const map = {};
  for (const match of block.matchAll(/^\s*['"]?([a-z0-9-]+)['"]?\s*:\s*\[([^\]]*)\]/gm)) {
    map[match[1]] = [...match[2].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
  }
  return map;
}

test('mobile harness search alias tables match desktop src/shared/harness-list.ts', () => {
  const desktop = parseDesktopAliases(readRepo('src/shared/harness-list.ts'));
  assert.ok(Object.keys(desktop).length > 0, 'desktop alias table should not be empty');

  const ios = parseSwiftAliases(readRepo('apps/ios/Packages/YuyuKit/Sources/YuyuKit/HarnessSearch.swift'));
  const android = parseKotlinAliases(readRepo('apps/android/yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/model/HarnessSearch.kt'));
  const harmony = parseHarmonyAliases(readRepo('apps/harmonyos/yuyu_kit/src/main/ets/model/HarnessSearch.ts'));

  assert.deepEqual(ios, desktop, 'iOS HarnessSearch.aliases drifted from desktop HARNESS_SEARCH_ALIASES');
  assert.deepEqual(android, desktop, 'Android HarnessSearch.aliases drifted from desktop HARNESS_SEARCH_ALIASES');
  assert.deepEqual(harmony, desktop, 'HarmonyOS HARNESS_SEARCH_ALIASES drifted from desktop HARNESS_SEARCH_ALIASES');
});

test('HarmonyOS harness search matches Doubao and TRAE by Chinese and vendor aliases', () => {
  assert.equal(harnessSearchAliases('doubao').includes('豆包'), true);
  assert.equal(harnessSearchAliases('trae').includes('豆包'), true);

  for (const q of ['豆包', 'doubao', 'Doubao', '字节', 'ByteDance']) {
    assert.equal(matchesHarnessSearch('doubao', 'Doubao CLI', q), true, `doubao should match ${q}`);
    assert.equal(matchesHarnessSearch('doubao~work', 'Doubao Work', q), true, `doubao~work should match ${q}`);
    assert.equal(matchesHarnessSearch('trae', 'TRAE CLI', q), true, `trae should match ${q}`);
    assert.equal(matchesHarnessSearch('trae~work', 'TRAE Work', q), true, `trae~work should match ${q}`);
    assert.equal(matchesHarnessSearch('claude-code', 'Claude Code', q), false, `claude-code should not match ${q}`);
  }
});

test('HarmonyOS provider preset parsing and search match modelKeywords such as 豆包', () => {
  const presets = parseProviderPresets({
    presets: [
      {
        id: 'volcengine-ark',
        name: 'Volcengine Ark',
        zhName: '火山方舟',
        category: 'official',
        modelKeywords: ['doubao', '豆包', 'seed', 'deepseek', 'ark', 'bytedance', '字节'],
        endpoints: { chat: 'https://ark.cn-beijing.volces.com/api/v3' },
        models: [{ id: 'doubao-seed-2-0-code-preview-260215', name: 'Doubao-Seed-2.0-Code' }],
      },
      {
        id: 'volcengine-ark-coding',
        name: 'Ark Coding Plan',
        zhName: '方舟 Coding Plan',
        category: 'official',
        modelKeywords: ['doubao', '豆包', 'seed', 'volcengine', 'bytedance', '字节', 'coding'],
        endpoints: { chat: 'https://ark.cn-beijing.volces.com/api/coding/v3' },
        models: [],
      },
      {
        id: 'deepseek',
        name: 'DeepSeek',
        category: 'official',
        modelKeywords: ['deepseek', 'v4'],
        endpoints: { chat: 'https://api.deepseek.com/v1' },
        models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      },
    ],
  });

  assert.equal(presets[0].modelKeywords?.includes('豆包'), true);
  assert.equal(presets[1].modelKeywords?.includes('豆包'), true);

  for (const q of ['豆包', 'doubao', '字节']) {
    const hits = filterPresetsByCategory(presets, 'builtin', q).map((p) => p.id);
    assert.deepEqual(hits, ['volcengine-ark', 'volcengine-ark-coding'], `expected Ark presets for query ${q}`);
  }
  assert.equal(matchesProviderPresetQuery(presets[0], '火山方舟'), true);
  assert.equal(matchesProviderPresetQuery(presets[2], '豆包'), false);
});

test('HarmonyOS agent and provider search screens wire alias and keyword matching', () => {
  const modelMenu = readRepo('apps/harmonyos/entry/src/main/ets/components/ModelMenuCard.ets');
  const newSession = readRepo('apps/harmonyos/entry/src/main/ets/components/NewSessionBlocks.ets');
  const providersPage = readRepo('apps/harmonyos/entry/src/main/ets/pages/ModelProvidersPage.ets');

  assert.match(modelMenu, /matchesHarnessSearch/);
  assert.match(newSession, /matchesHarnessSearch/);
  assert.match(providersPage, /wizardPresetQuery/);
  assert.match(providersPage, /filterPresetsByCategory\(this\.presets,\s*cat,\s*this\.wizardPresetQuery\)/);
});
