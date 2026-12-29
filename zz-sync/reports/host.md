# Kettu 0.1.112 → 0.2.0 预发布 · 主机与主进程

## 表 1　建议先单拿的 9 组

**先保文件、设置、回复和登录，再修窗口与连接。** 下面按鱼鱼 0.2.17（V，`e3448923`）、`origin/dev`（D，`9baffeeb`）、#2228 的 `origin/sync/kettu-desktop-0.1.112`（S，`db2a3b4a`）分开判断。A = `src/agent-host/`，M = `src/main/`，S/ = `src/shared/`，R = `src/renderer/src/`。行号按对应快照。复现列为隔离验证步骤，三项纯逻辑演算见表后，未运行桌面、系统或联网试验。

|优先项与影响|鱼鱼证据和复现条件|上游修法|单拿文件、依赖与冲突|
|---|---|---|---|
|1　#13175、#13410、#13412　Markdown 和同名图片丢失|V/D 的 A/artifacts/project-files.ts:633、879 和 S:665、910–915。文档保持同步，外部改写或删除 .md，再出新版。另在原图目录放同名新图，或让第 2 张图写失败。旧实现直接覆盖，先写正文，已认领的目录中整批替换图片。|保存正文 mtime/size 与逐图归属。导出后及写入前复查，变更时停止同步并通知。图片避让、改链接，先图后文，失败按写后状态尽力回滚。|改了收，大。A/artifacts/project-files{,.test}.ts、A/host.ts 的 remove 接线。D/V 已支持 expectedStamp，但写入返回值与 S 不同，先补 A/files.ts 保存后回传文件状态。旧记录无 stamp 时上游不能识别首轮外改，建议先重新确认。保留路径防护，不能无条件删图。|
|2　#13436　设置带 BOM 被当坏文件|V/D/S 均有。给有效 settings.json 前加 U+FEFF 再读。M/json-file.ts:44、D settings.ts:155 原文解析，:579、784 走副本或隔离，偏好可能重置。A/settings-file.ts:59 拒读。|只为解析去开头一个 BOM，空白处理沿用。|收，小。M/{json-file,settings}.ts、A/settings-file.ts、M/json-file.test.ts。无前置，保留原始指纹、noteStamp、备份与锁。|
|3　#13477　立即发送截断回复、Bot 渠道漏发|V/D/S 均有。思考与正文尚在流式输出时插话，等待 steer 回包期间再来尾块。D A/sessions.ts:30911 直接插用户行，:34719 只在后台等待时收尾。再让插话退回新一轮，bots/channel-replies.ts 的中间 cancelled 会提前取走附件。|插话前刷补丁，成功后收拢尾块、关闭流式标记再发用户行。取消后接续保留等待与渠道附件，真正停止仍静默。|改了收，中。A/sessions.ts、sessions/{steer-flush,live,streamed-text,steer-streaming-flush.test}.ts、acp/{connection,v2/connection}.ts 里清缓冲部分、bots/{channel-chats,channel-replies,channel-chats.test}.ts。S/thread-items{,.test}.ts 同步修正文被折叠。保留鱼鱼队列、sentOn 和 sendNext 的条目 ID、回执，无须引入归档或新 RPC。|
|4　#13476　SSH 书签错绑凭据|V/D/S 均有。仅用合成元数据，A 端明确指定托管 ID，B 端同 ID 是本机文件或代理，或托管项未到但已有本地绑定。M/sync/local-adapter.ts V:2532、D:2479、S:2502 只验 ID 或沿用旧绑定。|仅托管密钥或密码可按 ID 绑定。缺失或来源冲突时清掉错误关联、延后并提示。没指定远端 ID 时保留本机非托管选择。|改了收，中。M/ssh-vault.ts、M/sync/{ssh-bookmarks,local-adapter}.ts、S/ssh-vault.ts、A/ssh/client-pool.ts、M/{ssh-vault,sync/ssh-bookmark-sync}.test.ts，配 R/features/settings/ssh-servers 提示。S 的 local-adapter.ts:2396、2562 另按 ID 写删凭据，须在写删前校验来源。保留鱼鱼信任与冲突流程，不引入云同步引擎。|
|5　#13211　部分提交留下只有 BOM 的文件|D/S 有，V 尚无此模块。删掉带 BOM 的 UTF-16LE/BE 或 UTF-8 文件，部分提交勾全删行。D A/git/partial-commit.ts:173、183 拼出 2 或 3 字节，:516 无法走删除分支。|新增侧选中零行、删除侧保留零行都输出 EMPTY_BYTES。只删中间行保留 BOM。|收，小。A/git/partial-commit{,.test}.ts。D 可独立拿，S 对应 :192、210。与过滤器无依赖。|
|6　#13470　macOS 窗口隐藏仍占核|V/D/S 有同路径。显示持续动画后 Cmd-H 或关窗隐藏，若 document.hidden 仍为假，R/lib/page-visibility.ts:7 不会停。M/window-visibility.ts 还混合了失焦与隐藏。用活动监视器对比，另测窗口只失焦。|区分真正隐藏和延时失焦，合并主进程通知与 DOM 可见性，停掉看不见的动画和循环。|改了收，中。M/{window-visibility,window}.ts、S/ipc.ts、R/app/{commands,bootstrap}.ts、R/lib/{page-visibility,beat}.ts、R/stores/frame-batch.ts 及动画调用点、hidden-window-pause 测试。保留失焦宽限与鱼鱼背景设置，和第 7 组共文件，单改主进程无效。|
|7　#13187、#13483　Windows 黑屏或反复退出|V/D/S 有同路径。模拟图形进程异常后切换终端，M/graphics.ts:115 只记后续启动，WebGL 仍可能重建。再测禁用硬件加速配透明主题、置顶窗口反复显隐。|当次广播 gpu-crashed，终端退回 DOM。软件合成强制不透明，置顶去重，抑制显隐重入和振荡。|改了收，中。M/{graphics,theme-window,window,window-visibility}.ts、S/ipc.ts、R/app/commands.ts、R/features/terminal/{webgl-policy,xterm-registry}.ts 及 graphics、window-visibility、webgl-fallback 测试。另取 M/tray{,.test}.ts 的托盘恢复菜单。两个修复可分拿，与第 6 组一起核窗口。|
|8　#13551　时钟快导致中继反复断连|V/D/S 均有。用假时钟快 2 小时，服务返回 1 小时有效期。D S/account-api.ts:779–797 直传 expiresAt，M/relay-token.ts:243、264、281–285 过早刷新，失败会放弃仍可用的凭据。仅影响经中继的路径。|优先按 expiresIn 秒折算，次按 HTTP Date 算剩余时间，缺两者沿用旧值。429、持续 4401 退避并尊重重试时间。|改了收，中。S/account-api、M/relay-token 及各自测试。兼容旧服，保留 rd=1、nodeTokens、分组和强制续期。若响应没有相对时间也没 Date，单改客户端不能消除时差。|
|9　#13473　Windows 使用脚本代理时 Codex 起不来或恢复失败|V/D/S 均有。模拟 VPN 代理按域分流、account/read 卡住但 config/read 正常，再切换代理。A/codex/connection.ts V:1157、D:1067、S:861 用前者判断进程存活，可能误判。|改用本地 config/read 探活，旧版回退。账号预读限时，刷新系统代理，识别 Windows PAC/WPAD 和分流，变更时只回收空闲进程。|改了收，中至大。A/codex/{connection,unresponsive-recovery.test}.ts、A/{connection,network,proxy-resolve,system-proxy-env,shell-env,agents,agent-manager/config-watch,host}.ts 代理部分、system-proxy-env.test.ts。D 缺 S 的 isPac 接口，可先拆探活。保留自有账号读取顺序和显式代理。|

