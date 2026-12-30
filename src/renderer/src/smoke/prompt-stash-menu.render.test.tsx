import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedAttachment, StashedPrompt } from '@shared/prompt-stash'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { PromptStashControl } from '@renderer/features/session/composer/prompt-stash-menu'
import {
  clearStashedPromptEntriesForScope,
  removeStashedPromptEntry,
} from '@renderer/features/session/composer/stash-undo'
import { BoxText } from '@renderer/features/session/composer/use-prompt-box'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import {
  clearStashedPromptsForScope,
  filterStashedPromptsForScope,
  stashPrompt,
  stashedPromptsForScope,
  usePromptStashStore,
} from '@renderer/stores/prompt-stash'
import { seedStores, settle } from './fixtures'

function file(name: string): SavedAttachment {
  return {
    attachment: {
      id: name,
      type: 'file',
      name,
      uri: null,
      mimeType: 'application/pdf',
      size: 42,
      sent: null,
      thumb: null,
      blob: null,
    },
    pixels: null,
    scaled: null,
  }
}

function entry(id: string, fields: Partial<StashedPrompt>): StashedPrompt {
  return {
    id,
    createdAt: 1,
    scopeKey: 'running',
    text: '',
    attachments: [],
    mentions: [],
    quotes: [],
    sessionMentions: [],
    artifacts: [],
    browserAnnotations: [],
    delegateTarget: null,
    ...fields,
  }
}

