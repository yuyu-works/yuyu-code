import { parseJsonToolInput } from './mcp-call'

const COMMAND_DIRECTORY = /^(?:cwd|dir|directory|(?:work|working|currentworking)(?:dir|directory))$/

export function isCommandDirectory(name: string, value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    COMMAND_DIRECTORY.test(name.toLowerCase().replace(/[_-]/g, ''))
  )
}

/** Clipped extras follow the complete command and directory on a separate line. */
export function commandFields(input: string | null | undefined): Record<string, unknown> | null {
  return parseJsonToolInput(input?.endsWith('\n…') ? input.split('\n', 1)[0] : (input ?? undefined))
}

/** A flag such as BypassSandbox says nothing about the command's working folder. */
export function showsCommandDirectory(input: string | null | undefined): boolean {
  const args = commandFields(input)
  return args !== null && Object.entries(args).some(([k, v]) => isCommandDirectory(k, v))
}

// Only strings and argument arrays are commands on the wire. In a large stored call an object
// in their place describes how to recover the command from the entry's existing rawInput.
export function storedCommand(command: unknown, rawInput: string | null | undefined): unknown {
  if (!rawInput) return command
  if (typeof command === 'string') {
    const start = command.indexOf(rawInput)
    if (start < 0) return command
    // Codex can show the inner script while asking to run it inside a shell.
    return { prefix: command.slice(0, start), suffix: command.slice(start + rawInput.length) }
  }
  if (Array.isArray(command) && command.every((part) => typeof part === 'string')) {
    return { lengths: command.map((part) => part.length) }
  }
  return command
}

/** Expand references only for display or approval checks. Leave normal and older inputs alone. */
export function approvalInputOf(entry: {
  commandInput?: string | null
  rawInput?: string
}): string | undefined {
  const { commandInput, rawInput } = entry
  if (!commandInput) return rawInput
  if (!rawInput || !commandInput.includes('"command":{')) return commandInput
  const header = commandInput.split('\n', 1)[0]!
  const args = parseJsonToolInput(header)
  const ref = args?.command
  if (!args || !ref || typeof ref !== 'object') return commandInput
  if (
    'prefix' in ref &&
    'suffix' in ref &&
    typeof ref.prefix === 'string' &&
    typeof ref.suffix === 'string'
  ) {
    args.command = ref.prefix + rawInput + ref.suffix
  } else if ('lengths' in ref && Array.isArray(ref.lengths)) {
    // rawInputText joins argv with one space, including when an argument itself contains spaces.
    let start = 0
    args.command = ref.lengths.map((length: number) => {
      const part = rawInput.slice(start, start + length)
      start += length + 1
      return part
    })
  }
  return JSON.stringify(args) + commandInput.slice(header.length)
}
