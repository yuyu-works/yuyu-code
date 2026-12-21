// SVG geometry for the native figures: any path, circle, ellipse or rect becomes absolute moves,
// lines and cubic curves, through an affine transform, so every app needs only those three.

/** An affine transform [a, b, c, d, e, f], as SVG's matrix(). */
export const IDENTITY = [1, 0, 0, 1, 0, 0]

export function multiply([a1, b1, c1, d1, e1, f1], [a2, b2, c2, d2, e2, f2]) {
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ]
}

export const translate = (x, y = 0) => [1, 0, 0, 1, x, y]
export const scale = (x, y = x) => [x, 0, 0, y, 0, 0]
export function rotate(degrees, cx = 0, cy = 0) {
  const r = (degrees * Math.PI) / 180
  const turn = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]
  return multiply(translate(cx, cy), multiply(turn, translate(-cx, -cy)))
}

/** How much a transform scales lengths, for stroke widths. */
export const lengthScale = ([a, b, c, d]) => Math.sqrt(Math.abs(a * d - b * c))

/** SVG's transform attribute: translate, scale, rotate and matrix, applied left to right. */
export function parseTransform(text) {
  let m = IDENTITY
  for (const [, name, args] of (text ?? '').matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const n = args
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number)
    if (name === 'translate') m = multiply(m, translate(n[0], n[1] ?? 0))
    else if (name === 'scale') m = multiply(m, scale(n[0], n[1] ?? n[0]))
    else if (name === 'rotate') m = multiply(m, rotate(n[0], n[1] ?? 0, n[2] ?? 0))
    else if (name === 'matrix' && n.length === 6) m = multiply(m, n)
    else throw new Error(`Unsupported transform ${name}(${args})`)
  }
  return m
}

const SIZES = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }

function* commands(d) {
  const tokens = d.match(/[MLHVCSQTAZ]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []
  let i = 0
  let op = null
  while (i < tokens.length) {
    if (/[a-z]/i.test(tokens[i])) op = tokens[i++]
    else if (!op) throw new Error(`Path starts without a command: ${d}`)
    const size = SIZES[op.toUpperCase()]
    const args = tokens.slice(i, i + size).map(Number)
    if (args.length < size || args.some((n) => !Number.isFinite(n))) {
      throw new Error(`Short ${op} in ${d}`)
    }
    i += size
    yield [op, args]
    // Pairs after a move are lines.
    if (op === 'M') op = 'L'
    else if (op === 'm') op = 'l'
    if (size === 0) op = null
  }
}

/** The cubic curves along an SVG arc, from the endpoint form, a quarter turn at most each. */
function arc(x1, y1, rx, ry, angle, large, sweep, x2, y2) {
  if (rx === 0 || ry === 0) return [[x1, y1, x2, y2, x2, y2]]
  const phi = (angle * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (x1 - x2) / 2
  const dy = (y1 - y2) / 2
  const px = cos * dx + sin * dy
  const py = -sin * dx + cos * dy
  rx = Math.abs(rx)
  ry = Math.abs(ry)
  const lambda = (px * px) / (rx * rx) + (py * py) / (ry * ry)
  if (lambda > 1) {
    rx *= Math.sqrt(lambda)
    ry *= Math.sqrt(lambda)
  }
  const num = rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px
  const den = rx * rx * py * py + ry * ry * px * px
  const root = Math.sqrt(Math.max(0, num / den)) * (large === sweep ? -1 : 1)
  const cxp = (root * rx * py) / ry
  const cyp = (-root * ry * px) / rx
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2
  const angleOf = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const t1 = angleOf(1, 0, (px - cxp) / rx, (py - cyp) / ry)
  let dt = angleOf((px - cxp) / rx, (py - cyp) / ry, (-px - cxp) / rx, (-py - cyp) / ry)
  if (!sweep && dt > 0) dt -= 2 * Math.PI
  else if (sweep && dt < 0) dt += 2 * Math.PI
  const parts = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9))
  const step = dt / parts
  const k = (4 / 3) * Math.tan(step / 4)
  const point = (t) => {
    const ex = rx * Math.cos(t)
    const ey = ry * Math.sin(t)
    return [cx + cos * ex - sin * ey, cy + sin * ex + cos * ey]
  }
  const tangent = (t) => {
    const ex = -rx * Math.sin(t)
    const ey = ry * Math.cos(t)
    return [cos * ex - sin * ey, sin * ex + cos * ey]
  }
  const curves = []
  for (let i = 0; i < parts; i++) {
    const a = t1 + i * step
    const b = a + step
    const [ax, ay] = point(a)
    const [bx, by] = i === parts - 1 ? [x2, y2] : point(b)
    const [tax, tay] = tangent(a)
    const [tbx, tby] = tangent(b)
    curves.push([ax + k * tax, ay + k * tay, bx - k * tbx, by - k * tby, bx, by])
  }
  return curves
}

