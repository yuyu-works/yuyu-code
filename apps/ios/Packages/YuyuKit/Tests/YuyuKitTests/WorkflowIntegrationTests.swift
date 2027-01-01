import Foundation
import Testing

@testable import YuyuKit

@Suite struct WorkflowIntegrationTests {
  private func appSource(_ path: String) throws -> String {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    return try String(contentsOf: root.appending(path: "YuyuCode/" + path), encoding: .utf8)
  }

  @Test func brokenWorkflowOpensForDiagnosisWithoutApprovalOrRun() throws {
    let raw: JSONValue = [
      "id": "draft", "name": "Draft", "source": "user", "approval": "approved", "hash": "copy", "problems": [],
    ]
    let row = WorkflowListRow(index: 0, raw: raw, duplicates: [])
    let entry = try #require(row.entry)
    #expect(entry.workflow == nil)
    #expect(!entry.usable)
    #expect(WorkflowListRow(index: 1, raw: raw, duplicates: ["draft"]).entry == nil)

    let library = try appSource("Workflows/WorkflowsPage.swift")
    let start = try #require(library.range(of: "if let entry = row.entry {"))
    let link = library[start.upperBound...].components(separatedBy: "} else {")[0]
    #expect(link.contains("NavigationLink {"))
    #expect(link.contains("WorkflowPage(host: host, workflowId: entry.id)"))
    #expect(!link.contains(".disabled(entry.workflow == nil)"))

    let page = try appSource("Marketplace/WorkflowPage.swift")
    #expect(page.contains("if !entry.problems.isEmpty { problems(entry) }"))
    #expect(page.contains("if entry.awaitsApproval && entry.workflow != nil { approval(entry) }"))
    #expect(page.contains("if let entry, entry.awaitsApproval, entry.workflow != nil {"))
    #expect(page.contains("else if let entry, entry.usable {"))
    #expect(page.contains("if !entry.awaitsApproval, entry.workflow != nil {"))
  }

  @Test func unreadableWorkflowExplainsMissingContentWhenThereIsNoDiagnostic() throws {
    let page = try appSource("Marketplace/WorkflowPage.swift")
    let retry = try #require(page.range(of: "if entry.workflow == nil, let error = library.error"))
    let body = page[retry.upperBound...].components(separatedBy: "if let workflow = entry.workflow")[0]
    let fallback = try #require(body.range(of: "else if entry.workflow == nil && entry.problems.isEmpty {"))
    #expect(body[fallback.upperBound...].contains("Text(\"This workflow couldn’t be read.\", tableName: \"Yuyu\")"))
  }

  @Test func workflowApprovalAndMenuShareRemovalConfirmation() throws {
    let page = try appSource("Marketplace/WorkflowPage.swift")
    for name in ["approvalBar", "menu"] {
      let start = try #require(page.range(of: "private func " + name + "("))
      let action = page[start.upperBound...].components(separatedBy: "private func ").first ?? ""
      #expect(action.contains("openRemoval(entry)"))
      #expect(action.contains("removalDisabled"))
      #expect(action.contains("canOfferRemoval(entry)"))
    }
    #expect(page.contains("guard !removalDisabled"))
    #expect(page.contains("WorkflowRemoval.canRemove(entry"))
    let hint = try #require(page.range(of: "lead(yuyuVersionText(\"Remove this workflow file on that computer.\"))"))
    let condition = page[..<hint.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n").last
    #expect(condition?.trimmingCharacters(in: .whitespaces) ==
      "if WorkflowRemoval.availability(entry, supportsBrokenRemoval: unsupportedRemovalHost != host.id) == .onComputer {")
    #expect(page.contains("if target.entry.workflow == nil"))
    #expect(page.contains("Only this damaged workflow file will be removed."))
    #expect(page.contains("Its file and its pins are removed."))
    #expect(page.contains("removing = WorkflowRemoval(hostID: host.id, entry: entry)"))
    #expect(!page.contains("removing = true"))
    #expect(page.contains("presenting: removing"))
    #expect(page.contains("target.confirm(on: host.client"))
  }

