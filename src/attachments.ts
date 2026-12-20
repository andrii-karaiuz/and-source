import { unzipSync } from 'fflate'
import { allowed, safeAttachmentName, sanitize } from './project'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

export type Attachment = { name: string; text?: string; image?: string; thumb?: string }
export type Area = { x: number; y: number; width: number; height: number }
export const accepts =
  'image/jpeg,image/png,image/webp,.pdf,.docx,.txt,.md,.csv,.json,.ts,.js,.py,.cs,.java,.cpp,.sql,.html,.css,.xml,.yaml,.yml,.log'
export function validateFiles(items: Attachment[]) {
  if (items.length > 5) throw Error('Можна додати до 5 вкладень за раз.')
  if (items.reduce((n, a) => n + (a.text?.length || 0), 0) > 60000)
    throw Error('Документи разом перевищують 60 000 символів. Виберіть менший фрагмент.')
  if (items.reduce((n, a) => n + (a.image?.length || 0), 0) > 3_500_000)
    throw Error('Зображення разом завеликі. Виберіть меншу ділянку або надішліть частинами.')
}

export function areaBetween(a: number[], b: number[]): Area {
  return {
    x: Math.min(a[0], b[0]),
    y: Math.min(a[1], b[1]),
    width: Math.abs(a[0] - b[0]),
    height: Math.abs(a[1] - b[1]),
  }
}
export function photo(name: string, source: CanvasImageSource, area: Area): Attachment {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  function draw(max: number, quality: number) {
    const scale = Math.min(1, max / Math.max(area.width, area.height))
    canvas.width = Math.max(1, Math.round(area.width * scale))
    canvas.height = Math.max(1, Math.round(area.height * scale))
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(source, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', quality)
  }
  let image = draw(2048, 0.91)
  if (image.length > 2_300_000) image = draw(1600, 0.82)
  if (!image.startsWith('data:image/jpeg;')) throw Error('Не вдалося прочитати зображення.')
  return { name, image, thumb: draw(140, 0.8) }
}

function docx(data: Uint8Array) {
  const file = 'word/document.xml'
  const bytes = unzipSync(data, {
    filter: (entry) => entry.name === file && entry.originalSize <= 5_000_000,
  })[file]
  if (!bytes) throw Error('Не вдалося прочитати текст DOCX.')
  const raw = new TextDecoder().decode(bytes)
  if (/<!DOCTYPE/i.test(raw)) throw Error('Непідтримуваний документ DOCX.')
  const xml = new DOMParser().parseFromString(raw, 'application/xml')
  const paragraphs = Array.from(xml.getElementsByTagNameNS('*', 'p'))
  return paragraphs
    .map((p) => Array.from(p.getElementsByTagNameNS('*', 't'), (t) => t.textContent).join(''))
    .join('\n')
}
function documentText(name: string, raw: string): Attachment {
  if (raw.includes('\u0000')) throw Error('Виберіть текстовий документ у кодуванні UTF-8.')
  const text = sanitize(raw).trim()
  if (!text) throw Error('У документі немає доступного тексту. Перевірте вміст або додайте знімок.')
  return { name, text }
}
async function pdf(name: string, data: Uint8Array) {
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist')
  GlobalWorkerOptions.workerSrc = workerUrl
  const task = getDocument({ data, useWorkerFetch: false, useWasm: false, maxImageSize: 25_000_000 })
  try {
    const doc = await task.promise
    if (doc.numPages > 100) throw Error('У PDF понад 100 сторінок. Виберіть менший документ.')
    const scans: Attachment[] = []
    let text = ''
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      const line = content.items
        .map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .trim()
      if (line) text += '\n\nСторінка ' + i + '\n' + line
      else {
        if (scans.length === 5) throw Error('Забагато сканованих сторінок. Додайте окремий знімок.')
        const canvas = document.createElement('canvas')
        const view = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: 1500 / Math.max(view.width, view.height) })
        canvas.width = viewport.width
        canvas.height = viewport.height
        await page.render({ canvas, viewport }).promise
        scans.push(
          photo('Сторінка ' + i + ' · ' + name, canvas, {
            x: 0,
            y: 0,
            width: canvas.width,
            height: canvas.height,
          }),
        )
      }
      page.cleanup()
      if (text.length > 65000) throw Error('PDF завеликий. Виберіть окремі сторінки.')
    }
    return text ? [documentText(name, text), ...scans] : scans
  } finally {
    await task.destroy()
  }
}

export async function prepare(file: File): Promise<Attachment[]> {
  const name = file.name
  if (!safeAttachmentName(name) || name.length > 136 || !sanitize(name).trim())
    throw Error('Приватний файл або неприпустима назва. Перевірте вкладення.')
  if (file.size > 20 * 1024 * 1024) throw Error('Максимальний розмір файлу — 20 МіБ.')
  if (!file.size) throw Error('Файл порожній.')
  if (/^image\/(png|jpeg|webp)$/.test(file.type) || /\.(png|jpe?g|webp)$/i.test(name)) {
    const bitmap = await createImageBitmap(file)
    try {
      return [photo(name, bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height })]
    } finally {
      bitmap.close()
    }
  }
  if (/\.pdf$/i.test(name)) return pdf(name, new Uint8Array(await file.arrayBuffer()))
  if (/\.docx$/i.test(name)) return [documentText(name, docx(new Uint8Array(await file.arrayBuffer())))]
  if (!allowed(name) && !/\.(txt|csv|log|md|tsv)$/i.test(name))
    throw Error('Виберіть фото, PDF, DOCX, текст або файл коду.')
  if (file.size > 500_000) throw Error('Текстовий файл завеликий. Виберіть частину документа.')
  return [documentText(name, new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))]
}
