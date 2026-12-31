// The requests `codex app-server` sends for the user to answer, as Kettu's permission requests:
// each option is a decision the request lists, under the option ids codex-acp used.

import { approvalInputOf, commandFields } from '@shared/command-input'
import { template } from '@shared/message-templates'
import type {
  FormValues,
  PendingPermission,
  PendingQuestion,
  PermissionKind,
  QuestionAnswer,
  ToolEntry,
} from '@shared/thread'
import { commandSteps, unsafeArgvPrefix, unsafeCommand } from '../command-safety'
import {
  optionAnswer,
  type OptionAnswer,
  type PermissionAnswer,
  type PermissionRequest,
  type SessionTarget,
} from '../connection'
import { formFields, isWebUrl } from '../elicitation'
import { named, t, titled } from '../i18n'
import { answerWords } from '../question-answers'
import { SERVICE_NAME } from '../service-name'
import {
  commandInputOf,
  findActiveToolEntryId,
  type MapperContext,
  type MapperOutput,
} from '../session-updates'
import { askedAccess } from './asked-access'
import { replyText, type AsyncQuestionItem, type QuestionReply } from './async-questions'
import { commandFacts, type ThreadMapper } from './mapper'
import type {
  CommandExecutionApprovalDecision,
  CommandExecutionRequestApprovalParams,
  FileChangeRequestApprovalParams,
  JsonValue,
  McpServerElicitationRequestParams,
  PermissionsRequestApprovalParams,
  RequestId,
  ToolRequestUserInputParams,
} from './protocol'

type Option = PendingPermission['options'][number]

/** A request for the user and what each answer sends back. */
export interface Approval {
  request: PermissionRequest
  respond(answer: OptionAnswer): unknown
  /** What a reply to the request's questions sends back, for a request that carries them. */
  answerQuestions?(answers: QuestionAnswer[]): unknown
  /** What a submitted form sends back, for a request that carries one. */
  answerForm?(values: FormValues): unknown
  /** The status its entry takes once answered, for a request no item of Codex's settles. */
  settled?(answer: PermissionAnswer): ToolEntry['status']
}

/** One Codex item can have several unanswered requests. Keep the original tool binding for
 * item updates, giving each overlapping prompt a private entry in the same thread. */
export function approvalContext(
  ctx: MapperContext,
  itemId: unknown,
  pending: ReadonlySet<Approval> | undefined,
): MapperContext {
  if (typeof itemId !== 'string' || !itemId) return ctx
  if (!pending || ![...pending].some((a) => a.request.toolCallId === itemId)) return ctx
  const tools = new Map([[itemId, ctx.nextId()]])
  return { ...ctx, scope: { ...ctx.scope, tools } }
}

export function settleApproval(
  target: SessionTarget,
  mapper: ThreadMapper,
  approval: Approval,
  answer: PermissionAnswer,
  separate: boolean,
  autoOption?: Option,
): void {
  const { toolCallId, toolEntryId, options } = approval.request
  if (separate) {
    // Only the original tool will receive item/completed. This entry represents the prompt.
    if (target.context().thread.byId[toolEntryId]?.kind !== 'tool') return
    const choice = optionAnswer(answer)
    const kind = choice !== 'cancelled' && options.find((o) => o.id === choice.optionId)?.kind
    const status =
      approval.settled?.(answer) ??
      (kind === 'allow_once' || kind === 'allow_always' ? 'completed' : 'cancelled')
    const changes = autoOption
      ? { status, permissionResult: { optionId: autoOption.id, kind: autoOption.kind } }
      : { status }
    target.apply({ patches: [{ op: 'entry.update', id: toolEntryId, changes }], effects: [] })
  } else if (approval.settled) {
    const out = output()
    mapper.tool(target.context(), out, toolCallId, { status: approval.settled(answer) })
    target.apply(out)
  }
}

const KIND_ORDER: Record<PermissionKind, number> = {
  allow_once: 0,
  allow_always: 1,
  reject_once: 2,
  reject_always: 3,
}

// Stopping to say what to do instead comes before denying and going on, as the cards put it.
const rank = (option: Option): number =>
  KIND_ORDER[option.kind] - (option.id === 'cancel' ? 0.5 : 0)

function ordered(options: Option[]): Option[] {
  return options
    .map((option, index) => ({ option, index }))
    .sort((a, b) => rank(a.option) - rank(b.option) || a.index - b.index)
    .map(({ option }) => option)
}

