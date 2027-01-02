import type { AsrFailure } from '../../../../../yuyu_kit/src/main/ets/voice/VolcengineAsrProtocol';

export interface VoiceDraft {
  /** Local draft key at microphone start. Desktop previews do not have one. */
  id?: string;
  /** Browsing history temporarily shows a different message above the stored draft. */
  storedText?: string;
  target: string;
  text: string;
  caret: number;
  systemOnce?: boolean;
}

export type KeepAccountVoice = (owner: string, id: string, before: string, text: string) => Promise<boolean>;
export type KeepVoice = (original: VoiceDraft, text: string) => void;

export interface VoiceIssue {
  kind: 'cloud' | 'system' | 'readError';
  reason?: AsrFailure;
}

export interface VoiceListener {
  started(): void;
  current(): boolean;
  cancelled(): void;
  interrupted?(): void;
  preview?(text: string): void;
  result(text: string, replace?: boolean): void;
  complete(): void;
  failed(reason?: AsrFailure): void;
}

export interface VoiceEngine {
  readonly timeoutFailure?: AsrFailure;
  start(listener: VoiceListener): void;
  finish(): void;
  cancel(): void;
  shutdown(): void;
}

interface VoiceInputPort {
  supported: boolean;
  request(): Promise<boolean>;
  beforeCapture?(): Promise<void>;
  create(): Promise<VoiceEngine>;
  canCapture(): boolean;
  draft(): VoiceDraft;
  insert(text: string, caret: number): void;
  interrupted?(original: VoiceDraft, text: string, owner?: string): void;
  changed(): void;
}

export type VoicePhase = 'idle' | 'permission' | 'preparing' | 'recording' | 'finishing' |
  'denied' | 'empty' | 'failed';

export class VoiceInputController {
  phase: VoicePhase = 'idle';
  seconds: number = 0;
  hasSpeech: boolean = false;
  failure?: AsrFailure;
  private words: string = '';
  private preview: string = '';
  private sendAfterInsert?: (text: string) => void;
  private original?: VoiceDraft;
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
    if (!this.port.canCapture() || draft.target !== original.target ||
      draft.id !== original.id || draft.text !== original.text || draft.storedText !== original.storedText) {
      this.interrupt('leave');
      return false;
    }
    return true;
  }

  async start(input: VoiceDraft = this.port.draft()): Promise<void> {
    if (!this.showMicrophone || this.active) return;
    // The page can reuse this bar and update its props before it disappears.
    const original: VoiceDraft = {
      id: input.id, target: input.target, text: input.text, storedText: input.storedText, caret: input.caret,
    };
    const id = ++this.generation;
    this.failure = undefined;
    this.original = original;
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
      if (this.port.beforeCapture) {
        await this.port.beforeCapture();
        if (!this.current(id, original)) return;
      }
      const engine = await this.port.create();
      if (!this.current(id, original)) {
        engine.shutdown();
        return;
      }
      this.engine = engine;
      engine.start({
        current: (): boolean => this.current(id, original),
        cancelled: (): void => { if (id === this.generation) this.cancel(); },
        interrupted: (): void => { if (id === this.generation) this.interrupt('inactive'); },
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
        preview: (text: string): void => {
          if (!this.current(id, original)) return;
          // Some recognizers clear the preview just before reporting a failure.
          const partial = text.trim();
          if (partial) this.preview = partial;
          this.updateSpeech(this.words.length > 0 || this.preview.length > 0);
        },
        result: (text: string, replace: boolean = false): void => {
          // System finals are clauses. Volcengine revises the entire transcript.
          if (!this.current(id, original)) return;
          const clause = text.trim();
          if (!clause) return;
          this.preview = '';
          this.words = replace ? clause : this.words + clause;
          this.updateSpeech(this.words.length > 0);
        },
        complete: (): void => {
          if (!this.current(id, original)) return;
          const words = this.words;
          if (words.length === 0) {
            if (this.preview && original.id && this.port.interrupted) this.keep('idle');
            else this.end('empty', false);
            return;
          }
          const send = this.sendAfterInsert;
          this.end('idle', false, (): void => this.insert(original, words, send));
        },
        failed: (reason?: AsrFailure): void => this.fail(id, reason),
      });
    } catch {
      this.fail(id);
    }
  }

  private updateSpeech(present: boolean): void {
    if (this.hasSpeech === present) return;
    this.hasSpeech = present;
    this.port.changed();
  }

  finish(send?: (text: string) => void): void {
    if (this.phase !== 'recording' || !this.engine) return;
    this.sendAfterInsert = send;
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

  interrupt(reason: 'inactive' | 'background' | 'locked' | 'leave'): void {
    // The system permission dialog takes focus before there is a recording.
    if (reason === 'inactive' && this.phase === 'permission') return;
    this.keep('idle');
  }

  /** Invalidate the recording and its pending send before the draft can trigger a redraw. */
  private keep(phase: 'idle' | 'failed', owner?: string): void {
    const original = this.original;
    if (!original || !this.active) return;
    const words = this.words + this.preview;
    this.end(phase, true, (): void => {
      if (!words) return;
      const at = this.insertionPoint(original);
      this.port.interrupted?.(original, original.text.slice(0, at) + words + original.text.slice(at), owner);
    });
  }

  cancel(): void {
    if (this.active) this.end('idle');
  }

  accountChanged(owner: string): void {
    this.keep('idle', owner);
  }

  private insertionPoint(original: VoiceDraft): number {
    return Math.min(original.caret < 0 ? original.text.length : original.caret, original.text.length);
  }

  private insert(original: VoiceDraft, words: string, send?: (text: string) => void): void {
    const at = this.insertionPoint(original);
    const text = original.text.slice(0, at) + words + original.text.slice(at);
    this.port.insert(text, at + words.length);
    send?.(text);
  }

  private fail(id: number, reason?: AsrFailure): void {
    const original = this.original;
    if (!original || !this.current(id, original)) return;
    this.failure = reason ?? this.engine?.timeoutFailure;
    if (this.port.interrupted && original.id) {
      this.keep('failed');
      return;
    }
    const words = this.words;
    this.end('failed', true, words && this.failure ? (): void => this.insert(original, words) : undefined);
  }

  private end(phase: VoicePhase, cancel: boolean = true, insert?: () => void): void {
    // Invalidate first: cancel and shutdown can themselves deliver callbacks.
    this.generation++;
    clearInterval(this.timer);
    clearTimeout(this.timeout);
    const engine = this.engine;
    this.engine = undefined;
    this.original = undefined;
    this.sendAfterInsert = undefined;
    this.hasSpeech = false;
    this.words = '';
    this.preview = '';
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
