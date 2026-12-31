import { sanitizeRemoteDesktopInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import type { RemoteDesktopInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import type { DesktopPaste, DesktopPasteReader } from './RemoteDesktopViewer';

const MAX_WAITING = 128;
const READ_TIMEOUT_MS = 10_000;
// Per axis, as accepted by sanitizeRemoteDesktopInputEvent.
const MAX_DELTA = 10_000;

interface WaitingPaste {
  kind: 'paste';
  platform: string;
  held: Promise<DesktopPaste | undefined>;
  image: () => boolean;
  target: number;
  revision: number;
}

type WaitingInput = RemoteDesktopInputEvent | WaitingPaste;

function delta(total: number): number {
  return Math.max(-MAX_DELTA, Math.min(MAX_DELTA, total));
}

// A paste and the input that follows it share one order, even across a second tap.
export class RemoteDesktopPasteQueue {
  private waiting: WaitingInput[] = [];
  private readonly reads = new Set<() => void>();
  // Each unsent down reserves a slot for its up, even if other input fills the queue.
  private readonly downs = new Map<string, RemoteDesktopInputEvent>();

  private room(): number {
    return MAX_WAITING - this.waiting.length - this.downs.size;
  }

  paste(platform: string, share: boolean, read: DesktopPasteReader, failed: () => void,
    target = 0, revision = 0): void {
    if (this.room() < 1) return;
    // Every gesture has its own short-lived system grant, even for the same copy.
    let image = false;
    const held = new Promise<DesktopPaste | undefined>(resolve => {
      const cancel = (): void => finish(undefined);
      const finish = (data?: DesktopPaste, failure = false): void => {
        if (!this.reads.delete(cancel)) return;
        clearTimeout(timer);
        image = share && !!data?.shareable && !data.text && !!data.image;
        resolve(data && !share ? { text: data.text, shareable: false } : data);
        if (failure) failed();
      };
      const fail = (): void => finish(undefined, true);
      const timer = setTimeout(fail, READ_TIMEOUT_MS);
      this.reads.add(cancel);
      try {
        read(() => this.reads.has(cancel)).then(data => finish(data), fail);
      } catch {
        fail();
      }
    });
    this.waiting.push({ kind: 'paste', platform, held, target, revision, image: () => image });
  }

  get hasImage(): boolean {
    return this.waiting.some(item => item.kind === 'paste' && item.image());
  }

  // A local paste advances the transfer ID without retiring later taps.
  // A remote clipboard change or a cancellation still invalidates them.
  advance(previous: number, revision: number): void {
    for (const item of this.waiting) {
      if (item.kind === 'paste' && item.revision === previous) item.revision = revision;
    }
  }

  input(value: RemoteDesktopInputEvent): void {
    const event = sanitizeRemoteDesktopInputEvent(value);
    if (!event) return;
    const last = this.waiting[this.waiting.length - 1];
    if (event.kind === 'mouseMove' && last?.kind === 'mouseMove') {
      this.waiting[this.waiting.length - 1] = event;
      return;
    }
    if (event.kind === 'mouseMoveRel' && last?.kind === 'mouseMoveRel') {
      last.dx += event.dx;
      last.dy += event.dy;
      return;
    }
    if (event.kind === 'wheel' && last?.kind === 'wheel') {
      last.deltaX += event.deltaX;
      last.deltaY += event.deltaY;
      last.x = event.x;
      last.y = event.y;
      return;
    }
    if (event.kind === 'key' || event.kind === 'mouseButton') {
      const id = event.kind === 'key' ? 'key:' + event.code : event.button;
      if (event.action === 'up') {
        if (!this.downs.delete(id)) return;
      } else if (event.action === 'down') {
        if (this.room() < (this.downs.has(id) ? 1 : 2)) return;
        this.downs.set(id, event);
      }
    }
    if (this.room() > 0) this.waiting.push(event);
  }

  next(): WaitingInput | undefined {
    const first = this.waiting[0];
    if (!first) return undefined;
    // Leave any excess at the front, ahead of the click or key that followed the motion.
    if (first.kind === 'mouseMoveRel') {
      const dx = delta(first.dx);
      const dy = delta(first.dy);
      if (dx !== first.dx || dy !== first.dy) {
        first.dx -= dx;
        first.dy -= dy;
        return { kind: 'mouseMoveRel', dx, dy };
      }
    } else if (first.kind === 'wheel') {
      const deltaX = delta(first.deltaX);
      const deltaY = delta(first.deltaY);
      if (deltaX !== first.deltaX || deltaY !== first.deltaY) {
        first.deltaX -= deltaX;
        first.deltaY -= deltaY;
        return { kind: 'wheel', deltaX, deltaY, x: first.x, y: first.y };
      }
    } else if (first.kind === 'key' || first.kind === 'mouseButton') {
      const id = first.kind === 'key' ? 'key:' + first.code : first.button;
      if (this.downs.get(id) === first) this.downs.delete(id);
    }
    return this.waiting.shift();
  }

  release(): void {
    // Only the unpaired downs (including repeats) after the last up are held.
    for (let i = this.waiting.length - 1; i >= 0 && this.downs.size; i--) {
      const event = this.waiting[i];
      if (event.kind !== 'key' && event.kind !== 'mouseButton') continue;
      const id = event.kind === 'key' ? 'key:' + event.code : event.button;
      if (event.action === 'up') this.downs.delete(id);
      if (event.action === 'down' && this.downs.has(id)) this.waiting.splice(i, 1);
    }
    this.downs.clear();
  }

  clear(): void {
    this.reads.forEach(cancel => cancel());
    this.downs.clear();
    this.waiting = [];
  }
}
