import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponents, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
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
    moved: [],
    onMoveCalls: 0,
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
        onDataMove(from, to) { stats.moved.push([from, to]); state.dirtyAll = true; },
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
        stats.onMoveCalls++;
        moveHandlers.set(rows, handler);
        if (events) moveEvents.set(rows, events);
      },
    };
  }

  const scope = {
    ...baseParts, ...cards, ...model, ...words, ...listWords, ...botV2, personalAgentCopy, vibrator: { startVibration: async () => {} },
    YuyuHomeCard: (props) => cards.YuyuHomeCard({
      onTap: () => {}, onTag: () => {}, onToggle: () => {}, onLongPress: () => {}, childrenContent: undefined,
      onReorderHold: () => {}, onReorderHoldEnd: () => {}, onReorderStart: () => {},
      onReorderMove: () => {}, onReorderEnd: () => {}, onReorderCancel: () => {},
      ...props,
    }),
    YuyuHomeHeading: (props) => cards.YuyuHomeHeading({
      onTap: () => {}, onAdd: () => {}, onRecord: () => {}, onReadMoved: () => {}, onLongPress: () => {},
      onReorderHold: () => {}, onReorderHoldEnd: () => {}, onReorderStart: () => {},
      onReorderMove: () => {}, onReorderEnd: () => {}, onReorderCancel: () => {},
      ...props,
    }),
    PopEntry: {
      row: (name, icon, action) => {
        const entry = { name, icon, action, isDangerous: false, dangerous() { entry.isDangerous = true; return entry; } };
        return entry;
      },
    },
    ListScroller: class {
      constructor() { this.yOffset = 0; this.scrollTos = []; this.scrollBys = []; }
      currentOffset() { return { yOffset: this.yOffset }; }
      closeAllSwipeActions() {}
      scrollToItemInGroup() {}
      scrollBy(_dx, dy) { this.yOffset = Math.max(0, this.yOffset + dy); this.scrollBys.push(dy); }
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
    stats.moved = [];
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
    snapshot() { return this.rows.slice(); }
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
      c.hold({ fingerList: [{ globalY: 120, localY: 20 }] });
      menus.push({
        label: c.label,
        open: page.menuOpen,
        items: page.commands.map(cmd => ({ name: cmd.name, dangerous: Boolean(cmd.isDangerous) })),
      });
      page.menuOpen = false;
      page.commands = [];
      if ('suppressedTapKey' in page) page.suppressedTapKey = '';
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


function attachLiveGeometry(page, listTop = 100, listHeight = 600) {
  const layout = () => {
    const map = new Map();
    let y = listTop - (page.list?.yOffset ?? 0);
    for (const lane of page.lanes) {
      if (lane.heading) {
        const hh = lane.heading.kind === 'host' ? 50 : 44;
        map.set('section-' + lane.section.key, {
          size: { width: 360, height: hh },
          windowOffset: { x: 0, y: Math.max(listTop, y) },
        });
        y += hh;
      }
      for (let i = 0; i < lane.rows.totalCount(); i++) {
        const row = lane.rows.getData(i);
        const h = page.rowHeightEstimate(row);
        map.set('row-' + row.key, { size: { width: 360, height: h }, windowOffset: { x: 0, y } });
        y += h;
      }
    }
    return map;
  };
  page.getUIContext = () => ({
    px2vp: n => n,
    animateTo: (_opts, fn) => fn(),
    getComponentUtils: () => ({
      getRectangleById: (id) => {
        if (id === 'home-stage') return { size: { width: 360, height: 800 }, windowOffset: { x: 0, y: 0 } };
        if (id === 'home-list') return { size: { width: 360, height: listHeight }, windowOffset: { x: 0, y: listTop } };
        return layout().get(id) ?? { size: { width: 360, height: 66 }, windowOffset: { x: 0, y: listTop } };
      },
    }),
  });
  return layout;
}

const finger = (globalY, localY = 20) => ({ fingerList: [{ globalY, localY }] });

function findDragControl(page, predicate) {
  const ctrl = controls(page).find(predicate);
  assert.ok(ctrl, 'expected control to exist');
  assert.ok(ctrl.drag, 'expected draggable row to bind GestureGroup(Sequence, LongPress, Pan)');
  assert.equal(ctrl.drag.mode, 'GestureMode.Sequence');
  assert.deepEqual(ctrl.drag.longPressArgs, { repeat: false, duration: 400 });
  assert.deepEqual(ctrl.drag.panArgs, { fingers: 1, distance: 5 });
  return ctrl;
}

test('Home never binds LazyForEach.onMove inside ListItemGroup; custom GestureGroup drives drilldown drag and recovery', () => {
  const makeDrillInput = ({ missing = [], betaTitle = 'Beta', swapped = false } = {}) => {
    const alpha = makeProject('Alpha', '/alpha', { movable: true, order: swapped ? 1 : 0 });
    const beta = makeProject(betaTitle, '/beta', { movable: true, order: swapped ? 0 : 1 });
    return makeInput({
      style: 'drilldown',
      sort: 'custom',
      showEmpty: true,
      readings: [{ hostId: 'a', phase: 'ready', missing, mutedSessions: [], noForkAgents: [] }],
      projectsByHost: { a: swapped ? [beta, alpha] : [alpha, beta] },
    });
  };

  // 1a) slight wiggle without crossing neighbor midpoint -> 0 saves, 0 reloads
  {
    const harness = createHomeHarness();
    const reorders = [];
    const page = openHome(harness, makeDrillInput(), { onReorder: change => reorders.push(change) });
    attachLiveGeometry(page);
    textOn(page);
    assert.equal(harness.stats.onMoveCalls, 0, 'LazyForEach.onMove must not be used inside ListItemGroup');
    const alphaCtrl = findDragControl(page, c => c.label.includes('Alpha'));
    const startY = page.getUIContext().getComponentUtils().getRectangleById('row-project:a//alpha').windowOffset.y + 20;
    harness.resetStats();
    alphaCtrl.drag.onAction(finger(startY));
    assert.equal(page.menuOpen, true);
    alphaCtrl.drag.start(finger(startY + 5));
    assert.equal(page.menuOpen, false);
    alphaCtrl.drag.update(finger(startY + 4)); // gentle wiggle
    alphaCtrl.drag.end(finger(startY + 4));
    assert.deepEqual(reorders, []);
    setPageInput(page, makeDrillInput());
    assert.equal(harness.stats.reloaded, 0);
  }

  // 1b) host missing projects.move -> project heading is NOT draggable (no GestureGroup), long-press menu still opens
  {
    const harness = createHomeHarness();
    const reorders = [];
    const page = openHome(harness, makeDrillInput({ missing: ['projects.move'] }), {
      onReorder: change => reorders.push(change),
    });
    attachLiveGeometry(page);
    textOn(page);
    const alphaCtrl = controls(page).find(c => c.label.includes('Alpha'));
    assert.equal(alphaCtrl.drag, undefined);
    assert.equal(typeof alphaCtrl.hold, 'function');
    alphaCtrl.hold();
    assert.equal(page.menuOpen, true);
    assert.equal(page.liftingKey, '');
    assert.deepEqual(reorders, []);
  }

  // 1c) drag Alpha past Beta via real GestureGroup -> succeeds, and save failure recovery reloads once then zero
  {
    const harness = createHomeHarness();
    const reorders = [];
    const page = openHome(harness, makeDrillInput(), { onReorder: change => reorders.push(change) });
    attachLiveGeometry(page);
    textOn(page);
    const lane = page.lanes.find(l => l.section.key === 'host:a');
    const alphaCtrl = findDragControl(page, c => c.label.includes('Alpha'));
    const rectA = page.getUIContext().getComponentUtils().getRectangleById('row-project:a//alpha');
    const rectB = page.getUIContext().getComponentUtils().getRectangleById('row-project:a//beta');
    const startY = rectA.windowOffset.y + 20;
    const dropY = rectB.windowOffset.y + rectB.size.height;

    harness.resetStats();
    alphaCtrl.drag.onAction(finger(startY));
    alphaCtrl.drag.start(finger(startY + 6));
    alphaCtrl.drag.update(finger(dropY));
    assert.ok(harness.stats.moved.length >= 1, 'visual swap must emit onDataMove');
    assert.equal(reorders.length, 0, 'zero requests during drag');
    alphaCtrl.drag.end(finger(dropY));
    assert.equal(reorders.length, 1);
    assert.equal(reorders[0].kind, 'host_move');

    // Save failure (unchanged input tick++) reloads once to snap back, then zero
    harness.resetStats();
    setPageInput(page, makeDrillInput());
    assert.equal(harness.stats.reloaded, 1);
    harness.resetStats();
    setPageInput(page, makeDrillInput());
    assert.equal(harness.stats.reloaded, 0);

    // Drag succeeds and swapped snapshot arrives -> reloads once for new order, then zero
    const alphaCtrl2 = findDragControl(page, c => c.label.includes('Alpha'));
    harness.resetStats();
    alphaCtrl2.drag.onAction(finger(startY));
    alphaCtrl2.drag.start(finger(startY + 6));
    alphaCtrl2.drag.update(finger(dropY));
    alphaCtrl2.drag.end(finger(dropY));
    assert.equal(reorders.length, 2);
    harness.resetStats();
    setPageInput(page, makeDrillInput({ swapped: true }));
    assert.equal(harness.stats.reloaded, 1);
    assert.deepEqual(
      Array.from({ length: lane.rows.totalCount() }, (_, i) => lane.rows.getData(i).heading?.title),
      ['Beta', 'Alpha'],
    );
    harness.resetStats();
    setPageInput(page, makeDrillInput({ swapped: true }));
    assert.equal(harness.stats.reloaded, 0);
  }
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

test('real gesture on project sessions: hold opens menu, pan drags and commits once, deferring mid-drag updates and clamping to group', () => {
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
  attachLiveGeometry(page);
  textOn(page);
  assert.equal(harness.stats.onMoveCalls, 0);

  // 1) Long-press 400ms and release WITHOUT moving (including Sequence onCancel): menu stays open, 0 requests
  const s3Ctrl = findDragControl(page, c => c.label.includes('Three'));
  const rect3 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//code', 'a/s3']));
  const startY = rect3.windowOffset.y + 20;
  s3Ctrl.drag.onAction(finger(startY));
  assert.equal(page.menuOpen, true);
  assert.equal(page.liftingKey, JSON.stringify(['project:a//code', 'a/s3']));
  assert.ok(page.commands.some(c => c.name === 'Move up'));
  assert.ok(page.commands.some(c => c.name === 'Move down'));
  s3Ctrl.drag.onActionEnd();
  s3Ctrl.drag.groupCancel(); // ArkUI Sequence fires onCancel when Pan never started
  assert.equal(page.menuOpen, true, 'menu must stay open after hold-without-pan');
  assert.equal(page.liftingKey, '');
  assert.equal(sessionReorders.length, 0);

  // 2) Long-press + pan up past project heading (clamped to top) + mid-drag update deferred + lift commits once
  s3Ctrl.drag.onAction(finger(startY));
  assert.equal(page.menuOpen, true);
  s3Ctrl.drag.start(finger(startY - 6));
  assert.equal(page.menuOpen, false, 'pan start must dismiss menu');
  assert.equal(page.draggingKey, JSON.stringify(['project:a//code', 'a/s3']));

  // Drag straight above top bar / heading (y=10) -> multi-slot jump to top of project, 0 requests yet
  s3Ctrl.drag.update(finger(10));
  assert.equal(sessionReorders.length, 0);
  assert.ok(page.dragTranslateY < 0);

  // Mid-drag live update is deferred and does NOT reload list until drop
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

  // Normal lift commits once with clamped top position and includes deferred s5
  s3Ctrl.drag.end(finger(10));
  assert.equal(sessionReorders.length, 1);
  assert.deepEqual(sessionReorders[0], ['a', '/code', ['s3', 's1', 's2', 's4', 's5'], 'activity', []]);
  assert.equal(page.draggingKey, '');
  assert.equal(page.dragTranslateY, 0);
});

test('mid-drag cancel, focus loss (APP_INACTIVE_PRIVACY_KEY), lock, disconnect, and leaving page abort with zero requests', () => {
  const makeSessionsInput = (conn = 'direct') => makeInput({
    hosts: [makeHost('a', { connection: conn, signal: conn === 'offline' ? 'offline' : 'connected' })],
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ['s1', 's2', 's3'] })] },
    sessions: [
      makeSession('a', 's1', { title: 'One', updatedAt: NOW }),
      makeSession('a', 's2', { title: 'Two', updatedAt: NOW - 1000 }),
      makeSession('a', 's3', { title: 'Three', updatedAt: NOW - 2000 }),
    ],
  });
  for (const kind of ['panCancel', 'groupCancel', 'inactive', 'locked', 'disconnect', 'disappear']) {
    const h = createHomeHarness();
    const calls = [];
    const page = openHome(h, makeSessionsInput(), { onReorderSessions: (...a) => calls.push(a) });
    attachLiveGeometry(page);
    textOn(page);
    const ctrl = findDragControl(page, c => c.label.includes('Three'));
    const rect3 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//code', 'a/s3']));
    const startY = rect3.windowOffset.y + 20;
    ctrl.drag.onAction(finger(startY));
    ctrl.drag.start(finger(startY - 6));
    ctrl.drag.update(finger(10)); // visually swapped to top
    if (kind === 'panCancel') ctrl.drag.cancel();
    else if (kind === 'groupCancel') ctrl.drag.groupCancel();
    else if (kind === 'inactive') { page.appInactive = true; page.onDragBlockedChange(); }
    else if (kind === 'locked') { page.dragBlocked = true; page.onDragBlockedChange(); }
    else if (kind === 'disconnect') setPageInput(page, makeSessionsInput('offline'));
    else if (kind === 'disappear') page.aboutToDisappear();
    // Even if a stale onActionEnd arrives afterwards, nothing is saved
    ctrl.drag.end(finger(10));
    assert.equal(calls.length, 0, kind + ' must send zero requests');
    assert.equal(page.draggingKey, '', kind + ' must clear draggingKey');
    assert.equal(page.dragTranslateY, 0, kind + ' must reset translateY');
    assert.equal(page.autoScrollTimer, -1, kind + ' must stop auto-scroll');
  }
});

