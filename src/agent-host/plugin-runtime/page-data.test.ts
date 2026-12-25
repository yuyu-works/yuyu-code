import { describe, expect, it } from 'vitest'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { PLUGIN_PAGE_LIMITS as VIEW_PAGE_LIMITS } from '@shared/plugin-page'
import { PLUGIN_PAGE_LIMITS } from '@shared/plugin-pages'
import {
  PageDataError,
  parsePage,
  parsePageActionResult,
  parsePageData,
  parsePageValues,
  parseTableAsks,
} from './page-data'
import { ViewDataError } from './view-data'

const pages = new Set(['studio', 'detail'])

function page(body: unknown[], extra: Record<string, unknown> = {}) {
  return { body, ...extra }
}

function refusal(raw: unknown): string {
  try {
    parsePageData(raw)
  } catch (error) {
    if (error instanceof PageDataError) return error.message
    throw error
  }
  throw new Error('the page was accepted')
}

describe('a page a script answers', () => {
  it('draws the host components and records what the page may send back', () => {
    const { data, schema } = parsePageData(
      page(
        [
          { type: 'text', text: 'Hello' },
          { type: 'mediaGrid', id: 'library', items: [], open: 'view' },
        ],
        {
          aside: [
            {
              type: 'imageComposer',
              id: 'prompt',
              maxLength: 8000,
              media: { id: 'refs', items: [], maxItems: 4, reorderable: true },
              submit: { action: 'generate', label: 'Generate' },
            },
          ],
        },
      ),
    )
    expect(data.body[0]).toEqual({ type: 'text', text: 'Hello' })
    expect([...schema.actions].sort()).toEqual(['generate', 'view'])
    expect(Object.keys(schema.fields).sort()).toEqual(['prompt', 'refs'])
  })

  it('never draws an input as a password box', () => {
    for (const key of ['password', 'secure', 'masked', 'secret', 'sensitive', 'autocomplete']) {
      expect(refusal(page([{ type: 'textInput', id: 'key', [key]: true }]))).toMatch(key)
    }
  })

  it('takes no styles, markup, links or coordinates', () => {
    for (const key of ['style', 'className', 'class', 'css', 'html', 'svg', 'href', 'src', 'x']) {
      expect(refusal(page([{ type: 'text', text: 'Hi', [key]: 'x' }]))).toMatch(key)
    }
  })

  it('shows only images the host gave a reference to, never a link', () => {
    for (const ref of [
      'https://example.com/a.png',
      'data:image/png;base64,AAAA',
      'file:///a.png',
    ]) {
      const item = { id: 'a', ref, width: 10, height: 10 }
      expect(refusal(page([{ type: 'mediaGrid', id: 'g', items: [item] }]))).toMatch('ref')
    }
  })

  it.each([
    [{ type: 'button', action: 'go', label: 'Allow' }, 'label'],
    [{ type: 'button', action: 'go', label: '批准' }, 'label'],
    [{ type: 'section', title: 'Settings', children: [] }, 'title'],
    [
      { type: 'tabs', id: 't', value: 'a', action: 'tab', items: [{ value: 'a', label: '登录' }] },
      'label',
    ],
    [{ type: 'empty', title: 'Sign in' }, 'title'],
    [{ type: 'menu', label: 'Settings', items: [{ action: 'a', label: 'Copy' }] }, 'label'],
    [{ type: 'menu', label: 'More', items: [{ action: 'a', label: '批准' }] }, 'label'],
    [
      {
        type: 'dialog',
        id: 'd1',
        trigger: { label: 'Info' },
        title: 'Account',
        actions: [{ type: 'button', action: 'ok', label: 'Continue' }],
      },
      'title',
    ],
  ])('refuses a name of the system in %j', (node, field) => {
    expect(refusal(page([node]))).toMatch(field)
  })

  it('parses list, detail, fieldRow, menu, dialog and mediaViewer', () => {
    const { data, schema } = parsePageData(
      page([
        {
          type: 'list',
          items: [{ id: 'row1', title: 'First', subtitle: 'Sub', action: 'pick' }],
        },
        {
          type: 'detail',
          title: 'Artwork',
          fields: [{ label: 'Model', value: 'gpt-image-2', mono: true }],
          text: 'Plain description',
        },
        { type: 'fieldRow', label: 'Size', value: '1024x1024' },
        {
          type: 'menu',
          label: 'Actions',
          items: [
            { action: 'copy', label: 'Copy image' },
            { action: 'del', label: 'Delete', danger: true, disabled: true },
          ],
        },
        {
          type: 'dialog',
          id: 'remove',
          trigger: { label: 'Remove' },
          title: 'Remove artwork',
          description: 'Session copies stay intact.',
          actions: [
            { type: 'button', action: 'confirmRemove', label: 'Remove', variant: 'danger' },
          ],
        },
        {
          type: 'mediaViewer',
          itemRef: 'img1',
          gridId: 'library',
          info: true,
          items: [
            {
              id: 'img1',
              ref: 'pm_aaaaaaaaaaaaaaaa',
              width: 1024,
              height: 1536,
              prompt: 'Warm stone light',
              service: 'OpenAI',
            },
          ],
          actions: [{ type: 'button', action: 'save', label: 'Save' }],
        },
      ]),
    )
    expect(data.body).toHaveLength(6)
    expect([...schema.actions].sort()).toEqual(['confirmRemove', 'copy', 'pick', 'save'])
    expect([...schema.items].sort()).toEqual(['img1', 'row1'])
  })

  it('refuses a system icon on a header action', () => {
    const actions = [{ type: 'button', action: 'go', label: 'Options', icon: 'settings' }]
    expect(refusal(page([], { actions }))).toMatch('icon')
  })

  it('holds a page to its limits', () => {
    const many = Array.from({ length: PLUGIN_PAGE_LIMITS.nodes + 1 }, () => ({
      type: 'text',
      text: 'x',
    }))
    expect(refusal(page(many))).toMatch('nodes')
    let deep: Record<string, unknown> = { type: 'text', text: 'x' }
    for (let i = 0; i < PLUGIN_PAGE_LIMITS.depth; i++) {
      deep = { type: 'stack', children: [deep] }
    }
    expect(refusal(page([deep]))).toMatch('deep')
    expect(refusal(page([{ type: 'text', text: 'x'.repeat(PLUGIN_PAGE_LIMITS.bytes) }]))).toMatch(
      'bytes',
    )
    const prompt = { type: 'textArea', id: 'p', maxLength: PLUGIN_PAGE_LIMITS.promptChars + 1 }
    expect(refusal(page([prompt]))).toMatch('maxLength')
  })

  it('refuses marks stacked high enough to draw over the source badge', () => {
    const tower = 'A' + '\u0301\u0302\u0303'.repeat(16)
    expect(refusal(page([{ type: 'text', text: tower }]))).toMatch(/body\[0\]\.text .*marks/)
    expect(
      refusal(
        page([{ type: 'dialog', id: 'd', trigger: { label: 'Open' }, title: `Hi ${tower}` }]),
      ),
    ).toMatch(/title/)
    expect(
      parsePageData(page([{ type: 'text', text: 'Tiê\u0323\u0301ng Việt' }])).data.body,
    ).toEqual([{ type: 'text', text: 'Tiê\u0323\u0301ng Việt' }])
  })

  it('refuses two fields with one id', () => {
    const field = { type: 'textInput', id: 'name' }
    expect(refusal(page([field, field]))).toMatch('name')
  })
})

