import Testing

@testable import YuyuKit

@MainActor
struct CompanyDiscoveryOrderTests {
  @Test func lateLoginCannotReplaceTheListFromANewerServerCheck() {
    let order = CompanyDiscoveryOrder()
    let login = order.begin(origin: "https://company.example")
    let check = order.begin(origin: "https://company.example")
    var list = ["old"]
    order.accept(check) { list = [] }
    order.accept(login) { list = ["old"] }
    #expect(list.isEmpty)
  }

  @Test func anUnansweredRequestOrAnotherServerCannotSuppressAValidReply() {
    let order = CompanyDiscoveryOrder()
    let check = order.begin(origin: "https://one.example")
    let newer = order.begin(origin: "https://one.example")
    let another = order.begin(origin: "https://two.example")
    enum Failure: Error { case disk }
    #expect(throws: Failure.self) { try order.accept(newer) { throw Failure.disk } }
    order.accept(another) {}
    #expect(order.accept(check) { true } == true)
  }

  @Test func aReplyCannotOutliveTheSignInThatRequestedIt() async {
    let account = await AccountSetup().signedIn()
    let order = CompanyDiscoveryOrder()
    let check = order.begin(origin: "https://company.example", owner: account.pairingAccount)
    await account.signOut()
    #expect(order.accept(check) { true } == nil)
  }
}
