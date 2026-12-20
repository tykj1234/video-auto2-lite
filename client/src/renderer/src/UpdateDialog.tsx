// 启动更新弹窗：主进程启动后自动检查并下载，有新版本时提示安装，可「本次忽略」。
import { useEffect, useState } from 'react'
import type { UpdateStatus } from '../../shared/types'

function formatSize(bytes: number): string {
  const n = Number(bytes || 0)
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

export function UpdateDialog() {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [currentVersion, setCurrentVersion] = useState('')
  const [ignoredVersion, setIgnoredVersion] = useState('')

  useEffect(() => {
    let alive = true
    window.video2.app.version().then((next) => { if (alive) setCurrentVersion(next) }).catch(() => undefined)
    window.video2.updater.status()
      .then((next) => {
        if (alive) setStatus(next)
      })
      .catch(() => undefined)
    const off = window.video2.updater.onStatus((next) => {
      if (alive) setStatus(next)
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])

  const updateVersion = status?.version || ''
  if (!status?.available || !updateVersion || updateVersion === ignoredVersion) return null

  const progress = status.progress
  return (
    <div className="update-mask">
      <div className="update-dialog" role="dialog" aria-modal="true" aria-label="应用更新">
        <div className="update-head">
          <span className="update-badge">发现新版本</span>
          <h3>v{updateVersion}</h3>
          <p>当前版本 v{currentVersion || '…'}，覆盖安装不会丢失本地数据</p>
        </div>
        {status.releaseNotes && (
          <div className="update-notes">{status.releaseNotes}</div>
        )}
        {status.downloading && progress && (
          <div className="update-progress">
            <div className="update-progress-meta">
              <span>{progress.percent.toFixed(0)}%</span>
              <span>
                {formatSize(progress.transferred)} / {formatSize(progress.total)}
                {progress.bytesPerSecond > 0 ? ` · ${formatSize(progress.bytesPerSecond)}/s` : ''}
              </span>
            </div>
            <div className="update-progress-bar">
              <span style={{ width: `${Math.max(2, progress.percent)}%` }} />
            </div>
          </div>
        )}
        <p className={`update-state${status.error ? ' is-error' : ''}`}>
          {status.error
            ? status.error
            : status.installing
              ? '正在准备安装，完成后应用会自动重启…'
              : status.downloaded
                ? '安装包已下载完成，点击「安装更新」即可覆盖安装。'
                : status.downloading
                  ? '正在自动下载更新安装包，请稍候…'
                  : '准备下载更新安装包…'}
        </p>
        <div className="update-actions">
          {status.downloaded ? (
            <button
              className="primary"
              disabled={Boolean(status.installing)}
              onClick={() => void window.video2.updater.install()}
            >
              {status.installing ? '正在安装…' : '安装更新'}
            </button>
          ) : status.downloading ? (
            <button className="primary is-busy" disabled>
              下载中{progress ? ` ${progress.percent.toFixed(0)}%` : '…'}
            </button>
          ) : (
            <button className="primary" onClick={() => void window.video2.updater.download()}>
              {status.error ? '重试下载' : '立即更新'}
            </button>
          )}
          {!status.installing && (
            <button className="secondary" onClick={() => setIgnoredVersion(updateVersion)}>
              本次忽略
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
