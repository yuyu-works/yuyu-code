import { SERVICE_NAME } from '../service-name'
import { locationQuery, type ServerApi } from './server'

/** OpenCode shares MCP servers across all sessions in a folder. */
export async function ownToolAction(
  api: ServerApi,
  cwd: string,
  action: string,
  mounted: ReadonlyMap<string, string> | undefined,
  signal: AbortSignal,
  warn: () => void,
): Promise<boolean | null> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), 2000)
  const stop = AbortSignal.any([signal, timeout.signal])
  let names: string[]
  try {
    const result = await Promise.race([
      api.request<{ data: { name: string }[] }>(
        'GET',
        `/api/mcp?${locationQuery(cwd)}`,
        undefined,
        stop,
      ),
      new Promise<never>((_, reject) => {
        stop.addEventListener('abort', () => reject(stop.reason), { once: true })
      }),
    ])
    names = result.data.map((entry) => entry.name)
    if (names.some((name) => typeof name !== 'string' || !name)) throw new Error('Invalid MCP name')
  } catch {
    if (signal.aborted) return false
    warn()
    names = [...(mounted?.keys() ?? [])]
  } finally {
    clearTimeout(timer)
  }
  if (!mounted?.has(SERVICE_NAME) || !names.includes(SERVICE_NAME)) return false
  for (const name of names) {
    if (name === SERVICE_NAME) continue
    if (action.startsWith(name.replace(/[^a-zA-Z0-9_-]/g, '_') + '_')) return null
  }
  return true
}
