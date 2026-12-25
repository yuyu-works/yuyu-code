// Words of the session and Bot request references in a reply.

import type { ThreadRefMark } from '@yuyu/kit';
import type { AppLanguage } from './Strings';

interface ThreadRefStrings {
  waiting: string;
  queued: string;
  running: string;
  background: string;
  interrupted: string;
  failed: string;
  done: string;
  idle: string;
  waitingHost: string;
  cancelled: string;
  expired: string;
  archived: string;
  computerOffline: string;
  notListed: string;
  noLongerListed: string;
  untitled: string;
  noProject: string;
  open: string;
  copyId: string;
  copied: string;
}

const EN: ThreadRefStrings = {
  waiting: 'Needs you',
  queued: 'Queued',
  running: 'Running',
  background: 'Still running in background',
  interrupted: 'Interrupted by restart',
  failed: 'Failed',
  done: 'Done',
  idle: 'Idle',
  waitingHost: 'Waiting for the computer',
  cancelled: 'Cancelled',
  expired: 'Expired',
  archived: 'Archived',
  computerOffline: 'Computer offline',
  notListed: 'not listed',
  noLongerListed: 'Not in this app’s list. It may be archived or deleted.',
  untitled: 'Untitled session',
  noProject: 'No project',
  open: 'Open',
  copyId: 'Copy ID',
  copied: 'Copied',
};

const ZH: ThreadRefStrings = {
  waiting: '需要你',
  queued: '排队中',
  running: '运行中',
  background: '后台还在运行',
  interrupted: '因重启中断',
  failed: '失败',
  done: '已完成',
  idle: '空闲',
  waitingHost: '等待电脑上线',
  cancelled: '已取消',
  expired: '已过期',
  archived: '已归档',
  computerOffline: '电脑离线',
  notListed: '不在列表中',
  noLongerListed: '当前列表里没有它，可能已归档或删除。',
  untitled: '未命名会话',
  noProject: '无项目',
  open: '打开',
  copyId: '复制 ID',
  copied: '已复制',
};

export function threadRefStrings(language: AppLanguage): ThreadRefStrings {
  return language === 'zh-CN' ? ZH : EN;
}

export function threadRefMarkLabel(mark: ThreadRefMark, language: AppLanguage): string {
  const s = threadRefStrings(language);
  switch (mark) {
    case 'waiting': return s.waiting;
    case 'queued': return s.queued;
    case 'running': return s.running;
    case 'background': return s.background;
    case 'interrupted': return s.interrupted;
    case 'failed': return s.failed;
    case 'done': return s.done;
    default: return s.idle;
  }
}
