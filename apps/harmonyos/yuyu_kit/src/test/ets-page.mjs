// Opens an ArkUI page without ArkUI. Its state and methods run as they are; its layout becomes plain calls
// that note what is on screen, so a test can press what a user could. Sizes and colors mean nothing here.

import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { blankComments, closing } from './host-contract.mjs';
import { minTouchRegion } from '../../../entry/src/main/ets/theme/TouchRegion.ts';

import * as usageNames from '../../../entry/src/main/ets/yuyu/parity/UsageNames.ts';

const ets = new URL('../../../entry/src/main/ets/', import.meta.url);

// What is being filled, and the page it is on.
let holder = { children: [] };
let shown;

// Where in its layout that is, and what the builders there were given the last time and this time.
const given = new WeakMap();
const mounted = new WeakMap();
let where = '';
let before = new Map();
let now = new Map();
let prevChildren = new Map();
let nextChildren = new Map();
// Whether it was not on screen the last time.
let fresh = false;

/** Puts a component on screen. Its attributes are noted by name, and `$` adds what it holds. */
function add(name, args) {
  const node = { name, args, fresh, set: {}, children: [] };
  holder.children.push(node);
  const chain = new Proxy({}, {
    get: (_, key) => key === 'set' ? node.set : key === 'node' ? node : (...values) => {
      if (key === '$') fill(node, values[0]);
      else {
        node.set[key] = values;
        if (key === 'bindSheet' && values[0]) fill(node, () => values[1].call(shown));
      }
      return chain;
    },
  });
  return chain;
}

function fill(node, content) {
  const outer = holder;
  holder = node;
  try {
    content();
  } finally {
    holder = outer;
  }
  return node;
}

function within(place, content) {
  const outer = where;
  where += `/${place}`;
  try {
    content();
  } finally {
    where = outer;
  }
}

/** Calls a builder. As in ArkUI, it keeps what it was first given until the branch or list item it is in goes. */
const builder = (page, name, site) => (...args) => within(`${name}@${site}`, () => {
  now.set(where, before.get(where) ?? args);
  page[name](...now.get(where));
});

/** Draws a list. As in ArkUI, an item keeps the value it was first given until its key changes. */
const forEach = (site) => (list, item, key = (value, index) => `${index}__${JSON.stringify(value)}`) => {
  list.forEach((value, index) => within(`${key(value, index)}@${site}`, () => {
    const outer = fresh;
    fresh ||= !before.has(where);
    now.set(where, before.get(where) ?? [value, index]);
    item(...now.get(where));
    fresh = outer;
  }));
  return { onMove() {} };
};

/** A name ArkUI brings: a component when called, a set of constants when read. */
const builtIn = (name) => name === 'BuildProfile' ? { DEBUG: false } : new Proxy(function () {}, {
  apply: (_, __, args) => add(name, args),
  construct: () => ({}),
  get: (_, key) => `${name}.${String(key)}`,
});

/** `stored` has what a component inside a page takes from the app's storage, by the name of its field. */
const component = (stored) => (name, struct, watches, links) => Object.assign((props) => {
  const place = `${name}:${holder.children.length}`;
  const taken = Object.fromEntries(links.filter((link) => link in stored).map((link) => [link, stored[link]]));
  const { getUIContext } = shown;
  return add(name, [props]).$(() => within(place, () => {
    const existing = prevChildren.get(where);
    let inst;
    if (existing !== undefined && existing.constructor === struct) {
      inst = existing;
      Object.assign(inst, { getUIContext }, taken, props);
      tell(inst);
    } else {
      inst = Object.assign(new struct(), { getUIContext }, taken, props);
      inst.aboutToAppear?.();
      tell(inst);
    }
    nextChildren.set(where, inst);
    inst.build();
  }));
}, { struct: Object.assign(struct, { watches }) });

