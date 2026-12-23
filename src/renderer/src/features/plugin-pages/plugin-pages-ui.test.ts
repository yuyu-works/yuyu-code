import { createInstance } from 'i18next'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DragEndEvent } from '@dnd-kit/react'
import type {
  PageBatchRow,
  PageImageComposer,
  PageMediaGrid,
  PageMediaPicker,
  PageMediaViewer,
} from '@shared/plugin-pages'
import type { PluginPagesSurface } from '@renderer/stores/plugin-surfaces'
import { BatchRow } from './batch-row'
import type { PluginPageEntry } from './entries'
import { ImageComposer } from './image-composer'
import { MediaGrid } from './media-grid'
import { MediaStrip } from './media-picker'
import { MediaViewer } from './media-viewer'
import { PluginOriginPill } from './origin-badge'
import { PageContext, type PageContextValue } from './page-context'
import PluginPage from './plugin-page'
import { findActiveSidebarEntry } from './use-plugin-sidebar-entries'

let corneredMock = false
let lastDragEnd: ((event: DragEndEvent) => void) | undefined

const surfacesState: {
  byHost: Record<
    string,
    { plugins: []; pages: PluginPagesSurface[]; settings: []; loaded: boolean }
  >
} = {
  byHost: {
    '': { plugins: [], pages: [], settings: [], loaded: true },
  },
}

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  hasBand: false,
  isMod: (event: { metaKey?: boolean }) => Boolean(event.metaKey),
  platform: 'darwin',
  TITLE_ROW: 44,
}))

vi.mock('@renderer/stores/plugin-surfaces', () => ({
  usePluginSurfaces: (hostId: string | null) =>
    surfacesState.byHost[hostId ?? ''] ?? { plugins: [], pages: [], settings: [], loaded: false },
  usePluginSurfacesStore: <T>(selector: (state: typeof surfacesState) => T) =>
    selector(surfacesState),
}))

vi.mock('@renderer/features/shell/corner', () => ({
  useCornered: () => corneredMock,
}))

vi.mock('./use-plugin-page', () => ({
  usePluginPage: () => ({
    state: {
      status: 'ready' as const,
      data: {
        actions: [{ type: 'button' as const, label: 'Gallery', action: 'openGallery' }],
        body: [],
      },
    },
    values: {},
    setValue: vi.fn(),
    discard: vi.fn(),
    run: vi.fn(),
    busy: null,
    picking: null,
    mediaUrl: vi.fn().mockResolvedValue(null),
    release: vi.fn(),
    refreshing: false,
    reload: vi.fn(),
  }),
}))

vi.mock('@dnd-kit/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/react')>()
  return {
    ...actual,
    DragDropProvider: ({
      children,
      onDragEnd,
    }: {
      children?: ReactNode
      onDragEnd?: (event: DragEndEvent) => void
    }) => {
      lastDragEnd = onDragEnd
      return createElement('div', { 'data-dnd-provider': 'true' }, children)
    },
  }
})

vi.mock('@dnd-kit/react/sortable', () => ({
  useSortable: () => ({
    ref: () => undefined,
    handleRef: () => undefined,
    isDragging: false,
  }),
  isSortable: (value: unknown) =>
    Boolean(value && typeof value === 'object' && 'initialIndex' in value),
}))

const translations = createInstance()

beforeAll(async () => {
  await translations.init({ lng: 'cimode' })
})

const STUDIO_SURFACE: PluginPagesSurface = {
  pluginId: 'studio',
  name: 'studio',
  title: 'Inkbrush Studio',
  titles: { en: 'Inkbrush Studio', 'zh-CN': '墨笔工坊' },
  icon: null,
  source: { kind: 'kettu', id: 'l_studio' },
  origin: '@inkbrush/studio',
  development: false,
  revision: 'rev-1',
  pages: [
    { id: 'create', title: { en: 'Create images', 'zh-CN': '生成图片' }, icon: 'image' },
    { id: 'gallery', title: { en: 'My artwork', 'zh-CN': '作品集' }, icon: 'images' },
    { id: 'jobs', title: { en: 'Image jobs', 'zh-CN': '生成任务' }, icon: 'sparkles' },
    { id: 'detail', title: { en: 'Artwork detail', 'zh-CN': '作品详情' }, icon: 'image' },
  ],
  sidebar: [
    { id: 'create', page: 'create' },
    { id: 'gallery', page: 'gallery' },
    { id: 'jobs', page: 'jobs' },
  ],
}

