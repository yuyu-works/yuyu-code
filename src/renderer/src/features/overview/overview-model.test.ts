import { expect, it } from 'vitest'
import { messagePreview } from '@renderer/features/inbox/request-preview'

it('summarizes adjacent code blocks once and keeps surrounding prose', () => {
  const message = '# **Ready**\n\n```ts\nx()\n```\n\n~~~\ny()\n~~~\n\nUse `test`'
  expect(messagePreview(message, 'a block of code').split(/\s+/).join(' ')).toBe(
    'Ready a block of code Use test',
  )
  expect(messagePreview('```\nunfinished', '一段代码')).toBe('一段代码')
  expect(messagePreview('   ', 'code')).toBe('')
})
