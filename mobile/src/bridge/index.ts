import type { Video2Api } from '../../../client/src/preload'
import type {
  GeneratorInfo,
  ProviderMutationResult,
  ProviderPayload,
  ProviderProfilesResult,
  RelayBalanceResult,
  RelayModelsResult,
  RelaySettings,
  RelayTestResult,
  WorkerSettings,
} from '../../../client/src/shared/types'
import { loadClientSettings, saveClientSettings } from './storage'
import { pickFiles } from './picker'
import { REF_IMAGE_CAP, uiModels } from '../core/models'
import { accountSummary, fetchModels } from '../core/relayClient'
import { modelsForBase, saveCatalogResult } from '../core/catalog'
import { fetchRelayBalance, redeemRelayCode } from '../core/balance'
import {
  referenceMediaInfo,
  registerPickedFile,
  uploadReferenceAudio,
  uploadReferenceImage,
  uploadReferenceVideo,
} from '../core/uploads'
import {
  createTask,
  downloadTask,
  getTask,
  listTasks,
  previewTask,
  recoverTask,
  retryTask,
  reuseTask,
  resumeTasks,
  setTaskConcurrency,
  startTaskScheduler,
} from '../core/tasks'
import { APP_VERSION } from '../core/version'
import {
  checkForUpdate,
  downloadUpdate,
  getUpdateStatus,
  installUpdate,
  onUpdateStatus,
} from '../core/updater'
import {
  activateProvider as activateProviderProfile,
  createProvider as createProviderProfile,
  deleteProvider as deleteProviderProfile,
  getActiveProvider,
  getProviderById,
  getRelaySettings,
  listProviderProfiles,
  saveRelaySettings as saveRelaySettingsCore,
  updateProvider as updateProviderProfile,
} from '../core/providers'
import {
  addPeerAccount,
  checkDailyPeerSync,
  deletePeerAccount,
  getPeerWorkDetail,
  importPeerWork,
  listPeerAccounts,
  listPeerWorks,
  loadPeerSettings,
  markPeerAccountRead,
  peerStats,
  proofreadPeerText,
  resolvePeerLink,
  rewritePeerWork,
  savePeerSettings,
  savePeerTranscript,
  searchPeerHot,
  startPeerDailyScheduler,
  syncAllPeerAccounts,
  syncPeerAccount,
  type PeerApi,
} from '../core/peer'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { localAsrApi } from '../core/localTranscribe'
import { keepAliveApi } from '../core/keepAlive'

const WORKER_KEY = 'video2:worker:v1'
const WORKER_MAX = 4
const IMAGE_ACCEPT = '.jpg,.jpeg,.png,.webp,.bmp,.gif,.tif,.tiff,image/jpeg,image/png,image/webp,image/bmp,image/gif,image/tiff'
const VIDEO_ACCEPT = '.mp4,.mov,video/mp4,video/quicktime'
const AUDIO_ACCEPT = '.mp3,.wav,audio/mpeg,audio/wav,audio/x-wav'

function loadConcurrency(): number {
  try {
    const value = Number(window.localStorage.getItem(WORKER_KEY) || 0)
    if (Number.isFinite(value) && value >= 1) return Math.min(Math.trunc(value), WORKER_MAX)
  } catch {
    // 读取失败用默认值。
  }
  return 1
}

function saveConcurrency(value: number): number {
  const next = Math.min(Math.max(1, Math.trunc(value)), WORKER_MAX)
  try {
    window.localStorage.setItem(WORKER_KEY, String(next))
  } catch {
    // 写入失败不影响当前会话。
  }
  return next
}

// 模型下拉：按当前启用供应商的已选模型 + 上游动态能力生成，与桌面端同结构。
function describeGenerators(): { models: GeneratorInfo[] } {
  const active = getActiveProvider()
  if (!active) return { models: [] }
  const models = uiModels(active.model_ids || [], modelsForBase(active.base_url))
  return {
    models: [
      {
        kind: 'newapi',
        label: '供应商生成',
        models,
        durations: [5, 10, 15, 30],
        duration_steps: [5, 10, 15, 30],
        aspect_ratios: ['9:16', '16:9', '1:1'],
        resolutions: ['720p'],
        ref_image_cap: REF_IMAGE_CAP,
      },
    ],
  }
}

async function testProviderConnection(baseUrl: string, apiKey: string): Promise<RelayTestResult> {
  const result = await fetchModels(baseUrl, apiKey)
  return {
    ok: true,
    base_url: result.base_url,
    latency_ms: result.latency_ms,
    model_count: result.model_count,
    video_model_count: result.video_model_count,
    models: result.models,
    video_models: result.video_models,
    message: accountSummary(result),
  }
}

async function syncProviderModels(providerId: string): Promise<RelayModelsResult & { provider_id: string }> {
  const stored = getProviderById(providerId)
  if (!stored) throw new Error('供应商不存在')
  const result = await fetchModels(stored.base_url, stored.api_key)
  saveCatalogResult(stored.base_url, { models: result.models, catalog: result.catalog })
  return {
    ok: true,
    base_url: result.base_url,
    latency_ms: result.latency_ms,
    model_count: result.model_count,
    video_model_count: result.video_model_count,
    models: result.models,
    video_models: result.video_models,
    message: accountSummary(result),
    saved_model_ids: [...stored.model_ids],
    provider_id: providerId,
  }
}