function output(): MapperOutput {
  return { patches: [], effects: [] }
}

/** A request's options: only those for this time when its card cannot list all that they give. */
function offered(
  options: Option[],
  unlisted: boolean,
): Pick<PermissionRequest, 'options' | 'risk' | 'unlisted'> {
  if (!unlisted) return { options }
  const once = options.filter((option) => option.kind !== 'allow_always')
  return { options: once, risk: 'risky', unlisted: true }
}

/**
 * Whether a command is one never to allow for the session: the script inside the shell Codex runs
 * it in, as it reports `/bin/zsh -lc '...'`, or the command itself. Unsafe when there is none.
 */
export function unsafeSessionCommand(command: string | null | undefined): boolean {
  if (!command) return true
  const steps = commandSteps(command)
  const [shell, flag, script, ...more] = steps?.length === 1 ? steps[0]! : []
  if (
    shell !== undefined &&
    /(?:^|\/)(?:bash|zsh|sh)$/.test(shell) &&
    (flag === '-c' || flag === '-lc') &&
    script !== undefined &&
    more.length === 0
  ) {
    return unsafeCommand(script)
  }
  return unsafeCommand(command)
}

/** An option for a decision; null for one to leave out, such as remembering an unsafe command. */
function commandOption(
  decision: CommandExecutionApprovalDecision,
  index: number,
  unsafe: boolean,
): { option: Option; decision: CommandExecutionApprovalDecision } | null {
  if (decision === 'accept') {
    return {
      option: { id: 'allow_once', ...named('codex.approval.allowOnce'), kind: 'allow_once' },
      decision,
    }
  }
  if (decision === 'acceptForSession') {
    if (unsafe) return null
    return {
      option: {
        id: 'allow_for_session',
        ...named('codex.approval.allowSession'),
        kind: 'allow_always',
      },
      decision,
    }
  }
  if (decision === 'decline') {
    return {
      option: { id: 'decline', ...named('codex.approval.decline'), kind: 'reject_once' },
      decision,
    }
  }
  if (decision === 'cancel') {
    return {
      option: { id: 'cancel', ...named('codex.approval.cancel'), kind: 'reject_once' },
      decision,
    }
  }
  if ('acceptWithExecpolicyAmendment' in decision) {
    const words = decision.acceptWithExecpolicyAmendment.execpolicy_amendment
    if (unsafeArgvPrefix(words)) return null
    return {
      option: {
        id: 'accept_execpolicy_amendment',
        ruleMeta: { label: template('codex.approval.allowPrefix', { command: words.join(' ') }) },
        name: t('codex.approval.allowPrefix', { command: words.join(' ') }),
        kind: 'allow_always',
      },
      decision,
    }
  }
  if ('applyNetworkPolicyAmendment' in decision) {
    const amendment = decision.applyNetworkPolicyAmendment.network_policy_amendment
    const allow = amendment.action === 'allow'
    return {
      option: {
        id: `apply_network_policy_amendment:${index}`,
        ruleMeta: {
          label: template(allow ? 'codex.approval.allowHost' : 'codex.approval.denyHost', {
            host: amendment.host,
          }),
        },
        name: t(allow ? 'codex.approval.allowHost' : 'codex.approval.denyHost', {
          host: amendment.host,
        }),
        kind: allow ? 'allow_always' : 'reject_always',
      },
      decision,
    }
  }
  return null
}

/** The decisions to offer when the request lists none, as Codex's own clients do. */
function commandDecisions(
  params: CommandExecutionRequestApprovalParams,
): CommandExecutionApprovalDecision[] {
  if (params.availableDecisions && params.availableDecisions.length > 0)
    return params.availableDecisions
  if (params.additionalPermissions) return ['accept', 'cancel']
  const decisions: CommandExecutionApprovalDecision[] = ['accept', 'acceptForSession']
  if (params.proposedExecpolicyAmendment?.length) {
    decisions.push({
      acceptWithExecpolicyAmendment: { execpolicy_amendment: params.proposedExecpolicyAmendment },
    })
  }
  for (const amendment of params.proposedNetworkPolicyAmendments ?? []) {
    decisions.push({ applyNetworkPolicyAmendment: { network_policy_amendment: amendment } })
  }
  return [...decisions, 'decline', 'cancel']
}

