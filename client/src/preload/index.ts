import { contextBridge, ipcRenderer } from 'electron'
import type {
  ClientSettings,
  ReferenceImage,
  RelayModelsResult,
  RelaySettings,
  RelayTestResult,
  UpdateStatus,
} from '../shared/types'

const video2 = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get') as Promise<ClientSettings>,
    save: (value: ClientSettings) => ipcRenderer.invoke('settings:save', value) as Promise<ClientSettings>,
    selectDownloadDir: () => ipcRenderer.invoke('settings:selectDownloadDir') as Promise<string | null>,
  },
  app: {
    version: () => ipcRenderer.invoke('app:version') as Promise<string>,
    logPath: () => ipcRenderer.invoke('app:logPath') as Promise<string>,
    openLogs: () => ipcRenderer.invoke('app:openLogs') as Promise<string>,
    showInFolder: (filePath: string) => ipcRenderer.invoke('app:showInFolder', filePath) as Promise<void>,
    openReleases: () => ipcRenderer.invoke('app:openReleases') as Promise<void>,
    getUpdateSources: () => ipcRenderer.invoke('app:getUpdateSources') as Promise<string[]>,
    saveUpdateSources: (urls: string[]) =>
      ipcRenderer.invoke('app:saveUpdateSources', urls) as Promise<string[]>,
    log: (level: 'info' | 'warn' | 'error', scope: string, message: string) =>
      ipcRenderer.invoke('app:log', level, scope, message) as Promise<void>,
  },
  api: {
    health: () => ipcRenderer.invoke('api:health'),
    models: () => ipcRenderer.invoke('api:models'),
    relaySettings: () => ipcRenderer.invoke('api:relaySettings') as Promise<RelaySettings>,
    saveRelaySettings: (payload: {
      base_url: string
      api_key: string
      model_ids: string[]
      ref_mode: string
      provider_name: string
      provider_type: 'fengping' | 'generic'
    }) => ipcRenderer.invoke('api:saveRelaySettings', payload) as Promise<{
      ok: boolean
      settings: RelaySettings
    }>,
    testRelay: (payload: { base_url: string; api_key: string }) =>
      ipcRenderer.invoke('api:testRelay', payload) as Promise<RelayTestResult>,
    syncRelayModels: () => ipcRenderer.invoke('api:syncRelayModels') as Promise<RelayModelsResult>,
    selectReferences: () => ipcRenderer.invoke('api:selectReferences') as Promise<string[]>,
    selectVideos: () => ipcRenderer.invoke('api:selectVideos') as Promise<string[]>,
    selectAudios: () => ipcRenderer.invoke('api:selectAudios') as Promise<string[]>,
    uploadReference: (filePath: string) => ipcRenderer.invoke('api:uploadReference', filePath),
    uploadReferenceVideo: (filePath: string) =>
      ipcRenderer.invoke('api:uploadReferenceVideo', filePath) as Promise<ReferenceImage>,
    uploadReferenceAudio: (filePath: string) =>
      ipcRenderer.invoke('api:uploadReferenceAudio', filePath) as Promise<ReferenceImage>,
    createTask: (payload: unknown) => ipcRenderer.invoke('api:createTask', payload),
    tasks: () => ipcRenderer.invoke('api:tasks'),
    task: (taskId: string) => ipcRenderer.invoke('api:task', taskId),
    retryTask: (taskId: string) => ipcRenderer.invoke('api:retryTask', taskId),
    recoverTask: (taskId: string) => ipcRenderer.invoke('api:recoverTask', taskId),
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
