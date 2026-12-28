// The host keeps long commands in rawInput and stores a shell wrapper or UTF-16 argument lengths.
interface CommandReference {
  prefix?: string;
  suffix?: string;
  lengths?: number[];
}

interface CommandFields {
  command?: string | string[] | CommandReference;
  cwd?: string;
}

interface CommandContext {
  command?: string;
  detail: string;
  complete: boolean;
}

const SENSITIVE = /api[_-]?key|secret|token|passw(?:or)?d|pwd|credential|private[_-]?key|access[_-]?key|authorization|cookie|yuyu-session-proof/i;
const SECRET_VALUE = /(?:Bearer|Basic|--token|--password)\s+|-----BEGIN .*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|yc[ar]_)[\w-]{12}|(?:AKIA|ASIA)[\dA-Z]{16}|eyJ[\w-]+\.eyJ|:\/\/[^/ ]+:[^/ ]+@|[?&](?:sig|sign|signature|code|state|code_challenge|x-(?:amz|goog|oss|cos)-signature|auth_key)=/i;

const VISIBLE_ENVIRONMENT = new Set<string>([
  'PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_OPTIONS', 'NODE_ENV', 'PYTHONPATH', 'HOME', 'SHELL',
  'LANG', 'TERM', 'TZ', 'CI', 'DEBUG',
]);

function maskEnvironment(key: string, value: Object | null): Object | null {
  if (key === '' && value !== null && typeof value === 'object') return value;
  if (typeof value !== 'string' ||
    !(VISIBLE_ENVIRONMENT.has(key) || key.startsWith('DYLD_') || key.startsWith('LC_'))) return '<redacted>';
  return maskValue(key, value);
}

function maskValue(key: string, value: Object | null): Object | null {
  if (/^(env|environment)([_-]?(vars|variables))?$/i.test(key)) {
    if (value === null || typeof value !== 'object') return '<redacted>';
    return JSON.parse(JSON.stringify(value, maskEnvironment)) as Object;
  }
  if (SENSITIVE.test(key)) return '<redacted>';
  if (typeof value === 'string' && (SECRET_VALUE.test(value) || SENSITIVE.test(value) && /[:=]/.test(value))) {
    return '<redacted>';
  }
  return value;
}

function expandCommand(fields: CommandFields, raw: string): boolean {
  const ref = fields.command;
  if (typeof ref === 'string') return ref.trim().length > 0;
  if (Array.isArray(ref)) {
    return ref.length > 0 && ref.every((item: string) => typeof item === 'string') && ref[0].trim().length > 0;
  }
  if (!ref || typeof ref !== 'object' || raw.trim().length === 0) return false;
  if (typeof ref.prefix === 'string' && typeof ref.suffix === 'string' && Object.keys(ref).length === 2) {
    fields.command = ref.prefix + raw + ref.suffix;
    return true;
  }
  if (!Array.isArray(ref.lengths) || Object.keys(ref).length !== 1) return false;
  const args: string[] = [];
  let offset = 0;
  for (const length of ref.lengths) {
    if (!Number.isInteger(length) || length < 0 || offset + length > raw.length) return false;
    args.push(raw.slice(offset, offset + length));
    offset += length + 1;
  }
  if (args.length === 0 || args.join(' ') !== raw) return false;
  fields.command = args;
  return true;
}

export function commandContext(input: string, raw?: string): CommandContext {
  const cut = input.endsWith('\n…');
  try {
    const fields = JSON.parse(cut ? input.split('\n', 1)[0] : input) as CommandFields;
    if (fields && expandCommand(fields, raw ?? '')) {
      // Codex read, search and list actions can carry the whole command only here.
      const standalone = raw === undefined && typeof fields.cwd === 'string' && fields.cwd.trim().length > 0 &&
        maskValue('cwd', fields.cwd) === fields.cwd;
      const command = standalone ? JSON.stringify(fields.command) : undefined;
      const complete = !cut && (standalone || (raw ?? '').trim().length > 0);
      // Mask nested values before composing the review text. Never display a clipped JSON tail.
      const extra = command === undefined && fields.command !== raw ? JSON.stringify(fields.command) : '';
      fields.command = undefined;
      let detail = JSON.stringify(fields, maskValue);
      if (extra.length > 0) detail = '{"command":' + extra + (detail === '{}' ? '}' : ',' + detail.slice(1));
      return { command, detail: detail === '{}' ? '' : detail, complete };
    }
  } catch {
    // Unreadable context must not become an ordinary command.
  }
  return { detail: '', complete: false };
}
