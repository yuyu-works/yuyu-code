// Hand-written guards for every request on the agent host port. A validator returns a fresh
// params object with only the known fields, or throws `invalid_params` before anything runs.

import { HOST_METHODS } from '@shared/agent-host'
import { EXTERNAL_BOT_METHODS } from '@shared/external-bots'
import { CARD_METHODS } from '@shared/market-card-calls'
import { TEMPLATE_METHODS } from '@shared/market-template-calls'
import type { Platform } from '@shared/platform'
import { PERSONAL_AGENT_V1 } from '@shared/yuyu/features'
import { LETTER_MARKS, letterYear } from '@shared/yuyu/letter' // yuyu: ours
import { invalidParams } from './errors'
import { validateProviderId } from './providers/validate'
import {
  validateTeamAnswerConfirmation,
  validateTeamCheckSupport,
  validateTeamCleanupWorktree,
  validateTeamEmergencyStop,
  validateTeamGetRun,
  validateTeamHold,
  validateTeamPreviewManifest,
  validateTeamRevoke,
  validateTeamRunId,
  validateTeamSendPrompt,
  validateTeamStartRun,
} from './team-isolation/validate'
import { fields, none, type Fields } from './validate/fields'
import { agentsValidators } from './validate/methods/agents'
import { marketValidators } from './validate/methods/market'
import { libraryValidators } from './validate/methods/library'
import { botsValidators } from './validate/methods/bots'
import { remindersValidators } from './validate/methods/reminders'
import { projectsValidators } from './validate/methods/projects'
import { sessionsValidators } from './validate/methods/sessions'
import { computerValidators } from './validate/methods/computer'
import { tasksValidators } from './validate/methods/tasks'
import { artifactsValidators } from './validate/methods/artifacts'
import type { Validators } from './validate/methods/types'

/** yuyu: Only a letter this version knows, so no other text reaches YUYU.API. */
function letterId(o: Fields): string {
  if (letterYear(o.id) === null) throw invalidParams('id must name a letter')
  return o.id as string
}

// The wire contract also describes features that this host does not expose. PortHub
// checks HOST_METHODS before dispatch. Keep the two registered tables in step with it,
// limiting omissions to known optional families so unrelated mismatches remain visible.
const enabled = new Set<string>(HOST_METHODS)
const optional = [
  ...EXTERNAL_BOT_METHODS,
  ...CARD_METHODS,
  ...TEMPLATE_METHODS,
  'market.people',
] as const

export function registerHostMethods<T extends Record<(typeof optional)[number], unknown>>(
  methods: T,
): T {
  for (const method of optional) {
    if (!enabled.has(method)) Reflect.deleteProperty(methods, method)
  }
  return methods
}

export function createValidators(
  platform: Platform,
  options?: { personalAgentV1?: boolean },
): Validators {
  const personalAgentV1 = options?.personalAgentV1 ?? PERSONAL_AGENT_V1
  return registerHostMethods<Validators>({
    ...agentsValidators(platform),
    ...marketValidators(platform),
    ...libraryValidators(platform),
    ...botsValidators(platform, personalAgentV1),
    ...remindersValidators,
    ...projectsValidators(platform),
    ...sessionsValidators(platform),
    ...computerValidators(),
    ...tasksValidators(platform),
    ...artifactsValidators(platform, personalAgentV1),
    // yuyu: the letter New session's pet brings
    'letter.state': (params) => {
      const { providerId } = fields(params)
      return providerId === undefined ? {} : { providerId: validateProviderId(providerId) }
    },
    'letter.claim': (params) => ({ id: letterId(fields(params)) }),
    'letter.mark': (params) => {
      const o = fields(params)
      const mark = LETTER_MARKS.find((known) => known === o.mark)
      if (!mark) throw invalidParams('mark must be read, hidden or shown')
      return { id: letterId(o), mark }
    },
    'letter.year': (params) => ({ id: letterId(fields(params)) }),
    'teamIsolation.checkSupport': validateTeamCheckSupport,
    'teamIsolation.previewManifest': (params) => validateTeamPreviewManifest(params, platform),
    'teamIsolation.startRun': (params) => validateTeamStartRun(params, platform),
    'teamIsolation.sendPrompt': validateTeamSendPrompt,
    'teamIsolation.getRun': validateTeamGetRun,
    'teamIsolation.listRuns': none,
    'teamIsolation.answerToolConfirmation': validateTeamAnswerConfirmation,
    'teamIsolation.hold': validateTeamHold,
    'teamIsolation.emergencyStop': validateTeamEmergencyStop,
    'teamIsolation.revoke': validateTeamRevoke,
    'teamIsolation.inspectWorktree': validateTeamRunId,
    'teamIsolation.openWorktree': validateTeamRunId,
    'teamIsolation.cleanupWorktree': validateTeamCleanupWorktree,
    'teamIsolation.lockWorktree': validateTeamRunId,
  })
}
