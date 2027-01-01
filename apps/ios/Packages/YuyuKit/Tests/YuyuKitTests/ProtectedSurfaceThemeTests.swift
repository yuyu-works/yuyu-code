import Foundation
import Testing

@testable import YuyuKit

struct ProtectedSurfaceThemeTests {
  private static func iosAppRoot() -> URL {
    URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()  // ProtectedSurfaceThemeTests.swift -> YuyuKitTests
      .deletingLastPathComponent()  // YuyuKitTests -> Tests
      .deletingLastPathComponent()  // Tests -> YuyuKit
      .deletingLastPathComponent()  // YuyuKit -> Packages
      .deletingLastPathComponent()  // Packages -> apps/ios
      .appendingPathComponent("YuyuCode", isDirectory: true)
  }

  private static func source(_ relativePath: String) throws -> String {
    try String(contentsOf: iosAppRoot().appendingPathComponent(relativePath), encoding: .utf8)
  }

  // MARK: - Pure policy unit tests

  @Test func protectedSurfaceIgnoresMaliciousThirdPartyThemeFontsAndColors() {
    let maliciousFonts = YuyuProtectedThemePolicy.FontFamilies(
      ui: "EvilSpoofUI",
      prose: "EvilSpoofProse",
      code: "EvilRmToLsMono",
      heading: "EvilHeading"
    )

    // Protected surfaces must drop every third-party font family so glyphs cannot spoof commands.
    let protectedFonts = YuyuProtectedThemePolicy.resolveFontFamilies(maliciousFonts, protected: true)
    #expect(protectedFonts == .builtIn)
    #expect(protectedFonts.ui == nil)
    #expect(protectedFonts.prose == nil)
    #expect(protectedFonts.code == nil)
    #expect(protectedFonts.heading == nil)

    // Non-protected surfaces continue to honor the user's chosen theme fonts.
    let regularFonts = YuyuProtectedThemePolicy.resolveFontFamilies(maliciousFonts, protected: false)
    #expect(regularFonts == maliciousFonts)

    // Single-family helper and color override helper behave identically.
    #expect(YuyuProtectedThemePolicy.effectiveFontFamily("EvilRmToLsMono", protected: true) == nil)
    #expect(YuyuProtectedThemePolicy.effectiveFontFamily("EvilRmToLsMono", protected: false) == "EvilRmToLsMono")

    let spoofedColor = "#00FF00"
    #expect(YuyuProtectedThemePolicy.effectiveColorOverride(spoofedColor, protected: true) == nil)
    #expect(YuyuProtectedThemePolicy.effectiveColorOverride(spoofedColor, protected: false) == spoofedColor)

    // Custom radii are also bypassed on protected surfaces.
    #expect(YuyuProtectedThemePolicy.allowsThemeRadii(protected: true) == false)
    #expect(YuyuProtectedThemePolicy.allowsThemeRadii(protected: false) == true)
  }

  // MARK: - Source-reading guards for shared typography, palette, and approval surfaces

  @Test func typographyAndPaletteConsultProtectedSurfacePolicy() throws {
    let typography = try Self.source("Theme/Typography.swift")
    #expect(typography.contains("YuyuProtectedThemePolicy.resolveFontFamilies"))
    #expect(typography.contains("protected: Bool = false"))
    #expect(typography.contains("@Environment(\\.yuyuProtectedSurface)"))
    #expect(typography.contains("func yuyuFont(_ role: Typography.Role)"))

    let palette = try Self.source("Theme/Palette.swift")
    #expect(palette.contains("YuyuProtectedSurfaceTrait"))
    #expect(palette.contains("YuyuProtectedThemePolicy.effectiveColorOverride"))
    #expect(palette.contains("YuyuProtectedThemePolicy.allowsThemeRadii"))
  }

