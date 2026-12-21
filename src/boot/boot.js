// The boot page shows progress while the DSH Host starts, and the failure with its cause when it
// does not work out.
const status = document.getElementById('status')
const bar = document.getElementById('bar')
const errorBox = document.getElementById('error')
const errorText = document.getElementById('error-text')

function showProgress(text) {
  errorBox.hidden = true
  bar.classList.remove('stopped')
  status.textContent = text
}

function showError(message) {
  bar.classList.add('stopped')
  status.textContent = 'DSH 没有启动起来'
  errorText.textContent = message
  errorBox.hidden = false
}

window.linkbot.onStatus((payload) => {
  if (payload.error !== undefined) showError(payload.error)
  else showProgress(payload.text)
})

document.getElementById('retry').addEventListener('click', () => {
  showProgress('正在重新启动…')
  window.linkbot.retry().catch((error) => { showError(String(error)) })
})
document.getElementById('logs').addEventListener('click', () => { window.linkbot.openPath('logs') })
document.getElementById('data').addEventListener('click', () => { window.linkbot.openPath('data') })
