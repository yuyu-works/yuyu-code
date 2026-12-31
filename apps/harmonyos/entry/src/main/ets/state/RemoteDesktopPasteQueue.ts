import { sanitizeRemoteDesktopInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import type { RemoteDesktopInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import type { DesktopPaste, DesktopPasteReader } from './RemoteDesktopViewer';

const MAX_WAITING = 128;
const READ_TIMEOUT_MS = 10_000;
// Per axis, as accepted by sanitizeRemoteDesktopInputEvent.
const MAX_DELTA = 10_000;

interface PendingRead {
  change: number;
  held: Promise<DesktopPaste | undefined>;
}

interface WaitingPaste {
  kind: 'paste';
  platform: string;
  held: Promise<DesktopPaste | undefined>;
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
  private pending?: PendingRead;
  private readonly reads = new Set<() => void>();
  // Each unsent down reserves a slot for its up, even if other input fills the queue.
  private readonly downs = new Map<string, RemoteDesktopInputEvent>();

  private room(): number {
    return MAX_WAITING - this.waiting.length - this.downs.size;
  }

  paste(platform: string, share: boolean, read: DesktopPasteReader, failed: () => void,
    target = 0, revision = 0, change?: number): void {
    if (this.room() < 1) return;
    // Do not spend another grant on the same pending copy. A second text
    // paste still has a position in the input order, an image is sent once.
    if (change !== undefined && this.pending?.change === change) {
      const held = this.pending.held.then(data => data?.text ? data : undefined);
      this.waiting.push({ kind: 'paste', platform, held, target, revision });
      return;
    }
    const held = new Promise<DesktopPaste | undefined>(resolve => {
      const cancel = (): void => finish(undefined);
      const finish = (data?: DesktopPaste, failure = false): void => {
        if (!this.reads.delete(cancel)) return;
        clearTimeout(timer);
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
    if (change !== undefined) {
      this.pending = { change, held };
      void held.then(() => { if (this.pending?.held === held) this.pending = undefined; });
    }
    this.waiting.push({ kind: 'paste', platform, held, target, revision });
  }

  // Sending the earlier text clears image state locally. Keep later taps in
  // this queue valid without reviving reads retired by a remote change.
  afterText(previous: number, revision: number): void {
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
    this.downs.clear();
    this.waiting = this.waiting.filter(event => (event.kind !== 'key' && event.kind !== 'mouseButton') ||
      (event.action !== 'down' && event.action !== 'up'));
  }

  clear(): void {
    this.reads.forEach(cancel => cancel());
    this.downs.clear();
    this.waiting = [];
  }
}
