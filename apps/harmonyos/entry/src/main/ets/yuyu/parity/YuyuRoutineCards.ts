// Enabled by default in debug and release builds; debug demo launches may still open sample scenes.
import type { RoutineWaitReason } from '../../../../../../yuyu_kit/src/main/ets/index';

export const ROUTINE_CARDS = true;

interface RoutineLaunch {
  enabled: boolean;
  route?: string;
}

export function routineCardsEnabled(launch: string = ''): boolean {
  if (ROUTINE_CARDS) return true;
  if (!launch) return false;
  try {
    const demo = JSON.parse(launch) as RoutineLaunch;
    return demo.enabled === true && (demo.route === 'routines' || !!routineGalleryScene(launch));
  } catch {
    return false;
  }
}

export function routineGalleryScene(launch: string = ''): string {
  if (!launch) return '';
  try {
    const demo = JSON.parse(launch) as RoutineLaunch;
    const route = demo.route ?? '';
    if (!demo.enabled) return '';
    if (route === 'routine-cards') return 'two';
    return route.startsWith('routine-cards-') ? route.substring('routine-cards-'.length) : '';
  } catch {
    return '';
  }
}

export class RoutineCardSize {
  static readonly width: number = 760;
  static readonly edge: number = 12;
  static readonly inset: number = 20;
  static readonly row: number = 74;
  static readonly radius: number = 20;
  static readonly needRadius: number = 24;
  static readonly face: number = 44;
  static readonly title: number = 17;
  static readonly line: number = 14;
  static readonly clock: number = 19;
  static readonly detail: number = 12.5;
}

export interface RoutineCardWords {
  needs: string;
  today: string;
  tomorrow: string;
  later: string;
  off: string;
  noneOn: string;
  on: string;
  next: string;
  nextDay: string;
  offline: string;
  fresh: string;
  waited: string;
  failed: string;
  failures: string;
  execute: string;
  visit: string;
  asks: string;
  several: string;
  review: string;
  again: string;
  fix: string;
  repairPrompt: string;
  draftBusy: string;
  noMatch: string;
  readFailed: string;
  stillScheduled: string;
  resumes: string;
  once: string;
  last: string;
  paused: string;
  nearLimit: string;
  owed: string;
  waitLimit: string;
  waitOverlap: string;
  waitBot: string;
  waitBotDaily: string;
  waitPlanAfter: string;
  waitPlanRoom: string;
  waitOverlapNote: string;
  waitBotSlotsNote: string;
  waitBotDailyNote: string;
  unknown: string;
  never: string;
  noOutput: string;
  limit: string;
  allRoutines: string;
  botNote: string;
  botScope: string;
}

const zh: RoutineCardWords = {
  needs: '要你处理', today: '今天', tomorrow: '明天', later: '以后', off: '关着',
  noneOn: '都关着，到点也不会跑', on: '{n} 个开着', next: '，下一次 {time}', nextDay: '，下一次{day} {time}',
  offline: '{host}离线了，这是上次看到的', fresh: '{n} 条新', waited: '等了 {time}',
  failed: '没跑成', failures: '连着 {n} 次没跑成', execute: '想运行', visit: '想打开',
  asks: '问你：{question}', several: '有 {n} 件事等你点头', review: '去处理', again: '再跑一次',
  repairPrompt: '定时任务「{name}」没跑成。请查明原因并修复。\n\n提示词\n{prompt}\n\n原因\n{why}',
  readFailed: '没读到 {host} 上的定时任务', stillScheduled: '任务还在电脑上，到点照样会跑。',
  draftBusy: '请先处理新会话里已有的草稿。', noMatch: '没有匹配的定时任务',
  fix: '让 {agent} 修复', resumes: '恢复', once: '只一次', last: '上次 {day}：',
  paused: '额度用了 {percent}，先停着', nearLimit: '额度快用完了，先停着', owed: '等待套餐额度',
  waitLimit: '等待套餐额度', waitOverlap: '等待上次运行结束', waitBot: '等待 Bot 名额',
  waitBotDaily: '等待 Bot 每日额度重置',
  waitPlanAfter: '{time} 额度恢复后补跑一次。', waitPlanRoom: '额度恢复后补跑一次。',
  waitOverlapNote: '上次运行结束后补跑一次。', waitBotSlotsNote: '它的 Bot 有空闲名额后补跑一次。',
  waitBotDailyNote: '它的 Bot 每日上限重新计算后补跑一次。',
  unknown: '未知', never: '还没跑过', noOutput: '已完成，没有留下内容。', limit: '套餐额度用到 {limit} 时先停着，恢复后接着跑。',
  allRoutines: '所有定时任务', botNote: '它们也在「定时任务」标签页里。', botScope: '{bot} 运行的定时任务不会超出你给它的授权。',
};

const en: RoutineCardWords = {
  needs: 'Needs you', today: 'Today', tomorrow: 'Tomorrow', later: 'Later', off: 'Off',
  noneOn: 'All off. Nothing will run.', on: '{n} on', next: ', next at {time}', nextDay: ', next {day} at {time}',
  offline: '{host} is offline. This is what was last seen.', fresh: '{n} new', waited: 'Waiting {time}',
  failed: 'Failed', failures: 'Failed {n} times in a row', execute: 'Wants to run', visit: 'Wants to open',
  asks: 'Asks: {question}', several: '{n} requests need your OK', review: 'Review', again: 'Run again',
  repairPrompt: 'The routine “{name}” failed. Find out why and fix it.\n\nPrompt\n{prompt}\n\nReason\n{why}',
  readFailed: 'Couldn’t read routines on {host}', stillScheduled: 'They still run on the computer as scheduled.',
  draftBusy: 'Finish the existing new session draft first.', noMatch: 'No matching routines',
  fix: 'Ask {agent} to fix it', resumes: 'resumes', once: 'once', last: 'Last run {day}: ',
  paused: '{percent} used, on hold', nearLimit: 'Near the plan limit, on hold', owed: 'Waiting for plan usage to reset',
  waitLimit: 'Waiting for limit', waitOverlap: 'Waiting for last run', waitBot: 'Waiting for its Bot',
  waitBotDaily: 'Waiting for the Bot’s daily limit to reset',
  waitPlanAfter: 'Runs once after {time}.', waitPlanRoom: 'Runs once when the plan has room again.',
  waitOverlapNote: 'Runs once when the run before it ends.', waitBotSlotsNote: 'Runs once when its Bot has a free slot.',
  waitBotDailyNote: "Runs once when its Bot's daily limit starts over.",
  unknown: 'Unknown', never: 'Hasn’t run yet', noOutput: 'Completed without leaving a message.',
  limit: 'Routines pause at {limit} of the plan limit and resume when it resets.',
  allRoutines: 'All routines', botNote: 'These also appear in the Routines tab. ',
  botScope: 'Routines run by {bot} stay within the access you granted it.',
};

export function routineCardWords(language: string): RoutineCardWords {
  return language === 'zh-CN' ? zh : en;
}

export function routineFresh(count: number, language: string): string {
  return count > 0 ? routineCardWords(language).fresh.replace('{n}', String(count)) : '';
}

export function routineWaitTitle(wait: RoutineWaitReason, language: string): string {
  const words = routineCardWords(language);
  if (wait === 'overlap') return words.waitOverlap;
  if (wait === 'bot_slots') return words.waitBot;
  if (wait === 'bot_daily') return words.waitBotDaily;
  return words.waitLimit;
}
