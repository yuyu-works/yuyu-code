import assert from 'node:assert/strict';
import test from 'node:test';

import {
  encodeProviderModelChoice,
  fitModelLine,
  gatewayName,
  modelLine,
  modelWords,
  originText,
  ranModel,
  readOwnModels,
  readProviderModels,
  resolveModelOrigins,
} from '../main/ets/index.ts';

const row = (sourceName, modelId, displayName, sourceId = sourceName, sourceHint = '') => ({
  key: `${sourceId}:${modelId}`, displayName, modelId, sourceId, sourceName, sourceHint,
});
const read = (items) => [...resolveModelOrigins(items).values()].map(originText);

const provider = (id, name, models, url = `https://${id}.example.com/v1`) => ({
  id, name, category: 'custom', enabled: true, hasKey: true, endpoints: { openaiChat: url },
  models: models.map((model) => ({ enabled: true, ...model })),
});

test('names the source and the upstream of every model of a gateway with several (#344)', () => {
  const items = [
    row('Magpie', 'opencode/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'),
    row('Magpie', 'workbuddy/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'),
    row('Magpie', 'workbuddy/minimax-m4', 'MiniMax-M4'),
    row('Magpie', 'auto', 'Auto'),
    row('DeepSeek', 'deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'),
  ];
  assert.deepEqual(read(items), [
    'Magpie · opencode', 'Magpie · workbuddy', 'Magpie · workbuddy', 'Magpie', 'DeepSeek',
  ]);
  // A model reads the same whichever others are listed.
  assert.deepEqual(read(items.slice(2)), ['Magpie · workbuddy', 'Magpie', 'DeepSeek']);
});

test('leaves out the upstream of a source with one', () => {
  assert.deepEqual(read([
    row('Fireworks', 'accounts/fireworks/models/glm-5', 'GLM-5'),
    row('Fireworks', 'accounts/fireworks/models/kimi-k3', 'Kimi K3'),
    row('Claude Ultra', 'claude-opus-5-6', 'Opus 5.6', ''),
    row('OpenRouter', 'openrouter/anthropic/claude-opus-5.6', 'Opus 5.6'),
    row('OpenRouter', 'openrouter/z-ai/glm-5', 'GLM-5'),
  ]), ['Fireworks', 'Fireworks', 'Claude Ultra', 'OpenRouter · anthropic', 'OpenRouter · z-ai']);
});

test('tells apart models of one name and one upstream or source', () => {
  assert.deepEqual(read([
    row('Magpie', 'qoder/m4-fast', 'MiniMax-M4'),
    row('Magpie', 'qoder/m4-pro', 'MiniMax-M4'),
    row('Magpie', 'wb/m4', 'MiniMax-M4'),
    row('Proxy', 'glm-5', 'GLM-5', 'p1', 'a.example.com'),
    row('proxy', 'glm-5', 'GLM-5', 'p2', 'b.example.com'),
    row('Relay', 'glm-5', 'GLM-5', 'r1', 'c.example.com'),
    row('Relay', 'glm-5', 'GLM-5', 'r2', 'c.example.com'),
  ]), [
    'Magpie · qoder/m4-fast', 'Magpie · qoder/m4-pro', 'Magpie · wb',
    'Proxy · a.example.com', 'proxy · b.example.com', 'Relay · r1', 'Relay · r2',
  ]);
});

const viaMagpie = [
  { value: 'default', name: 'Default (recommended)', description: 'Use the default model · $3/$15 per Mtok' },
  { value: 'opencode/deepseek-v4.1-flash[1m]', name: 'DeepSeek V4.1 Flash · opencode', description: 'via magpie' },
  { value: 'workbuddy/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash · workbuddy', description: 'Fast · via magpie' },
];

test('reads a gateway in the settings of the agent as a provider reads', () => {
  assert.equal(gatewayName(viaMagpie), 'Magpie');
  assert.equal(gatewayName([...viaMagpie, { value: 'x', name: 'X', description: 'via other' }]), '');
  const models = readOwnModels(viaMagpie, { kind: 'gateway', label: 'Gateway' }, 'Official');
  assert.deepEqual(models.map(({ title, sourceName, size, about }) => [title, sourceName, size, about]), [
    ['Default', 'Magpie', '', 'Use the default model'],
    ['DeepSeek V4.1 Flash', 'Magpie', '1M', 'opencode/deepseek-v4.1-flash[1m]'],
    ['DeepSeek V4.1 Flash', 'Magpie', '', 'workbuddy/deepseek-v4.1-flash · Fast'],
  ]);
  // A computer that does not name the account leaves the descriptions to tell.
  assert.equal(modelLine(modelWords('workbuddy/deepseek-v4.1-flash', viaMagpie, [])),
    'Magpie · workbuddy · DeepSeek V4.1 Flash');
});

test('takes the providers an agent is signed in to as the sources, and one account as none', () => {
  const several = [
    { value: 'anthropic/claude-opus-5-6', name: 'Anthropic/Claude Opus 5.6' },
    { value: 'openrouter/z-ai/glm-5', name: 'OpenRouter/GLM-5', group: 'OpenRouter' },
    { value: 'openrouter/anthropic/claude-opus-5-6', name: 'OpenRouter/Claude Opus 5.6', group: 'OpenRouter' },
  ];
  assert.deepEqual(several.map(({ value }) => modelLine(modelWords(value, several, []))), [
    'Anthropic · Claude Opus 5.6', 'OpenRouter · z-ai · GLM-5', 'OpenRouter · anthropic · Claude Opus 5.6',
  ]);
  const one = [{ value: 'opus[1m]', name: 'Opus 5.6 (1M context)', description: 'Best for hard work · $5/$25' }];
  assert.equal(modelLine(modelWords('opus[1m]', one, [], { kind: 'account', label: 'Claude Max' })),
    'Opus 5.6 (1M context)');
  const [model] = readOwnModels(one, { kind: 'account', label: 'Claude Max' }, 'Official');
  assert.deepEqual([model.title, model.sourceName, model.size, model.about],
    ['Opus 5.6', 'Claude Max', '1M context', 'Best for hard work']);
});