test('at scroll 0 with first Bot expanded, dragging second Bot above first saves once and gentle wiggle saves zero', () => {
  const botA = makeBot('a', 'alpha', { name: 'Alpha' });
  const botB = makeBot('a', 'beta', { name: 'Beta' });
  const h = createHomeHarness();
  const reordered = [];
  const page = openHome(h, makeInput({ bots: [botA, botB], projectsByHost: { a: [] } }), {
    onReorderBot: (...a) => reordered.push(a),
  });
  attachLiveGeometry(page);
  textOn(page);
  page.list.yOffset = 0;
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  assert.equal(lane.rows.totalCount(), 6); // [headA, A1, A2, headB, B1, B2]

  // 1) Gentle wiggle on Beta (+4vp) and release -> 0 requests, Beta chats restored
  const betaCtrl = findDragControl(page, c => c.label.includes('Beta'));
  const rectB = page.getUIContext().getComponentUtils().getRectangleById('row-bot:a/beta');
  const startY = rectB.windowOffset.y + 20;
  betaCtrl.drag.onAction(finger(startY));
  betaCtrl.drag.start(finger(startY - 4));
  // Only Beta's own 2 chats collapsed below it; Alpha's 2 chats STAY expanded above it!
  assert.equal(lane.rows.totalCount(), 4); // [headA, A1, A2, headB]
  assert.equal(lane.rows.indexOf('bot:a/beta'), 3, 'Beta must stay at index 3 without shifting');
  betaCtrl.drag.end(finger(startY - 4));
  assert.equal(reordered.length, 0);
  assert.equal(lane.rows.totalCount(), 6, 'Beta chats restored after wiggle');

  // 2) Scroll still at 0: drag Beta up above Alpha heading -> saves ONCE
  const betaCtrl2 = findDragControl(page, c => c.label.includes('Beta'));
  const rectA = page.getUIContext().getComponentUtils().getRectangleById('row-bot:a/alpha');
  betaCtrl2.drag.onAction(finger(startY));
  betaCtrl2.drag.start(finger(startY - 6));
  betaCtrl2.drag.update(finger(rectA.windowOffset.y + 5));
  assert.equal(lane.rows.indexOf('bot:a/beta'), 0, 'Beta visually moved above Alpha');
  betaCtrl2.drag.end(finger(rectA.windowOffset.y + 5));
  assert.equal(reordered.length, 1);
  assert.deepEqual(reordered[0], ['a', 'a/beta', 'a/alpha', ['a/alpha', 'a/beta']]);
  assert.equal(lane.rows.totalCount(), 6, 'Beta chats restored after drop');
});