describe('the values a page sends', () => {
  const { schema } = parsePageData(
    page([
      {
        type: 'form',
        children: [
          { type: 'textInput', id: 'name', maxLength: 10 },
          {
            type: 'segmented',
            id: 'count',
            value: '1',
            options: [
              { value: '1', label: '1' },
              { value: '4', label: '4', disabled: true, reason: 'Too many' },
            ],
          },
          {
            type: 'mediaPicker',
            id: 'refs',
            maxItems: 2,
            items: [
              { ref: 'pm_aaaaaaaaaaaaaaaa', width: 1, height: 1 },
              { ref: 'pm_bbbbbbbbbbbbbbbb', width: 1, height: 1 },
            ],
          },
        ],
        submit: { action: 'go', label: 'Go' },
      },
      { type: 'button', action: 'pay', label: 'Pay', disabled: true },
    ]),
  )

  it('takes rendered fields in their shapes, and the order the user put the images in', () => {
    expect(
      parsePageValues(
        { name: 'cat', count: '1', refs: ['pm_bbbbbbbbbbbbbbbb', 'pm_aaaaaaaaaaaaaaaa'] },
        schema,
        'go',
      ),
    ).toEqual({ name: 'cat', count: '1', refs: ['pm_bbbbbbbbbbbbbbbb', 'pm_aaaaaaaaaaaaaaaa'] })
  })

  it('refuses a field the page did not draw, a disabled choice and an image it did not show', () => {
    expect(() => parsePageValues({ other: 'x' }, schema, 'go')).toThrow(PageDataError)
    expect(() => parsePageValues({ count: '4' }, schema, 'go')).toThrow(PageDataError)
    expect(() => parsePageValues({ refs: ['pm_cccccccccccccccc'] }, schema, 'go')).toThrow(
      PageDataError,
    )
    expect(() => parsePageValues({ name: 'x'.repeat(11) }, schema, 'go')).toThrow(PageDataError)
  })

  it('knows only enabled actions', () => {
    expect(schema.actions.has('go')).toBe(true)
    expect(schema.actions.has('pay')).toBe(false)
  })
})

