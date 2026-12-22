// The environment of a worker process that needs nothing of the user's.

/** What Windows needs to open a socket and to write a temporary file. */
const SYSTEM_VARIABLES = ['SystemRoot', 'TEMP']

/**
 * A short environment for `utilityProcess.fork`, with the variables in `names` that are set. It is
 * never empty, since Electron takes an empty `env` for none and passes on the app's own.
 */
export function workerEnv(...names: string[]): Record<string, string> {
  const env: Record<string, string> = { YUYU_WORKER: '1' }
  for (const name of [...SYSTEM_VARIABLES, ...names]) {
    const value = process.env[name]
    if (value) env[name] = value
  }
  return env
}
