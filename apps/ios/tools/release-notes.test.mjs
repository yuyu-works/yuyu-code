// node --test apps/ios/tools/release-notes.test.mjs

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { checkReleaseNotes, formatReleaseNotes } from './release-notes.mjs'

const SCRIPT = resolve(import.meta.dirname, 'release-notes.mjs')

const pbxproj = (version, build) => `
/* Begin XCBuildConfiguration section */
  A1 /* Debug */ = {
    buildSettings = {
      CURRENT_PROJECT_VERSION = ${build};
      MARKETING_VERSION = ${version};
    };
  };
  A2 /* Release */ = {
    buildSettings = {
      CURRENT_PROJECT_VERSION = ${build};
      MARKETING_VERSION = ${version};
    };
  };
/* End XCBuildConfiguration section */
`

function makeFixture(t, { version = '1.0.1', build = '2552', entries }) {
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const projectPath = join(dir, 'project.pbxproj')
  const notesPath = join(dir, 'ReleaseNotes.json')
  writeFileSync(projectPath, pbxproj(version, build))
  writeFileSync(notesPath, JSON.stringify(entries, null, 2))
  return { projectPath, notesPath }
}

const VALID_ENTRIES = [
  {
    version: '1.0.1',
    build: '2552',
    date: '2026-12-31',
    en: ['First note', 'Second note'],
    zh: ['第一条说明', '第二条说明'],
  },
  {
    version: '1.0.1',
    build: '2551',
    date: '2026-12-30',
    en: ['Older note'],
    zh: ['更早的说明'],
  },
  {
    version: '1.0.1',
    build: '2550',
    date: '2026-12-30',
    en: ['Same day earlier build'],
    zh: ['同一天更早的构建'],
  },
]

const runCli = (args, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  })

test('passes when project version and build match the top entry and prints per-locale lines', (t) => {
  const { projectPath, notesPath } = makeFixture(t, { entries: VALID_ENTRIES })
  const { project, entries } = checkReleaseNotes({ projectPath, notesPath })
  assert.deepEqual(project, { version: '1.0.1', build: '2552' })
  assert.equal(entries.length, 3)
  assert.equal(formatReleaseNotes(entries, 'en-US'), 'First note\nSecond note')
  assert.equal(formatReleaseNotes(entries, 'zh-Hans'), '第一条说明\n第二条说明')

  const ok = runCli(['--project', projectPath, '--notes', notesPath])
  assert.equal(ok.status, 0)
  assert.match(ok.stdout, /matches 1\.0\.1 \(2552\)/)

  const printedEn = runCli(['--project', projectPath, '--notes', notesPath, '--print', 'en-US'])
  assert.equal(printedEn.status, 0)
  assert.equal(printedEn.stdout, 'First note\nSecond note\n')

  const printedZh = runCli(['--project', projectPath, '--notes', notesPath, '--print', 'zh-Hans'])
  assert.equal(printedZh.status, 0)
  assert.equal(printedZh.stdout, '第一条说明\n第二条说明\n')
})

test('fails with a clear GitHub Actions annotation when the build number is ahead of ReleaseNotes.json', (t) => {
  const { projectPath, notesPath } = makeFixture(t, { build: '2553', entries: VALID_ENTRIES })
  assert.throws(
    () => checkReleaseNotes({ projectPath, notesPath }),
    /CURRENT_PROJECT_VERSION is 2553, but ReleaseNotes\.json does not have an entry for 1\.0\.1 \(2553\)/,
  )

  const res = runCli(['--project', projectPath, '--notes', notesPath], { GITHUB_ACTIONS: 'true' })
  assert.equal(res.status, 1)
  assert.match(res.stderr, /^::error::CURRENT_PROJECT_VERSION is 2553/)
})

test('fails when MARKETING_VERSION does not match the top entry', (t) => {
  const { projectPath, notesPath } = makeFixture(t, { version: '1.0.2', entries: VALID_ENTRIES })
  assert.throws(
    () => checkReleaseNotes({ projectPath, notesPath }),
    /Xcode project is at 1\.0\.2 \(2552\), but ReleaseNotes\.json starts at 1\.0\.1 \(2552\)/,
  )
})

test('fails when English and Chinese note counts differ', (t) => {
  const entries = [
    { ...VALID_ENTRIES[0], zh: ['只有一条'] },
    VALID_ENTRIES[1],
  ]
  const { projectPath, notesPath } = makeFixture(t, { entries })
  assert.throws(
    () => checkReleaseNotes({ projectPath, notesPath }),
    /"en" \(2\) and "zh" \(1\) must have the same number of entries/,
  )
})

test('fails when builds are not strictly descending or dates move forward', (t) => {
  const reversedBuilds = [
    { ...VALID_ENTRIES[0], build: '2552', date: '2026-12-31' },
    { ...VALID_ENTRIES[1], build: '2550', date: '2026-12-30' },
    { ...VALID_ENTRIES[2], build: '2551', date: '2026-12-29' },
  ]
  const buildFixture = makeFixture(t, { entries: reversedBuilds })
  assert.throws(
    () => checkReleaseNotes(buildFixture),
    /builds must be strictly descending.*2550 comes before 2551/,
  )

  const reversedDates = [
    { ...VALID_ENTRIES[0], build: '2552', date: '2026-12-29' },
    { ...VALID_ENTRIES[1], build: '2551', date: '2026-12-30' },
  ]
  const dateFixture = makeFixture(t, { entries: reversedDates })
  assert.throws(
    () => checkReleaseNotes(dateFixture),
    /dates must not move forward.*2026-12-29 \(2552\) comes before 2026-12-30 \(2551\)/,
  )
})

test('rejects empty lines, refused App Store Connect characters, and invalid dates', (t) => {
  const badEntries = [
    {
      version: '1.0.1',
      build: '2552',
      date: '2026-02-30',
      en: ['Has <angle> bracket', '   '],
      zh: ['正常一行', '含 ⟨尖括号⟩'],
    },
  ]
  const { projectPath, notesPath } = makeFixture(t, { entries: badEntries })
  assert.throws(
    () => checkReleaseNotes({ projectPath, notesPath }),
    (error) => {
      assert.match(error.message, /valid YYYY-MM-DD date/)
      assert.match(error.message, /"en" item #2 is empty/)
      assert.match(error.message, /"<" \(U\+003C\)/)
      assert.match(error.message, /"⟨" \(U\+27E8\)/)
      return true
    },
  )
})

test('passes on the repository as checked in', () => {
  const { project, entries } = checkReleaseNotes()
  assert.equal(entries[0].version, project.version)
  assert.equal(entries[0].build, project.build)
})
