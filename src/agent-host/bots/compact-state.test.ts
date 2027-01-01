import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveCompactState, withCompactState } from './compact-state'

describe('local Bot compact notes', () => {
  const main = { main: true, workspace: '', chatId: 'main' }
  let notes: string

  beforeEach(async () => {
    main.workspace = await mkdtemp(path.join(tmpdir(), 'bot-compact-'))
    notes = path.join(main.workspace, 'notes')
  })

  afterEach(async () => {
    await rm(main.workspace, { force: true, recursive: true })
  })

  it('keeps the last non-empty summary even without headings and never embeds it', async () => {
    const side = { ...main, main: false, chatId: 'chat-b' }
    expect(await withCompactState('context', main)).toBe('context')
    await Promise.all([saveCompactState(main, 'old'), saveCompactState(main, 'private text')])
    await saveCompactState(main, ' \n')
    await saveCompactState(side, 'side text')
    const kept = await readFile(path.join(notes, 'state-auto.md'), 'utf8')
    expect(kept).toMatch(/^# Compacted .*Z\n\nprivate text$/)
    expect(await withCompactState('context', main)).not.toContain('chat-b')
    const text = await withCompactState('context', side)
    expect(text).toContain('notes/state-auto.md')
    expect(text).toContain('notes/state-auto.chat.chat-b.md')
    expect(text).not.toContain('private text')
    expect(text).not.toContain('side text')
    expect((await readdir(notes)).sort()).toEqual(['state-auto.chat.chat-b.md', 'state-auto.md'])
  })

  it('limits the complete UTF-8 file and marks truncation without splitting characters', async () => {
    await saveCompactState(main, '🐟'.repeat(20_000))
    const bytes = await readFile(path.join(notes, 'state-auto.md'))
    expect(bytes.length).toBeLessThanOrEqual(65536)
    expect(bytes.toString()).not.toContain('\uFFFD')
    expect(bytes.toString()).toMatch(/\[Truncated at 64 KiB\]\n$/)
  })

  it('leaves unrelated files intact when a write fails or an id is invalid', async () => {
    await mkdir(path.join(notes, 'state-auto.md'), { recursive: true })
    await writeFile(path.join(notes, 'plan.md'), 'untouched')
    await saveCompactState(main, 'cannot replace a directory')
    await saveCompactState({ ...main, main: false, chatId: '../plan' }, 'invalid')
    expect((await readdir(notes)).sort()).toEqual(['plan.md', 'state-auto.md'])
    expect(await readFile(path.join(notes, 'plan.md'), 'utf8')).toBe('untouched')
    expect(await withCompactState('context', main)).toBe('context')
  })

  it('never follows a linked notes folder', async () => {
    const outside = path.join(main.workspace, 'elsewhere')
    await mkdir(outside)
    await symlink(outside, notes, 'junction')
    await saveCompactState(main, 'private text')
    expect(await readdir(outside)).toEqual([])
  })
})
