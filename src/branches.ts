import type { Project, Source } from './project'

// Paths stay relative to the repository. This identifier distinguishes the versions
// in module notes, progress accounting and retrieval without creating fake paths.
export function sourceKey(p: Project, file: Source) {
  if (!file.branches) return file.path
  const scope =
    file.branches.length === p.branches?.length
      ? 'all branches'
      : 'branches ' + JSON.stringify(file.branches)
  return file.path + ' (' + scope + ')'
}

export function branchHeader(p: Project) {
  if (!p.branches) return ''
  return (
    'GitHub branch snapshots. Default: ' +
    p.branches[0] +
    '. Branches: ' +
    JSON.stringify(p.branches).slice(0, 4500) +
    '\n'
  )
}

const reports = new WeakMap<Source[], string>()
export function branchSummary(p: Project) {
  if (!p.branches) return ''
  const cached = reports.get(p.files)
  if (cached) return cached
  const [base, ...others] = p.branches
  const primary = new Set(p.files.filter((f) => f.branches?.includes(base)).map((f) => f.path))
  const totals = new Map(others.map((name) => [name, { same: 0, changed: 0, added: 0 }]))
  for (const f of p.files) {
    const kind = f.branches?.includes(base) ? 'same' : primary.has(f.path) ? 'changed' : 'added'
    for (const name of f.branches ?? []) {
      const counts = totals.get(name)
      if (counts) counts[kind]++
    }
  }
  const report = [
    'Indexed paths vs ' +
      base +
      ' (' +
      primary.size +
      '): branch | same | different | additional | missing',
  ]
  for (const [name, { same, changed, added }] of totals)
    report.push([name, same, changed, added, primary.size - same - changed].join(' | '))
  const result = report.join('\n').slice(0, 2400) + '\n'
  reports.set(p.files, result)
  return result
}

function mentions(text: string, label: string) {
  const escaped = label.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
  return new RegExp('(?:^|[^\\p{L}\\d_/-])' + escaped + '(?![\\p{L}\\d_/-]|\\.[\\p{L}\\d])', 'iu').test(
    text,
  )
}

function practicalNumber(text: string) {
  const q = text.toLowerCase().replace(/[’ʼ'\x60]/g, '')
  const digits =
    q.match(/(?:^|[^\p{L}])(?:пз|pz|практ[\p{L}]*\s*(?:робот[\p{L}]*|работ[\p{L}]*)?)\s*[-№#]?\s*(\d+)/u) ||
    q.match(/(\d+)(?:-[\p{L}]+)?\s*(?:пз|практ)/u)
  if (digits) return Number(digits[1])
  const ordinal = q.match(
    /(?:^|[^\p{L}])(перш|перв|друг|втор|трет|четверт|четвёрт|пят|шост|шест|сьом|седьм|восьм|девят|десят)[\p{L}]*\s+(?:пз|практ)/u,
  )
  if (ordinal)
    return [
      '',
      'перш перв',
      'друг втор',
      'трет',
      'четверт четвёрт',
      'пят',
      'шост шест',
      'сьом седьм',
      'восьм',
      'девят',
      'десят',
    ].findIndex((s) => s.includes(ordinal[1]))
}

export function branchTargets(branches: string[], question: string) {
  const found = new Set(branches.filter((name) => mentions(question, name)))
  const byLeaf = new Map<string, string[]>()
  for (const name of branches) {
    const leaf = name.split('/').at(-1)!.toLowerCase()
    const group = byLeaf.get(leaf) ?? []
    group.push(name)
    byLeaf.set(leaf, group)
  }
  for (const [leaf, group] of byLeaf) {
    if (group.length === 1 && leaf.length > 1 && mentions(question, leaf)) found.add(group[0])
  }
  const n = practicalNumber(question)
  if (n) {
    const matches = branches.filter((name) => {
      const digits = name.match(/(?:^|[/_-])(?:пз|pz)[_-]?(\d+)(?:$|[/_-])/iu)
      return digits && Number(digits[1]) === n
    })
    if (matches.length === 1) found.add(matches[0])
  }
  return [...found]
}

export function branchFocus(p: Project, question: string, previous: string) {
  if (!p.branches) return []
  const targets = branchTargets(p.branches, question)
  const general = /(?:усі|всі|всіх|усіх|все|всех|all)\s+(?:гіл|вет|branch)/iu.test(question)
  if (!targets.length && !general && previous) {
    // A short follow-up can omit the branch name.
    if (
      /^(?:а |і |там |а де|що ще|поясни доклад|докладніше|детальніше|продовж|а как|там\?|а що)/iu.test(
        question.trim(),
      )
    )
      return branchTargets(p.branches, previous)
  }
  return targets
}

// Compare only indexed snapshots. Missing evidence can also mean a filtered file.
export function differences(files: Source[], base: string, target: string) {
  const left = new Map<string, Source>()
  const right = new Map<string, Source>()
  for (const f of files) {
    if (f.branches?.includes(base)) left.set(f.path, f)
    if (f.branches?.includes(target)) right.set(f.path, f)
  }
  const changes = new Map<string, { kind: string; line: number }>()
  for (const [path, current] of right) {
    const old = left.get(path)
    if (current === old) continue
    let line = 0
    if (old) {
      while (line < current.lines.length && current.lines[line] === old.lines[line]) line++
    }
    changes.set(path, { kind: old ? 'differs' : 'only in target', line })
  }
  for (const path of left.keys()) {
    if (!right.has(path)) changes.set(path, { kind: 'only in base', line: 0 })
  }
  return changes
}
