// Worklet-side queue of 20 ms stereo blocks. Drop complete blocks, never resample.
type Stereo = readonly [Float32Array, Float32Array]
const FRAME = 960
const MIN = 3
const MAX = 10

export class PlaybackQueue {
  private blocks: Stereo[] = []
  private offset = 0
  private target = MIN
  private playing = false
  private stable = 0

  get frames(): number {
    return this.blocks.length * FRAME - this.offset
  }

  push(pcm: Stereo, reset = false): void {
    if (reset) {
      this.blocks.length = 0
      this.playing = false
      this.offset = 0
      this.target = MIN
      this.stable = 0
    }
    this.blocks.push(pcm)
    if (this.blocks.length > MAX || (this.playing && this.blocks.length > this.target + 1)) {
      // A partially rendered block must finish. Otherwise the head is eligible too.
      const oldest = this.offset ? 1 : 0
      for (let i = oldest; i < this.blocks.length; i++) {
        const [left, right] = this.blocks[i]!
        let quiet = true
        for (let j = 0; j < FRAME; j++) {
          if (Math.abs(left[j]!) >= 0.005 || Math.abs(right[j]!) >= 0.005) {
            quiet = false
            break
          }
        }
        if (quiet) {
          this.blocks.splice(i, 1)
          return
        }
      }
      if (this.blocks.length > MAX) this.blocks.splice(oldest, 1)
    }
  }

  render(out: Float32Array[]): void {
    if (!this.playing && this.blocks.length < this.target) return
    this.playing = true
    let written = 0
    const size = out[0]!.length
    while (written < size) {
      const next = this.blocks[0]
      if (!next) {
        this.playing = false
        this.target = Math.min(MAX, this.target + 1)
        this.stable = 0
        return
      }
      const count = Math.min(FRAME - this.offset, size - written)
      for (let ch = 0; ch < 2; ch++)
        out[ch]!.set(next[ch]!.subarray(this.offset, this.offset + count), written)
      written += count
      this.offset += count
      if (this.offset === FRAME) {
        this.offset = 0
        this.blocks.shift()
        if (++this.stable === 250) {
          this.target = Math.max(MIN, this.target - 1)
          this.stable = 0
        }
      }
    }
  }
}
