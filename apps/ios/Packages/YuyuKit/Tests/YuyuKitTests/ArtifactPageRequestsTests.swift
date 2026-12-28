import Foundation
import Testing
import WebKit

@testable import YuyuKit

private final class SchemeTask: NSObject, WKURLSchemeTask {
  let request = URLRequest(url: URL(string: "kettu-artifact://preview/index.html")!)
  var events: [String] = []
  var during: ((String) -> Void)?

  func didReceive(_ response: URLResponse) { record("response") }
  func didReceive(_ data: Data) { record("data") }
  func didFinish() { record("finish") }
  func didFailWithError(_ error: any Error) { record("failure") }

  private func record(_ event: String) {
    events.append(event)
    during?(event)
  }
}

@MainActor
struct ArtifactPageRequestsTests {
  private let response = URLResponse(
    url: URL(string: "kettu-artifact://preview/index.html")!, mimeType: nil, expectedContentLength: 1,
    textEncodingName: nil)

  @Test(arguments: ["response", "data"], [false, true])
  func stopDuringDelivery(_ step: String, invalidate: Bool) throws {
    let page = ArtifactPageRequests()
    let task = SchemeTask()
    let load = try #require(page.start(task))
    task.during = { [weak task] event in
      guard event == step, let task else { return }
      if invalidate { page.invalidate() } else { page.stop(task) }
    }
    load.respond(response, data: Data([1]))
    #expect(task.events == (step == "response" ? ["response"] : ["response", "data"]))
    #expect(!load.active)
    #expect(!page.hasPendingLoads)
  }

  @Test func pendingResourcesBelongToOnePage() throws {
    let page = ArtifactPageRequests()
    let other = ArtifactPageRequests()
    let image = SchemeTask()
    let font = SchemeTask()
    let load = try #require(page.start(image))
    _ = try #require(page.start(font))
    _ = try #require(other.start(SchemeTask()))
    #expect(page.hasPendingLoads)
    page.stop(font)
    #expect(page.hasPendingLoads)
    load.respond(response, data: Data([1]))
    #expect(!page.hasPendingLoads)
    #expect(other.hasPendingLoads)
    other.invalidate()
    #expect(!other.hasPendingLoads)
  }

  @Test func terminationDuringStreamFinish() throws {
    let page = ArtifactPageRequests()
    let task = SchemeTask()
    let load = try #require(page.start(task))
    var cancels = 0
    load.onStop = { cancels += 1 }
    #expect(load.open(response))
    load.write(Data([1]), last: false)
    task.during = { _ in page.invalidate() }
    load.write(Data([2]), last: true)
    page.stop(task)
    load.write(Data([3]), last: true)
    #expect(task.events == ["response", "data", "data"])
    #expect(cancels == 1)
  }

  @Test func lateRepliesAfterTwoTerminations() async throws {
    let old = ArtifactPageRequests()
    let asset = SchemeTask()
    let stream = SchemeTask()
    let first = try #require(old.start(asset))
    let second = try #require(old.start(stream))
    #expect(second.open(response))
    let delayed = Task {
      first.respond(response, data: Data([1]))
      second.write(Data([2]), last: true)
    }
    first.work = delayed
    second.onStop = { old.stop(asset) }
    #expect(old.invalidate())
    #expect(!old.invalidate())
    #expect(old.start(SchemeTask()) == nil)
    let next = ArtifactPageRequests()
    let fresh = SchemeTask()
    let load = try #require(next.start(fresh))
    await delayed.value
    #expect(delayed.isCancelled)
    #expect(asset.events.isEmpty)
    #expect(stream.events == ["response"])
    fresh.during = { [weak fresh] step in
      if step == "finish", let fresh { next.stop(fresh) }
    }
    load.respond(response, data: Data([3]))
    load.write(Data(), last: true)
    #expect(fresh.events == ["response", "data", "finish"])
  }
}
