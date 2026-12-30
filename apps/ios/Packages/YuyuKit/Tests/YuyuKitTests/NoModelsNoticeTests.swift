import Testing

@testable import YuyuKit

@Suite struct NoModelsNoticeTests {
  @Test func effortWithoutModelsShowsOrdinaryNoticeOnCurrentAndUnknownHosts() {
    let effortOption = ConfigOption(
      id: "thought_level",
      name: "Reasoning effort",
      description: nil,
      category: .thoughtLevel,
      type: "select",
      value: .string("medium"),
      choices: [
        ConfigOption.Choice(value: "low", name: "Low"),
        ConfigOption.Choice(value: "medium", name: "Medium"),
      ]
    )
    #expect(effortOption.effortDial.stops.count == 2)

    for version in ["0.2.19", "0.2.20", "1.0.0", "0.0.0", "v0.0.0", "", nil] as [String?] {
      let notice = ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        agentId: "openclaw",
        hostVersion: version
      )
      #expect(notice == .agentManaged)
    }
  }

  @Test func openClawOnOlderHostShowsUpdateNoticeAcrossProfilesAndHarnessId() {
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        agentId: "openclaw",
        hostVersion: "0.2.18"
      ) == .updateHost
    )
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        agentId: "openclaw~work",
        hostVersion: "0.2.17"
      ) == .updateHost
    )
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        agentId: "custom-openclaw",
        harnessId: "openclaw",
        hostVersion: "v0.2.14"
      ) == .updateHost
    )
  }

  @Test func nonOpenClawOnOlderHostUsesOrdinaryNotice() {
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        agentId: "codex",
        hostVersion: "0.2.18"
      ) == .agentManaged
    )
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        agentId: "claude-code~work",
        hostVersion: "0.2.14"
      ) == .agentManaged
    )
  }

  @Test func loadingOfflineSignedOutOfficialDisabledAndAvailableModelsSuppressNotice() {
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: true,
        agentId: "openclaw",
        hostVersion: "0.2.18"
      ) == .none
    )
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        loading: true,
        agentId: "openclaw",
        hostVersion: "0.2.18"
      ) == .none
    )
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        online: false,
        agentId: "openclaw",
        hostVersion: "0.2.18"
      ) == .none
    )
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        signedOut: true,
        agentId: "openclaw",
        hostVersion: "0.2.18"
      ) == .none
    )
    #expect(
      ModelPickerNoModelsNotice.resolve(
        hasModels: false,
        officialDisabled: true,
        agentId: "openclaw",
        hostVersion: "0.2.18"
      ) == .none
    )
  }

  @Test func loadFailureSuppressesNoticeForEveryAgentAndHostVersion() {
    for (agentId, version, expectedWhenLoaded) in [
      ("claude-code", "0.2.19", ModelPickerNoModelsNotice.agentManaged),
      ("codex", "0.2.19", ModelPickerNoModelsNotice.agentManaged),
      ("openclaw", "0.2.19", ModelPickerNoModelsNotice.agentManaged),
      ("openclaw", "0.2.18", ModelPickerNoModelsNotice.updateHost),
    ] {
      #expect(
        ModelPickerNoModelsNotice.resolve(
          hasModels: false,
          loadFailed: true,
          agentId: agentId,
          hostVersion: version
        ) == .none
      )
      #expect(
        ModelPickerNoModelsNotice.resolve(
          hasModels: false,
          loadFailed: false,
          agentId: agentId,
          hostVersion: version
        ) == expectedWhenLoaded
      )
    }
  }
}