test('names a model of a provider kept by its value', () => {
  const magpie = provider('p1', 'Magpie', [
    { id: 'opencode/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000 },
    { id: 'workbuddy/minimax-m4', name: 'MiniMax-M4' },
    { id: 'qoder/glm-5', name: 'GLM-5', enabled: false },
  ]);
  const line = (id, model, providers) => modelLine(modelWords(encodeProviderModelChoice(id, model), [], providers));
  assert.equal(line('p1', 'opencode/deepseek-v4.1-flash', [magpie]), 'Magpie · opencode · DeepSeek V4.1 Flash');
  // One that is no longer in the menu, or no longer offered, still reads as it did.
  assert.equal(line('p1', 'qoder/glm-5', [magpie]), 'Magpie · qoder · GLM-5');
  assert.equal(line('p1', 'qoder/glm-6', [magpie]), 'Magpie · qoder · qoder/glm-6');
  assert.equal(line('p1', 'workbuddy/minimax-m4', [magpie, provider('p2', 'magpie', [{ id: 'minimax-m4' }])]),
    'Magpie · p1.example.com · workbuddy · MiniMax-M4');
  assert.equal(line('p9', 'glm-5', [magpie]), 'p9 · glm-5');
  assert.equal(readProviderModels(magpie, magpie.models, [])[0].size, '1M');
  const kept = provider('p4', 'Relay', [{ id: 'gpt-6.3-astra', contextWindow: 1050000, codexKeepsWindow: true }]);
  const size = (agentId) => readProviderModels(kept, kept.models, [], agentId)[0].size;
  assert.deepEqual([size('codex~work'), size('claude-code')], ['', '1.1M']);
  const own = [{ value: 'claude-opus-5-6', name: 'Claude Opus 5.6' }];
  assert.equal(modelWords(encodeProviderModelChoice('p3', 'claude-opus-5-6'), own,
    [provider('p3', 'Proxy', [{ id: 'claude-opus-5-6' }])]).name, 'Claude Opus 5.6');
});

test('names a model that ran by what its session offers, and by its ID when that is all there is', () => {
  const magpie = provider('p1', 'Magpie', [
    { id: 'opencode/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
    { id: 'workbuddy/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
  ]);
  const menu = {
    choices: [
      { value: 'default', name: 'Default (recommended)', modelId: 'claude-opus-5-5' },
      { value: 'opus', name: 'Opus 5.5', modelId: 'claude-opus-5-5' },
      { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    ],
    efforts: [{ value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra high' }],
    providerId: 'p1', providers: [magpie], account: { kind: 'account', label: 'Claude Max' },
  };
  const line = (id, over = {}) => {
    const { words, effort } = ranModel(id, { ...menu, ...over });
    return [modelLine(words), effort];
  };
  assert.deepEqual(line('opencode/deepseek-v4.1-flash'), ['Magpie · opencode · DeepSeek V4.1 Flash', '']);
  assert.deepEqual(line('workbuddy/deepseek-v4.1-flash-high'), ['Magpie · workbuddy · DeepSeek V4.1 Flash', 'High']);
  assert.deepEqual(line(encodeProviderModelChoice('p1', 'opencode/deepseek-v4.1-flash'), { providerId: '' }),
    ['Magpie · opencode · DeepSeek V4.1 Flash', '']);
  assert.deepEqual(line('claude-opus-5-5-20261001'), ['Opus 5.5', '']);
  assert.deepEqual(line('gemini-4-neon-xhigh'), ['Gemini 4 Neon', 'Extra high']);
  assert.deepEqual(line('glm-5-high'), ['glm-5-high', '']);
  assert.deepEqual(line('gemini-4-neon-high', { efforts: [] }), ['Gemini 4 Neon', 'high']);
  assert.deepEqual(line('gemini-4-neon-max', { efforts: [] }), ['gemini-4-neon-max', '']);
  assert.deepEqual(line('opencode/deepseek-v4.1-flash', { providerId: '' }), ['opencode/deepseek-v4.1-flash', '']);
});

test('cuts the source first, then leaves out the note, and keeps some of the upstream before the name', () => {
  const slots = [
    { part: 'source', width: 50, least: 40 }, { part: 'upstream', width: 60, least: 40 },
    { part: 'name', width: 130, least: 40 }, { part: 'note', width: 30, least: 30 },
  ];
  const fit = (room, of = slots) => fitModelLine(of, room, 4);
  assert.deepEqual(fit(282), [50, 60, 130, 30]);
  assert.deepEqual(fit(275), [43, 60, 130, 30]);
  // Less than a few letters of the source says nothing.
  assert.deepEqual(fit(271), [0, 60, 130, 30]);
  assert.deepEqual(fit(227), [0, 60, 130, 0]);
  assert.deepEqual(fit(180), [0, 46, 130, 0]);
  assert.deepEqual(fit(150), [0, 40, 106, 0]);
  assert.deepEqual(fit(70), [0, 0, 70, 0]);
  assert.deepEqual(fit(150, [slots[2], slots[3]]), [130, 0]);
  assert.deepEqual(fit(150, [slots[0], slots[2]]), [0, 130]);
  assert.deepEqual(fit(30, [{ part: 'agent', width: 60, least: 40 }]), [30]);
});