  @Test func failedRefreshWithRetainedBrokenRowCanRetry() async throws {
    // The event read succeeds after the receipt has already started a newer read.
    let library = try appSource("Workflows/WorkflowLibrary.swift")
    let load = try #require(library.range(of: "func load() async"))
    let body = library[load.upperBound...].components(separatedBy: "func keep(")[0]
    #expect(body.contains("requested == revision"))
    #expect(body.contains("guard current() else { return }"))
    #expect(body.contains("self.error = host.words(for: error)"))
    #expect(!body.contains("rows = []"))

    let row: JSONValue = [
      "id": "ship", "name": "Ship", "source": "user", "approval": "approved", "hash": "copy", "problems": [],
      "workflow": ["format": 2, "name": "Ship", "description": "", "locales": [:], "sendBackLimit": 3, "steps": []],
    ]
    let working = CallRecorder(["workflows.list": [row]])
    let lost = CallRecorder(errors: ["workflows.list": HostRequestError(code: "offline", message: "Lost reply")])
    let first = try await HostClient(channel: working).workflowRows()
    #expect(first.first?.entry?.id == "ship")
    await #expect(throws: HostRequestError.self) { try await HostClient(channel: lost).workflowRows() }

    let page = try appSource("Marketplace/WorkflowPage.swift")
    let retry = try #require(page.range(of: "if entry.workflow == nil, let error = library.error"))
    let action = page[retry.upperBound...].components(separatedBy: "if let workflow =")[0]
    #expect(action.contains("await library.load()"))
    #expect(!action.contains("remove("))
    let retried = try await HostClient(channel: working).workflowRows()
    #expect(retried.first?.entry?.workflow?.name == "Ship")
    #expect(working.requests.map(\.method) == ["workflows.list", "workflows.list"])
  }

  @Test func sidebarRefreshCachesOnlyTheCurrentRoute() throws {
    var connection = HostConnectionRecovery()
    connection.channelStateChanged(.connected, resuming: false)
    let before = connection.pinRevision
    connection.resetSidebarPins()
    let current = connection.pinRevision
    let accepted = connection.recordSidebarPins(true, revision: current)
    let stale = connection.recordSidebarPins(false, revision: before)
    #expect(accepted)
    #expect(!stale)
    #expect(connection.supportsSidebarPins)
    let host = try appSource("App/HostModel.swift")
    let refresh = try #require(host.range(of: "private func refreshSidebarPins()"))
    let body = host[refresh.upperBound...].prefix(600)
    #expect(body.contains("if connectionRecovery.recordSidebarPins(value.supportsSidebarPins, revision: revision)"))
    #expect(body.contains("cache.load(noProject: value)"))
  }

