import { useEffect, useRef, useState } from 'react'
import {
  api,
  connect,
  generate,
  LoginRequired,
  SavedAccountRejected,
  PlanLimit,
  type Settings,
  type Status,
  type Hardware,
  type Model,
  type Selection,
} from './api'
import { context } from './project'
import { citations } from './retrieval'
import { screenChanges, usefulComment } from './commentary'
import type { Attachment } from './attachments'
import { useProjects } from './useProjects'
import { createMixer, type Channel, type Levels } from './audioMixer'
import {
  audioProblem,
  CameraPermissionNeeded,
  obsProblem,
  displaySurface,
  type DisplaySurface,
  MissingDisplayAudio,
  meaningful,
  recognition,
  screenSource,
  soundSource,
  type Screen,
  type Speech,
} from './media'

export const defaults: Settings = {
  provider: 'plan',
  model: '',
  effort: 'auto',
  key: '',
  resource: '',
  language: 'uk',
  length: 'medium',
  interval: 3,
  speech: 'uk',
  monitor: false,
  device: '',
}
export type Entry = {
  id: number
  commentary?: boolean
  question: string
  answer: string
  time: string
  state: 'listening' | 'queued' | 'writing' | 'done' | 'error' | 'cancelled'
  spoken: boolean
  error?: string
  planLimit?: boolean
  references?: ReturnType<typeof citations>
  files?: Pick<Attachment, 'name' | 'thumb'>[]
}
type Job = {
  id: number
  spoken: boolean
  question: string
  image: string
  attachments: Attachment[]
  evidence: Promise<{ context: string; blocked: boolean }>
}
type Audio = Awaited<ReturnType<typeof soundSource>>
export type Panel = 'settings' | 'audio' | 'help' | 'consent' | 'preview' | 'welcome' | 'end' | ''
type Mode = 'idle' | 'live' | 'paused'
const emptyStatus: Status = { accounts: [], client: '', editor: {}, pairing: '', outcome: '' }
const now = () =>
  new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
