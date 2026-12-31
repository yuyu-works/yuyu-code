import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { YUYU_STRINGS } from './strings'

const ZH_DIR = fileURLToPath(new URL('../locales/zh-CN', import.meta.url))

const AGENT_RE = /\bagents?\b/i
const HOST_WORD_RE = /宿主/
const KEYCHAIN_WORD_RE = /钥匙串/

// Exceptions keyed by `<file>.json:<key>` with a short reason why the word stays.
const AGENT_EXCEPTIONS: Readonly<Record<string, string>> = {
  'bots.json:importDialog.skillHintsCount': '.agents/skills directory path',
  'host.json:agent.sdkLacks': 'Claude Agent SDK product name',
  'host.json:agent.crowMcpMissingModule': '~/.agents/crow/config.yaml config path',
  'host.json:agent.crowMcpBinaryNotOnPath': '~/.agents/crow/config.yaml config path',
  'host.json:agent.crowMcpConnectFailedMacos': '~/.agents/crow/config.yaml config path',
  'host.json:agent.crowMcpConnectFailed': '~/.agents/crow/config.yaml config path',
  'host.json:detect.crowMacosMcpNoteBody': '~/.agents/crow/config.yaml config path',
  'host.json:detect.hint.pi': '@earendil-works/pi-coding-agent package name',
  'host.json:detect.hint.omp': '@oh-my-pi/pi-coding-agent package name',
  'host.json:detect.hint.hermes': 'Hermes Agent product name',
  'host.json:detect.hint.fakeAgent': 'Fake agent dev harness and tools/fake-agent/main.ts path',
  'host.json:antigravity.agentsLinked.description': '.agents directory name',
  'host.json:glm.auth.setupDescription': 'glm-acp-agent CLI command',
  'host.json:workflowFile.agentOrYou': 'literal workflow YAML value "agent"',
  'marketplace.json:skills.library.foundElsewhereNote': '~/.agents/skills directory path',
  'session.json:agentStart.installingSdk': 'Claude Agent SDK product name',
  'settings.json:conversation.autoArchiveFinishedSessions.keywords': 'search keywords',
  'settings.json:computer.allowRemoteAgentAutomation.keywords': 'search keywords',
  'settings.json:agents.add.folderNewHint': '.kettu/agents directory path',
  'settings.json:agents.key.notSetGlm': 'GLM Agent product name',
  'settings.json:agents.key.noteGlm': 'GLM Agent product name',
  'settings.json:agents.workflow.defaultStepAgent.keywords': 'search keywords',
  'settings.json:artifacts.keywords': 'search keywords',
  'settings.json:hosts.add.ssh.errors.auth': 'ssh-agent daemon reference',
  'settings.json:hosts.add.ssh.manual.agent': 'ssh-agent login method',
  'settings.json:hosts.add.ssh.manual.agentHint': 'ssh-agent login hint',
  'settings.json:hosts.page.sshNote': 'SSH agent reference',
  'settings.json:harnesses.cliUpdateBodySdk': 'Claude Agent SDK product name',
  'settings.json:sshServers.login.methodAgent': 'SSH Agent login method',
  'settings.json:sshServers.login.agentOf': 'remote SSH Agent label',
  'settings.json:sshServers.login.agentSystem': 'system ssh-agent label',
  'settings.json:sshServers.login.agentSocket': 'SSH agent socket label',
  'settings.json:sshServers.login.agentCustomHint': 'SSH agent socket path hint',
  'settings.json:sshServers.login.agentLooking': 'SSH agent key lookup status',
  'settings.json:sshServers.login.agentUnavailable': 'SSH agent connection error',
  'settings.json:sshServers.login.agentEmpty': 'SSH agent empty key list',
  'settings.json:sshServers.login.agentKeys_other': 'SSH agent loaded keys count',
  'settings.json:sshServers.login.originLocalAgent': 'local SSH Agent label',
  'ssh.json:probeError.short.agentUnavailable': 'SSH Agent probe error title',
  'ssh.json:probeError.detail.agentUnavailable': 'SSH Agent probe error detail',
  'usage.json:settings.fromComputer.description': 'Hermes Agent product name',
  'usage.json:settings.fromComputer.description_web': 'Hermes Agent product name',
}

