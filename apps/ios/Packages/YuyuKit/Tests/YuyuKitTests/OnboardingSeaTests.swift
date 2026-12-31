import CoreGraphics
import Foundation
import Testing
import YuyuKit

@Suite("OnboardingSea")
struct OnboardingSeaTests {
  private static var iosRoot: URL {
    URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
  }

  @Test func eachPageUsesTheAssignedSeaScene() {
    #expect(OnboardingSeaPage.welcome.sea == .arrive)
    #expect(OnboardingSeaPage.choose.sea == .light)
    #expect(OnboardingSeaPage.signIn.sea == .calm)
    #expect(OnboardingSeaPage.deviceLimit.sea == .calm)
    #expect(OnboardingSeaPage.computers.sea == .calm)
    #expect(OnboardingSeaPage.install.sea == .calm)
    #expect(OnboardingSeaPage.notifications.sea == .calm)
    #expect(OnboardingSeaPage.localNetwork.sea == .calm)
    #expect(OnboardingSeaPage.scan.sea == .calm)
    #expect(OnboardingSeaPage.addedHost.sea == .harbor)
  }

  @Test func placementCoversEveryStageAndKeepsBoatsWhole() {
    #expect(OnboardingSea.arrive.placement(in: .zero) == .zero)
    #expect(OnboardingSea.light.placement(in: CGSize(width: -10, height: 100)) == .zero)

    let viewports: [CGSize] = [
      CGSize(width: 372, height: 398),
      CGSize(width: 354, height: 356),
      CGSize(width: 392, height: 390),
      CGSize(width: 327, height: 220),
      CGSize(width: 272, height: 177),
      CGSize(width: 512, height: 418),
      CGSize(width: 512, height: 223),
      CGSize(width: 512, height: 79),
      CGSize(width: 372, height: 210),
      CGSize(width: 354, height: 165),
      CGSize(width: 354, height: 125),
      CGSize(width: 327, height: 126),
      CGSize(width: 327, height: 61),
      CGSize(width: 272, height: 107),
      CGSize(width: 512, height: 193),
      CGSize(width: 372, height: 330),
      CGSize(width: 402, height: 330),
      CGSize(width: 402, height: 132),
      CGSize(width: 375, height: 252),
      CGSize(width: 375, height: 101),
      CGSize(width: 320, height: 214),
      CGSize(width: 768, height: 387),
      CGSize(width: 1024, height: 338),
      CGSize(width: 1024, height: 135),
    ]

    for sea in OnboardingSea.allCases {
      for size in viewports {
        let place = sea.placement(in: size)
        #expect(place.x <= 0.001)
        #expect(place.y <= 0.001)
        #expect(place.x + place.width >= size.width - 0.001)
        #expect(place.y + place.height >= size.height - 0.001)
        #expect(abs(place.width / place.height - OnboardingSea.aspectRatio) < 0.001)

        switch sea {
        case .arrive:
          let boatLeft = place.x + place.width * 0.61
          let boatRight = place.x + place.width * 0.72
          let sailTop = place.y + place.height * 0.512
          let waterline = place.y + place.height * 0.610
          #expect(boatLeft >= 0 && boatRight <= size.width)
          #expect(sailTop >= 0 && waterline <= size.height)
        case .light:
          let boatLeft = place.x + place.width * 0.35
          let boatRight = place.x + place.width * 0.41
          let sailTop = place.y + place.height * 0.53
          let waterline = place.y + place.height * 0.60
          #expect(boatLeft >= 0 && boatRight <= size.width)
          #expect(sailTop >= 0 && waterline <= size.height)
        case .calm:
          #expect(place.x == 0)
        case .harbor:
          let fleetLeft = place.x + place.width * 0.155
          let fleetRight = place.x + place.width * 0.46
          let sailTop = place.y + place.height * 0.53
          let waterline = place.y + place.height * 0.59
          #expect(fleetLeft >= 0 && fleetRight <= size.width)
          #expect(sailTop >= 0 && waterline <= size.height)
        }
      }
    }

    let welcome = OnboardingSea.arrive.placement(in: CGSize(width: 372, height: 398))
    #expect(abs(welcome.width - 597) < 0.5)
    #expect(welcome.y == 0)
    #expect(abs((welcome.x + welcome.width * 0.663) - 186) < 1)

    let choose = OnboardingSea.light.placement(in: CGSize(width: 372, height: 210))
    #expect(abs(choose.width - 372 * 1.72) < 0.5)
    #expect(abs((choose.x + choose.width * 0.38) / 372 - 0.59) < 0.01)

    let added = OnboardingSea.harbor.placement(in: CGSize(width: 372, height: 330))
    #expect(abs((added.x + added.width * 0.305) / 372 - 0.49) < 0.01)
  }

