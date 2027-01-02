import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as listWords from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import { workflowParts } from './workflow-parts.mjs';

const NOW = 1798000000000;

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  if (value instanceof Map || value instanceof Set) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(deepClone);
  if (value instanceof Map) {
    const out = new Map();
    value.forEach((v, k) => out.set(k, deepClone(v)));
    return out;
  }
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

const baseParts = workflowParts({
  scaledFont: (n, step) => n * (step === 6 ? 1.32 : 1),
  ...kit,
});
Object.assign(baseParts, load('components/WorkflowRecord.ets', baseParts));
const cards = { ...load('yuyu/parity/YuyuHomeCards.ets', baseParts), ...load('yuyu/parity/YuyuHomeMoreTail.ets', baseParts) };
const botV2 = load('theme/BotV2Strings.ets', baseParts);
const { GlassGroup } = load('components/GlassParts.ets', {
  BarSize: { button: 44 },
  withAlpha: c => c,
});

/**
 * ArkUI-faithful LazyForEach stub for tests:
 * - registers a real DataChangeListener on each IDataSource
 * - caches rendered items by keyGenerator so stale row references surface immediately
 *   if a field changes without updating rowKey or doing a live lookup
 * - counts group mounts, row rebuilds, onDataReloaded and onDataChange events
 */
function createHomeHarness({ freshRows = false } = {}) {
  const stats = {
    reloaded: 0,
    itemChanges: [],
    deleted: [],
    rowCreates: 0,
    rowReuses: 0,
  };
  const caches = new WeakMap();
  const listeners = new WeakMap();
  const moveHandlers = new WeakMap();
  const moveEvents = new WeakMap();

  function ensureCache(rows) {
    let state = caches.get(rows);
    if (!state) {
      state = {
        byKey: new Map(),
        dirtyAll: true,
        dirtyIndices: new Set(),
        order: [],
      };
      caches.set(rows, state);
      const listener = {
        onDataReloaded() {
          stats.reloaded++;
          state.dirtyAll = true;
          state.dirtyIndices.clear();
        },
        onDataChange(index) {
          stats.itemChanges.push(index);
          state.dirtyIndices.add(index);
        },
        onDataAdd() { state.dirtyAll = true; },
        onDataDelete(index) { stats.deleted.push(index); state.dirtyAll = true; },
        onDataMove() { state.dirtyAll = true; },
        onDatasetChange() { state.dirtyAll = true; },
      };
      listeners.set(rows, listener);
      rows.registerDataChangeListener(listener);
    }
    return state;
  }

  function LazyForEach(rows, draw, keyGen) {
    const state = ensureCache(rows);
    const total = rows.totalCount();
    if (freshRows || state.dirtyAll) {
      const nextByKey = new Map();
      const nextOrder = [];
      for (let i = 0; i < total; i++) {
        const liveRow = rows.getData(i);
        const k = keyGen ? keyGen(liveRow, i) : String(i);
        if (!freshRows && state.byKey.has(k)) {
          stats.rowReuses++;
          const cached = state.byKey.get(k);
          nextByKey.set(k, cached);
          nextOrder.push(cached);
        } else {
          stats.rowCreates++;
          const entry = { key: k, row: liveRow };
          nextByKey.set(k, entry);
          nextOrder.push(entry);
        }
      }
      state.byKey = nextByKey;
      state.order = nextOrder;
      state.dirtyAll = false;
      state.dirtyIndices.clear();
    } else if (state.dirtyIndices.size > 0) {
      for (const idx of state.dirtyIndices) {
        if (idx < 0 || idx >= total) continue;
        const liveRow = rows.getData(idx);
        const k = keyGen ? keyGen(liveRow, idx) : String(idx);
        const prev = state.order[idx];
        if (prev && prev.key === k) {
          stats.rowReuses++;
        } else {
          if (prev) state.byKey.delete(prev.key);
          stats.rowCreates++;
          const entry = { key: k, row: liveRow };
          state.byKey.set(k, entry);
          state.order[idx] = entry;
        }
      }
      state.dirtyIndices.clear();
    }
    for (let i = 0; i < state.order.length; i++) {
      const entry = state.order[i];
      GlassGroup({ palette: { card: '#fff', line: '#eee' }, content: () => draw(entry.row, i) });
    }
    return {
      onMove(handler, events) {
        moveHandlers.set(rows, handler);
        if (events) moveEvents.set(rows, events);
      },
    };
  }

  const scope = {
    ...baseParts, ...cards, ...model, ...words, ...listWords, ...botV2, personalAgentCopy, vibrator: { startVibration: async () => {} },
    YuyuHomeCard: (props) => cards.YuyuHomeCard({
      onTap: () => {}, onTag: () => {}, onToggle: () => {}, onLongPress: () => {}, childrenContent: undefined,
      ...props,
    }),
    PopEntry: {
      row: (name, icon, action) => {
        const entry = { name, icon, action, isDangerous: false, dangerous() { entry.isDangerous = true; return entry; } };
        return entry;
      },
    },
    ListScroller: class {
      constructor() { this.yOffset = 0; this.scrollTos = []; }
      currentOffset() { return { yOffset: this.yOffset }; }
      closeAllSwipeActions() {}
      scrollToItemInGroup() {}
      scrollTo(opts) { if (opts && typeof opts.yOffset === 'number') { this.yOffset = opts.yOffset; this.scrollTos.push(opts.yOffset); } }
    },
    curves: { springMotion: (response, damping) => ({ response, damping }) },
    TransitionEffect: {
      IDENTITY: 'none',
      translate: value => value,
      asymmetric: (appear, disappear) => ({ appear, disappear }),
    },
    sessionReasonText: (reason, lang) => (lang === 'zh-CN' ? '原因:' : 'Reason:') + String(reason),
    LazyForEach,
  };

  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', scope);

  function resetStats() {
    stats.reloaded = 0;
    stats.itemChanges = [];
    stats.deleted = [];
    stats.rowCreates = 0;
    stats.rowReuses = 0;
  }

  return { YuyuHomePage, stats, resetStats, scope, moveHandlers, moveEvents };
}

/**
 * Verbatim pre-change reference implementation of YuyuHomePage's group/row management
 * (copied from origin/dev before perf/harmony-home-pictures) for differential testing.
 */
function createOldReferencePage(scope, props) {
  const { input: initialInput, ...rest } = props;
  class OldHomeRows {
    constructor() {
      this.rows = [];
      this.listeners = new Set();
    }
    indexOf(key) { return this.rows.findIndex(row => row.key === key); }
    replace(rows) {
      const leads = new Map();
      for (const old of this.rows) {
        if (old.more || old.sent) leads.set(old.key, old.lead ?? 0);
      }
      for (const row of rows) {
        if (row.more || row.sent) row.arrive = (leads.get(row.key) ?? 0) - (row.lead ?? 0);
      }
      this.rows = rows;
      this.listeners.forEach(listener => listener.onDataReloaded());
    }
    totalCount() { return this.rows.length; }
    getData(index) { return this.rows[index]; }
    registerDataChangeListener(listener) { this.listeners.add(listener); }
    unregisterDataChangeListener(listener) { this.listeners.delete(listener); }
  }

  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', scope);
  const box = new model.HomeInputBox(deepClone(initialInput));
  const page = open(YuyuHomePage, { ...rest, inputBox: box, inputVersion: 1 });

  // Override ONLY the changed methods back to the exact origin/dev implementation.
  page.currentRow = function oldCurrentRow(row) { return row; };
  page.rowKey = function oldRowKey(row) {
    return row.key + JSON.stringify([
      row.heading, row.card, row.actions, row.card?.expanded ? row.children : undefined,
      row.mode, row.more, row.sent, row.draggable, row.batchAll, row.batchRemaining, row.block.reading, row.block.host.connection,
      row.line?.session?.id, row.line?.node?.task?.id,
    ]);
  };
  page.update = function oldUpdate() {
    this.view = model.homeView(this.input);
    const lanes = [];
    const next = new Map();
    for (const section of this.view.sections) {
      for (const block of section.blocks) {
        const orderKey = block.key + '/' + (block.project?.project?.sessionSort ?? 'activity');
        model.retainHomeOrder(block, this.lastOrder.get(orderKey) ?? []);
        next.set(orderKey, block.lines.map(line => line.key));
      }
      const heading = this.sectionTitle(section);
      const key = JSON.stringify([
        section.key, heading, section.state, section.hidden,
        section.host?.signal, section.host?.connectionReason, section.reading, this.language,
      ]);
      const existing = this.lanes.find(lane => lane.key === key);
      const rows = existing?.rows ?? new OldHomeRows();
      const nextRows = this.rows(section);
      for (const row of nextRows) {
        if (row.more || row.sent) this.tailLeads.set(row.key, row.lead ?? 0);
      }
      rows.replace(nextRows);
      lanes.push({ key, section, heading, rows });
    }
    this.lastOrder = next;
    this.lanes = lanes;
  };
  page.lanes = [];
  page.lastOrder = new Map();
  page.update();
  return page;
}

const makeHost = (id, extra = {}) => ({
  id, name: 'Host ' + id, connection: 'direct', signal: 'connected',
  personalAgentSupported: true, ...extra,
});
const makeProject = (name, path, extra = {}) => ({ name, path, lastOpenedAt: 1, ...extra });
const makeSession = (hostId, id, extra = {}) => ({
  id: hostId + '/' + id, hostId, hostName: 'Host ' + hostId, title: id,
  projectName: 'Code', projectPath: '/code', agentId: 'codex', agentName: 'Codex',
  pendingRequestCount: 0, phase: 'idle', updatedAt: NOW - 120_000, unread: false, ...extra,
});
const makeBot = (hostId, id = 'helper', extra = {}) => ({
  hostId, id, name: 'Helper', agentId: 'codex', updatedAt: NOW, createdAt: NOW,
  avatar: { kind: 'monogram' },
  chats: [
    { id: 'main', title: 'Main', kind: 'main', sessionId: 'c-main', archived: false, updatedAt: NOW },
    { id: 'second', title: 'Second', kind: 'user', sessionId: 'c-second', archived: false, updatedAt: NOW - 60_000 },
  ],
  ...extra,
});
const makeInput = (extra = {}) => ({
  hosts: [makeHost('a')],
  readings: [{ hostId: 'a', phase: 'ready', mutedSessions: [], noForkAgents: [] }],
  projectsByHost: { a: [makeProject('Code', '/code')] },
  bots: [],
  sessions: [],
  subSessions: [],
  archivedSessions: [],
  tasks: [],
  taskSessions: [],
  botSessions: [],
  channels: [],
  layout: 'computer',
  style: 'tree',
  sort: 'custom',
  showEmpty: true,
  showBots: true,
  ...extra,
});

function defaultUIContext() {
  return {
    px2vp: n => n,
    getComponentUtils: () => ({
      getRectangleById: () => ({ size: { width: 360, height: 66 }, windowOffset: { x: 0, y: 0 } }),
    }),
    animateTo(_opts, change) { change(); },
  };
}

function openHome(harness, input, extra = {}) {
  const frozen = deepFreeze(input);
  return open(harness.YuyuHomePage, {
    palette: { desk: '#fff', card: '#f8f', ink: '#111', ink2: '#444', ink3: '#888', att: '#f60',
      attDot: '#f60', fox: '#f60', control: '#06f', controlTint: '#def', danger: '#d00',
      dangerTint: '#fdd', info: '#06c', infoTint: '#ddf', line: '#ddd', lineSubtle: '#eee',
      lineStrong: '#bbb', subtle: '#f2f', success: '#0a0', warning: '#fa0' },
    inputBox: new model.HomeInputBox(frozen),
    inputVersion: 1,
    nowMs: NOW,
    reduceMotion: true,
    getUIContext: defaultUIContext,
    ...extra,
  });
}

function setPageInput(page, next) {
  const frozen = deepFreeze(next);
  page.inputBox.current = frozen;
  page.inputVersion++;
  textOn(page);
  assert.equal(page.input, frozen, 'YuyuHomePage must keep the exact HomeInput reference without copying');
}

// ============================================================================
// 1. Group stability & surgical HomeRows diffing
// ============================================================================

