// The start screen's progress, words and end. The entry page brings the screen itself (boot.html);
// this only moves it along as each step really ends. It is shown once per page: after it leaves,
// every call here does nothing. Nothing of the renderer is imported, so it runs before all of it.

import { cjkSpaced, resolveLocale, type LanguageSetting, type Locale } from '@shared/locale'

/** What has been done, in order, and how much of the bar each fills. */
const STEPS = {
  /** Web: signed in, and the computer to open is known. */
  found: 0.3,
  /** The settings and the themes are in. */
  themed: 0.34,
  /** Web: dialing the computer. */
  connecting: 0.52,
  /** Desktop: the app is laid out under the screen. */
  rendered: 0.62,
  /** Web: the computer answered. */
  connected: 0.8,
  /** The session list is in. */
  sessions: 0.9,
} as const

export type BootStep = keyof typeof STEPS
type Line = 'finding' | 'connecting' | 'sessions'

const LINES: Record<Locale, Record<Line, (name: string) => string>> = {
  en: {
    finding: () => 'Looking for your computer…',
    connecting: (name) => `Connecting to ${name}…`,
    sessions: () => 'Loading sessions…',
  },
  'zh-CN': {
    finding: () => '正在寻找你的电脑…',
    connecting: (name) => `正在连接${cjkSpaced(name).trimEnd()}…`,
    sessions: () => '正在载入会话…',
  },
}

/** As long as the fade in boot.css, and a frame or two for it to begin. */
const FADE_MS = 230
/** How long the screen may stay over an app already laid out: whatever is slow is said there. */
export const BOOT_LIMIT_MS = 10_000
/** The desk color each mode showed last, for a web page's first frames. */
const DESK_KEY = 'yuyu.boot.desk'

type Store = Pick<Storage, 'getItem' | 'setItem'> | null

export interface BootOptions {
  client: 'window' | 'web'
  systemLocale: Locale
  /** What this browser keeps of the settings, known before the first read of them ends. */
  language?: LanguageSetting
  theme?: 'system' | 'light' | 'dark'
  storage?: Store
}

export class BootScreen {
  phase: BootPhase = 'gone'
  private screen: HTMLElement | null
  private part = 0
  private line: Line
  private name = ''
  private locale: Locale
  private rendered = false
  private interrupted = false
  private holds = 0
  private readonly storage: Store
  private readonly language: MutationObserver | null = null

  constructor(
    private readonly page: Document,
    options: BootOptions,
  ) {
    this.screen = page.getElementById('yuyu-boot')
    this.line = options.client === 'web' ? 'finding' : 'sessions'
    this.locale = resolveLocale(options.language ?? 'system', options.systemLocale)
    this.storage = options.storage ?? null
    if (!this.screen) return
    this.phase = 'shown'
    if (options.client === 'web') this.paintEarly(options.theme ?? 'system')
    this.say()
    // The language the user chose, once the settings are in: applyLanguage writes it there.
    this.language = new MutationObserver(() => {
      this.locale = page.documentElement.lang === 'zh-CN' ? 'zh-CN' : 'en'
      this.say()
    })
    this.language.observe(page.documentElement, { attributes: true, attributeFilter: ['lang'] })
  }

  /** `step` is done, or under way for `connecting`. A step behind the bar changes nothing. */
  step(step: BootStep, name = ''): void {
    if (!this.screen) return
    if (step === 'themed') {
      this.screen.dataset.themed = ''
      delete this.screen.dataset.mode
      delete this.page.documentElement.dataset.yuyuBoot
    }
    if (STEPS[step] <= this.part) return
    this.fill(STEPS[step])
    if (step === 'connecting') {
      this.line = 'connecting'
      this.name = name
    } else if (step === 'connected') {
      this.line = 'sessions'
    }
    this.say()
  }

  /** The app is in the page. The screen leaves, unless something in it still holds it. */
  appRendered(): void {
    if (!this.screen || this.rendered) return
    this.rendered = true
    this.step('rendered')
    if (this.interrupted) return this.leave()
    setTimeout(() => this.leave(), BOOT_LIMIT_MS)
    this.leaveUnheld()
  }

