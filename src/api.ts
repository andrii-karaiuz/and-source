export type Hardware = { cpu: number; gpu: boolean; device?: string; model: string }
export type Account = { id: string; label: string; ready: boolean; plan?: string }
export type Selection = { project: string; path: string; start: number; end: number; blocked?: boolean }
export type Status = {
  github?: string
  githubError?: string
  githubInstalling?: boolean
  accounts: Account[]
  client: string
  catalogRevision?: number
  waiting?: boolean
  waitingFor?: string
  outcome: string
  editor: Partial<Selection>
  pairing: string
}
export type Provider = 'plan' | 'claude' | 'openai' | 'azure'
export const effortLabels = {
  auto: 'Автоматично',
  none: 'Без міркування',
  minimal: 'Мінімальна',
  low: 'Легка',
  medium: 'Середня',
  high: 'Висока',
  xhigh: 'Дуже висока',
  max: 'Максимальна',
}
export type Effort = keyof typeof effortLabels
export type Model = { id: string; label: string; efforts?: Exclude<Effort, 'auto'>[] }
export type Settings = {
  provider: Provider
  model: string
  effort: Effort
  key: string
  resource: string
  language: string
  length: string
  interval: number
  speech: string
  monitor: boolean
  displayAudio?: boolean
  device: string
}
let token = ''
export class LoginRequired extends Error {}
export class SavedAccountRejected extends Error {}
export class RateLimited extends Error {}
export class PlanLimit extends Error {
  constructor(message: string, resetAt?: number) {
    const reset =
      typeof resetAt === 'number' && resetAt * 1000 > Date.now() && resetAt < 1e10
        ? new Date(resetAt * 1000).toLocaleString('uk-UA', { dateStyle: 'medium', timeStyle: 'short' })
        : ''
    super(reset ? message + ' Ліміт поновиться ' + reset + '.' : message)
  }
}
export function post(path: string, data: unknown, signal?: AbortSignal) {
  return fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cm': '1', 'x-session': token },
    body: JSON.stringify(data),
    signal,
  })
    .catch((e) => {
      if (e.name === 'AbortError') throw e
      throw new Error(
        location.hostname === '127.0.0.1'
          ? 'Втрачено зв’язок із локальним And. Перевірте консоль та порт ' +
              location.port +
              ' і повторіть дію.'
          : 'Сервер And недоступний. Перевірте мережу та HTTPS для ' + location.host + '.',
      )
    })
    .then(async (response) => {
      if (response.status === 401) throw new LoginRequired('Сесію завершено. Оновіть сторінку.')
      if (response.status === 400 && path.startsWith('account?client=')) {
        // The desktop server wraps upstream OAuth errors in HTTP 400, including outages.
        const { detail } = await response.json().catch(() => ({}))
        const upstream = /HTTP (\d{3})/.exec(detail || '')?.[1]
        if (upstream && !['400', '401', '403'].includes(upstream)) throw new Error(detail)
        throw new SavedAccountRejected('Збережений вхід ChatGPT більше не діє. Увійдіть знову.')
      }
      if (path === 'answer' && response.status === 413)
        throw new Error('Запит завеликий. Зменште зображення або надішліть документи окремо.')
      if (path === 'github' && response.status === 429)
        throw new RateLimited('Забагато запитів. Повторіть через хвилину.')
      if (!response.ok)
        throw new Error(
          (await response.json().catch(() => ({}))).detail || 'Сервер And · HTTP ' + response.status,
        )
      return response
    })
}
export async function api<T>(path: string, data: unknown = {}): Promise<T> {
  return (await post(path, data)).json()
}
export async function connect() {
  const confirmation = /^#and-return=([0-9a-f]{24})$/.exec(location.hash)
  if (confirmation) history.replaceState(null, '', location.pathname + location.search)
  const res = await api<{
    locked?: boolean
    token: string
    remote: boolean
    native: boolean
    voiceAvailable?: boolean
    planEnabled: boolean
    chatgptLogin?: boolean
    githubApp: string
    user: string
    hardware: Hardware
  }>('connect', confirmation ? { return_id: confirmation[1] } : {})
  if (res.locked) throw new LoginRequired()
  token = res.token
  return res
}
export function audioLogin(language: string) {
  return JSON.stringify({ token, language, live: true })
}

export async function generate(
  config: Settings,
  data: object,
  signal: AbortSignal,
  write: (delta: string) => void,
) {
  const { provider, key, resource, model, language, length } = config
  const response = await post(
    'answer',
    {
      provider,
      key: provider === 'plan' ? '' : key,
      resource,
      model,
      language,
      length,
      ...(provider === 'plan' && { effort: config.effort }),
      ...data,
    },
    signal,
  )
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) throw new Error('Відповідь перервана')
    pending += value
    const lines = pending.split('\n')
    pending = lines.pop()!
    for (const line of lines) {
      if (!line.trim()) continue
      const event = JSON.parse(line)
      if (provider === 'plan' && event.code === 'subscription_sharing_usage_limit_exceeded')
        throw new PlanLimit(event.error, event.reset_at)
      if (event.error) throw new Error(event.error)
      if (event.delta) write(event.delta)
      if (event.done) return
    }
  }
}
