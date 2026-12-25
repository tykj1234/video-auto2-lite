// 关于与更新页（两端共用）：版本信息与更新。
import { useEffect, useState } from 'react'
import type { UpdateDownloadLink, UpdateStatus } from '../../../shared/types'
import { copyPlainText, isMobileClient, errorText } from './common'
import qrDesktop from '../assets/qr-desktop.webp'
import qrAndroid from '../assets/qr-android.webp'

function updateErrorText(message: string) {
  if (/ERR_CONNECTION|ERR_INTERNET|ERR_NAME_NOT_RESOLVED|ETIMEDOUT|timeout|socket/i.test(message)) {
    return '连接更新服务器失败，请稍后重试或使用网盘手动下载。'
  }
  return message
}


function formatBytes(value: number) {
  const bytes = Number(value) || 0
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let size = bytes / 1024
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size.toFixed(size >= 100 ? 0 : 1)} ${units[index]}`
}


export function AboutPage() {
  const [version, setVersion] = useState('')
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [downloadLinks, setDownloadLinks] = useState<UpdateDownloadLink[]>([])
  const [linksLoading, setLinksLoading] = useState(false)
  const [manualUrl, setManualUrl] = useState('')
  const [sourceMessage, setSourceMessage] = useState('')
  const [copiedUrl, setCopiedUrl] = useState('')
  const isMobileApp = isMobileClient()

  useEffect(() => {
    window.video2.app.version().then(setVersion)
    window.video2.updater.status().then(setStatus)
    window.video2.app.getManualDownloadUrl()
      .then(setManualUrl)
      .catch(() => undefined)
    void loadDownloadLinks()
    return window.video2.updater.onStatus(setStatus)
  }, [])

  async function loadDownloadLinks() {
    setLinksLoading(true)
    try {
      setDownloadLinks(await window.video2.app.getUpdateDownloadLinks())
    } catch (error) {
      setSourceMessage(errorText(error))
    } finally {
      setLinksLoading(false)
    }
  }

  async function openDownload(url: string) {
    try {
      await window.video2.app.openExternal(url)
    } catch (error) {
      setSourceMessage(errorText(error))
    }
  }

  async function copyDownloadUrl(url: string) {
    const ok = await copyPlainText(url)
    if (!ok) {
      setSourceMessage('复制失败，请手动选中网址复制')
      return
    }
    setCopiedUrl(url)
    window.setTimeout(() => {
      setCopiedUrl((current) => (current === url ? '' : current))
    }, 2000)
  }

  return (
    <section className="page narrow">
      <div className="page-head">
        <div>
          <h1>关于与更新</h1>
          <p>{isMobileApp ? '启动后自动检查更新，下载完成后调起系统安装器覆盖安装。' : '启动后自动检查并下载更新，下载完成后确认安装重启。'}</p>
        </div>
      </div>
      {isMobileApp ? (
        <div className="card form-card">
          <div className="about-row"><span>当前版本</span><strong>v{version || '…'}</strong></div>
          <div className="about-row"><span>最新版本</span><strong>{status?.version || '—'}</strong></div>
          {!status?.error && (
            <div className="path-hint" style={{ marginTop: 8 }}>
              {status?.installing
                ? '正在调起系统安装器…'
                : status?.downloaded
                  ? `v${status.version} 已下载，点击“安装更新”即可覆盖安装`
                  : status?.downloading
                    ? `正在下载 v${status.version || ''}${status.progress ? ` ${status.progress.percent.toFixed(0)}%` : ''}…`
                    : status?.checking
                      ? '正在检查更新…'
                      : status?.available
                        ? `发现新版本 v${status.version}，准备下载…`
                        : status?.version
                          ? `当前已是最新版本 v${status.version}`
                          : '尚未检查更新'}
            </div>
          )}
          {status?.progress && (
            <div className="progress-block">
              <div className="progress-meta">
                <span>
                  {formatBytes(status.progress.transferred)} / {formatBytes(status.progress.total)}
                </span>
                <span>{formatBytes(status.progress.bytesPerSecond)}/s</span>
              </div>
              <div className="progress">
                <div style={{ width: `${status.progress.percent}%` }} />
              </div>
            </div>
          )}
          {status?.available && status?.releaseNotes && (
            <div className="path-hint" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>
              {status.releaseNotes}
            </div>
          )}
          {status?.error && <div className="error">{updateErrorText(status.error)}</div>}
          <div className="actions">
            <button
              className="secondary"
              onClick={() => window.video2.updater.check()}
              disabled={status?.checking || status?.downloading || status?.installing}
            >
              {status?.checking ? '检查中…' : '检查更新'}
            </button>
            {status?.available && !status.downloaded && !status.downloading && (
              <button
                className="primary"
                onClick={() => window.video2.updater.download()}
                disabled={status?.checking}
              >
                下载更新
              </button>
            )}
            {status?.downloaded && (
              <button
                className="primary"
                onClick={() => window.video2.updater.install()}
                disabled={status?.installing}
              >
                {status?.installing ? '正在安装…' : '安装更新'}
              </button>
            )}
            <button className="secondary" onClick={() => window.video2.app.openReleases()}>打开发布页</button>
            {manualUrl && <button className="secondary" onClick={() => openDownload(manualUrl)}>国内镜像下载</button>}
          </div>
          {manualUrl && (
            <div className="download-url-row">
              <span>下载地址</span>
              <code>{manualUrl}</code>
              <button type="button" className="link-button" onClick={() => void copyDownloadUrl(manualUrl)}>
                {copiedUrl === manualUrl ? '已复制' : '复制网址'}
              </button>
            </div>
          )}
          <div className="notice">
            安卓版独立运行：供应商 Key、任务与素材都保存在本机。更新通过发布仓库的最新版本清单（latest-android.yml）检查，下载后调起系统安装器覆盖安装，本地数据不会丢失。
          </div>
        </div>
      ) : (
      <>
      <div className="card form-card">
        <div className="about-row"><span>当前版本</span><strong>v{version || '…'}</strong></div>
        <div className="about-row"><span>最新版本</span><strong>{status?.version || '—'}</strong></div>
        {status?.enabled !== false && !status?.error && (
          <div className="path-hint" style={{ marginTop: 8 }}>
            {status?.installing
              ? status.installStage === 'installing'
                ? '正在静默安装，客户端即将重启…'
                : '正在准备安装：备份当前版本，可能需要约 1 分钟…'
              : status?.downloaded
              ? `v${status.version} 已下载，可以安装并重启`
              : status?.downloading
                ? `正在下载 v${status.version || ''}${
                    status.progress ? ` ${status.progress.percent.toFixed(0)}%` : ''
                  }…`
                : status?.checking
                  ? '正在检查更新…'
                  : status?.available
                    ? `发现新版本 v${status.version}，准备下载…`
                    : status?.version
                      ? `当前已是最新版本 v${status.version}`
                      : '尚未检查更新'}
          </div>
        )}
        {status?.enabled === false && (
          <div className="notice">开发模式不执行更新检查。自动更新只对打包安装版生效。</div>
        )}
        {status?.progress && (
          <div className="progress-block">
            <div className="progress-meta">
              <span>
                {formatBytes(status.progress.transferred)} / {formatBytes(status.progress.total)}
              </span>
              <span>{formatBytes(status.progress.bytesPerSecond)}/s</span>
            </div>
            <div className="progress">
              <div style={{ width: `${status.progress.percent}%` }} />
            </div>
          </div>
        )}
        {status?.installing && (
          <>
            <div className="notice">
              {status.installStage === 'installing'
                ? '正在静默安装，客户端会短暂关闭并自动重启，请不要重复点击。'
                : '正在准备回滚备份（可能需要约 1 分钟），完成后会自动静默安装并重启。'}
            </div>
            <div className="progress installing"><div /></div>
          </>
        )}
        {status?.error && <div className="error">{updateErrorText(status.error)}</div>}
        <div className="actions">
          <button
            className="secondary"
            onClick={() => window.video2.updater.check()}
            disabled={status?.enabled === false || status?.checking || status?.downloading || status?.installing}
          >
            {status?.checking ? '检查中…' : '检查更新'}
          </button>
          {status?.available && !status.downloaded && (
            <button
              className="primary"
              onClick={() => window.video2.updater.download()}
              disabled={status.downloading || status.checking}
            >
              {status.downloading ? '下载中…' : '下载更新'}
            </button>
          )}
          {status?.downloaded && (
            <button
              className="primary"
              onClick={() => window.video2.updater.install()}
              disabled={status.installing}
            >
              {status.installing ? '正在安装…' : '安装并重启'}
            </button>
          )}
          <button className="secondary" onClick={() => window.video2.app.openReleases()}>历史版本 / 手动回退</button>
        </div>
        <div className="notice">
          更新前会备份旧版；新版本启动失败会自动回装。也可从历史版本手动下载覆盖安装。
        </div>
      </div>

      <div className="card form-card">
        <div className="section-title">
          <strong>下载源</strong>
          <span>自动更新失败时，逐个尝试</span>
        </div>
        {linksLoading && <div className="path-hint">正在检测下载源…</div>}
        <div className="source-list">
          {downloadLinks.map((link) => {
            const mirrorIndex = downloadLinks
              .filter((item) => !item.builtIn)
              .findIndex((item) => item.source === link.source) + 1
            const sourceUrl = link.reachable ? link.downloadUrl : link.openUrl
            return (
              <div className="source-row" key={link.source}>
                <div className="source-info">
                  <strong>{link.builtIn ? 'GitHub 官方源' : `镜像源 ${mirrorIndex}`}</strong>
                  <small className="source-url">{sourceUrl}</small>
                  <button
                    type="button"
                    className="link-button source-copy"
                    onClick={() => void copyDownloadUrl(sourceUrl)}
                  >
                    {copiedUrl === sourceUrl ? '已复制' : '复制网址'}
                  </button>
                </div>
                <span className={link.reachable ? 'source-badge ready' : 'source-badge'}>
                  {link.reachable ? `v${link.version}` : '连接失败'}
                </span>
                <button
                  className="secondary"
                  onClick={() => openDownload(link.reachable ? link.downloadUrl : link.openUrl)}
                >
                  {link.reachable ? '下载' : '打开'}
                </button>
              </div>
            )
          })}
          {manualUrl && (
            <div className="source-row">
              <div className="source-info">
                <strong>网盘手动下载</strong>
                <small className="source-url">{manualUrl}</small>
                <button
                  type="button"
                  className="link-button source-copy"
                  onClick={() => void copyDownloadUrl(manualUrl)}
                >
                  {copiedUrl === manualUrl ? '已复制' : '复制网址'}
                </button>
              </div>
              <span className="source-badge manual">手动</span>
              <button className="secondary" onClick={() => openDownload(manualUrl)}>打开</button>
            </div>
          )}
        </div>
        <div className="source-foot">
          <button className="link-button" onClick={() => loadDownloadLinks()} disabled={linksLoading}>
            刷新下载源
          </button>
          <span>下载会打开浏览器；一个源不行就点下一个。网盘需手动下载安装包。</span>
        </div>
        {sourceMessage && <div className="message">{sourceMessage}</div>}
      </div>
      </>
      )}

      {/* 下载二维码：电脑版固定入口、安卓版发行版下载页，两个都是长期地址不用换图 */}
      <div className="card form-card qr-download-card">
        <div className="section-title">
          <strong>扫码下载</strong>
          <span>微信或浏览器扫码，也可截图发给朋友</span>
        </div>
        <div className="qr-download-grid">
          <div className="qr-download-item">
            <img src={qrDesktop} alt="电脑版下载二维码" loading="lazy" />
            <strong>电脑版（Windows）</strong>
            <small>扫码打开下载页，选择 Windows 安装包（在电脑上下载安装）</small>
          </div>
          <div className="qr-download-item">
            <img src={qrAndroid} alt="手机版下载二维码" loading="lazy" />
            <strong>手机版（安卓）</strong>
            <small>扫码打开下载页，点最新「安卓版」附件下载安装</small>
          </div>
        </div>
      </div>

    </section>
  )
}
