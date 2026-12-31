import type { HomeMessageDraft } from '../model/AgentInboxModels';

/** One name for the note to a step that waits, so that Overview, its task and its document show the same one. */
export function stepNoteKey(
  hostId: string,
  scope: string,
  taskId: string | undefined,
  createdAt: number | undefined,
  need: string,
): string {
  return hostId + '/task/' + JSON.stringify([scope, taskId, createdAt, need]);
}

export function saveStepNote(notes: Map<string, HomeMessageDraft>, key: string, text: string): void {
  if (key.length === 0 || (notes.get(key)?.text ?? '') === text) return;
  if (text.length > 0) notes.set(key, { text });
  else notes.delete(key);
}

/** Its answer went with `text`. What was typed since then stays. */
export function stepNoteSent(notes: Map<string, HomeMessageDraft>, key: string, text: string): void {
  if (key.length > 0 && notes.get(key)?.text === text) notes.delete(key);
}