test('status change keeps the ListItemGroup and HomeRows instance and notifies only changed rows', () => {
  const harness = createHomeHarness();
  const s1 = makeSession('a', 'alpha', { phase: 'running', updatedAt: NOW });
  const s2 = makeSession('a', 'beta', { phase: 'idle', updatedAt: NOW - 600_000 });
  const s3 = makeSession('b', 'gamma', { projectPath: '/other', projectName: 'Other', updatedAt: NOW - 600_000 });
  const initial = makeInput({
    hosts: [makeHost('a'), makeHost('b')],
    readings: [{ hostId: 'a', phase: 'ready' }, { hostId: 'b', phase: 'ready' }],
    projectsByHost: { a: [makeProject('Code', '/code')], b: [makeProject('Other', '/other')] },
    sessions: [s1, s2, s3],
  });
  const page = openHome(harness, initial);
  assert.match(textOn(page), /Host a.*1.*Code.*alpha/);
  const laneABefore = page.lanes.find(l => l.section.key === 'host:a');
  const laneBBefore = page.lanes.find(l => l.section.key === 'host:b');
  const betaSwipeBefore = all(page, 'ListItem').find(item => item.id?.[0] === 'row-' + JSON.stringify(['project:a//code', 'a/beta']))?.swipeAction;
  assert.ok(betaSwipeBefore);

  harness.resetStats();
  const next = makeInput({
    hosts: [makeHost('a'), makeHost('b')],
    readings: [{ hostId: 'a', phase: 'ready' }, { hostId: 'b', phase: 'ready' }],
    projectsByHost: { a: [makeProject('Code', '/code')], b: [makeProject('Other', '/other')] },
    sessions: [
      { ...s1, phase: 'needs_you', pendingRequestCount: 1 },
      s2,
      s3,
    ],
  });
  setPageInput(page, next);

  const laneAAfter = page.lanes.find(l => l.section.key === 'host:a');
  const laneBAfter = page.lanes.find(l => l.section.key === 'host:b');
  assert.equal(laneAAfter.key, laneABefore.key, 'host:a lane key must not change when counts change');
  assert.equal(laneAAfter.rows, laneABefore.rows, 'host:a HomeRows instance must be reused');
  assert.equal(laneBAfter.key, laneBBefore.key);
  assert.equal(laneBAfter.rows, laneBBefore.rows);
  assert.equal(harness.stats.reloaded, 0, 'must not trigger onDataReloaded when count and order stay unchanged');
  assert.deepEqual(harness.stats.itemChanges, [0, 1], 'only project heading (0) and alpha row (1) should change');
  assert.equal(harness.stats.rowCreates, 2, 'only 2 rows rebuilt; untouched beta and host b rows not recreated');
  // Header badge updates live even though lane.key stayed identical
  const headerHeading = all(page, 'YuyuHomeHeading').find(h => h.id?.[0] === 'section-host:a');
  assert.ok(headerHeading, 'sticky host header must exist');
  assert.match(textOn(page), /Host a.*1.*Code.*alpha.*Needs approval/);
  assert.equal(laneAAfter.heading.waiting, 1);
  assert.equal(laneAAfter.heading.running, 0);
});

test('group Header and Notice and their click/long-press/add actions update live without rebuilding the group', () => {
  const harness = createHomeHarness();
  const events = [];
  const base = makeInput({
    hosts: [makeHost('a')],
    readings: [{ hostId: 'a', phase: 'ready', missing: [] }],
    sessions: [makeSession('a', 'work')],
  });
  const page = openHome(harness, base, {
    onNewSession: (...args) => events.push(['new', ...args]),
    onRetry: id => events.push(['retry', id]),
    onOpenUpdates: id => events.push(['updates', id]),
    onDisplayOptions: () => events.push(['display']),
  });
  textOn(page);
  const keyBefore = page.lanes[0].key;
  const rowsBefore = page.lanes[0].rows;

  // Transition 1: host goes unreachable (direct-only) -> Header shows offline, Notice appears with detail & Retry
  setPageInput(page, makeInput({
    hosts: [makeHost('a', { connection: 'offline', signal: 'unreachable' })],
    readings: [{ hostId: 'a', phase: 'ready', offlineSince: NOW - 120_000, directOnlyUnreachable: true }],
    isPhone: true,
    sessions: [makeSession('a', 'work')],
  }));
  assert.equal(page.lanes[0].key, keyBefore, 'lane key stays stable across offline transition');
  assert.equal(page.lanes[0].rows, rowsBefore, 'HomeRows instance stays same');
  const unreachableText = textOn(page);
  assert.match(unreachableText, /Offline/);
  assert.match(unreachableText, /Can’t connect to this computer/);
  assert.match(unreachableText, /Wi-Fi/);
  assert.match(unreachableText, /Retry/);
  controls(page).find(c => c.label.includes('Can’t connect to this computer')).press();
  assert.deepEqual(events.splice(0), [['retry', 'a']]);

  // Transition 2: host requires update -> Notice updates text & tap calls onOpenUpdates
  setPageInput(page, makeInput({
    hosts: [makeHost('a', { connectionReason: 'update_host' })],
    readings: [{ hostId: 'a', phase: 'ready', updateRequired: true }],
    sessions: [makeSession('a', 'work')],
  }));
  assert.equal(page.lanes[0].key, keyBefore);
  assert.match(textOn(page), /Update/);
  controls(page).find(c => c.label.includes('Update')).press();
  assert.deepEqual(events.splice(0), [['updates', 'a']]);

  // Transition 3: host back online, showEmpty=false hides empty project -> Notice shows hidden count, tap opens display
  setPageInput(page, makeInput({
    hosts: [makeHost('a', { name: 'Studio Renamed' })],
    readings: [{ hostId: 'a', phase: 'ready', missing: [] }],
    projectsByHost: { a: [makeProject('Empty', '/empty')] },
    sessions: [],
    showEmpty: false,
  }));
  assert.equal(page.lanes[0].key, keyBefore);
  const hiddenText = textOn(page);
  assert.match(hiddenText, /Studio Renamed/);
  assert.match(hiddenText, /\(1\)/);
  controls(page).find(c => c.label.includes('(1)')).press();
  assert.deepEqual(events.splice(0), [['display']]);

  // Long press section header uses LIVE reading (missing bots.create removed vs added)
  controls(page).find(c => c.label.includes('Studio Renamed')).hold();
  assert.ok(page.commands.some(e => e.name === 'New Bot'));
  page.menuOpen = false;
  setPageInput(page, makeInput({
    hosts: [makeHost('a', { name: 'Studio Renamed' })],
    readings: [{ hostId: 'a', phase: 'ready', missing: ['bots.create'] }],
    sessions: [makeSession('a', 'work')],
  }));
  controls(page).find(c => c.label.includes('Studio Renamed')).hold();
  assert.equal(page.commands.some(e => e.name === 'New Bot'), false);
  page.menuOpen = false;

  // Tap section '+' button calls onNewSession
  const addBtn = all(page, 'Stack').find(s => s.accessibilityText?.[0]?.includes('Studio Renamed'));
  assert.ok(addBtn);
  addBtn.onClick[0]();
  assert.deepEqual(events.splice(0), [['new', 'a', null]]);

  // Tap section header collapses and re-expands using live section
  controls(page).find(c => c.label.includes('Studio Renamed')).press();
  assert.doesNotMatch(textOn(page), /work/);
  controls(page).find(c => c.label.includes('Studio Renamed')).press();
  assert.match(textOn(page), /work/);
});

test('30s timer tick notifies only rows whose relative time text changed and emits zero reloads', () => {
  const harness = createHomeHarness();
  const page = openHome(harness, makeInput({
    sessions: [
      makeSession('a', 'recent', { updatedAt: NOW - 40_000 }),  // 'Just now' -> '1m ago' after +30s
      makeSession('a', 'old', { updatedAt: NOW - 7200_000 }),   // '2h ago' -> '2h ago' unchanged
      makeSession('a', 'busy', { phase: 'running', updatedAt: NOW - 40_000 }), // running has no ago
    ],
  }));
  textOn(page);
  harness.resetStats();

  page.nowMs = NOW + 30_000;
  textOn(page);
  assert.equal(harness.stats.reloaded, 0, '30s tick must not call onDataReloaded');
  assert.equal(harness.stats.itemChanges.length, 1, 'only the row whose relative time changed should notify');
  assert.equal(harness.stats.rowCreates, 1);
});

// ============================================================================
// 2. Per-field audit tests (every displayed and interactive HomeRow field)
// ============================================================================

