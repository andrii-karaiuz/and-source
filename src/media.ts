import { audioLogin, type Settings } from './api'

export function changed(before: Uint8ClampedArray | undefined, after: Uint8ClampedArray) {
  if (!before) return true
  let pixels = 0
  for (let i = 0; i < after.length; i += 4) {
    if (
      Math.abs(before[i] - after[i]) +
        Math.abs(before[i + 1] - after[i + 1]) +
        Math.abs(before[i + 2] - after[i + 2]) >
      65
    )
      pixels++
  }
  return pixels > (after.length / 4) * 0.012
}
export type Screen = {
  stop: () => void
  frame: () => string
  sample: () => Uint8ClampedArray | undefined
  stream: MediaStream
}
// These are picker preferences. Only use audio returned by the browser after sharing.
const displayOptions = {
  audio: {
    suppressLocalAudioPlayback: false,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  },
  selfBrowserSurface: 'exclude',
  systemAudio: 'include',
  windowAudio: 'window',
  surfaceSwitching: 'exclude',
} as DisplayMediaStreamOptions

export function displaySurface(track?: MediaStreamTrack) {
  const surface = track?.getSettings().displaySurface
  return surface === 'browser' || surface === 'window' || surface === 'monitor' ? surface : 'unknown'
}
export type DisplaySurface = ReturnType<typeof displaySurface>

export class MissingDisplayAudio extends Error {}
export function soundHint(surface: DisplaySurface) {
  switch (surface) {
    case 'browser':
      return 'Звук не передано. Виберіть вкладку й увімкніть передавання її звуку.'
    case 'window':
      return 'Вікно без звуку. Увімкніть звук програми. Якщо перемикача немає, виберіть «Весь екран» із системним звуком або CABLE Output.'
    case 'monitor':
      return 'Увімкніть «Також ділитися системним звуком» у вікні браузера. Якщо перемикача немає, спробуйте CABLE Output.'
    default:
      return 'Звук не передано. Увімкніть передавання звуку у вікні браузера або виберіть CABLE Output.'
  }
}

export const micBlocked =
  'Мікрофон заблоковано. Натисніть значок ліворуч від адреси сайту, виберіть «Мікрофон» → «Дозволити» й повторіть спробу.'
