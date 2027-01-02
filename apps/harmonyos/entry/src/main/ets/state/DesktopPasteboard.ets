import { pasteboard } from '@kit.BasicServicesKit';
import { readDesktopImage, writeDesktopImage } from './DesktopImage';
import type { DesktopPaste } from './RemoteDesktopViewer';

const ALTERNATE_TEXT_MS = 300;

function changeCount(board: pasteboard.SystemPasteboard): number | undefined {
  try { return board.getChangeCount(); } catch { return undefined; }
}

export function desktopChange(): number | undefined {
  try { return changeCount(pasteboard.getSystemPasteboard()); } catch { return undefined; }
}

async function plainText(data: pasteboard.PasteData, active: () => boolean): Promise<string> {
  const type = pasteboard.MIMETYPE_TEXT_PLAIN;
  const primary = data.hasType(type) ? data.getPrimaryText() : '';
  if (primary) return primary;
  // One deadline for the entire copy. A slow provider must not hold the
  // input queue while the user clicks or types.
  let timer = -1;
  const deadline = new Promise<string>(resolve => {
    timer = setTimeout((): void => resolve(''), ALTERNATE_TEXT_MS);
  });
  try {
    return await Promise.race([alternateText(data, active), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function alternateText(data: pasteboard.PasteData, active: () => boolean): Promise<string> {
  const type = pasteboard.MIMETYPE_TEXT_PLAIN;
  let unavailable = false;
  const count = data.getRecordCount();
  for (let i = 0; i < count && active(); i++) {
    const record = data.getRecord(i);
    if (!record.getValidTypes([type]).length) continue;
    try {
      const text = await record.getData(type);
      if (typeof text === 'string' && text.length > 0) return text;
    } catch {
      unavailable = true;
    }
  }
  if (unavailable) throw new Error('Paste unavailable');
  return '';
}

// Clearing or expiring content may not increment getChangeCount().
export function watchDesktopClipboard(changed: () => void): () => void {
  const board = pasteboard.getSystemPasteboard();
  try {
    board.on('update', changed);
  } catch {
    changed();
    return (): void => {};
  }
  return (): void => {
    try { board.off('update', changed); } catch {}
  };
}

// Start the system read inside the user gesture. Leave photo decoding to the
// viewer so it can deduplicate, invalidate and cancel it independently of input.
export async function desktopPaste(active: () => boolean, fallback: boolean): Promise<DesktopPaste | undefined> {
  const board = pasteboard.getSystemPasteboard();
  const before = changeCount(board);
  let data: pasteboard.PasteData;
  try {
    data = await board.getData();
  } catch {
    // A keyboard event may not carry a temporary paste grant on this system.
    if (fallback && active()) return { text: '', shareable: false, keyboardDenied: true };
    throw new Error('Paste unavailable');
  }
  if (!active()) return undefined;
  const shareable = data.getProperty().shareOption === pasteboard.ShareOption.CROSSDEVICE;
  if (!shareable) return { text: '', shareable: false, notice: 'localOnly' };
  const text = await plainText(data, active);
  if (!active()) return undefined;
  // Text belongs to this tap's snapshot. Only images need a stable version
  // for deferred decoding and matching the computer's receipt.
  if (text) return { text, shareable };
  const change = changeCount(board);
  if (change !== before) return { text: '', shareable: false, notice: 'readFailed' };
  return { text: '', shareable, change, image: current => readDesktopImage(data, current) };
}

export async function desktopWriteImage(bytes: Uint8Array, current: () => boolean,
  written: (change: number) => void): Promise<number | undefined> {
  const before = desktopChange();
  let saved: number | undefined;
  await writeDesktopImage(bytes, current, (): void => {
    const change = desktopChange();
    if (before !== undefined && change === before + 1) {
      saved = change;
      written(change);
    }
  });
  return saved;
}
