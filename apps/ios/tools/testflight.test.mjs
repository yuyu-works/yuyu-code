// node --test tools/testflight.test.mjs
//
// App Store Connect is played by `appStore` below: nothing here needs a key or the network.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { MAX_LENGTH, noteProblems, readNotes } from './testflight-notes.mjs'
import { distribute } from './testflight.mjs'

const NOTES = [
  { locale: 'en-US', whatsNew: 'Made-up notes' },
  { locale: 'zh-Hans', whatsNew: '编的说明' },
]

const build = (id, number, version = '0.0.10', attributes = {}) => ({
  id,
  attributes: {
    version: number,
    processingState: 'VALID',
    expired: false,
    uploadedDate: '2026-01-02T03:04:05Z',
    ...attributes,
  },
  relationships: { preReleaseVersion: { data: { type: 'preReleaseVersions', id: `v${version}` } } },
})

/// An App Store Connect with these builds. It ignores the filters, as if they took too much, and
/// records what it was asked to change.
function appStore(builds, { inGroup = [], localizations = [], reviewed = false } = {}) {
  const changes = []
  const versions = ['0.0.9', '0.0.10'].map((version) => ({
    type: 'preReleaseVersions',
    id: `v${version}`,
    attributes: { version },
  }))
  const api = async (method, path, body) => {
    if (method !== 'GET') {
      changes.push({ method, path, body })
      return { data: { attributes: { betaReviewState: 'WAITING_FOR_REVIEW' } } }
    }
    if (path.startsWith('/v1/apps?')) return { data: [{ id: 'app' }] }
    if (path.startsWith('/v1/betaGroups?'))
      return { data: [{ id: 'group', attributes: { name: 'Public', isInternalGroup: false } }] }
    if (path.startsWith('/v1/betaGroups/group/relationships/builds'))
      return { data: inGroup.map((id) => ({ id })) }
    if (path.startsWith('/v1/builds?')) return { data: builds, included: versions }
    if (path.endsWith('/betaBuildLocalizations')) return { data: localizations }
    if (path.startsWith('/v1/betaAppReviewSubmissions?'))
      return { data: reviewed ? [{ attributes: { betaReviewState: 'APPROVED' } }] : [] }
    if (path.endsWith('/buildBetaDetail'))
      return { data: { attributes: { externalBuildState: 'IN_BETA_TESTING' } } }
    throw new Error(`Not expected: ${method} ${path}`)
  }
  return { api, changes }
}

const again = (api, more = {}) =>
  distribute(
    api,
    { group: 'Public', version: '0.0.10', build: '56', notes: NOTES, distributeOnly: true, ...more },
    () => {},
  )

test('takes notes with line breaks, symbols and emoji', () => {
  assert.deepEqual(noteProblems('en-US', 'One\n\n• Two & three → “four” (5) 👩‍💻\n中文，说明。\n'), [])
})

test('names each refused character and its lines', () => {
  assert.deepEqual(noteProblems('en-US', 'fine\n⟨a⟩ and ⟨b\n<c>\na\u0007\ttab'), [
    'What to Test (en-US) has "⟨" (U+27E8) on line 2, which App Store Connect refuses',
    'What to Test (en-US) has "⟩" (U+27E9) on line 2, which App Store Connect refuses',
    'What to Test (en-US) has "<" (U+003C) on line 3, which App Store Connect refuses',
    'What to Test (en-US) has ">" (U+003E) on line 3, which App Store Connect refuses',
    'What to Test (en-US) has the control character U+0007 on line 4, which App Store Connect refuses',
    'What to Test (en-US) has the control character U+0009 on line 4, which App Store Connect refuses',
  ])
  assert.match(noteProblems('en-US', '<\n\n<')[0], /on lines 1, 3,/)
})

test('takes 4000 characters and no more', () => {
  assert.deepEqual(noteProblems('zh-Hans', `${'字'.repeat(MAX_LENGTH)}\n`), [])
  assert.deepEqual(noteProblems('zh-Hans', '字'.repeat(MAX_LENGTH + 1)), [
    'What to Test (zh-Hans) has 4001 characters, more than 4000',
  ])
})

