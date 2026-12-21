import type { AppLanguage } from './Strings';

interface UsageFilterStrings {
  today: string;
  sevenDays: string;
  thirtyDays: string;
  shortToday: string;
  short7d: string;
  short30d: string;
  short90d: string;
  short1y: string;
  shortAll: string;
  timeRange: string;
  filters: string;
  reset: string;
  close: string;
  custom: string;
  start: string;
  end: string;
  show: string;
  pickStart: string;
  dayCount: string;
  calendarNote: string;
  previousMonth: string;
  nextMonth: string;
  computer: string;
  allComputers: string;
  agent: string;
  allAgents: string;
  source: string;
  thisComputer: string;
  onlyKettu: string;
  sourceNote: string;
  metric: string;
  tokens: string;
  requests: string;
  turns: string;
  cost: string;
  costNote: string;
  offline: string;
  online: string;
  hasUsage: string;
  filterCount: string;
}

const EN: UsageFilterStrings = {
  today: 'Today', sevenDays: '7 days', thirtyDays: '30 days',
  shortToday: 'Today', short7d: '7d', short30d: '30d', short90d: '90d', short1y: '1y', shortAll: 'All',
  timeRange: 'Time range',
  filters: 'Filters', reset: 'Reset', close: 'Close', custom: 'Custom', start: 'Start', end: 'End',
  show: 'Show {range}', pickStart: 'Pick a start', dayCount: '{count} days',
  calendarNote: 'Days with a dot have usage. The first tap picks the start, the second the end.',
  previousMonth: 'Previous month', nextMonth: 'Next month', computer: 'Computer',
  allComputers: 'All computers', agent: 'Agent', allAgents: 'All agents', source: 'Source',
  thisComputer: 'This computer', onlyKettu: 'Only Yuyu Code',
  sourceNote: 'Only Yuyu Code counts sessions started in Yuyu Code, and turns instead of requests.',
  metric: 'Show', tokens: 'Tokens', requests: 'Requests', turns: 'Turns', cost: 'Cost',
  costNote: 'Cost is estimated at API prices.', offline: 'Offline', online: 'Online',
  hasUsage: 'Has usage', filterCount: '{count} set',
};

const ZH: UsageFilterStrings = {
  today: '今天', sevenDays: '7 天', thirtyDays: '30 天',
  shortToday: '今天', short7d: '7天', short30d: '30天', short90d: '90天', short1y: '1年', shortAll: '全部',
  timeRange: '时间范围',
  filters: '筛选', reset: '重置', close: '关闭', custom: '自定义', start: '开始', end: '结束',
  show: '显示 {range}', pickStart: '选择开始日期', dayCount: '{count} 天',
  calendarNote: '带圆点的日期有用量。第一次点击选择开始日期，第二次选择结束日期。',
  previousMonth: '上个月', nextMonth: '下个月', computer: '电脑', allComputers: '所有电脑',
  agent: '智能体', allAgents: '所有智能体', source: '来源', thisComputer: '此电脑', onlyKettu: '仅鱼鱼 Code',
  sourceNote: '仅鱼鱼 Code 统计在鱼鱼 Code 中启动的会话，并使用轮次代替请求次数。',
  metric: '显示', tokens: 'Token', requests: '请求', turns: '轮次', cost: '费用',
  costNote: '费用按 API 价格估算。', offline: '离线', online: '在线',
  hasUsage: '有用量', filterCount: '已设置 {count} 项',
};

export function usageFilterStrings(language: AppLanguage): UsageFilterStrings {
  return language === 'zh-CN' ? ZH : EN;
}

export function usagePresetName(id: string, language: AppLanguage): string {
  const zh = language === 'zh-CN';
  switch (id) {
    case 'ninetyDays': return zh ? '90 天' : '90 days';
    case 'year': return zh ? '一年' : 'A year';
    case 'allTime': return zh ? '全部时间' : 'All time';
    case 'yesterday': return zh ? '昨天' : 'Yesterday';
    case 'thisWeek': return zh ? '本周' : 'This week';
    case 'lastWeek': return zh ? '上周' : 'Last week';
    case 'thisMonth': return zh ? '本月' : 'This month';
    case 'lastMonth': return zh ? '上个月' : 'Last month';
    case 'thisYear': return zh ? '今年' : 'This year';
    default: return usageFilterStrings(language).custom;
  }
}
