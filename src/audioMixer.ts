export type Channel = 'input' | 'display'
export type Levels = [number, number]
type Output = (pcm: ArrayBuffer) => void

// Independent local meters, one mixed mono feed. A new epoch drops audio buffered
// before start, while paused, or during a device change.
export async function createMixer(meter: (levels: Levels) => void, failed: (error: string) => void) {
  const ctx = new AudioContext({ sampleRate: 16000 })
  const inputs = new Map<Channel, MediaStreamAudioSourceNode>()
  let epoch = 0
  let output: Output | undefined
  let worklet: AudioWorkletNode | undefined
  let fallback: MediaStreamAudioDestinationNode | undefined
  let recorder: MediaRecorder | undefined
  let timer = 0
  let poll = 0
  const meters = new Map<Channel, AnalyserNode>()
  function close() {
    output = undefined
    epoch++
    clearInterval(poll)
    clearTimeout(timer)
    if (recorder?.state === 'recording') recorder.stop()
    if (worklet) {
      worklet.port.onmessage = null
      worklet.disconnect()
    }
    for (const track of fallback?.stream.getTracks() ?? []) track.stop()
    void ctx.close()
  }

  // Older browsers may only decode self-contained MediaRecorder segments.
  function record(version: number) {
    const current = new MediaRecorder(fallback!.stream)
    recorder = current
    current.ondataavailable = async ({ data }) => {
      if (version !== epoch) return
      try {
        const decoded = await ctx.decodeAudioData(await data.arrayBuffer())
        const pcm = decoded.getChannelData(0)
        for (let i = 0; i < pcm.length && version === epoch; i += 1024) {
          const block = new Int16Array(1024)
          for (let j = 0; j < 1024; j++) block[j] = Math.max(-1, Math.min(1, pcm[i + j] || 0)) * 32767
          output?.(block.buffer)
        }
      } catch {
        if (version === epoch) failed('Не вдалося декодувати звук. Відкрийте And у Chrome.')
      }
    }
    current.start()
    timer = window.setTimeout(() => {
      if (version !== epoch) return
      current.stop()
      record(version)
    }, 1024)
  }

  function stream(send?: Output) {
    epoch++
    output = send
    worklet?.port.postMessage(epoch)
    clearTimeout(timer)
    if (recorder?.state === 'recording') recorder.stop()
    if (fallback && output) record(epoch)
  }
  try {
    await ctx.resume()
    if (ctx.audioWorklet) {
      await ctx.audioWorklet.addModule('/pcm.js')
      worklet = new AudioWorkletNode(ctx, 'pcm-capture', {
        numberOfInputs: 2,
        channelCount: 1,
        channelCountMode: 'explicit',
        outputChannelCount: [1],
      })
      worklet.port.onmessage = ({ data }) => {
        if (data.epoch !== epoch) return
        meter(data.levels)
        output?.(data.buffer)
      }
      worklet.onprocessorerror = () => failed('Захоплення звуку зупинилося. Підключіть звук ще раз.')
      worklet.connect(ctx.destination)
    } else if (window.MediaRecorder) {
      fallback = ctx.createMediaStreamDestination()
      fallback.channelCount = 1
      const data = new Float32Array(1024)
      function level(channel: Channel) {
        const node = meters.get(channel)
        if (!node) return 0
        node.getFloatTimeDomainData(data)
        return Math.min(1, 9 * Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length))
      }
      poll = window.setInterval(() => meter([level('input'), level('display')]), 64)
    } else throw Error('Потрібен браузер із Web Audio або MediaRecorder.')
  } catch (error) {
    close()
    throw error
  }
  return {
    close,
    stream,
    set(channel: Channel, track?: MediaStreamTrack) {
      if (track) {
        const node = ctx.createMediaStreamSource(new MediaStream([track]))
        if (worklet) node.connect(worklet, 0, channel === 'input' ? 0 : 1)
        else {
          const analyzer = ctx.createAnalyser()
          analyzer.fftSize = 1024
          node.connect(analyzer)
          node.connect(fallback!)
          meters.set(channel, analyzer)
        }
        inputs.get(channel)?.disconnect()
        inputs.set(channel, node)
      } else {
        inputs.get(channel)?.disconnect()
        inputs.delete(channel)
        meters.delete(channel)
      }
      stream(output)
    },
  }
}
