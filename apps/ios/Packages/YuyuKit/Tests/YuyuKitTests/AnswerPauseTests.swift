import Testing

@testable import YuyuKit

struct AnswerPauseTests {
  private func looking(at id: String) -> AnswerPause {
    var pause = AnswerPause()
    pause.settle(id)
    return pause
  }

  @Test func theNextRequestWaitsWhenTheOneShownWasHandledElsewhere() {
    var pause = looking(at: "a")
    #expect(!pause.holds("a"))
    #expect(pause.holds("b"))
    // Another goes meanwhile: the third waits its own time.
    #expect(pause.holds("c"))
    pause.settle("c")
    #expect(!pause.holds("c"))
    #expect(pause.holds("d"))
  }

  @Test func whatTheUserTurnsToDoesNotWait() {
    let pause = looking(at: "a")
    #expect(!pause.holds("b", chosen: "b"))
    // Turned to before, and gone since: the page moved on by itself.
    #expect(pause.holds("c", chosen: "b"))
  }

  @Test func answeringOneAfterAnotherDoesNotWait() {
    var own = OwnAnswers()
    own.note("a", at: 100)
    let pause = looking(at: "a")
    #expect(!pause.holds("b") { own.has($0, at: 101) })
    // The answer did not go, or went long ago, so the request was handled elsewhere.
    #expect(pause.holds("b") { own.has($0, at: 106) })
    own.forget("a")
    #expect(pause.holds("b") { own.has($0, at: 101) })
  }

  @Test func theFirstRequestDoesNotWait() {
    var pause = AnswerPause()
    #expect(!pause.holds("a"))
    #expect(!pause.holds(nil))
    // One that comes right as the last one goes does, until the page has stood without any.
    pause.settle("a")
    #expect(!pause.holds(nil))
    #expect(pause.holds("b"))
    pause.settle(nil)
    #expect(!pause.holds("b"))
  }

  @Test func aRequestInTheComposersPlaceWaits() {
    var pause = AnswerPause()
    pause.standEmpty()
    #expect(!pause.holds(nil))
    #expect(pause.holds("a"))
    // Another takes its place meanwhile: it waits as well.
    #expect(pause.holds("b"))
    pause.settle("b")
    #expect(!pause.holds("b"))
    // The composer is back, and the next one comes.
    pause.standEmpty()
    #expect(pause.holds("c"))
    #expect(pause.holds("b"))
  }

  @Test func anAnswerGivenBeforeTheComposerCameBackDoesNotLetTheNextOneThrough() {
    var pause = looking(at: "a")
    #expect(!pause.holds("b") { $0 == "a" })
    pause.standEmpty()
    #expect(pause.holds("b") { $0 == "a" })
  }

  @Test func whatWaitsAsThePageOpensDoesNotWait() {
    var pause = AnswerPause()
    #expect(!pause.holds("a"))
    pause.standEmpty()
    pause.leave()
    #expect(!pause.holds("a"))
  }

  @Test func comingBackFromTheComposerDoesNotWait() {
    var pause = AnswerPause()
    pause.standEmpty()
    #expect(!pause.holds("a", chosen: "a"))
    #expect(pause.holds("b", chosen: "a"))
  }

  @Test func theWaitIsLongerAfterWriting() {
    var pause = looking(at: "a")
    #expect(pause.wait(writing: false) == .milliseconds(600))
    pause.standEmpty()
    // From when the answers stand still, and from when the keyboard is away.
    #expect(pause.wait(writing: false) == .milliseconds(850))
    #expect(pause.wait(writing: true) == .milliseconds(1250))
  }
}
