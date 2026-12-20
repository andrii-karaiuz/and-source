import { expect, test } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { fromZip } from './archive'
import { allowed, context, link, parse, sanitize, type Project } from './project'
import { reconcile, study } from './knowledge'
import { citations } from './retrieval'

const signal = () => new AbortController().signal
const none = async () => {}
const demo = (version = '1') =>
  link('D', [
    parse(
      'backend/auth/login.ts',
      'export function login() { return ' + version + ' }\n' + 'let a = 1\n'.repeat(3600),
    ),
    parse('frontend/main.ts', 'class View {}\n' + 'const view = new View()\n'.repeat(1700)),
    parse('docs/copy.ts', 'class View {}\n' + 'const view = new View()\n'.repeat(1700)),
  ])

test('deep analysis reads each unique source once and isolates saved memory from history', async () => {
  const p = demo()
  const seen: string[] = []
  p.knowledge = await study(
    p,
    async (task, body) => {
      seen.push(task)
      if (task === 'overview') {
        expect(body).toContain('Login note')
        return 'Architecture retained'
      }
      if (body.includes('return 1')) return 'Login note'
      expect(body).toContain('Identical copies')
      return 'View note'
    },
    signal(),
    () => {},
    none,
  )
  expect(seen).toEqual(['module', 'module', 'overview'])
  const saved: Project = structuredClone(p)
  for (let i = 0; i <= 100; i++) {
    const result = context(saved, 'Як реалізована авторизація? ' + i)
    expect(result).toContain('Architecture retained')
    expect(result).toContain('Login note')
    expect(result).toContain('1 export function login')
    expect(result.length).toBeLessThan(29001)
  }
  const same = await reconcile(demo(), saved)
  expect(same.knowledge?.completed).toBeTruthy()
  await study(
    same,
    async () => {
      throw Error('Unnecessary model call')
    },
    signal(),
    () => {},
    none,
  )
  const changed = await reconcile(demo('2'), saved)
  expect(changed.knowledge?.overview).toBe('')
  expect(changed.knowledge?.notes).toHaveLength(1)
  const runs: string[] = []
  await study(
    changed,
    async (task, body) => {
      runs.push(task)
      if (task === 'module') expect(body).toContain('return 2')
      return 'updated'
    },
    signal(),
    () => {},
    none,
  )
  expect(runs).toEqual(['module', 'overview'])
  const removed = await reconcile(link('D', demo().files.slice(1)), saved)
  expect(context(removed, 'login')).not.toContain('Login note')
})
test('resume after model limit retains successful modules', async () => {
  const p = demo()
  let calls = 0
  await expect(
    study(
      p,
      async () => {
        if (++calls === 2) throw Error('quota')
        return 'saved module'
      },
      signal(),
      () => {},
      async (k) => {
        p.knowledge = structuredClone(k)
      },
    ),
  ).rejects.toThrow('quota')
  expect(p.knowledge?.notes.length).toBe(1)
  let remaining = 0
  await study(
    p,
    async (task) => {
      if (task === 'module') remaining++
      return 'done'
    },
    signal(),
    () => {},
    none,
  )
  expect(remaining).toBe(1)
})
test('ZIP has no arbitrary file count cap and no credentials, absolute or traversal paths', () => {
  const entries: Record<string, Uint8Array> = {}
  for (let i = 0; i < 1707; i++) entries['App/lib/' + i + '.ts'] = strToU8('class Item' + i + '{}')
  for (const path of [
    'App/.env',
    'App/.env.local',
    'App/config/.env.ts',
    '../x.ts',
    '/y.ts',
    'App/credentials.json',
  ])
    entries[path] = strToU8('never include')
  const p = fromZip(zipSync(entries, { level: 0 }), 'App')
  expect(p.files.length).toBe(1707)
  expect(p.files.every((f) => f.path.startsWith('lib/'))).toBe(true)
  expect(allowed('docker-compose.yml')).toBe(true)
  expect(allowed('docs/deploy.md')).toBe(true)
  expect(allowed('lib/tokens.py')).toBe(true)
  expect(sanitize('api_key: |\n  do-not-share\n  and-this\nclass Login {}')).toBe('\n\n\nclass Login {}')
  expect(sanitize('secret = """\nfixture\n"""\nfunction ok() {}')).toBe('\n\n\nfunction ok() {}')
})
test('a nested editor and a spoken question supply distinct pieces of evidence', () => {
  const p = link('sample', [
    parse('demo/src/Screen.ts', 'class Screen {}'),
    parse('demo/api/login.ts', 'function login() {}'),
  ])
  const c = context(p, 'Покажіть авторизацію', { project: 'demo', path: 'src/Screen.ts', start: 1, end: 1 })
  expect(c).toContain('demo/src/Screen.ts [VS Code 1-1]')
  expect(c).toContain('demo/api/login.ts')
  expect(citations('[demo/api/login.ts:1] [madeup.ts:8]', c).map((s) => s.code)).toEqual([
    'function login() {}',
    '',
  ])
})