beforeEach(() => {
  corneredMock = false
  lastDragEnd = undefined
  surfacesState.byHost[''] = { plugins: [], pages: [STUDIO_SURFACE], settings: [], loaded: true }
})

function makeContext(overrides: Partial<PageContextValue> = {}): PageContextValue {
  return {
    surface: STUDIO_SURFACE,
    values: {},
    setValue: vi.fn(),
    discard: vi.fn(),
    run: vi.fn(),
    busy: null,
    picking: null,
    frozen: false,
    widthClass: 'wide',
    mediaUrl: vi.fn().mockResolvedValue(null),
    release: vi.fn(),
    fill: vi.fn(),
    manage: vi.fn(),
    markFocus: vi.fn(),
    ...overrides,
  }
}

function renderWithPage(node: ReactNode, ctx: PageContextValue): string {
  return renderToStaticMarkup(
    createElement(
      I18nextProvider,
      { i18n: translations },
      createElement(PageContext.Provider, { value: ctx }, node),
    ),
  )
}

describe('reference image drag reorder', () => {
  const picker: Omit<PageMediaPicker, 'type'> = {
    id: 'refs',
    maxItems: 4,
    reorderable: true,
    items: [
      { ref: 'pm_a', width: 512, height: 512 },
      { ref: 'pm_b', width: 512, height: 512 },
      { ref: 'pm_c', width: 512, height: 512 },
    ],
  }

  it('renders each reference item inside its own sortable list item', () => {
    const html = renderWithPage(createElement(MediaStrip, { picker }), makeContext())
    expect(html).toContain('<ol class="kpp-strip__list"')
    expect(html.match(/<li class="kpp-pick">/g)).toHaveLength(3)
    expect(html.match(/<button type="button" class="kpp-pick__thumb"/g)).toHaveLength(3)
  })

  it('moves dragged items to the exact dropped index', () => {
    const setValue = vi.fn()
    renderWithPage(createElement(MediaStrip, { picker }), makeContext({ setValue }))
    expect(lastDragEnd).toBeTypeOf('function')

    // Drag A (0) one place right -> B A C
    lastDragEnd!({
      canceled: false,
      operation: { source: { initialIndex: 0, index: 1 } },
    } as unknown as DragEndEvent)
    expect(setValue).toHaveBeenNthCalledWith(1, 'refs', ['pm_b', 'pm_a', 'pm_c'])

    // Drag A (0) to third place -> B C A
    lastDragEnd!({
      canceled: false,
      operation: { source: { initialIndex: 0, index: 2 } },
    } as unknown as DragEndEvent)
    expect(setValue).toHaveBeenNthCalledWith(2, 'refs', ['pm_b', 'pm_c', 'pm_a'])

    // Drag C (2) to first place -> C A B
    lastDragEnd!({
      canceled: false,
      operation: { source: { initialIndex: 2, index: 0 } },
    } as unknown as DragEndEvent)
    expect(setValue).toHaveBeenNthCalledWith(3, 'refs', ['pm_c', 'pm_a', 'pm_b'])
  })
})

