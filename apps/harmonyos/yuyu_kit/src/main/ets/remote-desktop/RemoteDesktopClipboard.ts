import type { DesktopEvent } from './RemoteDesktopClient';

// A UTF-16 unit can cost six bytes in the 64 KiB JSON control message.
const PART_CHARS = 10_000;
const MAX_CHARS = 1_000_000;
const MAX_PARTS = Math.ceil(MAX_CHARS / (PART_CHARS - 1));

export type RemoteDesktopClipboardPart = {
  type: 'clipboard';
  id: number;
  part: number;
  parts: number;
  text: string;
  paste: true;
};

function split(id: number, text: string): RemoteDesktopClipboardPart[] {
  const pieces: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + PART_CHARS, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    pieces.push(text.slice(start, end));
    start = end;
  }
  return pieces.map((piece, part): RemoteDesktopClipboardPart => ({
    type: 'clipboard', id, part, parts: pieces.length, text: piece, paste: true,
  }));
}

export class RemoteDesktopClipboardShare {
  private nextId = 0;
  private both?: string;
  private comingId = -1;
  private count = 0;
  private pieces: string[] = [];

  reset(): void {
    this.both = undefined;
    this.comingId = -1;
    this.pieces = [];
  }

  // Only after the last send or the local pasteboard write succeeds.
  took(text: string): void {
    this.both = text;
  }

  paste(text: string, shareable: boolean): RemoteDesktopClipboardPart[] | 'shortcut' | 'type' | 'long' {
    if (text.length > MAX_CHARS) return 'long';
    if (!shareable || !text) return 'type';
    if (text === this.both) return 'shortcut';
    return split(this.nextId++, text);
  }

  receive(message: DesktopEvent): string | undefined {
    const id = message.id;
    const part = message.part;
    const parts = message.parts;
    const text = message.text;
    if (message.type !== 'clipboard' || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 ||
      typeof parts !== 'number' || !Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS ||
      typeof part !== 'number' || !Number.isInteger(part) || part < 0 || part >= parts ||
      typeof text !== 'string' || !text.length || text.length > PART_CHARS) return undefined;
    if (part === 0) {
      this.reset();
      this.comingId = id;
      this.count = parts;
    }
    if (id !== this.comingId || parts !== this.count || part !== this.pieces.length) return undefined;
    this.pieces.push(text);
    if (this.pieces.length !== parts) return undefined;
    const whole = this.pieces.join('');
    this.reset();
    return whole.length <= MAX_CHARS ? whole : undefined;
  }
}