  @Test func quietWelcomeWhileScreensReopenStillReadsBotPermissions() async throws {
    var recovery = HostConnectionRecovery()
    let reload = recovery.channelStateChanged(.connected, resuming: false)
    let generation = try #require(reload)
    var cache = HostCache()
    let first = HostClient(
      channel: CallRecorder(
        ["bots.list": ["bots": [], "order": ["before"]]],
        errors: ["tasks.list": HostRequestError(code: "internal", message: "Unavailable")]))
    cache.listAsked(.bots, reset: false)
    let work = await first.work()
    cache.load(bots: try work.bots.get())
    #expect(work.gaps == [.tasks: .whole])
    recovery.reloadFailed(generation: generation)

    // readLists has finished, but startReload is still waiting for reopenScreens.
    #expect(recovery.needsReload)
    cache.botListWelcome()
    cache.botListWelcome()
    #expect(cache.botListReadDue)
    let host = try appSource("App/HostModel.swift")
    let screens = try #require(host.range(of: "await screensBack"))
    let end = try #require(host[screens.upperBound...].range(of: "private func readLists("))
    let finish = host[screens.upperBound..<end.lowerBound]
    let idle = try #require(finish.range(of: "self.readingLists = false"))
    #expect(finish[idle.upperBound...].contains("self.refreshBotsAfterWelcome()"))
    #expect(host.contains("cache.botListWelcome()"))
    #expect(host.contains("guard !readingLists, cache.botListReadDue"))
    let newChannel = CallRecorder(["bots.list": ["bots": [], "order": ["after"]]])
    if cache.botListReadDue {
      cache.listAsked(.bots, reset: false)
      cache.load(bots: try await HostClient(channel: newChannel).bots())
    }
    #expect(newChannel.requests.map(\.method) == ["bots.list"])
    #expect(cache.botOrder == ["after"])
    #expect(!cache.botListReadDue)

    // A read by the reload itself consumes the welcome. Failure leaves Retry in charge.
    cache.botListWelcome()
    let epoch = cache.listAsked(.bots, reset: false)
    #expect(!cache.botListReadDue)
    let failed = HostClient(
      channel: CallRecorder(errors: [
        "bots.list": HostRequestError(code: "internal", message: "Unavailable")
      ]))
    await #expect(throws: HostRequestError.self) { try await failed.bots() }
    cache.listFailed(.bots, epoch: epoch)
    #expect(!cache.botListReadDue)
    let refresh = try #require(host.range(of: "func refreshBots() async"))
    #expect(host[refresh.upperBound...].prefix(1400).contains("botListFailed = true"))
    let retry = cache.listAsked(.bots, reset: false)
    #expect(retry != epoch)
    cache.load(bots: try await HostClient(channel: newChannel).bots())
    #expect(!cache.isPendingList(.bots, epoch: retry))
    let header = try appSource("Bots/BotChatHeader.swift")
    #expect(header.contains("if host.botListFailed && !retrying"))
    #expect(header.contains("await host.refreshBots()"))
    let empty = try appSource("Bots/BotChatView.swift")
    #expect(empty.contains("if host.state.isConnected && !host.botsLoadedLive {"))
    #expect(empty.contains("BotPermissionSyncNotice(host: host)"))
    #expect(empty.contains("!preparingFirst && host.botsLoadedLive"))
  }

  @Test func quietWelcomeReplacesOnlyTheOutdatedListReplies() async throws {
    let before = CallRecorder([
      "sessions.list": [], "projects.list": [], "agents.list": [], "agents.options": [],
      "tasks.list": [], "bots.list": ["bots": [], "order": ["before"]],
    ])
    let first = HostClient(channel: before)
    var lists = await first.lists(since: nil)
    var work = await first.work()
    let current = CallRecorder([
      "agents.list": [["id": "codex", "name": "Codex", "state": "available", "limits": []]],
      "bots.list": ["bots": [], "order": ["after"]],
    ])
    let client = HostClient(channel: current)
    lists.agents = await client.agentListResult()
    work.bots = await client.botListResult()
    #expect(current.requests.map { $0.method } == ["agents.list", "bots.list"])
    var cache = HostCache()
    cache.load(lists)
    let bots = try work.bots.get()
    cache.load(bots: bots)
    #expect(cache.agents.map(\.id) == ["codex"])
    #expect(cache.botOrder == ["after"])
    #expect(bots.hasSnapshot)
    #expect(lists.gaps.isEmpty && work.gaps.isEmpty)

    // A real failure remains retryable. A host without Bots has no live snapshot to reconcile.
    let unavailable = CallRecorder(
      errors: [
        "agents.list": HostRequestError(code: "internal", message: ""),
        "bots.list": HostRequestError(code: "unknown_method", message: ""),
      ])
    let failed = HostClient(channel: unavailable)
    lists.agents = await failed.agentListResult()
    work.bots = await failed.botListResult()
    #expect(lists.gaps == [.agents: .whole])
    #expect(work.gaps.isEmpty)
    let fallback = try work.bots.get()
    #expect(!fallback.hasSnapshot)

    let host = try appSource("App/HostModel.swift")
    let reload = try #require(host.range(of: "private func readLists("))
    let body = host[reload.upperBound...]
    for (connection, field, read, publish) in [
      ("accountConnection", "lists.agents", "agentListResult", "note(lists.gaps"),
      ("botsConnection", "work.bots", "botListResult", "note(work.gaps"),
    ] {
      let end = try #require(body.range(of: publish))
      let batch = body[..<end.lowerBound]
      let retry = try #require(batch.range(of: "while \(connection) != welcomeGeneration"))
      #expect(batch[retry.upperBound...].contains("\(field) = await client.\(read)()"))
    }
  }

