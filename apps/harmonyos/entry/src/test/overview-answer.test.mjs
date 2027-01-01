import assert from 'node:assert/strict'
import test from 'node:test'
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts'
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs'
import { openApp } from './app-store.mjs'
import { LiveSessions } from '../main/ets/state/LiveSessions.ts'
import { HostCallError } from '../main/ets/state/HostSessions.ts'
import * as requests from '../main/ets/state/RequestStore.ts'
import * as needs from '../main/ets/yuyu/parity/YuyuNeedModel.ts'
import * as copy from '../main/ets/yuyu/parity/YuyuNeedText.ts'
import * as overview from '../main/ets/yuyu/parity/YuyuOverviewText.ts'

const tick = () => new Promise((resolve) => setImmediate(resolve))

function request(host, session, mustAsk = false) {
  const permission = {
    requestId: 'original-' + host,
    sessionId: session,
    actionKind: 'read',
    toolKind: 'read',
    title: 'Read file',
    filePath: 'notes.txt',
    summary: '',
    options: [
      { optionId: 'always', label: 'Always allow', kind: 'allow_always' },
      { optionId: 'yes-' + host, label: 'Allow once', kind: 'allow_once' },
      { optionId: 'no-' + host, label: 'Deny', kind: 'reject_once' },
    ],
  }
  if (mustAsk) permission.mustAsk = true
  const entry = { id: 'entry', kind: 'permission', createdAt: 1, permission }
  return {
    id: host + '/' + session + '/entry',
    hostId: host,
    hostName: 'Computer ' + host,
    hostOnline: true,
    kind: 'session',
    title: 'Review ' + host + ' ' + session,
    sessionId: host + '/' + session,
    folder: '',
    projectName: '',
    askedAt: 1,
    agentIds: [],
    request: kit.waitingOpenRequests([entry])[0],
  }
}

function fixture(language = 'en', second = true, change = () => {}) {
  const scope = {
    ...kit,
    ...needs,
    ...copy,
    ...overview,
    securityLock: { isLocked: false, lockCount: 0, snapshot: () => ({ locked: false }) },
    emptySecuritySnapshot: () => ({ locked: false }),
    accountScopeKey: () => 'account',
    accountSession: { sessionGeneration: 1 },
    Scroller: class {},
    LengthMetrics: { vp: (n) => n },
    scaledFont: (n) => n,
    stringsFor: () => ({ retry: 'Retry' }),
    formatRelativeTimestamp: () => 'now',
    teamOverviewRows: () => [],
  }
  for (const file of [
    'theme/Palette',
    'theme/OverviewStrings',
    'components/OverviewReviewTypes',
    'yuyu/parity/YuyuNeedActions',
    'yuyu/parity/YuyuOverviewStore',
    'yuyu/parity/YuyuOverviewActions',
    'yuyu/parity/YuyuOverviewView',
  ])
    Object.assign(scope, load(file + '.ets', scope))

  const { store } = openApp(new Map(), {
    ...requests,
    securityLock: scope.securityLock,
    swarmFullSnapshotOf: () => undefined,
    swarmBadgeSummaryOf: () => undefined,
    swarmMemberInfoOf: () => undefined,
  })
  const rows = [request('a', 's'), request('a', 'special', true)]
  if (second) rows.push(request('b', 's'))
  change(rows)
  const sent = []
  const notices = []
  const alerts = []
  const offline = new Set()
  const generation = { a: 1, b: 1 }
  store.hosts = ['a', 'b'].map((id) => ({ id, name: id, connection: 'direct' }))
  store.hostOnline = store.isHostConnected = (id) => !offline.has(id)
  store.hostConnectionGeneration = (id) => generation[id]
  store.hostPairingKey = (id) => id
  store.workflowOwner = () => 'owner'
  store.onHostConnectionChange = () => () => {}
  store.refreshAgentInbox = async () => {}
  store.sessionCardListReady = () => true
  store.inboxThreads = store.pendingBotDeliveries = () => []
  store.botWorkApprovalRouteFor = () => undefined
  store.clearIssue = store.issue = () => {}
  store.sessions = rows.map((row) => ({
    hostId: row.hostId,
    hostName: row.hostName,
    id: row.sessionId,
    rawId: row.sessionId.split('/')[1],
    title: row.title,
    origin: 'user',
    phase: 'needs_you',
    status: 'awaiting_permission',
    pendingRequestCount: 1,
    agentId: 'agent',
    agentName: 'Agent',
    updatedAt: 1,
    createdAt: 1,
    projectName: '',
    projectPath: '',
  }))
  store.swarmCoordinatorIdFor = () => null
  store.showToast = (text) => notices.push(text)
  store.requiresApprovalVerification = () => false
  for (const [index, row] of rows.entries()) {
    store.pendingAsksBySession[row.sessionId] = {
      resolutionScope: store.overviewResolutionScope(row.hostId),
      readKey: requests.pendingAskReadKey(
        store.sessions[index],
        store.requestRounds.of(row.sessionId),
      ),
      requests: [structuredClone(row.request)],
      askedAt: 1,
      loading: false,
      answeredHere: false,
    }
  }
  const reads = []
  const failed = new Set()
  const unreadable = new Set()
  for (const host of store.hosts) {
    store.clients.set(host.id, {
      wire: new LiveSessions(host.id, host.name),
      async call(call, upload, valid, mode) {
        assert.equal(valid(), true)
        if (unreadable.has(host.id)) throw new HostCallError('internal', 'Read failed')
        if (call.method === 'sessions.requests') {
          const id = host.id + '/' + call.params.sessionId
          reads.push(id)
          const entries = rows
            .filter((row) => row.sessionId === id)
            .map((row) => structuredClone(row.request.entry))
          return { sessionRequests: { entries, suggestions: [], askedAt: {} } }
        }
        sent.push([host.id, call.method, call.params, mode, valid(true)])
        if (
          failed.has(call.params.requestId) ||
          failed.has(host.id) ||
          failed.has(host.id + '/' + call.params.sessionId)
        )
          throw new HostCallError('internal', 'Failed')
        return {}
      },
    })
  }
  const page = open(scope.YuyuOverviewView, {
    store,
    language,
    palette: {},
    detailId: '',
    getUIContext: () => ({ showAlertDialog: (dialog) => alerts.push(dialog) }),
  })
  function press(label) {
    const action = controls(page).find((control) => control.label.includes(label))
    assert.ok(action, label + ' missing on ' + textOn(page))
    action.press()
  }
  function select() {
    const label = language === 'en' ? 'Answer together…' : '一起回答…'
    press(label)
    assert.doesNotMatch(textOn(page), /special|Always allow|总是允许/)
    assert.match(textOn(page), /notes.txt/)
    press('Review a s')
    press('Review b s')
  }
  return {
    page,
    select,
    press,
    store,
    rows,
    alerts,
    reads,
    sent,
    notices,
    failed,
    offline,
    generation,
    unreadable,
    target: (item, allow) => scope.overviewAnswerTarget(item, store, allow),
    scope,
  }
}

