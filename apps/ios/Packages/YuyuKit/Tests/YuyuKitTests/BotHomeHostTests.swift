import Foundation
import Testing

@testable import YuyuKit

@Suite("Bot home host resolution")
struct BotHomeHostTests {
  private let hostA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  private let hostB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  private let deviceA = "11111111111111111111111111111111"
  private let deviceUnknown = "99999999999999999999999999999999"
  private let botId = "bot-shared-01"

  @Test func decodesConfirmedTwoWayHostIdOnPairedDevice() throws {
    let json = """
      {
        "state": "on",
        "hostName": "Laptop B",
        "systemName": "Laptop B",
        "devices": [
          {
            "id": "\(deviceA)",
            "name": "Studio A",
            "kind": "desktop",
            "platform": "macOS 26",
            "model": "",
            "addedAt": 1000,
            "lastConnectedAt": 2000,
            "twoWayHostId": "\(hostA)"
          },
          {
            "id": "22222222222222222222222222222222",
            "name": "iPhone",
            "kind": "ios",
            "platform": "iOS 26",
            "model": "iPhone",
            "addedAt": 1000,
            "lastConnectedAt": null
          }
        ],
        "online": ["\(deviceA)"],
        "direct": { "state": "off" },
        "relay": { "state": "off" }
      }
      """
    let status = try JSONDecoder().decode(RemoteAccessStatus.self, from: Data(json.utf8))
    #expect(status.devices.count == 2)
    #expect(status.devices[0].twoWayHostId == hostA)
    #expect(status.devices[1].twoWayHostId == nil)
    #expect(BotHomeHost.pairedDeviceHostIds(from: status.devices) == [deviceA: hostA])
  }

  @Test func resolvesCrossHostSenderWithoutConfusingDuplicateBotsOrMisroutingUnknownApprovals() {
    let workRef = BotSessionRef(botId: botId, role: .work, requestId: "req-a1", homeHostId: deviceA)
    let workRefNoReq = BotSessionRef(botId: botId, role: .work, homeHostId: deviceA)

    // 1. Same-host work (nil homeHostId) resolves to sessionHostId.
    #expect(
      BotHomeHost.resolve(
        sessionHostId: hostB,
        bot: BotSessionRef(botId: botId, role: .work, homeHostId: nil),
        hosts: [
          BotHomeHostSnapshot(hostId: hostA, botIds: [botId]),
          BotHomeHostSnapshot(hostId: hostB, botIds: [botId]),
        ]
      ) == hostB
    )

    // 2. Both hosts connected with confirmed twoWayHostId on B -> resolves even without requestId,
    //    and even when both A and B own a synced Bot with the same botId.
    let viaPairing = [
      BotHomeHostSnapshot(hostId: hostA, botIds: [botId]),
      BotHomeHostSnapshot(
        hostId: hostB,
        pairedDeviceHostIds: [deviceA: hostA],
        botIds: [botId]
      ),
    ]
    #expect(BotHomeHost.resolve(sessionHostId: hostB, bot: workRefNoReq, hosts: viaPairing) == hostA)
    #expect(BotHomeHost.resolve(sessionHostId: hostB, bot: workRef, hosts: viaPairing) == hostA)

    // 3. No twoWayHostId yet -> resolves from A's own Bot + request record, and learns for sibling sessions.
    let viaRequests = [
      BotHomeHostSnapshot(hostId: hostA, botIds: [botId], botRequestIds: ["req-a1"]),
      BotHomeHostSnapshot(hostId: hostB, botIds: [botId], botRequestIds: ["req-b1"], workBotRefs: [workRef]),
    ]
    #expect(BotHomeHost.resolve(sessionHostId: hostB, bot: workRef, hosts: viaRequests) == hostA)
    #expect(BotHomeHost.resolve(sessionHostId: hostB, bot: workRefNoReq, hosts: viaRequests) == hostA)

