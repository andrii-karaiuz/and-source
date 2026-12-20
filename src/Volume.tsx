import { useEffect, useRef, useState } from 'react'
import { Volume1, Volume2, VolumeX } from 'lucide-react'
import { createReader } from './reader'
import type { Live } from './useLive'

const speeds = [0.5, 0.75, 1, 1.25, 1.5]
export function Volume({ l }: { l: Live }) {
  const [speed, setSpeed] = useState(() => {
    const stored = Number(localStorage.getItem('and-reading-speed'))
    return speeds.includes(stored) ? stored : 1
  })
  const [value, setValue] = useState(0)
  const [empty, setEmpty] = useState(false)
  const beforeEdit = useRef(0)
  const previous = useRef(50)
  const player = useRef<ReturnType<typeof createReader> | null>(null)
  const readingComment = useRef<number | undefined>(undefined)
  const lastComment = useRef<number | undefined>(undefined)
  const Icon = value === 0 ? VolumeX : value < 50 ? Volume1 : Volume2
  const toggle = value ? 'Вимкнути голос ШІ' : 'Увімкнути голос ШІ'
  const latest = l.history.findLast((item) => item.state !== 'listening' && item.state !== 'queued')
  const enabled = value > 0

  function stop() {
    l.reading.current = undefined
    player.current?.stop()
    player.current = null
  }
  function fail() {
    stop()
    setEmpty(false)
    setValue(0)
    l.setError(
      'Не вдалося озвучити відповідь. Перевірте дозвіл на звук у браузері. Текст залишився в чаті.',
    )
  }
  function change(next: number) {
    setEmpty(false)
    if (value === next) return
    if (value > 0) previous.current = value
    setValue(next)
    if (!next) return stop()
    try {
      if (!player.current) {
        player.current = createReader(next, fail, speed)
        l.reading.current = player.current.playing
      } else player.current.volume(next)
    } catch {
      fail()
    }
  }

  useEffect(() => {
    if (!enabled) return
    if (readingComment.current !== undefined && (!l.commenting || !latest?.commentary)) {
      if (player.current?.playing()) stop()
      readingComment.current = undefined
    }
    if (latest?.commentary && (!l.commenting || latest.id === lastComment.current)) return
    if (latest?.answer && (latest.state === 'writing' || latest.state === 'done')) {
      if (!player.current) {
        player.current = createReader(value, fail, speed)
        l.reading.current = player.current.playing
      }
      if (latest.commentary) lastComment.current = readingComment.current = latest.id
      player.current?.update(latest.id, latest.answer, latest.state === 'done')
    }
  }, [enabled, latest, l.commenting])
  useEffect(() => {
    window.addEventListener('pagehide', stop)
    return () => {
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [])
  return (
    <div className="volume" title="Локальне озвучення відповідей ШІ. На 0% залишиться лише текст.">
      <button
        type="button"
        title={toggle}
        aria-label={toggle}
        onClick={() => change(value ? 0 : previous.current)}
      >
        <Icon aria-hidden="true" />
      </button>
      <label htmlFor="answer-volume">Голос ШІ</label>
      <input
        id="answer-volume"
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        style={{ backgroundSize: value + '% 5px, 100% 5px' }}
        aria-label="Гучність голосу ШІ"
        aria-valuetext={value + '%'}
        onChange={(event) => change(event.currentTarget.valueAsNumber)}
      />
      <label className="volumePercent" title="Введіть гучність від 0 до 100%">
        <input
          type="number"
          inputMode="numeric"
          min={0}
          max={100}
          step={1}
          aria-label="Гучність голосу ШІ у відсотках"
          value={empty ? '' : value}
          onFocus={(event) => {
            beforeEdit.current = value
            event.currentTarget.select()
          }}
          onChange={(event) => {
            const next = event.currentTarget.valueAsNumber
            if (!Number.isFinite(next)) setEmpty(true)
            else change(Math.max(0, Math.min(100, Math.round(next))))
          }}
          onBlur={() => setEmpty(false)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') change(beforeEdit.current)
            if (event.key === 'Enter' || event.key === 'Escape') {
              event.preventDefault()
              event.currentTarget.blur()
            }
          }}
        />
        <span aria-hidden="true">%</span>
      </label>
      <select
        className="readingRate"
        title="Швидкість читання"
        aria-label="Швидкість читання"
        value={speed}
        onChange={(event) => {
          const next = Number(event.target.value)
          setSpeed(next)
          player.current?.speed(next)
          localStorage.setItem('and-reading-speed', String(next))
        }}
      >
        {speeds.map((rate) => (
          <option value={rate} key={rate}>
            {rate.toLocaleString('uk-UA')}×
          </option>
        ))}
      </select>
    </div>
  )
}
