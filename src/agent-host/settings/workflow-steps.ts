import { basename } from 'node:path'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { decodeProviderModelChoice } from '@shared/agent-providers'
import { formatEffortLabel, namedEffortLevel } from '@shared/effort'
import enComposer from '@shared/locales/en/composer.json'
import zhComposer from '@shared/locales/zh-CN/composer.json'
import type { SettingChangeItem } from '@shared/thread'
import {
  isStepPick,
  MAX_WORKFLOW_STEPS,
  stepName,
  stepPrefixOf,
  usableWorkflow,
  workflowText,
  type StepPick,
  type WorkflowEntry,
  type WorkflowStep,
} from '@shared/workflow'
import { currentLocale, tSettings } from '../i18n'
import { stepId, stepPickOf, workflowId } from '../validate/workflows'
import { workflowHash } from '../workflow/format'
import type { WorkflowLibrary } from '../workflow/library'
import {
  effortsOf,
  resolveConcretePick,
  STEP_HARNESSES,
  type WorkflowAgent,
} from '../workflow/picks'
import { isSelfHostRef, stepTargetSpecs } from '../workflow/remote'
import { fields, Refusal, StaleUndo } from './changes'

export const ASSIGN_WORKFLOW_STEPS = 'assign_workflow_steps'
const MAX_ASSIGNMENTS = 4 * MAX_WORKFLOW_STEPS
const nullableChoice = {
  anyOf: [{ type: 'string', minLength: 1, maxLength: 200 }, { type: 'null' }],
}