const answer = (host, optionId) => [
  host,
  'permissions.respond',
  { sessionId: 's', requestId: 'original-' + host, optionId: optionId + '-' + host },
  'noReplay',
  false,
]

test('Overview menu counts only eligible requests and never answers directly', () => {
  assert.ok(!controls(fixture('en', false).page).some((c) => c.label === 'Answer together…'))
  const { page, sent } = fixture()
  assert.ok(controls(page).some((c) => c.label === 'Answer together…'))
  assert.ok(!controls(page).some((c) => c.label === 'Allow once' || c.label === 'Deny'))
  assert.deepEqual(sent, [])
})

test('Overview confirms two, skips the request handled elsewhere and reports both counts', async () => {
  const { select, press, alerts, rows, reads, sent, notices } = fixture('zh-CN')
  select()
  press('允许一次')
  assert.match(alerts[0].title, /2/)
  assert.deepEqual(sent, [])
  rows.shift()
  alerts[0].secondaryButton.action()
  alerts[0].secondaryButton.action()
  await tick()
  assert.deepEqual(reads, ['a/s', 'b/s'])
  assert.deepEqual(sent, [answer('b', 'yes')])
  assert.match(notices.at(-1), /允许了 1 件.*1 件已经处理过/)
})

test('Overview rejects changed content and a new request in the same session', async () => {
  const { select, press, alerts, rows, sent, notices } = fixture()
  select()
  press('Deny')
  rows[0].request.entry.permission.requestId = 'later'
  rows[2].request.entry.permission.filePath = 'other.txt'
  alerts[0].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [])
  assert.match(notices.at(-1), /Denied 0.*1 already handled.*1 skipped/)
})

