// Opens an ArkUI page without ArkUI. Its state and methods run as they are; its layout becomes plain calls
// that note what is on screen, so a test can press what a user could. Sizes and colors mean nothing here.

import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { blankComments, closing } from './host-contract.mjs';

const ets = new URL('../../../entry/src/main/ets/', import.meta.url);

// What is being filled, and the page it is on.
let holder = { children: [] };
let shown;

// Where in its layout that is, and what the builders there were given the last time and this time.
const given = new WeakMap();
let where = '';
let before = new Map();
let now = new Map();

/** Puts a component on screen. Its attributes are noted by name, and `$` adds what it holds. */
function add(name, args) {
  const node = { name, args, set: {}, children: [] };
  holder.children.push(node);
  const chain = new Proxy({}, {
    get: (_, key) => key === 'set' ? node.set : (...values) => {
      if (key === '$') fill(node, values[0]);
      else if (key !== 'bindSheet') node.set[key] = values;
      else if (values[0]) fill(node, () => values[1].call(shown));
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

const forEach = (list, item, key = (value, index) => `${index}__${JSON.stringify(value)}`) =>
  list.forEach((value, index) => within(key(value, index), () => item(value, index)));

/** A name ArkUI brings: a component when called, a set of constants when read. */
const builtIn = (name) => name === 'ForEach' ? forEach : new Proxy(function () {}, {
  apply: (_, __, args) => add(name, args),
  construct: () => ({}),
  get: (_, key) => `${name}.${String(key)}`,
});

const component = (name, struct) => Object.assign((props) => {
  const place = `${name}:${holder.children.length}`;
  return add(name, [props]).$(() => within(place, () => Object.assign(new struct(), props).build()));
}, { struct });

/** ArkTS as TypeScript: `Row(args) { ... }` becomes `Row(args).$(() => { ... })`, and a struct a class. */
function plain(source) {
  const code = blankComments(source);
  const edits = [];
  // A builder's own declaration has the same shape, so it is left out.
  for (const found of code.matchAll(/(?<!@Builder\s+(?:private\s+)?)\b[A-Z]\w*\(/g)) {
    const end = closing(code, found.index + found[0].length - 1);
    const open = end + 1 + /^\s*/.exec(code.slice(end + 1))[0].length;
    if (code[open] === '{') edits.push([open, open, '.$(() => '], [closing(code, open) + 1, closing(code, open) + 1, ')']);
  }
  for (const found of code.matchAll(/^(?:export )?struct (\w+) \{/gm)) {
    const open = found.index + found[0].length - 1;
    edits.push([found.index, open, `const ${found[1]} = component('${found[1]}', class `]);
    edits.push([closing(code, open) + 1, closing(code, open) + 1, ');']);
  }
  // Only ArkTS reads the attributes in there.
  for (const found of code.matchAll(/\.stateStyles\(/g)) {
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
    .replace(/^export type \{[^}]*\};$/gm, '')
    .replace(/^export /gm, '')
    .replace(/@[A-Z]\w*(?:\([^)]*\))?\s+/g, '')
    .replaceAll('$$this', 'this')
    // Only a lone object literal is passed by reference.
    .replace(/\bthis\.([A-Z]\w*)\((?=[^){])/g, (_, name, site) => `builder(this, '${name}', ${site})(`);
}

/** What an `.ets` file declares, by name. What it imports from the app is given in `parts`. */
export function load(path, parts = {}) {
  const code = stripTypeScriptTypes(plain(readFileSync(new URL(path, ets), 'utf8')));
  const declared = [...code.matchAll(/^(?:const|let|function|class) (\w+)/gm)].map(([, name]) => name);
  const missing = [...new Set(code.match(/(?<![.\w])[A-Z]\w*/g))]
    .filter((name) => !declared.includes(name) && !(name in parts) && !(name in globalThis));
  const scope = { ...parts, component, builder, ...Object.fromEntries(missing.map((name) => [name, builtIn(name)])) };
  for (const name of declared) delete scope[name];
  return new Function(...Object.keys(scope), `${code}\nreturn { ${declared.join(', ')} };`)(...Object.values(scope));
}

export function open({ struct }, props) {
  const page = Object.assign(new struct(), props);
  page.aboutToAppear?.();
  return page;
}

function draw(page) {
  shown = page;
  before = given.get(page) ?? new Map();
  now = new Map();
  given.set(page, now);
  return fill({ args: [], children: [] }, () => page.build());
}

/** Every word and icon on the page as it is now. */
export const textOn = (page) => words(draw(page));

/** What was set on each component of a kind, for what comes from the system instead of from a press. */
export function all(page, name) {
  const found = [];
  const visit = (node) => {
    if (node.name === name) found.push(node.set);
    node.children.forEach(visit);
  };
  visit(draw(page));
  return found;
}

/** What a user can press on the page as it is now, each by the words or icons on it. */
export function controls(page) {
  const found = [];
  const visit = (node) => {
    const { enabled, onClick, onChange, onSubmit, bindMenu, gesture } = node.set ?? {};
    if (enabled?.[0] === false) return;
    if (onClick) {
      const held = gesture?.[0].set;
      found.push({ label: words(node), press: onClick[0], hold: held?.onAction?.[0], letGo: held?.onActionEnd?.[0] });
    }
    if (onSubmit) {
      found.push({ label: node.name, press: () => {
        onChange[0]('example.com');
        onSubmit[0]();
      } });
    }
    // A menu drawn by a builder has no list of items to press.
    for (const item of Array.isArray(bindMenu?.[0]) ? bindMenu[0] : []) found.push({ label: item.value, press: item.action });
    node.children.forEach(visit);
  };
  visit(draw(page));
  return found;
}

const words = ({ name, args, children }) =>
  [name === 'YuyuIcon' ? args[0].icon : typeof args[0] === 'string' ? args[0] : '', ...children.map(words)]
    .filter(Boolean).join(' ');
