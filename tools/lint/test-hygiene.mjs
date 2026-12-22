// @ts-check
// Enforces Kettu's test suite hygiene rules so the suite stays fast, focused on core boundaries,
// and safe to run in Vitest's non-isolated `unit` thread pool. Exits 1 when it finds violations.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { INTEGRATION_TESTS, ISOLATED_UNIT_TESTS } from '../testing/projects.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.worktrees'])
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

// Directories where tests are disallowed by AGENTS.md (UI rendering, layout/view-models, desktop
// chrome, copy, vendor scrapers, harness installers, request inspectors, tooling).
const FORBIDDEN_TEST_PREFIXES = [
  'src/renderer/src/features/',
  'src/renderer/src/components/',
  'src/renderer/src/app/',
  'src/renderer/src/viewers/',
  'src/renderer/src/lib/',
  'src/renderer/src/stores/',
  'src/main/island/',
  'src/agent-host/vendor-usage/',
  'src/agent-host/harnesses/',
  'src/agent-host/model-requests/',
  'tools/',
]

// Audited security, isolation, privacy, or sign-in boundary tests explicitly permitted inside
// otherwise UI/non-core directories. Keep this list tight; new entries require a real boundary.
const ALLOWED_CORE_EXCEPTIONS = new Set([
  'src/renderer/src/app/host-sessions.test.ts',
  'src/renderer/src/features/board/use-task-log.test.ts',
  'src/renderer/src/features/files/use-preview-chat-resize.test.ts',
  'src/renderer/src/features/git/use-git-data.test.ts',
  // What typed text a plugin page sends to the plugin with each action.
  'src/renderer/src/features/plugin-pages/page-draft.test.ts',
  'src/renderer/src/features/remote-desktop/remote-desktop-client.test.ts',
  'src/renderer/src/features/requests/use-model-requests.test.ts',
  'src/renderer/src/features/settings/proxy.test.ts',
  'src/renderer/src/features/session/composer/image-work.test.ts',
  'src/renderer/src/features/session/composer/use-pick.test.ts',
  'src/renderer/src/features/session/composer/use-prompt-stash.test.ts',
  'src/renderer/src/features/session/markdown/diff-pool.test.ts',
  'src/renderer/src/features/session/markdown/mermaid-render.test.ts',
  'src/renderer/src/features/settings/providers/providers-section.test.ts',
  'src/renderer/src/features/sidebar/use-import-sessions.test.ts',
  'src/renderer/src/features/usage/plan-limits.test.ts',
  'src/renderer/src/lib/host.test.ts',
  'src/renderer/src/lib/markdown-reader-safe-html.test.ts',
  'src/renderer/src/lib/protected-surface-core.test.ts',
  'src/renderer/src/stores/artifacts-isolation.test.ts',
  'src/renderer/src/stores/media-grants.test.ts',
  'src/renderer/src/stores/sent-messages.test.ts',
  'src/renderer/src/stores/routines-isolation.test.ts',
  'src/renderer/src/stores/store-sync.test.ts',
  'src/renderer/src/stores/web-previews.test.ts',
  'src/agent-host/harnesses/sign-in-refresh.test.ts',
  'src/agent-host/model-requests/acp-messages.test.ts',
  'src/agent-host/model-requests/antigravity.test.ts',
  'src/agent-host/model-requests/pages.test.ts',
  'src/agent-host/vendor-usage/kilo.test.ts',
  'src/agent-host/vendor-usage/qoder.test.ts',
  'src/agent-host/vendor-usage/stored-sign-in.test.ts',
  // These rules guard against crashes that only show at runtime.
  'tools/lint/eslint-plugin.test.mjs',
])

