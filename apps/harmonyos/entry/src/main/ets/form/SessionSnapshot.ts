export type CardStatus = 'waiting' | 'running' | 'idle' | 'error';

export interface SessionRow {
  id: string;
  title: string;
  status: CardStatus;
  updatedAt: number;
}

export interface SessionSnapshot {
  ownerId?: string;
  status: 'noHosts' | 'offline' | 'empty' | 'sessions' | 'reading' | 'failed';
  updatedAt: number;
  rows: SessionRow[];
}

export const CARD_ROWS = 3;

export function validTime(time: number): boolean {
  return Number.isSafeInteger(time) && time >= 0 && time <= 8640000000000000;
}

export function validCardId(id: string): boolean {
  return typeof id === 'string' && id.length <= 512 && /^[^/\s]+\/\S+$/.test(id);
}

export function readSnapshot(raw: string): SessionSnapshot | null {
  try {
    const value = JSON.parse(raw) as SessionSnapshot;
    if (value.ownerId !== undefined && (typeof value.ownerId !== 'string' || !/^[0-9a-f]{16}$/.test(value.ownerId))) return null;
    if (value.status !== 'noHosts' && value.status !== 'offline' && value.status !== 'empty' &&
      value.status !== 'sessions' && value.status !== 'reading' && value.status !== 'failed') return null;
    if (!validTime(value.updatedAt) || !Array.isArray(value.rows) || value.rows.length > CARD_ROWS ||
      (value.status === 'sessions' && !value.rows.length) ||
      ((value.status === 'empty' || value.status === 'noHosts') && value.rows.length)) return null;
    const rows: SessionRow[] = [];
    for (const row of value.rows) {
      if (!validCardId(row.id) || typeof row.title !== 'string' || row.title.length > 120 ||
        !validTime(row.updatedAt) || (row.status !== 'waiting' && row.status !== 'running' &&
        row.status !== 'idle' && row.status !== 'error')) return null;
      rows.push({ id: row.id, title: row.title, status: row.status, updatedAt: row.updatedAt });
    }
    return { ownerId: value.ownerId, status: value.status, updatedAt: value.updatedAt, rows };
  } catch {
    return null;
  }
}