test('non-draggable rows (main chat, personal Bot, recent project heading, tail, offline, old host) never lift and still open menu', () => {
  const harness = createHomeHarness();
  const reorders = [];
  const chatReorders = [];
  const makeTestInput = (hostExtra, projExtra, sort = 'recent') => makeInput({
    hosts: [makeHost('a', { personalAgentSupported: true, ...hostExtra })],
    readings: [{ hostId: 'a', phase: 'ready', personalBotId: 'personal', mutedSessions: [], noForkAgents: [] }],
    sort,
    projectsByHost: {
      a: [
        makeProject('Code', '/code', { movable: true, ...projExtra }),
        makeProject('Docs', '/docs', { movable: true, ...projExtra }),
      ],
    },
    sessions: [1, 2, 3, 4, 5, 6, 7].map(i => makeSession('a', 's' + i, { updatedAt: NOW - i * 1000 })),
    bots: [
      makeBot('a', 'personal', { name: 'Personal' }),
      makeBot('a', 'helper', {
        name: 'Helper',
        chats: [
          { id: 'main', title: 'Main', kind: 'main', createdAt: 1, updatedAt: NOW, archived: false },
          { id: 'c2', title: 'C2', kind: 'user', createdAt: 2, updatedAt: NOW - 1000, archived: false },
          { id: 'c3', title: 'C3', kind: 'user', createdAt: 3, updatedAt: NOW - 2000, archived: false },
        ],
      }),
    ],
  });

  // Old computer (no sessionSort) + recent project sort: sessions, project headings, main chat, personal Bot, tail are non-draggable
  const page = openHome(harness, makeTestInput({}, {}), {
    onReorderSessions: (...a) => reorders.push(a),
    onReorderBotChats: (...a) => chatReorders.push(a),
  });
  attachLiveGeometry(page);
  textOn(page);
  const ctrls = controls(page);
  const s1Ctrl = ctrls.find(c => c.label.includes('s1'));
  const codeHeadingCtrl = ctrls.find(c => c.label.includes('Code'));
  const mainCtrl = ctrls.find(c => c.label.includes('Main') && !c.label.includes('Personal'));
  const personalCtrl = ctrls.find(c => c.label.includes('Personal'));
  const tailCtrl = ctrls.find(c => c.label.includes('Show 2 more'));
  assert.equal(s1Ctrl.drag, undefined);
  assert.equal(codeHeadingCtrl.drag, undefined);
  assert.equal(mainCtrl.drag, undefined);
  assert.equal(personalCtrl.drag, undefined);
  assert.equal(tailCtrl.drag, undefined);
  // Menu still opens on non-draggable cards/headings without lifting
  s1Ctrl.hold();
  assert.equal(page.menuOpen, true);
  assert.equal(page.liftingKey, '');
  page.menuOpen = false;
  codeHeadingCtrl.hold();
  assert.equal(page.menuOpen, true);
  assert.equal(page.liftingKey, '');

  // Draggable Bot non-main chat (c3) dragged up above main chat clamps right below main
  const c3Ctrl = findDragControl(page, c => c.label.includes('C3'));
  const rect3 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['bot:a/helper', 'c3']));
  const rectMain = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['bot:a/helper', 'main']));
  c3Ctrl.drag.onAction(finger(rect3.windowOffset.y + 20));
  c3Ctrl.drag.start(finger(rect3.windowOffset.y + 14));
  c3Ctrl.drag.update(finger(rectMain.windowOffset.y - 30));
  c3Ctrl.drag.end(finger(rectMain.windowOffset.y - 30));
  assert.equal(chatReorders.length, 1);
  assert.deepEqual(chatReorders[0], ['a', 'helper', { ids: ['main', 'c3', 'c2'], newest: 3 }]);

  // Offline computer with sessionSort: sessions NOT draggable, menu still opens
  setPageInput(page, makeTestInput({ connection: 'offline', signal: 'offline' }, { sessionSort: 'activity' }));
  const offS1 = controls(page).find(c => c.label.includes('s1'));
  assert.equal(offS1.drag, undefined);
  assert.equal(typeof offS1.hold, 'function');
  assert.equal(reorders.length, 0);
});

