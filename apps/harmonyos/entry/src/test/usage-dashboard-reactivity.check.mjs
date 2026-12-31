// Run after assembleHap. Exercise the generated V1 update callbacks with retained component/list identities.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { load as loadPage } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import * as parts from '../main/ets/state/UsageTypes.ts';
import * as stats from '../main/ets/components/UsageStats.ts';
import * as format from '../main/ets/components/UsageFormat.ts';

const compiled = new URL('../../build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/components/', import.meta.url);
let nextId = 0;
let activeId = -1;
const elements = new Map();
const views = new Map();
const lists = new Map();
const branches = new Map();
const dirty = new Set();

function invoke(id, callback, initial) {
  const previous = activeId;
  activeId = id;
  try { callback(id, initial); } finally { activeId = previous; }
}

function removeChildren(id) {
  for (const [child, element] of [...elements]) {
    if (element.parent !== id) continue;
    removeChildren(child);
    elements.delete(child);
    views.delete(child);
    lists.delete(child);
    branches.delete(child);
  }
}

class Property {
  constructor(value, owner, name) { this.value = value; this.owner = owner; this.name = name; this.readers = new Set(); }
  get() {
    if (activeId >= 0) this.readers.add(activeId);
    return this.value;
  }
  set(value) {
    if (this.value === value) return;
    this.value = value;
    for (const id of this.readers) dirty.add(id);
    const previous = activeId;
    activeId = -1;
    try { this.owner.watches?.get(this.name)?.call(this.owner); } finally { activeId = previous; }
  }
  reset(value) { this.set(value); }
}

class CanvasContext {
  measureText(text) { return { width: text.length * 6 }; }

  constructor() {
    this.width = 330;
    this.height = 146;
    this.frames = 0;
    this.paint = [];
    return new Proxy(this, { get(target, key) {
      if (key in target) return target[key];
      return (...args) => {
        if (key === 'clearRect') { target.frames++; target.paint = []; }
        else target.paint.push([key, target.fillStyle, target.globalAlpha, ...args]);
      };
    } });
  }
}

class View {
  constructor(_parent, _storage, id = -1) { this.elementId = id; this.watches = new Map(); }
  finalizeConstruction() {}
  declareWatch(name, callback) { this.watches.set(name, callback); }
  observeComponentCreation2(callback, kind) {
    const id = ++nextId;
    elements.set(id, { parent: activeId, kind: kind.name, callback, attrs: {} });
    invoke(id, callback, true);
  }
  static create(view) {
    views.set(view.elementId, view);
    view.aboutToAppear?.();
    view.initialRender();
  }
  updateStateVarsOfChildByElmtId(id, params) { views.get(id).updateStateVars(params); }
  ifElseBranchUpdateFunction(branch, generate) {
    if (branches.get(activeId) === branch) return;
    removeChildren(activeId);
    branches.set(activeId, branch);
    generate();
  }
  forEachUpdateFunction(id, items, generate, key = JSON.stringify, itemUsesIndex = false, keyUsesIndex = false) {
    const previous = lists.get(id) ?? new Map();
    const next = new Map();
    items.forEach((item, index) => {
      const identity = keyUsesIndex ? key(item, index) : key(item);
      let group = previous.get(identity);
      if (group === undefined) {
        group = ++nextId;
        elements.set(group, { parent: id, kind: 'ListItem', attrs: {} });
        invoke(group, () => itemUsesIndex ? generate(item, index) : generate(item), true);
      }
      next.set(identity, group);
    });
    for (const [identity, group] of previous) {
      if (!next.has(identity)) { removeChildren(group); elements.delete(group); }
    }
    lists.set(id, next);
  }
}

function widget(name) {
  return new Proxy({ name }, { get(target, key) {
    if (key === 'name') return name;
    if (key === 'pop') return () => {};
    return (...args) => {
      if (activeId >= 0) elements.get(activeId).attrs[key] = args[0];
    };
  } });
}

const context = { ...loadPage('theme/UsageNumbers.ets'), ...parts, ...stats, ...format, ViewPU: View,
  YuyuIcon: class extends View {
    constructor(parent, params, storage, id) { super(parent, storage, id); this.updateStateVars(params); }
    updateStateVars(params) { Object.assign(this, params); }
    initialRender() {}
  },
  SynchedPropertyObjectOneWayPU: Property, SynchedPropertySimpleOneWayPU: Property,
  ObservedPropertyObjectPU: Property, ObservedPropertySimplePU: Property,
  ObservedObject: { GetRawObject: value => value }, scaledFont: value => value,
  RenderingContextSettings: class {}, CanvasRenderingContext2D: CanvasContext };
