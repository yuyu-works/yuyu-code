// What a workflow and the conversation it was started from say of each other: in Home, on the cards
// in the conversation, and on the workflow's own page. Braces are places for fill().

export interface WorkflowReturnCopy {
  source: string;
  workflow: string;
  tabAt: string;
  tabStopped: string;
  sessionMenu: string;
  taskMenu: string;
  needsYou: string;
  stuck: string;
  running: string;
  done: string;
  kept: string;
  unseen: string;
  now: string;
  today: string;
  yesterday: string;
  decide: string;
  decideAbout: string;
  stopped: string;
  ended: string;
  returned: string;
  record: string;
  recordOne: string;
  recordCount: string;
  cutAt: string;
  cutShort: string;
  startedFrom: string;
  movedOne: string;
  moved: string;
  backOne: string;
  backAll: string;
  gotIt: string;
  handed: string;
  wasAt: string;
  stopAsk: string;
  stopQuick: string;
  open: string;
  stoppedStep: string;
  stoppedKept: string;
  openRecord: string;
  again: string;
  nothingMade: string;
  endedAt: string;
  back: string;
  took: string;
  allDone: string;
  keepChatting: string;
  viewResult: string;
  held: string;
  nextDraft: string;
  finished: string;
  restoreToGet: string;
  version: string;
  branch: string;
  file: string;
  plan: string;
  savePlan: string;
  stepOne: string;
  steps: string;
  youSee: string;
  youDo: string;
  otherAgent: string;
  beside: string;
  besideFor: string;
  saveSummary: string;
  doHere: string;
  start: string;
  addAndStart: string;
  retry: string;
  notNow: string;
  save: string;
  starting: string;
  retryNote: string;
  connectFirst: string;
  signIn: string;
  needsKeys: string;
  more: string;
  details: string;
  fromLibrary: string;
  fromMarket: string;
  fromMarketAdds: string;
  fromDraft: string;
  fromSave: string;
  publisher: string;
  official: string;
  addedOnce: string;
  addedTimes: string;
  release: string;
  lets: string;
  letsFolder: string;
  letsWorktree: string;
  letsTools: string;
  given: string;
  approvesDraft: string;
  approvesRelease: string;
  approvesSave: string;
  viewFile: string;
  anotherWay: string;
  itemConnected: string;
  itemAdd: string;
  itemServer: string;
  itemSkill: string;
  itemStart: string;
  besideHint: string;
  written: string;
  archivedOnly: string;
  restore: string;
  offlineOnly: string;
  reconnect: string;
  connecting: string;
  noSource: string;
  archived: string;
  archivedReturns: string;
  archivedBody: string;
  offline: string;
  offlineBoth: string;
  offlineBody: string;
  deleted: string;
  deletedBody: string;
  deletedEmpty: string;
  missing: string;
  missingBody: string;
  unchecked: string;
  carry: string;
  newConversation: string;
  workingOn: string;
  stoppedOn: string;
  endedOn: string;
  doneIn: string;
  wasOn: string;
  stepOf: string;
  allKept: string;
  returnedTo: string;
  stop: string;
  justStarted: string;
  stepUnseen: string;
  stoppedHere: string;
  notStarted: string;
  unstarted: string;
  picking: string;
  changes: string;
  codeChanges: string;
  unfold: string;
  choose: string;
  chooseWho: string;
  cut: string;
  before: string;
  autoAgent: string;
  yours: string;
  round: string;
  sentBack: string;
  readStep: string;
  starts: string;
  takes: string;
  got: string;
  upTo: string;
  used: string;
  finishedAll: string;
  addNote: string;
  addNoteOn: string;
  noteOnly: string;
  noteKept: string;
  stepMovedOn: string;
  sendNote: string;
  made: string;
  stopWorkflow: string;
  stopTitle: string;
  stopKeeps: string;
  stopBare: string;
  stopKeepsBack: string;
  stopBareBack: string;
  keepGoing: string;
  justGoBack: string;
  carryTitle: string;
  carryDraft: string;
  stuckSentBack: string;
  stuckNoReport: string;
  stuckNoPick: string;
  stuckPicks: string;
  stuckGone: string;
  stuckStart: string;
  stuckMerge: string;
}

