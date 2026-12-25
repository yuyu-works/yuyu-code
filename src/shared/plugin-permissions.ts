// Every permission a plugin may ask for, in one table: its risk, the texts the consent shows and
// whether anything uses it yet. The manifest check, the consent, the exposure map, the generated
// `packages/plugin-api/capabilities.json` and the plugin API's types all follow this table, so a
// permission is added here and nowhere else.

import { PLATFORM_PERMISSION_RISK } from './plugin-platform'

/** How much a permission lets a script do; the high ones show in red on the consent. */
export type PermissionRisk = 'normal' | 'caution' | 'high'

interface PermissionRow {
  risk: PermissionRisk
  /** Its name in the `marketplace` texts, under `plugin.permission`. */
  text: string
  /**
   * Nothing in Kettu uses it yet, so a manifest that asks for it is refused. The change that
   * brings the first call, event or manifest field for it takes this off.
   */
  pending?: true
  /**
   * Yuyu Code does not give it to plugins, though the table knows it: a manifest that asks for it
   * is refused, as for a pending one.
   */
  withheld?: true
}

export const PERMISSION_TABLE = {
  // Sessions
  'sessions.summary': { risk: 'normal', text: 'sessionsSummary' },
  'sessions.content': { risk: 'high', text: 'sessionsContent' },
  'sessions.start': { risk: 'high', text: 'sessionsStart' },
  'sessions.control': { risk: 'high', text: 'sessionsControl' },
  // Around a message and an approval
  'prompt.attach': { risk: 'caution', text: 'promptAttach' },
  'prompt.rewrite': { risk: 'high', text: 'promptRewrite' },
  // Which account a turn runs on, and so who pays for it, is only ever the user's choice.
  'requests.check': { risk: 'caution', text: 'requestsCheck' },
  'requests.answer': { risk: 'high', text: 'requestsAnswer' },
  'requests.decide': { risk: 'high', text: 'requestsDecide' },
  // The computer
  'files.read': { risk: 'high', text: 'filesRead' },
  'files.write': { risk: 'high', text: 'filesWrite' },
  'files.anywhere': { risk: 'high', text: 'filesAnywhere' },
  'process.run': { risk: 'high', text: 'processRun' },
  native: { risk: 'high', text: 'native' },
  terminal: { risk: 'high', text: 'terminal' },
  'git.read': { risk: 'caution', text: 'gitRead' },
  'git.write': { risk: 'high', text: 'gitWrite' },
  'system.notify': { risk: 'normal', text: 'systemNotify' },
  'system.open': { risk: 'normal', text: 'systemOpen' },
  'system.clipboard': { risk: 'caution', text: 'systemClipboard' },
  'system.shortcuts': { risk: 'caution', text: 'systemShortcuts' },
  background: { risk: 'caution', text: 'background' },
  // The network; `network:<domain>` is not listed, since it names its domain
  'network:*': { risk: 'high', text: 'networkAny' },
  'network.custom': { risk: 'high', text: 'networkCustom' },
  'network.listen': { risk: 'high', text: 'networkListen' },
  // Models and agents
  'models.ask': { risk: 'caution', text: 'modelsAsk' },
  'providers.read': { risk: 'normal', text: 'providersRead' },
  'providers.register': { risk: 'high', text: 'providersRegister' },
  'agents.register': { risk: 'high', text: 'agentsRegister' },
  tools: { risk: 'normal', text: 'tools' },
  'extensions.register': { risk: 'high', text: 'extensionsRegister' },
  'plugins.call': { risk: 'caution', text: 'pluginsCall' },
  // What Kettu holds
  'workspace.read': { risk: 'normal', text: 'workspaceRead' },
  'projects.paths': { risk: 'caution', text: 'projectsPaths' },
  'projects.add': { risk: 'caution', text: 'projectsAdd' },
  artifacts: { risk: 'caution', text: 'artifacts' },
  memory: { risk: 'high', text: 'memory' },
  automation: { risk: 'high', text: 'automation' },
  'bots.bridge': { risk: 'high', text: 'botsBridge' },
  'bots.manage': { risk: 'high', text: 'botsManage' },
  'settings.write': { risk: 'high', text: 'settingsWrite' },
  'usage.read': { risk: 'normal', text: 'usageRead' },
  // What an agent drives
  'browser.control': { risk: 'high', text: 'browserControl' },
  'devices.control': { risk: 'high', text: 'devicesControl' },
  'computer.control': { risk: 'high', text: 'computerControl' },
  ssh: { risk: 'high', text: 'ssh' },
  // Other computers
  'remote.hosts': { risk: 'normal', text: 'remoteHosts' },
  'remote.stream': { risk: 'high', text: 'remoteStream' },
  'remote.forward': { risk: 'high', text: 'remoteForward' },
  'kettu.connector': { risk: 'high', text: 'kettuConnector' },
  'desktop.control': { risk: 'high', text: 'desktopControl' },
} as const satisfies Record<string, PermissionRow>

