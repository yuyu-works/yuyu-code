// Plugins and the harness manifest are matched against KETTU_VERSION, so a sync that moves
// upstream-bases.json without it would refuse plugins this app runs, or take ones it does not.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { hostSupportsVerifiedBotMove } from '../bot-move'
import { COMPUTER_BLOCKED_APPS_SINCE } from '../computer-use'
import { hostIsSince } from '../project-menu'
import { hostSupportsWorkflowParallel, workflowParallelMinKettuVersion } from '../workflow'
import {
  hostKnownSince,
  KETTU_COMMIT,
  KETTU_VERSION,
  SINCE_KETTU_0_1_107,
  SINCE_KETTU_0_1_109,
  SINCE_KETTU_0_1_112,
  SINCE_YUYU_0_2_19,
} from './kettu-version'

const bases = JSON.parse(
  readFileSync(new URL('../../../tools/yuyu/upstream-bases.json', import.meta.url), 'utf8'),
) as Record<string, string>

describe('the Kettu release this app is built on', () => {
  it('is the one upstream-bases.json records', () => {
    expect(KETTU_VERSION).toMatch(/^\d+\.\d+\.\d+(\+\d+)?$/)
    expect(KETTU_COMMIT, 'update src/shared/yuyu/kettu-version.ts with the base').toBe(bases.main)
  })

  it('has the version of its tag, in a clone that fetched upstream', () => {
    const tags = execFileSync('git', ['tag', '-l', 'kettu/v*', '--points-at', KETTU_COMMIT], {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      // A shallow clone, as in CI, has neither the commit nor the tag.
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (tags) expect(tags.split('\n')).toContain(`kettu/v${KETTU_VERSION}`)
  })
})

describe('hostKnownSince', () => {
  it('requires a Yuyu host with the capabilities introduced in Kettu 0.1.112', () => {
    expect(hostKnownSince('0.1.112', SINCE_KETTU_0_1_112)).toBe(false)
    expect(hostKnownSince('0.2.18', SINCE_KETTU_0_1_112)).toBe(false)
    expect(hostKnownSince('0.2.19', SINCE_KETTU_0_1_112)).toBe(true)
  })

  it('treats missing, placeholder, malformed, and pre-release versions as older (fail-closed)', () => {
    for (const version of [
      undefined,
      null,
      '',
      '0.0.0',
      '0.0.0-dev',
      'v0.2.14',
      'not-a-version',
      '0.2.11',
      '0.2.12',
      '0.2.13',
      '0.2.14-beta.1',
    ]) {
      expect(hostKnownSince(version, SINCE_KETTU_0_1_107), String(version)).toBe(false)
    }
    for (const version of [SINCE_KETTU_0_1_107, '0.2.15', '0.3.0', '1.0.0']) {
      expect(hostKnownSince(version, SINCE_KETTU_0_1_107), version).toBe(true)
    }
  })
})

it('uses the Yuyu Code release version for workflow parallel requirements and host capabilities', () => {
  expect(workflowParallelMinKettuVersion({ parallel: 4 })).toBe(SINCE_KETTU_0_1_109)
  expect(workflowParallelMinKettuVersion({})).toBeNull()
  expect(hostSupportsWorkflowParallel(null)).toBe(true)
  expect(hostKnownSince('1.0.0', null)).toBe(false)
  expect(hostIsSince('1.0.0', null)).toBe(false)
  for (const version of ['0.1.109', SINCE_KETTU_0_1_107, '0.2.15', '0.2.16', '0.2.17']) {
    expect(hostSupportsWorkflowParallel(version)).toBe(false)
    expect(hostSupportsVerifiedBotMove(version)).toBe(false)
    expect(hostIsSince(version, COMPUTER_BLOCKED_APPS_SINCE)).toBe(false)
  }
  for (const unknown of [null, undefined, '0.0.0', 'bad']) {
    expect(hostSupportsVerifiedBotMove(unknown)).toBe(false)
  }
  if (SINCE_KETTU_0_1_109 !== null) {
    expect(hostSupportsVerifiedBotMove(SINCE_KETTU_0_1_109)).toBe(true)
    expect(hostSupportsWorkflowParallel(SINCE_KETTU_0_1_109)).toBe(true)
    expect(hostIsSince(SINCE_KETTU_0_1_109, COMPUTER_BLOCKED_APPS_SINCE)).toBe(true)
  }
})

it('gates 0.2.19 host capabilities with SINCE_YUYU_0_2_19 (fail-closed)', () => {
  expect(SINCE_YUYU_0_2_19).toBe('0.2.19')
  for (const old of [undefined, null, '0.0.0', '0.2.18']) {
    expect(hostKnownSince(old, SINCE_YUYU_0_2_19), String(old)).toBe(false)
  }
  for (const ok of ['0.2.19', '0.2.20', '0.3.0']) {
    expect(hostKnownSince(ok, SINCE_YUYU_0_2_19), ok).toBe(true)
  }
})