/**
 * An SVG path as segments in absolute coordinates: ['M', x, y], ['L', x, y],
 * ['C', x1, y1, x2, y2, x, y] and ['Z'].
 */
export function segments(d) {
  const out = []
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  // The last control point, for S and T.
  let cubic = null
  let quad = null
  for (const [op, n] of commands(d)) {
    const rel = op === op.toLowerCase()
    const ox = rel ? x : 0
    const oy = rel ? y : 0
    const OP = op.toUpperCase()
    let nextCubic = null
    let nextQuad = null
    if (OP === 'M') {
      x = ox + n[0]
      y = oy + n[1]
      startX = x
      startY = y
      out.push(['M', x, y])
    } else if (OP === 'L' || OP === 'H' || OP === 'V') {
      if (OP === 'L') {
        x = ox + n[0]
        y = oy + n[1]
      } else if (OP === 'H') x = ox + n[0]
      else y = oy + n[0]
      out.push(['L', x, y])
    } else if (OP === 'C' || OP === 'S') {
      const [c1x, c1y] =
        OP === 'C' ? [ox + n[0], oy + n[1]] : cubic ? [2 * x - cubic[0], 2 * y - cubic[1]] : [x, y]
      const rest = OP === 'C' ? n.slice(2) : n
      const c2x = ox + rest[0]
      const c2y = oy + rest[1]
      x = ox + rest[2]
      y = oy + rest[3]
      out.push(['C', c1x, c1y, c2x, c2y, x, y])
      nextCubic = [c2x, c2y]
    } else if (OP === 'Q' || OP === 'T') {
      const [qx, qy] =
        OP === 'Q' ? [ox + n[0], oy + n[1]] : quad ? [2 * x - quad[0], 2 * y - quad[1]] : [x, y]
      const ex = ox + (OP === 'Q' ? n[2] : n[0])
      const ey = oy + (OP === 'Q' ? n[3] : n[1])
      out.push([
        'C',
        x + ((qx - x) * 2) / 3,
        y + ((qy - y) * 2) / 3,
        ex + ((qx - ex) * 2) / 3,
        ey + ((qy - ey) * 2) / 3,
        ex,
        ey,
      ])
      x = ex
      y = ey
      nextQuad = [qx, qy]
    } else if (OP === 'A') {
      const ex = ox + n[5]
      const ey = oy + n[6]
      for (const curve of arc(x, y, n[0], n[1], n[2], n[3] !== 0, n[4] !== 0, ex, ey)) {
        out.push(['C', ...curve])
      }
      x = ex
      y = ey
    } else if (OP === 'Z') {
      out.push(['Z'])
      x = startX
      y = startY
    }
    cubic = nextCubic
    quad = nextQuad
  }
  return out
}

const KAPPA = 0.5522847498

export function ellipsePath(cx, cy, rx, ry) {
  const kx = rx * KAPPA
  const ky = ry * KAPPA
  return [
    ['M', cx + rx, cy],
    ['C', cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry],
    ['C', cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy],
    ['C', cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry],
    ['C', cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy],
    ['Z'],
  ]
}

export function rectPath(x, y, w, h, rx = 0, ry = rx) {
  rx = Math.min(Math.abs(rx), w / 2)
  ry = Math.min(Math.abs(ry), h / 2)
  if (!rx || !ry) {
    return [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']]
  }
  const kx = rx * KAPPA
  const ky = ry * KAPPA
  const r = x + w
  const b = y + h
  return [
    ['M', x + rx, y],
    ['L', r - rx, y],
    ['C', r - rx + kx, y, r, y + ry - ky, r, y + ry],
    ['L', r, b - ry],
    ['C', r, b - ry + ky, r - rx + kx, b, r - rx, b],
    ['L', x + rx, b],
    ['C', x + rx - kx, b, x, b - ry + ky, x, b - ry],
    ['L', x, y + ry],
    ['C', x, y + ry - ky, x + rx - kx, y, x + rx, y],
    ['Z'],
  ]
}

const round = (n) => {
  const r = Math.round(n * 10) / 10
  return Object.is(r, -0) ? 0 : r
}

/** Segments through a transform, written as the apps read them: M, L, C and Z with absolute numbers. */
export function write(list, [a, b, c, d, e, f] = IDENTITY) {
  const at = (x, y) => [round(a * x + c * y + e), round(b * x + d * y + f)]
  return list
    .map(([op, ...n]) => {
      if (op === 'Z') return 'Z'
      const points = []
      for (let i = 0; i < n.length; i += 2) points.push(...at(n[i], n[i + 1]))
      return `${op}${points.join(' ')}`
    })
    .join('')
}

/** The box around written segments, for gradients over a shape. */
export function bounds(list, [a, b, c, d, e, f] = IDENTITY) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [, ...n] of list) {
    for (let i = 0; i < n.length; i += 2) {
      const x = a * n[i] + c * n[i + 1] + e
      const y = b * n[i] + d * n[i + 1] + f
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  return [round(minX), round(minY), round(maxX - minX), round(maxY - minY)]
}
