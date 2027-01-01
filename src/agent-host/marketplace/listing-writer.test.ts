import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  categoryPrompt,
  cleanCategory,
  cleanReadme,
  listingContext,
  readmePrompt,
} from './listing-writer'

const request = {
  task: 'category' as const,
  path: '/home/me/skill',
  name: 'pr-description',
  description: 'Write PR descriptions.',
  categories: ['development', 'documents'],
}

describe('cleanCategory', () => {
  it('keeps only a category of the list it was given', () => {
    const reply = ['```json', JSON.stringify({ category: 'development' }), '```'].join('\n')
    expect(cleanCategory(reply, request)).toEqual({ category: 'development', readme: null })
  })

  it('refuses a category outside the list, one that is no slug, and a reply that is not JSON', () => {
    expect(() => cleanCategory(JSON.stringify({ category: 'hacking' }), request)).toThrow()
    expect(() => cleanCategory(JSON.stringify({ category: 1 }), request)).toThrow()
    expect(() => cleanCategory('Sure! Here it is.', request)).toThrow()
  })
})

describe('cleanReadme', () => {
  it('takes the fenced Markdown and refuses an empty reply', () => {
    expect(cleanReadme('```markdown\n#### 它能做什么\n\n\n\n写描述。\n```').readme).toBe(
      '#### 它能做什么\n\n写描述。',
    )
    expect(() => cleanReadme('```markdown\n\n```')).toThrow()
  })
})

describe('listingContext', () => {
  let dir = ''
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  const workflow = (step: string) => `format: 2
name: Release notes
description: Review changes.
steps:
  - id: draft
    name: ${step}
    prompt: Draft the notes.
    next: done
`

  it.each(['yaml', 'yml'])('includes a single .%s workflow in both prompts', async (ext) => {
    dir = await mkdtemp(path.join(tmpdir(), 'kettu-listing-'))
    const file = path.join(dir, `notes.${ext}`)
    const step = `Review changes for ${ext}`
    await writeFile(file, workflow(step) + '# ' + 'x'.repeat(24576) + 'beyond')
    await writeFile(path.join(dir, 'README.md'), 'Unrelated sibling')
    const context = await listingContext(file)
    const category = categoryPrompt({ ...request, path: file }, context)
    const readme = readmePrompt({ ...request, task: 'readme', language: 'en', path: file }, context)
    for (const prompt of [category, readme]) {
      expect(prompt).toContain('<file name="workflow.yaml">')
      expect(prompt).toContain(step)
      expect(prompt).not.toContain('Unrelated sibling')
      expect(prompt).not.toContain('beyond')
      expect(prompt).not.toContain(file)
    }
  })

  it('keeps the folder allowlist even for a directory named like a workflow', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kettu-listing-'))
    for (const name of ['notes', 'notes.yaml']) {
      const folder = path.join(dir, name)
      await mkdir(folder)
      await writeFile(path.join(folder, 'workflow.yaml'), workflow('Prepare notes'))
      await writeFile(path.join(folder, 'README.md'), 'Included readme')
      await writeFile(path.join(folder, 'other.yml'), 'Unrelated file')
      const text = await listingContext(folder)
      expect(text).toContain('Included readme')
      expect(text).toContain('Prepare notes')
      expect(text).not.toContain('Unrelated file')
    }
  })

  it('ignores linked paths, empty files and unrelated single files', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kettu-listing-'))
    await writeFile(path.join(dir, 'workflow.yaml'), workflow('Linked step'))
    await symlink(path.join(dir, 'workflow.yaml'), path.join(dir, 'link.yml'))
    await symlink(dir, path.join(dir, 'linked-folder'), 'dir')
    await writeFile(path.join(dir, 'empty.yml'), '  \n')
    await writeFile(path.join(dir, 'config.yaml'), 'unrelated: data')
    await writeFile(path.join(dir, 'notes.txt'), workflow('Wrong extension'))
    for (const file of ['link.yml', 'linked-folder', 'empty.yml', 'config.yaml', 'notes.txt']) {
      expect(await listingContext(path.join(dir, file)), file).toBe('')
    }
  })

  it('caps a standalone workflow at the context budget', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kettu-listing-'))
    const file = path.join(dir, 'notes.YML')
    const source = workflow('Prepare notes') + '# ' + 'a'.repeat(25 * 1024) + 'tail'
    await writeFile(file, source)
    expect(await listingContext(file)).toBe(
      `<file name="workflow.yaml">\n${source.slice(0, 24 * 1024)}\n</file>`,
    )
  })

  it('reads the folder’s describing files and never follows a link out of it', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kettu-listing-'))
    const outside = path.join(dir, 'outside')
    await mkdir(path.join(dir, 'skill'))
    await writeFile(outside, 'secret')
    await writeFile(path.join(dir, 'skill', 'SKILL.md'), '---\nname: pr\n---\nWrite PRs.')
    await symlink(outside, path.join(dir, 'skill', 'README.md'))
    const text = await listingContext(path.join(dir, 'skill'))
    expect(text).toContain('<file name="SKILL.md">')
    expect(text).not.toContain('secret')
  })
})