const fieldCases = [
  [
    'block.drilldown (collapsed project switches tree -> drilldown without changing visible heading)',
    () => {
      const opened = [];
      const h = createHomeHarness();
      const s = makeSession('a', 'one');
      const page = openHome(h, makeInput({ sessions: [s], style: 'tree' }), {
        onReadMode: key => (key === 'project:a//code' ? 'closed' : undefined),
        onOpenProjectList: (...args) => opened.push(args),
      });
      assert.doesNotMatch(textOn(page), /one/);
      setPageInput(page, makeInput({ sessions: [s], style: 'drilldown' }));
      controls(page).find(c => c.label.includes('Code')).press();
      assert.deepEqual(opened, [['a', '/code']]);
    },
  ],
  [
    'block.project.path (project path change updates heading tap, add, stack, and menu target)',
    () => {
      const opened = [];
      const added = [];
      const h = createHomeHarness();
      const page = openHome(h, makeInput({
        projectsByHost: { a: [makeProject('Code', '/v1')] },
        sessions: [
          makeSession('a', 's1', { projectPath: '/v1' }),
          makeSession('a', 's2', { projectPath: '/v1' }),
          makeSession('a', 's3', { projectPath: '/v1' }),
        ],
      }), {
        maxCount: 1,
        onOpenProjectList: (...args) => opened.push(args),
        onNewSession: (...args) => added.push(args),
      });
      textOn(page);
      setPageInput(page, makeInput({
        projectsByHost: { a: [makeProject('Code', '/v2')] },
        sessions: [
          makeSession('a', 's1', { projectPath: '/v2' }),
          makeSession('a', 's2', { projectPath: '/v2' }),
          makeSession('a', 's3', { projectPath: '/v2' }),
        ],
      }));
      all(page, 'Stack').find(s => s.accessibilityText?.[0] === 'All 3 sessions').onClick[0]();
      assert.deepEqual(opened, [['a', '/v2']]);
      const plus = all(page, 'Stack').find(s => s.accessibilityText?.[0]?.includes('Code'));
      plus.onClick[0]();
      assert.deepEqual(added, [['a', '/v2']]);
    },
  ],
  [
    'heading.title, heading.detail (flat multi-host), heading.total, heading.running/waiting, heading.icon',
    () => {
      const h = createHomeHarness();
      const page = openHome(h, makeInput({
        hosts: [makeHost('a', { name: 'AlphaMac' }), makeHost('b', { name: 'BetaMac' })],
        readings: [{ hostId: 'a', phase: 'ready' }, { hostId: 'b', phase: 'ready' }],
        projectsByHost: { a: [makeProject('Proj1', '/code')], b: [] },
        sessions: [makeSession('a', 's1', { phase: 'idle' })],
        layout: 'flat',
      }));
      assert.match(textOn(page), /Proj1.*1.*AlphaMac/);
      setPageInput(page, makeInput({
        hosts: [makeHost('a', { name: 'RenamedMac' }), makeHost('b', { name: 'BetaMac' })],
        readings: [{ hostId: 'a', phase: 'ready' }, { hostId: 'b', phase: 'ready' }],
        projectsByHost: { a: [makeProject('Proj2', '/code', { icon: { kind: 'symbol', name: 'star' } })], b: [] },
        sessions: [
          makeSession('a', 's1', { phase: 'running' }),
          makeSession('a', 's2', { phase: 'needs_you', pendingRequestCount: 1 }),
        ],
        layout: 'flat',
      }));
      const text = textOn(page);
      assert.match(text, /Proj2.*2.*RenamedMac/);
      assert.doesNotMatch(text, /Proj1|AlphaMac/);
    },
  ],
  [
    'heading.collapsed, heading.joinAbove, heading.joinBelow',
    () => {
      const h = createHomeHarness();
      const page = openHome(h, makeInput({
        projectsByHost: { a: [makeProject('P1', '/p1'), makeProject('P2', '/p2')] },
        sessions: [
          makeSession('a', 's1', { projectPath: '/p1', projectName: 'P1' }),
          makeSession('a', 's2', { projectPath: '/p2', projectName: 'P2' }),
        ],
      }));
      textOn(page);
      controls(page).find(c => c.label.includes('P1')).press();
      controls(page).find(c => c.label.includes('P2')).press();
      const rows = page.lanes[0].rows;
      assert.equal(rows.getData(0).heading.joinBelow, true);
      assert.equal(rows.getData(1).heading.joinAbove, true);
    },
  ],
  [
    'heading.record and heading.moved (workflow record pill & moved notice)',
    () => {
      const opened = [];
      const h = createHomeHarness();
      const page = openHome(h, makeInput({
        sessions: [makeSession('a', 'src')],
        tasks: [],
      }), { onOpenTask: (...args) => opened.push(args) });
      textOn(page);
      setPageInput(page, makeInput({
        sessions: [makeSession('a', 'src')],
        tasks: [{
          id: 'done-1', hostId: 'a', title: 'Ship', projectPath: '/code', projectName: 'Code',
          workflowName: 'Ship', status: 'done', endedAt: NOW, createdAt: NOW - 1000, updatedAt: NOW,
          from: { sessionId: 'src' }, agents: ['codex'], steps: [],
        }],
      }));
      const row = page.lanes[0].rows.getData(0);
      assert.equal(row.heading.record, 1);
      page.showRecord(row.block.key);
      assert.equal(page.recorded().length, 1);
      assert.equal(page.recorded()[0].task.id, 'done-1');
    },
  ],
  [
    'heading.face, heading.agentId, heading.addLabel, heading.offline (Bot heading)',
    () => {
      const added = [];
      const h = createHomeHarness();
      const bot = makeBot('a', 'helper', { name: 'BotOne', agentId: 'codex', paused: false });
      const page = openHome(h, makeInput({ bots: [bot] }), { onNewChat: (...args) => added.push(args) });
      assert.match(textOn(page), /BotOne/);
      setPageInput(page, makeInput({
        bots: [{ ...bot, name: 'BotTwo', agentId: 'gemini', paused: true }],
      }));
      assert.match(textOn(page), /BotTwo/);
      assert.doesNotMatch(textOn(page), /BotOne/);
      assert.equal(page.lanes[0].rows.getData(0).heading.addLabel, '');
      setPageInput(page, makeInput({
        bots: [{ ...bot, name: 'BotTwo', agentId: 'gemini', paused: false }],
      }));
      const plus = all(page, 'Stack').find(s => s.accessibilityText?.[0]?.includes('BotTwo'));
      plus.onClick[0]();
      assert.deepEqual(added, [['a', 'helper']]);
    },
  ],
  [
    'row.more and row.mode (only-shorten round arrow toggles short / normal)',
    () => {
      const h = createHomeHarness();
      const sessions = [1, 2, 3].map(i => makeSession('a', 's' + i, { updatedAt: NOW - i * 1000 }));
      const page = openHome(h, makeInput({ sessions }), { maxCount: 5, shortCount: 1 });
      textOn(page);
      assert.ok(all(page, 'Stack').some(s => s.accessibilityText?.[0] === 'Show fewer'));
      all(page, 'Stack').find(s => s.accessibilityText?.[0] === 'Show fewer').onClick[0]();
      assert.match(textOn(page), /Show 2 more/);
      all(page, 'Stack').find(s => s.accessibilityText?.[0] === 'Show more').onClick[0]();
      textOn(page);
      assert.ok(all(page, 'Stack').some(s => s.accessibilityText?.[0] === 'Show fewer'));
    },
  ],
  [
    'row.more and row.sent (Bot more row and dispatched row stay separate and open their own tabs)',
    () => {
      const opened = [];
      const h = createHomeHarness();
      const work = makeSession('a', 'w1', {
        origin: 'bot_work', bot: { botId: 'helper', role: 'work' }, scratch: true, phase: 'running',
      });
      const bot = makeBot('a', 'helper', {
        chats: [
          { id: 'main', title: 'Main', kind: 'main', archived: false, updatedAt: NOW },
          { id: 'c2', title: 'Second', kind: 'user', archived: false, updatedAt: NOW - 1000 },
          { id: 'c3', title: 'Third', kind: 'user', archived: false, updatedAt: NOW - 2000 },
        ],
      });
      const page = openHome(h, makeInput({ bots: [bot], botSessions: [work] }), {
        maxCount: 5, onReadMode: () => 'full', onOpenBotChats: (...args) => opened.push(args),
      });
      controls(page).find(c => c.label.includes('1 dispatched session')).press();
      page.maxCount = 1;
      textOn(page);
      all(page, 'Stack').find(s => s.accessibilityText?.[0] === 'All 3 chats').onClick[0]();
      assert.deepEqual(opened, [['a', 'helper', 'sent'], ['a', 'helper', 'chats']]);
    },
  ],
  [
    'card.title, card.subtitle, card.detail, card.state, card.waiting, card.unread, card.away',
    () => {
      const h = createHomeHarness();
      const s = makeSession('a', 'work', { title: 'Old Title', phase: 'idle', unread: false });
      const page = openHome(h, makeInput({ sessions: [s] }));
      assert.match(textOn(page), /Old Title/);
      setPageInput(page, makeInput({
        sessions: [{ ...s, title: 'New Title', phase: 'needs_you', pendingRequestCount: 2, needsYouReason: 'tool' }],
        detailBySession: { 'a/work': 'Run tests' },
      }));
      const t1 = textOn(page);
      assert.match(t1, /New Title.*Reason:tool.*Run tests/);
      setPageInput(page, makeInput({
        hosts: [makeHost('a', { connection: 'offline', signal: 'offline' })],
        sessions: [{ ...s, title: 'New Title', phase: 'error', lastTurn: { error: 'Boom' }, unread: true }],
      }));
      const t2 = textOn(page);
      assert.match(t2, /New Title.*Boom/);
      assert.equal(page.lanes[0].rows.getData(1).card.away, true);
    },
  ],
  [
    'card.run (running activity command preview & plan progress)',
    () => {
      const h = createHomeHarness();
      const s = makeSession('a', 'run1', {
        phase: 'running',
        activity: { title: 'Shell', toolKind: 'execute', detail: 'npm test' },
        plan: { done: 1, total: 4, current: { index: 1, text: 'Step 2' } },
      });
      const page = openHome(h, makeInput({ sessions: [s] }));
      assert.match(textOn(page), /npm test.*2\/4/);
      setPageInput(page, makeInput({
        sessions: [{
          ...s,
          activity: { title: 'Shell', toolKind: 'execute', detail: 'npm run build' },
          plan: { done: 3, total: 4, current: { index: 3, text: 'Step 4' } },
        }],
      }));
      const text = textOn(page);
      assert.match(text, /npm run build.*4\/4/);
      assert.doesNotMatch(text, /npm test/);
    },
  ],
  [
    'card.agentId, card.channel, card.badge, card.face, card.counts (Bot work single -> batch -> remote owner)',
    () => {
      const opened = [];
      const h = createHomeHarness();
      const botA = makeBot('a', 'helper');
      const botB = makeBot('b', 'helper', { name: 'RemoteHelper' });
      const w1 = makeSession('a', 'w1', {
        origin: 'bot_work', bot: { botId: 'helper', role: 'work', homeHostId: 'a' }, phase: 'running',
      });
      const w2 = makeSession('a', 'w2', {
        origin: 'bot_work', bot: { botId: 'helper', role: 'work', homeHostId: 'a' }, phase: 'idle',
      });
      const page = openHome(h, makeInput({
        hosts: [makeHost('a'), makeHost('b')],
        readings: [{ hostId: 'a', phase: 'ready' }, { hostId: 'b', phase: 'ready' }],
        projectsByHost: { a: [makeProject('Code', '/code')], b: [] },
        bots: [botA, botB],
        shownBotIds: ['a/helper', 'b/helper'],
        botSessions: [w1, w2],
      }), { onOpenBotWork: (...args) => opened.push(args) });
      controls(page).find(c => c.label.includes('2 sessions')).press();
      assert.match(textOn(page), /w1.*w2.*All/);
      all(page, 'Row').find(r => r.accessibilityText?.[0] === 'All 2 sessions').onClick[0]();
      // Switch batch owner to remote host b (new batch key starts collapsed, tap expands then All opens)
      setPageInput(page, makeInput({
        hosts: [makeHost('a'), makeHost('b')],
        readings: [{ hostId: 'a', phase: 'ready' }, { hostId: 'b', phase: 'ready' }],
        projectsByHost: { a: [makeProject('Code', '/code')], b: [] },
        bots: [botA, botB],
        shownBotIds: ['a/helper', 'b/helper'],
        botSessions: [
          { ...w1, bot: { botId: 'helper', role: 'work', homeHostId: 'b' } },
          { ...w2, bot: { botId: 'helper', role: 'work', homeHostId: 'b' } },
        ],
      }));
      controls(page).find(c => c.label.includes('RemoteHelper')).press();
      all(page, 'Row').find(r => r.accessibilityText?.[0] === 'All 2 sessions').onClick[0]();
      assert.deepEqual(opened, [['a', 'helper', '/code'], ['a', 'helper', '/code', 'b']]);
    },
  ],
  [
    'card.states, card.ended, card.line, card.unfold (workflow task row & tap)',
    () => {
      const opened = [];
      const h = createHomeHarness();
      const task = {
        id: 'flow1', hostId: 'a', title: 'Flow', projectPath: '/code', projectName: 'Code',
        status: 'running', running: true, needsYou: false, agents: ['codex'],
        createdAt: NOW, updatedAt: NOW, at: 1,
        steps: [
          { id: 'st1', name: 'Build', state: 'running', rounds: 1, sessionId: 'st1-s' },
          { id: 'st2', name: 'Ship', state: 'not_reached', rounds: 0 },
        ],
      };
      const page = openHome(h, makeInput({ tasks: [task] }), { onOpenTask: (...args) => opened.push(args) });
      assert.match(textOn(page), /Flow.*Build.*1\/2/);
      setPageInput(page, makeInput({
        tasks: [{
          ...task,
          needsYou: true, running: false,
          steps: [
            { id: 'st1', name: 'Build', state: 'done', rounds: 1, sessionId: 'st1-s' },
            { id: 'st2', name: 'Ship', state: 'needs_you', rounds: 1, sessionId: 'st2-s' },
          ],
        }],
      }));
      assert.match(textOn(page), /Flow.*Ship.*2\/2/);
      controls(page).find(c => c.label.includes('Flow')).press();
      assert.deepEqual(opened, [['a', 'flow1']]);
    },
  ],
  [
    'line.bot / line.chat / line.session.id (Bot chat opens chat, menu updates when session attaches)',
    () => {
      const opened = [];
      const h = createHomeHarness();
      const bot = makeBot('a', 'helper');
      const page = openHome(h, makeInput({ bots: [bot], botSessions: [] }), {
        onOpenChat: (...args) => opened.push(args),
      });
      controls(page).find(c => c.label.includes('Second')).press();
      assert.deepEqual(opened, [['a', 'helper', 'second']]);
      // Attach session to chat -> swipe/menu gets mark unread
      setPageInput(page, makeInput({
        bots: [bot],
        botSessions: [makeSession('a', 'c-second', { unread: true, origin: 'bot_main' })],
      }));
      controls(page).find(c => c.label.includes('Second')).hold();
      assert.ok(page.commands.some(e => e.name === 'Mark as read'));
    },
  ],
  [
    'row.actions (long-press menu & swipe start/end actions update when capabilities or state change)',
    () => {
      const archived = [];
      const acted = [];
      const h = createHomeHarness();
      const s = makeSession('a', 'item', { unread: false, phase: 'idle' });
      const page = openHome(h, makeInput({ sessions: [s] }), {
        onArchive: (target, action) => archived.push([target.sessionId, action]),
        onAction: (target, action) => acted.push([target.sessionId, action]),
      });
      textOn(page);
      // Initially idle & read -> swipe start has unread/pin, end has delete/archive; no Stop
      controls(page).find(c => c.label.includes('item')).hold();
      assert.equal(page.commands.some(e => e.name === 'Stop'), false);
      assert.ok(page.commands.some(e => e.name === 'Mark as unread'));
      page.menuOpen = false;

      // Update to running & unread & muted -> Stop appears, Mark as read appears, Unmute appears
      setPageInput(page, makeInput({
        readings: [{ hostId: 'a', phase: 'ready', mutedSessions: ['a/item'] }],
        sessions: [{ ...s, phase: 'running', unread: true }],
      }));
      controls(page).find(c => c.label.includes('item')).hold();
      assert.ok(page.commands.some(e => e.name === 'Stop'));
      assert.ok(page.commands.some(e => e.name === 'Mark as read'));
      assert.ok(page.commands.some(e => e.name === 'Unmute notifications'));
      page.commands.find(e => e.name === 'Stop').action();
      assert.deepEqual(acted, [['a/item', 'stop']]);
      const swipe = all(page, 'ListItem').at(-1).swipeAction[0];
      swipe.end.onAction();
      assert.deepEqual(archived, [['a/item', 'archive']]);
    },
  ],
  [
    'row.children (expanded nested children & swarm members update display and openChild destination)',
    () => {
      const opened = [];
      const swarmOpened = [];
      const h = createHomeHarness();
      const parent = makeSession('a', 'parent');
      const child1 = makeSession('a', 'child1', { parentId: 'parent', title: 'Child A', phase: 'idle' });
      const page = openHome(h, makeInput({ sessions: [parent, child1] }), {
        onOpenSession: (...args) => opened.push(args),
        onOpenSwarm: (id, member) => swarmOpened.push([id, member.name, member.working]),
      });
      controls(page).find(c => c.label.startsWith('1 sub-session')).press();
      assert.match(textOn(page), /Child A/);

      // Child renamed & becomes running + swarm member added
      setPageInput(page, makeInput({
        sessions: [parent, { ...child1, title: 'Child B', phase: 'running' }],
        swarmBySession: {
          'a/parent': [{ name: 'Scout', colorKey: 'blue', sessionId: null, summary: null, working: true, needsYou: false }],
        },
      }));
      const text = textOn(page);
      assert.match(text, /Child B/);
      assert.match(text, /Scout/);
      assert.doesNotMatch(text, /Child A/);
      controls(page).find(c => c.label.includes('Child B')).press();
      controls(page).find(c => c.label.includes('Scout')).press();
      assert.deepEqual(opened, [['a', 'a/child1']]);
      assert.deepEqual(swarmOpened, [['a/parent', 'Scout', true]]);
    },
  ],
  [
    'pinned row hostId & pinnedProjectName & swipe/open target',
    () => {
      const opened = [];
      const h = createHomeHarness();
      const pin = makeSession('b', 'pinned-1', {
        projectPath: '/beta', projectName: 'Beta', pinnedAt: NOW, pinScope: 'sidebar',
      });
      const page = openHome(h, makeInput({
        hosts: [makeHost('a'), makeHost('b')],
        readings: [{ hostId: 'a', phase: 'ready' }, { hostId: 'b', phase: 'ready' }],
        projectsByHost: { a: [makeProject('Code', '/code')], b: [makeProject('Beta', '/beta')] },
        sessions: [makeSession('a', 'reg'), pin],
      }), { onOpenSession: (...args) => opened.push(args) });
      assert.match(textOn(page), /pinned-1.*Beta.*Host b/);
      // Rename project -> pinned row updates project label
      setPageInput(page, makeInput({
        hosts: [makeHost('a'), makeHost('b')],
        readings: [{ hostId: 'a', phase: 'ready' }, { hostId: 'b', phase: 'ready' }],
        projectsByHost: { a: [makeProject('Code', '/code')], b: [makeProject('BetaV2', '/beta')] },
        sessions: [makeSession('a', 'reg'), pin],
      }));
      assert.match(textOn(page), /pinned-1.*BetaV2.*Host b/);
      controls(page).find(c => c.label.includes('pinned-1')).press();
      assert.deepEqual(opened, [['b', 'b/pinned-1']]);
    },
  ],
];

