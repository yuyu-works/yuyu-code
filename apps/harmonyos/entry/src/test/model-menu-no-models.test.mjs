import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as modelMenuText from '../main/ets/yuyu/YuyuModelMenuText.ts';

function loadModelMenuCard() {
  const parts = {
    ...kit,
    ...modelMenuText,
    LengthMetrics: { vp: v => v },
    scaledFont: size => size,
    agentMarkMedia: () => null,
    YuyuSegmented: (props) => ({ kind: 'YuyuSegmented', props }),
  };
  return load('components/ModelMenuCard.ets', parts).ModelMenuCard;
}

function makeStrings(lang = 'zh-CN') {
  const zh = lang.startsWith('zh');
  return {
    model: zh ? '模型' : 'Model',
    speed: zh ? '速度' : 'Speed',
    quality: zh ? '质量' : 'Quality',
    cost: zh ? '成本' : 'Cost',
    moreModels: zh ? '更多模型' : 'More models',
    searchModels: zh ? '搜索模型' : 'Search models',
    noModelsMatch: zh ? '没有匹配的模型' : 'No models match',
    switchAgent: zh ? '切换智能体' : 'Switch agent',
    agentsOn: zh ? '{host} 上的智能体' : 'Agents on {host}',
    varies: zh ? '不定' : 'Varies',
    footFrom: zh ? '来自 {agent}' : 'From {agent}',
    officialGroup: zh ? '官方' : 'Official',
    noModelSourcesTitle: zh ? '没有开启任何模型来源' : 'No model sources enabled',
    noModelSourcesDesc: zh ? '请在电脑端开启。' : 'Enable one on your computer.',
    providerNotRunning: zh ? '未运行' : 'Not running',
    providerAuthError: zh ? '认证失败' : 'Auth error',
    switchNextTurn: zh ? '下轮生效' : 'Next turn',
    switchHandoff: zh ? '转交会话' : 'Handoff',
    noModelsAgentManaged: modelMenuText.modelMenuNoModelsText(lang, 'agent_managed'),
    noModelsUpdateHost: modelMenuText.modelMenuNoModelsText(lang, 'update_host'),
    loadingModels: zh ? '正在加载…' : 'Loading…',
    offlineNotice: modelMenuText.modelMenuOfflineText(lang),
    signedOutModels: modelMenuText.modelMenuSignedOutText(lang),
  };
}

const effortOnlyOptions = [
  {
    id: 'thought_level',
    name: '思考强度',
    category: 'thought_level',
    value: 'medium',
    choices: [
      { value: 'low', name: '低' },
      { value: 'medium', name: '中' },
      { value: 'high', name: '高' },
    ],
  },
];

const withModelOptions = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    value: 'gpt-5',
    choices: [{ value: 'gpt-5', name: 'GPT-5' }],
  },
  ...effortOnlyOptions,
];

test('resolveModelPickerNoModelsNotice handles OpenClaw version gate, harnesses, and guard states', () => {
  // OpenClaw with effort and no models on >= 0.2.19 -> agent_managed
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw', hostVersion: '0.2.19' }),
    'agent_managed',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw~work', hostVersion: '0.2.20' }),
    'agent_managed',
  );

  // OpenClaw (direct, profile, or explicit harnessId) on < 0.2.19 -> update_host
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'update_host',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw~work', hostVersion: '0.2.17' }),
    'update_host',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({
      hasModels: false,
      agentId: 'custom-id',
      harnessId: 'openclaw',
      hostVersion: 'v0.2.14',
    }),
    'update_host',
  );

  // Unknown, empty, malformed, or 0.0.0 dev host version is NOT treated as old
  for (const version of [undefined, '', '   ', '0.0.0', 'v0.0.0', '0.0.0-dev', 'dev']) {
    assert.equal(
      kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw', hostVersion: version }),
      'agent_managed',
      `expected agent_managed for version=${String(version)}`,
    );
  }

  // Non-OpenClaw agent on older host uses ordinary copy, never update_host
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'codex', hostVersion: '0.2.18' }),
    'agent_managed',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'claude-code~work', hostVersion: '0.2.14' }),
    'agent_managed',
  );

  // Guard states suppress both notices
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: true, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, loading: true, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, online: false, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, signedOut: true, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, officialDisabled: true, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
});

test('ModelMenuCard shows ordinary notice with effort when no models are listed', () => {
  const Card = loadModelMenuCard();
  const view = open(Card, {
    options: effortOnlyOptions,
    agents: [
      { id: 'openclaw', name: 'OpenClaw' },
      { id: 'codex', name: 'Codex' },
    ],
    agentId: 'openclaw',
    hostName: 'Mac',
    hostVersion: '0.2.19',
    online: true,
    loading: false,
    palette: {},
    strings: makeStrings('zh-CN'),
  });
  const text = textOn(view);
  assert.match(text, /没有可选的模型，用的是它自己设好的那个。/);
  assert.match(text, /思考强度/);
  assert.match(text, /切换智能体/);
  assert.doesNotMatch(text, /把这台电脑上的鱼鱼 Code 更新一下/);
});

test('ModelMenuCard shows update-host notice for OpenClaw profile on older host while keeping effort', () => {
  const Card = loadModelMenuCard();
  const view = open(Card, {
    options: effortOnlyOptions,
    agents: [{ id: 'openclaw~work', name: 'OpenClaw Work' }],
    agentId: 'openclaw~work',
    hostName: 'Mac',
    hostVersion: '0.2.18',
    online: true,
    loading: false,
    palette: {},
    strings: makeStrings('en'),
  });
  const text = textOn(view);
  assert.match(text, /Update Yuyu Code on this computer to pick a model here\./);
  assert.match(text, /思考强度/);
  assert.doesNotMatch(text, /No models to pick here/);
});

test('ModelMenuCard suppresses no-models notices when loading, offline, signed out, officialDisabled, or models exist', () => {
  const Card = loadModelMenuCard();
  const baseProps = {
    options: effortOnlyOptions,
    agents: [{ id: 'openclaw', name: 'OpenClaw' }],
    agentId: 'openclaw',
    hostName: 'Mac',
    hostVersion: '0.2.18',
    palette: {},
    strings: makeStrings('zh-CN'),
  };

  for (const [label, extra] of [
    ['loading', { loading: true, online: true }],
    ['offline', { loading: false, online: false }],
    ['signedOut', { loading: false, online: true, signedOut: true }],
    ['officialDisabled', {
      loading: false, online: true, agentId: 'codex',
      agents: [{ id: 'codex', name: 'Codex' }], officialDisabled: true, onPickProvider: () => {},
    }],
    ['hasModels', { loading: false, online: true, options: withModelOptions }],
  ]) {
    const view = open(Card, { ...baseProps, ...extra });
    const text = textOn(view);
    assert.doesNotMatch(text, /没有可选的模型，用的是它自己设好的那个。/, label);
    assert.doesNotMatch(text, /把这台电脑上的鱼鱼 Code 更新一下/, label);
  }
});
