'use strict'

// Draws a formula, a Mermaid diagram or an SVG picture into #stage for the app to take a
// snapshot of. Nothing here reaches the network: the page's CSP allows only its own files.

const MAX_STAGE_SIDE = 4096
let mathRenderSeq = 0

function clearSentinel() {
  const existing = document.getElementById('kettu-sentinel')
  if (existing) existing.remove()
}

function paintSentinel(topPx, color) {
  clearSentinel()
  if (!color) return
  const el = document.createElement('div')
  el.id = 'kettu-sentinel'
  el.style.cssText =
    'position:absolute;left:0;top:' +
    Math.max(0, Math.ceil(topPx)) +
    'px;width:6px;height:6px;background:' +
    color +
    ';pointer-events:none;'
  document.body.appendChild(el)
}

// Mermaid leaves what it measures, and what it fails on, in the page; only the stage may be drawn.
function stage(kind) {
  for (const child of [...document.body.children]) if (child.id !== 'stage') child.remove()
  const element = document.getElementById('stage')
  element.className = kind
  element.removeAttribute('style')
  element.textContent = ''
  return element
}

function size(element) {
  const box = element.getBoundingClientRect()
  return { width: Math.ceil(box.width), height: Math.ceil(box.height) }
}

// KaTeX's fonts load only once a formula uses them, after it was measured with a fallback's
// narrower glyphs; all of them load first, from the app's own files.
let fontsLoaded = null

function loadFonts() {
  if (!fontsLoaded) {
    const allFaces = Promise.all([...document.fonts].map((face) => face.load().catch(() => null)))
    const guard = new Promise((resolve) => setTimeout(resolve, 1500))
    fontsLoaded = Promise.race([allFaces, guard])
  }
  return fontsLoaded
}

// Commands that reach outside the formula stay off, and nothing can grow without bound.
const TEX = { throwOnError: true, trust: false, strict: 'ignore', output: 'html', maxSize: 20, maxExpand: 1000 }

window.kettuMath = async function (tex, display, color, fontSize) {
  const seq = ++mathRenderSeq
  const cleanTex = String(tex || '').trim()
  if (!cleanTex) {
    stage(display ? 'display' : 'math')
    return { ok: false, message: 'Empty formula', start: 0 }
  }
  await loadFonts()
  if (seq !== mathRenderSeq) {
    return { ok: false, message: 'Superseded render', start: -1 }
  }
  const element = stage(display ? 'display' : 'math')
  element.style.color = color
  element.style.fontSize = fontSize + 'px'
  try {
    katex.render(cleanTex, element, { ...TEX, displayMode: display })
  } catch (error) {
    element.textContent = ''
    if (error instanceof katex.ParseError) {
      const start = Number.isInteger(error.position) ? error.position : cleanTex.length
      return { ok: false, message: error.rawMessage || error.message, start }
    }
    return { ok: false, message: String(error), start: 0 }
  }
  if (display) return { ok: true, ...size(element) }
  // A blank box on the baseline says where the text around an inline formula sits.
  const mark = document.createElement('span')
  mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
  element.appendChild(mark)
  const baseline = mark.getBoundingClientRect().top - element.getBoundingClientRect().top
  return { ok: true, ...size(element), baseline }
}

function waitForCompositorCommit() {
  return new Promise((resolve) => {
    const element = document.getElementById('stage')
    if (element) void element.getBoundingClientRect()
    void document.body.offsetHeight
    let done = false
    const finish = (committed) => {
      if (done) return
      done = true
      clearTimeout(fallback)
      resolve(committed)
    }
    const fallback = setTimeout(() => finish(false), 900)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setTimeout(() => finish(true), 16)
      })
    })
  })
}