export function commandApproval(
  params: CommandExecutionRequestApprovalParams,
  mapper: ThreadMapper,
  ctx: MapperContext,
  original = ctx,
): Approval {
  const out = output()
  const network = params.networkApprovalContext
  const started = findActiveToolEntryId(ctx, params.itemId)
  const source = original === ctx ? started : findActiveToolEntryId(original, params.itemId)
  const existing = source ? ctx.thread.byId[source] : undefined
  const facts = params.command
    ? commandFacts(params.command, params.cwd ?? '', params.commandActions)
    : original !== ctx && existing?.kind === 'tool'
      ? existing
      : null
  const access = askedAccess(params.additionalPermissions)
  const content = [
    ...(network
      ? [
          {
            type: 'markdown' as const,
            markdown: t('codex.approval.networkHost', network),
            permissionLines: [template('codex.approval.networkHost', network)],
          },
        ]
      : []),
    ...access.content,
  ]
  // Codex builds the RPC envelope. Only its execution fields belong on the command card.
  const input: Record<string, unknown> = {
    command: params.command,
    cwd: params.cwd,
    networkApprovalContext: network ?? undefined,
    additionalPermissions: params.additionalPermissions ?? undefined,
  }
  if (params.environmentId != null && params.environmentId !== 'local') {
    input.environmentId = params.environmentId
  }
  if (params.kind && params.kind !== 'command') input.kind = params.kind
  // A running command can ask for approval with only part of its original input.
  const previous = existing?.kind === 'tool' ? existing.commandInput : null
  if (existing?.kind === 'tool') {
    const fields = previous ? commandFields(approvalInputOf(existing)) : null
    input.command ??= fields?.command ?? existing.rawInput
    if (fields?.cwd != null) input.cwd ??= fields.cwd
  }
  const commandInput = commandInputOf(
    input,
    ctx.cwd ?? ctx.thread.session.projectPath,
    ctx.platform,
    facts?.rawInput ?? (existing?.kind === 'tool' ? existing.rawInput : undefined) ?? null,
  )
  const entryId = mapper.tool(ctx, out, params.itemId, {
    ...(commandInput || (previous && (params.cwd != null || params.environmentId != null))
      ? { commandInput }
      : {}),
    ...(facts?.rawInput !== undefined ? { rawInput: facts.rawInput } : {}),
    ...(!started && {
      ...(network
        ? titled('codex.approval.networkTitle', network)
        : { title: facts?.title ?? t('codex.tool.runCommand') }),
      toolKind: facts?.toolKind ?? 'execute',
      status: 'pending',
      locations: facts?.locations ?? [],
    }),
    ...(content.length > 0 ? { content } : {}),
    ...(params.reason ? { description: params.reason } : {}),
  })
  const unsafe = unsafeSessionCommand(params.command)
  const choices = commandDecisions(params)
    .map((decision, index) => commandOption(decision, index, unsafe))
    .filter((choice) => choice !== null)
  const options = ordered(choices.map((choice) => choice.option))
  return {
    request: {
      toolCallId: params.itemId,
      toolEntryId: entryId,
      output: out,
      ...offered(options, access.unlisted),
    },
    respond: (answer) => {
      const chosen =
        answer === 'cancelled'
          ? null
          : choices.find((choice) => choice.option.id === answer.optionId)
      return { decision: chosen?.decision ?? 'cancel' }
    },
  }
}

export function fileChangeApproval(
  params: FileChangeRequestApprovalParams,
  mapper: ThreadMapper,
  ctx: MapperContext,
): Approval {
  const out = output()
  const started = findActiveToolEntryId(ctx, params.itemId) !== null
  const entryId = mapper.tool(ctx, out, params.itemId, {
    ...(started ? {} : { title: t('codex.tool.editFiles'), toolKind: 'edit', status: 'pending' }),
    ...(params.reason ? { description: params.reason } : {}),
  })
  const options: Option[] = ordered([
    { id: 'allow_once', ...named('codex.approval.allowEdit'), kind: 'allow_once' },
    { id: 'allow_for_session', ...named('codex.approval.allowSession'), kind: 'allow_always' },
    { id: 'decline', ...named('codex.approval.decline'), kind: 'reject_once' },
    { id: 'cancel', ...named('codex.approval.cancel'), kind: 'reject_once' },
  ])
  const decisions: Record<string, string> = {
    allow_once: 'accept',
    allow_for_session: 'acceptForSession',
    decline: 'decline',
    cancel: 'cancel',
  }
  return {
    request: { toolCallId: params.itemId, toolEntryId: entryId, output: out, options },
    respond: (answer) => ({
      decision: answer === 'cancelled' ? 'cancel' : (decisions[answer.optionId] ?? 'cancel'),
    }),
  }
}

