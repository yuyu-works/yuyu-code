import { describe, expect, it } from 'vitest'
import enSidebar from './locales/en/sidebar.json'
import zhSidebar from './locales/zh-CN/sidebar.json'
import { hostRestartsSessions, RESTART_SESSION_SINCE } from './session-restart'
import { SINCE_KETTU_0_1_107 } from './yuyu/kettu-version'

describe('session restart host version check and copy', () => {
  it('treats Yuyu Code 0.2.11, 0.2.12 and 0.2.13 as too old to restart sessions', () => {
    expect(RESTART_SESSION_SINCE).toBe(SINCE_KETTU_0_1_107)
    expect(hostRestartsSessions('0.2.11')).toBe(false)
    expect(hostRestartsSessions('0.2.12')).toBe(false)
    expect(hostRestartsSessions('0.2.13')).toBe(false)
    expect(hostRestartsSessions(SINCE_KETTU_0_1_107)).toBe(true)
    expect(hostRestartsSessions('0.0.0')).toBe(true)
    expect(hostRestartsSessions(undefined)).toBe(true)
  })

  it('interpolates the required Yuyu Code version instead of hardcoding 0.1.97 in restart.oldHost', () => {
    expect(enSidebar.restart.oldHost).toContain('{{version}}')
    expect(enSidebar.restart.oldHost).not.toContain('0.1.97')
    expect(zhSidebar.restart.oldHost).toContain('{{version}}')
    expect(zhSidebar.restart.oldHost).not.toContain('0.1.97')
  })
})