for (const [name, run] of fieldCases) {
  test('row field audit: ' + name, run);
}

// ============================================================================
// 3. 500-case randomized differential equivalence against old implementation
// ============================================================================

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomHomeStep(rng, step) {
  const pick = arr => arr[Math.floor(rng() * arr.length)];
  const hostCount = rng() < 0.08 ? 0 : rng() < 0.45 ? 1 : 2;
  const hosts = [];
  const readings = [];
  const projectsByHost = {};
  const sessions = [];
  const subSessions = [];
  const tasks = [];
  const bots = [];
  const botSessions = [];
  const detailBySession = {};
  const swarmBySession = {};

  for (let h = 0; h < hostCount; h++) {
    const id = h === 0 ? 'h1' : 'h2';
    const connState = pick(['direct', 'direct', 'relay', 'offline', 'reconnecting', 'unreachable', 'update']);
    const host = {
      id,
      name: (h === 0 ? 'Mac-' : 'Linux-') + (rng() < 0.3 ? 'Alt' : 'Main'),
      connection: connState === 'offline' || connState === 'unreachable' ? 'offline' : connState === 'relay' ? 'relay' : 'direct',
      signal: connState === 'reconnecting' ? 'reconnecting' : connState === 'unreachable' ? 'unreachable' : connState === 'offline' ? 'offline' : 'connected',
      connectionReason: connState === 'update' ? 'update_host' : undefined,
      personalAgentSupported: true,
    };
    hosts.push(host);
    const phase = pick(['ready', 'ready', 'ready', 'reading', 'failed']);
    readings.push({
      hostId: id,
      phase,
      offlineSince: host.connection === 'offline' ? NOW - Math.floor(rng() * 600_000) : undefined,
      updateRequired: connState === 'update',
      directOnlyUnreachable: connState === 'unreachable' && rng() < 0.5,
      missing: rng() < 0.25 ? ['sessions.fork', 'bots.create'] : [],
      mutedSessions: rng() < 0.3 ? [id + '/s0'] : [],
      noForkAgents: [],
    });

    const pCount = Math.floor(rng() * 3) + 1;
    projectsByHost[id] = [];
    for (let p = 0; p < pCount; p++) {
      const pPath = `/repo/${p}`;
      projectsByHost[id].push({
        name: `Proj-${p}` + (rng() < 0.2 ? '-Renamed' : ''),
        path: pPath,
        lastOpenedAt: p + 1,
        sessionSort: pick(['activity', 'activity', 'name', 'custom']),
        pinnedAt: rng() < 0.2 ? NOW - p * 1000 : undefined,
      });
    }

    const sCount = Math.floor(rng() * 7);
    for (let i = 0; i < sCount; i++) {
      const proj = pick(projectsByHost[id]);
      const sid = `${id}/s${i}`;
      const statusPick = pick(['idle', 'idle', 'running', 'needs_you', 'error']);
      const unread = rng() < 0.4;
      const pinned = rng() < 0.15;
      sessions.push({
        id: sid,
        hostId: id,
        hostName: host.name,
        title: `Session ${i}` + (rng() < 0.35 ? ` v${step % 3}` : ''),
        projectName: proj.name,
        projectPath: proj.path,
        scratch: rng() < 0.1,
        agentId: pick(['codex', 'claude-code', 'gemini']),
        agentName: 'Agent',
        phase: statusPick,
        pendingRequestCount: statusPick === 'needs_you' ? (rng() < 0.5 ? 1 : 2) : 0,
        updatedAt: NOW - Math.floor(rng() * 3600_000),
        unread,
        pinned,
        pinnedAt: pinned ? NOW - i * 1000 : undefined,
        pinScope: pinned ? pick(['sidebar', 'project', 'global']) : undefined,
        lastTurn: statusPick === 'error' ? { error: 'Failed' } : undefined,
      });
      if (statusPick === 'needs_you' && rng() < 0.6) detailBySession[sid] = 'Approve command ' + (step % 4);
      if (rng() < 0.18) {
        subSessions.push({
          id: `${id}/sub-${i}`,
          hostId: id,
          hostName: host.name,
          parentId: sid,
          title: `Worker ${i}-${step % 2}`,
          projectName: proj.name,
          projectPath: proj.path,
          agentId: 'codex',
          phase: pick(['idle', 'running', 'needs_you']),
          pendingRequestCount: rng() < 0.3 ? 1 : 0,
          updatedAt: NOW - 30_000,
          origin: 'subagent',
        });
      }
      if (rng() < 0.12) {
        swarmBySession[sid] = [{
          name: 'M' + i, colorKey: 'blue', sessionId: null, summary: null,
          working: rng() < 0.5, needsYou: rng() < 0.3,
        }];
      }
    }

    if (rng() < 0.55) {
      const botId = 'b0';
      const chatCount = rng() < 0.35 ? 6 + Math.floor(rng() * 4) : Math.floor(rng() * 3) + 1;
      const chats = [];
      for (let c = 0; c < chatCount; c++) {
        chats.push({
          id: `c${c}`,
          title: c === 0 ? 'Main' : `Chat ${c}`,
          kind: c === 0 ? 'main' : 'user',
          sessionId: `bs-${c}`,
          archived: false,
          updatedAt: NOW - c * 60_000,
        });
        botSessions.push({
          id: `${id}/bs-${c}`,
          hostId: id,
          hostName: host.name,
          title: `Chat ${c}`,
          projectName: '',
          projectPath: '',
          agentId: 'codex',
          phase: pick(['idle', 'running', 'needs_you']),
          pendingRequestCount: rng() < 0.2 ? 1 : 0,
          updatedAt: NOW - c * 60_000,
          unread: rng() < 0.3,
          origin: 'bot_main',
        });
      }
      bots.push({
        hostId: id, id: botId, name: 'Bot-' + id, agentId: 'codex',
        updatedAt: NOW, createdAt: NOW, avatar: { kind: 'monogram' }, chats,
      });
    }

    if (rng() < 0.35 && projectsByHost[id].length > 0) {
      const proj = projectsByHost[id][0];
      tasks.push({
        id: `t-${id}`,
        hostId: id,
        title: `Task ${id}-${step % 2}`,
        projectPath: proj.path,
        projectName: proj.name,
        status: pick(['running', 'done', 'cancelled']),
        running: rng() < 0.5,
        needsYou: rng() < 0.3,
        agents: ['codex'],
        createdAt: NOW - 5000,
        updatedAt: NOW - 1000,
        endedAt: NOW - 1000,
        steps: [
          { id: 'st1', name: 'Step1', state: pick(['done', 'running', 'needs_you']), rounds: 1, sessionId: 'ts1' },
          { id: 'st2', name: 'Step2', state: pick(['not_reached', 'waiting', 'running']), rounds: 0 },
        ],
      });
    }
  }

  return {
    input: {
      hosts,
      readings,
      projectsByHost,
      sessions,
      subSessions,
      archivedSessions: [],
      tasks,
      taskSessions: [],
      bots,
      botSessions,
      channels: [],
      detailBySession,
      swarmBySession,
      layout: pick(['computer', 'computer', 'flat']),
      style: pick(['tree', 'tree', 'drilldown']),
      sort: pick(['custom', 'recent', 'name']),
      showEmpty: rng() < 0.7,
      showBots: rng() < 0.8,
      isPhone: rng() < 0.5,
    },
    language: pick(['en', 'en', 'zh-CN']),
    nowMs: NOW + (step % 5) * 30_000,
    toggleIndex: rng() < 0.25 ? Math.floor(rng() * 4) : -1,
  };
}

function renderSwipeSide(side, events) {
  if (!side) return null;
  const host = open({ struct: Object.assign(class { build() { side.builder(); } }, { watches: [] }) }, {});
  const text = textOn(host);
  const spoken = all(host, 'Column').map(s => s.accessibilityText?.[0]).filter(Boolean);
  const btnEvents = [];
  for (const c of controls(host)) {
    events.length = 0;
    c.press();
    btnEvents.push([c.label, events.slice()]);
  }
  let fullSwipe = null;
  if (typeof side.onAction === 'function') {
    events.length = 0;
    side.onAction();
    fullSwipe = events.slice();
  }
  return { text, spoken, actionAreaDistance: side.actionAreaDistance ?? null, btnEvents, fullSwipe };
}

function captureSpoken(page) {
  const out = [];
  for (const kind of ['Row', 'Column', 'Stack', 'Text', 'Button', 'ListItem']) {
    for (const s of all(page, kind)) {
      if (s.accessibilityText?.[0]) out.push(s.accessibilityText[0]);
    }
  }
  return out;
}

