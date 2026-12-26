import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  ClientSettings,
  ProviderMutationResult,
  ProviderPayload,
  ProviderProfilesResult,
  ReferenceImage,
  RelayBalanceResult,
  RelayModelsResult,
  RelayRedeemResult,
  RelaySettings,
  RelayTestResult,
  UpdateDownloadLink,
  UpdateStatus,
  WorkerSettings,
} from '../shared/types'
import type { RelayCatalog, RelayProxyResult } from '../shared/peerTypes'

const video2 = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get') as Promise<ClientSettings>,
    save: (value: ClientSettings) => ipcRenderer.invoke('settings:save', value) as Promise<ClientSettings>,
    selectDownloadDir: () => ipcRenderer.invoke('settings:selectDownloadDir') as Promise<string | null>,
    resetAccessToken: () =>
      ipcRenderer.invoke('settings:resetAccessToken') as Promise<{ token: string; restarted: boolean }>,
  },
  app: {
    pathForFile: (file: File) => webUtils.getPathForFile(file),
    version: () => ipcRenderer.invoke('app:version') as Promise<string>,
    logPath: () => ipcRenderer.invoke('app:logPath') as Promise<string>,
    openLogs: () => ipcRenderer.invoke('app:openLogs') as Promise<string>,
    clearCache: () => ipcRenderer.invoke('app:clearCache') as Promise<boolean>,
    showInFolder: (filePath: string) => ipcRenderer.invoke('app:showInFolder', filePath) as Promise<void>,
    openReleases: () => ipcRenderer.invoke('app:openReleases') as Promise<void>,
    getUpdateDownloadLinks: () =>
      ipcRenderer.invoke('app:getUpdateDownloadLinks') as Promise<UpdateDownloadLink[]>,
    getManualDownloadUrl: () => ipcRenderer.invoke('app:getManualDownloadUrl') as Promise<string>,
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url) as Promise<void>,
    log: (level: 'info' | 'warn' | 'error', scope: string, message: string) =>
      ipcRenderer.invoke('app:log', level, scope, message) as Promise<void>,
  },
  api: {
    health: () => ipcRenderer.invoke('api:health'),
    models: () => ipcRenderer.invoke('api:models'),
    refreshModels: () => ipcRenderer.invoke('api:refreshModels'),
    relaySettings: () => ipcRenderer.invoke('api:relaySettings') as Promise<RelaySettings>,
    workerSettings: () => ipcRenderer.invoke('api:workerSettings') as Promise<WorkerSettings>,
    saveWorkerSettings: (concurrency: number) =>
      ipcRenderer.invoke('api:saveWorkerSettings', concurrency) as Promise<WorkerSettings & { ok: boolean }>,
    saveRelaySettings: (payload: {
      base_url: string
      api_key: string
      model_ids: string[]
      ref_mode: string
      provider_name: string
      provider_type: 'newapi' | 'generic'
    }) => ipcRenderer.invoke('api:saveRelaySettings', payload) as Promise<{
      ok: boolean
      settings: RelaySettings
    }>,
    testRelay: (payload: { base_url: string; api_key: string }) =>
      ipcRenderer.invoke('api:testRelay', payload) as Promise<RelayTestResult>,
    syncRelayModels: () => ipcRenderer.invoke('api:syncRelayModels') as Promise<RelayModelsResult>,
    providers: () => ipcRenderer.invoke('api:providers') as Promise<ProviderProfilesResult>,
    createProvider: (payload: ProviderPayload & { activate?: boolean }) =>
      ipcRenderer.invoke('api:createProvider', payload) as Promise<ProviderMutationResult>,
    updateProvider: (providerId: string, payload: Partial<ProviderPayload>) =>
      ipcRenderer.invoke('api:updateProvider', providerId, payload) as Promise<ProviderMutationResult>,
    deleteProvider: (providerId: string) =>
      ipcRenderer.invoke('api:deleteProvider', providerId) as Promise<ProviderMutationResult>,
    activateProvider: (providerId: string) =>
      ipcRenderer.invoke('api:activateProvider', providerId) as Promise<ProviderMutationResult>,
    testProvider: (providerId: string, payload: { base_url: string; api_key: string }) =>
      ipcRenderer.invoke('api:testProvider', providerId, payload) as Promise<RelayTestResult & { provider_id: string }>,
    syncProviderModels: (providerId: string) =>
      ipcRenderer.invoke('api:syncProviderModels', providerId) as Promise<RelayModelsResult & { provider_id: string }>,
    relayBalance: (force = false) =>
      ipcRenderer.invoke('api:relayBalance', force) as Promise<RelayBalanceResult>,
    selectReferences: () => ipcRenderer.invoke('api:selectReferences') as Promise<string[]>,
    selectVideos: () => ipcRenderer.invoke('api:selectVideos') as Promise<string[]>,
    selectAudios: () => ipcRenderer.invoke('api:selectAudios') as Promise<string[]>,
    uploadReference: (filePath: string) =>
      ipcRenderer.invoke('api:uploadReference', filePath) as Promise<ReferenceImage>,
    uploadReferenceVideo: (filePath: string) =>
      ipcRenderer.invoke('api:uploadReferenceVideo', filePath) as Promise<ReferenceImage>,
    uploadReferenceAudio: (filePath: string) =>
      ipcRenderer.invoke('api:uploadReferenceAudio', filePath) as Promise<ReferenceImage>,
    referenceMedia: (mediaId: string) =>
      ipcRenderer.invoke('api:referenceMedia', mediaId) as Promise<ReferenceImage>,
    createTask: (payload: unknown) => ipcRenderer.invoke('api:createTask', payload),
    reuseTask: (taskId: string, payload: unknown) => ipcRenderer.invoke('api:reuseTask', taskId, payload),
    tasks: () => ipcRenderer.invoke('api:tasks'),
    task: (taskId: string) => ipcRenderer.invoke('api:task', taskId),
    retryTask: (taskId: string) => ipcRenderer.invoke('api:retryTask', taskId),
    recoverTask: (taskId: string, refreshUrl = false) =>
      ipcRenderer.invoke('api:recoverTask', taskId, refreshUrl),
    previewTask: (taskId: string) => ipcRenderer.invoke('api:previewTask', taskId) as Promise<ArrayBuffer>,
    downloadTask: (taskId: string) => ipcRenderer.invoke('api:downloadTask', taskId) as Promise<string>,
  },
  updater: {
    check: () => ipcRenderer.invoke('updater:check'),
    download: () => ipcRenderer.invoke('updater:download'),
    install: () => ipcRenderer.invoke('updater:install'),
    status: () => ipcRenderer.invoke('updater:status') as Promise<UpdateStatus>,
    onStatus: (callback: (status: UpdateStatus) => void) => {
      const listener = (_event: unknown, status: UpdateStatus) => callback(status)
      ipcRenderer.on('updater:status', listener)
      return () => {
        ipcRenderer.removeListener('updater:status', listener)
      }
    },
  },
}