const settings: Video2Api['settings'] = {
  get: async () => loadClientSettings(),
  save: async (value) => saveClientSettings(value),
  selectDownloadDir: async () => null,
  resetAccessToken: async () => ({ token: '', restarted: false }),
}

interface FileOpenPlugin {
  openDownloaded(options: { name: string }): Promise<void>
}

interface LogExportPlugin {
  exportLogs(): Promise<{ file: string; name: string; size: number }>
}

interface SaveImagePlugin {
  saveImage(options: { dataUrl: string; name: string }): Promise<{ ok: boolean; path?: string }>
}

const FileOpen = registerPlugin<FileOpenPlugin>('FileOpen')
const LogExport = registerPlugin<LogExportPlugin>('LogExport')
const SaveImage = registerPlugin<SaveImagePlugin>('SaveImage')

const app: Video2Api['app'] = {
  pathForFile: (file) => registerPickedFile(file),
  version: async () => APP_VERSION,
  logPath: async () => '系统日志 logcat（点击「导出/分享日志」生成文本文件）',
  openLogs: async () => {
    if (!Capacitor.isNativePlatform()) return ''
    try {
      const result = await LogExport.exportLogs()
      return result.file
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      window.alert(message || '导出日志失败')
      return ''
    }
  },
  clearCache: async () => {
    window.location.reload()
    return true
  },
  showInFolder: async (path) => {
    if (!Capacitor.isNativePlatform()) return
    try {
      await FileOpen.openDownloaded({ name: String(path || '') })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      window.alert(message || '打开视频失败')
    }
  },
  openReleases: async () => {
    window.open('https://github.com/tykj1234/video-auto2-lite/releases', '_blank')
  },
  getUpdateDownloadLinks: async () => [],
  // 电脑版发行版是仓库的“最新版”，安卓手动下载固定指向对应的安卓发行版页面。
  getManualDownloadUrl: async () =>
    `https://gitee.com/xuanju-residence/video2/releases/tag/v${APP_VERSION}-android`,
  openExternal: async (url) => {
    window.open(url, '_blank')
  },
  log: async (level, scope, message) => {
    const line = `[${scope}] ${message}`
    if (level === 'error') console.error(line)
    else if (level === 'warn') console.warn(line)
    else console.info(line)
  },
}

const api: Video2Api['api'] = {
  health: async () => ({ status: 'ok', version: APP_VERSION }),
  models: async () => describeGenerators(),
  refreshModels: async () => {
    const active = getActiveProvider()
    if (!active || !active.base_url || !active.api_key) return describeGenerators()
    const result = await fetchModels(active.base_url, active.api_key)
    saveCatalogResult(active.base_url, { models: result.models, catalog: result.catalog })
    return describeGenerators()
  },
  relaySettings: async () => getRelaySettings(),
  workerSettings: async (): Promise<WorkerSettings> => ({ concurrency: loadConcurrency(), max: WORKER_MAX }),
  saveWorkerSettings: async (concurrency: number) => ({
    concurrency: setTaskConcurrency(saveConcurrency(concurrency)),
    max: WORKER_MAX,
    ok: true,
  }),
  saveRelaySettings: async (payload) => saveRelaySettingsCore(payload),
  testRelay: async (payload) => {
    const active = getActiveProvider()
    const base = String(payload.base_url || active?.base_url || '').trim()
    let key = String(payload.api_key || '').trim()
    if (!key || key.includes('*')) key = active?.api_key || ''
    return testProviderConnection(base, key)
  },
  syncRelayModels: async () => {
    const active = getActiveProvider()
    if (!active) throw new Error('请先保存供应商')
    return syncProviderModels(active.id)
  },
  providers: async (): Promise<ProviderProfilesResult> => listProviderProfiles(),
  createProvider: async (payload: ProviderPayload & { activate?: boolean }): Promise<ProviderMutationResult> =>
    createProviderProfile(payload),
  updateProvider: async (providerId: string, payload: Partial<ProviderPayload>): Promise<ProviderMutationResult> =>
    updateProviderProfile(providerId, payload),
  deleteProvider: async (providerId: string): Promise<ProviderMutationResult> =>
    deleteProviderProfile(providerId),
  activateProvider: async (providerId: string): Promise<ProviderMutationResult> =>
    activateProviderProfile(providerId),
  testProvider: async (providerId: string, payload: { base_url: string; api_key: string }) => {
    const stored = getProviderById(providerId)
    const base = String(payload.base_url || stored?.base_url || '').trim()
    let key = String(payload.api_key || '').trim()
    if (!key || key.includes('*')) key = stored?.api_key || ''
    const result = await testProviderConnection(base, key)
    return { ...result, provider_id: providerId }
  },
  syncProviderModels: async (providerId: string) => syncProviderModels(providerId),
  relayBalance: async (force = false): Promise<RelayBalanceResult> => fetchRelayBalance(force),
  selectReferences: async () => (await pickFiles(IMAGE_ACCEPT, true)).map(registerPickedFile),
  selectVideos: async () => (await pickFiles(VIDEO_ACCEPT, true)).map(registerPickedFile),
  selectAudios: async () => (await pickFiles(AUDIO_ACCEPT, true)).map(registerPickedFile),
  uploadReference: (filePath: string) => uploadReferenceImage(filePath),
  uploadReferenceVideo: (filePath: string) => uploadReferenceVideo(filePath),
  uploadReferenceAudio: (filePath: string) => uploadReferenceAudio(filePath),
  referenceMedia: async (mediaId: string) => referenceMediaInfo(mediaId),
  createTask: (payload: unknown) => createTask(payload),
  reuseTask: (taskId: string, payload: unknown) => reuseTask(taskId, payload),
  tasks: () => listTasks(),
  task: (taskId: string) => getTask(taskId),
  retryTask: (taskId: string) => retryTask(taskId),
  recoverTask: (taskId: string, refreshUrl = false) => recoverTask(taskId, refreshUrl),
  previewTask: (taskId: string) => previewTask(taskId),
  downloadTask: (taskId: string) => downloadTask(taskId),
}

