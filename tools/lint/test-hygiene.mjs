// @ts-check
// Enforces Kettu's test suite hygiene rules so the suite stays fast, focused on core boundaries,
// and safe to run in Vitest's non-isolated `unit` thread pool. Exits 1 when it finds violations.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { INTEGRATION_TESTS, ISOLATED_UNIT_TESTS } from '../testing/projects.mjs'
import testWaits from './test-waits.json' with { type: 'json' }

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
// The rule's own test imports this file, which must not scan the repository or exit.
const IS_MAIN = process.argv[1] === fileURLToPath(import.meta.url)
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
  // Which connection's answer may write another host's lists, and when its watches come back.
  'src/renderer/src/app/host-lists-retry.test.ts',
  'src/renderer/src/app/host-sessions.test.ts',
  'src/renderer/src/features/board/use-task-log.test.ts',
  // Channel role ceilings and hold enforcement in Bot channel configuration.
  'src/renderer/src/features/bots/channel-roles.test.ts',
  'src/renderer/src/features/files/use-preview-chat-resize.test.ts',
  'src/renderer/src/features/git/use-git-data.test.ts',
  // What typed text a plugin page sends to the plugin with each action.
  'src/renderer/src/features/plugin-pages/page-draft.test.ts',
  'src/renderer/src/features/remote-desktop/remote-desktop-client.test.ts',
  'src/renderer/src/features/requests/use-model-requests.test.ts',
  // The one stored copy of an unsent message: cleared wrongly, what the user wrote is lost.
  'src/renderer/src/features/session/composer/draft-send.test.ts',
  'src/renderer/src/features/settings/proxy.test.ts',
  'src/renderer/src/features/session/composer/image-work.test.ts',
  'src/renderer/src/features/session/composer/use-pick.test.ts',
  'src/renderer/src/features/session/composer/use-prompt-stash.test.ts',
  'src/renderer/src/features/session/link-open.test.ts',
  'src/renderer/src/features/session/markdown/diff-pool.test.ts',
  'src/renderer/src/features/session/markdown/mermaid-render.test.ts',
  'src/renderer/src/features/settings/providers/providers-section.test.ts',
  'src/renderer/src/features/sidebar/use-import-sessions.test.ts',
  // Stops replayed xterm history from echoing old terminal query responses back into a live pty.
  'src/renderer/src/features/terminal/xterm-replay.test.ts',
  'src/renderer/src/features/usage/plan-limits.test.ts',
  // An unknown remote workflow host must not receive fields it cannot enforce.
  'src/renderer/src/lib/workflow-host-save.test.ts',
  'src/renderer/src/lib/host.test.ts',
  'src/renderer/src/lib/markdown-reader-safe-html.test.ts',
  'src/renderer/src/lib/protected-surface-core.test.ts',
  'src/renderer/src/stores/artifacts-isolation.test.ts',
  'src/renderer/src/stores/bots-targets-isolation.test.ts',
  'src/renderer/src/stores/media-grants.test.ts',
  'src/renderer/src/stores/sent-messages.test.ts',
  'src/renderer/src/stores/session-pages.test.ts',
  'src/renderer/src/stores/routines-isolation.test.ts',
  'src/renderer/src/stores/store-sync.test.ts',
  'src/renderer/src/stores/usage-isolation.test.ts',
  'src/renderer/src/stores/web-previews.test.ts',
  // What the grid holds as the workbook that is saved: a cell missed here is lost from the file.
  'src/renderer/src/viewers/sheet/univer-data.test.ts',
  'src/agent-host/harnesses/sign-in-refresh.test.ts',
  'src/agent-host/model-requests/acp-messages.test.ts',
  'src/agent-host/model-requests/antigravity.test.ts',
  'src/agent-host/model-requests/pages.test.ts',
  'src/agent-host/vendor-usage/kilo.test.ts',
  'src/agent-host/vendor-usage/qoder.test.ts',
  'src/agent-host/vendor-usage/stored-sign-in.test.ts',
  // These rules guard against crashes that only show at runtime.
  'tools/lint/eslint-plugin.test.mjs',
  // Guards harness lag/drift classification and issue deduplication without touching harness-checks.json.
  'tools/harness-checks/drift-logic.test.mjs',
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
  // What a member may do to a task comes from the main process alone, and is done once.
  'src/renderer/src/features/team/tasks/wiring.test.ts',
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
  'src/renderer/src/features/overview/model.test.ts',
  'src/renderer/src/features/plugin-pages/media-viewer-model.test.ts',
  'src/renderer/src/features/session/entries/notice-entry.test.ts',
  'src/renderer/src/features/session/new-session/start-options.test.ts',
  'src/renderer/src/features/session/pet/actor.test.ts',
  'src/renderer/src/features/session/pet/days.test.ts',
  'src/renderer/src/features/session/pet/place.test.ts',
  'src/renderer/src/features/settings/providers/balance-after-test.test.ts',
  'src/renderer/src/features/settings/providers/add-provider-models.test.ts',
  'src/renderer/src/features/settings/theme-colors.test.ts',
  // Team tasks stay out of reach while their switch is off.
  'src/renderer/src/features/team/tasks/off.test.ts',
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

