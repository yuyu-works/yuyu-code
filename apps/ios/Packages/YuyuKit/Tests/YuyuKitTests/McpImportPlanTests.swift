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

  @Test func importedRowsAreUncheckedAndVanishedRowsDoNotBlockRemainingImports() throws {
    let importedRow = McpDiscoveryRow(id: "row-linear", name: "linear", spec: McpSpec(json: [:]), sources: [])
    let remainingRow = McpDiscoveryRow(id: "row-notion", name: "notion", spec: McpSpec(json: [:]), sources: [])
    var picks = McpImportPlan.picks(rows: [importedRow, remainingRow], add: false)
    picks[1].checked = false

    let firstChoices = try #require(McpImportPlan.choices(picks, in: [importedRow, remainingRow], add: false, keptNames: []))
    #expect(firstChoices.map(\.id) == ["row-linear"])

    // Even if discovery refreshes and drops importedRow before picks is pruned, visible choices ignore it.
    let keptAfterImport = ["linear"]
    #expect(McpImportPlan.activePicks(picks, in: [remainingRow]).map(\.rowId) == ["row-notion"])
    #expect(McpImportPlan.activePicks(picks, in: [remainingRow]).filter(\.checked).isEmpty)
    #expect(McpImportPlan.choices(picks, in: [remainingRow], add: false, keptNames: keptAfterImport) == nil)

    // Marking the imported batch unchecked prevents re-importing even if discovery refresh has not landed yet.
    let afterMark = McpImportPlan.markImported(firstChoices, in: picks)
    #expect(!afterMark[0].checked)
    #expect(McpImportPlan.choices(afterMark, in: [importedRow, remainingRow], add: false, keptNames: keptAfterImport) == nil)

    // Selecting the remaining visible row still yields a valid choice even while the vanished row sits in stale picks.
    var withRemainingChecked = picks
    withRemainingChecked[1].checked = true
    let nextChoices = try #require(
      McpImportPlan.choices(withRemainingChecked, in: [remainingRow], add: false, keptNames: keptAfterImport)
    )
    #expect(nextChoices.map(\.id) == ["row-notion"])
  }
}
