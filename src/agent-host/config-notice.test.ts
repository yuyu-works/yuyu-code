import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isThreadEntry, type ConfigOption, type ThreadEntry } from '@shared/thread'
import { MAX_THREAD_NOTICE_ITEMS, type ThreadNoticeWorkItem } from '@shared/yuyu/thread-notices'
import { lostValues, lostValuesNotice } from './config-notice'
import { describeExitReason, exitReason } from './exit-reason'
import { notArchivedBusyNotice } from './sessions'
import { ThreadDb } from './threads/db'
import { EMPTY_SESSION, type ThreadHead } from './threads/model'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function selectOptions(count: number): ConfigOption[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `opt-${index + 1}`,
    name: `Option ${index + 1}`,
    category: 'other',
    type: 'select',
    value: `val-${index + 1}`,
    choices: [{ value: `val-${index + 1}`, name: `Choice ${index + 1}` }],
  }))
}

function workItems(count: number): { text: string; items: ThreadNoticeWorkItem[] } {
  const items: ThreadNoticeWorkItem[] = Array.from({ length: count }, (_, index) => ({
    kind: 'text',
    text: `job-${index + 1}`,
  }))
  return {
    text: items.map((item) => (item.kind === 'text' ? item.text : '')).join(', '),
    items,
  }
}

function roundTripNotice(entry: ThreadEntry): unknown {
  return JSON.parse(JSON.stringify(entry))
}

