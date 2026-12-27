export interface RoutinesWords {
  connect: string;
  example: string;
  start: string;
  write: string;
  failed: string;
  unsupported: string;
  hostsFailed: string;
  legend: string;
  footnote: string;
  or: string;
  never: string;
  past: string;
  unread: string;
}

const zh: RoutinesWords = {
  connect: '定时任务在电脑上运行：按时把一段提示词发给智能体。',
  example: '定时任务会按时把一段提示词发给智能体，电脑上的鱼鱼 Code 需要开着。',
  start: '从例子开始', write: '自己写一个', failed: '没读到定时任务', unsupported: '这台电脑的版本还不支持定时任务',
  hostsFailed: '没读到电脑列表', legend: '绿色是成功，红色是失败，灰色是跳过，橙色在等你。空的那格是下一次。',
  footnote: '定时任务在开着鱼鱼 Code 的电脑上运行。智能体的套餐额度用到 {limit} 时，定时任务会先停着，恢复后接着跑。',
  or: ' 或 ', never: '还没运行过', past: '最近的运行', unread: '有新结果',
};

const en: RoutinesWords = {
  connect: 'A routine runs on a computer. It sends a prompt to an agent on a schedule.',
  example: 'A routine sends a prompt to an agent on a schedule, while Yuyu Code is open on the computer.',
  start: 'Start from one', write: 'Write your own', failed: 'Couldn’t read routines',
  unsupported: 'This computer does not support routines yet', hostsFailed: 'Couldn’t read the computers',
  legend: 'Green finished, red failed, gray skipped, orange waits for you. The empty one is next.',
  footnote: 'Routines run on your computers while Yuyu Code is open there. They go on hold once the agent has used {limit} of a plan limit and resume when it resets.',
  or: ' or ', never: 'It hasn’t run yet', past: 'Past runs', unread: 'New results',
};

export function routinesWords(language: string): RoutinesWords {
  return language === 'zh-CN' ? zh : en;
}
