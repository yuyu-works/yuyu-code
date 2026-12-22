import { describe, expect, it } from 'vitest'
import { splitHandoffReply } from './bot-handoff-reply'

describe('the words to send on, at the end of an answer', () => {
  it('takes the quote that ends the answer and the short line before it', () => {
    const answer = [
      'The quote is ready: 9 models, 356,000 in all.',
      '',
      '**You can answer Mr. Wang:**',
      '',
      '> Hello Mr. Wang, here is the quote.',
      '> It is valid for 30 days.',
      '>',
      '> Tell me if the amounts change.',
      '',
    ].join('\n')
    expect(splitHandoffReply(answer)).toEqual({
      label: 'You can answer Mr. Wang',
      text: 'Hello Mr. Wang, here is the quote.\nIt is valid for 30 days.\n\nTell me if the amounts change.',
      rest: 'The quote is ready: 9 models, 356,000 in all.',
    })
  })

  it('takes a full-width colon, and an answer that is only those words', () => {
    expect(splitHandoffReply('Reply to Mr. Wang\uff1a\n> Hello')).toEqual({
      label: 'Reply to Mr. Wang',
      text: 'Hello',
      rest: '',
    })
  })

  it.each([
    ['no quote', 'Done: 5 posts.'],
    ['an answer after the quote', 'He wrote:\n> Hello\n\nI filed it.'],
    ['no line before the quote', '> Hello'],
    ['a line without a colon', 'He wrote this.\n\n> Hello'],
    [
      'a long line before the quote',
      `${'The customer asked for more. '.repeat(4)}He wrote:\n> Hello`,
    ],
    ['an empty quote', 'Reply:\n>\n> '],
    ['a quote mark in a code block', 'Run:\n```sh\ncat a:\n> b'],
  ])('finds none in %s', (_name, answer) => {
    expect(splitHandoffReply(answer)).toBeNull()
  })
})
