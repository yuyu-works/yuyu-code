// Reads the desktop host's request contract and the requests this client makes, both as source text,
// so the two can be compared without a TypeScript compiler (these tests install no packages).

const OPEN = '([{';
const CLOSE = ')]}';

/** Blanks comments, keeping every offset, so the scanners below only meet strings and code. */
export function blankComments(source) {
  let out = '';
  for (let i = 0; i < source.length;) {
    const c = source[i];
    if (c === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) {
      const line = source[i + 1] === '/';
      let end = source.indexOf(line ? '\n' : '*/', i + 2);
      end = end < 0 ? source.length : line ? end : end + 2;
      out += source.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
    } else if (c === "'" || c === '"' || c === '`') {
      const end = stringEnd(source, i);
      out += source.slice(i, end);
      i = end;
    } else if (c === '/' && /[(,=:[!&|?{};\n]\s*$/.test(out.slice(-20))) {
      const regex = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[a-z]*/.exec(source.slice(i, i + 400));
      const end = i + (regex ? regex[0].length : 1);
      out += regex ? '0'.padEnd(end - i, ' ') : c;
      i = end;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function stringEnd(source, start) {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === quote) return i + 1;
    else if (quote === '`' && source[i] === '$' && source[i + 1] === '{') i = closing(source, i + 1);
    else if (quote !== '`' && source[i] === '\n') return i;
  }
  return source.length;
}

/** The offset of the bracket that closes the one at `start`. */
export function closing(source, start) {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (c === "'" || c === '"' || c === '`') i = stringEnd(source, i) - 1;
    else if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c) && --depth === 0) return i;
  }
  return source.length;
}

