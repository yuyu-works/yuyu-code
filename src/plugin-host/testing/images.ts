// Images the user chooses in a test. The app's own code checks each call, keeps the limits and hands
// out the references; only what the user does at the file picker comes from the fixtures.
import { PluginCallError } from '@shared/plugin-host'
import { MEDIA_LIMITS, validDimensions, type MediaRef } from '@shared/plugin-media'
import type {
  TestFixtures,
  TestImage,
  TestPick,
} from '../../../packages/plugin-api/testing-fixtures'
import { PluginFilePicks } from '../../agent-host/plugin-runtime/file-picks'
import type { PluginImagesDeps } from '../../agent-host/plugin-runtime/files-api'
import {
  PluginMedia,
  UnsupportedImage,
  type MediaOrigin,
} from '../../agent-host/plugin-runtime/media'

const THUMBNAIL = new Uint8Array(1)

/** What outlives a restart: how far the clock is ahead, and how many pickers and images there were. */
export interface TestImagesTimeline {
  ahead: number
  picks: number
  images: number
}

export interface TestImagesDeps {
  /** The one page a test plays. */
  page: MediaOrigin
  title: string
  /** The permissions the script holds, with the optional ones given to it so far. */
  permissions: readonly string[]
  fixtures: TestFixtures
  timeline: TestImagesTimeline
  /** Runs the script's listeners of an event, and resolves to whether they all finished. */
  deliver(event: string, payload: unknown): Promise<boolean>
}

export class TestImages {
  readonly media: PluginMedia
  /** The calls of `yuyu.files.*` and `yuyu.media.*`. */
  readonly calls: PluginImagesDeps
  /** Until a step closes the page. A case may start with an action, whose page is open then. */
  pageOpen = true
  private readonly picks: PluginFilePicks
  private readonly open: string[] = []
  private told = Promise.withResolvers<boolean>()
  private chosen: TestPick = {}
  private undecoded: TestImage[] = []

  constructor(private readonly deps: TestImagesDeps) {
    const { fixtures, timeline } = deps
    this.media = new PluginMedia({
      now: () => (fixtures.now ?? Date.now()) + timeline.ahead,
      device: () => null,
      generation: () => (deps.permissions.includes('yuyu.files.pick') ? 1 : null),
      parse: async (data) => {
        const { mime = 'image/png', width = 1024, height = 1024 } = this.undecoded.shift() ?? {}
        // The app has this from the image's own header, which the bytes here do not have.
        if (!validDimensions(width, height))
          throw new PluginCallError('too_large', 'Image exceeds the size limit')
        return { mime, width, height, data, thumbnail: THUMBNAIL }
      },
      ref: () => `pm_offline-${++timeline.images}`,
    })
    this.picks = new PluginFilePicks({
      window: () => 1,
      pageOpen: () => this.pageOpen,
      title: () => deps.title,
      open: ({ id }) => {
        this.open.push(id)
        queueMicrotask(() => this.picks.answer(id, { state: 'opened' }))
      },
      media: {
        full: (pluginId) => this.media.full(pluginId),
        pick: (origin, _, accept) => this.take(origin, accept),
      },
      tell: async (_, result) => {
        const heard = deps.deliver('yuyu.page.result', result)
        this.told.resolve(heard)
        await heard
      },
      // No window shows the page.
      show: () => {},
    })
    this.calls = { available: () => true, picks: this.picks, media: this.media }
  }

  /** Has the user do what the fixtures say, then waits until the script has heard of it. */
  async settle(): Promise<void> {
    const { fixtures, timeline } = this.deps
    for (const id of this.open.splice(0)) {
      const { images, close, failure } = (this.chosen = fixtures.picks?.[timeline.picks++] ?? {})
      if (!close && !images?.length && !failure) continue
      this.told = Promise.withResolvers()
      if (close === 'expire') {
        timeline.ahead += MEDIA_LIMITS.pickMs
        this.picks.expire(id)
      } else if (close) {
        this.picks.answer(id, { state: 'cancelled' })
      } else {
        // Nothing is read: `take` has the images themselves.
        const paths = (images ?? [{}]).map((_, index) => `image-${index}`)
        this.picks.answer(id, { state: 'chosen', paths })
      }
      if (!(await this.told.promise)) throw new Error('Script hook failed')
    }
  }

  /** The user opened the page, again if a step had closed it. */
  show(): void {
    this.pageOpen = true
  }

  /** The page closed, or the script stopped. */
  close(): void {
    this.pageOpen = false
    this.open.length = 0
    this.picks.close(this.deps.page)
    this.media.close(this.deps.page)
  }

  private async take(page: MediaOrigin, accept?: readonly MediaRef['mime'][]): Promise<MediaRef[]> {
    const { images = [], failure } = this.chosen
    if (failure === 'unsupported_type') throw new UnsupportedImage()
    if (failure) throw new PluginCallError(failure, 'What the fixture says')
    this.undecoded = [...images]
    const files = images.map(
      ({ bytes = 1024 }) => new Uint8Array(Math.min(bytes, MEDIA_LIMITS.fileBytes + 1)),
    )
    return this.media.pick(page, files, accept)
  }
}
