import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AudioLines, Check, ChevronDown, LoaderCircle, Mic, Monitor, X } from 'lucide-react'
import { audioProblem, devices, inputChoices, micBlocked } from './media'
import type { Live } from './useLive'

// This component only mounts after the user explicitly opens the microphone picker.
// The tab button never asks for microphone access, even after a rejected prompt.
export function Microphones({ selected, choose }: { selected: string; choose: (id: string) => void }) {
  const [choices, setChoices] = useState<ReturnType<typeof inputChoices>>([])
  const [issue, setIssue] = useState('')
  const [retry, setRetry] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let closed = false,
      revision = 0,
      requesting = false
    let permission: PermissionStatus | undefined
    const media = navigator.mediaDevices
    async function refresh(request: boolean) {
      if (closed || requesting) return
      const ticket = ++revision
      let probe: MediaStream | undefined
      try {
        if (!media?.enumerateDevices || !media.getUserMedia)
          throw Error('Для вибору мікрофона відкрийте And у браузері через HTTPS.')
        if (permission?.state === 'denied') throw Error(micBlocked)
        let options = inputChoices(await devices())
        if (closed || ticket !== revision) return
        if (!options.length && request) {
          requesting = true
          probe = await media.getUserMedia({ audio: true, video: false })
          if (closed) return
          // Some browsers hide labels as soon as the temporary track stops.
          options = inputChoices(await devices())
        }
        if (closed || ticket !== revision) return
        if (!options.length) throw Error('Мікрофонів не знайдено. Перевірте підключення й дозвіл сайту.')
        setChoices(options)
        setIssue('')
      } catch (e) {
        if (closed || ticket !== revision) return
        setChoices([])
        setIssue(audioProblem(e, false))
      } finally {
        probe?.getTracks().forEach((track) => track.stop())
        if (ticket === revision) requesting = false
      }
    }
    const update = () => void refresh(false)
    const onPermission = () => void refresh(permission?.state === 'granted')
    async function init() {
      try {
        permission = await navigator.permissions?.query({ name: 'microphone' as PermissionName })
      } catch {
        /* Not available in all browsers. */
      }
      if (closed) return
      permission?.addEventListener?.('change', onPermission)
      media?.addEventListener?.('devicechange', update)
      await refresh(true)
    }
    void init()
    return () => {
      closed = true
      permission?.removeEventListener?.('change', onPermission)
      media?.removeEventListener?.('devicechange', update)
    }
  }, [retry])
  useLayoutEffect(() => {
    const box = list.current
    if (!box || box.querySelector('button:focus')) return
    const active =
      box.querySelector<HTMLButtonElement>('[aria-selected=true]') ?? box.querySelector('button')
    active?.focus({ preventScroll: true })
    active?.scrollIntoView({ block: 'nearest' })
  }, [choices, issue])
  return (
    <div ref={list} id="audio-inputs">
      {choices.length ? (
        <div role="listbox" aria-label="Мікрофони">
          {choices.map(({ id, label }) => (
            <button
              key={id}
              data-audio={id === 'default' ? 'default' : 'input'}
              role="option"
              aria-selected={selected === id}
              onClick={() => choose(id)}
            >
              {selected === id ? <Check /> : /cable output/i.test(label) ? <AudioLines /> : <Mic />}
              <span>
                {label}
                {id === 'default' && label !== 'Мікрофон за замовчуванням' && (
                  <small>За замовчуванням</small>
                )}
              </span>
            </button>
          ))}
        </div>
      ) : issue ? (
        <div className="micHelp">
          <small role="alert">{issue}</small>
          <button
            className="text"
            onClick={() => {
              setIssue('')
              setRetry((v) => v + 1)
            }}
          >
            Перевірити ще раз
          </button>
        </div>
      ) : (
        <small className="micWaiting" role="status">
          <LoaderCircle className="spin" />
          Дозвольте доступ до мікрофона, щоб побачити пристрої.
        </small>
      )}
    </div>
  )
}

