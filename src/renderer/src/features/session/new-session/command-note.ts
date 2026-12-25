export type NewSessionCommandNote = 'loading' | 'reading' | 'chooseProject'

/** What the new-session slash menu says while its prepared command list is unavailable. */
export function newSessionCommandNote(input: {
  hasAgent: boolean
  signIn: boolean
  task: boolean
  ready: boolean
  opening: boolean
  commandsHash: string | undefined
  commandsAvailable: boolean
  commandsLoading: boolean
  commandsError: string | null
}): NewSessionCommandNote | null {
  if (!input.hasAgent || input.signIn || input.task) return null
  if (!input.ready) return 'chooseProject'
  const readingCommands =
    input.commandsHash !== undefined &&
    !input.commandsAvailable &&
    (input.commandsLoading || input.commandsError === null)
  if (!input.opening && !readingCommands) return null
  return readingCommands ? 'reading' : 'loading'
}
