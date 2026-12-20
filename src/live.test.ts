import { expect, test } from 'vitest'
import { allowed, context, link, parse, sanitize, scan } from './project'
import { changed, inputChoices, meaningful } from './media'

test('default audio route, physical inputs and hidden device labels', () => {
  const inputs = [
    { deviceId: 'default', label: 'Default - CABLE Output' },
    { deviceId: 'communications', label: 'Communications - Camera' },
    { deviceId: 'usb', label: 'Camera' },
    { deviceId: 'cable', label: 'CABLE Output' },
    { deviceId: '', label: '' },
  ] as MediaDeviceInfo[]
  expect(inputChoices(inputs)).toEqual([
    { id: 'default', label: 'CABLE Output' },
    { id: 'usb', label: 'Camera' },
    { id: 'cable', label: 'CABLE Output' },
  ])
  expect(inputChoices([])).toEqual([])
  expect(inputChoices([{ deviceId: 'default', label: '' } as MediaDeviceInfo])).toEqual([])
})

test('voice turns work even without a question mark or keyword, but skip noise and backchannels', () => {
  for (const s of [
    'ага!',
    'угу',
    'добре.',
    'Алло?',
    'ага, ага',
    'okay',
    'Угу… ага, алло!',
    '...',
    'Дякую за перегляд!',
  ])
    expect(meaningful(s)).toBe(false)
  for (const s of [
    'Привіт',
    'Дивись, от я ось зараз говорю, і ти мене чуєш, так',
    'Ага, тепер поясни структуру',
    'Що таке React?',
    'Як працює метод',
    'Покажіть клас',
    'Объясните, как работает база',
    'How does this work?',
    'Show me the controller',
  ])
    expect(meaningful(s)).toBe(true)
  expect(meaningful('Дякую за пояснення')).toBe(false)
})
test('Ukrainian voice keeps short questions and mixed code terms without answering stray sounds', () => {
  for (const phrase of ['О!', 'Ой.', 'Oh.', 'More.', 'Уху!', 'Ого!', 'Uh huh.', 'Е-е-е', 'Ммм'])
    expect(meaningful(phrase, 'uk')).toBe(false)
  for (const phrase of ['Як', 'Де?', 'Що?', 'Чому?', 'Можна?', 'API?', 'GitHub', 'О, як працює React?'])
    expect(meaningful(phrase, 'uk')).toBe(true)
  expect(meaningful('More.', 'en')).toBe(true)
})
test('private files and build output', () => {
  for (const s of [
    '.env',
    'dir/.env.ts',
    'secrets.js',
    'node_modules/a.ts',
    'x/bin/abc.cs',
    'obj/a.fs',
    'dist/a.js',
    'venv/a.py',
    'x/.git/info.ts',
    'id_rsa',
    'foo.key',
    'accessToken.ts',
  ])
    expect(allowed(s), s).toBe(false)
  expect(allowed('src/lib/main.ts')).toBe(true)
  expect(sanitize('export const password = "example"\nclass Demo {}')).toBe('\nclass Demo {}')
  expect(sanitize('-----BEGIN RSA PRIVATE KEY-----\nabc')).toBe('')
})
test('links, line numbers and editor context', () => {
  const a = parse('src/Page.tsx', "import { Store } from './Store'\nexport function Page() {}")
  const b = parse('src/Store.ts', 'export class Store {\n  getUsers() {\n    return []\n  }\n}')
  const p = link('Test', [a, b])
  expect(a.refs).toEqual(['src/Store.ts'])
  expect(context(p, 'getUsers')).toContain('2   getUsers()')
  expect(context(p, 'Page', { project: 'Test', path: b.path, start: 2, end: 4 })).toContain('[VS Code 2-4]')
})
test('rescan picks up edits and deletions', async () => {
  let version = 1
  const dir = {
    name: 'D',
    kind: 'directory',
    async *values() {
      if (version)
        yield {
          kind: 'file',
          name: 'a.ts',
          getFile: async () => ({ size: 10, lastModified: version, text: async () => String(version) }),
        }
    },
  }
  const initial = await scan(dir as never)
  version = 2
  const next = await scan(dir as never, initial)
  expect(next.files[0].lines).toEqual(['2'])
  version = 0
  expect((await scan(dir as never, next)).files).toHaveLength(0)
})
test('ignore pixel noise but recognize new frame', () => {
  const a = new Uint8ClampedArray(800),
    b = a.slice()
  b[0] = 100
  expect(changed(a, b)).toBe(false)
  b.fill(50)
  expect(changed(a, b)).toBe(true)
})
