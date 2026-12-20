import type { Knowledge, ModuleNote, Project, Source } from './project'
import { branchHeader, branchSummary, sourceKey } from './branches'

export type Progress = { title: string; studied: number; percent: number; total: number; calls: number }
type Analyze = (task: 'module' | 'overview', context: string) => Promise<string>
type Piece = { id: string; body: string; paths: string[]; title: string; shared: boolean }
const budget = 72000
const encoder = new TextEncoder()
async function digest(text: string) {
  const data = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  return Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2, '0')).join('')
}

function moduleOf(path: string) {
  const parts = path.split('/')
  const i = parts.findIndex((s) => /^(services|apps|packages|modules|src|lib)$/i.test(s))
  if (i >= 0 && i + 2 < parts.length) return parts.slice(i, i + 2).join('/')
  return parts.length < 2
    ? 'Огляд і конфігурація'
    : parts.slice(Math.max(0, parts.length - 3), -1).join('/')
}
function* numbered(file: Source) {
  let body = ''
  for (let i = 0; i < file.lines.length; i++) {
    const text = file.lines[i].trimEnd()
    if (!text.trim()) continue
    for (let j = 0; j < text.length; j += 12000) {
      const row = i + 1 + (j ? ' … ' : ' ') + text.slice(j, j + 12000) + '\n'
      if (body.length + row.length > 52000) {
        yield body
        body = ''
      }
      body += row
    }
  }
  if (body) yield body
}

// A content hash never replaces a file path. Keep the aliases for every version,
// but send the same listing once. Splits retain physical source line numbers.
export async function prepare(project: Project) {
  const groups = new Map<string, { file: Source; paths: string[]; shared: boolean }>()
  const items = project.files
    .slice()
    .sort(
      (a, b) =>
        Number(!a.path.includes('-final/')) - Number(!b.path.includes('-final/')) ||
        a.path.localeCompare(b.path),
    )
  for (let i = 0; i < items.length; i += 64) {
    const subset = items.slice(i, i + 64)
    const keys = await Promise.all(subset.map((f) => digest(f.lines.join('\n'))))
    subset.forEach((file, n) => {
      const copy = groups.get(keys[n])
      const path = sourceKey(project, file)
      const shared = !!file.branches && file.branches.length === project.branches?.length
      if (copy) {
        copy.paths.push(path)
        copy.shared &&= shared
      } else groups.set(keys[n], { file, paths: [path], shared })
    })
  }
  const pieces: Piece[] = []
  for (const { file, paths, shared } of groups.values()) {
    const title = moduleOf(file.path)
    for (const text of numbered(file)) {
      const body =
        '\nFILE ' +
        paths[0].slice(0, 8000) +
        '\n' +
        (paths.length > 1 ? 'Identical copies: ' + paths.slice(1).join(', ').slice(0, 8000) + '\n' : '') +
        text
      pieces.push({ body, id: await digest(JSON.stringify(paths) + text), paths, title, shared })
    }
  }
  return pieces.sort((a, b) => a.title.localeCompare(b.title) || a.paths[0].localeCompare(b.paths[0]))
}

function remaining(pieces: Piece[], memory?: Knowledge) {
  const available = new Set(pieces.map((p) => p.id))
  const notes = (memory?.notes || []).filter((n) => n.members.every((id) => available.has(id)))
  const used = new Set(notes.flatMap((n) => n.members))
  return { notes, todo: pieces.filter((p) => !used.has(p.id)) }
}
export async function reconcile(p: Project, old?: Project) {
  if (!old?.knowledge) return p
  const { notes, todo } = remaining(await prepare(p), old.knowledge)
  p.knowledge =
    !todo.length && notes.length === old.knowledge.notes.length && branchHeader(p) === branchHeader(old)
      ? old.knowledge
      : { notes, overview: '', reductions: old.knowledge.reductions }
  return p
}

function batches<T>(values: T[], size: (v: T) => number) {
  const packs: T[][] = []
  let used = 0
  for (const v of values) {
    const n = size(v)
    if (!packs.length || used + n > budget) {
      packs.push([])
      used = 0
    }
    packs.at(-1)!.push(v)
    used += n
  }
  return packs
}

export async function study(
  project: Project,
  analyze: Analyze,
  signal: AbortSignal,
  progress: (p: Progress) => void,
  checkpoint: (memory: Knowledge) => Promise<void>,
) {
  const total = project.files.length
  let calls = 0
  progress({ percent: 0, studied: 0, total, title: 'Зіставлення змін', calls })
  const pieces = await prepare(project)
  if (!pieces.length) throw Error('Немає коду для аналізу після фільтрації.')
  const { notes, todo } = remaining(pieces, project.knowledge)
  const reductions = { ...project.knowledge?.reductions }
  const memory: Knowledge = { notes, overview: '', reductions }
  const pending = new Map<string, number>()
  for (const piece of todo) for (const path of piece.paths) pending.set(path, (pending.get(path) || 0) + 1)
  const report = (title: string, percent = Math.floor((90 * (total - pending.size)) / total)) =>
    progress({ title, studied: total - pending.size, total, percent, calls })
  async function run(task: 'module' | 'overview', input: string) {
    signal.throwIfAborted()
    calls++
    const summary = task === 'overview' ? branchSummary(project) : ''
    const text = (await analyze(task, branchHeader(project) + summary + input)).trim()
    signal.throwIfAborted()
    if (!text) throw Error('Модель не повернула опис. Повторіть аналіз.')
    return text.slice(0, 16000)
  }
  // Keep shared modules reusable when code changes on just one branch.
  const packs = project.branches
    ? [true, false].flatMap((shared) =>
        batches(
          todo.filter((piece) => piece.shared === shared),
          (piece) => piece.body.length,
        ),
      )
    : batches(todo, (piece) => piece.body.length)
  for (const pack of packs) {
    const title = [...new Set(pack.map((p) => p.title))].slice(0, 3).join(' · ')
    report(title)
    const members = pack.map((p) => p.id)
    const paths = [...new Set(pack.flatMap((p) => p.paths))]
    const key = await digest(members.join())
    const text = await run('module', pack.map((p) => p.body).join(''))
    notes.push({ key, title, members, paths, text })
    for (const piece of pack)
      for (const path of piece.paths) {
        const left = pending.get(path)! - 1
        if (left) pending.set(path, left)
        else pending.delete(path)
      }
    await checkpoint(memory)
    report(title)
  }
  let layer = notes.map((n) => n.title + '\n' + n.text)
  const active: Record<string, string> = {}
  while (layer.join('\n\n').length > budget) {
    const next: string[] = []
    for (const pack of batches(layer, (s) => s.length + 2)) {
      const input = pack.join('\n\n')
      const key = await digest(input)
      report('Зіставлення модулів', 93)
      active[key] = reductions[key] ||= await run('overview', input)
      next.push(active[key])
      await checkpoint(memory)
    }
    layer = next
  }
  report('Архітектура та сценарії виконання', 97)
  signal.throwIfAborted()
  const overview =
    project.knowledge?.completed && !todo.length && notes.length === project.knowledge.notes.length
      ? project.knowledge.overview
      : await run('overview', layer.join('\n\n'))
  const final: Knowledge = { notes, overview, reductions: active, completed: Date.now() }
  await checkpoint(final)
  report('Проєкт проаналізовано', 100)
  return final
}
