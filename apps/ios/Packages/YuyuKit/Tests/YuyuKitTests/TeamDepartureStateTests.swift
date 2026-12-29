import Foundation
import Testing

@testable import YuyuKit

struct TeamDepartureStateTests {
  @Test(arguments: ["truncated", "departure", "ending"])
  func anUnreadableDepartureHidesTheTeamWithoutDiscardingItsKeys(_ damage: String) async throws {
    let world = TeamWorld()
    let member = world.join("Member")
    let project = world.project("Shared", with: [member])
    let phone = try TestPhone(world, member)
    _ = try await phone.look(phone.start())
    let place = phone.place
    let key = try phone.vault.cacheKey(of: place)
    let file = phone.folder.url.appending(path: "\(place.server)/\(place.name)/state")
    let keys = try #require(try phone.keys)
    try #require(keys.projects[project] != nil)
    let saved = try #require(try phone.files.read("state", of: place, key: key, as: SavedTeam.self))
    var confirmed = saved
    confirmed[nil].departure = .confirmed
    try phone.files.write(confirmed, as: "state", of: place, key: key)
    let receipt = try Data(contentsOf: file)
    if damage == "truncated" {
      try Data(receipt.dropLast()).write(to: file)
    } else {
      let encoded = try JSONEncoder().encode(saved)
      var fields = try JSONDecoder().decode([String: JSONValue].self, from: encoded)
      if damage == "departure" {
        fields["scopes"] = ["": ["departure": "unknown"]]
      } else {
        var detail = try JSONDecoder().decode([String: JSONValue].self, from: JSONEncoder().encode(saved.detail))
        detail["ending"] = ["why": "unknown", "at": 0]
        fields["detail"] = .object(detail)
      }
      try phone.files.write(fields, as: "state", of: place, key: key)
    }
    let original = try Data(contentsOf: file)
    let items = phone.box.items
    let restarted = phone.start()
    #expect(await restarted.load().isEmpty)
    world.change { $0.isAway = true }
    await restarted.refresh()
    #expect(await restarted.load().isEmpty)
    #expect(try Data(contentsOf: file) == original)
    #expect(phone.box.items == items)

    // A later read can recognize the confirmed departure and finish local cleanup.
    try receipt.write(to: file)
    #expect(await restarted.load().isEmpty)
    #expect(try phone.keys == nil)
    #expect(try phone.files.names(of: place).isEmpty)
  }
}
