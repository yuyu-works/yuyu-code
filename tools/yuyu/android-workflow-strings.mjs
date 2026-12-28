// What the Android app says of workflows and of the conversations they start from: each key, which
// is the English text, with its Chinese. A key ends in a note such as " (workflow)" where another
// place says the same English in other Chinese words; the English leaves the note out.

const TEXT = [
  // Home
  ['Needs your decision', '等你决定'],
  ['Start a workflow?', '要不要另起工作流'],
  ['Workflow returned a result', '工作流交回了结果'],
  ['Workflow ended early', '工作流提前结束'],
  ['Workflow stopped', '工作流停下了'],
  ['Done (workflow)', '做完了'],
  ['The result stays here for now', '结果先留在这里'],
  ['Progress unknown for now', '进度暂时看不到'],
  ['Stopped and finished workflows', '停掉和做完的工作流'],
  ['Stopped and finished workflows, %lld', '停掉和做完的工作流，%lld 个'],
  ['Ended early', '提前结束'],
  ['Stopped at step %lld', '停在第 %lld 步'],
  ['From %@ (workflow)', '从 %@ 开始'],
  ['%lld stopped workflows moved to the record.', '停掉的 %lld 个旧工作流收进了记录。'],
  ['Their conversations are back in their own places.', '原来的会话回到自己的位置。'],
  ['“%@” is back in its own place.', '「%@」回到自己的位置。'],

  // What a workflow made, taken on in a conversation
  ['Written, not sent yet', '写好了，还没发'],
  ['Carry on with the results', '带着做好的东西接着做'],
  ['Keep chatting, the workflow carries on', '接着聊，不影响工作流'],
  [
    'Use the results of “%@” to list what still needs checking.',
    '根据「%@」的结果，先列出还要确认的事。',
  ],
  ['What should I check next?', '接下来还要确认什么？'],
  ['Archived, only here to read', '已归档，只能看'],

  // The conversation a workflow came from
  ['Original conversation', '原会话'],
  ['Conversation and workflow', '原会话和工作流'],
  ['Workflow %lld/%lld', '工作流 %1$lld/%2$lld'],
  ['Workflow stopped (tab)', '工作流 停了'],
  ['Opens the workflow menu', '打开工作流菜单'],
  ['Restore (workflow)', '取出来'],
  ['Connecting (workflow)', '正在连'],
  ['Start a conversation with the results', '带着东西新开会话'],
  ['New conversation', '新会话'],
  ['The original conversation is archived', '原会话已归档'],
  [
    'Nothing is lost. Restore it to keep chatting and to get the result there.',
    '内容一条没少。取出来就能接着聊，结果也会交回去。',
  ],
  ['Nothing is lost. Restore it to keep chatting.', '内容一条没少。取出来就能接着聊。'],
  ['%@ is offline (workflow)', '%@ 离线'],
  [
    'This is how it was when the computer disconnected. It goes on once it is back.',
    '先看断开前的样子。连上以后照常走。',
  ],
  [
    'The conversation and the workflow are both on that computer. This is how they were when it disconnected; they go on once it is back.',
    '原会话和工作流都在那台电脑上，先看断开前的样子。连上以后照常走。',
  ],
  ['The original conversation was deleted', '原会话已经删了'],
  [
    'It can’t be recovered, but everything the workflow made is still here. Take it into a new conversation.',
    '找不回来了，工作流做好的东西都还在。可以带着它们新开一个会话。',
  ],
  [
    'It can’t be recovered, and this workflow made nothing.',
    '找不回来了，这个工作流也没有做出东西。',
  ],
  ['No record of where it started', '没记下从哪个会话开始'],
  [
    'This workflow is older than that record. A conversation with a similar name proves nothing, so none is guessed.',
    '这个工作流太早，那时还没有记。名字像的会话不算，不替你猜。',
  ],
  ['Couldn’t check the original conversation', '暂时无法确认原会话的状态'],

  // Stopping one
  ['Stop workflow', '停止工作流'],
  ['Stop this workflow?', '停止这个工作流？'],
  ['“%@” stops here. Nothing has been made yet.', '「%@」会停在这里，还没有做好的东西。'],
  ['“%@” stops here. Everything made so far is kept.', '「%@」会停在这里，做好的都留着。'],
  [
    'The original conversation is not affected. You go back to it.',
    '原会话不受影响，停完就回到那里。',
  ],
  ['Keep going', '接着做'],
  ['Just go back', '不停，只回去聊'],

  // Its cards in the conversation
  ['Handed to a workflow', '交给工作流'],
  ['Started by mistake? Stop', '按错了，停下'],
  ['Stop…', '停下…'],
  ['Was at %lld/%lld', '离线前 %1$lld/%2$lld'],
  ['Stopped at step %lld, “%@”', '停在第 %1$lld 步「%2$@」'],
  ['Stopped right away. Nothing was made.', '刚开始就停了，没有留下东西'],
  [
    'Everything made is kept, and you can keep chatting here.',
    '做好的都留着，这个会话照常聊。',
  ],
  ['Open record', '打开记录'],
  ['Start again', '重新开始'],
  ['Workflow done', '工作流做完了'],
  ['Restore this conversation to get the result', '取出来就交回这里'],
  ['Workflow returned', '工作流交回了'],
  ['All %lld steps are done', '%lld 步都做完了'],
  ['Version %lld (workflow)', '第 %lld 版'],
  ['Continue chatting', '接着聊'],
  ['View result', '查看结果'],
  ['Nothing else starts until you say so', '没有自动往下做，等你说'],
  [
    'It runs on its own and takes about %@. This conversation stays here, and you can keep chatting any time.',
    '另起一个工作流，大约 %@。这个会话留在原处，随时接着聊。',
  ],
  [
    'It runs on its own. This conversation stays here, and you can keep chatting any time.',
    '另起一个工作流。这个会话留在原处，随时接着聊。',
  ],
  ["Don't save (workflow)", '不要'],
  ['Save (workflow)', '存起来'],
  ['Starting… (workflow)', '正在开始…'],
  ['Change it', '改一下'],

  // Its page
  ['No source recorded', '没有来源记录'],
  ['Original conversation deleted', '原会话已经删了'],
  ['Working on', '正在做'],
  ['Working before it went offline', '离线前在做'],
  ['Stopped at', '停在'],
  ['Ended early at', '提前结束在'],
  ['Done, took', '做完了，用了'],
  ['All done', '做完了'],
  ['everything made is kept', '做好的都留着'],
  ['back in the original conversation', '已经交回原会话'],
  ['the result stays here for now', '结果先留在这里'],
  ['Just started', '刚开始'],
  ['Progress unknown', '进度看不到'],
  ['Stopped here', '停在这里'],
  ['Not started yet', '还没开始'],
  ['Not started (workflow)', '没开始'],
  ['Agent picked for it', '自动选智能体'],
  ['Yours (workflow)', '你来做'],
  ['Before it went offline: %@', '离线前：%@'],
  ['Stopped before it was done', '没做完就停了'],
  ['Shows more of this step', '展开这一步'],
  ['Sent back (workflow)', '退回了'],
  ['See this step’s conversation', '看这一步的对话'],
  ['Changes so far', '做到一半的改动'],
  ['Code changes', '代码改动'],
  ['What it made', '做好的东西'],
  ['starts it', '发起'],
  ['gets the result', '做完交回'],
  ['got the result', '收到结果'],
  ['Add to “%@”…', '给「%@」补一句…'],
  ['Add to this step and the ones after…', '给这一步和后面的步骤补一句…'],
  [
    'Only sent to “%@”, never to the original conversation',
    '只发给「%@」，不会发到原会话',
  ],
  ['That step is over, so this was not sent.', '那一步已经结束，这句没有发出去。'],
  ['This workflow is gone', '这个工作流不在了'],
  ['Couldn’t open this workflow', '打不开这个工作流'],
]

/** Each key with its English and its Chinese. */
export const WORKFLOW_TEXT = TEXT.map(([key, chinese]) => [
  key,
  key.replace(/ \([a-z]+\)$/, ''),
  chinese,
])
