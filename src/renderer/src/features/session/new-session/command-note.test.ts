import { describe, expect, it } from 'vitest'
import { newSessionCommandNote } from './command-note'

const readyDraft = {
  hasAgent: true,
  signIn: false,
  task: false,
  ready: true,
  opening: false,
  commandsHash: 'a'.repeat(64),
  commandsAvailable: false,
  commandsLoading: true,
  commandsError: null,
}

describe('new-session prepared command note', () => {
  it('shows Reading while a hashed command list is in flight', () => {
    expect(newSessionCommandNote(readyDraft)).toBe('reading')
  })

  it('stops showing a spinner after failure so the user can retry', () => {
    expect(
      newSessionCommandNote({
        ...readyDraft,
        commandsLoading: false,
        commandsError: 'temporary network failure',
      }),
    ).toBeNull()
  })

  it('clears the note once commands are available', () => {
    expect(
      newSessionCommandNote({ ...readyDraft, commandsLoading: false, commandsAvailable: true }),
    ).toBeNull()
  })
})
