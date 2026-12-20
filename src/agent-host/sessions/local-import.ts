// Discover local sessions without starting a CLI or SDK. The normal project picker needs a
// working directory and cannot enumerate Claude Code sessions across missing or moved projects.
import type { Dirent } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { LocalImportResult } from '@shared/agent-host'
import { harnessOf, type AgentId } from '@shared/agents'
import type { Platform } from '@shared/platform'
import type { AgentManager } from '../agents'
import type { ListedSession } from '../connection'
import { normalizeLocalPath, pathKey } from '../paths'
import { openLog } from '../usage/lines'

type Source = 'codex' | 'claude-code'
type Row = Record<string, unknown>
export interface LocalSession extends ListedSession {
  source: Source
  agentId: AgentId
  file: string
  folder: string
  mtimeNs: bigint
}

export interface LocalImport {
  id: string
  ready: boolean
  items: LocalSession[]
  result: LocalImportResult
}

export function importKey(agent: AgentId, id: string): string {
  return harnessOf(agent) + '\n' + id
}

function object(value: unknown): Row | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null
}

function parse(line: string): Row | null {
  try {
    return object(JSON.parse(line))
  } catch {
    return null
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function archived(row: Row): boolean {
  return (
    row.archived === true || row.isArchived === true || Boolean(row.archivedAt ?? row.archived_at)
  )
}

// The name index may also name archived threads. Only a live rollout makes a thread eligible.
async function codexNames(folder: string, result: LocalImportResult): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  const file = 'session_index.jsonl'
  try {
    const handle = await open(path.join(folder, file), 'r')
    try {
      for await (const line of handle.readLines()) {
        if (result.cancelled) break
        const row = parse(line)
        const name = text(row?.thread_name)
        if (typeof row?.id === 'string' && name) names.set(row.id, name.slice(0, 256))
      }
    } finally {
      await handle.close()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      result.failures.push({ source: 'codex', name: file, reason: 'read' })
  }
  return names
}

function messageText(content: unknown): string | null {
  if (!Array.isArray(content)) return text(content)
  for (const part of content) {
    const block = object(part)
    if (block?.type === 'text' || block?.type === 'input_text') return text(block.text)
  }
  return null
}

async function readSession(
  source: Source,
  file: string,
): Promise<(ListedSession & { mtimeNs: bigint }) | null> {
  const { source: log, mtimeNs } = await openLog(file)
  // Read just the header and first prompt, and the latest title for renamed Claude sessions.
  // Large tool results and images in the body do not have to cross the host's event loop.
  const bytes = 64 * 1024
  let head = await log.read(0, bytes)
  if (!head.includes(10) && head.length === bytes) head = await log.read(0, 4 * 1024 * 1024)
  const lines = head.toString('utf8').split('\n')
  if (source === 'claude-code' && log.length !== null && log.length > head.length) {
    const tail = await log.read(log.length - bytes, bytes)
    lines.push(...tail.toString('utf8').split('\n'))
  }
  let id: string | null = null
  let cwd: string | null = null
  let title: string | null = null
  let prompt: string | null = null
  let userMessage: string | null = null
  for (const line of lines) {
    const row = parse(line)
    if (!row) continue
    if (archived(row)) return null
    if (source === 'codex') {
      const payload = object(row.payload)
      if (!payload) continue
      if (row.type === 'session_meta' && !id) {
        if (
          archived(payload) ||
          payload.ephemeral ||
          payload.parent_thread_id ||
          object(payload.source)?.subagent ||
          payload.source === 'subagent'
        )
          return null
        id = text(payload.id ?? payload.thread_id ?? payload.threadId)
        cwd = text(payload.cwd)
        title = text(payload.title)
      } else if (payload.type === 'user_message') {
        userMessage ??= text(payload.message)
      } else if (payload.role === 'user') {
        prompt ??= messageText(payload.content)
      }
    } else {
      if (row.isSidechain) return null
      if (row.type === 'user' || row.type === 'assistant' || row.type === 'system') {
        id ??= text(row.sessionId)
        cwd ??= text(row.cwd)
        if (row.type === 'user' && !row.isMeta) prompt ??= messageText(object(row.message)?.content)
      }
      title = text(row.customTitle) ?? text(row.summary) ?? title
    }
  }
  if (!id || !/^[\w-]{1,256}$/.test(id)) throw new Error('Missing or invalid session id')
  return {
    sessionId: id,
    cwd: cwd ?? '',
    title: (title ?? userMessage ?? prompt)?.split('\n', 1)[0]?.slice(0, 256) ?? null,
    updatedAt: new Date(Number(mtimeNs / 1_000_000n)).toISOString(),
    mtimeNs,
  }
}

export async function stillActive(item: LocalSession): Promise<boolean> {
  const info = await stat(item.file, { bigint: true })
  if (info.mtimeNs === item.mtimeNs) return true
  const latest = await readSession(item.source, item.file)
  return latest?.sessionId === item.sessionId
}

async function* sessionFiles(
  dir: string,
  source: Source,
  depth: number,
  result: LocalImportResult,
): AsyncGenerator<string> {
  const codex = source === 'codex'
  const maxDepth = codex ? 3 : 1
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      result.failures.push({ source, name: path.basename(dir), reason: 'read' })
    return
  }
  // A rollout can have both representations while Codex is compressing it.
  const plain = new Set(entries.filter((e) => e.isFile()).map((e) => e.name))
  for (const entry of entries) {
    if (result.cancelled) return
    if (entry.name.endsWith('.zst') && plain.has(entry.name.slice(0, -4))) continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory() && depth < maxDepth && (!codex || /^\d+$/.test(entry.name))) {
      yield* sessionFiles(file, source, depth + 1, result)
    } else if (
      entry.isFile() &&
      (codex
        ? /^rollout-.*\.jsonl(?:\.zst)?$/.test(entry.name)
        : depth === 1 && entry.name.endsWith('.jsonl') && !entry.name.startsWith('agent-'))
    ) {
      yield file
    }
  }
}

