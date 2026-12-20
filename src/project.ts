import type { Selection } from './api'

const exclude =
  /(^|\/)(\.(?!github\/workflows\/)|node_modules\/|venv\/|env\/|bin\/|obj\/|build\/|target\/|dist\/|out\/|vendor\/|coverage\/|packages-cache\/|__pycache__\/|release\/|third_party\/|generated\/)|secret|password|credential|(?:access|refresh|personal)[_-]?token|private[-_]?key|[._-]key[s]?\.|id_rsa|lock\.json|\.min\.|\.g\.cs|service[-_]?account|(?:^|\/)(?:keys?|token|auth|passwd|secrets?|kubeconfig|local)(?:\.[^.\/]+)?\.(?:json|yaml|yml|ini|toml|xml|txt|conf)|\.env/i
const types: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  jsx: 'JSX',
  mjs: 'JavaScript',
  py: 'Python',
  cs: 'C#',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
  h: 'C/C++',
  hpp: 'C++',
  go: 'Go',
  rs: 'Rust',
  rb: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  vue: 'Vue',
  kt: 'Kotlin',
  dart: 'Dart',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  sql: 'SQL',
  svelte: 'Svelte',
  csproj: '.NET',
  fs: 'F#',
  razor: 'Razor',
  scala: 'Scala',
  r: 'R',
  md: 'Markdown',
  mdx: 'MDX',
  rst: 'RST',
  yaml: 'YAML',
  yml: 'YAML',
  json: 'JSON',
  xml: 'XML',
  sh: 'Shell',
  ps1: 'PowerShell',
  toml: 'TOML',
  prisma: 'Prisma',
  graphql: 'GraphQL',
  tf: 'Terraform',
  gradle: 'Gradle',
  kts: 'Kotlin',
  ipynb: 'Jupyter',
  mts: 'TypeScript',
  cjs: 'JavaScript',
  proto: 'Protobuf',
  properties: 'Properties',
  conf: 'Config',
  ini: 'Config',
  xaml: 'XAML',
  cshtml: 'Razor',
  lua: 'Lua',
  ex: 'Elixir',
  pl: 'Perl',
  phtml: 'PHP',
  bat: 'Batch',
  htm: 'HTML',
  fsproj: '.NET',
  sln: '.NET',
}
export function safeAttachmentName(path: string) {
  return !exclude.test(path) && !/[:\\/\x00-\x1f]/.test(path) && !/^local\./i.test(path)
}
export function allowed(path: string) {
  return (
    !exclude.test(path) &&
    !/(^|\/)(?:config\.local|local\.|\.{1,2}\/)|[:\\\x00-\x1f]/.test(path) &&
    !/^(?:\/|.*\/(?:__proto__|constructor)\/)/.test(path) &&
    (Object.hasOwn(types, path.split('.').pop()!.toLowerCase()) ||
      /(^|\/)(requirements[\w.-]*\.txt|go\.mod|dockerfile(?:\.\w+)?|makefile|gemfile|procfile|cmakelists\.txt)$/i.test(
        path,
      ))
  )
}