test('host disconnect and reconnect keep ListItemGroup lane.key stable without rebuilding the group', () => {
  const h = createHomeHarness();
  const makeOnlineInput = (online) => makeInput({
    hosts: [makeHost('a', { connection: online ? 'direct' : 'offline', signal: online ? 'connected' : 'offline' })],
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'activity' })] },
    sessions: [makeSession('a', 's1'), makeSession('a', 's2')],
  });
  const page = openHome(h, makeOnlineInput(true));
  textOn(page);
  const keyOnline = page.lanes.find(l => l.section.key === 'host:a').key;
  const rowsOnline = page.lanes.find(l => l.section.key === 'host:a').rows;
  setPageInput(page, makeOnlineInput(false));
  const keyOffline = page.lanes.find(l => l.section.key === 'host:a').key;
  const rowsOffline = page.lanes.find(l => l.section.key === 'host:a').rows;
  assert.equal(keyOffline, keyOnline, 'disconnect must not change lane.key');
  assert.equal(rowsOffline, rowsOnline);
  setPageInput(page, makeOnlineInput(true));
  assert.equal(page.lanes.find(l => l.section.key === 'host:a').key, keyOnline, 'reconnect must not change lane.key');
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
  model.retainHomeOrder(folder, ['a/busy-1', 'a/idle-1']);
  assert.deepEqual(folder.lines.map(l => l.orderId), ['idle-1', 'bot-work:helper:/code', 'busy-1']);
});

test('first Bot chat drag via real gesture uses full screen order as base so unrelated chats never re-sort', () => {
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
  attachLiveGeometry(page);
  textOn(page);
  const oldCtrl = findDragControl(page, c => c.label.includes('Old'));
  const rectOld = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['bot:a/helper', 'c_old']));
  const rectRun = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['bot:a/helper', 'c_run']));
  oldCtrl.drag.onAction(finger(rectOld.windowOffset.y + 20));
  oldCtrl.drag.start(finger(rectOld.windowOffset.y + 14));
  oldCtrl.drag.update(finger(rectRun.windowOffset.y + 15));
  oldCtrl.drag.end(finger(rectRun.windowOffset.y + 15));
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0][2].ids, ['main', 'c_wait', 'c_old', 'c_run', 'c_new']);

  const afterView = model.homeView({ ...baseInput, botChatOrders: { 'a/helper': saved[0][2] } });
  assert.deepEqual(
    afterView.sections[0].blocks[0].lines.map(l => l.key),
    ['main', 'c_wait', 'c_old', 'c_run', 'c_new'],
  );
});

test('mid-drag archival of row above drop slot walks upward and still saves via real gesture', () => {
  const h = createHomeHarness();
  const savedSessions = [];
  const makeSessInput = (ids) => makeInput({
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ids })] },
    sessions: ids.map((id, i) => makeSession('a', id, { updatedAt: NOW - i * 1000 })),
  });
  const page = openHome(h, makeSessInput(['s1', 's2', 's3', 's4']), {
    onReorderSessions: (...a) => savedSessions.push(a),
  });
  attachLiveGeometry(page);
  textOn(page);
  const s4Ctrl = findDragControl(page, c => c.label.includes('s4'));
  const rect4 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//code', 'a/s4']));
  const rect3 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//code', 'a/s3']));
  s4Ctrl.drag.onAction(finger(rect4.windowOffset.y + 20));
  s4Ctrl.drag.start(finger(rect4.windowOffset.y + 14));
  s4Ctrl.drag.update(finger(rect3.windowOffset.y + 15)); // swapped above s3 (right below s2)
  // s2 is archived mid-drag while update is deferred
  setPageInput(page, makeSessInput(['s1', 's3', 's4']));
  s4Ctrl.drag.end(finger(rect3.windowOffset.y + 15));
  assert.equal(savedSessions.length, 1);
  assert.deepEqual(savedSessions[0][2], ['s1', 's4', 's3']);
});