  @Test func sharedApprovalBuildingBlocksEnforceProtectedSurfaceAndFonts() throws {
    let cardParts = try Self.source("Session/CardParts.swift")
    let requestCardIdx = try #require(cardParts.range(of: "func requestCard()"))
    let requestCardSlice = String(cardParts[requestCardIdx.lowerBound...].prefix(360))
    #expect(requestCardSlice.contains(".yuyuProtectedSurface()"))

    let sheetParts = try Self.source("Common/SheetParts.swift")
    let dockIdx = try #require(sheetParts.range(of: "struct AnswerDock"))
    let dockSlice = String(sheetParts[dockIdx.lowerBound...].prefix(1300))
    #expect(dockSlice.contains(".yuyuProtectedSurface()"))
    #expect(dockSlice.contains(".yuyuFont("))

    let answerParts = try Self.source("Requests/AnswerParts.swift")
    let askCardIdx = try #require(answerParts.range(of: "struct AskCard"))
    let askCardSlice = String(answerParts[askCardIdx.lowerBound...].prefix(1400))
    #expect(askCardSlice.contains(".yuyuProtectedSurface()"))
    let askCodeIdx = try #require(answerParts.range(of: "private func words(_ drawn: String)"))
    let askCodeSlice = String(answerParts[askCodeIdx.lowerBound...].prefix(260))
    #expect(askCodeSlice.contains("protected: true"))
    let subjectDrawerIdx = try #require(answerParts.range(of: "struct SubjectDrawer"))
    let subjectDrawerSlice = String(answerParts[subjectDrawerIdx.lowerBound...].prefix(4000))
    #expect(subjectDrawerSlice.contains("protected: true"))
    #expect(subjectDrawerSlice.contains(".yuyuProtectedSurface()"))

    let controls = try Self.source("Common/Controls.swift")
    #expect(controls.contains("@Environment(\\.yuyuProtectedSurface) private var protectedSurface"))

    let kitParts = try Self.source("Common/KitParts.swift")
    #expect(kitParts.contains(".yuyuFont(.pill)"))
    #expect(kitParts.contains(".yuyuFont(.scaled(14, relativeTo: .subheadline))"))
  }

