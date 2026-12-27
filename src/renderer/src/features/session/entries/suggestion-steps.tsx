import { memo, useMemo, type ReactNode, type Ref } from 'react'
import { SparklesIcon, UserIcon, ViewIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  isLocalHostAlias,
  stepModeOf,
  type SuggestedTool,
  type Workflow,
  type WorkflowStep,
} from '@shared/workflow'
import type { AgentId } from '@shared/thread'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { HoverCard, HoverCardTrigger } from '@renderer/components/ui/hover-card'
import { Glyph } from '@renderer/features/shell/glyph'
import { rowsOf } from '@renderer/features/tasks/flow-layout'
import { StepTip } from '@renderer/features/tasks/workflow-chart'
import { agentName as nameOfAgent } from '@renderer/stores/agents'
import { localStepName } from '../new-session/workflow-picks'
import './suggestion-steps.css'

/**
 * A suggested workflow at a glance: its steps from left to right, who does each under its name.
 * Steps that run at the same time share a place. What sends work back shows once it runs.
 */
export const SuggestionSteps = memo(function SuggestionSteps({
  workflow,
  agentId,
  agentName,
  lockedAgentId,
  hostId,
  tools,
  chartRef,
}: {
  workflow: Workflow
  /** The agent that goes on with the first step. */
  agentId: AgentId
  agentName: string
  /** Every step's agent, when the user settled on one. */
  lockedAgentId: AgentId | null
  hostId: string | null
  tools: readonly SuggestedTool[]
  chartRef: Ref<HTMLDivElement>
}) {
  const places = useMemo(() => {
    const rows = rowsOf(workflow)
    const at: { step: WorkflowStep; index: number }[][] = []
    workflow.steps.forEach((step, index) => {
      ;(at[rows.get(step.id)!] ??= []).push({ step, index })
    })
    return at
  }, [workflow])
  return (
    <div className="k-sgs">
      <div ref={chartRef}>
        <ol data-cols={Math.min(4, places.length)}>
          {places.map((steps, i) => (
            <li key={steps[0]!.step.id}>
              <div>
                {steps.map(({ step, index }) => (
                  <Step
                    key={step.id}
                    workflow={workflow}
                    step={step}
                    index={index}
                    agentId={agentId}
                    agentName={agentName}
                    lockedAgentId={lockedAgentId}
                    hostId={hostId}
                    tools={tools}
                  />
                ))}
              </div>
              {i < places.length - 1 && <i aria-hidden />}
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
})

function Step({
  workflow,
  step,
  index,
  agentId,
  agentName,
  lockedAgentId,
  hostId,
  tools,
}: {
  workflow: Workflow
  step: WorkflowStep
  index: number
  agentId: AgentId
  agentName: string
  lockedAgentId: AgentId | null
  hostId: string | null
  tools: readonly SuggestedTool[]
}) {
  const { t } = useTranslation(['session', 'tasks'])
  const yours = stepModeOf(step) === 'input'
  const known = yours ? null : (lockedAgentId ?? (index === 0 ? agentId : null))
  const mark: ReactNode = known ? (
    <AgentMark agent={known} size={13} hostId={hostId} />
  ) : (
    <Glyph icon={yours ? UserIcon : SparklesIcon} size={13} />
  )
  const who = yours
    ? t('workflow.card.node.yours')
    : lockedAgentId
      ? nameOfAgent(lockedAgentId, hostId)
      : step.reviewOf.length > 0
        ? t('workflow.card.node.other')
        : step.host && !isLocalHostAlias(step.host)
          ? t('tasks:flow.onHost', { host: step.host })
          : known
            ? agentName
            : t('workflow.card.node.auto')
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={250}
        closeDelay={0}
        render={<span tabIndex={0} className="k-sgs__step" />}
      >
        <span className="k-sgs__mark">{mark}</span>
        <span className="k-sgs__text">
          <b>{localStepName(workflow, step.id)}</b>
          <small>{who}</small>
        </span>
        {step.youReview && !yours && (
          <span className="k-sgs__see" title={t('workflow.card.node.see')}>
            <Glyph icon={ViewIcon} size={13} />
          </span>
        )}
      </HoverCardTrigger>
      <StepTip
        workflow={workflow}
        tools={tools}
        step={step}
        index={index}
        agentId={agentId}
        agentName={agentName}
        doer={lockedAgentId ? nameOfAgent(lockedAgentId, hostId) : undefined}
        side="top"
      />
    </HoverCard>
  )
}
