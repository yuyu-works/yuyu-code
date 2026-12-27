import WebKit

extension ArtifactPrintPlan {
  /// Only the page world knows which board started deferred work. It can delay or veto a
  /// capture, but the isolated probe still owns the measurements and the result.
  @MainActor public static func printActivity(legacy: Bool) -> WKUserScript {
    let source = #"""
      (() => {
        let activeBoard
        const owner = () => document.currentScript?.closest('[data-page]') || activeBoard
        const applies = (board, root) => !board || root === document.body || root === board
        const failed = new Set()
        window.addEventListener('error', event => {
          const script = event.target
          if (script?.localName === 'script' && script.src) failed.add(script.closest('[data-page]'))
        }, true)
        window.addEventListener('yuyu-print-failed', event => {
          for (const board of failed) if (applies(board, event.target)) event.preventDefault()
        }, true)

        // Native scheme tasks have no board identity. In a shared document, follow detached
        // images until load and requests through consumption of their bodies.
        const pending = new Map()
        if (\#(legacy)) {
          const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
          Object.defineProperty(HTMLImageElement.prototype, 'src', {
            ...src,
            set(value) {
              src.set.call(this, value)
              if (this.isConnected || !value) {
                pending.delete(this)
                return
              }
              pending.set(this, owner())
              const end = () => {
                pending.delete(this)
                this.removeEventListener('load', end)
                this.removeEventListener('error', end)
              }
              this.addEventListener('load', end)
              this.addEventListener('error', end)
            }
          })
          const watch = (promise, board) => {
            pending.set(promise, board)
            return promise.finally(() => pending.delete(promise))
          }
          const responses = new WeakMap()
          const fetch = window.fetch
          window.fetch = function(...args) {
            const board = owner()
            return watch(fetch(...args).then(response => {
              responses.set(response, board)
              return response
            }), board)
          }
          for (const name of ['text', 'json', 'blob', 'arrayBuffer', 'formData', 'bytes']) {
            const read = Response.prototype[name]
            if (!read) continue
            Response.prototype[name] = function(...args) {
              const result = read.apply(this, args)
              return responses.has(this) ? watch(result, responses.get(this)) : result
            }
          }
          const send = XMLHttpRequest.prototype.send
          XMLHttpRequest.prototype.send = function(...args) {
            pending.set(this, owner())
            this.addEventListener('loadend', () => pending.delete(this), {once:true})
            try { return send.apply(this, args) } catch (error) { pending.delete(this); throw error }
          }
        }

        const schedule = window.setTimeout
        const timers = new Map()
        window.setTimeout = function(callback, delay, ...args) {
          if (typeof callback !== 'function') return schedule(callback, delay, ...args)
          const board = owner()
          const id = schedule(function(...values) {
            timers.delete(id)
            const previous = activeBoard
            activeBoard = board
            try { return Reflect.apply(callback, this, values) } finally { activeBoard = previous }
          }, delay, ...args)
          timers.set(id, {board, delay})
          return id
        }
        // Both clear methods share the timer ID space. Intervals themselves can run forever.
        for (const name of ['clearTimeout', 'clearInterval']) {
          const clear = window[name]
          window[name] = function(id) {
            timers.delete(Number(id))
            clear(id)
          }
        }
        window.addEventListener('yuyu-print-pending', event => {
          const root = event.target
          for (const [resource, board] of pending) {
            // Once inserted, the isolated probe checks the image in its actual DOM position.
            if (resource.isConnected) continue
            if (applies(board, root)) return event.preventDefault()
          }
          let deferred = false
          for (const {board, delay} of timers.values()) {
            if (!applies(board, root)) continue
            if (!(delay > 5000)) return event.preventDefault()
            deferred = true
          }
          // Ignore distant fallbacks and cleanup only after content beyond a heading appeared.
          if (!deferred) return
          const text = root.innerText.trim()
          const heading = root.querySelector('h1,h2,h3,h4,h5,h6')
          if (text && text !== heading?.innerText.trim()) return
          if (![...root.querySelectorAll('img,svg,canvas,video')].some(el => el.getClientRects().length))
            event.preventDefault()
        }, true)
      })()
      """#
    return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page)
  }

  /// Run in the isolated client world after main-frame load. An empty array keeps the planned
  /// viewport. Only an unsized legacy board supplies a document-space crop. False means failure.
  public static let readyScript = #"""
    const board = index > 0
    const row = group ? 'body > :nth-child(' + group + ' of [data-page-group])' : 'body'
    const select = () => board
      ? document.querySelector(row + ' > :nth-child(' + index + ' of [data-page])')
      : document.body
    const root = select()
    if (!root) return false

    // Background WebKit views can suppress every animation frame. The timer only schedules
    // another inspection. Neither it nor the native deadline grants permission to print.
    const tick = () => new Promise(resolve => {
      let frame
      const timer = setTimeout(() => { if (frame) cancelAnimationFrame(frame); resolve() }, 100)
      if (typeof requestAnimationFrame === 'function')
        frame = requestAnimationFrame(() => { clearTimeout(timer); resolve() })
    })
    const visible = element => {
      if (getComputedStyle(element).visibility !== 'visible') return false
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.opacity === '0' || style.contentVisibility === 'hidden') return false
      }
      return true
    }
    const loadFonts = async () => {
      if (!document.fonts.size) return
      const fonts = new Map()
      const text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (text.nextNode()) {
        const node = text.currentNode
        if (!node.data.trim() || !visible(node.parentElement)) continue
        const style = getComputedStyle(node.parentElement)
        const font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ')
        fonts.set(font, (fonts.get(font) || '') + node.data)
      }
      for (const [font, text] of fonts) await document.fonts.load(font, text)
    }

    const probe = document.createElement('canvas')
    probe.width = probe.height = 32
    const ctx = probe.getContext('2d', { willReadFrequently:true })
    const decoded = new WeakMap()
    const start = performance.now()
    // Keep the startup grace for scripts driven by other events, without slowing static pages.
    const initialQuiet = document.scripts.length ? 1600 : 0
    let changed = true, previous = '', stable = 0, lastChange = start
    const observer = new MutationObserver(() => { changed = true })
    observer.observe(root, { subtree:true, childList:true, attributes:true, characterData:true })
    try {
      while (document.readyState === 'complete' && performance.now() - start < 28000) {
        await tick()
        if (select() !== root || !root.isConnected ||
            !root.dispatchEvent(new Event('yuyu-print-failed', {cancelable:true}))) return false
        let pending = !visible(root)
        for (const image of root.querySelectorAll('img')) {
          if (!visible(image)) continue
          if (image.loading === 'lazy') image.loading = 'eager'
          const empty = !image.currentSrc && !image.getAttribute('src') && !image.srcset
          if (empty && !document.scripts.length && !image.closest('picture')) return false
          if (!image.complete || empty) {
            pending = true
            continue
          }
          if (!image.naturalWidth) return false
          if (decoded.get(image) !== image.currentSrc) {
            const source = image.currentSrc
            await image.decode()
            decoded.set(image, source)
            changed = true
          }
        }
        if (changed) {
          changed = false
          stable = 0
          lastChange = performance.now()
          await loadFonts()
        }
        // Keep loading lazy images while deferred scripts are pending. A heading alone can stay
        // unchanged for seconds. Require fresh stable samples once the last callback has run.
        const busy = !root.dispatchEvent(new Event('yuyu-print-pending', {cancelable:true})) ||
          root.matches('[aria-busy="true"]') ||
          [...root.querySelectorAll('[aria-busy="true"]')].some(visible) ||
          root.getAnimations({subtree:true}).some(animation =>
            animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime) &&
            animation.effect.target && visible(animation.effect.target))
        const box = root.getBoundingClientRect()
        const crop = board && !/^\s*\d{1,5}\s*[xX\u00d7]\s*\d{1,5}\s*$/.test(root.dataset.pageSize || '')
          ? [box.left + scrollX, box.top + scrollY, box.width, box.height] : []
        let signature = [root.scrollWidth, root.scrollHeight, box.width, box.height, ...crop].join(':')
        if (!board) signature += ':' + performance.getEntriesByType('resource').length
        for (const canvas of root.querySelectorAll('canvas')) {
          if (!visible(canvas) || !canvas.offsetWidth || !canvas.offsetHeight || !canvas.width || !canvas.height) continue
          ctx.clearRect(0,0,32,32)
          ctx.drawImage(canvas,0,0,32,32)
          if (!ctx.getImageData(0,0,32,32).data.some(v => v)) pending = true
          signature += probe.toDataURL()
        }
        const now = performance.now()
        if (pending || changed || busy || signature !== previous) {
          stable = 0
          lastChange = now
        } else if (++stable >= 3 && now - lastChange >= 200 && now - start >= initialQuiet) {
          if (!board && initialQuiet && !root.innerText.trim() && !root.querySelector('img,svg,canvas,video') &&
              ![...root.children].some(el => el.getBoundingClientRect().height > 0)) continue
          if (select() === root) return crop
        }
        previous = signature
      }
      return false
    } catch {
      return false
    } finally {
      observer.disconnect()
    }
    """#
}
