// Self-contained full-page HTML views served by the local MCP OAuth loopback callback
// (`http://127.0.0.1:<port>/callback`). Zero external requests, strict CSP with a per-response
// nonce, automatic light/dark Snowfield palette, and immediate URL query stripping.

import { randomBytes } from 'node:crypto'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text' // yuyu: ours
import { currentLocale, t } from '../i18n'

export type OAuthLandingKind = 'success' | 'cancelled' | 'failed' | 'expired'

export interface OAuthLandingOptions {
  kind: OAuthLandingKind
  /** Display name of the MCP server, e.g. "Notion". */
  serverTitle?: string
  /** Hostname of the MCP server endpoint, e.g. "mcp.notion.com". */
  serverHost?: string
  /** Optional sanitized technical detail shown for failed callbacks. */
  detail?: string
}

export interface OAuthLandingResponse {
  html: string
  headers: Record<string, string>
}

// Inline the renderer mark so the daemon also works offline.
const FISH_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><svg x="0" y="0" width="1024" height="1024" viewBox="8 8 48 48"><g id="body" fill="#007AFF"><path d="M9.84 23.10L10.01 22.66L10.24 22.32L10.53 22.09L10.86 21.97L11.20 21.97L11.54 22.07L11.86 22.30L12.15 22.64L12.39 23.10L12.61 23.70L12.76 24.34L12.86 25.02L12.93 25.72L12.97 26.44L12.99 27.17L13.01 27.89L13.03 28.61L13.07 29.30L13.14 29.97L13.24 30.59L13.39 31.17L13.60 31.69L13.88 32.14L14.24 32.52L14.70 32.81L15.13 33.01L15.57 33.08L16.01 33.05L16.45 32.92L16.89 32.71L17.33 32.45L17.77 32.15L18.20 31.81L18.62 31.47L19.03 31.14L19.44 30.83L19.82 30.57L20.20 30.36L20.56 30.23L20.91 30.19L21.23 30.26L21.60 30.43L21.86 30.67L22.02 30.97L22.09 31.32L22.07 31.71L22.00 32.15L21.86 32.62L21.68 33.11L21.46 33.63L21.22 34.15L20.97 34.69L20.72 35.22L20.47 35.75L20.25 36.26L20.07 36.76L19.93 37.23L19.73 38.09L19.65 38.96L19.66 39.83L19.76 40.68L19.96 41.52L20.23 42.34L20.59 43.12L21.02 43.86L21.52 44.56L22.09 45.20L22.71 45.79L23.40 46.30L24.13 46.74L24.91 47.09L25.74 47.36L26.60 47.52L27.49 47.58L28.41 47.53L29.36 47.36L30.32 47.06L31.21 46.67L32.04 46.18L32.81 45.61L33.50 44.94L34.11 44.20L34.64 43.39L35.07 42.51L35.40 41.57L35.62 40.57L35.72 39.52L35.70 38.42L35.55 37.29L34.76 37.35L33.95 37.43L33.13 37.52L32.29 37.61L31.44 37.66L31.10 37.65L30.84 37.56L30.66 37.41L30.58 37.19L30.59 36.93L30.71 36.63L30.94 36.30L31.58 35.46L32.17 34.74L32.74 34.13L33.28 33.61L33.80 33.17L34.30 32.81L34.79 32.51L35.27 32.26L35.75 32.05L36.23 31.88L36.66 31.67L37.04 31.36L37.36 30.97L37.66 30.50L37.95 29.97L38.23 29.37L38.54 28.73L38.87 28.04L39.25 27.32L39.70 26.59L40.22 25.84L40.84 25.09L41.68 23.98L42.58 22.92L43.53 21.89L44.53 20.93L45.55 20.03L46.60 19.22L47.65 18.49L48.70 17.86L49.73 17.34L50.73 16.94L51.12 16.83L51.45 16.84L51.72 16.93L51.95 17.10L52.14 17.33L52.31 17.61L52.46 17.92L52.60 18.24L53.30 19.93L53.86 21.64L54.31 23.36L54.64 25.10L54.86 26.83L54.98 28.56L54.99 30.27L54.90 31.96L54.73 33.62L54.47 35.24L54.12 36.81L53.70 38.33L53.21 39.78L52.65 41.17L52.02 42.48L51.34 43.70L50.61 44.82L50.55 45.13L50.56 45.51L50.66 45.94L50.81 46.43L51.01 46.94L51.26 47.48L51.53 48.03L51.82 48.57L52.13 49.09L52.42 49.59L52.71 50.03L52.98 50.42L53.15 50.80L53.20 51.13L53.15 51.41L53.01 51.62L52.78 51.76L52.49 51.81L52.13 51.76L51.73 51.61L50.71 51.25L49.67 50.87L48.62 50.49L47.59 50.13L46.56 49.80L45.42 50.92L44.22 51.92L42.97 52.80L41.67 53.57L40.33 54.22L38.95 54.75L37.55 55.17L36.13 55.48L34.69 55.68L33.23 55.77L31.78 55.76L30.32 55.64L28.88 55.42L27.44 55.10L26.03 54.68L24.64 54.16L23.29 53.55L21.97 52.84L20.70 52.04L19.47 51.15L18.31 50.17L16.86 48.79L15.54 47.33L14.34 45.82L13.26 44.26L12.31 42.64L11.48 40.98L10.76 39.28L10.18 37.55L9.71 35.79L9.36 34.00L9.14 32.20L9.04 30.39L9.06 28.56L9.20 26.74L9.46 24.91L9.84 23.10Z"/></g><g id="eye" fill="#FFFFFF"><path d="M47.44 29.88L47.44 29.88L47.49 30.45L47.65 30.94L47.89 31.33L48.19 31.64L48.54 31.86L48.93 31.99L49.34 32.03L49.74 31.99L50.13 31.86L50.48 31.64L50.78 31.33L51.02 30.94L51.18 30.45L51.23 29.88L51.18 29.32L51.02 28.83L50.78 28.44L50.48 28.13L50.13 27.91L49.74 27.78L49.34 27.74L48.93 27.78L48.54 27.91L48.19 28.13L47.89 28.44L47.65 28.83L47.49 29.32Z"/></g><g id="splash" fill="#003CFC"><path d="M17.81 17.93L18.37 16.66L19.01 15.46L19.72 14.33L20.49 13.29L21.30 12.33L22.16 11.46L23.03 10.69L23.92 10.02L24.81 9.45L25.70 8.99L26.56 8.65L27.40 8.42L28.20 8.32L28.95 8.35L29.35 8.45L29.66 8.63L29.88 8.88L30.03 9.19L30.10 9.52L30.09 9.88L30.01 10.24L29.86 10.58L29.64 10.89L29.36 11.14L29.01 11.34L28.46 11.55L27.85 11.76L27.20 11.99L26.54 12.23L25.90 12.51L25.30 12.83L24.78 13.20L25.73 12.88L26.69 12.68L27.65 12.60L28.60 12.63L29.54 12.78L30.46 13.03L31.36 13.37L32.22 13.79L33.05 14.30L33.83 14.89L34.56 15.54L35.23 16.25L35.84 17.02L36.37 17.84L36.83 18.70L37.19 19.59L37.47 20.51L37.65 21.46L37.73 22.41L37.69 23.29L37.58 24.05L37.39 24.71L37.15 25.26L36.84 25.71L36.50 26.05L36.13 26.30L35.73 26.46L35.33 26.53L34.92 26.50L34.52 26.40L34.14 26.21L33.78 25.95L33.47 25.61L33.20 25.20L33.00 24.72L32.71 23.66L32.35 22.73L31.92 21.90L31.43 21.18L30.89 20.57L30.29 20.07L29.66 19.66L28.98 19.36L28.28 19.15L27.55 19.04L26.80 19.02L26.04 19.09L25.28 19.24L24.51 19.48L23.75 19.80L23.01 20.20L22.29 20.68L21.59 21.23L20.92 21.85L21.80 21.45L22.67 21.16L23.52 20.98L24.33 20.90L25.10 20.92L25.82 21.03L26.48 21.22L27.08 21.49L27.60 21.83L28.04 22.23L28.38 22.70L28.62 23.21L28.75 23.77L28.76 24.37L28.64 25.00L28.39 25.65L28.11 26.09L27.80 26.41L27.47 26.62L27.11 26.73L26.71 26.75L26.28 26.69L25.82 26.55L25.32 26.35L24.78 26.09L24.16 25.81L23.52 25.67L22.87 25.66L22.20 25.75L21.54 25.95L20.87 26.23L20.22 26.60L19.57 27.05L18.95 27.55L18.35 28.10L17.78 28.70L17.25 29.32L16.93 29.66L16.62 29.88L16.32 29.99L16.03 30.00L15.77 29.90L15.55 29.71L15.37 29.44L15.25 29.08L15.19 28.64L15.18 27.35L15.16 26.20L15.13 25.17L15.08 24.25L15.03 23.44L14.95 22.71L14.86 22.06L14.75 21.47L14.62 20.93L14.46 20.43L14.28 19.96L14.06 19.50L13.82 19.05L13.55 18.59L13.24 18.12L12.89 17.61L12.51 17.05L12.08 16.44L11.89 16.10L11.77 15.76L11.72 15.42L11.74 15.10L11.82 14.79L11.96 14.52L12.16 14.28L12.40 14.08L12.70 13.93L13.03 13.85L13.40 13.83L13.81 13.88L14.25 14.02L14.71 14.25L15.20 14.57L15.70 15.00L16.22 15.55L16.74 16.21L17.27 17.00L17.81 17.93Z"/><path d="M32.93 11.15L33.40 10.61L33.94 10.13L34.53 9.73L35.18 9.40L35.85 9.16L36.54 8.99L37.22 8.92L37.89 8.93L38.53 9.04L39.12 9.24L39.64 9.55L40.09 9.97L40.39 10.43L40.56 10.89L40.63 11.34L40.59 11.76L40.46 12.14L40.26 12.48L39.98 12.77L39.63 12.98L39.24 13.12L38.81 13.16L38.34 13.11L37.85 12.94L37.35 12.64L36.87 12.28L36.38 11.94L35.89 11.63L35.38 11.38L34.84 11.19L34.25 11.09L33.62 11.06L32.93 11.15Z"/></g></svg></svg>'
const FISH_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(FISH_SVG, 'utf8').toString('base64')}`

const NINE_LIT: Record<OAuthLandingKind, readonly number[]> = {
  // Checkmark pattern matching NineDots `done`
  success: [2, 3, 5, 7],
  // Cross pattern matching NineDots `cancel` / `error`
  cancelled: [0, 2, 4, 6, 8],
  failed: [0, 2, 4, 6, 8],
  // Vertical bar pattern for expired/attention
  expired: [1, 4],
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function nineDotsSvg(kind: OAuthLandingKind): string {
  const lit = new Set(NINE_LIT[kind])
  const circles = Array.from({ length: 9 }, (_, i) => {
    const cx = 2 + (i % 3) * 4
    const cy = 2 + Math.floor(i / 3) * 4
    return `<circle cx="${cx}" cy="${cy}" r="1.4"${lit.has(i) ? ' data-lit=""' : ''}/>`
  }).join('')
  return `<svg class="k-nine" data-mode="${kind}" viewBox="0 0 12 12" width="30" height="30" aria-hidden="true">${circles}</svg>`
}

const STYLE = `
:root{
  color-scheme:light dark;
  --snow-bg:linear-gradient(180deg,#dde7f4 0%,#ecf2fa 38%,#f8fafd 72%,#ffffff 100%);
  --snow-glow:radial-gradient(760px 360px at 50% -40px,rgba(60,133,233,.13),transparent 72%);
  --snow-dots:radial-gradient(rgba(255,255,255,.9) 1px,transparent 1.2px);
  --bezel-rim:rgba(20,26,51,.04);
  --bezel-line:rgba(20,26,51,.075);
  --bezel-card:#ffffff;
  --bezel-shadow:0 1px 2px rgba(20,26,51,.05),0 0 0 .5px rgba(20,26,51,.08);
  --border:rgba(0,0,0,.09);
  --border-subtle:rgba(0,0,0,.06);
  --border-strong:rgba(0,0,0,.16);
  --ink:#14171f;
  --text:#343842;
  --muted:#5d6370;
  --faint:#7b8190;
  --brand:#007aff;
  --blue-bg:rgba(60,133,233,.11);
  --blue-bg-hover:rgba(60,133,233,.17);
  --blue-ink:#1759b8;
  --blue-ring:rgba(60,133,233,.3);
  --success:#237a52;
  --success-bg:rgba(35,122,82,.09);
  --success-border:rgba(35,122,82,.22);
  --attention:#c2410c;
  --attention-bg:rgba(250,86,21,.09);
  --attention-border:rgba(194,65,12,.2);
  --danger:#b43228;
  --danger-bg:rgba(180,50,40,.085);
  --danger-border:rgba(180,50,40,.2);
  --hover:rgba(15,23,42,.04);
  --font:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text","Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  --mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;
}
@media (prefers-color-scheme:dark){
  :root{
    --snow-bg:linear-gradient(180deg,#0b1024 0%,#111834 40%,#13151c 76%,#141416 100%);
    --snow-glow:radial-gradient(760px 360px at 50% -40px,rgba(77,141,255,.16),transparent 72%);
    --snow-dots:radial-gradient(rgba(255,255,255,.2) 1px,transparent 1.2px);
    --bezel-rim:rgba(255,255,255,.035);
    --bezel-line:rgba(255,255,255,.09);
    --bezel-card:#1a1b22;
    --bezel-shadow:0 1px 2px rgba(0,0,0,.45),0 0 0 .5px rgba(255,255,255,.09);
    --border:rgba(255,255,255,.1);
    --border-subtle:rgba(255,255,255,.07);
    --border-strong:rgba(255,255,255,.16);
    --ink:rgba(255,255,255,.93);
    --text:rgba(255,255,255,.8);
    --muted:rgba(255,255,255,.56);
    --faint:rgba(255,255,255,.4);
    --blue-bg:rgba(77,141,255,.18);
    --blue-bg-hover:rgba(77,141,255,.26);
    --blue-ink:#92beff;
    --blue-ring:rgba(77,141,255,.36);
    --success:#3fbf86;
    --success-bg:rgba(63,191,134,.13);
    --success-border:rgba(63,191,134,.26);
    --attention:#f29d63;
    --attention-bg:rgba(250,86,21,.15);
    --attention-border:rgba(242,157,99,.28);
    --danger:#f87171;
    --danger-bg:rgba(248,113,113,.14);
    --danger-border:rgba(248,113,113,.28);
    --hover:rgba(255,255,255,.06);
  }
}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%}
body{
  min-height:100dvh;
  display:grid;
  grid-template-rows:auto 1fr auto;
  background:var(--snow-bg);
  color:var(--text);
  font:14.5px/1.6 var(--font);
  -webkit-font-smoothing:antialiased;
  position:relative;
  overflow-x:hidden;
}
body::before{content:"";position:fixed;inset:0;background:var(--snow-glow);pointer-events:none}
body::after{
  content:"";position:fixed;inset:0;background-image:var(--snow-dots);background-size:46px 46px;
  opacity:.55;-webkit-mask-image:linear-gradient(180deg,rgba(0,0,0,.65) 0%,transparent 65%);
  mask-image:linear-gradient(180deg,rgba(0,0,0,.65) 0%,transparent 65%);pointer-events:none;
}
header,main,footer{position:relative;z-index:2}
header{
  width:min(880px,100% - 48px);margin:0 auto;height:68px;
  display:flex;align-items:center;justify-content:space-between;gap:12px;
}
.brand{display:inline-flex;align-items:center;gap:9px;font-size:16.5px;font-weight:650;letter-spacing:-.02em;color:var(--ink)}
.brand img{width:26px;height:26px;display:block}
.pill{
  display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:999px;
  font-size:12px;font-weight:500;border:1px solid var(--border);background:var(--bezel-card);color:var(--muted);white-space:nowrap;
}
.pill.success{background:var(--success-bg);border-color:var(--success-border);color:var(--success)}
.pill.failed{background:var(--danger-bg);border-color:var(--danger-border);color:var(--danger)}
.pill.expired{background:var(--attention-bg);border-color:var(--attention-border);color:var(--attention)}
main{display:grid;place-items:center;padding:16px 24px 36px}
.col{width:min(472px,100%);display:flex;flex-direction:column;gap:22px}
.head{display:flex;flex-direction:column;align-items:flex-start;gap:12px}
.status-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.svc{
  display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 11px;border-radius:999px;
  background:var(--bezel-card);box-shadow:var(--bezel-shadow);font-size:12.5px;font-weight:500;color:var(--ink);
}
.svc span.host{font-family:var(--mono);font-size:11.5px;font-weight:400;color:var(--faint)}
h1{margin:0;font-size:28px;font-weight:620;line-height:1.22;letter-spacing:-.028em;color:var(--ink);text-wrap:balance}
p.lede{margin:0;font-size:14.5px;line-height:1.65;color:var(--muted);text-wrap:pretty}
.k-nine{display:block;flex:none}
.k-nine circle{fill:currentColor;opacity:.16}
.k-nine circle[data-lit]{opacity:1}
.k-nine[data-mode="success"]{color:var(--success)}
.k-nine[data-mode="cancelled"]{color:var(--faint)}
.k-nine[data-mode="failed"]{color:var(--danger)}
.k-nine[data-mode="expired"]{color:var(--brand)}
.bezel{padding:5px;border-radius:19px;background:var(--bezel-rim);box-shadow:inset 0 0 0 1px var(--bezel-line)}
.bezel-in{border-radius:14px;background:var(--bezel-card);box-shadow:var(--bezel-shadow);overflow:hidden}
dl.facts{margin:0;display:grid}
dl.facts>div{display:grid;grid-template-columns:108px minmax(0,1fr);gap:12px;align-items:center;padding:11px 16px;font-size:13.5px}
dl.facts>div+div{box-shadow:inset 0 1px 0 var(--border-subtle)}
dl.facts dt{color:var(--faint);font-weight:450}
dl.facts dd{margin:0;color:var(--ink);font-weight:500;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
dl.facts dd.mono{font-family:var(--mono);font-size:12.5px;font-weight:450}
dl.facts dd.warn{color:var(--attention)}
.detail{padding:12px 15px;font:12px/1.55 var(--mono);color:var(--muted);word-break:break-word}
.actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
button.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:6px;height:38px;padding:0 16px;
  border-radius:9px;border:1px solid transparent;font:500 13.5px/1 var(--font);cursor:pointer;
  transition:background-color 140ms ease,border-color 140ms ease,color 140ms ease;white-space:nowrap;
}
button.btn:focus-visible{outline:2px solid var(--blue-ring);outline-offset:2px}
button.btn.primary{background:var(--blue-bg);color:var(--blue-ink)}
button.btn.primary:hover{background:var(--blue-bg-hover)}
button.btn.secondary{background:var(--bezel-card);border-color:var(--border);color:var(--ink)}
button.btn.secondary:hover{background:var(--hover);border-color:var(--border-strong)}
button.btn.ghost{background:transparent;color:var(--muted)}
button.btn.ghost:hover{background:var(--hover);color:var(--ink)}
.shortcut{font-size:12.5px;color:var(--faint)}
.hint{margin:-10px 0 0;font-size:12.5px;color:var(--muted);display:none}
.hint.show{display:block}
footer{
  padding:18px 24px 24px;display:flex;align-items:center;justify-content:center;gap:10px;
  font-size:12px;color:var(--faint);
}
.dot{width:3px;height:3px;border-radius:50%;background:var(--border-strong)}
.mono-foot{font-family:var(--mono)}
@media (max-width:560px){
  header{width:calc(100% - 32px)}
  h1{font-size:24px}
  dl.facts>div{grid-template-columns:1fr;gap:2px}
}
`.trim()

/** Renders a self-contained full-page Snowfield OAuth callback document with strict headers. */
export function renderOAuthLanding(options: OAuthLandingOptions): OAuthLandingResponse {
  const locale = currentLocale().startsWith('zh') ? 'zh-CN' : 'en'
  const nonce = randomBytes(16).toString('base64')
  const name = options.serverTitle?.trim() || ''
  const host = options.serverHost?.trim() || ''
  const detail = options.detail?.trim() ? options.detail.trim().slice(0, 320) : ''

  const serviceChip =
    name || host
      ? `<span class="svc">${escapeHtml(name || host)}${
          name && host && name.toLowerCase() !== host.toLowerCase()
            ? `<span class="host">${escapeHtml(host)}</span>`
            : ''
        }</span>`
      : ''

  let badge = ''
  let pageTitle = ''
  let heading = ''
  let lede = ''
  let bezelBody = ''
  let primaryClose = false

  switch (options.kind) {
    case 'success': {
      badge = t('marketConnect.landing.badgeSuccess')
      pageTitle = name
        ? t('marketConnect.landing.titleSuccessNamed', { name })
        : t('marketConnect.landing.titleSuccess')
      heading = name
        ? t('marketConnect.landing.headingSuccessNamed', { name })
        : t('marketConnect.landing.headingSuccess')
      lede = t('marketConnect.landing.done')
      primaryClose = true
      const rows = [
        name || host
          ? `<div><dt>${escapeHtml(t('marketConnect.landing.factServer'))}</dt><dd>${escapeHtml(
              name && host && name.toLowerCase() !== host.toLowerCase()
                ? `${name} · ${host}`
                : name || host,
            )}</dd></div>`
          : '',
        `<div><dt>${escapeHtml(t('marketConnect.landing.factStorage'))}</dt><dd>${escapeHtml(
          t('marketConnect.landing.factStorageValue'),
        )}</dd></div>`,
        `<div><dt>${escapeHtml(t('marketConnect.landing.factProtocol'))}</dt><dd class="mono">OAuth 2.1 · PKCE S256</dd></div>`,
      ]
        .filter(Boolean)
        .join('')
      bezelBody = `<dl class="facts">${rows}</dl>`
      break
    }
    case 'cancelled': {
      badge = t('marketConnect.landing.badgeCancelled')
      pageTitle = t('marketConnect.landing.titleCancelled')
      heading = name
        ? t('marketConnect.landing.headingCancelledNamed', { name })
        : t('marketConnect.landing.headingCancelled')
      lede = t('marketConnect.landing.cancelled')
      const rows = [
        name || host
          ? `<div><dt>${escapeHtml(t('marketConnect.landing.factServer'))}</dt><dd>${escapeHtml(
              name && host && name.toLowerCase() !== host.toLowerCase()
                ? `${name} · ${host}`
                : name || host,
            )}</dd></div>`
          : '',
        `<div><dt>${escapeHtml(t('marketConnect.landing.factStatus'))}</dt><dd class="mono">access_denied</dd></div>`,
      ]
        .filter(Boolean)
        .join('')
      bezelBody = `<dl class="facts">${rows}</dl>`
      break
    }
    case 'failed': {
      badge = t('marketConnect.landing.badgeFailed')
      pageTitle = t('marketConnect.landing.titleFailed')
      heading = name
        ? t('marketConnect.landing.headingFailedNamed', { name })
        : t('marketConnect.landing.headingFailed')
      lede = t('marketConnect.landing.failed')
      if (detail) {
        bezelBody = `<div class="detail" id="err-detail">${escapeHtml(detail)}</div>`
      }
      break
    }
    case 'expired': {
      badge = t('marketConnect.landing.badgeExpired')
      pageTitle = t('marketConnect.landing.titleExpired')
      heading = t('marketConnect.landing.headingExpired')
      lede = t('marketConnect.landing.expired')
      bezelBody =
        `<dl class="facts">` +
        `<div><dt>${escapeHtml(t('marketConnect.landing.factReason'))}</dt><dd class="warn">${escapeHtml(
          t('marketConnect.landing.expiredReason'),
        )}</dd></div>` +
        `<div><dt>${escapeHtml(t('marketConnect.landing.factNext'))}</dt><dd>${escapeHtml(
          t('marketConnect.landing.expiredNext'),
        )}</dd></div>` +
        `</dl>`
      break
    }
  }

  const copyLabel = escapeHtml(t('marketConnect.landing.copyError'))
  const copiedLabel = escapeHtml(t('marketConnect.landing.copied'))
  const closeLabel = escapeHtml(t('marketConnect.landing.closeTab'))
  const closeHint = escapeHtml(t('marketConnect.landing.closeHint'))
  const shortcutLabel = escapeHtml(t('marketConnect.landing.shortcutHint'))
  const footerNote = escapeHtml(t('marketConnect.landing.footerNote'))

  const script = [
    `try{if(location.search&&history.replaceState){history.replaceState(null,'',location.pathname);}}catch(_){}`,
    `var cb=document.getElementById('close-btn');`,
    `if(cb){cb.addEventListener('click',function(){try{window.close();}catch(_){}setTimeout(function(){var h=document.getElementById('close-hint');if(h)h.classList.add('show');},180);});}`,
    `var cp=document.getElementById('copy-btn');`,
    `if(cp){cp.addEventListener('click',function(){var d=document.getElementById('err-detail');if(!d||!navigator.clipboard)return;navigator.clipboard.writeText(d.textContent||'').then(function(){var old=cp.textContent;cp.textContent=${JSON.stringify(
      t('marketConnect.landing.copied'),
    )};setTimeout(function(){cp.textContent=old;},1600);}).catch(function(){});});}`,
  ].join('')

  const html = [
    `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="robots" content="noindex">',
    `<link rel="icon" type="image/svg+xml" href="${FISH_DATA_URI}">`,
    `<title>${escapeHtml(pageTitle)}</title>`,
    `<style>${STYLE}</style></head><body>`,
    `<header><div class="brand"><img src="${FISH_DATA_URI}" alt=""><span>${PRODUCT_NAME}</span></div>`,
    `<span class="pill ${options.kind}">${escapeHtml(badge)}</span></header>`,
    `<main><div class="col"><div class="head">`,
    `<div class="status-row">${nineDotsSvg(options.kind)}${serviceChip}</div>`,
    `<h1>${escapeHtml(heading)}</h1>`,
    `<p class="lede">${escapeHtml(lede)}</p>`,
    `</div>`,
    bezelBody ? `<div class="bezel"><div class="bezel-in">${bezelBody}</div></div>` : '',
    `<div class="actions">`,
    `<button type="button" id="close-btn" class="btn ${primaryClose ? 'primary' : 'secondary'}">${closeLabel}</button>`,
    options.kind === 'failed' && detail
      ? `<button type="button" id="copy-btn" class="btn ghost" data-copied="${copiedLabel}">${copyLabel}</button>`
      : '',
    primaryClose ? `<span class="shortcut">${shortcutLabel}</span>` : '',
    `</div>`,
    `<p id="close-hint" class="hint">${closeHint}</p>`,
    `</div></main>`,
    `<footer><span>${PRODUCT_NAME}</span><span class="dot"></span><span class="mono-foot">127.0.0.1</span><span class="dot"></span><span>${footerNote}</span></footer>`,
    `<script nonce="${nonce}">${script}</script>`,
    '</body></html>',
  ].join('')

  return {
    html,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      Connection: 'close',
    },
  }
}