export async function scanLocal(
  job: LocalImport,
  agents: AgentManager,
  platform: Platform,
  seen: Set<string>,
  progress: (done: number) => void,
): Promise<void> {
  const { items, result } = job
  let scanned = 0
  const roots = new Set<string>()
  // Default agents can have transcripts on disk even before the user enables them here.
  for (const agentId of new Set<AgentId>([...agents.ids(), 'codex', 'claude-code'])) {
    if (result.cancelled) break
    const source = harnessOf(agentId)
    if (source !== 'codex' && source !== 'claude-code') continue
    const folder = agents.configFolder(agentId)
    if (!folder) continue
    const dir = path.join(folder, source === 'codex' ? 'sessions' : 'projects')
    const key = pathKey(dir, platform)
    if (roots.has(key)) continue
    roots.add(key)
    const names = source === 'codex' ? await codexNames(folder, result) : null
    for await (const file of sessionFiles(dir, source, 0, result)) {
      try {
        const session = await readSession(source, file)
        if (!session) continue
        const key = importKey(agentId, session.sessionId)
        if (seen.has(key)) {
          result.skipped++
          continue
        }
        seen.add(key)
        if (!agents.has(agentId) || agents.isDisabled(agentId)) result.needsAgent = true
        items.push({
          ...session,
          file,
          agentId,
          source,
          folder,
          title: names?.get(session.sessionId) ?? session.title,
          cwd: normalizeLocalPath(session.cwd, platform),
        })
        if (source === 'codex') result.codex++
        else result.claude++
      } catch {
        result.failures.push({ source, name: path.basename(file), reason: 'read' })
      } finally {
        if (++scanned % 32 === 0) progress(scanned)
      }
    }
  }
}
