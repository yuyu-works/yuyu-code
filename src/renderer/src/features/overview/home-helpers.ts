// Pure UI helpers shared by Home's blocking and non-blocking detail components.

import type { AgentInboxFact, AgentInboxItem } from '@shared/agent-inbox'
import { commandOf, filesOf } from '@shared/asked-text'
import { showsCommandDirectory } from '@shared/command-input'
import { previewsCommand } from '@shared/thread'
import { isRealCommandInput } from '@renderer/features/session/entries/raw-params'
import { relativePath } from '@renderer/lib/format'
import { hostPath } from '@renderer/lib/host-paths'
import { sessionFolder } from '@renderer/lib/session-folder'
import type { InboxEntryItem } from './inbox-model'

export interface MessageDraft {
  option?: string
  text: string
}

export interface BlockingFact extends AgentInboxFact {
  /** Full item list when a fact represents multiple targets that fold past `previewLimit`. */
  items?: string[]
  /** Number of items shown before folding behind "+N more". */
  previewLimit?: number
}

const FACT_PREVIEW_LIMIT = 3

export function initialDraftForMessage(item: AgentInboxItem): MessageDraft {
  const recommended = item.options?.find((o) => o.recommended)?.id
  return { option: recommended ?? item.options?.[0]?.id, text: '' }
}

/** Whether `filePath` lies inside `projectPath` (false for scratch sessions or outside paths). */
export function isPathInsideProject(
  filePath: string,
  projectPath: string,
  scratch: boolean,
): boolean {
  if (scratch) return false
  const root = hostPath(projectPath).replace(/[\\/]+$/, '')
  if (!root) return false
  const norm = hostPath(filePath)
  if (norm === root) return true
  if (!norm.startsWith(`${root}/`) && !norm.startsWith(`${root}\\`)) return false
  const rel = norm.slice(root.length + 1)
  return !rel.split(/[\\/]/).includes('..')
}

/** Extracts monospace facts for plain permission / ssh_exec requests to display in the reading column. */
export function blockingFactsOf(
  item: InboxEntryItem,
  remoteHostName: string | null,
  labels: { command: string; directory: string; target: string; host: string },
): BlockingFact[] {
  const facts: BlockingFact[] = []
  const { entry } = item
  if (entry.kind === 'tool' || entry.kind === 'bot_work_request') {
    const toolKind = entry.toolKind
    const toolTitle = entry.kind === 'tool' ? entry.title : entry.toolTitle
    const allFiles = filesOf({ locations: entry.locations, content: entry.content })
    const realCommand =
      !entry.commandInput &&
      isRealCommandInput({
        toolKind,
        title: toolTitle,
        rawInput: entry.rawInput,
        content: entry.content,
      })
        ? commandOf(entry.rawInput)
        : null
    if (realCommand && !previewsCommand(realCommand)) {
      facts.push({ label: labels.command, value: realCommand, mono: true })
    } else if (!realCommand && allFiles.length > 0) {
      const shown = allFiles.map((file) => relativePath(file, item.projectPath) || file)
      facts.push({
        label: labels.target,
        value: shown.join(', '),
        mono: true,
        ...(shown.length > FACT_PREVIEW_LIMIT
          ? { items: shown, previewLimit: FACT_PREVIEW_LIMIT }
          : {}),
      })
    }
    const session = entry.kind === 'bot_work_request' ? item.workSummary : item.summary
    const dir = session && !session.scratch ? hostPath(sessionFolder(session)) : ''
    if (dir && !showsCommandDirectory(entry.commandInput)) {
      facts.push({ label: labels.directory, value: dir, mono: true })
    }
    if (remoteHostName) {
      facts.push({ label: labels.host, value: remoteHostName })
    }
  } else if (entry.kind === 'ssh_exec') {
    if (entry.command) facts.push({ label: labels.command, value: entry.command, mono: true })
    if (entry.cwd) facts.push({ label: labels.directory, value: entry.cwd, mono: true })
    const hosts = entry.targets.map((target) => target.alias || target.endpoint).filter(Boolean)
    if (hosts.length > 0) {
      facts.push({
        label: labels.host,
        value: hosts.join(', '),
        mono: true,
        ...(hosts.length > FACT_PREVIEW_LIMIT
          ? { items: hosts, previewLimit: FACT_PREVIEW_LIMIT }
          : {}),
      })
    }
  }
  return facts
}
