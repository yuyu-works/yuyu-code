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

export type PermissionResolveStatus = 'answered' | 'already_answered' | 'failed';

export interface PermissionResolveResult {
  status: PermissionResolveStatus;
  verificationFailed?: boolean;
  notStarted?: boolean;
  failureCode?: string;
  error?: string;
}

export type OverviewPendingNoteKind = 'allowed' | 'denied' | 'plan';

export interface PendingOverviewNote {
  permissionRequestId: string;
  sessionId: string;
  hostName: string;
  note: string;
  allows: boolean;
  pendingItemId: string | null;
  pendingRequestId: string | null;
  failureKind: OverviewPendingNoteKind;
  failureDetail: string;
  successLabel: string;
  undoLabel: string;
  onUndo?: () => void;
}

/** Returns a trimmed inline note only for an option that explicitly accepts one. */
export function permissionAnswerNote(text: string, takesNote: boolean | undefined): string | undefined {
  const note = text.trim();
  return takesNote === true && note.length > 0 ? note : undefined;
}

/** Whether resolving one permission request should clear an existing pending follow-up note. */
export function shouldClearPendingOverviewNote(
  pendingPermissionRequestId: string | undefined,
  resolvedPermissionRequestId: string,
): boolean {
  return pendingPermissionRequestId !== undefined && pendingPermissionRequestId === resolvedPermissionRequestId;
}

/** Whether the detail page should leave after resolving an item or dismissing a pending note. */
export function shouldLeaveOverviewDetail(
  remainingCount: number,
  hasPendingNote: boolean,
  embedded: boolean,
): boolean {
  return remainingCount === 0 && !hasPendingNote && !embedded;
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
      error: error instanceof Error ? error : undefined,
    };
  }
}