const updater: Video2Api['updater'] = {
  check: () => checkForUpdate(),
  download: () => downloadUpdate(),
  install: () => installUpdate(),
  status: async () => getUpdateStatus(),
  onStatus: (listener) => onUpdateStatus(listener),
}

// 同行监控：供应商数据接口解析/同步作品 + 本地 IndexedDB + 复用供应商对话模型改写。
const peer: PeerApi = {
  settings: async () => loadPeerSettings(),
  saveSettings: async (patch) => savePeerSettings(patch),
  resolve: (link) => resolvePeerLink(link),
  accounts: () => listPeerAccounts(),
  addAccount: (card) => addPeerAccount(card),
  deleteAccount: (id) => deletePeerAccount(id),
  syncAccount: (id, page) => syncPeerAccount(id, page),
  syncAll: (onProgress) => syncAllPeerAccounts(onProgress),
  works: (accountId, query) => listPeerWorks(accountId, query),
  markRead: (accountId) => markPeerAccountRead(accountId),
  detail: (awemeId) => getPeerWorkDetail(awemeId),
  saveTranscript: (awemeId, text) => savePeerTranscript(awemeId, text),
  importWork: (work) => importPeerWork(work),
  proofread: (text) => proofreadPeerText(text),
  rewrite: (awemeId, options) => rewritePeerWork(awemeId, options),
  search: (keyword, options) => searchPeerHot(keyword, options),
  stats: () => peerStats(),
  checkDailySync: () => checkDailyPeerSync(),
}

function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 安卓原生插件把视频下载到 cacheDir；读出字节登记成 File，沿用现有参考视频上传链路。 */
async function prepareReferenceVideo(path: string, filename?: string): Promise<string> {
  const raw = String(path || '').trim()
  if (!raw) throw new Error('原视频路径为空')
  if (raw.startsWith('mem://')) return raw
  if (!Capacitor.isNativePlatform()) throw new Error('仅安卓 App 支持带入本机原视频')
  const name = raw.split(/[\\/]/).pop() || filename || 'video.mp4'
  let data = ''
  try {
    const { Directory, Filesystem } = await import('@capacitor/filesystem')
    const result = await Filesystem.readFile({ path: name, directory: Directory.Cache })
    data = typeof result.data === 'string' ? result.data : ''
  } catch {
    throw new Error('原视频缓存已失效，请重新点「制作视频」或手动上传')
  }
  if (!data) throw new Error('原视频文件为空，请重新下载')
  const bytes = base64ToBytes(data)
  const file = new File([bytes], filename || name, { type: 'video/mp4' })
  return registerPickedFile(file)
}

export function installBridge(): void {
  if (window.video2) return
  window.video2 = { settings, app, api, updater, peer, localAsr: localAsrApi, keepAlive: keepAliveApi }
  // 与电脑版同名通道：共用页面里的兑换码充值通过 video2Peer.relayRedeem 调用；保存图片走安卓原生插件。
  window.video2Peer = {
    relayRedeem: (code: string) => redeemRelayCode(code),
    prepareReferenceVideo: (path: string, filename?: string) => prepareReferenceVideo(path, filename),
    saveImage: async (dataUrl: string, name: string) => {
      if (!Capacitor.isNativePlatform()) return { ok: false, error: '仅安卓 App 支持保存图片' }
      try {
        return await SaveImage.saveImage({ dataUrl, name })
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
  setTaskConcurrency(loadConcurrency())
  void startTaskScheduler()
  startPeerDailyScheduler()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeTasks()
  })
  // 启动后自动检查更新（与桌面端一致：有新版本自动下载，安装前由用户确认）。
  setTimeout(() => {
    void checkForUpdate({ silent: true })
  }, 2500)
}