const english: WorkflowReturnCopy = {
  source: 'Original conversation',
  workflow: 'Workflow',
  tabAt: 'Workflow {at}/{total}',
  tabStopped: 'Workflow, stopped',
  sessionMenu: 'Opens the session menu',
  taskMenu: 'Opens the workflow menu',
  needsYou: 'Needs you',
  stuck: 'Stuck',
  running: 'Running',
  done: 'Done',
  kept: 'The result stays here for now',
  unseen: 'Progress unknown',
  now: 'Now',
  today: 'Today {time}',
  yesterday: 'Yesterday {time}',
  decide: 'Needs your decision',
  decideAbout: 'Start a workflow?',
  stopped: 'Workflow stopped',
  ended: 'Workflow ended early',
  returned: 'Workflow returned a result',
  record: 'Stopped and finished workflows',
  recordOne: 'Stopped and finished workflows, 1',
  recordCount: 'Stopped and finished workflows, {n}',
  cutAt: 'Stopped at step {at}',
  cutShort: 'Ended early',
  startedFrom: 'From {name}',
  movedOne: '1 stopped workflow moved to the record.',
  moved: '{n} stopped workflows moved to the record.',
  backOne: '“{name}” is back in its own place.',
  backAll: 'The conversations are back in their own places.',
  gotIt: 'Got it',
  handed: 'Handed to a workflow',
  wasAt: 'Was at {at}/{total}',
  stopAsk: 'Stop…',
  stopQuick: 'Started by mistake? Stop',
  open: 'Open',
  stoppedStep: 'Stopped at step {at}, “{step}”',
  stoppedKept: 'Everything made is kept, and you can keep chatting here.',
  openRecord: 'Open record',
  again: 'Start again',
  nothingMade: 'Stopped right away. Nothing was made.',
  endedAt: 'Ended early at step {at}. Everything made is kept.',
  back: 'Workflow returned',
  took: 'Took {time}',
  allDone: 'All {total} steps are done.',
  keepChatting: 'Continue chatting',
  viewResult: 'View result',
  held: 'Nothing else starts until you say so',
  nextDraft: 'What should I check next?',
  finished: 'Workflow done',
  restoreToGet: 'Restore this conversation to get the result',
  version: 'Version {n}',
  branch: 'Branch',
  file: 'File',
  plan: 'I plan to do it like this',
  savePlan: 'Save a new workflow “{name}”',
  stepOne: '1 step',
  steps: '{n} steps',
  youSee: 'you see {steps}',
  youDo: 'you do {steps}',
  otherAgent: 'another agent does {steps}',
  beside: 'Runs as a separate workflow. This conversation stays here, so you can keep chatting.',
  besideFor: 'Runs as a separate workflow, about {time}. This conversation stays here, so you can keep chatting.',
  saveSummary: '{steps}, kept with yours for agents to suggest when it fits',
  doHere: 'Do it here',
  start: 'Start',
  addAndStart: 'Add and start',
  retry: 'Retry',
  notNow: 'Not now',
  save: 'Save',
  starting: 'Starting…',
  retryNote: 'What already worked is not done again',
  connectFirst: 'Connect {names} to start',
  signIn: 'Sign in first',
  needsKeys: 'Needs keys',
  more: 'More',
  details: 'Details',
  fromLibrary: 'Your “{name}” workflow',
  fromMarket: 'The “{name}” workflow from the Marketplace (@{handle})',
  fromMarketAdds: 'The “{name}” workflow from the Marketplace (@{handle}), added when it starts',
  fromDraft: 'Written by {agent} for this task alone',
  fromSave: 'Saved as your workflow “{name}”',
  publisher: 'Publisher',
  official: 'Official',
  addedOnce: '1 add',
  addedTimes: '{n} adds',
  release: 'version {n}',
  lets: 'Lets agents',
  letsFolder: 'Change files and run commands in the project folder',
  letsWorktree: 'Change files and run commands in a new worktree',
  letsTools: '{what}, and use {tools}',
  given: 'Task',
  approvesDraft: 'Starting approves this workflow',
  approvesRelease: 'Starting approves this version',
  approvesSave: 'Saving approves this version',
  viewFile: 'View workflow file',
  anotherWay: 'Another way',
  itemConnected: '{name} connected',
  itemAdd: 'Add the “{name}” workflow',
  itemServer: 'Install MCP server {name}',
  itemSkill: 'Install skill {name}',
  itemStart: 'Start the first step, “{name}”',
  besideHint: 'Keep chatting. The workflow is not affected',
  written: 'Written, not sent yet',
  archivedOnly: 'Archived, read only',
  restore: 'Restore',
  offlineOnly: 'Offline. Keep chatting once it is back',
  reconnect: 'Reconnect',
  connecting: 'Connecting',
  noSource: 'No source recorded',
  archived: 'The original conversation is archived',
  archivedReturns: 'Nothing is lost. Restore it to keep chatting and to get the result there.',
  archivedBody: 'Nothing is lost. Restore it to keep chatting.',
  offline: '{name} is offline',
  offlineBoth: 'The conversation and the workflow are both on that computer. This is how they were when it disconnected; they go on once it is back.',
  offlineBody: 'This is how it was when the computer disconnected. It goes on once it is back.',
  deleted: 'The original conversation was deleted',
  deletedBody: 'It can’t be recovered, but everything the workflow made is still here. Take it into a new conversation.',
  deletedEmpty: 'It can’t be recovered, and this workflow made nothing.',
  missing: 'No record of where it started',
  missingBody: 'This workflow is older than that record. A conversation with a similar name proves nothing, so none is guessed.',
  unchecked: 'Couldn’t check the original conversation',
  carry: 'Start a conversation with the results',
  newConversation: 'New session',
  workingOn: 'Working on',
  stoppedOn: 'Stopped at',
  endedOn: 'Ended early at',
  doneIn: 'Done, took',
  wasOn: 'Was working on',
  stepOf: 'Step {at} of {total}',
  allKept: 'Everything made is kept',
  returnedTo: 'Back in the original conversation',
  stop: 'Stop',
  justStarted: 'Just started',
  stepUnseen: 'Progress unknown',
  stoppedHere: 'Stopped here',
  notStarted: 'Not started yet',
  unstarted: 'Not started',
  picking: 'Picking who’s next',
  changes: 'Changes so far',
  codeChanges: 'Code changes',
  unfold: 'Shows more of this step',
  choose: 'Chooses who does it',
  chooseWho: 'Choose who does it',
  cut: 'Stopped before it was done',
  before: 'Before it went offline: {doing}',
  autoAgent: 'Agent picked for it',
  yours: 'Yours',
  round: 'Round {n}',
  sentBack: 'Sent back',
  readStep: 'Read this step’s conversation',
  starts: 'starts it',
  takes: 'gets the result',
  got: 'got the result',
  upTo: 'up to {n} times',
  used: '{taken} of {limit} used',
  finishedAll: 'All done',
  addNote: 'Add a note for “{step}”…',
  addNoteOn: 'Add to this step and the ones after…',
  noteOnly: 'Only sent to “{step}”, never to the original conversation',
  noteKept: 'Adding doesn’t move the workflow on',
  stepMovedOn: 'That step just ended, so this was not sent',
  sendNote: 'Send to this step',
  made: 'What it made',
  stopWorkflow: 'Stop workflow',
  stopTitle: 'Stop this workflow?',
  stopKeeps: '“{step}” stops here. Everything made so far is kept.',
  stopBare: '“{step}” stops here. Nothing has been made yet.',
  stopKeepsBack: '“{step}” stops here. Everything made so far is kept. The original conversation is not affected; you go back to it.',
  stopBareBack: '“{step}” stops here. Nothing has been made yet. The original conversation is not affected; you go back to it.',
  keepGoing: 'Keep going',
  justGoBack: 'Just go back',
  carryTitle: 'Carry on with the results',
  carryDraft: 'Use the results of “{title}” to list what still needs checking.',
  stuckSentBack: '{step} was sent back as often as the workflow allows.',
  stuckNoReport: 'Its session stopped without reporting.',
  stuckNoPick: 'Its session stopped without picking who does the next step.',
  stuckPicks: 'Three picks in a row didn’t hold.',
  stuckGone: 'Its session was deleted.',
  stuckStart: 'Its session couldn’t start.',
  stuckMerge: 'Merging the branches at the join failed.',
};

