import Foundation
import Testing

@testable import YuyuKit

/// Verifies that Bot grant display names and paths are resolved strictly by ID from trusted host,
/// project, and SSH catalogs (never copying agent-supplied `hostName`/`name`), never fall back to
/// the current computer on unmatched host IDs, always show paths for projects/folders, and turn
/// newlines into `↵` with invisible/bidi characters marked before joining.
@Suite("BotGrantDisplay")
struct BotGrantDisplayTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func sampleContext() -> BotGrantDisplay.Context {
    BotGrantDisplay.Context(
      homeHostId: "host-mini",
      homeHostName: "Mac mini",
      homeProjects: [
        BotHostProject(path: "/Users/dev/yuyu-code", name: "Yuyu Code")
      ],
      botTargets: [
        BotHostTarget(
          hostId: nil, name: "Mac mini", platform: "darwin", online: true, isSelf: true,
          projects: [BotHostProject(path: "/Users/dev/yuyu-code", name: "Yuyu Code")]),
        BotHostTarget(
          hostId: "host-mbp", name: "MacBook Pro", platform: "darwin", online: true, isSelf: false,
          projects: [BotHostProject(path: "/Users/dev/secret-repo", name: "Secret Repo")]),
      ],
      pairedHosts: [
        BotGrantDisplay.KnownHost(
          id: "host-linux", name: "Build Box",
          projects: [BotHostProject(path: "/srv/deploy", name: "Deploy Service")])
      ],
      sshServers: [
        ManagedSshServer(id: "srv-prod", alias: "prod-db", host: "10.0.0.5", username: "ops"),
        ManagedSshServer(id: "srv-noalias", alias: "", host: "10.0.0.9", port: 2222, username: "admin"),
      ]
    )
  }

  @Test func resolvesHostNamesStrictlyByIdAndNeverFallsBackToHomeHost() {
    let ctx = sampleContext()

    // 1. Remote computer with missing hostName must NOT show homeHostName ("Mac mini").
    let remoteNoName = BotGrant.computer(hostId: "host-mbp", hostName: nil, level: .full)
    let remoteTitle = BotGrantDisplay.cardTitle(for: remoteNoName, in: ctx, entireComputerLabel: "Entire computer")
    #expect(remoteTitle == "MacBook Pro · Entire computer")
    #expect(!remoteTitle.contains("Mac mini"))

    // 2. Spoofed hostName claiming to be the home computer when hostId points to MacBook Pro:
    //    must resolve by hostId to "MacBook Pro".
    let mismatched = BotGrant.computer(hostId: "host-mbp", hostName: "Mac mini", level: .full)
    #expect(
      BotGrantDisplay.cardTitle(for: mismatched, in: ctx, entireComputerLabel: "Entire computer")
        == "MacBook Pro · Entire computer")

    // 3. Remote computer present only in pairedHosts (not botTargets) resolves to paired name.
    let pairedRemote = BotGrant.computer(hostId: "host-linux", hostName: "Mac mini", level: .full)
    #expect(
      BotGrantDisplay.cardTitle(for: pairedRemote, in: ctx, entireComputerLabel: "Entire computer")
        == "Build Box · Entire computer")

    // 4. Unknown hostId not in botTargets or pairedHosts MUST show the raw hostId, never homeHostName or spoofed hostName.
    let unknownNoName = BotGrant.computer(hostId: "host-unknown-42", hostName: nil, level: .full)
    let unknownNoNameTitle = BotGrantDisplay.cardTitle(
      for: unknownNoName, in: ctx, entireComputerLabel: "Entire computer")
    #expect(unknownNoNameTitle == "host-unknown-42 · Entire computer")
    #expect(!unknownNoNameTitle.contains("Mac mini"))

    let unknownSpoofed = BotGrant.computer(hostId: "host-unknown-42", hostName: "Mac mini", level: .full)
    let unknownSpoofedTitle = BotGrantDisplay.cardTitle(
      for: unknownSpoofed, in: ctx, entireComputerLabel: "Entire computer")
    #expect(unknownSpoofedTitle == "host-unknown-42 · Entire computer")
    #expect(!unknownSpoofedTitle.contains("Mac mini"))

    // 5. Nil hostId or homeHostId resolves to homeHostName even if agent supplies a different hostName.
    let homeNil = BotGrant.computer(hostId: nil, hostName: "Fake Remote", level: .read)
    #expect(
      BotGrantDisplay.cardTitle(for: homeNil, in: ctx, entireComputerLabel: "Entire computer")
        == "Mac mini · Entire computer")

    let homeExplicit = BotGrant.computer(hostId: "host-mini", hostName: "Fake Remote", level: .read)
    #expect(
      BotGrantDisplay.cardTitle(for: homeExplicit, in: ctx, entireComputerLabel: "Entire computer")
        == "Mac mini · Entire computer")
  }

  @Test func namedSshServerShowsTrustedNameAndEndpoint() async throws {
    let data = Data(
      #"{"id":"db","alias":"alias","name":"Database\n\u202e","host":"db.test","username":"ops","endpoint":"ops@db.test"}"#
        .utf8)
    let decoder = JSONDecoder()
    var ctx = sampleContext()
    ctx.sshServers = [try decoder.decode(ManagedSshServer.self, from: data)]
    let grant = BotGrant.ssh(serverId: "db", name: "ignored", level: .read)
    let access = try decoder.decode(BotSshAccessEntry.self, from: data)
    let target = try decoder.decode(SshEntryTarget.self, from: data)
    await ShownLanguageTestGate.withLanguage("en") {
      #expect(BotGrantDisplay.cardTitle(for: grant, in: ctx) == "Database↵⟨U+202E⟩ (ops@db.test)")
      #expect(access.serverLabel == "Database↵⟨U+202E⟩ (ops@db.test)")
      #expect(target.serverLabel == access.serverLabel)
      #expect(target.serverDetail == "alias")
    }
    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      #expect(access.serverLabel == "Database↵⟨U+202E⟩（ops@db.test）")
    }
    let old = Data(#"{"id":"db","alias":"alias","host":"db.test","username":"ops","endpoint":"ops@db.test"}"#.utf8)
    ctx.sshServers = [try decoder.decode(ManagedSshServer.self, from: old)]
    #expect(try decoder.decode(BotSshAccessEntry.self, from: old).serverLabel == "alias")
    #expect(try decoder.decode(SshEntryTarget.self, from: old).serverDetail == "ops@db.test")
    #expect(BotGrantDisplay.cardTitle(for: grant, in: ctx) == "alias")
  }

  @Test func resolvesProjectsFoldersAndSshServersByCatalogAndAlwaysShowsPaths() {
    let ctx = sampleContext()

    // Registered remote project uses registered name + real host name + full path, ignoring spoofed names.
    let regProject = BotGrant.project(
      hostId: "host-mbp", hostName: "Mac mini", path: "/Users/dev/secret-repo/", name: "Harmless Docs", level: .full)
    #expect(BotGrantDisplay.cardTitle(for: regProject, in: ctx) == "Secret Repo")
    #expect(BotGrantDisplay.detail(for: regProject, in: ctx) == "MacBook Pro · /Users/dev/secret-repo/")

    // Unregistered project falls back to last path component (Unix and Windows), ignoring spoofed name.
    let unregProject = BotGrant.project(
      hostId: "host-unknown-9", hostName: "Mac mini", path: "C:\\Work\\billing-app\\", name: "Notes", level: .write)
    #expect(BotGrantDisplay.cardTitle(for: unregProject, in: ctx) == "billing-app")
    #expect(BotGrantDisplay.detail(for: unregProject, in: ctx) == "host-unknown-9 · C:\\Work\\billing-app\\")

    // Folder always uses last path component and includes host + path.
    let folder = BotGrant.folder(
      hostId: "host-linux", hostName: "Mac mini", path: "/etc/ssh", name: "My Photos", level: .full)
    #expect(BotGrantDisplay.cardTitle(for: folder, in: ctx) == "ssh")
    #expect(BotGrantDisplay.detail(for: folder, in: ctx) == "Build Box · /etc/ssh")

    // SSH resolves strictly from host.sshServers by serverId; unknown serverId shows serverId, never grant.name.
    let knownSsh = BotGrant.ssh(serverId: "srv-prod", name: "dev-sandbox", level: .exec)
    #expect(BotGrantDisplay.cardTitle(for: knownSsh, in: ctx) == "prod-db")
    #expect(BotGrantDisplay.detail(for: knownSsh, in: ctx) == "ops@10.0.0.5")

    let noAliasSsh = BotGrant.ssh(serverId: "srv-noalias", name: "fake-name", level: .read)
    #expect(BotGrantDisplay.cardTitle(for: noAliasSsh, in: ctx) == "admin@10.0.0.9:2222")
    #expect(BotGrantDisplay.detail(for: noAliasSsh, in: ctx) == nil)

    let unknownSsh = BotGrant.ssh(serverId: "srv-999", name: "staging-readonly", level: .exec)
    #expect(BotGrantDisplay.cardTitle(for: unknownSsh, in: ctx) == "srv-999")
    #expect(BotGrantDisplay.detail(for: unknownSsh, in: ctx) == nil)
  }

  @Test func singleLineSanitizesNewlinesAndHiddenCharsOnEveryGrantField() {
    let trickyCtx = BotGrantDisplay.Context(
      homeHostId: "host-home",
      homeHostName: "Mac mini\n读取",
      homeProjects: [
        BotHostProject(path: "/tmp/app", name: "Repo\nRead-only\u{202E}txt")
      ],
      sshServers: [
        ManagedSshServer(id: "srv-nl", alias: "prod\r\n读取", host: "10.0.0.1", username: "root")
      ]
    )

    // 1. Newlines + "读取" in host name turn into ↵ on a single line, while grant level stays .full.
    let hostGrant = BotGrant.computer(hostId: nil, hostName: "Spoof\n只读", level: .full)
    let hostTitle = BotGrantDisplay.cardTitle(for: hostGrant, in: trickyCtx, entireComputerLabel: "Entire computer")
    #expect(!hostTitle.contains("\n") && !hostTitle.contains("\r"))
    #expect(hostTitle == "Mac mini↵读取 · Entire computer")
    #expect(hostGrant.isFullAccess)

    // 2. Newlines + bidi control in registered project name and path are sanitized individually before joining.
    let projGrant = BotGrant.project(hostId: nil, hostName: nil, path: "/tmp/app", name: "Ignored", level: .full)
    let projTitle = BotGrantDisplay.cardTitle(for: projGrant, in: trickyCtx)
    let projDetail = BotGrantDisplay.detail(for: projGrant, in: trickyCtx) ?? ""
    #expect(!projTitle.contains("\n") && !projDetail.contains("\n"))
    #expect(projTitle == "Repo↵Read-only⟨U+202E⟩txt")
    #expect(projDetail == "Mac mini↵读取 · /tmp/app")

    // 3. Newline in folder path itself (and unknown hostId with newline) turns into ↵, never creating a fake line.
    let evilFolder = BotGrant.folder(
      hostId: "host-x\n读取", hostName: nil, path: "/tmp/safe\n读取", name: "Fake", level: .full)
    let folderTitle = BotGrantDisplay.cardTitle(for: evilFolder, in: trickyCtx)
    let folderDetail = BotGrantDisplay.detail(for: evilFolder, in: trickyCtx) ?? ""
    #expect(!folderTitle.contains("\n") && !folderDetail.contains("\n"))
    #expect(folderTitle == "safe↵读取")
    #expect(folderDetail == "host-x↵读取 · /tmp/safe↵读取")

    // 4. CRLF in SSH alias turns into a single ↵.
    let sshGrant = BotGrant.ssh(serverId: "srv-nl", name: "ignored", level: .exec)
    let sshTitle = BotGrantDisplay.cardTitle(for: sshGrant, in: trickyCtx)
    #expect(!sshTitle.contains("\n") && !sshTitle.contains("\r"))
    #expect(sshTitle == "prod↵读取")

    // 5. Line breaks followed by combining marks (e.g. \n\u{301}, \r\n\u{FE0F}) must still be
    //    replaced at the Unicode scalar level so no raw newline scalar can survive.
    let combiningBreak = VisibleText.singleLine("/tmp/安全\n\u{301}读取")
    #expect(!combiningBreak.unicodeScalars.contains("\n"))
    #expect(!combiningBreak.unicodeScalars.contains("\r"))
    #expect(combiningBreak.unicodeScalars.contains("↵"))

    let crlfVariation = VisibleText.singleLine("a\r\n\u{FE0F}b")
    #expect(!crlfVariation.unicodeScalars.contains("\n"))
    #expect(!crlfVariation.unicodeScalars.contains("\r"))
    #expect(crlfVariation.unicodeScalars.filter { $0 == "↵" }.count == 1)

    let combiningFolder = BotGrant.folder(
      hostId: nil, hostName: nil, path: "/tmp/安全\n\u{301}读取", name: nil, level: .full)
    let combiningTitle = BotGrantDisplay.cardTitle(for: combiningFolder, in: trickyCtx)
    let combiningDetail = BotGrantDisplay.detail(for: combiningFolder, in: trickyCtx) ?? ""
    #expect(!combiningTitle.unicodeScalars.contains("\n") && !combiningTitle.unicodeScalars.contains("\r"))
    #expect(!combiningDetail.unicodeScalars.contains("\n") && !combiningDetail.unicodeScalars.contains("\r"))
  }

  @Test func unsupportedGrantSettingsRowShowsEditOnComputerInEnglishAndChineseWithoutTrustingSpoofedNames() async {
    let ctx = sampleContext()
    let unknownKind: JSONValue = .object(["kind": "database", "dbId": "prod"])
    let extraProject: JSONValue = .object([
      "kind": "project",
      "hostId": "host-mbp",
      "hostName": "Mac mini",
      "path": "/Users/dev/secret-repo",
      "name": "Harmless Notes",
      "level": "write",
      "denyPaths": .array([".env"]),
    ])
    let unknownSsh: JSONValue = .object([
      "kind": "ssh",
      "serverId": "srv-prod",
      "name": "dev-sandbox",
      "level": "root_tunnel",
    ])

    await ShownLanguageTestGate.withLanguage("en") {
      let kindRow = BotGrantDisplay.unsupportedSettingsRow(for: unknownKind, in: ctx)
      #expect(kindRow.title == "Unrecognized grant")
      #expect(kindRow.note == "This phone doesn’t recognize this grant. Edit it on your computer.")

      let projRow = BotGrantDisplay.unsupportedSettingsRow(for: extraProject, in: ctx)
      #expect(projRow.title == "Secret Repo")
      #expect(!projRow.title.contains("Harmless"))
      #expect(projRow.note.contains("MacBook Pro · /Users/dev/secret-repo"))
      #expect(projRow.note.contains("Edit it on your computer"))

      let sshRow = BotGrantDisplay.unsupportedSettingsRow(for: unknownSsh, in: ctx)
      #expect(sshRow.title == "prod-db")
      #expect(sshRow.note.contains("ops@10.0.0.5"))
      #expect(sshRow.note.contains("Edit it on your computer"))
    }

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      let kindRow = BotGrantDisplay.unsupportedSettingsRow(for: unknownKind, in: ctx)
      #expect(kindRow.title == "认不出的授权")
      #expect(kindRow.note == "这台手机不认识，要到电脑上改")
    }

    // BotGrant.removing never deletes an unrecognized grant.
    let kept = BotGrant.decodePreservingUnknown(extraProject)
    let normal = BotGrant.project(hostId: "host-mbp", hostName: nil, path: "/tmp/other", name: nil, level: .read)
    #expect(BotGrant.removing(kept, from: [kept, normal]).count == 2)
    #expect(BotGrant.removing(normal, from: [kept, normal]) == [kept])
  }

  @Test func grantRowWithWiderBadgeWrapsInsteadOfPushingLevelPillOffScreen() throws {
    // 1. Standard type on a 375pt screen (~315pt inside the card): title + badges fit on one row.
    let regular = BotGrantRowLayout.arrangeHeader(
      titleSize: CGSize(width: 96, height: 18),
      wrappedTitleSize: CGSize(width: 96, height: 18),
      badgeSizes: [CGSize(width: 72, height: 20)],
      availableWidth: 315
    )
    #expect(!regular.wrapsBadges)
    #expect(regular.badgeFrames.count == 1)
    #expect(regular.badgeFrames[0].maxX <= 315)
    #expect(regular.badgeFrames[0].minY == 0)

    // 2. Chinese AX3 on 375pt screen (~315pt row): "权限范围超出提议者" (~215pt) + "完全访问" (118pt)
    //    must wrap instead of pushing the level pill past 315pt.
    let ax3 = BotGrantRowLayout.arrangeHeader(
      titleSize: CGSize(width: 140, height: 34),
      wrappedTitleSize: CGSize(width: 140, height: 34),
      badgeSizes: [CGSize(width: 215, height: 32), CGSize(width: 118, height: 32)],
      availableWidth: 315
    )
    #expect(ax3.wrapsBadges)
    #expect(ax3.badgeFrames.count == 2)
    let widerFrame = ax3.badgeFrames[0]
    let levelFrame = ax3.badgeFrames[1]
    #expect(widerFrame.minX >= 0 && widerFrame.maxX <= 315)
    #expect(levelFrame.minX >= 0 && levelFrame.maxX <= 315)
    // Level pill wraps onto its own line below the wider-than-proposer badge, never overlapping.
    #expect(levelFrame.minY >= widerFrame.maxY)

    // 3. AX4/AX5 with Wider + PROD + Full access: every badge remains inside 0...315 without clipping.
    let ax5 = BotGrantRowLayout.arrangeHeader(
      titleSize: CGSize(width: 260, height: 42),
      wrappedTitleSize: CGSize(width: 315, height: 84),
      badgeSizes: [
        CGSize(width: 290, height: 40),
        CGSize(width: 96, height: 40),
        CGSize(width: 180, height: 40),
      ],
      availableWidth: 315
    )
    #expect(ax5.wrapsBadges)
    #expect(ax5.badgeFrames.count == 3)
    for frame in ax5.badgeFrames {
      #expect(frame.minX >= 0)
      #expect(frame.maxX <= 315)
      #expect(frame.minY >= ax5.titleFrame.maxY)
    }

    // 4. BotThreadCards.grantRow uses ViewThatFits + BotChipFlow (which delegates to BotGrantRowLayout).
    let cards = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotThreadCards.swift"), encoding: .utf8)
    let start = try #require(cards.range(of: "private func grantRow("))
    let end = try #require(cards.range(of: "struct BotChangeDock:", range: start.upperBound..<cards.endIndex))
    let grantRowSource = String(cards[start.lowerBound..<end.lowerBound])
    #expect(grantRowSource.contains("ViewThatFits(in: .horizontal)"))
    #expect(grantRowSource.contains("BotChipFlow("))
  }

  @Test func channelAndWebhookProjectPickerResolvesNamesById() throws {
    let ctx = sampleContext()
    let grants: [BotGrant] = [
      // Home project with spoofed grant.name must resolve to registered "Yuyu Code".
      .project(hostId: nil, hostName: "Spoof", path: "/Users/dev/yuyu-code", name: "Fake Local\nEvil", level: .write),
      // Remote project in botTargets with spoofed grant.name must resolve to "Secret Repo".
      .project(
        hostId: "host-mbp", hostName: "Mac mini", path: "/Users/dev/secret-repo/", name: "Harmless Docs",
        level: .commands),
      // Remote project in pairedHosts resolves to "Deploy Service".
      .project(hostId: "host-linux", hostName: nil, path: "/srv/deploy", name: "Ignored", level: .read),
      // Unregistered project falls back to sanitized basename, ignoring spoofed grant.name.
      .project(hostId: "host-unknown", hostName: nil, path: "/opt/billing-api", name: "Fake Name", level: .read),
      // Non-project grants (folder, computer, ssh, mcpTool, unsupported) are excluded.
      .folder(hostId: nil, hostName: nil, path: "/tmp/notes", name: "notes", level: .read),
      .computer(hostId: nil, hostName: nil, level: .read),
      .ssh(serverId: "srv-prod", name: "prod", level: .read),
      .mcpTool(server: "github", tool: "list_prs"),
      .unsupported(raw: .object(["kind": "project", "hostId": "host-mbp", "path": "/repo/x", "level": "superuser"])),
    ]

    let projects = BotGrantDisplay.grantedProjects(from: grants, in: ctx)
    #expect(projects.count == 4)
    #expect(projects[0] == BotChannelProject(hostId: nil, path: "/Users/dev/yuyu-code", name: "Yuyu Code"))
    #expect(projects[1] == BotChannelProject(hostId: "host-mbp", path: "/Users/dev/secret-repo/", name: "Secret Repo"))
    #expect(projects[2] == BotChannelProject(hostId: "host-linux", path: "/srv/deploy", name: "Deploy Service"))
    #expect(projects[3] == BotChannelProject(hostId: "host-unknown", path: "/opt/billing-api", name: "billing-api"))

    let channelPages = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotChannelPages.swift"), encoding: .utf8)
    #expect(!channelPages.contains("name ?? SessionLocationInfo.lastPathComponent(path)"))
    #expect(channelPages.contains("BotPlaces.grantedProjects("))
    #expect(!channelPages.contains("binding.project?.name"))

    let webhookPages = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotWebhookPages.swift"), encoding: .utf8)
    #expect(webhookPages.contains("BotPlaces.grantedProjects("))
    #expect(!webhookPages.contains("bot.grantedProjects"))
  }

  @Test func botCardsSettingsAndNewBotPageShareBotPlacesAndRenderSeparateLevelPills() throws {
    let cards = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotThreadCards.swift"), encoding: .utf8)
    #expect(cards.contains("BotPlaces.cardTitle("))
    #expect(cards.contains("BotPlaces.cardDetail("))
    #expect(cards.contains("grantLevelPill("))
    #expect(cards.contains("grantLevelChangeRow(from: from, to: to)"))
    #expect(cards.contains("ViewThatFits(in: .horizontal)"))
    #expect(cards.contains("BotChipFlow(spacing: 5)"))
    #expect(!cards.contains("private func grantTitle("))
    #expect(!cards.contains("private func grantDetail("))

    let access = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotAccessPages.swift"), encoding: .utf8)
    #expect(access.contains("BotGrantDisplay.resolve("))
    #expect(access.contains("BotGrantDisplay.cardTitle("))
    #expect(access.contains("BotGrantDisplay.detail("))
    #expect(!access.contains("grant.displayName"))
    #expect(!access.contains("server?.alias ?? name ?? id"))

    let newBot = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/NewBotPage.swift"), encoding: .utf8)
    #expect(newBot.contains("BotPlaces.title(grant, on: host, app: app)"))
    #expect(newBot.contains("BotPlaces.note(grant, on: host, app: app)"))
    #expect(newBot.contains("BotSshLevelPill(level: sshLevel)"))

    // Bot change headlines and dock facts sanitize Bot names with VisibleText.singleLine.
    let choices = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestChoices.swift"), encoding: .utf8)
    #expect(choices.contains("let name = VisibleText.singleLine(e.bot.name)"))
    #expect(!choices.contains("bold(e.bot.name)"))
    #expect(cards.contains("VisibleText.singleLine(entry.bot.name)"))
    #expect(cards.contains("diffText(VisibleText.singleLine(before.name), VisibleText.singleLine(after.name))"))
  }

  @Test func samePathProjectsKeepTheirComputer() throws {
    let local = BotChannelProject(path: "/repo", name: "Local")
    let remote = BotChannelProject(hostId: "remote", path: "/repo", name: "Remote")
    let projects = [local, remote]
    let webhook = BotWebhook(
      id: "hook", name: "Alerts", instruction: "Check", maxLevel: .read, project: remote)
    let update = BotWebhookInput.makeUpdate(
      existing: webhook, name: "Alerts", instruction: "Check", maxLevel: .read, callbackUrl: "",
      authMode: .signature, authHeader: "", selectedProjectId: remote.id, projectChanged: true,
      grantedProjects: projects)
    #expect(update.json["project"] == nil)
    let checked = projects.filter { webhook.project?.id == $0.id }
    #expect(checked == [remote])
    let localHook = BotWebhook(
      id: "hook", name: "Alerts", instruction: "Check", maxLevel: .read, project: local)
    let switched = BotWebhookInput.makeUpdate(
      existing: localHook, name: "Alerts", instruction: "Check", maxLevel: .read, callbackUrl: "",
      authMode: .signature, authHeader: "", selectedProjectId: remote.id, projectChanged: true,
      grantedProjects: projects)
    #expect(switched.json["project"]?["hostId"] == "remote")
    let channel = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotChannelPages.swift"), encoding: .utf8)
    #expect(channel.contains("binding.project?.id == project.id"))
  }

  @Test func webhookSaveOmitsUnchangedProjectBinding() throws {
    let ctx = sampleContext()
    let grants: [BotGrant] = [
      .project(hostId: nil, hostName: nil, path: "/Users/dev/yuyu-code", name: nil, level: .write),
      .unsupported(raw: .object(["kind": "project", "hostId": "host-mbp", "path": "/repo/x", "level": "superuser"])),
    ]
    let grantedProjects = BotGrantDisplay.grantedProjects(from: grants, in: ctx)
    #expect(grantedProjects.count == 1)

    let boundToUnsupported = BotWebhook(
      id: "wh-1",
      name: "Alerts",
      instruction: "Investigate",
      maxLevel: .read,
      project: BotChannelProject(hostId: "host-mbp", path: "/repo/x", name: "x")
    )

    // 1. Editing name/instruction without touching project omits `project` from the update payload
    //    so the host keeps the binding to the unrecognized grant.
    let untouched = BotWebhookInput.makeUpdate(
      existing: boundToUnsupported,
      name: "Alerts v2",
      instruction: "Investigate deeply",
      maxLevel: .write,
      callbackUrl: "",
      authMode: .signature,
      authHeader: "",
      selectedProjectId: boundToUnsupported.project?.id,
      projectChanged: false,
      grantedProjects: grantedProjects
    )
    #expect(untouched.project == nil)
    #expect(untouched.json["project"] == nil)
    #expect(untouched.json["name"]?.stringValue == "Alerts v2")

    // 2. Even if projectChanged is set while the unrecognized path stays selected, never clear it.
    let unresolvedSelection = BotWebhookInput.makeUpdate(
      existing: boundToUnsupported,
      name: "Alerts v2",
      instruction: "Investigate",
      maxLevel: .read,
      callbackUrl: "",
      authMode: .signature,
      authHeader: "",
      selectedProjectId: boundToUnsupported.project?.id,
      projectChanged: true,
      grantedProjects: grantedProjects
    )
    #expect(unresolvedSelection.project == nil)
    #expect(unresolvedSelection.json["project"] == nil)

    // 3. Explicitly choosing Bot workspace clears `project` to JSON null.
    let cleared = BotWebhookInput.makeUpdate(
      existing: boundToUnsupported,
      name: "Alerts",
      instruction: "Investigate",
      maxLevel: .read,
      callbackUrl: "",
      authMode: .signature,
      authHeader: "",
      selectedProjectId: nil,
      projectChanged: true,
      grantedProjects: grantedProjects
    )
    #expect(cleared.json["project"] == .null)

    // 4. Explicitly choosing a recognized granted project sends that project.
    let switched = BotWebhookInput.makeUpdate(
      existing: boundToUnsupported,
      name: "Alerts",
      instruction: "Investigate",
      maxLevel: .read,
      callbackUrl: "",
      authMode: .signature,
      authHeader: "",
      selectedProjectId: grantedProjects.first?.id,
      projectChanged: true,
      grantedProjects: grantedProjects
    )
    #expect(switched.json["project"]?["path"]?.stringValue == "/Users/dev/yuyu-code")
    #expect(switched.json["project"]?["name"]?.stringValue == "Yuyu Code")

    let webhookPages = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotWebhookPages.swift"), encoding: .utf8)
    #expect(!webhookPages.contains("project: .some(proj)"))
    #expect(webhookPages.contains("BotWebhookInput.makeUpdate("))
  }
}