export function permissionsApproval(
  params: PermissionsRequestApprovalParams,
  mapper: ThreadMapper,
  ctx: MapperContext,
): Approval {
  const out = output()
  const access = askedAccess(params.permissions, true)
  const entryId = mapper.tool(ctx, out, params.itemId, {
    ...titled('codex.approval.permissionsTitle'),
    // Never an edit or a command, so a routine's scope never answers it.
    toolKind: 'other',
    status: 'pending',
    content: access.content,
    ...(params.reason ? { description: params.reason } : {}),
  })
  const options: Option[] = [
    { id: 'allow_permissions_turn', ...named('codex.approval.allowTurn'), kind: 'allow_once' },
    {
      id: 'allow_permissions_session',
      ...named('codex.approval.allowSession'),
      kind: 'allow_always',
    },
    { id: 'reject_permissions', ...named('codex.approval.decline'), kind: 'reject_once' },
  ]
  return {
    request: {
      toolCallId: params.itemId,
      toolEntryId: entryId,
      output: out,
      ...offered(options, access.unlisted),
    },
    respond: (answer) => {
      const id = answer === 'cancelled' ? 'reject_permissions' : answer.optionId
      if (id === 'allow_permissions_turn') return { permissions: params.permissions, scope: 'turn' }
      if (id === 'allow_permissions_session') {
        return { permissions: params.permissions, scope: 'session' }
      }
      return { permissions: {}, scope: 'turn' }
    },
    // Codex sends no item for the request itself, so nothing else would settle its entry.
    settled: (answer) => {
      const chosen = optionAnswer(answer)
      return chosen === 'cancelled' || chosen.optionId === 'reject_permissions'
        ? 'cancelled'
        : 'completed'
    },
  }
}

/** What Something else answers, so Codex stops to read the user's own words. */
export const ANSWER_IN_REPLY =
  'The user will answer this question in their own words in their next message. Stop here and wait for it.'

/**
 * The questions of one ask as a question card, each with its choices and, where Codex lets the
 * user write an answer or offers no choices, a field for it. The options are the first question's
 * choices and Something else, for a client that sends only an option id. Null without a question.
 */
export function userInputApproval(
  params: ToolRequestUserInputParams,
  mapper: ThreadMapper,
  ctx: MapperContext,
): Approval | null {
  const asked = params.questions
  const first = asked[0]
  if (!first) return null
  const out = output()
  const entryId = mapper.tool(ctx, out, params.itemId, {
    title: first.header || first.question,
    toolKind: 'other',
    status: 'pending',
    question: first.question || first.header,
  })
  const questions: PendingQuestion[] = asked.map((question) => {
    const choices = question.options ?? []
    return {
      header: question.header,
      question: question.question,
      multiSelect: false,
      options: choices.map((choice) => ({
        label: choice.label,
        ...(choice.description ? { description: choice.description } : {}),
      })),
      allowsText: question.isOther || choices.length === 0,
      secret: question.isSecret,
    }
  })
  const choices = first.options ?? []
  const options: Option[] = [
    ...choices.map((choice, index) => ({
      id: `answer:${index}`,
      name: choice.label,
      kind: 'allow_once' as const,
      ...(choice.description ? { description: choice.description } : {}),
    })),
    { id: 'other', name: t('question.other'), kind: 'reject_once' },
  ]
  return {
    request: { toolCallId: params.itemId, toolEntryId: entryId, output: out, options, questions },
    respond: (answer) => {
      if (answer === 'cancelled') return { answers: {} }
      const id = answer.optionId
      const choice = id.startsWith('answer:') ? choices[Number(id.slice('answer:'.length))] : null
      const text = choice ? choice.label : id === 'other' ? ANSWER_IN_REPLY : null
      return text === null ? { answers: {} } : { answers: { [first.id]: { answers: [text] } } }
    },
    answerQuestions: (answers) => {
      const given: Record<string, { answers: string[] }> = {}
      for (const answer of answers) {
        const question = asked[answer.question]
        const pending = questions[answer.question]
        if (!question || !pending) continue
        const words = answerWords(pending, answer)
        if (words.length > 0) given[question.id] = { answers: words }
      }
      return { answers: given }
    },
    // Codex sends no item/completed for requestUserInput; settle the entry once answered or skipped.
    settled: (answer) => (answer === 'cancelled' ? 'cancelled' : 'completed'),
  }
}

