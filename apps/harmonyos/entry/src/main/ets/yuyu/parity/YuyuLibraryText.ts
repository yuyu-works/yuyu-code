export interface LibraryWords {
  title: string;
  addBody: string;
  tasks: string;
  newTask: string;
  finished: string;
  noArtifacts: string;
  kinds: Record<string, string>;
  ask: string;
  noTasks: string;
  start: string;
  startBody: string;
  offline: string;
  noComputer: string;
  offlineTasks: string;
  failed: string;
  browse: string;
  noMarket: string;
  cancelled: string;
  dropped: string;
  noReport: string;
  noPick: string;
  sentBack: string;
  refused: string;
  gone: string;
  mergeFailed: string;
  limit: string;
  step: string;
  review: string;
  day: string;
  taskActions: string;
  updateResult: string;
  checkUpdates: string;
}

const ZH: LibraryWords = {
  title: '资料库', tasks: '工作流需求', newTask: '新建需求', finished: '已结束',
  addBody: '智能体在电脑上做的产物、工作流需求和市场都会显示在这里。',
  kinds: { document: '文档', slides: '幻灯片', sheet: '表格', page: '页面', canvas: '画布' },
  noArtifacts: '智能体为你做的网页、文档和幻灯片。', ask: '让智能体做一个',
  noTasks: '按步骤完成的工作，从方案到拉取请求。', start: '开始一个',
  startBody: '用工作流新建一个会话，它的步骤会显示在这里。', offline: '有电脑恢复在线后显示。',
  noComputer: '没有在线的电脑', offlineTasks: '有电脑恢复在线后，需求会显示在这里。',
  failed: '未能读取', browse: '浏览', noMarket: '智能体可以使用的插件、MCP 服务器和 Skills。',
  cancelled: '你取消了它', dropped: '不值得做', noReport: '{step} 没上报就停了',
  noPick: '{step} 没选人就停了', sentBack: '{step} 退回次数用完了', refused: '{step} 的选人都不成立',
  gone: '{step} 的会话不在了', mergeFailed: '{step} 的分支没能合并', limit: '{agent} 在第 {at} 步用完了限额',
  step: '第 {at} 步，共 {count} 步', review: '等你看一眼', day: '%d 天',
  taskActions: '长按查看需求操作',
  updateResult: '已更新 {ok} 项，未确认更新 {rest} 项。',
  checkUpdates: '请先在电脑上核对更新结果，再决定是否重试。',
};

const EN: LibraryWords = {
  title: 'Library', tasks: 'Workflow tasks', newTask: 'New task', finished: 'Finished',
  addBody: 'What your agents make on it, its workflow tasks and its Marketplace show here.',
  kinds: { document: 'Document', slides: 'Slides', sheet: 'Sheet', page: 'Page', canvas: 'Canvas' },
  noArtifacts: 'Pages, documents and slides your agents make for you.', ask: 'Ask for one',
  noTasks: 'Work carried through steps, from a plan to a pull request.', start: 'Start one',
  startBody: 'Start a session with a workflow and its steps show here.', offline: 'Shown once a computer is back online.',
  noComputer: 'No computer is online', offlineTasks: 'Tasks show here once one is back.',
  failed: 'Could not read', browse: 'Browse', noMarket: 'Plugins, MCP servers and skills your agents can use.',
  cancelled: 'You cancelled it', dropped: 'not worth doing', noReport: '{step} stopped without reporting',
  noPick: '{step} stopped without picking', sentBack: '{step} was sent back too often', refused: "{step}'s picks didn't hold",
  gone: "{step}'s session is gone", mergeFailed: "{step}'s branches didn't merge", limit: '{agent} hit its limit in step {at}',
  step: 'step {at} of {count}', review: 'your look', day: '%d d',
  taskActions: 'Long press for task actions',
  updateResult: '{ok} updated, {rest} not confirmed.',
  checkUpdates: 'Check the installations on the computer before retrying.',
};

export function libraryWords(language: string): LibraryWords {
  return language.startsWith('zh') ? ZH : EN;
}
