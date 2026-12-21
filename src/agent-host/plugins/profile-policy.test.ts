import { expect, it } from 'vitest'
import type { PlatformProfile, PlatformSecret } from '@shared/plugin-platform'
import { profileBindings, toolSettings } from './profile-policy'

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

const service: PlatformProfile = {
  id: 'service',
  kind: 'endpoint',
  auth: 'bearer',
  downloadDomains: ['a.example.org', 'b.example.org'],
  secret: token,
  operations: [
    {
      id: 'create',
      method: 'POST',
      body: 'json',
      path: 'images',
      parameters: { model: { from: 'profile.model' }, size: { from: 'input.size' } },
      result: { kind: 'binary' },
    },
  ],
}

it('retains bindings when field labels, object keys or declaration order change', () => {
  const before = { settings: [...read.settings, { ...token, key: 'other' }], profiles: [service] }
  const original = profileBindings(before)
  const translated = structuredClone(before)
  translated.profiles[0]!.secret!.title = { en: 'Key' }
  translated.profiles[0]!.operations[0]!.parameters = {
    size: { from: 'input.size' },
    model: { from: 'profile.model' },
  }
  translated.profiles[0]!.downloadDomains.reverse()
  translated.settings.reverse()
  expect(profileBindings(translated, original, before)).toEqual(original)
})

it('retires only the affected bindings across access changes, removal and rollback', () => {
  const before = { settings: [...read.settings, { ...token, key: 'other' }], profiles: [service] }
  const original = profileBindings(before)
  const changed = structuredClone(before)
  changed.settings[0]!.sync = false
  const updated = profileBindings(changed, original, before)
  expect(updated.settings.token).not.toBe(original.settings.token)
  expect(updated.settings.other).toBe(original.settings.other)
  expect(updated.templates).toEqual(original.templates)
  expect(profileBindings(before, updated, changed).settings.token).not.toBe(original.settings.token)
  const empty = { settings: [], profiles: [] }
  const none = profileBindings(empty, original, before)
  const restored = profileBindings(before, none, empty)
  expect(restored.settings.token).not.toBe(original.settings.token)
  expect(restored.templates.service).not.toBe(original.templates.service)
})

it('retires a changed target without invalidating other templates', () => {
  const before = { settings: [], profiles: [service, { ...service, id: 'other' }] }
  const original = profileBindings(before)
  for (const change of [
    { auth: 'x-goog-api-key' as const },
    { downloadDomains: ['new.example.org'] },
    { operations: [{ ...service.operations[0]!, path: 'changed' }] },
    { operations: [{ ...service.operations[0]!, parameters: {} }] },
    { secret: { ...token, key: 'changed' } },
  ]) {
    const updated = profileBindings(
      { ...before, profiles: [{ ...service, ...change }, before.profiles[1]!] },
      original,
      before,
    )
    expect(updated.templates.service).not.toBe(original.templates.service)
    expect(updated.templates.other).toBe(original.templates.other)
  }
})

it('includes the referenced secret policy when retiring a static binding', () => {
  const before = { ...inject, profiles: [{ ...service, secret: undefined, secretKey: 'token' }] }
  const original = profileBindings(before)
  const changed = { ...before, settings: [{ ...token, required: false }] }
  const updatedPolicy = profileBindings(changed, original, before)
  expect(updatedPolicy.templates.service).not.toBe(original.templates.service)
  const after = { ...before, settings: read.settings, profiles: [] }
  const updated = profileBindings(after, original, before)
  const restored = profileBindings(before, updated, after)
  expect(restored.templates.service).not.toBe(original.templates.service)
  expect(restored.settings.token).not.toBe(original.settings.token)
})

it('excludes protected fields from tool rows even on a conflicting stored declaration', () => {
  const visible = { key: 'size', title: 'Size', type: 'string' as const }
  const hidden = { key: 'token', title: 'Private', type: 'secret' as const }
  expect(toolSettings([hidden, visible], inject)).toEqual([visible])
  expect(toolSettings([hidden, visible], undefined)).toEqual([hidden, visible])
})
