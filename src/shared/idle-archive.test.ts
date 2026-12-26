import { describe, expect, it } from 'vitest'
import {
  areIdleArchiveBackupFiles,
  idleArchiveDialogMode,
  idleArchiveRowNote,
  skipsIdleArchiveConfirm,
} from './idle-archive'

const BACKUPS = ['/tmp/state/agent-inbox.json.corrupt-1.json']

describe('idle-archive pause display rules', () => {
  it('shows the paused note only while auto-archive is active and backups hold it', () => {
    expect(idleArchiveRowNote({ days: 7, confirmed: 7, pause: { files: BACKUPS } })).toEqual({
      kind: 'paused',
      files: BACKUPS,
    })
    expect(idleArchiveRowNote({ days: 7, confirmed: 7, pause: { files: [] } })).toEqual({
      kind: 'default',
    })
    // Older hosts do not report pause state, so the description stays unchanged.
    expect(idleArchiveRowNote({ days: 7, confirmed: 7, pause: null })).toEqual({
      kind: 'default',
    })
    expect(idleArchiveRowNote({ days: 7, confirmed: 7, pause: undefined })).toEqual({
      kind: 'default',
    })
    // Turned off: nothing is paused.
    expect(idleArchiveRowNote({ days: null, confirmed: null, pause: { files: BACKUPS } })).toEqual({
      kind: 'default',
    })
    // Waiting for confirmation from another computer keeps the waiting note until confirmed.
    expect(idleArchiveRowNote({ days: 7, confirmed: null, pause: { files: BACKUPS } })).toEqual({
      kind: 'waiting',
      days: 7,
    })
  })

  it('keeps the confirmation dialog from promising immediate archiving while paused', () => {
    expect(idleArchiveDialogMode({ count: 0, paused: { files: BACKUPS } })).toEqual({
      kind: 'paused',
      files: BACKUPS,
    })
    expect(idleArchiveDialogMode({ count: 3, paused: { files: BACKUPS } })).toEqual({
      kind: 'paused',
      files: BACKUPS,
    })
    expect(idleArchiveDialogMode({ count: 3, paused: { files: [] } })).toEqual({
      kind: 'count',
      count: 3,
    })
    expect(idleArchiveDialogMode({ count: 3 })).toEqual({
      kind: 'count',
      count: 3,
    })
    expect(idleArchiveDialogMode({ count: 0 })).toEqual({ kind: 'none' })
  })

  it('does not silently skip confirmation on a shorter window while paused', () => {
    expect(skipsIdleArchiveConfirm('if-any', { count: 0, paused: { files: BACKUPS } })).toBe(false)
    expect(skipsIdleArchiveConfirm('if-any', { count: 0, paused: { files: [] } })).toBe(true)
    expect(skipsIdleArchiveConfirm('if-any', { count: 0 })).toBe(true)
    expect(skipsIdleArchiveConfirm('always', { count: 0 })).toBe(false)
  })

  it('distinguishes backup copies from live files when hinting what to do', () => {
    expect(
      areIdleArchiveBackupFiles([
        '/tmp/state/agent-inbox.json.corrupt-2026-10-20T12-00-00-000Z.json',
        'C:\\Users\\me\\state\\threads.db.corrupt-2026-10-20T12-00-00-000Z',
      ]),
    ).toBe(true)
    expect(areIdleArchiveBackupFiles(['/tmp/state/threads.db'])).toBe(false)
    expect(areIdleArchiveBackupFiles([...BACKUPS, '/tmp/state/agent-inbox.json'])).toBe(false)
    expect(areIdleArchiveBackupFiles([])).toBe(false)
  })
})
