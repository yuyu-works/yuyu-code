import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { displayYuyuToolTitle } from '../../../yuyu_kit/src/main/ets/yuyu/YuyuBrand.ts';
import { formatContextListItem } from '../main/ets/state/SessionInfoModel.ts';

test('displayYuyuToolTitle formats built-in kettu MCP tools and preserves third-party tools', () => {
  assert.equal(displayYuyuToolTitle('mcp__kettu__read_kettu_guide', true), '鱼鱼 Code：read_guide');
  assert.equal(displayYuyuToolTitle('mcp__kettu__read_kettu_guide', false), 'Yuyu Code: read_guide');
  assert.equal(displayYuyuToolTitle('mcp__kettu__call_kettu_tool', true), '鱼鱼 Code：call_tool');
  assert.equal(displayYuyuToolTitle('mcp__kettu__call_kettu_tool', false), 'Yuyu Code: call_tool');
  assert.equal(displayYuyuToolTitle('mcp__kettu__list_sessions', true), '鱼鱼 Code：list_sessions');
  assert.equal(displayYuyuToolTitle('mcp__kettu__list_sessions', false), 'Yuyu Code: list_sessions');
  assert.equal(displayYuyuToolTitle('mcp__github__list_issues', true), 'mcp__github__list_issues');
  assert.equal(displayYuyuToolTitle('mcp__github__list_issues', false), 'mcp__github__list_issues');
});

test('formatContextListItem rewrites built-in MCP tool rows and drops redundant kettu server detail', () => {
  const guide = { name: 'mcp__kettu__read_kettu_guide', detail: 'kettu', tokens: '~310' };
  assert.deepEqual(formatContextListItem(guide, 'MCP Tools', 'zh-CN'), {
    name: '鱼鱼 Code：read_guide',
    detail: undefined,
  });
  assert.deepEqual(formatContextListItem(guide, 'MCP Tools', 'en'), {
    name: 'Yuyu Code: read_guide',
    detail: undefined,
  });

  const external = { name: 'mcp__github__list_issues', detail: 'github', tokens: '~120' };
  assert.deepEqual(formatContextListItem(external, 'MCP Tools', 'zh-CN'), {
    name: 'mcp__github__list_issues',
    detail: 'github',
  });
  assert.deepEqual(formatContextListItem(external, 'MCP Tools', 'en'), {
    name: 'mcp__github__list_issues',
    detail: 'github',
  });

  const skill = { name: 'review-pr', detail: 'syncedSkills', tokens: '~90' };
  assert.deepEqual(formatContextListItem(skill, 'Skills', 'en'), {
    name: 'review-pr',
    detail: undefined,
  });
});

test('ContextSheet renders context breakdown list items through formatContextListItem', () => {
  const source = readFileSync(new URL('../main/ets/components/ContextSheet.ets', import.meta.url), 'utf8');
  assert.match(source, /formatContextListItem/);
  assert.doesNotMatch(source, /Text\(item\.name\)/);
  assert.doesNotMatch(source, /Text\(item\.detail\)/);
});
