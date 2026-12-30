import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  brandCatalog,
  brandCommand,
  brandResources,
  brandText,
  brandTools,
  brandTypeText,
  closeUpProductName,
  OWN_NAMESPACE,
} from './brand-text'
import { parseProviderImportLink } from '../provider-links'
import { MAC_CONTROL_NAMES } from './mac-permissions'
import { YUYU_STRINGS } from './strings'

/** The value at a key path such as `appearance.trayIcon.options.brand`. */
function at(catalog: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], catalog)
}

function upstream(locale: string, namespace: string): unknown {
  const file = new URL(`../locales/${locale}/${namespace}.json`, import.meta.url)
  return JSON.parse(readFileSync(file, 'utf8'))
}

describe('brandText', () => {
  it('brands built-in skill references without renaming protocols or attributes', () => {
    expect(brandText('kettu-* skills: kettu-workflows, `kettu-artifacts`.')).toBe(
      'yuyu-* skills: yuyu-workflows, `yuyu-artifacts`.',
    )
    const unchanged =
      'data-kettu-params kettu-genui://frame kettu-mcp-bridge @kettu-bots sh.kettu KETTU_DEBUG'
    expect(brandText(unchanged)).toBe(unchanged)
  })

  it('names Yuyu Code where English text says Kettu', () => {
    expect(brandText("Kettu's servers")).toBe("Yuyu Code's servers")
    expect(brandText('Use Kettu cloud. Kettu keeps it.')).toBe(
      'Use Yuyu Code cloud. Yuyu Code keeps it.',
    )
  })

  it('leaves links, variables, hosts, paths and joined names alone', () => {
    const text =
      'kettu://session/1 KETTU_DEBUG https://relay.kettu.sh KettuAI/ios ~/Kettu/x openKettu @Kettu'
    expect(brandText(text)).toBe(text)
    expect(brandText('sh.kettu.browser')).toBe('sh.kettu.browser')
    expect(brandText('download.kettu.sh and kettu.page')).toBe('download.kettu.sh and kettu.page')
  })

  it("gives our site, contact address and repository for Kettu's", () => {
    expect(brandText('Contact hello@kettu.sh for help.')).toBe('Contact yu@anzhiyu.com for help.')
    expect(brandText('Opens www.kettu.sh in your browser')).toBe(
      'Opens code.anzhiyu.com in your browser',
    )
    expect(brandText('K7M9-P4X2 or https://kettu.sh/pair#…')).toBe(
      'K7M9-P4X2 or https://code.anzhiyu.com/pair#…',
    )
    expect(brandText('Stars KettuAI/Kettu with your GitHub CLI')).toBe(
      'Stars yuyu-works/yuyu-code with your GitHub CLI',
    )
    expect(brandText('https://github.com/KettuAI/relay/blob/main/docs/deploy.zh-CN.md')).toBe(
      'https://github.com/yuyu-works/yuyu-code/blob/main/services/relay/docs/deploy.zh-CN.md',
    )
    expect(brandText('Kettu Cloud Connectors (connectors.kettu.sh)')).toBe(
      'Yuyu Code Cloud Connectors (yuyu-code-connectors.anzhiyu.com)',
    )
    expect(brandText('在 kettu.sh 上撤下', 'zh-CN')).toBe('在 code.anzhiyu.com 上撤下')
  })

  it('leaves header names alone but brands a hyphenated word', () => {
    const headers = 'Sign with X-Kettu-Timestamp and X-Kettu-Signature; Kettu-Host-Key'
    expect(brandText(headers)).toBe(headers)
    expect(brandText('同一 X-Kettu-Key 会并进', 'zh-CN')).toBe('同一 X-Kettu-Key 会并进')
    expect(brandText('Kettu-managed modes')).toBe('Yuyu Code-managed modes')
  })

  it('writes 鱼鱼 Code in Chinese without the space after a Han character', () => {
    expect(brandText('你在 Kettu 里说', 'zh-CN')).toBe('你在鱼鱼 Code 里说')
    expect(brandText('Kettu 装的', 'zh-CN')).toBe('鱼鱼 Code 装的')
    expect(brandText('回帖留在 Kettu，进「需要你的」', 'zh-CN')).toBe(
      '回帖留在鱼鱼 Code，进「需要你的」',
    )
    expect(brandText('{{name}} 和 Kettu', 'zh-CN')).toBe('{{name}} 和鱼鱼 Code')
  })

  it('returns text without Kettu as it is', () => {
    const text = 'Nothing to change'
    expect(brandText(text)).toBe(text)
  })
})

