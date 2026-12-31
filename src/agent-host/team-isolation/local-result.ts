import path from 'node:path'
import { maskCommand } from '@shared/command-preview'
import { createRedactor, type Redactor } from '@shared/log/redact'
import type { TeamAuditEvent, TeamToolConfirmationRequest } from '@shared/team-isolation'
import { commandText } from '@shared/team-tool-description'
import type { TeamTaskLocalStep, TeamTaskTestResult } from '@shared/teams'
import { commandSteps } from '../command-safety'
import type { PiEvent } from '../pi/protocol'
import { writeFileAtomicExclusive } from '../storage'
import { runChangedFiles } from './clean-worktree'

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.replaceAll(secret, '[REDACTED]')
    }
  }
  return out
}

type Question = Parameters<typeof commandText>[0] &
  Pick<TeamToolConfirmationRequest, 'requestId' | 'toolCallId'>

interface Asked {
  description: string
  toolName: string
  toolCallId: string
  test: boolean
}

/** Match run forms only. Discovery and build-only options can succeed without running tests. */
function isTestCommand(command: string): boolean {
  const steps = commandSteps(command)
  if (steps?.length !== 1) return false
  const words = steps[0]!
  const [program, action, sub] = words
  if (!program) return false
  const files = (from: number, extension: RegExp) =>
    words.slice(from).every((word) => !/^[-@]/.test(word) && extension.test(word))
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(program)) {
    if (action === 'test') return words.length === 2
    if (action === 'run') return sub === 'test' && words.length === 3
  }
  if (program === 'go')
    return action === 'test' && words.slice(2).every((w) => w === '.' || w.startsWith('./'))
  const drivers = ['cargo', 'swift', 'dotnet', 'deno', 'make', 'gradle', './gradlew', 'mvn']
  if (drivers.includes(program)) return action === 'test' && words.length === 2
  if (program === 'ctest') return words.length === 1
  if (program === 'pytest') return files(1, /\.py$/)
  if (program === 'python' || program === 'python3')
    return action === '-m' && (sub === 'pytest' || sub === 'unittest') && files(3, /\.py$/)
  const js = /\.[cm]?[jt]sx?$/
  if (program === 'node') return action === '--test' && files(2, js)
  const start =
    ['npm', 'pnpm', 'yarn'].includes(program) && action === 'exec'
      ? 2
      : ['npx', 'pnpm', 'yarn', 'bunx'].includes(program)
        ? 1
        : 0
  const runner = words[start]
  if (runner === 'vitest') return words[start + 1] === 'run' && files(start + 2, js)
  return (runner === 'jest' || runner === 'mocha') && files(start + 1, js)
}

/** Pi may report the exit code, a tool error flag, or both. Never infer success from output. */
function passed(event: Extract<PiEvent, { type: 'tool_execution_end' }>): boolean | null {
  const value = event.result?.structuredContent
  const code =
    value && typeof value === 'object' && 'exit_code' in value ? value.exit_code : undefined
  if (code !== undefined) {
    if (!Number.isSafeInteger(code)) return null
    return code === 0 && event.isError !== true
  }
  return typeof event.isError === 'boolean' ? !event.isError : null
}

/** Only the member's copy keeps the answer. No transcript, audit entry or run event carries it. */
export class LocalRunResult {
  private reply: string | null = null
  private readonly mask: Redactor
  private readonly pending = new Map<string, Asked>()
  private readonly approvedTests = new Map<string, Asked>()
  private readonly steps: TeamTaskLocalStep[] = []
  private readonly tests: TeamTaskTestResult[] = []

  constructor(secrets: readonly string[]) {
    const redact = createRedactor({ secrets: () => secrets })
    this.mask = (value) => redact(redactSecrets(value, secrets))
  }

  asked(question: Question): void {
    const { requestId, toolName, toolCallId, command } = question
    const description = this.mask(commandText(question))
    // Do not attach an old approval to a later call with the same adapter ID.
    this.approvedTests.delete(toolCallId)
    this.pending.set(requestId, {
      toolName,
      toolCallId,
      description: command ? maskCommand(description) : description,
      test: !!command && isTestCommand(command),
    })
  }

  settled({ requestId, action, at }: TeamAuditEvent): void {
    if (
      !requestId ||
      (action !== 'tool_confirmation_allowed' &&
        action !== 'tool_confirmation_rejected' &&
        action !== 'tool_confirmation_timeout')
    )
      return
    const question = this.pending.get(requestId)
    if (!question) return
    this.pending.delete(requestId)
    const { description, toolCallId } = question
    this.steps.push({ requestId, action, at, description })
    if (action === 'tool_confirmation_allowed' && question.test && toolCallId)
      this.approvedTests.set(toolCallId, question)
  }

  observe(event: PiEvent): void {
    if (event.type === 'tool_execution_end') {
      const question = this.approvedTests.get(event.toolCallId)
      if (!question || question.toolName !== event.toolName) return
      this.approvedTests.delete(event.toolCallId)
      const ok = passed(event)
      if (ok !== null) this.tests.push({ command: question.description, passed: ok })
      return
    }
    if (event.type !== 'message_end' || event.message?.role !== 'assistant') return
    const { content, stopReason } = event.message
    if (stopReason === 'error' || stopReason === 'aborted') return
    let text = ''
    if (typeof content === 'string') text = content
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'text' && typeof part.text === 'string') text += part.text
      }
    }
    // Adjacent text blocks can be parts of the same credential.
    if (text.trim()) this.reply = this.mask(text)
  }

  async save(
    input: {
      runDir: string
      runId: string
      gitConfigSha256: string
      scope: { teamId: string; taskId: string }
    },
    onFailure?: (contents: string) => void,
  ): Promise<void> {
    const { runDir, runId, gitConfigSha256, scope } = input
    const { teamId, taskId } = scope
    const workspace = path.join(runDir, 'workspace')
    // Keep an answer even if the file list cannot be verified.
    const names = await runChangedFiles(workspace, gitConfigSha256).catch(() => null)
    const result = {
      version: 1,
      runId,
      teamId,
      taskId,
      reply: this.reply,
      changedFiles: names?.map(this.mask) ?? null,
      ...(this.steps.length ? { steps: this.steps } : {}),
      ...(this.tests.length ? { tests: this.tests } : {}),
    }
    const contents = JSON.stringify(result)
    try {
      await writeLocalResult(runDir, contents)
    } catch (error) {
      // A retry uses this redacted snapshot, never a fresh scan of a copy the member can edit.
      onFailure?.(contents)
      throw error
    }
  }
}

export function writeLocalResult(runDir: string, contents: string): Promise<void> {
  return writeFileAtomicExclusive(path.join(runDir, 'result.json'), contents, 0o600)
}
