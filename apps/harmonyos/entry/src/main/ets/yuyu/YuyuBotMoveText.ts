// Yuyu Code's own words for what becomes of a Bot's chats when it moves to another computer. Upstream's
// theme/*Strings.ets files are replaced verbatim on sync, so Yuyu-only keys live here.

/** `kept` is whether the computer it leaves keeps them; one with an older Yuyu Code deletes them. */
export function movedBotChatsText(language: string, computer: string, kept: boolean): string {
  if (language.toLowerCase().startsWith('zh')) {
    return kept
      ? `对话不会搬过去，会留在 ${computer} 的「已归档」里，只能在那台电脑上看，不能接着发。`
      : `对话不会搬过去，会从 ${computer} 上永久删除。`;
  }
  return kept
    ? `Its chats don’t move: they stay in Archived on ${computer}, where you can read but not continue them.`
    : `Its chats don’t move: they will be permanently deleted from ${computer}.`;
}
