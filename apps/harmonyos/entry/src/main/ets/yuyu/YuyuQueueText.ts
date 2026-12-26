// Yuyu Code's own queued-message reorder copy on HarmonyOS.
// Upstream's SessionStrings.ets is replaced verbatim on sync, so Yuyu-only keys live here.

export interface YuyuQueueStrings {
  moveUp: string;
  moveDown: string;
  moveToFront: string;
  movedAnnouncement: string;
  reorderHandle: string;
  reorderRowAccessibilityHint: string;
  moveFailed: string;
  reviewSend: string;
  restoreDraft: string;
}

const EN: YuyuQueueStrings = {
  moveUp: 'Move up',
  moveDown: 'Move down',
  moveToFront: 'Move to front',
  movedAnnouncement: 'Moved to position {n}',
  reorderHandle: 'Hold and drag to reorder',
  reorderRowAccessibilityHint: 'Use More menu to reorder',
  moveFailed: "Couldn't move the message. Try again.",
  reviewSend: 'Delivery is uncertain. Check the conversation and queue before sending again.',
  restoreDraft: 'Move to composer',
};

const ZH: YuyuQueueStrings = {
  moveUp: '上移',
  moveDown: '下移',
  moveToFront: '移到最前',
  movedAnnouncement: '已移到第 {n} 条',
  reorderHandle: '长按拖动排序',
  reorderRowAccessibilityHint: '可通过更多菜单调整顺序',
  moveFailed: '没能调整顺序，请重试。',
  reviewSend: '还不知道有没有送到。再发之前，请先核对会话和队列。',
  restoreDraft: '移回输入框',
};

export function yuyuQueueStrings(language: string): YuyuQueueStrings {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

export function formatQueueMovedAnnouncement(language: string, position: number): string {
  return yuyuQueueStrings(language).movedAnnouncement.replace('{n}', String(position));
}
