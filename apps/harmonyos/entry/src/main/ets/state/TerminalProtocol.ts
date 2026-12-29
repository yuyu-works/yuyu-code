// Pure TS wire protocol builders & parsers for Pillar 4A — Interactive Terminals:
// All 10+ terminals.* RPCs (`list`, `create`, `rename`, `attach`, `input`, `resize`, `ack`,
// `kill`, `restart`, `takeOver`, `handBack`, `revokeAccess`, `sessions.runCommand`)
// + live `terminal.*` / `terminal` / `terminals.restarted` events.

import type {
  TerminalControlInfo,
  TerminalControlKind,
  TerminalInfoFull,
  TerminalOwnerInfo,
} from '../../../../../yuyu_kit/src/main/ets/index';

import { HostCallError, isUnsentHostRequest } from './HostSessions';

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(v: unknown, fallback: number = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function optNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function parseTerminalInfoFull(raw: unknown): TerminalInfoFull | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const id = str(o.id);
  if (id.length === 0) return null;
  const ownerObj = obj(o.owner);
  const owner: TerminalOwnerInfo | undefined = ownerObj !== undefined && str(ownerObj.agentId).length > 0
    ? {
      agentId: str(ownerObj.agentId),
      sessionId: str(ownerObj.sessionId),
      fromReply: ownerObj.fromReply === true ? true : undefined,
    }
    : undefined;
  const ctrlObj = obj(o.control);
  let control: TerminalControlInfo | undefined;
  if (ctrlObj !== undefined) {
    const rk = str(ctrlObj.kind);
    const kind: TerminalControlKind =
      rk === 'idle' || rk === 'agent' || rk === 'you' || rk === 'asks' ? rk : 'other';
    control = {
      kind,
      acting: typeof ctrlObj.acting === 'boolean' ? ctrlObj.acting : undefined,
      since: optNum(ctrlObj.since),
    };
  }
  const exitCode = optNum(o.exitCode);
  return {
    id,
    projectPath: str(o.projectPath),
    shell: str(o.shell),
    title: str(o.title),
    busy: o.busy === true,
    busyKnown: typeof o.busy === 'boolean' ? undefined : false,
    exitCode: exitCode !== undefined ? Math.round(exitCode) : undefined,
    createdAt: num(o.createdAt),
    sessionId: optStr(o.sessionId),
    owner,
    control,
    waiting: optStr(o.waiting),
    givenName: optStr(o.name),
    namedBy: optStr(o.namedBy),
    agentAllowed: typeof o.agentAllowed === 'boolean' ? o.agentAllowed : undefined,
    agentAsks: typeof o.agentAsks === 'boolean' ? o.agentAsks : undefined,
  };
}

export function terminalWriteUnsent(error: unknown): boolean {
  return error instanceof Error && isUnsentHostRequest(error);
}

// HostLink cancels one-shot writes on drop. HostSessions also rejects pending calls on a fresh session.
export function terminalWriteUnconfirmed(error: unknown): boolean {
  if (error instanceof HostCallError || terminalWriteUnsent(error)) return false;
  const reason = str(obj(error)?.code) || (error instanceof Error ? error.message : str(error));
  return reason === 'host_restarted' || reason === 'Request cancelled' ||
    reason === 'transport' || reason === 'invalid_message';
}

export function parseTerminalInfoList(raw: unknown): TerminalInfoFull[] {
  if (!Array.isArray(raw)) throw new Error('Malformed terminal list');
  const out: TerminalInfoFull[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = parseTerminalInfoFull(raw[i]);
    if (parsed !== null) out.push(parsed);
  }
  if (raw.length > 0 && out.length === 0) throw new Error('Malformed terminal list');
  return out;
}

export function parseTerminalAttachReplay(raw: unknown): string {
  const o = obj(raw);
  return str(o?.replay);
}

// MARK: - Exact Wire RPC Params Builders (all 10+ terminals.* RPCs)

export function buildTerminalsListParams(projectPath?: string): Object {
  return projectPath !== undefined && projectPath.length > 0 ? { projectPath } : {};
}

