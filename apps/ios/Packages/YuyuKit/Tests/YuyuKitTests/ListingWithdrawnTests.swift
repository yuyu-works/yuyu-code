import Foundation
import Testing

@testable import YuyuKit

@Test func aListingIsWithdrawnOnceNoVersionIsLiveOrWaiting() throws {
  func listing(current: String?, _ statuses: String...) throws -> MineListing {
    let versions = statuses.enumerated().map { index, status in
      #"{"version":"1.\#(index).0","notes":"","status":"\#(status)","bytes":1,"files":1,"checks":[],"publishedAt":""}"#
    }
    let json = """
      {"id":"1","handle":"demo","slug":"notes","name":"Notes","kind":"skill","visibility":"public",\
      "current":\(current.map { "\"\($0)\"" } ?? "null"),"versions":[\(versions.joined(separator: ","))],\
      "installs":{"total":0,"week":0,"days":[]},"createdAt":"","updatedAt":""}
      """
    return try JSONDecoder().decode(MineListing.self, from: Data(json.utf8))
  }
  #expect(try listing(current: nil, "withdrawn").isWithdrawn)
  #expect(try !listing(current: "1.0.0", "live", "withdrawn").isWithdrawn)
  #expect(try !listing(current: nil, "held", "withdrawn").isWithdrawn)
  #expect(try !listing(current: nil).isWithdrawn)
}

@Test func aPublisherNameNeedsALetter() {
  #expect(PublisherName.problem("ada42") == nil)
  #expect(PublisherName.problem("42-ada") == nil)
  #expect(PublisherName.problem("7") == .digits)
  #expect(PublisherName.problem("138-0013-8000") == .digits)
  #expect(PublisherName.problem("-ada") == .invalid)
  #expect(PublisherName.problem("") == .invalid)
}
