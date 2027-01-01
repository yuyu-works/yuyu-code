import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { IMAGE_BYTES } from '@shared/attachments'
import { afterEach, describe, expect, it } from 'vitest'
import {
  Attachments,
  blockBytes,
  materializeStepAttachment,
  parseAttachmentsFile,
  readMaterializedAttachmentText,
  resolvePath,
  sendAttachment,
  toArrayBuffer,
} from './attachments'
import { promptContent as claudePromptContent } from './claude/connection'
import { promptParts as clinePromptParts } from './cline/connection'
import { userInputs as codexUserInputs } from './codex/connection'
import { promptContent as dshPromptContent } from './dsh/connection'
import { promptInput as openCodePromptInput } from './opencode/connection'
import { promptMessage as piPromptMessage } from './pi/connection'
import { parseReplayedText } from './replayed-content'
import { corruptName } from './storage'
import { tempFolder } from './testing/temp'

describe('Attachments.addFolder', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeStore() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'kettu-attachments-'))
    dirs.push(root)
    const store = new Attachments({
      userDataPath: path.join(root, 'user-data'),
      log: () => {},
    })
    await store.load()
    return { root, store }
  }

  it('attaches a readable outside folder temporarily, canonicalizes it, and sends a resource_link', async () => {
    const { root, store } = await makeStore()
    const outside = path.join(root, 'shared-datasets', 'exp-01')
    await mkdir(outside, { recursive: true })
    const nonCanonical = path.join(root, 'shared-datasets', 'exp-01', '..', 'exp-01')

    const attachment = await store.addFolder(nonCanonical, process.platform)
    expect(attachment.type).toBe('folder')
    expect(attachment.name).toBe('exp-01')
    expect(attachment.size).toBeNull()
    expect(attachment.mimeType).toBeNull()
    expect(attachment.uri).toMatch(/^file:\/\/.*\/exp-01\/$/)
    expect(attachment.sent).toBeNull()

    const record = store.get(attachment.id)
    expect(record.path).toBe((await store.resolve(record)).real)

    const sent = await sendAttachment(store, record, null)
    expect(sent.block).toEqual({
      type: 'resource_link',
      uri: attachment.uri,
      name: 'exp-01',
    })
    expect(sent.changes).toEqual({
      uri: attachment.uri,
      sent: 'linked',
      size: null,
      blob: null,
    })

    // Releasing the draft record drops it without affecting any project storage.
    await store.release([attachment.id])
    expect(() => store.get(attachment.id)).toThrow()
    await store.flush()
  })

  it('resolves symlinked directories to their canonical target', async () => {
    const { root, store } = await makeStore()
    const target = path.join(root, 'real-data')
    const link = path.join(root, 'data-link')
    await mkdir(target, { recursive: true })
    await symlink(target, link)

    const attachment = await store.addFolder(link, process.platform)
    expect(attachment.type).toBe('folder')
    expect(attachment.name).toBe('real-data')
    expect(attachment.uri).toMatch(/\/real-data\/$/)
    await store.flush()
  })

  it('rejects relative paths, NUL bytes, missing folders, and regular files', async () => {
    const { root, store } = await makeStore()
    const file = path.join(root, 'notes.txt')
    await writeFile(file, 'hello')

    await expect(store.addFolder('relative/dir', process.platform)).rejects.toMatchObject({
      code: 'invalid_params',
    })
    await expect(
      store.addFolder(path.join(root, 'bad\0dir'), process.platform),
    ).rejects.toMatchObject({ code: 'invalid_params' })
    await expect(
      store.addFolder(path.join(root, 'does-not-exist'), process.platform),
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(store.addFolder(file, process.platform)).rejects.toMatchObject({
      code: 'invalid_params',
    })
    await store.flush()
  })

  it('surfaces permission errors as restricted when stat or opendir fails with EACCES/EPERM', async () => {
    const { root, store } = await makeStore()
    const protectedDir = path.join(root, 'restricted')
    await mkdir(protectedDir, { recursive: true })

    for (const errCode of ['EACCES', 'EPERM'] as const) {
      const denied = Object.assign(new Error(`${errCode}: permission denied`), { code: errCode })
      await expect(
        store.addFolder(protectedDir, process.platform, {
          opendir: async () => {
            throw denied
          },
        }),
      ).rejects.toMatchObject({ code: 'restricted' })

      await expect(
        store.addFolder(protectedDir, process.platform, {
          realpath: async () => {
            throw denied
          },
        }),
      ).rejects.toMatchObject({ code: 'restricted' })

      await expect(
        resolvePath(protectedDir, 'folder', 'restricted', {
          opendir: async () => {
            throw denied
          },
        }),
      ).rejects.toMatchObject({ code: 'restricted' })
    }
    await store.flush()
  })

  it('sends audio as inline audio blocks and PDF/video as embedded blob resources when supported, falling back to links otherwise', async () => {
    const { store } = await makeStore()
    const audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00])
    const pdfBytes = new Uint8Array(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n'))
    const videoBytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])

    const audio = await store.add(
      {
        bytes: audioBytes.buffer.slice(0),
        mimeType: 'audio/wav',
        name: 'note.wav',
      },
      null,
    )
    const pdf = await store.add(
      {
        bytes: pdfBytes.buffer.slice(0),
        mimeType: 'application/pdf',
        name: 'spec.pdf',
      },
      null,
    )
    const video = await store.add(
      {
        bytes: videoBytes.buffer.slice(0),
        mimeType: 'video/mp4',
        name: 'clip.mp4',
      },
      null,
    )

    const agyPrompt = { image: true, audio: true, embeddedContext: true, embeddedMedia: true }
    const sentAudio = await sendAttachment(store, store.get(audio.id), agyPrompt)
    expect(sentAudio.block).toMatchObject({
      type: 'audio',
      mimeType: 'audio/wav',
      data: Buffer.from(audioBytes).toString('base64'),
    })
    expect(sentAudio.changes.sent).toBe('embedded')
    expect(blockBytes(sentAudio.block)).toBe(Buffer.from(audioBytes).toString('base64').length)

    const sentPdf = await sendAttachment(store, store.get(pdf.id), agyPrompt)
    expect(sentPdf.block).toMatchObject({
      type: 'resource',
      resource: {
        mimeType: 'application/pdf',
        blob: Buffer.from(pdfBytes).toString('base64'),
      },
    })
    expect(sentPdf.changes.sent).toBe('embedded')
    expect(blockBytes(sentPdf.block)).toBe(Buffer.from(pdfBytes).toString('base64').length)

    const sentVideo = await sendAttachment(store, store.get(video.id), agyPrompt)
    expect(sentVideo.block).toMatchObject({
      type: 'resource',
      resource: {
        mimeType: 'video/mp4',
        blob: Buffer.from(videoBytes).toString('base64'),
      },
    })

    // Agents without audio/embeddedMedia still get safe resource_links.
    const textOnlyPrompt = { image: true, audio: false, embeddedContext: true }
    expect((await sendAttachment(store, store.get(audio.id), textOnlyPrompt)).block.type).toBe(
      'resource_link',
    )
    expect((await sendAttachment(store, store.get(pdf.id), textOnlyPrompt)).block.type).toBe(
      'resource_link',
    )

    // Budget exhaustion gracefully falls back to a resource_link instead of overflowing PROMPT_BYTES.
    const overBudget = await sendAttachment(store, store.get(pdf.id), agyPrompt, {
      remainingPromptBytes: 4,
    })
    expect(overBudget.block.type).toBe('resource_link')
    expect(overBudget.changes.sent).toBe('linked')

    await store.flush()
  })
})