async function openStash(items: StashedPrompt[], text = '') {
  const source = new BoxText(text)
  const actions = { onStash: vi.fn(), onRestore: vi.fn(), onRemove: vi.fn(), onClearAll: vi.fn() }
  render(
    <TooltipProvider>
      <PromptStashControl
        scopeKey="running"
        items={items}
        draft={{ source, holds: Boolean }}
        disabled={false}
        {...actions}
      />
    </TooltipProvider>,
  )
  const name = i18n.t('composer:stash.regionLabel', { count: items.length })
  fireEvent.click(screen.getByRole('button', { name }))
  await settle()
  return { source, actions }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe.each(['en', 'zh-CN'] as const)('Prompt stash menu (%s)', (locale) => {
  beforeEach(() => {
    seedStores()
    applyLanguage(locale)
  })

  it('distinguishes attachment-only drafts before restoring them', async () => {
    await openStash([
      entry('first', { attachments: [file('north.pdf')] }),
      entry('second', { attachments: [file('south.pdf')] }),
    ])
    for (const name of ['north.pdf', 'south.pdf']) {
      const button = screen.getByRole('button', { name: (label) => label.includes(name) })
      expect(button.textContent).toContain(name)
      expect(button.textContent).toContain(i18n.t('composer:stash.attachments', { count: 1 }))
      expect(button.title).toContain(name)
    }
  })

  it('names files, artifacts and page elements alongside a text draft', async () => {
    await openStash([
      entry('mixed', {
        text: 'Review these',
        attachments: [file('notes.pdf')],
        artifacts: [{ id: 'doc', title: 'Project brief', kind: 'document' }],
        browserAnnotations: [
          {
            id: 'save',
            url: 'https://example.org/',
            pageTitle: null,
            selector: '#save',
            tag: 'button',
            domId: 'save',
            role: null,
            accessibleName: 'Save changes',
            text: null,
            attributes: {},
            rect: { x: 0, y: 0, width: 40, height: 20 },
            viewport: { width: 320, height: 640 },
          },
        ],
      }),
    ])
    const button = screen.getByRole('button', { name: /Review these/ })
    expect(button.title).toContain('notes.pdf')
    expect(button.title).toContain('Project brief')
    expect(button.title).toContain('Save changes')
  })

  it('counts distinct mentions including computers and shows quotes separately', async () => {
    const { actions } = await openStash([
      entry('references', {
        text: [
          'Ask team@example.org about @README.md @README.md @issue-1',
          '[[session:s1]] [[session:s1]] [[model:m1]] [[host:h1]] [[host:h1]]',
          '[[quote:q1]] [[quote:q1]]',
        ].join(' '),
        mentions: [
          { pluginId: 'issues', source: 'tickets', item: '1', word: 'issue-1', name: 'Issue 1' },
        ],
        sessionMentions: [
          {
            kind: 'session',
            id: 's1',
            sessionId: 'review',
            hostId: null,
            projectPath: '/work/app',
            projectName: 'App',
            title: 'Review changes',
          },
        ],
        modelMentions: [
          {
            kind: 'model',
            id: 'm1',
            agentId: 'codex',
            agentName: 'Codex',
            harnessId: 'codex',
            modelId: 'test',
            modelName: 'Test model',
          },
        ],
        hostMentions: [
          { kind: 'host', id: 'h1', hostId: 'studio', name: 'Studio', platform: 'darwin' },
        ],
        quotes: [{ id: 'q1', text: 'Check before publishing' }],
      }),
    ])
    const row = screen.getByRole('listitem')
    expect(row.textContent).toContain('@Studio')
    expect(row.textContent).toContain('“Check before publishing”')
    // File, plugin, session, model and computer. Neither repeats nor email add a mention.
    for (const [name, count] of [
      [`${i18n.t('bots:sourceShort.mention')} · 5`, 5],
      [`${i18n.t('composer:chips.quotedText')} · 1`, 1],
    ] as const) {
      const badge = screen.getByRole('img', { name })
      expect(badge.textContent).toContain(String(count))
      expect(badge.title).toBe(name)
      expect(badge.closest('button')?.title).toContain(name)
    }
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled()
  })

  it('expands two similar prompts independently without swapping the current draft', async () => {
    const start = 'The same first line. '.repeat(10)
    const first = `${start}\nRead the report\nSend to A`
    const second = `${start}\nRead the report\nSend to B`
    const items = [entry('a', { text: first }), entry('b', { text: second })]
    const { source, actions } = await openStash(items, 'Keep editing')
    const [a, b] = screen.getAllByRole('button', { name: i18n.t('routines:routine.expandPrompt') })
    if (!a || !b) throw new Error('Missing expand actions')
    act(() => a.focus())
    fireEvent.click(a)
    expect(a.getAttribute('aria-expanded')).toBe('true')
    expect(b.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(a)
    fireEvent.click(b)
    const [rowA, rowB] = screen.getAllByRole('listitem')
    expect(rowA?.textContent).toContain(first)
    expect(rowB?.textContent).toContain(second)
    fireEvent.click(a)
    expect(rowA?.textContent).not.toContain(first)
    expect(rowB?.textContent).toContain(second)
    expect(items.map((item) => item.id)).toEqual(['a', 'b'])
    expect(source.text).toBe('Keep editing')
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled()
  })

  it('cancels clear on Escape before closing the menu and undoes a confirmed clear', async () => {
    const scopeKey = `clear-${locale}`
    const source = new BoxText('Keep editing')
    const texts = () => stashedPromptsForScope(scopeKey).map((item) => item.text)
    const saved = ['Second draft', 'First draft']
    for (const [at, text] of ['First draft', 'Second draft'].entries()) {
      stashPrompt(entry(text, { scopeKey, text }), at + 1)
    }

    function Menu() {
      const items = usePromptStashStore((s) => s.items)
      return (
        <TooltipProvider>
          <PromptStashControl
            scopeKey={scopeKey}
            items={filterStashedPromptsForScope(items, scopeKey)}
            draft={{ source, holds: Boolean }}
            disabled={false}
            onStash={vi.fn()}
            onRestore={vi.fn()}
            onRemove={vi.fn()}
            onClearAll={() => clearStashedPromptEntriesForScope(scopeKey)}
          />
        </TooltipProvider>
      )
    }

    const button = (name: string) => screen.getByRole('button', { name })
    const clear = () => button(i18n.t('composer:stash.clearAll'))
    const question = i18n.t('composer:stash.regionLabel', { count: saved.length })
    const undo = i18n.t('composer:stash.undoClear')
    const view = render(<Menu />)
    try {
      fireEvent.click(button(i18n.t('composer:stash.regionLabel', { count: saved.length })))
      await settle()
      fireEvent.click(clear())
      expect(texts()).toEqual(saved)
      expect(screen.getByText(question)).toBeTruthy()
      expect(screen.queryByRole('button', { name: undo })).toBeNull()

      act(() => clear().focus())
      fireEvent.keyDown(clear(), { key: 'Escape', code: 'Escape' })
      await settle()
      expect(screen.queryByText(question)).toBeNull()
      expect(screen.getAllByRole('listitem')).toHaveLength(saved.length)
      expect(texts()).toEqual(saved)
      fireEvent.keyDown(document.activeElement!, { key: 'Escape', code: 'Escape' })
      await settle()
      expect(screen.queryByRole('dialog')).toBeNull()
      fireEvent.click(button(question))
      await settle()

      fireEvent.click(clear())
      fireEvent.click(button(i18n.t('common:actions.cancel')))
      expect(screen.queryByText(question)).toBeNull()
      expect(texts()).toEqual(saved)

      fireEvent.click(clear())
      expect(screen.getByText(question)).toBeTruthy()
      fireEvent.click(clear())
      expect(texts()).toEqual([])
      expect(screen.queryAllByRole('listitem')).toHaveLength(0)
      fireEvent.click(button(undo))
      expect(texts()).toEqual(saved)
      expect(screen.getAllByRole('listitem')).toHaveLength(saved.length)
      expect(source.text).toBe('Keep editing')

      // An incoming draft must not silently join a clear that is awaiting confirmation.
      fireEvent.click(clear())
      act(() => {
        stashPrompt(entry('late', { scopeKey, text: 'Just arrived' }), 3)
      })
      expect(screen.queryByRole('button', { name: i18n.t('common:actions.cancel') })).toBeNull()
      fireEvent.click(clear())
      expect(texts()).toEqual(['Just arrived', ...saved])
    } finally {
      view.unmount()
      clearStashedPromptsForScope(scopeKey)
    }
  })

  it('offers clear confirmation alongside a separate undo for each removal', async () => {
    const scope = 'running'
    const items = () => stashedPromptsForScope(scope)
    const texts = () => items().map((item) => item.text)
    for (const [at, text] of ['D', 'C', 'B', 'A'].entries()) {
      stashPrompt(entry(text, { text }), at + 1)
    }
    const [a, b] = items()
    if (!a || !b) throw new Error('Missing saved drafts')
    removeStashedPromptEntry(scope, a.id)
    removeStashedPromptEntry(scope, b.id)
    const { actions } = await openStash(items())
    const undo = i18n.t('composer:stash.undoRemove')
    fireEvent.click(screen.getByRole('button', { name: i18n.t('composer:stash.clearAll') }))
    expect(actions.onClearAll).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: `${undo} #1` })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('composer:stash.clearAll') }))
    expect(actions.onClearAll).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: `${undo} #1` }))
    expect(texts()).toEqual(['A', 'C', 'D'])
    fireEvent.click(screen.getByRole('button', { name: undo }))
    expect(texts()).toEqual(['A', 'B', 'C', 'D'])
    clearStashedPromptsForScope(scope)
  })

  it('keeps undo reachable in a narrow composer with a draft after clearing the stash', async () => {
    const scopeKey = `narrow-${locale}`
    const items = () => stashedPromptsForScope(scopeKey)
    for (const [at, text] of ['C', 'B', 'A'].entries()) {
      stashPrompt(entry(text, { scopeKey, text }), at + 1)
    }
    const [a] = items()
    if (!a) throw new Error('Missing saved draft')
    removeStashedPromptEntry(scopeKey, a.id)
    clearStashedPromptEntriesForScope(scopeKey)
    expect(items()).toEqual([])

    const source = new BoxText('Keep editing')
    render(
      <TooltipProvider>
        <PromptStashControl
          scopeKey={scopeKey}
          items={items()}
          draft={{ source, holds: Boolean }}
          disabled={false}
          onStash={vi.fn()}
          onRestore={vi.fn()}
          onRemove={vi.fn()}
          onClearAll={vi.fn()}
        />
      </TooltipProvider>,
    )
    const trigger = screen.getByRole('button', { name: i18n.t('composer:stash.triggerBoxLabel') })
    // At 420px and below this selector hides the empty trigger next to Save.
    const hidden = '.ks-stash-trigger--save + .ks-stash-trigger:not([data-count])'
    expect(trigger.matches(hidden)).toBe(false)
    fireEvent.click(trigger)
    await settle()
    const undo = i18n.t('composer:stash.undoClear')
    fireEvent.click(screen.getByRole('button', { name: `${undo} #2` }))
    expect(items().map((item) => item.text)).toEqual(['B', 'C'])
    fireEvent.click(screen.getByRole('button', { name: i18n.t('composer:stash.undoRemove') }))
    expect(items().map((item) => item.text)).toEqual(['A', 'B', 'C'])
    expect(source.text).toBe('Keep editing')
    clearStashedPromptsForScope(scopeKey)
  })

  it('copies the focused draft in full without swapping, removing or closing it', async () => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const items = [
      entry('first', { text: 'Earlier draft' }),
      entry('second', {
        text: 'Next line\n[[quote:q]]',
        quotes: [{ id: 'q', text: 'Read this' }],
      }),
    ]
    const { source, actions } = await openStash(items, 'Keep editing')
    const first = screen.getByRole('button', { name: 'Earlier draft' })
    const second = screen.getByRole('button', { name: /Next line/ })
    act(() => first.focus())
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    const buttons = screen.getAllByRole('button', { name: i18n.t('composer:stash.copy') })
    expect(buttons.map((button) => button.tabIndex)).toEqual([-1, 0])
    const copy = buttons.at(1)
    if (copy === undefined) throw new Error('Missing copy button')
    act(() => copy.focus())
    fireEvent.click(copy)
    await settle()
    expect(write).toHaveBeenCalledExactlyOnceWith('Next line\n“Read this”')
    expect(screen.getByRole('button', { name: i18n.t('composer:stash.copied') })).toBe(copy)
    expect(document.activeElement).toBe(copy)
    expect(source.text).toBe('Keep editing')
    const previews = screen
      .getAllByRole('listitem')
      .map((row) => row.querySelector('.ks-stash-row__text')?.textContent)
    expect(previews).toEqual(['Earlier draft', 'Next line “Read this”'])
    expect(items.map((item) => item.id)).toEqual(['first', 'second'])
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled()
  })

  it('copies a localized summary for a draft with no text and leaves it stashed', async () => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const { source, actions } = await openStash([entry('only', { attachments: [file('a.pdf')] })])
    fireEvent.click(screen.getByRole('button', { name: i18n.t('composer:stash.copy') }))
    await settle()
    expect(write).toHaveBeenCalledExactlyOnceWith(
      i18n.t('composer:stash.attachments', { count: 1 }),
    )
    expect(source.text).toBe('')
    expect(actions.onRestore).not.toHaveBeenCalled()
    expect(actions.onRemove).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /a\.pdf/ })).toBeTruthy()
  })
})
