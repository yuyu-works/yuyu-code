import { createInstance } from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_VERSION } from '@shared/artifact-capabilities'
import { applyLanguage, currentLocale } from '@renderer/lib/i18n'
import { commentsPrompt, selectionPrompt } from './anchors'

const createUniverMock = vi.fn()
const loadLocalesMock = vi.fn()
const setLocaleMock = vi.fn()
const insertSheetMock = vi.fn()
const createdLocaleConfigs: Array<{ locale: string; locales: Record<string, unknown> }> = []

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  platform: 'darwin',
  TITLE_ROW: 44,
}))

vi.mock('@univerjs/presets', () => {
  const LocaleType = { EN_US: 'enUS', ZH_CN: 'zhCN' }
  return {
    BooleanNumber: { TRUE: 1, FALSE: 0 },
    BorderStyleTypes: {
      THIN: 1,
      HAIR: 2,
      DOTTED: 3,
      DASHED: 4,
      DASH_DOT: 5,
      DASH_DOT_DOT: 6,
      MEDIUM_DASHED: 7,
      MEDIUM_DASH_DOT: 8,
      MEDIUM_DASH_DOT_DOT: 9,
      SLANT_DASH_DOT: 10,
      DOUBLE: 11,
      MEDIUM: 12,
      THICK: 13,
    },
    CanceledError: class CanceledError extends Error {},
    CellValueType: { STRING: 1, NUMBER: 2, BOOLEAN: 3 },
    CommandType: { COMMAND: 0, OPERATION: 1, MUTATION: 2 },
    DOCS_NORMAL_EDITOR_UNIT_ID_KEY: '__INTERNAL_EDITOR__DOCS_NORMAL',
    ICommandService: 'ICommandService',
    IUniverInstanceService: 'IUniverInstanceService',
    UniverInstanceType: { UNIVER_DOC: 1 },
    HorizontalAlign: { LEFT: 1, CENTER: 2, RIGHT: 3 },
    LocaleType,
    VerticalAlign: { TOP: 1, MIDDLE: 2, BOTTOM: 3 },
    WrapStrategy: { WRAP: 3 },
    mergeLocales: (...packs: Record<string, unknown>[]) => Object.assign({}, ...packs),
    numfmt: { format: (_p: string, v: number) => String(v) },
    createUniver: (config: { locale: string; locales: Record<string, unknown> }) => {
      createdLocaleConfigs.push(config)
      return createUniverMock(config)
    },
  }
})

vi.mock('@univerjs/preset-sheets-core', () => ({
  BEFORE_CELL_EDIT: 'BEFORE_CELL_EDIT',
  BrowserClipboardService: class BrowserClipboardService {
    async write() {}
  },
  CopyCommand: { id: 'sheet.command.copy' },
  CutCommand: { id: 'sheet.command.cut' },
  DeviceInputEventType: { Keyboard: 1 },
  IClipboardInterfaceService: 'IClipboardInterfaceService',
  IEditorBridgeService: 'IEditorBridgeService',
  ISheetClipboardService: 'ISheetClipboardService',
  KeyCode: { ESC: 27, F2: 113 },
  PREDEFINED_HOOK_NAME_PASTE: {
    SPECIAL_PASTE_FORMAT: 'special-paste-format',
    SPECIAL_PASTE_COL_WIDTH: 'special-paste-col-width',
  },
  SetCellEditVisibleOperation: { id: 'sheet.operation.set-cell-edit-visible' },
  SheetInterceptorService: 'SheetInterceptorService',
  UniverSheetsCorePreset: () => ({ name: 'core' }),
}))
vi.mock('@univerjs/preset-sheets-sort', () => ({
  UniverSheetsSortPreset: () => ({ name: 'sort' }),
}))
vi.mock('@univerjs/preset-sheets-filter', () => ({
  UniverSheetsFilterPreset: () => ({ name: 'filter' }),
}))
vi.mock('@univerjs/preset-sheets-core/locales/en-US', () => ({ default: { core: 'en-US' } }))
vi.mock('@univerjs/preset-sheets-sort/locales/en-US', () => ({ default: { sort: 'en-US' } }))
vi.mock('@univerjs/preset-sheets-filter/locales/en-US', () => ({ default: { filter: 'en-US' } }))
vi.mock('@univerjs/preset-sheets-core/locales/zh-CN', () => ({ default: { core: 'zh-CN' } }))
vi.mock('@univerjs/preset-sheets-sort/locales/zh-CN', () => ({ default: { sort: 'zh-CN' } }))
vi.mock('@univerjs/preset-sheets-filter/locales/zh-CN', () => ({ default: { filter: 'zh-CN' } }))
vi.mock('@univerjs/preset-sheets-core/lib/index.css', () => ({}))
vi.mock('@univerjs/preset-sheets-sort/lib/index.css', () => ({}))
vi.mock('@univerjs/preset-sheets-filter/lib/index.css', () => ({}))

