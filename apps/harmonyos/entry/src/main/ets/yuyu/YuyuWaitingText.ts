// Upstream tables are synced whole. Keep the Chinese counter specific to each caption.
function waitingCount(language: string, count: number, chinese: string): string {
  if (language === 'zh-CN') return `${count} ${chinese}`;
  return count === 1 ? '1 needs you' : `${count} need you`;
}

export function projectWaitingCount(language: string, count: number): string {
  return waitingCount(language, count, '项待处理');
}

export function homeWaitingCount(language: string, count: number): string {
  return waitingCount(language, count, '个等你');
}

export function computerWaitingCount(language: string, count: number): string {
  return waitingCount(language, count, '个等你处理');
}

export function subSessionWaitingCount(language: string, count: number): string {
  return waitingCount(language, count, '个待处理');
}

interface WaitingNotification {
  title: string;
  hiddenBody: string;
}

export function waitingNotification(language: string, count: number): WaitingNotification {
  const title = waitingCount(language, count, '项等你处理');
  const action = language === 'zh-CN' ? '点击进入鱼鱼 Code 回复' : 'Tap to answer in Yuyu Code';
  return { title, hiddenBody: `${title} · ${action}` };
}
