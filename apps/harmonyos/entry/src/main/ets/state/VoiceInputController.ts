export interface VoiceDraft {
  target: string;
  text: string;
  caret: number;
}

export interface VoiceListener {
  started(): void;
  result(text: string): void;
  complete(): void;
  failed(): void;
}

export interface VoiceEngine {
  start(listener: VoiceListener): void;
  finish(): void;
  cancel(): void;
  shutdown(): void;
}

interface VoiceInputPort {
  supported: boolean;
  request(): Promise<boolean>;
  create(): Promise<VoiceEngine>;
  canCapture(): boolean;
  draft(): VoiceDraft;
  insert(text: string, caret: number): void;
  changed(): void;
}

export type VoicePhase = 'idle' | 'permission' | 'preparing' | 'recording' | 'finishing' |
  'denied' | 'empty' | 'failed';

export class VoiceInputController {
  phase: VoicePhase = 'idle';
  seconds: number = 0;
  private port: VoiceInputPort;
  private generation: number = 0;
  private engine?: VoiceEngine;
  private timer: number = -1;
  private timeout: number = -1;

  constructor(port: VoiceInputPort) {
    this.port = port;
  }

  get showMicrophone(): boolean {
    return this.port.supported;
  }

  get active(): boolean {
    return this.phase === 'permission' || this.phase === 'preparing' ||
      this.phase === 'recording' || this.phase === 'finishing';
  }

  private current(id: number, original: VoiceDraft): boolean {
    if (id !== this.generation) return false;
    const draft = this.port.draft();
    if (!this.port.canCapture() || draft.target !== original.target || draft.text !== original.text) {
      this.cancel();
      return false;
    }
    return true;
  }

  async start(original: VoiceDraft = this.port.draft()): Promise<void> {
    if (!this.showMicrophone || this.active) return;
    const id = ++this.generation;
    this.phase = 'permission';
    if (!this.current(id, original)) return;
    this.port.changed();
    try {
      const allowed = await this.port.request();
      if (id !== this.generation) return;
      if (!allowed) {
        this.end('denied');
        return;
      }
      if (!this.current(id, original)) return;
      this.phase = 'preparing';
      this.port.changed();
      this.timeout = setTimeout((): void => this.fail(id), 12000);
      const engine = await this.port.create();
      if (!this.current(id, original)) {
        engine.shutdown();
        return;
      }
      this.engine = engine;
      let words = '';
      engine.start({
        started: (): void => {
          if (!this.current(id, original) || this.phase !== 'preparing') return;
          clearTimeout(this.timeout);
          this.phase = 'recording';
          const startedAt = Date.now();
          this.timer = setInterval((): void => {
            if (!this.current(id, original)) return;
            this.seconds = Math.floor((Date.now() - startedAt) / 1000);
            this.port.changed();
          }, 1000);
          this.timeout = setTimeout((): void => {
            if (id === this.generation) this.finish();
          }, 59000);
          this.port.changed();
        },
        result: (text: string): void => {
          // Long recognition delivers a separate final result for each clause.
          if (id === this.generation) words += text.trim();
        },
        complete: (): void => {
          if (!this.current(id, original)) return;
          if (words.length === 0) {
            this.end('empty', false);
            return;
          }
          const at = Math.min(original.caret < 0 ? original.text.length : original.caret, original.text.length);
          this.end('idle', false, (): void => {
            this.port.insert(original.text.slice(0, at) + words + original.text.slice(at), at + words.length);
          });
        },
        failed: (): void => this.fail(id),
      });
    } catch {
      this.fail(id);
    }
  }

  finish(): void {
    if (this.phase !== 'recording' || !this.engine) return;
    const id = this.generation;
    clearInterval(this.timer);
    clearTimeout(this.timeout);
    this.phase = 'finishing';
    this.timeout = setTimeout((): void => this.fail(id), 12000);
    this.port.changed();
    try {
      this.engine.finish();
    } catch {
      this.fail(id);
    }
  }

  interrupt(reason: 'inactive' | 'background' | 'locked'): void {
    // The system permission dialog takes focus before there is a recording.
    if (reason === 'inactive' && this.phase === 'permission') return;
    this.cancel();
  }

  cancel(): void {
    if (this.active) this.end('idle');
  }

  private fail(id: number): void {
    if (id === this.generation) this.end('failed');
  }

  private end(phase: VoicePhase, cancel: boolean = true, insert?: () => void): void {
    // Invalidate first: cancel and shutdown can themselves deliver callbacks.
    this.generation++;
    clearInterval(this.timer);
    clearTimeout(this.timeout);
    const engine = this.engine;
    this.engine = undefined;
    this.seconds = 0;
    this.phase = phase;
    if (engine) {
      if (cancel) {
        try { engine.cancel(); } catch { /* Already stopped. */ }
      }
      try { engine.shutdown(); } catch { /* Service may have exited. */ }
    }
    // Publish the result before the bar closes so its owner can switch directly to preview.
    try { insert?.(); } finally { this.port.changed(); }
  }
}