// Assertions on real elapsed time that predate the rule or came with Kettu's tests, counted per
// file. Only lower these.
export const LEGACY_REAL_TIME_ASSERTIONS = new Map([
  ['src/agent-host/acp/agy-system-message.test.ts', 1],
  ['src/agent-host/acp/agy-usage-refresh.test.ts', 1],
  ['src/agent-host/acp/providers-driver.test.ts', 1],
  ['src/agent-host/adapter-install.test.ts', 1],
  ['src/agent-host/agents.test.ts', 2],
  ['src/agent-host/bots/bot-space.test.ts', 1],
  ['src/agent-host/codex/thread-lifecycle.test.ts', 1],
  ['src/agent-host/dsh/connection.test.ts', 1],
  ['src/agent-host/git/events.test.ts', 1],
  ['src/agent-host/host/startup.test.ts', 1],
  ['src/agent-host/mcp-router/transports.test.ts', 1],
  ['src/agent-host/media.test.ts', 1],
  ['src/agent-host/opencode/connection.test.ts', 1],
  ['src/agent-host/plugin-runtime/agent-texts.test.ts', 1],
  ['src/agent-host/plugin-runtime/domains/process.test.ts', 1],
  ['src/agent-host/plugin-runtime/hooks.test.ts', 3],
  ['src/agent-host/plugin-runtime/memory-backend.test.ts', 1],
  ['src/agent-host/session-failure.test.ts', 1],
  ['src/agent-host/sessions/agy-poison-retry.test.ts', 1],
  ['src/agent-host/spawn-retry.test.ts', 1],
  ['src/agent-host/ssh/command-risk.test.ts', 1],
  ['src/agent-host/system-proxy-env.test.ts', 1],
  ['src/agent-host/vendor-usage/kilo.test.ts', 4],
  ['src/daemon/control-socket.test.ts', 1],
  ['src/daemon/daemon.test.ts', 1],
  ['src/main/account/loopback.test.ts', 1],
  ['src/main/browser/extension.test.ts', 1],
  ['src/main/remote-desktop/let-go.test.ts', 1],
  ['src/main/sharing/cloudflare.test.ts', 1],
  ['src/main/sync/provider-conflicts.test.ts', 1],
  ['src/plugin-host/plugins.test.ts', 4],
  ['src/remote-host/client-multi-relay.test.ts', 2],
  ['src/remote-host/wsl.test.ts', 2],
  ['src/renderer/src/web/sandbox-html.test.ts', 1],
  ['src/shared/console-transcript.test.ts', 1],
  ['src/shared/diagram/mermaid.test.ts', 1],
  ['src/shared/leading-markup.test.ts', 1],
  ['src/shared/log/forward-output.test.ts', 1],
  ['src/shared/log/redact.test.ts', 2],
  ['src/shared/markdown-formulas.test.ts', 1],
  ['src/shared/office-xml.test.ts', 1],
  ['src/shared/plain-line.test.ts', 1],
  ['src/shared/shell-output.test.ts', 1],
  ['src/shared/svg-icon.test.ts', 1],
  ['src/shared/theme-components/attributes.test.ts', 1],
  ['src/terminal-host/output-scanner.test.ts', 1],
])

