import type { BoxText } from '../composer/use-prompt-box'

/**
 * Bridges live `BoxText` updates from `DraftComposer` to sibling/child `holdsMessage` consumers
 * (`StartList`, `StarLine`) in the same synchronous commit without re-rendering `NewSessionView`.
 */
export class DraftTextBridge {
  private draftKey: string | null = null
  private source: BoxText | null = null
  private detach: (() => void) | null = null
  private readonly listeners = new Set<() => void>()

  attach(draftKey: string | null, source: BoxText | null): void {
    if (this.draftKey === draftKey && this.source === source) return
    this.detach?.()
    this.detach = null
    this.draftKey = draftKey
    this.source = source
    if (source) {
      this.detach = source.subscribe(() => this.emit())
    }
    this.emit()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  liveText(draftKey: string): string | null {
    return this.draftKey === draftKey && this.source ? this.source.text : null
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}
