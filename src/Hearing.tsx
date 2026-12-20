import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Mic, Monitor } from 'lucide-react'
import type { Live } from './useLive'
import type { Levels } from './audioMixer'

const stages = {
  listening: 'Слухаю…',
  recognizing: 'Розпізнаю мовлення…',
  processing: 'Обробляю запитання…',
  generating: 'Генерую відповідь…',
  silent: 'Немає звуку',
  error: 'Помилка',
  paused: 'На паузі',
}

function Wave({
  levels,
  channel,
  label,
  title,
}: {
  levels: Levels
  channel: 0 | 1
  label: string
  title: string
}) {
  const bars = useRef<HTMLDivElement>(null)
  const history = useRef(new Float32Array(18))
  useLayoutEffect(() => {
    const values = history.current
    values.copyWithin(0, 1)
    values[values.length - 1] = levels[channel]
    const children = bars.current!.children
    for (let i = 0; i < values.length; i++) {
      const height = Math.round(2 + 19 * Math.sqrt(values[i]))
      const bar = children[i] as HTMLElement
      bar.style.height = height + 'px'
      bar.style.opacity = height < 4 ? '0.24' : '1'
    }
  }, [channel, levels])
  return (
    <div className="voiceSource" data-source={channel ? 'display' : 'input'} title={title}>
      {channel ? <Monitor aria-hidden="true" /> : <Mic aria-hidden="true" />}
      <span>{label}</span>
      <div
        className="voiceWave"
        ref={bars}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(levels[channel] * 100)}
      >
        {Array.from({ length: history.current.length }, (_, i) => (
          <i key={i} />
        ))}
      </div>
    </div>
  )
}

export function Hearing({ l }: { l: Live }) {
  const [silent, setSilent] = useState(false)
  const heardSource = useRef('')
  useEffect(() => {
    setSilent(false)
    if (!l.listening) {
      heardSource.current = ''
      return
    }
    if (l.signal || l.recognizing) heardSource.current = l.mic
    if (heardSource.current === l.mic) return
    const timer = window.setTimeout(() => setSilent(true), 7000)
    return () => clearTimeout(timer)
  }, [l.listening, l.signal, l.recognizing, l.mic])
  const failure = !l.audioHint && l.audioIssue
  if (l.mode === 'idle' || (!l.mic && !failure)) return null
  const stage = failure
    ? 'error'
    : !l.listening
      ? 'paused'
      : l.recognizing
        ? 'recognizing'
        : l.generating
          ? 'generating'
          : l.busy || l.queued
            ? 'processing'
            : silent && !l.signal
              ? 'silent'
              : 'listening'
  const display =
    l.audioSurface === 'browser' ? 'Вкладка' : l.audioSurface === 'window' ? 'Вікно' : 'Система'
  return (
    <section className="hearing" aria-label="Що я чую">
      <span role="status" data-stage={stage}>
        {stages[stage]}
      </span>
      {l.listening && (
        <div className="voiceSources">
          {l.labels.input && (
            <Wave
              key={'input:' + l.labels.input}
              levels={l.levels}
              channel={0}
              label={/cable output/i.test(l.labels.input) ? 'CABLE Output' : 'Мікрофон'}
              title={l.labels.input}
            />
          )}
          {l.labels.display && (
            <Wave
              key={'display:' + l.labels.display}
              levels={l.levels}
              channel={1}
              label={display}
              title={l.labels.display}
            />
          )}
        </div>
      )}
      {failure && (
        <div className="voiceError" role="alert">
          {failure}
        </div>
      )}
    </section>
  )
}
