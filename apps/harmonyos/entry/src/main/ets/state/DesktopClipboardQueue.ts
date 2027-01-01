const CLIPBOARD_WRITE_TIMEOUT_MS = 5000;

export interface ClipboardWriteJob {
  skipped?: () => void;
  isActive: () => boolean;
  write: () => Promise<void>;
  onStart: () => void;
  onSuccess: () => void;
  onFailure: () => void;
}

type ClipboardWriteOutcome = 'ok' | 'error' | 'timeout';

// The system pasteboard is shared across viewers and cannot cancel an in-flight write.
class DesktopClipboardQueue {
  private writing = false;
  private waiting?: ClipboardWriteJob;

  enqueue(job: ClipboardWriteJob): void {
    this.waiting?.skipped?.();
    this.waiting = job;
    if (this.writing) return;
    void this.drain();
  }

  cancel(job: ClipboardWriteJob): void {
    if (this.waiting === job) {
      this.waiting = undefined;
      job.skipped?.();
    }
  }

  private waitForWrite(work: Promise<void>): Promise<ClipboardWriteOutcome> {
    return new Promise<ClipboardWriteOutcome>((resolve): void => {
      let done: ((outcome: ClipboardWriteOutcome) => void) | undefined = resolve;
      const finish = (outcome: ClipboardWriteOutcome): void => {
        const cb = done;
        if (cb === undefined) return;
        done = undefined;
        clearTimeout(timer);
        cb(outcome);
      };
      const timer = setTimeout((): void => finish('timeout'), CLIPBOARD_WRITE_TIMEOUT_MS);
      work.then(
        (): void => finish('ok'),
        (): void => finish('error'),
      );
    });
  }

  private async drain(): Promise<void> {
    this.writing = true;
    try {
      while (this.waiting !== undefined) {
        const next = this.waiting;
        this.waiting = undefined;
        next.onStart();
        if (!next.isActive()) { next.skipped?.(); continue; }
        let outcome: ClipboardWriteOutcome;
        try {
          outcome = await this.waitForWrite(next.write());
        } catch {
          outcome = 'error';
        }
        if (outcome === 'ok') next.onSuccess();
        else next.onFailure();
      }
    } finally {
      this.writing = false;
    }
  }
}

export const sharedClipboardQueue = new DesktopClipboardQueue();