describe('bounded thread noticeCopy producers', () => {
  it('keeps noticeCopy at 64 lost values and omits it at 65 while preserving full text and readable thread pages', () => {
    const atLimit = lostValuesNotice(lostValues(selectOptions(MAX_THREAD_NOTICE_ITEMS), []))
    expect(atLimit).not.toBeNull()
    expect(atLimit!.noticeCopy).toEqual({
      kind: 'lost_values',
      subject: 'fork',
      held: false,
      items: expect.arrayContaining([
        { type: 'select', option: 'Option 1', wanted: 'Choice 1', actual: null },
        {
          type: 'select',
          option: `Option ${MAX_THREAD_NOTICE_ITEMS}`,
          wanted: `Choice ${MAX_THREAD_NOTICE_ITEMS}`,
          actual: null,
        },
      ]),
    })
    expect(atLimit!.noticeCopy?.items).toHaveLength(MAX_THREAD_NOTICE_ITEMS)

    const entryAtLimit: ThreadEntry = {
      kind: 'notice',
      id: 'n:64',
      ...atLimit!,
      after: null,
    }
    expect(isThreadEntry(roundTripNotice(entryAtLimit))).toBe(true)

    const overCount = MAX_THREAD_NOTICE_ITEMS + 1
    const overLimit = lostValuesNotice(lostValues(selectOptions(overCount), []))
    expect(overLimit).not.toBeNull()
    expect(overLimit!.noticeCopy).toBeUndefined()
    expect('noticeCopy' in overLimit!).toBe(false)
    expect(overLimit!.description).toContain('Option 1')
    expect(overLimit!.description).toContain(`Option ${overCount}`)
    expect(overLimit!.description).toContain(`Choice ${overCount}`)

    const entryOverLimit: ThreadEntry = {
      kind: 'notice',
      id: 'n:65',
      ...overLimit!,
      after: null,
    }
    expect(isThreadEntry(roundTripNotice(entryOverLimit))).toBe(true)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-notice-cap-'))
    tempDirs.push(dir)
    const db = ThreadDb.open(
      path.join(dir, 'threads.db'),
      () => {},
      () => 0,
    )
    try {
      const head: ThreadHead = { agentId: 'claude-code', acpSessionId: 'acp-1' }
      db.write('s1', {
        head,
        session: EMPTY_SESSION,
        entries: [
          { pos: 0, entry: entryAtLimit },
          { pos: 1, entry: entryOverLimit },
        ],
      })
      const page = db.page('s1', null)
      expect(page).not.toBeNull()
      expect(page?.entries).toHaveLength(2)
      expect(page?.entries[0]?.kind === 'notice' && page.entries[0].noticeCopy?.kind).toBe(
        'lost_values',
      )
      expect(page?.entries[1]?.kind === 'notice' && page.entries[1].noticeCopy).toBeUndefined()
      expect(page?.entries[1]?.kind === 'notice' && page.entries[1].description).toContain(
        `Choice ${overCount}`,
      )
    } finally {
      db.close()
    }
  })

  it('keeps noticeCopy at 64 running work items and omits it at 65 while preserving full text and wire templates', () => {
    const atLimitWork = workItems(MAX_THREAD_NOTICE_ITEMS)
    const atLimit = notArchivedBusyNotice('Claude Code', atLimitWork.text, atLimitWork.items)
    expect(atLimit.noticeCopy).toEqual({
      kind: 'not_archived_by_agent',
      agent: 'Claude Code',
      reason: 'busy',
      work: atLimitWork.items,
    })
    expect(atLimit.titleTemplate).toEqual({
      key: 'notice.notArchivedByAgent.title',
      params: { agent: 'Claude Code' },
    })
    expect(atLimit.descriptionTemplate).toEqual({
      key: 'notice.notArchivedByAgent.description',
      params: { work: atLimitWork.text },
    })

    const entryAtLimit: ThreadEntry = {
      kind: 'notice',
      id: 'w:64',
      ...atLimit,
      after: null,
    }
    expect(isThreadEntry(roundTripNotice(entryAtLimit))).toBe(true)

    const overCount = MAX_THREAD_NOTICE_ITEMS + 1
    const overLimitWork = workItems(overCount)
    const overLimit = notArchivedBusyNotice('Claude Code', overLimitWork.text, overLimitWork.items)
    expect(overLimit.noticeCopy).toBeUndefined()
    expect('noticeCopy' in overLimit).toBe(false)
    expect(overLimit.description).toContain('job-1')
    expect(overLimit.description).toContain(`job-${overCount}`)
    expect(overLimit.titleTemplate).toEqual({
      key: 'notice.notArchivedByAgent.title',
      params: { agent: 'Claude Code' },
    })
    expect(overLimit.descriptionTemplate).toEqual({
      key: 'notice.notArchivedByAgent.description',
      params: { work: overLimitWork.text },
    })

    const entryOverLimit: ThreadEntry = {
      kind: 'notice',
      id: 'w:65',
      ...overLimit,
      after: null,
    }
    expect(isThreadEntry(roundTripNotice(entryOverLimit))).toBe(true)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'kettu-work-notice-cap-'))
    tempDirs.push(dir)
    const db = ThreadDb.open(
      path.join(dir, 'threads.db'),
      () => {},
      () => 0,
    )
    try {
      const head: ThreadHead = { agentId: 'claude-code', acpSessionId: 'acp-1' }
      db.write('s2', {
        head,
        session: EMPTY_SESSION,
        entries: [
          { pos: 0, entry: entryAtLimit },
          { pos: 1, entry: entryOverLimit },
        ],
      })
      const page = db.page('s2', null)
      expect(page).not.toBeNull()
      expect(page?.entries).toHaveLength(2)
      expect(page?.entries[0]?.kind === 'notice' && page.entries[0].noticeCopy?.kind).toBe(
        'not_archived_by_agent',
      )
      expect(page?.entries[1]?.kind === 'notice' && page.entries[1].noticeCopy).toBeUndefined()
      expect(page?.entries[1]?.kind === 'notice' && page.entries[1].description).toContain(
        `job-${overCount}`,
      )
    } finally {
      db.close()
    }
  })

  it('preserves both wire templates and structured exit metadata in exitReason', () => {
    const killed = exitReason({
      info: { code: null, signal: 'SIGKILL', closed: false },
      stderr: 'Fatal error: out of memory',
    })
    expect(killed.descriptionTemplate).toEqual({
      key: 'notice.stopped.signalWithDetail',
      params: { signal: 'SIGKILL', detail: 'Fatal error: out of memory' },
    })
    expect(killed.exit).toEqual({
      kind: 'signal',
      signal: 'SIGKILL',
      detail: 'Fatal error: out of memory',
    })

    const full = describeExitReason({
      info: { code: 1, signal: null, closed: false },
      diskFull: true,
    })
    expect(full.descriptionTemplate?.key).toBe('notice.stopped.diskFullWithDetail')
    expect(full.exit).toEqual({ kind: 'code', code: 1, diskFull: true })
    expect(full.description).toBeTruthy()
  })
})
