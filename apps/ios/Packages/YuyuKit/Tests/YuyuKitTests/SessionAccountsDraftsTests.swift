import Foundation
import Testing

@testable import YuyuKit

@Suite struct SessionAccountsDraftsTests {
  private func makeAgent(
    id: String,
    name: String,
    harnessId: String? = nil,
    harnessName: String? = nil
  ) throws -> AgentStatus {
    var obj: JSONObject = [
      "id": .string(id),
      "name": .string(name),
      "state": .string("ready"),
      "limits": .array([]),
    ]
    if let harnessId { obj["harnessId"] = .string(harnessId) }
    if let harnessName { obj["harnessName"] = .string(harnessName) }
    return try JSONValue.object(obj).decode()
  }

  // MARK: - #1140 Canonical Harness Naming

  @Test func harnessNameUsesCanonicalHarnessInsteadOfRenamedDefaultAgent() throws {
    let agents = [
      try makeAgent(
        id: "claude-code",
        name: "Claude Code (Home)",
        harnessId: "claude-code",
        harnessName: "Claude Code"
      ),
      try makeAgent(
        id: "claude-code~work",
        name: "Claude Code (Work)",
        harnessId: "claude-code",
        harnessName: "Claude Code"
      ),
      try makeAgent(
        id: "codex",
        name: "Sub Account",
        harnessId: "codex",
        harnessName: "Codex"
      ),
      try makeAgent(
        id: "codex~main",
        name: "Main Account",
        harnessId: "codex",
        harnessName: "Codex"
      ),
      try makeAgent(
        id: "muse",
        name: "Local Muse",
        harnessId: "muse",
        harnessName: "Muse Harness"
      ),
    ]
    let fallback: (String?) -> String = { id in
      guard let id else { return "the agent" }
      if id == "external~muse-0123" { return "External Muse Bot" }
      return agents.first(where: { $0.id == id })?.name ?? "the agent"
    }

    #expect(
      AgentHarnessNaming.resolve(agentId: "claude-code~work", agents: agents, fallbackAgentName: fallback)
        == "Claude Code"
    )
    #expect(
      AgentHarnessNaming.resolve(agentId: "claude-code", agents: agents, fallbackAgentName: fallback)
        == "Claude Code"
    )
    // Historical session whose secondary account was removed still resolves via harness sibling.
    #expect(
      AgentHarnessNaming.resolve(agentId: "claude-code~deleted", agents: agents, fallbackAgentName: fallback)
        == "Claude Code"
    )
    #expect(
      AgentHarnessNaming.resolve(agentId: "codex~main", agents: agents, fallbackAgentName: fallback)
        == "Codex"
    )
    #expect(
      AgentHarnessNaming.resolve(agentId: "external~muse-0123", agents: agents, fallbackAgentName: fallback)
        == "External Muse Bot"
    )
    #expect(
      AgentHarnessNaming.resolve(agentId: nil, agents: agents, fallbackAgentName: fallback)
        == "the agent"
    )
  }

  @Test func harnessNameFallsBackGracefullyForLegacyHostsWithoutHarnessName() throws {
    let legacyAgents = [
      try makeAgent(id: "claude-code", name: "Claude Code", harnessId: nil, harnessName: nil),
      try makeAgent(id: "claude-code~work", name: "Work", harnessId: nil, harnessName: "   "),
    ]
    let fallback: (String?) -> String = { id in
      guard let id else { return "the agent" }
      return legacyAgents.first(where: { $0.id == id })?.name ?? "the agent"
    }

    #expect(
      AgentHarnessNaming.resolve(agentId: "claude-code~work", agents: legacyAgents, fallbackAgentName: fallback)
        == "Claude Code"
    )
    #expect(
      AgentHarnessNaming.resolve(agentId: "unknown~1", agents: legacyAgents, fallbackAgentName: fallback)
        == "the agent"
    )
  }

  // MARK: - #1112 Model Picker Initial Account Selection

  @Test func agentPanelSelectionSeedsExactActiveCodexAccountWhenNotSwitching() {
    let candidates = [
      AgentPanelSelection.Candidate(id: "codex", requiresOfficialSignIn: false),
      AgentPanelSelection.Candidate(id: "codex~main", requiresOfficialSignIn: false),
      AgentPanelSelection.Candidate(id: "claude-code", requiresOfficialSignIn: false),
    ]

    // Normal model picker open must always highlight the session's active Codex instance.
    #expect(
      AgentPanelSelection.initialAgentId(
        activeAgentId: "codex~main",
        startsOnOthers: false,
        candidates: candidates
      ) == "codex~main"
    )
    #expect(
      AgentPanelSelection.initialAgentId(
        activeAgentId: "codex",
        startsOnOthers: false,
        candidates: candidates
      ) == "codex"
    )

    // Explicit Switch agent opens on another signed-in account, skipping signed-out accounts.
    #expect(
      AgentPanelSelection.initialAgentId(
        activeAgentId: "codex~main",
        startsOnOthers: true,
        candidates: [
          AgentPanelSelection.Candidate(id: "codex", requiresOfficialSignIn: true),
          AgentPanelSelection.Candidate(id: "codex~main", requiresOfficialSignIn: false),
          AgentPanelSelection.Candidate(id: "claude-code", requiresOfficialSignIn: false),
        ]
      ) == "claude-code"
    )
    // Falls back to active agent when no other signed-in candidate exists.
    #expect(
      AgentPanelSelection.initialAgentId(
        activeAgentId: "codex~main",
        startsOnOthers: true,
        candidates: [AgentPanelSelection.Candidate(id: "codex~main", requiresOfficialSignIn: false)]
      ) == "codex~main"
    )
  }

  @Test func activeSessionAgentIdPrefersLiveSummaryOverStaleCachedThread() {
    #expect(
      AgentPanelSelection.activeSessionAgentId(
        sessionAgentId: "codex",
        summaryAgentId: "codex~main",
        isConnected: true,
        isCachedThread: true
      ) == "codex~main"
    )
    // Once the live thread is loaded, `session.agentId` is authoritative.
    #expect(
      AgentPanelSelection.activeSessionAgentId(
        sessionAgentId: "codex~main",
        summaryAgentId: "codex",
        isConnected: true,
        isCachedThread: false
      ) == "codex~main"
    )
    // Offline cached views keep the thread's own agent id.
    #expect(
      AgentPanelSelection.activeSessionAgentId(
        sessionAgentId: "codex",
        summaryAgentId: "codex~main",
        isConnected: false,
        isCachedThread: true
      ) == "codex"
    )
  }

  // MARK: - #1077 Staged Switch Routing While Waiting in Background

  @Test func stagedSwitchIsHeldWhileWaitingBackgroundAndNeverLeaksToOldQueue() {
    #expect(ComposerStagedSwitchRouting.isTurnBusy(isActivelyRunning: false, isWaitingBackground: true))
    #expect(ComposerStagedSwitchRouting.isTurnBusy(isActivelyRunning: true, isWaitingBackground: false))
    #expect(!ComposerStagedSwitchRouting.isTurnBusy(isActivelyRunning: false, isWaitingBackground: false))

    // Waiting in background with a staged switch must hold the message for the new agent
    // instead of falling through to the old agent's queue.
    #expect(
      ComposerStagedSwitchRouting.shouldHoldSend(
        isConnected: true,
        hasHeldMessages: false,
        hasStagedSwitch: true,
        isActivelyRunning: false,
        isWaitingBackground: true
      )
    )
    #expect(
      !ComposerStagedSwitchRouting.shouldSwitchImmediately(
        isConnected: true,
        hasHeldMessages: false,
        hasStagedSwitch: true,
        isActivelyRunning: false,
        isWaitingBackground: true
      )
    )

    // Active running with a staged switch also holds for the new agent.
    #expect(
      ComposerStagedSwitchRouting.shouldHoldSend(
        isConnected: true,
        hasHeldMessages: false,
        hasStagedSwitch: true,
        isActivelyRunning: true,
        isWaitingBackground: false
      )
    )

    // Without a staged switch, waitingBackground still goes straight through online queue routing.
    #expect(
      !ComposerStagedSwitchRouting.shouldHoldSend(
        isConnected: true,
        hasHeldMessages: false,
        hasStagedSwitch: false,
        isActivelyRunning: false,
        isWaitingBackground: true
      )
    )

    // Once idle and connected with no prior held messages, a staged switch dispatches immediately.
    #expect(
      !ComposerStagedSwitchRouting.shouldHoldSend(
        isConnected: true,
        hasHeldMessages: false,
        hasStagedSwitch: true,
        isActivelyRunning: false,
        isWaitingBackground: false
      )
    )
    #expect(
      ComposerStagedSwitchRouting.shouldSwitchImmediately(
        isConnected: true,
        hasHeldMessages: false,
        hasStagedSwitch: true,
        isActivelyRunning: false,
        isWaitingBackground: false
      )
    )
  }

  // MARK: - #1071 New Session Draft Preservation During In-Flight Send

  @Test func botDraftKeepsFirstStartAcrossRestartAndAnUnansweredSend() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let target = BotFirstMessageTarget(hostId: "host", botId: "bot", chatId: "main")
    let pick: JSONValue = [
      "agentId": "codex", "model": "custom", "effort": "high", "mode": "read-only", "modeOptionId": "access",
    ]
    let json: JSONValue = ["text": "Review", "items": [], "surfaces": [], "firstStart": pick]
    let draft = try json.decode(as: SessionDraft.self)
    let store = DraftStore(folder: folder)
    #expect(store.saveFirstDraft(draft, for: target, replacing: SessionDraft(text: "")))
    store.flushNow()
    let cold = DraftStore(folder: folder)
    let restored = try #require(cold.draft(target.draftKey, on: target.hostId))
    #expect(try JSONValue(encoding: restored)["firstStart"] == pick)

    let start = try pick.decode(as: BotChatStart.self)
    let send = PendingSend(scope: target.botId, message: restored.message, options: PendingSend.fingerprint(start))
    let waiting = restored.sendingFirst(send)
    #expect(cold.saveFirstDraft(waiting, for: target, replacing: restored))
    cold.flushNow()
    let reopened = DraftStore(folder: folder)
    let saved = try #require(reopened.draft(target.draftKey, on: target.hostId))
    #expect(saved.pending == send.awaitingReply)
    let original = try #require(saved.firstMessage)
    #expect(try JSONValue(encoding: original)["firstStart"] == pick)
    let rejected = try #require(reopened.finishFirstSend(send, for: target, rejected: true))
    #expect(try JSONValue(encoding: rejected)["firstStart"] == pick)
    reopened.flushNow()
  }

  @Test func aLaterBotDraftKeepsItsOwnSelectionWhileTheFirstSendWaits() throws {
    let first = SessionDraft(text: "Review", firstStart: .init(agentId: "codex", model: "custom"))
    let send = PendingSend(
      scope: "bot", message: first.message, options: PendingSend.fingerprint(first.firstStart?.chatStart))
    var next = SessionDraft(text: "", firstStart: .init(agentId: "other"))
    #expect(next.isEmpty)
    next.text = "Another question"
    let waiting = first.sendingFirst(send).editingFirst(next)
    let restored = try JSONValue(encoding: waiting).decode(as: SessionDraft.self)
    #expect(restored.firstMessage == first)
    #expect(restored.firstStart == next.firstStart)
  }

  @Test func missingOrDamagedFirstStartKeepsTheDraftAndItsUnansweredMessage() throws {
    let item = SessionDraft.Item(attachment: .init(id: "photo", type: "image", name: "photo.png"))
    let draft = SessionDraft(text: "Review", items: [item])
    let send = PendingSend(scope: "bot", message: draft.message, options: "")
    let waiting = draft.sendingFirst(send).editingFirst(draft)
    var json = try #require(try JSONValue(encoding: waiting).objectValue)
    #expect(try JSONValue.object(json).decode(as: SessionDraft.self) == waiting)
    var sends = try #require(try json["firstSends"]?.decode(as: [JSONObject].self))
    json["firstStart"] = ["agentId": "codex", "model": 42]
    sends[0]["firstStart"] = ["agentId": "codex", "modeOptionId": false]
    json["firstSends"] = .array(sends.map(JSONValue.object))
    let restored = try JSONValue.object(json).decode(as: SessionDraft.self)
    #expect(restored == waiting)
    #expect(restored.firstMessage == draft)
  }

  @Test func newSessionDraftSnapshotPreservesTypingAndRestoresFailedSendsWithCaretDelta() {
    // The submitted prompt stays in the box, so only the exact submitted content may be cleared.
    #expect(NewSessionDraftSnapshot.matches(submittedPrompt: "", currentPrompt: "", attachmentsChanged: false))
    #expect(!NewSessionDraftSnapshot.matches(submittedPrompt: "", currentPrompt: "B", attachmentsChanged: false))
    #expect(!NewSessionDraftSnapshot.matches(submittedPrompt: "", currentPrompt: "", attachmentsChanged: true))
    #expect(NewSessionDraftSnapshot.matches(submittedPrompt: "A", currentPrompt: "A", attachmentsChanged: false))
    #expect(!NewSessionDraftSnapshot.matches(submittedPrompt: "A", currentPrompt: "A\nB", attachmentsChanged: false))
    #expect(!NewSessionDraftSnapshot.matches(submittedPrompt: "A", currentPrompt: "", attachmentsChanged: false))
    #expect(!NewSessionDraftSnapshot.matches(submittedPrompt: "A", currentPrompt: "A", attachmentsChanged: true))

    // A message already taken out of the box returns ahead of later text on failure.
    let merged = SessionDraft.text("A", aheadOf: "B")
    #expect(merged == "A\nB")
    #expect(merged.utf16.count - "B".utf16.count == 2)

    let emojiMerged = SessionDraft.text("🚀", aheadOf: "next")
    #expect(emojiMerged == "🚀\nnext")
    #expect(emojiMerged.utf16.count - "next".utf16.count == 3)

    let emptyMerged = SessionDraft.text("First task", aheadOf: "")
    #expect(emptyMerged == "First task")
    #expect(emptyMerged.utf16.count == 10)
  }

  // MARK: - #1179 Same-Basename @ File Mentions

  @Test func disambiguatesSameBasenameFilesAndRemovesOnlyDeletedAttachment() {
    let peers = ["a/readme.md", "b/readme.md", "notes.md"]
    let firstId = UUID()
    let secondId = UUID()
    let uniqueId = UUID()

    let firstName = DraftMentionPlanner.insertName(
      path: "a/readme.md",
      folder: false,
      peerPaths: peers,
      existing: []
    )
    #expect(firstName == "a/readme.md")

    let firstExisting = DraftMentionPlanner.ExistingMention(
      id: firstId,
      projectPath: "/repo",
      path: "a/readme.md",
      token: "@" + firstName,
      name: DraftMentionPlanner.displayName(insertedName: firstName, folder: false),
      isFolder: false
    )

    let secondName = DraftMentionPlanner.insertName(
      path: "b/readme.md",
      folder: false,
      peerPaths: peers,
      existing: [firstExisting]
    )
    #expect(secondName == "b/readme.md")

    let uniqueName = DraftMentionPlanner.insertName(
      path: "notes.md",
      folder: false,
      peerPaths: peers,
      existing: [firstExisting]
    )
    #expect(uniqueName == "notes.md")

    let mentions = [
      (id: firstId, token: "@" + firstName),
      (id: secondId, token: "@" + secondName),
      (id: uniqueId, token: "@" + uniqueName),
    ]

    // Deleting the second mention removes only `b/readme.md`.
    let removedSecond = DraftMentionPlanner.idsToRemove(
      mentions: mentions,
      in: "Compare @a/readme.md with @notes.md"
    )
    #expect(removedSecond == [secondId])

    // Deleting the first mention removes only `a/readme.md`.
    let removedFirst = DraftMentionPlanner.idsToRemove(
      mentions: mentions,
      in: "Compare @b/readme.md with @notes.md"
    )
    #expect(removedFirst == [firstId])
  }

  @Test func disambiguatesRootVsNestedCaseInsensitiveAndFolderMentions() {
    let firstId = UUID()
    // First picked before peers loaded: got bare `@readme.md` for `a/readme.md`.
    let existingNested = DraftMentionPlanner.ExistingMention(
      id: firstId,
      projectPath: "/repo",
      path: "a/readme.md",
      token: "@readme.md",
      name: "readme.md",
      isFolder: false
    )

    // Picking `b/README.md` collides case-insensitively with existing `a/readme.md`.
    let second = DraftMentionPlanner.insertName(
      path: "b/README.md",
      folder: false,
      peerPaths: [],
      existing: [existingNested]
    )
    #expect(second == "b/README.md")

    // Picking root `readme.md` when `@readme.md` is already owned by `a/readme.md` gets `./readme.md`.
    let root = DraftMentionPlanner.insertName(
      path: "readme.md",
      folder: false,
      peerPaths: ["a/readme.md", "readme.md"],
      existing: [existingNested]
    )
    #expect(root == "./readme.md")

    // Folders with same basename disambiguate with trailing slash.
    let folderPeers = ["a/docs", "b/docs"]
    let folderA = DraftMentionPlanner.insertName(
      path: "a/docs",
      folder: true,
      peerPaths: folderPeers,
      existing: []
    )
    #expect(folderA == "a/docs/")
    #expect(DraftMentionPlanner.displayName(insertedName: folderA, folder: true) == "a/docs")
    #expect(DraftMentionPlanner.inferredPath(fromMention: "@a/docs/") == "a/docs")
    #expect(DraftMentionPlanner.inferredPath(fromMention: "@notes.md") == nil)
  }

  @Test func restoredMentionsOnlyReuseFilesFromTheSameProject() throws {
    let json = #"{"attachment":{"id":"a","type":"image","name":"icon.png","mimeType":"image/png","size":1},"mention":"@res/icon.png"}"#
    let decoder = JSONDecoder()
    var draft = try decoder.decode(SessionDraft.Item.self, from: Data(json.utf8))
    let old = DraftMentionPlanner.ExistingMention(
      id: UUID(), projectPath: draft.mentionProjectPath,
      path: DraftMentionPlanner.inferredPath(fromMention: draft.mention), token: draft.mention,
      name: draft.attachment.name, isFolder: false)
    draft.mentionProjectPath = "/first"
    draft.mentionPath = "res/icon.png"
    let saved = try decoder.decode(SessionDraft.Item.self, from: JSONEncoder().encode(draft))
    var first = old
    first.projectPath = saved.mentionProjectPath
    first.path = saved.mentionPath
    #expect(
      DraftMentionPlanner.matchingActiveMention(
        projectPath: "/first", path: "res/icon.png", folder: false, existing: [first])?.id == old.id)
    for other in [old, first] {
      let match = DraftMentionPlanner.matchingActiveMention(
        projectPath: "/second", path: "res/icon.png", folder: false, existing: [other])
      #expect(match == nil)
      let name = DraftMentionPlanner.insertName(path: "res/icon.png", folder: false, peerPaths: [], existing: [other])
      let tokens = [(id: old.id, token: "@res/icon.png"), (id: UUID(), token: "@" + name)]
      #expect(DraftMentionPlanner.idsToRemove(mentions: tokens, in: "@" + name) == [old.id])
    }
  }

  @Test func deduplicatesSameFileMentionAndPrunesLegacyDuplicateTokenByCount() {
    let id1 = UUID()
    let id2 = UUID()
    let existing = [
      DraftMentionPlanner.ExistingMention(
        id: id1,
        projectPath: "/repo",
        path: "a/readme.md",
        token: "@a/readme.md",
        name: "a/readme.md",
        isFolder: false
      )
    ]

    // Re-mentioning the exact same file reuses its existing attachment and token.
    let matched = DraftMentionPlanner.matchingActiveMention(
      projectPath: "/repo/",
      path: "./a/readme.md",
      folder: false,
      existing: existing
    )
    #expect(matched?.id == id1)
    #expect(matched?.insertedName == "a/readme.md")

    // Different directory does NOT match.
    let unmatched = DraftMentionPlanner.matchingActiveMention(
      projectPath: "/repo",
      path: "b/readme.md",
      folder: false,
      existing: existing
    )
    #expect(unmatched == nil)

    // Legacy restored draft with two attachments sharing `@readme.md`: deleting one reference
    // prunes the excess attachment instead of keeping both.
    let legacy = [(id: id1, token: "@readme.md"), (id: id2, token: "@readme.md")]
    #expect(DraftMentionPlanner.idsToRemove(mentions: legacy, in: "Check @readme.md and @readme.md").isEmpty)
    #expect(DraftMentionPlanner.idsToRemove(mentions: legacy, in: "Check @readme.md") == [id2])
    #expect(DraftMentionPlanner.idsToRemove(mentions: legacy, in: "No mention left") == [id1, id2])
  }
}