function captureStateAndActions(page, events) {
  const rendered = textOn(page);
  const spoken = captureSpoken(page);
  const sectionSnapshot = page.lanes.map(lane => ({
    sectionKey: lane.section.key,
    heading: lane.heading,
    notice: page.notice(lane.section),
    noticeDetail: page.noticeDetail(lane.section),
    rows: Array.from({ length: lane.rows.totalCount() }, (_, i) => {
      const r = lane.rows.getData(i);
      return { key: r.key, heading: r.heading, card: r.card, more: r.more, sent: r.sent, draggable: r.draggable, batchAll: r.batchAll, batchRemaining: r.batchRemaining, actions: r.actions };
    }),
  }));

  const items = all(page, 'ListItem').filter(s => s.id?.[0]?.startsWith('row-'));
  const transitions = items.map(s => ({
    id: s.id[0],
    transition: s.transition?.[0] ?? null,
    foldOffset: s.transition?.[0]?.disappear ?? s.transition?.[0] ?? null,
  }));
  const swipes = items.map(s => ({
    id: s.id[0],
    start: renderSwipeSide(s.swipeAction?.[0]?.start, events),
    end: renderSwipeSide(s.swipeAction?.[0]?.end, events),
  }));

  // Click every interactive control and open every long-press menu
  const ctrls = controls(page);
  const menus = [];
  events.length = 0;
  for (const c of ctrls) {
    if (c.hold) {
      page.commands = [];
      page.menuOpen = false;
      c.hold();
      menus.push({
        label: c.label,
        open: page.menuOpen,
        items: page.commands.map(cmd => ({ name: cmd.name, dangerous: Boolean(cmd.isDangerous) })),
      });
      page.menuOpen = false;
      page.commands = [];
    }
    const beforeModes = new Map(page.modes);
    const beforeAll = new Map(page.expandedAll);
    const beforeExpanded = new Set(page.expanded);
    const beforeBatchAll = new Set(page.batchExpandedAll);
    const beforeMenu = page.menuOpen;
    c.press();
    if (page.modes.size !== beforeModes.size || [...page.modes].some(([k, v]) => beforeModes.get(k) !== v) ||
        page.expandedAll.size !== beforeAll.size || [...page.expandedAll].some(([k, v]) => beforeAll.get(k) !== v) ||
        page.expanded.size !== beforeExpanded.size || [...page.expanded].some(k => !beforeExpanded.has(k)) ||
        page.batchExpandedAll.size !== beforeBatchAll.size || [...page.batchExpandedAll].some(k => !beforeBatchAll.has(k))) {
      textOn(page);
      page.modes = beforeModes;
      page.expandedAll = beforeAll;
      page.expanded = beforeExpanded;
      page.batchExpandedAll = beforeBatchAll;
      page.update();
      textOn(page);
    }
    page.menuOpen = beforeMenu;
  }
  const clicked = events.slice();
  return { rendered, spoken, sectionSnapshot, transitions, swipes, menus, clicked };
}

test('500 randomized multi-step scenarios match the pre-change reference in headers, rows, transitions, swipes, menus, a11y, and click targets', () => {
  // oldHarness uses freshRows: true so every step represents the pre-change full-group redraw truth.
  const oldHarness = createHomeHarness({ freshRows: true });
  const freshNewHarness = createHomeHarness({ freshRows: true });
  const newHarness = createHomeHarness();
  const oldEvents = [];
  const freshNewEvents = [];
  const newEvents = [];
  const makeCallbacks = bucket => ({
    onOpenSession: (...a) => bucket.push(['session', ...a]),
    onOpenSwarm: (id, m) => bucket.push(['swarm', id, m.name]),
    onOpenTask: (...a) => bucket.push(['task', ...a]),
    onOpenChat: (...a) => bucket.push(['chat', ...a]),
    onOpenProjectList: (...a) => bucket.push(['project', ...a]),
    onOpenBotChats: (...a) => bucket.push(['botChats', ...a]),
    onOpenBotWork: (...a) => bucket.push(['botWork', ...a]),
    onNewSession: (...a) => bucket.push(['newSession', ...a]),
    onNewChat: (...a) => bucket.push(['newChat', ...a]),
    onRetry: (...a) => bucket.push(['retry', ...a]),
    onAddComputer: () => bucket.push(['addComputer']),
    onRepairPairing: () => bucket.push(['repair']),
    onOpenUpdates: (...a) => bucket.push(['updates', ...a]),
    onDisplayOptions: () => bucket.push(['display']),
    onAction: (t, a) => bucket.push(['action', t, a]),
    onArchive: (t, a) => bucket.push(['archive', t, a]),
    onConfirmDelete: (t) => bucket.push(['confirmDelete', t]),
  });

  const rng = mulberry32(20270102);
  const first = randomHomeStep(rng, 0);
  const baseProps = {
    palette: {},
    language: first.language,
    nowMs: first.nowMs,
    reduceMotion: false,
    getUIContext: defaultUIContext,
  };
  const firstFrozen = deepFreeze(first.input);
  const newBox = new model.HomeInputBox(firstFrozen);
  const freshNewBox = new model.HomeInputBox(firstFrozen);
  const oldPage = createOldReferencePage(oldHarness.scope, { ...baseProps, input: first.input, ...makeCallbacks(oldEvents) });
  const freshNewPage = open(freshNewHarness.YuyuHomePage, { ...baseProps, inputBox: freshNewBox, inputVersion: 1, ...makeCallbacks(freshNewEvents) });
  const newPage = open(newHarness.YuyuHomePage, { ...baseProps, inputBox: newBox, inputVersion: 1, ...makeCallbacks(newEvents) });

  for (let step = 0; step < 500; step++) {
    const s = step === 0 ? first : randomHomeStep(rng, step);
    const frozen = step === 0 ? firstFrozen : deepFreeze(s.input);
    // Occasionally simulate measured row height changes (e.g. large text onSizeChange) identically on all pages
    if (step > 0 && step % 7 === 0) {
      const measured = 66 + (step % 4) * 14;
      for (const p of [oldPage, freshNewPage, newPage]) {
        for (const col of all(p, 'Column')) {
          if (col.onSizeChange?.[0]) col.onSizeChange[0]({}, { height: measured });
        }
      }
    }
    // Simulate pre-change @Prop deep copy on the old reference page, and zero-copy box handoff on the new pages.
    oldPage.input = deepClone(s.input);
    oldPage.language = s.language;
    oldPage.nowMs = s.nowMs;
    oldPage.update();
    freshNewBox.current = frozen;
    freshNewPage.inputVersion++;
    freshNewPage.language = s.language;
    freshNewPage.nowMs = s.nowMs;
    newBox.current = frozen;
    newPage.inputVersion++;
    newPage.language = s.language;
    newPage.nowMs = s.nowMs;

    // Also occasionally toggle a mode identically on all pages (expand/collapse/shorten)
    if (s.toggleIndex >= 0 && newPage.lanes.length > 0) {
      const targetLane = newPage.lanes[s.toggleIndex % newPage.lanes.length];
      if (targetLane) {
        const modeKey = targetLane.section.key;
        const nextMode = oldPage.saved(modeKey) === 'closed' ? 'full' : 'closed';
        oldPage.modes.set(modeKey, nextMode);
        freshNewPage.modes.set(modeKey, nextMode);
        newPage.modes.set(modeKey, nextMode);
      }
    }

    const oldOut = captureStateAndActions(oldPage, oldEvents);
    const freshNewOut = captureStateAndActions(freshNewPage, freshNewEvents);
    const newOut = captureStateAndActions(newPage, newEvents);

    assert.equal(newOut.rendered, oldOut.rendered, `rendered text mismatch at step ${step}`);
    assert.deepEqual(newOut.spoken, oldOut.spoken, `accessibility text mismatch at step ${step}`);
    assert.deepEqual(newOut.sectionSnapshot, oldOut.sectionSnapshot, `section/row snapshot mismatch at step ${step}`);
    assert.deepEqual(newOut.clicked, oldOut.clicked, `click destination mismatch at step ${step}`);
    assert.deepEqual(newOut.swipes, oldOut.swipes, `swipe buttons mismatch at step ${step}`);
    assert.deepEqual(newOut.menus, oldOut.menus, `long-press menu mismatch at step ${step}`);
    assert.deepEqual(
      newOut.transitions.map(({ id, foldOffset }) => ({ id, foldOffset })),
      oldOut.transitions.map(({ id, foldOffset }) => ({ id, foldOffset })),
      `fold transition offset mismatch vs pre-change full redraw at step ${step}`,
    );
    assert.deepEqual(
      newOut.transitions,
      freshNewOut.transitions,
      `full transition (appear + fold) mismatch vs uncached redraw at step ${step}`,
    );
  }
});

test('a section that disappears and reappears between frames keeps its HomeRows bound to LazyForEach', () => {
  const harness = createHomeHarness();
  const bot1 = makeBot('a', 'helper', {
    chats: [
      { id: 'main', title: 'Main', kind: 'main', archived: false, updatedAt: NOW },
      { id: 'c2', title: 'Second', kind: 'user', archived: false, updatedAt: NOW - 1000 },
    ],
  });
  const bot2 = makeBot('a', 'helper', {
    chats: [
      { id: 'main', title: 'Main', kind: 'main', archived: false, updatedAt: NOW },
    ],
  });
  const page = openHome(harness, makeInput({ layout: 'flat', bots: [bot1] }));
  assert.match(textOn(page), /2 chats.*Second/);
  const rowsBefore = page.lanes.find(l => l.section.key === 'bots').rows;
  // Two updates before the next render: section vanishes then returns with different rows
  page.inputBox.current = deepFreeze(makeInput({ layout: 'flat', bots: [] }));
  page.inputVersion++;
  page.syncInput();
  page.inputBox.current = deepFreeze(makeInput({ layout: 'flat', bots: [bot2] }));
  page.inputVersion++;
  page.syncInput();
  const rowsAfter = page.lanes.find(l => l.section.key === 'bots').rows;
  assert.equal(rowsAfter, rowsBefore, 'HomeRows instance must stay tied to section.key');
  const rendered = textOn(page);
  assert.match(rendered, /1 chat/);
  assert.doesNotMatch(rendered, /Second/);
});

test('YuyuHomeRoute reuses one HomeInputBox instance and bumps inputVersion without mutating frozen inputs', async () => {
  const { fixture, summary } = await import('./home-route-fixture.mjs');
  const { store, render } = fixture('Home', { sessions: [summary('a', 'one')] });
  const firstProps = render();
  const box = firstProps.inputBox;
  const firstVersion = firstProps.inputVersion;
  const firstInput = box.current;
  assert.ok(box instanceof model.HomeInputBox);
  assert.ok(firstVersion >= 1);

  // Unrelated store change keeps the same box, version, and input reference
  store.toast = 'Saved';
  const sameProps = render();
  assert.equal(sameProps.inputBox, box);
  assert.equal(sameProps.inputVersion, firstVersion);
  assert.equal(sameProps.inputBox.current, firstInput);

  // Session update keeps the exact same HomeInputBox instance and bumps inputVersion
  store.sessions = [summary('a', 'two', { phase: 'running' })];
  const nextProps = render();
  assert.equal(nextProps.inputBox, box, 'HomeInputBox instance must never be recreated');
  assert.equal(nextProps.inputVersion, firstVersion + 1);
  assert.notEqual(nextProps.inputBox.current, firstInput);

  // Passing the deeply frozen route input directly into YuyuHomePage keeps reference equality and never mutates
  const frozen = deepFreeze(nextProps.inputBox.current);
  box.current = frozen;
  const harness = createHomeHarness();
  const page = open(harness.YuyuHomePage, {
    palette: {}, inputBox: box, inputVersion: nextProps.inputVersion, nowMs: NOW, reduceMotion: true,
    getUIContext: defaultUIContext,
  });
  assert.equal(page.input, frozen);
  assert.match(textOn(page), /two/);
});