describe('closeUpProductName', () => {
  it('drops the space a catalog sets between a Han character and the Chinese name', () => {
    expect(closeUpProductName('退出 鱼鱼 Code？')).toBe('退出鱼鱼 Code？')
    expect(closeUpProductName('属于 鱼鱼 Code。或者让 鱼鱼 Code 新建')).toBe(
      '属于鱼鱼 Code。或者让鱼鱼 Code 新建',
    )
  })

  it('keeps the spaces around Latin text', () => {
    expect(closeUpProductName('鱼鱼 Code 的窗口')).toBe('鱼鱼 Code 的窗口')
    expect(closeUpProductName('退出 Yuyu Code')).toBe('退出 Yuyu Code')
    expect(closeUpProductName('Quit 鱼鱼 Code')).toBe('Quit 鱼鱼 Code')
  })
})

describe('brandCommand', () => {
  it("names Yuyu Code's command where text says Kettu's", () => {
    expect(brandCommand('Run `kettu pair`, then kettu login.')).toBe(
      'Run `yuyu pair`, then yuyu login.',
    )
    expect(brandCommand('pass "kettu" to connect')).toBe('pass "yuyu" to connect')
    expect(brandCommand('运行 kettu status 查看')).toBe('运行 yuyu status 查看')
    expect(brandCommand('kettu: not running. Then run kettu.')).toBe(
      'yuyu: not running. Then run yuyu.',
    )
  })

  it("gives the install script's folders and the service's name in full", () => {
    expect(brandCommand('~/.local/bin/kettu links into ~/.local/share/kettu/versions')).toBe(
      '~/.local/bin/yuyu links into ~/.local/share/yuyu-code/versions',
    )
    expect(brandCommand('On Linux, kettu.service keeps KillMode=mixed')).toBe(
      'On Linux, yuyu-code.service keeps KillMode=mixed',
    )
  })

  it("names the app's folder in the home folder and the default branch", () => {
    expect(brandCommand('Kettu creates it under .kettu/agents in your home folder')).toBe(
      'Kettu creates it under .yuyu/agents in your home folder',
    )
    expect(brandCommand('`~/.kettu/harnesses` holds them')).toBe('`~/.yuyu/harnesses` holds them')
    expect(brandCommand('The default is kettu/{slug}.')).toBe('The default is yuyu/{slug}.')
    expect(brandCommand('默认是 kettu/{slug}。')).toBe('默认是 yuyu/{slug}。')
  })

  it("names Yuyu Code's relay where text says Kettu's", () => {
    expect(brandCommand('On the relay, kettu-relay link prints the link.')).toBe(
      'On the relay, yuyu-relay link prints the link.',
    )
    expect(brandCommand('Run `kettu-relay link` on your server.')).toBe(
      'Run `yuyu-relay link` on your server.',
    )
    expect(brandCommand('部署自建 kettu-relay，获得远程桌面转发')).toBe(
      '部署自建 yuyu-relay，获得远程桌面转发',
    )
  })

  it('leaves names, ids, paths, links and variables alone', () => {
    const kept = [
      'kettu-cloud',
      'yuyu-daemon-linux-x64.tar.gz',
      'x-kettu-project',
      '/work/kettu/src',
      'kettu://open',
      'kettu:open',
      'kettu.page',
      '$kettu status',
      'mcp.kettu.external',
      'KETTU_DAEMON_DATA',
      '@kettu',
      'kettuai',
      'sh.kettu/skills',
      '/work/.kettu/notes',
      'www.kettu.sh/docs',
      'kettu/fix-login',
      'origin/kettu/{slug}',
      'kettu-relay/1',
      'kettu-relay-token/1',
      'cmd/kettu-relay',
    ]
    for (const text of kept) expect(brandCommand(text)).toBe(text)
  })
})