contextBridge.exposeInMainWorld('video2', video2)
export type Video2Api = typeof video2

// 同行监控专用通道。单独暴露而不并入 video2：Video2Api 的形状被移动端桥接层复用，
// 往里加必填成员会让移动端类型检查失败。
const video2Peer = {
  relayRedeem: (code: string) =>
    ipcRenderer.invoke('api:relayRedeem', code) as Promise<RelayRedeemResult>,
  relayData: (path: string, payload: Record<string, unknown>) =>
    ipcRenderer.invoke('api:relayData', path, payload) as Promise<RelayProxyResult>,
  relayChat: (body: Record<string, unknown>) =>
    ipcRenderer.invoke('api:relayChat', body) as Promise<RelayProxyResult>,
  relayCatalog: () => ipcRenderer.invoke('api:relayCatalog') as Promise<RelayCatalog>,
  followLink: (url: string) =>
    ipcRenderer.invoke('peer:followLink', url) as Promise<{ finalUrl: string }>,
  localAsrStatus: () => ipcRenderer.invoke('localAsr:status'),
  localAsrJob: () => ipcRenderer.invoke('localAsr:job'),
  localAsrDownloadModel: (baseUrl?: string) =>
    ipcRenderer.invoke('localAsr:downloadModel', baseUrl || ''),
  localAsrDeleteModel: () => ipcRenderer.invoke('localAsr:deleteModel'),
  localAsrTranscribe: (url: string, awemeId?: string) =>
    ipcRenderer.invoke('localAsr:transcribe', url, awemeId || ''),
  localAsrDownloadVideo: (url: string, awemeId?: string) =>
    ipcRenderer.invoke('localAsr:downloadVideo', url, awemeId || ''),
  localAsrResolve: (url: string, awemeId?: string) =>
    ipcRenderer.invoke('localAsr:resolve', url, awemeId || ''),
  /** 电脑版本地文件路径可直接上传；手机版由桥接层把原生缓存文件转成可上传路径。 */
  prepareReferenceVideo: (path: string, _filename?: string) => Promise.resolve(path),
  localAsrCancel: () => ipcRenderer.invoke('localAsr:cancel'),
  localAsrOpenDir: (dir: string) => ipcRenderer.invoke('localAsr:openDir', dir) as Promise<string>,
}

contextBridge.exposeInMainWorld('video2Peer', video2Peer)
export type Video2PeerApi = typeof video2Peer