  /** Keeps the screen until the returned release, as while the app has nothing to show yet. */
  hold(): () => void {
    this.holds++
    return () => {
      this.holds--
      this.leaveUnheld()
    }
  }

  /** The start met what the user has to see: the screen gives way as soon as the app is there. */
  interrupt(): void {
    this.interrupted = true
    if (this.rendered) this.leave()
  }

  /** Fades the screen out over what is there, which takes clicks at once, and removes it. */
  leave(): void {
    const screen = this.screen
    if (!screen) return
    this.screen = null
    this.enter('leaving')
    delete this.page.documentElement.dataset.yuyuBoot
    this.language?.disconnect()
    this.bar(screen, 1)
    screen.dataset.leaving = ''
    setTimeout(() => {
      this.keepDesk(screen)
      screen.remove()
      this.page.getElementById('yuyu-boot-style')?.remove()
      this.enter('gone')
    }, FADE_MS)
  }

  private enter(phase: BootPhase): void {
    this.phase = phase
    for (const listener of phaseListeners) listener()
  }

  // A microtask later, so an effect React runs twice in development does not count as a release.
  private leaveUnheld(): void {
    queueMicrotask(() => {
      if (this.rendered && this.holds === 0) this.leave()
    })
  }

  private fill(part: number): void {
    this.part = part
    if (this.screen) this.bar(this.screen, part)
  }

  private bar(screen: HTMLElement, part: number): void {
    const bar = screen.querySelector<HTMLElement>('b')
    if (bar) bar.style.transform = `translateX(${Math.round((part - 1) * 100)}%)`
  }

  private say(): void {
    const line = this.screen?.querySelector('p')
    const text = LINES[this.locale][this.line](this.name)
    if (line && line.textContent !== text) line.textContent = text
  }

  private paintEarly(theme: 'system' | 'light' | 'dark'): void {
    const screen = this.screen!
    const dark =
      theme === 'dark' ||
      (theme === 'system' && globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches)
    const mode = dark ? 'dark' : 'light'
    if (theme !== 'system') screen.dataset.mode = mode
    const desk = this.desks()[mode]
    if (typeof desk === 'string') screen.style.setProperty('--boot-desk', desk)
  }

  private keepDesk(screen: HTMLElement): void {
    const mode = this.page.documentElement.dataset.theme
    if (!this.storage || screen.dataset.themed === undefined || !mode) return
    try {
      const desk = getComputedStyle(screen).backgroundColor
      this.storage.setItem(DESK_KEY, JSON.stringify({ ...this.desks(), [mode]: desk }))
    } catch {
      // The next start's first frames then have the built-in color.
    }
  }

  private desks(): Record<string, unknown> {
    try {
      const kept: unknown = JSON.parse(this.storage?.getItem(DESK_KEY) ?? '{}')
      return typeof kept === 'object' && kept !== null ? (kept as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
}

let current: BootScreen | null = null

/** Over the app, fading out above it, or out of the page, as where there never was one. */
export type BootPhase = 'shown' | 'leaving' | 'gone'
const phaseListeners = new Set<() => void>()

/** Takes over the page's start screen; the entry calls it before anything else. */
export function startBoot(options: BootOptions): void {
  current = new BootScreen(document, options)
}

export const boot = {
  step: (step: BootStep, name?: string): void => current?.step(step, name),
  appRendered: (): void => current?.appRendered(),
  hold: (): (() => void) => current?.hold() ?? (() => {}),
  interrupt: (): void => current?.interrupt(),
  leave: (): void => current?.leave(),
  phase: (): BootPhase => current?.phase ?? 'gone',
  onPhase: (listener: () => void): (() => void) => {
    phaseListeners.add(listener)
    return () => phaseListeners.delete(listener)
  },
}

/** Puts in the style sheets a built web page only preloaded, and waits until they are. */
export async function bootStyles(): Promise<void> {
  const links = document.querySelectorAll<HTMLLinkElement>('link[data-yuyu-boot]')
  await Promise.all(
    [...links].map(
      (link) =>
        new Promise<void>((resolve) => {
          link.onload = () => resolve()
          link.onerror = () => resolve()
          link.removeAttribute('as')
          link.rel = 'stylesheet'
        }),
    ),
  )
}
