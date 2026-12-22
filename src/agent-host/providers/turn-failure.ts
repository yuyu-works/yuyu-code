// What to tell the user when a turn over a model provider fails. Harnesses pass a provider's
// refusal on as a status line with raw JSON, which says neither what is wrong nor what to do.

import { template, type NoticeTemplates, type ProviderFailure } from '@shared/message-templates'
import type { ThreadNoticeCopy } from '@shared/yuyu/thread-notices'
import { tYuyu } from '../i18n'

export type { ProviderFailure } from '@shared/message-templates'

/** What the notice names and links to. */
export interface FailedProvider {
  name: string
  model: string
  /** Where its keys are made. */
  keyUrl?: string
  /** Where its balance is topped up. */
  topUpUrl?: string
  /** Whether the preset has another address to try. */
  hasRoutes?: boolean
}

/** By the words relays and vendors refuse with, most telling first; the status alone comes last. */
const SIGNS: readonly (readonly [ProviderFailure, RegExp])[] = [
  [
    'quota',
    /KEY_QUOTA_EXHAUSTED|insufficient_quota|insufficient_user_quota|Quota exceeded\. Check/i,
  ],
  ['balance', /insufficient[_ ](?:\w+[_ ])?balance|credit balance is too low|\b402\b|余额不足/i],
  [
    'denied',
    /(?:MODEL|CHANNEL|GROUP)_NOT_ALLOWED|not allowed to (?:use|access)|无权(?:使用|访问)/i,
  ],
  [
    'noRoute',
    /ROUTE_UNAVAILABLE|no available (?:channel|account|route)|(?:无|没有)可用.{0,24}(?:渠道|线路)/i,
  ],
  ['missing', /model_not_found|MODEL_NOT_FOUND|model\b.{0,80}\b(?:does not exist|not found)/i],
  ['key', /INVALID_API_KEY|API_KEY_(?:DISABLED|EXPIRED|REQUIRED)|invalid_api_key|\b401\b/i],
  ['rateLimited', /rate_limit|rate limit|too many requests|\b429\b/i],
  [
    'offline',
    /error sending request|ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|fetch failed|(?:network|connection) error/i,
  ],
  // Codex says the last in place of a 500 and its message; dsh puts the status first.
  [
    'server',
    /\bstatus(?: code)?:? 5\d\d\b|\bHTTP 5\d\d\b|\bAPI Error: 5\d\d\b|^5\d\d: |experiencing high demand/i,
  ],
]

export function providerFailureOf(message: string): ProviderFailure | null {
  return SIGNS.find(([, sign]) => sign.test(message))?.[0] ?? null
}

/** The provider's own sentence out of `unexpected status 403 Forbidden: {...}, url: ...`. */
function ownWords(message: string): string {
  const open = message.indexOf('{')
  const close = message.lastIndexOf('}')
  if (open >= 0 && close > open) {
    try {
      const body = JSON.parse(message.slice(open, close + 1)) as {
        message?: unknown
        error?: { message?: unknown } | string
      }
      const inner = typeof body.error === 'object' ? body.error?.message : body.error
      const words = inner ?? body.message
      const status = /\b[45]\d\d\b/.exec(message.slice(0, open))?.[0]
      if (typeof words === 'string' && words.trim()) {
        return status ? `HTTP ${status} · ${words.trim()}` : words.trim()
      }
    } catch {
      // Not JSON: the message is shown as it came.
    }
  }
  return message.trim()
}

/** The notice for a failed turn over a provider, or null when its words are not known. */
export function providerFailureNotice(
  message: string,
  provider: FailedProvider,
):
  | (NoticeTemplates & {
      kind: ProviderFailure
      title: string
      description: string
      noticeCopy: Extract<ThreadNoticeCopy, { kind: 'provider_failure' }>
    })
  | null {
  const kind = providerFailureOf(message)
  if (!kind) return null
  const names = { provider: provider.name, model: provider.model }
  const steps = tYuyu(`turnFailure.${kind}.next`, names)
  const link =
    kind === 'balance'
      ? provider.topUpUrl
      : kind === 'quota' || kind === 'key' || kind === 'denied'
        ? provider.keyUrl
        : undefined
  const hasRoutes = kind === 'offline' && Boolean(provider.hasRoutes)
  const route = hasRoutes ? tYuyu('turnFailure.offline.route', names) : ''
  const detail = ownWords(message)
  return {
    kind,
    failureKind: kind,
    titleTemplate: template(`turnFailure.${kind}.title`, names),
    descriptionTemplate: template(`turnFailure.${kind}.next`, names),
    ...(route ? { routeTemplate: template('turnFailure.offline.route', names) } : {}),
    ...(link ? { link } : {}),
    detail,
    title: tYuyu(`turnFailure.${kind}.title`, names),
    description: [`${steps}${route}`, link, detail].filter(Boolean).join('\n'),
    noticeCopy: {
      kind: 'provider_failure',
      failure: kind,
      provider: provider.name,
      model: provider.model,
      ...(link ? { link } : {}),
      ...(hasRoutes ? { hasRoutes: true } : {}),
      ...(detail ? { detail } : {}),
    },
  }
}
