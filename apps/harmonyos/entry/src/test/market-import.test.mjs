import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { isValidMcpServerName, parseExternalSkillsFromMarketSkills } from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const { marketplaceStrings } = load('theme/MarketplaceStrings.ets');
const { MarketplaceImportAllSheet } = load('components/MarketplaceAddSheets.ets', {
  ...load('components/McpImportSheet.ets', { isValidMcpServerName }),
  marketplaceStrings, isValidMcpServerName, yuyuUiCopy, scaledFont: n => n, MONO_FONT_FAMILY: 'monospace',
});

function sheet(names, { mcp = false, language = 'zh-CN', answer, own } = {}) {
  const calls = [], notices = [];
  let closed = 0, refreshed = 0;
  const store = {
    hostWriteGuard: () => () => true,
    showToast: text => notices.push(text),
    importMcp: async (host, entries) => calls.push([host, entries[0].name, 'mcp']),
    importExternalSkill: async (host, path, agents, strategy) => {
      assert.equal(agents, 'all');
      calls.push([host, path, strategy]);
      if (answer) return answer(path, strategy);
      return strategy === 'check' && path.startsWith('/copy')
        ? { status: 'conflict', existing: { name: 'Edited' + path } } : { status: 'imported' };
    },
  };
  const page = open(MarketplaceImportAllSheet, {
    store, hostId: 'a', hostName: 'Mac', palette: {}, strings: { language },
    mcpRows: mcp ? [{ id: 'tool', name: 'tool', sources: [{ id: 's', agentId: 'agent' }], existing: [], spec: { type: 'http' } }] : [],
    externalSkills: parseExternalSkillsFromMarketSkills({
      own: own ?? names.map(name => ({ name, path: '/' + name, agentId: 'agent', description: '' })),
    }),
    onImported: () => refreshed++, onClose: () => closed++,
  });
  const press = label => {
    const control = controls(page).find(item => item.label === label);
    assert.ok(control, label + ' in ' + textOn(page));
    control.press();
  };
  return { page, calls, notices, press, events: () => [refreshed, closed] };
}

test('agent import excludes bundled skills and accepts standalone skills from older computers', async () => {
  const { page, calls, notices } = sheet([], { own: [
    { name: 'notes', path: '/plugins/notes/SKILL.md', agentId: 'codex', plugin: 'board' },
    { name: 'draft', path: '/draft', agentId: 'codex', plugin: null },
    { name: 'legacy', path: '/legacy', agentId: 'codex' },
  ] });
  assert.doesNotMatch(textOn(page), /notes/);
  await page.submitImportAll();
  assert.deepEqual(calls, [['a', '/draft', 'check'], ['a', '/legacy', 'check']]);
  assert.deepEqual(notices, ['已导入 2 项到鱼鱼 Code']);
});

test('skill import checks each name and starts every conflict on Skip', async () => {
  const { page, calls, notices, press, events } = sheet(['fresh', 'copyA', 'copyB', 'copyC', 'last']);
  const pending = page.submitImportAll();
  await settle();
  assert.deepEqual(calls, [['a', '/fresh', 'check'], ['a', '/copyA', 'check']]);
  assert.ok(textOn(page).includes('Edited/copyA'));
  press('替换');
  press('继续');
  await settle();
  assert.ok(textOn(page).includes('Edited/copyB'));
  press('继续');
  await settle();
  assert.ok(textOn(page).includes('Edited/copyC'));
  press('两份都留');
  press('继续');
  await pending;
  assert.deepEqual(calls.slice(2), [
    ['a', '/copyA', 'replace'], ['a', '/copyB', 'check'], ['a', '/copyC', 'check'],
    ['a', '/copyC', 'rename'], ['a', '/last', 'check'],
  ]);
  assert.deepEqual(notices, ['已导入 4 项到鱼鱼 Code']);
  assert.deepEqual(events(), [1, 1]);
});

test('canceling at a conflict reports completed imports and leaves the remaining skills alone', async () => {
  const { page, calls, notices, press, events } = sheet(['fresh', 'copy', 'last'], { mcp: true });
  const pending = page.submitImportAll();
  await settle();
  press('取消');
  await pending;
  assert.deepEqual(calls, [['a', 'tool', 'mcp'], ['a', '/fresh', 'check'], ['a', '/copy', 'check']]);
  assert.deepEqual(notices, ['已导入 2 项到鱼鱼 Code']);
  assert.deepEqual(events(), [1, 1]);
});

test('closing during a check counts its reply but sends no further imports', async () => {
  const reply = Promise.withResolvers();
  const { page, calls, notices, press, events } = sheet(['first', 'last'], { answer: () => reply.promise });
  const pending = page.submitImportAll();
  press('close');
  page.aboutToDisappear?.();
  reply.resolve({ status: 'imported' });
  await pending;
  assert.deepEqual(calls, [['a', '/first', 'check']]);
  assert.deepEqual(notices, ['已导入 1 项到鱼鱼 Code']);
  assert.deepEqual(events(), [1, 1]);
});

test('import never applies a conflict decision to a different connection', async () => {
  let current = true;
  const { page, calls, press } = sheet(['copy', 'last'], { language: 'en' });
  page.store.hostWriteGuard = () => () => current;
  const pending = page.submitImportAll();
  await settle();
  press('Replace');
  current = false;
  press('Continue');
  await pending;
  assert.deepEqual(calls, [['a', '/copy', 'check']]);
});

test('an unconfirmed import never counts as a success', async () => {
  const { page, calls, notices, events } = sheet(['first', 'last'], { answer: () => null });
  await page.submitImportAll();
  assert.deepEqual(calls, [['a', '/first', 'check']]);
  assert.ok(page.errorText);
  assert.deepEqual(notices, []);
  assert.deepEqual(events(), [0, 0]);
});

test('retrying after a failure only imports the remaining selections', async () => {
  let failed = false;
  const { page, calls, notices, events } = sheet(['fresh', 'retry'], { mcp: true, answer: path => {
    if (!failed && path === '/retry') {
      failed = true;
      throw new Error('offline');
    }
    return { status: 'imported' };
  } });
  await page.submitImportAll();
  assert.equal(page.errorText, yuyuUiCopy('zh-CN').importFailed);
  assert.deepEqual(events(), [1, 0]);
  await page.submitImportAll();
  assert.deepEqual(calls, [
    ['a', 'tool', 'mcp'], ['a', '/fresh', 'check'], ['a', '/retry', 'check'], ['a', '/retry', 'check'],
  ]);
  assert.deepEqual(notices, ['已导入 2 项到鱼鱼 Code', '已导入 1 项到鱼鱼 Code']);
  assert.deepEqual(events(), [2, 1]);
});

test('dismissing the sheet never confirms the highlighted replacement', async () => {
  const { page, calls, notices, press } = sheet(['copy', 'last']);
  const pending = page.submitImportAll();
  await settle();
  press('替换');
  page.aboutToDisappear();
  await pending;
  assert.deepEqual(calls, [['a', '/copy', 'check']]);
  assert.deepEqual(notices, ['已导入 0 项到鱼鱼 Code']);
});
