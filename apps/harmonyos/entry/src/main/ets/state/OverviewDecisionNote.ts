export interface OverviewDecisionNoteAdapter {
  queue(sessionId: string, text: string, requestId: string): Promise<string | null>;
  steer(sessionId: string, itemId: string): Promise<void>;
  sendNow(sessionId: string, itemId: string): Promise<void>;
  canLeaveAllowedNoteQueued(error: Error): boolean;
}

export interface OverviewDecisionNoteResult {
  delivered: boolean;
  pendingItemId: string | null;
  pendingRequestId: string | null;
  error?: Error;
}

/** Returns a trimmed inline note only for an option that explicitly accepts one. */
export function permissionAnswerNote(text: string, takesNote: boolean | undefined): string | undefined {
  const note = text.trim();
  return takesNote === true && note.length > 0 ? note : undefined;
}

/** Sends a note after its decision, retaining a queued item when steer/sendNow must be retried. */
export async function deliverOverviewDecisionNote(
  adapter: OverviewDecisionNoteAdapter,
  sessionId: string,
  text: string,
  allows: boolean,
  requestId: string,
  pendingItemId: string | null = null,
): Promise<OverviewDecisionNoteResult> {
  const note = text.trim();
  if (note.length === 0) return { delivered: true, pendingItemId: null, pendingRequestId: null };

  let itemId = pendingItemId;
  try {
    if (itemId === null) {
      itemId = await adapter.queue(sessionId, note, requestId);
      if (itemId === null) return { delivered: true, pendingItemId: null, pendingRequestId: null };
    }
    try {
      if (allows) await adapter.steer(sessionId, itemId);
      else await adapter.sendNow(sessionId, itemId);
    } catch (error) {
      if (error instanceof Error && (error as Error & { code?: string }).code === 'not_found') {
        return { delivered: true, pendingItemId: null, pendingRequestId: null };
      }
      if (!allows || !(error instanceof Error) || !adapter.canLeaveAllowedNoteQueued(error)) throw error;
    }
    return { delivered: true, pendingItemId: null, pendingRequestId: null };
  } catch (error) {
    return {
      delivered: false,
      pendingItemId: itemId,
      pendingRequestId: requestId,
      error: error instanceof Error ? error : new Error('Note delivery failed'),
    };
  }
}
