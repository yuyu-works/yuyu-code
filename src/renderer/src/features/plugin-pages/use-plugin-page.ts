// One open page of a plugin: the instance the host keeps for this window, the tree its script last
// gave, what the user typed into it and the actions it runs. A read that a newer one overtook, or
// that the host refuses as another window's, never replaces what is on screen.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { pageActionFields } from '@shared/plugin-pages'
import type {
  PageNode,
  PageParams,
  PageValues,
  PageWidthClass,
  PluginPageActionResult,
  PluginPageData,
  PluginPageError,
} from '@shared/plugin-pages'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { PageDraft } from './page-draft'
import { onPluginPageInvalidated } from './page-events'

export type PageState =
  | { status: 'loading' }
  | { status: 'error'; error: PluginPageError }
  | {
      status: 'ready'
      data: PluginPageData
      fields: ReturnType<typeof pageActionFields>
      revision: number
      problem?: PluginPageError
    }

export interface PageTarget {
  hostId: string | null
  pluginId: string
  pageId: string
  params: PageParams
}

type Value = PageValues[string]

/** Every field a tree draws, with the value it starts at. */
function fieldDefaults(nodes: readonly PageNode[] = [], out: PageValues = {}): PageValues {
  for (const node of nodes) {
    switch (node.type) {
      case 'section':
      case 'stack':
      case 'toolbar':
      case 'form':
        fieldDefaults(node.children, out)
        break
      case 'fieldRow':
      case 'dialog':
        if (node.children) fieldDefaults(node.children, out)
        break
      case 'textInput':
      case 'textArea':
        out[node.id] = node.value ?? ''
        break
      case 'numberField':
        out[node.id] = node.value ?? node.min ?? 0
        break
      case 'switch':
        out[node.id] = node.value ?? false
        break
      case 'select':
      case 'segmented':
        out[node.id] = node.value ?? node.options.find((option) => !option.disabled)?.value ?? ''
        break
      case 'tabs':
        out[node.id] = node.value
        break
      case 'mediaPicker':
        out[node.id] = node.items.map((item) => item.ref)
        break
      case 'optionsPopover':
        for (const group of node.groups) {
          out[group.id] =
            group.value ?? group.options.find((option) => !option.disabled)?.value ?? ''
        }
        break
      case 'profilePicker':
        out[node.id] = node.value ?? node.items.find((item) => item.available)?.id ?? ''
        break
      case 'imageComposer':
        out[node.id] = node.value ?? ''
        if (node.media) out[node.media.id] = node.media.items.map((item) => item.ref)
        if (node.options) fieldDefaults([{ type: 'optionsPopover', ...node.options }], out)
        if (node.profile) fieldDefaults([{ type: 'profilePicker', ...node.profile }], out)
        break
      default:
        break
    }
  }
  return out
}

function defaultsOf(data: PluginPageData): PageValues {
  return fieldDefaults([...(data.aside ?? []), ...data.body])
}

function promptIds(nodes: readonly PageNode[]): string[] {
  return nodes.flatMap((node) => {
    if (node.type === 'imageComposer') return [node.id]
    return 'children' in node && node.children ? promptIds(node.children) : []
  })
}

export interface PageHandle {
  state: PageState
  values: PageValues
  /** The action running now, which disables the page's other buttons until it answers. */
  busy: string | null
  refreshing: boolean
  setValue(id: string, value: Value): void
  discard(nodes: readonly PageNode[]): void
  run(action: string, extra?: { item?: string; values?: PageValues; next?: boolean }): void
  reload(): void
  mediaUrl(ref: string): Promise<string | null>
}

