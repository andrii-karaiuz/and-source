import { changed } from './media'

// Only keep downsampled pixels in the browser. A busy assistant never accumulates
// screenshots. At the next opportunity, sample the current display again.
export function screenChanges() {
  let sent: Uint8ClampedArray | undefined
  let candidate: Uint8ClampedArray | undefined
  let started = 0
  let next = 0
  return (pixels: Uint8ClampedArray, now: number) => {
    if (now < next) return false
    if (!changed(sent, pixels)) {
      candidate = undefined
      return false
    }
    if (sent) {
      if (!candidate) started = now
      if (changed(candidate, pixels) && now - started < 4000) {
        candidate = pixels
        return false
      }
    }
    sent = pixels
    candidate = undefined
    next = now + 12000
    return true
  }
}

export function usefulComment(text: string, recent: string[]) {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[\s\p{P}]+/gu, ' ')
      .trim()
  const content = normalize(text)
  return !!content && content !== 'skip' && !recent.some((s) => normalize(s) === content)
}
