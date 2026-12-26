import { randomUUID } from 'node:crypto'
import { BROWSER_DIALOG_LIMITS } from '@shared/browser'

/**
 * Electron replaces prompt in the top frame's page and preload worlds. A separate inspector
 * world still has Blink's native prompt, so Chromium can pause the caller and report the
 * dialog over CDP. DOM dispatch is synchronous and carries only strings back to the page.
 * Subframes have no Electron preload in these views and keep their native prompt.
 */
export function installPrompt(debuggerSession: Electron.Debugger, runImmediately: boolean): void {
  const request = randomUUID()
  const reply = randomUUID()
  const { message, defaultPrompt } = BROWSER_DIALOG_LIMITS
  const isolated = `(() => {
    if (window !== top) return
    window.addEventListener('${request}', (event) => {
      event.stopImmediatePropagation()
      const input = event.detail
      if (!Array.isArray(input) || input.length !== 2 ||
          typeof input[0] !== 'string' || typeof input[1] !== 'string') return
      const detail = window.prompt(input[0].slice(0, ${message}), input[1].slice(0, ${defaultPrompt}))
      window.dispatchEvent(new CustomEvent('${reply}', { detail }))
    })
  })()`
  const page = `(() => {
    if (window !== top) return
    const request = '${request}'
    const reply = '${reply}'
    const PromptEvent = CustomEvent
    const send = window.dispatchEvent.bind(window)
    const listen = window.addEventListener.bind(window)
    const remove = window.removeEventListener.bind(window)
    window.prompt = function prompt(message = '', value = '') {
      const detail = [String(message).slice(0, ${message}), String(value).slice(0, ${defaultPrompt})]
      let answer = null
      const receive = (event) => {
        event.stopImmediatePropagation()
        if (typeof event.detail === 'string') answer = event.detail
      }
      listen(reply, receive)
      try {
        send(new PromptEvent(request, { detail }))
        return answer
      } finally {
        remove(reply, receive)
      }
    }
  })()`

  // Register both before loadURL. If the isolated script is unavailable the caller gets null.
  const scripts = [{ source: isolated, worldName: 'kettu-prompt' }, { source: page }]
  for (const script of scripts) {
    void debuggerSession
      .sendCommand('Page.addScriptToEvaluateOnNewDocument', { ...script, runImmediately })
      .catch(() => {})
  }
}
