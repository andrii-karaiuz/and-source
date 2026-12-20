import type { Folder, Project, Knowledge } from './project'

export type Card = {
  id: string
  name: string
  count: number
  updated: number
  completed?: number
  source: string
}
export type Snapshot = { project: Project; folder?: Folder }
type Store = 'library' | 'files' | 'knowledge'
type Action<T> = (store: (name: Store) => IDBObjectStore) => () => T

async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('and-projects', 1)
    open.onupgradeneeded = () => {
      for (const name of ['library', 'files', 'knowledge']) open.result.createObjectStore(name)
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => resolve(open.result)
  })
}

async function transaction<T>(names: Store[], action: Action<T>, write = false): Promise<T> {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(names, write ? 'readwrite' : 'readonly')
      tx.onabort = () => reject(tx.error || Error('Не вдалося зберегти проєкт. Перевірте вільне місце.'))
      try {
        const done = action((name) => tx.objectStore(name))
        tx.oncomplete = () => resolve(done())
      } catch (e) {
        tx.abort()
        reject(e)
      }
    })
  } finally {
    db.close()
  }
}

export function listProjects(): Promise<Card[]> {
  return transaction(['library'], (s) => {
    const r = s('library').getAll()
    return () => r.result.sort((a, b) => b.updated - a.updated)
  })
}

export function loadProject(id: string): Promise<Snapshot> {
  return transaction(['files', 'knowledge'], (s) => {
    const record = s('files').get(id)
    const notes = s('knowledge').get(id)
    return () =>
      record.result && { ...record.result, project: { ...record.result.project, knowledge: notes.result } }
  })
}

export function saveProject(p: Project, folder?: Folder, notesOnly = false) {
  const id = p.id!
  const { knowledge, ...source } = p
  const card: Card = {
    id,
    name: p.name,
    count: p.files.length,
    updated: Date.now(),
    completed: knowledge?.completed,
    source:
      p.origin?.kind === 'github'
        ? p.origin.repo + ' · ' + (p.branches ? 'Усі гілки (' + p.branches.length + ')' : p.origin.ref)
        : p.origin?.kind === 'zip'
          ? 'ZIP'
          : 'Папка',
  }
  return transaction(
    ['library', 'files', 'knowledge'],
    (s) => {
      if (!notesOnly) {
        const handle =
          typeof FileSystemDirectoryHandle !== 'undefined' && folder instanceof FileSystemDirectoryHandle
            ? folder
            : undefined
        s('files').put({ project: source, folder: handle }, id)
      }
      if (knowledge) s('knowledge').put(knowledge, id)
      else s('knowledge').delete(id)
      s('library').put(card, id)
      return () => card
    },
    true,
  )
}

export function removeProject(id: string) {
  const names: Store[] = ['library', 'files', 'knowledge']
  return transaction(
    names,
    (s) => {
      for (const name of names) s(name).delete(id)
      return () => undefined
    },
    true,
  )
}

// On the website only encrypted notes survive a reload. Reopening the same
// sanitized snapshot derives the key again. No source, owner, key or chat is stored.
const snapshots = new WeakMap<Project['files'], Promise<{ id: string; key: CryptoKey }>>()
const bytes = new TextEncoder()
async function fingerprint(p: Project) {
  const files = p.files.slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const hashes: string[] = []
  for (let i = 0; i < files.length; i += 48) {
    hashes.push(
      ...(await Promise.all(
        files.slice(i, i + 48).map(async (f) => {
          const digest = await crypto.subtle.digest(
            'SHA-256',
            bytes.encode(JSON.stringify(f.branches ? [f.path, f.branches, f.lines] : [f.path, f.lines])),
          )
          return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('')
        }),
      )),
    )
  }
  const src = p.origin
  const identity = src?.kind === 'github' ? [src.repo, src.ref] : [src?.kind, p.name]
  if (p.branches) identity.push(JSON.stringify(p.branches))
  const data = await crypto.subtle.digest(
    'SHA-512',
    bytes.encode(JSON.stringify(['and.notes.v1', identity, hashes])),
  )
  const id =
    'web:' + Array.from(new Uint8Array(data, 0, 32), (v) => v.toString(16).padStart(2, '0')).join('')
  const key = await crypto.subtle.importKey('raw', data.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt'])
  return { id, key }
}
function snapshot(p: Project) {
  if (!snapshots.has(p.files)) snapshots.set(p.files, fingerprint(p))
  return snapshots.get(p.files)!
}
export async function restoreNotes(p: Project) {
  const { id, key } = await snapshot(p)
  const saved = await transaction(['knowledge'], (s) => {
    const result = s('knowledge').get(id)
    return () => result.result
  })
  if (!saved) return
  const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: saved.iv }, key, saved.cipher)
  p.knowledge = JSON.parse(new TextDecoder().decode(raw))
}
export async function saveNotes(p: Project) {
  if (!p.knowledge) return
  const { id, key } = await snapshot(p)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    bytes.encode(JSON.stringify(p.knowledge)),
  )
  return transaction(
    ['knowledge'],
    (s) => {
      s('knowledge').put({ iv, cipher }, id)
      return () => undefined
    },
    true,
  )
}
