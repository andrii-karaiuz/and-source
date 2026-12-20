import { afterEach, expect, test, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { allBranches, githubBranches, githubProject } from './archive'
import { branchTargets } from './branches'
import { reconcile, study } from './knowledge'
import { context, citations } from './retrieval'

const origin = {
  kind: 'github' as const,
  repo: 'example/demo',
  ref: allBranches,
  base: 'main',
  authenticated: true,
}
const heads = [
  { name: 'integration/pz5', sha: 'b'.repeat(40) },
  { name: 'ak/requests', sha: 'c'.repeat(40) },
  { name: 'integration/pz4', sha: 'a'.repeat(40) },
  { name: 'main', sha: 'a'.repeat(40) },
  { name: 'empty', sha: 'd'.repeat(40) },
]
const signal = () => new AbortController().signal
const noop = async () => {}
afterEach(() => vi.unstubAllGlobals())

function repository(version = 'five') {
  const requested: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string)
      if (url === '/api/github/branches') {
        expect(body.includeCommits).toBe(true)
        return Response.json(heads)
      }
      if (url === '/api/github/history')
        return Response.json([
          { sha: 'f12345678910', subject: 'Fix import' },
          { sha: 'b12345678910', subject: 'password = "never-include"' },
        ])
      expect(url).toBe('/api/github')
      expect(body.authenticated).toBe(true)
      const sha: string = body.ref
      requested.push(sha)
      const file = sha.startsWith('b') ? version : 'base'
      const archive: Record<string, Uint8Array> = {
        'root/.env': strToU8('never-include'),
        'root/secret.json': strToU8('never-include'),
      }
      if (!sha.startsWith('d')) {
        archive['root/lib/login.ts'] = strToU8(
          '// filler\n'.repeat(104) +
            'function login(){ return "' +
            file +
            '" }\npassword = "never-include"',
        )
        archive['root/lib/common.ts'] = strToU8('function alwaysShared(){}')
        if (sha.startsWith('b')) archive['root/lib/fifth.ts'] = strToU8('function extraFive(){}')
        if (sha.startsWith('c')) archive['root/lib/other.ts'] = strToU8('function unrelated(){}')
      }
      return new Response(new Uint8Array(zipSync(archive)))
    }),
  )
  return requested
}

test('all heads are pinned, grouped by commit, and identical paths and sanitized listings shared', async () => {
  const requested = repository()
  const labels: string[] = []
  const p = await githubProject(origin, { progress: (label) => labels.push(label) })
  expect(requested).toHaveLength(4)
  expect(requested[0]).toBe('a'.repeat(40))
  expect(labels.at(-1)).toContain('5 з 5')
  expect(p.branches).toEqual(['main', 'ak/requests', 'empty', 'integration/pz4', 'integration/pz5'])
  expect(p.files).toHaveLength(5)
  expect(p.files.find((f) => f.path === 'lib/common.ts')?.branches).toHaveLength(4)
  expect(p.files.filter((f) => f.path === 'lib/login.ts')).toHaveLength(2)
  expect(JSON.stringify(p)).not.toContain('never-include')
  const inputs: string[] = []
  p.knowledge = await study(
    p,
    async (task, body) => {
      if (task === 'module') inputs.push(body)
      return 'Notes'
    },
    signal(),
    noop,
    noop,
  )
  expect(inputs.join('').match(/alwaysShared/g)).toHaveLength(1)
  expect(inputs.join('').match(/function login/g)).toHaveLength(2)
  expect(new Set(p.knowledge.notes.flatMap((n) => n.paths)).size).toBe(5)
  expect(inputs.join('')).toContain('integration/pz5')
  const same = await reconcile(await githubProject(origin), p)
  expect(same.knowledge?.completed).toBeTruthy()
  repository('updated')
  const changed = await reconcile(await githubProject(origin), p)
  expect(changed.knowledge?.completed).toBeFalsy()
  const single = await githubProject({ ...origin, ref: 'main' })
  expect(single.branches).toBeUndefined()
  expect(single.files).toHaveLength(2)
})

test('retrieval separates branches, comparisons include matching numbered evidence, and citations check branch and path', async () => {
  repository()
  const p = await githubProject(origin)
  for (const q of [
    'Поясни login у п’ятій практичній',
    'Покажи функцію login у ПЗ-5',
    'login на integration/pz5',
    'Як працює login в pz5?',
  ]) {
    const result = context(p, q)
    expect(result).toContain('integration/pz5:lib/login.ts')
    expect(result).toContain('105 function login(){ return "five" }')
    expect(result).not.toContain('return "base"')
    expect(result).not.toContain('function unrelated')
  }
  expect(context(p, 'А де функція login?', {}, 'Покажи integration/pz5')).toContain('return "five"')
  expect(context(p, 'Порівняй усі гілки')).toContain('integration/pz5 | 1 | 1 | 1 | 0')
  const primary = context(p, 'Покажи login на main')
  expect(primary).toContain('return "base"')
  expect(primary).not.toContain('return "five"')
  expect(context(p, 'Гілка empty')).toContain('No indexed source')
  const diff = context(p, 'Порівняй main і integration/pz5')
  expect(diff).toContain('differs: lib/login.ts')
  expect(diff).toContain('only in target: lib/fifth.ts')
  const refs = citations(
    '[main:lib/login.ts:105] [integration/pz5:lib/login.ts:105] [main:lib/fifth.ts:1] [integration/pz5:lib/login.ts:106]',
    diff,
  )
  expect(refs.map((r) => r.code)).toEqual([
    'function login(){ return "base" }',
    'function login(){ return "five" }',
    '',
    '',
  ])
  expect(citations('[ak/requests:lib/login.ts:105]', context(p, 'login'))[0].code).toContain(
    'return "base"',
  )
  expect(branchTargets(['aa/pz5', 'bb/pz5'], 'ПЗ5')).toEqual([])
  expect(branchTargets(['aa/pz5', 'bb/pz5'], 'Гілка bb/pz5')).toEqual(['bb/pz5'])
  expect(branchTargets(['main', 'integration/pz5'], 'Файл main.ts')).toEqual([])
})

test('no partial snapshot after branch failure or cancellation', async () => {
  const requested = repository()
  const controller = new AbortController()
  const branches = await githubBranches(origin.repo)
  await expect(
    githubProject(origin, {
      heads: branches,
      signal: controller.signal,
      progress: () => controller.abort(),
    }),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(requested.length).toBeLessThan(2)
  vi.stubGlobal('fetch', async () => Response.json({ detail: 'GitHub (403)' }, { status: 403 }))
  await expect(githubProject(origin, { heads })).rejects.toThrow('main')
})

test('recent commits are sanitized and only attached to history questions', async () => {
  repository()
  const project = await githubProject(origin)
  expect(context(project, 'Які останні коміти?')).toContain('Fix import')
  expect(context(project, 'Які останні коміти?')).not.toContain('never-include')
  expect(context(project, 'Як працює вхід?')).not.toContain('Fix import')
})
