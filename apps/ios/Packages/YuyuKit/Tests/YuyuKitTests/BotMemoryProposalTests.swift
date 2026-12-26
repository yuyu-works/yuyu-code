import Foundation
import Testing

@testable import YuyuKit

@Suite struct BotMemoryProposalTests {
  @Test func keepsProposalBodyAndCompleteness() throws {
    let data = Data(
      #"""
      [
        {"sessionId":"s","entryId":"one","action":"update","targetTitle":"Original","digest":"v1","body":"first\nsecond"},
        {"sessionId":"s","entryId":"two","body":"first","bodyIncomplete":true},
        {"sessionId":"s","entryId":"old"},
        {"sessionId":"s","entryId":"legacy","body":"Old"},
        {"sessionId":"s","entryId":"unknown","action":"update","body":"Partial","digest":"v2"}
      ]
      """#.utf8)
    let proposals = try JSONDecoder().decode([BotMemoryProposal].self, from: data)
    let encoded = try JSONEncoder().encode(proposals)
    let rows = try #require(JSONSerialization.jsonObject(with: encoded) as? [[String: Any]])
    #expect(rows[0]["body"] as? String == "first\nsecond")
    #expect(rows[1]["bodyIncomplete"] as? Bool == true)
    #expect(rows[0]["targetTitle"] as? String == "Original")
    #expect(rows[0]["action"] as? String == "update")
    #expect(rows[0]["digest"] as? String == "v1")
    #expect(rows[2]["body"] == nil)
    #expect(proposals.map(\.reviewBody) == ["first\nsecond", nil, nil, nil, nil])
  }
}
