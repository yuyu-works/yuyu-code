# Kettu 0.1.112 → 0.2.0 预发布版界面核对

**建议收 5 条，改了收 37 条，不收 10 条。** 共 52 个可分别决定的行为或修复。建议先处理单一中的 11 组，另在 0.1.112 候选合拢前核实定时任务和跨电脑 Bot 交接。建议保留鱼鱼现有总览与请求栏，分开评估返回摘要和内联工作流图。方案供用户选择，详见 [总览对照](overview.md)。

- **需要定方向的两处**。① 是否在现有总览中加两块，暂不替用户决定。② 是否允许 Windows、Linux 和关闭岛的 macOS 仍在本机写活动快照。建议不直接放开。永久删除目录、推广预设、市场卡片入口不随修复带入。
- **基线**。上游 refs/kettu-raw/main/v0.1.112（b72a0ba642）→ v0.2.0（3dcbb083bb），对照 origin/sync/kettu-desktop-0.1.112（db2a3b4a9d，#2228）。另核鱼鱼 v0.2.17（e3448923e2）与 origin/dev（9baffeeb29，追加核到 9cf7ccaf57）。后续 dev 增量中的主机改动是工作树多仓库获取等，不改变下列路径判断。
- **范围与计数**。src/renderer 204 个文件、src/shared/locales 22 个、src/main/island* 4 个，共 230 个，+23,423/−3,653 行。候选与旧上游相比已有 140 个同路径不同，含新增和删除。以逐条表每行计一次，同号分功能、同修法合号，测试随行为计。仅建议移植测试的归「改了收」。专项表重复提醒及纯主机、Git、设置跨块项不另加数。
- **验证方式**。只读比较源码、入口、存储和测试，核对发布说明与编号，使用合成数据复算关键条件。没有切换分支、试合、构建或运行项目测试，没有接触在用的应用或真实数据。冲突和大小都是估计。

## 单一　建议不等整版的 11 组

下表前 10 组涉及内容损坏、错误写回、错误凭据、连接、打不开或持续占用，第 11 组是另列的权限风险。跨目录项注明归属，协调合单时按编号去重。三版指鱼鱼 0.2.17、dev、桌面 0.1.112 候选。路径从 `src/` 算，`R` 为 `renderer/src`。复现栏是隔离样本的触发步骤，未运行用户应用。

| 编号与范围 | 复现和现有证据 | 最小修法、文件、前置 |
| --- | --- | --- |
| 1　#13436 设置，三版 | 给有效 settings.json 加 UTF-8 BOM 冷启动。发布版 main/settings:281 走 main/json-file:44，dev 和候选 main/settings:155、三版 agent-host/settings-file:59 都直接 JSON.parse(text)。会误判损坏，dev/候选可退到偏好副本或默认，不能断言每项永久丢失。 | 改了收，小，归设置。main/{json-file,settings}.ts 与 agent-host/settings-file.ts 解析前只去一个 U+FEFF，保留原文指纹、noteStamp、备份和真损坏处理。无界面前置。 |
| 2　#13175、#13410、#13412 Markdown，三版 | 持续同步 plan.md，外部改动或删除后再出新版（#13175）。让第二张图写失败（#13410），或先在已用图片目录放下一版同名新图（#13412）。agent-host/artifacts/project-files 发布版/dev:633、818、878–883，候选:665、850、910–915 无正文前置版本检查，先写正文，目录 owned 即可覆盖图。 | 改了收，大，归产物。project-files.ts 及测试、agent-host/host.ts 接 remove。用 mtime+size 核对正文，变化停同步，按图记归属，同名新图改名并改链接，先图后文，失败有条件回滚。复用 R/features/artifacts/save-back 的停同步通知。上游旧记录无 stamp 时首写仍可盲覆，已归属图片也缺独立外改校验，建议先核对或暂停。 |
| 3　#13477 立即发送，三版 | 已流出半段正文后开始思考，点立即发送，新一轮接工具和新正文。旧段会丢尾或进步骤。agent-host/sessions.ts 的 steered 写入点约 30821/30911/31179，shared/thread-items:239/263/263。 | 改了收，中。agent-host/sessions.ts、sessions/{steer-flush,streamed-text}.ts、acp/connection.ts 先刷出在途尾块，结束旧思考和正文，再插入用户项。shared/thread-items.ts 按插话划界。配 sessions/steer-streaming-flush.test 和 R/smoke/thread-items.test。检查频道回复残段，勿换步骤面板。 |
| 4　#13551 远程连接，三版 | 用本机时刻比服务端快 2 小时、剩余寿命 1 小时的假响应，再给并发请求和 429。shared/account-api.relayToken 原样交出绝对 expiresAt，客户端会把有效响应当过期。 | 改了收，中。shared/account-api.ts 优先按 expiresIn 秒，再用 HTTP Date 与 expiresAt 之差换算，缺两者保留兼容。main/relay-token.ts 抑制反复 4401，R/web/hosted/relay-regions.ts 合并并发，429 服从 Retry-After。保留鱼鱼远程桌面用途和节点隔离，测试中途换账号。 |
| 5　#13470 macOS 隐藏，三版 | 流式会话或动效中 ⌘H 或关窗驻留，若 document.hidden 仍为 false，旧节拍、帧刷新和 DOM 扫描仍可运行。主进程通知只改前台会话跟踪。未实测 CPU 比例。 | 改了收，中偏大。main/{window,window-visibility}、shared/ipc、R/app/{commands,bootstrap,page-load}、lib/{page-visibility,beat}、stores/{frame-batch,host-load}。失焦超时但仍可见的副屏不停画，真隐藏停非必要刷新，恢复合并刷新。再接 affect 四个动效、拓扑与产物在线状态。保留 trackSessionChanges、100 ms 摘要与回合结束。网页锁屏见下。 |
| 6　#13211 部分提交，dev 和候选 | 删除带 BOM 的 UTF-16LE/BE 文件，在部分提交里选全部删除行。agent-host/git/partial-commit:173、183 或候选:192、210 空数组仍拼 BOM，索引可残留 2 字节。0.2.17 没有这条实现。 | 收，小，归 Git。buildPartialBytes 的新建、删除两支在零行时返回 EMPTY_BYTES，非空留 BOM。只改 partial-commit.ts 和测试，覆盖 UTF-8 BOM、部分行和索引。无界面前置。 |
| 7　#13187、#13483 Windows，三版 | 驱动导致终端 WebGL 上下文丢失后重开，或软件绘制叠加透明窗口、重复隐藏显示。R/features/terminal/xterm-registry:653/658/665 可反复重试，main/graphics:118 原先只记崩溃。可能黑屏、退出、托盘失效。 | 改了收，中。#13187 接 main/{graphics,terminal-host}、shared/ipc、R/app/commands、terminal/{webgl-policy,xterm-registry}。丢一次冷却 30 秒，5 分钟内两次独立丢失或进程崩溃本窗口改 DOM，候选光晕同停，空闲探测改控制通道。#13483 接 main/{theme-window,window,window-visibility,tray}，软件绘制用不透明材料，防重入并保底托盘菜单。与第 5 组一起核窗口状态。 |
| 8　#13476 SSH，三版 | 同一书签原绑接收机文件或本地代理，同步书签指定的托管凭据后到，或仅 ID 相同而类型不同。main/sync/local-adapter:2532/2479/2500 仅按 ID 认领，缺失时 undefined 可保留旧绑定。 | 改了收，中偏大。main/sync/{local-adapter,ssh-bookmarks}、main/ssh-vault、shared/ssh-vault 和 agent-host/ssh/client-pool 先限定可同步来源，缺失或冲突显式解绑并阻止误连，换类型新建 ID。再接 settings/ssh-servers 四文件与提示。只用假记录验同步先后及重启，不依赖新同步引擎。 |
| 9　#13472 远端工作流，dev 和候选 | 远端 task.changed 含 {id:'clean',agentId:'codex',sessionId:null}，R/lib/host:1938–1942 把步骤当会话改 ID。R/features/tasks/flowchart:155–176 按原 ID 查不到摘要仍读 state，任务页可打不开。0.2.17 仅登记主机。 | 改了收，中。仅完全没有 sessionId 字段才按会话处理，缺步骤跳过，缺摘要从轮次和等待项回推。R/lib/host、tasks/{flowchart,model}、smoke/workflow-flowchart-crashes。无需等新总览或主机升级。 |
| 10　#13405、#13498 表格，三版 | 多选筛选含短值和 256 字符长值，导出 CSV 可漏行，写回 XLSX 可错隐藏。另选 B2:D4 焦点 B 升序，grid:881/923/923 给绝对列，按 C 排后保存。前者会丢导出内容，后者会写回错序，不等于原始单元格被删。 | 收，分别中、小。#13405 联动 shared/{artifact-sheet,xlsx-read}、agent-host/artifacts/types/{xlsx,xlsx-losses} 与 R/viewers/sheet/univer-data，不可只提高渲染端上限。#13498 只动 grid.ts 与 smoke/sheet-sort，传相对列。可分别摘。 |
| 11　#13529 Kimi，三版，权限优先 | Kimi 列出 auto 和 yolo，查看设置、输入栏、子会话或用 Shift+Tab 轮换。shared/agents 的 FULL_ACCESS_MODES 有 yolo 无 auto，候选 :310–322。会把免询问显示成普通自动，还可能误入。 | 改了收，中。shared/{agents,permission-modes} 与 agent-host/started-mode、会话和工作流的权限校验一并核，再接各处 modeLook。smoke/kimi-permission-modes 验 default→plan→yolo→default 跳过 auto，非 Kimi 不变。无需恢复到限换号。 |

