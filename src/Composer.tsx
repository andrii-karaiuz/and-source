import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { ArrowUp, FileText, Plus, X, LoaderCircle } from 'lucide-react'
import {
  accepts,
  areaBetween,
  photo,
  prepare,
  validateFiles,
  type Area,
  type Attachment,
} from './attachments'
import type { Live } from './useLive'
import './composer.css'

type Preview = { file: Attachment; index: number }

function PreviewDialog({
  preview,
  save,
  close,
}: {
  preview: Preview
  save: (file: Attachment) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const anchor = useRef<number[] | null>(null)
  const [area, setArea] = useState<Area>()
  const { file } = preview
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function point(e: PointerEvent) {
    const rect = picture.current!.getBoundingClientRect()
    const clamp = (n: number) => Math.min(1, Math.max(n, 0))
    return [clamp((e.clientX - rect.left) / rect.width), clamp((e.clientY - rect.top) / rect.height)]
  }
  function drag(e: PointerEvent) {
    if (!anchor.current || !e.isPrimary) return
    setArea(areaBetween(anchor.current, point(e)))
  }
  const cropped = area && area.width > 0.005 && area.height > 0.005 ? area : undefined
  function apply() {
    const el = picture.current
    if (!el?.naturalWidth || !cropped) return
    const { x, y, width, height } = cropped
    save(
      photo(file.name, el, {
        x: x * el.naturalWidth,
        y: y * el.naturalHeight,
        width: width * el.naturalWidth,
        height: height * el.naturalHeight,
      }),
    )
  }
  return (
    <dialog
      ref={dialog}
      className="fileDialog"
      aria-label={file.name}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <section>
        <header>
          <h2>{file.name}</h2>
          <button type="button" className="icon" onClick={close} aria-label="Закрити">
            <X />
          </button>
        </header>
        {file.image ? (
          <>
            <p>Виділіть потрібну ділянку мишею або пальцем. Перевірте, чи не видно приватних даних.</p>
            <div
              className="cropSurface"
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                anchor.current = point(e)
                setArea(undefined)
              }}
              onPointerMove={drag}
              onPointerUp={(e) => {
                drag(e)
                anchor.current = null
              }}
              onPointerCancel={() => {
                anchor.current = null
                setArea(undefined)
              }}
            >
              <img ref={picture} draggable={false} src={file.image} alt="Попередній перегляд" />
              {cropped && (
                <div
                  className="selectionRect"
                  style={{
                    left: cropped.x * 100 + '%',
                    top: cropped.y * 100 + '%',
                    width: cropped.width * 100 + '%',
                    height: cropped.height * 100 + '%',
                  }}
                />
              )}
            </div>
            <footer>
              {cropped && (
                <button type="button" className="text" onClick={() => setArea(undefined)}>
                  Скинути виділення
                </button>
              )}
              <button type="button" className="control" onClick={close}>
                Скасувати
              </button>
              <button type="button" className="primary" onClick={cropped ? apply : close}>
                {cropped ? 'Обрізати' : 'Готово'}
              </button>
            </footer>
          </>
        ) : (
          <pre>{file.text}</pre>
        )}
      </section>
    </dialog>
  )
}

