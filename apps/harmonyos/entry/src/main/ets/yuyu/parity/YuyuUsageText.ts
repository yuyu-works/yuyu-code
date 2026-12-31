import { UsageFormat } from '../../components/UsageFormat';
import type { UsageLimitsCard } from '../../state/UsageLimitsModel';
import { routineClock } from './YuyuRoutineCardsModel';
import type { QuotaSort, UsagePhase } from './YuyuUsageModel';

export class UsageWords {
  stats: string = 'Usage statistics';
  quota: string = 'Plan quota';
  noHost: string = 'No computer yet';
  add: string = 'Usage shows here once a computer is added.';
  again: string = 'Read again';
  failed: string = "Couldn't read";
  unsupported: string = 'Not supported by this computer';
  offline: string = 'No computer is online';
  noPlan: string = 'No plan accounts';
  agents: string = 'Open agents';
  signIn: string = 'Sign in';
  verify: string = 'Open agent';
  empty: string = 'No usage yet';
  emptyRange: string = 'No usage in this range';
  thisWindow: string = 'This window';
  month: string = 'Last 30 days';
  risk: string = 'Most at risk';
  reset: string = 'Soonest reset';
  name: string = 'Account name';
  custom: string = 'Custom order';
  drag: string = 'Hold a card and drag it to set the order.';
  providers: string = 'Model providers';
  window: string = 'Plan window';
  back: string = 'Back to 30 days';
  export: string = 'Export';
  exportFailed: string = 'Could not export usage. Try again.';
  logs: string = 'Usage records & logs';
  clear: string = 'Clear record';
  spend: string = 'Use a reset';
  cached: string = 'Last read';
  cachedOffline: string = 'Offline';
  unavailable: string = 'Order could not be saved.';
  unreported: string = 'Plan quota not reported';
  syncFailed: string = 'Could not sync logs.';

  notShared: string = 'File not shared. Try again.';
  saveFailed: string = 'Could not save the display preference.';
  resetDone: string = 'Reset applied.';
  resetNotSent: string = 'Reset request not sent. Check the plan again.';
  resetLost: string = "Couldn't confirm the reset. Check the remaining credits after reconnecting.";
  resetUnknown: string = "Couldn't confirm the reset. Check your credits first. Retrying here uses the same request.";
  changed: string = 'This choice is no longer available. Read usage again.';
  cancel: string = 'Cancel';
  close: string = 'Close';
  noLogs: string = 'No logs found';
  notRead: string = 'Not read yet';
  reimport: string = 'Re-import';
  importing: string = 'Re-importing agent logs…';
  importFailed: string = "Couldn't re-import logs.";
  importIncomplete: string = 'Not all logs could be read. Some records may have changed.';
  importUnknown: string = "Couldn't confirm whether the logs were re-imported. Some records may have changed.";
  cleared: string = "Cleared Yuyu Code's usage record.";
  clearFailed: string = "Couldn't clear usage record.";
  clearUnknown: string = "Couldn't confirm whether the usage record was cleared. Check usage first.";

  hide(hidden: boolean): string {
    return this === zh ? (hidden ? '显示账号名' : '隐藏账号名') : (hidden ? 'Show account names' : 'Hide account names');
  }

  tabHint(): string { return this === zh ? '，标签页，共 2 个' : ', tab, 2 tabs'; }
  balance(): string { return this === zh ? '余额' : 'Balance'; }
  account(): string { return this === zh ? '账号' : 'Account'; }
  source(): string { return this === zh ? '来源' : 'Source'; }
  allAccounts(): string { return this === zh ? '所有账号' : 'All accounts'; }
  search(n: number): string { return this === zh ? '搜 ' + n + ' 个账号' : 'Search ' + n + (n === 1 ? ' account' : ' accounts'); }
  recentlyViewed(): string { return this === zh ? '最近看过' : 'Recently viewed'; }
  recent(): string { return this === zh ? '刚刚' : 'Just now'; }

  requests(count: number): string { return count + (this === zh ? ' 次请求' : count === 1 ? ' request' : ' requests'); }

  confirmClear(name: string): string {
    return this === zh ?
      `清除 ${name} 上鱼鱼 Code 的用量记录？将删除所有日期、所有智能体的应用记录，不受当前筛选影响。已导入的日志和智能体原始日志都会保留。此操作无法撤销。` :
      `Clear Yuyu Code's usage record on ${name}? This clears all dates and all agents regardless of filters. ` +
      "Imported logs and agents' own files stay. This can't be undone.";
  }

