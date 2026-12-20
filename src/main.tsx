import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  CircleAlert,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  LogOut,
  Mic,
  Monitor,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Square,
  Sun,
  X,
  MessagesSquare,
  MessageSquareText,
  Bot,
} from 'lucide-react'
import { AudioPicker } from './AudioPicker'
import { Guide } from './Guide'
import { Hearing } from './Hearing'
import { Volume } from './Volume'
import { Composer } from './Composer'
import { api, effortLabels, type Effort } from './api'
import { allBranches, githubBranches, githubProject, type Branch } from './archive'
import { usage, useLive, type Live, type Entry } from './useLive'
import '@fontsource-variable/inter'
import './site.css'

type Repo = { name: string; private: boolean; branch: string }
const clock = (n: number) =>
  [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map((v) => String(v).padStart(2, '0')).join(':')

function Source({
  label,
  icon,
  connected,
  children,
  remove,
}: {
  label: string
  icon: ReactNode
  connected: boolean
  children: ReactNode
  remove?: () => void
}) {
  return (
    <section className="source">
      <div className="heading">
        {icon}
        <h2>{label}</h2>
        <span
          className={'lamp ' + (connected ? 'on' : '')}
          aria-label={connected ? 'Підключено' : 'Не підключено'}
          title={connected ? 'Підключено' : 'Не підключено'}
        />
        {remove && (
          <button
            className="icon compact"
            aria-label={'Від’єднати · ' + label}
            title="Від’єднати"
            onClick={remove}
          >
            <X />
          </button>
        )}
      </div>
      {children}
    </section>
  )
}
function Picker({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="picker">
      <select {...props}>{children}</select>
      <ChevronDown />
    </div>
  )
}
function Sheet({
  title,
  close,
  children,
  className,
}: {
  title: string
  close: () => void
  children: ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    // Close before React detaches the dialog so the browser can restore focus.
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <section>
        <header>
          <h2>{title}</h2>
          <button className="icon" aria-label="Закрити" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  )
}

function GitHub({ l, close, initialTab }: { l: Live; close: () => void; initialTab: Window | null }) {
  const [repos, setRepos] = useState<Repo[]>([])
  const [repo, select] = useState('')
  const [address, setAddress] = useState('')
  const [branches, list] = useState<Branch[]>([])
  const [branch, pick] = useState('')
  const [progress, report] = useState('')
  const controller = useRef(new AbortController())
  useEffect(() => () => controller.current.abort(), [])
  const [message, notify] = useState('')
  const [loading, set] = useState(false)
  const [device, setDevice] = useState<{ userCode: string; interval: number }>()
  const [copyFailed, setCopyFailed] = useState(false)
  const [managing, manage] = useState(false)
  const waiting = l.status.waitingFor === 'github'
  const first = useRef(true)
  const account = l.status.github
  async function perform(fn: () => Promise<void>) {
    set(true)
    notify('')
    try {
      await fn()
    } catch (e) {
      if (!controller.current.signal.aborted) {
        notify((e as Error).message)
        void l.refresh().catch(() => {})
      }
    } finally {
      set(false)
      report('')
    }
  }
  function chooseRepo(name: string, direct = false) {
    select('')
    pick('')
    list([])
    notify('')
    if (!name) return
    void perform(async () => {
      if (direct) {
        report('Перевіряю доступ на GitHub…')
        const item = await api<Repo>('github/resolve', { repo: name.trim() })
        name = item.name
        setRepos((items) =>
          [...items.filter((r) => r.name.toLowerCase() !== name.toLowerCase()), item].sort((a, b) =>
            a.name.localeCompare(b.name),
          ),
        )
      }
      select(name)
      report('Завантажую гілки…')
      const result = await githubBranches(name, controller.current.signal)
      list(result)
      pick(allBranches)
      setAddress('')
    })
  }
  function load() {
    if (!account || loading) return
    void perform(async () => {
      select('')
      pick('')
      list([])
      setRepos([])
      setRepos(await api<Repo[]>('github/repos'))
    })
  }
  useEffect(() => {
    if (account) {
      setDevice(undefined)
      load()
    } else if (first.current && !l.status.waiting && l.githubApp) void signIn(initialTab)
    first.current = false
  }, [account])
  useEffect(() => {
    if (!account || loading || (message && !managing) || (!managing && repos.length)) return
    const resume = () => {
      manage(false)
      load()
    }
    window.addEventListener('focus', resume)
    const timer = !repos.length
      ? window.setTimeout(() => {
          if (!document.hidden) load()
        }, 10000)
      : undefined
    return () => {
      window.removeEventListener('focus', resume)
      window.clearTimeout(timer)
    }
  }, [account, managing, loading, message, repos.length])
  useEffect(() => {
    if (!device || account) return
    const timer = window.setTimeout(
      async () => {
        try {
          const result = await api<{ connected?: boolean; interval: number }>('github/device')
          if (result.connected) {
            setDevice(undefined)
            await l.refresh()
          } else setDevice({ ...device, interval: result.interval })
        } catch (e) {
          setDevice(undefined)
          notify((e as Error).message)
        }
      },
      device.interval * 1000 + 100,
    )
    return () => window.clearTimeout(timer)
  }, [device, account])
  async function signIn(tab: Window | null, installed = false) {
    if (l.remote && !tab) return notify('Дозвольте відкриття вкладки GitHub і повторіть вхід.')
    if (tab) tab.opener = null
    await perform(async () => {
      try {
        const path = l.remote && !installed ? 'github/install' : 'github/login'
        const data = await api<{ url: string; userCode?: string; interval: number }>(path)
        if (controller.current.signal.aborted) {
          tab?.close()
          return
        }
        const url = new URL(data.url)
        if (url.origin !== 'https://github.com') throw Error('Невідома адреса входу.')
        if (!l.remote && data.userCode) {
          setCopyFailed(false)
          setDevice({ userCode: data.userCode, interval: data.interval })
        }
        tab?.location.replace(url.href)
        await l.refresh()
      } catch (e) {
        tab?.close()
        throw e
      }
    })
  }
  function dismiss() {
    if (!account && (waiting || device || loading))
      void api('github/logout')
        .then(() => l.refresh())
        .catch(() => {})
    close()
  }
  const setup = 'https://github.com/apps/' + encodeURIComponent(l.githubApp) + '/installations/new'
  return (
    <Sheet title="Підключити GitHub" close={dismiss}>
      {account ? (
        <>
          <div className="identity">
            <GitBranch />
            {account}
            <button
              className="icon"
              title="Вийти з GitHub"
              disabled={loading}
              onClick={() =>
                void perform(async () => {
                  const { revoked } = await api<{ revoked: boolean }>('github/logout')
                  if (l.project?.origin?.kind === 'github') l.disconnect()
                  await l.refresh()
                  if (l.remote && !revoked)
                    l.setError(
                      'GitHub відключено в And. Відкликання на GitHub не підтверджено. Перевірте Settings → Applications → Authorized GitHub Apps.',
                    )
                  close()
                })
              }
            >
              <LogOut />
            </button>
          </div>
          {!loading && !repos.length && !message && (
            <p>
              Оберіть на GitHub «Only select repositories» і позначте потрібні проєкти. Після підтвердження
              поверніться в And.
            </p>
          )}
          {!l.remote && (
            <form
              className="githubAddress"
              onSubmit={(event) => {
                event.preventDefault()
                if (!loading && address.trim()) chooseRepo(address, true)
              }}
            >
              <input
                aria-label="Посилання на репозиторій"
                placeholder="https://github.com/owner/repo"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                disabled={loading}
                maxLength={190}
              />
              <button type="submit" className="control" disabled={loading || !address.trim()}>
                Перевірити
              </button>
            </form>
          )}
          <Picker
            aria-label="Репозиторій"
            value={repo}
            disabled={loading}
            onChange={(e) => chooseRepo(e.target.value)}
          >
            <option value="">Виберіть репозиторій</option>
            {repos.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
                {r.private ? ' · Приватний' : ''}
              </option>
            ))}
          </Picker>
          <Picker
            aria-label="Гілка"
            value={branch}
            onChange={(e) => pick(e.target.value)}
            disabled={!branches.length || loading}
          >
            {branches.length ? (
              <option value={allBranches}>Усі гілки ({branches.length})</option>
            ) : (
              <option value="">Гілки</option>
            )}
            {branches.map((b) => (
              <option key={b.name}>{b.name}</option>
            ))}
          </Picker>
          {l.githubApp && (
            <div className="identity">
              <a href={setup} target="_blank" rel="noreferrer" onClick={() => manage(true)}>
                Обрати репозиторії на GitHub
              </a>
              <button className="icon" disabled={loading} onClick={load} title="Оновити список">
                <RefreshCw />
              </button>
            </div>
          )}
          <button
            className="primary"
            disabled={!branch || loading || !!address.trim()}
            onClick={() =>
              void perform(async () => {
                const base = repos.find((r) => r.name === repo)?.branch
                const { signal } = controller.current
                const p = await githubProject(
                  { kind: 'github', repo, ref: branch, authenticated: true, base },
                  { heads: branches, signal, progress: report },
                )
                signal.throwIfAborted()
                report('Зіставляю файли…')
                if (await l.importProject(p, { signal })) close()
                else notify('Не вдалося підключити проєкт. Перевірте повідомлення в розділі «Проєкт».')
              })
            }
          >
            Підключити проєкт
          </button>
          <small>
            <a href="https://github.com/settings/apps/authorizations" target="_blank" rel="noreferrer">
              Відкликати доступ на GitHub
            </a>
          </small>
        </>
      ) : l.remote && !l.githubApp ? (
        <p>Власник сайту ще налаштовує GitHub. Поки що можна вибрати папку на комп’ютері.</p>
      ) : (
        <>
          {device ? (
            <>
              <p>Вставте одноразовий код на github.com і підтвердьте доступ для And Karaiuz.</p>
              <strong
                style={{
                  userSelect: 'all',
                  fontSize: '1.5rem',
                  textAlign: 'center',
                  letterSpacing: '0.08em',
                }}
              >
                {device.userCode}
              </strong>
              {copyFailed && <small role="alert">Скопіюйте код вручну й відкрийте GitHub.</small>}
              <a
                className="primary"
                href="https://github.com/login/device"
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  if (copyFailed) return
                  if (!navigator.clipboard?.writeText) {
                    event.preventDefault()
                    setCopyFailed(true)
                    return
                  }
                  void navigator.clipboard.writeText(device.userCode).catch(() => setCopyFailed(true))
                }}
              >
                {copyFailed ? 'Відкрити GitHub' : 'Скопіювати код і відкрити GitHub'}
              </a>
              <small>
                Не закривайте And. Після підтвердження тут з’являться репозиторії. Нікому не передавайте
                код.
              </small>
            </>
          ) : l.remote && l.status.githubInstalling ? (
            <>
              <p>
                На GitHub виберіть акаунт або організацію, позначте <b>Only select repositories</b> і
                підтвердьте встановлення And.
              </p>
              <small>
                Якщо And уже встановлено або GitHub не повернув вас автоматично, продовжте вхід.
              </small>
              <button
                className="control"
                disabled={loading}
                onClick={() => void signIn(window.open('about:blank', '_blank'), true)}
              >
                Продовжити через GitHub
              </button>
            </>
          ) : waiting ? (
            <p>Підтвердіть вхід у вкладці GitHub. Список репозиторіїв з’явиться автоматично.</p>
          ) : (
            !loading && (
              <>
                {l.status.githubError && !message && <p role="alert">{l.status.githubError}</p>}
                <button
                  disabled={l.status.waiting}
                  className="primary"
                  onClick={() => void signIn(l.remote ? window.open('about:blank', '_blank') : null)}
                >
                  <GitBranch />
                  Увійти через GitHub
                </button>
              </>
            )
          )}
        </>
      )}
      {loading && <small role="status">{progress || 'Зачекайте…'}</small>}
      {message && <p role="alert">{message}</p>}
    </Sheet>
  )
}