/** A question Codex asks without waiting, and the message that answers it. */
export interface AsyncApproval {
  request: PermissionRequest
  /** The reply to send for the user's answer; null when nothing was answered. */
  reply(answer: PermissionAnswer): string | null
}

/**
 * The questions of `request_user_input_async` as a question card that outlasts the turn, since
 * Codex waits for nothing: the user may write an answer to any of them.
 */
export function asyncQuestionApproval(
  item: AsyncQuestionItem,
  mapper: ThreadMapper,
  ctx: MapperContext,
): AsyncApproval {
  const asked = item.questions
  const first = asked[0]!
  const out = output()
  const entryId = mapper.tool(ctx, out, item.id, {
    title: first.title,
    toolKind: 'other',
    status: 'completed',
    question: first.title,
  })
  const questions: PendingQuestion[] = asked.map((question) => ({
    header: '',
    question: question.title,
    multiSelect: false,
    options: (question.options ?? []).map((label) => ({ label })),
    allowsText: true,
    secret: false,
  }))
  const choices = first.options ?? []
  const options: Option[] = [
    ...choices.map((label, index) => ({
      id: `answer:${index}`,
      name: label,
      kind: 'allow_once' as const,
    })),
    { id: 'other', name: t('question.other'), kind: 'reject_once' },
  ]
  return {
    request: {
      toolCallId: item.id,
      toolEntryId: entryId,
      output: out,
      options,
      questions,
      nonBlocking: true,
    },
    reply: (answer) => {
      if (answer === 'cancelled' || 'unsupported' in answer) return null
      const given: QuestionReply[] = []
      if ('answers' in answer) {
        for (const picked of answer.answers) {
          const question = questions[picked.question]
          const words = question ? answerWords(question, picked) : []
          if (question && words.length > 0) {
            given.push({
              itemId: item.id,
              index: picked.question,
              question: question.question,
              answer: words.join(', '),
            })
          }
        }
      } else if ('optionId' in answer && answer.optionId.startsWith('answer:')) {
        const label = choices[Number(answer.optionId.slice('answer:'.length))]
        if (label !== undefined) {
          given.push({ itemId: item.id, index: 0, question: first.title, answer: label })
        }
      }
      return given.length > 0 ? replyText(given) : null
    },
  }
}

/** The status an MCP server's request leaves its entry in; Codex reports no page as done. */
function elicitationStatus(answer: PermissionAnswer): ToolEntry['status'] {
  return answer === 'cancelled' || 'unsupported' in answer ? 'cancelled' : 'completed'
}

const APPROVAL_KIND_KEY = 'codex_approval_kind'
const APPROVAL_KIND_MCP_TOOL_CALL = 'mcp_tool_call'
const REQUIRES_USER_INPUT_KEY = 'codex_requires_user_input'
const PERSIST_KEY = 'persist'
const PERSIST_SESSION = 'session'
const PERSIST_ALWAYS = 'always'
const TOOL_NAME_KEY = 'tool_name'
const TOOL_TITLE_KEY = 'tool_title'
const CANCELLATION_REASON_KEY = 'codex_approval_cancellation_reason'

function elicitationMetaObject(
  meta: JsonValue | null | undefined,
): Record<string, JsonValue> | null {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return null
  return meta as Record<string, JsonValue>
}

function supportsPersistMode(
  meta: Record<string, JsonValue> | null,
  expected: typeof PERSIST_SESSION | typeof PERSIST_ALWAYS,
): boolean {
  const persist = meta?.[PERSIST_KEY]
  if (typeof persist === 'string') return persist === expected
  if (Array.isArray(persist)) return persist.some((value) => value === expected)
  return false
}

/**
 * Whether an `mcpServer/elicitation/request` is Codex's MCP tool-call approval envelope
 * (`_meta.codex_approval_kind === 'mcp_tool_call'` with an empty form schema and no explicit
 * user-input requirement), rather than an interactive MCP form or OAuth URL elicitation.
 */