test('dragging to tail, top bar, or bottom tab bar saves clamped order and stops edge auto-scroll on lift', () => {
  const h = createHomeHarness();
  const calls = [];
  const makeSessInput = () => makeInput({
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ['s1', 's2', 's3', 's4', 's5', 's6', 's7'] })] },
    sessions: [1, 2, 3, 4, 5, 6, 7].map(i => makeSession('a', 's' + i, { updatedAt: NOW - i * 1000 })),
  });
  const page = openHome(h, makeSessInput(), { onReorderSessions: (...a) => calls.push(a) });
  attachLiveGeometry(page, 100, 600);
  textOn(page);
  const s1Ctrl = findDragControl(page, c => c.label.includes('s1'));
  const rect1 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//code', 'a/s1']));
  // Drag s1 past Show 2 more tail into bottom tab bar (y=750 > listBottom=700):
  // s1 jumps to last slot (already fully inside [100..700]), so auto-scroll stays stopped instead of scrolling s1 off screen!
  s1Ctrl.drag.onAction(finger(rect1.windowOffset.y + 20));
  s1Ctrl.drag.start(finger(rect1.windowOffset.y + 26));
  s1Ctrl.drag.update(finger(750));
  assert.equal(page.autoScrollSpeed, 0, 'already at last slot inside view: must not scroll the group off screen');
  assert.equal(page.autoScrollTimer, -1);
  s1Ctrl.drag.end(finger(750));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][2], ['s2', 's3', 's4', 's5', 's1', 's6', 's7']);

  // Sync snapshot before starting second drag (as AppStore optimistic update does in production)
  setPageInput(page, makeSessInput());
  // Drag s3 up over top bar (y=20 < listTop=100): reaches first slot already inside view -> commits cleanly without scrolling off screen
  const s3Ctrl = findDragControl(page, c => c.label.includes('s3'));
  const rect3 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//code', 'a/s3']));
  s3Ctrl.drag.onAction(finger(rect3.windowOffset.y + 20));
  s3Ctrl.drag.start(finger(rect3.windowOffset.y + 14));
  s3Ctrl.drag.update(finger(20));
  assert.equal(page.autoScrollSpeed, 0, 'already at first slot inside view: must not scroll the group off screen');
  s3Ctrl.drag.end(finger(20));
  assert.equal(page.autoScrollTimer, -1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1][2], ['s3', 's1', 's2', 's4', 's5', 's6', 's7']);
});

test('edge auto-scroll runs while more group slots lie off-screen and stops once the boundary slot enters view', () => {
  const h = createHomeHarness();
  const ids = Array.from({ length: 14 }, (_, i) => 's' + (i + 1));
  const page = openHome(h, makeInput({
    projectsByHost: { a: [makeProject('Tall', '/tall', { sessionSort: 'custom', sessionOrder: ids })] },
    sessions: ids.map((id, i) => makeSession('a', id, { title: 'Row ' + (i + 1), projectPath: '/tall', projectName: 'Tall', updatedAt: NOW - i * 1000 })),
  }), { maxCount: 10, onReadAll: () => true });
  attachLiveGeometry(page, 100, 500); // viewport [100..600]; 14 rows span ~1036vp
  textOn(page);
  const s1Ctrl = findDragControl(page, c => c.label.includes('Row 1'));
  const rect1 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//tall', 'a/s1']));
  s1Ctrl.drag.onAction(finger(rect1.windowOffset.y + 20));
  s1Ctrl.drag.start(finger(rect1.windowOffset.y + 26));
  // Near bottom edge (y=585 in [528..600]): currentIndex < maxIndex -> auto-scroll activates!
  s1Ctrl.drag.update(finger(585));
  assert.ok(page.autoScrollSpeed > 0, 'must auto-scroll down while later group slots are still below viewport');
  // Simulate list scrolling down until the last slot (maxIndex) is inside [100..600]
  page.list.yOffset = 700;
  s1Ctrl.drag.update(finger(585));
  assert.equal(page.autoScrollSpeed, 0, 'must stop downward auto-scroll once last slot is visible in viewport');
  assert.equal(page.autoScrollTimer, -1);
  // Now drag toward top edge (y=115 in [100..172]) while scrollY=700 -> first slot is above viewport -> upward auto-scroll activates!
  s1Ctrl.drag.update(finger(115));
  assert.ok(page.autoScrollSpeed < 0, 'must auto-scroll up while earlier group slots are above viewport');
  // Once scrolled back to 0, first slot enters view -> stops upward auto-scroll!
  page.list.yOffset = 0;
  s1Ctrl.drag.update(finger(115));
  assert.equal(page.autoScrollSpeed, 0, 'must stop upward auto-scroll once first slot is visible in viewport');
  assert.equal(page.autoScrollTimer, -1);
  s1Ctrl.drag.cancel();
});


