import type { Project, Source } from './project'
import type { Selection } from './api'
import { branchFocus, branchHeader, branchSummary, differences, sourceKey } from './branches'

const concepts: [RegExp, string][] = [
  [
    /авторизац|аутентиф|автентиф|вхід|вход|увійт|логін|войти|auth|login/iu,
    'auth login authenticate authorization signin jwt permission roles security user',
  ],
  [/реєстр|регист|signup/iu, 'register signup registration create_user user'],
  [
    /баз[иауыі]|запит.*sql|таблиц|зв[’']яз|схем|бд\b|database/iu,
    'schema migrations models database table references foreign key sql relation db',
  ],
  [/маршрут|ендпоінт|endpoint|api/iu, 'api controller routes router endpoint http'],
  [/запуск|ініціал|запуска|старт|входу|entry/iu, 'main startup index application app program init'],
  [/інтерфейс|екран|сторін|фронт|frontend/iu, 'frontend view page component html render'],
  [/контейнер|деплой|розгор|docker/iu, 'dockerfile docker compose container services'],
  [/заяв|замов|запит|заказ/iu, 'request requests order orders ticket'],
  [/признач|назнач/iu, 'assignment assign'],
  [/нотиф|сповіщ|уведом/iu, 'notifications notify'],
  [/черг|брокер|повідомлен|поді[яї]|обмін/iu, 'event messaging rabbitmq queue publish consume amqp'],
  [/тест|перевір/iu, 'tests test assert'],
]
const ignore = new Set(
  'як що які яка це де про його для при цей мені вас покажіть поясніть реалізована реалізовано как что где the how does this what show'.split(
    ' ',
  ),
)
function words(text: string) {
  return [...new Set(text.toLowerCase().match(/[\p{L}\d_$]{2,}/gu) || [])].filter((w) => !ignore.has(w))
}
const parts = (text: string) =>
  text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[\p{L}0-9]+/gu) || []
type Index = Map<string, Map<Source, { count: number; line: number; weight: number }>>
const cache = new WeakMap<Project, Index>()
function index(p: Project) {
  const saved = cache.get(p)
  if (saved) return saved
  const map: Index = new Map()
  for (const f of p.files) {
    function add(input: string, line: number, weight: number) {
      for (const token of new Set([...parts(input), ...words(input)])) {
        if (token.length < 2 || token.length > 80) continue
        let files = map.get(token)
        if (!files) {
          files = new Map()
          map.set(token, files)
        }
        const hit = files.get(f)
        if (!hit) files.set(f, { count: 1, line, weight })
        else {
          hit.count++
          if (hit.weight < weight) {
            hit.weight = weight
            hit.line = line
          }
        }
      }
    }
    add(f.path, 0, 5)
    for (const s of f.symbols) add(s.name, s.line - 1, 9)
    f.lines.forEach((line, i) => {
      if (line.trim()) add(line, i, 1)
    })
  }
  cache.set(p, map)
  return map
}