// Preserve physical line numbers. Drop literal-bearing credentials and opaque
// material before indexing, saving or constructing any provider request.
const sensitive =
  /(?:password|passwd|pwd\b|secret|api[_. -]?key|token|bearer\b|credentials|authorization|cookie|private[ _-]?key|connectionstring|database_url|dsn\b|client_id|access_key|парол|токен|(?:^|\W)(?:key|auth|pass|sas)\b)[^()\n]{0,80}[:=]|(?:password|passwd|pwd\b|secret|api[_. -]?key|token|bearer |credentials|authorization|cookie|private[ _-]?key|connectionstring|database_url|парол|токен).{0,160}["'\x60]|:\/\/[^/\s]+:[^/\s]+@|(?:sk-|gh[opsur]_|github_pat_|AKIA|AIza|glpat-|xox[baprs]-|eyJ)[\w-]{8,}|[A-Za-z\d+/=_-]{42,}|(?:identified\s+by|with\s+password|--password\b|[?&](?:sig|key|code|token)=)|<[^>]*(?:key|pass|secret|token|auth)[^>]*>|^\s*(?:insert\s+into\s+.*(?:users|accounts)|copy\s+\w+.*from stdin)/i
export function sanitize(raw: string) {
  if (raw.includes('\u0000') || /-----BEGIN [^-]*(?:PRIVATE KEY|OPENSSH|CERTIFICATE)-----/i.test(raw))
    return ''
  let block: string | undefined
  let indent = -1
  return raw
    .split(/\r?\n/)
    .map((line) => {
      if (block) {
        if (line.includes(block)) block = undefined
        return ''
      }
      if (indent >= 0) {
        if (!line.trim() || line.search(/\S/) > indent) return ''
        indent = -1
      }
      const privateLine =
        /(?:passw(?:or)?d|passphrase|passwd|pwd\b|secret|api[_. -]?key|access[_. -]?key|парол|private[ _-]?key|authorization:\s*\S|bearer\s+\S|cookie\s*:|токен|\.env\b|\b(?:dsn|token|auth)\s+[\w./+-]{6,}|\b(?:admin|root):[^/\s]|--(?:user|pass|token)\b|\bssh-(?:rsa|ed25519)\b)/i.test(
          line,
        )
      if (privateLine || sensitive.test(line)) {
        const quote = line.match(/[:=]\s*("""|'''|["'\x60])/)?.[1]
        if (quote && line.split(quote).length === 2) block = quote
        else if (/[:=]\s*[|>+-]*\s*$/.test(line)) indent = line.search(/\S/)
        else if (/[:=]\s*\[\s*$/.test(line)) block = ']'
        else if (/[:=]\s*\{\s*$/.test(line)) block = '}'
        if (/copy\s+\w+.*from stdin/i.test(line)) block = '\\.'
        return ''
      }
      return line
    })
    .join('\n')
}

export type ModuleNote = { key: string; title: string; paths: string[]; members: string[]; text: string }
export type Knowledge = {
  notes: ModuleNote[]
  overview: string
  reductions: Record<string, string>
  completed?: number
}
export type Origin =
  | { kind: 'github'; repo: string; ref: string; authenticated: boolean; base?: string }
  | { kind: 'zip' | 'folder' }
export type Source = {
  path: string
  branches?: string[]
  lines: string[]
  symbols: { name: string; line: number }[]
  refs: string[]
  stamp: string
}
export type Project = {
  name: string
  recentCommits?: { branch: string; entries: string[] }
  branches?: string[]
  files: Source[]
  technologies: string[]
  limited: boolean
  skipped?: number
  id?: string
  origin?: Origin
  knowledge?: Knowledge
}
export function parse(path: string, text: string, stamp = ''): Source {
  if (path.toLowerCase().endsWith('.ipynb')) {
    try {
      const cells = JSON.parse(text).cells
      text = cells
        .map((c: { source: string[] | string }) => (Array.isArray(c.source) ? c.source.join('') : c.source))
        .join('\n')
    } catch {
      text = ''
    }
  }
  const lines = sanitize(text).split('\n')
  const symbols: Source['symbols'] = []
  lines.forEach((line, i) => {
    const name = line.match(
      /\b(?:class|function|def|interface|enum|struct|fn|func|record|type|trait|component)\s+([\w$]+)|\b(?:let|const|var)\s+([\w$]+)\s*=|^\s*(?:(?:public|private|protected|static|abstract|async|override|export|final|internal)\s+)*(?:[\w<>,?.[\]]+\s+)?([\w$]+)\s*\([^;]*\)\s*(?::[^{]+)?\s*\{?$/,
    )
    const id =
      name?.slice(1).find(Boolean) ||
      line.match(
        /^\s*(?:create\s+(?:table|view|index|procedure)\s+(?:if not exists\s+)?["\x60]?|(?:async\s+)?(?:def|fun)\s+|(?:export\s+)?(?:const|var|let|val)\s+)([\w$.]+)/i,
      )?.[1] ||
      line.match(/^\s*([\w$]+)\s*(?::\s*[\w[\].]+)?\s*=(?!=)/)?.[1]
    if (id && !/^(if|for|switch|catch|return|while|new|with|await)$/.test(id))
      symbols.push({ name: id, line: i + 1 })
  })
  return { path, lines, symbols, refs: [], stamp }
}

export function link(name: string, files: Source[], limited = false): Project {
  const ids = new Map<string, Set<string>>()
  function register(id: string, path: string) {
    if (!ids.has(id)) ids.set(id, new Set())
    ids.get(id)!.add(path)
  }
  const tech = new Set<string>()
  for (const f of files) {
    const lang = types[f.path.split('.').pop()!.toLowerCase()]
    if (lang) tech.add(lang)
    const stem = f.path.split('/').pop()!.split('.')[0]
    if (!/^(index|main|init|test|utils)$/.test(stem)) register(stem, f.path)
    for (const symbol of f.symbols) if (/^[A-Z]/.test(symbol.name)) register(symbol.name, f.path)
    for (const s of f.lines
      .join(' ')
      .match(
        /\b(react|angular|express|fastapi|django|flask|next|vite|spring|tensorflow|asp\.net|torch|laravel|nestjs|nuxt|dotnet|vue|svelte)\b/gi,
      ) || [])
      tech.add(s.toLowerCase())
  }
  for (const f of files) {
    const refs = new Set<string>()
    for (const line of f.lines) {
      if (refs.size >= 30) break
      const imported = /\b(import|require|from|include|using|use)\b/.test(line)
      for (const id of line.match(imported ? /[\w$]+/g : /\b[A-Z]\w+/g) || []) {
        const links = ids.get(id)
        if (!links || links.size > 40) continue
        for (const path of links) {
          if (path !== f.path && (links.size === 1 || path.split('/')[0] === f.path.split('/')[0]))
            refs.add(path)
        }
      }
    }
    f.refs = [...refs].slice(0, 30)
  }
  return { name, files, limited, technologies: [...tech] }
}

export type Folder = {
  name: string
  kind: 'directory'
  snapshot?: boolean
  values(): AsyncIterable<Folder | Pick<FileSystemFileHandle, 'name' | 'kind' | 'getFile'>>
}

// Browsers without a live directory handle expose a read-only snapshot of files.
// Feed their relative paths through the same exclusions and sanitiser as native handles.
function chooseSnapshot(): Promise<Folder> {
  const input = document.createElement('input')
  if (!('webkitdirectory' in input))
    throw new Error('Цей браузер не підтримує вибір папок. Відкрийте сайт у настільному браузері.')
  input.type = 'file'
  input.multiple = true
  input.webkitdirectory = true
  input.hidden = true
  document.body.append(input)
  return new Promise<Folder>((resolve, reject) => {
    input.oncancel = () => reject(new DOMException('Скасовано', 'AbortError'))
    input.onchange = () => {
      const files = Array.from(input.files ?? [])
      const name = files[0]?.webkitRelativePath.split('/')[0]
      if (!name) return reject(new Error('У цій папці немає доступних файлів.'))
      resolve({
        name,
        kind: 'directory',
        snapshot: true,
        async *values() {
          for (const file of files) {
            if (!file.webkitRelativePath.startsWith(name + '/')) continue
            const path = file.webkitRelativePath.slice(name.length + 1)
            if (!path || path.split('/').some((part) => !part || part === '..' || part === '.')) continue
            yield { name: path, kind: 'file', getFile: async () => file }
          }
        },
      })
    }
    input.click()
  }).finally(() => input.remove())
}
export async function choose() {
  const picker = (
    window as unknown as { showDirectoryPicker?: (opts: { mode: 'read' }) => Promise<Folder> }
  ).showDirectoryPicker
  if (!picker) return chooseSnapshot()
  return picker.call(window, { mode: 'read' })
}
export async function scan(root: Folder, old?: Project, cancelled = () => false) {
  const cache = new Map(old?.files.map((f) => [f.path, f]))
  const files: Source[] = []
  let skipped = 0
  async function walk(dir: Folder, prefix = '') {
    for await (const entry of dir.values()) {
      if (cancelled()) return
      const path = prefix + entry.name
      if (entry.kind === 'directory') {
        if (path === '.github' || !exclude.test(path + '/')) await walk(entry, path + '/')
      } else if (allowed(path)) {
        try {
          const file = await entry.getFile()
          const stamp = file.lastModified + '-' + file.size
          const existing = cache.get(path)
          const source = existing?.stamp === stamp ? { ...existing } : parse(path, await file.text(), stamp)
          if (source.lines.some((s) => s.trim())) files.push(source)
        } catch {
          skipped++
        }
      }
    }
  }
  await walk(root)
  if (
    old &&
    files.length === old.files.length &&
    skipped === (old.skipped || 0) &&
    files.every((f) => f.lines === cache.get(f.path)?.lines)
  )
    return old
  const project = link(root.name, files, skipped > 0)
  project.skipped = skipped
  project.origin = { kind: 'folder' }
  return project
}

export function brief(project: Project) {
  const files = project.files
  const top = files.filter((f) => /(^|\/)(app|main|server|index|program|readme|package)\./i.test(f.path))
  return [
    project.name + ' · ' + files.length + ' файлів',
    project.technologies.join(', '),
    'Каталоги й файли верхнього рівня: ' +
      [...new Set(files.map((f) => f.path.split('/')[0]))].slice(0, 28).join(', '),
    'З чого почати перегляд: ' +
      (top.length ? top : files)
        .slice(0, 8)
        .map((f) => f.path)
        .join(', '),
  ].join('\n')
}

export { context } from './retrieval'
