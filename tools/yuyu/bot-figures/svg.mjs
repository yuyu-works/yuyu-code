// Turns a figure the desktop app renders (its static markup: SVG layers and the few HTML layers
// monster.css styles) into drawing operations the phone apps run: fills, strokes and the felt's
// images, in the figure's grid, with colors that name the palette's part. What only moves the
// figure (hover, reactions, loops) is left out; each state is drawn at rest.
import {
  bounds,
  ellipsePath,
  IDENTITY,
  lengthScale,
  multiply,
  parseTransform,
  rectPath,
  segments,
  translate,
  write,
} from './paths.mjs'

/* ---------- Markup ---------- */

const ENTITIES = { quot: '"', amp: '&', lt: '<', gt: '>', '#x27': "'", '#39': "'" }
const unescape = (text) => text.replace(/&(quot|amp|lt|gt|#x27|#39);/g, (_, name) => ENTITIES[name])

/** React's static markup as a tree of { tag, attrs, children }. */
export function parseMarkup(html) {
  const root = { tag: '#root', attrs: {}, children: [] }
  const stack = [root]
  for (const [, close, tag, rest, selfClose] of html.matchAll(
    /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>/g,
  )) {
    if (close) {
      const open = stack.pop()
      if (open?.tag !== tag) throw new Error(`Unbalanced </${tag}>`)
      continue
    }
    const attrs = {}
    for (const [, name, value] of rest.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) {
      attrs[name] = value === undefined ? '' : unescape(value)
    }
    const node = { tag, attrs, children: [] }
    stack.at(-1).children.push(node)
    if (!selfClose) stack.push(node)
  }
  if (stack.length !== 1) throw new Error('Unclosed markup')
  return root
}

const classes = (node) => new Set((node.attrs.class ?? '').split(/\s+/).filter(Boolean))

function styleOf(node) {
  const style = {}
  for (const part of (node.attrs.style ?? '').split(';')) {
    const at = part.indexOf(':')
    if (at > 0) style[part.slice(0, at).trim()] = part.slice(at + 1).trim()
  }
  return style
}

/* ---------- Colors ---------- */

/**
 * A color as the apps mix it: `w` of a palette's part (`role`) plus a fixed rest, each channel
 * 0 to 1. A fixed color has no role.
 */
const fixed = (rgb) => ({ role: null, w: 0, rest: rgb })

function hex(text) {
  const m = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(text)
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
}

function splitTop(text) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (text[i] === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

function mix(a, wa, b, wb) {
  if (a.role && b.role && a.role !== b.role) {
    throw new Error(`Cannot mix ${a.role} with ${b.role}`)
  }
  return {
    role: a.role ?? b.role,
    w: a.w * wa + b.w * wb,
    rest: a.rest.map((n, i) => n * wa + b.rest[i] * wb),
  }
}

/**
 * Reads the figures' colors: hex, var() of the tokens or of a palette's part, and color-mix in
 * srgb, which stays linear in the palette's color.
 */
export function colorReader({ tokens, roles, defined }) {
  const read = (text) => {
    text = text.trim()
    const rgb = hex(text)
    if (rgb) return fixed(rgb)
    const v = /^var\((--[\w-]+)\)$/.exec(text)
    if (v) {
      const name = v[1]
      if (roles[name]) return { role: roles[name], w: 1, rest: [0, 0, 0] }
      if (defined[name]) return read(defined[name])
      if (tokens[name]) return read(tokens[name])
      throw new Error(`Unknown color ${name}`)
    }
    const m = /^color-mix\(\s*in srgb\s*,(.*)\)$/s.exec(text)
    if (m) {
      const [first, second] = splitTop(m[1]).map((part) => {
        const p = /^(.*?)\s+(\d+(?:\.\d+)?)%$/.exec(part)
        return p ? { color: read(p[1]), k: Number(p[2]) / 100 } : { color: read(part), k: null }
      })
      let ka = first.k
      let kb = second.k
      if (ka === null && kb === null) ka = kb = 0.5
      else if (ka === null) ka = 1 - kb
      else if (kb === null) kb = 1 - ka
      const sum = ka + kb
      return mix(first.color, ka / sum, second.color, kb / sum)
    }
    throw new Error(`Unsupported color ${text}`)
  }
  return read
}

const channel = (n) =>
  Math.round(Math.min(1, Math.max(0, n)) * 255)
    .toString(16)
    .padStart(2, '0')

/** A color as the apps read it: '#rrggbb', or [part, weight, '#rrggbb' of the fixed rest]. */
export function writeColor({ role, w, rest }) {
  const tail = `#${rest.map(channel).join('')}`
  return role ? [role, Math.round(w * 10000) / 10000, tail] : tail
}

/* ---------- The figure ---------- */

const CONTAINERS = ['ym-figure', 'ym-hv', 'ym-rx', 'ym-fig', 'ym-body', 'ym-slump']
const num = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value))
const round = (n, k = 1000) => Math.round(n * k) / k

/** Whether a shape's outline has no area, as a line to stroke does. */
function flat(list) {
  const points = []
  for (const [, ...n] of list) for (let i = 0; i < n.length; i += 2) points.push([n[i], n[i + 1]])
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]
    const [x2, y2] = points[(i + 1) % points.length]
    area += x1 * y2 - x2 * y1
  }
  return Math.abs(area) < 1e-6
}