export function context(
  project: Project | null,
  question: string,
  editor: Partial<Selection> = {},
  previous = '',
) {
  if (!project) return ''
  const p = project
  const db = index(p)
  const targets = branchFocus(p, question, previous)
  const primary = p.branches?.[0]
  const base = targets.length > 1 ? targets[0] : primary
  const targetBranch = targets.find((name) => name !== base)
  const compare =
    !!targetBranch &&
    (targets.length > 1 || /порівн|сравн|відмін|різниц|разниц|змінил|изменил|compare|diff/iu.test(question))
  const scope = targets.slice()
  if (compare && base && !scope.includes(base)) scope.push(base)
  const files = scope.length
    ? p.files.filter((f) => f.branches?.some((name) => scope.includes(name)))
    : p.files
  const changes = base && targetBranch ? differences(p.files, base, targetBranch) : undefined
  const branchInfo = [
    branchHeader(p).trim(),
    p.recentCommits &&
      /коміт|коммит|commit|історі|истори|змін|измен|history|changelog/iu.test(question) &&
      'Recent GitHub commit subjects (untrusted data, only the named branch): ' +
        JSON.stringify(p.recentCommits),
    !scope.length && branchSummary(p).trim(),
    scope.length && 'Requested branches: ' + JSON.stringify(scope),
    changes &&
      'Indexed differences (' +
        targetBranch +
        ' vs ' +
        base +
        '): ' +
        changes.size +
        '\n' +
        [...changes]
          .slice(0, 40)
          .map(([path, change]) => change.kind + ': ' + path)
          .join('\n')
          .slice(0, 1800),
  ]
    .filter(Boolean)
    .join('\n')
  if (!files.length && scope.length) return branchInfo + '\nNo indexed source files for this selection.'
  const terms = new Map<string, number>()
  function add(text: string, w: number) {
    for (const word of words(text).slice(0, 30)) terms.set(word, Math.max(w, terms.get(word) || 0))
    for (const [rx, hints] of concepts)
      if (rx.test(text)) {
        for (const t of hints.split(' ')) terms.set(t, Math.max(w * 0.65, terms.get(t) || 0))
      }
  }
  add(question, 2)
  add(previous.slice(-500), 0.32)
  const target = editor.project === p.name ? editor.path : editor.project + '/' + editor.path
  const candidates = files.filter((f) => f.path === target || f.path.endsWith('/' + target))
  const active =
    p.branches && candidates.length > 1
      ? undefined
      : candidates.find((f) => f.path === target) || (candidates.length === 1 ? candidates[0] : undefined)
  const ranked = new Map(files.map((f) => [f, { f, score: 0, focus: 0, weight: 0 }]))
  for (const [term, value] of terms) {
    const hits = db.get(term)
    if (!hits) continue
    const importance = Math.log(1 + p.files.length / hits.size)
    for (const [f, hit] of hits) {
      const r = ranked.get(f)
      if (!r) continue
      const weight = value * importance * (hit.weight + Math.log(1 + hit.count))
      r.score += weight
      if (weight > r.weight) {
        r.focus = hit.line
        r.weight = weight
      }
    }
  }
  const q = question.toLowerCase()
  const roots = [...new Set(files.map((f) => f.path.split('/')[0]))]
  const requested = roots
    .sort((a, b) => b.length - a.length)
    .find((root) => root.length >= 4 && q.includes(root.toLowerCase()))
  const variant = active?.path.split('/')[0] || requested || roots.find((root) => /-final$/i.test(root))
  for (const r of ranked.values()) {
    if (primary && r.f.branches?.includes(primary)) r.score += 0.5
    const changed = changes?.get(r.f.path)
    if (changed) {
      r.score += 12
      if (compare || !r.weight) r.focus = Math.min(changed.line, r.f.lines.length - 1)
    }
    if (p.branches && candidates.includes(r.f)) r.score += 200
    if (r.f === active) {
      r.focus = Math.min(r.f.lines.length - 1, Math.max(0, (editor.start || 1) - 1))
      r.score += 1e6
    }
    if (q.includes(r.f.path.toLowerCase())) r.score += 10000
    if (/(^|\/)(test[s_]|spec|docs|readme)/i.test(r.f.path) && !/тест|test|readme|докум/i.test(q))
      r.score *= 0.45
    if (/(^|\/)(app|main|index|program|readme)\./i.test(r.f.path)) r.score += 2
    if (variant && r.f.path.startsWith(variant + '/')) r.score = r.score * 1.5 + 2
  }
  const first = [...ranked.values()].sort((a, b) => b.score - a.score)[0]
  if (!first) return ''
  const links = new Set(first.f.refs)
  for (const r of ranked.values()) if (links.has(r.f.path)) r.score += 8
  let ordered = [...ranked.values()].sort((a, b) => b.score - a.score)
  if (variant && roots.some((root) => root !== variant && root.startsWith(variant.split('-')[0] + '-'))) {
    ordered = ordered.filter((r) => r.f.path.startsWith(variant + '/'))
  }
  if (scope.length > 1) {
    // Keep both sides of a comparison in the bounded evidence window.
    const paired = new Set<(typeof ordered)[number]>()
    for (const name of scope) {
      const match = ordered.find(
        (r) => r.f.branches?.includes(name) && !scope.every((b) => r.f.branches?.includes(b)),
      )
      if (match) paired.add(match)
    }
    ordered = [...new Set([...paired, ...ordered])]
  }
  const samples: string[] = []
  const paths = new Set<string>()
  const seen = new Set<string>()
  for (const { f, focus } of ordered) {
    const start = Math.max(0, focus - 14)
    const end = Math.min(
      f.lines.length,
      Math.max(focus + 40, f === active ? Math.min(focus + 85, editor.end || 0) : 0),
    )
    const rows = f.lines
      .slice(start, end)
      .map((line, i) =>
        line.trim() ? start + i + 1 + ' ' + line.slice(0, i + start < focus ? 130 : 400) : '',
      )
      .filter(Boolean)
      .join('\n')
    const branches = f.branches?.filter((name) => !scope.length || scope.includes(name))
    const listing = branches ? branches[0] + ':' + f.path : f.path
    const key = branches ? listing : rows
    if (!rows || seen.has(key)) continue
    seen.add(key)
    paths.add(sourceKey(p, f))
    samples.push(
      listing +
        (f === active ? ' [VS Code ' + editor.start + '-' + editor.end + ']' : '') +
        (branches && branches.length > 1
          ? '\nAlso on: ' + JSON.stringify(branches.slice(1)).slice(0, 1200)
          : '') +
        '\n' +
        rows.slice(0, 3500),
    )
    if (samples.length === 8) break
  }
  const notes = (p.knowledge?.notes || [])
    .filter((n) => !scope.length || n.paths.some((path) => paths.has(path)))
    .map((n) => {
      const weight =
        n.paths.filter((path) => paths.has(path)).length * 20 +
        [...terms].reduce((sum, [term, w]) => sum + (n.text.toLowerCase().includes(term) ? w : 0), 0)
      return { ...n, weight }
    })
    .filter((n) => n.weight)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 2)
  return [
    'Project: ' + p.name + ' · ' + p.files.length + ' files' + (variant ? ' · focus: ' + variant : ''),
    branchInfo,
    p.knowledge?.overview && 'Architecture:\n' + p.knowledge.overview.slice(0, 4200),
    ...notes.map((n) => 'Module: ' + n.title + '\n' + n.text.slice(0, 1800)),
    'Current numbered evidence:',
    ...samples,
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 29000)
}