describe('the fields an action carries', () => {
  const refs = [1, 2, 3].map((n) => ({ ref: `pm_${String(n).repeat(16)}`, width: 1, height: 1 }))
  const { schema } = parsePageData(
    page([
      {
        type: 'tabs',
        id: 'view',
        value: 'all',
        action: 'filter',
        items: [
          { value: 'all', label: 'All' },
          { value: 'liked', label: 'Liked' },
        ],
      },
      {
        type: 'form',
        children: [{ type: 'textInput', id: 'name' }],
        submit: { action: 'save', label: 'Save' },
      },
      {
        type: 'dialog',
        id: 'connect',
        trigger: { label: 'Connect' },
        title: 'Connect a service',
        children: [{ type: 'textInput', id: 'key', label: 'API key' }],
        actions: [{ action: 'link', label: 'Link' }],
      },
      {
        type: 'imageComposer',
        id: 'prompt',
        media: { id: 'refs', maxItems: 2, items: refs },
        profile: { id: 'service', items: [{ id: 'a', label: 'A', available: false }] },
        submit: { action: 'generate', label: 'Generate' },
      },
      { type: 'mediaGrid', id: 'library', items: [], open: 'view' },
      { type: 'button', action: 'download', label: 'Download again' },
    ]),
  )

  it('rejects an action shared between a submit and an unrelated button', () => {
    const submit = { action: 'save', label: 'Save' }
    const form = { type: 'form', children: [{ type: 'textInput', id: 'name' }], submit }
    expect(refusal(page([form, { type: 'button', ...submit }]))).toMatch('save')
    expect(
      refusal(page([{ type: 'list', items: [{ id: 'row', title: 'Row', action: 'save' }] }, form])),
    ).toMatch('save')
  })

  it('keeps a nested dialog out of the surrounding form', () => {
    const { schema: nested } = parsePageData(
      page([
        {
          type: 'form',
          children: [
            { type: 'fieldRow', label: 'Name', children: [{ type: 'textInput', id: 'name' }] },
            {
              type: 'dialog',
              id: 'd',
              title: 'Edit',
              trigger: { label: 'Edit' },
              children: [{ type: 'textInput', id: 'detail' }],
              actions: [{ action: 'edit', label: 'Save' }],
            },
          ],
          submit: { action: 'save', label: 'Save' },
        },
      ]),
    )
    expect(parsePageValues({ name: 'ok' }, nested, 'save')).toEqual({ name: 'ok' })
    expect(() => parsePageValues({ detail: 'private' }, nested, 'save')).toThrow(PageDataError)
    expect(() => parsePageValues({ name: 'private' }, nested, 'edit')).toThrow(PageDataError)
  })

  it('takes only the fields of the form, dialog or composer the action belongs to', () => {
    expect(parsePageValues({ name: 'cat' }, schema, 'save')).toEqual({ name: 'cat' })
    expect(parsePageValues({ key: 'typed' }, schema, 'link')).toEqual({ key: 'typed' })
    expect(parsePageValues({ view: 'liked' }, schema, 'filter')).toEqual({ view: 'liked' })
    // A dialog the user cancelled is never sent with another action.
    expect(() => parsePageValues({ name: 'cat', key: 'typed' }, schema, 'save')).toThrow(
      /not a field of the action/,
    )
    expect(() => parsePageValues({ key: 'typed' }, schema, 'filter')).toThrow(PageDataError)
    expect(() => parsePageValues({ key: 'typed' }, schema, 'download')).toThrow(PageDataError)
    expect(() => parsePageValues({ name: 'cat' }, schema, 'view')).toThrow(PageDataError)
  })

  it('leaves too many images and no usable service to the run button of the composer', () => {
    const images = refs.map((item) => item.ref)
    expect(() => parsePageValues({ refs: images }, schema, 'generate')).toThrow(/list/)
    expect(() => parsePageValues({ service: '' }, schema, 'generate')).toThrow(/choice/)
    expect(() => parsePageValues({ refs: images.slice(0, 1) }, schema, 'view')).toThrow(
      PageDataError,
    )
    expect(parsePageValues({}, schema, 'view')).toEqual({})
    expect(parsePageValues(undefined, schema, 'download')).toEqual({})
  })
})

