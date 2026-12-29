import type { TeamToolConfirmationRequest } from './team-isolation'

const SHELL = /(^|[\\/])(ba|z|da|k|fi)?sh(\.exe)?$/

/**
 * What a run wants to do. A command stays as the shell gets it. An older host sends only its words,
 * with the quotes taken off, so there only a word with a space in it gets them back: in quotes, `&&`
 * or `$(...)` would look harmless.
 */
export function commandText({
  command,
  executable,
  args = [],
  toolName,
  targetPaths,
  cwd,
}: Pick<
  TeamToolConfirmationRequest,
  'command' | 'executable' | 'args' | 'toolName' | 'targetPaths' | 'cwd'
>): string {
  if (command !== undefined) return command
  if (!executable) {
    const inside = `${cwd}/`
    const paths = targetPaths.map((p) => (p.startsWith(inside) ? p.slice(inside.length) : p))
    return [toolName, ...paths].join(' ')
  }
  const [flag, script, ...rest] = args
  if (SHELL.test(executable) && flag && /^-[a-z]*c$/.test(flag) && script && !rest.length) {
    return script
  }
  return [executable, ...args]
    .map((word) => (/\s|^$/.test(word) ? `'${word.replaceAll("'", `'\\''`)}'` : word))
    .join(' ')
}
