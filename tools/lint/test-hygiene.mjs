// @ts-check
// Enforces Kettu's test suite hygiene rules so the suite stays fast, focused on core boundaries,
// and safe to run in Vitest's non-isolated `unit` thread pool. Exits 1 when it finds violations.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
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
  'src/renderer/src/features/session/composer/use-pick.test.ts',
  'src/renderer/src/features/session/composer/use-prompt-stash.test.ts',
  'src/renderer/src/features/session/markdown/diff-pool.test.ts',
  'src/renderer/src/features/settings/providers/providers-section.test.ts',
  'src/renderer/src/features/sidebar/use-import-sessions.test.ts',
  'src/renderer/src/features/usage/plan-limits.test.ts',
  'src/renderer/src/lib/host.test.ts',
  'src/renderer/src/lib/markdown-reader-safe-html.test.ts',
  'src/renderer/src/lib/protected-surface-core.test.ts',
  'src/renderer/src/stores/artifacts-isolation.test.ts',
  'src/renderer/src/stores/media-grants.test.ts',
  'src/renderer/src/stores/sent-messages.test.ts',
  'src/renderer/src/stores/store-sync.test.ts',
  'src/renderer/src/stores/web-previews.test.ts',
  'src/agent-host/harnesses/sign-in-refresh.test.ts',
  'src/agent-host/model-requests/acp-messages.test.ts',
  'src/agent-host/model-requests/antigravity.test.ts',
  'src/agent-host/model-requests/pages.test.ts',
  'src/agent-host/vendor-usage/kilo.test.ts',
  'src/agent-host/vendor-usage/qoder.test.ts',
  'src/agent-host/vendor-usage/stored-sign-in.test.ts',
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
const RENDERER_LOCALE_IMPORT_RE = /\bfrom\s+['"]@shared\/locales\//
const SOURCE_CSS_TSX_READ_RE = /\breadFile(?:Sync)?\([^)\n]*['"`][^'"`\n]*\.(?:tsx|css)['"`]/
const START_TEST_HOST_RE = /\bstartTestHost\s*\(/
const GLOBAL_MUTATION_RE =
  /\bvi\.(?:mock|doMock|resetModules|stubGlobal|stubEnv)\s*\(|\bprocess\.env(?:\s*\[|\.\w+\s*=)/

// Existing tests that still assert on real elapsed time; do not add entries or raise counts.
// Replace each real-time assertion with a fake/injected clock or a relative cost comparison,
// then lower or remove its entry here.
/** @type {ReadonlyMap<string, number>} */
export const LEGACY_REAL_TIME_ASSERTIONS = new Map([
  ['src/agent-host/acp/agy-usage-refresh.test.ts', 1],
  ['src/agent-host/acp/providers-driver.test.ts', 1],
  ['src/agent-host/adapter-install.test.ts', 1],
  ['src/agent-host/agents.test.ts', 2],
  ['src/agent-host/dsh/connection.test.ts', 1],
  ['src/agent-host/opencode/connection.test.ts', 1],
  ['src/agent-host/plugin-runtime/hooks.test.ts', 2],
  ['src/agent-host/plugin-runtime/memory-backend.test.ts', 1],
  ['src/agent-host/sessions/agy-poison-retry.test.ts', 1],
  ['src/agent-host/spawn-retry.test.ts', 1],
  ['src/agent-host/vendor-usage/kilo.test.ts', 4],
  ['src/main/account/loopback.test.ts', 1],
  ['src/main/browser/extension.test.ts', 1],
  ['src/main/remote-desktop/host-service.test.ts', 2],
  ['src/main/sync/provider-conflicts.test.ts', 1],
  ['src/plugin-host/plugins.test.ts', 4],
  ['src/remote-host/client-multi-relay.test.ts', 3],
  ['src/remote-host/client-resume-expiry.test.ts', 1],
  ['src/remote-host/wsl.test.ts', 2],
  ['src/shared/log/redact.test.ts', 1],
  ['src/shared/shell-output.test.ts', 1],
])

const REAL_CLOCK_PREFILTER_RE = /\b(?:Date\.now|performance\.now|hrtime|new\s+Date\s*\(\s*\))/
const ALL_CLOCKS = /** @type {const} */ (['date', 'performance', 'hrtime'])
const COMPARISON_MATCHERS = new Set([
  'toBeLessThan',
  'toBeLessThanOrEqual',
  'toBeGreaterThan',
  'toBeGreaterThanOrEqual',
  'toBe',
  'toEqual',
  'toStrictEqual',
  'toBeCloseTo',
])
const BOOLEAN_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual', 'toBeTruthy', 'toBeFalsy'])
const COMPARISON_OPS = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
])
const MATH_WRAPPERS = new Set(['abs', 'round', 'floor', 'ceil', 'trunc'])
const SUITE_CALL_NAMES = new Set(['describe', 'suite'])
const TEST_CALL_NAMES = new Set(['it', 'test'])
const BEFORE_HOOK_NAMES = new Set(['beforeEach', 'beforeAll'])
const EXPECT_MODIFIERS = new Set(['not', 'resolves', 'rejects'])
const SPY_MOCK_METHODS = new Set([
  'mockImplementation',
  'mockImplementationOnce',
  'mockReturnValue',
  'mockReturnValueOnce',
])

/**
 * @typedef {'date' | 'performance' | 'hrtime'} ClockKind
 * @typedef {{ line: number, column: number, clock: ClockKind, message: string }} RealTimeAssertion
 * @typedef {{
 *   parent: Scope | null,
 *   declared: Set<string>,
 *   clockAliases: Map<string, ClockKind>,
 *   clockVars: Map<string, ClockKind>,
 *   elapsedVars: Map<string, ClockKind>,
 *   clockContainers: Map<string, ClockKind>,
 *   elapsedContainers: Map<string, ClockKind>,
 *   spyVars: Map<string, ClockKind>,
 *   activeFakeClocks: Set<ClockKind>,
 * }} Scope
 */

/**
 * Strips parentheses and TypeScript type/non-null assertions from an expression.
 * @param {ts.Expression} expr
 * @returns {ts.Expression}
 */
function unwrapType(expr) {
  let cur = expr
  for (;;) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur)
    ) {
      cur = cur.expression
      continue
    }
    return cur
  }
}

/**
 * Strips type wrappers plus `await` for value-flow inspection.
 * @param {ts.Expression} expr
 * @returns {ts.Expression}
 */
function unwrapValue(expr) {
  let cur = unwrapType(expr)
  while (ts.isAwaitExpression(cur)) {
    cur = unwrapType(cur.expression)
  }
  return cur
}

/**
 * Returns a dotted member chain like `['Date', 'now']` or null if the expression is not a simple
 * identifier/property access chain.
 * @param {ts.Expression} raw
 * @returns {string[] | null}
 */
function memberChain(raw) {
  const expr = unwrapType(raw)
  if (ts.isIdentifier(expr)) return [expr.text]
  if (ts.isPropertyAccessExpression(expr)) {
    const head = memberChain(expr.expression)
    return head ? [...head, expr.name.text] : null
  }
  return null
}

/**
 * Recognizes a direct reference to a real-clock reader function (without calling it), such as
 * `Date.now`, `performance.now`, or `process.hrtime.bigint`.
 * @param {ts.Expression} raw
 * @returns {ClockKind | null}
 */
function clockFnRefKind(raw) {
  const chain = memberChain(raw)
  if (!chain) return null
  const trimmed =
    chain[0] === 'globalThis' || chain[0] === 'window' || chain[0] === 'self'
      ? chain.slice(1)
      : chain
  if (trimmed.length === 2 && trimmed[0] === 'Date' && trimmed[1] === 'now') return 'date'
  if (trimmed.length === 2 && trimmed[0] === 'performance' && trimmed[1] === 'now') {
    return 'performance'
  }
  if (trimmed.length === 2 && trimmed[0] === 'process' && trimmed[1] === 'hrtime') return 'hrtime'
  if (
    trimmed.length === 3 &&
    trimmed[0] === 'process' &&
    trimmed[1] === 'hrtime' &&
    trimmed[2] === 'bigint'
  ) {
    return 'hrtime'
  }
  return null
}

/**
 * Checks whether `raw` is a zero-argument `new Date()` expression.
 * @param {ts.Expression} raw
 * @returns {boolean}
 */
function isZeroArgNewDate(raw) {
  const expr = unwrapType(raw)
  if (!ts.isNewExpression(expr)) return false
  const chain = memberChain(expr.expression)
  if (!chain) return false
  const trimmed = chain[0] === 'globalThis' || chain[0] === 'window' ? chain.slice(1) : chain
  return (
    trimmed.length === 1 &&
    trimmed[0] === 'Date' &&
    (!expr.arguments || expr.arguments.length === 0)
  )
}

/**
 * Looks up a key in a lexical scope chain.
 * @template T
 * @param {Scope} scope
 * @param {'clockAliases' | 'clockVars' | 'elapsedVars' | 'clockContainers' | 'elapsedContainers' | 'spyVars'} table
 * @param {string} key
 * @returns {T | undefined}
 */
function lookupScope(scope, table, key) {
  /** @type {Scope | null} */
  let cur = scope
  while (cur) {
    const map = /** @type {Map<string, T>} */ (cur[table])
    if (map.has(key)) return map.get(key)
    cur = cur.parent
  }
  return undefined
}

/**
 * Collects all `<container>.<prop>` entries for `container` across the scope chain.
 * @param {Scope} scope
 * @param {'clockContainers' | 'elapsedContainers'} table
 * @param {string} container
 * @returns {Map<string, ClockKind>}
 */
function lookupContainerProps(scope, table, container) {
  /** @type {Map<string, ClockKind>} */
  const props = new Map()
  const prefix = `${container}.`
  /** @type {Scope | null} */
  let cur = scope
  while (cur) {
    for (const [key, kind] of cur[table]) {
      if (key.startsWith(prefix)) {
        const prop = key.slice(prefix.length)
        if (!props.has(prop)) props.set(prop, kind)
      }
    }
    cur = cur.parent
  }
  return props
}

/**
 * Finds the scope where `rootName` was declared, falling back to the current scope.
 * @param {Scope} scope
 * @param {string} rootName
 * @returns {Scope}
 */
function ownerScope(scope, rootName) {
  /** @type {Scope | null} */
  let cur = scope
  while (cur) {
    if (cur.declared.has(rootName)) return cur
    cur = cur.parent
  }
  return scope
}

/**
 * Creates a child lexical scope inheriting `activeFakeClocks`.
 * @param {Scope | null} parent
 * @returns {Scope}
 */
function createScope(parent) {
  return {
    parent,
    declared: new Set(),
    clockAliases: new Map(),
    clockVars: new Map(),
    elapsedVars: new Map(),
    clockContainers: new Map(),
    elapsedContainers: new Map(),
    spyVars: new Map(),
    activeFakeClocks: new Set(parent ? parent.activeFakeClocks : []),
  }
}

/**
 * Recognizes a real-clock timestamp read like `Date.now()`, `performance.now()`,
 * `process.hrtime.bigint()`, `process.hrtime()`, `new Date().getTime()`, or `+new Date()`.
 * @param {ts.Expression} raw
 * @param {Scope} scope
 * @returns {ClockKind | null}
 */
function readClockKind(raw, scope) {
  const expr = unwrapType(raw)
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.PlusToken) {
    return isZeroArgNewDate(expr.operand) ? 'date' : null
  }
  if (!ts.isCallExpression(expr)) return null

  const refKind = clockFnRefKind(expr.expression)
  if (refKind) {
    // `process.hrtime(start)` returns an elapsed delta, not a fresh timestamp sample.
    if (refKind === 'hrtime' && expr.arguments.length > 0) return null
    return refKind
  }

  const callee = unwrapType(expr.expression)
  if (ts.isIdentifier(callee)) {
    const aliasKind = lookupScope(scope, 'clockAliases', callee.text)
    if (aliasKind) return aliasKind
    if (
      callee.text === 'Number' &&
      expr.arguments.length === 1 &&
      isZeroArgNewDate(expr.arguments[0])
    ) {
      return 'date'
    }
  }

  if (
    ts.isPropertyAccessExpression(callee) &&
    (callee.name.text === 'getTime' || callee.name.text === 'valueOf') &&
    expr.arguments.length === 0 &&
    isZeroArgNewDate(callee.expression)
  ) {
    return 'date'
  }

  return null
}

/**
 * Parses `{ toFake: [...] }` / `{ apis: [...] }` options on `useFakeTimers` / `timers.enable`.
 * @param {ts.Expression | undefined} arg
 * @param {'toFake' | 'apis'} propName
 * @returns {ClockKind[]}
 */
function parseFakeTimerClocks(arg, propName) {
  if (!arg) return [...ALL_CLOCKS]
  const obj = unwrapType(arg)
  if (!ts.isObjectLiteralExpression(obj)) return [...ALL_CLOCKS]
  const prop = obj.properties.find(
    (p) =>
      ts.isPropertyAssignment(p) &&
      ((ts.isIdentifier(p.name) && p.name.text === propName) ||
        (ts.isStringLiteral(p.name) && p.name.text === propName)),
  )
  if (!prop || !ts.isPropertyAssignment(prop)) return [...ALL_CLOCKS]
  const list = unwrapType(prop.initializer)
  if (!ts.isArrayLiteralExpression(list)) return [...ALL_CLOCKS]
  /** @type {Set<ClockKind>} */
  const clocks = new Set()
  for (const el of list.elements) {
    const item = unwrapType(el)
    if (!ts.isStringLiteral(item) && !ts.isNoSubstitutionTemplateLiteral(item)) {
      return [...ALL_CLOCKS]
    }
    if (item.text === 'Date') clocks.add('date')
    else if (item.text === 'performance') clocks.add('performance')
    else if (item.text === 'hrtime') clocks.add('hrtime')
  }
  return [...clocks]
}

/**
 * Recognizes a `vi.spyOn(Date, 'now')` / `vi.spyOn(performance, 'now')` / `vi.spyOn(process.hrtime, ...)`
 * call and returns the clock kind being spied on (whether or not it is mocked yet).
 * @param {ts.Expression} raw
 * @returns {ClockKind | null}
 */
function spiedClockKind(raw) {
  const expr = unwrapValue(raw)
  if (!ts.isCallExpression(expr)) return null
  const callee = unwrapType(expr.expression)
  if (ts.isPropertyAccessExpression(callee) && ts.isCallExpression(unwrapType(callee.expression))) {
    const inner = spiedClockKind(callee.expression)
    if (inner) return inner
  }
  const chain = memberChain(callee)
  if (!chain || chain.length < 2) return null
  const last = chain[chain.length - 1]
  const prev = chain[chain.length - 2]
  if ((prev !== 'vi' && prev !== 'jest') || last !== 'spyOn' || expr.arguments.length < 2) {
    return null
  }
  const target = memberChain(expr.arguments[0])
  const method = unwrapType(expr.arguments[1])
  if (!target || (!ts.isStringLiteral(method) && !ts.isNoSubstitutionTemplateLiteral(method))) {
    return null
  }
  const trimmed = target[0] === 'globalThis' || target[0] === 'window' ? target.slice(1) : target
  if (trimmed.length === 1 && trimmed[0] === 'Date' && method.text === 'now') return 'date'
  if (trimmed.length === 1 && trimmed[0] === 'performance' && method.text === 'now') {
    return 'performance'
  }
  if (
    (trimmed.length === 2 &&
      trimmed[0] === 'process' &&
      trimmed[1] === 'hrtime' &&
      method.text === 'bigint') ||
    (trimmed.length === 1 && trimmed[0] === 'process' && method.text === 'hrtime')
  ) {
    return 'hrtime'
  }
  return null
}

/**
 * Inspects a single expression for calls or assignments that enable or disable fake clocks.
 * A bare `vi.spyOn(Date, 'now')` without `.mockImplementation`/`.mockReturnValue` still reads real
 * wall-clock time and does not count as a fake clock until its return value is mocked.
 * @param {ts.Expression} raw
 * @param {Map<string, Set<ClockKind>>} helperFakeClocks
 * @param {Scope | null} [scope]
 * @returns {{ enable: ClockKind[], disable: ClockKind[] }}
 */
function inspectFakeClockControl(raw, helperFakeClocks, scope = null) {
  const expr = unwrapValue(raw)
  /** @type {ClockKind[]} */
  const enable = []
  /** @type {ClockKind[]} */
  const disable = []

  // Direct clock overrides like `Date.now = () => ...` or `performance.now = ...`.
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const targetClock = clockFnRefKind(expr.left)
    if (targetClock) enable.push(targetClock)
    return { enable, disable }
  }

  if (ts.isVoidExpression(expr)) {
    return inspectFakeClockControl(expr.expression, helperFakeClocks, scope)
  }

  if (!ts.isCallExpression(expr)) return { enable, disable }

  const callee = unwrapType(expr.expression)

  // Chained spy mocking: `vi.spyOn(Date, 'now').mockImplementation(...)` or `spy.mockReturnValue(...)`.
  if (ts.isPropertyAccessExpression(callee)) {
    const methodName = callee.name.text
    const receiver = unwrapType(callee.expression)
    const inlineSpyClock = spiedClockKind(receiver)
    const varSpyClock =
      scope && ts.isIdentifier(receiver)
        ? (lookupScope(scope, 'spyVars', receiver.text) ?? null)
        : null
    const spyClock = inlineSpyClock ?? varSpyClock
    if (spyClock) {
      if (SPY_MOCK_METHODS.has(methodName)) enable.push(spyClock)
      else if (methodName === 'mockRestore') disable.push(spyClock)
    }
    if (ts.isCallExpression(receiver)) {
      const inner = inspectFakeClockControl(receiver, helperFakeClocks, scope)
      enable.push(...inner.enable)
      disable.push(...inner.disable)
    }
  }

  const chain = memberChain(callee)
  if (!chain) return { enable, disable }
  const last = chain[chain.length - 1]
  const prev = chain.length >= 2 ? chain[chain.length - 2] : null

  if ((prev === 'vi' || prev === 'jest') && last === 'useFakeTimers') {
    enable.push(...parseFakeTimerClocks(expr.arguments[0], 'toFake'))
  } else if ((prev === 'vi' || prev === 'jest') && last === 'useRealTimers') {
    disable.push(...ALL_CLOCKS)
  } else if ((prev === 'vi' || prev === 'jest') && last === 'restoreAllMocks') {
    if (scope) {
      for (const clock of scope.spyVars.values()) disable.push(clock)
    }
  } else if ((prev === 'vi' || prev === 'jest') && last === 'setSystemTime') {
    enable.push('date')
  } else if (prev === 'timers' && last === 'enable') {
    enable.push(...parseFakeTimerClocks(expr.arguments[0], 'apis'))
  } else if (prev === 'timers' && last === 'reset') {
    disable.push(...ALL_CLOCKS)
  } else if (prev === 'vi' && last === 'stubGlobal' && expr.arguments.length >= 1) {
    const nameArg = unwrapType(expr.arguments[0])
    if (ts.isStringLiteral(nameArg) || ts.isNoSubstitutionTemplateLiteral(nameArg)) {
      if (nameArg.text === 'Date') enable.push('date')
      else if (nameArg.text === 'performance') enable.push('performance')
    }
  } else if (chain.length === 1) {
    const helperClocks = helperFakeClocks.get(chain[0])
    if (helperClocks) enable.push(...helperClocks)
  }

  return { enable, disable }
}

/**
 * Applies top-level fake-clock state changes from a single statement (without entering nested
 * callbacks such as `afterEach` or `cleanups.push`).
 * @param {ts.Statement} stmt
 * @param {Set<ClockKind>} active
 * @param {Map<string, Set<ClockKind>>} helperFakeClocks
 * @param {Scope | null} [scope]
 */
function applyStatementClockChanges(stmt, active, helperFakeClocks, scope = null) {
  /** @param {ts.Expression} expr */
  const applyExpr = (expr) => {
    const { enable, disable } = inspectFakeClockControl(expr, helperFakeClocks, scope)
    for (const c of enable) active.add(c)
    for (const c of disable) active.delete(c)
  }
  if (ts.isExpressionStatement(stmt)) {
    applyExpr(stmt.expression)
  } else if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      if (!decl.initializer) continue
      if (scope && ts.isIdentifier(decl.name)) {
        const spyClock = spiedClockKind(decl.initializer)
        if (spyClock) scope.spyVars.set(decl.name.text, spyClock)
      }
      applyExpr(decl.initializer)
    }
  } else if (ts.isTryStatement(stmt)) {
    for (const s of stmt.tryBlock.statements) {
      applyStatementClockChanges(s, active, helperFakeClocks, scope)
    }
    if (stmt.finallyBlock) {
      for (const s of stmt.finallyBlock.statements) {
        applyStatementClockChanges(s, active, helperFakeClocks, scope)
      }
    }
  }
}

/**
 * Collects variables that are manually incremented/decremented (e.g. `clock += 10`, `now += 60_000`),
 * which represent test-controlled synthetic clocks rather than real-clock samples.
 * @param {ts.Node} root
 * @returns {Set<string>}
 */
function collectManuallyAdvancedVars(root) {
  /** @type {Set<string>} */
  const mutated = new Set()
  /** @param {ts.Node} node */
  function visit(node) {
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.MinusEqualsToken) &&
      ts.isIdentifier(unwrapType(node.left))
    ) {
      mutated.add(/** @type {ts.Identifier} */ (unwrapType(node.left)).text)
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken) &&
      ts.isIdentifier(unwrapType(node.operand))
    ) {
      mutated.add(/** @type {ts.Identifier} */ (unwrapType(node.operand)).text)
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(unwrapType(node.left))
    ) {
      const name = /** @type {ts.Identifier} */ (unwrapType(node.left)).text
      const rhs = unwrapType(node.right)
      if (
        ts.isBinaryExpression(rhs) &&
        (rhs.operatorToken.kind === ts.SyntaxKind.PlusToken ||
          rhs.operatorToken.kind === ts.SyntaxKind.MinusToken) &&
        ts.isIdentifier(unwrapType(rhs.left)) &&
        /** @type {ts.Identifier} */ (unwrapType(rhs.left)).text === name
      ) {
        mutated.add(name)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return mutated
}

/**
 * Extracts the function body of a named helper declaration (`function foo() {}` or
 * `const foo = (...) => ...`).
 * @param {ts.Statement} stmt
 * @returns {Array<{ name: string, fn: ts.FunctionLikeDeclaration }>}
 */
function namedFunctionsInStatement(stmt) {
  if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
    return [{ name: stmt.name.text, fn: stmt }]
  }
  if (ts.isVariableStatement(stmt)) {
    /** @type {Array<{ name: string, fn: ts.FunctionLikeDeclaration }>} */
    const found = []
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
      const init = unwrapType(decl.initializer)
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
        found.push({ name: decl.name.text, fn: init })
      }
    }
    return found
  }
  return []
}

/**
 * Computes which named helper functions in a file enable fake clocks on return (fixed-point
 * iteration so `setup()` calling `stopClock()` is recognized).
 * @param {ts.SourceFile} sourceFile
 * @returns {Map<string, Set<ClockKind>>}
 */
function collectHelperFakeClocks(sourceFile) {
  /** @type {Array<{ name: string, fn: ts.FunctionLikeDeclaration }>} */
  const helpers = []
  /** @param {ts.Node} node */
  function collect(node) {
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      for (const stmt of node.statements) helpers.push(...namedFunctionsInStatement(stmt))
    }
    ts.forEachChild(node, collect)
  }
  collect(sourceFile)

  /** @type {Map<string, Set<ClockKind>>} */
  const map = new Map()
  for (let pass = 0; pass < 5; pass++) {
    let changed = false
    for (const { name, fn } of helpers) {
      const helperScope = createScope(null)
      if (fn.body && ts.isBlock(fn.body)) {
        for (const stmt of fn.body.statements) {
          applyStatementClockChanges(stmt, helperScope.activeFakeClocks, map, helperScope)
        }
      } else if (fn.body) {
        const { enable, disable } = inspectFakeClockControl(fn.body, map, helperScope)
        for (const c of enable) helperScope.activeFakeClocks.add(c)
        for (const c of disable) helperScope.activeFakeClocks.delete(c)
      }
      const active = helperScope.activeFakeClocks
      if (active.size === 0) continue
      const prev = map.get(name)
      if (!prev || prev.size !== active.size || [...active].some((c) => !prev.has(c))) {
        map.set(name, active)
        changed = true
      }
    }
    if (!changed) break
  }
  return map
}

/**
 * Recognizes the root Vitest/Node test call kind (`describe`, `it`/`test`, `beforeEach`/`beforeAll`)
 * including modifiers like `it.each(...)`, `it.skipIf(...)`, `describe.only(...)`.
 * @param {ts.CallExpression} call
 * @returns {{ kind: 'suite' | 'test' | 'before', callback: ts.FunctionLikeDeclaration } | null}
 */
function classifyTestCall(call) {
  let root = unwrapType(call.expression)
  // Handle curried forms like `it.each(cases)('name', () => ...)` and `it.skipIf(cond)('name', ...)`.
  if (ts.isCallExpression(root)) root = unwrapType(root.expression)
  const chain = memberChain(root)
  if (!chain || chain.length === 0) return null
  const head = chain[0]
  /** @type {'suite' | 'test' | 'before' | null} */
  let kind = null
  if (SUITE_CALL_NAMES.has(head)) kind = 'suite'
  else if (TEST_CALL_NAMES.has(head)) kind = 'test'
  else if (BEFORE_HOOK_NAMES.has(head)) kind = 'before'
  if (!kind) return null

  for (let i = call.arguments.length - 1; i >= 0; i--) {
    const arg = unwrapType(call.arguments[i])
    if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
      return { kind, callback: arg }
    }
  }
  return null
}

/**
 * Extracts `{ container, prop }` when `raw` reads an element from a tracked array/container, such as
 * `arr[0]`, `arr[1]!.at`, `arr.at(0)?.at`, or `map.get(k)`.
 * @param {ts.Expression} raw
 * @returns {{ container: string, prop: string | null } | null}
 */
function containerElementAccess(raw) {
  const expr = unwrapType(raw)
  if (ts.isPropertyAccessExpression(expr)) {
    const inner = containerElementAccess(expr.expression)
    if (inner && inner.prop === null) {
      return { container: inner.container, prop: expr.name.text }
    }
    return null
  }
  if (ts.isElementAccessExpression(expr)) {
    const base = unwrapType(expr.expression)
    if (ts.isIdentifier(base)) return { container: base.text, prop: null }
    return null
  }
  if (ts.isCallExpression(expr)) {
    const callee = unwrapType(expr.expression)
    if (
      ts.isPropertyAccessExpression(callee) &&
      (callee.name.text === 'at' || callee.name.text === 'get') &&
      ts.isIdentifier(unwrapType(callee.expression))
    ) {
      const base = /** @type {ts.Identifier} */ (unwrapType(callee.expression))
      return { container: base.text, prop: null }
    }
  }
  return null
}

/**
 * Returns the real-clock kind if `raw` holds a real-clock timestamp sample (either a direct clock
 * read, a tracked `clockVars` identifier/property, or an element of a tracked `clockContainers`).
 * @param {ts.Expression} raw
 * @param {Scope} scope
 * @returns {ClockKind | null}
 */
function clockSampleKind(raw, scope) {
  const expr = unwrapType(raw)
  const direct = readClockKind(expr, scope)
  if (direct) return scope.activeFakeClocks.has(direct) ? null : direct

  if (ts.isIdentifier(expr)) {
    const kind = lookupScope(scope, 'clockVars', expr.text)
    return kind && !scope.activeFakeClocks.has(kind) ? kind : null
  }
  const chain = memberChain(expr)
  if (chain && chain.length === 2) {
    const kind = lookupScope(scope, 'clockVars', `${chain[0]}.${chain[1]}`)
    return kind && !scope.activeFakeClocks.has(kind) ? kind : null
  }
  const elem = containerElementAccess(expr)
  if (elem) {
    const key = elem.prop ? `${elem.container}.${elem.prop}` : elem.container
    const kind = lookupScope(scope, 'clockContainers', key)
    return kind && !scope.activeFakeClocks.has(kind) ? kind : null
  }
  return null
}

/**
 * Returns the real-clock kind if `raw` evaluates to a real elapsed duration (for example
 * `Date.now() - startedAt`, `elapsedMs`, `dialedOrder[1]!.at - dialedOrder[0]!.at`,
 * `Number(process.hrtime.bigint() - start) / 1e6`, or `process.hrtime(start)`).
 * @param {ts.Expression} raw
 * @param {Scope} scope
 * @param {Map<string, ClockKind>} helperReturnsElapsed
 * @returns {ClockKind | null}
 */
function realElapsedKind(raw, scope, helperReturnsElapsed) {
  const expr = unwrapValue(raw)

  if (ts.isIdentifier(expr)) {
    const kind = lookupScope(scope, 'elapsedVars', expr.text)
    return kind && !scope.activeFakeClocks.has(kind) ? kind : null
  }

  const chain = memberChain(expr)
  if (chain && chain.length === 2) {
    const kind = lookupScope(scope, 'elapsedVars', `${chain[0]}.${chain[1]}`)
    return kind && !scope.activeFakeClocks.has(kind) ? kind : null
  }

  const elem = containerElementAccess(expr)
  if (elem) {
    const key = elem.prop ? `${elem.container}.${elem.prop}` : elem.container
    const kind = lookupScope(scope, 'elapsedContainers', key)
    if (kind && !scope.activeFakeClocks.has(kind)) return kind
    // Indexing into an hrtime delta tuple (`diff[0]`, `diff[1]`).
    if (elem.prop === null) {
      const tupleKind = lookupScope(scope, 'elapsedVars', elem.container)
      if (tupleKind === 'hrtime' && !scope.activeFakeClocks.has('hrtime')) return 'hrtime'
    }
  }

  // `process.hrtime(start)` returns an elapsed tuple `[seconds, nanoseconds]`.
  if (ts.isCallExpression(expr)) {
    if (
      clockFnRefKind(expr.expression) === 'hrtime' &&
      expr.arguments.length === 1 &&
      clockSampleKind(expr.arguments[0], scope) === 'hrtime'
    ) {
      return scope.activeFakeClocks.has('hrtime') ? null : 'hrtime'
    }

    const callee = unwrapType(expr.expression)
    if (ts.isIdentifier(callee)) {
      if (callee.text === 'Number' && expr.arguments.length === 1) {
        return realElapsedKind(expr.arguments[0], scope, helperReturnsElapsed)
      }
      const helperKind = helperReturnsElapsed.get(callee.text)
      if (helperKind && !scope.activeFakeClocks.has(helperKind)) return helperKind
    }

    if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(unwrapType(callee.expression)) &&
      /** @type {ts.Identifier} */ (unwrapType(callee.expression)).text === 'Math' &&
      MATH_WRAPPERS.has(callee.name.text) &&
      expr.arguments.length === 1
    ) {
      return realElapsedKind(expr.arguments[0], scope, helperReturnsElapsed)
    }

    if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(unwrapType(callee.expression)) &&
      /** @type {ts.Identifier} */ (unwrapType(callee.expression)).text === 'Promise' &&
      callee.name.text === 'resolve' &&
      expr.arguments.length === 1
    ) {
      return realElapsedKind(expr.arguments[0], scope, helperReturnsElapsed)
    }
  }

  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind
    if (op === ts.SyntaxKind.MinusToken) {
      const leftElapsed = realElapsedKind(expr.left, scope, helperReturnsElapsed)
      const rightElapsed = realElapsedKind(expr.right, scope, helperReturnsElapsed)
      if (leftElapsed) return leftElapsed
      if (rightElapsed) return rightElapsed

      // Difference of two real-clock timestamp samples of the same clock kind.
      const leftSample = clockSampleKind(expr.left, scope)
      const rightSample = clockSampleKind(expr.right, scope)
      if (leftSample && rightSample && leftSample === rightSample) {
        return leftSample
      }
      return null
    }
    if (
      op === ts.SyntaxKind.PlusToken ||
      op === ts.SyntaxKind.AsteriskToken ||
      op === ts.SyntaxKind.SlashToken ||
      op === ts.SyntaxKind.PercentToken
    ) {
      const leftElapsed = realElapsedKind(expr.left, scope, helperReturnsElapsed)
      if (leftElapsed) return leftElapsed
      return realElapsedKind(expr.right, scope, helperReturnsElapsed)
    }
  }

  return null
}

/**
 * Checks whether an expression contains a comparison of a real elapsed time against a non-elapsed
 * threshold (for example `elapsed < 500` or `Date.now() - start <= 1000`), while allowing relative
 * comparisons between two elapsed costs (such as `longMs < shortMs * 4`).
 * @param {ts.Expression} raw
 * @param {Scope} scope
 * @param {Map<string, ClockKind>} helperReturnsElapsed
 * @returns {ClockKind | null}
 */
function findElapsedComparison(raw, scope, helperReturnsElapsed) {
  const expr = unwrapType(raw)
  if (!ts.isBinaryExpression(expr)) return null
  const op = expr.operatorToken.kind
  if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
    return (
      findElapsedComparison(expr.left, scope, helperReturnsElapsed) ??
      findElapsedComparison(expr.right, scope, helperReturnsElapsed)
    )
  }
  if (!COMPARISON_OPS.has(op)) return null
  const left = realElapsedKind(expr.left, scope, helperReturnsElapsed)
  const right = realElapsedKind(expr.right, scope, helperReturnsElapsed)
  if (left && right) return null
  return left ?? right
}

/**
 * Unwraps a Vitest `expect(...)` / `expect.soft(...)` / `expect.poll(...)` matcher call and returns
 * its actual expression and matcher name, ignoring any second diagnostic-message argument.
 * @param {ts.CallExpression} call
 * @returns {{ actual: ts.Expression, matcher: string, matcherArgs: readonly ts.Expression[] } | null}
 */
function parseExpectMatcherCall(call) {
  const callee = unwrapType(call.expression)
  if (!ts.isPropertyAccessExpression(callee)) return null
  const matcher = callee.name.text
  if (!COMPARISON_MATCHERS.has(matcher) && !BOOLEAN_MATCHERS.has(matcher)) return null

  let cur = unwrapType(callee.expression)
  while (ts.isPropertyAccessExpression(cur) && EXPECT_MODIFIERS.has(cur.name.text)) {
    cur = unwrapType(cur.expression)
  }
  if (!ts.isCallExpression(cur) || cur.arguments.length === 0) return null

  const expectChain = memberChain(cur.expression)
  if (!expectChain || expectChain[0] !== 'expect') return null

  if (expectChain.length === 1 || (expectChain.length === 2 && expectChain[1] === 'soft')) {
    return { actual: cur.arguments[0], matcher, matcherArgs: call.arguments }
  }

  if (expectChain.length === 2 && expectChain[1] === 'poll') {
    const fn = unwrapType(cur.arguments[0])
    if (ts.isArrowFunction(fn)) {
      if (!ts.isBlock(fn.body)) {
        return { actual: fn.body, matcher, matcherArgs: call.arguments }
      }
      if (fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0])) {
        const ret = fn.body.statements[0].expression
        if (ret) return { actual: ret, matcher, matcherArgs: call.arguments }
      }
    }
  }

  return null
}

/**
 * Finds which named helpers in a file return an elapsed-time expression when run under a real clock.
 * @param {ts.SourceFile} sourceFile
 * @param {Map<string, Set<ClockKind>>} helperFakeClocks
 * @param {Set<string>} mutatedVars
 * @returns {Map<string, ClockKind>}
 */
function collectHelperElapsedReturns(sourceFile, helperFakeClocks, mutatedVars) {
  /** @type {Map<string, ClockKind>} */
  const returns = new Map()
  /** @param {ts.Node} node */
  function visit(node) {
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      for (const stmt of node.statements) {
        for (const { name, fn } of namedFunctionsInStatement(stmt)) {
          if (helperFakeClocks.has(name)) continue
          const scope = createScope(null)
          if (fn.body && ts.isBlock(fn.body)) {
            for (const s of fn.body.statements) {
              recordDataFlow(s, scope, mutatedVars, returns)
              if (ts.isReturnStatement(s) && s.expression) {
                const kind = realElapsedKind(s.expression, scope, returns)
                if (kind) returns.set(name, kind)
              }
            }
          } else if (fn.body) {
            const kind = realElapsedKind(fn.body, scope, returns)
            if (kind) returns.set(name, kind)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return returns
}

/**
 * Records variable and container data flow from `node` into `scope` (and into enclosing owner scopes
 * for mutations of outer variables or arrays, such as `dialedOrder.push({ at: Date.now() - t0 })`).
 * @param {ts.Node} node
 * @param {Scope} scope
 * @param {Set<string>} mutatedVars
 * @param {Map<string, ClockKind>} helperReturnsElapsed
 */
function recordExpressionFlow(node, scope, mutatedVars, helperReturnsElapsed) {
  const expr = unwrapType(/** @type {ts.Expression} */ (node))

  // Assignment: `x = ...` or `obj.prop = ...` or `arr[i] = ...`.
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const lhs = unwrapType(expr.left)
    const rhs = expr.right
    if (ts.isIdentifier(lhs)) {
      const target = ownerScope(scope, lhs.text)
      target.clockAliases.delete(lhs.text)
      target.clockVars.delete(lhs.text)
      target.elapsedVars.delete(lhs.text)
      if (!mutatedVars.has(lhs.text)) {
        const alias = clockFnRefKind(rhs)
        const elapsed = realElapsedKind(rhs, scope, helperReturnsElapsed)
        const sample = clockSampleKind(rhs, scope)
        if (alias) target.clockAliases.set(lhs.text, alias)
        else if (elapsed) target.elapsedVars.set(lhs.text, elapsed)
        else if (sample) target.clockVars.set(lhs.text, sample)
      }
    } else {
      const lhsChain = memberChain(lhs)
      if (lhsChain && lhsChain.length === 2) {
        const key = `${lhsChain[0]}.${lhsChain[1]}`
        const target = ownerScope(scope, lhsChain[0])
        target.clockVars.delete(key)
        target.elapsedVars.delete(key)
        const elapsed = realElapsedKind(rhs, scope, helperReturnsElapsed)
        const sample = clockSampleKind(rhs, scope)
        if (elapsed) target.elapsedVars.set(key, elapsed)
        else if (sample) target.clockVars.set(key, sample)
      } else {
        const elem = containerElementAccess(lhs)
        if (elem) {
          const target = ownerScope(scope, elem.container)
          recordContainerEntry(target, elem.container, elem.prop, rhs, scope, helperReturnsElapsed)
        }
      }
    }
    return
  }

  // Container writes: `arr.push(...)`, `map.set(k, ...)`.
  if (ts.isCallExpression(expr)) {
    const callee = unwrapType(expr.expression)
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(unwrapType(callee.expression))) {
      const container = /** @type {ts.Identifier} */ (unwrapType(callee.expression)).text
      const target = ownerScope(scope, container)
      if (callee.name.text === 'push' || callee.name.text === 'unshift') {
        for (const arg of expr.arguments) {
          recordContainerEntry(target, container, null, arg, scope, helperReturnsElapsed)
        }
      } else if (callee.name.text === 'set' && expr.arguments.length >= 2) {
        recordContainerEntry(
          target,
          container,
          null,
          expr.arguments[1],
          scope,
          helperReturnsElapsed,
        )
      }
    }
  }
}

/**
 * Records a clock sample or elapsed duration written into `container` (or an object property inside
 * it, such as `dialedOrder.push({ url, at: Date.now() - t0 })`).
 * @param {Scope} targetScope
 * @param {string} container
 * @param {string | null} prop
 * @param {ts.Expression} rawValue
 * @param {Scope} evalScope
 * @param {Map<string, ClockKind>} helperReturnsElapsed
 */
function recordContainerEntry(
  targetScope,
  container,
  prop,
  rawValue,
  evalScope,
  helperReturnsElapsed,
) {
  const value = unwrapType(rawValue)
  if (prop === null && ts.isObjectLiteralExpression(value)) {
    for (const item of value.properties) {
      if (ts.isShorthandPropertyAssignment(item)) {
        recordContainerEntry(
          targetScope,
          container,
          item.name.text,
          item.name,
          evalScope,
          helperReturnsElapsed,
        )
        continue
      }
      if (!ts.isPropertyAssignment(item)) continue
      const keyName = ts.isIdentifier(item.name)
        ? item.name.text
        : ts.isStringLiteral(item.name)
          ? item.name.text
          : null
      if (!keyName) continue
      recordContainerEntry(
        targetScope,
        container,
        keyName,
        item.initializer,
        evalScope,
        helperReturnsElapsed,
      )
    }
    return
  }
  const key = prop ? `${container}.${prop}` : container
  const elapsed = realElapsedKind(value, evalScope, helperReturnsElapsed)
  if (elapsed) {
    targetScope.elapsedContainers.set(key, elapsed)
    return
  }
  const sample = clockSampleKind(value, evalScope)
  if (sample) {
    targetScope.clockContainers.set(key, sample)
  }
}

/**
 * Propagates tracked element properties from `container` to `varName` (for example
 * `const first = dialedOrder[0]!` or `const [first, second] = dialedOrder`).
 * @param {Scope} scope
 * @param {string} varName
 * @param {string} container
 */
function propagateContainerElement(scope, varName, container) {
  const scalarElapsed = lookupScope(scope, 'elapsedContainers', container)
  if (scalarElapsed) scope.elapsedVars.set(varName, scalarElapsed)
  else {
    const scalarClock = lookupScope(scope, 'clockContainers', container)
    if (scalarClock) scope.clockVars.set(varName, scalarClock)
  }
  for (const [prop, kind] of lookupContainerProps(scope, 'elapsedContainers', container)) {
    scope.elapsedVars.set(`${varName}.${prop}`, kind)
  }
  for (const [prop, kind] of lookupContainerProps(scope, 'clockContainers', container)) {
    scope.clockVars.set(`${varName}.${prop}`, kind)
  }
}

/**
 * Records declarations and top-level assignments from a single statement into `scope`.
 * @param {ts.Statement} stmt
 * @param {Scope} scope
 * @param {Set<string>} mutatedVars
 * @param {Map<string, ClockKind>} helperReturnsElapsed
 */
function recordDataFlow(stmt, scope, mutatedVars, helperReturnsElapsed) {
  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isArrayBindingPattern(decl.name) && decl.initializer) {
        const init = unwrapType(decl.initializer)
        if (ts.isIdentifier(init)) {
          for (const el of decl.name.elements) {
            if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) {
              scope.declared.add(el.name.text)
              if (!mutatedVars.has(el.name.text)) {
                propagateContainerElement(scope, el.name.text, init.text)
              }
            }
          }
        }
        continue
      }
      if (!ts.isIdentifier(decl.name)) continue
      const name = decl.name.text
      scope.declared.add(name)
      if (!decl.initializer || mutatedVars.has(name)) continue
      const alias = clockFnRefKind(decl.initializer)
      const elapsed = realElapsedKind(decl.initializer, scope, helperReturnsElapsed)
      const sample = clockSampleKind(decl.initializer, scope)
      if (alias) scope.clockAliases.set(name, alias)
      else if (elapsed) scope.elapsedVars.set(name, elapsed)
      else if (sample) scope.clockVars.set(name, sample)
      else {
        const elem = containerElementAccess(decl.initializer)
        if (elem && elem.prop === null) {
          propagateContainerElement(scope, name, elem.container)
        }
      }
    }
  } else if (ts.isExpressionStatement(stmt)) {
    recordExpressionFlow(stmt.expression, scope, mutatedVars, helperReturnsElapsed)
  }
}

/**
 * Scans a TypeScript/JavaScript test file for assertions on real elapsed wall-clock or monotonic
 * time (such as `expect(Date.now() - started).toBeLessThan(1_000)` or
 * `expect(dialedOrder[1]!.at - dialedOrder[0]!.at).toBeLessThan(500)`).
 *
 * Allows:
 * - Tests controlled by a fake clock (`vi.useFakeTimers`, `vi.spyOn(Date, 'now')`,
 *   `vi.setSystemTime`, or file-local helper functions that install one).
 * - Real time used only for polling deadlines, timeouts, or diagnostic log/error/expect messages.
 * - Timestamp range/order checks and relative comparisons between two elapsed measurements.
 *
 * @param {string} text
 * @param {string} [filePath]
 * @returns {RealTimeAssertion[]}
 */
export function findRealTimeAssertions(text, filePath = 'test.ts') {
  if (!REAL_CLOCK_PREFILTER_RE.test(text)) return []

  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false, scriptKind)
  const mutatedVars = collectManuallyAdvancedVars(sourceFile)
  const helperFakeClocks = collectHelperFakeClocks(sourceFile)
  const helperReturnsElapsed = collectHelperElapsedReturns(
    sourceFile,
    helperFakeClocks,
    mutatedVars,
  )

  /** @type {RealTimeAssertion[]} */
  const directFindings = []
  /** @type {Map<string, RealTimeAssertion[]>} */
  const helperFindings = new Map()
  /** @type {Map<string, Set<ClockKind>[]>} */
  const helperCallSites = new Map()

  /**
   * @param {ts.Node} node
   * @param {ClockKind} clock
   * @param {string | null} inHelper
   */
  function report(node, clock, inHelper) {
    const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    /** @type {RealTimeAssertion} */
    const finding = {
      line: pos.line + 1,
      column: pos.character + 1,
      clock,
      message:
        'asserts on real elapsed time without a fake clock (use vi.useFakeTimers / an injected clock, or compare two costs)',
    }
    if (inHelper) {
      const list = helperFindings.get(inHelper) ?? []
      list.push(finding)
      helperFindings.set(inHelper, list)
    } else {
      directFindings.push(finding)
    }
  }

  /**
   * Pre-scans `beforeEach` / `beforeAll` hooks in a suite or file body so every sibling test
   * inherits their fake clocks regardless of statement order.
   * @param {readonly ts.Statement[]} statements
   * @param {Scope} scope
   */
  function collectSuiteHookClocks(statements, scope) {
    for (const stmt of statements) {
      if (!ts.isExpressionStatement(stmt)) continue
      const expr = unwrapType(stmt.expression)
      if (!ts.isCallExpression(expr)) continue
      const classified = classifyTestCall(expr)
      if (!classified || classified.kind !== 'before') continue
      const body = classified.callback.body
      if (body && ts.isBlock(body)) {
        for (const s of body.statements) {
          applyStatementClockChanges(s, scope.activeFakeClocks, helperFakeClocks, scope)
        }
      } else if (body) {
        const { enable } = inspectFakeClockControl(body, helperFakeClocks, scope)
        for (const c of enable) scope.activeFakeClocks.add(c)
      }
    }
  }

  /**
   * @param {readonly ts.Statement[]} statements
   * @param {Scope} scope
   * @param {string | null} inHelper
   * @param {boolean} isSuiteLevel
   */
  function walkStatements(statements, scope, inHelper, isSuiteLevel) {
    if (isSuiteLevel) collectSuiteHookClocks(statements, scope)

    // Pre-declare hoisted function names and local variable names in this block.
    /** @type {Set<string>} */
    const namedHelpersHere = new Set()
    for (const stmt of statements) {
      for (const { name } of namedFunctionsInStatement(stmt)) {
        scope.declared.add(name)
        namedHelpersHere.add(name)
      }
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) scope.declared.add(decl.name.text)
        }
      }
    }

    for (const stmt of statements) {
      // Update active fake clocks for direct control statements before checking expressions in
      // subsequent statements.
      if (ts.isExpressionStatement(stmt) || ts.isVariableStatement(stmt)) {
        applyStatementClockChanges(stmt, scope.activeFakeClocks, helperFakeClocks, scope)
      }
      recordDataFlow(stmt, scope, mutatedVars, helperReturnsElapsed)
      walkStatement(stmt, scope, inHelper, namedHelpersHere)
    }
  }

  /**
   * @param {ts.Statement} stmt
   * @param {Scope} scope
   * @param {string | null} inHelper
   * @param {Set<string>} namedHelpersHere
   */
  function walkStatement(stmt, scope, inHelper, namedHelpersHere) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
      const helperScope = createScope(scope)
      walkStatements(stmt.body.statements, helperScope, inHelper ?? stmt.name.text, false)
      return
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!decl.initializer) continue
        const init = unwrapType(decl.initializer)
        if (
          ts.isIdentifier(decl.name) &&
          namedHelpersHere.has(decl.name.text) &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        ) {
          const helperScope = createScope(scope)
          const helperTag = inHelper ?? decl.name.text
          if (ts.isBlock(init.body)) {
            walkStatements(init.body.statements, helperScope, helperTag, false)
          } else {
            walkExpression(init.body, helperScope, helperTag)
          }
          continue
        }
        walkExpression(decl.initializer, scope, inHelper)
      }
      return
    }
    if (ts.isExpressionStatement(stmt)) {
      walkExpression(stmt.expression, scope, inHelper)
      return
    }
    if (ts.isBlock(stmt)) {
      walkStatements(stmt.statements, createScope(scope), inHelper, false)
      return
    }
    if (ts.isTryStatement(stmt)) {
      // `try` runs before `finally`, so `vi.useRealTimers()` in `finally` does not undo the try
      // block's fake clock.
      const tryScope = createScope(scope)
      walkStatements(stmt.tryBlock.statements, tryScope, inHelper, false)
      if (stmt.catchClause) {
        walkStatements(stmt.catchClause.block.statements, createScope(scope), inHelper, false)
      }
      if (stmt.finallyBlock) {
        const finallyScope = createScope(scope)
        walkStatements(stmt.finallyBlock.statements, finallyScope, inHelper, false)
        // Propagate any `useRealTimers()` or `mockRestore()` in `finally` to following statements.
        for (const s of stmt.finallyBlock.statements) {
          applyStatementClockChanges(s, scope.activeFakeClocks, helperFakeClocks, scope)
        }
      }
      return
    }
    if (ts.isIfStatement(stmt)) {
      walkExpression(stmt.expression, scope, inHelper)
      walkStatement(stmt.thenStatement, createScope(scope), inHelper, new Set())
      if (stmt.elseStatement) {
        walkStatement(stmt.elseStatement, createScope(scope), inHelper, new Set())
      }
      return
    }
    if (
      ts.isForStatement(stmt) ||
      ts.isForOfStatement(stmt) ||
      ts.isForInStatement(stmt) ||
      ts.isWhileStatement(stmt) ||
      ts.isDoStatement(stmt)
    ) {
      const loopScope = createScope(scope)
      if (ts.isForStatement(stmt)) {
        if (stmt.initializer) {
          if (ts.isVariableDeclarationList(stmt.initializer)) {
            for (const decl of stmt.initializer.declarations) {
              if (ts.isIdentifier(decl.name)) loopScope.declared.add(decl.name.text)
              if (decl.initializer) walkExpression(decl.initializer, loopScope, inHelper)
            }
          } else {
            walkExpression(stmt.initializer, loopScope, inHelper)
          }
        }
        if (stmt.condition) walkExpression(stmt.condition, loopScope, inHelper)
        if (stmt.incrementor) walkExpression(stmt.incrementor, loopScope, inHelper)
      } else if (ts.isForOfStatement(stmt) || ts.isForInStatement(stmt)) {
        walkExpression(stmt.expression, loopScope, inHelper)
      } else {
        walkExpression(stmt.expression, loopScope, inHelper)
      }
      walkStatement(stmt.statement, loopScope, inHelper, new Set())
      return
    }
    if (ts.isReturnStatement(stmt) && stmt.expression) {
      walkExpression(stmt.expression, scope, inHelper)
      return
    }
    if (ts.isSwitchStatement(stmt)) {
      walkExpression(stmt.expression, scope, inHelper)
      for (const clause of stmt.caseBlock.clauses) {
        walkStatements(clause.statements, createScope(scope), inHelper, false)
      }
    }
  }

  /**
   * @param {ts.Expression} raw
   * @param {Scope} scope
   * @param {string | null} inHelper
   */
  function walkExpression(raw, scope, inHelper) {
    const expr = unwrapType(raw)

    // Record inline assignments / container pushes inside callbacks too.
    recordExpressionFlow(expr, scope, mutatedVars, helperReturnsElapsed)

    if (ts.isCallExpression(expr)) {
      // Track call sites of named helper functions so helpers called exclusively under a fake clock
      // do not produce false positives.
      const directCallee = unwrapType(expr.expression)
      if (ts.isIdentifier(directCallee)) {
        const sites = helperCallSites.get(directCallee.text) ?? []
        sites.push(new Set(scope.activeFakeClocks))
        helperCallSites.set(directCallee.text, sites)
      }

      // Check Vitest expect(...) matcher assertions.
      const expectCall = parseExpectMatcherCall(expr)
      if (expectCall) {
        const { actual, matcher, matcherArgs } = expectCall
        if (COMPARISON_MATCHERS.has(matcher)) {
          const actualKind = realElapsedKind(actual, scope, helperReturnsElapsed)
          const expectedKind =
            matcherArgs.length > 0
              ? realElapsedKind(matcherArgs[0], scope, helperReturnsElapsed)
              : null
          // Comparing two elapsed costs (e.g. `expect(longMs).toBeLessThan(shortMs * 4)`) is ok.
          if ((actualKind && !expectedKind) || (!actualKind && expectedKind)) {
            report(expr, /** @type {ClockKind} */ (actualKind ?? expectedKind), inHelper)
            return
          }
        }
        if (BOOLEAN_MATCHERS.has(matcher)) {
          const cmpKind = findElapsedComparison(actual, scope, helperReturnsElapsed)
          if (cmpKind) {
            report(expr, cmpKind, inHelper)
            return
          }
        }
      }

      // Check Node `assert(...)` / `assert.ok(...)` / `assert.equal(...)` / `assert.strictEqual(...)`.
      const callChain = memberChain(expr.expression)
      if (callChain && callChain[0] === 'assert' && expr.arguments.length >= 1) {
        if (callChain.length === 1 || (callChain.length === 2 && callChain[1] === 'ok')) {
          const cmpKind = findElapsedComparison(expr.arguments[0], scope, helperReturnsElapsed)
          if (cmpKind) {
            report(expr, cmpKind, inHelper)
            return
          }
        } else if (
          callChain.length === 2 &&
          (callChain[1] === 'equal' || callChain[1] === 'strictEqual') &&
          expr.arguments.length >= 2
        ) {
          const leftKind = realElapsedKind(expr.arguments[0], scope, helperReturnsElapsed)
          const rightKind = realElapsedKind(expr.arguments[1], scope, helperReturnsElapsed)
          if ((leftKind && !rightKind) || (!leftKind && rightKind)) {
            report(expr, /** @type {ClockKind} */ (leftKind ?? rightKind), inHelper)
            return
          }
        }
      }

      // Handle `describe(...)`, `it(...)`, `test(...)`, `beforeEach(...)`, `beforeAll(...)`.
      const testCall = classifyTestCall(expr)
      if (testCall) {
        for (const arg of expr.arguments) {
          if (unwrapType(arg) === testCall.callback) continue
          walkExpression(arg, scope, inHelper)
        }
        const childScope = createScope(scope)
        const body = testCall.callback.body
        if (body && ts.isBlock(body)) {
          walkStatements(body.statements, childScope, inHelper, testCall.kind === 'suite')
        } else if (body) {
          walkExpression(body, childScope, inHelper)
        }
        return
      }
    }

    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
      const fnScope = createScope(scope)
      if (ts.isBlock(expr.body)) {
        walkStatements(expr.body.statements, fnScope, inHelper, false)
      } else {
        walkExpression(expr.body, fnScope, inHelper)
      }
      return
    }

    // Do not walk into template-literal spans: strings/messages are diagnostics, not assertions.
    if (ts.isTemplateExpression(expr)) return

    ts.forEachChild(expr, (child) => {
      if (ts.isExpression(child)) walkExpression(child, scope, inHelper)
      else if (ts.isPropertyAssignment(child)) walkExpression(child.initializer, scope, inHelper)
      else if (ts.isShorthandPropertyAssignment(child)) {
        // Nothing to walk.
      } else if (ts.isSpreadAssignment(child)) {
        walkExpression(child.expression, scope, inHelper)
      } else if (ts.isMethodDeclaration(child) && child.body) {
        walkStatements(child.body.statements, createScope(scope), inHelper, false)
      }
    })
  }

  const rootScope = createScope(null)
  walkStatements(sourceFile.statements, rootScope, null, true)

  /** @type {RealTimeAssertion[]} */
  const all = [...directFindings]
  for (const [helperName, list] of helperFindings) {
    const sites = helperCallSites.get(helperName)
    for (const item of list) {
      const alwaysFaked =
        sites !== undefined && sites.length > 0 && sites.every((clocks) => clocks.has(item.clock))
      if (!alwaysFaked) all.push(item)
    }
  }
  all.sort((a, b) => a.line - b.line || a.column - b.column)
  return all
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
 * @param {string} root
 * @param {string[]} out
 */
function collectTests(dir, root, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectTests(full, root, out)
    else if (TEST_FILE_RE.test(entry.name)) out.push(relative(root, full).split(sep).join('/'))
  }
}

/**
 * Evaluates a file's real-time assertion findings against the legacy baseline map.
 * New files (or legacy files whose count grew) produce errors; legacy files whose count shrank
 * report a stale-baseline notice so the cap can be tightened without blocking cleanup PRs.
 * @param {string} rel
 * @param {readonly RealTimeAssertion[]} violations
 * @param {ReadonlyMap<string, number>} [legacy]
 * @returns {{ errors: string[], stale: string | null }}
 */
export function checkRealTimeAssertionBudget(
  rel,
  violations,
  legacy = LEGACY_REAL_TIME_ASSERTIONS,
) {
  const allowed = legacy.get(rel) ?? 0
  if (violations.length > allowed) {
    return {
      errors: violations.map((hit) => `${rel}:${hit.line}:${hit.column}: ${hit.message}`),
      stale: null,
    }
  }
  if (allowed > 0 && violations.length < allowed) {
    return {
      errors: [],
      stale: `${rel}: LEGACY_REAL_TIME_ASSERTIONS allows ${allowed}, found ${violations.length}`,
    }
  }
  return { errors: [], stale: null }
}

/**
 * Runs all test-hygiene checks across `root`.
 * @param {string} [root]
 * @returns {{ errors: string[], staleLegacy: string[] }}
 */
export function runTestHygiene(root = ROOT) {
  /** @type {string[]} */
  const files = []
  for (const base of ['src', 'tools']) {
    const full = join(root, base)
    if (existsSync(full)) collectTests(full, root, files)
  }
  files.sort()

  /** @type {string[]} */
  const errors = []
  /** @type {string[]} */
  const staleLegacy = []

  // 1. Verify declared project entries still exist and forbid coarse wildcard globs in forks.
  for (const entry of INTEGRATION_TESTS) {
    if (entry.includes('*')) {
      if (!ALLOWED_INTEGRATION_GLOBS.has(entry)) {
        errors.push(
          `${entry}: wildcard globs in INTEGRATION_TESTS are disallowed (list forked tests explicitly in tools/testing/projects.mjs)`,
        )
      }
    } else if (!existsSync(join(root, entry))) {
      errors.push(
        `${entry}: listed in INTEGRATION_TESTS (tools/testing/projects.mjs) but file does not exist`,
      )
    }
  }
  for (const entry of ISOLATED_UNIT_TESTS) {
    if (!entry.includes('*') && !existsSync(join(root, entry))) {
      errors.push(
        `${entry}: listed in ISOLATED_UNIT_TESTS (tools/testing/projects.mjs) but file does not exist`,
      )
    }
  }
  for (const entry of ALLOWED_CORE_EXCEPTIONS) {
    if (!existsSync(join(root, entry))) {
      errors.push(`${entry}: listed in ALLOWED_CORE_EXCEPTIONS but file does not exist`)
    }
  }
  for (const entry of LEGACY_REAL_TIME_ASSERTIONS.keys()) {
    if (!existsSync(join(root, entry))) {
      errors.push(`${entry}: listed in LEGACY_REAL_TIME_ASSERTIONS but file does not exist`)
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
      if (!existsSync(join(root, pairedSource))) {
        errors.push(
          `${rel}: orphan test file in src/agent-host/ root (no matching ${pairedSource}); place under a domain subdir or src/agent-host/integration/`,
        )
      }
    }

    const text = readFileSync(join(root, rel), 'utf8')

    // 4. Disallow React DOM rendering tests and renderer locale copy assertions.
    if (REACT_DOM_IMPORT_RE.test(text) && !STATIC_RENDER_REGRESSIONS.has(rel)) {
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

    // 6. Disallow asserting on real elapsed wall-clock/monotonic time without a fake clock.
    const realTimeViolations = findRealTimeAssertions(text, rel)
    const budget = checkRealTimeAssertionBudget(rel, realTimeViolations)
    errors.push(...budget.errors)
    if (budget.stale) staleLegacy.push(budget.stale)
  }

  return { errors, staleLegacy }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { errors, staleLegacy } = runTestHygiene(ROOT)
  if (errors.length > 0) {
    console.error(
      `Test hygiene check failed (${errors.length} issue${errors.length === 1 ? '' : 's'}):`,
    )
    for (const err of errors) console.error(`  - ${err}`)
    process.exit(1)
  }
  if (staleLegacy.length > 0) {
    console.log('Real-time assertion baseline can be tightened in tools/lint/test-hygiene.mjs:')
    for (const item of staleLegacy) console.log(`  - ${item}`)
  }
}
