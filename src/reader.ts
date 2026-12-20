import { post } from './api'

// Return only complete sentences while text is streaming. Break long sentences
// at a word boundary to keep on-device synthesis fast and bounded.
export function nextFragment(text: string, done: boolean) {
  const limit = 164
  const prefix = /^\s*(?:\d{1,3}[.)]\s+)?/.exec(text)![0].length
  const sentence = /[.!?…]+(?=\s)|\n+/.exec(text.slice(prefix))
  if (sentence) sentence.index += prefix
  if (sentence && sentence.index + sentence[0].length <= limit) return sentence.index + sentence[0].length
  if (text.length <= limit) return done ? text.length : 0
  const space = text.lastIndexOf(' ', limit)
  return space > limit / 2 ? space : limit
}

export function createReader(volume: number, failed: () => void, initialSpeed = 1) {
  // Kept entirely separate from the input mixer and /audio WebSocket.
  const context = new AudioContext()
  const gain = context.createGain()
  gain.gain.value = volume / 100
  gain.connect(context.destination)
  const controller = new AbortController()
  const { signal } = controller
  const pending: string[] = []
  const audio = new Audio()
  audio.preservesPitch = true
  audio.defaultPlaybackRate = audio.playbackRate = initialSpeed
  const source = context.createMediaElementSource(audio)
  source.connect(gain)
  let url = ''
  let finish: () => void = () => {}
  function release() {
    if (url) URL.revokeObjectURL(url)
    url = ''
    finish()
  }
  audio.onended = release
  audio.onerror = () => {
    release()
    if (!signal.aborted) failed()
  }
  let running = false
  let ended = Promise.resolve()
  let current = -1
  let consumed = 0
  void context.resume().catch(() => {
    if (!signal.aborted) failed()
  })

  async function pump() {
    if (running) return
    running = true
    try {
      while (pending.length && !signal.aborted) {
        const text = pending.shift()!
        const response = await post('voice', { text }, signal)
        if (response.status === 204) continue
        const blob = await response.blob()
        // Prepare the next sentence while playing the current one.
        await ended
        if (signal.aborted) return
        url = URL.createObjectURL(blob)
        audio.src = url
        ended = new Promise<void>((resolve) => {
          finish = resolve
        })
        await audio.play()
      }
    } catch {
      if (!signal.aborted) failed()
    } finally {
      running = false
    }
  }

  return {
    playing: () => running || !!url,
    update(id: number, answer: string, done: boolean) {
      if (signal.aborted) return
      if (current !== id) {
        current = id
        consumed = 0
      }
      // Do not read code fences line by line, including partial streamed blocks.
      while (consumed < answer.length) {
        const rest = answer.slice(consumed)
        const fence = /^\s*(```|~~~)/.exec(rest)
        if (fence) {
          const end = rest.indexOf(fence[1], fence[0].length)
          if (end < 0) {
            if (done) consumed = answer.length
            break
          }
          consumed += end + 3
          continue
        }
        const size = nextFragment(answer.slice(consumed), done)
        if (!size) break
        const text = answer.slice(consumed, consumed + size).trim()
        if (text) pending.push(text)
        consumed += size
      }
      if (pending.length) void pump()
    },
    speed(rate: number) {
      audio.defaultPlaybackRate = audio.playbackRate = rate
    },
    volume(percent: number) {
      gain.gain.setTargetAtTime(percent / 100, context.currentTime, 0.012)
    },
    stop() {
      controller.abort()
      pending.length = 0
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      release()
      source.disconnect()
      gain.disconnect()
      void context.close()
    },
  }
}