/** Splits at any of `separators` outside brackets and strings. Generic arguments count as brackets in types. */
export function split(source, separators, types = false) {
  const parts = [];
  let from = 0;
  for (let i = 0, angle = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "'" || c === '"' || c === '`') i = stringEnd(source, i) - 1;
    else if (OPEN.includes(c)) i = closing(source, i);
    else if (types && c === '<') angle++;
    else if (types && c === '>' && source[i - 1] !== '=') angle--;
    else if (angle === 0 && separators.includes(c)) {
      parts.push(source.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(source.slice(from));
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

const merge = (left, right) => new Map([...left, ...right]);

/** The types the host declares, by name, as source text, with the lists some of them pick their names from. */
function readTypes(sharedSources) {
  const declared = new Map();
  for (const source of sharedSources.map(blankComments)) {
    for (const found of source.matchAll(/^export interface (\w+)(?:\s+extends\s+([\w\s,]+?))?\s*\{/gm)) {
      const open = found.index + found[0].length - 1;
      const body = source.slice(open, closing(source, open) + 1);
      const type = [body, ...(found[2] ?? '').split(',').map((name) => name.trim()).filter(Boolean)].join(' & ');
      if (!declared.has(found[1])) declared.set(found[1], type);
    }
    for (const found of source.matchAll(/^export type (\w+) =/gm)) {
      const rest = source.slice(found.index + found[0].length);
      const end = rest.search(/\n(?=(?:export|const|type|interface|function|declare)\b)/);
      if (!declared.has(found[1])) declared.set(found[1], (end < 0 ? rest : rest.slice(0, end)).trim());
    }
    for (const [, name, list] of source.matchAll(/^export const (\w+) = \[([^\]]*)\] as const/gm)) {
      declared.set(`typeof ${name}`, list);
    }
  }
  return declared;
}

const members = (body) => split(body.slice(1, -1), ';\n', true).flatMap((member) => {
  const found = /^(?:readonly )?['"]?([\w.-]+)['"]?(\?)?\s*:([\s\S]*)$/.exec(member);
  return found ? [{ name: found[1], required: !found[2], type: found[3].trim() }] : [];
});

/** Members of a declared interface or intersection, following `extends` chains recursively. */
function typeMembers(written, declared, seen = new Set()) {
  if (!written) return [];
  const out = [];
  for (const part of split(written.trim(), '&', true)) {
    if (part.startsWith('{') && closing(part, 0) === part.length - 1) {
      out.push(...members(part));
    } else if (declared.has(part) && !seen.has(part)) {
      const next = new Set(seen);
      next.add(part);
      out.push(...typeMembers(declared.get(part), declared, next));
    }
  }
  return out;
}

/** The texts one of the host's types may have. */
export const choicesOf = (name, sharedSources) =>
  [...readTypes(sharedSources).get(name).matchAll(/'([^']+)'/g)].map((found) => found[1]);

/**
 * A value of one of the host's types as it would arrive, without the optional fields. Where any text will do it
 * is the path of the field, such as `conflicts.title`, so a test can tell which fields a page shows.
 */
export function sampleOf(name, sharedSources) {
  const declared = readTypes(sharedSources);
  const picked = (type) => {
    const list = /^\((typeof \w+)\)\[number\]$/.exec(declared.get(type));
    return list && [...declared.get(list[1]).matchAll(/'([^']+)'/g)].map((found) => found[1]);
  };
  const fill = (written, path) => {
    const [type] = split(written, '|', true);
    if (type === 'string') return path;
    if (type === 'number') return 1;
    if (type === 'boolean') return true;
    if (type.startsWith("'")) return type.slice(1, -1);
    if (type.endsWith('[]')) return [fill(type.slice(0, -2), path)];
    const field = /^(\w+)\['(\w+)'\]$/.exec(type);
    if (field) return fill(typeMembers(declared.get(field[1]), declared).find(({ name }) => name === field[2]).type, path);
    if (type.startsWith('{')) {
      return Object.fromEntries(members(type).filter(({ required }) => required)
        .map((member) => [member.name, fill(member.type, [path, member.name].filter(Boolean).join('.'))]));
    }
    const record = /^Record<(\w+), (\w+)>$/.exec(type);
    if (record) return Object.fromEntries(picked(record[1]).map((key) => [key, fill(record[2], `${path}.${key}`)]));
    return picked(type)?.[0] ?? fill(declared.get(type), path);
  };
  return fill(name, '');
}

/**
 * The host's methods, each with the shapes its params may take: a list of Map(name -> required).
 * `null` marks params this reader cannot resolve.
 */
export function readHostContract(sharedSources, contracts) {
  const declared = readTypes(sharedSources);

  const shapes = (written, seen = []) => {
    const type = written.trim();
    if (type === 'Record<string, never>') return [new Map()];
    if (type === 'void' || type === 'undefined' || type === 'null') return [new Map()];
    const union = split(type, '|', true);
    if (union.length > 1 || type.startsWith('|')) {
      const all = union.map((part) => shapes(part, seen));
      return all.includes(null) ? null : all.flat();
    }
    const parts = split(type, '&', true);
    if (parts.length > 1) {
      return parts.map((part) => shapes(part, seen)).reduce((left, right) =>
        left && right && left.flatMap((a) => right.map((b) => merge(a, b))));
    }
    if (type.startsWith('(') && closing(type, 0) === type.length - 1) return shapes(type.slice(1, -1), seen);
    if (type.startsWith('{') && closing(type, 0) === type.length - 1) {
      return [new Map(members(type).map(({ name, required }) => [name, required]))];
    }
    const generic = /^(Omit|Pick|Partial)<([\s\S]*)>$/.exec(type);
    if (generic) {
      const [target, names = ''] = split(generic[2], ',', true);
      const inner = shapes(target, seen);
      const listed = [...names.matchAll(/'(\w+)'/g)].map((name) => name[1]);
      return inner && inner.map((shape) => new Map([...shape]
        .filter(([name]) => generic[1] === 'Partial' || listed.includes(name) === (generic[1] === 'Pick'))
        .map(([name, required]) => [name, required && generic[1] !== 'Partial'])));
    }
    return declared.has(type) && !seen.includes(type) ? shapes(declared.get(type), [...seen, type]) : null;
  };

  const contract = new Map();
  for (const method of contracts.flatMap((name) => typeMembers(declared.get(name), declared))) {
    const params = members(method.type).find((member) => member.name === 'params');
    if (!contract.has(method.name)) contract.set(method.name, params ? shapes(params.type) : null);
  }
  return contract;
}

/** The keys an object literal sets: Map(name -> always set), or null when a spread hides some. */
function literalKeys(literal) {
  const keys = new Map();
  for (const part of split(literal.slice(1, -1), ',')) {
    if (part.startsWith('...')) {
      const literals = [...part.matchAll(/[?:(]\s*\{/g)].map((found) => found.index + found[0].length - 1);
      if (literals.length === 0) return null;
      for (const open of literals) {
        const inner = literalKeys(part.slice(open, closing(part, open) + 1));
        if (inner === null) return null;
        for (const name of inner.keys()) if (!keys.has(name)) keys.set(name, false);
      }
    } else {
      const name = /^(?:'([\w.]+)'|"([\w.]+)"|(\w+))\s*(?::|$)/.exec(part);
      if (!name) return null;
      keys.set(name[1] ?? name[2] ?? name[3], true);
    }
  }
  return keys;
}

const isLiteral = (text) => text.startsWith('{') && closing(text, 0) === text.length - 1;
const withoutCast = (text) => text.replace(/\s+as\s+[\w<>, |]+$/, '').trim();

/** The keys a local object ends up with: those it is declared with, and those assigned to it later. */
function variableKeys(body, name) {
  const found = [...body.matchAll(new RegExp(`\\b(?:const|let) ${name}\\b[^=;{]*=\\s*`, 'g'))].at(-1);
  if (!found) return null;
  const start = found.index + found[0].length;
  if (body[start] !== '{') return null;
  const end = closing(body, start);
  const keys = literalKeys(body.slice(start, end + 1));
  if (keys === null) return null;
  for (const set of body.slice(end).matchAll(new RegExp(`\\b${name}(?:\\.(\\w+)|\\['(\\w+)'\\])\\s*=(?!=)`, 'g'))) {
    if (!keys.has(set[1] ?? set[2])) keys.set(set[1] ?? set[2], false);
  }
  return keys;
}

/** The shapes a params builder returns, one per `return`; null when one cannot be read. */
function builderShapes(body) {
  const shapes = [];
  for (const found of body.matchAll(/\breturn\s+/g)) {
    const [value = ''] = split(body.slice(found.index + found[0].length), ';');
    const text = withoutCast(value);
    const keys = isLiteral(text) ? literalKeys(text) : /^\w+$/.test(text) ? variableKeys(body, text) : null;
    if (keys === null) return null;
    shapes.push(keys);
  }
  return shapes.length === 0 ? null : shapes;
}

/**
 * Every request sent with its method's name written out, as `{ file, line, method, shapes }`. `shapes` is
 * null when the params are not readable at the call: built from another object, or handed in by the caller.
 */
export function readClientRequests(files) {
  const sources = files.map(({ file, source }) => ({ file, source: blankComments(source) }));
  const builders = new Map();
  const constants = new Map();
  for (const { source } of sources) {
    for (const found of source.matchAll(/^export function (\w+)\(/gm)) {
      const args = closing(source, found.index + found[0].length - 1);
      const open = source.indexOf('{\n', args);
      builders.set(found[1], source.slice(open, closing(source, open) + 1));
    }
    for (const found of source.matchAll(/^export const (\w+)(?:: string)? = '(\w+\.\w+)'/gm)) {
      constants.set(found[1], found[2]);
    }
  }

  const requests = [];
  for (const { file, source } of sources) {
    for (const found of source.matchAll(/['"`](\w+(?:\.\w+)+)['"`]|\b[A-Z][A-Z_]+_METHOD\b/g)) {
      const method = found[1] ?? constants.get(found[0]);
      const open = method === undefined ? -1 : callStart(source, found.index);
      if (open < 0 || !SENDS.test(source.slice(Math.max(0, open - 80), open))) continue;
      // The params follow the argument that names the method, which may be a choice between two.
      const [, next] = split(source.slice(argumentStart(source, open, found.index), closing(source, open)), ',');
      const text = next === undefined ? 'null' : withoutCast(next);
      const shapes = paramShapes(text, enclosing(source, found.index), builders);
      requests.push({ file, line: source.slice(0, found.index).split('\n').length, method, shapes });
    }
  }
  return requests;
}

/** Include calls through wrappers, choices stored in variables, and the wire's action unions. */
export function clientMethodNames(files, known, requests = readClientRequests(files)) {
  const methods = new Set(requests.map(({ method }) => method));
  for (const { file, source: original } of files) {
    const source = blankComments(original);
    for (const [, method] of source.matchAll(/['"`](\w+(?:\.\w+)+)['"`]/g)) {
      if (known.has(method)) methods.add(method);
    }
    // LiveSessions builds names like `sessions.${method}` and 'artifacts.' + method.
    for (const match of source.matchAll(/\.request\(\s*(?:`(\w+)\.\$\{method\}`|['"](\w+)\.['"]\s*\+\s*method)/g)) {
      const prefix = match[1] ?? match[2];
      if (prefix === 'remoteDesktop') {
        for (const [, action] of source.matchAll(/\.legacy\(\s*['"](\w+)['"]/g)) methods.add(prefix + '.' + action);
        continue;
      }
      const signature = enclosing(source, match.index);
      const union = /\bmethod:\s*((?:['"]\w+['"]\s*\|\s*)*['"]\w+['"])/.exec(signature);
      if (!union) throw new Error(`${file}: unrecognized ${prefix} action`);
      for (const [, action] of union[1].matchAll(/['"](\w+)['"]/g)) methods.add(prefix + '.' + action);
    }
  }
  return methods;
}

/** The shapes the params written as `text` may take, in a method whose text so far is `body`. */
function paramShapes(text, body, builders) {
  if (text === 'null' || text === 'undefined') return [new Map()];
  const call = /^(\w+)\(/.exec(text);
  if (call) return builders.has(call[1]) ? builderShapes(builders.get(call[1])) : null;
  if (isLiteral(text) || /^\w+$/.test(text)) {
    const keys = isLiteral(text) ? literalKeys(text) : variableKeys(body, text);
    if (keys !== null) return [keys];
    const set = [...body.matchAll(new RegExp(`\\bconst ${text}\\b[^=;{]*=\\s*(?=\\w)`, 'g'))].at(-1);
    return set ? paramShapes(withoutCast(split(body.slice(set.index + set[0].length), ';')[0]), '', builders) : null;
  }
  const [, choices = '', ...more] = split(text, '?');
  const [left, right] = more.length > 0 ? [] : split(choices, ':').map((part) => paramShapes(part, body, builders));
  return left && right ? [...left, ...right] : null;
}

/** The functions that take a host method's name and its params: the wire's own and the pages' wrappers. */
const SENDS = /(?:[rR]equest|[rR]equestHost|[rR]pc|\.call|\binvoke)(?:<[^()]*>)?$/;

/** The offset of the bracket of the call that `at` is an argument of, or -1 when it is in none. */
function callStart(source, at) {
  for (let i = at - 1, depth = 0; i >= 0 && at - i < 2_000; i--) {
    if (CLOSE.includes(source[i])) depth++;
    else if (OPEN.includes(source[i]) && depth-- === 0) return source[i] === '(' ? i : -1;
  }
  return -1;
}

/** Where the argument that holds `at` starts, in the call whose bracket is at `open`. */
function argumentStart(source, open, at) {
  let start = open + 1;
  for (let i = open + 1; i < at; i++) {
    if (OPEN.includes(source[i])) i = closing(source, i);
    else if (source[i] === ',') start = i + 1;
  }
  return start;
}

/** The text of the method around `at`, up to `at`: from the last line indented as a class member. */
function enclosing(source, at) {
  const before = source.slice(0, at);
  const lines = before.slice(0, before.lastIndexOf('\n') + 1);
  const starts = [...lines.matchAll(/^(?: {2})?(?!(?:if|for|while|switch|try|return|const|let|await|void)\b)(?=[\w@])[^\n]*[({]$/gm)];
  return before.slice(starts.at(-1)?.index ?? 0);
}

/** Why the host would reject or ignore `shape`, or undefined when one of the host's shapes takes it. */
export function mismatch(shape, accepted) {
  const reasons = accepted.map((host) => {
    const unknown = [...shape.keys()].filter((name) => !host.has(name));
    const missing = [...host].filter(([name, required]) => required && shape.get(name) !== true).map(([name]) => name);
    return [
      ...unknown.map((name) => `sends unknown ${name}`),
      ...missing.map((name) => `${shape.has(name) ? 'may omit' : 'never sends'} required ${name}`),
    ];
  });
  return reasons.some((reason) => reason.length === 0)
    ? undefined
    : reasons.sort((a, b) => a.length - b.length)[0]?.join(', ');
}
