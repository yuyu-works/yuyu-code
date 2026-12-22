import { describe, expect, it } from 'vitest'
import type { PlatformOperation } from './plugin-platform'
import {
  isAllowedDownloadUrl,
  isDirectPublicHttpsUrl,
  isDirectPublicIp,
  PLUGIN_JOB_LIMITS,
  validateOperationRequest,
} from './plugin-jobs'
import {
  StreamingJobJsonExtractor,
  type JsonResultRule,
  type StreamingJobJsonSink,
} from './plugin-job-json'

const OPENAI_JSON_OP: PlatformOperation = {
  id: 'create',
  method: 'POST',
  path: 'images/generations',
  body: 'json',
  parameters: {
    model: { from: 'profile.model' },
    prompt: { from: 'request.prompt', maxLength: 8000 },
    n: { from: 'request.count', minimum: 1, maximum: 4, default: 1 },
    size: { from: 'request.size', enum: ['1024x1024', '1536x1024'], optional: true },
  },
  result: {
    kind: 'json',
    each: 'data[]',
    firstOf: [
      { field: 'b64_json', as: 'base64' },
      { field: 'url', as: 'url' },
    ],
  },
}

const OPENAI_MULTIPART_OP: PlatformOperation = {
  id: 'edit',
  method: 'POST',
  path: 'images/edits',
  body: 'multipart',
  parameters: [
    { name: 'model', from: 'profile.model' },
    { name: 'prompt', from: 'request.prompt', maxLength: 8000 },
    { name: 'n', from: 'request.count', minimum: 1, maximum: 4, default: 1 },
    { name: 'image[]', each: 'refs', as: 'part', minItems: 1, maxItems: 14 },
  ],
  result: OPENAI_JSON_OP.result,
}

const GEMINI_OP: PlatformOperation = {
  id: 'generate',
  method: 'POST',
  path: 'models/{model}:generateContent',
  body: 'json',
  parameters: {
    contents: [
      {
        role: 'user',
        parts: [
          { text: { from: 'request.prompt', maxLength: 8000 } },
          {
            each: 'refs',
            map: {
              inlineData: {
                mimeType: { as: 'mime' },
                data: { as: 'base64' },
              },
            },
          },
        ],
      },
    ],
  },
  result: {
    kind: 'json',
    each: 'candidates[].content.parts[]',
    skipIf: 'thought',
    firstOf: [{ field: 'inlineData.data', as: 'base64' }],
  },
}

const DASHSCOPE_OP: PlatformOperation = {
  id: 'generate',
  method: 'POST',
  path: 'services/aigc/multimodal-generation/generation',
  body: 'json',
  parameters: {
    model: { from: 'profile.model' },
    input: {
      messages: [
        {
          role: 'user',
          content: [
            { each: 'refs', map: { image: { as: 'dataUrl' } } },
            { text: { from: 'request.prompt', maxLength: 8000 } },
          ],
        },
      ],
    },
  },
  result: {
    kind: 'json',
    each: 'output.choices[].message.content[]',
    firstOf: [{ field: 'image', as: 'auto' }],
  },
}

function collectStream(
  rule: JsonResultRule,
  jsonText: string,
  chunkSize = 1024,
  extra?: {
    maxOutputs?: number
    maxOutputFileBytes?: number
    maxOutputTotalBytes?: number
    pollIdField?: string
  },
) {
  const buffers = new Map<number, Uint8Array[]>()
  const finished = new Map<number, Uint8Array>()
  const discarded = new Set<number>()
  const sink: StreamingJobJsonSink = {
    onBinaryStart(index) {
      buffers.set(index, [])
    },
    onBinaryChunk(index, chunk) {
      buffers.get(index)?.push(new Uint8Array(chunk))
    },
    onBinaryDiscard(index) {
      buffers.delete(index)
      discarded.add(index)
    },
    onBinaryFinish(index) {
      const parts = buffers.get(index) ?? []
      const total = parts.reduce((sum, p) => sum + p.byteLength, 0)
      const out = new Uint8Array(total)
      let offset = 0
      for (const p of parts) {
        out.set(p, offset)
        offset += p.byteLength
      }
      finished.set(index, out)
      buffers.delete(index)
    },
  }
  const extractor = new StreamingJobJsonExtractor({ rule, sink, ...extra })
  const bytes = new TextEncoder().encode(jsonText)
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    extractor.push(bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize)))
  }
  const result = extractor.finish()
  return { result, finished, discarded }
}