describe('what an action answers', () => {
  it('may open another page of the same plugin with plain parameters and refs', () => {
    expect(
      parsePageActionResult(
        { open: { page: 'detail', params: { itemRef: 'item_1', jobRef: 'job-2' } } },
        pages,
      ),
    ).toEqual({
      open: { page: 'detail', params: { itemRef: 'item_1', jobRef: 'job-2' } },
    })
    expect(() => parsePageActionResult({ open: { page: 'settings' } }, pages)).toThrow(
      PageDataError,
    )
    expect(() =>
      parsePageActionResult(
        { open: { page: 'detail', params: { url: 'https://example.com' } } },
        pages,
      ),
    ).toThrow(PageDataError)
    expect(() =>
      parsePageActionResult({ open: { page: 'detail', params: { path: '/etc/passwd' } } }, pages),
    ).toThrow(PageDataError)
    expect(() =>
      parsePageActionResult({ open: { page: 'detail', params: { itemRef: '../secret' } } }, pages),
    ).toThrow(PageDataError)
    expect(() =>
      parsePageActionResult({ open: { page: 'detail', params: { url: 'x'.repeat(500) } } }, pages),
    ).toThrow(PageDataError)
  })
})

function viewPage(blocks: unknown, rest: object = {}) {
  const left: string[] = []
  const { view, images } = parsePage(
    { blocks, ...rest },
    { views: new Set(['main']), leftOut: (what) => void left.push(what) },
  )
  return { blocks: view.blocks, view, images, left }
}

const heading = (text = 'x') => ({ type: 'heading', text })