  confirmImport(name: string, host: string): string {
    return this === zh ?
      `重新导入 ${name} 的日志？将先移除 ${host} 上所有日期的已导入记录，包括共用这份日志的实例，再读取原始日志。原始日志中已不存在的记录无法恢复。此操作无法撤销。` :
      `Re-import ${name}'s logs on ${host}? This removes the imported history for all dates, including instances that share these logs, ` +
      "then reads the source logs again. Entries missing from those files cannot be recovered. This can't be undone.";
  }

  prices(date: string): string {
    return this === zh ? '费用按以下日期的 API 价格估算：' + date + '。订阅的实际费用可能不同。' :
      'Costs are estimates at API prices of ' + date + '. Subscription charges may differ.';
  }

  order(sort: QuotaSort): string {
    if (sort === 'custom') return this.custom;
    if (sort === 'expiry') return this === zh ? '最早到期' : 'Soonest expiry';
    if (sort === 'reset') return this.reset;
    return sort === 'name' ? this.name : this.risk;
  }

  status(phase: UsagePhase, reading: string, empty: string): string {
    if (phase === 'unsupported') return this.unsupported;
    if (phase === 'failed') return this.failed;
    if (phase === 'offline') return this.offline;
    return phase === 'reading' ? reading : empty;
  }
}

const en = new UsageWords();
const zh = new UsageWords();
zh.stats = '用量统计';
zh.quota = '套餐额度';
zh.noHost = '还没有电脑';
zh.add = '添加电脑后会在这里显示用量。';
zh.again = '重新读取';
zh.failed = '读取失败';
zh.unsupported = '这台电脑不支持';
zh.offline = '没有在线的电脑';
zh.noPlan = '没有套餐账号';
zh.agents = '打开智能体列表';
zh.signIn = '登录';
zh.verify = '打开智能体';
zh.empty = '还没有用量';
zh.emptyRange = '这段时间没有用量';
zh.thisWindow = '本窗口';
zh.month = '最近 30 天';
zh.risk = '风险最高';
zh.reset = '最快恢复';
zh.name = '账号名称';
zh.custom = '自定义顺序';
zh.drag = '按住卡片拖动，可以调整顺序。';
zh.providers = '模型服务商';
zh.window = '额度窗口';
zh.back = '回到 30 天';
zh.export = '导出';
zh.exportFailed = '无法导出用量，请重试。';
zh.logs = '用量记录与日志';
zh.clear = '清除记录';
zh.spend = '使用一次重置';
zh.cached = '上次读取';
zh.cachedOffline = '已离线';
zh.unavailable = '无法保存顺序。';
zh.unreported = '未报告额度';
zh.notShared = '文件未分享，可重试。';
zh.saveFailed = '无法保存显示方式。';
zh.resetDone = '已应用额度重置。';
zh.resetNotSent = '未发出重置请求，请重新核对套餐。';
zh.resetLost = '无法确认重置结果，请在重连后核对剩余次数。';
zh.resetUnknown = '无法确认重置结果，请先核对剩余次数。在此重试会沿用同一请求。';
zh.changed = '此选项已不可用，请重新读取用量。';
zh.cancel = '取消';
zh.close = '关闭';
zh.noLogs = '未找到日志';
zh.notRead = '尚未读取';
zh.reimport = '重新导入';
zh.importing = '正在重新导入智能体日志…';
zh.importFailed = '无法重新导入日志。';
zh.importIncomplete = '部分日志未能读取，已有记录可能已更改。';
zh.importUnknown = '无法确认日志是否已重新导入，部分记录可能已更改。';
zh.cleared = '已清除鱼鱼 Code 的用量记录。';
zh.clearFailed = '无法清除用量记录。';
zh.clearUnknown = '无法确认用量记录是否已清除，请先核对记录。';
zh.syncFailed = '日志同步失败。';

export function usageWords(language: string): UsageWords {
  return language.toLowerCase().startsWith('zh') ? zh : en;
}

export function usageLastRead(at: number, now: number, language: string, hour24: boolean, offline: boolean): string {
  const words = usageWords(language);
  const date = new Date(at);
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  const clock = routineClock(at, language, hour24);
  const prefix = (offline ? words.cachedOffline + ' · ' : '') + words.cached + ' ';
  if (sameDay) return prefix + clock;
  const day = words === zh ?
    String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0') :
    UsageFormat.month(at, language) + ' ' + date.getDate() + ',';
  return prefix + day + ' ' + clock;
}

export function usagePlanRead(card: UsageLimitsCard, now: number, language: string, hour24: boolean,
  showHost: boolean): string {
  if (card.readAt == null) return '';
  const host = card.places.find(place => place.hostId === (card.readOn ?? card.hostId));
  const label = usageLastRead(card.readAt, now, language, hour24, host?.connected === false);
  return showHost && host ? host.hostName + ' · ' + label : label;
}