test('Overview cancels, then denies once on each computer despite one failure', async () => {
  const { select, press, alerts, sent, notices, failed } = fixture()
  select()
  press('Allow once')
  alerts[0].primaryButton.action()
  alerts[0].secondaryButton.action()
  assert.deepEqual(sent, [])
  failed.add('a')
  press('Deny')
  assert.match(alerts[1].title, /2/)
  alerts[1].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [answer('a', 'no'), answer('b', 'no')])
  assert.match(notices.at(-1), /Denied 1.*1 failed/)
})

test('Overview skips offline and reconnected computers after selection', async () => {
  const { select, press, alerts, sent, offline, generation, notices } = fixture()
  select()
  press('Allow once')
  offline.add('a')
  generation.b++
  alerts[0].secondaryButton.action()
  await tick()
  offline.clear()
  assert.deepEqual(sent, [])
  assert.match(notices.at(-1), /2 skipped/)
})

const offered = (page) => controls(page).some((c) => c.label === 'Answer together…')

test('Overview excludes choices, hidden details, edits, long lines and Bot sources before counting', () => {
  for (const patch of [
    {
      questionText: 'Pick',
      options: [0, 1].map((i) => ({
        optionId: 'choice-' + i,
        kind: 'allow_once',
        label: String(i),
      })),
    },
    { questionText: 'Confirm\nPublish?' },
    { questionText: 'Confirm?' },
    { diff: { path: 'a.ts', oldText: 'a', newText: 'b' }, filePath: 'a.ts', toolKind: 'edit' },
    { description: 'Extra' },
    { reason: 'Extra' },
    { commandPreview: 'ls' },
    { commandInput: '{}' },
    { filePath: 'x'.repeat(61) },
    { filePath: '宽'.repeat(31) },
    { filePath: 'a' + ' '.repeat(16) + 'b' },
    { toolKind: 'execute', command: 'x'.repeat(61) },
    { toolKind: 'execute', command: 'ls && pwd' },
  ]) {
    const { page } = fixture('en', true, (rows) =>
      Object.assign(rows[2].request.entry.permission, patch),
    )
    assert.equal(offered(page), false, JSON.stringify(patch))
  }
  for (const origin of ['bot_main', 'bot_work']) {
    const { page, store } = fixture()
    store.sessions = store.sessions.map((s) => (s.hostId === 'b' ? { ...s, origin } : s))
    page.sync()
    assert.equal(offered(page), false)
  }
  for (const line of [
    'x'.repeat(60),
    '宽'.repeat(30),
    '宽'.repeat(29) + 'ab',
    'é'.repeat(60),
    '🚀'.repeat(30),
    'ls',
  ]) {
    const { page } = fixture('en', true, (rows) =>
      Object.assign(rows[2].request.entry.permission, {
        toolKind: 'execute',
        command: line,
        risky: false,
      }),
    )
    assert.ok(offered(page), line)
  }
})

test('Overview scope changes discard selection and any outstanding confirmation', async () => {
  const { page, store, select, press, alerts, sent } = fixture()
  select()
  press('Allow once')
  store.selectedHostId = 'a'
  assert.equal(offered(page), false)
  assert.equal(page.detailId, '')
  alerts[0].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [])
  store.selectedHostId = null
  press('Answer together…')
  assert.equal(
    controls(page).some((c) => c.label === 'Allow once'),
    false,
  )
})

test('Overview uses each original option and prefers decline to cancel in either order', async () => {
  for (const allow of [true, false]) {
    const { select, press, alerts, sent } = fixture('en', true, (rows) => {
      rows[0].request.entry.permission.options.splice(
        2,
        1,
        { kind: 'reject_once', optionId: 'cancel', label: 'Stop' },
        { kind: 'reject_once', optionId: 'decline', label: 'Continue' },
      )
    })
    select()
    press(allow ? 'Allow once' : 'Deny')
    alerts[0].secondaryButton.action()
    await tick()
    const a = answer('a', allow ? 'yes' : 'no')
    if (!allow) a[2].optionId = 'decline'
    assert.deepEqual(sent, [a, answer('b', allow ? 'yes' : 'no')])
  }
})

test('Overview rereads after confirmation and refuses a newly attached question', async () => {
  const { select, press, alerts, sent, rows } = fixture()
  select()
  press('Deny')
  rows[0].request.entry.permission.questionText = 'Confirm\nPublish?'
  rows[2].request.entry.permission.options.push({
    kind: 'allow_once',
    optionId: 'another',
    label: 'Extra',
  })
  alerts[0].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [])
})

