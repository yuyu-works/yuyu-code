# 桌面、网页端、主机：0.1.112 到 0.2.0

507 个文件，+49,311/−6,028。逐条取舍在 `reports/host.md`（66 条：收 11、改了收 48、不收 7）和 `reports/renderer.md`（52 条：收 5、改了收 37、不收 10），总览的取舍在 `reports/overview.md`。

## 已经先摘进我们这边的（保留我们的写法，补上游多出来的测试）

| 上游 | 说的是什么 | 我们的 PR | 主要文件 |
| --- | --- | --- | --- |
| `#13175`、`#13410`、`#13412` | 外面改过的文档和图片不被盖掉 | #2269（在独审，**还没进这棵树**：先照上游收，做成好替换的样子，写进回话） | `agent-host/artifacts/project-files.ts` |
| `#13436`、`#13211` | 设置带 BOM；部分提交剩下的 BOM | #2288（没进这棵树，照上游收） | `main/json-file.ts`、`main/settings.ts`、`agent-host/settings-file.ts`、`git/partial-commit.ts` |
| `#13477` | 立即发送不截断回复 | #2271（**在这棵树里**） | `agent-host/sessions.ts`、`sessions/{steer-flush,live,streamed-text}.ts`、`bots/channel-*` |
| `#13476` | SSH 书签只配写明的凭据 | #2291（在独审，没进这棵树，先照上游收） | `main/ssh-vault.ts`、`main/sync/{ssh-bookmarks,local-adapter}.ts` |
| `#13470`、`#13187`、`#13483` | 隐藏的窗口不画；GPU 坏了退回；Windows 透明和置顶 | #2283（**在这棵树里**） | `main/{window-visibility,window,graphics,tray}.ts`、`renderer/lib/{page-visibility,beat}.ts`、`stores/frame-batch.ts`、`terminal/{webgl-policy,xterm-registry}.ts` |
| `#13551` | 时钟快导致中继反复断 | #2272（在返修，没进这棵树，先照上游收） | `shared/account-api.ts`、`main/relay-token.ts` |
| `#13473` | Windows 脚本代理下 Codex 起不来 | #2284（还在做，先照上游收） | `agent-host/codex/connection.ts`、`network.ts`、`proxy-resolve.ts`、`system-proxy-env.ts` |
| `#13405` | 表格筛选值上限 | #2286（在返修：**上限保留 255**，写不下的那一列条件整列去掉并报损失；这棵树里没有，先照上游收、上限写 255） | `shared/sheet*`、`agent-host/artifacts/**` |
| `#13529` | Kimi 的 `auto` 从不询问 | #2290（返修中，没进这棵树）。**0.2.18 里我们改小了**：`auto` 和 `yolo` 都算完全访问，`yolo` 不改判成「按需询问」，因为 0.2.17 的用户选它时写的就是完全访问。这棵树里先照上游原样收，并进 `dev` 时换成 #2290 的；用到 `yolo` 等级的地方在回话里列出来 | `shared/**mode*`、`agents/**` |
| 流程图三处 | 远端任务的流程图打得开 | #2294（没进这棵树，照上游收） | `renderer/src/features/tasks/flowchart.tsx` |

「没进这棵树」的几条，之后会随 `dev` 再并进来一次，那时以我们的 PR 为准；所以现在**照上游原样收**，别自己改造，后面好换。

## 应随这次一起补齐的两组（0.1.112 的合并稿里已有前半截）

- `#13216`、`#13217`：允许子会话的定时任务，最后一份汇报丢了，或子活全失败仍报成功。先释放再通知，失效分支也通知；父子结果合并。
- `#13178`、`#13179`、`#13215`：跨电脑的 Bot 交接，按「第几次尝试」认结果，迟到的旧结果不能记给新尝试；重启后恢复状态，串行落盘。
细节在 `reports/host.md` 表 1 后面那一段。归 `hbot` 组。

## 我们自己的，必须在

- 授权四档（`BOT_GRANT_LEVELS`），`grantSsh` 存用户选的那一档；`botFullAccess`；完全访问什么都不问。
- 多币种用量、节点和中继（`relay-node`、`relay-net`、`rd-relay*`、`rd-viewer-*`、`stream-window`、`relay-pace`、`acks`、`outbox`、`link`、`downloads`）、画面限龄（`main/remote-desktop/{video-delivery,video-packets}.ts`、`remote-host/rd-picture-writes.ts`）、团队（`TEAM_*`）、鱼鱼账号、市场的审核和签名、隐私屏（`PRIVACY_SCREEN`）、远程桌面的授权浮窗、iPhone 和安卓要读的字段。
- Bot 主对话的 `/btw`：`canAskBotAside`、`useBotSideQuestions`、`legacy-side.tsx`。
- 跨电脑停下的记录 `state/bot-remote-stops.json`、`state/workflow-stops.json`（#2273，没进这棵树，别去动它要改的地方以外的结构）。
- Bot 头像的分组和毛绒头像（`.ym-figure`、`set`、`outfit`、`BotFigureView`）。
- 通知里 `bodyTemplate` 和 `parts` 两样并存；`permission.clippedDetails`（空数组是「没截断」）别丢。
- 设置项我们现有的一个都不能少；上游改短的说明文字：我们没动过的照收，我们改过的留我们的。
- 应用更新、下载地址、关于页、账号菜单用我们的。`docs/` 里我们自己的插件说明、`README` 两份、`CONTRIBUTING.md`、PR 模板用我们的。
- 自带工具的名字：`src/shared/yuyu/mcp-names.ts` 等已有的写法保留（另有两个 PR 在改这一块，别碰结构）。

## 数据版本

会话库 20 = 20，照旧；用量库保留 12。新增的可选字段（`autoArchived`、`autoArchiveSummary`、`notDone`、`sessionArchived`、`wasArchived`、`passedInChat`、`sourceRequestAttempt`、`webhookSignedSeen`、`fieldChecksums`、`syncCredentialIssue`、`island-snapshot.json`）照 `reports/host.md` 表 2 的边界收：旧记录缺字段不猜，读失败不覆盖。

## 分组

| 组 | 范围 |
| --- | --- |
| `hsess` | 主机：`sessions.ts`、`sessions/`、`threads/`、会话工具、`validate/`、`integration/` |
| `hbot` | 主机：Bot、工作流、定时任务、收件（`agent-host/inbox`）、指南、外来渠道 |
| `hrest` | 主机其余：智能体、服务商、Git、产物、插件、市场、电脑操控、`host.ts`、`src/plugin-host/**` |
| `mainp` | 主进程、`src/remote-host/**`、`src/preload/**`、终端、浏览器扩展 |
| `rsess` | 界面：会话页、输入框、侧边窗口、分屏、任务、工作流 |
| `rrest` | 界面其余（收件箱、总览、侧栏、设置、市场、样式、应用外壳） |
| `shared` | `src/shared/**`、词条、`src` 外面的全部 |

词条：`src/shared/locales/**` 归 `shared`，别组要加的词条写进回话，不自己改。`shared` 最后把 `tools/lint/file-size.json` 按实际行数对一遍：我们的上限不调高，放不下的文件列出来；并**最先**把 `src/shared` 的类型解掉、先交一次（`done/shared` 可以更新第二次），别组等着用。
