// Doubao CLI's clients on a computer share one `--type=service` process (checked on 2.41.1). It is
// a child of the client that started first, runs the commands of them all, and exits by itself once
// the last of them is gone. When the app's client is that first one, stopping it must leave the
// service: a `SIGTERM` to it makes the user's own clients exit too, and a kill leaves them without
// one. On macOS and Linux it leads a process group of its own, which `excludeDetached` spares.
// Windows has no groups, so only its command line tells it apart there. Main imports this file too,
// for the agents of a host that died.

import { harnessOf, type AgentId } from '@shared/agents'
import {
  descendantsOf,
  stopTrees,
  terminateTrees,
  type ProcessControl,
  type ProcessId,
  type ProcessRow,
  type Terminated,
  type ToolOptions,
  type TreeOptions,
  type TreeRoot,
} from './process-tree'

const SERVICE = /[\\/]doubao(?:\.exe)?"?\s(?:.*\s)?--type=service(?:\s|$)/i

/** An agent's process as the root of its tree, marked when it is Doubao's. */
export function treeRoot(agentId: AgentId, { pid, startedAt }: ProcessId): TreeRoot {
  return { pid, startedAt, ...(harnessOf(agentId) === 'doubao' ? { doubao: true } : {}) }
}

/**
 * What lists and stops Doubao's trees, and only those: on Windows, `control` with the service left
 * out of its listings, so that neither it nor what it runs, which may be for another client, counts
 * as part of a tree.
 */
export function sparingDoubaoService(control: ProcessControl): ProcessControl {
  if (control.platform !== 'win32') return control
  const list = async (options?: ToolOptions): Promise<ProcessRow[]> => {
    const rows = await (control.listWithCommand ?? control.list)(options)
    return rows.filter(({ command }) => !command || !SERVICE.test(command))
  }
  return {
    ...control,
    list,
    // `/T` would end the service as well, so each of the others is ended by itself.
    async taskkill(pids, options) {
      const rows = await list(options)
      const tree = pids.flatMap((pid) => [pid, ...descendantsOf(rows, pid).map((row) => row.pid)])
      for (const pid of new Set(tree)) {
        try {
          control.kill(pid, 'SIGKILL')
        } catch {
          // Already gone, or not the user's to end: `taskkill` passes over both too.
        }
      }
    },
  }
}

/** Runs `stop` over `roots`: on Windows, Doubao's apart from the others', sparing its service. */
async function stopApart(
  control: ProcessControl,
  roots: TreeRoot[],
  stop: (control: ProcessControl, roots: TreeRoot[]) => Promise<Terminated>,
): Promise<Terminated> {
  const sparing = sparingDoubaoService(control)
  const doubao = roots.filter((root) => root.doubao)
  if (sparing === control || doubao.length === 0) return stop(control, roots)
  const others = roots.filter((root) => !root.doubao)
  const stopped = await Promise.all([
    stop(sparing, doubao),
    ...(others.length > 0 ? [stop(control, others)] : []),
  ])
  return {
    members: stopped.flatMap(({ members }) => members),
    leaders: new Set(stopped.flatMap(({ leaders }) => [...leaders])),
    failures: stopped.flatMap(({ failures }) => failures),
  }
}

/** `terminateTrees` for the trees of any agents. */
export function terminateAgentTrees(
  control: ProcessControl,
  roots: TreeRoot[],
  tools?: ToolOptions,
  options?: TreeOptions,
): Promise<Terminated> {
  return stopApart(control, roots, (by, apart) => terminateTrees(by, apart, tools, options))
}

/** `stopTrees` for the trees of any agents. */
export function stopAgentTrees(
  control: ProcessControl,
  roots: TreeRoot[],
  graceMs: number,
  options?: TreeOptions,
): Promise<Terminated> {
  return stopApart(control, roots, (by, apart) => stopTrees(by, apart, graceMs, options))
}