const chinese: WorkflowReturnCopy = {
  source: '原会话',
  workflow: '工作流',
  tabAt: '工作流 {at}/{total}',
  tabStopped: '工作流 停了',
  sessionMenu: '打开会话菜单',
  taskMenu: '打开工作流菜单',
  needsYou: '等你处理',
  stuck: '卡住了',
  running: '正在运行',
  done: '做完了',
  kept: '结果先留在这里',
  unseen: '进度暂时看不到',
  now: '刚刚',
  today: '今天 {time}',
  yesterday: '昨天 {time}',
  decide: '等你决定',
  decideAbout: '要不要另起工作流',
  stopped: '工作流停下了',
  ended: '工作流提前结束',
  returned: '工作流交回了结果',
  record: '停掉和做完的工作流',
  recordOne: '停掉和做完的工作流，1 个',
  recordCount: '停掉和做完的工作流，{n} 个',
  cutAt: '停在第 {at} 步',
  cutShort: '提前结束',
  startedFrom: '从 {name} 开始',
  movedOne: '停掉的 1 个旧工作流收进了记录。',
  moved: '停掉的 {n} 个旧工作流收进了记录。',
  backOne: '「{name}」回到自己的位置。',
  backAll: '原来的会话回到自己的位置。',
  gotIt: '知道了',
  handed: '交给工作流',
  wasAt: '离线前 {at}/{total}',
  stopAsk: '停下…',
  stopQuick: '按错了，停下',
  open: '打开',
  stoppedStep: '停在第 {at} 步「{step}」',
  stoppedKept: '做好的都留着，这个会话照常聊。',
  openRecord: '打开记录',
  again: '重新开始',
  nothingMade: '刚开始就停了，没有留下东西',
  endedAt: '在第 {at} 步提前结束了。做好的都留着。',
  back: '工作流交回了',
  took: '用了 {time}',
  allDone: '{total} 步都做完了。',
  keepChatting: '接着聊',
  viewResult: '查看结果',
  held: '没有自动往下做，等你说',
  nextDraft: '接下来还要确认什么？',
  finished: '工作流做完了',
  restoreToGet: '取出来就交回这里',
  version: '第 {n} 版',
  branch: '分支',
  file: '文件',
  plan: '我打算这样做',
  savePlan: '存一个新工作流「{name}」',
  stepOne: '1 步',
  steps: '{n} 步',
  youSee: '{steps}给你看',
  youDo: '{steps}由你来做',
  otherAgent: '{steps}换一个智能体',
  beside: '另起一个工作流。这个会话留在原处，随时接着聊。',
  besideFor: '另起一个工作流，大约 {time}。这个会话留在原处，随时接着聊。',
  saveSummary: '{steps}，存进你的工作流，以后智能体会在合适的时候推荐它',
  doHere: '直接在这里做',
  start: '开始',
  addAndStart: '添加并开始',
  retry: '重试',
  notNow: '不要',
  save: '存起来',
  starting: '正在开始…',
  retryNote: '已经成功的不重做',
  connectFirst: '先连接 {names} 才能开始',
  signIn: '要先登录',
  needsKeys: '要填密钥',
  more: '更多',
  details: '详情',
  fromLibrary: '用你装的「{name}」工作流',
  fromMarket: '市场里的「{name}」工作流（@{handle}）',
  fromMarketAdds: '市场里的「{name}」工作流（@{handle}），开始时先添加',
  fromDraft: '{agent} 为这条需求写的，只跟着这条需求',
  fromSave: '存为你的工作流「{name}」',
  publisher: '发布者',
  official: '官方',
  addedOnce: '1 次添加',
  addedTimes: '{n} 次添加',
  release: '版本 {n}',
  lets: '会让智能体',
  letsFolder: '在项目文件夹里改文件、运行命令',
  letsWorktree: '在新工作树里改文件、运行命令',
  letsTools: '{what}，用 {tools}',
  given: '交代的事',
  approvesDraft: '点了就算批准这个工作流',
  approvesRelease: '点了就算批准这一版',
  approvesSave: '存起来就算批准了这一版',
  viewFile: '查看工作流文件',
  anotherWay: '换一个做法',
  itemConnected: '{name} 已连接',
  itemAdd: '添加「{name}」工作流',
  itemServer: '安装 MCP 服务器 {name}',
  itemSkill: '安装技能 {name}',
  itemStart: '开始第一步「{name}」',
  besideHint: '接着聊，不影响工作流',
  written: '写好了，还没发',
  archivedOnly: '已归档，只能看',
  restore: '取出来',
  offlineOnly: '离线，连上以后才能接着聊',
  reconnect: '重新连接',
  connecting: '正在连',
  noSource: '没有来源记录',
  archived: '原会话已归档',
  archivedReturns: '内容一条没少。取出来就能接着聊，结果也会交回去。',
  archivedBody: '内容一条没少。取出来就能接着聊。',
  offline: '{name} 离线',
  offlineBoth: '原会话和工作流都在那台电脑上，先看断开前的样子。连上以后照常走。',
  offlineBody: '先看断开前的样子。连上以后照常走。',
  deleted: '原会话已经删了',
  deletedBody: '找不回来了，工作流做好的东西都还在。可以带着它们新开一个会话。',
  deletedEmpty: '找不回来了，这个工作流也没有做出东西。',
  missing: '没记下从哪个会话开始',
  missingBody: '这个工作流太早，那时还没有记。名字像的会话不算，不替你猜。',
  unchecked: '暂时无法确认原会话的状态',
  carry: '带着东西新开会话',
  newConversation: '新会话',
  workingOn: '正在做',
  stoppedOn: '停在',
  endedOn: '提前结束在',
  doneIn: '做完了，用了',
  wasOn: '离线前在做',
  stepOf: '第 {at} 步，共 {total} 步',
  allKept: '做好的都留着',
  returnedTo: '已经交回原会话',
  stop: '停止',
  justStarted: '刚开始',
  stepUnseen: '进度看不到',
  stoppedHere: '停在这里',
  notStarted: '还没开始',
  unstarted: '没开始',
  picking: '正在选下一步的人',
  changes: '做到一半的改动',
  codeChanges: '代码改动',
  unfold: '展开这一步',
  choose: '选谁来做',
  chooseWho: '选谁来做',
  cut: '没做完就停了',
  before: '离线前：{doing}',
  autoAgent: '自动选智能体',
  yours: '你来做',
  round: '第 {n} 轮',
  sentBack: '退回了',
  readStep: '看这一步的对话',
  starts: '发起',
  takes: '做完交回',
  got: '收到结果',
  upTo: '最多 {n} 次',
  used: '已用 {taken}/{limit} 次',
  finishedAll: '做完了',
  addNote: '给「{step}」补一句…',
  addNoteOn: '给这一步和后面的步骤补一句…',
  noteOnly: '只发给「{step}」，不会发到原会话',
  noteKept: '补一句不会让流程往前走',
  stepMovedOn: '这一步刚结束，这句话没有发出去',
  sendNote: '发给这一步',
  made: '做好的东西',
  stopWorkflow: '停止工作流',
  stopTitle: '停止这个工作流？',
  stopKeeps: '「{step}」会停在这里，做好的都留着。',
  stopBare: '「{step}」会停在这里，还没有做好的东西。',
  stopKeepsBack: '「{step}」会停在这里，做好的都留着。原会话不受影响，停完就回到那里。',
  stopBareBack: '「{step}」会停在这里，还没有做好的东西。原会话不受影响，停完就回到那里。',
  keepGoing: '接着做',
  justGoBack: '不停，只回去聊',
  carryTitle: '带着做好的东西接着做',
  carryDraft: '根据「{title}」的结果，先列出还要确认的事。',
  stuckSentBack: '{step} 已经退回了工作流允许的次数。',
  stuckNoReport: '它的会话没上报就停了。',
  stuckNoPick: '它的会话没给下一步选人就停了。',
  stuckPicks: '连续三次选人都不成立。',
  stuckGone: '它的会话被删除了。',
  stuckStart: '它的会话启动失败。',
  stuckMerge: '汇合时合并分支失败。',
};

export function returnCopy(language: string): WorkflowReturnCopy {
  return language.toLowerCase().startsWith('zh') ? chinese : english;
}

/**
 * Puts values into a sentence, each after the name of its place. In one pass, so braces in the
 * user's own words stay as they are.
 */
export function fill(text: string, ...pairs: string[]): string {
  return text.replace(/\{(\w+)\}/g, (whole: string, name: string): string => {
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      if (pairs[i] === name) return pairs[i + 1];
    }
    return whole;
  });
}
