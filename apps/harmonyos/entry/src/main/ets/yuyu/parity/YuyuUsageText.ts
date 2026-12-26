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
  unavailable: string = 'Order could not be saved.';
  unreported: string = 'Plan quota not reported';
  syncFailed: string = 'Could not sync logs.';

  prices(date: string): string {
    return this === zh ? '费用按以下日期的 API 价格估算：' + date + '。订阅的实际费用可能不同。' :
      'Costs are estimates at API prices of ' + date + '. Subscription charges may differ.';
  }

  order(sort: QuotaSort): string {
    if (sort === 'custom') return this.custom;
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
zh.unavailable = '无法保存顺序。';
zh.unreported = '未报告额度';
zh.syncFailed = '日志同步失败。';

export function usageWords(language: string): UsageWords {
  return language.toLowerCase().startsWith('zh') ? zh : en;
}