function shape(node) {
  const a = node.attrs
  if (node.tag === 'path') return segments(a.d)
  if (node.tag === 'circle')
    return ellipsePath(num(a.cx, 0), num(a.cy, 0), num(a.r, 0), num(a.r, 0))
  if (node.tag === 'ellipse') {
    return ellipsePath(num(a.cx, 0), num(a.cy, 0), num(a.rx, 0), num(a.ry, 0))
  }
  if (node.tag === 'rect') {
    const rx = a.rx ?? a.ry ?? 0
    const ry = a.ry ?? a.rx ?? 0
    return rectPath(num(a.x, 0), num(a.y, 0), num(a.width, 0), num(a.height, 0), num(rx), num(ry))
  }
  return null
}

/**
 * Compiles one figure. Returns its square of the grid, the opacity of its body when paused, and
 * its layers as lists of operations: `fig` (the figure itself, faded together) and `over` (what
 * floats beside it).
 */
export function compileFigure(html, { color, css, feltPad }) {
  const root = parseMarkup(html)
  const defs = new Map()
  let view = null
  const visit = (node) => {
    if (node.tag === 'clipPath' || node.tag === 'linearGradient') defs.set(node.attrs.id, node)
    if (node.tag === 'svg' && node.attrs.viewBox && !classes(node).has('ym-defs')) {
      const box = node.attrs.viewBox.split(/\s+/).map(Number)
      if (box[2] !== box[3]) throw new Error(`A layer that is not square: ${node.attrs.viewBox}`)
      const v = [box[0], box[1], box[2]]
      if (view && view.join() !== v.join()) throw new Error('Layers in different squares')
      view = v
    }
    for (const child of node.children) visit(child)
  }
  visit(root)
  if (!view) throw new Error('A figure with no layers')
  const [vx, vy, vs] = view
  /** The tile's square, as the grid sees it: CSS percentages and bounding boxes are of the tile. */
  const tile = [vs, 0, 0, vs, vx, vy]
  const percent = (text) => {
    const [x, y] = text.split(/\s+/).map((p) => Number(p.replace('%', '')) / 100)
    return [vx + x * vs, vy + y * vs]
  }

  const figure = root.children[0]
  const paused = figure?.attrs['data-state'] === 'paused'
  const out = { view, fade: null, fig: [], over: [] }

  const clipsOf = (id, m) => {
    const node = defs.get(id)
    if (!node || node.tag !== 'clipPath') throw new Error(`Missing clip ${id}`)
    if (node.children.length !== 1)
      throw new Error(`Clip ${id} with ${node.children.length} shapes`)
    const [child] = node.children
    const units = node.attrs.clipPathUnits === 'objectBoundingBox' ? tile : IDENTITY
    const own = parseTransform(child.attrs.transform)
    return {
      d: write(shape(child), multiply(m, multiply(units, own))),
      eo: child.attrs['clip-rule'] === 'evenodd',
    }
  }

  const paintOf = (node, paint) => {
    const a = node.attrs
    const next = { ...paint }
    for (const key of [
      'fill',
      'stroke',
      'stroke-width',
      'stroke-linecap',
      'stroke-linejoin',
      'stroke-dasharray',
      'fill-opacity',
      'stroke-opacity',
      'fill-rule',
    ]) {
      if (a[key] !== undefined) next[key] = a[key]
    }
    return next
  }

  const resolve = (paint, ctx) =>
    paint === 'currentColor'
      ? (ctx.color ??
        (() => {
          throw new Error('currentColor without a color')
        })())
      : color(paint)

  const emit = (ctx, op) => {
    if (ctx.clips.length) op.c = ctx.clips.map(({ d, eo }) => (eo ? [d, 1] : [d]))
    ctx.chunk.push(op)
  }

  const draw = (node, ctx) => {
    const list = shape(node)
    const m = multiply(ctx.m, parseTransform(node.attrs.transform))
    const paint = paintOf(node, ctx.paint)
    const alpha = ctx.alpha * num(node.attrs.opacity, 1)
    const d = write(list, m)
    const fill = paint.fill
    if (fill !== 'none' && !flat(list)) {
      const a = round(alpha * num(paint['fill-opacity'], 1))
      const op = { d }
      const g = /^url\(#(.+)\)$/.exec(fill)
      if (g) {
        const grad = defs.get(g[1])
        if (!grad || grad.tag !== 'linearGradient') throw new Error(`Missing gradient ${g[1]}`)
        if (grad.attrs.gradientUnits === 'userSpaceOnUse')
          throw new Error('Gradients in user space')
        op.g = {
          box: bounds(list, m),
          to: ['x1', 'y1', 'x2', 'y2'].map((k, i) => num(grad.attrs[k], i === 2 ? 1 : 0)),
          stops: grad.children.map((stop) => [
            num(stop.attrs.offset, 0),
            writeColor(color(stop.attrs['stop-color'])),
            num(stop.attrs['stop-opacity'], 1),
          ]),
        }
      } else op.f = writeColor(resolve(fill, ctx))
      if (a !== 1) op.a = a
      if (paint['fill-rule'] === 'evenodd') op.eo = 1
      emit(ctx, op)
    }
    const stroke = paint.stroke
    if (stroke && stroke !== 'none') {
      const k = lengthScale(m)
      const op = {
        d,
        s: writeColor(resolve(stroke, ctx)),
        w: round(num(paint['stroke-width'], 1) * k, 10),
      }
      const a = round(alpha * num(paint['stroke-opacity'], 1))
      if (a !== 1) op.a = a
      if (paint['stroke-linecap'] && paint['stroke-linecap'] !== 'butt')
        op.cap = paint['stroke-linecap']
      if (paint['stroke-linejoin'] && paint['stroke-linejoin'] !== 'miter') {
        op.join = paint['stroke-linejoin']
      }
      if (paint['stroke-dasharray']) {
        op.dash = paint['stroke-dasharray'].split(/[\s,]+/).map((n) => round(Number(n) * k, 10))
      }
      emit(ctx, op)
    }
  }

  const walk = (node, ctx) => {
    const tags = classes(node)
    if (node.tag === 'clipPath' || node.tag === 'linearGradient' || tags.has('ym-defs')) return
    let next = { ...ctx }
    if (tags.has('ym-ask') || tags.has('ym-z')) next.color = color(css.text)
    if (tags.has('ym-fig')) {
      next.group = 'fig'
      if (paused) out.fade = css.pausedFade
    }
    // A layer starts at the first element under the containers.
    if (!ctx.chunk && !CONTAINERS.some((name) => tags.has(name)) && node.tag !== '#root') {
      next.chunk = []
      out[next.group].push(next.chunk)
    }
    const style = styleOf(node)
    if (node.tag === 'span') {
      const transform =
        tags.has('ym-slump') && node.attrs['data-slump'] !== undefined ? css.slump : style.transform
      if (transform) {
        const [ox, oy] = percent(style['transform-origin'] ?? '50% 50%')
        next.m = multiply(
          next.m,
          multiply(translate(ox, oy), multiply(parseTransform(transform), translate(-ox, -oy))),
        )
      }
      const clip = /^url\(#(.+)\)$/.exec(style['clip-path'] ?? '')
      if (clip) next.clips = [...next.clips, clipsOf(clip[1], next.m)]
      if (tags.has('ym-white')) {
        draw(
          {
            tag: 'rect',
            attrs: { x: vx, y: vy, width: vs, height: vs, fill: css.white },
            children: [],
          },
          next,
        )
      }
      if (tags.has('ym-felt')) {
        const [x, y, w, h] = css.felt.map((p, i) => (i < 2 ? (i ? vy : vx) : 0) + p * vs)
        if (Math.abs(x - (vx - feltPad)) > 0.01) throw new Error('The felt does not match FELT_PAD')
        const op = { img: tags.has('ym-felt--dye') ? 'dye' : 'shade', r: [x, y, w, h] }
        if (next.m.some((n, i) => Math.abs(n - IDENTITY[i]) > 1e-9))
          op.m = next.m.map((n) => round(n, 10000))
        if (op.img === 'dye') op.f = writeColor(color(css.dye))
        if (next.alpha !== 1) op.a = round(next.alpha)
        emit(next, op)
      }
    } else if (node.tag === 'g') {
      next.m = multiply(next.m, parseTransform(node.attrs.transform))
      next.paint = paintOf(node, next.paint)
      next.alpha *= num(node.attrs.opacity, 1)
      if (node.attrs['clip-path']) {
        const id = /^url\(#(.+)\)$/.exec(node.attrs['clip-path'])?.[1]
        next.clips = [...next.clips, clipsOf(id, next.m)]
      }
    } else if (shape(node) !== null && node.children.length === 0) {
      draw(node, next)
      return
    } else if (!['svg', '#root', 'stop'].includes(node.tag)) {
      throw new Error(`Unsupported element <${node.tag}>`)
    }
    for (const child of node.children) walk(child, next)
  }

  walk(root, {
    m: IDENTITY,
    clips: [],
    paint: { fill: css.fill },
    alpha: 1,
    color: null,
    group: 'over',
    chunk: null,
  })
  out.fig = out.fig.filter((chunk) => chunk.length)
  out.over = out.over.filter((chunk) => chunk.length)
  return out
}
