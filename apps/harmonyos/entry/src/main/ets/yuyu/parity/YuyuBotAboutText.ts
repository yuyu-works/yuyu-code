export interface BotAboutWords {
  failed: string;
  unsupported: string;
  dispatch: string;
  working: string;
  today: string;
  review: string;
  reviewFailed: string;
  who: string;
  access: string;
  callers: string;
  runs: string;
  noRole: string;
  roleLine: string;
  roleLines: string;
  offPrivate: string;
  onlyYou: string;
  others: string;
  privateBot: string;
  guardrails: string;
  on: string;
  set: string;
  lifecycle: string;
}

const zh: BotAboutWords = {
  unsupported: '这台电脑不支持 Bot 资料', failed: '没读到 Bot 资料', dispatch: '派活给它', working: '{n} 个执行中', today: '今天 {n} 条',
  reviewFailed: '没读到待核对的记忆', review: '{n} 待核对', who: '它是谁', access: '它能动什么', callers: '谁能给它派活', runs: '怎么跑',
  noRole: '暂无职责说明', roleLine: '职责说明，{n} 行', roleLines: '职责说明，{n} 行',
  offPrivate: '已关闭，私密', onlyYou: '只听你的', others: '其他 Bot', privateBot: '私密', guardrails: '护栏',
  on: '{n} 个开着', set: '已设 {n} 项', lifecycle: '暂停和删除',
};

const en: BotAboutWords = {
  unsupported: 'Bot details unavailable on this computer', failed: 'Couldn’t read Bot details', dispatch: 'Give it a job', working: '{n} working', today: '{n} today',
  reviewFailed: 'Couldn’t read pending memories', review: '{n} to check', who: 'Who it is', access: 'What it can touch', callers: 'Who can give it work',
  runs: 'How it runs', noRole: 'No role yet', roleLine: 'Role, {n} line', roleLines: 'Role, {n} lines',
  offPrivate: 'Off, private', onlyYou: 'only you', others: 'Other Bots', privateBot: 'Private', guardrails: 'Guardrails',
  on: '{n} on', set: '{n} set', lifecycle: 'Pause and delete',
};

export function botAboutWords(language: string): BotAboutWords {
  return language === 'zh-CN' ? zh : en;
}