export function Composer({
  l,
  unavailable,
  onSend,
}: {
  l: Live
  unavailable: boolean
  onSend: () => void
}) {
  const [items, setItems] = useState<Attachment[]>([])
  const [preview, setPreview] = useState<Preview>()
  const [pending, busy] = useState(false)
  const [dragging, drag] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const question = useRef<HTMLTextAreaElement>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const canSend = l.connected && !pending && !preview && !!(items.length || l.draft.trim())
  function send() {
    if (canSend && l.ask(undefined, undefined, items)) {
      setItems([])
      onSend()
    }
  }
  function commit(files: Attachment[]) {
    validateFiles(files)
    if (!mounted.current) return
    setItems(files)
    setPreview(undefined)
    l.setError('')
    requestAnimationFrame(() => question.current?.focus())
  }
  async function add(files: File[]) {
    if (!files.length || pending || unavailable || preview) return
    busy(true)
    try {
      if (items.length + files.length > 5) throw Error('Можна додати до 5 вкладень за раз.')
      const next = [...items]
      for (const file of files) {
        next.push(...(await prepare(file)))
        validateFiles(next)
      }
      commit(next)
    } catch (e) {
      if (mounted.current)
        l.setError(
          e instanceof Error && /[а-яіїє]/i.test(e.message)
            ? e.message
            : 'Не вдалося прочитати файл. Перевірте формат або захист документа.',
        )
    } finally {
      busy(false)
    }
  }
  const receiveFiles = useEffectEvent((files: FileList) => void add(Array.from(files)))
  useEffect(() => {
    const chat = question.current?.closest<HTMLElement>('.chat')
    if (!chat) return
    function paste(e: ClipboardEvent) {
      if (!e.clipboardData?.files.length || document.querySelector('dialog[open]')) return
      if (e.target !== document.body && !chat?.contains(e.target as Node)) return
      if (e.target instanceof HTMLInputElement) return
      e.preventDefault()
      receiveFiles(e.clipboardData.files)
    }
    function hover(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      drag(true)
    }
    function leave(e: DragEvent) {
      if (!(e.relatedTarget instanceof Node) || !chat?.contains(e.relatedTarget)) drag(false)
    }
    function drop(e: DragEvent) {
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      drag(false)
      receiveFiles(e.dataTransfer.files)
    }
    document.addEventListener('paste', paste)
    chat.addEventListener('dragover', hover)
    chat.addEventListener('dragleave', leave)
    chat.addEventListener('drop', drop)
    return () => {
      document.removeEventListener('paste', paste)
      chat.removeEventListener('dragover', hover)
      chat.removeEventListener('dragleave', leave)
      chat.removeEventListener('drop', drop)
    }
  }, [])
  function save(file: Attachment) {
    try {
      commit(items.map((a, i) => (i === preview?.index ? file : a)))
    } catch (e) {
      setPreview(undefined)
      l.fail(e)
    }
  }
  return (
    <>
      <form
        className={'composeBox' + (dragging ? ' dropReady' : '')}
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        {items.length > 0 && (
          <div className="fileTray" aria-label="Вкладення">
            {items.map((a, i) => (
              <div className="fileTile" key={i}>
                <button
                  type="button"
                  disabled={pending}
                  title={a.name}
                  aria-label={'Переглянути ' + a.name}
                  onClick={() => setPreview({ file: a, index: i })}
                >
                  {a.thumb ? <img src={a.thumb} alt="" /> : <FileText />}
                  <span>
                    {a.name}
                    <small>
                      {a.text ? a.text.length.toLocaleString('uk-UA') + ' симв.' : 'Зображення'}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={pending}
                  aria-label={'Видалити ' + a.name}
                  onClick={() => setItems(items.filter((_, j) => i !== j))}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
        )}
        <input
          type="file"
          ref={input}
          hidden
          multiple
          accept={accepts}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            void add(files)
          }}
        />
        <button
          type="button"
          className="addFile"
          aria-label="Додати фото або файли"
          disabled={pending || unavailable || items.length >= 5}
          title="Додати фото або файли"
          onClick={() => input.current?.click()}
        >
          {pending ? <LoaderCircle className="spin" /> : <Plus />}
        </button>
        <textarea
          ref={question}
          aria-label="Запитання"
          aria-describedby="input-status"
          disabled={unavailable}
          rows={1}
          maxLength={4000}
          value={l.draft}
          onChange={(e) => l.setDraft(e.target.value)}
          placeholder={
            unavailable
              ? 'ChatGPT поки недоступний'
              : pending
                ? 'Підготовка вкладення…'
                : items.length
                  ? 'Запитайте про вкладення…'
                  : 'Напишіть запитання…'
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button className="send" disabled={!canSend} aria-label="Надіслати">
          <ArrowUp />
        </button>
      </form>
      {preview && <PreviewDialog preview={preview} close={() => setPreview(undefined)} save={save} />}
    </>
  )
}
