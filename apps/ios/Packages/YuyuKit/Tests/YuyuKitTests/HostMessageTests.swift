import Foundation
import Testing

@testable import YuyuKit

/// What a computer set to English sends, on a phone in Chinese.
@Suite(.serialized) struct HostMessageTests {
  private func inChinese(_ body: () throws -> Void) async throws {
    try await ShownLanguageTestGate.withLanguage("zh-Hans", body: body)
  }

  private func inEnglish(_ body: () throws -> Void) async throws {
    try await ShownLanguageTestGate.withLanguage("en", body: body)
  }

  private func notice(_ fields: JSONObject) throws -> NoticeEntry {
    let entry: JSONObject = ["kind": "notice", "id": "n:1", "severity": "error", "cause": "turn_failed"]
    return try JSONValue.object(entry.merging(changes: fields)).decode()
  }

  private func push(_ fields: JSONObject) throws -> PushContent {
    let sealed: JSONObject = [
      "v": 1, "host": .string(Relay.hostId(publicKey: Data("host-messages".utf8))), "hostName": "Studio",
      "at": 1_762_560_000_000, "tag": "t",
    ]
    return try #require(PushContent(json: .object(sealed.merging(changes: fields))))
  }

  private let offline: JSONObject = [
    "title": "Could not reach DeepSeek",
    "description": .string(
      "Check the network or proxy, then choose Retry."
        + " You can also pick another route in Settings › Model providers › DeepSeek.\nHTTP 502 · Bad gateway"),
    "failureKind": "offline",
    "titleTemplate": ["key": "turnFailure.offline.title", "params": ["provider": "DeepSeek", "model": "chat"]],
    "descriptionTemplate": ["key": "turnFailure.offline.next", "params": ["provider": "DeepSeek", "model": "chat"]],
    "routeTemplate": ["key": "turnFailure.offline.route", "params": ["provider": "DeepSeek", "model": "chat"]],
    "link": nil, "detail": "HTTP 502 · Bad gateway",
  ]