describe('Attachments.addFile', () => {
  const dirs: string[] = []
  // Minimal 1x1 transparent PNG signature + payload so modelImageType recognizes it.
  const PNG_BYTES = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ])

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeStore() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'kettu-attachments-file-'))
    dirs.push(root)
    const store = new Attachments({
      userDataPath: path.join(root, 'user-data'),
      log: () => {},
    })
    await store.load()
    return { root, store }
  }

  const embed = { image: false, audio: false, embeddedContext: true }

  it('keeps distinct upload names for identical embedded text', async () => {
    const { store } = await makeStore()
    const text = 'same notes\r\n'
    const bytes = new TextEncoder().encode(text).buffer
    const names = ['first.txt', 'second.txt']
    const uploads = []
    for (const name of names) {
      const added = await store.add({ bytes, name, mimeType: 'text/plain' }, null)
      expect(added).toMatchObject({ type: 'text', name })
      uploads.push(await sendAttachment(store, store.get(added.id), embed))
    }
    await store.flush()
    const uri = uploads[0]!.changes.uri!
    expect(uri).toMatch(/\/[a-f0-9]{64}\.txt$/)
    expect(uploads[1]!.changes).toEqual(uploads[0]!.changes)
    expect(await readFile(fileURLToPath(uri), 'utf8')).toBe(text)
    const blocks = uploads.map(({ block }) => block)
    const context = `\n<context ref="${uri}">\n${text}\n</context>`
    const links = names.map((name) => `[@${name}](${uri})`)
    expect(codexUserInputs(blocks)).toMatchObject(links.map((link) => ({ text: link + context })))
    expect(claudePromptContent(blocks)).toMatchObject(
      links.flatMap((link) => [{ text: link }, { text: context }]),
    )
    expect(piPromptMessage(blocks).message).toBe(links.map((link) => link + context).join('\n'))
    expect((await openCodePromptInput(blocks)).files.map((file) => file.name)).toEqual(names)
  })

  it('uses only a safe label for same-name uploads with different bytes', async () => {
    const { store } = await makeStore()
    const name = 'C:/private\\dir\\案内 & café (1) #50%]\n"<tag>\u202e.md'
    const label = '案内 & café (1) #50%____tag__.md'
    const mimeType = 'text/markdown'
    const copies = new Set<string>()
    for (const text of ['one\n', '二\r\n']) {
      const bytes = new TextEncoder().encode(text).buffer
      const added = await store.add({ bytes, name, mimeType }, null)
      const { block, changes, blob } = await sendAttachment(store, store.get(added.id), embed)
      const uri = changes.uri!
      copies.add(uri)
      expect(blockBytes(block)).toBe(bytes.byteLength)
      expect(blob?.data).toEqual(new Uint8Array(bytes))
      expect(block).toMatchObject({ type: 'resource', resource: { text, mimeType } })
      if (block.type !== 'resource') throw new Error('Expected embedded text')
      expect(fileURLToPath(block.resource.uri)).toBe(fileURLToPath(uri))
      expect(decodeURIComponent(block.resource.uri.split('/').pop()!)).toBe(label)
      expect(dshPromptContent([block])).toEqual([
        {
          type: 'text',
          text: `<file path="${fileURLToPath(uri)}" name="${label.replace('&', '&amp;')}">\n${text}\n</file>`,
        },
      ])
      const [input] = codexUserInputs([block])
      if (input?.type !== 'text') throw new Error('Expected a text input')
      expect(input.text).toBe(`[@${label}](${uri})\n<context ref="${uri}">\n${text}\n</context>`)
      expect(parseReplayedText(input.text, 'turn', [], { patches: [], effects: [] })).toMatchObject(
        [{ ref: { attachment: { name: label, uri, sent: 'embedded' } } }],
      )
    }
    expect(copies.size).toBe(2)
    await store.flush()
  })

  it('keeps percent escapes in an upload name literal on replay', async () => {
    const { store } = await makeStore()
    const name = 'report%0A%2F%5D.txt'
    const bytes = new TextEncoder().encode('test').buffer
    const added = await store.add({ bytes, name, mimeType: 'text/plain' }, null)
    const { block, changes } = await sendAttachment(store, store.get(added.id), embed)
    await store.flush()
    const { message } = piPromptMessage([block])
    expect(parseReplayedText(message, 'turn', [], { patches: [], effects: [] })).toMatchObject([
      { ref: { attachment: { name, uri: changes.uri, sent: 'embedded' } } },
    ])
  })

  it('leaves generated paste labels and inline text alone', async () => {
    const { store } = await makeStore()
    const text = 'just text'
    const bytes = new TextEncoder().encode(text).buffer
    const mimeType = 'text/plain'
    for (const name of ['Pasted text 1', '粘贴的文本 2', '..', '']) {
      const added = await store.add({ bytes, name, mimeType }, null)
      const { block, changes } = await sendAttachment(store, store.get(added.id), embed)
      expect(block).toEqual({ type: 'resource', resource: { uri: changes.uri, text, mimeType } })
    }
    const file = await store.add({ bytes, name: 'Pasted text 1.txt', mimeType }, null)
    const upload = await sendAttachment(store, store.get(file.id), embed)
    expect(piPromptMessage([upload.block]).message).toContain('[@Pasted text 1.txt]')
    const inline = await sendAttachment(store, store.get(file.id), null)
    expect(inline.block).toEqual({ type: 'text', text })
    expect(inline.changes).toMatchObject({ uri: null, sent: 'inline' })
    await store.flush()
  })

  it.each([
    ['voice.opus', null, 'audio/ogg'],
    ['voice.oga', null, 'audio/ogg'],
    ['voice.weba', null, 'audio/webm'],
    ['VOICE.OPUS', null, 'audio/ogg'],
    ['voice.ogg', null, 'audio/ogg'],
    ['voice.bin', 'audio/opus', 'audio/opus'],
    ['voice.bin', 'audio/ogg; codecs=opus', 'audio/ogg'],
    ['voice.bin', 'audio/webm;codecs=opus', 'audio/webm'],
    ['voice.bin', 'audio/x-m4a', 'audio/mp4'],
    ['voice.bin', 'audio/x-wav', 'audio/wav'],
  ])('sends %s (%s) as audio only when supported', async (name, mime, mimeType) => {
    const { root, store } = await makeStore()
    const file = path.join(root, name)
    const bytes = new ArrayBuffer(name === 'VOICE.OPUS' ? 2 * 1024 * 1024 : 32)
    if (!mime) await writeFile(file, new Uint8Array(bytes))
    const { id } = mime
      ? await store.add({ name, bytes, mimeType: mime }, null)
      : await store.addPath(file, 'file', null)
    const prompt = { image: false, audio: true, embeddedContext: true }
    const sent = await sendAttachment(store, store.get(id), prompt)
    const linked = await sendAttachment(store, store.get(id), { ...prompt, audio: false })
    await store.flush()
    expect(sent.block).toMatchObject({ type: 'audio', mimeType })
    expect(linked.block).toMatchObject({ type: 'resource_link', mimeType: mime ?? mimeType })
  })

  it('attaches a readable outside text file, canonicalizes its path, embeds when supported, and releases cleanly', async () => {
    const { root, store } = await makeStore()
    const folder = path.join(root, 'outside-docs')
    await mkdir(folder, { recursive: true })
    const file = path.join(folder, 'notes.md')
    await writeFile(file, '# Remote Notes\nhello world\n', 'utf8')
    const nonCanonical = path.join(root, 'outside-docs', '..', 'outside-docs', 'notes.md')

    const attachment = await store.addFile(nonCanonical, process.platform, null)
    expect(attachment.type).toBe('file')
    expect(attachment.name).toBe('notes.md')
    expect(attachment.mimeType).toBe('text/markdown')
    expect(attachment.size).toBe(Buffer.byteLength('# Remote Notes\nhello world\n', 'utf8'))
    expect(attachment.uri).toMatch(/^file:\/\/.*\/outside-docs\/notes\.md$/)
    expect(attachment.thumb).toBeNull()
    expect(attachment.sent).toBeNull()

    const record = store.get(attachment.id)
    expect(record.hash).toBeNull()
    expect(record.path).toBe((await store.resolve(record)).real)

    const embedded = await sendAttachment(store, record, {
      image: false,
      audio: false,
      embeddedContext: true,
    })
    expect(embedded.block).toEqual({
      type: 'resource',
      resource: {
        uri: attachment.uri,
        mimeType: 'text/markdown',
        text: '# Remote Notes\nhello world\n',
      },
    })
    expect(embedded.changes.sent).toBe('embedded')

    const linked = await sendAttachment(store, record, null)
    expect(linked.block).toEqual({
      type: 'resource_link',
      uri: attachment.uri,
      name: 'notes.md',
      mimeType: 'text/markdown',
      size: attachment.size,
    })
    expect(linked.changes.sent).toBe('linked')

    await store.release([attachment.id])
    expect(() => store.get(attachment.id)).toThrow()
    await store.flush()
  })

  it('attaches large files without reading their contents into memory and sends a resource_link', async () => {
    const { root, store } = await makeStore()
    const bigLog = path.join(root, 'server.log')
    const payload = 'x'.repeat(300 * 1024)
    await writeFile(bigLog, payload, 'utf8')

    let readCalled = false
    const attachment = await store.addFile(bigLog, process.platform, null, {
      readFile: async () => {
        readCalled = true
        return Buffer.from(payload)
      },
    })
    expect(readCalled).toBe(false)
    expect(attachment.type).toBe('file')
    expect(attachment.name).toBe('server.log')
    expect(attachment.mimeType).toBe('text/plain')
    expect(attachment.size).toBe(payload.length)

    const sent = await sendAttachment(store, store.get(attachment.id), {
      image: true,
      audio: false,
      embeddedContext: true,
    })
    expect(sent.block).toEqual({
      type: 'resource_link',
      uri: attachment.uri,
      name: 'server.log',
      mimeType: 'text/plain',
      size: payload.length,
    })
    expect(sent.changes.sent).toBe('linked')
    await store.flush()
  })

  it('attaches model images through the existing saved-bytes and thumbnail update pipeline', async () => {
    const { root, store } = await makeStore()
    const imgPath = path.join(root, 'screenshot.png')
    await writeFile(imgPath, PNG_BYTES)

    const initial = await store.addFile(imgPath, process.platform, null)
    expect(initial.type).toBe('image')
    expect(initial.name).toBe('screenshot.png')
    expect(initial.mimeType).toBe('image/png')
    expect(initial.size).toBe(PNG_BYTES.byteLength)
    expect(initial.uri).toMatch(/^file:\/\/.*\/screenshot\.png$/)
    expect(initial.thumb).toBeNull()

    // Renderer reads the saved bytes to build a thumbnail and hands it back via attachments.update.
    const readBack = await store.read(initial.id)
    expect(readBack.mimeType).toBe('image/png')
    expect(Buffer.from(readBack.bytes)).toEqual(PNG_BYTES)

    const thumb = 'data:image/webp;base64,AAAA'
    const updated = await store.update(initial.id, thumb, null)
    expect(updated.thumb).toBe(thumb)
    expect(updated.uri).toBe(initial.uri)

    const sentImage = await sendAttachment(store, store.get(initial.id), {
      image: true,
      audio: false,
      embeddedContext: true,
    })
    expect(sentImage.block).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: PNG_BYTES.toString('base64'),
      uri: initial.uri,
    })
    expect(sentImage.changes.sent).toBe('image')

    // Non-image agents receive a link pointing to the original remote file URI.
    const sentLink = await sendAttachment(store, store.get(initial.id), {
      image: false,
      audio: false,
      embeddedContext: true,
    })
    expect(sentLink.block).toMatchObject({
      type: 'resource_link',
      uri: initial.uri,
      name: 'screenshot.png',
      mimeType: 'image/png',
    })
    await store.flush()
  })

  it.each([
    ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff])],
    ['image/webp', Buffer.from('RIFF....WEBP')],
    ['image/gif', makeGifBuffer(1)],
  ] as const)('sends uploaded %s bytes with their actual type', async (mimeType, data) => {
    const { store } = await makeStore()
    const source = { name: 'photo.png', mimeType: 'image/png', bytes: toArrayBuffer(data) }
    const added = await store.add(source, null)
    expect(added.mimeType).toBe(mimeType)
    const sent = await sendAttachment(store, store.get(added.id), {
      image: true,
      audio: false,
      embeddedContext: true,
    })
    expect(sent.block).toMatchObject({ type: 'image', mimeType, data: data.toString('base64') })
    expect(sent.blob?.mime).toBe(mimeType)
    await store.flush()
  })

  it('keeps unrecognized uploads out of image blocks and rejects invalid scaled bytes', async () => {
    const { store } = await makeStore()
    const fake = { name: 'a.png', mimeType: 'image/png', bytes: toArrayBuffer(Buffer.from('text')) }
    expect((await store.add(fake, null)).type).toBe('file')
    const image = await store.add({ ...fake, bytes: toArrayBuffer(PNG_BYTES) }, null)
    await expect(store.update(image.id, null, fake)).rejects.toThrow()
    const scaled = { ...fake, bytes: toArrayBuffer(Buffer.from('RIFF....WEBP')) }
    expect((await store.update(image.id, null, scaled)).mimeType).toBe('image/webp')
    await store.flush()
  })

  it('resolves symlinked files to their canonical target and falls back to file for mismatched image extensions', async () => {
    const { root, store } = await makeStore()
    const realFile = path.join(root, 'real-report.txt')
    const linkFile = path.join(root, 'report-link.txt')
    await writeFile(realFile, 'report body', 'utf8')
    await symlink(realFile, linkFile)

    const linked = await store.addFile(linkFile, process.platform, null)
    expect(linked.type).toBe('file')
    expect(linked.name).toBe('real-report.txt')
    expect(linked.uri).toMatch(/\/real-report\.txt$/)

    // A .png extension whose bytes are plain text does not get misclassified as an image.
    const fakePng = path.join(root, 'not-really.png')
    await writeFile(fakePng, 'plain text content', 'utf8')
    const nonImage = await store.addFile(fakePng, process.platform, 'data:image/webp;base64,AAAA')
    expect(nonImage.type).toBe('file')
    expect(nonImage.mimeType).toBe('text/plain')
    expect(nonImage.thumb).toBeNull()
    await store.flush()
  })

  it('rejects relative paths, NUL bytes, missing files, broken symlinks, directories, and non-regular files', async () => {
    const { root, store } = await makeStore()
    const subdir = path.join(root, 'folder')
    const dirLink = path.join(root, 'folder-link')
    const brokenLink = path.join(root, 'broken-link')
    const regular = path.join(root, 'ok.txt')
    await mkdir(subdir, { recursive: true })
    await symlink(subdir, dirLink)
    await symlink(path.join(root, 'never-existed'), brokenLink)
    await writeFile(regular, 'ok', 'utf8')

    await expect(store.addFile('relative/notes.txt', process.platform, null)).rejects.toMatchObject(
      { code: 'invalid_params' },
    )
    await expect(
      store.addFile(path.join(root, 'bad\0file.txt'), process.platform, null),
    ).rejects.toMatchObject({ code: 'invalid_params' })
    await expect(
      store.addFile(path.join(root, 'missing.txt'), process.platform, null),
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(store.addFile(brokenLink, process.platform, null)).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(store.addFile(subdir, process.platform, null)).rejects.toMatchObject({
      code: 'invalid_params',
    })
    await expect(store.addFile(dirLink, process.platform, null)).rejects.toMatchObject({
      code: 'invalid_params',
    })
    await expect(
      store.addFile(regular, process.platform, null, {
        stat: async () => ({ isDirectory: () => false, isFile: () => false, size: 0 }),
      }),
    ).rejects.toMatchObject({ code: 'invalid_params' })
    await store.flush()
  })

  it('surfaces permission errors as restricted when realpath, stat, open, or readFile fails with EACCES/EPERM', async () => {
    const { root, store } = await makeStore()
    const file = path.join(root, 'secret.txt')
    await writeFile(file, 'top secret', 'utf8')

    for (const errCode of ['EACCES', 'EPERM'] as const) {
      const denied = Object.assign(new Error(`${errCode}: permission denied`), { code: errCode })
      await expect(
        store.addFile(file, process.platform, null, {
          realpath: async () => {
            throw denied
          },
        }),
      ).rejects.toMatchObject({ code: 'restricted' })

      await expect(
        store.addFile(file, process.platform, null, {
          stat: async () => {
            throw denied
          },
        }),
      ).rejects.toMatchObject({ code: 'restricted' })

      await expect(
        store.addFile(file, process.platform, null, {
          open: async () => {
            throw denied
          },
        }),
      ).rejects.toMatchObject({ code: 'restricted' })

      await expect(
        store.addFile(file, process.platform, null, {
          readFile: async () => {
            throw denied
          },
        }),
      ).rejects.toMatchObject({ code: 'restricted' })
    }
    await store.flush()
  })

  it('preserves newly added bytes when a duplicate record is released concurrently', async () => {
    const { root, store } = await makeStore()
    const pastedText = 'normal pasted text\n'.repeat(1000)
    const textBytes = new TextEncoder().encode(pastedText).buffer
    const textSource = { name: 'Pasted text 1', mimeType: 'text/plain', bytes: textBytes }

    // Repeatedly race adding identical pasted text against removing the older duplicate record.
    for (let i = 0; i < 50; i++) {
      const old = await store.add(textSource, null)
      store.held([old.id])
      const [fresh] = await Promise.all([
        store.add({ ...textSource, name: 'Pasted text 2' }, null),
        store.remove(old.id),
      ])
      store.held([fresh.id])
      expect(store.get(fresh.id)).toBeDefined()
      const readBack = await store.read(fresh.id)
      expect(Buffer.from(readBack.bytes).toString('utf8')).toBe(pastedText)
      await store.release([fresh.id])
    }

    // Same protection applies to image byte uploads, file-backed images, and scaled updates.
    const pngSource = {
      name: 'shot.png',
      mimeType: 'image/png',
      bytes: PNG_BYTES.buffer.slice(
        PNG_BYTES.byteOffset,
        PNG_BYTES.byteOffset + PNG_BYTES.byteLength,
      ),
    }
    for (let i = 0; i < 20; i++) {
      const old = await store.add(pngSource, null)
      const [fresh] = await Promise.all([
        store.add({ ...pngSource, name: 'shot-2.png' }, null),
        store.remove(old.id),
      ])
      const readBack = await store.read(fresh.id)
      expect(Buffer.from(readBack.bytes)).toEqual(PNG_BYTES)
      await store.release([fresh.id])
    }

    const imgFile = path.join(root, 'dup.png')
    await writeFile(imgFile, PNG_BYTES)
    const oldFileImg = await store.addFile(imgFile, process.platform, null)
    const [freshFileImg] = await Promise.all([
      store.addFile(imgFile, process.platform, null),
      store.remove(oldFileImg.id),
    ])
    expect(Buffer.from((await store.read(freshFileImg.id)).bytes)).toEqual(PNG_BYTES)
    await store.release([freshFileImg.id])

    const otherPng = Buffer.concat([PNG_BYTES, Buffer.from([1, 2, 3, 4])])
    const otherSource = {
      name: 'other.png',
      mimeType: 'image/png',
      bytes: otherPng.buffer.slice(otherPng.byteOffset, otherPng.byteOffset + otherPng.byteLength),
    }
    for (let i = 0; i < 10; i++) {
      const dup = await store.add(pngSource, null)
      const target = await store.add(otherSource, null)
      await Promise.all([
        store.update(target.id, null, { bytes: pngSource.bytes, mimeType: 'image/png' }),
        store.remove(dup.id),
      ])
      expect(Buffer.from((await store.read(target.id)).bytes)).toEqual(PNG_BYTES)
      await store.release([target.id])
    }

    // Once all records are released, no stale content-addressed byte files remain on disk.
    const remaining = (await readdir(path.join(root, 'user-data', 'attachments'))).filter(
      (entry) => entry !== 'sent',
    )
    expect(remaining).toEqual([])
    await store.flush()
  })

  it('#7074: materializeStepAttachment writes durable readable sent copies and enforces security boundaries', async () => {
    const { root, store } = await makeStore()
    const marker = 'KETTU_7074_UNIQUE_TEXT_MARKER'
    const encoded = new TextEncoder().encode(marker)
    const uploaded = await store.add(
      {
        name: 'brief.txt',
        mimeType: 'text/plain',
        bytes: encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength),
      },
      null,
    )

    const materialized = await materializeStepAttachment(store, uploaded.id)
    expect(materialized.path.startsWith(store.sentFolder)).toBe(true)
    expect(materialized.path.endsWith('.txt')).toBe(true)
    expect(materialized.mimeType).toBe('text/plain')

    // Durable sent copy remains readable even after the temporary draft record is released.
    await store.release([uploaded.id])
    expect(() => store.get(uploaded.id)).toThrow()
    expect(await readFile(materialized.path, 'utf8')).toBe(marker)

    // Remote text reader reads bounded UTF-8 text from sentFolder only.
    expect(
      await readMaterializedAttachmentText(
        store,
        { attachmentId: uploaded.id, path: materialized.path },
        1024,
      ),
    ).toBe(marker)
    expect(
      await readMaterializedAttachmentText(
        store,
        { attachmentId: uploaded.id, path: materialized.path },
        4,
      ),
    ).toBeNull()
    expect(
      await readMaterializedAttachmentText(store, { path: materialized.path }, 1024),
    ).toBeNull()

    // Rejects arbitrary files outside sentFolder and symlinks escaping sentFolder.
    const outsideFile = path.join(root, 'outside-secret.txt')
    await writeFile(outsideFile, 'TOP_SECRET')
    expect(
      await readMaterializedAttachmentText(
        store,
        { attachmentId: uploaded.id, path: outsideFile },
        1024,
      ),
    ).toBeNull()
    const escapingLink = path.join(store.sentFolder, 'escape.txt')
    await symlink(outsideFile, escapingLink)
    expect(
      await readMaterializedAttachmentText(
        store,
        { attachmentId: uploaded.id, path: escapingLink },
        1024,
      ),
    ).toBeNull()

    // Rejects unknown/released attachmentId and folder attachments.
    await expect(materializeStepAttachment(store, uploaded.id)).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(materializeStepAttachment(store, 'unknown-id')).rejects.toMatchObject({
      code: 'not_found',
    })
    const folderDir = path.join(root, 'folder-att')
    await mkdir(folderDir, { recursive: true })
    const folderAtt = await store.addFolder(folderDir, process.platform)
    await expect(materializeStepAttachment(store, folderAtt.id)).rejects.toMatchObject({
      code: 'invalid_params',
    })

    // Rejects binary content in readMaterializedAttachmentText while still materializing cleanly.
    const binBytes = Uint8Array.from([0, 1, 2, 3, 255])
    const uploadedBin = await store.add(
      {
        name: 'data.bin',
        mimeType: 'application/octet-stream',
        bytes: binBytes.buffer.slice(
          binBytes.byteOffset,
          binBytes.byteOffset + binBytes.byteLength,
        ),
      },
      null,
    )
    const materializedBin = await materializeStepAttachment(store, uploadedBin.id)
    expect(await readFile(materializedBin.path)).toEqual(Buffer.from(binBytes))
    expect(
      await readMaterializedAttachmentText(
        store,
        { attachmentId: uploadedBin.id, path: materializedBin.path },
        1024,
      ),
    ).toBeNull()
    await store.flush()
  })
})

