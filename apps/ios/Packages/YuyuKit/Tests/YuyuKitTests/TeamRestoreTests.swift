import Foundation
import Synchronization
import Testing

@testable import YuyuKit

struct TeamRestoreTests {
  @MainActor @Test func aRestoreStaysWithTheAccountAcrossSignOutAndRestart() async throws {
    let s = try TeamLeavingTests.Setting()
    let (world, phone) = (s.world, s.phone)
    let setup = AccountSetup()
    setup.service.state.withLock { $0.id = s.me.id }
    let login = await setup.signedIn()
    let following = s.following()
    let sync = try await s.follow(following, login)
    var waiting = try await phone.look(sync)
    let text = try #require(waiting.resources.first { $0.id.project == s.project }?.id)
    let kept = phone.box.items
    let key = try phone.vault.cacheKey(of: phone.place)
    let record = try #require(try phone.files.read("record", of: phone.place, key: key, as: SavedCommits.self))
    #expect(record.team == world.chain().commits && record.projects[s.project] == world.chain(s.project).commits)

    let path = "\(world.id)/chain/from/\(record.team.count)"
    world.change {
      $0.standing[s.me.id] = nil
      $0.instead[path] = .refusal(409, "restore_replay_mode")
    }
    waiting.isRestoring = true
    #expect(try await phone.look(sync) == waiting)
    world.pass(2 * 86_400)
    #expect(try await phone.look(sync) == waiting)
    #expect(phone.box.items == kept)
    let saved: SavedCommits? = try phone.files.read("record", of: phone.place, key: key)
    #expect(saved == record)

    await login.signOut()
    let offline = try await s.follow(following, login)
    await sync.end()
    #expect(await offline.team == waiting)
    #expect(await offline.text(of: text, in: world.id) == "Project notes")
    world.change { $0.instead[path] = nil }
    let owner = world.owner
    setup.service.state.withLock { $0.id = owner.id }
    _ = await login.signIn { [service = setup.service] url in service.approve(url) }
    let other = try await s.follow(following, login, clear: true)
    await offline.end()
    #expect(await other.load().isEmpty)
    let own = try await phone.look(other)
    #expect(own.role == .owner && !own.isRestoring)
    await other.end()

    // Only the last restore response starts the week. An ordinary refusal cannot extend it.
    world.pass(7 * 86_400 - 600)
    let restarted = phone.start()
    #expect(await restarted.team == waiting)
    #expect(try await phone.look(restarted) == waiting)
    world.pass(599)
    #expect(try await phone.look(restarted) == waiting)
    #expect(await restarted.text(of: text, in: world.id) == "Project notes")
    world.pass(1)
    #expect(try await phone.look(restarted).ending?.why == .removed)
    #expect(try phone.keys == nil)
  }

  @Test func aShorterRecordKeepsTheRestoreDateUntilTheTeamCatchesUp() async throws {
    let s = try TeamLeavingTests.Setting()
    let (world, phone) = (s.world, s.phone)
    let shorter = world.now.chains
    _ = world.join("Lake")
    let complete = world.now.chains
    let sync = phone.start()
    let team = try await phone.look(sync)
    let text = try #require(team.resources.first { $0.id.project == s.project }?.id)
    let kept = phone.box.items
    let key = try phone.vault.cacheKey(of: phone.place)
    func saved() throws -> SavedTeam {
      try #require(try phone.files.read("state", of: phone.place, key: key, as: SavedTeam.self))
    }

    let path = "\(world.id)/chain/from/\(world.chain().commits.count)"
    world.change {
      $0.standing[s.me.id] = nil
      $0.once[path] = .refusal(409, "restore_replay_mode")
    }
    #expect(try await phone.look(sync).isRestoring)
    let restoredAt = try #require(try saved().missedAt)
    world.pass(60)
    world.change {
      $0.standing[s.me.id] = "active"
      $0.chains = shorter
    }
    #expect(try await phone.look(sync).pause == nil)
    #expect(try saved().missedAt == restoredAt)
    // A newer head also has to be backed by the corresponding records.
    world.change { $0.chains = complete }
    _ = world.join("Hill")
    world.change { $0.withheld = 1 }
    _ = try await phone.look(sync)
    #expect(try saved().missedAt == restoredAt)
    world.change { $0.withheld = 0 }
    world.change { $0.standing[s.me.id] = nil }
    let waiting = try await phone.look(sync)
    #expect(waiting.isRestoring && waiting.ending == nil)
    #expect(phone.box.items == kept)
    #expect(await sync.text(of: text, in: world.id) == "Project notes")

    world.change {
      $0.standing[s.me.id] = "active"
      $0.chains = complete
    }
    let caughtUp = try await phone.look(sync)
    #expect(!caughtUp.isRestoring && caughtUp.ending == nil)
    #expect(try saved().missedAt == nil)
    world.change { $0.standing[s.me.id] = nil }
    #expect(try await phone.look(sync).ending?.why == .removed)
    #expect(try phone.keys == nil)
  }

  @Test func aRevokedPhoneWaitsForConfirmationOfAccountRemoval() async throws {
    let world = TeamWorld()
    let member = world.join("River")
    let phone = try TestPhone(world, member)
    let sync = phone.start()
    world.revoke(phone.device, by: member.device)
    #expect(try await phone.look(sync).ending?.why == .revoked)

    let path = "/\(world.id)/chain/from/0"
    world.change {
      $0.asked = []
      $0.standing[member.id] = nil
      $0.once[path] = .refusal(409, "restore_replay_mode")
    }
    #expect(try await phone.look(sync).ending?.why == .revoked)
    #expect(world.now.asked.contains("GET \(path)"))
    #expect(!world.now.asked.contains("POST "))

    world.change { $0.once["new team"] = .page(503) }
    #expect(try await phone.look(sync).ending?.why == .revoked)
    #expect(world.now.asked.contains("POST "))
    world.change { $0.standing[member.id] = "active" }
    #expect(try await phone.look(sync).ending?.why == .revoked)
    #expect(try phone.keys == nil)

    world.remove(member)
    world.change { $0.asked = [] }
    #expect(try await phone.look(sync).ending?.why == .removed)
    #expect(world.now.asked.contains("GET \(path)") && world.now.asked.contains("POST "))
  }

  @Test func aNewApprovalHasItsOwnRetryTime() async throws {
    let world = TeamWorld()
    let member = world.join("River")
    let phone = try TestPhone(world, member)
    let sync = phone.start()
    world.revoke(phone.device, by: member.device)
    #expect(try await phone.look(sync).ending?.why == .revoked)
    world.change {
      $0.standing[member.id] = nil
      $0.once["chain/from/0"] = .refusal(409, "restore_replay_mode")
    }
    #expect(try await phone.look(sync).ending?.why == .revoked)
    #expect(await sync.waitingForRestore(world.id))
    await sync.startOver(world.id)
    #expect(await !sync.waitingForRestore(world.id))
  }

  @Test func aSignedRemovalStillCountsDuringTheRestoreGracePeriod() async throws {
    let world = TeamWorld()
    let member = world.join("River")
    let phone = try TestPhone(world, member)
    let sync = phone.start()
    _ = try await phone.look(sync)
    let path = "\(world.id)/chain/from/\(world.chain().commits.count)"
    world.change {
      $0.standing[member.id] = nil
      $0.once[path] = .refusal(409, "restore_replay_mode")
    }
    #expect(try await phone.look(sync).isRestoring)
    world.remove(member)
    world.change { $0.standing[member.id] = "active" }
    #expect(try await phone.look(sync).ending?.why == .removed)
    #expect(try phone.keys == nil)
  }
}
