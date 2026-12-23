import type { AgentIconPreset } from '@shared/agent-icon'
import type { AgentMarkModule } from './index'
import * as openai from './openai'

/** The marks users may pick for an agent in place of its harness's own, by the preset's id. */
export const PRESET_MARKS: Record<AgentIconPreset, AgentMarkModule> = { openai }
