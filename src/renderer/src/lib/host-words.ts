// What a computer wrote, in the language shown here, by the key or code and params it sends beside
// its own text: another computer may write in another language, and what this one wrote stays as
// it was. Called as the text is shown, so that it follows a switch of language.

import type { AgentStatus } from '@shared/agent-host'
import type { BotRequest } from '@shared/bots'
import type { MessageTemplate } from '@shared/message-templates'
import { isPortError, PortRequestError } from '@shared/port-rpc'
import { codedText, listText, marketReason, ruleText, templateText } from '@shared/template-text'
import type {
  ConfigOption,
  PermissionOption,
  ToolContent,
  ToolKind,
  TurnWaitState,
} from '@shared/thread'
import type { WorkflowProblem } from '@shared/workflow'
import { displayToolTitle } from '@shared/yuyu/tool-labels'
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

interface Named {
  name: string
  nameTemplate?: MessageTemplate
}

/** What a menu calls an option or one of its choices, such as a permission mode. */
export function nameWords(item: Named): string
export function nameWords(item: Partial<Named>): string | undefined
export function nameWords(item: Partial<Named>): string | undefined {
  return templateText(item.nameTemplate, currentLocale()) ?? item.name
}

/** What it says the option or the choice does. */
export function descriptionWords(item: {
  description?: string
  descriptionTemplate?: MessageTemplate
}): string | undefined {
  return templateText(item.descriptionTemplate, currentLocale()) ?? item.description
}

/** What a menu calls `value`, or null for one it does not list. */
export function choiceWords(
  option: Pick<ConfigOption, 'choices'> | undefined,
  value: ConfigOption['value'] | undefined,
): string | null {
  const choice = option?.choices?.find((each) => each.value === value)
  return choice ? nameWords(choice) : null
}

const GENERIC_REJECT_ALWAYS =
  /^(?:always\s+(?:reject|deny|decline)|(?:reject|deny|decline)\s+always)$/i

/** True when a `reject_always` option uses generic wording instead of naming a specific scope. */
export function isGenericRejectAlwaysOption(
  option: Pick<PermissionOption, 'kind' | 'name' | 'nameTemplate' | 'ruleMeta'>,
): boolean {
  if (option.kind !== 'reject_always' || option.ruleMeta) return false
  return GENERIC_REJECT_ALWAYS.test(nameWords(option).trim())
}

/** What a permission's option is called: one that is remembered says what it covers. */
export function optionName(
  option: Pick<PermissionOption, 'name' | 'nameTemplate' | 'ruleMeta'>,
): string {
  return ruleText(option.ruleMeta, currentLocale()) ?? nameWords(option)
}

/** What a tool's call is titled, by Kettu's own tools or by the agent. */
export function toolTitle(tool: {
  title: string
  titleTemplate?: MessageTemplate | null
  toolKind?: ToolKind | null
  rawInput?: string
}): string {
  const locale = currentLocale()
  return (
    templateText(tool.titleTemplate, locale) ??
    displayToolTitle(tool.title, locale, { toolKind: tool.toolKind, rawInput: tool.rawInput })
  )
}

/** What a Bot's job waits on the user for, or null for one that says nothing. */
export function waitingWords(
  request: Pick<BotRequest, 'waitingTitle' | 'waitingTitleTemplate'>,
): string | null {
  const { waitingTitle: title, waitingTitleTemplate: titleTemplate } = request
  return title ? toolTitle({ title, titleTemplate }) : null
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