test('Overview waits for a pending read before verifying all surviving choices once', async () => {
  for (const extra of [false, true]) {
    const f = fixture('en', true, (rows) => {
      if (extra) rows.push(request('b', 'stable'))
    })
    const { select, press, rows, store, scope, alerts, sent, notices } = f
    select()
    if (extra) press('Review b stable')
    press('Allow once')
    rows.shift()
    store.refreshPendingAsks(['a/s'], true)
    await store.waitForPendingAsks('a/s')
    store.requiresApprovalVerification = () => true
    let prompts = 0
    scope.securityLock.verifySensitiveAction = async () => {
      prompts++
      return 'success'
    }
    const client = store.clients.get('b')
    const original = client.call
    let finish
    const ready = new Promise((resolve) => {
      finish = resolve
    })
    client.call = async (...args) => {
      if (args[0].method === 'sessions.requests' && args[0].params.sessionId === 's') await ready
      return original(...args)
    }
    store.refreshPendingAsks(['b/s'], true)
    alerts[0].secondaryButton.action()
    await tick()
    assert.equal(prompts, 0)
    assert.deepEqual(sent, [])
    finish()
    await tick()
    assert.equal(prompts, 1)
    assert.equal(sent.length, extra ? 2 : 1, JSON.stringify(notices))
    assert.ok(sent.some((call) => call[2].sessionId === 's' && call[0] === 'b'))
    assert.match(notices.at(-1), /1 already handled/)
  }
})

test('Overview cancelling verification keeps the rows for another explicit confirmation', async () => {
  const { select, press, page, store, scope, alerts, sent } = fixture()
  store.requiresApprovalVerification = () => true
  scope.securityLock.verifySensitiveAction = async () => 'cancel'
  select()
  press('Allow once')
  alerts[0].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [])
  assert.match(textOn(page), /Review b s/)
  scope.securityLock.verifySensitiveAction = async () => 'success'
  press('Allow once')
  alerts[1].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [answer('a', 'yes'), answer('b', 'yes')])
})

test('Overview keeps failed rows and reasons through lock, retries only unchanged failures', async () => {
  const { page, select, press, scope, alerts, sent, unreadable, failed, rows, store } = fixture(
    'en',
    true,
    (rows) => rows.push(request('b', 'stable')),
  )
  select()
  press('Review b stable')
  unreadable.add('a')
  failed.add('b/s')
  press('Deny')
  alerts[0].secondaryButton.action()
  await tick()
  assert.equal(store.overviewResolvedRecords.length, 1)
  assert.match(textOn(page), /Couldn’t read the request/)
  assert.match(textOn(page), /Couldn’t send the answer/)
  assert.doesNotMatch(textOn(page), /Review b stable/)
  scope.securityLock.isLocked = true
  scope.securityLock.lockCount++
  page.security = { locked: true }
  assert.doesNotMatch(textOn(page), /Review a s|2 failed/)
  scope.securityLock.isLocked = false
  page.security = { locked: false }
  assert.match(textOn(page), /2 failed/)
  unreadable.clear()
  failed.clear()
  rows[0].request.entry.permission.filePath = 'replacement.txt'
  press('Deny')
  alerts[1].secondaryButton.action()
  await tick()
  assert.deepEqual(
    sent.map((c) => [c[0], c[2].sessionId]),
    [
      ['b', 's'],
      ['b', 'stable'],
      ['b', 's'],
    ],
  )
  assert.match(textOn(page), /Request changed/)
})

test('Overview uses built-in approval colors for both themes', () => {
  for (const dark of [false, true]) {
    const { page, select, scope } = fixture()
    page.isDark = dark
    page.palette = { ink: '#bad', selected: '#bad', onFill: '#bad', inkFill: '#bad', card: '#bad' }
    select()
    const colors = scope.resolveProtectedPalette(dark)
    assert.ok(all(page, 'Row').some((row) => row.backgroundColor?.[0] === colors.selected))
    assert.ok(all(page, 'Stack').some((mark) => mark.backgroundColor?.[0] === colors.inkFill))
    assert.ok(all(page, 'Text').some((text) => text.backgroundColor?.[0] === colors.inkFill))
    assert.ok(all(page, 'Text').every((text) => text.fontColor?.[0] !== '#bad'))
  }
})