  @Test func wordsAFailureAndFollowsASwitchOfLanguage() async throws {
    let entry = try notice(offline)
    let link = try notice(
      offline.merging(changes: ["routeTemplate": nil, "link": "https://platform.deepseek.com/top_up"]))
    try await inChinese {
      #expect(entry.shownTitle == "连不上 DeepSeek")
      #expect(
        entry.shownDescription
          == "检查网络或代理后点「重试」。也可以在「设置 › 模型服务商 › DeepSeek」里换一条线路。\nHTTP 502 · Bad gateway")
      #expect(
        link.shownDescription
          == "检查网络或代理后点「重试」。\nhttps://platform.deepseek.com/top_up\nHTTP 502 · Bad gateway")
    }
    try await inEnglish {
      #expect(entry.shownTitle == entry.title)
      #expect(entry.shownDescription == entry.description)
    }
  }

  @Test func keepsTheComputersWordsForWhatItCannotWord() async throws {
    let changes: [JSONObject] = [
      // An older computer, and a notice updated to one without templates.
      ["titleTemplate": nil, "descriptionTemplate": nil, "routeTemplate": nil, "detail": nil],
      // A newer computer's messages.
      [
        "titleTemplate": ["key": "turnFailure.melted.title"], "descriptionTemplate": ["key": "turnFailure.melted.next"],
      ],
      ["titleTemplate": ["key": "turnFailure.offline.title"], "routeTemplate": ["key": "turnFailure.offline.route"]],
      ["titleTemplate": "turnFailure.offline.title", "descriptionTemplate": ["params": ["provider": "DeepSeek"]]],
    ]
    let entries = try changes.map { try notice(offline.merging(changes: $0)) }
    let bare = try notice(["title": "The turn failed"])
    try await inChinese {
      for entry in entries {
        #expect(entry.shownTitle == entry.title)
        #expect(entry.shownDescription == entry.description)
      }
      #expect(bare.shownTitle == "The turn failed")
      #expect(bare.shownDescription == nil)
    }
  }

  @Test func wordsAPushAndKeepsAHiddenOneHidden() async throws {
    let ended: JSONObject = [
      "kind": "turn-ended", "sessionId": "s-1", "title": "Fix login · done",
      "titleTemplate": ["key": "attention.done", "params": ["title": "Fix login"]],
      "body": "Tests pass. 1,234 files changed.",
      "bodyTemplate": ["key": "attention.withChanges", "params": ["text": "Tests pass.", "count": 1234]],
    ]
    try await inChinese {
      let content = try push(ended)
      let shown = try #require(PushPresentation(content))
      #expect(shown.title == "Fix login")
      #expect(shown.subtitle == "回合已完成 · Studio")
      #expect(shown.body == "Tests pass.改动了 1,234 个文件。")

      let newer = try push(ended.merging(changes: ["bodyTemplate": ["key": "attention.melted"]]))
      #expect(newer.body == "Tests pass. 1,234 files changed.")
      let hidden = try push(ended.merging(changes: ["title": nil, "body": nil]))
      #expect(hidden.title == nil && hidden.body == nil)
    }
    try await inEnglish {
      let one: JSONValue = ["key": "attention.withChanges", "params": ["text": "Tests pass.", "count": 1]]
      let content = try push(ended.merging(changes: ["bodyTemplate": one]))
      let shown = try #require(PushPresentation(content))
      #expect(shown.title == "Fix login")
      #expect(shown.subtitle == "Turn finished · Studio")
      #expect(shown.body == "Tests pass. 1 file changed.")
    }
  }

  @Test func wordsAWaitingLiveActivityAndItsAnswers() async throws {
    let waiting: JSONObject = [
      "kind": "waiting", "count": 1, "sessionId": "s-1", "requestId": "r-1", "title": "Fix login",
      "body": "Wants to run pnpm test",
      "bodyTemplate": ["key": "attention.wantsToRun", "params": ["command": "pnpm test"]],
      "quickOptions": [
        "target": "permission", "total": 3,
        "items": [
          ["id": "allow-once", "label": "Allow once", "style": "allow"],
          ["id": "reject", "label": "Deny, and say what to do instead", "style": "deny"],
          ["id": "allow-with-updates", "label": "Always allow `pnpm test` in this project", "style": "recommended"],
        ],
      ],
    ]
    try await inChinese {
      let shown = LiveActivityShown(try push(waiting))
      #expect(shown.text == "想运行 pnpm test")
      // The host sends no template for what an always-allow remembers.
      #expect(
        shown.facts.quickOptions?.items.map(\.label) == ["允许一次", "拒绝", "Always allow `pnpm test` in this project"])
    }
  }

  @Test func quickPermissionOptionsFollowStyleWithoutMislabelingDenyOrAlwaysAllow() async throws {
    let waiting: JSONObject = [
      "kind": "waiting", "count": 1, "sessionId": "s-1", "requestId": "r-1", "title": "Fix login",
      "body": "Wants to run pnpm test",
      "quickOptions": [
        "target": "permission", "total": 3,
        "items": [
          ["id": "allow_once", "label": "Allow once", "style": "allow"],
          ["id": "reject", "label": "Deny", "style": "deny"],
          ["id": "allow_always", "label": "Always allow", "style": "recommended"],
        ],
      ],
    ]
    let normalStyle: JSONObject = [
      "kind": "waiting", "count": 1, "sessionId": "s-1", "requestId": "r-2", "title": "Fix login",
      "body": "Wants to run pnpm test",
      "quickOptions": [
        "target": "permission", "total": 3,
        "items": [
          ["id": "allow_always", "label": "Always allow in this project", "style": "normal"],
          ["id": "reject", "label": "Deny", "style": "normal"],
          ["id": "custom_rule", "label": "Allow rule", "style": "normal"],
        ],
      ],
    ]
    try await inChinese {
      let labels = try #require(LiveActivityShown(try push(waiting)).facts.quickOptions?.items.map(\.label))
      #expect(labels == ["允许一次", "拒绝", "Always allow"])
      #expect(labels.filter { $0 == "允许一次" }.count == 1)

      let normalLabels = try #require(LiveActivityShown(try push(normalStyle)).facts.quickOptions?.items.map(\.label))
      #expect(normalLabels == ["Always allow in this project", "拒绝", "Allow rule"])
    }
    try await inEnglish {
      let labels = try #require(LiveActivityShown(try push(waiting)).facts.quickOptions?.items.map(\.label))
      #expect(labels == ["Allow once", "Deny", "Always allow"])
      #expect(labels.filter { $0 == "Allow once" }.count == 1)

      let normalLabels = try #require(LiveActivityShown(try push(normalStyle)).facts.quickOptions?.items.map(\.label))
      #expect(normalLabels == ["Always allow in this project", "Deny", "Allow rule"])
    }
  }

  @Test func wordsAPauseByItsWindowAndTime() async throws {
    // Noon on 5 March 2099 in UTC.
    let far: JSONValue = 4_076_395_200_000
    let pauses: [(key: String, params: JSONObject, words: String)] = [
      (
        "routines.pausedLeft", ["limit": "five_hour", "label": "5-hour", "percent": 8, "time": far],
        "5 小时额度还剩 8% · 3月5日 恢复"
      ),
      (
        "routines.pausedReachedNoReset", ["limit": "seven_day_opus", "label": "Weekly · Opus", "percent": 100],
        "Opus 每周额度用完了"
      ),
      (
        "routines.pausedReachedNoReset", ["limit": "gpt_5_monthly", "label": "Monthly · GPT-5", "percent": 100],
        "GPT-5 每月额度用完了"
      ),
      (
        "routines.pausedReachedNoReset", ["limit": "org_resource_pack", "label": "Org resource pack", "percent": 100],
        "组织资源包额度用完了"
      ),
      (
        "routines.pausedReachedNoReset", ["limit": "new_window", "label": "Credits", "percent": 100],
        "Credits额度用完了"
      ),
      ("routines.pausedLeft", ["limit": "five_hour", "label": "5-hour", "percent": 8], "In the computer's words"),
    ]
    try await inChinese {
      for pause in pauses {
        let shown = try push([
          "kind": "routine-paused", "agentId": "claude-code", "title": "Routines paused for Claude Code",
          "titleTemplate": ["key": "routines.pausedTitle", "params": ["agent": "Claude Code"]],
          "body": "In the computer's words",
          "bodyTemplate": ["key": .string(pause.key), "params": .object(pause.params)],
        ])
        #expect(shown.body == pause.words)
      }
    }
  }

  @Test func wordsAMessageInsideAnother() async throws {
    func near(_ limit: JSONValue) throws -> PushContent {
      try push([
        "kind": "plan-limit", "agentId": "claude-code", "title": "In the computer's words",
        "titleTemplate": ["key": "planLimitNotice.near", "params": ["limit": limit, "percent": "94"]],
        "body": "In the computer's words",
        "bodyTemplate": [
          "key": "planLimitNotice.resets",
          "params": [
            "account": "Claude Max",
            // Noon on 5 March 2099 in UTC.
            "time": ["key": "planLimitNotice.resetTime", "params": ["time": 4_076_395_200_000]],
          ],
        ],
      ])
    }
    let hours: JSONValue = ["key": "planWindow.hours", "params": ["count": 3]]
    // What is inside may be newer than this version, or go on without end.
    let endless = (0..<40).reduce(JSONValue.string("5-hour")) { inner, _ in
      ["key": "joined.comma", "params": ["first": "5-hour", "rest": inner]]
    }
    let limits: [(limit: JSONValue, title: String)] = [
      (["key": "planWindow.five_hour"], "5 小时限额已用 94%"),
      (["key": "planWindowInText.scoped", "params": ["scope": "Relay ·", "window": hours]], "Relay · 3 小时限额已用 94%"),
      ("Credits", "Credits限额已用 94%"),
      (["key": "planWindow.melted"], "In the computer's words"),
      (endless, "In the computer's words"),
    ]
    try await inChinese {
      for (limit, title) in limits {
        let shown = try near(limit)
        #expect(shown.title == title)
        #expect(shown.body == "Claude Max · 3月5日 重置")
      }
    }
  }

  @Test func wordsTheModesOfAnAgent() async throws {
    let mode: ConfigOption = try JSONValue.object([
      "id": "mode", "name": "Mode", "category": "mode", "type": "select", "value": "acceptEdits",
      "choices": [
        [
          "value": "acceptEdits", "name": "Accept edits", "nameTemplate": ["key": "claude.mode.acceptEdits.name"],
          "description": "Edits files freely; still asks before commands",
          "descriptionTemplate": ["key": "claude.mode.acceptEdits.description"],
        ],
        // A newer computer's mode, and one that the agent names itself.
        ["value": "melt", "name": "Melt", "nameTemplate": ["key": "claude.mode.melt.name"]],
        ["value": "architect", "name": "Architect", "description": "Plans first"],
      ],
    ]).decode()
    try await inChinese {
      #expect(mode.shownValueName == "接受编辑")
      #expect(mode.choices?.map(\.shownName) == ["接受编辑", "Melt", "Architect"])
      #expect(mode.choices?.map(\.shownDescription) == ["可直接修改文件；运行命令前仍会询问", nil, "Plans first"])
    }
    try await inEnglish {
      #expect(mode.choices?.map(\.shownName) == mode.choices?.map(\.name))
      #expect(mode.choices?.map(\.shownDescription) == mode.choices?.map(\.description))
    }
  }

  @Test func wordsWhyATurnFailed() async throws {
    let stopped: JSONObject = [
      "reason": "failed", "endedAt": 10, "error": "Codex exited before finishing this turn: Exited with code 1.",
      "errorTemplate": [
        "key": "joined.detail",
        "params": [
          "title": ["key": "notice.stopped.title", "params": ["agent": "Codex"]],
          "detail": ["key": "notice.stopped.code", "params": ["code": 1]],
        ],
      ],
    ]
    let known: LastTurn = try JSONValue.object(stopped).decode()
    let own: LastTurn = try JSONValue.object(stopped.merging(changes: ["errorTemplate": nil])).decode()
    try await inChinese {
      #expect(known.shownError == "Codex 在本轮对话完成前退出了：进程已退出，退出码 1。")
      #expect(own.shownError == own.error)
    }
    try await inEnglish { #expect(known.shownError == known.error) }
  }

  @Test func wordsTheTitleOfARequest() async throws {
    let network: JSONObject = [
      "id": "t:1", "title": "https network access to example.com",
      "titleTemplate": [
        "key": "codex.approval.networkTitle", "params": ["protocol": "https", "host": "example.com"],
      ],
      "toolKind": "execute", "status": "pending", "content": [], "locations": [],
    ]
    let asked: ToolEntry = try JSONValue.object(network).decode()
    // The agent has named the call since.
    let named: ToolEntry = try JSONValue.object(
      network.merging(changes: ["title": "Run curl example.com", "titleTemplate": nil])
    ).decode()
    let relayed: BotWorkRequestEntry = try JSONValue.object([
      "id": "r:1", "toolTitle": "Linear needs some details",
      "toolTitleTemplate": ["key": "elicitation.formTitle", "params": ["server": "Linear"]],
    ]).decode()
    try await inChinese {
      #expect(asked.displayTitle == "https 网络访问 example.com")
      #expect(asked.stepTarget() == asked.displayTitle)
      #expect(named.displayTitle == "Run curl example.com")
      #expect(relayed.shownToolTitle == "Linear 需要一些信息")
    }
    try await inEnglish {
      #expect(asked.displayTitle == asked.title)
      #expect(relayed.shownToolTitle == relayed.toolTitle)
    }
  }

  @Test func wordsAModeThatAPlanStartsIn() async throws {
    let option: PendingPermission.Option = try JSONValue.object([
      "id": "exit-plan-workspace-write", "kind": "allow_once",
      "name": "Workspace access", "nameTemplate": ["key": "codex.mode.workspace-write.name"],
      "description": "Ask for outside edits or network access",
      "descriptionTemplate": ["key": "codex.mode.workspace-write.description"],
    ]).decode()
    let result: PermissionResult = try JSONValue.object([
      "optionId": "exit-plan-workspace-write", "kind": "allow_once",
      "name": "Workspace access", "nameTemplate": ["key": "codex.mode.workspace-write.name"],
    ]).decode()
    guard case .answered(_, _, let details) = result else { throw CancellationError() }
    try await inChinese {
      #expect(PermissionOptionCopy.title(for: option) == "工作区访问")
      #expect(PermissionOptionCopy.description(for: option) == "可改工作区；改外部文件、联网需授权")
      #expect(details?.shownName == "工作区访问")
    }
  }

  @Test func readOnlyPermissionKeepsTheStepScopeOnlyWhenGranted() async throws {
    let option: PendingPermission.Option = try JSONValue.object([
      "id": "__kettu_allow_read_only__", "kind": "allow_always",
      "name": "Allow reads", "nameTemplate": ["key": "permission.allowReadOnly"],
      "description": "Includes outside files", "descriptionTemplate": ["key": "permission.allowReadOnlyDescription"],
    ]).decode()
    let result: PermissionResult = try JSONValue.object([
      "optionId": "__kettu_allow_read_only__", "kind": "allow_always",
    ]).decode()
    guard case .answered(let id, let kind, nil) = result else { throw CancellationError() }
    try await inChinese {
      let prompt = PermissionOptionCopy.title(for: option)
      #expect(prompt.contains("包括工作目录外的文件"))
      #expect(PermissionOptionCopy.settledTitle(optionId: id, kind: kind, hasDetailsName: false) == "仅这一步允许只读")
    }
    try await inEnglish {
      #expect(PermissionOptionCopy.title(for: option).contains("Includes files outside the working folder"))
      #expect(
        PermissionOptionCopy.settledTitle(optionId: id, kind: kind, hasDetailsName: false) == "Read-only for this step")
      #expect(PermissionOptionCopy.settledTitle(optionId: id, kind: .allowOnce, hasDetailsName: false) == nil)
      #expect(PermissionOptionCopy.settledTitle(optionId: "allow_once", kind: .allowOnce, hasDetailsName: false) == nil)
      #expect(PermissionOptionCopy.settledTitle(optionId: "allow_always", kind: kind, hasDetailsName: false) == nil)
    }
  }

  @Test func wordsABotThatWaitsForItsComputer() async throws {
    let request: JSONObject = [
      "id": "w:1", "botId": "b:1", "status": "waiting_host", "targetHostName": "Studio",
      "summary": "Studio is offline. It starts once it is back online.",
    ]
    let waiting: BotRequest = try JSONValue.object(request).decode()
    let started: BotRequest = try JSONValue.object(
      request.merging(changes: ["status": "running", "summary": "Reads the logs"])
    ).decode()
    try await inChinese {
      #expect(waiting.shownSummary == "Studio 不在线，上线后自动开始。")
      #expect(started.shownSummary == "Reads the logs")
    }
  }

  @Test func wordsWhatABotsWorkWaitsOn() async throws {
    func request(_ title: JSONValue, _ template: JSONValue?) throws -> BotRequest {
      var json: JSONObject = ["id": "w:1", "botId": "b:1", "status": "waiting_user", "waitingTitle": title]
      json["waitingTitleTemplate"] = template
      return try JSONValue.object(json).decode()
    }
    let plan: JSONValue = ["key": "bot.work.reviewPlan", "params": ["title": "Cache the rates"]]
    let form: JSONValue = [
      "key": "joined.dot",
      "params": ["first": "Linear", "rest": ["key": "elicitation.formTitle", "params": ["server": "Linear"]]],
    ]
    let asksForPlan = try request("Review plan · Cache the rates", plan)
    let asksForForm = try request("Linear · Linear needs some details", form)
    let answered = try request(.null, plan)
    let newer = try request("Something new", ["key": "bot.work.newer"])
    let own = try request("git push --force", nil)
    try await inChinese {
      #expect(asksForPlan.shownWaitingTitle == "审阅计划 · Cache the rates")
      #expect(asksForForm.shownWaitingTitle == "Linear · Linear 需要一些信息")
      // The computer clears the title alone.
      #expect(answered.shownWaitingTitle == nil)
      #expect(newer.shownWaitingTitle == "Something new")
      #expect(own.shownWaitingTitle == "git push --force")
    }
  }

  @Test func namesWhatAnAlwaysAllowRemembers() async throws {
    func option(_ id: String, _ name: String, _ ruleMeta: JSONValue?) throws -> PendingPermission.Option {
      var json: JSONObject = ["id": .string(id), "name": .string(name), "kind": "allow_always"]
      json["ruleMeta"] = ruleMeta
      return try JSONValue.object(json).decode()
    }
    func claude(_ place: String) throws -> PendingPermission.Option {
      try option(
        "allow-with-updates", "Always allow `pnpm dev`, `pnpm test` in this project",
        [
          "label": ["key": "permission.allowAlways"],
          "changes": [
            [
              "label": ["key": "permission.addRules"], "place": ["key": .string(place)],
              "items": ["`pnpm dev`", "`pnpm test`"],
            ]
          ],
        ])
    }
    func write(_ mode: String) throws -> PendingPermission.Option {
      try option(
        "allow-with-updates", "Always allow access to `/tmp` for this session; switch to Accept edits",
        [
          "label": ["key": "permission.allowAlways"],
          "changes": [
            [
              "label": ["key": "permission.addDirectories"], "place": ["key": "permission.place.session"],
              "items": ["`/tmp`"],
            ],
            ["label": ["key": "permission.setMode", "params": ["mode": .string(mode)]]],
          ],
        ])
    }
    let codex = try option(
      "accept_execpolicy_amendment", "Always allow `git push`",
      ["label": ["key": "codex.approval.allowPrefix", "params": ["command": "git push"]]])
    let known = try claude("permission.place.project")
    let newer = try claude("permission.place.melted")
    let older = try option("allow-with-updates", "Always allow `pnpm dev` in this project", nil)
    let writes = try write("acceptEdits")
    let newerMode = try write("melt")
    try await inChinese {
      #expect(PermissionOptionCopy.title(for: codex) == "始终允许 `git push`")
      #expect(PermissionOptionCopy.title(for: known) == "始终允许本项目中的 `pnpm dev`、`pnpm test`")
      #expect(PermissionOptionCopy.title(for: newer) == newer.name)
      #expect(PermissionOptionCopy.title(for: older) == older.name)
      #expect(PermissionOptionCopy.title(for: writes) == "始终允许在本会话中访问 `/tmp`；切换到 接受编辑")
      #expect(PermissionOptionCopy.title(for: newerMode) == newerMode.name)
    }
    try await inEnglish {
      #expect(PermissionOptionCopy.title(for: known) == known.name)
      #expect(PermissionOptionCopy.title(for: writes) == writes.name)
    }
  }

  @Test func wordsAGrantConflictInThePhonesLanguage() async throws {
    let conflict = HostRequestError.from(
      hostError: [
        "code": "conflict", "message": "Bot permissions changed. Refresh and try again.",
        "data": ["reason": "botGrantCard.grantsChanged"],
      ], fallbackMessage: "")
    try await inChinese {
      #expect(conflict.localizedDescription == "Bot 授权已更改，请刷新后重试。")
    }
    try await inEnglish {
      #expect(conflict.localizedDescription == conflict.message)
    }
  }

  @Test func wordsARefusalByItsReason() async throws {
    func refusal(_ message: String, _ data: JSONValue) -> any Error {
      HostRequestError.from(
        hostError: ["code": "busy", "message": .string(message), "data": data], fallbackMessage: "")
    }
    let busy = refusal(
      "The session is running", ["status": "running", "reason": "session.busy", "params": ["status": "running"]])
    let newer = refusal("The session is melting", ["reason": "session.melting"])
    let older = refusal("The session is running", ["status": "running"])
    // The Marketplace's name their text by the service's code, and an agent's have a number.
    let withdrawn = refusal("Its publisher withdrew this version", ["code": "withdrawn", "problems": []])
    let unclear = refusal("The Marketplace answered 500", ["code": "failed"])
    let agent = refusal("Not signed in", ["code": -32000])
    try await inChinese {
      #expect(busy.localizedDescription == "会话当前状态：正在运行")
      #expect((busy as? HostRequestError)?.message == "The session is running")
      #expect(newer.localizedDescription == "The session is melting")
      #expect(older.localizedDescription == "The session is running")
      #expect(withdrawn.localizedDescription == "这个版本已被撤回。")
      #expect(unclear.localizedDescription == "The Marketplace answered 500")
      #expect(agent.localizedDescription == "Not signed in")
    }
  }

  @Test func wordsTheCodesOfWorkThatFailed() async throws {
    let job: JSONObject = [
      "id": "r-1", "botId": "b-1", "status": "expired", "error": "No one answered within 24 hours.",
    ]
    let older: BotRequest = try JSONValue.object(job).decode()
    let request: BotRequest = try JSONValue.object(
      job.merging(changes: ["errorCode": "bot_no_answer", "errorParams": ["hours": 24]])
    ).decode()
    let problem: JSONValue = [
      "at": "steps[0].id", "message": "must be kebab-case, up to 64 characters", "code": "workflowFile.idFormat",
      "params": ["max": 64],
    ]
    let file: WorkflowProblem = try problem.decode()
    let need: JSONValue = [
      "kind": "end_merge", "stepId": "review", "conflicts": [], "error": "The merge is not committed yet.",
      "errorCode": "merge_uncommitted",
    ]
    let merge: TaskNeed = try need.decode()
    try await inChinese {
      #expect(request.shownError == "24 小时内无人回应。")
      #expect(older.shownError == "No one answered within 24 hours.")
      #expect(file.shownMessage == "必须是用短横线连接的小写形式（kebab-case），最多 64 个字符")
      guard case .endMerge(_, _, let error, let code) = merge else {
        Issue.record("Not the need of a merge")
        return
      }
      #expect(HostMessage.worded(error, code: code) == "请先解决合并冲突并提交，然后重试。")
    }
  }

  @Test func asksTheMarketplaceInTheShownLanguage() async throws {
    let calls = CallRecorder()
    let client = HostClient(channel: calls)
    try await ShownLanguageTestGate.withLanguage("zh-Hans") {
      try await client.reportCommunity("l-1", message: "Broken")
      #expect(calls.last?.params == ["id": "l-1", "message": "Broken", "locale": "zh-CN"])
      // An older host refuses params on a request that takes none.
      _ = try? await client.marketPublished()
      #expect(calls.last?.method == "market.published")
      #expect(calls.last?.params == .null)
    }
  }

  @Test func decodesNoticeMcpServerAndDropsBadValues() throws {
    let cases: [(String, NoticeEntry.McpServer.Why, NoticeEntry.McpServer.Action)] = [
      ("held", .held, .reviewChanges),
      ("key", .key, .fillIn),
      ("sign-in", .signIn, .signIn),
      ("failed", .failed, .openServer),
      ("rate-limited", .other, .openServer),
    ]
    for (why, expectedWhy, expectedAction) in cases {
      let raw: JSONObject = [
        "kind": "notice", "id": .string("n-\(why)"), "severity": "warning", "title": "MCP notice",
        "mcpServer": ["id": "io.github.upstash/context7", "why": .string(why)],
      ]
      let decoded = ThreadEntry(json: raw)
      guard case .notice(let entry) = decoded else {
        Issue.record("Expected .notice for \(why), got \(decoded)")
        return
      }
      #expect(entry.mcpServer == NoticeEntry.McpServer(id: "io.github.upstash/context7", why: expectedWhy))
      #expect(entry.mcpServer?.action == expectedAction)
    }

    // Missing or non-string `why` still keeps a valid `id` and falls back to Open server.
    for extra: JSONObject in [
      ["mcpServer": ["id": "srv-a"]],
      ["mcpServer": ["id": "srv-a", "why": 42]],
      ["mcpServer": ["id": "srv-a", "why": .null]],
    ] {
      let raw: JSONObject = ["kind": "notice", "id": "n-fallback", "severity": "warning", "title": "Notice"]
        .merging(changes: extra)
      guard case .notice(let entry) = ThreadEntry(json: raw) else {
        Issue.record("Expected .notice for fallback why")
        return
      }
      #expect(entry.mcpServer == NoticeEntry.McpServer(id: "srv-a", why: .other))
      #expect(entry.mcpServer?.action == .openServer)
    }

    // Older hosts (no mcpServer), bad shapes, and empty/non-string ids never fail decoding.
    let ignored: [JSONObject] = [
      [:],
      ["mcpServer": .null],
      ["mcpServer": "not-an-object"],
      ["mcpServer": 123],
      ["mcpServer": []],
      ["mcpServer": ["why": "held"]],
      ["mcpServer": ["id": "", "why": "held"]],
      ["mcpServer": ["id": "   ", "why": "key"]],
      ["mcpServer": ["id": 123, "why": "sign-in"]],
    ]
    for extra in ignored {
      let raw: JSONObject = ["kind": "notice", "id": "n-none", "severity": "warning", "title": "Notice"]
        .merging(changes: extra)
      guard case .notice(let entry) = ThreadEntry(json: raw) else {
        Issue.record("Notice should still decode cleanly for \(extra)")
        return
      }
      #expect(entry.mcpServer == nil)
    }
  }
}
