import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { inspectWorkflowYaml } from '@shared/workflow-ast'
import { applyLanguage } from '@renderer/lib/i18n'
import { WorkflowBlueprint } from './workflow-blueprint'
import { WorkflowStepInspector } from './workflow-step-inspector'

vi.mock('@renderer/lib/platform', () => ({
  platform: 'darwin',
  isMac: true,
  isWeb: false,
  TITLE_ROW: 44,
}))

const workflow = inspectWorkflowYaml(`format: 2
name: Review a change
description: Implement and review a change.
steps:
  - id: implement
    name: Implement
    prompt: Make the change.
    next: review
  - id: review
    name: Review
    prompt: Check the change.
    next: done
`).view!.workflow!
const sessionPick = { agentId: 'codex', model: null, effort: null } as const

it.each([
  ['en', 'Step 2 · Review', '1 agent', '2 agents'],
  ['zh-CN', '第 2 步 · Review', '1 个智能体', '2 个智能体'],
] as const)('renders workflow step titles and agent counts in %s', (language, title, one, two) => {
  applyLanguage(language)
  const step = workflow.steps[1]!
  const shared = { hostId: null, draftScopeKey: null, sessionPick }
  const inspector = renderToStaticMarkup(
    createElement(WorkflowStepInspector, {
      ...shared,
      step,
      stepIndex: 1,
      stepTitle: step.name,
      workflowPin: null,
      draftPin: null,
    }),
  )
  expect.soft(inspector).not.toMatch(/{{[^{}]+}}/)
  expect.soft(inspector).toContain(title)

  for (const [agentId, expected] of [
    ['codex', one],
    ['claude-code', two],
  ] as const) {
    const blueprint = renderToStaticMarkup(
      createElement(WorkflowBlueprint, {
        ...shared,
        workflow,
        workflowId: null,
        workflowLabel: workflow.name,
        workflowPins: { implement: sessionPick, review: { ...sessionPick, agentId } },
        draftPins: {},
      }),
    )
    expect.soft(blueprint).not.toMatch(/{{[^{}]+}}/)
    expect.soft(blueprint).toContain(`>${expected}<`)
  }
})
