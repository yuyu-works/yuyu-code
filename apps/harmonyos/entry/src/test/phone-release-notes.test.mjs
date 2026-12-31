import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ANDROID_OUT_REL,
  HARMONY_OUT_REL,
  SOURCE_REL,
  checkReleaseVersion,
  renderAndroidJson,
  renderHarmonyTs,
  runPhoneReleaseNotes,
  validateReleaseNotes,
} from '../../../../../tools/yuyu/phone-release-notes.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')
const SCRIPT_PATH = resolve(REPO_ROOT, 'tools/yuyu/phone-release-notes.mjs')

function sampleSource() {
  return {
    android: [
      {
        version: '0.2.18',
        date: '2026-12-31',
        en: ['First Android feature', 'Second Android feature'],
        zh: ['第一条安卓功能', '第二条安卓功能'],
      },
      {
        version: '0.2.17',
        date: '2026-12-28',
        en: ['Older Android fix'],
        zh: ['旧版安卓修复'],
      },
    ],
    harmonyos: [
      {
        version: '0.2.18',
        date: '2026-12-31',
        en: ['First HarmonyOS feature'],
        zh: ['第一条鸿蒙功能'],
      },
      {
        version: '0.2.17',
        date: '2026-12-28',
        en: ['Older HarmonyOS fix'],
        zh: ['旧版鸿蒙修复'],
      },
    ],
  }
}

function makeTempRepo(source) {
  const dir = mkdtempSync(join(tmpdir(), 'phone-release-notes-'))
  const sourcePath = join(dir, SOURCE_REL)
  mkdirSync(dirname(sourcePath), { recursive: true })
  writeFileSync(sourcePath, JSON.stringify(source, null, 2) + '\n', 'utf8')
  return dir
}

test('repo source and generated Android/HarmonyOS outputs stay in sync', () => {
  const result = runPhoneReleaseNotes(['--check'], REPO_ROOT)
  assert.equal(result.ok, true, result.errors?.join('\n'))

  const cli = spawnSync(process.execPath, [SCRIPT_PATH, '--check'], { encoding: 'utf8' })
  assert.equal(cli.status, 0, cli.stderr)
})

test('--check fails when source changes without regenerating outputs', (t) => {
  const dir = makeTempRepo(sampleSource())
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(runPhoneReleaseNotes([], dir).ok, true)
  assert.equal(runPhoneReleaseNotes(['--check'], dir).ok, true)

  // Modify source without regenerating outputs.
  const modified = sampleSource()
  modified.android[0].en[0] = 'Updated Android feature'
  writeFileSync(join(dir, SOURCE_REL), JSON.stringify(modified, null, 2) + '\n', 'utf8')

  const check = runPhoneReleaseNotes(['--check'], dir)
  assert.equal(check.ok, false)
  assert.ok(
    check.errors.some((line) => line.includes(ANDROID_OUT_REL)),
    `expected stale Android output error, got: ${check.errors.join('\n')}`,
  )

  // Touch HarmonyOS output so it drifts too.
  writeFileSync(join(dir, HARMONY_OUT_REL), '// stale\n', 'utf8')
  const checkBoth = runPhoneReleaseNotes(['--check'], dir)
  assert.equal(checkBoth.ok, false)
  assert.ok(checkBoth.errors.some((line) => line.includes(ANDROID_OUT_REL)))
  assert.ok(checkBoth.errors.some((line) => line.includes(HARMONY_OUT_REL)))
})

test('validateReleaseNotes catches mismatched counts, empty items, version/date order, and issue numbers', () => {
  assert.deepEqual(validateReleaseNotes(sampleSource()), [])

  const mismatch = sampleSource()
  mismatch.android[0].zh.pop()
  assert.ok(validateReleaseNotes(mismatch).some((e) => e.includes('same number of items')))

  const emptyItem = sampleSource()
  emptyItem.harmonyos[0].en[0] = '   '
  assert.ok(validateReleaseNotes(emptyItem).some((e) => e.includes('non-empty string')))

  const emptyList = sampleSource()
  emptyList.android[1].en = []
  emptyList.android[1].zh = []
  assert.ok(validateReleaseNotes(emptyList).some((e) => e.includes('non-empty array')))

  const badVersionOrder = sampleSource()
  badVersionOrder.android[1].version = '0.2.18'
  assert.ok(validateReleaseNotes(badVersionOrder).some((e) => e.includes('strictly decrease')))

  const badDateOrder = sampleSource()
  badDateOrder.harmonyos[1].date = '2027-01-01'
  assert.ok(
    validateReleaseNotes(badDateOrder).some((e) => e.includes('dates must not move backward')),
  )

  // Same date on adjacent releases is allowed.
  const sameDate = sampleSource()
  sameDate.android[1].date = '2026-12-31'
  assert.deepEqual(validateReleaseNotes(sameDate), [])

  const issueNumber = sampleSource()
  issueNumber.harmonyos[0].zh[0] = '修复 #2428 新功能页'
  assert.ok(validateReleaseNotes(issueNumber).some((e) => e.includes('issue numbers')))
})