纯逻辑复核用内存合成值。带 BOM 的 JSON 直接解析为 SyntaxError，去首字符后读回 marker=7。空行数组拼接 UTF-16LE、BE、UTF-8 的 BOM 分别留下 2、2、3 字节，按新分支均为 0。中继样例假设登录未到期，剩余时间从 −60 分钟变为 60 分钟，按提前 10 分钟更新，下一次调度从 30 秒变为 3000 秒。这些演算只验证分支条件。

**点名项中另两组应随 #2228 补齐。** V、D 尚未走下列新路径，不能据发布说明判定线上已有同因故障。

- #13216、#13217　让允许子会话的定时任务最后一份汇报丢弃，或子活全失败。V/D 的 A/routines/manager.ts:1793/1832 按本轮结束，仍有早报风险。S 已等子活，A/sessions.ts:47495 在 A/sessions/idle-reports.ts:576–580 释放欠报前通知，会一直等到超时。S 的 routines/subsessions.ts:152、bots/routine-runs.ts:612 还可能报成功。前置是 S 的等待机制。先释放再通知，失效分支也通知。S 的 deliverReport 第五参已是 TurnSource，另传释放回调。联动 A/routines/{manager,subsessions}.ts、host/routine-bots.ts、bots/{manager,routine-runs,handoff-outcome}.ts 合并父子结果。
- #13178、#13179、#13215　V/D 没有 A/bots/remote-handoffs.ts 这套跨机交接。S:442–478、1109–1174 已做部分重启恢复和附件复核。用重启跨过回报、取消重试后旧结果晚到、并行子项全完而父单仍 waiting_requests 三个顺序复核。基于 S 的交接记录，接 A/bots/{remote-handoffs,manager,handoff-delivery,work-lifecycle}.ts，串行落盘、旧记录恢复状态与时间（不能恢复旧附件）、按尝试次数隔离迟到结果，子项结清后重排总结，保留现有读失败保护。


**两个相邻风险**。建议给 #13179 的本机路径先做回归。V/D 的 A/bots/manager.ts:21864/21918 已按父单号认子交接。D:20397 允许父单先失败，:14638、14196、13905 沿用单号重试并更换会话。若旧子项仍在跑，旧失败晚到可能在 :21998–22006 记给新尝试，:20428 据此报全败。只取父会话和尝试匹配、取消解绑与异步复核，无须提前引入跨机模块。尚未用真实调度证明时序，未计入已确认的跨机问题。#13488 影响从 ZCode 导入且缺默认模型的会话，历史仍能打开，续聊受阻，列为次优先，见逐项表。

## 表 2　用户行为、存盘和兼容性

