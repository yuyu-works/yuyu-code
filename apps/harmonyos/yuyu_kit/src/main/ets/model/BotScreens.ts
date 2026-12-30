// Multi-screen Bot visibility coordinator, ported 1:1 from Kettu for iOS (BotScreens.swift, PR #134).
// Uses token-based screen claims and serialized `bots.show` transport calls to eliminate navigation
// race conditions and automatically resync visibility after disconnect/reconnect/resume.
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no Node/DOM globals).

export interface BotScreenTarget {
  botId: string;
  chatSessionId?: string;
}

export function botScreenTargetsEqual(
  a: BotScreenTarget | null,
  b: BotScreenTarget | null,
): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.botId === b.botId && (a.chatSessionId ?? undefined) === (b.chatSessionId ?? undefined);
}

interface BotScreenClaimEntry {
  screen: string;
  target: BotScreenTarget;
}

/**
 * Pure value-like state machine maintaining a stack of foreground Bot visibility claims keyed by
 * screen token. The top of the stack (last entry) is always the active foreground target.
 */
export class BotScreenClaims {
  private entries: BotScreenClaimEntry[] = [];

  /** Current foreground Bot target, or null when no Bot screen is visible. */
  active(): BotScreenTarget | null {
    if (this.entries.length === 0) return null;
    return this.entries[this.entries.length - 1].target;
  }

  /** Set of all Bot IDs currently claimed by any visible screen. */
  shownBotIds(): Set<string> {
    const ids = new Set<string>();
    for (let i = 0; i < this.entries.length; i++) {
      ids.add(this.entries[i].target.botId);
    }
    return ids;
  }

  /** Returns true if any foreground screen is currently viewing `botId`. */
  isShowing(botId: string): boolean {
    for (let i = 0; i < this.entries.length; i++) {
      if (this.entries[i].target.botId === botId) return true;
    }
    return false;
  }

  /** Registers or promotes `screen` to the top of the claim stack and returns the new active target. */
  appear(screen: string, botId: string, chatSessionId?: string): BotScreenTarget | null {
    const next: BotScreenClaimEntry[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      if (this.entries[i].screen !== screen) {
        next.push(this.entries[i]);
      }
    }
    const target: BotScreenTarget = chatSessionId !== undefined
      ? { botId, chatSessionId }
      : { botId };
    next.push({ screen, target });
    this.entries = next;
    return this.active();
  }

  /** Removes `screen` from the claim stack and returns the remaining active target (or null). */
  disappear(screen: string): BotScreenTarget | null {
    const next: BotScreenClaimEntry[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      if (this.entries[i].screen !== screen) {
        next.push(this.entries[i]);
      }
    }
    this.entries = next;
    return this.active();
  }
}

export interface BotShowTransport {
  showBot: (botId: string | null, chatSessionId?: string) => Promise<void>;
}

/**
 * Coordinates foreground Bot visibility across stacked pages and serializes `bots.show` RPCs:
 * - Prevents stale `onDisappear` events from clearing a newly pushed screen's visibility;
 * - Serializes every `bots.show` call onto a promise chain so concurrent updates never reorder;
 * - Tracks connection state and retries or resyncs automatically on reconnect/resume.
 */
export class BotScreens {
  private readonly transport: BotShowTransport;
  private readonly claims: BotScreenClaims = new BotScreenClaims();
  private connected: boolean = false;
  private syncedState: 'unknown' | 'sent' = 'unknown';
  private syncedTarget: BotScreenTarget | null = null;
  private generation: number = 0;
  private connectionGen: number = 0;
  private showTail: Promise<void> | null = null;

  constructor(transport: BotShowTransport) {
    this.transport = transport;
  }

  active(): BotScreenTarget | null {
    return this.claims.active();
  }

  shownBotIds(): Set<string> {
    return this.claims.shownBotIds();
  }

  isShowing(botId: string): boolean {
    return this.claims.isShowing(botId);
  }

  appear(screen: string, botId: string, chatSessionId?: string): void {
    this.claims.appear(screen, botId, chatSessionId);
    this.syncIfNeeded();
  }

  disappear(screen: string): void {
    this.claims.disappear(screen);
    this.syncIfNeeded();
  }

  disconnected(): void {
    this.connected = false;
  }

  /** Fresh connection: host starts with empty `shownBots`, so only send if a Bot screen is active. */
  reconnected(): void {
    this.connected = true;
    this.connectionGen += 1;
    this.syncedState = 'sent';
    this.syncedTarget = null;
    this.showTail = null;
    this.syncIfNeeded();
  }

  /** Resumed connection: resync whenever a Bot screen is active, changed offline, or prior sync failed. */
  resumed(): void {
    this.connected = true;
    if (this.claims.active() !== null || this.syncedState !== 'sent' || this.syncedTarget !== null) {
      this.syncedState = 'unknown';
      this.syncedTarget = null;
    }
    this.syncIfNeeded();
  }

  /** Awaits all queued `bots.show` calls to finish (for tests and deterministic teardown). */
  async flush(): Promise<void> {
    while (this.showTail !== null) {
      const tail = this.showTail;
      await tail;
      if (this.showTail === tail) break;
    }
  }

  private syncIfNeeded(): void {
    if (!this.connected) return;
    const target = this.claims.active();
    if (this.syncedState === 'sent' && botScreenTargetsEqual(this.syncedTarget, target)) {
      return;
    }
    this.syncedState = 'sent';
    this.syncedTarget = target;
    this.generation += 1;
    const currentGen = this.generation;
    const connGen = this.connectionGen;
    const previous = this.showTail;
    let tail: Promise<void> | null = null;
    const run = async (): Promise<void> => {
      if (previous !== null) {
        await previous;
        if (this.connectionGen !== connGen) return;
      }
      try {
        await this.transport.showBot(target !== null ? target.botId : null, target?.chatSessionId);
      } catch {
        // Mark unknown if no newer connection or visibility change superseded this generation, so reconnect/resume retries.
        if (this.connectionGen === connGen && this.generation === currentGen) {
          this.syncedState = 'unknown';
          this.syncedTarget = null;
        }
      } finally {
        if (this.showTail === tail) {
          this.showTail = null;
        }
      }
    };
    tail = run();
    this.showTail = tail;
  }
}