export const workflowStepsTool: Tool = {
  name: ASSIGN_WORKFLOW_STEPS,
  title: 'Assign workflow steps',
  description:
    'Only at the user’s request, pin agents, models and reasoning efforts in their workflow library. ' +
    'Use get_workflow for workflow and step IDs and list_agents for available choices. Set pin to null for Auto. ' +
    'Input steps are skipped. All changes save together or none do. Like change_settings, this can ask ' +
    'once or apply directly with Undo. If waiting, repeat the same call. Unstarted steps of running tasks ' +
    'use the new choices. Does not edit workflow files, change permissions or start tasks.',
  inputSchema: {
    type: 'object',
    properties: {
      changes: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_ASSIGNMENTS,
        items: {
          type: 'object',
          properties: {
            workflow_id: { type: 'string', minLength: 1, maxLength: 64 },
            step_id: { type: 'string', minLength: 1, maxLength: 64 },
            pin: {
              anyOf: [
                {
                  type: 'object',
                  properties: {
                    agent: { type: 'string' },
                    model: nullableChoice,
                    effort: nullableChoice,
                  },
                  required: ['agent', 'model', 'effort'],
                  additionalProperties: false,
                },
                { type: 'null' },
              ],
            },
          },
          required: ['workflow_id', 'step_id', 'pin'],
          additionalProperties: false,
        },
      },
    },
    required: ['changes'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}

export interface WorkflowStepsDeps {
  library(): WorkflowLibrary
  owner(sessionId: string): boolean
  agents(): WorkflowAgent[]
  selfHost(): { id: string; name: string }
  choiceNames?(
    pick: StepPick,
    includeProvider: boolean,
  ): { model: string | null; effort: string | null }
  translateEffort?(): Promise<boolean>
  recheck(): void
}

interface Assignment {
  workflowId: string
  stepId: string
  pick: StepPick | null
}

export function assignments(input: unknown): Assignment[] {
  const { changes } = fields(input, ['changes'])
  if (!Array.isArray(changes) || !changes.length || changes.length > MAX_ASSIGNMENTS) {
    throw new Refusal(`changes must list from 1 to ${MAX_ASSIGNMENTS} steps.`)
  }
  const seen = new Set<string>()
  return changes.map((change, i) => {
    const row = fields(change, ['workflow_id', 'step_id', 'pin'])
    const label = `changes[${i}] ${row.workflow_id}/${row.step_id}`
    try {
      const id = workflowId({ workflowId: row.workflow_id })
      const step = stepId({ stepId: row.step_id })
      const key = `${id}/${step}`
      if (seen.has(key)) throw new Refusal('Step named twice.')
      seen.add(key)
      const pin = row.pin === null ? null : fields(row.pin, ['agent', 'model', 'effort'])
      const pick = stepPickOf(pin && { agentId: pin.agent, model: pin.model, effort: pin.effort })
      return { workflowId: id, stepId: step, pick }
    } catch (error) {
      throw new Refusal(`${label}: ${(error as Error).message}`)
    }
  })
}

function checkPick(pick: StepPick, agents: WorkflowAgent[], label: string, choice: string): void {
  const agent = agents.find((a) => a.id === pick.agentId)
  if (!agent || agent.missing || agent.disabled || !STEP_HARNESSES.has(agent.harness)) {
    throw new Refusal(
      tSettings('agentSettings.workflow.unavailable', {
        label,
        agent: agent?.name || pick.agentId,
      }),
    )
  }
  if (pick.model !== null && !agent.models?.some((m) => m.value === pick.model)) {
    throw new Refusal(tSettings('agentSettings.workflow.model', { label, choice }))
  }
  const model = resolveConcretePick(pick, null, agent).model
  if (pick.effort !== null && !effortsOf(agent, model)?.includes(pick.effort)) {
    throw new Refusal(tSettings('agentSettings.workflow.effort', { label, choice }))
  }
}

/** Check both ends after all edits, including unchanged reviewers of a newly assigned step. */
function checkReviews(entry: WorkflowEntry, changed: Set<string>, agents: WorkflowAgent[]): void {
  for (const step of entry.workflow?.steps ?? []) {
    const review = entry.pins[step.id]
    if (!review) continue
    for (const id of step.reviewOf) {
      if (!changed.has(id) && !changed.has(step.id)) continue
      const work = entry.pins[id]
      if (!work || work.agentId !== review.agentId) continue
      const pair = { label: `${entry.id}/${step.id}`, step: `${entry.id}/${id}` }
      // An omitted model can inherit the starting session's model at run time.
      if (work.model === null || review.model === null) {
        throw new Refusal(tSettings('agentSettings.workflow.reviewModels', pair))
      }
      const models = agents.find((a) => a.id === work.agentId)?.models
      const modelId = (value: string) => models?.find((m) => m.value === value)?.modelId ?? value
      if (modelId(work.model) === modelId(review.model)) {
        throw new Refusal(tSettings('agentSettings.workflow.review', pair))
      }
    }
  }
}

// Include private overrides in the comparison without putting their contents on the card.
function pinHash(pick: StepPick | null): string {
  return workflowHash(JSON.stringify(pick, Object.keys(pick ?? {}).sort()))
}

// Keep the card's values scalar for older clients. Never take a permission or target from a card.
function valueOf(pick: StepPick | null): string | null {
  if (!pick) return null
  const { agentId, model, effort, fast, serviceTier } = pick
  return JSON.stringify({ agentId, model, effort, fast, serviceTier })
}

function choiceNames(
  pick: StepPick,
  agents: WorkflowAgent[],
  deps: WorkflowStepsDeps,
  includeProvider = false,
) {
  const agent = agents.find((a) => a.id === pick.agentId)
  const names = deps.choiceNames?.(pick, includeProvider)
  const listed = agent?.models?.find((m) => m.value === pick.model)?.name
  const model = names?.model && names.model !== pick.model ? names.model : listed
  return {
    agent: agent?.name || pick.agentId,
    model:
      (includeProvider ? model : model?.split('/').at(-1)) ||
      pick.model ||
      tSettings('agentSettings.workflow.defaultModel'),
    effort: names?.effort,
  }
}

// Use the workflow page's short model name and the user's translated effort levels.
function choiceText(
  pick: StepPick | null,
  agents: WorkflowAgent[],
  deps: WorkflowStepsDeps,
  translated: boolean,
  includeProvider: boolean,
): string {
  if (!pick) return tSettings('agentSettings.workflow.auto')
  const names = choiceNames(pick, agents, deps, includeProvider)
  let effort = tSettings('agentSettings.workflow.defaultEffort')
  if (pick.effort !== null) {
    const name = names.effort?.replace(/^thinking\s*:\s*/i, '')
    const level = namedEffortLevel(pick.effort) ?? namedEffortLevel(name)
    const controls = (currentLocale() === 'zh-CN' ? zhComposer : enComposer).controls
    if (level && translated) effort = controls.effortLevels[level]
    else if (name && name !== pick.effort) effort = name
    else if (/^default$/i.test(pick.effort)) effort = controls.effortDefault
    else effort = formatEffortLabel(pick.effort) ?? pick.effort
  }
  return [names.agent, names.model, effort].join(' · ')
}

function writePin(entry: WorkflowEntry, id: string, pick: StepPick | null): void {
  if (pick) entry.pins[id] = { ...entry.pins[id], ...pick }
  else delete entry.pins[id]
}

function changePin(
  entry: WorkflowEntry,
  step: WorkflowStep,
  pick: StepPick | null,
  agents: WorkflowAgent[],
  self: { id: string; name: string },
  choice: string,
) {
  const { id } = step
  const label = `${entry.id}/${id}`
  const { host } = stepTargetSpecs({ pins: {} }, step, entry.pins)
  if (!isSelfHostRef(host, self.id, self.name)) {
    throw new Refusal(tSettings('agentSettings.workflow.remote', { label }))
  }
  const old = entry.pins[id]
  if (pick) {
    checkPick(pick, agents, label, choice)
  } else if (old?.permissionMode || old?.host !== undefined || old?.project !== undefined) {
    throw new Refusal(tSettings('agentSettings.workflow.override', { label }))
  }
  writePin(entry, id, pick)
}

export async function previewSteps(deps: WorkflowStepsDeps, changes: Assignment[]) {
  const library = deps.library()
  const ids = [...new Set(changes.map((c) => c.workflowId))]
  const entries = await Promise.all(ids.map(async (id) => (await library.read(id)).entry))
  const translated = currentLocale() !== 'en' && ((await deps.translateEffort?.()) ?? true)
  const agents = deps.agents()
  const shortModel = (pick: StepPick | null) => pick && choiceNames(pick, agents, deps).model
  const text = (pick: StepPick | null, includeProvider: boolean) =>
    choiceText(pick, agents, deps, translated, includeProvider)
  const provider = (pick: StepPick | null) =>
    decodeProviderModelChoice(pick?.model ?? '')?.providerId
  const items: SettingChangeItem[] = []
  const skipped: string[] = []
  for (const entry of entries) {
    const changed = new Set<string>()
    for (const change of changes) {
      if (change.workflowId !== entry.id) continue
      const { workflowId, stepId, pick } = change
      const label = `${workflowId}/${stepId}`
      const workflow = entry.workflow
      const step = workflow?.steps.find((s) => s.id === stepId)
      if (!workflow || !step || !usableWorkflow(entry)) {
        throw new Refusal(tSettings('agentSettings.workflow.invalid', { label }))
      }
      if (step.by !== 'agent') {
        skipped.push(label)
        continue
      }
      const before = entry.pins[stepId] ?? null
      const expand =
        provider(before) !== provider(pick) ||
        (before?.model !== pick?.model && shortModel(before) === shortModel(pick))
      const choice = text(pick, expand)
      changePin(entry, step, pick, agents, deps.selfHost(), choice)
      const after = entry.pins[stepId] ?? null
      const fromHash = pinHash(before)
      const toHash = pinHash(after)
      if (fromHash === toHash) continue
      changed.add(stepId)
      const name = stepName(workflow, stepId, currentLocale())
      const duplicate = workflow.steps.some(
        (s) => s.id !== stepId && stepName(workflow, s.id, currentLocale()) === name,
      )
      items.push({
        id: `workflow-step:${label}`,
        workflowStep: { workflowId, stepId, hash: entry.hash, fromHash, toHash },
        place: workflowText(workflow, currentLocale()).name,
        name: duplicate ? stepPrefixOf(workflow, stepId, currentLocale()) : name,
        from: { value: valueOf(before), text: text(before, expand) },
        to: { value: valueOf(after), text: choice },
        section: 'workflows',
        item: null,
        row: 'workflow-auto',
      })
    }
    checkReviews(entry, changed, agents)
  }
  // Only workflows with actual changes appear on the card.
  for (const [place, rows] of Map.groupBy(items, (item) => item.place)) {
    if (new Set(rows.map((row) => row.workflowStep?.workflowId)).size < 2) continue
    for (const row of rows) {
      const entry = entries.find((e) => e.id === row.workflowStep?.workflowId)
      if (entry) row.place = `${place} (${basename(entry.file)})`
    }
  }
  const last = items.at(-1)
  if (last) last.warning = tSettings('agentSettings.workflow.running')
  return { items, skipped }
}

export async function applySteps(
  deps: WorkflowStepsDeps,
  items: readonly SettingChangeItem[],
  authorize: (() => void) | 'undo',
): Promise<void> {
  const rows = items.map((item) => {
    const meta = item.workflowStep
    if (!meta) throw new Refusal('Expected a workflow step.')
    const id = workflowId(meta)
    const step = stepId(meta)
    const beforeHash = authorize === 'undo' ? meta.toHash : meta.fromHash
    const after = authorize === 'undo' ? item.from : item.to
    const pick: unknown = typeof after.value === 'string' ? JSON.parse(after.value) : after.value
    if ((pick !== null && !isStepPick(pick)) || valueOf(pick) !== after.value) {
      throw new Refusal('Invalid workflow pin.')
    }
    return { id, step, hash: meta.hash, beforeHash, pick, choice: after.text }
  })
  await deps.library().editPins([...new Set(rows.map((row) => row.id))], (entries) => {
    if (authorize !== 'undo') authorize()
    const agents = authorize === 'undo' ? [] : deps.agents()
    for (const entry of entries) {
      const changed = new Set<string>()
      for (const row of rows) {
        if (row.id !== entry.id) continue
        const label = `${entry.id}/${row.step}`
        const step = entry.workflow?.steps.find((s) => s.id === row.step)
        if (
          entry.hash !== row.hash ||
          step?.by !== 'agent' ||
          pinHash(entry.pins[row.step] ?? null) !== row.beforeHash
        ) {
          const message = tSettings('agentSettings.workflow.stale', { label })
          throw authorize === 'undo' ? new StaleUndo(message) : new Refusal(message)
        }
        if (authorize === 'undo') {
          writePin(entry, row.step, row.pick)
          continue
        }
        if (!usableWorkflow(entry))
          throw new Refusal(tSettings('agentSettings.workflow.invalid', { label }))
        changePin(entry, step, row.pick, agents, deps.selfHost(), row.choice)
        changed.add(row.step)
      }
      if (authorize !== 'undo') checkReviews(entry, changed, agents)
    }
  })
  deps.recheck()
}