|涉及项|相对鱼鱼 S 会变什么|移植边界和旧端处理|
|---|---|---|
|数据库|实读 A/threads/db.ts 和 A/usage/db.ts。会话库、usage.db 的 SCHEMA_VERSION 依次为 V 17/11、D 19/11、S 20/12；上游两棵树均 20/11。|本次增量没有 SQL 迁移。保留鱼鱼 20/12，尤其不能把用量库改回 11。D → S 的升级另算。|
|#13175 等文档同步|state/artifact-project-files.json 的 synced[id] 加 stamp{mtime,size}、pictures 源路径到目标路径的映射。外改或删除会停止同步，同名新图换名。|旧 Office 记录另有 stamp。旧 Markdown 无基线时避免盲目覆盖。mtime 和 size 同时未变无法识别内容替换。改过的已归属图片也不能等同于无关同名图。|
|#13405、#13211、#13436|筛选值上限 255 → 32767 字符，无法完整表示的条件按列舍弃并报告。全部删行按删除处理。JSON 只容忍文件头 BOM。|不改文档格式号。旧端可能拒读超 255 字符的筛选条件，保留损失提示。设置文件仍按原文做并发校验。|
|#13561、#13671 归档|顶层用户会话自归档要求 summary，工具声明 title/done/outputs/not_done，可带 suggestions。先落摘要，正常结束且没有用户续话、待处理项或后台工作才归档。普通子会话仅回父会话，Bot 工作遵从现有开关。|用户显式要求和设置约束都保留。注入说明与实际权限检查分开。摘要持久化失败不归档，回复先到要撤销待归档。|
|归档数据|state/sessions.json v1 及 SessionSummary 加 autoArchived{at,inboxItemId?}，恢复清除。state/agent-inbox.json v1 加 autoArchiveSummary、notDone（最多 1000）、sessionArchived、wasArchived、facts[].url、完成信息中的 PR.state。|旧记录字段可缺。保留独立未答请求，落盘失败只回滚本次变更。旧客户端写回可能丢未知字段，不能以此推断已读或同意归档。|
|归档发送|新增 sessions.send → {itemId: string 或 null}，sessions.prompt/queue/switchAgent 及 send 增 unarchive?。sessions.toolArchive 和远程 Bot archive_session 增 summary?。turn-ended 可带 inboxItemId，通知跳 open-inbox-item。|保留 ifUnused、来源、requestId、插件权限和所属主机。旧机没原子恢复，按能力走原有 unarchive 与发送，超时先核回执。旧通知仍可打开原会话。|
|#13486 远端控制|核对 v0.2.14、15、16、17、D 的 S/agent-host.ts，均有 prompt、queue、retry、cancelContinue、resumeInterrupted、unarchive，均缺 planContinue、goalAction、interruptSteer、send。S 已补前三项，仍缺 send。|优先用能力和明确的方法不支持错误。目标暂停、取消可退到 sessions.cancel，恢复不伪报成功，按需唤醒补 retry 和 resumeInterrupted。不能按上游 0.1.x 版本号判鱼鱼 0.2.x。|
|#13178、#13179、#13215|state/bots-remote-handoffs.json v1 里的 settledInbound 在 S 已有，outbound 增 sourceRequestAttempt?。sourceRequestGeneration 只在内存。上游最近结果最多保留 200 条。|串行写，退出时等写完。读坏继续拦写，重启后补查历史不能伪造摘要。新尝试不能接收旧交接结果。|
|#13184、#13216、#13217|BotDelivery.passedInChat? 区分主对话追问和实际返工。追问后清提醒，未处理的交付仍能合并、开 PR 或丢弃。定时任务按子项结局回写失败。|旧 passedAt 无新标记照旧。已合并、已丢弃、已清理、正在执行和真正返工都不恢复按钮。|
|#13507|state/bots-runtime.json 增 webhookSignedSeen，保存已验签的摘要和过期时间，最多 4096 条。GitHub 30 天，带时间戳的两类 10 分钟。|删除或更换钩子清相应状态。沿用本家送达号和失败重试语义，未受理不算完成。|
|#13560|TaskSummary 新增可选 edges、sendBackLimit，steps 增 displayName、roundStartedAt。连线含 from、outcome、label、to、end、back、taken、limit。|缺边沿用线性展示，保留鱼鱼总览。新图、离开期间摘要和两栏整页均不据此默认开启。|
|#13319、#13521、#13479|原生 Pi、信任的定时任务可更准确地继承已获授权的操作范围，允许的非 Git 目录可能成为可写根。|仅确认来源后生效。受项目、工作树、角色、远端授权与当前轮上限共同约束，外部消息、未知目录、只读与撤权继续收紧。|
|#13529、#13174、#13173、#13130|Kimi auto 对应完全访问，yolo 对应按需询问，授权界面和确认次数会变。未识别的模式不放宽。自动模式对嵌套命令增加询问。安装包直开路径拒绝。|沿用现有确认和本机认证，复核存量 Kimi 选择，不能静默升级权限。到额度仍由人决定是否切换。|
|#13510、#13476|端口转发要求执行级授权，询问模式或生产环境按执行策略确认，降为只读就关闭。ssh-servers.json v1 增本机 syncCredentialIssue?，值 waiting_credential 或 source_conflict。|明确指定的凭据未到或来源冲突时阻止连接。认证类型变化换 ID，其他书签在用的旧项保留。状态不随书签同步。|
|#13501|各同步后端 approvals.json v1 加内部 fieldChecksums?。程序环境值、启停、适用范围、插件配置与通道、工作流来源等变化会重新请人批准。|旧审批可能多问一次，不向页面返回字段摘要。鱼鱼来源恢复、拒绝重审和持久化保持原样。|
|#13480|settings:remove-agent 增第 3 参 options 或 null，远程 settings.removeAgent 可带 permanent?。Windows 回收站失败可选保留目录或明确确认永久删除。|默认仍进回收站。旧机不露新操作。仅应用自建且范围可证的目录可进入永久删除流程。|
|#13470、#13187、#13483|window-hidden 可带 blurredOnly，新增 gpu-crashed。真隐藏停活跃绘制，Windows 关闭加速改用不透明窗口，故障后终端当次退 DOM，托盘增加恢复入口。|同一安装包的主进程和渲染端联动。终端子进程控制通道另加 terminal-host:alive、idle-check(requestId)、idle-status(requestId,idle)，需同步 src/terminal-host。|
|#13301、#13527|state/island-snapshot.json v1 从随助手启用变为首次显示后默认跨平台导出，退出写离线。助手协议仍 4。|保留脱敏，分开助手与快照生命周期。ready.features 声明 display 才发屏幕更新，保留旧助手可用路径。|
|#13186、#13485|Windows 交回后短暂忽略本次点击余波。远端 caller.turnId? 区分各轮，structuredContent.reason? 区分用户停止、配对权限、主机关闭、系统权限、会话状态、离线。|本轮停止持续有效，下一轮先释放前次占用，缺字段走原逻辑。切勿因迟到事件重开已撤销的控制权。|
|#13551、#13473|中继按相对寿命调度并在拒绝时退避。Windows 遇脚本代理不把某个域的代理扩到所有域。Codex 会话前账号读取约 10 秒超时后改做本地探活。|无新中继节点协议要求，保留分区、远程桌面路径和手设代理。旧 Codex 不支持本地探活再回退。|
|#13475、#13214、#13224、#13477、#13213|登录后可见模型、取消时快回重排、旧目标读取作废、插话前回复不折丢、按业务参数区分批量调用。|不新增用户开关，保留停发和队列顺序。延迟更新不能覆盖用户新选择。|
|#13482、#13484、#13488|OMP 模型、MiniMax 运行配置和 ZCode 导入后的模型恢复规则变更。同一服务商启动失败后允许换模型。|仅改会话或启动副本，保留用户明确选择、凭据作用域。上游推广目录序号 15 → 16 与 Codecat 地址均不跟，鱼鱼维持自有目录 13。|
|#13481、#13474、#13487|Exa 显式登录从匿名探测改到登录入口。新装通用名 MCP 按标题或厂商命名。插件模型下拉会隐藏无法调用的选项。|已有名字不重写，未知或旧选项不可用时提示重选，不删除旧配置。|
|#13526、#13548、#13340、#12897|若接暂存菜单，清空少一次确认、可撤销，指向草稿预览两行。默认回答偏向文字，九类核心卡保留，旧卡仍能读。调主题按帧合并。|暂存改版须和页面一起移植。保留旧草稿、已装市场卡、用户禁用卡片选项和鱼鱼主题失效规则。|


## 逐项取舍

**共 66 项。收 11，改了收 48，不收 7。** 按能单独移植或拒绝的改动计数，同因关联号合并，需分取的同号拆行。表 1、表 2 和范围外说明不再计数。规模按移植与联调工作量估算，小为局部判断或测试，中为单条功能跨文件，大为多状态、跨进程或授权联动。

