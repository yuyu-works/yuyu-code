import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { harnessOf } from '@shared/thread'
import type { SessionOptions } from '../connection'
import type { SessionManagerDeps } from '../sessions/deps'
import type { SessionRecord } from '../storage'
import type { CompactChat } from './compact-chat'

const MAIN = 'state-auto.md'
const MAX_BYTES = 64 * 1024
const TRUNCATED = '\n\n[Truncated at 64 KiB]\n'
const writes = new Map<string, Promise<void>>()

function filename(chat: CompactChat): string | null {
  if (chat.main) return MAIN
  return /^[a-zA-Z0-9_-]{1,128}$/.test(chat.chatId) ? `state-auto.chat.${chat.chatId}.md` : null
}

export function localCompactNote(relative: string): boolean {
  return /^notes\/state-auto(?:\.chat\.[a-z0-9_-]{1,128})?\.md(?:\.[a-f0-9-]{36}\.tmp)?$/i.test(
    relative,
  )
}

async function notesFolder(workspace: string, create: boolean): Promise<string | null> {
  const notes = path.join(workspace, 'notes')
  for (const dir of [path.dirname(workspace), workspace, notes]) {
    if (create && dir === notes) {
      await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
    }
    if (!(await lstat(dir)).isDirectory()) return null
  }
  return notes
}

function contents(summary: string, now: Date): Buffer {
  const header = `# Compacted ${now.toISOString()}\n\n`
  const available = MAX_BYTES - Buffer.byteLength(header)
  if (Buffer.byteLength(summary) <= available) return Buffer.from(header + summary)
  const bytes = Buffer.alloc(MAX_BYTES)
  const offset = bytes.write(header)
  const end = offset + bytes.write(summary, offset, available - Buffer.byteLength(TRUNCATED))
  return bytes.subarray(0, end + bytes.write(TRUNCATED, end))
}

async function replaceNote(chat: CompactChat, name: string, data: Buffer): Promise<void> {
  const dir = await notesFolder(chat.workspace, true)
  if (!dir) return
  const file = path.join(dir, name)
  const temporary = file + '.' + randomUUID() + '.tmp'
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(data)
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

export function saveCompactState(chat: CompactChat, summary: string): Promise<void> {
  const name = filename(chat)
  if (!name || !summary.trim()) return Promise.resolve()
  const key = path.join(chat.workspace, name)
  const data = contents(summary, new Date())
  const write = (writes.get(key) ?? Promise.resolve())
    .then(() => replaceNote(chat, name, data))
    .catch(() => {})
    .finally(() => {
      if (writes.get(key) === write) writes.delete(key)
    })
  writes.set(key, write)
  return write
}

async function noteLine(dir: string, name: string): Promise<string> {
  const info = await lstat(path.join(dir, name)).catch(() => null)
  if (!info?.isFile()) return ''
  return `Last compaction state: \`notes/${name}\` (${info.mtime.toISOString()}).`
}

export async function withCompactState(text: string, chat: CompactChat | null): Promise<string> {
  if (!chat) return text
  const dir = await notesFolder(chat.workspace, false).catch(() => null)
  if (!dir) return text
  const own = filename(chat)
  const names = own && own !== MAIN ? [MAIN, own] : [MAIN]
  const lines = (await Promise.all(names.map((name) => noteLine(dir, name)))).filter(Boolean)
  if (!lines.length) return text
  const end = '</kettu-bot-context>'
  return text.endsWith(end)
    ? text.slice(0, -end.length) + [...lines, end].join('\n')
    : [text, ...lines].join('\n')
}

export function compactTarget(
  record: SessionRecord,
  deps: Pick<SessionManagerDeps, 'botCompactChat'>,
  chatId?: string | null,
): CompactChat | null {
  if (record.origin !== 'bot_main' || harnessOf(record.agentId) !== 'claude-code') return null
  const bot = record.bot
  if (!bot || bot.homeHostId || bot.sourceKind === 'channel') return null
  return deps.botCompactChat?.(bot.botId, record.id, chatId ?? undefined) ?? null
}

export function compactOptions(
  record: SessionRecord,
  deps: Pick<SessionManagerDeps, 'botCompactChat'>,
  chatId: string | null,
): Pick<SessionOptions, 'onCompactSummary'> {
  if (!compactTarget(record, deps, chatId)) return {}
  return {
    onCompactSummary: async (summary) => {
      // The chat may have been promoted, detached or moved since the query opened.
      const current = compactTarget(record, deps)
      if (current) await saveCompactState(current, summary)
    },
  }
}
