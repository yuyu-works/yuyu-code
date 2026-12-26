import Foundation
import Testing

@testable import YuyuKit

@Suite struct BotMemoryProposalTests {
  @Test func keepsProposalBodyAndCompleteness() throws {
    let data = Data(
      #"""
      [
        {"sessionId":"s","entryId":"one","body":"first\nsecond"},
        {"sessionId":"s","entryId":"two","body":"first","bodyIncomplete":true},
        {"sessionId":"s","entryId":"old"}
      ]
      """#.utf8)
    let proposals = try JSONDecoder().decode([BotMemoryProposal].self, from: data)
    let encoded = try JSONEncoder().encode(proposals)
    let rows = try #require(JSONSerialization.jsonObject(with: encoded) as? [[String: Any]])
    #expect(rows[0]["body"] as? String == "first\nsecond")
    #expect(rows[1]["bodyIncomplete"] as? Bool == true)
    #expect(rows[2]["body"] == nil)
    #expect(proposals.map(\.reviewBody) == ["first\nsecond", nil, nil])
  }
}