const HOST_WORD_EXCEPTIONS: Readonly<Record<string, string>> = {}

const KEYCHAIN_EXCEPTIONS: Readonly<Record<string, string>> = {
  'browser.json:signIns.prompt.ask': 'macOS Keychain prompt preview',
  'browser.json:signIns.prompt.password': 'macOS login keychain prompt preview',
  'host.json:agent.keychainRefused': 'macOS-only Keychain refusal for Cursor usage',
  'marketplace.json:plugin.profiles.unlock': 'macOS-only locked storage message',
}

function stripMarkup(text: string): string {
  return text.replace(/\{\{[^}]*\}\}/g, '').replace(/<[^>]+>/g, '')
}

function flatten(
  value: unknown,
  prefix: string,
  out: Map<string, string[]>,
): Map<string, string[]> {
  if (typeof value === 'string') {
    out.set(prefix, [value])
  } else if (Array.isArray(value)) {
    out.set(
      prefix,
      value.filter((item): item is string => typeof item === 'string'),
    )
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out)
    }
  }
  return out
}

function loadZhCatalogEntries(): Map<string, string[]> {
  const entries = new Map<string, string[]>()
  const files = readdirSync(ZH_DIR)
    .filter((file) => file.endsWith('.json'))
    .sort()
  for (const file of files) {
    const data = JSON.parse(readFileSync(join(ZH_DIR, file), 'utf8')) as unknown
    for (const [key, texts] of flatten(data, '', new Map())) {
      entries.set(`${file}:${key}`, texts)
    }
  }
  return entries
}

function loadYuyuZhOverrides(): Map<string, string[]> {
  const entries = new Map<string, string[]>()
  const zhOverrides = YUYU_STRINGS['zh-CN'] ?? {}
  for (const [namespace, strings] of Object.entries(zhOverrides)) {
    for (const [key, text] of Object.entries(strings)) {
      entries.set(`${namespace}.json:${key}`, [text])
    }
  }
  return entries
}

function findIssues(
  catalogEntries: ReadonlyMap<string, string[]>,
  overrideEntries: ReadonlyMap<string, string[]>,
  pattern: RegExp,
  exceptions: Readonly<Record<string, string>>,
): string[] {
  const issues: string[] = []
  const matched = new Set<string>()

  for (const [ref, texts] of catalogEntries) {
    const hits = texts.some((text) => pattern.test(stripMarkup(text)))
    if (!hits) continue
    if (ref in exceptions) matched.add(ref)
    else issues.push(`${ref}: ${texts.join(' | ')}`)
  }

  for (const [ref, texts] of overrideEntries) {
    const hits = texts.some((text) => pattern.test(stripMarkup(text)))
    if (!hits) continue
    if (ref in exceptions) matched.add(ref)
    else issues.push(`strings.ts:${ref}: ${texts.join(' | ')}`)
  }

  for (const ref of Object.keys(exceptions)) {
    if (!catalogEntries.has(ref)) {
      issues.push(`missing exception key: ${ref}`)
    } else if (!matched.has(ref)) {
      issues.push(`stale exception key (no longer matches): ${ref}`)
    }
  }

  return issues
}

describe('zh-CN plain words', () => {
  const catalogEntries = loadZhCatalogEntries()
  const overrideEntries = loadYuyuZhOverrides()

  it('uses plain Chinese instead of standalone Agent/agent outside the allowlist', () => {
    expect(findIssues(catalogEntries, overrideEntries, AGENT_RE, AGENT_EXCEPTIONS)).toEqual([])
  })

  it('uses plain Chinese instead of host jargon outside the allowlist', () => {
    expect(findIssues(catalogEntries, overrideEntries, HOST_WORD_RE, HOST_WORD_EXCEPTIONS)).toEqual(
      [],
    )
  })

  it('limits keychain wording to macOS-only entries in the allowlist', () => {
    expect(
      findIssues(catalogEntries, overrideEntries, KEYCHAIN_WORD_RE, KEYCHAIN_EXCEPTIONS),
    ).toEqual([])
  })
})