export function buildTerminalsCreateParams(
  projectPath: string,
  cols: number,
  rows: number,
  sessionId?: string,
  folder?: string,
  commandText?: string,
  commandRun: boolean = false,
): Object {
  const out: WireObject = {
    projectPath,
    cols: Math.max(20, Math.min(1000, Math.floor(cols))),
    rows: Math.max(8, Math.min(500, Math.floor(rows))),
  };
  if (sessionId !== undefined && sessionId.length > 0) out.sessionId = sessionId;
  if (folder !== undefined && folder.length > 0) out.folder = folder;
  if (commandText !== undefined && commandText.length > 0) {
    out.command = { text: commandText, run: commandRun };
  }
  return out;
}

export function buildTerminalsAttachParams(id: string): Object {
  return { id };
}

export function buildTerminalsInputParams(id: string, data: string): Object {
  return { id, data };
}

export function buildTerminalsResizeParams(id: string, cols: number, rows: number): Object {
  return {
    id,
    cols: Math.max(20, Math.min(1000, Math.floor(cols))),
    rows: Math.max(8, Math.min(500, Math.floor(rows))),
  };
}

export function buildTerminalsAckParams(id: string, chars: number): Object {
  return { id, chars: Math.max(0, Math.floor(chars)) };
}

export function buildTerminalsIdParams(id: string): Object {
  return { id };
}

export function buildTerminalsRenameParams(id: string, name: string): Object {
  return { id, name };
}

export function buildRunCommandParams(sessionId: string, command: string, notify: boolean): Object {
  return { sessionId, command, notify };
}

export function buildTerminalsRevokeAccessParams(sessionId: string, terminalId: string): Object {
  return { sessionId, terminalId };
}

// MARK: - The terminals of one session

/** The session a terminal serves, as the computer tells: its own, else the one whose agent started it. */
export function terminalSessionOf(info: TerminalInfoFull): string {
  return info.sessionId ?? info.owner?.sessionId ?? '';
}

/** Those of `list` that serve `sessionId`. */
export function terminalsOfSession(list: TerminalInfoFull[], sessionId: string): TerminalInfoFull[] {
  if (sessionId.length === 0) return [];
  return list.filter((t: TerminalInfoFull): boolean => terminalSessionOf(t) === sessionId);
}

/**
 * `list` after the computer told of `info`. The computer tells of every terminal it has, so with
 * `onlySession` one of another session is not added.
 */
export function withTerminalInfo(
  list: TerminalInfoFull[],
  info: TerminalInfoFull,
  onlySession: string | null = null,
): TerminalInfoFull[] {
  const known = list.some((t: TerminalInfoFull): boolean => t.id === info.id);
  if (known) return list.map((t: TerminalInfoFull): TerminalInfoFull => (t.id === info.id ? info : t));
  if (onlySession !== null && terminalsOfSession([info], onlySession).length === 0) return list;
  return list.concat([info]);
}

// MARK: - Live Terminal Events

export type TerminalWireEventKind =
  | 'terminal.data'
  | 'terminal.replay'
  | 'terminal.info'
  | 'terminal.removed'
  | 'terminal.allowed'
  | 'terminals.restarted';

export interface TerminalWireEvent {
  kind: TerminalWireEventKind;
  id?: string;
  data?: string;
  replay?: string;
  info?: TerminalInfoFull;
  allowed?: boolean;
  restartedIds?: string[];
}

export function parseTerminalWireEvent(type: string, raw: unknown): TerminalWireEvent | null {
  const o = obj(raw);
  if (o === undefined) return null;
  if (type === 'terminal.data') {
    const id = str(o.id);
    return id.length > 0 ? { kind: 'terminal.data', id, data: str(o.data) } : null;
  }
  if (type === 'terminal.replay') {
    const id = str(o.id);
    return id.length > 0 ? { kind: 'terminal.replay', id, replay: str(o.replay) } : null;
  }
  if (type === 'terminal.info') {
    const info = parseTerminalInfoFull(o.info);
    return info !== null ? { kind: 'terminal.info', id: info.id, info } : null;
  }
  if (type === 'terminal.removed') {
    const id = str(o.id);
    return id.length > 0 ? { kind: 'terminal.removed', id } : null;
  }
  if (type === 'terminal' && typeof o.allowed === 'boolean') {
    return { kind: 'terminal.allowed', allowed: o.allowed };
  }
  if (type === 'terminals.restarted') {
    const ids: string[] = [];
    if (Array.isArray(o.ids)) {
      for (let i = 0; i < o.ids.length; i++) {
        if (typeof o.ids[i] === 'string') ids.push(o.ids[i] as string);
      }
    }
    return { kind: 'terminals.restarted', restartedIds: ids };
  }
  return null;
}