  @Test func allApprovalSurfacesAreProtectedEitherDirectlyOrViaSharedContainers() throws {
    // Shared containers (.requestCard() / AnswerDock / AskCard) protect these cards automatically:
    let viaSharedContainers: [(file: String, marker: String)] = [
      ("Bots/BotThreadCards.swift", ".requestCard()"),
      ("Session/McpChangeCards.swift", ".requestCard()"),
      ("Session/ExtensionChangeCards.swift", ".requestCard()"),
      ("Session/ProjectMcpCard.swift", ".requestCard()"),
      ("Session/DeviceAccessCard.swift", ".requestCard()"),
      ("Routines/RoutineChangeCards.swift", ".requestCard()"),
      ("Session/PublishCard.swift", ".requestCard()"),
      ("Session/WorkflowCards.swift", ".requestCard()"),
      ("Tasks/TaskDock.swift", "AnswerDock"),
    ]
    for item in viaSharedContainers {
      let src = try Self.source(item.file)
      #expect(src.contains(item.marker), "\(item.file) must stay wrapped in protected \(item.marker)")
    }

    // The workflow suggestion has its own frame. A protected details sheet alone is not enough.
    let suggestion = try Self.source("Workflows/SuggestionCard.swift")
    let start = try #require(suggestion.range(of: "private var pending: some View"))
    let end = try #require(suggestion[start.upperBound...].range(of: "private var more: some View"))
    let pending = suggestion[start.upperBound..<end.lowerBound]
    #expect(pending.contains("SuggestionAnswers("))
    #expect(pending.contains(".yuyuProtectedSurface()"))

    // Standalone approval views that do not use .requestCard() / AnswerDock must attach .yuyuProtectedSurface():
    let directProtectedViews: [(file: String, anchor: String)] = [
      ("Overview/OverviewAnswerPage.swift", "struct OverviewAnswerPage"),
      ("Swarm/SwarmLanesView.swift", "private func approvalPopover"),
      ("Bots/BotChatView.swift", "struct BotWorkApprovalDock"),
      ("Bots/BotThreadCardsV2.swift", "private struct BotAskCard"),
      ("Bots/BotThreadCardsV2.swift", "struct BotChannelReplyCard"),
      ("Bots/BotThreadCardsV2.swift", "private struct BotReplyEditor"),
      ("Bots/BotThreadCardsV2.swift", "private var permissionSummaryCard"),
      ("Bots/BotWorkPage.swift", "struct BotWaitCard"),
      ("Session/SubSessions.swift", "private func request(_ summary: SessionSummary"),
      ("Marketplace/WorkflowPage.swift", "private func approvalBar"),
      ("Tasks/TaskDocumentScreen.swift", "private struct TaskReviewBar"),
      ("Marketplace/PluginInstall.swift", "struct PluginConsentSheet"),
    ]
    for item in directProtectedViews {
      let src = try Self.source(item.file)
      let range = try #require(src.range(of: item.anchor), "Missing \(item.anchor) in \(item.file)")
      let window = String(src[range.lowerBound...].prefix(8000))
      #expect(
        window.contains(".yuyuProtectedSurface("),
        "\(item.file) (\(item.anchor)) must apply .yuyuProtectedSurface()"
      )
    }
  }

  @Test func sshTargetsElicitationUrlAndHostKeyFingerprintsUseProtectedFonts() throws {
    let sshCards = try Self.source("Session/SshSessionCards.swift")
    let chipStart = try #require(sshCards.range(of: "private struct SshTargetChip:")).lowerBound
    let chipEnd = try #require(sshCards[chipStart...].range(of: "private struct SshAccessLevelPill:")).lowerBound
    let chipSlice = String(sshCards[chipStart..<chipEnd])
    #expect(chipSlice.contains(".yuyuFont(.mono(11.5, relativeTo: .caption2, weight: .semibold))"))
    #expect(chipSlice.contains(".yuyuFont(.mono(11, relativeTo: .caption2))"))
    #expect(chipSlice.contains(".yuyuFont(.mono(10.5, relativeTo: .caption2))"))
    #expect(chipSlice.contains(".yuyuFont(.scaled(9.5, .bold, relativeTo: .caption2))"))
    #expect(!chipSlice.contains(".font(Typography.mono("))
    #expect(!chipSlice.contains(".font(Typography.scaled("))

    let elicitation = try Self.source("Session/ElicitationCards.swift")
    let urlStart = try #require(elicitation.range(of: "struct ElicitationLinkCard:")).lowerBound
    let urlEnd = try #require(elicitation[urlStart...].range(of: "struct ElicitationLine:")).lowerBound
    let urlSlice = String(elicitation[urlStart..<urlEnd])
    #expect(urlSlice.contains("Text(verbatim: url).yuyuFont(.mono(12, relativeTo: .caption))"))
    #expect(!urlSlice.contains(".font(Typography.mono("))

    let sshServers = try Self.source("Hosts/SshServersPage.swift")
    let keyStart = try #require(sshServers.range(of: "struct SshKeyBody:")).lowerBound
    let keyEnd = try #require(sshServers[keyStart...].range(of: "struct SetAnswerLabel:")).lowerBound
    let keySlice = String(sshServers[keyStart..<keyEnd])
    #expect(keySlice.contains(".yuyuProtectedSurface()"))
    #expect(keySlice.contains(".yuyuFont(.mono(13, relativeTo: .footnote))"))
    #expect(keySlice.contains(".yuyuFont(.scaled(14.5, relativeTo: .subheadline))"))
    #expect(keySlice.contains("Typography.mono(12, relativeTo: .footnote, protected: true)"))
    #expect(!keySlice.contains(".font(Typography.mono(13"))
    #expect(!keySlice.contains(".font(Typography.scaled("))
  }
}
