import type { BotGrantAsk, BotTargetAccessEntry } from '../../../../../yuyu_kit/src/main/ets/index';
import { visibleInlineText, visibleText } from '../../../../../yuyu_kit/src/main/ets/index';

export function botRemovalTitle(lang: string): string {
  return lang.toLowerCase().startsWith('zh') ? '从侧栏移除项目？' : 'Remove projects from the sidebar?';
}

function removalNotice(lang: string): string {
  return lang.toLowerCase().startsWith('zh') ? '磁盘上的文件和会话记录都会保留。请在电脑上确认。' :
    'Files on disk and session history will be kept. Review on the computer.';
}

export function botRemovalSummary(ask: BotGrantAsk, lang: string): string {
  const target = [ask.hostName, ask.projectName ?? ''].filter((s: string): boolean => s.length > 0);
  return target.map(visibleInlineText).join(' · ') + '\n' + removalNotice(lang);
}

export function botRemovalDetails(entry: BotTargetAccessEntry, lang: string): string {
  const lines = [visibleInlineText(entry.hostName)];
  const projects = entry.availableProjects.slice();
  const path = entry.requestedProjectPath;
  if (path !== undefined && !projects.some(project => project.path === path)) {
    projects.unshift({ path, name: entry.requestedProjectName ?? '' });
  }
  for (const project of projects) {
    const name = visibleInlineText(project.name);
    lines.push((name.length > 0 ? name + ' · ' : '') + visibleInlineText(project.path));
  }
  if (entry.reason.length > 0) lines.push(visibleText(entry.reason));
  lines.push(removalNotice(lang));
  return lines.join('\n');
}

export function botRemovalResult(entry: BotTargetAccessEntry, lang: string): string {
  const zh = lang.toLowerCase().startsWith('zh');
  switch (entry.outcome?.kind) {
    case 'allowed': return zh ? '已从侧栏移除' : 'Removed from the sidebar';
    case 'declined': return zh ? '已拒绝移除项目' : 'Project removal declined';
    case 'expired': return zh ? '移除项目的请求已过期' : 'Project removal request expired';
    default: return zh ? '移除项目的请求已结束' : 'Project removal request ended';
  }
}