test('holding draggable rows without moving suppresses the immediate click and uses priorityGesture', () => {
  const h = createHomeHarness();
  const opened = [];
  const writtenModes = [];
  const work = (id) => makeSession('a', id, {
    origin: 'bot_work',
    bot: { botId: 'alpha', role: 'work' },
    phase: 'running',
    updatedAt: NOW - 1000,
  });
  const page = openHome(h, makeInput({
    sort: 'custom',
    bots: [makeBot('a', 'alpha', { name: 'Alpha' }), makeBot('a', 'beta', { name: 'Beta' })],
    shownBotIds: ['a/alpha'],
    projectsByHost: {
      a: [
        makeProject('Code', '/code', { sessionSort: 'activity', movable: true }),
        makeProject('Docs', '/docs', { sessionSort: 'activity', movable: true }),
      ],
    },
    sessions: [
      makeSession('a', 's1', { title: 'FirstTask', updatedAt: NOW }),
      makeSession('a', 's2', { title: 'SecondTask', updatedAt: NOW - 1000 }),
    ],
    botSessions: [work('w1'), work('w2')],
  }), {
    onOpenSession: (...a) => opened.push(a),
    onWriteMode: (...a) => writtenModes.push(a),
  });
  attachLiveGeometry(page);
  textOn(page);

  // 1) Session card: priorityGesture + hold -> release -> stray press opens 0 sessions; next normal tap opens!
  const s1Ctrl = findDragControl(page, c => c.label.includes('FirstTask'));
  assert.equal(s1Ctrl.drag.priority, true, 'draggable card must use priorityGesture');
  s1Ctrl.drag.onAction(finger(200));
  s1Ctrl.drag.groupCancel();
  assert.equal(page.menuOpen, true);
  s1Ctrl.press();
  assert.equal(opened.length, 0, 'stray click right after hold release must not open session');
  s1Ctrl.press();
  assert.equal(opened.length, 1, 'subsequent normal tap must open session');

  // 2) Bot heading: priorityGesture + hold -> release -> stray press does not collapse; next tap collapses!
  const betaCtrl = findDragControl(page, c => c.label.includes('Beta'));
  assert.equal(betaCtrl.drag.priority, true, 'draggable Bot heading must use priorityGesture');
  betaCtrl.drag.onAction(finger(150));
  betaCtrl.drag.groupCancel();
  betaCtrl.press();
  assert.equal(writtenModes.length, 0, 'stray click after holding Bot heading must not toggle collapse');
  betaCtrl.press();
  assert.equal(writtenModes.length, 1, 'subsequent normal tap on Bot heading must toggle collapse');
  betaCtrl.press();
  writtenModes.length = 0;

  // 3) Project heading: hold -> release -> stray press does not collapse; touchDown clears flag for immediate normal tap
  const codeCtrl = findDragControl(page, c => c.label.includes('Code'));
  assert.equal(codeCtrl.drag.priority, true, 'draggable project heading must use priorityGesture');
  codeCtrl.drag.onAction(finger(300));
  codeCtrl.drag.groupCancel();
  codeCtrl.press();
  assert.equal(writtenModes.length, 0, 'stray click after holding project heading must not toggle collapse');
  codeCtrl.drag.onAction(finger(300));
  codeCtrl.drag.groupCancel();
  assert.equal(typeof codeCtrl.touchDown, 'function');
  codeCtrl.touchDown();
  codeCtrl.press();
  assert.equal(writtenModes.length, 1, 'touchDown before next tap clears suppressedTapKey');
  // Re-open Code so its Bot work batch row is visible again
  codeCtrl.press();

  // 4) Bot work batch card: hold -> release -> stray press does not expand batch; next tap expands!
  const batchCtrl = findDragControl(page, c => c.label.includes('Alpha') && c.label.includes('2 running'));
  assert.equal(batchCtrl.drag.priority, true, 'draggable batch card must use priorityGesture');
  batchCtrl.drag.onAction(finger(380));
  batchCtrl.drag.groupCancel();
  batchCtrl.press();
  assert.equal(page.expanded.size, 0, 'stray click after holding batch card must not expand batch');
  batchCtrl.press();
  assert.equal(page.expanded.size, 1, 'subsequent normal tap must expand batch');
});


test('draggable rows also bind a direct 600ms LongPressGesture for screen reader menu with Move up/down and no reopen flicker', () => {
  const h = createHomeHarness();
  const sessionReorders = [];
  const botReorders = [];
  const projectReorders = [];
  const page = openHome(h, makeInput({
    sort: 'custom',
    bots: [makeBot('a', 'alpha', { name: 'Alpha' }), makeBot('a', 'beta', { name: 'Beta' })],
    projectsByHost: {
      a: [
        makeProject('Code', '/code', { sessionSort: 'activity', movable: true }),
        makeProject('Docs', '/docs', { sessionSort: 'activity', movable: true }),
      ],
    },
    sessions: [
      makeSession('a', 's1', { title: 'RowOne', updatedAt: NOW }),
      makeSession('a', 's2', { title: 'RowTwo', updatedAt: NOW - 1000 }),
      makeSession('a', 's3', { title: 'RowThree', updatedAt: NOW - 2000 }),
    ],
  }), {
    onReorderSessions: (...a) => sessionReorders.push(a),
    onReorderBot: (...a) => botReorders.push(a),
    onReorder: (c) => projectReorders.push(c),
  });
  attachLiveGeometry(page);
  textOn(page);

  for (const matcher of [
    c => c.label.includes('RowTwo'),
    c => c.label.includes('Beta'),
    c => c.label.includes('Code'),
  ]) {
    const ctrl = findDragControl(page, matcher);
    assert.equal(typeof ctrl.directHold, 'function', 'draggable row must directly bind LongPressGesture for a11y');
    assert.equal(ctrl.directHoldArgs.duration, 600, 'direct LongPressGesture duration must be 600ms');
    assert.ok(ctrl.directHoldArgs.duration > ctrl.drag.longPressArgs.duration, 'direct hold must be longer than 400ms drag hold');
    page.menuOpen = false;
    page.commands = [];
    ctrl.directHold();
    assert.equal(page.menuOpen, true, 'screen reader ActLongClick must open PopMenu');
    const names = page.commands.map(cmd => cmd.name);
    assert.ok(names.includes('Move up') || names.includes('Move down'), 'menu opened via direct hold must include Move up/down');
    page.menuOpen = false;
  }

  // Invoking Move down from screen-reader opened menu actually dispatches reorder
  const rowTwoCtrl = findDragControl(page, c => c.label.includes('RowTwo'));
  rowTwoCtrl.directHold();
  assert.ok(page.commands.some(c => c.name === 'Move up'));
  assert.ok(page.commands.some(c => c.name === 'Move down'));
  page.commands.find(c => c.name === 'Move down').action();
  assert.equal(sessionReorders.length, 1);

  // Holding past 0.6s without moving must NOT reopen/flicker the already-open menu
  page.menuOpen = false;
  page.commands = [];
  rowTwoCtrl.drag.onAction(finger(260));
  assert.equal(page.menuOpen, true);
  const firstAnchor = page.anchor;
  const firstCommands = page.commands;
  rowTwoCtrl.directHold();
  assert.equal(page.menuOpen, true);
  assert.strictEqual(page.anchor, firstAnchor, '600ms direct long press must not replace anchor / reopen menu');
  assert.strictEqual(page.commands, firstCommands, '600ms direct long press must not rebuild commands');

  // Direct hold firing while dragging must NOT reopen menu
  rowTwoCtrl.drag.start(finger(268));
  assert.equal(page.menuOpen, false);
  rowTwoCtrl.directHold();
  assert.equal(page.menuOpen, false, 'direct long press mid-drag must stay ignored');
  rowTwoCtrl.drag.cancel();
});