describe('a page a plugin answers', () => {
  it('leaves out what does not fit, names it and keeps the rest', () => {
    const { blocks, left } = viewPage([
      heading('First'),
      { type: 'marquee', text: 'x' },
      null,
      'text',
      { type: 'text' },
      { type: 'chart', chart: 'line', labels: ['a', 'b'], series: [{ name: 's', values: [1] }] },
      { type: 'chart', chart: 'bar', labels: ['a'], series: [{ name: 's', values: ['1'] }] },
      { type: 'stats', items: [{ label: 'n', value: Number.NaN }] },
      { type: 'stats', items: [{ label: 'n', value: 1, format: 'date', unit: 'x' }, {}] },
      { type: 'progress', done: 5, total: 0 },
      { type: 'form', fields: [], submit: { id: 'go', label: 'Go', open: { view: 'main' } } },
      { type: 'buttons', actions: [{ id: 'a', label: 'A', open: { view: 'elsewhere' } }] },
      { type: 'tabs', tabs: [{ id: 'a', label: 'A', blocks: [{ type: 'nope' }, heading('In')] }] },
      { type: 'divider' },
    ])
    expect(blocks.map((block) => block.type)).toEqual(['heading', 'tabs', 'divider'])
    expect(blocks[1]).toMatchObject({ tabs: [{ blocks: [{ type: 'heading', text: 'In' }] }] })
    expect(left[0]).toBe(`blocks[1].type is "marquee", no block ${PRODUCT_NAME} draws`)
    expect(left).toHaveLength(12)
  })

  it('refuses only an answer that is no page', () => {
    expect(() => viewPage('text')).toThrow(ViewDataError)
    expect(() => viewPage(undefined)).toThrow('blocks must be a list')
    const { view, left } = viewPage([heading()], { refreshSeconds: 1, scope: 'x' })
    expect(view.refreshSeconds).toBe(5)
    expect(view.scope).toBeUndefined()
    expect(left).toHaveLength(1)
  })

  it('counts blocks, rows and depth over the whole page, however they are nested', () => {
    const { blocks: most } = VIEW_PAGE_LIMITS
    const wide = viewPage([
      { type: 'columns', columns: [{ blocks: Array.from({ length: 200 }, () => heading()) }] },
      ...Array.from({ length: 200 }, () => heading()),
    ])
    const inside = wide.blocks[0]!
    expect(inside.type === 'columns' && inside.columns[0]!.blocks.length).toBe(200)
    expect(wide.blocks.length + 200).toBe(most)
    expect(wide.left).toHaveLength(1)

    let deep: unknown = heading('Deepest')
    for (let i = 0; i < 40; i += 1) deep = { type: 'disclosure', title: 'x', blocks: [deep] }
    const { blocks, left } = viewPage([deep, heading('After')])
    expect(JSON.stringify(blocks)).not.toContain('Deepest')
    expect(blocks.at(-1)).toMatchObject({ text: 'After' })
    expect(left[0]).toContain('blocks deep')

    const rows = Array.from({ length: 1_500 }, (_, i) => ({ id: `${i}`, cells: { a: i } }))
    const table = { type: 'table', columns: [{ key: 'a' }], rows }
    const tables = viewPage(Array.from({ length: 7 }, () => table)).blocks
    const counts = tables.map((block) => (block.type === 'table' ? block.rows.length : -1))
    expect(counts).toEqual([1_000, 1_000, 1_000, 1_000, 1_000, 0, 0])
    expect(tables[0]).toMatchObject({ truncated: true })
  })

  it('takes over nothing a script puts beside the fields it knows', () => {
    const cells = JSON.parse('{"__proto__": {"polluted": true}, "name": "x", "extra": "y"}')
    const { blocks } = viewPage([
      {
        type: 'table',
        html: '<img onerror=alert(1)>',
        columns: [{ key: 'name', style: 'x' }, { key: 'toString' }],
        rows: [{ id: 'r', cells, onClick: 'x' }],
      },
    ])
    expect(blocks).toEqual([
      {
        type: 'table',
        columns: [
          { key: 'name', label: '' },
          { key: 'toString', label: '' },
        ],
        rows: [{ id: 'r', cells: { name: 'x' } }],
      },
    ])
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('names where a picture comes from and refuses every other place', () => {
    const image = (src: unknown) => viewPage([{ type: 'image', alt: 'x', src }])
    expect(image('./assets/map.png').images[0]!.source).toEqual({
      from: 'package',
      path: 'assets/map.png',
    })
    expect(image('https://a.example/x.png').images[0]!.source.from).toBe('address')
    for (const src of ['../secret.png', '/etc/passwd', 'a/../../b', 'file:///etc/passwd', 'a\\b']) {
      expect(image(src).images, src).toEqual([])
    }
    expect(image('javascript:alert(1)').left[0]).toContain('must be a https:// address')
  })

  it('asks for an id where paging needs one, and for one block each', () => {
    const table = {
      type: 'table',
      columns: [{ key: 'a' }],
      rows: [],
      paging: { page: 2, pages: 9 },
    }
    expect(viewPage([table]).blocks).toEqual([])
    expect(
      viewPage([
        { ...table, id: 'runs' },
        { ...heading(), id: 'runs' },
      ]),
    ).toMatchObject({
      blocks: [{ id: 'runs', paging: { page: 2, pages: 9 } }],
      left: ['blocks[1].id is used by another block'],
    })
  })

  it('reads what a window asks of the tables', () => {
    expect(
      parseTableAsks(
        { runs: { page: 3, sort: { column: 'at', descending: true }, x: 1 } },
        'tables',
      ),
    ).toEqual({ runs: { page: 3, sort: { column: 'at', descending: true } } })
    for (const bad of [{ 'a b': {} }, { a: { page: 0 } }, { a: { page: 1.5 } }, { a: 1 }, []]) {
      expect(() => parseTableAsks(bad, 'tables'), JSON.stringify(bad)).toThrow(ViewDataError)
    }
  })
})