function decodedRequest(patch, permission = {}) {
  const wire = new LiveSessions('b', 'Computer b')
  const read = wire.sessionRequests('s')
  const entry = {
    kind: 'tool',
    id: 'entry',
    toolKind: 'read',
    status: 'pending',
    title: 'Read',
    locations: [{ path: 'notes.txt' }],
    content: [],
    ...patch,
    permission: {
      requestId: 'original-b',
      options: [
        { id: 'yes-b', name: 'Allow once', kind: 'allow_once' },
        { id: 'no-b', name: 'Deny', kind: 'reject_once' },
      ],
      ...permission,
    },
  }
  const { sessionRequests } = wire.receive({
    type: 'response',
    id: read.id,
    result: { entries: [entry], askedAt: { entry: 1 }, suggestions: [] },
  })
  return kit.waitingOpenRequests(sessionRequests.entries)[0]
}

test('Overview checks the wire question, label and options before offering a second permission', () => {
  const shows = (tool, permission) =>
    offered(
      fixture('en', true, (rows) => {
        rows[2].request = decodedRequest(tool, permission)
      }).page,
    )
  assert.equal(shows({}), true)
  const search = { toolKind: 'search', locations: [], title: "Search for 'token' in src" }
  assert.equal(shows(search), false)
  assert.equal(shows({ ...search, rawInput: search.title }), true)
  assert.equal(shows({ ...search, rawInput: ' ' }), false)
  assert.equal(
    shows(
      { question: 'Pick one', toolKind: 'other' },
      { options: [0, 1].map((i) => ({ id: 'choice-' + i, name: String(i), kind: 'allow_once' })) },
    ),
    false,
  )
  assert.equal(shows({ question: 'Confirm\nPublish?' }), false)
  assert.equal(shows({ description: 'extra' }), false)
  assert.equal(shows({ label: 'extra' }), false)
  assert.equal(
    shows({ toolKind: 'execute', rawInput: 'ls', locations: [] }, { risky: false }),
    true,
  )
  assert.equal(
    shows({ toolKind: 'execute', rawInput: 'ls', locations: [] }, { risky: true, risk: 'safe' }),
    false,
  )
  assert.equal(shows({}, { questions: [] }), false)
  assert.equal(shows({}, { commandPreview: 'ls' }), false)
})

function commandRequest(line) {
  return decodedRequest(
    { title: 'Run', toolKind: 'execute', locations: [], rawInput: line },
    { risky: false },
  )
}

test('Overview counts the path of a formatted Claude Read and rejects controls in the path', () => {
  for (const path of ['notes.txt', 'notes\n.txt', 'notes\t.txt']) {
    const { page } = fixture('en', true, (rows) => {
      rows[2].request = decodedRequest({
        locations: [{ path, line: 1 }],
        rawInput: JSON.stringify({ file_path: path }, null, 2),
      })
    })
    assert.equal(offered(page), path === 'notes.txt', JSON.stringify(path))
  }
  for (const input of [{ file_path: 'other.txt' }, { file_path: 'notes.txt', offset: 1 }]) {
    const { page } = fixture('en', true, (rows) => {
      rows[2].request = decodedRequest({ rawInput: JSON.stringify(input, null, 2) })
    })
    assert.equal(offered(page), false)
  }
})

test('Overview counts the original command in columns before showing the menu', () => {
  for (const [line, expected] of [
    ['x'.repeat(58) + '\u2705', true],
    ['x'.repeat(59) + '\u2705', false],
    ['x'.repeat(59) + '\u024f', true],
    ['x'.repeat(59) + '\u0250', false],
    ['宽'.repeat(30), true],
    ['宽'.repeat(31), false],
    ['x'.repeat(60) + ' ', false],
  ]) {
    const { page } = fixture('en', true, (rows) => {
      rows[2].request = commandRequest(line)
    })
    assert.equal(offered(page), expected, JSON.stringify(line))
  }
})

test('Overview rejects line breaks, tabs and controls before trimming the command', () => {
  for (const line of ['\nls', 'ls\n', 'ls\t-a', 'ls\u0007', 'ls\u0085', 'ls\u2028']) {
    const { page } = fixture('en', true, (rows) => {
      rows[2].request = commandRequest(line)
    })
    assert.equal(offered(page), false, JSON.stringify(line))
  }
})

test('Overview skips a command that grew from 60 to 61 columns during confirmation', async () => {
  const { select, press, alerts, rows, sent } = fixture('en', true, (items) => {
    items[2].request = commandRequest('x'.repeat(58) + '\u2705')
  })
  select()
  press('Allow once')
  rows[2].request = commandRequest('x'.repeat(59) + '\u2705')
  alerts[0].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [answer('a', 'yes')])
})