export function AudioPicker({ l }: { l: Live }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const controls = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const open = l.panel === 'audio'
  const surface = l.audioSurface
  const selected = l.labels.input ? l.settings.device : ''
  const dual = !!(l.labels.input && l.labels.display)
  const { setPanel } = l
  useLayoutEffect(() => {
    // The bottom of the sources panel can be clipped by the fixed session controls.
    const panel = controls.current?.closest('.sources')
    if (panel && (l.mic || l.audioIssue) && !open) panel.scrollTop = panel.scrollHeight
  }, [l.mic, l.audioIssue, open])
  useLayoutEffect(() => {
    const button = trigger.current,
      group = controls.current,
      box = menu.current
    if (!open || !button || !box || !group) return
    group.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const position = () => {
      const rect = group.getBoundingClientRect()
      const width = Math.min(innerWidth - 20, Math.max(342, rect.width))
      const above = Math.min(innerHeight - 20, rect.top - 16),
        below = Math.min(innerHeight - 20, innerHeight - rect.bottom - 16)
      const up = above > below && below < 335
      box.style.width = width + 'px'
      box.style.left = Math.max(10, Math.min(innerWidth - width - 10, rect.right - width)) + 'px'
      box.style.top = up ? 'auto' : Math.max(10, rect.bottom + 6) + 'px'
      box.style.bottom = up ? Math.max(10, innerHeight - rect.top + 6) + 'px' : 'auto'
      box.style.maxHeight = Math.min(398, up ? above : below) + 'px'
    }
    const outside = (e: Event) => {
      if (!box.contains(e.target as Node) && !button.contains(e.target as Node)) setPanel('')
    }
    position()
    box.focus({ preventScroll: true })
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open, setPanel])
  function dismiss() {
    setPanel('')
    trigger.current?.focus({ preventScroll: true })
  }
  function openMic() {
    l.setAudioIssue('')
    setPanel('audio')
  }
  function choose(id: string) {
    dismiss()
    if (id !== selected) void l.startAudio(false, id)
  }
  return (
    <>
      <div ref={controls} className="soundInputs">
        <button
          ref={trigger}
          className="control audioTrigger"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? 'audio-inputs' : undefined}
          title={selected ? l.labels.input : 'Вибрати мікрофон'}
          disabled={!!l.pending}
          onClick={() => (open ? dismiss() : openMic())}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              openMic()
            }
          }}
        >
          {l.pending === 'audio' ? <LoaderCircle className="spin" /> : selected ? <Check /> : <Mic />}
          <span>
            {l.pending === 'audio' ? 'Підключаю…' : selected ? l.labels.input : 'Вибрати мікрофон'}
          </span>
          <ChevronDown />
        </button>
        {dual && (
          <button
            className="icon compact"
            aria-label="Від’єднати мікрофон"
            onClick={() => l.stopSource('input')}
          >
            <X />
          </button>
        )}
        <button
          className="control tabSound"
          data-audio="display"
          aria-pressed={!!surface}
          title={
            surface
              ? 'Вибрати інше джерело звуку'
              : 'Виберіть вкладку, вікно або весь екран і ввімкніть передавання звуку. Системний звук охоплює й інші програми.'
          }
          disabled={!!l.pending}
          onClick={() => void l.startAudio(true, '')}
        >
          {l.pending === 'display' ? (
            <LoaderCircle className="spin" />
          ) : surface === 'browser' && l.audioPreview ? (
            <img className="audioThumb" alt="Підключена вкладка" src={l.audioPreview} />
          ) : (
            <Monitor />
          )}
          <span>
            {l.pending === 'display'
              ? 'Виберіть джерело…'
              : surface
                ? l.labels.display
                : 'Звук вкладки, вікна чи ПК'}
          </span>
          {surface && <Check />}
        </button>
        {dual && (
          <button
            className="icon compact"
            aria-label="Від’єднати звук трансляції"
            onClick={() => l.stopSource('display')}
          >
            <X />
          </button>
        )}
      </div>
      {open &&
        createPortal(
          <div
            className="audioMenu"
            ref={menu}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'Escape' || e.key === 'Tab') {
                if (e.key === 'Escape') e.preventDefault()
                dismiss()
                return
              }
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
              e.preventDefault()
              const options = Array.from(
                e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
              )
              const i = options.indexOf(document.activeElement as HTMLButtonElement),
                n = options.length
              options[
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? n - 1
                    : (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
              ]?.focus()
            }}
          >
            <Microphones selected={selected} choose={choose} />
          </div>,
          document.body,
        )}
      {l.mic && (
        <div
          className="meter"
          role="meter"
          aria-label="Рівень звуку"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(l.level * 100)}
        >
          {Array.from({ length: 32 }, (_, i) => (
            <i key={i} className={i < l.level * 32 ? 'lit' : ''} />
          ))}
        </div>
      )}
      {l.mic && (
        <small className="audioState" role="status">
          {surface === 'browser' && 'Вкладку підключено · '}
          {surface === 'window' && 'Вікно підключено · '}
          <span className={l.signal ? 'audible' : ''}>{l.signal ? 'Звук надходить' : 'Тиша'}</span>
        </small>
      )}
      {surface && surface !== 'browser' && (
        <small>
          {surface === 'monitor'
            ? 'Чутно всі системні звуки, зокрема сповіщення.'
            : 'Можуть бути чутні й інші вікна або програми.'}
        </small>
      )}
      {l.audioIssue && (l.audioHint || l.mode === 'idle') && (
        <small role={l.audioHint ? 'status' : 'alert'}>{l.audioIssue}</small>
      )}
    </>
  )
}
