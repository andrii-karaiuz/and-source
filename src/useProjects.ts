import { useEffect, useRef, useState } from 'react'
import { generate, type Settings } from './api'
import { choose, scan, type Folder, type Project } from './project'
import {
  listProjects,
  loadProject,
  removeProject,
  saveProject,
  restoreNotes,
  saveNotes,
  type Card,
} from './library'
import { reconcile, study, type Progress } from './knowledge'
import { fromZip, githubProject } from './archive'

type Options = {
  persist: boolean
  cacheNotes: boolean
  autoStudy: boolean
  config: () => Settings | undefined
  reset: () => void
  fail: (error: unknown) => void
}
type Directory = Folder & {
  requestPermission?: (options: { mode: 'read' }) => Promise<string>
  queryPermission?: (options: { mode: 'read' }) => Promise<string>
  isSameEntry?: (other: Folder) => Promise<boolean>
}

export function useProjects(options: Options) {
  const [project, set] = useState<Project | null>(null)
  const [cards, setCards] = useState<Card[]>([])
  const [indexing, setIndexing] = useState(false)
  const [downloading, reportDownload] = useState('')
  const [progress, show] = useState<Progress>()
  const [watch, setWatch] = useState(false)
  const [automatic, setAutomatic] = useState(true)
  const [problem, report] = useState('')
  const job = useRef<AbortController | null>(null)
  const folder = useRef<Directory | undefined>(undefined)
  const revision = useRef(0)
  const download = useRef<AbortController | null>(null)
  const active = useRef<Project | null>(null)
  const latest = useRef(options)
  latest.current = options

  function change(p: Project | null) {
    active.current = p
    set(p)
  }
  function interrupt() {
    revision.current++
    download.current?.abort()
    reportDownload('')
    job.current?.abort()
    job.current = null
    setIndexing(false)
    show(undefined)
    report('')
  }
  function failure(e: unknown) {
    if (e instanceof DOMException && e.name === 'AbortError') return
    report(e instanceof Error ? e.message : 'Не вдалося підключити проєкт.')
    latest.current.fail(e)
  }
  async function save(p: Project, notesOnly = false) {
    if (latest.current.cacheNotes && p.knowledge) {
      try {
        await saveNotes(p)
      } catch {
        report('Браузер не зміг зберегти огляд. Знання доступні до закриття вкладки.')
      }
    }
    if (!latest.current.persist) return
    const card = await saveProject(p, folder.current, notesOnly)
    setCards((old) => [card, ...old.filter((c) => c.id !== card.id)])
  }
  function disconnect() {
    interrupt()
    latest.current.reset()
    folder.current = undefined
    setWatch(false)
    change(null)
    if (latest.current.persist) localStorage.removeItem('and-current')
  }
  function attach(p: Project, root?: Directory, observe = false) {
    // Adding the first source must not discard a draft or interrupt a text answer.
    if (active.current && active.current.id !== p.id) latest.current.reset()
    folder.current = root
    setWatch(observe)
    change(p)
    if (latest.current.persist) localStorage.setItem('and-current', p.id!)
  }
  async function selectProject(id: string) {
    interrupt()
    if (!id) return disconnect()
    const marker = revision.current
    try {
      const result = await loadProject(id)
      if (marker !== revision.current) return
      if (!result) {
        localStorage.removeItem('and-current')
        return
      }
      const dir = result.folder as Directory | undefined
      const permitted = await dir?.queryPermission?.({ mode: 'read' }).catch(() => 'denied')
      if (marker === revision.current) attach(result.project, dir, permitted === 'granted')
    } catch (e) {
      failure(e)
    }
  }
  useEffect(() => {
    if (!options.persist) return
    const id = localStorage.getItem('and-current')
    void listProjects().then(setCards).catch(failure)
    if (id && !active.current) void selectProject(id)
    return () => {
      revision.current++
      job.current?.abort()
    }
  }, [options.persist])

  async function importProject(
    p: Project,
    { dir, replace, signal }: { dir?: Directory; replace?: Project; signal?: AbortSignal } = {},
  ) {
    interrupt()
    setIndexing(true)
    const marker = revision.current
    try {
      if (!p.files.length) throw Error('Немає доступних вихідних файлів.')
      let old = replace
      if (!old && latest.current.persist) {
        for (const card of cards.filter((c) => c.name === p.name)) {
          const saved = await loadProject(card.id)
          if (!saved) continue
          const src = saved.project.origin
          const sameRepo =
            p.origin?.kind === 'github' &&
            src?.kind === 'github' &&
            p.origin.ref === src.ref &&
            p.origin.repo === src.repo
          if (sameRepo || (dir && saved.folder && (await dir.isSameEntry?.(saved.folder)))) {
            old = saved.project
            break
          }
        }
      }
      p.id = old?.id || crypto.randomUUID()
      await reconcile(p, old)
      if (latest.current.cacheNotes && !p.knowledge) {
        try {
          await restoreNotes(p)
        } catch {
          report('Збережений огляд недоступний. Можна виконати аналіз у цій вкладці.')
        }
      }
      if (signal?.aborted || marker !== revision.current) return
      attach(p, dir?.snapshot ? undefined : dir, !!dir && !dir.snapshot)
      await save(p)
      return p
    } catch (e) {
      failure(e)
    } finally {
      if (marker === revision.current) setIndexing(false)
    }
  }

  async function openProject() {
    try {
      const dir = await choose()
      interrupt()
      const marker = revision.current
      setIndexing(true)
      const p = await scan(dir, undefined, () => marker !== revision.current)
      if (marker === revision.current) await importProject(p, { dir })
    } catch (e) {
      setIndexing(false)
      failure(e)
    }
  }

  async function analyze(p = active.current) {
    if (!p || job.current || p !== active.current) return
    const config = latest.current.config()
    if (!config) return
    report('')
    const controller = new AbortController()
    job.current = controller
    try {
      await study(
        p,
        async (task, context) => {
          let text = ''
          await generate(config, { task, context }, controller.signal, (delta) => {
            text += delta
          })
          return text
        },
        controller.signal,
        (info) => {
          if (job.current === controller) show(info)
        },
        async (knowledge) => {
          controller.signal.throwIfAborted()
          const next = { ...p, knowledge: { ...knowledge, notes: [...knowledge.notes] } }
          change(next)
          await save(next, true)
        },
      )
    } catch (e) {
      if (!controller.signal.aborted) failure(e)
    } finally {
      if (job.current === controller) {
        job.current = null
        show(undefined)
      }
    }
  }

  async function refreshProject(zip?: File) {
    const old = active.current
    if (!old || job.current) return
    const src = old.origin
    const marker = ++revision.current
    try {
      setIndexing(true)
      let p: Project
      let dir: Directory | undefined
      if (src?.kind === 'github') {
        const controller = new AbortController()
        download.current = controller
        try {
          p = await githubProject(src, { signal: controller.signal, progress: reportDownload })
        } finally {
          if (download.current === controller) {
            download.current = null
            reportDownload('')
          }
        }
      } else if (src?.kind === 'zip') {
        if (!zip) throw Error('Виберіть оновлений ZIP цього проєкту.')
        p = fromZip(new Uint8Array(await zip.arrayBuffer()), old.name)
      } else {
        dir = folder.current
        if (
          !dir ||
          (dir.requestPermission && (await dir.requestPermission({ mode: 'read' })) !== 'granted')
        ) {
          dir = await choose()
          if (dir.name !== old.name) throw Error('Виберіть папку цього проєкту.')
        }
        p = await scan(dir, undefined, () => marker !== revision.current)
      }
      if (marker !== revision.current) return
      const updated = await importProject(p, { dir, replace: old })
      if (latest.current.autoStudy && updated && !updated.knowledge?.completed) await analyze(updated)
    } catch (e) {
      failure(e)
    } finally {
      if (marker === revision.current) setIndexing(false)
    }
  }

  useEffect(() => {
    if (!watch || indexing || progress || !folder.current) return
    const dir = folder.current
    let dead = false
    let timer = 0
    async function check() {
      const old = active.current
      const marker = revision.current
      if (dead || !old || job.current) return
      try {
        const next = await scan(dir, old, () => dead || marker !== revision.current)
        if (dead || marker !== revision.current || job.current) return
        if (next !== old) {
          next.id = old.id
          await reconcile(next, old)
          if (dead || marker !== revision.current || job.current) return
          change(next)
          await save(next)
          if (
            latest.current.autoStudy &&
            automatic &&
            old.knowledge?.completed &&
            !next.knowledge?.completed &&
            next.files.length
          )
            await analyze(next)
        }
      } catch (e) {
        if (!dead) {
          setWatch(false)
          failure(e)
        }
      }
      if (!dead) timer = window.setTimeout(check, 15000)
    }
    timer = window.setTimeout(check, 10000)
    return () => {
      dead = true
      clearTimeout(timer)
    }
  }, [watch, project?.id, indexing, progress, automatic])

  async function forgetProject() {
    const id = active.current?.id
    if (
      !id ||
      !window.confirm('Видалити локальну копію коду та аналіз? Оригінальні файли залишаться без змін.')
    )
      return
    disconnect()
    try {
      await removeProject(id)
      setCards((old) => old.filter((c) => c.id !== id))
    } catch (e) {
      failure(e)
    }
  }
  return {
    project,
    cards,
    indexing,
    downloading,
    progress,
    watch,
    automatic,
    setAutomatic,
    problem,
    openProject,
    importProject,
    disconnect,
    selectProject,
    refreshProject,
    analyze,
    forgetProject,
    cancelAnalysis: () => job.current?.abort(),
  }
}
