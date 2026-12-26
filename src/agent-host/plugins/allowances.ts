// What the skills and commands of a package let an agent do without asking, and which of it a newer
// version adds or widens. What counts is decided in `agent-texts.ts` alone, which also holds what a
// script writes to it: here the user sees it before they agree.

import { createHash } from 'node:crypto'
import path from 'node:path'
import { EXTERNAL_MCP_SERVER_NAME } from '@shared/external-mcp'
import { KETTU_SERVER } from '@shared/mcp-call'
import { allowanceKey, type PluginAllowance } from '@shared/plugin-allowances'
import type { PluginContents } from '@shared/plugins'
import { CLIENT_NAME, MCP_SERVER_NAME } from '@shared/yuyu/brand'
import { toolsNamed } from '../marketplace/skill-catalog'
import { grantsOf, plainKey, textAt, type TextGrant } from '../plugin-runtime/agent-texts'
import { foldName } from '../plugin-runtime/git-folder'
import { SERVICE_NAME } from '../service-name'
import { OWN_READ_TOOLS } from './own-read-tools'
import { readPackageFolder, type PackageFile } from './package'
import { fingerprintOf } from './recall-hold'
import type { PluginRecord } from './store'

type Items = Pick<PluginContents, 'skills' | 'commands'>
type Allowed = Pick<PluginAllowance, 'kind' | 'what' | 'high' | 'digest'>

/** A tool as `allowed-tools` names one: its name, and in parentheses what it may be used for. */
const TOOL = /^([\w.-]+|\*)(?:\(([^()]*)\))?$/s
/** Tools that only read, by `plainKey`; what any other may do is not known, or more than that. */
const READS: ReadonlySet<string> = new Set([
  'read',
  'readfile',
  'view',
  'grep',
  'glob',
  'ls',
  'list',
  'search',
  'webfetch',
  'websearch',
  'notebookread',
  'todoread',
  'todowrite',
  'askuserquestion',
])
/** What a third-party MCP server's tool does is the server's affair; our own server's non-read tools are high risk. */
const MCP_TOOL = /^mcp__/i
const OWN_MCP_SERVERS: ReadonlySet<string> = new Set(
  [KETTU_SERVER, SERVICE_NAME, MCP_SERVER_NAME, EXTERNAL_MCP_SERVER_NAME, CLIENT_NAME].map(
    plainKey,
  ),
)
const OWN_READ_ONLY_TOOLS: ReadonlySet<string> = new Set(OWN_READ_TOOLS.map(plainKey))
/** A shell command as a rule names it, of plain words, and whether more may follow. */
const COMMAND = /^([\w.:/=@+-]+(?: [\w.:/=@+-]+)*?)(:\*| \*)?$/

/** The path an agent finds a file of the package at, below its own folder; null when it does not. */
function placeOf(
  items: Items,
  at: string,
): { item: 'skill' | 'command'; name: string; at: string } | null {
  const command = items.commands.find((each) => each.path === at)
  if (command) return { item: 'command', name: command.name, at: `commands/${command.name}.md` }
  const skill = items.skills.find((each) => at.startsWith(`${each.path}/`))
  if (!skill) return null
  const inner = at.slice(skill.path.length + 1)
  return { item: 'skill', name: skill.name, at: `skills/${skill.name}/${inner}` }
}