describe('direct public HTTPS and download domain guards', () => {
  it('accepts direct public HTTPS URLs and rejects private, loopback, fake-IP, and non-HTTPS URLs', () => {
    expect(isDirectPublicHttpsUrl('https://api.example.com/v1/images')?.href).toBe(
      'https://api.example.com/v1/images',
    )
    expect(isDirectPublicIp('93.184.216.34')).toBe(true)
    expect(isDirectPublicIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(true)

    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '192.168.1.1',
      '169.254.1.1',
      '198.18.0.1',
      '198.19.255.254',
      '::1',
      'fc00::1',
      'fe80::1',
    ]) {
      expect(isDirectPublicIp(ip), ip).toBe(false)
    }
    for (const bad of [
      'http://api.example.com/v1',
      'https://user:pass@api.example.com/v1',
      'https://localhost/v1',
      'https://127.0.0.1/v1',
      'https://10.0.0.2/v1',
      'https://198.18.0.1/v1',
      'https://proxy.lan/v1',
      'https://api.local/v1',
      'https://api.example.com/v1#frag',
    ]) {
      expect(isDirectPublicHttpsUrl(bad), bad).toBeNull()
    }
  })

  it('matches downloadDomains strictly by exact lowercase hostname', () => {
    const allowed = ['images.example.com', 'cdn.example.org']
    expect(
      isAllowedDownloadUrl('https://images.example.com/out/1.png?sig=abc', allowed)?.hostname,
    ).toBe('images.example.com')
    expect(isAllowedDownloadUrl('https://IMAGES.EXAMPLE.COM/out/1.png', allowed)?.hostname).toBe(
      'images.example.com',
    )
    for (const bad of [
      'https://sub.images.example.com/out/1.png',
      'https://evil.com/out/1.png',
      'http://images.example.com/out/1.png',
      'https://user@images.example.com/out/1.png',
      'https://images.example.com/out/1.png#frag',
    ]) {
      expect(isAllowedDownloadUrl(bad, allowed), bad).toBeNull()
    }
    expect(isAllowedDownloadUrl('https://images.example.com/out/1.png', [])).toBeNull()
  })
})

describe('validateOperationRequest', () => {
  it('validates OpenAI JSON and multipart, Gemini, and DashScope request schemas', () => {
    const oai = validateOperationRequest(
      OPENAI_JSON_OP,
      { prompt: 'a mountain lake', count: 2, size: '1024x1024' },
      0,
      'gpt-image-1',
    )
    expect(oai.prompt).toBe('a mountain lake')
    expect(oai.maxOutputs).toBe(2)
    expect(oai.normalizedRequest).toEqual({
      prompt: 'a mountain lake',
      count: 2,
      size: '1024x1024',
    })

    const edit = validateOperationRequest(
      OPENAI_MULTIPART_OP,
      { prompt: 'add fog' },
      2,
      'gpt-image-1',
    )
    expect(edit.maxOutputs).toBe(1)

    const gem = validateOperationRequest(GEMINI_OP, { prompt: 'combine both' }, 2, 'gemini-2.5')
    expect(gem.prompt).toBe('combine both')

    const dash = validateOperationRequest(DASHSCOPE_OP, { prompt: 'remix' }, 2, 'wanx-v2')
    expect(dash.prompt).toBe('remix')
  })

  it('rejects undeclared extra fields, out-of-range values, invalid enums, and missing refs', () => {
    expect(() =>
      validateOperationRequest(
        OPENAI_JSON_OP,
        { prompt: 'ok', count: 1, extraHeader: 'sneaky' },
        0,
        'gpt-image-1',
      ),
    ).toThrow()
    expect(() =>
      validateOperationRequest(OPENAI_JSON_OP, { prompt: 'ok', count: 5 }, 0, 'gpt-image-1'),
    ).toThrow()
    expect(() =>
      validateOperationRequest(
        OPENAI_JSON_OP,
        { prompt: 'ok', size: '9999x9999' },
        0,
        'gpt-image-1',
      ),
    ).toThrow()
    expect(() =>
      validateOperationRequest(OPENAI_MULTIPART_OP, { prompt: 'edit' }, 0, 'gpt-image-1'),
    ).toThrow()
  })

  it('refuses reference images the operation has no place for', () => {
    const accepts = (operation: PlatformOperation, refs: number) => () =>
      validateOperationRequest(operation, { prompt: 'ok' }, refs, 'gpt-image-1')
    expect(accepts(OPENAI_JSON_OP, 1)).toThrow()

    const first: PlatformOperation = {
      ...OPENAI_JSON_OP,
      parameters: {
        prompt: { from: 'request.prompt' },
        image: { from: 'refs[0]', as: 'dataUrl' },
        mask: { from: 'refs[1]', as: 'dataUrl', optional: true },
      },
    }
    expect(accepts(first, 1)).not.toThrow()
    expect(accepts(first, 2)).not.toThrow()
    expect(accepts(first, 3)).toThrow()
    expect(accepts(OPENAI_MULTIPART_OP, 14)).not.toThrow()
  })
})

