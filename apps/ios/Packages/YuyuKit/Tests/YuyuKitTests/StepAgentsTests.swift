import Testing
import YuyuKit

@Suite struct StepAgentsTests {
  @Test func allowsEveryAgentExceptExternal() {
    for id in ["claude-code", "codex~work", "opencode", "antigravity~a", "gemini"] {
      #expect(StepAgents.canDoSteps(id), "Expected \(id) to be able to run workflow steps")
    }
    for id in ["external", "external~x"] {
      #expect(!StepAgents.canDoSteps(id), "Expected \(id) not to run workflow steps")
    }
  }
}