function ClaudeLogin({ l, close }: { l: Live; close: () => void }) {
  const [message, notify] = useState('')
  const input = useRef<HTMLInputElement>(null)
  async function connect() {
    if (l.modelLoading || !input.current) return
    const key = input.current.value.trim()
    if (!key) return notify('Введіть API-ключ Anthropic.')
    notify('')
    try {
      await l.connectClaude(key)
      close()
    } catch (e) {
      notify((e as Error).message)
    }
  }
  return (
    <Sheet
      title="Підключити Claude"
      close={() => {
        if (!l.modelLoading) close()
      }}
    >
      <p>
        Використайте ключ із{' '}
        <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">
          Claude Console
        </a>
        . Ліміти чату Pro і Max тут не діють. Для Max можна активувати{' '}
        <a
          href="https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans"
          target="_blank"
          rel="noreferrer"
        >
          API-кредити
        </a>
        .
      </p>
      <form
        className="claudeLogin"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          void connect()
        }}
      >
        <label>
          API-ключ Anthropic
          <input
            ref={input}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="sk-ant-…"
            maxLength={512}
            disabled={l.modelLoading}
          />
        </label>
        <small>
          Ключ зберігається лише в пам’яті вкладки й передається через сервер And до Anthropic. Підключення
          завантажує список моделей.
        </small>
        <p>Аналіз, запитання та сесія витрачають API-кредити. Можливі списання за тарифом Anthropic.</p>
        {message && <small role="alert">{message}</small>}
        <button type="submit" className="primary" disabled={l.modelLoading}>
          {l.modelLoading ? 'Перевіряю ключ…' : 'Підключити ключ'}
        </button>
      </form>
    </Sheet>
  )
}
function Sidebar({ l }: { l: Live }) {
  const [dialog, show] = useState('')
  const githubTab = useRef<Window | null>(null)
  const openGithub = () => {
    githubTab.current =
      l.remote && !l.status.github && !l.status.waiting && l.githubApp
        ? window.open('about:blank', '_blank')
        : null
    if (githubTab.current) githubTab.current.opener = null
    show('github')
  }
  const close = () => show('')
  const active = l.mode === 'live'
  const paused = l.mode === 'paused'
  const p = l.project
  const info = l.progress
  const connected = l.connected
  const lockedModel = !!info || l.busy || !!l.queued || l.modelLoading || !!l.status.waiting
  const assistant = l.claude ? 'Claude' : 'ChatGPT'
  const disabled = !!l.pending
  const obs = l.screenSurface === 'obs'
  function sessionHint() {
    if (l.locked) return 'Сесію втрачено. Оновіть сторінку.'
    if (l.planLimited) return 'Після поновлення ліміту надішліть запитання або запустіть сесію.'
    if (!connected)
      return l.modelLoading || l.status.waiting
        ? 'Підключаю ШІ-асистента…'
        : 'Для старту підключіть ШІ-асистента й виберіть модель.'
    if (paused) return 'Звук і кадри на паузі. Можна писати в чат.'
    if (l.labels.input && l.labels.display)
      return l.listening
        ? 'Розпізнаю обидва джерела разом.'
        : 'Після старту чутиму обидва джерела. Отримайте згоду учасників.'
    if (l.listening) return 'Після паузи надсилаю репліку ШІ.'
    if (l.mic) return 'ШІ отримає завершені репліки. Отримайте згоду учасників.'
    if (active) return 'Можна писати в чат. Для усних запитань підключіть звук за згодою учасників.'
    return 'Без звуку сесія буде текстовою. Звук можна підключити пізніше.'
  }
  return (
    <aside className="panel connections">
      <header>
        <h2>Підключення</h2>
      </header>
      <div className="sources">
        <Source
          icon={<Bot />}
          label="ШІ-асистент"
          connected={connected}
          remove={
            l.claude
              ? connected
                ? l.logoutClaude
                : undefined
              : l.status.client || l.status.waitingFor === 'openai'
                ? () => {
                    if (l.status.client) l.end()
                    void l.logout()
                  }
                : undefined
          }
        >
          <div className="assistantPickers">
            <Picker
              aria-label="ШІ-асистент"
              value={l.settings.provider}
              disabled={!l.hardware || lockedModel}
              title={l.claude ? 'Claude (Anthropic)' : 'ChatGPT (OpenAI)'}
              onChange={(e) => l.switchProvider(e.target.value as 'plan' | 'claude')}
            >
              <option value="plan" title="OpenAI">
                ChatGPT
              </option>
              <option value="claude" title="Anthropic">
                Claude
              </option>
            </Picker>
            <Picker
              aria-label={'Модель ' + assistant}
              title={connected ? l.label : 'Модель'}
              value={l.settings.model}
              disabled={!connected || lockedModel}
              onChange={(e) => l.patch({ model: e.target.value })}
            >
              {!connected && <option value="">Модель</option>}
              {l.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Picker>
          </div>
          {connected && !!l.efforts?.length && (
            <div className="effortPicker">
              <label htmlFor="reasoning-effort">Глибина</label>
              <Picker
                id="reasoning-effort"
                aria-label="Глибина міркування"
                title="Автоматично підбираю глибину для голосу, чату й аналізу проєкту. Більша глибина може збільшити час очікування та витрати ліміту."
                disabled={lockedModel}
                value={l.settings.effort}
                onChange={(e) => l.patch({ effort: e.target.value as Effort })}
              >
                <option value="auto">{effortLabels.auto}</option>
                {l.efforts.map((level) => (
                  <option key={level} value={level}>
                    {effortLabels[level]}
                  </option>
                ))}
              </Picker>
            </div>
          )}
          {!l.claude && l.account && (
            <div className="identity">
              <b title={l.account.label}>{l.account.label}</b>
              {l.account.plan && <span>{l.account.plan}</span>}
            </div>
          )}
          {!connected && (l.claude || !l.account || l.planEnabled) && (
            <button
              className="control"
              data-oai-siwc-button={!l.claude && l.chatgptLogin ? '' : undefined}
              disabled={!l.hardware || !!l.status.waiting || l.modelLoading}
              onClick={() => {
                if (l.claude) show('claude')
                else if (!l.chatgptLogin) show('plan')
                else void l.connectChatGPT()
              }}
            >
              {l.status.waiting || l.modelLoading ? (
                <>
                  <LoaderCircle className="spin" />
                  Підключення…
                </>
              ) : l.claude ? (
                'Підключити Claude'
              ) : (
                'Увійти через ChatGPT'
              )}
            </button>
          )}
          {connected && l.claude && <small>Використовуються API-кредити Anthropic.</small>}
        </Source>
        <Source
          icon={<FolderOpen />}
          label="Проєкт"
          connected={!!p?.knowledge?.completed}
          remove={p ? l.disconnect : undefined}
        >
          {l.indexing ? (
            <small role="status">{l.downloading || 'Читаю файли…'}</small>
          ) : !p ? (
            <>
              <button className="control" onClick={openGithub}>
                <GitBranch />
                Підключити GitHub
              </button>
              <button className="control" onClick={() => void l.openProject()}>
                <FolderOpen />
                Вибрати папку
              </button>
            </>
          ) : (
            <div className="project">
              <div className="identity">
                <b>{p.name}</b>
                <span>
                  {p.branches ? 'Версій файлів' : 'Файлів'} · {p.files.length}
                </span>
              </div>
              {p.origin?.kind === 'github' && (
                <div className="identity">
                  <button
                    className="icon compact"
                    title="Керувати підключенням GitHub"
                    onClick={openGithub}
                  >
                    <GitBranch />
                  </button>
                  <small title={p.branches?.join(', ') || p.origin.ref}>
                    {p.branches ? 'Усі гілки (' + p.branches.length + ')' : p.origin.ref}
                  </small>
                  <button
                    className="icon compact"
                    disabled={!!info}
                    title="Оновити з GitHub"
                    aria-label="Оновити з GitHub"
                    onClick={() => (l.status.github ? void l.refreshProject() : openGithub())}
                  >
                    <RefreshCw />
                  </button>
                </div>
              )}
              {info ? (
                <>
                  <div className="identity">
                    <small>{info.title}</small>
                    <b>{info.percent}%</b>
                  </div>
                  <progress value={info.percent} max={100} />
                  <button className="text" onClick={l.cancelAnalysis}>
                    Зупинити аналіз
                  </button>
                </>
              ) : p.knowledge?.completed ? (
                <small className="success">
                  <Check />
                  Проєкт готовий
                </small>
              ) : connected ? (
                <button className="text" disabled={l.busy || !!l.queued} onClick={() => void l.analyze()}>
                  {p.knowledge?.notes.length ? 'Продовжити аналіз' : 'Проаналізувати проєкт'}
                </button>
              ) : (
                <small>
                  {l.claude
                    ? 'Підключіть Claude для аналізу.'
                    : l.planEnabled
                      ? 'Аналіз почнеться після входу в ChatGPT.'
                      : 'Файли прочитано. Для аналізу можна підключити Claude.'}
                </small>
              )}
              {p.limited && <small>Недоступні файли · {p.skipped}</small>}
            </div>
          )}
          {l.problem && <small role="alert">{l.problem}</small>}
        </Source>
        <Source
          icon={obs ? <Camera /> : <Monitor />}
          label={obs ? 'Екран · OBS' : 'Екран'}
          connected={!!l.preview}
          remove={l.preview ? l.stopScreen : undefined}
        >
          <button className="control" disabled={disabled} onClick={() => void l.startScreen()}>
            {l.preview && !obs ? (
              <>
                <img className="thumbnail" alt="" src={l.preview} />
                {l.screenSurface === 'browser'
                  ? 'Вкладка · '
                  : l.screenSurface === 'window'
                    ? 'Вікно · '
                    : ''}
                Змінити екран
              </>
            ) : (
              'Поділитися екраном'
            )}
          </button>
          {!l.remote && (
            <>
              <button
                className="control obsSource"
                disabled={disabled}
                aria-pressed={obs}
                title={obs ? 'Від’єднати OBS' : 'Запустіть віртуальну камеру в OBS Studio'}
                onClick={() => (obs ? l.stopScreen() : void l.startScreen('obs'))}
              >
                {obs && l.preview ? (
                  <img className="thumbnail" alt="" src={l.preview} />
                ) : l.pending === 'obs' ? (
                  <LoaderCircle className="spin" />
                ) : (
                  <Camera />
                )}
                {obs ? 'Від’єднати OBS' : l.pending === 'obs' ? 'Підключення…' : 'Камера OBS'}
              </button>
              {l.obsIssue && <small role="alert">{l.obsIssue}</small>}
            </>
          )}
        </Source>
        <Source icon={<Mic />} label="Звук" connected={!!l.mic} remove={l.mic ? l.stopAudio : undefined}>
          <AudioPicker l={l} />
        </Source>
      </div>
      <footer>
        {l.mode === 'idle' ? (
          <button
            className="primary"
            disabled={!connected}
            aria-describedby="session-hint"
            onClick={l.start}
          >
            <Play fill="currentColor" />
            Почати сесію
          </button>
        ) : (
          <div className="sessionButtons">
            <button
              className="primary"
              disabled={paused && !connected}
              aria-describedby="session-hint"
              onClick={l.pause}
            >
              {active ? (
                <>
                  <Pause />
                  Пауза
                </>
              ) : (
                <>
                  <Play />
                  Продовжити
                </>
              )}
            </button>
            <button className="stop" onClick={l.end}>
              <Square fill="currentColor" />
              Завершити
            </button>
          </div>
        )}
        <small id="session-hint">{sessionHint()}</small>
      </footer>
      {dialog === 'github' && <GitHub l={l} close={close} initialTab={githubTab.current} />}
      {l.obsPermission && (
        <Sheet title="Віртуальна камера OBS" close={l.dismissObsPermission}>
          <p>
            В OBS Studio натисніть «Запустити віртуальну камеру». Потім дозвольте And доступ до камери в
            браузері.
          </p>
          <small>
            Щоб побачити назви пристроїв, браузер може на мить увімкнути звичайну камеру. And
            використовуватиме для відповідей лише відео OBS. Звук виберіть окремо.
          </small>
          <button className="primary" onClick={() => void l.startScreen('obs-permission')}>
            Продовжити
          </button>
        </Sheet>
      )}
      {dialog === 'claude' && <ClaudeLogin l={l} close={close} />}
      {dialog === 'plan' && (
        <Sheet title="Вхід через ChatGPT" close={close}>
          <p>Вхід через ChatGPT для цієї адреси ще не налаштовано. Спробуйте пізніше.</p>
          <a target="_blank" rel="noreferrer" href="https://developers.openai.com/siwc/website">
            Умови OpenAI
          </a>
          <button className="primary" onClick={close}>
            Зрозуміло
          </button>
        </Sheet>
      )}
    </aside>
  )
}
function InputStatus({ l }: { l: Live }) {
  const paused = l.mode === 'paused'
  const project = l.project
  const projectLabel = project?.knowledge?.completed
    ? 'Проєкт'
    : project
      ? l.progress
        ? 'Код · триває аналіз'
        : 'Код без огляду'
      : l.indexing
        ? 'Читаю файли…'
        : 'Без проєкту'
  const obs = l.screenSurface === 'obs'
  const sourceName = obs ? 'OBS' : 'Екран'
  const screenLabel = !l.preview ? 'Без екрана' : paused ? sourceName + ' на паузі' : sourceName
  const audioLabel = !l.mic
    ? 'Без звуку'
    : paused
      ? 'Звук на паузі'
      : l.listening
        ? 'Звук'
        : 'Звук після старту'
  return (
    <div className="composerTools">
      <div
        className="inputStatus"
        id="input-status"
        role="status"
        aria-label="Джерела для наступного запитання"
      >
        <span className={project ? 'included' : ''} title={project?.name}>
          <FolderOpen />
          {projectLabel}
        </span>
        <span className={l.preview && !paused ? 'included' : ''}>
          {obs ? <Camera /> : <Monitor />}
          {screenLabel}
        </span>
        <span className={l.listening ? 'included' : ''} title={l.mic || undefined}>
          <Mic />
          {audioLabel}
        </span>
      </div>
      {l.preview && !paused && (
        <button
          type="button"
          className="commentToggle"
          aria-pressed={l.commenting}
          title={
            l.commenting
              ? 'Зупинити автоматичне коментування'
              : 'Надсилати ШІ кадр зараз і після помітних змін. Використовує ліміти моделі.'
          }
          disabled={l.planLimited}
          onClick={l.toggleCommentary}
        >
          {l.commenting ? <Square fill="currentColor" /> : <MessageSquareText />}
          {l.commenting ? 'Зупинити коментарі' : obs ? 'Коментувати OBS' : 'Коментувати екран'}
        </button>
      )}
    </div>
  )
}
// Audio levels change on every PCM frame. Keep completed turns out of that render loop.
const ChatTurn = memo(function ChatTurn({ item }: { item: Entry }) {
  if (item.commentary)
    return (
      <article className="screenComment" data-state={item.state} aria-label="Коментар до екрана">
        <small>
          <Monitor aria-hidden="true" />
          Коментар до екрана <time>{item.time}</time>
        </small>
        {item.answer}
      </article>
    )
  return (
    <article data-state={item.state}>
      <div className="question" aria-label={item.spoken ? 'Розпізнане мовлення' : 'Ваше повідомлення'}>
        {!!item.files?.length && (
          <div className="sentFiles">
            {item.files.map((file, i) =>
              file.thumb ? (
                <img key={i} src={file.thumb} alt={file.name} />
              ) : (
                <small key={i}>{file.name}</small>
              ),
            )}
          </div>
        )}
        <span
          className={item.state === 'listening' ? 'interimText' : item.spoken ? 'finalText' : undefined}
        >
          {item.question || (
            <span className="voiceDots" aria-label="Чую голос">
              <i />
              <i />
              <i />
            </span>
          )}
        </span>
      </div>
      {item.state === 'queued' ? (
        <small className="waiting">Відповім після попередньої репліки</small>
      ) : (
        item.state !== 'listening' && (
          <div className="answer" aria-label="Відповідь And">
            <div>
              {item.answer}
              {item.state === 'writing' && <i className="cursor" />}
              {item.error && (
                <p role="alert">
                  {item.error}
                  {item.planLimit && (
                    <>
                      {' '}
                      <a href={usage} target="_blank" rel="noreferrer">
                        Перевірити ліміти
                      </a>
                    </>
                  )}
                </p>
              )}
              {item.references?.some((s) => !s.code) && (
                <small>Деякі посилання на рядки потребують перевірки.</small>
              )}
            </div>
          </div>
        )
      )}
    </article>
  )
})

function App() {
  const l = useLive()
  const [dark, theme] = useState(() => localStorage.theme === 'dark')
  const [guide, showGuide] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.theme = dark ? 'dark' : 'light'
  }, [dark])
  useLayoutEffect(() => {
    const box = scroll.current
    if (!l.history.length) follow.current = true
    if (box && follow.current) box.scrollTop = box.scrollHeight
  }, [l.history, l.describing])
  useLayoutEffect(() => {
    const box = scroll.current
    if (!box) return
    const observer = new ResizeObserver(() => {
      if (follow.current) box.scrollTop = box.scrollHeight
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  const active = l.mode === 'live'
  const ready = l.connected
  const planUnavailable = !l.claude && l.remote && !l.planEnabled
  const chatStatus = active
    ? l.listening
      ? 'Сесія триває'
      : 'Текстова сесія'
    : l.mode === 'paused'
      ? 'На паузі'
      : ready
        ? 'Чат готовий'
        : 'Підключіть ШІ'
  function welcome() {
    if (planUnavailable)
      return l.chatgptLogin
        ? 'Вхід через ChatGPT доступний. Використання моделей за підпискою для цього сайту не підключено.'
        : 'Вхід через ChatGPT для цієї адреси ще не налаштовано.'
    if (!ready)
      return l.claude
        ? 'Підключіть Claude, щоб поставити запитання.'
        : 'Увійдіть через ChatGPT, щоб поставити запитання.'
    if (l.mode === 'paused') return 'Можна писати в чат. Звук і кадри не передаються.'
    if (active) return 'Напишіть запитання або підключіть звук, щоб запитати вголос.'
    return 'Пишіть одразу, без запуску сесії. Проєкт, екран і звук можна додати за потреби.'
  }
  return (
    <div className="shell">
      <header className="top">
        <img src="/logo.svg" alt="And" />
        <button className="guideButton" aria-haspopup="dialog" onClick={() => showGuide(true)}>
          <BookOpen aria-hidden="true" />
          Інструкція
        </button>
        <button
          className="icon"
          onClick={() => theme(!dark)}
          aria-label={dark ? 'Світла тема' : 'Темна тема'}
          title={dark ? 'Світла тема' : 'Темна тема'}
        >
          {dark ? <Sun /> : <Moon />}
        </button>
      </header>
      {guide && (
        <Sheet title="Як користуватися And" className="guide" close={() => showGuide(false)}>
          <Guide />
        </Sheet>
      )}
      <main>
        <section className="panel chat">
          <header>
            <MessagesSquare />
            <h1>Чат</h1>
            {l.voiceAvailable && l.connected && l.mode !== 'paused' && (
              <Volume
                key={[l.settings.provider, l.status.catalogRevision, l.voiceSession].join('/')}
                l={l}
              />
            )}
            <div
              className={
                'status ' + (l.planLimited ? 'limited' : ready && l.mode !== 'paused' ? 'live' : '')
              }
            >
              <i />
              <span role="status">
                {l.planLimited ? (
                  <a href={usage} target="_blank" rel="noreferrer">
                    Ліміт ChatGPT
                  </a>
                ) : (
                  chatStatus
                )}
              </span>
              {l.mode !== 'idle' && <time>{clock(l.seconds)}</time>}
            </div>
          </header>
          <Hearing l={l} />
          <div
            className="conversation"
            ref={scroll}
            onScroll={(e) => {
              const box = e.currentTarget
              follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80
            }}
          >
            {!l.history.length && l.commenting ? (
              <p className="voiceWelcome">
                {l.describing ? 'Аналізую екран…' : 'Стежу за змінами на екрані…'}
              </p>
            ) : !l.history.length && l.listening ? (
              <p className="voiceWelcome">Чекаю на запитання…</p>
            ) : !l.history.length ? (
              <div className="welcome">
                <img src="/agent.svg" alt="ШІ-помічник And" />
                <h2>{l.mode === 'paused' ? 'Сесію призупинено' : 'Чим допомогти?'}</h2>
                <p>{welcome()}</p>
              </div>
            ) : (
              l.history.map((item) => <ChatTurn key={item.id} item={item} />)
            )}
            {l.describing && !!l.history.length && (
              <small className="screenActivity" role="status">
                Аналізую екран…
              </small>
            )}
          </div>
          <div className="composeArea">
            {l.error && (
              <div className="error" role="alert">
                <CircleAlert />
                {l.error}
                <button onClick={() => l.setError('')} aria-label="Закрити">
                  <X />
                </button>
              </div>
            )}
            {ready ? (
              <InputStatus l={l} />
            ) : (
              <small className="chatHint" id="input-status" role="status">
                {l.modelLoading || l.status.waiting
                  ? 'Підключаю ШІ-асистента…'
                  : planUnavailable
                    ? 'Моделі ChatGPT недоступні для цієї адреси.'
                    : 'Щоб надіслати запитання, підключіть ШІ-асистента й виберіть модель.'}
              </small>
            )}
            <Composer
              key={[l.voiceSession, l.status.client].join('/')}
              l={l}
              unavailable={planUnavailable}
              onSend={() => {
                follow.current = true
              }}
            />
          </div>
        </section>
        <Sidebar l={l} />
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