// Renders an inline formula, adjusts single-sided vertical padding so ImageSpanAlignment.CENTER
// aligns with surrounding prose baseline, paints a per-render sentinel strip below the stage,
// and waits for Chromium to commit the painted frame before ArkTS captures `webPageSnapshot`.
window.kettuInlineMath = async function (tex, color, fontSize, sentinelColor) {
  const outcome = await window.kettuMath(tex, false, color, fontSize)
  if (!outcome || !outcome.ok) return outcome
  const seq = mathRenderSeq
  const element = document.getElementById('stage')
  const safeH = Math.max(1, Math.ceil(outcome.height || 1))
  const baseline = typeof outcome.baseline === 'number' ? outcome.baseline : safeH * 0.78
  const fs = Number(fontSize) || 15
  const delta = 2 * baseline - safeH - 0.56 * fs
  const maxPad = Math.max(4, Math.round(safeH * 0.6))
  let extraTop = 0
  let extraBottom = 0
  if (delta > 0.5) {
    extraBottom = Math.min(Math.ceil(delta), maxPad)
  } else if (delta < -0.5) {
    extraTop = Math.min(Math.ceil(-delta), maxPad)
  }
  if (extraTop > 0 || extraBottom > 0) {
    const computed = window.getComputedStyle(element)
    const baseTop = parseFloat(computed.paddingTop) || 0
    const baseBottom = parseFloat(computed.paddingBottom) || 0
    element.style.paddingTop = (baseTop + extraTop) + 'px'
    element.style.paddingBottom = (baseBottom + extraBottom) + 'px'
  }
  const finalSize = size(element)
  const clampedH = Math.min(Math.max(10, Math.ceil(finalSize.height)), 256)
  paintSentinel(clampedH + 2, sentinelColor)
  const committed = await waitForCompositorCommit()
  if (seq !== mathRenderSeq) {
    return { ok: false, message: 'Superseded render', start: -1 }
  }
  if (!committed) {
    return {
      ok: false,
      message: 'Inline math compositor frame timed out',
      start: -1,
    }
  }
  return {
    ok: true,
    width: finalSize.width,
    height: finalSize.height,
    baseline: baseline + extraTop,
  }
}

// Renders a display-mode formula into the shared off-screen stage with a per-render sentinel strip
// below the formula so ArkTS can snapshot, verify freshness/ink, and crop cleanly.
window.kettuDisplayMath = async function (tex, color, fontSize, sentinelColor) {
  const outcome = await window.kettuMath(tex, true, color, fontSize)
  if (!outcome || !outcome.ok) return outcome
  const seq = mathRenderSeq
  const element = document.getElementById('stage')
  const finalSize = size(element)
  const clampedH = Math.min(Math.max(16, Math.ceil(finalSize.height)), 2048)
  paintSentinel(clampedH + 2, sentinelColor)
  const committed = await waitForCompositorCommit()
  if (seq !== mathRenderSeq) {
    return { ok: false, message: 'Superseded render', start: -1 }
  }
  if (!committed) {
    return {
      ok: false,
      message: 'Display math compositor frame timed out',
      start: -1,
    }
  }
  return {
    ok: true,
    width: finalSize.width,
    height: finalSize.height,
  }
}

let mermaidLoaded = null

function loadMermaid() {
  if (!mermaidLoaded) {
    mermaidLoaded = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'mermaid.min.js'
      script.onload = resolve
      script.onerror = () => {
        mermaidLoaded = null
        script.remove()
        reject(new Error('Mermaid did not load'))
      }
      document.head.appendChild(script)
    })
  }
  return mermaidLoaded
}

// Whether an attribute or inline style value gives a concrete positive length (never a percentage).
function isLength(value) {
  return (
    typeof value === 'string' &&
    /^\s*(\d+\.?\d*|\.\d+)\s*(px|pt|pc|in|cm|mm|q|em|rem|ex|ch)?\s*$/i.test(value) &&
    parseFloat(value) > 0
  )
}

function isPercentageOrAuto(value) {
  return typeof value === 'string' && /^\s*(auto|(\d+\.?\d*|\.\d+)\s*%)\s*$/i.test(value)
}

function parseViewBox(svg) {
  const parts = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number)
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
    return { width: parts[2], height: parts[3] }
  }
  return null
}

