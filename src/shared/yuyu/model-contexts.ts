// Context lengths of models that hosted relays list without one, from LiteLLM's public model list
// as of 2026-12-14 (https://github.com/BerriAI/litellm, MIT), which the bundled prices come from.
// Holds models whose maker serves them at one length; GPT and the newer Claude models are left
// out, since what a relay gives depends on the accounts behind it.

import { bareId } from './model-order'

const CONTEXTS: readonly (readonly [tokens: number, ids: readonly string[]])[] = [
  [192_000, ['hy3']],
  [200_000, ['claude-haiku-4-5', 'claude-opus-4-5', 'claude-sonnet-4-5', 'glm-5']],
  [262_144, ['kimi-k2.7-code']],
  [500_000, ['grok-4.7', 'grok-4.7-fast']],
  [960_000, ['hy4', 'hy4-flash']],
  [
    991_808,
    [
      'qwen3.7-max',
      'qwen3.8-27b',
      'qwen3.8-flash',
      'qwen3.8-max',
      'qwen3.8-omni-flash',
      'qwen4-max',
    ],
  ],
  [
    1_000_000,
    [
      'glm-5.2',
      'glm-5.3-flash',
      'glm-5.3-flashx',
      'glm-5.4',
      'mimo-v2.6-flash',
      'mimo-v2.6-pro',
      'minimax-m3',
      'minimax-m3.1-flash',
      'minimax-m4',
      'qwen3.7-plus',
    ],
  ],
  [
    1_048_576,
    [
      'deepseek-flash',
      'deepseek-v4-flash',
      'deepseek-v4-pro',
      'deepseek-v4.1-flash',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.5-pro',
      'gemini-3-flash',
      'gemini-3-pro',
      'gemini-3.1-flash-lite',
      'gemini-3.1-pro',
      'gemini-3.5-flash',
      'gemini-3.6-flash',
      'gemini-3.8-flash',
      'gemini-4-argon',
      'gemini-4-carbon',
      'gemini-4-hydrogen',
      'gemini-flash-latest',
      'kimi-k3',
    ],
  ],
]

const CONTEXT_BY_ID = new Map(
  CONTEXTS.flatMap(([tokens, ids]) => ids.map((id) => [id, tokens] as const)),
)

/** The context length of a hosted model, a pinned or preview release included, or null. */
export function knownContextWindow(modelId: string): number | null {
  const id = bareId(modelId)
  const released = id.replace(/-(?:\d{8}|\d{4})$/, '').replace(/-preview$/, '')
  return CONTEXT_BY_ID.get(id) ?? CONTEXT_BY_ID.get(released) ?? null
}

/** Whether two lengths stored for a model stand for one: 0.2.1 rounded some that are 1,048,576. */
export function isSameContextWindow(modelId: string, a: number | null, b: number | null): boolean {
  const exact = (tokens: number | null): number | null => {
    const known = tokens === 1_000_000 ? knownContextWindow(modelId) : null
    return known === 1_048_576 ? known : tokens
  }
  return exact(a) === exact(b)
}

/**
 * Whether the model is one of DeepSeek's that thinks unless told not to, whoever serves it: from V4
 * on, every one does.
 */
export function isDeepSeekThinkingModel(modelId: string): boolean {
  return /^deepseek-(?:flash|v[4-9])/.test(bareId(modelId))
}
