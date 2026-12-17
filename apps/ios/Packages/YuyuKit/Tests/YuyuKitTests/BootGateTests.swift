import Foundation
import Testing
import YuyuKit

@Suite("BootGate")
struct BootGateTests {
  private func host(_ link: BootGate.Link, _ name: String = "MacBook Pro", loaded: Bool = false) -> BootGate.Host {
    BootGate.Host(name: name, link: link, loaded: loaded)
  }

  @Test func cachedListsGoStraightToHome() {
    let input = BootGate.Input(elapsed: 0, hosts: [host(.connecting, loaded: true)])
    #expect(BootGate.decide(input) == .yield)
  }

  @Test func noComputerGivesWayAtOnce() {
    #expect(BootGate.decide(.init(elapsed: 0, hosts: [])) == .yield)
  }

  @Test func otherPagesAreNeverCovered() {
    let input = BootGate.Input(elapsed: 0, otherPage: true, hosts: [host(.connecting)])
    #expect(BootGate.decide(input) == .yield)
  }

  @Test func backgroundGivesWay() {
    let input = BootGate.Input(elapsed: 0.1, foreground: false, hosts: [host(.connecting)])
    #expect(BootGate.decide(input) == .yield)
  }

  @Test func waitsAtMostThreeSeconds() {
    let hosts = [host(.connecting)]
    #expect(BootGate.decide(.init(elapsed: 2.99, hosts: hosts)) == .show(.connecting("MacBook Pro")))
    #expect(BootGate.decide(.init(elapsed: BootGate.limit, hosts: hosts)) == .yield)
  }

  @Test func followsTheRealSteps() {
    #expect(BootGate.decide(.init(elapsed: 0, hosts: [host(.waiting)])) == .show(.finding))
    #expect(
      BootGate.decide(.init(elapsed: 0, hosts: [host(.connecting, "A"), host(.connecting, "B")])) == .show(.finding))
    #expect(BootGate.decide(.init(elapsed: 0, hosts: [host(.connecting)])) == .show(.connecting("MacBook Pro")))
    #expect(BootGate.decide(.init(elapsed: 0, hosts: [host(.connected), host(.connecting, "B")])) == .show(.loading))
    #expect(BootGate.Step.finding.progress < BootGate.Step.connecting("").progress)
    #expect(BootGate.Step.connecting("").progress < BootGate.Step.loading.progress)
  }

  @Test func failedComputersShowHomeWithTheirState() {
    #expect(BootGate.decide(.init(elapsed: 0.2, hosts: [host(.failed), host(.failed, "B")])) == .yield)
    #expect(
      BootGate.decide(.init(elapsed: 0.2, hosts: [host(.failed), host(.connecting, "B")])) == .show(.connecting("B")))
  }

  @Test func onceGoneItStaysGone() {
    var gate = BootGate()
    #expect(gate.update(.init(elapsed: 0, hosts: [host(.connecting)])) == .show(.connecting("MacBook Pro")))
    #expect(gate.update(.init(elapsed: 0.5, hosts: [host(.connected, loaded: true)])) == .yield)
    #expect(gate.update(.init(elapsed: 0.6, hosts: [host(.connecting)])) == .yield)
    #expect(gate.yielded)
  }

  @Test func detailWaitsFourHundredMilliseconds() {
    #expect(!BootGate.showsDetail(elapsed: 0.39))
    #expect(BootGate.showsDetail(elapsed: 0.4))
  }
}