test('Overview excludes routine runs with or without a Bot and sessions started by routines', () => {
  const { target, rows, store, page } = fixture()
  const second = rows[2]
  for (const routine of [{}, { botId: 'bot' }]) {
    assert.equal(target({ ...second, kind: 'routine_run', routine }, true), undefined)
  }
  assert.equal(target({ ...second, session: { origin: 'routine' } }, false), undefined)
  store.sessions = store.sessions.map((s) => (s.hostId === 'b' ? { ...s, origin: 'routine' } : s))
  page.sync()
  assert.equal(offered(page), false)
})

test('Overview requires the parent on the same computer through confirmation', async () => {
  const { page, store, select, press, alerts, sent } = fixture()
  // Both children refer to "special", but only computer a lists that parent.
  store.sessions[0].parentId = 'a/special'
  store.sessions[2].parentId = 'special'
  page.sync()
  assert.equal(offered(page), false)
  delete store.sessions[2].parentId
  page.sync()
  select()
  press('Allow once')
  store.sessions = store.sessions.filter((s) => s.id !== 'a/special')
  alerts[0].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [answer('b', 'yes')])
})

test('Overview rechecks routine origin before sending each confirmed answer', async () => {
  const { select, press, store, alerts, sent } = fixture()
  select()
  press('Allow once')
  store.sessions = store.sessions.map((s) => (s.hostId === 'b' ? { ...s, origin: 'routine' } : s))
  alerts[0].secondaryButton.action()
  await tick()
  assert.deepEqual(sent, [answer('a', 'yes')])
})

test('Overview excludes forwarded Bot work', () => {
  const { target, rows } = fixture()
  const second = rows[2]
  assert.equal(target({ ...second, kind: 'bot_work' }, false), undefined)
  const request = { ...second.request, asks: second.request }
  assert.equal(target({ ...second, request }, true), undefined)
  assert.equal(target({ ...second, botId: 'bot' }, true), undefined)
})

test('Overview scopes the same session and request id by computer', async () => {
  const { select, press, alerts, sent } = fixture('en', true, (rows) => {
    rows[2].request.entry.permission.requestId = 'original-a'
  })
  select()
  press('Deny')
  alerts[0].secondaryButton.action()
  await tick()
  const b = answer('b', 'no')
  b[2].requestId = 'original-a'
  assert.deepEqual(sent, [answer('a', 'no'), b])
})

test('Overview separates sibling receipts and keeps a locked write failure until an explicit retry', async () => {
  const { scope, store, page, select, press, alerts, rows, sent, failed, unreadable } = fixture()
  const row = rows[2]
  const entry = structuredClone(row.request.entry)
  entry.id = 'sibling'
  entry.permission.requestId = 'other'
  entry.permission.filePath = 'sibling.txt'
  entry.permission.options[1].optionId = 'once-other'
  entry.permission.options[2].optionId = 'deny-other'
  const sibling = kit.waitingOpenRequests([entry])[0]
  rows.push({ ...row, id: 'b/s/sibling', request: sibling })
  store.pendingAsksBySession['b/s'].requests.push(structuredClone(sibling))
  page.sync()
  select()
  press('sibling.txt')
  unreadable.add('a')
  failed.add('other')
  const client = store.clients.get('b')
  const call = client.call
  let finish
  const held = new Promise((resolve) => {
    finish = resolve
  })
  client.call = async (...args) => {
    if (args[0].params.requestId === 'other') {
      const response = call(...args)
      await response.catch(() => {})
      await held
      return response
    }
    return call(...args)
  }
  press('Allow once')
  alerts[0].secondaryButton.action()
  await tick()
  assert.equal(sent.length, 2)
  scope.securityLock.isLocked = true
  scope.securityLock.lockCount++
  page.security = { locked: true }
  page.sync()
  finish()
  await tick()
  assert.doesNotMatch(textOn(page), /sibling.txt|2 failed/)
  scope.securityLock.isLocked = false
  page.security = { locked: false }
  page.sync()
  assert.match(textOn(page), /2 failed/)
  assert.match(textOn(page), /sibling.txt/)
  assert.match(textOn(page), /Couldn’t send the answer/)
  assert.match(textOn(page), /Couldn’t read the request/)
  assert.doesNotMatch(textOn(page), /Review b s.*notes.txt/)
  unreadable.clear()
  failed.clear()
  press('Allow once')
  alerts[1].secondaryButton.action()
  await tick()
  assert.deepEqual(
    sent.map((call) => call[2].optionId),
    ['yes-b', 'once-other', 'yes-a', 'once-other'],
  )
})
