import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { template, type TemplateKey } from '@shared/message-templates'
import { templateText } from '@shared/template-text'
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

  it('sends the words of lost values for a viewer in another language', () => {
    const named = (value: string, name: string, key: TemplateKey) => ({
      value,
      name,
      nameTemplate: template(key),
    })
    const wanted: ConfigOption[] = [
      {
        id: 'mode',
        name: 'Mode',
        nameTemplate: template('claude.option.mode'),
        category: 'mode',
        type: 'select',
        value: 'plan',
        choices: [
          named('plan', 'Plan only', 'claude.mode.plan.name'),
          named('default', 'Ask before edits', 'claude.mode.default.name'),
        ],
      },
      { id: 'fast', name: 'Fast mode', category: 'model_config', type: 'boolean', value: true },
      ...selectOptions(1),
    ]
    const now = [
      { ...wanted[0]!, value: 'default' },
      { ...wanted[1]!, value: false },
    ]
    const notice = lostValuesNotice(lostValues(wanted, now), { subject: 'session', held: true })!
    expect(notice.description).toBe(
      [
        'Mode is Ask before edits instead of Plan only.',
        'Fast mode is off instead of on.',
        'This session has no Option 1 option, so Choice 1 is not available.',
        'You can change them in the composer.',
        'Your message was not sent. It waits in the queue until you resume it.',
      ].join('\n'),
    )
    const words = (locale: 'en' | 'zh-CN') => [
      templateText(notice.titleTemplate, locale),
      templateText(notice.descriptionTemplate, locale),
    ]
    expect(words('en')).toEqual([notice.title, notice.description])
    // What the agent named itself keeps its name.
    expect(words('zh-CN')).toEqual([
      '这个会话没能保留全部设置',
      [
        '模式 为 编辑前询问，而不是 仅计划。',
        'Fast mode 已关闭，而不是开启。',
        '这个会话没有 Option 1 选项，无法使用 Choice 1。',
        '可以在输入框中修改。',
        '你的消息没有发送，会留在队列中，点击「继续」后才会发出。',
      ].join('\n'),
    ])
    expect(notice.noticeCopy?.items[0]).toEqual({
      type: 'select',
      option: 'Mode',
      wanted: 'Plan only',
      actual: 'Ask before edits',
    })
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
      info: { code: null, signal: 'SIGKILL' },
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
      info: { code: 1, signal: null },
      diskFull: true,
    })
    expect(full.descriptionTemplate?.key).toBe('notice.stopped.diskFullWithDetail')
    expect(full.exit).toEqual({ kind: 'code', code: 1, diskFull: true })
    expect(full.description).toBeTruthy()
  })
})