test('drag reorder that is not kept (noop, host unsupported, save failure tick++) reloads once on next unchanged update, then zero', () => {
  const makeDrillInput = ({ missing = [], betaTitle = 'Beta' } = {}) => makeInput({
    style: 'drilldown',
    sort: 'custom',
    showEmpty: true,
    readings: [{ hostId: 'a', phase: 'ready', missing, mutedSessions: [], noForkAgents: [] }],
    projectsByHost: {
      a: [
        makeProject('Alpha', '/alpha', { movable: true, order: 0 }),
        makeProject(betaTitle, '/beta', { movable: true, order: 1 }),
      ],
    },
  });

  // 1a) noop drag (dragged back to original slot: from === to)
  {
    const harness = createHomeHarness();
    const reorders = [];
    const page = openHome(harness, makeDrillInput(), { onReorder: change => reorders.push(change) });
    textOn(page);
    const lane = page.lanes.find(l => l.section.key === 'host:a');
    assert.ok(lane);
    const onMove = harness.moveHandlers.get(lane.rows);
    assert.equal(typeof onMove, 'function');

    harness.resetStats();
    onMove(0, 0);
    assert.deepEqual(reorders, []);
    // Next update with identical keys must reload once to snap visual order back
    setPageInput(page, makeDrillInput());
    assert.equal(harness.stats.reloaded, 1);
    assert.deepEqual(harness.stats.itemChanges, []);
    // Following unchanged update must emit zero notifications
    harness.resetStats();
    setPageInput(page, makeDrillInput());
    assert.equal(harness.stats.reloaded, 0);
    assert.deepEqual(harness.stats.itemChanges, []);
  }

  // 1b) host does not allow projects.move: unsupported-only lane omits onMove so rows cannot lift;
  // in a mixed lane where another row enables onMove, dropping an unsupported project rejects & reloads once.
  {
    const harness = createHomeHarness();
    const reorders = [];
    const page = openHome(harness, makeDrillInput({ missing: ['projects.move'] }), {
      onReorder: change => reorders.push(change),
    });
    textOn(page);
    const lane = page.lanes.find(l => l.section.key === 'host:a');
    assert.equal(harness.moveHandlers.get(lane.rows), undefined);
    // Add a 3-chat Bot so the lane has draggable chats alongside the unsupported projects.
    const mixedInput = () => ({
      ...makeDrillInput({ missing: ['projects.move'] }),
      bots: [makeBot('a', 'helper', {
        chats: [
          { id: 'main', title: 'Main', kind: 'main', archived: false, updatedAt: NOW },
          { id: 'c2', title: 'C2', kind: 'user', archived: false, updatedAt: NOW - 1000 },
          { id: 'c3', title: 'C3', kind: 'user', archived: false, updatedAt: NOW - 2000 },
        ],
      })],
    });
    setPageInput(page, mixedInput());
    const onMove = harness.moveHandlers.get(lane.rows);
    assert.equal(typeof onMove, 'function');
    const alphaIdx = lane.rows.indexOf('project:a//alpha');
    const betaIdx = lane.rows.indexOf('project:a//beta');
    harness.resetStats();
    onMove(alphaIdx, betaIdx);
    assert.deepEqual(reorders, []);
    setPageInput(page, mixedInput());
    assert.equal(harness.stats.reloaded, 1);
    assert.deepEqual(harness.stats.itemChanges, []);
    harness.resetStats();
    setPageInput(page, mixedInput());
    assert.equal(harness.stats.reloaded, 0);
    assert.deepEqual(harness.stats.itemChanges, []);
  }

  // 1c) save failure (applyReorder fails and only bumps tick / re-renders unchanged input)
  {
    const harness = createHomeHarness();
    const reorders = [];
    const page = openHome(harness, makeDrillInput(), {
      onReorder: change => reorders.push(change),
    });
    textOn(page);
    const lane = page.lanes.find(l => l.section.key === 'host:a');
    const onMove = harness.moveHandlers.get(lane.rows);
    assert.equal(typeof onMove, 'function');

    harness.resetStats();
    onMove(0, 1);
    assert.equal(reorders.length, 1);
    assert.equal(reorders[0].kind, 'host_move');
    // Unchanged update after tick++ must reload once
    setPageInput(page, makeDrillInput());
    assert.equal(harness.stats.reloaded, 1);
    assert.deepEqual(harness.stats.itemChanges, []);
    // Even if one row key changes on the recovery tick, moved must bypass partial onDataChange
    harness.resetStats();
    onMove(0, 1);
    setPageInput(page, makeDrillInput({ betaTitle: 'Beta Renamed' }));
    assert.equal(harness.stats.reloaded, 1);
    assert.deepEqual(harness.stats.itemChanges, []);
    // Subsequent unchanged update emits zero notifications
    harness.resetStats();
    setPageInput(page, makeDrillInput({ betaTitle: 'Beta Renamed' }));
    assert.equal(harness.stats.reloaded, 0);
    assert.deepEqual(harness.stats.itemChanges, []);
  }
});

