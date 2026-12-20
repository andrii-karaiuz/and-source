import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  ExternalLink,
  FileCode2,
  FolderOpen,
  Headphones,
  KeyRound,
  Mic,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Square,
  X,
  Zap,
} from 'lucide-react'
import { api, type Provider } from './api'
import { Imports } from './Import'
import { Microphones } from './AudioPicker'
import { brief } from './project'
import { StudyPanel } from './StudyPanel'
import { usage, type Live } from './useLive'

export function Dialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={close}
      className={wide ? 'wide' : ''}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialogBody">
        <header>
          <h2>{title}</h2>
          <button title="Закрити" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function Notice({ l }: { l: Live }) {
  return l.error ? (
    <div className="notice" role="alert">
      <span>{l.error}</span>
      <button onClick={() => l.setError('')} title="Сховати">
        <X />
      </button>
    </div>
  ) : null
}

export function Panels({ l }: { l: Live }) {
  const s = l.settings
  const close = () => l.setPanel('')
  const finish = (
    <button className="primary" onClick={close}>
      <Check />
      Готово
    </button>
  )
  const [section, setSection] = useState('model')
  const [micOpen, setMicOpen] = useState(false)
  useEffect(() => {
    if (l.panel !== 'audio') setMicOpen(false)
  }, [l.panel])
  if (!l.panel) return null
  const model = (
    <>
      <label>
        Підключення
        <select
          value={s.provider}
          onChange={(e) => {
            const provider = e.target.value as Provider
            l.patch({
              provider,
              key: '',
              model:
                provider === 'openai' ? 'gpt-4.1-mini' : provider === 'plan' ? l.models[0]?.id || '' : '',
            })
            l.setTesting('')
          }}
          disabled={l.busy}
        >
          {!l.remote && <option value="plan">ChatGPT · ліміти підписки</option>}
          <option value="openai">OpenAI API Key</option>
          <option value="azure">Azure OpenAI</option>
        </select>
      </label>
      {l.remote && (
        <div className="connectionInfo">
          <b>ChatGPT · локальний режим</b>
          <p>
            Запустіть And на цьому ПК та відкрийте локальну вкладку. Підписка й авторизація залишаються на
            пристрої.
          </p>
          <a href="/" target="_blank" rel="noreferrer">
            Відкрити локальний And ↗
          </a>
        </div>
      )}
      {s.provider === 'plan' ? (
        <>
          <p>
            Доступні запити використовують ліміти вашого плану ChatGPT або баланс кредитів.{' '}
            <a href={usage} target="_blank" rel="noreferrer">
              Керувати лімітами <ExternalLink size={13} />
            </a>
          </p>
          <div className="connectionInfo">
            <b>
              {l.status.waiting
                ? 'Підтвердіть вхід у браузері'
                : l.account
                  ? 'Підключено · ' + l.account.label
                  : 'ChatGPT не підключено'}
            </b>
            {l.account && (
              <>
                <p>
                  Тариф · {l.account.plan || 'OpenAI не надав назву'} · Дозвіл на використання лімітів
                  отримано
                </p>
                <button className="outline" disabled={l.busy} onClick={() => l.login(l.account!.id)}>
                  <RefreshCw />
                  Підключити повторно
                </button>
              </>
            )}
            {l.authMessage && <p role="status">{l.authMessage}</p>}
            <p>
              Після входу перевіримо каталог та виконаємо один тест із синім квадратом за лімітами ChatGPT.
            </p>
          </div>
          {l.status.accounts.map((a) => (
            <div className="row" key={a.id}>
              <b>{a.label}</b>
              {a.id === l.status.client ? (
                <button onClick={l.logout}>Вийти</button>
              ) : (
                <>
                  {a.ready && (
                    <button disabled={l.busy} onClick={() => l.selectAccount(a.id)}>
                      Вибрати
                    </button>
                  )}
                  <button title="Увійти повторно" disabled={l.busy} onClick={() => l.login(a.id)}>
                    <RefreshCw />
                  </button>
                </>
              )}
            </div>
          ))}
          <button className="signin" disabled={l.busy} onClick={() => l.login()}>
            Continue with ChatGPT
          </button>
          {!!l.account && (
            <label>
              Модель
              <select
                disabled={l.busy}
                value={s.model}
                onChange={(e) => l.patch({ model: e.target.value })}
              >
                {l.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      ) : (
        <>
          <p>
            Окрема тарифікація провайдера. Ключ діє лише в цій вкладці.
            {l.remote ? ' Ключ та контекст обробляє сервер цієї організації.' : ''}
          </p>
          {s.provider === 'azure' && (
            <label>
              Ім’я ресурсу Azure
              <input
                placeholder="my-resource"
                value={s.resource}
                onChange={(e) => l.patch({ resource: e.target.value })}
              />
            </label>
          )}
          <label>
            API-ключ
            <input
              type="password"
              autoComplete="off"
              value={s.key}
              onChange={(e) => l.patch({ key: e.target.value })}
            />
          </label>
          <label>
            {s.provider === 'azure' ? 'Назва розгортання' : 'Модель з підтримкою зображень'}
            <input value={s.model} onChange={(e) => l.patch({ model: e.target.value })} />
          </label>
          {s.key && (
            <button
              onClick={() => {
                l.cancel(true)
                l.patch({ key: '' })
              }}
            >
              Очистити ключ
            </button>
          )}
        </>
      )}
      <button className="outline" onClick={() => l.test()} disabled={l.testing === 'Перевіряємо…'}>
        <Zap />
        Тест із текстом та зображенням
      </button>
      {l.testing && <p role="status">{l.testing}</p>}
    </>
  )
  const capture = (
    <>
      <label>
        Оновлення кадру · {s.interval} с
        <input
          type="range"
          min="1"
          max="10"
          value={s.interval}
          onChange={(e) => l.patch({ interval: +e.target.value })}
        />
      </label>
      <p>
        Кадр оновлюється при змінах. Модель отримує свіжий знімок лише разом із запитанням. Приховайте
        приватні дані перед показом.
      </p>
      <label>
        Мова мовлення
        <select disabled={!!l.mic} value={s.speech} onChange={(e) => l.patch({ speech: e.target.value })}>
          <option value="auto">Визначати автоматично</option>
          <option value="uk">Українська</option>
          <option value="ru">Російська</option>
          <option value="en">English</option>
        </select>
      </label>
      {l.hardware && (
        <p>
          {l.hardware.model === 'parakeet-tdt-0.6b-v3'
            ? 'Parakeet · Режим CPU'
            : 'Whisper ' +
              l.hardware.model +
              (l.hardware.gpu ? ' · Перевірка CUDA при старті' : ' · Режим CPU')}{' '}
          {l.speech}
        </p>
      )}
      <button
        className="outline"
        onClick={() => {
          l.setPanel('audio')
        }}
      >
        <Headphones />
        Налаштувати звук
      </button>
    </>
  )
  const title = {
    settings: 'Налаштування',
    audio: 'Джерело звуку',
    help: 'Гарячі клавіші',
    consent: 'Почати сесію',
    preview: 'Перегляд екрана',
    welcome: 'Ви використовуєте план ChatGPT',
    end: 'Завершити сесію?',
  }[l.panel]
  return (
    <Dialog title={title} wide={l.panel === 'preview'} close={close}>
      {l.panel === 'settings' && (
        <>
          <div className="segment">
            <button className={section === 'model' ? 'selected' : ''} onClick={() => setSection('model')}>
              <KeyRound />
              Модель
            </button>
            <button
              className={section === 'capture' ? 'selected' : ''}
              onClick={() => setSection('capture')}
            >
              <Settings2 />
              Захоплення
            </button>
          </div>
          {section === 'model' ? model : capture}
          {finish}
        </>
      )}
      {l.panel === 'help' && (
        <>
          {[
            ['Отримати відповідь', 'Ctrl + Enter'],
            ['Пауза або продовження', 'Alt + P'],
            ['Зупинити відповідь', 'Esc'],
            ['Припинити захоплення', 'Alt + X'],
            ['Компактне вікно', 'Alt + M'],
            ['На весь екран', 'Alt + F'],
          ].map(([text, key]) => (
            <div key={key} className="row">
              {text}
              <kbd>{key}</kbd>
            </div>
          ))}
          <p>Комбінації діють у вікнах CodeMentor Live.</p>
          {finish}
        </>
      )}
      {l.panel === 'welcome' && (
        <>
          <p>
            Сумісні запити витрачають ліміти вашого плану або кредити.{' '}
            <a href={usage} target="_blank" rel="noreferrer">
              Керувати використанням
            </a>
          </p>
          {finish}
        </>
      )}
      {l.panel === 'consent' && (
        <>
          <p>
            Отримайте згоду учасників на обробку мовлення та погодьте використання ШІ з викладачем.
            Запитання, фрагменти проєкту та вибраний кадр передаються провайдеру моделі.
          </p>
          <p>
            {l.remote ? 'Звук надходитиме на сервер організації.' : 'Мовлення розпізнається локально.'}{' '}
            Екран і звук вмикаються окремо в розділі «Джерела».
          </p>
          <button
            className="primary"
            onClick={() => {
              l.setMode('live')
              close()
            }}
          >
            <ShieldCheck />
            Підтверджую, почати
          </button>
        </>
      )}
      {l.panel === 'end' && (
        <>
          <p>Захоплення й генерація зупиняться. Історію, транскрипцію та чергу буде очищено.</p>
          <button className="danger" onClick={l.end}>
            <Square />
            Завершити й очистити
          </button>
        </>
      )}
      {l.panel === 'preview' && (
        <>
          <img className="capture" src={l.preview} />
          <button className="danger" onClick={l.stopScreen}>
            <Square />
            Зупинити показ
          </button>
        </>
      )}
      {l.panel === 'audio' && (
        <>
          <p>
            Перед увімкненням отримайте згоду учасників.{' '}
            {l.remote
              ? 'Звук надсилається на сервер організації.'
              : 'Звук обробляється на цьому комп’ютері.'}
          </p>
          {l.mic ? (
            <button className="danger" onClick={l.stopAudio}>
              <Square />
              Зупинити звук
            </button>
          ) : (
            <>
              <button className="outline" disabled={!!l.pending} onClick={() => l.startAudio(true)}>
                <Headphones />
                Звук вкладки, вікна чи ПК
              </button>
              <p>
                Виберіть вкладку, вікно або весь екран і ввімкніть передавання звуку. Системний звук охоплює
                й інші програми. Екран виберіть окремо.
              </p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.monitor}
                  onChange={(e) => l.patch({ monitor: e.target.checked })}
                />
                Слухати CABLE Output у навушниках
              </label>
              <p>
                У Meet або Zoom виберіть динамік CABLE Input, у Windows — навушники за замовчуванням.
                Вимкніть дублювання звуку в Windows, якщо ввімкнули його тут.
              </p>
              <button className="outline" disabled={!!l.pending} onClick={() => setMicOpen(!micOpen)}>
                <Mic />
                Вибрати мікрофон
              </button>
              {micOpen && <Microphones selected="" choose={(id) => void l.startAudio(false, id)} />}
            </>
          )}
        </>
      )}
      <Notice l={l} />
    </Dialog>
  )
}

export function ProjectView({ l }: { l: Live }) {
  const [query, set] = useState('')
  const p = l.project
  const [limit, more] = useState(50)
  const [expanded, expand] = useState('')
  useEffect(() => {
    more(50)
    expand('')
  }, [query, p?.id])
  const results = p?.files.filter((f) =>
    (f.path + ' ' + f.symbols.map((s) => s.name).join(' ')).toLowerCase().includes(query.toLowerCase()),
  )
  return (
    <section className="card extra">
      <header>
        <h2>
          <FolderOpen />
          Проєкт
        </h2>
        <button className="primary" disabled={!!l.progress || l.indexing} onClick={l.openProject}>
          <Plus />
          Вибрати папку
        </button>
      </header>
      <div className="scroll">
        {!!l.cards.length && (
          <label className="savedProjects">
            Збережені проєкти
            <select
              aria-label="Збережені проєкти"
              value={p?.id || ''}
              disabled={l.indexing}
              onChange={(e) => void l.selectProject(e.target.value)}
            >
              <option value="">Без проєкту</option>
              {l.cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.completed ? '✓ ' : ''}
                  {c.name} · {c.source} · {c.count} файлів · {new Date(c.updated).toLocaleString('uk-UA')}
                </option>
              ))}
            </select>
          </label>
        )}
        <Imports l={l} />
        {l.problem && (
          <p className="red" role="alert">
            {l.problem}
          </p>
        )}
        {l.indexing ? (
          <p>Індексуємо…</p>
        ) : p ? (
          <>
            <div className="row">
              <h3>{p.name}</h3>
              <button onClick={l.disconnect}>Від’єднати</button>
            </div>
            <StudyPanel l={l} project={p} />
            <details>
              <summary>Структура та технології</summary>
              <div className="brief">{brief(p)}</div>
            </details>
            {!l.remote && (
              <>
                <button className="outline" onClick={() => api('pair').then(l.refresh).catch(l.fail)}>
                  <FileCode2 />
                  {l.status.pairing ? 'Від’єднати' : 'Підключити'} VS Code
                </button>
                {l.status.pairing && (
                  <p>
                    Виконайте CodeMentor Live: Connect у VS Code. Код для цієї вкладки{' '}
                    <code>{l.status.pairing}</code>
                    <br />
                    {l.status.editor.path}
                  </p>
                )}
              </>
            )}
            <label className="search">
              <Search />
              <input
                placeholder="Файл, клас, метод або компонент"
                value={query}
                onChange={(e) => set(e.target.value)}
              />
            </label>
            {results?.slice(0, limit).map((f) => (
              <details
                key={f.path}
                open={expanded === f.path}
                onToggle={(e) => {
                  if (e.currentTarget.open) expand(f.path)
                  else expand((old) => (old === f.path ? '' : old))
                }}
              >
                <summary>{f.path}</summary>
                {expanded === f.path && (
                  <>
                    {f.refs.length > 0 && <p>Можливі зв’язки · {f.refs.join(', ')}</p>}
                    {f.symbols.map((s) => (
                      <button
                        key={s.line}
                        onClick={() => {
                          l.setDraft('Поясни ' + s.name + ' у ' + f.path + ':' + s.line)
                          l.setPage('session')
                        }}
                      >
                        {s.name} · {s.line}
                      </button>
                    ))}
                    <pre>{f.lines.map((line, i) => i + 1 + '  ' + line).join('\n')}</pre>
                  </>
                )}
              </details>
            ))}
            {results && results.length > limit && (
              <button className="outline" onClick={() => more(limit + 50)}>
                Показати ще · {results.length - limit}
              </button>
            )}
            {!results?.length && <p>Файлів не знайдено</p>}
          </>
        ) : (
          <p>
            Виберіть папку, ZIP або гілку GitHub. And читає файли без змін. Після індексації натисніть
            «Проаналізувати проєкт», щоб підготувати архітектуру та відповіді до початку сесії.
          </p>
        )}
      </div>
    </section>
  )
}