function makeGifBuffer(frameCount: number, commentPadBytes = 0): Buffer {
  const bytes: number[] = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x02, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00,
  ]
  for (let i = 0; i < frameCount; i++) {
    bytes.push(
      0x21,
      0xf9,
      0x04,
      0x00,
      0x0a,
      0x00,
      0x00,
      0x00,
      0x2c,
      0x00,
      0x00,
      0x00,
      0x00,
      0x02,
      0x00,
      0x02,
      0x00,
      0x00,
      0x02,
      0x02,
      0x4c,
      0x01,
      0x00,
    )
  }
  if (commentPadBytes > 0) {
    bytes.push(0x21, 0xfe)
    let remaining = commentPadBytes
    while (remaining > 0) {
      const chunk = Math.min(255, remaining)
      bytes.push(chunk)
      for (let i = 0; i < chunk; i++) bytes.push(0x41)
      remaining -= chunk
    }
    bytes.push(0x00)
  }
  bytes.push(0x3b)
  return Buffer.from(bytes)
}

describe('Attachments.dropOld', () => {
  const DAY_MS = 24 * 60 * 60 * 1000

  /** The drafts of a data folder at a start: two of 31 days ago and one of 29. */
  async function atStart(change?: (list: string) => Promise<unknown>) {
    const root = await tempFolder('yuyu-attachments-')
    let days = 0
    const options = { userDataPath: root, log: () => {}, now: () => days * DAY_MS }
    const before = new Attachments(options)
    await before.load()
    const add = async (name: string): Promise<string> => {
      const bytes = toArrayBuffer(Buffer.from(name))
      return (await before.add({ bytes, mimeType: 'application/pdf', name }, null)).id
    }
    const ids = { draft: await add('draft'), queued: await add('queued') }
    days = 2
    await add('recent')
    await before.flush()
    await change?.(path.join(root, 'state', 'attachments.json'))
    days = 31
    const store = new Attachments(options)
    await store.load()
    return {
      ids,
      store,
      /** What the saved bytes there are hold. */
      saved: async (): Promise<string[]> => {
        const names = await readdir(path.join(root, 'attachments'))
        const texts = names.map((name) => readFile(path.join(root, 'attachments', name), 'utf8'))
        return (await Promise.all(texts)).sort()
      },
    }
  }

  it('drops drafts older than 30 days with their bytes, but none a waiting message names', async () => {
    const { ids, store, saved } = await atStart()
    await store.dropOld(new Set([ids.queued]))
    expect(await saved()).toEqual(['queued', 'recent'])
    expect(store.get(ids.queued).name).toBe('queued')
    expect(() => store.get(ids.draft)).toThrow()
    await store.flush()
  })

  it('drops nothing when it is not known which messages wait', async () => {
    const { ids, store, saved } = await atStart()
    await store.dropOld(null)
    expect(await saved()).toEqual(['draft', 'queued', 'recent'])
    expect(store.get(ids.draft).name).toBe('draft')
  })

  it.each<[string, (list: string) => Promise<unknown>]>([
    ['is damaged', (list) => writeFile(list, '{"version":1,"attach')],
    ['is from a newer app', (list) => writeFile(list, '{"version":999}')],
    ['is missing', (list) => rm(list)],
    [
      'or that of the sessions was damaged at an earlier start',
      (list) => writeFile(corruptName(path.join(path.dirname(list), 'sessions.json'), 1), '{'),
    ],
  ])('drops nothing when the list of drafts %s', async (_name, change) => {
    const { store, saved } = await atStart(change)
    await store.dropOld(new Set())
    expect(await saved()).toEqual(['draft', 'queued', 'recent'])
  })
})

