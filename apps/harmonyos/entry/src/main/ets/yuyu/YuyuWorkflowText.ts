export function taskReadFailed(language: string): string {
  return language.startsWith('zh') ? '未能打开这条需求' : "Couldn't open this task";
}

export function workflowsReadFailed(language: string): string {
  return language.startsWith('zh') ? '未能读取工作流' : "Couldn't load workflows";
}

export function workflowUsage(language: string, count: number, enabled: boolean): string {
  const zh = language.startsWith('zh');
  if (!enabled) return zh ? '已关闭' : 'Off';
  if (count === 0) return '';
  if (zh) return `已用 ${count} 次`;
  return count === 1 ? 'Used once' : `Used ${count} times`;
}

export function noMatchingWorkflows(language: string): string {
  return language.startsWith('zh') ? '没有匹配的工作流' : 'No matching workflows';
}
