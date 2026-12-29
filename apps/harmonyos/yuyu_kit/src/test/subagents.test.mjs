import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SubSessionIndex,
  allSubagentsOf,
  modelLine,
  orderSubagentsForList,
  parseSubagentModel,
  resolveSubagentEffortName,
  runningSubagentCountOf,
  subagentRanModel,
} from '../main/ets/index.ts';

const provider = (id, name, models, url = `https://${id}.example.com/v1`) => ({
  id, name, category: 'custom', enabled: true, hasKey: true, endpoints: { openaiChat: url },
  models: models.map((model) => ({ enabled: true, ...model })),
});

const sampleMenu = () => {
  const magpie = provider('p1', 'Magpie', [
    { id: 'opencode/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
    { id: 'workbuddy/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
    { id: 'vendor/model-high', name: 'Model High' },
  ]);
  return {
    choices: [
      { value: 'default', name: 'Default', modelId: 'claude-opus-5-6[1m]', shownAs: 'opus' },
      { value: 'opus', name: 'Opus 5.6' },
      { value: 'haiku', name: 'Haiku 5.5', modelId: 'claude-haiku-5-5' },
      { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    ],
    efforts: [
      { value: 'low', name: 'Thinking: low' },
      { value: 'high', name: 'High' },
      { value: 'max', name: 'Maximum' },
    ],
    providerId: 'p1',
    providers: [magpie],
    account: { kind: 'account', label: 'Claude Max' },
  };
};

test('reads subagent.model and subagent.effort, and treats missing or blank fields as absent', () => {
  assert.deepEqual(parseSubagentModel({ model: 'claude-haiku-5-5', effort: 'high' }), {
    model: 'claude-haiku-5-5', effort: 'high', fromSwarm: false,
  });
  // Older hosts omit effort, much older ones omit model too.
  assert.deepEqual(parseSubagentModel({ model: 'claude-haiku-5-5' }), {
    model: 'claude-haiku-5-5', effort: null, fromSwarm: false,
  });
  assert.deepEqual(parseSubagentModel({}), { model: null, effort: null, fromSwarm: false });
  assert.deepEqual(parseSubagentModel({ model: '   ', effort: '' }), {
    model: null, effort: null, fromSwarm: false,
  });
  assert.deepEqual(parseSubagentModel(undefined), { model: null, effort: null, fromSwarm: false });
});

test('splits Pi parenthetical effort only for known levels and when effort is not reported separately', () => {
  assert.deepEqual(parseSubagentModel({ model: 'openai/gpt-5.5 (medium)' }), {
    model: 'openai/gpt-5.5', effort: 'medium', fromSwarm: false,
  });
  for (const level of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    const parsed = parseSubagentModel({ model: `provider/model (${level})` });
    assert.equal(parsed.model, 'provider/model');
    assert.equal(parsed.effort, level);
  }
  // A model's own name can end in parentheses, or contain spaces, or carry an explicit effort.
  assert.deepEqual(parseSubagentModel({ model: 'local/qwen (preview)' }), {
    model: 'local/qwen (preview)', effort: null, fromSwarm: false,
  });
  assert.deepEqual(parseSubagentModel({ model: 'my model (high)' }), {
    model: 'my model (high)', effort: null, fromSwarm: false,
  });
  assert.deepEqual(parseSubagentModel({ model: 'a/b (high)', effort: 'low' }), {
    model: 'a/b (high)', effort: 'low', fromSwarm: false,
  });
});

test('names subagent model by parent menus and provider, and splits trailing -effort only behind known models', () => {
  const menu = sampleMenu();
  const resolve = (raw, over = {}) => {
    const res = subagentRanModel(raw, { ...menu, ...over });
    return res === null ? null : [modelLine(res.words), res.effort];
  };

  // Date & context suffix canonicalization + default shownAs alias.
  assert.deepEqual(resolve({ model: 'claude-haiku-5-5-20261001', effort: 'max' }), ['Haiku 5.5', 'Maximum']);
  assert.deepEqual(resolve({ model: 'claude-opus-5-6', effort: 'xhigh' }), ['Opus 5.6', 'Xhigh']);
  assert.deepEqual(resolve({ model: 'claude-haiku-5-5', effort: 'low' }), ['Haiku 5.5', 'Low']);
  assert.deepEqual(resolve({ model: 'claude-haiku-5-5' }), ['Haiku 5.5', '']);
  assert.equal(resolve({ effort: 'high' }), null);

  // Two upstreams of one provider.
  assert.deepEqual(resolve({ model: 'opencode/deepseek-v4.1-flash', effort: 'high' }), [
    'Magpie · opencode · DeepSeek V4.1 Flash', 'High',
  ]);
  assert.deepEqual(resolve({ model: 'workbuddy/deepseek-v4.1-flash', effort: 'medium' }), [
    'Magpie · workbuddy · DeepSeek V4.1 Flash', 'Medium',
  ]);

  // Trailing -effort counts only behind a known model (parent options or provider).
  assert.deepEqual(resolve({ model: 'claude-haiku-5-5-max' }), ['Haiku 5.5', 'Maximum']);
  assert.deepEqual(resolve({ model: 'opencode/deepseek-v4.1-flash-high' }), [
    'Magpie · opencode · DeepSeek V4.1 Flash', 'High',
  ]);
  assert.deepEqual(resolve({ swarmMemberModel: 'gemini-4-neon-xhigh' }), ['Gemini 4 Neon', 'Xhigh']);

  // A known model whose own ID ends in -high keeps its whole ID without splitting.
  assert.deepEqual(resolve({ model: 'vendor/model-high' }), ['Magpie · vendor · Model High', '']);
  // An unknown model ending in -high keeps its whole ID without splitting.
  assert.deepEqual(resolve({ model: 'other/model-high' }), ['other/model-high', '']);
  // Unknown model in Pi parenthesis form still splits the parenthetical effort.
  assert.deepEqual(resolve({ model: 'openai/gpt-5.5 (medium)' }), ['openai/gpt-5.5', 'Medium']);
  assert.equal(resolveSubagentEffortName('xhigh', menu.efforts), 'Xhigh');
});

const mkSession = (id, over = {}) => ({
  id,
  hostId: 'h1',
  hostName: 'Mac',
  title: id,
  projectName: 'app',
  projectPath: '/tmp/app',
  agentId: 'claude-code',
  agentName: 'Claude Code',
  model: '',
  effort: 'medium',
  permissionMode: 'default',
  phase: 'running',
  status: 'running',
  pendingRequestCount: 0,
  contextPercent: 0,
  createdAt: 100,
  updatedAt: 100,
  unread: false,
  origin: 'subagent',
  ...over,
});

test('SubSessionIndex counts running, starting, waiting and nested sub-agents while excluding archived and user sub-sessions', () => {
  const main = mkSession('main', { origin: 'user', status: 'ready', phase: 'idle' });
  const a = mkSession('a', { parentId: 'main', status: 'closed', phase: 'idle', createdAt: 10 });
  const a1 = mkSession('a1', { parentId: 'a', status: 'running', phase: 'running', createdAt: 20 });
  const a2 = mkSession('a2', { parentId: 'a1', status: 'starting', phase: 'running', createdAt: 30 });
  const b = mkSession('b', { parentId: 'main', status: 'awaiting_permission', phase: 'needs_you', pendingRequestCount: 1, createdAt: 40 });
  const archived = mkSession('gone', { parentId: 'main', archivedAt: 500, createdAt: 50 });
  const underArchived = mkSession('gone-child', { parentId: 'gone', createdAt: 60 });
  const userChild = mkSession('child', { parentId: 'main', origin: 'user', status: 'running', phase: 'running', createdAt: 70 });
  const underUserChild = mkSession('c', { parentId: 'child', status: 'running', phase: 'running', createdAt: 80 });

  const all = [main, a, a1, a2, b, archived, underArchived, userChild, underUserChild];
  const index = new SubSessionIndex(all);

  assert.deepEqual(index.allSubagents('main').map((s) => s.id), ['a', 'a1', 'a2', 'b']);
  assert.deepEqual(allSubagentsOf('main', all).map((s) => s.id), ['a', 'a1', 'a2', 'b']);
  assert.equal(index.runningSubagentCount('main', main), 3);
  assert.equal(runningSubagentCountOf('main', all, main), 3);
  // The user sub-session owns its own sub-agent count.
  assert.equal(index.runningSubagentCount('child', userChild), 1);

  // When the host reports more sub-agents still running than are listed, that count wins.
  const ahead = mkSession('ahead', { origin: 'user', status: 'ready', phase: 'idle', stillRunningSubagents: 2 });
  assert.equal(new SubSessionIndex([ahead]).runningSubagentCount('ahead', ahead), 2);
  const aheadWithThree = mkSession('main', { origin: 'user', status: 'ready', phase: 'idle', stillRunningSubagents: 2 });
  assert.equal(index.runningSubagentCount('main', aheadWithThree), 3);
});

test('orderSubagentsForList puts waiting first, then latest started running, then latest updated finished', () => {
  const olderRun = mkSession('r-old', { status: 'running', phase: 'running', createdAt: 100, updatedAt: 500 });
  const newerRun = mkSession('r-new', { status: 'running', phase: 'running', createdAt: 300, updatedAt: 400 });
  const olderWait = mkSession('w-old', { status: 'awaiting_permission', phase: 'needs_you', pendingRequestCount: 1, createdAt: 150, updatedAt: 600 });
  const newerWait = mkSession('w-new', { status: 'awaiting_permission', phase: 'needs_you', pendingRequestCount: 1, createdAt: 250, updatedAt: 550 });
  const olderDone = mkSession('d-old', { status: 'ready', phase: 'idle', createdAt: 50, updatedAt: 200 });
  const newerFailed = mkSession('d-fail', { status: 'failed', phase: 'error', createdAt: 80, updatedAt: 700 });
  const archived = mkSession('arch', { status: 'running', phase: 'running', archivedAt: 900, createdAt: 999 });

  const input = [olderDone, olderRun, olderWait, newerFailed, newerRun, newerWait, archived];
  assert.deepEqual(orderSubagentsForList(input, false).map((s) => s.id), ['w-new', 'w-old', 'r-new', 'r-old']);
  assert.deepEqual(orderSubagentsForList(input, true).map((s) => s.id), [
    'w-new', 'w-old', 'r-new', 'r-old', 'd-fail', 'd-old',
  ]);
});
