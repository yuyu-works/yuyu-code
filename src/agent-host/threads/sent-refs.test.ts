import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { schemaAt, SCHEMA_VERSION } from './db'
import { addSentHashes, sentRefsPage } from './sent-refs'

const hashOf = (n: number): string => n.toString(16).padStart(64, '0')

/** Stored threads that each name a sent file of their own. */
function threads(count: number): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(schemaAt(SCHEMA_VERSION))
  const thread = db.prepare("INSERT INTO threads VALUES (?, 'codex', '', '{}', 1, 1)")
  const entry = db.prepare(
    "INSERT INTO entries (session_id, pos, turn, entry_id, kind, json) VALUES (?, 0, 0, 'u1', 'user', ?)",
  )
  for (let n = 0; n < count; n++) {
    thread.run(`s${n}`)
    entry.run(`s${n}`, JSON.stringify({ uri: `file:///data/attachments/sent/${hashOf(n)}.pdf` }))
  }
  return db
}

it.each([
  { pages: 'as many sessions as a page takes', count: 1000, pageMs: 60_000 },
  { pages: 'one session a page', count: 3, pageMs: 0 },
])('misses no session between pages, with $pages', ({ count, pageMs }) => {
  const db = threads(count)
  const sessionIds: string[] = []
  const hashes: string[] = []
  let after: string | null = null
  do {
    const page = sentRefsPage(db, after, pageMs)
    sessionIds.push(...page.sessionIds)
    hashes.push(...page.hashes)
    after = page.after
  } while (after !== null)
  db.close()
  const all = Array.from({ length: count }, (_, n) => n)
  expect(sessionIds.sort()).toEqual(all.map((n) => `s${n}`).sort())
  expect(hashes.sort()).toEqual(all.map(hashOf).sort())
})

it('finds a sent file by its link or its path, on any system', () => {
  const names = [
    `file:///Users/me/Library/Application%20Support/Y/attachments/sent/${hashOf(1)}.pdf`,
    `/home/me/.config/Y/attachments/sent/${hashOf(2)}`,
    `C:\\Users\\me\\AppData\\Roaming\\Y\\attachments\\sent\\${hashOf(3)}.txt`,
  ]
  const found = new Set<string>()
  // As stored: escaped once, and once more in a tool's own JSON.
  addSentHashes(JSON.stringify(names), found)
  addSentHashes(
    JSON.stringify({ input: JSON.stringify([names[2]!.replace('3.txt', '4.txt')]) }),
    found,
  )
  addSentHashes(`/data/attachments/${hashOf(5)}.pdf`, found)
  expect([...found].sort()).toEqual([1, 2, 3, 4].map(hashOf))
})