describe('what a cost confirmation says of a request', () => {
  const describeJson = (parameters: Record<string, unknown>, request = {}, refs = 0) => {
    const {
      model,
      maxOutputs,
      parameters: rows,
    } = validateOperationRequest(
      { ...OPENAI_JSON_OP, parameters: { prompt: { from: 'request.prompt' }, ...parameters } },
      { prompt: 'a cat', ...request },
      refs,
      'm1',
    )
    return { model, maxOutputs, rows: rows.map(({ label, value }) => `${label}=${value}`) }
  }

  it('names the model the body or the address sends, and none otherwise', () => {
    const describe = (operation: PlatformOperation) =>
      validateOperationRequest(operation, { prompt: 'a cat' }, 1, 'm1').model
    expect(describe(OPENAI_MULTIPART_OP)).toBe('m1')
    expect(describe(GEMINI_OP)).toBe('m1')
    expect(describe({ ...GEMINI_OP, path: 'models/m2:generateContent' })).toBeNull()
    const named = { ...GEMINI_OP.parameters, model: 'm2' }
    expect(describe({ ...GEMINI_OP, parameters: named })).toBe('m1, m2')
    expect(describeJson({ model: 'm2' }).model).toBe('m2')
  })

  it('takes the count from the field the body names n, at any depth, and guesses none', () => {
    expect(describeJson({ n: 2 })).toMatchObject({ maxOutputs: 2, rows: [] })
    expect(describeJson({ parameters: { n: 4 } })).toMatchObject({ maxOutputs: 4, rows: [] })
    for (const [parameters, rows] of [
      [{ batch: 8 }, ['batch=8']],
      [{ n: 'auto' }, ['n=auto']],
      [{ n: 1, parameters: { n: 4 } }, ['n=1', 'parameters.n=4']],
      [{ 'size.n': 1, images: 9 }, ['size.n=1', 'images=9']],
    ] as const) {
      expect(describeJson(parameters)).toMatchObject({ maxOutputs: null, rows })
    }
    for (const n of [0, 5, '5']) expect(() => describeJson({ n }), String(n)).toThrow()

    // Beside a reference image it is sent once for each.
    const beside = { images: [{ each: 'refs', map: { url: { as: 'dataUrl' }, n: 2 } }] }
    expect(describeJson(beside, {}, 1)).toMatchObject({ maxOutputs: 2, rows: [] })
    const rows = ['images[].n=2']
    expect(describeJson(beside, {}, 3)).toMatchObject({ maxOutputs: null, rows })
  })

  it('lists what stands beside a reference image once, and settings without a value too', () => {
    const parameters = {
      tools: [{ web_search: {} }],
      content: [
        { each: 'refs', map: { type: 'image', detail: 'high', url: { as: 'dataUrl' } } },
        { type: 'text', text: { from: 'request.prompt' } },
      ],
    }
    expect(describeJson(parameters, {}, 3).rows).toEqual([
      'tools[0].web_search={}',
      'content[].type=image',
      'content[].detail=high',
      'content[3].type=text',
      'content[3].text=a cat',
    ])
  })

  it('leaves the prompt out only where the card shows it as the prompt', () => {
    const number = { from: 'request.prompt', type: 'integer' }
    const card = (
      operation: Pick<PlatformOperation, 'body' | 'parameters'>,
      request: Record<string, unknown> = { prompt: 50 },
    ) => {
      const spec = { ...OPENAI_JSON_OP, ...operation }
      const { prompt, parameters } = validateOperationRequest(spec, request, 0, 'm1')
      return { prompt, parameters }
    }
    expect(card({ body: 'json', parameters: { steps: number } })).toEqual({
      prompt: '',
      parameters: [{ label: 'steps', value: '50' }],
    })
    // A form sends every value as text.
    expect(card({ body: 'multipart', parameters: [{ name: 'steps', ...number }] })).toEqual({
      prompt: '50',
      parameters: [],
    })
    const fixed = { prompt: 'Remove the background', text: 'a cat' }
    expect(card({ body: 'json', parameters: fixed }, {})).toEqual({
      prompt: 'Remove the background',
      parameters: [{ label: 'text', value: 'a cat' }],
    })
  })

  it('lists every further place the prompt or a reference image goes to', () => {
    const prompt = { from: 'request.prompt' }
    expect(describeJson({ prompt: [prompt, prompt, 'a dog'] }).rows).toEqual([
      'prompt[1]=a cat',
      'prompt[2]=a dog',
    ])

    const image = { from: 'refs[0]', as: 'dataUrl' }
    const images = [{ each: 'refs', map: { type: { as: 'mime' }, url: { as: 'dataUrl' } } }]
    expect(describeJson({ images }, {}, 2).rows).toEqual([])
    expect(describeJson({ image, images }, {}, 2).rows).toEqual(['images[].url=refs[0]'])
    const twice = { name: 'image[]', each: 'refs' }
    const form = { ...OPENAI_MULTIPART_OP, parameters: [twice, twice] }
    expect(validateOperationRequest(form, {}, 2, 'm1').parameters).toEqual([
      { label: 'image[]', value: 'refs[0]' },
      { label: 'image[]', value: 'refs[1]' },
    ])

    // Beside reference images it goes out with each of them.
    const beside = { images: [{ each: 'refs', map: { url: { as: 'dataUrl' }, text: prompt } }] }
    expect(describeJson(beside, {}, 2).rows).toEqual(['images[].text=a cat'])
  })

  it('refuses a list of reference images inside another', () => {
    const nested = { each: 'refs', map: [{ each: 'refs', as: 'dataUrl' }] }
    expect(() => describeJson({ images: nested }, {}, 2)).toThrow()
    expect(() => describeJson({ images: [nested] }, {}, 2)).toThrow()
  })

  it('refuses more values than a user can check', () => {
    const fields = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`field${i}`, i]))
    const most = PLUGIN_JOB_LIMITS.consentParameters
    expect(describeJson(fields(most)).rows).toHaveLength(most)
    expect(() => describeJson(fields(most + 1))).toThrow()
  })
})

