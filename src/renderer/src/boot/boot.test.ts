import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOOT_LIMIT_MS, BootScreen, type BootOptions } from './boot'

let languageChanged: () => void = () => {}

function fakePage() {
  const bar = { style: { transform: '' } }
  const line = { textContent: '' }
  const screen = {
    dataset: {} as Record<string, string>,
    style: { setProperty: vi.fn() },
    remove: vi.fn(),
    querySelector: (selector: string) => (selector === 'b' ? bar : line),
  }
  const style = { remove: vi.fn() }
  const page = {
    documentElement: { lang: 'en', dataset: { theme: 'dark' } as Record<string, string> },
    getElementById: (id: string) => (id === 'yuyu-boot' ? screen : style),
  }
  return { page, screen, style, bar, line }
}

function start(options: Partial<BootOptions> = {}) {
  const fake = fakePage()
  const boot = new BootScreen(fake.page as unknown as Document, {
    client: 'web',
    systemLocale: 'zh-CN',
    ...options,
  })
  return { ...fake, boot, left: () => 'leaving' in fake.screen.dataset }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor(listener: () => void) {
        languageChanged = listener
      }
      observe(): void {}
      disconnect(): void {}
    },
  )
  vi.stubGlobal('getComputedStyle', () => ({ backgroundColor: 'rgb(1, 2, 3)' }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('says each step of a web start and moves the bar as it ends', () => {
  const { boot, bar, line } = start()
  expect(line.textContent).toBe('正在寻找你的电脑…')
  boot.step('found')
  expect(bar.style.transform).toBe('translateX(-70%)')
  boot.step('connecting', 'MacBook Pro')
  expect(line.textContent).toBe('正在连接 MacBook Pro…')
  expect(bar.style.transform).toBe('translateX(-48%)')
  boot.step('themed')
  expect(bar.style.transform).toBe('translateX(-48%)')
  boot.step('connected')
  expect(line.textContent).toBe('正在载入会话…')
  expect(bar.style.transform).toBe('translateX(-20%)')
  boot.step('sessions')
  expect(bar.style.transform).toBe('translateX(-10%)')
})

it('loads sessions from the first word on the desktop', () => {
  const { boot, bar, line } = start({ client: 'window', systemLocale: 'en' })
  expect(line.textContent).toBe('Loading sessions…')
  boot.step('themed')
  expect(bar.style.transform).toBe('translateX(-66%)')
  expect(line.textContent).toBe('Loading sessions…')
})

it('follows the language the user chose over the system one', () => {
  expect(start({ language: 'en' }).line.textContent).toBe('Looking for your computer…')
  const { page, line } = start({ client: 'window', systemLocale: 'en' })
  page.documentElement.lang = 'zh-CN'
  languageChanged()
  expect(line.textContent).toBe('正在载入会话…')
})

it('leaves once the app is there and nothing holds it, then is gone', async () => {
  const { boot, screen, style, left } = start()
  const release = boot.hold()
  boot.appRendered()
  await Promise.resolve()
  expect(left()).toBe(false)
  release()
  await Promise.resolve()
  expect(left()).toBe(true)
  vi.advanceTimersByTime(250)
  expect(screen.remove).toHaveBeenCalledOnce()
  expect(style.remove).toHaveBeenCalledOnce()
})

it('leaves for the error view when the app fails before it holds the screen', async () => {
  const { boot, left } = start()
  boot.appRendered()
  await Promise.resolve()
  expect(left()).toBe(true)
})

it('gives way at once to sign-in and pairing, and never comes back', () => {
  const { boot, bar, left } = start()
  boot.leave()
  expect(left()).toBe(true)
  boot.step('connecting', 'MacBook Pro')
  expect(bar.style.transform).toBe('translateX(0%)')
})

it('gives way when the computer cannot be reached, as soon as the app is there', () => {
  const before = start()
  before.boot.hold()
  before.boot.interrupt()
  expect(before.left()).toBe(false)
  before.boot.appRendered()
  expect(before.left()).toBe(true)

  const after = start()
  after.boot.hold()
  after.boot.appRendered()
  after.boot.interrupt()
  expect(after.left()).toBe(true)
})

it('never stays over the app for longer than its limit', () => {
  const { boot, left } = start()
  boot.hold()
  boot.appRendered()
  vi.advanceTimersByTime(BOOT_LIMIT_MS)
  expect(left()).toBe(true)
})

it('keeps the desk color it showed for the first frames of the next start', () => {
  const kept = new Map<string, string>()
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  }
  const first = start({ storage, theme: 'dark' })
  expect(first.screen.dataset.mode).toBe('dark')
  expect(first.screen.style.setProperty).not.toHaveBeenCalled()
  first.boot.step('themed')
  expect(first.screen.dataset.mode).toBeUndefined()
  first.boot.leave()
  vi.advanceTimersByTime(250)
  const next = start({ storage, theme: 'dark' })
  expect(next.screen.style.setProperty).toHaveBeenCalledWith('--boot-desk', 'rgb(1, 2, 3)')
})