test('downward auto-scroll zone starts above bottomInset instead of under the bottom dock', () => {
  const h = createHomeHarness();
  const ids = Array.from({ length: 16 }, (_, i) => 's' + (i + 1));
  const page = openHome(h, makeInput({
    projectsByHost: { a: [makeProject('Tall', '/tall', { sessionSort: 'custom', sessionOrder: ids })] },
    sessions: ids.map((id, i) => makeSession('a', id, {
      title: 'Item ' + (i + 1), projectPath: '/tall', projectName: 'Tall', updatedAt: NOW - i * 1000,
    })),
  }), { maxCount: 10, bottomInset: 96, onReadAll: () => true });
  attachLiveGeometry(page, 100, 744); // list spans [100..844], visible above dock is [100..748]
  textOn(page);
  const s1Ctrl = findDragControl(page, c => c.label.includes('Item 1'));
  const rect1 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//tall', 'a/s1']));
  s1Ctrl.drag.onAction(finger(rect1.windowOffset.y + 20));
  s1Ctrl.drag.start(finger(rect1.windowOffset.y + 26));
  // y=660 is above the 72vp edge zone [676..748] -> no auto-scroll
  s1Ctrl.drag.update(finger(660));
  assert.equal(page.autoScrollSpeed, 0);
  // y=700 is inside [676..748] right above the 96vp dock -> downward auto-scroll activates!
  s1Ctrl.drag.update(finger(700));
  assert.ok(page.autoScrollSpeed > 0, 'finger above dock inside bottomInset-adjusted zone must auto-scroll down');
  s1Ctrl.drag.cancel();
  assert.equal(page.autoScrollTimer, -1);
});


test('dragging a row clears suppressedTapKey so immediate press without touchDown opens once', () => {
  const h = createHomeHarness();
  const opened = [];
  const saved = [];
  const page = openHome(h, makeInput({
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ['s1', 's2', 's3'] })] },
    sessions: [
      makeSession('a', 's1', { title: 'TaskOne', updatedAt: NOW }),
      makeSession('a', 's2', { title: 'TaskTwo', updatedAt: NOW - 1000 }),
      makeSession('a', 's3', { title: 'TaskThree', updatedAt: NOW - 2000 }),
    ],
  }), {
    onOpenSession: (...a) => opened.push(a),
    onReorderSessions: (...a) => saved.push(a),
  });
  attachLiveGeometry(page);
  textOn(page);

  const s1Ctrl = findDragControl(page, c => c.label.includes('TaskOne'));
  const rect1 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//code', 'a/s1']));
  const rect2 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//code', 'a/s2']));
  s1Ctrl.drag.onAction(finger(rect1.windowOffset.y + 20));
  s1Ctrl.drag.start(finger(rect1.windowOffset.y + 28));
  s1Ctrl.drag.update(finger(rect2.windowOffset.y + 40));
  s1Ctrl.drag.end(finger(rect2.windowOffset.y + 40));
  assert.equal(saved.length, 1);

  // Immediately invoke press() without touchDown() (e.g. screen reader activate or keyboard Enter)
  const afterCtrl = findDragControl(page, c => c.label.includes('TaskOne'));
  afterCtrl.press();
  assert.equal(opened.length, 1, 'press right after drag without touchDown must open the session on first try');

  // Guard check: hold-without-drag release must still suppress an immediate stray click
  afterCtrl.drag.onAction(finger(rect2.windowOffset.y + 20));
  afterCtrl.drag.groupCancel();
  afterCtrl.press();
  assert.equal(opened.length, 1, 'hold release without drag must still swallow stray click');
});


test('resizing home-stage while menu is open clears suppressedTapKey so immediate press opens once', () => {
  const h = createHomeHarness();
  const opened = [];
  const page = openHome(h, makeInput({
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ['s1', 's2'] })] },
    sessions: [
      makeSession('a', 's1', { title: 'ResizeTask', updatedAt: NOW }),
      makeSession('a', 's2', { title: 'OtherTask', updatedAt: NOW - 1000 }),
    ],
  }), {
    onOpenSession: (...a) => opened.push(a),
  });
  attachLiveGeometry(page);
  textOn(page);

  const s1Ctrl = findDragControl(page, c => c.label.includes('ResizeTask'));
  s1Ctrl.drag.onAction(finger(200));
  s1Ctrl.drag.groupCancel();
  assert.equal(page.menuOpen, true);

  const stage = all(page, 'Stack').find(s => s.id?.[0] === 'home-stage');
  assert.ok(stage && typeof stage.onSizeChange?.[0] === 'function', 'home-stage must bind onSizeChange');
  stage.onSizeChange[0]({ width: 390, height: 844 }, { width: 844, height: 390 });
  assert.equal(page.menuOpen, false);

  // Immediately invoke press() without touchDown()
  s1Ctrl.press();
  assert.equal(opened.length, 1, 'press right after window resize closes menu must open session on first try');
});