for (const name of ['Row', 'Column', 'Flex', 'Blank', 'Text', 'Span', 'Rect', 'GridRow', 'GridCol', 'Divider', 'Button',
  'Stack', 'Scroll', 'Canvas', 'If', 'ForEach', 'Common', '__Common__', 'Gesture',
  'GestureGroup', 'LongPressGesture', 'PanGesture']) context[name] = widget(name);
for (const name of ['AccessibilityRoleType', 'FlexWrap', 'Alignment', 'FontWeight', 'HorizontalAlign', 'VerticalAlign',
  'TextOverflow', 'TextAlign', 'ButtonType', 'Color', 'HitTestMode', 'ScrollDirection', 'BarState', 'GestureMode', 'GesturePriority', 'PanDirection']) context[name] =
    new Proxy({}, { get: (_target, key) => key });

function load(name, exports) {
  const source = readFileSync(new URL(`${name}.ts`, compiled), 'utf8');
  const javascript = stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import .+;\s*$/gm, '').replace(/^export /gm, '');
  runInNewContext(javascript + `\nObject.assign(globalThis, { ${exports.join(', ')} });`, context);
}
load('UsageCharts', ['UsageBarChart', 'UsageDonut', 'UsageHeatmap', 'usageChartColors']);
load('UsageDashboard', ['UsageDashboard']);

function update() {
  // Only property readers rerun, retaining each generated callback and keyed list item.
  for (let pass = 0; dirty.size > 0; pass++) {
    assert(pass < 100, 'Reactive updates must settle');
    const pending = [...dirty].sort((a, b) => a - b);
    dirty.clear();
    for (const id of pending) {
      const element = elements.get(id);
      if (element?.callback) invoke(id, element.callback, false);
    }
  }
}
const texts = () => [...elements.values()].filter(element => ['Text', 'Span', 'Button'].includes(element.kind))
  .map(element => element.kind === 'Button' ? element.attrs.createWithLabel : element.attrs.create);
const rendered = value => assert(texts().includes(value), `Expected rendered text ${JSON.stringify(value)}`);
const absent = value => assert(!texts().includes(value), `Stale rendered text ${JSON.stringify(value)}`);
const plot = () => [...views.values()].find(view => view.constructor.name === 'UsageBarChart' && !view.timeOfDay);
const donut = () => [...views.values()].find(view => view.constructor.name === 'UsageDonut');
const heatmap = () => [...views.values()].find(view => view.constructor.name === 'UsageHeatmap');
const calendar = new UsageCalendar(1);
const today = calendar.day(Date.now());
const from = calendar.add(-1, today);
const to = calendar.add(1, today);
const tokenParts = values => ({ ...parts.emptyParts(), ...values });
function page(input, output, cost) {
  const amount = tokenParts({ input, output, requests: 3, cost });
  return { calendar, today, starts: [from, today, to], range: { from, to }, hours: null, clock: { from, to }, scope: 'computer',
    summary: { days: [{ day: 1, agentId: 'a', parts: amount }], clock: [{ hour: 8, agentId: 'a', parts: amount }],
      models: [{ agentId: 'a', model: 'model-a', parts: amount }], projects: [], agents: ['a'], sources: {}, first: from, pricesAsOf: '' } };
}
const palette = { app: '#FFFFFF', ink: '#111111', ink2: '#222222', ink3: '#333333', card: '#FFFFFF', subtle: '#eeeeee' };
const dashboard = new context.UsageDashboard(null, { page: page(10, 5, 2), palette, rangeLabel: 'First range',
  agentNames: { a: 'Agent A' }, agentOrder: ['a'] });
dashboard.aboutToAppear();
dashboard.initialRender();
for (const element of elements.values()) {
  if (element.kind === 'Canvas') element.attrs.onReady();
}
rendered('15');
rendered('First range');
const originalPlot = plot();
const originalDonut = donut();
const originalHeatmap = heatmap();
const firstPaint = originalPlot.context.frames;

dashboard.page = page(100, 50, 9);
dashboard.rangeLabel = 'Refreshed range';
update();
rendered('150');
rendered('100');
rendered('50');
rendered('Refreshed range');
absent('15');
absent('First range');
assert.equal(plot(), originalPlot);
assert.equal(donut(), originalDonut);
assert.equal(heatmap(), originalHeatmap);
assert.equal(plot().bars[1].total, 150);
assert.equal(donut().rows[0].value, 150);
assert(plot().context.frames > firstPaint);
assert.deepEqual([...elements.values()].filter(element => element.kind === 'Rect' && element.attrs.layoutWeight !== undefined)
  .map(element => element.attrs.layoutWeight), [100, 50]);

dashboard.metric = 'cost';
update();
rendered('$9.00');
rendered('Cost estimate');
assert.equal(plot().kind, 'cost');
assert.equal(plot().bars[1].total, 9);
assert.equal(donut().rows[0].value, 9);