// Ensures the root <svg> carries concrete dimensions when rendered inside an auto-sized <img>:
// strips conflicting percentage/auto inline styles and falls back to viewBox or 300x150.
function sizeSvg(svg) {
  const style = svg.style
  const styleWidth = style && style.width ? style.width.trim() : ''
  const styleHeight = style && style.height ? style.height.trim() : ''
  if (style) {
    if (styleWidth && !isLength(styleWidth)) style.removeProperty('width')
    if (styleHeight && !isLength(styleHeight)) style.removeProperty('height')
    if (style.maxWidth && isPercentageOrAuto(style.maxWidth)) style.removeProperty('max-width')
    if (style.maxHeight && isPercentageOrAuto(style.maxHeight)) style.removeProperty('max-height')
    if (style.display === 'none') style.removeProperty('display')
    if (style.visibility === 'hidden') style.removeProperty('visibility')
    if (!svg.getAttribute('style') || !svg.getAttribute('style').trim()) {
      svg.removeAttribute('style')
    }
  }

  const rawW = svg.getAttribute('width')
  const rawH = svg.getAttribute('height')
  const validW = isLength(rawW) ? rawW.trim() : isLength(styleWidth) ? styleWidth : null
  const validH = isLength(rawH) ? rawH.trim() : isLength(styleHeight) ? styleHeight : null
  const box = parseViewBox(svg)

  if (validW && validH) {
    if (!isLength(rawW)) svg.setAttribute('width', validW)
    if (!isLength(rawH)) svg.setAttribute('height', validH)
    return
  }

  if (!validW && !validH) {
    svg.setAttribute('width', String(box ? box.width : 300))
    svg.setAttribute('height', String(box ? box.height : 150))
    return
  }

  const pxNumber = /^\s*(\d+\.?\d*|\.\d+)\s*(px)?\s*$/i
  if (validW && !validH) {
    if (!isLength(rawW)) svg.setAttribute('width', validW)
    const match = pxNumber.exec(validW)
    if (box && match) {
      const computed = Math.max(1, Math.round(((parseFloat(match[1]) * box.height) / box.width) * 100) / 100)
      svg.setAttribute('height', String(computed))
    } else if (box) {
      svg.removeAttribute('height')
    } else {
      svg.setAttribute('height', '150')
    }
  } else if (!validW && validH) {
    if (!isLength(rawH)) svg.setAttribute('height', validH)
    const match = pxNumber.exec(validH)
    if (box && match) {
      const computed = Math.max(1, Math.round(((parseFloat(match[1]) * box.width) / box.height) * 100) / 100)
      svg.setAttribute('width', String(computed))
    } else if (box) {
      svg.removeAttribute('width')
    } else {
      svg.setAttribute('width', '300')
    }
  }
}

let drawn = 0

window.kettuMermaid = async function (code, variables) {
  await loadMermaid()
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    htmlLabels: false,
    theme: 'base',
    themeVariables: variables,
    themeCSS: '.node rect, .node polygon { rx: 8px; ry: 8px; } .cluster rect { rx: 10px; ry: 10px; stroke-dasharray: 4 3; }',
    flowchart: { htmlLabels: false, padding: 14, useMaxWidth: false },
  })
  let svg
  try {
    svg = (await mermaid.render('kettu-mermaid-' + ++drawn, code)).svg
  } catch (error) {
    stage('picture')
    return { ok: false, message: error && error.message ? error.message : String(error) }
  }
  // Prefer strict XML parsing; fall back to HTML parsing when labels include bare <br> tags.
  let root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
  if (!root || root.nodeName !== 'svg' || root.querySelector('parsererror')) {
    root = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg')
  }
  if (!root || root.nodeName.toLowerCase() !== 'svg') return { ok: false, message: '' }
  const box = parseViewBox(root)
  if (box) {
    root.setAttribute('width', String(box.width))
    root.setAttribute('height', String(box.height))
    root.removeAttribute('style')
  } else {
    sizeSvg(root)
  }
  return picture(root)
}

// The block's first <svg>: the HTML parser takes what agents write for a web page, which an
// image's strict XML parser rejects, and serializing gives it back as XML.
window.kettuSvg = async function (code) {
  const svg = new DOMParser().parseFromString(code, 'text/html').querySelector('svg')
  if (!svg) return { ok: false, message: '' }
  sizeSvg(svg)
  return picture(svg)
}

// As an image, none of the SVG's scripts run and nothing it references loads.
async function picture(svg) {
  if (!svg.getAttribute('xmlns')) {
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  }
  let xml = new XMLSerializer().serializeToString(svg)
  if (xml.includes('xlink:') && !xml.includes('xmlns:xlink')) {
    svg.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink')
    xml = new XMLSerializer().serializeToString(svg)
  }
  const element = stage('picture')
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
  try {
    await image.decode()
  } catch {
    return { ok: false, message: '' }
  }
  element.appendChild(image)
  let dims = size(element)
  if (dims.width > MAX_STAGE_SIDE || dims.height > MAX_STAGE_SIDE) {
    const scale = Math.min(MAX_STAGE_SIDE / dims.width, MAX_STAGE_SIDE / dims.height)
    image.style.width = Math.max(1, Math.floor(dims.width * scale)) + 'px'
    image.style.height = Math.max(1, Math.floor(dims.height * scale)) + 'px'
    dims = size(element)
  }
  const title = svg.querySelector('title')
  return { ok: true, ...dims, title: title ? title.textContent.trim() : null }
}

