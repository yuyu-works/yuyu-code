import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { SettingChangeItem } from '@shared/thread'
import {
  MAX_WORKFLOW_STEPS,
  stepName,
  usableWorkflow,
  workflowText,
  type StepPick,
  type WorkflowEntry,
} from '@shared/workflow'
import { currentLocale, tSettings } from '../i18n'
import { stepId, stepPickOf, workflowId } from '../validate/workflows'
import type { WorkflowLibrary } from '../workflow/library'
import {
  effortsOf,
  resolveConcretePick,
  STEP_HARNESSES,
  type WorkflowAgent,
} from '../workflow/picks'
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

function checkPick(pick: StepPick, agents: WorkflowAgent[], label: string): void {
  const agent = agents.find((a) => a.id === pick.agentId)
  if (!agent || agent.missing || agent.disabled || !STEP_HARNESSES.has(agent.harness)) {
    throw new Refusal(
      tSettings('agentSettings.workflow.unavailable', { label, agent: pick.agentId }),
    )
  }
  if (pick.model !== null && !agent.models?.some((m) => m.value === pick.model)) {
    throw new Refusal(tSettings('agentSettings.workflow.model', { label, model: pick.model }))
  }
  const model = resolveConcretePick(pick, null, agent).model
  if (pick.effort !== null && !effortsOf(agent, model)?.includes(pick.effort)) {
    throw new Refusal(tSettings('agentSettings.workflow.effort', { label, effort: pick.effort }))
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
      const agent = agents.find((a) => a.id === work.agentId)
      if (
        resolveConcretePick(review, null, agent).model ===
        resolveConcretePick(work, null, agent).model
      ) {
        throw new Refusal(
          tSettings('agentSettings.workflow.review', {
            label: `${entry.id}/${step.id}`,
            step: id,
          }),
        )
      }
    }
  }
}

// Keep the card's values scalar for older clients. Never take a permission or target from a card.
function valueOf(pick: StepPick | null): string | null {
  if (!pick) return null
  const { agentId, model, effort, fast, serviceTier } = pick
  return JSON.stringify({ agentId, model, effort, fast, serviceTier })
}

function cardValue(pick: StepPick | null) {
  return {
    value: valueOf(pick),
    text: pick
      ? [
          pick.agentId,
          pick.model ?? tSettings('agentSettings.workflow.defaultModel'),
          pick.effort ?? tSettings('agentSettings.workflow.defaultEffort'),
        ].join(' · ')
      : tSettings('agentSettings.workflow.auto'),
  }
}

function changePin(
  entry: WorkflowEntry,
  id: string,
  pick: StepPick | null,
  agents: WorkflowAgent[],
) {
  const label = `${entry.id}/${id}`
  const old = entry.pins[id]
  if (pick) {
    checkPick(pick, agents, label)
    entry.pins[id] = { ...old, ...pick }
  } else {
    if (old?.permissionMode || old?.host !== undefined || old?.project !== undefined) {
      throw new Refusal(tSettings('agentSettings.workflow.override', { label }))
    }
    delete entry.pins[id]
  }
}

export async function previewSteps(deps: WorkflowStepsDeps, changes: Assignment[]) {
  const library = deps.library()
  const ids = [...new Set(changes.map((c) => c.workflowId))]
  const entries = await Promise.all(ids.map(async (id) => (await library.read(id)).entry))
  const agents = deps.agents()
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
      changePin(entry, stepId, pick, agents)
      const after = entry.pins[stepId] ?? null
      if (valueOf(before) === valueOf(after)) continue
      changed.add(stepId)
      items.push({
        id: `workflow-step:${label}`,
        workflowStep: { workflowId, stepId, hash: entry.hash },
        place: workflowText(workflow, currentLocale()).name,
        name: `${stepName(workflow, stepId, currentLocale())} (${label})`,
        from: cardValue(before),
        to: cardValue(after),
        section: 'workflows',
        item: null,
        row: 'workflow-auto',
      })
    }
    checkReviews(entry, changed, agents)
  }
  if (items[0]) items[0].warning = tSettings('agentSettings.workflow.running')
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
    const before = authorize === 'undo' ? item.to : item.from
    const after = authorize === 'undo' ? item.from : item.to
    const pick = stepPickOf(typeof after.value === 'string' ? JSON.parse(after.value) : after.value)
    if (valueOf(pick) !== after.value) throw new Refusal('Invalid workflow pin.')
    return { id, step, hash: meta.hash, before: before.value, pick }
  })
  await deps.library().editPins([...new Set(rows.map((row) => row.id))], (entries) => {
    if (authorize !== 'undo') authorize()
    const agents = deps.agents()
    for (const entry of entries) {
      const changed = new Set<string>()
      for (const row of rows) {
        if (row.id !== entry.id) continue
        const label = `${entry.id}/${row.step}`
        if (
          entry.hash !== row.hash ||
          !entry.workflow?.steps.some((s) => s.id === row.step && s.by === 'agent') ||
          valueOf(entry.pins[row.step] ?? null) !== row.before
        ) {
          const message = tSettings('agentSettings.workflow.stale', { label })
          throw authorize === 'undo' ? new StaleUndo(message) : new Refusal(message)
        }
        if (!usableWorkflow(entry))
          throw new Refusal(tSettings('agentSettings.workflow.invalid', { label }))
        changePin(entry, row.step, row.pick, agents)
        changed.add(row.step)
      }
      checkReviews(entry, changed, agents)
    }
  })
  deps.recheck()
}
