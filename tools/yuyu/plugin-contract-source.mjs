// Read the host's tables from the specified revision, even if HEAD has moved.
// Only installed dependencies and Node builtins come from outside the revision.
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { isDeepStrictEqual } from 'node:util'

// The bundler supports both default and named imports of JSON catalogs.
function jsonModule(text) {
  const names = Object.keys(JSON.parse(text)).filter((key) => key !== 'default')
  return [
    `const data = JSON.parse(${JSON.stringify(text)})`,
    'export default data',
    ...names.map((name, index) => {
      const key = JSON.stringify(name)
      return `const item${index} = data[${key}]; export { item${index} as ${key} }`
    }),
  ].join('\n')
}

async function hostTables(git, sha) {
  const root = `plugin://${sha}/`
  const files = new Set(git('ls-tree', '-r', '--name-only', sha).split('\n'))
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith(root)) return { url: specifier, shortCircuit: true }
      if (!context.parentURL?.startsWith(root)) return next(specifier, context)
      // Node cannot infer all named exports of this CommonJS dependency.
      if (specifier === 'ssh2') return { url: root + 'ssh2', shortCircuit: true }
      if (specifier.startsWith('@shared/')) specifier = '/src/shared/' + specifier.slice(8)
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
        const name = specifier.startsWith('semver/') ? `${specifier}.js` : specifier
        return next(name, { ...context, parentURL: import.meta.url })
      }
      const url = new URL(specifier, context.parentURL)
      const file = url.pathname.slice(1)
      const path = [file, file + '.ts', file + '/index.ts'].find((path) => files.has(path))
      if (!path) throw new Error(`Missing ${sha}:${file}`)
      return { url: root + path + url.search, shortCircuit: true }
    },
    load(url, context, next) {
      if (!url.startsWith(root)) return next(url, context)
      const file = new URL(url).pathname.slice(1)
      if (file === 'ssh2') {
        const source = `import ssh from '${import.meta.resolve('ssh2')}'
          export const { Client, OpenSSHAgent, utils } = ssh`
        return { format: 'module', source, shortCircuit: true }
      }
      const text = git('show', sha + ':' + file)
      let source
      if (url.endsWith('?raw')) source = `export default ${JSON.stringify(text)}`
      else if (file.endsWith('.json')) source = jsonModule(text)
      else source = stripTypeScriptTypes(text, { mode: 'transform', sourceUrl: file })
      return { format: 'module', source, shortCircuit: true }
    },
  })
  try {
    const load = (path) => import(root + 'src/' + path + '.ts')
    const { createPluginApi } = await load('agent-host/plugin-runtime/functions')
    const domains = 'agent-host/host/plugin-domains'
    const parts = () => {
      throw new Error('No call runs here')
    }
    const calls = createPluginApi({
      sessions: {},
      own: {},
      channels: {},
      domains: files.has('src/' + domains + '.ts')
        ? (await load(domains)).createPluginDomains(parts).calls
        : {},
    })
    const optional = async (name) =>
      files.has('src/shared/' + name + '.ts') ? load('shared/' + name) : {}
    return {
      calls,
      ...(await load('shared/plugins')),
      ...(await load('shared/plugin-platform')),
      ...(await load('shared/plugin-views')),
      ...(await optional('plugin-pages')),
      ...(await optional('plugin-jobs')),
      ...(await optional('plugin-media')),
      ...(await optional('plugin-files')),
      ...(await optional('plugin-events')),
      ...(await load('agent-host/plugin-runtime/yuyu-api')),
      ...(await load('agent-host/plugins/platform')),
      ...(await load('agent-host/plugins/manifest')),
    }
  } finally {
    hook.deregister()
  }
}

export async function releaseEvidence(git, sha) {
  const host = await hostTables(git, sha)
  const surface = host.MANIFEST_SURFACE
  const values = {
    schema: surface.schemas,
    'setting.type': surface.settingTypes,
    'tool.argument.type': surface.toolArgumentTypes,
    'view.kind': host.PLUGIN_VIEW_KINDS,
    'view.icon': host.PLUGIN_VIEW_ICONS,
    'view.tone': host.PLUGIN_VIEW_TONES,
    'page.widthClass': host.PAGE_WIDTH_CLASSES,
    'page.icon': host.PAGE_ICONS,
    'page.jobState': host.PAGE_JOB_STATES,
    'page.cellState': host.PAGE_CELL_STATES,
    'page.outcome': host.PLUGIN_PAGE_OUTCOMES,
    'job.failureCode': host.PLUGIN_JOB_FAILURE_CODES,
    'files.accept': host.MEDIA_TYPES,
    'files.source': host.PLUGIN_PICK_SOURCES,
    'files.failureCode': host.PLUGIN_PICK_FAILURE_CODES,
    ...host.PLATFORM_VALUES,
  }
  const limits = {
    platform: host.PLATFORM_LIMITS,
    pages: host.PLUGIN_PAGE_LIMITS,
    jobs: host.PLUGIN_JOB_LIMITS,
    media: host.MEDIA_LIMITS,
  }

  return (path, entry) => {
    const [table, key, field] = path.split('/')
    const permission = table === 'permissions' ? host.PERMISSION_TABLE?.[key] : undefined
    if (
      permission?.pending ||
      permission?.withheld ||
      (table === 'permissions' && host.PLANNED_PERMISSIONS.includes(key))
    ) {
      return { reserved: 'Permission is planned or withheld by the host' }
    }
    const tools =
      path === 'fields/com.anzhiyu.yuyucode/tools' ||
      (table === 'fields' && key === 'yuyu.tools') ||
      (table === 'values' && key === 'yuyu.tools.input.type')
    const required = tools
      ? 'yuyu.tools@1'
      : table === 'permissions'
        ? (host.PERMISSION_CAPABILITY[key] ?? entry.capability)
        : entry.capability
    if (required && !host.PLUGIN_CAPABILITIES.includes(required)) {
      return { reserved: `Host does not offer ${required}` }
    }

    let offered = false
    switch (table) {
      case 'permissions':
        offered = host.PLUGIN_PERMISSIONS.includes(key) || host.PLATFORM_PERMISSIONS.includes(key)
        break
      case 'calls': {
        const call = host.calls[key]
        offered =
          typeof call?.run === 'function' && isDeepStrictEqual(call.permission, entry.permission)
        break
      }
      case 'events':
        offered =
          host.ALL_PLUGIN_EVENTS.includes(key) &&
          Object.hasOwn(host.PLUGIN_EVENT_PERMISSIONS ?? {}, key) &&
          isDeepStrictEqual(host.PLUGIN_EVENT_PERMISSIONS?.[key], entry.permission)
        break
      case 'fields':
        offered = new Set(surface.fields[key]).has(field)
        break
      case 'values':
        offered = new Set(values[key]).has(field)
        break
      case 'limits':
        offered =
          Object.hasOwn(limits, key) &&
          Object.keys(entry.values).length > 0 &&
          Object.entries(entry.values).every(([name, value]) => limits[key]?.[name] === value)
        break
      case 'components':
        offered = host.PLUGIN_PAGE_COMPONENTS?.includes(key)
        break
      case 'platforms':
        offered = host.PLUGIN_PLATFORMS.includes(Number(key))
        break
      case 'capabilities':
        offered = host.PLUGIN_CAPABILITIES.includes(key)
        break
    }
    return offered ? {} : { unknown: 'No matching host implementation or parser entry' }
  }
}