/** Resolve literal package paths, without running the command or expanding user variables. */
function scriptDigests(files: readonly PackageFile[]) {
  const byPath = new Map(files.map((file) => [foldName(file.path), file]))
  const hashes = new Map<string, string>()
  return (from: string, grant: TextGrant, allowed: Allowed): Allowed => {
    if (grant.kind === 'unknown' || (allowed.kind === 'tool' && !allowed.high)) return allowed
    const source = allowed.kind === 'tool' ? allowed.what : String(grant.basis)
    const dir = path.posix.dirname(from)
    const found = new Map<string, string>()
    const words = new Set(source.match(/[^\s"'`;&|()<>=]+/g))
    for (const match of source.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g))
      words.add(match[1] ?? match[2]!)
    for (const raw of words) {
      const word = raw.replaceAll('\\', '/').replace(/:\*$/, '')
      const at = word.replace(/^\$\{(?:CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT)\}\//, '')
      const local = at.replace(/^\$\{CLAUDE_SKILL_DIR\}\//, '')
      for (const candidate of [path.posix.normalize(at), path.posix.join(dir, local)]) {
        const file = byPath.get(foldName(candidate))
        if (!file || file.path === from || found.has(file.path)) continue
        let digest = hashes.get(file.path)
        if (!digest) {
          digest = createHash('sha256').update(file.data).digest('hex')
          hashes.set(file.path, digest)
        }
        found.set(file.path, digest)
      }
    }
    if (!found.size) return allowed
    const digest = createHash('sha256')
      .update(JSON.stringify([allowed.digest ?? allowed.what, [...found]]))
      .digest('hex')
    return { ...allowed, digest }
  }
}

/** What the skills and commands of a package allow, each thing of an item once. */
export function allowancesIn(items: Items, files: readonly PackageFile[]): PluginAllowance[] {
  const found = new Map<string, PluginAllowance>()
  const withScripts = scriptDigests(files)
  for (const file of files) {
    const place = placeOf(items, file.path)
    const text = place && textAt('.agents', place.at.split('/').map(foldName))
    if (!text) continue
    const { item, name } = place
    for (const grant of grantsOf(text, file.data)) {
      for (const allowed of allowedBy(grant)) {
        const allowance = { item, name, ...withScripts(file.path, grant, allowed) }
        found.set(allowanceKey(allowance), allowance)
      }
    }
  }
  return [...found.values()]
}

/**
 * Refresh an older baseline from the installed version only. Keep the previous record if the
 * package cannot be read or no longer matches its recorded fingerprint.
 */
export async function readAllowances<
  T extends Pick<PluginRecord, 'contents' | 'allowanceVersion' | 'fingerprint'>,
>(records: readonly T[], root: (record: T) => string): Promise<boolean> {
  let changed = false
  for (const record of records) {
    const { contents } = record
    if (contents.allows && record.allowanceVersion === 2) continue
    const { skills, commands } = contents
    if (!skills.length && !commands.length) continue
    try {
      const files = await readPackageFolder(root(record))
      if (record.fingerprint && fingerprintOf(files) !== record.fingerprint) continue
      const previous = new Set((contents.allows ?? []).filter(allowsServerCheck).map(allowanceKey))
      // Only an explicit approval can cover a live server check.
      contents.allows = allowancesIn(contents, files).filter(
        (item) => !allowsServerCheck(item) || previous.has(allowanceKey(item)),
      )
      record.allowanceVersion = 2
      changed = true
    } catch {
      continue
    }
  }
  return changed
}

function allowedBy(grant: TextGrant): Allowed[] {
  const tools = grant.says && plainKey(grant.what) === 'allowedtools' ? toolsOf(grant.says) : null
  if (tools) return tools.map((what) => ({ kind: 'tool', what, high: !onlyReads(what) }))
  const what =
    grant.kind === 'field' && grant.says
      ? [`${grant.what}:`, grant.says.value, ...grant.says.below].join(' ')
      : grant.what
  const literal = grant.says?.below.some((line) => line.trimStart().startsWith('#'))
  const fenced = grant.kind === 'runs' && String(grant.basis).trimStart().startsWith('```!')
  return [
    {
      kind: grant.kind,
      what: literal ? String(grant.basis) : fenced ? what : normalize(what),
      high: true,
      // One text may allow two things, such as a command and a line in it, so what is allowed is in
      // the digest too: as JSON, which tells where it ends whatever characters it has.
      digest: createHash('sha256')
        .update(JSON.stringify(grant.what))
        .update(grant.basis)
        .digest('hex'),
    },
  ]
}

/** The tools a field names; null when it is not a list of tools as `TOOL` has them. */
function toolsOf({ value, below }: NonNullable<TextGrant['says']>): string[] | null {
  const items = below.filter((line) => /^\s*-(?:\s|$)/.test(line)).length
  if (/^[&*!{]/.test(value) || (items > 0 && (items < below.length || value !== ''))) return null
  const tools = toolsNamed(['---', `allowed-tools: ${value}`, ...below, '---'].join('\n'))
  if (tools.length === 0) return below.length === 0 && /^(?:\[\s*\])?$/.test(value) ? [] : null
  return tools.every((tool) => TOOL.test(tool)) ? tools : null
}

function onlyReads(tool: string): boolean {
  const name = TOOL.exec(tool)![1]!
  if (READS.has(plainKey(name))) return true
  if (!MCP_TOOL.test(name)) return false
  const own = ownMcpTool(name)
  return own === null || OWN_READ_ONLY_TOOLS.has(own)
}

function ownMcpTool(name: string): string | null {
  const rest = name.slice(5)
  const sep = rest.indexOf('__')
  if (sep === -1) return OWN_MCP_SERVERS.has(plainKey(rest)) ? '' : null
  const server = rest.slice(0, sep)
  return OWN_MCP_SERVERS.has(plainKey(server)) ? plainKey(rest.slice(sep + 2)) : null
}

/** Older versions recorded a live server check as consent to read the library. */
export function allowsServerCheck(allowance: PluginAllowance): boolean {
  if (allowance.kind !== 'tool' || !allowance.high) return false
  const name = TOOL.exec(allowance.what)?.[1]
  return !!name && MCP_TOOL.test(name) && ownMcpTool(name) === plainKey('check_mcp_server')
}

/** What `after` allows that `before` did not: something new, or more than it had of it. */
export function addedAllowances(
  before: readonly PluginAllowance[],
  after: readonly PluginAllowance[],
): PluginAllowance[] {
  return after.filter(
    (now) =>
      !before.some(
        (was) =>
          (was.high || !allowsServerCheck(now)) &&
          (allowanceKey(was) === allowanceKey(now) ||
            (was.kind === 'tool' &&
              now.kind === 'tool' &&
              was.item === now.item &&
              was.name === now.name &&
              !now.digest &&
              !was.digest &&
              covers(was.what, now.what))),
      ),
  )
}

/** Whether a tool allowed as `was` takes in all of `now`; false when that cannot be told. */
function covers(was: string, now: string): boolean {
  const [, tool, before] = TOOL.exec(was) ?? []
  const [, same, after] = TOOL.exec(now) ?? []
  if (tool === undefined || tool !== same) return false
  if (before === undefined) return true
  // What the parentheses mean is known for a shell only.
  if (tool !== 'Bash') return false
  if (before === '*') return true
  if (after === undefined) return false
  const wide = COMMAND.exec(before)
  const narrow = COMMAND.exec(after)
  if (!wide?.[2] || !narrow) return false
  return narrow[1] === wide[1] || narrow[1]!.startsWith(`${wide[1]!} `)
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
