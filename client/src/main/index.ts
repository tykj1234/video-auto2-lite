import { app, BrowserWindow, ipcMain, dialog, shell, session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LiteApi } from './api'
import { BackendManager } from './backend'
import { clientLog, configureClientLogging, getClientLogPath, openLogDirectory } from './logger'
import { followDouyinLink } from './peerLink'
import { handleStartupRollback } from './rollback'
import { createSettingsStore, selectDownloadDir } from './settings'
import { UpdaterManager } from './updater/UpdaterManager'
import { getManualDownloadUrl, getUpdateDownloadLinks, normalizeWebUrl } from './updateSources'
import { isOwnPageUrl } from '../shared/ownPage'

const settings = createSettingsStore()
const backend = new BackendManager(settings)
const api = new LiteApi(settings)
const updater = new UpdaterManager()
let mainWindow: BrowserWindow | null = null

// 只把 http/https 地址交给系统浏览器，其它协议（file:、javascript: 等）一律忽略。
function openInSystemBrowser(url: string) {
  const normalized = normalizeWebUrl(url)
  if (normalized) void shell.openExternal(normalized)
}

function registerIpc() {
  ipcMain.handle('settings:get', () => settings.store)
  ipcMain.handle('settings:save', (_event, value) => {
    settings.set(value)
    return settings.store
  })
  ipcMain.handle('settings:selectDownloadDir', () => selectDownloadDir(settings.get('downloadDir')))
  // 令牌不一致时换新令牌并重启内置后端，客户不用手动改配置。
  ipcMain.handle('settings:resetAccessToken', () => backend.resetAccessToken())
  ipcMain.handle('app:version', () => app.getVersion())
  ipcMain.handle('app:logPath', () => getClientLogPath())
  ipcMain.handle('app:openLogs', () => shell.openPath(openLogDirectory()))
  // 清除渲染层缓存并重载界面：升级后界面像旧版时，用户可自助处理，不用重装。
  ipcMain.handle('app:clearCache', async () => {
    await session.defaultSession.clearCache()
    await session.defaultSession.clearCodeCaches({})
    mainWindow?.webContents.reload()
    return true
  })
  ipcMain.handle('app:showInFolder', (_event, filePath: string) => shell.showItemInFolder(filePath))
  ipcMain.handle('app:openReleases', () =>
    shell.openExternal('https://github.com/tykj1234/video-auto2-lite/releases'),
  )
  ipcMain.handle('app:getUpdateDownloadLinks', () => getUpdateDownloadLinks())
  ipcMain.handle('app:getManualDownloadUrl', () => getManualDownloadUrl())
  ipcMain.handle('app:openExternal', async (_event, url: string) => {
    const normalized = normalizeWebUrl(url)
    if (!normalized) throw new Error('只允许打开 http/https 地址')
    await shell.openExternal(normalized)
  })
  ipcMain.handle('localAsr:status', () => api.localAsrStatus())
  ipcMain.handle('localAsr:job', () => api.localAsrJob())
  ipcMain.handle('localAsr:downloadModel', (_event, baseUrl: string) =>
    api.localAsrDownloadModel(String(baseUrl || '')),
  )
  ipcMain.handle('localAsr:deleteModel', () => api.localAsrDeleteModel())
  ipcMain.handle('localAsr:transcribe', (_event, url: string, awemeId: string) =>
    api.localAsrTranscribe(String(url || ''), String(awemeId || '')),
  )
  ipcMain.handle('localAsr:downloadVideo', (_event, url: string, awemeId: string) =>
    api.localAsrDownloadVideo(String(url || ''), String(awemeId || '')),
  )
  ipcMain.handle('localAsr:resolve', (_event, url: string, awemeId: string) =>
    api.localAsrResolve(String(url || ''), String(awemeId || '')),
  )
  ipcMain.handle('localAsr:cancel', () => api.localAsrCancel())
  ipcMain.handle('localAsr:openDir', async (_event, dir: string) => {
    const target = String(dir || '').trim()
    if (!target) return ''
    const { mkdirSync } = await import('node:fs')
    mkdirSync(target, { recursive: true })
    return shell.openPath(target)
  })
  ipcMain.handle('app:log', (_event, level: string, scope: string, message: string) => {
    if (level === 'error') clientLog.error(scope || 'renderer', message)
    else if (level === 'warn') clientLog.warn(scope || 'renderer', message)
    else clientLog.info(scope || 'renderer', message)
  })

  ipcMain.handle('api:health', () => api.health())
  ipcMain.handle('api:models', () => api.models())
  ipcMain.handle('api:refreshModels', () => api.refreshModels())
  ipcMain.handle('api:relaySettings', () => api.relaySettings())
  ipcMain.handle('api:workerSettings', () => api.workerSettings())
  ipcMain.handle('api:saveWorkerSettings', (_event, concurrency: number) =>
    api.saveWorkerSettings(concurrency),
  )
  ipcMain.handle('api:saveRelaySettings', (_event, payload) => api.saveRelaySettings(payload))
  ipcMain.handle('api:testRelay', (_event, payload) => api.testRelay(payload))
  ipcMain.handle('api:syncRelayModels', () => api.syncRelayModels())
  ipcMain.handle('api:providers', () => api.providers())
  ipcMain.handle('api:createProvider', (_event, payload) => api.createProvider(payload))
  ipcMain.handle('api:updateProvider', (_event, providerId: string, payload) =>
    api.updateProvider(providerId, payload),
  )
  ipcMain.handle('api:deleteProvider', (_event, providerId: string) => api.deleteProvider(providerId))
  ipcMain.handle('api:activateProvider', (_event, providerId: string) => api.activateProvider(providerId))
  ipcMain.handle('api:testProvider', (_event, providerId: string, payload) =>
    api.testProvider(providerId, payload),
  )
  ipcMain.handle('api:syncProviderModels', (_event, providerId: string) =>
    api.syncProviderModels(providerId),
  )
  ipcMain.handle('api:relayBalance', (_event, force: boolean) => api.relayBalance(Boolean(force)))
  ipcMain.handle('api:relayRedeem', (_event, code: string) => api.relayRedeem(String(code || '')))
  ipcMain.handle('api:relayData', (_event, path: string, payload: Record<string, unknown>) =>
    api.relayData(path, payload),
  )
  ipcMain.handle('api:relayChat', (_event, body: Record<string, unknown>) => api.relayChat(body))
  ipcMain.handle('api:relayCatalog', () => api.relayCatalog())
  // 抖音分享短链在主进程跟随跳转：渲染层直接请求第三方域名会被跨域拦截。
  ipcMain.handle('peer:followLink', async (_event, url: string) => ({
    finalUrl: await followDouyinLink(url),
  }))
  ipcMain.handle('api:selectReferences', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择参考图',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'tif', 'tiff'] }],
    })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('api:selectVideos', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择参考视频',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '视频', extensions: ['mp4', 'mov'] }],
    })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('api:selectAudios', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择参考音频',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '音频', extensions: ['mp3', 'wav'] }],
    })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('api:uploadReference', (_event, filePath: string) => api.uploadReference(filePath))
  ipcMain.handle('api:uploadReferenceVideo', (_event, filePath: string) => api.uploadReferenceVideo(filePath))
  ipcMain.handle('api:uploadReferenceAudio', (_event, filePath: string) => api.uploadReferenceAudio(filePath))
  ipcMain.handle('api:referenceMedia', (_event, mediaId: string) => api.referenceMedia(mediaId))
  ipcMain.handle('api:createTask', (_event, payload) => api.createTask(payload))
  ipcMain.handle('api:reuseTask', (_event, taskId: string, payload) => api.reuseTask(taskId, payload))
  ipcMain.handle('api:tasks', () => api.tasks())
  ipcMain.handle('api:task', (_event, taskId: string) => api.task(taskId))
  ipcMain.handle('api:retryTask', (_event, taskId: string) => api.retryTask(taskId))
  ipcMain.handle('api:recoverTask', (_event, taskId: string, refreshUrl: boolean) =>
    api.recoverTask(taskId, Boolean(refreshUrl)),
  )
  ipcMain.handle('api:previewTask', (_event, taskId: string) => api.previewTask(taskId))
  ipcMain.handle('api:downloadTask', (_event, taskId: string) => api.downloadTask(taskId))

  ipcMain.handle('updater:check', () => updater.checkForUpdates())
  ipcMain.handle('updater:download', () => updater.downloadUpdate())
  ipcMain.handle('updater:install', () => updater.installUpdate())
  ipcMain.handle('updater:status', () => updater.getStatus())
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1080,
    minHeight: 720,
    title: '卧龙AI',
    icon: join(__dirname, '../../build/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  updater.initialize(mainWindow)
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    clientLog.error('window', new Error(description), `did-fail-load ${code} ${url}`)
  })
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    clientLog.error('window', new Error(details.reason), 'render-process-gone')
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // electron-vite 注入的是 ELECTRON_RENDERER_URL；兼容旧变量名。
  const devServerUrl = process.env.ELECTRON_RENDERER_URL || process.env.VITE_DEV_SERVER_URL
  const rendererFile = join(__dirname, '../renderer/index.html')
  const homeUrl = devServerUrl || pathToFileURL(rendererFile).href
  // 窗口只停留在自己的页面里：页面想把窗口带到外部网址时拦下来，改由系统浏览器打开。
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isOwnPageUrl(url, homeUrl)) return
    event.preventDefault()
    openInSystemBrowser(url)
  })
  // 页面里要求开新窗口的链接（target=_blank、window.open）同样交给系统浏览器，不另开窗口。
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openInSystemBrowser(url)
    return { action: 'deny' }
  })
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl)
  } else {
    mainWindow.loadFile(rendererFile)
  }
}

process.on('unhandledRejection', (reason) => {
  clientLog.error('process', reason, 'unhandledRejection')
})

process.on('uncaughtException', (error) => {
  clientLog.error('process', error, 'uncaughtException')
})

app.whenReady().then(async () => {
  configureClientLogging()
  clientLog.info('app', `ready ${app.getPath('userData')}`)
  const healthy = await backend.ensureStarted()
  if (await handleStartupRollback(healthy)) return
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  backend.stop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