export function usePluginPage(
  target: PageTarget,
  widthClass: PageWidthClass,
  options: { visible: boolean; onOpen(page: string, params: PageParams): void },
): PageHandle {
  const { t } = useTranslation('plugin-pages')
  const { hostId, pluginId, pageId, params } = target
  const [state, setState] = useState<PageState>({ status: 'loading' })
  const [values, setValues] = useState<PageValues>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const instance = useRef<string | null>(null)
  const [draft] = useState(() => new PageDraft())
  const prompts = useRef(new Set<string>())
  const seq = useRef(0)
  const width = useRef(widthClass)
  const pending = useRef(false)
  const visible = useRef(options.visible)
  const onOpen = useRef(options.onOpen)
  const valuesRef = useRef(values)
  const busyRef = useRef(busy)
  const media = useRef(new Map<string, Promise<string | null>>())
  const mounted = useRef(true)

  useEffect(() => {
    width.current = widthClass
  }, [widthClass])

  useEffect(() => {
    visible.current = options.visible
    onOpen.current = options.onOpen
  }, [options.visible, options.onOpen])

  const replaceValues = useCallback((next: PageValues) => {
    valuesRef.current = next
    setValues(next)
  }, [])

  const close = useCallback(
    (id: string) => {
      void hostAt(hostId, 'plugins.pageClose', { pluginId, instance: id }).catch(() => {})
    },
    [hostId, pluginId],
  )

  const read = useCallback(
    async (initialFresh: boolean, cursor?: string) => {
      let fresh = initialFresh
      for (let attempt = 0; attempt < 2; attempt++) {
        const mine = ++seq.current
        if (fresh) {
          instance.current = null
          media.current.clear()
        }
        setRefreshing(!fresh)
        try {
          const existing = instance.current
          const reply = await hostAt(hostId, 'plugins.pageData', {
            pluginId,
            pageId,
            widthClass: width.current,
            ...(existing ? { instance: existing } : { params }),
            ...(existing && cursor !== undefined ? { cursor } : {}),
          })
          if (!mounted.current || mine !== seq.current) {
            // Cleanup could not close an instance whose id was still in flight.
            if (!existing && reply.instance) close(reply.instance)
            return
          }
          instance.current = reply.instance || instance.current
          const { result } = reply
          if (result.ok) {
            const { body, aside = [] } = result.data
            for (const id of promptIds([...aside, ...body])) prompts.current.add(id)
            replaceValues(draft.merge(valuesRef.current, defaultsOf(result.data), prompts.current))
            setState({
              status: 'ready',
              data: result.data,
              fields: pageActionFields(result.data),
              revision: reply.revision,
            })
            setRefreshing(false)
            return
          }
          if (result.error.code === 'gone' && !fresh) {
            // The host forgot this window's page, or the plugin changed: open it again.
            fresh = true
            continue
          }
          if (result.error.code !== 'stale') {
            setState((current) =>
              current.status === 'ready'
                ? { ...current, problem: result.error }
                : { status: 'error', error: result.error },
            )
          }
        } catch (error) {
          if (!mounted.current || mine !== seq.current) return
          const failed: PluginPageError = { code: 'failed', detail: errorMessage(error) }
          setState((current) =>
            current.status === 'ready'
              ? { ...current, problem: failed }
              : { status: 'error', error: failed },
          )
        }
        if (mounted.current && mine === seq.current) setRefreshing(false)
        return
      }
    },
    [hostId, pluginId, pageId, params, close, draft, replaceValues],
  )

  useEffect(() => {
    mounted.current = true
    const start = ++seq.current
    queueMicrotask(() => {
      if (mounted.current && start === seq.current) void read(true)
    })
    return () => {
      mounted.current = false
      if (instance.current) close(instance.current)
      instance.current = null
    }
  }, [read, close])

  const reload = useCallback(() => {
    void read(false)
  }, [read])

  useEffect(
    () =>
      onPluginPageInvalidated(hostId, (plugin = pluginId, page = pageId) => {
        if (plugin !== pluginId || page !== pageId) return
        if (visible.current) reload()
        else pending.current = true
      }),
    [hostId, pluginId, pageId, reload],
  )

  useEffect(() => {
    if (options.visible && pending.current) {
      pending.current = false
      queueMicrotask(() => {
        if (mounted.current) reload()
      })
    }
  }, [options.visible, reload])

  const setValue = useCallback(
    (id: string, value: Value) => {
      draft.edit(id)
      replaceValues({ ...valuesRef.current, [id]: value })
    },
    [draft, replaceValues],
  )

  const discard = useCallback(
    (nodes: readonly PageNode[]) => {
      const defaults = fieldDefaults(nodes)
      draft.discard(Object.keys(defaults))
      replaceValues({ ...valuesRef.current, ...defaults })
    },
    [draft, replaceValues],
  )

  const run = useCallback<PageHandle['run']>(
    (action, extra = {}) => {
      if (state.status !== 'ready' || state.problem || busyRef.current !== null) return
      const id = instance.current
      if (!id) return
      const key = `${action}:${extra.item ?? ''}`
      busyRef.current = key
      setBusy(key)
      const sent = draft.send(valuesRef.current, {
        fields: state.fields.get(action),
        values: extra.values,
      })
      const cursor = extra.next ? state.data.next : undefined
      const actionId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `act_${crypto.randomUUID().replace(/-/g, '')}`
          : `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
      void hostAt(hostId, 'plugins.pageAction', {
        pluginId,
        instance: id,
        revision: state.revision,
        action,
        actionId,
        values: sent.values,
        ...(extra.item === undefined ? {} : { item: extra.item }),
      })
        .then(({ result }) => {
          if (!mounted.current || instance.current !== id) return
          if (!result.ok) {
            if (result.error.code === 'stale' || result.error.code === 'gone') {
              toast(t('action.changed'), undefined, { tone: 'warning' })
              void read(result.error.code === 'gone')
              return
            }
            toast(t(`error.${result.error.code}`), undefined, {
              tone: 'warning',
              description: t(`errorDescription.${result.error.code}`),
            })
            return
          }
          const value: PluginPageActionResult = result.value
          sent.settle()
          if (value.notice) toast(value.notice, undefined, { tone: 'success' })
          if (value.open) onOpen.current(value.open.page, value.open.params ?? {})
          else if (value.refresh !== false) void read(false, cursor)
        })
        .catch(() => {
          if (mounted.current) {
            toast(t('error.failed'), undefined, {
              tone: 'warning',
              description: t('errorDescription.failed'),
            })
          }
        })
        .finally(() => {
          if (!mounted.current) return
          busyRef.current = null
          setBusy(null)
        })
    },
    [state, hostId, pluginId, draft, read, t],
  )

  const mediaUrl = useCallback(
    (ref: string) => {
      const id = instance.current
      if (!id) return Promise.resolve(null)
      let found = media.current.get(ref)
      if (!found) {
        found = hostAt(hostId, 'plugins.pageMedia', { pluginId, instance: id, ref })
          .then((reply) => reply?.dataUrl ?? null)
          .catch(() => null)
        media.current.set(ref, found)
      }
      return found
    },
    [hostId, pluginId],
  )

  return {
    state,
    values,
    busy,
    refreshing,
    setValue,
    discard,
    run,
    reload,
    mediaUrl,
  }
}
