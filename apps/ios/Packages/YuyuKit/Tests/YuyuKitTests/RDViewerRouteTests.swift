import Foundation
import Testing

@testable import YuyuKit

@Suite struct RDViewerRouteTests {
  let node = RDNode(
    id: "demo", name: "Example", origin: "https://192.0.2.1:35443", pin: "sample",
    generation: 4_294_967_298, maxStreams: 3)

  @Test func controlBindingContainsNoAddressOrGrant() {
    let binding = RDViewerBinding(node: node, viewerId: "v_1")
    let prepare = binding.message("rd.prepare")
    #expect(
      prepare == ["type": "rd.prepare", "regionId": "demo", "generation": .int(4_294_967_298), "viewerId": "v_1"])
    let reply = binding.message("rd.prepared")
    #expect(binding.matches(reply))
    for (key, value) in [("generation", JSONValue.int(2)), ("regionId", .string("main")), ("viewerId", .string("v_2"))]
    {
      var object = reply.objectValue!
      object[key] = value
      #expect(!binding.matches(.object(object)))
    }
    #expect(!binding.matches(prepare))
    #expect(binding.message("rd.cancel")["type"] == "rd.cancel")
  }

  @Test func onlyDedicatedDataHelloBindsTheViewer() {
    let client = ClientInfo(version: "1", platform: "iOS")
    let binding = RDViewerBinding(node: node, viewerId: "v_1")
    let normal = helloMessage(client, role: .data)
    let control = helloMessage(client, regions: true)
    let dedicated = helloMessage(client, role: .data, rd: binding)
    #expect(normal["rd"] == nil)
    #expect(control["rd"] == nil)
    #expect(dedicated["rd"] == binding.message())
    #expect(dedicated["rd"]?["type"] == nil)
    for msg in [control, dedicated] {
      guard case .array(let features)? = msg["features"] else { Issue.record("Missing features"); return }
      #expect(features.contains("rd-relay-v1"))
    }
  }

  @Test func limitsAndOrdinaryErrorsStayDistinct() {
    #expect(RDViewerBinding.failure(code: 4430, node: node) == .bandwidth("Example"))
    #expect(RDViewerBinding.failure(code: 4431, node: node) == .streams(3))
    #expect(RDViewerBinding.failure(code: 4429, node: node) == .nodeFailed("Example"))
    #expect(RDViewerBinding.failure(code: nil, node: node) == .nodeFailed("Example"))
    #expect(!DataLaneRouteKind.rdRelay.satisfies(.noOfficial))
    #expect(!DataLaneRouteKind.rdRelay.satisfies(.noCommunity))
    #expect(!DataLaneRouteKind.communityRelay.satisfies(.noCommunity))
    #expect(!DataLaneRouteKind.mainRelay.satisfies(.noCommunity))
  }

  @Test func oneDedicatedPairOnlyCarriesThePreparedViewer() {
    let scope = RDStreamScope(viewerId: "v_1")
    func permit(_ channel: String, _ viewer: String = "v_1") -> Bool {
      scope.take(
        .plugin(pluginId: RemoteDesktopBinaryConstants.pluginId, channel: channel),
        meta: ["viewerId": .string(viewer)])
    }
    #expect(!scope.take(.core(service: .fileTransfer), meta: nil))
    #expect(!permit("rd/video"))
    #expect(!permit("rd/control", "other"))
    #expect(permit("rd/control"))
    #expect(!permit("rd/control"))
    #expect(!permit("rd/video", "other"))
    #expect(permit("rd/video"))
    #expect(!permit("rd/video"))
  }
}

extension RDViewerRouteTests {
  @Test(arguments: [false, true])
  func verifiesTheDedicatedWelcomeBeforeOpeningStreams(_ supportsRD: Bool) async throws {
    let host = TestHost()
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.offer(features: supportsRD ? [dataLaneFeature, rdRelayFeature] : [dataLaneFeature])
    let binding = RDViewerBinding(node: node, viewerId: "v_1")
    let transport = await host.connect()
    let client = ClientInfo(version: "1", platform: "iOS", account: "viewer")
    do {
      let lane = try await ClientDataLane.performHandshake(
        transport: transport, hostKey: host.key.publicKey, deviceKey: key, client: client,
        routeKind: .rdRelay, p2pFeature: false, rd: binding)
      #expect(supportsRD)
      #expect(lane.routeKind == .rdRelay)
      lane.close()
    } catch let error as HostRequestError {
      #expect(!supportsRD && error.code == "unavailable")
    }
    let hello = try #require(await host.hellos.first)
    #expect(hello["rd"] == binding.message())
    #expect(hello["role"] == "data")
    #expect(hello["account"] == "viewer")
  }
}