const STATIC_RENDER_REGRESSIONS = new Set([
  'src/renderer/src/features/account/plan-ring.test.ts',
  'src/renderer/src/features/board/language-switch-sync.test.ts',
  'src/renderer/src/features/git/pane/git-pane.test.ts',
  'src/renderer/src/features/marketplace/plugin-permission-dialog.test.ts',
  'src/renderer/src/features/marketplace/theme-tweak-preview.test.ts',
  'src/renderer/src/features/plugin-pages/plugin-pages-ui.test.ts',
  'src/renderer/src/features/session/i18n-regressions.test.ts',
  'src/renderer/src/features/session/new-session/workflow-blueprint.test.ts',
  'src/renderer/src/features/session/queue-reorder.test.ts',
  'src/renderer/src/features/settings/agents-section.test.ts',
  'src/renderer/src/features/settings/pages.test.ts',
])
const FEATURE_REGRESSIONS = new Set([
  ...STATIC_RENDER_REGRESSIONS,
  'src/renderer/src/features/artifacts/viewer-locale-sync.test.ts',
  'src/renderer/src/features/board/command-logs-dialog.test.ts',
  'src/renderer/src/features/bots/avatar-picks.test.ts',
  'src/renderer/src/features/bots/yuyu/felt-queue.test.ts',
  'src/renderer/src/features/bots/yuyu/press.test.ts',
  'src/renderer/src/features/files/preview-chat-model.test.ts',
  'src/renderer/src/features/git/gh-reference-data.test.ts',
  'src/renderer/src/features/overview/auto-failure-localization.test.ts',
  'src/renderer/src/features/plugin-pages/media-viewer-model.test.ts',
  'src/renderer/src/features/requests/requests-pane.test.ts',
  'src/renderer/src/features/session/entries/notice-entry.test.ts',
  'src/renderer/src/features/session/new-session/start-options.test.ts',
  'src/renderer/src/features/session/pet/actor.test.ts',
  'src/renderer/src/features/session/pet/days.test.ts',
  'src/renderer/src/features/session/pet/place.test.ts',
  'src/renderer/src/features/settings/providers/balance-after-test.test.ts',
  'src/renderer/src/features/settings/providers/turn-on-for-agents.test.ts',
  'src/renderer/src/features/settings/theme-colors.test.ts',
  'src/renderer/src/features/updates/restart-wait-note.test.ts',
  'src/renderer/src/features/workflows/step-inspector.test.ts',
])

// Only `src/agent-host/integration/**/*.test.ts` may use a wildcard in INTEGRATION_TESTS; other
// forked tests must be listed explicitly so pure unit tests are never pulled into cold forks.
const ALLOWED_INTEGRATION_GLOBS = new Set(['src/agent-host/integration/**/*.test.ts'])

