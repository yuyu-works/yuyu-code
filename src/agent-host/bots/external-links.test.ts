import { describe, expect, it } from 'vitest'
import type { Bot, BotChat, BotRequest } from '@shared/bots'
import { URL_SCHEME } from '@shared/yuyu/brand'
import type { InstalledBotChannel } from '../plugins/service'
import { channelReplyText } from './channel-chats'
import { ChannelReplies, type ChannelRepliesHost } from './channel-replies'
import type { ChannelReplyPayload, ChannelReplyTarget } from './channels/types'
import type { BotChannelPluginTransport } from './channels/manager'
import { ChannelOutbox } from './channels/outbound'
import { formatExternalReply, wordlessReply } from './chat-text'
import { cleanExternalChannelText, stripExternalChannelLinks } from './external-links'
import { resultMessages } from './routine-results'

describe('stripExternalChannelLinks', () => {
  it('replaces kettu:// and app-scheme Markdown links with their plain title', () => {
    const input = [
      'Done: [Fix login](kettu://request/req-0123456789ab),',
      '[Debug session](kettu://session/host-1/sess-1),',
      `[Design doc](${URL_SCHEME}://artifact/art-42).`,
    ].join(' ')
    expect(stripExternalChannelLinks(input)).toBe('Done: Fix login, Debug session, Design doc.')
  })

  it('restores escaped square brackets inside stripped link titles', () => {
    expect(
      stripExternalChannelLinks('See [Fix \\[OAuth\\] redirect](kettu://session/sess-1)'),
    ).toBe('See Fix [OAuth] redirect')
    expect(
      stripExternalChannelLinks(`See [Item \\[1\\] & \\[2\\]](${URL_SCHEME}://request/req-1)`),
    ).toBe('See Item [1] & [2]')
  })

  it('rewrites bare kettu:// links to the app URL scheme', () => {
    expect(stripExternalChannelLinks('Open kettu://session/abc or <kettu://artifact/1>')).toBe(
      `Open ${URL_SCHEME}://session/abc or <${URL_SCHEME}://artifact/1>`,
    )
    expect(stripExternalChannelLinks('[kettu://session/abc](kettu://session/abc)')).toBe(
      `${URL_SCHEME}://session/abc`,
    )
  })

  it('leaves http, https and mailto links untouched', () => {
    const input = [
      '[Docs](https://example.com/guide?ref=kettu://x)',
      '[HTTP](http://example.org/a)',
      '[Email](mailto:hi@example.com)',
      'https://example.com/raw?next=kettu://session/1',
      'http://example.org/raw',
      'mailto:team@example.com',
    ].join('\n')
    expect(stripExternalChannelLinks(input)).toBe(input)
  })

  it('leaves fenced code blocks and inline code untouched', () => {
    const input = [
      'Inline `[Stay](kettu://session/1)` and ``kettu://session/2`` stay.',
      '```markdown',
      '[In backtick fence](kettu://request/req-0123456789ab)',
      'kettu://session/3',
      '```',
      '~~~',
      `[In tilde fence](${URL_SCHEME}://artifact/art-1)`,
      'kettu://session/4',
      '~~~',
      'Outside [Go](kettu://session/5).',
    ].join('\n')
    const expected = [
      'Inline `[Stay](kettu://session/1)` and ``kettu://session/2`` stay.',
      '```markdown',
      '[In backtick fence](kettu://request/req-0123456789ab)',
      'kettu://session/3',
      '```',
      '~~~',
      `[In tilde fence](${URL_SCHEME}://artifact/art-1)`,
      'kettu://session/4',
      '~~~',
      'Outside Go.',
    ].join('\n')
    expect(stripExternalChannelLinks(input)).toBe(expected)
  })

  it('keeps link-only titles and yields empty text when stripped links have empty titles', () => {
    expect(cleanExternalChannelText('[Only title](kettu://session/1)')).toBe('Only title')
    expect(cleanExternalChannelText('[](kettu://session/1)')).toBe('')
    expect(cleanExternalChannelText(`[   ](${URL_SCHEME}://artifact/art-1)`)).toBe('')
  })
})

