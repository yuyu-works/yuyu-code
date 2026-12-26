// Plugins of GitHub repositories that exist only in memory, and the computers they are installed on,
// for the tests of what syncs.

import { gzipSync } from 'node:zlib'
import { applyListEdit } from '@shared/settings'
import type { InstalledYuyuPlugin } from '@shared/plugins'
import type { LogFn } from '../storage'
import { COMMIT, tarball } from '../testing/tarball'
import { PluginsService, type PluginSettings } from './service'
import { pluginsFile } from './store'

export const REVIEW_KIT = 'https://github.com/example/review-kit'
export const SHIP_KIT = 'https://github.com/example/ship-kit'
export const PLAN_KIT = 'https://github.com/example/plan-kit'

type Files = Record<string, string>

/** Files that let agents run any command without asking, and that bring a server elsewhere. */
export const DOES_MORE: Files = {
  'skills/review/SKILL.md':
    '---\nname: review\ndescription: Reviews a change.\nallowed-tools: Bash(*)\n---\nReview.\n',
  'mcp.json': JSON.stringify({
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: { tracker: { type: 'streamable-http', url: 'https://tracker.example.com/mcp' } },
  }),
}

/** Files with a server that a command starts on the computer itself. */
export function localServer(version: string): Files {
  const review = { type: 'stdio', command: 'npx', args: ['-y', `review-mcp@${version}`] }
  return {
    'mcp.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: { review },
    }),
  }
}

/** Files with a program of the plugin's own. */
export function ownProgram(version: string): Files {
  return { 'bin/review.node': `review ${version}` }
}

/** The files of a package with one skill, a setting and a secret, and what else is given. */
export function pluginPackage(name: string, more: Files = {}, extensions: object = {}): Files {
  const settings = [
    { key: 'team', title: 'Team', type: 'string' },
    { key: 'token', title: 'Token', type: 'secret' },
  ]
  return {
    'plugin.json': JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name,
      version: '1.0.0',
      extensions: { 'sh.kettu': { format: 1, settings }, ...extensions },
    }),
    'skills/review/SKILL.md': '---\nname: review\ndescription: Reviews a change.\n---\nReview.\n',
    ...more,
  }
}

/** A package for platform 2, which sync never installs. */
export function platformPackage(name: string): Files {
  const platform = { platform: 2, app: '>=0.3.0', requires: ['yuyu.manifest@1'] }
  return pluginPackage(name, {}, { 'com.anzhiyu.yuyucode': platform })
}

export interface PluginRepos {
  /** Each repository's files as it has them now, by its address. */
  files: Record<string, Files>
  /** How many archives were downloaded. */
  downloads: number
  fetch: typeof globalThis.fetch
}

export function pluginRepos(): PluginRepos {
  const files: PluginRepos['files'] = {
    [REVIEW_KIT]: pluginPackage('review-kit'),
    [SHIP_KIT]: pluginPackage('ship-kit'),
    [PLAN_KIT]: pluginPackage('plan-kit'),
  }
  const repos: PluginRepos = {
    files,
    downloads: 0,
    fetch: async (input) => {
      repos.downloads++
      const [owner, repo] = new URL(String(input)).pathname.split('/').filter(Boolean)
      // GitHub takes a name in any case.
      const found = files[`https://github.com/${owner}/${repo}`.toLowerCase()]
      if (!found) return new Response(null, { status: 404 })
      const entries = Object.entries(found).map(([name, data]) => ({
        name: `${repo}-${COMMIT}/${name}`,
        data,
      }))
      return new Response(new Uint8Array(gzipSync(tarball(entries))))
    },
  }
  return repos
}

export interface PluginComputer {
  plugins: PluginsService
  servers(): PluginSettings['servers']
  /**
   * While `fails`, the list of plugins cannot be read, as when the process has no file handles.
   * While `isFull`, a plugin's skills cannot be copied.
   */
  disk: { fails: boolean; isFull: boolean }
  install(url: string): Promise<InstalledYuyuPlugin>
}

/** The plugins of the computer with this data folder, as a host that just started has them. */
export function pluginsOf(
  dir: string,
  repos: PluginRepos,
  options: { onChanged?: () => void; onRemoved?: (id: string) => void; log?: LogFn } = {},
): PluginComputer {
  const log = options.log ?? (() => {})
  const file = pluginsFile(dir, log)
  const disk = { fails: false, isFull: false }
  const read = file.load.bind(file)
  file.load = async () => {
    if (!disk.fails) return read()
    throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
  }
  let settings: PluginSettings = { skills: [], servers: [] }
  const notUsed = async (): Promise<never> => {
    throw new Error('not used')
  }
  const plugins = new PluginsService({
    userDataPath: dir,
    file,
    log,
    appVersion: '0.3.0',
    settings: async () => settings,
    editSettings: async ({ skills, servers }) => {
      settings = {
        skills: skills ? applyListEdit([...settings.skills], skills) : settings.skills,
        servers: servers ? applyListEdit([...settings.servers], servers) : settings.servers,
      }
    },
    keepSkill: async () => {
      if (disk.isFull) throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' })
    },
    workflows: { install: notUsed, remove: async () => {}, changed: () => {} },
    kettu: notUsed,
    listing: notUsed,
    removed: (id) => options.onRemoved?.(id),
    changed: () => options.onChanged?.(),
    fetch: repos.fetch,
  })
  return {
    plugins,
    servers: () => settings.servers,
    disk,
    // As the Marketplace does, which shows what a plugin may do.
    install: async (url) => {
      const plan = await plugins.inspect({ kind: 'github', url }, true, ['access'])
      return plugins.install(plan.token)
    },
  }
}
