import { pasteboard } from '@kit.BasicServicesKit';
import { readDesktopImage, writeDesktopImage } from './DesktopImage';
import type { DesktopPaste } from './RemoteDesktopViewer';

function changeCount(board: pasteboard.SystemPasteboard): number | undefined {
  try { return board.getChangeCount() || undefined; } catch { return undefined; }
}

export function desktopChange(): number | undefined {
  return changeCount(pasteboard.getSystemPasteboard());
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
    if (fallback && active()) return { text: '', shareable: false, shortcut: true };
    throw new Error('Paste unavailable');
  }
  if (!active()) return undefined;
  const shareable = data.getProperty().shareOption === pasteboard.ShareOption.CROSSDEVICE;
  const text = data.hasType(pasteboard.MIMETYPE_TEXT_PLAIN) ? data.getPrimaryText() : '';
  if (!shareable) return undefined;
  if (text) return { text, shareable };
  const change = changeCount(board);
  if (before && change && change !== before) return undefined;
  return { text: '', shareable, change, image: current => readDesktopImage(data, current) };
}

export async function desktopWriteImage(bytes: Uint8Array, current: () => boolean): Promise<number | undefined> {
  await writeDesktopImage(bytes, current);
  return current() ? changeCount(pasteboard.getSystemPasteboard()) : undefined;
}