describe('external channel formatting order and shared outbound gate', () => {
  it('strips internal links before truncating in formatExternalReply and channelReplyText', () => {
    const filler = 'a'.repeat(1_150)
    const longUrl = `kettu://session/${'x'.repeat(200)}`
    const input = `${filler} [Short title](${longUrl})`
    expect(input.length).toBeGreaterThan(1_200)

    const formatted = formatExternalReply(input, 'summary', false)
    expect(formatted).toBe(`${filler} Short title`)
    expect(formatted.length).toBeLessThanOrEqual(1_200)

    const reply = channelReplyText(input, 'summary', 'See more')
    expect(reply).toBe(`${filler} Short title`)
    expect(reply.length).toBeLessThanOrEqual(1_200)
  })

  it('treats text that becomes empty after stripping internal links as wordless', () => {
    expect(formatExternalReply('[](kettu://session/1)', 'summary', false)).toBe(
      wordlessReply(false),
    )
    expect(formatExternalReply(`[   ](${URL_SCHEME}://session/1)`, 'summary', true)).toBe(
      wordlessReply(true),
    )
    expect(formatExternalReply('[Only title](kettu://session/1)', 'summary', false)).toBe(
      'Only title',
    )
  })

  it('strips internal links inside routine resultMessages before chunking', () => {
    const body = '[Report](kettu://artifact/art-1) and kettu://session/s1'
    expect(resultMessages(body, 'More')).toEqual([`Report and ${URL_SCHEME}://session/s1`])
  })

  it('strips internal links in ChannelOutbox without mutating input', async () => {
    const delivered: Array<{ event: string; payload: { body: string; title?: string } }> = []
    const transport: BotChannelPluginTransport = {
      installedChannels: () => [],
      deliver: async (_pluginId, _trigger, event, data) => {
        delivered.push({
          event,
          payload: (data as { payload: { body: string; title?: string } }).payload,
        })
      },
      hook: async (_pluginId, _trigger, event, data) => {
        delivered.push({
          event,
          payload: (data as { payload: { body: string; title?: string } }).payload,
        })
        return [{ ok: true }]
      },
    }
    const item = {
      pluginId: 'p1',
      channelKey: 'plugin:p1:chat',
      channel: { id: 'chat', capabilities: {} },
    } as unknown as InstalledBotChannel
    const outbox = new ChannelOutbox(transport)

    const replyEvent = {
      payload: {
        title: '[Job](kettu://request/req-0123456789ab)',
        body: 'See [Session](kettu://session/s1)',
      },
    }
    await outbox.reply(item, replyEvent)

    const sendEvent = {
      payload: {
        title: `[Alert](${URL_SCHEME}://artifact/a1)`,
        body: 'Open kettu://session/s2',
      },
    }
    await outbox.send(item, sendEvent)

    expect(delivered).toEqual([
      {
        event: 'botChannel.reply',
        payload: { title: 'Job', body: 'See Session' },
      },
      {
        event: 'botChannel.send',
        payload: { title: 'Alert', body: `Open ${URL_SCHEME}://session/s2` },
      },
    ])
    // Original payload objects remain untouched.
    expect(replyEvent.payload.body).toBe('See [Session](kettu://session/s1)')
    expect(sendEvent.payload.body).toBe('Open kettu://session/s2')
  })
})

describe('reply cards with internal links', () => {
  it('converts reply cards before stripping internal links and truncating', () => {
    const card = [
      '```ui table title="Tasks"',
      '| Item | Status |',
      '| --- | --- |',
      '| [Fix login](kettu://request/req-0123456789ab) | Done |',
      '```',
    ].join('\n')
    const out = formatExternalReply(card, 'summary', false)
    expect(out).toContain('Fix login')
    expect(out).not.toContain('kettu://')
  })
})

