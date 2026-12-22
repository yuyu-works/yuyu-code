// Shared parameter validation for plugin session calls, reused by both the live host and offline
// test fixtures so invalid options fail in replay the same way they fail at runtime.

import { harnessOf, isAgentId, START_MODE_CHARS } from '@shared/agents'
import {
  isRankedHarness,
  permissionModeRank,
  RANKED_HARNESSES,
  rankedModesOf,
  type ModeRank,
  type RankedHarness,
} from '@shared/permission-modes'
import { PluginCallError } from '@shared/plugin-host'
import { SESSION_TEXT_CHARS, SESSION_TITLE_CHARS } from '@shared/started-sessions'
import type { AgentId } from '@shared/thread'

const PLUGIN_STARTED_MAX: ModeRank = 3

export type SessionArgs = Record<string, unknown>

export function sessionOptions(
  value: unknown,
  allowed: readonly string[],
  what: string,
): SessionArgs {
  const given = value ?? {}
  if (typeof given !== 'object' || Array.isArray(given)) {
    throw new PluginCallError('invalid_params', `${what} must be an object`)
  }
  for (const key of Object.keys(given)) {
    if (!allowed.includes(key))
      throw new PluginCallError('invalid_params', `${what} has no option ${key.slice(0, 100)}`)
  }
  return given as SessionArgs
}

export function sessionText(o: SessionArgs, key: string, max: number): string {
  const value = o[key]
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    throw new PluginCallError(
      'invalid_params',
      `${key} must be non-blank text of at most ${max} characters`,
    )
  }
  return value
}

export interface ParsedSessionStartOptions {
  prompt: string
  project?: string
  agent?: AgentId
  mode?: string
  title?: string
}

/** Validates the shape and bounds of `sessions.start` options without touching host state. */
export function parseSessionStartOptions(input: unknown): ParsedSessionStartOptions {
  const o = sessionOptions(input, ['prompt', 'project', 'agent', 'mode', 'title'], 'The options')
  const prompt = sessionText(o, 'prompt', SESSION_TEXT_CHARS)
  const title = o.title === undefined ? undefined : sessionText(o, 'title', SESSION_TITLE_CHARS)
  if (o.project !== undefined && typeof o.project !== 'string') {
    throw new PluginCallError('invalid_params', 'project must be a folder path')
  }
  if (o.agent !== undefined && !isAgentId(o.agent)) {
    throw new PluginCallError('invalid_params', 'agent must be an agent id')
  }
  if (
    o.mode !== undefined &&
    (typeof o.mode !== 'string' || o.mode === '' || o.mode.length > START_MODE_CHARS)
  ) {
    throw new PluginCallError('invalid_params', 'mode must be a mode id')
  }
  return {
    prompt,
    ...(o.project === undefined ? {} : { project: o.project }),
    ...(o.agent === undefined ? {} : { agent: o.agent }),
    ...(o.mode === undefined ? {} : { mode: o.mode }),
    ...(title === undefined ? {} : { title }),
  }
}

function isRankedPluginStartMode(harness: RankedHarness, mode: string): boolean {
  if (mode === 'plan') return false
  if (!rankedModesOf(harness).includes(mode)) return false
  const rank = permissionModeRank(harness, mode)
  return rank !== null && rank <= PLUGIN_STARTED_MAX
}

/** Checks that `mode` is startable by a plugin on `agentId` (no plan, never wider than Auto). */
export function validatePluginStartMode(
  mode: string | undefined,
  agentId: AgentId,
): string | undefined {
  if (mode === undefined) return undefined
  if (typeof mode !== 'string' || mode === '' || mode.length > START_MODE_CHARS) {
    throw new PluginCallError('invalid_params', 'mode must be a mode id')
  }
  const harness = harnessOf(agentId)
  if (!isRankedHarness(harness) || !isRankedPluginStartMode(harness, mode)) {
    throw new PluginCallError(
      'invalid_params',
      `${agentId} has no mode ${mode} that a plugin can start a session in`,
    )
  }
  return mode
}

/** Whether `mode` is a valid plugin-startable mode on at least one ranked harness. */
export function isAnyPluginStartMode(mode: string): boolean {
  return RANKED_HARNESSES.some((harness) => isRankedPluginStartMode(harness, mode))
}