文件列含上游实际变化的测试。A/、M/、S/ 见表 1，其他路径从仓库根算。行号未标版本时均指鱼鱼同步分支 S。编号依[上游预发布说明](https://github.com/KettuAI/kettu/releases/tag/v0.2.0)和对应测试归类，无法由压缩历史区分的保留组号。

### 文件、设置、Git 与本机同步

|序号|上游编号与变化|取舍|规模|涉及文件|鱼鱼现状、理由与冲突|
|---|---|---|---|---|---|
|1|#13175、#13410、#13412　Markdown 外改、图片冲突与写失败|改了收|大|`A/artifacts/project-files.test.ts`<br>`A/artifacts/project-files.ts`<br>`A/host.ts`|S 只给 Office 校验文件状态，Markdown 仍直接覆盖。按表 1 做正文冲突、逐图归属和失败恢复。S 的 files.ts:1854 已能返回实际文件状态，保留它。|
|2|#13405　长筛选值不再被截短后误隐藏整行|收|中|`A/artifacts/types/xlsx-losses.ts`<br>`A/artifacts/types/xlsx.test.ts`<br>`A/artifacts/types/xlsx.ts`<br>`S/artifact-sheet.ts`<br>`S/xlsx-read.ts`|S 仍限 255，xlsx-read 按值过滤再截数量，xlsx-losses 另用正则。改用同一个 parseAutoFilter 计算是否整列失真，保留 1000 项上限和现有导出防护。#13498 的相对列排序只改 R/viewers/sheet/grid.ts。|
|3|#13211　删空部分提交不残留 BOM|收|小|`A/git/partial-commit.test.ts`<br>`A/git/partial-commit.ts`|S 源文件与旧上游一致。只动单边增删分支，按三种 BOM 分别验全删与删中间行。|
|4|#13172　显式 Git 写入保留仓库过滤器|不收|小|`A/git/safe-config.test.ts`<br>`A/git/safe-config.ts`|S 的 hardenGitExec:447 对非读取直接返回，:323 的现有测试已要求 add 和 status 都保留过滤器。上游旧版统一关闭、再为写操作豁免的前提不成立，移植会改变本家的读取语义。|
|5|#13436　带 BOM 的设置仍可读|收|小|`A/settings-file.ts`<br>`M/json-file.test.ts`<br>`M/json-file.ts`<br>`M/settings.ts`|三处解析需一致，S 的 settings.ts 另有同身份备份与并发保护，仅合解析行。详见表 1。|
|6|#13476　SSH 同步防错绑、同 ID 来源冲突|改了收|中|`A/ssh/client-pool.ts`<br>`M/ssh-vault.test.ts`<br>`M/ssh-vault.ts`<br>`M/sync/local-adapter.ts`<br>`M/sync/ssh-bookmark-sync.test.ts`<br>`M/sync/ssh-bookmarks.ts`<br>`S/ssh-vault.ts`|自有同步同样按 ID 绑定。取解析、存储、连接前阻断及单测，保留本地设备信任、凭据写删前复核和冲突副本。和 #13510 的租约判断分开。|
|7|#13501　程序环境或授权相关配置变化后再确认|改了收|中|`M/sync/gate.test.ts`<br>`M/sync/gate.ts`|S gate.ts:86 仅列环境变量名，插件和工作流也漏部分执行字段。收规范化、按字段比较、重新审批，保留 withOriginalSource、writeForSync、reconsiderRejected，不替换引擎。|
|8|#13510　只读授权不能建立可写 SSH 转发|改了收|中|`A/ssh/bot-access.test.ts`<br>`A/ssh/bot-access.ts`<br>`A/ssh/forward-gate.ts`<br>`A/ssh/port-forward.test.ts`<br>`A/ssh/ssh.test.ts`<br>`A/ssh/tools.test.ts`<br>`A/ssh/tools.ts`|S tools.ts:2715 左右仍用 mayRead，bot-access.ts:200 仍按 read 跟踪。执行级检查、确认、降权关闭一起移。保留本家回环限制、指纹、审计与异步后撤权复查。|
|9|#13130　安装包不经普通文件直开|收|小|`M/executable-path.ts`<br>`M/open-file.test.ts`|S executable-path.ts 同旧上游。补 msix、msixbundle、appx、appxbundle、appinstaller、dmg、deb、rpm。现有 open-file.ts 复核原路径及真实路径，命中直接拒绝。|
|10|#13480　Windows 回收站失败后仍能移除自定义智能体|改了收|中|`M/agent-folders.test.ts`<br>`M/agent-folders.ts`<br>`M/host-admin.ts`<br>`M/ipc.ts`<br>`src/preload/index.ts`<br>`S/ipc.ts`<br>`S/remote/host-admin.ts`|S 已带停止占用和短重试，重试后仍会失败。保留共享目录脱钩、失败回滚，用户自选路径禁止永久删，远程只能在明确支持时提供新选项。|

### 主进程、远程与终端

|序号|上游编号与变化|取舍|规模|涉及文件|鱼鱼现状、理由与冲突|
|---|---|---|---|---|---|
|11|#13470　真隐藏时停止动画与周期更新|改了收|中|`M/window-visibility.test.ts`<br>`M/window-visibility.ts`<br>`M/window.ts`<br>`S/ipc.ts`|S window-visibility.ts 与旧上游同版。只失焦的窗仍可见，按表 1 配套页面。保留未读计数与前后台判断。|
|12|#13187　图形进程崩溃后当次禁用 WebGL|改了收|中|`M/graphics.ts`<br>`S/ipc.ts`|S graphics.ts 仅记录故障供下次启动。广播后让打开的终端切回 DOM，还要阻止后续重建 WebGL，不改鱼鱼重启策略。|
|13|#13187　终端空闲探测减少端口和进程资源占用|改了收|中|`M/terminal-host.test.ts`<br>`M/terminal-host.ts`<br>`S/host-control.ts`|S terminal-host.ts:287 每次创建 MessageChannelMain。改复用控制通道并带请求编号，终端子进程增 --expose-gc。须同接 src/terminal-host/{idle-reclaim,start,index,server,terminals,windows-busy}.ts 及测试，保留 mappedRoots，和 GPU 广播可分开。|
|14|#13483　软件绘制黑屏、反复显隐和托盘无响应|改了收|中|`M/graphics.test.ts`<br>`M/graphics.ts`<br>`M/theme-window.ts`<br>`M/tray.test.ts`<br>`M/tray.ts`<br>`M/window-visibility.test.ts`<br>`M/window-visibility.ts`<br>`M/window.ts`|S 未把硬件开关接入材质选择。Windows 回退不透明，置顶幂等、显隐限频，右击按需构建并备最小恢复菜单。Linux 保留静态菜单，保留鱼鱼托盘入口。|
|15|#12897　调整主题时减少目录读取和重复计算|改了收|中|`M/theme-budget.test.ts`<br>`M/theme-budget.ts`<br>`M/themes.ts`<br>`S/theme-tweak-queue.test.ts`<br>`S/theme-tweak-queue.ts`<br>`S/theme-tweaks.ts`<br>`S/themes.ts`|S themes.ts:2893 仍读完整主题包。收按指纹缓存、每帧合并、按色系缓存解析。保留外部改动失效，读取失败不记零。100% 不合格直接跳过中间透明度的优化须先验证对比度单调性。|
|16|#13301　跨平台程序重新能读灵动岛快照|改了收|中|`M/index.ts`<br>`M/island-snapshot.test.ts`<br>`M/island/bridge.ts`|S bridge.ts:387、1345 仍绑定助手开关。将快照与 macOS 助手解耦，退出写离线。默认导出的脱敏范围与额外主机订阅要单审。|
|17|#13527　首窗已显示也能及时启动灵动岛|改了收|小|`M/index.ts`<br>`M/island-snapshot.test.ts`<br>`M/island/bridge.ts`<br>`M/island/displays.ts`<br>`M/island/protocol.ts`|S index.ts:4297–4303 仅后发 show 走完整启动。启动回调合一，握手后补样式和屏幕状态，保留 denyDuringRefresh，确认本家助手声明 display 后再用新版推送。|
|18|#13551　时差下中继续期、限流和重复拒绝退避|改了收|中|`M/relay-token.test.ts`<br>`M/relay-token.ts`<br>`S/account-api.test.ts`<br>`S/account-api.ts`<br>`tools/testing/projects.mjs`|表 1 所列路径存在。请求封装保留鱼鱼 daemon 状态与错误脱敏。tools/testing/projects.mjs 的隔离登记只随网页 relay-regions.test.ts 的全局模拟一起拿。|
|19|#13486　跨版本自动继续、目标控制和唤醒|改了收|中|`M/host-sessions.ts`<br>`S/remote-session-compat.test.ts`<br>`S/remote-session-compat.ts`|S 缺兼容助手，M/host-sessions.ts 未覆盖 retry、resumeInterrupted 按需唤醒。实际旧版方法矩阵见表 2，保留错误本地化和原有继续路径。|
|20|#13186　Windows 交回控制后避免马上又暂停|改了收|中|`A/computer/service.test.ts`<br>`A/computer/service.ts`<br>`A/computer/user-input.test.ts`<br>`A/computer/user-input.ts`<br>`M/computer-overlay.test.ts`<br>`M/computer-overlay.ts`|S 用户输入探测重复拉起进程，浮层重复更新矩形。复用空闲 60 秒退出的 PowerShell 探测进程，交回后给点击余波 350 毫秒宽限，切窗口清旧监控，修浮层点击与层级。保留多屏和远控保护。|
|21|#13485　新一轮可重新操控此前停止的配对电脑|改了收|大|`A/computer/remote-router.ts`<br>`A/computer/service.test.ts`<br>`A/computer/service.ts`<br>`A/computer/tools.ts`<br>`A/validate/methods/computer.ts`<br>`M/remote-desktop/host-helpers.ts`<br>`M/remote-desktop/host-service.ts`<br>`S/computer-use.ts`|S 按设备与会话记录停止，跨轮可能不清。按轮传递标识、重试释放，结构化区分权限和主动停止。保留鱼鱼控制权与隐私屏，上游只比 turnId 不相等，需防旧轮晚到误解锁。|
|22|#13185　远端 Bot 终端入口与状态|改了收|小|`S/bot-open-targets.ts`|S 缺顶部按钮状态推导。只在允许且有会话和已开面板或标签时显示，忽略过期状态。实际键盘输入、连接路由在渲染侧，单移此文件不能修复输入。|

### 会话、Bot、定时任务与工作流

|序号|上游编号与变化|取舍|规模|涉及文件|鱼鱼现状、理由与冲突|
|---|---|---|---|---|---|
|23|#13477　插话前保住正文与渠道附件|改了收|中|`A/acp/connection.ts`<br>`A/acp/v2/connection.ts`<br>`A/bots/channel-chats.test.ts`<br>`A/bots/channel-chats.ts`<br>`A/bots/channel-replies.ts`<br>`A/sessions.ts`<br>`A/sessions/live.ts`<br>`A/sessions/steer-flush.ts`<br>`A/sessions/steer-streaming-flush.test.ts`<br>`A/sessions/streamed-text.ts`<br>`S/thread-items.test.ts`<br>`S/thread-items.ts`|S sessions.ts:31343–31360 以条目 ID 定位 sendNext。保留撤销与来源标记，兼顾后台恢复和跨会话插话。thread-items 只修思考尾段误折入步骤，原步骤样式不动。|
|24|#13178　接收方重启后还能取回回报|改了收|中|`A/bots/cross-host-handoff-lifecycle.test.ts`<br>`A/bots/manager.ts`<br>`A/bots/remote-handoffs.ts`|S remote-handoffs.ts:442–478、1109–1174 已保存 settledInbound、复核附件、区分损坏。补串行写、退出 flush 和旧历史查状态。保留先持久化再通知。|
|25|#13179　避免把旧尝试的结果归给新任务|改了收|大|`A/bots/cross-host-handoff-lifecycle.test.ts`<br>`A/bots/handoff-delivery.ts`<br>`A/bots/manager.ts`<br>`A/bots/remote-handoffs.ts`<br>`A/bots/work-lifecycle.ts`|S manager.ts:22014 仍按父单号匹配。加会话、尝试和内存代次，重试、停止、替代时解绑并在等待后复核。保留本家 workTurnGuard、远端重试回滚。本机风险见表 1 后。|
|26|#13215　并行交接结束后主对话能继续总结|改了收|大|`A/bots/cross-host-handoff-lifecycle.test.ts`<br>`A/bots/handoff-delivery.ts`<br>`A/bots/manager.ts`<br>`A/bots/remote-handoffs.ts`|S remote-handoffs.ts:933–953 直接回传会漏掉父单收尾。复用结算与 awaiting_summary 排队，丢报告也收尾。保留来源限制、附件所属机和回复建议。|
|27|#13216　被丢弃的汇报不再挂住定时任务|改了收|小|`A/sessions.ts`<br>`A/sessions/idle-reports.test.ts`<br>`A/sessions/idle-reports.ts`|S idle-reports.ts:300 失效只清计数，:576–580 异步后才清。改为清完再通知，保留 deliverReport 第五参 TurnSource，增加独立释放回调。|
|28|#13217　子工作全失败时定时任务不报成功|改了收|中|`A/bots/handoff-outcome.ts`<br>`A/bots/manager.ts`<br>`A/bots/routine-runs.ts`<br>`A/host/routine-bots.ts`<br>`A/routines/manager.ts`<br>`A/routines/subsessions.test.ts`<br>`A/routines/subsessions.ts`|S subsessions.ts:152 写死成功。综合会话错误、登录、父单与直接子交接结果，Bot 账和任务历史一致。保留取消、错误翻译和报告策略。|
|29|#13697　防止 Bot 名下的定时任务被提前归档|不收|小|`A/bots/manager.test.ts`<br>`A/bots/manager.ts`|S manager.ts:18066 已核会话与请求同为 routine 后继续处理，避免误判为接管。保留更精确的判断，不换上游分支。启动、等待审批、完成回报可作为回归场景。|
|30|#13479　定时任务跨机保留获准的原生模式|改了收|中|`A/bots/bot-main-permissions.test.ts`<br>`A/bots/bots.test.ts`<br>`A/bots/manager.ts`<br>`A/sessions.ts`<br>`M/bot-remote-dispatch.test.ts`<br>`M/bot-remote-dispatch.ts`<br>`S/bot-grants.ts`|S manager.ts:14444 已可传 full-access，尚缺 :12508、14363、M/bot-remote-dispatch.ts:389、sessions.ts:16418 等对受信 routine 的显式限制模式透传。保留 outsideTurns、撤权、旧机 scope 与根目录检查。|
|31|#13319　原生 Pi 交给 Bot 不再意外降成只读|改了收|中|`A/bots/bot-main-permissions.test.ts`<br>`A/bots/manager-deps.ts`<br>`A/bots/manager.ts`<br>`A/bots/remote-handoffs.ts`<br>`A/host.ts`<br>`A/sessions.ts`<br>`A/sessions/native-caller.test.ts`<br>`A/sessions/native-caller.ts`|S sessions.ts:43425 无模式返回空，交接用插件兜底。只对已证实的顶层原生用户会话推级，再取各授权上限的最小值。自定义未知模式、规划和子会话不自动给满权限。|
|32|#13521　Bot 能写已授权的非 Git 项目|改了收|大|`A/bots/bot-main-permissions.test.ts`<br>`A/bots/bots.test.ts`<br>`A/bots/manager.ts`<br>`A/bots/remote-handoffs.ts`<br>`A/bots/work-roots.test.ts`<br>`A/bots/work-roots.ts`<br>`A/sessions.ts`<br>`A/sessions/native-caller.test.ts`<br>`A/sessions/native-caller.ts`|S manager.ts:4190、sessions.ts:13117 只带额外目录。增加授权根并传 additionalDirectories。鱼鱼另有 sessions/permission-scope.ts 和 launchMapping。读目录失败不能当普通非 Git 目录，保留工作树隔离。|
|33|#13184　追问后未处理的合并操作仍可用|改了收|中|`A/bots/delivery-actions.ts`<br>`A/bots/delivery-triage.test.ts`<br>`A/bots/delivery-triage.ts`<br>`A/bots/delivery.test.ts`<br>`A/bots/delivery.ts`<br>`A/bots/manager.ts`<br>`S/bot-delivery.ts`|S 依赖 passedAt，追问与返工混在一起。增加 passedInChat，联动按钮与服务端操作判断，保留工作树清理、真实返工与运行中保护。|
|34|#13507　验签推送跨重启去重|改了收|中|`A/bots/bot-webhooks.test.ts`<br>`A/bots/manager-timings.ts`<br>`A/bots/manager.ts`<br>`A/bots/storage.ts`<br>`A/bots/webhook-dedup.ts`|S manager.ts:16919 的签名去重只处理原有一种来源，另有本家送达号去重。新增已受理推送的签名摘要去重，不能吞掉正常失败重试、合并送达和并发首单的真实结果。|
|35|没写　延迟清理测试改用分段假时钟|收|小|`A/bots/held-cleanups.test.ts`|S 仍一次异步推进整天。按检查间隔推进并等微任务，减少实际计时器等待，运行时清理规则不变。|
|36|#13561　顶层会话先写总结再预约归档|改了收|大|`A/guide/topics.ts`<br>`A/host.ts`<br>`A/host/inbox-controller.ts`<br>`A/inbox/store.test.ts`<br>`A/inbox/store.ts`<br>`A/session-tools.test.ts`<br>`A/session-tools.ts`<br>`A/session-tools/archive-summary.ts`<br>`A/session-tools/schema.ts`<br>`A/session-tools/types.ts`<br>`A/sessions.ts`<br>`A/sessions/auto-archive-summary.test.ts`<br>`A/sessions/auto-archive.ts`<br>`A/sessions/deps.ts`<br>`A/sessions/live.ts`<br>`A/storage.ts`<br>`S/agent-inbox.ts`<br>`S/session-auto-archive.ts`|S session-tools.ts:2068 直接预约。接现有总览和提醒，保留用户授权、置顶与待处理保护。上游 inbox/store.ts:804–824 写失败整表回滚可能撤掉并发答复，改为只回滚该项。对齐 schema 仅列字符串数组与解析器另收字符串、对象数组的差异。|
|37|#13561、#13671　回复总结能取消待归档或恢复会话|改了收|大|`A/host.ts`<br>`A/host/inbox-controller.ts`<br>`A/host/session-send-rpcs.ts`<br>`A/sessions.ts`<br>`A/sessions/auto-archive-summary.test.ts`<br>`A/sessions/auto-archive.ts`<br>`A/sessions/decision-cards.ts`<br>`A/sessions/live.ts`<br>`A/validate.test.ts`<br>`A/validate/methods/sessions.ts`<br>`S/agent-host.ts`<br>`S/host-request-limits.ts`<br>`S/plugin-exposure.ts`<br>`S/session-auto-archive.ts`|S 无 sessions.send。新增恢复与发送操作，失败回滚。保留 host.ts:12798、12938、13144 的 user 来源、请求幂等、评论批次和插件暴露边界。归档摘要回复早于轮末时也要取消归档。|
|38|#13561　本地及远端 Bot 工作先存摘要|改了收|中|`A/bots/delivery-actions.ts`<br>`A/bots/manager-deps.ts`<br>`A/bots/work-auto-archive-summary.ts`<br>`A/host.ts`<br>`A/host/inbox-controller.ts`<br>`A/inbox/store.ts`<br>`A/validate/methods/sessions.ts`<br>`M/bot-remote-dispatch.ts`<br>`S/agent-host.ts`<br>`S/agent-inbox.ts`<br>`S/bots.ts`<br>`S/session-auto-archive.ts`|S delivery-actions.ts:945 直接归档。保留 toolArchive.ifUnused、未合并和用户接手保护。上游复用任意同会话未答项的条件过宽，只复用匹配的摘要，不能覆盖待决定事项。|
|39|#13561　点击完成通知定位所属电脑的摘要|改了收|中|`A/host.ts`<br>`A/sessions/deps.ts`<br>`M/host-admin.ts`<br>`M/island/bridge.ts`<br>`src/remote-host/notifications.ts`<br>`src/remote-host/notifier.ts`<br>`S/attention.ts`<br>`S/host-control.ts`<br>`S/remote/push.ts`|S 无 open-inbox-item。只透传有效条目标识，配合现有总览，保留 hostId 和旧机打开原会话的处理，避免重复发送通知。|
|40|#13560、#12476、#13155　总览列表拿到真实分支、并行和退回信息|改了收|中|`A/workflow/views.test.ts`<br>`A/workflow/views.ts`<br>`S/overview-flow.test.ts`<br>`S/overview-flow.ts`<br>`S/workflow.ts`|S workflow/views.ts:180 只有步骤。收可选连线和显示字段，按需复用布局算法，旧主机无图保持原列表。跨机列表、离开摘要主要在页面，不替换鱼鱼总览。|
|41|#13562、#13560　走查要求总览内切两栏收件箱|不收|小|`tools/gui-smoke/run.mjs`|S tools/gui-smoke/run.mjs:308、338 已覆盖现行总览入口。上游硬等新标签与行会误报。维持鱼鱼总览和侧栏提醒，不引入整页。|
|42|#13558、#13570　标题栏走查排除标签里的交互图标|收|小|`tools/gui-smoke/title-bar.mjs`|S 脚本与旧版相同，漏排 label。只收测量规则，拖动区域本身由渲染侧修复。|

### 智能体、权限和服务商

|序号|上游编号与变化|取舍|规模|涉及文件|鱼鱼现状、理由与冲突|
|---|---|---|---|---|---|
|43|#13473　Windows 脚本代理下 Codex 启动与恢复|改了收|大|`A/agent-manager/config-watch.ts`<br>`A/agents.ts`<br>`A/codex/connection.ts`<br>`A/codex/unresponsive-recovery.test.ts`<br>`A/connection.ts`<br>`A/host.ts`<br>`A/network.ts`<br>`A/proxy-resolve.ts`<br>`A/shell-env.ts`<br>`A/system-proxy-env.test.ts`<br>`A/system-proxy-env.ts`|S 的 PAC 防护仅 macOS，已有 reconcileProxyRuntime。并入 Windows 分流判断和网络异常刷新，复用空闲回收；探活独立拿法见表 1。|
|44|#13475　Grok 登录后可选模型|改了收|中|`A/acp/connection.ts`<br>`A/acp/hidden-sessions.test.ts`<br>`A/acp/init-models.ts`<br>`A/acp/v2/connection.ts`<br>`A/agent-manager/config-watch.ts`<br>`A/agent-manager/grok-init-models.test.ts`<br>`A/agents.ts`<br>`A/connection.ts`|S agents.ts:8684 只为 CodeBuddy、Devin 刷新。ACP 两种连接读取初始化元数据 modelState/model_state，隐藏会话探测不可用也能展示。保留鱼鱼模型缓存和现有推理等级。|
|45|#13213　批量处理不同业务条目不误判死循环|收|中|`A/codex/tool-loop.ts`<br>`A/tool-loop-guard.test.ts`<br>`A/tool-loop-guard.ts`|S 仍递归忽略 id、timestamp、callId，深层参数被截断。只剔除外层调用元数据，稳定比较业务参数，覆盖 Codex 与 Pi，保留本家停止阈值。|
|46|#13214　Claude 快速回复提升为立即发送不丢图文|改了收|中|`A/claude/connection.ts`<br>`A/claude/quick-reply.test.ts`<br>`A/claude/quick-reply.ts`<br>`A/claude/unread-steers.ts`|V/D 无该模块。S quick-reply.ts:171–179 先标已读。取消后原轮结束或重发失败时恢复未读并用原始内容回队，防重复发，保留消息来源。建议与 S 同补。|
|47|#13224　旧读取不覆盖新的 Kimi 目标|收|小|`A/acp/kimi-goal.test.ts`<br>`A/acp/kimi-goal.ts`|V/D 未引入。S 与旧上游一致。目标或工作目录变化后丢弃过时结果，并发刷新补一轮，不复活已清空目标。建议与 S 同补。|
|48|#13488　ZCode 导入会话没有默认模型时能继续|改了收|大|`A/sessions.ts`<br>`A/sessions/imports.ts`<br>`A/sessions/zcode-import.ts`<br>`A/zcode/connection.ts`<br>`A/zcode/model-selection.test.ts`<br>`A/zcode/model-selection.ts`|V/D/S imports.ts:1005/1005/1042 只存模型串，zcode/connection.ts:228 只列默认模型。按会话历史或本地配置恢复，允许显式选择，独立生成运行配置。只继承用户已选且有效的绑定，保留官方选择，不迁移用户库。|
|49|#13173　Antigravity 对嵌套命令解释器补确认|改了收|大|`A/acp/agy-auto-policy.test.ts`<br>`A/acp/agy-auto-policy.ts`<br>`A/acp/agy-powershell.ts`<br>`A/acp/agy-shell-interpreter.ts`|S agy-auto-policy.ts:1998 仍用旧判断。收解释器层级检查与不确定时询问，保留鱼鱼 sensitiveReadGlob、路径和现有额外确认。|
|50|#13529　Kimi 权限名称对应真实级别|改了收|大|`A/acp/v2/connection.ts`<br>`A/sessions.ts`<br>`A/sessions/handoff-mode.ts`<br>`A/sessions/native-caller.test.ts`<br>`A/sessions/native-caller.ts`<br>`A/started-mode.test.ts`<br>`A/started-mode.ts`<br>`S/agents.ts`<br>`S/bot-grants.test.ts`<br>`S/bot-grants.ts`<br>`S/model-mentions.test.ts`<br>`S/model-mentions.ts`<br>`S/permission-modes.test.ts`<br>`S/permission-modes.ts`|S agents.ts:321 按通用字符串判断。把 agentId 贯穿 ACP、Bot、工作流、模型提及、切换与恢复，连同自有调用一起核。#13547 只见于上游 native-caller 测试注释，归此行。|
|51|#13174　手动交接、启动和恢复守住权限上限|改了收|中|`A/sessions.ts`<br>`A/sessions/handoff-mode.ts`<br>`A/started-mode.test.ts`<br>`A/started-mode.ts`<br>`S/at-limit.ts`<br>`S/permission-modes.test.ts`<br>`S/permission-modes.ts`|S 已有 carry.maxRank，sessions.ts:26224、26271 和 handoff-mode.ts:432 仍有未分级或无安全选项的处理差异。只移植清除过宽旧值、保守兜底、恢复前再核。|
|52|#13174　到达额度时自动换账号或智能体|不收|大|`A/sessions.ts`<br>`A/sessions/at-limit-helpers.ts`<br>`A/sessions/at-limit.test.ts`<br>`A/sessions/at-limit.ts`<br>`A/sessions/handoff-mode.ts`<br>`A/sessions/live.ts`<br>`S/at-limit.test.ts`<br>`S/at-limit.ts`<br>`S/limit-account-fallback.ts`|S 没有 A/sessions/at-limit 的生产路径。保留按智能体选择等待或停下、用户点选建议及手动切换，不补自动轮换与依赖。|
|53|#13482　OMP 自定义模型避免双前缀，扩展重载能继续注册|改了收|大|`A/providers/adapters.test.ts`<br>`A/providers/adapters.ts`<br>`A/providers/backup.ts`<br>`A/providers/manager.ts`<br>`A/providers/provider-extension.test.ts`<br>`A/providers/provider-extension.ts`<br>`A/sessions.ts`<br>`A/sessions/provider-switch.test.ts`<br>`A/sessions/provider-switch.ts`<br>`A/started-options.ts`<br>`A/workflow/host-agents.ts`|S sessions.ts:13586 未覆盖 OMP，扩展再次加载缺初始配置。只去当前绑定的内部前缀，保留模型 ID 内斜杠。缓存限于当前运行期，不能把凭据长驻全局。|
|54|#13484　MiniMax Code 运行配置与实际模型一致|收|中|`A/providers/acp-launch-homes.ts`<br>`A/providers/acp-launch.test.ts`<br>`S/agent-providers.ts`|S acp-launch-homes.ts 与旧上游一致，随机服务商 ID、只列目标模型、存在变体残留。改在私有副本稳定 ID、声明模型集、固定思考配置并识别旧 custom_provider 标记，保留用户原文件。|
|55|#13484　启动失败后可在同一服务商换模型再试|改了收|中|`A/sessions.ts`<br>`A/sessions/provider-switch.test.ts`<br>`A/sessions/provider-switch.ts`<br>`A/sessions/switch-agent-stopped.test.ts`|V/D/S sessions.ts:28200/28366/28548 在 failed 或 auth_required 时同服务商会卡忙碌。仅在协议兼容时重置失败连接，保留显式官方、已删除绑定和跨协议交接防护。|
|56|没写　工作流忽略失效的内部模型标识|收|小|`A/workflow/host-agents.ts`<br>`S/agent-providers.ts`|S workflow/host-agents.ts:153 过滤候选，但 :539–551 仍可复制遗留裸值。复用 isKettuManagedModelValue 回到已配默认值，保留可用服务商绑定。与 #13482 同文件可合做。|
|57|#13520　新增 ModelGo 和 Nexa API 合作预设|不收|小|`A/providers/presets.json`<br>`A/providers/providers.test.ts`<br>`tools/lint/css-colors.mjs`|S providers.test.ts:2939–2941 明定合作预设只有 yuyu。上游含推广跳转、广告与合作目录断言，不加对应品牌图例外。用户自配服务商入口照旧。|
|58|没写　Codecat 换四类 API 域名、删提示并更新目录序号|不收|小|`A/providers/presets.json`<br>`A/providers/providers.test.ts`|S 无 Codecat 项。继续使用自有序号与更新来源，不把既有凭据指向新域名。|
|59|没写　新增赞助卡与品牌图标嵌入|不收|小|`tools/sponsors/generate-cards.mjs`|S 无该脚本，沿用既定赞助排除项。|

### 市场、插件、回复与输入

|序号|上游编号与变化|取舍|规模|涉及文件|鱼鱼现状、理由与冲突|
|---|---|---|---|---|---|
|60|#13481　Exa 登录弹出浏览器授权|改了收|小|`A/marketplace/catalog.test.ts`<br>`A/marketplace/catalog.ts`<br>`A/marketplace/connections.ts`<br>`A/marketplace/oauth.test.ts`<br>`S/marketplace.ts`|S catalog.ts:146 只标官方，connections.ts:248 直接探测匿名地址。仅对注册表该项的标准地址使用登录入口，保留自有请求头检查和公网 HTTPS 校验，不因预设而放宽本地请求。|
|61|#13474　新装 MCP 名称能区分厂商|改了收|小|`A/host.ts`<br>`A/marketplace/mcp-tools.test.ts`<br>`A/marketplace/mcp-tools.ts`<br>`S/marketplace.test.ts`<br>`S/marketplace.ts`|S marketplace.ts:253 取最后段，通用 mcp 名称会重复。新增标题、厂商兜底和去重。上游 host.ts 的调用在鱼鱼已搬到 A/host/workflow-market-tools.ts:117，还要改 A/marketplace/mcp-tools.ts:918，旧名不动。|
|62|#13487　插件只列真正能调用的模型|改了收|中|`A/plugin-runtime/model-ask.ts`<br>`S/plugin-model-ask.test.ts`<br>`S/plugin-model-ask.ts`|S 运行时有 ready 和非聊天过滤，页面没有共用条件。共享可用性规则。只申请 sessions.start 且未要 models.ask 才允许智能体模型；其余按可调用的聊天模型过滤，保留本家授权和拒用名单。|
|63|#13523、#12228、#13572　市场作者头像不再重复拼接接口前缀|收|小|`M/market-people-api.test.ts`<br>`M/market-people-api.ts`|S askPeople:371 直传路径，market-api.ts 另拼前缀。只去一次固定前缀，保留相对路径、查询和图片校验。菜单与按钮排版归页面。|
|64|#13548、#13340　默认优先文字，减少重复卡片|改了收|小|`A/guide/guide.ts`<br>`A/guide/topics.ts`<br>`S/reply-cards/prompt.test.ts`<br>`S/reply-cards/prompt.ts`|S guide.ts:268 仍广泛提示交互卡片。取简短文字优先、强交互时才用控件的提示。保留鱼鱼自有指引、语言和用户显式设置。|
|65|#13548、#13340　让市场扩展卡共存，旧回复仍能读|改了收|中|`S/market-cards.test.ts`<br>`S/market-cards.ts`<br>`S/reply-cards/parse.test.ts`<br>`S/reply-cards/parse.ts`<br>`S/reply-cards/types.ts`|S 保留 20 种卡名。上游仅保留 9 种核心名，其余仍有旧渲染器。市场示例显式命名空间，code、draft 无表格时走原生。保留旧项目名称、旧卡显示和安装校验，不改步骤列表样式。|
|66|#13526　暂存箱缩成菜单并以撤销替代清空确认|改了收|小|`S/composer-placeholder-style.ts`<br>`S/prompt-stash.test.ts`<br>`S/prompt-stash.ts`|S 的 prompt-stash-tray.tsx:50、90 和 stores/prompt-stash.ts:14、51 仍引用提及计数。可接两行预览；只有菜单与撤销同步接好再移除旧 helper 和测试。暂存数据、快捷键、提及恢复均保留。|


## 核查范围与交接

- 上游按 `refs/kettu-raw/main/v0.1.112`（`b72a0ba6428f646149afeeb6341175d8a4e7a7e1`）到 `refs/kettu-raw/main/v0.2.0`（`3dcbb083bb747ccd4ef57eda92e5eb0f00c2a66b`）的实际文件差异核对。S 为 `db2a3b4a9db198aca15712b607588c7a0f933dc1`，V 为 `e3448923e28365b6a3ab57925323460cd95083ee`，D 为 `9baffeeb29d533dd5c5a05e65fc91e371116ceca`。复核时 `origin/dev` 已到 `01297692573862e5a36ab541825df580b8df36ff`，范围内另变 9 个文件，与下列 255 个文件无重叠。
- 排除 `src/shared/locales/` 的 22 个词条文件。其余共 255 个文件，+25,283 / −2,418 行，其中 80 个测试文件，+13,061 / −304 行。agent-host 147、main 45、preload 1、remote-host 2、shared 55、services 0、packages 0、tools 5。对这些路径逐一比 S 与旧上游，63 个同内容，156 个已分叉，33 个是上游新增且 S 无同名文件。另 3 个旧上游文件在 S 缺席，分别是 A/sessions/at-limit-helpers.ts、A/sessions/at-limit.ts 和 tools/sponsors/generate-cards.mjs。
- 沿用不收清单。赞助、贡献者墙、遥测、上游更新与下载地址、`.github/`、云同步引擎、外部账号托管、到额度自动切换账号或智能体、步骤面板、整页收件箱和步骤列表样式均排除。本块没有差异的项目不计数。
- 建议把 #13510、#13507、#13501、#13130、#13173、#13174、#13529 的权限和确认条件分开复审。#13301 先保留鱼鱼现有开关，修好已开启时的跨平台读取。若要在助手关闭时也默认写快照，需另核脱敏范围和额外订阅成本。其余无待拍板项。

### 需要渲染端核对的边界，不重复计数

- **建议优先核 #13472。** V/D/S 的 R/lib/host.ts（V:1907，D/S:1940）会把带 id、agentId、sessionId 为 null 的步骤当成会话。跨机 task.changed 可能改掉步骤 ID，S 的 R/features/tasks/flowchart.tsx:156–157 又假设步骤和摘要一定存在。上游改为仅在没有 sessionId 字段时按会话处理，并给 factsOf 补缺失保护。单取 #13560 的主机连线字段解决不了该问题。#13054、#13543 的模型订阅在 S 的 R/features/tasks/model.ts:173 已取稳定条目，仍应按 R/smoke/workflow-flowchart-crashes.render.test.tsx 核自定义模型、等待输入和摘要暂缺三种状态。
- #12860、#12868、#12911、#12923、#13192 的撤销、误读和数字键，#12912、#12913 的请求重试与 Bot 去重，#13471 的选项按钮，主要在 R/features/inbox/ 和 R/stores/agent-inbox.ts。A/inbox/store.ts 这次接归档元数据，不能据此认定这些交互已修。#13478 的深色起始页在 R/features/session/new-session.tsx 和 R/styles/affect/new-session.css。
- 补做了三个内存样例。#13405 的两个筛选值长度为 2 和 256，旧条件只留下 2，新上限下两者都留下。#13472 的空 sessionId 步骤在新条件下不再认成会话，无此字段的会话仍通过。#13179 用同单号、不同父会话和第 1、2 次尝试对照，只比单号会匹配，加入会话和尝试后拒绝旧结果。以上仅演算判断条件，未跑仓库测试、真实调度、桌面实机或联网复现，未改仓库。
