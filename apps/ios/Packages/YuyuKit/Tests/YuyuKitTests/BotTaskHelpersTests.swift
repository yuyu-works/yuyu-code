import Foundation
import Testing

@testable import YuyuKit

@Suite struct BotTaskHelpersTests {
  private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
  }

  private func makeRequest(
    id: String,
    status: BotRequestStatus,
    createdAt: Double = 10_000,
    updatedAt: Double = 20_000,
    endedAt: Double? = nil,
    taskId: String? = nil,
    attempt: Int? = nil,
    supersededBy: String? = nil
  ) -> BotRequest {
    BotRequest(
      id: id,
      botId: "bot-1",
      title: "Task \(id)",
      status: status,
      createdAt: createdAt,
      updatedAt: updatedAt,
      endedAt: endedAt,
      taskId: taskId,
      attempt: attempt,
      supersededBy: supersededBy
    )
  }

  private func makeSummary(
    id: String,
    updatedAt: Double,
    lastTurnEndedAt: Double? = nil
  ) throws -> SessionSummary {
    var obj: JSONObject = [
      "id": .string(id),
      "agentId": "claude-code",
      "projectPath": "/work/app",
      "scratch": false,
      "title": .string("Chat \(id)"),
      "status": "ready",
      "attention": "none",
      "permissionCount": 0,
      "createdAt": 1_000,
      "updatedAt": .double(updatedAt),
      "parentId": .null,
      "origin": "bot_main",
      "description": .null,
      "missing": false,
    ]
    if let lastTurnEndedAt {
      obj["lastTurn"] = [
        "reason": "end_turn",
        "endedAt": .double(lastTurnEndedAt),
      ]
    }
    return try JSONValue.object(obj).decode()
  }

  // MARK: - #1181: Superseded failed attempt during retry

  @Test func weekRecordHidesSupersededFailedAttemptDuringRetryAndMatchesWeekCount() {
    let now = Date(timeIntervalSince1970: 1_700_000_000)
    let nowMs = now.timeIntervalSince1970 * 1000

    let delivered = makeRequest(
      id: "req-d",
      status: .delivered,
      createdAt: nowMs - 3_600_000,
      updatedAt: nowMs - 3_000_000,
      endedAt: nowMs - 3_000_000
    )
    let failedAttempt = makeRequest(
      id: "req-a",
      status: .failed,
      createdAt: nowMs - 2_000_000,
      updatedAt: nowMs - 1_500_000,
      endedAt: nowMs - 1_500_000,
      taskId: "task-t",
      attempt: 1,
      supersededBy: "req-b"
    )
    let runningRetry = makeRequest(
      id: "req-b",
      status: .running,
      createdAt: nowMs - 600_000,
      updatedAt: nowMs - 60_000,
      endedAt: nil,
      taskId: "task-t",
      attempt: 2,
      supersededBy: nil
    )

    let requests = [delivered, failedAttempt, runningRetry]
    let sections = BotTaskSections.build(from: requests, now: now, calendar: utc)
    let weekRows = BotRequest.workRecordRows(from: requests, withinLast7Days: true, now: now)

    #expect(sections.weekCount == 1)
    #expect(weekRows.map(\.id) == ["req-d"])
    #expect(weekRows.count == sections.weekCount)

    // Full work record also collapses the superseded attempt and shows the active retry instead.
    let allRows = BotRequest.workRecordRows(from: requests, withinLast7Days: false, now: now)
    #expect(allRows.map(\.id) == ["req-b", "req-d"])
  }

  @Test func weekRecordShowsLatestRetryOnceFinishedAndCollapsesSupersededChainWithoutTaskId() {
    let now = Date(timeIntervalSince1970: 1_700_000_000)
    let nowMs = now.timeIntervalSince1970 * 1000

    let failedAttempt = makeRequest(
      id: "req-a",
      status: .failed,
      createdAt: nowMs - 2_000_000,
      updatedAt: nowMs - 1_500_000,
      endedAt: nowMs - 1_500_000,
      taskId: nil,
      attempt: 1,
      supersededBy: "req-b"
    )
    let finishedRetry = makeRequest(
      id: "req-b",
      status: .delivered,
      createdAt: nowMs - 600_000,
      updatedAt: nowMs - 10_000,
      endedAt: nowMs - 10_000,
      taskId: nil,
      attempt: 2,
      supersededBy: nil
    )
    let oldDone = makeRequest(
      id: "req-old",
      status: .delivered,
      createdAt: nowMs - 10 * 24 * 3_600_000,
      updatedAt: nowMs - 9 * 24 * 3_600_000,
      endedAt: nowMs - 9 * 24 * 3_600_000
    )

    let requests = [failedAttempt, finishedRetry, oldDone]
    let sections = BotTaskSections.build(from: requests, now: now, calendar: utc)
    let weekRows = BotRequest.workRecordRows(from: requests, withinLast7Days: true, now: now)

    #expect(sections.weekCount == 1)
    #expect(weekRows.map(\.id) == ["req-b"])
  }

  // MARK: - #1141: Bot chat sorting merges SessionSummary activity timestamps

  @Test func botChatActivitySortingMergesSessionSummaryAndLastTurnTimestamps() throws {
    let olderChatFreshSession = BotChat(
      id: "chat-old",
      kind: .user,
      sessionId: "sess-old",
      title: "Older chat",
      updatedAt: 1_000
    )
    let newerChatStaleSession = BotChat(
      id: "chat-new",
      kind: .user,
      sessionId: "sess-new",
      title: "Newer chat",
      updatedAt: 5_000
    )
    let chatWithTurnEnd = BotChat(
      id: "chat-turn",
      kind: .user,
      sessionId: "sess-turn",
      title: "Turn finished",
      updatedAt: 2_000
    )
    let emptyChat = BotChat(
      id: "chat-empty",
      kind: .user,
      sessionId: nil,
      title: "Empty",
      updatedAt: 4_000
    )

    let summaries: [String: SessionSummary] = [
      "sess-old": try makeSummary(id: "sess-old", updatedAt: 9_000),
      "sess-new": try makeSummary(id: "sess-new", updatedAt: 3_000),
      "sess-turn": try makeSummary(id: "sess-turn", updatedAt: 7_000, lastTurnEndedAt: 12_000),
    ]

    #expect(olderChatFreshSession.activityTimestamp(summary: summaries["sess-old"]) == 9_000)
    #expect(newerChatStaleSession.activityTimestamp(summary: summaries["sess-new"]) == 5_000)
    #expect(chatWithTurnEnd.activityTimestamp(summary: summaries["sess-turn"]) == 12_000)
    #expect(emptyChat.activityTimestamp(summary: nil) == 4_000)

    let sorted = BotChat.sortedByActivity([olderChatFreshSession, newerChatStaleSession, chatWithTurnEnd, emptyChat]) {
      summaries[$0]
    }
    #expect(sorted.map(\.id) == ["chat-turn", "chat-old", "chat-new", "chat-empty"])
  }

  // MARK: - #1080: Webhook / channel project picker preserves target computer ID

  @Test func grantedProjectChoicesPreserveDistinctComputersSharingSamePath() {
    let grants: [BotGrant] = [
      .project(hostId: nil, hostName: "Mac Studio", path: "/work/app", name: "app", level: .commands),
      .project(hostId: "host-b", hostName: "MacBook Pro", path: "/work/app", name: "app", level: .commands),
      .project(hostId: "host-b", hostName: "MacBook Pro", path: "/work/api", name: "api", level: .read),
    ]

    let context = BotGrantDisplay.Context(
      homeHostId: "host-a", homeHostName: "Mac Studio",
      pairedHosts: [.init(id: "host-b", name: "MacBook Pro"), .init(id: "host-c", name: "Linux Box")])
    let projects = BotGrantDisplay.grantedProjects(from: grants, in: context)
    let choices = BotGrantedProjectChoice.choices(from: projects, in: context)
    #expect(choices.count == 3)
    #expect(choices[0].project == BotChannelProject(hostId: nil, path: "/work/app", name: "app"))
    #expect(choices[1].project == BotChannelProject(hostId: "host-b", path: "/work/app", name: "app"))
    #expect(BotGrantedProjectChoice.duplicateNames(in: choices) == ["app"])

    // Picking the second computer's /work/app resolves to host-b, never the first computer.
    let pickedSecond = choices[1].project
    let resolvedSecond = BotGrantedProjectChoice.resolve(
      selection: pickedSecond,
      in: choices,
      homeHostId: "host-a"
    )
    #expect(resolvedSecond == BotChannelProject(hostId: "host-b", path: "/work/app", name: "app"))
    #expect(BotGrantedProjectChoice.matches(choices[0].id, pickedSecond.id, homeHostId: "host-a") == false)
    #expect(BotGrantedProjectChoice.matches(choices[1].id, pickedSecond.id, homeHostId: "host-a") == true)

    // Closed value disambiguates duplicate names with computer name while keeping unique names concise.
    #expect(
      BotGrantedProjectChoice.displayValue(
        for: pickedSecond.id,
        in: choices,
        context: context,
        defaultLabel: "Bot workspace"
      ) == "app · MacBook Pro"
    )
    #expect(
      BotGrantedProjectChoice.displayValue(
        for: choices[2].project.id,
        in: choices,
        context: context,
        defaultLabel: "Bot workspace"
      ) == "api"
    )

    // Editing a webhook whose computer grant was later removed preserves its hostId instead of
    // silently rebinding to the first computer with the same path.
    let revokedHostC = BotChannelProject(hostId: "host-c", path: "/work/app", name: "app")
    let resolvedRevoked = BotGrantedProjectChoice.resolve(
      selection: revokedHostC,
      in: choices,
      homeHostId: "host-a"
    )
    #expect(resolvedRevoked == revokedHostC)
    #expect(
      BotGrantedProjectChoice.displayValue(
        for: revokedHostC.id,
        in: choices,
        context: context,
        defaultLabel: "Bot workspace"
      ) == "app · Linux Box"
    )

    // Normalizes explicit homeHostId and nil to the same home computer.
    let explicitHome = BotChannelProject(hostId: "host-a", path: "/work/app", name: "app")
    #expect(BotGrantedProjectChoice.matches(choices[0].id, explicitHome.id, homeHostId: "host-a") == true)
    #expect(
      BotGrantedProjectChoice.resolve(selection: explicitHome, in: choices, homeHostId: "host-a")
        == choices[0].project
    )
    #expect(BotGrantedProjectChoice.choices(from: projects + [explicitHome], in: context) == choices)
    let renamed: [BotGrant] = [
      .project(hostId: "host-b", hostName: "Wrong computer", path: "/work/app", name: "Another name", level: .read)
    ]
    let trusted = BotGrantDisplay.grantedProjects(from: renamed, in: context)
    #expect(BotGrantedProjectChoice.choices(from: trusted, in: context) == [choices[1]])
  }
}
