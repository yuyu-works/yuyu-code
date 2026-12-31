import assert from 'node:assert/strict';
import test from 'node:test';

import {
  encodeProviderModelChoice,
  formatEffortChoiceLabel,
  formatModelAndEffortLabels,
  formatModelChoiceLabel,
  formatProviderChoicesInText,
  providerModelEffortLevels,
  selectableEffortOption,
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

test('formatProviderChoicesInText matches registered model ids with brackets, parens, CJK, and respects word boundaries', () => {
  const relayProvider = {
    id: 'prov-relay',
    name: 'Relay',
    endpoints: { anthropic: 'https://api.relay.example/anthropic' },
    models: [
      { id: 'claude-opus-4-6[1m]', name: 'Claude Opus 4.6 (1M)', enabled: true },
      { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', enabled: true },
      { id: 'qwen-plus(v2)', name: 'Qwen Plus V2', enabled: true },
      { id: '中文模型', name: '中文展示名', enabled: true },
      { id: 'gpt-4', name: 'GPT-4', enabled: true },
      { id: 'gpt-4o', name: 'GPT-4o', enabled: true },
    ],
  };
  const shortOnlyProvider = {
    id: 'prov-short',
    name: 'ShortOnly',
    endpoints: { anthropic: 'https://api.short.example/anthropic' },
    models: [{ id: 'gpt-4', name: 'GPT-4', enabled: true }],
  };
  const providers = [relayProvider, shortOnlyProvider];

  const opus1m = encodeProviderModelChoice('prov-relay', 'claude-opus-4-6[1m]');
  const parenV2 = encodeProviderModelChoice('prov-relay', 'qwen-plus(v2)');
  const cjkId = encodeProviderModelChoice('prov-relay', '中文模型');
  const gpt4 = encodeProviderModelChoice('prov-relay', 'gpt-4');
  const gpt4o = encodeProviderModelChoice('prov-relay', 'gpt-4o');
  const shortGpt4 = encodeProviderModelChoice('prov-short', 'gpt-4');
  const shortGpt4o = encodeProviderModelChoice('prov-short', 'gpt-4o');

  assert.equal(
    formatProviderChoicesInText(`${opus1m}不在候选池中`, providers),
    'Relay · Claude Opus 4.6 (1M)不在候选池中',
  );
  assert.equal(
    formatProviderChoicesInText(`${parenV2}不在候选池中`, providers),
    'Relay · Qwen Plus V2不在候选池中',
  );
  assert.equal(
    formatProviderChoicesInText(`${cjkId}不可用`, providers),
    'Relay · 中文展示名不可用',
  );
  assert.equal(
    formatProviderChoicesInText(`${gpt4o}和${gpt4}不可用`, providers),
    'Relay · GPT-4o和Relay · GPT-4不可用',
  );
  assert.equal(
    formatProviderChoicesInText(`${shortGpt4o}和${shortGpt4}不可用`, providers),
    'ShortOnly · gpt-4o和ShortOnly · GPT-4不可用',
  );
});

test('selectableModelChoices lists only enabled non-missing models and skips providers whose models are all cleared', () => {
  const mixedProvider = {
    id: 'prov-mixed',
    name: 'Mixed',
    endpoints: { anthropic: 'https://api.mixed.example/anthropic' },
    models: [
      { id: 'model-on', name: 'Model On', enabled: true },
      { id: 'model-off', name: 'Model Off', enabled: false },
      { id: 'model-gone', name: 'Model Gone', enabled: true, missingUpstream: true },
    ],
  };
  const clearedProvider = {
    id: 'prov-cleared',
    name: 'Cleared',
    endpoints: { anthropic: 'https://api.cleared.example/anthropic' },
    modelsPicked: true,
    models: [
      { id: 'disabled-a', name: 'Disabled A', enabled: false },
      { id: 'disabled-b', name: 'Disabled B', enabled: false },
    ],
  };
  const cfg = {
    bindings: [
      { providerId: 'prov-mixed', mainModel: 'model-on' },
      { providerId: 'prov-cleared', mainModel: 'disabled-a' },
    ],
    officialDisabled: true,
  };

  const choices = selectableModelChoices('claude-code', claudeOptions, [mixedProvider, clearedProvider], cfg, null);
  assert.deepEqual(
    choices.map((c) => [c.value, c.name]),
    [[encodeProviderModelChoice('prov-mixed', 'model-on'), 'Mixed · Model On']],
  );
});

test('selectableEffortOption hides non-reasoning models, lists custom provider levels, and preserves official models', () => {
  const relayProvider = {
    id: 'prov-relay',
    name: 'Relay',
    endpoints: { anthropic: 'https://api.relay.example/anthropic' },
    models: [
      { id: 'plain-chat', name: 'Plain Chat', reasoning: false, enabled: true },
      {
        id: 'reason-pro',
        name: 'Reason Pro',
        reasoning: true,
        reasoningLevels: ['low', 'high', 'max'],
        enabled: true,
      },
    ],
  };
  const noReasoningChoice = encodeProviderModelChoice('prov-relay', 'plain-chat');
  const customLevelsChoice = encodeProviderModelChoice('prov-relay', 'reason-pro');

  assert.equal(
    selectableEffortOption('claude-code', noReasoningChoice, claudeOptions, [relayProvider]),
    undefined,
  );

  const customOpt = selectableEffortOption('claude-code', customLevelsChoice, claudeOptions, [relayProvider]);
  assert.deepEqual(
    customOpt?.choices.map((c) => c.value),
    ['low', 'high', 'max'],
  );

  const officialOpt = selectableEffortOption('claude-code', 'claude-opus-4-6', claudeOptions, [relayProvider]);
  assert.deepEqual(
    officialOpt?.choices.map((c) => c.value),
    ['high', 'max'],
  );
});

test('selectableEffortOption matches desktop option id and levels for opencode and deepseek', () => {
  const provider = {
    id: 'prov-multi',
    name: 'Multi',
    endpoints: { chat: 'https://api.multi.example/v1' },
    models: [
      {
        id: 'oc-custom',
        name: 'OC Custom',
        reasoning: true,
        reasoningLevels: ['none', 'minimal', 'high'],
        enabled: true,
      },
      {
        id: 'oc-default',
        name: 'OC Default',
        reasoning: true,
        enabled: true,
      },
      {
        id: 'ds-custom',
        name: 'DS Custom',
        reasoning: true,
        reasoningLevels: ['none', 'minimal', 'xhigh'],
        enabled: true,
      },
      {
        id: 'ds-default',
        name: 'DS Default',
        reasoning: true,
        enabled: true,
      },
      {
        id: 'ds-off-only',
        name: 'DS Off Only',
        reasoning: true,
        reasoningLevels: ['none'],
        enabled: true,
      },
    ],
  };
  const deepseekCached = [
    {
      agentId: 'deepseek',
      config: [],
      levels: {
        'ds-default': {
          id: 'thought_level',
          name: 'Thinking',
          category: 'thought_level',
          type: 'select',
          value: 'low',
          choices: [{ value: 'low', name: 'Low' }],
        },
      },
    },
  ];

  const ocCustom = selectableEffortOption(
    'opencode',
    encodeProviderModelChoice('prov-multi', 'oc-custom'),
    [],
    [provider],
  );
  assert.equal(ocCustom?.id, 'effort');
  assert.deepEqual(
    ocCustom?.choices.map((c) => c.value),
    ['default', 'none', 'minimal', 'high'],
  );
  assert.equal(ocCustom?.value, 'default');

  const ocDefault = selectableEffortOption(
    'opencode',
    encodeProviderModelChoice('prov-multi', 'oc-default'),
    [],
    [provider],
  );
  assert.equal(ocDefault?.id, 'effort');
  assert.deepEqual(
    ocDefault?.choices.map((c) => c.value),
    ['default', 'low', 'medium', 'high', 'max'],
  );
  assert.equal(ocDefault?.value, 'default');

  const dsCustom = selectableEffortOption(
    'deepseek',
    encodeProviderModelChoice('prov-multi', 'ds-custom'),
    deepseekCached,
    [provider],
  );
  assert.equal(dsCustom?.id, 'effort');
  assert.deepEqual(
    dsCustom?.choices.map((c) => c.value),
    ['off', 'minimal', 'xhigh'],
  );
  assert.equal(dsCustom?.value, 'minimal');

  const dsDefault = selectableEffortOption(
    'deepseek',
    encodeProviderModelChoice('prov-multi', 'ds-default'),
    deepseekCached,
    [provider],
  );
  assert.equal(dsDefault?.id, 'effort');
  assert.deepEqual(
    dsDefault?.choices.map((c) => c.value),
    ['low', 'medium', 'high', 'max'],
  );
  assert.equal(dsDefault?.value, 'medium');

  assert.equal(
    selectableEffortOption(
      'deepseek',
      encodeProviderModelChoice('prov-multi', 'ds-off-only'),
      deepseekCached,
      [provider],
    ),
    undefined,
  );
});

test('Claude Code custom provider models infer xhigh by model version and ignore official caches', () => {
  const allFive = ['low', 'medium', 'high', 'xhigh', 'max'];
  const four = ['low', 'medium', 'high', 'max'];

  for (const id of [
    'claude-opus-4-7',
    'claude-opus-4-7-20260401',
    'claude-opus-4-7[1m]',
    'claude-opus-5-6',
    'claude-sonnet-4-7',
    'anthropic/claude-sonnet-5.6',
    'claude-haiku-5-5',
    'claude-haiku-6',
    'claude-fable-5-2',
    'Claude Opus 4.7',
  ]) {
    assert.deepEqual(providerModelEffortLevels('claude-code', { id, enabled: true }), allFive, id);
  }

  for (const id of [
    'claude-opus-4-6',
    'claude-sonnet-4-6',
    'claude-sonnet-4-20250514',
    'claude-haiku-4-5-20251001',
    'claude-haiku-5-4',
    'claude-3-5-sonnet-20241022',
    'myopus-4-7',
    'sol',
  ]) {
    assert.deepEqual(providerModelEffortLevels('claude-code', { id, enabled: true }), four, id);
  }

  // Explicit reasoningLevels wins; invalid values fall back to version inference; reasoning: false disables effort.
  assert.deepEqual(
    providerModelEffortLevels('claude-code', { id: 'claude-opus-4-7', enabled: true, reasoningLevels: ['low', 'high'] }),
    ['low', 'high'],
  );
  assert.deepEqual(
    providerModelEffortLevels('claude-code', { id: 'claude-opus-4-7', enabled: true, reasoningLevels: ['bogus'] }),
    allFive,
  );
  assert.deepEqual(
    providerModelEffortLevels('claude-code', { id: 'claude-opus-4-7', enabled: true, reasoning: false }),
    [],
  );

  // Third-party provider offering claude-opus-4-7 without reasoningLevels exposes xhigh even if official cache has fewer.
  const relay = {
    id: 'prov-relay',
    name: 'Relay',
    category: 'compatible',
    enabled: true,
    endpoints: { anthropic: 'https://relay.example/v1' },
    models: [{ id: 'claude-opus-4-7', name: 'Claude Opus 4.7', enabled: true }],
  };
  const officialCached = [
    {
      agentId: 'claude-code',
      config: [],
      levels: {
        'claude-opus-4-7': {
          id: 'effort',
          name: 'Effort',
          category: 'thought_level',
          type: 'select',
          value: 'high',
          choices: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
        },
      },
    },
  ];
  const opt = selectableEffortOption(
    'claude-code',
    encodeProviderModelChoice('prov-relay', 'claude-opus-4-7'),
    officialCached,
    [relay],
  );
  assert.deepEqual(opt?.choices.map(c => c.value), allFive);

  // Even when the provider record is absent, model ID inference keeps xhigh formatable.
  assert.equal(
    formatEffortChoiceLabel('claude-code', encodeProviderModelChoice('removed', 'claude-opus-4-7'), 'xhigh', [], []),
    'Xhigh',
  );
});
