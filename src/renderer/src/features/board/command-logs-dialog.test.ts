import { describe, expect, it, vi } from 'vitest'
import { i18n } from '@renderer/lib/i18n'
import { endedNote } from './board-model'
import { exitCodeFromSummary, hostFailureReason, scheduleModeLabel } from './command-runs-model'

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  platform: 'darwin',
  TITLE_ROW: 44,
}))

describe('scheduleModeLabel localization', () => {
  it('returns localized mode labels in en and zh-CN', () => {
    const tEn = i18n.getFixedT('en', 'board')
    expect(scheduleModeLabel('cron', tEn)).toBe('Recurring cron')
    expect(scheduleModeLabel('timer', tEn)).toBe('One-shot timer')

    const tZh = i18n.getFixedT('zh-CN', 'board')
    expect(scheduleModeLabel('cron', tZh)).toBe('周期性 Cron')
    expect(scheduleModeLabel('timer', tZh)).toBe('单次定时器')
  })
})

describe('background command summaries', () => {
  it('readsOnlyTheTrailingExitCode', () => {
    expect(exitCodeFromSummary('Background command "x" failed with exit code 1')).toBe(1)
    expect(exitCodeFromSummary('Background command "x" completed (exit code 0)')).toBe(0)
    expect(exitCodeFromSummary('(exit code -1)')).toBe(-1)
    expect(exitCodeFromSummary('Failed with exit code 2.')).toBe(2)
    expect(exitCodeFromSummary('Completed (exit code 0).')).toBe(0)
    expect(
      exitCodeFromSummary(
        'Background command "check exit code 3 handling" failed with exit code 1',
      ),
    ).toBe(1)
    expect(exitCodeFromSummary('Background command "explain exit code 3" was stopped')).toBe(null)
    expect(exitCodeFromSummary('Check (exit code 3) was stopped')).toBe(null)
    expect(exitCodeFromSummary('Command exited with code 1.')).toBe(1)
    expect(exitCodeFromSummary('Command exited with code 0.')).toBe(0)
    expect(exitCodeFromSummary('Command exited with code -1.')).toBe(-1)
    expect(exitCodeFromSummary('Command was terminated by signal or canceled.')).toBe(null)
    expect(exitCodeFromSummary('Background command "echo exited with code 3" was stopped')).toBe(
      null,
    )
    expect(exitCodeFromSummary('Failed with exit code')).toBe(null)
    expect(exitCodeFromSummary('')).toBe(null)
    expect(exitCodeFromSummary(null)).toBe(null)
  })

  it('showsHostReasonOnlyForUnrecognizedFailures', () => {
    const message = 'The preview server could not start because the port is in use.'
    expect(hostFailureReason({ status: 'failed', summary: message })).toBe(message)
    expect(
      hostFailureReason({
        status: 'failed',
        summary: 'Background command failed with exit code 1',
      }),
    ).toBe(null)
    expect(hostFailureReason({ status: 'failed', summary: 'Command exited with code 1.' })).toBe(
      null,
    )
    expect(hostFailureReason({ status: 'failed', summary: null })).toBe(null)
    expect(hostFailureReason({ status: 'failed', summary: '' })).toBe(null)
    expect(hostFailureReason({ status: 'failed', summary: '  \n' })).toBe(null)
    expect(hostFailureReason({ status: 'stopped', summary: message })).toBe(null)
    expect(hostFailureReason({ status: 'completed', summary: message })).toBe(null)
    expect(hostFailureReason({ status: 'running', summary: message })).toBe(null)
  })

  it('uses the board language for exit codes and blank failures', () => {
    const t = i18n.getFixedT('zh-CN', 'board')
    const failed = (summary: string | null) => endedNote({ status: 'failed', summary }, t)
    expect(failed('Command exited with code 1.')).toBe('退出码 1')
    expect(failed('  \n')).toBe('失败')
    expect(failed(null)).toBe('失败')
    expect(failed('Port in use')).toBe('Port in use')
  })
})
