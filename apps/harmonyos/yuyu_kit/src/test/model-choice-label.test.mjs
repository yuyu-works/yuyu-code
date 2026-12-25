import assert from 'node:assert/strict';
import test from 'node:test';

import {
  encodeProviderModelChoice,
  formatEffortChoiceLabel,
  formatModelAndEffortLabels,
  formatModelChoiceLabel,
  formatProviderChoicesInText,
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