describe('sidebar active entry matching', () => {
  const entries: PluginPageEntry[] = [
    {
      key: 'studio:create',
      pluginId: 'studio',
      pageId: 'create',
      label: 'Create images',
      icon: 'image',
      surface: STUDIO_SURFACE,
    },
    {
      key: 'studio:gallery',
      pluginId: 'studio',
      pageId: 'gallery',
      label: 'My artwork',
      icon: 'images',
      surface: STUDIO_SURFACE,
    },
    {
      key: 'studio:jobs',
      pluginId: 'studio',
      pageId: 'jobs',
      label: 'Image jobs',
      icon: 'sparkles',
      surface: STUDIO_SURFACE,
    },
  ]

  it('matches the exact pageId rather than the plugin first entry', () => {
    expect(
      findActiveSidebarEntry(entries, { hostId: null, pluginId: 'studio', pageId: 'gallery' })?.key,
    ).toBe('studio:gallery')
    expect(
      findActiveSidebarEntry(entries, { hostId: null, pluginId: 'studio', pageId: 'jobs' })?.key,
    ).toBe('studio:jobs')
  })

  it('keeps the originating entry highlighted when viewing a subpage', () => {
    expect(
      findActiveSidebarEntry(entries, {
        hostId: null,
        pluginId: 'studio',
        pageId: 'detail',
        returnTo: {
          kind: 'page',
          pageId: 'gallery',
          params: {},
          label: 'My artwork',
          scrollTop: 0,
        },
      })?.key,
    ).toBe('studio:gallery')

    expect(
      findActiveSidebarEntry(entries, {
        hostId: null,
        pluginId: 'studio',
        pageId: 'edit',
        returnTo: {
          kind: 'page',
          pageId: 'detail',
          params: {},
          label: 'Detail',
          scrollTop: 0,
          returnTo: {
            kind: 'page',
            pageId: 'jobs',
            params: {},
            label: 'Image jobs',
            scrollTop: 0,
          },
        },
      })?.key,
    ).toBe('studio:jobs')
  })

  it('falls back only for unambiguous single-entry plugins and ignores remote hosts', () => {
    expect(
      findActiveSidebarEntry(entries, { hostId: null, pluginId: 'studio', pageId: 'detail' }),
    ).toBeUndefined()
    expect(
      findActiveSidebarEntry([entries[0]!], { hostId: null, pluginId: 'studio', pageId: 'detail' })
        ?.key,
    ).toBe('studio:create')
    expect(
      findActiveSidebarEntry(entries, {
        hostId: 'remote-1',
        pluginId: 'studio',
        pageId: 'gallery',
      }),
    ).toBeUndefined()
  })
})

describe('cornered plugin page header', () => {
  const githubSurface: PluginPagesSurface = {
    ...STUDIO_SURFACE,
    pluginId: 'release-notes',
    name: 'release-notes-studio',
    title: 'Release Notes Studio',
    titles: { en: 'Release Notes Studio' },
    source: { kind: 'github', url: 'https://github.com/northwind-labs/release-notes-studio' },
    origin: null,
    pages: [{ id: 'notes', title: { en: 'Weekly release notes' }, icon: 'file' }],
    sidebar: [{ id: 'notes', page: 'notes' }],
  }

  it('reserves CornerControlsSpace and switches the origin pill to compact only when cornered', () => {
    surfacesState.byHost[''] = {
      plugins: [],
      pages: [STUDIO_SURFACE, githubSurface],
      settings: [],
      loaded: true,
    }

    corneredMock = false
    const expanded = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n: translations },
        createElement(PluginPage, {
          hostId: null,
          pluginId: 'release-notes',
          pageId: 'notes',
          params: {},
        }),
      ),
    )
    expect(expanded).toContain('Weekly release notes')
    expect(expanded).not.toContain('data-cornered="true"')
    expect(expanded).not.toContain('data-corner-space=""')
    expect(expanded).not.toContain('data-compact="true"')
    expect(expanded).toContain('GitHub · northwind-labs/release-notes-studio')

    corneredMock = true
    const cornered = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n: translations },
        createElement(PluginPage, {
          hostId: null,
          pluginId: 'release-notes',
          pageId: 'notes',
          params: {},
        }),
      ),
    )
    expect(cornered).toContain('Weekly release notes')
    expect(cornered).toContain('data-cornered="true"')
    expect(cornered).toContain('data-corner-space=""')
    expect(cornered).toContain('data-compact="true"')
    expect(cornered).toContain(
      'title="Release Notes Studio · GitHub · northwind-labs/release-notes-studio"',
    )
    expect(cornered).not.toContain('>GitHub · northwind-labs/release-notes-studio<')
    expect(cornered.indexOf('data-corner-space=""')).toBeLessThan(
      cornered.indexOf('kpp-head__lead'),
    )
  })

  it('renders short source text in compact PluginOriginPill while preserving full tooltip', () => {
    const fullHtml = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n: translations },
        createElement(PluginOriginPill, { surface: githubSurface }),
      ),
    )
    expect(fullHtml).not.toContain('data-compact="true"')
    expect(fullHtml).toContain('>GitHub · northwind-labs/release-notes-studio<')

    const compactHtml = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n: translations },
        createElement(PluginOriginPill, { surface: githubSurface, compact: true }),
      ),
    )
    expect(compactHtml).toContain('data-compact="true"')
    expect(compactHtml).toContain('>source.github<')
    expect(compactHtml).not.toContain('>GitHub · northwind-labs/release-notes-studio<')
    expect(compactHtml).toContain(
      'title="Release Notes Studio · GitHub · northwind-labs/release-notes-studio"',
    )
  })
})

