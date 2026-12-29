import Testing
import YuyuKit

@Suite struct McpImportPlanTests {
  @Test func addAndImportRequireAnAvailableServerName() {
    let row = McpDiscoveryRow(id: "one", name: "sample", spec: McpSpec(json: [:]), sources: [])
    var pick = McpImportPick(row: row, checked: true)
    for name in ["kettu", "yuyu", "yuyu-code", "yuyu_code", "Yuyu", "yuyu-2"] {
      pick.name = name
      let valid = name == "yuyu-2"
      #expect(McpImportPlan.validName(name) == valid)
      for add in [true, false] {
        let choices = McpImportPlan.choices([pick], add: add, keptNames: [])
        #expect((choices != nil) == valid)
      }
    }
  }
}
