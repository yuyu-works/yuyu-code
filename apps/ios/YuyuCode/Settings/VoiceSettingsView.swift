import Speech
import SwiftUI
import YuyuKit

/// Device-local Voice input settings: pick between System recognition (on-device preferred) and
/// user's own Volcengine Doubao Speech streaming ASR credentials stored exclusively in Keychain.
struct VoiceSettingsView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    // Two profile changes can arrive in one frame and bring back the same visible id.
    let owner = app.account.pairingAccount
    VoiceSettingsForm(owner: owner)
      .id(ObjectIdentifier(owner)).id(app.account.account?.profile.id).id(ObjectIdentifier(app.account))
  }
}

private struct VoiceSettingsForm: View {
  @Environment(AppModel.self) private var app
  let owner: PairingAccount
  private var current: Bool { owner.isCurrent && owner === app.account.pairingAccount }
  @AppStorage(VoiceInputPreferences.engineKey) private var engineRaw = VoiceInputEngine.system.rawValue
  @AppStorage(VoiceInputPreferences.enablePuncKey) private var enablePunc = true
  @AppStorage(VoiceInputPreferences.enableItnKey) private var enableItn = true
  @AppStorage(VoiceInputPreferences.enableDdcKey) private var enableDdc = true
  @AppStorage(VoiceInputPreferences.enableTwoPassKey) private var enableTwoPass = true

  @State private var authMode: VolcengineAuthMode = .apiKey
  @State private var savedCredentials: VolcengineCredentials? = nil
  @State private var apiKeyInput: String = ""
  @State private var appIdInput: String = ""
  @State private var accessTokenInput: String = ""
  @State private var resourcePreset: ResourceChoice = .doubao2Duration
  @State private var customResourceId: String = ""
  @State private var saveFeedback: String? = nil
  @State private var storeUnavailable = false
  @State private var isTesting = false
  @State private var testOutcome: TestOutcome? = nil
  @State private var consentedLocales: Set<String> = []
  @State private var systemStatusLine: String = ""
  @State private var confirmingClear = false

  private enum ResourceChoice: String, CaseIterable, Identifiable {
    case doubao2Duration = "volc.seedasr.sauc.duration"
    case doubao2Concurrent = "volc.seedasr.sauc.concurrent"
    case doubao1Duration = "volc.bigasr.sauc.duration"
    case doubao1Concurrent = "volc.bigasr.sauc.concurrent"
    case custom = "custom"

    var id: String { rawValue }
  }

  private enum TestOutcome: Equatable {
    case success
    case failure(VolcengineAsrError)
  }

  private var engine: VoiceInputEngine {
    #if DEBUG
      if VoiceSettingsGallery.previewCredentials != nil { return .volcengine }
    #endif
    return VoiceInputEngine(rawValue: engineRaw) ?? .system
  }

  private var effectiveResourceId: String {
    if resourcePreset == .custom {
      let trimmed = customResourceId.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? VolcengineResourcePreset.defaultResourceId : trimmed
    }
    return resourcePreset.rawValue
  }

  private var pendingCredentialsToTest: VolcengineCredentials {
    let resolvedApiKey =
      apiKeyInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? (savedCredentials?.apiKey ?? "")
      : apiKeyInput.trimmingCharacters(in: .whitespacesAndNewlines)
    let resolvedAppId =
      appIdInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? (savedCredentials?.appId ?? "")
      : appIdInput.trimmingCharacters(in: .whitespacesAndNewlines)
    let resolvedToken =
      accessTokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? (savedCredentials?.accessToken ?? "")
      : accessTokenInput.trimmingCharacters(in: .whitespacesAndNewlines)
    return VolcengineCredentials(
      authMode: authMode,
      apiKey: authMode == .apiKey ? resolvedApiKey : "",
      appId: authMode == .appAndToken ? resolvedAppId : "",
      accessToken: authMode == .appAndToken ? resolvedToken : "",
      resourceId: effectiveResourceId
    )
  }