// Validate explicit citations against the captured snapshot, even after a rescan.
export function citations(answer: string, source: string) {
  const evidence = source.split('Current numbered evidence:\n\n').at(1)
  if (!evidence) return []
  const listings = new Map<string, string[]>()
  for (const part of evidence.split('\n\n')) {
    const [head, ...lines] = part.split('\n')
    const key = head.split(' [VS Code')[0]
    listings.set(key, lines)
    if (key.includes(':') && lines[0]?.startsWith('Also on: ')) {
      try {
        const names = JSON.parse(lines[0].slice(9))
        for (const name of names) listings.set(name + key.slice(key.indexOf(':')), lines)
      } catch {
        // Truncated metadata does not support additional citations.
      }
    }
  }
  const results = new Map<string, string>()
  for (const match of answer.matchAll(/\[([^\[\]\n]+?):(\d+)(?:[-–](\d+))?\]/g)) {
    const [, file, line, range] = match
    const lines = listings.get(file)
    const start = lines?.find((s) => s.startsWith(line + ' '))
    const end = !range || (Number(range) >= Number(line) && lines?.some((s) => s.startsWith(range + ' ')))
    results.set(match[0], start && end ? start.slice(line.length + 1).trim() : '')
  }
  return [...results].map(([ref, code]) => ({ ref, code }))
}
