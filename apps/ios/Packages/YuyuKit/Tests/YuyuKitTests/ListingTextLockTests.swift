import Foundation
import Testing

@testable import YuyuKit

@Test func aListingWithReviewedTextOnlySendsWhoCanSeeIt() throws {
  func listing(_ extra: String) throws -> MineListing {
    let json = """
      {"id":"1","handle":"demo","slug":"notes","name":"Notes","kind":"skill","visibility":"public",\
      "installs":{"total":0,"week":0,"days":[]},"createdAt":"","updatedAt":""\(extra)}
      """
    return try JSONDecoder().decode(MineListing.self, from: Data(json.utf8))
  }
  let change = ListingChange(name: "New", description: "Line", about: "About", visibility: .unlisted)
  #expect(try listing(#","textLocked":true"#).allowed(change) == ListingChange(visibility: .unlisted))
  #expect(try listing(#","textLocked":false"#).allowed(change) == change)
  #expect(try listing("").allowed(change) == change)
}
