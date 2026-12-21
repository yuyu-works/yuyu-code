// Lightweight ArkTS-native code syntax tokenizer and language detection for code blocks and diffs.

export type SyntaxTokenKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'type';

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

export type CodeLanguage =
  | 'typescript'
  | 'tsx'
  | 'javascript'
  | 'kotlin'
  | 'java'
  | 'swift'
  | 'python'
  | 'go'
  | 'rust'
  | 'json'
  | 'yaml'
  | 'bash'
  | 'css'
  | 'html'
  | 'markdown'
  | 'sql'
  | 'c'
  | 'cpp';

/** Infers a syntax language from a POSIX or Windows file path, or null when unrecognized. */
export function codeLanguageFromPath(path: string): CodeLanguage | null {
  const normalized = path.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const fileName = (slash >= 0 ? normalized.slice(slash + 1) : normalized).toLowerCase();
  if (fileName.length === 0) return null;
  const dot = fileName.lastIndexOf('.');
  const ext = dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1) : '';
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
    case 'ets':
      return 'typescript';
    case 'tsx':
      return 'tsx';
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript';
    case 'kt':
    case 'kts':
      return 'kotlin';
    case 'java':
      return 'java';
    case 'swift':
      return 'swift';
    case 'py':
    case 'pyi':
      return 'python';
    case 'go':
      return 'go';
    case 'rs':
      return 'rust';
    case 'json':
    case 'jsonc':
    case 'json5':
    case 'jsonl':
      return 'json';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
      return 'bash';
    case 'css':
    case 'scss':
    case 'less':
      return 'css';
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
      return 'html';
    case 'md':
    case 'markdown':
    case 'mdx':
      return 'markdown';
    case 'sql':
      return 'sql';
    case 'c':
    case 'h':
      return 'c';
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
    case 'hxx':
    case 'hh':
      return 'cpp';
    default:
      switch (fileName) {
        case '.bashrc':
        case '.zshrc':
        case '.profile':
        case '.bash_profile':
        case 'makefile':
        case 'dockerfile':
          return 'bash';
        default:
          return null;
      }
  }
}

/** Infers a syntax language from a Markdown code-fence label, or null when unrecognized. */
export function codeLanguageFromFence(language: string | null | undefined): CodeLanguage | null {
  if (!language) return null;
  const key = language.trim().toLowerCase();
  if (key.length === 0) return null;
  switch (key) {
    case 'ts':
    case 'mts':
    case 'cts':
    case 'ets':
    case '.ets':
    case 'arkts':
    case 'typescript':
      return 'typescript';
    case 'tsx':
      return 'tsx';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
    case 'javascript':
      return 'javascript';
    case 'kt':
    case 'kts':
    case 'kotlin':
      return 'kotlin';
    case 'java':
      return 'java';
    case 'swift':
      return 'swift';
    case 'py':
    case 'python':
    case 'python3':
      return 'python';
    case 'go':
    case 'golang':
      return 'go';
    case 'rs':
    case 'rust':
      return 'rust';
    case 'json':
    case 'jsonc':
    case 'json5':
      return 'json';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'shell':
    case 'console':
    case 'terminal':
      return 'bash';
    case 'css':
    case 'scss':
    case 'less':
      return 'css';
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
      return 'html';
    case 'md':
    case 'markdown':
    case 'mdx':
      return 'markdown';
    case 'sql':
    case 'sqlite':
    case 'postgres':
    case 'postgresql':
    case 'mysql':
      return 'sql';
    case 'c':
      return 'c';
    case 'c++':
    case 'cpp':
    case 'cxx':
    case 'cc':
    case 'hpp':
      return 'cpp';
    default:
      return null;
  }
}

const KEYWORDS = new Set<string>([
  'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'declare', 'default', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for',
  'from', 'func', 'function', 'go', 'guard', 'if', 'impl', 'implements', 'import', 'in',
  'instanceof', 'interface', 'let', 'match', 'mut', 'namespace', 'new', 'nil', 'null', 'of',
  'override', 'package', 'private', 'protected', 'pub', 'public', 'readonly', 'return', 'static',
  'struct', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined',
  'val', 'var', 'void', 'while', 'yield',
]);

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

export function tokenizeCodeLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line.charAt(i);
    // Single-line comments (// or #)
    if ((ch === '/' && line.charAt(i + 1) === '/') || (ch === '#' && i === 0)) {
      tokens.push({ kind: 'comment', text: line.slice(i) });
      break;
    }
    // Decorators / annotations (@Entry, @Component, @State)
    if (ch === '@' && i + 1 < line.length && isIdentStart(line.charAt(i + 1))) {
      let j = i + 2;
      while (j < line.length && isIdentPart(line.charAt(j))) {
        j += 1;
      }
      tokens.push({ kind: 'type', text: line.slice(i, j) });
      i = j;
      continue;
    }
    // Quoted strings
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line.charAt(j) === '\\') {
          j += 2;
          continue;
        }
        if (line.charAt(j) === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'string', text: line.slice(i, j) });
      i = j;
      continue;
    }
    // Numeric literals
    if (isDigit(ch)) {
      let j = i + 1;
      while (j < line.length && (isDigit(line.charAt(j)) || line.charAt(j) === '.' || line.charAt(j) === '_')) {
        j += 1;
      }
      tokens.push({ kind: 'number', text: line.slice(i, j) });
      i = j;
      continue;
    }
    // Identifiers, keywords, and PascalCase types
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < line.length && isIdentPart(line.charAt(j))) {
        j += 1;
      }
      const word = line.slice(i, j);
      const firstCode = word.charCodeAt(0);
      if (KEYWORDS.has(word)) {
        tokens.push({ kind: 'keyword', text: word });
      } else if (firstCode >= 65 && firstCode <= 90 && word.length > 1) {
        tokens.push({ kind: 'type', text: word });
      } else {
        tokens.push({ kind: 'plain', text: word });
      }
      i = j;
      continue;
    }
    // Accumulate punctuation & whitespace
    let j = i + 1;
    while (
      j < line.length &&
      !isIdentStart(line.charAt(j)) &&
      !isDigit(line.charAt(j)) &&
      line.charAt(j) !== '@' &&
      line.charAt(j) !== '"' &&
      line.charAt(j) !== "'" &&
      line.charAt(j) !== '`' &&
      !(line.charAt(j) === '/' && line.charAt(j + 1) === '/')
    ) {
      j += 1;
    }
    tokens.push({ kind: 'plain', text: line.slice(i, j) });
    i = j;
  }
  return tokens;
}
