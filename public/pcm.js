// Two mono inputs share the same audio clock. Only one 16 kHz stream is sent to Whisper.
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Int16Array(1024)
    this.epoch = 0
    this.reset()
    this.port.onmessage = ({ data }) => {
      this.epoch = data
      this.reset()
    }
  }
  reset() {
    this.offset = 0
    this.power = [0, 0]
  }
  process(inputs, outputs) {
    const mic = inputs[0]?.[0]
    const display = inputs[1]?.[0]
    const count = outputs[0][0].length
    for (let i = 0; i < count; i++) {
      const a = mic?.[i] || 0
      const b = display?.[i] || 0
      this.power[0] += a * a
      this.power[1] += b * b
      this.block[this.offset++] = Math.round(Math.max(-1, Math.min(1, a + b)) * 32767)
      if (this.offset === this.block.length) {
        const levels = this.power.map((power) => Math.min(1, Math.sqrt(power / this.block.length) * 9))
        const buffer = this.block.buffer
        this.port.postMessage({ levels, buffer, epoch: this.epoch }, [buffer])
        this.block = new Int16Array(1024)
        this.reset()
      }
    }
    // Deliberately leave the output silent to prevent feedback.
    return true
  }
}
registerProcessor('pcm-capture', PcmCapture)