export const usage = 'https://chatgpt.com/settings/usage'
const remembered = (user = '') => {
  try {
    const { language, length, interval, speech } = JSON.parse(
      localStorage.getItem('cm-pref' + user) || '{}',
    )
    return {
      language: language || 'uk',
      length: length || 'medium',
      interval: interval || 3,
      // Short conference turns are too short for reliable language detection.
      speech: speech === 'ru' || speech === 'en' ? speech : defaults.speech,
    }
  } catch {
    return {}
  }
}
export function useLive() {
  const [settings, setSettings] = useState<Settings>(() => ({
    ...defaults,
    ...remembered(),
    key: '',
    model: '',
    device: '',
    provider: 'plan',
    monitor: false,
  }))
  const [locked, setLocked] = useState(false)
  const [planEnabled, allowPlan] = useState(false)
  const [voiceAvailable, enableVoice] = useState(false)
  const [voiceSession, resetVoice] = useState(0)
  const [chatgptLogin, allowLogin] = useState(false)
  const [githubApp, appName] = useState('')
  const [user, setUser] = useState('')
  const native = useRef(false)
  const [authMessage, setAuthMessage] = useState('')
  const [panel, setPanel] = useState<Panel>('')
  const [page, setPage] = useState('session')
  const [remote, setRemote] = useState(false)
  const [hardware, setHardware] = useState<Hardware>()
  const [status, setStatus] = useState<Status>(emptyStatus)
  const [models, setModels] = useState<Model[]>([])
  const [claudeModels, setClaudeModels] = useState<typeof models>([])
  const claudeKey = useRef('')
  const chosen = useRef({ plan: '', claude: '' })
  const claude = settings.provider === 'claude'
  const activeModels = claude ? claudeModels : models
  const [modelLoading, loading] = useState(false)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<Mode>('idle')
  const [seconds, setSeconds] = useState(0)
  const [draft, setDraft] = useState('')
  const [history, setHistory] = useState<Entry[]>([])
  const [queued, setQueued] = useState(0)
  const [limited, setLimited] = useState(false)
  const planLimited = settings.provider === 'plan' && limited
  const projects = useProjects({
    persist: !!hardware && !remote && !locked,
    cacheNotes: !!hardware && remote && !locked,
    autoStudy: settings.provider === 'plan' && !limited,
    config: () => {
      if (ready()) return requestSettings()
      if (modelLoading) {
        setError('Завантажую моделі. Дочекайтеся завершення.')
        return
      }
      setPanel('settings')
      setError('Для аналізу підключіть ШІ-асистента та виберіть модель.')
    },
    reset: () => {
      resetVoice((n) => n + 1)
      cancel(true)
      setHistory([])
      setDraft('')
      setActive(undefined)
      discardSpeech()
    },
    fail,
  })
  const project = projects.project
  const [preview, setPreview] = useState('')
  const [screenSurface, setScreenSurface] = useState<DisplaySurface | 'obs'>()
  const [obsIssue, setObsIssue] = useState('')
  const [obsPermission, setObsPermission] = useState(false)
  const [audioPreview, setAudioPreview] = useState('')
  const [audioIssue, setIssue] = useState({ message: '', hint: false })
  function setAudioIssue(message: string, hint = false) {
    setIssue({ message, hint })
  }
  const [signal, setSignal] = useState(false)
  const quiet = useRef(0)
  const attemptId = useRef(0)
  const speechSocket = useRef<ReturnType<typeof recognition> | null>(null)
  const [levels, setLevels] = useState<Levels>([0, 0])
  const level = Math.max(...levels)
  const [labels, setLabels] = useState({ input: '', display: '' })
  const mic = [labels.input, labels.display].filter(Boolean).join(' + ')
  const [speech, setSpeech] = useState('')
  const [pending, setPending] = useState('')
  const [active, setActive] = useState<number>()
  const [testing, setTesting] = useState('')
  const state = useRef({ settings, status, history, mode, project, draft })
  state.current = { settings, status, history, mode, project, draft }
  const screen = useRef<Screen | null>(null)
  const [commenting, setCommenting] = useState(false)
  const [describing, setDescribing] = useState(false)
  const commentTimer = useRef<number | undefined>(undefined)
  const commentRequest = useRef<AbortController | null>(null)
  const reading = useRef<(() => boolean) | undefined>(undefined)
  const sources = useRef<Partial<Record<Channel, Audio>>>({})
  const mixer = useRef<Awaited<ReturnType<typeof createMixer>> | null>(null)
  const generation = useRef<AbortController | null>(null),
    probe = useRef<AbortController | null>(null)
  const jobs = useRef<Job[]>([]),
    sequence = useRef(0)
  const version = useRef(0),
    resume = useRef({ screen: false, audio: false })
  const voice = useRef<{ id: number; prefix: string } | null>(null)
  const catalogRequest = useRef(0)
  const current = history.find((x) => x.id === active) || history.at(-1)
  const writing = history.find((item) => item.state === 'writing')
  const busy = !!writing
  const attempted = useRef(new WeakSet<object>())
  useEffect(() => {
    const p = projects.project
    if (
      !p?.id ||
      settings.provider !== 'plan' ||
      limited ||
      !p.files.length ||
      p.knowledge?.completed ||
      (p.knowledge && !p.branches) ||
      projects.progress ||
      projects.indexing ||
      !settings.model ||
      !status.client ||
      attempted.current.has(p.files)
    )
      return
    attempted.current.add(p.files)
    void projects.analyze(p)
  }, [projects.project, projects.indexing, settings.model, settings.provider, status.client, limited])
  useEffect(() => {
    if (!remote || !status.waiting) return
    const t = window.setInterval(() => refresh().catch(fail), 2500)
    return () => clearInterval(t)
  }, [remote, status.waiting])
  const account = status.accounts.find((a) => a.id === status.client)
  const renewLogin = useRef(false)
  const selected = activeModels.find((m) => m.id === settings.model)
  const label = selected?.label || (claude ? 'Claude' : 'ChatGPT')
  const efforts = settings.provider === 'plan' ? selected?.efforts : undefined
  function requestSettings() {
    const config = state.current.settings
    return config.provider === 'claude' ? { ...config, key: claudeKey.current } : config
  }
  function switchProvider(provider: 'plan' | 'claude') {
    if (
      provider === settings.provider ||
      generation.current ||
      jobs.current.length ||
      projects.progress ||
      modelLoading
    )
      return
    if (state.current.mode === 'live') pause()
    if (settings.provider === 'plan' || settings.provider === 'claude')
      chosen.current[settings.provider] = settings.model
    const catalog = provider === 'claude' ? claudeModels : models
    const saved = chosen.current[provider]
    patch({
      provider,
      key: '',
      resource: '',
      model: catalog.find((m) => m.id === saved)?.id || catalog[0]?.id || '',
    })
    setError('')
  }
  async function connectClaude(key: string) {
    if (state.current.settings.provider !== 'claude') throw new Error('Виберіть Claude.')
    loading(true)
    try {
      const catalog = await api<typeof models>('claude/models', { key: key.trim() })
      if (!catalog.length) throw new Error('Для ключа немає доступних моделей Claude.')
      claudeKey.current = key.trim()
      setClaudeModels(catalog)
      patch({ model: catalog[0].id })
      setError('')
    } finally {
      loading(false)
    }
  }
  function logoutClaude() {
    if (state.current.mode === 'live') pause()
    projects.cancelAnalysis()
    cancel(true)
    claudeKey.current = ''
    chosen.current.claude = ''
    setClaudeModels([])
    patch({ model: '' })
    void api('claude/logout').catch(fail)
  }
  function patch(data: Partial<Settings>) {
    if ('provider' in data || 'key' in data || 'model' in data || 'resource' in data) {
      stopCommentary()
      probe.current?.abort()
      setTesting('')
    }
    setSettings((s) => ({
      ...s,
      ...data,
      ...(('model' in data || 'provider' in data) && { effort: 'auto' as const }),
    }))
  }
  function pauseForLimit() {
    stopCommentary()
    setLimited(true)
    projects.cancelAnalysis()
    if (state.current.mode === 'live') pause()
    // Do not retry automatically or forward queued questions to a different model.
    jobs.current = []
    setQueued(0)
    setHistory((items) =>
      items.map((item) =>
        item.state === 'queued'
          ? { ...item, state: 'cancelled', error: 'Не надіслано через ліміт ChatGPT.' }
          : item,
      ),
    )
  }
  function fail(e: unknown) {
    if (e instanceof LoginRequired) {
      projects.cancelAnalysis()
      setLocked(true)
      stopAll()
      cancel(true)
      return
    }
    if (e instanceof DOMException && e.name === 'AbortError') return
    if (e instanceof PlanLimit) pauseForLimit()
    setError(e instanceof Error ? e.message : String(e))
  }
  async function refresh() {
    const next = await api<Status>('status')
    const prev = state.current.status
    const canLoad = !!next.client && next.accounts.some((a) => a.id === next.client && a.ready)
    if (next.outcome === 'ok' && next.client) {
      setAuthMessage(canLoad ? 'Вхід підтверджено. Завантажую моделі…' : 'Вхід підтверджено.')
      setError('')
      if (!localStorage.getItem('cm-welcome')) {
        setPanel('welcome')
        localStorage.setItem('cm-welcome', '1')
      }
    } else if (next.outcome) {
      setAuthMessage(next.outcome)
      setError(next.outcome)
    }
    if (JSON.stringify(next) !== JSON.stringify(prev)) setStatus(next)
    if (
      next.client !== prev.client ||
      next.catalogRevision !== prev.catalogRevision ||
      (next.outcome === 'ok' && canLoad && !state.current.settings.model)
    ) {
      const request = ++catalogRequest.current
      setLimited(false)
      chosen.current.plan = ''
      if (state.current.settings.provider === 'plan') {
        cancel(true)
        patch({ model: '' })
      }
      setModels([])
      loading(canLoad)
      if (canLoad) {
        const catalog = await api<typeof models>('models')
          .catch((e) => {
            setAuthMessage(e.message)
            throw e
          })
          .finally(() => {
            if (request === catalogRequest.current) loading(false)
          })
        if (request !== catalogRequest.current) return
        if (!catalog.length) throw new Error('Немає доступних моделей для цього облікового запису.')
        if (native.current) {
          // Only the public client ID. Credentials stay in the Windows vault.
          localStorage.setItem('and-last-client', next.client)
          renewLogin.current = false
        }
        setModels(catalog)
        setAuthMessage('Каталог отримано. Доступ до генерації перевіряється окремо.')
        if (state.current.settings.provider === 'plan') {
          patch({ model: catalog[0].id })
        }
      }
    }
  }
  useEffect(() => {
    let interval = 0,
      dead = false
    connect()
      .then((info) => {
        if (dead) return
        native.current = info.native
        enableVoice(!info.remote && !!info.voiceAvailable)
        setUser(info.user)
        setRemote(info.remote)
        setHardware(info.hardware)
        allowPlan(info.planEnabled)
        allowLogin(info.chatgptLogin ?? info.planEnabled)
        appName(info.githubApp)
        patch({ language: 'uk', provider: 'plan', model: '' })
        if (info.remote) return refresh()
        interval = window.setInterval(() => refresh().catch(fail), 3000)
        return refresh()
      })
      .catch(fail)
    const channel = new BroadcastChannel('and-auth')
    channel.onmessage = () => refresh().catch(fail)
    const cleanup = () => {
      stopCommentary()
      version.current++
      attemptId.current++
      clearTimeout(quiet.current)
      speechSocket.current?.stop()
      screen.current?.stop()
      mixer.current?.close()
      sources.current.input?.stop()
      sources.current.display?.stop()
      generation.current?.abort()
      probe.current?.abort()
      claudeKey.current = ''
    }
    window.addEventListener('pagehide', cleanup)
    return () => {
      channel.close()
      dead = true
      clearInterval(interval)
      cleanup()
      window.removeEventListener('pagehide', cleanup)
    }
  }, [])
  useEffect(() => {
    const { language, length, interval, speech } = settings
    if (hardware)
      localStorage.setItem('cm-pref' + user, JSON.stringify({ language, length, interval, speech }))
  }, [settings, user, hardware])
  useEffect(() => {
    if (mode !== 'live') return
    const id = setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => clearInterval(id)
  }, [mode])
  useEffect(() => {
    if (!error) return
    const id = setTimeout(() => setError(''), 9000)
    return () => clearTimeout(id)
  }, [error])
  async function login(client = '') {
    if (!hardware)
      return setError('Немає з’єднання з And. Перевірте, чи працює локальний сервер, та оновіть вкладку.')
    const tab = native.current ? null : window.open('about:blank', '_blank')
    if (!native.current && !tab) return setError('Дозвольте відкриття вкладки входу.')
    if (tab) tab.opener = null
    setAuthMessage('Очікую на підтвердження в браузері…')
    try {
      const result = await api<{ url?: string; opened?: boolean }>(
        'login?client=' + encodeURIComponent(client),
      )
      if (tab && result.url) tab.location.replace(result.url)
      await refresh()
    } catch (e) {
      tab?.close()
      setAuthMessage((e as Error).message)
      fail(e)
    }
  }
  function connectChatGPT() {
    if (remote || status.client || renewLogin.current) return login()
    const preferred = native.current ? localStorage.getItem('and-last-client') : null
    const saved =
      status.accounts.find((a) => a.ready && a.id === preferred) ?? status.accounts.findLast((a) => a.ready)
    return saved ? selectAccount(saved.id) : login()
  }
  async function selectAccount(id: string) {
    try {
      loading(true)
      setError('')
      await api('account?client=' + encodeURIComponent(id))
      await refresh()
    } catch (e) {
      if (e instanceof SavedAccountRejected && !remote) {
        renewLogin.current = true
        if (native.current) return await login()
      }
      fail(e)
    } finally {
      loading(false)
    }
  }
  async function logout() {
    projects.cancelAnalysis()
    cancel(true)
    setAuthMessage('')
    probe.current?.abort()
    setTesting('')
    try {
      if (!(await api('logout')))
        setError('Вихід з And виконано. Відкликання сесії не підтверджене. Перевірте налаштування ChatGPT.')
      const channel = new BroadcastChannel('and-auth')
      channel.postMessage('refresh')
      channel.close()
      await refresh()
    } catch (e) {
      fail(e)
    }
  }
  const ready = () => {
    const s = state.current.settings
    return (
      s.model.trim() &&
      (s.provider === 'plan'
        ? state.current.status.client
        : s.provider === 'claude'
          ? claudeKey.current.length > 0
          : s.key.trim() && (s.provider !== 'azure' || s.resource.trim()))
    )
  }
  async function test(config?: Settings) {
    if (!config && !ready()) return setError('Спершу підключіть акаунт і виберіть модель.')
    probe.current?.abort()
    const controller = new AbortController()
    probe.current = controller
    setTesting('Перевіряємо…')
    try {
      let result = ''
      await generate(
        config ?? requestSettings(),
        { test: true },
        controller.signal,
        (delta) => (result += delta),
      )
      if (!controller.signal.aborted)
        setTesting(
          (/\bblue\b/i.test(result) ? 'Текст і зображення перевірено · ' : 'Перевірте колір вручну · ') +
            result.slice(0, 120),
        )
    } catch (e) {
      if (!controller.signal.aborted) {
        setTesting('Тест не пройдено')
        fail(e)
      }
    }
  }
  function cancel(all = false) {
    if (all) {
      stopCommentary()
      jobs.current = []
      setQueued(0)
      setHistory((items) => items.filter((item) => item.state !== 'queued'))
    }
    generation.current?.abort()
  }
  async function runNext() {
    if (generation.current || !jobs.current.length) return
    const job = jobs.current.shift()!
    const id = job.id
    const controller = new AbortController()
    generation.current = controller
    setQueued(jobs.current.length)
    setActive(id)
    function edit(fn: (entry: Entry) => Entry) {
      setHistory((h) => h.map((item) => (item.id === id ? fn(item) : item)))
    }
    edit((item) => ({ ...item, state: 'writing' }))
    try {
      const previous = state.current.history
        .filter((x) => x.state === 'done')
        .slice(-10)
        .map(
          (x) =>
            (x.commentary
              ? 'Коментар And до екрана — '
              : x.spoken
                ? 'Репліка з конференції — '
                : 'Запит користувача — ') +
            x.question +
            (x.files?.length ? ' (' + x.files.map((f) => f.name).join(', ') + ')' : '') +
            '\nВідповідь — ' +
            x.answer,
        )
        .join('\n')
      const { context: source, blocked } = await job.evidence
      if (controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError')
      if (blocked && job.image)
        setError('Кадр приховано, бо у VS Code відкрито приватний або невідомий файл.')
      await generate(
        requestSettings(),
        {
          question: job.question,
          ...(job.spoken && { spoken: true }),
          ...(job.attachments.length && {
            attachments: job.attachments.map(({ name, text, image }) => ({ name, text, image })),
          }),
          context: source,
          image: blocked ? '' : job.image,
          history: previous.slice(-10000),
        },
        controller.signal,
        (delta) => edit((item) => ({ ...item, answer: item.answer + delta })),
      )
      if (state.current.settings.provider === 'plan') setLimited(false)
      edit((item) => ({ ...item, state: 'done', references: citations(item.answer, source) }))
    } catch (e) {
      const aborted = controller.signal.aborted
      if (e instanceof LoginRequired) fail(e)
      const planLimit = !aborted && e instanceof PlanLimit
      if (planLimit) pauseForLimit()
      edit((item) => ({
        ...item,
        planLimit,
        state: aborted ? 'cancelled' : 'error',
        error: aborted ? 'Відповідь зупинено' : (e as Error).message,
      }))
    } finally {
      if (generation.current === controller) {
        generation.current = null
        window.setTimeout(runNext, 30)
      }
    }
  }
  function newTurn(spoken: boolean, question = '', files?: Attachment[]) {
    const id = ++sequence.current
    const entry: Entry = {
      id,
      time: now(),
      spoken,
      files: files?.map(({ name, thumb }) => ({ name, thumb })),
      question,
      answer: '',
      state: spoken ? 'listening' : 'queued',
    }
    setHistory((items) => [...items, entry])
    return id
  }
  function ask(value?: string, voiceId?: number, attachments: Attachment[] = []) {
    const s = state.current
    const q = (value ?? s.draft).trim() || (attachments.length ? 'Поясни вміст вкладення.' : '')
    const problem = !ready()
      ? 'Для відповіді підключіть ШІ-асистента.'
      : !q || jobs.current.length >= 12
        ? 'Перевірте запитання або дочекайтеся звільнення черги.'
        : ''
    if (voiceId !== undefined) {
      setHistory((items) =>
        items.map((item) =>
          item.id === voiceId
            ? { ...item, question: q, state: problem ? 'error' : 'queued', error: problem }
            : item,
        ),
      )
    }
    if (problem) {
      if (voiceId === undefined) {
        if (!ready()) setPanel('settings')
        setError(problem)
      }
      return false
    }
    // User questions take precedence. Only a pending automatic caption can be dropped.
    commentRequest.current?.abort()
    setActive(undefined)
    jobs.current.push({
      id: voiceId ?? newTurn(false, q, attachments),
      attachments,
      spoken: voiceId !== undefined,
      question: q.slice(0, 4000),
      evidence: (s.status.pairing
        ? api<Partial<Selection>>('selection').catch(() => ({ blocked: true }))
        : Promise.resolve(s.status.editor)
      ).then((editor) => ({
        context: context(
          s.project,
          q,
          editor,
          s.history.filter((h) => !h.commentary && h.state === 'done').at(-1)?.question,
        ),
        blocked: !!editor.blocked,
      })),
      image:
        state.current.mode === 'paused' || attachments.some((a) => a.image)
          ? ''
          : screen.current?.frame() || '',
    })
    if (voiceId === undefined) {
      setPage('session')
      setDraft('')
    }
    setQueued(jobs.current.length)
    void runNext()
    return true
  }
  function stopCommentary() {
    clearInterval(commentTimer.current)
    commentTimer.current = undefined
    commentRequest.current?.abort()
    commentRequest.current = null
    setCommenting(false)
    setDescribing(false)
  }

  function toggleCommentary() {
    if (commentTimer.current !== undefined) return stopCommentary()
    const display = screen.current
    if (!display || !ready() || planLimited || state.current.mode === 'paused') return
    if (
      state.current.settings.provider !== 'plan' &&
      !window.confirm(
        'And надсилатиме знімки після змін екрана. Кожен коментар витрачає API-кредити. Увімкнути?',
      )
    )
      return
    const shouldDescribe = screenChanges()
    const recent: string[] = []
    const tick = async () => {
      const s = state.current
      if (display !== screen.current || s.mode === 'paused' || !ready()) return stopCommentary()
      if (
        generation.current ||
        jobs.current.length ||
        voice.current ||
        commentRequest.current ||
        reading.current?.()
      )
        return
      const controller = new AbortController()
      try {
        const pixels = display.sample()
        if (!pixels || !shouldDescribe(pixels, performance.now())) return
        commentRequest.current = controller
        setDescribing(true)
        const frame = display.frame()
        if (!frame) return
        const editor = s.status.pairing ? await api<Partial<Selection>>('selection') : s.status.editor
        if (controller.signal.aborted || voice.current) return
        if (editor.blocked)
          throw Error('Коментування зупинено. У VS Code відкрито приватний або невідомий файл.')
        // Keep the protocol marker and repeated descriptions out of both chat and TTS.
        let answer = ''
        await generate(
          requestSettings(),
          {
            commentary: true,
            question: recent.length ? 'Що змінилося на екрані?' : 'Що зараз відбувається на екрані?',
            image: frame,
            history: recent.join('\n'),
            context: [s.project?.name, s.project?.knowledge?.overview?.slice(0, 1500), editor.path]
              .filter(Boolean)
              .join('\n'),
          },
          controller.signal,
          (delta) => {
            answer += delta
          },
        )
        if (controller.signal.aborted || voice.current || !usefulComment(answer, recent)) return
        answer = answer.trim()
        recent.push(answer)
        if (recent.length > 3) recent.shift()
        const item: Entry = {
          id: ++sequence.current,
          time: now(),
          commentary: true,
          question: '',
          answer,
          spoken: false,
          state: 'done',
        }
        setHistory((items) => [...items, item])
      } catch (e) {
        if (!controller.signal.aborted) {
          stopCommentary()
          fail(e)
        }
      } finally {
        if (commentRequest.current === controller) {
          commentRequest.current = null
          setDescribing(false)
        }
      }
    }
    setCommenting(true)
    commentTimer.current = window.setInterval(tick, 1000)
    void tick()
  }
  function stopScreen() {
    version.current++
    setPending((value) => (value === 'screen' || value === 'obs' ? '' : value))
    setObsPermission(false)
    setObsIssue('')
    stopCommentary()
    if (sources.current.display?.shared) stopSource('display')
    screen.current?.stop()
    screen.current = null
    setScreenSurface(undefined)
    setPreview('')
    jobs.current.forEach((j) => (j.image = ''))
    setPanel((p) => (p === 'preview' ? '' : p))
  }
  function discardSpeech() {
    const turn = voice.current
    voice.current = null
    if (turn) setHistory((items) => items.filter((item) => item.id !== turn.id))
  }
  function stopListening() {
    mixer.current?.stream()
    speechSocket.current?.stop()
    speechSocket.current = null
    discardSpeech()
    setSpeech('')
  }
  function stopSource(channel: Channel) {
    const item = sources.current[channel]
    if (!item) return
    delete sources.current[channel]
    item.stop()
    setLabels((old) => ({ ...old, [channel]: '' }))
    if (channel === 'display') setAudioPreview('')
    setAudioIssue('')
    if (sources.current.input || sources.current.display) {
      mixer.current?.set(channel)
      setLevels(([a, b]) => (channel === 'input' ? [0, b] : [a, 0]))
    } else {
      mixer.current?.close()
      mixer.current = null
      stopListening()
      clearTimeout(quiet.current)
      setSignal(false)
      setLevels([0, 0])
    }
  }
  function stopAudio() {
    attemptId.current++
    setPending((value) => (value === 'audio' || value === 'display' ? '' : value))
    stopSource('input')
    stopSource('display')
    setAudioIssue('')
  }
  function stopAll() {
    version.current++
    setPending('')
    stopScreen()
    stopAudio()
  }
  function heard(data: Speech) {
    if (!speechSocket.current || state.current.mode !== 'live') return
    if (data.device)
      setSpeech(data.device.toUpperCase() + (data.language ? ' · ' + data.language.toUpperCase() : ''))
    if (data.stage !== 'recognizing' && data.text === undefined) return
    // Keep the same chat row from the first voice activity through the streamed answer.
    const turn = (voice.current ??= { id: newTurn(true), prefix: '' })
    if (data.text === undefined) return
    const text = (turn.prefix + ' ' + data.text).trim()
    if (data.partial) {
      // Recognition revises the full current segment. Only long, forced splits are additive.
      if (data.committed) turn.prefix = text
      setHistory((items) => items.map((item) => (item.id === turn.id ? { ...item, question: text } : item)))
      return
    }
    if (!meaningful(text, state.current.settings.speech)) return discardSpeech()
    voice.current = null
    // The server has already waited for a pause. Never send a draft to the assistant.
    ask(text, turn.id)
  }
  async function startScreen(source: 'screen' | 'obs' | 'obs-permission' = 'screen') {
    const obs = source !== 'screen'
    const attempt = version.current
    setObsPermission(false)
    setObsIssue('')
    setPending(obs ? 'obs' : 'screen')
    try {
      const item: Screen = await screenSource(
        () => state.current.settings.interval,
        (img) => {
          if (version.current === attempt) setPreview(img)
        },
        (stream) => {
          if (screen.current?.stream !== stream) return
          stopScreen()
          if (obs) setObsIssue('Передавання відео OBS завершено.')
        },
        !sources.current.display || sources.current.display.shared,
        source,
      )
      if (attempt !== version.current || !item.stream.active) return item.stop()
      const track = item.stream.getAudioTracks()[0]
      stopCommentary()
      setScreenSurface(obs ? 'obs' : displaySurface(item.stream.getVideoTracks()[0]))
      screen.current?.stop()
      screen.current = item
      if (track && (!sources.current.display || sources.current.display.shared)) {
        await startAudio(true, '', item.stream)
      } else {
        track?.stop()
        if (sources.current.display?.shared) stopSource('display')
      }
    } catch (e) {
      if (attempt !== version.current) return
      if (e instanceof CameraPermissionNeeded) setObsPermission(true)
      else if (obs) setObsIssue(obsProblem(e))
      else if ((e as Error).name !== 'NotAllowedError') fail(e)
    } finally {
      if (version.current === attempt) setPending('')
    }
  }
  function audioEnded(message: string) {
    stopAudio()
    setAudioIssue(message)
  }
  function sample(values: Levels) {
    setLevels(values)
    if (Math.max(...values) > 0.01) {
      setSignal(true)
      clearTimeout(quiet.current)
      quiet.current = window.setTimeout(() => setSignal(false), 1300)
    }
  }
  async function startAudio(displayAudio = false, device = 'default', shared?: MediaStream) {
    const channel: Channel = displayAudio ? 'display' : 'input'
    const attempt = ++attemptId.current
    setPanel('')
    setAudioIssue('')
    setPending(displayAudio ? 'display' : 'audio')
    let item: Audio | undefined
    try {
      item = await soundSource(
        { ...state.current.settings, displayAudio, device },
        (message) => {
          if (item && sources.current[channel] === item) {
            stopSource(channel)
            setAudioIssue(message)
          }
        },
        shared,
      )
      if (attempt !== attemptId.current) return item.stop()
      const bus = mixer.current ?? (await createMixer(sample, audioEnded))
      if (attempt !== attemptId.current || item.track.readyState !== 'live') {
        if (mixer.current !== bus) bus.close()
        return item.stop()
      }
      mixer.current = bus
      bus.set(channel, item.track)
      sources.current[channel]?.stop()
      sources.current[channel] = item
      if (displayAudio) {
        setAudioPreview('')
        item.preview(setAudioPreview)
      }
      patch(displayAudio ? { displayAudio } : { displayAudio, device })
      const label = item.label || (displayAudio ? 'Системний звук' : 'Мікрофон')
      setLabels((old) => ({ ...old, [channel]: label }))
    } catch (e) {
      item?.stop()
      if (attempt === attemptId.current) {
        if (!sources.current.display && !sources.current.input) {
          mixer.current?.close()
          mixer.current = null
        }
        if (sources.current.display?.shared && sources.current.display.track.readyState === 'ended')
          stopSource('display')
        const hint =
          displayAudio &&
          (e instanceof MissingDisplayAudio ||
            ['AbortError', 'NotAllowedError'].includes((e as Error).name))
        setAudioIssue(audioProblem(e, displayAudio), hint)
      }
    } finally {
      if (attempt === attemptId.current) setPending('')
    }
  }
  const connected = !!ready() && !locked
  const listening = mode === 'live' && connected && !!mic
  useEffect(() => {
    if (mode === 'live' && !connected) pause()
    if (!listening) return
    // Switching devices keeps the same socket. Connecting the first one can happen after start.
    try {
      speechSocket.current = recognition(settings.speech, heard, audioEnded)
      mixer.current?.stream(speechSocket.current.send)
    } catch {
      audioEnded('Не вдалося почати розпізнавання. Виберіть джерело звуку ще раз.')
      return
    }
    return stopListening
  }, [mode, connected, listening, settings.speech])
  function start() {
    if (!connected) return setError('Спершу підключіть ШІ-асистента й виберіть модель.')
    setMode('live')
  }
  function pause() {
    if (state.current.mode === 'paused') return start()
    stopCommentary()
    setMode('paused')
    stopListening()
    jobs.current.forEach((j) => (j.image = ''))
  }
  function end() {
    resetVoice((n) => n + 1)
    stopAll()
    cancel(true)
    setMode('idle')
    setSeconds(0)
    setPanel('')
    setHistory([])
    setActive(undefined)
    setDraft('')
    setPage('session')
    if (status.pairing) void api('pair').then(refresh).catch(fail)
  }
  return {
    locked,
    planEnabled,
    planLimited,
    voiceAvailable,
    voiceSession,
    chatgptLogin,
    githubApp,
    start,
    user,
    authMessage,
    settings,
    patch,
    panel,
    setPanel,
    page,
    setPage,
    remote,
    hardware,
    status,
    claude,
    connected,
    listening,
    switchProvider,
    connectClaude,
    logoutClaude,
    models: activeModels,
    efforts,
    modelLoading,
    error,
    setError,
    mode,
    setMode,
    seconds,
    draft,
    setDraft,
    history,
    queued,
    recognizing: history.some((item) => item.state === 'listening'),
    generating: !!writing?.answer,
    levels,
    labels,
    ...projects,
    reading,
    commenting,
    describing,
    toggleCommentary,
    preview,
    screenSurface,
    obsIssue,
    obsPermission,
    dismissObsPermission: () => setObsPermission(false),
    audioSurface: sources.current.display?.surface,
    audioPreview: sources.current.display?.shared ? preview : audioPreview,
    audioIssue: audioIssue.message,
    audioHint: audioIssue.hint,
    setAudioIssue,
    signal,
    level,
    mic,
    speech,
    pending,
    setActive,
    current,
    busy,
    account,
    label,
    refresh,
    fail,
    login,
    selectAccount,
    connectChatGPT,
    logout,
    test,
    testing,
    setTesting,
    cancel,
    ask,
    stopScreen,
    stopAudio,
    stopSource,
    stopAll,
    startScreen,
    startAudio,
    pause,
    end,
  }
}
export type Live = ReturnType<typeof useLive>