/** A permission of the table: every one but `network:<domain>`. */
export type FixedPermission = keyof typeof PERMISSION_TABLE
export type PermissionText = (typeof PERMISSION_TABLE)[FixedPermission]['text']

const ROWS: Readonly<Record<string, PermissionRow>> = PERMISSION_TABLE

/** Whether a manifest may ask for a permission of the table. */
function isOffered(permission: string): boolean {
  const { pending, withheld } = ROWS[permission]!
  return !pending && !withheld
}

/** Every permission of the table that a manifest may ask for. */
export const PLUGIN_PERMISSIONS: readonly FixedPermission[] = (
  Object.keys(PERMISSION_TABLE) as FixedPermission[]
).filter(isOffered)

const NETWORK_PREFIX = 'network:'
// A host name, or one with a leading `*.` for its subdomains.
const NETWORK_DOMAIN = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** Whether `text` is a permission a plugin may declare: one of the table, or `network:<domain>`. */
export function isPluginPermission(text: string): boolean {
  if (Object.hasOwn(ROWS, text)) return isOffered(text)
  return text.startsWith(NETWORK_PREFIX) && NETWORK_DOMAIN.test(text.slice(NETWORK_PREFIX.length))
}

/**
 * What a permission also grants. When one is split, the old name keeps all it stood for, since that
 * is what the user agreed to: list the new names here under it.
 */
const PERMISSION_INCLUDES: Readonly<Record<string, readonly string[]>> = {}

/** Whether a plugin that declares `granted` may do what `permission` stands for. */
export function hasPermission(
  granted: readonly string[],
  permission: string,
  includes = PERMISSION_INCLUDES,
): boolean {
  return (
    granted.includes(permission) ||
    granted.some((name) => Object.hasOwn(includes, name) && includes[name]!.includes(permission))
  )
}

/** The domain a `network:<domain>` permission names, `*.` included; null for any other. */
export function networkDomain(permission: string): string | null {
  if (!permission.startsWith(NETWORK_PREFIX)) return null
  const domain = permission.slice(NETWORK_PREFIX.length)
  return NETWORK_DOMAIN.test(domain) ? domain : null
}

/** Whether a host name is one a granted domain covers: it, or under it for a `*.` domain. */
export function domainCovers(domain: string, host: string): boolean {
  if (!domain.startsWith('*.')) return host === domain
  return host.endsWith(domain.slice(1)) && host.length > domain.length - 1
}

export function permissionRisk(permission: string): PermissionRisk {
  return Object.hasOwn(ROWS, permission) ? ROWS[permission]!.risk : 'normal'
}

// Only desktop platform permissions with a first-use prompt belong here. These are not v1 grants.
const DESKTOP_PERMISSION_TEXT = {
  'yuyu.profiles.use': 'profilesUse',
  'yuyu.files.pick': 'filesPick',
  'yuyu.jobs.submit': 'jobsSubmit',
} as const satisfies Partial<Record<keyof typeof PLATFORM_PERMISSION_RISK, string>>

type DesktopPermission = keyof typeof DESKTOP_PERMISSION_TEXT
type ConsentText =
  | PermissionText
  | (typeof DESKTOP_PERMISSION_TEXT)[DesktopPermission]
  | 'network'
  | 'networkSubdomains'

/** A permission as the consent card lists it: its risk and the keys of its texts. */
export interface PluginPermissionInfo {
  permission: string
  risk: PermissionRisk
  /** Keys in the `marketplace` texts, in English and Chinese alike. */
  nameKey: `plugin.permission.${ConsentText}.name`
  descriptionKey: `plugin.permission.${ConsentText}.description`
  /** What the texts fill in: a network permission's domain as declared, a `*.` one with its `*.`. */
  params: { domain?: string }
}

/** Describes permissions available for desktop consent. Unknown requests cannot be approved. */
export function describePermission(permission: string): PluginPermissionInfo | null {
  const domain = networkDomain(permission)
  let text: ConsentText
  let risk = permissionRisk(permission)
  if (domain !== null) {
    text = domain.startsWith('*.') ? 'networkSubdomains' : 'network'
  } else if (Object.hasOwn(DESKTOP_PERMISSION_TEXT, permission)) {
    text = DESKTOP_PERMISSION_TEXT[permission as DesktopPermission]
    risk = PLATFORM_PERMISSION_RISK[permission as DesktopPermission]
  } else if (isPluginPermission(permission)) {
    text = PERMISSION_TABLE[permission as FixedPermission].text
  } else {
    return null
  }
  return {
    permission,
    risk,
    nameKey: `plugin.permission.${text}.name`,
    descriptionKey: `plugin.permission.${text}.description`,
    params: domain === null ? {} : { domain },
  }
}
