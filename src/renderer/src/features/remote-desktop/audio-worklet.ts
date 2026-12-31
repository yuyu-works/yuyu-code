import { PlaybackQueue } from './audio-buffer'

declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void

class RemoteOutput extends AudioWorkletProcessor {
  private queue = new PlaybackQueue()
  private running = true
  constructor() {
    super()
    this.port.onmessage = ({ data }) => {
      if (!data) {
        this.running = false
        return
      }
      this.queue.push(data.channels, data.reset)
    }
  }
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.running) this.queue.render(outputs[0]!)
    return this.running
  }
}
registerProcessor('remote-output', RemoteOutput)