export function audioProblem(error: unknown, display: boolean) {
  const e = error as Error
  if (display && (e.name === 'NotAllowedError' || e.name === 'AbortError'))
    return 'Джерело не змінено. Щоб підключити звук, виберіть вкладку, вікно або екран і дозвольте передавання звуку.'
  if (!display && e.name === 'NotAllowedError') {
    if (/system|operating system/i.test(e.message))
      return 'Дозвольте браузеру доступ до мікрофона в налаштуваннях конфіденційності системи.'
    if (/dismiss/i.test(e.message))
      return 'Запит закрито. Щоб побачити мікрофони, надайте дозвіл у браузері.'
    return micBlocked
  }
  if (!display && e.name === 'AbortError') return 'Запит на доступ до мікрофона скасовано.'
  if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError')
    return 'Джерело звуку недоступне. Виберіть інше.'
  if (e.name === 'NotReadableError') return 'Не вдалося відкрити джерело звуку. Перевірте його підключення.'
  return e instanceof DOMException || e instanceof TypeError
    ? display
      ? 'Не вдалося захопити звук. Повторіть вибір у настільному Chrome або Edge.'
      : 'Не вдалося відкрити мікрофон. Перевірте дозволи браузера.'
    : e.message
}
export class CameraPermissionNeeded extends Error {}
const obsName = /^OBS Virtual Camera(?:$|\s*\()/i

async function obsStream(allowProbe: boolean) {
  const devices = navigator.mediaDevices
  if (!devices?.getUserMedia || !devices.enumerateDevices)
    throw Error('Для OBS відкрийте And у настільному Chrome або Edge.')
  const cameras = async () => (await devices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
  let inputs = await cameras()
  if (!inputs.some((d) => d.label)) {
    if (!allowProbe) throw new CameraPermissionNeeded()
    // Before permission Chrome hides labels. Never attach this temporary stream to the preview.
    const probe = await devices.getUserMedia({ video: true, audio: false })
    try {
      inputs = await cameras()
    } finally {
      probe.getTracks().forEach((track) => track.stop())
    }
  }
  const obs = inputs.find((d) => obsName.test(d.label))
  if (!obs?.deviceId)
    throw Error(
      'OBS Virtual Camera не знайдено. Запустіть віртуальну камеру в OBS Studio й повторіть спробу.',
    )
  const stream = await devices.getUserMedia({
    audio: false,
    video: {
      deviceId: { exact: obs.deviceId },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 10 },
    },
  })
  const track = stream.getVideoTracks()[0]
  if (!track || !obsName.test(track.label) || track.getSettings().deviceId !== obs.deviceId) {
    stream.getTracks().forEach((t) => t.stop())
    throw Error('Браузер не підтвердив OBS Virtual Camera. Іншу камеру відключено.')
  }
  return stream
}

export function obsProblem(e: unknown) {
  if (!(e instanceof DOMException)) return e instanceof Error ? e.message : 'Не вдалося підключити OBS.'
  if (e.name === 'NotAllowedError' || e.name === 'SecurityError')
    return 'Дозвольте доступ до камери в налаштуваннях сайту ліворуч від адреси And.'
  if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError')
    return 'Не знайдено OBS Virtual Camera. Перевірте встановлення OBS Studio й запустіть віртуальну камеру.'
  return 'Не вдалося отримати відео OBS. Перезапустіть віртуальну камеру в OBS Studio й повторіть спробу.'
}

export async function screenSource(
  interval: () => number,
  update: (image: string) => void,
  ended: (source: MediaStream) => void,
  includeAudio: boolean,
  source: 'screen' | 'obs' | 'obs-permission' = 'screen',
): Promise<Screen> {
  const stream =
    source === 'screen'
      ? await navigator.mediaDevices.getDisplayMedia({
          ...displayOptions,
          audio: includeAudio ? displayOptions.audio : false,
          video: { frameRate: 4 },
        })
      : await obsStream(source === 'obs-permission')
  const video = document.createElement('video')
  video.srcObject = new MediaStream(stream.getVideoTracks())
  video.muted = true
  const small = document.createElement('canvas')
  small.width = 160
  small.height = 90
  const sample = small.getContext('2d', { willReadFrequently: true })!
  const canvas = document.createElement('canvas')
  let previous: Uint8ClampedArray | undefined,
    latest = '',
    timer = 0,
    closed = false
  function thumbnail() {
    const track = stream.getVideoTracks()[0]
    if (
      closed ||
      !video.videoWidth ||
      video.readyState < 2 ||
      !track ||
      track.muted ||
      track.readyState !== 'live'
    )
      return
    sample.drawImage(video, 0, 0, 160, 90)
    return sample.getImageData(0, 0, 160, 90).data
  }
  function capture(force = false) {
    const pixels = thumbnail()
    if (!pixels) return ''
    const significant = changed(previous, pixels)
    if (force || significant) {
      const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight))
      canvas.width = video.videoWidth * scale
      canvas.height = video.videoHeight * scale
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
      latest = canvas.toDataURL('image/jpeg', 0.82)
      previous = pixels
      update(latest)
    }
    return latest
  }
  function tick() {
    if (closed) return
    capture()
    timer = window.setTimeout(tick, interval() * 1000)
  }
  function stop() {
    closed = true
    clearTimeout(timer)
    latest = ''
    stream.getTracks().forEach((t) => t.stop())
    video.srcObject = null
    canvas.width = small.width = 0
  }
  stream.getVideoTracks()[0].onended = () => {
    stop()
    ended(stream)
  }
  let startup = 0
  try {
    if (source === 'screen') await video.play()
    else
      await Promise.race([
        video.play(),
        new Promise<never>((_, reject) => {
          startup = window.setTimeout(() => reject(new DOMException('OBS timeout', 'TimeoutError')), 10000)
        }),
      ])
    if (closed || stream.getVideoTracks()[0].readyState !== 'live')
      throw new DOMException('Capture ended', 'AbortError')
    if (source !== 'screen' && !thumbnail()) throw new DOMException('No OBS video', 'NotReadableError')
    tick()
  } catch (e) {
    stop()
    throw e
  } finally {
    clearTimeout(startup)
  }
  return { stop, stream, frame: () => capture(true), sample: thumbnail }
}

export async function devices() {
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput')
}

// Keep the default route distinct from physical inputs, even when their labels match.
export function inputChoices(inputs: MediaDeviceInfo[]) {
  const list = inputs.filter((d) => d.deviceId && d.deviceId !== 'communications' && d.label)
  if (!list.length) return []
  const standard = list.find((d) => d.deviceId === 'default')
  return [
    {
      id: 'default',
      label:
        standard?.label.replace(/^(default|за замовчуванням|по умолчанию)\s*[-–—:]\s*/i, '') ||
        'Мікрофон за замовчуванням',
    },
    ...list.filter((d) => d.deviceId !== 'default').map((d) => ({ id: d.deviceId, label: d.label })),
  ]
}

// Only a local thumbnail is used to identify an audio tab. It is never a question frame.
function tabPreview(track: MediaStreamTrack, update: (preview: string) => void) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([track])
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 72
  const ctx = canvas.getContext('2d')
  let timer = 0
  function paint() {
    if (!video.srcObject || track.readyState !== 'live') return
    if (ctx && video.videoWidth && video.readyState >= 2) {
      ctx.drawImage(video, 0, 0, 128, 72)
      update(canvas.toDataURL('image/jpeg', 0.75))
    }
    timer = window.setTimeout(paint, 2500)
  }
  void video
    .play()
    .then(paint)
    .catch(() => {})
  return () => {
    clearTimeout(timer)
    video.srcObject = null
  }
}

