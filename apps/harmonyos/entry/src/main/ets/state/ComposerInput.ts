import type { SessionCommand, SessionThread, ThreadEntry } from '../../../../../yuyu_kit/src/main/ets/index';

export interface FileCommand extends SessionCommand {
  qualifier: string;
  pluginId?: string;
}

export function sideQuestion(text: string): string | undefined {
  const match = /^\/btw(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match === null ? undefined : (match[1] ?? '').trim();
}

/** The host runs qualifier:name#pluginId when the qualifier itself is ambiguous. */
export function mergeComposerCommands(agent: SessionCommand[], files: FileCommand[],
  sideLabel?: string): SessionCommand[] {
  const seen = new Set<string>();
  const own = agent.filter((command: SessionCommand): boolean => {
    if (seen.has(command.name)) return false;
    seen.add(command.name);
    return true;
  });
  const commands: SessionCommand[] = [];
  if (sideLabel !== undefined && !seen.has('btw')) {
    seen.add('btw');
    commands.push({ name: 'btw', description: sideLabel });
  }
  const sources = new Set<string>();
  const names = new Map<string, number>();
  const qualified = new Map<string, number>();
  const unique: FileCommand[] = [];
  for (const file of files) {
    const source = JSON.stringify([file.pluginId ?? '', file.name]);
    if (sources.has(source)) continue;
    sources.add(source);
    unique.push(file);
    names.set(file.name, (names.get(file.name) ?? 0) + 1);
    const key = file.qualifier + ':' + file.name;
    qualified.set(key, (qualified.get(key) ?? 0) + 1);
  }
  for (const file of unique) {
    let name = file.name;
    if (seen.has(name) || (names.get(name) ?? 0) > 1) {
      name = file.qualifier + ':' + name;
      if (file.pluginId !== undefined && (seen.has(name) || (qualified.get(name) ?? 0) > 1)) {
        name += '#' + file.pluginId;
      }
    }
    commands.push({ name, description: file.description, inputHint: file.inputHint });
  }
  return commands.concat(own);
}

export function newSessionCommands(threads: Record<string, SessionThread>, hostId: string, agentId: string,
  defaults: SessionCommand[], files: FileCommand[]): SessionCommand[] {
  const agent: SessionCommand[] = [];
  if (hostId.length > 0 && agentId.length > 0) {
    for (const key of Object.keys(threads)) {
      const thread = threads[key];
      if (key !== thread.sessionId || !key.startsWith(hostId + '/') || thread.agentId !== agentId) continue;
      for (const command of thread.commands ?? []) agent.push(command);
    }
  }
  return mergeComposerCommands(agent.concat(defaults), files);
}

export interface SentText {
  id: string;
  text: string;
}

const HEADERS: string[] = [
  'Referenced sessions (the user picked these; read them with get_session / read_session_history and message them with send_message, using the exact id):',
  'Referenced sessions (the user picked these; read them with `get_session` / `read_session_history` and message them with `send_message`, using the exact id):',
  'Referenced project session (use `get_session`, `read_session_history`, or `send_message` with exact `id`):',
  'Referenced project sessions (use `get_session`, `read_session_history`, or `send_message` with exact `id`):',
];

function historyText(text: string): string {
  if (!text.includes('Referenced ')) return text;
  const lines = text.trimEnd().replace(/\r\n/g, '\n').split('\n');
  let header = lines.length - 1;
  while (header >= 0 && !HEADERS.includes(lines[header])) header--;
  if (header < 0 || header === lines.length - 1 || (header > 0 && lines[header - 1] !== '')) return text;
  for (let i = header + 1; i < lines.length; i++) {
    const match = /^- \[.+\]\(kettu:\/\/session\/([^)]*)\) \(`sessionId`: `([^`]+)`, `project`: `[^`]+`(?:, `host`: `[^`]+`)?(?:, `hostName`: `[^`]+`)?(?:, `status`: `[^`]+`)?\)$/.exec(lines[i]);
    try {
      if (match === null || decodeURIComponent(match[1]) !== match[2]) return text;
    } catch {
      return text;
    }
  }
  return lines.slice(0, header).join('\n').trimEnd();
}

/** The transcript is already ordered, including older pages and messages without a timestamp. */
export function inputHistory(entries: ThreadEntry[]): SentText[] {
  const rows: SentText[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind !== 'user' || entry.fromSessionId !== undefined || entry.fromBot !== undefined ||
      entry.fromHandoff !== undefined || entry.kettu || entry.kettuEvent !== undefined || entry.approval ||
      entry.id.startsWith('optimistic:')) continue;
    const text = historyText(entry.text ?? '');
    if (text.trim().length > 0) rows.push({ id: entry.id, text });
  }
  return rows;
}
