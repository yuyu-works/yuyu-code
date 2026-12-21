import { expect, it } from 'vitest'
import type { PlatformSecret } from '@shared/plugin-platform'
import { profileEpoch, toolSettings } from './profile-policy'

const token: PlatformSecret = {
  key: 'token',
  type: 'secret',
  title: { en: 'Private' },
  required: true,
  access: 'inject',
  sync: false,
}
const inject = { profiles: [], settings: [token] }
const read = { profiles: [], settings: [{ ...token, access: 'read' as const, sync: true }] }

it('rotates the binding on policy changes, template removal, rollback, v1 and reinstall', () => {
  const original = profileEpoch(undefined, undefined, inject)
  expect(original).toBeTruthy()
  expect(profileEpoch(original, inject, inject)).toBe(original)
  const updated = profileEpoch(original, inject, read)
  expect(updated).not.toBe(original)
  expect(profileEpoch(updated, read, inject)).not.toBe(original)
  const classic = profileEpoch(original, inject, undefined)
  expect(classic).not.toBe(original)
  expect(profileEpoch(classic, undefined, inject)).not.toBe(original)
  expect(profileEpoch(undefined, undefined, inject)).not.toBe(original)
})

it('excludes protected fields from tool rows even on a conflicting stored declaration', () => {
  const visible = { key: 'size', title: 'Size', type: 'string' as const }
  const hidden = { key: 'token', title: 'Private', type: 'secret' as const }
  expect(toolSettings([hidden, visible], inject)).toEqual([visible])
  expect(toolSettings([hidden, visible], undefined)).toEqual([hidden, visible])
})
