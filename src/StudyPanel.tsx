import { BookOpen, RefreshCw, Send, Square, Zap } from 'lucide-react'
import type { Project } from './project'
import type { Live } from './useLive'

export function StudyPanel({ l, project: p }: { l: Live; project: Project }) {
  const info = l.progress
  const k = p.knowledge
  const done = !!k?.completed
  const count = p.files.length
  const title = done
    ? 'Проєкт проаналізовано'
    : info
      ? 'Аналіз проєкту'
      : k
        ? 'Потрібно завершити аналіз'
        : 'Готово до аналізу'
  return (
    <div className="study">
      <div className="row">
        <h3>
          <BookOpen />
          {title}
        </h3>
        <span>{info ? info.percent + '%' : done ? '100%' : count + ' файлів'}</span>
      </div>
      {p.origin?.kind === 'github' && (
        <span>
          {p.origin.repo} · {p.origin.ref || 'Основна гілка'}
        </span>
      )}
      {p.limited && <p className="red">Не вдалося прочитати файлів · {p.skipped}. Перевірте дозволи.</p>}
      {info ? (
        <>
          <progress aria-label="Аналіз проєкту" max="100" value={info.percent} />
          <div role="status">
            Вивчено {info.studied} із {info.total} · {info.title}
          </div>
          <button className="outline" onClick={l.cancelAnalysis}>
            <Square />
            Зупинити й зберегти
          </button>
        </>
      ) : (
        <>
          {done ? (
            <div>
              Вивчено {count} із {count} · {new Date(k!.completed!).toLocaleString('uk-UA')}
            </div>
          ) : (
            <p>
              Очищений код надсилається моделі {l.label} частинами. Кожен запит використовує ліміт.
              Перевірте файли перед аналізом.
            </p>
          )}
          {!l.remote && (
            <small>Код і огляди зберігаються в цьому браузері незалежно від історії чату.</small>
          )}
          <div className="studyActions">
            {!done && (
              <button
                className="primary"
                disabled={!count || l.modelLoading}
                onClick={() => void l.analyze()}
              >
                <Zap />
                {l.modelLoading
                  ? 'Завантажую моделі…'
                  : k?.notes.length
                    ? 'Продовжити аналіз'
                    : 'Проаналізувати проєкт'}
              </button>
            )}
            {p.origin?.kind === 'zip' ? (
              <label className="outline">
                <RefreshCw />
                Оновити знання про проєкт
                <input
                  type="file"
                  accept=".zip"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) void l.refreshProject(file)
                  }}
                />
              </label>
            ) : (
              <button className="outline" onClick={() => void l.refreshProject()}>
                <RefreshCw />
                Оновити знання про проєкт
              </button>
            )}
          </div>
          {p.origin?.kind === 'folder' &&
            (l.watch ? (
              <label className="autoStudy">
                <input
                  type="checkbox"
                  checked={l.automatic}
                  onChange={(e) => l.setAutomatic(e.target.checked)}
                />
                Після аналізу автоматично оновлювати змінений код через ШІ
              </label>
            ) : (
              <small>Збережений знімок. Для перевірки змін натисніть «Оновити знання про проєкт».</small>
            ))}
        </>
      )}
      {k?.overview && (
        <details open className="overview">
          <summary>Огляд архітектури</summary>
          <article>{k.overview}</article>
        </details>
      )}
      {!!k?.notes.length && (
        <details>
          <summary>Огляди частин проєкту · {k.notes.length}</summary>
          {k.notes.map((n, i) => (
            <details key={n.key}>
              <summary>
                {i + 1}. {n.title} · {n.paths.length} файлів
              </summary>
              <article>{n.text}</article>
            </details>
          ))}
        </details>
      )}
      <form
        className="projectAsk"
        onSubmit={(e) => {
          e.preventDefault()
          if (l.draft.trim()) l.ask()
        }}
      >
        <input
          aria-label="Запитання про проєкт"
          value={l.draft}
          onChange={(e) => l.setDraft(e.target.value)}
          maxLength={4000}
          placeholder="Наприклад, як працює авторизація?"
        />
        <button className="primary" disabled={!l.draft.trim()}>
          <Send />
          Запитати
        </button>
      </form>
      {!l.remote && (
        <button className="forget" onClick={() => void l.forgetProject()}>
          Видалити з бібліотеки
        </button>
      )}
    </div>
  )
}
