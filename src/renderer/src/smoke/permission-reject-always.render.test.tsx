import { cleanup, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { PermissionOption, ToolEntry } from '@shared/thread'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { isGenericRejectAlwaysOption } from '@renderer/lib/host-words'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

function makeEntry(options: PermissionOption[], id = 'tool-1'): ToolEntry {
  return {
    kind: 'tool',
    id,
    toolKind: 'execute',
    title: 'Run command',
    status: 'pending',
    content: [],
    locations: [],
    permission: {
      requestId: 'req-1',
      options,
    },
    permissionResult: null,
  }
}

afterEach(() => {
  cleanup()
})

describe('permission card reject_always localization', () => {
  it.each([
    ['zh-CN', 'Always reject', '始终拒绝'],
    ['zh-CN', 'Reject always', '始终拒绝'],
    ['zh-CN', 'Always deny', '始终拒绝'],
    ['en', 'Always reject', 'Always deny'],
    ['en', 'Reject always', 'Always deny'],
  ] as const)(
    'localizes generic reject_always option "%s" / "%s" to "%s"',
    async (locale, rawName, expected) => {
      await applyLanguage(locale)
      seedStores()
      const entry = makeEntry([
        { id: 'reject_always', name: rawName, kind: 'reject_always' },
        { id: 'reject_once', name: 'Reject', kind: 'reject_once' },
        { id: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { id: 'allow_always', name: 'Always allow', kind: 'allow_always' },
      ])
      render(
        <PermissionEntry
          ref={null}
          sessionId="s1"
          entry={entry}
          projectPath="/tmp/app"
          agentName="Claude"
          media={[]}
        />,
      )
      await settle()

      const otherBtn = queryProtectedEntryControl(entry.id, '.ks-permission__other')
      expect(otherBtn?.textContent?.trim()).toBe(expected)
    },
  )

  it('keeps scoped reject_always option wording intact', async () => {
    await applyLanguage('zh-CN')
    seedStores()
    const scoped = 'Always reject git push --force'
    const entry = makeEntry([
      { id: 'reject_always', name: scoped, kind: 'reject_always' },
      { id: 'reject_once', name: 'Reject', kind: 'reject_once' },
      { id: 'allow_once', name: 'Allow once', kind: 'allow_once' },
    ])
    render(
      <PermissionEntry
        ref={null}
        sessionId="s1"
        entry={entry}
        projectPath="/tmp/app"
        agentName="Claude"
        media={[]}
      />,
    )
    await settle()

    const otherBtn = queryProtectedEntryControl(entry.id, '.ks-permission__other')
    expect(otherBtn?.textContent?.trim()).toBe(scoped)
    expect(
      isGenericRejectAlwaysOption({
        kind: 'reject_always',
        name: 'Always reject',
      }),
    ).toBe(true)
    expect(
      isGenericRejectAlwaysOption({
        kind: 'reject_always',
        name: scoped,
      }),
    ).toBe(false)
  })
})