describe('ChannelReplies internal link handling', () => {
  function makeReplies(replyText: string | null, empty = false) {
    const sent: Array<{ target: ChannelReplyTarget; payload: ChannelReplyPayload }> = []
    const entries: unknown[] = []
    const bot = {
      id: 'bot-1',
      name: 'Bot',
      handle: 'bot',
      channels: {
        'plugin:p1:chat': { replyMode: 'auto', replyLength: 'summary' },
      },
    } as unknown as Bot
    const chat = {
      id: 'chat-1',
      kind: 'channel',
      title: 'Owner DM',
      sessionId: 'sess-1',
      channel: {
        channelKey: 'plugin:p1:chat',
        chatId: 'dm-1',
        direct: true,
      },
    } as unknown as BotChat
    const host = {
      platform: 'darwin',
      sessions: {
        chatTurn: () => ({
          origin: {
            kind: 'channel',
            channel: {
              channelKey: 'plugin:p1:chat',
              title: 'Chat',
              chatId: 'dm-1',
              messageId: 'm-1',
              role: 'owner',
            },
            text: 'hi',
            at: 1,
          },
          reply: replyText,
          empty,
        }),
        isSessionRunning: () => false,
        addChannelReplyEntry: async (_sessionId: string, entry: unknown) => {
          entries.push(entry)
          return 'entry-1'
        },
      },
      channels: {
        listChannels: () => [
          {
            channelKey: 'plugin:p1:chat',
            pluginTitle: 'Chat',
            capabilities: { pairing: true },
          },
        ],
        rolesOf: () => [],
        takesFiles: () => false,
        connectionLabel: () => null,
        lastReplyError: () => null,
        sendReply: async (target: ChannelReplyTarget, payload: ChannelReplyPayload) => {
          sent.push({ target, payload })
          return true
        },
      },
      bots: new Map([['bot-1', bot]]),
      requests: {},
      now: () => 10,
      disposed: () => false,
      log: () => {},
      load: async () => {},
      save: () => {},
      chatOf: () => ({ bot, chat }),
      workOf: () => undefined,
      workEmpty: async () => empty,
      noticeSession: async () => 'sess-1',
      filePlace: () => null,
      notify: () => {},
      changed: async () => ({}) as never,
      replied: async () => {},
    } as unknown as ChannelRepliesHost
    return { replies: new ChannelReplies(host), bot, chat, sent, entries }
  }

  it('sends link-only replies that still have a title', async () => {
    const { replies, bot, chat, sent } = makeReplies('[Fix login](kettu://session/s1)')
    await replies.onChatTurn(bot, chat, { sessionId: 'sess-1', status: 'running' }, false)
    await replies.onChatTurn(bot, chat, { sessionId: 'sess-1', status: 'ready' }, true)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.payload.body).toBe('Fix login')
  })

  it('treats direct replies that become empty after stripping links as wordless', async () => {
    const { replies, bot, chat, sent } = makeReplies('[](kettu://session/s1)', true)
    await replies.onChatTurn(bot, chat, { sessionId: 'sess-1', status: 'running' }, false)
    await replies.onChatTurn(bot, chat, { sessionId: 'sess-1', status: 'ready' }, true)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.payload.body).toBe(wordlessReply(true))
  })

  it('treats work summaries that become empty after stripping links as wordless', async () => {
    const { replies, bot, sent } = makeReplies(null, false)
    const work = {
      id: 'req-0123456789ab',
      botId: 'bot-1',
      title: 'Fix',
      status: 'delivered',
      summary: `[   ](${URL_SCHEME}://request/req-0123456789ab)`,
      createdAt: 1,
      source: { kind: 'channel', channelKey: 'plugin:p1:chat', chatId: 'dm-1' },
    } as unknown as BotRequest
    await replies.answerWork(bot, work)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.payload.body).toBe(wordlessReply(false))
  })
})
