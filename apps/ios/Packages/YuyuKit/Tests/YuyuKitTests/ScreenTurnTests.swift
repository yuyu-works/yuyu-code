import Foundation
import Testing

@testable import YuyuKit

@Suite struct ScreenTurnTests {
  private let viewer = UUID()

  @Test func pagesStayUprightUntilAViewerOpens() {
    var turn = ScreenTurn()
    #expect(turn.allowed == .upright)
    #expect(turn.turn(from: .upright, phone: .upright) == nil)
    turn.open(viewer)
    #expect(turn.allowed == .followsPhone)
    turn.close(viewer)
    #expect(turn.allowed == .upright)
  }

  @Test func theButtonKeepsThePageSidewaysOnAnUprightPhone() {
    var turn = ScreenTurn()
    turn.open(viewer)
    #expect(turn.turn(from: .upright, phone: .upright) == .sideways)
    #expect(turn.allowed == .sideways)
    #expect(turn.turn(from: .sideways, phone: .upright) == .upright)
    #expect(turn.allowed == .followsPhone)
  }

  @Test func theButtonKeepsThePageUprightOnAPhoneHeldSideways() {
    var turn = ScreenTurn()
    turn.open(viewer)
    #expect(turn.turn(from: .sideways, phone: .sideways) == .upright)
    #expect(turn.allowed == .upright)
  }

  @Test func aRefusedTurnLeavesThePageToThePhone() {
    var turn = ScreenTurn()
    turn.open(viewer)
    _ = turn.turn(from: .upright, phone: .upright)
    turn.refused()
    #expect(turn.allowed == .followsPhone)
  }

  @Test func closingTheLastViewerPutsPagesUprightAgain() {
    var turn = ScreenTurn()
    let other = UUID()
    turn.open(viewer)
    turn.open(other)
    _ = turn.turn(from: .upright, phone: .upright)
    turn.close(other)
    #expect(turn.allowed == .sideways)
    turn.close(viewer)
    #expect(turn.allowed == .upright)
    turn.open(viewer)
    #expect(turn.allowed == .followsPhone)
  }
}
