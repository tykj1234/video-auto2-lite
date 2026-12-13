import { app, BrowserWindow } from 'electron'
import { autoUpdater, type UpdateInfo } from 'electron-updater'
import { EventEmitter } from 'node:events'
import { clientLog } from '../logger'
import { prepareRollbackBeforeInstall } from '../rollback'
import { resolveUpdateSource } from '../updateSources'
import { isDevMode } from '../runtimePaths'
import type { UpdateStatus } from '../../shared/types'

export class UpdaterManager extends EventEmitter {
  private status: UpdateStatus = {
    checking: false,
    available: false,
    downloading: false,
    downloaded: false,
    installing: false,
    installStage: null,
    error: null,
    progress: null,
    version: null,
    releaseDate: null,
    releaseNotes: null,
    enabled: !isDevMode(),
  }

  private mainWindow: BrowserWindow | null = null
  private readonly enabled = !isDevMode()
  private readonly feedOverride = (process.env.VIDEO2_UPDATE_URL || '').trim()
  private updateSources: string[] = []
  private sourceIndex = 0
  private switchingSource = false
  private primaryFailed = false

  constructor() {
    super()
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.disableDifferentialDownload = true
    autoUpdater.disableWebInstaller = true
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    autoUpdater.logger = {
      info: (message?: unknown) => clientLog.info('updater', String(message ?? '')),
      warn: (message?: unknown) => clientLog.warn('updater', String(message ?? '')),
      error: (message?: unknown) => clientLog.error('updater', message),
      debug: (message?: unknown) => clientLog.info('updater', String(message ?? '')),
    }

    if (this.feedOverride) {
      autoUpdater.setFeedURL({ provider: 'generic', url: this.feedOverride })
      clientLog.info('updater', `feed override ${this.feedOverride}`)
    }

    autoUpdater.on('checking-for-update', () => {
      this.patch({ checking: true, error: null })
    })
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      // 新版本必须清掉旧版本“已下载”状态，否则会一直只显示安装旧包。
      const sameVersion = this.status.version === info.version
      this.patch({
        checking: false,
        available: true,
        version: info.version,
        releaseDate: info.releaseDate,
        releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null,
        ...(sameVersion ? {} : { downloaded: false, progress: null }),
      })
      setTimeout(() => void this.downloadUpdate(), 200)
    })
    autoUpdater.on('update-not-available', (info: UpdateInfo) => {
      const fallbackMessage =
        this.primaryFailed && this.sourceIndex > 0 ? '主源更新失败，备用源暂无可用更新' : null
      this.patch({
        checking: false,
        available: false,
        downloading: false,
        downloaded: false,
        progress: null,
        version: info.version,
        error: fallbackMessage,
      })
    })
    autoUpdater.on('download-progress', (progress) => {
      this.patch({
        downloading: true,
        progress: {
          percent: progress.percent,
          bytesPerSecond: progress.bytesPerSecond,
          transferred: progress.transferred,
          total: progress.total,
        },
      })
    })
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      this.patch({ downloading: false, downloaded: true, progress: null, version: info.version })
      if (process.env.VIDEO2_UPDATE_AUTO_INSTALL === '1') {
        setTimeout(() => void this.installUpdate(), 1500)
      }
    })
    autoUpdater.on('error', (error: Error) => {
      clientLog.error('updater', error)
      if (this.tryFallback(error)) return
      this.patch({
        checking: false,
        downloading: false,
        installing: false,
        installStage: null,
        progress: null,
        error: error.message,
      })
    })
  }

  initialize(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow
    if (this.enabled) {
      setTimeout(() => void this.checkForUpdates(), 6000)
      setInterval(() => void this.checkForUpdates(), 6 * 60 * 60 * 1000)
    }
  }

  private patch(update: Partial<UpdateStatus>) {
    this.status = { ...this.status, ...update }
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('updater:status', this.status)
    }
    this.emit('status', this.status)
  }

  async checkForUpdates() {
    if (!this.enabled) {
      this.patch({ checking: false, error: '开发模式不支持自动更新，请使用打包安装版测试' })
      return
    }
    if (this.status.checking || this.status.downloading || this.status.installing) return
    this.patch({
      checking: true,
      available: false,
      downloading: false,
      progress: null,
      error: null,
    })
    this.primaryFailed = false
    this.switchingSource = false
    try {
      if (this.feedOverride) {
        this.updateSources = [this.feedOverride]
        this.sourceIndex = 0
        autoUpdater.setFeedURL({ provider: 'generic', url: this.feedOverride })
      } else {
        const source = await resolveUpdateSource()
        this.updateSources = source.sources
        this.sourceIndex = 0
        autoUpdater.setFeedURL({ provider: 'generic', url: source.url })
        clientLog.info('updater', `using update source ${source.url}`)
      }
      await autoUpdater.checkForUpdates()
    } catch (error) {
      clientLog.error('updater', error, 'check failed')
      if (this.tryFallback(error)) return
      this.patch({ checking: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  private tryFallback(error: unknown): boolean {
    if (this.status.downloaded) return false
    if (this.switchingSource) return true
    const nextIndex = this.sourceIndex + 1
    if (nextIndex >= this.updateSources.length) return false

    this.sourceIndex = nextIndex
    this.primaryFailed = true
    this.switchingSource = true
    const nextSource = this.updateSources[nextIndex]
    const reason = error instanceof Error ? error.message : String(error)
    clientLog.warn('updater', `source failed (${reason}), retrying ${nextSource}`)
    this.patch({
      checking: true,
      available: false,
      downloading: false,
      downloaded: false,
      progress: null,
      error: null,
    })

    setTimeout(() => {
      this.switchingSource = false
      autoUpdater.setFeedURL({ provider: 'generic', url: nextSource })
      void autoUpdater.checkForUpdates().catch((retryError) => {
        clientLog.error('updater', retryError, 'fallback check failed')
        if (this.tryFallback(retryError)) return
        this.patch({
          checking: false,
          downloading: false,
          error: retryError instanceof Error ? retryError.message : String(retryError),
        })
      })
    }, 1500)
    return true
  }

  async downloadUpdate() {
    if (!this.status.available || this.status.checking || this.status.downloading || this.status.downloaded || this.status.installing) return
    this.patch({ downloading: true, downloaded: false, progress: null, error: null })
    try {
      await autoUpdater.downloadUpdate()
    } catch (error) {
      if (this.tryFallback(error)) return
      this.patch({
        downloading: false,
        progress: null,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  async installUpdate() {
    if (!this.status.downloaded || this.status.installing) return
    this.patch({ installing: true, installStage: 'preparing', error: null })
    clientLog.info('updater', 'preparing rollback backup before install')
    try {
      const ready = await prepareRollbackBeforeInstall(app.getVersion())
      if (!ready) {
        clientLog.warn('updater', 'no rollback backup; installing without rollback')
      }
      this.patch({ installStage: 'installing' })
      // 用户点击“安装并重启”后不再弹安装向导：静默安装并重新拉起应用。
      clientLog.info('updater', 'installing silently and restarting')
      autoUpdater.quitAndInstall(true, true)
      // quitAndInstall 正常情况下会结束进程；若 2 分钟后仍未退出，恢复按钮便于重试。
      setTimeout(() => {
        if (!this.status.installing) return
        this.patch({
          installing: false,
          installStage: null,
          error: '安装程序未启动，请重试或使用下载源手动安装',
        })
      }, 120_000)
    } catch (error) {
      clientLog.error('updater', error, 'install failed')
      this.patch({
        installing: false,
        installStage: null,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  getStatus() {
    return { ...this.status }
  }
}
