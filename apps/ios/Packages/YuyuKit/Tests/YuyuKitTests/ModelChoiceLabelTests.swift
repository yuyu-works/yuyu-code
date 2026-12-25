import Foundation
import Testing

@testable import YuyuKit

@Suite struct ModelChoiceLabelTests {
  private let deepSeekProvider = HostModelProvider(
    id: "prov-deepseek",
    name: "DeepSeek",
    endpoints: ProviderEndpoints(
      anthropic: "https://api.deepseek.com/anthropic",
      chat: "https://api.deepseek.com/v1"
    ),
    models: [
      ProviderModel(
        id: "deepseek-chat",
        name: "DeepSeek V3",
        reasoning: true,
        reasoningLevels: ["low", "medium", "high"],
        enabled: true,
        source: .custom
      )
    ]
  )

  private var claudeOptions: AgentOptions {
    AgentOptions(
      agentId: "claude-code",
      config: [
        ConfigOption(
          id: "model",
          name: "Model",
          category: .model,
          type: "select",
          value: .string("claude-sonnet-4-6"),
          choices: [
            ConfigOption.Choice(value: "claude-sonnet-4-6", name: "Sonnet 4.6"),
            ConfigOption.Choice(value: "claude-opus-4-6", name: "Opus 4.6"),
          ]
        ),
        ConfigOption(
          id: "thought_level",
          name: "Effort",
          category: .thoughtLevel,
          type: "select",
          value: .string("medium"),
          choices: [
            ConfigOption.Choice(value: "low", name: "Low"),
            ConfigOption.Choice(value: "medium", name: "Medium"),
            ConfigOption.Choice(value: "high", name: "High"),
          ]
        ),
      ],
      remembered: [:],
      observedAt: 0
    )
  }

  @Test func formatsActiveDeletedOfficialAndUnknownModelsWithoutPrefixLeak() {
    let encodedActive = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-deepseek", modelId: "deepseek-chat")
    let encodedDeleted = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-removed", modelId: "deepseek-reasoner")

    let activeLabel = AgentProviderRouting.formatModelChoiceLabel(
      agentId: "claude-code",
      rawValue: encodedActive,
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider]
    )
    #expect(activeLabel == "DeepSeek · DeepSeek V3")
    #expect(activeLabel?.contains("kettu-provider:") == false)

