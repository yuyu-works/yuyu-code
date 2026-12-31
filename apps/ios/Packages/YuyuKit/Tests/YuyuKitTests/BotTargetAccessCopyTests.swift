import Foundation
import Testing

@testable import YuyuKit

/// Verifies BotTargetAccessCard & RequestAsk.botTarget display all four grant levels, unshortened
/// full paths, explicit entire-computer labels, and marked hidden Unicode characters.
@Suite(.serialized) struct BotTargetAccessCopyTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  private func entry(
    hostName: String = "MacBook",
    path: String? = nil,
    name: String? = nil,
    level: BotGrantLevel = .full
  ) -> BotTargetAccessEntry {
    BotTargetAccessEntry(
      id: "e1", botId: "b1", botName: "Cody", botHandle: "cody",
      hostName: hostName, requestedProjectPath: path, requestedProjectName: name, level: level)
  }

  @Test func readsBatchRemovalCountWithoutChangingLegacyGrants() throws {
    let summary = #"{"sessionId":"s","entryId":"e","unregisterProjectOnly":true,"unregisterProjectCount":3}"#
    let ask = try JSONDecoder().decode(BotGrantAsk.self, from: Data(summary.utf8))
    #expect(ask.unregisterProjectOnly)
    #expect(ask.unregisterProjectCount == 3)
    let legacy = #"{"sessionId":"s","entryId":"e"}"#
    let grant = try JSONDecoder().decode(BotGrantAsk.self, from: Data(legacy.utf8))
    #expect(!grant.unregisterProjectOnly)
    #expect(grant.unregisterProjectCount == nil)
  }

  @Test func projectRemovalIsNeverAnAccessGrant() throws {
    let raw =
      #"{"id":"remove","hostName":"Desk","unregisterProjectOnly":true,"requestedProjectPath":"/work/a","requestedProjectName":"A","availableProjects":[{"name":"A","path":"/work/a"}]}"#
    let entry = try JSONDecoder().decode(BotTargetAccessEntry.self, from: Data(raw.utf8))
    #expect(!BotTargetAccessCopy.allowsInlineApproval(entry))
    let details = BotTargetAccessCopy.placeLine(for: entry)
    #expect(details.contains("Desk"))
    #expect(details.contains("/work/a"))
    let multiple =
      #"{"id":"remove","hostName":"Desk","unregisterProjectOnly":true,"availableProjects":[{"name":"A","path":"/work/a"},{"name":"B","path":"/work/b"}]}"#
    let batch = try JSONDecoder().decode(BotTargetAccessEntry.self, from: Data(multiple.utf8))
    let list = BotTargetAccessCopy.placeLine(for: batch)
    #expect(list.contains("/work/a"))
    #expect(list.contains("/work/b"))
    #expect(!BotTargetAccessCopy.isEntireComputer(batch))
    #expect(!BotTargetAccessCopy.allowsInlineApproval(batch))
    let legacy = #"{"id":"allow","requestedProjectPath":"/work/a"}"#
    let grant = try JSONDecoder().decode(BotTargetAccessEntry.self, from: Data(legacy.utf8))
    #expect(BotTargetAccessCopy.allowsInlineApproval(grant))
  }

  @Test func fullAccessOnEntireComputerExplicitlyNamesFullAccessAndEntireComputer() async {
    let entire = entry(hostName: "MacBook", path: nil, name: nil, level: .full)
    #expect(BotTargetAccessCopy.isEntireComputer(entire))

    await ShownLanguageTestGate.withLanguage("en") {
      let place = BotTargetAccessCopy.placeLine(for: entire)
      #expect(place == "MacBook · Entire computer")

      let title = BotTargetAccessCopy.cardTitle(for: entire, level: .full)
      #expect(title.contains("do anything"))
      #expect(title.contains("Full access"))
      #expect(title.contains("entire computer"))
      #expect(title != BotTargetAccessCopy.cardTitle(for: entire, level: .write))
      #expect(title != BotTargetAccessCopy.cardTitle(for: entire, level: .commands))

      let perm = BotTargetAccessCopy.permanentAllowTitle(for: entire, level: .full)
      #expect(perm.contains("do anything"))
      #expect(perm.contains("Full access"))
      #expect(perm != BotTargetAccessCopy.permanentAllowTitle(for: entire, level: .write))

      let ask = BotTargetAccessCopy.askTitle(for: entire, level: .full)
      #expect(ask.contains("Do anything"))
      #expect(ask.contains("Full access"))
      #expect(ask.contains("entire computer"))
    }

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      let place = BotTargetAccessCopy.placeLine(for: entire)
      #expect(place == "MacBook · 整台电脑")

      let title = BotTargetAccessCopy.cardTitle(for: entire, level: .full)
      #expect(title.contains("完全访问"))
      #expect(title.contains("整台电脑"))

      let perm = BotTargetAccessCopy.permanentAllowTitle(for: entire, level: .full)
      #expect(perm.contains("完全访问"))
      #expect(perm.contains("整台电脑"))
    }
  }

  @Test func permanentTitleFollowsMigrationPreviewAndKeepsFolderChoice() async throws {
    try await ShownLanguageTestGate.withLanguage("zh-Hans") {
      for folder in [true, false] {
        var card = self.entry(path: "/repo", level: .commands)
        card.requestedFolder = folder
        card.grantsChecked = true
        card.existingFolderGrantLevel = .write
        let read = BotTargetAccessCopy.permanentAllowTitle(for: card, level: .read)
        for revision in 1...3 {
          card.grantRevision = revision
          card.existingComputerGrantLevel = revision == 2 ? .full : nil
          let preview = try #require(card.projectGrantPreview(at: .read))
          let title = BotTargetAccessCopy.permanentAllowTitle(for: card, level: .read, preview: preview)
          let project = BotTargetAccessCopy.permanentAllowTitle(for: card, level: preview.level)
          #expect(read != project)
          #expect(title == (folder ? read : project))
          let commands = try #require(card.projectGrantPreview(at: .commands))
          let selected = BotTargetAccessCopy.permanentAllowTitle(for: card, level: .commands, preview: commands)
          let expected: BotGrantLevel = !folder && revision == 2 ? .full : .commands
          #expect(selected == BotTargetAccessCopy.permanentAllowTitle(for: card, level: expected))
        }
      }
    }
  }

  @Test func distinguishesAllFourLevelsAndPreservesFullPathWithoutAbbreviation() async {
    let deepPath = "/Users/alice/company/org/deep/nested/secret-repo"
    let scoped = entry(hostName: "BuildBox", path: deepPath, name: "secret-repo", level: .commands)
    #expect(!BotTargetAccessCopy.isEntireComputer(scoped))

    await ShownLanguageTestGate.withLanguage("en") {
      // Full parent directories stay intact; never compacted with ~ or ellipsis.
      let place = BotTargetAccessCopy.placeLine(for: scoped)
      #expect(place == "BuildBox · \(deepPath)")
      #expect(!place.contains("…"))

      let titles = [BotGrantLevel.read, .write, .commands, .full].map {
        BotTargetAccessCopy.cardTitle(for: scoped, level: $0)
      }
      #expect(Set(titles).count == 4)

      let perms = [BotGrantLevel.read, .write, .commands, .full].map {
        BotTargetAccessCopy.permanentAllowTitle(for: scoped, level: $0)
      }
      #expect(Set(perms).count == 4)
    }

    // Hidden bidi characters in paths and host names are visibly marked.
    let sneaky = entry(hostName: "Mac\u{200B}Book", path: "/Users/alice/\u{202E}safe", name: "app", level: .write)
    let markedPlace = BotTargetAccessCopy.placeLine(for: sneaky)
    #expect(markedPlace.contains("⟨U+200B⟩"))
    #expect(markedPlace.contains("⟨U+202E⟩"))
  }

  @Test func approvalHeadlinesMarkUntrustedNames() throws {
    let choices = try read("YuyuCode/Requests/RequestChoices.swift")
    let headline = try #require(choices.range(of: "func headline("))
    let source = choices[headline.lowerBound...]
    for field in ["server.name", "$0.title", "YuyuBrand.serverName(server)", "e.routine.name", "e.item.name"] {
      #expect(source.contains("VisibleText.singleLine(\(field))"))
    }
    #expect(VisibleText.singleLine("Build\n\u{202E}safe") == "Build↵⟨U+202E⟩safe")
  }

  @Test func botNamesInAccessTitlesAndButtonsUseSingleLineDisplay() throws {
    let sneakyName = "Dev\n\u{301}只读\r\nSafe"
    let targetEntry = BotTargetAccessEntry(
      id: "e-nl", botId: "b1", botName: sneakyName, botHandle: "dev",
      hostName: "MacBook", requestedProjectPath: "/Users/dev/app", requestedProjectName: "app", level: .full)

    let cardTitle = BotTargetAccessCopy.cardTitle(for: targetEntry, level: .full)
    #expect(!cardTitle.unicodeScalars.contains("\n"))
    #expect(!cardTitle.unicodeScalars.contains("\r"))
    #expect(cardTitle.contains("↵"))

    let permTitle = BotTargetAccessCopy.permanentAllowTitle(for: targetEntry, level: .full)
    #expect(!permTitle.unicodeScalars.contains("\n"))
    #expect(!permTitle.unicodeScalars.contains("\r"))
    #expect(permTitle.contains("↵"))

    let handoff = BotTargetAccessEntry.Handoff(botId: "b2", name: sneakyName, handle: "dev", text: "do work")
    let handoffName = BotTargetAccessCopy.handoffBotLabel(handoff)
    #expect(!handoffName.unicodeScalars.contains("\n"))
    #expect(!handoffName.unicodeScalars.contains("\r"))
    #expect(handoffName.contains("↵"))

    // RequestChoices must never pass raw e.botName through multi-line VisibleText.marked.
    let choices = try read("YuyuCode/Requests/RequestChoices.swift")
    let botLabel = BotTargetAccessCopy.botNameLabel(sneakyName)
    #expect(!botLabel.unicodeScalars.contains("\n"))
    #expect(!botLabel.unicodeScalars.contains("\r"))
    #expect(botLabel.contains("↵"))

    let sshLabel = BotTargetAccessCopy.sshServerLabel(alias: "prod\n\u{301}read", endpoint: "ops@10.0.0.1")
    #expect(!sshLabel.unicodeScalars.contains("\n"))
    #expect(sshLabel.unicodeScalars.contains("↵"))

    #expect(!choices.contains("VisibleText.marked(e.botName)"))
    #expect(choices.components(separatedBy: "BotTargetAccessCopy.botNameLabel(e.botName)").count - 1 == 3)
  }

  @Test func targetAccessViewsUseBotTargetAccessCopyWithoutCompactingPaths() throws {
    let botCardsV2 = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    let cardStart = try #require(botCardsV2.range(of: "struct BotTargetAccessCard:"))
    let lineStart = try #require(botCardsV2.range(of: "struct BotTargetAccessLine:"))
    let cardSource = String(botCardsV2[cardStart.lowerBound..<lineStart.lowerBound])
    #expect(!cardSource.contains("BotDisplay.compactPath"))
    #expect(cardSource.contains("BotTargetAccessCopy.cardTitle("))
    #expect(cardSource.contains("BotTargetAccessCopy.placeLine("))
    #expect(cardSource.contains("BotTargetAccessCopy.permanentAllowTitle("))

    let requestCard = try read("YuyuCode/Requests/RequestCard.swift")
    #expect(requestCard.contains("BotTargetAccessCopy.askTitle("))
    #expect(requestCard.contains("BotTargetAccessCopy.placeLine("))
  }

  @Test func legacyProjectReceiptsStayUnknownUntilGrantsAreChecked() async throws {
    func decode(
      _ fields: String,
      cardLevel: String = "read",
      outcome: String = #"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/project"],"level":"read"}"#
    ) throws -> (BotTargetAccessEntry, BotTargetAccessCopy.Receipt) {
      let extra = fields.isEmpty ? "" : ",\(fields)"
      let raw = #"{"id":"ta-legacy","botId":"b1","botName":"Dev","botHandle":"dev","hostName":"Mac","requestedProjectPath":"/project","requestedProjectName":"project","level":"\#(cardLevel)"\#(extra),"outcome":\#(outcome)}"#
      let entry = try JSONDecoder().decode(BotTargetAccessEntry.self, from: Data(raw.utf8))
      guard case .allowed(let permanent, _, _, let level, let promotedProject, _) = entry.outcome else {
        Issue.record("Expected allowed outcome")
        return (entry, .init(registered: false, migrated: false, level: nil))
      }
      return (entry, BotTargetAccessCopy.receipt(for: entry, permanent: permanent, level: level, promotedProject: promotedProject))
    }

    for register in [true, false] {
      let regField = register ? #""registerProjectOnly":true,"# : ""
      let (unchecked, uncheckedReceipt) = try decode(#"\#(regField)"existingFolderGrantLevel":"write""#)
      #expect(!unchecked.grantsChecked)
      #expect(unchecked.existingFolderGrantLevel == .write)
      #expect(unchecked.existingComputerGrantLevel == nil)
      #expect(uncheckedReceipt == .init(registered: register, migrated: !register, level: nil))

      let (checked, checkedReceipt) = try decode(#"\#(regField)"grantsChecked":true,"existingFolderGrantLevel":"write""#)
      #expect(checked.grantsChecked)
      #expect(checkedReceipt == .init(registered: register, migrated: !register, level: .read))

      let (_, fullReceipt) = try decode(#"\#(regField)"existingFolderGrantLevel":"full""#)
      #expect(fullReceipt.level == .full)

      let (withComputer, computerReceipt) = try decode(#"\#(regField)"existingFolderGrantLevel":"write","existingComputerGrantLevel":"commands""#)
      #expect(withComputer.existingComputerGrantLevel == .commands)
      #expect(computerReceipt.level == .commands)
    }

    let (_, folderReceipt) = try decode(#""requestedFolder":true,"existingFolderGrantLevel":"write""#)
    #expect(folderReceipt.level == .read)
    let (_, promotedReceipt) = try decode(
      #""requestedFolder":true,"existingFolderGrantLevel":"write""#,
      outcome: #"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/project"],"level":"read","promotedProject":true}"#
    )
    #expect(promotedReceipt == .init(registered: true, migrated: false, level: nil))

    let (_, missingLower) = try decode(
      #""registerProjectOnly":true,"existingComputerGrantLevel":"write""#,
      cardLevel: "commands",
      outcome: #"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/project"]}"#
    )
    #expect(missingLower.level == nil)
    let (_, missingCovered) = try decode(
      #""registerProjectOnly":true,"existingComputerGrantLevel":"commands""#,
      cardLevel: "commands",
      outcome: #"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/project"]}"#
    )
    #expect(missingCovered.level == .commands)

    let (malformed, malformedReceipt) = try decode(#""registerProjectOnly":true,"grantsChecked":"true","existingFolderGrantLevel":"admin","existingComputerGrantLevel":"admin""#)
    #expect(!malformed.grantsChecked)
    #expect(malformed.existingFolderGrantLevel == nil)
    #expect(malformed.existingComputerGrantLevel == nil)
    #expect(malformedReceipt.level == nil)

    await ShownLanguageTestGate.withLanguage("en") {
      let label = BotTargetAccessCopy.allowedUnknownLevelLabel
      #expect(label == "Allowed")
      #expect(!label.localizedCaseInsensitiveContains("read"))
      #expect(!label.localizedCaseInsensitiveContains("change"))
    }
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      let label = BotTargetAccessCopy.allowedUnknownLevelLabel
      #expect(label == "已允许")
      #expect(!label.contains("只读"))
      #expect(!label.contains("修改"))
    }

    let botCardsV2 = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    let lineStart = try #require(botCardsV2.range(of: "struct BotTargetAccessLine:"))
    let sshStart = try #require(botCardsV2.range(of: "struct BotSshAccessCard:"))
    let lineSource = String(botCardsV2[lineStart.lowerBound..<sshStart.lowerBound])
    #expect(lineSource.contains("BotTargetAccessCopy.receipt("))
    #expect(lineSource.contains("BotTargetAccessCopy.allowedUnknownLevelLabel"))
    #expect(!lineSource.contains("(level ?? entry.requestedLevel) == .read"))
  }

  @Test func botAgentSettingsFooterDistinguishesPinnedAndUnpinnedChatLevel() throws {
    let settings = try read("YuyuCode/Bots/BotSettingsPages.swift")
    let pinnedEn = "New chats of your own start at this level. Work you give it in a project you granted runs at the higher of the chat level and the project’s grant, unless you pick a lower level for that run. Routines, group chats, outside channels and handoffs from other Bots stay within the project’s grant."
    let unpinnedEn = "New chats of your own follow each agent’s permission mode; pick a level to pin it. Work you give it in a project you granted runs at the higher of the chat level and the project’s grant, unless you pick a lower level for that run. Routines, group chats, outside channels and handoffs from other Bots stay within the project’s grant."
    #expect(settings.contains("if bot.chatLevel != nil"))
    #expect(settings.contains(pinnedEn))
    #expect(settings.contains(unpinnedEn))

    struct Catalog: Decodable {
      struct Entry: Decodable {
        struct Localization: Decodable {
          struct Unit: Decodable { let value: String? }
          let stringUnit: Unit?
        }
        let extractionState: String?
        let localizations: [String: Localization]?
      }
      let strings: [String: Entry]
    }
    let catalog = try JSONDecoder().decode(
      Catalog.self,
      from: Data(try read("YuyuCode/Resources/Localizable.xcstrings").utf8))
    #expect(catalog.strings[pinnedEn]?.localizations?["zh-Hans"]?.stringUnit?.value == "你新开的对话从这个权限开始。你自己派到已授权项目的活，按对话权限和项目授权中较高的一个执行，单次可以选更低的；定时任务、群聊、外部渠道和其他 Bot 转来的活，不超过项目授权。")
    #expect(catalog.strings[unpinnedEn]?.localizations?["zh-Hans"]?.stringUnit?.value == "现在跟随各智能体自己的权限模式，选一个就固定成它。你自己派到已授权项目的活，按对话权限和项目授权中较高的一个执行，单次可以选更低的；定时任务、群聊、外部渠道和其他 Bot 转来的活，不超过项目授权。")
    for retired in [
      "Direct chats start at this default permission level; dispatched project work stays within Access.",
      "New chats of your own start at this level. Project work never goes beyond what you granted.",
    ] {
      #expect(!settings.contains(retired))
      #expect(catalog.strings[retired]?.extractionState == "stale")
      #expect(catalog.strings[retired]?.localizations?["zh-Hans"]?.stringUnit?.value?.isEmpty == false)
    }
  }

  @Test func incompleteRegistrationReceiptsMatchDesktopInEnglishAndChineseAndTolerateBadFields() async throws {
    func decodeOutcome(
      _ outcomeJson: String,
      extraFields: String = ""
    ) throws -> (BotTargetAccessEntry, Bool, BotHostProjectMode, [String], BotGrantLevel?, Bool, BotIncompleteRegistration?) {
      let extra = extraFields.isEmpty ? "" : ",\(extraFields)"
      let raw = #"{"id":"ta-inc","botId":"b1","botName":"Dev","botHandle":"dev","hostName":"Mac","platform":"darwin","requestedProjectPath":"/work/demo","requestedProjectName":"demo","registerProjectOnly":true,"grantsChecked":true,"level":"write"\#(extra),"outcome":\#(outcomeJson)}"#
      let entry = try JSONDecoder().decode(BotTargetAccessEntry.self, from: Data(raw.utf8))
      guard case .allowed(let permanent, let mode, let paths, let level, let promoted, let incomplete) = entry.outcome else {
        Issue.record("Expected allowed outcome")
        return (entry, false, .selectedProjects, [], nil, false, nil)
      }
      return (entry, permanent, mode, paths, level, promoted, incomplete)
    }

    // 1. registrationStatus.archived
    let arch = try decodeOutcome(#"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"level":"write","registrationIncomplete":true,"registrationStatus":{"availableLevel":null,"archived":true}}"#)
    #expect(arch.6 == BotIncompleteRegistration(status: BotRegistrationStatus(availableLevel: nil, archived: true)))
    #expect(BotTargetAccessCopy.receipt(for: arch.0, permanent: arch.1, level: arch.4, promotedProject: arch.5, incompleteRegistration: arch.6) == .init(registered: false, migrated: false, level: .write))
    await ShownLanguageTestGate.withLanguage("en") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: arch.0, permanent: arch.1, projectMode: arch.2, projectPaths: arch.3, level: arch.4, promotedProject: arch.5, incompleteRegistration: arch.6)
          == "“demo” is archived. To show it in the sidebar, restore it from Archived projects in Settings."
      )
    }
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: arch.0, permanent: arch.1, projectMode: arch.2, projectPaths: arch.3, level: arch.4, promotedProject: arch.5, incompleteRegistration: arch.6)
          == "“demo”已归档。如需在侧边栏显示，请到设置的“已归档项目”中恢复。"
      )
    }

    // 2. registrationStatus.availableLevel
    let avail = try decodeOutcome(#"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"level":"write","registrationIncomplete":true,"registrationStatus":{"availableLevel":"commands"}}"#)
    #expect(avail.6 == BotIncompleteRegistration(status: BotRegistrationStatus(availableLevel: .commands, archived: false)))
    #expect(!BotTargetAccessCopy.receipt(for: avail.0, permanent: avail.1, level: avail.4, promotedProject: avail.5, incompleteRegistration: avail.6).registered)
    await ShownLanguageTestGate.withLanguage("en") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: avail.0, permanent: avail.1, projectMode: avail.2, projectPaths: avail.3, level: avail.4, promotedProject: avail.5, incompleteRegistration: avail.6)
          == "Couldn’t confirm project registration. The Bot can still access demo (Read-write + commands). Try adding the project again."
      )
    }
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: avail.0, permanent: avail.1, projectMode: avail.2, projectPaths: avail.3, level: avail.4, promotedProject: avail.5, incompleteRegistration: avail.6)
          == "未能确认项目已添加。Bot 仍可访问“demo”（读写 + 命令），请重试添加项目。"
      )
    }

    // 3. registrationStatus with availableLevel: null
    let unavail = try decodeOutcome(#"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"level":"write","registrationIncomplete":true,"registrationStatus":{"availableLevel":null}}"#)
    #expect(unavail.6 == BotIncompleteRegistration(status: BotRegistrationStatus(availableLevel: nil, archived: false)))
    await ShownLanguageTestGate.withLanguage("en") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: unavail.0, permanent: unavail.1, projectMode: unavail.2, projectPaths: unavail.3, level: unavail.4, promotedProject: unavail.5, incompleteRegistration: unavail.6)
          == "Couldn’t confirm project registration. The Bot can’t access demo yet. Try adding the project again."
      )
    }
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: unavail.0, permanent: unavail.1, projectMode: unavail.2, projectPaths: unavail.3, level: unavail.4, promotedProject: unavail.5, incompleteRegistration: unavail.6)
          == "未能确认项目已添加。Bot 暂时无法访问“demo”，请重试添加项目。"
      )
    }

    // 4. registrationIncomplete only (hidden char + multi-path comma join)
    let inc = try decodeOutcome(
      #"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/a","/work/b"],"level":"write","registrationIncomplete":true}"#,
      extraFields: #""availableProjects":[{"path":"/work/a","name":"Alpha\u202E"},{"path":"/work/b","name":"Beta"}]"#
    )
    #expect(inc.6 == BotIncompleteRegistration(status: nil))
    await ShownLanguageTestGate.withLanguage("en") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: inc.0, permanent: inc.1, projectMode: inc.2, projectPaths: inc.3, level: inc.4, promotedProject: inc.5, incompleteRegistration: inc.6)
          == "The grant for Alpha⟨U+202E⟩, Beta (Read-write files) was saved. Project registration and current folder access are unconfirmed."
      )
    }
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: inc.0, permanent: inc.1, projectMode: inc.2, projectPaths: inc.3, level: inc.4, promotedProject: inc.5, incompleteRegistration: inc.6)
          == "已保存“Alpha⟨U+202E⟩, Beta”的授权记录（读写文件）。暂时无法确认项目是否已添加、Bot 能否访问文件夹。"
      )
    }

    // 4b. registrationIncomplete without saved level falls back to unknown-level wording
    let unknownRaw = #"{"id":"ta-inc-unk","botId":"b1","botName":"Dev","botHandle":"dev","hostName":"Mac","platform":"darwin","requestedProjectPath":"/work/demo","requestedProjectName":"demo","registerProjectOnly":true,"outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"registrationIncomplete":true}}"#
    let unknownEntry = try JSONDecoder().decode(BotTargetAccessEntry.self, from: Data(unknownRaw.utf8))
    guard case .allowed(let uPerm, let uMode, let uPaths, let uLevel, let uPromoted, let uInc) = unknownEntry.outcome else {
      Issue.record("Expected allowed outcome for unknown-level incomplete registration")
      return
    }
    await ShownLanguageTestGate.withLanguage("en") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: unknownEntry, permanent: uPerm, projectMode: uMode, projectPaths: uPaths, level: uLevel, promotedProject: uPromoted, incompleteRegistration: uInc)
          == "The grant for demo (Access level unknown. Check on that computer.) was saved. Project registration and current folder access are unconfirmed."
      )
    }
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(
        BotTargetAccessCopy.registrationReceiptMessage(for: unknownEntry, permanent: uPerm, projectMode: uMode, projectPaths: uPaths, level: uLevel, promotedProject: uPromoted, incompleteRegistration: uInc)
          == "已保存“demo”的授权记录（档位未知，请到那台电脑上看）。暂时无法确认项目是否已添加、Bot 能否访问文件夹。"
      )
    }

    // 5. Missing registrationIncomplete keeps existing receipt unchanged
    let normal = try decodeOutcome(#"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"level":"write"}"#)
    #expect(normal.6 == nil)
    #expect(BotTargetAccessCopy.receipt(for: normal.0, permanent: normal.1, level: normal.4, promotedProject: normal.5, incompleteRegistration: normal.6) == .init(registered: true, migrated: false, level: .write))
    #expect(BotTargetAccessCopy.registrationReceiptMessage(for: normal.0, permanent: normal.1, projectMode: normal.2, projectPaths: normal.3, level: normal.4, promotedProject: normal.5, incompleteRegistration: normal.6) == nil)

    // 6. Malformed field types never drop the card
    for badFlag in [#""true""#, "1", "null", "{}", "[]", "false"] {
      let decoded = try decodeOutcome(#"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"level":"write","registrationIncomplete":\#(badFlag),"registrationStatus":{"availableLevel":"read"}}"#)
      #expect(decoded.6 == nil)
    }
    for badStatus in [#""bad""#, "123", "null", "[]", "{}", #"{"availableLevel":"admin"}"#, #"{"availableLevel":123}"#, #"{"availableLevel":null,"archived":"true"}"#, #"{"availableLevel":null,"archived":1}"#] {
      let decoded = try decodeOutcome(#"{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"level":"write","registrationIncomplete":true,"registrationStatus":\#(badStatus)}"#)
      #expect(decoded.6 == BotIncompleteRegistration(status: nil))
    }

    for badOperationRaw in [
      #"{"id":"ta-bad-reg","botId":"b1","botName":"Dev","botHandle":"dev","hostName":"Mac","registerProjectOnly":"true","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"level":"write"}}"#,
      #"{"id":"ta-bad-unreg","botId":"b1","botName":"Dev","botHandle":"dev","hostName":"Mac","unregisterProjectOnly":"true","requestedProjectName":"demo","outcome":{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/work/demo"],"unregisteredProjects":true}}"#,
    ] {
      #expect(throws: (any Error).self) {
        _ = try JSONDecoder().decode(BotTargetAccessEntry.self, from: Data(badOperationRaw.utf8))
      }
    }

    // 7. BotTargetAccessLine renders incomplete registration as wrapping error row
    let botCardsV2 = try read("YuyuCode/Bots/BotThreadCardsV2.swift")
    let lineStart = try #require(botCardsV2.range(of: "struct BotTargetAccessLine:"))
    let sshStart = try #require(botCardsV2.range(of: "struct BotSshAccessCard:"))
    let lineSource = String(botCardsV2[lineStart.lowerBound..<sshStart.lowerBound])
    #expect(lineSource.contains("BotTargetAccessCopy.registrationReceiptMessage("))
    #expect(lineSource.contains("Image(icon: .xCircle)"))
    #expect(lineSource.contains("Palette.dangerStrong"))
    #expect(lineSource.contains(".fixedSize(horizontal: false, vertical: true)"))
  }
}