describe('batch cell aspect-ratio sizing', () => {
  it('passes aspect ratio and capped column count for 1, 2 and 4+ cells including placeholders', () => {
    const oneCell: PageBatchRow = {
      type: 'batchRow',
      job: 'j1',
      prompt: 'Portrait study',
      state: 'succeeded',
      cells: [{ ref: 'pm_1', width: 800, height: 1200, state: 'ready' }],
    }
    const html1 = renderWithPage(createElement(BatchRow, { node: oneCell }), makeContext())
    expect(html1).toContain('data-count="1"')
    expect(html1).toContain('--kpp-cols:1')
    expect(html1).toContain('--kpp-cell-ar:0.6666666666666666')

    const twoMixed: PageBatchRow = {
      type: 'batchRow',
      job: 'j2',
      prompt: 'Mixed results',
      state: 'partial',
      cells: [
        { ref: 'pm_1', width: 800, height: 1200, state: 'ready' },
        { width: 800, height: 1200, state: 'failed' },
      ],
    }
    const html2 = renderWithPage(createElement(BatchRow, { node: twoMixed }), makeContext())
    expect(html2).toContain('data-count="2"')
    expect(html2).toContain('--kpp-cols:2')
    expect(html2).toContain('kpp-cell--placeholder')
    expect(html2).toContain('aspect-ratio:800 / 1200')

    const fiveCells: PageBatchRow = {
      type: 'batchRow',
      job: 'j5',
      prompt: 'Five variants',
      state: 'succeeded',
      cells: Array.from({ length: 5 }, (_, i) => ({
        ref: `pm_${i}`,
        width: 1024,
        height: 1024,
        state: 'ready' as const,
      })),
    }
    const html5 = renderWithPage(createElement(BatchRow, { node: fiveCells }), makeContext())
    expect(html5).toContain('data-count="5"')
    expect(html5).toContain('--kpp-cols:4')
  })
})

describe('may incur charges notices across viewer, composer and media grid', () => {
  it('renders cost hint in viewer actions', () => {
    const viewer: PageMediaViewer = {
      type: 'mediaViewer',
      itemRef: 'art-1',
      items: [{ id: 'art-1', ref: 'pm_1', width: 800, height: 1200, prompt: 'Lantern' }],
      actions: [
        { type: 'button', label: 'Run again', action: 'again', cost: 'maybe' },
        { type: 'button', label: 'Custom', action: 'custom', cost: 'maybe', hint: 'Uses credits' },
      ],
    }
    const html = renderWithPage(createElement(MediaViewer, { node: viewer }), makeContext())
    expect(html).toContain('data-cost="true">summary.maybeCost</span>')
    expect(html).toContain('data-cost="true">Uses credits</span>')
  })

  it('renders cost hint on composer submit when not already shown in summary', () => {
    const base: PageImageComposer = {
      type: 'imageComposer',
      id: 'prompt',
      submit: { label: 'Generate', action: 'run', cost: 'maybe' },
    }
    const onlySubmit = renderWithPage(
      createElement(ImageComposer, { node: base }),
      makeContext({ values: { prompt: 'Cat' } }),
    )
    expect(onlySubmit).toContain('data-cost="true">summary.maybeCost</span>')

    const withSummaryCost = renderWithPage(
      createElement(ImageComposer, {
        node: { ...base, summary: { service: 'OpenAI', cost: 'maybe' } },
      }),
      makeContext({ values: { prompt: 'Cat' } }),
    )
    expect(withSummaryCost.split('summary.maybeCost').length - 1).toBe(1)

    const withExplicitHint = renderWithPage(
      createElement(ImageComposer, {
        node: {
          ...base,
          summary: { service: 'OpenAI', cost: 'maybe' },
          submit: { ...base.submit, hint: 'Billed per image' },
        },
      }),
      makeContext({ values: { prompt: 'Cat' } }),
    )
    expect(withExplicitHint).toContain('data-cost="true">Billed per image</span>')
  })

  it('renders cost hint on media grid space actions', () => {
    const grid: PageMediaGrid = {
      type: 'mediaGrid',
      id: 'gallery',
      items: [],
      space: { used: 900, limit: 1000 },
      spaceActions: [{ type: 'button', label: 'Rebuild', action: 'rebuild', cost: 'maybe' }],
    }
    const html = renderWithPage(createElement(MediaGrid, { node: grid }), makeContext())
    expect(html).toContain('data-cost="true">summary.maybeCost</span>')
  })
})
