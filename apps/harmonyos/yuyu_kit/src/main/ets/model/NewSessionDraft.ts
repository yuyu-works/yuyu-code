// Share drafts use "new-session:" followed by a share id. Ordinary drafts have a separate namespace.
export const NEW_SESSION_DRAFT_PREFIX = 'new-session@';

export function newSessionDraftKey(scope: string, account: string = ''): string {
  return NEW_SESSION_DRAFT_PREFIX + JSON.stringify([scope, account]);
}

// Older builds recorded the server and account with the workflow options.
export function legacyNewSessionDraftKey(scope: string, account: string, workflowOwner?: string): string {
  const matches = account.length > 0 && workflowOwner === JSON.stringify([scope, account]);
  return newSessionDraftKey(scope, matches ? account : '');
}