test('the commands stop at bad notes before they look for a key', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = (name, text) => {
    writeFileSync(join(dir, name), text)
    return join(dir, name)
  }
  const good = file('good.txt', 'One\r\nTwo\r\n')
  const bad = file('bad.txt', 'One\nTwo ⟨\n')
  assert.deepEqual(readNotes([`en-US=${good}`]), [{ locale: 'en-US', whatsNew: 'One\nTwo' }])

  const run = (script, args, env) =>
    spawnSync(process.execPath, [resolve(import.meta.dirname, script), ...args], {
      encoding: 'utf8',
      // No key here, wherever this runs.
      env: { PATH: process.env.PATH, HOME: dir, ...env },
    })
  assert.equal(run('testflight-notes.mjs', [`en-US=${good}`]).status, 0)
  const checked = run('testflight-notes.mjs', [`en-US=${good}`, `zh-Hans=${bad}`], { GITHUB_ACTIONS: 'true' })
  assert.equal(checked.status, 1)
  assert.match(checked.stderr, /^::error::What to Test \(zh-Hans\) has "⟨" \(U\+27E8\) on line 2/)

  const sent = run('testflight.mjs', ['--notes', `zh-Hans=${bad}`])
  assert.equal(sent.status, 1)
  assert.match(sent.stderr, /on line 2, which App Store Connect refuses/)
  assert.doesNotMatch(sent.stderr, /No API key/)
})

test('gives out the uploaded build with its notes', async () => {
  const { api, changes } = appStore([
    build('b57', '57'),
    build('old', '56', '0.0.9'),
    build('b56', '56'),
  ], { localizations: [{ id: 'en', attributes: { locale: 'en-US', whatsNew: 'Before' } }] })
  await again(api)
  assert.deepEqual(changes.map(({ method, path }) => `${method} ${path}`), [
    'PATCH /v1/betaBuildLocalizations/en',
    'POST /v1/betaBuildLocalizations',
    'POST /v1/builds/b56/relationships/betaGroups',
    'POST /v1/betaAppReviewSubmissions',
  ])
  assert.equal(changes[0].body.data.attributes.whatsNew, 'Made-up notes')
  assert.equal(changes[1].body.data.relationships.build.data.id, 'b56')
  assert.equal(changes[3].body.data.relationships.build.data.id, 'b56')
})

test('only changes the notes of a build the group already has', async () => {
  const { api, changes } = appStore([build('b56', '56')], { inGroup: ['b56'], reviewed: true })
  await again(api)
  assert.deepEqual(changes.map(({ path }) => path), [
    '/v1/betaBuildLocalizations',
    '/v1/betaBuildLocalizations',
  ])
})

test('stops without a change when the build cannot be given out', async () => {
  const cases = [
    [[], /has no build 0\.0\.10 \(56\)/],
    [[build('b57', '57'), build('old', '56', '0.0.9')], /has no build 0\.0\.10 \(56\)/],
    [[build('b56', '56', '0.0.10', { processingState: 'PROCESSING' })], /still processing 0\.0\.10 \(56\)/],
    [[build('b56', '56', '0.0.10', { processingState: 'INVALID' })], /is INVALID/],
    [[build('b56', '56', '0.0.10', { expired: true })], /has expired/],
    [[build('a', '56'), build('b', '56')], /has 2 builds/],
  ]
  for (const [builds, message] of cases) {
    const { api, changes } = appStore(builds)
    await assert.rejects(again(api), message)
    assert.deepEqual(changes, [])
  }
  const { api, changes } = appStore([build('b56', '56')])
  await assert.rejects(again(api, { build: undefined }), /needs --build/)
  assert.deepEqual(changes, [])
})

test('changes nothing in a dry run', async () => {
  const { api, changes } = appStore([build('b56', '56')])
  await again(api, { dryRun: true })
  assert.deepEqual(changes, [])
})

test('still gives out a new upload as before', async () => {
  const { api, changes } = appStore([build('b57', '57')], { inGroup: ['b56'] })
  await again(api, { build: undefined, distributeOnly: false })
  assert.equal(changes[2].path, '/v1/builds/b57/relationships/betaGroups')
})
