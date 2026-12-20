import { useEffect, useState } from 'react'
import { Archive, CloudDownload, LockKeyhole, GitBranch as Github, LoaderCircle } from 'lucide-react'
import { api } from './api'
import { fromZip, githubProject } from './archive'
import type { Live } from './useLive'

type Repo = { name: string; private: boolean; branch: string }
export function Imports({ l }: { l: Live }) {
  const [busy, set] = useState('')
  const [repos, list] = useState<Repo[]>([])
  const [repo, select] = useState('')
  const [branches, options] = useState<string[]>([])
  const [branch, pick] = useState('')
  const [error, report] = useState('')
  const account = l.status.github
  const disabled = !!busy || !!l.progress || l.indexing
  function failed(e: unknown) {
    report((e as Error).message)
    l.fail(e)
  }
  async function run(label: string, action: () => Promise<unknown>) {
    set(label)
    report('')
    try {
      await action()
    } catch (e) {
      failed(e)
    } finally {
      set('')
    }
  }
  useEffect(() => {
    if (!account) {
      list([])
      select('')
      return
    }
    let dead = false
    set('Отримую репозиторії…')
    api<Repo[]>('github/repos')
      .then((items) => {
        if (!dead) {
          list(items)
          if (!items.length) report('Немає доступних репозиторіїв. Перевірте дозволи GitHub.')
        }
      })
      .catch((e) => {
        if (!dead) failed(e)
      })
      .finally(() => {
        if (!dead) set('')
      })
    return () => {
      dead = true
    }
  }, [account])
  function load(repo: string, ref: string, authenticated: boolean) {
    void run('Завантаження…', async () => {
      const p = await githubProject({ kind: 'github', repo, ref, authenticated })
      await l.importProject(p)
    })
  }
  return (
    <div className="imports">
      <div className="sourceButtons">
        {!l.remote &&
          (!account ? (
            <button
              className="outline"
              disabled={disabled}
              onClick={() =>
                void run('Підтвердіть вхід у браузері…', async () => {
                  await api('github/login')
                  await l.refresh()
                })
              }
            >
              <Github />
              Увійти через GitHub
            </button>
          ) : (
            <button
              className="outline"
              disabled={disabled}
              title="Вийти з GitHub"
              onClick={() =>
                void run('Вихід…', async () => {
                  await api('github/logout')
                  await l.refresh()
                })
              }
            >
              <Github />
              {account} · Вийти
            </button>
          ))}
        <label className="outline">
          <Archive />
          Імпортувати ZIP
          <input
            type="file"
            hidden
            accept=".zip"
            disabled={disabled}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file)
                void run('Читаю архів…', async () => {
                  if (file.size > 256 * 1024 * 1024) throw Error('ZIP перевищує 256 МіБ. Виберіть папку.')
                  await l.importProject(
                    fromZip(new Uint8Array(await file.arrayBuffer()), file.name.slice(0, -4)),
                  )
                })
            }}
          />
        </label>
      </div>
      {account && (
        <div className="repoFields">
          <select
            aria-label="Репозиторій"
            value={repo}
            disabled={disabled}
            onChange={(e) => {
              const value = e.target.value
              select(value)
              pick('')
              options([])
              if (value)
                void run('Отримую гілки…', async () => {
                  const result = await api<string[]>('github/branches', { repo: value })
                  options(result)
                  const main = repos.find((r) => r.name === value)?.branch || ''
                  pick(result.includes(main) ? main : result[0] || '')
                  if (!result.length) report('Репозиторій не містить гілок.')
                })
            }}
          >
            <option value="">Виберіть репозиторій</option>
            {repos.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
                {r.private ? ' · Приватний' : ''}
              </option>
            ))}
          </select>
          <select
            aria-label="Гілка"
            value={branch}
            disabled={disabled || !repo}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">Гілка</option>
            {branches.map((b) => (
              <option key={b}>{b}</option>
            ))}
          </select>
          <button
            className="primary"
            disabled={!branch || disabled}
            onClick={() => load(repo, branch, true)}
          >
            <CloudDownload />
            Підключити
          </button>
        </div>
      )}
      {busy && (
        <span className="working">
          <LoaderCircle className="spin" />
          {busy}
        </span>
      )}
      {error && <p className="red">{error}</p>}
      {!account && (
        <details>
          <summary>GitHub · підключити репозиторій</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const data = new FormData(e.currentTarget)
              load(String(data.get('repo')), String(data.get('ref')), false)
            }}
          >
            <p>
              Публічний репозиторій можна відкрити без входу. Для приватного запустіть локальний And і
              увійдіть через GitHub.
            </p>
            <input name="repo" required placeholder="owner/repo або https://github.com/…" />
            <input name="ref" placeholder="Гілка або тег · необов’язково" />
            <button className="primary" disabled={disabled}>
              <CloudDownload />
              Завантажити з GitHub
            </button>
          </form>
        </details>
      )}
    </div>
  )
}

export function Login() {
  const [message, set] = useState('')
  return (
    <div className="auth">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault()
          const code = new FormData(e.currentTarget).get('code')
          try {
            await api('unlock', { code })
            location.reload()
          } catch (err) {
            set((err as Error).message)
          }
        }}
      >
        <div className="brand">
          <img src="/logo.svg" alt="And" />
        </div>
        <h1>Вхід за запрошенням</h1>
        <p>Введіть особистий код доступу до робочого простору.</p>
        <input
          name="code"
          type="password"
          autoComplete="off"
          minLength={12}
          required
          placeholder="Код запрошення"
        />
        <button className="primary">
          <LockKeyhole />
          Увійти
        </button>
        {message && (
          <p role="alert" className="red">
            {message}
          </p>
        )}
        <a href="/" target="_blank" rel="noreferrer">
          Відкрити встановлений And для ChatGPT
        </a>
      </form>
    </div>
  )
}