const REACT_DOM_IMPORT_RE = /\bfrom\s+['"]react-dom(?:\/[^'"]+)?['"]/
const TESTING_LIBRARY_IMPORT_RE = /\bfrom\s+['"]@testing-library\//
// The render smoke tests: they mount every view to prove it opens, and assert nothing it shows.
const RENDER_SMOKE_DIR = 'src/renderer/src/smoke/'
const RENDER_SMOKE_FILE_RE = /\.render\.test\.tsx$/
const RENDERER_LOCALE_IMPORT_RE = /\bfrom\s+['"]@shared\/locales\//
const SOURCE_CSS_TSX_READ_RE = /\breadFile(?:Sync)?\([^)\n]*['"`][^'"`\n]*\.(?:tsx|css)['"`]/
const START_TEST_HOST_RE = /\bstartTestHost\s*\(/
const GLOBAL_MUTATION_RE =
  /\bvi\.(?:mock|doMock|resetModules|stubGlobal|stubEnv)\s*\(|\bprocess\.env(?:\s*\[|\.\w+\s*=)/

/**
 * Converts a simple Vitest glob pattern (supporting `**` and `*`) to a RegExp.
 * @param {string} pattern
 */
function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '(?:.+/)?')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
  return new RegExp(`^${escaped}$`)
}

const INTEGRATION_PATTERNS = INTEGRATION_TESTS.map(globToRegExp)
const ISOLATED_PATTERNS = ISOLATED_UNIT_TESTS.map(globToRegExp)

/**
 * @param {string} dir
 * @param {string[]} out
 */
function collectTests(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectTests(full, out)
    else if (TEST_FILE_RE.test(entry.name)) out.push(relative(ROOT, full).split(sep).join('/'))
  }
}

/** @type {string[]} */
const files = []
for (const base of ['src', 'tools']) {
  const full = join(ROOT, base)
  if (existsSync(full)) collectTests(full, files)
}
files.sort()

/** @type {string[]} */
const errors = []

// 1. Verify declared project entries still exist and forbid coarse wildcard globs in forks.
for (const entry of INTEGRATION_TESTS) {
  if (entry.includes('*')) {
    if (!ALLOWED_INTEGRATION_GLOBS.has(entry)) {
      errors.push(
        `${entry}: wildcard globs in INTEGRATION_TESTS are disallowed (list forked tests explicitly in tools/testing/projects.mjs)`,
      )
    }
  } else if (!existsSync(join(ROOT, entry))) {
    errors.push(
      `${entry}: listed in INTEGRATION_TESTS (tools/testing/projects.mjs) but file does not exist`,
    )
  }
}
for (const entry of ISOLATED_UNIT_TESTS) {
  if (!entry.includes('*') && !existsSync(join(ROOT, entry))) {
    errors.push(
      `${entry}: listed in ISOLATED_UNIT_TESTS (tools/testing/projects.mjs) but file does not exist`,
    )
  }
}
for (const entry of ALLOWED_CORE_EXCEPTIONS) {
  if (!existsSync(join(ROOT, entry))) {
    errors.push(`${entry}: listed in ALLOWED_CORE_EXCEPTIONS but file does not exist`)
  }
}

for (const rel of files) {
  // 2. Disallow non-core UI, layout, desktop chrome, scraper, installer, inspector, and tool dirs.
  if (!ALLOWED_CORE_EXCEPTIONS.has(rel) && !FEATURE_REGRESSIONS.has(rel)) {
    const forbidden = FORBIDDEN_TEST_PREFIXES.find((prefix) => rel.startsWith(prefix))
    if (forbidden) {
      errors.push(
        `${rel}: tests under ${forbidden} are disallowed by AGENTS.md (cover core security, storage, or protocol boundaries instead)`,
      )
      continue
    }
  }

  // 3. Keep src/agent-host/ root clean: root test files must pair 1:1 with a root source module.
  if (/^src\/agent-host\/[^/]+\.test\.ts$/.test(rel)) {
    const pairedSource = rel.replace(/\.test\.ts$/, '.ts')
    if (!existsSync(join(ROOT, pairedSource))) {
      errors.push(
        `${rel}: orphan test file in src/agent-host/ root (no matching ${pairedSource}); place under a domain subdir or src/agent-host/integration/`,
      )
    }
  }

  const text = readFileSync(join(ROOT, rel), 'utf8')

  // 4. Disallow React DOM rendering tests and renderer locale copy assertions, except the render
  // smoke tests, which live in their own folder and only check that each view mounts.
  const renderSmoke = rel.startsWith(RENDER_SMOKE_DIR) && RENDER_SMOKE_FILE_RE.test(rel)
  if (RENDER_SMOKE_FILE_RE.test(rel) && !renderSmoke) {
    errors.push(`${rel}: render smoke tests belong in ${RENDER_SMOKE_DIR}`)
  }
  const reactDom = REACT_DOM_IMPORT_RE.test(text) && !STATIC_RENDER_REGRESSIONS.has(rel)
  if (reactDom || (!renderSmoke && TESTING_LIBRARY_IMPORT_RE.test(text))) {
    errors.push(`${rel}: React DOM rendering tests are disallowed by AGENTS.md`)
  }
  if (rel.startsWith('src/renderer/') && RENDERER_LOCALE_IMPORT_RE.test(text)) {
    errors.push(`${rel}: locale copy assertions in renderer tests are disallowed by AGENTS.md`)
  }
  if (SOURCE_CSS_TSX_READ_RE.test(text)) {
    errors.push(`${rel}: source-text assertions on .tsx/.css files are disallowed`)
  }

  // 5. Enforce Vitest project boundaries so fast `unit` stays non-isolated and lightweight.
  const inIntegration = INTEGRATION_PATTERNS.some((re) => re.test(rel))
  const inIsolated = ISOLATED_PATTERNS.some((re) => re.test(rel))

  if (START_TEST_HOST_RE.test(text) && !inIntegration) {
    errors.push(
      `${rel}: calls startTestHost() and must be matched by INTEGRATION_TESTS in tools/testing/projects.mjs`,
    )
  }

  if (!inIntegration && !inIsolated && GLOBAL_MUTATION_RE.test(text)) {
    errors.push(
      `${rel}: mutates module mocks, globals, or process.env in the non-isolated unit pool; add it to ISOLATED_UNIT_TESTS in tools/testing/projects.mjs`,
    )
  }
}

if (errors.length > 0) {
  console.error(
    `Test hygiene check failed (${errors.length} issue${errors.length === 1 ? '' : 's'}):`,
  )
  for (const err of errors) console.error(`  - ${err}`)
  process.exit(1)
}