test('drag reorder that succeeds reloads the group once for the new order, and undragged unchanged updates emit zero', () => {
  const alpha = makeProject('Alpha', '/alpha', { movable: true, order: 0 });
  const beta = makeProject('Beta', '/beta', { movable: true, order: 1 });
  const makeOrdered = (swapped) => makeInput({
    style: 'drilldown',
    sort: 'custom',
    showEmpty: true,
    projectsByHost: {
      a: swapped
        ? [{ ...beta, order: 0 }, { ...alpha, order: 1 }]
        : [alpha, beta],
    },
  });

  // 2) drag succeeds and new order arrives -> one full group reload, then zero
  const harness = createHomeHarness();
  const reorders = [];
  const page = openHome(harness, makeOrdered(false), {
    onReorder: change => reorders.push(change),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const onMove = harness.moveHandlers.get(lane.rows);
  assert.equal(typeof onMove, 'function');

  // 3) without any drag, an unchanged update still emits zero reloads and zero item changes
  harness.resetStats();
  setPageInput(page, makeOrdered(false));
  assert.equal(harness.stats.reloaded, 0);
  assert.deepEqual(harness.stats.itemChanges, []);

  // Now drag Alpha past Beta and apply the new persisted order
  harness.resetStats();
  onMove(0, 1);
  assert.equal(reorders.length, 1);
  assert.equal(reorders[0].kind, 'host_move');
  setPageInput(page, makeOrdered(true));
  assert.equal(harness.stats.reloaded, 1);
  assert.deepEqual(harness.stats.itemChanges, []);
  assert.deepEqual(
    Array.from({ length: lane.rows.totalCount() }, (_, i) => lane.rows.getData(i).heading?.title),
    ['Beta', 'Alpha'],
  );

  // Follow-up unchanged update after a kept drag emits zero notifications (moved flag was cleared)
  harness.resetStats();
  setPageInput(page, makeOrdered(true));
  assert.equal(harness.stats.reloaded, 0);
  assert.deepEqual(harness.stats.itemChanges, []);
});


test('tail fold transition follows live lead when a large Bot grows from 2 to 5 visible chats and collapses', () => {
  const harness = createHomeHarness();
  const makeLargeBotInput = (moreLoaded) => {
    const count = moreLoaded ? 5 : 2;
    const total = count + 7;
    const chats = [];
    const botSessions = [];
    for (let i = 0; i < count; i++) {
      const cid = i === 0 ? 'main' : `c${i}`;
      const sid = `bc-${i}`;
      chats.push({
        id: cid, title: i === 0 ? 'Main' : `Chat ${i}`, kind: i === 0 ? 'main' : 'user',
        sessionId: sid, archived: false, updatedAt: NOW - i * 10_000,
      });
      botSessions.push(makeSession('a', sid, {
        origin: 'bot_main',
        phase: i === 1 ? 'running' : 'idle',
        updatedAt: NOW - i * 10_000,
      }));
    }
    return makeInput({
      bots: [makeBot('a', 'helper', {
        chats,
        chatPage: {
          open: { total, before: { at: NOW - count * 10_000, id: `c${count - 1}` } },
          archived: { total: 0, before: null },
          removed: [],
        },
      })],
      botSessions,
      projectsByHost: { a: [] },
    });
  };

  const page = openHome(harness, makeLargeBotInput(false), { reduceMotion: false, onReadMode: () => 'full' });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const tailKey = 'tail:bot:a/helper';
  const initialTail = lane.rows.byKey(tailKey);
  assert.ok(initialTail && initialTail.more);
  assert.equal(initialTail.lead, 2 * (66 + 8));

  // Grow visible chats from 2 to 5 while keeping remaining count (more=7) constant, so tail rowKey stays identical
  // except for total in allLabel; check lead updates without putting lead in rowKey.
  harness.resetStats();
  setPageInput(page, makeLargeBotInput(true));
  const updatedTail = lane.rows.byKey(tailKey);
  assert.ok(updatedTail && updatedTail.more);
  assert.equal(updatedTail.lead, 5 * (66 + 8));
  assert.equal(updatedTail.more.more, 7);

  const tailItem = all(page, 'ListItem').find(s => s.id?.[0] === 'row-' + tailKey);
  assert.ok(tailItem);
  assert.deepEqual(tailItem.transition[0].disappear, { y: -updatedTail.lead });

  // Collapse the Bot block: even after the tail row leaves lanes, tailEffect(oldRow) still uses the live 370 lead
  page.setMode('bot:a/helper', 'closed');
  textOn(page);
  assert.equal(lane.rows.byKey(tailKey), undefined);
  assert.deepEqual(page.tailEffect(initialTail).disappear, { y: -updatedTail.lead });
});

test('tail fold transition follows live lead when Bot dispatched work stays at tail while chats grow 3 to 5', () => {
  const harness = createHomeHarness();
  const makeSentTailInput = (chatCount) => {
    const chats = [];
    const botSessions = [];
    for (let i = 0; i < chatCount; i++) {
      const cid = i === 0 ? 'main' : `c${i}`;
      const sid = `bc-${i}`;
      chats.push({
        id: cid, title: i === 0 ? 'Main' : `Chat ${i}`, kind: i === 0 ? 'main' : 'user',
        sessionId: sid, archived: false, updatedAt: NOW - i * 10_000,
      });
      botSessions.push(makeSession('a', sid, {
        origin: 'bot_main', phase: 'running', updatedAt: NOW - i * 10_000,
      }));
    }
    for (let w = 0; w < 2; w++) {
      botSessions.push(makeSession('a', `work-${w}`, {
        origin: 'bot_work',
        projectPath: '/outside',
        projectName: 'Outside',
        phase: 'idle',
        bot: { botId: 'helper', role: 'work', visibility: 'bot_private' },
        updatedAt: NOW - 200_000 - w * 10_000,
      }));
    }
    return makeInput({
      bots: [makeBot('a', 'helper', { chats })],
      botSessions,
      projectsByHost: { a: [] },
    });
  };

  const page = openHome(harness, makeSentTailInput(3), { reduceMotion: false, onReadMode: () => 'full' });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const tailKey = 'sent:bot:a/helper';
  const initialTail = lane.rows.byKey(tailKey);
  assert.ok(initialTail && initialTail.sent);
  assert.equal(initialTail.lead, 3 * (66 + 8));

  setPageInput(page, makeSentTailInput(5));
  const updatedTail = lane.rows.byKey(tailKey);
  assert.ok(updatedTail && updatedTail.sent);
  assert.equal(updatedTail.lead, 5 * (66 + 8));
  assert.equal(page.rowKey(initialTail), page.rowKey(updatedTail), 'lead must not be included in rowKey');

  const tailItem = all(page, 'ListItem').find(s => s.id?.[0] === 'row-' + tailKey);
  assert.ok(tailItem);
  assert.deepEqual(tailItem.transition[0].disappear, { y: -updatedTail.lead });

  page.setMode('bot:a/helper', 'closed');
  textOn(page);
  assert.equal(lane.rows.byKey(tailKey), undefined);
  assert.deepEqual(page.tailEffect(initialTail).disappear, { y: -updatedTail.lead });
});

test('tail fold transition follows measured large-text row heights after a status change and collapse', () => {
  const harness = createHomeHarness();
  const makeLargeProjectInput = (waitingFirst) => makeInput({
    projectsByHost: { a: [makeProject('Code', '/code')] },
    sessions: Array.from({ length: 8 }, (_, i) => makeSession('a', `s${i}`, {
      title: `Session ${i}`,
      phase: i === 0 ? (waitingFirst ? 'needs_you' : 'running') : 'idle',
      pendingRequestCount: i === 0 && waitingFirst ? 1 : 0,
      updatedAt: NOW - i * 10_000,
    })),
  });

  const page = openHome(harness, makeLargeProjectInput(false), {
    reduceMotion: false, textSizeIndex: 4, onReadMode: () => 'full',
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const tailKey = 'tail:project:a//code';
  const initialTail = lane.rows.byKey(tailKey);
  assert.ok(initialTail && initialTail.more);
  assert.equal(initialTail.lead, 5 * (66 + 8));

  // Large text reports actual row height = 106vp via onSizeChange for every visible session row
  for (const col of all(page, 'Column')) {
    if (col.onSizeChange?.[0]) col.onSizeChange[0]({}, { height: 106 });
  }

  // Trigger a status change on s0 (running -> needs_you) so update() recomputes lead = 5 * (106 + 8) = 570
  setPageInput(page, makeLargeProjectInput(true));
  const updatedTail = lane.rows.byKey(tailKey);
  assert.ok(updatedTail);
  assert.equal(updatedTail.lead, 5 * (106 + 8));
  assert.equal(page.rowKey(initialTail), page.rowKey(updatedTail), 'lead must not be included in rowKey');

  const tailItem = all(page, 'ListItem').find(s => s.id?.[0] === 'row-' + tailKey);
  assert.ok(tailItem);
  assert.deepEqual(tailItem.transition[0].disappear, { y: -updatedTail.lead });

  // Collapse the project block and confirm the fold offset stays at the measured 570vp
  page.setMode('project:a//code', 'closed');
  textOn(page);
  assert.equal(lane.rows.byKey(tailKey), undefined);
  assert.deepEqual(page.tailEffect(initialTail).disappear, { y: -updatedTail.lead });
});

test('46-chat Bot expands from 5 to 46 and collapses back within frame budget without mutating HomeInput', () => {
  const harness = createHomeHarness();
  const chats = Array.from({ length: 46 }, (_, i) => ({
    id: i === 0 ? 'main' : 'c' + i,
    title: i === 0 ? 'Main' : 'Chat ' + i,
    kind: i === 0 ? 'main' : 'user',
    sessionId: 'bc-' + i,
    archived: false,
    createdAt: NOW - i * 1000,
    updatedAt: NOW - i * 1000,
  }));
  const botSessions = chats.map((c, i) => makeSession('a', c.sessionId, {
    origin: 'bot_main',
    phase: i < 10 ? 'running' : 'idle',
    unread: i === 10 || i === 11,
    updatedAt: c.updatedAt,
  }));
  const page = openHome(harness, makeInput({
    bots: [makeBot('a', 'helper', { chats })],
    botSessions,
    projectsByHost: { a: [] },
  }), { maxCount: 5, shortCount: 1 });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  // Heading + 5 visible chats + more tail = 7 rows
  assert.equal(lane.rows.totalCount(), 7);
  assert.equal(lane.rows.byKey('tail:bot:a/helper').more.more, 41);

  const t0 = performance.now();
  controls(page).find(c => c.label.includes('Show 41 more')).press();
  textOn(page);
  const expandMs = performance.now() - t0;
  // Heading + 46 chats + Show less tail = 48 rows
  assert.equal(lane.rows.totalCount(), 48);
  assert.equal(lane.rows.byKey('tail:bot:a/helper').more.all, true);
  assert.equal(lane.rows.byKey('tail:bot:a/helper').more.more, 0);

  const t1 = performance.now();
  controls(page).find(c => c.label.includes('Show less')).press();
  textOn(page);
  const collapseMs = performance.now() - t1;
  assert.equal(lane.rows.totalCount(), 7);
  assert.ok(expandMs < 200, 'expand took ' + expandMs.toFixed(1) + 'ms');
  assert.ok(collapseMs < 200, 'collapse took ' + collapseMs.toFixed(1) + 'ms');
});

test('project session drag sends one reorder matching home-reorder, zero during moveThrough, defers mid-drag updates, and clamps across groups', () => {
  const harness = createHomeHarness();
  const sessionReorders = [];
  const makeSessionsInput = (extra = {}) => makeInput({
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'activity' })] },
    sessions: [
      makeSession('a', 's1', { title: 'One', updatedAt: NOW }),
      makeSession('a', 's2', { title: 'Two', updatedAt: NOW - 1000 }),
      makeSession('a', 's3', { title: 'Three', updatedAt: NOW - 2000 }),
      makeSession('a', 's4', { title: 'Four', updatedAt: NOW - 3000 }),
    ],
    ...extra,
  });
  const page = openHome(harness, makeSessionsInput(), {
    onReorderSessions: (...args) => sessionReorders.push(args),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const onMove = harness.moveHandlers.get(lane.rows);
  const events = harness.moveEvents.get(lane.rows);
  assert.equal(typeof onMove, 'function');
  assert.ok(events);

  // Long press opens PopMenu; drag start dismisses PopMenu and starts activeDrag.
  const idx3 = lane.rows.indexOf(JSON.stringify(['project:a//code', 'a/s3']));
  const idx1 = lane.rows.indexOf(JSON.stringify(['project:a//code', 'a/s1']));
  events.onLongPress(idx3);
  assert.equal(page.menuOpen, true);
  assert.ok(page.commands.length > 0);
  events.onDragStart(idx3);
  assert.equal(page.menuOpen, false);

  // Mid-drag onMoveThrough sends ZERO requests.
  events.onMoveThrough(idx3, idx1);
  assert.equal(sessionReorders.length, 0);

  // Mid-drag live update is deferred and does NOT reload the list until drop.
  harness.resetStats();
  setPageInput(page, makeSessionsInput({
    sessions: [
      makeSession('a', 's1', { title: 'One', updatedAt: NOW }),
      makeSession('a', 's2', { title: 'Two', updatedAt: NOW - 1000 }),
      makeSession('a', 's3', { title: 'Three', updatedAt: NOW - 2000 }),
      makeSession('a', 's4', { title: 'Four', updatedAt: NOW - 3000 }),
      makeSession('a', 's5', { title: 'Five', updatedAt: NOW - 4000 }),
    ],
  }));
  assert.equal(harness.stats.reloaded, 0);
  assert.equal(sessionReorders.length, 0);

  // Drop s3 above s1 (index 0, even past project heading -> clamped to top of project).
  events.onDrop(0);
  onMove(idx3, 0);
  assert.equal(sessionReorders.length, 1);
  assert.deepEqual(sessionReorders[0], ['a', '/code', ['s3', 's1', 's2', 's4', 's5'], 'activity', []]);

  // Dropping back in place sends zero requests and reloads once to snap back.
  harness.resetStats();
  events.onDragStart(idx1);
  events.onDrop(idx1);
  onMove(idx1, idx1);
  assert.equal(sessionReorders.length, 1);
  assert.equal(harness.stats.reloaded, 1);

  // Interruption (lock / background / disconnect) mid-drag cancels and sends zero requests.
  events.onDragStart(idx3);
  page.dragBlocked = true;
  textOn(page);
  events.onDrop(idx1);
  onMove(idx3, idx1);
  assert.equal(sessionReorders.length, 1);
});

test('offline, old computer without sessionSort, and Bot main chat cannot drag; long press opens menu only', () => {
  const harness = createHomeHarness();
  const reorders = [];
  const chatReorders = [];
  const makeTestInput = (hostExtra, projExtra) => makeInput({
    hosts: [makeHost('a', hostExtra)],
    projectsByHost: { a: [makeProject('Code', '/code', projExtra)] },
    sessions: [
      makeSession('a', 's1', { updatedAt: NOW }),
      makeSession('a', 's2', { updatedAt: NOW - 1000 }),
    ],
    bots: [makeBot('a', 'helper', {
      chats: [
        { id: 'main', title: 'Main', kind: 'main', createdAt: 1, updatedAt: NOW, archived: false },
        { id: 'c2', title: 'C2', kind: 'user', createdAt: 2, updatedAt: NOW - 1000, archived: false },
        { id: 'c3', title: 'C3', kind: 'user', createdAt: 3, updatedAt: NOW - 2000, archived: false },
      ],
    })],
  });

  // Old computer without sessionSort: sessions not draggable (still have LongPressGesture for menu), Bot non-main chats draggable, main chat not draggable.
  const page = openHome(harness, makeTestInput({}, {}), {
    onReorderSessions: (...a) => reorders.push(a),
    onReorderBotChats: (...a) => chatReorders.push(a),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const s1Row = lane.rows.byKey(JSON.stringify(['project:a//code', 'a/s1']));
  const mainRow = lane.rows.byKey(JSON.stringify(['bot:a/helper', 'main']));
  const c2Row = lane.rows.byKey(JSON.stringify(['bot:a/helper', 'c2']));
  const c3Row = lane.rows.byKey(JSON.stringify(['bot:a/helper', 'c3']));
  assert.equal(s1Row.draggable, false);
  assert.equal(mainRow.draggable, false);
  assert.equal(c2Row.draggable, true);
  assert.equal(c3Row.draggable, true);

  // Attempting to drag main chat or drop c3 above main chat: main stays first.
  const onMove = harness.moveHandlers.get(lane.rows);
  const mainIdx = lane.rows.indexOf(mainRow.key);
  const c3Idx = lane.rows.indexOf(c3Row.key);
  onMove(mainIdx, c3Idx);
  assert.equal(chatReorders.length, 0);
  // Drag c3 above main -> clamps to first slot after main (target c2).
  onMove(c3Idx, mainIdx);
  assert.equal(chatReorders.length, 1);
  assert.deepEqual(chatReorders[0], ['a', 'helper', { ids: ['main', 'c3', 'c2'], newest: 3 }]);

  // Offline computer with sessionSort: sessions NOT draggable, long press opens menu only.
  setPageInput(page, makeTestInput({ connection: 'offline', signal: 'offline' }, { sessionSort: 'activity' }));
  assert.equal(lane.rows.byKey(s1Row.key).draggable, false);
  const s1Ctrl = controls(page).find(c => c.label.includes('s1'));
  assert.equal(typeof s1Ctrl.hold, 'function');
  assert.equal(reorders.length, 0);
});

test('custom project order includes Bot work batches by botWorkGroupKey and does not re-sort by activity', () => {
  const work = (id, phase) => makeSession('a', id, {
    origin: 'bot_work',
    bot: { botId: 'helper', role: 'work' },
    phase,
    updatedAt: NOW - 1000,
  });
  const view = model.homeView(makeInput({
    bots: [makeBot('a', 'helper')],
    shownBotIds: ['a/helper'],
    projectsByHost: {
      a: [makeProject('Code', '/code', {
        sessionSort: 'custom',
        sessionOrder: ['idle-1', 'bot-work:helper:/code', 'busy-1'],
      })],
    },
    sessions: [
      makeSession('a', 'busy-1', { phase: 'needs_you', pendingRequestCount: 2, updatedAt: NOW }),
      makeSession('a', 'idle-1', { phase: 'idle', updatedAt: NOW - 9000 }),
    ],
    botSessions: [work('w1', 'running'), work('w2', 'idle')],
  }));
  const folder = view.sections[0].blocks.find(b => b.kind === 'project');
  assert.deepEqual(folder.lines.map(l => l.orderId), ['idle-1', 'bot-work:helper:/code', 'busy-1']);
  // retainHomeOrder must not disturb manual order
  model.retainHomeOrder(folder, ['a/busy-1', 'a/idle-1']);
  assert.deepEqual(folder.lines.map(l => l.orderId), ['idle-1', 'bot-work:helper:/code', 'busy-1']);
});


test('dropping on tail, heading, gap, or blank space saves clamped order; only background/lock/disconnect/disappear cancels', () => {
  const makeProjectInput = () => makeInput({
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ['s1', 's2', 's3', 's4', 's5', 's6', 's7'] })] },
    sessions: [1, 2, 3, 4, 5, 6, 7].map(i => makeSession('a', 's' + i, { updatedAt: NOW - i * 1000 })),
  });
  const h = createHomeHarness();
  const calls = [];
  const page = openHome(h, makeProjectInput(), { onReorderSessions: (...a) => calls.push(a) });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const onMove = h.moveHandlers.get(lane.rows);
  const events = h.moveEvents.get(lane.rows);
  const s1Idx = lane.rows.indexOf(JSON.stringify(['project:a//code', 'a/s1']));
  const s3Idx = lane.rows.indexOf(JSON.stringify(['project:a//code', 'a/s3']));
  const headingIdx = lane.rows.indexOf('project:a//code');
  const tailIdx = lane.rows.indexOf('tail:project:a//code');
  assert.ok(headingIdx >= 0 && tailIdx > s3Idx);

  // Drop s1 on Show X more tail -> saves clamped to end of visible sessions
  events.onDragStart(s1Idx);
  events.onMoveThrough(s1Idx, tailIdx);
  events.onDrop(tailIdx);
  onMove(s1Idx, tailIdx);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][2], ['s2', 's3', 's4', 's5', 's1', 's6', 's7']);

  // Drop s3 on heading -> saves clamped to top
  events.onDragStart(s3Idx);
  events.onMoveThrough(s3Idx, headingIdx);
  events.onDrop(headingIdx);
  onMove(s3Idx, headingIdx);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1][2], ['s3', 's1', 's2', 's4', 's5', 's6', 's7']);

  // Drop s1 into blank space past end of list -> saves clamped to end
  events.onDragStart(s1Idx);
  events.onMoveThrough(s1Idx, 99);
  events.onDrop(99);
  onMove(s1Idx, 99);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2][2], ['s2', 's3', 's4', 's5', 's1', 's6', 's7']);

  // Drag interrupted by lock/background (dragBlocked) cancels with 0 extra requests
  events.onDragStart(s1Idx);
  page.dragBlocked = true;
  page.onDragBlockedChange();
  onMove(s1Idx, s3Idx);
  assert.equal(calls.length, 3);
});

