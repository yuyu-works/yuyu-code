// Run against a local renderer fixture exposing __app, never a live profile.
// node src/renderer/usage-perf.mjs path/to/cdp.mjs PORT [accounts] [slowdown] [scale] [width]
import console from 'node:console'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
const [driver, ...args] = process.argv.slice(2)
const [port, n = 1000, slow = 1, scale = 2, width = 1440] = args.map(Number)
if (!driver || !Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(n) || n < 1)
  throw new Error('Expected a CDP driver, fixture port and positive account count')
const { chrome, sleep, med } = await import(pathToFileURL(driver).href)

function seed(count) {
  const store = globalThis.__app.agents.useAgentsStore
  const base = store.getState().byId
  const byId = {},
    order = []
  const now = Date.now()
  for (let i = 0; i < count; i++) {
    const harness = i % 2 ? 'codex' : 'claude-code',
      agent = base[harness]
    if (!agent) throw new Error('Missing fixture agent ' + harness)
    const id = harness + '~sample' + i
    function limit(window, p, hours) {
      return {
        window,
        label: window,
        usedPercent: p,
        resetsAt: now + hours * 3600000,
        observedAt: now,
        state: p === 100 ? 'reached' : 'ok',
      }
    }
    byId[id] = {
      ...agent,
      id,
      name: 'Sample ' + i,
      instance: undefined,
      disabled: false,
      registered: true,
      account: {
        kind: 'account',
        id: 'sample-' + i,
        email: 'sample' + i + '@example.com',
        label: 'Pro',
      },
      subscription: { renews: false, ...(i % 80 === 0 ? { stopped: { at: now } } : {}) },
      limits: [
        limit('five_hour', i % 12 === 0 ? 100 : (i * 37) % 100, 1 + (i % 5)),
        limit('seven_day', (i * 53) % 101, 24 * (1 + (i % 7))),
      ],
    }
    order.push(id)
  }
  store.setState({ byId, order })
}

async function sample(action) {
  const { document, performance, requestAnimationFrame, setTimeout } = globalThis
  const start = performance.now()
  if (action === 'open') globalThis.__app.view.openUsage()
  else if (typeof action === 'number') {
    const store = globalThis.__app.agents.useAgentsStore
    const { byId, order } = store.getState()
    const id = order[action % order.length],
      agent = byId[id]
    store.setState({
      byId: {
        ...byId,
        [id]: {
          ...agent,
          limits: agent.limits.map((w) => ({
            ...w,
            usedPercent: (w.usedPercent + 9) % 100,
            observedAt: Date.now(),
          })),
        },
      },
    })
  } else {
    const tabs = document.querySelectorAll('.y-usage-title [role=tab]')
    tabs[action === 'quota' ? 1 : 0].click()
  }
  const selector =
    action === 'quota' ? '.k-u-qview' : action === 'stats' ? '.y-stats' : '.y-usage-title'
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
    if (document.querySelector(selector)) return performance.now() - start
  }
  throw new Error('Missing ' + selector)
}
async function sweep() {
  const { document, performance, requestAnimationFrame, setTimeout, PointerEvent } = globalThis
  const canvas = document.querySelector('.y-cells canvas')
  if (!canvas) throw new Error('Missing quota canvas')
  const box = canvas.getBoundingClientRect()
  const stride = Number(canvas.dataset.stride)
  const steps = Math.floor(box.width / stride) - 1
  const frames = [],
    work = []
  let last = 0,
    changes = 0,
    previous = ''
  for (let i = 0; i < 120; i++) {
    const time = await new Promise((r) => requestAnimationFrame(r))
    if (last) frames.push(time - last)
    last = time
    const x = (i % steps) * stride + 2
    const start = performance.now()
    canvas.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        clientX: box.left + x,
        clientY: box.top + 2,
        pointerType: 'mouse',
      }),
    )
    await new Promise((r) => setTimeout(r, 0))
    const preview = document.querySelector('.y-cell-preview')
    if (preview && preview.textContent !== previous) {
      previous = preview.textContent
      changes++
    }
    work.push(performance.now() - start)
  }
  if (changes < 2) throw new Error('No moving preview')
  const p95 = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length * 0.95)]
  return {
    changes,
    frameP95Ms: p95(frames),
    over25ms: frames.filter((t) => t > 25).length,
    hoverP95Ms: p95(work),
  }
}

await chrome(
  async (open) => {
    const { ev, send, metrics, close } = await open(
      'http://127.0.0.1:' + port + '/?theme=light&lang=zh-CN&style=classic',
    )
    try {
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 900,
        deviceScaleFactor: scale,
        mobile: false,
      })
      for (let i = 0; i < 160; i++) {
        if (await ev('!!window.__app?.agents?.useAgentsStore').catch(() => false)) break
        await sleep(200)
      }
      await sleep(1000)
      const run = (fn, value) => ev('(' + fn.toString() + ')(' + JSON.stringify(value) + ')')
      await run(seed, n)
      await sleep(500)
      await send('Emulation.setCPUThrottlingRate', { rate: slow })
      const openMs = await run(sample, 'open')
      await sleep(1000)
      const quota = [],
        stats = [],
        busy = [],
        update = []
      for (let i = 0; i < 5; i++) {
        const start = await metrics()
        quota.push(await run(sample, 'quota'))
        busy.push(((await metrics()).TaskDuration - start.TaskDuration) * 1000)
        await sleep(400)
        // Include the deferred reading batch, not only the first frame.
        const before = await metrics()
        await run(sample, i * 7 + 3)
        await sleep(400)
        update.push(((await metrics()).TaskDuration - before.TaskDuration) * 1000)
        if (i !== 4) stats.push(await run(sample, 'stats'))
      }
      const dom = await ev(
        "({nodes:document.querySelectorAll('*').length,rows:document.querySelectorAll('.y-row').length,canvases:document.querySelectorAll('.y-cells canvas').length,height:document.querySelector('.k-u').scrollHeight})",
      )
      const hover = n >= 25 ? await run(sweep, 0) : null
      console.log(
        JSON.stringify({
          n,
          slow,
          width,
          scale,
          openMs,
          quotaMs: med(quota),
          worstQuotaMs: Math.max(...quota),
          statsMs: med(stats),
          mainThreadMs: med(busy),
          updateMainThreadMs: med(update),
          ...dom,
          hover,
        }),
      )
    } finally {
      await close()
    }
  },
  { w: width, h: 900 },
)
