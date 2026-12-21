import { describe, expect, it } from 'vitest'
import { PLUGIN_PAGE_LIMITS } from '@shared/plugin-pages'
import { PageDataError, parsePageActionResult, parsePageData, parsePageValues } from './page-data'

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

  it('refuses two fields with one id', () => {
    const field = { type: 'textInput', id: 'name' }
    expect(refusal(page([field, field]))).toMatch('name')
  })
})

describe('the values a page sends', () => {
  const { schema } = parsePageData(
    page([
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
      { type: 'button', action: 'go', label: 'Go' },
      { type: 'button', action: 'pay', label: 'Pay', disabled: true },
    ]),
  )

  it('takes rendered fields in their shapes, and the order the user put the images in', () => {
    expect(
      parsePageValues(
        { name: 'cat', count: '1', refs: ['pm_bbbbbbbbbbbbbbbb', 'pm_aaaaaaaaaaaaaaaa'] },
        schema,
      ),
    ).toEqual({ name: 'cat', count: '1', refs: ['pm_bbbbbbbbbbbbbbbb', 'pm_aaaaaaaaaaaaaaaa'] })
  })

  it('refuses a field the page did not draw, a disabled choice and an image it did not show', () => {
    expect(() => parsePageValues({ other: 'x' }, schema)).toThrow(PageDataError)
    expect(() => parsePageValues({ count: '4' }, schema)).toThrow(PageDataError)
    expect(() => parsePageValues({ refs: ['pm_cccccccccccccccc'] }, schema)).toThrow(PageDataError)
    expect(() => parsePageValues({ name: 'x'.repeat(11) }, schema)).toThrow(PageDataError)
  })

  it('knows only enabled actions', () => {
    expect(schema.actions.has('go')).toBe(true)
    expect(schema.actions.has('pay')).toBe(false)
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