test('first Bot chat drag uses the full screen order as base so unrelated chats never re-sort', () => {
  const chats = [
    { id: 'main', title: 'Main', kind: 'main', sessionId: 'bm', archived: false, updatedAt: NOW, createdAt: NOW },
    { id: 'c_wait', title: 'Wait', kind: 'user', sessionId: 'bw', archived: false, updatedAt: NOW - 500_000, createdAt: NOW - 500_000 },
    { id: 'c_run', title: 'Run', kind: 'user', sessionId: 'br', archived: false, updatedAt: NOW - 400_000, createdAt: NOW - 400_000 },
    { id: 'c_new', title: 'New', kind: 'user', sessionId: 'bn', archived: false, updatedAt: NOW - 10_000, createdAt: NOW - 10_000 },
    { id: 'c_old', title: 'Old', kind: 'user', sessionId: 'bo', archived: false, updatedAt: NOW - 900_000, createdAt: NOW - 900_000 },
  ];
  const botSessions = [
    makeSession('a', 'bm', { origin: 'bot_main', updatedAt: NOW }),
    makeSession('a', 'bw', { origin: 'bot_main', phase: 'needs_you', pendingRequestCount: 1, updatedAt: NOW - 500_000 }),
    makeSession('a', 'br', { origin: 'bot_main', phase: 'running', updatedAt: NOW - 400_000 }),
    makeSession('a', 'bn', { origin: 'bot_main', phase: 'idle', updatedAt: NOW - 10_000 }),
    makeSession('a', 'bo', { origin: 'bot_main', phase: 'idle', updatedAt: NOW - 900_000 }),
  ];
  const baseInput = makeInput({
    bots: [makeBot('a', 'helper', { chats })],
    botSessions,
    projectsByHost: { a: [] },
  });
  const h = createHomeHarness();
  const saved = [];
  const page = openHome(h, baseInput, { onReorderBotChats: (...a) => saved.push(a) });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  // Screen order before drag: [main, c_wait, c_run, c_new, c_old]
  const orderBefore = Array.from({ length: lane.rows.totalCount() }, (_, i) => lane.rows.getData(i))
    .filter(r => r.line).map(r => r.line.key);
  assert.deepEqual(orderBefore, ['main', 'c_wait', 'c_run', 'c_new', 'c_old']);

  // Drag c_old to c_run's position
  const from = lane.rows.indexOf(JSON.stringify(['bot:a/helper', 'c_old']));
  const to = lane.rows.indexOf(JSON.stringify(['bot:a/helper', 'c_run']));
  h.moveEvents.get(lane.rows).onDragStart(from);
  h.moveHandlers.get(lane.rows)(from, to);
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0][2].ids, ['main', 'c_wait', 'c_old', 'c_run', 'c_new']);

  // Apply the saved order back into homeView: c_wait, c_run, c_new stay put (never re-sorted by time)
  const afterView = model.homeView({ ...baseInput, botChatOrders: { 'a/helper': saved[0][2] } });
  assert.deepEqual(
    afterView.sections[0].blocks[0].lines.map(l => l.key),
    ['main', 'c_wait', 'c_old', 'c_run', 'c_new'],
  );
});

test('heading drag collapses body rows via exact onDataDelete with same-frame scroll compensation and short-list guard', () => {
  const botA = makeBot('a', 'alpha', { name: 'Alpha' });
  const botB = makeBot('a', 'beta', { name: 'Beta' });
  const h = createHomeHarness();
  const reordered = [];
  const page = openHome(h, makeInput({ bots: [botA, botB], projectsByHost: { a: [] } }), {
    onReorderBot: (...a) => reordered.push(a),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const events = h.moveEvents.get(lane.rows);
  const onMove = h.moveHandlers.get(lane.rows);

  // Case 1: scrolled far enough down (yOffset = 300) -> full compensation, 0 reloads, immediate commit works
  page.list.yOffset = 300;
  page.list.scrollTos = [];
  const betaIdx = lane.rows.indexOf('bot:a/beta');
  assert.equal(betaIdx, 3); // [heading A, chat A1, chat A2, heading B, chat B1, chat B2]
  h.resetStats();
  events.onDragStart(betaIdx);
  assert.equal(h.stats.reloaded, 0, 'heading collapse must use exact onDataDelete, never onDataReloaded');
  assert.equal(h.stats.deleted.length, 4);
  assert.equal(lane.rows.totalCount(), 2); // Only the two Bot headings remain
  assert.equal(page.list.scrollTos.length, 1);
  assert.equal(page.list.scrollTos[0], 300 - 2 * (66 + 8));
  onMove(1, 0);
  assert.equal(reordered.length, 1);
  assert.equal(lane.rows.totalCount(), 6); // Expanded rows restored without mutating modes

  // Case 2: near top (yOffset = 20 < removedAbove = 148) -> clamps scroll to 0 and guards spurious 1st shift
  page.list.yOffset = 20;
  page.list.scrollTos = [];
  events.onDragStart(lane.rows.indexOf('bot:a/beta'));
  assert.deepEqual(page.list.scrollTos, [0]);
  // Single spurious moveThrough without moving further is guarded
  events.onMoveThrough(1, 0);
  onMove(1, 0);
  assert.equal(reordered.length, 1);
  // Deliberate further movement past guard commits
  page.list.yOffset = 20;
  events.onDragStart(lane.rows.indexOf('bot:a/beta'));
  events.onMoveThrough(1, 0);
  events.onMoveThrough(0, 1);
  events.onMoveThrough(1, 0);
  onMove(1, 0);
  assert.equal(reordered.length, 2);
});

test('mid-drag archival of the row above the drop slot walks upward to the next live row and still saves', () => {
  // Project sessions: [s1, s2, s3, s4]; drag s4 below s2 while s2 gets archived mid-drag -> saves [s1, s4, s3]
  const h = createHomeHarness();
  const savedSessions = [];
  const makeSessInput = (ids) => makeInput({
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ids })] },
    sessions: ids.map((id, i) => makeSession('a', id, { updatedAt: NOW - i * 1000 })),
  });
  const page = openHome(h, makeSessInput(['s1', 's2', 's3', 's4']), {
    onReorderSessions: (...a) => savedSessions.push(a),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const s4Idx = lane.rows.indexOf(JSON.stringify(['project:a//code', 'a/s4']));
  const s3Idx = lane.rows.indexOf(JSON.stringify(['project:a//code', 'a/s3']));
  h.moveEvents.get(lane.rows).onDragStart(s4Idx);
  // s2 is archived mid-drag while update is deferred
  setPageInput(page, makeSessInput(['s1', 's3', 's4']));
  // Drop s4 into s3's slot (right below s2 in pre-drag list) -> walks up past vanished s2 to s1!
  h.moveHandlers.get(lane.rows)(s4Idx, s3Idx);
  assert.equal(savedSessions.length, 1);
  assert.deepEqual(savedSessions[0][2], ['s1', 's4', 's3']);

  // Bot chats: [main, c1, c2, c3, c4]; drag c4 below c2 while c2 gets archived mid-drag -> saves [main, c1, c4, c3]
  const savedChats = [];
  const makeChatInput = (ids) => makeInput({
    projectsByHost: { a: [] },
    bots: [makeBot('a', 'helper', {
      chats: [
        { id: 'main', title: 'Main', kind: 'main', archived: false, updatedAt: NOW, createdAt: NOW },
        ...ids.map((id, i) => ({ id, title: id, kind: 'user', archived: false, updatedAt: NOW - (i + 1) * 1000, createdAt: NOW - (i + 1) * 1000 })),
      ],
    })],
  });
  const h2 = createHomeHarness();
  const page2 = openHome(h2, makeChatInput(['c1', 'c2', 'c3', 'c4']), {
    onReorderBotChats: (...a) => savedChats.push(a),
  });
  textOn(page2);
  const lane2 = page2.lanes.find(l => l.section.key === 'host:a');
  const c4Idx = lane2.rows.indexOf(JSON.stringify(['bot:a/helper', 'c4']));
  const c3Idx = lane2.rows.indexOf(JSON.stringify(['bot:a/helper', 'c3']));
  h2.moveEvents.get(lane2.rows).onDragStart(c4Idx);
  setPageInput(page2, makeChatInput(['c1', 'c3', 'c4']));
  h2.moveHandlers.get(lane2.rows)(c4Idx, c3Idx);
  assert.equal(savedChats.length, 1);
  assert.deepEqual(savedChats[0][2].ids, ['main', 'c1', 'c4', 'c3']);
});


test('releasing over top bar or bottom tab bar (onDrop without onMove) commits at lastMoveTo; cancel blocks it', async () => {
  const h = createHomeHarness();
  const calls = [];
  const makeSessInput = () => makeInput({
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ['s1', 's2', 's3'] })] },
    sessions: [1, 2, 3].map(i => makeSession('a', 's' + i, { updatedAt: NOW - i * 1000 })),
  });
  const page = openHome(h, makeSessInput(), { onReorderSessions: (...a) => calls.push(a) });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const events = h.moveEvents.get(lane.rows);
  const s1Idx = lane.rows.indexOf(JSON.stringify(['project:a//code', 'a/s1']));
  const s3Idx = lane.rows.indexOf(JSON.stringify(['project:a//code', 'a/s3']));

  // Finger drags to bottom (s3Idx), then lifts over bottom tab bar: only onDrop(-1) fires, no onMove
  events.onDragStart(s1Idx);
  events.onMoveThrough(s1Idx, s3Idx);
  events.onDrop(-1);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][2], ['s2', 's3', 's1']);

  // If cancelled by leaving Home (aboutToDisappear) after onDrop, fallback does not commit
  events.onDragStart(s1Idx);
  events.onMoveThrough(s1Idx, s3Idx);
  events.onDrop(-1);
  page.aboutToDisappear();
  await Promise.resolve();
  assert.equal(calls.length, 1);
});

test('heading drag drop restores scroll so the freshly dropped heading stays on screen when groups above re-expand', () => {
  const mkBot = (id, name) => makeBot('a', id, {
    name,
    chats: [
      { id: 'm', title: 'Main', kind: 'main', archived: false, updatedAt: NOW },
      { id: 'c2', title: 'C2', kind: 'user', archived: false, updatedAt: NOW - 1000 },
      { id: 'c3', title: 'C3', kind: 'user', archived: false, updatedAt: NOW - 2000 },
      { id: 'c4', title: 'C4', kind: 'user', archived: false, updatedAt: NOW - 3000 },
    ],
  });
  const botA = mkBot('a1', 'A');
  const botB = mkBot('b1', 'B');
  const botC = mkBot('c1', 'C');
  const h = createHomeHarness();
  const reordered = [];
  const page = openHome(h, makeInput({ bots: [botA, botB, botC], projectsByHost: { a: [] } }), {
    onReorderBot: (...a) => reordered.push(a),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const events = h.moveEvents.get(lane.rows);
  const onMove = h.moveHandlers.get(lane.rows);

  // Start dragging Bot C from below Bot A (4 chats) + Bot B (4 chats)
  page.list.yOffset = 700;
  page.list.scrollTos = [];
  const cIdx = lane.rows.indexOf('bot:a/c1');
  events.onDragStart(cIdx);
  // 8 chats collapsed above Bot C -> scroll compensated by 8 * 74 = 592 -> 108
  assert.equal(page.list.scrollTos[0], 700 - 8 * (66 + 8) - 2 * 52);

  // Drop Bot C between Bot A and Bot B (collapsed index 2 -> 1)
  page.list.scrollTos = [];
  onMove(2, 1);
  assert.equal(reordered.length, 1);
  // Immediately after restore, scrollTo is called so Bot C stays on screen; then when reordered
  // input [botA, botC, botB] arrives, pendingDropRestore scrolls Bot C to keep the exact screen Y!
  assert.ok(page.list.scrollTos.length >= 1);
  page.list.scrollTos = [];
  setPageInput(page, makeInput({ bots: [botA, botC, botB], projectsByHost: { a: [] } }));
  assert.equal(page.list.scrollTos.length, 1);
  // Bot A (44 heading + 4*74 chats = 340) is above Bot C -> scrollTo keeps Bot C on screen at screenY
  assert.ok(page.list.scrollTos[0] > 200);
});
