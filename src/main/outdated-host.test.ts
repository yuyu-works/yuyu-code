import { describe, expect, it } from 'vitest'
import type { HostStatus } from '@shared/remote/hosts'
import { SINCE_KETTU_0_1_107 } from '@shared/yuyu/kettu-version'
import { resumeUnsure, tellsRepeats } from './outdated-host'

function host(id: string, version?: string, name = 'OldMac'): HostStatus {
  return {
    id,
    name,
    platform: 'darwin',
    ...(version !== undefined ? { version } : {}),
  } as HostStatus
}

describe('outdated-host send-once version check', () => {
  it('treats Yuyu Code 0.2.11, 0.2.12 and 0.2.13 as too old for send-once repeat checks', () => {
    expect(tellsRepeats([host('h1', '0.2.11')], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1', '0.2.12')], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1', '0.2.13')], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1', '0.2.14-beta.1')], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1', '0.0.0')], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1', '0.0.0-dev')], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1', '')], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1', 'v0.2.14')], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1')], 'h1')).toBe(false)
    expect(tellsRepeats([], 'h1')).toBe(false)
    expect(tellsRepeats([host('h1', SINCE_KETTU_0_1_107)], 'h1')).toBe(true)
  })

  it('names the Yuyu Code release version in resumeUnsure', () => {
    const message = resumeUnsure([host('h1', '0.2.12', 'OldMac')], 'h1')
    expect(message).toContain('OldMac')
    expect(message).toContain(SINCE_KETTU_0_1_107)
    expect(message).not.toContain('0.1.102')
  })
})
