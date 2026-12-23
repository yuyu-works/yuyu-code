import { describe, expect, it } from 'vitest'
import { PageDraft } from './page-draft'

const refs = ['pm_1111111111111111', 'pm_2222222222222222', 'pm_3333333333333333']

describe('what a plugin page sends with an action', () => {
  it('sends only the fields of the form, dialog or composer the action belongs to', () => {
    const draft = new PageDraft()
    const values = { name: 'cat', key: 'typed in a dialog', refs, service: '' }
    expect(draft.send(values, {}).values).toEqual({})
    expect(draft.send(values, { fields: ['name'] }).values).toEqual({ name: 'cat' })
    expect(draft.send(values, { fields: ['refs', 'service'] }).values).toEqual({
      refs,
      service: '',
    })
  })

  it('sends the tab just picked, not the one shown before', () => {
    const draft = new PageDraft()
    draft.edit('view')
    const sent = draft.send(
      { view: 'all', name: 'cat' },
      { fields: ['view'], values: { view: 'liked' } },
    )
    expect(sent.values).toEqual({ view: 'liked' })
  })

  it('keeps what the user typed while the action ran', () => {
    const draft = new PageDraft()
    draft.edit('prompt')
    draft.edit('name')
    const sent = draft.send({ prompt: 'a cat', name: 'x' }, { fields: ['prompt', 'name'] })
    draft.edit('prompt')
    sent.settle()
    expect(
      draft.merge({ prompt: 'a cat on a sofa', name: 'x' }, { prompt: '', name: 'y' }),
    ).toEqual({ prompt: 'a cat on a sofa', name: 'y' })
  })

  it('keeps a later edit even if it has the submitted value again', () => {
    const draft = new PageDraft()
    draft.edit('name')
    draft.edit('note')
    const current = { name: 'first', note: 'unsent' }
    const sent = draft.send(current, { fields: ['name'] })
    draft.edit('name')
    sent.settle()
    expect(draft.merge(current, { name: '', note: '' })).toEqual(current)
  })

  it('sends the images in the order the user gave them, with those chosen since at the end', () => {
    const [first, second, third] = refs
    const draft = new PageDraft()
    draft.merge({}, { refs: [first!, second!, third!] })
    draft.edit('refs')
    // The third is taken off, and the first ends before the page is read again.
    const read = draft.merge({ refs: [second!, first!] }, { refs: [second!, third!, 'pm_new'] })
    expect(draft.send(read, { fields: ['refs'] }).values).toEqual({ refs: [second, 'pm_new'] })
    expect(draft.merge(read, { refs: ['pm_newer', second!, third!, 'pm_new'] })).toEqual({
      refs: [second, 'pm_new', 'pm_newer'],
    })
  })

  it('keeps a half-written prompt while another tab is shown, and no other field', () => {
    const draft = new PageDraft()
    draft.edit('prompt')
    draft.edit('name')
    const prompts = new Set(['prompt'])
    const typed = { tab: 'create', prompt: 'a cat', name: 'unsent' }
    const away = draft.merge(typed, { tab: 'services' }, prompts)
    expect(draft.merge(away, { tab: 'create', prompt: '', name: '' }, prompts)).toEqual({
      tab: 'create',
      prompt: 'a cat',
      name: '',
    })
  })

  it('forgets what was typed into a dialog the user closed', () => {
    const draft = new PageDraft()
    draft.edit('key')
    draft.discard(['key'])
    expect(draft.merge({ key: 'sk-typed' }, { key: '' })).toEqual({ key: '' })
  })
})