describe('brandResources', () => {
  it('brands every string of every catalog but our own', () => {
    const resources = {
      en: {
        common: { title: 'Kettu', nested: { list: ['Open Kettu', 2] } },
        [OWN_NAMESPACE]: { basedOn: 'Based on Kettu' },
      },
      'zh-CN': { common: { title: '打开 Kettu' } },
    }
    expect(brandResources(resources)).toEqual({
      en: {
        common: { title: 'Yuyu Code', nested: { list: ['Open Yuyu Code', 2] } },
        [OWN_NAMESPACE]: { basedOn: 'Based on Kettu' },
      },
      'zh-CN': { common: { title: '打开鱼鱼 Code' } },
    })
  })

  it('brands a catalog loaded on its own', () => {
    expect(brandCatalog({ open: '打开 Kettu' }, 'zh-CN')).toEqual({ open: '打开鱼鱼 Code' })
    expect(brandCatalog({ hint: '运行 kettu pair' }, 'zh-CN')).toEqual({ hint: '运行 yuyu pair' })
  })

  it('leaves the catalogs it was given unchanged', () => {
    const resources = { en: { common: { title: 'Kettu' } } }
    brandResources(resources)
    expect(resources.en.common.title).toBe('Kettu')
  })
})

describe('brandTools', () => {
  const tool = {
    name: 'read_kettu_guide',
    title: 'Kettu guide',
    description: "Reads Kettu's guide; call_kettu_tool runs the rest.",
    annotations: { title: 'Kettu guide', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', enum: ['Kettu'], default: 'Kettu', description: 'A Kettu part.' },
        link: {
          type: 'string',
          description: 'A kettu:// link or KETTU_HOME, sent as X-Kettu-Key.',
        },
      },
      required: ['topic'],
    },
  }

  it('names Yuyu Code in titles and descriptions at any depth, and nothing else', () => {
    const [branded] = brandTools([tool])
    expect(branded).toEqual({
      ...tool,
      title: 'Yuyu Code guide',
      description: "Reads Yuyu Code's guide; call_kettu_tool runs the rest.",
      annotations: { title: 'Yuyu Code guide', readOnlyHint: true },
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          topic: { ...tool.inputSchema.properties.topic, description: 'A Yuyu Code part.' },
          link: tool.inputSchema.properties.link,
        },
      },
    })
    expect(tool.description).toBe("Reads Kettu's guide; call_kettu_tool runs the rest.")
  })

  it('gives the same copy each time for the same definition', () => {
    const [first] = brandTools([tool])
    const [second] = brandTools([tool])
    expect(second).toBe(first)
    expect(brandTools([first])[0]).toBe(first)
    expect(brandTools([{ ...tool }])[0]).not.toBe(first)
  })
})

describe('brandTypeText', () => {
  const check = (): string[] => []
  const type = {
    name: 'document',
    title: 'Document',
    summary: 'A document Kettu shows.',
    formats: { 1: { check } },
    guidance: 'Kettu shows it; see kettu://artifact/1.',
    references: { tables: { title: 'Kettu tables', text: 'Kettu converts it.' } },
    capabilities: ['files'],
    exports: ['docx'],
  }

  it('names Yuyu Code in what agents read about the type, and keeps the rest', () => {
    const branded = brandTypeText(type)
    expect(branded).toEqual({
      ...type,
      summary: 'A document Yuyu Code shows.',
      guidance: 'Yuyu Code shows it; see kettu://artifact/1.',
      references: { tables: { title: 'Yuyu Code tables', text: 'Yuyu Code converts it.' } },
    })
    expect(branded.formats[1].check).toBe(check)
    expect(type.guidance).toBe('Kettu shows it; see kettu://artifact/1.')
  })
})

