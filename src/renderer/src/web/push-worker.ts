// The service worker's part in Web Push: it shows a push only once its signature checks out
// against the key of the host it names, which the page learned over the channel to that host, and
// a click hands what the notification names to a page of the client, opening one if none is.

import { SUBSCRIPTION_NOTICES, type ExpiryEvent } from '@shared/subscription-expiry'
import type { AppCommand } from '@shared/ipc'
import { isLocale, matchLocale, type Locale } from '@shared/locale'
import { openWebPush, unreadWebExpiry, type WebPushContent } from '@shared/remote/web-push'
import { alertText, templateText } from '@shared/template-text'
import { permissionBody } from '@shared/yuyu/tool-labels'
import {
  keepClick,
  loadExpiryReceipts,
  loadPushRecord,
  saveExpiryReceipts,
  type PushClick,
} from './push-store'

// The DOM library has no service worker types, and the WebWorker one clashes with it; these are
// the parts push uses.
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void
}
interface PushEvent extends ExtendableEvent {
  readonly data: { arrayBuffer(): ArrayBuffer } | null
}
interface NotificationEvent extends ExtendableEvent {
  readonly notification: Notification
}
interface WindowClient {
  readonly focused: boolean
  focus(): Promise<WindowClient>
  postMessage(message: unknown): void
}
export interface PushWorkerScope {
  readonly registration: ServiceWorkerRegistration
  readonly clients: {
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<WindowClient[]>
    openWindow(url: string): Promise<WindowClient | null>
  }
  addEventListener(type: 'push', listener: (event: PushEvent) => void): void
  addEventListener(type: 'notificationclick', listener: (event: NotificationEvent) => void): void
}

function commandOf(content: WebPushContent): AppCommand {
  switch (content.kind) {
    case 'subscription-expiry':
      return { kind: 'open-subscription', agentId: content.agentId, group: content.route }
    case 'routine-paused':
      return { kind: 'open-routines' }
    case 'plan-limit':
      return { kind: 'open-usage' }
    // A request's card shows once the page is connected; Remote access lists the devices.
    case 'device-request':
    case 'device-joined':
      return { kind: 'open-settings', section: 'remote' }
    default:
      if (
        content.kind === 'turn-ended' &&
        typeof content.inboxItemId === 'string' &&
        content.inboxItemId
      ) {
        return {
          kind: 'open-inbox-item',
          itemId: content.inboxItemId,
          sessionId: content.sessionId,
        }
      }
      return {
        kind: 'open-session',
        sessionId: content.sessionId,
        ...(content.sideSessionId ? { sideSessionId: content.sideSessionId } : {}),
      }
  }
}

type WebExpiry = WebPushContent & ExpiryEvent

async function showExpiry(
  worker: PushWorkerScope,
  events: WebExpiry[],
  locale: Locale,
  sound: boolean,
) {
  const receipts = await loadExpiryReceipts()
  const unread = unreadWebExpiry(events, receipts)
  if (!unread) return
  const { whole, keys } = unread
  // A partial or cross-host batch has no trustworthy single-account route. Never reuse
  // a headline or template that might include accounts already shown.
  const source =
    whole ?? events.find((item) => (item.keys ?? [item.key]).some((key) => keys.includes(key)))!
  const click: PushClick = {
    type: 'kettu-notification-click',
    host: source.host,
    command: whole ? commandOf(whole) : { kind: 'open-subscription' },
  }
  const { title, body } = whole
    ? alertText(whole, locale)
    : {
        title:
          keys.length > 1 && events.every((item) => item.titleTemplate)
            ? templateText({ key: 'attention.expiry.many', params: { count: keys.length } }, locale)
            : templateText({ key: 'attention.expiry.privateTitle' }, locale),
        body: templateText({ key: 'attention.expiry.privateBody' }, locale),
      }
  await worker.registration.showNotification(title ?? source.hostName, {
    ...(title && body ? { body } : {}),
    tag: source.tag,
    data: click,
    silent: !sound,
  })
  await saveExpiryReceipts([...receipts, ...keys])
}

// Hold concurrent push events through the same display and durable write. The next
// batch reads receipts only after this one has finished, including on worker wake.
function expiryQueue(worker: PushWorkerScope) {
  let pending: { events: WebExpiry[]; done: Promise<void> } | undefined
  let tail = Promise.resolve()
  return (content: WebExpiry, locale: Locale, sound: boolean) => {
    if (!pending) {
      const events: WebExpiry[] = []
      const done = tail.then(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 250))
        pending = undefined
        await showExpiry(worker, events, locale, sound)
      })
      tail = done.catch(() => {})
      pending = { events, done }
    }
    pending.events.push(content)
    return pending.done
  }
}

async function show(
  worker: PushWorkerScope,
  event: PushEvent,
  expiry: ReturnType<typeof expiryQueue>,
): Promise<void> {
  const payload = event.data ? new Uint8Array(event.data.arrayBuffer()) : null
  const [subscription, record] = await Promise.all([
    worker.registration.pushManager.getSubscription(),
    loadPushRecord().catch(() => null),
  ])
  const p256dh = subscription?.getKey('p256dh')
  if (!payload || !p256dh || !record) return
  const content = await openWebPush(
    payload,
    new Uint8Array(p256dh),
    (id) => record.hosts[id] ?? null,
  )
  // Not from a host this browser paired with, or not what it sent: never shown.
  if (!content) return
  const locale = isLocale(record.locale) ? record.locale : matchLocale(navigator.languages)
  if (content.kind === 'subscription-expiry') {
    if (SUBSCRIPTION_NOTICES) await expiry(content, locale, record.sound)
    return
  }
  const click: PushClick = {
    type: 'kettu-notification-click',
    host: content.host,
    command: commandOf(content),
  }
  const { title, body: rawBody } = alertText(content, locale)
  const body =
    rawBody && content.kind === 'permission' && !content.bodyTemplate
      ? permissionBody(rawBody, locale)
      : rawBody
  await worker.registration.showNotification(title ?? content.hostName, {
    ...(title && body ? { body } : {}),
    tag: content.tag,
    data: click,
    silent: !record.sound,
  })
}

async function open(worker: PushWorkerScope, event: NotificationEvent): Promise<void> {
  event.notification.close()
  const click = event.notification.data as PushClick | null
  if (click?.type !== 'kettu-notification-click') return
  const pages = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const page = pages.find((client) => client.focused) ?? pages[0]
  if (page) {
    await page.focus()
    // An older page may still be running under this worker. Send one command it can open.
    const { command } = click
    if (command.kind === 'open-inbox-item' && command.sessionId) {
      const { sessionId, hostId } = command
      page.postMessage({
        ...click,
        command: { kind: 'open-session', sessionId, ...(hostId ? { hostId } : {}) },
        inboxItemId: command.itemId,
      } satisfies PushClick)
    } else {
      page.postMessage(click)
    }
    return
  }
  await keepClick(click)
  await worker.clients.openWindow('/')
}

export function handlePush(worker: PushWorkerScope): void {
  const expiry = expiryQueue(worker)
  worker.addEventListener('push', (event) => event.waitUntil(show(worker, event, expiry)))
  worker.addEventListener('notificationclick', (event) => event.waitUntil(open(worker, event)))
}
