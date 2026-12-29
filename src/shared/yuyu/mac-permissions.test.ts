import { expect, it } from 'vitest'
import { macPermissionGuide, macPermissionItem } from './mac-permissions'

for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN'
  const name = zh ? '鱼鱼 Code' : 'Yuyu Code'
  const later = zh ? '「以后」' : '“Later”'
  for (const version of ['15', '26', '27.2.1', '27.3', '28', undefined]) {
    for (const permission of ['screen-recording', 'accessibility', 'full-disk-access'] as const) {
      it(`guides ${permission} on ${version ?? 'another Mac'} in ${locale}`, () => {
        const guide = macPermissionGuide(permission, locale, version)
        const text = [guide.title, ...guide.steps, guide.hint].join(' ')
        expect(text).toContain(name)
        if (!version) {
          expect(guide.kind).toBe('unknown')
          expect(text).toContain('27.3')
          expect(text).toContain(zh ? '拖' : 'drag')
          expect(text).toContain(zh ? '＋' : '+')
        } else if (version === '27.3' || version === '28') {
          if (permission === 'accessibility') {
            expect(guide.kind).toBe('control')
            expect(guide.title).toContain(zh ? '＋' : '+')
            expect(guide.steps).toEqual([
              expect.stringContaining(zh ? '最近请求' : 'Recently Requested'),
              expect.stringContaining(zh ? '覆盖系统保护' : 'Override System Protections'),
              expect.stringContaining(
                zh ? '允许系统与App保护覆盖' : 'Allow System & App Protection Override',
              ),
            ])
          } else if (permission === 'full-disk-access') {
            expect(guide.kind).toBe('disk')
            expect(guide.steps).toEqual([
              expect.stringContaining(zh ? '绕过系统保护' : 'Bypass System Protections'),
              expect.stringContaining(zh ? '打开完全磁盘访问' : 'Turn On Full Disk Access'),
              expect.stringContaining(zh ? '稍后退出' : 'Quit Later'),
            ])
            expect(guide.hint).toContain(zh ? '隐私与安全' : 'Privacy & Security')
            expect(text).not.toContain(later)
          } else {
            expect(guide.kind).toBe('screen')
            expect(guide.steps).toHaveLength(2)
            expect(guide.steps[1]).toContain(later)
            expect(guide.hint).toContain(zh ? '选文件的窗口' : 'file window')
            expect(guide.description).not.toContain(zh ? '左边的图标' : 'icon on the left')
          }
        } else {
          expect(guide.kind).toBe('drag')
          expect(guide.title).toContain(zh ? '拖进' : 'Drag')
          expect(guide.steps[0]).toContain(zh ? '指纹' : 'Touch ID')
          expect(guide.steps[1]).toContain(zh ? '开关' : 'switch')
          expect(guide.steps).toHaveLength(permission === 'accessibility' ? 2 : 3)
          expect(text.includes(later)).toBe(permission !== 'accessibility')
        }
      })
    }
  }
}

it.each([
  ['zh-CN', '系统与App保护覆盖', '录屏与系统录音'],
  ['en', 'System & App Protection Override', 'Screen & System Audio Recording'],
])('uses local settings names and keeps older search terms in %s', (locale, control, screen) => {
  const access = macPermissionItem('accessibility', locale, '27.3')
  const capture = macPermissionItem('screen-recording', locale, '27.3')
  expect(access?.name).toBe(control)
  expect(capture?.name).toBe(screen)
  for (const term of ['辅助功能', 'accessibility'])
    expect(access?.keywords.toLowerCase()).toContain(term)
  for (const term of ['屏幕录制', 'screen recording'])
    expect(capture?.keywords.toLowerCase()).toContain(term)
  expect(macPermissionItem('accessibility', locale, undefined)).toBeUndefined()
  expect(macPermissionItem('screen-recording', locale, undefined)).toBeUndefined()
})