describe('artifact viewer iframe locale sync and Univer localization', () => {
  const initialLocale = currentLocale()

  beforeEach(() => {
    createdLocaleConfigs.length = 0
    createUniverMock.mockReset()
    loadLocalesMock.mockReset()
    setLocaleMock.mockReset()
    insertSheetMock.mockReset()
    applyLanguage('en')
  })

  afterEach(() => {
    applyLanguage(initialLocale)
    vi.unstubAllGlobals()
  })

  it('marks page data with the app name in both languages for comments and selections', async () => {
    const artifact = { id: 'art_1', title: 'Launch', version: 2 }
    const anchor = {
      version: 2,
      path: 'index.html',
      page: null,
      offset: 10,
      tag: 'button',
      text: 'Save',
      missing: false,
    }
    for (const language of ['en', 'zh-CN'] as const) {
      await applyLanguage(language)
      const prompts = [
        commentsPrompt(artifact, []),
        selectionPrompt('Make it bigger', {
          artifactId: artifact.id,
          title: artifact.title,
          anchor,
        }),
      ]
      for (const prompt of prompts) {
        const marks = prompt.match(/^yuyu-data-[0-9a-f]{16}$/gm)
        expect(marks).toHaveLength(2)
        expect(marks?.[0]).toBe(marks?.[1])
        expect(prompt).not.toMatch(/kettu/i)
      }
    }
  })

  it('forwards host language changes through FrameLink to open document/slides/sheet viewers and unsubscribes on dispose', async () => {
    const parentWindow = {}
    const listeners = new Set<(event: MessageEvent) => void>()
    const posted: unknown[] = []
    const viewerDoc = { documentElement: { lang: 'en' } }

    const mockWindow = {
      parent: parentWindow,
      addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
        if (type === 'message') listeners.add(fn)
      },
      removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
        if (type === 'message') listeners.delete(fn)
      },
      kettu: {
        artifacts: {
          onSelected: () => () => {},
          onPageError: () => () => {},
        },
      },
    }
    vi.stubGlobal('window', mockWindow)
    vi.stubGlobal('document', viewerDoc)

    const { FrameLink } = await import('./frame-link')
    const { startI18n } = await import('@renderer/viewers/common/boot')

    const viewerI18n = createInstance()
    const stopViewer = startI18n(
      { type: 'document', format: 1, version: 1, entry: 'document.md', locale: 'en' },
      viewerI18n,
    )

    const mockFrame = {
      contentWindow: {
        postMessage: (data: unknown) => {
          posted.push(data)
          for (const listener of listeners) {
            listener({ source: parentWindow, data } as MessageEvent)
          }
        },
      },
    } as unknown as HTMLIFrameElement

    const link = new FrameLink('kettu-artifact://abc123', () => {})
    link.attach(mockFrame)
    link.open()

    const docEn = viewerI18n.t('viewers:document.placeholder')
    const slidesEn = viewerI18n.t('viewers:slides.present')
    const sheetEn = viewerI18n.t('viewers:sheet.removeChart')
    expect(viewerI18n.language).toBe('en')
    expect(viewerDoc.documentElement.lang).toBe('en')

    // Host switches language: FrameLink sends viewer-locale and viewer i18next updates immediately.
    applyLanguage('zh-CN')
    expect(posted.at(-1)).toEqual({
      v: RUNTIME_VERSION,
      kind: 'viewer-locale',
      locale: 'zh-CN',
    })
    expect(viewerI18n.language).toBe('zh-CN')
    expect(viewerDoc.documentElement.lang).toBe('zh-CN')
    expect(viewerI18n.t('viewers:document.placeholder')).not.toBe(docEn)
    expect(viewerI18n.t('viewers:slides.present')).not.toBe(slidesEn)
    expect(viewerI18n.t('viewers:sheet.removeChart')).not.toBe(sheetEn)

    // Reloading the frame replays the sticky viewer-locale message.
    const countBeforeLoad = posted.length
    link.loaded()
    expect(posted.slice(countBeforeLoad)).toContainEqual({
      v: RUNTIME_VERSION,
      kind: 'viewer-locale',
      locale: 'zh-CN',
    })

    // Non-parent senders and invalid locales are ignored.
    for (const listener of listeners) {
      listener({
        source: {},
        data: { v: RUNTIME_VERSION, kind: 'viewer-locale', locale: 'en' },
      } as MessageEvent)
      listener({
        source: parentWindow,
        data: { v: RUNTIME_VERSION, kind: 'viewer-locale', locale: 'fr-FR' },
      } as MessageEvent)
    }
    expect(viewerI18n.language).toBe('zh-CN')

    // Disposing FrameLink and stopping viewer listener leaves zero active handlers.
    link.dispose()
    const countAfterDispose = posted.length
    applyLanguage('en')
    expect(posted).toHaveLength(countAfterDispose)
    expect(viewerI18n.language).toBe('zh-CN')

    stopViewer()
    expect(listeners.size).toBe(0)
  })

  it('loads Univer locale packs for the active language, switches live, and localizes default sheet names', async () => {
    vi.stubGlobal('document', { body: {}, documentElement: { lang: 'en' } })
    vi.stubGlobal('getComputedStyle', () => ({ fontFamily: 'Inter' }))
    vi.stubGlobal('cancelAnimationFrame', () => {})

    const sheetNames = ['Sales']
    const makeSheet = (name: string) => ({
      getSheetName: () => name,
      getSheetId: () => `id-${name}`,
      isSheetHidden: () => false,
    })
    const activeWorkbook = {
      getId: () => 'wb-1',
      getSheets: () => sheetNames.map(makeSheet),
      getActiveSheet: () => makeSheet(sheetNames[0]!),
      setActiveSheet: () => {},
      insertSheet: (name: string) => {
        insertSheetMock(name)
        sheetNames.push(name)
      },
      save: () => ({
        id: 'workbook',
        name: 'Book',
        locale: 'enUS',
        sheetOrder: ['sheet-0'],
        styles: {},
        sheets: { 'sheet-0': { id: 'sheet-0', cellData: {} } },
        resources: [],
      }),
    }

    const services: Record<string, unknown> = {
      IClipboardInterfaceService: { write: async () => {} },
      ICommandService: { beforeCommandExecuted: () => ({ dispose: () => {} }) },
      IEditorBridgeService: { getEditLocation: () => null, isVisible: () => ({ visible: false }) },
      ISheetClipboardService: { addClipboardHook: () => ({ dispose: () => {} }) },
      SheetInterceptorService: { writeCellInterceptor: { intercept: () => () => {} } },
    }
    createUniverMock.mockImplementation(() => ({
      univer: {
        dispose: vi.fn(),
        __getInjector: () => ({ get: (token: string) => services[token] }),
      },
      univerAPI: {
        Event: { CommandExecuted: 'cmd' },
        addEvent: () => ({ dispose: () => {} }),
        createWorkbook: () => activeWorkbook,
        disposeUnit: () => {},
        toggleDarkMode: () => {},
        loadLocales: loadLocalesMock,
        setLocale: setLocaleMock,
      },
    }))

    const { defaultSheetName, univerData, univerLocale, workbookOf } =
      await import('@renderer/viewers/sheet/univer-data')
    const { Grid } = await import('@renderer/viewers/sheet/grid')

    expect(univerLocale('en')).toBe('enUS')
    expect(univerLocale('zh-CN')).toBe('zhCN')

    const book = { title: 'Budget', sheets: [{ name: 'Sales', cells: {} }] }
    expect(univerData(book, 'Inter', 'en').locale).toBe('enUS')
    expect(univerData(book, 'Inter', 'zh-CN').locale).toBe('zhCN')

    const container = {
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLElement
    const events = {
      moved: () => {},
      edited: () => {},
      typing: () => {},
      released: () => {},
      hovered: () => {},
      opening: () => {},
      overlong: () => {},
      copied: () => false,
    }

    const grid = await Grid.create(container, false, 'en', events)
    expect(createdLocaleConfigs[0]).toMatchObject({
      locale: 'enUS',
      locales: {
        enUS: { core: 'en-US', sort: 'en-US', filter: 'en-US' },
      },
    })

    grid.load(book, 0, null)
    grid.addSheet()
    expect(insertSheetMock).toHaveBeenLastCalledWith('Sheet2')
    const enSnapshot = grid.snapshot()
    expect(enSnapshot?.sheets[0]?.name).toBe('Sheet1')

    // Switch grid locale live to zh-CN.
    await grid.setLocale('zh-CN')
    expect(loadLocalesMock).toHaveBeenCalledWith('zhCN', {
      core: 'zh-CN',
      sort: 'zh-CN',
      filter: 'zh-CN',
    })
    expect(setLocaleMock).toHaveBeenCalledWith('zhCN')

    grid.addSheet()
    expect(insertSheetMock).toHaveBeenLastCalledWith('工作表3')
    const zhSnapshot = grid.snapshot()
    expect(zhSnapshot?.sheets[0]?.name).toBe('工作表1')
    expect(zhSnapshot?.sheets[0]?.name).not.toBe(enSnapshot?.sheets[0]?.name)

    // Fallback when workbook data has zero sheets also follows the active locale.
    const emptyEn = workbookOf(
      {
        id: 'workbook',
        appVersion: '0.1.0',
        name: '',
        locale: 'enUS' as never,
        sheetOrder: [],
        styles: {},
        sheets: {},
        resources: [],
      },
      {},
      'Inter',
      new Map(),
      (n) => defaultSheetName(n, 'en'),
    )
    const emptyZh = workbookOf(
      {
        id: 'workbook',
        appVersion: '0.1.0',
        name: '',
        locale: 'zhCN' as never,
        sheetOrder: [],
        styles: {},
        sheets: {},
        resources: [],
      },
      {},
      'Inter',
      new Map(),
      (n) => defaultSheetName(n, 'zh-CN'),
    )
    expect(emptyEn.sheets[0]?.name).toBe('Sheet1')
    expect(emptyZh.sheets[0]?.name).toBe('工作表1')

    // Creating a new grid directly in zh-CN loads the zh-CN locale pack immediately.
    const zhGrid = await Grid.create(container, false, 'zh-CN', events)
    expect(createdLocaleConfigs[1]).toMatchObject({
      locale: 'zhCN',
      locales: {
        zhCN: { core: 'zh-CN', sort: 'zh-CN', filter: 'zh-CN' },
      },
    })

    grid.dispose()
    zhGrid.dispose()
  })
})