function displayLabel(surface: DisplaySurface, track?: MediaStreamTrack) {
  if (surface === 'window') return 'Звук вікна'
  if (surface === 'monitor') return 'Системний звук'
  if (surface === 'unknown') return 'Звук трансляції'
  const name = track?.label.trim()
  return name &&
    !/^(?:web-contents-media-stream|screen:|window:|tab audio|tab video|browser tab|chrome tab|tab$)/i.test(
      name,
    )
    ? 'Вкладка · ' + name
    : 'Вкладка браузера'
}
export type Speech = {
  stage?: 'recognizing'
  committed?: boolean
  text?: string
  device?: string
  language?: string
  error?: string
  partial?: boolean
}
// Keep a single transcription session while switching capture devices.
export function recognition(
  language: string,
  event: (data: Speech) => void,
  ended: (message: string) => void,
) {
  const socket = new WebSocket(
    (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/audio',
  )
  socket.onopen = () => socket.send(audioLogin(language))
  socket.onclose = () => ended('Розпізнавання відключено. Перезапустіть звук.')
  socket.onmessage = (e) => {
    const data: Speech = JSON.parse(e.data)
    if (data.error) ended(data.error)
    else event(data)
  }
  return {
    stop() {
      socket.onclose = null
      socket.onmessage = null
      socket.onopen = null
      socket.close()
    },
    send(buffer: ArrayBuffer) {
      if (socket.readyState !== WebSocket.OPEN) return
      if (socket.bufferedAmount > 200000) return ended('Затримка передачі звуку. Перезапустіть звук.')
      socket.send(buffer)
    },
  }
}
export async function soundSource(
  config: Settings,
  ended: (message: string) => void,
  shared?: MediaStream,
) {
  if (!shared && config.displayAudio && !navigator.mediaDevices?.getDisplayMedia)
    throw Error('Для передавання звуку відкрийте And у настільному Chrome або Edge.')
  if (!shared && !config.displayAudio && !navigator.mediaDevices?.getUserMedia)
    throw Error('Браузер не підтримує доступ до мікрофона.')
  const stream = shared
    ? new MediaStream(shared.getAudioTracks())
    : config.displayAudio
      ? await navigator.mediaDevices.getDisplayMedia({
          ...displayOptions,
          video: { frameRate: 1 },
        })
      : await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: config.device && config.device !== 'default' ? { exact: config.device } : undefined,
            channelCount: 1,
            echoCancellation: !config.monitor,
            noiseSuppression: !config.monitor,
            autoGainControl: !config.monitor,
          },
        })
  let closed = false
  const monitor = new Audio()
  let stopPreview: (() => void) | undefined
  function stop() {
    if (closed) return
    closed = true
    stopPreview?.()
    stream.getTracks().forEach((t) => t.stop())
    monitor.pause()
    monitor.srcObject = null
  }
  function finish(message: string) {
    if (!closed) {
      stop()
      ended(message)
    }
  }
  try {
    const track = stream.getAudioTracks()[0]
    const videoTrack = (shared ?? stream).getVideoTracks()[0]
    const surface = config.displayAudio ? displaySurface(videoTrack) : undefined
    if (!track && surface) throw new MissingDisplayAudio(soundHint(surface))
    if (!track) throw Error('Мікрофон не передав звуку. Виберіть інший пристрій.')
    // A virtual cable already carries the conference mix. Microphone echo
    // removal can erase the very system audio we are trying to transcribe.
    if (!config.displayAudio && /cable(?:-[a-z])? output/i.test(track.label) && track.applyConstraints) {
      await track
        .applyConstraints({
          ...track.getConstraints(),
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        })
        .catch(() => {
          /* Keep the working stream on devices with fixed processing. */
        })
    }
    const disconnected =
      surface === 'browser'
        ? 'Передавання звуку вкладки завершено.'
        : surface
          ? 'Передавання звуку завершено.'
          : 'Мікрофон від’єднано. Виберіть інший пристрій.'
    track.onended = () => finish(disconnected)
    for (const video of stream.getVideoTracks()) video.onended = () => finish(disconnected)
    if (!config.displayAudio && config.monitor && /cable output/i.test(track.label)) {
      monitor.srcObject = stream
      await monitor.play()
    }
    if (closed || track.readyState !== 'live')
      throw Error('Передавання звуку завершено. Виберіть джерело знову.')
    return {
      stop,
      track,
      surface,
      shared: !!shared,
      preview(update: (value: string) => void) {
        if (!shared && surface === 'browser' && videoTrack) stopPreview = tabPreview(videoTrack, update)
      },
      label: surface ? displayLabel(surface, videoTrack) : track.label,
    }
  } catch (e) {
    stop()
    throw e
  }
}

const filler =
  /^(?:угу|ага|алло|ало|добре|да|так|ок|хорошо|дякую|спасибо|окей|ой|ох|ах|ого|охо|уху|мгм|гм|мм+|[оеауіи]+|yes|ok(?:ay)?|oh|oi|uh|huh|yeah|thanks|mhm)$/iu
export function meaningful(text: string, language = 'auto') {
  // Spoken prompts often have neither a question word nor reliable punctuation.
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? []
  if (language === 'uk' && words.length === 1 && /^more$/i.test(words[0])) return false
  if (/^дякую за (?:перегляд|пояснення)$/iu.test(words.join(' '))) return false
  return words.some((word) => !filler.test(word) && (word.length >= 2 || /^\d$/.test(word)))
}
