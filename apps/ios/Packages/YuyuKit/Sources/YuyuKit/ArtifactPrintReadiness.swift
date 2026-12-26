extension ArtifactPrintPlan {
  /// Observe the rendered document in an isolated world. Force lazy images below the fold to decode,
  /// and let asynchronous charts finish drawing even when they never change the surrounding DOM.
  public static let readyScript = """
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    let changed = true, previous = '', stable = 0
    const observer = new MutationObserver(() => { changed = true })
    observer.observe(document.documentElement, { subtree:true, childList:true, attributes:true, characterData:true })
    const probe = document.createElement('canvas')
    probe.width = probe.height = 32
    const ctx = probe.getContext('2d', { willReadFrequently:true })
    const decoded = new WeakMap()
    try {
      while (document.readyState === 'complete') {
        changed = false
        for (const image of document.images) {
          if (!image.currentSrc && !image.hasAttribute('src') && !image.hasAttribute('srcset')) {
            if (image.hasAttribute('data-src') || image.offsetWidth) changed = true
            continue
          }
          if (image.loading === 'lazy') image.loading = 'eager'
          if (decoded.get(image) !== image.currentSrc || !image.complete) {
            await image.decode()
            decoded.set(image, image.currentSrc)
          }
        }
        await document.fonts.ready
        await frame()
        if ([...document.fonts].some(font => font.status === 'error')) return false
        const busy = document.querySelector('[aria-busy="true"]') || document.getAnimations().some(a =>
          a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))
        let signature = document.documentElement.scrollHeight + ':' + document.documentElement.scrollWidth
        let pending = false
        for (const canvas of document.querySelectorAll('canvas')) {
          if (!canvas.offsetWidth || !canvas.offsetHeight || !canvas.width || !canvas.height) continue
          ctx.clearRect(0,0,32,32)
          ctx.drawImage(canvas,0,0,32,32)
          if (!ctx.getImageData(0,0,32,32).data.some(v => v)) pending = true
          signature += probe.toDataURL()
        }
        if (changed || busy || pending || signature !== previous) stable = 0
        else if (++stable >= 3) return true
        previous = signature
      }
      return false
    } finally { observer.disconnect() }
    """
}