describe('the official relay', () => {
  it('takes the place of the Kettu relay', () => {
    expect(brandText('Connecting to the Kettu relay')).toBe('Connecting to the official relay')
    expect(brandText('Kettu relay · Tokyo')).toBe('Official relay · Tokyo')
    expect(brandText('经 Kettu 中继连接', 'zh-CN')).toBe('经官方中继连接')
  })

  it('leaves a relay of its kind with the product name', () => {
    expect(brandText('It does not answer as a Kettu relay')).toBe(
      'It does not answer as a Yuyu Code relay',
    )
  })

  it('is the only pool the relay text names', () => {
    for (const [locale, pool] of [
      ['en', /(quality|sponsor) relay pool/i],
      ['zh-CN', /(优质|赞助)中继池/],
    ] as const) {
      const namespaces = ['hosts', 'remoteDesktop', 'session', 'settings']
      const branded = brandResources({
        [locale]: Object.fromEntries(namespaces.map((name) => [name, upstream(locale, name)])),
      } as Parameters<typeof brandResources>[0])
      expect(JSON.stringify(branded)).not.toMatch(pool)
    }
  })
})

describe('YUYU_STRINGS', () => {
  it('keeps the Chinese undo, permission and reply labels in the same overview catalog', () => {
    const resources = {
      'zh-CN': { overview: upstream('zh-CN', 'overview') },
    } as Parameters<typeof brandResources>[0]
    const catalog = brandResources(resources)['zh-CN'].overview
    expect(at(catalog, 'overview.toast.restored')).toBe('所选项已全部恢复。')
    expect(at(catalog, 'overview.toast.undoFailed')).toBe('未能恢复已归档的条目。')
    expect(at(catalog, 'inbox.requests.allowSessionMode')).toBe(
      '本次会话允许（可能切换到完全访问）',
    )
    expect(at(catalog, 'inbox.reply.ariaLabel')).toBe('回复{{name}}')
  })

  it('lets the receiving host determine the webhook key parameter in both languages', () => {
    for (const locale of ['en', 'zh-CN']) {
      const resources = {
        [locale]: { bots: upstream(locale, 'bots') },
      } as Parameters<typeof brandResources>[0]
      const bots = brandResources(resources)[locale].bots
      expect(at(bots, 'manage.webhookKeyOther')).toContain('?{{keyParam}}=')
    }
  })

  it('asks for an import link in the form the app takes', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const settings = brandResources({
        [locale]: { settings: upstream(locale, 'settings') },
      } as Parameters<typeof brandResources>[0])[locale].settings
      const prompt = String(at(settings, 'providers.add.importLink.placeholder'))
      const link = /\w+:\/\/[\w/]+/.exec(prompt)?.[0]
      expect(parseProviderImportLink(`${link}?preset=deepseek`)).toMatchObject({ ok: true })
    }
  })

  it('labels the HarmonyOS preview and points to the actual pairing controls', () => {
    for (const [locale, preview, keyword] of [
      ['en', 'community preview', 'harmonyos'],
      ['zh-CN', '社区预览', '鸿蒙'],
    ] as const) {
      const resources = {
        [locale]: { settings: upstream(locale, 'settings') },
      } as Parameters<typeof brandResources>[0]
      const settings = brandResources(resources)[locale].settings
      for (const key of [
        'kinds.harmonyos',
        'devices.emptyHint',
        'pair.scan',
        'relay.note.pinned',
      ]) {
        expect(at(settings, 'remote.' + key)).toContain(preview)
      }
      expect(at(settings, 'remote.keywords')).toContain(keyword)
      const path = [at(settings, 'sections.hosts'), at(settings, 'hosts.add.title')].join(' › ')
      expect(at(settings, 'remote.devices.emptyHint')).toContain(path)
      expect(at(settings, 'remote.pair.otherComputer')).toContain(path)
      expect(at(settings, 'remote.pair.otherComputerLocal')).toContain(path)
    }
  })

  it('gives the permission to control a Mac the name its version has', () => {
    const guides = [
      ['session', 'computerSetup.accessibility.title'],
      ['session', 'computerSetup.accessibility.body'],
      ['settings', 'computer.accessibility.description'],
      ['settings', 'systemPermissions.accessibility.description'],
      ['settings', 'remote.remoteDesktop.accessibility.name'],
      ['settings', 'remote.remoteDesktop.accessibility.description'],
      ['remoteDesktop', 'viewer.shortcutAccess'],
    ] as const
    for (const [locale, names] of [
      ['en', MAC_CONTROL_NAMES.en],
      ['zh-CN', MAC_CONTROL_NAMES.zh],
    ] as const) {
      const resources = {
        [locale]: Object.fromEntries(
          ['session', 'settings', 'remoteDesktop'].map((name) => [name, upstream(locale, name)]),
        ),
      } as Parameters<typeof brandResources>[0]
      for (const [version, shown] of [
        ['15.7', [names[0]]],
        ['26.4.1', [names[0]]],
        ['27.0', [names[1]]],
        ['27.2.1', [names[1]]],
        ['27.3', [names[2]]],
        ['28.0', [names[2]]],
        [undefined, names],
      ] as const) {
        const branded = brandResources(resources, version)[locale]
        for (const [namespace, path] of guides) {
          const text = String(at(branded[namespace], path))
          expect(
            names.filter((name) => text.includes(name)),
            `${path} on macOS ${version}`,
          ).toEqual(shown)
          expect(text).not.toContain('{{mac')
        }
      }
    }
  })

  it('gives Remote Desktop screen recording the macOS version name and points permissions at the app', () => {
    for (const [locale, appName, oldScreen, newScreen] of [
      ['en', 'Yuyu Code', 'Screen Recording', 'Screen & System Audio Recording'],
      ['zh-CN', '鱼鱼 Code', '屏幕录制', '录屏与系统录音'],
    ] as const) {
      const resources = {
        [locale]: {
          settings: upstream(locale, 'settings'),
          composer: upstream(locale, 'composer'),
        },
      } as Parameters<typeof brandResources>[0]
      for (const [version, expected] of [
        ['14.5', oldScreen],
        ['15.7', newScreen],
        [undefined, newScreen],
      ] as const) {
        const branded = brandResources(resources, version)[locale]
        const settings = branded.settings
        const areaBody = String(at(branded.composer, 'areaCapture.permissionBody'))
        expect(areaBody, `composer:areaCapture.permissionBody on macOS ${version}`).toContain(
          expected,
        )
        expect(areaBody).not.toContain('{{mac')
        for (const path of [
          'remote.remoteDesktop.screenRecording.name',
          'remote.remoteDesktop.screenRecording.description',
        ]) {
          const text = String(at(settings, path))
          expect(text, `${path} on macOS ${version}`).toContain(expected)
          expect(text).not.toContain('{{mac')
        }
        for (const path of [
          'remote.remoteDesktop.screenRecording.description',
          'remote.remoteDesktop.accessibility.description',
        ]) {
          const text = String(at(settings, path))
          expect(text, `${path} (${locale})`).toContain(appName)
          expect(text).not.toMatch(/helper|辅助程序/i)
        }
      }
    }
  })

  it('gives every name of it where another computer or a phone shows the text', () => {
    const read = (path: string) =>
      readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
    const ios = JSON.parse(read('apps/ios/YuyuCode/Resources/Localizable.xcstrings')) as {
      strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }>
    }
    const android = read(
      'apps/android/app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/YuyuStrings.kt',
    )
    const harmony = 'apps/harmonyos/entry/src/main/ets/'
    const line = (text: string, start: string, nth = 0) =>
      text.split('\n').filter((row) => row.trim().startsWith(start))[nth]
    const shared = [
      'Allow Accessibility',
      'Lets Kettu read apps\u2019 windows and click and type in them.',
      'Allow Kettu Remote Desktop to move the pointer and type on %@.',
    ]
    for (const [i, locale] of (['en', 'zh'] as const).entries()) {
      const catalog = locale === 'en' ? 'en' : 'zh-Hans'
      const map = locale === 'en' ? 'this' : 'm'
      const missing = brandResources({
        [locale === 'en' ? 'en' : 'zh-CN']: {
          remoteDesktop: upstream(locale === 'en' ? 'en' : 'zh-CN', 'remoteDesktop'),
        },
      } as Parameters<typeof brandResources>[0])[locale === 'en' ? 'en' : 'zh-CN'].remoteDesktop
      for (const name of MAC_CONTROL_NAMES[locale]) {
        expect(at(missing, 'viewer.errors.permissions_missing')).toContain(name)
      }
      const texts = [
        ...shared.map((key) => ios.strings[key]?.localizations[catalog]?.stringUnit.value),
        ...[...shared, 'Mac control permission', 'Accessibility permission'].map((key) =>
          line(android, `${map}["${key}"]`),
        ),
        line(read(`${harmony}theme/HostAdminStrings.ets`), "computerUseAccessibility: '", i),
        line(read(`${harmony}theme/RequestStrings.ets`), "setupStepAccessibility: '", i),
        line(read(`${harmony}yuyu/RemoteDesktopStrings.ets`), "permission: '", i),
      ]
      for (const [index, text] of texts.entries()) {
        for (const name of MAC_CONTROL_NAMES[locale]) {
          expect(text, `${locale} text ${index}`).toContain(name)
        }
      }
    }
  })

  it('explains a relay refusal by company policy in host and hosted web messages', () => {
    const branded = brandResources({ en: { hosts: {}, web: {} }, 'zh-CN': { hosts: {}, web: {} } })
    for (const key of ['hosts.remote.relayNotAllowed', 'web.hosted.problem.relay_not_allowed']) {
      expect(at(branded.en, key)).toBe('Your company has not allowed this relay')
      expect(at(branded['zh-CN'], key)).toBe('公司没有允许这个中继')
    }
  })

  it('replaces only strings upstream still has', () => {
    for (const [locale, namespaces] of Object.entries(YUYU_STRINGS)) {
      for (const [namespace, strings] of Object.entries(namespaces)) {
        const catalog = upstream(locale, namespace)
        for (const path of Object.keys(strings)) {
          expect(typeof at(catalog, path), `${locale} ${namespace}:${path}`).toBe('string')
        }
      }
    }
  })

  it('resolves zh-CN hub.own permissions and keeps Yuyu Code.app', () => {
    const resources = {
      'zh-CN': {
        remoteDesktop: upstream('zh-CN', 'remoteDesktop'),
        settings: upstream('zh-CN', 'settings'),
      },
    } as Parameters<typeof brandResources>[0]

    for (const [version, control, screen] of [
      ['14.5', '辅助功能', '屏幕录制'],
      ['15.7', '辅助功能', '录屏与系统录音'],
      ['27.0', '设备控制和数据访问', '录屏与系统录音'],
      ['27.3', '系统与App保护覆盖', '录屏与系统录音'],
    ] as const) {
      const rd = brandResources(resources, version)['zh-CN'].remoteDesktop
      expect(at(rd, 'hub.own.accessibility')).toBe(`${control}权限`)
      expect(at(rd, 'hub.own.screenRecording')).toBe(`${screen}权限`)
      expect(at(rd, 'hub.own.missingAccessibilityDesc')).toBe(`还差${control}权限，现在连不进来`)
      expect(at(rd, 'hub.own.missingScreenDesc')).toBe(`还差${screen}权限，现在连不进来`)
      expect(at(rd, 'hub.own.missingBothDesc')).toBe(`还差${screen}和${control}权限，现在连不进来`)
    }

    const brandedSettings = brandResources(resources)['zh-CN'].settings
    expect(at(brandedSettings, 'appearance.appIcon.bundleUnwritableHint')).toBe(
      'Yuyu Code.app 所在位置不可写（如磁盘映像），移到「应用程序」后再试。',
    )
  })

  it('says it in place of upstream as the catalogs load', () => {
    const resources = {
      en: { settings: upstream('en', 'settings') },
      'zh-CN': { settings: upstream('zh-CN', 'settings') },
    } as Parameters<typeof brandResources>[0]
    const branded = brandResources(resources)
    const brand = 'appearance.trayIcon.options.brand'
    expect(at(branded.en.settings, brand)).toBe('Colored fish')
    expect(at(branded['zh-CN'].settings, brand)).toBe('彩色鱼鱼')
    expect(at(branded.en.settings, 'appearance.trayIcon.options.white')).toBe('White')
    expect(at(resources.en.settings, brand)).toBe('Colored fox')
  })
})
