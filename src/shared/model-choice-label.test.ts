import { describe, expect, it } from 'vitest'
import { encodeProviderModelChoice } from './agent-providers'
import {
  formatEffortChoiceLabel,
  formatModelAndEffortLabels,
  formatModelChoiceLabel,
  formatProviderChoicesInText,
  type ModelChoiceOptions,
  type ModelChoiceProvider,
} from './model-choice-label'

const deepSeekProvider: ModelChoiceProvider = {
  id: 'prov-deepseek',
  name: 'DeepSeek',
  models: [
    {
      id: 'deepseek-chat',
      name: 'DeepSeek V3',
      reasoning: true,
      reasoningLevels: ['low', 'medium', 'high'],
    },
    {
      id: 'deepseek-bare',
      name: 'deepseek-bare',
      reasoning: false,
    },
  ],
}

const claudeOptions: ModelChoiceOptions = {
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
}

describe('model-choice-label', () => {
  it('formats active provider, deleted provider, official, and unknown model ids without leaking kettu-provider:', () => {
    const encodedActive = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat')
    const encodedDeleted = encodeProviderModelChoice('prov-removed', 'deepseek-reasoner')

    // Active provider model -> includes provider name and display name.
    const activeLabel = formatModelChoiceLabel({
      agentId: 'claude-code',
      model: encodedActive,
      options: claudeOptions,
      providers: [deepSeekProvider],
    })
    expect(activeLabel).toBe('DeepSeek · DeepSeek V3')
    expect(activeLabel).not.toContain('kettu-provider:')

    // Active provider model with includeProvider=false -> model display name only.
    expect(
      formatModelChoiceLabel({
        agentId: 'claude-code',
        model: encodedActive,
        options: claudeOptions,
        providers: [deepSeekProvider],
        includeProvider: false,
      }),
    ).toBe('DeepSeek V3')

    // Deleted provider -> falls back to bare model id, never leaking prefix.
    const deletedLabel = formatModelChoiceLabel({
      agentId: 'claude-code',
      model: encodedDeleted,
      options: claudeOptions,
      providers: [deepSeekProvider],
    })
    expect(deletedLabel).toBe('deepseek-reasoner')
    expect(deletedLabel).not.toContain('kettu-provider:')

    // Official model -> resolves name from agent catalog.
    const officialLabel = formatModelChoiceLabel({
      agentId: 'claude-code',
      model: 'claude-sonnet-4-6',
      options: claudeOptions,
      providers: [deepSeekProvider],
    })
    expect(officialLabel).toBe('Claude Sonnet 4.6')
    expect(officialLabel).not.toContain('kettu-provider:')

    // Unknown bare id -> keeps raw id without crashing or adding prefixes.
    const unknownLabel = formatModelChoiceLabel({
      agentId: 'claude-code',
      model: 'custom-unlisted-model',
      options: claudeOptions,
      providers: [deepSeekProvider],
    })
    expect(unknownLabel).toBe('custom-unlisted-model')
    expect(unknownLabel).not.toContain('kettu-provider:')

    // Blank / null values return null.
    expect(formatModelChoiceLabel({ model: null })).toBeNull()
    expect(formatModelChoiceLabel({ model: '   ' })).toBeNull()
  })

  it('prefers catalog names over raw provider decoding when options already include merged names', () => {
    const encoded = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat')
    const mergedOptions: ModelChoiceOptions = {
      config: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          value: encoded,
          choices: [{ value: encoded, name: 'DeepSeek · DeepSeek V3' }],
        },
      ],
    }
    expect(
      formatModelChoiceLabel({
        agentId: 'claude-code',
        model: encoded,
        options: mergedOptions,
        providers: [],
      }),
    ).toBe('DeepSeek · DeepSeek V3')
  })

  it('resolves reasoning effort labels for official, provider, and deleted-provider models', () => {
    const encodedActive = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat')
    const encodedDeleted = encodeProviderModelChoice('prov-removed', 'deepseek-reasoner')

    expect(
      formatEffortChoiceLabel({
        agentId: 'claude-code',
        model: 'claude-opus-4-6',
        effort: 'max',
        options: claudeOptions,
      }),
    ).toBe('Max')

    expect(
      formatEffortChoiceLabel({
        agentId: 'claude-code',
        model: encodedActive,
        effort: 'high',
        options: null,
        providers: [deepSeekProvider],
      }),
    ).toBe('High')

    expect(
      formatEffortChoiceLabel({
        agentId: 'claude-code',
        model: encodedDeleted,
        effort: 'high',
        options: null,
        providers: [],
      }),
    ).toBe('High')

    expect(
      formatEffortChoiceLabel({
        agentId: 'codex',
        model: 'gpt-5-codex',
        effort: 'high',
        options: null,
        providers: [],
      }),
    ).toBe('high')

    expect(
      formatModelAndEffortLabels({
        agentId: 'claude-code',
        model: encodedActive,
        effort: 'medium',
        options: claudeOptions,
        providers: [deepSeekProvider],
      }),
    ).toEqual({
      model: 'DeepSeek · DeepSeek V3',
      effort: 'Medium',
    })
  })

  it('replaces embedded kettu-provider: tokens in diagnostic text while keeping punctuation', () => {
    const active = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat')
    const deleted = encodeProviderModelChoice('prov-removed', 'qwen-max')
    const sentence =
      `Claude Code with "${active}" is not in this task's Auto candidate pool ` +
      `(allowed: claude-code:${active}, opencode:${deleted}).`

    const formatted = formatProviderChoicesInText(sentence, [deepSeekProvider])
    expect(formatted).toBe(
      `Claude Code with "DeepSeek · DeepSeek V3" is not in this task's Auto candidate pool ` +
        `(allowed: claude-code:DeepSeek · DeepSeek V3, opencode:qwen-max).`,
    )
    expect(formatted).not.toContain('kettu-provider:')
  })

  it('handles CJK, full-width punctuation, brackets, backticks, adjacent tokens, model chars, and $ names', () => {
    const active = encodeProviderModelChoice('prov-deepseek', 'deepseek-chat')
    const deleted = encodeProviderModelChoice('prov-removed', 'qwen-max')
    const complex = encodeProviderModelChoice('prov-removed', 'org/qwen2.5:7b_instruct@2026+fast')
    const dollarProvider = {
      id: 'prov-dollar',
      name: 'Pay$1',
      models: [{ id: 'm1', name: 'Model$&Pro' }],
    }
    const dollarToken = encodeProviderModelChoice('prov-dollar', 'm1')
    const providers = [deepSeekProvider, dollarProvider]

    expect(formatProviderChoicesInText(`${active}不在候选池中`, providers)).toBe(
      'DeepSeek · DeepSeek V3不在候选池中',
    )
    expect(formatProviderChoicesInText(`“${active}”不在候选池中`, providers)).toBe(
      '“DeepSeek · DeepSeek V3”不在候选池中',
    )
    expect(formatProviderChoicesInText(`（可用：${active}，${deleted}）`, providers)).toBe(
      '（可用：DeepSeek · DeepSeek V3，qwen-max）',
    )
    expect(formatProviderChoicesInText(`可用：${active}、${deleted}。`, providers)).toBe(
      '可用：DeepSeek · DeepSeek V3、qwen-max。',
    )
    expect(formatProviderChoicesInText(`[${active}] {${deleted}} \`${active}\``, providers)).toBe(
      '[DeepSeek · DeepSeek V3] {qwen-max} `DeepSeek · DeepSeek V3`',
    )
    expect(formatProviderChoicesInText(`${active}${deleted}`, providers)).toBe(
      'DeepSeek · DeepSeek V3qwen-max',
    )
    expect(
      formatProviderChoicesInText(`(${complex}.) ${complex}: ${complex}! ${complex}?`, providers),
    ).toBe(
      '(org/qwen2.5:7b_instruct@2026+fast.) org/qwen2.5:7b_instruct@2026+fast: org/qwen2.5:7b_instruct@2026+fast! org/qwen2.5:7b_instruct@2026+fast?',
    )
    expect(formatProviderChoicesInText(`Using ${dollarToken}.`, providers)).toBe(
      'Using Pay$1 · Model$&Pro.',
    )
  })

  it('matches registered provider model ids containing brackets, parens, CJK, and respects word boundaries', () => {
    const relayProvider: ModelChoiceProvider = {
      id: 'prov-relay',
      name: 'Relay',
      models: [
        { id: 'claude-opus-4-6[1m]', name: 'Claude Opus 4.6 (1M)' },
        { id: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
        { id: 'qwen-plus(v2)', name: 'Qwen Plus V2' },
        { id: '中文模型', name: '中文展示名' },
        { id: 'gpt-4', name: 'GPT-4' },
        { id: 'gpt-4o', name: 'GPT-4o' },
      ],
    }
    const shortOnlyProvider: ModelChoiceProvider = {
      id: 'prov-short',
      name: 'ShortOnly',
      models: [{ id: 'gpt-4', name: 'GPT-4' }],
    }
    const providers = [relayProvider, shortOnlyProvider]

    const opus1m = encodeProviderModelChoice('prov-relay', 'claude-opus-4-6[1m]')
    const parenV2 = encodeProviderModelChoice('prov-relay', 'qwen-plus(v2)')
    const cjkId = encodeProviderModelChoice('prov-relay', '中文模型')
    const gpt4 = encodeProviderModelChoice('prov-relay', 'gpt-4')
    const gpt4o = encodeProviderModelChoice('prov-relay', 'gpt-4o')
    const shortGpt4 = encodeProviderModelChoice('prov-short', 'gpt-4')
    const shortGpt4o = encodeProviderModelChoice('prov-short', 'gpt-4o')

    expect(formatProviderChoicesInText(`${opus1m}不在候选池中`, providers)).toBe(
      'Relay · Claude Opus 4.6 (1M)不在候选池中',
    )
    expect(formatProviderChoicesInText(`${parenV2}不在候选池中`, providers)).toBe(
      'Relay · Qwen Plus V2不在候选池中',
    )
    expect(formatProviderChoicesInText(`${cjkId}不可用`, providers)).toBe(
      'Relay · 中文展示名不可用',
    )
    expect(formatProviderChoicesInText(`${gpt4o}和${gpt4}不可用`, providers)).toBe(
      'Relay · GPT-4o和Relay · GPT-4不可用',
    )
    expect(formatProviderChoicesInText(`${shortGpt4o}和${shortGpt4}不可用`, providers)).toBe(
      'ShortOnly · gpt-4o和ShortOnly · GPT-4不可用',
    )
  })
})