/** ArkTS as TypeScript: `Row(args) { ... }` becomes `Row(args).$(() => { ... })`, and a struct a class. */
function plain(source) {
  const code = blankComments(source);
  const edits = [];
  // A builder's own declaration has the same shape, so it is left out.
  for (const found of code.matchAll(/(?<!@Builder\s+(?:export\s+)?(?:private\s+|function\s+)?)\b[A-Z]\w*\(/g)) {
    const end = closing(code, found.index + found[0].length - 1);
    const open = end + 1 + /^\s*/.exec(code.slice(end + 1))[0].length;
    if (code[open] === '{') edits.push([open, open, '.$(() => '], [closing(code, open) + 1, closing(code, open) + 1, ')']);
  }
  for (const found of code.matchAll(/^(?:export )?struct (\w+) \{/gm)) {
    const open = found.index + found[0].length - 1;
    const end = closing(code, open) + 1;
    const watches = [...source.slice(open, end).matchAll(/@Watch\('(\w+)'\)\s+(?:private\s+)?(\w+)/g)]
      .map(([, method, name]) => [name, method]);
    const links = [...source.slice(open, end)
      .matchAll(/@Storage(?:Link|Prop)\(\w+\)\s+(?:@Watch\('\w+'\)\s+)?(?:private\s+)?(\w+)/g)].map(([, name]) => name);
    edits.push([found.index, open, `const ${found[1]} = component('${found[1]}', class `]);
    edits.push([end, end, `, ${JSON.stringify(watches)}, ${JSON.stringify(links)});`]);
  }
  // Only ArkTS reads the attributes in there.
  for (const found of code.matchAll(/\.stateStyles\(/g)) {
    edits.push([found.index, closing(code, found.index + found[0].length - 1) + 1, '']);
  }
  for (const found of code.matchAll(/@Styles\s+\w+\s*\(\s*\)\s*\{/g)) {
    edits.push([found.index, closing(code, found.index + found[0].length - 1) + 1, '']);
  }
  let out = '';
  let from = 0;
  for (const [start, end, text] of edits.sort((a, b) => a[0] - b[0])) {
    out += source.slice(from, start) + text;
    from = end;
  }
  return (out + source.slice(from))
    .replace(/^import\b[\s\S]*?;$/gm, '')
    .replace(/^export (?:type )?\{[^}]*\};$/gm, '')
    .replace(/^export /gm, '')
    .replace(/@[A-Z]\w*(?:\([^)]*\))?\s+/g, '')
    .replaceAll('$$this', 'this')
    .replace(/\bForEach\(/g, (_, site) => `forEach(${site})(`)
    // ArkUI invokes a parameterized menu builder only when the menu opens.
    .replace(/(\.bind(?:Context)?Menu\(\s*)(?=this\.[A-Z]\w*\()/g, '$1() => ')
    // Only a lone object literal is passed by reference.
    .replace(/\bthis\.([A-Z]\w*)\((?=[^){])/g, (_, name, site) => `builder(this, '${name}', ${site})(`);
}

// Fixtures often load the same pages with different dependencies. Share only the source
// transformation, never the injected scope, component classes or module state.
const prepared = new Map();

function prepare(source) {
  const cached = prepared.get(source);
  if (cached) return cached;
  const code = stripTypeScriptTypes(plain(source));
  const declared = [...code.matchAll(/^(?:const|let|(?:async\s+)?function|class) (\w+)/gm)].map(([, name]) => name);
  const names = [...new Set(code.match(/(?<![.\w])[A-Z]\w*/g))].filter(name => !declared.includes(name));
  const page = { code, declared, names };
  prepared.set(source, page);
  return page;
}

/**
 * What an `.ets` file declares, by name. What it imports from the app is given in `parts`, and in `stored` what is in
 * the app's storage for the components on a page.
 */
export function load(path, parts = {}, stored = {}) {
  const { code, declared, names } = prepare(readFileSync(new URL(path, ets), 'utf8'));
  const missing = names.filter((name) => !(name in parts) && !(name in globalThis));
  const scope = { minTouchRegion, ...parts, component: component(stored), builder, forEach, ...Object.fromEntries(missing.map((name) => [name, builtIn(name)])), TouchType: parts.TouchType ?? { Down: 0, Up: 1, Move: 2, Cancel: 3 } };
  if (/\/(UsageLimits(AccountPage|ResetSheet|Section)|YuyuUsage(Actions|Page))\.ets$/.test(path)) Object.assign(scope, usageNames);
  if (code.includes('usageNumberFont(') && !declared.includes('usageNumberFont')) {
    const numbers = load('theme/UsageNumbers.ets');
    scope.usageNumberFont = parts.usageNumberFont ?? numbers.usageNumberFont;
    scope.usageTracking = parts.usageTracking ?? numbers.usageTracking;
  }
  if (path === 'pages/Index.ets' && !scope.registerUsageNumbers) {
    scope.registerUsageNumbers = load('theme/UsageNumbers.ets', { $rawfile: parts.$rawfile }).registerUsageNumbers;
  }
  if (code.includes('showAppAlert(') && !declared.includes('showAppAlert') && !scope.showAppAlert) {
    const securityLock = parts.securityLock?.snapshot ? parts.securityLock : { snapshot: () => ({ locked: false }) };
    const backSteps = parts.backSteps ?? { notifyCover() {} };
    scope.showAppAlert = load('state/AppAlert.ets', { securityLock, backSteps }).showAppAlert;
  }
  for (const name of declared) delete scope[name];
  return new Function(...Object.keys(scope), `${code}\nreturn { ${declared.join(', ')} };`)(...Object.values(scope));
}

export function open({ struct }, props) {
  const page = Object.assign(new struct(), props);
  page.aboutToAppear?.();
  return page;
}

// What each page watches, as it was when the page was last drawn.
const seen = new WeakMap();

/** Tells a page, as ArkUI does, when what it watches was set since, or anything on it, such as on the store. */
function tell(page) {
  const { watches } = page.constructor;
  const last = seen.get(page);
  const held = watches.map(([name]) => [page[name], ...Object.values(Object(page[name]))]);
  seen.set(page, held);
  watches.forEach(([, method], at) => {
    if (last && (last[at].length !== held[at].length || last[at].some((value, i) => value !== held[at][i]))) page[method]();
  });
}

function draw(page) {
  tell(page);
  shown = page;
  fresh = !given.has(page);
  before = given.get(page) ?? new Map();
  now = new Map();
  given.set(page, now);
  const oldChildren = mounted.get(page) ?? new Map();
  const curChildren = new Map();
  prevChildren = oldChildren;
  nextChildren = curChildren;
  mounted.set(page, curChildren);
  const root = fill({ args: [], children: [] }, () => page.build());
  for (const [key, inst] of oldChildren) {
    if (curChildren.get(key) !== inst) inst.aboutToDisappear?.();
  }
  const appeared = nodes(root).filter((node) => node.fresh && node.set.onAppear);
  if (appeared.length === 0) return root;
  // What appears may change the page.
  for (const { set } of appeared) set.onAppear[0]();
  return draw(page);
}

const nodes = (node) => node.children.flatMap((child) => [child, ...nodes(child)]);

/** Every word and icon on the page as it is now. */
export const textOn = (page) => words(draw(page));

/** What was set on each component of a kind, for what comes from the system instead of from a press. */
export const all = (page, name) => nodes(draw(page)).filter((node) => node.name === name).map(({ set }) => set);
export const textNodes = (page) => nodes(draw(page)).filter((node) => node.name === 'Text').map(({ args, set }) => ({ text: String(args[0] ?? ''), set }));

/** A menu drawn by a builder. It is built each time it opens, so it keeps nothing from the last time. */
function menu(page, build) {
  const drawn = now;
  const savedPrev = prevChildren;
  const savedNext = nextChildren;
  before = new Map();
  now = new Map();
  prevChildren = new Map();
  nextChildren = new Map();
  try {
    return fill({ args: [], children: [] }, () => build.call(page));
  } finally {
    now = drawn;
    prevChildren = savedPrev;
    nextChildren = savedNext;
  }
}

/** What a user can press on the page as it is now, each by the words or icons on it. */
export function controls(page) {
  const found = [];
  const visit = (node) => {
    const { enabled, onClick, onChange, onSubmit, bindMenu, gesture, priorityGesture, onTouch } = node.set ?? {};
    if (enabled?.[0] === false) return;
    if (onClick) {
      const priNode = priorityGesture?.[0]?.node;
      const gNode = gesture?.[0]?.node;
      const groupNode = priNode?.name === 'GestureGroup' ? priNode : (gNode?.name === 'GestureGroup' ? gNode : undefined);
      const directHoldNode = gNode?.name === 'LongPressGesture' ? gNode : (priNode?.name === 'LongPressGesture' ? priNode : undefined);
      const directHold = directHoldNode?.set?.onAction?.[0];
      const directHoldArgs = directHoldNode?.args?.[0];
      let hold = directHold;
      let letGo = directHoldNode?.set?.onActionEnd?.[0];
      let drag;
      if (groupNode) {
        const lpNode = groupNode.args?.[1]?.node;
        const panNode = groupNode.args?.[2]?.node;
        hold = lpNode?.set?.onAction?.[0];
        letGo = lpNode?.set?.onActionEnd?.[0];
        drag = {
          priority: priNode === groupNode,
          mode: groupNode.args?.[0],
          longPressArgs: lpNode?.args?.[0],
          panArgs: panNode?.args?.[0],
          onAction: hold,
          onActionEnd: letGo,
          start: panNode?.set?.onActionStart?.[0],
          update: panNode?.set?.onActionUpdate?.[0],
          end: panNode?.set?.onActionEnd?.[0],
          cancel: panNode?.set?.onActionCancel?.[0],
          groupCancel: groupNode.set?.onCancel?.[0],
        };
      }
      const touchDown = onTouch?.[0] ? () => onTouch[0]({ type: 0 }) : undefined;
      found.push({ label: words(node), press: onClick[0], hold, letGo, drag, directHold, directHoldArgs, touchDown });
    }
    if (onSubmit) {
      found.push({ label: node.name, press: () => {
        onChange[0]('example.com');
        onSubmit[0]();
      } });
    }
    if (typeof bindMenu?.[0] === 'function') menu(page, bindMenu[0]).children.forEach(visit);
    else for (const item of bindMenu?.[0] ?? []) found.push({ label: item.value, press: item.action });
    node.children.forEach(visit);
  };
  visit(draw(page));
  return found;
}

/** What a long press offers, each by the words on it and what is noted beside them. */
export function offered(page) {
  const { set } = nodes(draw(page)).find((node) => node.set.bindContextMenu);
  return nodes(menu(page, set.bindContextMenu[0])).filter((node) => node.set.onClick).map((node) =>
    ({ label: words(node), note: node.args[0].labelInfo ?? '', press: node.set.onClick[0] }));
}

const words = ({ name, args, children }) =>
  [name === 'YuyuIcon' ? args[0].icon : name === 'MenuItem' ? args[0].content : typeof args[0] === 'string' ? args[0] : '', ...children.map(words)]
    .filter(Boolean).join(' ');

/** Every sheet the app opens: the file, the builder that fills it and how it is set up. */
export const sheetsIn = () => readdirSync(ets, { recursive: true }).filter((file) => file.endsWith('.ets')).flatMap((file) => {
  const code = blankComments(readFileSync(new URL(file, ets), 'utf8'));
  return [...code.matchAll(/\.bindSheet\(/g)].map(({ index }) => {
    const sheet = code.slice(index, closing(code, index + '.bindSheet'.length) + 1);
    return { file, content: /,\s*this\.(\w+)/.exec(sheet)[1], options: sheet };
  });
});

/** The live children, including state initialized by their actual parent and aboutToAppear. */
export function mountedComponents(page, component) {
  draw(page);
  return [...mounted.get(page).values()].filter(child => child instanceof component.struct);
}

export const mountedComponent = (page, component) => mountedComponents(page, component)[0];