    let activeWithoutProvider = AgentProviderRouting.formatModelChoiceLabel(
      agentId: "claude-code",
      rawValue: encodedActive,
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider],
      includeProvider: false
    )
    #expect(activeWithoutProvider == "DeepSeek V3")

    let deletedLabel = AgentProviderRouting.formatModelChoiceLabel(
      agentId: "claude-code",
      rawValue: encodedDeleted,
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider]
    )
    #expect(deletedLabel == "deepseek-reasoner")
    #expect(deletedLabel?.contains("kettu-provider:") == false)

    let officialLabel = AgentProviderRouting.formatModelChoiceLabel(
      agentId: "claude-code",
      rawValue: "claude-sonnet-4-6",
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider]
    )
    #expect(officialLabel == "Sonnet 4.6")
    #expect(officialLabel?.contains("kettu-provider:") == false)

    let unknownLabel = AgentProviderRouting.formatModelChoiceLabel(
      agentId: "claude-code",
      rawValue: "custom-unlisted-model",
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider]
    )
    #expect(unknownLabel == "custom-unlisted-model")
    #expect(unknownLabel?.contains("kettu-provider:") == false)

    #expect(
      AgentProviderRouting.formatModelChoiceLabel(
        agentId: "claude-code", rawValue: nil, agentOptions: [claudeOptions], providers: [deepSeekProvider]
      ) == nil
    )
    #expect(
      AgentProviderRouting.formatModelChoiceLabel(
        agentId: "claude-code", rawValue: "   ", agentOptions: [claudeOptions], providers: [deepSeekProvider]
      ) == nil
    )
  }

  @Test func formatsReasoningEffortLabelsForOfficialActiveAndDeletedProviderModels() {
    let encodedActive = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-deepseek", modelId: "deepseek-chat")
    let encodedDeleted = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-removed", modelId: "deepseek-reasoner")

    #expect(
      AgentProviderRouting.formatEffortChoiceLabel(
        agentId: "claude-code",
        modelRawValue: "claude-sonnet-4-6",
        effortRawValue: "high",
        agentOptions: [claudeOptions],
        providers: [deepSeekProvider]
      ) == "High"
    )
    #expect(
      AgentProviderRouting.formatEffortChoiceLabel(
        agentId: "claude-code",
        modelRawValue: encodedActive,
        effortRawValue: "high",
        agentOptions: [],
        providers: [deepSeekProvider]
      ) == "High"
    )
    #expect(
      AgentProviderRouting.formatEffortChoiceLabel(
        agentId: "claude-code",
        modelRawValue: encodedDeleted,
        effortRawValue: "high",
        agentOptions: [],
        providers: []
      ) == "High"
    )
    #expect(
      AgentProviderRouting.formatEffortChoiceLabel(
        agentId: "claude-code",
        modelRawValue: encodedActive,
        effortRawValue: nil,
        agentOptions: [claudeOptions],
        providers: [deepSeekProvider]
      ) == nil
    )
  }

  @Test func replacesEmbeddedProviderChoicesInDiagnosticText() {
    let active = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-deepseek", modelId: "deepseek-chat")
    let deleted = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-removed", modelId: "qwen-max")
    let raw =
      "Claude Code with \"\(active)\" is not in this task's Auto candidate pool "
      + "(allowed: claude-code:\(active), opencode:\(deleted))."

    let formatted = AgentProviderRouting.formatProviderChoicesInText(raw, providers: [deepSeekProvider])
    #expect(
      formatted
        == "Claude Code with \"DeepSeek · DeepSeek V3\" is not in this task's Auto candidate pool "
        + "(allowed: claude-code:DeepSeek · DeepSeek V3, opencode:qwen-max)."
    )
    #expect(!formatted.contains("kettu-provider:"))
  }

  @Test func modelPickerIncludesStoredProviderChoiceAndLeavesStoredBytesUntouchedWhenIdle() {
    let storedActive = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-deepseek", modelId: "deepseek-chat")
    let storedDeleted = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-removed", modelId: "deepseek-reasoner")
    let officialChoices = claudeOptions.config.first(where: { $0.category == .model })?.choices ?? []

    // 1. Stored active provider choice is injected into Picker choices with readable label and exact stored tag.
    let activeChoices = AgentProviderRouting.modelPickerChoices(
      listed: officialChoices,
      currentValue: storedActive,
      agentId: "claude-code",
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider]
    )
    let matchedActive = activeChoices.first(where: { $0.value == storedActive })
    #expect(matchedActive != nil)
    #expect(matchedActive?.name == "DeepSeek · DeepSeek V3")
    #expect(matchedActive?.name.contains("kettu-provider:") == false)
    #expect(Array((matchedActive?.value ?? "").utf8) == Array(storedActive.utf8))

    // 2. Even when official choices are empty (e.g. officialDisabled) or provider is deleted, Picker still shows current value.
    let deletedOnlyChoices = AgentProviderRouting.modelPickerChoices(
      listed: [],
      currentValue: storedDeleted,
      agentId: "claude-code",
      agentOptions: [],
      providers: [deepSeekProvider]
    )
    #expect(deletedOnlyChoices.count == 1)
    #expect(deletedOnlyChoices.first?.name == "deepseek-reasoner")
    #expect(deletedOnlyChoices.first?.name.contains("kettu-provider:") == false)
    #expect(Array((deletedOnlyChoices.first?.value ?? "").utf8) == Array(storedDeleted.utf8))

    // 3. Opening BotSettingsView / NewBotPage and leaving untouched preserves the stored value byte-for-byte.
    var persistedModel: String? = storedActive
    var saveCount = 0
    switch AgentProviderRouting.nextPickedModelValue(current: persistedModel, pickedTag: storedActive) {
    case .unchanged:
      break
    case .changed(let next):
      persistedModel = next
      saveCount += 1
    }
    #expect(saveCount == 0)
    #expect(persistedModel == storedActive)
    #expect(Array((persistedModel ?? "").utf8) == Array(storedActive.utf8))

    // 4. Explicit user change to another model or Agent default ("") still emits the expected update.
    let changed = AgentProviderRouting.nextPickedModelValue(current: persistedModel, pickedTag: "claude-sonnet-4-6")
    #expect(changed == .changed("claude-sonnet-4-6"))
    let cleared = AgentProviderRouting.nextPickedModelValue(current: persistedModel, pickedTag: "")
    #expect(cleared == .changed(nil))
  }

  @Test func selectableModelChoicesListsBoundProvidersSkipsDisabledOfficialAndRetainsDeletedCurrent() {
    let encodedActive = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-deepseek", modelId: "deepseek-chat")
    let encodedDeleted = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-removed", modelId: "deepseek-reasoner")
    let enabledConfig = AgentProvidersConfig(
      bindings: [AgentProviderBinding(providerId: "prov-deepseek", mainModel: "deepseek-chat")],
      officialDisabled: false
    )
    let disabledConfig = AgentProvidersConfig(
      bindings: [AgentProviderBinding(providerId: "prov-deepseek", mainModel: "deepseek-chat")],
      officialDisabled: true
    )

    // Blank New Bot lists bound provider models ahead of official models.
    let fresh = AgentProviderRouting.selectableModelChoices(
      agentId: "claude-code",
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider],
      config: enabledConfig,
      currentValue: nil
    )
    #expect(fresh.map(\.value) == [encodedActive, "claude-sonnet-4-6", "claude-opus-4-6"])
    #expect(fresh.first?.name == "DeepSeek · DeepSeek V3")

    // After switching away to an official model, the bound provider model stays selectable to switch back.
    let afterOfficial = AgentProviderRouting.selectableModelChoices(
      agentId: "claude-code",
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider],
      config: enabledConfig,
      currentValue: "claude-sonnet-4-6"
    )
    #expect(afterOfficial.contains(where: { $0.value == encodedActive && $0.name == "DeepSeek · DeepSeek V3" }))

    // When official models are disabled, official choices are omitted while a deleted current model stays at the top.
    let disabled = AgentProviderRouting.selectableModelChoices(
      agentId: "claude-code",
      agentOptions: [claudeOptions],
      providers: [deepSeekProvider],
      config: disabledConfig,
      currentValue: encodedDeleted
    )
    #expect(disabled.map(\.value) == [encodedDeleted, encodedActive])
    #expect(disabled.map(\.name) == ["deepseek-reasoner", "DeepSeek · DeepSeek V3"])
  }

  @Test func formatProviderChoicesInTextHandlesCjkPunctuationBracketsBackticksAndDollarNames() {
    let active = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-deepseek", modelId: "deepseek-chat")
    let deleted = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-removed", modelId: "qwen-max")
    let complex = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-removed", modelId: "org/qwen2.5:7b_instruct@2026+fast")
    let dollarProvider = HostModelProvider(
      id: "prov-dollar",
      name: "Pay$1",
      endpoints: ProviderEndpoints(anthropic: "https://api.example.com/anthropic"),
      models: [ProviderModel(id: "m1", name: "Model$&Pro", enabled: true, source: .custom)]
    )
    let dollarToken = AgentProviderRouting.encodeProviderModelChoice(
      providerId: "prov-dollar", modelId: "m1")
    let providers = [deepSeekProvider, dollarProvider]

    #expect(
      AgentProviderRouting.formatProviderChoicesInText("\(active)不在候选池中", providers: providers)
        == "DeepSeek · DeepSeek V3不在候选池中")
    #expect(
      AgentProviderRouting.formatProviderChoicesInText("\u{201C}\(active)\u{201D}不在候选池中", providers: providers)
        == "\u{201C}DeepSeek · DeepSeek V3\u{201D}不在候选池中")
    #expect(
      AgentProviderRouting.formatProviderChoicesInText("（可用：\(active)，\(deleted)）", providers: providers)
        == "（可用：DeepSeek · DeepSeek V3，qwen-max）")
    #expect(
      AgentProviderRouting.formatProviderChoicesInText("可用：\(active)、\(deleted)。", providers: providers)
        == "可用：DeepSeek · DeepSeek V3、qwen-max。")
    #expect(
      AgentProviderRouting.formatProviderChoicesInText("[\(active)] {\(deleted)} `\(active)`", providers: providers)
        == "[DeepSeek · DeepSeek V3] {qwen-max} `DeepSeek · DeepSeek V3`")
    #expect(
      AgentProviderRouting.formatProviderChoicesInText("\(active)\(deleted)", providers: providers)
        == "DeepSeek · DeepSeek V3qwen-max")
    #expect(
      AgentProviderRouting.formatProviderChoicesInText(
        "(\(complex).) \(complex): \(complex)! \(complex)?", providers: providers)
        == "(org/qwen2.5:7b_instruct@2026+fast.) org/qwen2.5:7b_instruct@2026+fast: org/qwen2.5:7b_instruct@2026+fast! org/qwen2.5:7b_instruct@2026+fast?")
    #expect(
      AgentProviderRouting.formatProviderChoicesInText("Using \(dollarToken).", providers: providers)
        == "Using Pay$1 · Model$&Pro.")
  }
}
