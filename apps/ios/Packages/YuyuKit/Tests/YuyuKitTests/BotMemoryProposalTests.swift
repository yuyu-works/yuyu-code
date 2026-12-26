import Foundation
import Testing

@testable import YuyuKit

@Suite struct BotMemoryProposalTests {
  @Test func sendsBotMemoryReviewOnlyForRemember() async throws {
    for remember in [true, false] {
      let channel = CallRecorder()
      try await HostClient(channel: channel).answerBotMemoryProposal(
        botId: "bot", sessionId: "session", entryId: "entry", remember: remember, digest: "revision")
      let request = try #require(channel.last)
      #expect(request.method == "bots.answerMemoryProposal")
      #expect(request.params["decision"]?.stringValue == (remember ? "remember" : "skip"))
      #expect(request.params["digest"]?.stringValue == (remember ? "revision" : nil))
    }
  }

  @MainActor @Test func bothExpansionPathsPauseOnlyRemember() {
    for manual in [true, false] {
      let gate = RequestFoldGate()
      let owner = UUID()
      let start = ContinuousClock.now
      var saved = 0
      var declined = 0
      func answer(_ remember: Bool, after delay: Duration) {
        guard remember else { declined += 1; return }
        if !gate.revealIfFolded(at: start + delay) { saved += 1 }
      }
      func open() {
        gate.pauseAfterExpansion(at: start)
        gate.report("draft", owner: owner, whole: true)
      }
      gate.report("draft", owner: owner, whole: false, reveal: open)
      if manual { open() } else { answer(true, after: .zero) }
      answer(true, after: .zero)
      answer(true, after: .milliseconds(599))
      answer(false, after: .milliseconds(599))
      #expect(saved == 0)
      #expect(declined == 1)
      answer(true, after: .milliseconds(600))
      #expect(saved == 1)
    }
  }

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