### 已逐项核对，未计作已发布版急修

| 编号 | 核对结论及复现 | 收法与前置 |
| --- | --- | --- |
| #13216、#13217 | 发布版和 dev 有定时任务与子会话，缺这套 waitingChildren、childWorkSettled 和 settleWaitingRoutineRun 路径。候选 agent-host/sessions:47495 报告被丢时仍欠一份回执就通知，可能永久运行。routines/subsessions:135–157 最后一个子项失败、上报又丢仍硬判成功。 | 候选应先补，中。#13216 在 sessions、sessions/idle-reports 先释放欠报标记再通知。#13217 由 routines/{manager,subsessions}、host/routine-bots、bots/{manager,routine-runs} 透传子任务失败、取消、登录失败。看 idle-reports.test:1007 与 subsessions.test:738 起。改前端失败行不能修账。 |
| #13178、#13179、#13215 | 发布版和 dev 没有同一套 RemoteBotHandoffs，不能把本地 Bot 借另一台电脑执行都算进去。候选已有 settledInbound 持久化，故「重启必丢」不成立。应测目标机重启缺完成快照时回查（#13178），取消后重试遇旧失败晚到（#13179），主聊并行交接完成后父单仍等（#13215）。 | 候选先补，大。agent-host/bots/{remote-handoffs,manager,handoff-delivery,handoff-outcome}、main/bot-remote-dispatch、shared/bots。回查历史、隔离来源尝试和会话、父单进 awaiting_summary 并只汇总一次。cross-host-handoff-lifecycle.test:381、609、852 分别核。旧主机缺字段要保留原回退。 |
| #13172 | 上游此前连显式写操作也禁了仓库过滤器。鱼鱼 dev/候选 agent-host/git/safe-config 明确保留内容过滤器，0.2.17 无该实现。 | 不套上游白名单，避免改变鱼鱼后台读取与写入边界。 |
| #13186、#13485 | Windows「交回」有仅 click 的风险，但仍有独立停止途径，未证实把用户锁在系统外。下一轮配对机仍报停用是另一条主机路径。 | #13186 按界面表取，#13485 归 agent-host/computer/{remote-router,service}、validate/methods/computer 和 shared/computer-use。回合结束释放已停电脑、失败补发，caller.turnId 可选。 |
| #13481、#13174 | Exa 登录走 ?login，编号由 agent-host/marketplace/catalog.test:160、oauth.test:1264 核实。到限自动切换权限上限在鱼鱼没有同一套 at-limit.ts。 | Exa 由主机侧 catalog、connections 适配。保留手动选择的权限上限，不恢复自动换智能体、账号轮换。 |

## 单二　会改变现有行为、数据或协议的地方

写的是上游差异及拟保留的边界。没选中的整页、开关及永久删除不会随建议自动生效。

