extension ArtifactPrintPlan {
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
    // Scripted pages can initially paint just their heading. Observe a longer quiet interval
    // before accepting that first layout and restart settling on resource or drawing changes.
    const initialQuiet = document.scripts.length ? 1600 : 0
    let changed = true, previous = '', stable = 0, lastChange = start
    const observer = new MutationObserver(() => { changed = true })
    observer.observe(root, { subtree:true, childList:true, attributes:true, characterData:true })
    try {
      while (document.readyState === 'complete' && performance.now() - start < 28000) {
        await tick()
        if (select() !== root || !root.isConnected) return false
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
        const busy = root.matches('[aria-busy="true"]') ||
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