describe('animated GIF preservation and link delivery (#6688)', () => {
  const dirs: string[] = []
  const fullPrompt = { image: true, audio: true, embeddedContext: true, embeddedMedia: true }

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeStore() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'kettu-attachments-gif-'))
    dirs.push(root)
    const userDataPath = path.join(root, 'user-data')
    const store = new Attachments({ userDataPath, log: () => {} })
    await store.load()
    return { root, userDataPath, store }
  }

  it('preserves original animated GIF bytes/path past 3.75 MB, refuses scaled overwrite, and sends resource_link to multimodal agents', async () => {
    const { root, store } = await makeStore()
    const animatedGif = makeGifBuffer(3, IMAGE_BYTES + 64 * 1024)
    expect(animatedGif.byteLength).toBeGreaterThan(IMAGE_BYTES)
    const gifPath = path.join(root, 'animation.gif')
    await writeFile(gifPath, animatedGif)

    const initial = await store.addFile(gifPath, process.platform, null)
    expect(initial.type).toBe('image')
    expect(initial.mimeType).toBe('image/gif')
    expect(initial.animated).toBe(true)
    expect(initial.size).toBe(animatedGif.byteLength)
    expect(initial.uri).toMatch(/^file:\/\/.*\/animation\.gif$/)

    // Even if a caller passes a flattened PNG in `scaled`, the host updates only the thumbnail
    // and keeps the original animated GIF bytes, hash, MIME type, and file path intact.
    const thumb = 'data:image/webp;base64,AAAA'
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const updated = await store.update(initial.id, thumb, {
      bytes: toArrayBuffer(fakePng),
      mimeType: 'image/png',
    })
    expect(updated.thumb).toBe(thumb)
    expect(updated.mimeType).toBe('image/gif')
    expect(updated.size).toBe(animatedGif.byteLength)
    expect(updated.animated).toBe(true)
    expect(updated.uri).toBe(initial.uri)
    expect(Buffer.from((await store.read(initial.id)).bytes).equals(animatedGif)).toBe(true)

    const sent = await sendAttachment(store, store.get(initial.id), fullPrompt)
    expect(sent.block).toEqual({
      type: 'resource_link',
      uri: initial.uri,
      name: 'animation.gif',
      mimeType: 'image/gif',
      size: animatedGif.byteLength,
    })
    expect(blockBytes(sent.block)).toBe(0)
    expect(sent.changes).toMatchObject({
      uri: initial.uri,
      sent: 'linked',
      size: animatedGif.byteLength,
      animated: true,
    })
    expect(sent.blob).not.toBeNull()
    expect(sent.blob?.mime).toBe('image/gif')
    expect(Buffer.from(sent.blob!.data).equals(animatedGif)).toBe(true)

    // Verify agent prompt payload formatting preserves the GIF path/URI across adapters.
    const blocks = [{ type: 'text' as const, text: 'Inspect this GIF' }, sent.block]
    expect(claudePromptContent(blocks)).toEqual([
      { type: 'text', text: 'Inspect this GIF' },
      { type: 'text', text: `[@animation.gif](${initial.uri})` },
    ])
    expect(codexUserInputs(blocks)).toEqual([
      { type: 'text', text: 'Inspect this GIF', text_elements: [] },
      { type: 'text', text: `[@animation.gif](${initial.uri})`, text_elements: [] },
    ])
    expect(piPromptMessage(blocks)).toEqual({
      message: `Inspect this GIF\n[@animation.gif](${initial.uri})`,
      images: [],
    })
    expect(clinePromptParts(blocks)).toEqual({
      text: 'Inspect this GIF',
      images: [],
      files: [fileURLToPath(initial.uri!)],
    })
    expect(dshPromptContent(blocks)).toEqual([
      { type: 'text', text: 'Inspect this GIF' },
      { type: 'text', text: `@${fileURLToPath(initial.uri!)}` },
    ])

    await store.flush()
  })

  it('writes a durable .gif copy in attachments/sent for byte-uploaded animated GIFs and missing disk originals', async () => {
    const { root, store } = await makeStore()
    const animatedGif = makeGifBuffer(2)

    // Uploaded bytes (no disk path, e.g. clipboard GIF bytes or web upload)
    const uploaded = await store.add(
      {
        bytes: toArrayBuffer(animatedGif),
        mimeType: 'image/gif',
        name: 'Image 1',
      },
      'data:image/webp;base64,BBBB',
    )
    expect(uploaded.type).toBe('image')
    expect(uploaded.animated).toBe(true)
    expect(uploaded.uri).toBeNull()

    const sentUploaded = await sendAttachment(store, store.get(uploaded.id), fullPrompt)
    expect(sentUploaded.block.type).toBe('resource_link')
    if (sentUploaded.block.type === 'resource_link') {
      expect(sentUploaded.block.uri).toMatch(/\.gif$/)
      expect(sentUploaded.block.mimeType).toBe('image/gif')
      const savedPath = fileURLToPath(sentUploaded.block.uri)
      expect(savedPath.startsWith(store.sentFolder)).toBe(true)
      expect(await readFile(savedPath)).toEqual(animatedGif)
    }
    expect(sentUploaded.changes.sent).toBe('linked')
    expect(sentUploaded.changes.animated).toBe(true)
    expect(sentUploaded.blob?.mime).toBe('image/gif')

    // Original disk file removed before Send: falls back seamlessly to durable sent .gif copy.
    const transientPath = path.join(root, 'gone-later.gif')
    await writeFile(transientPath, animatedGif)
    const attached = await store.addFile(transientPath, process.platform, null)
    await rm(transientPath)
    const sentFallback = await sendAttachment(store, store.get(attached.id), fullPrompt)
    expect(sentFallback.block.type).toBe('resource_link')
    if (sentFallback.block.type === 'resource_link') {
      const savedPath = fileURLToPath(sentFallback.block.uri)
      expect(savedPath.startsWith(store.sentFolder)).toBe(true)
      expect(savedPath.endsWith('.gif')).toBe(true)
      expect(await readFile(savedPath)).toEqual(animatedGif)
    }

    // Protected macOS path copy hook is honored for linked animated GIFs too.
    const protectedPath = path.join(root, 'protected.gif')
    await writeFile(protectedPath, animatedGif)
    const protectedAtt = await store.addFile(protectedPath, process.platform, null)
    const copiedTarget = path.join(store.sentFolder, 'copied-protected.gif')
    await mkdir(store.sentFolder, { recursive: true })
    await writeFile(copiedTarget, animatedGif)
    const sentProtected = await sendAttachment(store, store.get(protectedAtt.id), fullPrompt, {
      copyProtectedPath: async () => copiedTarget,
    })
    expect(sentProtected.block).toMatchObject({
      type: 'resource_link',
      name: 'protected.gif',
      mimeType: 'image/gif',
    })
    if (sentProtected.block.type === 'resource_link') {
      expect(fileURLToPath(sentProtected.block.uri)).toBe(copiedTarget)
    }

    await store.flush()
  })

  it('keeps an uploaded image as it came and names the sent one by the SHA-256 of its bytes', async () => {
    const { store } = await makeStore()
    // The bytes and the name of `theHostNamesASentPictureByWhatThisDeviceSent` in the iOS app's
    // PictureCacheTests, which opens a picture it sent from its own copy because of this.
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
    const added = await store.add(
      { bytes: toArrayBuffer(gif), mimeType: 'image/gif', name: 'Image 1' },
      'data:image/webp;base64,AAAA',
    )
    expect(added).toMatchObject({ type: 'image', size: 42, blob: null })
    expect(Buffer.from((await store.read(added.id)).bytes)).toEqual(gif)

    const sent = await sendAttachment(store, store.get(added.id), fullPrompt)
    expect(sent.changes.blob).toBe(
      'ef1955ae757c8b966c83248350331bd3a30f658ced11f387f8ebf05ab3368629',
    )
    expect(Buffer.from(sent.blob!.data)).toEqual(gif)
    await store.flush()
  })

  it('keeps static 1-frame GIF inline image delivery unchanged and handles legacy animated records without flag', async () => {
    const { root, userDataPath, store } = await makeStore()
    const staticGif = makeGifBuffer(1)
    const staticPath = path.join(root, 'static.gif')
    await writeFile(staticPath, staticGif)

    const staticAtt = await store.addFile(staticPath, process.platform, null)
    expect(staticAtt.type).toBe('image')
    expect(staticAtt.mimeType).toBe('image/gif')
    expect(staticAtt.animated).toBeUndefined()

    const sentInline = await sendAttachment(store, store.get(staticAtt.id), fullPrompt)
    expect(sentInline.block).toEqual({
      type: 'image',
      mimeType: 'image/gif',
      data: staticGif.toString('base64'),
      uri: staticAtt.uri,
    })
    expect(sentInline.changes.sent).toBe('image')
    expect(sentInline.changes.animated).toBeUndefined()

    // Non-image agents still get a resource_link without `animated: true` for static GIFs.
    const sentStaticLink = await sendAttachment(store, store.get(staticAtt.id), {
      image: false,
      audio: false,
      embeddedContext: true,
    })
    expect(sentStaticLink.block).toMatchObject({
      type: 'resource_link',
      uri: staticAtt.uri,
      mimeType: 'image/gif',
    })
    expect(sentStaticLink.changes.sent).toBe('linked')
    expect(sentStaticLink.changes.animated).toBeUndefined()

    // Persisting and reloading keeps `animated: true` on animated GIF records.
    const animatedGif = makeGifBuffer(2)
    const animatedPath = path.join(root, 'loop.gif')
    await writeFile(animatedPath, animatedGif)
    const animatedAtt = await store.addFile(animatedPath, process.platform, null)
    await store.flush()

    const reloaded = new Attachments({ userDataPath, log: () => {} })
    await reloaded.load()
    expect(reloaded.view(animatedAtt.id).animated).toBe(true)

    // Legacy persisted record missing `animated` still sends animated GIF as resource_link.
    const legacyRecord = { ...reloaded.get(animatedAtt.id) }
    delete legacyRecord.animated
    const sentLegacy = await sendAttachment(reloaded, legacyRecord, fullPrompt)
    expect(sentLegacy.block).toMatchObject({
      type: 'resource_link',
      uri: animatedAtt.uri,
      name: 'loop.gif',
      mimeType: 'image/gif',
    })
    expect(sentLegacy.changes.sent).toBe('linked')
    expect(sentLegacy.changes.animated).toBe(true)

    // parseAttachmentsFile rejects invalid animated flags on non-image records.
    const parsed = parseAttachmentsFile({
      attachments: [
        {
          id: 'bad-1',
          type: 'file',
          name: 'notes.txt',
          mimeType: 'text/plain',
          size: 5,
          hash: null,
          path: '/tmp/notes.txt',
          thumb: null,
          addedAt: 1,
          animated: true,
        },
        {
          id: 'ok-1',
          type: 'image',
          name: 'loop.gif',
          mimeType: 'image/gif',
          size: 100,
          hash: 'a'.repeat(64),
          path: '/tmp/loop.gif',
          thumb: null,
          addedAt: 1,
          animated: true,
        },
      ],
    })
    expect(typeof parsed).toBe('object')
    if (typeof parsed === 'object') {
      expect(parsed.attachments).toHaveLength(1)
      expect(parsed.attachments[0]?.id).toBe('ok-1')
      expect(parsed.attachments[0]?.animated).toBe(true)
    }

    await reloaded.flush()
  })
})