| 编号 | 用户会看到什么 | 数据、兼容和鱼鱼处理 |
| --- | --- | --- |
| #13560、#13562 | 首次进总览默认列表，记住上次的总览或收件箱页签，窄窗进出详情。侧栏角标把阻塞请求数换成去重工作数并区分未读。多选可以停止或归档，停止工作流后不能恢复。 | 上游 layoutStorage 的 kettu:overview:tab、kettu:overview:away-dismissed 保存页签、忽略时间和最多 200 个键。计时依赖页面挂载，离开满 15 分钟才显示。现有智能落页、独立电脑筛选和底条建议保留。不要让一项新请求因沿用旧会话键被长期忽略。 |
| #13560 | 行上能看到真实分支与最近一轮时长。 | TaskSummary 新增可选 edges、sendBackLimit，步骤 displayName、roundStartedAt，边带 from/outcome/label/to/end/back/taken/limit 等。stores/tasks 比较这些及原有起止、提问。旧端忽略新增项，没 edges 的主机回原进度或顺序列表。 |
| #13562、#12911、#12912、#12923 | 上游阻塞答复 4 秒操作条，非阻塞/提醒一般留 6 秒。答后前移、数字键拦重复、读失败重试。 | 原待评审有 1.2 秒 answeredHold，底条 4 秒请暂停。上游 decisions.undo 与追加说明不同，不能对已执行命令承诺撤回。乐观隐藏最多 20 秒，原请求失败恢复并隔离连续答复。 |
| #13561、#13671 | 自动归档前多个总结，开着的会话不跳走，用户实质回复可恢复继续。原来手动恢复的地方也可能出现输入框。 | state/sessions.json 增 autoArchived，state/agent-inbox.json 条目增 autoArchiveSummary、notDone、sessionArchived、wasArchived、链接与 PR 状态。sessions.toolArchive.summary、sessions.prompt/queue/switchAgent 的 unarchive?、新 sessions.send 与通知 inboxItemId?、open-inbox-item。旧主机仅明确拒绝新参数或归档状态时才先恢复再按原 requestId 发送，不能超时盲重发。网页推送、桌面和岛要落到同一条。 |
| #13526 | 暂存面板和独立触发器变成小菜单。清空少一次确认，同范围连续删除在最后一次起 6 秒内可一起撤销。 | 内部事件 stash-tray→stash-menu。暂存数据无需迁移，正文预览不覆盖草稿，撤销期满才清无用附件。 |
| #13548、#13340、#13520、#12228 | 自动回答更少画卡片。上游另有市场卡、服务商推广和作者头像。 | 保留 replyCards=auto 与旧卡显示。不开 MARKET_REPLY_CARDS、MARKET_PEOPLE，不接推广跳转。 |
| #13474、#13487、#12897 | 新装 MCP 命名变化，插件模型可选项变少，调主题延迟保存和资源更新。 | 已有调用名和模型设置不改写。验证快速换主题、关页前最后一次改色及迟到资源，不改主题存储格式。 |
| #13480、#13529 | 回收失败多一次选择，永久删除原本没有。Kimi 快捷轮换跳过 auto，完全访问提示换到正确选项。 | 上游 settings:remove-agent 从两参到三参，远端 settings.removeAgent 有 permanent?:true。保留文件的处理不要求新字段。新权限判定同时覆盖启动、子会话、工作流与配置页，旧机不展示不支持的删除入口。 |
| #13486、#13551 | 不支持的远程操作提示升级，部分目标操作退回停止本轮。断线重试放慢。 | 不套上游 0.1.x 版本号。普通交换失败网页等 15 秒，429 按 60 秒起递增、指数部分上限 15 分钟，服务端更长的 Retry-After 优先。4401 由主进程处理。绝对时钟修正不改变服务器签发期限。 |
| #13184、#13185、#13178、#13179、#13215 | 纯聊天之后交付按钮仍可点，授权后进入远端聊天发现已有终端，等待密码可展开。跨机重试要分清哪次完成。 | 交付 passedInChat?，旧记录不猜。远端交接增加 sourceRequestAttempt，运行期 generation 不落盘，恢复历史不能把旧尝试结果套给新尝试。后者属于候选主机依赖。 |
| #13476 | SSH 密钥未到或来源冲突时明确阻止连接，换登录类型新建凭据。 | ssh-servers.json 本机 syncCredentialIssue? 为 waiting_credential / source_conflict，不向其他电脑同步。不能仅靠旧端识别该字段，解绑也要生效。 |
| #13175、#13410、#13412、#13405、#13498 | 外改正文会停同步，同名图片可改名，写失败尽量回滚。表格能保留长筛选值，选区内排序列变准。 | state/artifact-project-files.json 仍为 v1，synced[id] 增 stamp、pictures。表格 filterValue 255→32767，超过 1000 项或无法表达时舍弃整列条件并报告损失。旧端仍可能按 255 读取，须验新表回旧端。 |
| #13470、#13187、#13483、#13478 | 隐藏暂停刷新，失焦副屏继续显示，GPU 失败后图形效果降级。深色起始页修文字对比度，光晕仍默认关。 | AppCommand 加 window-hidden.blurredOnly? 和 gpu-crashed。审批倒计时可见约 250 ms、隐藏约 1 秒更新。鱼鱼 web/lock-screen.tsx:54–68 按节拍每次减一秒，直接停 beat 可能让已过的锁屏等待继续，恢复应重读 lock.getCooldownRemainingMs()。 |
| #13186、#13485、#13558、#13570 | Windows 交回从松开变成按下，窗口可拖范围扩大。 | 防止 pointerdown 与 click 双发，不拦键盘或标签、拖柄。远端操控 caller.turnId 可选，不能要求旧机升级。 |
| #13301、#13527 | 岛在首窗已有时也能出现。上游即使关闭岛仍写本地快照，范围扩到 Windows、Linux。 | ISLAND_PROTOCOL 仍为 4，ready.features 增 display。握手之后按能力补发显示器状态。state/island-snapshot.json 含清理后的电脑名、项目、会话标识和活动，需明确是否允许关岛后仍写，旧插件未宣告 display 要核实时换屏。 |

对两棵上游树的 src 增删行另查过 SCHEMA_VERSION、usage.db，没有发现这次界面同步要求数据库升级。这里列的是相关状态和协议，其他主机模块的完整格式清单由各自报告负责。

### 取证范围与回归样本

