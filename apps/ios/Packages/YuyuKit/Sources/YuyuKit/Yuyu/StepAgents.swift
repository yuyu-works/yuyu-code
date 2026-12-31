/// Every agent but an external one can do a workflow's steps.
public enum StepAgents {
  public static func canDoSteps(_ agentId: String) -> Bool {
    AgentProviderRouting.harnessId(of: agentId) != "external"
  }
}