  @Test func appViewsWireEveryOnboardingStepToSeaAndFlatFishMark() throws {
    let welcomeView = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Welcome/WelcomeView.swift"), encoding: .utf8)
    for page in OnboardingSeaPage.allCases where page != .addedHost {
      #expect(welcomeView.contains("OnboardingSeaPage.\(page.rawValue).sea"))
    }
    #expect(!welcomeView.contains("OnboardingSky"))

    let addedHostView = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Pairing/AddedHostView.swift"), encoding: .utf8)
    #expect(addedHostView.contains("OnboardingSeaPage.addedHost.sea"))

    let stageView = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Welcome/OnboardingStage.swift"), encoding: .utf8)
    for symbol in [".onboardingSeaArrive", ".onboardingSeaLight", ".onboardingSeaCalm", ".onboardingSeaHarbor"] {
      #expect(stageView.contains(symbol))
    }
    #expect(stageView.contains("FoxMark(size: 30)"))
    #expect(stageView.contains("FoxMark(size: 28)"))

    let newSessionHero = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/NewSession/NewSessionHero.swift"), encoding: .utf8)
    #expect(newSessionHero.contains("FoxMark(size: 30"))
  }

  @Test func onboardingAssetsHaveOnlySeaHeicsAndNoRemovedFishOrSnowReferencesRemain() throws {
    let onboardingDir = Self.iosRoot.appendingPathComponent(
      "YuyuCode/Resources/Assets.xcassets/Onboarding", isDirectory: true)
    let entries = try FileManager.default.contentsOfDirectory(
      at: onboardingDir, includingPropertiesForKeys: [.isDirectoryKey])
    let imagesets = Set(
      entries.map(\.lastPathComponent).filter { $0.hasSuffix(".imageset") })
    let expectedImagesets = Set(OnboardingSea.allCases.map { "\($0.assetName).imageset" })
    #expect(imagesets == expectedImagesets)

    for sea in OnboardingSea.allCases {
      let setDir = onboardingDir.appendingPathComponent("\(sea.assetName).imageset", isDirectory: true)
      let data = try Data(contentsOf: setDir.appendingPathComponent("Contents.json"))
      let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
      let images = try #require(json["images"] as? [[String: Any]])
      #expect(images.count == 2)

      var sawDefault = false
      var sawDark = false
      for image in images {
        let filename = try #require(image["filename"] as? String)
        #expect(filename.hasSuffix(".heic"))
        let fileURL = setDir.appendingPathComponent(filename)
        let fileData = try Data(contentsOf: fileURL)
        #expect(!fileData.isEmpty)
        if let appearances = image["appearances"] as? [[String: String]],
          appearances.contains(where: { $0["appearance"] == "luminosity" && $0["value"] == "dark" })
        {
          sawDark = true
        } else {
          sawDefault = true
        }
      }
      #expect(sawDefault && sawDark)
    }

    let forbidden = [
      "onboardingFox",
      "onboardingFoxLookingUp",
      "onboardingFoxWaving",
      "onboardingSiteFox",
      "onboardingSceneAccount",
      "onboardingSceneLocal",
      "onboardingSnowDrift",
      "OnboardingFox",
      "OnboardingFoxShadow",
      "OnboardingSky",
      "OnboardingHills",
      "OnboardingSnow",
      "OnboardingInk.sky",
    ]
    let roots = ["YuyuCode", "YuyuWidgets", "YuyuShare", "YuyuNotifications"]
    for root in roots {
      let dir = Self.iosRoot.appendingPathComponent(root, isDirectory: true)
      guard let enumerator = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil) else {
        continue
      }
      while let url = enumerator.nextObject() as? URL {
        guard url.pathExtension == "swift" else { continue }
        let source = try String(contentsOf: url, encoding: .utf8)
        for token in forbidden {
          #expect(!source.contains(token), "Found forbidden token \(token) in \(url.lastPathComponent)")
        }
      }
    }
  }
}