    // 4. Bot ID alone without pairing or request is never enough.
    #expect(
      BotHomeHost.resolve(
        sessionHostId: hostB,
        bot: workRefNoReq,
        hosts: [
          BotHomeHostSnapshot(hostId: hostA, botIds: [botId]),
          BotHomeHostSnapshot(hostId: hostB, botIds: [botId]),
        ]
      ) == deviceA
    )

    // 5. Pairing pointing to an unpaired/removed computer is not resolved.
    #expect(
      BotHomeHost.resolve(
        sessionHostId: hostB,
        bot: workRefNoReq,
        hosts: [
          BotHomeHostSnapshot(hostId: hostB, pairedDeviceHostIds: [deviceA: hostA], botIds: [botId])
        ]
      ) == deviceA
    )

    // 6. Unrecognized deviceId stays as-is (never becomes hostB) and approval routing never targets
    //    or falls back to hostB's same-ID Bot main session.
    let unknownRef = BotSessionRef(botId: botId, role: .work, requestId: "req-other", homeHostId: deviceUnknown)
    let unknownHome = BotHomeHost.resolve(sessionHostId: hostB, bot: unknownRef, hosts: viaRequests)
    #expect(unknownHome == deviceUnknown)
    let route = BotWorkApprovalRouting.resolveRoute(
      workHostId: hostB,
      workSessionId: "s-work-unknown",
      workRequest: nil,
      botHomeHostId: unknownHome,
      botHomeHostOnline: false,
      botMainSessionId: nil,
      botsLoaded: true,
      directRestrictedByHost: false
    )
    #expect(
      route
        == .direct(
          targetHostId: hostB,
          targetSessionId: "s-work-unknown",
          fallbackHostId: nil,
          fallbackSessionId: nil
        )
    )

    // 7. Moved bot_main chat does not teach device->host mapping.
    let movedMain = BotSessionRef(botId: botId, role: .main, requestId: "req-a1", homeHostId: deviceA)
    #expect(
      BotHomeHost.resolve(
        sessionHostId: hostB,
        bot: movedMain,
        hosts: [
          BotHomeHostSnapshot(hostId: hostA, botIds: [botId], botRequestIds: ["req-a1"]),
          BotHomeHostSnapshot(hostId: hostB, botIds: [botId], workBotRefs: [movedMain]),
        ]
      ) == deviceA
    )
  }

  private struct UnexpectedSnapshotBuild: Error {}

  @Test func skipsSnapshotProviderWhenHomeHostIdIsAbsentOrBlank() throws {
    let failProvider: () throws -> [BotHomeHostSnapshot] = {
      throw UnexpectedSnapshotBuild()
    }
    #expect(try BotHomeHost.resolve(sessionHostId: hostB, bot: nil, hosts: failProvider) == hostB)
    #expect(
      try BotHomeHost.resolve(
        sessionHostId: hostB,
        bot: BotSessionRef(botId: botId, role: .work, homeHostId: nil),
        hosts: failProvider
      ) == hostB
    )
    #expect(
      try BotHomeHost.resolve(
        sessionHostId: hostB,
        bot: BotSessionRef(botId: botId, role: .work, homeHostId: ""),
        hosts: failProvider
      ) == hostB
    )
    #expect(
      try BotHomeHost.resolve(
        sessionHostId: hostB,
        bot: BotSessionRef(botId: botId, role: .work, homeHostId: "   "),
        hosts: failProvider
      ) == hostB
    )

    var buildCount = 0
    let resolved = BotHomeHost.resolve(
      sessionHostId: hostB,
      bot: BotSessionRef(botId: botId, role: .work, homeHostId: deviceA)
    ) {
      buildCount += 1
      return [
        BotHomeHostSnapshot(hostId: hostA, botIds: [botId]),
        BotHomeHostSnapshot(
          hostId: hostB,
          pairedDeviceHostIds: [deviceA: hostA],
          botIds: [botId]
        ),
      ]
    }
    #expect(resolved == hostA)
    #expect(buildCount == 1)
  }

  @Test func excludesUnpairedHostsWhileKeepingOfflineHosts() {
    // Connected and ordinary offline/reconnecting reasons remain paired.
    #expect(BotHomeHost.isPairedBotHomeHost(closing: nil))
    #expect(BotHomeHost.isPairedBotHomeHost(closing: .remoteOff))
    #expect(BotHomeHost.isPairedBotHomeHost(closing: .stopping))
    #expect(BotHomeHost.isPairedBotHomeHost(closing: .unavailable))
    #expect(BotHomeHost.isPairedBotHomeHost(closing: .updateHost))

    // Unpaired / rejected / other-account / wasRemoved are excluded.
    #expect(!BotHomeHost.isPairedBotHomeHost(closing: .removed))
    #expect(!BotHomeHost.isPairedBotHomeHost(closing: .rejected))
    #expect(!BotHomeHost.isPairedBotHomeHost(closing: .otherAccount))
    #expect(!BotHomeHost.isPairedBotHomeHost(closing: nil, wasRemoved: true))

    let workRef = BotSessionRef(botId: botId, role: .work, requestId: "req-a1", homeHostId: deviceA)
    let allHosts: [(closing: ClosingReason?, snapshot: BotHomeHostSnapshot)] = [
      (
        closing: .stopping,
        snapshot: BotHomeHostSnapshot(hostId: hostA, botIds: [botId], botRequestIds: ["req-a1"])
      ),
      (
        closing: nil,
        snapshot: BotHomeHostSnapshot(
          hostId: hostB,
          pairedDeviceHostIds: [deviceA: hostA],
          botIds: [botId]
        )
      ),
    ]
    let offlineSnapshots = allHosts.compactMap { entry in
      BotHomeHost.isPairedBotHomeHost(closing: entry.closing) ? entry.snapshot : nil
    }
    #expect(BotHomeHost.resolve(sessionHostId: hostB, bot: workRef, hosts: offlineSnapshots) == hostA)

    for reason: ClosingReason in [.removed, .rejected, .otherAccount] {
      let filtered = [
        (closing: Optional(reason), snapshot: allHosts[0].snapshot),
        allHosts[1],
      ].compactMap { entry in
        BotHomeHost.isPairedBotHomeHost(closing: entry.closing) ? entry.snapshot : nil
      }
      #expect(BotHomeHost.resolve(sessionHostId: hostB, bot: workRef, hosts: filtered) == deviceA)
    }
  }

  @Test func pairedHomeHostIdReturnsOwningHostForAvatarsAndNilWhenUnpaired() {
    let hosts = [
      BotHomeHostSnapshot(hostId: hostA, botIds: [botId]),
      BotHomeHostSnapshot(
        hostId: hostB,
        pairedDeviceHostIds: [deviceA: hostA],
        botIds: [botId]
      ),
    ]
    // Cross-host work returns owning hostA (not session hostB).
    let crossRef = BotSessionRef(botId: botId, role: .work, homeHostId: deviceA)
    #expect(BotHomeHost.pairedHomeHostId(sessionHostId: hostB, bot: crossRef, hosts: hosts) == hostA)

    // Same-host work returns session hostB.
    let sameRef = BotSessionRef(botId: botId, role: .work, homeHostId: nil)
    #expect(BotHomeHost.pairedHomeHostId(sessionHostId: hostB, bot: sameRef, hosts: hosts) == hostB)

    // Unknown or unpaired sender returns nil (never falls back to hostB for avatars/lookups).
    let unknownRef = BotSessionRef(botId: botId, role: .work, homeHostId: deviceUnknown)
    #expect(BotHomeHost.pairedHomeHostId(sessionHostId: hostB, bot: unknownRef, hosts: hosts) == nil)
    #expect(BotHomeHost.pairedHomeHostId(sessionHostId: hostB, bot: crossRef, hosts: [hosts[1]]) == nil)
  }

  @Test func followSubjectCoversResolvesPairedDeviceAndRejectsSameIdBotOrUnpairedHost() throws {
    func makeSession(_ id: String, homeHostId: String?) throws -> SessionSummary {
      var botObj: [String: JSONValue] = ["botId": .string(botId), "role": "work"]
      if let homeHostId { botObj["homeHostId"] = .string(homeHostId) }
      let json: JSONValue = [
        "id": .string(id), "agentId": "claude-code", "projectPath": "/code/app", "scratch": false,
        "title": "Work", "status": "running", "attention": "none", "permissionCount": 0,
        "createdAt": 1, "updatedAt": 1, "origin": "bot_work", "missing": false,
        "bot": .object(botObj),
      ]
      return try json.decode(as: SessionSummary.self)
    }

    let hosts = [
      BotHomeHostSnapshot(hostId: hostA, botIds: [botId]),
      BotHomeHostSnapshot(hostId: hostB, pairedDeviceHostIds: [deviceA: hostA], botIds: [botId]),
    ]
    let botOnA = Follow.Subject.bot(hostId: hostA, botId: botId)
    let botOnB = Follow.Subject.bot(hostId: hostB, botId: botId)

    // Cross-host session on B carrying A's paired device ID belongs only to A's Bot, never B's same-ID Bot.
    let crossFromA = try makeSession("s-cross", homeHostId: deviceA)
    #expect(botOnA.covers(crossFromA, on: hostB, botHomeHostSnapshots: { hosts }))
    #expect(!botOnB.covers(crossFromA, on: hostB, botHomeHostSnapshots: { hosts }))

    // Unrecognized sender device ID matches neither A nor B.
    let unknownSender = try makeSession("s-unknown", homeHostId: deviceUnknown)
    #expect(!botOnA.covers(unknownSender, on: hostB, botHomeHostSnapshots: { hosts }))
    #expect(!botOnB.covers(unknownSender, on: hostB, botHomeHostSnapshots: { hosts }))

    // Removed/unpaired host A is not covered even if homeHostId matches hostA literally.
    let hostAUnpairedOnlyB = [hosts[1]]
    let literalA = try makeSession("s-literal-a", homeHostId: hostA)
    #expect(!botOnA.covers(literalA, on: hostB, botHomeHostSnapshots: { hostAUnpairedOnlyB }))
    #expect(!botOnA.covers(crossFromA, on: hostB, botHomeHostSnapshots: { hostAUnpairedOnlyB }))

    // Same-host work (nil homeHostId) skips snapshot building completely.
    var snapshotBuilds = 0
    let sameHostOnB = try makeSession("s-local-b", homeHostId: nil)
    #expect(
      botOnB.covers(sameHostOnB, on: hostB) {
        snapshotBuilds += 1
        return hosts
      })
    #expect(
      !botOnA.covers(sameHostOnB, on: hostB) {
        snapshotBuilds += 1
        return hosts
      })
    #expect(snapshotBuilds == 0)
  }

  @Test func archivedSessionsFilterSeparatesSameBotIdByResolvedHomeHost() throws {
    func makeArchived(_ id: String, homeHostId: String?) throws -> SessionSummary {
      var botObj: [String: JSONValue] = ["botId": .string(botId), "role": "work"]
      if let homeHostId { botObj["homeHostId"] = .string(homeHostId) }
      let json: JSONValue = [
        "id": .string(id), "agentId": "claude-code", "projectPath": "/code/app", "scratch": false,
        "title": "Archived", "status": "ready", "attention": "none", "permissionCount": 0,
        "createdAt": 1, "updatedAt": 1, "origin": "bot_work", "missing": false, "archivedAt": 2,
        "bot": .object(botObj),
      ]
      return try json.decode(as: SessionSummary.self)
    }

    let hosts = [
      BotHomeHostSnapshot(hostId: hostA, botIds: [botId]),
      BotHomeHostSnapshot(hostId: hostB, pairedDeviceHostIds: [deviceA: hostA], botIds: [botId]),
    ]
    let fromA = try makeArchived("arch-a", homeHostId: deviceA)
    let fromB = try makeArchived("arch-b", homeHostId: nil)
    let fromUnknown = try makeArchived("arch-u", homeHostId: deviceUnknown)
    let all = [fromA, fromB, fromUnknown]
    let resolve: (BotSessionRef) -> String = { ref in
      BotHomeHost.resolve(sessionHostId: hostB, bot: ref, hosts: hosts)
    }

    let filteredA = ArchivedSessionsModel.filter(
      all, project: .project("/code/app"), botId: botId, botHomeHostId: hostA, resolveBotHomeHost: resolve)
    #expect(filteredA.map(\.id) == ["arch-a"])

    let filteredB = ArchivedSessionsModel.filter(
      all, project: .project("/code/app"), botId: botId, botHomeHostId: hostB, resolveBotHomeHost: resolve)
    #expect(filteredB.map(\.id) == ["arch-b"])
  }
}
