import React from 'react'
import ReactDOM from 'react-dom/client'
import DesktopShell from './DesktopShell'
import './styles.css'

window.addEventListener('error', (event) => {
  const detail = event.error instanceof Error ? event.error.stack || event.error.message : event.message
  void window.video2.app.log('error', 'renderer', `${event.filename}:${event.lineno} ${detail}`).catch(() => undefined)
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason instanceof Error ? event.reason.stack || event.reason.message : String(event.reason)
  void window.video2.app.log('error', 'renderer', `unhandledRejection ${reason}`).catch(() => undefined)
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DesktopShell />
  </React.StrictMode>,
)