// Real elapsed time: `Date.now() - startedAt`, but not a past timestamp such as `Date.now() - DAY_MS`.
const ELAPSED = String.raw`\b(?:Date|performance)\.now\(\)\s*-\s*(?!process\.)[a-z][\w.]*`
const STORED_ELAPSED_RE = new RegExp(String.raw`\b(\w+)\s*[:=]\s*${ELAPSED}`, 'g')
const COMPARISON_RE =
  /\bexpect\(((?:(?!\bexpect\b|\.to[A-Z])[\s\S])*?)\)\s*\.(?:not\s*\.\s*)?toBe(?:Less|Greater)Than/g
const FAKE_CLOCK_RE =
  /\bvi\.(?:useFakeTimers|setSystemTime)\b|\bspyOn\(\s*(?:Date|performance)\s*,|\b(?:Date|performance)\.now\s*=[^=]/
const TEST_CASE_RE = /^[ \t]*(?:it|test)\b/m
const BLOCK_START_RE = /^[ \t]*(?:(?:it|test)\b|(?:export )?(?:async )?function\b)/gm
const BEFORE_HOOK_RE = /\bbefore(?:Each|All)\([\s\S]*?\n[ \t]*\}\)/g

/**
 * Lines that compare real elapsed time, directly or through a name it was stored under. It matches
 * text only, so it misses unusual forms. A fake clock in the same test, a before hook or the code
 * above the first test turns it off.
 * @param {string} text
 * @returns {number[]}
 */
export function findRealTimeAssertions(text) {
  const names = [...text.matchAll(STORED_ELAPSED_RE)].map((match) => String.raw`\b${match[1]}\b`)
  const elapsed = new RegExp([ELAPSED, ...names].join('|'))
  const setup = [text.split(TEST_CASE_RE, 1)[0], ...(text.match(BEFORE_HOOK_RE) ?? [])].join('\n')
  if (FAKE_CLOCK_RE.test(setup)) return []
  const blocks = [...text.matchAll(BLOCK_START_RE)].map((match) => match.index)
  return [...text.matchAll(COMPARISON_RE)]
    .filter((match) => {
      const actual = match[1].replace(/,\s*['"`][\s\S]*$/, '') // Without the failure message.
      const block = text.slice(blocks.findLast((at) => at <= match.index) ?? 0, match.index)
      return elapsed.test(actual) && !FAKE_CLOCK_RE.test(block)
    })
    .map((match) => text.slice(0, match.index).split('\n').length)
}

/**
 * @param {string} rel
 * @param {string} text
 * @returns {string[]}
 */
export function realTimeErrors(rel, text) {
  const lines = findRealTimeAssertions(text)
  const allowed = LEGACY_REAL_TIME_ASSERTIONS.get(rel) ?? 0
  if (lines.length < allowed) {
    console.log(`${rel}: lower LEGACY_REAL_TIME_ASSERTIONS from ${allowed} to ${lines.length}`)
  }
  if (lines.length <= allowed) return []
  return [
    `${rel}: asserts real elapsed time on line ${lines.join(', ')} (${allowed} allowed), which fails on a busy machine; use a fake clock or assert the order of events`,
  ]
}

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
  if (IS_MAIN && existsSync(full)) collectTests(full, files)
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
for (const entry of LEGACY_REAL_TIME_ASSERTIONS.keys()) {
  if (!existsSync(join(ROOT, entry))) {
    errors.push(`${entry}: listed in LEGACY_REAL_TIME_ASSERTIONS but file does not exist`)
  }
}

// ESLint no longer visits the old name when a test moves or is deleted.
for (const file of Object.keys(testWaits)) {
  if (!existsSync(join(ROOT, file))) {
    errors.push(`${file}: remove the old entry from tools/lint/test-waits.json`)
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

  if (!inIntegration && !inIsolated && !renderSmoke && GLOBAL_MUTATION_RE.test(text)) {
    errors.push(
      `${rel}: mutates module mocks, globals, or process.env in the non-isolated unit pool; add it to ISOLATED_UNIT_TESTS in tools/testing/projects.mjs`,
    )
  }

  // 6. Disallow assertions on real elapsed time.
  errors.push(...realTimeErrors(rel, text))
}

if (IS_MAIN && errors.length > 0) {
  console.error(
    `Test hygiene check failed (${errors.length} issue${errors.length === 1 ? '' : 's'}):`,
  )
  for (const err of errors) console.error(`  - ${err}`)
  process.exit(1)
}