const beforeSelectionPaint = plot().context.frames;
dashboard.selected = today;
dashboard.selectedSlice = 'model-a';
dashboard.selectedHour = 8;
update();
assert.equal(plot().selected, today);
assert.equal(donut().selected, 'model-a');
assert.equal(heatmap().selected, today);
assert(plot().context.frames > beforeSelectionPaint);
rendered(format.UsageFormat.weekdayDay(today, 'en'));
dashboard.language = 'zh-CN';
update();
rendered('估算费用');
rendered('模型');
rendered(format.UsageFormat.weekdayDay(today, 'zh-CN'));
assert.equal(plot().language, 'zh-CN');

dashboard.page = page(25, 75, 3);
update();
rendered('$3.00');
rendered('25%');
rendered('75%');
assert.equal(plot().selected, today);
assert.equal(donut().selected, 'model-a');
assert.equal(heatmap().selected, today);
assert.equal(dashboard.selectedHour, 8);
const twoAgents = page(25, 75, 3);
const extra = tokenParts({ input: 200, cost: 12 });
twoAgents.summary.days.push({ day: 1, agentId: 'b', parts: extra });
twoAgents.summary.models.push({ agentId: 'b', model: 'model-b', parts: extra });
twoAgents.summary.agents.push('b');
dashboard.page = twoAgents;
update();
rendered('$12.00');
rendered('model-b');
assert.equal(donut().rows[0].key, 'model-b');
dashboard.toggleSeries('b');
update();
assert.deepEqual(Array.from(plot().series), ['a']);
dashboard.page = { ...twoAgents };
update();
assert.deepEqual(Array.from(plot().series), ['a']);
assert.equal(plot().selected, today);
assert.equal(donut().selected, 'model-a');
assert.equal(dashboard.selectedHour, 8);
dashboard.toggleSeries('a');
update();
assert.deepEqual(Array.from(plot().series), ['a']);
dashboard.toggleSeries('b');
dashboard.palette = { ...palette, app: '#141416', ink: '#eeeeee', card: '#212124' };
update();
assert.deepEqual(Array.from(plot().series), ['a', 'b']);
assert.equal(plot().colors[0], '#3987E5');
const modelBLabel = [...elements].find(([_id, element]) => element.kind === 'Text' && element.attrs.create === 'model-b')[0];
let legendId = elements.get(modelBLabel).parent;
while (elements.get(legendId)?.kind === 'If') legendId = elements.get(legendId).parent;
const legend = views.get(legendId);
assert.equal(legend.constructor.name, 'UsageLegendRow');
assert.equal(legend.name, 'model-b');
const rowWrapper = elements.get(legendId).parent;
const rowAction = [...elements.values()].find(element => element.parent === rowWrapper && element.attrs.onClick);
rowAction.attrs.onClick();
update();
assert.equal(donut().selected, 'model-b');

function selectCurrent() {
  dashboard.selected = today;
  dashboard.selectedSlice = dashboard.rows[0].key;
  dashboard.selectedHour = 8;
  dashboard.hidden = ['b'];
  update();
}
function cleared() {
  assert.equal(dashboard.selected, -1);
  assert.equal(dashboard.selectedSlice, null);
  assert.equal(dashboard.selectedHour, -1);
  assert.deepEqual(Array.from(dashboard.hidden), []);
}
selectCurrent();
dashboard.metric = 'tokens';
update();
cleared();
selectCurrent();
dashboard.agentId = 'a';
update();
cleared();
selectCurrent();
dashboard.page = { ...twoAgents, scope: 'kettu' };
update();
cleared();
selectCurrent();
dashboard.page = { ...twoAgents, scope: 'kettu', range: { from: calendar.add(-1, from), to } };
update();
cleared();
dashboard.agentId = null;
dashboard.page = twoAgents;
update();
selectCurrent();
const groupButton = [...elements.values()].find(element => element.kind === 'Button' && element.attrs.createWithLabel === '智能体');
groupButton.attrs.onClick();
update();
assert.equal(dashboard.selectedSlice, null);
assert.equal(dashboard.selected, today);
assert.equal(dashboard.selectedHour, 8);
assert.deepEqual(Array.from(dashboard.hidden), ['b']);
dashboard.selectedSlice = 'b';
dashboard.hidden = ['a'];
dashboard.page = page(30, 70, 4);
update();
assert.equal(dashboard.selectedSlice, null);
assert.deepEqual(Array.from(plot().series), ['a']);
dashboard.page = { ...dashboard.page, summary: { ...dashboard.page.summary, days: [], models: [], clock: [] } };
update();
cleared();
console.log('Dashboard retained-view refresh, filter resets, language, list values and plot selection checks passed.');
