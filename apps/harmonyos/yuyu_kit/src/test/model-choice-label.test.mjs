import assert from 'node:assert/strict';
import test from 'node:test';

import {
  encodeProviderModelChoice,
  formatEffortChoiceLabel,
  formatModelAndEffortLabels,
  formatModelChoiceLabel,
  formatProviderChoicesInText,
  selectableModelChoices,
} from '../main/ets/index.ts';

const deepSeekProvider = {
  id: 'prov-deepseek',
  name: 'DeepSeek',
  endpoints: {
    anthropic: 'https://api.deepseek.com/anthropic',
    chat: 'https://api.deepseek.com/v1',
  },
  models: [
    {
      id: 'deepseek-chat',
      name: 'DeepSeek V3',
      reasoning: true,
      reasoningLevels: ['low', 'medium', 'high'],
      enabled: true,
    },
  ],
};

const claudeOptions = [
  {
    agentId: 'claude-code',
    config: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        value: 'claude-sonnet-4-6',
        choices: [
          { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
          { value: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
        ],
      },
      {
        id: 'thought_level',
        name: 'Effort',
        category: 'thought_level',
        type: 'select',
        value: 'medium',
        choices: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ],
    levels: {
      'claude-opus-4-6': {
        id: 'thought_level',
        name: 'Effort',
        category: 'thought_level',
        type: 'select',
        value: 'high',
        choices: [
          { value: 'high', name: 'High' },
          { value: 'max', name: 'Max' },
        ],
      },
    },
  },
];

test('formatModelChoiceLabel handles active provider, deleted provider, official, and unknown models without leaking kettu-provider:', () => {
  const encodedActive = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat');
  const encodedDeleted = encodeProviderModelChoice('prov-removed', 'deepseek-reasoner');

  const active = formatModelChoiceLabel('claude-code', encodedActive, claudeOptions, [deepSeekProvider]);
  assert.equal(active, 'DeepSeek · DeepSeek V3');
  assert.equal(active?.includes('kettu-provider:'), false);

  const activeShort = formatModelChoiceLabel('claude-code', encodedActive, claudeOptions, [deepSeekProvider], false);
  assert.equal(activeShort, 'DeepSeek V3');

  const deleted = formatModelChoiceLabel('claude-code', encodedDeleted, claudeOptions, [deepSeekProvider]);
  assert.equal(deleted, 'deepseek-reasoner');
  assert.equal(deleted?.includes('kettu-provider:'), false);

  const official = formatModelChoiceLabel('claude-code', 'claude-sonnet-4-6', claudeOptions, [deepSeekProvider]);
  assert.equal(official, 'Claude Sonnet 4.6');
  assert.equal(official?.includes('kettu-provider:'), false);

  const unknown = formatModelChoiceLabel('claude-code', 'custom-unlisted-model', claudeOptions, [deepSeekProvider]);
  assert.equal(unknown, 'custom-unlisted-model');
  assert.equal(unknown?.includes('kettu-provider:'), false);

  assert.equal(formatModelChoiceLabel('claude-code', null, claudeOptions, [deepSeekProvider]), null);
  assert.equal(formatModelChoiceLabel('claude-code', '   ', claudeOptions, [deepSeekProvider]), null);
});

test('formatEffortChoiceLabel resolves official, active provider, and deleted provider efforts', () => {
  const encodedActive = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat');
  const encodedDeleted = encodeProviderModelChoice('prov-removed', 'deepseek-reasoner');

  assert.equal(formatEffortChoiceLabel('claude-code', 'claude-opus-4-6', 'max', claudeOptions, [deepSeekProvider]), 'Max');
  assert.equal(formatEffortChoiceLabel('claude-code', encodedActive, 'high', [], [deepSeekProvider]), 'High');
  assert.equal(formatEffortChoiceLabel('claude-code', encodedDeleted, 'high', [], []), 'High');
  assert.equal(formatEffortChoiceLabel('pi', encodedDeleted, 'high', [], []), 'Thinking: high');
  assert.equal(formatEffortChoiceLabel('claude-code', encodedActive, null, claudeOptions, [deepSeekProvider]), null);

  assert.deepEqual(
    formatModelAndEffortLabels('claude-code', encodedActive, 'medium', claudeOptions, [deepSeekProvider]),
    { model: 'DeepSeek · DeepSeek V3', effort: 'Medium' },
  );
});

test('formatProviderChoicesInText replaces embedded kettu-provider: tokens while preserving punctuation', () => {
  const active = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat');
  const deleted = encodeProviderModelChoice('prov-removed', 'qwen-max');
  const raw =
    `Claude Code with "${active}" is not in this task's Auto candidate pool ` +
    `(allowed: claude-code:${active}, opencode:${deleted}).`;

  const formatted = formatProviderChoicesInText(raw, [deepSeekProvider]);
  assert.equal(
    formatted,
    `Claude Code with "DeepSeek · DeepSeek V3" is not in this task's Auto candidate pool ` +
      `(allowed: claude-code:DeepSeek · DeepSeek V3, opencode:qwen-max).`,
  );
  assert.equal(formatted.includes('kettu-provider:'), false);
});

test('selectableModelChoices lists bound provider models, skips disabled official, and keeps deleted current', () => {
  const encodedActive = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat');
  const encodedDeleted = encodeProviderModelChoice('prov-removed', 'deepseek-reasoner');
  const enabledCfg = {
    bindings: [{ providerId: 'prov-deepseek', mainModel: 'deepseek-chat' }],
    officialDisabled: false,
  };
  const disabledCfg = {
    bindings: [{ providerId: 'prov-deepseek', mainModel: 'deepseek-chat' }],
    officialDisabled: true,
  };

  // New Bot / blank routine still lists bound provider models ahead of official choices.
  const fresh = selectableModelChoices('claude-code', claudeOptions, [deepSeekProvider], enabledCfg, null);
  assert.deepEqual(
    fresh.map((c) => [c.value, c.name]),
    [
      [encodedActive, 'DeepSeek · DeepSeek V3'],
      ['claude-sonnet-4-6', 'Claude Sonnet 4.6'],
      ['claude-opus-4-6', 'Claude Opus 4.6'],
    ],
  );

  // Switching to an official model still leaves the bound provider model selectable to switch back.
  const afterOfficial = selectableModelChoices(
    'claude-code',
    claudeOptions,
    [deepSeekProvider],
    enabledCfg,
    'claude-sonnet-4-6',
  );
  assert.ok(afterOfficial.some((c) => c.value === encodedActive && c.name === 'DeepSeek · DeepSeek V3'));

  // officialDisabled skips official choices and retains a deleted current provider model at the top.
  const disabledWithDeleted = selectableModelChoices(
    'claude-code',
    claudeOptions,
    [deepSeekProvider],
    disabledCfg,
    encodedDeleted,
  );
  assert.deepEqual(
    disabledWithDeleted.map((c) => [c.value, c.name]),
    [
      [encodedDeleted, 'deepseek-reasoner'],
      [encodedActive, 'DeepSeek · DeepSeek V3'],
    ],
  );
});

test('formatProviderChoicesInText handles CJK, full-width punctuation, brackets, backticks, adjacent tokens, model chars, and $ names', () => {
  const active = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat');
  const deleted = encodeProviderModelChoice('prov-removed', 'qwen-max');
  const complex = encodeProviderModelChoice('prov-removed', 'org/qwen2.5:7b_instruct@2026+fast');
  const dollarProvider = {
    id: 'prov-dollar',
    name: 'Pay$1',
    endpoints: { anthropic: 'https://api.example.com/anthropic' },
    models: [{ id: 'm1', name: 'Model$&Pro', enabled: true }],
  };
  const dollarToken = encodeProviderModelChoice('prov-dollar', 'm1');
  const providers = [deepSeekProvider, dollarProvider];

  assert.equal(
    formatProviderChoicesInText(`${active}不在候选池中`, providers),
    'DeepSeek · DeepSeek V3不在候选池中',
  );
  assert.equal(
    formatProviderChoicesInText(`“${active}”不在候选池中`, providers),
    '“DeepSeek · DeepSeek V3”不在候选池中',
  );
  assert.equal(
    formatProviderChoicesInText(`（可用：${active}，${deleted}）`, providers),
    '（可用：DeepSeek · DeepSeek V3，qwen-max）',
  );
  assert.equal(
    formatProviderChoicesInText(`可用：${active}、${deleted}。`, providers),
    '可用：DeepSeek · DeepSeek V3、qwen-max。',
  );
  assert.equal(
    formatProviderChoicesInText(`[${active}] {${deleted}} \`${active}\``, providers),
    '[DeepSeek · DeepSeek V3] {qwen-max} `DeepSeek · DeepSeek V3`',
  );
  assert.equal(
    formatProviderChoicesInText(`${active}${deleted}`, providers),
    'DeepSeek · DeepSeek V3qwen-max',
  );
  assert.equal(
    formatProviderChoicesInText(
      `(${complex}.) ${complex}: ${complex}! ${complex}?`,
      providers,
    ),
    '(org/qwen2.5:7b_instruct@2026+fast.) org/qwen2.5:7b_instruct@2026+fast: org/qwen2.5:7b_instruct@2026+fast! org/qwen2.5:7b_instruct@2026+fast?',
  );
  assert.equal(
    formatProviderChoicesInText(`Using ${dollarToken}.`, providers),
    'Using Pay$1 · Model$&Pro.',
  );
});