- 按 [v0.2.0 预发布说明](https://github.com/KettuAI/kettu/releases/tag/v0.2.0)、公开条目标题、上游回归用例与源码比对。两个版本是压缩快照，编号只表示对应行为。没法独立归号的细项已标「没写」。未把候选代码说成已发布。
- 不在 Mac mini 跑项目测试。用隔离内存数据复算几个关键判断，以下是表达式结果，不能替代集成或真机验证。

| 输入 | 现有判断 | 修正后应得 |
| --- | --- | --- |
| U+FEFF 后接有效 JSON | JSON.parse 失败 | 只去前导一个 BOM，读回 zh-CN |
| 会话外形的远端步骤，sessionId 为 null | typeof sessionId !== 'string' 成立 | 检查字段不存在为假，保留原步骤 ID |
| BOM 为 FF FE、保留行数组为空 | 拼接结果长度 2 | 零行得到 0 字节，非空保留 BOM |
| 本机快两小时，服务端还剩一小时 | 剩余 −60 分钟 | 相对寿命 +60 分钟 |
| B2:D4，焦点 B，零基起点为 1 | 1 + 1 = 2，按 C | 1 + (1 − 1) = 1，按 B |
| 窄窗待评审仅列表，第一项未读，未显示发送回执 | 标读条件为真，详情可见为假 | 仅真正展示详情后才启动 600 ms 计时 |

- 建议回归先取 smoke/hidden-window-pause、webgl-fallback、workflow-flowchart-crashes、thread-items、sheet-sort、kimi-permission-modes。将 smoke/overview.render 中 874、1082、1180、1469、1596、1869 附近的项目筛选、重试、按键、回执和连续回答分解到现有总览及底条，不能整份覆盖。上游 smoke/auto-archive 另验归档前回复。真实 CPU 占用、GPU 崩溃、Windows 浮层、键盘长按、换屏、弱网回包和三端旧机均未实测。
- 长期排除项沿用 design/docs/client/upstream-sync-0.1.112.md 第 78–116 行及任务单。赞助与贡献者墙、遥测、上游更新下载和 .github/、整套云同步引擎、托管外部账号、到限自动换号换智能体、步骤面板和步骤列表样式、整页收件箱均不恢复。此处是边界说明，未发生的改动不计新条目。

## 逐条取舍

表中相对路径从 `src/renderer/src/` 算，功能目录名省略 `features/`。`O` 是 `features/overview`，`I` 是 `features/inbox`，`M` 是 `features/marketplace`，`C` 是 `features/session/composer`。跨进程路径从 `src/` 算。省略常规扩展名和同名测试，文末有全量路径索引。小指单处改法或测试，中指多处接线，大指跨进程、替换交互或重做状态。冲突指鱼鱼已有代码和行为，未试合。

### 总览、侧栏和消息

| 编号 | 上游变化与主要文件 | 鱼鱼代码核对 | 建议 | 冲突与工作量 |
| --- | --- | --- | --- | --- |
| #13560、#12476、#13155 | 跨电脑按项目列等待、运行、中断和完成未读，支持行详情、补话、批量停止或归档。O/overview-{page,model,row,detail-pane,stop-dialog,store}、overview.css、styles/globals.css | 已有跨机全景、活动分组、近 24 小时交付和待评审。欠统一未读列表和跨种类多选。上游仍按侧栏选定的电脑范围取数。 | 不收 | 大。整页替换会撞 O/overview-page、overview.css，丢独立电脑筛选、负载额度、批量授权及上下文入口。供用户另选，见 overview.md。 |
| #13560 | 工作流行可直接看分支、并行、退回和轮次，点一步处理。O/overview-flow-graph、overview-row、overview-detail-pane、stores/tasks、shared/overview-flow、workflow、agent-host/workflow/views | 全景用 TaskRing，任务详情才有图。摘要没有分支，只靠旧 steps 不能还原真实走向。 | 改了收 | 中。待用户选定后接全景，复用现有任务审阅。对旧主机保留线性步骤或原环，不逐项请求详情。保留鱼鱼步骤列表样式。 |
| #13560 | 返回摘要卡。O/overview-{away-card,store,model,page} | 只有最近交付和未读状态。上游页面挂载时监听 blur/hidden，满 15 分钟后统计仍待处理的事和离开以来的最新汇报。待办预览 3 个，汇报 4 份。 | 改了收 | 中。待选。复用待评审，按电脑、会话、步骤标识定位。只在总览挂载时监听会漏掉在会话中离开的用户，若需全局覆盖，应让窗口记录时间。 |
| #13562 | 总览内另设两栏收件箱，分等你、消息、看过，支持项目筛选、稍后、静音、按筛选范围标读和答后前移。O/overview-inbox-{model,view}、overview-inbox.css，I/inbox-{message-view,page,sidebar-list,store}、inbox.css | 鱼鱼 main-area:362 走 OverviewPage，目录里虽有 InboxPage，却没挂作主页面。现有待评审已经有列表、详情、稍后、回复和已处理。 | 不收 | 大。重复两套已读、队列、审批和撤销。独立取下列可复用修复。 |
| #13560、#13562 | 侧栏恢复项目列表，角标含未读，收起总览内请求栏。sidebar/{activity-panel,app-sidebar,own-pages,sidebar-nav}、I/request-bar{,-body} | 鱼鱼已保留原侧栏。app/app:776、activity-panel:1185 都挂请求栏，useOverviewBadge 数阻塞请求，底条按可处理明细并滤掉推迟和归档 Bot。上游按工作去重，另含交接和失败，存在未读时还另提示。 | 不收 | 中。保留早上定的入口和角标口径。上游在总览内隐藏未展开且没有撤销的底条，还要跳转新收件箱，不能照抄。 |
| #12860 | 最后一条提醒消失后清掉窄窗详情选择，后来的消息不自动变已读。I/inbox-page、O/overview-inbox-view | 上游独立页未启用，但鱼鱼原总览有同类问题。三版 O/overview-page 自动选第一条并在 600 ms 后标读，没检查窄窗是否正在显示详情。 | 改了收 | 小。直接修鱼鱼所用页面，宽度小于 760 px 只看列表、返回列表、换消息都要取消旧计时。无需换收件箱。 |
| #12868 | 窄窗返回后清除正在读的发送者，下一条通知能弹出。I/inbox-{store,message-view,page}、O/overview-inbox-view、app/attention-notices | 鱼鱼通知未按上游 readingPaneSenderKey 抑制，原总览没有这个路由。与上一行的误标读不同。 | 不收 | 小。别引入隐藏页抑制通知的判断。 |
| #12911 | 请求清零仍保留最后一张卡的 4 秒操作条。I/request-bar{,-body}、request-card | 候选已有固定 Fragment、keepOpen、hasReceipt 和 4 秒「请暂停」。发布版和 dev 尚无这条。 | 改了收 | 小。只取 1→0 时不卸载的回归断言，保留原按钮含义。 |
| #13192 | 最后一条提醒回答后，有撤销条就不自动离开独立页。I/inbox-page、inbox-store | 原总览无该自动退页路径，有自己的 answeredHold、messageSentHold。 | 不收 | 小。不要将独立 Inbox 页的退出条件接入总览。 |
| #12923 | 长按数字不代答下一张决定卡。I/request-card、O/overview-inbox-view | 鱼鱼 底条没有上游这套决定卡监听。request-card:824 的单选题、原总览 overview-page:1869 已拦重复键，前者还核焦点、输入法、弹层和保护区。 | 改了收 | 小。只补两会话连续切换的按键用例，不替换现有授权防护。 |
| #12912 | 拉请求失败后显示错误，按 2、5、10 秒重试。I/use-requests、requests-model、request-card | 三版 catch 都存 loaded=true 的空结果，同签名不再请求。候选 use-requests:388、560 的侧栏可留回会话路径，原总览按 rows 调用仍可能缺行。 | 改了收 | 中。共用请求缓存，两种调用都显失败，保持同会话版本判断、局部读取不清其他会话，离线或已答取消重试。 |
| #12913 | 本机 Bot 派到远端时发送者不再分成两条。I/senders-model | 候选 :399、861 确有 botHost(...) ?? req.targetHostId，但只在上游发送者模型。鱼鱼总览按工作目的机筛交付，不能改成来源机。 | 不收 | 小。未接那张发送者列表，无在线重复行证据。将来复用时本机 null 是有效归属，静音和移除也按 Bot 所在机。 |
| #13471 | hand_off + decision 的选项可点。I/inbox-options-list、inbox-message-view、inbox.css | O/home-agent-message:419–496 已按 pick、decision 和预览渲染选择按钮。 | 改了收 | 小。只将 smoke/inbox-decision-options 的选择、带附言提交和已答只读场景换到现用组件，不引入第二套选项控件。 |
| 没写 | 提交后先移走已答请求，20 秒到期再核，撤销先等原回答成功。I/{use-requests,request-card,request-card-more.css}、O/overview-inbox-view | 原总览有按请求追踪和回执，候选底条是成功后前移。上游决策走 decisions.undo，普通请求只是追加暂停说明。 | 改了收 | 中。保留底条真实回执，只取按请求区分、失败恢复和连续回答用例。严禁失败后误发撤销或用整会话清掉另一张。 |
| 没写 | 通知列表时间改本地化，定时任务失败可看最近失败和上次确实成功的运行。I/{routine-runs-model,time-format,inbox-message-view} | 原全景与定时任务有独立入口，未挂这个失败阅读页。此处不结算任务。 | 不收 | 小。展示随两栏页暂缓，任务状态修正见下。 |
| 没写 | 步骤审批内联特定版本文档开头、打开全文，隐藏重复标题或说明。tasks/needs、components/affect/approval-card、tasks.json | 鱼鱼有文档入口、版本、审批附言和退回草稿，已有保护区。 | 改了收 | 中。只随选中的流程图接预览，保留版本和主机归属。上游用前缀判重复可能隐藏摘录之后的补充说明，勿直接裁掉。 |

### 会话、Bot、终端和工作流

| 编号 | 上游变化与主要文件 | 鱼鱼代码核对 | 建议 | 冲突与工作量 |
| --- | --- | --- | --- | --- |
| #13477 | 中途「立即发送」保住已输出的文字，不误折进后面的工具步骤。smoke/thread-items.test、shared/thread-items、agent-host/sessions 及 sessions/{steer-flush,streamed-text} | 三版都有。界面目录实改只有回归测试，真正的数据修正在主机和公共层。 | 改了收 | 中，先拿。保留鱼鱼输出批次和步骤样式，另验 ACP、Claude 与频道消息。 |
| #13561、#13671 | 做完归档前发总结，附剩余事项、改动与链接，提前回复阻止归档。app/actions、stores/{sessions,agent-inbox}、session/{session-view,session-states,thread,send-with-switch}、C/composer、I/{send-note,senders-model,inbox-message-view} | 候选已有归档策略，归档页先点恢复。shared/home-inbox:423 直接滤掉归档会话，照搬发送端会收不到总结。 | 改了收 | 大。先接主机防竞态和存储，再让原待评审例外保留总结、回复即恢复、保留打开页草稿。手动归档、离开的 Bot 聊天、项目归档和工作树失效不能一概放行。 |
| 没写 | 总结通知跳具体条目，当前已读页面去重，灵动岛让出系统通知。app/{commands,attention-notices}、web/push-worker、I/{inbox-notify,inbox-store}、main/island/bridge | 现有通知打开会话或任务，没有上游收件箱页的选择状态。 | 改了收 | 中。随上一项做，派发到原总览的消息键并带电脑，找不到回原会话。不要把旧路由换成未启用的页。 |
| #13526 | 暂存箱改一行一稿的小菜单，悬停预览，清空不再确认。C/{prompt-stash-menu,stash-preview,stash-undo,use-prompt-stash,editor,prompt-box,option-fold,composer}、session/{new-session,composer-tray,tray-glide}、bots/bot-workbench、app/events、stores/prompt-stash、styles | 原来是 tray + trigger，清空确认，已有 6 秒撤销。 | 改了收 | 大。保留分窗、Bot、项目及新会话范围与 Alt+Shift+S。空框才预览，连删合并撤销，过期再释放附件。删旧键前查三端。 |
| 没写 | 触摸窄输入栏权限名折为图标，保留读屏名。styles/affect/composer.css | 现有窄栏收缩未覆盖粗指针 380 px 区间，可能挤出发送键。 | 收 | 小。限粗指针、容器不宽于 380 px，检查图标仍可辨识完全访问。 |
| #13548、#13340 | 默认尽量用正文，核心卡片减到 9 类，另 11 类保留旧渲染。session/reply-cards/reply-card、M/installed-cards、shared/reply-cards/{types,prompt,parse}、shared/market-cards | 鱼鱼现有 20 类，replyCards 默认 auto。市场卡片开关在 market-kinds 和 market-hooks 都关闭。 | 改了收 | 中。只取提示更克制及旧消息可读，保留已有原生卡和解析，不强行缩减可用类型或改用户设置。 |
| 没写 | cards.list 缺字段或格式错时避免解构失败。stores/market-cards | 直接解构可能抛错，已有失败回退。 | 改了收 | 小。坏响应保留已加载数据，不能把读取失败当空目录，更不开市场入口。 |
| #13184 | 继续发消息后仍可合并原工作树。session/entries/bot-delivery-entry、shared/bot-delivery、agent-host/bots/{delivery,delivery-triage,manager} | 鱼鱼 :98 以 botDeliveryWaits 控制，纯聊天使按钮和提醒一起消失。 | 改了收 | 中。用 passedInChat? 区分仅聊过与返工，分开「要提醒」「可操作」，保留鱼鱼目标分支重试、操作备注、保护和权限复核。 |
| #13185 | 远端 Bot 里能发现并操作已有终端，等待输入时展开。bots/{bot-workbench,bot-terminal,use-bot-terminal-sync}、app/host-sessions、stores/terminals、lib/host-session-qualify | 现状进聊天未主动发现终端，重连没有已知终端会早退，owner 不带 kind 可能漏加电脑归属。 | 改了收 | 中。只在授权且在线时取列表，按会话和电脑匹配，已有终端才给入口。保留鱼鱼无状态圆点样式，勿无故启动本地终端。 |
| #13486 | 旧主机自动继续、失败重试、目标操作不再裸报未知方法。session/{limit-reached-notice,goal-panel,session-view,interrupted-row,entries/failed-turn,entries/quick-reply-note}、C/goal-{actions,bar}、lib/{remote-session-compat,host,host-errors} | 鱼鱼 limit-reached-notice:383 按 shared/yuyu/kettu-version 的 0.2.19 门槛保护 planContinue，未知版本和其他入口还会调用。0.2.17 有 cancelContinue、resumeInterrupted，缺 goalAction、planContinue。 | 改了收 | 中。保留鱼鱼版本映射、手动切换和原错误。只对明确不支持的暂停或取消目标退回 sessions.cancel 并说明影响，恢复不能改成取消，超时不重发。 |
| #13529 | Kimi auto 才是完全访问，yolo 按需询问。C/{modes,mode-control,mode-switch-strip,chip-*,delegate-picker,mention-popover,model-assign-picker}、session/{entries/suggestion-card,subagent/sub-session-start}、settings/agent-page-groups、tasks/task-inspector | 三版 shared/agents 仅按值识别 yolo，混淆权限显示与快捷循环。 | 改了收 | 中，建议优先。与主机和 shared/permission-modes 一起按智能体判断。保留鱼鱼角色、子会话、工作流上限和非 Kimi 行为。 |
| #13472 | 远端流程图缺步骤摘要时不崩。lib/host、tasks/{flowchart,model} | dev 和候选会把 sessionId:null 的步骤错当会话。0.2.17 无相同改写。 | 改了收 | 中，先拿。保留第三台主机项目路径、step-lines 的 stepLook 和离线标识。 |
| #13054、#13543 | 自定义服务商模型使流程图或输入步骤页重复渲染报 React #185。tasks/{model,flowchart}、smoke/workflow-flowchart-crashes | 0.2.17 无该 origin，dev 是字符串，候选 model:168–175 已只订阅稳定选项、在订阅外生成对象。 | 改了收 | 小。只加模型来源和暂停在输入步骤的回归场景，保留按主机取服务商的实现。 |
| #13187 | GPU 崩溃或频繁丢上下文后终端退回普通网页绘制。terminal/{webgl-policy,xterm-registry}、session/new-session/glow、app/commands | 三版终端重挂可重复尝试 WebGL，主进程只记录崩溃。候选另有光晕。 | 改了收 | 中，先拿。配主进程和 IPC，避免一次崩溃重复计数。 |
| #13483 | Windows 软件绘制不用透明材料，抑制隐藏/显示反复切换，托盘仍可用。main/{graphics,theme-window,window,window-visibility,tray} | 现有 GPU 降级未覆盖透明窗口和托盘重入，单换终端无法修。 | 改了收 | 中，先拿。与 #13470 共用窗口可见性，保留鱼鱼恢复入口。此行为在主进程，和上一项配套。 |

### 市场、设置、桌面、产物与灵动岛

| 编号 | 上游变化与主要文件 | 鱼鱼代码核对 | 建议 | 冲突与工作量 |
| --- | --- | --- | --- | --- |
| #13520 | ModelGo、Nexa API 预设和图标。assets/providers、components/providers/brand-{assets,icons} | 鱼鱼自有预设，仍可自填服务商。上游 agent-host/providers/presets.json 带合作推广和跳转。 | 不收 | 小。不能只搬图标和合作入口。 |
| #13523 | 市场详情「更多」与开关对齐，菜单不误开卡片。M/market-{item,ui,kind-page,listing-card,parts}、issue-page、插件、技能、主题、工作流及投稿详情 | 鱼鱼还用占位和 Popover，样式、发布、举报和入口开关已分叉。 | 改了收 | 中。取统一菜单和布局，保留鱼鱼状态色、发布权限、社区开关。 |
| #12228 | 补发布者头像、去重地址前缀、缩短失败缓存。M/{makers,people-data,use-my-account,installed-things,market-entries,workflow-listing,needs-inbox,theme-home} | M/market-kinds:17 的 MARKET_PEOPLE=false，people-data 已拦请求，作者与签名按鱼鱼归属。 | 不收 | 中。避免恢复上游作者网络请求、个人页和头像地址。 |
| #13572 | 对称 SVG 提示箭头，首页提示移位、空描述不占行。components/ui/{themed-popup,tooltip}、M/market-home、market-parts.css、marketplace-discover.css | 两个通用组件同旧上游。 | 收 | 小。保留鱼鱼市场样式，验浅深色四向箭头。 |
| #13487 | 插件设置仅列能调用的模型，已有不支持项报错，可改未设置。M/plugin-setting-{model,fields}、plugin-settings、shared/plugin-model-ask、agent-host/plugin-runtime/model-ask | 现菜单没接插件权限。models.ask 不能直接用智能体模型。 | 收 | 中。前后端共用判断，只有 sessions.start 且无 models.ask 才放智能体选项，否则列就绪聊天服务商，旧值不自动覆盖。 |
| #13474 | 安装泛名 MCP 按标题或厂商命名，使用量菜单优先标题，悬停补调用名。M/actions、C/usage-popover、shared/marketplace、agent-host/marketplace/mcp-tools | 现可能出现 mcp、mcp-2，标题只在提示中。编号由 mcp-tools.test:613 核实。 | 改了收 | 小。保留鱼鱼 displayServerName、项目范围和本地化，不改已安装的调用名。Exa 登录是 #13481，见跨块清单。 |
| #12897 | 调主题按帧合并，推迟对比度计算，仅更新改变的资源。M/theme-{home,components,tweak-preview}、settings/theme-colors、lib/theme-style、stores/themes | 鱼鱼改颜色也会重做资源同步，投稿和导出有自有逻辑。 | 改了收 | 大。配 shared/theme-tweak-queue、main/theme-{budget,window} 与 themes。上游 stores/themes:125、146 共用递增序号，补测换主题资源还没返回就调色，不能丢首份 CSS。 |
| #13480 | Windows 回收失败后可只移除登记，或二次确认永久删除。settings/agent-danger、stores/host-scope、web/api、main/{agent-folders,host-admin,ipc} | 鱼鱼报错后可手动取消移到废纸篓再试，未提供明确失败分流。 | 改了收 | 中。只收保留文件的恢复路径。永久删除需用户另准，限应用管理目录且明确支持，不能因任意错误就提议删除。 |
| #13476 | SSH 书签区分凭据来源、指纹、待同步和冲突。settings/ssh-servers/{ssh-edit-dialog,ssh-format,ssh-login-fields,ssh-servers-workbench} | 三版仅按 ID 命中或保留旧本机绑定，可能选错。 | 改了收 | 中偏大，先拿。先修同步映射和凭据库，保留鱼鱼双域去重与写盘保护，不换同步引擎。 |
| #13551 | 时钟偏快时修正中继凭据有效期，并发请求合并，限流后等待。web/hosted/relay-regions 及测试、shared/account-api、main/relay-token | 三版按服务端绝对时间，候选网页 :418–441 无合并和退避。 | 改了收 | 中，先拿。保留鱼鱼 rd 请求、分节点令牌、账号切换失效及主中继边界。 |
| #13478 | 深色起始页光晕上的「接着上次继续」小字改取输入区前景色。上游 styles/affect/new-session.css | 发布版和 dev 未接光晕。候选把同一选择器移到 session/new-session/start-glow.css:64，仍用 --canvas-ink。 | 改了收 | 小。原处改两项为 --composer-ink，保留默认关闭，移植深色断言。 |
| #13558 | Bot 的列、浏览器抽屉、协作抽屉顶部可拖窗。bots/{bot-browser-drawer,bot-panel,bot-panel-views,bot-pages.css,bot-swarm-drawer,bot-workbench,external/column} | 现停靠列没有稳定可拖区域。 | 改了收 | 中。保留鱼鱼返回、标签、浮层、调宽柄和工作台控件的点击区。 |
| #13570 | 补启动、失败、懒加载、产物与市场顶栏拖窗。shell/{launch-state,main-area}、artifacts/viewer-bar、M/market-nav 和布局 CSS | 启动或空占位无 TopBar，产物栏整条禁拖，市场没留 BarRoom。 | 改了收 | 小。保留总览和团队路由、错误恢复，手机窄窗不强留桌面拖区。 |
| #13470 | macOS 隐藏窗口后暂停绘制及轮询。app/{bootstrap,commands,page-load}、lib/{page-visibility,beat}、stores/{frame-batch,host-load}、components/affect、artifacts/use-present-agents、topology/topology-graph | 鱼鱼只看 document.hidden，主进程隐藏信号没传到这些刷新点。 | 改了收 | 中偏大，先拿。必须区分失焦与真隐藏，保留已读、批次和倒计时语义。 |
| #13470 | 隐藏时暂停赞助杯动画。M/tip-mug | 鱼鱼已删除。 | 不收 | 零。不能为省电恢复赞助模块。 |
| #13186 | Windows 操控电脑「交回」改主键按下触发，去重约 450 ms。computer-overlay/floating-label、main/computer-overlay | 浮层不可聚焦，现仅靠 click，模态窗切换可能不生效。 | 改了收 | 中。主进程减少反复定位和重发。上游同时改接管、停止、远程只读和断开，保留键盘、隐私屏 covered、lockFailed 及独立断开逻辑，核长按、拖动。与配对机下轮失效 #13485 分开。 |
| #13405 | XLSX 筛选长值不漏行。viewers/sheet/univer-data、shared/{artifact-sheet,xlsx-read}、agent-host/artifacts/types/{xlsx,xlsx-losses} | 三版逐个扔掉超过 255 的值，保留剩余条件，CSV 导出和写回会错。 | 收 | 中，先拿。上限 32767，无法完整表达的条件放弃该列筛选并报告损失，保留鱼鱼其他表格保护。 |
| #13498 | 非 A 列开始的区域按正确列排序。viewers/sheet/grid、smoke/sheet-sort | 三版传绝对列，库再次加起点。 | 收 | 小，先拿。改传相对偏移，焦点在范围外回第一列，核 CSV 保存结果。 |
| #13527 | 首窗已可见也启动岛，握手期间换样式或显示器不丢。main/index、main/island/{bridge,displays,protocol}、main/island-snapshot.test | 现 index:4299–4303 已显示只起延后服务，岛仍等下一次 show。 | 改了收 | 中。启动一次，握手后补发样式、屏幕和焦点屏，监听缩放和全屏。保留鱼鱼授权、刷新时拦截和提醒过滤。旧插件要验证 display 声明。 |
| #13301 | Windows/Linux 不起 macOS 辅助进程也导出本地状态，重连恢复、退出写离线。main/index、main/island/bridge、main/island-snapshot.test | 鱼鱼 index:1538 与 bridge:387、1245、1345 用 macOS 插件和通知开关一起控制快照。上游改成三端无条件启用。 | 改了收 | 中，需定默认。可拆开快照与进程，先保留原开关语义。未同意前不要新增常驻写盘，不能宣称 Windows/Linux 已恢复导出。 |
| 没写 | 英中 11 对词表，+598/−125 行。shared/locales/{en,zh-CN}/{bots,common,composer,host,marketplace,overview,session,settings,shell,sidebar,tasks}.json | 鱼鱼已有「总览」及 workbench、角标、审批文案。上游部分「收件箱」改回「总览」，远端提示含上游产品名和版本。 | 改了收 | 中。逐键随功能，保留鱼鱼产品名、版本映射、复数与插值，保留旧手机引用。tasks.review.title 中文去空格不盲改。 |

### 全部变更文件索引

下表未写 src/ 的路径从 src/renderer/src/ 算。「重叠」表示鱼鱼候选与上游旧树的同路径内容已不同（含增删），未必是文本合并冲突。每行是目录下的相对路径。

| 目录 | 文件数 | 重叠 | 文件 |
| --- | ---: | ---: | --- |
| `src/main` | 1 | 1 | `island-snapshot.test.ts` |
| `src/main/island` | 3 | 2 | `bridge.ts`、`displays.ts`、`protocol.ts` |
| `app` | 7 | 6 | `actions.ts`、`attention-notices.ts`、`bootstrap.ts`、`commands.ts`、`events.ts`、`host-sessions.ts`、`page-load.ts` |
| `assets` | 2 | 0 | `providers/modelgo.svg`、`providers/nexa.svg` |
| `components` | 8 | 3 | `affect/ai-answer.tsx`、`affect/approval-card.tsx`、`affect/gradient-floor.tsx`、`affect/model-wheel.tsx`、`providers/brand-assets.ts`、`providers/brand-icons.ts`、`ui/themed-popup.tsx`、`ui/tooltip.tsx` |
| `features/artifacts` | 2 | 0 | `use-present-agents.ts`、`viewer-bar.tsx` |
| `features/bots` | 9 | 6 | `bot-browser-drawer.tsx`、`bot-pages.css`、`bot-panel-views.tsx`、`bot-panel.tsx`、`bot-swarm-drawer.tsx`、`bot-terminal.tsx`、`bot-workbench.tsx`、`external/column.tsx`、`use-bot-terminal-sync.ts` |
| `features/computer-overlay` | 1 | 1 | `floating-label.tsx` |
| `features/inbox` | 17 | 7 | `inbox-message-view.tsx`、`inbox-notify.ts`、`inbox-options-list.tsx`、`inbox-page.tsx`、`inbox-sidebar-list.tsx`、`inbox-store.ts`、`inbox.css`、`request-bar-body.tsx`、`request-bar.tsx`、`request-card-more.css`、`request-card.tsx`、`requests-model.ts`、`routine-runs-model.ts`、`send-note.ts`、`senders-model.ts`、`time-format.ts`、`use-requests.ts` |
| `features/marketplace` | 37 | 28 | `actions.ts`、`installed-cards.tsx`、`installed-things.tsx`、`issue-page.tsx`、`makers.ts`、`market-entries.tsx`、`market-home.tsx`、`market-item-looks.css`、`market-item.tsx`、`market-kind-page.tsx`、`market-layout.css`、`market-listing-card.tsx`、`market-nav.tsx`、`market-parts.css`、`market-ui.tsx`、`marketplace-discover.css`、`native-island-settings.tsx`、`native-plugin-home.tsx`、`needs-inbox.tsx`、`people-data.ts`、`plugin-home.tsx`、`plugin-setting-fields.tsx`、`plugin-setting-model.tsx`、`plugin-settings.tsx`、`publish-extras.tsx`、`publish-sheet.tsx`、`publisher-inbox.tsx`、`server-view.tsx`、`skill-page.tsx`、`skill-view.tsx`、`theme-components.tsx`、`theme-home.tsx`、`theme-tweak-preview.tsx`、`tip-mug.ts`、`use-my-account.ts`、`who-shelf.tsx`、`workflow-listing.tsx` |
| `features/overview` | 12 | 2 | `overview-away-card.tsx`、`overview-detail-pane.tsx`、`overview-flow-graph.tsx`、`overview-inbox-model.ts`、`overview-inbox-view.tsx`、`overview-inbox.css`、`overview-model.ts`、`overview-page.tsx`、`overview-row.tsx`、`overview-stop-dialog.tsx`、`overview-store.ts`、`overview.css` |
| `features/session` | 39 | 23 | `composer-tray.tsx`、`composer/chip-preview.tsx`、`composer/chip-view.tsx`、`composer/composer.tsx`、`composer/delegate-picker.tsx`、`composer/editor.tsx`、`composer/goal-actions.ts`、`composer/goal-bar.tsx`、`composer/mention-popover.tsx`、`composer/mode-control.tsx`、`composer/mode-switch-strip.tsx`、`composer/model-assign-picker.tsx`、`composer/modes.ts`、`composer/option-fold.ts`、`composer/prompt-box.tsx`、`composer/prompt-stash-menu.tsx`、`composer/prompt-stash-tray.tsx`、`composer/prompt-stash-trigger.tsx`、`composer/stash-preview.ts`、`composer/stash-undo.ts`、`composer/usage-popover.tsx`、`composer/use-prompt-stash.test.ts`、`composer/use-prompt-stash.ts`、`entries/bot-delivery-entry.tsx`、`entries/failed-turn.tsx`、`entries/quick-reply-note.tsx`、`entries/suggestion-card.tsx`、`goal-panel.tsx`、`interrupted-row.tsx`、`limit-reached-notice.tsx`、`new-session.tsx`、`new-session/glow.ts`、`reply-cards/reply-card.tsx`、`send-with-switch.ts`、`session-states.tsx`、`session-view.tsx`、`subagent/sub-session-start.tsx`、`thread.tsx`、`tray-glide.ts` |
| `features/settings` | 7 | 5 | `agent-danger.tsx`、`agent-page-groups.tsx`、`ssh-servers/ssh-edit-dialog.tsx`、`ssh-servers/ssh-format.ts`、`ssh-servers/ssh-login-fields.tsx`、`ssh-servers/ssh-servers-workbench.tsx`、`theme-colors.ts` |
| `features/shell` | 2 | 1 | `launch-state.tsx`、`main-area.tsx` |
| `features/sidebar` | 4 | 4 | `activity-panel.tsx`、`app-sidebar.tsx`、`own-pages.ts`、`sidebar-nav.tsx` |
| `features/tasks` | 4 | 4 | `flowchart.tsx`、`model.ts`、`needs.tsx`、`task-inspector.tsx` |
| `features/terminal` | 2 | 0 | `webgl-policy.ts`、`xterm-registry.ts` |
| `features/topology` | 1 | 1 | `topology-graph.tsx` |
| `lib` | 9 | 3 | `beat.ts`、`focus-visible-ancestors.ts`、`host-errors.ts`、`host-session-qualify.ts`、`host.test.ts`、`host.ts`、`page-visibility.ts`、`remote-session-compat.ts`、`theme-style.ts` |
| `smoke` | 19 | 4 | `activity-bar.render.test.tsx`、`agent-remove-fallback.render.test.tsx`、`auto-archive.render.test.tsx`、`bot-delivery-card.render.test.tsx`、`bot-remote-terminal.render.test.tsx`、`floating-label.render.test.tsx`、`goal-popover.render.test.tsx`、`hidden-window-pause.render.test.tsx`、`inbox-decision-options.render.test.tsx`、`inbox.render.test.tsx`、`kimi-permission-modes.render.test.tsx`、`marketplace-mcp-and-pickup.render.test.tsx`、`overview.render.test.tsx`、`plugin-setting-model.render.test.tsx`、`sheet-sort.test.ts`、`theme-customize-perf.render.test.tsx`、`thread-items.test.ts`、`webgl-fallback.test.ts`、`workflow-flowchart-crashes.render.test.tsx` |
| `stores` | 10 | 7 | `agent-inbox.ts`、`frame-batch.ts`、`host-load.ts`、`host-scope.ts`、`market-cards.ts`、`prompt-stash.ts`、`sessions.ts`、`tasks.ts`、`terminals.ts`、`themes.ts` |
| `styles` | 5 | 4 | `affect/composer.css`、`affect/new-session.css`、`composer-tray.css`、`globals.css`、`prompt-stash.css` |
| `viewers` | 3 | 2 | `sheet/grid.ts`、`sheet/univer-data.test.ts`、`sheet/univer-data.ts` |
| `web` | 4 | 4 | `api.ts`、`hosted/relay-regions.test.ts`、`hosted/relay-regions.ts`、`push-worker.ts` |
| `src/shared/locales/en` | 11 | 11 | `bots.json`、`common.json`、`composer.json`、`host.json`、`marketplace.json`、`overview.json`、`session.json`、`settings.json`、`shell.json`、`sidebar.json`、`tasks.json` |
| `src/shared/locales/zh-CN` | 11 | 11 | `bots.json`、`common.json`、`composer.json`、`host.json`、`marketplace.json`、`overview.json`、`session.json`、`settings.json`、`shell.json`、`sidebar.json`、`tasks.json` |
