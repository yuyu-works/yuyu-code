import type { Locale } from '@shared/locale'
import { privacyTime, type PrivacyLook, type RemoteDesktopSettings } from '@shared/remote-desktop'
import type { ScreenCover } from './plugin-bridge'

export function privacyContent(
  look: PrivacyLook,
  picture: string | null,
  now: Date,
  language: Locale,
) {
  if (look === 'black') return {}
  if (look === 'picture' && picture) return { image: picture }
  const date =
    language === 'zh-CN'
      ? now.toLocaleDateString(language, { month: 'long', day: 'numeric' }) +
        ' ' +
        now.toLocaleDateString(language, { weekday: 'short' })
      : now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  return { clock: { date, time: privacyTime(now) } }
}

interface LocalPictures {
  locale: Locale
  hint: string
  current(): Promise<{ path: string; thumbnail: string } | null>
  choose(): Promise<string | null>
}

export class PrivacyScreen {
  private previewing: Promise<void> | null = null
  private choosing: Promise<string | null> | null = null

  constructor(
    private readonly ready: () => Promise<ScreenCover | undefined>,
    private readonly settings: () => RemoteDesktopSettings,
    private readonly pictures: () => Promise<LocalPictures>,
    private readonly warn: (message: string) => void = () => {},
  ) {}

  async info() {
    if (!(await this.ready())) return { supported: false, thumbnail: null }
    const picture = await (await this.pictures()).current()
    return { supported: true, thumbnail: picture?.thumbnail ?? null }
  }

  choose(): Promise<string | null> {
    return (this.choosing ??= this.pick(this.previewing).finally(() => {
      this.choosing = null
    }))
  }

  private async pick(preview: Promise<void> | null): Promise<string | null> {
    await preview?.catch(() => {})
    try {
      if (!(await this.ready())) throw new Error()
      const pictures = await this.pictures()
      if (!this.settings().enabled || !this.settings().privacyScreen) throw new Error()
      return await pictures.choose()
    } catch {
      throw new Error('Cannot open picture')
    }
  }

  preview(): Promise<void> {
    return (this.previewing ??= this.run(this.choosing).finally(() => {
      this.previewing = null
    }))
  }

  private async run(choosing: Promise<string | null> | null): Promise<void> {
    await choosing?.catch(() => {})
    const cover = await this.ready()
    if (!cover) throw new Error('Screen cover unavailable')
    const { locale, hint, current } = await this.pictures()
    const picture = this.settings().privacyLook === 'picture' ? await current() : null
    const { enabled, privacyScreen, privacyLook } = this.settings()
    if (!enabled || !privacyScreen) throw new Error('Privacy screen disabled')
    const request = { on: true, hint, lockIfHostGone: false } as const
    const content = privacyContent(privacyLook, picture?.path ?? null, new Date(), locale)
    const done = Promise.withResolvers<boolean>()
    let ended = false
    let gone = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (failed = false) => {
      if (ended) return
      ended = true
      done.resolve(failed)
    }
    const offState = cover.onState((state) => {
      if (state === null) {
        gone = true
        // A running helper can withdraw support while it still owns the input block.
        cover.terminate()
      }
      if (!state?.ok) finish(true)
    })
    const offInput = cover.onLocalInput((kind) => {
      if (kind === 'press') finish()
    })
    const start = async () => {
      const result = await cover.set({ ...request, ...content })
      if (ended) return
      if (!result.ok) return finish(true)
      timer = setTimeout(() => finish(), 5000)
      if (result.imageFailed && content.image) {
        const clock = privacyContent('clock', null, new Date(), locale)
        const updated = await cover.set({ ...request, ...clock })
        if (!updated.ok) finish(true)
      }
    }
    try {
      // A press can precede the reply, even while the picture fallback is pending.
      void start().catch(() => finish(true))
      const failed = await done.promise
      clearTimeout(timer)
      let released = false
      let attempts = 0
      while (!gone && !released && attempts < 3) {
        if (attempts) await new Promise((resolve) => setTimeout(resolve, 1000))
        if (gone) break
        attempts++
        const state = await cover.set({ on: false }).catch(() => null)
        released = !!state && !state.inputBlocked && state.displays.length === 0
      }
      if (!gone && !released) cover.terminate()
      if (attempts > 1 || (attempts && !released)) {
        this.warn(
          released
            ? 'Privacy preview release needed a retry'
            : 'Privacy preview ended with the helper',
        )
      }
      if (failed) throw new Error('Could not cover the screen')
    } finally {
      offState()
      offInput()
    }
  }
}
