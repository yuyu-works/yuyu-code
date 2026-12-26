import type { PluginFrameSaid } from '../plugin-views'

interface FrameRequests {
  open(): Promise<void>
  say(message: string, clicked: boolean): Promise<PluginFrameSaid>
  close(): void
}

/** The window's registration and one retry for a page the host forgot on reconnect. */
export function createFrameDelivery(request: FrameRequests) {
  let closed = false
  let opened: Promise<void> | null = null

  function open(): void {
    if (closed) return
    opened = request.open()
    opened.catch(() => {})
  }

  async function say(message: string, clicked: boolean): Promise<PluginFrameSaid | null> {
    const ask = async (first: boolean) => {
      if (closed) return null
      const opening = opened
      try {
        await opening
      } catch {
        if (closed) return null
        // Only this request may have failed, so the first message that needs it tries again.
        if (opened === opening) open()
        await opened
      }
      if (closed) return null
      // A retry, including one after a failed registration, is not a fresh user action.
      return request.say(message, first && clicked && opened === opening)
    }
    const result = await ask(true)
    if (closed || !result) return null
    if (result.ok || result.error.code !== 'not_found') return result
    open()
    return ask(false)
  }

  return {
    open,
    reopen: () => {
      if (opened) open()
    },
    say,
    close: () => {
      if (closed) return
      closed = true
      request.close()
    },
  }
}