test('--release passes when both platforms start with the requested version and fails otherwise', (t) => {
  const src = sampleSource()
  assert.deepEqual(checkReleaseVersion(src, '0.2.18'), [])

  const missing = checkReleaseVersion(src, '0.2.19')
  assert.equal(missing.length, 2)
  assert.ok(missing.every((line) => line.includes('0.2.19')))

  const partial = sampleSource()
  partial.android.unshift({
    version: '0.2.19',
    date: '2027-01-01',
    en: ['Next Android release'],
    zh: ['下一版安卓'],
  })
  const partialErrors = checkReleaseVersion(partial, '0.2.19')
  assert.equal(partialErrors.length, 1)
  assert.ok(partialErrors[0].includes('harmonyos'))

  const dir = makeTempRepo(sampleSource())
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // --release must fail when generated outputs are missing or stale.
  const missingOutputs = runPhoneReleaseNotes(['--release', '0.2.18'], dir)
  assert.equal(missingOutputs.ok, false)
  assert.ok(missingOutputs.errors.some((line) => line.includes(ANDROID_OUT_REL)))
  assert.ok(missingOutputs.errors.some((line) => line.includes(HARMONY_OUT_REL)))

  assert.equal(runPhoneReleaseNotes([], dir).ok, true)
  assert.equal(runPhoneReleaseNotes(['--release', '0.2.18'], dir).ok, true)

  writeFileSync(join(dir, HARMONY_OUT_REL), '// stale\n', 'utf8')
  const staleOutput = runPhoneReleaseNotes(['--release', '0.2.18'], dir)
  assert.equal(staleOutput.ok, false)
  assert.ok(staleOutput.errors.some((line) => line.includes(HARMONY_OUT_REL)))

  const fail = runPhoneReleaseNotes(['--release', '0.2.19'], dir)
  assert.equal(fail.ok, false)
  assert.ok(fail.errors.some((line) => line.includes('0.2.19')))

  // CLI smoke check for --release pass and fail exit codes against repo source.
  const repoSource = JSON.parse(readFileSync(join(REPO_ROOT, SOURCE_REL), 'utf8'))
  const topVersion = repoSource.android[0].version
  const okCli = spawnSync(process.execPath, [SCRIPT_PATH, '--release', topVersion], {
    encoding: 'utf8',
  })
  assert.equal(okCli.status, 0, okCli.stderr)

  const failCli = spawnSync(process.execPath, [SCRIPT_PATH, '--release', '9.9.9'], {
    encoding: 'utf8',
  })
  assert.equal(failCli.status, 1)
  assert.match(failCli.stderr, /9\.9\.9/)

  // CLI invoked through a symlinked path must still execute instead of exiting 0 silently.
  const linkDir = mkdtempSync(join(tmpdir(), 'phone-release-notes-link-'))
  t.after(() => rmSync(linkDir, { recursive: true, force: true }))
  const linkScript = join(linkDir, 'phone-release-notes.mjs')
  symlinkSync(SCRIPT_PATH, linkScript)
  const symlinkFail = spawnSync(process.execPath, [linkScript, '--release', '9.9.9'], {
    encoding: 'utf8',
  })
  assert.equal(symlinkFail.status, 1)
  assert.match(symlinkFail.stderr, /9\.9\.9/)
  const symlinkOk = spawnSync(process.execPath, [linkScript, '--check'], { encoding: 'utf8' })
  assert.equal(symlinkOk.status, 0, symlinkOk.stderr)
  assert.match(symlinkOk.stdout, /release notes match/)
})

test('renderers produce expected Android JSON and HarmonyOS TypeScript headers', () => {
  const src = sampleSource()
  const androidJson = renderAndroidJson(src)
  assert.deepEqual(JSON.parse(androidJson), src.android)

  const harmonyTs = renderHarmonyTs(src)
  assert.equal(
    harmonyTs.split('\n')[0],
    '// Generated by node tools/yuyu/phone-release-notes.mjs. Do not edit.',
  )
  assert.ok(harmonyTs.includes('export const HARMONY_RELEASE_NOTES: HarmonyReleaseNote[] = ['))
})
