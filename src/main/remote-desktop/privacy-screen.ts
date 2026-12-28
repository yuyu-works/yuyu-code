import type { RemoteDesktopSettings } from '@shared/remote-desktop'
import type { ScreenCover } from './plugin-bridge'
import {
  PrivacyCover,
  type LocalPictures,
  type PrivacyHost,
  type PrivacyViewer,
} from './privacy-cover'

export { privacyContent } from './privacy-cover'

export class PrivacyScreen<V extends PrivacyViewer = PrivacyViewer> {
  readonly cover: PrivacyCover<V>
  private previewing: Promise<void> | null = null
  private choosing: Promise<string | null> | null = null

  constructor(
    private readonly ready: () => Promise<ScreenCover | undefined>,
    private readonly settings: () => RemoteDesktopSettings,
    private readonly pictures: () => Promise<LocalPictures>,
    warn: (message: string) => void = () => {},
    host?: PrivacyHost<V>,
  ) {
    this.cover = new PrivacyCover(settings, pictures, warn, host)
  }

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
      const picked = await pictures.choose()
      if (picked) this.cover.refresh()
      return picked
    } catch {
      throw new Error('Cannot open picture')
    }
  }

  preview(): Promise<void> {
    if (this.cover.covered) return Promise.resolve()
    return (this.previewing ??= this.run(this.choosing).finally(() => {
      this.previewing = null
    }))
  }

  private async run(choosing: Promise<string | null> | null): Promise<void> {
    await choosing?.catch(() => {})
    const cover = await this.ready()
    if (!cover) throw new Error('Screen cover unavailable')
    await this.cover.preview(cover)
  }
}