export function isMcpToolCallApproval(params: McpServerElicitationRequestParams): boolean {
  if (params.mode === 'url' || params.mode === 'openai/userVerification') return false
  if (!isEmptySchema(params.requestedSchema)) return false
  const meta = elicitationMetaObject(params._meta)
  if (!meta) return false
  if (meta[APPROVAL_KIND_KEY] !== APPROVAL_KIND_MCP_TOOL_CALL) return false
  return meta[REQUIRES_USER_INPUT_KEY] !== true
}

/**
 * An MCP server's request: a form to fill in, a page to open, or a message to confirm. Null for a
 * form Kettu cannot show, and for a page that is not a web page, which are declined unasked.
 */
export interface ElicitationApprovalOptions {
  /**
   * Whether Codex can persist an `allow_always` approval for this server (requires the server to be
   * configured in `config.toml` or an enabled plugin; dynamically thread-injected MCP servers such
   * as `kettu` only support session-scoped persistence).
   */
  allowAlways?: boolean
}

export function elicitationApproval(
  params: McpServerElicitationRequestParams,
  requestId: RequestId,
  mapper: ThreadMapper,
  ctx: MapperContext,
  approvalOptions?: ElicitationApprovalOptions,
): Approval | null {
  const own = params.serverName === mapper.kettuMcpName
  const server = own ? SERVICE_NAME : params.serverName
  const toolCallId = `elicitation:${JSON.stringify(requestId)}`
  if (params.mode === 'url') {
    if (!isWebUrl(params.url)) return null
    const out = output()
    const entryId = mapper.tool(ctx, out, toolCallId, {
      ...titled('elicitation.urlTitle', { server }),
      toolKind: 'other',
      status: 'pending',
      content: params.message ? [{ type: 'markdown', markdown: params.message }] : [],
      elicitation: { server, kind: 'url', url: params.url },
    })
    const options: Option[] = [
      { id: 'accept', name: t('elicitation.open'), kind: 'allow_once' },
      { id: 'decline', name: t('elicitation.decline'), kind: 'reject_once' },
    ]
    return {
      request: {
        toolCallId,
        toolEntryId: entryId,
        output: out,
        options,
        elicitation: { kind: 'url', server, message: params.message, url: params.url },
      },
      // Opening the page is the user's; the answer only says they agreed to.
      respond: (answer) => ({
        action:
          answer === 'cancelled' ? 'cancel' : answer.optionId === 'accept' ? 'accept' : 'decline',
        content: null,
        _meta: null,
      }),
      settled: elicitationStatus,
    }
  }
  if (params.mode !== 'openai/userVerification' && !isEmptySchema(params.requestedSchema)) {
    const fields = formFields(params.requestedSchema)
    if (!fields) return null
    const out = output()
    const entryId = mapper.tool(ctx, out, toolCallId, {
      ...titled('elicitation.formTitle', { server }),
      toolKind: 'other',
      status: 'pending',
      content: params.message ? [{ type: 'markdown', markdown: params.message }] : [],
      elicitation: { server, kind: 'form' },
    })
    const options: Option[] = [
      { id: 'accept', name: t('elicitation.submit'), kind: 'allow_once' },
      { id: 'decline', name: t('elicitation.decline'), kind: 'reject_once' },
    ]
    return {
      request: {
        toolCallId,
        toolEntryId: entryId,
        output: out,
        options,
        elicitation: { kind: 'form', server, message: params.message, fields },
      },
      // The host takes a form's submission only with its values, so an option declines.
      respond: (answer) => ({
        action: answer !== 'cancelled' && answer.optionId === 'decline' ? 'decline' : 'cancel',
        content: null,
        _meta: null,
      }),
      answerForm: (values) => ({ action: 'accept', content: values, _meta: null }),
      settled: elicitationStatus,
    }
  }
  const message = params.mode === 'openai/userVerification' ? params.description : params.message
  const meta = elicitationMetaObject(params._meta)
  const mcpToolApproval = isMcpToolCallApproval(params)
  const toolName =
    typeof meta?.[TOOL_NAME_KEY] === 'string' && meta[TOOL_NAME_KEY].trim() !== ''
      ? meta[TOOL_NAME_KEY].trim()
      : typeof meta?.[TOOL_TITLE_KEY] === 'string' && meta[TOOL_TITLE_KEY].trim() !== ''
        ? meta[TOOL_TITLE_KEY].trim()
        : null
  const allowSession = supportsPersistMode(meta, PERSIST_SESSION)
  const allowAlways =
    (approvalOptions?.allowAlways ?? true) && supportsPersistMode(meta, PERSIST_ALWAYS)
  const out = output()
  const defaultOwnPrompt =
    mcpToolApproval &&
    toolName !== null &&
    own &&
    typeof message === 'string' &&
    message.trim() === `Allow the ${params.serverName} MCP server to run tool "${toolName}"?`
  const entryId = mapper.tool(ctx, out, toolCallId, {
    ...(mcpToolApproval && toolName
      ? // Without a key: a viewer gives Kettu's own tools the product's name by this title.
        { title: t('codex.approval.mcpToolTitle', { server, tool: toolName }) }
      : titled('codex.approval.elicitationTitle', { server })),
    toolKind: 'other',
    status: 'pending',
    // Drop only Codex's default prompt so any other message stays visible.
    content: message && !defaultOwnPrompt ? [{ type: 'markdown', markdown: message }] : [],
  })
  // An MCP cancel dismisses the request without stopping the turn, so it is not ranked as a stop.
  const options: Option[] = ordered([
    {
      id: 'allow_once',
      ...named(mcpToolApproval ? 'codex.approval.allowOnce' : 'codex.approval.accept'),
      kind: 'allow_once',
    },
    ...(allowSession
      ? [
          {
            id: 'allow_session',
            ...named('codex.approval.allowSession'),
            kind: 'allow_always' as const,
          },
        ]
      : []),
    ...(allowAlways
      ? [
          {
            id: 'allow_always',
            ...named('codex.approval.allowAlways'),
            kind: 'allow_always' as const,
          },
        ]
      : []),
    { id: 'decline', ...named('codex.approval.decline'), kind: 'reject_once' },
    { id: 'dismiss', ...named('codex.approval.dismiss'), kind: 'reject_once' },
  ])
  const mcpRawInput =
    meta && 'tool_arguments' in meta
      ? meta.tool_arguments
      : meta && 'arguments' in meta
        ? meta.arguments
        : undefined
  return {
    request: {
      toolCallId,
      toolEntryId: entryId,
      output: out,
      options,
      // A user's server can occupy the built-in key. Never infer a grant from its title.
      ...(mcpToolApproval && toolName
        ? {
            mcpTool:
              !own && server.trim() === SERVICE_NAME
                ? null
                : {
                    server,
                    tool: toolName,
                    ...(mcpRawInput !== undefined ? { rawInput: mcpRawInput } : {}),
                  },
          }
        : {}),
    },
    respond: (answer) => {
      if (answer === 'cancelled') {
        return {
          action: 'cancel',
          content: null,
          _meta: mcpToolApproval ? { [CANCELLATION_REASON_KEY]: 'interrupted' } : null,
        }
      }
      if (answer.optionId === 'allow_once') {
        return { action: 'accept', content: {}, _meta: null }
      }
      if (answer.optionId === 'allow_session') {
        return { action: 'accept', content: {}, _meta: { [PERSIST_KEY]: PERSIST_SESSION } }
      }
      if (allowAlways && answer.optionId === 'allow_always') {
        return { action: 'accept', content: {}, _meta: { [PERSIST_KEY]: PERSIST_ALWAYS } }
      }
      if (answer.optionId === 'decline') {
        return { action: 'decline', content: null, _meta: null }
      }
      return {
        action: 'cancel',
        content: null,
        _meta: mcpToolApproval ? { [CANCELLATION_REASON_KEY]: 'user' } : null,
      }
    },
    settled: elicitationStatus,
  }
}

function isEmptySchema(schema: unknown): boolean {
  if (typeof schema !== 'object' || schema === null) return true
  const properties = (schema as { properties?: unknown }).properties
  return (
    typeof properties !== 'object' || properties === null || Object.keys(properties).length === 0
  )
}

/** What a request for a session Kettu does not have gets: never an approval. */
export function refusal(method: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'decline' }
    case 'item/permissions/requestApproval':
      return { permissions: {}, scope: 'turn' }
    case 'item/tool/requestUserInput':
      return { answers: {} }
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null }
    default:
      return null
  }
}