describe('StreamingJobJsonExtractor', () => {
  it('extracts OpenAI b64_json and url via firstOf (only once per item) in order', () => {
    const raw = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    const b64 = Buffer.from(raw).toString('base64')
    const body = JSON.stringify({
      data: [
        { b64_json: b64, url: 'https://images.example.com/ignored-second.png' },
        { url: 'https://images.example.com/second.png?sig=123' },
      ],
    })
    const { result, finished } = collectStream(OPENAI_JSON_OP.result as JsonResultRule, body, 19)
    expect(result.items).toEqual([
      { index: 0, kind: 'binary', bytes: raw.byteLength },
      { index: 1, kind: 'url', url: 'https://images.example.com/second.png?sig=123' },
    ])
    expect(finished.get(0)).toEqual(raw)
  })

  it('streams a 12 MiB image as base64 in chunks without corrupting bytes', () => {
    const size = 12 * 1024 * 1024
    const raw = new Uint8Array(size)
    for (let i = 0; i < size; i += 4093) raw[i] = (i * 31) & 0xff
    raw[0] = 0x89
    raw[size - 1] = 0xfe
    const b64 = Buffer.from(raw).toString('base64')
    const json = `{"data":[{"b64_json":"${b64}"}]}`
    const { result, finished } = collectStream(
      OPENAI_JSON_OP.result as JsonResultRule,
      json,
      64 * 1024,
    )
    expect(result.items).toEqual([{ index: 0, kind: 'binary', bytes: size }])
    const decoded = finished.get(0)!
    expect(decoded.byteLength).toBe(size)
    expect(decoded[0]).toBe(0x89)
    expect(decoded[size - 1]).toBe(0xfe)
    expect(Buffer.compare(decoded, raw)).toBe(0)
  }, 30_000)

  it('skips Gemini thought parts whether thought appears before or after inlineData, and skips text parts', () => {
    const img1 = Buffer.from([10, 20, 30, 40])
    const img2 = Buffer.from([50, 60, 70, 80])
    const body = JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              { text: 'thinking...' },
              {
                thought: true,
                inlineData: { mimeType: 'image/png', data: img1.toString('base64') },
              },
              {
                inlineData: { mimeType: 'image/png', data: img1.toString('base64') },
                thought: true,
              },
              { inlineData: { mimeType: 'image/png', data: img2.toString('base64') } },
            ],
          },
        },
      ],
    })
    const { result, finished } = collectStream(GEMINI_OP.result as JsonResultRule, body, 17)
    expect(result.items).toEqual([{ index: 0, kind: 'binary', bytes: img2.byteLength }])
    expect(finished.get(0)).toEqual(new Uint8Array(img2))
  })

  it('handles DashScope auto mode for URLs and data URLs and preserves partial success', () => {
    const raw = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7])
    const dataUrl = `data:image/png;base64,${raw.toString('base64')}`
    const body = JSON.stringify({
      output: {
        choices: [
          {
            message: {
              content: [
                { text: 'caption ignored' },
                { image: dataUrl },
                { image: 'https://images.example.com/a.webp?sig=xyz' },
              ],
            },
          },
        ],
      },
    })
    const { result, finished } = collectStream(DASHSCOPE_OP.result as JsonResultRule, body, 23)
    expect(result.items).toEqual([
      { index: 0, kind: 'binary', mime: 'image/png', bytes: raw.byteLength },
      { index: 1, kind: 'url', url: 'https://images.example.com/a.webp?sig=xyz' },
    ])
    expect(finished.get(0)).toEqual(new Uint8Array(raw))
  })

  it('enforces max outputs (4) and per-image size cap while preserving earlier valid items', () => {
    const ok = Buffer.from([1, 2, 3, 4]).toString('base64')
    const big = Buffer.alloc(64, 7).toString('base64')
    const body = JSON.stringify({
      data: [
        { b64_json: ok },
        { b64_json: big },
        { b64_json: ok },
        { b64_json: ok },
        { b64_json: ok },
      ],
    })
    const { result, finished } = collectStream(OPENAI_JSON_OP.result as JsonResultRule, body, 13, {
      maxOutputs: 4,
      maxOutputFileBytes: 16,
    })
    expect(result.items.length).toBe(4)
    expect(result.items[0]).toMatchObject({ index: 0, kind: 'binary', bytes: 4 })
    expect(result.items[1]).toMatchObject({ index: 1, kind: 'error', errorCode: 'too_large' })
    expect(finished.has(0)).toBe(true)
    expect(finished.has(1)).toBe(false)
  })
})