  @Test func carriedDocumentAndShareSurviveReopeningTheSameDraft() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil)
    let share = UUID()
    let link = ArtifactLink.prefix + "report"
    let document = SessionDraft.Surface(token: link, ref: .link(uri: link, name: "Report"))
    let draft = SessionDraft(text: "Shared text\n\nReview", surfaces: [document], appliedShares: [share])
    store.saveNewSession(draft, on: "desk")
    store.flushNow()
    let cold = DraftStore(folder: folder, inbox: nil)
    let saved = try #require(cold.newSessionDraft())
    #expect(saved.hostId == "desk")
    #expect(saved.draft.text == draft.text)
    #expect(saved.draft.appliedShares == [share])
    #expect(saved.draft.surfaces == [document])
    #expect(!cold.canReceiveNewSessionDraft())
    let composer = try appSource("NewSession/NewSessionView.swift")
    #expect(composer.contains("let surfaces = drafts?.saved.surfaces"))
    #expect(composer.contains("surfaces: surfaces"))
    #expect(composer.contains("restored.restore(saved.draft)"))
    #expect(composer.contains("appliedShares: Array(appliedShares)"))
    #expect(composer.contains("place.id == target.hostId"))
    #expect(composer.contains("drafts?.attachDocument(document.id, title: document.title)"))
  }

  @Test func workflowAnswersPauseOnMovementAndReportFailures() throws {
    #expect(!AnswerPause.stands(["review", "confirm"], ["confirm", "review"]) { _ in false })
    let screen = try appSource("Tasks/TaskScreen.swift")
    #expect(screen.contains(".modifier(holdsAnswers(view, !chart || docked ? needs : []))"))
    #expect(screen.contains("place: AnswersPlace("))
    #expect(screen.contains("Text(model.actionError ?? \"\")"))
    let model = try appSource("Tasks/TaskModel.swift")
    #expect(model.contains("case .failed(let words):"))
    #expect(model.contains("actionError = words"))
    let suggestion = try appSource("Workflows/SuggestionCard.swift")
    #expect(suggestion.contains("try await cards.answer("))
    #expect(suggestion.contains("self.error = error.localizedDescription"))
  }

  @Test func deliveredFilesOpenFromTheRoundWorkflowAndConversation() throws {
    let json = #"{"kind":"file","title":"Report","path":"/sample/review.txt"}"#
    let output = try JSONDecoder().decode(TaskDeliveryEntry.Deliverable.self, from: Data(json.utf8))
    #expect(output == .file(title: "Report", detail: nil, path: "/sample/review.txt"))
    let rows = try appSource("Workflows/WorkflowCardParts.swift")
    #expect(rows.contains("target: .file(File(id: path))"))
    for path in ["Tasks/TaskAnswers.swift", "Tasks/TaskScreen.swift", "Workflows/WorkflowReturnCard.swift"] {
      let source = try appSource(path)
      #expect(source.contains(".file(let file)"))
      #expect(source.contains("openedFile = file"))
      #expect(source.contains("DeliveredFileSheet(host: host, path: $0.id)"))
    }
  }
}
