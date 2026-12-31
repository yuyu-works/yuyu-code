// SSH tool target selection and list diagnostics.

import {
  MAX_SSH_BATCH_CONCURRENCY,
  sshServersCalled,
  type ManagedSshServer,
} from '@shared/ssh-vault'

const LIST_TRUST_BUDGET_MS = 1500

/** List hints share a deadline. Connecting still checks trust separately, without this shortcut. */
export async function trustedListTargets(
  servers: readonly ManagedSshServer[],
  check: (server: ManagedSshServer) => Promise<boolean>,
): Promise<Set<ManagedSshServer>> {
  const trusted = new Set<ManagedSshServer>()
  let next = 0
  let finished = false
  const worker = async (): Promise<void> => {
    while (!finished && next < servers.length) {
      const server = servers[next++]!
      if (server.lastCheck?.errorCode === 'known_hosts_unreadable') continue
      try {
        if ((await check(server)) && !finished) trusted.add(server)
      } catch {
        // An unreadable mount or failed alias lookup affects only this row.
      }
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, LIST_TRUST_BUDGET_MS)
  })
  const length = Math.min(MAX_SSH_BATCH_CONCURRENCY, servers.length)
  try {
    await Promise.race([Promise.all(Array.from({ length }, worker)), deadline])
  } finally {
    finished = true
    clearTimeout(timer)
  }
  return trusted
}

/**
 * Why a call that names a server in `server` or `servers` cannot go on: several servers have that
 * name, and only the user knows which one is meant. Null when every name is clear.
 */
export function ambiguousSshTargets(
  servers: readonly ManagedSshServer[],
  args: Record<string, unknown>,
): string | null {
  const named = [args.server, ...(Array.isArray(args.servers) ? args.servers : [])]
  for (const selector of named) {
    if (typeof selector !== 'string' || /^\s*group:/i.test(selector)) continue
    const called = sshServersCalled(servers, selector)
    if (called.length < 2) continue
    const list = called.map((s) => `alias ${s.alias}, user ${s.username}, id ${s.id}`).join('; ')
    return (
      `${JSON.stringify(selector.trim())} is ambiguous: ${called.length} managed SSH servers have ` +
      `that name (${list}). Nothing was done. Ask the user which one they mean, then call again ` +
      'with its id.'
    )
  }
  return null
}