  private var hasUnsavedEdits: Bool {
    !apiKeyInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || !appIdInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || !accessTokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || (savedCredentials != nil
        && (savedCredentials?.authMode != authMode
          || savedCredentials?.effectiveResourceId != effectiveResourceId))
  }

  var body: some View {
    let device = UIDevice.current.model
    Form {
      Section {
        ChoiceRow(
          title: Text("System recognition", tableName: "Yuyu"),
          note: Text("Runs on this \(device) when supported so audio never leaves your device.", tableName: "Yuyu"),
          on: engine == .system
        ) {
          engineRaw = VoiceInputEngine.system.rawValue
        }
        ChoiceRow(
          title: Text("Volcengine (Doubao Speech)", tableName: "Yuyu"),
          note: Text(
            "Real-time streaming with punctuation, number formatting, filler removal and two-pass refinement.",
            tableName: "Yuyu"
          ),
          on: engine == .volcengine
        ) {
          engineRaw = VoiceInputEngine.volcengine.rawValue
        }
      } header: {
        Text("Recognition engine", tableName: "Yuyu")
      } footer: {
        FormFootnoteMark {
          if engine == .system {
            if !systemStatusLine.isEmpty {
              Text(verbatim: systemStatusLine)
            } else {
              Text(
                "Language follows your app language and supports mixed Chinese and English. When a language requires Apple’s servers, you’ll be asked before audio is sent.",
                tableName: "Yuyu"
              )
            }
          } else {
            Text(
              "Audio streams straight from this \(device) to Volcengine and never passes through Yuyu Code servers. Your Volcengine account is billed according to your plan.",
              tableName: "Yuyu"
            )
          }
        }
      }

      if engine == .system && !consentedLocales.isEmpty {
        Section {
          Button(role: .destructive) {
            VoiceInputPreferences.resetAppleServerConsent()
            consentedLocales = []
          } label: {
            Text("Reset Apple server consent", tableName: "Yuyu")
          }
        } footer: {
          FormFootnoteMark {
            Text(
              "You previously allowed Apple’s speech servers for languages without on-device models. Resetting asks again next time.",
              tableName: "Yuyu"
            )
          }
        }
      }

      if engine == .volcengine {
        volcengineCredentialsSection
          .disabled(app.isSample || storeUnavailable || isTesting)
        volcenginePolishSection
        volcengineTestSection
      }
    }
    .formPage(Text("Voice input", tableName: "Yuyu"))
    .onAppear { loadState() }
    .onChange(of: pendingCredentialsToTest) { _, _ in testOutcome = nil }
    .task { await refreshSystemStatus() }
    .confirmationDialog(
      Text("Clear saved Volcengine credentials?", tableName: "Yuyu"),
      isPresented: $confirmingClear,
      titleVisibility: .visible
    ) {
      Button(role: .destructive) {
        clearCredentials()
      } label: {
        Text("Clear credentials", tableName: "Yuyu")
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Your API Key and tokens will be removed from this device’s Keychain.", tableName: "Yuyu")
    }
  }

  private var volcengineCredentialsSection: some View {
    let device = UIDevice.current.model
    return Section {
      Picker(selection: $authMode) {
        Text("API Key", tableName: "Yuyu").tag(VolcengineAuthMode.apiKey)
        Text("App ID + Token", tableName: "Yuyu").tag(VolcengineAuthMode.appAndToken)
      } label: {
        Text("Auth mode", tableName: "Yuyu")
      }

      if authMode == .apiKey {
        if let saved = savedCredentials, !saved.apiKey.isEmpty {
          LabeledContent {
            Text(verbatim: VoiceSecretMask.mask(saved.apiKey))
              .font(Typography.mono(13.5, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
              .accessibilityLabel(Text("API Key saved and masked", tableName: "Yuyu"))
          } label: {
            Text("Saved API Key", tableName: "Yuyu")
          }
        }
        SecureField(
          "",
          text: $apiKeyInput,
          prompt: Text(
            savedCredentials?.apiKey.isEmpty == false
              ? LocalizedStringKey("Enter new API Key to replace")
              : LocalizedStringKey("Paste Volcengine API Key"),
            tableName: "Yuyu"
          )
        )
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .accessibilityLabel(Text("Volcengine API Key", tableName: "Yuyu"))
      } else {
        if let saved = savedCredentials, !saved.appId.isEmpty {
          LabeledContent {
            Text(verbatim: VoiceSecretMask.mask(saved.appId))
              .font(Typography.mono(13.5, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
          } label: {
            Text("Saved App ID", tableName: "Yuyu")
          }
        }
        SecureField(
          "",
          text: $appIdInput,
          prompt: Text(
            savedCredentials?.appId.isEmpty == false
              ? LocalizedStringKey("Enter new App ID to replace")
              : LocalizedStringKey("Paste App ID"),
            tableName: "Yuyu"
          )
        )
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .accessibilityLabel(Text("Volcengine App ID", tableName: "Yuyu"))

        if let saved = savedCredentials, !saved.accessToken.isEmpty {
          LabeledContent {
            Text(verbatim: VoiceSecretMask.mask(saved.accessToken))
              .font(Typography.mono(13.5, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
          } label: {
            Text("Saved Access Token", tableName: "Yuyu")
          }
        }
        SecureField(
          "",
          text: $accessTokenInput,
          prompt: Text(
            savedCredentials?.accessToken.isEmpty == false
              ? LocalizedStringKey("Enter new Access Token to replace")
              : LocalizedStringKey("Paste Access Token"),
            tableName: "Yuyu"
          )
        )
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .accessibilityLabel(Text("Volcengine Access Token", tableName: "Yuyu"))
      }

      Picker(selection: $resourcePreset) {
        Text("Doubao ASR 2.0 · Hourly", tableName: "Yuyu").tag(ResourceChoice.doubao2Duration)
        Text("Doubao ASR 2.0 · Concurrent", tableName: "Yuyu").tag(ResourceChoice.doubao2Concurrent)
        Text("Doubao ASR 1.0 · Hourly", tableName: "Yuyu").tag(ResourceChoice.doubao1Duration)
        Text("Doubao ASR 1.0 · Concurrent", tableName: "Yuyu").tag(ResourceChoice.doubao1Concurrent)
        Text("Custom", tableName: "Yuyu").tag(ResourceChoice.custom)
      } label: {
        Text("Resource ID", tableName: "Yuyu")
      }

      if resourcePreset == .custom {
        TextField(
          "",
          text: $customResourceId,
          prompt: Text(verbatim: VolcengineResourcePreset.defaultResourceId)
        )
        .font(Typography.mono(13.5, relativeTo: .subheadline))
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .accessibilityLabel(Text("Custom Resource ID", tableName: "Yuyu"))
      } else {
        LabeledContent {
          Text(verbatim: resourcePreset.rawValue)
            .font(Typography.mono(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
            .truncationMode(.middle)
        } label: {
          Text("Endpoint ID", tableName: "Yuyu")
        }
      }

      HStack {
        Button {
          saveCredentials()
        } label: {
          Text("Save credentials", tableName: "Yuyu")
            .fontWeight(.medium)
        }
        .disabled(!hasUnsavedEdits || !pendingCredentialsToTest.isConfigured)
        .buttonStyle(.borderless)

        Spacer()

        if savedCredentials?.hasAnySecret == true {
          Button(role: .destructive) {
            confirmingClear = true
          } label: {
            Text("Clear", tableName: "Yuyu")
          }
          .buttonStyle(.borderless)
        }
      }

      if let saveFeedback {
        Text(verbatim: saveFeedback)
          .font(Typography.scaled(12.5, relativeTo: .footnote))
          .foregroundStyle(Palette.control)
      }
    } header: {
      Text("Volcengine credentials", tableName: "Yuyu")
    } footer: {
      FormFootnoteMark {
        Text(
          "Stored only in this \(device)’s Keychain. Used only to authenticate with Volcengine. Excluded from sync, logs and diagnostics.",
          tableName: "Yuyu"
        )
      }
    }
  }

  private var volcenginePolishSection: some View {
    Section {
      Toggle(isOn: $enablePunc) {
        Text("Automatic punctuation", tableName: "Yuyu")
      }
      Toggle(isOn: $enableItn) {
        Text("Number normalization", tableName: "Yuyu")
      }
      Toggle(isOn: $enableDdc) {
        Text("Remove filler words & repetitions", tableName: "Yuyu")
      }
      Toggle(isOn: $enableTwoPass) {
        Text("Two-pass accuracy refinement", tableName: "Yuyu")
      }
    } header: {
      Text("Polish and correction", tableName: "Yuyu")
    } footer: {
      FormFootnoteMark {
        Text(
          "Enabled by default on Volcengine’s optimized streaming endpoint (bigmodel_async) for cleaner punctuation, numbers, and final sentence correction.",
          tableName: "Yuyu"
        )
      }
    }
  }

  private var volcengineTestSection: some View {
    Section {
      Button {
        runTest()
      } label: {
        HStack(spacing: 8) {
          if isTesting {
            ProgressView().controlSize(.small)
          } else {
            Image(icon: .test)
              .font(Typography.icon(16, .medium))
          }
          Text(
            isTesting
              ? LocalizedStringKey("Testing connection…")
              : LocalizedStringKey("Test credentials"),
            tableName: "Yuyu"
          )
        }
      }
      .disabled(
        !app.account.pairingAccount.allowsCloudVoice || isTesting || !pendingCredentialsToTest.isConfigured
          || app.isSample || storeUnavailable)

      if let testOutcome {
        switch testOutcome {
        case .success:
          VStack(alignment: .leading, spacing: 4) {
            Label {
              Text("Connection verified", tableName: "Yuyu")
                .fontWeight(.medium)
            } icon: {
              Image(icon: .checkCircle)
            }
            .foregroundStyle(Palette.success)

          }
        case .failure(let error):
          VStack(alignment: .leading, spacing: 6) {
            Label {
              Text(verbatim: VoiceIssueText.volcengineMessage(for: error))
                .font(Typography.scaled(13, relativeTo: .footnote))
            } icon: {
              Image(icon: .alertCircle)
            }
            .foregroundStyle(Palette.dangerStrong)

            Button {
              engineRaw = VoiceInputEngine.system.rawValue
            } label: {
              Text("Switch to system recognition", tableName: "Yuyu")
                .font(Typography.scaled(13, .medium, relativeTo: .footnote))
            }
            .foregroundStyle(Palette.control)
          }
        }
      }
    } header: {
      Text("Verification", tableName: "Yuyu")
    } footer: {
      FormFootnoteMark {
        if !app.account.pairingAccount.allowsCloudVoice {
          Text(verbatim: VoiceIssueText.message(for: .cloudVoiceBlocked))
        } else {
          Text(
            "Sends a 0.6-second built-in test clip directly to Volcengine to verify your credentials and account quota.",
            tableName: "Yuyu"
          )
        }
      }
    }
  }

  // MARK: - Persistence & testing

  private func loadState() {
    consentedLocales = VoiceInputPreferences.consentedAppleServerLocales()
    #if DEBUG
      if let preview = VoiceSettingsGallery.previewCredentials {
        storeUnavailable = true
        savedCredentials = preview
        authMode = preview.authMode
        applyResourceSelection(preview.effectiveResourceId)
        return
      }
    #endif
    guard !app.isSample else { return }
    do {
      guard let loaded = try VoiceInputSecretStore().load() else { return }
      savedCredentials = loaded
      authMode = loaded.authMode
      applyResourceSelection(loaded.effectiveResourceId)
    } catch {
      storeUnavailable = true
      saveFeedback = String(localized: "Couldn’t read credentials from Keychain.", table: "Yuyu")
    }
  }

  private func applyResourceSelection(_ resourceId: String) {
    if let preset = ResourceChoice(rawValue: resourceId), preset != .custom {
      resourcePreset = preset
      customResourceId = ""
    } else {
      resourcePreset = .custom
      customResourceId = resourceId
    }
  }

  private func saveCredentials() {
    let creds = pendingCredentialsToTest
    guard current, creds.isConfigured && !app.isSample && !storeUnavailable else { return }
    do {
      try VoiceInputSecretStore().save(creds)
      savedCredentials = creds.hasAnySecret ? creds : nil
      apiKeyInput = ""
      appIdInput = ""
      accessTokenInput = ""
      testOutcome = nil
      saveFeedback = String(localized: "Saved securely in Keychain.", table: "Yuyu")
    } catch {
      saveFeedback = String(localized: "Couldn't save credentials to Keychain.", table: "Yuyu")
    }
  }

  private func clearCredentials() {
    guard current, !app.isSample && !storeUnavailable else { return }
    do {
      try VoiceInputSecretStore().clear()
    } catch {
      saveFeedback = String(localized: "Couldn’t remove credentials from Keychain.", table: "Yuyu")
      return
    }
    savedCredentials = nil
    apiKeyInput = ""
    appIdInput = ""
    accessTokenInput = ""
    testOutcome = nil
    saveFeedback = String(localized: "Credentials removed from this device.", table: "Yuyu")
  }

  private func runTest() {
    guard current, owner.allowsCloudVoice else { return }
    let creds = pendingCredentialsToTest
    guard creds.isConfigured && !app.isSample && !storeUnavailable else { return }
    isTesting = true
    testOutcome = nil
    Task {
      defer { isTesting = false }
      let polish = VolcenginePolishOptions(
        enablePunctuation: enablePunc,
        enableItn: enableItn,
        enableDisfluencyCorrection: enableDdc,
        enableTwoPass: enableTwoPass
      )
      do {
        _ = try await VolcengineAsrClient.testCredentials(creds, polish: polish, account: owner)
        if current && owner.allowsCloudVoice { testOutcome = .success }
      } catch let err as VolcengineAsrError {
        if current && owner.allowsCloudVoice { testOutcome = .failure(err) }
      } catch {
        if current && owner.allowsCloudVoice {
          testOutcome = .failure(VolcengineAsrError(kind: .network, message: error.localizedDescription))
        }
      }
    }
  }

  @available(iOS 26.0, *)
  private func canUseSpeechAnalyzer(for locale: Locale) async -> Bool {
    guard SpeechTranscriber.isAvailable,
      let resolved = await SpeechTranscriber.supportedLocale(equivalentTo: locale)
    else { return false }
    // Without downloads, support for a language only helps if its model is already installed.
    if app.account.pairingAccount.allowsCloudVoice { return true }
    let transcriber = SpeechTranscriber(locale: resolved, preset: .progressiveTranscription)
    if case .installed = await AssetInventory.status(forModules: [transcriber]) { return true }
    return false
  }

  private func refreshSystemStatus() async {
    let locale = VoiceLanguageResolver.recognitionLocale(appLanguage: app.language)
    if #available(iOS 26.0, *), await canUseSpeechAnalyzer(for: locale) {
      systemStatusLine = String(
        localized: "On-device SpeechAnalyzer is available for the current app language. Audio stays on this device.",
        table: "Yuyu"
      )
      return
    }
    if let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition {
      systemStatusLine = String(
        localized:
          "On-device speech recognition is supported for the current app language. Audio stays on this device.",
        table: "Yuyu"
      )
    } else if !app.account.pairingAccount.allowsCloudVoice {
      systemStatusLine = VoiceIssueText.message(for: .cloudVoiceBlocked)
    } else {
      systemStatusLine = String(
        localized:
          "On-device recognition isn’t available for this language. You’ll be asked before audio is sent to Apple’s servers.",
        table: "Yuyu"
      )
    }
  }
}

#if DEBUG
  /// Debug-only gallery fixture for capturing masked Volcengine credentials screenshots.
  enum VoiceSettingsGallery {
    static var previewCredentials: VolcengineCredentials? {
      guard UserDefaults.standard.string(forKey: "KettuGalleryPage") == "voice" else { return nil }
      return VolcengineCredentials(
        authMode: .apiKey,
        apiKey: "volc-demo-masked-key-8a4f",
        resourceId: VolcengineResourcePreset.defaultResourceId
      )
    }
  }
#endif
