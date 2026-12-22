// What a computer wrote, in the language shown here, by the key or code and params it sends beside
// its own text: another computer may write in another language, and what this one wrote stays as
// it was. Called as the text is shown, so that it follows a switch of language.

import type { AgentStatus } from '@shared/agent-host'
import { isPortError, PortRequestError } from '@shared/port-rpc'
import { codedText, listText, marketReason, ruleText, templateText } from '@shared/template-text'
import type { PermissionOption, ToolContent, TurnWaitState } from '@shared/thread'
import type { WorkflowProblem } from '@shared/workflow'
import { currentLocale } from './i18n'

/** A computer's `text`, by the code beside it where this version knows it. */
export function hostWords<T extends string | null | undefined>(
  text: T,
  code: string | null | undefined,
  params?: unknown,
): string | T {
  return codedText(text, code, params, currentLocale())
}

/** The text of a computer's refusal, by the reason it gives. */
export function refusalWords(text: string, refusal: unknown): string {
  const data = (refusal as { data?: { reason?: string; params?: unknown } } | null)?.data
  return hostWords(text, data?.reason, data?.params)
}

/** Why an agent cannot run, or how to install it. */
export function statusDetail(
  status: Pick<AgentStatus, 'detail' | 'detailTemplate'>,
): string | null {
  return templateText(status.detailTemplate, currentLocale()) ?? status.detail
}

/** What is wrong in a workflow's file, or null without a problem. */
export function problemText(problem: WorkflowProblem): string
export function problemText(problem: WorkflowProblem | undefined): string | null
export function problemText(problem: WorkflowProblem | undefined): string | null {
  return problem ? hostWords(problem.message, problem.code, problem.params) : null
}

/** What a permission's option is called: one that is remembered says what it covers. */
export function optionName(option: Pick<PermissionOption, 'name' | 'ruleMeta'>): string {
  return ruleText(option.ruleMeta, currentLocale()) ?? option.name
}

/** What a tool's text says: the access an agent asks for is a list, worded here. */
export function toolText(content: Extract<ToolContent, { type: 'markdown' }>): string {
  return listText(content.permissionLines, currentLocale()) ?? content.markdown
}

/** Why the model is asked again, with the status its provider answered. */
export function retryReason(wait: TurnWaitState): string | undefined {
  const words = templateText(wait.errorTemplate, currentLocale())
  if (words === null) return wait.error
  const { httpStatus: status } = wait
  return typeof status !== 'number' || words.includes(`${status}`)
    ? words
    : `${words} · HTTP ${status}`
}

/**
 * What another computer's Marketplace is asked, with the language to answer in. An empty request
 * says none, as an older computer takes no params there.
 */
export function marketParams<T>(params: T): T {
  return typeof params === 'object' && params !== null && Object.keys(params).length > 0
    ? { ...params, locale: currentLocale() }
    : params
}

/** What it refused, which names the service's code, with the reason the code stands for. */
export function marketRefusal(refusal: unknown): unknown {
  if (!isPortError(refusal)) return refusal
  const data = refusal.data as { code?: unknown } | null | undefined
  const reason = marketReason(data?.code)
  return reason === null
    ? refusal
    : new PortRequestError({ ...refusal, message: refusal.message, data: { ...data, reason } })
}
