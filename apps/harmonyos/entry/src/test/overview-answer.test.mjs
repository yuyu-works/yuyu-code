import assert from 'node:assert/strict'
import test from 'node:test'
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts'
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs'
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
    requestId: 'original',
    sessionId: session,
    actionKind: 'read',
    toolKind: 'read',
    title: 'Read file',
    filePath: 'notes.txt',
    summary: '',
    options: [
      { optionId: 'always', label: 'Always allow', kind: 'allow_always' },
      { optionId: 'yes', label: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', label: 'Deny', kind: 'reject_once' },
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

function fixture(language = 'en', second = true) {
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
    'theme/OverviewStrings',
    'components/OverviewReviewTypes',
    'yuyu/parity/YuyuNeedActions',
    'yuyu/parity/YuyuOverviewStore',
    'yuyu/parity/YuyuOverviewActions',
    'yuyu/parity/YuyuOverviewView',
  ]) Object.assign(scope, load(file + '.ets', scope))

  const { store } = openApp(new Map(), {
    ...requests,
    swarmFullSnapshotOf: () => undefined,
    swarmBadgeSummaryOf: () => undefined,
    swarmMemberInfoOf: () => undefined,
  })
  const rows = [request('a', 's'), request('a', 'special', true)]
  if (second) rows.push(request('b', 's'))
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
  store.sessions = rows.map(row => ({
    hostId: row.hostId, hostName: row.hostName, id: row.sessionId, rawId: row.sessionId.split('/')[1],
    title: row.title, origin: 'user', phase: 'needs_you', status: 'awaiting_permission',
    pendingRequestCount: 1, agentId: 'agent', agentName: 'Agent', updatedAt: 1, createdAt: 1,
    projectName: '', projectPath: '',
  }))
  store.swarmCoordinatorIdFor = () => null
  store.showToast = (text) => notices.push(text)
  store.markRequestAnsweredOptimistically = store.recordOverviewResolved = () => {}
  store.requiresApprovalVerification = () => false
  for (const [index, row] of rows.entries()) {
    store.pendingAsksBySession[row.sessionId] = {
      resolutionScope: store.overviewResolutionScope(row.hostId),
      readKey: requests.pendingAskReadKey(store.sessions[index], store.requestRounds.of(row.sessionId)),
      requests: [structuredClone(row.request)], askedAt: 1, loading: false, answeredHere: false,
    }
  }
  const reads = []
  const failed = new Set()
  for (const host of store.hosts) {
    store.clients.set(host.id, {
      wire: new LiveSessions(host.id, host.name),
      async call(call, upload, valid, mode) {
        assert.equal(valid(), true)
        if (call.method === 'sessions.requests') {
          const id = host.id + '/' + call.params.sessionId
          reads.push(id)
          const entries = rows.filter(row => row.sessionId === id).map(row => structuredClone(row.request.entry))
          return { sessionRequests: { entries, suggestions: [], askedAt: {} } }
        }
        sent.push([host.id, call.method, call.params, mode, valid(true)])
        if (failed.has(host.id)) throw new HostCallError('internal', 'Failed')
        return {}
      },
    })
  }
  const page = open(scope.YuyuOverviewView, {
    store, language, palette: {}, detailId: '',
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
  return { page, select, press, store, rows, alerts, reads, sent, notices, failed, offline, generation }
}

const answer = (host, optionId) => [
  host, 'permissions.respond', { sessionId: 's', requestId: 'original', optionId }, 'noReplay', false,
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
