import { unzipSync, strFromU8 } from 'fflate'
import { post, RateLimited } from './api'
import { allowed, link, parse, sanitize, type Project, type Origin, type Source } from './project'

function sources(raw: Uint8Array) {
  if (raw.length > 256 * 1024 * 1024) throw Error('ZIP перевищує 256 МіБ. Виберіть папку.')
  let size = 0
  const contents = unzipSync(raw, {
    filter(entry) {
      if (!allowed(entry.name) || entry.name.length > 1024) return false
      size += entry.originalSize
      if (size > 512 * 1024 * 1024) throw Error('Розпаковані дані перевищують 512 МіБ. Виберіть папку.')
      return true
    },
  })
  const paths = Object.keys(contents)
  const prefix = paths[0]?.split('/')[0] + '/'
  const skip = paths.every((p) => p.startsWith(prefix)) ? prefix.length : 0
  return paths
    .map((p) => parse(p.slice(skip), strFromU8(contents[p])))
    .filter((f) => f.lines.some((s) => s.trim()))
}

export function fromZip(raw: Uint8Array, name: string) {
  const files = sources(raw)
  if (!files.length) throw Error('В архіві немає доступних вихідних файлів.')
  const project = link(name, files)
  project.origin = { kind: 'zip' }
  return project
}

// '*' cannot be a Git branch name. It is a local selection, never a GitHub ref.
export const allBranches = '*'
export type Branch = { name: string; sha: string }
type GithubOrigin = Extract<Origin, { kind: 'github' }>
type ImportOptions = {
  heads?: Branch[]
  signal?: AbortSignal
  progress?: (label: string) => void
}

export async function githubBranches(repo: string, signal?: AbortSignal): Promise<Branch[]> {
  const response = await post('github/branches', { repo, includeCommits: true }, signal)
  const heads: (Branch | string)[] = await response.json()
  if (!heads.length) throw Error('У репозиторії немає доступних гілок.')
  return heads.map((h) => (typeof h === 'string' ? { name: h, sha: '' } : h))
}

function waitForQuota(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted()
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, 61000)
    function cancel() {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

export async function githubProject(origin: GithubOrigin, options: ImportOptions = {}) {
  const { signal, progress } = options
  const name = origin.repo
    .replace(/\/$/, '')
    .split('/')
    .at(-1)!
    .replace(/\.git$/, '')
  const download = async (ref: string) => {
    const response = await post(
      'github',
      { repo: origin.repo, authenticated: origin.authenticated, ref },
      signal,
    )
    return new Uint8Array(await response.arrayBuffer())
  }
  const withHistory = async (project: Project, branch: string, ref = branch) => {
    if (origin.authenticated) {
      try {
        const res = await post('github/history', { repo: origin.repo, ref }, signal)
        const commits: { sha: string; subject: string }[] = await res.json()
        project.recentCommits = {
          branch,
          entries: commits.map(({ sha, subject }) => sha + ' ' + sanitize(subject)),
        }
      } catch {
        // Reading recent commits is optional for importing the actual source.
        signal?.throwIfAborted()
      }
    }
    return project
  }
  if (origin.ref !== allBranches) {
    const project = fromZip(await download(origin.ref), name)
    project.origin = origin
    return withHistory(project, origin.ref)
  }

  const heads = options.heads ?? (await githubBranches(origin.repo, signal))
  const byCommit = new Map<string, string[]>()
  const ordered = [...heads].sort(
    (a, b) =>
      Number(b.name === origin.base) - Number(a.name === origin.base) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  )
  for (const { name, sha } of ordered) {
    const ref = sha || name
    const group = byCommit.get(ref) ?? []
    group.push(name)
    byCommit.set(ref, group)
  }
  const files = new Map<string, Source[]>()
  const branches = ordered.map((head) => head.name)
  const position = new Map(branches.map((name, i) => [name, i]))
  let completed = 0
  // Keep one archive in flight and only retain distinct sanitized versions of each path.
  for (const [ref, names] of byCommit) {
    signal?.throwIfAborted()
    const label = 'Гілки ' + (completed + names.length) + ' з ' + heads.length + ' · ' + names[0]
    progress?.(label)
    try {
      const raw = await download(ref).catch(async (error) => {
        if (!(error instanceof RateLimited)) throw error
        progress?.('Ліміт завантажень. Продовжу за хвилину · ' + names[0])
        await waitForQuota(signal)
        progress?.(label)
        return download(ref)
      })
      for (const file of sources(raw)) {
        const variants = files.get(file.path) ?? []
        const same = variants.find(
          (other) =>
            other.lines.length === file.lines.length &&
            file.lines.every((line, i) => line === other.lines[i]),
        )
        if (same) same.branches!.push(...names)
        else variants.push({ ...file, branches: [...names] })
        files.set(file.path, variants)
      }
      completed += names.length
    } catch (error) {
      signal?.throwIfAborted()
      throw Error('Не вдалося прочитати гілку «' + names[0] + '». ' + (error as Error).message)
    }
  }
  signal?.throwIfAborted()
  if (!files.size) throw Error('У доступних гілках немає вихідних файлів для аналізу.')
  const unique = [...files.values()].flat()
  for (const file of unique) file.branches!.sort((a, b) => position.get(a)! - position.get(b)!)
  const project = link(name, unique)
  project.branches = branches
  project.origin = { ...origin, base: branches[0] }
  return withHistory(project, branches[0], ordered[0].sha || branches[0])
}