// Waits until WebKit has committed the updated viewport bounds to the WebContent process
// and completed layout/paint frames before taking an off-screen snapshot.
window.kettuWaitForPaint = function (minWidth, minHeight) {
  return new Promise((resolve) => {
    const targetW = Math.max(1, Math.ceil(Number(minWidth) || 0))
    const targetH = Math.max(1, Math.ceil(Number(minHeight) || 0))
    const startAt = performance.now()
    const deadline = startAt + 800
    let finished = false
    let painting = false
    let pollTimer = null

    const cleanup = () => {
      window.removeEventListener('resize', check)
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', check)
      }
      if (pollTimer !== null) {
        clearTimeout(pollTimer)
        pollTimer = null
      }
    }

    const finish = (matched) => {
      if (finished) return
      finished = true
      cleanup()
      resolve({
        matched,
        width: window.innerWidth || document.documentElement.clientWidth || 0,
        height: window.innerHeight || document.documentElement.clientHeight || 0,
        scale: window.visualViewport ? window.visualViewport.scale : 1,
      })
    }

    const waitFrames = (matched) => {
      if (painting || finished) return
      painting = true
      cleanup()
      if (!matched) {
        finish(false)
        return
      }
      waitForCompositorCommit().then((committed) => finish(Boolean(committed)))
    }

    const check = () => {
      if (finished || painting) return
      const vw = window.innerWidth || document.documentElement.clientWidth || 0
      const vh = window.innerHeight || document.documentElement.clientHeight || 0
      const sw = document.documentElement.scrollWidth || vw
      const sh = document.documentElement.scrollHeight || vh
      const scale = window.visualViewport ? window.visualViewport.scale : 1
      const sizeMatched = vw >= targetW - 1 && vh >= targetH - 1 && Math.abs(scale - 1) < 0.02
      if (sizeMatched) {
        waitFrames(true)
        return
      }
      const now = performance.now()
      // If the host window clamps viewport dimensions below a wide/tall formula, proceed once
      // the full-page scrollable layout covers the requested bounds (sentinel verification guards freshness).
      if (now - startAt >= 160 && sw >= targetW - 1 && sh >= targetH - 1 && Math.abs(scale - 1) < 0.02) {
        waitFrames(true)
        return
      }
      if (now >= deadline) {
        waitFrames(false)
        return
      }
      pollTimer = setTimeout(check, 16)
    }

    window.addEventListener('resize', check)
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', check)
    }
    check()
  })
}

// Asynchronous WebMessagePort RPC bridge for HarmonyOS ArkWeb (`WebviewController.runJavaScript`
// does not await JS Promises and serializes pending Promises as `"null"`).
window.addEventListener('message', (event) => {
  if (event.data !== '__kettu_render_port__' || !event.ports || !event.ports[0]) return
  const port = event.ports[0]
  port.onmessage = async (msgEvent) => {
    let req
    try {
      req = typeof msgEvent.data === 'string' ? JSON.parse(msgEvent.data) : msgEvent.data
    } catch {
      return
    }
    if (!req || typeof req.id !== 'number') return
    try {
      let result
      if (req.cmd === 'math') {
        result = await window.kettuMath(String(req.tex || ''), Boolean(req.display), String(req.color || '#1F1F1F'), Number(req.fontSize) || 16)
      } else if (req.cmd === 'inlineMath') {
        result = await window.kettuInlineMath(
          String(req.tex || ''),
          String(req.color || '#1F1F1F'),
          Number(req.fontSize) || 16,
          typeof req.sentinel === 'string' ? req.sentinel : '',
        )
      } else if (req.cmd === 'displayMath') {
        result = await window.kettuDisplayMath(
          String(req.tex || ''),
          String(req.color || '#1F1F1F'),
          Number(req.fontSize) || 16,
          typeof req.sentinel === 'string' ? req.sentinel : '',
        )
      } else if (req.cmd === 'mermaid') {
        result = await window.kettuMermaid(String(req.code || ''), req.variables || {})
      } else if (req.cmd === 'svg') {
        result = await window.kettuSvg(String(req.code || ''))
      } else if (req.cmd === 'waitForPaint') {
        const painted = await window.kettuWaitForPaint(req.minWidth, req.minHeight)
        const synced = Boolean(painted && painted.matched)
        result = {
          ok: synced,
          width: painted && painted.width ? painted.width : 0,
          height: painted && painted.height ? painted.height : 0,
          message: synced ? undefined : 'Viewport paint synchronization timed out',
          start: -1,
        }
      } else {
        result = { ok: false, message: 'Unknown render command: ' + String(req.cmd), start: -1 }
      }
      port.postMessage(JSON.stringify({
        type: 'rpc_result',
        id: req.id,
        result: result || { ok: false, message: 'Empty renderer result', start: -1 },
      }))
    } catch (error) {
      port.postMessage(JSON.stringify({
        type: 'rpc_result',
        id: req.id,
        result: {
          ok: false,
          message: error && error.message ? error.message : String(error),
          start: -1,
        },
      }))
    }
  }
  if (typeof port.start === 'function') {
    port.start()
  }
  port.postMessage(JSON.stringify({ type: 'port_ready' }))
})
