import type { RemoteDesktopInputEvent } from '../../../../../yuyu_kit/src/main/ets/index';
import type { DesktopPaste } from './RemoteDesktopViewer';

interface WaitingPaste {
  kind: 'paste';
  platform: string;
  held: Promise<DesktopPaste | undefined>;
}

type WaitingInput = RemoteDesktopInputEvent | WaitingPaste;

// A paste and the input that follows it share one order, even across a second tap.
export class RemoteDesktopPasteQueue {
  private waiting: WaitingInput[] = [];

  paste(platform: string, held: Promise<DesktopPaste | undefined>): void {
    this.waiting.push({ kind: 'paste', platform, held });
  }

  input(event: RemoteDesktopInputEvent): void {
    this.waiting.push(event);
  }

  next(): WaitingInput | undefined {
    return this.waiting.shift();
  }

  release(): void {
    this.waiting = this.waiting.filter(event => (event.kind !== 'key' && event.kind !== 'mouseButton') ||
      (event.action !== 'down' && event.action !== 'up'));
  }

  clear(): void {
    this.waiting = [];
  }
}