test('upward auto-scroll keeps scrolling until first slot clears sticky host header, and leaves headerless groups unchanged', () => {
  const h = createHomeHarness();
  const ids = Array.from({ length: 14 }, (_, i) => 's' + (i + 1));
  const page = openHome(h, makeInput({
    projectsByHost: { a: [makeProject('Tall', '/tall', { sessionSort: 'custom', sessionOrder: ids })] },
    sessions: ids.map((id, i) => makeSession('a', id, {
      title: 'Row ' + (i + 1), projectPath: '/tall', projectName: 'Tall', updatedAt: NOW - i * 1000,
    })),
  }), { maxCount: 10, onReadAll: () => true });
  attachLiveGeometry(page, 100, 500); // list [100..600]; host sticky header [100..150] (height 50)
  textOn(page);

  // Project heading height estimate is 40vp, host sticky header is 50vp -> at yOffset=0 Row 1 is at 190.
  // At yOffset=70: Row 1 is at 120 (top 30vp covered by sticky host header [100..150]).
  page.list.yOffset = 70;
  const s4Ctrl = findDragControl(page, c => c.label.includes('Row 4'));
  const rect4 = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//tall', 'a/s4']));
  s4Ctrl.drag.onAction(finger(rect4.windowOffset.y + 20));
  s4Ctrl.drag.start(finger(rect4.windowOffset.y + 12));
  // Drag to top edge so Row 4 swaps to first draggable slot (minIndex=1) while slotTop=120 is still under sticky header
  s4Ctrl.drag.update(finger(115));
  assert.equal(page.activeDrag.currentIndex, page.activeDrag.minIndex);
  assert.ok(page.autoScrollSpeed < 0, 'must keep auto-scrolling up while first slot is covered by sticky host header');

  // Even at yOffset=52 (slotTop=138, still 12vp under sticky host header), upward auto-scroll must continue
  page.list.yOffset = 52;
  s4Ctrl.drag.update(finger(115));
  assert.ok(page.autoScrollSpeed < 0, 'must keep auto-scrolling up until entire card clears sticky host header');

  // Once scrolled up so first slot clears sticky host header (yOffset=40 -> slotTop=150 >= 150), upward auto-scroll stops
  page.list.yOffset = 40;
  s4Ctrl.drag.update(finger(115));
  assert.equal(page.autoScrollSpeed, 0, 'must stop upward auto-scroll once entire first card clears sticky host header');
  assert.equal(page.autoScrollTimer, -1);
  s4Ctrl.drag.cancel();

  // Headerless group: stickyHeaderHeight is 0 so stopping boundary stays at listTop (100)
  page.lanes[0].heading = undefined;
  page.list.yOffset = 20; // project heading at 80, Row 1 at 120 (>= listTop=100, < 150)
  const rect4NoHdr = page.getUIContext().getComponentUtils().getRectangleById('row-' + JSON.stringify(['project:a//tall', 'a/s4']));
  s4Ctrl.drag.onAction(finger(rect4NoHdr.windowOffset.y + 20));
  s4Ctrl.drag.start(finger(rect4NoHdr.windowOffset.y + 12));
  s4Ctrl.drag.update(finger(115));
  assert.equal(page.activeDrag.currentIndex, page.activeDrag.minIndex);
  assert.equal(page.autoScrollSpeed, 0, 'headerless group must keep stopping at listTop');
  assert.equal(page.autoScrollTimer, -1);
  s4Ctrl.drag.cancel();
});


test('drag shadow sits on inner card-width container with card radius, heading floats opaque, and reduced motion keeps zero shadow/scale', () => {
  const h = createHomeHarness({ freshRows: true });
  const page = openHome(h, makeInput({
    sort: 'custom',
    bots: [makeBot('a', 'alpha', { name: 'Alpha' }), makeBot('a', 'beta', { name: 'Beta' })],
    projectsByHost: { a: [makeProject('Code', '/code', { sessionSort: 'custom', sessionOrder: ['s1', 's2'], movable: true })] },
    sessions: [
      makeSession('a', 's1', { title: 'CardOne', updatedAt: NOW }),
      makeSession('a', 's2', { title: 'CardTwo', updatedAt: NOW - 1000 }),
    ],
  }), { reduceMotion: false });
  attachLiveGeometry(page);
  textOn(page);

  const rowShells = () => {
    const outerCols = all(page, 'Column').filter(s => s.padding?.[0]?.left === 12 && s.padding?.[0]?.right === 12 && s.translate && s.scale && s.onSizeChange);
    const innerCols = all(page, 'Column').filter(s => s.borderRadius?.[0] === 18 && s.shadow);
    return { outerCols, innerCols };
  };

  // Resting state: outer columns never bind shadow; all inner card-width wrappers have 0 shadow and transparent bg
  let { outerCols, innerCols } = rowShells();
  assert.ok(outerCols.length > 0 && outerCols.length === innerCols.length);
  for (const o of outerCols) {
    assert.equal(o.shadow, undefined, 'outer padded column must never cast shadow');
    assert.deepEqual(o.scale[0], { x: 1, y: 1 });
  }
  for (const i of innerCols) {
    assert.equal(i.shadow[0].radius, 0);
    assert.equal(i.backgroundColor[0], 'Color.Transparent');
    assert.equal(i.clip[0], false);
  }

  // Lift session card: inner card-width wrapper gets 18vp rounded shadow (no extra bg/clip), outer gets scale 1.03
  const s1Ctrl = findDragControl(page, c => c.label.includes('CardOne'));
  s1Ctrl.drag.onAction(finger(260));
  ({ outerCols, innerCols } = rowShells());
  assert.equal(outerCols.filter(o => o.scale[0].x === 1.03).length, 1);
  const liftedCards = innerCols.filter(i => i.shadow[0].radius === 16);
  assert.equal(liftedCards.length, 1);
  assert.equal(liftedCards[0].borderRadius[0], 18);
  assert.equal(liftedCards[0].backgroundColor[0], 'Color.Transparent');
  s1Ctrl.drag.groupCancel();

  // Lift expanded Bot heading: inner card-width wrapper floats as an opaque clipped card with 18vp radius + shadow
  const betaCtrl = findDragControl(page, c => c.label.includes('Beta'));
  betaCtrl.drag.onAction(finger(200));
  ({ outerCols, innerCols } = rowShells());
  const liftedHeadings = innerCols.filter(i => i.shadow[0].radius === 16);
  assert.equal(liftedHeadings.length, 1);
  assert.equal(liftedHeadings[0].clip[0], true, 'floating heading must clip to card corner radius');
  assert.equal(liftedHeadings[0].backgroundColor[0], page.palette.card, 'floating expanded heading must have solid card background');
  const betaHeadings = mountedComponents(page, cards.YuyuHomeHeading).filter(c => c.data?.title === 'Beta');
  assert.equal(betaHeadings[0]?.clearBackground, true, 'floating expanded heading must clear its square desk fill');
  betaCtrl.drag.groupCancel();

  // Reduced motion: zero shadow and 1x scale even while dragging; expanded heading still gets opaque card backing mid-drag
  page.reduceMotion = true;
  betaCtrl.drag.onAction(finger(200));
  ({ outerCols, innerCols } = rowShells());
  assert.equal(outerCols.filter(o => o.scale[0].x !== 1).length, 0);
  assert.equal(innerCols.filter(i => i.shadow[0].radius !== 0).length, 0);
  assert.equal(innerCols.filter(i => i.backgroundColor[0] === page.palette.card).length, 0);
  betaCtrl.drag.start(finger(208));
  ({ outerCols, innerCols } = rowShells());
  assert.equal(outerCols.filter(o => o.scale[0].x !== 1).length, 0);
  assert.equal(innerCols.filter(i => i.shadow[0].radius !== 0).length, 0);
  assert.equal(innerCols.filter(i => i.backgroundColor[0] === page.palette.card).length, 1, 'dragging expanded heading under reduced motion stays opaque');
  betaCtrl.drag.cancel();
});
