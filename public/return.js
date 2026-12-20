const installed = location.search === '?installed'
const ok = location.search === '?ok'
const link = ok && /^#and-return=[0-9a-f]{24}$/.test(location.hash)
if (link) {
  document.querySelector('a').href = '/' + location.hash
  document.querySelector('p').textContent =
    'Поверніться до And або відкрийте новий чат із цим акаунтом у цій вкладці.'
}
history.replaceState(null, '', '/signed-in.html')
document.querySelector('h1').textContent = ok ? 'Вхід підтверджено' : 'Вхід не завершено'
if (installed) {
  document.querySelector('h1').textContent = 'Поверніться до And'
  document.querySelector('p').textContent =
    'And перевірить, які репозиторії доступні у вашому акаунті GitHub.'
}
if ('BroadcastChannel' in window) {
  const channel = new BroadcastChannel('and-auth')
  channel.postMessage('refresh')
  channel.close()
}
if ((ok || installed) && !link) setTimeout(() => window.close(), 1200)
