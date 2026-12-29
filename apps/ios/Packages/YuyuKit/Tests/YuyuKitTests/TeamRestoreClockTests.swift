import Foundation
import Testing

@testable import YuyuKit

struct TeamRestoreClockTests {
  private let week: TimeInterval = 7 * 86_400

  private func restoring() async throws -> (TeamWorld, TestPhone, TeamSync) {
    let world = TeamWorld()
    let member = world.join("River")
    _ = world.skill("Notes", "Offline notes")
    let phone = try TestPhone(world, member)
    let sync = phone.start()
    _ = try await phone.look(sync)
    let path = "\(world.id)/chain/from/\(world.chain().commits.count)"
    world.change {
      $0.standing[member.id] = nil
      $0.once[path] = .refusal(409, "restore_replay_mode")
    }
    try #require(try await phone.look(sync).isRestoring)
    return (world, phone, sync)
  }

  @Test func aFullWeekOfElapsedTimeEndsProtection() async throws {
    let (world, phone, sync) = try await restoring()
    world.pass(week - 1)
    #expect(try await phone.look(sync).isRestoring)
    #expect(try phone.keys != nil)
    world.pass(1)
    #expect(try await phone.look(sync).ending?.why == .removed)
    #expect(try phone.keys == nil)
  }

  @Test func advancingTheDateDoesNotCountAsElapsedTime() async throws {
    let (world, phone, sync) = try await restoring()
    let kept = phone.box.items
    let text = try #require(await sync.team?.resources.first?.id)
    world.pass(60)
    world.change { $0.drift = 8 * 86_400 }
    let waiting = try await phone.look(sync)
    #expect(waiting.isRestoring && waiting.ending == nil)
    #expect(phone.box.items == kept)
    #expect(await sync.text(of: text, in: world.id) == "Offline notes")
    world.change { $0.drift = 0 }
    world.pass(week - 60)
    #expect(try await phone.look(sync).ending?.why == .removed)
  }

  @Test func movingTheDateBackDoesNotExtendTheWeek() async throws {
    let (world, phone, sync) = try await restoring()
    world.pass(60)
    world.change { $0.drift = -365 * 86_400 }
    #expect(try await phone.look(sync).isRestoring)
    world.pass(week - 60)
    #expect(try await phone.look(sync).ending?.why == .removed)
    #expect(try phone.keys == nil)
  }

  @Test func pollingWaitsForTenElapsedMinutesRegardlessOfTheDate() async throws {
    let (world, phone, sync) = try await restoring()
    world.change {
      $0.asked = []
      $0.drift = 8 * 86_400
    }
    world.pass(599)
    await sync.refresh(timed: true)
    #expect(!world.now.asked.contains { $0.contains("/chain/from/") })
    world.change { $0.drift = -8 * 86_400 }
    world.pass(1)
    await sync.refresh(timed: true)
    #expect(world.now.asked.filter { $0.contains("/chain/from/") }.count == 1)
    #expect(try phone.keys != nil)
  }

  @Test func aFutureStartIsCorrectedOnDiskAfterRestart() async throws {
    let (world, phone, sync) = try await restoring()
    await sync.end()
    world.change { $0.drift = -365 * 86_400 }
    let restarted = phone.start()
    #expect(try await phone.look(restarted).isRestoring)
    let key = try phone.vault.cacheKey(of: phone.place)
    let saved = try #require(try phone.files.read("state", of: phone.place, key: key, as: SavedTeam.self))
    #expect(saved.missedAt == world.time.date())
    #expect(try phone.keys != nil)
    world.pass(week)
    #expect(try await phone.look(restarted).ending?.why == .removed)
  }

  @MainActor @Test func signingInAgainInTheSameRunKeepsElapsedTime() async throws {
    let s = try TeamLeavingTests.Setting()
    let setup = AccountSetup()
    setup.service.state.withLock { $0.id = s.me.id }
    let login = await setup.signedIn()
    let following = s.following()
    let sync = try await s.follow(following, login)
    _ = try await s.phone.look(sync)
    let path = "\(s.world.id)/chain/from/\(s.world.chain().commits.count)"
    s.world.change {
      $0.standing[s.me.id] = nil
      $0.once[path] = .refusal(409, "restore_replay_mode")
    }
    #expect(try await s.phone.look(sync).isRestoring)
    await login.signOut()
    let offline = try await s.follow(following, login)
    await sync.end()
    s.world.change { $0.drift = 8 * 86_400 }
    _ = await login.signIn { [service = setup.service] url in service.approve(url) }
    let again = try await s.follow(following, login)
    await offline.end()
    #expect(try await s.phone.look(again).isRestoring)
    s.world.pass(600)
    #expect(try await s.phone.look(again).isRestoring)
    #expect(try s.phone.keys != nil)
  }

  @Test func anExpiredStartAfterRestartNeedsTwoChecksTenMinutesApart() async throws {
    let (world, phone, sync) = try await restoring()
    let kept = phone.box.items
    await sync.end()
    world.pass(week)
    let restarted = phone.start()
    _ = await restarted.load()
    // Time with the app open but no information about membership is not a second check.
    world.pass(600)
    #expect(try await phone.look(restarted).isRestoring)
    world.pass(599)
    world.change { $0.drift = 8 * 86_400 }
    #expect(try await phone.look(restarted).isRestoring)
    #expect(phone.box.items == kept)
    world.pass(1)
    #expect(try await phone.look(restarted).ending?.why == .removed)
    #expect(try phone.keys == nil)
  }

  @MainActor @Test func readingAnotherServersSavedTeamsKeepsTheOriginalStart() async throws {
    let s = try TeamLeavingTests.Setting()
    let setup = AccountSetup()
    setup.service.state.withLock { $0.id = s.me.id }
    let login = await setup.signedIn()
    let following = s.following()
    let sync = try await s.follow(following, login)
    _ = try await s.phone.look(sync)
    let path = "\(s.world.id)/chain/from/\(s.world.chain().commits.count)"
    s.world.change {
      $0.standing[s.me.id] = nil
      $0.once[path] = .refusal(409, "restore_replay_mode")
    }
    #expect(try await s.phone.look(sync).isRestoring)
    following.reset()
    await sync.end()
    s.world.change { $0.drift = -8 * 86_400 }
    let elsewhere = try #require(
      TeamAccount(server: "s1", id: s.me.id, api: s.world.server(as: s.me), isOn: true) { nil })
    #expect(await following.savedTeams(of: elsewhere).first?.isRestoring == true)
    s.world.change { $0.drift = 0 }
    let resumed = try await s.follow(following, login)
    #expect(try await s.phone.look(resumed).isRestoring)
    s.world.pass(600)
    #expect(try await s.phone.look(resumed).isRestoring)
    #expect(try s.phone.keys != nil)
  }
}
