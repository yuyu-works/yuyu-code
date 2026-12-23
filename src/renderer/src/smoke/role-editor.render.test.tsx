// The slug of a new role: its name fills it in, even one without Latin letters, until the user types
// a slug. A role needs one to be saved, so the form says so while it is empty.

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostRequest } from '@renderer/lib/host'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { RoleEditorPage } from '@renderer/features/settings/roles/role-editor'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

describe.each(['en', 'zh-CN'] as const)('New role (%s)', (locale) => {
  const t = i18n.getFixedT(locale, 'settings', 'roles.editor')
  type Field = 'titleLabel' | 'slugLabel' | 'instructionsLabel'
  const box = (field: Field) =>
    screen.getByRole<HTMLInputElement>('textbox', { name: (name) => name.startsWith(t(field)) })
  const type = (field: Field, value: string) => fireEvent.change(box(field), { target: { value } })
  const save = () => screen.getByRole<HTMLButtonElement>('button', { name: t('save') })

  // Saving a role succeeds; what else is asked stays pending, as in every smoke test.
  const request = ((method: string) =>
    method === 'roles.save' ? Promise.resolve() : new Promise(() => {})) as HostRequest
  const page = (taken: string[]) => (
    <HostScopeContext.Provider value={{ ...LOCAL_SCOPE, request }}>
      <RoleEditorPage item="new" roles={[]} occupiedSlugs={taken} onChanged={async () => {}} />
    </HostScopeContext.Provider>
  )

  let guard: ReturnType<typeof mountGuard>
  /** Opens the form with its text filled in, so only the name and the slug keep it from saving. */
  const open = async (...taken: string[]) => {
    const { rerender } = render(page(taken), guard.rootOptions)
    await settle()
    type('instructionsLabel', 'Read the change.')
    return rerender
  }

  beforeEach(() => {
    applyLanguage(locale)
    seedStores()
    guard = mountGuard()
  })
  afterEach(() => {
    guard.expectNoCrash('Settings › roles › new')
    guard.restore()
  })

  it('can be saved with a Chinese name alone', async () => {
    await open()
    type('titleLabel', '代码助手')
    expect(box('slugLabel').value).toBe('custom-role')
    expect(screen.getByText(t('slugHint', { file: 'custom-role.md' }))).toBeTruthy()
    expect(save().disabled).toBe(false)
  })

  it('takes a slug no other role has', async () => {
    await open('custom-role', 'Custom-Role-2')
    type('titleLabel', '代码助手')
    expect(box('slugLabel').value).toBe('custom-role-3')
    expect(save().disabled).toBe(false)
  })

  it('follows the name until the slug is typed', async () => {
    await open()
    type('titleLabel', 'dai ma')
    type('titleLabel', '代码')
    expect(box('slugLabel').value).toBe('custom-role')
    type('titleLabel', 'Code Reviewer')
    expect(box('slugLabel').value).toBe('code-reviewer')
    type('titleLabel', '')
    expect(box('slugLabel').value).toBe('')
    type('slugLabel', 'helper')
    type('titleLabel', '代码助手')
    expect(box('slugLabel').value).toBe('helper')
  })

  it('keeps the slug it was saved under', async () => {
    const rerender = await open()
    type('titleLabel', '代码助手')
    fireEvent.click(save())
    await settle()
    rerender(page(['custom-role']))
    type('titleLabel', '翻译助手')
    expect(box('slugLabel').value).toBe('custom-role')
  })

  it('says that an empty slug has to be filled', async () => {
    await open()
    expect(screen.getByText(t('slugRequired'))).toBeTruthy()
    expect(document.body.textContent).not.toContain('my-role')
    type('titleLabel', '代码助手')
    type('slugLabel', '')
    expect(screen.getByText(t('slugRequired'))).toBeTruthy()
    expect(box('slugLabel').getAttribute('aria-invalid')).toBe('true')
    expect(document.body.textContent).not.toContain('.md')
    expect(save().disabled).toBe(true)
    type('titleLabel', '翻译助手')
    expect(box('slugLabel').value).toBe('')
  })
})
