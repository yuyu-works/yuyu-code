import { beforeAll, expect, it } from 'vitest'
import { settingsOn, SYSTEM_WORDS } from './settings-search-system'

let settings: Awaited<ReturnType<typeof settingsOn>>

beforeAll(async () => {
  settings = await settingsOn('darwin')
}, 60_000)

it('finds only what it has', async () => {
  settings.seed('en')
  const english = await settings.search(SYSTEM_WORDS.map(([word]) => word))
  expect(english.limited).toEqual({
    Dock: ['Show a count on the Dock icon'],
    tray: ['Run in the background'],
    'menu bar': ['Run in the background', 'Dynamic Island'],
    notch: ['Dynamic Island'],
  })
  expect(english.all['open at login']).toEqual(['Open at login'])
  expect(english.all.registry).toEqual([])

  settings.seed('zh-CN')
  const chinese = await settings.search(SYSTEM_WORDS.map(([, word]) => word))
  expect(chinese.limited).toEqual({
    程序坞: ['在程序坞图标上显示数字角标'],
    托盘: ['在后台运行'],
    菜单栏: ['在后台运行', '灵动岛'],
    刘海: ['灵动岛'],
  })
  expect(chinese.all['登录时启动']).toEqual(['开机自启动'])
  expect(chinese.all['注册表']).toEqual([])
})

it('draws the rows only some systems have', () => {
  settings.seed()
  expect(settings.limitedRows()).toEqual([
    'general.background',
    'notifications.badge',
    'notifications.island',
    'remote.remote-desktop',
    'shortcuts.captureArea',
    'shortcuts.captureAreaGlobal',
    'system-permissions.accessibility',
    'system-permissions.full-disk-access',
    'system-permissions.screen-recording',
  ])
})

it('leaves a paired Linux computer without the permissions of a Mac', () => {
  settings.seed()
  settings.pair('studio', 'linux')
  expect(settings.limitedRows('studio').filter((id) => id.startsWith('system-'))).toEqual([])
})
